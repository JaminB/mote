// Signing in as the owner chose, over real streams to the scripted server: what goes out, what is written and what stays.

use super::account::{login, Account, Kind};
use super::layer::*;
use super::tests::{beating, some, until, Kit};
use crate::cache::Mode;
use crate::egress::Never;
use serde_json::{json, Value};
use std::sync::Arc;

const PASS: &str = "a-Test-word-77";

/// As a kit whose slot brings no account, turned off.
async fn kit() -> Kit {
    let mut k = Kit::new().await;
    k.beat.abort();
    k.net = start(&k);
    k.beat = beating(&k.net, &k.starved);
    k
}

/// Another process of the bridge on the same folders.
fn start(k: &Kit) -> Arc<Net> {
    let slot = Slot {
        driver: super::drivers::example::Example::new(k.fake.addr),
        login: None,
    };
    let places = Places {
        cache: k.dir.join("cache"),
        keep: k.dir.join("keep"),
        data: Some(k.dir.join("data")),
    };
    Net::new(vec![slot], k.gate.clone(), places).searchable()
}

fn restart(k: &mut Kit) {
    k.beat.abort();
    k.net.stop();
    k.net = start(k);
    k.beat = beating(&k.net, &k.starved);
}

fn known(kind: Kind, user: &str) -> Account {
    with(kind, user, PASS)
}

fn with(kind: Kind, user: &str, pass: &str) -> Account {
    let facts = super::drivers::example::Example::new(([127, 0, 0, 1], 9).into());
    let login = login(super::driver::Driver::facts(&*facts), user, pass).ok();
    let share = false;
    Account {
        kind,
        share,
        auto: false,
        login,
    }
}

fn fresh() -> Account {
    Account {
        kind: Kind::Fresh,
        share: false,
        auto: false,
        login: None,
    }
}

async fn sign_in(k: &Kit, a: Account, made: bool) -> Result<(), No> {
    k.net.sign_in_as(0, a, made, Never::default).await
}

fn now(k: &Kit) -> Value {
    k.net.json()["networks"][0].clone()
}

/// Who said hello, in order.
fn hellos(k: &Kit) -> Vec<(String, String)> {
    let all = k.fake.asked.lock().unwrap();
    let text = |v: &Value| v.as_str().unwrap().to_string();
    all.iter()
        .filter(|v| v["do"] == "hello")
        .map(|v| (text(&v["user"]), text(&v["pass"])))
        .collect()
}

/// The record, once it was written.
fn file(k: &Kit) -> Value {
    let b = std::fs::read(k.dir.join("data/net-example.json"));
    b.map_or(Value::Null, |b| {
        serde_json::from_slice(&b).unwrap_or_default()
    })
}

/// Every byte of every file below the kit's folder.
fn on_disk(k: &Kit) -> String {
    fn all(d: &std::path::Path, out: &mut String) {
        for e in std::fs::read_dir(d).unwrap().flatten() {
            match e.path() {
                p if p.is_dir() => all(&p, out),
                p => *out += &String::from_utf8_lossy(&std::fs::read(p).unwrap_or_default()),
            }
        }
    }
    let mut out = String::new();
    all(&k.dir, &mut out);
    out
}

#[tokio::test]
async fn an_account_of_the_owner_is_stored_once_it_is_taken() {
    let mut k = kit().await;
    assert_eq!(now(&k)["state"], "off");
    assert_eq!(
        k.net.sign_in_again(0, true).await,
        Err(No(409, "off", None))
    );
    k.net.turn(0, true);
    assert_eq!(now(&k)["state"], "signed-out");
    let no = k.net.sign_in_again(0, true).await;
    assert_eq!(no, Err(No(409, "signed-out", None)));

    k.fake.script(|s| s.pass = Some("another".into()));
    sign_in(&k, known(Kind::Own, "example-name"), false)
        .await
        .unwrap();
    k.state("refused").await;
    assert_eq!(
        (&now(&k)["why"], &now(&k)["account"]),
        (&json!("wrong-password"), &Value::Null)
    );
    assert_eq!(now(&k)["whyUser"], "example-name");
    some().await;
    assert!(!on_disk(&k).contains(PASS), "nothing of it was written");

    k.fake.script(|s| s.pass = None);
    sign_in(&k, known(Kind::Own, "example-name"), false)
        .await
        .unwrap();
    k.state("ready").await;
    until("written", || file(&k)["account"]["pass"] == PASS).await;
    let a = now(&k)["account"].clone();
    assert_eq!(
        a,
        json!({ "kind": "own", "user": "example-name", "accepted": true })
    );
    assert_eq!(k.net.show_password(0), Err(No(404, "no-account", None)));

    restart(&mut k);
    k.state("ready").await;
    assert_eq!(
        hellos(&k).last().unwrap(),
        &("example-name".into(), PASS.into())
    );
}

