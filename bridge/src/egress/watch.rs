// The watch's decisions: is the chosen connection there, and does Mote's traffic go through it? Pure.
//
// A look (`Sample`) holds what the system says of its adapters, and for each address in `rules::PROBES_*` which way a
// socket of this process would leave. "Through" is said only when every sign is there, one by one: what is missing,
// doubtful or shared with another adapter is one of the other three, and all of those are closed.

use super::clock::Moment;
use super::rules::{ASIDE_CLOSES, FRESH, MAC_FOLLOW_TUNNEL, PROBES_V4, PROBES_V6};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Os {
    Windows,
    Linux,
    Mac,
}

/// What sort of connection an adapter is, as far as the system says.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Tunnel,
    Wired,
    Wifi,
    /// A net of one's own devices (Tailscale).
    Mesh,
    /// Nobody can say whether it is a VPN: a dialled connection (PPP) is the internet itself here and a VPN there.
    Other,
}

impl Kind {
    const ALL: [(Kind, &'static str); 5] = [
        (Kind::Tunnel, "tunnel"),
        (Kind::Wired, "wired"),
        (Kind::Wifi, "wifi"),
        (Kind::Mesh, "mesh"),
        (Kind::Other, "other"),
    ];

    pub fn word(self) -> &'static str {
        Kind::ALL.iter().find(|k| k.0 == self).map_or("", |k| k.1)
    }

    pub fn of_word(w: &str) -> Option<Kind> {
        Kind::ALL.iter().find(|k| k.1 == w).map(|k| k.0)
    }
}

/// How the connection the owner chose is known again.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AdapterId {
    /// Windows' own id of it, which a new name does not change.
    pub id: Option<String>,
    pub name: String,
    pub descr: Option<String>,
    pub kind: Kind,
}

impl AdapterId {
    /// Another one for each choice, without its name.
    pub fn hash(&self) -> String {
        let all = format!("{self:?}");
        let h = aws_lc_rs::digest::digest(&aws_lc_rs::digest::SHA256, all.as_bytes());
        h.as_ref().iter().map(|b| format!("{b:02x}")).collect()
    }
}

/// One look.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Sample {
    /// From before the first question: one that hung, or that a sleep cut in two, is as old as its oldest answer.
    pub at: Moment,
    pub ifaces: Vec<IfaceNow>,
    /// Plain sockets: the way the system sends.
    pub routes: Vec<Probe>,
    /// Sockets tied to the chosen adapter, as the engine's are. None while nothing is held.
    pub tied: Vec<Probe>,
}

/// An adapter, as it is now.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct IfaceNow {
    pub id: Option<String>,
    pub name: String,
    pub descr: Option<String>,
    pub index: u32,
    pub kind: Kind,
    pub up: bool,
    pub v4: Vec<Ipv4Addr>,
    pub v6: Vec<Ipv6Addr>,
}

/// A socket pointed at `to`. Nothing was sent.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Probe {
    pub to: IpAddr,
    pub got: Got,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Got {
    /// `index`: the adapter's number where the system said it, else 0. Two VPNs may give out the same address.
    Left { local: IpAddr, index: u32 },
    /// The socket could not be connected.
    NoAnswer,
}

/// The chosen adapter as it is now, with what a socket is tied to. Two that differ in anything are two ties.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Adapter {
    pub id: AdapterId,
    pub v4: Ipv4Addr,
    /// How often it has appeared in this run. `judge` cannot know it (0): the gate counts and fills it in. After a
    /// going it is another one, so no socket from before sends.
    pub seen: u64,
}

/// What one look says about the chosen connection.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Verdict {
    /// It is up, and everything asked goes through it.
    Through(Adapter),
    Gone,
    /// It is up, but something goes another way; by which adapter, when that is known.
    Aside {
        by: Option<String>,
    },
    /// Another connection has the same address, so nobody can say by which of the two anything leaves.
    Twice,
    /// Not everything asked was answered.
    Unclear,
}

/// The newest look as it is decided on, in ages from a clock that counts sleep.
#[derive(Clone, Copy)]
pub struct Look<'a> {
    /// The connection that `judge` was asked about.
    pub chosen: &'a AdapterId,
    pub verdict: &'a Verdict,
    pub age_ms: u64,
    /// How long looks have said this same thing of it, the adapter with its address and `seen` included: from the
    /// first of these looks to the newest, never to now. A gap of more than `FRESH` between two starts it again.
    pub good_ms: u64,
    /// A real connection was turned round, and nothing has ended that yet.
    pub turned: Option<Turned>,
}

/// How a gate that a turned connection closed opens again.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Turned {
    /// Once the adapter has gone and come back, or by the owner's word.
    Once,
    /// By the owner's word alone. It is not the first time in this run: a VPN that takes its adapter away at each
    /// reconnect would else open it every time, and each time peers see the real address.
    Again,
}

/// Why this computer seems to send through a VPN.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Reason {
    pub name: String,
    pub kind: Kind,
}

/// A connection the owner may choose. The page gets a name made for this run in place of `who.id`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Offer {
    pub who: AdapterId,
    /// Why it cannot be held to, though it is a way out.
    pub no: Option<NoUse>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NoUse {
    Ipv6Only,
}

impl IfaceNow {
    pub fn who(&self) -> AdapterId {
        AdapterId {
            id: self.id.clone(),
            name: self.name.clone(),
            descr: self.descr.clone(),
            kind: self.kind,
        }
    }

    fn has(&self, ip: IpAddr) -> bool {
        match ip {
            IpAddr::V4(a) => self.v4.contains(&a),
            IpAddr::V6(a) => self.v6.contains(&a),
        }
    }
}

/// The looks of a run, one after another.
#[derive(Default)]
pub struct Looks {
    last: Option<Taken>,
    /// How often a chosen connection has appeared, and its number (`number`) since then.
    seen: u64,
    number: Option<u32>,
    /// The connection past which another program sent one of Mote's. No look can see that, so good looks do not
    /// open again.
    turned: Option<(AdapterId, Turned)>,
    /// It has happened in this run.
    before: bool,
}

