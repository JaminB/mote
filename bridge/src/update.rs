//! Updating the installed bridge from the page (`POST /update`).
//!
//! The page asks; it names nothing. The bridge fetches a manifest from one fixed URL on GitHub's
//! release hosts, checks its Ed25519 signature against the public keys built into this program
//! (`bridge/release-keys.txt`) before reading anything else from it, takes only a strictly newer
//! version, downloads its own build from the fixed release URL of that version, checks the
//! SHA-256 the signed manifest gives, unpacks it, runs the new file with `--version`, and only then
//! puts it in place of its own program file (install.rs `swap`) and restarts. Nothing else is ever
//! written, and nothing the page sends reaches any of it.

use crate::install::{State, Version};
use serde_json::{json, Value};

pub const MANIFEST_MAX: usize = 16 * 1024;
pub const SIG_LEN: usize = 64;
pub const ASSET_MAX: u64 = 64 * 1024 * 1024;
pub const EXE_MAX: usize = 128 * 1024 * 1024;
pub const HOSTS: &[&str] = &[
    "github.com",
    "objects.githubusercontent.com",
    "release-assets.githubusercontent.com",
];
pub const LATEST: &str = "https://github.com/JaminB/mote/releases/latest/download/";
const RELEASE: &str = "https://github.com/JaminB/mote/releases/download/";
pub const MANIFEST: &str = "mote-bridge.manifest";

/// The release signing keys, built in.
pub const KEYS_FILE: &str = include_str!("../release-keys.txt");

/// The asset names a manifest may list (the same names as js/platform.js and the release workflow).
pub const ASSETS: &[&str] = &[
    "mote-bridge-windows-x64.exe",
    "mote-bridge-macos.tar.gz",
    "mote-bridge-linux-x64.tar.gz",
    "mote-bridge-linux-arm64.tar.gz",
    "mote-bridge-android-arm64.tar.gz",
];

fn hex32(s: &str) -> Option<[u8; 32]> {
    if s.len() != 64 || !s.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let mut out = [0u8; 32];
    for (i, o) in out.iter_mut().enumerate() {
        *o = u8::from_str_radix(&s[i * 2..i * 2 + 2], 16).ok()?;
    }
    Some(out)
}

/// Public keys: 64 hex digits per line; `#` comments and blank lines skipped. No key: no updates.
pub fn keys(text: &str) -> Vec<[u8; 32]> {
    text.lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with('#'))
        .filter_map(hex32)
        .collect()
}

/// Is `sig` an Ed25519 signature over exactly these manifest bytes by one of the keys?
pub fn verify(keys: &[[u8; 32]], manifest: &[u8], sig: &[u8]) -> bool {
    use aws_lc_rs::signature::{UnparsedPublicKey, ED25519};
    sig.len() == SIG_LEN
        && keys.iter().any(|k| {
            UnparsedPublicKey::new(&ED25519, k)
                .verify(manifest, sig)
                .is_ok()
        })
}

#[derive(Debug, PartialEq, Eq)]
pub struct Manifest {
    pub version: Version,
    pub files: Vec<(String, [u8; 32])>,
}

impl Manifest {
    pub fn sha(&self, name: &str) -> Option<[u8; 32]> {
        self.files.iter().find(|(n, _)| n == name).map(|(_, s)| *s)
    }
}

