// The driver under the real layer, with a server and people of its own on this computer.

use super::standin_tests::*;
use super::wire::{message, packed, text, unpack, In};
use super::*;
use crate::egress::testkit::{FakeProxy, Heard, Manners};
use crate::net::handles::Asker;
use crate::net::tests::{some, until};
use crate::testnet::flac;
use serde_json::{json, Value};
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::mpsc;
use tokio::task::JoinHandle;

const SONG: &str = "Music\\Some Album\\01 Song.flac";

fn query(itself: bool) -> Query {
    Query {
        text: "some words".into(),
        audio: true,
        itself,
    }
}

type Found_ = mpsc::UnboundedReceiver<Found>;

/// A search straight at the driver, that ends when it is aborted.
fn search(w: &World, itself: bool) -> (JoinHandle<Result<(), NetErr>>, Found_) {
    let (to, rows) = mpsc::unbounded_channel();
    let d = w.driver.clone();
    let run = tokio::spawn(async move {
        let rows = Rows(Box::new(move |f| match to.send(f) {
            Ok(()) => Push::Taken,
            Err(_) => Push::Closed,
        }));
        d.search(&query(itself), rows).await
    });
    (run, rows)
}

fn found(who: &str, token: u32, rows: &[(&[u8], u64)]) -> Vec<u8> {
    packed(9, |o| {
        o.text(who).num(token).num(rows.len() as u32);
        for (path, size) in rows {
            o.byte(1).text(path).long(*size).text("").num(0);
        }
        o.flag(true).num(1000).num(0);
    })
}

fn song(size: u64) -> Remote {
    Remote {
        source: "one".into(),
        folder: "Music\\Some Album".into(),
        name: String::from("01 Song.flac"),
        size,
        raw: None,
        check: None,
    }
}

/// What a fetch said on its way.
type Turns = Arc<Mutex<Vec<String>>>;
type Got = Result<(u64, Vec<u8>), NetErr>;

fn fetch(w: &World, f: Remote, offset: u64) -> (JoinHandle<Got>, Turns) {
    let (d, turns) = (w.driver.clone(), Turns::default());
    let says = turns.clone();
    let run = tokio::spawn(async move {
        let ev = Events(Box::new(move |t| {
            says.lock().unwrap().push(match t {
                Turn::Asked => "asked".into(),
                Turn::Queued(n) => format!("{n:?}"),
                Turn::Started => "started".into(),
            })
        }));
        let mut i = d.open(&f, offset, ev).await?;
        let mut b = Vec::new();
        i.body.read_to_end(&mut b).await?;
        Ok((i.size, b))
    });
    (run, turns)
}

fn path(b: &[u8]) -> Vec<u8> {
    In(b).text().unwrap().to_vec()
}

fn turn(token: u32, path: impl AsRef<[u8]>, size: u64) -> Vec<u8> {
    message(40, |o| {
        o.num(1).num(token).text(path).long(size);
    })
}

/// Number and yes or no of an answer to a turn, and the reason.
fn yes(b: &[u8]) -> (u32, bool, String) {
    let mut i = In(b);
    let (n, yes) = (i.num().unwrap(), i.flag().unwrap());
    (n, yes, i.name().unwrap_or_default())
}

fn asks(code: u32, path: &str) -> Vec<u8> {
    message(code, |o| {
        o.text(path);
    })
}

/// Path and words of a no.
fn no(b: &[u8]) -> (String, String) {
    let mut i = In(b);
    (i.name().unwrap(), i.name().unwrap())
}

#[tokio::test]
async fn it_is_offered_as_it_is_and_facts_hold() {
    let s = slot().await;
    let f = s.driver.facts();
    assert!(s.login.is_none());
    assert_eq!((f.id, f.hosts), ("soulseek", &[HOST][..]));
    assert!(!f.new_each_start && f.makes_name);
    assert_eq!(f.limits.same_address, Some(5));
}

#[tokio::test]
async fn it_signs_in_and_says_that_nobody_can_call() {
    let w = World::on().await;
    let s = &w.server;
    let login = (ME.to_string(), PASS.to_string());
    assert_eq!(*s.logins.lock().unwrap(), [login]);
    assert_eq!(s.hears(2, 1).await, [0; 4]);
    assert_eq!(s.hears(28, 1).await, [2, 0, 0, 0]);
    assert_eq!(s.hears(35, 1).await, [0; 8], "nothing is shared");
    assert_eq!(s.hears(100, 1).await, [0]);
    // a letter: the word that it came
    s.send(message(22, |o| {
        o.num(41).num(1).text("one").text("hello").flag(true);
    }));
    assert_eq!(s.hears(23, 1).await, [41, 0, 0, 0]);
    // messages it does not know are passed over, long ones too
    for code in [7, 64, 83, 1003, 4_000_000_000] {
        s.send(message(code, |o| {
            o.text(vec![7; 100_000]);
        }));
    }
    s.send(message(22, |o| {
        o.num(42);
    }));
    s.hears(23, 2).await;
    assert!(s.told(71).is_empty(), "no place in the tree is asked for");
}

#[tokio::test]
async fn why_a_sign_in_failed() {
    for (hello, state, why) in [
        (Hello::No("INVALIDPASS"), "refused", json!("wrong-password")),
        (Hello::No("INVALIDUSERNAME"), "refused", json!("bad-name")),
        (Hello::No("SVRFULL"), "connecting", json!("full")),
        (Hello::No("SVRPRIVATE"), "connecting", json!("full")),
        (Hello::Closes, "connecting", json!("full")),
    ] {
        let w = World::new().await;
        *w.server.hello.lock().unwrap() = hello;
        w.net.turn(0, true);
        until("an answer", || w.now()["why"] == why).await;
        let now = w.now();
        assert_eq!(now["state"], state);
        assert_eq!(now["retryAt"].is_u64(), state == "connecting");
        // nor again soon: another five may be behind the same address
        w.later(299_000);
        some().await;
        assert_eq!(w.server.logins.lock().unwrap().len(), 1, "{why}");
    }
}

#[tokio::test]
async fn a_server_that_always_closes_is_left_alone_in_the_end() {
    let w = World::new().await;
    *w.server.hello.lock().unwrap() = Hello::Closes;
    w.net.turn(0, true);
    let logins = || w.server.logins.lock().unwrap().len();
    for n in 1..=6 {
        until("a try", || logins() == n).await;
        some().await;
        w.later(1_800_000);
    }
    w.state("refused").await;
    assert_eq!(w.now()["why"], "silent");
    w.later(86_400_000);
    some().await;
    assert_eq!(logins(), 6);
}

#[tokio::test]
async fn one_that_says_nothing_is_not_waited_for() {
    let w = World::new().await;
    *w.server.hello.lock().unwrap() = Hello::Nothing;
    w.net.turn(0, true);
    until("a try", || w.server.logins.lock().unwrap().len() == 1).await;
    some().await;
    assert_eq!(w.now()["state"], "connecting");
    w.later(31_000);
    until("given up", || w.now()["retryAt"].is_u64()).await;
}

#[tokio::test]
async fn signed_in_somewhere_else_it_stays_away_and_after_a_break_it_comes_back() {
    let w = World::on().await;
    w.server.hang_up();
    until("a pause", || w.now()["retryAt"].is_u64()).await;
    w.later(16_000);
    w.state("ready").await;
    assert_eq!(w.server.logins.lock().unwrap().len(), 2);
    w.server.send(message(41, |_| {}));
    w.state("refused").await;
    assert_eq!(w.now()["why"], "elsewhere");
}

