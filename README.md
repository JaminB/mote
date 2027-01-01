# Mote

Mote is a small media center for BitTorrent, made for watching, listening and reading. Paste a magnet link or open a `.torrent` file and it starts playing while it downloads. What you add sorts itself, from file names and tags, into films, shows (by season and episode), music (by album) and books (ebooks and audiobooks), with posters and details looked up for you. Mote remembers where you stopped and plays the next episode. It has a search with filters, subtitles, a phone remote, a fix for sound your browser cannot play, and plugins that add places to search.

**Open it:** [mote.watch](https://mote.watch/) (its first address, [jaminb.github.io/mote](https://jaminb.github.io/mote/), still works; with the bridge, mote.watch needs bridge 0.10.1)

**Read how to use it:** [the documentation](https://mote.watch/docs/), also in [`docs/`](docs/README.md): getting started, the library and search, playing, remotes, plugins, backups and offline use, the bridge, other devices and sharing, privacy, troubleshooting, and a page for developers.

## How it is built

Mote itself is a set of static files that runs in your browser. There is no Mote server, no account and no database: your library is kept in your browser, and by the bridge on your computer when you use one. Because it is only files, it can be served from anywhere that serves files: GitHub Pages (where the copy above lives), a storage bucket such as Amazon S3, or a folder on your own computer. See [Hosting it yourself](docs/getting-started.md#hosting-it-yourself).

The **bridge** is the one program you install: a small one, with no administrator rights needed, for Windows, macOS, Linux and Android (Termux). It joins ordinary BitTorrent swarms for the page (peers over TCP, trackers, the DHT) and keeps what it fetched in a cache on disk. Most torrents need it. Without it the page fetches torrents itself, but a browser can reach only WebRTC peers, and most swarms have none. Get it from the page, or from the [latest release](https://github.com/JaminB/mote/releases/latest). See [The bridge](docs/bridge.md).

The page talks to the bridge on your own computer. Your library and what you watch never go to a Mote server, because there is none. Beyond that, the page loads its own files from wherever it is hosted, looks up posters and details by title at a few public sites (on unless you turn it off), uses public WebSocket trackers when it plays without the bridge or pairs a phone remote, and lets plugins you install reach the sites they declared. [Privacy](docs/privacy.md) lists every host and what each one sees. The only media this repository names or ships as an example is openly licensed: the sample is Sintel (Blender Foundation, CC BY).

## What it does not do

It plays only what the browser can decode (MP4/H.264, WebM, MP3, AAC, FLAC, Ogg; many `.mkv` files in Chromium), with AC3/DTS sound converted in the page. It does not transcode video, scan folders on your disk, or run on a server. iPhone and iPad cannot run the bridge. Only the Windows bridge has been run by hand; [AGENTS.md](AGENTS.md) names the files that list every known gap.

## Development

```
npm ci
npm run check        # lint, unit tests with enforced coverage, plugin checks, build dist/
python -m http.server 8137 --bind 127.0.0.1
```

The bridge (`bridge/`, Rust): `cargo fmt --check && cargo clippy --all-targets --locked -- -D warnings && cargo test --locked`, and `cargo run -- --site http://127.0.0.1:8137` to pair it with a local page. Its HTTP contract is [bridge/API.md](bridge/API.md). Plugins: [PLUGINS.md](PLUGINS.md) and [SOURCES.md](SOURCES.md).

The rules for changes (tests and coverage are gates; every user-visible change updates `docs/`) are in [AGENTS.md](AGENTS.md). CI runs everything on each pull request and deploys `dist/` to GitHub Pages from `main`.

To publish a bridge release: set `version` in `bridge/Cargo.toml`, merge, then push a tag `bridge-v<version>`; `.github/workflows/bridge-release.yml` builds every target and attaches the files. Forks set the repository variable `MOTE_SITE` to their own page address and change `RELEASES` in `js/platform.js`.

License: MIT. Vendored: WebTorrent and ffmpeg.wasm (`vendor/`). The bridge is built with a modified copy of [librqbit](https://github.com/ikatson/rqbit) (Copyright 2021 Igor Katson, [Apache License 2.0](https://github.com/JaminB/rqbit/blob/mote-helpers/LICENSE)); the changes are in [our fork](https://github.com/JaminB/rqbit/tree/mote-helpers).
