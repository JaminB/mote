//! Speed of what streams depend on: SHA-1 of pieces, SHA-256, a TLS 1.3 download in memory, handshakes, Ed25519.
use rustls::pki_types::{CertificateDer, PrivateKeyDer, PrivatePkcs8KeyDer, ServerName};
use rustls::{ClientConfig, ClientConnection, Connection, RootCertStore, ServerConfig, ServerConnection};
use std::hint::black_box;
use std::io::{Read, Write};
use std::sync::Arc;
use std::time::Instant;

#[cfg(feature = "aws")]
use aws_lc_rs as c;
#[cfg(feature = "ring")]
use ring as c;
#[cfg(feature = "aws")]
use rustls::crypto::aws_lc_rs as prov;
#[cfg(feature = "ring")]
use rustls::crypto::ring as prov;

const CA: &[u8] = include_bytes!("../certs/ca.der");
const LEAF: &[u8] = include_bytes!("../certs/leaf.der");
const KEY: &[u8] = include_bytes!("../certs/leaf.p8");
const MIB: usize = 1024 * 1024;

fn best(times: usize, mut f: impl FnMut() -> f64) -> f64 {
    (0..times).map(|_| f()).fold(0.0, f64::max)
}

fn hash(alg: &'static c::digest::Algorithm, buf: &[u8], piece: usize) -> f64 {
    best(5, || {
        let t = Instant::now();
        for p in buf.chunks(piece) {
            let mut ctx = c::digest::Context::new(alg);
            for part in p.chunks(16 * 1024) {
                ctx.update(part);
            }
            black_box(ctx.finish());
        }
        buf.len() as f64 / MIB as f64 / t.elapsed().as_secs_f64()
    })
}

#[cfg(feature = "rcsha1")]
fn rc_sha1(buf: &[u8], piece: usize) -> f64 {
    use sha1::Digest;
    best(5, || {
        let t = Instant::now();
        for p in buf.chunks(piece) {
            let mut h = sha1::Sha1::new();
            for part in p.chunks(16 * 1024) {
                h.update(part);
            }
            black_box(h.finalize());
        }
        buf.len() as f64 / MIB as f64 / t.elapsed().as_secs_f64()
    })
}

fn configs(suite: Option<rustls::SupportedCipherSuite>) -> (Arc<ClientConfig>, Arc<ServerConfig>) {
    let mut p = prov::default_provider();
    if let Some(s) = suite {
        p.cipher_suites = vec![s];
    }
    let p = Arc::new(p);
    let mut roots = RootCertStore::empty();
    roots.add(CertificateDer::from(CA.to_vec())).unwrap();
    let client = ClientConfig::builder_with_provider(p.clone())
        .with_safe_default_protocol_versions()
        .unwrap()
        .with_root_certificates(roots)
        .with_no_client_auth();
    let server = ServerConfig::builder_with_provider(p)
        .with_safe_default_protocol_versions()
        .unwrap()
        .with_no_client_auth()
        .with_single_cert(
            vec![CertificateDer::from(LEAF.to_vec())],
            PrivateKeyDer::Pkcs8(PrivatePkcs8KeyDer::from(KEY.to_vec())),
        )
        .unwrap();
    (Arc::new(client), Arc::new(server))
}

/// Everything `from` has to send goes to `to`; what `to` then has in plain bytes is counted and dropped.
fn flow(from: &mut Connection, to: &mut Connection, wire: &mut Vec<u8>, sink: &mut [u8]) -> usize {
    wire.clear();
    while from.wants_write() {
        from.write_tls(wire).unwrap();
    }
    let mut rd = &wire[..];
    let mut got = 0;
    while !rd.is_empty() {
        to.read_tls(&mut rd).unwrap();
        to.process_new_packets().unwrap();
        while let Ok(n) = to.reader().read(sink) {
            if n == 0 {
                break;
            }
            got += n;
        }
    }
    got
}

