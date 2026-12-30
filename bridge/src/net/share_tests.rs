// What of the music here others may see: rule by rule, the names, what is left out, and the files over a restart.

use super::share::*;
use super::tests::folder;
use crate::testnet::flac;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

const A: &str = "00112233445566778899aabbccddeeff00112233";
const B: &str = "10112233445566778899aabbccddeeff00112233";

fn song(name: &str) -> Its {
    Its {
        name: name.into(),
        called: name.into(),
        now: None,
        length: 100,
        at: None,
        asked: false,
        untold: false,
    }
}

/// Songs that are whole in `dir`.
fn torrent(dir: &Path, h: &str, names: &[&str]) -> Holding {
    let one = |n: &&str| {
        let at = dir.join("cache").join(format!("{}-{n}", &h[..4]));
        std::fs::write(&at, flac(100, 1)).unwrap();
        Its {
            at: Some(at),
            ..song(n)
        }
    };
    Holding {
        h: h.into(),
        from: From::Torrent,
        private: false,
        tracker: false,
        files: names.iter().map(one).collect(),
    }
}

fn fetched(dir: &Path, h: &str, folder: &str) -> Holding {
    Holding {
        from: From::Net("example".into(), "example-person".into(), folder.into()),
        ..torrent(dir, h, &["one.flac", "two.flac"])
    }
}

fn load(dir: &Path) -> Sharing {
    Sharing::load(Some(&dir.join("data")))
}

/// A torrent of two files, by its id alone.
fn nothing(h: &str) -> Holding {
    Holding {
        h: h.into(),
        from: From::Torrent,
        private: false,
        tracker: false,
        files: vec![song("one.flac"), song("two.flac")],
    }
}

fn name(s: &Sharing, v: Value) -> Result<(usize, bool), &'static str> {
    let may = |h: &str| Some((nothing(h), Own::of([])));
    s.name(parse_names(v.as_object().unwrap())?, may, |_| true)
}

fn album(artist: &str, files: Value) -> Value {
    json!({ "kind": "music", "artist": artist, "album": "Example Album", "year": 2001, "files": files })
}

fn both(s: &Sharing) {
    let v = json!({ A: album("Example Artist", json!({ "0": "01 One", "1": "02 Two" })), B: album("Other Artist", json!({ "0": "01 One", "1": "02 Two" })) });
    assert_eq!(name(s, v), Ok((2, true)));
}

/// The state of every file, in order.
fn states(s: &Sharing, all: &[Holding]) -> Vec<String> {
    let v = s.list(|| all.to_vec()).page(None, 500).unwrap();
    let all = v["items"].as_array().unwrap().iter();
    all.map(|r| r["state"].as_str().unwrap().to_string())
        .collect()
}

fn names(s: &Sharing, all: &[Holding]) -> Vec<Value> {
    let v = s.list(|| all.to_vec()).page(None, 500).unwrap();
    let all = v["items"].as_array().unwrap().iter();
    all.map(|r| r["as"].clone()).collect()
}

#[test]
fn a_file_is_shared_only_when_everything_holds() {
    let good = Is {
        music: true,
        whole: true,
        fits: true,
        ..Is::default()
    };
    assert_eq!(shareable(&good), Ok(()));
    assert!(shareable(&Is::default()).is_err());
    for (is, why) in [
        (
            Is {
                private: true,
                ..good
            },
            Why::Private,
        ),
        (
            Is {
                tracker: true,
                ..good
            },
            Why::Tracker,
        ),
        (
            Is {
                untold: true,
                ..good
            },
            Why::Untold,
        ),
        (
            Is {
                music: false,
                ..good
            },
            Why::Other,
        ),
        (
            Is {
                whole: false,
                ..good
            },
            Why::Part,
        ),
        (
            Is {
                fits: false,
                ..good
            },
            Why::Other,
        ),
        (
            Is {
                asked: true,
                ..good
            },
            Why::Asked,
        ),
        (Is { left: true, ..good }, Why::Left),
        (
            Is {
                unsure: true,
                ..good
            },
            Why::Unsure,
        ),
    ] {
        assert_eq!(shareable(&is), Err(why));
    }
}

/// A file that comes from another copy is judged by that one's ending, and left out by the name it was listed under.
#[test]
fn another_copy_is_shared_as_what_it_is() {
    let mp3 = || b"ID3".repeat(40);
    for (listed, now, bytes, state) in [
        ("one.flac", "one.mp3", mp3(), Some("shared")),
        ("one.mp3", "one.flac", flac(120, 1), Some("shared")),
        ("one.m4b", "one.mp3", mp3(), Some("shared")),
        ("one.flac", "one.m4b", mp3(), None),
        // its first bytes are looked at by that ending too
        ("one.mp3", "one.ogg", mp3(), Some("other")),
    ] {
        let d = folder();
        let s = load(&d);
        both(&s);
        let first = Holding {
            files: vec![song(listed), song("two.flac")],
            ..fetched(&d, A, "x")
        };
        let mut bound = first.clone();
        let at = d.join("cache").join("bound");
        std::fs::write(&at, &bytes).unwrap();
        bound.files[0] = Its {
            called: now.into(),
            length: bytes.len() as u64,
            at: Some(at),
            ..song(listed)
        };
        let is = |s: &Sharing| {
            let v = s.list(|| vec![bound.clone()]).page(None, 500).unwrap();
            let all = v["items"].as_array().unwrap().clone();
            all.into_iter().find(|r| r["i"] == 0)
        };
        // looked at as the first copy a moment ago
        let mut before = bound.clone();
        before.files[0].called = listed.into();
        s.list(|| vec![before]);
        let r = is(&s);
        let word = r.as_ref().map(|r| r["state"].as_str().unwrap());
        assert_eq!(word, state, "{listed} {now}");
        if let Some(r) = &r {
            let ending = now.rsplit_once('.').unwrap().1;
            assert!(r["as"].as_str().unwrap().ends_with(&format!(".{ending}")));
        }
        // left out before it was bound, by itself or as what stays of an album
        s.set(&first, Some(0), false).unwrap();
        if state == Some("shared") {
            assert_eq!(is(&s).unwrap()["state"], "left");
            s.set(&bound, Some(0), true).unwrap();
            assert_eq!(is(&s).unwrap()["state"], "shared");
            s.set(&first, None, false).unwrap();
            s.set(&first, Some(1), true).unwrap();
            assert_eq!(is(&s).unwrap()["state"], "left", "{listed} {now}");
        }
    }
}

