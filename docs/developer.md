# For developers

This is the one technical page: how the code is laid out, how to run and test it, where the contracts are, and how these documents stay current. The rules for a change are in [AGENTS.md](../AGENTS.md); read it before you open a pull request. [Where the rules are](#where-the-rules-are) says which other file to read for which part of the code.

## How the code is laid out

The page is plain files, loaded by the browser as written: `index.html` and `style.css`, and ES modules in `js/`. There is no framework, no bundler and no npm package at run time; WebTorrent and ffmpeg.wasm are vendored, unedited, in `vendor/`. Logic lives in small modules that run without a browser and are unit-tested; the few that need one (`app.js`, `ui.js`, `engine.js`, `bridge.js`, `fixaudio.js`) are kept thin. `sw.js` is the service worker, whose decisions are in `js/swpolicy.js`. `remote/` is the phone remote app, `docs/` these pages (shown by `docs/index.html`), and `plugins/` the reference plugins, each with its own tests. `bridge/` is the bridge, in Rust, built on librqbit. `scripts/` holds the build (it only copies files into `dist/`), the plugin checker and the icon maker, and `test/` the unit tests.

## Run it on your computer

You need Node.js 24 (see `.nvmrc`), Python for a file server, and Rust for the bridge.

```
npm ci
python -m http.server 8137 --bind 127.0.0.1
```

Open `http://127.0.0.1:8137/`. `127.0.0.1` counts as a secure address, so what needs one (playing without the bridge, converting audio, the installed app) works here too. A phone cannot use it: on the phone, `127.0.0.1` is the phone itself, so pairing a real phone as a remote needs an https address the phone can reach. To pair a bridge built from your copy of the code with it:

```
cd bridge
cargo run -- --site http://127.0.0.1:8137
```

A bridge started with `--site` runs from where it is: it does not install itself or start at login (see [Hosting it yourself](getting-started.md#hosting-it-yourself)). On Windows the firewall asks once for each place a program runs from, so build into one target folder and keep it.

## The Android app

`android/` is an Android app that is not published yet: the page from `dist/` in a WebView, with the bridge inside. It is a Gradle project of two modules: `core` holds the decisions, in plain Kotlin with unit tests and a coverage gate, and `app` is the thin part that needs Android. You need a JDK 17 or newer and the Android SDK; the bridge's library is built first, with `cargo ndk` (`.github/workflows/android.yml` has every command).

```
npm run build
cd android
./gradlew :core:test :core:koverVerify lintDebug assembleDebug
```

`android/app-size-budget.txt` holds the most bytes the app may have. CI compares, and shows the largest parts in the run's summary. Raise a number only in the pull request that needs it, with the reason in its text.

CI builds a debug version as the artifact `mote-android-debug` and tries the page, a hostile plugin and the real bridge in an emulator. It installs beside a later real one, as a separate app with its own library, and each one is signed with the public test key in `android/debug.keystore`, so a newer debug version installs over an older one and keeps its library. That key is public. **Anyone can build an app that installs over this one and then reads everything in it, including saved keys. Install only the file we give you, and check its SHA-256.** A debug version from before this key (28 December 2026) must be uninstalled once, which deletes its library: save a backup first, in the settings under *backup*. The app has never been run on a phone.

Gradle checks each file that the build fetches against its SHA-256 in `android/gradle/verification-metadata.xml` and stops at any other. When you change a version, the workflow **Android checksums** is red and has the new list as its artifact `verification-metadata`: look through what changed, then commit it in the place of the old one. If it says "same version, other contents", there is no new list: a file was changed after it was published, so find out why before anything else. With a JDK and the Android SDK, `bash android/checksums.sh` writes it too, best with an empty `GRADLE_USER_HOME`. The list does not cover the Android SDK itself, nor the sources and documentation an editor fetches.

## Tests and the coverage gate

| Command | What it does |
| --- | --- |
| `npm test` | the unit tests, fast, without coverage |
| `npm run coverage` | the unit tests with coverage; fails below the thresholds |
| `npm run plugins` | checks every plugin in `plugins/` and runs its source fixtures |
| `npm run build` | assembles `dist/`, what GitHub Pages serves |
| `npm run check` | lint, coverage, plugins and build: run it before every push |

Coverage is a gate, not a report: `vitest.config.js` sets lines and statements at 95 %, functions at 90 % and branches at 85 %. Never lower a threshold, and never add a module to the coverage `exclude` list to get past it: move the logic into a module that can be tested. Every change in behaviour comes with a unit test in the same pull request.

The bridge has its own checks, run in `bridge/`: `cargo fmt --check`, `cargo clippy --all-targets --locked -- -D warnings` and `cargo test --locked`.

The bridge builds against a patched copy of its BitTorrent library, librqbit 9.1.0: `bridge/Cargo.toml` names the commit in our fork, [github.com/JaminB/rqbit](https://github.com/JaminB/rqbit), and cargo fetches it. A build needs that commit to be reachable (or already in cargo's cache): there is no fallback to the published librqbit. With the patch, other peers, at most 6 at a time, help fetch the piece a player waits on. The cost: with only two peers a whole file takes longer while someone watches (16 % in one local run). [bridge/GAPS.md](../bridge/GAPS.md) says what the patch does and how the fork is made, under "One piece holding a player".

What needs a real browser (the service worker, the plugin sandbox, playback, this documentation page) is checked by driving headless Chrome with a fresh profile; [agents/page.md](../agents/page.md) and [agents/plugins.md](../agents/plugins.md) say how, case by case. CI runs the page's and the bridge's checks on every pull request and deploys `dist/` to GitHub Pages from `main`.

## Where the contracts are

- [bridge/API.md](../bridge/API.md): the bridge's HTTP interface, every route, who may call it and what it answers.
- [PLUGINS.md](../PLUGINS.md): how to write a plugin, its package, its permissions and the calls it can make.
- [SOURCES.md](../SOURCES.md): source definitions, the data format a search plugin can use instead of code.
- [AGENTS.md](../AGENTS.md): the rules that fail the build, and where the rest is.

## Where the rules are

The rules are written for people and for coding agents alike. They are split so that nobody has to read all of them for a small change.

- [AGENTS.md](../AGENTS.md) is read first, every time. It holds the numbered rules, the commands, the conventions and the git workflow. Rules 5, 8, 9 and 10 are there in short form only.
- [bridge/AGENTS.md](../bridge/AGENTS.md) holds rules 8 and 9 word for word, the release checks and how to test Rust. Read it before you change the bridge.
- [android/AGENTS.md](../android/AGENTS.md) holds the rules of the Android app and what was run of it.
- [agents/page.md](../agents/page.md) holds rule 5 word for word (everything the page may store) and how to test the page.
- [agents/plugins.md](../agents/plugins.md) holds rule 10 word for word and how to test plugins.
- [agents/layout.md](../agents/layout.md) and [bridge/LAYOUT.md](../bridge/LAYOUT.md) say what each file is for.
- [agents/gaps-page.md](../agents/gaps-page.md), [agents/gaps-motes.md](../agents/gaps-motes.md) and [bridge/GAPS.md](../bridge/GAPS.md) list the known gaps: what was never run, what is not supported, what cannot be closed.

Code and older pull requests say "CLAUDE.md rule 8": the numbers are the same, and the rule is now in the files above. Each `CLAUDE.md` holds one line, `@AGENTS.md`, so that Claude Code loads the file beside it. The one at the top is loaded in every session, those in `bridge/` and `android/` when a file there is read. The files in `agents/`, `LAYOUT.md` and `GAPS.md` are loaded by nothing: a reader opens them when the table at the top of `AGENTS.md` says so. `agents/` is not in `js/` because everything in `js/` is copied to the site.

To keep them short:

- `AGENTS.md` at the top gets only what nearly every change needs. Aim to keep it under 25 KB. A rule that needs many words gets a short form there and its whole text in the area's file.
- What one area needs goes in that area's file. What is already in `bridge/API.md`, `PLUGINS.md`, `SOURCES.md`, a page of these documents or a file's own head comment is a pointer, not a copy.
- A rule says what must hold, once. Why a thing was built, and what an older version did, belongs in the commit or the pull request.
- A known gap says what was run, what was never run and what cannot be closed. When it is closed, it is taken out.
- Rules keep their numbers. A rule's whole text is changed only in the area's file, and the short form is brought in line in the same pull request.

## How these pages are kept current

Every change a user can see or set updates these pages in the same pull request: a view, a control, a setting, a start flag, a key, a limit someone can hit, a new host contacted or something new stored. A new page goes in `docs/nav.json` and in the list on the [index](README.md).

`test/docs-content.test.js` fails the build when a bridge setting, a section or tab, a keyboard shortcut, a search field or a start flag is named in no page, when `docs/nav.json` and the files disagree, when a link or an anchor leads nowhere, when a plugin permission's sentence is not quoted in [Plugins and sources](plugins.md), when the remote app's help links do not lead to [Remotes](remotes.md), and when a page uses Markdown outside the small subset that `js/markdown.js` reads (its header lists it). The test is the floor: a behaviour that changed under the same name still needs its page corrected.

Write as these pages do: plain words, the task first, controls named exactly as the app labels them, in bold. Say what was never run. Example titles are openly licensed, such as Sintel, or invented.
