//! Installing the bridge for this user, starting it at login, and replacing its program file.
//!
//! On its first run a release build copies itself to one fixed per-user place (`target`), registers
//! that copy to start at login, and hands over to it; only the installed copy ever listens, so the
//! system firewall asks once, for one path. Everything this module changes outside the bridge's own
//! directories is listed in CLAUDE.md rule 8: the program file (plus its `.version` sidecar and the
//! transient `.new` / `.old` copies) and one start-at-login entry. Nothing here takes a path from the
//! page: every path is computed from the environment by `target` / `autostart_file`.
//!
//! The decisions (`decide`, the paths, the entry texts) are pure and tested. Every function that
//! changes the system starts with `if cfg!(debug_assertions)`: a development build, and so every
//! test, never installs, registers or replaces anything.

use crate::paths::{Env, Os};
use std::path::{Path, PathBuf};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum State {
    /// Running from `target`.
    Installed,
    /// A copy somewhere else (started with flags, `--no-install`, or the install failed).
    Portable,
    /// A debug build: never installs, never updates.
    Dev,
    /// No install place on this system (Android / Termux).
    Unsupported,
}

impl State {
    pub fn name(self) -> &'static str {
        match self {
            State::Installed => "installed",
            State::Portable => "portable",
            State::Dev => "dev",
            State::Unsupported => "unsupported",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct Version(pub u64, pub u64, pub u64);

impl Version {
    /// Exactly `X.Y.Z`, decimal digits only.
    pub fn parse(s: &str) -> Option<Version> {
        let mut it = s.split('.');
        let mut n = || -> Option<u64> {
            let p = it.next()?;
            (!p.is_empty() && p.len() <= 9 && p.bytes().all(|b| b.is_ascii_digit()))
                .then(|| p.parse().ok())
                .flatten()
        };
        let v = Version(n()?, n()?, n()?);
        it.next().is_none().then_some(v)
    }

    pub fn own() -> Version {
        Version::parse(env!("CARGO_PKG_VERSION")).expect("the crate version is X.Y.Z")
    }
}

impl std::fmt::Display for Version {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}.{}.{}", self.0, self.1, self.2)
    }
}

pub struct Facts {
    pub debug: bool,
    pub os: Os,
    /// The arguments, without the program name.
    pub args: Vec<String>,
    /// Started by a bridge restarting itself (`MOTE_RESUME`).
    pub resume: bool,
    /// `MOTE_NO_INSTALL` is set.
    pub no_install_env: bool,
    pub exe: PathBuf,
    pub target: Option<PathBuf>,
    pub target_exists: bool,
    pub installed_version: Option<Version>,
    pub own_version: Version,
    /// Another bridge holds the default data directory.
    pub running_pid: Option<u32>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Step {
    RunHere(State),
    Install,
    Replace,
    HandOff,
    Uninstall,
}

fn has(args: &[String], a: &str) -> bool {
    args.iter().any(|x| x == a)
}

/// What this start does. First match wins.
pub fn decide(f: &Facts) -> Step {
    if f.debug {
        return Step::RunHere(State::Dev);
    }
    if has(&f.args, "--uninstall") {
        return Step::Uninstall;
    }
    let is_target = f
        .target
        .as_deref()
        .is_some_and(|t| same_path(&f.exe, t, f.os == Os::Windows));
    let here = if is_target {
        State::Installed
    } else {
        State::Portable
    };
    if has(&f.args, "--no-install") || f.no_install_env || f.resume {
        return Step::RunHere(if f.target.is_none() {
            State::Unsupported
        } else {
            here
        });
    }
    if f.target.is_none() {
        return Step::RunHere(State::Unsupported);
    }
    if is_target {
        return Step::RunHere(State::Installed);
    }
    // a copy started with its own flags runs where it is, as it was asked to
    if !has(&f.args, "--install")
        && f.args
            .iter()
            .any(|a| a != "--no-open" && a != "--autostart")
    {
        return Step::RunHere(State::Portable);
    }
    if !f.target_exists {
        return Step::Install;
    }
    match f.installed_version {
        Some(v) if v >= f.own_version => Step::HandOff, // never downgrade
        _ => Step::Replace,
    }
}

fn program_name(os: Os) -> &'static str {
    if os == Os::Windows {
        "mote-bridge.exe"
    } else {
        "mote-bridge"
    }
}

