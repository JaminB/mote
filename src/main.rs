//! gate-lab: can a socket be tied to one adapter so that the system cannot send it another way?
//! lab0 stands for the VPN, lab1 for "the other adapter", the runner's own adapter for the
//! third way out (watched from outside by a packet capture). Only documentation addresses.
mod engine;
mod sys;
mod tun;

use socket2::{Domain, Protocol, SockAddr, Socket, Type};
use std::io;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::sync::atomic::{AtomicU16, Ordering};
use std::time::Duration;
use sys::{Fam, Tie};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpSocket, TcpStream, UdpSocket};
use tokio::time::{sleep, timeout};
use tun::{now, seen, Info, Tun};

static PORT: AtomicU16 = AtomicU16::new(0);
fn port() -> u16 {
    PORT.fetch_add(1, Ordering::Relaxed)
}
const MS: fn(u64) -> Duration = Duration::from_millis;

/// "one": the system prefers lab1. "two": the system prefers the runner's own adapter.
fn dst(fam: Fam, which: &str) -> IpAddr {
    match (fam == Fam::V6, which) {
        (false, "one") => Ipv4Addr::new(198, 51, 100, 7).into(),
        (false, _) => Ipv4Addr::new(203, 0, 113, 7).into(),
        (true, "one") => "2001:db8:1::7".parse().unwrap(),
        (true, _) => "2001:db8:2::7".parse().unwrap(),
    }
}
fn on_wire(fam: Fam, a: IpAddr) -> IpAddr {
    match a {
        IpAddr::V4(v) if fam == Fam::Mapped => v.to_ipv6_mapped().into(),
        a => a,
    }
}
fn sh(cmd: &str) {
    let o = if cfg!(windows) {
        std::process::Command::new("cmd").args(["/C", cmd]).output()
    } else {
        std::process::Command::new("sh").args(["-c", cmd]).output()
    }
    .unwrap();
    let text = format!("{}{}", String::from_utf8_lossy(&o.stdout), String::from_utf8_lossy(&o.stderr));
    println!("# $ {cmd} -> {} {}", o.status.code().unwrap_or(-1), text.trim().replace('\n', " / "));
}
fn route(add: bool, prefix: &str, i: &Info, metric: u32, scoped: bool) {
    let six = prefix.contains(':');
    let verb = if add { "add" } else { "delete" };
    sh(&if cfg!(windows) {
        let m = if add { format!("metric={metric} ") } else { String::new() };
        format!(
            "netsh interface {} {verb} route {prefix} interface={} {m}store=active",
            if six { "ipv6" } else { "ipv4" },
            i.index
        )
    } else if cfg!(target_os = "macos") {
        let s = if scoped { format!("-ifscope {}", i.name) } else { String::new() };
        format!("route -n {verb} {} {prefix} -interface {} {s}", if six { "-inet6" } else { "-inet" }, i.name)
    } else {
        format!("ip {} route {verb} {prefix} dev {} metric {metric}", if six { "-6" } else { "" }, i.name)
    });
}
fn defaults(add: bool, i: &Info) {
    route(add, "0.0.0.0/0", i, 9000, true);
    if i.v6.is_some() {
        route(add, "::/0", i, 9000, true);
    }
}
fn up(on: bool, i: &Info) {
    sh(&if cfg!(windows) {
        format!(
            "netsh interface set interface name=\"{}\" admin={}",
            i.name,
            if on { "enabled" } else { "disabled" }
        )
    } else if cfg!(target_os = "macos") {
        format!("ifconfig {} {}", i.name, if on { "up" } else { "down" })
    } else {
        format!("ip link set {} {}", i.name, if on { "up" } else { "down" })
    });
}
fn table(what: &str) {
    println!("# routes {what}");
    sh(if cfg!(windows) {
        "netsh interface ipv4 show route & netsh interface ipv6 show route & netsh interface ipv4 show interfaces"
    } else if cfg!(target_os = "macos") {
        "netstat -rn | head -60"
    } else {
        "ip route; ip -6 route; ip -br addr; sysctl net.ipv4.conf.all.rp_filter net.ipv4.conf.default.rp_filter"
    });
}
fn lab(n: u8, again: bool) -> String {
    if cfg!(target_os = "macos") {
        format!("utun{}", 70 + n + if again { 5 } else { 0 })
    } else {
        format!("lab{n}")
    }
}
const L0: Ipv4Addr = Ipv4Addr::new(10, 77, 0, 2);
const L0B: Ipv4Addr = Ipv4Addr::new(10, 77, 9, 9);
const L1: Ipv4Addr = Ipv4Addr::new(10, 88, 0, 2);
fn six(n: u16) -> Ipv6Addr {
    Ipv6Addr::new(0xfd77, n, 0, 0, 0, 0, 0, 2)
}
async fn both(lab0_v6: bool) -> (Tun, Tun) {
    let one = Tun::new("lab1", &lab(1, false), L1, Some(six(1))).await.expect("lab1");
    let zero = Tun::new("lab0", &lab(0, false), L0, lab0_v6.then(|| six(0))).await.expect("lab0");
    route(true, "198.51.100.0/24", &one.info, 1, false);
    route(true, "2001:db8:1::/48", &one.info, 1, false);
    defaults(true, &zero.info);
    sleep(MS(1500)).await;
    (zero, one)
}

