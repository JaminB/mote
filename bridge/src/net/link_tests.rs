// A network's own link over the layer: what is read, what is refused, and that only a press on it asks anybody anything.

use super::driver::Login;
use super::drivers::example::Example;
use super::drivers::shelf::Shelf;
use super::first_tests::{kit as unasked, names, read_late};
use super::handles::Asker;
use super::id::{self, Listed};
use super::layer::*;
use super::tests::{beating, folder, some, until, Kit, MB, WHO};
use crate::cache::Mode;
use crate::egress::Never;
use crate::testnet::{open_gate, Fake, Shelves, FILMS};
use serde_json::{json, Value};
use std::path::Path;
use std::sync::Arc;

const DIR_LINK: &str = "example://example-person/Music/Example%20Artist/Example%20Album/";
const FILE_LINK: &str =
    "example://example-person/Music/Example%20Artist/Example%20Album/01%20First.flac";

fn no<T>(code: u16, word: &'static str) -> Result<T, No> {
    Err(No(code, word, None))
}

fn at(path: &str) -> String {
    format!("example://{WHO}/{path}")
}

/// Every file below a folder, with what is in it.
fn all_files(dir: &Path) -> Vec<(std::path::PathBuf, Vec<u8>)> {
    let mut out = Vec::new();
    for e in std::fs::read_dir(dir).unwrap().flatten() {
        match e.path().is_dir() {
            true => out.extend(all_files(&e.path())),
            false => out.push((e.path(), std::fs::read(e.path()).unwrap())),
        }
    }
    out.sort();
    out
}

#[tokio::test]
async fn a_link_is_read_without_asking_anybody_or_noting_anything() {
    // a network that waits for its first press
    let k = unasked().await;
    some().await;
    let before = all_files(&k.dir);
    let v = k.net.link_says(FILE_LINK).unwrap();
    let want = json!({
        "network": "example", "says": "where", "folder": false, "from": WHO, "name": "01 First.flac", "link": FILE_LINK,
    });
    assert_eq!(v, want);
    let v = k.net.link_says(DIR_LINK).unwrap();
    assert_eq!(
        (&v["folder"], &v["name"], &v["link"]),
        (&json!(true), &json!("Example Album"), &json!(DIR_LINK))
    );
    // read as somebody typed it, and given back as Mote writes it
    let loose = "EXAMPLE://example-person/Music/Example Artist/Example%20Album/01 First.flac";
    assert_eq!(k.net.link_says(loose).unwrap()["link"], FILE_LINK);
    for bad in ["example://", "example://a/../b", "other://a/b"] {
        assert!(k.net.link_says(bad).is_err());
    }
    some().await;
    assert!(k.fake.asked.lock().unwrap().is_empty());
    assert_eq!(all_files(&k.dir), before);
    let v = k.net.json()["networks"][0].clone();
    assert_eq!((&v["on"], &v["why"]), (&json!(false), &json!("first-use")));
}

#[tokio::test]
async fn what_a_link_may_say_and_what_not() {
    let k = Kit::new().await;
    let deep = |n: usize| "a/".repeat(n);
    let folders = |n: usize| format!("{}/", vec!["a".repeat(255); n].join("/"));
    for (path, name) in [
        ("a/b.flac".to_string(), "b.flac"),
        // a file of the top
        ("b.flac".into(), "b.flac"),
        ("a%2Eb/...".into(), "..."),
        ("a/%C3%A9 +?#&.flac".into(), "é +?#&.flac"),
        ("a/100%25.flac".into(), "100%.flac"),
        // only names that are sent to that person, never a path here
        ("C%3A/Windows/CON".into(), "CON"),
        (format!("a/{}", "b".repeat(255)), &"b".repeat(255)),
        (format!("{}b", deep(16)), "b"),
        (format!("{}b", folders(4)), "b"),
    ] {
        let v = k.net.link_says(&at(&path));
        assert_eq!(v.unwrap()["name"], name, "{path}");
    }
    for path in [
        "".to_string(),
        "/".into(),
        "a//b".into(),
        "/a/b".into(),
        "a/b//".into(),
        "./a".into(),
        "a/..".into(),
        "a/../b".into(),
        "a/%2E%2E/b".into(),
        "a/%2e/b".into(),
        "a/%20/b".into(),
        // a separator inside a name
        "a%2Fb".into(),
        "a%5Cb".into(),
        "a\\b".into(),
        "%5C%5Cserver%5Cshare/b".into(),
        "a/b%00".into(),
        "a/b%0A".into(),
        "a/b\n".into(),
        "a/%E2%80%AEb".into(),
        "a/\u{202e}b".into(),
        "a/b%".into(),
        "a/b%2".into(),
        "a/b%zz".into(),
        "a/b%FF".into(),
        format!("a/{}", "b".repeat(256)),
        format!("{}b", deep(17)),
        // over 1,024 bytes of folder, and over 2,048 of link
        format!("{}b", folders(5)),
        format!("a/{}", "b".repeat(2048)),
        // short enough as it stands, and too long as Mote writes it
        format!("{}/", vec!["é".repeat(120); 4].join("/")),
    ] {
        assert_eq!(k.net.link_says(&at(&path)), no(400, "link"), "{path:.80}");
    }
    // who has it, by the form of names there
    let long = "x".repeat(30);
    for who in ["a", "a b", "a%2Fb", "a:b@c", &long] {
        let v = k.net.link_says(&format!("example://{who}/a"));
        assert!(v.is_ok(), "{who}");
    }
    for who in ["", "%20", "%C3%A9", "é", "a%00", "a%", &format!("{long}x")] {
        let v = k.net.link_says(&format!("example://{who}/a"));
        assert_eq!(v, no(400, "link"), "{who}");
    }
    for bad in [
        "",
        "example",
        "example-person/a",
        "example:/a/b",
        "example://a",
    ] {
        assert_eq!(k.net.link_says(bad), no(400, "link"), "{bad}");
    }
    for other in ["other://a/b", "http://a/b", "file://a/b", "shelf://a/1/b"] {
        assert_eq!(k.net.link_says(other), no(404, "no-driver"), "{other}");
    }
    some().await;
    assert!(k.fake.asked.lock().unwrap().is_empty());
}