struct Taken {
    chosen: AdapterId,
    verdict: Verdict,
    /// The first of those that agree with this one, and this one.
    since: Moment,
    at: Moment,
}

impl Looks {
    /// `verdict` and `number`: what `judge` and `number` say of this look. `at`: when it was begun.
    pub fn add(
        &mut self,
        chosen: &AdapterId,
        mut verdict: Verdict,
        number: Option<u32>,
        at: Moment,
    ) {
        // after a sleep nobody knows what happened to it meanwhile: it counts as gone, so an open way closes and
        // its sockets are tied anew
        let near = |l: &Taken| {
            let gap = l.at.until(at);
            gap.is_some_and(|ms| ms <= FRESH.as_millis() as u64)
        };
        let last = self.last.take().filter(|l| l.chosen == *chosen && near(l));
        if last.is_none() || number.is_none() {
            self.number = None;
        }
        if number.is_some() && number != self.number {
            self.seen += 1;
            self.number = number;
        }
        if verdict == Verdict::Gone && number.is_none() {
            self.away();
        }
        match &mut verdict {
            // it is not there and all goes through it: one of the two is wrong
            Verdict::Through(_) if number.is_none() => verdict = Verdict::Unclear,
            Verdict::Through(a) => a.seen = self.seen,
            _ => {}
        }
        let since = last
            .filter(|l| l.verdict == verdict)
            .map_or(at, |l| l.since);
        self.last = Some(Taken {
            chosen: chosen.clone(),
            verdict,
            since,
            at,
        });
    }

    /// The chosen connection's, while it is up.
    pub fn number(&self) -> Option<u32> {
        self.last.as_ref().and(self.number)
    }

    /// It was gone since the last look, though no look has shown it. Call it after the look that was under way has
    /// been added.
    pub fn went(&mut self) {
        self.number = None;
        self.away();
    }

    fn away(&mut self) {
        self.turned.take_if(|t| t.1 == Turned::Once);
    }

    /// One of Mote's connections left by another way than `chosen`. Call it before the look that followed is added: that
    /// one may show it gone.
    pub fn turned(&mut self, chosen: &AdapterId) {
        // several at once are one time
        if self.turned.as_ref().is_some_and(|t| t.0 == *chosen) {
            return;
        }
        let how = match std::mem::replace(&mut self.before, true) {
            true => Turned::Again,
            false => Turned::Once,
        };
        self.turned = Some((chosen.clone(), how));
    }

    /// The owner wants to go on, or has chosen anew.
    pub fn forgive(&mut self) {
        self.turned = None;
    }

    /// `now`: without a time the look is as old as can be.
    pub fn newest(&self, now: Option<Moment>) -> Option<Look<'_>> {
        let l = self.last.as_ref()?;
        Some(Look {
            chosen: &l.chosen,
            verdict: &l.verdict,
            age_ms: now.and_then(|n| l.at.until(n)).unwrap_or(u64::MAX),
            good_ms: l.since.until(l.at).unwrap_or(0),
            turned: self
                .turned
                .as_ref()
                .filter(|t| t.0 == l.chosen)
                .map(|t| t.1),
        })
    }
}

/// Windows ends the description with ` #2` when another device has the same one.
fn unnumbered(descr: &str) -> &str {
    match descr.rsplit_once(" #") {
        Some((d, n)) if !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()) => d,
        _ => descr,
    }
}

/// Does `now` count as the chosen connection? On Windows also one made anew, which has another id: `find` takes that
/// only when the id itself is nowhere.
pub fn same(chosen: &AdapterId, now: &IfaceNow, os: Os) -> bool {
    match os {
        Os::Windows => {
            let id = chosen.id.is_some() && chosen.id == now.id;
            let descr = |d: &'_ Option<String>| d.as_deref().map(unnumbered).map(str::to_string);
            let was = descr(&chosen.descr);
            id || (chosen.name == now.name && was.is_some() && was == descr(&now.descr))
        }
        // there is nothing else. Another VPN's `tun0` of the same kind counts too, and the docs say so; on macOS an
        // old number may go to an adapter of another kind
        Os::Linux | Os::Mac => chosen.name == now.name && chosen.kind == now.kind,
    }
}

/// The chosen connection in a look, up or not.
fn find<'a>(chosen: &AdapterId, s: &'a Sample, os: Os) -> Option<&'a IfaceNow> {
    let its = |i: &&IfaceNow| same(chosen, i, os);
    match os {
        Os::Windows => {
            let by_id = |i: &&IfaceNow| chosen.id.is_some() && chosen.id == i.id;
            s.ifaces.iter().find(by_id).or(s.ifaces.iter().find(its))
        }
        Os::Linux => s.ifaces.iter().find(its),
        Os::Mac => {
            // the system has tunnels of its own, without an IPv4 address, and may give one of them the old number
            let there = s.ifaces.iter().find(|i| its(i) && !i.v4.is_empty());
            there.or_else(|| the_one_tunnel(chosen, s))
        }
    }
}

/// On macOS a tunnel gets a new number at each connect. With only one of the chosen kind, and all going through it, it
/// counts as the chosen one; with two nobody can tell. A VPN with an address in 100.64.0.0/10 reads as `Mesh`.
fn the_one_tunnel<'a>(chosen: &AdapterId, s: &'a Sample) -> Option<&'a IfaceNow> {
    let tunnel = |i: &&IfaceNow| i.kind == chosen.kind && i.up && !i.v4.is_empty();
    let mut all = s.ifaces.iter().filter(tunnel);
    let one = all.next()?;
    let alone = all.next().is_none();
    let renumbered = matches!(chosen.kind, Kind::Tunnel | Kind::Mesh);
    (MAC_FOLLOW_TUNNEL && renumbered && alone && carries(one, &V4, s)).then_some(one)
}

/// Whose way a socket went.
#[derive(Debug, PartialEq)]
enum Went<'a> {
    His,
    Other(Option<&'a IfaceNow>),
    /// By an address that two adapters have.
    Unsure,
    /// It got no way out, or was not asked.
    Nowhere,
}

