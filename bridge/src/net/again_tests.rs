// Another copy of a file, over real streams: what the owner chooses, what the bridge does by itself, and when it asks nobody.

use super::again::{Want, LOOKING};
use super::handles::{random, Asker};
use super::item::Item;
use super::layer::*;
use super::send::{Deny, Shelf, Taker};
use super::share::{parse_names, Own};
use super::tests::*;
use crate::cache::Mode;
use crate::testnet::flac;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::atomic::Ordering;
use tokio::io::AsyncReadExt;

const OTHER: &str = "example-friend";
const THERE: &str = "Shared\\Example Artist";
/// Another length than the album's file has.
const SIZE: usize = MB + 777;

fn song(title: &str) -> Want {
    let v = json!({ "artist": "Example Artist", "title": title, "duration": 10, "q": "full" });
    Want::parse(&v).unwrap()
}

impl Kit {
    fn copy(&self, name: &str) -> Vec<u8> {
        let b = flac(SIZE, 99);
        self.fake.share(OTHER, THERE, name, b.clone());
        b
    }

    fn leaves(&self, source: &str) {
        self.fake
            .files
            .lock()
            .unwrap()
            .retain(|f| f.source != source);
    }

    /// The first song as an item that knows what song it is.
    async fn wanted(&self, mode: Mode) -> String {
        let r = self.find("01 first").await;
        let ask = Ask::Handles {
            who: Asker::default(),
            folder: None,
            files: vec![r["items"][0]["file"].as_str().unwrap().into()],
            count: 1,
            size: r["items"][0]["size"].as_u64().unwrap(),
        };
        let wants = vec![Some(song("First"))];
        let v = self.net.make_with(ask, mode, u64::MAX, wants).await;
        v.unwrap()["infoHash"].as_str().unwrap().into()
    }

    /// The rows of `POST /net/find` for a file: the one of `source`.
    async fn found(&self, h: &str, source: &str) -> Value {
        let v = self.net.find(Some((h.into(), 0)), None).unwrap();
        let sid = v["searches"][0]["search"].as_str().unwrap();
        let v = self.all(sid).await;
        let mut all = v["items"].as_array().unwrap().iter();
        all.find(|r| r["fromName"] == source).unwrap().clone()
    }

    fn use_it(&self, h: &str, row: &Value) -> Result<Value, No> {
        let row = row["file"].as_str().unwrap();
        self.net.use_copy(h, 0, row, u64::MAX)
    }

    async fn whole(&self, h: &str) -> Vec<u8> {
        until("whole", || self.file(h, 0)["complete"] == true).await;
        let (mut r, mut b) = (self.net.read(h, 0, 0, true).unwrap(), Vec::new());
        r.read_to_end(&mut b).await.unwrap();
        b
    }

    fn settings(&self) -> PathBuf {
        self.dir.join("data").join("net-example.json")
    }

    /// What is looked for is due now: the hour is counted by the clock on the wall.
    fn an_hour_later(&self) {
        let v = std::fs::read(self.settings()).unwrap();
        let mut v: Value = serde_json::from_slice(&v).unwrap();
        for l in v["looking"].as_array_mut().unwrap() {
            l["next"] = json!(1);
        }
        std::fs::write(self.settings(), v.to_string()).unwrap();
    }

    /// The bridge starts again.
    async fn restart(&mut self) {
        self.beat.abort();
        self.net.stop();
        self.net = bridge(&self.fake, &self.gate, &self.dir, true);
        self.beat = beating(&self.net, &self.starved);
        self.state("ready").await;
    }
}

