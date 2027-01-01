//! Play links: a code the owner makes with "can play from here" ticked, good for one device of
//! theirs, for 10 minutes. The wire format is in `API.md` ("Play links").
//!
//! The key is `p` and 32 hex, which no bridge before 0.10 takes for a link's key. It is never sent: not
//! in a path, not in a body, only MACs made with it. `/guest` never serves it, and a request that
//! names one ends that link (`Shares::burn`). A key becomes a pair through `POST /knock` with a body of
//! its own (`"v": 2`): knock, the host's answer, reveal, yes; each carries a MAC under the link's key, and
//! the reveal's covers both public keys, both ids and both nonces. The host's side is
//! `Nearby::play_knock`, which keeps nothing until a reveal is right: its nonce is made from a secret of
//! this run and the knock, so a recorded knock or reveal gains nothing and nothing can be filled up.
//!
//! **Both directions** (0.11): a claim may offer that its own bridge lends to the link's as well (`Back`), in the
//! reveal only. The offer is part of the pair's secret, so whoever changes it on the way, also with the link's
//! key, leaves no `yes` that fits. It is only made to the very bridge that made the link: its page puts `pin_of` that bridge's key into the
//! link, and who merely read the link cannot answer for it. What the other direction is worth is decided on
//! each side alone: the claimer stores a pair of its own, the link's owner says "it is mine" before that
//! bridge is ever asked (`Nearby::mine`).
//!
//! Pure, with time and addresses passed in; `claim` is a thin loop over a request it is given.

use crate::{
    nearby::{
        bid_ok, commitment, derive_with, hex, mac, mac_ok, object, on_route, pid_ok, random,
        sent_name, tag_msg, text, unhex, Host, KeyPair, Net, Pair, Parties, KNOCK_BODY_LIMIT,
    },
    share::{clean_name, v4_cgnat},
};
use aws_lc_rs::digest;
use serde_json::{json, Value};
use std::{
    future::Future,
    net::{IpAddr, Ipv4Addr},
    time::Duration,
};

/// An unclaimed play link ends this long after it was made (seconds).
pub const LIFE_S: u64 = 600;
/// A clock set back by more than this ends it too: its age is not known any more.
pub const SKEW_S: u64 = 60;
pub const MAX_PLAYS: usize = 8;
/// A reveal whose answer was lost is sent again this often in all.
const REVEALS: usize = 3;

/// When: this run's milliseconds (they only go up) and Unix seconds (which the owner, or the network's
/// time, may set back).
pub type Now = (u64, u64);

/// `p` + 32 lowercase hex.
pub fn key_ok(s: &str) -> bool {
    s.strip_prefix('p').is_some_and(crate::share::key_ok)
}

/// Any play key named in a request's path: it has crossed the network in the clear.
pub fn key_in_path(path: &str) -> Option<&str> {
    path.split('/').find(|s| key_ok(s))
}

/// A new key: `p` and 16 bytes from the OS RNG.
pub fn new_key() -> Result<String, String> {
    Ok(format!("p{}", hex(&random::<16>()?)))
}

/// What `POST /share/links` makes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum New {
    Link,
    /// `stream`: the device that claims it may play from here, else it sees the list only.
    Play {
        stream: bool,
    },
}

/// `POST /share/links`: no body or `{"play": false}` is an ordinary link, `{"play": true}` a play link, with
/// `"stream": false` one whose pair does not play.
pub fn parse_new(b: &[u8]) -> Option<New> {
    if b.is_empty() {
        return Some(New::Link);
    }
    let m = object(b)?;
    let play = m.get("play")?.as_bool()?;
    match (play, m.get("stream")) {
        (false, None) if m.len() == 1 => Some(New::Link),
        (true, None) if m.len() == 1 => Some(New::Play { stream: true }),
        (true, Some(s)) if m.len() == 2 => Some(New::Play {
            stream: s.as_bool()?,
        }),
        _ => None,
    }
}

/// What a link's page says of the bridge that made it: 16 bytes of a hash of its public key of this run,
/// as 32 hex. A link lives no longer than the run.
pub fn pin_of(pk: &[u8; 32]) -> String {
    let h = digest::digest(
        &digest::SHA256,
        &[&b"mote-play-host-1"[..], &pk[..]].concat(),
    );
    hex(&h.as_ref()[..16])
}

/// The claimer lends to the link's bridge too: under which pair, and at which port it is asked.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Back {
    pub pid: String,
    pub port: u16,
}

impl Back {
    /// Exactly `pid` and `port`, as a knock and `nearby.json` have them.
    pub fn parse(v: &Value) -> Option<Back> {
        let m = v.as_object().filter(|m| m.len() == 2)?;
        Some(Back {
            pid: text(m, "pid").filter(|p| pid_ok(p))?.to_string(),
            port: m
                .get("port")?
                .as_u64()
                .and_then(crate::remotes::port_in_range)?,
        })
    }

    pub fn to_json(&self) -> Value {
        json!({ "pid": self.pid, "port": self.port })
    }

    pub(crate) fn bytes(&self) -> Vec<u8> {
        [self.pid.as_bytes(), &self.port.to_be_bytes()].concat()
    }
}

/// The other direction's secret. Another key than the pair's: nothing one direction seals or signs means
/// anything in the other.
pub fn back_secret(secret: &[u8; 32]) -> [u8; 32] {
    mac(secret, b"mote-play-back-1")
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mark {
    Fresh,
    /// One device claimed it, for good.
    Used,
    /// Its key was named in the clear, or it was unclaimed when the bridge stopped.
    Void,
}

impl Mark {
    fn name(self) -> &'static str {
        match self {
            Mark::Fresh => "fresh",
            Mark::Used => "used",
            Mark::Void => "void",
        }
    }
}

/// A play link as `share.json` keeps it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Play {
    pub id: String,
    pub key: String,
    /// Its pair may play from here. Never saved: after a start no link is open, and a pair has its own.
    pub stream: bool,
    /// Unix seconds.
    pub made: u64,
    pub mark: Mark,
    /// Open until then at most, in this run's milliseconds; 0 once it is over, whatever any clock says
    /// later. Never saved: no run knows how long ago another one was.
    pub until: u64,
}

impl Play {
    pub fn new(id: String, key: String, (mono, secs): Now) -> Play {
        Play {
            id,
            key,
            stream: true,
            made: secs,
            mark: Mark::Fresh,
            until: mono + LIFE_S * 1000,
        }
    }

    /// `open`, `used`, `expired` or `void`. Only an open one can be claimed. Over by either clock is
    /// over: this run's cannot be set back, but on some systems stands still while the computer sleeps.
    pub fn stands(&self, (mono, secs): Now) -> &'static str {
        let runs = mono < self.until;
        match self.mark {
            Mark::Used => "used",
            Mark::Void => "void",
            Mark::Fresh if runs && secs + SKEW_S >= self.made && secs < self.made + LIFE_S => {
                "open"
            }
            Mark::Fresh => "expired",
        }
    }

    /// Once over, over for good.
    pub fn settle(&mut self, now: Now) {
        if self.stands(now) != "open" {
            self.until = 0;
        }
    }

    /// What the page sees. `own`: the page is on this computer; only it gets the key, and only while
    /// the link is open.
    pub fn to_json(&self, now: Now, own: bool) -> Value {
        let state = self.stands(now);
        let open = state == "open";
        let left = (self.made + LIFE_S)
            .saturating_sub(now.1)
            .min(self.until.saturating_sub(now.0).div_ceil(1000));
        json!({ "id": self.id, "key": (own && open).then_some(&self.key), "made": self.made,
                "state": state, "left": if open { left } else { 0 } })
    }

    pub fn file_json(&self) -> Value {
        json!({ "id": self.id, "key": self.key, "made": self.made, "mark": self.mark.name() })
    }

    /// As read at a start: an unclaimed one is over (`until`).
    pub fn parse(v: &Value) -> Option<Play> {
        let of = |k: &str| v.get(k).and_then(Value::as_str);
        let mark = of("mark")?;
        Some(Play {
            id: of("id")
                .filter(|i| crate::share::link_id_ok(i))?
                .to_string(),
            key: of("key").filter(|k| key_ok(k))?.to_string(),
            stream: true,
            made: v.get("made")?.as_u64()?,
            mark: match mark {
                "fresh" | "void" => Mark::Void,
                "used" => Mark::Used,
                _ => return None,
            },
            until: 0,
        })
    }
}

/// A link's key, ready to use. Never printed: no `Debug`.
pub struct LinkKey {
    raw: [u8; 16],
    mac: [u8; 32],
}

