// What stands of one network over a restart, `<data>/net-<id>.json`, readable by the owner alone: whether it is on, the account with its
// password, and when names were made up. What it says is `Who::file` in `account.rs`.

use super::account::Who;
use super::facts::Facts;
use std::path::Path;

fn file(id: &str) -> String {
    format!("net-{id}.json")
}

/// One that cannot be read is set aside, and the network is off: never on without the account that was there.
pub fn load(data: &Path, f: &Facts) -> (bool, Who, Option<String>) {
    let p = data.join(file(f.id));
    // one that a crash left: it may hold a password, and nothing reads it
    let _ = std::fs::remove_file(data.join(file(f.id) + ".tmp"));
    let none = |note| (false, Who::default(), note);
    let bytes = match std::fs::read(&p) {
        Ok(b) => b,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return none(None),
        Err(e) => return none(Some(format!("networks: settings: {}", e.kind()))),
    };
    let v = serde_json::from_slice(&bytes).ok();
    if let Some((on, who)) = v.and_then(|v| Who::parse(&v, f)) {
        return (on, who, None);
    }
    let aside = p.with_extension(format!("json.unusable-{}", crate::api::now()));
    let _ = std::fs::rename(&p, &aside);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&aside, std::fs::Permissions::from_mode(0o600));
    }
    none(Some(
        "networks: settings that cannot be read are set aside; it is off".into(),
    ))
}

/// `what`: `Who::file`.
pub fn save(data: &Path, id: &str, what: &serde_json::Value) -> std::io::Result<()> {
    crate::pairing::save_private(data, &file(id), what.to_string().as_bytes())
}

/// Takes away what may still hold a login beside the file itself. `Err`: something of it is still there.
pub fn clean(data: &Path, id: &str) -> std::io::Result<()> {
    let ours = file(id) + ".";
    for e in std::fs::read_dir(data)? {
        let e = e?;
        if e.file_name().to_string_lossy().starts_with(&ours) {
            std::fs::remove_file(e.path())?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::net::driver::Driver;
    use crate::net::tests::folder;
    use serde_json::json;

    fn facts() -> &'static Facts {
        crate::net::drivers::example::Example::new(([127, 0, 0, 1], 9).into()).facts()
    }
    fn names(d: &Path) -> Vec<String> {
        let all = std::fs::read_dir(d).unwrap().flatten();
        let mut all: Vec<_> = all.map(|e| e.file_name().into_string().unwrap()).collect();
        all.sort();
        all
    }

    #[test]
    fn on_only_when_the_file_says_so_and_a_bad_one_is_set_aside() {
        let d = folder().join("data");
        let (on, who, note) = load(&d, facts());
        assert!(!on && who.current().is_none() && note.is_none());
        let a =
            json!({ "kind": "own", "share": false, "user": "example-name", "pass": "a-test-word" });
        let good = json!({ "v": 1, "on": true, "account": a, "next": null, "made": [] });
        save(&d, "example", &good).unwrap();
        // what a crash left before the rename
        std::fs::write(d.join("net-example.json.tmp"), "half").unwrap();
        let (on, who, note) = load(&d, facts());
        assert!(on && note.is_none() && who.file(true) == good);
        assert_eq!(names(&d), ["net-example.json"]);
        for bad in ["", "{}", r#"{"v":1,"on":true}"#, &good.to_string()[1..]] {
            std::fs::write(d.join("net-example.json"), bad).unwrap();
            let (on, who, note) = load(&d, facts());
            assert!(!on && who.current().is_none(), "{bad}");
            assert!(!note.unwrap().contains("a-test-word"));
            assert!(!d.join("net-example.json").exists());
        }
        assert!(names(&d)[0].starts_with("net-example.json.unusable-"));
        std::fs::write(d.join("net-examples.json"), "another's").unwrap();
        save(&d, "example", &good).unwrap();
        clean(&d, "example").unwrap();
        assert_eq!(names(&d), ["net-example.json", "net-examples.json"]);
    }

    #[cfg(unix)]
    #[test]
    fn the_owner_alone_reads_it_and_what_is_set_aside() {
        use std::os::unix::fs::PermissionsExt;
        let d = folder().join("data");
        let mode = |n: &str| std::fs::metadata(d.join(n)).unwrap().permissions().mode() & 0o777;
        save(&d, "example", &json!({})).unwrap();
        assert_eq!(mode("net-example.json"), 0o600);
        std::fs::set_permissions(d.join("net-example.json"), PermissionsExt::from_mode(0o644))
            .unwrap();
        load(&d, facts());
        assert_eq!(mode(&names(&d)[0]), 0o600);
    }
}
