//! Whether browsers on this computer may find this bridge without its link (issue 173): the owner's choice, and
//! what was said and done with it, in `<data>/door.json`. The listener that goes by it is in `hello.rs`.
//!
//! Not in `settings.json`: a bridge of before would set that whole file aside for a field it does not know, and
//! every setting with it. And a file that is there and cannot be used here means "off": it may have said so.
//! One that is no `door.json` is replaced by one that says off, so that the next start is off too; one that could
//! not be read this time (a virus scanner may have it) is left alone.

use serde_json::{json, Value};
use std::path::{Path, PathBuf};

pub const FILE: &str = "door.json";
/// Where a page looks for it, in this order: below the ports systems hand out by themselves.
pub const PORTS: [u16; 3] = [16_683, 21_683, 26_683];
/// Systems that say whose a connection is (`owner.rs`). Elsewhere there is no choice to make.
pub const HERE: bool = cfg!(any(windows, target_os = "linux"));
pub const BODY_LIMIT: usize = 64;
const VERSION: u64 = 1;
/// Longer than any of ours.
const MOST: u64 = 4096;
/// Times kept of when a browser was given the pairing.
const LAST: usize = 8;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Saved {
    pub on: bool,
    /// The owner was told that there is such a thing.
    pub told: bool,
    /// Unix seconds, the latest last.
    pub last: Vec<u64>,
}

impl Default for Saved {
    fn default() -> Self {
        Saved {
            on: true,
            told: false,
            last: Vec::new(),
        }
    }
}

impl Saved {
    fn parse(b: &[u8]) -> Result<Saved, String> {
        if b.len() as u64 > MOST {
            return Err("too long".into());
        }
        let v: Value = serde_json::from_slice(b).map_err(|_| "not JSON")?;
        let o = v.as_object().ok_or("not an object")?;
        if o.keys()
            .any(|k| !["v", "on", "told", "last"].contains(&k.as_str()))
        {
            return Err("an unknown field".into());
        }
        if v["v"].as_u64() != Some(VERSION) {
            return Err("another version".into());
        }
        let last = v["last"].as_array().filter(|l| l.len() <= LAST);
        Ok(Saved {
            on: v["on"].as_bool().ok_or("on is not a bool")?,
            told: v["told"].as_bool().ok_or("told is not a bool")?,
            last: last
                .and_then(|l| l.iter().map(Value::as_u64).collect())
                .ok_or("last is not a short list of times")?,
        })
    }

    fn bytes(&self) -> Vec<u8> {
        json!({ "v": VERSION, "on": self.on, "told": self.told, "last": self.last })
            .to_string()
            .into_bytes()
    }

    /// What a page asks for: `{"on": bool}`, `{"told": true}` or both. And whether `on` was in it.
    fn ask(&self, body: &[u8]) -> Option<(Saved, bool)> {
        let v: Value = serde_json::from_slice(body).ok()?;
        let o = v.as_object().filter(|o| !o.is_empty())?;
        let mut s = self.clone();
        for (k, v) in o {
            match (k.as_str(), v.as_bool()?) {
                ("on", on) => s.on = on,
                ("told", true) => s.told = true,
                _ => return None,
            }
        }
        Some((s, o.contains_key("on")))
    }
}

/// Why it stays shut although nobody turned it off.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Shut {
    /// `door.json` could not be used.
    Own,
    /// `settings.json` could not be, and not be set aside either.
    Settings,
}

pub struct Door {
    dir: PathBuf,
    saved: Saved,
    shut: Option<Shut>,
    /// There is a `door.json` that was not read: what it says is not known.
    unread: bool,
    /// The port it is at, and the task that listens there.
    open: Option<(u16, tokio::task::JoinHandle<()>)>,
    /// It was tried to open it since it was last wanted.
    tried: bool,
    /// Ports that others had then.
    in_use: Vec<u16>,
}