#[tokio::test]
async fn the_owner_takes_another_copy_and_no_byte_of_the_first_stays() {
    let mut k = Kit::on().await;
    let theirs = k.copy("First.flac");
    k.fake.script(|s| s.until = Some(300_000));
    let h = k.wanted(Mode::Warm).await;
    let mut r = k.net.read(&h, 0, 0, true).unwrap();
    let mut b = vec![0; 300_000];
    r.read_exact(&mut b).await.unwrap();
    let row = k.found(&h, OTHER).await;
    assert_eq!(row["fit"], "song");
    assert_eq!(k.found(&h, WHO).await["fit"], "size");

    let tag = k.net.tag(&h, 0);
    let c = k.use_it(&h, &row).unwrap();
    assert_eq!(
        c["copy"],
        json!(["example", OTHER, THERE, "First.flac", SIZE])
    );
    assert_eq!(c["want"], song("First").to_json());
    assert_ne!(k.net.tag(&h, 0), tag);
    // who read the first one hears that it is over
    assert!(r.read_u8().await.is_err());
    assert!(r.is_old(MB as u64));
    let f = k.file(&h, 0);
    assert_eq!((&f["length"], &f["moved"]), (&json!(SIZE), &json!(true)));
    // a new read from the middle gets theirs
    let mut r = k.net.read(&h, 0, 200_000, true).unwrap();
    let mut b = vec![0; 1000];
    r.read_exact(&mut b).await.unwrap();
    assert!(b == theirs[200_000..201_000]);
    k.fake.script(|s| s.until = None);
    assert!(k.whole(&h).await == theirs);
    let asked = k.fake.asked.lock().unwrap().clone();
    let last = asked.iter().rfind(|v| v["do"] == "get").unwrap();
    assert_eq!((&last["source"], &last["at"]), (&json!(OTHER), &json!(0)));
    // the bridge did nothing by itself
    assert_eq!(k.net.told(), (json!([]), json!([])));

    k.restart().await;
    assert_eq!(k.net.copy_of(&h, 0), Ok(c));
    assert!(k.whole(&h).await == theirs);
    // back to where it was listed first
    let row = k.found(&h, WHO).await;
    let c = k.use_it(&h, &row).unwrap();
    assert_eq!(
        (&c["copy"], k.file(&h, 0)["moved"] == false),
        (&Value::Null, true)
    );
    assert!(k.whole(&h).await == flac(MB, 0));
    // and kept it is one file, which no copy takes the place of
    k.net.set_mode(&h, Some(0), Mode::Keep, u64::MAX).unwrap();
    until("kept", || k.file(&h, 0)["localPath"].is_string()).await;
    let row = k.found(&h, OTHER).await;
    until("moved", || k.file(&h, 0)["copying"] == false).await;
    assert_eq!(k.use_it(&h, &row).unwrap_err().1, "kept");
}

/// The very copy it was, taken again: the same person is asked for the same file, so the one retry after our own cut stays. The cut
/// was the pause's, or the choice's own.
#[tokio::test]
async fn the_same_copy_taken_again_keeps_the_one_retry_after_our_cut() {
    for paused in [true, false] {
        let k = Kit::on().await;
        k.fake.script(|s| s.queued = Some(3));
        let h = k.wanted(Mode::Warm).await;
        until("in line", || k.row(&h)["status"] == "queued").await;
        let row = k.found(&h, WHO).await;
        if paused {
            k.net.hold(&h, Some(0), true).unwrap();
        }
        k.fake
            .script(|s| (s.queued, s.no) = (None, Some("refused")));
        k.use_it(&h, &row).unwrap();
        until("waits", || {
            k.fake.count("get") == 2 && k.row(&h)["status"] == "waiting"
        })
        .await;
        k.later(61_000);
        until("failed", || k.row(&h)["status"] == "failed").await;
        assert_eq!(k.fake.count("get"), 3, "paused: {paused}");
    }
}

/// Another copy that could not be taken leaves the file where it was, and the ask that the choice cut still counts.
#[tokio::test]
async fn a_change_of_copy_that_fails_keeps_the_one_retry_at_the_old_source() {
    let k = Kit::on().await;
    k.copy("First.flac");
    k.fake.script(|s| s.queued = Some(3));
    let h = k.wanted(Mode::Warm).await;
    until("in line", || k.row(&h)["status"] == "queued").await;
    let row = k.found(&h, OTHER).await;
    // the old bytes cannot be removed
    let part = k.dir.join("cache").join(&h).join("0.part");
    let _ = std::fs::remove_file(&part);
    std::fs::create_dir(&part).unwrap();
    assert_eq!(k.use_it(&h, &row).unwrap_err().1, "disk");
    std::fs::remove_dir(&part).unwrap();
    k.fake
        .script(|s| (s.queued, s.no) = (None, Some("refused")));
    k.later(61_000);
    until("waits", || {
        k.fake.count("get") == 2 && k.row(&h)["status"] == "waiting"
    })
    .await;
    k.later(61_000);
    until("failed", || k.row(&h)["status"] == "failed").await;
    assert_eq!(k.fake.count("get"), 3);
}

