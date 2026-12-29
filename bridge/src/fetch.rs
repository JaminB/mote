//! `POST /fetch`: carries out one outbound HTTP exchange under the rules in `netguard.rs`.
//!
//! Every hop (the first request and each redirect) is checked from scratch: the URL, then the
//! addresses its host resolves to. The connection is pinned to exactly those checked addresses
//! (reqwest's per-name override) and reqwest's own resolver refuses every name, so nothing is
//! ever resolved a second time between the check and the connect (DNS rebinding). One client
//! per hop: no connection reuse, no cookie jar, no proxy, no redirects of its own.

use crate::egress::{Gate, GateErr, Purpose};
use crate::netguard::{
    addrs_ok, check_url, headers_after_redirect, host_matches, local_or_on_link, redirect, Block,
    Dest, FetchReq, Method, Scope, MAX_REDIRECTS,
};
use reqwest::{
    header::{HeaderName, HeaderValue, CONTENT_TYPE, LOCATION},
    Url,
};
use std::{
    net::SocketAddr,
    sync::{Arc, OnceLock},
};

#[derive(Debug, PartialEq, Eq)]
pub enum FetchErr {
    /// 403 (or 400 for a URL that is not one), with the rule that refused it.
    Blocked(Block),
    /// 502: could not resolve, connect, finish TLS, or speak HTTP with the upstream.
    Upstream(String),
    /// 504: the whole exchange took longer than `timeoutMs`.
    Timeout(u64),
    /// 429: too many name lookups still running (see `lookup`).
    Busy,
}

#[derive(Debug)]
pub struct Outcome {
    pub status: u16,
    pub url: String,
    pub content_type: Option<String>,
    pub body: Vec<u8>,
    pub truncated: bool,
}

/// Resolve (when the host is a name) and check every address.
async fn destination(
    url: &Url,
    scope: &Scope,
    gate: &Gate,
    who: Purpose,
) -> Result<(Option<String>, Vec<SocketAddr>), FetchErr> {
    let (name, addrs) = match check_url(url, scope).map_err(FetchErr::Blocked)? {
        Dest::Addr(a) => (None, vec![a]),
        Dest::Name(host, port) => {
            // the proxy looks it up, and its network is not this one
            if gate.names_at_proxy(who) {
                return match crate::netguard::public_name(&host) {
                    true => Ok((Some(host), vec![])),
                    false => Err(FetchErr::Blocked(Block::Resolves)),
                };
            }
            let addrs = lookup(&host, port, gate, who).await?;
            addrs_ok(&host, &addrs, scope).map_err(FetchErr::Blocked)?;
            (Some(host), addrs)
        }
    };
    if matches!(scope, Scope::Public)
        && addrs
            .iter()
            .any(|a| local_or_on_link(a.ip(), crate::tickets::local_ip_toward(*a)))
    {
        return Err(FetchErr::Blocked(match name {
            Some(_) => Block::Resolves,
            None => Block::Local,
        }));
    }
    Ok((name, addrs))
}

/// At most this many OS name lookups at once, across all fetches.
const MAX_LOOKUPS: usize = 8;

/// The OS lookup runs on a thread that nothing can cancel (`names`). The thread has the permit, so
/// a fetch that times out still counts against `MAX_LOOKUPS` until its lookup has ended. A name that does not resolve gets the same
/// answer as one that resolves somewhere refused.
async fn lookup(
    host: &str,
    port: u16,
    gate: &Gate,
    who: Purpose,
) -> Result<Vec<SocketAddr>, FetchErr> {
    static SLOTS: OnceLock<Arc<tokio::sync::Semaphore>> = OnceLock::new();
    let permit = SLOTS
        .get_or_init(|| Arc::new(tokio::sync::Semaphore::new(MAX_LOOKUPS)))
        .clone()
        .try_acquire_owned()
        .map_err(|_| FetchErr::Busy)?;
    gate.lookup(permit, host, port, who)
        .await
        .map_err(|e| match e {
            GateErr::Io(_) => FetchErr::Blocked(Block::Resolves),
            _ => stopped(e),
        })
}

/// What a request is told that the gate refused or ended. Never which way there is.
pub const STOPPED: &str = "torrent traffic and plugin requests are stopped in the bridge";

fn stopped(e: GateErr) -> FetchErr {
    FetchErr::Upstream(match e {
        GateErr::Setup(m) => m,
        _ => STOPPED.into(),
    })
}

fn upstream(e: &reqwest::Error) -> FetchErr {
    // reqwest's text can carry the address it connected to: never echo it.
    FetchErr::Upstream(
        if e.is_connect() {
            "could not connect to the upstream (connection refused, unreachable or TLS failure)"
        } else if e.is_body() || e.is_decode() {
            "the upstream body could not be read"
        } else {
            "upstream protocol error"
        }
        .into(),
    )
}

/// One exchange by the way the gate has now; it ends when that changes. A plugin's request to a device at home that was
/// found here (`Scope::Lan`) is the owner's own traffic, which the gate does not hold.
pub async fn run(req: FetchReq, scope: Scope, gate: &Gate) -> Result<Outcome, FetchErr> {
    let who = match scope {
        Scope::Lan(_) => Purpose::Own,
        _ => Purpose::Plugin,
    };
    let ms = req.timeout.as_millis() as u64;
    let all = tokio::time::timeout(req.timeout, exchange(req, scope, gate, who));
    match gate.run(who, all).await {
        Ok(Ok(r)) => r,
        Ok(Err(_)) => Err(FetchErr::Timeout(ms)),
        Err(e) => Err(stopped(e)),
    }
}