impl Door {
    /// `settings`: that file could be read, or was set aside.
    pub fn load(dir: &Path, settings: bool, now: u64) -> Door {
        let off = Saved {
            on: false,
            ..Saved::default()
        };
        let mut unread = false;
        let (saved, own) = match read(dir) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => (Saved::default(), None),
            Err(e) => {
                elogln!(
                    "{FILE}: cannot read it ({e}); browsers do not connect by themselves this time"
                );
                unread = true;
                (off, Some(Shut::Own))
            }
            Ok(b) => match Saved::parse(&b) {
                Ok(s) => (s, None),
                Err(why) => {
                    replace(dir, &off, &why, now);
                    (off, Some(Shut::Own))
                }
            },
        };
        Door {
            dir: dir.to_path_buf(),
            saved,
            shut: if settings { own } else { Some(Shut::Settings) },
            unread,
            open: None,
            tried: false,
            in_use: Vec::new(),
        }
    }

    /// Never before the owner has seen that there is such a thing.
    pub fn wanted(&self) -> bool {
        self.saved.on && self.saved.told && self.shut.is_none()
    }

    pub fn is_open(&self) -> bool {
        self.open.is_some()
    }

    /// Wanted, and nobody has tried to open it yet.
    pub fn waits(&self) -> bool {
        self.wanted() && self.open.is_none() && !self.tried
    }

    /// What came of opening it. Turned off meanwhile: it is closed again.
    pub fn tried(&mut self, open: Option<(u16, tokio::task::JoinHandle<()>)>, in_use: Vec<u16>) {
        self.close();
        self.open = open;
        if self.wanted() {
            (self.tried, self.in_use) = (true, in_use);
        } else {
            self.close();
        }
    }

    /// Ends the listener and every connection it has. Whether there was one.
    pub fn close(&mut self) -> bool {
        (self.tried, self.in_use) = (false, Vec::new());
        self.open.take().map(|(_, task)| task.abort()).is_some()
    }

    /// A browser is about to be given the pairing; `None`: it is not to be. That the time could not be saved
    /// is no reason.
    pub fn gave(&mut self, now: u64) -> Option<()> {
        if !self.wanted() {
            return None;
        }
        self.saved.last.push(now);
        let over = self.saved.last.len().saturating_sub(LAST);
        self.saved.last.drain(..over);
        if let Err(e) = save(&self.dir, &self.saved) {
            elogln!("{FILE}: could not save it ({e})");
        }
        Some(())
    }

    /// Why it is shut although it is on, when `unreadable` does not say.
    fn why(&self) -> Option<&'static str> {
        if !self.saved.on || self.shut.is_some() || self.open.is_some() {
            None
        } else if !self.saved.told {
            Some("untold")
        } else {
            self.tried.then_some("ports")
        }
    }

    /// Whether this asks for a door that is on.
    pub fn asks_on(body: &[u8]) -> bool {
        serde_json::from_slice::<Value>(body).is_ok_and(|v| v["on"] == true)
    }

    /// What the page asks for, saved before it counts. `Err(None)`: not a request.
    pub fn change(&mut self, body: &[u8]) -> Result<(), Option<std::io::Error>> {
        let (next, chosen) = self.saved.ask(body).ok_or(None)?;
        if self.unread && !chosen {
            // it would write a choice over the owner's that nobody made
            return Err(Some(std::io::Error::other("it could not be read")));
        }
        save(&self.dir, &next).map_err(Some)?;
        self.unread = false;
        if next.on && self.shut == Some(Shut::Own) {
            self.shut = None;
        }
        self.saved = next;
        Ok(())
    }

    /// Off, on the disk first, and closed. Not saved: nothing changes, and it stays open.
    pub fn turn_off(&mut self) -> std::io::Result<()> {
        let next = Saved {
            on: false,
            ..self.saved.clone()
        };
        save(&self.dir, &next)?;
        self.unread = false;
        self.saved = next;
        self.close();
        Ok(())
    }

    /// `/bridge`'s `door`.
    pub fn json(&self) -> Value {
        json!({
            "on": self.saved.on,
            "open": self.open.is_some(),
            "port": self.open.as_ref().map(|o| o.0),
            "inUse": self.in_use,
            "why": self.why(),
            "told": self.saved.told,
            "last": self.saved.last,
            "unreadable": self.shut.map(|s| match s {
                Shut::Own => FILE,
                Shut::Settings => crate::settings::FILE,
            }),
        })
    }
}

