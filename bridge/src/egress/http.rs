// The only maker of an HTTP client for torrents and plugins, and of the TLS every client of the bridge uses.

use reqwest::dns::{Name, Resolve, Resolving};
use std::net::SocketAddr;
use std::sync::{Arc, OnceLock};

/// reqwest's resolver for every name we did not pin: refuse.
pub struct NoDns;

impl Resolve for NoDns {
    fn resolve(&self, _: Name) -> Resolving {
        Box::pin(async { Err("name resolution is pinned by the bridge".into()) })
    }
}

/// rustls with the bundled Mozilla roots (webpki-roots): the platform verifier needs a Java
/// runtime on Android, which Termux does not have.
pub fn tls() -> rustls::ClientConfig {
    static CFG: OnceLock<rustls::ClientConfig> = OnceLock::new();
    CFG.get_or_init(|| {
        let roots = rustls::RootCertStore {
            roots: webpki_roots::TLS_SERVER_ROOTS.to_vec(),
        };
        let mut c = rustls::ClientConfig::builder_with_provider(Arc::new(
            rustls::crypto::aws_lc_rs::default_provider(),
        ))
        .with_safe_default_protocol_versions()
        .expect("aws-lc-rs supports the default TLS versions")
        .with_root_certificates(roots)
        .with_no_client_auth();
        c.alpn_protocols = vec![b"http/1.1".to_vec()];
        c
    })
    .clone()
}

/// For one exchange: pinned to `addrs` when the host is a name, no proxy, no redirects of its own, nothing kept open.
pub fn client(name: Option<&str>, addrs: &[SocketAddr]) -> Result<reqwest::Client, String> {
    let mut b = plain();
    if let Some(n) = name {
        b = b.resolve_to_addrs(n, addrs);
    }
    made(b)
}

/// The same through the proxy at `url` (`proxied::url`), and by nothing else. It gets the names as names: the resolver
/// here refuses all of them.
pub fn client_through(url: &str) -> Result<reqwest::Client, String> {
    // the error could hold the login
    let p = reqwest::Proxy::all(url).map_err(|_| "could not set up the HTTP client")?;
    made(plain().proxy(p))
}

fn plain() -> reqwest::ClientBuilder {
    reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .referer(false)
        .http1_only()
        .pool_max_idle_per_host(0)
        .tls_backend_preconfigured(tls())
        .dns_resolver(NoDns)
}

fn made(b: reqwest::ClientBuilder) -> Result<reqwest::Client, String> {
    b.build()
        .map_err(|_| "could not set up the HTTP client".into())
}

/// For a device at home (`ssdp.rs`), whose address is written in the URL. The gate holds no traffic to one's own devices.
pub fn own_client() -> Result<reqwest::Client, String> {
    client(None, &[])
}
