//! Asking another Mote to download something there (#280): the other side of `want_host.rs`. The page's request is
//! signed and sealed here with the pair's secret, which the page never sees, and goes the way that Mote's list goes
//! (`remotes::send_want`). Only a Mote whose list said `"fetch": 1` is asked. Nothing is kept on disk: what was asked
//! for stands in that Mote's own book, and its answer is checked (`check_book`) before the page gets it.

use crate::{
    nearby::Host,
    relay::Pid,
    relay_pull::{conflict_ok, Counter},
    remotes::{self, RelayErr, Scope, Wanted},
    share::clean_text,
    wants::{self, seal_request, Door},
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    net::Ipv4Addr,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tokio::sync::watch;

/// A look within this time gets the last answer: that Mote takes one a second of a pair.
const LOOK_FOR: Duration = Duration::from_secs(2);
/// One request, over every address and with the second try. Not the wait for one before it.
const WITHIN: Duration = Duration::from_secs(10);
/// The last send ends this much earlier, so that what came is still said.
const SPARE: Duration = Duration::from_millis(300);
const AGAIN_AFTER: Duration = Duration::from_millis(1100);
/// Larger than any time or size, and the last that JavaScript keeps exact.
const NUMBER_MAX: u64 = (1 << 53) - 1;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Fail {
    /// Its list does not say that this one may ask, or it does not take the request (any more).
    NotAllowed,
    /// `open`, `burst`, or `now` for its places taken at this moment.
    Busy(&'static str),
    Unreachable,
    BadAnswer,
    /// It was taken away here while this waited or was under way.
    Gone,
}

impl From<RelayErr> for Fail {
    fn from(e: RelayErr) -> Fail {
        match e {
            RelayErr::Refused => Fail::NotAllowed,
            RelayErr::Unreachable | RelayErr::Blocked => Fail::Unreachable,
            RelayErr::BadAnswer => Fail::BadAnswer,
        }
    }
}

type Said = Result<Value, Fail>;

/// One Mote that allowed this one, in this run.
#[derive(Default)]
struct There {
    pid: String,
    /// Did its last list say that this one may ask?
    may: Mutex<Option<bool>>,
    /// Where it answered last: tried first.
    at: Mutex<Option<Ipv4Addr>>,
    counter: Mutex<Counter>,
    /// One request at a time: an older answer never comes after a newer one. With the last answer.
    last: tokio::sync::Mutex<Option<(Instant, Said)>>,
}

#[derive(Default)]
pub struct Asker {
    there: Mutex<HashMap<String, Arc<There>>>,
    /// How many were taken away in this run, and which one that made it.
    gone: watch::Sender<(u64, HashMap<String, u64>)>,
}

/// A list's word on asking: exactly `"fetch": 1`.
fn list_may(list: &[u8]) -> bool {
    let v: Option<Value> = serde_json::from_slice(list).ok();
    v.is_some_and(|v| v.get("fetch") == Some(&json!(1)))
}

/// Was `id` taken away after `since`?
fn left(gone: &HashMap<String, u64>, id: &str, since: u64) -> bool {
    gone.get(id).is_some_and(|n| *n > since)
}

impl Asker {
    /// Allowed again after it was taken away, a Mote has another pair id, and nothing of before counts.
    fn of(&self, h: &Host) -> Arc<There> {
        let mut all = self.there.lock().unwrap();
        if all.get(&h.id).is_none_or(|t| t.pid != h.pid) {
            let t = There {
                pid: h.pid.clone(),
                ..There::default()
            };
            all.insert(h.id.clone(), Arc::new(t));
        }
        all[&h.id].clone()
    }

    /// To be read before the Mote is: `ask` and `note_list` know by it that it was taken away since.
    pub fn now(&self) -> u64 {
        self.gone.borrow().0
    }

    /// A paired bridge taken away (`Host::id`): nothing is sent to it from now on, also of a request that waits or is
    /// between two tries, and one under way is cut.
    pub fn forget(&self, id: &str) {
        self.gone.send_modify(|(n, gone)| {
            *n += 1;
            gone.insert(id.to_string(), *n);
        });
        self.there.lock().unwrap().remove(id);
    }

    /// Every list of it that came says whether it may be asked, and where it answers.
    pub fn note_list(&self, h: &Host, list: &[u8], from: Ipv4Addr, since: u64) {
        if left(&self.gone.borrow().1, &h.id, since) {
            return;
        }
        self.of(h).note(list, from);
    }

    /// One request, and that Mote's book. `op`: a body that `wants::parse_op` takes.
    /// `since`: `now()` from before `h` was read.
    pub async fn ask(
        &self,
        scope: Scope,
        h: &Host,
        tailscale: Option<bool>,
        op: &Value,
        since: u64,
    ) -> Said {
        let mut gone = self.gone.subscribe();
        let gone = async {
            let _ = gone.wait_for(|(_, g)| left(g, &h.id, since)).await;
        };
        // looked at before every step of the other, so before each send and each new try
        tokio::select! {
            biased;
            _ = gone => Err(Fail::Gone),
            said = self.ask_now(scope, h, tailscale, op) => said,
        }
    }

    async fn ask_now(&self, scope: Scope, h: &Host, tailscale: Option<bool>, op: &Value) -> Said {
        let there = self.of(h);
        let look = op["op"] == "look";
        let mut last = there.last.lock().await;
        if let Some((at, said)) = last.as_ref().filter(|_| look) {
            if at.elapsed() < LOOK_FOR {
                return said.clone();
            }
        }
        let said = match tokio::time::timeout(WITHIN, there.send(scope, h, tailscale, op)).await {
            Ok(s) => s,
            Err(_) => Err(Fail::Unreachable),
        };
        // a request that was not taken says nothing about the book
        if look || said.is_ok() {
            *last = Some((Instant::now(), said.clone()));
        }
        said
    }
}

impl There {
    fn note(&self, list: &[u8], from: Ipv4Addr) {
        *self.may.lock().unwrap() = Some(list_may(list));
        *self.at.lock().unwrap() = Some(from);
    }

    fn may(&self) -> Option<bool> {
        *self.may.lock().unwrap()
    }

    async fn send(&self, scope: Scope, h: &Host, tailscale: Option<bool>, op: &Value) -> Said {
        let end = Instant::now() + WITHIN - SPARE;
        let within = || end.saturating_duration_since(Instant::now());
        if self.may().is_none() {
            // this bridge started again while the page stood open
            let (list, from) = remotes::fetch_sealed(scope, h, tailscale, None, within()).await?;
            self.note(&list, from);
        }
        if self.may() != Some(true) {
            return Err(Fail::NotAllowed);
        }
        let plain = op.to_string();
        let pid = Pid::parse(&h.pid).ok_or(Fail::BadAnswer)?;
        let mut waited = false;
        // a 409 says its epoch, which changes when it starts; an empty 429, that it was too soon
        for _ in 0..4 {
            let sent = || {
                let (epoch, c) = self.counter.lock().unwrap().take()?;
                seal_request(Door::Want, &h.secret, pid, epoch, c, plain.as_bytes())
            };
            let first = *self.at.lock().unwrap();
            let got = remotes::send_want(scope, h, tailscale, first, sent, within()).await?;
            if let Wanted::Opened(_, _, from) = &got {
                *self.at.lock().unwrap() = Some(*from);
            }
            match got {
                Wanted::Opened(200, b, _) => return check_book(&b).ok_or(Fail::BadAnswer),
                Wanted::Opened(409, b, _) => {
                    let (epoch, next) = conflict_ok(&b).ok_or(Fail::BadAnswer)?;
                    self.counter.lock().unwrap().learn(epoch, next);
                }
                Wanted::Opened(429, b, _) => {
                    return Err(busy(&b).map_or(Fail::BadAnswer, Fail::Busy))
                }
                Wanted::Bare(429) if !waited => {
                    waited = true;
                    tokio::time::sleep(AGAIN_AFTER).await;
                }
                Wanted::Bare(429) => return Err(Fail::Busy("now")),
                Wanted::Bare(404) => {
                    // the next list says it again, if it is so again
                    *self.may.lock().unwrap() = Some(false);
                    return Err(Fail::NotAllowed);
                }
                _ => return Err(Fail::BadAnswer),
            }
        }
        Err(Fail::BadAnswer)
    }
}

fn busy(plain: &[u8]) -> Option<&'static str> {
    let v: Value = serde_json::from_slice(plain).ok()?;
    ["open", "burst"].into_iter().find(|w| v["busy"] == *w)
}

/// What the page sends: `{ "hash", "name", "len"?, "files"? }` and nothing else. -> the request's body
pub fn ask_body(body: &[u8]) -> Option<(Value, wants::Want)> {
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Ask {
        hash: String,
        name: String,
        len: Option<u64>,
        files: Option<Vec<u32>>,
    }
    let a: Ask = serde_json::from_slice(body).ok()?;
    let mut op = json!({ "v": 1, "op": "ask", "h": a.hash, "n": a.name });
    if let Some(l) = a.len {
        op["len"] = json!(l);
    }
    if let Some(f) = a.files {
        op["f"] = json!(f);
    }
    match wants::parse_op(op.to_string().as_bytes())? {
        wants::Op::Ask(w) => Some((op, w)),
        _ => None,
    }
}

/// Another Mote's book, read strictly: known states with their reasons, every bound. One line that is not right and
/// all of it is none. Only what is checked here goes on to the page.
pub fn check_book(plain: &[u8]) -> Option<Value> {
    let v: Value = serde_json::from_slice(plain).ok()?;
    let number = |v: &Value| v.as_u64().filter(|n| *n <= NUMBER_MAX);
    if v.get("v")? != 1 {
        return None;
    }
    let ask = v.get("ask")?.as_bool()?;
    let room = match v.get("room")? {
        Value::Null => Value::Null,
        r => json!({ "of": number(r.get("of")?)?, "left": number(r.get("left")?)? }),
    };
    let lines = v.get("wants")?.as_array()?;
    if lines.len() > wants::LINES {
        return None;
    }
    let line = |l: &Value| {
        let word = |k: &str| l.get(k)?.as_str();
        let why = match l.get("why")? {
            Value::Null => None,
            w => Some(w.as_str()?),
        };
        let state = word("state")?;
        let known = match (state, why) {
            ("wait" | "there" | "details" | "fetching", None) => true,
            ("details" | "fetching", Some("held")) => true,
            ("line", Some("turn" | "held")) => true,
            ("no", Some(w)) => wants::NOS.contains(&w),
            _ => false,
        };
        let total = match l.get("total")? {
            Value::Null => None,
            t => Some(number(t)?),
        };
        let done = number(l.get("done")?)?;
        (known && total.is_none_or(|t| done <= t)).then_some(())?;
        let files: Option<Vec<u32>> = serde_json::from_value(l.get("f")?.clone()).ok()?;
        files.as_deref().is_none_or(wants::files_ok).then_some(())?;
        Some(json!({
            "rid": crate::nearby::hex(&crate::nearby::unhex::<8>(word("rid")?)?),
            "h": crate::nearby::hex(&crate::nearby::unhex::<20>(word("h")?)?),
            "n": clean_text(word("n")?, 120), "f": files, "at": number(l.get("at")?)?, "state": state, "why": why,
            "done": done, "total": total,
        }))
    };
    let lines: Option<Vec<Value>> = lines.iter().map(line).collect();
    Some(json!({ "ask": ask, "room": room, "wants": lines? }))
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::wants::{Request, BODY_MAX};
    use axum::{
        body::Bytes,
        extract::{RawQuery, State},
        http::StatusCode,
        routing::{get, post},
        Router,
    };
    use std::sync::atomic::{AtomicUsize, Ordering};

    const SECRET: [u8; 32] = [7; 32];
    const HASH: &str = "1111111111111111111111111111111111111111";

    pub(crate) fn host_at(port: u16, secret: [u8; 32], pid: &str) -> Host {
        Host {
            id: "h1".into(),
            pid: pid.into(),
            secret,
            bid: String::new(),
            ip: std::net::Ipv4Addr::LOCALHOST,
            port,
            alt: None,
            name: "Desk".into(),
            added: 0,
            pair: None,
            sync: false,
            own: None,
            look: false,
        }
    }

    /// Another Mote: under epoch 9, `says` gives the status and the answer to an opened request.
    struct Mote {
        says: fn(&Value) -> (u16, Value),
        /// Its list, as a pair reads it.
        list: Value,
        /// Seals the answer to another request.
        other: bool,
        asked: AtomicUsize,
        lists: AtomicUsize,
    }

    async fn mote(says: fn(&Value) -> (u16, Value)) -> (Arc<Mote>, Host) {
        mote_with(says, json!({ "v": 1, "torrents": [], "fetch": 1 }), false).await
    }

    async fn mote_with(
        says: fn(&Value) -> (u16, Value),
        list: Value,
        other: bool,
    ) -> (Arc<Mote>, Host) {
        type M = State<Arc<Mote>>;
        async fn want(State(m): M, RawQuery(q): RawQuery, body: Bytes) -> (StatusCode, Vec<u8>) {
            m.asked.fetch_add(1, Ordering::Relaxed);
            let (r, mac) = Request::parse(Door::Want, "p0000001", q.as_deref(), &body).unwrap();
            assert_eq!(mac, crate::nearby::hex(&r.tag(&SECRET)));
            let (code, v) = if r.epoch != [9; 8] {
                let next = r.counter + 5;
                (409, json!({ "epoch": "0909090909090909", "next": next }))
            } else {
                let op = r.open_body(&SECRET, &body).unwrap();
                assert!(op.len() <= BODY_MAX && wants::parse_op(&op).is_some());
                (m.says)(&serde_json::from_slice(&op).unwrap())
            };
            let to = Request {
                counter: r.counter + u64::from(m.other),
                ..r
            };
            let sealed = match v {
                Value::Null => vec![],
                v => to.seal_answer(&SECRET, code, &v).unwrap(),
            };
            (StatusCode::from_u16(code).unwrap(), sealed)
        }
        async fn a_list(State(m): M, RawQuery(q): RawQuery) -> Vec<u8> {
            m.lists.fetch_add(1, Ordering::Relaxed);
            let q = q.unwrap();
            let n = q.strip_prefix("n=").unwrap().split('&').next().unwrap();
            crate::nearby::seal(&SECRET, "p0000001", n, m.list.to_string().into_bytes()).unwrap()
        }
        let m = Arc::new(Mote {
            says,
            list,
            other,
            asked: AtomicUsize::new(0),
            lists: AtomicUsize::new(0),
        });
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = l.local_addr().unwrap().port();
        let r = Router::new()
            .route("/pair/p0000001/want", post(want))
            .route("/pair/p0000001/list", get(a_list))
            .with_state(m.clone());
        tokio::spawn(async move { axum::serve(l, r).await.unwrap() });
        (m, host_at(port, SECRET, "p0000001"))
    }

    fn line(state: &str, why: Value) -> Value {
        json!({ "rid": "0101010101010101", "h": HASH, "n": "A film", "f": null, "at": 5, "state": state,
                "why": why, "done": 1, "total": 2 })
    }
    fn book(l: Value) -> Value {
        json!({ "v": 1, "ask": false, "room": null, "wants": [l] })
    }
    fn fine(_: &Value) -> (u16, Value) {
        (200, book(line("fetching", Value::Null)))
    }
    fn look() -> Value {
        json!({ "v": 1, "op": "look" })
    }
    async fn asks(a: &Asker, h: &Host, op: &Value) -> Said {
        a.ask(Scope::TestLoopback, h, Some(false), op, a.now())
            .await
    }

    #[tokio::test]
    async fn an_epoch_is_learnt_and_the_book_comes() {
        let (m, h) = mote(fine).await;
        let a = Asker::default();
        let b = asks(&a, &h, &look()).await.unwrap();
        assert_eq!(b["wants"][0]["state"], "fetching");
        assert_eq!(m.asked.load(Ordering::Relaxed), 2, "409, then the answer");
        assert_eq!(m.lists.load(Ordering::Relaxed), 1, "not known: its list");
        // known now
        let (op, _) =
            ask_body(format!(r#"{{"hash":"{HASH}","name":"A film"}}"#).as_bytes()).unwrap();
        asks(&a, &h, &op).await.unwrap();
        assert_eq!(m.asked.load(Ordering::Relaxed), 3);
        assert_eq!(m.lists.load(Ordering::Relaxed), 1);
    }

    /// Its list and the request both, where the usual way leads nowhere; an address that is not stored never goes so.
    #[cfg(any(windows, target_os = "linux", target_os = "macos"))]
    #[tokio::test]
    async fn a_linked_mote_is_asked_beside_a_vpn() {
        let (m, h) = mote(fine).await;
        let beside = Scope::TestBeside;
        let within = Duration::from_secs(4);
        assert!(!remotes::is_there(beside, &h, within).await);
        assert_eq!(m.lists.load(Ordering::Relaxed), 0, "nothing came there");
        let a = Asker::default();
        let b = a.ask(beside, &h, Some(false), &look(), a.now()).await;
        assert_eq!(b.unwrap()["wants"][0]["state"], "fetching");
        assert_eq!(m.asked.load(Ordering::Relaxed), 2, "409, then the answer");
        assert_eq!(h.to_json(None)["way"], "beside");
        // whoever has not the pair's key gives nothing that counts there either
        let wrong = Host {
            secret: [8; 32],
            ..h.clone()
        };
        let got = remotes::fetch_sealed(beside, &wrong, None, None, within).await;
        assert_eq!(got, Err(RelayErr::BadAnswer));
    }

    #[tokio::test]
    async fn a_mote_without_fetch_in_its_list_is_never_asked() {
        for list in [
            json!({ "v": 1, "torrents": [] }),
            json!({ "v": 1, "torrents": [], "fetch": true }),
        ] {
            let (m, h) = mote_with(fine, list, false).await;
            let a = Asker::default();
            assert_eq!(asks(&a, &h, &look()).await, Err(Fail::NotAllowed));
            // and what a list that came for the page said counts
            a.note_list(&h, br#"{"fetch":0}"#, h.ip, 0);
            assert_eq!(asks(&a, &h, &look()).await, Err(Fail::NotAllowed));
            assert_eq!(m.asked.load(Ordering::Relaxed), 0);
        }
    }

    #[tokio::test]
    async fn an_answer_for_another_request_is_refused() {
        let list = json!({ "v": 1, "torrents": [], "fetch": 1 });
        let (_m, h) = mote_with(fine, list, true).await;
        let got = asks(&Asker::default(), &h, &look()).await;
        assert_eq!(got, Err(Fail::BadAnswer));
    }

    #[tokio::test]
    async fn look_at_most_once_a_second() {
        let (m, h) = mote(fine).await;
        let a = Asker::default();
        let l = look();
        let all = tokio::join!(asks(&a, &h, &l), asks(&a, &h, &l), asks(&a, &h, &l));
        assert!(all.0.is_ok() && all.1.is_ok() && all.2.is_ok());
        assert_eq!(m.asked.load(Ordering::Relaxed), 2, "one, with its 409");
    }

    #[tokio::test]
    async fn the_doors_words_and_a_permission_that_ended() {
        let (_m, h) = mote(|_| (429, json!({ "busy": "burst" }))).await;
        assert_eq!(
            asks(&Asker::default(), &h, &look()).await,
            Err(Fail::Busy("burst"))
        );
        let (_m, h) = mote(|_| (429, json!({ "busy": "x" }))).await;
        assert_eq!(
            asks(&Asker::default(), &h, &look()).await,
            Err(Fail::BadAnswer)
        );
        let (m, h) = mote(|_| (429, Value::Null)).await;
        assert_eq!(
            asks(&Asker::default(), &h, &look()).await,
            Err(Fail::Busy("now"))
        );
        assert_eq!(m.asked.load(Ordering::Relaxed), 3, "409, and one more try");
        let (m, h) = mote(|_| (404, Value::Null)).await;
        let a = Asker::default();
        let drop = json!({ "v": 1, "op": "drop", "rid": "0101010101010101" });
        for _ in 0..2 {
            assert_eq!(asks(&a, &h, &drop).await, Err(Fail::NotAllowed));
        }
        assert_eq!(m.asked.load(Ordering::Relaxed), 2, "then not asked again");
        a.note_list(&h, br#"{"fetch":1}"#, h.ip, 0);
        let _ = asks(&a, &h, &drop).await;
        assert_eq!(m.asked.load(Ordering::Relaxed), 3, "until a list allows it");
    }

    #[tokio::test]
    async fn a_book_over_the_limit_is_refused_and_nobody_there_is_said() {
        let (_m, h) = mote(|_| (200, json!("x".repeat(wants::ANSWER_MAX + 1)))).await;
        assert_eq!(
            asks(&Asker::default(), &h, &look()).await,
            Err(Fail::BadAnswer)
        );
        // bound and let go: nothing listens there
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let h = host_at(l.local_addr().unwrap().port(), SECRET, "p0000001");
        drop(l);
        assert_eq!(
            asks(&Asker::default(), &h, &look()).await,
            Err(Fail::Unreachable)
        );
    }

    /// How one address answers a request: after how long, with which status, and sealed for it, with a wrong seal, or
    /// with nothing.
    #[derive(Clone, Copy)]
    struct Says(u64, u16, Seal);
    #[derive(Clone, Copy, PartialEq)]
    enum Seal {
        Right,
        Wrong,
        None,
    }

    /// A Mote with two addresses: the first request goes to one, the second to the other.
    async fn at_two(both: [Says; 2]) -> Result<Wanted, RelayErr> {
        type M = State<(Arc<AtomicUsize>, [Says; 2])>;
        async fn want(
            State((n, both)): M,
            RawQuery(q): RawQuery,
            body: Bytes,
        ) -> (StatusCode, Vec<u8>) {
            let Says(ms, code, seal) = both[n.fetch_add(1, Ordering::Relaxed)];
            let (r, _) = Request::parse(Door::Want, "p0000001", q.as_deref(), &body).unwrap();
            tokio::time::sleep(Duration::from_millis(ms)).await;
            let key = if seal == Seal::Right { SECRET } else { [8; 32] };
            let sealed = match seal {
                Seal::None => vec![],
                _ => r.seal_answer(&key, code, &json!({ "v": 1 })).unwrap(),
            };
            (StatusCode::from_u16(code).unwrap(), sealed)
        }
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let mut h = host_at(l.local_addr().unwrap().port(), SECRET, "p0000001");
        h.alt = Some(h.ip);
        let r = Router::new()
            .route("/pair/p0000001/want", post(want))
            .with_state((Arc::default(), both));
        tokio::spawn(async move { axum::serve(l, r).await.unwrap() });
        let counter = Mutex::new(Counter::default());
        let sent = || {
            let (epoch, c) = counter.lock().unwrap().take()?;
            let pid = Pid::parse("p0000001")?;
            seal_request(Door::Want, &SECRET, pid, epoch, c, b"{}")
        };
        let within = Duration::from_secs(4);
        remotes::send_want(Scope::TestLoopback, &h, Some(false), None, sent, within).await
    }

    #[tokio::test]
    async fn a_stranger_at_one_address_never_answers_for_the_mote_at_the_other() {
        use Seal::*;
        let strangers = [
            (404, None),
            (429, None),
            (200, None),
            (200, Wrong),
            (409, Wrong),
        ];
        for (code, seal) in strangers {
            // the right one is slow: the other address is asked after 2 s and answers at once
            let slow = at_two([Says(2600, 200, Right), Says(0, code, seal)]);
            let first = at_two([Says(0, code, seal), Says(0, 200, Right)]);
            let (slow, first) = tokio::join!(slow, first);
            for got in [slow, first] {
                assert!(matches!(got, Ok(Wanted::Opened(200, ..))), "{code} {got:?}");
            }
        }
        // an empty one counts when no address gave a sealed one, whichever came first
        for (a, b, want) in [
            ((404, None), (404, None), Ok(Wanted::Bare(404))),
            ((404, None), (200, Wrong), Ok(Wanted::Bare(404))),
            ((200, Wrong), (404, None), Ok(Wanted::Bare(404))),
            ((404, None), (429, None), Ok(Wanted::Bare(429))),
            ((200, Wrong), (200, None), Err(RelayErr::BadAnswer)),
        ] {
            assert_eq!(at_two([Says(0, a.0, a.1), Says(0, b.0, b.1)]).await, want);
        }
    }

    /// The list (`remotes::fetch_sealed`): the first request goes to one address, the second to the other.
    #[tokio::test]
    async fn a_stranger_at_one_address_does_not_end_the_list_either() {
        type M = State<(Arc<AtomicUsize>, [u16; 2])>;
        // 200: the list; 201: a 200 that nobody sealed
        async fn list(State((n, says)): M, RawQuery(q): RawQuery) -> (StatusCode, Vec<u8>) {
            let q = q.unwrap();
            let n12 = q.strip_prefix("n=").unwrap().split('&').next().unwrap();
            let l = br#"{"v":1,"torrents":[]}"#.to_vec();
            match says[n.fetch_add(1, Ordering::Relaxed)] {
                200 => {
                    let b = crate::nearby::seal(&SECRET, "p0000001", n12, l).unwrap();
                    (StatusCode::OK, b)
                }
                201 => (StatusCode::OK, l),
                code => (StatusCode::from_u16(code).unwrap(), vec![]),
            }
        }
        for (says, want) in [
            ([404, 200], None),
            ([201, 200], None),
            ([500, 200], None),
            ([404, 404], Some(RelayErr::Refused)),
            ([404, 201], Some(RelayErr::Refused)),
            ([201, 404], Some(RelayErr::Refused)),
            ([201, 500], Some(RelayErr::BadAnswer)),
        ] {
            let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let mut h = host_at(l.local_addr().unwrap().port(), SECRET, "p0000001");
            h.alt = Some(h.ip);
            let r = Router::new()
                .route("/pair/p0000001/list", get(list))
                .with_state((Arc::default(), says));
            tokio::spawn(async move { axum::serve(l, r).await.unwrap() });
            let to = Scope::TestLoopback;
            let got = remotes::fetch_sealed(to, &h, None, None, Duration::from_secs(4)).await;
            assert_eq!(got.err(), want, "{says:?}");
        }
    }

    #[tokio::test]
    async fn nothing_is_sent_to_a_mote_that_was_taken_away() {
        // it answers that it was too soon: the next try would come after 1.1 s
        let (m, h) = mote(|_| (429, Value::Null)).await;
        let a = Asker::default();
        let (l, since) = (look(), a.now());
        let away = async {
            while m.asked.load(Ordering::Relaxed) < 2 {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
            a.forget(&h.id);
        };
        let (one, waits, ()) = tokio::join!(asks(&a, &h, &l), asks(&a, &h, &l), away);
        assert_eq!((one, waits), (Err(Fail::Gone), Err(Fail::Gone)));
        // one that read the Mote before, and a list that was on its way
        let late = a.ask(Scope::TestLoopback, &h, Some(false), &l, since).await;
        assert_eq!(late, Err(Fail::Gone));
        a.note_list(&h, br#"{"fetch":1}"#, h.ip, since);
        assert!(a.there.lock().unwrap().is_empty());
        tokio::time::sleep(AGAIN_AFTER * 2).await;
        assert_eq!(m.asked.load(Ordering::Relaxed), 2);
        // it is still there after all (the removal could not be saved), or another one is taken away
        a.forget("h2");
        assert_eq!(asks(&a, &h, &l).await, Err(Fail::Busy("now")));
    }

    #[test]
    fn a_book_is_read_strictly() {
        let read = |v: Value| check_book(v.to_string().as_bytes());
        let ok = |s, w| read(book(line(s, w))).is_some();
        for (s, w) in [
            ("wait", Value::Null),
            ("line", json!("turn")),
            ("line", json!("held")),
            ("details", Value::Null),
            ("fetching", json!("held")),
            ("there", Value::Null),
            ("no", json!("cleared")),
        ] {
            assert!(ok(s, w), "{s}");
        }
        for (s, w) in [
            ("done", Value::Null),
            ("no", Value::Null),
            ("no", json!("withdrawn")),
            ("line", Value::Null),
            ("wait", json!("held")),
            ("there", json!(1)),
        ] {
            assert!(!ok(s, w), "{s}");
        }
        for (k, v) in [
            ("rid", json!("01")),
            ("rid", json!("010101010101010A")),
            ("h", json!("zz")),
            ("n", json!(5)),
            ("at", json!(-1)),
            ("f", json!([2, 1])),
            ("f", json!([])),
            ("done", json!(3)),
            ("total", json!(1u64 << 53)),
            ("total", json!("2")),
        ] {
            let mut l = line("there", Value::Null);
            l[k] = v;
            assert_eq!(read(book(l)), None, "{k}");
        }
        let with = |k: &str, v: Value| {
            let mut b = book(line("there", Value::Null));
            b[k] = v;
            read(b)
        };
        assert_eq!(with("v", json!(2)), None);
        assert_eq!(with("ask", json!(0)), None);
        assert_eq!(with("room", json!({ "of": 5 })), None);
        let many = vec![line("there", Value::Null); wants::LINES + 1];
        assert_eq!(with("wants", json!(many)), None);
        // what it does not know goes no further, and a name is words only
        let mut l = line("there", Value::Null);
        l["n"] = json!("A \u{202e}film\n");
        l["path"] = json!("/home");
        let mut b = book(l);
        b["room"] = json!({ "of": 5, "left": 3, "x": 1 });
        let got = read(b).unwrap();
        assert_eq!(got["wants"][0]["n"], "A film");
        assert!(!got.to_string().contains("path") && !got.to_string().contains('x'));
        for bad in ["", "[]", "null", "{"] {
            assert_eq!(check_book(bad.as_bytes()), None);
        }
    }

    #[test]
    fn a_body_of_the_page_names_a_torrent_and_nothing_else() {
        let body = |s: &str| ask_body(s.replace("HASH", HASH).as_bytes()).map(|x| x.0);
        assert_eq!(
            body(r#"{"hash":"HASH","name":"A film","len":5,"files":[0,2]}"#),
            Some(json!({ "v": 1, "op": "ask", "h": HASH, "n": "A film", "len": 5, "f": [0, 2] }))
        );
        assert!(body(r#"{"hash":"HASH","name":"A film"}"#).is_some());
        for bad in [
            r#"{"hash":"HASH"}"#,
            r#"{"hash":"abc","name":"A film"}"#,
            r#"{"hash":"HASH","name":""}"#,
            r#"{"hash":"HASH","name":"A film","files":[]}"#,
            r#"{"hash":"HASH","name":"A film","files":[2,1]}"#,
            r#"{"hash":"HASH","name":"A film","trackers":["x"]}"#,
            r#"{"hash":"HASH","name":"A film","path":"x"}"#,
            "[]",
        ] {
            assert_eq!(body(bad), None, "{bad}");
        }
    }

    /// One client, the pair list's, and the page never gets a secret or a pair's id.
    #[test]
    fn it_goes_the_lists_way_and_no_other() {
        let code = include_str!("want_ask.rs");
        let code = &code[..code.find("#[cfg(test)]").unwrap()];
        for no in ["reqwest", "client(", "TcpStream", "http://"] {
            assert!(!code.contains(no), "{no}");
        }
        assert_eq!(code.matches("remotes::send_want(").count(), 1);
        let to = include_str!("remotes.rs");
        let to = &to[to.find("pub async fn send_want").unwrap()..];
        let to = &to[..to.find("\n}\n").unwrap()];
        for yes in [
            "dest_allowed(scope, ip, h.port)",
            "crate::beside::send(scope, h, ip, ",
            "attempts(h.ip, h.alt, tailscale)",
            "first_of(&addrs, within, ask)",
        ] {
            assert!(to.contains(yes), "{yes}");
        }
    }
}
