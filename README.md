# Mote

A web page that plays films, shows, music and audiobooks from magnet links and `.torrent` files, and keeps a library of them. There is no server and no account: the page is static, and what you add is kept in your browser, and also by the bridge on your computer when you use one (a copy of the library and the data it fetched).

**Open it:** [jaminb.github.io/mote](https://jaminb.github.io/mote/)

**Read how to use it:** [the documentation](https://jaminb.github.io/mote/docs/), also in [`docs/`](docs/README.md): getting started, the library and search, playing, the bridge, privacy and troubleshooting.

## Two ways to run it

- **In the browser alone.** The page fetches torrents itself (WebTorrent over WebRTC). A browser can reach only WebRTC peers, and most swarms have none, so many torrents find nobody this way.
- **With the bridge.** A small program for Windows, macOS, Linux and Android (Termux) that makes ordinary BitTorrent connections for the page and keeps what it fetched on disk. Most torrents need it. Get it from the page, or from the [latest release](https://github.com/JaminB/mote/releases/latest). See [The bridge](docs/bridge.md).

What Mote sends where is in [Privacy](docs/privacy.md). The only media this repository names or ships as an example is openly licensed: the sample is Sintel (Blender Foundation, CC BY).

## What it does not do

It plays only what the browser can decode (MP4/H.264, WebM, MP3, AAC, FLAC, Ogg; many `.mkv` files in Chromium), with AC3/DTS sound converted in the page. It does not transcode video, scan folders on your disk, or run on a server. iPhone and iPad cannot run the bridge. Only the Windows bridge has been run by hand; [CLAUDE.md](CLAUDE.md) lists every known gap.

## Development

```
npm ci
npm run check        # lint, unit tests with enforced coverage, plugin checks, build dist/
python -m http.server 8137 --bind 127.0.0.1
```

The bridge (`bridge/`, Rust): `cargo fmt --check && cargo clippy --all-targets --locked -- -D warnings && cargo test --locked`, and `cargo run -- --site http://127.0.0.1:8137` to pair it with a local page. Its HTTP contract is [bridge/API.md](bridge/API.md). Plugins: [PLUGINS.md](PLUGINS.md) and [SOURCES.md](SOURCES.md).

The rules for changes (tests and coverage are gates; every user-visible change updates `docs/`) are in [CLAUDE.md](CLAUDE.md). CI runs everything on each pull request and deploys `dist/` to GitHub Pages from `main`.

To publish a bridge release: set `version` in `bridge/Cargo.toml`, merge, then push a tag `bridge-v<version>`; `.github/workflows/bridge-release.yml` builds every target and attaches the files. Forks set the repository variable `MOTE_SITE` to their own page address and change `RELEASES` in `js/platform.js`.

License: MIT. Vendored: WebTorrent and ffmpeg.wasm (`vendor/`).
