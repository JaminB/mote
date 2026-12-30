// What stands of one network over a restart, `<data>/net-<id>.json`, readable by the owner alone: whether it is on, the account with its
// password, and when names were made up. What it says is `Who::file` in `account.rs`, and `up` (`send.rs`): how much may go out and how much did.

use super::account::Who;
use super::facts::Facts;
use super::send::Up;
use std::io::ErrorKind::NotFound;
use std::path::{Path, PathBuf};

fn file(id: &str) -> String {
    format!("net-{id}.json")
}

/// It stands beside a file whose login the owner forgot and that could neither be written nor deleted: the next start does not sign
/// in with it, and takes it away then.
fn mark(data: &Path, id: &str) -> PathBuf {
    data.join(format!("net-{id}.forget"))
}

#[derive(Default)]
pub struct Loaded {
    pub on: bool,
    pub who: Who,
    pub up: Up,
    /// The file is there and could not be read, as while another program holds it. What stands in it is not known, so it is read
    /// before anything is written.
    pub unread: bool,
    pub note: Option<String>,
}

fn unread(why: std::io::ErrorKind) -> Loaded {
    Loaded {
        unread: true,
        note: Some(format!("networks: settings: {why}")),
        ..Loaded::default()
    }
}

/// At a start, and again when it could not be read then.
pub fn load(data: &Path, f: &Facts) -> Loaded {
    // one that a crash left: it may hold a password, and nothing reads it
    let _ = std::fs::remove_file(data.join(file(f.id) + ".tmp"));
    load_by(data, f, mark(data, f.id).symlink_metadata().map(|_| ()))
}

/// `marked`: what looking for the mark came to. While nobody can tell, the login is not used.
fn load_by(data: &Path, f: &Facts, marked: std::io::Result<()>) -> Loaded {
    match marked {
        Err(e) if e.kind() == NotFound => return read(data, f),
        Err(e) => return unread(e.kind()),
        Ok(()) => {}
    }
    let Loaded { mut who, up, .. } = read(data, f);
    who.forget(f);
    let up = up.without_numbers();
    let gone = forget(data, f.id, &with(who.file(false), &up));
    let note = "networks: a login that was forgotten is still in its file; it is not used";
    Loaded {
        who,
        up,
        note: (!gone).then(|| note.into()),
        ..Loaded::default()
    }
}

/// Stands one there that made no sense? It may have said "off", or that no name is to be made. While nobody can tell: yes.
fn set_aside(data: &Path, id: &str) -> bool {
    let ours = file(id) + ".unusable-";
    match std::fs::read_dir(data) {
        Err(e) => e.kind() != NotFound,
        Ok(mut all) => all.any(|e| {
            let name = e.map(|e| e.file_name());
            name.map_or(true, |n| n.to_string_lossy().starts_with(&ours))
        }),
    }
}

/// `Who::file` with the numbers of what went out, where there are any.
pub fn with(mut who: serde_json::Value, up: &Up) -> serde_json::Value {
    if let Some(up) = up.file() {
        who["up"] = up;
    }
    who
}

/// One that makes no sense is set aside, and the network is off: never on without the account that was there.
pub fn read(data: &Path, f: &Facts) -> Loaded {
    let p = data.join(file(f.id));
    let bytes = match std::fs::read(&p) {
        Ok(b) => b,
        Err(e) if e.kind() == NotFound => {
            let mut l = Loaded::default();
            match set_aside(data, f.id) {
                true => l.who.forget(f),
                false => l.who.first.waits = f.makes(),
            }
            return l;
        }
        Err(e) => return unread(e.kind()),
    };
    let mut v = serde_json::from_slice::<serde_json::Value>(&bytes).ok();
    // for these alone nobody has to sign in again
    let up = v.as_mut().and_then(|v| v.as_object_mut()?.remove("up"));
    let up = up.map(|u| Up::parse(&u)).unwrap_or_default();
    if let Some((on, who)) = v.and_then(|v| Who::parse(&v, f)) {
        return Loaded {
            on,
            who,
            up,
            ..Loaded::default()
        };
    }
    let aside = p.with_extension(format!("json.unusable-{}", crate::api::now()));
    if let Err(e) = std::fs::rename(&p, &aside) {
        return unread(e.kind());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&aside, std::fs::Permissions::from_mode(0o600));
    }
    let mut who = Who::default();
    who.forget(f);
    Loaded {
        who,
        note: Some("networks: settings that cannot be read are set aside; it is off".into()),
        ..Loaded::default()
    }
}