#[tokio::test]
async fn a_made_password_is_written_before_it_is_sent_and_tried_again_after_a_crash() {
    let mut k = kit().await;
    k.fake.script(|s| s.never_answers = true);
    sign_in(&k, known(Kind::Kept, "example-name"), true)
        .await
        .unwrap();
    until("sent", || hellos(&k).len() == 1).await;
    let v = file(&k);
    assert_eq!(
        (&v["account"], &v["next"][0]["pass"], &v["on"]),
        (&Value::Null, &json!(PASS), &json!(true))
    );
    assert_eq!(now(&k)["account"]["accepted"], false);
    // as after a crash: nothing says whether the network took it
    k.fake.script(|s| s.never_answers = false);
    restart(&mut k);
    k.state("ready").await;
    let all = hellos(&k);
    assert_eq!(
        (all.len(), &all[0]),
        (2, &all[1]),
        "the very same, no second name"
    );
    until("written", || file(&k)["next"] == json!([])).await;
    assert_eq!(file(&k)["account"]["kind"], "kept");
    assert_eq!(k.net.show_password(0).as_deref(), Ok(PASS));

    // another one that is refused leaves the first
    k.fake.script(|s| s.no_hello = Some(("refused", 1)));
    sign_in(&k, known(Kind::Kept, "example-taken"), true)
        .await
        .unwrap();
    k.state("refused").await;
    until("taken out", || file(&k)["next"] == json!([])).await;
    assert_eq!(file(&k)["account"]["user"], "example-name");
    // the account is the old one, and `why` speaks of the other
    let v = now(&k);
    assert_eq!(
        (&v["whyUser"], &v["account"]["user"]),
        (&json!("example-taken"), &json!("example-name"))
    );
    k.net.sign_in_again(0, true).await.unwrap();
    k.state("ready").await;
    assert_eq!(hellos(&k).last().unwrap().0, "example-name");
}

#[tokio::test]
async fn a_password_that_cannot_be_written_is_never_sent() {
    let k = kit().await;
    // the place of the temp file is taken
    let block = k.dir.join("data/net-example.json.tmp/x");
    std::fs::create_dir_all(&block).unwrap();
    let no = sign_in(&k, known(Kind::Kept, "example-name"), true).await;
    assert_eq!(no, Err(No(500, "not-saved", None)));
    some().await;
    assert!(hellos(&k).is_empty());
    assert_eq!(
        (&now(&k)["state"], &now(&k)["account"]),
        (&json!("off"), &Value::Null)
    );
    // nor is a name made up
    sign_in(&k, fresh(), false).await.unwrap();
    k.state("refused").await;
    assert_eq!(now(&k)["why"], "no-name");
    assert!(hellos(&k).is_empty());
}

#[tokio::test]
async fn with_the_gate_closed_nothing_goes_out_and_nothing_stays() {
    let mut k = kit().await;
    k.gate.stop(true);
    for (a, made) in [
        (known(Kind::Own, "example-name"), false),
        (known(Kind::Kept, "example-name"), true),
        (fresh(), false),
    ] {
        assert_eq!(sign_in(&k, a, made).await, Err(No(409, "stopped", None)));
    }
    assert_eq!(
        (&now(&k)["on"], &now(&k)["account"]),
        (&json!(false), &Value::Null)
    );
    assert!(!k.dir.join("data/net-example.json").exists());
    k.gate.stop(false);
    some().await;
    assert!(hellos(&k).is_empty());

    // it closes after the body was read and before the login is used
    for made in [false, true] {
        let held = k.net.no_sign_in(0).await;
        let (net, kind) = (k.net.clone(), if made { Kind::Kept } else { Kind::Own });
        let a = known(kind, "example-name");
        let asked = tokio::spawn(async move { net.sign_in_as(0, a, made, Never::default).await });
        until("chosen", || now(&k)["account"]["user"] == "example-name").await;
        if made {
            until("written", || file(&k)["next"][0]["pass"] == PASS).await;
        }
        k.gate.stop(true);
        some().await;
        drop(held);
        assert_eq!(asked.await.unwrap(), Err(No(409, "stopped", None)));
        assert_eq!(
            (&now(&k)["on"], &now(&k)["account"]),
            (&json!(false), &Value::Null)
        );
        assert!(!on_disk(&k).contains(PASS));
        k.gate.stop(false);
        some().await;
        assert!(hellos(&k).is_empty());
    }
    restart(&mut k);
    some().await;
    assert!(hellos(&k).is_empty());
}

