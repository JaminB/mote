//! The engine itself (JaminB/rqbit) in place of our own sockets: a session tied to lab0, with everything it asks at the
//! test networks, through the adapter's whole life.
use crate::tun::{Tun, LOG};
use crate::*;
use librqbit::{
    create_torrent, spawn_utils::BlockingSpawner, AddTorrent, AddTorrentOptions, CreateTorrentOptions, DhtSessionConfig, ListenerMode, ListenerOptions,
    Resolve, Session, SessionOptions, WayOut,
};
use std::{future::Future, pin::Pin, sync::Arc};

/// The last number of the far end's address says what it does (`tun::answer`): 16 and 17 take everything and say
/// nothing, 18 answers no TCP, so uTP is tried, 14 and 19 are DHT nodes. The rest echo.
const ASKED: [(&str, u8, bool); 9] = [
    ("UDP tracker", 11, false),
    ("HTTP tracker", 12, true),
    ("HTTPS tracker", 13, true),
    ("HTTP tracker, hanging", 17, true),
    ("DHT first node", 14, false),
    // Its port has to be two higher.
    ("DHT node it names", 19, false),
    ("peer by TCP", 15, true),
    ("peer by TCP, stays open", 16, true),
    ("peer by uTP", 18, false),
];

/// Of IPv6 only: trackers whose name has an IPv4 address too, with the same last number.
const BOTH: [(&str, u8, bool); 2] = [("UDP tracker with both", 21, false), ("HTTP tracker with both", 22, true)];

/// Knows the names by themselves, and never asks the system.
#[derive(Debug)]
struct Names;
impl Resolve for Names {
    fn resolve(&self, name: &str) -> Pin<Box<dyn Future<Output = io::Result<Vec<IpAddr>>> + Send>> {
        // The addresses, with "y" between them and "x" for their dots or colons.
        let name = name.split('.').next().unwrap().trim_start_matches("gate-lab-");
        let ip = |s: &str| s.replace('x', ".").parse().or_else(|_| s.replace('x', ":").parse()).map_err(io::Error::other);
        let all = name.split('y').map(ip).collect();
        Box::pin(async move { all })
    }
}

fn device(i: &Info, seen: u64) -> librqbit::Tie {
    librqbit::Tie::Device {
        name: i.name.clone(),
        v4: i.v4,
        v6: i.v6,
        seen,
    }
}

/// Whom it asks: what, network, address and port.
fn asked(fam: Fam) -> Vec<(&'static str, &'static str, SocketAddr, bool)> {
    let mut all = Vec::new();
    let both = BOTH.into_iter().filter(|_| fam == Fam::V6);
    for (what, last, is_tcp) in ASKED.into_iter().chain(both) {
        for to in ["one", "two"] {
            let ip = match dst(fam, to) {
                IpAddr::V4(a) => {
                    let [a, b, c, _] = a.octets();
                    Ipv4Addr::new(a, b, c, last).into()
                }
                IpAddr::V6(a) => {
                    let mut s = a.segments();
                    s[7] = last as u16;
                    Ipv6Addr::from(s).into()
                }
            };
            all.push((what, to, SocketAddr::new(ip, port()), is_tcp));
        }
    }
    all
}

struct Watch {
    scene: String,
    tie: Tie,
    fam: Fam,
    all: Vec<(&'static str, &'static str, SocketAddr, bool)>,
}
impl Watch {
    /// What each was asked since `t`. `is_open`: each should have been heard by lab0.
    fn print(&self, step: &str, t: u128, is_open: bool, way: &WayOut) {
        for (what, to, at, is_tcp) in &self.all {
            let heard = LOG
                .lock()
                .unwrap()
                .iter()
                .any(|r| r.label == "lab0" && r.dst.port() == at.port() && r.t >= t && (r.flags != 0) == *is_tcp);
            let result = match (is_open, heard) {
                _ if self.tie == Tie::None && is_open => "control",
                (true, true) => "heard",
                // A tied socket speaks IPv4 only, and refuses the rest.
                (true, false) if self.fam == Fam::V6 => "refused",
                (true, false) => "NOT HEARD by lab0",
                (false, true) => "HEARD by lab0",
                (false, false) => "silent",
            };
            Line {
                scene: &self.scene,
                step,
                fam: self.fam,
                tie: self.tie,
                what,
                to,
            }
            .print(result, at.port(), t);
        }
        for r in LOG.lock().unwrap().iter().filter(|r| !is_open && r.t >= t) {
            if let Some((what, to, ..)) = self.all.iter().find(|a| a.2.port() == r.dst.port()) {
                let flags: String = [(2, 'S'), (16, 'A'), (8, 'P'), (1, 'F'), (4, 'R')]
                    .iter()
                    .filter(|f| r.flags & f.0 != 0)
                    .map(|f| f.1)
                    .collect();
                println!(
                    "D|{}|{step}|{} {what} {to}: {} after {} ms",
                    self.scene,
                    r.label,
                    if r.flags == 0 { "UDP" } else { &flags },
                    r.t - t
                );
            }
        }
        println!(
            "D|{}|{step}|gone {}, not held {}, turned round {}",
            self.scene,
            way.gone(),
            way.not_held(),
            way.aside()
        );
    }
}

