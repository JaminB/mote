// The layer behind the owner's proxy and under a VPN hold: all of it goes there, stops with it and comes back with it.

use super::tests::*;
use crate::cache::Mode;
use crate::egress::testkit::{FakeProxy, Heard, Manners};
use crate::egress::{By, Gate, ProxyNow};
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
async fn another_way_signs_in_anew_at_once() {
    let k = Kit::on().await;
    k.gate.stop(true);
    k.gate.stop(false);
    until("again", || k.fake.count("hello") == 2).await;
    k.state("ready").await;
    // also one that waits for its next try, which would be in 15 s
    k.fake.script(|s| s.no_hello = Some(("full", 1)));
    k.gate.stop(true);
    k.gate.stop(false);
    until("full", || how(&k).1 == "full").await;
    some().await;
    assert_eq!(k.fake.count("hello"), 3);
    k.gate.stop(true);
    k.gate.stop(false);
    until("ready", || how(&k).0 == "ready").await;
    assert_eq!(k.fake.count("hello"), 4);
}
