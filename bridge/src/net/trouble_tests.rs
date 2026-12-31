// What comes in between: a network that is turned off, a file that is not looked at yet, two saves at once, an owner who takes away what
// is still on its way, and sources that send more than there is room for.

use super::handles::Asker;
use super::layer::*;
use super::tests::{beating, bridge, folder, some, until, Kit, DIR, MB, WHO};
use super::unordered_tests::kit;
use crate::cache::Mode;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::time::Duration;
use tokio::io::AsyncReadExt;

// long, as `until`: a disk under load takes seconds to sync one file
const SOON: Duration = Duration::from_secs(60);

async fn soon<T>(f: impl std::future::Future<Output = T>) -> T {
    let r = tokio::time::timeout(SOON, f).await;
    r.expect("it did not end by itself")
}

/// What `can_read` says, as text.
fn can(net: &Net, h: &str, i: usize, at: u64) -> String {
    format!("{:?}", net.can_read(h, i, at))
}

fn nobody(_: &str, _: usize) -> bool {
    false
}

fn pinned(net: &Net, h: &str) -> bool {
    let all = net.sizes(&nobody);
    all.iter().find(|x| x.0 == h).unwrap().3
}

fn record(dir: &Path, h: &str) -> Value {
    let b = std::fs::read(dir.join("cache").join(h).join("item.json")).unwrap();
    serde_json::from_slice(&b).expect("a record that cannot be read")
}

fn kept_files(dir: &Path) -> Vec<PathBuf> {
    let all = std::fs::read_dir(dir.join("keep")).unwrap().flatten();
    // a folder can go between the two looks
    let all = all.flat_map(|d| std::fs::read_dir(d.path()).into_iter().flatten().flatten());
    all.map(|f| f.path()).collect()
}

// ---- off ----

#[tokio::test]
async fn turned_off_every_open_list_ends_and_nobody_is_asked_any_more() {
    let k = Kit::on().await;
    let at = k.find("first").await["items"][0]["folder"].clone();
    let at = at.as_str().unwrap().to_string();
    k.fake.script(|s| s.never_answers = true);
    let mut all = Vec::new();
    for _ in 0..3 {
        let (net, at) = (k.net.clone(), at.clone());
        all.push(tokio::spawn(async move {
            net.browse(Asker::default(), Ok(&at), None).await
        }));
    }
    until("asked", || k.fake.count("list") > 0).await;
    some().await;
    k.net.turn(0, false);
    for l in all {
        assert_eq!(soon(l).await.unwrap().unwrap_err(), No(409, "off", None));
    }
    let n = k.fake.asked.lock().unwrap().len();
    some().await;
    assert_eq!(k.fake.asked.lock().unwrap().len(), n);
}

#[tokio::test]
async fn turned_off_while_its_folder_is_listed_nothing_becomes_an_item() {
    let k = Kit::on().await;
    let row = k.find("first").await["items"][0].clone();
    k.fake.script(|s| s.never_answers = true);
    // one that is asked for whole, and one whose list is only looked up beside it
    for (folder, count, size) in [(true, 3, 3 * MB as u64 + 3), (false, 1, MB as u64)] {
        k.net.turn(0, true);
        k.fake.script(|s| s.never_answers = false);
        k.state("ready").await;
        let row = if folder {
            row.clone()
        } else {
            k.find("first").await["items"][0].clone()
        };
        k.fake.script(|s| s.never_answers = true);
        let text = |key: &str| row[key].as_str().unwrap().to_string();
        let ask = Ask::Handles {
            who: Asker::default(),
            folder: folder.then(|| text("folder")),
            files: if folder { vec![] } else { vec![text("file")] },
            count,
            size,
        };
        let (net, before) = (k.net.clone(), k.fake.count("list"));
        let made = tokio::spawn(async move { net.make(ask, Mode::Warm, u64::MAX).await });
        until("asked", || k.fake.count("list") > before).await;
        k.net.turn(0, false);
        assert_eq!(soon(made).await.unwrap().unwrap_err(), No(409, "off", None));
        assert!(k.net.state().0.is_empty());
        let mut left = std::fs::read_dir(k.dir.join("cache")).unwrap();
        assert!(left.next().is_none(), "nor on the disk");
    }
}

#[tokio::test]
async fn one_list_at_a_time_and_one_whose_reader_left_lets_the_next_go() {
    let k = Kit::on().await;
    let at = k.find("first").await["items"][0]["folder"].clone();
    let at = at.as_str().unwrap().to_string();
    k.fake.script(|s| s.never_answers = true);
    let list = || {
        let (net, at) = (k.net.clone(), at.clone());
        tokio::spawn(async move { net.browse(Asker::default(), Ok(&at), None).await })
    };
    let first = list();
    until("asked", || k.fake.count("list") == 1).await;
    let second = list();
    some().await;
    assert_eq!(k.fake.count("list"), 1);
    k.fake.script(|s| s.never_answers = false);
    first.abort();
    let l = soon(second).await.unwrap().unwrap();
    assert_eq!(l["files"].as_array().unwrap().len(), 3);
}

#[tokio::test(flavor = "multi_thread")]
async fn off_and_on_again_at_once_ends_ready() {
    let k = Kit::on().await;
    for n in 0..40 {
        k.net.turn(0, false);
        k.net.turn(0, true);
        tokio::time::sleep(Duration::from_millis(n % 7)).await;
    }
    k.state("ready").await;
    some().await;
    k.state("ready").await;
    // with the gate of this sign-in, not one that is over
    assert_eq!(k.find("first").await["items"].as_array().unwrap().len(), 2);
}

