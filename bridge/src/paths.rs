//! Where the bridge keeps things, and how torrent-supplied names become paths.
//! Everything here is pure: the environment comes in as a value so every OS is tested anywhere.

use std::{
    collections::HashMap,
    path::{Component, Path, PathBuf},
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Os {
    Windows,
    Macos,
    Linux,
    Android,
}

impl Os {
    pub fn current() -> Os {
        if cfg!(windows) {
            Os::Windows
        } else if cfg!(target_os = "macos") {
            Os::Macos
        } else if cfg!(target_os = "android") {
            Os::Android
        } else {
            Os::Linux
        }
    }
}

/// The parts of the environment that decide default directories.
pub struct Env {
    pub os: Os,
    pub home: Option<PathBuf>,
    pub vars: HashMap<String, String>,
    /// Termux: `termux-setup-storage` has linked shared storage into `~/storage`.
    pub termux_storage: bool,
}

impl Env {
    pub fn current() -> Env {
        let os = Os::current();
        let vars: HashMap<String, String> = std::env::vars().collect();
        let home = match os {
            Os::Windows => vars.get("USERPROFILE").map(PathBuf::from),
            _ => vars.get("HOME").map(PathBuf::from),
        };
        let termux_storage = os == Os::Android
            && home
                .as_ref()
                .is_some_and(|h| h.join("storage").join("downloads").is_dir());
        Env {
            os,
            home,
            vars,
            termux_storage,
        }
    }

    fn abs_var(&self, k: &str) -> Option<PathBuf> {
        self.vars
            .get(k)
            .map(PathBuf::from)
            .filter(|p| p.is_absolute())
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct DirFlags {
    pub data: Option<PathBuf>,
    pub cache: Option<PathBuf>,
    pub keep: Option<PathBuf>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Dirs {
    /// The index and torrent metadata.
    pub data: PathBuf,
    /// Torrent contents, evictable.
    pub cache: PathBuf,
    /// Files the user chose to keep, never evicted.
    pub keep: PathBuf,
    /// Holds librqbit's own state (`crate::SESSION_DIR`): which pieces it checked, and its list. The cache
    /// directory, but `data` inside an app, where other apps may write to the cache.
    pub engine: PathBuf,
}

/// Default directories per OS, overridden by flags. Errors if a directory cannot be
/// determined, is relative, or the cache and keep directories overlap (eviction deletes
/// inside the cache directory, so it must never contain kept files).
pub fn resolve_dirs(env: &Env, flags: &DirFlags) -> Result<Dirs, String> {
    let home = env.home.clone().filter(|h| h.is_absolute());
    let need_home = || {
        home.clone()
            .ok_or("cannot find the home directory; pass --data-dir, --cache-dir and --keep-dir")
    };
    if let (Some(data), Some(cache), Some(keep)) = (&flags.data, &flags.cache, &flags.keep) {
        return check_dirs(Dirs {
            data: data.clone(),
            cache: cache.clone(),
            keep: keep.clone(),
            engine: cache.clone(),
        });
    }
    let (data, cache, keep) = match env.os {
        Os::Windows => {
            let local = match env.abs_var("LOCALAPPDATA") {
                Some(l) => l,
                None => need_home()?.join("AppData").join("Local"),
            };
            let downloads = need_home()?.join("Downloads");
            (
                local.join("Mote"),
                local.join("Mote").join("Cache"),
                downloads.join("Mote"),
            )
        }
        Os::Macos => {
            let h = need_home()?;
            let lib = h.join("Library");
            (
                lib.join("Application Support").join("Mote"),
                lib.join("Caches").join("Mote"),
                h.join("Downloads").join("Mote"),
            )
        }
        Os::Linux => {
            let h = need_home()?;
            let data = env
                .abs_var("XDG_DATA_HOME")
                .unwrap_or_else(|| h.join(".local").join("share"));
            let cache = env
                .abs_var("XDG_CACHE_HOME")
                .unwrap_or_else(|| h.join(".cache"));
            let dl = env
                .abs_var("XDG_DOWNLOAD_DIR")
                .unwrap_or_else(|| h.join("Downloads"));
            (data.join("mote"), cache.join("mote"), dl.join("Mote"))
        }
        Os::Android => {
            // Termux: everything under $HOME (app-private, always writable); kept files go to
            // shared storage when the user has linked it, so other apps can open them.
            let h = need_home()?;
            let keep = if env.termux_storage {
                h.join("storage").join("downloads").join("Mote")
            } else {
                h.join("Downloads").join("Mote")
            };
            (
                h.join(".local").join("share").join("mote"),
                h.join(".cache").join("mote"),
                keep,
            )
        }
    };
    let cache = flags.cache.clone().unwrap_or(cache);
    check_dirs(Dirs {
        data: flags.data.clone().unwrap_or(data),
        engine: cache.clone(),
        cache,
        keep: flags.keep.clone().unwrap_or(keep),
    })
}

pub fn check_dirs(dirs: Dirs) -> Result<Dirs, String> {
    for (n, p) in [
        ("data", &dirs.data),
        ("cache", &dirs.cache),
        ("keep", &dirs.keep),
    ] {
        if !p.is_absolute() {
            return Err(format!("the {n} directory must be an absolute path"));
        }
    }
    if dirs.keep.starts_with(&dirs.cache) || dirs.cache.starts_with(&dirs.keep) {
        return Err("the cache and keep directories must not contain each other".into());
    }
    Ok(dirs)
}

const RESERVED: [&str; 6] = ["CON", "PRN", "AUX", "NUL", "CONIN$", "CONOUT$"];

/// A DOS device name (`CON`, `COM1`, ...) as the stem of a name: on Windows opening
/// `com1.anything` can open the device instead of a file.
pub fn windows_reserved(c: &str) -> bool {
    let stem = c
        .split('.')
        .next()
        .unwrap_or("")
        .trim_end()
        .to_ascii_uppercase();
    if RESERVED.contains(&stem.as_str()) {
        return true;
    }
    // COM0-9, LPT0-9, also with the superscript digits Windows treats the same way
    let (Some(p), Some(d)) = (stem.get(..3), stem.get(3..)) else {
        return false;
    };
    (p == "COM" || p == "LPT")
        && matches!(
            d,
            "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
        )
}

/// Is one torrent-supplied path component safe to join under a directory?
/// librqbit already rejects `..` and separators; this also refuses what would escape or
/// misbehave on the given OS (a Windows drive prefix like `C:x` replaces the whole path when
/// joined, `CON` is a device, a trailing dot is silently dropped).
pub fn component_ok(c: &str, windows: bool) -> bool {
    if c.is_empty() || c == "." || c == ".." || c.len() > 255 {
        return false;
    }
    if c.contains(['/', '\\', '\0']) {
        return false;
    }
    if windows {
        if c.chars()
            .any(|ch| ch < ' ' || matches!(ch, ':' | '<' | '>' | '"' | '|' | '?' | '*'))
        {
            return false;
        }
        if c.ends_with('.') || c.ends_with(' ') || windows_reserved(c) {
            return false;
        }
    }
    true
}

/// Every file of a torrent, as path components: may all of them be created under a directory?
pub fn torrent_names_ok(files: &[Vec<String>], windows: bool) -> bool {
    files
        .iter()
        .all(|f| !f.is_empty() && f.iter().all(|c| component_ok(c, windows)))
}

/// Make a torrent-supplied name safe on every OS (kept files may land on FAT/NTFS/Android
/// shared storage, so Windows rules apply everywhere).
pub fn sanitize_component(c: &str) -> String {
    let mut s: String = c
        .chars()
        .map(|ch| {
            if ch < ' ' || matches!(ch, '/' | '\\' | ':' | '<' | '>' | '"' | '|' | '?' | '*') {
                '_'
            } else {
                ch
            }
        })
        .collect();
    while s.ends_with('.') || s.ends_with(' ') {
        s.pop();
    }
    let s = s.trim_start().to_string();
    let mut s = if s.is_empty() || s == "." || s == ".." {
        "_".to_string()
    } else {
        s
    };
    if windows_reserved(&s) {
        s.insert(0, '_');
    }
    // Keep at most 200 bytes, cutting on a char boundary and keeping the extension.
    if s.len() > 200 {
        let ext = s
            .rsplit_once('.')
            .map(|(_, e)| e)
            .filter(|e| e.len() <= 16)
            .map(|e| format!(".{e}"))
            .unwrap_or_default();
        let mut cut = 200 - ext.len();
        while !s.is_char_boundary(cut) {
            cut -= 1;
        }
        s = format!("{}{ext}", &s[..cut]);
    }
    s
}

/// Where a kept file goes, relative to the keep directory: `<torrent name>/<path…>` for a
/// multi-file torrent, just the file name for a single file. `n > 0` adds ` (n)` before the
/// extension to avoid overwriting something already there.
pub fn keep_rel_path(torrent_name: &str, parts: &[String], multi: bool, n: u32) -> PathBuf {
    let mut p = PathBuf::new();
    if multi {
        p.push(sanitize_component(torrent_name));
    }
    let last = parts.len().saturating_sub(1);
    for (i, c) in parts.iter().enumerate() {
        let mut s = sanitize_component(c);
        if i == last && n > 0 {
            s = match s.rsplit_once('.') {
                Some((a, e)) if !a.is_empty() => format!("{a} ({n}).{e}"),
                _ => format!("{s} ({n})"),
            };
        }
        p.push(s);
    }
    if parts.is_empty() {
        p.push("_");
    }
    p
}

/// True when `rel` stays inside whatever directory it is joined to: only normal components.
pub fn rel_inside(rel: &Path) -> bool {
    rel.components().next().is_some() && rel.components().all(|c| matches!(c, Component::Normal(_)))
}

/// `root.join(rel)`, but only when the result cannot leave `root`.
pub fn join_inside(root: &Path, rel: &Path) -> Option<PathBuf> {
    rel_inside(rel).then(|| root.join(rel))
}

/// Human size: `20GB`, `500MB`, `1.5GiB`, `750M`, plain bytes. Decimal for B/KB/MB/GB/TB
/// (and bare K/M/G/T), binary for KiB/MiB/GiB/TiB.
/// `<data>/bridge.pid`: written by the bridge that holds the data directory, read only by a second
/// bridge that could not take it, so the page can say which program to close.
pub const PID_FILE: &str = "bridge.pid";

/// The holder's process id from `bridge.pid`; anything else is ignored.
pub fn parse_pid(s: &str) -> Option<u32> {
    let t = s.trim();
    (!t.is_empty() && t.len() <= 10 && t.bytes().all(|b| b.is_ascii_digit()))
        .then(|| t.parse().ok())
        .flatten()
        .filter(|p| *p > 0)
}

pub fn parse_size(s: &str) -> Option<u64> {
    let s = s.trim();
    let split = s
        .find(|c: char| !(c.is_ascii_digit() || c == '.'))
        .unwrap_or(s.len());
    let (num, unit) = s.split_at(split);
    let n: f64 = num.parse().ok()?;
    let mult: f64 = match unit.trim().to_ascii_lowercase().as_str() {
        "" | "b" => 1.0,
        "k" | "kb" => 1e3,
        "m" | "mb" => 1e6,
        "g" | "gb" => 1e9,
        "t" | "tb" => 1e12,
        "kib" => 1024.0,
        "mib" => 1024.0 * 1024.0,
        "gib" => 1024.0 * 1024.0 * 1024.0,
        "tib" => 1024.0 * 1024.0 * 1024.0 * 1024.0,
        _ => return None,
    };
    let v = n * mult;
    (v.is_finite() && (0.0..1.8e19).contains(&v)).then_some(v as u64)
}

#[cfg(test)]
mod pid_tests {
    use super::parse_pid;

    #[test]
    fn reads_only_a_process_id() {
        assert_eq!(parse_pid("32856"), Some(32856));
        assert_eq!(parse_pid(" 4120\r\n"), Some(4120));
        for bad in [
            "",
            "0",
            "-1",
            "12a",
            "99999999999",
            "4294967296",
            "1 2",
            "0x10",
        ] {
            assert_eq!(parse_pid(bad), None, "{bad:?}");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn env(os: Os, home: &str, vars: &[(&str, &str)]) -> Env {
        Env {
            os,
            home: Some(PathBuf::from(home)),
            vars: vars
                .iter()
                .map(|(k, v)| (k.to_string(), v.to_string()))
                .collect(),
            termux_storage: false,
        }
    }

    // Paths built with join so the separator matches the host running the test.
    fn p(parts: &[&str]) -> PathBuf {
        parts.iter().collect()
    }

    #[cfg(windows)]
    #[test]
    fn dirs_windows() {
        let e = env(
            Os::Windows,
            r"C:\Users\a",
            &[("LOCALAPPDATA", r"C:\Users\a\AppData\Local")],
        );
        let d = resolve_dirs(&e, &DirFlags::default()).unwrap();
        assert_eq!(d.data, PathBuf::from(r"C:\Users\a\AppData\Local\Mote"));
        assert_eq!(
            d.cache,
            PathBuf::from(r"C:\Users\a\AppData\Local\Mote\Cache")
        );
        assert_eq!(d.keep, PathBuf::from(r"C:\Users\a\Downloads\Mote"));
        let e = env(Os::Windows, r"C:\Users\a", &[]);
        let d = resolve_dirs(&e, &DirFlags::default()).unwrap();
        assert_eq!(d.data, PathBuf::from(r"C:\Users\a\AppData\Local\Mote"));
    }

    #[cfg(unix)]
    #[test]
    fn dirs_windows_logic_on_unix_host() {
        // On a Unix host a Windows-style path is not absolute; still exercise the branch.
        let e = env(Os::Windows, "/home/a", &[("LOCALAPPDATA", "/l")]);
        let d = resolve_dirs(&e, &DirFlags::default()).unwrap();
        assert_eq!(d.cache, p(&["/l", "Mote", "Cache"]));
        assert_eq!(d.keep, p(&["/home/a", "Downloads", "Mote"]));
    }

    fn root(s: &str) -> String {
        if cfg!(windows) {
            format!(r"C:\{s}")
        } else {
            format!("/{s}")
        }
    }

    #[test]
    fn dirs_macos() {
        let h = root("Users/a");
        let d = resolve_dirs(&env(Os::Macos, &h, &[]), &DirFlags::default()).unwrap();
        assert_eq!(d.data, p(&[&h, "Library", "Application Support", "Mote"]));
        assert_eq!(d.cache, p(&[&h, "Library", "Caches", "Mote"]));
        assert_eq!(d.keep, p(&[&h, "Downloads", "Mote"]));
    }

    #[test]
    fn dirs_linux_xdg_and_fallbacks() {
        let h = root("home/a");
        let d = resolve_dirs(&env(Os::Linux, &h, &[]), &DirFlags::default()).unwrap();
        assert_eq!(d.data, p(&[&h, ".local", "share", "mote"]));
        assert_eq!(d.cache, p(&[&h, ".cache", "mote"]));
        assert_eq!(d.keep, p(&[&h, "Downloads", "Mote"]));
        let x = root("x");
        let e = env(
            Os::Linux,
            &h,
            &[
                ("XDG_CACHE_HOME", &x),
                ("XDG_DATA_HOME", "relative/ignored"),
                ("XDG_DOWNLOAD_DIR", &root("dl")),
            ],
        );
        let d = resolve_dirs(&e, &DirFlags::default()).unwrap();
        assert_eq!(d.cache, p(&[&x, "mote"]));
        assert_eq!(
            d.data,
            p(&[&h, ".local", "share", "mote"]),
            "relative XDG ignored"
        );
        assert_eq!(d.keep, p(&[&root("dl"), "Mote"]));
    }

    #[test]
    fn dirs_android_termux() {
        let h = root("data/data/com.termux/files/home");
        let mut e = env(Os::Android, &h, &[]);
        let d = resolve_dirs(&e, &DirFlags::default()).unwrap();
        assert_eq!(d.cache, p(&[&h, ".cache", "mote"]));
        assert_eq!(d.data, p(&[&h, ".local", "share", "mote"]));
        assert_eq!(d.keep, p(&[&h, "Downloads", "Mote"]));
        e.termux_storage = true;
        let d = resolve_dirs(&e, &DirFlags::default()).unwrap();
        assert_eq!(d.keep, p(&[&h, "storage", "downloads", "Mote"]));
    }

    #[test]
    fn dirs_flags_override_and_validate() {
        let h = root("home/a");
        let e = env(Os::Linux, &h, &[]);
        let f = DirFlags {
            cache: Some(PathBuf::from(root("c"))),
            keep: Some(PathBuf::from(root("k"))),
            data: Some(PathBuf::from(root("d"))),
        };
        let d = resolve_dirs(&e, &f).unwrap();
        assert_eq!(d.cache, PathBuf::from(root("c")));
        assert_eq!(d.keep, PathBuf::from(root("k")));
        assert_eq!(d.data, PathBuf::from(root("d")));
        let rel = DirFlags {
            cache: Some("cache".into()),
            ..Default::default()
        };
        assert!(resolve_dirs(&e, &rel).is_err(), "relative flag");
        let nested = DirFlags {
            cache: Some(PathBuf::from(root("c"))),
            keep: Some(p(&[&root("c"), "keep"])),
            ..Default::default()
        };
        assert!(resolve_dirs(&e, &nested).is_err(), "keep inside cache");
        let nested = DirFlags {
            keep: Some(PathBuf::from(root("k"))),
            cache: Some(p(&[&root("k"), "c"])),
            ..Default::default()
        };
        assert!(resolve_dirs(&e, &nested).is_err(), "cache inside keep");
        let no_home = Env {
            home: None,
            ..env(Os::Macos, "/", &[])
        };
        assert!(resolve_dirs(&no_home, &DirFlags::default()).is_err());
        assert!(
            resolve_dirs(&no_home, &f).is_ok(),
            "flags suffice without home"
        );
    }

    #[test]
    fn components_hostile_rejected() {
        for w in [false, true] {
            for bad in ["", ".", "..", "a/b", "a\\b", "nul\0byte", &"x".repeat(256)] {
                assert!(!component_ok(bad, w), "{bad:?} windows={w}");
            }
            assert!(component_ok("Sintel.mkv", w));
            assert!(component_ok("ñandú – 字幕.srt", w));
        }
        for bad in [
            "C:",
            "C:evil",
            "a:b",
            "CON",
            "con.txt",
            "Nul",
            "COM1",
            "lpt9.log",
            "AUX .x",
            "x.",
            "x ",
            "a?b",
            "a*b",
            "a<b",
            "a|b",
            "a\"b",
            "tab\there",
        ] {
            assert!(!component_ok(bad, true), "{bad:?} on windows");
        }
        assert!(component_ok("a:b", false), "colon is fine on unix");
        assert!(
            component_ok("CON", false),
            "device names only matter on windows"
        );
        assert!(component_ok("COM10", true));
        assert!(component_ok("ééé", true), "multi-byte start must not panic");
        assert!(component_ok("CONSOLE", true));
        assert!(component_ok(&"x".repeat(255), true));
    }

    #[test]
    fn torrent_names_all_files_checked() {
        let ok = vec![vec!["a".to_string(), "b.mkv".to_string()]];
        assert!(torrent_names_ok(&ok, true));
        let bad = vec![
            vec!["a".to_string()],
            vec!["dir".to_string(), "..".to_string(), "x".to_string()],
        ];
        assert!(!torrent_names_ok(&bad, false));
        assert!(!torrent_names_ok(&[vec![]], false), "file with no name");
        let drive = vec![vec!["C:".to_string(), "Windows".to_string()]];
        assert!(!torrent_names_ok(&drive, true));
    }

    #[test]
    fn sanitized_components_are_always_ok_and_stay_inside() {
        let hostile = [
            "..",
            ".",
            "",
            "/etc/passwd",
            "C:\\Windows",
            "C:",
            "\\\\?\\C:\\x",
            "CON",
            "com1.txt",
            "a\0b",
            "trailing. . ",
            "  lead",
            &"é".repeat(300),
            &format!("{}.mkv", "y".repeat(400)),
        ];
        for h in hostile {
            let s = sanitize_component(h);
            assert!(component_ok(&s, true), "{h:?} -> {s:?}");
            assert!(component_ok(&s, false), "{h:?} -> {s:?}");
            let rel = keep_rel_path(h, &[h.to_string(), h.to_string()], true, 0);
            assert!(rel_inside(&rel), "{h:?} -> {rel:?}");
            let base = PathBuf::from(root("keep"));
            let full = join_inside(&base, &rel).unwrap();
            assert!(full.starts_with(&base));
            assert_eq!(full.components().count(), base.components().count() + 3);
        }
        assert!(sanitize_component(&format!("{}.mkv", "y".repeat(400))).ends_with(".mkv"));
        assert_eq!(sanitize_component("CON"), "_CON");
        assert_eq!(sanitize_component("a:b?.mkv"), "a_b_.mkv");
    }

    #[test]
    fn keep_paths() {
        let parts = vec!["Sub".to_string(), "ep1.mkv".to_string()];
        assert_eq!(
            keep_rel_path("Show", &parts, true, 0),
            p(&["Show", "Sub", "ep1.mkv"])
        );
        assert_eq!(
            keep_rel_path("Show", &parts, true, 2),
            p(&["Show", "Sub", "ep1 (2).mkv"])
        );
        assert_eq!(
            keep_rel_path("x", &["Movie.mp4".to_string()], false, 0),
            p(&["Movie.mp4"])
        );
        assert_eq!(
            keep_rel_path("x", &["README".to_string()], false, 1),
            p(&["README (1)"])
        );
        assert_eq!(
            keep_rel_path("x", &[".hidden".to_string()], false, 1),
            p(&[".hidden (1)"])
        );
    }

    #[test]
    fn rel_inside_rejects_escapes() {
        assert!(rel_inside(Path::new("a/b")));
        assert!(!rel_inside(Path::new("")));
        assert!(!rel_inside(Path::new("../a")));
        assert!(!rel_inside(Path::new("a/../../b")));
        assert!(!rel_inside(Path::new("/abs")));
        #[cfg(windows)]
        {
            assert!(!rel_inside(Path::new(r"C:\x")));
            assert!(!rel_inside(Path::new("C:x")));
            assert!(!rel_inside(Path::new(r"\\server\share\x")));
        }
        assert!(join_inside(Path::new("/k"), Path::new("../x")).is_none());
    }

    #[test]
    fn sizes() {
        assert_eq!(parse_size("20GB"), Some(20_000_000_000));
        assert_eq!(parse_size("20 gb"), Some(20_000_000_000));
        assert_eq!(parse_size("500M"), Some(500_000_000));
        assert_eq!(parse_size("1.5GiB"), Some(1_610_612_736));
        assert_eq!(parse_size("1024"), Some(1024));
        assert_eq!(parse_size("0"), Some(0));
        assert_eq!(parse_size("10 parsecs"), None);
        assert_eq!(parse_size(""), None);
        assert_eq!(parse_size("GB"), None);
        assert_eq!(parse_size("1e3"), None);
        assert_eq!(parse_size("99999999999TB"), None);
    }
}