fn went<'a>(to: IpAddr, probes: &[Probe], him: &IfaceNow, all: &'a [IfaceNow]) -> Went<'a> {
    // one that was not asked is no sign either
    let got = probes.iter().find(|p| p.to == to).map(|p| p.got);
    let Some(Got::Left { local, index }) = got else {
        return Went::Nowhere;
    };
    let told = |i: &&IfaceNow| index == 0 || i.index == index;
    let mut owners = all.iter().filter(|i| i.up && i.has(local)).filter(told);
    let is_him = |i: &IfaceNow| std::ptr::eq(i, him);
    match (owners.next(), owners.next()) {
        (Some(one), None) if is_him(one) => Went::His,
        (Some(one), None) => Went::Other(Some(one)),
        (Some(_), Some(_)) => Went::Unsure,
        // an address that nobody has, or not the one the number says
        (None, _) => Went::Other(
            all.iter()
                .find(|i| index != 0 && i.index == index && !is_him(i)),
        ),
    }
}

const V4: [IpAddr; 2] = [IpAddr::V4(PROBES_V4[0]), IpAddr::V4(PROBES_V4[1])];
const V6: [IpAddr; 2] = [IpAddr::V6(PROBES_V6[0]), IpAddr::V6(PROBES_V6[1])];

fn carries(i: &IfaceNow, to: &[IpAddr; 2], s: &Sample) -> bool {
    let his = |to: &IpAddr| went(*to, &s.routes, i, &s.ifaces) == Went::His;
    i.up && to.iter().all(his)
}

/// One that was switched off keeps its name and number, and the engine's tied sockets do not count it as gone: it is
/// off by the system's word, or by having no address to send from.
fn is_on(i: &IfaceNow) -> bool {
    i.up && !i.v4.is_empty()
}

/// IPv6 decides nothing: under a hold Mote sends none.
pub fn judge(chosen: &AdapterId, s: &Sample, os: Os) -> Verdict {
    judge_by(ASIDE_CLOSES, chosen, s, os)
}

/// Without `aside_closes` it is enough that the tied sockets leave by it, wherever the system sends the others.
fn judge_by(aside_closes: bool, chosen: &AdapterId, s: &Sample, os: Os) -> Verdict {
    let Some(him) = find(chosen, s, os).filter(|i| is_on(i)) else {
        return Verdict::Gone;
    };
    let all = |probes| V4.map(|to| went(to, probes, him, &s.ifaces));
    let (routes, tied) = (all(&s.routes), all(&s.tied));
    if routes == [Went::Nowhere, Went::Nowhere] {
        return Verdict::Gone;
    }
    let count = if aside_closes { &routes[..] } else { &[] };
    for w in count.iter().chain(&tied) {
        if let Went::Other(by) = w {
            let by = by.map(|i| i.name.clone());
            return Verdict::Aside { by };
        }
    }
    if count.iter().chain(&tied).any(|w| *w == Went::Unsure) {
        return Verdict::Twice;
    }
    if count.iter().chain(&tied).any(|w| *w != Went::His) {
        return Verdict::Unclear;
    }
    // what the tied sockets are bound to
    match V4.map(|to| local_v4(&s.tied, to)) {
        [Some(a), Some(b)] if a == b => Verdict::Through(adapter(him, a)),
        _ => Verdict::Unclear,
    }
}

/// The chosen connection's number, while it is up. Another one than at the last look: it went and came back in
/// between, which is a new appearance (`Adapter::seen`). Never to tie by, since the next adapter may get the same.
pub fn number(chosen: &AdapterId, s: &Sample, os: Os) -> Option<u32> {
    find(chosen, s, os).filter(|i| is_on(i)).map(|i| i.index)
}

/// What to tie the sockets to that `Sample::tied` asks for: the chosen connection, if it is up and has an IPv4 address.
/// It says nothing of whether anything goes through it. `seen` is 0 here too.
pub fn to_tie(chosen: &AdapterId, s: &Sample, os: Os) -> Option<Adapter> {
    let him = find(chosen, s, os).filter(|i| i.up)?;
    // of several, the one the system itself sends with
    let used = V4
        .iter()
        .find_map(|to| local_v4(&s.routes, *to).filter(|a| him.v4.contains(a)));
    let v4 = used.or(him.v4.first().copied())?;
    Some(adapter(him, v4))
}

fn adapter(i: &IfaceNow, v4: Ipv4Addr) -> Adapter {
    Adapter {
        id: i.who(),
        v4,
        seen: 0,
    }
}

fn local_v4(probes: &[Probe], to: IpAddr) -> Option<Ipv4Addr> {
    match probes.iter().find(|p| p.to == to)?.got {
        Got::Left {
            local: IpAddr::V4(a),
            ..
        } => Some(a),
        _ => None,
    }
}

/// A VPN, probably: a tunnel, or a net of one's own devices with a way out, takes everything. `None` is "cannot tell"
/// and never "no VPN": one on the router is not seen from here.
pub fn likely(s: &Sample) -> Option<Reason> {
    let vpn = |i: &&IfaceNow| matches!(i.kind, Kind::Tunnel | Kind::Mesh) && carries(i, &V4, s);
    s.ifaces.iter().find(vpn).map(|i| Reason {
        name: i.name.clone(),
        kind: i.kind,
    })
}

/// What the owner may choose now: whatever carries everything, the ordinary connection too when no VPN runs (its kind
/// says so). And, to say why not, a connection that carries IPv6 only.
pub fn offer(s: &Sample) -> Vec<Offer> {
    let one = |i: &IfaceNow| {
        let no = if carries(i, &V4, s) {
            None
        } else if carries(i, &V6, s)
            && !V4
                .iter()
                .any(|to| went(*to, &s.routes, i, &s.ifaces) == Went::His)
        {
            Some(NoUse::Ipv6Only)
        } else {
            return None;
        };
        Some(Offer { who: i.who(), no })
    };
    s.ifaces.iter().filter_map(one).collect()
}

