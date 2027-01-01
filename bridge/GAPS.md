# Known gaps of the bridge (do not paper over them)

What was never run, what is not supported, what cannot be closed, and why some things are as they are. Not
loaded by itself: find your topic in the list and read that entry before you change the area or say that
something works. Gaps of what goes between devices are in `../agents/gaps-motes.md`, the page's in
`../agents/gaps-page.md`, the Android app's in `../android/AGENTS.md`.

The entries were written when they all stood in one file with the rules: "above" and "below" in an entry
mean another entry, named by its title, which may now stand in another of these files; "rule N" is the
numbered rule of the root `AGENTS.md`.

Topics, in the order they stand below:

- Held to a VPN
- Torrents through a SOCKS5 proxy
- The Soulseek driver
- Networks through a VPN or a proxy
- The search for free proxies
- Bridge builds
- Bridge 0.6 install
- Going back to an older bridge
- Start at login is one entry per user
- Bridge cache
- Saves after a pause
- Index saves
- Keep moves
- Room on the disks
- A pause of a `warm`/`keep` file is answered once it holds in memory; if the index cannot b
- Deferred to 0.8.1
- Start-up safety
- Peer connections
- One piece holding a player
- The peers one by one
- Incoming connections
- Hot start
- Stream first and "fetching now"
- Trackers
- Stream health
- The maintained tracker list
- Library sync
- Bridge page and settings
- Plugin support in the bridge
- The bridge's log

## The gate, proxies and networks

* **Held to a VPN** (`egress/bound.rs`, `dns.rs`, `gate.rs`): on for Windows only (`HOLD_WINDOWS`); `HOLD_LINUX` and `HOLD_MACOS` stay off until it was tried there with a real VPN. Tried by hand on 2026-12-29 on
  one Windows 11 computer with one commercial VPN over OpenVPN, its own kill switch off: a drop while a film was loading, going on by itself, a start without the VPN, sleep. The recorded network card showed nothing of the bridge but its fetch of the public tracker list (`tracklist.rs`,
  which goes the normal way). Never run: loading over WireGuard, any other VPN program, split tunnelling. The rest in tests, and on a Linux
  runner with an adapter where nobody answers. What cannot be closed: another program can turn a tied connection
  round (split tunnelling by program). That is seen only once the connection, or a plugin's request, has gone out; then the gate stays closed until the VPN was gone and is back,
  the owner goes on or chooses it again, or the bridge starts anew; from the second time in a run on only the owner or a new start opens it. A plugin's request is
  compared only when an answer came, the engine's requests to `http` trackers never. What is a VPN is a guess: PPP, phone cards, and Ethernet or Wi-Fi adapters that
  Windows does not call hardware and whose description names no tunnel are "cannot tell".
* **Torrents through a SOCKS5 proxy** (`egress/proxied.rs`, `gate.rs`): run in tests against the fake proxy of `socks.rs` on
  127.0.0.1, with the engine and the real HTTP client, and with two real ones (2026-12-29). Through one, without a login, trackers and peers were reached and a torrent was loaded, at about 0.1 MB/s, too slow to play. The other was accepted, but did
  not connect to any of the five built-in `http` trackers (ports 1337 and 6969), so no peer was ever tried. That it refuses the ports is likely, not proven; since then `reach.rs` says what a proxy answers, and no real proxy was run with it.
  `reach` speaks for the built-in trackers only: a torrent's own trackers and peers can fare otherwise. What cannot be closed: a proxy on this computer or in the home network looks names up from there,
  so a torrent's tracker or a plugin's request with a name that looks public (or a redirect) and leads to a home address reaches it, which a direct run refuses; librqbit's
  tracker client follows redirects unchecked. A proxy that lets the two sites of the check alone, or answers them with silence, is not
  caught. Whoever answers for the proxy's name can move it, and gets the login in clear text. An index lost during a proxied run loses the torrents' own `udp:` trackers.
* **The Soulseek driver** (`net/drivers/soulseek/`): written from public descriptions of the protocol alone, tested against a stand-in server and stand-in people on 127.0.0.1.
  The owner tried it on the real network on Windows (2026-12-30): search, a song, stop and go on, trying again after a refusal, a whole album, sharing turned on.
  He has since used it in the Android app on a phone (a search), opened a copied link and turned it off.
  Not seen there: somebody fetching from us. Whoever cannot be called is out of reach, both to fetch from and to give to. Not known: how the server refuses a sixth
  program of one address (taken for "no room"). A list of what is shared is packed anew for each who asks.
  What people write (#429): a real person's words about themselves, and an empty answer, were read by hand (2026-12-31, Windows); a message from a real person never.
* **Networks through a VPN or a proxy** (`egress/stream.rs`, `net/layer.rs`): run in tests only, with a stand-in network, the fake proxy and the loopback adapter. A proxy that a plugin found carries none until the owner decides otherwise (`policy`).
  Nobody can connect in. Whoever runs the owner's proxy reads what a network does not encrypt, a login too, and a typed name can lead to a home address from there.
* **The search for free proxies** (`egress/finder.rs`): run in tests against fake proxies on 127.0.0.1, and by hand once (2026-12-29, Windows): the plugin listed more than ten, and a film loaded through one of them, too slowly to play.
  How often `mote.watch` and `one.one.one.one` answer through free proxies was not measured. That a proxy passed twice says nothing about what it does later or writes down.

## Builds, install and going back

* Bridge builds: file names in `.github/workflows/bridge-release.yml` and `js/platform.js` must match
  (the page links to `releases/latest/download/<file>`). Only the Windows build has been run by hand.
  The macOS and Linux builds are smoke-tested in CI (`--version`); the Android build is compiled only,
  never run on a device, and cannot verify https certificates there (no Java runtime in Termux).
  No build is code-signed or notarised.
  The licence texts are inside the program (`licenses.rs`, `--licenses`), never a second file in an archive or a
  manifest line: installed bridges refuse both, and could then not update. Only Mote's MIT licence and librqbit's (notice
  and full Apache 2.0) are there; the other crates' texts are not.
  The text says the librqbit in the program is modified and links the fork at the pinned commit: a new `rev` in
  `Cargo.toml` changes it there too (a test compares the two).
* Bridge 0.6 install, start at login, self-update and uninstall: the decisions, entries, swap and rollback,
  signature checks and archive parsing are unit-tested; none of it has been run as a release build on any
  system (debug builds do nothing by design). Run by hand on Windows before trusting it: first start
  installs and hands off, login start, update from a signed release, `--uninstall`. Never on macOS, Linux.
  On Windows the login start may flash a console window for a moment before it restarts itself hidden.
  Headless Linux (no desktop session) has no start at login. Builds are not notarised (macOS) or
  Authenticode-signed (Windows); a release key that is lost means shipping a new key list in a build users
  install by hand.
* Going back to an older bridge: a 0.5 bridge refuses a `settings.json` that holds `autostart`: it sets the
  whole file aside and starts with the defaults (so `fetch`, `discover` or `upload` turned off are on again,
  and LAN mode is off). It also does not know `held`: it fetches paused `warm`/`keep` files, and drops the
  pauses when it writes the index. The set-aside file stays on disk; nothing restores it. A 0.7.x bridge started
  after 0.8.0 keeps a restored torrent's public trackers (librqbit's session holds them, and it sees no reason to
  reload) until that torrent is next loaded again, and an index it rebuilds from such a handle would store the 0.8.0
  list's new entries (`PUBLIC_MORE`) and the fetched list's (`trackers.json`) as the torrent's own, since it does not know
  them as public. `settings.json` holds `trackerList` only once it was turned off (on, the default, is not written),
  `incoming` only once it was turned on and `peerPort` only once it was set, and a 0.7.x bridge, which knows none of
  them, then sets the whole file aside and starts with the defaults (as a 0.5 bridge does with `autostart`); incoming
  connections are then simply off. The defaults include the default cache limit (20 GB, `cache::DEFAULT_CACHE_LIMIT`),
  so a limit set higher from the page is gone with the file and the older bridge evicts cached data above 20 GB (kept
  files are never evicted): set `incoming`, `peerPort` and `trackerList` back to their defaults (or start the older
  bridge with `--cache-limit`) before going back. An older release started plainly
  never replaces an installed 0.8.0: it finds it newer and starts it instead (`install::decide`, `placement`: never a
  downgrade; the same in 0.7.5). Quit the bridge, then either run a 0.8.0 copy from another folder (the downloaded file)
  with `--uninstall`, which removes the installed program and its start-at-login entry, or run the installed one with
  `--uninstall`: on Windows a running program cannot delete itself, so it removes the start-at-login entry and names the
  folder to delete by hand once it has quit (`%LOCALAPPDATA%\Programs\mote`). The older release started plainly then
  installs itself. Started with `--no-install` it runs from where it is and leaves the installed 0.8.0 in place (and, with
  start at login on, 0.8.0 still starts at the next login). Only release builds install or uninstall; never run by hand.
* Start at login is one entry per user, but the setting is saved per data directory: two installed bridges
  with different `--data-dir`s can each turn it on or off, and the last one started wins. An entry the
  desktop switched off (Linux `Hidden=true`) is written again at the next start while the setting is on.

## The cache, saves and keep moves

