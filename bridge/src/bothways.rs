//! Four digits, both directions. The wire format and what is defended against are in `API.md` ("Both directions with
//! four digits").
//!
//! A four-digit knock lets the asking bridge in. Its reveal may offer the other direction as well (`Back`, as a play
//! link's claim does). Then one typing and one press do both:
//!
//! * **The one that is asked** learns from the typed digits that nobody is between. It tries the other one for
//!   `RETURN_MS`, at the address the knock came from, and stores it only once its sealed list opened (`Return`).
//! * **The one that asks** learns nothing from the digits: somebody between could say `yes` himself. So its pair is only held
//!   (`Hold`), beside the pairs and not among them: no route finds it. Its owner looks at the other screen, which a stranger cannot
//!   make say "linked" with the digits of this very knock, and presses. Without the press the hold is over after `HOLD_S`.
//!
//! The offer is part of the pair's secret and never of the digits. It is sent after the other side's random value is
//! known; were the digits made with it, somebody between could try offers (a pair's id and a port are far more than
//! 10,000) until both screens show the same four.
//!
//! Both are in memory only: a restart leaves one direction, never an open one.

use crate::{
    nearby::{
        derive_with, on_link, AnswerErr, Host, KeyPair, Nearby, Net, Pair, Parties, MAX_PAIRS,
    },
    playlink::{back_secret, Back, Now, SKEW_S},
    remotes::MAX_REMOTES,
};
use serde_json::{json, Value};
use std::net::Ipv4Addr;

/// How long the asking side's owner has for the press (seconds).
pub const HOLD_S: u64 = 600;
/// The other side tries a little longer: its count begins first.
const RETURN_S: u64 = HOLD_S + 60;

/// The pair's secret of a knock that offered the other direction: the offer and the name are in it, so whoever
/// changes one of them on the way leaves no `yes` that fits.
pub fn secret(
    own: &KeyPair,
    peer: &[u8; 32],
    who: &Parties,
    back: &Back,
    name: &str,
) -> Option<[u8; 32]> {
    let more = [&back.bytes()[..], name.as_bytes()].concat();
    derive_with(own, peer, who, b"pair-both", &more)
}

/// Until when: over by either clock is over, as for a play link.
#[derive(Clone, Copy)]
struct Until {
    mono: u64,
    from: u64,
    secs: u64,
}

impl Until {
    fn after((mono, now): Now, secs: u64) -> Until {
        Until {
            mono: mono + secs * 1000,
            from: now,
            secs: now + secs,
        }
    }
    fn over(&self, (mono, now): Now) -> bool {
        mono >= self.mono || now >= self.secs || now + SKEW_S < self.from
    }
    fn left(&self, mono: u64) -> u64 {
        self.mono.saturating_sub(mono).div_ceil(1000)
    }
}

/// The asking side's pair before its owner's press. No `Debug`: it holds a secret.
pub struct Hold {
    pid: String,
    /// The bridge that let this one in by the same knock, and its secret: gone or linked anew, the hold is over.
    host: String,
    link: [u8; 32],
    /// The four digits of that knock. Two may be under way, one of them to a stranger with the same name: only these tell
    /// which of them the other screen speaks of.
    code: String,
    until: Until,
}

/// The other side: the bridge that offered to let this one in, not stored yet. No `Debug` either.
pub struct Return {
    /// The pair here made by the same knock, and its secret.
    pid: String,
    link: [u8; 32],
    host: Host,
    /// The digits that were typed: this screen shows them beside "linked".
    code: String,
    /// Its list opened, and there was no place for it. It is tried on.
    full: bool,
    until: Until,
}

/// What the next try is.
pub enum Next {
    Over,
    /// Its address is on no home network of this machine now.
    Away,
    Ask(Host),
}

/// What became of a bridge whose list opened.
#[derive(Debug, PartialEq, Eq)]
pub enum Returned {
    Stored,
    Full,
    Gone,
}

impl Return {
    pub fn new(
        b: &Back,
        pid: &str,
        link: &[u8; 32],
        (name, bid, ip, code): (&str, &str, Ipv4Addr, &str),
        now: Now,
    ) -> Return {
        Return {
            pid: pid.to_string(),
            link: *link,
            host: Host {
                id: String::new(), // made when it is stored
                pid: b.pid.clone(),
                secret: back_secret(link),
                bid: bid.to_string(),
                ip,
                port: b.port,
                alt: None,
                name: name.to_string(),
                added: now.1,
                pair: Some(pid.to_string()),
                sync: false,
                own: None,
            },
            code: code.to_string(),
            full: false,
            until: Until::after(now, RETURN_S),
        }
    }
}

/// The asking side's owner, about one hold.
#[derive(Debug, PartialEq, Eq)]
pub struct Confirm {
    pub pid: String,
    /// The other screen says "linked". `false`: it does not, so whatever let this one in goes too.
    pub yes: bool,
    pub stream: bool,
}

/// Exactly `{"pid", "yes": bool}`, and with a yes optionally `"stream": bool`.
pub fn parse_confirm(b: &[u8]) -> Option<Confirm> {
    use crate::nearby::{object, pid_ok, text};
    let m = object(b)?;
    let stream = match m.get("stream") {
        None => false,
        Some(s) => s.as_bool()?,
    };
    let yes = m.get("yes")?.as_bool()?;
    let fields = 2 + usize::from(m.contains_key("stream"));
    (m.len() == fields && (yes || !m.contains_key("stream"))).then_some(())?;
    Some(Confirm {
        pid: text(&m, "pid").filter(|p| pid_ok(p))?.to_string(),
        yes,
        stream,
    })
}

impl Nearby {
    /// Drops what is over, or has lost what it was made with. Before every look at either list.
    pub(crate) fn settle_both(&mut self, now: Now) {
        let d = &self.data;
        self.holds.retain(|h| {
            let its = |x: &&Host| x.id == h.host && x.secret == h.link;
            !h.until.over(now)
                && d.hosts
                    .iter()
                    .find(its)
                    .is_some_and(|x| !d.blocked.iter().any(|b| b.bid == x.bid))
        });
        self.returns.retain(|r| {
            !r.until.over(now) && d.pairs.iter().any(|p| p.pid == r.pid && p.secret == r.link)
        });
    }

    /// The bridge stored as `host` took up the offer `back`: this one's pair for it waits for the owner. `code`: the four
    /// digits of that knock.
    pub fn hold(&mut self, back: Back, (host, code): (&str, &str), now: Now) {
        self.settle_both(now);
        let Some(h) = self.data.hosts.iter().find(|h| h.id == host) else {
            return;
        };
        let hold = Hold {
            pid: back.pid,
            host: h.id.clone(),
            link: h.secret,
            code: code.to_string(),
            until: Until::after(now, HOLD_S),
        };
        self.holds.retain(|x| x.host != hold.host);
        self.holds.push(hold);
    }

