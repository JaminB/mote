// What others get from here, over real streams: who may have what at which moment, the line, and how it ends.

use super::driver::{BoxFut, Login};
use super::drivers::example::Example;
use super::layer::{Net, Places, Slot};
use super::send::*;
use super::share::*;
use super::tests::{beating, folder, some, until, Kit, MB};
use crate::testnet::{flac, Fake, Given};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering::SeqCst};
use std::sync::{Arc, Mutex};
use std::time::Duration;

const A: &str = "00112233445566778899aabbccddeeff00112233";
const B: &str = "10112233445566778899aabbccddeeff00112233";
const FIRST: &str = "Music\\Example Artist\\Example Album (2001)\\01 First.flac";
const SECOND: &str = "Music\\Example Artist\\Example Album (2001)\\02 Second.flac";

/// The music that is here, as the rest of the bridge would tell it.
struct Music {
    net: std::sync::Weak<Net>,
    all: Arc<Mutex<Vec<Holding>>>,
    disk: Arc<Disk>,
}

/// A slow disk: whoever reads from it waits while it is held.
#[derive(Default)]
struct Disk {
    held: AtomicBool,
    asked: AtomicUsize,
    /// Bytes that asked for the bridge's own upload limit.
    room: AtomicUsize,
}

impl Disk {
    fn hold(&self, yes: bool) {
        self.held.store(yes, SeqCst);
    }
    fn asked(&self) -> usize {
        self.asked.load(SeqCst)
    }
}

impl Here for Music {
    fn holding(&self, h: &str) -> Option<Holding> {
        self.disk.asked.fetch_add(1, SeqCst);
        // not for ever: a test that failed ends too
        for _ in 0..2_000 {
            if !self.disk.held.load(SeqCst) {
                break;
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        let all = self.all.lock().unwrap();
        all.iter().find(|t| t.h == h).cloned()
    }
    fn list(&self, old: Duration) -> BoxFut<'_, Arc<List>> {
        Box::pin(async move {
            while self.disk.held.load(SeqCst) {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
            let net = self.net.upgrade().unwrap();
            let was = net.share.within(old);
            was.unwrap_or_else(|| net.share.list(|| self.all.lock().unwrap().clone()))
        })
    }
    fn room(&self, bytes: usize) -> BoxFut<'_, ()> {
        self.disk.room.fetch_add(bytes, SeqCst);
        Box::pin(async {})
    }
}

struct Out {
    disk: Arc<Disk>,
    k: Kit,
    all: Arc<Mutex<Vec<Holding>>>,
}

fn song(dir: &std::path::Path, h: &str, n: usize, size: usize) -> Its {
    let at = dir.join("cache").join(format!("{}-{n}", &h[..4]));
    std::fs::write(&at, flac(size, n as u8)).unwrap();
    Its {
        name: format!("path {n}.flac"),
        called: format!("path {n}.flac"),
        now: None,
        length: size as u64,
        at: Some(at),
        asked: false,
        untold: false,
    }
}

fn album(k: &Kit, h: &str, sizes: &[usize]) -> Holding {
    let files = sizes.iter().enumerate();
    Holding {
        h: h.into(),
        from: From::Torrent,
        private: false,
        tracker: false,
        files: files.map(|(n, s)| song(&k.dir, h, n, *s)).collect(),
    }
}

impl Out {
    async fn new(sizes: &[usize]) -> Out {
        let k = Kit::on().await;
        let all = Arc::new(Mutex::new(vec![album(&k, A, sizes)]));
        let disk = Arc::default();
        let o = Out { disk, k, all };
        o.name(json!({ "0": "01 First", "1": "02 Second", "2": "03 Third" }));
        open(&o.k.net, &o.all, &o.disk);
        o.k.net.set_share(0, true).await.unwrap();
        let n = sizes.len().min(3) as u64;
        until("told", || o.shares() == Some((n, 1))).await;
        o
    }

    fn name(&self, files: Value) {
        self.named(json!({ A: { "kind": "music", "artist": "Example Artist", "album": "Example Album", "year": 2001, "files": files } }));
    }

    fn named(&self, v: Value) {
        let may = |h: &str| {
            let all = self.all.lock().unwrap();
            let t = all.iter().find(|t| t.h == h).cloned();
            t.map(|t| (t, Own::of([])))
        };
        let v = parse_names(v.as_object().unwrap()).unwrap();
        self.k.net.share.name(v, may, |_| true).unwrap();
    }

    fn shares(&self) -> Option<(u64, u64)> {
        self.k.fake.shares.lock().unwrap().last().copied()
    }

    /// The first item as it is from here on. No list is made anew for it.
    fn now(&self, change: impl FnOnce(&mut Holding)) {
        change(&mut self.all.lock().unwrap()[0]);
    }

    async fn said(&self, id: u64, what: &str) -> Value {
        let f = &self.k.fake;
        until(what, || f.answer(id, what).is_some()).await;
        f.answer(id, what).unwrap()
    }

    /// A file, once it ended.
    async fn get(&self, who: &str, name: &str, at: u64) -> Given {
        let id = self.k.fake.wants_file(who, name, at);
        self.end(id).await
    }

    async fn end(&self, id: u64) -> Given {
        let f = &self.k.fake;
        let no = || {
            let v = f.answer(id, "no")?;
            v["why"].as_str().map(str::to_string)
        };
        until("an end", || f.given(id).ended || no().is_some()).await;
        let mut g = f.given(id);
        g.no = g.no.or(no());
        g
    }

    async fn refused(&self, who: &str, name: &str) -> String {
        let g = self.get(who, name, 0).await;
        assert!(g.bytes.is_empty() && g.size.is_none(), "{name}");
        g.no.expect(name)
    }

    fn uploads(&self) -> Value {
        self.k.net.uploads(0)
    }

    /// Somebody takes so much of the first file and no more. -> its id there
    async fn going(&self, who: &str, name: &str) -> u64 {
        self.k.fake.takes.send_replace(100_000);
        let id = self.k.fake.wants_file(who, name, 0);
        until("on its way", || {
            self.k.fake.given(id).bytes.len() == 100_000
        })
        .await;
        id
    }