impl LinkKey {
    pub fn of(key: &str) -> Option<LinkKey> {
        let raw = key.strip_prefix('p').and_then(unhex::<16>)?;
        let mut mac = [0u8; 32];
        let h = digest::digest(
            &digest::SHA256,
            &[&b"mote-play-key-1"[..], &raw[..]].concat(),
        );
        mac.copy_from_slice(h.as_ref());
        Some(LinkKey { raw, mac })
    }

    /// The pair's secret: as a knock's, under another label and with the link's key mixed in.
    /// `offer`: what a claim for both directions offers, and the name it gives: everybody who saw the code
    /// has the key of every MAC here, but nobody in between has a `yes` for another offer than the claimer's.
    pub fn secret(
        &self,
        own: &KeyPair,
        peer: &[u8; 32],
        who: &Parties,
        offer: Option<(&Back, &str)>,
    ) -> Option<[u8; 32]> {
        let more = match offer {
            None => self.raw.to_vec(),
            Some((b, name)) => [&self.raw[..], &b.bytes(), name.as_bytes()].concat(),
        };
        derive_with(own, peer, who, b"pair-link", &more)
    }

    fn tag(&self, msg: &[u8]) -> String {
        hex(&mac(&self.mac, msg))
    }

    fn ok(&self, msg: &[u8], tag: &[u8; 32]) -> bool {
        mac_ok(&self.mac, msg, tag)
    }
}

/// A `"v": 2` knock (`gn` absent) or reveal.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PlayKnock {
    pub pk: [u8; 32],
    pub bid: String,
    pub name: String,
    pub c: [u8; 32],
    pub gn: Option<[u8; 16]>,
    pub back: Option<Back>,
    pub m: [u8; 32],
}

/// Exactly `v` (2), `pk`, `bid`, `name`, `c`, `m`, and in a reveal `gn`, with `both` when it offers both
/// directions. The name must be clean as sent: the MAC is over it.
pub fn parse_knock(b: &[u8]) -> Option<PlayKnock> {
    if b.len() > KNOCK_BODY_LIMIT {
        return None;
    }
    let m = object(b)?;
    let gn = match m.get("gn") {
        None => None,
        Some(g) => Some(unhex(g.as_str()?)?),
    };
    let back = match m.get("both") {
        None => None,
        Some(b) if gn.is_some() => Some(Back::parse(b)?),
        Some(_) => return None,
    };
    let fields = 6 + usize::from(gn.is_some()) + usize::from(back.is_some());
    if m.len() != fields || m.get("v") != Some(&json!(2)) {
        return None;
    }
    let name = sent_name(&m)?;
    if text(&m, "name") != Some(name.as_str()) {
        return None;
    }
    Some(PlayKnock {
        pk: unhex(text(&m, "pk")?)?,
        bid: text(&m, "bid").filter(|b| bid_ok(b))?.to_string(),
        name,
        c: unhex(text(&m, "c")?)?,
        gn,
        back,
        m: unhex(text(&m, "m")?)?,
    })
}

fn knock_msg(pk: &[u8; 32], c: &[u8; 32], bid: &str, name: &str) -> Vec<u8> {
    [
        &b"mote-play-knock-1"[..],
        pk,
        c,
        bid.as_bytes(),
        name.as_bytes(),
    ]
    .concat()
}

fn open_msg(who: &Parties, c: &[u8; 32], hn: &[u8; 16]) -> Vec<u8> {
    [
        &b"mote-play-open-1"[..],
        &who.gpk,
        c,
        who.gbid.as_bytes(),
        &who.hpk,
        who.hbid.as_bytes(),
        hn,
    ]
    .concat()
}

/// With an offer the label is another one, and the offer (10 bytes) follows it.
fn reveal_msg(who: &Parties, gn: &[u8; 16], hn: &[u8; 16], back: Option<&Back>) -> Vec<u8> {
    let head = match back {
        None => b"mote-play-reveal-1".to_vec(),
        Some(b) => [&b"mote-play-reveal-2"[..], &b.bytes()].concat(),
    };
    [
        &head[..],
        &who.gpk,
        &who.hpk,
        who.gbid.as_bytes(),
        who.hbid.as_bytes(),
        gn,
        hn,
    ]
    .concat()
}

fn end_msg(pk: &[u8; 32], c: &[u8; 32], state: &str) -> Vec<u8> {
    [&b"mote-play-end-1"[..], pk, c, state.as_bytes()].concat()
}

/// The host's nonce for this knock from this address: another in every run, and no other knock, name,
/// sender or link has it. Not kept, made again for the reveal.
pub fn host_nonce(run: &[u8; 32], link: &str, src: Ipv4Addr, k: &PlayKnock) -> [u8; 16] {
    let t = mac(
        run,
        &[
            &b"hn"[..],
            link.as_bytes(),
            &src.octets(),
            &k.pk,
            &k.c,
            k.bid.as_bytes(),
            k.name.as_bytes(),
        ]
        .concat(),
    );
    let mut hn = [0u8; 16];
    hn.copy_from_slice(&t[..16]);
    hn
}

impl PlayKnock {
    /// Made with this link's key, by whoever chose `pk`? A reveal only for `hn`, and only with the value
    /// its knock was committed to.
    pub fn proves(&self, key: &LinkKey, who: &Parties, hn: &[u8; 16]) -> bool {
        let back = self.back.as_ref();
        match &self.gn {
            None => key.ok(
                &knock_msg(&self.pk, &self.c, &self.bid, &self.name),
                &self.m,
            ),
            Some(gn) => {
                key.ok(&reveal_msg(who, gn, hn, back), &self.m)
                    && commitment(&self.pk, gn) == self.c
            }
        }
    }
}

/// The host's answer to a knock.
pub fn opened(key: &LinkKey, who: &Parties, k: &PlayKnock, hn: &[u8; 16]) -> Value {
    json!({ "v": 2, "state": "open", "hpk": hex(&who.hpk), "hbid": who.hbid, "hn": hex(hn),
            "m": key.tag(&open_msg(who, &k.c, hn)) })
}

/// The host's answer when this key opens nothing (any more), told only to who has the key.
pub fn ended(key: &LinkKey, k: &PlayKnock, state: &str) -> Value {
    json!({ "v": 2, "state": state, "m": key.tag(&end_msg(&k.pk, &k.c, state)) })
}

/// `both`: only to a claim for both directions, whether this bridge noted the other one.
pub fn yes(secret: &[u8; 32], pid: &str, both: Option<bool>) -> Value {
    let tag = hex(&mac(secret, &yes_msg(pid, both)));
    let mut v = json!({ "v": 2, "state": "yes", "pid": pid, "tag": tag });
    if let Some(b) = both {
        v["both"] = b.into();
    }
    v
}

pub(crate) fn yes_msg(pid: &str, both: Option<bool>) -> Vec<u8> {
    match both {
        None => tag_msg(pid),
        Some(b) => format!("ok-both\n{pid}\n{}", u8::from(b)).into_bytes(),
    }
}

// ---- the asking side ----

/// How a claim can end at a host that knows the key: claimed already, 10 minutes over, named in the
/// clear, 16 bridges allowed already, blocked by the owner.
const ENDS: [&str; 5] = ["used", "expired", "void", "full", "no"];

#[derive(Debug, PartialEq, Eq)]
enum Said {
    Open,
    /// The pair's id, and whether the other direction was noted there.
    Yes(String, bool),
    End(&'static str),
    Busy,
    /// It does not know the key, or is a bridge from before 0.10.
    Refused,
    /// It took the reveal and could not store it.
    Failed,
    /// Not from the bridge that made the link.
    Bad,
}

/// One claim in progress; its key pair and nonce live only as long as it does.
pub struct Claimer {
    own: KeyPair,
    link: LinkKey,
    gbid: String,
    name: String,
    gn: [u8; 16],
    c: [u8; 32],
    pin: Option<String>,
    back: Option<Back>,
    host: Option<(Parties, [u8; 16], [u8; 32])>,
}

impl Claimer {
    /// The link says whose it is: no other bridge is taken for the one that made it.
    pub fn pinned(mut self, pin: Option<String>) -> Claimer {
        self.pin = pin;
        self
    }

    /// Ask for both directions. Only with the pin: without it whoever read the link could be let in here.
    pub fn both(mut self, back: Option<Back>) -> Claimer {
        self.back = back.filter(|_| self.pin.is_some());
        self
    }