#[tokio::test]
async fn what_is_no_copy_for_the_owner() {
    let k = Kit::on().await;
    k.copy("First.flac");
    let h = k.wanted(Mode::Warm).await;
    k.whole(&h).await;
    // the file is whole a moment before its job has ended, which the item still tells
    until("at rest", || {
        k.net.item_json(&h).unwrap()["state"] == "paused"
    })
    .await;
    let before = k.net.item_json(&h);
    let no = |i: usize, row: &str, limit: u64| {
        let e = k.net.use_copy(&h, i, row, limit).unwrap_err();
        (e.0, e.1)
    };
    let row = k.found(&h, OTHER).await["file"].clone();
    let row = row.as_str().unwrap();
    assert_eq!(no(0, "nf_none", u64::MAX), (404, "unknown"));
    assert_eq!(no(9, row, u64::MAX).0, 404);
    assert_eq!(no(0, row, 1000), (409, "too-large"));
    // a picture is no song
    let v = k.find("cover").await;
    let cover = v["items"][0]["file"].as_str().unwrap();
    assert_eq!(no(0, cover, u64::MAX), (409, "kind"));
    // a handle that a plugin was given is the plugin's
    let plugin = Asker::parse(Some(&random())).unwrap();
    let sid = k.net.search(0, plugin, "friend first".into(), true);
    assert!(sid.is_ok());
    let plugin = Asker::parse(Some(&random())).unwrap();
    let sid = k.net.search(0, plugin, "shared first".into(), true);
    let v = k.all(&sid.unwrap()).await;
    let theirs = v["items"][0]["file"].as_str().unwrap();
    assert_eq!(no(0, theirs, u64::MAX), (404, "unknown"));
    // signed out nobody is asked, and the bytes stay
    k.net.turn(0, false);
    assert_eq!(no(0, row, u64::MAX).0, 404, "its handles are gone");
    assert_eq!(k.net.item_json(&h), before);
}

#[tokio::test]
async fn a_source_that_leaves_in_the_middle_is_followed_by_another_copy() {
    let k = Kit::on().await;
    let theirs = k.copy("01 First.flac");
    k.fake.script(|s| s.breaks = Some(400_000));
    let h = k.wanted(Mode::Warm).await;
    until("broken off", || k.row(&h)["status"] == "waiting").await;
    // what is here is worth another try or two
    some().await;
    assert_eq!(k.fake.count("search"), 1);
    k.leaves(WHO);
    k.fake.script(|s| s.breaks = None);
    k.later(60_000);
    assert!(k.whole(&h).await == theirs);
    let (moved, arrived) = k.net.told();
    let one = &moved[0];
    assert_eq!(
        (&one["h"], &one["i"], &arrived),
        (&json!(h), &json!(0), &json!([]))
    );
    assert_eq!(one.as_object().unwrap().len(), 3, "it names nobody");
    assert!(one["at"].as_u64().unwrap() > 1_000_000_000_000);
    // that one leaves too: who failed before is not asked again
    k.net.drop_cache(&h).unwrap();
    k.leaves(OTHER);
    k.fake.share(WHO, DIR, "01 First.flac", flac(MB, 0));
    k.net.set_mode(&h, Some(0), Mode::Warm, u64::MAX).unwrap();
    until("failed", || k.row(&h)["status"] == "failed").await;
    k.later(3_600_000);
    until("searched", || k.fake.count("search") == 3).await;
    some().await;
    assert_eq!(k.row(&h)["status"], "failed");
}

#[tokio::test]
async fn a_lesser_copy_is_left_to_the_owner() {
    let k = Kit::on().await;
    let h = k.wanted(Mode::Stream).await;
    k.leaves(WHO);
    let mp3 = b"ID3".repeat(1000);
    k.fake.share(OTHER, THERE, "First.mp3", mp3.clone());
    k.net.set_mode(&h, Some(0), Mode::Warm, u64::MAX).unwrap();
    until("failed", || k.row(&h)["status"] == "failed").await;
    until("searched", || k.fake.count("search") == 2).await;
    k.later(120_000);
    some().await;
    assert_eq!(k.fake.count("search"), 2, "once an hour");
    assert_eq!(k.row(&h)["why"], "gone");
    assert_eq!(k.file(&h, 0)["moved"], false);

    let row = k.found(&h, OTHER).await;
    assert_eq!(row["fit"], "lesser");
    k.use_it(&h, &row).unwrap();
    assert!(k.whole(&h).await == mp3);
    let path = k.file(&h, 0)["path"].as_str().unwrap().to_string();
    assert!(path.ends_with("01 First.mp3"), "{path}");
}