    /// Its link is cut, and what had left already is all that ever comes.
    async fn cut(&self, id: u64) {
        self.k.fake.takes.send_replace(usize::MAX);
        until("cut", || {
            // a cut may be an end or an error there; both stop the bytes
            self.uploads()["now"] == json!([])
        })
        .await;
        some().await;
        let n = self.k.fake.given(id).bytes.len();
        some().await;
        assert_eq!(self.k.fake.given(id).bytes.len(), n);
        assert!(n < BIG, "not all of it: {n}");
    }

    fn shelf(&self) -> Shelf {
        Shelf::new(&self.k.net, 0)
    }

    /// All that others see, whoever asks.
    async fn list(&self) -> Vec<Offered> {
        self.k.later(1000);
        static N: AtomicUsize = AtomicUsize::new(0);
        let who = he(&format!("reader {}", N.fetch_add(1, SeqCst)));
        let l = self.shelf().list(&who, None).await;
        l.unwrap().now().await
    }
}

fn open(net: &Arc<Net>, all: &Arc<Mutex<Vec<Holding>>>, disk: &Arc<Disk>) {
    net.sends.open(Arc::new(Music {
        net: Arc::downgrade(net),
        all: all.clone(),
        disk: disk.clone(),
    }));
}

/// More than two sockets hold between them.
const BIG: usize = 24 * MB;

fn he(name: &str) -> Taker {
    Taker {
        name: name.into(),
        ip: None,
        first: false,
    }
}

fn is_file(g: &Given, n: usize, size: usize, from: usize) -> bool {
    g.size == Some(size as u64) && g.bytes == flac(size, n as u8)[from..]
}

#[tokio::test]
async fn others_find_list_and_fetch_what_is_shared() {
    let o = Out::new(&[MB, 5_000, 6_000]).await;
    let f = &o.k.fake;
    let search = |text: &str| f.want(json!({ "want": "search", "who": "one", "text": text }));
    let v = o.said(search("FIRST  example"), "found").await;
    assert_eq!(v["files"], json!([[FIRST, MB]]));
    let v = o.said(search("artist -first"), "found").await;
    assert_eq!(v["files"].as_array().unwrap().len(), 2);
    o.k.later(1000);
    for none in [
        "-first",
        "ab",
        "first example-never",
        "path",
        "cache",
        "nothing",
    ] {
        let id = search(none);
        some().await;
        assert_eq!(f.answer(id, "found"), None, "{none}");
    }
    // five answers a second
    let ids: Vec<u64> = (0..8).map(|_| search("example")).collect();
    some().await;
    let n = ids.iter().filter(|i| f.answer(**i, "found").is_some());
    assert_eq!(n.count(), 5);

    let list = |folder: Value| f.want(json!({ "want": "list", "who": "one", "folder": folder }));
    let v = o.said(list(Value::Null), "found").await;
    assert_eq!(v["files"].as_array().unwrap().len(), 3);
    assert_eq!(v["files"][1], json!([SECOND, 5_000]));
    let v = o.said(
        list(json!("Music\\Example Artist\\Example Album (2001)")),
        "found",
    );
    assert_eq!(v.await["files"].as_array().unwrap().len(), 3);
    o.k.later(1000);
    for folder in ["Music", "Music\\Example Artist", "", ".."] {
        let v = o.said(list(json!(folder)), "found").await;
        assert_eq!(v["files"], json!([]), "{folder}");
    }

    assert!(is_file(&o.get("one", FIRST, 0).await, 0, MB, 0));
    assert!(is_file(&o.get("one", FIRST, 300_001).await, 0, MB, 300_001));
    // where it ends, and one farther
    let g = o.get("two", SECOND, 5_000).await;
    assert_eq!((g.size, g.bytes.len()), (Some(5_000), 0));
    for far in [5_001, u64::MAX] {
        let g = o.get("two", SECOND, far).await;
        assert_eq!((g.no.as_deref(), g.bytes.len()), (Some("range"), 0));
    }
    until("all places are free", || o.uploads()["now"] == json!([])).await;
    let v = o.uploads();
    assert_eq!(v["today"], json!({ "songs": 3, "people": 2 }));
    assert_eq!(v["week"], v["today"]);
}

/// One word for all of it, so that nobody learns what is here.
#[tokio::test]
async fn a_name_is_one_whole_string_and_everything_else_is_not_shared() {
    let o = Out::new(&[3_000, 5_000]).await;
    let path = o.all.lock().unwrap()[0].files[0].at.clone().unwrap();
    for name in [
        "",
        "..",
        "01 First.flac",
        "path 0.flac",
        &path.display().to_string(),
        A,
        &format!("{A}:0"),
        &FIRST.replace('\\', "/"),
        &FIRST.to_uppercase(),
        &FIRST.replace(
            "Example Album (2001)\\",
            "Example Album (2001)\\..\\Example Album (2001)\\",
        ),
        &format!("{FIRST} "),
        &format!("\\{FIRST}"),
        "Music\\Example Artist\\Example Album (2001)",
        "Music\\Example Artist\\Example Album (2001)\\09 None.flac",
    ] {
        assert_eq!(o.refused("one", name).await, "not-shared");
    }
    let r = o.shelf().ask(he("one"), b"Music\\\xff").await;
    assert_eq!(r.err(), Some(Deny::NotShared));
    // one that is here and left out sounds the same
    let t = o.all.lock().unwrap()[0].clone();
    o.k.net.share.set(&t, Some(1), false).unwrap();
    assert_eq!(o.refused("one", SECOND).await, "not-shared");
    assert!(is_file(&o.get("one", FIRST, 0).await, 0, 3_000, 0));
}

#[tokio::test]
async fn the_names_of_the_list_before_hold_for_ten_minutes_and_none_older() {
    let o = Out::new(&[3_000]).await;
    let name = |t: &str| FIRST.replace("01 First", t);
    let renamed = async |t: &str| {
        o.name(json!({ "0": t }));
        let l = o.list().await;
        assert_eq!(l[0].name, name(t));
    };
    renamed("Second name").await;
    assert!(is_file(&o.get("one", FIRST, 0).await, 0, 3_000, 0));
    // the same list made anew does not count
    o.k.net.share.changed();
    renamed("Second name").await;
    assert!(is_file(&o.get("one", FIRST, 0).await, 0, 3_000, 0));
    renamed("Third name").await;
    assert_eq!(o.refused("one", FIRST).await, "not-shared");
    assert!(is_file(
        &o.get("one", &name("Second name"), 0).await,
        0,
        3_000,
        0
    ));
    o.k.later(600_000);
    let old = o.refused("one", &name("Second name")).await;
    assert_eq!(old, "not-shared");
    assert!(is_file(
        &o.get("one", &name("Third name"), 0).await,
        0,
        3_000,
        0
    ));
}

/// The list still names it: only what is asked when it is opened keeps it here.
#[tokio::test]
async fn each_rule_is_asked_when_the_file_is_opened() {
    let o = Out::new(&[3_000]).await;
    let good = o.all.lock().unwrap()[0].clone();
    let at = good.files[0].at.clone().unwrap();
    let bytes = std::fs::read(&at).unwrap();
    type Change = Box<dyn Fn(&mut Holding)>;
    let rules: Vec<(&str, Change)> = vec![
        ("private", Box::new(|t| t.private = true)),
        ("tracker", Box::new(|t| t.tracker = true)),
        ("asked", Box::new(|t| t.files[0].asked = true)),
        ("untold", Box::new(|t| t.files[0].untold = true)),
        ("part", Box::new(|t| t.files[0].at = None)),
        ("ending", Box::new(|t| t.files[0].called = "a.txt".into())),
        (
            "ending of the bytes",
            Box::new(|t| t.files[0].called = "a.mp3".into()),
        ),
        ("length", Box::new(|t| t.files[0].length += 1)),
        ("gone", Box::new(|t| t.h = B.into())),
    ];
    for (what, change) in &rules {
        o.now(change);
        assert_eq!(o.refused("one", FIRST).await, "not-shared", "{what}");
        o.now(|t| *t = good.clone());
        assert!(
            is_file(&o.get("one", FIRST, 0).await, 0, 3_000, 0),
            "{what}"
        );
    }
    // on the disk
    let mut other = bytes.clone();
    other[..4].copy_from_slice(b"%PDF");
    for (what, now) in [("first bytes", &other[..]), ("cut", &bytes[..2_999])] {
        std::fs::write(&at, now).unwrap();
        assert_eq!(o.refused("one", FIRST).await, "not-shared", "{what}");
    }
    std::fs::remove_file(&at).unwrap();
    assert_eq!(o.refused("one", FIRST).await, "not-shared");
    std::fs::write(&at, &bytes).unwrap();
    assert!(is_file(&o.get("one", FIRST, 0).await, 0, 3_000, 0));
    // by the owner: a song, an artist, no music any more
    let s = &o.k.net.share;
    s.set(&good, Some(0), false).unwrap();
    assert_eq!(o.refused("one", FIRST).await, "not-shared");
    s.set(&good, Some(0), true).unwrap();
    s.set_artist("Example Artist", false).unwrap();
    assert_eq!(o.refused("one", FIRST).await, "not-shared");
    s.set_artist("Example Artist", true).unwrap();
    assert!(is_file(&o.get("one", FIRST, 0).await, 0, 3_000, 0));
    o.named(json!({ A: { "kind": null } }));
    assert_eq!(o.refused("one", FIRST).await, "not-shared");
}

/// Changed after somebody got his place, and before he took the file.
#[tokio::test]
async fn it_is_asked_again_when_the_turn_comes() {
    let o = Out::new(&[3_000]).await;
    let t = o.shelf().ask(he("one"), FIRST.as_bytes()).await.unwrap();
    t.turn().await.unwrap();
    // nothing told the line
    o.now(|t| t.private = true);
    assert_eq!(t.send(0).await.err(), Some(Deny::NotShared));
    o.now(|t| t.private = false);
    let t = o.shelf().ask(he("one"), FIRST.as_bytes()).await.unwrap();
    t.turn().await.unwrap();
    o.k.net.set_share(0, false).await.unwrap();
    assert_eq!(t.send(0).await.err(), Some(Deny::NotShared));
    let no = o.shelf().ask(he("one"), FIRST.as_bytes()).await;
    assert_eq!(no.err(), Some(Deny::NotShared));
    assert!(o.shelf().list(&he("x"), None).await.unwrap().is_empty());
    assert!(o.shelf().find("example", &[]).await.is_empty());
    assert_eq!(o.shelf().counts(), (0, 0));
}

#[tokio::test]
async fn two_at_once_one_for_each_person_and_who_had_one_goes_behind_the_others() {
    let o = Out::new(&[3_000, 4_000, 5_000]).await;
    let s = o.shelf();
    let third = FIRST.replace("01 First", "03 Third");
    let ask = async |who: Taker, name: &str| s.ask(who, name.as_bytes()).await;
    let a1 = ask(he("a"), FIRST).await.unwrap();
    let a2 = ask(he("A"), SECOND).await.unwrap();
    let a3 = ask(he("a"), &third).await.unwrap();
    assert_eq!([a1.place(), a2.place(), a3.place()], [0, 1, 2]);
    let b1 = ask(he("b"), FIRST).await.unwrap();
    assert_eq!(b1.place(), 0, "a place is free, and the next of `a` waits");
    let c1 = ask(he("c"), FIRST).await.unwrap();
    let c2 = ask(he("c"), SECOND).await.unwrap();
    let places = || [&a2, &a3, &c1, &c2].map(Ticket::place);
    assert_eq!(places(), [2, 4, 1, 3]);
    assert_eq!(o.k.net.json()["networks"][0]["uploads"]["waiting"], 4);
    drop(a1.send(0).await.unwrap());
    assert_eq!(places(), [1, 3, 0, 2], "`c` has it, and `a` is next");
    drop(b1);
    assert_eq!(places(), [0, 2, 0, 1]);
    // the owner lets more in; still one for each
    o.k.net.set_up(0, Some(3), None);
    assert_eq!(places(), [0, 2, 0, 1]);
    let d1 = ask(he("d"), FIRST).await.unwrap();
    assert_eq!(d1.place(), 0);
    drop((a2, a3, c1, c2, d1));

    // another name from the same address is no other person
    let from = |name: &str, n: u8| Taker {
        name: name.into(),
        ip: Some([203, 0, 113, n].into()),
        first: false,
    };
    let e = ask(from("e", 1), FIRST).await.unwrap();
    let f = ask(from("f", 1), FIRST).await.unwrap();
    let g = ask(from("g", 2), FIRST).await.unwrap();
    assert_eq!([e.place(), f.place(), g.place()], [0, 1, 0]);
}

#[tokio::test]
async fn whom_a_network_lets_go_first_goes_before_the_others_and_ends_nothing() {
    let o = Out::new(&[3_000, 4_000]).await;
    let s = o.shelf();
    let ask = async |who: Taker, name: &str| s.ask(who, name.as_bytes()).await.unwrap();
    let a = ask(he("a"), SECOND).await;
    assert_eq!((a.place(), a.size()), (0, 4_000));
    let b = ask(he("b"), FIRST).await;
    let (c, d) = (ask(he("c"), FIRST).await, ask(he("d"), FIRST).await);
    assert_eq!([b.place(), c.place(), d.place()], [0, 1, 2]);
    let first = |name: &str| Taker {
        first: true,
        ..he(name)
    };
    let e = ask(first("e"), FIRST).await;
    let e2 = ask(first("e"), SECOND).await;
    let f = ask(first("f"), FIRST).await;
    let places = [&b, &c, &d, &e, &e2, &f].map(Ticket::place);
    assert_eq!(places, [0, 4, 5, 1, 3, 2]);
    // one who is let go first only since he asked goes by the time he asked, among those too
    let d2 = ask(first("d"), FIRST).await;
    assert_eq!([&d2, &e, &f, &c].map(Ticket::place), [1, 2, 3, 5]);
    drop(a);
    assert_eq!([&d2, &e, &c].map(Ticket::place), [0, 1, 4]);
}

#[tokio::test]
async fn the_line_is_no_longer_than_its_limits_and_a_repeated_wish_keeps_its_place() {
    // more songs than one may wait for
    let o = Out::new(&[100; 30]).await;
    let titles: serde_json::Map<String, Value> = (0..30)
        .map(|i| (i.to_string(), json!(format!("n{i}"))))
        .collect();
    o.name(Value::Object(titles));
    o.list().await;
    let s = o.shelf();
    let name = |i: usize| FIRST.replace("01 First", &format!("n{i}"));
    let ask = async |who: &str, i: usize| s.ask(he(who), name(i).as_bytes()).await;
    let mut all = Vec::new();
    for i in 0..21 {
        all.push(ask("a", i).await.unwrap());
    }
    assert_eq!(all[20].place(), 20, "one has its turn");
    assert_eq!(ask("a", 21).await.err(), Some(Deny::TooMany));
    // once more for the fifth of them
    let again = ask("a", 5).await.unwrap();
    assert_eq!(again.place(), 5);
    assert_eq!(all[5].turn().await, Err(Deny::Late));
    drop(std::mem::replace(&mut all[5], again));
    assert_eq!(all[5].place(), 5, "the one before takes nothing with it");
    for who in ["b", "c", "d", "e", "f"] {
        for i in 0..20 {
            match ask(who, i).await {
                Ok(t) => all.push(t),
                Err(e) => assert_eq!(e, Deny::Full),
            }
        }
    }
    let up = o.k.net.json()["networks"][0]["uploads"].clone();
    assert_eq!(up["waiting"], 100);
    assert_eq!(ask("g", 0).await.err(), Some(Deny::Full));
    // a full line says nothing of a name: one that is here and left out sounds like one that never was
    let t = o.all.lock().unwrap()[0].clone();
    o.k.net.share.set(&t, Some(29), false).unwrap();
    for who in ["a", "g"] {
        assert_eq!(ask(who, 29).await.err(), Some(Deny::NotShared));
        assert_eq!(ask(who, 99).await.err(), Some(Deny::NotShared));
    }

    // whose turn came and who does not come, and whoever does not ask again in half an hour
    o.k.later(90_000);
    // 21 of `a`, 20 of `b`, then those of `c` and `d`: who had a turn is behind them
    until("the first turns went on", || {
        all[41].place() == 0 && all[61].place() == 0
    })
    .await;
    assert_ne!(all[1].place(), 0);
    assert_eq!(all[0].turn().await, Err(Deny::Late));
    let kept = ask("a", 9).await.unwrap();
    o.k.later(30 * 60_000 - 90_000);
    until("the rest", || o.uploads()["waiting"].as_u64() < Some(3)).await;
    assert_eq!(all[8].turn().await, Err(Deny::Late));
    assert_ne!(kept.turn().await, Err(Deny::Closed));
}

/// Each way in which the owner takes something back. It has ended, or is refused, before he is answered.
#[tokio::test]
async fn what_is_on_its_way_ends_when_it_may_not_go_on() {
    let o = Out::new(&[BIG, 3_000]).await;
    let (net, t) = (o.k.net.clone(), o.all.lock().unwrap()[0].clone());
    let share = &net.share;
    let song = |share_it: bool| share.set(&t, Some(0), share_it).map(drop);
    let artist = |share_it: bool| share.set_artist("example artist", share_it).map(drop);
    let named = |yes: bool| {
        let files = json!({ "0": "01 First", "1": "02 Second" });
        match yes {
            true => o.name(files),
            false => o.named(json!({ A: { "kind": null } })),
        }
        Ok(())
    };
    let private = |not: bool| {
        o.now(|t| t.private = !not);
        Ok(())
    };
    type Way<'a> = &'a dyn Fn(bool) -> Result<(), &'static str>;
    for (what, way) in [
        ("a song", &song as Way),
        ("an artist", &artist),
        ("no music", &named),
        ("private", &private),
    ] {
        let id = o.going("one", FIRST).await;
        let waits = o.shelf().ask(he("one"), FIRST.as_bytes()).await.unwrap();
        assert_eq!(waits.place(), 1);
        way(false).unwrap();
        net.recheck(None);
        assert_eq!(o.uploads()["now"], json!([]), "{what}");
        assert_eq!(waits.turn().await, Err(Deny::NotShared), "{what}");
        o.cut(id).await;
        assert_eq!(o.refused("one", FIRST).await, "not-shared", "{what}");
        way(true).unwrap();
        o.list().await;
    }
    // the other song of the album goes on
    let id = o.going("one", FIRST).await;
    share.set(&t, Some(1), false).unwrap();
    net.recheck(None);
    o.k.fake.takes.send_replace(usize::MAX);
    assert!(is_file(&o.end(id).await, 0, BIG, 0));
    share.set(&t, Some(1), true).unwrap();
    // what nobody pressed is seen a little later
    let id = o.going("one", FIRST).await;
    private(false).unwrap();
    o.k.later(5_000);
    o.cut(id).await;
}

/// He does not read, so some MB wait in the system when the owner takes the song back.
#[tokio::test(flavor = "multi_thread")]
async fn what_waits_to_be_sent_is_dropped_with_the_cut() {
    use tokio::io::AsyncReadExt;
    let o = Out::new(&[BIG]).await;
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let to = crate::egress::Dest::Here(l.local_addr().unwrap());
    let gate = super::driver::NetGate::new(o.k.gate.clone(), Default::default());
    let link = gate.source("one", &to).await.unwrap();
    let (mut theirs, _) = l.accept().await.unwrap();
    let t = o.shelf().ask(he("one"), FIRST.as_bytes()).await.unwrap();
    let out = t.send(0).await.unwrap();
    let going = tokio::spawn(async move { out.over(link).await.map(drop) });
    some().await;
    some().await;
    let t = o.all.lock().unwrap()[0].clone();
    o.k.net.share.set(&t, Some(0), false).unwrap();
    o.k.net.recheck(None);
    assert!(going.await.unwrap().is_err());
    let mut b = Vec::new();
    // an error and no end, whatever had arrived there already
    assert!(theirs.read_to_end(&mut b).await.is_err());
    assert!(b.len() < BIG);
}

#[tokio::test]
async fn nothing_goes_on_when_sharing_the_sign_in_or_the_gate_ends() {
    let o = Out::new(&[BIG, 3_000]).await;
    let net = o.k.net.clone();
    let share = async |on: bool| net.set_share(0, on).await.unwrap();
    for what in ["share", "off", "gate"] {
        let id = o.going("one", FIRST).await;
        let waits = o.shelf().ask(he("one"), SECOND.as_bytes()).await.unwrap();
        let told = o.k.fake.shares.lock().unwrap().len();
        match what {
            "share" => share(false).await,
            "off" => net.turn(0, false),
            _ => {
                o.k.gate.stop(true);
                until("stopped", || o.uploads()["now"] == json!([])).await;
            }
        }
        assert_eq!(o.uploads()["now"], json!([]), "{what}");
        let why = waits.turn().await.unwrap_err();
        assert_eq!(why == Deny::NotShared, what == "share");
        o.cut(id).await;
        let shelf = o.shelf();
        assert!(shelf.list(&he("x"), None).await.unwrap().is_empty() && shelf.counts() == (0, 0));
        assert!(shelf.ask(he("one"), SECOND.as_bytes()).await.is_err());
        // others see an empty list at once, and everything again after
        if what == "share" {
            until("told", || o.shares() == Some((0, 0))).await;
            share(true).await;
        }
        o.k.gate.stop(false);
        net.turn(0, true);
        o.k.state("ready").await;
        let news = || o.k.fake.shares.lock().unwrap().len() > told;
        until("told again", || news() && o.shares() == Some((2, 1))).await;
        assert!(is_file(&o.get("two", SECOND, 0).await, 1, 3_000, 0));
    }
}

#[tokio::test]
async fn somebody_who_takes_nothing_is_given_up_and_the_bytes_stay_until_then() {
    let o = Out::new(&[BIG, 3_000]).await;
    let net = &o.k.net;
    assert!(!net.sends.going(A));
    let id = o.going("one", FIRST).await;
    let v = o.uploads()["now"][0].clone();
    assert_eq!((&v["as"], &v["length"]), (&json!(FIRST), &json!(BIG)));
    assert!(!v.to_string().contains("one") && !v.to_string().contains(A));
    assert!(net.sends.going(A) && !net.sends.going(B));
    some().await;
    o.k.later(100_000);
    some().await;
    assert!(net.sends.going(A));
    // he takes something after all
    o.k.fake.takes.send_modify(|n| *n += 8 * MB);
    until("more", || o.k.fake.given(id).bytes.len() > 8 * MB).await;
    some().await;
    o.k.later(100_000);
    tokio::time::sleep(Duration::from_millis(700)).await;
    assert!(net.sends.going(A));
    // the two minutes are counted from the write that waits, and the socket's own room decides when that one began: at the latest
    // just now, so six steps reach them
    for step in 0.. {
        if !net.sends.going(A) {
            break;
        }
        assert!(step < 6, "not given up");
        o.k.later(20_001);
        tokio::time::sleep(Duration::from_millis(700)).await;
    }
    o.cut(id).await;
    assert_eq!(o.uploads()["today"]["songs"], 0);

    // the owner ends one
    let id = o.going("one", FIRST).await;
    let uid = o.uploads()["now"][0]["id"].as_str().unwrap().to_string();
    assert!(!net.cut_upload(0, "0"));
    assert!(net.cut_upload(0, &uid) && !net.cut_upload(0, &uid));
    o.cut(id).await;
    // a file whose item is being taken away is closed, and nobody gets in between
    let id = o.going("one", FIRST).await;
    let at = o.all.lock().unwrap()[0].files[0].at.clone().unwrap();
    {
        let _shut = net.shut(A);
        assert_eq!(o.refused("one", SECOND).await, "not-shared");
        std::fs::remove_file(&at).unwrap();
    }
    o.cut(id).await;
    assert!(is_file(&o.get("one", SECOND, 0).await, 1, 3_000, 0));
}

#[tokio::test]
async fn playing_here_goes_before_and_only_the_owners_limit_holds_anybody_back() {
    let o = Out::new(&[BIG, 300_000]).await;
    let id = o.going("one", FIRST).await;
    o.k.starved
        .store(true, std::sync::atomic::Ordering::Relaxed);
    some().await;
    o.k.fake.takes.send_replace(usize::MAX);
    some().await;
    let n = o.k.fake.given(id).bytes.len();
    some().await;
    assert_eq!(o.k.fake.given(id).bytes.len(), n, "nothing more leaves");
    // that is not his fault
    o.k.later(300_000);
    some().await;
    assert!(o.k.net.sends.going(A) && n < BIG);
    o.k.starved
        .store(false, std::sync::atomic::Ordering::Relaxed);
    assert!(is_file(&o.end(id).await, 0, BIG, 0));

    let took = async || {
        let t = std::time::Instant::now();
        assert!(is_file(&o.get("one", SECOND, 0).await, 1, 300_000, 0));
        t.elapsed()
    };
    assert_eq!(o.k.net.json()["networks"][0]["uploads"]["limit"], 0);
    let free = took().await;
    o.k.net.set_up(0, None, Some(150_000));
    let slow = took().await;
    assert!(slow >= Duration::from_millis(1700), "{slow:?} and {free:?}");
}

#[tokio::test]
async fn how_much_went_out_is_kept_as_numbers_and_never_who() {
    let o = Out::new(&[3_000, 4_000]).await;
    for (who, name) in [
        ("example-asker", FIRST),
        ("example-asker", SECOND),
        ("Example-Asker", FIRST),
        ("example-second", FIRST),
    ] {
        o.get(who, name, 0).await;
    }
    until("counted", || o.uploads()["today"]["songs"] == 4).await;
    assert_eq!(o.uploads()["today"]["people"], 2);
    o.k.net.set_up(0, Some(4), Some(1 << 20));
    o.k.net.stop();
    let mut files = String::new();
    for f in std::fs::read_dir(o.k.dir.join("data")).unwrap().flatten() {
        files += &std::fs::read_to_string(f.path()).unwrap();
    }
    assert!(!files.to_lowercase().contains("example-asker"));
    let again = super::tests::bridge(&o.k.fake, &o.k.gate, &o.k.dir, true);
    let v = again.uploads(0);
    assert_eq!(v["week"], json!({ "songs": 4, "people": 2 }));
    let up = again.json()["networks"][0]["uploads"].clone();
    assert_eq!((&up["slots"], &up["limit"]), (&json!(4), &json!(1 << 20)));
    // with the login the numbers go, and the owner's settings stay
    again.forget_account(0).await.unwrap();
    let v = again.uploads(0);
    assert_eq!(v["week"], json!({ "songs": 0, "people": 0 }));
    let third = super::tests::bridge(&o.k.fake, &o.k.gate, &o.k.dir, true);
    assert_eq!(third.uploads(0)["week"], v["week"]);
    assert_eq!(third.json()["networks"][0]["uploads"]["slots"], 4);
}

#[test]
fn a_day_and_a_week_begin_anew_and_a_bad_record_is_none() {
    let up = json!({ "slots": 8, "limit": 16384, "day": 4, "songs": [2, 5], "people": [1, 3] });
    let of = |v: &Value| Up::parse(v);
    assert_eq!(of(&up).file(), Some(up.clone()));
    assert_eq!(of(&up).slots, 8);
    assert_eq!(Up::default().file(), None);
    for (k, bad) in [
        ("slots", json!(0)),
        ("slots", json!(9)),
        ("limit", json!(1)),
        ("limit", json!(1u64 << 40)),
        ("songs", json!([1])),
        ("people", json!("x")),
        ("day", json!(-1)),
    ] {
        let mut v = up.clone();
        v[k] = bad;
        assert_eq!(of(&v), Up::default(), "{k}");
    }
    assert_eq!(of(&json!("x")), Up::default());
    // 1970 began on a Thursday: day 4 was a Monday
    let after = |day: u64| {
        let s = Sends::new(vec![of(&up)]);
        let v = s.uploads(0, 0, day * 86_400 + 5);
        (v["today"]["songs"].clone(), v["week"]["people"].clone())
    };
    assert_eq!(after(4), (json!(2), json!(3)));
    assert_eq!(after(10), (json!(0), json!(3)));
    assert_eq!(after(11), (json!(0), json!(0)));
    assert_eq!(after(3), (json!(0), json!(0)), "the clock was set back");
}

#[tokio::test]
async fn two_networks_share_one_list_and_each_has_its_own_line() {
    let (dir, k) = (folder(), Kit::new().await);
    let other = Fake::start().await;
    let slot = |f: &Fake| Slot {
        driver: Example::new(f.addr),
        login: Some(Login::new("example-owner", "example-word")),
    };
    let places = Places {
        cache: dir.join("cache"),
        keep: dir.join("keep"),
        data: None,
    };
    let net = Net::new(vec![slot(&k.fake), slot(&other)], k.gate.clone(), places);
    let beat = beating(&net, &k.starved);
    let t = album(&k, A, &[3_000, 4_000]);
    let all = Arc::new(Mutex::new(vec![t.clone()]));
    let v = json!({ A: { "kind": "music", "artist": "Example Artist", "album": "Example Album", "year": 2001, "files": { "0": "01 First", "1": "02 Second" } } });
    let v = parse_names(v.as_object().unwrap()).unwrap();
    let may = |_: &str| Some((t.clone(), Own::of([])));
    net.share.name(v, may, |_| true).unwrap();
    open(&net, &all, &Arc::default());
    for n in 0..2 {
        net.turn(n, true);
        net.set_share(n, true).await.unwrap();
    }
    let told = |f: &Fake| f.shares.lock().unwrap().last().copied();
    until("both", || {
        told(&k.fake) == Some((2, 1)) && told(&other) == Some((2, 1))
    })
    .await;
    let ask = async |n: usize, who: &str| {
        let r = Shelf::new(&net, n).ask(he(who), FIRST.as_bytes()).await;
        r.map(|t| (t.place(), t))
    };
    // the same person, and as many as each has places
    let a = [
        ask(0, "one").await,
        ask(0, "two").await,
        ask(1, "one").await,
        ask(1, "two").await,
    ];
    assert!(a.iter().all(|r| r.as_ref().is_ok_and(|t| t.0 == 0)));
    assert_eq!(ask(1, "three").await.map(|t| t.0), Ok(1));
    // off for one of them only, and what is left out is left out of both
    net.set_share(0, false).await.unwrap();
    assert_eq!(ask(0, "one").await.map(|t| t.0), Err(Deny::NotShared));
    assert!(a[2].as_ref().unwrap().1.turn().await.is_ok());
    until("only there", || told(&k.fake) == Some((0, 0))).await;
    net.set_share(0, true).await.unwrap();
    net.share.set(&t, Some(0), false).unwrap();
    net.recheck(None);
    for n in 0..2 {
        assert_eq!(ask(n, "four").await.map(|t| t.0), Err(Deny::NotShared));
    }
    until("one less", || {
        told(&k.fake) == Some((1, 1)) && told(&other) == Some((1, 1))
    })
    .await;
    beat.abort();
    let _ = std::fs::remove_dir_all(&dir);
}

/// The items of the networks alone.
pub(super) struct Mine(pub(super) std::sync::Weak<Net>);

impl Here for Mine {
    fn holding(&self, h: &str) -> Option<Holding> {
        self.0.upgrade()?.holding(h)
    }
    fn list(&self, old: Duration) -> BoxFut<'_, Arc<List>> {
        let net = self.0.upgrade().unwrap();
        let was = net.share.within(old);
        Box::pin(async move { was.unwrap_or_else(|| net.share.list(|| net.holdings())) })
    }
    fn room(&self, _: usize) -> BoxFut<'_, ()> {
        Box::pin(async {})
    }
}