/// One that comes from another place already is left out there too, and both are taken back.
#[test]
fn a_file_is_left_out_where_it_was_listed_and_where_it_comes_from() {
    let d = folder();
    let s = load(&d);
    both(&s);
    let there = fetched(&d, B, "there");
    let mut here = fetched(&d, A, "here");
    here.files[0].now = Some((there.from.clone(), "one.flac".into()));
    let all = [here.clone(), there.clone()];
    let is = |s: &Sharing| states(s, &all).join(" ");
    s.set(&here, Some(0), false).unwrap();
    assert_eq!(is(&s), "left shared left shared");
    // it is here, so its place is not gone
    let dropped = s.drop_gone(|_| true, &all[..1]);
    assert_eq!(dropped, Ok((0, true)));
    assert_eq!(is(&load(&d)), "left shared left shared");
    s.set(&here, Some(0), true).unwrap();
    assert_eq!(is(&s), "shared shared shared shared");
    // with all of the item
    s.set(&here, None, false).unwrap();
    assert_eq!(is(&s), "left left left shared");
    s.set(&here, Some(1), true).unwrap();
    assert_eq!(is(&s), "left shared left shared");
    s.set(&here, None, true).unwrap();
    assert_eq!(is(&s), "shared shared shared shared");
    // bound after its album was left out
    here.files[0].now = None;
    s.set(&here, None, false).unwrap();
    let now = (there.from.clone(), "one.flac".to_string());
    s.leave_along(here, 0, now).unwrap();
    assert_eq!(is(&s), "left left left shared");
}

#[test]
fn only_what_the_page_named_as_music_is_listed_under_the_names_it_gave() {
    let d = folder();
    let s = load(&d);
    let mut all = [
        torrent(
            &d,
            A,
            &[
                "The.Torrent.s01.flac",
                "two.flac",
                "book.m4b",
                "cover.jpg",
                "x.mkv",
            ],
        ),
        torrent(&d, B, &["one.flac", "two.flac"]),
    ];
    assert_eq!(states(&s, &all), ["other"; 4], "no page has said anything");
    assert_eq!(s.why(), Some("unnamed"));

    let files = json!({ "0": "01 One", "2": "Chapter", "3": "Cover", "4": "Film" });
    name(&s, json!({ A: album("Example Artist", files) })).unwrap();
    assert_eq!(s.why(), None);
    assert_eq!(states(&s, &all), ["shared", "other", "other", "other"]);
    let one = "Music\\Example Artist\\Example Album (2001)\\01 One.flac";
    let l = s.list(|| all.to_vec());
    assert_eq!(names(&s, &all)[0], one);
    assert_eq!(l.find(one), Some(&(A.to_string(), 0)));
    for no in [
        &one.to_lowercase()[..],
        &one.replace('\\', "/"),
        "Music\\Example Artist\\Example Album (2001)\\..\\Example Album (2001)\\01 One.flac",
        "Music\\Example Artist\\Example Album (2001)",
        "The.Torrent.s01.flac",
        "",
    ] {
        assert_eq!(l.find(no), None, "{no}");
    }
    let mut v = s.summary(&l);
    assert_eq!(v["untold"].take()["items"], 0);
    v.as_object_mut().unwrap().remove("untold");
    assert_eq!(
        v,
        json!({ "albums": 1, "songs": 1, "bytes": 100, "left": 0, "why": null })
    );

    // each reason, as the store found it
    all[0].files[0].at = None;
    assert_eq!(states(&s, &all)[0], "part");
    all[0].files[0].at = Some(d.join("cache/gone"));
    assert_eq!(states(&s, &all)[0], "other");
    all[0] = torrent(&d, A, &["one.flac"]);
    all[0].files[0].asked = true;
    assert_eq!(states(&s, &all)[0], "asked");
    all[0].tracker = true;
    assert_eq!(states(&s, &all)[0], "tracker");
    all[0].private = true;
    assert_eq!(states(&s, &all)[0], "private");
    assert_eq!(names(&s, &all)[0], Value::Null, "nor is its name kept");

    // taken back: it was a book after all
    all[0] = torrent(&d, A, &["one.flac"]);
    assert_eq!(states(&s, &all)[0], "shared");
    assert_eq!(name(&s, json!({ A: { "kind": "book" } })), Ok((0, true)));
    assert_eq!(states(&s, &all)[0], "other");
}

#[test]
fn a_song_whose_first_bytes_are_something_else_is_not_shared() {
    let d = folder();
    let s = load(&d);
    both(&s);
    let all = [torrent(&d, A, &["one.flac", "two.flac"])];
    let at = all[0].files[0].at.clone().unwrap();
    assert_eq!(states(&s, &all), ["shared", "shared"]);
    let mut b = vec![7; 100];
    std::fs::write(&at, &b).unwrap();
    // as if a minute had gone by: two writes at once have one time on some disks
    let later = std::time::SystemTime::now() + std::time::Duration::from_secs(60);
    let f = std::fs::File::options().write(true).open(&at).unwrap();
    f.set_modified(later).unwrap();
    assert_eq!(states(&s, &all), ["other", "shared"]);
    b = flac(99, 1);
    std::fs::write(&at, &b).unwrap();
    assert_eq!(states(&s, &all), ["other", "shared"], "shorter than it was");
}

#[test]
fn a_name_cannot_add_a_level_hide_anything_or_say_which_torrent_it_is() {
    let d = folder();
    let s = load(&d);
    let all = [torrent(
        &d,
        A,
        &["a.FLAC", "b.flac", "c.flac", "d.flac", "e.flac"],
    )];
    let long = "\u{e9}".repeat(400);
    let v = json!({ A: { "kind": "music", "artist": "..\\..\\AC/DC: Live\n", "album": format!("x {A}"), "files": {
        "0": "a\u{202e}\\b", "1": "A-B", "2": " .. ", "3": long, "4": long } } });
    name(&s, v).unwrap();
    let got = names(&s, &all);
    let folder = "Music\\..-..-AC-DC- Live-\\Unknown Album\\";
    assert_eq!(got[0], format!("{folder}a-b.flac"));
    assert_eq!(
        got[1],
        format!("{folder}A-B (2).flac"),
        "one name for some that see it"
    );
    assert_eq!(got[2], format!("{folder}Track 3.flac"));
    assert_ne!(got[3], got[4]);
    for n in &got {
        let n = n.as_str().unwrap();
        assert!(n.split('\\').count() == 4 && !n.contains(A), "{n}");
        assert!(n.split('\\').all(|p| p.len() <= 255 && !p.is_empty()));
    }
}