/// The time of a made name is written before the name is used: the gate may close in that moment.
#[tokio::test]
async fn the_gate_that_closes_while_a_name_is_made_stops_it() {
    let k = kit().await;
    let go = k.net.hold_saves(0);
    let net = k.net.clone();
    let asked =
        tokio::spawn(async move { net.sign_in_as(0, fresh(), false, Never::default).await });
    until("chosen", || now(&k)["account"]["kind"] == "fresh").await;
    some().await;
    assert!(!asked.is_finished());
    k.gate.stop(true);
    go.send(()).unwrap();
    assert_eq!(asked.await.unwrap(), Err(No(409, "stopped", None)));
    assert_eq!(now(&k)["account"], Value::Null);
    k.gate.stop(false);
    some().await;
    assert!(hellos(&k).is_empty());
}

#[tokio::test]
async fn a_password_that_cannot_be_taken_out_of_the_file_again_is_said() {
    let k = kit().await;
    let held = k.net.no_sign_in(0).await;
    let net = k.net.clone();
    let a = known(Kind::Kept, "example-name");
    let asked = tokio::spawn(async move { net.sign_in_as(0, a, true, Never::default).await });
    until("written", || file(&k)["next"][0]["pass"] == PASS).await;
    std::fs::create_dir_all(k.dir.join("data/net-example.json.tmp/x")).unwrap();
    k.gate.stop(true);
    drop(held);
    assert_eq!(asked.await.unwrap(), Err(No(500, "not-saved", None)));
    assert_eq!(now(&k)["account"], Value::Null);
    assert!(hellos(&k).is_empty());
}

#[tokio::test]
async fn a_name_for_this_run_is_kept_in_the_memory_alone() {
    let mut k = kit().await;
    sign_in(&k, fresh(), false).await.unwrap();
    k.state("ready").await;
    let first = hellos(&k)[0].clone();
    assert_eq!(
        now(&k)["account"],
        json!({ "kind": "fresh", "user": first.0, "accepted": true })
    );
    until("written", || file(&k)["account"]["kind"] == "fresh").await;
    assert_eq!(file(&k)["made"].as_array().unwrap().len(), 1);
    assert_eq!(k.net.show_password(0), Err(No(404, "no-account", None)));
    // a reconnect, by the gate and by the owner
    k.gate.stop(true);
    k.state("stopped").await;
    some().await;
    k.gate.stop(false);
    k.state("ready").await;
    k.net.turn(0, false);
    k.net.turn(0, true);
    k.state("ready").await;
    assert!(hellos(&k).len() == 3 && hellos(&k).iter().all(|h| *h == first));
    k.fetch(Mode::Warm).await;

    restart(&mut k);
    k.state("ready").await;
    let second = hellos(&k).last().unwrap().clone();
    assert!(second.0 != first.0 && second.1 != first.1);
    let all = on_disk(&k);
    for t in [first.0, first.1, second.0, second.1] {
        assert!(!all.contains(&t), "it is in a file");
    }
}

#[tokio::test]
async fn a_bridge_that_starts_again_and_again_makes_three_names_and_waits() {
    let mut k = kit().await;
    sign_in(&k, fresh(), false).await.unwrap();
    k.state("ready").await;
    until("written", || file(&k)["account"]["kind"] == "fresh").await;
    for _ in 0..2 {
        restart(&mut k);
        k.state("ready").await;
    }
    let made = file(&k)["made"].clone();
    restart(&mut k);
    k.state("refused").await;
    let v = now(&k);
    assert_eq!(v["why"], "too-many-names");
    assert_eq!(
        v["retryAt"],
        made[0].as_u64().unwrap() + 3600,
        "when there may be another"
    );
    some().await;
    assert_eq!(hellos(&k).len(), 3);
    // a press does not get round it
    k.net.sign_in_again(0, true).await.unwrap();
    until("refused again", || now(&k)["why"] == "too-many-names").await;
    assert_eq!(hellos(&k).len(), 3);

    // times to come, of a clock that was set back, are now: once, not at each start
    k.beat.abort();
    k.net.stop();
    let mut v = file(&k);
    let far = made[0].as_u64().unwrap() + 1_000_000;
    v["made"] = json!([far, far, far]);
    super::settings::save(&k.dir.join("data"), "example", &v).unwrap();
    k.net = start(&k);
    k.beat = beating(&k.net, &k.starved);
    k.state("refused").await;
    let then = now(&k)["retryAt"].clone();
    assert!(then.as_u64().unwrap() < far);
    tokio::time::sleep(std::time::Duration::from_millis(1100)).await;
    restart(&mut k);
    k.state("refused").await;
    assert_eq!(now(&k)["retryAt"], then);

    // once there may be one it goes on by itself
    k.beat.abort();
    k.net.stop();
    let mut v = file(&k);
    let then = made[0].as_u64().unwrap() - 3598;
    v["made"] = json!([then, then, then]);
    super::settings::save(&k.dir.join("data"), "example", &v).unwrap();
    k.net = start(&k);
    k.beat = beating(&k.net, &k.starved);
    k.state("ready").await;
    assert_eq!(hellos(&k).len(), 4);
}