/// The file of an item of a network: a move into the keep directory waits, what the owner takes away is cut first.
#[tokio::test]
async fn an_item_that_is_sent_stays_until_the_owner_wants_it_gone() {
    let k = Kit::on().await;
    k.fake.files.lock().unwrap()[0].bytes = flac(BIG, 0);
    let (h, _) = k.fetch(crate::cache::Mode::Warm).await;
    until("whole", || k.file(&h, 0)["complete"] == true).await;
    k.net.sends.open(Arc::new(Mine(Arc::downgrade(&k.net))));
    let v = json!({ &h: { "kind": "music", "artist": "Example Artist", "files": { "0": "One" } } });
    let v = parse_names(v.as_object().unwrap()).unwrap();
    let may = |h: &str| Some((k.net.holding(h)?, Own::of([])));
    k.net.share.name(v, may, |_| true).unwrap();
    k.net.set_share(0, true).await.unwrap();
    let shelf = Shelf::new(&k.net, 0);
    let name = shelf.list(&he("x"), None).await.unwrap().now().await[0]
        .name
        .clone();
    let going = async || {
        k.fake.takes.send_replace(100_000);
        let id = k.fake.wants_file("one", &name, 0);
        until("on its way", || k.fake.given(id).bytes.len() == 100_000).await;
        id
    };
    let pinned = |k: &Kit| k.net.sizes(&|_, _| false)[0].3;
    until("at rest", || !pinned(&k)).await;
    let id = going().await;
    assert!(pinned(&k) && !k.net.evict(&h, &|_, _| false));
    k.net
        .set_mode(&h, Some(0), crate::cache::Mode::Keep, u64::MAX)
        .unwrap();
    some().await;
    assert_eq!(k.file(&h, 0)["localPath"], Value::Null, "it waits");
    k.fake.takes.send_replace(usize::MAX);
    until("sent", || k.fake.given(id).ended).await;
    assert!(k.fake.given(id).bytes == flac(BIG, 0));
    until("kept", || k.file(&h, 0)["localPath"].is_string()).await;
    let at = PathBuf::from(k.file(&h, 0)["localPath"].as_str().unwrap());

    let id = going().await;
    // refused for want of a word, so nothing ends
    assert_eq!(k.net.forget(&h, None).unwrap_err().0, 409);
    assert!(k.net.sends.going(&h));
    k.net.forget(&h, Some(true)).unwrap();
    assert!(!at.exists() && !k.net.sends.going(&h));
    k.fake.takes.send_replace(usize::MAX);
    some().await;
    assert!(k.fake.given(id).bytes.len() < BIG);
    let no = shelf.ask(he("one"), name.as_bytes()).await;
    assert_eq!(no.err(), Some(Deny::NotShared));
}