#[test]
fn a_song_an_album_and_an_artist_are_left_out_and_put_back() {
    let d = folder();
    let s = load(&d);
    both(&s);
    let two = ["one.flac", "two.flac"];
    let all = [torrent(&d, A, &two), torrent(&d, B, &two)];
    let (shared, left) = ("shared", "left");
    let is = |s: &Sharing, want: [&str; 4]| assert_eq!(states(s, &all), want);
    is(&s, [shared; 4]);
    assert_eq!(s.set(&all[0], Some(0), false), Ok(true));
    is(&s, [left, shared, shared, shared]);
    assert_eq!(s.set(&all[0], None, false), Ok(true));
    is(&s, [left, left, shared, shared]);
    assert_eq!(s.summary(&s.list(|| all.to_vec()))["left"], 2);
    // it is so after a restart as well
    let s = load(&d);
    is(&s, [left, left, shared, shared]);
    // one song of it alone comes back
    assert_eq!(s.set(&all[0], Some(1), true), Ok(true));
    is(&s, [left, shared, shared, shared]);
    assert_eq!(s.set(&all[0], None, true), Ok(true));
    is(&s, [shared; 4]);

    assert_eq!(s.set_artist("EXAMPLE artist", false), Ok((true, true)));
    is(&s, [left, left, shared, shared]);
    assert_eq!(s.set(&all[0], Some(1), true), Err("artist-left"));
    // what comes later is left out too
    name(
        &s,
        json!({ B: album("Example Artist", json!({ "0": "x" })) }),
    )
    .unwrap();
    is(&s, [left, left, left, "other"]);
    let s = load(&d);
    assert_eq!(s.set_artist("Example Artist", true), Ok((true, true)));
    is(&s, [shared, shared, shared, "other"]);
    assert_eq!(s.set_artist("...", false), Err("artist"));
}

#[test]
fn a_folder_of_a_network_stays_left_out_under_another_id() {
    let d = folder();
    let s = load(&d);
    both(&s);
    let folder = "Music\\Example Folder";
    s.set(&fetched(&d, A, folder), Some(1), false).unwrap();
    assert_eq!(states(&s, &[fetched(&d, B, folder)]), ["shared", "left"]);
    s.set(&fetched(&d, A, folder), None, false).unwrap();
    assert_eq!(states(&s, &[fetched(&d, B, folder)]), ["left", "left"]);
    assert_eq!(states(&s, &[fetched(&d, B, "Else")]), ["shared", "shared"]);
    let text = std::fs::read_to_string(d.join("data/net-left.json")).unwrap();
    for no in ["example-person", "Example Folder", "two.flac", A] {
        assert!(!text.contains(no), "{no}");
    }
    let s = load(&d);
    assert_eq!(states(&s, &[fetched(&d, B, folder)]), ["left", "left"]);
    s.set(&fetched(&d, B, folder), None, true).unwrap();
    assert_eq!(states(&s, &[fetched(&d, A, folder)]), ["shared", "shared"]);
}

/// A directory where the file would be: it cannot be read, and is not missing.
fn block(at: &Path) -> PathBuf {
    let aside = at.with_extension("aside");
    if at.exists() {
        std::fs::rename(at, &aside).unwrap();
    }
    std::fs::create_dir_all(at).unwrap();
    aside
}

#[test]
fn while_what_was_left_out_cannot_be_read_nothing_is_shared_and_nothing_written() {
    let d = folder();
    let s = load(&d);
    both(&s);
    let two = ["one.flac", "two.flac"];
    let all = [torrent(&d, A, &two), torrent(&d, B, &two)];
    s.set(&all[0], None, false).unwrap();
    let at = d.join("data/net-left.json");
    let was = std::fs::read(&at).unwrap();
    let aside = block(&at);

    let s = load(&d);
    assert_eq!((s.why(), s.saved()), (Some("left-unread"), false));
    assert_eq!(states(&s, &all), ["unsure"; 4]);
    assert_eq!(s.set(&all[1], None, false), Err("not-saved"));
    assert_eq!(s.set_artist("Other Artist", false), Err("not-saved"));
    assert_eq!(s.looked(), Err("not-saved"), "it is not lost yet");
    assert!(at.is_dir());

    std::fs::remove_dir(&at).unwrap();
    std::fs::rename(&aside, &at).unwrap();
    assert_eq!(states(&s, &all), ["left", "left", "shared", "shared"]);
    assert_eq!((s.why(), s.saved()), (None, true));
    assert_eq!(std::fs::read(&at).unwrap(), was);
}

#[test]
fn what_makes_no_sense_waits_for_the_owner_also_over_restarts() {
    let d = folder();
    let s = load(&d);
    both(&s);
    let all = [torrent(&d, A, &["one.flac", "two.flac"])];
    let at = d.join("data/net-left.json");
    let good = json!({ "v": 1, "key": null, "left": [A] });
    let mark = json!({ "m": "00".repeat(32) });
    for bad in [
        json!({ "v": 2, "key": null, "left": [] }),
        json!({ "v": 1, "left": [] }),
        json!({ "v": 1, "key": null, "left": [], "more": 1 }),
        json!({ "v": 1, "key": "00", "left": [] }),
        json!({ "v": 1, "key": null, "left": [mark] }),
        json!({ "v": 1, "key": null, "left": [A, A] }),
        json!({ "v": 1, "key": null, "left": ["example"] }),
        json!({ "v": 1, "key": null, "left": [format!("{A}:01")] }),
        json!({ "v": 1, "key": null, "left": [{ "a": 1 }] }),
        json!({ "v": 1, "key": null, "left": [7] }),
        json!("cut off"),
    ] {
        std::fs::write(&at, bad.to_string()).unwrap();
        for _ in 0..2 {
            let s = load(&d);
            assert_eq!(s.why(), Some("left-unreadable"), "{bad}");
            assert_eq!(states(&s, &all), ["unsure"; 2]);
            assert_eq!(s.set(&all[0], None, false), Err("left-unreadable"));
        }
        assert_eq!(std::fs::read(&at).unwrap(), bad.to_string().as_bytes());
    }
    let s = load(&d);
    assert_eq!(s.looked(), Ok(()));
    assert_eq!((s.why(), s.saved()), (None, true));
    assert_eq!(states(&s, &all), ["shared"; 2]);
    let aside = std::fs::read_dir(d.join("data")).unwrap().flatten();
    let aside = aside.filter(|e| e.file_name().to_string_lossy().contains("unusable"));
    assert_eq!(aside.count(), 1);
    assert_eq!(states(&load(&d), &all), ["shared"; 2]);
    std::fs::write(&at, good.to_string()).unwrap();
    assert_eq!(states(&load(&d), &all), ["left"; 2]);
}

