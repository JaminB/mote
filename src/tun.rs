//! A tunnel adapter whose far end is this program: it writes down every packet and answers
//! TCP and UDP to the test networks, so "which adapter did it use" is read from the packets.
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tun_rs::{AsyncDevice, DeviceBuilder};

pub struct Rec {
    pub t: u128,
    pub label: &'static str,
    pub src: SocketAddr,
    pub dst: SocketAddr,
    pub flags: u8,
}
pub static LOG: Mutex<Vec<Rec>> = Mutex::new(Vec::new());

pub fn now() -> u128 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis()
}
/// How many packets, "3+1r" with one RST (which the system sends for a closed port, not a program).
pub fn seen(label: &str, port: u16, since: u128) -> String {
    let log = LOG.lock().unwrap();
    let hit = |rst: bool| {
        log.iter()
            .filter(|r| r.label == label && r.dst.port() == port && r.t >= since && (r.flags & RST != 0) == rst)
            .count()
    };
    match (hit(false), hit(true)) {
        (n, 0) => n.to_string(),
        (n, r) => format!("{n}+{r}r"),
    }
}

#[derive(Clone, Debug)]
pub struct Info {
    pub name: String,
    pub index: u32,
    pub v4: Ipv4Addr,
    pub v6: Option<Ipv6Addr>,
}
pub struct Tun {
    pub info: Info,
    dev: Arc<AsyncDevice>,
    task: tokio::task::JoinHandle<()>,
}

pub const SYN: u8 = 2;
const FIN: u8 = 1;
const RST: u8 = 4;
const PSH: u8 = 8;
const ACK: u8 = 16;

