# Mote

A **static web page** that streams magnet links (WebTorrent over WebRTC), plus an optional
**Rust bridge** (`bridge/`, librqbit) that opens the TCP/UDP/DHT connections a browser cannot. No server, no database, no build step for the page.

## The rules that break the build if you get them wrong

1. **Every behaviour change ships with a unit test, in the same PR.** A bug fix starts with a
   failing test that reproduces it. "I tested it in the browser" is not a test.
2. **Coverage is a gate, not a report.** `npm run coverage` fails below the thresholds in
   `vitest.config.js` (lines/statements 95, functions 90, branches 85). Never lower a threshold
   to make a PR pass; write the missing test. Raise them when coverage rises.
3. **Do not grow the `exclude` list in `vitest.config.js` to dodge coverage.** It holds only
   modules that need a real browser (`app`, `ui`, `engine`, `bridge`, `fixaudio`). New logic
   goes in a pure, testable module and the browser-bound file stays a thin shell around it.
   Pulling logic *out* of an excluded file into a tested one is always welcome.
4. **The page has no build step and no framework.** Plain ES modules, loaded by the browser as
   written. No bundler, no TypeScript, no npm runtime dependencies: WebTorrent and ffmpeg.wasm
   are vendored in `vendor/`. `scripts/build.mjs` only copies files into `dist/`.
5. **The page persists four things and nothing else:** the library index (localStorage keys under
   `mote:db:`: a manifest plus deflate-compressed segments, metadata only), the bridge pairing
   (`mote:bridge`), one IndexedDB database (`mote`) holding each torrent's full file list and
   thumbnails, and one Cache Storage cache (`mote-shell`, written only by `sw.js`) holding copies of
   the page's own files and the vendored libraries exactly as the site served them. Never file
   contents: no torrent data, no WebTorrent stream response and no bridge response is ever cached.
   What may enter the cache is decided only by `decide()` in `js/swpolicy.js` (same origin, inside
   the scope, GET, no Range header, not under `webtorrent/`, a fixed list of shell paths), with a
   test for every case; widening it needs a test for the case it admits. The old single blob
   `mote:library:v1` is read for migration only. Changing the shape of the localStorage or
   IndexedDB data means a migration in `library.js` plus a test for it.
6. **`KNOWN_TRACKERS` in `codec.js` is append-only.** The index is part of the share-link
   format; reordering or removing an entry silently breaks every link already shared.
7. **Share links stay short** and live in the URL fragment, so they never reach a server. The
   current format is the bare fragment (`#<base64url>`, see `codec.js`): a torrent alone is exactly
   27 characters and a typical link stays under 40 (there are tests). The name is left out by
   default. Old `#m=…` links must keep opening. One exception, imposed by the platform: the
   installed app's share target is GET, so text shared into it arrives in the query string. When
   `sw.js` controls the scope it strips the query before the page load reaches the network and the
   page moves the text into the fragment at start-up; with no worker in place (installing does not
   require one, and site data can be cleared or evicted while the app stays installed) that one
   page request carries the shared text to the server, and GitHub Pages logs it.
