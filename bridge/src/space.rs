//! How much room the disks of the cache and of the keep directory have, for `GET /state`
//! (`cache.free`, `keepFree`, `keepSameVolume`).
//!
//! Asking a disk can take as long as the disk likes: a sleeping one seconds, a dead one or a share
//! that is gone for ever. So nobody waits for it. Each directory is read by a thread of its own, one
//! at a time, never one of the runtime's (a runtime waits for those when it ends), and the page gets
//! what the last read found, or `null` when there is none, or none lately. The lock here is a leaf,
//! held to copy a few numbers and never during a read.

use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// A directory is read again this long after the last read began, while someone asks.
pub const EVERY: Duration = Duration::from_secs(15);
/// What a read found is no longer told this long after it began: a disk that stopped answering, or
/// no page for a while.
pub const OLD: Duration = Duration::from_secs(90);

/// One directory's disk.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Room {
    /// Bytes free to this user (a quota counts).
    pub free: u64,
    /// Which volume it is, to compare; never told.
    volume: String,
    /// Whether a file there can have two names (FAT and exFAT cannot).
    links: bool,
}

type Read = Arc<dyn Fn(&Path) -> Option<Room> + Send + Sync>;

#[derive(Default)]
struct Seen {
    /// The last read that ended: when it began, what it found.
    last: Option<(Instant, Option<Room>)>,
    /// When the last read began, and whether it still runs.
    asked: Option<Instant>,
    running: bool,
}

struct Slot {
    dir: PathBuf,
    read: Read,
    seen: Arc<Mutex<Seen>>,
}

impl Slot {
    fn new(dir: &Path, read: Read) -> Slot {
        Slot {
            dir: dir.to_path_buf(),
            read,
            seen: Arc::default(),
        }
    }

    /// Start a read if one is due and none runs. Never waits.
    fn refresh(&self, now: Instant) {
        {
            let mut s = self.seen.lock().unwrap();
            let due = s.asked.is_none_or(|t| now.duration_since(t) >= EVERY);
            if s.running || !due {
                return;
            }
            s.running = true;
            s.asked = Some(now);
        }
        let (dir, read, seen) = (self.dir.clone(), self.read.clone(), self.seen.clone());
        let started = std::thread::Builder::new()
            .name("free space".into())
            .spawn(move || {
                let found = read(&dir);
                let mut s = seen.lock().unwrap();
                s.last = Some((now, found));
                s.running = false;
            });
        if started.is_err() {
            self.seen.lock().unwrap().running = false;
        }
    }

    fn room(&self, now: Instant) -> Option<Room> {
        let s = self.seen.lock().unwrap();
        let (at, found) = s.last.as_ref()?;
        (now.duration_since(*at) < OLD)
            .then(|| found.clone())
            .flatten()
    }
}

pub struct Space {
    cache: Slot,
    keep: Slot,
}

impl Space {
    pub fn new(cache: &Path, keep: &Path) -> Space {
        Space::with(cache, keep, Arc::new(read))
    }

    fn with(cache: &Path, keep: &Path, read: Read) -> Space {
        Space {
            cache: Slot::new(cache, read.clone()),
            keep: Slot::new(keep, read),
        }
    }

    /// Read again what is due, in the background.
    pub fn refresh(&self, now: Instant) {
        self.cache.refresh(now);
        self.keep.refresh(now);
    }

    /// The last known (cache, keep).
    fn rooms(&self, now: Instant) -> (Option<Room>, Option<Room>) {
        (self.cache.room(now), self.keep.room(now))
    }
}

/// `state` with what is known of the disks; every value `null` without `space` (`--no-cache`).
pub fn put(state: &mut Value, space: Option<&Space>, now: Instant) {
    let (cache, keep) = space.map_or((None, None), |s| s.rooms(now));
    state["cache"]["free"] = json!(cache.as_ref().map(|r| r.free));
    state["keepFree"] = json!(keep.as_ref().map(|r| r.free));
    state["keepSameVolume"] = json!(same_volume(cache.as_ref(), keep.as_ref()));
}