#[tokio::test]
async fn a_list_is_as_old_as_what_was_collected_for_it() {
    let o = Out::new(&[3_000]).await;
    let share = &o.k.net.share;
    let day = Duration::from_secs(86_400);
    let l = share.list(|| {
        let was = o.all.lock().unwrap().clone();
        // the owner takes something back in between
        share.changed();
        was
    });
    assert_eq!(l.counts(), (1, 1));
    assert!(share.within(day).is_none());
    share.list(|| o.all.lock().unwrap().clone());
    assert!(share.within(day).is_some());
}

/// A name that says who made it is not understood any more, at once.
#[tokio::test]
async fn no_old_name_tells_an_artist_who_is_hidden_now() {
    let o = Out::new(&[3_000]).await;
    let shown = |s: bool, title: &str| json!({ A: { "kind": "music", "artist": "Example Artist", "artistShown": s, "album": "Example Album", "year": 2001, "files": { "0": title } } });
    o.named(shown(true, "New"));
    assert!(!o.k.net.share.hid_somebody());
    o.list().await;
    assert!(is_file(&o.get("one", FIRST, 0).await, 0, 3_000, 0));
    // what the route for names does
    o.named(shown(false, "New"));
    assert!(o.k.net.share.hid_somebody() && !o.k.net.share.hid_somebody());
    o.k.net.sends.forget_names();
    assert_eq!(o.shelf().counts(), (1, 1), "nobody is told of none");
    for old in [FIRST, &FIRST.replace("01 First", "New")] {
        assert_eq!(o.refused("one", old).await, "not-shared");
    }
    let l = o.list().await;
    assert!(!l[0].name.contains("Example Artist"));
    assert!(is_file(&o.get("one", &l[0].name, 0).await, 0, 3_000, 0));
    // a title alone hides nobody more
    o.named(shown(false, "Newer"));
    assert!(!o.k.net.share.hid_somebody());
}