#[tokio::test]
async fn nobody_is_asked_without_a_press_or_a_way_out() {
    // no press: nobody said what song it is
    let k = Kit::on().await;
    k.copy("First.flac");
    k.leaves(WHO);
    k.fake.share(WHO, DIR, "01 First.flac", flac(MB, 0));
    k.fake.script(|s| s.no = Some("gone"));
    let (h, _) = k.fetch(Mode::Warm).await;
    until("failed", || k.row(&h)["status"] == "failed").await;
    some().await;
    assert_eq!(k.fake.count("search"), 1);
    let no = k.net.find(Some((h.clone(), 0)), None).unwrap_err();
    assert_eq!((no.0, no.1), (400, "want"));

    // "stop all", then the gate, then turned off
    k.beat.abort();
    let tick = |quiet| {
        let watched = |_: &str, _| false;
        k.net.tick(&Around {
            starved: false,
            quiet,
            limit: u64::MAX,
            watched: &watched,
            own: &Default::default,
        })
    };
    let said = Some(song("First"));
    let v = k.net.find(Some((h.clone(), 0)), said.clone()).unwrap();
    k.all(v["searches"][0]["search"].as_str().unwrap()).await;
    k.net
        .look_for(0, None, Some(song("Nothing")), u64::MAX)
        .await
        .unwrap();
    k.later(3_600_000);
    let had = k.fake.count("search");
    tick(true);
    some().await;
    assert_eq!(k.fake.count("search"), had);
    k.gate.stop(true);
    tick(false);
    some().await;
    assert_eq!(k.net.find(None, said.clone()).unwrap_err().1, "stopped");
    k.gate.stop(false);
    k.net.turn(0, false);
    tick(false);
    some().await;
    assert_eq!(k.net.find(None, said).unwrap_err().1, "off");
    assert_eq!(k.fake.count("search"), had);
    // and with a way out it is
    k.net.turn(0, true);
    tick(false);
    k.state("ready").await;
    tick(false);
    until("asked", || k.fake.count("search") == had + 1).await;
}

#[tokio::test]
async fn what_is_looked_for_is_asked_once_an_hour_until_it_is_there() {
    let mut k = Kit::on().await;
    let new = k
        .net
        .look_for(0, None, Some(song("Late Song")), u64::MAX)
        .await;
    let new = new.unwrap();
    assert_eq!(new["last"], Value::Null);
    until("asked", || k.fake.count("search") == 1).await;
    let same = k
        .net
        .look_for(0, None, Some(song("Late Song")), u64::MAX)
        .await;
    assert_eq!(same.unwrap()["id"], new["id"]);
    let v = k.net.looking(0);
    assert_eq!((&v["max"], &v["every"]), (&json!(LOOKING), &json!(3600)));
    let l = &v["items"][0];
    assert_eq!(l["next"].as_u64(), l["last"].as_u64().map(|t| t + 3600));
    // neither time nor a new start of the bridge makes it more
    k.later(1_000_000);
    k.restart().await;
    some().await;
    assert_eq!(k.fake.count("search"), 1);
    assert_eq!(k.net.looking(0)["items"][0]["id"], new["id"]);

    let late = flac(MB + 5, 42);
    k.fake.share(OTHER, THERE, "Late Song.flac", late.clone());
    k.an_hour_later();
    k.restart().await;
    until("found", || k.net.told().1 != json!([])).await;
    let (moved, arrived) = k.net.told();
    assert_eq!((&moved, &arrived[0]["id"]), (&json!([]), &new["id"]));
    let h = arrived[0]["h"].as_str().unwrap().to_string();
    assert!(k.whole(&h).await == late);
    assert_eq!(k.file(&h, 0)["mode"], "warm");
    assert_eq!(
        k.net.copy_of(&h, 0).unwrap()["want"],
        song("Late Song").to_json()
    );
    let written = || std::fs::read_to_string(k.settings()).unwrap_or_default();
    until("written", || {
        let v = written();
        !v.is_empty() && !v.contains("looking")
    })
    .await;
    k.restart().await;
    assert_eq!(k.net.looking(0)["items"], json!([]));
}

#[tokio::test]
async fn a_file_that_is_looked_for_goes_on_from_there() {
    let mut k = Kit::on().await;
    let h = k.wanted(Mode::Stream).await;
    k.leaves(WHO);
    let l = k
        .net
        .look_for(0, Some((h.clone(), 0)), None, u64::MAX)
        .await;
    assert_eq!(l.unwrap()["h"], h);
    // from the press on it is wanted here, and its own source is asked first
    assert_eq!(k.file(&h, 0)["mode"], "warm");
    until("asked", || k.fake.count("search") == 2).await;
    let theirs = k.copy("First.flac");
    k.an_hour_later();
    k.restart().await;
    until("moved", || k.net.told().0 != json!([])).await;
    assert!(k.whole(&h).await == theirs);
    until("arrived", || k.net.told().1[0]["h"] == h.as_str()).await;
    until("off the list", || k.net.looking(0)["items"] == json!([])).await;
}