    /// Does the device `who` (named as for `set_own`) wait for that press? Until then nobody knows that it is the one the owner
    /// thinks of, so it is neither "mine" nor kept in step: this bridge sends nothing to it on its own.
    pub(crate) fn waits(&self, who: &str) -> bool {
        self.holds.iter().any(|h| h.host == who || h.pid == who)
    }

    /// How many wait for the owner's press here.
    pub fn held_pairs(&self, mono: u64) -> usize {
        self.holds.iter().filter(|h| h.until.left(mono) > 0).count()
    }

    /// "Yes, its screen says that we are linked": only now there is a pair, and it may play from here if `stream`. The
    /// route that calls it takes it only from this bridge's own computer. -> false: no such hold (any more)
    pub fn confirm<E>(
        &mut self,
        now: Now,
        c: &Confirm,
        save: impl FnOnce(&crate::nearby::Data) -> Result<(), E>,
    ) -> Result<bool, AnswerErr<E>> {
        self.settle_both(now);
        let Some(h) = self.holds.iter().find(|h| h.pid == c.pid) else {
            return Ok(false);
        };
        let Some(x) = self.data.hosts.iter().find(|x| x.id == h.host) else {
            return Ok(false);
        };
        let pair = Pair {
            pid: h.pid.clone(),
            secret: back_secret(&h.link),
            name: x.name.clone(),
            bid: x.bid.clone(),
            ip: x.ip,
            made: now.1,
            stream: c.stream,
            via: None,
            new: false,
            fetch: false,
            fetch_ask: false,
            fetch_room: None,
            sync: false,
            plugins: false,
            own: None,
            back: None,
        };
        let host = h.host.clone();
        let add = |d: &mut crate::nearby::Data| {
            // the same bridge again takes its own place; a `bid` from another address is only a claim, and takes none
            d.pairs.retain(|p| p.bid != pair.bid || p.ip != pair.ip);
            if d.pairs.len() >= MAX_PAIRS {
                return Err(AnswerErr::Full);
            }
            if d.pairs.iter().any(|p| p.pid == pair.pid) {
                return Err(AnswerErr::Gone); // another one got that id meanwhile
            }
            // whose it is, is asked of the two as of one new device
            for x in d.hosts.iter_mut().filter(|x| x.id == host) {
                (x.pair, x.own, x.sync) = (Some(pair.pid.clone()), None, false);
            }
            let pid = pair.pid.clone();
            d.pairs.push(pair);
            d.met_too(&host, &pid);
            Ok(())
        };
        crate::share::commit(&mut self.data, add, |d| save(d).map_err(AnswerErr::Save))?;
        self.holds.retain(|h| h.pid != c.pid);
        Ok(true)
    }

    /// "Its screen does not say so": whoever said yes was not that bridge. The hold goes, and the entry that came with it.
    /// -> that entry's id, `None`: no such hold
    pub fn refuse<E>(
        &mut self,
        now: Now,
        pid: &str,
        save: impl FnOnce(&crate::nearby::Data) -> Result<(), E>,
    ) -> Result<Option<String>, E> {
        self.settle_both(now);
        let Some(host) = self.holds.iter().find(|h| h.pid == pid) else {
            return Ok(None);
        };
        let host = host.host.clone();
        let without = |d: &mut crate::nearby::Data| {
            d.hosts.retain(|h| h.id != host);
            Ok(())
        };
        crate::share::commit(&mut self.data, without, save)?;
        self.holds.retain(|h| h.pid != pid);
        self.out.retain(|o| o.remote.as_ref() != Some(&host));
        Ok(Some(host))
    }

    /// Is there a place for one more bridge to ask? `links`: those connected by a link. What is still tried counts.
    pub fn room_to_return(&self, links: usize) -> bool {
        self.data.hosts.len() + links + self.returns.len() < MAX_REMOTES
    }

    /// The next try of the bridge that the pair `pid` offered to let this one into. `nets`: the home networks now; the
    /// one that the knock came from may be gone since, and its address then belongs to somebody else.
    pub fn returning(&mut self, pid: &str, nets: &[Net], now: Now) -> Next {
        self.settle_both(now);
        match self.returns.iter().find(|r| r.pid == pid) {
            None => Next::Over,
            Some(r) if on_link(nets, r.host.ip).is_none() => Next::Away,
            Some(r) => Next::Ask(r.host.clone()),
        }
    }

    /// Its sealed list opened: it is one to ask from now on, as the entry `id`. It takes no other entry's place, whatever `bid`
    /// it claims: that an entry does not answer, or is refused without a seal, anybody at its address can bring about.
    pub fn returned<E>(
        &mut self,
        pid: &str,
        (id, name): (String, String),
        links: usize,
        now: Now,
        save: impl FnOnce(&crate::nearby::Data) -> Result<(), E>,
    ) -> Result<Returned, E> {
        self.settle_both(now);
        let Some(r) = self.returns.iter_mut().find(|r| r.pid == pid) else {
            return Ok(Returned::Gone);
        };
        r.full = self.data.hosts.len() + links >= MAX_REMOTES;
        if r.full {
            return Ok(Returned::Full);
        }
        // what the owner said of its pair meanwhile holds for this direction too: they are one device
        let said = self.data.pairs.iter().find(|p| p.pid == pid);
        let (own, sync) = said.map_or((None, false), |p| (p.own, p.sync));
        let new = Host {
            id,
            name,
            added: now.1,
            own,
            sync,
            ..r.host.clone()
        };
        let put = |d: &mut crate::nearby::Data| {
            let id = new.id.clone();
            d.hosts.push(new);
            d.met_too(pid, &id);
            Ok(())
        };
        crate::share::commit(&mut self.data, put, save)?;
        self.returns.retain(|r| r.pid != pid);
        Ok(Returned::Stored)
    }

    /// For the page that has to ask its owner: what is held, never a secret.
    /// `own`: to a page on this bridge's own computer, which alone can press: with the digits.
    pub(crate) fn confirm_json(&self, mono: u64, own: bool) -> Value {
        let of = |h: &Hold| {
            let x = self.data.hosts.iter().find(|x| x.id == h.host)?;
            let left = h.until.left(mono);
            let mut v = json!({ "pid": h.pid, "name": x.name, "ip": x.ip.to_string(), "remote": x.id, "left": left });
            if own {
                v["code"] = h.code.as_str().into();
            }
            (left > 0).then_some(v)
        };
        self.holds.iter().filter_map(of).collect()
    }