#[cfg(test)]
mod tests {
    use super::super::clock;
    use super::*;

    // ---- invented computers, with addresses from the documentation ranges ----

    const HOME: Ipv4Addr = Ipv4Addr::new(192, 0, 2, 10);
    const VPN: Ipv4Addr = Ipv4Addr::new(198, 51, 100, 7);
    const VPN2: Ipv4Addr = Ipv4Addr::new(203, 0, 113, 9);
    const HOME6: Ipv6Addr = Ipv6Addr::new(0x2001, 0xdb8, 0, 0, 0, 0, 0, 1);
    const VPN6: Ipv6Addr = Ipv6Addr::new(0x2001, 0xdb8, 1, 0, 0, 0, 0, 1);
    const ALL_OS: [Os; 3] = [Os::Windows, Os::Linux, Os::Mac];

    fn iface(name: &str, index: u32, kind: Kind, v4: &[Ipv4Addr]) -> IfaceNow {
        IfaceNow {
            id: None,
            name: name.into(),
            descr: None,
            index,
            kind,
            up: true,
            v4: v4.to_vec(),
            v6: vec![],
        }
    }

    /// The ordinary connection, and a VPN beside it.
    fn wifi() -> IfaceNow {
        iface("home", 2, Kind::Wifi, &[HOME])
    }

    fn vpn(os: Os) -> IfaceNow {
        let name = match os {
            Os::Windows => "Some VPN",
            Os::Linux => "tun0",
            Os::Mac => "utun4",
        };
        let windows = |t: &str| (os == Os::Windows).then(|| t.to_string());
        IfaceNow {
            id: windows("{id-1}"),
            descr: windows("Some Tunnel"),
            ..iface(name, 7, Kind::Tunnel, &[VPN])
        }
    }

    fn left(to: [IpAddr; 2], by: [Option<IpAddr>; 2]) -> Vec<Probe> {
        let got = |a: Option<IpAddr>| match a {
            Some(local) => Got::Left { local, index: 0 },
            None => Got::NoAnswer,
        };
        (0..2)
            .map(|i| Probe {
                to: to[i],
                got: got(by[i]),
            })
            .collect()
    }

    fn v4(a: Ipv4Addr, b: Ipv4Addr) -> Vec<Probe> {
        left(V4, [Some(a.into()), Some(b.into())])
    }

    fn sample(ifaces: Vec<IfaceNow>, routes: Vec<Probe>, tied: Vec<Probe>) -> Sample {
        Sample {
            at: clock::now().unwrap(),
            ifaces,
            routes,
            tied,
        }
    }

    /// All goes through the VPN.
    fn good(os: Os) -> Sample {
        sample(vec![wifi(), vpn(os)], v4(VPN, VPN), v4(VPN, VPN))
    }

    fn on(s: &Sample, os: Os) -> Verdict {
        judge(&vpn(os).who(), s, os)
    }

    fn aside(by: &str) -> Verdict {
        Verdict::Aside {
            by: Some(by.into()),
        }
    }

    fn through(i: &IfaceNow) -> Verdict {
        Verdict::Through(adapter(i, i.v4[0]))
    }

    #[test]
    fn all_through_it_is_through() {
        for os in ALL_OS {
            assert_eq!(on(&good(os), os), through(&vpn(os)));
        }
    }

    /// Each sign taken away or turned, one at a time and two at a time: never through.
    #[test]
    fn through_needs_every_sign() {
        let other = |p: &mut Probe| {
            p.got = Got::Left {
                local: HOME.into(),
                index: 0,
            }
        };
        let none = |p: &mut Probe| p.got = Got::NoAnswer;
        let foreign = |p: &mut Probe| {
            p.got = Got::Left {
                local: VPN2.into(),
                index: 0,
            }
        };
        let elsewhere = |p: &mut Probe| p.to = IpAddr::V4(Ipv4Addr::new(96, 0, 0, 2));
        let v6 = |p: &mut Probe| {
            p.got = Got::Left {
                local: VPN6.into(),
                index: 0,
            }
        };
        let wrong_number = |p: &mut Probe| {
            p.got = Got::Left {
                local: VPN.into(),
                index: 2,
            }
        };
        let turns: [&dyn Fn(&mut Probe); 6] =
            [&other, &none, &foreign, &elsewhere, &v6, &wrong_number];
        for os in ALL_OS {
            for a in 0..4 {
                for b in 0..4 {
                    for x in turns {
                        for y in turns {
                            let mut s = good(os);
                            let mut at = s.routes.iter_mut().chain(&mut s.tied).collect::<Vec<_>>();
                            x(at[a]);
                            y(at[b]);
                            let v = on(&s, os);
                            assert!(!matches!(v, Verdict::Through(_)), "{a} {b} {s:?}");
                        }
                    }
                }
                let mut s = good(os);
                if a < 2 {
                    s.routes.remove(a);
                } else {
                    s.tied.remove(a - 2);
                }
                assert_eq!(on(&s, os), Verdict::Unclear, "{s:?}");
            }
        }
    }

    #[test]
    fn an_empty_sample_is_gone() {
        for os in ALL_OS {
            assert_eq!(on(&sample(vec![], vec![], vec![]), os), Verdict::Gone);
        }
    }

    #[test]
    fn no_probe_answered_is_not_through() {
        for os in ALL_OS {
            for none in [vec![], left(V4, [None, None])] {
                let mut s = good(os);
                s.routes = none;
                assert_eq!(on(&s, os), Verdict::Gone);
            }
        }
    }

    #[test]
    fn one_half_unanswered_is_not_through() {
        for os in ALL_OS {
            for half in [[Some(VPN.into()), None], [None, Some(VPN.into())]] {
                let mut s = good(os);
                s.routes = left(V4, half);
                assert_eq!(on(&s, os), Verdict::Unclear);
                let mut s = good(os);
                s.tied = left(V4, half);
                assert_eq!(on(&s, os), Verdict::Unclear);
            }
        }
    }

