// The layer behind the owner's proxy and under a VPN hold: all of it goes there, stops with it and comes back with it.

use super::account::{Account, Kind};
use super::driver::Login;
use super::layer::No;
use super::tests::*;
use crate::cache::Mode;
use crate::egress::testkit::{FakeProxy, Heard, Manners};
use crate::egress::{By, Gate, Never, ProxyNow};
use crate::settings::Settings;
use crate::testnet::Fake;
use serde_json::Value;
use std::net::SocketAddr;

const LOGIN: (&str, &str) = ("Nn-user-6", "Nn-pass-6");

/// Nobody listens there: whoever reaches the server came through the proxy.
fn nowhere() -> SocketAddr {
    ([127, 0, 0, 1], 9).into()
}

async fn behind(there: bool) -> (Kit, FakeProxy) {
    let fake = Fake::start().await;
    let p = FakeProxy::start(Manners {
        login: Some(LOGIN),
        leads_to: there.then_some(fake.addr),
        ..Manners::default()
    })
    .await;
    let gate = Gate::behind(p.addr, Some(LOGIN), &Settings::default());
    (Kit::by(fake, nowhere(), gate), p)
}

fn asked(p: &FakeProxy) -> usize {
    let to = |h: &&Heard| matches!(h, Heard::ToAddr(1, a) if *a == nowhere());
    p.heard().iter().filter(to).count()
}

fn how(k: &Kit) -> (Value, Value, Value) {
    let n = k.net.json()["networks"][0].clone();
    (n["state"].clone(), n["why"].clone(), n["via"].clone())
}

#[tokio::test]
async fn through_the_owners_proxy_and_never_beside_it() {
    let (k, p) = behind(true).await;
    assert!(!k.net.wants_out());
    k.net.turn(0, true);
    k.state("ready").await;
    assert_eq!(how(&k).2, "proxy");
    k.fake.script(|s| s.until = Some(200_000));
    let (h, _) = k.fetch(Mode::Warm).await;
    until("some", || k.file(&h, 0)["have"] == 200_000).await;
    // the sign-in, the search and the file
    assert!(asked(&p) >= 3);
    k.gate.told(ProxyNow::Down);
    k.state("stopped").await;
    assert_eq!(how(&k), ("stopped".into(), "gate".into(), "closed".into()));
    // else nobody would look whether the proxy is back
    assert!(k.net.wants_out());
    let watch: String = include_str!("../egress/proxied.rs")
        .split_whitespace()
        .collect();
    assert!(watch.contains("letany=any||app.net.wants_out();"));
    let (n, m) = (asked(&p), k.fake.asked.lock().unwrap().len());
    k.fake.script(|s| s.until = None);
    k.later(3_600_000);
    some().await;
    assert_eq!((asked(&p), k.fake.asked.lock().unwrap().len()), (n, m));
    assert_eq!(k.file(&h, 0)["have"], 200_000);
    k.gate.told(ProxyNow::Ok(p.addr));
    k.state("ready").await;
    until("whole", || k.file(&h, 0)["complete"] == true).await;
    assert_eq!(k.fake.count("hello"), 2);
}

/// The proxy is there and leads nowhere: its error waits as a server's does, and is no closed gate.
#[tokio::test]
async fn a_proxy_that_leads_nowhere_is_not_asked_without_a_pause() {
    let (k, p) = behind(false).await;
    k.net.turn(0, true);
    until("tried", || how(&k).1 == "server").await;
    assert_eq!(how(&k).0, "connecting");
    some().await;
    assert_eq!(asked(&p), 1);
}

#[tokio::test]
async fn a_proxy_that_a_plugin_found_gets_no_login() {
    let fake = Fake::start().await;
    let at = "8.8.8.8:1080".parse().unwrap();
    let by = By::Plugin("some.plugin".into());
    let gate = Gate::behind_by(by, at, None, &Settings::default());
    let server = fake.addr;
    let k = Kit::by(fake, server, gate);
    k.net.turn(0, true);
    some().await;
    let want = ("stopped".into(), "plugin-proxy".into(), "proxy".into());
    assert_eq!(how(&k), want);
    assert!(!k.net.wants_out(), "it is not looked at for a network");
    assert!(k.fake.asked.lock().unwrap().is_empty());
}

#[cfg(any(windows, target_os = "linux", target_os = "macos"))]
#[tokio::test]
async fn under_a_vpn_hold_it_works_and_stops_with_it() {
    let fake = Fake::start().await;
    let server = fake.addr;
    let k = Kit::by(fake, server, Gate::tied_here());
    k.net.turn(0, true);
    k.state("ready").await;
    assert_eq!(how(&k).2, "vpn");
    let (h, _) = k.fetch(Mode::Warm).await;
    until("whole", || k.file(&h, 0)["complete"] == true).await;
    let n = k.fake.asked.lock().unwrap().len();
    k.gate.stop(true);
    k.state("stopped").await;
    k.later(3_600_000);
    some().await;
    assert_eq!(k.fake.asked.lock().unwrap().len(), n);
}