    /// The pairs whose own bridge is tried, until its owner's press there.
    pub(crate) fn returns_json(&self, mono: u64) -> Value {
        let live = self.returns.iter().filter(|r| r.until.left(mono) > 0);
        live.map(
            |r| json!({ "pid": r.pid, "code": r.code, "full": r.full, "left": r.until.left(mono) }),
        )
        .collect()
    }
}

#[cfg(test)]
mod tests {
    //! Both sides in process, without a socket: what is defended against, one test each (`API.md`).
    use super::*;
    use crate::nearby::*;
    use crate::wants::{Door, Request};

    const DESK: &str = "aaaaaaaaaaaaaaaa";
    const LAPTOP: &str = "bbbbbbbbbbbbbbbb";
    const AT: &str = "192.168.1.33";
    const OFFER: &str = "p0000abc";
    const T0: u64 = 1_800_000_000;

    fn ip(s: &str) -> Ipv4Addr {
        s.parse().unwrap()
    }

    fn home() -> Vec<Net> {
        vec![Net {
            ip: ip("192.168.1.20"),
            mask: ip("255.255.255.0"),
        }]
    }

    fn saved(_: &Data) -> Result<(), ()> {
        Ok(())
    }

    fn at(ms: u64) -> Now {
        (ms, T0 + ms / 1000)
    }

    fn mote(bid: &str) -> Nearby {
        let d = Data {
            bid: bid.into(),
            ..Data::default()
        };
        let mut n = Nearby::new(d).unwrap().0;
        n.data.show_on("192.168.1.0/24");
        n
    }

    fn back() -> Back {
        Back {
            pid: OFFER.into(),
            port: 6683,
        }
    }

    fn found(n: &Nearby) -> Found {
        let (ip, port) = (ip("192.168.1.20"), 6683);
        Found {
            bid: n.data.bid.clone(),
            name: "desk".into(),
            ip,
            port,
            pk: n.public_key(),
            also: vec![],
        }
    }

    fn laptop_asks(desk: &Nearby, offer: Option<Back>) -> Asker {
        Asker::with_offer(&found(desk), LAPTOP, "laptop", offer).unwrap()
    }

    fn hear(desk: &mut Nearby, now: u64, src: &str, body: &Value) -> (u16, Value) {
        let Some(k) = parse_knock(body.to_string().as_bytes()) else {
            return (400, Value::Null);
        };
        let (s, v) = desk.knock(now, ip(src), &home(), &k);
        (s, v.unwrap_or(Value::Null))
    }

    fn turn(desk: &mut Nearby, a: &mut Asker, now: u64) -> Step {
        let (s, v) = hear(desk, now, AT, &a.body());
        a.step(s, &v)
    }