8. **The bridge is loopback-only by default and the page cannot name a path.** Every route needs the
   token, a loopback `Host` and the site's `Origin`, with exactly one exception: `GET`/`HEAD /s/{ticket}/{name}`
   (`tickets.rs`), which a media renderer on the LAN uses without the token or an `Origin`. It answers only
   with `--lan`, only for an IPv4-literal `Host` with the bridge's port, only to a private (RFC 1918) or loopback
   peer, never with CORS headers, and only for a live ticket: 128 bits from the OS RNG, issued by a token-guarded
   request, naming exactly one file of one torrent, read-only, expiring after 12 h and at exit, revocable, at
   most 16. Never add another tokenless route. The bridge caches torrent data in directories it
   chooses itself (flags or per-OS defaults, never the page): it writes only librqbit-verified torrent
   content, the torrent's info dict, its own index, the library mirror and plugin packages, and reads only
   inside its cache, keep and data directories. Exactly two routes store page-supplied bytes:
   the library mirror (`POST /library`, `library.rs`): bounded (16 MiB body, 256 KiB item, 50,000 items,
   256 MiB total), each item parsed as a JSON object with a validated id, written as JSON only into the one
   fixed file `<data>/library.json`; and plugin packages (`PUT /plugins/{id}`, `plugins.rs`): a zip validated
   before anything is written (2 MiB, 200 entries, 8 MiB declared uncompressed, stored/deflate only, no
   encryption, safe unique entry names, a root `plugin.json` inflated under a hard 64 KiB limit whose `id`
   matches), at most 64 packages, written only into the one fixed directory `<data>/plugins/` as
   `<id>.zip` with the name built from the validated id, and never unpacked, executed or served as anything
   but an opaque `application/zip` attachment by the bridge. In both the page still cannot name a path, and
   nothing stored is executed, opened or used to read anything else. Never add another endpoint that writes
   page-supplied bytes to disk, and never one that takes a path, runs a command, opens or reveals files, or
   reads outside those directories. Requests the page forwards for plugins must be safe even if the page's
   own checks fail: `POST /fetch` (`netguard.rs` decides, `fetch.rs` carries out) reaches only public
   addresses (every resolved address checked, the connection pinned to them, every redirect checked again,
   no cookies, credentials or proxy), or with `lan: true` only an `ip:port` a discovery in this run recorded;
   `POST /lan/ssdp` (`ssdp.rs`) searches only for media targets and records a renderer only when its
   `LOCATION` is the private IPv4 address that answered and the description fetched from there over
   TCP is a media renderer and no gateway. Fetch also refuses this machine and its IPv6 /64. A test-only scope (`cfg(test)`) is the only way to
   reach loopback through the fetch code; never add a runtime switch for it. Torrent file names are hostile:
   they go through `paths::torrent_names_ok` before librqbit creates anything, and kept-file names through
   `paths::sanitize_component` + `join_inside` (tests in `paths.rs`). Kept files are never evicted, and
   deleting one is always a separate, explicit request. The bridge stays outbound-only (`listen: None`)
   and pauses any torrent with nothing left to fetch, so it never sits seeding. `--lan` is opt-in and
   widens only the `Host`/`Origin` checks to IPv4 literals (and enables the ticket route above); a hostname
   must never pass (that is what DNS rebinding needs). `--no-cache` keeps the old temp-dir behaviour. The HTTP
   contract is `bridge/API.md`; change it with the code.
9. **Every change to the bridge's access rules (`host_allowed`, `origin_allowed`, the token
   check, the ticket route's `stream_host_ok` / `peer_ok` / ticket lookup, the fetch rules in `netguard.rs`,
   the SSDP `accept` / `description_ok`, `local_or_on_link`, the plugin zip `validate`) needs a test for the accepting case and the rejecting case.**

## Commands

```
npm ci                   # once
npm run lint             # eslint
npm test                 # vitest (fast, no coverage)
npm run coverage         # vitest + v8 coverage, enforces thresholds
npm run build            # assemble dist/ (what Pages serves)
npm run check            # lint + coverage + build: run this before every push

cd bridge
cargo fmt --check
cargo clippy --all-targets --locked -- -D warnings
cargo test --locked
```

Run it locally: `python -m http.server 8137 --bind 127.0.0.1`, then
`cargo run -- --site http://127.0.0.1:8137` in `bridge/`.

## Layout