/// Where the installed program lives: per user, no administrator rights.
pub fn target(env: &Env) -> Option<PathBuf> {
    let home = env.home.clone().filter(|h| h.is_absolute());
    match env.os {
        Os::Windows => {
            let local = env
                .vars
                .get("LOCALAPPDATA")
                .map(PathBuf::from)
                .filter(|p| p.is_absolute())
                .or_else(|| home.map(|h| h.join("AppData").join("Local")))?;
            Some(
                local
                    .join("Programs")
                    .join("mote")
                    .join(program_name(env.os)),
            )
        }
        Os::Macos => Some(home?.join("Applications").join("Mote").join("mote-bridge")),
        Os::Linux => Some(home?.join(".local").join("bin").join("mote-bridge")),
        Os::Android => None,
    }
}

/// The start-at-login file (macOS LaunchAgent, Linux XDG autostart entry). Windows uses the
/// registry (`HKCU\...\Run`, value `MoteBridge`); Android has none.
pub fn autostart_file(env: &Env) -> Option<PathBuf> {
    let home = env.home.clone().filter(|h| h.is_absolute());
    match env.os {
        Os::Macos => Some(
            home?
                .join("Library")
                .join("LaunchAgents")
                .join("io.github.jaminb.mote-bridge.plist"),
        ),
        Os::Linux => {
            let cfg = env
                .vars
                .get("XDG_CONFIG_HOME")
                .map(PathBuf::from)
                .filter(|p| p.is_absolute())
                .or_else(|| home.map(|h| h.join(".config")))?;
            Some(cfg.join("autostart").join("mote-bridge.desktop"))
        }
        Os::Windows | Os::Android => None,
    }
}

/// Windows paths compare without case and with either slash.
pub fn same_path(a: &Path, b: &Path, windows: bool) -> bool {
    if !windows {
        return a == b;
    }
    let norm = |p: &Path| p.to_string_lossy().replace('/', "\\").to_lowercase();
    norm(a) == norm(b)
}

/// A sibling of the program in its own directory: `mote-bridge.new[.exe]`, `.old`, `.version`.
pub fn sibling(target: &Path, what: &str) -> PathBuf {
    let exe = target.extension().is_some_and(|e| e == "exe");
    let name = match (what, exe) {
        ("version", _) => "mote-bridge.version".to_string(),
        (w, true) => format!("mote-bridge.{w}.exe"),
        (w, false) => format!("mote-bridge.{w}"),
    };
    target.with_file_name(name)
}

/// The Windows Run value: the quoted program path and `--autostart`. None for a path Windows
/// itself could not quote.
pub fn run_value(target: &Path) -> Option<String> {
    let s = target.to_str()?;
    (!s.contains('"') && !s.chars().any(char::is_control)).then(|| format!("\"{s}\" --autostart"))
}

fn xml(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

/// The LaunchAgent: runs the program once at login, in the background; never kept alive.
pub fn plist(target: &Path) -> Option<String> {
    let s = target.to_str()?;
    if s.chars().any(char::is_control) {
        return None;
    }
    Some(format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>Label</key>
	<string>io.github.jaminb.mote-bridge</string>
	<key>ProgramArguments</key>
	<array>
		<string>{}</string>
		<string>--autostart</string>
	</array>
	<key>RunAtLoad</key>
	<true/>
	<key>ProcessType</key>
	<string>Background</string>
</dict>
</plist>
"#,
        xml(s)
    ))
}

/// The XDG autostart entry. A path with characters the Exec key would need escaped is refused
/// (no autostart) rather than escaped wrongly.
pub fn desktop_entry(target: &Path) -> Option<String> {
    let s = target.to_str()?;
    if s.chars()
        .any(|c| c.is_control() || matches!(c, '"' | '`' | '$' | '\\' | '%'))
    {
        return None;
    }
    Some(format!(
        "[Desktop Entry]\nType=Application\nName=Mote bridge\nExec=\"{s}\" --autostart\nTerminal=false\nX-GNOME-Autostart-enabled=true\n"
    ))
}

/// Put the staged `.new` file in place of the program. With `aside` (Windows, where a running
/// program cannot be overwritten but can be renamed) the old one is renamed to `.old` first and
/// put back if the new one cannot be moved in. Only ever called with the computed `target` (or,
/// in tests, a temp dir).
pub fn swap_files(target: &Path, aside: bool) -> Result<(), String> {
    swap_with(target, aside, &mut |a, b| std::fs::rename(a, b))
}

