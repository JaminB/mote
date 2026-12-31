// The routes, through the bridge's own router with its guard, over the invented network.

use super::driver::Login;
use super::drivers::example::Example;
use super::layer::Slot;
use super::tests::{folder, some, until, DIR, MB, WHO};
use crate::egress::Gate;
use crate::testnet::{flac, Fake};
use crate::App;
use axum::body::Body;
use axum::extract::ConnectInfo;
use axum::http::{header, HeaderMap, Request};
use serde_json::{json, Value};
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tokio_stream::StreamExt;
use tower::ServiceExt;

const HERE: &str = "127.0.0.1:50000";
/// A hash that is no item.
const OTHER: &str = "00112233445566778899aabbccddeeff00112233";

struct Bridge {
    app: Arc<App>,
    fake: Arc<Fake>,
    gate: Gate,
    dir: PathBuf,
    beat: tokio::task::JoinHandle<()>,
}

impl Drop for Bridge {
    fn drop(&mut self) {
        self.beat.abort();
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

struct Answer {
    code: u16,
    head: HeaderMap,
    body: Vec<u8>,
}

impl Answer {
    fn json(&self) -> Value {
        serde_json::from_slice(&self.body).unwrap_or(Value::Null)
    }
    fn text(&self) -> String {
        String::from_utf8_lossy(&self.body).into_owned()
    }
    fn says(&self, name: &str) -> &str {
        let v = self.head.get(name).and_then(|v| v.to_str().ok());
        v.unwrap_or("")
    }
    /// The code and the fixed word.
    fn no(&self) -> (u16, String) {
        let word = self.json()["error"].as_str().map(str::to_string);
        (self.code, word.unwrap_or_else(|| self.text()))
    }
}

impl Bridge {
    async fn new() -> Bridge {
        Self::with(u64::MAX).await
    }

    async fn with(limit: u64) -> Bridge {
        Bridge::made(limit, true).await
    }

    /// `network`: is one built in?
    async fn made(limit: u64, network: bool) -> Bridge {
        Bridge::built(limit, network, |_, _, _| {}).await
    }

    /// `free`: what the disk of the cache says it has.
    async fn on_disk(free: Arc<AtomicU64>) -> Bridge {
        Bridge::built(u64::MAX, true, |a, _, _| {
            let says = move || (free.load(Ordering::Relaxed), 0);
            a.space = Some(crate::space::Space::counting(says));
        })
        .await
    }

    /// `last` changes the app before anything runs; later something always points to it.
    async fn built(
        limit: u64,
        network: bool,
        last: impl FnOnce(&mut App, SocketAddr, &Gate),
    ) -> Bridge {
        let (fake, dir) = (Fake::start().await, folder());
        for (n, name) in ["01 First.flac", "02 Second.flac"].iter().enumerate() {
            fake.share(WHO, DIR, name, flac(MB + n, n as u8));
        }
        let mut app = crate::store::test_support::test_app(&dir, limit).await;
        let gate = Gate::direct(&Default::default());
        {
            let a = Arc::get_mut(&mut app).unwrap();
            let login = Login::new("example-owner", "example-word");
            let slot = Slot {
                driver: Example::new(fake.addr),
                login: Some(login),
            };
            let slots = if network { vec![slot] } else { Vec::new() };
            a.token = "test-token".into();
            a.origins = vec!["https://mote.example".into()];
            a.gate = gate.clone();
            a.net = super::start(slots, &gate, &a.store.dirs, true).searchable();
            std::fs::create_dir_all(&a.store.dirs.data).unwrap();
            a.library = Some(crate::library::Library::open(&a.store.dirs.data, 1).unwrap());
            last(a, fake.addr, &gate);
        }
        let beat = tokio::spawn(super::api::run(app.clone()));
        Bridge {
            app,
            fake,
            gate,
            dir,
            beat,
        }
    }

    async fn on() -> Bridge {
        let b = Self::new().await;
        b.turn_on().await;
        b
    }

    async fn turn_on(&self) {
        let r = self.ask("PUT", "/net/example", r#"{"on":true}"#).await;
        assert_eq!((r.code, &r.json()["on"]), (200, &json!(true)));
        until("ready", || self.net()["state"] == "ready").await;
    }

    fn net(&self) -> Value {
        self.app.net.json()["networks"][0].clone()
    }

    async fn send(&self, req: axum::http::request::Builder, body: &str) -> Answer {
        let peer: SocketAddr = HERE.parse().unwrap();
        let req = req
            .header(header::HOST, format!("127.0.0.1:{}", self.app.port))
            .extension(ConnectInfo(peer))
            .body(Body::from(body.to_string()))
            .unwrap();
        let r = crate::api::router(self.app.clone())
            .oneshot(req)
            .await
            .unwrap();
        let (code, head) = (r.status().as_u16(), r.headers().clone());
        let body = axum::body::to_bytes(r.into_body(), 64 << 20).await;
        Answer {
            code,
            head,
            body: body.unwrap().to_vec(),
        }
    }

    async fn ask(&self, method: &str, path: &str, body: &str) -> Answer {
        let uri = format!("/{}{path}", self.app.token);
        self.send(Request::builder().method(method).uri(uri), body)
            .await
    }

    /// As the page on this computer asks: it always names itself with a change.
    async fn own(&self, method: &str, path: &str, body: &str) -> Answer {
        let uri = format!("/{}{path}", self.app.token);
        let req = Request::builder().method(method).uri(uri);
        let req = req.header(header::ORIGIN, self.app.origins[0].as_str());
        self.send(req, body).await
    }

    async fn get(&self, path: &str) -> Answer {
        self.ask("GET", path, "").await
    }

    async fn range(&self, path: &str, range: &str) -> Answer {
        let uri = format!("/{}{path}", self.app.token);
        let req = Request::builder().uri(uri).header(header::RANGE, range);
        self.send(req, "").await
    }

    /// A page's player shows these files.
    async fn lease(&self, watch: Value) {
        let v = json!({ "client": "00112233aabbccdd", "watch": watch, "idle": [] });
        let r = self.ask("PUT", "/viewing", &v.to_string()).await;
        assert_eq!(r.code, 204, "{}", r.text());
    }

    async fn rows(&self) -> Vec<Value> {
        let q = r#"{"q":"example album","kind":"audio"}"#;
        let r = self.ask("POST", "/net/example/search", q).await;
        assert_eq!(r.code, 200, "{}", r.text());
        let sid = r.json()["search"].as_str().unwrap().to_string();
        let (mut out, mut after) = (Vec::new(), 0);
        loop {
            let at = format!("/net/search/{sid}?after={after}&limit=1&wait=5000");
            let v = self.get(&at).await.json();
            out.extend(v["items"].as_array().unwrap().clone());
            after = v["next"].as_u64().unwrap();
            if v["done"] == true {
                assert_eq!(self.ask("DELETE", &at, "").await.code, 204);
                assert_eq!(self.get(&at).await.no(), (404, "unknown".into()));
                out.sort_by_key(|r| r["name"].to_string());
                return out;
            }
        }
    }

    /// The first song as an item.
    async fn item(&self, mode: &str) -> (String, Value) {
        let row = self.rows().await[0].clone();
        let b = json!({ "files": [row["file"]], "mode": mode, "count": 1, "size": row["size"], "by": "a-plugin" });
        let r = self.ask("POST", "/net/items", &b.to_string()).await;
        assert_eq!(r.code, 200, "{}", r.text());
        let v = r.json();
        (v["infoHash"].as_str().unwrap().into(), v)
    }

    fn file(&self, h: &str) -> Value {
        self.app.net.item_json(h).unwrap()["files"][0].clone()
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn from_the_facts_to_a_kept_file() {
    let b = Bridge::new().await;
    let v = b.get("/bridge").await.json();
    assert_eq!(v["networks"], json!(["example"]));
    let v = b.get("/net/drivers").await.json();
    assert_eq!(v["drivers"][0]["name"], "Example");
    assert_eq!(v["drivers"][0]["ordered"], true);
    let v = b.get("/net").await.json();
    assert_eq!(v["networks"][0]["state"], "off");
    let q = r#"{"q":"example","kind":"any"}"#;
    let r = b.ask("POST", "/net/example/search", q).await;
    assert_eq!(r.no(), (409, "off".into()));
    assert!(
        b.fake.asked.lock().unwrap().is_empty(),
        "off: nothing is said to it"
    );

    b.turn_on().await;
    let (h, v) = b.item("stream").await;
    assert_eq!((&v["net"], &v["magnet"]), (&json!("example"), &json!("")));
    assert_eq!(v["nw"]["s"], WHO);
    assert_eq!(b.fake.count("get"), 0);

    // a play from the middle waits for the bytes before it
    let want = flac(MB, 0);
    let r = b.range(&format!("/t/{h}/0"), "bytes=500000-500009").await;
    assert_eq!((r.code, &r.body[..]), (206, &want[500_000..500_010]));
    assert_eq!(r.says("content-range"), format!("bytes 500000-500009/{MB}"));
    let r = b.get(&format!("/t/{}/0?dl=1", h.to_uppercase())).await;
    assert_eq!((r.code, r.body == want), (200, true));
    assert_eq!(r.says("content-type"), "audio/flac");
    assert_eq!(r.says("cache-control"), "no-store");
    assert!(r
        .says("content-disposition")
        .contains("filename=\"01 First.flac\""));
    let r = b.range(&format!("/t/{h}/0"), "bytes=2000000-").await;
    assert_eq!(r.code, 416);
    // all of it was read before it was looked over
    until("looked at", || b.file(&h)["complete"] == true).await;
    let v = b.get(&format!("/t/{h}/0/have")).await.json();
    assert_eq!(v["ranges"], json!([[0, MB]]));
    assert_eq!(
        (&v["checking"], &v["complete"]),
        (&json!(false), &json!(true))
    );

    let v = b.get("/state").await.json();
    assert_eq!(v["torrents"][0]["infoHash"], h.as_str());
    assert!(
        v["torrents"][0].get("nw").is_none(),
        "whose it is stays here"
    );
    assert_eq!(v["cache"]["used"], MB);

    let r = b
        .ask("PUT", &format!("/t/{h}/0/mode"), r#"{"mode":"keep"}"#)
        .await;
    assert_eq!(r.json()["files"][0]["mode"], "keep");
    until("kept", || b.file(&h)["localPath"].is_string()).await;
    assert!(b.get(&format!("/t/{h}/0")).await.body == want);
    assert_eq!(b.ask("DELETE", &format!("/t/{h}"), "").await.code, 409);
    let r = b.ask("DELETE", &format!("/t/{h}?kept=maybe"), "").await;
    assert_eq!(r.code, 400);
    let r = b.ask("DELETE", &format!("/t/{h}/0/kept"), "").await;
    assert_eq!(r.code, 204);
    assert_eq!(b.file(&h)["localPath"], Value::Null);
    let r = b.ask("DELETE", &format!("/t/{h}?scope=cache"), "").await;
    assert_eq!((r.code, b.app.net.is_item(&h)), (204, true));
    let r = b.ask("DELETE", &format!("/t/{h}"), "").await;
    assert_eq!((r.code, b.app.net.is_item(&h)), (204, false));
    assert_eq!(b.get(&format!("/t/{h}/0")).await.code, 404);
}

#[tokio::test(flavor = "multi_thread")]
async fn without_the_token_there_is_nothing() {
    let b = Bridge::on().await;
    for (m, p) in [
        ("GET", "/net"),
        ("GET", "/net/drivers"),
        ("PUT", "/net/example"),
        ("POST", "/net/example/search"),
        ("POST", "/net/browse"),
        ("POST", "/net/link"),
        ("POST", "/net/items"),
        ("PUT", "/net/example/account"),
        ("DELETE", "/net/example/account"),
        ("POST", "/net/example/account/name"),
        ("POST", "/net/example/account/show"),
        ("POST", "/net/example/signin"),
        ("GET", "/net/example/wrote"),
        ("POST", "/net/example/wrote/read"),
        ("POST", "/net/example/wrote/hide"),
        ("POST", "/net/example/about"),
        ("POST", "/net/find"),
        ("GET", "/net/example/looking"),
        ("POST", "/net/example/looking"),
        ("DELETE", "/net/example/looking/x"),
    ] {
        let req = Request::builder().method(m).uri(format!("/wrong{p}"));
        assert_eq!(b.send(req, "{}").await.code, 404, "{m} {p}");
        let req = Request::builder()
            .method(m)
            .uri(format!("/{}{p}", b.app.token))
            .header(header::ORIGIN, "https://other.example");
        assert_eq!(b.send(req, "{}").await.code, 403, "{m} {p}");
    }
}

/// As the released bridge is until the first driver. The program without one leaves out what is not reached here; the ways are the same.
#[tokio::test(flavor = "multi_thread")]
async fn without_a_network_two_routes_answer_and_the_rest_says_so() {
    let b = Bridge::made(1 << 30, false).await;
    let v = b.get("/net").await.json();
    assert_eq!(v, json!({ "networks": [] }));
    let v = b.get("/net/drivers").await.json();
    assert_eq!(v, json!({ "drivers": [] }));
    assert_eq!(b.get("/bridge").await.json()["networks"], json!([]));
    for (m, path) in [
        ("PUT", "/net/example"),
        ("POST", "/net/example/search"),
        ("GET", "/net/search/ns_x"),
        ("DELETE", "/net/search/ns_x"),
        ("POST", "/net/browse"),
        ("POST", "/net/link"),
        ("POST", "/net/items"),
        ("PUT", "/net/example/account"),
        ("POST", "/net/example/account/show"),
        ("POST", "/net/example/signin"),
        ("GET", "/net/example/wrote"),
        ("POST", "/net/example/wrote/read"),
        ("POST", "/net/example/wrote/hide"),
        ("POST", "/net/example/about"),
        ("POST", "/net/find"),
        ("GET", "/net/example/looking"),
        ("POST", "/net/example/looking"),
        ("DELETE", "/net/example/looking/x"),
    ] {
        let r = b.ask(m, path, "{}").await;
        assert_eq!(r.no(), (404, "no-driver".into()), "{m} {path}");
    }
    // the guard is over them too
    let req = Request::builder().method("POST").uri("/wrong/net/items");
    assert_ne!(b.send(req, "{}").await.no().1, "no-driver");
}

#[tokio::test(flavor = "multi_thread")]
async fn what_the_routes_refuse() {
    let b = Bridge::on().await;
    let long = "x".repeat(5000);
    let long = json!({ "q": long, "kind": "any" }).to_string();
    let hundred = json!({ "files": vec!["nf_x"; 201], "count": 201, "size": 1 }).to_string();
    let big = format!("{{\"folder\":\"{}\"}}", "x".repeat(130 * 1024));
    let handle = b.rows().await[0]["file"].as_str().unwrap().to_string();
    let as_file = json!({ "at": handle }).to_string();
    for (m, path, body, code, word) in [
        ("PUT", "/net/another", r#"{"on":true}"#, 404, "no-driver"),
        ("PUT", "/net/example", r#"{"on":1}"#, 400, "on"),
        (
            "PUT",
            "/net/example",
            r#"{"share":true}"#,
            403,
            "not-this-computer",
        ),
        ("PUT", "/net/example", r#"{"listen":true}"#, 400, "listen"),
        ("PUT", "/net/example", r#"{"uploads":2}"#, 400, "key"),
        ("PUT", "/net/example", r#"{"slots":0}"#, 400, "slots"),
        ("PUT", "/net/example", r#"{"slots":9}"#, 400, "slots"),
        ("PUT", "/net/example", r#"{"limit":100}"#, 400, "limit"),
        ("PUT", "/net/example", r#"{"limit":null}"#, 400, "limit"),
        ("DELETE", "/net/example/uploads/x", "", 404, "unknown"),
        ("PUT", "/net/example", "[]", 400, "body"),
        (
            "POST",
            "/net/another/search",
            r#"{"q":"a","kind":"any"}"#,
            404,
            "no-driver",
        ),
        (
            "POST",
            "/net/example/search",
            r#"{"q":"some words"}"#,
            400,
            "kind",
        ),
        (
            "POST",
            "/net/example/search",
            r#"{"q":"some words","kind":"film"}"#,
            400,
            "kind",
        ),
        ("POST", "/net/example/search", r#"{"kind":"any"}"#, 400, "q"),
        (
            "POST",
            "/net/example/search",
            r#"{"q":"","kind":"any"}"#,
            400,
            "query",
        ),
        (
            "POST",
            "/net/example/search",
            r#"{"q":"words","kind":"any","for":"me"}"#,
            400,
            "for",
        ),
        (
            "POST",
            "/net/example/search",
            r#"{"q":"words","kind":"any","who":1}"#,
            400,
            "key",
        ),
        ("GET", "/net/search/ns_none", "", 404, "unknown"),
        ("GET", "/net/search/ns_none?after=x", "", 400, "after"),
        ("POST", "/net/browse", "{}", 400, "at"),
        (
            "POST",
            "/net/browse",
            r#"{"at":"nd_x","network":"example"}"#,
            400,
            "at",
        ),
        (
            "POST",
            "/net/browse",
            r#"{"network":"another"}"#,
            404,
            "no-driver",
        ),
        (
            "POST",
            "/net/browse",
            r#"{"network":"example"}"#,
            400,
            "no-top",
        ),
        ("POST", "/net/browse", r#"{"at":"nd_x"}"#, 404, "unknown"),
        ("POST", "/net/browse", &as_file, 404, "unknown"),
        ("POST", "/net/items", "{}", 400, "files"),
        (
            "POST",
            "/net/items",
            r#"{"files":[],"count":0,"size":0}"#,
            400,
            "files",
        ),
        ("POST", "/net/items", &hundred, 400, "files"),
        ("POST", "/net/items", r#"{"files":["nf_x"]}"#, 400, "count"),
        (
            "POST",
            "/net/items",
            r#"{"folder":"nd_x","files":["nf_x"],"count":1,"size":1}"#,
            400,
            "files",
        ),
        (
            "POST",
            "/net/items",
            r#"{"folder":"nd_x","count":1,"size":1}"#,
            404,
            "unknown",
        ),
        (
            "POST",
            "/net/items",
            r#"{"folder":"nd_x","count":1,"size":1,"mode":"all"}"#,
            400,
            "mode",
        ),
        (
            "POST",
            "/net/items",
            r#"{"folder":"nd_x","count":1,"size":1,"want":{}}"#,
            400,
            "want",
        ),
    ] {
        let r = b.ask(m, path, body).await;
        assert_eq!(r.no(), (code, word.into()), "{m} {path} {body:.80}");
    }
    assert_eq!(b.ask("POST", "/net/example/search", &long).await.code, 413);
    assert_eq!(b.ask("POST", "/net/items", &big).await.code, 413);
    // what may be said of the things that are not there yet
    let r = b.ask("PUT", "/net/example", r#"{"share":false,"listen":false}"#);
    assert_eq!(r.await.json()["on"], true);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_budget_that_is_spent_says_when_to_ask_again() {
    let b = Bridge::on().await;
    let q = r#"{"q":"nothing like it","kind":"any"}"#;
    for _ in 0..20 {
        let r = b.ask("POST", "/net/example/search", q).await;
        assert_eq!(r.code, 200, "{}", r.text());
        let sid = r.json()["search"].as_str().unwrap().to_string();
        b.ask("DELETE", &format!("/net/search/{sid}"), "").await;
    }
    let r = b.ask("POST", "/net/example/search", q).await;
    assert_eq!(r.code, 429);
    assert!((1..=60).contains(&r.says("retry-after").parse::<u64>().unwrap()));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_line_the_gate_and_a_pause_on_the_byte_route() {
    let b = Bridge::on().await;
    b.fake.script(|s| s.queued = Some(7));
    let (h, _) = b.item("warm").await;
    let at = format!("/t/{h}/0");
    let row = || {
        let v = crate::store::refresh_downloads(&b.app);
        v["items"][0]["files"][0].clone()
    };
    until("in line", || row()["status"] == "queued").await;
    let r = b.get(&at).await;
    assert_eq!(r.no(), (503, "in line, place 7".into()));
    assert_eq!(
        (r.says("x-mote-status"), r.says("retry-after")),
        ("queued", "5")
    );
    let v = b.get("/downloads").await.json();
    assert_eq!(
        (&v["items"][0]["net"], &v["moved"]),
        (&json!("example"), &json!([]))
    );

    // a pause gives the place up, a play fetches it all the same
    let r = b.ask("POST", &format!("{at}/pause"), "").await;
    assert_eq!(r.json()["items"][0]["files"][0]["status"], "paused");
    assert_eq!(r.json()["held"], 1);
    assert_eq!(b.ask("POST", &format!("{at}/pause"), "x").await.code, 400);
    b.fake.script(|s| {
        s.queued = None;
        s.until = Some(100_000);
    });
    some().await;
    assert_eq!(b.file(&h)["have"], 0);
    let r = b.get(&format!("{at}?peek=1")).await;
    assert_eq!(r.no(), (409, "paused".into()));
    let r = b.range(&at, "bytes=0-9").await;
    assert_eq!(r.code, 206);
    until("again nothing", || row()["status"] == "paused").await;
    let r = b.ask("POST", &format!("/t/{h}/resume"), "").await;
    assert_ne!(r.json()["items"][0]["files"][0]["status"], "paused");

    // all of it, and all but what is read
    assert_eq!(b.ask("POST", "/downloads/stop", "").await.code, 200);
    assert_eq!(b.file(&h)["held"], true);
    assert_eq!(b.ask("POST", "/downloads/resume", "").await.code, 200);
    assert_eq!(b.file(&h)["held"], false);
    let but = r#"{"except":"watched"}"#;
    assert_eq!(b.ask("POST", "/downloads/stop", but).await.code, 200);
    assert_eq!(b.file(&h)["held"], true);
    assert_eq!(b.ask("POST", "/downloads/resume", "").await.code, 200);

    until("some", || {
        b.file(&h)["have"] == 100_000 && row()["status"] == "fetching"
    })
    .await;
    b.gate.stop(true);
    let r = b.range(&at, "bytes=500000-").await;
    assert_eq!((r.code, r.says("x-mote-status")), (503, "stopped"));
    assert_eq!(r.says("retry-after"), "");
    let r = b.range(&at, "bytes=0-9").await;
    assert_eq!(r.code, 206, "what is here stays readable");
    let gets = b.fake.count("get");
    some().await;
    assert_eq!(b.fake.count("get"), gets);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_play_while_its_network_is_off_or_waits() {
    let b = Bridge::on().await;
    b.fake.script(|s| s.until = Some(100_000));
    let (h, _) = b.item("warm").await;
    let at = format!("/t/{h}/0");
    until("some", || b.file(&h)["have"] == 100_000).await;
    let r = b.ask("PUT", "/net/example", r#"{"on":false}"#).await;
    assert_eq!(r.json()["state"], "off");
    for path in [at.clone(), format!("{at}?peek=1")] {
        let r = b.range(&path, "bytes=500000-").await;
        assert_eq!(r.no(), (503, "off".into()));
        assert_eq!(
            (r.says("x-mote-status"), r.says("retry-after")),
            ("off", "")
        );
        let r = b.range(&path, "bytes=0-9").await;
        assert_eq!(
            (r.code, r.body.len()),
            (206, 10),
            "what is here stays readable"
        );
    }
    b.turn_on().await;
    // it broke off, and the next try is a minute away: a play does not wait for it
    b.fake.script(|s| s.no = Some("offline"));
    b.ask("POST", &format!("{at}/pause"), "").await;
    b.ask("POST", &format!("{at}/resume"), "").await;
    until("refused once", || {
        let v = crate::store::refresh_downloads(&b.app);
        v["items"][0]["files"][0]["status"] == "waiting" && b.fake.count("get") > 1
    })
    .await;
    b.fake.script(|s| (s.no, s.until) = (None, None));
    let r = b.range(&at, "bytes=500000-500009").await;
    assert_eq!(
        (r.code, r.body == flac(MB, 0)[500_000..500_010]),
        (206, true)
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn the_first_play_hears_of_the_line_too() {
    let b = Bridge::on().await;
    b.fake.script(|s| s.queued = Some(7));
    let (h, _) = b.item("stream").await;
    let r = b.get(&format!("/t/{h}/0")).await;
    assert_eq!(r.no(), (503, "in line, place 7".into()));
    b.fake
        .script(|s| (s.queued, s.no) = (None, Some("refused")));
    let r = b.get(&format!("/t/{h}/1")).await;
    assert_eq!((r.code, r.says("x-mote-status")), (503, "error"));
}

/// The disk is busy: every save of an item waits.
#[tokio::test(flavor = "multi_thread")]
#[allow(clippy::await_holding_lock)]
async fn a_stop_is_answered_before_anything_is_written() {
    let b = Bridge::on().await;
    b.fake.script(|s| s.until = Some(100_000));
    let (h, _) = b.item("warm").await;
    until("begun", || b.file(&h)["have"] == 100_000).await;
    let but = r#"{"except":"watched"}"#;
    for (path, body, held) in [
        ("/downloads/stop", "", 1),
        ("/downloads/resume", "", 0),
        ("/downloads/stop", but, 1),
        ("/downloads/resume", "", 0),
    ] {
        let saves = b.app.net.no_saves();
        let begun = std::time::Instant::now();
        let r = b.ask("POST", path, body).await;
        let took = begun.elapsed();
        assert_eq!((r.code, &r.json()["held"]), (200, &json!(held)), "{path}");
        assert_eq!(b.file(&h)["held"], held == 1);
        assert!(took < std::time::Duration::from_secs(5), "{took:?}");
        drop(saves);
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn all_but_the_watched_is_counted_with_the_items() {
    let b = Bridge::on().await;
    b.fake.script(|s| s.until = Some(100_000));
    let (h, _) = b.item("warm").await;
    b.ask("PUT", &format!("/t/{h}/1/mode"), r#"{"mode":"warm"}"#)
        .await;
    until("begun", || b.file(&h)["have"] == 100_000).await;
    b.lease(json!([[h, 0]])).await;
    let but = r#"{"except":"watched"}"#;
    let v = b.ask("POST", "/downloads/stop", but).await.json();
    assert_eq!((&v["paused"], &v["pausedLater"]), (&json!(1), &json!(1)));
    b.fake.script(|s| s.until = Some(200_000));
    until("goes on", || b.file(&h)["have"] == 200_000).await;
    let begun = std::time::Instant::now();
    b.lease(json!([])).await;
    let held = || crate::store::refresh_downloads(&b.app)["held"] == 2;
    until("paused as soon as nobody watches", held).await;
    println!("after {:?}", begun.elapsed());
    b.fake.script(|s| s.until = None);
    some().await;
    let v = b.get("/downloads").await.json();
    assert_eq!(
        (v["held"].as_u64(), &b.file(&h)["have"]),
        (Some(2), &json!(200_000))
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_renderer_reads_an_item_by_its_ticket() {
    let b = Bridge::built(u64::MAX, true, |a, _, _| a.lan = true).await;
    b.turn_on().await;
    let (h, _) = b.item("stream").await;
    let r = b.ask("POST", &format!("/t/{h}/9/ticket"), "").await;
    assert_eq!(r.no(), (404, "no such file".into()));
    let now = crate::api::now() * 1000;
    let ticket = crate::tickets::new_id().unwrap();
    {
        let mut t = b.app.tickets.lock().unwrap();
        t.issue(ticket.clone(), &h, 0, now);
    }
    let r = b
        .send(Request::builder().uri(format!("/s/{ticket}/x.flac")), "")
        .await;
    assert_eq!((r.code, r.body == flac(MB, 0)), (200, true));
    assert_eq!(r.says("transfermode.dlna.org"), "Streaming");
}

#[tokio::test(flavor = "multi_thread")]
async fn its_id_is_never_taken_for_a_torrents() {
    let b = Bridge::on().await;
    let (h, v) = b.item("stream").await;
    let magnet = |h: &str| format!("magnet:?xt=urn:btih:{h}&tr=udp%3A%2F%2Ftracker.example%3A1");
    let r = b.ask("POST", "/t", &magnet(&h)).await;
    assert_eq!((r.code, &r.json()["net"]), (200, &json!("example")));
    b.app
        .health
        .on
        .store(true, std::sync::atomic::Ordering::Relaxed);
    let ids = json!({ "h": [h], "deep": false }).to_string();
    let r = b.ask("POST", "/health", &ids).await;
    assert_eq!((r.code, &r.json()["t"]), (200, &json!({})));

    // no other Mote reads of it: the lists for guests and pairs are made of torrents
    assert!(crate::api::share_torrents(&b.app, None).is_empty());

    // only the library knows it
    let doc = json!({ "h": h, "u": 5, "nw": v["nw"], "n": "A name" });
    let push = json!({ "full": false, "items": [doc] }).to_string();
    let r = b.ask("POST", "/library", &push).await;
    assert_eq!(r.json()["rejected"], json!([]), "{}", r.text());
    assert_eq!(b.ask("DELETE", &format!("/t/{h}"), "").await.code, 204);
    let r = b.ask("POST", "/t", &magnet(&h)).await;
    assert_eq!(r.no(), (409, "net-item".into()));
    assert!(b.app.store.entry(&h).is_none() && b.app.session.with_torrents(|t| t.count()) == 0);
    assert!(crate::store::not_a_torrent(&b.app, &h) && !crate::store::not_a_torrent(&b.app, OTHER));

    // and out of the library it comes back
    let list = [("01 First.flac", MB), ("02 Second.flac", MB + 1)];
    let body = |list: Value| json!({ "h": h, "nw": v["nw"], "list": list, "select": [0] });
    let mut more = body(json!(list));
    more["want"] = json!({});
    for (bad, word) in [
        (body(json!([["01 First.flac", 5]])), "id"),
        (body(json!([["01 First.flac"]])), "list"),
        (body(json!([["01 First.flac", 5, "xy"]])), "list"),
        (more, "key"),
    ] {
        let r = b.ask("POST", "/net/items", &bad.to_string()).await;
        assert_eq!(r.no(), (400, word.into()));
    }
    let good = body(json!(list)).to_string();
    let r = b.ask("POST", "/net/items", &good).await;
    assert_eq!((r.code, &r.json()["infoHash"]), (200, &json!(h)));
}

#[tokio::test(flavor = "multi_thread")]
async fn it_counts_against_the_cache_and_gives_way() {
    let b = Bridge::with(MB as u64 + 10).await;
    b.turn_on().await;
    let rows = b.rows().await;
    let (a, c) = (&rows[0], &rows[1]);
    let both = json!({ "files": [a["file"], c["file"]], "count": 2, "size": 2 * MB + 1 });
    let r = b.ask("POST", "/net/items", &both.to_string()).await;
    assert_eq!(r.no(), (409, "too-large".into()));
    let (h, _) = b.item("warm").await;
    until("whole", || b.file(&h)["complete"] == true).await;
    let r = b
        .ask("PUT", &format!("/t/{h}/mode"), r#"{"mode":"warm"}"#)
        .await;
    assert_eq!(r.code, 409, "both files are more than the cache");
    crate::store::tick(&b.app).await;
    assert_eq!(b.file(&h)["complete"], true, "inside the limit");
    b.app.store.set_limit(1000);
    b.lease(json!([[h, 0]])).await;
    crate::store::tick(&b.app).await;
    assert_eq!(b.file(&h)["complete"], true, "a player shows it");
    b.lease(json!([])).await;
    // not before what is known of it is written down
    for _ in 0..500 {
        crate::store::tick(&b.app).await;
        if b.file(&h)["have"] == 0 {
            break;
        }
        some().await;
    }
    assert_eq!((&b.file(&h)["have"], b.app.net.state().1), (&json!(0), 0));
}

#[tokio::test(flavor = "multi_thread")]
async fn every_message_of_the_events_has_the_networks() {
    let b = Bridge::on().await;
    let peer: SocketAddr = HERE.parse().unwrap();
    let req = Request::builder()
        .uri(format!("/{}/events", b.app.token))
        .header(header::HOST, format!("127.0.0.1:{}", b.app.port))
        .extension(ConnectInfo(peer))
        .body(Body::empty())
        .unwrap();
    let r = crate::api::router(b.app.clone())
        .oneshot(req)
        .await
        .unwrap();
    let mut body = r.into_body().into_data_stream();
    let first = body.next().await.unwrap().unwrap();
    let text = String::from_utf8_lossy(&first).into_owned();
    let v: Value = serde_json::from_str(text.trim().strip_prefix("data: ").unwrap()).unwrap();
    assert_eq!(v["_net"]["networks"][0]["state"], "ready");
    assert!(!text.contains("example-word"), "never the password");
}

/// The address may be the owner's own: a page elsewhere, and what every page is told all the time, do not have it.
#[tokio::test(flavor = "multi_thread")]
async fn where_the_network_sees_us_is_told_on_this_computer_alone() {
    let b = Bridge::on().await;
    until("said", || {
        !b.app.net.json_here()["networks"][0]["seenAt"].is_null()
    })
    .await;
    let here = b.own("GET", "/net", "").await.json();
    let want = json!({ "ip": "203.0.113.9", "public": false });
    assert_eq!(here["networks"][0]["seenAt"], want);
    for path in ["/net", "/net/drivers"] {
        assert!(!b.get(path).await.text().contains("203.0.113.9"), "{path}");
    }
    assert!(!b.app.net.json().to_string().contains("203.0.113.9"));
    b.app.net.turn(0, false);
    assert!(b.app.net.json_here()["networks"][0]["seenAt"].is_null());
}

/// What people wrote is for the owner's own screen. The invented network has neither, and says so.
#[tokio::test(flavor = "multi_thread")]
async fn what_a_source_wrote_is_for_this_computer_alone() {
    let b = Bridge::on().await;
    let at = b.rows().await[0]["from"].as_str().unwrap().to_string();
    let at = json!({ "at": at }).to_string();
    for (m, path) in [
        ("GET", "/net/example/wrote"),
        ("POST", "/net/example/wrote/read"),
        ("POST", "/net/example/wrote/hide"),
        ("POST", "/net/example/about"),
    ] {
        let r = b.ask(m, path, &at).await;
        assert_eq!(r.no(), (403, "not-this-computer".into()), "{m} {path}");
    }
    let r = b.own("GET", "/net/example/wrote", "").await;
    assert_eq!(r.json(), json!({ "from": [], "hidden": [] }));
    assert_eq!(r.says("cache-control"), "no-store");
    let r = b.own("POST", "/net/example/wrote/read", &at).await;
    assert_eq!(r.json(), json!({ "messages": [], "hidden": false }));
    let r = b.own("POST", "/net/example/about", &at).await;
    assert_eq!(r.no(), (400, "no-about".into()));
    for (body, code, word) in [
        (r#"{"at":"np_x"}"#, 404, "unknown"),
        (r#"{"at":1}"#, 400, "at"),
        (r#"{"name":"one"}"#, 400, "key"),
    ] {
        let r = b.own("POST", "/net/example/wrote/read", body).await;
        assert_eq!(r.no(), (code, word.into()), "{body}");
    }
    let r = b.own("GET", "/net/another/wrote", "").await;
    assert_eq!(r.no(), (404, "no-driver".into()));
    let r = b.own("POST", "/net/example/wrote/hide", &at).await;
    assert_eq!(r.code, 204);
}

const TYPED: &str = r#"{"kind":"own","share":false,"user":"example-typed","pass":"a-typed-word"}"#;

#[tokio::test(flavor = "multi_thread")]
async fn an_account_is_set_shown_and_forgotten_on_this_computer_alone() {
    let b = Bridge::new().await;
    let kept = r#"{"kind":"kept","share":false,"user":"example-kept","make":true}"#;
    let all = [
        ("PUT", "/net/example/account", kept),
        ("POST", "/net/example/account/name", ""),
        ("POST", "/net/example/account/show", ""),
        ("DELETE", "/net/example/account", ""),
    ];
    // one without an origin is no page, and one of another device is not on this computer
    for (m, path, body) in all {
        let r = b.ask(m, path, body).await;
        assert_eq!(r.no(), (403, "not-this-computer".into()), "{m} {path}");
        let req = Request::builder()
            .method(m)
            .uri(format!("/{}{path}", b.app.token))
            .header(header::HOST, format!("127.0.0.1:{}", b.app.port))
            .header(header::ORIGIN, b.app.origins[0].as_str())
            .extension(ConnectInfo::<SocketAddr>(
                "192.0.2.7:50000".parse().unwrap(),
            ))
            .body(Body::from(body))
            .unwrap();
        let router = crate::api::router(b.app.clone());
        let r = router.oneshot(req).await.unwrap();
        let code = r.status().as_u16();
        let body = axum::body::to_bytes(r.into_body(), 4096).await.unwrap();
        let body = String::from_utf8_lossy(&body).into_owned();
        assert_eq!(code, 403, "{m} {path}");
        assert!(body.contains("not-this-computer"), "{m} {path} {body}");
    }
    assert!(b.net()["account"].is_null() || b.net()["account"]["user"] == "example-owner");
    some().await;
    assert_eq!(b.fake.count("hello"), 0);

    let r = b.own("POST", "/net/example/account/name", "").await;
    assert!(r.code == 200 && r.json()["user"].as_str().unwrap().len() >= 7);
    let r = b.own("PUT", "/net/example/account", kept).await;
    assert_eq!((r.code, r.json()), (202, json!({ "state": "connecting" })));
    until("ready", || b.net()["state"] == "ready").await;
    let sent = {
        let all = b.fake.asked.lock().unwrap();
        let hello = all.iter().rfind(|v| v["do"] == "hello").unwrap();
        hello["pass"].as_str().unwrap().to_string()
    };
    assert_eq!(sent.len(), 24);
    let r = b.own("POST", "/net/example/account/show", "").await;
    assert_eq!((r.code, r.json()), (200, json!({ "pass": sent })));
    assert_eq!(r.says("cache-control"), "no-store");
    // pressed on another device too: it changes nothing about the login
    assert_eq!(b.ask("POST", "/net/example/signin", "").await.code, 202);
    until("ready", || b.net()["state"] == "ready").await;
    let r = b.own("DELETE", "/net/example/account", "").await;
    assert_eq!(r.code, 204, "{}", r.text());
    assert_eq!(
        (&b.net()["on"], &b.net()["account"]),
        (&json!(false), &Value::Null)
    );
    let r = b.own("POST", "/net/example/account/show", "").await;
    assert_eq!(r.no(), (404, "no-account".into()));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_search_makes_the_first_connection_only_when_it_says_that_it_may() {
    let b = unasked().await;
    let at = "/net/example/search";
    let q = |more: &str| format!(r#"{{"q":"example album"{more}}}"#);
    let who = r#","for":"AAAAAAAAAAAAAAAAAAAAAA""#;

    // no plugin names it: whatever is asked, nothing goes out and no name is made
    let looking = "/net/example/looking";
    let typed = q(&format!(r#","kind":"audio","first":"typed"{who}"#));
    let song = r#"{"want":{"artist":"Example Artist","title":"First","duration":10,"q":"full"}}"#;
    for (method, path, body) in [
        ("POST", at, &q(r#","kind":"audio""#)[..]),
        ("POST", at, &typed[..]),
        ("POST", "/net/find", song),
        ("POST", looking, song),
        ("GET", looking, ""),
    ] {
        let r = b.own(method, path, body).await;
        assert_eq!(r.no(), (409, "no-search".into()), "{method} {path}");
    }
    let r = b.ask("PUT", "/net/example", r#"{"search":true}"#).await;
    assert_eq!(r.no(), (403, "not-this-computer".into()));
    some().await;
    assert!(b.fake.asked.lock().unwrap().is_empty());
    let r = b.own("PUT", "/net/example", r#"{"search":true}"#).await;
    let v = r.json();
    assert_eq!((&v["search"], &v["on"]), (&json!(true), &json!(false)));

    let r = b.own("POST", at, &q(r#","kind":"audio""#)).await;
    assert_eq!(r.no(), (409, "off".into()));
    for more in [
        r#","kind":"any","first":"typed""#.to_string(),
        r#","kind":"audio","first":"other""#.into(),
        r#","kind":"audio","first":true"#.into(),
        format!(r#","kind":"audio","first":"pressed"{who}"#),
    ] {
        let r = b.own("POST", at, &q(&more)).await;
        assert_eq!(r.no(), (400, "first".into()), "{more}");
    }
    let bad = r#"{"q":"a","kind":"audio","first":"typed"}"#;
    assert_eq!(b.own("POST", at, bad).await.no(), (400, "query".into()));
    // no page of this computer
    let r = b.ask("POST", at, &typed).await;
    assert_eq!(r.no(), (403, "not-this-computer".into()));
    for (body, no) in [
        (r#"{"on":false,"left":true}"#, "key"),
        (r#"{"search":1}"#, "search"),
        (r#"{"asked":false}"#, "asked"),
    ] {
        let r = b.own("PUT", "/net/example", body).await;
        assert_eq!(r.no(), (400, no.into()), "{body}");
    }
    some().await;
    assert_eq!(b.fake.count("hello"), 0);
    assert_eq!(b.net()["why"], "first-use");

    // a plugin's typed search
    let r = b.own("POST", at, &typed).await;
    assert_eq!(r.code, 200, "{}", r.text());
    assert_eq!(
        (b.fake.count("hello"), &b.net()["state"]),
        (1, &json!("ready"))
    );
    assert_eq!(b.net()["account"]["auto"], true);

    // another device: neither the notice's end, nor sharing, nor whether it is searched
    for body in [
        r#"{"asked":true}"#,
        r#"{"share":true}"#,
        r#"{"search":false}"#,
    ] {
        let r = b.ask("PUT", "/net/example", body).await;
        assert_eq!(r.no(), (403, "not-this-computer".into()), "{body}");
    }
    let r = b.own("PUT", "/net/example", r#"{"asked":true}"#).await;
    assert_eq!((r.code, &r.json()["first"]), (200, &json!(false)));
    // its last plugin leaves: still connected, and searched no more
    let r = b.own("PUT", "/net/example", r#"{"search":false}"#).await;
    let v = r.json();
    assert_eq!(
        (&v["state"], &v["search"]),
        (&json!("ready"), &json!(false))
    );
    let pressed = q(r#","kind":"audio","first":"pressed""#);
    let r = b.own("POST", at, &pressed).await;
    assert_eq!(r.no(), (409, "no-search".into()));
    b.own("PUT", "/net/example", r#"{"search":true}"#).await;
    let r = b.own("POST", at, &pressed).await;
    assert_eq!(r.code, 200, "{}", r.text());
    assert_eq!(b.fake.count("hello"), 1);
}

const LINK: &str =
    "example://example-person/Music/Example%20Artist/Example%20Album/01%20First.flac";

/// A network that waits for its first press, and that no plugin names.
async fn unasked() -> Bridge {
    Bridge::built(u64::MAX, true, |a, server, gate| {
        let slot = Slot {
            driver: Example::makes_name(server),
            login: None,
        };
        a.net = super::start(vec![slot], gate, &a.store.dirs, true);
    })
    .await
}

#[tokio::test(flavor = "multi_thread")]
async fn a_link_is_read_by_any_page_and_opened_by_a_press_on_this_computer() {
    let b = unasked().await;
    let of = |more: Value| {
        let mut v = json!({ "link": LINK });
        v.as_object_mut()
            .unwrap()
            .extend(more.as_object().unwrap().clone());
        v.to_string()
    };
    let r = b.ask("POST", "/net/link", &of(json!({}))).await;
    let want = json!({
        "network": "example", "says": "where", "folder": false, "from": WHO, "name": "01 First.flac", "link": LINK,
    });
    assert_eq!((r.code, r.json()), (200, want));
    let r = b.own("POST", "/net/browse", &of(json!({}))).await;
    assert_eq!(r.no(), (409, "off".into()));
    let who = "AAAAAAAAAAAAAAAAAAAAAA";
    for (more, word) in [
        (json!({ "for": who }), "for"),
        (json!({ "at": "nd_x" }), "at"),
        (json!({ "network": "example" }), "network"),
        (json!({ "after": "cx" }), "after"),
        (json!({ "first": "typed" }), "first"),
        (json!({ "first": true }), "first"),
        (json!({ "link": 1 }), "link"),
        (
            json!({ "link": "example://a/../b", "first": "pressed" }),
            "link",
        ),
        (json!({ "says": "where" }), "key"),
    ] {
        let r = b.own("POST", "/net/browse", &of(more)).await;
        assert_eq!(r.no(), (400, word.into()));
    }
    // a press belongs to a link here, and not to a handle
    let r = r#"{"at":"nd_x","first":"pressed"}"#;
    let r = b.own("POST", "/net/browse", r).await;
    assert_eq!(r.no(), (400, "first".into()));
    // another device, before the first connection
    let pressed = of(json!({ "first": "pressed" }));
    let r = b.ask("POST", "/net/browse", &pressed).await;
    assert_eq!(r.no(), (403, "not-this-computer".into()));
    some().await;
    assert!(b.fake.asked.lock().unwrap().is_empty());
    assert_eq!(b.net()["why"], "first-use");

    let r = b.own("POST", "/net/browse", &pressed).await;
    assert_eq!(r.code, 200, "{}", r.text());
    let v = r.json();
    assert_eq!(v["linked"]["name"], "01 First.flac");
    let n = b.net();
    assert_eq!(
        (&n["state"], &n["search"]),
        (&json!("ready"), &json!(false))
    );
    assert_eq!((b.fake.count("hello"), b.fake.count("search")), (1, 0));
    // and after it: only this computer
    let lists = b.fake.count("list");
    let r = b.ask("POST", "/net/browse", &pressed).await;
    assert_eq!(r.no(), (403, "not-this-computer".into()));
    assert_eq!(b.fake.count("list"), lists);

    let row = &v["linked"];
    let ask = json!({ "files": [row["file"]], "count": 1, "size": row["size"] });
    let r = b.own("POST", "/net/items", &ask.to_string()).await;
    assert_eq!(r.code, 200, "{}", r.text());
    let h = r.json()["infoHash"].as_str().unwrap().to_string();
    let r = b.get(&format!("/t/{h}/0/link")).await;
    assert_eq!((r.code, &r.json()["link"]), (200, &json!(LINK)));
    let r = b.get(&format!("/t/{}/link", h.to_uppercase())).await;
    let dir = LINK.trim_end_matches("01%20First.flac");
    assert_eq!(
        (&r.json()["link"], &r.json()["folder"]),
        (&json!(dir), &json!(true))
    );
    assert_eq!(
        b.get(&format!("/t/{h}/99/link")).await.no(),
        (404, "unknown".into())
    );
    // no torrent has one
    for path in ["link", "0/link"] {
        let r = b.get(&format!("/t/{OTHER}/{path}")).await;
        assert_eq!(r.code, 404, "{path}");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_link_that_is_refused_is_not_repeated() {
    let b = Bridge::on().await;
    let long = format!("example://a-secret-name/{}", "x".repeat(2100));
    for (link, code, word) in [
        ("example://a-secret-name", 400, "link"),
        ("example://a-secret-name/../b", 400, "link"),
        ("example://a-secret-name/b%2", 400, "link"),
        (&long[..], 400, "link"),
        ("other://a-secret-name/b", 404, "no-driver"),
        ("example://example-owner/b", 409, "own"),
    ] {
        for (path, body) in [
            ("/net/link", json!({ "link": link })),
            ("/net/browse", json!({ "link": link, "first": "pressed" })),
        ] {
            let r = b.own("POST", path, &body.to_string()).await;
            assert_eq!(r.no(), (code, word.into()), "{path}");
            assert_eq!(r.json(), json!({ "error": word }));
        }
    }
    let r = b.own("POST", "/net/link", r#"{"link":"example://a/b","for":"x"}"#);
    assert_eq!(r.await.no(), (400, "key".into()));
    let big = json!({ "link": "x".repeat(20_000) }).to_string();
    assert_eq!(b.own("POST", "/net/link", &big).await.code, 413);
    assert_eq!(b.fake.count("list"), 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn what_the_account_routes_refuse() {
    let b = Bridge::new().await;
    for (path, body, code, word) in [
        ("another/account", TYPED, 404, "no-driver"),
        ("example/account", "[]", 400, "body"),
        ("example/account", "{}", 400, "kind"),
        (
            "example/account",
            r#"{"kind":"mine","share":false}"#,
            400,
            "kind",
        ),
        ("example/account", r#"{"kind":"fresh"}"#, 400, "share"),
        (
            "example/account",
            r#"{"kind":"fresh","share":false,"user":"a"}"#,
            400,
            "key",
        ),
        (
            "example/account",
            r#"{"kind":"fresh","share":false,"make":true}"#,
            400,
            "key",
        ),
        (
            "example/account",
            r#"{"kind":"fresh","share":false,"why":1}"#,
            400,
            "key",
        ),
        (
            "example/account",
            r#"{"kind":"own","share":false,"pass":"a"}"#,
            400,
            "user",
        ),
        (
            "example/account",
            r#"{"kind":"own","share":false,"user":"a"}"#,
            400,
            "pass",
        ),
        (
            "example/account",
            r#"{"kind":"own","share":false,"user":"a","make":true}"#,
            400,
            "make",
        ),
        (
            "example/account",
            r#"{"kind":"kept","share":false,"user":"a","make":false}"#,
            400,
            "make",
        ),
        (
            "example/account",
            r#"{"kind":"kept","share":false,"user":"a","pass":"b","make":true}"#,
            400,
            "make",
        ),
        (
            "example/account",
            r#"{"kind":"own","share":false,"user":"a\nb","pass":"c"}"#,
            400,
            "user",
        ),
        (
            "example/account",
            r#"{"kind":"own","share":false,"user":"a","pass":""}"#,
            400,
            "pass",
        ),
    ] {
        let r = b.own("PUT", &format!("/net/{path}"), body).await;
        assert_eq!(r.no(), (code, word.into()), "{body}");
        assert!(!r.text().contains("a-typed-word"));
    }
    b.gate.stop(true);
    let r = b.own("PUT", "/net/example/account", TYPED).await;
    assert_eq!(r.no(), (409, "stopped".into()));
    some().await;
    assert_eq!(b.fake.count("hello"), 0);
}

/// Signed in with a typed login, and everything a page can write out of it: its export and its backup are made of these answers.
#[tokio::test(flavor = "multi_thread")]
async fn no_answer_that_an_export_is_made_of_has_a_login() {
    let b = signed_in().await;
    for path in [
        "/state",
        "/bridge",
        "/downloads",
        "/library",
        "/net/drivers",
    ] {
        let r = b.get(path).await;
        assert_eq!(r.code, 200, "{path}");
        let t = r.text();
        assert!(
            !t.contains("example-typed") && !t.contains("a-typed-word"),
            "{path}"
        );
    }
    let t = b.get("/net").await.text();
    assert!(t.contains("example-typed") && !t.contains("a-typed-word"));
}

/// The bridge's own copy of the library, and every other file but the one that is for it.
#[tokio::test(flavor = "multi_thread")]
async fn no_copy_of_the_library_and_no_other_file_has_a_login() {
    let b = signed_in().await;
    let doc = json!({ "full": true, "items": [{ "h": OTHER, "u": 1 }] });
    let r = b.ask("POST", "/library", &doc.to_string()).await;
    assert_eq!((r.code, &r.json()["accepted"]), (200, &json!(1)));
    b.app.library.as_ref().unwrap().save();
    let copy = std::fs::read_to_string(b.app.store.dirs.data.join("library.json"));
    assert!(copy.unwrap().contains(OTHER));
    let mut seen = 0;
    let mut dirs = vec![b.dir.clone()];
    while let Some(d) = dirs.pop() {
        for e in std::fs::read_dir(d).unwrap().flatten() {
            if e.path().is_dir() {
                dirs.push(e.path());
                continue;
            }
            let t = std::fs::read(e.path()).unwrap_or_default();
            let t = String::from_utf8_lossy(&t);
            let its = e.file_name() == "net-example.json";
            assert_eq!(t.contains("a-typed-word"), its, "{:?}", e.file_name());
            assert_eq!(t.contains("example-typed"), its, "{:?}", e.file_name());
            seen += usize::from(its);
        }
    }
    assert_eq!(seen, 1);
}

/// Every line goes through `redact` on its way to the file that a user sends for help.
#[tokio::test(flavor = "multi_thread")]
async fn no_line_of_the_log_has_a_login() {
    let b = signed_in().await;
    let mut all = vec![("example-typed".to_string(), "a-typed-word".to_string())];
    let r = b.own(
        "PUT",
        "/net/example/account",
        r#"{"kind":"fresh","share":false}"#,
    );
    assert_eq!(r.await.code, 202);
    until("a made name", || b.fake.count("hello") == 2).await;
    until("ready", || b.net()["state"] == "ready").await;
    {
        let asked = b.fake.asked.lock().unwrap();
        let v = asked.iter().rfind(|v| v["do"] == "hello").unwrap();
        let text = |k: &str| v[k].as_str().unwrap().to_string();
        all.push((text("user"), text("pass")));
    }
    for forgotten in [false, true] {
        if forgotten {
            let r = b.own("DELETE", "/net/example/account", "").await;
            assert_eq!(r.code, 204);
        }
        for (user, pass) in &all {
            let line = format!("hello {user} with {pass}: \"{user}\" x{pass}x");
            let line = crate::log::redact(&line);
            assert!(!line.contains(&**user) && !line.contains(&**pass), "{line}");
        }
    }
}

/// With an account that somebody typed, once it is written.
async fn signed_in() -> Bridge {
    let b = Bridge::new().await;
    let r = b.own("PUT", "/net/example/account", TYPED).await;
    assert_eq!(r.code, 202, "{}", r.text());
    until("ready", || b.net()["state"] == "ready").await;
    let f = b.app.store.dirs.data.join("net-example.json");
    until("written", || {
        std::fs::read_to_string(&f)
            .is_ok_and(|t| t.contains("\"next\":[]") && t.contains("a-typed-word"))
    })
    .await;
    b
}

#[tokio::test(flavor = "multi_thread")]
async fn another_copy_over_the_routes() {
    let b = Bridge::on().await;
    let theirs = flac(MB + 777, 99);
    b.fake
        .share("example-friend", DIR, "First.flac", theirs.clone());
    let song = json!({ "artist": "Example Artist", "title": "First", "duration": 10, "q": "full" });
    let rows = b.rows().await;
    let first = rows.iter().find(|r| r["name"] == "01 First.flac").unwrap();
    let make = |want: Value| {
        json!({ "files": [first["file"]], "count": 1, "size": first["size"], "mode": "stream", "want": want })
            .to_string()
    };
    for bad in [
        json!([]),
        json!([song, song]),
        json!([{ "title": "First" }]),
        song.clone(),
    ] {
        let r = b.own("POST", "/net/items", &make(bad)).await;
        assert_eq!(r.no(), (400, "want".into()));
    }
    // what lets the bridge act by itself is said on this computer
    let away = b.ask("POST", "/net/items", &make(json!([song]))).await;
    assert_eq!(away.no(), (403, "not-this-computer".into()));
    let r = b.own("POST", "/net/items", &make(json!([song]))).await;
    let v = r.json();
    let h = v["infoHash"].as_str().unwrap().to_string();
    let (path, at) = (format!("/t/{h}/0"), format!("/t/{h}/0/copy"));
    let v = b.get(&at).await.json();
    assert_eq!(
        (&v["copy"], &v["want"]["title"]),
        (&Value::Null, &json!("First"))
    );
    // a library document says nothing of a song: no key for it
    let doc = json!({ "h": h, "nw": {}, "list": [], "select": [0], "want": [song] }).to_string();
    assert_eq!(b.ask("POST", "/net/items", &doc).await.no().1, "key");

    let r = b.range(&path, "bytes=0-99").await;
    let tag = r.says("etag").to_string();
    assert!(tag.starts_with('"') && r.code == 206);
    let ranged = |tag: String| {
        let uri = format!("/{}{path}", b.app.token);
        let req = Request::builder().uri(uri);
        let req = req.header(header::RANGE, "bytes=100-199");
        b.send(req.header(header::IF_RANGE, tag), "")
    };
    let r = ranged(tag.clone()).await;
    assert_eq!((r.code, r.body.len()), (206, 100));

    let ask = json!({ "h": h, "i": 0 }).to_string();
    let away = b.ask("POST", "/net/find", &ask).await;
    assert_eq!(away.no(), (403, "not-this-computer".into()));
    let alone = json!({ "want": song }).to_string();
    assert_eq!(b.ask("POST", "/net/find", &alone).await.code, 200);
    let v = b.own("POST", "/net/find", &ask).await.json();
    assert_eq!(v["searches"][0]["net"], "example");
    let sid = v["searches"][0]["search"].as_str().unwrap().to_string();
    let mut row = Value::Null;
    until("done", || {
        let v = futures(b.app.net.results(&sid, 0, 200, std::time::Duration::ZERO));
        let all = v["items"].as_array().unwrap();
        row = all
            .iter()
            .find(|r| r["fromName"] == "example-friend")
            .cloned()
            .unwrap_or_default();
        v["done"] == true
    })
    .await;
    assert_eq!(row["fit"], "song");
    let good = json!({ "file": row["file"] }).to_string();
    for (at, body, code, word) in [
        (&*at, "{}", 400, "file"),
        (&at, r#"{"file":7}"#, 400, "file"),
        (&at, r#"{"file":"nf_none"}"#, 404, "unknown"),
        // whose it is, is never taken from outside
        (
            &at,
            r#"{"source":"example-friend","folder":"x","name":"First.flac"}"#,
            400,
            "key",
        ),
        (&format!("/t/{h}/9/copy"), &good, 404, "no such file"),
    ] {
        let r = b.own("PUT", at, body).await;
        assert_eq!(r.no(), (code, word.into()), "{body}");
    }
    let away = b.ask("PUT", &at, &good).await;
    assert_eq!(away.no(), (403, "not-this-computer".into()));
    let r = b.own("PUT", &at, &good).await;
    assert_eq!(
        (r.code, &r.json()["copy"][1]),
        (200, &json!("example-friend"))
    );
    // who began with the first copy gets the whole of this one, and never a part to put behind those bytes
    let r = ranged(tag.clone()).await;
    assert_eq!((r.code, r.body == theirs), (200, true));
    assert_ne!(r.says("etag"), tag);
    let v = b.get("/state").await.json();
    assert!(!v.to_string().contains("example-friend"));
    let v = crate::store::refresh_downloads(&b.app);
    assert_eq!((&v["moved"], &v["arrived"]), (&json!([]), &json!([])));
}

fn futures<T>(f: impl std::future::Future<Output = Result<T, super::layer::No>>) -> T {
    let on = tokio::runtime::Handle::current();
    let r = tokio::task::block_in_place(|| on.block_on(f));
    r.unwrap_or_else(|e| panic!("{}", e.1))
}

#[tokio::test(flavor = "multi_thread")]
async fn what_is_looked_for_over_the_routes() {
    let b = Bridge::on().await;
    let song = json!({ "artist": "Example Artist", "title": "Late Song", "q": "low" });
    let good = json!({ "want": song }).to_string();
    let away = b.ask("POST", "/net/example/looking", &good).await;
    assert_eq!(away.no(), (403, "not-this-computer".into()));
    let r = b.own("POST", "/net/example/looking", &good).await;
    assert_eq!(
        (r.code, &r.json()["want"]["title"]),
        (200, &json!("Late Song"))
    );
    let id = r.json()["id"].as_str().unwrap().to_string();
    let v = b.get("/net/example/looking").await.json();
    assert_eq!(
        (&v["max"], v["items"].as_array().unwrap().len()),
        (&json!(10), 1)
    );
    let none = "00".repeat(20);
    for path in ["/net/find", "/net/example/looking"] {
        for (body, code, word) in [
            (json!({}), 400, "want"),
            (
                json!({ "want": { "artist": "a", "title": "b" } }),
                400,
                "want",
            ),
            (json!({ "want": song, "source": "somebody" }), 400, "key"),
            (json!({ "want": song, "h": "../x", "i": 0 }), 400, "h"),
            (json!({ "want": song, "h": none }), 400, "i"),
            (json!({ "want": song, "h": none, "i": 0 }), 404, "unknown"),
        ] {
            let r = b.own("POST", path, &body.to_string()).await;
            assert_eq!(r.no(), (code, word.into()), "{path} {body}");
        }
    }
    let at = format!("/net/example/looking/{id}");
    assert_eq!(b.ask("DELETE", &at, "").await.code, 403);
    assert_eq!(b.own("DELETE", &at, "").await.code, 204);
    assert_eq!(b.own("DELETE", &at, "").await.no(), (404, "unknown".into()));
}

/// Two songs as a torrent that is whole in the cache. `private`: with the mark of a private one.
async fn songs(b: &Bridge, names: [&str; 2], private: bool) -> String {
    songs_of(b, names, private, 50_000).await
}

async fn songs_of(b: &Bridge, names: [&str; 2], private: bool, len: usize) -> String {
    use crate::store::test_support::{test_register, test_torrent};
    let files = names.map(|n| (n, flac(len + n.len(), 1)));
    let made = b.dir.join("made");
    std::fs::create_dir_all(&made).unwrap();
    let mut info = test_torrent(&made, &files);
    if private {
        info.pop();
        info.extend(b"7:privatei1ee");
    }
    let h = crate::store::parse_info(&info).unwrap().hash;
    let hx = crate::nearby::hex(&h.0);
    let to = b.app.store.torrent_dir(&hx);
    std::fs::create_dir_all(&to).unwrap();
    for (n, bytes) in &files {
        std::fs::write(to.join(n), bytes).unwrap();
    }
    let t = test_register(&b.app, &info).await;
    t.wait_until_initialized().await.unwrap();
    until("whole", || {
        let v = crate::store::have_ranges(&b.app, &hx, 0);
        v.is_ok_and(|v| v["complete"] == true)
    })
    .await;
    hx
}

#[tokio::test(flavor = "multi_thread")]
async fn music_is_listed_signed_out_and_left_out_by_the_owner() {
    let b = Bridge::new().await;
    let h = songs(&b, ["one.flac", "two.flac"], false).await;
    let secret = songs(&b, ["three.flac", "four.flac"], true).await;
    let summary = async || b.get("/net/example/shared/summary").await.json();
    let v = summary().await;
    assert_eq!(
        (&v["albums"], &v["songs"], &v["left"], &v["why"]),
        (&json!(0), &json!(0), &json!(0), &json!("unnamed"))
    );
    let named = |files: Value| json!({ "kind": "music", "artist": "Example Artist", "album": "Example Album", "files": files });
    let both = json!({ "0": "01 One", "1": "02 Two" });
    let v = json!({ &h: named(both.clone()), &secret: named(both.clone()), OTHER: named(both) });
    let r = b.ask("PUT", "/net/shared/names", &v.to_string()).await;
    assert_eq!(
        (r.code, r.json()),
        (200, json!({ "taken": 1, "saved": true }))
    );
    let v = summary().await;
    assert_eq!(
        (&v["albums"], &v["songs"], &v["why"]),
        (&json!(1), &json!(2), &Value::Null)
    );
    let rows = async || {
        let v = b.get("/net/example/shared").await.json();
        assert_eq!(v["next"], Value::Null);
        let all = v["items"].as_array().unwrap().clone().into_iter();
        let of = |h: &str| -> Vec<Value> {
            all.clone()
                .filter(|r| r["h"] == *h)
                .map(|r| r["state"].clone())
                .collect()
        };
        (of(&h), of(&secret))
    };
    assert_eq!(
        rows().await,
        (vec![json!("shared"); 2], vec![json!("private"); 2])
    );
    let text = b.get("/net/example/shared").await.text();
    assert!(text.contains("Example Artist") && !text.contains("three.flac"));

    // less is for every page, more for the one on this computer
    let (no, yes) = (r#"{"share":false}"#, r#"{"share":true}"#);
    let one = format!("/net/shared/{h}/0");
    let r = b.ask("PUT", &one[..], no).await;
    assert_eq!((r.code, r.json()), (200, json!({ "saved": true })));
    assert_eq!(rows().await.0, [json!("left"), json!("shared")]);
    let artist = |share: bool| json!({ "artist": "example artist", "share": share }).to_string();
    let no_artist = artist(false);
    let press = || b.ask("PUT", "/net/shared/artist", &no_artist);
    let r = press().await;
    assert_eq!(r.code, 200);
    assert_eq!(r.json(), json!({ "saved": true, "took": 1 }));
    assert_eq!(rows().await.0, vec![json!("left"); 2]);
    assert_eq!(press().await.json()["took"], 0, "a second press");
    let r = b.own("PUT", "/net/shared/artist", &artist(true)).await;
    assert_eq!(r.json(), json!({ "saved": true }));
    assert_eq!(rows().await.0, [json!("left"), json!("shared")]);
    // it holds before anything is counted, also when the tab is closed at once
    {
        let _slow = b.app.net.share.making.lock().await;
        let gone = tokio::time::timeout(Duration::ZERO, press()).await;
        assert!(gone.is_err());
        let file = b.app.store.dirs.data.join("net-left.json");
        let left = || std::fs::read_to_string(&file).is_ok_and(|l| l.contains("example artist"));
        until("left out", left).await;
    }
    assert_eq!(rows().await.0, vec![json!("left"); 2]);
    for (m, path, body) in [
        ("PUT", &one[..], yes),
        ("PUT", &format!("/net/shared/{h}")[..], yes),
        ("PUT", "/net/shared/artist", &artist(true)[..]),
        ("POST", "/net/shared/looked", ""),
        ("PUT", "/net/example", yes),
    ] {
        let r = b.ask(m, path, body).await;
        assert_eq!(r.no(), (403, "not-this-computer".into()), "{path}");
    }
    for path in [&one[..], &format!("/net/shared/{h}")[..]] {
        let r = b.own("PUT", path, yes).await;
        let by = json!({ "error": "artist-left", "artists": ["Example Artist"] });
        assert_eq!((r.code, r.json()), (409, by), "{path}");
    }
    assert_eq!(
        b.own("PUT", "/net/shared/artist", &artist(true)).await.code,
        200
    );
    assert_eq!(
        b.own("PUT", &format!("/net/shared/{h}")[..], yes)
            .await
            .code,
        200
    );
    assert_eq!(rows().await.0, vec![json!("shared"); 2]);
    assert_eq!(b.own("POST", "/net/shared/looked", "").await.code, 204);

    // of a torrent that is gone nothing is known, and only here the list is cleared of it
    assert_eq!(b.ask("POST", "/net/shared/gone", "").await.code, 403);
    let r = b.own("POST", "/net/shared/gone", "").await;
    assert_eq!(
        (r.code, r.json()),
        (200, json!({ "dropped": 0, "saved": true }))
    );
    let r = b.own("PUT", &format!("/net/shared/{OTHER}"), yes).await;
    assert_eq!(r.no(), (404, "unknown".into()));
    // a torrent with a tracker of its own, and what another Mote asked for while its book cannot be read
    let own = |t: Vec<String>| {
        let mut i = b.app.store.index.lock().unwrap();
        i.torrents.get_mut(&h).unwrap().trackers = t;
    };
    let fresh = async || {
        // the list is made anew when something was changed
        b.ask("PUT", &one[..], no).await;
        b.own("PUT", &one[..], yes).await;
        rows().await.0
    };
    own(vec!["udp://tracker.example.org:1".into()]);
    assert_eq!(fresh().await, vec![json!("tracker"); 2]);
    own(vec![]);
    let record = |all: Option<bool>, asked: &[u32]| {
        let mut i = b.app.store.index.lock().unwrap();
        let o = &mut i.torrents.get_mut(&h).unwrap().origin;
        *o = Some(crate::cache::Origin {
            all,
            asked: asked.iter().copied().collect(),
            ..Default::default()
        });
    };
    record(Some(false), &[]);
    assert_eq!(fresh().await, vec![json!("tracker"); 2]);
    record(None, &[]);
    assert_eq!(fresh().await, vec![json!("untold"); 2]);
    record(Some(true), &[1]);
    assert_eq!(fresh().await, [json!("shared"), json!("asked")]);
    record(Some(true), &[]);
    std::fs::write(b.app.store.dirs.data.join("wants.json"), "x").unwrap();
    assert_eq!(fresh().await, vec![json!("asked"); 2]);

    for (m, path, body, code, word) in [
        ("GET", "/net/unknown/shared", "", 404, "no-driver"),
        ("GET", "/net/example/shared?after=x", "", 400, "after"),
        ("GET", "/net/example/shared?limit=x", "", 400, "limit"),
        ("PUT", "/net/shared/names", "[]", 400, "body"),
        (
            "PUT",
            "/net/shared/names",
            r#"{"x":{"kind":null}}"#,
            400,
            "h",
        ),
        ("PUT", "/net/shared/xyz", no, 400, "h"),
        (
            "PUT",
            &format!("/net/shared/{OTHER}")[..],
            no,
            404,
            "unknown",
        ),
        ("PUT", &format!("/net/shared/{h}/2")[..], no, 404, "unknown"),
        ("PUT", &format!("/net/shared/{h}/x")[..], no, 400, "i"),
        ("PUT", &one[..], r#"{"share":1}"#, 400, "share"),
        ("PUT", &one[..], r#"{"share":false,"x":1}"#, 400, "key"),
        ("PUT", "/net/shared/artist", no, 400, "artist"),
        (
            "PUT",
            "/net/shared/artist",
            r#"{"artist":"Unknown Artist","share":false}"#,
            409,
            "no-artist",
        ),
    ] {
        let r = b.ask(m, path, body).await;
        assert_eq!(r.no(), (code, word.into()), "{m} {path} {body}");
    }
    let long = "x".repeat(256 * 1024 + 1);
    assert_eq!(b.ask("PUT", "/net/shared/names", &long).await.code, 413);
    assert!(
        b.fake.asked.lock().unwrap().is_empty(),
        "nothing was sent to anybody"
    );

    // "off" holds, also with a word on sharing that has nothing to do
    b.app.net.turn(0, true);
    let r = b
        .ask("PUT", "/net/example", r#"{"on":false,"share":false}"#)
        .await;
    assert_eq!((r.code, r.json()["on"].clone()), (200, json!(false)));
}

/// The owner vouches for what nobody can tell of: for one item or for all that they saw, only on this computer, and never against what is
/// known.
#[tokio::test(flavor = "multi_thread")]
async fn the_owner_vouches_for_what_nobody_can_tell_of() {
    let b = Bridge::new().await;
    let h = songs(&b, ["one.flac", "two.flac"], false).await;
    let g = songs(&b, ["five.flac", "sixth.flac"], false).await;
    let secret = songs(&b, ["three.flac", "four.flac"], true).await;
    let origin = |h: &str, o: Option<crate::cache::Origin>| {
        let mut i = b.app.store.index.lock().unwrap();
        i.torrents.get_mut(h).unwrap().origin = o;
        drop(i);
        b.app.net.share.changed();
    };
    let of = |all: Option<bool>, asked: &[u32]| {
        Some(crate::cache::Origin {
            all,
            asked: asked.iter().copied().collect(),
            ..Default::default()
        })
    };
    let name = async |h: &str| {
        let v = json!({ h: { "kind": "music", "artist": "Example Artist", "album": h[..8], "files": { "0": "One", "1": "Two" } } });
        b.ask("PUT", "/net/shared/names", &v.to_string()).await
    };
    for h in [&h, &g, &secret] {
        origin(h, None);
        name(h).await;
    }
    let untold = async || {
        let v = b.get("/net/example/shared/summary").await.json();
        (v["songs"].clone(), v["untold"].clone())
    };
    let vouch = async |k: &str, v: &str| {
        b.own("POST", "/net/shared/vouch", &json!({ k: v }).to_string())
            .await
    };
    let count = |r: Answer| (r.code, r.json()["items"].clone());

    // both from before, the private one is not even asked about
    let (shared, u) = untold().await;
    assert_eq!(
        (shared, &u["items"], &u["albums"], &u["songs"]),
        (json!(0), &json!(2), &json!(2), &json!(4))
    );
    let saw = u["all"].as_str().unwrap().to_string();
    for body in [json!({ "h": h }), json!({ "all": saw })] {
        let r = b.ask("POST", "/net/shared/vouch", &body.to_string()).await;
        assert_eq!(r.no(), (403, "not-this-computer".into()));
    }

    // one that came after the page looked: nothing is taken for seen
    origin(&g, of(Some(true), &[]));
    let one = untold().await.1["all"].as_str().unwrap().to_string();
    origin(&g, None);
    assert_eq!(vouch("all", &one).await.no(), (409, "changed".into()));
    assert_eq!(untold().await.1["items"], 2);
    // one of what they saw became one that nobody can vouch for, a moment ago: the list is made anew
    assert_eq!(untold().await.1["all"], json!(saw));
    b.app
        .store
        .index
        .lock()
        .unwrap()
        .torrents
        .get_mut(&g)
        .unwrap()
        .origin = of(Some(false), &[]);
    assert_eq!(vouch("all", &saw).await.no(), (409, "changed".into()));
    let saw = untold().await.1["all"].as_str().unwrap().to_string();
    assert_eq!(count(vouch("all", &saw).await), (200, json!(1)));
    let (shared, u) = untold().await;
    assert_eq!((shared, &u["items"]), (json!(2), &json!(0)));
    assert_eq!(
        count(vouch("h", &h).await),
        (200, json!(0)),
        "nothing more to say"
    );
    // a press may name the songs, and then all of them must be listed
    origin(&h, None);
    let files = async |f: Value| {
        let body = json!({ "h": h, "files": f }).to_string();
        b.own("POST", "/net/shared/vouch", &body).await
    };
    assert_eq!(files(json!([1, 7])).await.no(), (409, "changed".into()));
    assert_eq!(untold().await.0, 0, "none of them was taken");
    assert_eq!(
        files(json!([1])).await.json(),
        json!({ "items": 1, "songs": 1 })
    );
    let (shared, u) = untold().await;
    assert_eq!((shared, &u["songs"]), (json!(1), &json!(1)));
    assert_eq!(files(json!([0, 1])).await.no(), (409, "changed".into()));
    for f in [json!([]), json!(1), json!([-1]), Value::Null] {
        assert_eq!(files(f).await.no(), (400, "files".into()));
    }
    // the word was for these songs: what was not whole, left out or without a name then has to be vouched for on its own
    let one = |i: u32| format!("/net/shared/{h}/{i}");
    origin(&h, None);
    b.ask("PUT", &one(1), r#"{"share":false}"#).await;
    let r = vouch("h", &h).await;
    assert_eq!(r.json(), json!({ "items": 1, "songs": 1 }));
    assert_eq!(untold().await.0, 1);
    b.own("PUT", &one(1), r#"{"share":true}"#).await;
    let (shared, u) = untold().await;
    assert_eq!((shared, &u["songs"]), (json!(1), &json!(1)));
    assert_eq!(count(vouch("h", &h).await), (200, json!(1)));
    assert_eq!(untold().await.0, 2);
    // and "not all" takes it back
    b.app
        .store
        .index
        .lock()
        .unwrap()
        .torrents
        .get_mut(&h)
        .unwrap()
        .tell(Some(false));
    b.app.net.share.changed();
    assert_eq!(untold().await.0, 0);

    // each refusal alone
    assert_eq!(vouch("h", &secret).await.no(), (409, "private".into()));
    let one = json!({ "h": secret, "files": [0] }).to_string();
    let r = b.own("POST", "/net/shared/vouch", &one).await;
    assert_eq!(r.no(), (409, "private".into()));
    assert_eq!(
        vouch("h", &g).await.no(),
        (409, "tracker".into()),
        "not all"
    );
    origin(&g, None);
    let tracker = |t: Vec<String>| {
        b.app
            .store
            .index
            .lock()
            .unwrap()
            .torrents
            .get_mut(&g)
            .unwrap()
            .trackers = t
    };
    tracker(vec!["udp://tracker.example.org:1".into()]);
    assert_eq!(
        vouch("h", &g).await.no(),
        (409, "tracker".into()),
        "off the list"
    );
    tracker(vec![crate::trackers::public_list()[0].clone(); 32]);
    assert_eq!(vouch("h", &g).await.no(), (409, "tracker".into()), "cut");
    tracker(vec![]);
    origin(&g, of(None, &[0, 1]));
    assert_eq!(vouch("h", &g).await.no(), (409, "asked".into()));
    origin(&g, of(None, &[1]));
    assert_eq!(count(vouch("h", &g).await), (200, json!(1)));
    assert_eq!(untold().await.0, 1, "the one that was asked for stays out");
    origin(&g, None);
    std::fs::write(b.app.store.dirs.data.join("wants.json"), "x").unwrap();
    assert_eq!(
        vouch("h", &g).await.no(),
        (409, "asked".into()),
        "nobody can read who asked"
    );
    assert_eq!(vouch("h", OTHER).await.no(), (404, "unknown".into()));
    for (body, word) in [
        ("{}", "h"),
        (r#"{"h":"x"}"#, "h"),
        (r#"{"h":"x","all":"x"}"#, "h"),
        (r#"{"all":1}"#, "all"),
        (r#"{"all":"x","files":[0]}"#, "files"),
        (r#"{"x":1}"#, "key"),
        ("[]", "body"),
    ] {
        assert_eq!(
            b.own("POST", "/net/shared/vouch", body).await.no(),
            (400, word.into()),
            "{body}"
        );
    }
    assert!(
        b.fake.asked.lock().unwrap().is_empty(),
        "nothing was sent to anybody"
    );
}

/// When the index is lost, an entry made again knows less than the one before: who asked for its files nobody can tell, and that a
/// tracker may be missing is still known.
#[tokio::test(flavor = "multi_thread")]
async fn an_entry_made_again_after_a_lost_index_opens_nothing() {
    let b = Bridge::new().await;
    let h = songs(&b, ["one.flac", "two.flac"], false).await;
    let g = songs(&b, ["five.flac", "sixth.flac"], false).await;
    let add = async |h: &str, told: &str| {
        let r = b
            .own(
                "POST",
                "/t",
                &format!("magnet:?xt=urn:btih:{h}&x.mote={told}"),
            )
            .await;
        assert_eq!(r.code, 200, "{}", r.text());
    };
    let origin = |h: &str| b.app.store.entry(h).unwrap().origin.unwrap();
    add(&g, "part").await;
    assert_eq!(origin(&g).all, Some(false));
    assert_eq!((origin(&h).all, origin(&h).before), (Some(true), [].into()));
    // a tracker off the public list, which the engine never had: seen when it is added again, or at a start
    let s = songs(&b, ["seven.flac", "eighth.flac"], false).await;
    let t = songs(&b, ["nine.flac", "tenth.flac"], false).await;
    for h in [&s, &t] {
        let mut i = b.app.store.index.lock().unwrap();
        i.torrents.get_mut(h).unwrap().trackers = vec!["https://tracker.example.org/a".into()];
    }
    for _ in 0..2 {
        add(&s, "all").await;
        assert_eq!(origin(&s).all, Some(true), "its own link says all of them");
    }
    b.app.store.index.lock().unwrap().torrents.remove(&s);
    crate::store::reconcile(&b.app).await;
    assert_eq!(origin(&s).all, Some(false), "marked when it was added");
    b.app.store.index.lock().unwrap().torrents.clear();
    crate::store::reconcile(&b.app).await;
    assert_eq!((origin(&h).all, origin(&h).before), (None, [0, 1].into()));
    for h in [&s, &t] {
        assert_eq!(origin(h).all, Some(false), "nobody can vouch for it");
    }
    assert_eq!(origin(&g).all, Some(false), "it does not become unknown");
    // its magnet opened again says nothing of who asked
    add(&h, "all").await;
    assert_eq!(
        (origin(&h).all, origin(&h).before),
        (Some(true), [0, 1].into())
    );
    add(&g, "all").await;
    assert_eq!(origin(&g).all, Some(false));
    // removed by the owner and added anew: nothing of it is left
    let r = b.own("DELETE", &format!("/t/{g}?kept=delete"), "").await;
    assert!(r.code < 300, "{}", r.text());
    let g = songs(&b, ["five.flac", "sixth.flac"], false).await;
    assert_eq!((origin(&g).all, origin(&g).before), (Some(true), [].into()));
}

/// Over the real server and a real torrent: what others get, and what they never learn.
#[tokio::test(flavor = "multi_thread")]
async fn others_fetch_a_torrents_song_and_learn_nothing_else_of_it() {
    const BIG: usize = 24 * MB;
    let b = Bridge::on().await;
    let h = songs_of(&b, ["Path One.flac", "Path Two.flac"], false, BIG).await;
    let hidden = songs(&b, ["Private One.flac", "Private Two.flac"], true).await;
    let two = |t: &str| json!({ "0": format!("01 {t}"), "1": format!("02 Hidden Artist - {t}") });
    let v = json!({
        &h: { "kind": "music", "artist": "Hidden Artist", "artistShown": false, "album": "Open Album", "files": two("Song") },
        &hidden: { "kind": "music", "artist": "Private Artist", "files": two("Private") },
    });
    let names = v;
    b.ask("PUT", "/net/shared/names", &names.to_string()).await;
    let r = b.own("PUT", "/net/example", r#"{"share":true}"#).await;
    assert_eq!(r.code, 200, "{}", r.text());
    let f = &b.fake;
    let told = || f.shares.lock().unwrap().last().copied();
    until("told", || told() == Some((2, 1))).await;
    let id = f.want(json!({ "want": "list", "who": "one" }));
    until("the list", || f.answer(id, "found").is_some()).await;
    let first = "Music\\Unknown Artist\\Open Album\\01 Song.flac";
    let files = json!([
        [first, BIG + 13],
        ["Music\\Unknown Artist\\Open Album\\Track 2.flac", BIG + 13]
    ]);
    assert_eq!(f.answer(id, "found").unwrap()["files"], files);
    // by its name, its path, its artist: nobody finds what he may not know
    let mut none = Vec::new();
    for text in ["hidden", "private", "path one", &h, &hidden] {
        none.push(f.want(json!({ "want": "search", "who": "one", "text": text })));
    }
    for name in [
        "Music\\Hidden Artist\\Open Album\\01 Song.flac",
        "Music\\Private Artist\\Unknown Album\\01 Private.flac",
        "Private One.flac",
        "Music\\Nobody\\Nothing\\01 None.flac",
    ] {
        let id = f.wants_file("one", name, 0);
        until("no", || f.answer(id, "no").is_some()).await;
        let mut no = f.answer(id, "no").unwrap();
        no.as_object_mut().unwrap().retain(|k, _| k == "why");
        assert_eq!(no, json!({ "why": "not-shared" }), "{name}");
    }
    assert!(none.iter().all(|id| f.answer(*id, "found").is_none()));
    let going = async || {
        f.takes.send_replace(100_000);
        let id = f.wants_file("one", first, 0);
        until("on its way", || f.given(id).bytes.len() == 100_000).await;
        id
    };
    let pinned = || crate::store::test_support::test_pinned(&b.app, &h);
    let cut = async |id: u64| {
        f.takes.send_replace(usize::MAX);
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert!(f.given(id).bytes.len() < BIG);
    };
    let now = async || b.get("/net/example/uploads").await.json()["now"].clone();

    // whole, and the item stays meanwhile
    let id = going().await;
    assert!(pinned());
    let v = now().await;
    assert_eq!(
        (&v[0]["as"], &v[0]["length"]),
        (&json!(first), &json!(BIG + 13))
    );
    f.takes.send_replace(usize::MAX);
    until("sent", || f.given(id).ended).await;
    assert!(f.given(id).bytes == flac(BIG + 13, 1));
    until("over", || !b.app.net.sends.going(&h)).await;

    // the bridge's own limit holds, whatever the network's is
    let ops = &b.app.session.ratelimits;
    for limit in ["0", "1000000000"] {
        ops.set_upload_bps(std::num::NonZeroU32::new(1_000_000));
        let what = format!(r#"{{"limit":{limit}}}"#);
        assert_eq!(b.own("PUT", "/net/example", &what).await.code, 200);
        let t = std::time::Instant::now();
        let id = f.wants_file("one", first, BIG as u64 - 3_000_000);
        until("sent", || f.given(id).ended).await;
        // 3 MB, and one second's worth is free
        assert!(
            t.elapsed() > Duration::from_millis(1_500),
            "{:?}",
            t.elapsed()
        );
    }
    ops.set_upload_bps(None);
    until("over", || !b.app.net.sends.going(&h)).await;

    // every way to end it has done so before it is answered
    let (no, yes) = (r#"{"share":false}"#, r#"{"share":true}"#);
    let one = format!("/net/shared/{h}/0");
    let all = format!("/net/shared/{h}");
    let artist = |s: bool| json!({ "artist": "hidden artist", "share": s }).to_string();
    for (path, less, more) in [
        (&one[..], no, yes),
        (&all[..], no, yes),
        ("/net/shared/artist", &artist(false)[..], &artist(true)[..]),
        ("/net/example", no, yes),
    ] {
        let id = going().await;
        assert_eq!(b.ask("PUT", path, less).await.code, 200, "{path}");
        assert_eq!(now().await, json!([]), "{path}");
        cut(id).await;
        assert_eq!(b.own("PUT", path, more).await.code, 200, "{path}");
        until("shared again", || told() == Some((2, 1))).await;
    }
    // less from every page, more only from this computer
    let up = async || b.net()["uploads"].clone();
    for (own, body, code) in [
        (false, r#"{"slots":3}"#, 403),
        (false, r#"{"limit":20000}"#, 200),
        (false, r#"{"limit":0}"#, 403),
        (false, r#"{"slots":1,"limit":16384}"#, 200),
        (true, r#"{"slots":3,"limit":0}"#, 200),
    ] {
        let r = match own {
            true => b.own("PUT", "/net/example", body).await,
            false => b.ask("PUT", "/net/example", body).await,
        };
        assert_eq!(r.code, code, "{body}");
    }
    assert_eq!(
        (&up().await["slots"], &up().await["limit"]),
        (&json!(3), &json!(0))
    );
    let id = going().await;
    let uid = now().await[0]["id"].as_str().unwrap().to_string();
    let end = format!("/net/example/uploads/{uid}");
    assert_eq!(b.ask("DELETE", &end, "").await.code, 204);
    assert_eq!(b.ask("DELETE", &end, "").await.code, 404);
    cut(id).await;
    // one of its trackers was held back, as another Mote says now: nothing of it goes out any more
    let id = going().await;
    let magnet = format!("magnet:?xt=urn:btih:{h}&x.mote=part");
    assert_eq!(b.ask("POST", "/t?trackers=1", &magnet).await.code, 200);
    assert_eq!(now().await, json!([]));
    cut(id).await;
    until("told less", || told() == Some((0, 0))).await;

    // of all that anybody was told, nothing says what it is
    let said = json!(*f.asked.lock().unwrap()).to_string().to_lowercase();
    assert!(said.contains("open album"));
    let dir = b.dir.file_name().unwrap().to_string_lossy().to_lowercase();
    for word in [
        "hidden", "private", "path one", "path two", &h, &hidden, &dir, "tracker.",
    ] {
        assert!(!said.contains(word), "{word}");
    }
}

/// The owner deletes an item while somebody fetches a song of it, and a move waits for whoever does.
#[tokio::test(flavor = "multi_thread")]
async fn an_item_of_the_cache_that_is_sent_goes_when_the_owner_says_so() {
    const BIG: usize = 24 * MB;
    let b = Bridge::on().await;
    let h = songs_of(&b, ["one.flac", "two.flac"], false, BIG).await;
    let v = json!({ &h: { "kind": "music", "artist": "Example Artist", "files": { "0": "One" } } });
    b.ask("PUT", "/net/shared/names", &v.to_string()).await;
    b.own("PUT", "/net/example", r#"{"share":true}"#).await;
    let f = &b.fake;
    until("told", || f.shares.lock().unwrap().last() == Some(&(1, 1))).await;
    // a name that tells the artist is understood no more, at once, when the artist is hidden
    let id = f.want(json!({ "want": "search", "who": "one", "text": "unknown album" }));
    until("found", || f.answer(id, "found").is_some()).await;
    let old = f.answer(id, "found").unwrap()["files"][0][0].clone();
    assert_eq!(old, "Music\\Example Artist\\Unknown Album\\One.flac");
    let mut less = v.clone();
    less[&h]["artistShown"] = json!(false);
    b.ask("PUT", "/net/shared/names", &less.to_string()).await;
    let id = f.wants_file("one", old.as_str().unwrap(), 0);
    until("no", || f.answer(id, "no").is_some()).await;
    assert_eq!(f.answer(id, "no").unwrap()["why"], "not-shared");
    b.ask("PUT", "/net/shared/names", &v.to_string()).await;
    let id = f.want(json!({ "want": "search", "who": "one", "text": "example artist" }));
    until("shown again", || f.answer(id, "found").is_some()).await;
    let going = async || {
        f.takes.send_replace(100_000);
        let name = "Music\\Example Artist\\Unknown Album\\One.flac";
        let id = f.wants_file("one", name, 0);
        until("on its way", || f.given(id).bytes.len() == 100_000).await;
        id
    };
    let kept = || b.app.store.entry(&h).unwrap().files[0].kept.is_some();
    let id = going().await;
    let r = b
        .ask("PUT", &format!("/t/{h}/0/mode"), r#"{"mode":"keep"}"#)
        .await;
    assert!(r.code < 300, "{} {}", r.code, r.text());
    crate::store::tick(&b.app).await;
    assert!(!kept(), "not under who fetches it");
    f.takes.send_replace(usize::MAX);
    until("sent", || f.given(id).ended).await;
    until("free", || !b.app.net.sends.going(&h)).await;
    crate::store::tick(&b.app).await;
    assert!(kept());
    let id = going().await;
    let r = b.ask("DELETE", &format!("/t/{h}?kept=delete"), "").await;
    assert!(r.code < 300, "{} {}", r.code, r.text());
    assert!(!b.app.store.has(&h) && !b.app.net.sends.going(&h));
    f.takes.send_replace(usize::MAX);
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert!(f.given(id).bytes.len() < BIG);
}

/// Over its limit the cache keeps what somebody fetches, until the disk itself is full.
#[tokio::test(flavor = "multi_thread")]
async fn a_full_disk_comes_before_who_fetches_something() {
    const BIG: usize = 24 * MB;
    let free = Arc::new(AtomicU64::new(1 << 40));
    let b = Bridge::on_disk(free.clone()).await;
    b.turn_on().await;
    let h = songs_of(&b, ["one.flac", "two.flac"], false, BIG).await;
    let v = json!({ &h: { "kind": "music", "artist": "Example Artist", "files": { "0": "One" } } });
    b.ask("PUT", "/net/shared/names", &v.to_string()).await;
    b.own("PUT", "/net/example", r#"{"share":true}"#).await;
    let f = &b.fake;
    until("told", || f.shares.lock().unwrap().last() == Some(&(1, 1))).await;
    f.takes.send_replace(100_000);
    let name = "Music\\Example Artist\\Unknown Album\\One.flac";
    let id = f.wants_file("one", name, 0);
    until("on its way", || f.given(id).bytes.len() == 100_000).await;
    b.app.store.set_limit(1);
    let song = b.app.store.torrent_dir(&h).join("one.flac");
    let tick = async || {
        let space = b.app.space.as_ref().unwrap();
        // read now, not when it is due
        space.cache_room_since(std::time::Instant::now(), std::time::Instant::now());
        tokio::time::sleep(Duration::from_millis(50)).await;
        crate::store::tick(&b.app).await;
    };
    for _ in 0..4 {
        tick().await;
        assert!(b.app.net.sends.going(&h) && song.exists());
    }
    free.store(crate::cache::DISK_MARGIN - 1, Ordering::Relaxed);
    for _ in 0..100 {
        tick().await;
        if !song.exists() {
            break;
        }
    }
    assert!(!song.exists() && !b.app.net.sends.going(&h));
    f.takes.send_replace(usize::MAX);
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert!(f.given(id).bytes.len() < BIG);
}