#[test]
fn left_out_holds_at_once_when_the_disk_refuses_and_is_written_later() {
    let d = folder();
    let s = load(&d);
    both(&s);
    let all = [torrent(&d, A, &["one.flac", "two.flac"])];
    let tmp = d.join("data/net-left.json.tmp");
    std::fs::create_dir_all(&tmp).unwrap();
    assert_eq!(s.set(&all[0], None, false), Ok(false));
    assert_eq!(
        (states(&s, &all), s.saved()),
        (vec!["left".to_string(); 2], false)
    );
    assert_eq!(
        states(&load(&d), &all),
        ["shared"; 2],
        "what the page warns of"
    );
    std::fs::remove_dir(&tmp).unwrap();
    s.tend();
    assert!(!s.saved(), "only now and then");
    s.tend_now();
    assert!(s.saved());
    assert_eq!(states(&load(&d), &all), ["left"; 2]);
}

#[test]
fn ten_thousand_things_are_left_out_and_no_more() {
    let d = folder();
    let s = load(&d);
    both(&s);
    let t = torrent(&d, A, &["one.flac", "two.flac"]);
    let some: Vec<Value> = (0..9_999).map(|i| json!(format!("{B}:{i}"))).collect();
    let v = json!({ "v": 1, "key": null, "left": some });
    std::fs::write(d.join("data/net-left.json"), v.to_string()).unwrap();
    let s2 = load(&d);
    assert_eq!(s2.set(&t, Some(0), false), Ok(true));
    assert_eq!(s2.set(&t, Some(1), false), Err("left-full"));
    assert_eq!(states(&s2, std::slice::from_ref(&t)), ["left", "shared"]);
    // an album in the place of its songs makes no more of them
    assert_eq!(s2.set(&t, None, false), Ok(true));
    assert_eq!(s2.set(&t, None, true), Ok(true));
    drop(s);
}

#[test]
fn the_page_names_music_in_one_form_only() {
    let ok = |v: Value| parse_names(json!({ A: v }).as_object().unwrap());
    assert!(ok(album("x", json!({ "0": "a" }))).is_ok());
    assert!(ok(json!({ "kind": "music", "files": {} })).is_ok());
    for no in [json!({ "kind": null }), json!({ "kind": "book" })] {
        assert_eq!(ok(no), Ok(vec![(A.to_string(), None)]));
    }
    let long = "x".repeat(1025);
    let many: serde_json::Map<_, _> = (0..2001).map(|i| (i.to_string(), json!("a"))).collect();
    for (bad, why) in [
        (json!([]), "item"),
        (json!({}), "kind"),
        (json!({ "kind": 1 }), "kind"),
        (json!({ "kind": "book", "files": {} }), "kind"),
        (json!({ "kind": "music" }), "files"),
        (json!({ "kind": "music", "files": {}, "path": "x" }), "key"),
        (
            json!({ "kind": "music", "files": {}, "artist": 1 }),
            "artist",
        ),
        (
            json!({ "kind": "music", "files": {}, "album": long }),
            "album",
        ),
        (json!({ "kind": "music", "files": {}, "year": 99 }), "year"),
        (json!({ "kind": "music", "files": { "01": "a" } }), "files"),
        (json!({ "kind": "music", "files": { "x": "a" } }), "files"),
        (json!({ "kind": "music", "files": { "1": 1 } }), "files"),
        (json!({ "kind": "music", "files": many }), "files"),
    ] {
        assert_eq!(ok(bad.clone()), Err(why), "{bad}");
    }
    let v = json!({ "example": { "kind": null } });
    assert_eq!(parse_names(v.as_object().unwrap()), Err("h"));
}

#[test]
fn names_are_kept_over_a_restart_and_only_of_what_is_here() {
    let d = folder();
    let s = load(&d);
    both(&s);
    let all = [torrent(&d, A, &["one.flac", "two.flac"])];
    let s = load(&d);
    let was = names(&s, &all);
    assert_eq!(states(&s, &all), ["shared"; 2]);
    // the other one is gone from this bridge, and one that may not be named is not taken
    let v = json!({ A: album("Example Artist", json!({ "0": "01 One", "1": "02 Two" })), "20112233445566778899aabbccddeeff00112233": album("x", json!({})) });
    let v = parse_names(v.as_object().unwrap()).unwrap();
    assert_eq!(
        s.name(
            v,
            |h| (h == A).then(|| (nothing(h), Own::of([]))),
            |h| h == A
        ),
        Ok((1, true))
    );
    let s = load(&d);
    assert_eq!(s.named().into_iter().collect::<Vec<_>>(), [A]);
    assert_eq!(names(&s, &all), was);
    // a file that makes no sense is no more than names the page tells again
    std::fs::write(d.join("data/net-names.json"), "{").unwrap();
    let s = load(&d);
    assert_eq!(s.why(), Some("unnamed"));
    both(&s);
    assert_eq!(names(&load(&d), &all), was);
}

#[test]
fn a_long_list_comes_in_pages() {
    let d = folder();
    let s = load(&d);
    both(&s);
    let two = ["one.flac", "two.flac"];
    let l = s.list(|| vec![torrent(&d, B, &two), torrent(&d, A, &two)]);
    let (mut after, mut got) = (None, Vec::new());
    loop {
        let v = l.page(after.as_deref(), 1).unwrap();
        got.push(format!(
            "{}:{}",
            v["items"][0]["h"].as_str().unwrap(),
            v["items"][0]["i"]
        ));
        after = v["next"].as_str().map(str::to_string);
        if after.is_none() {
            break;
        }
    }
    assert_eq!(
        got,
        [
            format!("{A}:0"),
            format!("{A}:1"),
            format!("{B}:0"),
            format!("{B}:1")
        ]
    );
    assert_eq!(l.page(Some("x"), 1), None);
}

/// No network may take a name that a file or a route of the bridge has already.
#[test]
fn a_networks_id_is_no_word_of_the_layers_own() {
    let src = include_str!("registry.rs");
    for id in [
        "names", "left", "shared", "search", "items", "browse", "drivers",
    ] {
        assert!(!src.contains(&format!("drivers::{id}::")), "{id}");
    }
}