/// `what`: `Who::file`. `Err` also when an old mark stays: the next start would take this one for the forgotten one.
pub fn save(data: &Path, id: &str, what: &serde_json::Value) -> std::io::Result<()> {
    put(data, id, what)?;
    gone(data, &mark(data, id))
}

fn put(data: &Path, id: &str, what: &serde_json::Value) -> std::io::Result<()> {
    crate::pairing::save_private(data, &file(id), what.to_string().as_bytes())
}

fn gone(data: &Path, p: &Path) -> std::io::Result<()> {
    match std::fs::remove_file(p) {
        Err(e) if e.kind() == NotFound => Ok(()),
        Err(e) => Err(e),
        Ok(()) => {
            crate::pairing::settle(data);
            Ok(())
        }
    }
}

/// Writes `what`, which has no login, and takes away whatever else may hold one; a file that cannot be written is deleted. `false`:
/// a login is still there, and the mark, where that can be written, keeps the next start from using it.
pub fn forget(data: &Path, id: &str, what: &serde_json::Value) -> bool {
    let mark_it = || crate::pairing::save_private(data, &format!("net-{id}.forget"), b"");
    let put = put(data, id, what).is_ok();
    if !put {
        // before the record goes: without one the network could look like one that nobody touched yet
        let _ = mark_it();
    }
    let away = match put {
        true => Ok(()),
        false => gone(data, &data.join(file(id))),
    };
    let gone_all = away.and_then(|_| clean(data, id)).is_ok();
    match (put, gone_all) {
        (true, true) => drop(gone(data, &mark(data, id))),
        (true, false) => drop(mark_it()),
        (false, _) => {}
    }
    gone_all
}