#[tokio::test]
async fn a_press_makes_the_login_and_leads_to_the_file() {
    let k = unasked().await;
    k.net.set_search(0, false);
    assert_eq!(k.net.browse_link(FILE_LINK).await, no(409, "off"));
    // what cannot be opened is said before anybody is asked
    assert!(k.net.link_place("example://a/../b").is_err());
    let there = k.net.connect_first(0, false, Never::default).await;
    assert_eq!(there, no(403, "not-this-computer"));
    some().await;
    assert!(names(&k).is_empty());

    k.net.connect_first(0, true, Never::default).await.unwrap();
    let v = k.net.browse_link(FILE_LINK).await.unwrap();
    assert_eq!(names(&k).len(), 1);
    assert_eq!(k.fake.count("search"), 0);
    assert_eq!(
        (&v["fromName"], &v["name"]),
        (&json!(WHO), &json!("Example Album"))
    );
    let row = &v["linked"];
    assert_eq!(
        (&row["name"], &row["size"]),
        (&json!("01 First.flac"), &json!(MB))
    );
    let ask = Ask::Handles {
        who: Asker::default(),
        folder: None,
        files: vec![row["file"].as_str().unwrap().into()],
        count: 1,
        size: MB as u64,
    };
    let v = k.net.make(ask, Mode::Warm, u64::MAX).await.unwrap();
    let h = v["infoHash"].as_str().unwrap().to_string();
    let whole = || {
        k.net
            .item_json(&h)
            .unwrap()
            .to_string()
            .contains("\"complete\":true")
    };
    until("whole", whole).await;

    // a folder has no such row, and neither has a file that is not there
    let v = k.net.browse_link(DIR_LINK).await.unwrap();
    assert_eq!(
        (v["files"].as_array().unwrap().len(), &v["linked"]),
        (3, &Value::Null)
    );
    let v = k.net.browse_link(&format!("{DIR_LINK}none.flac")).await;
    assert_eq!(v.unwrap()["linked"], Value::Null);

    // the login that was made is no source
    let me = names(&k)[0].clone();
    let mine = format!("example://{}/a", me.to_uppercase());
    assert_eq!(k.net.link_says(&mine), no(409, "own"));
    assert_eq!(k.net.browse_link(&mine).await, no(409, "own"));
}

#[tokio::test]
async fn a_file_on_a_later_page_is_found_too() {
    let k = Kit::on().await;
    for n in 0..PAGE + 5 {
        k.fake
            .share(WHO, "Long", &format!("{n:04}.flac"), vec![1; 10]);
    }
    let last = format!("{:04}.flac", PAGE + 4);
    let v = k
        .net
        .browse_link(&at(&format!("Long/{last}")))
        .await
        .unwrap();
    assert_eq!(v["linked"]["name"], last.as_str());
    let next = v["next"].as_str().unwrap();
    let dir = v["folder"].as_str().unwrap();
    // the rest of the list by the handle of its folder
    let v = k.net.browse(Asker::default(), Ok(dir), Some(next)).await;
    assert_eq!(v.unwrap()["files"].as_array().unwrap().len(), 5);
}