/// They were looked up, and are written only now.
#[tokio::test]
async fn names_are_asked_for_again_just_before_they_go_out() {
    let o = Out::new(&[3_000, 4_000]).await;
    let (s, t) = (o.shelf(), o.all.lock().unwrap()[0].clone());
    let names = async || {
        o.k.later(1000);
        let found = s.find("example", &[]).await;
        let listed = s.list(&he("one"), None).await.unwrap();
        assert!(!found.is_empty() && !listed.is_empty());
        (found, listed)
    };
    let (found, listed) = names().await;
    assert_eq!((found.now().await.len(), listed.now().await.len()), (2, 2));
    let (found, listed) = names().await;
    o.k.net.share.set(&t, Some(0), false).unwrap();
    for l in [found.now().await, listed.now().await] {
        let l: Vec<&str> = l.iter().map(|o| &o.name[..]).collect();
        assert_eq!(l, [SECOND]);
    }
    let (found, listed) = names().await;
    o.k.net.set_share(0, false).await.unwrap();
    assert!(found.now().await.is_empty() && listed.now().await.is_empty());
}

#[tokio::test]
async fn the_same_wish_again_joins_the_look_that_is_under_way() {
    let o = Out::new(&[3_000, 4_000]).await;
    let ask = |who: &str, name: &str| {
        let (s, who, name) = (o.shelf(), he(who), name.to_string());
        tokio::spawn(async move { s.ask(who, name.as_bytes()).await })
    };
    o.disk.hold(true);
    let was = o.disk.asked();
    let first = ask("one", FIRST);
    some().await;
    let more = [ask("one", FIRST), ask("one", FIRST)];
    // his other wish waits for the first, and somebody else's does not
    let other = ask("one", SECOND);
    some().await;
    assert_eq!(o.disk.asked() - was, 1);
    let two = ask("two", FIRST);
    some().await;
    assert_eq!(o.disk.asked() - was, 2);
    o.disk.hold(false);
    let first = first.await.unwrap().unwrap();
    let mut good = 0;
    for t in more {
        good += usize::from(t.await.unwrap().unwrap().turn().await.is_ok());
    }
    assert_eq!(first.turn().await, Err(Deny::Late));
    assert!(good >= 1);
    other.await.unwrap().unwrap();
    two.await.unwrap().unwrap();
    assert_eq!(o.disk.asked() - was, 3, "one look for each wish");
}