#[tokio::test]
async fn a_made_name_that_is_taken_is_made_anew_and_thrown_out_twice_it_stops() {
    let k = kit().await;
    k.fake.script(|s| s.no_hello = Some(("refused", 1)));
    sign_in(&k, fresh(), false).await.unwrap();
    until("waits", || now(&k)["retryAt"].is_u64()).await;
    assert_eq!(now(&k)["state"], "connecting");
    k.net.sign_in_again(0, true).await.unwrap();
    k.state("ready").await;
    let all = hellos(&k);
    assert!(all.len() == 2 && all[0].0 != all[1].0);
    k.fake.script(|s| s.out = Some(("elsewhere", 1)));
    until("another name", || hellos(&k).len() == 3).await;
    k.state("ready").await;
    assert!(hellos(&k)[2].0 != all[1].0);
    k.fake.script(|s| s.out = Some(("elsewhere", 2)));
    k.state("refused").await;
    assert_eq!(now(&k)["why"], "elsewhere");
}

#[tokio::test]
async fn one_that_signed_in_elsewhere_comes_back_only_when_somebody_presses() {
    let k = kit().await;
    sign_in(&k, known(Kind::Own, "example-name"), false)
        .await
        .unwrap();
    k.state("ready").await;
    k.fake.script(|s| s.out = Some(("elsewhere", 1)));
    k.state("refused").await;
    assert_eq!(now(&k)["why"], "elsewhere");
    k.later(86_400_000);
    k.gate.stop(true);
    some().await;
    k.gate.stop(false);
    some().await;
    assert_eq!(
        (hellos(&k).len(), &now(&k)["why"]),
        (1, &json!("elsewhere"))
    );
    k.net.sign_in_again(0, true).await.unwrap();
    k.state("ready").await;
}

#[tokio::test]
async fn a_server_that_says_nothing_is_given_up() {
    let k = kit().await;
    k.fake.script(|s| s.never_answers = true);
    sign_in(&k, known(Kind::Own, "example-name"), false)
        .await
        .unwrap();
    until("asked", || hellos(&k).len() == 1).await;
    some().await;
    assert_eq!(now(&k)["state"], "connecting");
    k.later(30_000);
    until("given up", || now(&k)["why"] == "server").await;
    assert!(now(&k)["retryAt"].is_u64());

    // so often in a row, and nobody tries it any more
    for n in 2..=3 {
        k.net.at_once(0);
        until("asked again", || hellos(&k).len() == n).await;
        k.later(30_000);
        until("ended", || {
            now(&k)["retryAt"].is_u64() || now(&k)["why"] == "silent"
        })
        .await;
    }
    assert_eq!(
        (&now(&k)["state"], &now(&k)["why"]),
        (&json!("refused"), &json!("silent"))
    );
    // an answer between them, also "full", and they are not in a row
    k.net.sign_in_again(0, true).await.unwrap();
    until("asked", || hellos(&k).len() == 4).await;
    k.later(30_000);
    until("ended", || now(&k)["retryAt"].is_u64()).await;
    k.fake
        .script(|s| (s.never_answers, s.no_hello) = (false, Some(("full", 1))));
    k.net.at_once(0);
    until("full", || now(&k)["why"] == "full").await;
    // it may be too many of one address: nobody is quick to try that again
    let at = now(&k)["retryAt"].as_u64().unwrap();
    assert!(at >= now(&k)["since"].as_u64().unwrap() + 300, "{at}");
    k.fake.script(|s| s.never_answers = true);
    for n in 6..=7 {
        k.net.at_once(0);
        until("asked again", || hellos(&k).len() == n).await;
        k.later(30_000);
        until("ended", || now(&k)["retryAt"].is_u64()).await;
        assert_eq!(now(&k)["why"], "server");
    }
    // it says nothing about the account
    assert_eq!(now(&k)["account"]["user"], "example-name");
    k.fake.script(|s| s.never_answers = false);
    k.net.sign_in_again(0, true).await.unwrap();
    k.state("ready").await;
}