#[tokio::test]
async fn a_search_and_those_who_answer() {
    let w = World::on().await;
    let mut one = w.person("one").await;
    // nobody searches, so nobody is called back
    w.server.call(&one, "P", 5, false);
    assert_eq!(In(&w.server.hears(1001, 1).await).num(), Some(5));
    assert!(one.nobody_called());

    let (run, mut rows) = search(&w, false);
    let b = w.server.hears(26, 1).await;
    let mut i = In(&b);
    let token = i.num().unwrap();
    assert_eq!(i.name().unwrap(), "some words");
    w.server.call(&one, "P", 6, false);
    let mut c = one.answers(6).await;
    let old: &[u8] = b"Caf\xe9\\x.mp3";
    let all = [(SONG.as_bytes(), 5), (old, 6)];
    c.write(&found("one", token, &all)).await;
    let a = soon("a row", rows.recv()).await.unwrap();
    assert_eq!(
        (&a.file.source[..], &a.file.name[..]),
        ("one", "01 Song.flac")
    );
    let b = soon("a row", rows.recv()).await.unwrap();
    assert_eq!(
        (&b.file.folder[..], b.file.raw.as_deref()),
        ("Café", Some(old))
    );
    // the link is given back soon
    c.is_closed().await;

    // in the name of another, and of another search
    for (n, who, of) in [(7, "two", token), (9, "one", token.wrapping_add(9))] {
        w.server.call(&one, "P", n, false);
        let mut c = one.answers(n).await;
        c.write(&found(who, of, &all)).await;
        c.is_closed().await;
    }
    assert!(rows.try_recv().is_err());

    run.abort();
    let _ = run.await;
    w.server.call(&one, "P", 8, false);
    w.server.hears(1001, 2).await;
    assert!(one.nobody_called(), "it is over");
    assert_eq!(w.now()["state"], "ready");
}

#[tokio::test]
async fn what_strangers_send_ends_their_link_and_nothing_else() {
    let w = World::on().await;
    let mut one = w.person("one").await;
    let (run, mut rows) = search(&w, false);
    let token = In(&w.server.hears(26, 1).await).num().unwrap();
    let bomb = packed(9, |o| {
        o.text(vec![0; 40 << 20]);
    });
    assert!(bomb.len() < 1 << 20);
    let mut cut = found("one", token, &[(SONG.as_bytes(), 5)]);
    let half = cut.len() / 2;
    cut.truncate(half);
    cut[..4].copy_from_slice(&(half as u32 - 4).to_le_bytes());
    let bad = [
        bomb,
        cut,
        vec![255; 8],
        vec![0; 4],
        message(9, |o| {
            o.text("no zlib");
        }),
        // longer than any answer
        (2u32 << 20)
            .to_le_bytes()
            .into_iter()
            .chain([9, 0, 0, 0])
            .collect(),
        // nobody asked for a list
        message(40, |o| {
            o.num(2).num(1).text("a");
        }),
        message(43, |o| {
            o.num(1 << 30);
        }),
    ];
    for (n, b) in (10..).zip(&bad) {
        w.server.call(&one, "P", n, false);
        let mut c = one.answers(n).await;
        c.try_write(b).await;
        c.is_closed().await;
    }
    // bytes of nobody, with a right length and number
    use rand::{rngs::StdRng, Rng, SeedableRng};
    let mut r = StdRng::seed_from_u64(7);
    for n in 100..115 {
        w.server.call(&one, "P", n, false);
        let mut c = one.answers(n).await;
        for _ in 0..20 {
            let code = [4, 5, 9, 36, 37, 40, 41, 43, 44, 46, 50, 51][r.random_range(0..12)];
            let b: Vec<u8> = (0..r.random_range(0..40)).map(|_| r.random()).collect();
            let b = message(code, |o| {
                for x in &b {
                    o.byte(*x);
                }
            });
            c.try_write(&b).await;
        }
    }
    // it all goes on
    w.server.call(&one, "P", 200, false);
    let mut c = one.answers(200).await;
    c.write(&found("one", token, &[(SONG.as_bytes(), 5)])).await;
    assert!(soon("a row", rows.recv()).await.is_some());
    assert_eq!(w.server.logins.lock().unwrap().len(), 1);
    run.abort();
}

/// Each has to be unpacked before it says what it answers, so they are counted.
#[tokio::test]
async fn answers_to_searches_are_counted_on_each_link() {
    let w = World::on().await;
    let mut one = w.person("one").await;
    let (run, mut rows) = search(&w, false);
    let token = In(&w.server.hears(26, 1).await).num().unwrap();
    let song = [(SONG.as_bytes(), 5)];
    // the same twice
    w.server.call(&one, "P", 1, false);
    let mut c = one.answers(1).await;
    c.write(&found("one", token, &song)).await;
    c.write(&found("one", token, &song)).await;
    c.is_closed().await;
    assert!(soon("a row", rows.recv()).await.is_some());
    assert!(rows.try_recv().is_err());
    // answers that come too late are borne while the owner waits for something there
    w.server.call(&one, "P", 2, false);
    let mut c = one.answers(2).await;
    let p = met(&w, "one").await;
    let _busy = p.busy();
    for n in 1..16 {
        let late = token.wrapping_add(100 + n);
        c.write(&found("one", late, &song)).await;
    }
    c.write(&found("one", token, &song)).await;
    assert!(soon("a row", rows.recv()).await.is_some());
    c.write(&found("one", token.wrapping_add(200), &song)).await;
    c.is_closed().await;
    run.abort();
}

/// The link to somebody, once it is there.
async fn met(w: &World, who: &str) -> Arc<people::Person> {
    let s = w.driver.session().unwrap();
    let there = || {
        let p = s.st().people.get(who).cloned();
        p.filter(|p| !p.is_over())
    };
    until("a link", || there().is_some()).await;
    there().unwrap()
}

#[tokio::test]
async fn strangers_who_fill_every_place_hold_up_no_file_of_the_owners() {
    let w = World::on().await;
    let mut one = w.person("one").await;
    let s = w.driver.session().unwrap();
    while s.quick(std::future::pending()) {}
    let (run, _) = fetch(&w, song(500), 0);
    let mut c = one.called("P").await;
    c.wants(43).await;
    c.write(&turn(1, SONG, 500)).await;
    assert!(yes(&c.wants(41).await).1);
    w.server.call(&one, "F", 2, false);
    let mut f = one.answers(2).await;
    f.s.write_u32_le(1).await.unwrap();
    f.s.read_u64_le().await.unwrap();
    f.write(&[1; 500]).await;
    assert_eq!(run.await.unwrap().unwrap().1.len(), 500);
    // somebody in whose line the owner waits calls too
    let (run, _) = fetch(&w, song(500), 0);
    c.wants(43).await;
    drop(c);
    until("gone", || !s.st().people.contains_key("one")).await;
    w.server.call(&one, "P", 3, false);
    one.answers(3).await;
    run.abort();
}

#[tokio::test]
async fn who_calls_too_often_or_does_not_read_is_left() {
    let w = World::on().await;
    let mut one = w.person("one").await;
    let (run, _rows) = search(&w, false);
    w.server.hears(26, 1).await;
    // two links to one person are all there are, two calls wait for them, and there is no more
    let mut links = Vec::new();
    for n in [1, 2] {
        w.server.call(&one, "P", n, false);
        links.push(one.answers(n).await);
        met(&w, "one").await;
        some().await;
    }
    for n in [3, 4, 5] {
        w.server.call(&one, "P", n, false);
    }
    assert_eq!(In(&w.server.hears(1001, 1).await).num(), Some(5));
    // many wishes at once are answered one after the other
    let mut c = links.pop().unwrap();
    let all: Vec<u8> = (0..60).flat_map(|_| asks(43, SONG)).collect();
    c.write(&all).await;
    for _ in 0..60 {
        c.wants(50).await;
    }
    let p = met(&w, "one").await;
    some().await;
    let unsent: Vec<_> = (0..8).map(|_| p.room().unwrap()).collect();
    assert!(unsent.len() == 8 && !p.is_over());
    assert!(p.room().is_none());
    c.is_closed().await;
    run.abort();
}