#[test]
fn an_artist_who_was_left_out_stays_out_under_a_corrected_name() {
    let d = folder();
    let s = load(&d);
    let two = ["one.flac", "two.flac"];
    let all = [torrent(&d, A, &two), torrent(&d, B, &two)];
    let titles = || json!({ "0": "01 One", "1": "02 Two" });
    let says = |s: &Sharing, a: &str| name(s, json!({ A: album(a, titles()) })).unwrap();
    both(&s);
    says(&s, "Bj\u{f6}rk  Example");
    s.set_artist("bjo\u{308}rk example", false).unwrap();
    let left = ["left", "left", "shared", "shared"];
    assert_eq!(states(&s, &all), left, "one form of the letter, one space");
    says(&s, "Bjo\u{308}rk Example");
    assert_eq!(s.summary(&s.list(|| all.to_vec()))["left"], 2);
    says(&s, "The Bjork Example");
    assert_eq!(states(&s, &all), left);
    // it is on the disk before the new name is, and only the owner takes it back
    let s = load(&d);
    assert_eq!(states(&s, &all), left);
    s.set_artist("Bj\u{f6}rk Example", true).unwrap();
    assert_eq!(states(&s, &all), left);
    s.set(&all[0], None, true).unwrap();
    assert_eq!(states(&s, &all), ["shared"; 4]);

    // no artist any more, or no name for a while
    for gone in [
        json!({ "kind": "music", "files": titles() }),
        json!({ "kind": null }),
    ] {
        says(&s, "Example Artist");
        s.set(&all[0], None, true).unwrap();
        s.set_artist("Example Artist", false).unwrap();
        name(&s, json!({ A: gone })).unwrap();
        says(&s, "The Example");
        assert_eq!(states(&s, &all), left);
        s.set_artist("Example Artist", true).unwrap();
        s.set(&all[0], None, true).unwrap();
    }
    // the item was forgotten meanwhile, and its names with it
    says(&s, "Example Artist");
    s.set_artist("Example Artist", false).unwrap();
    s.tidy(|h| h == B);
    assert_eq!(s.named().into_iter().collect::<Vec<_>>(), [B]);
    says(&s, "The Example");
    assert_eq!(states(&s, &all), left);

    // a folder of a network by its mark
    s.set_artist("Example Artist", true).unwrap();
    s.set(&all[0], None, true).unwrap();
    let net = |h: &str| fetched(&d, h, "Folder");
    let tell = |a: &str| {
        let v = json!({ A: album(a, titles()) });
        let v = parse_names(v.as_object().unwrap()).unwrap();
        s.name(v, |h| Some((net(h), Own::of([]))), |_| true)
            .unwrap();
    };
    tell("Example Artist");
    s.set_artist("Example Artist", false).unwrap();
    tell("The Example");
    assert_eq!(states(&s, &[net(A)]), ["left", "left"]);
    assert_eq!(states(&s, &[net(B)]), ["left", "left"], "under another id");
}

#[test]
fn a_corrected_name_is_not_written_before_what_is_left_out() {
    let d = folder();
    let s = load(&d);
    both(&s);
    s.set_artist("Example Artist", false).unwrap();
    // the disk refuses the one file and would take the other
    let block = d.join("data/net-left.json.tmp/x");
    std::fs::create_dir_all(&block).unwrap();
    let v = || json!({ A: album("The Example", json!({ "0": "01 One", "1": "02 Two" })) });
    assert_eq!(name(&s, v()), Ok((1, false)));
    let all = [torrent(&d, A, &["one.flac", "two.flac"])];
    assert_eq!(states(&s, &all), ["left"; 2]);
    assert_eq!(states(&load(&d), &all), ["left"; 2], "after a crash");
    std::fs::remove_dir_all(block.parent().unwrap()).unwrap();
    s.tend_now();
    assert_eq!(name(&s, v()), Ok((1, true)));
    assert_eq!(states(&load(&d), &all), ["left"; 2]);
}

#[test]
fn a_new_name_waits_while_nobody_can_say_who_is_left_out() {
    let d = folder();
    both(&load(&d));
    let at = d.join("data/net-left.json");
    block(&at);
    let s = load(&d);
    let v = || json!({ A: album("The Example", json!({ "0": "01 One" })) });
    assert_eq!(name(&s, v()), Err("not-saved"));
    std::fs::remove_dir_all(at).unwrap();
    assert_eq!(name(&s, v()), Ok((1, true)));
}

#[test]
fn no_name_of_the_torrent_or_a_path_in_it_is_handed_on() {
    let d = folder();
    let s = load(&d);
    let own = || {
        Own::of([
            "Some.Group-Album.2001",
            "Some.Group-Album.2001/CD1/s01.flac",
            "Some.Group-Album.2001/CD1/s02.flac",
        ])
    };
    let mut v = json!({ A: album("Example Artist", json!({ "0": "S01.flac", "1": "Some.Group-Album.2001/CD1/s02", "2": "s03", "3": "03 Three" })) });
    v[A]["album"] = json!("some.group-album.2001");
    let v = parse_names(v.as_object().unwrap()).unwrap();
    s.name(v, |h| Some((nothing(h), own())), |_| true).unwrap();
    let all = [torrent(&d, A, &["a.flac", "b.flac", "c.flac", "d.flac"])];
    let folder = "Music\\Example Artist\\Unknown Album (2001)\\";
    let want = ["Track 1", "Track 2", "s03", "03 Three"];
    assert_eq!(names(&s, &all), want.map(|n| format!("{folder}{n}.flac")));
}

#[test]
fn an_id_does_not_get_through_and_everybody_can_store_a_name() {
    let dashed = format!("{}-{}", &A[..20], &A[20..]);
    let spaced = A
        .as_bytes()
        .chunks(4)
        .map(|c| std::str::from_utf8(c).unwrap());
    let spaced = spaced.collect::<Vec<_>>().join(" ");
    let letters = "abcdefghijklmnopqrstuvwxyz234567";
    let d = folder();
    let s = load(&d);
    let all = [torrent(&d, A, &["one.flac"])];
    let one = |a: &str| {
        let v = json!({ A: { "kind": "music", "album": a, "files": { "0": "x" } } });
        name(&s, v).unwrap();
        let n = names(&s, &all)[0].as_str().unwrap().to_string();
        n.split('\\').nth(2).unwrap().to_string()
    };
    for no in [
        A,
        &dashed,
        &spaced,
        letters,
        &letters.to_uppercase(),
        "abcdefghijklmnop-qrstuvwxyz234567",
    ] {
        assert_eq!(one(&format!("x {no}")), "Unknown Album", "{no}");
    }
    for (is, want) in [
        ("CON", "CON-"),
        ("nul.txt", "nul-.txt"),
        ("Com1 ", "Com1-"),
        ("lpt\u{b2}.a.b", "lpt\u{b2}-.a.b"),
        ("Concert", "Concert"),
        ("com10", "com10"),
        ("What? <Live> | \"A*\"", "What- -Live- - -A--"),
        (
            "An album with a long name of many words that are all letters",
            "An album with a long name of many words that are all letters",
        ),
    ] {
        assert_eq!(one(is), want);
        assert_eq!(one(want), want, "a second time changes nothing");
    }
}

#[test]
fn who_has_no_name_cannot_be_left_out() {
    let d = folder();
    let s = load(&d);
    let v = json!({ A: album("unknown  ARTIST", json!({ "0": "x" })) });
    name(&s, v).unwrap();
    let all = [torrent(&d, A, &["one.flac"])];
    assert_eq!(
        names(&s, &all)[0],
        "Music\\Unknown Artist\\Example Album (2001)\\x.flac"
    );
    assert_eq!(s.set_artist("Unknown Artist", false), Err("no-artist"));
}