type Rename<'a> = dyn FnMut(&Path, &Path) -> std::io::Result<()> + 'a;

fn swap_with(target: &Path, aside: bool, rename: &mut Rename) -> Result<(), String> {
    let new = sibling(target, "new");
    if !new.is_file() {
        return Err("nothing staged".into());
    }
    if !aside {
        return rename(&new, target).map_err(|e| e.to_string());
    }
    let old = sibling(target, "old");
    let had = target.exists();
    if had {
        let _ = std::fs::remove_file(&old);
        rename(target, &old).map_err(|e| format!("setting the old program aside: {e}"))?;
    }
    if let Err(e) = rename(&new, target) {
        if had {
            let _ = rename(&old, target);
        }
        return Err(format!("moving the new program in: {e}"));
    }
    Ok(())
}

/// Write `.new` beside the target (fsync, mode 755). Shared by install and update.
pub fn stage_files(target: &Path, bytes: &[u8]) -> Result<PathBuf, String> {
    use std::io::Write;
    let dir = target.parent().ok_or("no install directory")?;
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let new = sibling(target, "new");
    let _ = std::fs::remove_file(&new);
    let mut o = std::fs::OpenOptions::new();
    o.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        o.mode(0o755);
    }
    let mut f = o.open(&new).map_err(|e| e.to_string())?;
    f.write_all(bytes).map_err(|e| e.to_string())?;
    f.sync_all().map_err(|e| e.to_string())?;
    Ok(new)
}

// ---- Thin, system-changing code. Each starts with the debug guard. ----

const DEV: &str = "a development build never installs or changes anything outside its directories";

/// Copy this program to the target: stage, then swap in.
pub fn copy_in(exe: &Path, target: &Path) -> Result<(), String> {
    if cfg!(debug_assertions) {
        return Err(DEV.into());
    }
    let bytes = std::fs::read(exe).map_err(|e| e.to_string())?;
    stage_files(target, &bytes)?;
    swap(target)
}

pub fn stage(target: &Path, bytes: &[u8]) -> Result<PathBuf, String> {
    if cfg!(debug_assertions) {
        return Err(DEV.into());
    }
    stage_files(target, bytes)
}

pub fn swap(target: &Path) -> Result<(), String> {
    if cfg!(debug_assertions) {
        return Err(DEV.into());
    }
    swap_files(target, cfg!(windows))
}

pub fn write_version(target: &Path, v: Version) -> Result<(), String> {
    if cfg!(debug_assertions) {
        return Err(DEV.into());
    }
    std::fs::write(sibling(target, "version"), v.to_string()).map_err(|e| e.to_string())
}

pub fn read_version(target: &Path) -> Option<Version> {
    Version::parse(
        std::fs::read_to_string(sibling(target, "version"))
            .ok()?
            .trim(),
    )
}

/// Delete what an earlier swap or a quit during an update left behind. A staged file is never applied.
pub fn tidy(target: &Path) {
    if cfg!(debug_assertions) {
        return;
    }
    for w in ["old", "new"] {
        let _ = std::fs::remove_file(sibling(target, w));
    }
}

pub fn autostart_supported(env: &Env) -> bool {
    match env.os {
        Os::Windows => true,
        Os::Macos | Os::Linux => autostart_file(env).is_some(),
        Os::Android => false,
    }
}

/// Register (or remove) the installed program to start at login.
pub fn set_autostart(env: &Env, target: &Path, on: bool) -> Result<(), String> {
    if cfg!(debug_assertions) {
        return Err(DEV.into());
    }
    match env.os {
        Os::Windows => windows_run(target, on),
        Os::Macos | Os::Linux => {
            let file = autostart_file(env).ok_or("no autostart folder")?;
            if !on {
                return match std::fs::remove_file(&file) {
                    Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
                    _ => Ok(()),
                };
            }
            let text = if env.os == Os::Macos {
                plist(target)
            } else {
                desktop_entry(target)
            }
            .ok_or("the install path cannot be written into a start-at-login entry")?;
            std::fs::create_dir_all(file.parent().ok_or("no folder")?)
                .map_err(|e| e.to_string())?;
            std::fs::write(&file, text).map_err(|e| e.to_string())
        }
        Os::Android => Err("no start at login on this system".into()),
    }
}

