# Mote

A static web page that streams video and music from magnet links. No server, no build step.

- Open a magnet link / info-hash / `.torrent` (paste, drop, or the `open` button)
- Browse the file tree; preview video, audio, images, text; subtitles (.srt/.vtt) auto-attach
- Streaming uses a service worker (`sw.js`, which loads WebTorrent's `sw.min.js`) + WebTorrent; pieces are cached in the browser's private OPFS
  (temporary, wiped on reload / when the torrent is closed). Torrents are added *deselected*: nothing downloads until you play or save.
- Save to disk: single file or whole torrent (Chromium: File System Access API; other browsers fall back to the download manager)
- Library: magnets + file lists + inferred/embedded metadata (+ tiny thumbnails) in one deflate-compressed localStorage blob. Back it up or move it with one `.mote` library file (files · backup): a preview before anything changes, add or replace, undo; older `mote-library.json` exports still import.
- Catalog: home (continue watching, recently added, recently played), movies, shows, music and files (the torrent inventory). See below.
- Share links: `#m=<base64url>` = binary-packed infohash + name + optional file index / start time / "stream" flag
  (+ non-default trackers, deflated). Typical link is ~75 characters in total.

## Catalog
Every file in every torrent is identified locally, from its path, its embedded tags and what the
player learns while playing (duration, resolution). Nothing is looked up online. The catalog is
rebuilt from the library on every change; it is never stored.

- **Movies** group every copy of the same film across torrents as *versions* (best resolution
  first), with editions (`{edition-Director's Cut}`, "Extended", ...), multi-part files
  (`cd1`, `part2`), extras (`-trailer`, `Featurettes/`, ...), subtitles and sidecar posters.
  A torrent holding two or more films becomes a *collection*.
- **Shows** group episodes by show and season across torrents: `S01E02`, `1x02`, multi-episode
  `S01E01-E03`, date-based (`2024-03-01`), `Season 1/` folders, `Specials`/season 0, and
  absolute numbering when a folder holds a run of numbered files.
- **Music** groups tracks into artist → album with discs (`CD1/`, `Disc 2`, `101`-style
  numbers), album artist and compilations ("Various Artists"), using ID3/FLAC tags when read.
- Watch state: a file counts as watched at 90 %; partly watched items show a resume bar and
  appear in *continue watching* (next unwatched episode included) for 16 weeks.
- When a guess is wrong, **edit** (identify) on a movie, episode or the file list overrides
  type, title, year, show, season and episode for that file. Overrides are kept in the library.

Naming follows the conventions Plex documents for its own libraries, so a well-named torrent
lands where Plex would put it. What this is not:

| Plex | Mote |
| --- | --- |
| Online agents fetch posters, plots, cast, ratings | Posters and summaries from Cinemeta, TVmaze and Apple (titles only, can be turned off); else sidecar images, embedded covers and captured frames |
| Scans a folder on disk | Reads torrent file lists; nothing is downloaded until you play |
| User-made collections and playlists | Collections come from torrents; no editing yet |
| Server, accounts, transcoding | A static page; plays what the browser can decode |

The library blob is versioned (`v:2`); an older v1 library is migrated on first load. Export
the library before upgrading if it matters to you: a page from before this change cannot read
a v2 library and replaces it with an empty one the next time it saves.

## Audiobooks
Audiobooks have their own section beside movies, shows and music, filled by the same rules: file and folder
names, embedded tags, and what a source supplied. An `.m4b`, a name or genre that says audiobook, LibriVox file
names, a folder of numbered chapters or a set of very long untagged files is a book; anything misread can be
switched with **edit** on the album or the book. A book split over many files is shown and played as one: one
length, one seek bar, one place; its files are listed in **files**, and chapters with names on the book's page. Names such as `Author/Series/02 - Title/`, `Author - Title
(Series #2)` and `Author - Title (read by Reader)` fill in the rest. A book resumes where you stopped, from
**continue listening** or its own page, a little earlier the longer you were away, and
keeps a playback speed of its own. Chapters are listed from file names or from the marks inside an `.m4b`. The
moon in the player is a sleep timer; when it stops the book, the player offers the way back to where you last
touched a control. After a big jump it offers the way back too. The end of a book leads to the next of its
series.

Keys while a book is in the player: space or `k` play and pause, left and right 30 seconds, with shift the
chapter before or after.

Summaries, authors, publication dates and missing covers are looked up at Open Library, with Apple Books for
summaries it lacks. They are sent each audiobook's title and author; the audiobooks page has a switch to turn
this off.

Films and shows get a poster, shown instead of a frame captured while playing: films from Cinemeta, shows from
TVmaze (with a summary and genres) or Cinemeta. Cinemeta's posters are loaded from images.metahub.space whenever
they are shown. Albums get a genre and, when they have no picture of their own, a cover from Apple's search. Each
site is sent only the title (and an album's artist); the movies, shows and music pages have a switch to turn this off.

## Plugins
Plugins add search sources, tabs and media types: zip files, or folders in a git
repository with a `mote-plugins.json`. Each runs in a sandbox with only the access you agree to when you
install it, and is removed in one step. Open **plugins** at the top of the page. The standard, the API and
the security model are in [PLUGINS.md](PLUGINS.md). A plugin can also be a plain JSON description of a
site that Mote reads itself, with no code at all: see [SOURCES.md](SOURCES.md). This repository offers two
reference plugins in `plugins/`: Internet Archive search and browse (a definition only), and Subtitles (finds
subtitles for the video that is playing; no account or key).

## Install as an app
On https (or localhost) the page is an installable app: an **install** link appears in the header when the
browser offers it (Chrome, Edge, Android); on iPhone and iPad use Share, then Add to Home Screen. Installed,
it can open `magnet:` links, `.torrent` files and links shared from other apps (Chromium; other browsers
ignore these), and a link reuses the open window.

**Offline:** after one visit online the page itself loads without a network (the service worker keeps
the page's files, about 0.6 MB, plus the 32 MB audio converter once Fix audio has been used). The library,
search, file lists and thumbnails work offline; finding peers does not, and the page says so. Files the
bridge has cached or kept still play through it with no internet. Online, every load checks the site
first, so a new version is used on the next load. Torrent data is never put in the cache.

Text shared into the installed app from another app arrives in the address's query string (the platform
requires it); the page moves it into the fragment at once, and the service worker keeps it from reaching
the server, but if the service worker is not in place that one request does carry it to the server.

## Remote

A phone can be a remote for Mote: arrows and ok (or flick across the ring), back, home, play and pause, skip, seek, the
player's volume, and typing into search from the phone's own keyboard. On the TV's Mote open **devices → remotes → pair a
remote** and scan the code (or send the link). The phone opens the remote app at `remote/`, which installs like Mote itself.
The two talk directly over WebRTC; the public WebSocket trackers only introduce them, and see neither the pairing nor anything
sent after. Mote must be open on the TV, over https. A remote cannot change settings, pair or share, or open new links.

## Run
Needs a secure context (https or localhost) for service workers:

    python -m http.server 8137      # then open http://localhost:8137

Deploy by copying the folder to any static host (GitHub Pages, Netlify, S3).

## Limits (inherent to browsers)
Browsers can only talk to **WebRTC** peers. Swarms with only TCP/UDP peers can't be reached; magnets work when
the swarm has WebTorrent-capable seeds / WebSocket trackers (a few are added automatically) or a web seed (`ws=`).
Playback is limited to what the browser decodes (mp4/h264, webm, mp3, flac, aac, ogg...; mkv often works in Chromium; others: download).

Vendored: `vendor/webtorrent.min.js` and `sw.min.js` (WebTorrent 3.0.21, MIT).

## Bridge
`bridge/` is a small Rust program (librqbit) that makes the real BitTorrent connections (TCP/uTP/DHT/UDP trackers) for the page.

    cd bridge && MOTE_SITE=https://your.site cargo build --release
    ./target/release/mote-bridge          # opens <site>/#b=<port>.<token>, pairing the page

- Loopback only (unless `--lan`), secret per-run token, Host + Origin checks on every route.
- **Cache.** Torrent data is kept on disk as the torrent's own files (sparse, verified by piece hash) in a
  cache directory, so playing something again comes from disk. Each file is `stream` (keep what playback
  fetched), `warm` (fetch it all now, evictable) or `keep` (fetch it all and move it to a keep folder under its
  real name, never evicted). Least recently used torrents are evicted above `--cache-limit` (default 20 GB).
  The magnet of every torrent is kept, even after its data is evicted.
- The page never names a path: the bridge picks the directories (`%LOCALAPPDATA%\Mote`, `~/Library/Caches/Mote`,
  `~/.cache/mote`, Termux `$HOME`; kept files in `Downloads/Mote`), and writes only verified torrent data, the
  torrent's info dict and its index there.
- **Library sync.** The bridge keeps a copy of the page's library in `<data>/library.json`, so every browser
  paired with it (a new browser, a cleared profile, the hosted site and localhost) converges on one library.
  Each item is merged by its last-change time (last writer wins; deletions are tombstones). The bridge stores
  the items as JSON without interpreting them. Not available with `--no-cache`.
- **Plugins.** The bridge does a few things for page plugins that a browser cannot: an outbound HTTP fetch
  (`POST /fetch`) that reaches only public internet addresses (checked on every redirect, connection pinned to
  the checked address, no cookies or credentials forwarded), an SSDP search for media renderers on the LAN
  (media search targets only), and short-lived stream tickets so a TV on the LAN can play one file without the
  token (only with `--lan`). It also stores validated plugin packages (zips, at most 2 MiB each, 64 in all) in
  `<data>/plugins/`; it never unpacks or runs them. Details and limits: [`bridge/API.md`](bridge/API.md).
- **Other bridges.** Off until you turn it on under *bridges*: this bridge can then share its list (names, file lists,
  magnet links; never the files) with other Mote bridges. Those on your home network find it by name and ask; you see the same
  4-digit code on both screens and press *allow* or *deny*. Or hand out a link or its QR code, which works without asking,
  also over Tailscale when this computer has it. Both sides need a bridge, so an iPhone or iPad can only pass a link on.
  The firewall may ask to let the bridge listen on private networks (TCP and UDP 6683).
- With no page connected for 90 s, playback fetching stops; warm/keep downloads finish, then pause. Nothing seeds
  once there is nothing left to fetch.
- Routes and JSON: [`bridge/API.md`](bridge/API.md). Flags: `--site <url>`, `--no-open`, `--lan`, `--cache-dir`,
  `--keep-dir`, `--data-dir`, `--cache-limit <size>`, `--no-cache` (old behaviour: temp dir wiped on exit),
  `--version`. The page falls back to in-browser WebRTC when no bridge answers.

### Downloads
Prebuilt bridges are attached to the latest [release](https://github.com/JaminB/mote/releases/latest). The page offers the
right one for your device (select the `webrtc` indicator), with install steps.

| System | File | Notes |
| --- | --- | --- |
| Windows x64 | `mote-bridge-windows-x64.exe` | Not code-signed: SmartScreen asks once ("More info", "Run anyway"). |
| macOS | `mote-bridge-macos.tar.gz` | Universal (Apple silicon + Intel). Not notarised: fetch with `curl`, or clear quarantine with `xattr -d com.apple.quarantine mote-bridge`. |
| Linux x86-64 | `mote-bridge-linux-x64.tar.gz` | Static (musl), any distribution. |
| Linux ARM64 | `mote-bridge-linux-arm64.tar.gz` | Static (musl). |
| Android ARM64 | `mote-bridge-android-arm64.tar.gz` | Runs inside [Termux](https://termux.dev). Trackers with `https` addresses are not used. |

On macOS, Linux and Android (in Termux):

    curl -LO https://github.com/JaminB/mote/releases/latest/download/<file>
    tar xzf <file>
    ./mote-bridge

iPhone and iPad cannot run a bridge. `SHA256SUMS` is attached to each release.

To publish a release: set `version` in `bridge/Cargo.toml`, merge, then push a tag `bridge-v<version>`.
`.github/workflows/bridge-release.yml` builds every target and attaches the files. The same workflow builds every
target, without publishing, on pull requests that touch `bridge/`. Forks set the repository variable `MOTE_SITE`
to their own page address and change `RELEASES` in `js/platform.js`.

## Fix audio (ffmpeg.wasm)
Browsers can't decode AC3 / E-AC3 / DTS / TrueHD audio (common in MKV WEBRips), so such videos would play silently.
Before playback starts, a hidden muted copy of the video probes whether any audio gets decoded (Chromium: decoded-byte
counter; Firefox: `mozHasAudio`; elsewhere: filename hints). If not, **neither video nor audio starts** until converted audio is
ready:

1. the file is copied into temporary browser storage (deleted on close),
2. ffmpeg.wasm (`vendor/ffmpeg/`, ~32 MB, loaded only on first use) converts the first audio track in 10 s chunks, starting at the
   playhead, to stereo PCM that is scheduled through WebAudio in lock-step with the `<video>`,
3. playback is released once 20 s of audio is ahead; if it ever drops under 3 s (or you seek outside the buffer) both pause
   and resume when 20 s is ahead again. Seek / pause / volume / speed all work; a drift check re-locks the clocks.

Video is never re-encoded. The footer button does the same on demand. Limits: the whole file is fetched before any playback
(for the conversion to read), first audio track only, stereo downmix, single-threaded wasm.

## Phone / other devices on your LAN
    python -m http.server 8137 --bind 0.0.0.0
    ./bridge/target/debug/mote-bridge --lan --site http://<your-pc-ip>:8137

`--lan` listens on all interfaces and prints a pairing link to open on the phone. Without it the bridge is loopback-only.
In LAN mode `Host` may be an IPv4 literal (never a hostname) and `Origin` may be any IPv4 literal on the site's port; the token still
gates everything. Plain http means the page is not a secure context there, so in-page WebTorrent (service worker) and
Fix audio (OPFS) are unavailable on the phone; bridge playback works. Allow both programs through the Windows firewall.

## Development
    npm ci
    npm run check        # eslint + unit tests with enforced coverage + plugin checks + build dist/

Bridge: `cd bridge && cargo fmt --check && cargo clippy --all-targets --locked -- -D warnings && cargo test --locked`.

CI (`.github/workflows/ci.yml`) runs all of the above on every PR and deploys `dist/` to GitHub Pages from `main`.
The rules for contributing (tests and coverage are gates) are in [CLAUDE.md](CLAUDE.md).