/// Whether a kept file needs no room of its own, being a second name of the cached one.
fn same_volume(cache: Option<&Room>, keep: Option<&Room>) -> Option<bool> {
    let (c, k) = (cache?, keep?);
    Some(c.volume == k.volume && c.links && k.links)
}

/// The nearest directory that exists: the keep directory is made with the first kept file.
fn existing(dir: &Path) -> Option<&Path> {
    dir.ancestors().find(|d| d.is_dir())
}

/// Ask the disk. May take as long as it likes.
fn read(dir: &Path) -> Option<Room> {
    os::read(&std::fs::canonicalize(existing(dir)?).ok()?)
}

#[cfg(windows)]
mod os {
    use super::Room;
    use std::os::windows::ffi::OsStrExt;
    use std::path::Path;
    use std::ptr::null_mut;

    const FILE_SUPPORTS_HARD_LINKS: u32 = 0x0040_0000;
    /// Characters a path may have (`\\?\` paths).
    const LONG: usize = 32_768;

    #[link(name = "kernel32")]
    extern "system" {
        fn GetDiskFreeSpaceExW(
            dir: *const u16,
            free: *mut u64,
            total: *mut u64,
            all: *mut u64,
        ) -> i32;
        fn GetVolumePathNameW(path: *const u16, root: *mut u16, len: u32) -> i32;
        fn GetVolumeNameForVolumeMountPointW(root: *const u16, name: *mut u16, len: u32) -> i32;
        fn GetVolumeInformationW(
            root: *const u16,
            name: *mut u16,
            name_len: u32,
            serial: *mut u32,
            longest: *mut u32,
            flags: *mut u32,
            fs: *mut u16,
            fs_len: u32,
        ) -> i32;
    }

    fn text(w: &[u16]) -> String {
        let end = w.iter().position(|&c| c == 0).unwrap_or(w.len());
        String::from_utf16_lossy(&w[..end])
    }

    pub fn read(dir: &Path) -> Option<Room> {
        let mut path: Vec<u16> = dir.as_os_str().encode_wide().collect();
        if path.contains(&0) || path.len() + 2 > LONG {
            return None;
        }
        // a share's root wants the closing backslash
        if path.last() != Some(&u16::from(b'\\')) {
            path.push(u16::from(b'\\'));
        }
        path.push(0);
        let (mut free, mut total) = (0u64, 0u64);
        // SAFETY: `path` ends in a 0; the two numbers live through the call; the third may be null.
        let ok = unsafe { GetDiskFreeSpaceExW(path.as_ptr(), &mut free, &mut total, null_mut()) };
        if ok == 0 || total == 0 {
            return None;
        }
        let mut root = vec![0u16; LONG];
        // SAFETY: `path` ends in a 0; `root` is as long as it says and gets a closing 0.
        if unsafe { GetVolumePathNameW(path.as_ptr(), root.as_mut_ptr(), root.len() as u32) } == 0 {
            return None;
        }
        let mut name = [0u16; 64];
        // SAFETY: `root` ends in a 0; `name` is as long as it says (a volume's name has 49).
        let named = unsafe {
            GetVolumeNameForVolumeMountPointW(root.as_ptr(), name.as_mut_ptr(), name.len() as u32)
        };
        let mut flags = 0u32;
        // SAFETY: `root` ends in a 0; every buffer not asked for is null with length 0.
        let ok = unsafe {
            GetVolumeInformationW(
                root.as_ptr(),
                null_mut(),
                0,
                null_mut(),
                null_mut(),
                &mut flags,
                null_mut(),
                0,
            )
        };
        Some(Room {
            free,
            // a share has no volume name: its root tells it apart
            volume: if named != 0 {
                text(&name)
            } else {
                text(&root).to_lowercase()
            },
            links: ok != 0 && flags & FILE_SUPPORTS_HARD_LINKS != 0,
        })
    }
}

#[cfg(unix)]
mod os {
    use super::Room;
    use std::os::unix::{ffi::OsStrExt, fs::MetadataExt};
    use std::path::Path;