    #[test]
    fn no_tied_probe_is_not_through() {
        for os in ALL_OS {
            for none in [vec![], left(V4, [None, None])] {
                let mut s = good(os);
                s.tied = none;
                assert_eq!(on(&s, os), Verdict::Unclear);
            }
        }
    }

    #[test]
    fn gone() {
        for os in ALL_OS {
            let mut s = sample(vec![wifi()], v4(HOME, HOME), vec![]);
            assert_eq!(on(&s, os), Verdict::Gone);
            // off, but still listed, even with every other sign
            s = good(os);
            s.ifaces[1].up = false;
            assert_eq!(on(&s, os), Verdict::Gone);
        }
    }

    /// Its name and number stay, and nothing but this look says that it is off.
    #[test]
    fn one_switched_off_is_gone_and_back_is_a_new_appearance() {
        for os in ALL_OS {
            let who = vpn(os).who();
            let not_up: fn(&mut IfaceNow) = |i| i.up = false;
            let no_address: fn(&mut IfaceNow) = |i| i.v4.clear();
            let both: fn(&mut IfaceNow) = |i| (i.up, i.v4) = (false, vec![]);
            for off in [not_up, no_address, both] {
                // the other signs still good, all to the normal connection, or none
                for (routes, tied) in [
                    (v4(VPN, VPN), v4(VPN, VPN)),
                    (v4(HOME, HOME), left(V4, [None, None])),
                    (left(V4, [None, None]), left(V4, [None, None])),
                ] {
                    let mut s = good(os);
                    off(&mut s.ifaces[1]);
                    (s.routes, s.tied) = (routes, tied);
                    assert_eq!(on(&s, os), Verdict::Gone, "{s:?}");
                    assert_eq!(number(&who, &s, os), None);
                }
            }
            assert_eq!(number(&who, &good(os), os), Some(7));
        }
    }

    #[test]
    fn back() {
        for os in ALL_OS {
            let mut s = good(os);
            let who = vpn(os).who();
            assert_eq!(number(&who, &s, os), Some(7));
            s.ifaces[1].up = false;
            assert_eq!((on(&s, os), number(&who, &s, os)), (Verdict::Gone, None));
            s.ifaces[1].up = true;
            s.ifaces[1].index = 9;
            assert_eq!(on(&s, os), through(&vpn(os)));
            assert_eq!(number(&who, &s, os), Some(9));
        }
    }

    /// The rule turned: the tied sockets alone decide, and still need every sign of their own.
    #[test]
    fn aside_need_not_close() {
        for os in ALL_OS {
            let who = vpn(os).who();
            let mut s = good(os);
            s.routes = v4(HOME, HOME);
            assert_eq!(judge_by(true, &who, &s, os), aside("home"));
            assert_eq!(judge_by(false, &who, &s, os), through(&vpn(os)));
            s.tied = v4(VPN, HOME);
            assert_eq!(judge_by(false, &who, &s, os), aside("home"));
            s.tied = vec![];
            assert_eq!(judge_by(false, &who, &s, os), Verdict::Unclear);
        }
    }

    #[test]
    fn renamed() {
        for (os, name) in [(Os::Windows, "Work"), (Os::Linux, "tun9")] {
            let mut s = good(os);
            s.ifaces[1].name = name.into();
            let want = match os {
                Os::Windows => through(&s.ifaces[1]), // under its new name
                _ => Verdict::Gone,
            };
            assert_eq!(on(&s, os), want);
        }
    }

    #[test]
    fn made_anew_with_the_same_name() {
        for os in ALL_OS {
            let mut s = good(os);
            let i = &mut s.ifaces[1];
            i.index = 9;
            i.id = i.id.as_ref().map(|_| "{id-2}".into());
            assert_eq!(on(&s, os), through(&s.ifaces[1]));
        }
        // the name alone is not enough, nor a description that nobody gave
        for descr in [Some("Another".to_string()), None] {
            let mut s = good(Os::Windows);
            s.ifaces[1].id = Some("{id-2}".into());
            s.ifaces[1].descr = descr;
            assert_eq!(on(&s, Os::Windows), Verdict::Gone);
            let mut chosen = vpn(Os::Windows).who();
            chosen.descr = None;
            assert_eq!(judge(&chosen, &s, Os::Windows), Verdict::Gone);
        }
    }

    /// The id is there, so nothing else is it, whatever it is called.
    #[test]
    fn windows_the_id_comes_before_the_name() {
        let os = Os::Windows;
        let mut s = good(os);
        s.ifaces[1].id = Some("{id-2}".into());
        let mut own = vpn(os);
        (own.name, own.up, own.index, own.v4) = ("Old".into(), false, 8, vec![]);
        s.ifaces.push(own);
        assert_eq!(on(&s, os), Verdict::Gone);
    }

    #[test]
    fn another_address() {
        for os in ALL_OS {
            let mut s = good(os);
            s.ifaces[1].v4 = vec![VPN2];
            // the sockets are still tied to the old one
            assert!(matches!(on(&s, os), Verdict::Aside { by: None }));
            s.routes = v4(VPN2, VPN2);
            assert!(!matches!(on(&s, os), Verdict::Through(_)));
            s.tied = v4(VPN2, VPN2);
            assert_eq!(on(&s, os), through(&s.ifaces[1]));
        }
    }

    #[test]
    fn two_vpns_the_other_takes_the_route() {
        for os in ALL_OS {
            let mut s = good(os);
            s.ifaces.push(iface("other", 8, Kind::Tunnel, &[VPN2]));
            s.routes = v4(VPN2, VPN2);
            assert_eq!(on(&s, os), aside("other"));
        }
    }