/// `mote-bridge-manifest 1`, `version X.Y.Z`, then `sha256 <64 hex> <asset>` lines; LF only.
pub fn parse_manifest(bytes: &[u8]) -> Result<Manifest, String> {
    if bytes.len() > MANIFEST_MAX {
        return Err("manifest too large".into());
    }
    let text = std::str::from_utf8(bytes).map_err(|_| "manifest is not UTF-8")?;
    if text.contains('\r') {
        return Err("manifest has CR line ends".into());
    }
    let mut lines = text.strip_suffix('\n').unwrap_or(text).split('\n');
    if lines.next() != Some("mote-bridge-manifest 1") {
        return Err("not a version 1 manifest".into());
    }
    let version = lines
        .next()
        .and_then(|l| l.strip_prefix("version "))
        .and_then(Version::parse)
        .ok_or("manifest has no version")?;
    let mut files: Vec<(String, [u8; 32])> = Vec::new();
    for l in lines {
        let mut p = l.split(' ');
        let (Some("sha256"), Some(h), Some(name), None) = (p.next(), p.next(), p.next(), p.next())
        else {
            return Err("bad manifest line".into());
        };
        let sha = hex32(h)
            .filter(|_| h.bytes().all(|b| !b.is_ascii_uppercase()))
            .ok_or("bad checksum")?;
        if !ASSETS.contains(&name) {
            return Err(format!("unknown file {name:?}"));
        }
        if files.iter().any(|(n, _)| n == name) {
            return Err(format!("{name} listed twice"));
        }
        files.push((name.to_string(), sha));
    }
    if files.is_empty() {
        return Err("manifest lists no files".into());
    }
    Ok(Manifest { version, files })
}

/// This system's build (`std::env::consts` names).
pub fn asset_name(os: &str, arch: &str) -> Option<&'static str> {
    match (os, arch) {
        ("windows", "x86_64") => Some("mote-bridge-windows-x64.exe"),
        ("macos", "x86_64" | "aarch64") => Some("mote-bridge-macos.tar.gz"),
        ("linux", "x86_64") => Some("mote-bridge-linux-x64.tar.gz"),
        ("linux", "aarch64") => Some("mote-bridge-linux-arm64.tar.gz"),
        _ => None,
    }
}

pub fn asset_url(v: &Version, name: &str) -> String {
    format!("{RELEASE}bridge-v{v}/{name}")
}

fn octal(field: &[u8]) -> Option<u64> {
    let s = std::str::from_utf8(field).ok()?;
    let s = s.trim_matches(|c| c == '\0' || c == ' ');
    if s.is_empty() || !s.bytes().all(|b| (b'0'..=b'7').contains(&b)) {
        return None;
    }
    u64::from_str_radix(s, 8).ok()
}

/// The program inside a downloaded asset: a `.exe` as it is; a `.tar.gz` must hold exactly one
/// regular file named `mote-bridge` and nothing after it but zero blocks. Inflating stops at a cap,
/// so a gzip bomb costs at most that much memory.
pub fn unpack(name: &str, bytes: &[u8]) -> Result<Vec<u8>, String> {
    if name.ends_with(".exe") {
        if bytes.len() > EXE_MAX {
            return Err("program too large".into());
        }
        return Ok(bytes.to_vec());
    }
    if !name.ends_with(".tar.gz") {
        return Err("unknown archive".into());
    }
    use std::io::Read;
    let cap = EXE_MAX + 64 * 1024;
    let mut tar = Vec::new();
    flate2::read::GzDecoder::new(bytes)
        .take(cap as u64 + 1)
        .read_to_end(&mut tar)
        .map_err(|_| "the archive is damaged")?;
    if tar.len() > cap {
        return Err("program too large".into());
    }
    if tar.len() < 512 {
        return Err("the archive is damaged".into());
    }
    let h = &tar[..512];
    let name_field = &h[..100];
    let end = name_field.iter().position(|&b| b == 0).unwrap_or(100);
    if &name_field[..end] != b"mote-bridge" || name_field[end..].iter().any(|&b| b != 0) {
        return Err("the archive holds something other than mote-bridge".into());
    }
    // ustar prefix (a directory part of the name) must be empty
    if &h[257..262] == b"ustar" && h[345..500].iter().any(|&b| b != 0) {
        return Err("the archive holds something other than mote-bridge".into());
    }
    if !matches!(h[156], b'0' | 0) {
        return Err("the archive entry is not a plain file".into());
    }
    let want = octal(&h[148..156]).ok_or("the archive is damaged")?;
    let sum: u64 = h
        .iter()
        .enumerate()
        .map(|(i, &b)| {
            if (148..156).contains(&i) {
                32
            } else {
                b as u64
            }
        })
        .sum();
    if sum != want {
        return Err("the archive is damaged".into());
    }
    let size = octal(&h[124..136]).ok_or("the archive is damaged")? as usize;
    if size > EXE_MAX {
        return Err("program too large".into());
    }
    let data_end = 512 + size;
    if tar.len() < data_end {
        return Err("the archive is damaged".into());
    }
    if tar[data_end..].iter().any(|&b| b != 0) {
        return Err("the archive holds more than one file".into());
    }
    Ok(tar[512..data_end].to_vec())
}