/// What came is another file than was listed: it is looked for again, as the file that is there now.
#[tokio::test]
async fn it_leaves_the_list_only_once_it_was_looked_at() {
    let k = Kit::on().await;
    k.copy("Late Song.flac");
    k.fake.script(|s| s.spoil = true);
    k.net
        .look_for(0, None, Some(song("Late Song")), u64::MAX)
        .await
        .unwrap();
    until("found", || k.net.looking(0)["items"][0]["h"].is_string()).await;
    let l = k.net.looking(0)["items"][0].clone();
    let h = l["h"].as_str().unwrap().to_string();
    until("failed", || k.row(&h)["status"] == "failed").await;
    some().await;
    assert_eq!(k.net.looking(0)["items"][0], l);
    assert_eq!(k.net.told().1, json!([]));
    // the same song is the entry that is there, also now that it has a file
    let same = k
        .net
        .look_for(0, None, Some(song("Late Song")), u64::MAX)
        .await;
    assert_eq!(same.unwrap()["id"], l["id"]);
    // and what the owner deletes is not looked for
    k.net.forget(&h, None).unwrap();
    until("off the list", || k.net.looking(0)["items"] == json!([])).await;
    assert_eq!(k.net.told().1, json!([]));
}

/// The last plugin that names the network is gone: what was agreed before is kept, and asks for nothing.
#[tokio::test]
async fn while_it_is_not_searched_neither_the_list_nor_a_lost_file_asks_for_another_copy() {
    let k = Kit::on().await;
    let theirs = k.copy("First.flac");
    let h = k.wanted(Mode::Stream).await;
    let look = k.net.look_for(0, None, Some(song("Late Song")), u64::MAX);
    look.await.unwrap();
    until("asked", || k.fake.count("search") == 2).await;
    k.net.set_search(0, false);
    k.leaves(WHO);
    k.net.set_mode(&h, Some(0), Mode::Warm, u64::MAX).unwrap();
    until("failed", || k.row(&h)["status"] == "failed").await;
    k.net.st().nets[0].who.looking[0].next = 1;
    k.later(7_200_000);
    some().await;
    assert_eq!(k.fake.count("search"), 2);
    assert_eq!(k.file(&h, 0)["moved"], false);
    assert_eq!(k.net.looking(0)["items"].as_array().unwrap().len(), 1);
    // nor is a song noted for later
    let no = k.net.find(Some((h.clone(), 0)), Some(song("Late Song")));
    assert_eq!(no.unwrap_err(), No(409, "no-search", None));
    assert_eq!(k.net.copy_of(&h, 0).unwrap()["want"]["title"], "First");

    k.net.set_search(0, true);
    until("the list", || k.fake.count("search") == 3).await;
    some().await;
    k.later(120_000);
    assert!(k.whole(&h).await == theirs);
    assert_eq!(k.fake.count("search"), 4);
}

/// What is here of a file that is looked for stays until its source failed four times.
#[tokio::test]
async fn one_failure_gives_no_bytes_up_for_a_song_that_is_looked_for() {
    let k = Kit::on().await;
    k.fake.script(|s| s.breaks = Some(400_000));
    let h = k.wanted(Mode::Warm).await;
    until("broken off", || k.row(&h)["status"] == "waiting").await;
    k.copy("First.flac");
    k.net
        .look_for(0, Some((h.clone(), 0)), None, u64::MAX)
        .await
        .unwrap();
    some().await;
    assert_eq!(k.fake.count("search"), 1);
    assert_eq!(k.file(&h, 0)["have"], 400_000);
    assert_eq!(k.net.told().0, json!([]));
    // it leaves for good
    k.leaves(WHO);
    k.fake.script(|s| s.breaks = None);
    k.later(60_000);
    until("moved", || k.net.told().0 != json!([])).await;
}

/// The power went before the deletion of the old copy was on the disk: its bytes never stand behind the new one's.
#[tokio::test]
async fn what_nothing_is_noted_of_is_gone_at_the_next_start() {
    let mut k = Kit::on().await;
    let h = k.wanted(Mode::Stream).await;
    let part = k.dir.join("cache").join(&h).join("0.part");
    std::fs::write(&part, vec![7; MB + 5000]).unwrap();
    k.restart().await;
    assert!(!part.exists());
    k.net.set_mode(&h, Some(0), Mode::Warm, u64::MAX).unwrap();
    assert!(k.whole(&h).await == flac(MB, 0));
    assert_eq!(std::fs::metadata(&part).unwrap().len(), MB as u64);
}