#[test]
fn what_is_gone_can_be_taken_off_the_list() {
    let d = folder();
    let s = load(&d);
    both(&s);
    s.set(&nothing(A), Some(1), false).unwrap();
    s.set(&nothing(B), None, false).unwrap();
    s.set_artist("Example Artist", false).unwrap();
    let net = [fetched(&d, A, "Here"), fetched(&d, B, "Gone")];
    s.set(&net[0], Some(0), false).unwrap();
    s.set(&net[1], None, false).unwrap();
    assert_eq!(s.back(A, Some(0)), None);
    assert_eq!(s.back(A, Some(1)), Some(Ok(true)));
    assert_eq!(s.back(A, None), None);
    s.set(&nothing(A), Some(1), false).unwrap();
    // the torrent B and one folder are not here any more
    assert_eq!(s.drop_gone(|h| h == A, &net[..1]), Ok((2, true)));
    assert_eq!(s.drop_gone(|h| h == A, &net[..1]), Ok((0, true)));
    s.set_artist("Example Artist", true).unwrap();
    both(&s);
    let two = ["one.flac", "two.flac"];
    let all = [torrent(&d, A, &two), torrent(&d, B, &two)];
    assert_eq!(states(&s, &all), ["shared", "left", "shared", "shared"]);
    assert_eq!(states(&s, &net[..1]), ["left", "shared"]);
    assert_eq!(states(&s, &net[1..]), ["shared", "shared"]);
}

/// `GET /net` asks this while it holds the lock of all the work.
#[test]
fn a_large_library_is_written_beside_those_who_only_ask() {
    let d = folder();
    let s = load(&d);
    let files: serde_json::Map<String, Value> =
        (0..12).map(|i| (i.to_string(), json!("A title"))).collect();
    let all = |a: &str| {
        let one = |i: usize| (format!("{i:040x}"), album(a, json!(files)));
        let v: serde_json::Map<String, Value> = (0..20_000).map(one).collect();
        parse_names(&v).unwrap()
    };
    let (first, second) = (all("Example"), all("The Example"));
    let may = |h: &str| Some((nothing(h), Own::of([])));
    s.name(first, may, |_| true).unwrap();
    std::thread::scope(|t| {
        let one = t.spawn(|| s.name(second, may, |_| true).unwrap());
        let (mut n, mut most) = (0, std::time::Duration::ZERO);
        let all = std::time::Instant::now();
        while !one.is_finished() {
            let at = std::time::Instant::now();
            s.shown();
            (n, most) = (n + 1, most.max(at.elapsed()));
            std::thread::sleep(std::time::Duration::from_millis(1));
        }
        println!(
            "{n} asked, at most {most:?}, while names took {:?}",
            all.elapsed()
        );
        assert!(n > 10 && most < all.elapsed() / 4, "{most:?}");
    });
}

/// What only the owner's word can share is said apart, and never for what has another reason.
#[test]
fn what_nobody_can_tell_of_is_counted_apart_and_its_mark_is_of_these_songs_alone() {
    let d = folder();
    std::fs::create_dir_all(d.join("cache")).unwrap();
    let s = load(&d);
    both(&s);
    let of = |with: &dyn Fn(&mut Holding)| {
        let mut t = torrent(&d, A, &["one.flac", "two.flac"]);
        with(&mut t);
        vec![t, torrent(&d, B, &["one.flac", "two.flac"])]
    };
    let untold = |all: &[Holding]| {
        let l = s.list(|| all.to_vec());
        let v = s.summary(&l)["untold"].clone();
        assert_eq!(v["all"], l.untold().1);
        assert_eq!(v["items"], l.untold().0.len());
        assert_eq!(v["bytes"], v["songs"].as_u64().unwrap() * 100);
        (
            v["items"].clone(),
            v["albums"].clone(),
            v["songs"].clone(),
            v["all"].clone(),
        )
    };
    let none = untold(&of(&|_| ()));
    assert_eq!((&none.0, &none.2), (&json!(0), &json!(0)));
    let all = of(&|t| t.files.iter_mut().for_each(|f| f.untold = true));
    assert_eq!(states(&s, &all), ["untold", "untold", "shared", "shared"]);
    let two = untold(&all);
    assert_eq!((&two.0, &two.1, &two.2), (&json!(1), &json!(1), &json!(2)));
    let all = of(&|t| t.files[1].untold = true);
    assert_eq!(states(&s, &all), ["shared", "untold", "shared", "shared"]);
    let one = untold(&all);
    assert_eq!((&one.0, &one.2), (&json!(1), &json!(1)));
    assert!(one.3 != two.3 && one.3 != none.3);
    // the names are part of what was seen
    let all = of(&|t| t.files[1].untold = true);
    let v = json!({ A: album("Example Artist", json!({ "0": "01 One", "1": "02 Second" })) });
    name(&s, v).unwrap();
    let other = untold(&all);
    assert!(other.2 == one.2 && other.3 != one.3);
    // each other reason goes before it, and then it is none of these
    let is = |why: &str, with: &dyn Fn(&mut Holding)| {
        let all = of(&|t| {
            t.files.iter_mut().for_each(|f| f.untold = true);
            with(t);
        });
        assert_eq!(states(&s, &all)[0], why);
        assert_eq!(
            untold(&all[..1]).0,
            if why == "private" || why == "tracker" {
                0
            } else {
                1
            },
            "{why}"
        );
    };
    is("private", &|t| t.private = true);
    is("tracker", &|t| t.tracker = true);
    is("asked", &|t| t.files[0].asked = true);
    is("part", &|t| t.files[0].at = None);
    is("other", &|t| {
        std::fs::write(t.files[0].at.as_ref().unwrap(), [b'x'; 100]).unwrap()
    });
    let t = of(&|t| t.files.iter_mut().for_each(|f| f.untold = true));
    assert_eq!(s.set(&t[0], None, false), Ok(true));
    assert_eq!(states(&s, &t)[..2], ["left", "left"]);
    assert_eq!(untold(&t).0, 0);
    let _ = std::fs::remove_dir_all(&d);
}

/// After names that make no sense no item has one, so nothing is shared until the page has sent them; who is left out stays out then.
#[test]
fn without_the_names_nothing_is_shared_and_an_artist_stays_out_when_they_come() {
    let d = folder();
    std::fs::create_dir_all(d.join("cache")).unwrap();
    let s = load(&d);
    both(&s);
    assert_eq!(s.set_artist("Example Artist", false), Ok((true, true)));
    std::fs::write(d.join("data").join("net-names.json"), "{").unwrap();
    let s = load(&d);
    let all = [
        torrent(&d, A, &["one.flac", "two.flac"]),
        torrent(&d, B, &["one.flac", "two.flac"]),
    ];
    assert_eq!(states(&s, &all), ["other"; 4]);
    let v = json!({ B: album("Other Artist", json!({ "0": "01 One", "1": "02 Two" })) });
    assert_eq!(name(&s, v), Ok((1, true)));
    assert_eq!(states(&s, &all), ["other", "other", "shared", "shared"]);
    both(&s);
    assert_eq!(states(&s, &all), ["left", "left", "shared", "shared"]);
    let _ = std::fs::remove_dir_all(&d);
}

