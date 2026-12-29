// A bridge without a network, as the released one is until the first driver: it answers by itself what the layer's own work would answer,
// and it still serves what a bridge with a network left behind.

use super::handles::Asker;
use super::id::Listed;
use super::layer::*;
use super::tests::{beating, bridge, folder, until, DIR, MB, WHO};
use crate::cache::Mode;
use crate::egress::Gate;
use crate::testnet::{flac, Fake};
use serde_json::{json, Value};
use std::path::Path;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::Duration;
use tokio::io::AsyncReadExt;

const NOBODY: &str = "00112233445566778899aabbccddeeff00112233";

fn none(dir: &Path, data: bool) -> Arc<Net> {
    let places = Places {
        cache: dir.join("cache"),
        keep: dir.join("keep"),
        data: data.then(|| dir.join("data")),
    };
    Net::new(Vec::new(), Gate::direct(&Default::default()), places)
}

/// Every way in, with every answer that can come before a network is looked for.
async fn answers(net: &Arc<Net>) -> Vec<Value> {
    let mut out = vec![
        net.json(),
        net.drivers(),
        json!(net.ids()),
        json!(net.slot_of("example")),
    ];
    let mut no = |r: Result<Value, No>| out.push(json!(format!("{:?}", r.map(|_| "an answer"))));
    let who = Asker::default;
    no(net.results("ns_x", 0, 10, Duration::from_millis(1)).await);
    for after in [None, Some("c1")] {
        no(net.browse(who(), Ok("nd_x"), after).await);
    }
    for mode in [Mode::Stream, Mode::Warm, Mode::Keep] {
        for size in [1, 1000] {
            let ask = |folder: Option<&str>, files: &[&str]| Ask::Handles {
                who: who(),
                folder: folder.map(str::to_string),
                files: files.iter().map(|f| f.to_string()).collect(),
                count: 1,
                size,
            };
            no(net.make(ask(Some("nd_x"), &[]), mode, 100).await);
            no(net.make(ask(None, &["nf_x", "nf_y"]), mode, 100).await);
            no(net.make(ask(None, &[]), mode, 100).await);
            let list = Listed {
                name: "01 First.flac".into(),
                size,
                raw: None,
            };
            let ask = Ask::Document {
                h: NOBODY.into(),
                net: "example".into(),
                source: WHO.into(),
                folder: DIR.into(),
                k: [0; 16],
                list: vec![list],
                select: vec![0],
            };
            no(net.make(ask, mode, 100).await);
        }
    }
    out
}

#[tokio::test]
async fn it_answers_what_the_work_itself_would() {
    for data in [true, false] {
        let dir = folder();
        let net = none(&dir, data);
        assert!(!net.any());
        let short = answers(&net).await;
        net.long_way.store(true, Ordering::Relaxed);
        assert!(net.any());
        assert_eq!(short, answers(&net).await);
        assert_eq!(
            (&short[0], &short[1]),
            (&json!({ "networks": [] }), &json!({ "drivers": [] }))
        );
        let words = Value::from(short).to_string();
        for word in [
            "unknown",
            "no-driver",
            if data { "too-large" } else { "cache-off" },
        ] {
            assert!(words.contains(word), "{word}: {words}");
        }
        let _ = std::fs::remove_dir_all(&dir);
    }
}

/// Someone went back to a bridge without the network.
#[tokio::test]
async fn what_a_network_left_is_shown_played_and_deleted() {
    let (fake, dir) = (Fake::start().await, folder());
    let song = flac(MB, 1);
    fake.share(WHO, DIR, "01 First.flac", song.clone());
    fake.share(WHO, DIR, "02 Second.flac", flac(MB, 2));
    let h = {
        let net = bridge(&fake, &Gate::direct(&Default::default()), &dir, true);
        let beat = beating(&net, &Arc::default());
        net.turn(0, true);
        until("ready", || net.json()["networks"][0]["state"] == "ready").await;
        let sid = net
            .search(0, Asker::default(), "example".into(), true)
            .unwrap();
        let wait = Duration::from_secs(5);
        let rows = net.results(&sid, 0, 10, wait).await.unwrap();
        let ask = Ask::Handles {
            who: Asker::default(),
            folder: None,
            files: vec![rows["items"][0]["file"].as_str().unwrap().into()],
            count: 1,
            size: MB as u64,
        };
        let v = net.make(ask, Mode::Warm, u64::MAX).await.unwrap();
        let h = v["infoHash"].as_str().unwrap().to_string();
        until("whole", || {
            let v = net.item_json(&h).unwrap();
            v["files"]
                .as_array()
                .unwrap()
                .iter()
                .any(|f| f["complete"] == true)
        })
        .await;
        beat.abort();
        net.stop();
        h
    };
    let net = none(&dir, true);
    let (all, used) = net.state();
    assert_eq!((all.len(), used), (1, MB as u64));
    let files = all[0]["files"].as_array().unwrap();
    let i = files.iter().position(|f| f["complete"] == true).unwrap();
    assert_eq!(
        net.sizes(&|_, _| false).len(),
        1,
        "it counts against the cache"
    );
    assert_eq!(net.can_read(&h, i, 0), May::Read);
    let mut got = Vec::new();
    net.read(&h, i, 0, true)
        .unwrap()
        .read_to_end(&mut got)
        .await
        .unwrap();
    assert!(got == song || got == flac(MB, 2));
    net.forget(&h, None).unwrap();
    assert!(!net.is_item(&h) && !dir.join("cache").join(&h).exists());
    let _ = std::fs::remove_dir_all(&dir);
}
