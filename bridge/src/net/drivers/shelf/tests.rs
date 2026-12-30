// The layer with the network of servers, over real streams to them on this machine. What the layer does by itself is tested beside it
// (`net/tests.rs`, `net/unordered_tests.rs`); here that this driver needs nothing more of it.

use super::*;
use crate::cache::Mode;
use crate::net::handles::Asker;
use crate::net::layer::{Ask, Net, No, Places, Slot};
use crate::net::tests::{beating, folder, some, until};
use crate::testnet::{gate_behind, open_gate, Fake, Shelves, FILMS};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::time::Duration;

const SIZE: usize = 12 << 20;
const FILM: &str = "Example Film.mkv";

struct Kit {
    net: Arc<Net>,
    servers: Arc<Shelves>,
    dir: PathBuf,
    beat: tokio::task::JoinHandle<()>,
}

impl Drop for Kit {
    fn drop(&mut self) {
        self.beat.abort();
        self.net.stop();
    }
}

fn slot(s: &Shelves) -> Slot {
    let (driver, login) = (Shelf::new(s.addr), None);
    Slot { driver, login }
}

impl Kit {
    async fn new(size: usize) -> Kit {
        let servers = Shelves::start().await;
        servers.fill(size);
        let dir = folder();
        let places = Places {
            cache: dir.join("cache"),
            keep: dir.join("keep"),
            data: Some(dir.join("data")),
        };
        let net = Net::new(vec![slot(&servers)], open_gate(), places);
        let beat = beating(&net, &Arc::default());
        net.turn(0, true);
        until("ready", || net.json()["networks"][0]["state"] == "ready").await;
        Kit {
            net,
            servers,
            dir,
            beat,
        }
    }

    /// The folder of the film by its handle, from the top.
    async fn films(&self) -> Value {
        let top = self.net.browse(Asker::default(), Err(0), None).await;
        let top = top.unwrap();
        let all = top["folders"].as_array().unwrap();
        assert_eq!((all.len() >= 2, &all[0]["files"]), (true, &json!(2)));
        let at = all[0]["folder"].as_str().unwrap();
        let v = self.net.browse(Asker::default(), Ok(at), None).await;
        v.unwrap()
    }

    async fn film(&self, mode: Mode) -> String {
        let v = self.films().await;
        let f = &v["files"][0];
        let ask = Ask::Handles {
            who: Asker::default(),
            folder: None,
            files: vec![f["file"].as_str().unwrap().into()],
            count: 1,
            size: f["size"].as_u64().unwrap(),
        };
        let v = self.net.make(ask, mode, u64::MAX).await.unwrap();
        v["infoHash"].as_str().unwrap().into()
    }

    fn file(&self, h: &str) -> Value {
        self.net.item_json(h).unwrap()["files"][0].clone()
    }

    async fn bytes(&self, h: &str, at: u64) -> Vec<u8> {
        let (mut r, mut b) = (self.net.read(h, 0, at, true).unwrap(), Vec::new());
        r.read_to_end(&mut b).await.unwrap();
        b
    }
}

#[tokio::test]
async fn from_the_list_of_servers_to_a_kept_film_and_away() {
    let k = Kit::new(1 << 20).await;
    let no = k.net.search(0, Asker::default(), "film".into(), false);
    assert_eq!(no, Err(No(400, "no-search", None)));
    let v = k.films().await;
    assert_eq!(
        (&v["fromName"], &v["name"], &v["path"]),
        (&json!(FILMS.0), &json!("Example Film"), &json!(["films"]))
    );
    let f = &v["files"][0];
    assert_eq!((&f["name"], &f["checked"]), (&json!(FILM), &json!(true)));
    assert_eq!((&f["free"], &f["queue"]), (&Value::Null, &Value::Null));

    let h = k.film(Mode::Stream).await;
    assert!(k.servers.reads().is_empty(), "nobody plays it yet");
    let want = k.servers.bytes(FILM);
    assert!(k.bytes(&h, 0).await == want);
    until("whole", || k.file(&h)["complete"] == true).await;
    k.net.set_mode(&h, Some(0), Mode::Keep, u64::MAX).unwrap();
    until("kept", || k.file(&h)["localPath"].is_string()).await;
    let at = PathBuf::from(k.file(&h)["localPath"].as_str().unwrap());
    assert!(at.starts_with(k.dir.join("keep")) && at.exists());
    assert!(k.bytes(&h, 0).await == want);
    k.net.forget(&h, Some(true)).unwrap();
    assert!(!at.exists() && !k.net.is_item(&h));
}