/// One byte more than ours can have, at most.
fn read(dir: &Path) -> std::io::Result<Vec<u8>> {
    use std::io::Read;
    let mut b = Vec::new();
    let f = std::fs::File::open(dir.join(FILE))?;
    f.take(MOST + 1).read_to_end(&mut b)?;
    Ok(b)
}

/// On the disk before it counts: an "off" that a power cut took back would be "on".
fn save(dir: &Path, s: &Saved) -> std::io::Result<()> {
    crate::pairing::save_private(dir, FILE, &s.bytes())
}

/// `off` in the place of a file that makes no sense, which is copied aside. At no moment is there none: that
/// would be "on" at the next start. If it cannot be replaced it stays, without a copy, and is found again then.
fn replace(dir: &Path, off: &Saved, why: &str, now: u64) {
    let aside = format!("{FILE}.unusable-{now}");
    let copy = dir.join(&aside);
    let kept = std::fs::copy(dir.join(FILE), &copy).is_ok();
    let kept = if kept { aside.as_str() } else { "nowhere" };
    match save(dir, off) {
        Ok(()) => elogln!("{FILE}: {why}; copied to {kept}, and browsers do not connect by themselves until that is turned on again"),
        Err(e) => {
            let _ = std::fs::remove_file(&copy);
            elogln!("{FILE}: {why}, and it could not be replaced ({e}); browsers do not connect by themselves");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dir(name: &str) -> crate::relay_host::testkit::Dir {
        crate::relay_host::testkit::dir(&format!("door-{name}"))
    }

    /// (on, unreadable) as the page is told.
    fn told(d: &Door) -> (bool, Value) {
        let j = d.json();
        assert_eq!(
            (&j["open"], &j["port"]),
            (&json!(false), &Value::Null),
            "nobody opened it"
        );
        (j["on"].as_bool().unwrap(), j["unreadable"].clone())
    }

    #[test]
    fn it_is_on_until_the_owner_turns_it_off() {
        let d = dir("choice");
        let mut door = Door::load(&d.0, true, 5);
        assert_eq!(told(&door), (true, Value::Null));
        assert!(!d.0.join(FILE).exists(), "nothing to remember");
        door.change(br#"{"on":false}"#).unwrap();
        assert_eq!(told(&door), (false, Value::Null));
        let again = Door::load(&d.0, true, 6);
        assert_eq!(told(&again), (false, Value::Null));
        door.change(br#"{"on":true,"told":true}"#).unwrap();
        let again = Door::load(&d.0, true, 7);
        assert_eq!(told(&again), (true, Value::Null));
        assert_eq!(again.json()["told"], true);
        assert!(!d.0.join("door.json.tmp").exists());
    }

    #[test]
    fn a_page_asks_for_exactly_this() {
        let d = dir("ask");
        let mut door = Door::load(&d.0, true, 5);
        for bad in [
            "",
            "{}",
            "[]",
            "null",
            r#"{"on":1}"#,
            r#"{"on":null}"#,
            r#"{"told":false}"#,
            r#"{"on":false,"port":1}"#,
            r#"{"on":false,"last":[]}"#,
        ] {
            assert!(matches!(door.change(bad.as_bytes()), Err(None)), "{bad}");
        }
        assert_eq!(told(&door), (true, Value::Null));
        assert!(!d.0.join(FILE).exists());
    }

    #[test]
    fn who_asks_for_an_open_door() {
        for on in [r#"{"on":true}"#, r#"{"told":true,"on":true}"#] {
            assert!(Door::asks_on(on.as_bytes()), "{on}");
        }
        for not in [
            "",
            "[]",
            "true",
            r#"{"on":false}"#,
            r#"{"told":true}"#,
            r#"{"on":false,"told":true}"#,
        ] {
            assert!(!Door::asks_on(not.as_bytes()), "{not}");
        }
    }

    #[test]
    fn what_is_written_is_read_and_nothing_else() {
        let s = Saved {
            on: false,
            told: true,
            last: (1..=8).collect(),
        };
        assert_eq!(Saved::parse(&s.bytes()), Ok(s.clone()));
        for bad in [
            "",
            "{",
            "[]",
            r#"{"v":2,"on":true,"told":true,"last":[]}"#,
            r#"{"on":true,"told":true,"last":[]}"#,
            r#"{"v":1,"told":true,"last":[]}"#,
            r#"{"v":1,"on":"no","told":true,"last":[]}"#,
            r#"{"v":1,"on":true,"last":[]}"#,
            r#"{"v":1,"on":true,"told":true}"#,
            r#"{"v":1,"on":true,"told":true,"last":[-1]}"#,
            r#"{"v":1,"on":true,"told":true,"last":[1,2,3,4,5,6,7,8,9]}"#,
            r#"{"v":1,"on":true,"told":true,"last":[],"x":1}"#,
        ] {
            assert!(Saved::parse(bad.as_bytes()).is_err(), "{bad}");
        }
        let long = [&s.bytes()[..], &[b' '; MOST as usize]].concat();
        assert!(serde_json::from_slice::<Value>(&long).is_ok());
        assert!(Saved::parse(&long).is_err());
    }

    /// The file may have said "off".
    #[test]
    fn an_unreadable_file_is_off_now_and_at_the_next_start() {
        let d = dir("broken");
        std::fs::write(d.0.join(FILE), b"{\"v\":1,\"on\":fal").unwrap();
        let door = Door::load(&d.0, true, 5);
        assert_eq!(told(&door), (false, json!(FILE)));
        assert_eq!(
            std::fs::read(d.0.join("door.json.unusable-5")).unwrap(),
            b"{\"v\":1,\"on\":fal"
        );
        let mut next = Door::load(&d.0, true, 6);
        assert_eq!(told(&next), (false, Value::Null));
        next.change(br#"{"on":true}"#).unwrap();
        assert_eq!(told(&Door::load(&d.0, true, 7)), (true, Value::Null));
    }

    fn copies(d: &Path) -> usize {
        let all = std::fs::read_dir(d).unwrap();
        all.filter(|f| {
            let name = f.as_ref().unwrap().file_name();
            name.to_str().unwrap().contains(".unusable-")
        })
        .count()
    }

    /// Something else has it for the moment. A directory in its place cannot be read either, on any system.
    #[test]
    fn a_file_that_cannot_be_read_is_left_alone_and_off_for_this_run() {
        let d = dir("place");
        std::fs::create_dir(d.0.join(FILE)).unwrap();
        for settings in [true, false] {
            let mut door = Door::load(&d.0, settings, 5);
            let which = if settings { FILE } else { "settings.json" };
            assert_eq!(told(&door), (false, json!(which)));
            assert!(d.0.join(FILE).is_dir());
            assert_eq!(copies(&d.0), 0);
            // it can be written again, but nobody has chosen
            std::fs::remove_dir(d.0.join(FILE)).unwrap();
            let there = Saved::default().bytes();
            std::fs::write(d.0.join(FILE), &there).unwrap();
            assert!(matches!(door.change(br#"{"told":true}"#), Err(Some(_))));
            assert_eq!(std::fs::read(d.0.join(FILE)).unwrap(), there);
            assert_eq!(told(&Door::load(&d.0, true, 6)), (true, Value::Null));
            // now the owner has
            door.change(br#"{"on":false}"#).unwrap();
            assert!(!told(&Door::load(&d.0, true, 7)).0);
            door.change(br#"{"told":true}"#).unwrap();
            std::fs::remove_file(d.0.join(FILE)).unwrap();
            std::fs::create_dir(d.0.join(FILE)).unwrap();
        }
    }

    #[test]
    fn a_file_that_cannot_be_replaced_stays_and_is_off_again() {
        let d = dir("stuck");
        std::fs::write(d.0.join(FILE), b"x").unwrap();
        // nothing can be written there
        std::fs::create_dir(d.0.join("door.json.tmp")).unwrap();
        for now in [5, 6] {
            let mut door = Door::load(&d.0, true, now);
            assert_eq!(told(&door), (false, json!(FILE)));
            assert!(matches!(door.change(br#"{"on":true}"#), Err(Some(_))));
            assert_eq!(told(&door), (false, json!(FILE)), "not saved, not on");
            assert_eq!(std::fs::read(d.0.join(FILE)).unwrap(), b"x");
            assert_eq!(copies(&d.0), 0, "none for each start");
        }
        // turned on again by the owner in the same run
        let d = dir("again");
        std::fs::write(d.0.join(FILE), b"x").unwrap();
        let mut door = Door::load(&d.0, true, 5);
        door.change(br#"{"told":true}"#).unwrap();
        assert_eq!(told(&door), (false, json!(FILE)));
        door.change(br#"{"on":true}"#).unwrap();
        assert_eq!(told(&door), (true, Value::Null));
    }

    #[test]
    fn settings_that_cannot_be_read_are_said_too() {
        let d = dir("settings");
        let mut door = Door::load(&d.0, false, 5);
        assert_eq!(told(&door).1, json!("settings.json"));
        door.change(br#"{"on":true}"#).unwrap();
        assert_eq!(told(&door).1, json!("settings.json"), "still");
    }

    #[tokio::test]
    async fn it_is_open_only_while_it_is_wanted() {
        let d = dir("open");
        let task = || tokio::spawn(std::future::pending());
        let says = |d: &Door| {
            let j = d.json();
            (
                j["open"].clone(),
                j["port"].clone(),
                j["inUse"].clone(),
                j["why"].clone(),
            )
        };
        let shut = |why| (json!(false), Value::Null, json!([]), why);
        let mut door = Door::load(&d.0, true, 5);
        // nobody has heard of it yet
        assert!(!door.wanted() && !door.waits());
        assert_eq!(says(&door), shut(json!("untold")));
        door.tried(Some((16_683, task())), vec![]);
        assert_eq!((says(&door), door.gave(5)), (shut(json!("untold")), None));
        door.change(br#"{"told":true}"#).unwrap();
        assert!(door.wanted() && !door.is_open() && door.waits());
        assert_eq!(says(&door), shut(Value::Null));
        door.tried(None, PORTS.to_vec());
        assert!(!door.waits(), "all taken: not again and again");
        assert_eq!(
            says(&door),
            (json!(false), Value::Null, json!(PORTS), json!("ports"))
        );
        door.tried(Some((21_683, task())), vec![16_683]);
        assert_eq!(
            says(&door),
            (json!(true), json!(21_683), json!([16_683]), Value::Null)
        );
        assert!(!door.waits(), "open");
        for t in 1..=10 {
            assert_eq!(door.gave(t), Some(()));
        }
        assert_eq!(door.json()["last"], json!([3, 4, 5, 6, 7, 8, 9, 10]));
        let again = Door::load(&d.0, true, 6);
        assert_eq!(again.json()["last"], door.json()["last"], "kept");
        assert!(again.wanted(), "told is kept too");
        // turned off, and what is opened too late is closed again
        door.change(br#"{"on":false}"#).unwrap();
        assert_eq!((door.wanted(), door.gave(11)), (false, None));
        assert!(door.close(), "it was open");
        assert!(!door.close(), "and is not now");
        assert!(!door.waits(), "off");
        assert_eq!(says(&door), shut(Value::Null));
        let late = task();
        let ends = late.abort_handle();
        door.tried(Some((16_683, late)), vec![]);
        assert_eq!(says(&door), shut(Value::Null));
        for _ in 0..100 {
            tokio::task::yield_now().await;
        }
        assert!(ends.is_finished());
    }

    #[test]
    fn a_file_that_says_nothing_opens_nothing() {
        let d = dir("never");
        std::fs::write(d.0.join(FILE), b"x").unwrap();
        let mut door = Door::load(&d.0, true, 5);
        door.change(br#"{"told":true}"#).unwrap();
        assert!(!door.wanted(), "still off");
        door.change(br#"{"on":true}"#).unwrap();
        assert!(door.wanted());
        let mut door = Door::load(&d.0, false, 6);
        door.change(br#"{"on":true}"#).unwrap();
        assert!(!door.wanted(), "the settings are not known");
    }

    /// A bridge of before reads its settings as ever, beside this file.
    #[test]
    fn the_settings_file_is_not_touched() {
        let d = dir("beside");
        let old = br#"{"v":1,"fetch":false}"#;
        let f = d.0.join(crate::settings::FILE);
        std::fs::write(&f, old).unwrap();
        let before = crate::settings::load(&d.0, 5);
        let mut door = Door::load(&d.0, true, 5);
        door.change(br#"{"on":false}"#).unwrap();
        assert_eq!(std::fs::read(&f).unwrap(), old);
        assert_eq!(crate::settings::load(&d.0, 6), before);
    }
}