/// A program for this system by its first bytes, and big enough to be the bridge.
pub fn looks_like_program(os: &str, bytes: &[u8]) -> bool {
    if bytes.len() < 1024 * 1024 {
        return false;
    }
    let m = &bytes[..4];
    match os {
        "windows" => &m[..2] == b"MZ",
        "linux" | "android" => m == b"\x7fELF",
        "macos" => matches!(
            m,
            [0xfe, 0xed, 0xfa, 0xce | 0xcf]
                | [0xce | 0xcf, 0xfa, 0xed, 0xfe]
                | [0xca, 0xfe, 0xba, 0xbe]
        ),
        _ => false,
    }
}

pub fn sha256(b: &[u8]) -> [u8; 32] {
    let d = aws_lc_rs::digest::digest(&aws_lc_rs::digest::SHA256, b);
    let mut out = [0u8; 32];
    out.copy_from_slice(d.as_ref());
    out
}

/// May this bridge update itself? `Err` says why not, in the words the page maps to its own.
pub fn can(state: State, keys: usize, persistent: bool) -> Result<(), &'static str> {
    match state {
        State::Installed => {}
        State::Portable => return Err("not installed"),
        State::Dev => return Err("development build"),
        State::Unsupported => return Err("unsupported system"),
    }
    if keys == 0 {
        return Err("no release key");
    }
    if !persistent {
        return Err("no data directory");
    }
    Ok(())
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Phase {
    Idle,
    Checking,
    Downloading,
    Verifying,
    Ready,
    Restarting,
    Failed,
}

impl Phase {
    pub fn name(self) -> &'static str {
        match self {
            Phase::Idle => "idle",
            Phase::Checking => "checking",
            Phase::Downloading => "downloading",
            Phase::Verifying => "verifying",
            Phase::Ready => "ready",
            Phase::Restarting => "restarting",
            Phase::Failed => "failed",
        }
    }

    /// A run is under way: a second POST does not start another.
    pub fn busy(self) -> bool {
        matches!(
            self,
            Phase::Checking | Phase::Downloading | Phase::Verifying | Phase::Restarting
        )
    }
}

/// Why an update failed, as a code the page turns into words.
pub const E_NETWORK: &str = "network";
pub const E_SIGNATURE: &str = "signature";
pub const E_REPLACE: &str = "replace";
pub const E_SYSTEM: &str = "system";

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Status {
    pub phase: Phase,
    pub found: Option<Version>,
    /// `latest` once a check found nothing newer.
    pub result: Option<&'static str>,
    pub error: Option<&'static str>,
    pub received: u64,
    pub total: u64,
    /// The page asked again while Ready: swap now, playback or not.
    pub now: bool,
}

impl Default for Status {
    fn default() -> Self {
        Status {
            phase: Phase::Idle,
            found: None,
            result: None,
            error: None,
            received: 0,
            total: 0,
            now: false,
        }
    }
}

impl Status {
    pub fn to_json(&self, can: Result<(), &'static str>) -> Value {
        json!({
            "can": can.is_ok(),
            "why": can.err(),
            "phase": self.phase.name(),
            "found": self.found.map(|v| v.to_string()),
            "result": self.result,
            "error": self.error,
            "received": self.received,
            "total": self.total,
        })
    }

    pub fn fail(&mut self, e: &'static str) {
        self.phase = Phase::Failed;
        self.error = Some(e);
    }
}

// ---- The run itself: thin glue around the checks above. ----

use crate::App;
use std::{sync::Arc, time::Duration};

fn set(app: &App, f: impl FnOnce(&mut Status)) {
    f(&mut app.update.lock().unwrap());
}