    pub fn new(key: &str, own_bid: &str, own_name: &str) -> Result<Claimer, String> {
        let own = KeyPair::new()?;
        let gn = random()?;
        Ok(Claimer {
            c: commitment(&own.pk, &gn),
            link: LinkKey::of(key).ok_or("not a play key")?,
            gbid: own_bid.to_string(),
            name: clean_name(own_name),
            own,
            gn,
            pin: None,
            back: None,
            host: None,
        })
    }

    pub fn knock(&self) -> Value {
        let msg = knock_msg(&self.own.pk, &self.c, &self.gbid, &self.name);
        json!({ "v": 2, "pk": hex(&self.own.pk), "bid": self.gbid, "name": self.name,
                "c": hex(&self.c), "m": self.link.tag(&msg) })
    }

    /// Once the host proved itself (`heard` said `Open`).
    pub fn reveal(&self) -> Option<Value> {
        let (who, hn, _) = self.host.as_ref()?;
        let mut v = self.knock();
        v["gn"] = hex(&self.gn).into();
        let msg = reveal_msg(who, &self.gn, hn, self.back.as_ref());
        v["m"] = self.link.tag(&msg).into();
        if let Some(b) = &self.back {
            v["both"] = b.to_json();
        }
        Some(v)
    }

    fn heard(&mut self, status: u16, v: &Value) -> Said {
        match status {
            200 => {}
            429 => return Said::Busy,
            400 | 403 | 404 | 405 => return Said::Refused,
            500.. if self.host.is_some() => return Said::Failed,
            _ => return Said::Bad,
        }
        let field = |k: &str| v.get(k).and_then(Value::as_str);
        let Some(state) = field("state").filter(|_| v.get("v") == Some(&json!(2))) else {
            return Said::Bad;
        };
        let tag = field("m").and_then(unhex::<32>);
        if let Some(e) = ENDS.into_iter().find(|e| *e == state) {
            let ok = tag.is_some_and(|t| self.link.ok(&end_msg(&self.own.pk, &self.c, e), &t));
            return if ok { Said::End(e) } else { Said::Bad };
        }
        match (state, &self.host) {
            ("open", None) => {
                let (Some(hpk), Some(hbid), Some(hn), Some(t)) = (
                    field("hpk").and_then(unhex::<32>),
                    // never this bridge itself
                    field("hbid").filter(|b| bid_ok(b) && *b != self.gbid),
                    field("hn").and_then(unhex::<16>),
                    tag,
                ) else {
                    return Said::Bad;
                };
                if self.pin.as_ref().is_some_and(|p| *p != pin_of(&hpk)) {
                    return Said::Bad;
                }
                let who = Parties {
                    gpk: self.own.pk,
                    hpk,
                    gbid: self.gbid.clone(),
                    hbid: hbid.to_string(),
                };
                if !self.link.ok(&open_msg(&who, &self.c, &hn), &t) {
                    return Said::Bad;
                }
                let offer = self.back.as_ref().map(|b| (b, self.name.as_str()));
                let Some(secret) = self.link.secret(&self.own, &hpk, &who, offer) else {
                    return Said::Bad;
                };
                self.host = Some((who, hn, secret));
                Said::Open
            }
            ("yes", Some((_, _, secret))) => {
                let pid = field("pid").filter(|p| pid_ok(p));
                let both = v.get("both").and_then(Value::as_bool);
                match (pid, field("tag").and_then(unhex::<32>)) {
                    (Some(p), Some(t))
                        if both.is_some() == self.back.is_some()
                            && mac_ok(secret, &yes_msg(p, both), &t) =>
                    {
                        Said::Yes(p.to_string(), both == Some(true))
                    }
                    _ => Said::Bad,
                }
            }
            _ => Said::Bad,
        }
    }
}

/// The pair a claim made. No `Debug`: it holds the secret.
pub struct Claimed {
    pub pid: String,
    pub secret: [u8; 32],
    pub bid: String,
    pub at: Ipv4Addr,
    /// Both directions were asked for: whether that bridge noted this one's.
    pub both: Option<bool>,
}

impl Claimed {
    /// This bridge's own pair for the one that made the link: it may read the list here and play. `back` is
    /// what the claim said. `new` until the page has shown it: the tab may close while the claim runs.
    pub fn pair(&self, back: Back, name: String, made: u64) -> Pair {
        Pair {
            pid: back.pid,
            secret: back_secret(&self.secret),
            name,
            bid: self.bid.clone(),
            ip: self.at,
            made,
            stream: true,
            via: None,
            new: true,
            fetch: false,
            fetch_ask: false,
            fetch_room: None,
            sync: false,
            plugins: false,
            own: None,
            back: None,
        }
    }

