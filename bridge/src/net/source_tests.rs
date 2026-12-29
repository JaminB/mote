// What the source itself has to keep to: a driver goes by the layer alone, and nothing outside its directory names it.

use std::path::{Path, PathBuf};

const TEST_DRIVERS: [&str; 2] = ["example", "shelf"];

fn src() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("src")
}

fn files(at: &Path, out: &mut Vec<PathBuf>) {
    for e in std::fs::read_dir(at).unwrap().flatten() {
        let p = e.path();
        if p.is_dir() {
            files(&p, out);
        } else if p.extension().is_some_and(|x| x == "rs") {
            out.push(p);
        }
    }
}

/// Ways to a file, a program or the rest of the bridge that go past the layer. That no file of `net/` opens a socket or looks a name up
/// is held by the tests of `egress/`.
fn past(code: &str) -> Option<&'static str> {
    const WAYS: &[&str] = &[
        "std::fs",
        "tokio::fs",
        "fs::",
        "File::",
        "Command",
        "egress::Gate",
        "reqwest",
        "std::env",
        "include",
        "crate::api",
        "crate::store",
        "crate::library",
        "crate::plugins",
        "crate::App",
    ];
    WAYS.iter().find(|w| code.contains(**w)).copied()
}

#[test]
fn a_driver_goes_by_the_layer_alone() {
    let mut all = Vec::new();
    files(&src().join("net/drivers"), &mut all);
    assert!(all.len() >= 2);
    for p in &all {
        let code = std::fs::read_to_string(p).unwrap();
        assert_eq!(past(&code), None, "{}", p.display());
    }
    for bad in [
        "use std::fs;",
        "tokio::fs::File::open(p)",
        "use crate::egress::Gate;",
        "crate::store::add(a, b, c)",
    ] {
        assert!(past(bad).is_some(), "{bad}");
    }
}

/// The word in any case, also inside an identifier, and no part of a longer word.
fn names(text: &str, word: &str) -> bool {
    let mut parts = String::from(" ");
    let mut plain = String::from(" ");
    let mut before = ' ';
    for c in text.chars() {
        let small = before.is_lowercase() || before.is_ascii_digit();
        if c.is_alphanumeric() {
            if small && c.is_uppercase() {
                parts.push(' ');
            }
            parts.extend(c.to_lowercase());
            plain.extend(c.to_lowercase());
        } else {
            for s in [&mut parts, &mut plain] {
                if !s.ends_with(' ') {
                    s.push(' ');
                }
            }
        }
        before = c;
    }
    let word = format!(" {} ", word.to_lowercase());
    [parts, plain]
        .iter()
        .any(|t| format!("{t} ").contains(&word))
}

/// A driver's directory is its id; its facts have the name people know.
fn drivers() -> Vec<(String, Vec<String>)> {
    let mut out = Vec::new();
    for e in std::fs::read_dir(src().join("net/drivers"))
        .unwrap()
        .flatten()
    {
        let id = e.file_name().to_string_lossy().into_owned();
        if !e.path().is_dir() || TEST_DRIVERS.contains(&id.as_str()) {
            continue;
        }
        let mut all = Vec::new();
        files(&e.path(), &mut all);
        let mut words = vec![id.clone()];
        for p in all {
            let code = std::fs::read_to_string(p).unwrap();
            let said = code.split("name: \"").skip(1);
            words.extend(said.filter_map(|s| s.split('"').next()).map(String::from));
        }
        assert!(words.len() > 1, "{id}: its name is not found in its facts");
        out.push((id, words));
    }
    out
}

#[test]
fn no_generic_part_names_a_network() {
    let mut all = Vec::new();
    files(&src(), &mut all);
    let own = src().join("net").join("drivers");
    // the one list of them, and where each is built
    let lists = [
        src().join("net/registry.rs"),
        src().join("net/drivers/mod.rs"),
    ];
    for (id, words) in drivers() {
        for p in all.iter().filter(|p| !p.starts_with(own.join(&id))) {
            let code = std::fs::read_to_string(p).unwrap();
            let may = lists.iter().any(|l| l == p);
            let found = words
                .iter()
                .find(|w| names(&code, w) && !(may && **w == id));
            assert_eq!(found, None, "{}", p.display());
        }
    }
    for t in [
        "on Zorbnet today",
        "ZORBNET",
        "zorbnetRows",
        "open_zorbnet",
        "myZorbnet = 1",
    ] {
        assert!(names(t, "zorbnet"), "{t}");
    }
    for t in ["zorbnets", "azorbnet", "net zorb"] {
        assert!(!names(t, "zorbnet"), "{t}");
    }
    assert!(names("the Zorb Net people", "Zorb Net"));
}
