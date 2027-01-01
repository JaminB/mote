# Mote

A **static web page** that streams magnet links (WebTorrent over WebRTC), plus an optional
**Rust bridge** (`bridge/`, librqbit) that opens the TCP/UDP/DHT connections a browser cannot. No server, no database, no build step for the page.

This file is read whole by every session and every agent, so it is short. It is enough for most changes.
What only one area needs is in that area's file. Read that file before you touch the area:

| Before you touch | Read |
|---|---|
| `bridge/`, `android/bridge-jni/`, or page code that asks the bridge for something new | `bridge/AGENTS.md`: rules 8 and 9 word for word, the release checks, how to test Rust |
| `android/` | `android/AGENTS.md`: the app's rules, its layout, what was run |
| what the page stores, `sw.js`, `js/swpolicy.js`, `js/library.js`, `js/db.js`, `js/idb.js`, `remote/`, `docs/site.js` | `agents/page.md`: rule 5 word for word, how to test the page |
| `js/plugin-*.js`, `js/source-*.js`, `js/host.js`, `plugins/`, anything a plugin can reach | `agents/plugins.md`: rule 10 word for word, how to test plugins |

Read when you need them, not before: `agents/layout.md` and `bridge/LAYOUT.md` (what each file is for),
`agents/gaps-page.md`, `agents/gaps-motes.md` and `bridge/GAPS.md` (known gaps), `bridge/API.md` (the HTTP
contract), `PLUGINS.md`, `SOURCES.md`, `docs/developer.md` (where things are, and how these files stay short).

Code, documents and pull requests say "rule 8" or "CLAUDE.md rule 8": they mean the numbered rules here.
Where a rule is given below in short form, the whole rule in the area's file is the one that binds.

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
5. **The page persists five things and nothing else.** Short form; the whole rule, with every key, store,
   bound and exception, is in `agents/page.md`. Read it before you add, rename or reshape anything the page
   keeps in localStorage, sessionStorage, IndexedDB or Cache Storage. Never file contents: no torrent data, no
   WebTorrent stream response and no bridge response is ever cached. What may enter the cache is decided only
   by `decide()` in `js/swpolicy.js`, with a test for every case; widening it needs a test for the case it
   admits. Plugin code is never cached or loaded as a page file (rule 10). Changing the shape of the
   localStorage or IndexedDB data means a migration in `library.js` plus a test for it.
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
   A network's own link is no share link and is never shortened: a short link carries it as it is, at most 2,048 bytes.
8. **The bridge is loopback-only by default and the page cannot name a path.** Short form; the whole rule is
   in `bridge/AGENTS.md`, and it must be read before any change to the bridge. Every route needs the token, a
   loopback `Host` and the site's `Origin`; the exceptions (the ticket route, the share listener with exactly
   seven routes, the UDP responder and the meeting point on its port, the door) are listed there with every
   condition, and so is every file the bridge may write and where it may read. Never add another tokenless route, an eighth route to the share listener, a third UDP
   message, another endpoint that writes page-supplied bytes to disk, or one that takes a path, runs a
   command, opens or reveals files, or reads outside those directories. The HTTP contract is `bridge/API.md`;
   change it with the code.
9. **Every change to the bridge's access rules needs a test for the accepting case and the rejecting case.**
   Short form; the functions that are access rules are listed by name in `bridge/AGENTS.md`.
10. **Plugins are untrusted code, and the page is the boundary** (PLUGINS.md). Short form; the whole rule is in
   `agents/plugins.md`, and it must be read before any change to the plugin host, the sandbox, source
   definitions or what a plugin is given. Plugin code runs only in a Worker inside an `allow-scripts`-only
   sandboxed iframe, after `lockdown()`; it is never evaluated in the page, never given the DOM, the URL
   fragment, the bridge token or address, library storage or Cache Storage. Never add an API call without a
   permission, a limit and tests for the refusing case; never widen the sandbox or the CSP; a change to any of
   these needs the hostile-plugin browser check run again. Source definitions (SOURCES.md) are never
   evaluated: never add an expression language, a header beyond `HEADERS`, or a way for a definition to name
   code.
11. **Every change a user can see or configure updates `docs/` in the same PR.** A view, a control, a route, a
   setting, a start flag, a keyboard shortcut, a limit they can hit, a privacy-relevant behaviour (a new host
   contacted, something new stored or sent): the page in `docs/` that covers it says so, in the words the app
   uses, before the PR merges. A new page goes in `docs/nav.json` and the index (`docs/README.md`).
   `test/docs-content.test.js` fails the build when a bridge setting (`settingFields` in `bridgeinfo.js`), a
   section or tab (`nav.js`), a key (`SHORTCUT_KEYS` in `keys.js`), a search field (`query.js` `FIELDS`) or a
   bridge start flag (any `"--…"` in `bridge/src`) is named in no document, when the manifest and `docs/` disagree,
   when a link, anchor or image does not resolve, and when a document uses anything outside the renderer's subset
   (`js/markdown.js`). The test is the floor, not the rule: a changed behaviour whose name did not change still
   needs its page corrected. A PR with nothing a user can see says "no user-visible change" in its description.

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

