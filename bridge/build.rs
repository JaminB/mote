//! What Windows shows of the released program: its name, version and icon, and the manifest that says it needs no more
//! rights than the person has. Written as a `.res` file, which Microsoft's linker takes as it is, so this needs no crate
//! and no resource compiler. Nothing for the other systems.
use std::{env, fs, path::Path};

const ICON: &str = "mote.ico";

/// What is in the program and how it is meant to run. `asInvoker`: never the question for an administrator.
const MANIFEST: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0">
  <trustInfo xmlns="urn:schemas-microsoft-com:asm.v3"><security><requestedPrivileges>
    <requestedExecutionLevel level="asInvoker" uiAccess="false"/>
  </requestedPrivileges></security></trustInfo>
  <compatibility xmlns="urn:schemas-microsoft-com:compatibility.v1"><application>
    <supportedOS Id="{8e0f7a12-bfb3-4fe8-b9a5-48fd50a15a9a}"/>
  </application></compatibility>
</assembly>
"#;

const RT_ICON: u16 = 3;
const RT_GROUP_ICON: u16 = 14;
const RT_VERSION: u16 = 16;
const RT_MANIFEST: u16 = 24;
const ENGLISH: u16 = 0x409;
const UNICODE: u16 = 1200;

fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    println!("cargo:rerun-if-changed={ICON}");
    println!("cargo:rerun-if-changed=../LICENSE");
    let target = |k: &str| env::var(k).unwrap_or_default();
    if target("CARGO_CFG_TARGET_OS") != "windows" || target("CARGO_CFG_TARGET_ENV") != "msvc" {
        return;
    }
    let license = fs::read_to_string("../LICENSE").expect("LICENSE");
    let copyright = license.lines().find(|l| l.starts_with("Copyright"));
    let version = env::var("CARGO_PKG_VERSION").unwrap();

    let mut res = vec![];
    entry(&mut res, 0, 0, 0, &[]); // the empty one a .res file begins with
    icon(&mut res, &fs::read(ICON).expect(ICON));
    let about = about(&version, copyright.expect("its Copyright line"));
    entry(&mut res, RT_VERSION, 1, ENGLISH, &about);
    entry(&mut res, RT_MANIFEST, 1, ENGLISH, MANIFEST.as_bytes());
    let out = Path::new(&env::var("OUT_DIR").unwrap()).join("mote.res");
    fs::write(&out, res).unwrap();
    println!("cargo:rustc-link-arg-bins={}", out.display());
}

/// One resource, all of its numbers little-endian, its data filled up to a multiple of four.
fn entry(res: &mut Vec<u8>, kind: u16, id: u16, language: u16, data: &[u8]) {
    res.extend((data.len() as u32).to_le_bytes());
    res.extend(32u32.to_le_bytes()); // this header
    for n in [0xffff, kind, 0xffff, id, 0, 0, 0, language, 0, 0, 0, 0] {
        res.extend(n.to_le_bytes());
    }
    res.extend(data);
    fill(res);
}

fn fill(b: &mut Vec<u8>) {
    b.resize(b.len().next_multiple_of(4), 0);
}

/// Each picture of an `.ico` file as a resource, and the list of them: the file's own, with the number of the resource
/// (two bytes) where the file has the place of the picture (four).
fn icon(res: &mut Vec<u8>, ico: &[u8]) {
    let count = u16::from_le_bytes([ico[4], ico[5]]);
    let mut list = ico[..6].to_vec();
    for (i, e) in ico[6..].chunks(16).take(count.into()).enumerate() {
        let n = |at: usize| u32::from_le_bytes(e[at..at + 4].try_into().unwrap()) as usize;
        let (len, at, id) = (n(8), n(12), i as u16 + 1);
        entry(res, RT_ICON, id, ENGLISH, &ico[at..at + len]);
        list.extend(&e[..12]);
        list.extend(id.to_le_bytes());
    }
    entry(res, RT_GROUP_ICON, 1, ENGLISH, &list);
}

/// `VS_VERSIONINFO`: what the file's properties show, and the name Windows uses for the program, such as in the
/// firewall's question.
fn about(version: &str, copyright: &str) -> Vec<u8> {
    let mut n = version.split('.').map(|p| p.parse::<u32>().expect("x.y.z"));
    let mut next = || n.next().unwrap_or(0);
    let (high, low) = (next() << 16 | next(), next() << 16);
    // signature, its version, file version, product version, flags (mask, none), Windows, a program
    let fixed = [
        0xfeef_04bd,
        0x1_0000,
        high,
        low,
        high,
        low,
        0x3f,
        0,
        0x4_0004,
        1,
        0,
        0,
        0,
    ];
    let fixed: Vec<u8> = fixed.iter().flat_map(|n: &u32| n.to_le_bytes()).collect();
    let words = [
        ("CompanyName", "Mote"),
        ("FileDescription", "Mote bridge"),
        ("FileVersion", version),
        ("InternalName", "mote-bridge"),
        ("LegalCopyright", copyright),
        ("OriginalFilename", "mote-bridge.exe"),
        ("ProductName", "Mote"),
        ("ProductVersion", version),
        ("Comments", "https://github.com/JaminB/mote"),
    ];
    let words = words.map(|(k, v)| node(k, Value::Text(v), &[]));
    let table = node(&format!("{ENGLISH:04x}{UNICODE:04x}"), Value::None, &words);
    let language = [ENGLISH.to_le_bytes(), UNICODE.to_le_bytes()].concat();
    let language = node("Translation", Value::Bytes(&language), &[]);
    let parts = [
        node("StringFileInfo", Value::None, &[table]),
        node("VarFileInfo", Value::None, &[language]),
    ];
    node("VS_VERSION_INFO", Value::Bytes(&fixed), &parts)
}

enum Value<'a> {
    None,
    Text(&'a str),
    Bytes(&'a [u8]),
}

/// A part of `VS_VERSIONINFO`: its length, its value's length (of a text in letters), whether it is text, its name, its
/// value, its parts, each at a multiple of four.
fn node(key: &str, value: Value, parts: &[Vec<u8>]) -> Vec<u8> {
    let wide = |s: &str| -> Vec<u8> {
        let s = s.encode_utf16().chain([0]);
        s.flat_map(u16::to_le_bytes).collect()
    };
    let (value, len, text) = match value {
        Value::None => (vec![], 0, 1u16),
        Value::Text(t) => (wide(t), t.encode_utf16().count() + 1, 1),
        Value::Bytes(b) => (b.to_vec(), b.len(), 0),
    };
    let mut b = vec![0, 0];
    b.extend((len as u16).to_le_bytes());
    b.extend(text.to_le_bytes());
    b.extend(wide(key));
    fill(&mut b);
    b.extend(value);
    for p in parts {
        fill(&mut b);
        b.extend(p);
    }
    let all = (b.len() as u16).to_le_bytes();
    b[..2].copy_from_slice(&all);
    b
}