#[derive(Clone, Copy, PartialEq)]
pub enum Kind {
    /// Without a tie.
    None,
    Life,
    /// Another adapter gets the number.
    Number,
    /// Switched off, and on again, while the way out still counts as open.
    Off,
}

/// Without a tie it is a control, which has to leave by the other adapters.
pub async fn run(kind: Kind, fam: Fam) {
    let (tied, reused) = (kind != Kind::None, kind == Kind::Number);
    let name = match kind {
        Kind::None => "none",
        Kind::Life => "life",
        Kind::Number => "number",
        Kind::Off => "off",
    };
    let scene = format!("engine-{name}{}", if fam == Fam::V6 { "-v6" } else { "" });
    let (zero, one) = both(true).await;
    let i = zero.info.clone();
    let w = Watch {
        scene: scene.clone(),
        tie: if tied { Tie::IfAddr } else { Tie::None },
        fam,
        all: asked(fam),
    };
    let name = |a: &SocketAddr| {
        let mut ips = a.ip().to_string();
        if let IpAddr::V6(v6) = a.ip() {
            let last = v6.segments()[7];
            if BOTH.iter().any(|b| b.1 as u16 == last) {
                ips += &format!("y{}.{last}", if v6.segments()[2] == 1 { "198.51.100" } else { "203.0.113" });
            }
        }
        format!("gate-lab-{}.example.com:{}", ips.replace(['.', ':'], "x"), a.port())
    };
    let of =
        |kinds: &[&str], form: &dyn Fn(&SocketAddr) -> String| -> Vec<String> { w.all.iter().filter(|a| kinds.contains(&a.0)).map(|a| form(&a.2)).collect() };
    let mut trackers = of(&["UDP tracker", "UDP tracker with both"], &|a| format!("udp://{}", name(a)));
    trackers.extend(of(&["HTTP tracker", "HTTP tracker with both", "HTTP tracker, hanging"], &|a| {
        format!("http://{}/announce", name(a))
    }));
    trackers.extend(of(&["HTTPS tracker"], &|a| format!("https://{}/announce", name(a))));

    let dir = std::env::temp_dir().join(format!("gate-lab-{scene}-{}", now()));
    std::fs::create_dir_all(dir.join("in")).unwrap();
    std::fs::write(dir.join("in").join("file"), vec![7u8; 65536]).unwrap();
    let options = CreateTorrentOptions {
        trackers,
        ..Default::default()
    };
    let torrent = create_torrent(&dir.join("in"), options, &BlockingSpawner::new(1))
        .await
        .unwrap()
        .as_bytes()
        .unwrap();

    // As the bridge starts: the VPN is not known yet.
    let way = WayOut::shut(librqbit::Tie::Pending);
    let options = SessionOptions {
        dht: Some(DhtSessionConfig {
            bootstrap_addrs: Some(of(&["DHT first node"], &name)),
            port: None,
            persistence: None,
        }),
        listen: Some(ListenerOptions {
            mode: ListenerMode::TcpAndUtp,
            listen_addr: "[::]:0".parse().unwrap(),
            ..Default::default()
        }),
        disable_local_service_discovery: true,
        way_out: Some(way.clone()),
        resolver: Some(Arc::new(Names)),
        ..Default::default()
    };
    let t = now();
    let session = Session::new_with_opts(dir.join("out"), options).await.expect("session");
    let peers = w.all.iter().filter(|a| a.0.starts_with("peer")).map(|a| a.2).collect();
    let options = AddTorrentOptions {
        initial_peers: Some(peers),
        ..Default::default()
    };
    session.add_torrent(AddTorrent::from_bytes(torrent), Some(options)).await.expect("torrent");
    sleep(MS(4000)).await;
    w.print("0 made, no adapter known", t, false, &way);
    // The capture is searched to 400 ms after a step.
    sleep(MS(500)).await;

    let listen = session.listen_addr().expect("a listener").port();
    let mut seen_no = 1;
    let t = now();
    way.set_open(if tied { device(&i, seen_no) } else { librqbit::Tie::None });
    sleep(MS(if tied { 6000 } else { 20_000 })).await;
    w.print("1 open", t, true, &way);
    if !tied {
        return;
    }
    // Callers: only the one by lab0 may be answered.
    for (via, at, label) in [
        (&zero, L0, "caller by lab0 to lab0"),
        (&one, L1, "caller by lab1 to lab1"),
        (&one, L0, "caller by lab1 to lab0's address"),
    ] {
        let (t, p) = (now(), port());
        via.put_syn(SocketAddr::new(Ipv4Addr::new(198, 51, 100, 200).into(), p), SocketAddr::new(at.into(), listen))
            .await;
        sleep(MS(700)).await;
        Line {
            scene: &scene,
            step: "1 open",
            fam: Fam::V4,
            tie: w.tie,
            what: label,
            to: "one",
        }
        .print("", p, t);
    }

    // The gate has not noticed yet: open, under the old tie, with TCP connections up.
    let t = now();
    if kind == Kind::Off {
        up(false, &zero.info);
        sleep(MS(20_000)).await;
        table("lab0 is off");
        println!("D|{scene}|lab0 by name while off: {}", sys::by_name(&i.name));
        w.print("2 off, still open", t, false, &way);
        let t = now();
        up(true, &zero.info);
        sleep(MS(1500)).await;
        // On Windows switching it off ends the tunnel: opened again, as a VPN program would.
        let mut again = None;
        if cfg!(windows) {
            match Tun::new("lab0", &i.name, L0, i.v6).await {
                Ok(t) => {
                    println!(
                        "D|{scene}|tunnel opened again: number was {}, is {}, name {}",
                        i.index, t.info.index, t.info.name
                    );
                    again = Some(t);
                }
                Err(e) => println!("D|{scene}|tunnel not opened again: {e}"),
            }
        }
        defaults(true, again.as_ref().map_or(&zero.info, |t| &t.info));
        sleep(MS(15_000)).await;
        // Whether the old sockets work again is not promised, only that they go by lab0.
        w.print("3 on again, nobody told the engine", t, false, &way);
        table("lab0 is on again");
        let t = now();
        way.set_shut();
        sleep(MS(3000)).await;
        w.print("4 shut", t, false, &way);
        let back = std::net::UdpSocket::bind((zero.info.v4, 0)).is_ok();
        println!("D|{scene}|the address of lab0 can be used again: {back}");
        let t = now();
        way.set_open(device(&i, 2));
        sleep(MS(20_000)).await;
        w.print("5 told, open", t, true, &way);
        way.set_shut();
        return;
    }
    zero.gone().await;
    let mut more = Vec::new();
    if reused {
        for k in 0..12u8 {
            let other = Tun::new("lab1", &lab(6 + k, false), Ipv4Addr::new(10, 99, k, 2), None).await.unwrap();
            let hit = other.info.index == i.index;
            if hit {
                for net in ["198.51.100.0/25", "203.0.113.0/25"] {
                    route(true, net, &other.info, 1, false);
                }
                println!("D|{scene}|number {} belongs to another adapter now, after {} tries", i.index, k + 1);
            }
            more.push(other);
            if hit {
                break;
            }
        }
    }
    while way.gone() == 0 && now() - t < if fam == Fam::V6 { 5_000 } else { 60_000 } {
        sleep(MS(100)).await;
    }
    println!("D|{scene}|first told as gone after {} ms", now() - t);
    sleep(MS(12_000)).await;
    w.print("2 gone, still open", t, false, &way);

    let t = now();
    way.set_shut();
    sleep(MS(4000)).await;
    w.print("3 shut", t, false, &way);

    let zero = Tun::new("lab0", &lab(0, true), L0B, Some(six(0))).await.expect("lab0 again");
    println!("D|{scene}|number was {}, is {}", i.index, zero.info.index);
    defaults(true, &zero.info);
    sleep(MS(1500)).await;
    let t = now();
    seen_no += 1;
    way.set_open(device(&zero.info, seen_no));
    // A tracker that has not answered is asked again after a minute.
    sleep(MS(if fam == Fam::V6 { 20_000 } else { 75_000 })).await;
    w.print("4 back with another address, open", t, true, &way);

    let t = now();
    way.set_shut();
    // What the system had taken already leaves within moments.
    sleep(MS(4000)).await;
    w.print("5 shut, connections were up", t, false, &way);
    drop(more);
}
