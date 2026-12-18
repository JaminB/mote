# Mote bridge HTTP API

For whoever writes the page against the bridge. Everything here is what the code in
`bridge/src/api.rs`, `bridge/src/store.rs` and `bridge/src/library.rs` does today.

## Pairing and access

The bridge prints and opens `<site>/#b=<port>.<token>`. Every route is
`http://127.0.0.1:<port>/<token>/...`.

- Wrong or missing token: `404` with an empty body.
- `Host` must be `127.0.0.1:<port>` or `localhost:<port>` (with `--lan`, also `<IPv4>:<port>`). Otherwise `403`.
- `Origin`, when present, must be the site (with `--lan`, also `http://<IPv4>:<site port>`). Otherwise `403`.
- CORS allows `GET, POST, PUT, DELETE`, request headers `Range, Content-Type`, and exposes
  `Content-Range, Content-Length, Accept-Ranges`. Preflights are answered.
- Any request that passes the guard counts as "the page is in touch" (see the dead-man switch below).

Errors other than the guard are `text/plain` messages with these codes:

| Code | Meaning |
| --- | --- |
| 400 | Bad info-hash, bad body, bad query, unsafe file names in the torrent, bad library id |
| 404 | Unknown torrent or file index; file is not kept (for `/kept`); no stored library document |
| 409 | Conflict: cache off (`--no-cache`), warm larger than the cache limit, torrent being read, kept files need an explicit choice, library sync unavailable |
| 413 | `POST /library` body over 16 MiB (axum's plain-text message) |
| 416 | Range not satisfiable (`Content-Range: bytes */<len>`) |
| 500 | Internal error (disk, librqbit) |
| 504 | No metadata from peers within 60 s |

`{hash}` is the 40-character hex info-hash (any case accepted; responses are lowercase).
`{i}` is the file index in the torrent's file list.

## Modes

Every file has one mode. The default is `stream`.

| Mode | Fetches | Where it lives | Evicted |
| --- | --- | --- | --- |
| `stream` | Only while the page reads the file (and for 30 s after the last read). Pieces already fetched stay in the cache. | cache dir | yes, least recently used first |
| `warm` | The whole file, in the background, even with no page connected. The torrent pauses when done. | cache dir | yes, once complete (never while warming) |
| `keep` | The whole file, even with no page connected. When complete, the file is moved to the keep dir under its real name. | keep dir | never |

The magnet (with trackers) of every torrent the bridge has seen is kept in the index until
the torrent is forgotten (`DELETE` without `scope=cache`). Eviction and `scope=cache` never
remove it.

## Routes

### `POST /{token}/t`

Body: a magnet link, an `http(s)://` URL of a `.torrent`, or raw `.torrent` bytes.

Returns the metadata (same shape as before, plus `magnet`). If the bridge already knows the
torrent (in the index), no peers are needed for metadata, even after eviction.

```json
{
  "infoHash": "08ada5a7a6183aae1e09d831df6748d566095a10",
  "name": "Sintel",
  "length": 129302391,
  "announce": ["udp://tracker.opentrackr.org:1337", "udp://explodie.org:6969"],
  "magnet": "magnet:?xt=urn:btih:08ada5a7a6183aae1e09d831df6748d566095a10&dn=Sintel&tr=udp%3A%2F%2Ftracker.opentrackr.org%3A1337&tr=udp%3A%2F%2Fexplodie.org%3A6969",
  "files": [
    { "path": "Sintel/Sintel.de.srt", "length": 1652 },
    { "path": "Sintel/Sintel.mp4", "length": 129241752 }
  ]
}
```

Multi-file paths start with the torrent name (as WebTorrent does). Errors: `400` (bad input,
or a file name this OS cannot store safely), `504` (no metadata within 60 s).

### `GET /{token}/state`

The cache and every known torrent. This is how the page lists cached and kept content after
a restart (of the page or of the bridge).

```json
{
  "cache": {
    "dir": "C:\\Users\\a\\AppData\\Local\\Mote\\Cache",
    "used": 129302391,
    "limit": 20000000000,
    "persistent": true
  },
  "keepDir": "C:\\Users\\a\\Downloads\\Mote",
  "torrents": [
    {
      "infoHash": "08ada5a7a6183aae1e09d831df6748d566095a10",
      "name": "Sintel",
      "magnet": "magnet:?xt=urn:btih:08ada5a7…&dn=Sintel&tr=…",
      "lastUsed": 1797616425,
      "added": 1797616100,
      "cached": true,
      "state": "paused",
      "files": [
        { "path": "Sintel/Sintel.mp4", "length": 129241752, "mode": "warm",
          "have": 129241752, "complete": true, "localPath": null },
        { "path": "Sintel/poster.jpg", "length": 46115, "mode": "keep",
          "have": 46115, "complete": true,
          "localPath": "C:\\Users\\a\\Downloads\\Mote\\Sintel\\poster.jpg" }
      ]
    }
  ],
  "library": { "available": true, "rev": 42, "items": 118, "attachments": 97,
               "tombstones": 6, "bytes": 1840221 }
}
```

- `library`: see [Library sync](#library-sync). `items`: live main documents (info-hash and
  singleton ids); `attachments`: live attachment documents; `tombstones`: deleted documents of
  either kind still remembered; `bytes`: size of `library.json` on disk (0 before the first
  save). With `available: false` every number is 0.
- `used`: verified bytes in the cache directory (kept files not included). `limit` is `null`
  and `keepDir` is `null` with `--no-cache`.
- `state`: `unloaded` (no data loaded, e.g. after eviction), `checking` (librqbit is verifying
  data on disk), `paused`, `live` (connected to peers), `error`.
- `have`: verified bytes of the file on disk. `complete`: `have >= length`.
- `localPath`: only for kept files that exist; for display only. The page can never send a path.
- `cached`: the cache directory may hold data for this torrent.

### `GET /{token}/t/{hash}/{i}`

File bytes. Same as before: `Range` (`bytes=a-b`, `a-`, `-n`; first range only) gives `206`
with `Content-Range`; `?dl=1` adds `Content-Disposition: attachment`. `Cache-Control: no-store`.
`Content-Type` is a media type by extension, never HTML or SVG.

- A kept file is read straight from the keep directory: no torrent, no peers.
- Otherwise the torrent is loaded if needed (from stored metadata, no peers needed), the
  file is selected, and the torrent is resumed if any requested piece is missing. Reads wait
  for missing pieces.
- Reading marks the file as being played: it keeps fetching while there are readers and for
  30 s after the last one ends. The torrent's `lastUsed` is updated (eviction order).

### `GET /{token}/t/{hash}/{i}/have`

Byte ranges of the file verified on disk, for drawing cached ranges on the seek bar.
Ranges are `[start, end)`, sorted and merged. Derived from the piece bitfield, so a piece
shared with a neighbouring file counts for both.

```json
{ "length": 129241752, "have": 1835008, "complete": false, "checking": false,
  "ranges": [[909620, 2744628]] }
```

`checking: true` (with empty `ranges`) while librqbit verifies data after a restart or a
move; poll again. A torrent that is not loaded returns empty ranges. Cost is small (one
bitfield copy); polling every 2-5 s while the player is open is fine.

### `PUT /{token}/t/{hash}/{i}/mode` and `PUT /{token}/t/{hash}/mode`

Body: `{"mode":"stream"}`, `{"mode":"warm"}` or `{"mode":"keep"}` (`Content-Type:
application/json`; the bridge does not check the header). The first form sets one file, the
second every file of the torrent. Returns the torrent as in `/state` (one element of
`torrents`).

- `warm` / `keep` start fetching at once, page or no page.
- `keep` → `stream`/`warm` on a kept file moves it back from the keep directory into the
  cache, then librqbit re-verifies it (pieces shared with neighbouring files whose data is
  gone are fetched again when needed).
- Errors: `400` bad body, `404` unknown torrent/file, `409` cache off (`--no-cache` accepts
  only `stream`), `409` warm of more bytes than the cache limit, `409` keep→other while the
  torrent is being read (retry when playback stops).

### `DELETE /{token}/t/{hash}`

| Query | Effect |
| --- | --- |
| *(none)* or `scope=all` | Forget the torrent: cached data, stored metadata and index entry (magnet) are deleted. If it has kept files, `409` unless `kept=` is given. |
| `scope=all&kept=leave` (or `kept=leave`) | Forget; kept files stay on disk, no longer tracked. |
| `scope=all&kept=delete` (or `kept=delete`) | Forget and delete the kept files too. |
| `scope=cache` | Drop only the cached data. Index entry, magnet and kept files stay. Warm files become `stream`. `kept=` is refused here (`400`). |

`204` on success; `404` unknown torrent; `409` while the torrent is being read (cache data
in use) or kept files need a choice.

Note for the page: closing a torrent in the UI should **not** call `DELETE` any more (that
would throw the cache away). Just stop reading; the bridge stops fetching after 30 s and
pauses the torrent. Use `scope=cache` for "remove from cache" and the plain form for
"forget".

### `DELETE /{token}/t/{hash}/{i}/kept`

Delete one kept file from the keep directory (and empty folders the bridge created for it).
The file becomes `stream`. `204`; `404` if the file is not kept.

### `GET /{token}/events`

Server-sent events, one `data:` line per second: a JSON object keyed by info-hash, for every
torrent loaded in librqbit (not for unloaded/evicted ones: use `/state`).

```json
{ "_lib": 42,
  "08ada5a7a6183aae1e09d831df6748d566095a10": {
    "peers": 2, "down": 1917543, "up": 0,
    "have": 1835008, "files": [0,0,0,0,0,1835008,0,0,0,0,0], "err": null,
    "state": "live",
    "onDisk": 1835008,
    "fromPeers": 1900544,
    "serving": { "5": { "readers": 1, "fromDisk": 760556, "fromPeers": 239444,
                        "waiting": false, "source": "disk" } }
} }
```

| Field | Meaning |
| --- | --- |
| `_lib` | Top-level, beside the info-hashes: the library's current `rev`. Present only when library sync is available. When it differs from the `rev` the page last saw, another tab or browser changed the library: `GET /library?since=<that rev>`. It is not a 40-hex key, so code that looks every key up as a torrent ignores it. |
| `peers`, `down`, `up` | Live peers, download/upload speed in bytes/s (0 when paused). |
| `have` | Unchanged legacy field: verified bytes of the *selected* files. Use `onDisk`. |
| `files` | Verified bytes on disk per file index. |
| `err` | librqbit error text or `null`. |
| `state` | `checking`, `paused`, `live`, `error`. |
| `onDisk` | Verified bytes of the torrent on disk (cache). |
| `fromPeers` | Bytes fetched from peers by this bridge run (resets on bridge restart). |
| `serving` | Per file index read in the last 30 s. `fromDisk`: bytes served that were already on disk when asked for. `fromPeers`: bytes served only after waiting for peers. Both count since the bridge started. `waiting`: a read is waiting for peers right now. `source`: where the most recent chunk came from (`disk` or `peers`). `readers`: open HTTP responses. Kept files always count as `disk`. |

"Cache versus peers" for the player: `fromDisk / (fromDisk + fromPeers)` of the file being
played, plus `waiting` for "buffering from peers", and `/have` ranges on the seek bar.

## Library sync

The bridge keeps a mirror of the page's library so that every browser paired with it (a new
browser, a cleared profile, the hosted site and `localhost`) converges on one library. It
stores documents it does not interpret.