#[tokio::test]
async fn a_source_that_says_nothing_about_a_file_is_given_up() {
    let k = Kit::on().await;
    let row = k.find("01 first").await;
    assert!(row["items"][0].is_object());
    k.fake.script(|s| s.until = Some(0));
    let (h, _) = k.fetch(Mode::Warm).await;
    until("asked", || k.fake.count("get") == 1).await;
    // it told the size, and then nothing; the wait begins once the file is open, which a busy disk holds up
    let part = k.dir.join("cache").join(&h).join("0.part");
    until("opened", || part.exists()).await;
    some().await;
    k.later(120_000);
    until("the body given up", || k.row(&h)["status"] == "waiting").await;
    k.fake.script(|s| s.never_answers = true);
    k.later(60_000);
    until("asked again", || k.fake.count("get") == 2).await;
    some().await;
    assert_eq!(k.row(&h)["status"], "asking");
    k.later(60_000);
    until("given up", || k.row(&h)["status"] == "waiting").await;
    assert_eq!(k.fake.count("get"), 2);
    // a place in their line may last
    k.fake
        .script(|s| (s.never_answers, s.until, s.queued) = (false, None, Some(7)));
    k.later(300_000);
    until("in line", || k.row(&h)["status"] == "queued").await;
    k.later(3_600_000);
    some().await;
    some().await;
    assert_eq!(
        (&k.row(&h)["status"], k.fake.count("get")),
        (&json!("queued"), 3)
    );
    k.fake.script(|s| s.queued = None);
    until("whole", || k.file(&h, 0)["complete"] == true).await;
}

#[tokio::test]
async fn forgotten_is_gone_from_the_memory_and_every_file() {
    let mut k = kit().await;
    sign_in(&k, known(Kind::Kept, "example-name"), true)
        .await
        .unwrap();
    k.state("ready").await;
    until("written", || file(&k)["account"]["pass"] == PASS).await;
    std::fs::write(k.dir.join("data/net-example.json.unusable-7"), PASS).unwrap();
    k.net.forget_account(0).await.unwrap();
    assert_eq!(
        (&now(&k)["state"], &now(&k)["account"]),
        (&json!("off"), &Value::Null)
    );
    assert!(!on_disk(&k).contains(PASS) && !on_disk(&k).contains("example-name"));
    restart(&mut k);
    some().await;
    assert_eq!(hellos(&k).len(), 1);

    // it cannot be written: then the file goes
    sign_in(&k, known(Kind::Own, "example-name"), false)
        .await
        .unwrap();
    k.state("ready").await;
    until("written", || file(&k)["account"]["pass"] == PASS).await;
    std::fs::create_dir_all(k.dir.join("data/net-example.json.tmp/x")).unwrap();
    k.net.forget_account(0).await.unwrap();
    assert!(!on_disk(&k).contains(PASS));
    assert_eq!(now(&k)["account"], Value::Null);
}

/// The disk refuses: it says so, and no later start signs in with it all the same.
#[cfg(windows)]
#[tokio::test]
async fn a_login_that_cannot_be_taken_from_the_disk_is_not_used_again() {
    use std::os::windows::fs::OpenOptionsExt;
    let mut k = kit().await;
    sign_in(&k, known(Kind::Own, "example-name"), false)
        .await
        .unwrap();
    k.state("ready").await;
    until("written", || file(&k)["account"]["pass"] == PASS).await;
    let mut o = std::fs::OpenOptions::new();
    let o = o.read(true).share_mode(1);
    let held = o.open(k.dir.join("data/net-example.json")).unwrap();
    let no = k.net.forget_account(0).await;
    assert_eq!(no, Err(No(500, "not-saved", None)));
    assert_eq!(now(&k)["account"], Value::Null);
    assert_eq!(file(&k)["account"]["pass"], PASS);
    for held in [Some(held), None] {
        restart(&mut k);
        some().await;
        assert_eq!(
            (&now(&k)["state"], &now(&k)["account"]),
            (&json!("off"), &Value::Null)
        );
        drop(held);
    }
    assert_eq!(hellos(&k).len(), 1);
    assert!(!on_disk(&k).contains(PASS));
}

/// While this lives the file can be replaced or deleted, but not read.
#[cfg(windows)]
pub(super) fn unreadable(p: &std::path::Path) -> std::fs::File {
    use std::os::windows::fs::OpenOptionsExt;
    let mut o = std::fs::OpenOptions::new();
    o.read(true).share_mode(6).open(p).unwrap()
}

#[cfg(unix)]
pub(super) struct Unreadable(std::path::PathBuf);

#[cfg(unix)]
pub(super) fn unreadable(p: &std::path::Path) -> Unreadable {
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(p, std::fs::Permissions::from_mode(0o000)).unwrap();
    Unreadable(p.into())
}

#[cfg(unix)]
impl Drop for Unreadable {
    fn drop(&mut self) {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&self.0, std::fs::Permissions::from_mode(0o600));
    }
}