async fn exchange(
    req: FetchReq,
    scope: Scope,
    gate: &Gate,
    who: Purpose,
) -> Result<Outcome, FetchErr> {
    let mut url = req.url;
    url.set_fragment(None);
    let mut method = req.method;
    let mut headers = req.headers;
    let mut body = req.body;
    let mut hops = 0;
    let hosts = req.hosts;
    if let Some(h) = &hosts {
        if !host_matches(&url, h) {
            return Err(FetchErr::Blocked(Block::Hosts));
        }
    }
    loop {
        let (name, addrs) = destination(&url, &scope, gate, who).await?;
        let c = gate.http(who, name.as_deref(), &addrs).map_err(stopped)?;
        let m = reqwest::Method::from_bytes(method.as_str().as_bytes()).expect("fixed methods");
        let mut rb = c.request(m, url.clone());
        for (k, v) in &headers {
            if let (Ok(k), Ok(v)) = (
                HeaderName::try_from(k.as_str()),
                HeaderValue::try_from(v.as_str()),
            ) {
                rb = rb.header(k, v);
            }
        }
        if let Some(b) = &body {
            rb = rb.body(b.clone());
        }
        let mut res = rb.send().await.map_err(|e| upstream(&e))?;
        gate.sent(who, &res).map_err(stopped)?;
        let status = res.status().as_u16();
        if hops < MAX_REDIRECTS {
            let loc = res.headers().get(LOCATION).and_then(|v| v.to_str().ok());
            if let Some(h) = redirect(status, loc, &url, method, body.is_some()) {
                // Checked before anything is resolved or requested for the next hop.
                if hosts.as_ref().is_some_and(|p| !host_matches(&h.url, p)) {
                    return Err(FetchErr::Blocked(Block::HostsRedirect));
                }
                headers = headers_after_redirect(&headers, h.cross_origin, h.keep_body);
                if !h.keep_body {
                    body = None;
                }
                url = h.url;
                method = h.method;
                hops += 1;
                continue;
            }
        }
        let content_type = res
            .headers()
            .get(CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .map(str::to_string);
        let cap = req.max_bytes as usize;
        let mut out = Vec::new();
        let mut truncated = false;
        if method != Method::Head {
            while let Some(chunk) = res.chunk().await.map_err(|e| upstream(&e))? {
                let room = cap - out.len();
                if chunk.len() > room {
                    out.extend_from_slice(&chunk[..room]);
                    truncated = true;
                    break;
                }
                out.extend_from_slice(&chunk);
            }
        }
        return Ok(Outcome {
            status,
            url: url.to_string(),
            content_type,
            body: out,
            truncated,
        });
    }
}

/// One download for the bridge's own update (`update.rs`): GET only, https only, every hop's host
/// on `hosts` (checked before anything is resolved), resolved and pinned like `/fetch`, at most
/// `max` bytes, the whole exchange within `total` and no `stall` without a byte. `sink` hears the
/// bytes so far and the length the server announced (0 when it did not). Anything but a final 200
/// is an error. The messages never carry an address. The bridge's own upkeep, which the gate does not hold.
#[allow(clippy::too_many_arguments)] // each named where it is called
pub async fn get_capped(
    url: &str,
    hosts: &[&str],
    max: u64,
    total: std::time::Duration,
    stall: std::time::Duration,
    scope: Scope,
    gate: &Gate,
    sink: &mut (dyn FnMut(u64, u64) + Send),
) -> Result<Vec<u8>, String> {
    match tokio::time::timeout(
        total,
        get_capped_inner(url, hosts, max, stall, scope, gate, None, sink),
    )
    .await
    {
        Ok(Ok(Got::Fresh { body, .. })) => Ok(body),
        Ok(Ok(Got::Same)) => Err("the host answered 304".into()),
        Ok(Err(e)) => Err(e),
        Err(_) => Err("the download took too long".into()),
    }
}

/// What a conditional download (`get_capped_if`) brought.
#[derive(Debug, PartialEq, Eq)]
pub enum Got {
    /// `304 Not Modified`: what the caller holds under that ETag is still current.
    Same,
    /// A `200`, with its `ETag` header as sent (unchecked: the caller checks it).
    Fresh { body: Vec<u8>, etag: Option<String> },
}

/// `get_capped` with `If-None-Match: <etag>` when one is given (the tracker list, `tracklist.rs`):
/// a `304` answer to it is `Got::Same`, a `200` the body and its `ETag`. Every other rule as
/// `get_capped`.
#[allow(clippy::too_many_arguments)]
pub async fn get_capped_if(
    url: &str,
    hosts: &[&str],
    max: u64,
    total: std::time::Duration,
    stall: std::time::Duration,
    scope: Scope,
    gate: &Gate,
    etag: Option<&str>,
) -> Result<Got, String> {
    match tokio::time::timeout(
        total,
        get_capped_inner(url, hosts, max, stall, scope, gate, etag, &mut |_, _| {}),
    )
    .await
    {
        Ok(r) => r,
        Err(_) => Err("the download took too long".into()),
    }
}

#[allow(clippy::too_many_arguments)]
async fn get_capped_inner(
    url: &str,
    hosts: &[&str],
    max: u64,
    stall: std::time::Duration,
    scope: Scope,
    gate: &Gate,
    etag: Option<&str>,
    sink: &mut (dyn FnMut(u64, u64) + Send),
) -> Result<Got, String> {
    let hosts: Vec<String> = hosts.iter().map(|h| h.to_string()).collect();
    let mut url = Url::parse(url).map_err(|_| "bad URL".to_string())?;
    let if_none = etag.and_then(|e| HeaderValue::from_str(e).ok());
    let mut hops = 0;
    loop {
        #[cfg(test)]
        let https_only = !matches!(scope, Scope::TestLoopback);
        #[cfg(not(test))]
        let https_only = true;
        if https_only && url.scheme() != "https" {
            return Err("not an https address".into());
        }
        if !host_matches(&url, &hosts) {
            return Err("an address outside the allowed hosts".into());
        }
        let (name, addrs) = destination(&url, &scope, gate, Purpose::Upkeep)
            .await
            .map_err(|_| "could not reach the host".to_string())?;
        let c = gate
            .http(Purpose::Upkeep, name.as_deref(), &addrs)
            .map_err(|_| "no HTTP client".to_string())?;
        let mut rb = c.get(url.clone()).header(
            reqwest::header::USER_AGENT,
            crate::netguard::DEFAULT_USER_AGENT,
        );
        if let Some(v) = &if_none {
            rb = rb.header(reqwest::header::IF_NONE_MATCH, v.clone());
        }
        let mut res = tokio::time::timeout(stall, rb.send())
            .await
            .map_err(|_| "no answer in time".to_string())?
            .map_err(|_| "could not reach the host".to_string())?;
        let status = res.status().as_u16();
        let loc = res.headers().get(LOCATION).and_then(|v| v.to_str().ok());
        if let Some(h) = redirect(status, loc, &url, Method::Get, false) {
            hops += 1;
            if hops > MAX_REDIRECTS {
                return Err("too many redirects".into());
            }
            url = h.url;
            continue;
        }
        if status == 304 && if_none.is_some() {
            return Ok(Got::Same);
        }
        if status != 200 {
            return Err(format!("the host answered {status}"));
        }
        let tag = res
            .headers()
            .get(reqwest::header::ETAG)
            .and_then(|v| v.to_str().ok())
            .map(str::to_string);
        let announced = res.content_length().unwrap_or(0);
        if announced > max {
            return Err("larger than allowed".into());
        }
        let mut out: Vec<u8> = Vec::new();
        loop {
            let chunk = tokio::time::timeout(stall, res.chunk())
                .await
                .map_err(|_| "the download stalled".to_string())?
                .map_err(|_| "the download broke off".to_string())?;
            let Some(chunk) = chunk else { break };
            if out.len() as u64 + chunk.len() as u64 > max {
                return Err("larger than allowed".into());
            }
            out.extend_from_slice(&chunk);
            sink(out.len() as u64, announced);
        }
        return Ok(Got::Fresh {
            body: out,
            etag: tag,
        });
    }
}

#[cfg(test)]
pub mod testserver {
    //! A tiny HTTP/1.1 server on 127.0.0.1 for in-process tests.
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::TcpListener,
    };

    /// A one-request-per-connection HTTP server: `route` maps the request head to a response.
    pub async fn server(route: fn(&str, u16) -> Vec<u8>) -> u16 {
        let l = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = l.local_addr().unwrap().port();
        tokio::spawn(async move {
            loop {
                let Ok((mut s, _)) = l.accept().await else {
                    return;
                };
                tokio::spawn(async move {
                    let mut buf = vec![0u8; 65536];
                    let mut n = 0;
                    loop {
                        let Ok(k) = s.read(&mut buf[n..]).await else {
                            return;
                        };
                        if k == 0 {
                            return;
                        }
                        n += k;
                        let text = String::from_utf8_lossy(&buf[..n]).to_string();
                        if let Some(end) = text.find("\r\n\r\n") {
                            let len = text
                                .lines()
                                .find_map(|l| {
                                    l.to_ascii_lowercase()
                                        .strip_prefix("content-length:")
                                        .map(|v| v.trim().parse::<usize>().unwrap_or(0))
                                })
                                .unwrap_or(0);
                            if n >= end + 4 + len {
                                if text.starts_with("GET /slow ") {
                                    tokio::time::sleep(std::time::Duration::from_millis(600)).await;
                                }
                                let _ = s.write_all(&route(&text, port)).await;
                                return;
                            }
                        }
                    }
                });
            }
        });
        port
    }

    pub fn resp(status: &str, extra: &str, body: &[u8]) -> Vec<u8> {
        let mut v = format!(
            "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n{extra}\r\n",
            body.len()
        )
        .into_bytes();
        v.extend_from_slice(body);
        v
    }
}