#[tokio::test]
async fn a_play_that_cannot_be_fetched_says_why() {
    let k = Kit::on().await;
    k.fake.script(|s| s.until = Some(100_000));
    let (h, _) = k.fetch(Mode::Warm).await;
    until("some", || k.file(&h, 0)["have"] == 100_000).await;
    assert_eq!(can(&k.net, &h, 0, 500_000), "Read");
    k.net.turn(0, false);
    assert_eq!(can(&k.net, &h, 0, 500_000), r#"Not("off")"#);
    // what is here stays readable
    assert_eq!(can(&k.net, &h, 0, 5), "Read");
    let mut b = vec![0; 100_000];
    let mut r = k.net.read(&h, 0, 0, true).unwrap();
    soon(r.read_exact(&mut b)).await.unwrap();
    assert!(b == crate::testnet::flac(MB, 0)[..100_000]);
    drop(r);

    k.fake.script(|s| s.pass = Some("another".into()));
    k.net.turn(0, true);
    k.state("refused").await;
    assert_eq!(can(&k.net, &h, 0, 500_000), r#"Not("refused")"#);

    // this bridge does not know the network, or no account
    k.net.stop();
    let places = || Places {
        cache: k.dir.join("cache"),
        keep: k.dir.join("keep"),
        data: Some(k.dir.join("data")),
    };
    let net = Net::new(vec![], k.gate.clone(), places());
    assert_eq!(can(&net, &h, 0, 500_000), r#"Not("no-driver")"#);
    assert_eq!(can(&net, &h, 0, 5), "Read");
    assert!(!pinned(&net, &h));
    let slot = |addr| Slot {
        driver: super::drivers::example::Example::new(addr),
        login: None,
    };
    let none = json!({ "v": 1, "on": true, "account": null, "next": [], "made": [] });
    super::settings::save(&k.dir.join("data"), "example", &none).unwrap();
    let net = Net::new(vec![slot(k.fake.addr)], k.gate.clone(), places());
    assert_eq!(can(&net, &h, 0, 500_000), r#"Not("signed-out")"#);

    // its server does not answer: minutes, not a moment
    let gone = {
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        l.local_addr().unwrap()
    };
    let mut there = slot(gone);
    there.login = Some(super::driver::Login::new("example-owner", "example-word"));
    let net = Net::new(vec![there], k.gate.clone(), places());
    let beat = beating(&net, &k.starved);
    until("no answer", || net.json()["networks"][0]["why"] == "server").await;
    assert_eq!(can(&net, &h, 0, 500_000), r#"Not("connecting")"#);
    beat.abort();
}

// ---- looked at or not ----

#[tokio::test]
async fn bytes_nobody_looked_at_are_no_whole_file_after_a_restart() {
    let k = Kit::on().await;
    let (h, _) = k.fetch(Mode::Stream).await;
    k.net.turn(0, false);
    k.net.stop();
    // as a crash leaves them that came before the look at them: all here, and wrong
    let mut wrong = crate::testnet::flac(MB, 0);
    wrong[0] ^= 1;
    let at = k.dir.join("cache").join(&h);
    std::fs::write(at.join("0.part"), wrong).unwrap();
    let mut v = record(&k.dir, &h);
    v["files"][0]["have"] = json!([[0, MB]]);
    v["files"][0]["mode"] = json!("keep");
    std::fs::write(at.join("item.json"), v.to_string()).unwrap();

    let net = bridge(&k.fake, &k.gate, &k.dir, true);
    let file = || net.item_json(&h).unwrap()["files"][0].clone();
    assert_eq!(file()["complete"], false);
    assert_eq!(net.have(&h, 0).unwrap()["checking"], true);
    let beat = beating(&net, &k.starved);
    until("thrown away", || file()["have"] == 0).await;
    assert!(kept_files(&k.dir).is_empty() && file()["localPath"].is_null());
    beat.abort();

    // the right ones are looked at without the network, and kept
    v["files"][0]["have"] = json!([[0, MB]]);
    // in another place: a save of the bridge above may still come
    let dir = folder();
    let at = dir.join("cache").join(&h);
    std::fs::create_dir_all(&at).unwrap();
    std::fs::write(at.join("0.part"), crate::testnet::flac(MB, 0)).unwrap();
    std::fs::write(at.join("item.json"), v.to_string()).unwrap();
    let net = bridge(&k.fake, &k.gate, &dir, true);
    let beat = beating(&net, &k.starved);
    until("kept", || {
        net.item_json(&h).unwrap()["files"][0]["localPath"].is_string()
    })
    .await;
    beat.abort();
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test(flavor = "multi_thread")]
async fn turned_off_while_a_file_is_looked_at_it_is_looked_at_again() {
    let k = kit(4 << 20).await;
    *k.driver.spoil.lock().unwrap() = 99;
    let h = k.film(Mode::Warm).await;
    let mut turned = false;
    // counted from the last thing that happened: a busy disk may take many seconds for each sync, and there are several
    let (mut begun, mut last) = (std::time::Instant::now(), (0, 0));
    while begun.elapsed() < SOON {
        let opened = k.driver.opened.lock().unwrap().len();
        let step = (opened, k.net.looked.load(Ordering::Relaxed));
        if step != last {
            (begun, last) = (std::time::Instant::now(), step);
        }
        let f = k.file(&h);
        assert_eq!(f["complete"], false, "its check value is wrong");
        if f["have"] == 4 << 20 && !turned {
            turned = true;
            k.net.turn(0, false);
            some().await;
            assert_eq!(k.file(&h)["complete"], false, "its check value is wrong");
            k.net.turn(0, true);
        }
        let (rows, _, _) = k.net.downloads();
        if rows
            .first()
            .is_some_and(|r| r["files"][0]["status"] == "failed")
        {
            assert_eq!(rows[0]["files"][0]["why"], "changed");
            assert!(turned);
            return;
        }
        tokio::time::sleep(Duration::from_millis(1)).await;
    }
    panic!("never failed");
}

// ---- the record ----

#[tokio::test]
async fn two_saves_at_once_lose_nothing() {
    let k = Kit::on().await;
    let (h, _) = k.fetch(Mode::Stream).await;
    k.net.turn(0, false);
    for n in 0..100 {
        let mode = |i| {
            if (n + i) % 2 == 0 {
                Mode::Warm
            } else {
                Mode::Stream
            }
        };
        let both = std::sync::Barrier::new(2);
        std::thread::scope(|s| {
            for i in 0..2 {
                let (net, h, both) = (&k.net, &h, &both);
                s.spawn(move || {
                    both.wait();
                    net.set_mode(h, Some(i), mode(i), u64::MAX).unwrap();
                });
            }
        });
        let v = record(&k.dir, &h);
        for i in 0..2 {
            assert_eq!(v["files"][i]["mode"], k.file(&h, i)["mode"], "round {n}");
        }
    }
}

#[tokio::test]
async fn a_save_never_brings_a_forgotten_item_back() {
    let k = Kit::on().await;
    for n in 0..6 {
        let (h, _) = k.fetch(Mode::Stream).await;
        let both = std::sync::Barrier::new(2);
        std::thread::scope(|s| {
            s.spawn(|| {
                both.wait();
                for _ in 0..20 {
                    let _ = k.net.set_mode(&h, None, Mode::Stream, u64::MAX);
                }
            });
            both.wait();
            k.net.forget(&h, None).unwrap();
        });
        assert!(!k.dir.join("cache").join(&h).exists(), "round {n}");
        k.later(60_000);
    }
}

#[tokio::test]
async fn the_record_claims_only_what_is_on_the_disk_for_certain() {
    let k = Kit::on().await;
    k.fake.script(|s| s.until = Some(300_000));
    let (h, _) = k.fetch(Mode::Warm).await;
    until("some", || k.file(&h, 0)["have"] == 300_000).await;
    // the save of another file's change
    k.net.set_mode(&h, Some(2), Mode::Stream, u64::MAX).unwrap();
    assert_eq!(record(&k.dir, &h)["files"][0]["have"], json!([]));
    k.net.stop();
    assert_eq!(
        record(&k.dir, &h)["files"][0]["have"],
        json!([[0, 300_000]])
    );
}

// ---- playing and pausing ----

#[tokio::test]
async fn a_play_does_not_wait_for_the_next_try() {
    let k = Kit::on().await;
    k.fake.script(|s| s.no = Some("offline"));
    let (h, _) = k.fetch(Mode::Warm).await;
    until("waits", || {
        k.fake.count("get") == 1 && k.row(&h)["status"] == "waiting"
    })
    .await;
    k.fake.script(|s| s.no = None);
    // a look inside changes nothing
    drop(k.net.read(&h, 0, 0, false).unwrap());
    some().await;
    assert_eq!(k.fake.count("get"), 1);
    let mut r = k.net.read(&h, 0, 0, true).unwrap();
    assert_eq!(soon(r.read_u8()).await.unwrap(), b'f');
}

#[tokio::test]
async fn all_but_the_watched_stops_and_that_one_later() {
    let k = Kit::on().await;
    k.fake.script(|s| s.until = Some(100_000));
    let (h, _) = k.fetch(Mode::Warm).await;
    k.net.set_mode(&h, Some(1), Mode::Warm, u64::MAX).unwrap();
    until("both", || (0..2).all(|i| k.file(&h, i)["have"] == 100_000)).await;
    let r = k.net.read(&h, 0, 0, true).unwrap();
    assert_eq!(k.net.hold_unwatched(&nobody), (1, 1));
    assert_eq!(k.net.hold_unwatched(&nobody), (0, 0), "nothing twice");
    assert_eq!(k.row(&h)["status"], "fetching", "while it is watched");
    k.fake.script(|s| s.until = Some(200_000));
    until("goes on", || k.file(&h, 0)["have"] == 200_000).await;
    assert_eq!(k.file(&h, 1)["have"], 100_000);
    drop(r);
    until("paused", || k.row(&h)["status"] == "paused").await;
    k.fake.script(|s| s.until = None);
    some().await;
    assert_eq!(k.file(&h, 0)["have"], 200_000);
    // a lease counts like a reader
    k.net.hold_all(false);
    assert_eq!(k.net.hold_unwatched(&|_, i| i == 1), (1, 1));
}

#[tokio::test]
async fn three_readers_far_apart_do_not_push_each_other_out() {
    let k = kit(30 << 20).await;
    *k.driver.most.lock().unwrap() = 0;
    let h = k.film(Mode::Stream).await;
    let read = |at: u64| k.net.read(&h, 0, at << 20, true).unwrap();
    let (a, b, mut c) = (read(0), read(10), read(20));
    until("two", || k.driver.opened.lock().unwrap().len() == 2).await;
    some().await;
    assert_eq!(k.driver.opened.lock().unwrap().len(), 2);
    // one leaves: its place goes to the one that waits
    *k.driver.most.lock().unwrap() = usize::MAX;
    drop((a, b));
    let mut one = [0];
    soon(c.read_exact(&mut one)).await.unwrap();
    assert_eq!(one[0], k.driver.bytes[20 << 20]);
}

// ---- room ----

#[tokio::test]
async fn only_what_can_go_on_or_is_used_must_stay() {
    let k = Kit::on().await;
    k.fake.script(|s| s.until = Some(100_000));
    let (h, _) = k.fetch(Mode::Warm).await;
    until("some", || k.file(&h, 0)["have"] == 100_000).await;
    assert!(pinned(&k.net, &h));
    k.net.hold(&h, None, true).unwrap();
    assert!(!pinned(&k.net, &h), "paused");
    k.net.hold(&h, None, false).unwrap();
    k.gate.stop(true);
    k.state("stopped").await;
    assert!(pinned(&k.net, &h), "the gate opens again");
    k.gate.stop(false);
    k.net.turn(0, false);
    assert!(!pinned(&k.net, &h), "off");
    let r = k.net.read(&h, 0, 0, false).unwrap();
    assert!(!k.net.evict(&h, &nobody), "somebody reads it since");
    drop(r);
    // between two requests of a player only its lease says so
    let me = |x: &str, i: usize| x == h && i == 0;
    assert!(k.net.sizes(&me)[0].3 && !k.net.evict(&h, &me));
    assert_eq!(k.file(&h, 0)["have"], 100_000);
    assert!(k.net.evict(&h, &nobody));
    assert_eq!(
        (k.file(&h, 0)["have"].as_u64(), k.net.sizes(&nobody)[0].1),
        (Some(0), 0)
    );
    assert!(!k.dir.join("cache").join(&h).join("0.part").exists());
}

#[tokio::test]
async fn a_list_larger_than_there_is_room_for_is_cut_and_stops_nobody() {
    let k = Kit::on().await;
    for n in 0..1_500 {
        let name = format!("{n:04}{}.mp3", "x".repeat(100));
        k.fake.share("example-many", "All", &name, b"ID3".to_vec());
    }
    let row = k.find("0000").await["items"][0].clone();
    let at = row["folder"].as_str().unwrap();
    k.net.most.store(200_000, Ordering::Relaxed);
    let l = k.net.browse(Asker::default(), Ok(at), None).await.unwrap();
    assert_eq!(
        (&l["cut"], l["files"].as_array().unwrap().len()),
        (&json!(true), PAGE)
    );
    let next = l["next"].as_str().unwrap().to_string();
    // it holds all there is, and goes before a search is refused
    let r = k.find("first").await;
    assert_eq!(
        (r["items"].as_array().unwrap().len(), &r["cut"]),
        (2, &json!(0))
    );
    let gone = k.net.browse(Asker::default(), Ok(at), Some(&next)).await;
    assert_eq!(gone.unwrap_err(), No(404, "unknown", None));
    // what nobody holds any more is not counted: again and again
    for _ in 0..5 {
        let l = k.net.browse(Asker::default(), Ok(at), None).await.unwrap();
        assert_eq!(l["files"].as_array().unwrap().len(), PAGE);
    }
}

// ---- what the owner takes away ----

#[tokio::test]
async fn a_kept_file_that_is_gone_is_not_here_after_a_restart() {
    let k = Kit::on().await;
    let (h, _) = k.fetch(Mode::Keep).await;
    until("kept", || k.file(&h, 0)["localPath"].is_string()).await;
    let at = PathBuf::from(k.file(&h, 0)["localPath"].as_str().unwrap());
    k.net.stop();
    let again = || {
        let f = bridge(&k.fake, &k.gate, &k.dir, true)
            .item_json(&h)
            .unwrap();
        let f = &f["files"][0];
        (
            f["complete"] == true,
            f["mode"].as_str().unwrap().to_string(),
        )
    };
    assert_eq!(again(), (true, "keep".into()));
    // the whole disk is not there today: that says nothing about the file
    let away = k.dir.join("away");
    std::fs::rename(k.dir.join("keep"), &away).unwrap();
    assert_eq!(again(), (true, "keep".into()));
    std::fs::rename(&away, k.dir.join("keep")).unwrap();
    std::fs::write(&at, "shorter").unwrap();
    assert_eq!(again(), (false, "stream".into()));
    std::fs::remove_file(&at).unwrap();
    assert_eq!(again(), (false, "stream".into()));
}

#[tokio::test]
async fn a_copy_a_crash_cut_off_goes_at_the_next_start() {
    let k = Kit::on().await;
    let (h, _) = k.fetch(Mode::Stream).await;
    k.net.stop();
    let dir = k.dir.join("keep").join("Example Album");
    std::fs::create_dir_all(&dir).unwrap();
    let mut v = record(&k.dir, &h);
    // the name was taken, and the bridge ended before the rename (a disk without links)
    let empty = dir.join("01 First.flac");
    std::fs::write(&empty, "").unwrap();
    for (name, stays) in [(".01 First.flac.mote-part", false), ("theirs.flac", true)] {
        std::fs::write(dir.join(name), "half").unwrap();
        v["files"][0]["half"] = json!(["Example Album", name]);
        let at = k.dir.join("cache").join(&h).join("item.json");
        std::fs::write(at, v.to_string()).unwrap();
        assert!(bridge(&k.fake, &k.gate, &k.dir, true).is_item(&h));
        assert_eq!(dir.join(name).exists(), stays, "{name}");
        assert!(!empty.exists());
    }
    // what somebody wrote there stays
    let name = ".01 First.flac.mote-part";
    std::fs::write(&empty, "theirs").unwrap();
    std::fs::write(dir.join(name), "half").unwrap();
    v["files"][0]["half"] = json!(["Example Album", name]);
    let at = k.dir.join("cache").join(&h).join("item.json");
    std::fs::write(at, v.to_string()).unwrap();
    bridge(&k.fake, &k.gate, &k.dir, true);
    assert!(empty.exists() && !dir.join(name).exists());
}

#[tokio::test(flavor = "multi_thread")]
async fn dropped_while_it_is_moved_it_is_not_kept() {
    let k = Kit::on().await;
    for n in 0..12 {
        let (h, _) = k.fetch(Mode::Warm).await;
        until("whole", || k.file(&h, 0)["complete"] == true).await;
        k.net.set_mode(&h, Some(0), Mode::Keep, u64::MAX).unwrap();
        tokio::time::sleep(Duration::from_micros(n * 400)).await;
        k.net.drop_cache(&h).unwrap();
        until("moved", || k.file(&h, 0)["copying"] == false).await;
        let kept = k.file(&h, 0)["localPath"].is_string();
        assert_eq!(kept_files(&k.dir).len(), usize::from(kept), "round {n}");
        k.net.forget(&h, Some(true)).unwrap();
        k.later(60_000);
    }
}

#[tokio::test]
async fn a_reader_goes_on_in_the_part_that_came_instead() {
    let k = Kit::on().await;
    k.fake.script(|s| s.until = Some(100_000));
    let (h, _) = k.fetch(Mode::Stream).await;
    let want = crate::testnet::flac(MB, 0);
    let mut r = k.net.read(&h, 0, 0, true).unwrap();
    let mut b = vec![0; 50_000];
    soon(r.read_exact(&mut b)).await.unwrap();
    k.net.drop_cache(&h).unwrap();
    assert_eq!(k.file(&h, 0)["mode"], "stream");
    k.fake.script(|s| s.until = None);
    let mut rest = Vec::new();
    soon(r.read_to_end(&mut rest)).await.unwrap();
    assert!(b == want[..50_000] && rest == want[50_000..]);
}

/// Every save waits here, so that the move stands between its link and the look at whose part it is.
#[tokio::test(flavor = "multi_thread")]
#[allow(clippy::await_holding_lock)]
async fn a_move_of_a_forgotten_item_leaves_the_new_ones_part_alone() {
    let k = Kit::on().await;
    let (h, _) = k.fetch(Mode::Warm).await;
    until("whole", || k.file(&h, 0)["complete"] == true).await;
    // its look ends with a save
    until("free", || !pinned(&k.net, &h)).await;
    let part = k.dir.join("cache").join(&h).join("0.part");
    let saves = k.net.no_saves();
    std::thread::scope(|s| {
        s.spawn(|| k.net.set_mode(&h, Some(0), Mode::Keep, u64::MAX));
        let begun = std::time::Instant::now();
        while !k.dir.join("keep").exists() || kept_files(&k.dir).is_empty() {
            assert!(begun.elapsed() < SOON, "it was not moved");
            std::thread::sleep(Duration::from_millis(5));
        }
        k.net.anew(&h);
        std::fs::remove_file(&part).unwrap();
        std::fs::write(&part, "of the new one").unwrap();
        drop(saves);
    });
    until("taken back", || kept_files(&k.dir).is_empty()).await;
    some().await;
    assert_eq!(std::fs::read(&part).unwrap(), b"of the new one");
    assert!(k.file(&h, 0)["localPath"].is_null());
}

/// The bridge ended between the record and the end of the part.
#[tokio::test]
async fn a_kept_file_leaves_no_part() {
    let k = Kit::on().await;
    let (h, _) = k.fetch(Mode::Keep).await;
    let part = k.dir.join("cache").join(&h).join("0.part");
    until("kept", || k.file(&h, 0)["localPath"].is_string()).await;
    until("moved", || k.file(&h, 0)["copying"] == false).await;
    assert!(!part.exists());
    std::fs::write(&part, "left").unwrap();
    let net = bridge(&k.fake, &k.gate, &k.dir, true);
    assert!(!part.exists());
    assert!(net.item_json(&h).unwrap()["files"][0]["localPath"].is_string());
    assert_eq!(kept_files(&k.dir).len(), 1);
}

// ---- the disk is slow, or fails ----

#[tokio::test(flavor = "multi_thread")]
#[allow(clippy::await_holding_lock)]
async fn a_stop_and_an_eviction_wait_for_no_save() {
    let k = Kit::on().await;
    let mut all = Vec::new();
    for n in 0..12 {
        // each an item of its own: the first whole, the others half way
        let name = format!("{n:02} Many.flac");
        k.fake.share(
            &format!("example-{n}"),
            DIR,
            &name,
            crate::testnet::flac(MB, n),
        );
        k.fake.script(|s| s.until = (n > 0).then_some(100_000));
        let row = k.find(&name[..7]).await["items"][0].clone();
        let ask = Ask::Handles {
            who: Asker::default(),
            folder: None,
            files: vec![row["file"].as_str().unwrap().into()],
            count: 1,
            size: MB as u64,
        };
        let v = k.net.make(ask, Mode::Warm, u64::MAX).await.unwrap();
        let h = v["infoHash"].as_str().unwrap().to_string();
        let want = if n > 0 { 100_000 } else { MB };
        until("here", || {
            let f = k.file(&h, 0);
            f["have"] == want && f["complete"] == (n == 0)
        })
        .await;
        all.push(h);
    }
    until("free", || !pinned(&k.net, &all[0])).await;
    let saves = k.net.no_saves();
    let begun = std::time::Instant::now();
    k.net.hold_all(true);
    assert_eq!(k.net.downloads().2, 11, "paused at once");
    let asked = k.fake.count("get");
    assert!(k.net.evict(&all[0], &nobody));
    assert_eq!(k.file(&all[0], 0)["have"], 0);
    assert_eq!(k.net.hold_unwatched(&nobody), (0, 0));
    k.net.hold(&all[1], None, false).unwrap();
    k.net.hold(&all[1], None, true).unwrap();
    assert!(
        begun.elapsed() < Duration::from_secs(20),
        "{:?}",
        begun.elapsed()
    );
    k.fake.script(|s| s.until = None);
    some().await;
    assert!(k.fake.count("get") <= asked + 1);
    drop(saves);
    until("written down after it", || {
        let held = |h: &String| record(&k.dir, h)["files"][0]["held"] == true;
        all[1..].iter().all(held) && record(&k.dir, &all[0])["files"][0]["have"] == json!([])
    })
    .await;
}

#[tokio::test]
async fn bytes_whose_sync_failed_are_fetched_again() {
    let k = Kit::on().await;
    k.net.no_sync.store(true, Ordering::Relaxed);
    let (h, _) = k.fetch(Mode::Keep).await;
    until("asked", || k.fake.count("get") == 1).await;
    until("given up for now", || {
        k.row(&h)["status"] == "waiting" && k.file(&h, 0)["have"] == 0
    })
    .await;
    // the next sync works, and says nothing of the bytes that were lost
    k.net.no_sync.store(false, Ordering::Relaxed);
    k.net.set_mode(&h, Some(1), Mode::Stream, u64::MAX).unwrap();
    assert_eq!(record(&k.dir, &h)["files"][0]["have"], json!([]));
    assert!(!k.dir.join("keep").exists() || kept_files(&k.dir).is_empty());
    k.later(60_000);
    until("kept", || k.file(&h, 0)["localPath"].is_string()).await;
    assert_eq!(k.fake.count("get"), 2);
    let all = kept_files(&k.dir);
    assert_eq!(std::fs::read(&all[0]).unwrap(), crate::testnet::flac(MB, 0));
}

#[tokio::test]
async fn a_look_goes_on_when_its_network_ends_and_two_are_the_most() {
    let k = kit(24 << 20).await;
    k.net.looks.fetch_add(2, Ordering::Relaxed);
    let h = k.film(Mode::Warm).await;
    until("here", || k.file(&h)["have"] == 24 << 20).await;
    some().await;
    assert_eq!(k.net.looked.load(Ordering::Relaxed), 0, "two run already");
    k.net.looks.fetch_sub(1, Ordering::Relaxed);
    until("begun", || k.net.looked.load(Ordering::Relaxed) == 1).await;
    for on in [false, true, false, true, false] {
        k.net.turn(0, on);
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    until("whole", || k.file(&h)["complete"] == true).await;
    assert_eq!(k.net.looked.load(Ordering::Relaxed), 1, "it began again");
    until("counted off", || k.net.looks.load(Ordering::Relaxed) == 1).await;
}

#[tokio::test]
async fn a_whole_file_is_kept_also_without_its_driver() {
    let k = Kit::on().await;
    let (h, _) = k.fetch(Mode::Warm).await;
    until("whole", || k.file(&h, 0)["complete"] == true).await;
    k.beat.abort();
    k.net.stop();
    let places = Places {
        cache: k.dir.join("cache"),
        keep: k.dir.join("keep"),
        data: Some(k.dir.join("data")),
    };
    let net = Net::new(Vec::new(), k.gate.clone(), places);
    assert!(!net.nothing_to_do());
    let beat = beating(&net, &k.starved);
    net.set_mode(&h, Some(0), Mode::Keep, u64::MAX).unwrap();
    until("kept", || {
        net.item_json(&h).unwrap()["files"][0]["localPath"].is_string()
    })
    .await;
    net.forget(&h, Some(true)).unwrap();
    assert!(net.nothing_to_do());
    beat.abort();
}

// ---- reads that wait ----

#[tokio::test]
async fn a_read_that_waits_ends_when_its_network_is_turned_off() {
    let k = Kit::on().await;
    k.fake.script(|s| s.until = Some(100_000));
    let (h, _) = k.fetch(Mode::Stream).await;
    let mut r = k.net.read(&h, 0, 0, true).unwrap();
    let mut b = vec![0; 100_000];
    soon(r.read_exact(&mut b)).await.unwrap();
    // a closed gate opens again, and the play goes on with it
    k.gate.stop(true);
    let one = r.read_u8();
    tokio::pin!(one);
    let wait = Duration::from_millis(300);
    assert!(tokio::time::timeout(wait, &mut one).await.is_err());
    k.net.turn(0, false);
    let e = soon(one).await.unwrap_err();
    assert_eq!(e.to_string(), "off");
}

#[tokio::test]
async fn a_look_inside_begins_nothing_that_is_paused() {
    let k = Kit::on().await;
    k.fake.script(|s| s.until = Some(100_000));
    let (h, _) = k.fetch(Mode::Warm).await;
    until("some", || k.file(&h, 0)["have"] == 100_000).await;
    k.net.hold(&h, None, true).unwrap();
    k.fake.script(|s| s.until = None);
    let asked = k.fake.count("get");
    let mut peek = k.net.read(&h, 0, 0, false).unwrap();
    let mut b = Vec::new();
    let e = soon(peek.read_to_end(&mut b)).await.unwrap_err();
    assert_eq!((e.to_string().as_str(), b.len()), ("paused", 100_000));
    assert_eq!(k.row(&h)["status"], "paused");
    assert_eq!(k.net.downloads().2, 1);
    assert_eq!(k.fake.count("get"), asked);
    // a play fetches it all the same
    let mut play = k.net.read(&h, 0, 0, true).unwrap();
    b.clear();
    soon(play.read_to_end(&mut b)).await.unwrap();
    assert_eq!(b.len(), MB);
}

// ---- what a source says ----

#[tokio::test]
async fn a_name_that_was_no_text_is_not_taken_for_one_that_was() {
    let k = Kit::on().await;
    let row = |raw: Value| json!({ "source": WHO, "folder": DIR, "name": "a.mp3", "size": 5, "raw": raw });
    k.fake.script(|s| s.rows = Some(vec![row(Value::Null)]));
    let shown = k.find("any").await["items"][0].clone();
    // its list says the same name of other bytes
    k.fake.script(|s| s.rows = Some(vec![row(json!("b.mp3"))]));
    let ask = Ask::Handles {
        who: Asker::default(),
        folder: None,
        files: vec![shown["file"].as_str().unwrap().into()],
        count: 1,
        size: 5,
    };
    let v = k.net.make(ask, Mode::Stream, u64::MAX).await.unwrap();
    assert_eq!(v["files"].as_array().unwrap().len(), 1);
    assert_eq!(v["files"][0]["raw"], Value::Null);
}

#[tokio::test]
async fn a_number_too_large_for_its_place_is_none() {
    let k = Kit::on().await;
    let long = (1u64 << 32) + 200;
    let row = json!({ "source": WHO, "folder": DIR, "name": "a.mp3", "size": 5, "seconds": long, "bitrate": long });
    k.fake.script(|s| s.rows = Some(vec![row]));
    let a = k.find("any").await["items"][0]["audio"].clone();
    assert_eq!(
        (&a["duration"], &a["bitrate"]),
        (&Value::Null, &Value::Null)
    );
}

/// After a start both files of the album are missing, and one save of its record is for both.
#[tokio::test]
async fn an_item_whose_files_are_gone_is_saved_once_for_all() {
    let k = Kit::on().await;
    let r = k.find("flac").await;
    let rows = r["items"].as_array().unwrap();
    let ask = Ask::Handles {
        who: Asker::default(),
        folder: None,
        files: rows
            .iter()
            .map(|r| r["file"].as_str().unwrap().into())
            .collect(),
        count: rows.len(),
        size: rows.iter().map(|r| r["size"].as_u64().unwrap()).sum(),
    };
    let v = k.net.make(ask, Mode::Warm, u64::MAX).await.unwrap();
    let h = v["infoHash"].as_str().unwrap().to_string();
    until("whole", || {
        (0..2).all(|i| k.file(&h, i)["complete"] == true)
    })
    .await;
    until("free", || !pinned(&k.net, &h)).await;
    k.beat.abort();
    k.net.stop();
    let at = k.dir.join("cache").join(&h);
    for n in 0..2 {
        std::fs::remove_file(at.join(format!("{n}.part"))).unwrap();
    }
    std::fs::create_dir(at.join("item.tmp")).unwrap();
    let net = bridge(&k.fake, &k.gate, &k.dir, true);
    let beat = beating(&net, &k.starved);
    until("not written", || net.unwritten.load(Ordering::Relaxed) > 0).await;
    some().await;
    assert_eq!(net.unwritten.load(Ordering::Relaxed), 1);
    beat.abort();
}

/// What another Mote asks for has to leave room for it (`store/asked.rs`).
#[tokio::test]
async fn what_is_still_to_come_is_what_the_owner_wants_and_has_not() {
    let k = Kit::on().await;
    k.fake.script(|s| s.until = Some(100_000));
    let (h, _) = k.fetch(Mode::Warm).await;
    until("half way", || k.file(&h, 0)["have"] == 100_000).await;
    let rest = MB as u64 - 100_000;
    assert_eq!(k.net.coming(&nobody), rest);
    k.net.set_mode(&h, None, Mode::Stream, u64::MAX).unwrap();
    assert_eq!(k.net.coming(&nobody), 0);
    assert_eq!(k.net.coming(&|x, i| x == h && i == 0), rest, "watched");
}

// ---- a refusal right after our own cut ----

/// Stands in their line, then we cut it ourselves, and `no` is what the next ask hears.
async fn cut_in_line(k: &mut Kit, how: &str, no: &'static str) -> String {
    let arriving = how.ends_with(", arriving");
    k.fake.script(|s| match arriving {
        true => s.until = Some(100_000),
        false => s.queued = Some(3),
    });
    let (h, _) = k.fetch(Mode::Warm).await;
    until("asking", || match arriving {
        true => k.file(&h, 0)["have"] == 100_000,
        false => k.row(&h)["status"] == "queued",
    })
    .await;
    let then = |k: &Kit| {
        k.fake
            .script(|s| (s.queued, s.until, s.no) = (None, None, Some(no)));
    };
    let case = how.trim_end_matches(", arriving");
    match case {
        "stop all" | "paused" | "the rest stopped" => {
            match case {
                "stop all" => k.net.hold_all(true),
                "paused" => k.net.hold(&h, Some(0), true).unwrap(),
                _ => assert_eq!(k.net.hold_unwatched(&nobody), (1, 0)),
            }
            some().await;
            then(k);
            k.net.hold_all(false);
        }
        "the gate" => {
            k.gate.stop(true);
            k.state("stopped").await;
            then(k);
            k.gate.stop(false);
        }
        "the gate, before the tick" => {
            k.beat.abort();
            k.gate.stop(true);
            some().await;
            then(k);
            k.gate.stop(false);
            k.beat = beating(&k.net, &k.starved);
        }
        "off and on" => {
            k.net.turn(0, false);
            then(k);
            k.net.turn(0, true);
        }
        "a restart" => {
            k.beat.abort();
            k.net.stop();
            assert_eq!(record(&k.dir, &h)["files"][0]["cut"], true);
            then(k);
            k.net = super::tests::bridge(&k.fake, &k.gate, &k.dir, true);
            k.beat = beating(&k.net, &k.starved);
        }
        _ => unreachable!(),
    }
    k.state("ready").await;
    h
}

/// The layer looks now, by this clock: what it would ask of anybody has its job when this returns, and nothing else runs in between
/// (these tests have one thread). So nothing that is late can make it pass.
fn asks_nothing(k: &Kit, h: &str, how: &str) {
    k.net.tick(&Around {
        starved: false,
        quiet: false,
        limit: u64::MAX,
        watched: &|_, _| false,
        own: &Default::default,
    });
    let st = k.net.st();
    let file = st.live.get(&(h.to_string(), 0));
    assert!(file.is_none_or(|l| l.jobs.is_empty()), "{how}: asked");
}

#[tokio::test]
async fn refused_right_after_our_cut_is_asked_once_more_after_a_pause_and_once_only() {
    for how in [
        "stop all",
        "paused",
        "the rest stopped",
        "the gate",
        "the gate, before the tick",
        "off and on",
        "a restart",
        "stop all, arriving",
        "the gate, before the tick, arriving",
    ] {
        let mut k = Kit::on().await;
        let h = cut_in_line(&mut k, how, "refused").await;
        until("asked", || k.fake.count("get") == 2).await;
        until("waits", || k.row(&h)["status"] == "waiting").await;
        k.later(29_000);
        asks_nothing(&k, &h, how);
        assert_eq!(k.fake.count("get"), 2, "{how}: not without a pause");
        k.later(31_000);
        until("failed", || k.row(&h)["status"] == "failed").await;
        assert_eq!(k.row(&h)["why"], "refused", "{how}");
        assert_eq!(k.fake.count("get"), 3, "{how}");
        k.later(90_000_000);
        asks_nothing(&k, &h, how);
        assert_eq!(k.fake.count("get"), 3, "{how}: and no more");
    }
}

/// The way changed and its transfer broke off before the next tick could end what went by it: our cut all the same.
#[tokio::test]
async fn what_breaks_off_before_a_new_way_is_looked_at_counts_as_cut_by_us() {
    let mut k = Kit::on().await;
    k.fake.script(|s| s.until = Some(100_000));
    let (h, _) = k.fetch(Mode::Warm).await;
    until("some", || k.file(&h, 0)["have"] == 100_000).await;
    k.beat.abort();
    some().await;
    k.net.st().way += 1; // as if the gate had another one than at the last tick
    k.fake
        .script(|s| (s.until, s.breaks) = (None, Some(200_000)));
    until("broken off", || k.row(&h)["status"] == "waiting").await;
    k.fake
        .script(|s| (s.breaks, s.no) = (None, Some("refused")));
    k.beat = beating(&k.net, &k.starved);
    k.state("ready").await;
    k.later(61_000);
    until("asked", || k.fake.count("get") == 2).await;
    until("waits", || k.row(&h)["status"] == "waiting").await;
    k.later(60_000);
    until("failed", || k.row(&h)["status"] == "failed").await;
    assert_eq!(k.fake.count("get"), 3);
}

#[tokio::test]
async fn what_is_given_at_the_second_ask_arrives() {
    let mut k = Kit::on().await;
    let h = cut_in_line(&mut k, "stop all", "refused").await;
    until("waits", || {
        k.fake.count("get") == 2 && k.row(&h)["status"] == "waiting"
    })
    .await;
    k.fake.script(|s| s.no = None);
    k.later(60_000);
    until("whole", || k.file(&h, 0)["complete"] == true).await;
}

#[tokio::test]
async fn any_other_refusal_stays_as_it_is() {
    // never cut
    let k = Kit::on().await;
    k.fake.script(|s| s.no = Some("refused"));
    let (h, _) = k.fetch(Mode::Warm).await;
    until("failed", || k.row(&h)["status"] == "failed").await;
    k.later(90_000_000);
    asks_nothing(&k, &h, "never cut");
    assert_eq!(k.fake.count("get"), 1);
    // cut, but the first ask after it heard something else
    let mut k = Kit::on().await;
    let h = cut_in_line(&mut k, "stop all", "full").await;
    until("waits", || {
        k.fake.count("get") == 2 && k.row(&h)["status"] == "waiting"
    })
    .await;
    k.fake.script(|s| s.no = Some("refused"));
    k.later(61_000);
    until("failed", || k.row(&h)["status"] == "failed").await;
    k.later(90_000_000);
    asks_nothing(&k, &h, "heard something else first");
    assert_eq!(k.fake.count("get"), 3);
}