/// A discography: each file may say its own album, year and artist, and the rest comes from the item.
#[test]
fn a_file_may_have_an_album_and_an_artist_of_its_own() {
    let d = folder();
    std::fs::create_dir_all(d.join("cache")).unwrap();
    let s = load(&d);
    let three = ["one.flac", "two.flac", "three.flac"];
    let all = [torrent(&d, A, &three)];
    let of = |guest: &str| {
        json!({ A: album("Example Artist", json!({
            "0": "01 One",
            "1": { "title": "01 Two", "album": "Second Album", "year": 2005 },
            "2": { "title": "02/Three", "artist": guest } })) })
    };
    let name = |s: &Sharing, v: Value| {
        let may = |_: &str| Some((all[0].clone(), Own::of([])));
        s.name(parse_names(v.as_object().unwrap())?, may, |_| true)
    };
    let is = |guest: &str| {
        vec![
            json!("Music\\Example Artist\\Example Album (2001)\\01 One.flac"),
            json!("Music\\Example Artist\\Second Album (2005)\\01 Two.flac"),
            json!(format!(
                "Music\\{guest}\\Example Album (2001)\\02-Three.flac"
            )),
        ]
    };
    name(&s, of("Guest")).unwrap();
    assert_eq!(names(&s, &all), is("Guest"));
    assert_eq!(s.summary(&s.list(|| all.to_vec()))["albums"], 3);
    let s = load(&d);
    assert_eq!(names(&s, &all), is("Guest"), "over a restart");

    // by each file's own artist, and a corrected name brings back nothing and takes nothing else out
    s.set_artist("guest", false).unwrap();
    let left = ["shared", "shared", "left"];
    assert_eq!(states(&s, &all), left);
    assert_eq!(s.set(&all[0], Some(2), true), Err("artist-left"));
    assert_eq!(s.set(&all[0], None, true), Ok(true), "its other songs");
    name(&s, of("The Guest")).unwrap();
    assert_eq!(states(&s, &all), left);
    s.set_artist("guest", true).unwrap();
    assert_eq!(states(&load(&d), &all), left);
    s.set(&all[0], Some(2), true).unwrap();
    assert_eq!(states(&s, &all), ["shared"; 3]);
    // the artist of the item goes with every song on it, also with one by somebody else, and whichever came first
    s.set_artist("Example Artist", false).unwrap();
    assert_eq!(states(&s, &all), ["left"; 3]);
    assert_eq!(s.set(&all[0], Some(2), true), Err("artist-left"));
    name(&s, of("Another Guest")).unwrap();
    assert_eq!(states(&s, &all), ["left"; 3]);
    let mut v = of("The Guest");
    v[A]["artist"] = json!("The Example");
    name(&s, v).unwrap();
    assert_eq!(states(&s, &all), ["left"; 3]);
    // its own artist goes, and it falls under the item's
    s.set_artist("The Guest", false).unwrap();
    name(
        &s,
        json!({ A: album("Third", json!({ "0": "One", "1": "Two", "2": "Three" })) }),
    )
    .unwrap();
    assert_eq!(states(&s, &all), ["left"; 3]);
    // of what is gone too
    for h in ["Example Artist", "The Guest"] {
        s.set_artist(h, true).unwrap();
    }
    s.set(&all[0], None, true).unwrap();
    name(&s, of("Guest")).unwrap();
    s.set_artist("Guest", false).unwrap();
    s.tidy(|_| false);
    name(&s, of("The Guest")).unwrap();
    assert_eq!(states(&s, &all), left);

    // left out for two artists: when one name is corrected, the other may come back, and the song does not
    s.set_artist("Guest", true).unwrap();
    s.set(&all[0], None, true).unwrap();
    name(&s, of("Guest")).unwrap();
    s.set_artist("Guest", false).unwrap();
    s.set_artist("Example Artist", false).unwrap();
    let l = s.list(|| all.to_vec());
    assert_eq!((l.left_by("Guest"), l.left_by("example  artist")), (0, 2));
    name(&s, of("The Guest")).unwrap();
    s.set_artist("Example Artist", true).unwrap();
    assert_eq!(states(&s, &all), left);
    s.set_artist("Guest", true).unwrap();
    s.set(&all[0], None, true).unwrap();

    // the same rules for each field
    let own = || Own::of(["Some.Group-Album", "Some.Group-Album/02 - Three.flac"]);
    let v = json!({ B: album("X", json!({
        "0": { "title": "02 - Three.flac", "album": "Some.Group-Album", "artist": "Unknown Artist" },
        "1": { "title": "Two", "album": A, "artist": "a\\b" },
        "2": { "album": "CON" } })) });
    let may = |h: &str| Some((nothing(h), own()));
    let v = parse_names(v.as_object().unwrap()).unwrap();
    s.name(v, may, |_| true).unwrap();
    assert_eq!(
        names(&s, &[torrent(&d, B, &three)]),
        [
            "Music\\X\\Example Album (2001)\\Track 1.flac",
            "Music\\a-b\\Example Album (2001)\\Two.flac",
            "Music\\X\\CON- (2001)\\Track 3.flac"
        ]
    );
    let long = "x".repeat(1025);
    for (file, word) in [
        (json!({ "title": "x", "disc": 1 }), "key"),
        (json!({ "title": 1 }), "title"),
        (json!({ "title": long }), "title"),
        (json!({ "album": long }), "album"),
        (json!({ "artist": ["x"] }), "artist"),
        (json!({ "year": 1 }), "year"),
        (json!(["x"]), "files"),
        (json!(null), "files"),
    ] {
        let v = json!({ A: album("X", json!({ "0": file })) });
        assert_eq!(name(&s, v).unwrap_err(), word);
    }
    let _ = std::fs::remove_dir_all(&d);
}