#[cfg(test)]
mod tests {
    //! In-process exchanges with a 127.0.0.1 server. They use `Scope::TestLoopback`, which
    //! exists only under `cfg(test)`: a release build has no way to reach loopback.
    use super::testserver::{resp, server};
    use super::*;
    use crate::netguard::parse_request;

    fn routes(head: &str, port: u16) -> Vec<u8> {
        let first = head.lines().next().unwrap_or("");
        let path = first.split(' ').nth(1).unwrap_or("");
        match path {
            "/hello" => resp("200 OK", "Content-Type: text/html\r\n", b"<p>hi</p>"),
            "/echo" => resp("200 OK", "Content-Type: text/plain\r\n", head.as_bytes()),
            "/big" => resp("200 OK", "", &vec![b'x'; 10_000]),
            "/missing" => resp("404 Not Found", "", b"nope"),
            "/to-hello" => resp("302 Found", "Location: /hello\r\n", b""),
            "/to-other-origin" => resp(
                "307 Temporary Redirect",
                &format!("Location: http://localhost:{port}/echo\r\n"),
                b"",
            ),
            "/to-same-307" => resp("307 Temporary Redirect", "Location: /echo\r\n", b""),
            "/to-private" => resp("302 Found", "Location: http://192.168.1.1/\r\n", b""),
            "/to-home" => resp("302 Found", "Location: http://nas.local/\r\n", b""),
            "/loop" => resp("302 Found", "Location: /loop\r\n", b""),
            "/gzip" => {
                use std::io::Write;
                let mut e =
                    flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
                e.write_all(&vec![b'z'; 5000]).unwrap();
                resp("200 OK", "Content-Encoding: gzip\r\n", &e.finish().unwrap())
            }
            "/slow" => resp("200 OK", "", b"late"),
            _ => resp("500 Internal Server Error", "", b""),
        }
    }