#[tokio::test]
async fn nobody_asks_or_lists_without_end_and_that_answer_says_nothing_of_a_name() {
    let o = Out::new(&[3_000]).await;
    let s = o.shelf();
    let from = |name: &str| Taker {
        name: name.into(),
        ip: Some([203, 0, 113, 1].into()),
        first: false,
    };
    let ask = async |who: &str, name: &str| s.ask(from(who), name.as_bytes()).await.err();
    for _ in 0..120 {
        assert_eq!(ask("one", "none").await, Some(Deny::NotShared));
    }
    // also under another name from there
    for who in ["one", "two"] {
        for name in ["none", FIRST] {
            assert_eq!(ask(who, name).await, Some(Deny::TooMany));
        }
    }
    let r = s.ask(he("three"), FIRST.as_bytes()).await;
    assert!(r.is_ok());
    o.k.later(60_000);
    assert_eq!(ask("one", FIRST).await, None);

    let list = async |who: Taker| s.list(&who, None).await.err();
    for n in 0..20 {
        if n % 5 == 0 {
            o.k.later(1000);
        }
        assert_eq!(list(from("one")).await, None);
    }
    o.k.later(1000);
    assert_eq!(list(from("two")).await, Some(Deny::TooMany));
    // and five a second for all of them
    for n in 0..5 {
        assert_eq!(list(he(&n.to_string())).await, None);
    }
    assert_eq!(list(he("six")).await, Some(Deny::TooMany));
}