/// Through the layer, as the page asks: what is no name there never gets to it.
#[tokio::test]
async fn names_that_could_lead_somewhere_are_no_rows() {
    let w = World::on().await;
    let mut one = w.person("one").await;
    let sid = w
        .net
        .search(0, Asker::default(), "some words".into(), false);
    let sid = sid.unwrap();
    let token = In(&w.server.hears(26, 1).await).num().unwrap();
    w.server.call(&one, "P", 6, false);
    let mut c = one.answers(6).await;
    let all: Vec<(&[u8], u64)> = vec![
        (b"Music\\..\\a.flac", 5),
        (b"..\\a.flac", 5),
        (b"Music\\..", 5),
        (b"C:/Music\\x/../a.flac", 5),
        (b"Music\\a\x00.flac", 5),
        (b"Music\\good.flac", 5),
        (b"Music\\", 5),
    ];
    c.write(&found("one", token, &all)).await;
    let wait = Duration::from_secs(5);
    let r = w.net.results(&sid, 0, 50, wait).await.unwrap();
    let rows = r["items"].as_array().unwrap();
    assert_eq!(rows.len(), 1, "{rows:?}");
    assert_eq!(rows[0]["name"], "good.flac");
}

#[tokio::test]
async fn a_search_that_nobody_pressed_for_waits_for_its_time() {
    let w = World::on().await;
    assert!(!w.driver.may_look(), "the server did not say how often");
    w.server.send(message(104, |o| {
        o.num(1200);
    }));
    until("it may", || w.driver.may_look()).await;
    let (run, _rows) = search(&w, true);
    let b = w.server.hears(103, 1).await;
    assert_eq!(In(&b[4..]).name().unwrap(), "some words");
    assert!(!w.driver.may_look());
    let (again, _rows) = search(&w, true);
    assert_eq!(again.await.unwrap(), Err(NetErr::Limit));
    assert_eq!(w.server.told(103).len(), 1);
    // the owner's own goes out whenever he presses
    let (typed, _rows) = search(&w, false);
    w.server.hears(26, 1).await;
    // and a new sign-in is no way around it
    w.net.turn(0, false);
    w.net.turn(0, true);
    w.state("ready").await;
    assert!(!w.driver.may_look());
    run.abort();
    typed.abort();
}

#[tokio::test]
async fn a_file_from_its_start_and_from_where_it_broke() {
    let w = World::on().await;
    let mut one = w.person("one").await;
    let whole = flac(300_000, 1);
    for (token, offset) in [(70, 0), (71, 100_000)] {
        let (run, turns) = fetch(&w, song(300_000), offset);
        let mut c = one.called("P").await;
        assert_eq!(path(&c.wants(43).await), SONG.as_bytes());
        c.write(&message(44, |o| {
            o.text(SONG).num(3);
        }))
        .await;
        until("a place", || {
            turns.lock().unwrap().contains(&"Some(3)".into())
        })
        .await;
        c.write(&turn(token, SONG, 300_000)).await;
        assert_eq!(yes(&c.wants(41).await), (token, true, String::new()));
        w.server.call(&one, "F", 90 + token, false);
        let mut f = one.answers(90 + token).await;
        f.s.write_u32_le(token).await.unwrap();
        assert_eq!(f.s.read_u64_le().await.unwrap(), offset);
        f.write(&whole[offset as usize..]).await;
        // more than there is, is not read
        f.try_write(b"more").await;
        let (size, b) = run.await.unwrap().unwrap();
        assert!(size == 300_000 && b == whole[offset as usize..]);
        assert_eq!(*turns.lock().unwrap(), ["asked", "Some(3)", "started"]);
        c.is_closed().await;
    }
}

#[tokio::test]
async fn who_does_not_give_it_says_why() {
    let w = World::on().await;
    let mut one = w.person("one").await;
    for (why, is) in [
        ("File not shared.", NetErr::Gone),
        ("Too many files", NetErr::Full),
        ("Banned", NetErr::Refused),
    ] {
        let (run, _) = fetch(&w, song(5), 0);
        let mut c = match one.nobody_called() {
            true => one.called("P").await,
            false => unreachable!(),
        };
        c.wants(43).await;
        // of another file it says nothing
        c.write(&message(50, |o| {
            o.text("Music\\other.flac").text("Banned");
        }))
        .await;
        c.write(&message(50, |o| {
            o.text(SONG).text(why);
        }))
        .await;
        assert_eq!(run.await.unwrap().err(), Some(is), "{why}");
        c.is_closed().await;
    }
    // it broke there
    let (run, _) = fetch(&w, song(5), 0);
    let mut c = one.called("P").await;
    c.wants(43).await;
    c.write(&asks(46, SONG)).await;
    assert_eq!(run.await.unwrap().err(), Some(NetErr::Protocol));
}

#[tokio::test]
async fn another_size_is_another_file_and_an_unasked_one_is_not_taken() {
    let w = World::on().await;
    let mut one = w.person("one").await;
    let (run, _) = fetch(&w, song(300), 0);
    let mut c = one.called("P").await;
    c.wants(43).await;
    c.write(&turn(1, "Music\\other.flac", 300)).await;
    assert_eq!(yes(&c.wants(41).await), (1, false, "Cancelled".into()));
    c.write(&turn(2, SONG, 299)).await;
    assert_eq!(yes(&c.wants(41).await), (2, false, "Cancelled".into()));
    assert_eq!(run.await.unwrap().err(), Some(NetErr::Changed));
    // nobody waits for it now, and no link for a file is opened
    c.write(&turn(3, SONG, 300)).await;
    assert_eq!(yes(&c.wants(41).await), (3, false, "Cancelled".into()));
    w.server.call(&one, "F", 9, false);
    w.server.hears(1001, 1).await;
    assert!(one.nobody_called());
}