    // the widths of these fields differ by system
    #[allow(clippy::unnecessary_cast, clippy::useless_conversion)]
    pub fn read(dir: &Path) -> Option<Room> {
        let path = std::ffi::CString::new(dir.as_os_str().as_bytes()).ok()?;
        // SAFETY: plain numbers, for which all zeros is a value.
        let mut s: libc::statvfs = unsafe { std::mem::zeroed() };
        // SAFETY: `path` ends in a 0 and `s` lives through the call.
        if unsafe { libc::statvfs(path.as_ptr(), &mut s) } != 0 || s.f_blocks == 0 {
            return None;
        }
        Some(Room {
            free: (s.f_bavail as u64).saturating_mul(s.f_frsize as u64),
            volume: std::fs::metadata(dir).ok()?.dev().to_string(),
            links: links(&path),
        })
    }

    /// FAT and exFAT, by their numbers (`statfs(2)`).
    #[cfg(any(target_os = "linux", target_os = "android"))]
    #[allow(clippy::unnecessary_cast)]
    fn links(path: &std::ffi::CStr) -> bool {
        // SAFETY: as above.
        let mut s: libc::statfs = unsafe { std::mem::zeroed() };
        // SAFETY: as above.
        let ok = unsafe { libc::statfs(path.as_ptr(), &mut s) };
        ok == 0 && !matches!(s.f_type as u32, 0x4d44 | 0x2011_bab0)
    }

