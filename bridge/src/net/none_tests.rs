// A bridge without a network, as the released one is until the first driver: it still serves what a bridge with a network left behind.

use super::handles::Asker;
use super::layer::*;
use super::tests::{beating, bridge, folder, until, DIR, MB, WHO};
use crate::cache::Mode;
use crate::egress::Gate;
use crate::testnet::{flac, Fake};
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;
use tokio::io::AsyncReadExt;

fn none(dir: &Path) -> Arc<Net> {
    let places = Places {
        cache: dir.join("cache"),
        keep: dir.join("keep"),
        data: Some(dir.join("data")),
    };
    Net::new(Vec::new(), Gate::direct(&Default::default()), places)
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
    let net = none(&dir);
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

/// What a released bridge says of networks: that there are none. No driver is built without a feature that no release turns on.
#[tokio::test]
async fn a_release_has_no_network() {
    #[cfg(not(feature = "test-drivers"))]
    assert!(super::slots().await.is_empty());
    let here = Path::new(env!("CARGO_MANIFEST_DIR"));
    let read = |p: &str| std::fs::read_to_string(here.join(p)).unwrap();
    let cargo = read("Cargo.toml");
    let on = cargo.lines().find(|l| l.starts_with("default = "));
    assert_eq!(on, Some(r#"default = ["self-update", "networks"]"#));
    let registry = read("src/net/registry.rs");
    let lines = registry.split_once("\nnetworks! {").unwrap().1;
    let lines = lines.split_once("\n}").unwrap().0;
    for l in lines.lines().filter(|l| l.contains("=>")) {
        assert!(l.trim().starts_with(r#""test-drivers" => "#), "{l}");
    }
    for w in ["bridge-release.yml", "android-release.yml"] {
        assert!(!read(&format!("../.github/workflows/{w}")).contains("test-drivers"));
    }
    let dir = folder();
    let v = none(&dir).json();
    assert_eq!(v["networks"], serde_json::json!([]));
    let _ = std::fs::remove_dir_all(&dir);
}