The release checks of the bridge (Defender, the proof run, the size budget, build machine paths) are in
`bridge/AGENTS.md`.

Run it locally: `python -m http.server 8137 --bind 127.0.0.1`, then
`cargo run -- --site http://127.0.0.1:8137` in `bridge/`.

## How to test things

How to test each area is in its file: the page, the service worker and the docs in `agents/page.md`, plugins
and source definitions in `agents/plugins.md`, Rust in `bridge/AGENTS.md`, the Android app in
`android/AGENTS.md`. For all of them:

* **Browser-bound code** is verified by running it: start the page and bridge, open it in
  Chrome, and exercise the flow (pairing, playback, Fix audio). Say what you actually ran; do not
  claim a flow works from reading the code.

## Conventions

* Style is "standard": no semicolons, single quotes, 2-space indent. ESLint is the arbiter.
* Comments explain *why* (a browser quirk, a format constraint), not what.
* Dark, flat, one teal accent. Colours are the tokens in `style.css` `:root`; system fonts only,
  never from a CDN. No slogans or marketing copy: this is a utility. The one exception is the front page (`js/front.js`): it may
  say what Mote is and why one would use it, in the same plain voice, and every sentence there must be true.
* Third-party code is vendored, version-pinned in `package.json`'s history, and never edited.
* **How to write docs** (`docs/`): plain words, second person, the task first ("To keep a file, …"), then what it
  does and what it sends where. Name controls exactly as the app labels them, in bold (**cache limit**); keys,
  flags, search fields, paths and hosts in backticks. No marketing, no slogans, no "simply" or "just". Say plainly
  what is not supported and what was never run (from Known gaps below); never claim a flow works that was not run.
  Example titles are openly licensed (Sintel, Big Buck Bunny) or invented; never a real film, show, album or book.
  Stay inside the subset `js/markdown.js` reads (its header lists it; the docs test enforces it), so a page reads
  the same on GitHub and on the site. Pictures go in `docs/images/` and show only openly licensed or invented media.
* Media is user-supplied via magnet links. Never bundle, link or hard-code copyrighted content;
  the demo torrent is Sintel (Blender Foundation, CC-BY).
  One approved exception (2026-12-20): `plugins/subtitles` searches and downloads subtitles, whose users write
  them often for copyrighted titles, from exactly four hosts: `opensubtitles-v3.strem.io`,
  `v3-cinemeta.strem.io`, `subs5.strem.io` and `api.gestdown.info`. Subtitle text only, never torrents or
  video. Another host needs its own approval, and nothing else may cite this. Its tests use openly licensed titles.
  A second approved exception (2026-12-22): `mediainfo.js` looks up film and show metadata and posters at Cinemeta
  (`v3-cinemeta.strem.io`, posters shown from `images.metahub.space`) and TVmaze (`api.tvmaze.com`, pictures from
  `static.tvmaze.com`), sending titles only. For "pick a match" (2026-12-22) the same approved hosts (and Apple and Open
  Library for albums and books) are also sent a work the user picked as that site's own id (Cinemeta's
  `/meta/<movie|series>/tt<digits>.json`, TVmaze's `/shows/<digits>`, Apple's `lookup?id=<digits>&entity=album`, Open
  Library's `search.json?q=key:/works/OL<digits>W`), and the name the user typed in the picker's search (an album's artist,
  a book's author too, a book's both in one `q=`; never the year). Metadata and pictures only, never torrents or video; another host needs
  its own approval.
  `plugins/xray` (Cast and facts) asks nine hosts, for metadata and pictures only, never torrents or video:
  `v3-cinemeta.strem.io`, `api.tvmaze.com`, `static.tvmaze.com`, `query.wikidata.org`, `www.wikidata.org`,
  `en.wikipedia.org`, `commons.wikimedia.org`, `thumb.wikimedia.org` and `upload.wikimedia.org`. The owner asked on
  2026-12-27 for a plugin that uses "only publically available sources". Its tests use openly licensed titles.

## Git workflow

Never commit to `main` after the initial import. Branch, push, `gh pr create`. CI must be green
before merge; merging to `main` deploys the site to GitHub Pages.

## Known gaps (do not paper over them)

What was never run, what is not supported and what cannot be closed is written down, item by item:

* `agents/gaps-page.md`: the page (library, lookups, naming, playing, plugins, the app shell, the docs site).
* `agents/gaps-motes.md`: what goes between devices (other bridges, nearby, play links, lending, remotes,
  keeping in step, downloads on another Mote).
* `bridge/GAPS.md`: the bridge (the gate, networks, cache, keep moves, trackers, stream health, the log,
  install and update, the patched librqbit).
* `android/AGENTS.md`: the Android app.

Each starts with a list of its topics. Look there before you say that something works, was run or is
supported, and before you change one of these areas.