async fn get(url: &str, max: u64, total: u64, app: Option<&App>) -> Result<Vec<u8>, String> {
    let mut sink = |n: u64, t: u64| {
        if let Some(a) = app {
            set(a, |s| {
                s.received = n;
                s.total = t;
            });
        }
    };
    crate::fetch::get_capped(
        url,
        HOSTS,
        max,
        Duration::from_secs(total),
        Duration::from_secs(30),
        crate::netguard::Scope::Public,
        &mut sink,
    )
    .await
}

/// Run the new program with `--version` (10 s at most); it must name the signed version.
fn smoke_test(path: &std::path::Path, v: Version) -> bool {
    use std::process::{Command, Stdio};
    let mut cmd = Command::new(path);
    cmd.arg("--version")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let Ok(mut child) = cmd.spawn() else {
        return false;
    };
    let until = std::time::Instant::now() + Duration::from_secs(10);
    loop {
        match child.try_wait() {
            Ok(Some(st)) if st.success() => break,
            Ok(Some(_)) | Err(_) => return false,
            Ok(None) if std::time::Instant::now() > until => {
                let _ = child.kill();
                return false;
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(100)),
        }
    }
    let mut out = String::new();
    if let Some(mut o) = child.stdout.take() {
        use std::io::Read;
        let _ = o.read_to_string(&mut out);
    }
    out.starts_with(&format!("mote-bridge {v} "))
}

