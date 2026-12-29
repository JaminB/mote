//! Asking another Mote to download something there (#280): the other side of `want_host.rs`. The page's request is
//! signed and sealed here with the pair's secret, which the page never sees, and goes the way that Mote's list goes
//! (`remotes::send_want`). Only a Mote whose list said `"fetch": 1` is asked. Nothing is kept on disk: what was asked
//! for stands in that Mote's own book, and its answer is checked (`check_book`) before the page gets it.

use crate::{
    nearby::Host,
    relay::Pid,
    relay_pull::{conflict_ok, Counter},
    remotes::{self, RelayErr, Scope},
    share::clean_text,
    wants::{self, seal_request},
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

/// A look within this time gets the last answer: that Mote takes one a second of a pair.
const LOOK_FOR: Duration = Duration::from_secs(2);
/// One request, over every address and with the second try.
const WITHIN: Duration = Duration::from_secs(10);
const AGAIN_AFTER: Duration = Duration::from_millis(1100);
/// Larger than any time or size, and exact in JavaScript.
const NUMBER_MAX: u64 = 1 << 53;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Fail {
    /// Its list does not say that this one may ask, or it does not take the request (any more).
    NotAllowed,
    /// `open`, `burst`, or `now` for its places taken at this moment.
    Busy(&'static str),
    Unreachable,
    BadAnswer,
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
    counter: Mutex<Counter>,
    /// One request at a time: an older answer never comes after a newer one. With the last answer.
    last: tokio::sync::Mutex<Option<(Instant, Said)>>,
}

#[derive(Default)]
pub struct Asker {
    there: Mutex<HashMap<String, Arc<There>>>,
}

/// A list's word on asking: exactly `"fetch": 1`.
fn list_may(list: &[u8]) -> bool {
    let v: Option<Value> = serde_json::from_slice(list).ok();
    v.is_some_and(|v| v.get("fetch") == Some(&json!(1)))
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

    /// Every list of it that came says whether it may be asked.
    pub fn note_list(&self, h: &Host, list: &[u8]) {
        *self.of(h).may.lock().unwrap() = Some(list_may(list));
    }

    /// One request, and that Mote's book. `op`: a body that `wants::parse_op` takes.
    pub async fn ask(&self, scope: Scope, h: &Host, tailscale: Option<bool>, op: &Value) -> Said {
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
    async fn may(&self, scope: Scope, h: &Host, tailscale: Option<bool>) -> Result<bool, Fail> {
        if let Some(may) = *self.may.lock().unwrap() {
            return Ok(may);
        }
        // this bridge started again while the page stood open
        let (list, _) = remotes::fetch_sealed(scope, h, tailscale, None, WITHIN).await?;
        let may = list_may(&list);
        *self.may.lock().unwrap() = Some(may);
        Ok(may)
    }

    async fn send(&self, scope: Scope, h: &Host, tailscale: Option<bool>, op: &Value) -> Said {
        if !self.may(scope, h, tailscale).await? {
            return Err(Fail::NotAllowed);
        }
        let plain = op.to_string();
        let pid = Pid::parse(&h.pid).ok_or(Fail::BadAnswer)?;
        let mut waited = false;
        // a 409 says its epoch, which changes when it starts; an empty 429, that it was too soon
        for _ in 0..4 {
            let sent = || {
                let (epoch, c) = self.counter.lock().unwrap().take()?;
                seal_request(&h.secret, pid, epoch, c, plain.as_bytes())
            };
            let (r, status, sealed) = remotes::send_want(scope, h, tailscale, sent, WITHIN).await?;
            let opened = r.open_answer(&h.secret, status, &sealed);
            match (status, opened) {
                (200, Some(b)) => return check_book(&b).ok_or(Fail::BadAnswer),
                (409, Some(b)) => {
                    let (epoch, next) = conflict_ok(&b).ok_or(Fail::BadAnswer)?;
                    self.counter.lock().unwrap().learn(epoch, next);
                }
                (429, Some(b)) => return Err(busy(&b).map_or(Fail::BadAnswer, Fail::Busy)),
                (429, None) if !waited => {
                    waited = true;
                    tokio::time::sleep(AGAIN_AFTER).await;
                }
                (429, None) => return Err(Fail::Busy("now")),
                (404, _) => {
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
        known.then_some(())?;
        let files: Option<Vec<u32>> = serde_json::from_value(l.get("f")?.clone()).ok()?;
        files.as_deref().is_none_or(wants::files_ok).then_some(())?;
        Some(json!({
            "rid": crate::nearby::hex(&crate::nearby::unhex::<8>(word("rid")?)?),
            "h": crate::nearby::hex(&crate::nearby::unhex::<20>(word("h")?)?),
            "n": clean_text(word("n")?, 120), "f": files, "at": number(l.get("at")?)?, "state": state, "why": why,
            "done": number(l.get("done")?)?, "total": total,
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
            let (r, mac) = Request::parse("p0000001", q.as_deref(), &body).unwrap();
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
        a.ask(Scope::TestLoopback, h, Some(false), op).await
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
            a.note_list(&h, br#"{"fetch":0}"#);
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
        a.note_list(&h, br#"{"fetch":1}"#);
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
            ("done", json!(1u64 << 54)),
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
            "client()?",
            "first_of(&attempts(h.ip, h.alt, tailscale)",
        ] {
            assert!(to.contains(yes), "{yes}");
        }
    }
}