    #[cfg(not(any(target_os = "linux", target_os = "android")))]
    fn links(_: &std::ffi::CStr) -> bool {
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::mpsc;

    fn room(free: u64, volume: &str) -> Room {
        Room {
            free,
            volume: volume.into(),
            links: true,
        }
    }

    fn until(what: &str, f: impl Fn() -> bool) {
        let t = Instant::now();
        while !f() {
            assert!(t.elapsed() < Duration::from_secs(20), "{what}");
            std::thread::sleep(Duration::from_millis(2));
        }
    }

    fn idle(s: &Slot) -> bool {
        !s.seen.lock().unwrap().running
    }

    fn told(s: Option<&Space>, now: Instant) -> Value {
        let mut v = json!({ "cache": { "used": 5 } });
        put(&mut v, s, now);
        v
    }

    #[test]
    fn the_state_tells_the_last_known_room() {
        let s = Space::with(
            Path::new("cache"),
            Path::new("keep"),
            Arc::new(|d| {
                Some(match d.to_str().unwrap() {
                    "cache" => room(700, "a"),
                    _ => room(9_000, "b"),
                })
            }),
        );
        let t = Instant::now();
        let nothing = json!({ "cache": { "used": 5, "free": null },
                              "keepFree": null, "keepSameVolume": null });
        assert_eq!(told(Some(&s), t), nothing, "before the first read");
        s.refresh(t);
        until("both read", || idle(&s.cache) && idle(&s.keep));
        let known = json!({ "cache": { "used": 5, "free": 700 },
                            "keepFree": 9000, "keepSameVolume": false });
        assert_eq!(told(Some(&s), t), known);
        assert_eq!(told(Some(&s), t + OLD - Duration::from_secs(1)), known);
        assert_eq!(told(Some(&s), t + OLD), nothing, "too old to go by");
        assert_eq!(told(None, t), nothing, "--no-cache");
    }

    #[test]
    fn a_dead_disk_delays_nothing_and_takes_one_thread() {
        let (free, gate) = mpsc::channel::<()>();
        let gate = Mutex::new(gate);
        let reads = Arc::new(AtomicUsize::new(0));
        let n = reads.clone();
        let s = Space::with(
            Path::new("cache"),
            Path::new("keep"),
            Arc::new(move |d| {
                if d == Path::new("keep") {
                    n.fetch_add(1, Ordering::SeqCst);
                    let _ = gate.lock().unwrap().recv();
                }
                Some(room(1, "a"))
            }),
        );
        let t = Instant::now();
        s.refresh(t);
        until("the cache is read, the keep directory hangs", || {
            idle(&s.cache) && reads.load(Ordering::SeqCst) == 1
        });
        // an hour of asking: the other disk is told as ever, no second thread waits on this one
        for i in 0..240 {
            let now = t + EVERY * i;
            s.refresh(now);
            until("the cache is read", || idle(&s.cache));
            let v = told(Some(&s), now);
            assert_eq!(v["cache"]["free"], 1);
            assert_eq!(v["keepFree"], Value::Null);
            assert_eq!(v["keepSameVolume"], Value::Null);
        }
        assert_eq!(reads.load(Ordering::SeqCst), 1);
        // it answers at last: too late for that read, and the next one counts
        drop(free);
        until("it answered", || idle(&s.keep));
        let now = t + EVERY * 240;
        assert_eq!(told(Some(&s), now)["keepFree"], Value::Null);
        s.refresh(now);
        until("read again", || idle(&s.keep));
        assert_eq!(told(Some(&s), now)["keepFree"], 1);
    }

    #[test]
    fn a_directory_is_read_only_when_due() {
        let reads = Arc::new(AtomicUsize::new(0));
        let n = reads.clone();
        let s = Slot::new(
            Path::new("cache"),
            Arc::new(move |_| {
                n.fetch_add(1, Ordering::SeqCst);
                None
            }),
        );
        let t = Instant::now();
        for (after, want) in [(0, 1), (1, 1), (14, 1), (15, 2), (16, 2), (40, 3)] {
            s.refresh(t + Duration::from_secs(after));
            until("read", || idle(&s));
            assert_eq!(reads.load(Ordering::SeqCst), want, "after {after} s");
            assert_eq!(s.room(t), None, "a disk that cannot be read is unknown");
        }
    }

    #[test]
    fn one_volume_needs_no_second_copy_only_where_files_can_be_linked() {
        let a = room(1, "a");
        let fat = Room {
            links: false,
            ..a.clone()
        };
        assert_eq!(same_volume(Some(&a), Some(&a)), Some(true));
        assert_eq!(same_volume(Some(&a), Some(&room(1, "b"))), Some(false));
        assert_eq!(same_volume(Some(&fat), Some(&fat)), Some(false));
        assert_eq!(same_volume(None, Some(&a)), None);
        assert_eq!(same_volume(Some(&a), None), None);
    }

    /// The real disk, by a directory that is there and one that is not made yet.
    #[test]
    fn this_disk_is_read() {
        let d = std::env::temp_dir();
        let there = read(&d).unwrap();
        let later = read(&d.join("mote-not-made-yet").join("Mote")).unwrap();
        assert!(there.free > 0);
        assert!(!there.volume.is_empty());
        assert_eq!(there.volume, later.volume);
        assert_eq!(same_volume(Some(&there), Some(&later)), Some(there.links));
        assert_eq!(read(Path::new("")), None);
    }

    /// No runtime thread and no lock: `read` runs in the slot's own thread alone, and the routes
    /// only start one and copy what is known.
    #[test]
    fn the_disk_is_asked_only_in_its_own_thread() {
        let squeeze = |s: &str| -> String {
            let s = &s[..s.find("#[cfg(test)]\nmod tests").unwrap()];
            s.chars().filter(|c| !c.is_whitespace()).collect()
        };
        let code = squeeze(include_str!("space.rs").replace("\r\n", "\n").as_str());
        assert_eq!(code.matches("read(&dir)").count(), 1);
        assert!(code.contains(".spawn(move||{letfound=read(&dir);letmuts=seen.lock().unwrap();"));
        let api = squeeze(include_str!("api.rs").replace("\r\n", "\n").as_str());
        assert!(api.contains(
            "asyncfnstate(State(app):S)->Response{letnow=std::time::Instant::now();ifletSome(s)=&app.space{s.refresh(now);}letmutv=store::state_json(&app);crate::space::put(&mutv,app.space.as_ref(),now);Json(v).into_response()}"
        ));
    }
}