/// One that was paused is not searched for, also when nobody touched it since the start.
#[tokio::test]
async fn a_paused_file_is_looked_for_later() {
    let mut k = Kit::on().await;
    k.fake.script(|s| s.until = Some(300_000));
    let h = k.wanted(Mode::Stream).await;
    let r = k.net.read(&h, 0, 0, true).unwrap();
    until("begun", || k.file(&h, 0)["have"] == 300_000).await;
    k.net.hold(&h, Some(0), true).unwrap();
    drop(r);
    k.net
        .look_for(0, Some((h.clone(), 0)), None, u64::MAX)
        .await
        .unwrap();
    k.restart().await;
    let had = k.fake.count("search");
    some().await;
    assert_eq!(k.fake.count("search"), had);
    k.leaves(WHO);
    k.net.hold(&h, Some(0), false).unwrap();
    until("asked", || k.fake.count("search") == had + 1).await;
}

#[tokio::test]
async fn a_copy_too_large_for_the_cache_is_not_marked_for_later() {
    let k = Kit::on().await;
    k.copy("First.flac");
    let h = k.wanted(Mode::Stream).await;
    let nw = |v: &Value| v["infoHash"] == h.as_str();
    let row = k.found(&h, OTHER).await;
    k.use_it(&h, &row).unwrap();
    // listed it would fit
    let r = k.find("01 first").await;
    let ask = || Ask::Handles {
        who: Asker::default(),
        folder: None,
        files: vec![r["items"][0]["file"].as_str().unwrap().into()],
        count: 1,
        size: MB as u64,
    };
    let no = k.net.make(ask(), Mode::Warm, MB as u64).await;
    assert_eq!(no.unwrap_err().1, "too-large");
    assert_eq!(k.file(&h, 0)["mode"], "stream");
    let v = k.net.make(ask(), Mode::Warm, SIZE as u64).await.unwrap();
    assert!(nw(&v) && k.file(&h, 0)["mode"] == "warm");
}

#[tokio::test]
async fn the_list_of_what_is_looked_for_has_its_limits() {
    let k = Kit::on().await;
    k.beat.abort();
    let look = |t: String| k.net.look_for(0, None, Some(song(&t)), u64::MAX);
    for n in 0..LOOKING {
        look(format!("Song {n}")).await.unwrap();
    }
    assert_eq!(look("One More".into()).await.unwrap_err().1, "too-many");
    assert_eq!(
        look("Song 3".into()).await.unwrap()["want"]["title"],
        "Song 3"
    );
    let id = k.net.looking(0)["items"][3]["id"]
        .as_str()
        .unwrap()
        .to_string();
    k.net.look_no_more(0, &id).await.unwrap();
    assert_eq!(k.net.look_no_more(0, &id).await.unwrap_err().0, 404);
    // the login may be forgotten; what is looked for is not part of it
    k.net.forget_account(0).await.unwrap();
    assert_eq!(
        k.net.looking(0)["items"].as_array().unwrap().len(),
        LOOKING - 1
    );

    // what cannot be written down is not promised, and not asked
    let k = Kit::on().await;
    k.beat.abort();
    k.net
        .look_for(0, None, Some(song("Song")), u64::MAX)
        .await
        .unwrap();
    std::fs::remove_file(k.settings()).unwrap();
    std::fs::create_dir(k.settings()).unwrap();
    let no = k.net.look_for(0, None, Some(song("More")), u64::MAX).await;
    assert_eq!(no.unwrap_err().1, "not-saved");
    assert_eq!(k.net.looking(0)["items"].as_array().unwrap().len(), 1);
    let watched = |_: &str, _| false;
    k.net.tick(&Around {
        starved: k.starved.load(Ordering::Relaxed),
        quiet: false,
        limit: u64::MAX,
        watched: &watched,
        own: &Default::default,
    });
    some().await;
    assert_eq!(k.fake.count("search"), 0);
}

impl Kit {
    /// The page names the song; what others would see of it now.
    fn shared(&self, h: &str) -> Value {
        let v = json!({ h: { "kind": "music", "artist": "Example Artist", "files": { "0": "First" } } });
        let all = parse_names(v.as_object().unwrap()).unwrap();
        let may = |h: &str| Some((self.net.holding(h)?, Own::of([])));
        self.net.share.name(all, may, |_| true).unwrap();
        let v = self.net.share.list(|| self.net.holdings());
        let v = v.page(None, 500).unwrap();
        let mut all = v["items"].as_array().unwrap().iter();
        let row = all.find(|r| r["h"] == h && r["i"] == 0);
        row.unwrap().clone()
    }
}