/// The page has the artist from a torrent's name: the owner is told, others are not.
#[test]
fn an_artist_who_is_not_for_others_is_in_no_byte_they_get_and_still_left_out_by_name() {
    let dir = folder();
    let s = load(&dir);
    let eight = ["1", "2", "3", "4", "5", "6", "7", "8"].map(|n| format!("{n}.flac"));
    let eight = eight.each_ref().map(String::as_str);
    let all = [torrent(&dir, A, &eight), torrent(&dir, B, &["1.flac"])];
    let item = json!({
        "kind": "music", "artist": "Secret Name", "artistShown": false, "album": "Live with SECRET  name, 2001", "year": 2001,
        "files": {
            "0": "01 One",
            "1": "02 secret-name - Two",
            "2": { "title": "Three", "album": "Good Album", "artist": "secret  NAME" },
            "3": { "title": "Four", "album": "Good Album", "artist": "Guest" },
            "4": { "title": "Five", "album": "Secret Names", "artist": "Other Secret", "artistShown": false },
            "5": { "title": "Six", "album": "Good Album" },
            "6": { "title": "Seven of Secret Name", "artist": "Guest" },
            "7": { "title": "Eight", "album": "Good Album", "artist": "Secret Name feat. Guest" }
        }
    });
    let v = json!({ A: item, B: album("Shown Artist", json!({ "0": { "title": "One", "artistShown": false } })) });
    assert_eq!(name(&s, v.clone()), Ok((2, true)));
    let given = |s: &Sharing| {
        let l = s.list(|| all.to_vec());
        let page = l.page(None, 500).unwrap();
        let rows = page["items"].as_array().unwrap().clone();
        for r in &rows {
            assert_eq!(r["state"], "shared");
            assert!(l.find(r["as"].as_str().unwrap()).is_some());
        }
        rows
    };
    let rows = given(&s);
    let of = |k: &str| rows.iter().map(|r| r[k].clone()).collect::<Vec<_>>();
    assert_eq!(
        of("as"),
        [
            "Music\\Unknown Artist\\Unknown Album (2001)\\01 One.flac",
            "Music\\Unknown Artist\\Unknown Album (2001)\\Track 2.flac",
            "Music\\Unknown Artist\\Good Album (2001)\\Three.flac",
            "Music\\Guest\\Good Album (2001)\\Four.flac",
            "Music\\Unknown Artist\\Secret Names (2001)\\Five.flac",
            "Music\\Unknown Artist\\Good Album (2001)\\Six.flac",
            "Music\\Guest\\Unknown Album (2001)\\Track 7.flac",
            "Music\\Unknown Artist\\Good Album (2001)\\Eight.flac",
            "Music\\Unknown Artist\\Example Album (2001)\\One.flac",
        ]
    );
    // "Secret Names" alone is another word
    let bytes = json!(of("as")).to_string().to_lowercase();
    assert_eq!(bytes.matches("secret").count(), 1);
    assert!(!bytes.contains("shown"));
    // the owner's page is told
    let whose = [
        "Secret Name",
        "Secret Name",
        "secret  NAME",
        "Guest",
        "Other Secret",
        "Secret Name",
        "Guest",
        "Secret Name feat. Guest",
        "Shown Artist",
    ];
    assert_eq!(of("artist"), whose);
    assert_eq!(
        of("artistShown"),
        [false, false, false, true, false, false, true, false, false]
    );
    // over a restart too
    assert_eq!(given(&load(&dir)), rows);

    // left out by a name that nobody else sees, and it stays so when the page corrects it
    s.set_artist("SECRET name", false).unwrap();
    let l = s.list(|| all.to_vec());
    assert_eq!(l.left_by("Secret Name"), 8);
    assert_eq!(
        states(&s, &all)[..],
        ["left", "left", "left", "left", "left", "left", "left", "left", "shared"]
    );
    let mut better = v.clone();
    better[A]["artist"] = json!("Right Name");
    better[A]["artistShown"] = json!(true);
    better[A]["files"]["2"]["artist"] = Value::Null;
    name(&s, better).unwrap();
    s.set_artist("Secret Name", true).unwrap();
    assert_eq!(states(&s, &all)[..8], ["left"; 8]);

    // to show or hide a name brings nothing back and leaves nothing out
    s.set_artist("Shown Artist", false).unwrap();
    let mut other = v.clone();
    other[B]["files"]["0"] = json!("One");
    name(&s, other).unwrap();
    assert_eq!(states(&s, &all)[8], "left");
    s.set_artist("Shown Artist", true).unwrap();
    assert_eq!(states(&s, &all)[8], "shared");
    assert_eq!(
        names(&s, &all)[8],
        "Music\\Shown Artist\\Example Album (2001)\\One.flac"
    );
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn whether_an_artist_is_shown_is_yes_or_no_and_a_sign_for_a_name_is_hidden_too() {
    let dir = folder();
    let s = load(&dir);
    let all = [torrent(&dir, A, &["1.flac", "2.flac"])];
    for bad in [json!(null), json!(0), json!("false"), json!([])] {
        let mut v = json!({ A: album("Example Artist", json!({ "0": "One" })) });
        v[A]["artistShown"] = bad.clone();
        assert_eq!(name(&s, v), Err("artistShown"), "{bad}");
        let v = json!({ A: album("Example Artist", json!({ "0": { "artistShown": bad } })) });
        assert_eq!(name(&s, v), Err("artistShown"));
    }
    let mut v = json!({ A: album("!!!", json!({ "0": "Songs of !!!", "1": "Songs" })) });
    v[A]["artistShown"] = json!(false);
    name(&s, v).unwrap();
    assert_eq!(
        names(&s, &all),
        [
            "Music\\Unknown Artist\\Example Album (2001)\\Track 1.flac",
            "Music\\Unknown Artist\\Example Album (2001)\\Songs.flac",
        ]
    );
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn it_says_which_artists_keep_a_song_out() {
    let dir = folder();
    let s = load(&dir);
    let all = [torrent(&dir, A, &["1.flac", "2.flac", "3.flac", "4.txt"])];
    let files = json!({ "0": "One", "1": { "title": "Two", "artist": "Guest  One" }, "2": { "title": "Three", "artist": "Other" } });
    let v = json!({ A: album("Various", files) });
    name(&s, v).unwrap();
    let by = |file: Option<u32>| s.kept_out_by(&all[0], file);
    assert!(by(None).is_empty() && by(Some(1)).is_empty());
    s.set_artist("guest one", false).unwrap();
    assert_eq!(by(Some(1)), ["Guest  One"]);
    assert!(by(Some(0)).is_empty() && by(Some(2)).is_empty());
    s.set_artist("VARIOUS", false).unwrap();
    assert_eq!(by(Some(0)), ["Various"]);
    assert_eq!(by(Some(1)), ["Guest  One", "Various"]);
    assert_eq!(by(None), ["Guest  One", "Various"]);
    // a song that is left out by itself is not kept out by anybody
    s.set_artist("various", true).unwrap();
    s.set(&all[0], Some(0), false).unwrap();
    assert!(by(Some(0)).is_empty() && by(Some(9)).is_empty());
    let _ = std::fs::remove_dir_all(&dir);
}