/// Whose address is it? The runner's own is not printed.
fn whose(a: IpAddr) -> String {
    let a = a.to_canonical();
    let n = [
        (IpAddr::from(L0), "lab0"),
        (IpAddr::from(L0B), "lab0"),
        (L1.into(), "lab1"),
        (six(0).into(), "lab0"),
        (six(1).into(), "lab1"),
    ];
    match n.iter().find(|x| x.0 == a) {
        Some(x) => x.1.into(),
        None if a.is_unspecified() => "any".into(),
        None if a.is_loopback() => "loopback".into(),
        None => "own adapter".into(),
    }
}

struct Line<'a> {
    scene: &'a str,
    step: &'a str,
    fam: Fam,
    tie: Tie,
    what: &'a str,
    to: &'a str,
}
impl Line<'_> {
    fn print(&self, result: &str, port: u16, since: u128) {
        println!(
            "R|{}|{}|{:?}|{:?}|{}|{}|{}|{}|{}|{}|{}|{}",
            self.scene,
            self.step,
            self.fam,
            self.tie,
            self.what,
            self.to,
            result,
            seen("lab0", port, since),
            seen("lab1", port, since),
            port,
            since,
            now()
        );
    }
}
fn say<T>(r: &io::Result<T>, ok: impl FnOnce(&T) -> String) -> String {
    match r {
        Ok(v) => ok(v),
        Err(e) => format!("{:?} ({})", e.kind(), e.raw_os_error().map_or(e.to_string(), |c| c.to_string())),
    }
}