/// Closed and open again before anybody looked: a sign-in belongs to one way all the same.
#[tokio::test]
async fn another_way_signs_in_anew_and_not_without_a_pause() {
    let k = Kit::on().await;
    let flap = || {
        k.gate.stop(true);
        k.gate.stop(false);
    };
    flap();
    until("again", || k.fake.count("hello") == 2).await;
    k.state("ready").await;
    // nobody pressed for that one, so the next waits, and the one after it longer
    for (secs, n) in [(15, 3), (60, 4), (300, 5)] {
        flap();
        some().await;
        flap();
        some().await;
        assert_eq!(k.fake.count("hello"), n - 1);
        assert_eq!(how(&k).0, "connecting");
        assert!(k.net.json()["networks"][0]["retryAt"].is_u64());
        k.later(secs * 1000);
        until("again", || k.fake.count("hello") == n).await;
        k.state("ready").await;
    }
    // the owner does not wait
    flap();
    some().await;
    assert_eq!(k.fake.count("hello"), 5);
    k.net.sign_in_again(0, true).await.unwrap();
    k.state("ready").await;
    assert_eq!(k.fake.count("hello"), 6);
    // also one that waits for its next try, which would be in 15 s
    k.fake.script(|s| s.no_hello = Some(("full", 1)));
    flap();
    until("full", || how(&k).1 == "full").await;
    k.net.at_once(0);
    k.state("ready").await;
    // long after the last one there is no pause left
    k.later(600_000);
    flap();
    until("again", || k.fake.count("hello") == 9).await;
}

/// Too many of one address may be too many still by the next way, and what says nothing after that is no quick try either.
#[tokio::test]
async fn no_room_is_not_asked_again_sooner_because_the_way_changed() {
    let (k, p) = behind(true).await;
    let flap = async || {
        k.gate.told(ProxyNow::Down);
        k.state("stopped").await;
        k.gate.told(ProxyNow::Ok(p.addr));
        k.state("connecting").await;
    };
    let hellos = || k.fake.count("hello");
    k.fake.script(|s| s.no_hello = Some(("full", 1)));
    k.net.turn(0, true);
    until("full", || how(&k).1 == "full").await;
    k.fake.script(|s| s.never_answers = true);
    flap().await;
    k.later(280_000);
    some().await;
    assert_eq!(hellos(), 1);
    assert!(k.net.json()["networks"][0]["retryAt"].is_u64());
    k.later(21_000);
    until("again", || hellos() == 2).await;
    some().await;
    k.later(30_000);
    until("no answer", || how(&k).1 == "server").await;
    for changes in [false, true] {
        if changes {
            flap().await;
        }
        k.later(140_000);
        some().await;
        assert_eq!(hellos(), 2);
    }
    k.fake.script(|s| s.never_answers = false);
    k.later(21_000);
    k.state("ready").await;
}

/// It was open all the time, but nobody has looked at it since it last carried something.
#[tokio::test]
async fn a_login_waits_until_the_proxy_was_checked() {
    let (k, p) = behind(true).await;
    k.gate.told_fresh(p.addr, false);
    k.net.turn(0, true);
    some().await;
    assert_eq!((how(&k).0, asked(&p)), ("connecting".into(), 0));
    assert!(k.net.wants_out(), "else nobody would check it");
    // waiting for that is no silence of the server
    k.later(60_000);
    some().await;
    assert_eq!((how(&k).1, asked(&p)), (Value::Null, 0));
    k.gate.told_fresh(p.addr, true);
    k.state("ready").await;
    // gone and back
    k.gate.told(ProxyNow::Down);
    k.state("stopped").await;
    let n = asked(&p);
    k.gate.told_fresh(p.addr, false);
    some().await;
    assert_eq!((how(&k).0, asked(&p)), ("connecting".into(), n));
    k.gate.told_fresh(p.addr, true);
    k.state("ready").await;
}

/// Who signs in hears that it goes on only when it does; else nothing of the login stays.
#[tokio::test]
async fn a_login_whose_proxy_is_not_checked_is_not_kept() {
    let (k, p) = behind(true).await;
    for (closes, word) in [(true, "stopped"), (false, "unchecked")] {
        k.gate.told_fresh(p.addr, false);
        let net = k.net.clone();
        let a = Account {
            kind: Kind::Own,
            share: false,
            auto: false,
            login: Login::new("example-chosen", "example-word").into(),
        };
        let asked = tokio::spawn(async move { net.sign_in_as(0, a, false, Never::default).await });
        until("chosen", || {
            k.net.json()["networks"][0]["account"]["user"] == "example-chosen"
        })
        .await;
        some().await;
        assert!(!asked.is_finished());
        match closes {
            true => k.gate.told(ProxyNow::Down),
            false => k.later(45_000),
        }
        assert_eq!(asked.await.unwrap(), Err(No(409, word, None)));
        let n = &k.net.json()["networks"][0];
        assert!(n["account"]["user"] != "example-chosen" && n["on"] == false);
    }
    k.gate.told_fresh(p.addr, true);
    some().await;
    assert_eq!(asked(&p), 0);
}

