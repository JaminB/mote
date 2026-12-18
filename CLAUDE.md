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
5. **Nothing is persisted except the library blob.** One deflate-compressed localStorage entry
   (`mote:library:v1`): magnet inventory, metadata, file lists. Never file contents. Changing
   its shape means a migration in `library.js` plus a test for it.
6. **`KNOWN_TRACKERS` in `codec.js` is append-only.** The index is part of the share-link
   format; reordering or removing an entry silently breaks every link already shared.
7. **Share links stay short** and live in the URL fragment (`#m=…`), so they never reach a
   server. A bare hash must stay under 40 characters (there is a test).
8. **The bridge is bare bones and loopback-only by default.** It opens connections and nothing
   else. Never add an endpoint that writes arbitrary data to disk, runs a command or reads
   outside its own temp dir. `--lan` is opt-in and widens only the `Host`/`Origin` checks to IPv4
   literals; a hostname must never pass (that is what DNS rebinding needs).
9. **Every change to the bridge's access rules (`host_allowed`, `origin_allowed`, the token
   check) needs a test for the accepting case and the rejecting case.**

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
index.html, style.css, sw.min.js   the page (sw.min.js is WebTorrent's service worker)
js/codec.js     magnet parsing + share-link codec            (tested)
js/infer.js     media metadata from file paths                (tested)
js/tags.js      ID3v2 / FLAC tag + cover readers              (tested)
js/library.js   the localStorage inventory                    (tested)
js/format.js    sizes, times, counts, tile colour             (tested)
js/routes.js    hash routes + link builders                   (tested)
js/keys.js      keyboard shortcut decisions                   (tested)
js/platform.js  which bridge build fits this device, install steps (tested)
js/onboard.js   bridge first: which notice a view gets (panel/banner/none) (tested)
js/stages.js    the loader steps (start, seek) + torrent status words (tested)
js/engine.js    WebTorrent / bridge switch                    (browser-bound)
js/bridge.js    makes the bridge look like WebTorrent         (browser-bound)
js/fixaudio.js  ffmpeg.wasm chunked PCM audio for AC3/DTS     (browser-bound)
js/app.js, ui.js  routing, views, theater, dock               (browser-bound)
bridge/         Rust: librqbit + axum, pairing via #b=<port>.<token>
test/           vitest unit tests, one file per module
scripts/build.mjs   copies the site into dist/
.github/workflows/ci.yml   lint, test, coverage, build; deploys to GitHub Pages from main
```

## How to test things

* **Pure modules** (`codec`, `infer`, `tags`, `library`, `format`, `routes`, `keys`, `platform`, `onboard`, `stages`): plain vitest. `library` runs against an
  in-memory `localStorage` stub; `tags` runs against a fake file with a `stream({start,end})`.
  Build binary fixtures in the test (see `test/tags.test.js`), do not commit sample media.
* **Rust**: keep decisions in small pure functions (`host_allowed`, `origin_allowed`,
  `parse_range`) and unit-test those. Do not try to construct the whole `App` in a test.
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
* In-page WebTorrent needs a secure context; on plain http (e.g. a phone on the LAN) only the
  bridge works, and Fix audio is unavailable.
