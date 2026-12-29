//! The remembered pairing: `<data>/pairing.json` = `{"v":1,"port":N,"token":"<32 hex>"}`.
//!
//! The token is per install, not per run: a bridge started at login comes back on the same port with
//! the same token, so the page stays paired. The page can ask for a new one (`POST /pairing/rotate`),
//! which cuts off every page holding the old link. The file lives in the per-user data directory and
//! is written readable by its owner only (0600 on Unix).

use serde_json::{json, Value};
use std::path::{Path, PathBuf};

pub const FILE: &str = "pairing.json";
const VERSION: u64 = 1;

/// A fresh 128-bit token from the OS RNG, as 32 lowercase hex digits.
pub fn new_token() -> String {
    (0..2)
        .map(|_| format!("{:016x}", rand::random::<u64>()))
        .collect()
}

pub fn token_ok(t: &str) -> bool {
    t.len() == 32
        && t.bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// The saved port and token, or `None` for anything this module did not write.
pub fn parse(bytes: &[u8]) -> Option<(u16, String)> {
    let v: Value = serde_json::from_slice(bytes).ok()?;
    let m = v.as_object()?;
    if m.len() != 3 || m.get("v")?.as_u64()? != VERSION {
        return None;
    }
    let port = u16::try_from(m.get("port")?.as_u64()?)
        .ok()
        .filter(|p| *p >= 1024)?;
    let token = m.get("token")?.as_str()?;
    token_ok(token).then(|| (port, token.to_string()))
}

pub fn file_bytes(port: u16, token: &str) -> Vec<u8> {
    serde_json::to_vec(&json!({ "v": VERSION, "port": port, "token": token })).unwrap_or_default()
}

pub fn load(dir: &Path) -> Option<(u16, String)> {
    parse(&std::fs::read(dir.join(FILE)).ok()?)
}

pub fn save(dir: &Path, port: u16, token: &str) -> std::io::Result<()> {
    save_private(dir, FILE, &file_bytes(port, token))
}

/// Write a file that holds secrets: through a temp file, owner-only from the start.
pub fn save_private(dir: &Path, file: &str, bytes: &[u8]) -> std::io::Result<()> {
    std::fs::rename(private_tmp(dir, file, bytes)?, dir.join(file))?;
    settle(dir);
    Ok(())
}

/// What was renamed or removed in there is on the disk too, or a power cut could bring the old file back. A disk that cannot do it
/// says so, and there is nothing else to try.
#[cfg(unix)]
pub fn settle(dir: &Path) {
    let _ = std::fs::File::open(dir).and_then(|d| d.sync_all());
}

#[cfg(not(unix))]
pub fn settle(_: &Path) {}

/// Its temp file, on the disk and still to be renamed.
pub fn private_tmp(dir: &Path, file: &str, bytes: &[u8]) -> std::io::Result<PathBuf> {
    use std::io::Write;
    let tmp = dir.join(format!("{file}.tmp"));
    let _ = std::fs::remove_file(&tmp);
    let mut o = std::fs::OpenOptions::new();
    o.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        o.mode(0o600);
    }
    let mut f = o.open(&tmp)?;
    f.write_all(bytes)?;
    f.sync_all()?;
    Ok(tmp)
}

/// Make and save the token the restarted bridge uses. The lock is held over the file and the memory
/// slot, so what is saved is what is served; while one rotation waits for the restart, another
/// request joins it instead of making a second token. The token that is waiting.
pub fn rotate(
    next: &std::sync::Mutex<Option<String>>,
    save: impl FnOnce(&str) -> std::io::Result<()>,
) -> std::io::Result<String> {
    let mut n = next.lock().unwrap();
    if let Some(t) = &*n {
        return Ok(t.clone());
    }
    let t = new_token();
    save(&t)?;
    *n = Some(t.clone());
    Ok(t)
}

/// By this a page that asked for a new pairing knows the new token when somebody shows it one, and learns
/// nothing of it before: the SHA-256 of its 32 characters, as they stand in the link, in lowercase hex.
pub fn proof(token: &str) -> String {
    crate::plugins::sha256_hex(token.as_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;

    const T: &str = "0123456789abcdef0123456789abcdef";

    #[test]
    fn round_trips_and_refuses_anything_else() {
        assert_eq!(parse(&file_bytes(50123, T)), Some((50123, T.to_string())));
        for bad in [
            String::new(),
            "[]".into(),
            format!(r#"{{"v":2,"port":50123,"token":"{T}"}}"#),
            format!(r#"{{"port":50123,"token":"{T}"}}"#),
            format!(r#"{{"v":1,"port":80,"token":"{T}"}}"#),
            format!(r#"{{"v":1,"port":70000,"token":"{T}"}}"#),
            format!(r#"{{"v":1,"port":"50123","token":"{T}"}}"#),
            format!(r#"{{"v":1,"port":50123,"token":"{}"}}"#, T.to_uppercase()),
            format!(r#"{{"v":1,"port":50123,"token":"{}"}}"#, &T[1..]),
            format!(r#"{{"v":1,"port":50123,"token":"{T}","site":"x"}}"#),
        ] {
            assert_eq!(parse(bad.as_bytes()), None, "accepted {bad}");
        }
        let t = new_token();
        assert!(token_ok(&t) && t != new_token());
    }

    #[test]
    fn the_proof_is_of_the_text_of_the_token() {
        let want = "3eb1bd439947eb762998e566ccc2e099c791118b2f40579cc4f7da2b5061b7f9";
        assert_eq!(proof(T), want);
        assert_ne!(proof(&T.to_uppercase()), want);
    }

    #[test]
    fn rotations_agree_on_one_token() {
        use std::sync::Mutex;
        let next = Mutex::new(None);
        // a failed save changes nothing
        assert!(rotate(&next, |_| Err(std::io::Error::other("disk full"))).is_err());
        assert_eq!(*next.lock().unwrap(), None);
        // many at once: exactly one token is saved, and it is the one the restart uses
        let saved = Mutex::new(Vec::new());
        std::thread::scope(|s| {
            for _ in 0..8 {
                s.spawn(|| {
                    rotate(&next, |t| {
                        saved.lock().unwrap().push(t.to_string());
                        Ok(())
                    })
                    .unwrap();
                });
            }
        });
        let saved = saved.into_inner().unwrap();
        assert_eq!(saved.len(), 1);
        // who joins later is told the same one, and nothing is saved again
        let joined = rotate(&next, |_| panic!("saved again")).unwrap();
        assert_eq!(Some(&joined), saved.first());
        assert_eq!(next.into_inner().unwrap().as_ref(), saved.first());
    }

    #[test]
    fn save_and_load_in_a_temp_dir() {
        let dir = std::env::temp_dir().join(format!("mote-pairing-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        assert_eq!(load(&dir), None);
        save(&dir, 50123, T).unwrap();
        assert_eq!(load(&dir), Some((50123, T.to_string())));
        save(&dir, 50124, T).unwrap();
        assert_eq!(load(&dir).unwrap().0, 50124);
        assert!(!dir.join(format!("{FILE}.tmp")).exists());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(dir.join(FILE))
                .unwrap()
                .permissions()
                .mode();
            assert_eq!(mode & 0o777, 0o600);
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