#[tokio::test]
async fn a_closed_gate_holds_what_a_link_leads_to() {
    let k = Kit::on().await;
    let asked = || k.fake.asked.lock().unwrap().len();
    k.gate.stop(true);
    k.state("stopped").await;
    let before = asked();
    assert!(k.net.link_says(FILE_LINK).is_ok());
    assert_eq!(k.net.browse_link(FILE_LINK).await, no(409, "stopped"));
    some().await;
    assert_eq!(asked(), before);
    k.gate.stop(false);
    k.state("ready").await;
    assert!(k.net.browse_link(FILE_LINK).await.is_ok());
}

#[tokio::test]
async fn an_items_link_leads_back_to_it() {
    let k = Kit::on().await;
    let (h, _) = k.fetch(Mode::Stream).await;
    let one = k.net.link_of(&h, Some(0)).unwrap();
    assert_eq!(one["link"], FILE_LINK);
    let dir = k.net.link_of(&h, None).unwrap();
    assert_eq!(
        (&dir["link"], &dir["folder"]),
        (&json!(DIR_LINK), &json!(true))
    );
    for v in [&one, &dir] {
        // the same as who gets it reads
        assert_eq!(&k.net.link_says(v["link"].as_str().unwrap()).unwrap(), v);
        let text = v.to_string();
        let here = k.dir.file_name().unwrap().to_string_lossy();
        for never in ["example-owner", "example-word", "127.0.0.1", &here, &h] {
            assert!(!text.contains(never), "{never}");
        }
    }
    assert_eq!(k.net.link_of(&h, Some(99)), no(404, "unknown"));
    assert_eq!(k.net.link_of("none", None), no(404, "unknown"));
}

/// An item out of a library document, of this source.
async fn item_of(net: &Arc<Net>, source: &str, folder: &str, file: Listed) -> String {
    let (key, list) = ([7; 16], vec![file]);
    let h = id::id(&key, "example", source, folder, &list);
    let ask = Ask::Document {
        h: h.clone(),
        net: "example".into(),
        source: source.into(),
        folder: folder.into(),
        k: key,
        list,
        select: vec![],
    };
    net.make(ask, Mode::Stream, u64::MAX).await.unwrap();
    h
}

fn song(raw: Option<&[u8]>) -> Listed {
    Listed {
        name: "a song.flac".into(),
        size: 10,
        raw: raw.map(<[u8]>::to_vec),
    }
}

#[tokio::test]
async fn no_link_names_an_account_here() {
    let k = Kit::on().await;
    for who in ["example-owner", "Example-Owner"] {
        let link = format!("example://{who}/Music/a.flac");
        assert_eq!(k.net.link_says(&link), no(409, "own"));
        assert_eq!(k.net.browse_link(&link).await, no(409, "own"));
        // from their other computer, where it was somebody else's
        let h = item_of(&k.net, who, "Music", song(None)).await;
        assert_eq!(k.net.link_of(&h, None), no(409, "own"));
        assert_eq!(k.net.link_of(&h, Some(0)), no(409, "own"));
    }
    assert!(k.net.link_says("example://example-owners/a").is_ok());
    // signed out it is still the owner's
    k.net.turn(0, false);
    let link = "example://example-owner/a";
    assert_eq!(k.net.link_says(link), no(409, "own"));
}

#[tokio::test]
async fn what_a_link_could_not_say_has_none() {
    let k = Kit::on().await;
    // a name that was no UTF-8, while its folder has a link
    let h = item_of(&k.net, WHO, "Music", song(Some(b"a s\xffng.flac"))).await;
    assert_eq!(k.net.link_of(&h, Some(0)), no(409, "no-link"));
    assert_eq!(k.net.link_of(&h, None).unwrap()["link"], at("Music/"));
    // the top is no folder that a link names, while a file of it has one
    let h = item_of(&k.net, WHO, "", song(None)).await;
    assert_eq!(k.net.link_of(&h, None), no(409, "no-link"));
    let v = k.net.link_of(&h, Some(0)).unwrap();
    assert_eq!(v["link"], at("a%20song.flac"));
    // read back it would be another folder
    let h = item_of(&k.net, WHO, "Music/Example", song(None)).await;
    assert_eq!(k.net.link_of(&h, None), no(409, "no-link"));
    // longer than a link may be
    let long = vec!["日".repeat(80); 4].join("\\");
    let h = item_of(&k.net, WHO, &long, song(None)).await;
    assert_eq!(k.net.link_of(&h, None), no(409, "no-link"));
}

