// A network that asks nobody to sign in: what makes a name there, and all that does not.

use super::account::{login, Account, Kind};
use super::drivers::example::Example;
use super::handles::Asker;
use super::layer::*;
use super::tests::{beating, some, until, Kit};
use crate::cache::Mode;
use crate::egress::{Gate, Never};
use serde_json::{json, Value};
use std::sync::atomic::Ordering;

pub(super) async fn kit() -> Kit {
    kit_behind(None, true).await
}

async fn kit_behind(gate: Option<Gate>, data: bool) -> Kit {
    let mut k = Kit::new().await;
    k.gate = gate.unwrap_or_else(|| k.gate.clone());
    restart_with(&mut k, data);
    k
}

pub(super) fn restart(k: &mut Kit) {
    restart_with(k, true);
}

fn restart_with(k: &mut Kit, data: bool) {
    k.beat.abort();
    k.net.stop();
    let slot = Slot {
        driver: Example::makes_name(k.fake.addr),
        login: None,
    };
    let places = Places {
        cache: k.dir.join("cache"),
        keep: k.dir.join("keep"),
        data: data.then(|| k.dir.join("data")),
    };
    k.net = Net::new(vec![slot], k.gate.clone(), places).searchable();
    k.beat = beating(&k.net, &k.starved);
}

/// The owner's typed search, on this computer.
async fn first(k: &Kit) -> Result<(), No> {
    k.net.connect_first(0, true, Never::default).await
}

fn now(k: &Kit) -> Value {
    k.net.json()["networks"][0].clone()
}

fn is(k: &Kit, on: bool, state: &str, why: Option<&str>) {
    let v = now(k);
    assert_eq!(
        (&v["on"], &v["state"], &v["why"]),
        (&json!(on), &json!(state), &json!(why))
    );
}

/// The names that said hello, in order.
pub(super) fn names(k: &Kit) -> Vec<String> {
    let all = k.fake.asked.lock().unwrap();
    let hellos = all.iter().filter(|v| v["do"] == "hello");
    hellos.map(|v| v["user"].as_str().unwrap().into()).collect()
}

fn file(k: &Kit) -> Value {
    let b = std::fs::read(k.dir.join("data/net-example.json"));
    b.map_or(Value::Null, |b| {
        serde_json::from_slice(&b).unwrap_or_default()
    })
}

fn no(code: u16, word: &'static str) -> Result<(), No> {
    Err(No(code, word, None))
}

/// So much time goes by in this run; the times of names are on the system's clock.
fn later(k: &Kit, ms: u64) {
    k.net.ahead.fetch_add(ms, Ordering::Relaxed);
}

/// The one file with these words, to its end.
async fn fetch(k: &Kit, words: &str) {
    let r = k.find(words).await;
    let row = &r["items"][0];
    let ask = Ask::Handles {
        who: Asker::default(),
        folder: None,
        files: vec![row["file"].as_str().unwrap().into()],
        count: 1,
        size: row["size"].as_u64().unwrap(),
    };
    let v = k.net.make(ask, Mode::Warm, u64::MAX).await.unwrap();
    let h = v["infoHash"].as_str().unwrap();
    let whole = || {
        let v = k.net.item_json(h).unwrap();
        let all = v["files"].as_array().unwrap();
        all.iter().any(|f| f["complete"] == true)
    };
    until("whole", whole).await;
    some().await;
}

fn own(user: &str) -> Account {
    let facts = Example::makes_name(([127, 0, 0, 1], 9).into());
    let facts = super::driver::Driver::facts(&*facts);
    Account {
        kind: Kind::Own,
        share: false,
        auto: false,
        login: login(facts, user, "a-Test-word-77").ok(),
    }
}