/// Is the start-at-login entry there, pointing at the target? Reads only.
pub fn autostart_on(env: &Env, target: &Path) -> bool {
    match env.os {
        Os::Windows => windows_run_value().is_some_and(|v| Some(v) == run_value(target)),
        Os::Macos | Os::Linux => autostart_file(env).is_some_and(|f| f.is_file()),
        Os::Android => false,
    }
}

#[cfg(windows)]
const RUN_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
#[cfg(windows)]
const RUN_NAME: &str = "MoteBridge";

#[cfg(windows)]
fn windows_run(target: &Path, on: bool) -> Result<(), String> {
    use winreg::{enums::HKEY_CURRENT_USER, RegKey};
    let (key, _) = RegKey::predef(HKEY_CURRENT_USER)
        .create_subkey(RUN_KEY)
        .map_err(|e| e.to_string())?;
    if on {
        let v = run_value(target).ok_or("the install path cannot be quoted")?;
        key.set_value(RUN_NAME, &v).map_err(|e| e.to_string())
    } else {
        match key.delete_value(RUN_NAME) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
            _ => Ok(()),
        }
    }
}

#[cfg(not(windows))]
fn windows_run(_: &Path, _: bool) -> Result<(), String> {
    Err("not Windows".into())
}

#[cfg(windows)]
fn windows_run_value() -> Option<String> {
    use winreg::{enums::HKEY_CURRENT_USER, RegKey};
    RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey(RUN_KEY)
        .ok()?
        .get_value(RUN_NAME)
        .ok()
}

#[cfg(not(windows))]
fn windows_run_value() -> Option<String> {
    None
}

/// Start the installed copy with this run's arguments, in place of this process.
pub fn hand_off(target: &Path, args: &[String]) -> Result<(), String> {
    if cfg!(debug_assertions) {
        return Err(DEV.into());
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        let e = std::process::Command::new(target).args(args).exec();
        Err(e.to_string())
    }
    #[cfg(not(unix))]
    {
        std::process::Command::new(target)
            .args(args)
            .spawn()
            .map_err(|e| e.to_string())?;
        std::process::exit(0)
    }
}