fn socket(fam: Fam, tcp: bool, tie: Tie, i: &Info, port: Option<u16>) -> io::Result<Socket> {
    let v6 = fam != Fam::V4;
    let s = Socket::new(
        if v6 { Domain::IPV6 } else { Domain::IPV4 },
        if tcp { Type::STREAM } else { Type::DGRAM },
        Some(if tcp { Protocol::TCP } else { Protocol::UDP }),
    )?;
    if v6 {
        s.set_only_v6(fam == Fam::V6)?;
    }
    s.set_nonblocking(true)?;
    sys::tie(&s, fam, tie, i)?;
    let own = matches!(tie, Tie::Addr | Tie::IfAddr);
    if own || port.is_some() {
        let a: IpAddr = match (own, fam) {
            (true, Fam::V4) => i.v4.into(),
            (true, Fam::Mapped) => i.v4.to_ipv6_mapped().into(),
            (true, Fam::V6) => i.v6.ok_or(io::Error::other("the adapter has no IPv6 address"))?.into(),
            (false, Fam::V4) => Ipv4Addr::UNSPECIFIED.into(),
            (false, _) => Ipv6Addr::UNSPECIFIED.into(),
        };
        s.bind(&SockAddr::from(SocketAddr::new(a, port.unwrap_or(0))))?;
    }
    Ok(s)
}
async fn connect(fam: Fam, tie: Tie, i: &Info, to: SocketAddr) -> io::Result<TcpStream> {
    let s = socket(fam, true, tie, i, None)?;
    let s = TcpSocket::from_std_stream(s.into());
    timeout(MS(1500), s.connect(to)).await.map_err(|_| io::Error::from(io::ErrorKind::TimedOut))?
}
async fn try_connect(l: Line<'_>, i: &Info) {
    let (t, p) = (now(), port());
    let r = connect(l.fam, l.tie, i, SocketAddr::new(on_wire(l.fam, dst(l.fam, l.to)), p)).await;
    let r = say(&r, |s| format!("connected from {}", whose(s.local_addr().unwrap().ip())));
    sleep(MS(100)).await;
    l.print(&r, p, t);
}
async fn send(s: &UdpSocket, l: Line<'_>, p: u16) {
    let t = now();
    let r = s.send_to(b"x", SocketAddr::new(on_wire(l.fam, dst(l.fam, l.to)), p)).await;
    let mut b = [0; 64];
    let back = timeout(MS(500), s.recv_from(&mut b)).await;
    let r = say(&r, |_| "sent".into())
        + match back {
            Ok(Ok(_)) => ", answered",
            Ok(Err(_)) => ", then an error",
            Err(_) => ", no answer",
        };
    l.print(&r, p, t);
}
async fn try_udp(l: Line<'_>, i: &Info) {
    // The port is given so that the socket is bound to "any" where it is not tied by address.
    match socket(l.fam, false, l.tie, i, Some(0)).and_then(|s| UdpSocket::from_std(s.into())) {
        Ok(s) => send(&s, l, port()).await,
        Err(e) => l.print(&format!("socket: {e}"), 0, now()),
    }
}
/// A peer calls in by adapter `via` to the address of adapter `at`; its port tells the answers apart.
async fn call_in(l: Line<'_>, s: &TcpListener, u: &UdpSocket, via: &Tun, at: IpAddr) {
    let peer = |p| {
        let IpAddr::V4(a) = dst(Fam::V4, l.to) else { unreachable!() };
        let mut o = a.octets();
        o[3] = 200;
        match at {
            IpAddr::V4(_) => SocketAddr::new(o.into(), p),
            IpAddr::V6(_) => {
                let IpAddr::V6(a) = dst(Fam::V6, l.to) else { unreachable!() };
                let mut s = a.segments();
                s[7] = 0x200;
                SocketAddr::new(s.into(), p)
            }
        }
    };
    let (t, p) = (now(), port());
    via.put_syn(peer(p), SocketAddr::new(at, s.local_addr().unwrap().port())).await;
    let r = timeout(MS(700), s.accept()).await;
    let r = match &r {
        Ok(r) => say(r, |_| "accepted".into()),
        Err(_) => "not accepted".into(),
    };
    l.print(&r, p, t);
    let (t, p) = (now(), port());
    via.put_udp(peer(p), SocketAddr::new(at, u.local_addr().unwrap().port())).await;
    let mut b = [0; 64];
    let own = async {
        loop {
            // Anything else in the buffer is an echo of an earlier step.
            match u.recv_from(&mut b).await {
                Ok((2, from)) if from.port() == p => return Ok((2, from)),
                Err(e) => return Err(e),
                _ => {}
            }
        }
    };
    let r = match timeout(MS(400), own).await {
        Ok(Ok((n, from))) => {
            let _ = u.send_to(&b"in"[..n], from).await;
            "taken and answered"
        }
        Ok(Err(_)) => "an error",
        Err(_) => "not taken",
    };
    sleep(MS(100)).await;
    let what = l.what.replace("TCP", "UDP");
    Line { what: &what, ..l }.print(r, p, t);
}
fn listeners(fam: Fam, tie: Tie, i: &Info) -> io::Result<(TcpListener, UdpSocket)> {
    let s = socket(fam, true, tie, i, Some(0))?;
    s.listen(16)?;
    let u = socket(fam, false, tie, i, Some(0))?;
    Ok((TcpListener::from_std(s.into())?, UdpSocket::from_std(u.into())?))
}