/// Nobody can tell whether a link names the owner while the record with the logins cannot be read.
#[tokio::test]
async fn while_the_record_cannot_be_read_no_link_is_taken() {
    let a =
        json!({ "kind": "own", "share": false, "user": "example-name", "pass": "a-Test-word-77" });
    let record = json!({ "v": 1, "on": false, "account": a, "next": [], "made": [] });
    let k = read_late(record).await;
    let mine = "example://example-name/a";
    assert_eq!(k.net.link_says(mine), no(500, "not-saved"));
    // the owner pressed: it is read now
    assert_eq!(k.net.link_place(mine).map(|p| p.0), no(409, "own"));
    assert_eq!(k.net.link_says(mine), no(409, "own"));
    assert!(k.net.link_says(FILE_LINK).is_ok());
    assert!(names(&k).is_empty());
}

/// Beside the network whose links say where something is, the one whose links say what it is.
#[tokio::test]
async fn a_link_that_says_what_it_is() {
    let (servers, fake) = (Shelves::start().await, Fake::start().await);
    servers.fill(1000);
    let dir = folder();
    let places = Places {
        cache: dir.join("cache"),
        keep: dir.join("keep"),
        data: Some(dir.join("data")),
    };
    let one = Slot {
        driver: Example::new(fake.addr),
        login: Some(Login::new("example-owner", "example-word")),
    };
    let two = Slot {
        driver: Shelf::new(servers.addr),
        login: None,
    };
    let net = Net::new(vec![one, two], open_gate(), places);
    let beat = beating(&net, &Arc::default());
    let v = net.drivers();
    let links = [0, 1].map(|n| v["drivers"][n]["link"].clone());
    let of = |scheme, says| json!({ "scheme": scheme, "says": says });
    assert_eq!(links, [of("example", "where"), of("shelf", "what")]);
    assert_eq!(net.link_says(FILE_LINK).unwrap()["network"], "example");

    let sum = "a1".repeat(32);
    let link = format!("shelf://{sum}/1000/Example%20Film.mkv");
    let v = net.link_says(&link).unwrap();
    let want = json!({
        "network": "shelf", "says": "what", "folder": false, "from": null, "name": "Example Film.mkv", "link": link,
    });
    assert_eq!(v, want);
    for bad in [
        format!("shelf://{sum}/1000"),
        format!("shelf://{sum}/1000/a.mkv/"),
        format!("shelf://{}/1000/a.mkv", "a1".repeat(31)),
        format!("shelf://{}/1000/a.mkv", "zz".repeat(32)),
        format!("shelf://{sum}/0/a.mkv"),
        format!("shelf://{sum}/+1/a.mkv"),
        format!("shelf://{sum}/99999999999999999999/a.mkv"),
        format!("shelf://{sum}/99999999999/a.srt"),
        format!("shelf://{sum}/1000/.."),
        format!("shelf://{sum}/1000/a%2Fb.mkv"),
        format!("shelf://{sum}/1000/a%.mkv"),
    ] {
        assert_eq!(net.link_says(&bad), no(400, "link"), "{bad}");
    }
    assert_eq!(net.browse_link(&link).await, no(400, "no-list"));
    some().await;
    assert!(servers.asked.lock().unwrap().is_empty());
    assert!(fake.asked.lock().unwrap().is_empty());

    net.turn(1, true);
    until("ready", || net.json()["networks"][1]["state"] == "ready").await;
    let top = net.browse(Asker::default(), Err(1), None).await.unwrap();
    let films = top["folders"][0]["folder"].as_str().unwrap();
    let v = net.browse(Asker::default(), Ok(films), None).await.unwrap();
    let f = &v["files"][0];
    let ask = Ask::Handles {
        who: Asker::default(),
        folder: None,
        files: vec![f["file"].as_str().unwrap().into()],
        count: 1,
        size: f["size"].as_u64().unwrap(),
    };
    let v = net.make(ask, Mode::Stream, u64::MAX).await.unwrap();
    let h = v["infoHash"].as_str().unwrap();
    // it names no server
    let v = net.link_of(h, Some(0)).unwrap();
    assert_eq!((&v["name"], &v["from"]), (&f["name"], &Value::Null));
    assert!(!v.to_string().contains(FILMS.0));
    assert_eq!(net.link_says(v["link"].as_str().unwrap()).unwrap(), v);
    // many files are no one thing
    assert_eq!(net.link_of(h, None), no(409, "no-link"));
    beat.abort();
    net.stop();
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn the_link_of_a_file_is_that_of_its_copy() {
    let k = Kit::on().await;
    let (h, _) = k.fetch(Mode::Stream).await;
    let other = k.find("03 first").await["items"][0].clone();
    let other = other["file"].as_str().unwrap();
    k.net.use_copy(&h, 0, other, u64::MAX).unwrap();
    let v = k.net.link_of(&h, Some(0)).unwrap();
    assert_eq!(v["link"], "example://example-other/Songs/03%20First.mp3");
    assert_eq!(k.net.link_of(&h, None).unwrap()["link"], DIR_LINK);
}
