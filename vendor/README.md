# Vendored third-party code

These files are copied unmodified from npm so the page needs no build step. They keep their own
licences; Mote's MIT licence (`/LICENSE`) covers only Mote's own code.

| Files | Package | Version | Licence |
|---|---|---|---|
| `webtorrent.min.js`, `/sw.min.js` | [webtorrent](https://github.com/webtorrent/webtorrent) | 3.0.21 | MIT |
| `ffmpeg/*.js`, `ffmpeg/empty.mjs` | [@ffmpeg/ffmpeg](https://github.com/ffmpegwasm/ffmpeg.wasm) | 0.12.15 | MIT |
| `ffmpeg/ffmpeg-core.js`, `ffmpeg/ffmpeg-core.wasm` | [@ffmpeg/core](https://github.com/ffmpegwasm/ffmpeg.wasm) | 0.12.10 | **GPL-2.0-or-later** |

`@ffmpeg/core` is a WebAssembly build of [FFmpeg](https://ffmpeg.org) and is distributed here under
the GPL, version 2 or later. Its corresponding source is the `ffmpeg.wasm` repository at the tag
matching the version above. It is loaded only when "Fix audio" runs, as a separate program in a
worker; Mote's own code does not link against it. To ship Mote without any GPL component, delete
`vendor/ffmpeg/` (Fix audio then stops working; everything else is unaffected).

Never edit these files. To update one, replace it with the published file and bump the version here.