fn shake(cc: &Arc<ClientConfig>, sc: &Arc<ServerConfig>, wire: &mut Vec<u8>, sink: &mut [u8]) -> (Connection, Connection) {
    let name = ServerName::try_from("localhost").unwrap();
    let mut client: Connection = ClientConnection::new(cc.clone(), name).unwrap().into();
    let mut server: Connection = ServerConnection::new(sc.clone()).unwrap().into();
    while client.is_handshaking() || server.is_handshaking() {
        flow(&mut client, &mut server, wire, sink);
        flow(&mut server, &mut client, wire, sink);
    }
    (client, server)
}

/// The server sends, the client receives, as a download: MiB/s of plain bytes.
fn download(suite: rustls::SupportedCipherSuite, total: usize) -> f64 {
    let (cc, sc) = configs(Some(suite));
    let mut wire = Vec::with_capacity(MIB);
    let mut sink = vec![0u8; 64 * 1024];
    let chunk = vec![0x5au8; 16 * 1024];
    best(3, || {
        let (mut client, mut server) = shake(&cc, &sc, &mut wire, &mut sink);
        let t = Instant::now();
        let mut got = 0;
        while got < total {
            for _ in 0..3 {
                server.writer().write_all(&chunk).unwrap();
            }
            got += flow(&mut server, &mut client, &mut wire, &mut sink);
        }
        got as f64 / MIB as f64 / t.elapsed().as_secs_f64()
    })
}

fn handshakes(n: usize) -> f64 {
    let (cc, sc) = configs(None);
    let mut wire = Vec::with_capacity(MIB);
    let mut sink = vec![0u8; 64 * 1024];
    best(3, || {
        let t = Instant::now();
        for _ in 0..n {
            black_box(shake(&cc, &sc, &mut wire, &mut sink));
        }
        n as f64 / t.elapsed().as_secs_f64()
    })
}

fn ed25519(n: usize) -> f64 {
    use c::signature::{Ed25519KeyPair, KeyPair, UnparsedPublicKey, ED25519};
    let rng = c::rand::SystemRandom::new();
    let doc = Ed25519KeyPair::generate_pkcs8(&rng).unwrap();
    let pair = Ed25519KeyPair::from_pkcs8(doc.as_ref()).unwrap();
    let msg = vec![7u8; 600];
    let sig = pair.sign(&msg);
    let public = pair.public_key().as_ref().to_vec();
    best(3, || {
        let t = Instant::now();
        for _ in 0..n {
            UnparsedPublicKey::new(&ED25519, &public).verify(&msg, sig.as_ref()).unwrap();
        }
        n as f64 / t.elapsed().as_secs_f64()
    })
}

fn main() {
    let label = std::env::args().nth(1).unwrap_or_default();
    let buf: Vec<u8> = (0..128 * MIB).map(|i| (i * 31 + i / 7) as u8).collect();
    let sha1 = hash(&c::digest::SHA1_FOR_LEGACY_USE_ONLY, &buf, MIB);
    let sha256 = hash(&c::digest::SHA256, &buf, MIB);
    let aes = download(prov::cipher_suite::TLS13_AES_256_GCM_SHA384, 256 * MIB);
    let chacha = download(prov::cipher_suite::TLS13_CHACHA20_POLY1305_SHA256, 256 * MIB);
    let hs = handshakes(200);
    let ed = ed25519(2000);
    #[cfg(feature = "rcsha1")]
    println!("BENCH {label} sha1-crate={:.0}MiB/s", rc_sha1(&buf, MIB));
    println!(
        "BENCH {label} sha1={sha1:.0}MiB/s sha256={sha256:.0}MiB/s tls13-aes256gcm={aes:.0}MiB/s tls13-chacha20={chacha:.0}MiB/s handshakes={hs:.0}/s ed25519-verify={ed:.0}/s"
    );
}