    /// What is stored. Only the address that proved itself: what else the link names is anybody's word
    /// (a home address is another machine's on another network).
    pub fn host(self, id: String, port: u16, name: String, added: u64) -> Host {
        Host {
            id,
            pid: self.pid,
            secret: self.secret,
            bid: self.bid,
            ip: self.at,
            port,
            alt: None,
            name,
            added,
            pair: None,
            sync: false,
            own: None,
            look: false,
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum Fail {
    /// One of `ENDS`, in the words of the bridge that made the link.
    End(&'static str),
    Refused,
    Busy,
    Unreachable,
    Bad,
    /// The reveal was sent and nothing the bridge can prove came back: it may have made the pair.
    Lost,
}

impl Fail {
    /// The page's `why`, and a sentence.
    pub fn says(&self) -> (&'static str, &'static str) {
        match self {
            Fail::End("used") => ("used", "that code was already used; make a new one"),
            Fail::End("expired") => ("expired", "that code is older than 10 minutes; make a new one"),
            Fail::End("void") => ("void", "that code is not safe any more; make a new one"),
            Fail::End("full") => ("full", "the other bridge already allows 16 bridges"),
            Fail::End(_) => ("no", "the other bridge does not accept this one"),
            Fail::Refused => (
                "refused",
                "the other bridge does not know that code, or is older than 0.10",
            ),
            Fail::Busy => ("busy", "the other bridge is busy; try again in a few minutes"),
            Fail::Unreachable => ("unreachable", "the other bridge does not answer"),
            Fail::Bad => ("bad", "what answers there is not the bridge that made that code"),
            Fail::Lost => (
                "lost",
                "the code may be used up; look on the other computer: if it lists this device, remove it there, then make a new code",
            ),
        }
    }
}

/// Where a link's bridge may be asked, and from which of this machine's addresses: a Tailscale address
/// only over this machine's own Tailscale, first; a home address only on a home network this machine is
/// on. `route`: the address the OS would use (`local_ip_toward`).
pub fn ways(
    ip: Ipv4Addr,
    alt: Option<Ipv4Addr>,
    tailscale: Option<Ipv4Addr>,
    nets: &[Net],
    route: impl Fn(Ipv4Addr) -> Option<IpAddr>,
) -> Vec<(Ipv4Addr, Ipv4Addr)> {
    let mut all: Vec<Ipv4Addr> = [Some(ip), alt].into_iter().flatten().collect();
    all.sort_by_key(|a| !v4_cgnat(*a));
    all.dedup();
    all.into_iter()
        .filter_map(|to| {
            let from = if v4_cgnat(to) {
                tailscale.filter(|m| *m != to && route(to) == Some(IpAddr::V4(*m)))?
            } else {
                on_route(nets, to, route(to))?
            };
            Some((to, from))
        })
        .collect()
}

/// Claim the link over the first way that leads to the bridge that made it. `ask(to, from, body)`: one
/// `POST /knock`, `None` without an answer. The knock says nothing a stranger could use; the reveal goes
/// only to an address that proved it has the key, and only there is it sent again. After it only an answer
/// the link's bridge alone can make (`yes`, an end) counts: any other may be forged on the way, or come
/// from that bridge after a restart, so it is asked again and ends as `Lost`.
pub async fn claim<F>(
    c: &mut Claimer,
    ways: &[(Ipv4Addr, Ipv4Addr)],
    ask: impl Fn(Ipv4Addr, Ipv4Addr, Value) -> F,
    pause: Duration,
) -> Result<Claimed, Fail>
where
    F: Future<Output = Option<(u16, Value)>>,
{
    let mut why = Fail::Unreachable;
    for (to, from) in ways {
        let Some((status, v)) = ask(*to, *from, c.knock()).await else {
            continue;
        };
        match c.heard(status, &v) {
            Said::Open => {}
            Said::End(e) => return Err(Fail::End(e)),
            Said::Busy => {
                why = Fail::Busy;
                continue;
            }
            Said::Refused => {
                why = Fail::Refused;
                continue;
            }
            _ => {
                why = Fail::Bad;
                continue;
            }
        }
        for n in 0..REVEALS {
            if n > 0 {
                tokio::time::sleep(pause).await;
            }
            let body = c.reveal().ok_or(Fail::Bad)?;
            let Some((status, v)) = ask(*to, *from, body).await else {
                continue;
            };
            match (c.heard(status, &v), &c.host) {
                (Said::Yes(pid, both), Some((who, _, secret))) => {
                    return Ok(Claimed {
                        pid,
                        secret: *secret,
                        bid: who.hbid.clone(),
                        at: *to,
                        both: c.back.is_some().then_some(both),
                    })
                }
                (Said::End(e), _) => return Err(Fail::End(e)),
                _ => {}
            }
        }
        return Err(Fail::Lost);
    }
    Err(why)
}

#[cfg(test)]
pub mod tests {
    //! Pure, or a claim against `Nearby::play_knock` in process; nothing here opens a socket.
    use super::*;
    use crate::nearby::{Data, Nearby, MAX_PAIRS};
    use std::cell::{Cell, RefCell};

    pub const KEY: &str = "p3f9c0a6e1b2d4c5e8f7a9b0c1d2e3f40";
    const HOST: &str = "aaaaaaaaaaaaaaaa";
    const GUEST: &str = "bbbbbbbbbbbbbbbb";
    const T0: u64 = 1_800_000_000;

    fn ip(s: &str) -> Ipv4Addr {
        s.parse().unwrap()
    }

    fn play(made: u64) -> Play {
        Play::new("k0000001".into(), KEY.into(), (0, made))
    }

    /// The host's half as `api.rs` wires it: the link's file and the pairs' file, each of which can
    /// be made to fail, and the order they were written in.
    struct Desk {
        n: Nearby,
        plays: Vec<Play>,
        wrote: Vec<&'static str>,
        spend_fails: bool,
        save_fails: bool,
        /// How many bridges it is connected to by a link.
        linked: usize,
        mono: u64,
        now: u64,
    }

    fn desk() -> Desk {
        let d = Data {
            bid: HOST.into(),
            ..Data::default()
        };
        Desk {
            n: Nearby::new(d).unwrap().0,
            plays: vec![play(T0)],
            wrote: vec![],
            spend_fails: false,
            save_fails: false,
            linked: 0,
            mono: 0,
            now: T0 + 5,
        }
    }

    impl Desk {
        fn hear(&mut self, src: &str, body: &Value) -> (u16, Value) {
            let Some(k) = parse_knock(body.to_string().as_bytes()) else {
                return (400, Value::Null);
            };
            for p in &mut self.plays {
                p.settle((self.mono, self.now));
            }
            let links = self.plays.clone();
            let wrote = RefCell::new(&mut self.wrote);
            let (plays, spend_fails, save_fails) =
                (&mut self.plays, self.spend_fails, self.save_fails);
            let (code, v) = self.n.play_knock(
                (self.mono, self.now),
                ip(src),
                (&links, self.linked),
                &k,
                |id| {
                    if spend_fails {
                        return Err(());
                    }
                    wrote.borrow_mut().push("link");
                    for p in plays.iter_mut().filter(|p| p.id == id) {
                        p.mark = Mark::Used;
                    }
                    Ok(())
                },
                |_| {
                    if save_fails {
                        return Err(());
                    }
                    wrote.borrow_mut().push("pair");
                    Ok(())
                },
            );
            (code, v.unwrap_or(Value::Null))
        }

        /// Knock and reveal of one device.
        fn whole(&mut self, c: &mut Claimer, src: &str) -> Said {
            let (s, v) = self.hear(src, &c.knock());
            match c.heard(s, &v) {
                Said::Open => {}
                other => return other,
            }
            let (s, v) = self.hear(src, &c.reveal().unwrap());
            c.heard(s, &v)
        }
    }

    fn phone() -> Claimer {
        Claimer::new(KEY, GUEST, "pocket").unwrap()
    }

    const HOME: &str = "192.168.1.33";

    /// A pair as a claimed play link leaves it, for the lending tests.
    pub fn claimed(n: &mut Nearby) -> (String, [u8; 32]) {
        let mut d = desk();
        std::mem::swap(&mut d.n, n);
        let mut c = phone();
        let said = d.whole(&mut c, "127.0.0.1");
        std::mem::swap(&mut d.n, n);
        let Said::Yes(pid, _) = said else {
            panic!("claimed")
        };
        (pid, c.host.unwrap().2)
    }

    #[test]
    fn a_play_key_is_its_own_kind() {
        assert!(key_ok(KEY));
        let (a, b) = (new_key().unwrap(), new_key().unwrap());
        assert!(key_ok(&a) && key_ok(&b) && a != b);
        assert!(!key_ok(&KEY[1..]), "an ordinary key");
        assert!(!key_ok(&KEY.to_uppercase()));
        assert!(!key_ok(&format!("{KEY}0")));
        assert!(!key_ok("p3f9c0a6"), "a pair's id");
        // what every bridge so far checks a link's key with, on both sides
        assert!(!crate::share::key_ok(KEY));
        let body = format!(r#"{{"ip":"192.168.1.20","port":6683,"key":"{KEY}"}}"#);
        assert!(crate::remotes::parse_remote(body.as_bytes()).is_err());
        assert!(crate::remotes::parse_play(body.as_bytes()).is_ok());
        let with = |more: &str| body.replace('}', &format!(",{more}}}"));
        let pin = &KEY[1..];
        let got =
            crate::remotes::parse_play(with(&format!(r#""pin":"{pin}","both":true"#)).as_bytes());
        let got = got.unwrap();
        assert!(got.both && got.pin.as_deref() == Some(pin) && got.at.key == KEY);
        for bad in [
            r#""both":true"#.to_string(),
            format!(r#""pin":"{pin}","both":1"#),
            r#""pin":"3f9c""#.to_string(),
            r#""pin":null"#.to_string(),
            format!(r#""pin":"{pin}","x":1"#),
        ] {
            assert!(
                crate::remotes::parse_play(with(&bad).as_bytes()).is_err(),
                "{bad}"
            );
        }
        assert!(
            crate::remotes::parse_remote(with(&format!(r#""pin":"{pin}""#)).as_bytes()).is_err()
        );
        let plain = body.replace(KEY, &KEY[1..]);
        assert!(crate::remotes::parse_play(plain.as_bytes()).is_err());
        assert_eq!(key_in_path(&format!("/guest/{KEY}/list")), Some(KEY));
        assert_eq!(key_in_path(&format!("/pair/{KEY}/list")), Some(KEY));
        assert_eq!(key_in_path(&format!("/guest/{}/list", &KEY[1..])), None);
        assert_eq!(key_in_path("/pair/p3f9c0a6/list"), None);
    }

    #[test]
    fn a_link_is_a_play_link_only_when_asked_for() {
        let play = |stream| Some(New::Play { stream });
        assert_eq!(parse_new(b""), Some(New::Link));
        assert_eq!(parse_new(br#"{"play":false}"#), Some(New::Link));
        assert_eq!(parse_new(br#"{"play":true}"#), play(true));
        assert_eq!(parse_new(br#"{"play":true,"stream":true}"#), play(true));
        assert_eq!(parse_new(br#"{"play":true,"stream":false}"#), play(false));
        for bad in [
            &br#"{"play":1}"#[..],
            br#"{"play":"true"}"#,
            br#"{"play":true,"x":1}"#,
            br#"{"play":true,"stream":1}"#,
            br#"{"play":true,"stream":false,"x":1}"#,
            br#"{"play":false,"stream":true}"#,
            br#"{"stream":true}"#,
            br#"{}"#,
            b"true",
        ] {
            assert_eq!(parse_new(bad), None);
        }
    }

    #[test]
    fn a_play_link_is_open_for_ten_minutes_and_its_key_is_shown_only_here() {
        let p = play(T0);
        let on = |secs: u64| (0, secs);
        assert_eq!(p.stands(on(T0)), "open");
        assert_eq!(p.stands(on(T0 + LIFE_S - 1)), "open");
        assert_eq!(p.stands(on(T0 + LIFE_S)), "expired");
        assert_eq!(p.stands(on(T0 - SKEW_S)), "open", "put right a little");
        assert_eq!(p.stands(on(T0 - SKEW_S - 1)), "expired", "set back");
        assert_eq!(p.to_json(on(T0), true)["key"], KEY);
        assert_eq!(p.to_json(on(T0), true)["left"], 600);
        assert_eq!(p.to_json((595_500, T0), true)["left"], 5, "the shorter one");
        assert_eq!(p.to_json(on(T0), false)["key"], Value::Null, "elsewhere");
        assert_eq!(p.to_json(on(T0 + LIFE_S), true)["key"], Value::Null);
        for (mark, name) in [(Mark::Used, "used"), (Mark::Void, "void")] {
            let p = Play {
                mark,
                until: 0,
                ..play(T0)
            };
            assert_eq!(p.stands(on(T0)), name);
            assert_eq!(p.to_json(on(T0), true)["key"], Value::Null, "{name}");
            assert_eq!(Play::parse(&p.file_json()), Some(p));
        }
        for (k, v) in [
            ("mark", json!("open")),
            ("mark", Value::Null),
            ("key", json!(&KEY[1..])),
            ("id", json!("p0000001")),
            ("made", json!("1")),
        ] {
            let mut bad = p.file_json();
            bad[k] = v;
            assert_eq!(Play::parse(&bad), None, "{k}");
        }
    }

    #[test]
    fn a_play_link_that_is_over_never_opens_again_whatever_the_clock_says() {
        // the clock is set back within the ten minutes, by less than the skew, and runs on: they end
        // as this run counts them
        let p = play(T0);
        assert_eq!(p.stands((500_000, T0 - 30)), "open");
        assert_eq!(p.stands((600_000, T0 + 70)), "expired");
        // seen as over by the clock alone (this run's stood still in between), then set back
        for over in [T0 + LIFE_S, T0 - 7200] {
            let mut p = play(T0);
            p.settle((5000, T0 + 5));
            assert_eq!(p.stands((5000, T0 + 5)), "open");
            p.settle((6000, over));
            for (mono, secs) in [(7000, T0 + 5), (8000, T0 + 6), (300_000, T0 + 300)] {
                p.settle((mono, secs));
                assert_eq!(p.stands((mono, secs)), "expired", "{over} {secs}");
            }
        }
        // claimed by nobody when the bridge stopped: over at the next start, a second later too
        let read = Play::parse(&play(T0).file_json()).unwrap();
        assert_eq!(read.stands((0, T0 + 1)), "void");
        assert_eq!(read.to_json((0, T0 + 1), true)["key"], Value::Null);
        // and over the wire: a clock set back by two hours, that then runs to the same time again
        let mut d = desk();
        (d.mono, d.now) = (5000, T0 - 7200);
        assert_eq!(d.whole(&mut phone(), HOME), Said::End("expired"));
        (d.mono, d.now) = (6000, T0 + 6);
        assert_eq!(d.whole(&mut phone(), HOME), Said::End("expired"));
        assert!(d.n.data.pairs.is_empty());
    }

    #[test]
    fn knock_bodies_are_closed_and_fit_the_limit() {
        let mut d = desk();
        let pin = pin_of(&d.n.public_key());
        let long = Back {
            port: 65535,
            ..back()
        };
        let mut c = Claimer::new(KEY, GUEST, &"\u{1f600}".repeat(32))
            .unwrap()
            .pinned(Some(pin))
            .both(Some(long));
        let k = c.knock();
        assert!(k.get("hpk").is_none(), "the host's key is not asked for");
        assert!(!k.to_string().contains(&KEY[1..]), "never the key itself");
        assert!(parse_knock(k.to_string().as_bytes()).is_some());
        let (s, v) = d.hear(HOME, &k);
        assert_eq!(c.heard(s, &v), Said::Open);
        let r = c.reveal().unwrap();
        assert!(r.to_string().len() <= KNOCK_BODY_LIMIT, "the longest name");
        assert!(!r.to_string().contains(&KEY[1..]));
        assert!(parse_knock(r.to_string().as_bytes()).is_some());
        // a four-digit knock is not one of these, nor the other way round
        assert!(crate::nearby::parse_knock(k.to_string().as_bytes()).is_none());
        for (f, v) in [
            ("v", json!(1)),
            ("hpk", json!("00")),
            ("bid", json!("x")),
            ("name", json!("a\u{200b}b")),
            ("name", json!("x".repeat(33))),
            ("m", json!("00")),
            ("gn", json!("00")),
            ("gn", Value::Null),
        ] {
            let mut bad = k.clone();
            bad[f] = v;
            assert!(parse_knock(bad.to_string().as_bytes()).is_none(), "{f}");
        }
    }

    #[test]
    fn the_first_right_reveal_makes_one_new_pair_that_may_play() {
        let mut d = desk();
        let mut c = phone();
        let Said::Yes(pid, _) = d.whole(&mut c, HOME) else {
            panic!("claimed")
        };
        assert_eq!(d.wrote, ["link", "pair"], "the link is spent first");
        let p = &d.n.data.pairs[0];
        assert_eq!((d.n.data.pairs.len(), &p.pid), (1, &pid));
        assert!(p.stream && p.new);
        assert_eq!(p.via.as_deref(), Some("k0000001"));
        assert_eq!((p.name.as_str(), p.ip), ("pocket", ip(HOME)));
        assert_eq!(p.secret, c.host.as_ref().unwrap().2, "both have one secret");
        // its answer was lost: the same reveal again, for a minute
        let (s, v) = d.hear(HOME, &c.reveal().unwrap());
        assert_eq!(c.heard(s, &v), Said::Yes(pid.clone(), false));
        assert_eq!(d.n.data.pairs.len(), 1, "never a second pair");
        assert_eq!(d.wrote.len(), 2);
        d.mono += 60_001;
        let (s, v) = d.hear(HOME, &c.reveal().unwrap());
        assert_eq!(c.heard(s, &v), Said::End("used"));
        // a second device: told, and nothing changes
        assert_eq!(d.whole(&mut phone(), "192.168.1.34"), Said::End("used"));
        assert_eq!(d.n.data.pairs.len(), 1);
    }

    fn back() -> Back {
        Back {
            pid: "p0000abc".into(),
            port: 6683,
        }
    }

    /// A claim for both directions, of the bridge that made the link.
    fn laptop(d: &Desk) -> Claimer {
        let pin = pin_of(&d.n.public_key());
        phone().pinned(Some(pin)).both(Some(back()))
    }

    fn pair_of(d: &Desk, i: usize) -> crate::nearby::Pair {
        d.n.data.pairs[i].clone()
    }

    #[test]
    fn one_claim_makes_both_directions_and_the_owner_starts_the_second() {
        let mut d = desk();
        let mut c = laptop(&d);
        let Said::Yes(pid, true) = d.whole(&mut c, HOME) else {
            panic!("claimed")
        };
        let p = pair_of(&d, 0);
        assert!(p.stream && p.new && p.back == Some(back()));
        // nothing to ask before the owner's word, in memory, in the file, or for the page
        assert!(d.n.data.hosts.is_empty());
        let file = d.n.data.file_bytes();
        assert!(Data::parse_file(&file).unwrap() == d.n.data);
        // the answer again is the same one
        let (s, v) = d.hear(HOME, &c.reveal().unwrap());
        assert_eq!(c.heard(s, &v), Said::Yes(pid.clone(), true));
        // "seen" alone, as an older page says it: still nothing
        assert_eq!(d.n.seen(&pid, |_| Ok::<(), ()>(())), Ok(true));
        assert!(d.n.data.hosts.is_empty() && pair_of(&d, 0).back.is_some());
        // a write that fails changes nothing
        let id = || "a1b2c3d4".to_string();
        assert!(d.n.mine(&pid, id(), 0, T0, |_| Err(())).is_err());
        assert!(d.n.data.hosts.is_empty() && pair_of(&d, 0).back.is_some());
        assert!(matches!(
            d.n.mine("p0000000", id(), 0, T0, |_| Ok::<(), ()>(())),
            Ok(false)
        ));
        assert!(matches!(
            d.n.mine(&pid, id(), 0, T0, |_| Ok::<(), ()>(())),
            Ok(true)
        ));
        let h = d.n.data.hosts[0].clone();
        assert_eq!((h.ip, h.port, h.name.as_str()), (ip(HOME), 6683, "pocket"));
        assert_eq!((h.pid.as_str(), h.pair.as_ref()), ("p0000abc", Some(&pid)));
        assert!(pair_of(&d, 0).back.is_none() && !pair_of(&d, 0).new);
        // once only
        assert!(matches!(
            d.n.mine(&pid, id(), 0, T0, |_| Ok::<(), ()>(())),
            Ok(true)
        ));
        assert_eq!(d.n.data.hosts.len(), 1);
        assert!(Data::parse_file(&d.n.data.file_bytes()).unwrap() == d.n.data);

        // the claimer's side: its pair opens to what the maker signs, and to nothing of the first direction
        let secret = c.host.as_ref().unwrap().2;
        let got = Claimed {
            pid: pid.clone(),
            secret,
            bid: HOST.into(),
            at: ip("192.168.1.20"),
            both: Some(true),
        };
        let mine = got.pair(back(), "DESK-PC".into(), T0);
        assert!(mine.secret == h.secret && mine.secret != p.secret);
        assert!(mine.stream && mine.new && mine.back.is_none());
        assert!(mine.via.is_none(), "no code of its own made it");
        let mut laptop = Nearby::new(Data {
            bid: GUEST.into(),
            pairs: vec![mine],
            ..Data::default()
        })
        .unwrap()
        .0;
        let n = "000102030405060708090a0b";
        let mut asks = |secret: &[u8; 32]| {
            let path = crate::nearby::list_path(secret, "p0000abc", n, None);
            let m = path.rsplit_once("&m=").unwrap().1.to_string();
            laptop.check_pair(5000, "p0000abc", (n, "", &m))
        };
        assert_eq!(asks(&p.secret), Err(404), "the other direction's key");
        assert_eq!(asks(&h.secret), Ok(h.secret));
    }

    #[test]
    fn a_claim_without_both_is_as_before() {
        let mut d = desk();
        let mut c = phone().both(Some(back()));
        assert!(c.knock().get("both").is_none(), "never without the pin");
        let k = c.knock();
        let msg = [
            &b"mote-play-knock-1"[..],
            &c.own.pk,
            &c.c,
            GUEST.as_bytes(),
            b"pocket",
        ];
        assert_eq!(k["m"], c.link.tag(&msg.concat()));
        let (s, v) = d.hear(HOME, &k);
        assert_eq!(c.heard(s, &v), Said::Open);
        let (_, v) = d.hear(HOME, &c.reveal().unwrap());
        assert_eq!(v.as_object().unwrap().len(), 4, "no word of it: {v}");
        assert!(matches!(c.heard(200, &v), Said::Yes(_, false)));
        assert!(pair_of(&d, 0).back.is_none());
    }

    #[test]
    fn nobody_on_the_way_adds_takes_off_or_changes_the_other_direction() {
        let mut d = desk();
        let mut c = laptop(&d);
        let (s, v) = d.hear(HOME, &c.knock());
        assert_eq!(c.heard(s, &v), Said::Open);
        let reveal = c.reveal().unwrap();
        let without = |v: &Value| {
            let mut v = v.clone();
            v.as_object_mut().unwrap().remove("both");
            v
        };
        let mut other = reveal.clone();
        other["both"]["port"] = 7000.into();
        for bad in [without(&reveal), other] {
            assert_eq!(d.hear(HOME, &bad).0, 404);
        }
        // onto a claim that did not ask
        let mut plain = phone();
        let (s, v) = d.hear(HOME, &plain.knock());
        assert_eq!(plain.heard(s, &v), Said::Open);
        let mut more = plain.reveal().unwrap();
        more["both"] = back().to_json();
        assert_eq!(d.hear(HOME, &more).0, 404);
        // a knock never has it: nothing is offered before the pin was checked
        assert!(c.knock().get("both").is_none());
        let mut early = c.knock();
        early["both"] = back().to_json();
        assert_eq!(parse_knock(early.to_string().as_bytes()), None);
        assert!(d.wrote.is_empty());
        // the answer's word is signed as well
        let (s, v) = d.hear(HOME, &reveal);
        let mut no = v.clone();
        no["both"] = false.into();
        for bad in [no, without(&v)] {
            assert_eq!(c.heard(s, &bad), Said::Bad);
        }
        assert!(matches!(c.heard(s, &v), Said::Yes(_, true)));
        // and an answer for both means nothing to a claim for one
        d.plays = vec![play(T0)];
        let mut plain = phone();
        let (s, v) = d.hear(HOME, &plain.knock());
        assert_eq!(plain.heard(s, &v), Said::Open);
        let (s, mut v) = d.hear(HOME, &plain.reveal().unwrap());
        v["both"] = true.into();
        assert_eq!(plain.heard(s, &v), Said::Bad);
        for bad in [
            json!(true),
            json!({ "pid": "p0000abc" }),
            json!({ "pid": "p0000abc", "port": 80 }),
            json!({ "pid": "k0000abc", "port": 6683 }),
            json!({ "pid": "p0000abc", "port": 6683, "ip": "192.168.1.9" }),
        ] {
            assert_eq!(Back::parse(&bad), None, "{bad}");
        }
    }

    /// In between, with the link's key: every MAC can be made anew, but the offer is in the secret, which only
    /// the two ends have. Whatever was changed, no `yes` fits, and the pair left behind opens nothing.
    #[test]
    fn who_read_the_link_cannot_change_the_offer_on_the_way() {
        let link = LinkKey::of(KEY).unwrap();
        let other = |pid: &str, port| Back {
            pid: pid.into(),
            port,
        };
        let same = back();
        for (offer, name) in [
            (Some(other(&same.pid, 7000)), "pocket"),
            (Some(other("p0000fff", same.port)), "pocket"),
            (Some(same.clone()), "den"),
            (None, "pocket"),
        ] {
            let mut d = desk();
            let mut c = laptop(&d);
            // 1. the knock goes on, under another name where that is what is changed
            let mut k = c.knock();
            k["name"] = name.into();
            k["m"] = link.tag(&knock_msg(&c.own.pk, &c.c, &c.gbid, name)).into();
            let (s, v) = d.hear(HOME, &k);
            // 2. the bridge's own answer: the pin fits, and the claimer reveals
            assert_eq!(c.heard(s, &v), Said::Open, "{name}");
            let (who, hn, secret) = c.host.clone().unwrap();
            // 3. the reveal goes on with the other offer
            let mut r = c.reveal().unwrap();
            r["name"] = name.into();
            match &offer {
                Some(b) => r["both"] = b.to_json(),
                None => drop(r.as_object_mut().unwrap().remove("both")),
            }
            r["m"] = link
                .tag(&reveal_msg(&who, &c.gn, &hn, offer.as_ref()))
                .into();
            let (s, v) = d.hear(HOME, &r);
            assert_eq!(
                (s, &v["state"]),
                (200, &json!("yes")),
                "the link is used up"
            );
            assert_eq!(c.heard(s, &v), Said::Bad, "{offer:?} {name}");
            let p = pair_of(&d, 0);
            assert!(p.secret != secret && back_secret(&p.secret) != back_secret(&secret));
        }
    }

    /// Somebody who read the link answers in place of the bridge that made it: with the pin nothing is
    /// revealed to them, so nothing is given to them either.
    #[test]
    fn who_read_the_link_cannot_stand_in_for_its_bridge() {
        let (d, mut thief) = (desk(), desk());
        assert_ne!(pin_of(&d.n.public_key()), pin_of(&thief.n.public_key()));
        let mut c = laptop(&d);
        let (s, v) = thief.hear(HOME, &c.knock());
        assert_eq!((s, &v["state"]), (200, &json!("open")));
        assert_eq!(c.heard(s, &v), Said::Bad);
        assert!(c.reveal().is_none());
        // a claim one way takes the pin too
        let mut c = phone().pinned(Some(pin_of(&d.n.public_key())));
        let (s, v) = thief.hear(HOME, &c.knock());
        assert_eq!(c.heard(s, &v), Said::Bad);
    }

    #[test]
    fn the_other_direction_needs_a_place_and_an_address_to_ask() {
        // eight bridges by a link already: one way, and said so
        let mut d = desk();
        d.linked = 8;
        let mut c = laptop(&d);
        assert!(matches!(d.whole(&mut c, HOME), Said::Yes(_, false)));
        assert!(pair_of(&d, 0).back.is_none() && pair_of(&d, 0).stream);
        // one that waits for the owner holds a place
        let mut d = desk();
        d.linked = 7;
        for (i, want) in [(1u8, true), (2, false)] {
            d.plays = vec![play(T0)];
            let mut c = laptop(&d);
            let said = d.whole(&mut c, &format!("192.168.1.{}", 40 + i));
            assert!(matches!(said, Said::Yes(_, b) if b == want), "{i}");
        }
        // one the owner only looked at, on an older page, holds none for good
        let first = pair_of(&d, 0).pid;
        assert_eq!(d.n.seen(&first, |_| Ok::<(), ()>(())), Ok(true));
        d.plays = vec![play(T0)];
        let mut c = laptop(&d);
        assert!(matches!(
            d.whole(&mut c, "192.168.1.43"),
            Said::Yes(_, true)
        ));
        d.n.data.pairs.drain(..2);
        // the place was taken meanwhile: the owner is told, and the pair waits on
        let pid = pair_of(&d, 0).pid;
        let id = || "a1b2c3d4".to_string();
        let full = d.n.mine(&pid, id(), 8, T0, |_| Ok::<(), ()>(()));
        assert!(matches!(full, Err(crate::nearby::AnswerErr::Full)));
        assert!(pair_of(&d, 0).new && pair_of(&d, 0).back.is_some());
        // this computer itself is no bridge to ask
        let mut d = desk();
        let mut c = laptop(&d);
        assert!(matches!(d.whole(&mut c, "127.0.0.1"), Said::Yes(_, false)));
    }

    #[test]
    fn a_link_may_be_for_the_list_only() {
        let mut d = desk();
        d.plays[0].stream = false;
        assert!(matches!(d.whole(&mut phone(), HOME), Said::Yes(..)));
        assert!(!pair_of(&d, 0).stream && pair_of(&d, 0).new);
    }

    #[test]
    fn of_two_devices_at_once_one_wins() {
        let mut d = desk();
        let (mut a, mut b) = (phone(), phone());
        for (c, src) in [(&mut a, HOME), (&mut b, "192.168.1.34")] {
            let (s, v) = d.hear(src, &c.knock());
            assert_eq!(c.heard(s, &v), Said::Open);
        }
        let (s, v) = d.hear("192.168.1.34", &b.reveal().unwrap());
        assert!(matches!(b.heard(s, &v), Said::Yes(..)));
        let (s, v) = d.hear(HOME, &a.reveal().unwrap());
        assert_eq!(a.heard(s, &v), Said::End("used"));
        assert_eq!(d.n.data.pairs.len(), 1);
    }

    #[test]
    fn an_existing_pair_is_never_replaced_whatever_id_is_claimed() {
        let mut d = desk();
        assert!(matches!(d.whole(&mut phone(), HOME), Said::Yes(..)));
        let old = d.n.data.pairs[0].clone();
        d.plays.push(Play {
            id: "k0000002".into(),
            key: format!("p{}", "7".repeat(32)),
            ..play(T0)
        });
        let mut again = Claimer::new(&d.plays[1].key, GUEST, "pocket").unwrap();
        assert!(matches!(d.whole(&mut again, HOME), Said::Yes(..)));
        assert_eq!(d.n.data.pairs.len(), 2, "beside it");
        assert!(d.n.data.pairs[0] == old, "untouched");
        assert_ne!(d.n.data.pairs[1].secret, old.secret);
    }

    #[test]
    fn a_recorded_knock_or_reveal_is_useless() {
        let mut d = desk();
        let mut c = phone();
        let knock = c.knock();
        let (s, v) = d.hear(HOME, &knock);
        assert_eq!(c.heard(s, &v), Said::Open);
        // the knock replayed: the same public answer, nothing kept, nothing spent
        let (s2, v2) = d.hear(HOME, &knock);
        assert_eq!((s2, &v2), (s, &v));
        assert!(d.wrote.is_empty() && d.n.data.pairs.is_empty());
        let reveal = c.reveal().unwrap();
        // from another address, and in another run of the host: not even counted as this link's
        assert_eq!(d.hear("192.168.1.66", &reveal).0, 404);
        let mut later = desk();
        assert_eq!(later.hear(HOME, &reveal).0, 404);
        assert!(later.wrote.is_empty());
        // any part of it changed (five: no more than one address may get wrong)
        for (f, x) in [
            ("bid", json!("cccccccccccccccc")),
            ("name", json!("other")),
            ("gn", json!("00".repeat(16))),
            ("pk", json!("11".repeat(32))),
            ("c", json!("22".repeat(32))),
        ] {
            let mut bad = reveal.clone();
            bad[f] = x;
            assert_eq!(d.hear(HOME, &bad).0, 404, "{f}");
        }
        assert!(d.wrote.is_empty());
        // after the claim the replayer gets what the winner got, which says nothing without its key
        let (s, v) = d.hear(HOME, &reveal);
        let Said::Yes(..) = c.heard(s, &v) else {
            panic!("claimed")
        };
        assert_eq!(d.hear(HOME, &reveal), (s, v));
        assert_eq!(d.n.data.pairs.len(), 1);
    }

    #[test]
    fn a_link_that_is_over_says_so_only_to_who_has_its_key() {
        let mut d = desk();
        d.now = T0 + LIFE_S;
        assert_eq!(d.whole(&mut phone(), HOME), Said::End("expired"));
        // over between the knock and the reveal
        d.plays = vec![play(T0)];
        d.now = T0 + LIFE_S - 1;
        let mut c = phone();
        let (s, v) = d.hear(HOME, &c.knock());
        assert_eq!(c.heard(s, &v), Said::Open);
        d.now += 1;
        let (s, v) = d.hear(HOME, &c.reveal().unwrap());
        assert_eq!(c.heard(s, &v), Said::End("expired"));
        d.now = T0;
        d.plays[0].mark = Mark::Void;
        assert_eq!(d.whole(&mut phone(), HOME), Said::End("void"));
        assert!(d.wrote.is_empty() && d.n.data.pairs.is_empty());
        let mut other = Claimer::new(&format!("p{}", "0".repeat(32)), GUEST, "x").unwrap();
        assert_eq!(d.whole(&mut other, HOME), Said::Refused);
        // taken away altogether
        d.plays.clear();
        assert_eq!(d.whole(&mut phone(), HOME), Said::Refused);
    }

    #[test]
    fn a_write_that_fails_leaves_less_access_never_more() {
        // the link could not be marked: nothing happened, it can be tried again
        let mut d = desk();
        d.spend_fails = true;
        let mut c = phone();
        assert_eq!(d.whole(&mut c, HOME), Said::Failed);
        assert!(d.n.data.pairs.is_empty());
        d.spend_fails = false;
        assert!(matches!(d.whole(&mut phone(), HOME), Said::Yes(..)));
        // the pair could not be stored (or the bridge ended here): spent, and no pair
        let mut d = desk();
        d.save_fails = true;
        assert_eq!(d.whole(&mut phone(), HOME), Said::Failed);
        assert_eq!(d.wrote, ["link"]);
        assert!(d.n.data.pairs.is_empty());
        d.save_fails = false;
        assert_eq!(d.whole(&mut phone(), HOME), Said::End("used"));
    }

    #[test]
    fn a_blocked_device_or_a_full_bridge_does_not_use_the_link_up() {
        let mut d = desk();
        d.n.data.blocked.push(crate::nearby::Blocked {
            bid: GUEST.into(),
            name: "pocket".into(),
            at: 1,
        });
        assert_eq!(d.whole(&mut phone(), HOME), Said::End("no"));
        d.n.data.blocked.clear();
        let mut me = Claimer::new(KEY, HOST, "x").unwrap();
        assert_eq!(d.whole(&mut me, HOME), Said::End("no"), "this bridge's id");
        assert!(matches!(d.whole(&mut phone(), HOME), Said::Yes(..)));
        let one = d.n.data.pairs[0].clone();
        d.plays = vec![play(T0)];
        for i in 1..MAX_PAIRS {
            d.n.data.pairs.push(crate::nearby::Pair {
                pid: format!("p{i:07x}"),
                ..one.clone()
            });
        }
        assert_eq!(d.whole(&mut phone(), "192.168.1.34"), Said::End("full"));
        assert_eq!(d.plays[0].mark, Mark::Fresh);
    }

    #[test]
    fn bad_knocks_have_a_limit_of_their_own_and_never_stop_a_right_one() {
        let mut d = desk();
        let bad = |src: &str, d: &mut Desk| {
            let c = Claimer::new(&format!("p{}", "0".repeat(32)), GUEST, "x").unwrap();
            d.hear(src, &c.knock()).0
        };
        let codes: Vec<u16> = (0..7).map(|_| bad(HOME, &mut d)).collect();
        assert_eq!(codes, [404, 404, 404, 404, 404, 429, 429]);
        for i in 0..60 {
            bad(&format!("192.168.1.{}", 40 + i), &mut d);
        }
        // the MAC goes first: a right one passes from the same address, with every limit reached
        assert!(matches!(d.whole(&mut phone(), HOME), Said::Yes(..)));
        // and the limit for four-digit knocks is as it was
        assert_eq!(d.n.knocks_counted(), 0);
    }

    #[test]
    fn the_asking_side_believes_only_the_bridge_that_made_the_link() {
        let mut d = desk();
        let mut c = phone();
        let (s, v) = d.hear(HOME, &c.knock());
        for (f, x) in [
            ("hpk", json!("11".repeat(32))),
            ("hbid", json!("cccccccccccccccc")),
            ("hbid", json!(GUEST)),
            ("hn", json!("00".repeat(16))),
            ("m", json!("00".repeat(32))),
            ("v", json!(1)),
            ("state", json!("yes")),
            ("state", json!("used")),
        ] {
            let mut bad = v.clone();
            bad[f] = x;
            assert_eq!(c.heard(s, &bad), Said::Bad, "{f}");
            assert!(c.reveal().is_none());
        }
        // an answer meant for another device
        assert_eq!(phone().heard(s, &v), Said::Bad);
        assert_eq!(c.heard(s, &v), Said::Open);
        let (s, v) = d.hear(HOME, &c.reveal().unwrap());
        let mut bad = v.clone();
        bad["pid"] = json!("p0000000");
        assert_eq!(c.heard(s, &bad), Said::Bad);
        assert!(matches!(c.heard(s, &v), Said::Yes(..)));
        for (code, want) in [
            (400, Said::Refused),
            (403, Said::Refused),
            (404, Said::Refused),
            (429, Said::Busy),
            (302, Said::Bad),
            (500, Said::Bad),
        ] {
            assert_eq!(phone().heard(code, &Value::Null), want, "{code}");
        }
    }

    const TS: &str = "100.101.102.103";
    const TS_MINE: &str = "100.101.102.104";

    #[test]
    fn a_link_is_opened_over_the_home_network_or_this_machines_own_tailscale() {
        let nets = [Net {
            ip: ip("192.168.1.33"),
            mask: ip("255.255.255.0"),
        }];
        let (pc, mine, home) = (ip("192.168.1.20"), ip("192.168.1.33"), &nets[..]);
        let (ts, my_ts) = (ip(TS), ip(TS_MINE));
        let route = |a: Ipv4Addr| Some(IpAddr::V4(if v4_cgnat(a) { my_ts } else { mine }));
        assert_eq!(
            ways(pc, Some(ts), Some(my_ts), home, route),
            [(ts, my_ts), (pc, mine)]
        );
        assert_eq!(ways(ts, None, Some(my_ts), &[], route), [(ts, my_ts)]);
        // no Tailscale here, or the OS would go another way: a stranger behind the same carrier
        assert_eq!(ways(pc, Some(ts), None, home, route), [(pc, mine)]);
        let carrier = |_| Some(IpAddr::V4(mine));
        assert!(ways(ts, None, Some(my_ts), home, carrier).is_empty());
        // a home address of some other home
        assert!(ways(ip("192.168.7.20"), None, None, home, route).is_empty());
        let vpn = |_| Some(IpAddr::V4(ip("10.9.9.9")));
        assert!(ways(pc, None, None, home, vpn).is_empty());
        // itself
        assert!(ways(mine, Some(my_ts), Some(my_ts), home, route).is_empty());
        // a VPN's /24 inside the office's /16, whichever is listed first
        let net = |i: &str, m: &str| Net {
            ip: ip(i),
            mask: ip(m),
        };
        let wg = net("10.8.1.2", "255.255.255.0");
        let eth = net("10.8.0.1", "255.255.0.0");
        let to = ip("10.8.1.33");
        for nets in [[wg, eth], [eth, wg]] {
            let by = |a: Net| move |_: Ipv4Addr| Some(IpAddr::V4(a.ip));
            assert_eq!(ways(to, None, None, &nets, by(wg)), [(to, wg.ip)]);
            assert_eq!(ways(to, None, None, &nets, by(eth)), [(to, eth.ip)]);
            assert!(ways(wg.ip, None, None, &nets, by(eth)).is_empty(), "itself");
        }
    }

    /// `claim` itself: past an address that is not the bridge, the reveal again when its answer was
    /// lost, and never to another address.
    #[tokio::test(start_paused = true)]
    async fn a_claim_finds_its_bridge_and_survives_a_lost_answer() {
        let d = RefCell::new(desk());
        let to = [(ip(TS), ip(TS_MINE)), (ip("192.168.1.20"), ip(HOME))];
        let lost = Cell::new(1);
        let asked = RefCell::new(Vec::new());
        let ask = |to: Ipv4Addr, from: Ipv4Addr, body: Value| {
            let reveal = body.get("gn").is_some();
            asked.borrow_mut().push((to, reveal));
            let r = if to == ip(TS) {
                Some((200, json!({ "v": 2, "state": "open" })))
            } else {
                let r = d.borrow_mut().hear(&from.to_string(), &body);
                let drop = reveal && lost.replace(lost.get().max(1) - 1) > 0;
                (!drop).then_some(r)
            };
            std::future::ready(r)
        };
        let pause = Duration::from_secs(1);
        let mut c = phone();
        let Ok(got) = claim(&mut c, &to, ask, pause).await else {
            panic!("claimed")
        };
        assert_eq!((got.bid.as_str(), got.at), (HOST, to[1].0));
        assert!(got.secret == d.borrow().n.data.pairs[0].secret);
        assert_eq!(got.pid, d.borrow().n.data.pairs[0].pid);
        // of the link's two addresses only the one that answered is kept
        let h = got.host("a1b2c3d4".into(), 6683, "DESK-PC".into(), 1);
        assert_eq!((h.ip, h.alt), (to[1].0, None));
        *d.borrow_mut() = desk();
        let far = [(ip(TS), ip(TS_MINE))];
        let there = |_: Ipv4Addr, from: Ipv4Addr, body: Value| {
            std::future::ready(Some(d.borrow_mut().hear(&from.to_string(), &body)))
        };
        let Ok(got) = claim(&mut phone(), &far, there, pause).await else {
            panic!("claimed over Tailscale")
        };
        let h = got.host("a1b2c3d4".into(), 6683, "DESK-PC".into(), 1);
        assert_eq!((h.ip, h.alt), (ip(TS), None), "no home address with it");
        assert_eq!(
            asked.take(),
            [
                (to[0].0, false),
                (to[1].0, false),
                (to[1].0, true),
                (to[1].0, true)
            ]
        );
        // the next device
        let e = claim(&mut phone(), &to, ask, pause).await.err();
        assert_eq!(e, Some(Fail::End("used")));
        // nobody there; and an answer that never comes after the reveal
        let none = |_: Ipv4Addr, _: Ipv4Addr, _: Value| std::future::ready(None::<(u16, Value)>);
        let e = claim(&mut phone(), &to, none, pause).await.err();
        assert_eq!(e, Some(Fail::Unreachable));
        *d.borrow_mut() = desk();
        lost.set(9);
        let e = claim(&mut phone(), &to[1..], ask, pause).await.err();
        assert_eq!(e, Some(Fail::Lost));
    }

    /// After the reveal the host may hold a pair: what anyone on the way could have said, or the host
    /// after a restart, never ends the claim as "not that bridge".
    #[tokio::test(start_paused = true)]
    async fn after_a_reveal_only_the_links_bridge_can_end_a_claim() {
        let to = [(ip("192.168.1.20"), ip(HOME))];
        let pause = Duration::from_secs(1);
        let forged = json!({ "v": 2, "state": "used", "m": "00".repeat(32) });
        for (code, v) in [
            (404, Value::Null),
            (429, Value::Null),
            (403, Value::Null),
            (302, Value::Null),
            (500, Value::Null),
            (200, Value::Null),
            (200, forged),
        ] {
            // `bad` answers in place of the host's, whose pair is made at the first reveal
            for (bad, want) in [(1, None), (9, Some(Fail::Lost))] {
                let d = RefCell::new(desk());
                let left = Cell::new(bad);
                let ask = |_: Ipv4Addr, from: Ipv4Addr, body: Value| {
                    let r = d.borrow_mut().hear(&from.to_string(), &body);
                    let swap = body.get("gn").is_some() && left.get() > 0;
                    if swap {
                        left.set(left.get() - 1);
                    }
                    std::future::ready(Some(if swap { (code, v.clone()) } else { r }))
                };
                let e = claim(&mut phone(), &to, ask, pause).await.err();
                assert_eq!(e, want, "{code} {bad}");
                assert_eq!(d.borrow().n.data.pairs.len(), 1, "it holds the pair");
            }
        }
        let (why, says) = Fail::Lost.says();
        assert_eq!(why, "lost");
        assert!(says.contains("look on the other computer") && says.contains("remove it there"));
        // before the reveal they still mean what they say
        for (code, want) in [(404, Fail::Refused), (429, Fail::Busy), (302, Fail::Bad)] {
            let ask =
                |_: Ipv4Addr, _: Ipv4Addr, _: Value| std::future::ready(Some((code, Value::Null)));
            let e = claim(&mut phone(), &to, ask, pause).await.err();
            assert_eq!(e, Some(want));
        }
    }
}