#[tokio::test]
async fn what_is_left_out_stays_out_wherever_it_goes_on() {
    for when in ["never", "before", "after"] {
        let k = Kit::on().await;
        let theirs = k.copy("First.flac");
        let h = k.wanted(Mode::Warm).await;
        k.whole(&h).await;
        assert_eq!(k.shared(&h)["state"], "shared");
        let set = |share| {
            let t = k.net.holding(&h).unwrap();
            k.net.share.set(&t, Some(0), share).unwrap()
        };
        if when == "before" {
            set(false);
        }
        let is = if when == "never" { "shared" } else { "left" };
        let row = k.found(&h, OTHER).await;
        k.use_it(&h, &row).unwrap();
        assert!(k.whole(&h).await == theirs);
        if when == "after" {
            set(false);
        }
        assert_eq!(k.shared(&h)["state"], is);
        // no name for others is what they call it there
        let own = k.net.named_there(&h);
        for s in [WHO, DIR, "01 First.flac", OTHER, THERE, "First.flac"] {
            assert!(own.contains(s), "{s}");
        }
        // and from there as an item of its own
        let ask = Ask::Handles {
            who: Asker::default(),
            folder: None,
            files: vec![row["file"].as_str().unwrap().into()],
            count: 1,
            size: SIZE as u64,
        };
        let v = k.net.make(ask, Mode::Warm, u64::MAX).await.unwrap();
        let other = v["infoHash"].as_str().unwrap();
        assert_ne!(other, h);
        k.whole(other).await;
        assert_eq!(k.shared(other)["state"], is);
        set(true);
        assert_eq!(k.shared(&h)["state"], "shared", "{when}");
        assert_eq!(k.shared(other)["state"], "shared", "{when}");
    }
}

/// Somebody fetches it while the owner takes another copy: he gets no more, and then the new one under its name.
#[tokio::test]
async fn what_goes_out_ends_when_another_copy_takes_its_place() {
    let k = Kit::on().await;
    let theirs = k.copy("First.flac");
    let h = k.wanted(Mode::Warm).await;
    k.whole(&h).await;
    k.shared(&h);
    let here = super::send_tests::Mine(std::sync::Arc::downgrade(&k.net));
    k.net.sends.open(std::sync::Arc::new(here));
    k.net.set_share(0, true).await.unwrap();
    let shelf = Shelf::new(&k.net, 0);
    let name = "Music\\Example Artist\\Unknown Album\\First.flac";
    let ask = async || {
        let who = Taker {
            name: "one".into(),
            ip: None,
            first: false,
        };
        let t = shelf.ask(who, name.as_bytes()).await?;
        t.send(0).await
    };
    let out = ask().await.unwrap();
    assert_eq!(out.size, MB as u64);
    let row = k.found(&h, OTHER).await;
    assert!(k.net.sends.going(&h));
    k.fake.script(|s| s.until = Some(100_000));
    k.use_it(&h, &row).unwrap();
    assert!(!k.net.sends.going(&h));
    assert_eq!(ask().await.err(), Some(Deny::NotShared), "not whole yet");
    k.fake.script(|s| s.until = None);
    assert!(k.whole(&h).await == theirs);
    drop(out);
    assert_eq!(ask().await.unwrap().size, SIZE as u64);
}

/// What was left out is not on the disk for the new copy: the file stays where it was.
#[tokio::test]
async fn a_mark_that_is_only_in_the_memory_is_not_enough() {
    let k = Kit::on().await;
    let theirs = k.copy("First.flac");
    let h = k.wanted(Mode::Warm).await;
    k.whole(&h).await;
    let t = k.net.holding(&h).unwrap();
    assert_eq!(k.net.share.set(&t, Some(0), false), Ok(true));
    let row = k.found(&h, OTHER).await;
    let at = k.dir.join("data").join("net-left.json");
    std::fs::remove_file(&at).unwrap();
    std::fs::create_dir(&at).unwrap();
    let no = k.use_it(&h, &row).unwrap_err();
    assert_eq!((no.0, no.1), (500, "not-saved"));
    assert_eq!(k.file(&h, 0)["moved"], false);
    std::fs::remove_dir(&at).unwrap();
    k.use_it(&h, &row).unwrap();
    assert!(k.whole(&h).await == theirs);
}

