//! Who is looking at what: the page's viewing leases (`PUT /viewing`), kept in memory only.
//!
//! A page holds one lease per page load: the files a player is showing (`watch`) and the ones a
//! player holds but nobody is looking at (`idle`: paused for a while, ended, paused in a hidden tab).
//! A lease ends when the page releases it or after `LEASE_SECS` without a heartbeat. The bridge
//! fetches a stream-mode file only while it is watched (`file_active`), so it never sits seeding.

use crate::cache::is_hex_hash;
use serde_json::Value;
use std::collections::HashMap;

pub const LEASE_SECS: u64 = 90;
/// After a page lets go of a file, reads that just ended do not count as watching for this long: longer
/// than the read grace (`store::READ_GRACE_SECS`), since the player's last read may end a moment later.
pub const RELEASED_SECS: u64 = 45;
/// Releases remembered at once (the oldest goes first).
const MAX_RELEASED: usize = 256;
pub const MAX_CLIENTS: usize = 16;
pub const MAX_ENTRIES: usize = 8;
pub const BODY_LIMIT: usize = 4096;
/// No torrent the bridge can hold has more files than this.
pub const MAX_INDEX: u64 = 100_000;

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Lease {
    pub watch: Vec<(String, usize)>,
    pub idle: Vec<(String, usize)>,
    /// Unix seconds; set by `Viewers::set`.
    pub until: u64,
}

impl Lease {
    pub fn is_empty(&self) -> bool {
        self.watch.is_empty() && self.idle.is_empty()
    }

    /// Every info-hash the lease names.
    pub fn hashes(&self) -> impl Iterator<Item = &str> {
        self.watch.iter().chain(&self.idle).map(|(h, _)| h.as_str())
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct LeaseView {
    /// Some live lease watches the file.
    pub watch: bool,
    /// Some live lease holds it idle.
    pub idle: bool,
    /// A page let go of it a moment ago, and no lease names it since.
    pub released: bool,
}

#[derive(Default, Debug)]
pub struct Viewers {
    clients: HashMap<String, Lease>,
    /// Files a page let go of -> until when that is remembered.
    released: HashMap<(String, usize), u64>,
}

fn entries(v: Option<&Value>, what: &str) -> Result<Vec<(String, usize)>, String> {
    let Some(Value::Array(a)) = v else {
        return Err(format!("{what} must be a list"));
    };
    if a.len() > MAX_ENTRIES {
        return Err(format!("{what}: at most {MAX_ENTRIES} files"));
    }
    let mut out: Vec<(String, usize)> = Vec::new();
    for e in a {
        let pair = match e {
            Value::Array(p) if p.len() == 2 => p,
            _ => return Err(format!("{what}: each entry is [info-hash, file index]")),
        };
        let h = match &pair[0] {
            Value::String(s) if is_hex_hash(s) => s.clone(),
            _ => return Err(format!("{what}: bad info-hash")),
        };
        let i = match pair[1].as_u64() {
            Some(i) if i <= MAX_INDEX => i as usize,
            _ => return Err(format!("{what}: bad file index")),
        };
        if !out.contains(&(h.clone(), i)) {
            out.push((h, i));
        }
    }
    Ok(out)
}

/// `{"client":"<16 lowercase hex>","watch":[["<40 hex>",<idx>],...],"idle":[...]}` and nothing else.
pub fn parse(body: &[u8]) -> Result<(String, Lease), String> {
    if body.len() > BODY_LIMIT {
        return Err("body too large".into());
    }
    let v: Value = serde_json::from_slice(body).map_err(|_| "body must be a JSON object")?;
    let Value::Object(m) = v else {
        return Err("body must be a JSON object".into());
    };
    if let Some(k) = m
        .keys()
        .find(|k| !matches!(k.as_str(), "client" | "watch" | "idle"))
    {
        return Err(format!("unknown field {k:?}"));
    }
    let client = match m.get("client") {
        Some(Value::String(s))
            if s.len() == 16
                && s.bytes()
                    .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) =>
        {
            s.clone()
        }
        _ => return Err("client must be 16 lowercase hex digits".into()),
    };
    let watch = entries(m.get("watch"), "watch")?;
    let idle: Vec<(String, usize)> = entries(m.get("idle"), "idle")?
        .into_iter()
        .filter(|e| !watch.contains(e))
        .collect();
    Ok((
        client,
        Lease {
            watch,
            idle,
            until: 0,
        },
    ))
}

/// A file counts as being looked at: a lease watches it, or (for pages that send no lease) a page is in
/// touch, no lease holds it idle, and it has open readers or (unless a page just let go of it) had one
/// a moment ago.
pub fn file_active(open: bool, recent: bool, page_alive: bool, v: LeaseView) -> bool {
    v.watch || (page_alive && !v.idle && (open || (recent && !v.released)))
}

impl Viewers {
    /// Replace one client's lease; an empty lease ends it. Answers the lease it replaced.
    pub fn set(
        &mut self,
        now: u64,
        client: String,
        mut lease: Lease,
    ) -> Result<Option<Lease>, &'static str> {
        self.sweep(now);
        if lease.is_empty() {
            let old = self.clients.remove(&client);
            self.note_released(now, old.as_ref(), &lease);
            return Ok(old);
        }
        if !self.clients.contains_key(&client) && self.clients.len() >= MAX_CLIENTS {
            return Err("too many pages are watching at once");
        }
        lease.until = now + LEASE_SECS;
        let old = self.clients.get(&client).cloned();
        self.note_released(now, old.as_ref(), &lease);
        self.clients.insert(client, lease);
        Ok(old)
    }

