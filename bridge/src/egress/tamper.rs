// Does the proxy change what goes through it? A known site is asked through it, and its certificate held against the
// bridge's own roots. "Failed" is only what somebody in the path must have done. What the site's own fault or a wrong
// clock can do as well, and every silence, is "unknown": it proves nothing and stops nothing.
#![allow(dead_code)] // until the proxy watch asks

use super::{rules, socks};
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::client::{verify_server_name, Resumption, WebPkiServerVerifier};
use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use rustls::server::ParsedCertificate;
use rustls::time_provider::{DefaultTimeProvider, TimeProvider};
use rustls::{CertificateError, ClientConfig, ClientConnection, DigitallySignedStruct};
use rustls::{Error, RootCertStore, SignatureScheme};
use socks::SocksErr;
use std::future::Future;
use std::io::{Read, Write};
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

/// A site that is asked. The bridge alone chooses it, never the page or a plugin.
pub struct Target {
    pub host: &'static str,
    pub path: &'static str,
    /// Who runs it. No two rows have the same.
    pub operator: &'static str,
    pub tls: bool,
    /// Of the file at `path`, in hex. None: the certificate is all that is looked at and nothing is asked, so a site
    /// that refuses proxies cannot refuse this. Only with `tls`.
    pub sha256: Option<&'static str>,
    pub len: usize,
}

/// With one row a proxy can be caught, and the way closes for the run. To be written down as a tamperer it takes two
/// (`Outcome::Failed` of both), so with one row that never happens.
pub const TARGETS: &[Target] = &[Target {
    host: "mote.watch",
    path: "/probe.txt",
    operator: "Mote",
    tls: true,
    sha256: Some("5a3b73f53269789c24d0bf39abc9c6ed4b50ec58c990d2dc408e0fe51f975ba8"),
    len: 164,
}];

impl Target {
    /// What the proxy is asked to connect to. It looks the name up.
    pub fn to(&self) -> socks::To<'static> {
        socks::To::Name(self.host, if self.tls { 443 } else { 80 })
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Outcome {
    /// Not caught tampering. Never "safe".
    Pass,
    Failed(Bad),
    Unknown(Dull),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Bad {
    /// The certificate is for another name.
    Name,
    /// None of the bridge's roots stands behind it.
    Issuer,
    /// Another file. Only over plain HTTP: after a strict handshake the proxy cannot have done it.
    Changed,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Dull {
    NoAnswer,
    /// The proxy did not connect.
    Refused,
    /// The connection ended early, or what came was not TLS.
    Cut,
    /// The site did not want to: 403, 429, 5xx.
    Busy,
    /// Expired or not valid yet: a wrong clock at home does this too.
    Dates,
    /// A certificate that this bridge cannot judge: a kind that came after it, or a broken one.
    Certificate,
    /// Not the file, or not to be told.
    Body,
}

/// How a check ended.
#[derive(Debug, PartialEq)]
enum End {
    Proxy(SocksErr),
    Late,
    Cut,
    Certificate(CertificateError),
    /// The handshake is done, and there is no file to ask for.
    Shaken,
    Status(u16),
    /// An answer that leaves open what the file is.
    Unread,
    File {
        same: bool,
    },
}

fn outcome(tls: bool, end: &End) -> Outcome {
    use Outcome::*;
    match end {
        End::Proxy(SocksErr::Silent) | End::Late => Unknown(Dull::NoAnswer),
        End::Proxy(SocksErr::Cut) | End::Cut => Unknown(Dull::Cut),
        End::Proxy(_) => Unknown(Dull::Refused),
        End::Certificate(e) => certificate(e),
        End::Shaken | End::File { same: true } => Pass,
        End::Status(403 | 429 | 500..=599) => Unknown(Dull::Busy),
        End::File { same: false } if !tls => Failed(Bad::Changed),
        End::Status(_) | End::Unread | End::File { same: false } => Unknown(Dull::Body),
    }
}

fn certificate(e: &CertificateError) -> Outcome {
    use CertificateError::*;
    match e {
        NotValidForName | NotValidForNameContext { .. } => Outcome::Failed(Bad::Name),
        // the second: it names an issuer that did not sign it, or is shown by somebody without its key
        UnknownIssuer | BadSignature => Outcome::Failed(Bad::Issuer),
        Expired | ExpiredContext { .. } | NotValidYet | NotValidYetContext { .. } => {
            Outcome::Unknown(Dull::Dates)
        }
        _ => Outcome::Unknown(Dull::Certificate),
    }
}

/// `dial` is the connection to `t.to()` through the proxy. The whole of it takes at most `TAMPER_START_WAIT`, the
/// dialling too.
pub async fn check<S>(dial: impl Future<Output = Result<S, SocksErr>>, t: &Target) -> Outcome
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    ask(dial, t, &Trust::own(), rules::TAMPER_START_WAIT).await
}

async fn ask<S>(
    dial: impl Future<Output = Result<S, SocksErr>>,
    t: &Target,
    trust: &Trust,
    wait: Duration,
) -> Outcome
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    let all = async {
        match dial.await {
            Ok(s) => talk(s, t, trust).await.unwrap_or_else(|end| end),
            Err(e) => End::Proxy(e),
        }
    };
    let end = tokio::time::timeout(wait, all).await.unwrap_or(End::Late);
    outcome(t.tls, &end)
}

// ---- the certificate ----

struct Trust {
    roots: RootCertStore,
    clock: Arc<dyn TimeProvider>,
}

impl Trust {
    /// The roots in the program, never the system's: a program or a person can add to those.
    fn own() -> Trust {
        Trust {
            roots: RootCertStore {
                roots: webpki_roots::TLS_SERVER_ROOTS.to_vec(),
            },
            clock: Arc::new(DefaultTimeProvider),
        }
    }