```
index.html, style.css   the page; manifest.webmanifest + icons/ make it an installable app
sw.js           the one service worker: importScripts WebTorrent's sw.min.js (streams, vendored, never
                edited) + js/swpolicy.js, and keeps the app shell for offline use (thin glue)
js/swpolicy.js  the worker's decisions: which requests it handles, cache or network, what to store (tested;
                a classic script and an ES module at once, see its header)
js/pwa.js       installed app: install offer, update notice, launch entries (tested)
js/codec.js     magnet parsing + share-link codec            (tested)
js/infer.js     media metadata from file paths                (tested)
js/tags.js      ID3v2 / FLAC tag + cover readers              (tested)
js/library.js   the library: index (localStorage) + detail (IndexedDB), migration, stamps (tested)
js/db.js        segmented localStorage store, crash-safe commit, two-tab merge (tested)
js/detail.js    file lists + thumbnails by info-hash, in-memory cache   (tested)
js/idb.js       thin IndexedDB adapter behind detail.js       (tested with a fake)
js/docs.js      sync documents: ids, stamps, tombstones, last-writer-wins (tested)
js/query.js     search syntax: text, field:value, ranges, -negation, "phrases", sort (tested)
js/search.js    in-memory search index + grouping results like the catalog (tested)
js/sync.js      library sync with the bridge: when to push, pull, adopt (tested against a fake bridge)
js/format.js    sizes, times, counts, tile colour             (tested)
js/routes.js    hash routes + link builders, shared text and app launches -> fragment (tested)
js/keys.js      keyboard shortcut decisions                   (tested)
js/platform.js  which bridge build fits this device, install steps (tested)
js/onboard.js   bridge first: which notice a view gets (panel/banner/none) (tested)
js/stages.js    the loader steps (start, seek) + torrent status words (tested)
js/cache.js     bridge cache: file/torrent states, warm/keep actions, have ranges, words (tested)
js/engine.js    WebTorrent / bridge switch                    (browser-bound)
js/bridge.js    makes the bridge look like WebTorrent         (browser-bound)
js/fixaudio.js  ffmpeg.wasm chunked PCM audio for AC3/DTS     (browser-bound)
js/app.js, ui.js  routing, views, theater, dock               (browser-bound)
bridge/         Rust: librqbit + axum, pairing via #b=<port>.<token>; API.md is the HTTP contract
                api.rs routes + guard, store.rs cache runtime, cache.rs / paths.rs pure decisions (tested),
                library.rs the page's library mirror: merge, limits, library.json (tested)
                netguard.rs fetch rules: addresses, ports, headers, redirects (tested); fetch.rs runs them
                (tested in process against 127.0.0.1 through a cfg(test)-only scope)
                ssdp.rs renderer discovery: parse + accept (tested), thin UDP code
                tickets.rs stream tickets + the tokenless route's checks (tested)
                plugins.rs plugin packages: zip validation, <data>/plugins store (tested)
                trackers.rs tracker check before librqbit: resolve with a deadline, keep public only
test/           vitest unit tests, one file per module
scripts/build.mjs   copies the site into dist/
scripts/icons.mjs   renders icons/*.png from the SVGs with headless Chrome (by hand; PNGs are committed)
.github/workflows/ci.yml   lint, test, coverage, build; deploys to GitHub Pages from main
```

## How to test things

* **Pure modules** (`codec`, `infer`, `tags`, `library`, `db`, `detail`, `docs`, `query`, `search`, `sync`, `format`, `routes`, `keys`, `platform`, `onboard`, `stages`, `cache`, `pwa`, `swpolicy`): plain vitest. `swpolicy` is imported for its side effect (it publishes `globalThis.MoteSW`; it must stay free of `import`/`export` so `sw.js` can `importScripts` it, and a test checks that). `library` and `db` run against
  the in-memory `localStorage` in `test/storage.js` (it can fail a write mid-commit) and an in-memory
  detail backend; `idb` against a fake IndexedDB; `sync` against a fake bridge that merges like the real one; `tags` runs against a fake file with a `stream({start,end})`.
  Build binary fixtures in the test (see `test/tags.test.js`), do not commit sample media.
* **The service worker and the installed app** are browser-bound: drive headless Chrome over the DevTools
  protocol on a port of your own (127.0.0.1 is a secure context), with a fresh profile. `Page.getAppManifest`
  lists manifest errors, `Page.getInstallabilityErrors` must be empty; reload with the server stopped to prove
  the shell comes from Cache Storage; serve `dist/` under a `/mote/` prefix as well, since base-path mistakes
  only show there. Never register or unregister a worker, or clear storage, on someone's real profile.
* **Rust**: keep decisions in small pure functions (`host_allowed`, `origin_allowed`,
  `parse_range`, and the cache's `plan`, `pick_evictions`, `file_ranges`, `resolve_dirs`,
  `component_ok` in `cache.rs` / `paths.rs`, the library's `merge`, `parse_item`, `parse_file` in `library.rs`, `check_url`, `v4_public`, `v6_public`,
  `filter_headers`, `redirect` in `netguard.rs`, `accept` in `ssdp.rs`, `Tickets`, `stream_host_ok`, `peer_ok` in
  `tickets.rs`, `validate` in `plugins.rs`, `tracker_target` / `decide_trackers` in `netguard.rs`) and unit-test those. Build zip fixtures in the test
  (`plugins::testzip`). Fetch tests run against an in-process `127.0.0.1` server; tests never bind `0.0.0.0` and
  never send multicast. Do not try to construct the whole `App` in a test.
* **Browser-bound code** is verified by running it: start the page and bridge, open it in
  Chrome, and exercise the flow (pairing, playback, Fix audio). Say what you actually ran; do not
  claim a flow works from reading the code.

## Conventions

* Style is "standard": no semicolons, single quotes, 2-space indent. ESLint is the arbiter.
* Comments explain *why* (a browser quirk, a format constraint), not what.
* Dark, flat, one teal accent. Colours are the tokens in `style.css` `:root`; system fonts only,
  never from a CDN. No slogans or marketing copy: this is a utility.
