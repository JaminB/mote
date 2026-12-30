// The layer with the invented network, over real streams to a scripted server on this machine.

use super::driver::Login;
use super::drivers::example::Example;
use super::handles::Asker;
use super::layer::*;
use crate::cache::Mode;
use crate::egress::Gate;
use crate::settings::Settings;
use crate::testnet::{flac, Fake};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tokio::io::AsyncReadExt;

pub(super) const WHO: &str = "example-person";
pub(super) const DIR: &str = "Music\\Example Artist\\Example Album";
pub(super) const MB: usize = 1 << 20;

pub(super) struct Kit {
    pub net: Arc<Net>,
    pub fake: Arc<Fake>,
    pub gate: Gate,
    pub dir: PathBuf,
    pub starved: Arc<AtomicBool>,
    pub beat: tokio::task::JoinHandle<()>,
}

impl Drop for Kit {
    fn drop(&mut self) {
        self.beat.abort();
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

pub(super) fn folder() -> PathBuf {
    static N: AtomicU32 = AtomicU32::new(0);
    let n = N.fetch_add(1, Ordering::Relaxed);
    let d = std::env::temp_dir().join(format!("mote-net-{}-{n}", std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    for x in ["cache", "keep", "data"] {
        std::fs::create_dir_all(d.join(x)).unwrap();
    }
    d
}

pub(super) fn bridge(fake: &Fake, gate: &Gate, dir: &std::path::Path, data: bool) -> Arc<Net> {
    bridge_to(fake.addr, gate, dir, data)
}

/// `server`: where the driver dials.
pub(super) fn bridge_to(
    server: std::net::SocketAddr,
    gate: &Gate,
    dir: &std::path::Path,
    data: bool,
) -> Arc<Net> {
    let login = Login::new("example-owner", "example-word");
    let slot = Slot {
        driver: Example::new(server),
        login: Some(login),
    };
    let places = Places {
        cache: dir.join("cache"),
        keep: dir.join("keep"),
        data: data.then(|| dir.join("data")),
    };
    Net::new(vec![slot], gate.clone(), places).searchable()
}

pub(super) fn beating(net: &Arc<Net>, starved: &Arc<AtomicBool>) -> tokio::task::JoinHandle<()> {
    let (net, starved) = (net.clone(), starved.clone());
    tokio::spawn(async move {
        loop {
            let _ = tokio::time::timeout(Duration::from_millis(20), net.poked()).await;
            net.tick(&Around {
                starved: starved.load(Ordering::Relaxed),
                quiet: false,
                limit: u64::MAX,
                watched: &|_, _| false,
                own: &Default::default,
            });
        }
    })
}

impl Kit {
    /// An album of three files, and one song of somebody else.
    pub async fn new() -> Kit {
        let fake = Fake::start().await;
        let at = fake.addr;
        Kit::by(fake, at, Gate::direct(&Settings::default()))
    }

    /// The same by another gate, with a driver that dials `server`.
    pub fn by(fake: Arc<Fake>, server: std::net::SocketAddr, gate: Gate) -> Kit {
        let dir = folder();
        for (n, name) in ["01 First.flac", "02 Second.flac", "Cover.jpg"]
            .iter()
            .enumerate()
        {
            fake.share(WHO, DIR, name, flac(MB + n, n as u8));
        }
        fake.share(
            "example-other",
            "Songs",
            "03 First.mp3",
            b"ID3".repeat(1000),
        );
        let net = bridge_to(server, &gate, &dir, true);
        let starved = Arc::default();
        let beat = beating(&net, &starved);
        Kit {
            net,
            fake,
            gate,
            dir,
            starved,
            beat,
        }
    }

    pub async fn on() -> Kit {
        let k = Kit::new().await;
        k.net.turn(0, true);
        k.state("ready").await;
        k
    }

    pub async fn state(&self, want: &str) {
        until(&format!("state {want}"), || {
            self.net.json()["networks"][0]["state"] == want
        })
        .await;
    }

    pub async fn find(&self, words: &str) -> Value {
        let who = Asker::default();
        let sid = self.net.search(0, who, words.into(), false).unwrap();
        self.all(&sid).await
    }

    pub async fn all(&self, sid: &str) -> Value {
        let (mut rows, mut after) = (Vec::new(), 0);
        loop {
            let r = self
                .net
                .results(sid, after, 200, Duration::from_secs(5))
                .await
                .unwrap();
            rows.extend(r["items"].as_array().unwrap().clone());
            after = r["next"].as_u64().unwrap() as usize;
            if r["done"] == true {
                return json!({ "items": rows, "cut": r["cut"], "people": r["people"] });
            }
        }
    }

    /// The first song, by its handle.
    pub async fn fetch(&self, mode: Mode) -> (String, Value) {
        let r = self.find("01 first").await;
        let row = &r["items"][0];
        let ask = Ask::Handles {
            who: Asker::default(),
            folder: None,
            files: vec![row["file"].as_str().unwrap().into()],
            count: 1,
            size: row["size"].as_u64().unwrap(),
        };
        let v = self.net.make(ask, mode, u64::MAX).await.unwrap();
        (v["infoHash"].as_str().unwrap().into(), v)
    }

    pub fn file(&self, h: &str, i: usize) -> Value {
        self.net.item_json(h).unwrap()["files"][i].clone()
    }

    pub fn row(&self, h: &str) -> Value {
        let (rows, _, _) = self.net.downloads();
        let row = rows.iter().find(|r| r["infoHash"] == h);
        row.map_or(Value::Null, |r| r["files"][0].clone())
    }

    pub fn later(&self, ms: u64) {
        self.net.ahead.fetch_add(ms, Ordering::Relaxed);
    }
}

pub(super) async fn until(what: &str, mut ok: impl FnMut() -> bool) {
    // long: a disk under load takes seconds to sync one file
    for _ in 0..3000 {
        if ok() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("never: {what}");
}

pub(super) async fn some() {
    tokio::time::sleep(Duration::from_millis(300)).await;
}

#[tokio::test]
async fn nothing_goes_out_before_it_is_turned_on_and_it_stays_on() {
    let k = Kit::new().await;
    some().await;
    assert!(k.fake.asked.lock().unwrap().is_empty());
    assert_eq!(k.net.json()["networks"][0]["state"], "off");
    let no = k.net.search(0, Asker::default(), "words".into(), false);
    assert_eq!(no, Err(No(409, "off", None)));
    k.net.turn(0, true);
    k.state("ready").await;
    assert_eq!(k.fake.count("hello"), 1);
    // the next start of the bridge
    let again = bridge(&k.fake, &k.gate, &k.dir, true);
    assert_eq!(again.json()["networks"][0]["on"], true);
    k.net.turn(0, false);
    assert_eq!(k.net.json()["networks"][0]["state"], "off");
    let again = bridge(&k.fake, &k.gate, &k.dir, true);
    assert_eq!(again.json()["networks"][0]["on"], false);
}

#[tokio::test]
async fn a_wrong_password_is_said_and_not_tried_again() {
    let k = Kit::new().await;
    k.fake.script(|s| s.pass = Some("another".into()));
    k.net.turn(0, true);
    k.state("refused").await;
    k.later(3_600_000);
    some().await;
    assert_eq!(k.fake.count("hello"), 1);
    assert_eq!(k.net.json()["networks"][0]["why"], "wrong-password");
}

#[tokio::test]
async fn search_fetch_read_while_it_arrives_keep_and_forget() {
    let k = Kit::on().await;
    k.fake.script(|s| s.until = Some(300_000));
    let r = k.find("first").await;
    let rows = r["items"].as_array().unwrap();
    assert_eq!((rows.len(), &r["people"]), (2, &json!(2)));
    assert_eq!(rows[0]["fromName"], WHO);
    assert_eq!(
        rows[0]["path"],
        json!(["Music", "Example Artist", "Example Album"])
    );
    assert_eq!(
        (&rows[0]["ext"], &rows[0]["audio"]["bitrate"]),
        (&json!("flac"), &json!(900))
    );

    // the item is the whole folder; only the chosen file is fetched
    let (h, v) = k.fetch(Mode::Stream).await;
    assert_eq!((h.len(), v["files"].as_array().unwrap().len()), (40, 3));
    assert_eq!(
        (&v["nw"]["n"], &v["nw"]["s"], &v["nw"]["d"]),
        (&json!("example"), &json!(WHO), &json!(DIR))
    );
    assert_eq!(v["name"], "Example Album");
    some().await;
    assert_eq!(
        k.fake.count("get"),
        0,
        "nothing is fetched for a file that nobody plays or wants"
    );

    // a read waits for what is not here yet
    let want = flac(MB, 0);
    let mut r = k.net.read(&h, 0, 0, true).unwrap();
    let mut got = vec![0; 300_000];
    r.read_exact(&mut got).await.unwrap();
    assert!(got == want[..300_000]);
    assert_eq!(k.row(&h)["status"], "fetching");
    let more = tokio::time::timeout(Duration::from_millis(200), r.read_u8()).await;
    assert!(more.is_err());
    k.fake.script(|s| s.until = None);
    let mut rest = Vec::new();
    r.read_to_end(&mut rest).await.unwrap();
    assert!(rest == want[300_000..]);
    // from the middle, and the end of the file
    let mut r = k.net.read(&h, 0, (MB - 5) as u64, true).unwrap();
    let mut end = Vec::new();
    r.read_to_end(&mut end).await.unwrap();
    assert!(end == want[MB - 5..]);
    assert_eq!(k.fake.count("get"), 1);
    until("whole", || k.file(&h, 0)["complete"] == true).await;
    assert_eq!(k.row(&h), Value::Null);

    k.net.set_mode(&h, Some(0), Mode::Keep, u64::MAX).unwrap();
    until("kept", || k.file(&h, 0)["localPath"].is_string()).await;
    let at = PathBuf::from(k.file(&h, 0)["localPath"].as_str().unwrap());
    assert!(at.starts_with(k.dir.join("keep")) && std::fs::read(&at).unwrap() == want);
    // after the record says where it is
    let part = k.dir.join("cache").join(&h).join("0.part");
    until("its part is gone", || !part.exists()).await;
    let mut r = k.net.read(&h, 0, 0, true).unwrap();
    let mut all = Vec::new();
    r.read_to_end(&mut all).await.unwrap();
    assert!(all == want);
    drop(r);

    assert_eq!(k.net.forget(&h, None).unwrap_err().0, 409);
    k.net.forget(&h, Some(true)).unwrap();
    assert!(!at.exists() && !k.net.is_item(&h) && !k.dir.join("cache").join(&h).exists());
}

#[tokio::test]
async fn a_break_goes_on_where_it_was_also_after_a_restart() {
    let k = Kit::on().await;
    k.fake.script(|s| s.breaks = Some(400_000));
    let (h, _) = k.fetch(Mode::Warm).await;
    until("broken off", || {
        k.fake.count("get") == 1 && k.row(&h)["status"] == "waiting"
    })
    .await;
    assert_eq!(k.file(&h, 0)["have"], 400_000);
    k.fake.script(|s| s.breaks = None);
    some().await;
    assert_eq!(k.fake.count("get"), 1, "not before a minute");

    // another process, from what is on the disk
    k.net.stop();
    let net = bridge(&k.fake, &k.gate, &k.dir, true);
    let beat = beating(&net, &k.starved);
    until("whole", || {
        net.item_json(&h).unwrap()["files"][0]["complete"] == true
    })
    .await;
    beat.abort();
    let asked = k.fake.asked.lock().unwrap().clone();
    let last = asked.iter().rfind(|v| v["do"] == "get").unwrap();
    assert_eq!(last["at"], 400_000);
    let part = k.dir.join("cache").join(&h).join("0.part");
    assert!(std::fs::read(part).unwrap() == flac(MB, 0));
}

#[tokio::test]
async fn it_is_tried_again_later_and_what_was_refused_is_not() {
    let k = Kit::on().await;
    k.fake.script(|s| s.no = Some("full"));
    let (h, _) = k.fetch(Mode::Warm).await;
    until("one", || k.fake.count("get") == 1).await;
    for (minutes, n) in [(1, 2), (5, 3), (15, 4), (60, 5), (60, 6)] {
        until("waits", || k.row(&h)["status"] == "waiting").await;
        k.later(minutes * 60_000 - 40_000);
        some().await;
        assert_eq!(k.fake.count("get"), n - 1);
        k.later(41_000);
        until("again", || k.fake.count("get") == n).await;
    }
    until("waits", || k.row(&h)["status"] == "waiting").await;
    k.fake.script(|s| s.no = Some("gone"));
    k.later(3_700_000);
    until("failed", || k.row(&h)["status"] == "failed").await;
    assert_eq!(k.row(&h)["why"], "gone");
    let n = k.fake.count("get");
    k.later(90_000_000);
    some().await;
    assert_eq!(k.fake.count("get"), n);
    // a press asks again
    k.fake.script(|s| s.no = None);
    let mut r = k.net.read(&h, 0, 0, true).unwrap();
    r.read_u8().await.unwrap();
}

#[tokio::test]
async fn their_line_is_shown_and_somebody_who_leaves_ends_it() {
    let k = Kit::on().await;
    k.fake.script(|s| s.queued = Some(7));
    let (h, _) = k.fetch(Mode::Stream).await;
    let r = k.net.read(&h, 0, 0, true).unwrap();
    until("in line", || k.row(&h)["status"] == "queued").await;
    assert_eq!(k.row(&h)["place"], 7);
    assert!(matches!(k.net.can_read(&h, 0, 0), May::Queued(Some(7))));
    drop(r);
    k.later(31_000);
    until("ended", || k.row(&h) == Value::Null).await;
    k.fake.script(|s| s.queued = None);
    some().await;
    assert_eq!(k.file(&h, 0)["have"], 0);
}

#[tokio::test]
async fn a_small_file_that_was_begun_is_fetched_to_its_end() {
    let k = Kit::on().await;
    k.fake.script(|s| s.until = Some(100_000));
    let (h, _) = k.fetch(Mode::Stream).await;
    let mut r = k.net.read(&h, 0, 0, true).unwrap();
    r.read_u8().await.unwrap();
    drop(r);
    k.later(60_000);
    some().await;
    k.fake.script(|s| s.until = None);
    until("whole", || k.file(&h, 0)["complete"] == true).await;
}

#[tokio::test]
async fn the_gate_stops_all_of_it_and_opens_it_again() {
    let k = Kit::on().await;
    k.fake.script(|s| s.until = Some(200_000));
    let (h, _) = k.fetch(Mode::Warm).await;
    until("some", || k.file(&h, 0)["have"] == 200_000).await;
    let handle = k.find("first").await["items"][0].clone();
    k.gate.stop(true);
    k.state("stopped").await;
    assert_eq!(k.net.json()["networks"][0]["why"], "gate");
    until("said", || k.row(&h)["status"] == "stopped").await;
    assert!(matches!(
        k.net.can_read(&h, 0, 500_000),
        May::Not("stopped")
    ));
    // what is here can still be read
    assert!(matches!(k.net.can_read(&h, 0, 5), May::Read));
    let asked = k.fake.asked.lock().unwrap().len();
    k.fake.script(|s| s.until = None);
    k.later(3_600_000);
    // each of these tried while it is closed
    assert_eq!(
        k.net.search(0, Asker::default(), "words".into(), false),
        Err(No(409, "stopped", None))
    );
    let at = handle["folder"].as_str().unwrap();
    let r = k.net.browse(Asker::default(), Ok(at), None).await;
    assert_eq!(r.unwrap_err(), No(409, "stopped", None));
    let ask = Ask::Handles {
        who: Asker::default(),
        folder: None,
        files: vec![handle["file"].as_str().unwrap().into()],
        count: 1,
        size: handle["size"].as_u64().unwrap(),
    };
    assert_eq!(
        k.net.make(ask, Mode::Warm, u64::MAX).await.unwrap_err().1,
        "stopped"
    );
    let _r = k.net.read(&h, 0, 500_000, true).unwrap();
    k.net.turn(0, false);
    k.net.turn(0, true);
    some().await;
    assert_eq!(k.fake.asked.lock().unwrap().len(), asked);
    assert_eq!(k.file(&h, 0)["have"], 200_000);
    k.gate.stop(false);
    k.state("ready").await;
    until("whole", || k.file(&h, 0)["complete"] == true).await;
}

#[tokio::test]
async fn browse_a_person_a_folder_and_fetch_it_whole() {
    let k = Kit::on().await;
    let row = k.find("first").await["items"][0].clone();
    let who = Asker::default();
    let person = row["from"].as_str().unwrap();
    let l = k.net.browse(who.clone(), Ok(person), None).await.unwrap();
    assert_eq!(
        (&l["name"], &l["path"], &l["fromName"]),
        (&json!(""), &json!([]), &json!(WHO))
    );
    let d = &l["folders"][0];
    assert_eq!(
        (&d["name"], &d["files"]),
        (&json!("Example Album"), &json!(3))
    );
    let at = d["folder"].as_str().unwrap();
    let l = k.net.browse(who.clone(), Ok(at), None).await.unwrap();
    assert_eq!(
        (&l["name"], &l["path"]),
        (&json!("Example Album"), &json!(["Music", "Example Artist"]))
    );
    assert_eq!(
        (l["files"].as_array().unwrap().len(), &l["cut"], &l["next"]),
        (3, &json!(false), &Value::Null)
    );
    // a file is no place, another asker's handle nothing, and this network has no top
    let file = l["files"][0]["file"].as_str().unwrap();
    assert_eq!(
        k.net
            .browse(who.clone(), Ok(file), None)
            .await
            .unwrap_err()
            .1,
        "unknown"
    );
    let other = Asker::parse(Some(&super::handles::random())).unwrap();
    assert_eq!(
        k.net.browse(other, Ok(at), None).await.unwrap_err().1,
        "unknown"
    );
    assert_eq!(
        k.net.browse(who.clone(), Err(0), None).await.unwrap_err(),
        No(400, "no-top", None)
    );

    let size: u64 = l["files"]
        .as_array()
        .unwrap()
        .iter()
        .map(|f| f["size"].as_u64().unwrap())
        .sum();
    let ask = |count, size| Ask::Handles {
        who: Asker::default(),
        folder: Some(at.into()),
        files: vec![],
        count,
        size,
    };
    assert_eq!(
        k.net
            .make(ask(2, size), Mode::Warm, u64::MAX)
            .await
            .unwrap_err(),
        No(409, "changed", None)
    );
    let v = k
        .net
        .make(ask(3, size), Mode::Warm, u64::MAX)
        .await
        .unwrap();
    let h = v["infoHash"].as_str().unwrap().to_string();
    until("all of it", || {
        (0..3).all(|i| k.file(&h, i)["complete"] == true)
    })
    .await;
    // the same folder again is the same item
    let v = k
        .net
        .make(ask(3, size), Mode::Keep, u64::MAX)
        .await
        .unwrap();
    assert_eq!(v["infoHash"], h.as_str());
}

#[tokio::test]
async fn a_long_folder_comes_in_pages_and_is_not_fetched_as_one() {
    let k = Kit::on().await;
    for n in 0..2_100 {
        k.fake.share(
            "example-many",
            "All",
            &format!("{n:04}.mp3"),
            b"ID3".to_vec(),
        );
    }
    let row = k.find("0000").await["items"][0].clone();
    let at = row["folder"].as_str().unwrap();
    let (mut after, mut n, mut cut) = (None::<String>, 0, false);
    loop {
        let l = k
            .net
            .browse(Asker::default(), Ok(at), after.as_deref())
            .await
            .unwrap();
        n += l["files"].as_array().unwrap().len();
        cut |= l["cut"] == true;
        match l["next"].as_str() {
            Some(c) => after = Some(c.into()),
            None => break,
        }
    }
    assert_eq!((n, cut), (2_000, true));
    assert_eq!(k.fake.count("list"), 1);
    let ask = Ask::Handles {
        who: Asker::default(),
        folder: Some(at.into()),
        files: vec![],
        count: 2_000,
        size: 6_000,
    };
    assert_eq!(
        k.net.make(ask, Mode::Warm, u64::MAX).await.unwrap_err(),
        No(409, "too-large", None)
    );
}

#[tokio::test]
async fn an_item_out_of_the_library() {
    let k = Kit::on().await;
    let (h, v) = k.fetch(Mode::Stream).await;
    let key = super::id::bytes(v["nw"]["k"].as_str().unwrap()).unwrap();
    k.net.forget(&h, None).unwrap();
    let list = |n| {
        let one = |(i, name): (usize, &str)| super::id::Listed {
            name: name.into(),
            size: (MB + i) as u64,
            raw: None,
        };
        ["01 First.flac", "02 Second.flac", "Cover.jpg"]
            .into_iter()
            .enumerate()
            .map(one)
            .take(n)
            .collect::<Vec<_>>()
    };
    let doc = |net: &str, source: &str, list, select| Ask::Document {
        h: h.clone(),
        net: net.into(),
        source: source.into(),
        folder: DIR.into(),
        k: key,
        list,
        select,
    };
    let twice = || {
        let mut l = list(3);
        l.push(l[0].clone());
        l
    };
    let named = |n: &str| {
        let mut l = list(3);
        l[0].name = n.into();
        l
    };
    for (ask, no) in [
        (
            doc("another", WHO, list(3), vec![0]),
            No(404, "no-driver", None),
        ),
        (doc("example", WHO, list(2), vec![0]), No(400, "id", None)),
        (
            doc("example", "someone", list(3), vec![0]),
            No(400, "id", None),
        ),
        (doc("example", WHO, twice(), vec![0]), No(400, "list", None)),
        (doc("example", WHO, vec![], vec![0]), No(400, "list", None)),
        (
            doc("example", WHO, named(".."), vec![0]),
            No(400, "name", None),
        ),
        (
            doc("example", WHO, named("a.exe"), vec![0]),
            No(400, "kind", None),
        ),
        (
            doc("example", "", list(3), vec![0]),
            No(400, "source", None),
        ),
        (
            doc("example", WHO, list(3), vec![3]),
            No(400, "select", None),
        ),
    ] {
        assert_eq!(k.net.make(ask, Mode::Warm, u64::MAX).await.unwrap_err(), no);
    }
    assert!(!k.net.is_item(&h));
    // in any order
    let mut l = list(3);
    l.reverse();
    let v = k
        .net
        .make(doc("example", WHO, l, vec![1]), Mode::Warm, u64::MAX)
        .await
        .unwrap();
    assert_eq!(v["infoHash"], h.as_str());
    until("the second", || k.file(&h, 1)["complete"] == true).await;
    assert_eq!(k.file(&h, 0)["have"], 0);
}

#[tokio::test]
async fn a_hostile_answer_meets_every_limit() {
    let k = Kit::on().await;
    let row = |source: String, folder: &str, name: &str, size: Value| json!({ "source": source, "folder": folder, "name": name, "size": size, "bitrate": 4_000_000_000u64 });
    let bad = |source: &str, folder: &str, name: &str, size: Value| {
        row(source.into(), folder, name, size)
    };
    let mut rows = vec![
        bad("a", "x", "..", json!(5)),
        bad("a", "x", "a\u{202e}.mp3", json!(5)),
        bad("a", "x", &format!("{}.mp3", "n".repeat(300)), json!(5)),
        bad("a", "x\\..\\y", "a.mp3", json!(5)),
        bad("a", "x", "a.mp3", json!(0)),
        bad("a", "x", "a.mp3", json!(u64::MAX)),
        bad("a", "x", "a/b.mp3", json!(5)),
        bad("", "x", "a.mp3", json!(5)),
        bad(&"s".repeat(40), "x", "a.mp3", json!(5)),
        // our own files
        bad("Example-Owner", "x", "a.mp3", json!(5)),
    ];
    rows.extend((0..150).map(|n| row("chatty".into(), "x", &format!("{n}.mp3"), json!(5))));
    let refused = rows.len();
    rows.push(bad("fair", "x", "good.mp3", json!(5)));
    k.fake.script(|s| s.rows = Some(rows));
    let r = k.find("anything").await;
    let got = r["items"].as_array().unwrap();
    assert_eq!((got.len(), &r["cut"]), (101, &json!(refused - 100)));
    assert_eq!(got[100]["name"], "good.mp3");
    assert_eq!(got[100]["audio"]["bitrate"], Value::Null);

    // more rows, and more persons, than are held
    let many = (0..700).flat_map(|p| {
        (0..5).map(move |n| row(format!("p{p}"), "x", &format!("{n}.mp3"), json!(5)))
    });
    let many: Vec<Value> = many.collect();
    k.fake.script(|s| s.rows = Some(many));
    let r = k.find("anything").await;
    assert_eq!(
        (r["items"].as_array().unwrap().len(), &r["people"]),
        (2_000, &json!(400))
    );
    assert!(r["cut"].as_u64().unwrap() > 0);
    let many = (0..700)
        .map(|p| row(format!("p{p}"), "x", "a.mp3", json!(5)))
        .collect();
    k.fake.script(|s| s.rows = Some(many));
    let r = k.find("anything").await;
    assert_eq!((&r["people"], &r["cut"]), (&json!(500), &json!(200)));

    // a line without an end: what came before it stays
    k.fake.script(|s| {
        s.rows = Some(vec![
            bad("fair", "x", "good.mp3", json!(5)),
            bad("a", "x", &"n".repeat(100_000), json!(5)),
        ])
    });
    assert_eq!(
        k.find("anything").await["items"].as_array().unwrap().len(),
        1
    );
}

#[tokio::test]
async fn only_sound_when_only_sound_was_asked_for() {
    let k = Kit::on().await;
    let sid = k
        .net
        .search(0, Asker::default(), "example".into(), true)
        .unwrap();
    let r = k.all(&sid).await;
    assert_eq!(
        (r["items"].as_array().unwrap().len(), &r["cut"]),
        (2, &json!(0))
    );
}

#[tokio::test]
async fn a_search_nobody_answers_ends_and_too_many_wait() {
    let k = Kit::on().await;
    k.fake.script(|s| s.never_answers = true);
    let sid = k
        .net
        .search(0, Asker::default(), "words".into(), false)
        .unwrap();
    let r = k
        .net
        .results(&sid, 0, 200, Duration::from_millis(50))
        .await
        .unwrap();
    assert_eq!((&r["done"], &r["items"]), (&json!(false), &json!([])));
    k.later(10_500);
    until("done", || {
        let r = futures(k.net.results(&sid, 0, 200, Duration::ZERO));
        r["done"] == true
    })
    .await;
    for _ in 0..15 {
        k.net
            .search(0, Asker::default(), "words".into(), false)
            .unwrap();
    }
    // the sixteenth takes the place of the one that ended, and then there is none
    k.net
        .search(0, Asker::default(), "words".into(), false)
        .unwrap();
    assert_eq!(
        k.net
            .results(&sid, 0, 200, Duration::ZERO)
            .await
            .unwrap_err()
            .1,
        "unknown"
    );
    assert_eq!(
        k.net
            .search(0, Asker::default(), "words".into(), false)
            .unwrap_err(),
        No(503, "busy", None)
    );
}

/// A future that is ready at once.
fn futures<T: std::fmt::Debug>(f: impl std::future::Future<Output = Result<T, No>>) -> T {
    let mut f = std::pin::pin!(f);
    let mut cx = std::task::Context::from_waker(std::task::Waker::noop());
    match f.as_mut().poll(&mut cx) {
        std::task::Poll::Ready(r) => r.unwrap(),
        _ => panic!("not ready"),
    }
}

#[tokio::test]
async fn twenty_searches_a_minute() {
    let k = Kit::on().await;
    for _ in 0..20 {
        k.find("nothing like it").await;
    }
    let no = k
        .net
        .search(0, Asker::default(), "words".into(), false)
        .unwrap_err();
    assert_eq!((no.0, no.1), (429, "limit"));
    assert!((1..=60).contains(&no.2.unwrap()));
    k.later(60_500);
    k.net
        .search(0, Asker::default(), "words".into(), false)
        .unwrap();
}

#[tokio::test]
async fn a_file_that_is_not_what_was_listed() {
    let k = Kit::on().await;
    // another size than the list said
    k.fake.script(|s| s.size = Some(5));
    let (h, _) = k.fetch(Mode::Warm).await;
    until("failed", || k.row(&h)["status"] == "failed").await;
    assert_eq!(
        (&k.row(&h)["why"], k.fake.count("get")),
        (&json!("changed"), 1)
    );
    // other first bytes than its ending says: once more, then given up, and nothing of it stays
    k.fake.script(|s| (s.size, s.spoil) = (None, true));
    k.net.set_mode(&h, Some(0), Mode::Warm, u64::MAX).unwrap();
    until("failed", || {
        k.fake.count("get") == 3 && k.row(&h)["status"] == "failed"
    })
    .await;
    assert_eq!(k.file(&h, 0)["have"], 0);
    // right at last, with more behind it than the list said: not one byte too many is kept
    k.fake.script(|s| (s.spoil, s.more) = (false, 500_000));
    k.net.set_mode(&h, Some(0), Mode::Warm, u64::MAX).unwrap();
    until("over", || {
        k.file(&h, 0)["complete"] == true || k.row(&h)["status"] == "failed"
    })
    .await;
    let part = std::fs::metadata(k.dir.join("cache").join(&h).join("0.part")).unwrap();
    assert!(part.len() <= MB as u64);
}

#[tokio::test]
async fn a_record_that_is_not_ours_is_set_aside() {
    let k = Kit::on().await;
    let (h, _) = k.fetch(Mode::Warm).await;
    until("whole", || k.file(&h, 0)["complete"] == true).await;
    k.net.stop();
    let at = k.dir.join("cache").join(&h).join("item.json");
    let good = std::fs::read_to_string(&at).unwrap();
    let load = || bridge(&k.fake, &k.gate, &k.dir, true).is_item(&h);
    assert!(load());
    for bad in [
        good.replace(WHO, "somebody"),
        good.replace("01 First", "01 first"),
        "{".into(),
        String::new(),
    ] {
        std::fs::write(&at, bad).unwrap();
        assert!(!load() && !at.exists());
    }
    // a part that is shorter than its record says is not believed
    std::fs::write(&at, &good).unwrap();
    std::fs::write(at.with_file_name("0.part"), b"fLaC").unwrap();
    let net = bridge(&k.fake, &k.gate, &k.dir, true);
    assert_eq!(net.item_json(&h).unwrap()["files"][0]["have"], 0);
}

#[tokio::test]
async fn without_a_cache_it_only_plays() {
    let k = Kit::new().await;
    let net = bridge(&k.fake, &k.gate, &k.dir, false);
    net.turn(0, true);
    assert_eq!(net.json()["networks"][0]["share"]["saved"], false);
    let beat = beating(&net, &k.starved);
    until("ready", || net.json()["networks"][0]["state"] == "ready").await;
    let ask = || Ask::Handles {
        who: Asker::default(),
        folder: None,
        files: vec!["x".into()],
        count: 1,
        size: 1,
    };
    assert_eq!(
        net.make(ask(), Mode::Warm, u64::MAX).await.unwrap_err(),
        No(409, "cache-off", None)
    );
    beat.abort();
}

#[tokio::test]
async fn a_pause_and_a_starved_stream_hold_the_background() {
    let k = Kit::on().await;
    k.fake.script(|s| s.until = Some(100_000));
    let (h, _) = k.fetch(Mode::Warm).await;
    until("some", || k.file(&h, 0)["have"] == 100_000).await;
    k.net.hold(&h, None, true).unwrap();
    assert_eq!(
        (&k.row(&h)["status"], &k.file(&h, 0)["held"]),
        (&json!("paused"), &json!(true))
    );
    assert_eq!(k.file(&h, 1)["held"], false);
    k.fake.script(|s| s.until = None);
    some().await;
    assert_eq!(k.file(&h, 0)["have"], 100_000);
    k.starved.store(true, Ordering::Relaxed);
    k.net.hold(&h, Some(0), false).unwrap();
    some().await;
    assert_eq!(
        (&k.row(&h)["status"], k.file(&h, 0)["have"].as_u64()),
        (&json!("waiting"), Some(100_000))
    );
    k.starved.store(false, Ordering::Relaxed);
    until("whole", || k.file(&h, 0)["complete"] == true).await;
}

#[tokio::test]
async fn keeping_never_replaces_a_file() {
    let k = Kit::on().await;
    let (h, _) = k.fetch(Mode::Warm).await;
    until("whole", || k.file(&h, 0)["complete"] == true).await;
    let theirs = k.dir.join("keep").join(crate::paths::keep_rel_path(
        "Example Album",
        &["01 First.flac".into()],
        true,
        0,
    ));
    std::fs::create_dir_all(theirs.parent().unwrap()).unwrap();
    std::fs::write(&theirs, "mine").unwrap();
    k.net.set_mode(&h, Some(0), Mode::Keep, u64::MAX).unwrap();
    until("kept", || k.file(&h, 0)["localPath"].is_string()).await;
    assert_ne!(k.file(&h, 0)["localPath"], theirs.display().to_string());
    assert_eq!(std::fs::read(&theirs).unwrap(), b"mine");
    k.net.delete_kept(&h, 0).unwrap();
    assert!(theirs.exists());
    assert_eq!(
        (&k.file(&h, 0)["mode"], &k.file(&h, 0)["have"]),
        (&json!("stream"), &json!(0))
    );
}