#[tokio::test]
async fn nothing_but_the_owners_search_makes_a_name() {
    let mut k = kit().await;
    is(&k, false, "off", Some("first-use"));
    some().await;
    // a search the bridge makes by itself, a press on "on", on "sign in" and on another device
    let who = Asker::default;
    let got = k.net.search(0, who(), "first".into(), true);
    assert_eq!(got, Err(No(409, "off", None)));
    k.net.turn(0, true);
    is(&k, false, "off", Some("first-use"));
    for own in [true, false] {
        assert_eq!(k.net.sign_in_again(0, own).await, no(409, "off"));
    }
    let other = k.net.connect_first(0, false, Never::default).await;
    assert_eq!(other, no(403, "not-this-computer"));
    restart(&mut k);
    is(&k, false, "off", Some("first-use"));
    some().await;
    assert!(names(&k).is_empty());
    assert_eq!(file(&k)["made"], json!([]));

    first(&k).await.unwrap();
    is(&k, true, "ready", None);
    k.net.search(0, who(), "first".into(), true).unwrap();
    let a = now(&k)["account"].clone();
    assert_eq!((&a["kind"], &a["auto"]), (&json!("kept"), &json!(true)));
    assert_eq!(names(&k), [a["user"].as_str().unwrap()]);
    assert_eq!(now(&k)["share"]["on"], false);
    until("written", || file(&k)["account"]["user"] == a["user"]).await;
    assert_eq!(file(&k)["account"]["share"], false);

    // the same name after a start, as with any login that was taken
    restart(&mut k);
    k.state("ready").await;
    first(&k).await.unwrap();
    assert_eq!(names(&k).len(), 2);
    assert_eq!(names(&k)[0], names(&k)[1]);
}