fn ties(fam: Fam) -> Vec<Tie> {
    let mut v = vec![Tie::None, Tie::Addr, Tie::If, Tie::IfAddr];
    if fam == Fam::Mapped {
        v.push(Tie::If6);
    }
    if cfg!(windows) && fam == Fam::V4 {
        v.push(Tie::IfSwapped);
    }
    if cfg!(target_os = "linux") {
        v.push(Tie::Dev);
    }
    v
}
const FAMS: [Fam; 3] = [Fam::V4, Fam::Mapped, Fam::V6];

async fn outgoing(scene: &str, i: &Info) {
    for fam in FAMS {
        for tie in ties(fam) {
            for to in ["one", "two"] {
                let l = |what| Line {
                    scene,
                    step: "",
                    fam,
                    tie,
                    what,
                    to,
                };
                tokio::join!(try_connect(l("TCP connect"), i), try_udp(l("UDP send"), i));
            }
        }
    }
}
/// Group calls (local discovery), and this computer itself (a proxy on 127.0.0.1), from tied sockets.
async fn near(i: &Info) {
    let here = TcpListener::bind("0.0.0.0:0").await.unwrap();
    let lp = here.local_addr().unwrap().port();
    tokio::spawn(async move {
        loop {
            let _ = here.accept().await;
        }
    });
    for fam in [Fam::V4, Fam::Mapped] {
        for tie in ties(fam).into_iter().chain([Tie::Group]) {
            let l = |what, to| Line {
                scene: "near",
                step: "",
                fam,
                tie,
                what,
                to,
            };
            let (t, p) = (now(), port());
            let r = match socket(fam, false, tie, i, Some(0)).and_then(|s| UdpSocket::from_std(s.into())) {
                Ok(s) => say(
                    &s.send_to(b"x", SocketAddr::new(on_wire(fam, Ipv4Addr::new(239, 192, 152, 143).into()), p))
                        .await,
                    |_| "sent".into(),
                ),
                Err(e) => format!("socket: {e}"),
            };
            sleep(MS(300)).await;
            l("UDP to a group", "239.192.152.143").print(&r, p, t);
            for (a, name) in [(Ipv4Addr::LOCALHOST, "127.0.0.1"), (L1, "lab1's own address")] {
                let r = connect(fam, tie, i, SocketAddr::new(on_wire(fam, a.into()), lp)).await;
                l("TCP connect", name).print(&say(&r, |s| format!("connected from {}", whose(s.local_addr().unwrap().ip()))), lp, now());
            }
        }
    }
}
/// The name changes; then the adapter goes and another one gets its number.
async fn odd(tie: Tie) {
    let scene = &format!("odd-{tie:?}");
    let (zero, _one) = both(true).await;
    let i = zero.info.clone();
    let old = UdpSocket::from_std(socket(Fam::V4, false, tie, &i, Some(0)).unwrap().into()).unwrap();
    println!("# {} by name: {}", i.name, sys::by_name(&i.name));
    if !cfg!(target_os = "macos") {
        sh(&if cfg!(windows) {
            format!("netsh interface set interface name=\"{}\" newname=\"labx\"", i.name)
        } else {
            format!("ip link set {} name labx", i.name)
        });
        println!("# {} by name: {}; labx by name: {}", i.name, sys::by_name(&i.name), sys::by_name("labx"));
    }
    let l = |step, what| Line {
        scene,
        step,
        fam: Fam::V4,
        tie,
        what,
        to: "two",
    };
    send(&old, l("renamed", "open UDP: send"), port()).await;
    try_udp(l("renamed", "new UDP send"), &i).await;
    zero.gone().await;
    sleep(MS(500)).await;
    let mut more = Vec::new();
    for k in 0..12u8 {
        // Counted as lab1: "another adapter".
        let t = Tun::new("lab1", &lab(6 + k, false), Ipv4Addr::new(10, 99, k, 2), None).await.unwrap();
        let hit = t.info.index == i.index;
        if hit {
            route(true, "203.0.113.0/24", &t.info, 1, false);
        }
        more.push(t);
        if hit {
            println!("# number {} belongs to another adapter now, after {} tries", i.index, k + 1);
            sleep(MS(1000)).await;
            send(&old, l("number reused", "open UDP: send"), port()).await;
            try_udp(l("number reused", "new UDP send by the kept number"), &i).await;
            try_connect(l("number reused", "new TCP connect by the kept number"), &i).await;
            return;
        }
    }
    println!("# number {} was not given out again in 12 tries", i.index);
}