#[tokio::test]
async fn on_a_slow_disk_the_regular_look_runs_once() {
    let o = Out::new(&[3_000]).await;
    let t = o.shelf().ask(he("one"), FIRST.as_bytes()).await.unwrap();
    o.k.later(5_000);
    some().await;
    let was = o.disk.asked();
    o.disk.hold(true);
    for _ in 0..4 {
        o.k.later(5_000);
        some().await;
    }
    let n = o.disk.asked() - was;
    o.disk.hold(false);
    assert_eq!(n, 1);
    some().await;
    o.now(|t| t.private = true);
    o.k.later(5_000);
    until("seen", || t.place() == 0 && !o.k.net.sends.wanted(A)).await;
}

/// He asked while it was on, and got into the line when it was off.
#[tokio::test]
async fn a_wish_that_comes_in_after_the_switch_is_refused() {
    let o = Out::new(&[3_000]).await;
    o.k.net.sends.forget_names();
    o.disk.hold(true);
    let s = o.shelf();
    let late = tokio::spawn(async move { s.ask(he("one"), FIRST.as_bytes()).await });
    some().await;
    o.k.net.set_share(0, false).await.unwrap();
    o.disk.hold(false);
    assert_eq!(late.await.unwrap().err(), Some(Deny::NotShared));
}