#[tokio::test]
async fn a_file_that_could_not_be_read_is_read_before_anything_is_written() {
    let mut k = kit().await;
    let p = k.dir.join("data/net-example.json");
    let account = json!({ "kind": "kept", "share": false, "user": "example-name", "pass": PASS });
    let was = json!({ "v": 1, "on": true, "account": account, "next": [], "made": [7] });
    super::settings::save(&k.dir.join("data"), "example", &was).unwrap();
    let held = unreadable(&p);
    restart(&mut k);
    let v = now(&k);
    assert_eq!(
        (&v["state"], &v["share"]["saved"]),
        (&json!("off"), &json!(false))
    );
    // nothing is written over it, whatever is asked
    k.net.turn(0, true);
    k.net.turn(0, false);
    for (a, made) in [
        (known(Kind::Own, "example-other"), false),
        (known(Kind::Kept, "example-other"), true),
        (fresh(), false),
    ] {
        assert_eq!(sign_in(&k, a, made).await, Err(No(500, "not-saved", None)));
    }
    assert!(hellos(&k).is_empty());
    drop(held);
    assert_eq!(file(&k), was);

    // it can be read again: turned on, it signs in with what stands there
    k.net.turn(0, true);
    k.state("ready").await;
    assert_eq!(hellos(&k), [("example-name".into(), PASS.into())]);
    let mut then = was.clone();
    // the kit says that it is searched
    then["search"] = json!(true);
    assert_eq!((file(&k), &now(&k)["share"]["saved"]), (then, &json!(true)));
    assert_eq!(k.net.show_password(0).as_deref(), Ok(PASS));

    // forgotten while it cannot be read: that is wanted, so it goes
    let held = unreadable(&p);
    restart(&mut k);
    k.net.forget_account(0).await.unwrap();
    drop(held);
    assert!(!on_disk(&k).contains(PASS));
}

#[tokio::test]
async fn a_made_login_without_an_answer_comes_back_after_another() {
    let mut k = kit().await;
    k.fake.script(|s| s.never_answers = true);
    sign_in(&k, known(Kind::Kept, "example-name"), true)
        .await
        .unwrap();
    until("sent", || hellos(&k).len() == 1).await;
    // the gate closes while another waits to be sent
    for made in [false, true] {
        let held = k.net.no_sign_in(0).await;
        let (net, kind) = (k.net.clone(), if made { Kind::Kept } else { Kind::Own });
        let a = with(kind, "example-other", "another-Test-word");
        let asked = tokio::spawn(async move { net.sign_in_as(0, a, made, Never::default).await });
        until("chosen", || now(&k)["account"]["user"] == "example-other").await;
        if made {
            until("written", || file(&k)["next"][1].is_object()).await;
        }
        assert_eq!(file(&k)["next"][0]["pass"], PASS);
        k.gate.stop(true);
        some().await;
        drop(held);
        assert_eq!(asked.await.unwrap(), Err(No(409, "stopped", None)));
        assert_eq!(now(&k)["account"]["user"], "example-name");
        assert_eq!(file(&k)["next"].as_array().unwrap().len(), 1);
        assert_eq!(file(&k)["next"][0]["pass"], PASS);
        k.gate.stop(false);
    }
    // another is refused
    k.fake.script(|s| {
        (s.never_answers, s.no_hello) = (false, Some(("refused", 1)));
    });
    let a = with(Kind::Own, "example-other", "another-Test-word");
    sign_in(&k, a, false).await.unwrap();
    k.state("refused").await;
    assert_eq!(now(&k)["account"]["user"], "example-name");
    assert_eq!(file(&k)["next"][0]["pass"], PASS);
    restart(&mut k);
    k.state("ready").await;
    assert_eq!(hellos(&k).last().unwrap().1, PASS);
    // the same name with a password made anew: the one that is there is used
    let a = with(Kind::Kept, "example-name", "another-Test-word");
    sign_in(&k, a, true).await.unwrap();
    k.state("ready").await;
    assert_eq!(hellos(&k).last().unwrap().1, PASS);
}

#[tokio::test]
async fn a_clock_that_is_set_back_does_not_hold_up_the_next_try() {
    let k = kit().await;
    k.fake.script(|s| s.no_hello = Some(("full", 1)));
    sign_in(&k, known(Kind::Own, "example-name"), false)
        .await
        .unwrap();
    until("waits", || now(&k)["retryAt"].is_u64()).await;
    let at = now(&k)["retryAt"].as_u64().unwrap();
    SET_BACK.with(|s| s.set(864_000));
    let then = now(&k)["retryAt"].as_u64().unwrap();
    assert!((863_990..=864_010).contains(&(at - then)), "{at} {then}");
    some().await;
    assert_eq!(hellos(&k).len(), 1, "nor does it come sooner");
    k.later(300_000);
    k.state("ready").await;
    assert_eq!(hellos(&k).len(), 2);
}