* Bridge cache: only run by hand on Windows. The per-OS directory defaults are unit-tested for macOS,
  Linux and Android but never run there; moving kept files across volumes (copy + delete) was never run across real
  volumes (a copy that fails part way, or whose source cannot be deleted, removes its copy: unit-tested with a failing copy).
  librqbit 9.1 writes a torrent's `<hash>.bitv` only every 16 MiB of verified pieces and when its selection finishes,
  never at a pause, and its write when a handle is dropped at exit fails ("flusher task is dead", still logged, now
  harmless): so the bridge writes it after each pause it makes (`pause`, then `save_later` in `saves.rs`, "Saves after a pause" below) and at exit after
  `session.stop()` (`flush_at_exit`, `flush_all`, under `ops`; 3 s at most for `ops` and 3 s for the writes, each given up with one line; from 0.8.1 that line counts the torrents not
  reached and the writes that failed, `exit_flush_line`, rather than calling the disk slow; from 0.9.1 `pause_all` sets `Store::exiting`, after which the
  tick, `apply` and the tracker reloads (`refresh_trackers`, `reload_refused`) do nothing, and `flush_all` pauses whatever still runs: before, the tick could start a torrent again in the second `session.stop()`
  waits, and its pieces since the last 16 MiB write were lost without a line, in 7 of 11 quits by hand), from librqbit's memory
  (`resume_data`), only when the file says otherwise and memory holds a piece (`flush_plan`), only while the torrent
  is paused (librqbit's own flusher is then sent nothing; any mix of the two writes is a copy of memory, which only
  gains pieces), over the file librqbit holds open (`unpause` keeps that file; a rename over it would take its later
  writes away), a missing one through `put_resume` (a file that is there but cannot be read is left alone); both tried again (0.8.1,
  `RESUME_RETRY_MS`) only while the error may pass (`may_pass`: on Windows access denied, a sharing or lock violation;
  never a missing path, a full disk or a read-only volume, and nothing elsewhere), so a failing disk holds `ops` once. Before it
  the data of every cache file overlapping a piece the write adds (`files_to_sync`, padding
  and empty files skipped; a missing or wrong-length file counts as none had) is made durable (`Snapshot::sync`, `sync_file`: opened as
  it is, inside `<cache>/<hash>` only, write access for Windows' flush, `sync_data`); a sync that fails or a file that is
  missing writes no bitfield (stale is safe). Without it a power cut just after the write could leave a claimed piece
  of zeros, which librqbit 9.1's sample check passes (it counts only a piece it cannot read). A failed sync or write is
  one line, numbers only (0.8.1). A temporary run (`--no-cache`) writes none at exit. Not excluded: a 16 MiB write librqbit queued just before a pause landing after
  the bridge's, which puts the file back to what 0.8.0 left (no API to wait for librqbit's flusher). A hard kill or
  crash mid-download can still lose up to 16 MiB of piece bookkeeping per torrent (refetched). librqbit's own 16 MiB
  writes do not sync the data first, so a power cut or OS crash within the OS's write-back window after one of those
  can still leave a piece claimed without its data (served as verified until a full check); that predates 0.8.1.
  Closing the console window on Windows ends the process about 5 s after the close: a busy exit can be cut part way
  (the file only older).
  Run by hand on Windows (Sintel, a debug bridge, 600 KB/s): a pause then a quit kept all ~40 MB where 0.8.0 kept
  16 of ~32; a quit mid-download kept all where 0.8.0 lost ~14 MB; a pause then a hard kill kept all. Against a real
  session (Linux in CI only): 4 MiB fetched and unwritten while running, written once paused, over the same file.
  With the sync, a pause still wrote the file within 0.1 s of `/state` saying paused (0.0-1.2 s without it, 100 ms
  polling), and a quit then a restart still lost nothing (0.8.1, before the saves left `ops`). Never run: a real power cut, the exit giving up on `ops` or on
  the disk, a failed sync or write, a missing file at a pause, closing the console window mid-exit. A stored info dict that
  is torn or another torrent's is refused before librqbit sees it (`info_usable`) and written again by the next add (0.8.0).
* Saves after a pause (0.9.1, `store/saves.rs`): 0.9.0 synced the data under the tick's `ops`, so on a busy disk every
  play, mode change and add waited for it (one fsync took up to 16 s). Now `pause` only starts a task (`save_later`),
  and `save` takes a snapshot of the bitfield (`Snapshot`), syncs the data without `ops`, then takes `ops`, looks
  again (`Saves::wanted`: the same handle in the session, still paused, not paused again since, no exit under way) and
  writes that snapshot, never newer pieces; otherwise nothing (the file is only older). The write stays under `ops`:
  outside it a take-out could put back a file with fewer pieces (a keep move) between the look and the write, which
  would claim them again. The bitfield file's own fsync runs after `ops` is let go, through the open file: it only
  makes durable what is there. `write` reads the file again and writes nothing if it lost pieces whose data was not
  synced. At most `SAVES_AT_ONCE` (2) torrents at a time, one task per torrent: a pause during its save makes it go
  round again, and a resume, a take-out or an eviction ends its sync between two files. The exit (`flush_all`) closes
  the saves once it has `ops` and writes every torrent itself; one whose sync is under way is written as soon as that
  sync ends (its lock, `sync_lock`, waited for in a blocking task, so also after the 3 s while the runtime's 10 s
  shutdown lasts), beside the others. A failure is said only of a torrent still paused. A file being synced can be
  renamed, linked, deleted and opened for writing, and its directory removed, but on Windows (NTFS, measured) each of
  these waits for the sync to end, as does closing a handle that wrote, up to 28 s for a few hundred fresh MB; reads
  and writes through a handle already open do not. So what only needs its files free leaves a torrent alone while its
  save is under way (`Saves::begun`): a load of one out of the session, an eviction (the torrent keeps its turn and
  its bytes count as freed, `CacheItem::saving`, so no newer one goes in its place and the cache is over its limit
  until the tick after), a drop, a forget, an add, a kept file back to the cache. One whose save is only queued has no
  file open and loses nothing by these: they go ahead at once. What takes a torrent out to load it again leaves it
  alone while its save is queued too (`Saves::busy`): its pieces are not known to be on disk yet, and taking it out
  would fetch up to 16 MiB again, or check every piece when it has no resume file. So tracker upkeep (`leave`, woken
  when a save ends), the counter reload, keep moves and commits, and a lease's or a mode's start that needs a reload
  come in a later tick. A request waits for the save without `ops`, 30 s at most (`ops_clear`, `SAVE_WAIT`), then
  takes `ops` and goes on, holding it for the disk if the sync still runs; a play that only goes on from the pause
  never waits. The save a start waits for goes before the queued ones, in a place of its own if both are taken
  (`Saves::hurry`, `first`: one more sync at once), so neither a stop all nor two syncs that never end hold it up. A
  paused torrent taken out keeps only the pieces known to be on disk (`Saves::durable`: its older resume file and what
  its save synced, also after a save that failed), the rest is fetched again; with no resume file and nothing synced,
  or a resume file that is there but cannot be read, its data is checked in full. A running one's take-out (the
  counter reload, a keep move) still keeps all of memory, pieces not synced yet included, as before 0.9.1: otherwise
  each would fetch up to 16 MiB again. A sync over 60 s is said once in the log. (On a volume without POSIX deletes,
  exFAT, an eviction during a sync can leave that file, and a load right after a take-out during the bitfield's fsync
  can fail and be tried again by the tick). Costs: a crash within a slow sync loses what 0.9.0 had saved by then
  (refetched); a torrent resumed while one of its files is synced may wait for the disk on its own writes, as any
  program's would. Against the whole `App` over a real session (`test_app`, Linux in CI only): an eviction whose
  oldest torrent is being synced, a drop beside another request. Never run on a busy disk by hand.
