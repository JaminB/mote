//! Installing the bridge for this user, starting it at login, and replacing its program file.
//!
//! On its first run a release build copies itself to one fixed per-user place (`target`), registers
//! that copy to start at login, and hands over to it; only the installed copy ever listens, so the
//! system firewall asks once, for one path. Everything this module changes outside the bridge's own
//! directories is listed in bridge/AGENTS.md rule 8: the program file (plus an empty `.lock` file and the
//! transient `.new` / `.setup` / `.old` copies) and one start-at-login entry. Nothing here takes a path from the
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
    /// Inside an app (`host.rs`), which owns the program: it installs, updates, starts and ends it.
    Embedded,
}

impl State {
    pub fn name(self) -> &'static str {
        match self {
            State::Installed => "installed",
            State::Portable => "portable",
            State::Dev => "dev",
            State::Unsupported => "unsupported",
            State::Embedded => "embedded",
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
    /// Another bridge holds the default data directory.
    pub running_pid: Option<u32>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Step {
    RunHere(State),
    /// Be (or start) the installed copy: `placement` decides under the install lock.
    Install,
    Uninstall,
}

/// What an installing start does with the install place.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Placement {
    CopyIn,
    /// The installed one is as new or newer: start that one.
    Keep(Version),
    /// The installed program did not say its version: leave it alone.
    Unknown,
}

/// Never a downgrade: an installed program is replaced only when it said itself that it is older.
pub fn placement(exists: bool, installed: Option<Version>, own: Version) -> Placement {
    match installed {
        _ if !exists => Placement::CopyIn,
        Some(v) if v >= own => Placement::Keep(v),
        Some(_) => Placement::CopyIn,
        None => Placement::Unknown,
    }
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
    Step::Install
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

/// The same file: links are resolved first (Linux names a running program by its resolved path, the
/// target is built from `HOME`), and a path that cannot be resolved is compared as it is. Windows
/// paths compare without case and with either slash.
pub fn same_path(a: &Path, b: &Path, windows: bool) -> bool {
    let norm = |p: &Path| {
        let p = std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
        if windows {
            PathBuf::from(p.to_string_lossy().replace('/', "\\").to_lowercase())
        } else {
            p
        }
    };
    norm(a) == norm(b)
}

/// A sibling of the program in its own directory: `mote-bridge.new[.exe]` (staged by the updater),
/// `.setup` (staged by an install), `.old`, `.lock`, `.swap` (there between the two renames of a swap).
pub fn sibling(target: &Path, what: &str) -> PathBuf {
    let exe = target.extension().is_some_and(|e| e == "exe");
    let name = match (what, exe) {
        ("lock" | "swap", _) => format!("mote-bridge.{what}"),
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

/// Who staged a file. Each has its own name, so neither can swap in or delete the other's.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Staged {
    Update,
    Setup,
}

impl Staged {
    pub fn path(self, target: &Path) -> PathBuf {
        sibling(
            target,
            match self {
                Staged::Update => "new",
                Staged::Setup => "setup",
            },
        )
    }
}

type Rename<'a> = dyn FnMut(&Path, &Path) -> std::io::Result<()> + 'a;

/// Put a staged file in place of the program. With `aside` (Windows, where a running program cannot
/// be overwritten but can be renamed) the old one is renamed to `.old` first and put back if the new
/// one cannot be moved in; `.swap` is there until either is done. Only ever called with the computed `target`
/// (or, in tests, a temp dir).
fn swap_with(target: &Path, from: Staged, aside: bool, rename: &mut Rename) -> Result<(), String> {
    let new = from.path(target);
    if !new.is_file() {
        return Err("nothing staged".into());
    }
    if !aside {
        return rename(&new, target).map_err(|e| e.to_string());
    }
    let old = sibling(target, "old");
    let mark = sibling(target, "swap");
    let had = target.exists();
    if had {
        let _ = std::fs::remove_file(&old);
        std::fs::write(&mark, "").map_err(|e| format!("marking the swap: {e}"))?;
        rename(target, &old).map_err(|e| format!("setting the old program aside: {e}"))?;
    }
    let moved = rename(&new, target);
    if moved.is_ok() || (had && rename(&old, target).is_ok()) {
        let _ = std::fs::remove_file(&mark);
    }
    moved.map_err(|e| format!("moving the new program in: {e}"))
}

/// Write the staged file beside the target (fsync, mode 755). Shared by install and update.
fn stage_files(target: &Path, from: Staged, bytes: &[u8]) -> Result<PathBuf, String> {
    use std::io::Write;
    let dir = target.parent().ok_or("no install directory")?;
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let new = from.path(target);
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

/// Was a swap cut off between its two renames, or could not be taken back? Without its `.swap` it went through, and
/// somebody (the person, a virus scanner) took the program away since. A bridge before 0.10.2 leaves no `.swap`.
fn cut_off(target: &Path) -> bool {
    !target.exists() && ["old", "swap"].map(|w| sibling(target, w).is_file()) == [true; 2]
}

/// Puts the program of a swap that was cut off back.
fn repair_files(target: &Path) -> bool {
    let done = cut_off(target) && std::fs::rename(sibling(target, "old"), target).is_ok();
    if done {
        let _ = std::fs::remove_file(sibling(target, "swap"));
    }
    done
}

/// Delete leftovers. The caller holds the install lock, so no swap or install is under way: `.old`
/// and `.setup` belong to nobody. A staged update stays whatever its age: a running bridge may be
/// waiting, for as long as something plays, to swap it in. One that was left over is never applied; the
/// next update writes over it.
fn tidy_files(target: &Path) {
    if target.is_file() {
        for w in ["old", "swap"] {
            let _ = std::fs::remove_file(sibling(target, w));
        }
    }
    let _ = std::fs::remove_file(Staged::Setup.path(target));
}

/// One install, swap or clean-up at a time, over every bridge process of this user. Released when
/// the file is dropped.
fn lock_files(target: &Path, wait: std::time::Duration) -> Result<std::fs::File, String> {
    std::fs::create_dir_all(target.parent().ok_or("no install directory")?)
        .map_err(|e| e.to_string())?;
    let f = std::fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(sibling(target, "lock"))
        .map_err(|e| e.to_string())?;
    let until = std::time::Instant::now() + wait;
    loop {
        if f.try_lock().is_ok() {
            return Ok(f);
        }
        if std::time::Instant::now() >= until {
            return Err("another bridge is being installed right now".into());
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
}

/// The version in `mote-bridge X.Y.Z (pairs with ...)`, what `--version` prints.
fn version_line(out: &str) -> Option<Version> {
    Version::parse(out.strip_prefix("mote-bridge ")?.split(' ').next()?)
}

fn entry_text(os: Os, target: &Path) -> Option<String> {
    if os == Os::Macos {
        plist(target)
    } else {
        desktop_entry(target)
    }
}

// ---- Thin, system-changing code. Each starts with the debug guard. ----

const DEV: &str = "a development build never installs or changes anything outside its directories";

/// Held for a whole install or swap (up to 30 s of waiting for another one).
pub fn lock(target: &Path) -> Result<std::fs::File, String> {
    if cfg!(debug_assertions) {
        return Err(DEV.into());
    }
    lock_files(target, std::time::Duration::from_secs(30))
}

/// Ask a program its version by running it with `--version` (10 s at most). The program itself is the
/// only record of what is installed: a separate note could be stale or missing after a failed write.
pub fn ask_version(program: &Path) -> Option<Version> {
    if cfg!(debug_assertions) {
        return None;
    }
    use std::process::{Command, Stdio};
    let mut cmd = Command::new(program);
    cmd.arg("--version")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(crate::CREATE_NO_WINDOW);
    }
    let mut child = cmd.spawn().ok()?;
    let until = std::time::Instant::now() + std::time::Duration::from_secs(10);
    loop {
        match child.try_wait() {
            Ok(Some(st)) if st.success() => break,
            Ok(Some(_)) | Err(_) => return None,
            Ok(None) if std::time::Instant::now() > until => {
                let _ = child.kill();
                return None;
            }
            Ok(None) => std::thread::sleep(std::time::Duration::from_millis(100)),
        }
    }
    let mut out = String::new();
    std::io::Read::read_to_string(&mut child.stdout.take()?, &mut out).ok()?;
    version_line(&out)
}

/// Copy this program to the target: stage, then swap in. The caller holds the install lock.
pub fn copy_in(exe: &Path, target: &Path) -> Result<(), String> {
    if cfg!(debug_assertions) {
        return Err(DEV.into());
    }
    let bytes = std::fs::read(exe).map_err(|e| e.to_string())?;
    stage_files(target, Staged::Setup, &bytes)?;
    swap(target, Staged::Setup)
}

pub fn stage_update(target: &Path, bytes: &[u8]) -> Result<PathBuf, String> {
    if cfg!(debug_assertions) {
        return Err(DEV.into());
    }
    stage_files(target, Staged::Update, bytes)
}

/// The caller holds the install lock.
pub fn swap(target: &Path, from: Staged) -> Result<(), String> {
    if cfg!(debug_assertions) {
        return Err(DEV.into());
    }
    swap_with(target, from, cfg!(windows), &mut |a, b| {
        std::fs::rename(a, b)
    })
}

/// At start: undo a swap that was cut off (`repair_files`). Not with `--no-install`.
pub fn repair(target: &Path) {
    if cfg!(debug_assertions) {
        return;
    }
    if !cut_off(target) {
        return;
    }
    if let Ok(_lock) = lock(target) {
        if repair_files(target) {
            logln!("Put the installed bridge back after an interrupted update.");
        }
    }
}

/// Delete what an earlier install or update left behind; skipped while one is under way.
pub fn tidy(target: &Path) {
    if cfg!(debug_assertions) {
        return;
    }
    if let Ok(_lock) = lock_files(target, std::time::Duration::ZERO) {
        tidy_files(target);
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
            let text = entry_text(env.os, target)
                .ok_or("the install path cannot be written into a start-at-login entry")?;
            std::fs::create_dir_all(file.parent().ok_or("no folder")?)
                .map_err(|e| e.to_string())?;
            std::fs::write(&file, text).map_err(|e| e.to_string())
        }
        Os::Android => Err("no start at login on this system".into()),
    }
}

/// Is the start-at-login entry there, exactly as this module writes it for the target? An entry the
/// desktop switched off (`Hidden=true`) or one for another path does not count. Reads only.
pub fn autostart_on(env: &Env, target: &Path) -> bool {
    match env.os {
        Os::Windows => windows_run_value().is_some_and(|v| Some(v) == run_value(target)),
        Os::Macos | Os::Linux => {
            let want = entry_text(env.os, target);
            want.is_some()
                && autostart_file(env).and_then(|f| std::fs::read_to_string(f).ok()) == want
        }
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

/// `--uninstall`: the program, the files beside it and the start-at-login entry. Never the data,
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
    for w in ["old", "new", "setup", "swap", "lock"] {
        let _ = std::fs::remove_file(sibling(&target, w));
    }
    let dir = target.parent().map(Path::to_path_buf).unwrap_or_default();
    if same_path(exe, &target, env.os == Os::Windows) && env.os == Os::Windows {
        // a running program cannot delete itself on Windows
        logln_at!(
            "Removed start at login; the install folder is left to delete by hand.",
            "Removed start at login. Delete this folder to finish: {}",
            dir.display()
        );
    } else {
        match std::fs::remove_file(&target) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e.to_string()),
            _ => {}
        }
        let _ = std::fs::remove_dir(&dir);
        logln_at!(
            "Removed the installed bridge and start at login.",
            "Removed {} and start at login.",
            target.display()
        );
    }
    if let Ok(d) = crate::paths::resolve_dirs(env, &crate::paths::DirFlags::default()) {
        logln_at!(
            "Your data, cache and kept files stay where they are.",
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
    }

    #[test]
    fn placement_never_downgrades() {
        let own = Version(0, 6, 0);
        assert_eq!(placement(false, None, own), Placement::CopyIn);
        assert_eq!(
            placement(true, Some(Version(0, 5, 9)), own),
            Placement::CopyIn
        );
        for v in [Version(0, 6, 0), Version(0, 6, 2), Version(1, 0, 0)] {
            assert_eq!(placement(true, Some(v), own), Placement::Keep(v));
        }
        // a program that does not say its version is not known to be older
        assert_eq!(placement(true, None, own), Placement::Unknown);
    }

    #[test]
    fn version_lines() {
        assert_eq!(
            version_line("mote-bridge 0.6.2 (pairs with https://x)\n"),
            Some(Version(0, 6, 2))
        );
        for bad in [
            "",
            "0.6.2",
            "other 0.6.2 (",
            "mote-bridge 0.6 (",
            "mote-bridge v0.6.2 (",
        ] {
            assert_eq!(version_line(bad), None, "{bad}");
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
            sibling(Path::new("/x/mote-bridge.exe"), "lock"),
            Path::new("/x/mote-bridge.lock")
        );
        let x = Path::new("/x/mote-bridge.exe");
        assert_ne!(Staged::Update.path(x), Staged::Setup.path(x));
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
        assert!(stage_update(t, b"x").is_err());
        assert!(swap(t, Staged::Setup).is_err());
        assert!(swap(t, Staged::Update).is_err());
        assert!(lock(t).is_err());
        assert_eq!(ask_version(t), None);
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
        stage_files(&t, Staged::Update, b"one").unwrap();
        mv(&t, true).unwrap();
        assert_eq!(std::fs::read(&t).unwrap(), b"one");
        // replace: the old one goes aside
        stage_files(&t, Staged::Update, b"two").unwrap();
        mv(&t, true).unwrap();
        assert_eq!(std::fs::read(&t).unwrap(), b"two");
        assert_eq!(std::fs::read(sibling(&t, "old")).unwrap(), b"one");
        assert!(!sibling(&t, "new").exists());
        // nothing staged: refused, nothing moved
        assert!(mv(&t, true).is_err());
        assert_eq!(std::fs::read(&t).unwrap(), b"two");
        // Unix style: rename over
        let u = d.join("mote-bridge");
        std::fs::write(&u, b"old").unwrap();
        stage_files(&u, Staged::Update, b"new").unwrap();
        mv(&u, false).unwrap();
        assert_eq!(std::fs::read(&u).unwrap(), b"new");
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn swap_rolls_back_when_the_new_file_cannot_move_in() {
        let d = tmp("rollback");
        let t = d.join("mote-bridge.exe");
        std::fs::write(&t, b"running").unwrap();
        stage_files(&t, Staged::Update, b"new").unwrap();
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
        let e = swap_with(&t, Staged::Update, true, &mut flaky).unwrap_err();
        assert!(e.contains("moving the new program in"));
        assert_eq!(
            std::fs::read(&t).unwrap(),
            b"running",
            "the old program is back"
        );
        assert!(!sibling(&t, "swap").exists());
        assert!(!sibling(&t, "old").exists());
        // setting the old one aside fails: nothing moved at all
        let mut stuck = |_: &Path, _: &Path| Err(std::io::Error::other("in use"));
        assert!(swap_with(&t, Staged::Update, true, &mut stuck).is_err());
        assert_eq!(std::fs::read(&t).unwrap(), b"running");
        assert_eq!(std::fs::read(sibling(&t, "new")).unwrap(), b"new");
        std::fs::remove_dir_all(&d).unwrap();
    }

    fn mv(t: &Path, aside: bool) -> Result<(), String> {
        swap_with(t, Staged::Update, aside, &mut |a, b| std::fs::rename(a, b))
    }

    #[test]
    fn an_install_and_an_update_never_touch_each_others_file() {
        let d = tmp("staged");
        let t = d.join("mote-bridge.exe");
        std::fs::write(&t, b"running").unwrap();
        stage_files(&t, Staged::Update, b"signed").unwrap();
        stage_files(&t, Staged::Setup, b"copied").unwrap();
        assert_eq!(std::fs::read(Staged::Update.path(&t)).unwrap(), b"signed");
        swap_with(&t, Staged::Setup, true, &mut |a, b| std::fs::rename(a, b)).unwrap();
        assert_eq!(std::fs::read(&t).unwrap(), b"copied");
        assert_eq!(std::fs::read(Staged::Update.path(&t)).unwrap(), b"signed");
        // a clean-up keeps a staged update however old: a bridge may be waiting for playback to end
        let two_days = std::time::SystemTime::now() - std::time::Duration::from_secs(48 * 3600);
        std::fs::File::options()
            .write(true)
            .open(Staged::Update.path(&t))
            .and_then(|f| f.set_modified(two_days))
            .unwrap();
        stage_files(&t, Staged::Setup, b"left").unwrap();
        tidy_files(&t);
        assert!(!sibling(&t, "old").exists() && !Staged::Setup.path(&t).exists());
        assert_eq!(std::fs::read(Staged::Update.path(&t)).unwrap(), b"signed");
        assert_eq!(std::fs::read(&t).unwrap(), b"copied");
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn a_swap_cut_off_between_its_renames_is_undone() {
        let d = tmp("repair");
        let t = d.join("mote-bridge.exe");
        for from in [Staged::Update, Staged::Setup] {
            std::fs::write(&t, b"old").unwrap();
            stage_files(&t, from, b"new").unwrap();
            // the computer goes off after the first of the two
            let mut first = true;
            let cut = swap_with(&t, from, true, &mut |a, b| {
                if std::mem::take(&mut first) {
                    return std::fs::rename(a, b);
                }
                Err(std::io::ErrorKind::Other.into())
            });
            assert!(cut.is_err() && !t.exists());
            // a clean-up must not delete the only copy, nor what tells that it was cut off
            tidy_files(&t);
            assert!(repair_files(&t), "{from:?}");
            assert_eq!(std::fs::read(&t).unwrap(), b"old");
            assert!(!sibling(&t, "old").exists() && !sibling(&t, "swap").exists());
        }
        // a program that is there is never overwritten by `.old`, and nothing to repair is no repair
        std::fs::write(sibling(&t, "old"), b"older").unwrap();
        assert!(!repair_files(&t));
        assert_eq!(std::fs::read(&t).unwrap(), b"old");
        std::fs::remove_file(sibling(&t, "old")).unwrap();
        std::fs::remove_file(&t).unwrap();
        assert!(!repair_files(&t));
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn a_program_that_was_taken_away_stays_away() {
        let d = tmp("taken");
        let t = d.join("mote-bridge.exe");
        std::fs::write(&t, b"one").unwrap();
        stage_files(&t, Staged::Update, b"two").unwrap();
        swap_with(&t, Staged::Update, true, &mut |a, b| std::fs::rename(a, b)).unwrap();
        // the update went through; then the person, or a virus scanner, removes the program
        std::fs::remove_file(&t).unwrap();
        // whatever is staged by then
        stage_files(&t, Staged::Update, b"three").unwrap();
        assert!(sibling(&t, "old").is_file() && !sibling(&t, "swap").exists());
        assert!(!repair_files(&t));
        assert!(!t.exists());
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn one_install_at_a_time() {
        let d = tmp("lock");
        let t = d.join("bin").join("mote-bridge");
        let first = lock_files(&t, std::time::Duration::ZERO).unwrap();
        assert!(lock_files(&t, std::time::Duration::ZERO).is_err());
        drop(first);
        assert!(lock_files(&t, std::time::Duration::ZERO).is_ok());
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn only_our_own_login_entry_counts_as_on() {
        let d = tmp("autostart");
        let t = Path::new("/home/u/.local/bin/mote-bridge");
        for os in [Os::Linux, Os::Macos] {
            let e = env(os, d.to_str().unwrap(), &[]);
            let f = autostart_file(&e).unwrap();
            assert!(!autostart_on(&e, t), "no entry");
            std::fs::create_dir_all(f.parent().unwrap()).unwrap();
            let text = entry_text(os, t).unwrap();
            std::fs::write(&f, &text).unwrap();
            assert!(autostart_on(&e, t));
            assert!(!autostart_on(&e, Path::new("/elsewhere/mote-bridge")));
            std::fs::write(&f, format!("{text}Hidden=true\n")).unwrap();
            assert!(!autostart_on(&e, t), "switched off by the desktop");
            // a path no entry can be written for is never on
            std::fs::remove_file(&f).unwrap();
            assert!(!autostart_on(&e, Path::new("/home/a\nb/m")));
        }
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn a_linked_home_is_the_same_place() {
        let d = tmp("link");
        let real = d.join("real");
        std::fs::create_dir_all(real.join(".local/bin")).unwrap();
        std::os::unix::fs::symlink(&real, d.join("home")).unwrap();
        let exe = real.join(".local/bin/mote-bridge");
        let target = d.join("home/.local/bin/mote-bridge");
        let f = |exe: &Path| Facts {
            exe: exe.to_path_buf(),
            target: Some(target.clone()),
            ..facts()
        };
        let other = d.join("mote-bridge");
        std::fs::write(&other, b"x").unwrap();
        // not installed yet: the target does not resolve, so this is not it
        assert_eq!(decide(&f(&other)), Step::Install);
        std::fs::write(&exe, b"x").unwrap();
        let exe = std::fs::canonicalize(&exe).unwrap();
        assert_eq!(decide(&f(&exe)), Step::RunHere(State::Installed));
        assert_eq!(decide(&f(&other)), Step::Install);
        std::fs::remove_dir_all(&d).unwrap();
    }
}