/// The whole update, from the check to the restart. Every failure leaves the old program in place.
pub async fn run(app: Arc<App>) {
    let Some(target) = app.install_target.clone() else {
        return set(&app, |s| s.fail(E_SYSTEM));
    };
    let keys = keys(KEYS_FILE);
    // 1. the signed manifest
    let (mu, su) = (
        format!("{LATEST}{MANIFEST}"),
        format!("{LATEST}{MANIFEST}.sig"),
    );
    let (m, sig) = match tokio::join!(
        get(&mu, MANIFEST_MAX as u64, 30, None),
        get(&su, SIG_LEN as u64, 30, None)
    ) {
        (Ok(m), Ok(s)) => (m, s),
        _ => return set(&app, |s| s.fail(E_NETWORK)),
    };
    if !verify(&keys, &m, &sig) {
        return set(&app, |s| s.fail(E_SIGNATURE));
    }
    let Ok(manifest) = parse_manifest(&m) else {
        return set(&app, |s| s.fail(E_SIGNATURE));
    };
    if manifest.version <= Version::own() {
        return set(&app, |s| {
            s.phase = Phase::Idle;
            s.result = Some("latest");
        });
    }
    let v = manifest.version;
    let (Some(name), os) = (
        asset_name(std::env::consts::OS, std::env::consts::ARCH),
        std::env::consts::OS,
    ) else {
        return set(&app, |s| s.fail(E_SYSTEM));
    };
    let Some(want) = manifest.sha(name) else {
        return set(&app, |s| s.fail(E_SYSTEM));
    };
    // 2. this system's build, checked against the signed checksum
    set(&app, |s| {
        s.phase = Phase::Downloading;
        s.found = Some(v);
    });
    let asset = match get(&asset_url(&v, name), ASSET_MAX, 600, Some(&app)).await {
        Ok(a) => a,
        Err(_) => return set(&app, |s| s.fail(E_NETWORK)),
    };
    if sha256(&asset) != want {
        return set(&app, |s| s.fail(E_SIGNATURE));
    }
    // 3. unpack, stage beside the program, and ask it its version
    set(&app, |s| s.phase = Phase::Verifying);
    let staged = tokio::task::spawn_blocking({
        let target = target.clone();
        move || -> Result<[u8; 32], &'static str> {
            let prog = unpack(name, &asset).map_err(|_| E_SIGNATURE)?;
            if !looks_like_program(os, &prog) {
                return Err(E_SIGNATURE);
            }
            let sum = sha256(&prog);
            let new = crate::install::stage(&target, &prog).map_err(|_| E_REPLACE)?;
            if !smoke_test(&new, v) {
                let _ = std::fs::remove_file(&new);
                return Err(E_REPLACE);
            }
            Ok(sum)
        }
    })
    .await;
    let sum = match staged {
        Ok(Ok(s)) => s,
        Ok(Err(e)) => return set(&app, |s| s.fail(e)),
        Err(_) => return set(&app, |s| s.fail(E_REPLACE)),
    };
    // 4. wait until nothing plays (or the page says now)
    set(&app, |s| s.phase = Phase::Ready);
    loop {
        let now = app.update.lock().unwrap().now;
        let watching = app.viewers.lock().unwrap().watching_any(crate::api::now());
        if now || (!watching && !app.store.any_players()) {
            break;
        }
        tokio::time::sleep(Duration::from_secs(2)).await;
    }
    // 5. swap: the staged file must still be what was checked
    let new = crate::install::sibling(&target, "new");
    let swapped = tokio::task::spawn_blocking({
        let target = target.clone();
        move || -> Result<(), ()> {
            let b = std::fs::read(&new).map_err(|_| ())?;
            if sha256(&b) != sum {
                let _ = std::fs::remove_file(&new);
                return Err(());
            }
            crate::install::swap(&target).map_err(|_| ())?;
            let _ = crate::install::write_version(&target, v);
            Ok(())
        }
    })
    .await;
    if !matches!(swapped, Ok(Ok(()))) {
        return set(&app, |s| s.fail(E_REPLACE));
    }
    // 6. restart into the new program (same path, same arguments, same port and token)
    set(&app, |s| s.phase = Phase::Restarting);
    println!("Updated to {v}; restarting.");
    tokio::time::sleep(Duration::from_millis(500)).await;
    app.restart.notify_one();
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use aws_lc_rs::signature::{Ed25519KeyPair, KeyPair};

    fn keypair() -> Ed25519KeyPair {
        let rng = aws_lc_rs::rand::SystemRandom::new();
        let pkcs8 = Ed25519KeyPair::generate_pkcs8(&rng).unwrap();
        Ed25519KeyPair::from_pkcs8(pkcs8.as_ref()).unwrap()
    }

    fn pubkey(k: &Ed25519KeyPair) -> [u8; 32] {
        k.public_key().as_ref().try_into().unwrap()
    }

    const SHA: &str = "0000000000000000000000000000000000000000000000000000000000000abc";

    fn manifest(v: &str) -> String {
        format!(
            "mote-bridge-manifest 1\nversion {v}\nsha256 {SHA} mote-bridge-windows-x64.exe\nsha256 {SHA} mote-bridge-linux-x64.tar.gz\n"
        )
    }

    #[test]
    fn keys_skip_comments_and_bad_lines() {
        let k = format!(
            "# Mote release keys\n\n{}\nnot a key\n  {}  \n{}\n",
            "ab".repeat(32),
            "CD".repeat(32),
            "ef".repeat(31)
        );
        let v = keys(&k);
        assert_eq!(v, vec![[0xab; 32], [0xcd; 32]]);
        assert!(keys("# only a comment\n").is_empty());
        assert!(keys("").is_empty());
        // every key line of the built-in file parses (comments only would mean: no updates)
        let lines = KEYS_FILE
            .lines()
            .map(str::trim)
            .filter(|l| !l.is_empty() && !l.starts_with('#'))
            .count();
        assert_eq!(keys(KEYS_FILE).len(), lines);
    }

    #[test]
    fn verify_with_a_key_made_here() {
        let kp = keypair();
        let other = keypair();
        let m = manifest("0.6.1");
        let sig = kp.sign(m.as_bytes());
        let ks = [pubkey(&kp)];
        assert!(verify(&ks, m.as_bytes(), sig.as_ref()));
        // any key of several
        assert!(verify(
            &[pubkey(&other), pubkey(&kp)],
            m.as_bytes(),
            sig.as_ref()
        ));
        // tampered manifest, wrong key, short or long signature, no keys
        let tampered = m.replace("0.6.1", "0.6.2");
        assert!(!verify(&ks, tampered.as_bytes(), sig.as_ref()));
        assert!(!verify(&[pubkey(&other)], m.as_bytes(), sig.as_ref()));
        assert!(!verify(&ks, m.as_bytes(), &sig.as_ref()[..63]));
        let mut long = sig.as_ref().to_vec();
        long.push(0);
        assert!(!verify(&ks, m.as_bytes(), &long));
        assert!(!verify(&[], m.as_bytes(), sig.as_ref()));
        let mut flipped = sig.as_ref().to_vec();
        flipped[10] ^= 1;
        assert!(!verify(&ks, m.as_bytes(), &flipped));
    }

    #[test]
    fn verify_a_signature_made_by_openssl() {
        // A throwaway key made with `openssl genpkey -algorithm ed25519` in a temp dir and deleted
        // right after; the manifest signed with `openssl pkeyutl -sign -rawin`, as the release job
        // does, and the public key printed the way C2 tells the maintainer to. Only the public
        // half, the manifest and the signature are kept (bridge/testdata).
        let (pk, m, sig) = openssl_fixture();
        let ks = keys(&pk);
        assert_eq!(ks.len(), 1);
        assert!(verify(&ks, &m, &sig));
        let mut bad = m.clone();
        bad[0] ^= 1;
        assert!(!verify(&ks, &bad, &sig));
    }

    fn openssl_fixture() -> (String, Vec<u8>, Vec<u8>) {
        let pk = include_str!("../testdata/openssl-fixture.pub").to_string();
        let m = include_bytes!("../testdata/openssl-fixture.manifest").to_vec();
        let sig = include_bytes!("../testdata/openssl-fixture.manifest.sig").to_vec();
        (pk, m, sig)
    }

    #[test]
    fn manifests_parse_and_refuse() {
        let m = parse_manifest(manifest("0.6.1").as_bytes()).unwrap();
        assert_eq!(m.version, Version(0, 6, 1));
        assert_eq!(m.files.len(), 2);
        assert!(m.sha("mote-bridge-windows-x64.exe").is_some());
        assert!(m.sha("mote-bridge-macos.tar.gz").is_none());
        let no_final_lf = manifest("0.6.1");
        assert!(parse_manifest(no_final_lf.trim_end().as_bytes()).is_ok());
        for bad in [
            String::new(),
            manifest("0.6.1").replace("manifest 1", "manifest 2"),
            manifest("0.6.1").replace('\n', "\r\n"),
            manifest("0.6"),
            manifest("v0.6.1"),
            manifest("0.6.1").replace("mote-bridge-linux-x64.tar.gz", "../evil"),
            manifest("0.6.1").replace(
                "mote-bridge-linux-x64.tar.gz",
                "mote-bridge-windows-x64.exe",
            ),
            manifest("0.6.1").replace(&format!("{SHA} mote-bridge-linux"), "abc mote-bridge-linux"),
            manifest("0.6.1").replace(
                &format!("{SHA} mote-bridge-linux"),
                &format!("{} mote-bridge-linux", SHA.to_uppercase()),
            ),
            manifest("0.6.1").replace("sha256", "md5"),
            format!("{}extra\n", manifest("0.6.1")),
            format!("{}\n", manifest("0.6.1")),
            "mote-bridge-manifest 1\nversion 0.6.1\n".into(),
            format!("{}{}", manifest("0.6.1"), "#".repeat(MANIFEST_MAX)),
        ] {
            assert!(parse_manifest(bad.as_bytes()).is_err(), "accepted {bad:?}");
        }
        assert!(parse_manifest(&[0xff, 0xfe]).is_err());
    }

    #[test]
    fn only_a_strictly_newer_version_counts() {
        let own = Version(0, 6, 0);
        let newer = |s: &str| parse_manifest(manifest(s).as_bytes()).unwrap().version > own;
        assert!(newer("0.6.1") && newer("0.7.0") && newer("1.0.0"));
        assert!(!newer("0.6.0") && !newer("0.5.9"));
    }

    #[test]
    fn asset_names_and_urls() {
        assert_eq!(
            asset_name("windows", "x86_64"),
            Some("mote-bridge-windows-x64.exe")
        );
        assert_eq!(
            asset_name("macos", "aarch64"),
            Some("mote-bridge-macos.tar.gz")
        );
        assert_eq!(
            asset_name("linux", "aarch64"),
            Some("mote-bridge-linux-arm64.tar.gz")
        );
        assert_eq!(asset_name("android", "aarch64"), None);
        assert_eq!(asset_name("windows", "aarch64"), None);
        for n in ASSETS {
            assert!(n.starts_with("mote-bridge-"));
        }
        assert_eq!(
            asset_url(&Version(0, 6, 1), "mote-bridge-linux-x64.tar.gz"),
            "https://github.com/JaminB/mote/releases/download/bridge-v0.6.1/mote-bridge-linux-x64.tar.gz"
        );
        let u = url::Url::parse(&asset_url(&Version(1, 2, 3), "x")).unwrap();
        assert!(HOSTS.contains(&u.host_str().unwrap()));
        let l = url::Url::parse(LATEST).unwrap();
        assert!(HOSTS.contains(&l.host_str().unwrap()) && l.scheme() == "https");
    }

    /// A ustar header for one entry.
    pub fn header(name: &[u8], size: usize, kind: u8) -> [u8; 512] {
        let mut h = [0u8; 512];
        h[..name.len()].copy_from_slice(name);
        h[100..107].copy_from_slice(b"0000755");
        h[124..135].copy_from_slice(format!("{size:011o}").as_bytes());
        h[136..147].copy_from_slice(b"00000000000");
        h[156] = kind;
        h[257..263].copy_from_slice(b"ustar\0");
        h[263..265].copy_from_slice(b"00");
        h[148..156].copy_from_slice(b"        ");
        let sum: u32 = h.iter().map(|&b| b as u32).sum();
        h[148..155].copy_from_slice(format!("{sum:06o}\0").as_bytes());
        h
    }

    fn entry(name: &[u8], data: &[u8], kind: u8) -> Vec<u8> {
        let mut v = header(name, data.len(), kind).to_vec();
        v.extend_from_slice(data);
        v.resize(v.len().div_ceil(512) * 512, 0);
        v
    }

    fn gz(b: &[u8]) -> Vec<u8> {
        use std::io::Write;
        let mut e = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
        e.write_all(b).unwrap();
        e.finish().unwrap()
    }

    fn end(mut v: Vec<u8>) -> Vec<u8> {
        v.extend_from_slice(&[0u8; 1024]);
        v
    }

    #[test]
    fn unpack_one_program() {
        let prog = b"\x7fELF and the rest".to_vec();
        let t = gz(&end(entry(b"mote-bridge", &prog, b'0')));
        assert_eq!(unpack("mote-bridge-linux-x64.tar.gz", &t).unwrap(), prog);
        assert_eq!(unpack("x.exe", b"MZ..").unwrap(), b"MZ..");
        assert!(unpack("x.zip", b"PK").is_err());
    }

    #[test]
    fn unpack_refuses_hostile_archives() {
        let p = b"program".to_vec();
        let n = "mote-bridge-linux-x64.tar.gz";
        let two = {
            let mut v = entry(b"mote-bridge", &p, b'0');
            v.extend(entry(b"other", &p, b'0'));
            gz(&end(v))
        };
        let symlink = gz(&end(entry(b"mote-bridge", b"", b'2')));
        let dir = gz(&end(entry(b"mote-bridge", b"", b'5')));
        let dotdot = gz(&end(entry(b"../x", &p, b'0')));
        let wrong = gz(&end(entry(b"mote-bridge.exe", &p, b'0')));
        let nested = gz(&end(entry(b"bin/mote-bridge", &p, b'0')));
        let prefixed = {
            let mut v = entry(b"mote-bridge", &p, b'0');
            v[345..348].copy_from_slice(b"bin");
            // fix the checksum so only the prefix is wrong
            v[148..156].copy_from_slice(b"        ");
            let sum: u32 = v[..512].iter().map(|&b| b as u32).sum();
            v[148..155].copy_from_slice(format!("{sum:06o}\0").as_bytes());
            gz(&end(v))
        };
        let bad_sum = {
            let mut v = entry(b"mote-bridge", &p, b'0');
            v[150] = b'7';
            gz(&end(v))
        };
        let truncated = {
            let g = gz(&end(entry(b"mote-bridge", &vec![7u8; 5000], b'0')));
            g[..g.len() / 2].to_vec()
        };
        let short_data = gz(&header(b"mote-bridge", 4096, b'0'));
        let oversize = gz(&end(header(b"mote-bridge", EXE_MAX + 1, b'0').to_vec()));
        for (what, a) in [
            ("two entries", two),
            ("symlink", symlink),
            ("directory", dir),
            ("../x", dotdot),
            ("wrong name", wrong),
            ("nested", nested),
            ("prefix", prefixed),
            ("checksum", bad_sum),
            ("truncated gzip", truncated),
            ("short data", short_data),
            ("oversize", oversize),
            ("not gzip", b"plain".to_vec()),
        ] {
            assert!(unpack(n, &a).is_err(), "accepted {what}");
        }
    }

    #[test]
    fn unpack_stops_a_gzip_bomb_at_the_cap() {
        // 129 MiB of zeros compresses to about 128 KiB; inflating stops just past the cap
        let mut e = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::best());
        let zeros = vec![0u8; 1024 * 1024];
        for _ in 0..(EXE_MAX / zeros.len() + 2) {
            std::io::Write::write_all(&mut e, &zeros).unwrap();
        }
        let bomb = e.finish().unwrap();
        assert!(bomb.len() < 1024 * 1024);
        assert_eq!(
            unpack("mote-bridge-macos.tar.gz", &bomb).unwrap_err(),
            "program too large"
        );
    }

    #[test]
    fn programs_by_their_first_bytes() {
        let big = |m: &[u8]| {
            let mut v = m.to_vec();
            v.resize(1024 * 1024, 0);
            v
        };
        assert!(looks_like_program("windows", &big(b"MZ\x90\0")));
        assert!(looks_like_program("linux", &big(b"\x7fELF")));
        assert!(looks_like_program("android", &big(b"\x7fELF")));
        assert!(looks_like_program("macos", &big(&[0xca, 0xfe, 0xba, 0xbe])));
        assert!(looks_like_program("macos", &big(&[0xcf, 0xfa, 0xed, 0xfe])));
        assert!(!looks_like_program("windows", &big(b"\x7fELF")));
        assert!(!looks_like_program("linux", &big(b"MZ\0\0")));
        assert!(!looks_like_program("macos", &big(b"#!/b")));
        assert!(!looks_like_program("windows", b"MZ tiny"));
        assert!(!looks_like_program("plan9", &big(b"MZ\0\0")));
    }

    #[test]
    fn who_may_update() {
        assert_eq!(can(State::Installed, 1, true), Ok(()));
        assert_eq!(can(State::Portable, 1, true), Err("not installed"));
        assert_eq!(can(State::Dev, 1, true), Err("development build"));
        assert_eq!(can(State::Unsupported, 1, true), Err("unsupported system"));
        assert_eq!(can(State::Installed, 0, true), Err("no release key"));
        assert_eq!(can(State::Installed, 1, false), Err("no data directory"));
        let s = Status::default().to_json(can(State::Portable, 1, true));
        assert_eq!(s["can"], false);
        assert_eq!(s["why"], "not installed");
        assert_eq!(s["phase"], "idle");
        let mut f = Status {
            found: Some(Version(0, 6, 1)),
            ..Status::default()
        };
        f.fail(E_SIGNATURE);
        let j = f.to_json(Ok(()));
        assert_eq!(
            (j["phase"].as_str(), j["error"].as_str()),
            (Some("failed"), Some("signature"))
        );
        assert_eq!(j["found"], "0.6.1");
        assert!(Phase::Downloading.busy() && !Phase::Ready.busy() && !Phase::Failed.busy());
        assert_eq!(
            hex::sha_hex(&sha256(b"abc")),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    mod hex {
        pub fn sha_hex(b: &[u8; 32]) -> String {
            b.iter().map(|x| format!("{x:02x}")).collect()
        }
    }
}