#[tokio::test]
async fn both_limits_hold_and_a_move_does_not_wait_for_ever() {
    let o = Out::new(&[300_000]).await;
    for limit in [0, 1 << 30] {
        o.k.net.set_up(0, None, Some(limit));
        o.disk.room.store(0, SeqCst);
        assert!(is_file(&o.get("one", FIRST, 0).await, 0, 300_000, 0));
        assert_eq!(o.disk.room.load(SeqCst), 300_000, "{limit}");
    }
    let sends = &o.k.net.sends;
    until("over", || !sends.going(A)).await;
    assert!(!sends.move_waits(A, 0));
    let send = async || {
        let t = o.shelf().ask(he("one"), FIRST.as_bytes()).await.unwrap();
        t.send(0).await.unwrap()
    };
    let out = send().await;
    let half = 30 * 60_000;
    assert!(sends.move_waits(A, 5) && sends.move_waits(A, half + 4));
    assert!(sends.going(A));
    // one after the other keeps it no longer
    drop(out);
    let _out = send().await;
    assert!(!sends.move_waits(A, half + 5) && !sends.going(A));
    // another move later waits anew
    let _out = send().await;
    assert!(sends.move_waits(A, half + 6));
}

#[test]
fn who_takes_little_is_given_up_sooner_while_others_wait() {
    let goes = |bytes: u64, others: bool| {
        let mut he = Patience::default();
        for _ in 0..60 {
            if he.left() == 0 {
                return false;
            }
            he.took(bytes, 10_000, others);
        }
        true
    };
    // in ten seconds each: 64 KiB and 512 KiB are due in two minutes
    assert!(goes(6_000, false) && !goes(5_000, false));
    assert!(goes(44_000, true) && !goes(43_000, true));
}

/// The page asks for the numbers at midnight, and then the same person fetches once more.
#[test]
fn people_are_counted_anew_on_another_day_and_in_another_week() {
    let s = Sends::new(vec![Up::default()]);
    let at = |day: u64| day * 86_400 + 1;
    let gets = |day: u64| {
        s.uploads(0, 0, at(day));
        s.count(0, &he("one"), 0, at(day));
        s.count(0, &he("ONE"), 0, at(day));
        let v = s.uploads(0, 0, at(day));
        [&v["today"], &v["week"]]
            .map(|v| (v["songs"].as_u64().unwrap(), v["people"].as_u64().unwrap()))
    };
    // day 4 was a Monday
    assert_eq!(gets(4), [(2, 1), (2, 1)]);
    assert_eq!(gets(5), [(2, 1), (4, 1)]);
    assert_eq!(gets(11), [(2, 1), (2, 1)]);
}