    fn open() -> Gate {
        Gate::direct(&Default::default())
    }

    async fn go(port: u16, json: String) -> Result<Outcome, FetchErr> {
        let r = parse_request(json.replace("PORT", &port.to_string()).as_bytes()).unwrap();
        run(r, Scope::TestLoopback, &open()).await
    }

    #[tokio::test]
    async fn get_returns_body_status_type_and_final_url() {
        let p = server(routes).await;
        let o = go(p, r#"{"url":"http://127.0.0.1:PORT/hello"}"#.into())
            .await
            .unwrap();
        assert_eq!(o.status, 200);
        assert_eq!(o.body, b"<p>hi</p>");
        assert_eq!(o.content_type.as_deref(), Some("text/html"));
        assert!(!o.truncated);
        let o = go(p, r#"{"url":"http://127.0.0.1:PORT/missing"}"#.into())
            .await
            .unwrap();
        assert_eq!(
            (o.status, o.body.as_slice()),
            (404, &b"nope"[..]),
            "upstream status passes through"
        );
    }

    use crate::egress::testkit::{FakeProxy, Heard, Manners};

    /// A proxy that leads everything to the server at `port`.
    async fn proxy(port: u16) -> FakeProxy {
        FakeProxy::start(Manners {
            leads_to: Some(([127, 0, 0, 1], port).into()),
            ..Default::default()
        })
        .await
    }

    fn behind(f: &FakeProxy) -> Gate {
        Gate::behind(f.addr, None, &Default::default())
    }

    async fn through(g: &Gate, url: &str) -> Result<Outcome, FetchErr> {
        let r = parse_request(format!(r#"{{"url":"{url}"}}"#).as_bytes()).unwrap();
        run(r, Scope::Public, g).await
    }

    /// The names of `.example` have no address anywhere, so a lookup here could only fail.
    #[tokio::test]
    async fn the_proxy_is_asked_by_name() {
        let f = proxy(server(routes).await).await;
        let o = through(&behind(&f), "http://media.example/to-hello").await;
        let o = o.unwrap();
        assert_eq!(
            (o.body.as_slice(), o.url.as_str()),
            (&b"<p>hi</p>"[..], "http://media.example/hello")
        );
        let asked = Heard::ToName(1, "media.example".into(), 80);
        let heard = f.heard();
        assert_eq!(heard.iter().filter(|h| **h == asked).count(), 2);
        assert_eq!(heard.len(), 4, "{heard:?}");
    }

    #[tokio::test]
    async fn a_private_literal_is_refused_before_the_proxy_hears() {
        let f = proxy(server(routes).await).await;
        let g = behind(&f);
        for host in [
            "192.168.1.1",
            "127.0.0.1",
            "2130706433",
            "0x7f.1",
            "[::1]",
            "[fe80::1]",
            "localhost",
            "a.localhost",
            "nas",
            "nas.local",
            "router.home.arpa.",
        ] {
            let got = through(&g, &format!("http://{host}/hello")).await;
            assert!(matches!(got, Err(FetchErr::Blocked(_))), "{host}");
        }
        assert!(f.heard().is_empty());
    }

    #[tokio::test]
    async fn a_redirect_to_a_private_literal_is_refused() {
        let f = proxy(server(routes).await).await;
        let g = behind(&f);
        for path in ["to-private", "to-home"] {
            let got = through(&g, &format!("http://media.example/{path}")).await;
            assert!(matches!(got, Err(FetchErr::Blocked(_))), "{path}");
        }
        assert_eq!(f.heard().len(), 4, "the first hop of each");
    }

    #[tokio::test]
    async fn proxy_down_nothing_goes_direct() {
        let p = server(routes).await;
        let f = proxy(p).await;
        let (g, at) = (behind(&f), f.addr);
        let go = async || {
            let url = format!(r#"{{"url":"http://127.0.0.1:{p}/hello"}}"#);
            run(
                parse_request(url.as_bytes()).unwrap(),
                Scope::TestLoopback,
                &g,
            )
            .await
        };
        assert!(go().await.is_ok());
        assert_eq!(
            f.heard().last(),
            Some(&Heard::ToAddr(1, ([127, 0, 0, 1], p).into()))
        );
        // gone, and the watch has not seen it yet
        drop(f);
        while tokio::net::TcpStream::connect(at).await.is_ok() {
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
        assert!(matches!(go().await, Err(FetchErr::Upstream(_))));
        g.proxy_down();
        assert!(matches!(go().await, Err(FetchErr::Upstream(m)) if m == STOPPED));
    }

    #[tokio::test]
    async fn a_wrong_login_is_not_in_the_error() {
        let f = FakeProxy::start(Manners {
            login: Some(("Tt-user-7", "another")),
            ..Default::default()
        })
        .await;
        let g = Gate::behind(
            f.addr,
            Some(("Tt-user-7", "Tt-pass-7")),
            &Default::default(),
        );
        let Err(FetchErr::Upstream(m)) = through(&g, "http://media.example/").await else {
            panic!("it got through")
        };
        assert!(!m.contains("Tt-") && !m.contains("127."), "{m}");
        assert!(f.heard().len() >= 2);
    }

    /// A renderer at home is the owner's own traffic, and the update and the tracker list come from their own hosts.
    #[tokio::test]
    async fn own_and_upkeep_requests_do_not_use_it() {
        let p = server(routes).await;
        let f = proxy(p).await;
        let g = behind(&f);
        for who in [Purpose::Own, Purpose::Upkeep] {
            let at = SocketAddr::from(([127, 0, 0, 1], p));
            let c = g.http(who, Some("localhost"), &[at]).unwrap();
            let r = c.get(format!("http://localhost:{p}/hello")).send().await;
            assert_eq!(r.unwrap().status(), 200);
        }
        assert!(f.heard().is_empty());
    }

    #[tokio::test]
    async fn only_allowlisted_headers_reach_upstream() {
        let p = server(routes).await;
        let o = go(p, r#"{"url":"http://127.0.0.1:PORT/echo","headers":{"Accept":"x/y","Cookie":"c=1","Authorization":"Bearer t","Referer":"http://r"}}"#.into())
            .await
            .unwrap();
        let head = String::from_utf8(o.body).unwrap().to_ascii_lowercase();
        assert!(head.contains("accept: x/y"));
        assert!(head.contains("user-agent: mozilla/5.0 (compatible; mote-bridge)"));
        assert!(!head.contains("cookie"));
        assert!(!head.contains("authorization"));
        assert!(!head.contains("referer"));
    }

    #[tokio::test]
    async fn post_sends_body_and_head_reads_none() {
        let p = server(routes).await;
        let o = go(p, r#"{"url":"http://127.0.0.1:PORT/echo","method":"POST","body":"q=1","headers":{"Content-Type":"application/x-www-form-urlencoded"}}"#.into())
            .await
            .unwrap();
        let head = String::from_utf8(o.body).unwrap();
        assert!(head.starts_with("POST /echo"));
        assert!(head.ends_with("q=1"));
        let o = go(
            p,
            r#"{"url":"http://127.0.0.1:PORT/hello","method":"HEAD"}"#.into(),
        )
        .await
        .unwrap();
        assert_eq!(o.status, 200);
        assert!(o.body.is_empty());
    }

    #[tokio::test]
    async fn body_is_capped_and_marked_truncated() {
        let p = server(routes).await;
        let o = go(
            p,
            r#"{"url":"http://127.0.0.1:PORT/big","maxBytes":1000}"#.into(),
        )
        .await
        .unwrap();
        assert_eq!(o.body.len(), 1000);
        assert!(o.truncated);
        let o = go(
            p,
            r#"{"url":"http://127.0.0.1:PORT/big","maxBytes":10000}"#.into(),
        )
        .await
        .unwrap();
        assert_eq!(o.body.len(), 10000);
        assert!(!o.truncated, "exactly at the cap is not truncated");
    }

    #[tokio::test]
    async fn gzip_is_decompressed_and_the_cap_counts_decompressed_bytes() {
        let p = server(routes).await;
        let o = go(p, r#"{"url":"http://127.0.0.1:PORT/gzip"}"#.into())
            .await
            .unwrap();
        assert_eq!(o.body, vec![b'z'; 5000]);
        let o = go(
            p,
            r#"{"url":"http://127.0.0.1:PORT/gzip","maxBytes":100}"#.into(),
        )
        .await
        .unwrap();
        assert_eq!(o.body.len(), 100);
        assert!(o.truncated);
    }

    #[tokio::test]
    async fn redirects_are_followed_and_rechecked() {
        let p = server(routes).await;
        let o = go(p, r#"{"url":"http://127.0.0.1:PORT/to-hello"}"#.into())
            .await
            .unwrap();
        assert_eq!(o.body, b"<p>hi</p>");
        assert_eq!(o.url, format!("http://127.0.0.1:{p}/hello"));
        // A hop to a private address is refused even though the first hop was allowed.
        let e = go(p, r#"{"url":"http://127.0.0.1:PORT/to-private"}"#.into())
            .await
            .unwrap_err();
        assert_eq!(e, FetchErr::Blocked(Block::Address));
        // At most 5 hops: the sixth 3xx is handed back as is.
        let o = go(p, r#"{"url":"http://127.0.0.1:PORT/loop"}"#.into())
            .await
            .unwrap();
        assert_eq!(o.status, 302);
    }

    #[tokio::test]
    async fn body_never_crosses_origins() {
        let p = server(routes).await;
        // 307 to another origin with a body: handed back, not followed.
        let o = go(
            p,
            r#"{"url":"http://127.0.0.1:PORT/to-other-origin","method":"POST","body":"secret"}"#
                .into(),
        )
        .await
        .unwrap();
        assert_eq!(o.status, 307);
        // Same origin 307 keeps method and body.
        let o = go(
            p,
            r#"{"url":"http://127.0.0.1:PORT/to-same-307","method":"POST","body":"keep"}"#.into(),
        )
        .await
        .unwrap();
        let head = String::from_utf8(o.body).unwrap();
        assert!(head.starts_with("POST /echo") && head.ends_with("keep"));
    }

    #[tokio::test]
    async fn redirect_to_a_name_is_resolved_and_checked_again() {
        let p = server(routes).await;
        // `localhost` resolves to loopback; in TestLoopback scope that is allowed, so the hop is
        // followed through the pinned resolver; with GET there is no body to protect.
        let o = go(
            p,
            r#"{"url":"http://127.0.0.1:PORT/to-other-origin","headers":{"Range":"bytes=0-"}}"#
                .into(),
        )
        .await
        .unwrap();
        assert_eq!(o.status, 200);
        let head = String::from_utf8(o.body).unwrap().to_ascii_lowercase();
        assert!(head.contains(&format!("host: localhost:{p}")));
        assert!(
            !head.contains("range:"),
            "only cross-origin-safe headers follow"
        );
    }

    #[tokio::test]
    async fn public_scope_refuses_loopback_and_localhost() {
        let p = server(routes).await;
        let r =
            parse_request(format!(r#"{{"url":"http://127.0.0.1:{p}/hello"}}"#).as_bytes()).unwrap();
        assert_eq!(
            run(r, Scope::Public, &open()).await.unwrap_err(),
            FetchErr::Blocked(Block::Address)
        );
        let r =
            parse_request(format!(r#"{{"url":"http://localhost:{p}/hello"}}"#).as_bytes()).unwrap();
        assert_eq!(
            run(r, Scope::Public, &open()).await.unwrap_err(),
            FetchErr::Blocked(Block::Resolves)
        );
    }

    static OTHER_PORT: std::sync::atomic::AtomicU16 = std::sync::atomic::AtomicU16::new(0);
    static OTHER_HITS: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

    fn bouncer(head: &str, port: u16) -> Vec<u8> {
        let other = OTHER_PORT.load(std::sync::atomic::Ordering::SeqCst);
        let path = head.split(' ').nth(1).unwrap_or("");
        match path {
            "/to-ip" => resp(
                "302 Found",
                &format!("Location: http://127.0.0.1:{other}/\r\n"),
                b"",
            ),
            "/to-name" => resp(
                "302 Found",
                &format!("Location: http://other.example:{other}/\r\n"),
                b"",
            ),
            "/to-self" => resp(
                "302 Found",
                &format!("Location: http://localhost:{port}/ok\r\n"),
                b"",
            ),
            "/ok" => resp("200 OK", "", b"ok"),
            _ => resp("404 Not Found", "", b""),
        }
    }

    fn other(_: &str, _: u16) -> Vec<u8> {
        OTHER_HITS.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        resp("200 OK", "", b"should never be read")
    }

    #[tokio::test]
    async fn hosts_bound_the_request_and_every_redirect() {
        let o = server(other).await;
        OTHER_PORT.store(o, std::sync::atomic::Ordering::SeqCst);
        let p = server(bouncer).await;
        let req = |path: &str, hosts: &str| {
            parse_request(
                format!(r#"{{"url":"http://localhost:{p}{path}","hosts":{hosts}}}"#).as_bytes(),
            )
            .unwrap()
        };
        // Allowed host, redirect to the same allowed host: followed.
        let r = run(
            req("/to-self", r#"["localhost"]"#),
            Scope::TestLoopback,
            &open(),
        )
        .await
        .unwrap();
        assert_eq!(r.body, b"ok");
        // Redirect to an IP literal or an unlisted name: refused before it is resolved or requested.
        for path in ["/to-ip", "/to-name"] {
            let e = run(req(path, r#"["localhost"]"#), Scope::TestLoopback, &open())
                .await
                .unwrap_err();
            assert_eq!(e, FetchErr::Blocked(Block::HostsRedirect), "{path}");
        }
        // The initial URL must match too.
        let e = run(
            req("/ok", r#"["*.localhost"]"#),
            Scope::TestLoopback,
            &open(),
        )
        .await
        .unwrap_err();
        assert_eq!(e, FetchErr::Blocked(Block::Hosts));
        assert_eq!(
            OTHER_HITS.load(std::sync::atomic::Ordering::SeqCst),
            0,
            "the other host saw nothing"
        );
        // Without hosts the same redirect is followed (control: the counter does count).
        let r =
            parse_request(format!(r#"{{"url":"http://localhost:{p}/to-ip"}}"#).as_bytes()).unwrap();
        assert_eq!(
            run(r, Scope::TestLoopback, &open()).await.unwrap().status,
            200
        );
        assert_eq!(OTHER_HITS.load(std::sync::atomic::Ordering::SeqCst), 1);
    }

    fn release(head: &str, port: u16) -> Vec<u8> {
        let path = head.split(' ').nth(1).unwrap_or("");
        match path {
            "/asset" => resp("200 OK", "", &vec![b'a'; 3000]),
            "/to-asset" => resp(
                "302 Found",
                &format!("Location: http://localhost:{port}/asset\r\n"),
                b"",
            ),
            "/to-elsewhere" => resp(
                "302 Found",
                &format!("Location: http://elsewhere.localhost:{port}/asset\r\n"),
                b"",
            ),
            "/to-ip" => resp(
                "302 Found",
                &format!("Location: http://127.0.0.1:{port}/asset\r\n"),
                b"",
            ),
            "/gone" => resp("404 Not Found", "", b""),
            "/slow" => resp("200 OK", "", b"late"),
            _ => resp("500 Internal Server Error", "", b""),
        }
    }

    async fn capped(p: u16, path: &str, max: u64, stall_ms: u64) -> Result<Vec<u8>, String> {
        let mut seen = 0;
        let r = get_capped(
            &format!("http://localhost:{p}{path}"),
            &["localhost"],
            max,
            std::time::Duration::from_secs(10),
            std::time::Duration::from_millis(stall_ms),
            Scope::TestLoopback,
            &open(),
            &mut |n, _| seen = n,
        )
        .await;
        if let Ok(b) = &r {
            assert_eq!(seen, b.len() as u64, "the sink heard every byte");
        }
        r
    }

    #[tokio::test]
    async fn get_capped_follows_listed_hosts_within_the_cap() {
        let p = server(release).await;
        assert_eq!(capped(p, "/asset", 3000, 5000).await.unwrap().len(), 3000);
        assert_eq!(
            capped(p, "/to-asset", 3000, 5000).await.unwrap().len(),
            3000
        );
        // over the cap: refused, not cut short
        assert!(capped(p, "/asset", 2999, 5000).await.is_err());
        // a hop off the list, or to an address literal, is refused before it is requested
        assert!(capped(p, "/to-elsewhere", 9999, 5000)
            .await
            .unwrap_err()
            .contains("outside"));
        assert!(capped(p, "/to-ip", 9999, 5000).await.is_err());
        // anything but 200
        assert!(capped(p, "/gone", 9999, 5000)
            .await
            .unwrap_err()
            .contains("404"));
        // nothing for longer than the stall limit
        assert!(capped(p, "/slow", 9999, 100).await.is_err());
        // the first address must be listed too
        let e = get_capped(
            &format!("http://localhost:{p}/asset"),
            &["github.com"],
            9999,
            std::time::Duration::from_secs(5),
            std::time::Duration::from_secs(5),
            Scope::TestLoopback,
            &open(),
            &mut |_, _| {},
        )
        .await
        .unwrap_err();
        assert!(e.contains("outside"));
        // a public build accepts https only
        let e = get_capped(
            &format!("http://localhost:{p}/asset"),
            &["localhost"],
            9999,
            std::time::Duration::from_secs(5),
            std::time::Duration::from_secs(5),
            Scope::Public,
            &open(),
            &mut |_, _| {},
        )
        .await
        .unwrap_err();
        assert!(e.contains("https"));
    }

    fn conditional(head: &str, _: u16) -> Vec<u8> {
        let path = head.split(' ').nth(1).unwrap_or("");
        let asked = head
            .to_ascii_lowercase()
            .contains("if-none-match: \"v1\"\r\n");
        match path {
            "/list" if asked => resp("304 Not Modified", "ETag: \"v1\"\r\n", b""),
            "/list" => resp("200 OK", "ETag: \"v1\"\r\n", b"one"),
            "/bare" => resp("200 OK", "", b"two"),
            "/always-304" => resp("304 Not Modified", "", b""),
            _ => resp("404 Not Found", "", b""),
        }
    }

    #[tokio::test]
    async fn a_conditional_get_sends_the_etag_and_takes_304_as_the_same() {
        let p = server(conditional).await;
        let get = |path: &str, etag: Option<&'static str>| {
            let url = format!("http://localhost:{p}{path}");
            async move {
                get_capped_if(
                    &url,
                    &["localhost"],
                    100,
                    std::time::Duration::from_secs(5),
                    std::time::Duration::from_secs(5),
                    Scope::TestLoopback,
                    &open(),
                    etag,
                )
                .await
            }
        };
        assert_eq!(
            get("/list", None).await.unwrap(),
            Got::Fresh {
                body: b"one".to_vec(),
                etag: Some("\"v1\"".into())
            }
        );
        assert_eq!(get("/list", Some("\"v1\"")).await.unwrap(), Got::Same);
        assert_eq!(
            get("/list", Some("\"v0\"")).await.unwrap(),
            Got::Fresh {
                body: b"one".to_vec(),
                etag: Some("\"v1\"".into())
            },
            "another tag: the whole list"
        );
        assert_eq!(
            get("/bare", Some("\"v1\"")).await.unwrap(),
            Got::Fresh {
                body: b"two".to_vec(),
                etag: None
            }
        );
        // a 304 nobody asked for is no answer
        assert!(get("/always-304", None).await.unwrap_err().contains("304"));
        assert!(get("/gone", Some("\"v1\""))
            .await
            .unwrap_err()
            .contains("404"));
        // `get_capped` takes a 304 for an error too
        let e = get_capped(
            &format!("http://localhost:{p}/always-304"),
            &["localhost"],
            100,
            std::time::Duration::from_secs(5),
            std::time::Duration::from_secs(5),
            Scope::TestLoopback,
            &open(),
            &mut |_, _| {},
        )
        .await
        .unwrap_err();
        assert!(e.contains("304"), "{e}");
    }

    fn unannounced(head: &str, _: u16) -> Vec<u8> {
        let path = head.split(' ').nth(1).unwrap_or("");
        match path {
            // no Content-Length: chunked, 3 chunks of 400 bytes
            "/chunked" => {
                let mut v =
                    b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n"
                        .to_vec();
                for _ in 0..3 {
                    v.extend_from_slice(b"190\r\n");
                    v.extend_from_slice(&[b'u'; 400]);
                    v.extend_from_slice(b"\r\n");
                }
                v.extend_from_slice(b"0\r\n\r\n");
                v
            }
            // a few dozen bytes on the wire that inflate to 10 000
            "/inflates" => {
                use std::io::Write;
                let mut e =
                    flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
                e.write_all(&[b'z'; 10_000]).unwrap();
                resp("200 OK", "Content-Encoding: gzip\r\n", &e.finish().unwrap())
            }
            _ => resp("404 Not Found", "", b""),
        }
    }

    /// The cap holds while the bytes arrive, not only against what the server announced: a body
    /// with no length, and one that is small on the wire and inflates past the cap.
    #[tokio::test]
    async fn the_cap_holds_for_a_body_of_no_or_a_smaller_length() {
        let p = server(unannounced).await;
        let get = |path: &str, max: u64| {
            let url = format!("http://localhost:{p}{path}");
            async move {
                get_capped_if(
                    &url,
                    &["localhost"],
                    max,
                    std::time::Duration::from_secs(5),
                    std::time::Duration::from_secs(5),
                    Scope::TestLoopback,
                    &open(),
                    None,
                )
                .await
            }
        };
        assert!(
            matches!(get("/chunked", 1_200).await, Ok(Got::Fresh { ref body, .. }) if body.len() == 1_200)
        );
        assert!(get("/chunked", 1_199).await.unwrap_err().contains("larger"));
        assert!(
            matches!(get("/inflates", 10_000).await, Ok(Got::Fresh { ref body, .. }) if body.len() == 10_000)
        );
        assert!(get("/inflates", 1_000)
            .await
            .unwrap_err()
            .contains("larger"));
    }

    #[tokio::test]
    async fn timeout_is_504_and_refused_connection_is_502() {
        let p = server(routes).await;
        let mut r =
            parse_request(format!(r#"{{"url":"http://127.0.0.1:{p}/slow"}}"#).as_bytes()).unwrap();
        r.timeout = std::time::Duration::from_millis(100); // under the request floor, for speed
        let e = run(r, Scope::TestLoopback, &open()).await.unwrap_err();
        assert_eq!(e, FetchErr::Timeout(100));
        // A port nobody listens on (bound then dropped).
        let free = std::net::TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        let e = go(free, r#"{"url":"http://127.0.0.1:PORT/"}"#.into())
            .await
            .unwrap_err();
        assert!(matches!(e, FetchErr::Upstream(_)));
    }

    /// How many connections came.
    async fn counting() -> (u16, std::sync::Arc<std::sync::atomic::AtomicUsize>) {
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = l.local_addr().unwrap().port();
        let n = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let seen = n.clone();
        tokio::spawn(async move {
            let mut open = vec![];
            while let Ok((s, _)) = l.accept().await {
                seen.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                open.push(s); // and never an answer
            }
        });
        (port, n)
    }

    #[tokio::test]
    async fn closed_fetch_opens_nothing() {
        let gate = open();
        gate.stop(true);
        let (port, n) = counting().await;
        for host in ["127.0.0.1", "localhost"] {
            let json = format!(r#"{{"url":"http://{host}:{port}/hello"}}"#);
            let r = parse_request(json.as_bytes()).unwrap();
            let got = run(r, Scope::TestLoopback, &gate).await.unwrap_err();
            assert_eq!(got, FetchErr::Upstream(STOPPED.into()));
        }
        assert_eq!(n.load(std::sync::atomic::Ordering::SeqCst), 0);
    }

    #[tokio::test]
    async fn a_fetch_under_way_is_cut_at_a_change() {
        let gate = open();
        let (port, n) = counting().await;
        let json = format!(r#"{{"url":"http://127.0.0.1:{port}/hello"}}"#);
        let r = parse_request(json.as_bytes()).unwrap();
        let stop = async {
            while n.load(std::sync::atomic::Ordering::SeqCst) == 0 {
                tokio::time::sleep(std::time::Duration::from_millis(5)).await;
            }
            gate.stop(true);
        };
        let all = async { tokio::join!(run(r, Scope::TestLoopback, &gate), stop).0 };
        let got = tokio::time::timeout(std::time::Duration::from_secs(5), all).await;
        assert_eq!(
            got.unwrap().unwrap_err(),
            FetchErr::Upstream(STOPPED.into())
        );
    }

    /// The update and the tracker list still come while torrents are stopped.
    #[tokio::test]
    async fn upkeep_is_not_held() {
        let gate = open();
        gate.stop(true);
        let p = server(release).await;
        let got = get_capped(
            &format!("http://localhost:{p}/asset"),
            &["localhost"],
            3000,
            std::time::Duration::from_secs(10),
            std::time::Duration::from_secs(5),
            Scope::TestLoopback,
            &gate,
            &mut |_, _| {},
        )
        .await;
        assert!(got.is_ok(), "{got:?}");
    }
}
