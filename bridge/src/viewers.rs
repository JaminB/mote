//! Who is looking at what: the page's viewing leases (`PUT /viewing`), kept in memory only.
//!
//! A page holds one lease per page load: the files a player is showing (`watch`) and the ones a
//! player holds but nobody is looking at (`idle`: paused for a while, ended, paused in a hidden tab).
//! A lease ends when the page releases it or after `LEASE_SECS` without a heartbeat. The bridge
//! fetches a stream-mode file only while it is watched (`file_active`), so it never sits seeding.
//!
//! A lease may also name, in `next`, at most `MAX_NEXT` files a page shows the item of (a title's
//! page is open; pressing play would read that file). The bridge pre-rolls them (`store::preroll`):
//! the torrent, if it is loaded, keeps running and the head of the file arrives, so a play starts
//! warm. `next` never counts as watching, never changes a mode, never keeps or adds anything.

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
/// Files one lease may name in `next` (a film's resume point and its start, or a show's next episode).
pub const MAX_NEXT: usize = 2;
/// A file a lease stopped naming in `next` (its page closed, another title opened) is pre-rolled this
/// much longer, so a page closed and opened again in a moment does not stop and start the torrent.
pub const NEXT_GRACE_SECS: u64 = crate::cache::READ_GRACE_SECS;
/// A lease naming the same `next` for this long stops counting: a tab left open on a title's page
/// does not keep its torrent running for ever. A new `next` counts afresh.
pub const NEXT_MAX_SECS: u64 = 10 * 60;
/// Files whose `next` grace is remembered at once (the oldest goes first).
const MAX_NEXT_ENDED: usize = 64;

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Lease {
    pub watch: Vec<(String, usize)>,
    pub idle: Vec<(String, usize)>,
    /// Files the page shows the item of: pre-rolled, never watched (at most `MAX_NEXT`).
    pub next: Vec<(String, usize)>,
    /// Unix seconds; set by `Viewers::set`.
    pub until: u64,
    /// Unix seconds since when the lease names this `next`; set by `Viewers::set`.
    pub next_since: u64,
}

impl Lease {
    pub fn is_empty(&self) -> bool {
        self.watch.is_empty() && self.idle.is_empty() && self.next.is_empty()
    }

    /// Every info-hash the lease names.
    pub fn hashes(&self) -> impl Iterator<Item = &str> {
        self.watch
            .iter()
            .chain(&self.idle)
            .chain(&self.next)
            .map(|(h, _)| h.as_str())
    }

    /// Its `next`, while that still counts at `now` (`NEXT_MAX_SECS`).
    fn next_at(&self, now: u64) -> &[(String, usize)] {
        if now < self.next_since.saturating_add(NEXT_MAX_SECS) {
            &self.next
        } else {
            &[]
        }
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
    /// Files a lease stopped naming in `next` -> until when they are still pre-rolled.
    next_ended: HashMap<(String, usize), u64>,
}

fn entries(v: Option<&Value>, what: &str, max: usize) -> Result<Vec<(String, usize)>, String> {
    let Some(Value::Array(a)) = v else {
        return Err(format!("{what} must be a list"));
    };
    if a.len() > max {
        return Err(format!("{what}: at most {max} files"));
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

/// `{"client":"<16 lowercase hex>","watch":[["<40 hex>",<idx>],...],"idle":[...]}`, optionally
/// `"next":[...]` (at most `MAX_NEXT`, the same pairs), and nothing else. Over the limit, a bad entry
/// or an unknown field refuses the whole body; duplicates are dropped, a file watched is never idle,
/// and one watched or idle is never `next`. A hash the bridge does not hold is accepted here and
/// ignored later.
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
        .find(|k| !matches!(k.as_str(), "client" | "watch" | "idle" | "next"))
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
    let watch = entries(m.get("watch"), "watch", MAX_ENTRIES)?;
    let idle: Vec<(String, usize)> = entries(m.get("idle"), "idle", MAX_ENTRIES)?
        .into_iter()
        .filter(|e| !watch.contains(e))
        .collect();
    let next: Vec<(String, usize)> = match m.get("next") {
        None => Vec::new(),
        v => entries(v, "next", MAX_NEXT)?
            .into_iter()
            .filter(|e| !watch.contains(e) && !idle.contains(e))
            .collect(),
    };
    Ok((
        client,
        Lease {
            watch,
            idle,
            next,
            until: 0,
            next_since: 0,
        },
    ))
}

fn same_files(a: &[(String, usize)], b: &[(String, usize)]) -> bool {
    a.len() == b.len() && a.iter().all(|f| b.contains(f))
}

/// Torrents kept running only for pre-roll, at most: each running torrent holds up to the peer limit
/// (250) of sockets and its files' descriptors, so two pages (a TV and a phone) showing a title each
/// get theirs, and nothing more.
pub const MAX_PREROLL_TORRENTS: usize = 2;
/// Files pre-rolled at once (each holds one of librqbit's blocking permits: `main::BLOCKING_PERMITS`).
pub const MAX_PREROLL_FILES: usize = 2 * MAX_NEXT;

/// Which of `files` (in `next_files`' order) are pre-rolled: those `usable` says may be (the torrent
/// loaded, the file one that wants it), in order, until `MAX_PREROLL_TORRENTS` torrents or
/// `MAX_PREROLL_FILES` files are taken. A file that may not be takes no place.
pub fn pick_prerolls(
    files: &[(String, usize)],
    mut usable: impl FnMut(&str, usize) -> bool,
) -> Vec<(String, usize)> {
    let mut out: Vec<(String, usize)> = Vec::new();
    let mut torrents: Vec<&str> = Vec::new();
    for (h, i) in files {
        if out.len() >= MAX_PREROLL_FILES {
            break;
        }
        let new_torrent = !torrents.contains(&h.as_str());
        if new_torrent && torrents.len() >= MAX_PREROLL_TORRENTS {
            continue;
        }
        if !usable(h, *i) {
            continue;
        }
        if new_torrent {
            torrents.push(h);
        }
        out.push((h.clone(), *i));
    }
    out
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
            self.note_next_ended(now, old.as_ref(), &lease);
            return Ok(old);
        }
        if !self.clients.contains_key(&client) && self.clients.len() >= MAX_CLIENTS {
            return Err("too many pages are watching at once");
        }
        lease.until = now + LEASE_SECS;
        let old = self.clients.get(&client).cloned();
        lease.next_since = match &old {
            Some(o) if same_files(&o.next, &lease.next) => o.next_since,
            _ => now,
        };
        self.note_released(now, old.as_ref(), &lease);
        self.note_next_ended(now, old.as_ref(), &lease);
        self.clients.insert(client, lease);
        Ok(old)
    }