#[tokio::test]
async fn a_seek_opens_a_second_stream_at_its_place() {
    let k = Kit::new(SIZE).await;
    k.servers.most.send_replace(1 << 20);
    let h = k.film(Mode::Stream).await;
    let mut first = k.net.read(&h, 0, 0, true).unwrap();
    assert_eq!(first.read_u8().await.unwrap(), b'f');
    let far = SIZE - 1000;
    assert!(k.bytes(&h, far as u64).await == k.servers.bytes(FILM)[far..]);
    assert_eq!(k.servers.reads(), [0, far as u64]);
    until("both parts", || k.file(&h)["have"] == (1 << 20) + 1000).await;
    let v = k.net.have(&h, 0).unwrap();
    assert_eq!(v["ranges"], json!([[0, 1 << 20], [far, SIZE]]));
    let (rows, _, _) = k.net.downloads();
    assert_eq!(rows[0]["files"][0]["place"], Value::Null);

    // the first stream was there all the time: it goes on to the second one's place, and nothing is asked for again
    k.servers.most.send_replace(usize::MAX);
    let mut rest = Vec::new();
    first.read_to_end(&mut rest).await.unwrap();
    assert!(rest == k.servers.bytes(FILM)[1..]);
    until("whole", || k.file(&h)["complete"] == true).await;
    assert_eq!(k.servers.reads(), [0, far as u64]);
}

/// The check value says it is the same film, so what is here stays and whoever watches goes on.
#[tokio::test]
async fn another_copy_of_the_same_bytes_goes_on_where_this_one_was() {
    let k = Kit::new(4 << 20).await;
    let want = k.servers.bytes(FILM);
    let other = |name: &str, bytes: Vec<u8>| {
        k.servers
            .files
            .lock()
            .unwrap()
            .push(crate::testnet::Shared {
                source: "more.example.org".into(),
                folder: "/more/Copies".into(),
                name: name.into(),
                bytes,
            });
    };
    let mut wrong = want.clone();
    wrong[5] ^= 1;
    other("a.mkv", want.clone());
    other("b.mkv", wrong.clone());
    k.servers.most.send_replace(1 << 20);
    let h = k.film(Mode::Warm).await;
    let mut r = k.net.read(&h, 0, 0, true).unwrap();
    let mut first = vec![0; 1 << 20];
    r.read_exact(&mut first).await.unwrap();

    let top = k.net.browse(Asker::default(), Err(0), None).await.unwrap();
    let at = top["folders"][2]["folder"].as_str().unwrap().to_string();
    let v = k.net.browse(Asker::default(), Ok(&at), None).await.unwrap();
    let row = |i: usize| v["files"][i]["file"].as_str().unwrap().to_string();
    let c = k.net.use_copy(&h, 0, &row(0), u64::MAX).unwrap();
    assert_eq!(c["copy"][1], "more.example.org");
    assert!(k.file(&h)["have"].as_u64().unwrap() >= 1 << 20);
    k.servers.most.send_replace(usize::MAX);
    r.read_to_end(&mut first).await.unwrap();
    assert!(first == want);
    until("whole", || k.file(&h)["complete"] == true).await;
    let asked = k.servers.asked.lock().unwrap().clone();
    let last = asked.iter().rfind(|a| a[0] == "read").unwrap();
    assert_eq!(last[1], "more.example.org");
    assert!(last[4].parse::<u64>().unwrap() >= 1 << 20);

    // as long, with another check value: from the start, and the reader ends
    let mut r = k.net.read(&h, 0, 0, true).unwrap();
    k.net.use_copy(&h, 0, &row(1), u64::MAX).unwrap();
    assert!(r.read_u8().await.is_err());
    until("the other one", || k.file(&h)["complete"] == true).await;
    assert!(k.bytes(&h, 0).await == wrong);
}