    /// VPN services give every customer the same address, so two of them can have it at once.
    #[test]
    fn an_address_two_adapters_share_is_said_without_a_number() {
        for os in ALL_OS {
            let mut s = good(os);
            s.ifaces.push(iface("other", 8, Kind::Tunnel, &[VPN]));
            assert_eq!(on(&s, os), Verdict::Twice);
            assert_eq!(offer(&s), []);
            let told = |s: &mut Sample, n| {
                for p in s.routes.iter_mut().chain(&mut s.tied) {
                    p.got = Got::Left {
                        local: VPN.into(),
                        index: n,
                    };
                }
            };
            told(&mut s, 7);
            assert_eq!(on(&s, os), through(&s.ifaces[1]));
            told(&mut s, 8);
            assert_eq!(on(&s, os), aside("other"));
            // the other is off: its address leads nowhere
            told(&mut s, 0);
            s.ifaces[2].up = false;
            assert_eq!(on(&s, os), through(&s.ifaces[1]));
        }
    }

    #[test]
    fn up_but_no_route() {
        for os in ALL_OS {
            let mut s = good(os);
            s.routes = v4(HOME, HOME);
            s.tied = left(V4, [None, None]);
            assert_eq!(on(&s, os), aside("home"));
        }
    }

    #[test]
    fn half_the_address_space() {
        for os in ALL_OS {
            let mut s = good(os);
            s.routes = v4(HOME, VPN);
            assert_eq!(on(&s, os), aside("home"));
            s.routes = v4(VPN, HOME);
            assert_eq!(on(&s, os), aside("home"));
            assert_eq!(offer(&s), []);
            assert_eq!(likely(&s), None);
        }
    }

    #[test]
    fn tied_probe_has_a_foreign_address() {
        for os in ALL_OS {
            let mut s = good(os);
            s.tied = v4(VPN, HOME);
            assert_eq!(on(&s, os), aside("home"));
            s.tied = v4(VPN, VPN2);
            assert_eq!(on(&s, os), Verdict::Aside { by: None });
        }
    }

    #[test]
    fn ipv6_probes_decide_nothing() {
        for os in ALL_OS {
            for by in [[Some(HOME6.into()); 2], [None; 2]] {
                let mut s = good(os);
                s.ifaces[0].v6 = vec![HOME6];
                s.routes.extend(left(V6, by));
                s.tied.extend(left(V6, by));
                assert_eq!(on(&s, os), through(&vpn(os)));
            }
        }
    }

    #[test]
    fn an_adapter_without_ipv4_is_never_through() {
        for os in ALL_OS {
            let mut s = good(os);
            s.ifaces[1].v4 = vec![];
            s.ifaces[1].v6 = vec![VPN6];
            for local in [IpAddr::from(VPN6), VPN.into(), HOME.into()] {
                (s.routes, s.tied) = (left(V4, [Some(local); 2]), left(V4, [Some(local); 2]));
                assert!(!matches!(on(&s, os), Verdict::Through(_)));
                assert_eq!(to_tie(&vpn(os).who(), &s, os), None);
            }
        }
    }

    #[test]
    fn linux_same_name_another_kind_is_gone() {
        let mut s = good(Os::Linux);
        s.ifaces[1].kind = Kind::Wired;
        assert_eq!(on(&s, Os::Linux), Verdict::Gone);
    }

    #[test]
    fn linux_same_name_same_kind_is_the_same() {
        let mut s = good(Os::Linux);
        s.ifaces[1].index = 31;
        s.ifaces[1].descr = Some("another VPN's".into());
        assert_eq!(on(&s, Os::Linux), through(&s.ifaces[1]));
    }

    /// The chosen tunnel came back as `utun6`.
    fn moved() -> Sample {
        let mut s = good(Os::Mac);
        s.ifaces[1].name = "utun6".into();
        s
    }

    #[test]
    fn mac_follows_the_one_tunnel() {
        let mut s = moved();
        // the system's own tunnels have no IPv4 address, and one may have got the old number
        s.ifaces.push(iface("utun0", 5, Kind::Tunnel, &[]));
        s.ifaces.push(iface("utun4", 6, Kind::Tunnel, &[]));
        assert_eq!(on(&s, Os::Mac), through(&s.ifaces[1]));
        for os in [Os::Windows, Os::Linux] {
            assert_eq!(on(&s, os), Verdict::Gone, "only there");
        }
        // not all goes through it
        s.routes = v4(HOME, VPN);
        assert_eq!(on(&s, Os::Mac), Verdict::Gone);
    }

    #[test]
    fn mac_two_tunnels_is_gone() {
        let mut s = moved();
        s.ifaces.push(iface("utun7", 8, Kind::Tunnel, &[VPN2]));
        assert_eq!(on(&s, Os::Mac), Verdict::Gone);
    }

    #[test]
    fn mac_follows_no_other_kind_and_from_no_other_kind() {
        let mut s = moved();
        s.ifaces[1].kind = Kind::Mesh;
        assert_eq!(on(&s, Os::Mac), Verdict::Gone);
        // the cable was chosen and is out; the tunnel is not it
        let cable = iface("en7", 9, Kind::Wired, &[VPN2]).who();
        assert_eq!(judge(&cable, &moved(), Os::Mac), Verdict::Gone);
        // the chosen one is there, only off
        let mut s = moved();
        let mut off = vpn(Os::Mac);
        (off.up, off.v4) = (false, vec![VPN2]);
        s.ifaces.push(off);
        assert_eq!(on(&s, Os::Mac), Verdict::Gone);
    }

    #[test]
    fn mac_follows_a_vpn_that_reads_as_a_mesh() {
        let mesh = AdapterId {
            kind: Kind::Mesh,
            ..vpn(Os::Mac).who()
        };
        let mut s = moved();
        assert_eq!(
            judge(&mesh, &s, Os::Mac),
            Verdict::Gone,
            "a tunnel is not it"
        );
        s.ifaces[1].kind = Kind::Mesh;
        assert_eq!(judge(&mesh, &s, Os::Mac), through(&s.ifaces[1]));
        // a tunnel beside it is another kind; a second mesh is not
        s.ifaces.push(iface("utun7", 8, Kind::Tunnel, &[VPN2]));
        assert_eq!(judge(&mesh, &s, Os::Mac), through(&s.ifaces[1]));
        s.ifaces[2].kind = Kind::Mesh;
        assert_eq!(judge(&mesh, &s, Os::Mac), Verdict::Gone);
    }