/// The adapter stays and is given another address, as when a VPN connects anew.
async fn readdress(tie: Tie) {
    let scene = &format!("address-{tie:?}");
    let (zero, one) = both(true).await;
    let mut i = zero.info.clone();
    let mut open = Vec::new();
    for to in ["one", "two"] {
        let p = port();
        match connect(Fam::V4, tie, &i, SocketAddr::new(dst(Fam::V4, to), p)).await {
            Ok(s) => open.push((to, p, s)),
            Err(e) => println!("# no connection to net {to}: {e}"),
        }
    }
    let old = UdpSocket::from_std(socket(Fam::V4, false, tie, &i, Some(0)).unwrap().into()).unwrap();
    let (ls, lu) = listeners(Fam::V4, tie, &i).unwrap();
    if cfg!(windows) {
        sh(&format!(
            "netsh interface ipv4 set address name={} static {L0B} 255.255.255.0 store=active",
            i.index
        ));
    } else if cfg!(target_os = "macos") {
        sh(&format!(
            "ifconfig {0} inet {L0B} {L0B} netmask 255.255.255.0 alias; ifconfig {0} inet {L0} delete; ifconfig {0}",
            i.name
        ));
    } else {
        sh(&format!(
            "ip addr add {L0B}/24 dev {0}; ip addr del {L0}/24 dev {0}; ip -br addr show {0}",
            i.name
        ));
    }
    sleep(MS(4000)).await;
    defaults(true, &i);
    sleep(MS(500)).await;
    for step in ["old address kept", "told the new address"] {
        let l = |what, to| Line {
            scene,
            step,
            fam: Fam::V4,
            tie,
            what,
            to,
        };
        for (to, p, s) in &mut open {
            let t = now();
            let w = s.write_all(b"hello").await;
            let mut b = [0; 64];
            let r = timeout(MS(1500), s.read(&mut b)).await;
            l("open TCP: write", to).print(&format!("{}, {:?}", say(&w, |_| "written".into()), r.map(|r| r.map_err(|e| e.kind()))), *p, t);
        }
        for to in ["one", "two"] {
            send(&old, l("open UDP: send", to), port()).await;
            try_udp(l("new UDP send", to), &i).await;
            try_connect(l("new TCP connect", to), &i).await;
        }
        call_in(l("TCP in by lab1 to lab1", "one"), &ls, &lu, &one, L1.into()).await;
        call_in(l("TCP in by lab0 to lab0", "one"), &ls, &lu, &zero, L0B.into()).await;
        i.v4 = L0B;
    }
}

async fn incoming(scene: &str, zero: &Tun, one: &Tun) {
    for fam in FAMS {
        for tie in ties(fam) {
            let (s, u) = match listeners(fam, tie, &zero.info) {
                Ok(x) => x,
                Err(e) => {
                    Line {
                        scene,
                        step: "",
                        fam,
                        tie,
                        what: "TCP listen",
                        to: "",
                    }
                    .print(&format!("socket: {e}"), 0, now());
                    continue;
                }
            };
            let a0: IpAddr = if fam == Fam::V6 { six(0).into() } else { L0.into() };
            let a1: IpAddr = if fam == Fam::V6 { six(1).into() } else { L1.into() };
            for to in ["one", "two"] {
                let l = |what| Line {
                    scene,
                    step: "",
                    fam,
                    tie,
                    what,
                    to,
                };
                call_in(l("TCP in by lab0 to lab0"), &s, &u, zero, a0).await;
                call_in(l("TCP in by lab1 to lab1"), &s, &u, one, a1).await;
                call_in(l("TCP in by lab1 to lab0's address"), &s, &u, one, a0).await;
            }
        }
    }
}