    /// New for each check and with nothing kept: a session taken up again shows no certificate.
    fn config(&self) -> ClientConfig {
        let provider = Arc::new(rustls::crypto::aws_lc_rs::default_provider());
        let roots = Arc::new(self.roots.clone());
        let verifier = WebPkiServerVerifier::builder_with_provider(roots, provider.clone())
            .build()
            .expect("there are roots, and no revocation lists");
        let mut c = ClientConfig::builder_with_details(provider, self.clock.clone())
            .with_safe_default_protocol_versions()
            .expect("aws-lc-rs supports the default TLS versions")
            .dangerous()
            .with_custom_certificate_verifier(Arc::new(Strict(verifier)))
            .with_no_client_auth();
        c.alpn_protocols = vec![b"http/1.1".to_vec()];
        c.resumption = Resumption::disabled();
        c
    }
}

/// The ordinary check, which alone says yes. When it says no it names the first fault it meets, and the dates come
/// before the issuer and the name: a certificate made on the spot would pass for one that merely expired. So this looks
/// further, only to say which no it is.
#[derive(Debug)]
struct Strict(Arc<WebPkiServerVerifier>);

impl ServerCertVerifier for Strict {
    fn verify_server_cert(
        &self,
        leaf: &CertificateDer<'_>,
        between: &[CertificateDer<'_>],
        name: &ServerName<'_>,
        ocsp: &[u8],
        now: UnixTime,
    ) -> Result<ServerCertVerified, Error> {
        let at = |t| self.0.verify_server_cert(leaf, between, name, ocsp, t);
        let bad = |e: &Error| match e {
            Error::InvalidCertificate(e) => matches!(certificate(e), Outcome::Failed(_)),
            _ => false,
        };
        let first = match at(now) {
            Ok(yes) => return Ok(yes),
            Err(e) => e,
        };
        let named = ParsedCertificate::try_from(leaf).and_then(|c| verify_server_name(&c, name));
        if let Err(e) = named {
            if bad(&e) {
                return Err(e);
            }
        }
        // on a day when its dates are right
        let then = match &first {
            Error::InvalidCertificate(CertificateError::ExpiredContext { not_after, .. }) => {
                *not_after
            }
            Error::InvalidCertificate(CertificateError::NotValidYetContext {
                not_before, ..
            }) => *not_before,
            _ => return Err(first),
        };
        match at(then) {
            Err(e) if bad(&e) => Err(e),
            _ => Err(first),
        }
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, Error> {
        self.0.verify_tls12_signature(message, cert, dss)
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, Error> {
        self.0.verify_tls13_signature(message, cert, dss)
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.0.supported_verify_schemes()
    }
}

// ---- the talk ----

/// The stream, with TLS over it or without. By hand, because the crate that does this for tokio is none of the
/// bridge's own, and because an error of the certificate is then the end at once, whatever the proxy does next.
struct Wire<S> {
    s: S,
    tls: Option<ClientConnection>,
}

fn cut<E>(_: E) -> End {
    End::Cut
}

impl<S: AsyncRead + AsyncWrite + Unpin> Wire<S> {
    async fn flush(&mut self) -> Result<(), End> {
        let mut out = vec![];
        if let Some(c) = &mut self.tls {
            while c.wants_write() {
                c.write_tls(&mut out).map_err(cut)?;
            }
        }
        self.s.write_all(&out).await.map_err(cut)?;
        self.s.flush().await.map_err(cut)
    }

    async fn say(&mut self, bytes: &[u8]) -> Result<(), End> {
        match &mut self.tls {
            Some(c) => c.writer().write_all(bytes).map_err(cut)?,
            None => self.s.write_all(bytes).await.map_err(cut)?,
        }
        self.flush().await
    }

    /// Something more, put after what is there already.
    async fn hear(&mut self, got: &mut Vec<u8>) -> Result<(), End> {
        let mut b = [0; 4096];
        let n = self.s.read(&mut b).await.map_err(cut)?;
        let mut new = &b[..n];
        if new.is_empty() {
            return Err(End::Cut);
        }
        let Some(c) = &mut self.tls else {
            got.extend_from_slice(new);
            return Ok(());
        };
        while !new.is_empty() {
            // nothing is taken after the other side said goodbye: without this the loop would never end
            if c.read_tls(&mut new).map_err(cut)? == 0 {
                return Err(End::Cut);
            }
            let now = c.process_new_packets().map_err(|e| match e {
                Error::InvalidCertificate(e) => End::Certificate(e),
                _ => End::Cut,
            })?;
            let mut plain = vec![0; now.plaintext_bytes_to_read()];
            c.reader().read_exact(&mut plain).map_err(cut)?;
            got.extend(plain);
        }
        self.flush().await
    }
}

async fn talk<S>(s: S, t: &Target, trust: &Trust) -> Result<End, End>
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    let tls = if t.tls {
        let name = ServerName::try_from(t.host).map_err(cut)?;
        Some(ClientConnection::new(Arc::new(trust.config()), name).map_err(cut)?)
    } else {
        None
    };
    let mut w = Wire { s, tls };
    let mut got = vec![];
    w.flush().await?;
    while w.tls.as_ref().is_some_and(|c| c.is_handshaking()) {
        w.hear(&mut got).await?;
    }
    let Some(sha256) = t.sha256 else {
        return Ok(if t.tls { End::Shaken } else { End::Unread });
    };
    let get = format!(
        "GET {} HTTP/1.1\r\nHost: {}\r\nUser-Agent: {}\r\nAccept: */*\r\nAccept-Encoding: identity\r\n\
         Connection: close\r\n\r\n",
        t.path,
        t.host,
        crate::netguard::DEFAULT_USER_AGENT
    );
    w.say(get.as_bytes()).await?;
    loop {
        if let Some(end) = answer(&got, sha256, t.len) {
            return Ok(end);
        }
        w.hear(&mut got).await?;
    }
}

const HEAD_MOST: usize = 16 * 1024;

/// None: more is to come. What is kept of an answer is at most its head and `len` bytes, beside the last read.
fn answer(got: &[u8], sha256: &str, len: usize) -> Option<End> {
    let Some(at) = got.windows(4).position(|w| w == b"\r\n\r\n") else {
        return (got.len() > HEAD_MOST).then_some(End::Unread);
    };
    let body = &got[at + 4..];
    match length(&got[..at]) {
        Err(end) => Some(end),
        Ok(n) if n != len => Some(End::File { same: false }),
        Ok(_) if body.len() < len => None,
        Ok(_) => Some(End::File {
            same: crate::plugins::sha256_hex(&body[..len]) == sha256,
        }),
    }
}

/// How long the file is, if the answer brings it as it is. Honest proxies send a file in pieces that came whole, so
/// one in pieces is not a changed one.
fn length(head: &[u8]) -> Result<usize, End> {
    let head = std::str::from_utf8(head).map_err(|_| End::Unread)?;
    let mut lines = head.split("\r\n");
    let first = lines.next().unwrap_or("");
    let status = first
        .strip_prefix("HTTP/1.")
        .and_then(|r| r.split(' ').nth(1))
        .and_then(|s| s.parse().ok())
        .ok_or(End::Unread)?;
    if status != 200 {
        return Err(End::Status(status));
    }
    let mut len = None;
    for (name, value) in lines.filter_map(|l| l.split_once(':')) {
        let is = |n| name.trim().eq_ignore_ascii_case(n);
        if is("content-length") && len.is_none() {
            len = value.trim().parse().ok();
        } else if is("content-length") || is("transfer-encoding") || is("content-encoding") {
            return Err(End::Unread);
        }
    }
    len.ok_or(End::Unread)
}

#[cfg(test)]
mod tests {
    use super::socks::testkit::{At, Does, FakeProxy, Manners};
    use super::*;
    use aws_lc_rs::rand::SystemRandom;
    use aws_lc_rs::signature::{EcdsaKeyPair, KeyPair, ECDSA_P256_SHA256_ASN1_SIGNING};
    use rustls::pki_types::PrivateKeyDer;
    use rustls::{ServerConfig, ServerConnection, StreamOwned};
    use std::net::{SocketAddr, TcpListener};

    // ---- certificates made here, so that no key lies in the repository ----

    fn der(tag: u8, parts: &[&[u8]]) -> Vec<u8> {
        let body = parts.concat();
        let mut out = vec![tag];
        match body.len() {
            n @ 0..=127 => out.push(n as u8),
            n @ 128..=255 => out.extend([0x81, n as u8]),
            n => out.extend([0x82, (n >> 8) as u8, n as u8]),
        }
        out.extend(body);
        out
    }

    const SEQ: u8 = 0x30;
    const OID: u8 = 6;
    const ECDSA_SHA256: &[u8] = &[0x2a, 0x86, 0x48, 0xce, 0x3d, 4, 3, 2];
    const EC_KEY: &[u8] = &[0x2a, 0x86, 0x48, 0xce, 0x3d, 2, 1];
    const P256: &[u8] = &[0x2a, 0x86, 0x48, 0xce, 0x3d, 3, 1, 7];

    struct Key {
        pair: EcdsaKeyPair,
        pkcs8: Vec<u8>,
    }

    fn key() -> Key {
        let alg = &ECDSA_P256_SHA256_ASN1_SIGNING;
        let doc = EcdsaKeyPair::generate_pkcs8(alg, &SystemRandom::new()).unwrap();
        Key {
            pair: EcdsaKeyPair::from_pkcs8(alg, doc.as_ref()).unwrap(),
            pkcs8: doc.as_ref().to_vec(),
        }
    }

    /// From the start of 2026 to the start of 2027. A root's name is its issuer's too.
    fn cert(name: &str, key: &Key, issuer: &str, by: &Key, ca: bool) -> Vec<u8> {
        let called = |n: &str| {
            let cn = [der(OID, &[&[0x55, 4, 3]]), der(0x0c, &[n.as_bytes()])].concat();
            der(SEQ, &[&der(0x31, &[&der(SEQ, &[&cn])])])
        };
        let alg = der(SEQ, &[&der(OID, &[ECDSA_SHA256])]);
        let dates = [
            der(0x17, &[b"260101000000Z"]),
            der(0x17, &[b"270101000000Z"]),
        ]
        .concat();
        let public = [&[0], key.pair.public_key().as_ref()].concat();
        let kind = der(SEQ, &[&der(OID, &[EC_KEY]), &der(OID, &[P256])]);
        let ext =
            |id: u8, value: &[u8]| der(SEQ, &[&der(OID, &[&[0x55, 0x1d, id]]), &der(4, &[value])]);
        let mut exts = ext(17, &der(SEQ, &[&der(0x82, &[name.as_bytes()])]));
        if ca {
            exts.extend(ext(19, &der(SEQ, &[&[1, 1, 0xff]])));
        }
        let tbs = der(
            SEQ,
            &[
                &[0xa0, 3, 2, 1, 2], // version 3
                &[2, 1, 1],          // the serial number
                &alg,
                &called(issuer),
                &der(SEQ, &[&dates]),
                &called(name),
                &der(SEQ, &[&kind, &der(3, &[&public])]),
                &der(0xa3, &[&der(SEQ, &[&exts])]),
            ],
        );
        let sig = by.pair.sign(&SystemRandom::new(), &tbs).unwrap();
        let sig = [&[0], sig.as_ref()].concat();
        der(SEQ, &[&tbs, &alg, &der(3, &[&sig])])
    }

    // ---- a site of its own, a fake proxy before it, and a clock ----

    #[derive(Debug)]
    struct Clock(u64);
    impl TimeProvider for Clock {
        fn current_time(&self) -> Option<UnixTime> {
            Some(UnixTime::since_unix_epoch(Duration::from_secs(self.0)))
        }
    }
    const JUNE_2026: u64 = 1_780_272_000;
    const YEAR: u64 = 365 * 86_400;

    const FILE: &[u8] = b"known text\n";
    const SITE: Target = Target {
        host: "site.example",
        path: "/f.txt",
        operator: "a test",
        tls: true,
        sha256: Some("3b81c7d88f0393b86cc1d6065cb94d567707d7fc89b8c492ca436d649a26a80e"),
        len: FILE.len(),
    };
    const PLAIN: Target = Target { tls: false, ..SITE };

    #[derive(Clone)]
    enum Acts {
        Says(Vec<u8>),
        /// Not a word after the handshake.
        Stalls,
        /// Hears the first words and goes.
        Leaves,
    }

    fn ok(body: &[u8]) -> Acts {
        let head = format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n", body.len());
        Acts::Says([head.as_bytes(), body].concat())
    }

    fn status(line: &str) -> Acts {
        Acts::Says(format!("HTTP/1.1 {line}\r\nContent-Length: 0\r\n\r\n").into_bytes())
    }

    /// One connection. Without a certificate it speaks plain HTTP.
    fn site(shows: Option<(Vec<u8>, &Key)>, acts: Acts) -> SocketAddr {
        fn serve(mut s: impl Read + Write, acts: &Acts) {
            let mut b = [0; 4096];
            let _ = s.read(&mut b);
            match acts {
                Acts::Says(all) => {
                    let _ = s.write_all(all).and_then(|()| s.flush());
                }
                _ => while s.read(&mut b).is_ok_and(|n| n > 0) {},
            }
        }
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = l.local_addr().unwrap();
        let tls = shows.map(|(cert, key)| {
            let provider = Arc::new(rustls::crypto::aws_lc_rs::default_provider());
            let key = PrivateKeyDer::Pkcs8(key.pkcs8.clone().into());
            let c = ServerConfig::builder_with_provider(provider)
                .with_safe_default_protocol_versions()
                .unwrap()
                .with_no_client_auth()
                .with_single_cert(vec![cert.into()], key)
                .unwrap();
            ServerConnection::new(Arc::new(c)).unwrap()
        });
        std::thread::spawn(move || {
            let (mut s, _) = l.accept().unwrap();
            match (tls, &acts) {
                (_, Acts::Leaves) => {
                    let _ = s.read(&mut [0; 4096]);
                }
                (Some(c), _) => serve(StreamOwned::new(c, s), &acts),
                (None, _) => serve(s, &acts),
            }
        });
        addr
    }

    struct World {
        root: Key,
        key: Key,
        trust: Trust,
    }

    /// Where only `root` is trusted, in June 2026.
    fn world() -> World {
        let root = key();
        let mut roots = RootCertStore::empty();
        roots
            .add(cert("Root", &root, "Root", &root, true).into())
            .unwrap();
        World {
            root,
            key: key(),
            trust: Trust {
                roots,
                clock: Arc::new(Clock(JUNE_2026)),
            },
        }
    }

    impl World {
        fn honest(&self, name: &str) -> Vec<u8> {
            cert(name, &self.key, "Root", &self.root, false)
        }

        async fn sees(&self, t: &Target, at: SocketAddr) -> Outcome {
            let m = Manners {
                leads_to: Some(at),
                ..Manners::default()
            };
            through(m, t, &self.trust, Duration::from_secs(30)).await
        }

        async fn shown(&self, cert: Vec<u8>, acts: Acts) -> Outcome {
            self.sees(&SITE, site(Some((cert, &self.key)), acts)).await
        }
    }

    async fn through(m: Manners, t: &Target, trust: &Trust, wait: Duration) -> Outcome {
        let proxy = FakeProxy::start(m).await;
        let dial = async {
            let s = tokio::net::TcpStream::connect(proxy.addr).await.unwrap();
            socks::connect(s, None, t.to()).await
        };
        ask(dial, t, trust, wait).await
    }

    const NAME: Outcome = Outcome::Failed(Bad::Name);
    const ISSUER: Outcome = Outcome::Failed(Bad::Issuer);

    #[tokio::test]
    async fn honest_passes() {
        let w = world();
        let cert = w.honest(SITE.host);
        assert_eq!(w.shown(cert.clone(), ok(FILE)).await, Outcome::Pass);
        assert_eq!(w.sees(&PLAIN, site(None, ok(FILE))).await, Outcome::Pass);
        // without a file it is enough that the certificate is the site's: nothing is asked, nothing can be refused
        let bare = Target {
            sha256: None,
            ..SITE
        };
        let at = site(Some((cert, &w.key)), Acts::Stalls);
        assert_eq!(w.sees(&bare, at).await, Outcome::Pass);
    }

    #[tokio::test]
    async fn a_certificate_made_on_the_spot_fails() {
        let w = world();
        let theirs = key();
        // by a root of their own, by themselves, and by one that borrows the name of a known root
        for issuer in ["Proxy", SITE.host, "Root"] {
            let made = cert(SITE.host, &w.key, issuer, &theirs, false);
            assert_eq!(w.shown(made, ok(FILE)).await, ISSUER, "{issuer}");
        }
        // what the bridge itself trusts does not include the test's root
        let at = site(Some((w.honest(SITE.host), &w.key)), ok(FILE));
        let mut own = Trust::own();
        own.clock = Arc::new(Clock(JUNE_2026));
        let own = World { trust: own, ..w };
        assert_eq!(own.sees(&SITE, at).await, ISSUER);
    }

    #[tokio::test]
    async fn a_valid_certificate_for_another_name_fails() {
        let w = world();
        for name in ["other.example", "example", "a.site.example"] {
            assert_eq!(w.shown(w.honest(name), ok(FILE)).await, NAME, "{name}");
        }
    }

    #[tokio::test]
    async fn an_expired_one_is_unknown() {
        let mut w = world();
        w.trust.clock = Arc::new(Clock(JUNE_2026 + YEAR));
        let r = w.shown(w.honest(SITE.host), ok(FILE)).await;
        assert_eq!(r, Outcome::Unknown(Dull::Dates));
    }

    #[tokio::test]
    async fn a_not_yet_valid_one_is_unknown() {
        let mut w = world();
        w.trust.clock = Arc::new(Clock(JUNE_2026 - YEAR));
        let r = w.shown(w.honest(SITE.host), ok(FILE)).await;
        assert_eq!(r, Outcome::Unknown(Dull::Dates));
    }

    /// The dates are looked at first, so odd ones would hide the rest.
    #[tokio::test]
    async fn odd_dates_hide_no_swap() {
        let mut w = world();
        for now in [JUNE_2026 - YEAR, JUNE_2026 + YEAR] {
            w.trust.clock = Arc::new(Clock(now));
            let made = cert(SITE.host, &w.key, "Proxy", &key(), false);
            assert_eq!(w.shown(made, ok(FILE)).await, ISSUER);
            let r = w.shown(w.honest("other.example"), ok(FILE)).await;
            assert_eq!(r, NAME);
        }
    }

    /// A kind of certificate that no root signs for a site, or that this bridge does not know yet.
    #[tokio::test]
    async fn one_that_cannot_be_judged_is_unknown_unless_the_name_is_wrong() {
        let w = world();
        let own = |name| cert(name, &w.key, name, &w.key, true);
        let r = w.shown(own(SITE.host), ok(FILE)).await;
        assert_eq!(r, Outcome::Unknown(Dull::Certificate));
        assert_eq!(w.shown(own("router.example"), ok(FILE)).await, NAME);
    }

    #[tokio::test]
    async fn one_changed_byte_over_tls_is_unknown() {
        let w = world();
        for body in [&b"known texT\n"[..], b"known text\n\n", b""] {
            let r = w.shown(w.honest(SITE.host), ok(body)).await;
            assert_eq!(r, Outcome::Unknown(Dull::Body));
        }
    }

    #[tokio::test]
    async fn one_changed_byte_over_plain_http_fails() {
        let w = world();
        for body in [&b"known texT\n"[..], b"known text\n\n", b""] {
            let r = w.sees(&PLAIN, site(None, ok(body))).await;
            assert_eq!(r, Outcome::Failed(Bad::Changed));
        }
    }

    #[tokio::test]
    async fn a_stall_after_the_handshake_is_unknown() {
        let w = world();
        let m = Manners {
            leads_to: Some(site(Some((w.honest(SITE.host), &w.key)), Acts::Stalls)),
            ..Manners::default()
        };
        let r = through(m, &SITE, &w.trust, Duration::from_millis(700)).await;
        assert_eq!(r, Outcome::Unknown(Dull::NoAnswer));
    }

    #[tokio::test]
    async fn a_refused_connect_is_unknown() {
        let w = world();
        let long = Duration::from_secs(30);
        let r = through(Manners::default(), &SITE, &w.trust, long).await;
        assert_eq!(r, Outcome::Unknown(Dull::Refused));
    }

    #[tokio::test]
    async fn a_busy_site_is_unknown() {
        let w = world();
        for (line, want) in [
            ("403 Forbidden", Dull::Busy),
            ("429 Too Many Requests", Dull::Busy),
            ("503 Service Unavailable", Dull::Busy),
            ("404 Not Found", Dull::Body),
            ("302 Found", Dull::Body),
        ] {
            let r = w.shown(w.honest(SITE.host), status(line)).await;
            assert_eq!(r, Outcome::Unknown(want), "{line}");
            let r = w.sees(&PLAIN, site(None, status(line))).await;
            assert_eq!(r, Outcome::Unknown(want), "{line}, plain");
        }
    }

    #[tokio::test]
    async fn cut_before_the_handshake_ends_is_unknown() {
        let w = world();
        let r = w.shown(w.honest(SITE.host), Acts::Leaves).await;
        assert_eq!(r, Outcome::Unknown(Dull::Cut));
        // a page of the proxy's own where TLS should be
        let r = w.sees(&SITE, site(None, ok(FILE))).await;
        assert_eq!(r, Outcome::Unknown(Dull::Cut));
    }

    /// A proxy that lets nothing end: it takes the connection and drips.
    #[tokio::test(start_paused = true)]
    async fn the_whole_of_it_has_one_limit() {
        for (at, says) in [
            (At::Greeting, vec![5]),
            (
                At::Request,
                vec![5, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0x16, 3, 3, 0x3f],
            ),
        ] {
            let (ours, its) = tokio::io::duplex(64 * 1024);
            let m = Manners {
                instead: vec![(at, Does::Drips(says, Duration::from_secs(1)))],
                ..Manners::default()
            };
            tokio::spawn(socks::testkit::serve(its, m, Default::default()));
            let from = tokio::time::Instant::now();
            let r = check(socks::connect(ours, None, SITE.to()), &SITE).await;
            assert_eq!(r, Outcome::Unknown(Dull::NoAnswer));
            assert!(from.elapsed() <= rules::TAMPER_START_WAIT + Duration::from_millis(2));
        }
        let never = std::future::pending::<Result<tokio::io::DuplexStream, SocksErr>>();
        let r = check(never, &SITE).await;
        assert_eq!(r, Outcome::Unknown(Dull::NoAnswer));
    }

    /// The whole table. Failed is only another name, an unknown issuer, and another file over plain HTTP.
    #[test]
    fn what_each_end_means() {
        use Dull::*;
        use Outcome::*;
        let cert = |e| End::Certificate(e);
        for (end, tls, plain) in [
            (End::Proxy(SocksErr::NotSocks5), Unknown(Refused), None),
            (End::Proxy(SocksErr::NeedsLogin), Unknown(Refused), None),
            (End::Proxy(SocksErr::Refused), Unknown(Refused), None),
            (End::Proxy(SocksErr::Reply(5)), Unknown(Refused), None),
            (End::Proxy(SocksErr::Unsendable), Unknown(Refused), None),
            (End::Proxy(SocksErr::Silent), Unknown(NoAnswer), None),
            (End::Proxy(SocksErr::Cut), Unknown(Cut), None),
            (End::Late, Unknown(NoAnswer), None),
            (End::Cut, Unknown(Cut), None),
            (End::Shaken, Pass, None),
            (End::Status(403), Unknown(Busy), None),
            (End::Status(429), Unknown(Busy), None),
            (End::Status(500), Unknown(Busy), None),
            (End::Status(599), Unknown(Busy), None),
            (End::Status(404), Unknown(Body), None),
            (End::Unread, Unknown(Body), None),
            (End::File { same: true }, Pass, None),
            (
                End::File { same: false },
                Unknown(Body),
                Some(Failed(Bad::Changed)),
            ),
            (cert(CertificateError::NotValidForName), NAME, None),
            (cert(CertificateError::UnknownIssuer), ISSUER, None),
            (cert(CertificateError::BadSignature), ISSUER, None),
            (cert(CertificateError::Expired), Unknown(Dates), None),
            (cert(CertificateError::NotValidYet), Unknown(Dates), None),
            (
                cert(CertificateError::BadEncoding),
                Unknown(Certificate),
                None,
            ),
            (cert(CertificateError::Revoked), Unknown(Certificate), None),
            (
                cert(CertificateError::UnhandledCriticalExtension),
                Unknown(Certificate),
                None,
            ),
        ] {
            assert_eq!(outcome(true, &end), tls, "{end:?}");
            assert_eq!(outcome(false, &end), plain.unwrap_or(tls), "{end:?}, plain");
        }
    }

    #[test]
    fn an_answer_is_read_to_its_end_and_no_further() {
        let sha = SITE.sha256.unwrap();
        let of = |a: &str| answer(a.as_bytes(), sha, FILE.len());
        let same = |same| Some(End::File { same });
        for (a, want) in [
            ("", None),
            ("HTTP/1.1 200 OK\r\nContent-Length: 11\r\n", None),
            ("HTTP/1.1 200 OK\r\nContent-Length: 11\r\n\r\nknown", None),
            (
                "HTTP/1.1 200 OK\r\ncontent-LENGTH:11\r\n\r\nknown text\n",
                same(true),
            ),
            (
                "HTTP/1.0 200 OK\r\nContent-Length: 11\r\n\r\nknown text\nand more",
                same(true),
            ),
            (
                "HTTP/1.1 200 OK\r\nContent-Length: 11\r\n\r\nknown_text\n",
                same(false),
            ),
            (
                "HTTP/1.1 200 OK\r\nContent-Length: 99999999999\r\n\r\n",
                same(false),
            ),
            ("HTTP/1.1 403 No\r\n\r\n", Some(End::Status(403))),
            // honest proxies do the first; from none of them it can be told what the file is
            (
                "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\nb\r\n",
                Some(End::Unread),
            ),
            (
                "HTTP/1.1 200 OK\r\nContent-Encoding: gzip\r\nContent-Length: 11\r\n\r\n",
                Some(End::Unread),
            ),
            ("HTTP/1.1 200 OK\r\n\r\nknown text\n", Some(End::Unread)),
            (
                "HTTP/1.1 200 OK\r\nContent-Length: 11\r\nContent-Length: 12\r\n\r\n",
                Some(End::Unread),
            ),
            (
                "HTTP/1.1 200 OK\r\nContent-Length: -1\r\n\r\n",
                Some(End::Unread),
            ),
            ("HTTP/2 200\r\n\r\n", Some(End::Unread)),
            ("\r\n\r\n", Some(End::Unread)),
        ] {
            assert_eq!(of(a), want, "{a:?}");
        }
        assert_eq!(of(&"a".repeat(HEAD_MOST)), None);
        assert_eq!(of(&"a".repeat(HEAD_MOST + 1)), Some(End::Unread));
        assert_eq!(answer(b"\xff\r\n\r\n", sha, 11), Some(End::Unread));
    }

    #[test]
    fn the_table_can_be_asked() {
        assert!(!TARGETS.is_empty());
        let mut who: Vec<_> = TARGETS.iter().map(|t| t.operator).collect();
        who.sort();
        who.dedup();
        assert_eq!(who.len(), TARGETS.len(), "two rows of one operator");
        for t in TARGETS {
            assert!(ServerName::try_from(t.host).is_ok(), "{}", t.host);
            assert!(t.path.starts_with('/') && t.path.bytes().all(|b| b.is_ascii_graphic()));
            assert!(
                t.tls || t.sha256.is_some(),
                "{}: nothing to tell by",
                t.host
            );
            assert!(t.len <= 4096 && (t.len > 0) == t.sha256.is_some());
        }
    }

    #[test]
    fn the_system_store_is_never_asked() {
        let code = include_str!("tamper.rs");
        let code = code.split("#[cfg(test)]").next().unwrap();
        assert_eq!(code.matches("TLS_SERVER_ROOTS").count(), 1);
        for word in ["native", "platform", "reqwest", "fetch::"] {
            assert!(!code.contains(word), "{word}");
        }
    }
}