/// Nobody waits 45 s to take something back.
#[tokio::test]
async fn forget_and_share_no_more_end_a_sign_in_that_waits_for_the_proxy() {
    let (k, p) = behind(true).await;
    k.gate.told_fresh(p.addr, false);
    for forgets in [false, true] {
        let net = k.net.clone();
        let a = Account {
            kind: Kind::Own,
            share: true,
            auto: false,
            login: Login::new("example-chosen", "example-word").into(),
        };
        let asked = tokio::spawn(async move { net.sign_in_as(0, a, false, Never::default).await });
        let user = || k.net.json()["networks"][0]["account"]["user"].clone();
        until("chosen", || user() == "example-chosen").await;
        some().await;
        assert!(!asked.is_finished());
        let done = async {
            match forgets {
                true => k.net.forget_account(0).await,
                false => k.net.set_share(0, false).await,
            }
        };
        let done = tokio::time::timeout(std::time::Duration::from_secs(5), done).await;
        assert_eq!(done, Ok(Ok(())));
        assert_eq!(asked.await.unwrap(), Err(No(409, "unchecked", None)));
        assert!(user() != "example-chosen");
        assert_eq!(k.net.json()["networks"][0]["share"]["on"], false);
    }
    k.gate.told_fresh(p.addr, true);
    some().await;
    assert_eq!((how(&k).0, asked(&p)), ("off".into(), 0));
}

/// Between its end and the taking back of its login nothing else goes out with that.
#[tokio::test]
async fn while_a_sign_in_is_taken_back_no_other_begins_with_its_login() {
    let (k, p) = behind(true).await;
    k.gate.told_fresh(p.addr, false);
    let net = k.net.clone();
    let a = Account {
        kind: Kind::Own,
        share: false,
        auto: false,
        login: Login::new("example-chosen", "example-word").into(),
    };
    let asks = tokio::spawn(async move { net.sign_in_as(0, a, false, Never::default).await });
    until("waits", || k.net.st().nets[0].run.is_some()).await;
    // from here to the tick nobody else has a turn: this ends the sign-in, and the proxy is found good at that moment
    let mut done = std::pin::pin!(k.net.set_share(0, false));
    tokio::select! {
        biased;
        _ = &mut done => panic!("it had no turn"),
        _ = std::future::ready(()) => {}
    }
    assert!(k.net.st().nets[0].run.is_none());
    k.gate.told_fresh(p.addr, true);
    k.net.tick(&crate::net::layer::Around {
        starved: false,
        quiet: false,
        limit: u64::MAX,
        watched: &|_, _| false,
        own: &Default::default,
    });
    assert!(k.net.st().nets[0].run.is_none());
    done.await.unwrap();
    assert_eq!(asks.await.unwrap(), Err(No(409, "stopped", None)));
    some().await;
    assert_eq!((how(&k).0, asked(&p)), ("off".into(), 0));
    // and nothing of it holds the next one back
    k.net.turn(0, true);
    k.state("ready").await;
}

#[tokio::test]
async fn a_silence_behind_a_proxy_is_not_the_servers() {
    let (k, _p) = behind(true).await;
    k.fake.script(|s| s.never_answers = true);
    k.net.turn(0, true);
    for n in 1..=5 {
        until("asked", || k.fake.count("hello") == n).await;
        some().await;
        k.later(30_000);
        until("ended", || k.net.json()["networks"][0]["retryAt"].is_u64()).await;
        assert_eq!(
            how(&k),
            ("connecting".into(), "server".into(), "proxy".into())
        );
        k.net.at_once(0);
    }
}

/// What was given up for the way it went is tried by another one, and only then.
#[tokio::test]
async fn a_new_way_wakes_what_was_silent_or_at_home() {
    let k = Kit::new().await;
    k.fake.script(|s| s.never_answers = true);
    k.net.turn(0, true);
    for n in 1..=3 {
        until("asked", || k.fake.count("hello") == n).await;
        some().await;
        k.later(30_000);
        let waits = || k.net.json()["networks"][0]["retryAt"].is_u64();
        until("ended", || waits() || how(&k).1 == "silent").await;
        k.net.at_once(0);
    }
    until("given up", || how(&k).1 == "silent").await;
    k.fake
        .script(|s| (s.never_answers, s.no_hello) = (false, Some(("home", 1))));
    k.gate.stop(true);
    k.gate.stop(false);
    until("home", || how(&k).1 == "home").await;
    assert_eq!((how(&k).0, k.fake.count("hello")), ("refused".into(), 4));
    k.later(86_400_000);
    some().await;
    assert_eq!(k.fake.count("hello"), 4);
    k.gate.stop(true);
    k.gate.stop(false);
    k.state("ready").await;
}