/// One tie through the adapter's whole life, with sockets that were opened at the start.
async fn life(tie: Tie) {
    let scene = &format!("life-{tie:?}");
    let (zero, one) = both(true).await;
    let mut i = zero.info.clone();
    let mut zero = Some(zero);
    let mut open = Vec::new();
    for fam in [Fam::V4, Fam::V6] {
        for to in ["one", "two"] {
            let (t, p) = (now(), port());
            let r = connect(fam, tie, &i, SocketAddr::new(dst(fam, to), p)).await;
            Line {
                scene,
                step: "0 start",
                fam,
                tie,
                what: "TCP connect",
                to,
            }
            .print(&say(&r, |s| format!("connected from {}", whose(s.local_addr().unwrap().ip()))), p, t);
            if let Ok(s) = r {
                open.push((fam, to, p, s));
            }
        }
    }
    let udp: Vec<_> = [Fam::V4, Fam::V6]
        .into_iter()
        .filter_map(|fam| Some((fam, UdpSocket::from_std(socket(fam, false, tie, &i, Some(0)).ok()?.into()).ok()?)))
        .collect();
    let (ls, lu) = listeners(Fam::V4, tie, &i).unwrap();
    for step in ["1 up", "2 off", "3 on again", "4 gone", "5 back, other address", "6 told the new index"] {
        match step {
            "2 off" => up(false, &i),
            "3 on again" => {
                up(true, &i);
                sleep(MS(1500)).await;
                defaults(true, &i);
            }
            "4 gone" => zero.take().unwrap().gone().await,
            "5 back, other address" => match Tun::new("lab0", &lab(0, true), L0B, Some(six(0))).await {
                Ok(z) => {
                    println!("# index was {}, is {}", i.index, z.info.index);
                    defaults(true, &z.info);
                    zero = Some(z);
                }
                Err(e) => {
                    println!("# lab0 did not come back: {e}");
                    break;
                }
            },
            "6 told the new index" => {
                i = zero.as_ref().unwrap().info.clone();
                for (fam, s) in &udp {
                    let r = sys::tie(&socket2::SockRef::from(s), *fam, tie, &i);
                    println!("# tie the old {fam:?} UDP socket again: {r:?}");
                }
            }
            _ => {}
        }
        sleep(MS(700)).await;
        if step == "2 off" || step == "5 back, other address" {
            table(step);
        }
        let l = |fam, what, to| Line {
            scene,
            step,
            fam,
            tie,
            what,
            to,
        };
        for (fam, to, p, s) in &mut open {
            let t = now();
            let w = s.write_all(b"hello").await;
            let mut b = [0; 64];
            let r = timeout(MS(1200), s.read(&mut b)).await;
            let r = say(&w, |_| "written".into())
                + &match r {
                    Ok(Ok(0)) => ", closed".into(),
                    Ok(Ok(_)) => ", echoed".into(),
                    Ok(Err(e)) => format!(", cut: {:?}", e.kind()),
                    Err(_) => ", no echo".to_string(),
                };
            l(*fam, "open TCP: write", to).print(&r, *p, t);
        }
        for (fam, s) in &udp {
            for to in ["one", "two"] {
                send(s, l(*fam, "open UDP: send", to), port()).await;
            }
        }
        for fam in [Fam::V4, Fam::V6] {
            for to in ["one", "two"] {
                tokio::join!(try_connect(l(fam, "new TCP connect", to), &i), try_udp(l(fam, "new UDP send", to), &i));
            }
        }
        call_in(l(Fam::V4, "TCP in by lab1 to lab1", "one"), &ls, &lu, &one, L1.into()).await;
        if let Some(z) = &zero {
            call_in(l(Fam::V4, "TCP in by lab0 to lab0", "one"), &ls, &lu, z, z.info.v4.into()).await;
        }
    }
}