#[tokio::test]
async fn sign_in_does_nothing_while_it_is_signed_in_and_others_have_their_own_count() {
    let k = kit().await;
    sign_in(&k, known(Kind::Own, "example-name"), false)
        .await
        .unwrap();
    k.state("ready").await;
    for own in [false, true] {
        for _ in 0..30 {
            assert_eq!(k.net.sign_in_again(0, own).await, Ok(()));
        }
    }
    some().await;
    assert_eq!((&now(&k)["state"], hellos(&k).len()), (&json!("ready"), 1));
    k.fake.script(|s| s.out = Some(("elsewhere", 1)));
    k.state("refused").await;
    k.fake.script(|s| s.never_answers = true);
    for _ in 0..5 {
        assert_eq!(k.net.sign_in_again(0, false).await, Ok(()));
    }
    assert_eq!(k.net.sign_in_again(0, false).await.unwrap_err().0, 429);
    assert_eq!(k.net.sign_in_again(0, true).await, Ok(()));
}

#[tokio::test]
async fn five_presses_in_ten_minutes() {
    let k = kit().await;
    for _ in 0..5 {
        sign_in(&k, known(Kind::Own, "example-name"), false)
            .await
            .unwrap();
    }
    let no = sign_in(&k, known(Kind::Own, "example-name"), false).await;
    assert!(matches!(no, Err(No(429, "limit", Some(1..=600)))), "{no:?}");
    let no = k.net.sign_in_again(0, true).await;
    assert!(matches!(no, Err(No(429, ..))));
    k.state("ready").await;
    for _ in 0..10 {
        assert!(super::rules::source_ok(
            &k.net.propose_name(0).unwrap(),
            None
        ));
    }
    assert_eq!(k.net.propose_name(0).unwrap_err().0, 429);
}

#[tokio::test]
async fn sharing_goes_by_the_sign_in_and_can_be_turned_off() {
    let mut k = kit().await;
    let on = |k: &Kit| now(k)["share"]["on"].clone();
    assert_eq!(on(&k), false, "nobody signed in");
    let no = Err(No(409, "signed-out", None));
    assert_eq!(k.net.set_share(0, true).await, no);
    let a = |share: bool, user: &str| Account {
        share,
        ..known(Kind::Own, user)
    };
    sign_in(&k, a(true, "example-name"), false).await.unwrap();
    k.state("ready").await;
    assert_eq!(on(&k), true);
    assert_eq!(now(&k)["share"]["why"], "unnamed");
    until("written", || file(&k)["account"]["share"] == true).await;
    k.net.set_share(0, false).await.unwrap();
    assert_eq!(
        (on(&k), &file(&k)["account"]["share"]),
        (json!(false), &json!(false))
    );
    assert_eq!(now(&k)["state"], "ready", "all else goes on");
    restart(&mut k);
    assert_eq!(on(&k), false);

    // the disk refuses: it holds at once, and is written as soon as that goes
    k.state("ready").await;
    k.net.set_share(0, true).await.unwrap();
    let block = k.dir.join("data/net-example.json.tmp/x");
    std::fs::create_dir_all(&block).unwrap();
    k.net.set_share(0, false).await.unwrap();
    assert_eq!(on(&k), false);
    let v = &now(&k)["share"];
    assert_eq!(
        (&v["saved"], &v["leftSaved"]),
        (&json!(false), &json!(true))
    );
    std::fs::remove_dir_all(block.parent().unwrap()).unwrap();
    k.later(10_000);
    until("written", || file(&k)["account"]["share"] == false).await;
    let saved = |k: &Kit| {
        let v = now(k)["share"].clone();
        (v["saved"].clone(), v["leftSaved"].clone())
    };
    until("said", || saved(&k) == (json!(true), json!(true))).await;
    // the list of what is left out is another file, and said apart
    let block = k.dir.join("data/net-left.json.tmp/x");
    std::fs::create_dir_all(&block).unwrap();
    assert_eq!(k.net.share.set_artist("Example", false), Ok((false, true)));
    assert_eq!(saved(&k), (json!(true), json!(false)));
    std::fs::remove_dir_all(block.parent().unwrap()).unwrap();
    k.net.share.tend_now();
    assert_eq!(saved(&k), (json!(true), json!(true)));

    // turned off while another login waits for its answer: it holds for that one, and for the one that comes back
    k.net.set_share(0, true).await.unwrap();
    k.fake.script(|s| s.never_answers = true);
    sign_in(&k, a(true, "example-other"), false).await.unwrap();
    k.net.set_share(0, false).await.unwrap();
    assert_eq!(on(&k), false);
    k.fake
        .script(|s| (s.never_answers, s.no_hello) = (false, Some(("refused", 1))));
    k.net.sign_in_again(0, true).await.unwrap();
    k.state("refused").await;
    assert_eq!(now(&k)["account"]["user"], "example-name");
    assert_eq!(on(&k), false);
    k.net.forget_account(0).await.unwrap();
    assert_eq!(on(&k), false);
}