/// A press that comes to nothing fetches nothing.
#[tokio::test]
async fn a_file_is_wanted_here_only_once_it_is_on_the_list() {
    let k = Kit::on().await;
    k.beat.abort();
    let h = k.wanted(Mode::Stream).await;
    let look = |of| k.net.look_for(0, of, Some(song("First")), u64::MAX);
    let mode = || k.file(&h, 0)["mode"].clone();
    for n in 0..LOOKING {
        let l = k
            .net
            .look_for(0, None, Some(song(&format!("Song {n}"))), u64::MAX);
        l.await.unwrap();
    }
    let of = Some((h.clone(), 0));
    assert_eq!(look(of.clone()).await.unwrap_err().1, "too-many");
    assert_eq!(mode(), "stream");
    let id = k.net.looking(0)["items"][0]["id"].clone();
    k.net.look_no_more(0, id.as_str().unwrap()).await.unwrap();
    std::fs::remove_file(k.settings()).unwrap();
    std::fs::create_dir(k.settings()).unwrap();
    // two at once: neither counts on what the other could not write
    let (a, b) = tokio::join!(look(of.clone()), look(of.clone()));
    assert_eq!(
        (a.unwrap_err().1, b.unwrap_err().1),
        ("not-saved", "not-saved")
    );
    assert_eq!(mode(), "stream");
    std::fs::remove_dir(k.settings()).unwrap();
    look(of).await.unwrap();
    assert_eq!(mode(), "warm");
}

/// Nobody can tell whether it is the song that was left out, so the owner says it.
#[tokio::test]
async fn what_was_looked_for_is_shared_only_when_no_song_was_left_out() {
    for (what, is) in [
        ("nothing", "shared"),
        ("artist", "shared"),
        ("song", "left"),
        ("album", "left"),
    ] {
        let k = Kit::on().await;
        let h = k.wanted(Mode::Warm).await;
        k.whole(&h).await;
        let t = k.net.holding(&h).unwrap();
        let share = &k.net.share;
        match what {
            "artist" => _ = share.set_artist("Other Artist", false).unwrap(),
            "song" => _ = share.set(&t, Some(0), false).unwrap(),
            "album" => _ = share.set(&t, None, false).unwrap(),
            _ => {}
        }
        k.net.forget(&h, None).unwrap();
        k.leaves(WHO);
        k.copy("First.flac");
        let l = k.net.look_for(0, None, Some(song("First")), u64::MAX);
        l.await.unwrap();
        until("arrived", || k.net.told().1 != json!([])).await;
        let h = k.net.told().1[0]["h"].as_str().unwrap().to_string();
        assert_eq!(k.shared(&h)["state"], is, "{what}");
        let t = k.net.holding(&h).unwrap();
        k.net.share.set(&t, Some(0), true).unwrap();
        assert_eq!(k.shared(&h)["state"], "shared", "{what}: the owner's word");
    }
}

#[tokio::test]
async fn a_record_keeps_the_copy_and_none_that_was_tampered_with() {
    let k = Kit::on().await;
    k.copy("First.flac");
    let h = k.wanted(Mode::Stream).await;
    let at = k.dir.join("cache").join(&h).join("item.json");
    let read = || serde_json::from_slice::<Value>(&std::fs::read(&at).unwrap()).unwrap();
    until("written", || {
        at.exists() && read()["files"][0]["want"].is_object()
    })
    .await;
    assert!(read()["files"][0].get("copy").is_none());
    assert!(read()["files"][1].get("want").is_none());
    let row = k.found(&h, OTHER).await;
    k.use_it(&h, &row).unwrap();
    let good = read();
    // the id is over what was listed first
    assert_eq!(good["files"][0]["length"], MB);
    assert_eq!(good["files"][0]["copy"]["size"], SIZE);
    let item = Item::parse(good.to_string().as_bytes()).unwrap();
    assert_eq!((item.files[0].length, item.id()), (SIZE as u64, h));
    assert_eq!(item.to_json(), good);
    for (k, bad) in [
        ("folder", json!("a\nb")),
        ("name", json!("a/b.flac")),
        ("name", json!("a\nb.flac")),
        ("source", json!("")),
        ("size", json!(-1)),
        ("size", json!(0)),
        ("raw", json!("xx")),
        ("check", json!("aa")),
        ("net", Value::Null),
    ] {
        let mut v = good.clone();
        v["files"][0]["copy"][k] = bad.clone();
        assert!(
            Item::parse(v.to_string().as_bytes()).is_none(),
            "{k}: {bad}"
        );
    }
    for bad in [json!("true"), Value::Null] {
        let mut v = good.clone();
        v["files"][0]["cut"] = bad.clone();
        assert!(
            Item::parse(v.to_string().as_bytes()).is_none(),
            "cut: {bad}"
        );
    }
    let mut v = good;
    v["files"][0]["want"] = json!({ "artist": "", "title": "x", "q": "low" });
    assert!(Item::parse(v.to_string().as_bytes()).is_none());
}