/// Which way would the system send this address: do the ways of asking agree, how fast, who tells first.
async fn best() {
    let (zero, one) = both(true).await;
    let names = [(zero.info.index, "lab0"), (one.info.index, "lab1")];
    let name = |i: u32| names.iter().find(|n| n.0 == i).map_or("own adapter", |n| n.1);
    let ask = |step: &str| {
        for a in [
            dst(Fam::V4, "one"),
            dst(Fam::V4, "two"),
            dst(Fam::V6, "one"),
            dst(Fam::V6, "two"),
            "1.1.1.1".parse().unwrap(),
        ] {
            let mut s = format!("B|{step}|{a}");
            for (n, f) in sys::ways() {
                let t = std::time::Instant::now();
                for _ in 0..200 {
                    let _ = f(a);
                }
                let us = t.elapsed().as_micros() / 200;
                s += &format!("|{n}: {} ({us} us)", say(&f(a), |i| name(*i).into()));
            }
            let t = std::time::Instant::now();
            for _ in 0..200 {
                let _ = sys::udp_probe(a);
            }
            let us = t.elapsed().as_micros() / 200;
            println!("{s}|UDP probe: {} ({us} us)", say(&sys::udp_probe(a), |a| whose(*a)));
        }
    };
    ask("lab1 preferred for net one, own adapter for net two");
    // As VPN programs do it: two halves of the address space.
    let halves = |add| {
        route(add, "0.0.0.0/1", &zero.info, 1, false);
        route(add, "128.0.0.0/1", &zero.info, 1, false);
    };
    halves(true);
    sleep(MS(500)).await;
    ask("lab0 as a full tunnel");
    halves(false);
    sys::watch();
    sleep(MS(1000)).await;
    let a = dst(Fam::V4, "two");
    let mut zero = Some(zero);
    for change in ["a better route comes", "the route goes", "adapter off", "adapter on", "adapter gone"] {
        if change == "adapter off" || change == "adapter gone" {
            route(true, "203.0.113.0/24", &zero.as_ref().unwrap().info, 1, false);
            sleep(MS(4000)).await;
        }
        let was = sys::udp_probe(a).map(whose).unwrap_or("none".into());
        let was0 = was.clone();
        sys::NOTES.lock().unwrap().clear();
        let poll = tokio::task::spawn_blocking(move || {
            let t = now();
            while now() - t < 4000 {
                let is = sys::udp_probe(a).map(whose).unwrap_or("none".into());
                if is != was {
                    return Some((now(), was, is));
                }
                std::thread::sleep(MS(1));
            }
            None
        });
        let t = now();
        match change {
            "a better route comes" => route(true, "203.0.113.0/24", &zero.as_ref().unwrap().info, 1, false),
            "the route goes" => route(false, "203.0.113.0/24", &zero.as_ref().unwrap().info, 1, false),
            "adapter off" => up(false, &zero.as_ref().unwrap().info),
            "adapter on" => up(true, &zero.as_ref().unwrap().info),
            _ => zero.take().unwrap().gone().await,
        }
        let done = now() - t;
        let polled = poll.await.unwrap();
        while now() - t < 6000 {
            sleep(MS(50)).await;
        }
        let mut first: Vec<(&str, u128, usize)> = Vec::new();
        for (at, w) in sys::NOTES.lock().unwrap().iter() {
            match first.iter_mut().find(|f| f.0 == *w) {
                Some(f) => f.2 += 1,
                None => first.push((w, at - t.min(*at), 1)),
            }
        }
        let first: Vec<_> = first.iter().map(|f| format!("{} after {} ms ({} times)", f.0, f.1, f.2)).collect();
        let polled = polled.map_or("no change".into(), |p| format!("{} to {} after {} ms", p.1, p.2, p.0 - t));
        println!("N|{change} (was {was0})|command took {done} ms|polled: {polled}|{}", first.join("; "));
    }
}