#[tokio::test]
async fn a_file_that_does_not_fit_its_check_value_is_fetched_once_more() {
    let k = Kit::new(1 << 20).await;
    *k.servers.spoil.lock().unwrap() = 1;
    let h = k.film(Mode::Warm).await;
    until("whole", || k.file(&h)["complete"] == true).await;
    assert_eq!(k.servers.reads(), [0, 0]);
    assert!(k.bytes(&h, 0).await == k.servers.bytes(FILM));

    let k = Kit::new(1 << 20).await;
    *k.servers.spoil.lock().unwrap() = 9;
    let h = k.film(Mode::Warm).await;
    until("given up", || {
        let (rows, _, _) = k.net.downloads();
        let f = rows.first().map(|r| &r["files"][0]);
        f.is_some_and(|f| f["status"] == "failed" && f["why"] == "changed")
    })
    .await;
    assert_eq!(k.file(&h)["have"], 0);
    assert_eq!(k.servers.reads(), [0, 0]);
}

/// As every network, whoever found the proxy: until there is a way through one, nothing goes out, and never past it.
#[tokio::test]
async fn behind_a_proxy_it_is_stopped_and_nobody_is_dialled() {
    // bare listeners: a connection counts, also one that says nothing
    let one = || tokio::net::TcpListener::bind("127.0.0.1:0");
    let (servers, proxy) = (one().await.unwrap(), one().await.unwrap());
    let there = Slot {
        driver: Shelf::new(servers.local_addr().unwrap()),
        login: None,
    };
    let gate = gate_behind(proxy.local_addr().unwrap());
    let dir = folder();
    let places = Places {
        cache: dir.join("cache"),
        keep: dir.join("keep"),
        data: Some(dir.join("data")),
    };
    let net = Net::new(vec![there], gate, places);
    let beat = beating(&net, &Arc::default());
    net.turn(0, true);
    some().await;
    let v = net.json()["networks"][0].clone();
    assert_eq!((&v["on"], &v["state"]), (&json!(true), &json!("stopped")));
    assert_eq!((&v["why"], &v["via"]), (&json!("gate"), &json!("proxy")));
    let no = net.browse(Asker::default(), Err(0), None).await;
    assert_eq!(no.unwrap_err().1, "stopped");
    for l in [&servers, &proxy] {
        let came = tokio::time::timeout(Duration::from_millis(500), l.accept()).await;
        assert!(came.is_err(), "somebody was dialled");
    }
    beat.abort();
}

#[tokio::test]
async fn beside_the_other_network_each_is_asked_for_its_own() {
    let (servers, fake) = (Shelves::start().await, Fake::start().await);
    servers.fill(1000);
    let dir = folder();
    let places = Places {
        cache: dir.join("cache"),
        keep: dir.join("keep"),
        data: Some(dir.join("data")),
    };
    let other = crate::net::drivers::example::Example::new(fake.addr);
    let login = Login::new("example-owner", "example-word");
    let there = Slot {
        driver: other,
        login: Some(login),
    };
    let net = Net::new(vec![there, slot(&servers)], open_gate(), places);
    let beat = beating(&net, &Arc::default());
    assert_eq!(net.ids(), ["example", "shelf"]);
    net.turn(1, true);
    until("ready", || net.json()["networks"][1]["state"] == "ready").await;
    assert_eq!(net.json()["networks"][0]["state"], "off");
    assert_eq!(net.json()["networks"][1]["account"], Value::Null);
    let top = net.browse(Asker::default(), Err(1), None).await.unwrap();
    assert_eq!(top["folders"].as_array().unwrap().len(), 2);
    assert!(fake.asked.lock().unwrap().is_empty());
    net.turn(0, true);
    until("both", || net.json()["networks"][0]["state"] == "ready").await;
    // turning one off leaves the other
    net.turn(1, false);
    some().await;
    assert_eq!(net.json()["networks"][0]["state"], "ready");
    let no = net.browse(Asker::default(), Err(1), None).await;
    assert_eq!(no.unwrap_err().1, "off");
    beat.abort();
}