#[tokio::test]
async fn what_a_network_brought_is_shared_like_the_rest_once_it_is_whole() {
    let k = Kit::on().await;
    k.fake.script(|s| s.until = Some(100_000));
    let (h, _) = k.fetch(Mode::Warm).await;
    until("begun", || k.file(&h, 0)["have"] == 100_000).await;
    let named = json!({ &h: { "kind": "music", "files": { "0": "01 One" } } });
    let named = super::share::parse_names(named.as_object().unwrap()).unwrap();
    let may = |h: &str| Some((k.net.holding(h)?, super::share::Own::of([])));
    k.net.share.name(named, may, |_| true).unwrap();
    let state = || {
        let l = k.net.share.list(|| k.net.holdings());
        l.page(None, 1).unwrap()["items"][0].clone()
    };
    assert_eq!(state()["state"], "part");
    k.fake.script(|s| s.until = None);
    until("whole", || k.file(&h, 0)["complete"] == true).await;
    let v = state();
    assert_eq!(v["state"], "shared");
    assert_eq!(v["as"], "Music\\Unknown Artist\\Unknown Album\\01 One.flac");
    k.net.set_mode(&h, Some(0), Mode::Keep, u64::MAX).unwrap();
    until("kept", || {
        k.file(&h, 0)["mode"] == "keep"
            && k.net.holdings()[0].files[0]
                .at
                .as_ref()
                .is_some_and(|p| p.starts_with(k.dir.join("keep")))
    })
    .await;
    assert_eq!(state()["state"], "shared");
}

/// "On" reads the file that could not be read before, just when "forget" has emptied the memory and waits for its turn at the disk.
#[test]
fn a_forgotten_login_does_not_come_back_from_a_file_that_is_read_late() {
    let one = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .max_blocking_threads(1)
        .build()
        .unwrap();
    one.block_on(async {
        let mut k = kit().await;
        let account =
            json!({ "kind": "kept", "share": false, "user": "example-name", "pass": PASS });
        let was = json!({ "v": 1, "on": true, "account": account, "next": [], "made": [7] });
        super::settings::save(&k.dir.join("data"), "example", &was).unwrap();
        let held = unreadable(&k.dir.join("data/net-example.json"));
        restart(&mut k);
        drop(held);
        // the only thread for the disk is taken
        let (go, wait) = std::sync::mpsc::channel::<()>();
        let taken = tokio::task::spawn_blocking(move || wait.recv());
        let net = k.net.clone();
        let forgets = tokio::spawn(async move { net.forget_account(0).await });
        some().await;
        assert!(!forgets.is_finished());
        k.net.turn(0, true);
        assert_eq!(now(&k)["account"]["user"], "example-name", "it was read");
        k.net.turn(0, false);
        go.send(()).unwrap();
        taken.await.unwrap().unwrap();
        assert_eq!(forgets.await.unwrap(), Ok(()));
        assert_eq!(now(&k)["account"], Value::Null);
        assert!(!on_disk(&k).contains(PASS));
        assert_eq!(file(&k)["made"], json!([7]), "the times stay");
    });
}

#[tokio::test]
async fn a_marked_login_is_not_taken_from_a_file_that_is_read_late() {
    let mut k = kit().await;
    let account = json!({ "kind": "own", "share": false, "user": "example-name", "pass": PASS });
    let was = json!({ "v": 1, "on": true, "account": account, "next": [], "made": [] });
    super::settings::save(&k.dir.join("data"), "example", &was).unwrap();
    let held = unreadable(&k.dir.join("data/net-example.json"));
    restart(&mut k);
    drop(held);
    std::fs::write(k.dir.join("data/net-example.forget"), "").unwrap();
    k.net.turn(0, true);
    assert_eq!(now(&k)["state"], "signed-out");
    assert!(!on_disk(&k).contains(PASS));
    assert!(!k.dir.join("data/net-example.forget").exists());
}

#[tokio::test]
async fn off_is_written_once_the_file_can_be_read() {
    let mut k = kit().await;
    let account = json!({ "kind": "own", "share": false, "user": "example-name", "pass": PASS });
    let was = json!({ "v": 1, "on": true, "account": account, "next": [], "made": [] });
    super::settings::save(&k.dir.join("data"), "example", &was).unwrap();
    let held = unreadable(&k.dir.join("data/net-example.json"));
    restart(&mut k);
    k.net.turn(0, false);
    k.later(10_000);
    some().await;
    drop(held);
    assert_eq!(file(&k), was, "nothing is written over it");
    k.later(10_000);
    until("written", || file(&k)["on"] == false).await;
    assert_eq!(file(&k)["account"], account, "the login stays");
    until("said", || now(&k)["share"]["saved"] == true).await;
    restart(&mut k);
    some().await;
    assert!(now(&k)["state"] == "off" && hellos(&k).is_empty());
}