### Documents

Each item is a JSON object. The bridge reads only three fields; everything else is kept as
sent and returned unchanged (only whitespace outside strings is removed), so the page can
change its schema without a bridge release.

| Field | |
| --- | --- |
| `h` | Id, a string. One of: an info-hash (40 lowercase hex), a singleton (`_` + 1-16 lowercase letters, e.g. `_cols`), or an attachment of a torrent (40 lowercase hex + `.` + 1-8 lowercase letters, e.g. `<hash>.th`). Anything else is rejected. |
| `u` | Last change, ms since the epoch: a non-negative integer (`1.5`, `"1"`, `-1` are rejected). |
| `x` | Present and truthy (JavaScript truthiness: not `false`, `0`, `""`, `null`) = a tombstone: the item was deleted. |

Attachment documents carry heavy data (thumbnails and the like) the page fetches one at a
time with `GET /library/{id}`; the page's own store holds only main documents.

### Merge rule

Per id, last writer wins by `u`:

- An incoming item replaces the stored one only if its `u` is strictly greater. On a tie the
  stored copy stays; if the two differ in content, the stored copy is returned to the page.
- A tombstone is an item like any other, so a deletion propagates and an older live copy
  cannot bring a deleted item back; a live item with a newer `u` does (re-adding).
- An incoming `u` later than the bridge's clock is clamped to the bridge's clock, in the
  stored document too, and the clamped document is returned to the page so it adopts it.
  A clamped document is re-serialised by the bridge, so its keys may come back in another
  order; it is the only case where the bridge rewrites a document.