#[test]
fn a_row_is_whole_or_no_row() {
    let row = |t: &str| entry(&t.split('\t').map(String::from).collect::<Vec<_>>());
    let good = "a1".repeat(32);
    let (dir, file) = (
        "folder\ts\t/a/b\t3",
        format!("file\ts\t/a\tn.mkv\t10\t{good}"),
    );
    assert!(matches!(
        row(dir),
        Some(Entry::Folder { files: Some(3), .. })
    ));
    match row(&file) {
        Some(Entry::File(f)) => assert_eq!(f.file.check, Some([0xa1; 32])),
        _ => panic!("no file"),
    }
    for bad in [
        "".into(),
        "folder\ts\t/a/b".into(),
        "folder\ts\t/a/b\t-1".into(),
        file.replace("\t10\t", "\tten\t"),
        file.replace(&good, ""),
        file.replace(&good, &good[1..]),
        file.replace(&good, &"é".repeat(32)),
        format!("{file}\tmore"),
    ] {
        assert!(row(&bad).is_none(), "{bad}");
    }
}

#[cfg(not(windows))]
#[tokio::test(flavor = "multi_thread")]
async fn the_whole_way_over_the_routes() {
    use crate::testnet_bridge::Bridge;
    let (servers, dir) = (Shelves::start().await, folder());
    servers.fill(SIZE);
    servers.most.send_replace(1 << 20);
    let there = vec![slot(&servers)];
    let b = Bridge::new(&dir, open_gate(), |gate, dirs| {
        crate::net::start(there, gate, dirs, true)
    })
    .await;
    let v = b.ask("GET", "/net/drivers", "").await.json();
    let f = &v["drivers"][0];
    assert_eq!((&f["id"], &f["account"]), (&json!("shelf"), &json!("none")));
    assert_eq!((&f["checks"], &f["ordered"]), (&json!(true), &json!(false)));
    let on = r#"{"on":true,"seen":true}"#;
    assert_eq!(b.ask("PUT", "/net/shelf", on).await.code, 200);
    until("ready", || {
        b.app.net.json()["networks"][0]["state"] == "ready"
    })
    .await;
    let q = r#"{"q":"film","kind":"any"}"#;
    let r = b.ask("POST", "/net/shelf/search", q).await;
    assert_eq!(r.no(), (400, "no-search".into()));
    // one without a search is never one that is searched
    let r = b.ask("PUT", "/net/shelf", r#"{"search":true}"#).await;
    assert_eq!(r.no(), (400, "search".into()));

    let r = b.ask("POST", "/net/browse", r#"{"network":"shelf"}"#).await;
    assert_eq!(r.code, 200, "{:?}", r.no());
    let top = r.json();
    assert_eq!(top["folders"][1]["name"], "Example Book");
    let at = json!({ "at": top["folders"][0]["folder"] }).to_string();
    let v = b.ask("POST", "/net/browse", &at).await.json();
    let f = &v["files"][0];
    let ask = json!({ "files": [f["file"]], "mode": "stream", "count": 1, "size": f["size"] });
    let r = b.ask("POST", "/net/items", &ask.to_string()).await;
    assert_eq!(r.code, 200, "{:?}", r.no());
    let h = r.json()["infoHash"].as_str().unwrap().to_string();

    let (want, path) = (servers.bytes(FILM), format!("/t/{h}/0"));
    let far = SIZE - 1000;
    let part = format!("bytes={far}-");
    let r = b.range("GET", &path, "", Some(&part)).await;
    assert_eq!((r.code, r.body == want[far..]), (206, true));
    assert_eq!(servers.reads()[0], far as u64, "first what was asked for");
    // for 30 s after a play the rest is fetched too, from the first gap on, and nothing twice
    let start = 1 << 20;
    until("the start", || {
        b.app.net.item_json(&h).unwrap()["files"][0]["have"] == start + 1000
    })
    .await;
    assert_eq!(servers.reads(), [far as u64, 0]);
    let v = b.ask("GET", &format!("{path}/have"), "").await.json();
    assert_eq!(v["ranges"], json!([[0, start], [far, SIZE]]));

    servers.most.send_replace(usize::MAX);
    let keep = r#"{"mode":"keep"}"#;
    let r = b.ask("PUT", &format!("{path}/mode"), keep).await;
    assert_eq!(r.code, 200, "{:?}", r.no());
    until("kept", || {
        b.app.net.item_json(&h).unwrap()["files"][0]["localPath"].is_string()
    })
    .await;
    assert!(b.ask("GET", &path, "").await.body == want);
    let r = b.ask("DELETE", &format!("/t/{h}?kept=delete"), "").await;
    assert_eq!(r.code, 204, "{:?}", r.no());
    assert_eq!(b.ask("GET", &path, "").await.code, 404);
}