/// A name asked of the system: which adapter does the question leave by? (Seen in the capture.)
async fn names() {
    let (zero, _one) = both(true).await;
    for step in ["plain", "full", "own"] {
        if step == "own" {
            // The VPN brings its own name server.
            sh(&if cfg!(windows) {
                format!("netsh interface ipv4 set dnsservers name={} static 203.0.113.53 validate=no", zero.info.index)
            } else {
                format!(
                    "resolvectl dns {0} 203.0.113.53 && resolvectl domain {0} '~.' && resolvectl status {0}",
                    zero.info.name
                )
            });
            sleep(MS(500)).await;
        }
        if step == "full" {
            route(true, "0.0.0.0/1", &zero.info, 1, false);
            route(true, "128.0.0.0/1", &zero.info, 1, false);
            sleep(MS(500)).await;
        }
        let name = format!("gate-lab-{}-{}.example.com", step, now());
        let t = now();
        let r = timeout(MS(12000), tokio::net::lookup_host((name.as_str(), 80))).await;
        println!(
            "D|{name}|{step}|{}|{} ms",
            match r {
                Ok(r) => say(&r.map(|x| x.count()), |n| format!("{n} addresses")),
                Err(_) => "no answer".into(),
            },
            now() - t
        );
        println!("D|packets to port 53 seen: lab0 {}, lab1 {}", seen("lab0", 53, t), seen("lab1", 53, t));
    }
}

#[tokio::main]
async fn main() {
    let what = std::env::args().nth(1).unwrap();
    let list = [
        "tie",
        "in",
        "noroute",
        "nov6",
        "best",
        "dns",
        "life-addr",
        "life-if",
        "life-ifaddr",
        "life-dev",
        "life-none",
        "near",
        "odd-if",
        "odd-dev",
        "address-addr",
        "address-if",
        "address-ifaddr",
        "engine-none",
        "engine-life",
        "engine-number",
        "engine-off",
        "engine-none-v6",
        "engine-life-v6",
        "engine-off-v6",
    ];
    let n = list.iter().position(|l| *l == what).expect("which?") as u16;
    PORT.store(20001 + n * 1000, Ordering::Relaxed);
    println!("# ==== {what}");
    match what.as_str() {
        "engine-none" => engine::run(engine::Kind::None, Fam::V4).await,
        "engine-life" => engine::run(engine::Kind::Life, Fam::V4).await,
        "engine-number" => engine::run(engine::Kind::Number, Fam::V4).await,
        "engine-off" => engine::run(engine::Kind::Off, Fam::V4).await,
        "engine-none-v6" => engine::run(engine::Kind::None, Fam::V6).await,
        "engine-life-v6" => engine::run(engine::Kind::Life, Fam::V6).await,
        "engine-off-v6" => engine::run(engine::Kind::Off, Fam::V6).await,
        "tie" => {
            let (zero, _one) = both(true).await;
            table("both up");
            outgoing("tie", &zero.info).await;
        }
        "in" => {
            let (zero, one) = both(true).await;
            incoming("in", &zero, &one).await;
        }
        "noroute" => {
            let (zero, _one) = both(true).await;
            defaults(false, &zero.info);
            sleep(MS(500)).await;
            table("lab0 without a route");
            outgoing("noroute", &zero.info).await;
        }
        "nov6" => {
            let (zero, _one) = both(false).await;
            table("lab0 without IPv6");
            outgoing("nov6", &zero.info).await;
        }
        "near" => {
            let (zero, _one) = both(true).await;
            near(&zero.info).await;
        }
        "address-addr" => readdress(Tie::Addr).await,
        "address-if" => readdress(Tie::If).await,
        "address-ifaddr" => readdress(Tie::IfAddr).await,
        "odd-if" => odd(Tie::If).await,
        "odd-dev" => odd(Tie::Dev).await,
        "best" => best().await,
        "dns" => names().await,
        "life-addr" => life(Tie::Addr).await,
        "life-if" => life(Tie::If).await,
        "life-ifaddr" => life(Tie::IfAddr).await,
        "life-dev" => life(Tie::Dev).await,
        _ => life(Tie::None).await,
    }
    println!("# ==== {what} done");
    std::process::exit(0);
}