#[tokio::test]
async fn it_is_on_the_disk_before_it_is_sent_and_waits_for_a_search_after_a_crash() {
    let mut k = kit().await;
    k.fake.script(|s| s.never_answers = true);
    let net = k.net.clone();
    let asks = tokio::spawn(async move { net.connect_first(0, true, Never::default).await });
    until("sent", || names(&k).len() == 1).await;
    let v = file(&k);
    assert_eq!(v["next"][0]["user"], names(&k)[0].as_str());
    assert_eq!(
        (&v["next"][0]["share"], &v["next"][0]["auto"]),
        (&json!(false), &json!(true))
    );
    asks.abort();
    k.fake.script(|s| s.never_answers = false);
    restart(&mut k);
    is(&k, false, "off", Some("first-use"));
    some().await;
    assert_eq!(names(&k).len(), 1, "not at a start");
    first(&k).await.unwrap();
    is(&k, true, "ready", None);
    assert_eq!(names(&k)[0], names(&k)[1]);
    assert_eq!(file(&k)["made"].as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn a_name_that_cannot_be_written_is_never_sent() {
    let k = kit().await;
    let data = k.dir.join("data");
    std::fs::remove_dir_all(&data).unwrap();
    std::fs::write(&data, "in the way").unwrap();
    assert_eq!(first(&k).await, no(500, "not-saved"));
    some().await;
    is(&k, false, "off", Some("first-use"));
    assert_eq!(now(&k)["account"], Value::Null);
    assert!(names(&k).is_empty());
    // none of these uses up the hour's three
    for _ in 0..3 {
        assert_eq!(first(&k).await, no(500, "not-saved"));
    }
    std::fs::remove_file(&data).unwrap();
    std::fs::create_dir_all(&data).unwrap();
    first(&k).await.unwrap();
    is(&k, true, "ready", None);
}

#[tokio::test]
async fn two_browsers_make_one_name() {
    let k = kit().await;
    let (a, b, c) = tokio::join!(first(&k), first(&k), first(&k));
    assert_eq!((a, b, c), (Ok(()), Ok(()), Ok(())));
    is(&k, true, "ready", None);
    assert_eq!(names(&k).len(), 1);
}

#[tokio::test]
async fn while_the_gate_is_closed_or_unsure_there_is_no_name() {
    let k = kit_behind(Some(Gate::unasked()), true).await;
    assert_eq!(first(&k).await, no(409, "choose"));
    k.gate.stop(true);
    assert_eq!(first(&k).await, no(409, "stopped"));
    is(&k, false, "off", Some("first-use"));
    assert_eq!(file(&k), Value::Null);
    k.gate.stop(false);
    some().await;
    assert!(names(&k).is_empty(), "the gate that opens starts nothing");
    first(&k).await.unwrap();
    assert_eq!(names(&k).len(), 1);
}

#[tokio::test]
async fn an_unsure_gate_is_waited_for_and_no_longer_than_five_seconds() {
    let d = super::tests::folder();
    let place = crate::egress::Place {
        dir: Some(d.clone()),
        mine: true,
    };
    let k = kit_behind(Some(Gate::vpn_set(place)), true).await;
    assert_eq!(k.gate.why(), Some("starting"));
    let from = std::time::Instant::now();
    assert_eq!(first(&k).await, no(409, "starting"));
    assert!((4..9).contains(&from.elapsed().as_secs()));
    // what comes meanwhile is said at once; a hold that was tied needs a restart to go straight out
    let from = std::time::Instant::now();
    let (asked, _) = tokio::join!(first(&k), async {
        some().await;
        k.gate.stop(true);
    });
    assert_eq!(asked, no(409, "stopped"));
    assert!(from.elapsed().as_secs() < 4);
    is(&k, false, "off", Some("first-use"));
    assert!(names(&k).is_empty());
    let _ = std::fs::remove_dir_all(d);
}

#[tokio::test]
async fn one_that_somebody_has_is_made_anew_three_times_at_most() {
    let mut k = kit().await;
    k.fake.script(|s| s.no_hello = Some(("taken", 3)));
    let net = k.net.clone();
    let asks = tokio::spawn(async move { net.connect_first(0, true, Never::default).await });
    for n in 1..=3 {
        until("sent", || names(&k).len() == n).await;
        some().await;
        assert_eq!(names(&k).len(), n, "not at once");
        if n < 3 {
            is(&k, true, "connecting", None);
            // a press hurries nothing
            k.net.sign_in_again(0, false).await.unwrap();
        }
        later(&k, 121_000);
    }
    k.state("refused").await;
    is(&k, true, "refused", Some("no-name"));
    asks.await.unwrap().unwrap();
    let all: std::collections::HashSet<_> = names(&k).into_iter().collect();
    assert_eq!(all.len(), 3);
    // the hour's three are used up, also after a start and when it is turned off and on
    let limit = |r: Result<(), No>| {
        let No(code, word, at) = r.unwrap_err();
        assert_eq!((code, word), (429, "too-many-names"));
        assert!(at.is_some_and(|s| s > 3000 && s <= 3600));
    };
    limit(first(&k).await);
    until("written", || {
        file(&k)["made"].as_array().map(Vec::len) == Some(3)
    })
    .await;
    restart(&mut k);
    limit(first(&k).await);
    k.net.turn(0, false);
    k.net.turn(0, true);
    limit(first(&k).await);
    some().await;
    assert_eq!(names(&k).len(), 3);
}

#[tokio::test]
async fn one_that_was_somebody_elses_after_a_while_is_made_anew() {
    let mut k = kit().await;
    first(&k).await.unwrap();
    is(&k, true, "ready", None);
    until("written", || file(&k)["account"].is_object()).await;
    k.fake.script(|s| s.no_hello = Some(("taken", 1)));
    restart(&mut k);
    until("sent", || names(&k).len() == 2).await;
    some().await;
    is(&k, true, "connecting", None);
    assert_eq!(names(&k).len(), 2, "not at once");
    later(&k, 16_000);
    k.state("ready").await;
    let all = names(&k);
    assert!(all.len() == 3 && all[0] == all[1] && all[1] != all[2]);
    until("written", || file(&k)["account"]["user"] == all[2]).await;
    assert_eq!(file(&k)["made"].as_array().unwrap().len(), 2, "it counts");
}

#[tokio::test]
async fn a_form_they_do_not_take_is_like_a_name_that_somebody_has() {
    let k = kit().await;
    k.fake.script(|s| s.no_hello = Some(("bad-name", 1)));
    let net = k.net.clone();
    let asks = tokio::spawn(async move { net.connect_first(0, true, Never::default).await });
    until("sent", || names(&k).len() == 1).await;
    some().await;
    later(&k, 16_000);
    asks.await.unwrap().unwrap();
    is(&k, true, "ready", None);
    assert_ne!(names(&k)[0], names(&k)[1]);
}

#[tokio::test]
async fn after_a_ban_there_is_never_another_name() {
    let mut k = kit().await;
    k.fake.script(|s| s.no_hello = Some(("refused", 1)));
    first(&k).await.unwrap();
    is(&k, true, "refused", Some("denied"));
    until("written", || file(&k)["first"]["name"] == "denied").await;
    assert_eq!(file(&k)["next"], json!([]));

    let again = async |k: &Kit| {
        let _ = first(k).await;
        some().await;
        later(k, 7_200_000);
        some().await;
        assert_eq!(names(k).len(), 1);
    };
    again(&k).await;
    restart(&mut k);
    is(&k, true, "refused", Some("denied"));
    again(&k).await;
    k.net.turn(0, false);
    is(&k, false, "off", None);
    assert_eq!(first(&k).await, no(409, "off"));
    k.net.turn(0, true);
    again(&k).await;
    is(&k, true, "refused", Some("denied"));
    // its last plugin leaves and one comes back
    k.net.set_search(0, false);
    restart(&mut k);
    k.net.set_search(0, true);
    again(&k).await;
    is(&k, true, "refused", Some("denied"));
    k.net.forget_account(0).await.unwrap();
    restart(&mut k);
    k.net.turn(0, true);
    again(&k).await;
    // an account of the owner's is another matter
    k.net
        .sign_in_as(0, own("example-name"), false, Never::default)
        .await
        .unwrap();
    k.state("ready").await;
}

#[tokio::test]
async fn one_that_was_taken_once_is_replaced_for_nothing_but_its_password() {
    let mut k = kit().await;
    first(&k).await.unwrap();
    until("written", || file(&k)["first"]["name"] == "done").await;
    k.fake.script(|s| s.no_hello = Some(("banned", 9)));
    restart(&mut k);
    k.state("refused").await;
    is(&k, true, "refused", Some("denied"));
    first(&k).await.unwrap();
    later(&k, 7_200_000);
    some().await;
    let all = names(&k);
    assert!(all.iter().all(|n| *n == all[0]), "{}", all.len());
    // nor made again after it was forgotten
    k.fake.script(|s| s.no_hello = None);
    restart(&mut k);
    k.state("ready").await;
    let all = names(&k);
    k.net.forget_account(0).await.unwrap();
    is(&k, false, "off", None);
    k.net.turn(0, true);
    is(&k, true, "signed-out", None);
    first(&k).await.unwrap();
    restart(&mut k);
    first(&k).await.unwrap();
    is(&k, true, "signed-out", None);
    assert_eq!(names(&k).len(), all.len());
}

#[tokio::test]
async fn signed_in_elsewhere_makes_no_other() {
    let k = kit().await;
    k.fake.script(|s| s.no_hello = Some(("elsewhere", 1)));
    first(&k).await.unwrap();
    is(&k, true, "refused", Some("elsewhere"));
    first(&k).await.unwrap();
    some().await;
    assert_eq!(names(&k).len(), 1);
}

#[tokio::test]
async fn its_last_plugin_leaves_and_nothing_is_disconnected() {
    let mut k = kit().await;
    first(&k).await.unwrap();
    let who = Asker::default;
    let sid = k.net.search(0, who(), "first".into(), true).unwrap();
    k.net.set_search(0, false);
    is(&k, true, "ready", None);
    let now_ = std::time::Duration::ZERO;
    let r = k.net.results(&sid, 0, 10, now_).await.unwrap();
    assert_eq!(r["done"], true, "what was being asked ends");
    let got = k.net.search(0, who(), "first".into(), true);
    assert_eq!(got, Err(No(409, "no-search", None)));
    some().await;
    assert_eq!(names(&k).len(), 1);
    assert!(k.fake.count("search") < 2);
    assert_eq!(file(&k)["search"], Value::Null);
    // signed in at the next start as before, by whatever the owner used it for
    restart(&mut k);
    k.state("ready").await;
    assert_eq!(names(&k)[0], names(&k)[1]);

    // the owner's "off" outlasts a plugin that leaves and comes
    k.net.turn(0, false);
    for yes in [false, true] {
        k.net.set_search(0, yes);
        is(&k, false, "off", None);
        assert_eq!(first(&k).await, no(409, "off"));
    }
    restart(&mut k);
    assert_eq!(first(&k).await, no(409, "off"));
    assert_eq!(names(&k).len(), 2);
}

/// Another press than a search needs no plugin.
#[tokio::test]
async fn without_a_plugin_nothing_is_searched_and_a_press_connects_all_the_same() {
    let k = kit().await;
    k.net.set_search(0, false);
    let song =
        json!({ "artist": "Example Artist", "title": "Late Song", "duration": 10, "q": "full" });
    let song = || super::again::Want::parse(&song);
    let none = Some(No::new(409, "no-search"));
    for on in [false, true] {
        if on {
            first(&k).await.unwrap();
        }
        assert_eq!(k.net.may_ask(0, "first").err(), none);
        let got = k.net.search(0, Asker::default(), "first".into(), true);
        assert_eq!(got.err(), none);
        assert_eq!(k.net.find(None, song()).err(), none);
        assert_eq!(k.net.look_for(0, None, song(), u64::MAX).await.err(), none);
        some().await;
        assert_eq!(names(&k).len(), usize::from(on));
    }
    is(&k, true, "ready", None);
    assert_eq!(k.fake.count("search"), 0);
}

#[tokio::test]
async fn the_word_that_it_is_searched_lasts() {
    let k = kit().await;
    // the kit says it in the memory alone
    k.net.set_search(0, false);
    k.net.set_search(0, true);
    assert_eq!(file(&k)["search"], true);
    let dir = k.dir.join("data");
    let read = || {
        let f = Example::makes_name(k.fake.addr);
        super::settings::load(&dir, super::driver::Driver::facts(&*f)).who
    };
    let who = read();
    assert!(who.search && who.first.waits, "and it still waits");
    k.net.forget_account(0).await.unwrap();
    assert!(read().search);
    k.net.set_search(0, false);
    assert!(!read().search);
}

#[tokio::test]
async fn turned_off_before_the_first_search_it_stays_off() {
    let mut k = kit().await;
    k.net.turn(0, false);
    for _ in 0..2 {
        is(&k, false, "off", None);
        assert_eq!(first(&k).await, no(409, "off"));
        restart(&mut k);
    }
    assert!(names(&k).is_empty());
}

#[tokio::test]
async fn a_record_that_makes_no_sense_is_off_also_at_the_start_after() {
    let mut k = kit().await;
    std::fs::write(k.dir.join("data/net-example.json"), "{").unwrap();
    for _ in 0..2 {
        restart(&mut k);
        is(&k, false, "off", None);
        assert_eq!(first(&k).await, no(409, "off"));
    }
    assert!(names(&k).is_empty());
}

#[tokio::test]
async fn where_nothing_lasts_nothing_is_made() {
    let k = kit_behind(None, false).await;
    is(&k, false, "off", Some("not-kept"));
    first(&k).await.unwrap();
    k.net.turn(0, true);
    is(&k, true, "signed-out", None);
    first(&k).await.unwrap();
    some().await;
    assert!(names(&k).is_empty());
    k.net
        .sign_in_as(0, own("example-name"), false, Never::default)
        .await
        .unwrap();
    k.state("ready").await;
}

#[tokio::test]
async fn the_first_song_is_told_once() {
    let mut k = kit().await;
    first(&k).await.unwrap();
    let picture = [0xff, 0xd8, 0xff, 0xe0].repeat(500);
    k.fake
        .share("example-other", "Pictures", "Art.jpg", picture);
    for (words, song) in [("art.jpg", false), ("second", true)] {
        fetch(&k, words).await;
        assert_eq!(now(&k)["first"], song, "{words}");
    }
    until("written", || file(&k)["first"]["asked"] == "due").await;
    restart(&mut k);
    assert_eq!(now(&k)["first"], true);
    // who shares already need not be told
    k.net.set_share(0, true).await.unwrap();
    assert_eq!(now(&k)["first"], false);
    k.net.set_share(0, false).await.unwrap();
    k.net.was_asked(0);
    assert_eq!(now(&k)["first"], false);
    until("written", || file(&k)["first"]["asked"] == "yes").await;
    restart(&mut k);
    assert_eq!(now(&k)["first"], false);
}

#[tokio::test]
async fn an_account_of_the_owner_is_not_told() {
    let k = kit().await;
    k.net
        .sign_in_as(0, own("example-name"), false, Never::default)
        .await
        .unwrap();
    k.state("ready").await;
    fetch(&k, "second").await;
    assert_eq!(now(&k)["first"], false);
    assert_eq!(now(&k)["account"]["auto"], Value::Null);
}

#[tokio::test]
async fn any_other_network_is_as_before() {
    let k = Kit::new().await;
    let facts = &k.net.drivers()["drivers"][0];
    assert_eq!(facts["makesName"], false);
    k.net.connect_first(0, true, Never::default).await.unwrap();
    k.net.set_search(0, false);
    is(&k, false, "off", None);
    some().await;
    assert!(names(&k).is_empty());
    let shelf = super::drivers::shelf::Shelf::new(k.fake.addr);
    assert!(!super::driver::Driver::facts(&*shelf).makes_name);
}

#[tokio::test]
async fn what_the_bridge_looks_for_by_itself_makes_no_name() {
    let mut k = kit().await;
    let song =
        json!({ "artist": "Example Artist", "title": "Late Song", "duration": 10, "q": "full" });
    let song = super::again::Want::parse(&song);
    let _ = k.net.look_for(0, None, song, u64::MAX).await;
    for _ in 0..3 {
        later(&k, 3_700_000);
        some().await;
    }
    is(&k, false, "off", Some("first-use"));
    restart(&mut k);
    later(&k, 3_700_000);
    some().await;
    is(&k, false, "off", Some("first-use"));
    assert!(names(&k).is_empty());
    // forgetting the login leaves what is looked for
    let n = |k: &Kit| k.net.looking(0)["items"].as_array().unwrap().len();
    let was = n(&k);
    k.net.forget_account(0).await.unwrap();
    assert_eq!(n(&k), was);
}

/// The record is there and cannot be read, neither at the start nor when the network is turned on.
pub(super) async fn read_late(record: Value) -> Kit {
    let mut k = kit().await;
    let p = k.dir.join("data/net-example.json");
    std::fs::write(&p, record.to_string()).unwrap();
    let held = super::account_tests::unreadable(&p);
    restart(&mut k);
    is(&k, false, "off", None);
    k.net.turn(0, true);
    assert_eq!(first(&k).await, no(500, "not-saved"));
    some().await;
    assert!(names(&k).is_empty());
    drop(held);
    k
}

#[tokio::test]
async fn a_ban_in_a_record_that_is_read_late_counts() {
    let said = json!({ "waits": false, "name": "denied", "asked": "no" });
    let k = read_late(
        json!({ "v": 1, "on": false, "account": null, "next": [], "made": [], "first": said }),
    )
    .await;
    first(&k).await.unwrap();
    is(&k, true, "refused", Some("denied"));
    some().await;
    assert!(names(&k).is_empty());
}

#[tokio::test]
async fn an_account_in_a_record_that_is_read_late_is_the_one_used() {
    let a =
        json!({ "kind": "own", "share": false, "user": "example-name", "pass": "a-Test-word-77" });
    let k = read_late(json!({ "v": 1, "on": false, "account": a, "next": [], "made": [] })).await;
    first(&k).await.unwrap();
    is(&k, true, "ready", None);
    assert_eq!(names(&k), ["example-name"]);
    assert_eq!(file(&k)["account"]["user"], "example-name");
}

#[tokio::test]
async fn after_forget_none_is_made_whoever_made_the_login() {
    // typed
    let mut k = kit().await;
    k.net
        .sign_in_as(0, own("example-name"), false, Never::default)
        .await
        .unwrap();
    k.state("ready").await;
    // between two names
    let b = kit().await;
    b.fake.script(|s| s.no_hello = Some(("taken", 1)));
    let net = b.net.clone();
    let asks = tokio::spawn(async move { net.connect_first(0, true, Never::default).await });
    until("sent", || names(&b).len() == 1).await;
    some().await;
    for k in [&k, &b] {
        k.net.forget_account(0).await.unwrap();
        k.net.turn(0, true);
        let _ = first(k).await;
        later(k, 200_000);
        some().await;
        is(k, true, "signed-out", None);
        assert_eq!(names(k).len(), 1);
    }
    let _ = asks.await.unwrap();
    restart(&mut k);
    let _ = first(&k).await;
    is(&k, true, "signed-out", None);
    assert_eq!(names(&k).len(), 1);
}

#[tokio::test]
async fn a_gate_that_shuts_between_two_names_leaves_the_next_to_a_search() {
    let k = kit().await;
    k.fake.script(|s| s.no_hello = Some(("taken", 1)));
    let net = k.net.clone();
    let asks = tokio::spawn(async move { net.connect_first(0, true, Never::default).await });
    until("sent", || names(&k).len() == 1).await;
    some().await;
    k.gate.stop(true);
    until("waits", || now(&k)["why"] == "first-use").await;
    assert_eq!(asks.await.unwrap(), no(409, "stopped"));
    k.gate.stop(false);
    later(&k, 7_200_000);
    some().await;
    assert_eq!(names(&k).len(), 1);
    is(&k, false, "off", Some("first-use"));
    first(&k).await.unwrap();
    is(&k, true, "ready", None);
    assert_eq!(names(&k).len(), 2);
}

#[tokio::test]
async fn after_three_silences_a_search_tries_the_same_login() {
    let k = kit().await;
    k.fake.script(|s| s.never_answers = true);
    let net = k.net.clone();
    let asks = tokio::spawn(async move { net.connect_first(0, true, Never::default).await });
    for n in 1..=3 {
        until("sent", || names(&k).len() == n).await;
        later(&k, 31_000);
        // it looks twice a second; then over the wait for the next try
        tokio::time::sleep(std::time::Duration::from_secs(2)).await;
        later(&k, 301_000);
    }
    k.state("refused").await;
    is(&k, true, "refused", Some("silent"));
    asks.await.unwrap().unwrap();
    k.fake.script(|s| s.never_answers = false);
    first(&k).await.unwrap();
    is(&k, true, "ready", None);
    let all = names(&k);
    assert!(all.len() == 4 && all.iter().all(|n| *n == all[0]));
}

#[tokio::test]
async fn an_answer_about_sharing_is_no_record_of_another_network() {
    let k = Kit::on().await;
    k.net.was_asked(0);
    k.net.turn(0, false);
    until("written", || file(&k)["on"] == false).await;
    assert_eq!(file(&k)["first"], Value::Null);
}

#[tokio::test]
async fn a_name_whose_write_failed_as_the_gate_shut_is_written_before_it_is_sent() {
    let k = kit().await;
    k.fake.script(|s| s.no_hello = Some(("taken", 1)));
    let net = k.net.clone();
    let asks = tokio::spawn(async move { net.connect_first(0, true, Never::default).await });
    until("sent", || names(&k).len() == 1).await;
    until("refused", || now(&k)["account"]["user"] == Value::Null).await;
    some().await;
    // the next name is made, and its write waits and then fails
    let go = k.net.hold_saves(0);
    let (data, aside) = (k.dir.join("data"), k.dir.join("aside"));
    std::fs::rename(&data, &aside).unwrap();
    std::fs::write(&data, "in the way").unwrap();
    later(&k, 16_000);
    until("made", || now(&k)["account"]["user"].is_string()).await;
    k.gate.stop(true);
    until("waits", || now(&k)["why"] == "first-use").await;
    drop(go);
    assert_eq!(asks.await.unwrap(), no(409, "stopped"));
    k.gate.stop(false);
    let made = now(&k)["account"]["user"].clone();
    assert!(made.is_string());

    assert_eq!(first(&k).await, no(500, "not-saved"));
    some().await;
    is(&k, false, "off", Some("first-use"));
    assert_eq!(names(&k).len(), 1);
    std::fs::remove_file(&data).unwrap();
    std::fs::rename(&aside, &data).unwrap();
    k.fake.script(|s| s.never_answers = true);
    let net = k.net.clone();
    let asks = tokio::spawn(async move { net.connect_first(0, true, Never::default).await });
    until("sent", || names(&k).len() == 2).await;
    assert_eq!(file(&k)["next"][0]["user"], made);
    assert_eq!(names(&k)[1], made.as_str().unwrap());
    asks.abort();
}

#[tokio::test]
async fn a_gate_that_shuts_for_a_moment_is_not_the_owners_off() {
    let k = kit().await;
    k.fake.script(|s| s.never_answers = true);
    let net = k.net.clone();
    let asks = tokio::spawn(async move { net.connect_first(0, true, Never::default).await });
    until("sent", || names(&k).len() == 1).await;
    k.gate.stop(true);
    // looked at more often than the search looks
    while now(&k)["why"] != "first-use" {
        tokio::time::sleep(std::time::Duration::from_millis(2)).await;
    }
    k.gate.stop(false);
    assert_eq!(asks.await.unwrap(), no(409, "stopped"));
}

/// The page's word is newer than a record that is read late, whoever reads it.
#[tokio::test]
async fn that_it_is_searched_no_more_is_written_over_a_record_read_late() {
    for before in [false, true] {
        let k = read_late(
            json!({ "v": 1, "on": false, "account": null, "next": [], "made": [], "search": true }),
        )
        .await;
        // as after a start: the kit alone says yes
        k.net.st().nets[0].who.search = false;
        if before {
            assert!(k.net.read_late(0));
        }
        assert_eq!(file(&k)["search"], true);
        k.net.set_search(0, false);
        assert_eq!(file(&k)["v"], 1);
        assert_eq!(file(&k)["search"], Value::Null);
    }
}

/// Behind the owner's proxy a login waits for a look at it. One that never went out is none of the hour's three.
#[tokio::test]
async fn a_name_that_the_proxy_kept_back_gives_its_time_back() {
    use crate::egress::testkit::{FakeProxy, Manners};
    let mut k = kit().await;
    let p = FakeProxy::start(Manners {
        leads_to: Some(k.fake.addr),
        ..Manners::default()
    })
    .await;
    k.gate = Gate::behind(p.addr, None, &crate::settings::Settings::default());
    restart(&mut k);
    for word in ["unchecked", "stopped", "unchecked", "stopped"] {
        k.gate.told_fresh(p.addr, false);
        let net = k.net.clone();
        let asks = tokio::spawn(async move { net.connect_first(0, true, Never::default).await });
        until("written", || file(&k)["next"][0]["user"].is_string()).await;
        assert_eq!(file(&k)["made"].as_array().unwrap().len(), 1);
        some().await;
        assert!(!asks.is_finished());
        match word {
            "unchecked" => later(&k, 45_000),
            _ => k.gate.told(crate::egress::ProxyNow::Down),
        }
        assert_eq!(asks.await.unwrap(), no(409, word));
        is(&k, false, "off", Some("first-use"));
        assert_eq!(now(&k)["account"], Value::Null);
        assert_eq!(file(&k)["made"], json!([]));
    }
    assert!(names(&k).is_empty());
    k.gate.told_fresh(p.addr, true);
    first(&k).await.unwrap();
    is(&k, true, "ready", None);
    assert_eq!(names(&k).len(), 1);
}

/// Any other login goes on by the next way. One the bridge made and nobody took yet waits for the owner.
#[tokio::test]
async fn a_name_nobody_took_does_not_go_another_way_by_itself() {
    let mut k = kit().await;
    let gate = k.gate.clone();
    let flap = || {
        gate.stop(true);
        gate.stop(false);
    };
    k.fake.script(|s| s.never_answers = true);
    let net = k.net.clone();
    let asks = tokio::spawn(async move { net.connect_first(0, true, Never::default).await });
    until("sent", || names(&k).len() == 1).await;
    // before anybody looked
    flap();
    assert_eq!(asks.await.unwrap(), no(409, "stopped"));
    some().await;
    is(&k, false, "off", Some("first-use"));
    assert_eq!(names(&k).len(), 1);

    // pressed right after the way changed: it goes by the new one
    k.fake
        .script(|s| (s.never_answers, s.no_hello) = (false, Some(("home", 1))));
    // the next look comes only after the press
    k.beat.abort();
    flap();
    let mut beat = None;
    let (went, ()) = tokio::join!(first(&k), async {
        until("pressed", || now(&k)["on"] == true).await;
        beat = Some(beating(&k.net, &k.starved));
    });
    k.beat = beat.unwrap();
    went.unwrap();
    is(&k, true, "refused", Some("home"));
    flap();
    until("waits", || now(&k)["why"] == "first-use").await;
    some().await;
    assert_eq!(names(&k).len(), 2);
    first(&k).await.unwrap();
    is(&k, true, "ready", None);
    let all = names(&k);
    assert!(all.len() == 3 && all.iter().all(|n| *n == all[0]));
}
