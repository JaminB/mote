// What stands of one network over a restart, `<data>/net-<id>.json`. Until there are accounts only whether it is on.

use serde_json::{json, Value};
use std::path::{Path, PathBuf};

fn at(data: &Path, id: &str) -> PathBuf {
    data.join(format!("net-{id}.json"))
}

/// Exactly the keys `save` writes.
fn parse(bytes: &[u8]) -> Option<bool> {
    let v: Value = serde_json::from_slice(bytes).ok()?;
    let o = v
        .as_object()
        .filter(|o| o.len() == 2 && o.get("v") == Some(&json!(1)))?;
    o.get("on")?.as_bool()
}

/// Is it on? One that cannot be read is set aside, and the network is off.
pub fn load(data: &Path, id: &str) -> (bool, Option<String>) {
    let p = at(data, id);
    let bytes = match std::fs::read(&p) {
        Ok(b) => b,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return (false, None),
        Err(e) => return (false, Some(format!("networks: settings: {}", e.kind()))),
    };
    match parse(&bytes) {
        Some(on) => (on, None),
        None => {
            let aside = format!("json.unusable-{}", crate::api::now());
            let _ = std::fs::rename(&p, p.with_extension(aside));
            (
                false,
                Some("networks: settings that cannot be read are set aside; it is off".into()),
            )
        }
    }
}

pub fn save(data: &Path, id: &str, on: bool) -> std::io::Result<()> {
    let (p, tmp) = (at(data, id), at(data, id).with_extension("tmp"));
    std::fs::write(&tmp, json!({ "v": 1, "on": on }).to_string())?;
    std::fs::rename(tmp, p)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn on_only_when_the_file_says_so() {
        let d = std::env::temp_dir().join(format!("mote-netset-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        assert_eq!(load(&d, "example"), (false, None));
        save(&d, "example", true).unwrap();
        assert_eq!(load(&d, "example"), (true, None));
        assert_eq!(load(&d, "shelf"), (false, None));
        for bad in [
            "",
            "{}",
            r#"{"v":2,"on":true}"#,
            r#"{"v":1,"on":1}"#,
            r#"{"v":1,"on":true,"x":1}"#,
        ] {
            std::fs::write(at(&d, "example"), bad).unwrap();
            let (on, note) = load(&d, "example");
            assert!(!on && note.is_some(), "{bad}");
            assert!(!at(&d, "example").exists());
            let mut names = std::fs::read_dir(&d).unwrap().flatten();
            let aside = names.any(|e| {
                let n = e.file_name().to_string_lossy().into_owned();
                n.starts_with("net-example.json.unusable-")
            });
            assert!(aside);
        }
        let _ = std::fs::remove_dir_all(&d);
    }
}
