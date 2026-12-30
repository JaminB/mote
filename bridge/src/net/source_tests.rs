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
        // above the drivers' directory: what is there is named from the crate on
        "super::super::super",
        "crate::api",
        "crate::store",
        "crate::library",
        "crate::plugins",
        "crate::App",
    ];
    const MODULES: &[&str] = &[
        "std::fs",
        "std::env",
        "std::process",
        "tokio::fs",
        "tokio::process",
        "crate::egress::Gate",
        "crate::api",
        "crate::store",
        "crate::library",
        "crate::plugins",
        "crate::App",
    ];
    if let Some(w) = WAYS.iter().find(|w| code.contains(**w)) {
        return Some(w);
    }
    let all = imports(code);
    let above = "super::super::super";
    if all.iter().any(|i| i.contains(above)) {
        return Some(above);
    }
    // one that is above such a module, whole or by another name, reaches it too
    let reaches = |i: &str, m: &str| {
        let above = i.strip_suffix("::*").unwrap_or(i);
        let whole = i != above || !i.contains("::");
        m == i
            || i.starts_with(&format!("{m}::"))
            || (whole && m.starts_with(&format!("{above}::")))
    };
    MODULES
        .iter()
        .find(|m| all.iter().any(|i| reaches(i, m)))
        .copied()
}

/// Every path a `use` names, written out: groups taken apart, without the name it gets here.
fn imports(code: &str) -> Vec<String> {
    fn apart(before: &str, tree: &str, out: &mut Vec<String>) {
        let Some(open) = tree.find('{') else {
            let path = tree.split(" as ").next().unwrap_or("");
            let path: String = path.chars().filter(|c| !c.is_whitespace()).collect();
            if !path.is_empty() {
                let path = format!("{before}{path}");
                out.push(
                    path.trim_end_matches("::self")
                        .trim_start_matches("::")
                        .into(),
                );
            }
            return;
        };
        let above: String = tree[..open]
            .chars()
            .filter(|c| !c.is_whitespace())
            .collect();
        let above = format!("{before}{above}");
        let (mut depth, mut from) = (0, open + 1);
        for (at, c) in tree.char_indices().skip_while(|x| x.0 <= open) {
            match c {
                '{' => depth += 1,
                ',' if depth == 0 => {
                    apart(&above, &tree[from..at], out);
                    from = at + 1;
                }
                '}' if depth == 0 => return apart(&above, &tree[from..at], out),
                '}' => depth -= 1,
                _ => {}
            }
        }
    }
    let mut out = Vec::new();
    for (at, word) in code.match_indices("use ") {
        let before = code[..at].chars().next_back();
        if before.is_none_or(|c| !c.is_alphanumeric() && c != '_') {
            let tree = code[at + word.len()..].split(';').next();
            apart("", tree.unwrap_or(""), &mut out);
        }
    }
    out
}

/// A driver's tests may read files and start a program: such a one is named `…tests.rs`, and `mod.rs` beside it builds it for tests alone.
fn only_a_test(p: &Path) -> bool {
    let name = p.file_name().unwrap().to_str().unwrap();
    let Some(name) = name.strip_suffix(".rs").filter(|n| n.ends_with("tests")) else {
        return false;
    };
    let code = std::fs::read_to_string(p.with_file_name("mod.rs")).unwrap();
    let lines: Vec<&str> = code.lines().map(str::trim).collect();
    let of = |i: usize| lines[i].ends_with(&format!("mod {name};"));
    let mut all = (0..lines.len()).filter(|i| of(*i)).peekable();
    all.peek().is_some() && all.all(|i| i > 0 && lines[i - 1] == "#[cfg(test)]")
}

#[test]
fn what_is_only_a_test_of_a_driver() {
    let d = std::env::temp_dir().join(format!("mote-only-a-test-{}", std::process::id()));
    std::fs::create_dir_all(&d).unwrap();
    let is = |file: &str, code: &str| {
        std::fs::write(d.join("mod.rs"), code).unwrap();
        only_a_test(&d.join(file))
    };
    assert!(is("tests.rs", "mod a;\n#[cfg(test)]\nmod tests;\n"));
    assert!(is("a_tests.rs", "#[cfg(test)]\npub mod a_tests;"));
    for (file, code) in [
        ("tests.rs", "mod tests;"),
        ("tests.rs", "#[cfg(test)]\nmod a;\nmod tests;"),
        ("tests.rs", "#[cfg(any(test, windows))]\nmod tests;"),
        (
            "tests.rs",
            "#[cfg(test)]\nmod tests;\n#[cfg(not(test))]\nmod tests;",
        ),
        ("tests.rs", ""),
        ("wire.rs", "#[cfg(test)]\nmod wire;"),
    ] {
        assert!(!is(file, code), "{code}");
    }
    let _ = std::fs::remove_dir_all(&d);
}

#[test]
fn a_driver_goes_by_the_layer_alone() {
    let mut all = Vec::new();
    files(&src().join("net/drivers"), &mut all);
    assert!(all.len() >= 2);
    for p in all.iter().filter(|p| !only_a_test(p)) {
        let code = std::fs::read_to_string(p).unwrap();
        assert_eq!(past(&code), None, "{}", p.display());
    }
    for bad in [
        "use std::fs;",
        "tokio::fs::File::open(p)",
        "use crate::egress::Gate;",
        "crate::store::add(a, b, c)",
        "use std::{fs as disk, io};",
        "use std::{\n    collections::HashMap,\n    process::{self as run, Stdio},\n};",
        "fn f() { use tokio::{io, fs}; }",
        "use crate::{net::driver::*, store as s};",
        "use crate::egress::{Dest, Gate as G};",
        "use crate::{egress::*, log};",
        "use std as all;",
        "use super::super::super::store;",
        "use super::{super::{super::{store as s}}};",
        "use crate::*;",
    ] {
        assert!(past(bad).is_some(), "{bad}");
    }
    for good in [
        "use std::{io, sync::Arc};",
        "use crate::egress::{Dest, GateErr};",
        "use crate::net::driver::*;",
        "use tokio::io::{self, AsyncReadExt as Read};",
    ] {
        assert_eq!(past(good), None, "{good}");
    }
}

/// The word in any case, also inside an identifier, and no part of a longer word.
fn names(text: &str, word: &str) -> bool {
    let mut parts = String::from(" ");
    let mut plain = String::from(" ");
    let mut before = ' ';
    let mut all = text.chars().peekable();
    while let Some(c) = all.next() {
        let small = before.is_lowercase() || before.is_ascii_digit();
        // the last capital of several in a row begins the next word
        let next = before.is_uppercase() && all.peek().is_some_and(|n| n.is_lowercase());
        if c.is_alphanumeric() {
            if (small || next) && c.is_uppercase() {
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
                .find(|w| names(&code, w) && !(may && w.eq_ignore_ascii_case(&id)));
            assert_eq!(found, None, "{}", p.display());
        }
    }
    for t in [
        "on Zorbnet today",
        "ZORBNET",
        "zorbnetRows",
        "ZORBNETRows",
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