    #[test]
    fn mac_the_old_number_at_another_kind_is_not_it() {
        let mut s = moved();
        s.ifaces.push(iface("utun4", 8, Kind::Mesh, &[VPN2]));
        assert_eq!(on(&s, Os::Mac), through(&s.ifaces[1]));
        // also when all goes through that one
        (s.routes, s.tied) = (v4(VPN2, VPN2), v4(VPN2, VPN2));
        assert_eq!(on(&s, Os::Mac), Verdict::Gone);
    }

    #[test]
    fn windows_knows_an_adapter_made_anew_with_a_number() {
        let anew = |was: &str, now: &str| {
            let mut s = good(Os::Windows);
            s.ifaces[1].id = Some("{id-2}".into());
            s.ifaces[1].descr = Some(now.into());
            let chosen = AdapterId {
                descr: Some(was.into()),
                ..vpn(Os::Windows).who()
            };
            judge(&chosen, &s, Os::Windows) == through(&s.ifaces[1])
        };
        assert!(anew("Some Tunnel", "Some Tunnel #2") && anew("Some Tunnel #2", "Some Tunnel"));
        assert!(anew("Some Tunnel #2", "Some Tunnel #13"));
        for other in [
            "Other Tunnel #2",
            "Some Tunnel #",
            "Some Tunnel #2a",
            "Some Tunnel 2",
        ] {
            assert!(!anew("Some Tunnel", other), "{other}");
        }
    }

    // ---- one look after another ----

    const SETTLE: u64 = super::super::rules::SETTLE.as_millis() as u64;
    const NEAR: u64 = FRESH.as_millis() as u64;

    /// One look of the VPN, up, at this time. -> how old it is `later`, how long it was good, `seen`.
    fn looked(l: &mut Looks, number: Option<u32>, at: u64, later: u64) -> (u64, u64, u64) {
        let i = vpn(Os::Linux);
        l.add(&i.who(), through(&i), number, Moment::at(at));
        let n = l.newest(Some(Moment::at(at + later))).unwrap();
        assert!(*n.chosen == i.who());
        let seen = match n.verdict {
            Verdict::Through(a) => a.seen,
            _ => 0,
        };
        (n.age_ms, n.good_ms, seen)
    }

    #[test]
    fn one_look_never_settles() {
        let mut l = Looks::default();
        assert!(l.newest(Some(Moment::at(1))).is_none());
        assert_eq!(looked(&mut l, Some(7), 1000, SETTLE), (SETTLE, 0, 1));
        // more of them count from the first to the newest
        for t in 1..=4 {
            assert_eq!(
                looked(&mut l, Some(7), 1000 + t * 1000, 9),
                (9, t * 1000, 1)
            );
        }
        assert_eq!(l.newest(None).unwrap().age_ms, u64::MAX);
        assert_eq!(l.newest(Some(Moment::at(0))).unwrap().age_ms, u64::MAX);
    }

    #[test]
    fn a_sleep_starts_it_again() {
        let mut l = Looks::default();
        looked(&mut l, Some(7), 0, 0);
        assert_eq!(looked(&mut l, Some(7), NEAR, 0), (0, NEAR, 1));
        // the same number, and still another appearance: what was open closes and is tied anew
        assert_eq!(looked(&mut l, Some(7), 2 * NEAR + 1, 0), (0, 0, 2));
        assert_eq!(looked(&mut l, Some(7), 2 * NEAR + 2, 0), (0, 1, 2));
        // and so does a clock that went back
        assert_eq!(looked(&mut l, Some(7), 5, 0), (0, 0, 3));
    }

    #[test]
    fn whatever_differs_starts_it_again() {
        let i = vpn(Os::Linux);
        let moved = |v4| {
            Verdict::Through(Adapter {
                v4,
                ..adapter(&i, VPN)
            })
        };
        for v in [Verdict::Gone, Verdict::Unclear, aside("home"), moved(VPN2)] {
            let mut l = Looks::default();
            looked(&mut l, Some(7), 0, 0);
            l.add(&i.who(), v, Some(7), Moment::at(1));
            assert_eq!(l.newest(None).unwrap().good_ms, 0);
            assert_eq!(looked(&mut l, Some(7), 2, 0), (0, 0, 1), "and back");
        }
        let mut l = Looks::default();
        looked(&mut l, Some(7), 0, 0);
        let other = wifi().who();
        l.add(&other, through(&i), Some(7), Moment::at(1));
        let n = l.newest(None).unwrap();
        assert!(*n.chosen == other && n.good_ms == 0, "another was chosen");
        assert!(matches!(n.verdict, Verdict::Through(a) if a.seen == 2));
    }

    #[test]
    fn a_new_appearance_is_counted_once() {
        let mut l = Looks::default();
        assert_eq!(looked(&mut l, Some(7), 0, 0).2, 1);
        assert_eq!(looked(&mut l, Some(7), 1, 0).2, 1);
        assert_eq!(looked(&mut l, Some(8), 2, 0), (0, 0, 2), "another number");
        l.add(&vpn(Os::Linux).who(), Verdict::Gone, None, Moment::at(3));
        assert_eq!(looked(&mut l, Some(8), 4, 0), (0, 0, 3), "it was gone");
        l.went();
        assert_eq!(
            looked(&mut l, Some(8), 5, 0),
            (0, 0, 4),
            "between two looks"
        );
        // through something that is not there
        assert_eq!(looked(&mut l, None, 6, 0).2, 0);
        assert!(*l.newest(None).unwrap().verdict == Verdict::Unclear);
    }

    #[test]
    fn what_to_tie_to() {
        for os in ALL_OS {
            let who = vpn(os).who();
            let mut s = sample(vec![wifi(), vpn(os)], v4(VPN, VPN), vec![]);
            assert_eq!(to_tie(&who, &s, os), Some(adapter(&vpn(os), VPN)));
            s.ifaces[1].v4 = vec![VPN2, VPN];
            assert_eq!(to_tie(&who, &s, os).unwrap().v4, VPN, "the one in use");
            s.routes = v4(HOME, HOME);
            assert_eq!(to_tie(&who, &s, os).unwrap().v4, VPN2);
            s.ifaces[1].up = false;
            assert_eq!(to_tie(&who, &s, os), None);
        }
    }

