// Does the proxy open what goes through it? A known site is greeted through it, with TLS, and its certificate held
// against the bridge's own roots. The handshake is all: once it is done nobody in between can read or change a byte, so
// a file from the site would prove nothing more. "Failed" is only what somebody in the path must have done. What the
// site's own fault or a wrong clock can do as well, and every silence, is "unknown": it proves nothing.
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
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

/// A site that is greeted. The bridge alone chooses it, never the page or a plugin.
pub struct Target {
    pub host: &'static str,
    /// Who runs it. No two rows have the same.
    pub operator: &'static str,
}

/// One that fails closes the way for the run. To write a proxy down it takes both, which have different operators and
/// different roots, so that one site's own fault does not do it.
pub const TARGETS: &[Target] = &[
    Target {
        host: "mote.watch",
        operator: "Mote",
    },
    // by its name and not as 1.1.1.1: so the proxy's own lookup is in the check as well
    Target {
        host: "one.one.one.one",
        operator: "Cloudflare",
    },
];

impl Target {
    /// What the proxy is asked to connect to. It looks the name up.
    pub fn to(&self) -> socks::To<'static> {
        socks::To::Name(self.host, 443)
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
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Dull {
    NoAnswer,
    /// The proxy did not connect.
    Refused,
    /// The connection ended early, or what came was not TLS.
    Cut,
    /// Expired or not valid yet: a wrong clock at home does this too.
    Dates,
    /// A certificate that this bridge cannot judge: a kind that came after it, or a broken one.
    Certificate,
}

/// Why there was no whole handshake.
#[derive(Debug, PartialEq)]
enum End {
    Proxy(SocksErr),
    Late,
    Cut,
    Certificate(CertificateError),
}

fn outcome(end: &End) -> Outcome {
    match end {
        End::Proxy(SocksErr::Silent) | End::Late => Outcome::Unknown(Dull::NoAnswer),
        End::Proxy(SocksErr::Cut) | End::Cut => Outcome::Unknown(Dull::Cut),
        End::Proxy(_) => Outcome::Unknown(Dull::Refused),
        End::Certificate(e) => certificate(e),
    }
}

fn certificate(e: &CertificateError) -> Outcome {
    use CertificateError::*;
    match e {
        NotValidForName | NotValidForNameContext { .. } => Outcome::Failed(Bad::Name),
        // the second: it names an issuer that did not sign it, or is shown by somebody without its key
        UnknownIssuer | BadSignature => Outcome::Failed(Bad::Issuer),
        // the plainest one made by hand signs itself and calls itself a root. No root signs such a one for a site. webpki
        // stops there, before it looks for an issuer, and rustls has no word of its own for it
        Other(e) if e.to_string() == "CaUsedAsEndEntity" => Outcome::Failed(Bad::Issuer),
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
            Ok(s) => shake(s, t.host, trust).await,
            Err(e) => Err(End::Proxy(e)),
        }
    };
    let end = tokio::time::timeout(wait, all).await;
    end.unwrap_or(Err(End::Late))
        .map_or_else(|e| outcome(&e), |()| Outcome::Pass)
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
/// further, only to say which no it is. It finds the clumsy swap. A proxy that knows this check can still get unknown,
/// by its dates as by silence.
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

// ---- the handshake ----

/// By hand, because the crate that does this for tokio is none of the bridge's own, and because an error of the
/// certificate is then the end at once, whatever the proxy does next.
async fn shake<S>(mut s: S, host: &'static str, trust: &Trust) -> Result<(), End>
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    fn cut<E>(_: E) -> End {
        End::Cut
    }
    let name = ServerName::try_from(host).map_err(cut)?;
    let mut c = ClientConnection::new(Arc::new(trust.config()), name).map_err(cut)?;
    // done only when the certificate, the site's signature and its last word are all found good
    while c.is_handshaking() {
        let mut out = vec![];
        while c.wants_write() {
            c.write_tls(&mut out).map_err(cut)?;
        }
        s.write_all(&out).await.map_err(cut)?;
        s.flush().await.map_err(cut)?;
        let mut b = [0; 4096];
        let n = s.read(&mut b).await.map_err(cut)?;
        let mut new = &b[..n];
        if new.is_empty() {
            return Err(End::Cut);
        }
        while !new.is_empty() {
            // nothing is taken after the other side said goodbye: without this the loop would never end
            if c.read_tls(&mut new).map_err(cut)? == 0 {
                return Err(End::Cut);
            }
            c.process_new_packets().map_err(|e| match e {
                Error::InvalidCertificate(e) => End::Certificate(e),
                _ => End::Cut,
            })?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::socks::testkit::{At, Does, FakeProxy, Manners};
    use super::*;
    use aws_lc_rs::rand::SystemRandom;
    use aws_lc_rs::signature::{EcdsaKeyPair, KeyPair, ECDSA_P256_SHA256_ASN1_SIGNING};
    use rustls::pki_types::PrivateKeyDer;
    use rustls::{ServerConfig, ServerConnection, StreamOwned};
    use std::io::{Read, Write};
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

    const SITE: Target = Target {
        host: "site.example",
        operator: "a test",
    };

    #[derive(Clone, Copy)]
    enum Acts {
        /// Does the handshake, and then not a word.
        Shakes,
        /// Hears the first words and goes.
        Leaves,
        /// Says something that is no TLS.
        Page,
        /// Hears the first words and is silent.
        Stalls,
    }

    /// One connection.
    fn site(cert: Vec<u8>, key: &Key, acts: Acts) -> SocketAddr {
        let provider = Arc::new(rustls::crypto::aws_lc_rs::default_provider());
        let key = PrivateKeyDer::Pkcs8(key.pkcs8.clone().into());
        let c = ServerConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()
            .unwrap()
            .with_no_client_auth()
            .with_single_cert(vec![cert.into()], key)
            .unwrap();
        let c = ServerConnection::new(Arc::new(c)).unwrap();
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = l.local_addr().unwrap();
        std::thread::spawn(move || {
            let (mut s, _) = l.accept().unwrap();
            let mut b = [0; 4096];
            if let Acts::Shakes = acts {
                let _ = StreamOwned::new(c, s).read(&mut b);
                return;
            }
            let _ = s.read(&mut b);
            match acts {
                Acts::Page => {
                    let _ = s.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nhi");
                }
                Acts::Stalls => while s.read(&mut b).is_ok_and(|n| n > 0) {},
                _ => {}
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

        async fn sees(&self, cert: Vec<u8>, acts: Acts, wait: Duration) -> Outcome {
            let m = Manners {
                leads_to: Some(site(cert, &self.key, acts)),
                ..Manners::default()
            };
            through(m, &self.trust, wait).await
        }

        async fn shown(&self, cert: Vec<u8>) -> Outcome {
            self.sees(cert, Acts::Shakes, LONG).await
        }
    }

    const LONG: Duration = Duration::from_secs(30);

    async fn through(m: Manners, trust: &Trust, wait: Duration) -> Outcome {
        let proxy = FakeProxy::start(m).await;
        let dial = async {
            let s = tokio::net::TcpStream::connect(proxy.addr).await.unwrap();
            socks::connect(s, None, SITE.to()).await
        };
        ask(dial, &SITE, trust, wait).await
    }

    const NAME: Outcome = Outcome::Failed(Bad::Name);
    const ISSUER: Outcome = Outcome::Failed(Bad::Issuer);

    #[tokio::test]
    async fn honest_passes() {
        let w = world();
        assert_eq!(w.shown(w.honest(SITE.host)).await, Outcome::Pass);
    }

    #[tokio::test]
    async fn a_certificate_made_on_the_spot_fails() {
        let w = world();
        let theirs = key();
        // by a root of their own, by themselves, and by one that borrows the name of a known root
        for issuer in ["Proxy", SITE.host, "Root"] {
            let made = cert(SITE.host, &w.key, issuer, &theirs, false);
            assert_eq!(w.shown(made).await, ISSUER, "{issuer}");
        }
        // the plainest: signed by itself, and calling itself a root
        let made = cert(SITE.host, &w.key, SITE.host, &w.key, true);
        assert_eq!(w.shown(made).await, ISSUER);
        // what the bridge itself trusts does not include the test's root
        let honest = w.honest(SITE.host);
        let mut own = Trust::own();
        own.clock = Arc::new(Clock(JUNE_2026));
        let own = World { trust: own, ..w };
        assert_eq!(own.shown(honest).await, ISSUER);
    }

    #[tokio::test]
    async fn a_valid_certificate_for_another_name_fails() {
        let w = world();
        for name in ["other.example", "example", "a.site.example"] {
            assert_eq!(w.shown(w.honest(name)).await, NAME, "{name}");
        }
    }

    #[tokio::test]
    async fn an_expired_one_is_unknown() {
        let mut w = world();
        w.trust.clock = Arc::new(Clock(JUNE_2026 + YEAR));
        let r = w.shown(w.honest(SITE.host)).await;
        assert_eq!(r, Outcome::Unknown(Dull::Dates));
    }

    #[tokio::test]
    async fn a_not_yet_valid_one_is_unknown() {
        let mut w = world();
        w.trust.clock = Arc::new(Clock(JUNE_2026 - YEAR));
        let r = w.shown(w.honest(SITE.host)).await;
        assert_eq!(r, Outcome::Unknown(Dull::Dates));
    }

    /// The dates are looked at first, so they would hide the rest.
    #[tokio::test]
    async fn wrong_dates_alone_hide_no_swap() {
        let mut w = world();
        for now in [JUNE_2026 - YEAR, JUNE_2026 + YEAR] {
            w.trust.clock = Arc::new(Clock(now));
            let made = cert(SITE.host, &w.key, "Proxy", &key(), false);
            assert_eq!(w.shown(made).await, ISSUER);
            let made = cert(SITE.host, &w.key, SITE.host, &w.key, true);
            assert_eq!(w.shown(made).await, ISSUER);
            assert_eq!(w.shown(w.honest("other.example")).await, NAME);
        }
    }

    #[tokio::test]
    async fn a_stall_is_unknown() {
        let w = world();
        let short = Duration::from_millis(700);
        let r = w.sees(w.honest(SITE.host), Acts::Stalls, short).await;
        assert_eq!(r, Outcome::Unknown(Dull::NoAnswer));
    }

    #[tokio::test]
    async fn a_refused_connect_is_unknown() {
        let r = through(Manners::default(), &world().trust, LONG).await;
        assert_eq!(r, Outcome::Unknown(Dull::Refused));
    }

    #[tokio::test]
    async fn cut_before_the_handshake_ends_is_unknown() {
        let w = world();
        // the second: a page of the proxy's own where TLS should be
        for acts in [Acts::Leaves, Acts::Page] {
            let r = w.sees(w.honest(SITE.host), acts, LONG).await;
            assert_eq!(r, Outcome::Unknown(Dull::Cut));
        }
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

    /// The whole table. Failed is only another name and an unknown issuer.
    #[test]
    fn what_each_end_means() {
        use CertificateError as C;
        use Outcome::Unknown;
        let other = |e| C::Other(rustls::OtherError(Arc::new(std::io::Error::other(e))));
        for (end, want) in [
            (End::Proxy(SocksErr::NotSocks5), Unknown(Dull::Refused)),
            (End::Proxy(SocksErr::NeedsLogin), Unknown(Dull::Refused)),
            (End::Proxy(SocksErr::Refused), Unknown(Dull::Refused)),
            (End::Proxy(SocksErr::Reply(5)), Unknown(Dull::Refused)),
            (End::Proxy(SocksErr::Unsendable), Unknown(Dull::Refused)),
            (End::Proxy(SocksErr::Silent), Unknown(Dull::NoAnswer)),
            (End::Proxy(SocksErr::Cut), Unknown(Dull::Cut)),
            (End::Late, Unknown(Dull::NoAnswer)),
            (End::Cut, Unknown(Dull::Cut)),
            (End::Certificate(C::NotValidForName), NAME),
            (End::Certificate(C::UnknownIssuer), ISSUER),
            (End::Certificate(C::BadSignature), ISSUER),
            (End::Certificate(other("CaUsedAsEndEntity")), ISSUER),
            (
                End::Certificate(other("NameConstraintViolation")),
                Unknown(Dull::Certificate),
            ),
            (End::Certificate(C::Expired), Unknown(Dull::Dates)),
            (End::Certificate(C::NotValidYet), Unknown(Dull::Dates)),
            (End::Certificate(C::BadEncoding), Unknown(Dull::Certificate)),
            (End::Certificate(C::Revoked), Unknown(Dull::Certificate)),
            (
                End::Certificate(C::UnhandledCriticalExtension),
                Unknown(Dull::Certificate),
            ),
        ] {
            assert_eq!(outcome(&end), want, "{end:?}");
        }
    }

    #[test]
    fn the_table_can_be_asked() {
        // with one alone no proxy could ever be written down
        assert!(TARGETS.len() >= 2);
        let mut who: Vec<_> = TARGETS.iter().map(|t| t.operator).collect();
        who.sort();
        who.dedup();
        assert_eq!(who.len(), TARGETS.len(), "two rows of one operator");
        for t in TARGETS {
            assert!(ServerName::try_from(t.host).is_ok(), "{}", t.host);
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
