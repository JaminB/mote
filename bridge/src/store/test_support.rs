use super::*;

pub(super) const H: &str = "08ada5a7a6183aae1e09d831df6748d566095a10";

pub(super) fn file(mode: Mode, held: bool, kept: bool) -> FileEntry {
    FileEntry {
        path: "a.mkv".into(),
        length: 10,
        mode,
        kept: kept.then(|| "a.mkv".into()),
        held,
    }
}

pub(super) fn entry(files: Vec<FileEntry>) -> TorrentEntry {
    TorrentEntry {
        name: "t".into(),
        magnet: String::new(),
        trackers: vec![],
        files,
        last_used: 0,
        added: 0,
        cached: false,
        seen: None,
    }
}

/// A real librqbit session for the tests below: no DHT, no discovery, its list and resume files
/// in `<d>/.session`, as the bridge keeps them. `init`: how many torrents may check at once
/// (librqbit's default is 3; 0 keeps every one checking).
#[cfg(not(windows))]
pub(super) async fn test_session(d: &Path, init: Option<usize>) -> Arc<librqbit::Session> {
    use librqbit::{Session, SessionOptions, SessionPersistenceConfig};
    Session::new_with_opts(
        d.to_path_buf(),
        SessionOptions {
            dht: None,
            disable_local_service_discovery: true,
            persistence: Some(SessionPersistenceConfig::Json {
                folder: Some(d.join(crate::SESSION_DIR)),
            }),
            fastresume: true,
            concurrent_init_limit: init,
            ..Default::default()
        },
    )
    .await
    .unwrap()
}

/// Writes the files into `out` and makes their info dict (16 KiB pieces; several are torrent
/// `t`, whose files librqbit keeps straight in the output folder, as the bridge's own).
pub(super) fn test_torrent(out: &Path, files: &[(&str, Vec<u8>)]) -> Vec<u8> {
    test_torrent_of(out, files, 16384)
}

/// `test_torrent` with pieces of `piece` bytes.
pub(super) fn test_torrent_of(out: &Path, files: &[(&str, Vec<u8>)], piece: usize) -> Vec<u8> {
    use aws_lc_rs::digest::{digest, SHA1_FOR_LEGACY_USE_ONLY};
    let all: Vec<u8> = files.iter().flat_map(|(_, b)| b.clone()).collect();
    let mut info = if files.len() == 1 {
        std::fs::write(out.join(files[0].0), &files[0].1).unwrap();
        format!(
            "d6:lengthi{}e4:name{}:{}",
            all.len(),
            files[0].0.len(),
            files[0].0
        )
    } else {
        let mut l = String::from("d5:filesl");
        for (n, b) in files {
            std::fs::write(out.join(n), b).unwrap();
            l += &format!("d6:lengthi{}e4:pathl{}:{n}ee", b.len(), n.len());
        }
        l + "e4:name1:t"
    }
    .into_bytes();
    let pieces = all.len().div_ceil(piece);
    info.extend(format!("12:piece lengthi{piece}e6:pieces{}:", pieces * 20).bytes());
    for p in all.chunks(piece) {
        info.extend(digest(&SHA1_FOR_LEGACY_USE_ONLY, p).as_ref());
    }
    info.push(b'e');
    info
}

/// Adds the torrent paused, as `ensure_loaded` does, into `out`.
#[cfg(not(windows))]
pub(super) async fn test_add(session: &Arc<librqbit::Session>, out: &Path, info: &[u8]) -> Handle {
    let opts = AddTorrentOptions {
        paused: true,
        only_files: Some(vec![]),
        overwrite: true,
        output_folder: Some(out.to_str().unwrap().into()),
        ..Default::default()
    };
    let add = AddTorrent::TorrentFileBytes(torrent_bytes(info, &[]).into());
    let h = session.add_torrent(add, Some(opts)).await.unwrap();
    h.into_handle().unwrap()
}

pub(super) fn test_store(d: &Path) -> Store {
    Store::new(
        Dirs {
            data: d.join("index"),
            cache: d.to_path_buf(),
            keep: d.join("keep"),
        },
        false,
        1000,
    )
}