- When a torrent's main document (`<hash>`) becomes a tombstone, each of its live attachment
  documents (`<hash>.*`) is replaced by a tombstone the bridge writes itself,
  `{"h":"<hash>.th","u":U,"x":1}` with `U` = the larger of the two `u`s. Tombstoned, not deleted
  outright, so a stale attachment copy from another browser loses by `u` even after the torrent
  is re-added. An attachment sent live with a `u` not newer than its torrent's stored tombstone
  is stored as such a tombstone too, and that tombstone is returned to the page. These
  bridge-written tombstones are not counted in `accepted` and are not returned to the page
  that deleted the torrent (it deletes its own); other pages see them through `GET`.
- Items are merged in request order; an id sent twice in one request is merged twice.
- `rev` is a counter that goes up by exactly one for each request that changed anything (an
  identical request applied twice changes nothing and keeps `rev`). Every stored item
  remembers the `rev` at which it last changed. `rev` is saved with the library and never goes
  down for the same `library.json`; if the page sees a lower `rev` than it saw before, the file
  was reset (set aside as unusable or deleted): send a `full` push.
- Tombstones whose `u` is more than 180 days old are dropped when the library is saved. After
  that, an older live copy still held by a browser that has not connected for 180 days can
  come back.

### Limits

| Limit | Value | Over it |
| --- | --- | --- |
| Request body | 16 MiB | `413`, nothing merged |
| One item (compact JSON) | 256 KiB | that item is rejected, the rest applies |
| Items (tombstones and attachments included) | 50,000 | new ids are rejected (`library full`); existing ids still update |
| All items together | 256 MiB | the item that would cross it is rejected (`library full`) |