* Third-party code is vendored, version-pinned in `package.json`'s history, and never edited.
* Media is user-supplied via magnet links. Never bundle, link or hard-code copyrighted content;
  the demo torrent is Sintel (Blender Foundation, CC-BY).

## Git workflow

Never commit to `main` after the initial import. Branch, push, `gh pr create`. CI must be green
before merge; merging to `main` deploys the site to GitHub Pages.

## Known gaps (do not paper over them)

* Fix audio, the bridge pairing flow and playback have only been verified by hand in Chrome.
  There is no automated browser (e2e) test yet; adding Playwright is the next quality step.
* Bridge builds: file names in `.github/workflows/bridge-release.yml` and `js/platform.js` must match
  (the page links to `releases/latest/download/<file>`). Only the Windows build has been run by hand.
  The macOS and Linux builds are smoke-tested in CI (`--version`); the Android build is compiled only,
  never run on a device, and cannot verify https certificates there (no Java runtime in Termux).
  No build is code-signed or notarised.
* Bridge cache: only run by hand on Windows. The per-OS directory defaults are unit-tested for macOS,
  Linux and Android but never run there; moving kept files across volumes (copy + delete) is untested.
  A hard kill can lose up to 16 MiB of piece bookkeeping per torrent (refetched, never corrupt).
* Library sync: run end to end by hand once, on Windows only (two Chrome profiles against one bridge:
  add, arrival in a fresh browser, removal, re-add). Not run by hand: a bridge restart with a page
  attached, two tabs of one browser, IndexedDB unavailable. The mirror is saved every 2 s and on a clean
  exit; a hard kill can lose the last 2 s of changes (the page still has them and pushes them again).
  The save on Ctrl+C has not been exercised by hand, only the 2 s save.
* Plugin support in the bridge (fetch, SSDP discovery, stream tickets, plugin packages) is unit-tested only;
  never run against the real internet, a real LAN, a real renderer, or on macOS, Linux or Android. SSDP searches
  only from the default multicast interface, and on Windows the first discovery may raise a firewall prompt for
  the bridge's UDP socket (unverified; the fetch's local-address check binds a connected UDP
  socket too, which sends nothing). A LAN device that serves a renderer description is admitted, and a
  `lan: true` fetch can then reach that address and port. Fetch cannot recognise a router answering on its WAN
  address from inside (hairpin), nor IPv4 subnet neighbours of a machine with a public IPv4. Quotas (8 fetches,
  8 lookups, one discovery, 16 tickets) are bridge-wide; per-plugin fairness is the page's job.
* Trackers (`trackers.rs`, decisions in `netguard.rs`): only trackers whose addresses are all public are handed
  to librqbit or stored, checked at add and at each start-up. Not binding: librqbit 9.1 resolves tracker names
  itself on every announce with no hook to pin them, so DNS rebinding after the check still reaches a local
  address until the next start-up. Peer addresses from trackers, DHT and PEX are not filtered. A tracker on the
  user's own LAN is never used (no opt-out).
* In-page WebTorrent needs a secure context; on plain http (e.g. a phone on the LAN) only the
  bridge works, and Fix audio is unavailable. The service worker needs one too, so there the page is not
  installable and does not work offline.
* Installed app: the manifest, installability, the worker, offline loading and in-page streaming under the
  worker were checked in headless Chrome only (local root and a `/mote/` prefix). Never run: an install on
  a real device, the `magnet:` protocol handler, the share target, `.torrent` file handling and
  `launch_handler` launched from an OS, iOS Add to Home Screen, and the worker together with the bridge.
* Share target: shared text reaches the server in the launch request when no service worker is in place
  (see rule 7). Not preventable for a GET share target; POST would send it in the body instead.
* Updates: `sw.min.js` calls `skipWaiting()`, so every new worker takes over at once; the page never
  reloads itself and only offers "updated · reload" when idle. A tab left open keeps running the code it
  loaded; a page that loaded from the saved copy (network slower than 3 s) uses saved files throughout,
  so it may be one deploy behind until the next load. After each page load from the network the worker
  re-checks every saved file with the server (mostly 304s), so the saved copy converges on one deploy,
  but not atomically: a load cut off in the middle can leave files from two deploys until the next one.
  After the browser restarts the worker it no longer knows how an open page was loaded; that page's
  files then wait at most 3 s for the network before the saved copy is used.
* Cache Storage: the shell is about 0.6 MB; after the first Fix audio the converter adds about 32 MB
  (`ffmpeg-core.wasm`), kept until the browser evicts it or site data is cleared. A file a deploy removes is
  deleted from the cache at the next re-check (the server answers 404).
