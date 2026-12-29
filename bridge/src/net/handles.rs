// Handles: 128 random bits that stand for a file, a folder or a source, for one asker. They say nothing about what they stand for,
// are good for that asker only, and end with the bridge.

use super::{id, Remote};
use rand::RngCore;
use std::collections::HashMap;
use std::sync::Arc;

/// Per asker, in all, and how long one lives unused.
pub const PER_KEY: usize = 20_000;
pub const IN_ALL: usize = 100_000;
pub const UNUSED_MS: u64 = 2 * 3600 * 1000;

/// What a handle stands for.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub enum What {
    File(Remote),
    Folder { source: String, folder: String },
    Source(String),
}

/// On which network, by its place in the list of drivers.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct Thing {
    pub net: usize,
    pub what: What,
}

impl Thing {
    fn letter(&self) -> char {
        match self.what {
            What::File(_) => 'f',
            What::Folder { .. } => 'd',
            What::Source(_) => 'p',
        }
    }
}

/// Who asks: the owner's own screens, or a key the page makes anew at each start of a plugin.
#[derive(Clone, Debug, Default, PartialEq, Eq, Hash)]
pub struct Asker(Option<String>);

impl Asker {
    pub fn parse(v: Option<&str>) -> Option<Asker> {
        match v {
            None => Some(Asker(None)),
            Some(k) => id::bytes(k).map(|_| Asker(Some(k.into()))),
        }
    }
}

#[derive(Default)]
struct Held {
    /// With when it was last used.
    things: HashMap<String, (Arc<Thing>, u64)>,
    of: HashMap<Arc<Thing>, String>,
}

#[derive(Default)]
pub struct Handles {
    by: HashMap<Asker, Held>,
}

/// 128 bits as text.
pub fn random() -> String {
    let mut b = [0u8; 16];
    rand::rng().fill_bytes(&mut b);
    id::text(&b)
}

impl Handles {
    /// The same thing has the same handle for the same asker while it lives.
    pub fn give(&mut self, who: &Asker, t: Thing, now: u64) -> String {
        self.give_within(who, t, now, PER_KEY, IN_ALL)
    }

    fn give_within(
        &mut self,
        who: &Asker,
        t: Thing,
        now: u64,
        per_key: usize,
        in_all: usize,
    ) -> String {
        if let Some(held) = self.by.get_mut(who) {
            if let Some(h) = held.of.get(&t).cloned() {
                if let Some(x) = held.things.get_mut(&h) {
                    x.1 = now;
                }
                return h;
            }
        }
        // some at a time, so that a full table is not searched for every row
        if self.by.get(who).is_some_and(|h| h.things.len() >= per_key) {
            self.drop_oldest(Some(who), per_key / 10 + 1);
        }
        if self.len() >= in_all {
            self.drop_oldest(None, in_all / 10 + 1);
        }
        let h = format!("n{}_{}", t.letter(), random());
        let t = Arc::new(t);
        let held = self.by.entry(who.clone()).or_default();
        held.of.insert(t.clone(), h.clone());
        held.things.insert(h.clone(), (t, now));
        h
    }

    pub fn get(&mut self, who: &Asker, h: &str, now: u64) -> Option<Arc<Thing>> {
        let x = self.by.get_mut(who)?.things.get_mut(h)?;
        if now.saturating_sub(x.1) > UNUSED_MS {
            return None;
        }
        x.1 = now;
        Some(x.0.clone())
    }

    pub fn len(&self) -> usize {
        self.by.values().map(|h| h.things.len()).sum()
    }

    /// Every handle of a network, when it is turned off.
    pub fn forget(&mut self, net: usize) {
        self.keep(|t, _| t.net != net);
    }

    pub fn sweep(&mut self, now: u64) {
        self.keep(|_, used| now.saturating_sub(used) <= UNUSED_MS);
    }

    fn keep(&mut self, f: impl Fn(&Thing, u64) -> bool) {
        for held in self.by.values_mut() {
            held.things.retain(|_, (t, used)| f(t, *used));
            let things = &held.things;
            held.of.retain(|_, h| things.contains_key(h));
        }
        self.by.retain(|_, h| !h.things.is_empty());
    }

    fn drop_oldest(&mut self, who: Option<&Asker>, n: usize) {
        // numbers only are sorted: they say up to when a handle goes
        let one = |k: &Asker| who.is_none_or(|w| w == k);
        let held = self.by.iter().filter(|x| one(x.0));
        let mut used: Vec<u64> = held
            .flat_map(|x| x.1.things.values().map(|t| t.1))
            .collect();
        used.sort_unstable();
        let Some(last) = used.get(n.min(used.len()).wrapping_sub(1)).copied() else {
            return;
        };
        let mut left = n;
        for (_, held) in self.by.iter_mut().filter(|x| one(x.0)) {
            let Held { things, of } = held;
            things.retain(|_, (t, used)| {
                let goes = left > 0 && *used <= last;
                if goes {
                    left -= 1;
                    of.remove(t);
                }
                !goes
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn source(n: u64) -> Thing {
        Thing {
            net: (n % 2) as usize,
            what: What::Source(n.to_string()),
        }
    }
    fn key(n: u8) -> Asker {
        Asker::parse(Some(&id::text(&[n; 16]))).unwrap()
    }

    #[test]
    fn a_handle_is_good_for_its_asker_only() {
        let mut h = Handles::default();
        let (a, b, own) = (key(1), key(2), Asker::default());
        let x = h.give(&a, source(1), 0);
        assert!(x.starts_with("np_") && x.len() == 25);
        assert_eq!(h.give(&a, source(1), 1), x);
        assert_eq!(h.get(&a, &x, 1).as_deref(), Some(&source(1)));
        assert_eq!(h.get(&b, &x, 1), None);
        assert_eq!(h.get(&own, &x, 1), None);
        assert_ne!(h.give(&b, source(1), 1), x);
        for bad in ["", "abc", "0000000000000000000000000"] {
            assert_eq!(Asker::parse(Some(bad)), None);
        }
    }

    #[test]
    fn one_ends_when_it_is_not_used() {
        let mut h = Handles::default();
        let a = key(1);
        let (x, y) = (h.give(&a, source(1), 0), h.give(&a, source(2), 0));
        assert!(h.get(&a, &x, UNUSED_MS).is_some());
        assert!(h.get(&a, &y, UNUSED_MS + 1).is_none());
        assert!(h.get(&a, &x, 2 * UNUSED_MS).is_some());
        h.sweep(2 * UNUSED_MS);
        assert_eq!(h.len(), 1);
        h.forget(0);
        assert_eq!(h.len(), 1);
        h.forget(1);
        assert_eq!(h.len(), 0);
    }

    #[test]
    fn the_oldest_unused_go_first() {
        let mut h = Handles::default();
        let (a, b) = (key(1), key(2));
        let all: Vec<_> = (0..20)
            .map(|n| h.give_within(&a, source(n), n, 20, 30))
            .collect();
        assert!(h.get(&a, &all[0], 50).is_some()); // used again
        let new = h.give_within(&a, source(20), 51, 20, 30);
        assert!(h.get(&a, &all[1], 51).is_none() && h.get(&a, &all[0], 51).is_some());
        assert!(h.get(&a, &new, 51).is_some());
        // another asker's, until the bridge itself is full
        for n in 0..40 {
            h.give_within(&b, source(n), 60 + n, 20, 30);
            assert!(h.len() <= 30);
        }
    }
}