### `POST /{token}/library`

```json
{ "full": true,
  "items": [ { "h": "08ada5a7a6183aae1e09d831df6748d566095a10", "u": 1797616425000, "n": "Sintel" },
             { "h": "_cols", "u": 1797616000000, "w": [1, 2] } ] }
```

`full: true` means "this is everything I have" (sent when the page connects); `full: false`
is an incremental push of changed items.

```json
{ "rev": 7, "accepted": 1,
  "rejected": [ { "h": "nope", "why": "bad id" } ],
  "items": [ { "h": "_cols", "u": 1797616900000, "w": [3] },
             { "h": "dd8255ecdc7ca55fb0bbf81323d87062db1f6d1c", "u": 1797616000000, "x": 1 } ] }
```

- `accepted`: incoming items that created or replaced a stored item.
- `rejected`: one entry per refused item, in request order. `h` is the item's `h` when it is a
  string, else `null`. `why` is one of `not an object`, `h must be a string`, `bad id`,
  `u must be a non-negative integer (ms)`, `item larger than 256 KiB`,
  `library full (50000 items)`, `library full (256 MiB)`. A refused id is treated as sent, so
  the stored copy is not pushed over the page's copy.
- `items`: stored documents the page should adopt, sorted by id: every sent item that lost (an
  older `u`, or a tie with different content), every sent item that was clamped or that was a
  live attachment of a deleted torrent, and, when `full` is true, every stored **main** document
  (tombstones included) whose id was not in the request. Attachment documents are never
  included for not being in the request. Sent items that won, or were identical, are not
  returned.
- Errors: `400` body is not JSON or not `{"full": bool, "items": [...]}`; `409` library sync
  unavailable; `413` body over 16 MiB.

### `GET /{token}/library?since=<rev>&att=0|1`

```json
{ "rev": 7, "items": [ { "h": "_cols", "u": 1797616900000, "w": [3] } ] }
```

Every stored item (tombstones included) whose last change is after `since`, sorted by id.
`since` omitted, empty or `0`: everything. `att=0` leaves attachment documents out; absent
or `att=1` includes them. `400` for a `since` that is not a non-negative integer or an `att`
other than `0`/`1`; `409` unavailable.

### `GET /{token}/library/{id}`

One stored document, as JSON, exactly as `GET /library` would return it. A tombstone is
returned too (the page tells deleted from absent by `x`). `404` only when nothing is stored
under the id; `400` for an id that is not a valid library id; `409` unavailable.

### Availability

Library sync needs the bridge's persistent data directory. It is unavailable (`409` on every
library route, `library.available: false` in `/state`, no `_lib` in `/events`) when:

- the bridge runs with `--no-cache`: it then uses a temp directory for everything and
  **ignores** `--data-dir`, `--cache-dir` and `--keep-dir`;