    #[test]
    fn likely_never_says_no() {
        // there is no such answer: only a reason, or nothing
        assert_eq!(likely(&sample(vec![], vec![], vec![])), None);
        let s = sample(vec![wifi()], v4(HOME, HOME), vec![]);
        assert_eq!(likely(&s), None);
        for os in ALL_OS {
            let why = Reason {
                name: vpn(os).name,
                kind: Kind::Tunnel,
            };
            assert_eq!(likely(&good(os)), Some(why));
        }
    }

    /// The internet dialled by this computer, or a phone card: nobody can tell it from a VPN.
    #[test]
    fn what_may_be_no_vpn_is_offered_as_such_and_never_likely() {
        for os in ALL_OS {
            let mut s = good(os);
            s.ifaces[1].kind = Kind::Other;
            assert_eq!(likely(&s), None);
            let o = offer(&s);
            assert_eq!((o.len(), o[0].who.kind, o[0].no), (1, Kind::Other, None));
        }
    }

    #[test]
    fn a_hash_is_one_choices_and_has_no_name() {
        let a = vpn(Os::Linux).who();
        let b = AdapterId {
            name: "tun1".into(),
            ..a.clone()
        };
        assert_eq!(a.hash(), a.clone().hash());
        assert_ne!(a.hash(), b.hash());
        assert!(a.hash().len() == 64 && !a.hash().contains("tun"));
    }

    #[test]
    fn mesh_alone_is_not_likely() {
        let mesh = iface("tailscale0", 5, Kind::Mesh, &[VPN]);
        let mut s = sample(vec![wifi(), mesh], v4(HOME, HOME), vec![]);
        assert_eq!(likely(&s), None);
        // with a way out through one of the owner's other computers it takes everything
        s.routes = v4(VPN, VPN);
        assert_eq!(likely(&s).map(|r| r.kind), Some(Kind::Mesh));
        assert_eq!(offer(&s).len(), 1);
    }

    #[test]
    fn offer_only_what_carries_the_probes() {
        for os in ALL_OS {
            let mut s = good(os);
            s.ifaces.push(iface("other", 8, Kind::Tunnel, &[VPN2]));
            let all = offer(&s);
            assert_eq!(all.len(), 1);
            assert_eq!(all[0].who, vpn(os).who());
            s.ifaces[1].up = false;
            assert_eq!(offer(&s), []);
        }
        assert_eq!(offer(&sample(vec![], vec![], vec![])), []);
    }

    #[test]
    fn offer_includes_the_normal_connection() {
        let s = sample(vec![wifi()], v4(HOME, HOME), vec![]);
        let who = wifi().who();
        assert_eq!(offer(&s), [Offer { who, no: None }]);
    }

    #[test]
    fn offer_carries_the_kind() {
        for (_, w) in Kind::ALL {
            let kind = Kind::of_word(w).unwrap();
            let s = sample(vec![iface("any", 2, kind, &[HOME])], v4(HOME, HOME), vec![]);
            assert_eq!(offer(&s)[0].who.kind, kind);
        }
    }

    #[test]
    fn an_ipv6_only_vpn_is_offered_unusable_with_the_reason() {
        let mut six = iface("tun6", 8, Kind::Tunnel, &[]);
        six.v6 = vec![VPN6];
        let mut s = sample(vec![wifi(), six.clone()], v4(HOME, HOME), vec![]);
        s.routes.extend(left(V6, [Some(VPN6.into()); 2]));
        let want = [
            Offer {
                who: wifi().who(),
                no: None,
            },
            Offer {
                who: six.who(),
                no: Some(NoUse::Ipv6Only),
            },
        ];
        assert_eq!(offer(&s), want);
        // half of IPv4 as well: that is no IPv6-only one, and none to hold to
        s.ifaces[1].v4 = vec![VPN];
        s.routes[0].got = Got::Left {
            local: VPN.into(),
            index: 0,
        };
        assert_eq!(offer(&s), []);
    }

    /// VPN and DNS programs give these routes of their own.
    #[test]
    fn probes_are_no_public_resolvers() {
        let v4 = [
            "1.1.1.1",
            "1.0.0.1",
            "8.8.8.8",
            "8.8.4.4",
            "9.9.9.9",
            "149.112.112.112",
            "208.67.222.222",
            "208.67.220.220",
            "94.140.14.14",
            "94.140.15.15",
            "4.2.2.1",
            "4.2.2.2",
            "76.76.2.0",
            "76.76.10.0",
            "185.228.168.9",
            "64.6.64.6",
            "77.88.8.8",
            "114.114.114.114",
            "223.5.5.5",
            "194.242.2.2",
        ];
        for a in v4 {
            let net = |a: Ipv4Addr| [a.octets()[0], a.octets()[1], a.octets()[2]];
            let a: Ipv4Addr = a.parse().unwrap();
            assert!(PROBES_V4.iter().all(|p| net(*p) != net(a)), "{a}");
        }
        for a in [
            "2606:4700:4700::1111",
            "2001:4860:4860::8888",
            "2620:fe::fe",
            "2a10:50c0::ad1:ff",
        ] {
            let a: Ipv6Addr = a.parse().unwrap();
            assert!(PROBES_V6
                .iter()
                .all(|p| p.segments()[..2] != a.segments()[..2]));
        }
    }

    #[test]
    fn one_probe_per_half() {
        let mut halves = PROBES_V4.map(|p| p.octets()[0] >> 7);
        halves.sort();
        assert_eq!(halves, [0, 1]);
    }

    #[test]
    fn a_kind_is_read_back_from_its_word() {
        for (k, w) in Kind::ALL {
            assert_eq!(k.word(), w);
            assert_eq!(Kind::of_word(w), Some(k));
        }
        for bad in ["", "Tunnel", "vpn"] {
            assert_eq!(Kind::of_word(bad), None);
        }
    }
}