* Index saves (0.9.1, `store/index_file.rs`): before it every save of index.json (a clone, a write, an fsync) ran
  under `ops` on a runtime thread. Now `IndexFile::write` is the only writer, on a blocking thread: it holds
  `writing`, takes the snapshot then (so the newest state always wins and saves asked for meanwhile become one),
  writes the temp file, syncs, renames; a failure leaves the index dirty (`marked` counts the changes, `saved` what is
  on disk) for the next save, at the latest the next tick's. Nothing waits for one under `ops`. `save_soon` waits for
  nothing (the tick, `reconcile`, `pause_all`, a file landed in the keep directory, someone else's file taken out of
  the part record). `saved().await` returns once every change marked before it is on disk, or after 30 s
  (`ANSWER_WAIT`, one log line); those who wait hold no thread (`IndexFile::on_disk`, a watch channel; at most two
  threads in all, the write under way and the next). A request that changes the index runs through `with_ops_saved`:
  its section under `ops` saves nothing, and the answer waits for the save with `ops` let go, unless the section
  failed or changed nothing. A failed save, or one not done after 30 s, is answered as a good one: the change holds in
  memory and is saved once the disk answers; a crash before that loses it. A copy across volumes waits, in its own
  task and as long as it takes unless it is stopped, for the index that records its part before it makes the part; a
  save that fails there is a failed move. `land` does not wait: the file has moved by then, so a crash before the
  index names it costs the same either way (its data fetched again, the copy in the keep directory left under a name
  no one knows); but on a slow disk that can now be every file of a batch whose save has not ended, where it was one.
  A file never lands under a name the index in memory or on disk has for another file (`Store::kept_names`, kept over a
  save under way or failed; nothing waits): after a crash an old entry whose file is gone finds nothing there rather
  than another torrent's file to play or delete. `kept_path` takes only a file of the entry's length: one the owner
  replaced by another of a different length counts as gone at the next start, and stays in the keep directory.
  The exit starts its save at `pause_all` and waits for it last (`save_at_exit`, 3 s; then the runtime's 10 s
  shutdown); a restart stops a write left over from that before the new process runs (`IndexFile::stop`, never between
  a write's look and its rename). An add and `POST /t?trackers=1` only mark the index, as before: the tick saves it.
  Pinned by a scan (`the_index_is_saved_without_ops`).
* Keep moves (0.8.0): a torrent's finished keep files leave the cache together (`move_to_keep`): taken out once keeping its
  pieces, which files and names decided by `plan_keep` (backoff, an unsafe place, no free name: each skipped alone; no
  name given twice in a batch, also not two differing only in case), then the files moved one per blocking task under
  `ops`, and as each lands its pieces cleared (`clear_file_pieces`, the ones a neighbour shares too, so that neighbour lacks
  at most 2 pieces until fetched again), it is marked kept, the index saved and the pieces left written to its `.bitv`, so
  a quit or an update part way loses neither; then loaded again from what is left: a sample check, not a check of every
  piece once per kept file. The pieces left are written to the `.bitv` right after the take-out too. librqbit makes an
  empty file in the cache for a kept file at every load (`fs.rs` `init`), its shadow; from 0.8.1 `take_out` removes it once
  the torrent left the session (`drop_shadows`, the decisions in `shadow_paths`: nothing while librqbit still holds it,
  for a torrent outside `<cache>/<hash>` or an index listing other files), only for a file the index says is kept whose
  kept copy is a regular file of exactly its length (`kept_copy_ok`, not through a link), named by the torrent's own
  file list inside `<cache>/<hash>`, never one whose name, case folded, is a file's that is not kept, removed only if a
  regular file (`remove_if_file`), and only when none of its pieces is among the
  pieces taken (`shadows`: a piece it shares with a neighbour holds part of that neighbour's verified data, and a claimed
  piece librqbit cannot read at its sample check costs a check of every piece; a discard keeps none). The next load
  makes it again, so a flush (`files_to_sync`) never finds it missing: flushes run only on a loaded torrent. Nothing in the keep
  directory is ever replaced: a move on one volume is a hard link, and a copy across volumes is written to
  `.<name>.mote-part` beside its place (`keep_part_path`), a file the copy creates itself (`copy_new`: one already there is
  left alone and the move waits), then hard-linked into place when whole (`put_without_replacing`, `final_step`,
  `place_part`). Without hard links (FAT, exFAT, some shares) it is renamed only into a place found free; a file made in
  that instant is replaced (not caught: no portable no-replace rename). A copy back into the cache goes straight to its
  place. From 0.8.1 a copy across volumes runs outside `ops`: the batch's take-out finds it (`keep_first` answers
  another volume; `keep_batch`; the info dict's piece hashes are read only then), the torrent is loaded again and the
  batch's copies start (`start_copies_by`: each prepared, `prepare_copy`: refused while another copy, running or of this
  batch, writes to that place or part, any case, so a part another copy owns is never taken for a leftover; its part
  recorded; then each given its task, `spawn_copy`, which first waits for the index with the batch's parts to be on disk,
  one save for all of them; a save that fails ends them with nothing made, a failed move, and settling them takes their
  records out again). Each then waits for one of 2 copy slots
  (`COPIES_AT_ONCE`; stopped meanwhile it ends at once, within 100 ms, and makes nothing), then runs `copy_part` in a
  blocking task nothing waits for: the part is made (`create_new`) before the source is opened, so a failure removes only
  a part this copy made (`Copied::created`); `copy_checked` looks at a stop flag between 1 MiB blocks, hashes every whole
  piece inside the file as it reads and compares it with the info dict's (`PieceCheck`; a piece shared with a neighbour
  is left to the bitfield), and syncs the part once whole (`sync_part`). So plays, pauses, the tick and the exit flush no longer wait behind it, and
  a play of the file reads the cache copy, which stays whole and verified until the commit. Any other batch counts a
  place a copy writes to as taken (`copy_places`, case folded), and no batch of a torrent runs while one of its copies
  runs or waits. Each tick (`settle_copies`, under `ops`, after `load_unloaded`) settles only the torrents whose copies
  have all ended (`due`, `take_ended`: nothing waits on a running copy, and a running one holds its torrent's others),
  each decided again (`decide`, its stat calls in a blocking task, then `commit_ready`, a table): stopped or the file no
  longer `keep` and unkept: the part goes; the copy failed (a piece that did not match included), a piece of the file not
  in the bitfield, the cache file's length or change time not as at the start (or not the file's length,
  `source_matches`), the part not recorded, not a regular file of that length or not as the copy left it
  (`part_matches`: its length and change time at the end), or its place taken: the part goes (only a part this copy made; a
  record it added for a part it never made goes too) and the file waits for its backoff; the torrent not loaded (checking
  included, `now_of`) or read: it waits. A Place needs the torrent loaded and unread, as every other copy of it does, so a
  torrent's copies are placed together or wait together: `place_copies` takes the torrent out once, compares each part's
  bytes outside its whole pieces (each end under one piece, the whole file when it holds none) with the cache file, now
  verified by the bitfield (`ends_match`; a difference drops that part, tried again), links each part into place, makes it durable (`sync_placed`; on Unix the directory too) and only then removes the cache
  copy (`finish_copy_by`), keeps each (`land`, as a move on one volume), and loads it again: a piece a file shares with
  its neighbour is cleared once, after both. A file being copied is not moved again (`Store::copying`), its torrent is
  not evicted (`evict_pinned`), a drop of its data (forget, drop, eviction) and a mode change away from keep only tell
  its copies to stop (`cancel_copies`, no wait: the drop goes ahead), and the exit stops every copy before it pauses
  (`stop_copies`; the runtime's shutdown waits up to 10 s for their blocking tasks). A stopped copy's commit never
  passes; one still waiting for a slot ends at once and makes nothing, one copying ends at its next block, removing the
  part it made, and the tick then drops it; until its task ends it stays,
  pinning its torrent, recording its part and keeping a re-added torrent's files from a new batch, and it reads only
  its cache file and writes only its part. A copy task that never ended (a hung disk) keeps all three for the run; a
  part left so, already whole, or cut off by a hard kill stays recorded for the start sweep. Pinned by a source scan
  (`a_keep_copy_runs_outside_ops_and_is_settled_under_it`). Costs: a batch whose files all cross volumes takes the
  torrent out and loads it once only to learn that, and the commit takes it out once more (two sample checks); a copy
  waiting for its commit while the torrent is read keeps its part until nobody reads it, and holds its torrent's other
  copies too; a batch that moved one file on the same volume and copies another (a hard link failing for that one file)
  clears their shared piece at the move, so the copy's commit then finds a piece missing and drops it: the whole file is
  copied again after its backoff, once that piece was fetched again. A copy that copied nothing for 5 minutes
  (`COPY_STALL`, a hung disk or share) is said once in the log (`stalled_copies`, hash, index and byte counts only); `/t`
  and `/state` say `copying` per file while one is under way or waits for its commit (the page says "copying to the keep folder · plays from the cache" for such a kept file, `keptPlace` in `cache.js`). On a
  network share (SMB) a file's change time may be set when it is closed rather than when written: a part's change time
  read at the end of its copy could then differ at the commit (`part_matches`) and drop every copy to that share, each
  tried again; never tried.
  Unit-tested on every system with real copies held part way by a seam (`between`) in a test-sized block (4 KiB): two
  copies to one place, a running copy holding its torrent's others and the settle of another torrent waiting on none, a
  stop and a forget mid-copy, a dropped and a refused part, both of a torrent's copies placed in one take-out with their
  shared piece cleared once, the order link, sync, remove, the piece check, and the 2 copy slots. Against a real librqbit
  session (Linux in CI only, never run on Windows): both files of a torrent sharing a piece, copied beside a read
  through librqbit, a second batch moving nothing meanwhile, a read and an unloaded torrent delaying the commit, and both
  landing in one take-out, neither dropped. A part (made only by a copy across volumes) is recorded once in the index (`Index::parts`) before its copy starts,
  and leaves the record only once it is known gone, or when the copy step itself found a file of that name it did not
  make (`Copied::refused`, saved at once; a place taken meanwhile is no such refusal: that part is the bridge's own); a recorded part
  still there that no copy owns is the bridge's own leftover and is removed before the next copy to it (`copy_part`). Once the
  bridge listens and before the first tick, the start removes the recorded ones a quit or crash left (`sweep_record`:
  inside the keep directory, named as the bridge names them, never a kept file's place; a failed removal stays recorded,
  and a recorded part outside the current keep directory stays recorded and untouched). No folder is listed, and a file
  the bridge did not record is never touched. A crash between the hard link and removing the cache copy of a move on one
  volume leaves a second name for the same data in the cache; the next move uses `name (1)`. A 0.7.5 bridge reading this
  index drops `parts` on its next save. Two bridges sharing one keep directory are not supported. A move task that died counts by
  which side is on disk (`moved_file`). A move or a commit whose cache copy could not be removed takes the placed
  copy away again; when that removal fails too, the placed copy stays in the keep directory, not kept, beside the cache
  copy, and the next try uses `name (1)` (not cleaned up). A file that could not be moved is tried again after
  a backoff (`ErrorRetry`, keyed `<hash>/<file>`). A play that waited for `ops` while a move or a commit ran reads the
  index again and serves the keep copy. Moving a kept file back (`move_from_keep`) still checks the torrent in full (the keep directory is
  the user's), its kept pieces dropped first (`forget_pieces`). Against a real librqbit session (Linux in CI only): a file
  moved away with its pieces cleared resumes from them, with them left set is checked in full, and moved back after
  `forget_pieces` is found by that full check. The use sites of the fixed decisions (`info_usable`, `reload_when`,
  `start_after_reload`) and the one `unpause` are pinned by source scans (`the_fixed_decisions_are_the_ones_used`,
  `only_a_paused_handle_is_unpaused`), the decisions themselves by behaviour. Never run: a real keep of a finished file in
  a running bridge, a season pack, a quit part way through a batch or a copy, a keep folder on FAT/exFAT or a network
  share, a copy across real volumes (0.8.1's included), a full keep disk.
* **Room on the disks** (0.9.1, `space.rs`, `/state` `cache.free` / `keepFree` / `keepSameVolume`): a dead or sleeping disk must
  delay nothing, so the disk is asked only in a thread of its own (not `spawn_blocking`: a runtime waits for those when it
  ends), one a directory, never with a lock held; the routes copy what the last read found, `null` when unknown or 90 s old.
  `keepSameVolume` compares the volume only: a keep is a move there, on FAT too. Only what does not exist is looked for
  one directory up (`existing`): a junction or link whose disk is gone is unknown, not on its parent's disk.
  Run: the real disk of a Windows computer (one volume), a junction that leads nowhere, a hanging disk as a fake. Never run: two volumes, a FAT disk, a
  network share, a quota, macOS and Linux outside CI.
* A pause of a `warm`/`keep` file is answered once it holds in memory; if the index cannot be written it is
  tried again every 2 s and logged, so a bridge that stops while the disk is full can forget it.
* Deferred to 0.8.1 (found by the review before 0.8.0): the reload path (`put_resume`'s rename of `<hash>.bitv.new`
  over `<hash>.bitv`) worked on NTFS in a hand run before 0.8.1, which tries it again after 50, 100, 200 and 400 ms
  (`RESUME_RETRY_MS`; 0.8.0 waited 50 ms twice). On a volume without POSIX rename semantics (exFAT, some shares) it may
  leave a torrent out of the session for 30 s. A tracker upkeep pass holds `ops` for its
  whole length (a keep copy across volumes no longer does from 0.8.1, "Keep moves" above).

## The engine: start-up, peers, the patched librqbit, hot start

* Start-up safety (0.8.0): librqbit gets 64 blocking permits (`runtime_worker_threads`, default 8) and checks 2 torrents
  at once (`concurrent_init_limit`, default 3); the bridge opens at most 24 reads through librqbit (players, renderers)
  plus 8 peeks, the next answered `503` `x-mote-status: busy` (the page says so for a player, and reads a peek later);
  a read waiting 10 minutes with no bytes for a file no lease names is ended. A session list librqbit cannot start from
  is set aside alone (`session.json.unusable-<time>`), the `<hash>.bitv` bitfields stay; a moved cache directory is still
  checked in full (its bitfields describe the old place, and a part-copied cache can pass a sample check). Unit-tested: the options and the permit budget (a compile-time check), the slots and the 503,
  the stall rules with paused time, the set-aside plan, and `start_with` in a temp dir with a fake start. Against a real
  librqbit session (Linux in CI only: never on Windows, the firewall; CI runs no test on macOS): a torn `session.json` set aside and a
  torrent added again resuming from its bitfield; `take_out` with each `Resume` and each finisher (a load resuming from
  the kept pieces, a park then a later load resuming, a failed load leaving its `.bitv` for the next load and a discard
  leaving none). Never run: a real bridge with a torn session list, a power cut,
  24 players at once, a real stuck read, starved piece writes before or after the change (the
  starvation itself was read from librqbit's code, never reproduced). A TV's read counts as a page in touch
  while it waits for bytes (`streams::Waits`, `App.tv_waits`; up to 0.9.2 one that asked again 90 s after the
  last sign of life waited for a file nothing fetched; tested in process, never with a real TV).
  A read with no lease (an older page, a renderer)
  ends after 10 minutes without data, even when its player is still waiting for peers; an abandoned read of a file a
  live lease names keeps its slot until that lease ends.
* Peer connections (0.8.0): `session_options` gives librqbit a 4 s connect timeout (`peer_opts`, its default 10 s; the
  handshake after it keeps 10 s; TCP only, no proxy) and 250 peers per torrent without a `peerLimit` (`PEERS_DEFAULT`,
  librqbit's 128), for faster starts: a dead peer is given up sooner and more are tried at once. Each peer is asked for at
  most 32 chunks at once (`REQUEST_WINDOW`, 512 KiB; librqbit's default 128, 2 MiB): a player's next piece goes to the
  next peer that asks and comes after the chunks already asked of it, so with 128 the piece a read waited on queued
  behind up to 2 MiB at one peer's rate (measured below, "One piece holding a player"). The window caps one peer at
  32 x 16 KiB a round trip (about 2.6 MB/s at 200 ms), for every torrent, so a torrent with few fast distant seeds may
  fetch slower than before; fast seeds and torrents of 2-16 MiB pieces were never measured, and there is no setting. librqbit's limit counts
  connecting and connected peers per running torrent, each one socket. And every torrent in librqbit's session, paused
  and restored ones too, holds one descriptor per (non-padding) file for its whole life (read in librqbit 9.1:
  `Session::add_torrent` calls `create_and_init` on every add, `storage/filesystem/fs.rs` `init` opens every file,
  `OpenedFile` keeps it, `TorrentStatePaused` keeps `files`). So on Unix the bridge raises the soft open-file limit once
  before the session starts (`raise_nofile`: librqbit's `try_increase_nofile_limit`, up to the hard limit and macOS's
  per-process maximum; if that fails, the soft limit as it stands, read with `getrlimit`, else 256 assumed: `open_files`;
  2^31 and over counts as no limit) and `peer_limit` holds the peers to (limit - 128 - the files of every torrent in the
  index, `library_files`) / 6 running torrents (`FD_TORRENTS`: 4, and from 0.8.1 the 2 hot starts beside them,
  `MAX_PREROLL_TORRENTS`), never under 32; an explicit setting is held to that too, and without one
  a limit that binds gives at most librqbit's old 128 (so a hard limit of 1024 gives 128, as before 0.8.0, not 149). The
  `Files:` start line says the limit, when it cut the peers and, at the floor because of the library, how many files the
  library holds (numbers only); a failed raise is a WARN. `/bridge` says the number in effect (`running.peerLimitInEffect`)
  and the page's empty field shows it (`default (128)`). The 6 is a budget, not a rule: nothing stops a seventh torrent
  running (librqbit 9.1 has no limit per session and takes the peer limit only at start), so under a low hard limit seven
  busy torrents can still reach EMFILE; where the hard limit is far higher (most Linux and macOS systems) the raise leaves
  250 with room to spare. The index count is an upper bound (librqbit holds only the torrents loaded in its session) and is
  taken once at start: a library that grows in this run is not counted until the next. Programs the bridge starts (the
  browser opener, its own restart) inherit the raised soft limit. Windows has no such limit and no call.
  Housekeeping writes a `Peers:` line (`peers_line`: 15 s after a torrent starts
  running, then every 5 minutes, only when connects were tried since; at most one a minute for starts close together):
  numbers summed over the running torrents and the session's connect counts, never a hash, name, path or address, timed
  by the bridge's monotonic clock; `/bridge`'s `traffic` carries `connecting` and `connects` from the same reading
  (`peers::sample`, atomic loads outside `ops`, summed by `tally`; `traffic_json`). Unit-tested: the limit table (library
  files, no-limit values), what a failed raise falls back to, the options, the `Files:` line, the line's rules and that it
  names nothing, `tally`, `traffic_json`, `running_json`. Not covered by tests: the raise and the `getrlimit` read
  themselves (they would change or read the test process; macOS, Linux and Android in CI only compile them), `sample`'s
  reads from librqbit (needs a session). Never run: a real swarm with 4 s and 250 (time to first peer before and after),
  a real open-file limit on macOS, Linux or Termux (their defaults, 256 and 1024, are from memory), EMFILE, a real
  `Peers:` line. A torrent that starts while another stops within the same 2 s is not seen as a start.
* One piece holding a player (0.9.2: a patched librqbit; `stuck.rs` and `note_held` in `store/mod.rs` only say it).
  **The bridge builds against a fork**: `[patch.crates-io]` in `bridge/Cargo.toml` takes librqbit from
  https://github.com/JaminB/rqbit at one full commit on its branch `mote-helpers` (tag `mote-helpers-8`): upstream commit
  `4309d38769ef93f6ee4f01a1ab147009a197fa8f`, which crates.io's 9.1.0 was built from, plus the patch's own commits under
  `crates/librqbit/src` (on Android the session's HTTP client brings Mozilla's roots, `mozilla_roots.rs`,
  since the platform verifier panics there without Java). In the fork the file regex, uTP, UPnP port forwarding and the
  block and allow lists are features (`file-regex`, `utp`, `upnp`, `blocklist`), on by default there and all left out
  here: together 1.2 MB of the Windows program. For them the patch also touches three `Cargo.toml` files, librqbit's own
  and those of the fork's two programs, which name the four. librqbit refuses an option whose feature is not built with an error
  that names both, never in silence. `utp_opts` can then only be `None`.
  Cargo then takes librqbit's 9 sibling crates (bencode, buffers, clone-to-owned, core, dht,
  lsd, peer-protocol, sha1-wrapper, tracker-comms; all 9.1.0) from that commit too, since they are path
  dependencies in that workspace. A second line of the patch takes `librqbit-dualstack-sockets`, which makes every socket
  of the engine, from the same commit: with it the engine has a way out that can be shut (`WayOut`, for the gate in
  `egress/`), and then sends nothing. `Cargo.lock` records the commit for those 11 instead of a
  checksum, so the branch must never be rewritten or deleted: a new patch is new commits and a new `rev`. Every build
  that has not got that commit in cargo's own cache fetches it from the fork (CI and the release builds too), and there
  is no fallback: with the fork gone, private or unreachable, the bridge does not build. The fork and the crates from it
  are Apache-2.0 (`README.md` says so). Stock librqbit has no `inflight_holder`, `set_local_peer` or `local_peer_bytes`, so a bridge without the patch does not
  compile. Drop the patch when a published librqbit has it.
  Why: stock librqbit 9.1 gives a piece to the first peer that asks and to nobody else until it has been in flight ten
  times the asking peer's own mean piece time (three times, once that peer can reserve no other piece), with no
  deadline, and a choke mid-piece leaves it where it is; seen on a live bridge, a read at the play head waited 70 s and
  more on one piece while dozens of later ones arrived. What the patch does (read at the pinned commit; its
  `MOTE-CHANGES.md` lists the files): while a stream's read waits on a piece (a player's, and a peek's too: the page's
  reads of a file's head get helpers, which is not measured beside a playing file; a kept file is read from disk and a
  pre-roll's stream is never read, so neither waits), other peers that have it help fetch its chunks, at most 6 at a
  time (`MAX_HELPERS`). The first peer walks them from the front, helpers backward, each from another part of the piece,
  each chunk asked of one peer; then a second pass asks again for every chunk still missing, whoever was asked for it,
  so some data arrives twice. The 6 are the places, not the requests: a helper that delivered nothing of the piece for 3
  s (`HELPER_IDLE`), or one three times slower than the peer that asks, gives its place up, and what it was asked may
  still come, so more than 6 can have requests out. A peer that joins when it looks for work keeps its other requests;
  one busy with a piece of its own switches to the waited piece between chunks, and its open requests for its own pieces
  nobody waits on are cancelled and asked again later. When a piece completes, everybody's open requests for it are
  cancelled. A piece that was helped and that nobody waits on any more is walked again, by one of its own peers at a
  time, after 3 s without a chunk. Requests a choke dropped are asked again. A peer that takes over a piece nobody
  helped with fetches all of it itself, so a failed hash blames the right peer. A piece being hashed is never handed out
  or written again, and goes back in the queue when its check gives no verdict. A piece several peers wrote that fails
  its hash drops nobody and is fetched from one peer until it completes: a peer that sends bad data for such a piece is
  not identified. With no read waiting, no helper joins a piece.
  **What it costs:** chunks fetched twice. With only two peers a whole file takes longer while someone watches: 16 % in
  one local run, 13 to 41 % simulated; with 7 peers the local run was no slower and the simulated ones stayed within 4 %
  for pieces of 1 MiB and more.
  So the bridge's own kick of 0.8.0 to 0.9.1 (`unstick`, `requeue`: deselect and reselect the file after 12 s) is gone: it threw away the received
  chunks of the file's other in-flight pieces to hand the slow one to another single peer. A file's selection now changes
  only in `apply_as` (scan). What stays: the page's loader says "waiting for one piece" once a read waited 12 s
  (`HOLD_SECS`, `PIECE_WAIT` in `stages.js`) while data still arrives (`serving` `waited`, `bufferStep`), from `Activity`'s
  open waits (players' reads only, no peeks; one entry per read, not one mark per file: librqbit wakes a waiting stream only when its own piece
  completes, so a waiting read is not polled again and could not mark its place again after another read's bytes). And the
  tick writes one `Held:` line a torrent a minute at most while such a read's piece is in flight: the piece's number, the
  read's wait, how long the piece has been in flight (whoever had it since) and how many other peers are asked for chunks
  it still misses (librqbit's `helping`, which may pass 6, not `walkers`, mostly empty); never an address (`in_flight` alone reads librqbit's answer and returns two numbers, scan). No line when no peer has
  the piece in flight (a dead swarm).
  `REQUEST_WINDOW` stays 32 (every run below used it): what a peer is already sending still comes before a waited piece's
  chunks. It has a cost with the patch, in the last figures below; no other number was measured with it.
  librqbit's per-file counter (`file_progress`) can count a piece twice: in a real swarm (stock librqbit, 0.8.0 before its
  fix, the default request window) it ran one piece ahead of the bitfield, reached the file's length with the piece a
  player waited on still missing, and the bridge took the file for complete, deselected it and paused the torrent: the
  read waited for ever. The patch closes the one way that was read in librqbit's code (a piece handed out again while it
  is hashed, then completed twice); that this was the way it happened was never proven. So the bridge still never takes
  that counter for a file's bytes: those are the file's pieces in the bitfield (`cache::file_have`, `file_bytes`, `/events`
  `files` too), pinned by a scan. And `recount` stays as a guard: librqbit skips a file whose counter reached its length
  when it hands out queued pieces, and a pause does not reset the counter, so the tick loads a live torrent again, its
  pieces kept, when a file it fetches has a counter at or past its length with pieces missing (`cache::counter_ran_ahead`,
  the one place it reads the counter, `file_counter`) and nobody reads the torrent, at most once a torrent in 10 minutes
  (`counter_reload_due`, a table), with its info dict whole; one `Counter:` line, numbers only. Never seen firing.
  Unit-tested: the line's rules and words, which reads count, the piece under a read (of a file not at offset 0 too),
  `Tracked`'s waits with two reads, and source scans (where the selection changes, that the line reads no address, the
  bitfield rule). Against real librqbit sessions (Linux in CI only): a slow seed holds the piece a read waits on, a fast
  one joins, and the read has its bytes within 10 s; with stock librqbit it does not. The patch's own tests are in the
  fork.
  **Measured with the kick, before the patch (2026-12-24, Windows, the Sintel torrent, a 129 MB file of 128 KiB pieces
  read at 1 MB/s, 40-60 peers):** the longest wait on one piece was 18, 25, 43 and 72 s and once for ever with librqbit's
  window of 128, 7-37 s with 32 (9 runs), 4-16 s with 16 (3 runs); the kick fired 6 times and neither clearly helped nor
  was seen to harm.
  **Measured with the patch (2026-12-26, Windows, real swarms, a debug bridge with fresh folders), on the fork's earlier
  commit f9326a9, not on the pinned one:** no real swarm was run on the pinned commit, which adds the last review's
  fixes (a stolen piece fetched whole, who is blamed for a chunk). Four torrents at once on one line, one read each from
  byte 0, up to 64 MiB or 300 s; medians of 3 runs of stock librqbit with the kick on and of 4 runs of the patch without
  it, seconds. "Hold" is the longest time without a byte while the torrent fetched at more than twice the rate the video
  needs; "stall" the same at any rate, the wait for the first byte included; "twice" what arrived twice, % (medians of
  the runs' own figures).

  | torrent | build | first byte | hold | stall | first 64 MiB | reached it | twice |
  |---|---|---|---|---|---|---|---|
  | film, 2 MiB pieces | stock | 101.7 | 54.2 | 140.6 | 295.2 | 2 of 3 | 32 |
  | | patched | 9.2 | 14.0 | 15.2 | 146.2 | 4 of 4 | 45 |
  | film, 4 MiB, 5-15 peers | stock | 227.0 | 40.2 | 225.9 | never | 1 of 3 | 53 |
  | | patched | 29.7 | 7.0 | 87.4 | never | 2 of 4 | 37 |
  | film, 4 MiB, 53-133 peers | stock | 196.5 | 144.3 | 249.6 | never | 0 of 3 | 59 |
  | | patched | 14.2 | 16.1 | 26.1 | 185.8 | 4 of 4 | 63 |
  | Sintel, 128 KiB | stock | 3.9 | 22.8 | 45.3 | 184.7 | 3 of 3 | 14 |
  | | patched | 1.3 | 3.0 | 7.2 | 77.5 | 4 of 4 | 3 |

  No failed hash in either. Do not trust the absolute seconds: only 1 of the 12 stock runs and 4 of the 16 patched ones
  were free of other builds, disk stalls and Wi-Fi drops. For the three films the gap in stalls is large in every round; on
  Sintel, a healthy swarm, stock was fastest in round 1. Limits: single holds still reached 22 s on the films, and the
  thin swarm still stalled for 50 to 121 s. Never run with the patch: macOS, Linux or Android in a real swarm, the page
  (its words, a player's own reads and seeks), more than one reader of a torrent, a real `Held:` line.
  Known gap, which a second Mote as a source will build on: the patch treats another Mote like any other peer, one more
  helper for a waited piece, and knows nothing of what it holds or how fast it is.
* **The peers one by one** (0.9.1, `/events` `swarm`, `peers::swarm`): only for a torrent a viewing lease watches, so loaded
  torrents cost nothing. A peer is told as a number: a hash of info-hash and address keyed by `App.peer_ids`, made once a
  run and never written, sent or logged. Never add an address, port, client name or peer id to it. `n`, `p` and `q` leave
  out librqbit's local peer (`LOCAL_PEER`, the lenders); its bytes used are `mote`. Above 256 live
  peers those whose bytes grew since that stream's last message (`Told`) go first, else the senders could be cut. One
  snapshot of the torrent's peers a second for each open page; with over 4096 addresses seen, of the live ones only. `lender_bytes` is checked against librqbit
  (`relay_proof_*`); never run against a real swarm.
* Incoming connections (0.8.0, setting `incoming`, off by default, `peerPort` 6684, both at start; `listen_opts`,
  `port_free`, `port_clash` / `save_clash`, the fallback in `start_with`, only for librqbit's own listener error,
  `is_listen_error`; any other failure keeps the listener through the DHT and session-list retries): unit-tested (the
  settings, the listener options, the clash, the probe against a port held on 127.0.0.1, the fallback order, the
  open-file reserve, `/bridge`'s `incoming` and the page's words; source scans pin that only `listen_opts` makes the
  listener, TCP only, no UPnP, and the start-time clash check, the probe's 5 tries after a restart, `incoming.on` from
  the running value and the scan's `reached`)
  and, on Linux in CI, a real session bound to 127.0.0.1 (an unknown info-hash gets no answer; a held port starts
  outbound only with the session list kept). Never run on a real network: no peer has ever connected in, a router or
  VPN forwarded port was never tried, and the Windows firewall prompt was not seen (a refused prompt leaves `listening`
  true and the port dead; the bridge cannot tell). The probe is a pre-check so a busy port is reported plainly;
  librqbit's own bind failing after it still falls back. TCP only: librqbit's uTP socket stops for good on Windows after one ICMP port unreachable
  (librqbit-utp 0.7.0 `socket.rs:369`), so it is not opened, and since 0.10.2 not in the program. A host that knows a running torrent's hash can hold its
  free peer slots (librqbit has no per-address limit). A VPN that forwards to a different local port is not supported.
  A machine with IPv6 turned off may fail the `[::]` bind; that run is then outbound only. Our extended handshake
  carries no listen port, so peers cannot pass this address on through PEX; it is found through trackers, the DHT and
  local discovery only. An incoming peer's extended handshake can name an address librqbit may later dial (like
  PEX and tracker peer addresses, unfiltered). `peers` counts live peers whose own counter says they connected in, and `reached` latches on
  any peer of a running torrent with that counter, gone ones too (`count_incoming`), read only while listening, every
  peer state only until `reached` and live peers after (`peers::scan`): librqbit never forgets an incoming peer's
  address while its torrent runs (no cap), so a host connecting again and again from new ports grows memory until that
  torrent pauses; librqbit's
  counter is per address and also counts an attempt refused while every peer place was taken, so a peer later dialed
  at that very address counts too (rare), and a connection whose torrent stopped before the next 2 s reading is missed.
* Hot start (0.8.0, `viewers` `next`, `store/preroll.rs`): a title's page (a film, a show) names in the lease the
  file play or resume would read (`S.next`, set by `movieView` / `showView`; only items this library holds, only
  while the page is in sight); the bridge keeps that torrent running and holds a stream of its own on the file,
  never read, so librqbit fetches the pieces covering its head (32 MiB, librqbit's fixed stream window) and then
  its tail (2 MiB): whole pieces, so up to 64 MiB more with 16 MiB pieces (`preroll_window`). A resume point is
  pre-rolled from the file's start, not from the resume position. Once both are on disk the stream is let go and
  the torrent pauses (`preroll_at` answers `None`). A torrent holding a pre-roll is not evicted (`evict_pinned`),
  and a pre-roll starts only while the cache, the others starting with it and its window fit under the limit
  (`preroll_fits`), so it never evicts anything; the pick is worked out once per tick (`Store::tick_pick`).
  The page sends `next` only to a bridge reporting 0.8.0 or later (`takesNext`: a 0.7.5 bridge refuses the whole
  lease with an unknown field), asking `GET /bridge` once per connection when it has one to send. Unit-tested:
  the parser, the order, grace and time limit, the caps, the plan (`may_preroll`, `Plan::preroll`, `run` without
  it), the gate (`preroll_allowed`), where the stream is held and when it is let go (`preroll_at`), the window,
  the fit and the eviction pin, the page's lease and body; source scans pin that `preroll.rs` touches no index
  field, read bookkeeping, restart or reload, that an errored torrent is restarted only for the plan without the
  pre-roll, and that every way out lets go of the streams (`take_out`, `drop_from_session`, `forget_runtime`, the
  errored arm, the tick's sweep) and a lease change brings every holder in line. Against two real librqbit sessions on 127.0.0.1
  (Linux in CI only): a held stream on an unselected file brings exactly the head, then the tail, and the file
  stays unselected. The stream is opened twice, the second let go at once (`open_stream`): librqbit 9.1 calls back the
  peers it had let go before it notes the new stream, and its dialler could let go of them again meanwhile, for good on a
  torrent with nothing selected (a pre-roll then got nothing from them, a lending Mote included, until the play).
  Never run: a real swarm, a real bridge with the page (the page's side ran in no browser),
  a torrent not yet loaded in this run (after a restart a stream-mode torrent loads at its first play, so its
  first play is still cold), a file whose pieces never arrive (the stream then stays at the start until the
  lease ends), and how much sooner a play really starts. Not covered by tests: `hold_prerolls` and
  `picked_prerolls` themselves (they need an `App`).
* Stream first and "fetching now": unit-tested, and the panel run in headless Chrome against a fake bridge
  only (1280 and 390 px: rows, pause, stop all, resume all). Never run against a real bridge: holds through
  a restart, a second device's stream holding this page's queue, the peek queue waiting during a film,
  pausing a watched film and resuming it from the theater, and starved warm/keep yielding. A page cached
  from before 0.6 sends no `bg` flag, so its background resolves are not deferred. While a paused stream's
  torrent still runs for another file, an open reader keeps up to 32 MiB of it arriving. Per-file rates are
  estimated from progress. Without the bridge there is no panel; the page defers only its own peek queue.

## Trackers and stream health

* Trackers (`trackers.rs`, decisions in `netguard.rs`): only trackers whose addresses are all public are handed
  to librqbit, checked at add, at a load and at each start-up. The check decides only what librqbit gets in this run
  (`TrackerDecision`, `Seen`): every tracker as given is stored (32 at most, 512 bytes each), whether refused or silent,
  and checked again later, so a failed lookup or a wrong answer never loses one. A start-up pass in which no name
  resolves is tried again (15 s doubling to 5 min), and while names stay silent or refused for a private answer every
  stored tracker is checked every 30 min (`Seen::recheck_due`). A loaded handle is loaded again only for a real reason
  (`trackers::Held::need` over `view`, 0.7.4): a tracker this run refused, or a usable one it lacks (beside the
  trackers: a keep move, and `recount` when librqbit's per-file counter ran ahead of the bitfield, "One piece holding a
  player" above); never because a name was silent
  or unchecked in this run, since loading again deletes librqbit's piece bitfield (`Removed::load` puts it back; without it every piece is hashed) (a
  0.7.3 start that was slow on one name did that to every torrent for about 2 minutes, and plays waited behind it). Where
  and when is one table, `trackers::action` (tested row by row: where, run state, need, other readers; every site asks
  it, pinned by a scan). At
  start-up only a running handle with a refused tracker is (`At::Start`; one still checking its data after a hard
  kill counts as running, `Run::runs`); a paused one is just before it next starts
  (`At::BeforeStart`, `reload_refused`, a stream's too, also one still checking with the paused flag set; only with no
  open reader but the asking request, `readers_besides`; an errored one
  is loaded again instead of started, as every errored one is from 0.8.0; a reload whose load fails gives the caller no
  handle, never the deleted one), and `tracker_upkeep` reloads paused, unread ones at most 4 a pass
  (`pick_reloads`), a running one when it is next paused. No tracker reload is made while the torrent's `<hash>.info`
  is missing (`reload_made`, 0.8.0; before a start one metadata call, so a torn file still gets through there; upkeep reads
  and parses it, `Store::info_ok`, since it may now reload a handle that works, for public trackers): upkeep leaves the handle as it
  is, and a start of one holding a refused tracker answers an error and leaves it paused until the magnet is added again
  (`Made::Refuse`; said in the log once per torrent). The decisions are unit-tested only; a real start-up with a slow
  name and a refused tracker on a restored handle were never run. A load resolves nothing (it runs under `ops`): it uses what the run
  knows (`Seen::plan`) and leaves the rest to `tracker_upkeep`; a stream, a mode change and a resume check what it lacks
  first, outside `ops`, within 3 s (`prepare_load`); resume all does it for every torrent it loads in one pass, 3 s in all
  (`prepare_loads`, `learn_for_loads`). Every check is remembered through one private recorder in `trackers.rs`
  (`record_all`, the time taken before the check; `Seen::record` is private, pinned by a scan). Asks are checked in
  lists of 32 (the cap of one decision), at most 512 a round (`batches`, `MAX_NAMES`), first asked first; the rest go
  back to the front of `tracker_upkeep`'s queue for the next round at once, and the reloads of a pass wait until the
  last round (`refresh_after`) (0.8.0: before, a check of more than 32 at once left the rest never checked, and a load
  with 26 or more unchecked trackers of its own could miss the fallback). Unit-tested with a fake resolver only; a real
  torrent with 33 or more trackers was never run. An index rebuilt from a restored handle stores no public-list tracker, unless the torrent is private (never given one, so all of its handle's are its own). Over the cap of 32, trackers of a usable form go first. A re-add never shortens the stored list (`trackers::merge`), nor does the page's library
  (`libraryTrackers`, 32). The page gives back, once a torrent per visit, trackers its library holds that a 0.7.3
  bridge's stored magnet lacks (`trackersToRestore`, `POST /t?trackers=1`, which loads nothing); a bridge before 0.7.3
  dropped them for good. Unit-tested only: the login start with no network, the later passes, the reload and the page
  giving trackers back were never run against a real bridge. The stored list is the owner's: every answer's `magnet`,
  the guest and pair lists, the page's share link and its share dialog's copy carry only shareable trackers
  (`tracker_shareable`, `ListTorrent::from_entry`, `shareTrackers`: no credentials, query, fragment or passkey path, no
  private or local address or name, no key-like host label; both are tested against one table,
  `bridge/testdata/shareable-trackers.json`, so they agree; a key-like label is judged by its shape only, so a passkey
  subdomain of 12 to 15 characters with one short digit run, 8-16% of random ones, is shared); `original` goes only to the owner's page. Torrents from a plugin carry no trackers of their own
  (`reduceMagnet` keeps only `KNOWN_TRACKERS` entries, spelt exactly). The bridge announces every torrent that is not
  private to its own usable trackers and, beside them, the first 12 usable entries of a public list (the union,
  0.8.0, `trackers::with_fallback`, `PUBLIC_PER_TORRENT`; before, the list only when none of its own was usable): the
  list is `trackers::FALLBACK` (the UDP entries of `KNOWN_TRACKERS` less the four whose names did not resolve when probed
  on 2026-12-23, `FALLBACK_SKIPPED`; `exodus.desync.com` and `open.stealth.si` resolved without answering and stay), then
  `PUBLIC_MORE` (six more over UDP seen in public tracker lists on 2026-12-24; the list is UDP only, tested; whether
  they answer was never checked: the bridge's own check at run time decides what is used), then the maintained list's
  entries in use (below), each checked like any other tracker. Decided per load, never for a private torrent (`private=1`; for a loaded torrent read off its handle, else the
  info dict, once a run: `Store::private_of`; `Seen::session` is the one place that says so), and never stored with a torrent, put in a
  magnet or shared (every URL ever on the list, `is_fallback`, the fetched ones `trackers.json` remembers included, is left out of an index rebuilt from a handle). A request
  that waits for a load waits for public names only when the torrent has no usable tracker of its own and none of the
  public list is known usable yet (`Seen::ask_first`, `must_wait_for_public`; an add, and a tracker-less magnet's metadata
  fetch, by the same rule); every other public name goes to `tracker_upkeep`. A handle loaded before 0.8.0 lacks the public
  ones, which alone never reloads it (`Held::need`; the first 0.8.0 start reloads nothing new except a handle with
  nothing that may still work, when a newly added list entry is the only usable one (4 a pass, bitfield kept), tested as a
  table against 6b's rule written out); one that ran in this run and was paused (`Runtime::ran`, memory only, set by `pause`
  after its own wake decision, so the first pause wakes nothing for them alone; a later pause in that run may) holding
  none of them is loaded again once, through the upkeep rule (paused, unread, info dict on disk and whole, `info_ok`, 4 a
  pass). `/state` says `fallback` when the loaded torrent holds only public-list trackers that are not
  its own (`trackers::fallback_in_use`, read off the handle from 0.8.0, so also for one librqbit restored with an earlier
  run's list; false when not loaded) and `publicTrackers` when it holds any (`public_in_use`, 0.8.0); the player's peers
  step says "public trackers" for either. Never run against a real swarm or a real tracker, and the reload after a run
  never in a running bridge; librqbit's HTTP tracker client follows redirects unchecked and has no timeout, so an http tracker of a torrent's
  own can point the announce at a local address (API.md); the public list adds none, being UDP only. Not binding: librqbit 9.1 resolves tracker names
  itself on every announce with no hook to pin them, so DNS rebinding after the check still reaches a local
  address until the next start-up. Peer addresses from trackers, DHT and PEX are not filtered. A tracker on the
  user's own LAN is never used (no opt-out). Known limit: one resolution pass looks up at most 512 distinct names
  (`resolve_all`, `MAX_NAMES`); in the check of every stored tracker (`recheck_trackers`, the public list first) a name
  past that is not recorded at all (0.8.0; before, it was recorded as silent, a refusal included), so it stays unchecked
  until a load asks it in the background. A check that finds a refused name only silent keeps the refusal (0.8.0).
  A public-list name whose DNS answer flaps between public and private addresses can reload a handle that ran and was
  paused about once per two `RETRY` windows while it flaps (a sample check, no re-hash).
* Stream health, the bridge side (`health.rs`, `healthnet.rs`, `POST /health`, setting `health`, on by default): the
  decisions are unit-tested; the scrape client in process against a fake UDP tracker on 127.0.0.1 (an answer, the
  cache, a connection id used again, a name resolved once and pinned, a name pointing elsewhere refused, an answer from
  another address, a wrong transaction id, a wrong length, an error, silence, 100 hashes in packets of 74 and 26, the
  count clamp, the backoff after 3 misses, the packet budget, a private torrent never asked, one round at a time, the
  setting off (refused by `admit`, its status by `health_refusal`, and nothing more sent by a round under way), a mixed
  DNS answer never sent to, one tracker under two spellings or two names asked once, the new-hash budget unspent while
  a round runs or with no tracker to ask, an error answer dropping the connection id, dead trackers' ICMP errors not
  holding up a good answer (only meaningful on Windows); the privacy of an indexed torrent (`health_ask_from`) and what
  the route makes of it (`health_ask_of`, `health_dht_wanted`, a source scan of the route)). Not tested: the 60 s
  connection-id lifetime (`CONN_TTL`). A probe from Python on 2026-12-24 (Windows, the Sintel hash) found 11 of the 13 built-in public
  trackers answering scrape (`open.stealth.si` and `tracker-udp.gbitt.info` silent). Run on 2026-12-25 (Windows, a debug
  bridge with temporary folders, real public swarms): the route, the bridge's own client (a round asked 7 trackers in 82
  of 100 checks, a median 6 answering), the DHT sample, and the tick's measurements read back live as `own`
  (`keep_seen` at a pause was not, the torrents being deleted). Validation (2026-12-25, Windows), 100 torrents really streamed (36 + 21 library, 4 open films, 39 Internet Archive; 99 scored; 60 s of content read from byte 0 at 1.25 x need; "streams" = first byte within 20 s and no 5 s window under half the need after 10 s; "delivered" = the add worked and it streamed or the bridge's mean rate from 5 s on was at least the need), scored with the simple model fitted on them (logistic in log2(1 + seeders) and log2(need), leave-one-out Brier 0.093 against delivered, base rate 0.248, the previous model 0.110): by band well 52 (delivered 50, streamed 36), should 3 (2, 2), buffer 4 (0, 0), unlikely 32 (6, 4), nobody 8 (0, 0); Spearman(score, sustained/need) 0.64. Against delivered the pass bar is met: well 96 % >= 85 %, unlikely + nobody 15 % <= 25 %. 16 of the 43 torrents the previous model put in the top band were delivered but did not play smoothly: the bridge held the read at the play head while later pieces arrived (librqbit gives one piece to one peer; being fixed in the bridge), so the score forecasts the swarm, not the bridge. Never run: a
  Windows firewall prompt for the UDP socket (none expected: it only sends, and the bridge's DHT socket already
  receives; unverified). Known limits: a hash the bridge does not hold is asked at public trackers even if it is
  private, and with `deep` looked up on the DHT, whose nodes see this machine's address and that hash; the socket stays
  bound once the setting is off (it receives and drops what still arrives, sends nothing); a DNS lookup that times out
  leaves its blocking thread running; `seen` and `line` are written only with saves that happen anyway, so a run can
  lose its last `line` (by design); one tracker alone, or trackers that agree, on fake counts for a torrent never played
  still read high (a lone tracker caps at 70); the measured peak is a lower bound of the connection (so it is a why-sheet
  sentence, never a cap); needs above about 760 KiB/s were not validated, and the low bands mostly on Internet Archive items; a 0.8.0 bridge drops `seen` and `line` on its next save.
* The maintained tracker list (`tracklist.rs`, 0.8.0, setting `trackerList`, on by default, applied at once): once a day
  the bridge asks `raw.githubusercontent.com` for ngosang/trackerslist's `trackers_best.txt` (a conditional GET; never in a
  temporary run), which tells GitHub's raw host this machine's address (the VPN's, if one is up), the time and the bridge's
  User-Agent, nothing else. It is the bridge's one request nobody asked for. Not sooner than a minute (plus up to a minute)
  after start; then a day (plus up to an hour, drawn per run) after the last answer, which `trackers.json` keeps, so restarts
  add none; after failures 15 min, 1 h, 4 h, then daily, the last good list kept. It keeps at most 20 entries: udp only (the
  built-in list keeps its own entries; librqbit's HTTP tracker client follows redirects unchecked, so a stranger's list adds
  none), names only, the shareable form, ports the fetch allows, one per host. An entry is used only after 20 hours on the
  list (`ACTIVE_AFTER`; one that leaves and comes back starts again), after the built-in list (`Public::with_fetched`, 32 in
  all), and a torrent gets at most 8 of them among its 12 public trackers (`FETCHED_PER_TORRENT`): while the built-in ones
  answer, fetched ones only fill the places of those that do not. A new list reloads no handle that holds public trackers
  (`Held::public_due`, tested). Turned off: the built-in list alone at once; the file stays, so every URL it ever held (500 at
  most, the oldest dropped) is still known as public and never stored with a torrent. `/bridge` says `trackerList` in
  numbers (on, entries, how many are on the public list now, never how many torrents use them, up to 8 a
  torrent, and the age of the last good answer, a 200 or a 304). Unit-tested: the parser's every rule and cap, the file (round trip, every damaged
  form set aside), the schedule, the 20-hour rule, the composed list and the 8-of-12 cap, a private torrent with the list in
  effect, a fetched tracker never stored; the fetch in process against 127.0.0.1 (ETag, 304, a hop off the host, the cap, a
  stall, a 404). Pinned by a scan: only tracklist.rs sets the list, and only it names the host. Never run: the real host
  (a real 200 and a 304 on the next start), a real swarm with fetched trackers, a hostile list. What a hostile list gets (whoever
  writes it: that repository's maintainers, anyone who takes it over, or GitHub's raw host), a day after an edit, on every
  install with the setting on and with no action by the user (unlike a tracker in a magnet the user added): announces of
  the public torrents loaded after an entry came into use, to at most 8 hosts of its choosing per torrent, which learn this
  address and the info-hashes; peer addresses librqbit connects to (LAN ones included, as from any tracker); and DNS. Whoever
  writes the list also controls DNS for the names on it, and librqbit resolves a tracker's name again on every announce with
  nothing pinned: a name that answered public addresses when the bridge checked it can later answer a LAN address, and the
  bridge then sends UDP announce packets (BitTorrent's fixed connect packet, then announces) to that address and port for every
  non-private torrent holding it, until the next start checks the name again. What limits it: the 20-hour rule, udp only (no
  http redirects, a fixed payload the list cannot shape), the refused ports (no DNS, NTP, SNMP and the like), names only, 8 a
  torrent, and the switch, which drops the list's entries at once (a torrent already loaded keeps them until it is next
  loaded). A URL dropped from the 500 and still held by a restored handle would be
  stored as a torrent's own on an index rebuilt from that handle (a public tracker URL, so nothing private leaks).

## The library mirror, settings, plugins' routes, the log

* Library sync: run end to end by hand once, on Windows only (two Chrome profiles against one bridge:
  add, arrival in a fresh browser, removal, re-add). Not run by hand: a bridge restart with a page
  attached, two tabs of one browser, IndexedDB unavailable. The mirror is saved every 2 s and on a clean
  exit; a hard kill can lose the last 2 s of changes (the page still has them and pushes them again).
  The save on Ctrl+C has not been exercised by hand, only the 2 s save.
* Bridge page and settings (0.5): the settings rules are unit-tested; the page, saving, a live change and a
  restart were run in headless Chrome against a debug build on Windows only. Never run: a restart on macOS,
  Linux or Android (there the new process leaves the terminal's foreground), a restart into LAN mode
  (binding every interface may raise a firewall prompt), and DHT, local discovery, upload or peer limit
  changed against real swarms.
* Plugin support in the bridge (fetch, SSDP discovery, stream tickets, plugin packages) is unit-tested only;
  never run against the real internet, a real LAN, a real renderer, or on macOS, Linux or Android. SSDP searches
  only from the default multicast interface, and on Windows the first discovery may raise a firewall prompt for
  the bridge's UDP socket (unverified; the fetch's local-address check binds a connected UDP
  socket too, which sends nothing). A LAN device that serves a renderer description is admitted, and a
  `lan: true` fetch can then reach that address and port. Fetch cannot recognise a router answering on its WAN
  address from inside (hairpin), nor IPv4 subnet neighbours of a machine with a public IPv4. Quotas (8 fetches,
  8 lookups, one discovery, 16 tickets) are bridge-wide; per-plugin fairness is the page's job.
* The bridge's log (`log.rs`, 0.8.0): `format_line`, rotation in a temp dir, `redact`, the repeat limiter, the panic
  line and the tracing subscriber (under `with_default`) are unit-tested. Never run: a real bridge writing it, a login
  start, a real panic in a release build (abort) and librqbit's own warnings reaching it. The panic line goes through the
  writer's own file and length (`write_panic`), so it moves a full file aside rather than pass the 1 MiB cap; a panic in
  the writer thread itself writes nothing, and nor does one while a failed rotation holds the log shut (that minute). Lines printed before the data
  directory is known are kept (256 at most) and written once it is; a run that hands off to the installed copy, or that
  only opens the running bridge's link, writes none. librqbit's "Doing initial checksum validation" line names no
  torrent (its spans are DEBUG and not recorded); "Initial check results" carries librqbit's torrent id. A held-back
  repeat is reported only when a later line arrives. A full queue (1024 lines) drops lines and says how many.
  The bridge's own lines: the same text at most 5 times a minute, 2000 lines a minute in all (a start-up line per
  torrent fits); librqbit's: at most 10 a minute from one place in its code and 120 in all, counted apart, so a swarm
  cannot crowd out the bridge's lines (the note on lines held back names that place by its source file from its `src`
  on, `src_tail`, 0.8.1, as the panic line does: a crate from the registry is compiled from under the user's home, and
  a hand run's log named the whole path); its data-check lines (a line or two per torrent) by text instead, 1000 a minute,
  apart again. A rotation that fails (another program holds a file) empties `bridge.log` in place instead and says so
  as its first line; if even that fails nothing is written for a minute, then it is tried again (the cap always holds).
  Every secret the bridge makes is hex, which is what `redact` relies on (32 hex digits or more, glued to letters
  too; 40 only standing alone or written `0x…`, an info-hash): a secret in another format must extend `redact`. What somebody typed (a proxy's login)
  is told to it with `log::hide`, and then goes from every line, whatever it looks like
  (a password under 4 characters, and with `hide_name` a user name, only where it stands alone); `elogln!` prints to the console before that. Not caught: a passkey
  in a tracker written without its scheme, or in a `Debug`-printed `Url`. A peer's address (from 0.8.0, before the
  tag): librqbit's lines go through `log::addresses` (an IPv4 `a.b.c.d[:port]`, exactly four dotted numbers that make an
  address, and a bracketed or plain IPv6 one become `[address]`; a version such as `0.8.0` stays), and its fields
  `addr`, `peer`, `peer_addr`, `hostname`, `relative_filename`, `path`, `filename`, `file` and `storage` are never written
  (`DROPPED`, read from librqbit 9.1's `warn!`/`error!` sites), and its whole text goes through `log::no_paths` too
  (librqbit puts paths in messages with `{:?}`: "did not remove {path:?}", "error removing {dir:?}", "Error setting length
  for file {:?}"), so a quoted string becomes `[path]` even when it was no path. The bridge's own lines are not passed through either: its
  start line names its own listen address and LAN address on purpose. A kept file is logged by hash and index, a place on
  this machine only on the console (`logln_at!`; the file's start line names no directory), and a librqbit error the bridge logs (a `Fail` through `Fail::logged`) (a torrent stopped with an error,
  a failed reload, remove or select) through `log::no_paths` (a quoted string and an absolute path become `[path]`, the
  OS's reason stays); `/state`'s `err` is unchanged. A source scan pins that no `logln!`/`elogln!` formats a `.display()`.
  Not caught: an unquoted relative file name in librqbit's text, an IPv4 address written with leading zeros or other than
  as four dotted numbers, an unbracketed IPv4-mapped IPv6 address with a port (`::ffff:a.b.c.d:port`), an address in a
  field librqbit adds in a later version.
  Unit-tested only; never run with a real swarm or a real incoming connection.
  **No DEBUG or TRACE in a release build** (0.10.1): `release_max_level_info` on `tracing` in `bridge/Cargo.toml` compiles those calls and
  spans of every crate out, for the size; `log::wanted` never took one, so the log keeps every line it had (tested). A debug build still has them.
  Wanting such a line in `bridge.log` takes both: that feature gone and `wanted` changed. Not looked at by hand yet: a release build's log.