- another bridge holds the data directory's lock (the second bridge runs as `--no-cache`);
- `library.json` is unusable and could not be moved aside (the bridge says so at startup and
  does not overwrite it).

## Flags

| Flag | Default | |
| --- | --- | --- |
| `--site <url>` | built-in `MOTE_SITE` | Page origin to pair with |
| `--no-open` | | Do not open the browser |
| `--lan` | | Listen on all interfaces (IPv4 literal Host/Origin) |
| `--cache-dir <abs path>` | per OS, below | Cached torrent data |
| `--keep-dir <abs path>` | per OS, below | Kept files |
| `--data-dir <abs path>` | per OS, below | Index and stored metadata |
| `--cache-limit <size>` | `20GB` | `500MB`, `1.5GiB`, bytes… (decimal units, `KiB/MiB/GiB/TiB` binary) |
| `--no-cache` | | Old behaviour: temp dir, wiped on exit, `stream` only, everything dropped 90 s after the page goes away |
| `--version` | | |

Defaults:

| OS | data | cache | keep |
| --- | --- | --- | --- |
| Windows | `%LOCALAPPDATA%\Mote` | `%LOCALAPPDATA%\Mote\Cache` | `%USERPROFILE%\Downloads\Mote` |
| macOS | `~/Library/Application Support/Mote` | `~/Library/Caches/Mote` | `~/Downloads/Mote` |
| Linux | `$XDG_DATA_HOME/mote` or `~/.local/share/mote` | `$XDG_CACHE_HOME/mote` or `~/.cache/mote` | `$XDG_DOWNLOAD_DIR/Mote` or `~/Downloads/Mote` |
| Android (Termux) | `~/.local/share/mote` | `~/.cache/mote` | `~/storage/downloads/Mote` if `termux-setup-storage` was run, else `~/Downloads/Mote` |

The cache and keep directories must not contain each other (startup error). If another bridge
already uses the data directory (lock file), the second one runs as `--no-cache` and says so.

## On disk

```
<data>/index.json              the index (JSON, written to index.json.tmp then renamed)
<data>/torrents/<hash>.info    the torrent's info dict (what the info-hash is the SHA-1 of)
<data>/lock                    held while a bridge runs
<data>/library.json            the library mirror (written to library.json.tmp then renamed)
<cache>/<hash>/<file path>     torrent files, sparse, as in the torrent (no name folder)
<cache>/.session/              librqbit's session: torrent list + piece bitfields (fastresume)
<keep>/<torrent name>/<path>   kept files of a multi-file torrent
<keep>/<file name>             kept file of a single-file torrent
```

Names in the keep directory are sanitised for every OS (`<>:"/\|?*`, control characters,
reserved Windows names, trailing dots/spaces, length). An existing file is never overwritten:
` (1)`, ` (2)`… is added.

## What survives a restart

- The index: every torrent's magnet, name, file list, modes, last use, kept paths.
- Cached data, with librqbit's per-torrent piece bitfield, so nothing is re-hashed in full
  (a sample of pieces is re-checked). After a hard kill up to 16 MiB of recent pieces per
  torrent may be forgotten and fetched again.
- Torrents with cached data are loaded paused; unfinished `warm`/`keep` files resume at once.
- A kept file deleted or moved by the user is no longer listed as kept (its mode becomes
  `stream`); the bridge does not fetch it again on its own.
- An unreadable or newer `index.json` is renamed `index.json.unusable-<time>` and the bridge
  starts with an empty index, then rebuilds entries for every torrent librqbit still has
  (modes reset to `stream`). An unreadable `.session` is renamed `.session.unusable-<time>`.
  Nothing is deleted in either case.
- The library mirror: every document, its `rev`, and the library `rev`. It is written at most
  every 2 s while it changes and once more on a clean exit (Ctrl+C, closing the console,
  SIGTERM); a hard kill can lose the last 2 s of changes, which the page still holds and pushes
  again on its next `full` push. An unreadable `library.json`, or one written by a newer bridge
  (`"v"` other than 1), is renamed `library.json.unusable-<time>` and the bridge starts with
  an empty library (`rev` 0); nothing is deleted. File shape:
  `{"v":1,"rev":7,"items":[{"r":3,"d":{…the document…}}, …]}` (`r`: the `rev` at which the
  item last changed).
- With no page in touch for 90 s, reading stops; `warm`/`keep` downloads continue until done,
  then the torrent pauses. A torrent with nothing to fetch is always paused, so the bridge does
  not sit seeding.