    /// Files the old lease named and the new one does not are released; a named one no longer is.
    fn note_released(&mut self, now: u64, old: Option<&Lease>, new: &Lease) {
        let files = |l: &Lease| -> Vec<(String, usize)> {
            l.watch.iter().chain(&l.idle).cloned().collect()
        };
        let named = files(new);
        for f in &named {
            self.released.remove(f);
        }
        for f in old.map(files).unwrap_or_default() {
            if named.contains(&f) {
                continue;
            }
            if self.released.len() >= MAX_RELEASED {
                let first = self.released.iter().min_by_key(|(_, t)| **t);
                if let Some(k) = first.map(|(k, _)| k.clone()) {
                    self.released.remove(&k);
                }
            }
            self.released.insert(f, now + RELEASED_SECS);
        }
    }

    pub fn sweep(&mut self, now: u64) {
        self.clients.retain(|_, l| l.until > now);
        self.released.retain(|_, t| *t > now);
    }

    fn live(&self, now: u64) -> impl Iterator<Item = &Lease> {
        self.clients.values().filter(move |l| l.until > now)
    }

    pub fn view(&self, now: u64, hash: &str, idx: usize) -> LeaseView {
        let has = |v: &[(String, usize)]| v.iter().any(|(h, i)| h == hash && *i == idx);
        let mut out = LeaseView::default();
        for l in self.live(now) {
            out.watch |= has(&l.watch);
            out.idle |= has(&l.idle);
        }
        out.released = !out.watch
            && !out.idle
            && self
                .released
                .get(&(hash.to_string(), idx))
                .is_some_and(|t| *t > now);
        out
    }

    pub fn watching_any(&self, now: u64) -> bool {
        self.live(now).any(|l| !l.watch.is_empty())
    }