fn sum(data: &[u8]) -> u32 {
    data.chunks(2).map(|c| ((c[0] as u32) << 8) | *c.get(1).unwrap_or(&0) as u32).sum()
}
fn fold(mut s: u32) -> u16 {
    while s >> 16 != 0 {
        s = (s & 0xffff) + (s >> 16);
    }
    !(s as u16)
}
fn ip_packet(src: SocketAddr, dst: SocketAddr, proto: u8, mut l4: Vec<u8>) -> Vec<u8> {
    let at = if proto == 6 { 16 } else { 6 };
    let len = l4.len();
    match (src.ip(), dst.ip()) {
        (IpAddr::V4(s), IpAddr::V4(d)) => {
            let c = fold(sum(&s.octets()) + sum(&d.octets()) + proto as u32 + len as u32 + sum(&l4));
            l4[at..at + 2].copy_from_slice(&c.to_be_bytes());
            let mut h = vec![0x45, 0, 0, 0, 0, 1, 0, 0, 64, proto, 0, 0];
            h[2..4].copy_from_slice(&((20 + len) as u16).to_be_bytes());
            h.extend(s.octets());
            h.extend(d.octets());
            let c = fold(sum(&h));
            h[10..12].copy_from_slice(&c.to_be_bytes());
            h.extend(l4);
            h
        }
        (IpAddr::V6(s), IpAddr::V6(d)) => {
            let c = fold(sum(&s.octets()) + sum(&d.octets()) + proto as u32 + len as u32 + sum(&l4));
            l4[at..at + 2].copy_from_slice(&c.to_be_bytes());
            let mut h = vec![0x60, 0, 0, 0, 0, 0, proto, 64];
            h[4..6].copy_from_slice(&(len as u16).to_be_bytes());
            h.extend(s.octets());
            h.extend(d.octets());
            h.extend(l4);
            h
        }
        _ => unreachable!(),
    }
}
fn tcp(src: SocketAddr, dst: SocketAddr, seq: u32, ack: u32, flags: u8, data: &[u8]) -> Vec<u8> {
    let mut p = Vec::new();
    p.extend(src.port().to_be_bytes());
    p.extend(dst.port().to_be_bytes());
    p.extend(seq.to_be_bytes());
    p.extend(ack.to_be_bytes());
    p.extend([0x50, flags, 0x20, 0, 0, 0, 0, 0]);
    p.extend(data);
    ip_packet(src, dst, 6, p)
}
fn udp(src: SocketAddr, dst: SocketAddr, data: &[u8]) -> Vec<u8> {
    let mut p = Vec::new();
    p.extend(src.port().to_be_bytes());
    p.extend(dst.port().to_be_bytes());
    p.extend(((8 + data.len()) as u16).to_be_bytes());
    p.extend([0, 0]);
    p.extend(data);
    ip_packet(src, dst, 17, p)
}
fn parse(p: &[u8]) -> Option<(u8, SocketAddr, SocketAddr, &[u8])> {
    let (proto, s, d, l4): (u8, IpAddr, IpAddr, &[u8]) = match p.first()? >> 4 {
        4 if p.len() >= 20 => {
            let hl = ((p[0] & 15) as usize) * 4;
            let end = (u16::from_be_bytes([p[2], p[3]]) as usize).min(p.len());
            let a = |i: usize| IpAddr::from([p[i], p[i + 1], p[i + 2], p[i + 3]]);
            (p[9], a(12), a(16), p.get(hl..end)?)
        }
        6 if p.len() >= 40 => {
            let a = |i: usize| IpAddr::from(<[u8; 16]>::try_from(&p[i..i + 16]).unwrap());
            (p[6], a(8), a(24), &p[40..])
        }
        _ => return None,
    };
    if !(proto == 6 && l4.len() >= 20 || proto == 17 && l4.len() >= 8) {
        return None;
    }
    let port = |i: usize| u16::from_be_bytes([l4[i], l4[i + 1]]);
    Some((proto, SocketAddr::new(s, port(0)), SocketAddr::new(d, port(2)), l4))
}
pub fn is_test_net(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(a) => matches!(a.octets(), [198, 51, 100, _] | [203, 0, 113, _]),
        IpAddr::V6(a) => a.segments()[0] == 0x2001 && a.segments()[1] == 0xdb8,
    }
}
fn answer(p: &[u8]) -> Option<Vec<u8>> {
    let (proto, src, dst, l4) = parse(p)?;
    let last = match dst.ip() {
        IpAddr::V4(a) => a.octets()[3] as u16,
        IpAddr::V6(a) => a.segments()[7],
    };
    if !is_test_net(dst.ip()) {
        return None;
    }
    if proto == 17 {
        // A peer that called in keeps quiet, else its echo is taken for the next call.
        if matches!(dst.ip(), IpAddr::V4(a) if a.octets()[3] == 200) || matches!(dst.ip(), IpAddr::V6(a) if a.segments()[7] == 0x200) {
            return None;
        }
        // DHT nodes: 14 is a first node and names 19, whose port is two higher. (An echo would be taken for an answer.)
        if last == 14 || last == 19 {
            let (net, own) = match dst.ip() {
                IpAddr::V4(a) => (a.octets()[0], a.octets()[..3].to_vec()),
                IpAddr::V6(a) => (a.segments()[2] as u8, a.octets()[..15].to_vec()),
            };
            let q = &l4[8..];
            let at = q.windows(5).position(|w| w == b"1:t2:")? + 5;
            let mut r = b"d1:rd2:id20:".to_vec();
            r.extend([net ^ last as u8; 20]);
            if last == 14 {
                r.extend(if own.len() == 3 { &b"5:nodes26:"[..] } else { b"6:nodes638:" });
                r.extend([net ^ 19; 20]);
                r.extend(own);
                r.push(19);
                r.extend((dst.port() + 2).to_be_bytes());
            } else {
                r.extend(b"5:nodes0:");
            }
            r.extend(b"e1:t2:");
            r.extend(q.get(at..at + 2)?);
            r.extend(b"1:y1:re");
            return Some(udp(dst, src, &r));
        }
        return Some(udp(dst, src, &l4[8..]));
    }
    if last == 18 {
        return None;
    }
    let n = |i: usize| u32::from_be_bytes([l4[i], l4[i + 1], l4[i + 2], l4[i + 3]]);
    let (seq, ack, flags) = (n(4), n(8), l4[13]);
    let data = &l4[(((l4[12] >> 4) as usize) * 4).min(l4.len())..];
    if flags & RST != 0 {
        return None;
    }
    let next = seq.wrapping_add(data.len() as u32);
    if flags & SYN != 0 {
        let f = if flags & ACK != 0 { ACK } else { SYN | ACK };
        return Some(tcp(dst, src, if flags & ACK != 0 { ack } else { 1000 }, seq.wrapping_add(1), f, &[]));
    }
    if flags & FIN != 0 {
        return Some(tcp(dst, src, ack, next.wrapping_add(1), FIN | ACK, &[]));
    }
    if data.is_empty() {
        return None;
    }
    if last == 16 || last == 17 {
        return Some(tcp(dst, src, ack, next, ACK, &[]));
    }
    Some(tcp(dst, src, ack, next, PSH | ACK, data))
}