    /// Files the old lease still pre-rolled and the new one does not name in `next` keep their
    /// pre-roll for `NEXT_GRACE_SECS`; a file named again forgets its grace.
    fn note_next_ended(&mut self, now: u64, old: Option<&Lease>, new: &Lease) {
        for f in &new.next {
            self.next_ended.remove(f);
        }
        for f in old.map(|o| o.next_at(now)).unwrap_or_default() {
            if new.next.contains(f) {
                continue;
            }
            if self.next_ended.len() >= MAX_NEXT_ENDED {
                let first = self.next_ended.iter().min_by_key(|(_, t)| **t);
                if let Some(k) = first.map(|(k, _)| k.clone()) {
                    self.next_ended.remove(&k);
                }
            }
            self.next_ended.insert(f.clone(), now + NEXT_GRACE_SECS);
        }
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
        self.next_ended.retain(|_, t| *t > now);
    }

    /// The files pages show next, the newest `next` first (ties by client, so the order is stable),
    /// then those within their grace, the latest ended first; each once. What the bridge pre-rolls of
    /// them is `pick_prerolls`'.
    pub fn next_files(&self, now: u64) -> Vec<(String, usize)> {
        let mut leases: Vec<(&String, &Lease)> = self
            .clients
            .iter()
            .filter(|(_, l)| l.until > now && !l.next_at(now).is_empty())
            .collect();
        leases.sort_by(|a, b| b.1.next_since.cmp(&a.1.next_since).then(a.0.cmp(b.0)));
        let mut ended: Vec<(&(String, usize), &u64)> =
            self.next_ended.iter().filter(|(_, t)| **t > now).collect();
        ended.sort_by(|a, b| b.1.cmp(a.1).then(a.0.cmp(b.0)));
        let mut out: Vec<(String, usize)> = Vec::new();
        let named = leases.iter().flat_map(|(_, l)| l.next_at(now));
        for f in named.chain(ended.into_iter().map(|(f, _)| f)) {
            if !out.contains(f) {
                out.push(f.clone());
            }
        }
        out
    }

    /// Does any live lease, or a grace, name a file of `hash` in `next`? (Cheap: most torrents are
    /// named by none, and then nothing more is asked.)
    pub fn names_next(&self, now: u64, hash: &str) -> bool {
        self.clients
            .values()
            .filter(|l| l.until > now)
            .flat_map(|l| l.next_at(now))
            .chain(
                self.next_ended
                    .iter()
                    .filter(|(_, t)| **t > now)
                    .map(|(f, _)| f),
            )
            .any(|(h, _)| h == hash)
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

    /// How many pages show this file, playing or paused.
    pub fn showing(&self, now: u64, hash: &str, idx: usize) -> usize {
        let has = |v: &[(String, usize)]| v.iter().any(|(h, i)| h == hash && *i == idx);
        self.live(now)
            .filter(|l| has(&l.watch) || has(&l.idle))
            .count()
    }

    /// The info-hashes a live lease watches a file of.
    pub fn watched(&self, now: u64) -> std::collections::HashSet<String> {
        self.live(now)
            .flat_map(|l| l.watch.iter().map(|(h, _)| h.clone()))
            .collect()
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
            ..Lease::default()
        }
    }