/// Their word that it is our turn counts once, however often they say it.
#[tokio::test]
async fn a_turn_that_is_said_again_and_again_ends_all_the_same() {
    let w = World::on().await;
    let mut one = w.person("one").await;
    let (run, _) = fetch(&w, song(500), 0);
    let mut c = one.called("P").await;
    c.wants(43).await;
    let s = w.driver.session().unwrap();
    let ends = async {
        for n in 1.. {
            c.try_write(&turn(n, SONG, 500)).await;
            if run.is_finished() {
                return;
            }
            assert!(s.st().comes.len() <= 1);
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
    };
    soon("an end", ends).await;
    assert_eq!(run.await.unwrap().err(), Some(NetErr::Timeout));
    assert!(s.st().comes.is_empty());
}

/// The wish stands in a long line; the link for questions is given back meanwhile, and they call when it is time.
#[tokio::test]
async fn a_long_line_needs_no_link() {
    let w = World::on().await;
    let mut one = w.person("one").await;
    let (run, turns) = fetch(&w, song(2_000), 0);
    let mut c = one.called("P").await;
    c.wants(43).await;
    let place = soon("a question for the place", c.wants(51)).await;
    assert_eq!(path(&place), SONG.as_bytes());
    assert_eq!(*turns.lock().unwrap(), ["asked", "None"]);
    c.is_closed().await;
    w.server.call(&one, "P", 11, false);
    let mut c = one.answers(11).await;
    // an old program that cannot say the size
    c.write(&turn(12, SONG, 0)).await;
    assert!(yes(&c.wants(41).await).1);
    w.server.call(&one, "F", 13, false);
    let mut f = one.answers(13).await;
    f.s.write_u32_le(12).await.unwrap();
    f.s.read_u64_le().await.unwrap();
    f.write(&[1; 500]).await;
    drop(f);
    let (size, b) = run.await.unwrap().unwrap();
    assert_eq!((size, b.len()), (2_000, 500), "it broke off");
}

#[tokio::test]
async fn who_is_not_there_or_cannot_be_called() {
    let w = World::on().await;
    let go = async |at: Option<&str>| {
        // each of them somebody else: an address is remembered
        static N: AtomicU32 = AtomicU32::new(0);
        let who = format!("p{}", N.fetch_add(1, std::sync::atomic::Ordering::Relaxed));
        if let Some(at) = at {
            let at = at.parse().unwrap();
            w.server.at.lock().unwrap().insert(who.clone(), at);
        }
        let f = Remote {
            source: who,
            ..song(5)
        };
        soon("an answer", fetch(&w, f, 0).0).await.unwrap().err()
    };
    assert_eq!(go(None).await, Some(NetErr::Offline));
    assert_eq!(go(Some("8.8.4.4:0")).await, Some(NetErr::Unreachable));
    // there, but nobody answers
    assert!(go(Some("8.8.4.4:2234")).await.is_some());
    // where no stranger may send this computer
    for bad in [
        "127.0.0.1:2234",
        "10.0.0.9:2234",
        "192.168.1.1:2234",
        "8.8.4.4:80",
    ] {
        assert!(go(Some(bad)).await.is_some(), "{bad}");
    }
    // nobody can have this name, so nobody is asked for
    let n = w.server.told(3).len();
    let f = Remote {
        source: "ö".into(),
        ..song(5)
    };
    assert_eq!(fetch(&w, f, 0).0.await.unwrap().err(), Some(NetErr::Gone));
    assert_eq!(w.server.told(3).len(), n);
}

/// The driver hands every such address to the gate as a stranger's, and the gate refuses it before anything is dialled.
#[tokio::test]
async fn a_strangers_address_is_never_this_computer() {
    let w = World::on().await;
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let at = l.local_addr().unwrap();
    w.server.at.lock().unwrap().insert("one".into(), at);
    let run = fetch(&w, song(5), 0).0;
    assert!(soon("an answer", run).await.unwrap().is_err());
    let come = tokio::time::timeout(Duration::from_millis(200), l.accept());
    assert!(come.await.is_err());
}

#[tokio::test]
async fn a_name_in_old_letters_is_asked_for_as_it_was_written() {
    let w = World::on().await;
    let mut one = w.person("one").await;
    let raw: &[u8] = b"Caf\xe9\\s\xf6ng.mp3";
    let (run, mut rows) = search(&w, false);
    let token = In(&w.server.hears(26, 1).await).num().unwrap();
    w.server.call(&one, "P", 6, false);
    let mut c = one.answers(6).await;
    c.write(&found("one", token, &[(raw, 5)])).await;
    let f = soon("a row", rows.recv()).await.unwrap().file;
    run.abort();
    let (get, _) = fetch(&w, f.clone(), 0);
    assert_eq!(path(&c.wants(43).await), raw);
    get.abort();
    // its folder too
    let (all, _rows) = browse(
        &w,
        Place::Folder {
            source: "one".into(),
            folder: f.folder,
        },
    );
    let b = c.wants(36).await;
    assert_eq!(In(&b[4..]).text().unwrap(), b"Caf\xe9");
    all.abort();
}

type Entries = mpsc::UnboundedReceiver<Entry>;

fn browse(w: &World, at: Place) -> (JoinHandle<Result<(), NetErr>>, Entries) {
    let (to, rows) = mpsc::unbounded_channel();
    let d = w.driver.clone();
    let run = tokio::spawn(async move {
        let rows = Rows(Box::new(move |f| match to.send(f) {
            Ok(()) => Push::Taken,
            Err(_) => Push::Closed,
        }));
        d.browse(&at, rows).await
    });
    (run, rows)
}

fn entry(e: Entry) -> (String, u64) {
    match e {
        Entry::File(f) => (format!("{}|{}", f.file.folder, f.file.name), f.file.size),
        Entry::Folder { folder, files, .. } => (folder, files.unwrap().into()),
    }
}

#[tokio::test]
async fn somebodys_list_and_one_folder_of_it() {
    let w = World::on().await;
    let mut one = w.person("one").await;
    let (run, mut rows) = browse(&w, Place::Source("one".into()));
    let mut c = one.called("P").await;
    c.wants(4).await;
    let (second, _) = browse(&w, Place::Source("one".into()));
    assert_eq!(second.await.unwrap(), Err(NetErr::Limit), "one at a time");
    c.write(&packed(5, |o| {
        o.num(3).text("Music").num(0);
        o.text("Music\\A")
            .num(2)
            .file("1.flac", 5)
            .file("2.flac", 6);
        o.text(b"Caf\xe9").num(1).file("3.mp3", 7);
        o.num(0).num(1).text("Private").num(1).file("4.mp3", 7);
    }))
    .await;
    assert_eq!(run.await.unwrap(), Ok(()));
    let mut all = Vec::new();
    while let Some(e) = rows.recv().await {
        all.push(entry(e));
    }
    assert_eq!(all, [("Music\\A".into(), 2), ("Café".into(), 1)]);

    let at = || Place::Folder {
        source: "one".into(),
        folder: "Music\\A".into(),
    };
    let (run, mut rows) = browse(&w, at());
    let b = c.wants(36).await;
    let token = In(&b).num().unwrap();
    let answer = |token: u32| {
        packed(37, |o| {
            o.num(token).text("Music\\A").num(3);
            o.text("Music\\A").num(1).file("1.flac", 5);
            o.text("Music\\A\\Extra").num(1).file("9.flac", 9);
            o.text("Elsewhere").num(1).file("8.flac", 9);
        })
    };
    c.write(&answer(token)).await;
    assert_eq!(run.await.unwrap(), Ok(()));
    let mut all = Vec::new();
    while let Some(e) = rows.recv().await {
        all.push(entry(e));
    }
    let want = [("Music\\A|1.flac".into(), 5), ("Music\\A\\Extra".into(), 1)];
    assert_eq!(all, want);

    // the answer to another question, a list nobody asked for, one that is too long unpacked
    let (run, _rows) = browse(&w, at());
    c.wants(36).await;
    c.write(&answer(token)).await;
    assert_eq!(run.await.unwrap(), Err(NetErr::Protocol));
    c.write(&packed(5, |o| {
        o.num(0);
    }))
    .await;
    let (run, _rows) = browse(&w, at());
    c.wants(36).await;
    c.write(&packed(37, |o| {
        o.text(vec![0; 17 << 20]);
    }))
    .await;
    assert_eq!(run.await.unwrap(), Err(NetErr::Protocol));
    // and one that goes in the middle of it
    let (run, _rows) = browse(&w, at());
    c.wants(36).await;
    drop(c);
    assert_eq!(run.await.unwrap(), Err(NetErr::Protocol));
}

#[tokio::test]
async fn a_name_without_an_end_is_passed_over() {
    let w = World::on().await;
    let mut one = w.person("one").await;
    let long = vec![0xe9; 1025];
    let (run, mut rows) = browse(&w, Place::Source("one".into()));
    let mut c = one.called("P").await;
    c.wants(4).await;
    c.write(&packed(5, |o| {
        o.num(2).text(&long).num(1).file("1.flac", 5);
        o.text(b"Caf\xe9").num(1).file("2.flac", 6);
    }))
    .await;
    assert_eq!(run.await.unwrap(), Ok(()));
    assert_eq!(entry(rows.recv().await.unwrap()), ("Café".into(), 1));
    assert!(rows.recv().await.is_none());
    let s = w.driver.session().unwrap();
    assert_eq!(s.st().old.len(), 1);
    let folder = Place::Folder {
        source: "one".into(),
        folder: "A".into(),
    };
    let (run, mut rows) = browse(&w, folder);
    let token = In(&c.wants(36).await).num().unwrap();
    c.write(&packed(37, |o| {
        o.num(token).text("A").num(1).text("A").num(2);
        o.file(&"n".repeat(1025), 5).file("2.flac", 6);
    }))
    .await;
    assert_eq!(run.await.unwrap(), Ok(()));
    assert_eq!(entry(rows.recv().await.unwrap()), ("A|2.flac".into(), 6));
    assert!(rows.recv().await.is_none());
}

fn asks_for(who: &str, token: u32, words: &str) -> Vec<u8> {
    message(26, |o| {
        o.text(who).num(token).text(words);
    })
}

/// The names in an answer to a search.
fn names(b: &[u8]) -> Vec<String> {
    let b = unpack(b, 1 << 20).unwrap();
    let (who, _, rows) = super::wire::answer(&b, ME, 100).unwrap();
    assert_eq!(who, ME);
    let name = |f: &Found| format!("{}\\{}", f.file.folder, f.file.name);
    rows.iter().map(name).collect()
}

#[tokio::test]
async fn others_find_what_is_shared_and_nothing_with_a_word_that_is_not_wanted() {
    let w = World::on().await;
    let mut one = w.person("one").await;
    w.server.send(asks_for("one", 1, "example first"));
    some().await;
    assert!(one.nobody_called(), "nothing is shared");
    w.shares(&[5_000, 6_000, 7_000]).await;
    // of our own, of nobody, and nothing here
    w.server.send(asks_for(ME, 1, "example first"));
    w.server.send(asks_for("ö", 1, "example first"));
    w.server.send(asks_for("one", 1, "something else"));
    some().await;
    assert!(one.nobody_called());
    w.server.send(asks_for("one", 2, "*xample first"));
    let mut c = one.called("P").await;
    assert_eq!(names(&c.wants(9).await), [FIRST]);
    // on the link that is there
    w.server.send(asks_for("one", 3, "example -first"));
    assert_eq!(names(&c.wants(9).await).len(), 2);
    w.server.send(message(160, |o| {
        o.num(2).text("SECOND").text("");
    }));
    w.later(1_000);
    w.server.send(asks_for("one", 4, "example -first"));
    let all = names(&c.wants(9).await);
    assert!(all.len() == 1 && !all.contains(&SECOND.to_string()));
    w.server.send(asks_for("one", 5, "example second"));
    w.net.set_share(0, false).await.unwrap();
    w.later(1_000);
    w.server.send(asks_for("one", 6, "example first"));
    c.is_closed().await;
    assert!(one.nobody_called());
}

#[tokio::test]
async fn others_see_the_list_and_a_folder_of_it() {
    let w = World::on().await;
    w.shares(&[5_000, 6_000]).await;
    let mut one = w.person("one").await;
    w.server.call(&one, "P", 5, false);
    let mut c = one.answers(5).await;
    c.write(&message(4, |_| {})).await;
    let b = unpack(&c.wants(5).await, 1 << 20).unwrap();
    let mut all = Vec::new();
    super::wire::folders(&mut In(&b), 9, |at, _, files| {
        for f in files {
            all.push((text(at).0, text(f.path).0, f.size));
        }
        true
    })
    .unwrap();
    let dir = "Music\\Example Artist\\Example Album (2001)";
    let want = [
        (dir.into(), "01 First.flac".into(), 5_000),
        (dir.into(), "02 Second.flac".into(), 6_000),
    ];
    assert_eq!(all, want);
    for (folder, n) in [(dir, 1), ("Music\\..", 0), ("C:\\Windows", 0)] {
        c.write(&message(36, |o| {
            o.num(8).text(folder);
        }))
        .await;
        let b = unpack(&c.wants(37).await, 1 << 20).unwrap();
        let mut i = In(&b);
        assert_eq!((i.num(), i.name()), (Some(8), Some(folder.into())));
        assert_eq!(i.num(), Some(n), "{folder}");
    }
}

/// Takes a file whose turn it is, from `offset` on.
async fn takes(p: &mut standin_tests::Person, c: &mut Conn, offset: u64) -> Vec<u8> {
    let b = c.wants(40).await;
    let mut i = In(&b);
    assert_eq!(i.num(), Some(1));
    let (token, size) = (i.num().unwrap(), {
        i.text().unwrap();
        i.long().unwrap()
    });
    c.write(&message(41, |o| {
        o.num(token).flag(true);
    }))
    .await;
    let mut f = p.called("F").await;
    assert_eq!(f.s.read_u32_le().await.unwrap(), token);
    f.s.write_u64_le(offset).await.unwrap();
    let mut b = vec![0; (size - offset) as usize];
    soon("the file", f.s.read_exact(&mut b)).await.unwrap();
    b
}

#[tokio::test]
async fn others_fetch_a_file_from_any_place_and_nothing_else() {
    let w = World::on().await;
    let mut one = w.person("one").await;
    // while nothing is shared nobody is called back, and no name is known
    w.shares(&[2 << 20, 6_000]).await;
    w.server.call(&one, "P", 5, false);
    let mut c = one.answers(5).await;
    for bad in [
        "Music\\other.flac",
        "local 0.flac",
        "..\\..\\cache\\song-0",
        "",
    ] {
        c.write(&asks(43, bad)).await;
        let want = (bad.into(), "File not shared.".into());
        assert_eq!(no(&c.wants(50).await), want);
        // the way of old programs
        c.write(&message(40, |o| {
            o.num(0).num(3).text(bad);
        }))
        .await;
        let want = (3, false, "File not shared.".into());
        assert_eq!(yes(&c.wants(41).await), want);
    }
    c.write(&asks(43, FIRST)).await;
    let whole = flac(2 << 20, 0);
    assert!(takes(&mut one, &mut c, 0).await == whole);
    assert_ne!(w.server.hears(121, 1).await, [0; 4]);
    c.write(&message(40, |o| {
        o.num(0).num(4).text(FIRST);
    }))
    .await;
    assert_eq!(yes(&c.wants(41).await), (4, false, "Queued".into()));
    assert!(takes(&mut one, &mut c, 2_000_000).await == whole[2_000_000..]);

    // from behind its end: it is said that it failed
    c.write(&asks(43, SECOND)).await;
    let b = c.wants(40).await;
    let token = In(&b[4..]).num().unwrap();
    c.write(&message(41, |o| {
        o.num(token).flag(true);
    }))
    .await;
    let mut f = one.called("F").await;
    f.s.read_u32_le().await.unwrap();
    f.s.write_u64_le(6_001).await.unwrap();
    assert_eq!(path(&c.wants(46).await), SECOND.as_bytes());
    // or they want it no more
    c.write(&asks(43, SECOND)).await;
    let b = c.wants(40).await;
    let token = In(&b[4..]).num().unwrap();
    c.write(&message(41, |o| {
        o.num(token).flag(false).text("Cancelled");
    }))
    .await;
    until("the place is free", || {
        w.net.uploads(0)["now"] == json!([]) && w.net.uploads(0)["waiting"] == 0
    })
    .await;
    assert!(one.nobody_called());
}

#[tokio::test]
async fn who_has_privileges_goes_first() {
    let w = World::on().await;
    w.shares(&[5_000, 6_000]).await;
    w.server.send(message(69, |o| {
        o.num(1).text("first");
    }));
    let mut busy = Vec::new();
    // two are served at once: they are asked whether they are ready, and say nothing
    for name in ["a", "b"] {
        let mut p = w.person(name).await;
        w.server.call(&p, "P", 5, false);
        let mut c = p.answers(5).await;
        c.write(&asks(43, FIRST)).await;
        c.wants(40).await;
        busy.push((p, c));
    }
    let place = async |c: &mut Conn| {
        c.write(&asks(51, FIRST)).await;
        let b = c.wants(44).await;
        In(&b[4 + FIRST.len()..]).num().unwrap()
    };
    let mut wait = async |name: &str, first: bool| {
        let mut p = w.person(name).await;
        w.server.call(&p, "P", 5, first);
        let mut c = p.answers(5).await;
        c.write(&asks(43, FIRST)).await;
        let n = place(&mut c).await;
        busy.push((p, c));
        n
    };
    assert_eq!(wait("c", false).await, 1);
    // by the list, by the word in a call, and by neither
    assert_eq!(wait("first", true).await, 1);
    assert_eq!(wait("d", true).await, 2);
    assert_eq!(wait("e", false).await, 4);
    // the same wish again keeps its place
    let c = &mut busy[2].1;
    c.write(&asks(43, FIRST)).await;
    assert_eq!(place(c).await, 3);
}

/// Who has a place in the tree, by the server's word.
fn offer(all: &[&standin_tests::Person]) -> Vec<u8> {
    message(102, |o| {
        o.num(all.len() as u32);
        for p in all {
            let std::net::IpAddr::V4(ip) = p.at.ip() else {
                unreachable!()
            };
            o.text(&p.name).num(ip.into()).num(p.at.port().into());
        }
    })
}

fn level(n: u32) -> Vec<u8> {
    branch(4, |o| {
        o.num(n);
    })
}

fn root(name: &str) -> Vec<u8> {
    branch(5, |o| {
        o.text(name);
    })
}

fn searches(token: u32, words: &str) -> Vec<u8> {
    branch(3, |o| {
        o.num(49).text("one").num(token).text(words);
    })
}

/// What a parent says of its place goes on to the server: as a name, and not each time.
#[tokio::test]
async fn a_parent_cannot_make_us_flood_the_server() {
    let w = World::on().await;
    let mut up = w.person("up").await;
    w.shares(&[5_000]).await;
    w.server.hears(71, 1).await;
    w.server.send(offer(&[&up]));
    let mut d = up.called("D").await;
    d.write(&level(1)).await;
    d.write(&root("root")).await;
    d.write(&searches(1, "nothing here")).await;
    let last = |n: u8| w.server.told(126).last().unwrap()[..] == [n, 0, 0, 0];
    until("told where", || last(2)).await;
    let n = w.server.told(126).len();
    let from = std::time::Instant::now();
    for i in 0..200 {
        d.write(&level(1 + i % 2)).await;
    }
    d.write(&level(7)).await;
    some().await;
    let most = n + 1 + from.elapsed().as_millis() as usize / 500;
    let told = w.server.told(126).len();
    assert!(told <= most, "{told} {most}");
    // the last counts
    some().await;
    d.write(&searches(2, "nothing here")).await;
    until("told where", || last(8)).await;
    d.write(&root(&"r".repeat(4_000))).await;
    d.is_closed().await;
    assert_eq!(w.server.hears(71, 3).await, [1]);
    assert!(w.server.told(127).iter().all(|b| b.len() < 40));
}

#[tokio::test]
async fn the_tree_brings_searches_while_something_is_shared() {
    let w = World::on().await;
    let (mut one, mut up) = (w.person("one").await, w.person("up").await);
    let gone = w.person("gone").await;
    w.server.send(offer(&[&up]));
    some().await;
    assert!(up.nobody_called(), "nothing is shared");
    w.shares(&[5_000, 6_000]).await;
    assert_eq!(w.server.hears(71, 1).await, [1]);
    w.driver.near.lock().unwrap().remove(&gone.at);
    w.server.send(offer(&[&gone, &up]));
    let mut d = up.called("D").await;
    d.write(&level(2)).await;
    d.write(&root("root")).await;
    some().await;
    assert_eq!(w.server.told(71).len(), 1, "not before a search came");
    d.write(&searches(1, "example first")).await;
    assert_eq!(w.server.hears(71, 2).await, [0]);
    until("told where", || {
        w.server.told(126).last().unwrap()[..] == [3, 0, 0, 0]
    })
    .await;
    assert_eq!(
        In(w.server.told(127).last().unwrap()).name().unwrap(),
        "root"
    );
    d.write(&searches(2, "example second")).await;
    let mut c = one.called("P").await;
    assert_eq!(names(&c.wants(9).await), [SECOND]);
    // what makes no sense ends it, and another is looked for
    d.write(&level(u32::MAX)).await;
    assert_eq!(w.server.hears(71, 3).await, [1]);
    w.server.send(offer(&[&up]));
    let mut d = up.called("D").await;
    d.write(&level(0)).await;
    d.write(&searches(3, "nothing here")).await;
    assert_eq!(w.server.hears(71, 4).await, [0]);
    until("told where", || {
        w.server.told(126).last().unwrap()[..] == [1, 0, 0, 0]
    })
    .await;
    assert_eq!(In(w.server.told(127).last().unwrap()).name().unwrap(), "up");
    // the server has all built anew
    w.server.send(message(130, |_| {}));
    assert_eq!(w.server.hears(71, 5).await, [1]);
    // without a place in it the server hands searches down itself
    w.later(1_000);
    w.server.send(message(93, |o| {
        o.byte(3).num(49).text("one").num(7).text("example first");
    }));
    assert_eq!(names(&c.wants(9).await), [FIRST]);
}

#[tokio::test]
async fn a_closed_gate_ends_every_link() {
    let w = World::on().await;
    let mut one = w.person("one").await;
    let (run, _) = fetch(&w, song(5), 0);
    let mut c = one.called("P").await;
    c.wants(43).await;
    w.gate.stop(true);
    w.state("stopped").await;
    c.is_closed().await;
    assert!(run.await.unwrap().is_err());
    assert!(fetch(&w, song(5), 0).0.await.unwrap().is_err());
    some().await;
    assert!(one.nobody_called());
    assert_eq!(w.server.logins.lock().unwrap().len(), 1);
}

/// The server's name goes to the proxy as it is, an address of somebody in numbers, and nothing goes beside it.
#[tokio::test]
async fn all_of_it_goes_through_the_owners_proxy() {
    let mut proxy = None;
    let mut w = World::behind(async |leads_to| {
        let p = FakeProxy::start(Manners {
            leads_to: Some(leads_to),
            ..Manners::default()
        })
        .await;
        let gate = crate::testnet::gate_behind(p.addr);
        proxy = Some(p);
        gate
    })
    .await;
    let p = proxy.unwrap();
    w.net.turn(0, true);
    w.state("ready").await;
    let one = w.person("one").await;
    // the test's own short way there is not taken
    w.driver.near.lock().unwrap().insert(one.at, one.at);
    let (run, _) = fetch(&w, song(5), 0);
    let mut c = soon("a call", w.strays.recv()).await.unwrap();
    assert_eq!(c.what.as_deref(), Ok("P"));
    c.wants(43).await;
    run.abort();
    // and what is asked about him goes the same way, on that link
    let at = writer(&w, "one").await;
    let ask = about(&w, &at);
    c.wants(15).await;
    ask.abort();
    let heard = p.heard();
    let asked = |is: &dyn Fn(&Heard) -> bool| heard.iter().filter(|h| is(h)).count();
    assert_eq!(
        asked(&|h| matches!(h, Heard::ToName(1, n, PORT) if n == HOST)),
        1
    );
    assert_eq!(
        asked(&|h| matches!(h, Heard::ToAddr(1, a) if *a == one.at)),
        1
    );
}

#[test]
fn links() {
    let d = Soulseek::new();
    let is = |source: &str, folder: &str, name: Option<&str>| {
        Some(Linked::Where {
            source: source.into(),
            folder: folder.into(),
            name: name.map(str::to_string),
        })
    };
    for (link, want) in [
        ("one/Music/a.mp3", is("one", "Music", Some("a.mp3"))),
        ("one/Music/", is("one", "Music", None)),
        ("one/a/b%20c/d%25.mp3", is("one", "a\\b c", Some("d%.mp3"))),
        ("one/a b/c d.mp3", is("one", "a b", Some("c d.mp3"))),
        ("one\\a\\b.mp3", is("one", "a", Some("b.mp3"))),
        ("one/a/100% b.mp3", is("one", "a", Some("100% b.mp3"))),
        ("one/a/b%", is("one", "a", Some("b%"))),
        ("one/a/b+c?d#e.mp3", is("one", "a", Some("b+c?d#e.mp3"))),
        ("a%20b/a/caf%C3%A9.mp3", is("a b", "a", Some("café.mp3"))),
        ("one/a.mp3", is("one", "", Some("a.mp3"))),
        ("", None),
        ("one", None),
        ("one/", None),
        ("/a/b.mp3", None),
        ("one//b.mp3", None),
        ("one/a//b.mp3", None),
        ("one/a//", None),
        ("one/../b.mp3", None),
        ("one/a/..", None),
        ("one/a/%2e%2e/b.mp3", None),
        ("one/a/b%2Fc.mp3", None),
        ("one/a/b%5Cc.mp3", None),
        ("one/a/b%00.mp3", None),
        ("one/a/%E2%80%AEb.mp3", None),
        ("one/a/%FF.mp3", None),
    ] {
        assert_eq!(d.read_link(link), want, "{link}");
    }
    let long = "u".repeat(129);
    assert!(d.read_link(&format!("{}/a/b", &long[1..])).is_some());
    assert_eq!(d.read_link(&format!("{long}/a/b")), None);
    for what in [
        is("one", "a\\b c", Some("100% é+?.mp3")),
        is("o n", "a", None),
    ] {
        let what = what.unwrap();
        let link = d.write_link(&what).unwrap();
        assert!(link.is_ascii() && !link.contains(' '));
        assert_eq!(d.read_link(&link), Some(what));
    }
    let what = Linked::What {
        sum: vec![1],
        size: 1,
        name: String::from("a"),
    };
    assert_eq!(d.write_link(&what), None);
    assert_eq!(d.parts("a\\b/c\\\\d"), ["a", "b/c", "d"]);
}

// ---- what people write ----

fn letter(id: u32, at: u32, who: &str, words: &[u8]) -> Vec<u8> {
    message(22, |o| {
        o.num(id).num(at).text(who).text(words).flag(true);
    })
}

/// The numbers of the letters that were said to have come.
fn got(w: &World) -> Vec<u32> {
    let all = w.server.told(23);
    all.iter().map(|b| In(b).num().unwrap()).collect()
}

/// Handles of those who wrote.
fn writers(w: &World) -> Vec<String> {
    let all = w.net.wrote(0)["from"].as_array().unwrap().clone();
    all.iter()
        .map(|x| x["at"].as_str().unwrap().into())
        .collect()
}

fn texts(w: &World, at: &str) -> Vec<String> {
    let all = w.net.messages(0, at).unwrap();
    let all = all["messages"].as_array().unwrap().clone();
    let text = |m: &Value| m["text"].as_str().unwrap().to_string();
    all.iter().map(text).collect()
}

#[tokio::test]
async fn what_is_written_to_the_owner_is_kept_cut_and_said_to_have_come() {
    let w = World::on().await;
    assert_eq!(writers(&w), Vec::<String>::new());
    let before = w.now()["wrote"].clone();
    let s = &w.server;
    // a name that is none, our own, one that breaks off, words of nothing: said to have come, and not kept
    s.send(letter(1, 5, "", b"hi"));
    s.send(letter(2, 5, ME, b"hi"));
    s.send(message(22, |o| {
        o.num(3).num(5);
    }));
    s.send(letter(4, 5, "one", b" \x00\x1b "));
    until("four", || got(&w) == [1, 2, 3, 4]).await;
    assert!(writers(&w).is_empty() && w.now()["wrote"] == before);
    // old letters, and one far longer than any that is kept
    s.send(letter(
        5,
        7,
        "one",
        b"please share\r\nsomething too \x93now\x94",
    ));
    let long = vec![b'a'; 3 << 20];
    s.send(letter(6, 8, "one", &long));
    s.send(letter(
        7,
        9,
        "two",
        "\u{202e}<b>http://example.org/</b>".as_bytes(),
    ));
    until("seven", || got(&w).len() == 7).await;
    until("both", || writers(&w).len() == 2).await;
    assert_ne!(w.now()["wrote"], before);
    // each with the name, for one who is in no search result
    let mut named: Vec<String> = w.net.wrote(0)["from"]
        .as_array()
        .unwrap()
        .iter()
        .map(|x| x["name"].as_str().unwrap().into())
        .collect();
    named.sort();
    assert_eq!(named, ["one", "two"]);
    let all = writers(&w);
    let of_one = all.iter().find(|h| texts(&w, h).len() == 2).unwrap();
    let kept = w.net.messages(0, of_one).unwrap();
    let kept = &kept["messages"];
    assert_eq!(
        kept[0]["text"],
        "please share\nsomething too \u{201c}now\u{201d}"
    );
    assert_eq!(
        (&kept[0]["at"], &kept[0]["cut"]),
        (&json!(7), &json!(false))
    );
    let n = kept[1]["text"].as_str().unwrap().len();
    assert!(n == 1_000 && kept[1]["cut"] == true, "{n}");
    let of_two = all.iter().find(|h| *h != of_one).unwrap();
    assert_eq!(texts(&w, of_two), ["<b>http://example.org/</b>"]);
    // nothing of it ended the sign-in
    assert_eq!(s.logins.lock().unwrap().len(), 1);
    assert_eq!(w.now()["state"], "ready");
    // what every page is told has no word and no name of it
    let told = w.net.json().to_string();
    assert!(
        !told.contains("please share") && !told.contains("\"one\""),
        "{told}"
    );
    // one that is hidden: gone, and what comes from him still counts as come
    w.net.hide(0, of_one).unwrap();
    assert!(texts(&w, of_one).is_empty());
    assert_eq!(w.net.wrote(0)["hidden"], json!([of_one]));
    s.send(letter(8, 10, "one", b"once more"));
    until("eight", || got(&w).len() == 8).await;
    assert!(texts(&w, of_one).is_empty() && writers(&w) == [of_two.clone()]);
    assert!(w.net.messages(0, "np_nothing").is_err());
    assert!(w.net.hide(0, "np_nothing").is_err());
    // off: all of it goes
    w.net.turn(0, false);
    assert!(writers(&w).is_empty());
}

#[tokio::test]
async fn very_many_letters_are_all_said_to_have_come() {
    let w = World::on().await;
    for n in 0..1_200 {
        w.server
            .send(letter(n, 1, &format!("who{}", n % 400), b"hello"));
    }
    until("all", || got(&w).len() == 1_200).await;
    assert_eq!(got(&w), (0..1_200).collect::<Vec<_>>());
    until("a hundred people", || writers(&w).len() == 100).await;
}

/// An answer about somebody, with a picture behind it.
fn says(words: &[u8], picture: usize) -> Vec<u8> {
    message(16, |o| {
        o.text(words).flag(picture > 0);
        if picture > 0 {
            o.text(vec![7; picture]);
        }
        o.num(3).num(0).flag(true);
    })
}

/// The handle of somebody who wrote.
async fn writer(w: &World, who: &str) -> String {
    w.server.send(letter(900, 1, who, b"hello"));
    until("a letter", || !writers(w).is_empty()).await;
    writers(w).remove(0)
}

type Asked = JoinHandle<Result<Value, crate::net::layer::No>>;

fn about(w: &World, at: &str) -> Asked {
    let (net, at) = (w.net.clone(), at.to_string());
    tokio::spawn(async move { net.about(0, &at).await })
}

#[tokio::test]
async fn what_somebody_says_about_himself_is_asked_for_and_the_picture_left() {
    let w = World::on().await;
    let at = writer(&w, "one").await;
    let mut one = w.person("one").await;
    some().await;
    assert!(one.nobody_called(), "nothing before the press");
    let run = about(&w, &at);
    let mut c = one.called("P").await;
    c.wants(15).await;
    // one at a time
    let other = w.net.about(0, &at).await.unwrap_err();
    assert_eq!((other.0, other.1), (503, "busy"));
    c.write(&says(
        b"My records.\x00\n\n\n\nSee http://example.org/",
        3 << 20,
    ))
    .await;
    let v = soon("an answer", run).await.unwrap().unwrap();
    let want = "My records.\n\nSee http://example.org/";
    assert_eq!(v, json!({ "about": want, "cut": false }));
    // far longer than any that is shown, on the link that is there
    let run = about(&w, &at);
    c.wants(15).await;
    c.write(&says(&vec![b'a'; 200_000], 0)).await;
    let v = soon("an answer", run).await.unwrap().unwrap();
    assert_eq!(v["about"].as_str().unwrap().len(), 4_000);
    assert_eq!(v["cut"], true);
    // one that says it is longer than what came has what came
    let run = about(&w, &at);
    c.wants(15).await;
    c.write(&message(16, |o| {
        o.num(1_000).byte(b'h').byte(b'i');
    }))
    .await;
    let v = soon("an answer", run).await.unwrap().unwrap();
    assert_eq!(v["about"], "hi");
    // one that nobody asked for is passed over
    c.try_write(&says(b"again", 0)).await;
    c.write(&asks(43, SONG)).await;
    c.wants(50).await;
    // past the bound the link ends, and there is no answer
    let run = about(&w, &at);
    c.wants(15).await;
    c.try_write(&says(b"big", 9 << 20)).await;
    c.is_closed().await;
    let no = soon("a no", run).await.unwrap().unwrap_err();
    assert_eq!((no.0, no.1), (502, "unreachable"));
    assert_eq!(w.now()["state"], "ready");
}

#[tokio::test]
async fn nobody_is_asked_about_himself_without_a_way_or_a_handle() {
    let w = World::on().await;
    let at = writer(&w, "one").await;
    let no = w.net.about(0, "np_nothing").await.unwrap_err();
    assert_eq!((no.0, no.1), (404, "unknown"));
    // somebody who is not there
    let no = w.net.about(0, &at).await.unwrap_err();
    assert_eq!((no.0, no.1), (404, "gone"));
    let mut one = w.person("one").await;
    w.gate.stop(true);
    w.state("stopped").await;
    let no = w.net.about(0, &at).await.unwrap_err();
    assert_eq!((no.0, no.1), (409, "stopped"));
    some().await;
    assert!(one.nobody_called());
    // what had come is still there to read
    assert_eq!(texts(&w, &at), ["hello"]);
}

/// Everything above in short, in a process of its own whose whole log and output are then looked through.
#[test]
fn no_name_path_or_password_is_in_the_log() {
    const HERE: &str = "MOTE_TEST_DRIVER_LOG";
    if let Some(dir) = std::env::var_os(HERE) {
        let run = tokio::runtime::Runtime::new().unwrap();
        run.block_on(talks_with_a_log(std::path::Path::new(&dir)));
        return;
    }
    let dir = std::env::temp_dir().join(format!("mote-driver-log-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let name = "net::drivers::soulseek::tests::no_name_path_or_password_is_in_the_log";
    let out = std::process::Command::new(std::env::current_exe().unwrap())
        .args(["--exact", name, "--nocapture", "--test-threads=1"])
        .env(HERE, &dir)
        .output()
        .unwrap();
    let said = [out.stdout, out.stderr].concat();
    let log = std::fs::read(dir.join("bridge.log")).unwrap();
    let _ = std::fs::remove_dir_all(&dir);
    let all = String::from_utf8_lossy(&[said, log.clone()].concat()).to_lowercase();
    assert!(out.status.success(), "{all}");
    let log = String::from_utf8_lossy(&log);
    assert!(log.contains("example-canary"), "it was written: {log}");
    for never in [
        ME,
        PASS,
        "one-secret-person",
        "some album",
        "01 song",
        "first.flac",
        "example artist",
        "8.8.4.",
        "slsk:",
        "some words",
        "secret letter",
        "secret words",
    ] {
        assert!(!all.contains(never), "{never} in {all}");
    }
}

async fn talks_with_a_log(dir: &std::path::Path) {
    crate::log::start(dir);
    crate::log::line(crate::log::Level::Info, "example-canary");
    let w = World::on().await;
    w.shares(&[5_000, 6_000]).await;
    let mut p = w.person("one-secret-person").await;
    let (run, _rows) = search(&w, false);
    let f = Remote {
        source: p.name.clone(),
        ..song(5)
    };
    let get = fetch(&w, f, 0).0;
    let mut c = p.called("P").await;
    c.wants(43).await;
    c.write(&message(50, |o| {
        o.text(SONG).text("Banned");
    }))
    .await;
    assert!(get.await.unwrap().is_err());
    c.write(&asks(43, FIRST)).await;
    takes(&mut p, &mut c, 0).await;
    c.try_write(&[255; 8]).await;
    c.is_closed().await;
    w.server.send(letter(1, 1, &p.name, b"a secret letter"));
    until("a letter", || !writers(&w).is_empty()).await;
    let at = writers(&w).remove(0);
    let ask = about(&w, &at);
    let mut c = p.called("P").await;
    c.wants(15).await;
    c.write(&says(b"my secret words", 10)).await;
    assert!(ask.await.unwrap().is_ok());
    assert!(w
        .driver
        .read_link("one-secret-person/Some%20Album/")
        .is_some());
    run.abort();
    for hello in [Hello::No("INVALIDPASS"), Hello::Closes] {
        *w.server.hello.lock().unwrap() = hello;
        w.net.turn(0, false);
        w.net.turn(0, true);
        until("refused", || w.now()["why"] != Value::Null).await;
    }
    crate::log::flush(Duration::from_secs(5));
}