impl Tun {
    pub async fn new(label: &'static str, name: &str, v4: Ipv4Addr, v6: Option<Ipv6Addr>) -> std::io::Result<Tun> {
        let mut b = DeviceBuilder::new().name(name).ipv4(v4, 24, None).mtu(1400);
        if let Some(a) = v6 {
            b = b.ipv6(a, 64);
        }
        #[cfg(windows)]
        {
            b = b.wintun_file(std::env::var("WINTUN").unwrap_or("wintun.dll".into()));
        }
        let dev = Arc::new(b.build_async()?);
        let info = Info {
            name: dev.name()?,
            index: dev.if_index()?,
            v4,
            v6,
        };
        let d = dev.clone();
        let task = tokio::spawn(async move {
            let mut buf = vec![0u8; 65536];
            let mut fails = 0;
            loop {
                match d.recv(&mut buf).await {
                    Ok(n) => {
                        fails = 0;
                        if let Some((proto, src, dst, l4)) = parse(&buf[..n]) {
                            let flags = if proto == 6 { l4[13] } else { 0 };
                            LOG.lock().unwrap().push(Rec {
                                t: now(),
                                label,
                                src,
                                dst,
                                flags,
                            });
                        }
                        if let Some(r) = answer(&buf[..n]) {
                            let _ = d.send(&r).await;
                        }
                    }
                    Err(e) => {
                        // An adapter that is only switched off comes back; keep trying.
                        if fails == 0 {
                            println!("# {label}: read says {e}");
                        }
                        fails += 1;
                        tokio::time::sleep(Duration::from_millis(100)).await;
                    }
                }
            }
        });
        // Until the address may be used (duplicate address detection).
        for a in [Some(IpAddr::from(v4)), v6.map(IpAddr::from)].into_iter().flatten() {
            let t = now();
            while std::net::UdpSocket::bind((a, 0)).is_err() && now() - t < 10_000 {
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
            println!("# {label}: {a} usable after {} ms", now() - t);
        }
        println!("# {label} is {:?}", info);
        Ok(Tun { info, dev, task })
    }
    pub async fn gone(self) {
        self.task.abort();
        let _ = self.task.await;
        println!("# taking {} away, other holders {}", self.info.name, Arc::strong_count(&self.dev) - 1);
        let dev = self.dev;
        tokio::task::spawn_blocking(move || drop(dev)).await.unwrap();
    }
    pub async fn put_syn(&self, src: SocketAddr, dst: SocketAddr) {
        if let Err(e) = self.dev.send(&tcp(src, dst, 5000, 0, SYN, &[])).await {
            println!("# put_syn: {e}");
        }
    }
    pub async fn put_udp(&self, src: SocketAddr, dst: SocketAddr) {
        if let Err(e) = self.dev.send(&udp(src, dst, &src.port().to_be_bytes())).await {
            println!("# put_udp: {e}");
        }
    }
}