    fn with_next(watch: &[(&str, usize)], next: &[(&str, usize)]) -> Lease {
        Lease {
            next: next.iter().map(|(h, i)| (h.to_string(), *i)).collect(),
            ..lease(watch, &[])
        }
    }

    fn next_body(next: &str) -> Vec<u8> {
        format!(r#"{{"client":"0123456789abcdef","watch":[],"idle":[],"next":{next}}}"#)
            .into_bytes()
    }

    #[test]
    fn parse_accepts_next_and_keeps_it_apart() {
        // no `next` at all: exactly as before
        let (_, l) = parse(&body("0123456789abcdef", "[]", "[]")).unwrap();
        assert!(l.next.is_empty());
        let (_, l) = parse(&next_body("[]")).unwrap();
        assert!(
            l.next.is_empty() && l.is_empty(),
            "an empty next is a release"
        );
        let (_, l) = parse(&next_body(&format!(r#"[["{H}",0],["{H2}",100000]]"#))).unwrap();
        assert_eq!(l.next, vec![(H.into(), 0), (H2.into(), 100000)]);
        assert!(!l.is_empty(), "a lease naming only next is held");
        assert_eq!(l.hashes().collect::<Vec<_>>(), [H, H2]);
        // duplicates go, so two of one file fit
        let (_, l) = parse(&next_body(&format!(r#"[["{H}",3],["{H}",3]]"#))).unwrap();
        assert_eq!(l.next, vec![(H.into(), 3)]);
        // a file a player holds (watched or idle) is never next
        let b = format!(
            r#"{{"client":"0123456789abcdef","watch":[["{H}",0]],"idle":[["{H}",1]],"next":[["{H}",0],["{H}",1]]}}"#
        );
        let (_, l) = parse(b.as_bytes()).unwrap();
        assert!(l.next.is_empty());
        // a hash the bridge does not hold is the bridge's to ignore, not the parser's
        let unknown = "f".repeat(40);
        assert!(parse(&next_body(&format!(r#"[["{unknown}",0]]"#))).is_ok());
    }

    #[test]
    fn parse_refuses_a_bad_next() {
        let three = format!(r#"[["{H}",0],["{H}",1],["{H}",2]]"#);
        for bad in [
            next_body("null"),
            next_body("{}"),
            next_body(r#""x""#),
            next_body(&three),
            next_body(r#"[["../x",0]]"#),
            next_body(&format!(r#"[["{}",0]]"#, H.to_uppercase())),
            next_body(&format!(r#"[["{}",0]]"#, &H[..39])),
            next_body(&format!(r#"[["{H}",100001]]"#)),
            next_body(&format!(r#"[["{H}",-1]]"#)),
            next_body(&format!(r#"[["{H}",1.5]]"#)),
            next_body(&format!(r#"[["{}",0]]"#, "g".repeat(40))),
            next_body(&format!(r#"[["{}",0]]"#, "a".repeat(64))),
            next_body(&format!(r#"[["{H}",0,1]]"#)),
            next_body(&format!(r#"[["{H}","0"]]"#)),
            next_body(&format!(r#"[["{H}"]]"#)),
            next_body(&format!(r#"[{{"hash":"{H}","idx":0}}]"#)),
            br#"{"client":"0123456789abcdef","watch":[],"idle":[],"next":[],"nexts":[]}"#.to_vec(),
        ] {
            assert!(
                parse(&bad).is_err(),
                "accepted {}",
                String::from_utf8_lossy(&bad)
            );
        }
    }

    #[test]
    fn next_never_counts_as_watching() {
        let mut v = Viewers::default();
        v.set(100, "a".into(), with_next(&[], &[(H, 0)])).unwrap();
        assert_eq!(v.view(100, H, 0), LeaseView::default());
        assert!(!v.watching_any(100));
        assert!(!file_active(false, false, true, v.view(100, H, 0)));
        assert_eq!(v.next_files(100), vec![(H.to_string(), 0)]);
        assert!(v.names_next(100, H) && !v.names_next(100, H2));
    }

    #[test]
    fn next_files_newest_first_grace_and_time_limit() {
        let mut v = Viewers::default();
        v.set(100, "a".into(), with_next(&[], &[(H, 0)])).unwrap();
        v.set(110, "b".into(), with_next(&[], &[(H2, 1), (H, 0)]))
            .unwrap();
        // b's next is newer: first, and H:0 once
        assert_eq!(
            v.next_files(110),
            vec![(H2.to_string(), 1), (H.to_string(), 0)]
        );
        // a heartbeat with the same next keeps its age, so the order does not flip
        v.set(130, "a".into(), with_next(&[], &[(H, 0)])).unwrap();
        assert_eq!(v.next_files(130)[0], (H2.to_string(), 1));
        // b closes the title: its files stay for the grace, after the named ones
        v.set(140, "b".into(), Lease::default()).unwrap();
        assert_eq!(
            v.next_files(140),
            vec![(H.to_string(), 0), (H2.to_string(), 1)]
        );
        assert!(v.names_next(140 + NEXT_GRACE_SECS - 1, H2));
        assert!(!v.names_next(140 + NEXT_GRACE_SECS, H2));
        v.sweep(140 + NEXT_GRACE_SECS);
        assert!(v.next_ended.is_empty());
        // opened again within the grace: named, not in grace
        v.set(150, "b".into(), with_next(&[], &[(H2, 1)])).unwrap();
        v.set(151, "b".into(), with_next(&[], &[(H2, 2)])).unwrap();
        assert!(v.next_ended.contains_key(&(H2.to_string(), 1)));
        v.set(152, "b".into(), with_next(&[], &[(H2, 1)])).unwrap();
        assert!(!v.next_ended.contains_key(&(H2.to_string(), 1)));
        // the same next held for NEXT_MAX_SECS stops counting, and leaves no grace behind
        let late = 152 + NEXT_MAX_SECS;
        for t in (160..late).step_by(20) {
            v.set(t, "b".into(), with_next(&[], &[(H2, 1)])).unwrap();
        }
        v.set(late, "b".into(), with_next(&[], &[(H2, 1)])).unwrap();
        assert!(!v.next_files(late).contains(&(H2.to_string(), 1)));
        v.set(late, "b".into(), Lease::default()).unwrap();
        assert!(!v.names_next(late, H2));
        // a lease that ran out (no heartbeat) leaves no grace: its 90 s were it
        v.set(1000, "c".into(), with_next(&[], &[(H, 5)])).unwrap();
        assert!(v.names_next(1000 + LEASE_SECS - 1, H));
        assert!(!v.names_next(1000 + LEASE_SECS, H));
        // bounded, whatever a page does
        for i in 0..2 * MAX_NEXT_ENDED {
            v.set(2000, "d".into(), with_next(&[], &[(H, i)])).unwrap();
        }
        assert!(v.next_ended.len() <= MAX_NEXT_ENDED);
    }

    #[test]
    fn prerolls_are_capped_by_torrents_and_files() {
        let f = |h: &str, i: usize| (h.to_string(), i);
        let h3 = "a".repeat(40);
        let all = |_: &str, _: usize| true;
        assert!(pick_prerolls(&[], all).is_empty());
        // two torrents at most: a third waits, more files of the first two still fit
        let files = vec![f(H, 0), f(H2, 0), f(&h3, 0), f(H, 1), f(H2, 1), f(H, 2)];
        assert_eq!(
            pick_prerolls(&files, all),
            vec![f(H, 0), f(H2, 0), f(H, 1), f(H2, 1)]
        );
        // four files at most
        assert_eq!(pick_prerolls(&files, all).len(), MAX_PREROLL_FILES);
        // one that may not be (not loaded, complete, held) takes no place
        let not_h = |h: &str, _: usize| h != H;
        assert_eq!(
            pick_prerolls(&files, not_h),
            vec![f(H2, 0), f(&h3, 0), f(H2, 1)]
        );
        // asked only for what could still be taken
        let mut asked = 0;
        pick_prerolls(&files, |_, _| {
            asked += 1;
            true
        });
        assert_eq!(asked, 4);
    }

    #[test]
    fn a_torrent_is_watched_only_by_a_live_lease_that_watches_it() {
        let mut v = Viewers::default();
        let h3 = "a".repeat(40);
        v.set(100, "a".into(), lease(&[(H, 0), (H, 1)], &[(H2, 0)]))
            .unwrap();
        v.set(100, "b".into(), with_next(&[], &[(&h3, 0)])).unwrap();
        let until = v.clients["a"].until;
        // idle and next are not watched
        assert_eq!(v.watched(until - 1), [H.to_string()].into());
        assert!(v.watched(until).is_empty());
        v.set(101, "a".into(), Lease::default()).unwrap();
        assert!(v.watched(101).is_empty());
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