/// `--uninstall`: the program, its sidecar files and the start-at-login entry. Never the data,
/// cache or kept files: their places are printed instead.
pub fn uninstall(env: &Env, exe: &Path, running: Option<u32>) -> Result<(), String> {
    if cfg!(debug_assertions) {
        return Err(DEV.into());
    }
    if let Some(p) = running {
        return Err(format!(
            "a bridge is running (process {p}): quit the bridge first"
        ));
    }
    let target = target(env).ok_or("nothing is installed on this system")?;
    if autostart_supported(env) {
        set_autostart(env, &target, false)?;
    }
    for w in ["version", "old", "new"] {
        let _ = std::fs::remove_file(sibling(&target, w));
    }
    let dir = target.parent().map(Path::to_path_buf).unwrap_or_default();
    if same_path(exe, &target, env.os == Os::Windows) && env.os == Os::Windows {
        // a running program cannot delete itself on Windows
        println!(
            "Removed start at login. Delete this folder to finish: {}",
            dir.display()
        );
    } else {
        match std::fs::remove_file(&target) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e.to_string()),
            _ => {}
        }
        let _ = std::fs::remove_dir(&dir);
        println!("Removed {} and start at login.", target.display());
    }
    if let Ok(d) = crate::paths::resolve_dirs(env, &crate::paths::DirFlags::default()) {
        println!(
            "Your data, cache and kept files stay where they are:\n  {}\n  {}\n  {}",
            d.data.display(),
            d.cache.display(),
            d.keep.display()
        );
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    fn env(os: Os, home: &str, vars: &[(&str, &str)]) -> Env {
        Env {
            os,
            home: Some(PathBuf::from(home)),
            vars: vars
                .iter()
                .map(|(k, v)| (k.to_string(), v.to_string()))
                .collect::<HashMap<_, _>>(),
            termux_storage: false,
        }
    }

    fn facts() -> Facts {
        Facts {
            debug: false,
            os: Os::Linux,
            args: vec![],
            resume: false,
            no_install_env: false,
            exe: PathBuf::from("/home/u/Downloads/mote-bridge"),
            target: Some(PathBuf::from("/home/u/.local/bin/mote-bridge")),
            target_exists: false,
            installed_version: None,
            own_version: Version(0, 6, 0),
            running_pid: None,
        }
    }

    #[test]
    fn decide_every_row() {
        let f = facts();
        assert_eq!(decide(&f), Step::Install);
        // 1. a debug build runs where it is, whatever else holds
        let d = Facts {
            debug: true,
            args: vec!["--uninstall".into()],
            ..facts()
        };
        assert_eq!(decide(&d), Step::RunHere(State::Dev));
        // 2. uninstall
        let u = Facts {
            args: vec!["--uninstall".into()],
            ..facts()
        };
        assert_eq!(decide(&u), Step::Uninstall);
        // 3. told not to install, or resuming after a restart
        for g in [
            Facts {
                args: vec!["--no-install".into()],
                ..facts()
            },
            Facts {
                no_install_env: true,
                ..facts()
            },
            Facts {
                resume: true,
                ..facts()
            },
        ] {
            assert_eq!(decide(&g), Step::RunHere(State::Portable));
        }
        let r = Facts {
            resume: true,
            exe: f.target.clone().unwrap(),
            ..facts()
        };
        assert_eq!(decide(&r), Step::RunHere(State::Installed));
        // 4. no install place
        let a = Facts {
            target: None,
            ..facts()
        };
        assert_eq!(decide(&a), Step::RunHere(State::Unsupported));
        // 5. this is the installed copy
        let i = Facts {
            exe: f.target.clone().unwrap(),
            target_exists: true,
            args: vec!["--autostart".into()],
            ..facts()
        };
        assert_eq!(decide(&i), Step::RunHere(State::Installed));
        // 6. custom flags: runs where it is
        let c = Facts {
            args: vec!["--no-open".into(), "--cache-limit".into(), "5GB".into()],
            ..facts()
        };
        assert_eq!(decide(&c), Step::RunHere(State::Portable));
        let ci = Facts {
            args: vec!["--install".into(), "--lan".into()],
            ..facts()
        };
        assert_eq!(decide(&ci), Step::Install, "--install wins over flags");
        let n = Facts {
            args: vec!["--no-open".into()],
            ..facts()
        };
        assert_eq!(decide(&n), Step::Install, "--no-open is not a custom flag");
        // 7./8./9. installed already: replace an older or unknown one, never downgrade
        let older = Facts {
            target_exists: true,
            installed_version: Some(Version(0, 5, 9)),
            ..facts()
        };
        assert_eq!(decide(&older), Step::Replace);
        let unknown = Facts {
            target_exists: true,
            ..facts()
        };
        assert_eq!(decide(&unknown), Step::Replace);
        for v in [Version(0, 6, 0), Version(0, 7, 0), Version(1, 0, 0)] {
            let newer = Facts {
                target_exists: true,
                installed_version: Some(v),
                ..facts()
            };
            assert_eq!(decide(&newer), Step::HandOff);
        }
    }

    #[test]
    fn decide_on_windows_ignores_case_and_slashes() {
        let f = Facts {
            os: Os::Windows,
            exe: PathBuf::from(r"c:\users\u\appdata\local\programs\mote\MOTE-BRIDGE.EXE"),
            target: Some(PathBuf::from(
                r"C:\Users\u\AppData\Local\Programs\mote\mote-bridge.exe",
            )),
            target_exists: true,
            ..facts()
        };
        assert_eq!(decide(&f), Step::RunHere(State::Installed));
        assert!(same_path(
            Path::new("C:/A/b.exe"),
            Path::new(r"c:\a\B.EXE"),
            true
        ));
        assert!(!same_path(Path::new("/a/B"), Path::new("/a/b"), false));
        assert!(same_path(Path::new("/a/b"), Path::new("/a/b"), false));
    }

    fn root(s: &str) -> String {
        if cfg!(windows) {
            format!(r"C:\{s}")
        } else {
            format!("/{s}")
        }
    }

    fn p(parts: &[&str]) -> PathBuf {
        parts.iter().collect()
    }

    #[cfg(windows)]
    #[test]
    fn targets_on_windows() {
        let w = env(Os::Windows, r"C:\Users\u", &[("LOCALAPPDATA", r"D:\Local")]);
        assert_eq!(
            target(&w),
            Some(p(&[r"D:\Local", "Programs", "mote", "mote-bridge.exe"]))
        );
        let w2 = env(Os::Windows, r"C:\Users\u", &[("LOCALAPPDATA", "relative")]);
        assert_eq!(
            target(&w2),
            Some(p(&[
                r"C:\Users\u",
                "AppData",
                "Local",
                "Programs",
                "mote",
                "mote-bridge.exe"
            ]))
        );
        assert_eq!(autostart_file(&w), None);
        assert!(autostart_supported(&w));
    }

    #[test]
    fn targets_per_os() {
        let h = root("Users/u");
        let m = env(Os::Macos, &h, &[]);
        assert_eq!(
            target(&m),
            Some(p(&[&h, "Applications", "Mote", "mote-bridge"]))
        );
        assert_eq!(
            autostart_file(&m),
            Some(p(&[
                &h,
                "Library",
                "LaunchAgents",
                "io.github.jaminb.mote-bridge.plist"
            ]))
        );
        let h = root("home/u");
        let l = env(Os::Linux, &h, &[]);
        assert_eq!(target(&l), Some(p(&[&h, ".local", "bin", "mote-bridge"])));
        assert_eq!(
            autostart_file(&l),
            Some(p(&[&h, ".config", "autostart", "mote-bridge.desktop"]))
        );
        let cfg = root("cfg");
        let lx = env(Os::Linux, &h, &[("XDG_CONFIG_HOME", &cfg)]);
        assert_eq!(
            autostart_file(&lx),
            Some(p(&[&cfg, "autostart", "mote-bridge.desktop"]))
        );
        let rel = env(Os::Linux, &h, &[("XDG_CONFIG_HOME", "cfg")]);
        assert_eq!(
            autostart_file(&rel),
            autostart_file(&l),
            "relative: ignored"
        );
        assert_eq!(target(&env(Os::Linux, "relative", &[])), None);
        let a = env(Os::Android, &root("data/home"), &[]);
        assert_eq!((target(&a), autostart_file(&a)), (None, None));
        assert!(!autostart_supported(&a));
        let none = Env {
            home: None,
            ..env(Os::Linux, "/", &[])
        };
        assert_eq!((target(&none), autostart_file(&none)), (None, None));
        assert_eq!(
            sibling(Path::new("/x/mote-bridge"), "new"),
            Path::new("/x/mote-bridge.new")
        );
        assert_eq!(
            sibling(Path::new("/x/mote-bridge.exe"), "old"),
            Path::new("/x/mote-bridge.old.exe")
        );
        assert_eq!(
            sibling(Path::new("/x/mote-bridge.exe"), "version"),
            Path::new("/x/mote-bridge.version")
        );
    }

    #[test]
    fn start_entries_quote_or_refuse() {
        let p = Path::new(r"C:\Users\A & B\AppData\Local\Programs\mote\mote-bridge.exe");
        assert_eq!(
            run_value(p).unwrap(),
            r#""C:\Users\A & B\AppData\Local\Programs\mote\mote-bridge.exe" --autostart"#
        );
        assert_eq!(run_value(Path::new("C:\\a\"b\\x.exe")), None);
        assert_eq!(run_value(Path::new("C:\\a\nb\\x.exe")), None);

        let mac = plist(Path::new(
            "/Users/a <b> & 'c\"/Applications/Mote/mote-bridge",
        ))
        .unwrap();
        assert!(mac.contains(
            "<string>/Users/a &lt;b&gt; &amp; &apos;c&quot;/Applications/Mote/mote-bridge</string>"
        ));
        assert!(mac.contains("<string>--autostart</string>"));
        assert!(mac.contains("<key>RunAtLoad</key>\n\t<true/>"));
        assert!(!mac.contains("KeepAlive"));
        assert_eq!(plist(Path::new("/Users/a\nb/mote-bridge")), None);

        let d = desktop_entry(Path::new("/home/a b/.local/bin/mote-bridge")).unwrap();
        assert!(d.contains("Exec=\"/home/a b/.local/bin/mote-bridge\" --autostart\n"));
        assert!(d.contains("Terminal=false") && d.contains("X-GNOME-Autostart-enabled=true"));
        for bad in [
            "/home/a\"b/m",
            "/home/a$b/m",
            "/home/a`b/m",
            "/home/a\\b/m",
            "/home/a%b/m",
            "/home/a\nb/m",
        ] {
            assert_eq!(desktop_entry(Path::new(bad)), None, "{bad:?}");
        }
        // & and < are fine in an Exec value
        assert!(desktop_entry(Path::new("/home/a&<b/m")).is_some());
    }

    #[test]
    fn versions() {
        assert_eq!(Version::parse("0.6.1"), Some(Version(0, 6, 1)));
        assert_eq!(Version::parse("10.0.12"), Some(Version(10, 0, 12)));
        for bad in [
            "",
            "0.6",
            "0.6.1.2",
            "v0.6.1",
            "0.6.x",
            "0..1",
            " 0.6.1",
            "0.6.1-rc1",
            "+1.0.0",
        ] {
            assert_eq!(Version::parse(bad), None, "{bad}");
        }
        assert!(Version(0, 6, 1) > Version(0, 6, 0));
        assert!(Version(0, 10, 0) > Version(0, 9, 9));
        assert!(Version(1, 0, 0) > Version(0, 99, 99));
        assert_eq!(Version(0, 6, 1).to_string(), "0.6.1");
        assert_eq!(Version::own().to_string(), env!("CARGO_PKG_VERSION"));
    }

    #[test]
    fn debug_builds_change_nothing() {
        // test binaries are debug builds: every system-changing call refuses
        const { assert!(cfg!(debug_assertions)) };
        let t = Path::new("/nonexistent/mote-bridge");
        let e = env(Os::Linux, "/nonexistent", &[]);
        assert!(copy_in(t, t).is_err());
        assert!(stage(t, b"x").is_err());
        assert!(swap(t).is_err());
        assert!(write_version(t, Version(0, 6, 0)).is_err());
        assert!(set_autostart(&e, t, true).is_err());
        assert!(hand_off(t, &[]).is_err());
        assert!(uninstall(&e, t, None).is_err());
    }

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("mote-install-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn swap_in_a_temp_dir() {
        let d = tmp("swap");
        let t = d.join("mote-bridge.exe");
        // first install: nothing to set aside
        stage_files(&t, b"one").unwrap();
        swap_files(&t, true).unwrap();
        assert_eq!(std::fs::read(&t).unwrap(), b"one");
        // replace: the old one goes aside
        stage_files(&t, b"two").unwrap();
        swap_files(&t, true).unwrap();
        assert_eq!(std::fs::read(&t).unwrap(), b"two");
        assert_eq!(std::fs::read(sibling(&t, "old")).unwrap(), b"one");
        assert!(!sibling(&t, "new").exists());
        // nothing staged: refused, nothing moved
        assert!(swap_files(&t, true).is_err());
        assert_eq!(std::fs::read(&t).unwrap(), b"two");
        // Unix style: rename over
        let u = d.join("mote-bridge");
        std::fs::write(&u, b"old").unwrap();
        stage_files(&u, b"new").unwrap();
        swap_files(&u, false).unwrap();
        assert_eq!(std::fs::read(&u).unwrap(), b"new");
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn swap_rolls_back_when_the_new_file_cannot_move_in() {
        let d = tmp("rollback");
        let t = d.join("mote-bridge.exe");
        std::fs::write(&t, b"running").unwrap();
        stage_files(&t, b"new").unwrap();
        // the second rename (new -> target) fails, as it can under an antivirus lock
        let mut n = 0;
        let mut flaky = |a: &Path, b: &Path| {
            n += 1;
            if n == 2 {
                Err(std::io::Error::other("locked"))
            } else {
                std::fs::rename(a, b)
            }
        };
        let e = swap_with(&t, true, &mut flaky).unwrap_err();
        assert!(e.contains("moving the new program in"));
        assert_eq!(
            std::fs::read(&t).unwrap(),
            b"running",
            "the old program is back"
        );
        assert!(!sibling(&t, "old").exists());
        // setting the old one aside fails: nothing moved at all
        let mut stuck = |_: &Path, _: &Path| Err(std::io::Error::other("in use"));
        assert!(swap_with(&t, true, &mut stuck).is_err());
        assert_eq!(std::fs::read(&t).unwrap(), b"running");
        assert_eq!(std::fs::read(sibling(&t, "new")).unwrap(), b"new");
        std::fs::remove_dir_all(&d).unwrap();
    }
}