/// Takes away what may still hold a login beside the file itself. `Err`: something of it is still there.
fn clean(data: &Path, id: &str) -> std::io::Result<()> {
    let ours = file(id) + ".";
    for e in std::fs::read_dir(data)? {
        let e = e?;
        let its = e.file_name().to_string_lossy().starts_with(&ours);
        if its && !e.file_type()?.is_dir() {
            gone(data, &e.path())?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::net::account::Past;
    use crate::net::driver::Driver;
    use crate::net::tests::folder;
    use serde_json::json;

    fn facts() -> &'static Facts {
        crate::net::drivers::example::Example::new(([127, 0, 0, 1], 9).into()).facts()
    }
    fn names(d: &Path) -> Vec<String> {
        let all = std::fs::read_dir(d).unwrap().flatten();
        let mut all: Vec<_> = all.map(|e| e.file_name().into_string().unwrap()).collect();
        all.sort();
        all
    }

    #[test]
    fn on_only_when_the_file_says_so_and_a_bad_one_is_set_aside() {
        let d = folder().join("data");
        let l = load(&d, facts());
        assert!(!l.on && !l.unread && l.who.current().is_none() && l.note.is_none());
        let a =
            json!({ "kind": "own", "share": false, "user": "example-name", "pass": "a-test-word" });
        let good = json!({ "v": 1, "on": true, "account": a, "next": [], "made": [] });
        save(&d, "example", &good).unwrap();
        // what a crash left before the rename
        std::fs::write(d.join("net-example.json.tmp"), "half").unwrap();
        let l = load(&d, facts());
        assert!(l.on && l.note.is_none() && l.who.file(true) == good);
        assert_eq!(names(&d), ["net-example.json"]);
        for bad in ["", "{}", r#"{"v":1,"on":true}"#, &good.to_string()[1..]] {
            std::fs::write(d.join("net-example.json"), bad).unwrap();
            let l = load(&d, facts());
            assert!(!l.on && !l.unread && l.who.current().is_none(), "{bad}");
            assert!(!l.note.unwrap().contains("a-test-word"));
            assert!(!d.join("net-example.json").exists());
        }
        assert!(names(&d)[0].starts_with("net-example.json.unusable-"));
        std::fs::write(d.join("net-examples.json"), "another's").unwrap();
        save(&d, "example", &good).unwrap();
        clean(&d, "example").unwrap();
        assert_eq!(names(&d), ["net-example.json", "net-examples.json"]);
    }

    #[test]
    fn a_marked_login_is_not_used_and_goes_at_the_next_start() {
        let d = folder().join("data");
        let a =
            json!({ "kind": "own", "share": false, "user": "example-name", "pass": "a-test-word" });
        let was = json!({ "v": 1, "on": true, "account": a, "next": [], "made": [7] });
        let marked = || {
            put(&d, "example", &was).unwrap();
            std::fs::write(d.join("net-example.json.unusable-7"), "a-test-word").unwrap();
            std::fs::write(mark(&d, "example"), "").unwrap();
        };
        std::fs::create_dir_all(&d).unwrap();
        marked();
        let l = load(&d, facts());
        assert!(!l.on && !l.unread && l.who.current().is_none() && l.note.is_none());
        assert_eq!(names(&d), ["net-example.json"]);
        let left = std::fs::read_to_string(d.join("net-example.json")).unwrap();
        assert!(!left.contains("a-test-word") && left.contains("\"made\":[7]"));
        // nobody can tell whether there is one: as if the file could not be read, and nothing is touched
        marked();
        let l = load_by(
            &d,
            facts(),
            Err(std::io::ErrorKind::PermissionDenied.into()),
        );
        assert!(l.unread && !l.on && l.who.current().is_none());
        assert_eq!(names(&d).len(), 3);
        // a newer account beside an old mark is the owner's: the mark goes with the save
        marked();
        save(&d, "example", &was).unwrap();
        assert!(load(&d, facts()).on);
    }

    #[test]
    fn only_one_that_never_had_a_record_waits_for_a_first_search() {
        let made = crate::net::drivers::example::Example::makes_name(([127, 0, 0, 1], 9).into());
        let f = made.facts();
        let d = folder().join("data");
        assert!(!load(&d, facts()).who.first.waits, "another network");
        let l = load(&d, f);
        assert!(!l.on && l.who.first.waits);
        // a login was forgotten, and nothing could be written but the mark
        std::fs::write(mark(&d, f.id), "").unwrap();
        for _ in 0..2 {
            let l = load(&d, f);
            assert!(!l.on && !l.who.first.waits && l.who.first.past == Past::Done);
        }
        std::fs::remove_file(d.join("net-example.json")).unwrap();
        std::fs::write(d.join("net-example.json.unusable-7"), "{").unwrap();
        let l = load(&d, f);
        assert!(!l.who.first.waits && l.who.first.past == Past::Done);
    }

    #[test]
    fn a_forgotten_login_whose_record_cannot_be_written_leaves_the_mark() {
        let d = folder().join("data");
        // in the way of the file that is written first
        std::fs::create_dir_all(d.join("net-example.json.tmp")).unwrap();
        assert!(forget(&d, "example", &Who::default().file(false)));
        assert!(mark(&d, "example").exists());
    }

    #[cfg(windows)]
    #[test]
    fn a_file_that_can_be_neither_written_nor_deleted_is_marked() {
        use std::os::windows::fs::OpenOptionsExt;
        let d = folder().join("data");
        let a =
            json!({ "kind": "own", "share": false, "user": "example-name", "pass": "a-test-word" });
        let was = json!({ "v": 1, "on": true, "account": a, "next": [], "made": [] });
        save(&d, "example", &was).unwrap();
        let mut o = std::fs::OpenOptions::new();
        let held = o
            .read(true)
            .share_mode(1)
            .open(d.join("net-example.json"))
            .unwrap();
        let none = Who::default().file(false);
        assert!(!forget(&d, "example", &none));
        // still held at the next start
        let l = load(&d, facts());
        assert!(!l.on && l.who.current().is_none() && l.note.is_some());
        drop(held);
        let l = load(&d, facts());
        assert!(!l.on && l.who.current().is_none() && l.note.is_none());
        assert_eq!(names(&d), ["net-example.json"]);
        assert!(!std::fs::read_to_string(d.join("net-example.json"))
            .unwrap()
            .contains("a-test-word"));
    }

    #[cfg(unix)]
    #[test]
    fn the_owner_alone_reads_it_and_what_is_set_aside() {
        use std::os::unix::fs::PermissionsExt;
        let d = folder().join("data");
        let mode = |n: &str| std::fs::metadata(d.join(n)).unwrap().permissions().mode() & 0o777;
        save(&d, "example", &json!({})).unwrap();
        assert_eq!(mode("net-example.json"), 0o600);
        std::fs::set_permissions(d.join("net-example.json"), PermissionsExt::from_mode(0o644))
            .unwrap();
        load(&d, facts());
        assert_eq!(mode(&names(&d)[0]), 0o600);
    }
}