    fn facts() -> Facts<'static> {
        Facts {
            name: "x",
            here: None,
            nets: vec![],
            port: true,
            own: true,
        }
    }

    fn code(n: &mut Nearby, now: u64) -> String {
        let v = n.view(now, &facts());
        v["asking"][0]["code"].as_str().unwrap().to_string()
    }

    /// The owner at `n` types the digits of the one request.
    fn typed(n: &mut Nearby, now: u64, both: bool) {
        let v = n.view(now, &facts());
        let v = Verdict {
            rid: v["asking"][0]["rid"].as_str().unwrap().into(),
            allow: true,
            block: false,
            stream: true,
            back: both,
        };
        n.answer(now, T0 + now / 1000, &v, saved).unwrap();
    }

    /// What `api.rs` does with a yes.
    fn kept(n: &mut Nearby, a: &Asker, pid: String, now: u64) {
        let h = Host {
            id: "0000000a".into(),
            pid,
            secret: a.secret(),
            bid: DESK.into(),
            ip: ip("192.168.1.20"),
            port: 6683,
            alt: None,
            name: "desk".into(),
            added: 1,
            pair: None,
            sync: false,
            own: None,
        };
        let id = n.data.put_host(h).id;
        if let Some(b) = a.noted() {
            n.hold(b, (&id, &a.code().unwrap()), at(now));
        }
    }

    /// The knock, the digits and the yes: Laptop holds its pair for Desk, Desk tries Laptop.
    fn linked() -> (Nearby, Nearby) {
        let (mut desk, mut laptop) = (mote(DESK), mote(LAPTOP));
        let mut a = laptop_asks(&desk, Some(back()));
        assert_eq!(turn(&mut desk, &mut a, 0), Step::Reveal);
        assert_eq!(turn(&mut desk, &mut a, 1), Step::Wait);
        assert_eq!(code(&mut desk, 2), a.code().unwrap());
        assert_eq!(desk.view(2, &facts())["asking"][0]["both"], true);
        assert!(desk.returns.is_empty(), "nothing before the digits");
        typed(&mut desk, 2, true);
        let Step::Yes(pid) = turn(&mut desk, &mut a, 2000) else {
            panic!("allowed")
        };
        kept(&mut laptop, &a, pid, 2000);
        (desk, laptop)
    }

    fn tried(n: &mut Nearby, pid: &str, now: u64) -> Option<Host> {
        match n.returning(pid, &home(), at(now)) {
            Next::Ask(h) => Some(h),
            Next::Over | Next::Away => None,
        }
    }

    fn named(id: &str) -> (String, String) {
        (id.into(), "laptop".into())
    }

    /// Desk asks Laptop for its list, as it does until that opens.
    fn desk_reads(desk: &mut Nearby, laptop: &mut Nearby, now: u64) -> Result<[u8; 32], u16> {
        let pid = desk.data.pairs.last().unwrap().pid.clone();
        let h = tried(desk, &pid, now).expect("still tried");
        list_of(laptop, now, &h.pid, &h.secret)
    }

    fn list_of(n: &mut Nearby, now: u64, pid: &str, secret: &[u8; 32]) -> Result<[u8; 32], u16> {
        let nonce = "000102030405060708090a0b";
        let path = list_path(secret, pid, nonce, None);
        let m = path.rsplit_once("m=").unwrap().1;
        n.check_pair(now, pid, (nonce, "", m))
    }

    fn sealed(door: Door, pid: &str, secret: &[u8; 32]) -> (Request, String) {
        let r = Request {
            door,
            pid: crate::relay::Pid::parse(pid).unwrap(),
            epoch: [1; 8],
            counter: 1,
            nonce: [0; 12],
            body_sha: [0; 32],
        };
        let m = hex(&r.tag(secret));
        (r, m)
    }

    /// Everything Laptop's share listener would be asked under the offered pair, with the right secret. -> what was let in
    fn let_in(n: &mut Nearby, now: u64, pid: &str, secret: &[u8; 32]) -> Vec<&'static str> {
        let mut out = vec![];
        if list_of(n, now, pid, secret).is_ok() {
            out.push("list");
        }
        let r = crate::relay::Request {
            pid: crate::relay::Pid::parse(pid).unwrap(),
            ask: crate::relay::Ask::Have,
            tid: [1; 20],
            epoch: [1; 8],
            c: 1,
            n: [0; 12],
        };
        if n.check_relay(&r, &hex(&r.tag(secret))).is_ok() {
            out.push("pieces");
        }
        let (r, m) = sealed(Door::Want, pid, secret);
        if n.check_want(&r, &m).is_ok() {
            out.push("want");
        }
        let (r, m) = sealed(Door::Sync, pid, secret);
        if n.check_sync(&r, &m).is_ok() {
            out.push("sync");
        }
        let (r, m) = sealed(Door::Nudge, pid, secret);
        if n.check_nudge(&r, &m).is_ok() {
            out.push("nudge");
        }
        if n.tells_plugins(Some(pid)) {
            out.push("plugins");
        }
        if n.streams(pid) || n.asks(pid).is_some() || !n.fetching().is_empty() {
            out.push("switches");
        }
        out
    }

    fn yes(stream: bool) -> Confirm {
        Confirm {
            pid: OFFER.into(),
            yes: true,
            stream,
        }
    }

    #[test]
    fn a_held_pair_answers_nothing_on_any_route_until_the_owners_press() {
        let (mut desk, mut laptop) = linked();
        let secret = desk.returns[0].host.secret;
        assert_eq!(desk_reads(&mut desk, &mut laptop, 3000), Err(404));
        assert!(let_in(&mut laptop, 5000, OFFER, &secret).is_empty());
        assert!(laptop.data.pairs.is_empty() && laptop.streaming().is_empty());
        // every switch of a pair refuses it too, and its file does not know it
        assert_eq!(laptop.set_stream(OFFER, true, saved), Ok(false));
        let on = PairChange::Fetch(true);
        assert_eq!(laptop.set_fetch(OFFER, on, saved), Ok(FetchSet::Missing));
        assert_eq!(laptop.set_sync(OFFER, true, saved), Ok(FetchSet::Missing));
        assert_eq!(laptop.seen(OFFER, saved), Ok(false));
        let file = String::from_utf8(laptop.data.file_bytes()).unwrap();
        assert!(!file.contains(OFFER) && !file.contains(&hex(&secret)));
        // the page is told what to ask, and no secret
        let v = laptop.view(5000, &facts());
        assert_eq!(
            v["confirm"],
            json!([{ "pid": OFFER, "name": "desk", "ip": "192.168.1.20", "remote": "0000000a", "left": 597,
                     "code": laptop.holds[0].code }])
        );
        for n in [&mut laptop, &mut desk] {
            let v = n.view(5000, &facts()).to_string();
            assert!(!v.contains(&hex(&secret)));
        }
        assert_eq!(laptop.held_pairs(5000), 1);
        // not saved: nothing opens, and it can be pressed again
        let no = laptop.confirm(at(6000), &yes(true), |_| Err(7));
        assert_eq!(no, Err(AnswerErr::Save(7)));
        assert!(let_in(&mut laptop, 7000, OFFER, &secret).is_empty());

        assert_eq!(laptop.confirm(at(8000), &yes(true), saved), Ok(true));
        assert_eq!(
            let_in(&mut laptop, 9000, OFFER, &secret)[..2],
            ["list", "pieces"]
        );
        let p = &laptop.data.pairs[0];
        assert!(p.stream && !p.fetch && !p.sync && !p.new && p.bid == DESK);
        assert_eq!(laptop.data.hosts[0].pair.as_deref(), Some(OFFER));
        assert!(laptop.data.hosts[0].secret != p.secret, "a key of its own");
        assert!(laptop.holds.is_empty());
        // and Desk, which had stored nothing so far, does now
        assert!(desk.data.hosts.is_empty());
        assert!(desk_reads(&mut desk, &mut laptop, 11_000).is_ok());
        let pid = desk.data.pairs[0].pid.clone();
        let failed = desk.returned(&pid, named("0000000b"), 0, at(11_000), |_| Err(7));
        assert!(failed == Err(7) && desk.data.hosts.is_empty());
        let done = desk.returned(&pid, named("0000000b"), 0, at(11_000), saved);
        assert_eq!(done, Ok(Returned::Stored));
        let h = &desk.data.hosts[0];
        assert!(h.pair.as_ref() == Some(&pid) && h.ip == ip(AT) && h.port == 6683);
        assert!(desk.returns.is_empty());
        let file = desk.data.file_bytes();
        assert!(Data::parse_file(&file).unwrap() == desk.data);
    }

    fn said(n: &mut Nearby, who: &str, own: Whose) -> Result<bool, AnswerErr<()>> {
        n.set_own(who, own, true, ("000000ff".into(), 0, 5), saved)
    }

    fn here(last: u8) -> (crate::home::Router, crate::home::Home) {
        let r = crate::home::tests::router("192.168.1.20", last);
        (r, crate::home::home_on(&[r], "192.168.1.0/24").unwrap())
    }

    /// The other parts beside a hold: an answer for the bridge that is waited for, the switch of every pair, a network kept.
    #[test]
    fn nothing_else_opens_what_waits_for_the_press() {
        let (desk, mut laptop) = linked();
        let secret = desk.returns[0].host.secret;
        let (router, home) = here(1);
        laptop.data.hide(&[]);
        laptop.data.homes_off = false;
        laptop.routers = vec![router];
        // where it was linked, as the bridge notes it with the yes
        assert!(laptop.data.linked_at("0000000a", home));
        let was = laptop.data.clone();
        for own in [Whose::Mine, Whose::Other] {
            assert_eq!(said(&mut laptop, "0000000a", own), Err(AnswerErr::Held));
            assert_eq!(said(&mut laptop, OFFER, own), Ok(false));
        }
        // whoever said yes would be sent this library
        assert_eq!(laptop.set_sync("0000000a", true, saved), Ok(FetchSet::New));
        assert_eq!(
            laptop.set_sync("0000000a", false, saved),
            Ok(FetchSet::Done)
        );
        assert_eq!(
            laptop.set_plugins(None, true, saved),
            Ok(false),
            "an older page's switch"
        );
        assert!(laptop.data == was && !laptop.at_home("192.168.1.0/24"));
        assert!(let_in(&mut laptop, 5000, OFFER, &secret).is_empty());
        // pressed: still nothing but what the press says, until the owner says whose it is
        assert_eq!(laptop.confirm(at(6000), &yes(false), saved), Ok(true));
        assert_eq!(let_in(&mut laptop, 7000, OFFER, &secret), ["list", "nudge"]);
        assert!(!laptop.at_home("192.168.1.0/24"));
        assert_eq!(said(&mut laptop, OFFER, Whose::Mine), Ok(true));
        assert_eq!(
            let_in(&mut laptop, 9000, OFFER, &secret),
            ["list", "pieces", "want", "sync", "nudge", "plugins", "switches"]
        );
        assert!(laptop.data.hosts[0].sync && laptop.at_home("192.168.1.0/24"));
        // it holds by either direction
        laptop.data.hosts.clear();
        assert!(laptop.at_home("192.168.1.0/24"));
        // over without a press: one direction, as from a bridge that offers nothing
        let (_, mut laptop) = linked();
        laptop.settle(at(2000 + HOLD_S * 1000));
        assert_eq!(said(&mut laptop, "0000000a", Whose::Mine), Ok(true));
    }

    /// The owner of the side that typed may say whose it is before the other one pressed.
    #[test]
    fn what_was_said_of_the_pair_holds_for_the_direction_that_comes_later() {
        for (own, sync) in [
            (Some(Whose::Mine), true),
            (Some(Whose::Other), false),
            (None, false),
        ] {
            let (mut desk, mut laptop) = linked();
            let pid = desk.data.pairs[0].pid.clone();
            let (_, home) = here(1);
            desk.data.hide(&[]);
            desk.data.homes_off = false;
            assert!(desk.data.linked_at(&pid, home.clone()));
            if let Some(own) = own {
                assert_eq!(said(&mut desk, &pid, own), Ok(true));
            }
            assert!(
                desk.data.hosts.is_empty(),
                "nothing to ask before the press there"
            );
            assert_eq!(laptop.confirm(at(3000), &yes(true), saved), Ok(true));
            assert!(desk_reads(&mut desk, &mut laptop, 4000).is_ok());
            let done = desk.returned(&pid, named("0000000b"), 0, at(4000), saved);
            assert_eq!(done, Ok(Returned::Stored));
            let h = &desk.data.hosts[0];
            assert!(h.own == own && h.sync == sync);
            assert_eq!(
                desk.data.found_at().len(),
                usize::from(own == Some(Whose::Mine))
            );
            assert_eq!(
                desk.data.met.len(),
                if own == Some(Whose::Other) { 0 } else { 2 }
            );
        }
    }

    #[test]
    fn the_press_without_the_tick_gives_the_list_only() {
        let (desk, mut laptop) = linked();
        let secret = desk.returns[0].host.secret;
        assert_eq!(laptop.confirm(at(3000), &yes(false), saved), Ok(true));
        assert_eq!(let_in(&mut laptop, 5000, OFFER, &secret), ["list", "nudge"]);
        assert_eq!(
            laptop.confirm(at(6000), &yes(true), saved),
            Ok(false),
            "once"
        );
        assert!(!laptop.data.pairs[0].stream);
    }

    #[test]
    fn a_hold_that_is_never_confirmed_is_over_by_either_clock_and_by_a_restart() {
        let end = HOLD_S * 1000;
        for now in [
            (2000 + end, T0 + 5),    // the clock stood still
            (3000, T0 + 2 + HOLD_S), // this run's did, in sleep
            (3000, T0 - SKEW_S - 1), // set back
        ] {
            let (_, mut laptop) = linked();
            assert_eq!(laptop.confirm(now, &yes(true), saved), Ok(false));
            assert!(laptop.data.pairs.is_empty() && laptop.holds.is_empty());
        }
        let (mut desk, mut laptop) = linked();
        assert_eq!(laptop.held_pairs(1999 + end), 1);
        assert_eq!(laptop.held_pairs(2000 + end), 0);
        assert_eq!(laptop.view(2000 + end, &facts())["confirm"], json!([]));
        // Desk tries until after that and then no more; it has kept nothing of it
        let pid = desk.data.pairs[0].pid.clone();
        assert!(tried(&mut desk, &pid, 2000 + end).is_some());
        assert!(tried(&mut desk, &pid, 2 + RETURN_S * 1000).is_none());
        assert!(desk.data.hosts.is_empty());
        // after a restart neither side has anything
        let (_, laptop) = linked();
        let file = Data::parse_file(&laptop.data.file_bytes()).unwrap();
        let mut again = Nearby::new(file).unwrap().0;
        assert_eq!(again.confirm(at(3000), &yes(true), saved), Ok(false));
        assert!(again.data.pairs.is_empty());
    }

    #[test]
    fn a_hold_goes_with_the_link_it_came_with() {
        // that bridge forgotten, linked anew, or blocked
        let changes: [fn(&mut Data); 3] = [
            |d| d.hosts.clear(),
            |d| d.hosts[0].secret = [9; 32],
            |d| {
                d.blocked.push(Blocked {
                    bid: DESK.into(),
                    name: "desk".into(),
                    at: 1,
                })
            },
        ];
        for change in changes {
            let (_, mut laptop) = linked();
            change(&mut laptop.data);
            assert_eq!(laptop.confirm(at(3000), &yes(true), saved), Ok(false));
            assert!(laptop.data.pairs.is_empty());
        }
        // and Desk tries no more once it took Laptop's access away
        let (mut desk, _) = linked();
        let pid = desk.data.pairs[0].pid.clone();
        desk.unpair(&pid, false, saved).unwrap();
        assert!(tried(&mut desk, &pid, 3000).is_none());
    }

    // ---- somebody in between ----

    #[test]
    fn somebody_between_who_says_yes_himself_gets_no_answer() {
        // Mallory answers Laptop as Desk would, and nobody typed anything on Desk
        let (mut mallory, mut laptop) = (mote(DESK), mote(LAPTOP));
        let mut desk = mote(DESK);
        let mut a = laptop_asks(&mallory, Some(back()));
        let mut relay = laptop_asks(&desk, Some(back()));
        for t in [0, 1] {
            turn(&mut mallory, &mut a, t);
            turn(&mut desk, &mut relay, t);
        }
        assert_ne!(a.secret(), relay.secret());
        typed(&mut mallory, 2, true);
        let Step::Yes(pid) = turn(&mut mallory, &mut a, 2000) else {
            panic!("he can")
        };
        kept(&mut laptop, &a, pid, 2000);
        let secret = mallory.returns[0].host.secret;
        assert!(let_in(&mut laptop, 3000, OFFER, &secret).is_empty());
        assert!(desk.data.pairs.is_empty() && desk.returns.is_empty());
        // Desk's screen does not say "linked": that word takes away what he was stored as, too
        assert_eq!(laptop.refuse(at(3500), OFFER, |_| Err(7)), Err(7));
        assert_eq!(laptop.data.hosts.len(), 1);
        let gone = laptop.refuse(at(4000), OFFER, saved);
        assert_eq!(gone, Ok(Some("0000000a".into())));
        assert!(laptop.data.hosts.is_empty() && laptop.holds.is_empty());
        assert_eq!(laptop.confirm(at(5000), &yes(true), saved), Ok(false));
        assert_eq!(laptop.refuse(at(5000), OFFER, saved), Ok(None));
    }

    #[test]
    fn of_two_asks_at_once_each_question_has_the_digits_of_its_own() {
        // Mallory answered the search as a second "desk", and the owner asked both. The digits typed on Desk are Desk's
        let (mut desk, mut mallory) = (mote(DESK), mote("cccccccccccccccc"));
        let mut laptop = mote(LAPTOP);
        let other = |port| Back {
            pid: "p0000abd".into(),
            port,
        };
        let mut real = laptop_asks(&desk, Some(back()));
        let mut false_one = laptop_asks(&mallory, Some(other(6683)));
        while real.code().is_none() || real.code() == false_one.code() {
            turn(&mut desk, &mut real, 0);
            turn(&mut mallory, &mut false_one, 0);
            if real.code() == false_one.code() {
                (desk, mallory) = (mote(DESK), mote("cccccccccccccccc"));
                real = laptop_asks(&desk, Some(back()));
                false_one = laptop_asks(&mallory, Some(other(6683)));
            }
        }
        turn(&mut desk, &mut real, 1);
        turn(&mut mallory, &mut false_one, 1);
        typed(&mut desk, 2, true);
        typed(&mut mallory, 2, true);
        for (n, a, id) in [
            (&mut mallory, &mut false_one, "0000000d"),
            (&mut desk, &mut real, "0000000a"),
        ] {
            let Step::Yes(pid) = turn(n, a, 2000) else {
                panic!("both say yes")
            };
            let mut h = linked().1.data.hosts.remove(0);
            (h.id, h.pid, h.secret) = (id.into(), pid, a.secret());
            h.bid = n.data.bid.clone();
            laptop.data.hosts.push(h);
            laptop.hold(a.noted().unwrap(), (id, &a.code().unwrap()), at(2000));
        }
        let v = laptop.view(3000, &facts());
        let digits = |i: usize| v["confirm"][i]["code"].as_str().unwrap().to_string();
        assert_eq!(digits(0), false_one.code().unwrap());
        assert_eq!(digits(1), real.code().unwrap());
        assert_ne!(digits(0), digits(1));
        // what Desk's screen says, beside "linked with laptop"
        let there = desk.view(3000, &facts());
        assert_eq!(there["returning"][0]["code"], digits(1).as_str());
        // the digits go to this computer's page alone
        let far = Facts {
            own: false,
            ..facts()
        };
        let far = laptop.view(3000, &far);
        assert!(far["confirm"][1].get("code").is_none() && far["confirm"][1]["pid"] == OFFER);
        // the yes to the right one leaves the other held, and it answers nothing
        assert_eq!(laptop.confirm(at(4000), &yes(true), saved), Ok(true));
        let theirs = mallory.returns[0].host.secret;
        assert!(let_in(&mut laptop, 5000, "p0000abd", &theirs).is_empty());
        assert!(laptop.data.pairs.len() == 1 && laptop.held_pairs(5000) == 1);
        assert!(laptop
            .refuse(at(6000), "p0000abd", saved)
            .unwrap()
            .is_some());
        assert!(laptop.data.hosts.len() == 1 && laptop.data.hosts[0].bid == DESK);
    }

    #[test]
    fn it_is_tried_only_on_a_network_this_machine_is_on_now() {
        let (mut desk, _) = linked();
        let pid = desk.data.pairs[0].pid.clone();
        let away = vec![Net {
            ip: ip("192.168.7.20"),
            mask: ip("255.255.255.0"),
        }];
        for nets in [away, vec![]] {
            assert!(matches!(desk.returning(&pid, &nets, at(3000)), Next::Away));
        }
        assert!(matches!(
            desk.returning(&pid, &home(), at(3000)),
            Next::Ask(_)
        ));
        assert!(matches!(
            desk.returning("p0000009", &home(), at(3000)),
            Next::Over
        ));
    }

    #[test]
    fn no_offer_changes_the_digits() {
        // who is between has Laptop's digits before he has to reveal to Desk: an offer that moved Desk's digits would
        // let him try offers until they fit
        let mut codes = std::collections::HashSet::new();
        for i in 0..20u16 {
            let mut desk = mote(DESK);
            let mut a = laptop_asks(&desk, Some(back()));
            turn(&mut desk, &mut a, 0);
            let mut body = a.body();
            body["both"] = json!({ "pid": format!("p00000{i:02x}"), "port": 7000 + i });
            assert_eq!(hear(&mut desk, 1, AT, &body).0, 200);
            assert_eq!(code(&mut desk, 2), a.code().unwrap(), "{i}");
            codes.insert(a.code());
        }
        assert!(codes.len() > 1, "digits of their own each time");
    }

    #[test]
    fn a_changed_offer_gives_no_yes() {
        let changes: [fn(&mut Value); 5] = [
            |b| b["both"]["port"] = 6684.into(),
            |b| b["both"]["pid"] = "p0000abd".into(),
            |b| b["name"] = "laptoq".into(),
            |b| b["name"] = "laptop ".into(),
            |b| {
                b.as_object_mut().unwrap().remove("both");
            },
        ];
        for (i, change) in changes.into_iter().enumerate() {
            let (mut desk, mut laptop) = (mote(DESK), mote(LAPTOP));
            let mut a = laptop_asks(&desk, Some(back()));
            assert_eq!(turn(&mut desk, &mut a, 0), Step::Reveal);
            let mut body = a.body();
            change(&mut body);
            // changed on the way each time, so that Desk sees one story
            let (s, v) = hear(&mut desk, 1, AT, &body);
            if s != 200 {
                assert_eq!(
                    desk.asking(2),
                    0,
                    "{i}: a name that does not fit is no request"
                );
                continue;
            }
            a.step(s, &v);
            typed(&mut desk, 2, true);
            let (s, v) = hear(&mut desk, 2000, AT, &body);
            assert_eq!(v["state"], "yes");
            assert_eq!(a.step(s, &v), Step::Bad, "{i}");
            assert!(a.noted().is_none());
            // what Desk tries now, nobody answers
            if let Some(r) = desk.returns.first() {
                let (pid, secret) = (r.host.pid.clone(), r.host.secret);
                assert!(let_in(&mut laptop, 3000, &pid, &secret).is_empty());
            }
        }
        // changed between the reveal and a later question: the ask is over
        let mut desk = mote(DESK);
        let mut a = laptop_asks(&desk, Some(back()));
        turn(&mut desk, &mut a, 0);
        turn(&mut desk, &mut a, 1);
        let mut body = a.body();
        body["both"]["port"] = 6684.into();
        assert_eq!(hear(&mut desk, 2000, AT, &body).0, 404);
        assert_eq!(desk.asking(2001), 0);
    }

    #[test]
    fn a_yes_says_truly_whether_the_offer_was_taken_up() {
        // an older page on Desk, or one without room: the word is no
        let (mut desk, mut laptop) = (mote(DESK), mote(LAPTOP));
        let mut a = laptop_asks(&desk, Some(back()));
        turn(&mut desk, &mut a, 0);
        turn(&mut desk, &mut a, 1);
        typed(&mut desk, 2, false);
        assert!(desk.returns.is_empty());
        let (s, v) = hear(&mut desk, 2000, AT, &a.body());
        assert_eq!(v["both"], false);
        // turned into a yes, or left out, on the way
        for lie in [json!(true), Value::Null, json!("true")] {
            let mut v = v.clone();
            v["both"] = lie;
            assert_eq!(a.step(s, &v), Step::Bad);
        }
        let Step::Yes(pid) = a.step(s, &v) else {
            panic!("one way")
        };
        kept(&mut laptop, &a, pid, 2000);
        assert!(laptop.holds.is_empty() && laptop.data.hosts.len() == 1);
    }

    // ---- a Mote that lies ----

    #[test]
    fn who_offers_cannot_take_the_place_of_another_bridge() {
        let attic = |n: &mut Nearby| {
            n.data.put_host(Host {
                id: "0000000c".into(),
                pid: "p0000009".into(),
                secret: [3; 32],
                bid: LAPTOP.into(), // what the one that asks claims to be
                ip: ip("192.168.1.44"),
                port: 6683,
                alt: None,
                name: "attic".into(),
                added: 1,
                pair: None,
                sync: true,
                own: None,
            })
        };
        let (mut desk, _) = linked();
        let old = attic(&mut desk);
        let pid = desk.data.pairs[0].pid.clone();
        let done = desk.returned(&pid, named("0000000b"), 0, at(3000), saved);
        assert_eq!(done, Ok(Returned::Stored));
        let hosts = &desk.data.hosts;
        assert!(hosts.len() == 2 && hosts[0] == old && hosts[1].id == "0000000b");
        // nor of a pair: it says to be the attic, from another address
        let (_, mut laptop) = linked();
        let mut p = desk.data.pairs[0].clone();
        (p.pid, p.bid, p.ip) = ("p0000007".into(), DESK.into(), ip("192.168.1.44"));
        laptop.data.pairs = vec![p.clone()];
        assert_eq!(laptop.confirm(at(3000), &yes(true), saved), Ok(true));
        assert!(laptop.data.pairs.len() == 2 && laptop.data.pairs[0] == p);
    }

    #[test]
    fn there_are_eight_places_and_what_is_tried_counts() {
        let (mut desk, _) = linked();
        assert!(desk.room_to_return(MAX_REMOTES - 2));
        assert!(!desk.room_to_return(MAX_REMOTES - 1));
        let pid = desk.data.pairs[0].pid.clone();
        // filled up meanwhile: the page is told, and it is tried on
        let done = desk.returned(&pid, named("0000000b"), MAX_REMOTES, at(3000), saved);
        assert_eq!(done, Ok(Returned::Full));
        assert!(desk.data.hosts.is_empty());
        assert_eq!(desk.view(3000, &facts())["returning"][0]["full"], true);
        assert!(tried(&mut desk, &pid, 4000).is_some());
        let done = desk.returned(&pid, named("0000000b"), MAX_REMOTES - 1, at(5000), saved);
        assert_eq!(done, Ok(Returned::Stored));
        let done = desk.returned(&pid, named("0000000c"), 0, at(6000), saved);
        assert_eq!((done, desk.data.hosts.len()), (Ok(Returned::Gone), 1));
    }

    #[test]
    fn sixteen_pairs_are_the_most_and_an_id_taken_meanwhile_is_not_shared() {
        let pair = |i: usize, pid: String| {
            let (desk, _) = linked();
            Pair {
                pid,
                bid: format!("{i:016x}"),
                ..desk.data.pairs[0].clone()
            }
        };
        let (_, mut laptop) = linked();
        laptop.data.pairs = (0..MAX_PAIRS)
            .map(|i| pair(i, format!("p{i:07x}")))
            .collect();
        let full = laptop.confirm(at(3000), &yes(true), saved);
        assert_eq!(full, Err(AnswerErr::Full));
        // the same bridge again takes its own place
        laptop.data.pairs[3].bid = DESK.into();
        laptop.data.pairs[3].ip = ip("192.168.1.20");
        assert_eq!(laptop.confirm(at(3000), &yes(true), saved), Ok(true));
        assert_eq!(laptop.data.pairs.len(), MAX_PAIRS);
        assert!(!laptop.data.pairs.iter().any(|p| p.pid == "p0000003"));
        let (_, mut laptop) = linked();
        laptop.data.pairs = vec![pair(1, OFFER.into())];
        let gone = laptop.confirm(at(3000), &yes(true), saved);
        assert_eq!(gone, Err(AnswerErr::Gone));
        assert_eq!(laptop.data.pairs.len(), 1);
    }

    // ---- a replay ----

    #[test]
    fn what_was_heard_before_opens_nothing_again() {
        let mut desk = mote(DESK);
        let mut a = laptop_asks(&desk, Some(back()));
        let mut heard = vec![a.body()];
        turn(&mut desk, &mut a, 0);
        heard.push(a.body());
        turn(&mut desk, &mut a, 1);
        // the reveal from another address
        assert_eq!(hear(&mut desk, 2, "192.168.1.66", &heard[1]).0, 404);
        typed(&mut desk, 3, true);
        let (_, yes_heard) = hear(&mut desk, 2000, AT, &heard[1]);
        assert_eq!(yes_heard["state"], "yes");
        assert_eq!((desk.data.pairs.len(), desk.returns.len()), (1, 1));
        // the same knock later: a request with other digits, whose yes fits no key but the one that is gone
        let later = 100_000;
        assert_eq!(
            hear(&mut desk, later, AT, &heard[1]).0,
            404,
            "a reveal alone"
        );
        assert_eq!(hear(&mut desk, later, AT, &heard[0]).1["state"], "open");
        assert_eq!(hear(&mut desk, later + 1, AT, &heard[1]).1["state"], "wait");
        assert_eq!((desk.data.pairs.len(), desk.returns.len()), (1, 1));
        // the old yes to a new ask
        let mut b = laptop_asks(&desk, Some(back()));
        let open = json!({ "v": 1, "state": "open", "hn": "00".repeat(16), "both": true });
        assert_eq!(b.step(200, &open), Step::Reveal);
        assert_eq!(b.step(200, &yes_heard), Step::Bad);
        assert!(b.noted().is_none());
    }

    #[test]
    fn a_request_of_one_direction_opens_nothing_in_the_other() {
        let (desk, mut laptop) = linked();
        let h = desk.returns[0].host.clone();
        assert_eq!(list_of(&mut laptop, 3000, &h.pid, &h.secret), Err(404));
        // a key of the first direction opens nothing in the other, before and after
        let first = laptop.data.hosts[0].secret;
        assert!(let_in(&mut laptop, 4000, OFFER, &first).is_empty());
        laptop.confirm(at(5000), &yes(true), saved).unwrap();
        assert!(!let_in(&mut laptop, 6000, OFFER, &first).contains(&"list"));
    }

    // ---- an old Mote on either side ----

    #[test]
    fn a_mote_that_does_not_know_the_offer_is_asked_as_before() {
        let mut desk = mote(DESK);
        let mut a = laptop_asks(&desk, Some(back()));
        let (s, mut v) = hear(&mut desk, 0, AT, &a.body());
        v.as_object_mut().unwrap().remove("both"); // as it answers
        assert_eq!(a.step(s, &v), Step::Reveal);
        let body = a.body();
        let mut keys: Vec<&String> = body.as_object().unwrap().keys().collect();
        keys.sort();
        assert_eq!(keys, ["bid", "c", "gn", "hpk", "name", "pk", "v"]);
        // the word later changes nothing any more
        v["both"] = true.into();
        a.step(s, &v);
        assert_eq!(a.body(), body);
        assert_eq!(turn(&mut desk, &mut a, 1), Step::Wait);
        assert_eq!(code(&mut desk, 2), a.code().unwrap());
        typed(&mut desk, 2, true);
        assert!(desk.returns.is_empty(), "nothing was offered");
        let (s, v) = hear(&mut desk, 2000, AT, &body);
        assert!(v.get("both").is_none());
        assert!(matches!(a.step(s, &v), Step::Yes(_)));
        assert!(a.noted().is_none() && a.secret() == desk.data.pairs[0].secret);
    }

    #[test]
    fn a_mote_that_offers_nothing_is_let_in_as_before() {
        let mut desk = mote(DESK);
        let mut a = laptop_asks(&desk, None);
        turn(&mut desk, &mut a, 0);
        assert!(a.body().get("both").is_none());
        turn(&mut desk, &mut a, 1);
        assert_eq!(desk.view(2, &facts())["asking"][0]["both"], false);
        typed(&mut desk, 2, true);
        // its tag is the one every bridge so far checks
        let (_, v) = hear(&mut desk, 2000, AT, &a.body());
        let pid = v["pid"].as_str().unwrap();
        let tag = hex(&mac(&a.secret(), format!("ok\n{pid}").as_bytes()));
        assert!(v["tag"] == tag.as_str() && v.get("both").is_none());
        assert!(desk.returns.is_empty());
    }

    // ---- bodies ----

    #[test]
    fn an_offer_is_only_in_a_reveal_and_fits_the_limit() {
        let mut desk = mote(DESK);
        let long = "\u{10348}".repeat(32);
        let of = |desk: &Nearby, name: &str| {
            let b = Back {
                pid: OFFER.into(),
                port: 65535,
            };
            Asker::with_offer(&found(desk), LAPTOP, name, Some(b)).unwrap()
        };
        for name in [long.as_str(), &"\"".repeat(32), ""] {
            let mut a = of(&desk, name);
            let knock = a.body();
            assert!(knock.get("both").is_none());
            a.step(
                200,
                &json!({ "v": 1, "state": "open", "hn": "00".repeat(16), "both": true }),
            );
            let body = a.body();
            let text = body.to_string();
            assert!(text.len() <= KNOCK_BODY_LIMIT, "{}", text.len());
            assert_eq!(
                parse_knock(text.as_bytes()).unwrap().back.unwrap().port,
                65535
            );
            let mut early = knock.clone();
            early["both"] = body["both"].clone();
            let bad = |v: &Value| parse_knock(v.to_string().as_bytes()).is_none();
            assert!(bad(&early), "before the reveal");
            for no in [
                json!(null),
                json!(true),
                json!({ "pid": OFFER }),
                json!({ "pid": "x", "port": 6683 }),
                json!({ "pid": OFFER, "port": 0 }),
                json!({ "pid": OFFER, "port": 6683, "ip": "192.168.1.1" }),
            ] {
                let mut b = body.clone();
                b["both"] = no;
                assert!(bad(&b), "{b}");
            }
        }
        assert_eq!(desk.asking(0), 0);
    }

    #[test]
    fn the_pages_bodies_are_read_strictly() {
        let ok = |s: &str| parse_confirm(s.as_bytes());
        assert_eq!(
            ok(r#"{"pid":"p0000abc","yes":true,"stream":true}"#),
            Some(yes(true))
        );
        assert_eq!(ok(r#"{"pid":"p0000abc","yes":true}"#), Some(yes(false)));
        let no = ok(r#"{"pid":"p0000abc","yes":false}"#).unwrap();
        assert!(!no.yes && !no.stream);
        for bad in [
            r#"{"pid":"p0000abc"}"#,
            r#"{"yes":true}"#,
            r#"{"pid":"p0000abc","yes":1}"#,
            r#"{"pid":"p0000abc","yes":true,"stream":1}"#,
            r#"{"pid":"p0000abc","yes":false,"stream":true}"#,
            r#"{"pid":"p0000abc","yes":false,"stream":false}"#,
            r#"{"pid":"0000abc","yes":true}"#,
            r#"{"pid":"p0000abc","yes":true,"own":true}"#,
            "true",
            "",
        ] {
            assert_eq!(ok(bad), None, "{bad}");
        }
        let ask = |s: &str| parse_ask(s.as_bytes());
        assert_eq!(
            ask(r#"{"bid":"aaaaaaaaaaaaaaaa","both":true}"#),
            Some((DESK.into(), true))
        );
        for bad in [
            r#"{"bid":"aaaaaaaaaaaaaaaa","both":1}"#,
            r#"{"both":true}"#,
            r#"{"bid":"aaaaaaaaaaaaaaaa","both":true,"x":1}"#,
        ] {
            assert_eq!(ask(bad), None, "{bad}");
        }
        let v = |s: &str| parse_answer(s.as_bytes());
        let both = v(r#"{"rid":"a1b2c3d4","allow":true,"block":false,"both":true}"#).unwrap();
        assert!(both.back && !both.stream);
        for bad in [
            r#"{"rid":"a1b2c3d4","allow":false,"block":false,"both":true}"#,
            r#"{"rid":"a1b2c3d4","allow":false,"block":true,"both":true}"#,
            r#"{"rid":"a1b2c3d4","allow":true,"block":false,"both":1}"#,
        ] {
            assert_eq!(v(bad), None, "{bad}");
        }
    }
}