    #[cfg(test)]
    fn len(&self) -> usize {
        self.clients.len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const H: &str = "08ada5a7a6183aae1e09d831df6748d566095a10";
    const H2: &str = "c9e15763f722f23e98a29decdfae341b98d53056";

    fn body(client: &str, watch: &str, idle: &str) -> Vec<u8> {
        format!(r#"{{"client":"{client}","watch":{watch},"idle":{idle}}}"#).into_bytes()
    }

    #[test]
    fn parse_accepts_a_lease_and_dedupes() {
        let (c, l) = parse(&body(
            "0123456789abcdef",
            &format!(r#"[["{H}",0],["{H}",0],["{H2}",3]]"#),
            &format!(r#"[["{H}",0],["{H}",1]]"#),
        ))
        .unwrap();
        assert_eq!(c, "0123456789abcdef");
        assert_eq!(l.watch, vec![(H.into(), 0), (H2.into(), 3)]);
        assert_eq!(l.idle, vec![(H.into(), 1)], "watch wins over idle");
        let (_, l) = parse(&body("0123456789abcdef", "[]", "[]")).unwrap();
        assert!(l.is_empty());
    }

    #[test]
    fn parse_refuses_anything_else() {
        let ok = "0123456789abcdef";
        let nine: Vec<String> = (0..9).map(|i| format!(r#"["{H}",{i}]"#)).collect();
        let nine = format!("[{}]", nine.join(","));
        for bad in [
            b"".to_vec(),
            b"[]".to_vec(),
            b"null".to_vec(),
            body("0123456789ABCDEF", "[]", "[]"),
            body("0123456789abcde", "[]", "[]"),
            body("0123456789abcdeg", "[]", "[]"),
            format!(r#"{{"client":"{ok}","watch":[]}}"#).into_bytes(),
            format!(r#"{{"client":"{ok}","watch":[],"idle":[],"path":"C:\\"}}"#).into_bytes(),
            body(ok, &nine, "[]"),
            body(ok, "[]", &nine),
            body(ok, r#"[["../x",0]]"#, "[]"),
            body(ok, &format!(r#"[["{}",0]]"#, H.to_uppercase()), "[]"),
            body(ok, &format!(r#"[["{H}",100001]]"#), "[]"),
            body(ok, &format!(r#"[["{H}",-1]]"#), "[]"),
            body(ok, &format!(r#"[["{H}",1.5]]"#), "[]"),
            body(ok, &format!(r#"[["{H}"]]"#), "[]"),
            body(ok, &format!(r#"[["{H}",1,2]]"#), "[]"),
            body(ok, &format!(r#"{{"{H}":1}}"#), "[]"),
            vec![b' '; BODY_LIMIT + 1],
        ] {
            assert!(
                parse(&bad).is_err(),
                "accepted {}",
                String::from_utf8_lossy(&bad)
            );
        }
        assert!(parse(&body(ok, &format!(r#"[["{H}",100000]]"#), "[]")).is_ok());
    }

    fn lease(watch: &[(&str, usize)], idle: &[(&str, usize)]) -> Lease {
        let v = |x: &[(&str, usize)]| x.iter().map(|(h, i)| (h.to_string(), *i)).collect();
        Lease {
            watch: v(watch),
            idle: v(idle),
            until: 0,
        }
    }

    #[test]
    fn leases_expire_union_and_release() {
        let mut v = Viewers::default();
        assert!(v
            .set(100, "a".into(), lease(&[(H, 0)], &[]))
            .unwrap()
            .is_none());
        assert!(v
            .set(100, "b".into(), lease(&[], &[(H, 0), (H, 1)]))
            .is_ok());
        assert_eq!(
            v.view(150, H, 0),
            LeaseView {
                watch: true,
                idle: true,
                released: false
            }
        );
        assert!(v.watching_any(150));
        assert_eq!(v.view(150, H, 2), LeaseView::default());
        // the heartbeat keeps a lease; without one it ends after LEASE_SECS
        assert_eq!(v.view(100 + LEASE_SECS, H, 0), LeaseView::default());
        assert!(!v.watching_any(100 + LEASE_SECS));
        v.sweep(100 + LEASE_SECS);
        assert_eq!(v.len(), 0);
        // an empty lease releases at once and hands back the old one
        v.set(200, "a".into(), lease(&[(H2, 4)], &[])).unwrap();
        let old = v.set(201, "a".into(), Lease::default()).unwrap().unwrap();
        assert_eq!(old.hashes().collect::<Vec<_>>(), [H2]);
        assert!(!v.watching_any(201));
    }

    #[test]
    fn the_seventeenth_client_is_refused_until_one_expires() {
        let mut v = Viewers::default();
        for i in 0..MAX_CLIENTS {
            v.set(10, format!("c{i}"), lease(&[(H, 0)], &[])).unwrap();
        }
        assert!(v.set(10, "late".into(), lease(&[(H, 0)], &[])).is_err());
        // a client already holding a lease may renew it
        assert!(v.set(11, "c0".into(), lease(&[(H, 1)], &[])).is_ok());
        // a release never counts against the limit
        assert!(v.set(11, "late".into(), Lease::default()).is_ok());
        assert!(v
            .set(10 + LEASE_SECS, "late".into(), lease(&[(H, 0)], &[]))
            .is_ok());
    }

    #[test]
    fn a_release_is_remembered_and_never_ends_another_watch() {
        let mut v = Viewers::default();
        let active = |v: &Viewers, now, i| file_active(false, true, true, v.view(now, H, i));
        v.set(100, "a".into(), lease(&[(H, 0), (H, 1)], &[]))
            .unwrap();
        // one file dropped from a replacement lease: its last read no longer keeps it going
        v.set(110, "a".into(), lease(&[(H, 1)], &[])).unwrap();
        assert!(!active(&v, 110, 0));
        assert!(active(&v, 110, 1));
        // a whole lease released, while another page still watches one of its files
        v.set(111, "b".into(), lease(&[(H, 1)], &[])).unwrap();
        v.set(112, "a".into(), Lease::default()).unwrap();
        assert!(active(&v, 112, 1));
        assert!(!v.view(112, H, 1).released);
        v.set(113, "b".into(), Lease::default()).unwrap();
        assert!(!active(&v, 113, 1));
        // a file nobody ever leased keeps the read grace, and so does a released one later
        assert!(active(&v, 113, 7));
        assert!(active(&v, 113 + RELEASED_SECS, 1));
        // watching it again forgets the release
        v.set(120, "a".into(), lease(&[(H, 0)], &[])).unwrap();
        assert!(v.view(120, H, 0).watch && !v.released.contains_key(&(H.to_string(), 0)));
        // bounded, whatever a page does
        for i in 0..2 * MAX_RELEASED {
            v.set(121, "a".into(), lease(&[(H, i)], &[])).unwrap();
        }
        assert!(v.released.len() <= MAX_RELEASED);
    }

    #[test]
    fn file_active_truth_table() {
        let lv = |watch, idle, released| LeaseView {
            watch,
            idle,
            released,
        };
        let none = lv(false, false, false);
        // a watched file is active even with no reader and no page (the lease is the page)
        assert!(file_active(false, false, false, lv(true, false, false)));
        assert!(file_active(false, false, true, lv(true, true, false)));
        // no lease: open or just-ended readers while a page is in touch, as before leases
        assert!(file_active(true, true, true, none));
        assert!(file_active(false, true, true, none));
        assert!(!file_active(true, true, false, none));
        assert!(!file_active(false, false, true, none));
        // idle: open readers do not count
        assert!(!file_active(true, true, true, lv(false, true, false)));
        // just released: a reader that is still open counts (another page), one that ended does not
        assert!(file_active(true, true, true, lv(false, false, true)));
        assert!(!file_active(false, true, true, lv(false, false, true)));
    }
}
