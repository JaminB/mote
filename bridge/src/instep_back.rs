//! What linked Motes removed from the library here (#446), for the owner to put back. A tombstone holds nothing of what was
//! there, so the documents are kept beside it, bounded, for 30 days: `<data>/sync-back.json`, there only while there is
//! something in it. It outlives the switch, since that is what an owner turns off first; the device removed ends it.

use crate::{
    cache::is_hex_hash,
    instep::{is_list, Gone},
    library::{write, Lib},
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

pub const FILE: &str = "sync-back.json";
const VERSION: u64 = 1;
const KEEP_MS: u64 = 30 * 86_400_000;
/// As many as other Motes may add here, and as much as the library may grow by them.
const THINGS: usize = 5200;
const BYTES: usize = 16 << 20;

#[derive(Debug, Serialize, Deserialize)]
pub struct Was {
    /// The Mote that removed it, as the ledger calls it.
    from: String,
    /// When (ms).
    at: u64,
    pub doc: Value,
    /// Had that Mote brought it here itself? Then it is the first to go when it is too much.
    #[serde(default)]
    pub own: bool,
}

#[derive(Debug, Default, Serialize, Deserialize)]
pub struct Back {
    v: u64,
    things: BTreeMap<String, Was>,
    /// Not written down yet.
    #[serde(skip)]
    pub new: bool,
}

impl Back {
    pub fn parse_file(b: &[u8]) -> Result<Back, String> {
        let k: Back = serde_json::from_slice(b).map_err(|e| format!("bad shape: {e}"))?;
        let ok = |(id, w): (&String, &Was)| (is_hex_hash(id) || is_list(id)) && w.doc.is_object();
        match k.v == VERSION && k.things.iter().all(ok) {
            true => Ok(k),
            false => Err("bad entry".into()),
        }
    }

    /// `None`: nothing is kept, and there is no file.
    pub fn file_bytes(&self) -> Option<Vec<u8>> {
        (!self.things.is_empty()).then(|| serde_json::to_vec(self).unwrap_or_default())
    }

    fn only(&mut self, f: impl Fn(&String, &Was) -> bool) {
        let n = self.things.len();
        self.things.retain(|id, w| f(id, w));
        self.new |= self.things.len() != n;
    }

    pub fn keep(&mut self, from: &str, gone: Vec<Gone>, now: u64) {
        if gone.is_empty() {
            return;
        }
        self.new = true;
        self.v = VERSION;
        for (id, doc, own) in gone {
            let (from, at) = (from.to_string(), now);
            self.things.insert(id, Was { from, at, doc, own });
        }
        let size = |w: &Was| w.doc.to_string().len();
        let mut all: usize = self.things.values().map(size).sum();
        if self.things.len() <= THINGS && all <= BYTES {
            return;
        }
        // what the one that removed it had brought, or rounds of that would push out what is the owner's; then the oldest
        let order = self.things.iter().map(|(id, w)| (!w.own, w.at, id.clone()));
        let mut order: Vec<_> = order.collect();
        order.sort_unstable();
        for (_, _, id) in order {
            if self.things.len() <= THINGS && all <= BYTES {
                break;
            }
            all -= self.things.remove(&id).as_ref().map_or(0, size);
        }
    }

    /// As it was when another Mote removed it, while that is kept.
    pub fn get(&self, id: &str, now: u64) -> Option<&Was> {
        let w = self.things.get(id)?;
        (w.at.saturating_add(KEEP_MS) > now).then_some(w)
    }

    /// Is something of it here again?
    pub fn here(&self, lib: &Lib) -> bool {
        let live = |id: &String| lib.items.get(id).is_some_and(|i| !i.tomb);
        self.things.keys().any(live)
    }

    /// As if added now: with no ledger that knows of the removal, only that says that it came after it.
    pub fn added(&mut self, from: &str, now: u64) {
        for (id, w) in self.things.iter_mut().filter(|(_, w)| w.from == from) {
            if let Some(d) = w.doc.as_object_mut().filter(|_| !is_list(id)) {
                d.insert("added".into(), now.into());
            }
        }
    }

    /// Without what is too old, of a device that is gone, or here again.
    pub fn prune(&mut self, lib: &Lib, now: u64) {
        let here = |id: &String| lib.items.get(id).is_some_and(|i| !i.tomb);
        self.only(|id, w| w.at.saturating_add(KEEP_MS) > now && !here(id));
    }

    /// `from` and `to` are one device: `to` from now on.
    pub fn join(&mut self, from: &str, to: &str) {
        for w in self.things.values_mut().filter(|w| w.from == from) {
            w.from = to.into();
            self.new = true;
        }
    }

    pub fn devices(&mut self, all: &BTreeSet<String>) {
        self.only(|_, w| all.contains(&w.from));
    }

    pub fn count(&self, from: &str) -> usize {
        self.things.values().filter(|w| w.from == from).count()
    }

    /// Into the library again, as it was. -> did all of it fit?
    pub fn put(&mut self, lib: &mut Lib, from: &str, now: u64) -> bool {
        self.prune(lib, now);
        for (id, w) in self.things.iter().filter(|(_, w)| w.from == from) {
            let d = w.doc.as_object().cloned().unwrap_or_default();
            let _ = write(lib, id, d, now); // what does not fit stays here
        }
        self.prune(lib, now);
        self.count(from) == 0
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const T: u64 = 1_800_000_000_000;

    fn id(n: usize) -> String {
        format!("{n:040x}")
    }
    fn film(n: usize) -> Gone {
        let d = json!({ "h": id(n), "u": T, "n": format!("Film {n}"), "w": { "0": 5 } });
        (id(n), d, false)
    }

    #[test]
    fn it_is_kept_for_a_month_or_until_it_is_here_again() {
        let (mut k, mut lib) = (Back::default(), Lib::default());
        assert!(k.file_bytes().is_none());
        k.keep("a", vec![film(1), film(2)], T);
        k.keep("b", vec![film(3)], T + 5);
        assert!(k.new && k.count("a") == 2 && k.count("b") == 1);
        let mut k = Back::parse_file(&k.file_bytes().unwrap()).unwrap();
        assert!(!k.new);
        assert!(k.put(&mut lib, "b", T + 9) && k.new);
        assert_eq!((k.count("a"), k.count("b")), (2, 0));
        let doc = crate::library::one(&lib, &id(3)).unwrap();
        let doc: Value = serde_json::from_str(&doc).unwrap();
        assert_eq!(
            (&doc["w"], &doc["n"]),
            (&json!({ "0": 5 }), &json!("Film 3"))
        );
        // added again by hand
        let page = json!({ "full": false, "items": [film(1).1] }).to_string();
        crate::library::push(&mut lib, page.as_bytes(), T).unwrap();
        k.prune(&lib, T + KEEP_MS - 1);
        assert_eq!(k.count("a"), 1);
        k.prune(&lib, T + KEEP_MS);
        assert!(k.count("a") == 0 && k.file_bytes().is_none());
        k.keep("a", vec![film(7)], T);
        k.new = false;
        k.join("c", "b");
        assert!(!k.new);
        k.join("a", "b");
        assert!(k.new && k.count("b") == 1);
        k.devices(&["a".to_string()].into());
        assert_eq!(k.count("b"), 0);
    }

    #[test]
    fn the_oldest_goes_when_it_is_too_much_and_a_bad_file_is_refused() {
        let mut k = Back::default();
        k.keep("a", vec![film(1)], T);
        k.keep("a", (2..THINGS + 2).map(film).collect(), T + 1);
        assert!(k.count("a") == THINGS && !k.things.contains_key(&id(1)));
        // of its own things none pushes out another one
        let own = |n: usize| (id(n), json!({}), true);
        k.keep("b", vec![own(9001), own(9002)], T + 2);
        assert!(k.count("a") == THINGS && k.count("b") == 0);
        let big = |n: usize| (id(n), json!({ "n": "x".repeat(BYTES / 2) }), false);
        k.keep("a", vec![big(1), big(2)], T + 2);
        assert_eq!(k.count("a"), 1);
        for bad in [
            json!({ "v": 2, "things": {} }),
            json!({ "v": 1, "things": { "../x": { "from": "a", "at": 1, "doc": {} } } }),
            json!({ "v": 1, "things": { id(1): { "from": "a", "at": 1, "doc": 5 } } }),
            json!([]),
        ] {
            assert!(Back::parse_file(bad.to_string().as_bytes()).is_err());
        }
    }
}
