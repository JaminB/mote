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
5. **The page persists five things and nothing else:** the library index (localStorage keys under
   `mote:db:`: a manifest plus deflate-compressed segments, metadata only; its `t` and `tc` say which pictures this
   browser holds and which of them are a file's own cover, never synced or exported; a file's override may hold `use`,
   the source the user chose for the item's details, and `pick`, the work the user picked by hand at a lookup site as that
   site's own short id, checked by `matchpick.js` (`movie:tt…`, `show:tm…`/`show:tt…`, `album:<digits>`, `book:OL…W`); both
   sync and export as an edit; a document with `nw` is no torrent though its id looks like an info-hash: `sourceOf` in `netitem.js` alone
   decides what an item is fetched as, never a magnet for such a one (its link for others is the network's own, asked of the bridge, never built by the page), and no page takes `nw` off a document; the playlists beside it, one key each,
   `mote:pl:<id>` with the id `_pl` + 12 letters, never in the library's segments: `playlist-store.js`, `playlists.js`: `{ h, u, n, c, r, e }`, at most
   200 lists of 1,000 songs, 240 KiB of UTF-8 each, 1.25 million stored characters together; checked again when read, synced like a torrent's
   document (two browsers changing one list at once: the last writer wins), exported with the edits. Its keys must never be one of `LOCAL` in
   `docs.js`, nor `x`: pages already out there strip `LOCAL` from every document. A list is never why the library cannot be saved: when it needs
   the room, list keys are taken away and put back as far as they fit in one synchronous step, and the rest wait in memory, `playlistState()`; and for the moment between a page that goes and the next start one key per page,
   `mote:late:<random>`, with the settings, entries and playlists that page had not saved yet, the first thing to make room for a save: `late.js`), the bridge pairing
   (`mote:bridge`), one IndexedDB database (`mote`) holding each torrent's full file list and
   thumbnails and, in the stores `plugins`, `pdata` and `pmeta`, installed plugin packages (checked by
   `plugin-package.js` before they are stored), each plugin's settings and its own bounded data (5 MiB,
   wiped on removal), added plugin repositories, the disk-copy bookkeeping and the networks whose last plugin left while the bridge did not answer (ids, under the sum of its token), and, in the store `books`, what was looked up
   about each audiobook (`bookinfo.js`: summary, author, dates, a small cover, the pick it answers; checked again when read, never
   synced or exported), and, in the store `info`, what was looked up about each film, show and album (`mediainfo.js`:
   summary, genre, year, a small picture or the checked address of a Cinemeta poster (exactly
   `https://images.metahub.space/poster/medium/tt<digits>/img`, which the page shows by address and never reads), and the
   question it answers and the id of the work found; checked again when read, never synced or exported),
   the remotes' pairings (`pad-pair.js`, checked again when read, never synced or exported): `mote:pads` on the page (its room
   and each paired remote's id, key, name, whether the owner renamed it, times and the install id that claimed it) and `mote:pad` in the remote app at
   `remote/` (its own install id, its name, vibrate on or off, `surf`: the touchpad or the ring (a new install starts
   with the touchpad; a record from before `surf` loads unchanged and keeps the ring, `surfOf`), and each paired page's room, id, key and name,
   and the hint `h` where its bridge answers (private IPv4 addresses and a port only, `decodeHint` in `pad-meet.js`);
   the playing item's pictures a page sends it are held in memory only, at most 4, never stored),
   how many things each linked Mote had removed here that can be put back, as last heard (`mote:back-seen` in `instep.js`:
   `{ id: count }`, checked again when read, never synced or exported; only a rise is said),
   the music to come back to after a reload (`comeback.js`, checked again when read, never synced or exported, at most 64 KB): `mote:now`,
   the song, its order and history, and the queue; the first thing dropped when the library or a playlist does not fit,
   and one Cache Storage cache (`mote-shell`, written only by `sw.js`) holding copies of
   the page's own files and the vendored libraries exactly as the site served them. Never file
   contents: no torrent data, no WebTorrent stream response and no bridge response is ever cached.
   What may enter the cache is decided only by `decide()` in `js/swpolicy.js` (same origin, inside
   the scope, GET, no Range header, not under `webtorrent/`, a fixed list of shell paths: the page's, the remote
   app's and the docs' own files), with a
   test for every case; widening it needs a test for the case it admits. Plugin code is never cached
   or loaded as a page file: it lives only in IndexedDB and runs only in the sandbox (rule 10). The
   database is opened without a version and upgraded by one only when a store is missing (`idb.js`,
   tested from an older database keeping its data). The old single blob
   `mote:library:v1` is read for migration only. `mote:door-proof` (`proofStore` in
   `door.js`; never synced or exported) is the proof of the last new pairing made in this browser, 64 hex letters: written right after the 202, read by every tab before a press, without a time limit. It
   goes only when the bridge of an accepted link has answered, an answer that fits it has connected, or a newer pairing takes its place.
   `mote:door-note` (`noteStore`, the same way) is the `tokenSum` of the bridge whose notice was shown here and not answered yet, never the token; it goes with **ok** or **turn it off**.
   `mote:gate` (`gateMemory` in `gate.js`; never synced or exported) says that the bridge this browser is paired with holds torrents to a VPN or a proxy, or stopped them, or still waits for the choice before the first torrent; no bridge before 0.11 ever sets it.
   While it is there and the bridge does not answer, this browser starts no torrent itself and sends no plugin request, plugin picture or repository request itself (`getClient` in `engine.js`, `goDirect` in `app.js`).
   It goes only when a whole answer of that bridge says that nothing is held and that the owner had set something there at some time (`set: true`), or by **use Mote without it**. Beside an open gate with `set: false` (the bridge lost its record, or it is a new one) it stays and the page asks the owner; a missing or malformed answer, a pairing link, a new pairing and undo never take it away. In `sessionStorage`, for
   one tab: `mote:link`, a bridge's link that waits (`linkKeeper`), until it is taken, refused, replaced, or only the old bridge answers. Changing the shape of the localStorage or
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
   A network's own link is no share link and is never shortened: a short link carries it as it is, at most 2,048 bytes.
8. **The bridge is loopback-only by default and the page cannot name a path.** Every route needs the
   token, a loopback `Host` and the site's `Origin` (one of at most two built in, `MOTE_SITE` and `MOTE_SITE_ALSO`, compared
   whole; with `--site` exactly that one: `sites` in `lib.rs`; inside Mote's app exactly the app's own page, and port and
   token are new at each start, held in memory only, never written or logged: `host.rs`), with exactly one exception: `GET`/`HEAD /s/{ticket}/{name}`
   (`tickets.rs`), which a media renderer on the LAN uses without the token or an `Origin`. It answers only
   with `--lan`, only for an IPv4-literal `Host` with the bridge's port, only to a private (RFC 1918) or loopback
   peer, never with CORS headers, and only for a live ticket: 128 bits from the OS RNG, issued by a token-guarded
   request, naming exactly one file of one torrent, read-only, expiring after 12 h and at exit, revocable, at
   most 16. The one other exception is the **share listener** (`share.rs`, `share_router` in `api.rs`), for
   other Mote bridges: off until the user turns it on (`--share` at start-up, or `PUT /share` from the page;
   it then starts again at start-up while `<data>/share.json` says on; with no home or Tailscale address yet, or its saved
   port taken, `api::keep_up` keeps trying until the exit begins (`PUT /share` saves such a wish only with
   `"wait": true`; without it, as an older page sends, it fails and saves nothing), at most every 2 s and at least every 30 s, and a failure
   never turns it off, `steady.rs`), a separate listener on its own port
   with exactly seven routes. The first is `GET`/`HEAD /guest/{key}/list`: metadata only, from the bridge's own index
   (info-hashes, names, magnets, file paths and lengths; never the library mirror, local paths, modes,
   progress, plugins or plugin data), and this machine's own addresses. It needs an IPv4-literal `Host` with the share port, a private (RFC 1918),
   CGNAT/Tailscale (`100.64.0.0/10`) or loopback peer, no `Origin`, no CORS, and a live link key: 128 bits
   from the OS RNG, made by a token-guarded request, at most 8, revocable (`DELETE /share/links/{id}`). Turning sharing on makes the
   first one, unless the request says `"link": false`: then none is made by itself, also not at a later start (`Shares::opened`).
   The other two are for bridges on the same home network (`nearby.rs`): `POST /knock` asks for access (IPv4-literal
   `Host`, an on-link RFC 1918 peer (for a play link's claim, below, also a `100.64.0.0/10` one, but only when the socket's
   local address is this machine's own Tailscale address: `knock_way`), no `Origin`, `application/json`, 512 bytes, strict fields, rate limits; it
   changes nothing until the owner allows it in the page), and `GET`/`HEAD /pair/{pid}/list` is the same metadata for a
   bridge the owner allowed (peer as for a guest, a MAC under the pair's secret, the answer sealed), with two fields a guest never gets:
   while the setting `sharePlugins` is on (off by default, applied at once), `plugins`, the id, version and sha256 of each installed package
   (at most 64) and nothing else: no name, package, setting, plugin data or source, and no route that gives a package (`share::pair_listing`). Beside it `ties` (`Nearby::mark_ties`): four tags, of which one shows, only to a device that holds the secrets of both directions,
   that this bridge was let in by it; a `bid` alone never joins two entries (`Nearby::join`). The next two are for a
   bridge the owner allowed and let stream (`stream` on that pair, off until the owner turns it on):
   `GET /pair/{pid}/have/{tid}` and `GET /pair/{pid}/piece/{tid}/{n}` (`relay_host.rs`): peer, `Host` and no `Origin` as
   for a pair's list, the torrent named by the pair's own id for it (`tid`, never the info-hash: the traffic is plain
   HTTP), a MAC under the pair's secret over the whole request as sent (the `tid` included), checked before any
   lookup, with a counter that is never accepted twice, the answer sealed to its request and status. They give only whole pieces (at most 64 MiB) of a torrent in this bridge's own index that is not
   private and that this bridge already holds, verified in its bitfield or in a kept file, read only from the cache or
   keep file the index names (`join_inside`); at most 4 answers in flight, 2 per pair. Every connection of the share
   listener is closed 90 s after it was accepted, and one address holds at most 8 (`share::Conns`). Lending never loads, starts,
   selects, touches or pins a torrent, announces nothing and fetches nothing. The sixth is the one route of the share listener through which another device makes
   this bridge fetch: `POST /pair/{pid}/want` (`want_host.rs`), for a bridge the owner allowed and let ask (`fetch` on that pair, off until the owner turns it on, only
   on the computer the bridge runs on: `own_computer`). Peer, `Host` and no `Origin` as for a pair's list; the body sealed, at most 1 KiB before the sealing (28 bytes more as sent), and nothing of it opened before a MAC under
   the pair's secret over the whole request is right; a counter that is never accepted twice; the answer sealed. The engine gets the hash, and which file numbers to fetch, and nothing else that came from the other side:
   never a name, tracker, address or path. What it fetches goes through the gate, only into the cache, never to `keep`, never a private torrent, and gives way to
   what the owner has: nothing of the owner's leaves the cache for it but a torrent the bridge knows, at that moment, to be watched to the end. While a download of his own gets something, it waits. A torrent that was not here before is in the lists of the pairs that asked for it,
   lent to them, and in no other list and lent to nobody else until the owner makes it his own; one that was his stays in the lists it was in, with what is fetched in it. The switch off, the pair removed or sharing stopped ends what waits and runs, once that is saved.
   The seventh is `POST /pair/{pid}/sync` (`instep_run.rs`), for a pair whose owner turned on keeping in step (`sync` on that pair, off until then, only on the computer
   the bridge runs on: `own_computer`). Peer, `Host` and no `Origin` as for a pair's list; the body sealed, at most 300 KiB before the sealing, and nothing of it opened before
   a MAC under a key of its own is right; only a counter above the highest one seen from that pair in this run, also after the switch was off; the answer sealed. It changes only
   entries, marks and playlists of the library (`Ledger::take`): it never deletes a file, starts a torrent or makes this bridge fetch. A removal from there always follows, without a
   bound or a question, but only one that is a tombstone in that Mote's library and was made after the switch was turned on here; a library that is missing, empty, set aside or
   from a backup removes nothing. What it removed is kept for 30 days, and only the owner puts it back, on this computer (`put_back`); when a linked Mote adds it again, it returns from
   that kept document. Other Motes add nothing new once the library holds 25,000 documents, removed ones included, nor more than 200,000 marks in all. No private torrent is told,
   nor one of which the bridge cannot tell, unless that pair's list shows it or that Mote named it first; never a tracker, setting, plugin or key. Beside them the
   **UDP responder** on 6683, open only while sharing is on: it answers a well-formed 300-byte question from an on-link
   address, only on subnets the owner made this bridge visible on, with name, install id, port and public key and, to a seeker that reads them,
   its home addresses on the networks it was made visible on, never more bytes than it was asked with; nothing is announced unasked. Being visible may have an end (`PUT /nearby` with `for`, 60 to 600 s,
   `Brief` in `nearby.rs`): the bridge ends it, never the page, by whichever clock is there first (`Data::settle`, before every search, knock
   and answer to the page), also over a restart. It is kept apart from `visible` and `nets`: it never brings a remembered network back and never changes what the
   owner chose without an end. Asking without a play link never works over Tailscale or carrier NAT.
   A **play link** (`playlink.rs`) is a kind of its own, made only by the owner with "can play from here" ticked, never out of an
   existing link: its key is `p` + 32 hex, which bridges before 0.10 refuse. The key is never sent, logged or put in a path, only
   MACs made with it; the page gets it only over loopback; `/guest` never takes it, a request that names it in its path ends that link, and nothing
   falls back to `/guest`. It becomes one pair with `stream` on through `POST /knock` (`"v": 2`): the MAC is checked first (wrong ones have a limit apart
   from the four-digit knocks'), the reveal's MAC covers both public keys, both ids and both nonces, and nothing is kept before it is right. The
   first right reveal uses the link up for good within its 10 minutes; it never replaces a pair, whatever `bid` it claims, and the owner is shown the new pair
   until they acknowledge it. A claim may offer **both directions** (0.11, `Back` in `playlink.rs`): only when the claiming page asked with the token, and only
   to the bridge whose key the code names (`pin_of`), so nobody who read the code is let in; the offer is only in the reveal and part of the pair's secret, since who read the code has every MAC's key, and the other direction has a secret of its own.
   The link's bridge keeps it in the pair, never among `hosts`, and asks that bridge nothing before the owner's "it is mine" (`Nearby::mine`). That protects the link's owner; the claiming side is open to that bridge from the `yes` on, and its pair is `new` until its page has shown it. Write order: used, then the pair, then the answer; to revoke, the pair, then the link: a crash between two writes leaves less access, never
   more. Turning `stream` off, removing a pair or stopping sharing also cuts answers under way (`Lender::forget` / `only`), once it is saved: a change that failed or took nothing away cuts nothing (`pair_changed`).
   The same port answers one other message, the **meeting point** (`meet.rs`, setting `meet`, off by default, applied at
   once; sharing never turns it on, and it never makes a search answered): a STUN Binding request of exactly 20 bytes (no
   attributes) gets 32 bytes that hold only the sender's own address and port, so a phone's and this computer's browser
   learn their addresses on a network they share. It is the one keyless answer (browsers send a bare request) and the one
   longer than its question, so: only to this machine, an on-link private address (`home_nets` takes a VPN's shared
   /16 to /30 subnet for a home network too: adapter names do not tell them apart on Windows), or `100.64.0.0/10` while this
   machine has a Tailscale address (told by address and adapter, `tailscale_ip`, not by whether it runs); never a public address or a source port below 1024; at most 4 answers a second per address and 40 in
   all; anything else gets silence. The socket is open while sharing (with a `nearby.json`) or `meet` needs it, never otherwise.
   `/bridge` tells the page only `on`, `port` and seconds since another device was answered, never an address.
   **Torrent data leaves this bridge for another only so, and comes from another only through librqbit's local peer**
   (`relay_peer.rs`, set by `relay_pull.rs` `Pull::give` with `ManagedTorrent::set_local_peer`): a pipe inside the process,
   one more peer beside the ordinary ones, never instead of them. It has no address: never bind a socket or give librqbit
   an initial peer for it (a source test in `relay_peer.rs` checks), and it is in no peer count and not in PEX. It is set only
   while the setting `fromMotes` is on (off by default, applied at once), on a torrent that is not private, once a
   bridge that allowed this one said in its sealed list that it lets this one stream (`"relay": 1`) and named the torrent,
   and its `have` said it holds a piece; never stored with a torrent, shared or put in a magnet. No request ever waits
   for a lender (`prepare_load` starts the asking, `follow_lenders` and `add_stored` set the peer).
   It hands librqbit only a piece whose SHA-1 matched the torrent's own info dict,
   checked in `relay_pull.rs` (`Motes::piece`, where a wrong one is known to be its lender's); librqbit checks it again and writes it.
   The log says a lender's join, refusal and leaving with `logln!`, never a title, hash, key, name or address.
   Nothing from another bridge is trusted: every answer opens only for its own request and status under the pair's key. A link's guest gets the list and never data. A torrent opened from another bridge's list is added to
   the library and fetched from the swarm; every device keeps its own cache. Never add an eighth route to the share
   listener or a third UDP message (beside `MOTE-FIND` and the bare STUN Binding request). Never add another tokenless route.
   **The door** (`hello.rs`, issue 173) is the one exception that gives the token itself, never another: a listener of its own,
   `127.0.0.1` only (never `::1` or another address; exclusive on Windows), at the first free one of three fixed ports, for exactly `POST /hello` and its preflight
   from `https://mote.watch`, and only after `owner::ours` said that the connection is a program of the bridge's own user. The two addresses come from the
   accepted stream, never from the request; it is checked at the start, so that another account cannot fill the places, and again before the answer; the answer goes to that stream only. Every refusal closes
   without a byte, so it reads the request itself (hyper answers what it cannot parse), and whatever cannot be told is a refusal.
   Open only while `door.json` says `on` and `told` (the owner saw the notice: only a page of a paired browser says so, once it was on the
   screen, never a plugin or a remote). Never on macOS or Android, in an app, without the data directory, in a development build, as root, elevated or as a
   service, or with a site other than mote.watch. The log says that the pairing was given, never to whom.
   The page (`js/door.js`) asks only at `https://mote.watch`, never in a frame, the app or `remote/`, and only on a press; by itself once more after the
   browser's own question, and after a new pairing made in that page (a press after one, in any tab, counts the same), where only a token that fits `proof` of the 202 is taken (`fitsProof`: a port proves nothing, another program can take it during the restart). An attempt that
   failed, and undo, put the old pairing back only while the browser still holds what that attempt wrote (`mayRestore`). A browser that was
   never paired is never connected without one. `told` is sent by `app.js` alone, after the notice was in sight for 3 s or was answered with **ok** (`watchNotice`), to the bridge it stands for (`noticeStands`). That it was told does not take the notice away: it stays in the head of the page, also after a reload or a bridge that was away, until it is answered (`noteStore`). A bridge without `door` gets no request at the door; a page asks `GET /bridge` once for each connection (`noteLook`).
   Never lend to a link (a play link makes a pair, and only the pair is lent to), lend a private torrent,
   lend a byte range that is not a whole piece, or fetch for another bridge. The bridge caches torrent data in directories it
   chooses itself (flags or per-OS defaults, never the page): it writes only its own lock and `bridge.pid`, librqbit-verified torrent
   content, an item of a network (`net/`, its id is the layer's own hash, never a name from outside): its record `<cache>/<id>/item.json` (through `item.tmp`) and its files' bytes
   `<cache>/<id>/<n>.part`, whole only once `right` (`net/layer.rs`) looked at the first bytes and the check value, where the network has one; a network's record, `<data>/net-<id>.json` (through `net-<id>.json.tmp`, owner-only like `pairing.json`): is it on, its login as plain text, the logins with a made password that the network has not answered yet, when names were made up, and the at most 10 songs that are looked for there each hour because the owner pressed so, and how much went out (songs and people, numbers alone) with the two settings for it, and whether the owner was asked about sharing there, and whether search is allowed (`search`); one that cannot be read is not written over, except by "forget". Beside it an empty `<data>/net-<id>.forget` when a forgotten login could not be taken off the disk, so that no start uses it. Only a page on this bridge's own computer sets, shows or forgets a login (`own_computer`). The password is in one answer, `POST /net/{id}/account/show`, and in no other, no error and no log line; a name made for one run is in no file; for sharing, over all networks, `<data>/net-names.json` (what the page said is music) and `<data>/net-left.json` (what the owner left out), both owner-only: the second is never written over while it cannot be read, and while it cannot be read or makes no sense nothing is shared;
   the torrent's info dict (through `<hash>.info.tmp`), its own index (with `parts`, the part files below, `line` and each torrent's `seen`: numbers the bridge measured, and `origin`: whether its stored trackers are all it ever had, which files another Mote asked for that the owner has neither played nor kept, of which nobody can tell, and for which the owner vouched; that some trackers are not known, or that one is not on Mote's public list, is also said by an empty `<data>/torrents/<hash>.less`), the library mirror, plugin packages,
   `settings.json`, `door.json`, `pairing.json`, `share.json`,
   `remotes.json`, `nearby.json`, `trackers.json` (the maintained tracker list, below), librqbit's DHT table (`dht.json`, never librqbit's own OS default place),
   its own copy of a torrent's piece bitfield in librqbit's session directory (`<cache>/.session/<hash>.bitv`, through
   `<hash>.bitv.new`, or in place over the file there for a paused torrent), a part file beside a kept file, a torrent's or a network's, while it is copied across volumes (`.<name>.mote-part`, noted in `index.json` or `item.json` before it is made; when that save fails it is logged and the copy goes on, so only a crash then leaves one that no start removes), each JSON
   file of its own through a `.tmp` of that file's name and a plugin package through `<id>.zip.tmp` (librqbit itself writes
   `dht.json` through `dht.json.tmp.<pid>` and `session.json` through `session.json.tmp`), a file it cannot read set aside
   under its own name with `.unusable-<time>` (`index.json`, `library.json`, `settings.json`, `share.json`, `remotes.json`,
   `nearby.json`, `trackers.json`, `dht.json`, `item.json`, `net-<id>.json`, `net-left.json` (only when the owner has looked), and librqbit's `session.json` and `session.json.tmp` when librqbit cannot
   start from them; `door.json` is copied there and replaced by one that says off; a `<cache>/.session` that is not a directory is renamed `.session.unusable-<time>`), and its own log
   (`bridge.log` and one older `bridge.log.1`, owner-only, 1 MiB each, every line through `log::redact`: never the token, the
   pairing link, a link key, a ticket, a pair's secret or a tracker's passkey; librqbit's lines also through `log::addresses`
   and `log::no_paths` and without its address and path fields, so a peer's address written as librqbit writes one, a quoted
   path and an absolute path never reach it; a kept file is named by hash and index, and a librqbit error the bridge logs
   goes through `log::no_paths`; an unquoted relative file name in librqbit's text is not caught, so read the log before
   sending it to anyone; none in a temporary run; a start that `check_args` refuses writes one line there, `log_refusal`:
   only into a data directory with a `lock` or `bridge.log` in it, while no bridge holds it, and it names the flag, never its value), and reads only
   inside its cache, keep and data directories. Exactly four kinds of route store page-supplied data:
   the library mirror (`POST /library`, `library.rs`): bounded (16 MiB body, 256 KiB item, 50,000 items,
   256 MiB total), each item parsed as a JSON object with a validated id, written as JSON only into the one
   fixed file `<data>/library.json`; and plugin packages (`PUT /plugins/{id}`, `plugins.rs`): a zip validated
   before anything is written (2 MiB, 200 entries, 8 MiB declared uncompressed, stored/deflate only, no
   encryption, safe unique entry names, a root `plugin.json` inflated under a hard 64 KiB limit whose `id`
   matches), at most 64 packages, written only into the one fixed directory `<data>/plugins/` as
   `<id>.zip` with the name built from the validated id, and never unpacked, executed or served as anything
   but an opaque `application/zip` attachment by the bridge; and settings (`PUT /settings`, `settings.rs`): a closed set
   of typed fields (sizes, rates, counts and booleans; no string, path, host or command), each checked against
   bounds, all or nothing, and written as the bridge's own serialisation into the one fixed file
   `<data>/settings.json`; and other bridges (`POST /remotes`, `PUT /remotes/{id}`, `remotes.rs`): an IPv4
   literal, a port, a 32-hex key, a name of at most 32 characters and optionally a second IPv4 literal (4 KiB body, no other fields;
   the second may also be set or replaced, never the first, by a `100.64.0.0/10` address that bridge names in its own list,
   only when the OS reaches it through this machine's Tailscale address and it then answered there, asked from that address
   (the connection bound to it), as a bridge with the same key; the stored home address, first or second, may be replaced by the
   RFC 1918 one that bridge names in a list that came over its Tailscale address, only when it is on-link on a home network the OS reaches it
   from, and it answered there, asked from this machine's address on it, with the same key: at most once in 10 minutes for an address, never again in the run for one that did not answer so, and never
   where no home address was stored; and
   the bridge's own install id from its list), at most
   8, stored only after that address answered as a bridge, written as the bridge's own serialisation into
   the one fixed file `<data>/remotes.json`. A fifth kind is the gate's record
   (`egress/record.rs`; `PUT /gate` writes the stop, "off", a proxy and a VPN, and only for a page on this computer: `own_computer` in `egress/ask.rs`; a proxy only once
   the bridge itself has tried it out, `prove` / `may_be_stored`; the watch over it adds what its checks found, in memory at once (`learned`) and then in the file, `mark`; a VPN only one that this run has offered and that carries everything at that moment, `hold` / `take_hold`; of two choices the one pressed later counts), a stop, a VPN's adapter or a SOCKS5 proxy (an IPv4 literal or a plain name, a port, optionally a login), written as
   the bridge's own serialisation into the one fixed file `<data>/gate.json`, owner-only like `pairing.json` (on Windows both have the directory's own rights), with the empty
   `<data>/gate.held` beside it for as long as something is held. It says "nothing set" only when neither file is there; one that cannot be read, is newer, is gone
   or holds nothing while `gate.held` stands means closed, never direct. A stop over a hold that could not be written there is an empty `gate.stop`. It is read before the engine's session is made, and that
   session has its way out from the gate alone (`session_options`, `egress/gate.rs`). A bridge without the lock, or with `--no-cache`,
   obeys the record of the directory it would have used (`choose_dirs`) and only reads it. The first start in a data directory with no file of an earlier run, beside no list of the engine's (`.session`) and no folder for kept files (`fresh` in `lib.rs`; whatever cannot be told is an earlier run) writes `ask` into the record before any other file:
   torrents and networks of peers wait (`choose`) until the owner has saved a choice (off, a VPN, a proxy), plugin requests do not (`CHOOSE_HOLDS_PLUGINS`). An existing installation is never asked, also when its record is lost. Beside them `<data>/gate.hint`, owner-only too, says when the owner was last asked about a VPN or a proxy, how often he answered and whether he wants no more of it (`egress/remind.rs`; it is read before it is written, and a newer bridge's is never written over), and nothing about the gate; and `<data>/dht.held`, which holds a hash of the VPN the DHT table was last used behind (never its name), so that another node id is made when that changes (`dht_as_held` in `lib.rs`). The login is in no answer, no error and no log line.
   A sixth is the book of what other Motes asked this one to download (`wants.rs`, #280), `<data>/wants.json`, owner-only: per request the
   pair, the hash, a name, the size it expects, file numbers, the time, the state and whether the owner said yes (one that was taken back stays a day, for the owner only), and per torrent and file whose the bytes are; never a tracker, address or path. The pair's three settings for it (`fetch`, `fetchAsk`, `fetchRoom` in `nearby.json`)
   are off, off and none in every file without them. They, and every change to a request (`/wants`), are taken only from this bridge's own computer (`own_computer`).
   Beside it, owner-only too, the two files of keeping in step: `<data>/sync.json` (`instep.rs`): when each entry and mark of the library changed and how far each linked Mote is, only while a pair keeps in step;
   `<data>/sync-back.json` (`instep_back.rs`): the library's documents that linked Motes removed here, for 30 days, only while there are any; it outlives the switch and ends with the device.
   A seventh kind is an item of a network
   (`POST /net/items`, `net/`): the page's document names the network, a person, a folder and at most 2,000 files with their sizes (128 KiB body), or handles the bridge gave out itself. `document` (`net/api.rs`) takes no other field, `Item::make`
   (`net/item.rs`) checks each part by `net/rules.rs`, and the id must be the hash over all of it. It is written as the bridge's own serialisation into the one file `<cache>/<id>/item.json`. What song a file is (`want`: artist, title, album, two numbers and a quality, `Want::parse` in `net/again.rs`; `POST /net/items` beside handles, `/net/find` with a file, `/net/{id}/looking`) is taken
   only from a press on the bridge's own computer (`own_computer`, `here` in `net/api.rs`), never from a document, and nothing is searched for by itself without it. A file is bound to another copy (`PUT /t/{h}/{i}/copy`, on that computer too) only by a handle that the owner's own screen got in this run, or by the bridge to a row it got itself, in one place (`bind_now`, `net/copies.rs`),
   which deletes the bytes first unless it is the copy the file has already or size and check value are the same. The other copy's names and the song stand in `item.json` too. No name in it
   reaches a path in the cache, where a file is its number; in the keep directory a name goes through `paths::keep_rel_path`, as a torrent's does. An eighth is a network's login
   (`PUT /net/{id}/account`, only for a page on this computer: `own_computer`): a kind, a name of the form that network takes and a password of at most 128 bytes with no control character, no other field (`account` in `net/api.rs`),
   written as the bridge's own serialisation into the one file `<data>/net-<id>.json`, and sent to that network alone. A network whose driver says `makesName`
   gets a login the bridge makes itself, once, at the owner's first press or own search for that network on this computer (`first`): the card of its link, or a search, which the page sends by itself for words the owner typed (Enter, or words that stood still).
   Never at a start, by another device, by anything the bridge or a plugin does by itself, or after a ban; it shares nothing.
   A network is searched, also for another copy and each hour, only while the page said that a plugin which is on names it (`search`); the bridge cannot check that word and says so in `API.md`.
   A network's link is read and written by its driver alone, without a connection (`net/link.rs`). A list or a fetch from one needs a press on this computer. No link names an account of this bridge, a local path or an address.
   What a source wrote is read over `GET /net/{id}/wrote` (who wrote, each handle with the name, which passed the rules for names; nobody hidden) and `POST /net/{id}/wrote/read`, `/wrote/hide` and `/about` (`{ "at" }`, a handle of the owner's own screen, no other field), only for a page on this computer.
   `net/notes.rs` alone keeps messages, cut and cleaned, in memory only; a profile is asked only at that request and not kept; nothing answers either, and neither reaches a plugin, a disk or a log line. A ninth is what the page says about music
   (`PUT /net/shared/names`, 256 KiB): for the id of an item that is here and not private an artist and whether others are told them (`artistShown`), an album, a year and by file number a title, or that with these of its own, nothing else (`parse_names` in `net/share.rs`), at most 20,000 items and 16 MiB, in the one file `<data>/net-names.json`;
   and what the owner left out (`PUT /net/shared/…`): ids the bridge knows, file numbers and an artist's name, at most 10,000, in the one file `<data>/net-left.json`. To share more than before is taken only from this bridge's own computer (`own_computer`), and a new name never brings back what was left out under the old one (`renamed`).
   Sharing is never on for a login the bridge made until the owner turned it on there.
   These names are what others see of a file. None of them is ever read as a path, none is the torrent's own or a path in it (`Own`), and `shareable` (`net/share.rs`) alone says whether a file may be shared: never one of a private torrent, never one whose torrent has or had a tracker that is not on Mote's public list, never one that another Mote asked for and the owner has neither played nor kept, and what cannot be told counts as no,
   until the owner vouches for it on this bridge's own computer (`vouch` in `store/shared.rs`): one item, or all, and only for the songs that were listed at that press, never for what comes of the item later. Their word never goes against what is known, and "not all" takes it back.
   Everything by an artist who was left out stays out: a file goes by its own artist and by its item's, also by one others are not told (`Named::hidden`, `says`): that name is in nothing they get, only in the owner's own list.
   A file that was left out stays out with every copy it comes from, and the place it comes from now is left out with it (`Left::entries`, `leave_along`), or it is not bound to that copy; to share it again takes back both. A song that the bridge looked for and found
   comes left out while any single song or album is on that list (`leave_new`), until the owner shares it.
   A magnet for others says `x.mote=all`, or `x.mote=part` when a tracker is held back or nobody can tell, and never which. Of a plugin's link the page says `part` when it names a tracker off the list, and else nothing: never `all` (`pluginTold` in `js/plugin-page.js`).
   To others on a network go only the names and sizes of this list and the bytes of a file on it, through the driver's `Shelf` (`net/send.rs`): never a path, an id, an open file or another network's name. A list gives no leave: `Sharing::open` asks `shareable` anew each time a file is opened, and `recheck` of all that waits or goes out. Whatever takes a file away from others (leaving out, no music any more, a tracker that becomes known, deleting, moving, another copy, the switch, the sign-out) cuts what goes out before it is answered (`recheck` / `shut` / `end`), and a closed gate cuts it at once. A name on no list and a file that is not shared get one and the same answer, also when the line is full: the file is looked at first. A driver makes its link first and asks for names again right before it writes them (`Names::now`). Once an artist is hidden, no older name is understood (`forget_names`). Who fetched something is in no file, no log line and no answer; the page sees numbers.
   Only the owner runs a driver, or its tests, against the real network: tests dial 127.0.0.1 alone, and no agent and no CI job makes a name or signs in there.
   A driver keeps its server's rules: it leaves out of its answers what the server wants unanswered, sends a search that nobody pressed for only as often as the server says and never before it said so, and lets those go first whom the server names. It says that a message came, also one that is cut or not kept.
   What strangers make a driver do never takes the places the owner's own files need, and has a limit for each person.
   Who fetched what from whom is never logged.
   (`share.json` holds only what the bridge made itself: on/off,
   its port, its keys. `nearby.json` holds the pairs' secrets, so it is owner-only like `pairing.json`; through
   the `/nearby` routes the page sends only booleans and ids the bridge made, never an address or a name.) A start flag (`--lan`, `--cache-limit`, `--share`) always wins over the file. LAN mode may be
   turned on from the page only for the next start, and the console says so when it starts that way.
   `POST /restart` re-executes only the bridge's own executable (the path it read once at start) with its own
   original arguments (plus `--no-open`) and `MOTE_RESUME=<port>.<token>`; never anything from the page.
   `POST /quit` and `POST /update` take no body, `POST /pairing/rotate` none or exactly `{"door":false}` (the door
   is saved as off before there is a new token, and nobody turns it on until the restart). The pairing is per install, not per
   run: `<data>/pairing.json` (owner-only, the bridge's own `{"v":1,"port","token"}`) keeps the port and token
   across starts, and only `POST /pairing/rotate` changes the token. `PUT /t/{hash}/watched` holds file numbers and a yes or no, for a torrent that is in the index; only the page sends it. `PUT /viewing` (`viewers.rs`) holds
   leases in memory only (4 KiB, exactly `client`/`watch`/`idle` and an optional `next`, 8 entries each, `next` 2,
   16 clients, 90 s).
   `autostart` in `PUT /settings` is a boolean; the bridge writes only its own fixed start-at-login entry
   (HKCU `Run` value `MoteBridge`, a LaunchAgent plist, an XDG autostart file) naming its own install path.
   **Self-install and self-update** (`install.rs`, `update.rs`): a release build started without flags copies
   itself only to its per-user install path (`%LOCALAPPDATA%\Programs\mote`, `~/Applications/Mote`,
   `~/.local/bin`); never with admin rights, never a downgrade: an installed program is replaced only when it
   said itself (`--version`, asked under the install lock) that it is older; there is no separate version
   record to go stale. An install and an update stage under their own names and swap one at a time
   (`mote-bridge.lock`). `POST /update` names nothing: it fetches only
   the fixed release URLs on GitHub's hosts (https, every redirect checked against that list, pinned like
   `/fetch`, size and time capped), verifies the manifest's Ed25519 signature against the keys built in from
   `bridge/release-keys.txt` before reading it (an empty key list means updates are unavailable), requires a
   strictly newer version, checks the download's SHA-256, unpacks exactly one regular file under a cap, and
   writes only `mote-bridge[.new|.old][.exe]` and the empty `mote-bridge.lock` and `mote-bridge.swap` in its own install directory,
   with rollback (an install stages as `mote-bridge.setup[.exe]`); a start repairs a swap that was cut off
   (`.swap` still there: else somebody took the program away, and it stays away; so it does after a swap cut off in a bridge before
   0.10.2, which has no `.swap`: installing again mends that). With `--no-install` or `MOTE_NO_INSTALL` a start repairs nothing.
   **The one request the bridge makes unasked** (`tracklist.rs`, 0.8.0): once a day (never in a temporary run, and not
   while the setting `trackerList` is off) it fetches the fixed URL
   `https://raw.githubusercontent.com/ngosang/trackerslist/master/trackers_best.txt` from that one host only (https, every
   redirect checked against it before anything is resolved, pinned like `/fetch`, no cookies, credentials or proxy, 64 KiB,
   30 s, a conditional GET with the last good ETag), which tells GitHub's raw host this machine's address and nothing else.
   It keeps at most 20 udp entries that pass `tracklist::parse_list` and writes only its own serialisation of them (entries,
   ETag, times) into the one fixed file `<data>/trackers.json`, parsed again strictly when read. An entry is used only after
   20 hours on the list, is checked like any tracker before librqbit gets it, fills at most 8 of a torrent's 12 public
   places, is never given to a private torrent, never replaces a torrent's own trackers, and is never stored with a
   torrent or shared. The page and the setting name nothing: no URL, host or path.
   **Stream health** (`health.rs` decides, `healthnet.rs` sends; setting `health`, on by default, applied at once): for
   `POST /health` (info-hashes and a flag only: `parse_request` refuses any other key, so the page and plugins never name
   a tracker) the bridge sends BEP 15 connect and scrape packets over one IPv4 UDP socket on a port the OS picks, which
   tell each tracker asked this machine's address and the info-hashes asked about, also of torrents the user only looked
   at, and nothing else. It asks only UDP trackers this run found usable, from its own lists (`targets`: the 6 of the
   public list that served best, `Rank` by `merit` = answer rate x share of the round's most count, 1 more, and up to
   2 of an indexed torrent's own), never one from a request, never
   http(s), never about a private torrent (`private=1` in its info dict; a hash it does not hold cannot be known private
   and is asked at public trackers), each name resolved by the bridge within 1 s, every address checked like any
   tracker's and the packet sent only to that checked IPv4 address (pinned 10 minutes). An answer counts only from that
   address, with the 32-bit OS-RNG transaction id asked and exactly the length its action has; an error's text is never
   read; counts are held to 10,000,000 and seeders to 4 x the next seeders-reporting tracker's + 4, leechers the same
   against leechers-reporting ones (`held`; a zero is no report; a count above it counts as none in `shares`, so an
   inflating tracker never ranks above an honest one); `ns` (trackers reporting seeders) decides the page's
   single-tracker cap. The tick's own measurement (`observe_health`) takes out what other Motes brought
   (`peers::lender_bytes`, `MoteBytes`), so `own` and `line` are the swarm's alone. One round at a time (1.5 s), 74 hashes a packet, 1 packet a second to a tracker
   (burst 4), 3 misses leave it out 10 minutes, 600 new hashes per 10 minutes (spent only on hashes a round asks), 30
   requests a minute (429); one tracker is asked once a round however spelled or named (`tracker_key`, then by address),
   at most 8 torrents' own trackers a round (`plan`); with the setting off nothing more is sent. Answers live in memory
   only (5000, a day). `deep` also asks the DHT for peers (`get_peers` with no port: librqbit-dht 9.1 then never
   announces, but the nodes walked see this machine's address and the info-hash, also of a hash the bridge does not
   hold) for 2 s, 200 addresses, only a count kept, at most 6 a minute. A temporary run may ask.
   A start with `--autostart` or `--background` never prints a pairing link. Every function that changes the system (copy, swap, autostart, hand-off, uninstall) starts
   with `if cfg!(debug_assertions)` returning without doing anything, so tests and `cargo run` never
   install, write the registry or replace a program. Never sign in CI outside the `release` environment. In both the page still cannot name a path, and
   nothing stored is executed, opened or used to read anything else. Never add another endpoint that writes
   page-supplied bytes to disk, and never one that takes a path, runs a command, opens or reveals files, or
   reads outside those directories. Requests the page forwards for plugins must be safe even if the page's
   own checks fail: `POST /fetch` (`netguard.rs` decides, `fetch.rs` carries out) reaches only public
   addresses (every resolved address checked, the connection pinned to them, every redirect checked again,
   no cookies or credentials, and no proxy but the owner's own of the gate, which then looks names up: `public_name` judges their form, those of trackers too), or with `lan: true` only an `ip:port` a discovery in this run recorded;
   `POST /lan/ssdp` (`ssdp.rs`) searches only for media targets and records a renderer only when its
   `LOCATION` is the private IPv4 address that answered and the description fetched from there over
   TCP is a media renderer and no gateway. Fetch also refuses this machine and its IPv6 /64. A test-only scope (`cfg(test)`) is the only way to
   reach loopback through the fetch code; never add a runtime switch for it. `POST /proxy/test` (`egress/finder.rs`) tries SOCKS5 proxies at addresses a plugin names, only for a page on this
   computer (`own_computer`): public IPv4 addresses in numbers, never a name, no port below 1024, never this computer or its own network (`allowed`; refused too when the adapters cannot be read),
   one call at a time, one port of an address in 24 hours, one that is no proxy left alone for 24 hours and one that was caught for 30 days (`Book`, in memory only, no address in the log).
   It goes out by `Gate::connect` and only while the way is plain: never while the gate is closed, a VPN is held to or a proxy is set; a test that the gate cut short is no word about the address. The bridge
   alone names the sites: `mote.watch` and `one.one.one.one` through the proxy being tried, and `SPEED`, one fixed file of `mote.watch`. Any other host or use is a question to the owner first.
   The caller gets back a word, a rounded time, how many sites were reached and a step of speed, never a byte a proxy sent nor which site it was. Requests to other bridges
   (`remotes.rs`, `nearby.rs`, `relay_pull.rs`, `want_ask.rs`, `instep_run.rs`) are only for their list, to keep in step with a bridge that allowed this one (only while the owner turned that on here), to knock, to ask a bridge that allowed this one and whose own list said `fetch` to download a torrent the page names there, to look at what became of that, or to take it back
   (sealed: the hash, a name, a size and file numbers, never a tracker, address or path; never one this bridge knows to be private or cannot tell; the page lets no plugin and no remote start it), or, to a bridge that allowed this one
   and said it lets it stream, for what it holds of a torrent this bridge is loading that its list names (never a private
   torrent; a fresh connection each, at most 2 at once to one bridge, its own time limits, every body capped), and go only to an address a search in this run
   recorded (a knock), to an address of a play link the page was given (its claim: `playlink::ways`, a home address only on-link, a Tailscale one only from this machine's own) or to a stored private (RFC 1918) or CGNAT/Tailscale
   (`100.64.0.0/10`) IPv4 literal that is not this machine (no names, no DNS, no IPv6 or public address),
   without proxy, redirects, cookies or `Referer`, and only a JSON object of at most 16 MiB is passed back to the page; a
   piece goes only to librqbit, through its local peer.
   When no connection comes about, a request to a bridge that allowed this one (its list, pieces, a download request) goes once more from the home network card, past a VPN (`beside.rs`): only to an address stored for that pair,
   private and on that card's own subnet; never for a link, a knock, a claim or an address a search found, and never for anything of the gate.
   A search asks only on this machine's own home subnets, by broadcast and one by one the addresses its neighbour table holds or
   that answered before: when the page asks, or by itself when a paired bridge answers nowhere (with `discover` on, once in 5 minutes;
   its new address is kept only once its sealed list opened there). When that found no Mote (for a page on this computer), or did not
   bring that paired bridge (only on the network of its stored address), it asks each address around this computer's own by itself, at
   most 256, at most once in 5 minutes per network. No single question leaves by a VPN's, virtual switch's or Tailscale's adapter. A link's key is never sent to an address a search
   found, whatever install id answered. Never log or send to the page a pair's secret.
   The same `cfg(test)` scope is the only way they reach loopback. Torrent file names are hostile:
   they go through `paths::torrent_names_ok` before librqbit creates anything, and kept-file names through
   `paths::sanitize_component` + `join_inside` (tests in `paths.rs`). Kept files are never evicted, and
   deleting one is always a separate, explicit request. librqbit is outbound-only (`listen: None`) unless the
   owner turns incoming connections on (setting `incoming`, off by default, applied at start, `listen_opts` in
   `lib.rs`): then librqbit listens for BitTorrent peers on every interface on one TCP port (`peerPort`, 1024 to
   65535, default 6684, never the API's or the share listener's port), announces that port to trackers, the DHT
   and local discovery, and answers only a handshake that names a torrent that is running. No uTP, no UPnP or
   NAT-PMP, no second port. A port that cannot be bound leaves that run outbound-only: never a failed start,
   never a set-aside session list. Never on by default, never from a start flag or a link. A torrent runs only while it has something to fetch: a file being watched (a viewing lease, or for
   pages without one, open readers and a 30 s grace), a `warm`/`keep` file, an open peek read of a missing
   part, 30 s after the page opened it, or, last in line, a pre-roll (0.8.0, `store/preroll.rs`: a lease's
   `next`, the file a page showing a title would play, of a torrent already loaded: never while stream first
   or stop all holds or a disk is full, never a torrent with a held file, in error or needing a reload; at
   most 2 torrents and 4 files; a stream of the bridge's own, never read, so only the pieces covering the
   head (32 MiB) and then the tail (2 MiB) arrive, up to 64 MiB more with 16 MiB pieces, and then the stream
   is let go; nothing selected, no mode, hold, `lastUsed` or watch changes; a torrent holding one is not
   evicted, and one starts only while it fits under the cache limit). Opening an item's page on a 0.8.0 bridge starts its
   torrent when it may pre-roll it (as above: nothing being streamed, not stopped, the disk not full, the file incomplete,
   the torrent loaded in this run, its window fitting under the cache limit, at most 2 torrents): the bridge then announces to
   its trackers and the DHT at the page view, not first at play. Everything else is paused, so the bridge never seeds a finished
   file or a torrent nobody watches (lending is not a torrent running: no stranger is served). Stream first (`downloads.rs`): while a watched file is incomplete the
   bridge resolves no background magnet (`POST /t?bg=1`) and serves no peek of missing data; warm/keep
   yield while a stream waits on peers; a user hold stops a file until it is resumed or played. The
   "fetching now" routes (`/t/{hash}[/{idx}]/pause|resume`, `/downloads[/stop|/resume]`) take only a hash
   and index from the bridge's own index and carry no body; they write only the `held` flag, in `index.json` or, for an item of a network, in its `item.json`. `--lan` is opt-in and
   widens only the `Host`/`Origin` checks to IPv4 literals (and enables the ticket route above); a hostname
   must never pass (that is what DNS rebinding needs). `--no-cache` keeps the old temp-dir behaviour. The HTTP
   contract is `bridge/API.md`; change it with the code. A new place that opens a socket, looks a name up, makes an HTTP client
   or starts a program needs a row in the tables of `egress/sources.rs`, with whose traffic it is; code under `bridge/src/net/` never gets one.
9. **Every change to the bridge's access rules (`host_allowed`, `origin_allowed`, `sites` in `lib.rs`, `Config::parse` / `https_origin` in `host.rs`, `cors`, the token
   check, `host_owns`, the ticket route's `stream_host_ok` / `peer_ok` / ticket lookup, the fetch rules in `netguard.rs`, `check` / `row` and the table readers in `owner.rs`, `Door::load` / `change` / `wanted` in `door.rs`, `parse_file` / `load` / `save` / `already` / `host_ok` / `addr_allowed` / `login_ok` / `by_ok` / `may_be_stopped` in `egress/record.rs`, `decide` / `policy` / `engine_opts` in `egress/way.rs`, `fresh` in `lib.rs`, `ask_first` in `egress/record.rs`, `read` / `mend` in `egress/remind.rs`, `change_times` in `egress/ask.rs`, `parse_ask` / `own_computer` in `egress/ask.rs`, `press` / `carry_out` / `asked` / `keep` / `reread` / `look_again` / `turn` / `run` / `by` / `learned` / `marked` / `with_marks_of` / `prove` / `tried` in `egress/gate.rs`, `Watch` / `find` / `may_be_stored` in `egress/proxied.rs`, `public_name` / `decide_trackers_by_form` in `netguard.rs`, `may` / `port_allowed` / `checked` / `at_proxy` in `egress/stream.rs`, `parse` / `allowed` / `may` / `run` / `one` / `Book::rests` / `Book::greeted` / `Book::found` in `egress/finder.rs`, the networks' `source_ok` / `folder_ok` / `name_ok` / `query_ok` / `size_ok` in `net/rules.rs`, `Item::make` / `Item::parse` / `begins_right` in `net/item.rs`, `Asker::parse` / `Handles::get` in `net/handles.rs`, `scheme_ok` / `given` / `split` / `unescape` / `linked_ok` / `as_link` / `not_ours` / `link_of` in `net/link.rs` with each driver's `read_link`, `is_account` in `net/layer.rs`, `clean` / `Notes::add` / `owner` / `hide` in `net/notes.rs`, `whose` in `net/api.rs`, `source_of` / `messages` / `hide` / `about` in `net/layer.rs`, `read_part` / `start_of` in `net/drivers/soulseek/wire.rs`, `browse_link` (`first` on a link) in `net/api.rs`, `load` / `load_by` / `read` / `set_aside` / `save` / `forget` in `net/settings.rs`, `login` / `Kind::fits` / `choose` / `accepted` / `refused` / `join` / `Who::forget` / `Who::first` / `song` / `First::parse` / `Who::parse` / `Who::file` / `Who::shown` / `next_name` / `Presses::press` in `net/account.rs`, `Up::parse` / `order` / `within` in `net/send.rs`, `shareable` / `part` / `has_id` / `parse_names` / `Is::of` / `Sharing::open` / `Own::of` / `Named::hidden` / `says` / `renamed` / `Left::parse` / `Left::change` / `looked` / `back` / `drop_gone` in `net/share.rs`, `private` / `untold` / `asked` / `vouch` / `whole_files` in `store/shared.rs`, `whole` in `relay_host.rs`, `may` / `asked` / `vouch_for` in `net/shared.rs`, `magnet_told` / `TorrentEntry::tell` / `own_tracker` / `vouch` / `has_all_trackers` in `cache.rs`, `split_torrent` / `all_stored` / `is_less` in `store/mod.rs`, `his` / `note` in `store/asked.rs`, `owners` / `account` in `net/api.rs`, `sign_in_as` / `sign_in_again` / `have_read` / `login` / `forget_account` in `net/layer.rs`, `waits` / `connect_first` / `may_first` / `way_out` / `begin_first` / `left` in `net/first.rs`, `NetGate::end` in `net/driver.rs`, `can_read` in `net/layer.rs`, `body` / `item_ask` / `document` in `net/api.rs`, `hold` / `may_hold` / `may_proxy` / `take_hold` / `carries` / `sent` in `egress/gate.rs`, `from` / `here` in `egress/bound.rs`, `answer` / `records` / `question` / `order` in `egress/dns.rs`, `dht_as_held` in `lib.rs`, `judge` / `same` / `offer` / `likely` and `Looks`' `add` / `turned` / `forgive` in `egress/watch.rs`, the `kind` of `egress/sample_*.rs`, `shape` / `asks` / `possible` in `hello.rs`,
   the SSDP `accept` / `description_ok`, `local_or_on_link`, the plugin zip `validate`, the settings `patch` / `parse_file` / `port_clash` / `save_clash` and `parse_resume` in `settings.rs`, the incoming listener's `listen_opts` / `port_free` in `lib.rs`, the guard's `Gate::check` in `api.rs`, `viewers::parse`,
   `pairing::parse`, `update::verify` / `parse_manifest` / `unpack` / `can`, `install::decide`, `downloads::wanted` / `next_hold` /
   `background_blocked` / `preroll_allowed`, `viewers::pick_prerolls`, the share listener's
   `guest_request_ok` / `guest_host_ok` / `guest_peer_ok` / `v4_cgnat` / `Shares::check` / `Shares::opened` / `parse_ask` / `listing` / `pair_listing` with the settings patch for `sharePlugins` /
   `start_on` / `knock_request_ok` / `pair_request_ok` in `share.rs`, `home_nets` / `on_link` / `tailscale_ip` / `parse_query` / `accept_reply` /
   `parse_knock` / `Nearby::knock` / `read_ties` / `Nearby::join` / `check_pair` / `parse_change` / `show_for` / `Data::settle` / `findable` / `parse_brief` / `parse_answer` / `parse_pair_change` / `check_relay` in `nearby.rs`,
   the meeting point's `stun_request_ok` / `sender_of` / `Meet::answer` / `socket_wanted` in `meet.rs` with the settings patch for `meet`,
   `Steady` / `Told::due` in `steady.rs`,
   the play links' `key_ok` / `key_in_path` / `parse_new` / `Play::stands` / `Play::to_json` / `parse_knock` / `PlayKnock::proves` / `host_nonce` / `Claimer` / `ways` / `claim` in
   `playlink.rs`, `Shares::add_play` / `spend` / `burn` / `same_machine` / `knock_way` in `share.rs`, `Back::parse` / `pin_of` / `Claimer::pinned` / `both` there too, `Nearby::play_knock` / `seen` / `mine` / `seen_change` / `unpair_link` in `nearby.rs`, `offer_back` in `api.rs`, `parse_play` in `remotes.rs`,
   the lending routes' `pair_path_ok` / `relay_request_ok` / `is_relay_path` / `query` / `layout` / `spans` / `servable` /
   `have_bits` / `read_have` / `read_piece` / `Lender::admit` / `Lender::resolve` / `Lender::forget` / `only` / `answer` (the MAC before any lookup) / `send_bound` / `timed_body` in
   `relay_host.rs`, `tid` / `Window64` / `Request::parse` in `relay.rs`, the asking side's `conflict_ok` / `Counter` / `Standing` / `outcome_of` / `late_counts` /
   `addrs_of` / `cap_of` / `path_of` / `piece_bound` / `pick` / `Motes::attach` and `Motes::piece` (`piece_ok` before librqbit gets it) / `list_relay` / `lenders_of` / `attach_wanted` /
   `peer_given` / `step` / `why` / `no_list` / `list_due` / `list_backoff` / `Motes::silenced` / `slowest_needed` / `geometry_of` /
   `Pull::forget_host` / `Motes::forgotten_since` / `Motes::back` in `relay_pull.rs`, the local peer's
   `fits` / `handshake_ok` / `parse_message` / `Asks` (never a cancelled block, never an unverified piece) in `relay_peer.rs`, `held_in` / `session_bits` (`Lending::held`) in
   `store/mod.rs`, `put_pair` / `streaming` / `parse_fetch` / `set_fetch` / `check_want` / `fetching` in `nearby.rs`, `Request::parse` / `parse_op` / `parse_file` and every bound of `Wants` in `wants.rs`, `is_want` / `request_ok` / `Host::admit` / `answer` (the MAC before the body is opened) / `settle` in `want_host.rs`, `begin` / `clear_one` / `undo` / `warm` in `store/asked.rs`, `asked_room` / `watched_out` / `unasked` in `cache.rs`, `parse_told` / `takes_old` / `plays_again` / `known` in `store/watched.rs`, the share listener's `conn_admit` / `Conns` / `Conn` / `accept_again_at_once` in `share.rs`, `parse_remote` / `addresses_ok` / `remote_dest_ok` / `dest_allowed` / `check_list` / `learn_alt` / `learn_home` / `via_home` / `confirm_home` / `Follow` / `send_want` in
   `remotes.rs`, `card` / `differs` / `either` / `Memory` in `beside.rs`, `is_there` / `client_on` in `remotes.rs`, `vpn_there` in `nearby.rs`,
   `parse_sync` / `check_sync` / `set_sync` in `nearby.rs`, `links` / `host_key` / `devices` / `Steps::admit` / `answer` / `tellable` / `turn` / `put_back` in `instep_run.rs`,
   `read` / `Rec::parse` / `Ledger::take` / `note` / `gone_here` in `instep.rs`, `Back::parse_file` in `instep_back.rs`, `Door` in `wants.rs`,
   `ask_body` / `check_book` / `Asker::ask` / `Asker::forget` in `want_ask.rs`, `stays_here` in `store/asked.rs`, `moved` in `nearby.rs`, and `parse_list` / `entry_ok` / `etag_ok` / `File::parse_file` in `tracklist.rs` with the tracker list's
   fetch, its one host checked on every hop (`HOSTS`, `fetch::get_capped_if`), and `parse_request` / `parse_connect` /
   `parse_scrape` / `reply_from_ok` / `targets` / `tracker_key` / `plan` / `Budget::take` in `health.rs` with the settings patch for `health`) needs a test for the accepting case and the rejecting case.**
10. **Plugins are untrusted code, and the page is the boundary** (PLUGINS.md). Plugin code runs only in
   a Worker inside an `allow-scripts`-only sandboxed iframe under the CSP in `plugin-sandbox.js`
   (`connect-src 'none'`, no eval, workers from blob: only), after `lockdown()`; the worker's script names nothing before that (`runtimeSource`), since a file can leave the function around it; plugin code is never evaluated
   in the page, never given the DOM, the URL fragment, the bridge token or address, library storage or
   Cache Storage. It reaches the page only through the RPC channel (`plugin-rpc.js`: size, rate and
   in-flight limits, timeouts) and the API table in `plugin-api.js`, one permission per call; its UI is
   a view tree checked by `plugin-view.js` and drawn with Mote's own components, text as text. Every
   package passes `plugin-zip.js` / `plugin-package.js` / `plugin-manifest.js` before it is stored,
   whatever its source (zip, repository, bridge disk), and nothing is installed or updated without the
   consent dialog; an update that adds a permission, host, network or use of one asks again (networks: API level 10; `NETWORKS_OFFERED` in `plugin-manifest.js` is true since bridge 0.11.1, the first released one with a driver. Beside an older bridge the page shows nothing of networks but one sentence with the way to update, at a plugin that names one and at a pasted link: `tooOldForNets` in `networks.js`; test/old-bridge-networks.test.js).
   What a plugin does on a network goes through `plugin-networks.js` alone: each call for a declared network and use, a search
   only with typed words or after a press and then shown, a fetch only after Mote's own sheet. Such a search may be the first on a `makesName` network;
   nothing else a plugin does connects it. A plugin gets handles and cut
   paths (`forPlugin`, a list of allowed keys), never a user name, an address, the bridge's words or whether the name is a kept one.
   A plugin never gets a source's name or a network's link; it may hand one in only for a network it names, through the card.
   Free proxies go through `plugin-proxy.js` alone (permission `proxy`, API level 11, with a bridge that has `can.test`, 0.11): a test only on the bridge's own computer and the
   first after a start only after a press, a proxy put to use only by a press in Mote's own dialog, stored as `plugin:<id>`. The plugin gets words and numbers about the addresses it named, never which proxy is in use or why none can be tried. Network access goes only to
   declared https hosts (`plugin-net.js`), without credentials or referrer; through the bridge only via
   `/fetch` with the plugin's declared `hosts` (checked on every redirect), which refuses private addresses.
   Plugin messages are walked as trees with node and depth caps before anything reads them. Every link
   from a plugin goes through `reduceMagnet` / `reduceLink` (`plugin-page.js`): info-hash, plain name and
   `KNOWN_TRACKERS` only (plus, with the `trackers` permission, at most 4 of its own trackers on its declared
   hosts; a source definition's `trackers` field takes the same path via `sourceLink`); never pass a plugin's
   other trackers, web seeds or other URLs to the engine and never merge them into an existing item. Anything the user sees happen (open, play, navigate, warm/keep)
   needs a fresh press in that plugin's own UI (`createActivation`). A field's `change` counts as one only while the field
   is still on the page (`plugin-view.js`): a browser also fires it on a field that a redraw removes. Subtitles, from a plugin or a torrent, reach a
   `<track>` only as a file `toVtt` wrote from `parseSubtitles`' cues, never as the text that was supplied. A plugin that ended badly is not
   auto-started, and a load at the plugins section (`#/settings[/plugins]`, or the old `#/plugins`) starts none. `cast` and `lan` are reserved and refused. The Android app's
   object (`moteHost`, read once by `js/host.js`) carries the bridge's token: only the app's own origin, the top window and an
   own, fixed property count, and no part of it goes into an API call, a link, a log or storage. At that origin without a valid
   one the page shows an error and does not start (`startHost`), and no service worker is ever registered there. Never add an
   API call without a permission, a limit and tests for the refusing case; never widen the sandbox or
   the CSP; a change to any of these needs the hostile-plugin browser check (below) run again.
   `mote.health.check` (permission `health`, API level 3) asks only about torrents the plugin listed itself this session
   (its search results and its views' `{ open }` actions, `createReturned`, 500 per plugin, memory only) or, with
   `library.read`, library items; never one whose reduced link kept the plugin's own trackers (`carriesOwn`); at most 50
   a call, 6 calls a minute and 200 a day (`BUDGETS.health`, cached answers count); `unavailable` without the bridge or
   with its setting off. It gets back only `pluginView` (score, band, seeders, leechers, age): the score is the trackers'
   counts alone (`score({ ...f, own: null, dht: null }, {}, need)`), so it never moves with this connection's
   peak, limit or incoming, with the bridge's own measurements (a watch-history probe otherwise) or with the DHT count of
   the user's deep check; `me` is never in the plugin path. Without `library.read` a listed hash the library holds is
   asked and answered as any listed hash; one the bridge says is `private` (nothing scraped) is answered with what
   the bridge says of a random stand-in hash asked in its place (`standIn`, one per plugin and torrent, memory only;
   `PENDING` on the first ask while the stand-in's first ask goes out), so it follows a dead stranger's real answers,
   trackers answering or not, and the private torrent itself is never scraped; residual: a held public torrent's counts may include its own trackers; `age` counts at most
   from the plugin's own first ask (`firstAsked`) and every answer takes at least `API_LIMITS.healthFloor` (1.6 s), so an
   answer the page already held does not say the user looked at it; a private torrent has no score there. A library item
   is asked about whatever trackers it names (also for tiles and item lines): the bridge is the privacy gate (its info
   dict's `private`, or one it cannot read: no target, state `private`). Health is automatic only for torrents in this
   library (`checkable`'s `inLib`): an item only a linked bridge holds is never asked about. A plugin's result row not in
   the library is checked only when the plugin holds `health` or after the user presses **check health** on that list,
   for that search (`listHealth`, `badgesRow(x, inLib, allowed)`; never a row that kept its own trackers and is not in
   the library): a plugin with only `search` cannot choose hashes this machine sends to public trackers.
   **Source definitions** (SOURCES.md) are a stranger's data run by trusted code (`source-*.js`): they are
   never evaluated, their requests go only through the plugin's `net.fetch`, every address built from or
   read out of an answer is re-checked against the declared hosts, their patterns run only on the
   linear-time engine in `source-regex.js` (never `RegExp`), and every limit in `SOURCE_LIMITS` /
   `RUN_LIMITS` / `DOM_LIMITS` has a test for the refusing case. Never add an expression language, a
   header beyond `HEADERS`, or a way for a definition to name code.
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

Defender: before a release is published, the `Windows Defender` job of `bridge-release.yml` scans the Windows program with the
definitions of that day; a find stops the release, and so does a scan that does not find its own test file. It runs in pull
requests too. It proves little when it finds nothing: no cloud, no installation, and only that day (0.10.1 was taken for a trojan
on a user's computer and is clean there). Never change the program only to get past a scanner: report the wrong detection.
A wrong find holds back the files for the other systems too, by choice. The way past it is a pull request that changes the workflow, with
the reason in it and the user's own yes; never a job skipped by hand. `release` publishes only the very file that was scanned (SHA-256).

A built bridge is tried: `scripts/bridge-proof.mjs <program>` starts the released file in an empty directory, has it answer on
loopback, fetch one https page, check a made torrent's pieces and quit, and reads its log. `bridge-release.yml` runs it on every
file a runner can run (not Android's), and on a tag or a run by hand runs the unit tests once more on a release build
(`tests-release`, which publishing does not wait for).

Bridge size: `bridge/size-budget.txt` holds the most bytes each released file may have, as downloaded. After the
builds, the `Size budget` job of `bridge-release.yml` runs `node scripts/bridge-size.mjs <dir>` and puts one table in
the run's summary. A pull request with a file over budget, missing or not listed fails. Raise a number (the
table's `Size + 1 %`) only in the pull request that needs it, with the reason in its text; lower it when a pull
request shrinks the build. On a tag, over budget is a warning, and publishing never waits for this job.

Build machine paths: `scripts/bridge-paths.mjs env <target>` gives the release builds their `RUSTFLAGS` (after `cargo fetch`):
`--remap-path-prefix` writes `r` for the registry's directory and `g` for the git checkouts, so the program names no directory of the
machine that built it and is smaller. `RUSTFLAGS` replaces, never adds: Windows' `+crt-static` is made there too, and no build step may set its own.
On Windows the universal C runtime is the system's (`ucrt.lib`), and the job fails when the program imports a file that is not on its list.
The released files are built by one named compiler (`RUST` in `bridge-release.yml`), which compiles the standard library for size
(`-Zbuild-std`, `RUSTC_BOOTSTRAP=1`, in the build steps only); `--program` gives its sources the name `s`. A plain `cargo build` is as before.
The same `--program` also gives the linker options that only the released programs get (packed relocations, identical code kept
once, no unwind tables on Linux); the script says which per target.
aws-lc's C files need the compiler's own flag on Windows (`/d1trimfile`, undocumented, once per spelling of the directory). `check <program>`
then fails a pull request whose program still names cargo's directory or the toolchain's (a warning on a tag). The compiler's own `/rustc/<hash>/…` may stay.
A build by hand has the whole paths; `log::src_tail` makes both read the same in `bridge.log`.

Run it locally: `python -m http.server 8137 --bind 127.0.0.1`, then
`cargo run -- --site http://127.0.0.1:8137` in `bridge/`.

## Layout

```
index.html, style.css   the page (an inline script, the same in remote/, watches whether the app started); manifest.webmanifest + icons/ make it an installable app
sw.js           the one service worker: importScripts WebTorrent's sw.min.js (streams, vendored, never
                edited) + js/swpolicy.js, and keeps the app shell for offline use (thin glue)
js/swpolicy.js  the worker's decisions: which requests it handles, cache or network, what to store (tested;
                a classic script and an ES module at once, see its header)
js/pwa.js       installed app: install offer, update notice, launch entries (tested)
js/codec.js     magnet parsing + share-link codec            (tested)
js/infer.js     media metadata from file paths                (tested)
js/books.js     audiobooks: which audio is a book, author/series from names, one timeline over all
                its files, chapters, progress, why a book may be filed wrongly (UNSURE) (tested)
js/review.js    films, shows, albums: what needs a look, its words, fine as is, "it's a book" (tested)
js/watching.js  films and shows: up next (part, episode, collection), the countdown, resuming a little earlier (tested)
js/listening.js audiobooks: resuming a little earlier, sleep timer, way back after a jump, another device's newer place (tested)
js/bookinfo.js  audiobook lookups at Open Library and Apple Books: matching, cleaning, queue, stored records (tested)
js/mediainfo.js film, show and album lookups (Cinemeta, TVmaze, Apple): matching (title + year, artist), pictures, per-host queue, stored records (tested)
js/infosource.js where an item's lookup stands, "no details", look up again, its own details or the looked-up ones (tested)
js/matchpick.js "pick a match": the pick's formats, the sheet's fields, order, words and states (tested)
js/tags.js      tag + cover readers, MP3 running time: ID3v2, FLAC, Ogg Vorbis/Opus; MP4 and MKV through mp4.js / mkv.js (tested)
js/mp4.js       MP4 / M4A / M4B boxes: iTunes tags, covr, running time, picture size, chapter marks (tested)
js/mkv.js       Matroska: cue index for Fix audio, its slices for the converter, its audio tracks' codecs, and the peek (length, size, attached cover) (tested)
js/asf.js       Windows Media (ASF/WMA): header, packet send times, the packets that cover a stretch of time (tested)
js/dockaudio.js the dock's undecodable audio: which files convert at once, where they are read, the silent stand-in,
                temporary copies' names and locks (tested)
js/pcm.js       the converter's decisions: ffmpeg arguments (speed with the pitch kept), where chunks play (tested)
js/peek.js      reading inside files when a torrent arrives: caps, byte meters, plan, queue (tested)
js/library.js   the library: index (localStorage) + detail (IndexedDB), migration, stamps, snapshot/applyImport (tested)
js/playlists.js one playlist: every change to it, limits, cleaning a stranger's (tested)
js/netitem.js   library items that are no torrent (`nw`): what an item is fetched as, why one cannot be fetched (tested; also over the
                library of 0.10.2, `test/old-page.js`)
js/networks.js  networks beside torrents, the page's side: the bridge's facts checked (`factsOf`), a bridge too old for networks (`tooOldForNets`, before 0.11.1: the page shows nothing of them but that sentence, with the update), every sentence made from them, a manifest's
                networks in the dialog, which networks appear, when a search carries `first` (`firstWord`), which networks the bridge is told a plugin names (`toAllow`), those whose last plugin left while it did not answer (`pmeta` `leftOn`). The page names no network (`test/no-network-names.test.js`) (tested)
js/netsettings.js  networks in the settings: a row for each that appears (`netRow`), the sign-in's three kinds of account and its request's body, a sent sign-in's outcome (`since` tells
                it from the account before), the one notice after the first song where the bridge makes the name (`firstDue`), the bridge's refusals in words and what leads on from each, the account's sheet, the one mark in the header. app.js draws it (`NS`, `netSection`, `netSignIn`, `netAccount`). A password is in the field, the
                request's body and the element that shows it, and nowhere else (tested)
js/sharing.js   what I share: the names the bridge is told of the library's music (`namesOf`, `nameCalls`), the list by artist and album with the reason
                beside each (`shareList`), the calls for leaving out and sharing again (`callsFor`, `backTries`), how it stands (`headOf`). app.js draws it (`SH`, `shareView`) (tested)
js/copies.js    the rows of a network search as albums and songs: which copy is which person's, its quality from the file's own facts, the order
                they are picked in, the words for why (pure) (tested)
js/netlink.js     the card of a network's own link, and of one person's list from a search result: only the bridge reads it, nothing goes to a network before the press, the list, the fetch and the words of every refusal (tested; over a stand-in bridge too)
js/netlink-view.js  draws the card, names as text (tested)
js/netsearch.js  the owner's search over the networks: where a plugin that is on names one, asked by itself for words the owner typed (at Enter, or after 1.5 s still and 3 characters), and at "search again"; nothing while there is no way out, and nothing kept to be sent later; stop, the words of each state, the page of a find, the
                fetch of a copy; over given functions (tested with `test/network-bridge.js`)
js/marks.js     where an item came from: which mark, whether any shows at all (decided once per draw), its elements; the shape from the network's facts (tested)
js/netpicture.js  the picture of that search: who answered, around this Mote, fetches and uploads; the band over the results and the
                round one while a song loads. Numbers in, positions out, draw() on a 2d context; its words (tested)
js/netpicture-view.js  the band's elements, pointing by pointer, keyboard and remote; app.js draws frames only while something moves (tested)
js/netwait.js   a network's song whose bytes are not here: in line, asked, refused, gone, stopped, in words; the player never takes that
                for a format it cannot play; which song goes on while one in turn waits (`holdOver`) (tested)
js/netperson.js what a person on a network wrote, about themselves (asked at the press) and to the owner: reading only, hiding, who wrote (the line in the network's row in the settings), and the words; netperson-view.js draws it as plain text (both tested)
js/netsearch-view.js  draws it: the "from networks" section of the search and the page of an album or song, names as text (tested)
js/plugin-networks.js  `mote.networks` for plugins, the page's side: budgets, searches, folders, the sheet's model, downloads and their events,
                net rows; over given functions, so tested with `test/network-bridge.js`, a scripted stand-in of the bridge's layer (tested)
js/plugin-proxy.js  `mote.proxy` for plugins: who may have free proxies tried or suggest one and when, what the plugin is told, the dialog's words (tested)
js/libfile.js   library files (.mote): gzip'd v2 JSON, playlists with the edits, limits, cleaning a stranger's file, plugin entries, their settings only when asked (tested)
js/libplan.js   importing one: merge per file, add/replace plan, undo batch, every word of the backup page (tested)
js/db.js        segmented localStorage store, crash-safe commit, two-tab merge (tested)
js/listview.js  a playlist's page and tile: what a row says (here, on a linked library, gone), picture, counts, the grip's
                keys, the songs it plays (tested)
js/spectrum.js  what a picture knows of the sound: bands, wave, beat, the clock form; calm(), the limit on flashing (tested)
js/palette.js   a picture's four colours from a cover's pixels (tested)
js/soundtap.js  listening beside the sound for the pictures: which source, when to open and close (tested)
js/visuals.js   the stage that draws a picture frame by frame, its budget, and the pictures: words, tiles, bars, disc, ridge (tested)
js/visual-def.js   a plugin's picture, a scene in JSON: the check, the caps, the sentences for its author (tested)
js/visual-scene.js draws a scene, and decides for each layer how fast it may follow the sound (tested)
js/adding.js    "add to playlist": an album's or artist's songs, the chooser, a song already there, undo (tested)
js/late.js      what a page that is going had not saved yet: written at once, taken over by the next start (tested)
js/playlist-store.js where playlists are kept: a key each, written after the library, giving way to it (tested)
js/detail.js    file lists + thumbnails by info-hash, in-memory cache   (tested)
js/idb.js       thin IndexedDB adapter behind detail.js       (tested with a fake)
js/docs.js      sync documents: ids, stamps, tombstones, last-writer-wins (tested)
js/query.js     search syntax: text, field:value, ranges, -negation, "phrases", sort (tested)
js/search.js    in-memory search index + grouping results like the catalog (tested)
js/sync.js      library sync with the bridge: when to push, pull, adopt (tested against a fake bridge)
js/format.js    sizes, times, counts, tile colour, the cover of a tile without a picture, sideways scroll edges, where a tab scrolls into sight, where a redrawn tab strip stands (tested)
js/routes.js    hash routes + link builders, old routes -> new (canonicalHash), shared text and app launches -> fragment (tested)
js/nav.js       navigation: the bounded pivot row, apps / devices / settings sub-pivots, device tiles, the scope switch (tested)
js/topbar.js    the header's marks and words: which are shown, what each says, their order, wide or narrow (tested)
js/subtitles.js subtitles from torrents and plugins: SRT/WebVTT -> cues -> a clean file, plugins' tracks (tested)
js/keys.js      keyboard shortcut and focus decisions, which press on a dialog's backdrop closes it (tested)
js/playorder.js the order songs play in: shuffle by a seed, repeat, next, previous and its history, the queue; which songs,
                `songsOf` in shelves.js (tested)
js/queue.js     what the queue's buttons and dialog do and say: can a song be played, add, undo, the focus (tested)
js/comeback.js  the music after a reload: the key `mote:now`, what it holds, its cap, giving way to the library and the playlists (tested)
js/docksong.js  which song the dock is about (asked for, came back after a reload, plays), and the only place that changes it (tested)
js/playing.js   the playing view (the dock's full screen for music): its words, layout, the stage's cover and lines, when its rows leave (tested)
js/fades.js     songs that run into each other: when, how long, how loud each is, the words in settings (tested)
js/decks.js     the dock's two audio elements: when the next song may be loaded into the second, the hand-over, back to one (tested)
js/fader.js     when the dock's songs fade, and everything that ends it: the wiring between decks.js, fades.js and the dock (tested)
js/imagesize.js what kind of picture bytes are and its size, from the header, before anything is decoded (tested)
js/fullcover.js the embedded cover in full, in the playing view: when it is read, caps, is it the one shown (tested)
js/layers.js    what Back closes: a history entry for each sheet and for the playing view (tested)
js/rowmenu.js   the menu at the end of a song's row: which entries, and why one cannot be pressed (tested)
js/bridgeinfo.js settings, bridge and network: what the running bridge reports, its settings as fields, their bounds; the switch
                "play from your other Motes" only where `/bridge` `fromMotes.available`, a line where not (tested)
js/handed.js    what another app handed to the Android app, read for the question before it is opened (tested)
js/host.js      the Android app around the page: its bridge's address, saving a copy, what other apps hand over, the back button, its updates; null in a browser (tested)
js/platform.js  which bridge build fits this device, install steps (tested)
js/onboard.js   without a bridge: which notice a view gets (the front page, a banner, none) (tested)
js/front.js     the front page (home with no bridge and an empty library, and `#/about`): its parts, their order and every word (tested)
js/stages.js    the loader steps (start, seek), torrent status words, what the audio dock waits for, why a file did not play (tested)
js/swarm.js     the picture of the peers in the loader: the bridge's `swarm` read as a stranger's data, where each peer stands,
                what a sample changes, one frame on a 2d context, whether it is there (tested)
js/peersicon.js the peers' icon beside the details of what plays: when it is there and moves, what its panel says and where it stands (tested)
js/motemark.js  the Mote mark in the player: its words, held still against flicker, when it lies over the film (tested)
js/handles.js   the page's torrent objects: one per hash, ready or closed, who may have one, which may go, when the player opens its torrent again (tested)
js/cache.js     bridge cache: file/torrent states, warm/keep actions, have ranges, words, trackers to give back to the bridge (tested)
js/disk.js      keep and warm without playing: which files an item's press covers, how a set stands, whether it fits,
                what was asked and not answered yet, the words of the disk line, a row, the header, a tile's corner
                and its choice, where that choice opens (tested)
js/health.js    stream health, the page side: the score from the bridge's facts, the bands and words, the cache and
                queue, what the tiles, the item line, the why-sheet and a plugin are shown (`pluginView`) (tested)
js/watchtell.js tells the bridge which files were watched to the end, and which are not after all until it has heard it (tested)
js/viewing.js   the viewing lease: what this page's players watch, the open title's next and the next song, the 0.8.0 gate (tested)
js/downloads.js "fetching now" on the bridge page: the bridge's list checked, rows, pause/resume (tested)
js/remotes.js   other bridges: join links, a remote list's checks, shelves, states, words (tested)
js/sources.js   the library merged with other bridges' lists: dedupe, origin, filter, badges (tested; memory only)
js/motelink.js  a pasted, typed or loaded Mote link: which dialog it opens; one with a key is never a search and leaves
                the address before the bridge is asked (tested)
js/otherstep.js  a step on another device: one line "On <name>: path, press", names apart and cut; ui.js `stepLine` draws it (tested)
js/playlink.js  play links: a code's row and time, the notice of a new device, the opening side's consent and errors, why not from a Mote (tested)
js/uses.js      what this Mote is for: the use cases, how each stands (worked out from the bridge's answers, never stored), what turning
                one on or off sends and says; only the ticks are stored, the pref `uses`; also the tab `#/settings/mote`,
                who gets the first run or the line on home, and every word of them; app.js draws it (`UC`, `showMote`, `greetHome`) (tested)
js/connect.js   connect a device: the link `#c=` that holds a play code and a remote's pairing, what the screen turns on and takes back,
                which half a device takes, what each press gives (its words), the other way round after four digits (also what is
                said when the other Mote is not found, and that a yes whose bridge was removed does not count), the answer; app.js draws
                it (`CN`, `askConnect`, `askConnectLink`, `showAnswer`). Feature flags: `share.pin` (both directions), `nearby.timed` (tested)
js/wants.js     what other Motes ask this one to download, for its owner: the pair's box with its sentence, the notice, the question, the list, every word of it (tested)
js/instep.js    keeping in step with linked Motes, for its owner: each device's switch and lines, what can be put back, the message after a removal (tested)
js/there.js     asking another Mote to download there: which can be asked, the requests, its book and every word for the device that asks (tested)
js/nearby.js    bridges nearby: what the owner is asked, the four digits typed (`typeDigits`; the card never shows them), the asker's rows (also the
                linked ones no search found), whether others can find this computer and the press for it (`seenLine`), when to search, words (tested)
js/qr.js        QR codes for links: byte mode, level M, versions 1-10 (tested; read back with jsqr, a devDependency)
js/markdown.js  the docs' Markdown: a strict CommonMark subset to a tree of plain nodes, link and image targets, heading
                ids as GitHub makes them, the outline; caps in MD_LIMITS; never HTML (tested)
js/docsite.js   the docs page: nav.json checked, routes (#/<page>/<heading>), links on the site, search, the tree built
                into elements with createElement and text nodes only (tested)
js/pad-pair.js  remotes ("pads": "remotes" means other bridges): pairing links #p=, the page's and the phone's records, claiming (tested)
js/pad-wire.js  remotes: every message checked, the handshake MACs over both DTLS fingerprints, rate buckets (tested)
js/pad-signal.js remotes: one offer (in copies, one per peer the room can hold) and one answer through the WebSocket trackers, the room's hash as info-hash (tested, fake tracker)
js/ip.js        which IPv4 addresses are private or Tailscale's (tested)
js/pad-meet.js  remotes: the bridge as the meeting point: the hint in the link, private addresses sealed for the SDP (tested)
js/pad-link.js  remotes: peer connection, channel, handshake, keep-alive (tested against fake RTC)
js/pad-host.js  remotes: the page hosting them: limits on offers, handshakes, messages (tested end to end with pad-client)
js/pad-client.js remotes: the phone connecting (tested end to end with pad-host)
js/pad-tv.js    remotes: what a press does in each state of the page, what a remote may not do, what it is told, the strip's sections, speeds, subtitles (tested)
js/pad-remote.js remotes: the remote app's decisions: connection states and words, the bar between messages, its screens and pivots, the touchpad's steps, pictures joined (tested)
js/spatial.js   remotes: which target lies up/down/left/right, groups entered by memory, the start, the edge, the ring's box (tested)
js/pad-focus.js remotes: what a TV remote's arrows may land on (default deny, the target table, data-pad*), memory per route (tested)
js/pad-mount.js remotes: one remote in two shells: what a mount started and takes back, its menu and head per shell, never itself (tested)
remote/         the remote app (index.html, remote.js, remote.css, its own manifest): a thin browser-bound shell over js/pad-*.js;
                `mountRemote(root, { shell, own, onClose })` draws it, at remote/ or as a layer inside Mote
docs/           the user documentation: Markdown files that read on GitHub and are what the site shows at docs/
                (index.html, site.js: a thin shell over js/markdown.js and js/docsite.js; docs.css: the app's
                tokens only; nav.json: sections and page order; images/: pictures, openly licensed media only).
                The app's help links (header, bridge panel, empty home, bridge page) go here
js/engine.js    WebTorrent / bridge switch                    (browser-bound)
js/bridge.js    makes the bridge look like WebTorrent         (browser-bound)
js/oldbridge.js  at mote.watch, a bridge from before 0.10.1 (it answers the old address only) told from no bridge, and the words (tested)
js/door.js      the door from the page's side: who may ask, asking the three ports, one press, what an answer means, coming back
                after a new pairing, when the notice counts as seen, the words. Imported by app.js alone, never by remote/ (tested)
js/gate.js      what the bridge says of its hold on torrent traffic (`gate`, from 0.11 on: a VPN it holds to, a proxy, the stop by hand), checked;
                what may be shown and pressed for it, what the browser itself may do beside it, all its words, the bodies of its requests, what is
                said when a change did not come about, and when the whole gate is asked for (`gateWatch`: only when the stream's `rev` is another one; while it cannot be had, the stream's short form is laid over what is shown). Beside a bridge
                without `can.stop` the page shows nothing of it and asks nothing. The switch for the VPN and the proxy's form need `can.vpn` and
                `can.proxy`; which connections there are comes from `GET /gate` alone, asked for when the group or the choice is opened. A press is the answer: no
                question after it, what happens stands beside the button. A reason or a kind of connection this page does not know stays closed, or is called unknown, and always has a way out. The proxy's password leaves its field as it is sent, and is kept nowhere (tested)
js/protect.js   before the first torrent (`gate.why: choose`): the choice's rows and words, what a press that starts a torrent meets, the press that
                waits (done once; 2 minutes, not counted while the choice is open or a proxy is tried, 10 at most), what the torrent's page, another device and a remote are told, and when the reminder is due (a line under the header, asked for at a start by hand and drawn after it, not over a film, unanswered at most once a day). Nothing is
                preselected, and a browser never loads a torrent itself while the choice is open (tested)
js/proxy-presets.js  proxies whose provider says how to reach them, as data; one nobody has tried with Mote is not shown (tested)
js/pairlink.js  the bridge's link in a browser that is paired already: tried first, kept while no bridge answers, never saved over another token without a question (tested)
js/bridge-wait.js  the browser's six connections to the bridge: who holds the events stream, how long a request waits,
                looking for a paired bridge that has not answered (tested)
js/audioguard.js  whether a film's sound plays (header or probe), and keeping sound going: chunk retries and converter restarts, exact reads, stream reloads, vanished sound (tested)
js/fixaudio.js  ffmpeg.wasm chunked PCM audio for AC3/DTS in the theater and WMA/APE in the dock (browser-bound)
js/app.js, ui.js  routing, views, theater, dock, plugin glue   (browser-bound)
js/plugin-zip.js       zip reader/writer with the package limits      (tested)
js/plugin-manifest.js  plugin.json: validation, permissions, hosts, consent words, versions (tested)
js/plugin-package.js   package checks, the worker script, assets   (tested)
js/plugin-sandbox.js   sandboxed iframe + worker + CSP             (tested with a fake document; run in Chrome)
js/plugin-runtime.js   lockdown + the `mote` API inside the worker (tested; lockdown verified in Chrome)
js/plugin-rpc.js       the message channel: limits, timeouts, errors (tested)
js/plugin-api.js       the host API table, one permission per call (tested)
js/plugin-net.js       net.fetch: declared hosts, limits, direct or via the bridge's /fetch (tested)
js/plugin-extract.js   parse.extract / links / text on an inert parser (tested)
js/plugin-view.js      view trees: check + render with Mote's components; drawn again, what the user typed, pressed and looks at stays (tested)
js/plugin-store.js     plugins / pdata / pmeta in IndexedDB, storage quota (tested)
js/plugin-host.js      install, update, remove, enable, start, crash, restart (tested end to end in Node)
js/plugin-registry.js  contributions, media-type claims, what to classify (tested)
js/plugin-repo.js      repositories: addresses, mote-plugins.json, assembling a package (tested)
js/plugin-disksync.js  copies on the bridge's disk: reconcile, offers, removals (tested against a fake)
js/plugin-hints.js     hints of where a plugin could come from: what your other Motes say they run, the repository a library file names (tested)
js/plugin-page.js      the plugins section's decisions: consent, rows, results, classify pass (tested)
js/shelf-search.js     a plugin tab: the day's part of a long list, titles found without a request (tested)
js/plugin-sources.js   a plugin's source definitions as providers, shelves tabs, resolve (tested in the host)
js/source-def.js       source definitions: the format, validation with plain-language errors (tested)
js/source-run.js       the interpreter: requests, rows, fields, transforms, paging, detail (tested)
js/source-keep.js      a list whose site is asked rarely: one kept answer for all tabs, pauses after errors (tested)
js/source-fields.js    the standard metadata fields, normal forms, stored record, precedence (tested)
js/source-regex.js     linear-time pattern engine (Pike VM) for definitions (tested)
js/source-dom.js       HTML/XML parser + CSS selectors, same in the page and Node (tested)
js/source-torrent.js   .torrent -> v1 info-hash, name, size, files (tested)
js/source-fixture.js   fixtures: a definition against saved answers (CLI, CI, tests)
plugins/        reference plugins (listed in mote-plugins.json), each with test/*.test.mjs, and fixtures/ for
                source definitions; not shipped. SOURCES.md documents the definition format
mote-plugins.json  makes this repository a plugin repository
bridge/         Rust: librqbit + axum, pairing via #b=<port>.<token>; API.md is the HTTP contract
                api.rs routes + guard, store/ cache runtime, cache.rs / paths.rs pure decisions (tested),
                store/ is one module in files: mod.rs (`Store`, the index, add, forget, apply, tick, reconcile,
                the per-torrent record `Runtime` (`private`, bytes fetched) and `forget_runtime`, the one place a
                dropped or forgotten torrent's runtime state is cleared (a test names every `Store` field), the
                `Held:` line (`note_held`), the source scans, which read every file of `store/`, `egress/` and `net/` and fail on any other directory), session.rs (the librqbit session side: `Run` (a loaded torrent's state, `run_of`;
                every state decision asks it, tested as a table), `take_out` -> `Removed` (the only way a torrent
                leaves librqbit's session with its data kept: `load`, `park` or `discard` say what becomes of its
                verified pieces; a test reads every file of the module for any other `delete(_, false)`), loads,
                resume files, restarts, `ops` through `with_ops` / `to_end`), saves.rs (the save after a pause), index_file.rs (index.json's one writer), retry.rs (`ErrorRetry`), keep.rs (keep
                moves, the part record), preroll.rs (hot start: the stream held on a file a page shows next), holds.rs (stream first, the user's pauses, "fetching now"), tracking.rs
                (trackers checked, reloads, `tracker_upkeep`), watched.rs (what was watched to the end: the page's word, and all that takes it back), shared.rs (which files of a torrent are whole, and whether its tracker or its mark keeps it from being shared), asked.rs (what other Motes asked for: the runner that starts, clears and undoes it), hole.rs (a hole in a file, by the system's own call), test_support.rs (helpers its tests share)
                egress/ one gate for all traffic, built up in steps: ask.rs (what a page may ask, and is it on this computer?), http.rs (the only maker of
                a client for torrents and plugins), gate.rs (what holds now and its number; it shuts and opens the engine's
                way out), rules.rs (every rule that can be turned, one
                constant each), sources.rs (tests only: the only files that may open a socket, look a name up or start a program;
                new crates and functions of the system too), record.rs (what the owner
                asked for: gate.json, gate.held and gate.stop, a proxy's host, address and login, and whether a new installation has still to choose), remind.rs (pure: since when the owner was not reminded), way.rs (pure: what holds now, who is held, what the engine
                is made with), watch.rs (is the chosen VPN there, and does everything leave through it? from what a look found), clock.rs (a clock
                that counts sleep, the only one read there), socks.rs (the SOCKS5 client over a stream it is given,
                opening none; its fake proxy for tests, `testkit`; tested), tamper.rs (is a site's certificate still its own
                through the proxy? `TARGETS`, and what counts as failed or unknown; `SPEED`, the file that says how fast it is; tested), finder.rs (are there proxies at the
                addresses a plugin found? what may be tried, how long each is left alone, the words; tested), sample_*.rs (the look itself, per system: the adapters,
                which way a socket connected to `PROBES` would leave, and being told of a change; it sends nothing), tie.rs (a socket tied to an
                adapter; tested on loopback), proxied.rs (the watch over the proxy: greetings, pauses, tampering checks; trying one out
                before it is stored; tested against `testkit` in paused time), reach.rs (where the proxy leads: a CONNECT to
                the built-in trackers, the proxy's answers in words, one log line per change; a round is dropped and its answers are forgotten when the proxy is no longer open at that address; tested), bound.rs (the watch over the chosen VPN, and the gate's own sockets tied to it), dns.rs (names under a
                VPN hold, asked through it and never of the system; tested)
                net/ networks beside BitTorrent (#293), the feature `networks`: layer.rs does the work for all of them (sign-in, searches,
                lists, items, the one place that fetches their files, waiting reads), first.rs the login the bridge makes at the first press, api.rs the routes and where the rest of the bridge asks
                it, notes.rs (what a source wrote: cut, cleaned, in memory only, with its limits), driver.rs the trait and all that a driver gets, facts.rs what a network is and which endings may be fetched, rules.rs the limits on what strangers send,
                again.rs (is a row another copy of a song? pure, a table of cases), copies.rs (the layer: binding a file to another copy, finding one, what is looked for each hour),
                link.rs (a network's own link: which schemes, its limits, what it leads to; the driver reads and writes it), handles.rs, id.rs, item.rs (`<cache>/<id>/item.json`), ranges.rs, account.rs (whose login a sign-in uses, names made from words.txt and their
                limits; given_names.txt is for its test), settings.rs (`<data>/net-<id>.json`), share.rs (what of
                the music here others may see, by which names, and what is left out: `net-names.json`, `net-left.json`), send.rs (who
                waits for which of it, whose turn it is, and the bytes that go out: a driver has only its `Shelf`), shared.rs (its routes, and what the store
                knows of a torrent's files), registry.rs (one line each); drivers/ one
                directory each, `example` and `shelf` (persons; servers) for tests. *_tests.rs beside them; the ones over the whole router do not run on Windows
                the first real network's driver (Soulseek), behind a feature of its own that is on in every released build (`default` in bridge/Cargo.toml; `drivers` in android/bridge-jni/Cargo.toml): mod.rs (its facts, its links), wire.rs (how messages are written, bounded reading,
                unpacking with a limit, names in old letters), md5.rs, session.rs (the sign-in and all the server tells), people.rs (links to people, each dialled from here, and how much one of them may have done at once), fetch.rs (files,
                lists and the words about themselves of others), give.rs (answers, lists and files for others, from the `Shelf`), tree.rs (the tree that passes searches down); standin_tests.rs is its server and its
                people on 127.0.0.1. Its tests never dial another address
                testnet.rs the scripted servers behind `example` and `shelf`, in tests and with the feature `test-drivers` only; testnet_bridge.rs a whole bridge
                around a driver, asked over its routes (tests off Windows)
                library.rs the page's library mirror: merge, limits, library.json (tested)
                egress/names.rs the only place that asks the system for a name's addresses: each on a plain thread, so no end of the bridge
                waits for a lookup without an answer (a test scans for others; tests ask the network for no name).
                Only the gate and the watch over the proxy call it. The thread itself holds the place it counts for: 128 for tracker names in the whole process, 8 for `/fetch` apart
                netguard.rs fetch rules: addresses, ports, headers, redirects (tested); fetch.rs runs them
                (tested in process against 127.0.0.1 through a cfg(test)-only scope)
                ../build.rs the Windows program's name, version, icon (mote.ico) and manifest (`asInvoker`), written as a .res
                file without a crate; Windows reads them back in bridge-release.yml. The texts there must stay true
                owner.rs whether the program at the other end of a loopback connection is this user's (Linux, Windows): the
                system's table of connections, looked at twice; on Windows the process must be older than the
                connection (numbers are given again); whatever cannot be read is a refusal (tested, on Windows by
                its own CI job); and whether the bridge itself runs with more rights than a user
                browser.rs opens the page's link: only http(s) on Windows, by ShellExecuteEx itself (the crate `open` would
                start a hidden PowerShell); that crate elsewhere (tested, on Windows by the same CI job)
                ssdp.rs renderer discovery: parse + accept (tested), thin UDP code
                space.rs room on the cache's and the keep directory's disks for `/state`: each read by a thread of its own,
                never waited for, the last known value or null (tested)
                tickets.rs stream tickets + the tokenless route's checks (tested)
                plugins.rs plugin packages: zip validation, <data>/plugins store (tested)
                settings.rs what the page may change: checked fields, <data>/settings.json, restart hand-over (tested)
                viewers.rs viewing leases: parse, expiry, union, file_active, `next` (its grace, its 10 minutes,
                `pick_prerolls`: 2 torrents, 4 files) (tested)
                downloads.rs stream first and "fetching now": holds, levels, rows, rates, the list (tested)
                door.rs <data>/door.json: may browsers here find the bridge without its link (tested in a temp dir;
                unusable means off)
                hello.rs the door: the listener that gives the pairing to a browser of this user (tested on loopback)
                pairing.rs <data>/pairing.json: the per-install token and port (tested in a temp dir)
                install.rs self-install, start at login, swap with rollback: decide, targets, entries (tested;
                every function that changes the system does nothing in a debug build)
                no_update.rs in its place in the Android app (built without the feature `self-update`): /bridge says it cannot, and why
                update.rs signed self-update: verify, manifest, unpack, phases (tested with in-test keys and an
                openssl fixture in testdata/); release-keys.txt holds the public keys it trusts
                signature.rs is a text signed by one of the release keys? (tested in update.rs)
                licenses.rs the texts `--licenses` prints, built in (../licenses/ holds the Apache License) (tested)
                share.rs sharing the list with other bridges: links, share.json, the guest checks (tested)
                remotes.rs other bridges: remotes.json, addresses, asking for their lists (tested in
                process against 127.0.0.1 through a cfg(test)-only scope)
                nearby.rs bridges on the home network: finding (who is asked and when, and when each address is), asking
                (codes, limits), sealed lists, nearby.json
                (tested in process on 127.0.0.1; tests never broadcast)
                beside.rs a request to a paired bridge at home once more from the network card, when a VPN took the usual way: which address may go so
                (`card`), the order of the two ways, which one worked last (tested on 127.0.0.1; `egress/sources.rs` holds who may use it)
                neighbours.rs the system's neighbour table and its ways out, read only (parsers tested)
                home.rs the networks the bridge is found on for good: subnet and router's hardware address
                wants.rs what other Motes asked this one to download: the wire, the book and its states, wants.json (tested)
                want_host.rs the door for such a request (`POST /pair/{pid}/want`), and the one place that keeps the book and saves it
                want_ask.rs asking another Mote to download there: sealed, only where its list said `fetch`, its book checked before the page gets it (tested on 127.0.0.1)
                instep.rs linked Motes keep in step (#446): the ledger (`sync.json`), the records, the merge and its bounds; pure (tested)
                instep_back.rs what linked Motes removed here, kept for 30 days to be put back (`sync-back.json`, tested)
                instep_run.rs its door (`POST /pair/{pid}/sync`), its runner, the owner's routes (tested with two bridges in one process on 127.0.0.1)
                steady.rs sharing and the UDP port come up by themselves: when to try again, what to log, `waiting` (tested)
                playlink.rs play links: a code that makes one device a pair that may play; both sides' protocol (tested)
                meet.rs the meeting point: which STUN request is answered, to whom, how often, `/bridge`'s `meet` (tested)
                trackers.rs tracker check before librqbit: resolve with a deadline, use public only, store
                every tracker as given for later checks, merge lists, check asks in lists of 32, 512 a round
                (`batches`, `learn`; the one recorder of what a check decided); the tracker policy: what a load gives
                (its own and up to 12 of the public list, at most 8 of them fetched, `with_fallback`) and how a loaded handle compares (`view`, `Held`), and when it is loaded again (`action`,
                one table for start-up, before a start and upkeep); the public list in effect (`Public`, `public_list`,
                `set_public`, which only tracklist.rs calls) (tested)
                tracklist.rs the maintained public tracker list: the daily fetch from one fixed URL, `parse_list`,
                <data>/trackers.json, the 20-hour rule, the schedule (tested; the fetch in process against 127.0.0.1
                through a cfg(test)-only scope)
                streams.rs reads through librqbit: the cap on open reads (players, peeks), the stalled-read end (tested
                with paused tokio time)
                stuck.rs a player's read waiting on one piece: only what is said about it (0.9.2; helping
                with the piece is the patched librqbit's work): `oldest`, the `Held:` log line (`to_say`: whether and
                of which piece, `line`), and `selected`, which `recount` asks (tested)
                log.rs <data>/bridge.log: logln!/elogln! (console as before, plus the file), redact, the repeat
                limiter, rotation, the panic hook, a minimal tracing subscriber for librqbit's warnings (tested)
                peers.rs the `Peers:` log line: when (`peers_line`, tested) and the counters it reads (`sample`);
                the `swarm` key of `/events` (`swarm_json`, tested: numbers only, no address)
                health.rs stream health's decisions: the request, BEP 15 packets and answers, which trackers
                (`targets`, `Rank`), `Budget`, the answer cache, `Observed::fold` (the tick's own measurements,
                `TorrentEntry.seen`, `Index.line`), the reply (`facts_json`) (tested)
                healthnet.rs its thin UDP side: the socket, the receive task, names with a deadline, the round, the
                DHT sample (tested in process against a fake tracker on 127.0.0.1 through a cfg(test)-only scope)
                relay_host.rs lending pieces to a pair that may stream (the two share-listener routes, wired in):
                the request's checks, the torrent's layout from its info dict, which pieces may be lent (`servable`,
                `have_bits`), the reads (verified with `piece_ok` before sending), the places and the replay window
                (`Lender`), the bounded send (`timed_body`) (tested, and over HTTP on 127.0.0.1)
                relay.rs, relay_peer.rs, relay_pull.rs Mote-to-Mote streaming, the side that plays (`relay_pull.rs`:
                `Motes`, the `PieceSource` over HTTP to the bridges that lend, and `Pull`, the runtime: the
                setting `fromMotes`, what lists say is lent, the lender set on each handle (`give`) and why there is
                none (`why`); hooked in `prepare_load`, `add_stored` and `follow_lenders`; tested against
                `relay_host`'s own routes on 127.0.0.1 through `relay_host::testkit` and a scripted lender): the pure decisions and wire (`piece_ok`, `have_ok`, `Window64`, `wanted`, `piece_timeout`, `Request::parse` and
                its MAC) and librqbit's local peer over a `PieceSource` (`relay_peer.rs`: `Lender`, `Asks`,
                `parse_message`, `announce`; 4 fetches at once), tested over its pipe and against real librqbit
                sessions (`relay_proof_*`; those with a second session, which listens, not on Windows)
bridge/src/host.rs  the bridge inside another program (Mote's Android app): start, stop, restart in the process, its
                states and errors; the program does not use it. `main.rs` includes `lib.rs` instead of linking the
                library, which keeps the released files as small as before
test/           vitest unit tests, one file per module; test/docs-content.test.js keeps docs/ current (rule 11)
scripts/build.mjs   copies the site into dist/ (never plugins/ or test/)
scripts/plugin.mjs  validate / pack / dry-run / live: plugins with the page's own checks and every source
                    fixture (npm run plugins, part of check)
android/bridge-jni/  the bridge as the library in Mote's Android app: five functions over `host.rs` and `signature.rs`, a member of bridge/'s
                workspace (one Cargo.lock); built with panic=unwind, with the drivers (android/native); its budget is android/size-budget.txt, and it is
                never in mote-bridge.manifest, whose names every bridge in the field knows
scripts/bridge-size.mjs  compares the built bridge files with bridge/size-budget.txt (CI, see Commands)
scripts/speed-file.mjs  the site's speed-1.bin, always the same bytes: released bridges know its hash (tested; ci.yml, never in an app)
scripts/elf-align.mjs  that an Android library loads with 16 KB pages (CI)
scripts/bridge-proof.mjs  a built bridge still works: state, https, piece check, quit (CI, see Commands)
scripts/bridge-paths.mjs  the release builds' RUSTFLAGS, and that no build machine path is in the program (CI, see Commands)
scripts/app-release.mjs   the app's version code and the signed note about its newest version (tested; android-release.yml)
scripts/obtainium-pick.mjs  what Obtainium, given the repository's address alone, would install from a list of releases (tested; app-publish.mjs)
scripts/app-publish.mjs   puts a signed release of the app on GitHub: may break off anywhere and be run again; the repair by hand (tested; android-release.yml)
scripts/driver-alone.mjs fails a pull request that brings a network's driver and changes more in bridge/src/net/ than that driver and its own lines in the two lists (tested; CI)
scripts/no-updater.mjs   the desktop bridge's updater is not in the app's library (the app brings its bridge itself), and is in every released desktop program, or no installed bridge could update again (tested; CI)
scripts/app-whole.mjs    the built app has its own updater and, in the bridge's library, the networks' drivers (tested; CI)
scripts/android-log.mjs  did Mote itself crash or hang in an emulator's log? Other apps, and what falls with the system, do not count (tested; CI)
scripts/android-manifest.mjs  holds a built APK to its name, its key, its permissions, its one exported screen and no backup (tested; CI)
android/        the Android app (Gradle, Kotlin; CI only builds it, .github/workflows/android.yml):
                core/  every decision that needs no Android, plain Kotlin under a coverage gate (95 % of lines, 85 % of
                branches): `Page` (the one origin, which file answers), `Links` (what stays, goes to the browser or
                nowhere), `HostObject` (the script that sets `moteHost`), `BridgeKeeper` (one bridge, who needs it),
                `Json`, `Redact`, `Call` (what the page asks), `Saves` (save a copy), `Place` (where the big folders lie),
                `Background` (what goes on out of sight), `Incoming` and `Inbox` (what other apps hand over)
                updater/  the app's own updater, plain Kotlin under the same gate, linked into the app: `Note`, `Web`, `Updater`
                app/   a thin shell: `MainActivity` (the WebView), `PageClient`, `PageFiles` (dist/ from the APK),
                `Files` (Android's
                dialogs), `Arrivals` (intents of other apps), `FullScreen`, `Work` and `WorkService` (out of sight), `MoteApp` (holds the bridge), `NativeBridge` (the library's functions); src/androidTest runs in an
                emulator's WebView against a stand-in server that is only in the test APK
scripts/plugin-check.mjs  the hostile-plugin check of the sandbox in headless Chrome or Edge (by hand, see Testing)
scripts/icons.mjs   renders icons/*.png from the SVGs with headless Chrome (by hand; PNGs are committed)
.github/workflows/ci.yml   lint, test, coverage, build; deploys to GitHub Pages from main
```

## How to test things

* **Pure modules** (`codec`, `infer`, `books`, `listening`, `review`, `watching`, `bookinfo`, `mediainfo`, `infosource`, `matchpick`, `tags`, `mp4`, `mkv`, `asf`, `dockaudio`, `pcm`, `peek`, `library`, `playlists`, `playlist-store`, `late`, `listview`, `adding`, `libfile`, `libplan`, `db`, `detail`, `docs`, `query`, `search`, `sync`, `format`, `routes`, `nav`, `subtitles`, `keys`, `playorder`, `queue`, `rowmenu`, `comeback`, `docksong`, `layers`, `playing`, `fades`, `fader`, `decks`, `spectrum`, `palette`, `soundtap`, `visuals`, `imagesize`, `fullcover`, `platform`, `onboard`, `front`, `stages`, `swarm`, `netpicture`, `netpicture-view`, `netwait`, `peersicon`, `gate`, `protect`, `motemark`, `handles`, `cache`, `disk`, `health`, `remotes`, `sources`, `nearby`, `connect`, `qr`, `pad-pair`, `pad-wire`, `pad-signal`, `pad-link`, `pad-host`, `pad-client`, `pad-tv`, `pad-remote`, `spatial`, `pad-focus`, `viewing`, `downloads`, `bridgeinfo`, `pwa`, `swpolicy`, `markdown`, `docsite`): plain vitest. `swpolicy` is imported for its side effect (it publishes `globalThis.MoteSW`; it must stay free of `import`/`export` so `sw.js` can `importScripts` it, and a test checks that). `library` and `db` run against
  the in-memory `localStorage` in `test/storage.js` (it can fail a write mid-commit) and an in-memory
  detail backend; `idb` against a fake IndexedDB; `sync` against a fake bridge that merges like the real one; `tags` runs against a fake file with a `stream({start,end})`, `mp4`/`mkv`/`asf` against a `read(start, length)` over bytes built in the test. Every cap in `LIMITS` (peek.js), `TAG_LIMITS`, `MP4_LIMITS`, `PEEK_LIMITS` (mkv.js), `ASF_LIMITS` and `STAND_IN.maxSeconds` (dockaudio.js) has a test for the refusing case.
  Build binary fixtures in the test (see `test/tags.test.js`), do not commit sample media.
* **The service worker and the installed app** are browser-bound: drive headless Chrome over the DevTools
  protocol on a port of your own (127.0.0.1 is a secure context), with a fresh profile. `Page.getAppManifest`
  lists manifest errors, `Page.getInstallabilityErrors` must be empty; reload with the server stopped to prove
  the shell comes from Cache Storage; serve `dist/` under a `/mote/` prefix as well, since base-path mistakes
  only show there. Never register or unregister a worker, or clear storage, on someone's real profile.
* **Plugins**: the plugin-*.js modules are plain vitest. `test/pluginkit.js` runs a whole plugin in the
  real host, RPC and runtime with a Node stand-in for the sandbox (`runPlugin`, `fakeDeps`); a plugin's own
  tests use it (`plugins/*/test/*.test.mjs`). The Node stand-in is not a sandbox: the isolation itself
  (CSP, opaque origin, lockdown of the real worker globals) is verified only in headless Chrome, with the
  hostile plugin in `test/fixtures/hostile-plugin` installed from a zip on a port of your own; its tab
  lists every escape it tried, and every line must say blocked. `test/fixtures/throws-plugin` shows the
  page starting normally with a plugin that throws at load.
  `node scripts/plugin-check.mjs [chrome|edge|<path>]` does this check: the hostile plugin's tab and views, files that leave the
  function around them, then that Free to Share, Subtitles and Cast and facts start and answer (every site is stubbed, no bridge).
  By hand, never in CI. Without a bridge the three `mote.health.check` lines are blocked for want of one: they need a stand-in.
* **Source definitions**: every definition needs fixtures (saved answers + expected rows) in its plugin's
  `fixtures/`; `npm run plugins` runs them. Build hostile definitions and answers in the test
  (`test/source-run.test.js`). `node scripts/plugin.mjs live …` asks a real site; never in CI or tests.
* **Rust**: keep decisions in small pure functions (`host_allowed`, `origin_allowed`,
  `parse_range`, and the cache's `plan`, `pick_evictions`, `file_ranges`, `file_have`, `resolve_dirs`,
  `component_ok` in `cache.rs` / `paths.rs`, the library's `merge`, `parse_item`, `parse_file` in `library.rs`, `check_url`, `v4_public`, `v6_public`,
  `filter_headers`, `redirect` in `netguard.rs`, `accept` in `ssdp.rs`, `Tickets`, `stream_host_ok`, `peer_ok` in
  `tickets.rs`, `validate` in `plugins.rs`, `tracker_target` / `decide_trackers` in `netguard.rs`,
  `Shares`, `pick_port`, `start_on`, `guest_request_ok`, `listing` in `share.rs`, `servable` / `spans` / `have_bits` / `layout` / `query` / `relay_request_ok` / `Lender::admit` in `relay_host.rs`, `parse_remote`, `remote_dest_ok`, `check_list`, `attempts` in `remotes.rs`, everything but the loops in `nearby.rs` (time, addresses and networks are passed in), all of `meet.rs` and `steady.rs`,
  `Viewers` / `parse` / `file_active` / `pick_prerolls` in `viewers.rs`, `may_preroll` / `preroll_at` / `preroll_window` / `preroll_fits` / `evict_pinned` in `cache.rs`, `Gate::check` in `api.rs`, `wanted` / `next_hold` / `Pressure` / `row` / `snapshot` / `preroll_allowed` in `downloads.rs`, `decide` / `target` / `run_value` / `plist` /
  `desktop_entry` / `swap_with` in `install.rs`, `verify` in `signature.rs`, `parse_manifest` / `unpack` in `update.rs`, `parse` in `pairing.rs`, `format_line` / `rotate_needed` /
  `redact` / `Limiter` / `panic_text` / `Tap` in `log.rs`, `take` / `Guarded` in `streams.rs`, `session_options` / `set_aside_plan` /
  `start_with` / `peer_limit` / `peer_opts` / `files_line` / `listen_opts` / `port_free` / `listener_files` / `incoming_warn` / `is_listen_error` in `lib.rs`, `count_incoming` / `scan` in `peers.rs`, `port_clash` / `save_clash` in `settings.rs`, `incoming_json` in `api.rs`, `peers_line` / `tally` in `peers.rs`, `to_say` / `say_due` / `waiting` / `piece_at` / `oldest` / `selected` / `line` in `stuck.rs`, `Run` in `store/session.rs`,
  `view` / `Held::need` / `action` / `batches` / `with_fallback` / `Seen::ask_first` / `public_in_use` / `Public::with_fetched` in `trackers.rs`,
  `parse_list` / `entry_ok` / `etag_ok` / `File` (`parse_file`, `after`, `active`, `public`) / `next_fetch` / `info` in `tracklist.rs`,
  `parse_request` / `parse_connect` / `parse_scrape` / `reply_from_ok` / `targets` / `Rank` / `Budget` / `Cache` / `merge` / `Observed` / `facts_json` in `health.rs`) and unit-test those. Take a torrent out of the session with its data
  kept only through `take_out` (never `session.delete(_, false)`). Print with `logln!` / `elogln!`, never
  `println!` / `eprintln!`, so a bridge started at login (no console) still leaves its lines in `bridge.log`.
  Signature tests use keys made in the test or the openssl fixture in `bridge/testdata/`; never a real key. Build zip fixtures in the test
  (`plugins::testzip`). Fetch tests run against an in-process `127.0.0.1` server; tests never bind `0.0.0.0` and
  never send multicast or broadcast. Do not construct the whole `App` in a test, with one exception: `test_app` in
  `store/test_support.rs` (Linux and macOS, never Windows), for what only the tick or a whole request can show. It binds
  no listener, has no DHT and no discovery, starts no background task and keeps every directory in a temp dir; a test
  with it runs no torrent and calls nothing that checks a tracker (`prepare_load`: a play, a mode change, a resume),
  except a play of a torrent with no tracker that `test_register` has loaded and that stays loaded: its
  `prepare_load` checks nothing, and the test ends with `assert_no_tracker_asked`. The other exception is `host.rs`,
  `tests::whole`: a bridge as the app starts it, on 127.0.0.1, with saved settings that turn everything off that would use
  the network, and no torrent in it.
* **The docs** (`docs/`): `markdown` and `docsite` are plain vitest (hostile input, every cap's refusing case, the
  elements built against `test/fakedom.js`); `test/docs-content.test.js` reads the real documents and sources. The
  page itself (`docs/site.js`) is run in headless Chrome: every page, nav, outline, previous/next, search, a deep
  link, 390 and 1280 px, and under a `/mote/` prefix.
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

## The Android app (`android/`)

* The page's origin there is `https://appassets.androidplatform.net`, for good: the library is stored under it. Its files come
  from the APK, what is not in the APK is a 404, and no service worker registers.
* The bridge's token is new at each start, in memory only. It reaches the page through a document-start script for that one
  origin's top window; never `addJavascriptInterface`, never an address, a log, a saved state or an intent. `Pairing` prints
  nothing, the page's console reaches the device's log only in debug builds and without addresses (`Redact`).
* The page is loaded only while its bridge runs (another app could take the port): page away, then `stop`; `start`, then page. When
  the bridge breaks down the page goes before a word is shown, and nothing starts again until the user presses.
* Up to Android 10 other apps can change files on the shared storage, so the cache and kept files lie in `filesDir` there while it
  has room (`Place`); the choice is made once and written in `filesDir/place`. With the chosen one away nothing starts:
  the bridge would forget its files.
* The top window opens only the pages in the APK (`Links.decide`); other http and https sites open in the browser when the user
  presses, everything else nowhere (this device's own addresses above all), frames open nothing.
* What another app hands over is a stranger's: magnet links, shared text, and files by a `content:` address alone, up to 16 MB, known by
  their first bytes (`Incoming`). It waits in the app until the page takes it (`take.next`, once); no address is ever made of it. The page
  reads the text with `sharedHash`, like a website's share, so no link with a key (`#b=`, `#j=`, `#p=`) opens this way, and asks first (`askHanded`): any app in front can send
  something without a press. Before the answer nothing is added, asked or joined, and a link's `play` never counts.
* The page asks the app over `moteHostPort` (`Call`, `Saves`; `js/host.js`): only its top window is heard, and it never names an address
  or a place. Files come and go only through Android's own dialogs, so no storage permission; a file field opens one only after a press
  on the page's own (`moteFile`), never for a frame. `FilesTest` runs all of it with the dialogs answered by the test.
* Out of sight Mote works on only for what the user started: a film that plays or still loads, files to keep or warm, copies being written
  (`Background` decides, `Work` looks, `WorkService` is Android's notification with **Stop**, and **Pause** or **Play** for what plays). For what plays it begins when that begins, with Mote in
  sight: on a slow phone even `onPause` is too late for the sound. For downloads and copies it begins in `onPause`, while the app is still in sight: later Android may refuse.
  What is paused keeps it for ten minutes, so that **Play** works. **Stop** with Mote in sight ends only what plays. It never starts out of sight (but for what was pressed in the last ten seconds), at boot, or again by itself.
  A film ends there when it has not moved for five minutes, a download when nothing arrived for 30, or just before Android's six hours; the last
  two are said, and the bridge is told to stop too: everything, or while a film plays on all but what is watched (`{"except":"watched"}`), and everything when the film ends. The notification names no title: it is read on a locked phone.
* The end has one order: "stop fetching" answered (asked twice, else the page and its bridge go), the bridge closed and saved, then the
  service and the wake lock. Without them Android may end the process in the middle of it.
* The WebView stops a film as soon as it hears that its window is gone, so `PageView` does not tell it while the film may play on:
  `document.hidden` is then false, and the page with its plugins goes on as in sight. What must happen at leaving hangs on the app's word
  `leave` (`createNow`), such as keeping a book's place. What plays is the viewer's wish (`wishes`), so **Stop** ends a film that still loads.
* Back: full screen, then what `backStep` says (the page hears `moteback`), then the app goes to the background; it never ends.
* `android/debug.keystore` is public on purpose: it signs debug builds alone (`watch.mote.app.debug`, never the real app), protects nothing and says
  only "a test build", so that one installs over another and keeps the library. Beside every APK goes: "Anyone can build an app that installs over this one and then reads everything in it, including saved keys. Install only the file we give you, and check its SHA-256." with that sum. A release (`watch.mote.app`) is not built without its own key
  and never falls back to this one; CI tries that, and `scripts/android-manifest.mjs` holds each APK to its name and key. `UpdateTest` installs a second build over
  the first and looks for the library.
* Releases (`android-release.yml`, tag `app-vX.Y.Z`): built without a key and unsigned, tried with throwaway keys, signed in a job that runs
  nothing that was built. Never marked "latest": the desktop bridges look there. The release is tagged with the bare version and
  is no prerelease, so that Obtainium finds it and shows the installed version (`scripts/obtainium-pick.mjs`); `app-latest` stays a
  prerelease. The app's version is the bridge's; a fix of the app alone raises the last number. The keys are Mote's owner's, in the environment `app-release`;
  their public halves are `android/release-keys.txt` and `android/release-cert.txt`. A release that lost its key can never be updated.
  A tag runs the workflow of its own commit: what keeps a foreign one from the keys is the environment (`app-v*` tags, the owner's approval),
  not a check in the file. The APK for phones (arm64) is checked but never started by CI; the emulator starts the x86_64 build.
* A new permission or exported part needs a line in `scripts/android-manifest.mjs`, with its reason in the pull request.
  The app's updater code may exist only in `updater/` and `app/`, never in `core/`; `scripts/app-whole.mjs` looks into the built files that it is there.
* The app updates itself (`Updater`): it looks when Mote is opened, at most once a day (a switch turns that off), fetches only after a press and
  installs only after another, never while something plays, is fetched or saved. In this order: the note's signature against
  `android/release-keys.txt`; a version not older than one it has seen signed (kept with its signature, so an old note takes nothing back) nor than itself, offered only when higher than its own;
  the file's size and SHA-256; its package name, certificate and version as Android reads them. Android then checks the certificate itself. Without both public
  lines, and in debug builds, there is no updater. It cannot notice that somebody holds back news: the same signed note, handed out again, looks like no news. **updates** shows the last answer and the day of the version it named.
  Android kills the process for it, and the WebView may hold for a minute what the page wrote: the page is closed first, which makes it write, and
  comes back when Android does not install (`Front`).
  An installed app takes no line in the note that it does not know, except `x-<name> <text>` at the end, which it ignores: any new form of the note must respect that.
  `UpdaterTest` in `updater/` has every refusal; the one in `app/src/androidTest` updates the app in the emulator, with throwaway keys and a server of its own.
* `HostileTest` tries a hostile plugin (`test/fixtures/android/`) and script in the sandbox's frame in the emulator's WebView; add a try
  for each new thing the page or the shell offers. Press with `tap`: a script's own click opens no window, so it proves nothing.
* The emulators (jobs `emulator` and `playing`, 20 minutes) hold up a pull request only when it changes the app's own code (`android/`, its
  fixtures, its workflows). For the page and the bridge they run on main after the merge. A red one there is mended before anything
  else of the app, and no release, of the app or the bridge, is made from a commit without a green run of `android.yml` on it.
* The job `playing` plays films (`android/films.sh` makes them, `films.py` is tracker and only peer, nothing asks anybody outside): `PlayTest`
  in the app, then `outside.mjs` through `adb` alone, since Android allows an app under test more than a real one. It runs once more only when
  the emulator itself died, or lost its connection before the test said a word, and no check had failed; a film that stands still is a failure.
* A stand-in for the bridge may exist only in `src/test` and `src/androidTest`.

## Known gaps (do not paper over them)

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
* **The bridge's link in a paired browser** (`pairlink.js`): what it decides is tested; that `app.js` asks, saves and connects by it was looked at in
  headless Chrome and Edge with two stand-in bridges, by hand, never with two real ones.
* **Networks in the settings and what I share** (`netsettings.js`, `sharing.js`): decisions are tested; the rows, the sign-in, the account, the mark and the list were looked at in headless Chrome at 1280 and 390 px with a stand-in bridge (`test/network-bridge.js`) only,
  never with a real bridge or network. A bridge that keeps no settings (`--no-cache`) says that the gate is not to be changed there, which the page takes for another computer: no sign-in is offered beside it.
* **The page's part of the door** was run in headless Chrome and Edge with a stand-in bridge and door, the built files handed to the
  browser as mote.watch, and on 2026-12-28 by hand with a real bridge in Chrome 159 and Edge 159 on Windows (all seven steps passed). Both are run by hand; the wiring in `app.js` (what the notice asks, what a press leads to) is covered by nothing in CI. Never on Linux with a real bridge, in Firefox or Safari, or with two accounts on one computer. Whether asking three ports at once raises one question or three was not measured. A paired page
  that lost its bridge asks only on a press (issue 173 says what that loses). A tab whose pairing another tab undid or
  made anew says so (`strayTab`, `overPart`: **reload** once the other tab is connected, else that the pairing was ended; told over the BroadcastChannel `mote:over` by the token's sum, never by the storage event). It never
  reloads by itself; a link opened in another tab changes nothing for it.

* The Android app was run in an emulator only (Android 15, x86_64, WebView 124; CI), never on a phone: its page, the host object, what
  frames see, and with the real bridge the connection, the refused tokens and origins, a restart, a new token at the next start.
  A hostile plugin, a title's links and Android 10's old WebView were tried there too.
  Played there in each CI run (job `playing`): short mp4, webm and AC-3 (converted) clips through the bridge from one peer, turned, in full
  screen, with subtitles from a stand-in source, a minute behind another app and a minute locked (the clock went on; nobody listened), a
  copy saved through Android's real dialog, byte for byte, and a film nobody has, which let go after five minutes; a large film that came from its peer at little more than its own speed
  while the phone was locked; and a film that went on when a download beside it was given up. On the image without
  Google's apps (WebView `com.android.webview`, same version) the AC-3 converter hung each time: it stayed at "preparing audio, 0 s of 20 s",
  and the console said nothing. Not looked into. Never tried in it: a long film, a real swarm, a night in deep
  sleep, other Android versions, a device with 16 KB pages. A night of music keeps the page awake too: its timers, and the bridge's event stream; what that costs a battery was not measured. In full screen `env(safe-area-inset-*)` is 0 also with a camera hole, so what lies at the very edge can be
  under it. Not in it yet: the camera (no page asks for one), the lock screen's
  and a headset's buttons. It updated itself there with throwaway keys and a server on the test computer, once `adb` had given it leave to install; never from
  GitHub, never on a phone, and Android's own questions (may Mote install apps, install this?) were never seen. What other apps hand over came from `adb` and from the test itself, never from
  a real browser or file manager; a `.mote` file is offered to Mote only where the other app knows its type, else use import. Nothing is copied to a new phone.
* Audiobook player and lookups: playing over file ends, seeking across files, resuming after a reload, the
  lookups and covers were run in headless Chrome with generated files and a stand-in bridge in Node. Never
  run: the real bridge, in-page WebTorrent, a phone, headset or lock-screen buttons. A book's clock uses
  estimated lengths (file sizes) until each file was read or played, so it can shift by a little then. There is a short
  gap between two files. Lookups send a title and an author to openlibrary.org and itunes.apple.com (a book picked by hand: its Open
  Library key, then Apple the picked work's title and author; covers
  come from Open Library's host, archive.org), on by default, at most 200 books a visit; the audiobooks view
  says so and turns it off. The sleep timer, resuming earlier, the way back, chapters and the next book of a
  series ran in the same setup with a moved clock; a second device only as a change written to the library, never
  as two real devices. Two devices playing one book at once still overwrite each other's place. The dock's waiting
  line (connecting, buffering, stalls) and the full-screen player were run in headless Chrome against a debug bridge
  and a LibriVox torrent (1280 and 390 px; keys, a dialog above it, leaving full screen); the connecting words before a
  file list arrives are unit-tested only, and real OS full screen was refused in headless Chrome, so only the in-page
  view was seen. Opening another file pauses the one in the dock while it connects; Stop there brings it back paused. iOS ignores the volume a page sets, so
  there the timer stops without fading. A wrong match is possible when title and author agree; **edit** wins over author and year.
* Shuffle and repeat (`playorder.js`, `S.order` and `stepSong` in app.js) are for files the catalog files in an album and
  nothing else: `isSong` decides, and a book, a chapter, a loose sound file or one a plugin's media type claimed goes
  through `aroundPlaying` as before. A song's place comes from the seed and the song alone, so an added song leaves the
  others' order; only where three songs of one artist would meet does `spread` hold one back, so an edit can move songs
  there. The order names only the library's own songs (`localCat`), never another bridge's, except in a playlist (`listSongsFor`): there the user
  put the song, as in the queue. A playlist's entries have ids of their own (`hash:idx#n`, listview.js), since it may hold a file twice. An edit moves
  those ids; `followLists` gives the order the new ones before anything reads it. A linked Mote's song whose torrent the user removed here is passed over: only a press on its row brings it back.
  Seed, history and queue come back after
  a reload (`comeback.js`, `S.kept`): the song stands in the dock paused, and until play there is no lease, no torrent and no
  request for it. What the pass had played is stored as the exceptions from "all up to here", at most 500; beyond that a
  title can come twice. A playlist's pass is stored over all its entries (`everyEntry`), not over those that play now: linked libraries answer only after
  the reload. The list itself is not stored: one changed meanwhile is read as it is, so where it holds a file twice, the place may be at the other copy. Its full screen is the playing view (`playing.js`, `PV` in app.js; a book
  keeps the dock's own): the parts in `PV_PARTS` stay in the dock for the whole visit and are hidden without `.pv`, the rest
  of the dock is its foot. Its stage shows the cover from the stored picture (at most 320 px, so soft on a dense display)
  and the words, both still. Over it comes the song's embedded cover in full (`fullcover.js`, `FC` in app.js), read a second
  time from the head of the playing file with the tag reader's caps, once nothing streams any more (`backgroundHold`), in memory only,
  until the song changes; not when the file has none, when it is another picture than the stored one, with the setting for reading
  files off, or where the browser says that data costs. Its rows leave for the eye only (opacity), so a screen reader keeps them. Escape in real full
  screen is the browser's: the page only learns that it ended, and closes the topmost layer, so with nothing over the view one
  Escape closes both. Seen in headless Chrome at five sizes, real full screen included; not with a remote or on a phone. The next song is loaded into a second element 20 s before the end
  (`decks.js`, `readyNext`), when the one that plays is loaded to its end; `playAudio` takes it from there, else the element that
  plays loads the song as ever. Listen to the dock with `hear()`, never on `audio` itself: `audio` changes. Never for a book, a
  converted file, an iPhone or an Android page out of sight. Songs fade into each
  other (`fader.js`, what it asks of the dock in app.js; `fades.js`; the preference `fade`, 4 s when not set), on a phone in sight only: both elements sound, `decks.step` makes
  them as loud as they are to be from the place of the one that ends, and half way the dock goes over to the next. A page in sight that hangs goes on from there; a hidden one with 400 ms between two steps cuts the fade. Whatever happens in between calls
  `fader.end`, and a pause pauses first, or the end is heard at full volume. A song left by hand goes quiet with `decks.leave`. The listener's volume
  is `decks.volume`, the page's own part of it (sleep timer) `decks.level`: never set `audio.volume`. A volume below full stays, so the dock says it (`DS.vol`).
  A film does not stop the dock (it never did); it ends a fade. The song after it is named in the lease's `next` in the last
  90 s of the one that plays.
  The pictures learn of the new element from `decks.turned`; in the app they also stop when its screen is gone (`outOfSight`). Seen in
  headless Chrome, and tried together with the fades in the test app on one Android phone; Bluetooth, the lock screen and calls were not gone into. The preferences `shuffle` and `repeat` are kept. The order fixes one recording for every album (`picksOf`) and what the pass
  has played (`heard`), so a catalog that changes under it repeats and drops nothing.
  Except: when a picked recording leaves the library in mid-pass, its album goes on in the other one, and titles already heard can
  come once more. When the song it stands at leaves, it stands at the one that plays or was played last (`songsAround`). `step` decides every press; while a song
  is on its way (`S.opening.order`) steps go from it. A song without peers is not skipped by itself. Unit-tested; the buttons, keys,
  queue and comeback were seen in headless Chrome with a stand-in bridge. Headset and lock-screen buttons, a phone and a remote have not been tried.
* Pictures that follow the music (`spectrum.js`, `palette.js`, `soundtap.js`, `visuals.js`): **no picture flashes** (WCAG 2.3.1), whoever wrote it. It reads the
  sound only through `pace(f, color)` and `quick(f, area)`: fast values for what is painted in `a` straight on the bare `bg`, whose luminances are under 0.1 apart, with nothing see-through over it, and for thin marks while all
  that can change in a frame stays under 10,000 px²; slow ones for everything else, sizes and places included. `picture()` in visuals.js keeps this by its two layers (`low` jumps, `rest` is slow and opaque);
  a picture gets its values from there, never from `f.bands`. `test/flash.js` counts flashes per pixel on a stand-in canvas:
  every picture gets a test with it. The sound never goes through the analysis (`captureStream` into a context without an output, once for each element and never stopped: of several captures of one element Chromium lets only one hear; a converted file gives a branch beside its way out).
  The record's cover does not turn and the hills are slow: a turning fine pattern flickers, and hills stand in front of other colours.
  A plugin's scene (`contributes.visuals`, API level 8; more than four in a plugin, at most twelve, level 9) never says how fast: `visual-scene.js` gives fast values to the first layers in `a` or `bg` and to thin ones by `quick()`,
  and holds all others together to `SWEPT` px² of moved edges and `FADE` of strength a second (the sum that proves it is in its header; the slow values alone let stripes flicker).
  A new shape is worked out in `formOf`, which both the drawing and the count take, and needs its line in `sweeps`, `around` and `paints`, no upper bound guessed: the test that compares the count with the pixels runs over every shape by itself. Give it a hostile scene in `test/visual-scene.test.js` too. The plugin gets nothing back, and no error text but Mote's.
  The names of a plugin's pictures carry no mark in the row (the user's wish): the plugin is said in the button's tooltip, its label for screen readers and the messages. In the playing view (`VZ` in app.js) the cover is the default (preference `picture`); nothing is captured until another is chosen, and back on it the canvas is 1 × 1, the context and the bitmap are closed (the captured stream stays: once for each element). The preference `hear` 0 turns the listening off.
  The three small bars (`body.sounding`) are CSS and say that a song plays, not what is heard. Seen in headless Chrome at four sizes; no phone has run any of this yet: whether `captureStream` leaves the sound alone on a phone least of all.
* The queue (`S.queue`, `playorder.js`) is apart from `S.order`: a press makes a new order, the queue stays. A song leaves it at the
  step that plays it, not once it has loaded, so what the user changes meanwhile stands; one that never loads is gone from both.
  One whose Mote is not connected is passed over and stays, one that is in no library leaves (`queue.js` reach). Books and other sound files never read it. Its row menu is `rowmenu.js`, drawn like
  the disk choice.
* Film, show and album lookups (`mediainfo.js`, store `info`): the matching is unit-tested against answers built in the
  tests, never against the sites. Films are asked at Cinemeta (`v3-cinemeta.strem.io`), shows at TVmaze (`api.tvmaze.com`)
  and, when TVmaze has no picture for one or does not know it, at Cinemeta; albums at Apple (itunes.apple.com). Each request
  sends a title (an album also its artist; never a year, a file name or anything else), or for a work picked by hand that
  site's own id of it and nothing else; the year only picks among the answers here. Apple's search answered nothing for films when checked by hand on 2026-12-22, so films no longer ask it.
  TVmaze's and Apple's pictures are fetched once (`static.tvmaze.com`, `is1`-`is5-ssl.mzstatic.com`, address checked) and
  kept small; Cinemeta's posters cannot be read by the page (no CORS), so only their checked address is kept and the
  browser loads it from `images.metahub.space` each time it is drawn (from its own cache when it can): that host then sees
  this device's address, the site's origin (`strict-origin`) and which film's or show's poster is drawn. Without a
  network those posters do not load: the item's own picture (a frame or cover, `ownTh`) is drawn under them, else its
  colour. Turned off, nothing looked up is drawn (`shownInfo`), so not one poster is asked for. A TVmaze picture that is
  not there (404) is never asked for again: the show takes Cinemeta's poster instead. Cinemeta's search gives no summary or genre, so a film gets its poster and year only.
  Which picture an item shows (`pictureOf` in `catalog.js`): a film or a show its own cover when the library knows it is one
  (read from the file's tags or attachment since 2026-12-22, or a picture beside it when it is named after the file or the
  folder holds one film or one show's episodes: `tc`, this browser only; a box set's picture beside several films is of
  unknown origin and only fills a file without a picture), else the
  looked-up poster before a frame captured while playing; an album and a book their own first. Pictures read before then,
  imported from a file or synced from another browser are of unknown origin and count as frames, so the poster still wins
  for them until the user presses **use its own** (files already read, `tg: 2`, are not read again for it); a cover read
  later replaces a frame, never another cover. An episode's row keeps its own still.
  **The source choice** (`infosource.js`, `setSource`): an item's page offers **use looked up** / **use its own** when both
  sides have a picture or say a different year, genre, author or summary; it is stored as `use` on every file's override of
  the item here (no type: it is no identify, settles no doubt, and an edit, reset or fine as is keeps it). With `looked` the
  looked-up picture, year, genre, summary (a book's also its author) go first and its own fill the gaps; a year the user typed
  still wins, and a title is never replaced. An older page ignores `use`, and an edit made there drops it; it also reads a
  synced `{ type: 'chapter', use }` as no longer "fine as is", so the book may show in its needs a look list there.
  An item that brings everything a lookup could give (an album with a cover, year and genre; a book with a summary, year and
  author) is never asked unasked: its page says "Has its own details." with **look up**, and **use looked up**, which asks
  about it at once. Choosing a side never searches again when a record is there; an album's or a book's looked-up picture
  not fetched before is fetched alone, and one that is not there (or failed lately) is not asked for every visit.
  A show's **edit** renames it and keeps each episode's own season and number (`setShow`).
  **Pick a match** (`matchpick.js`, the sheet `openPicker` in `app.js`): offered on an item's lookup line in every state but
  while it is being looked up, and as **pick** on each no details row; never while lookups are off, a linked library is the
  scope or the item has no file here. The sheet searches the item's own name at once (one request, the name only; a show at
  TVmaze, at Cinemeta when TVmaze knows none or on **ask Cinemeta**; a book at Open Library only, by a search of everything,
  `q=<title> <author>`: a fielded title search misses a work whose main title is in another language, which is then listed
  as "Title: Subtitle"), lists at most 12 (a book 10) with a picture, a year and one line, the one shown now marked current; a typed year sorts them here without a
  request. One press stores the site's id as `pick` on every file of the item here (`setPick`; no type: no identify,
  settles no doubt; an edit, reset or fine as is keeps it) and from then on that work is asked for by its id
  (`askKey` `<gen>|=<pick>`; a book's record carries `pk`), so **look up again** never searches by name for it;
  **back to automatic** removes it (also offline). A pick means "use looked up" unless the user chose **use its own**
  (offered once something of the picked work was found). The
  title is never replaced: a pick changes the picture, year, genre, summary (a picked film's from Cinemeta's own page) and
  a book's author. The candidates' pictures are hot-linked from the approved picture hosts (`candPicture`: only an address
  a check gives back unchanged) while the sheet is open, and never stored; only the picked one is fetched and kept as any
  lookup's picture is. The picker's searches share each host's clock, failures and 429 wait with the queue (Open Library's
  too: they take turns, never two requests within one gap, and neither asks inside a wait the other was told), and do not
  count toward the 200 a visit. An item waiting for a busy or down host is never taken again until that host may be asked
  (the one that told it to wait), so the queue sleeps instead of spinning. A pick lives on the files that held
  it: a show's pick covers episodes from a torrent added later, but goes when the torrents that held it are removed. An
  older page ignores `pick`, and an edit made there drops it (as for `use`). Not offered: Apple Books for a book, typing a
  site's id, picking for a collection or an artist. Run in headless Chrome with every answer and picture stubbed (1280 and
  390 px): a film, a film the lookup missed, a show (ask Cinemeta, TVmaze knowing none, a second torrent added later), an
  album, a book (its author follows the pick; use its own after it), another name searched, a typed year, look up again
  on a picked item, a reload, back to automatic, offline, a failing and a busy (429) site, lookups off, the no details
  row, Escape and Tab in the sheet. Never with a linked library as the scope (no entry is unit-tested only), never against
  the real sites, never on a phone; export and import of a pick are unit-tested only.
  **No details** (a tab and a line in movies, shows, music and audiobooks, and a line on each item's page): items with a file
  here that nobody knew, whose picture did not arrive, that failed or were not asked yet (the cap, a host down), or that were
  found with no picture on either side; never while lookups are off or a linked library is the scope. **look up again** asks
  one item at once, ahead of the queue and past the 200 a visit, the host's failures of the visit forgotten (a 429 wait still
  holds; offline it waits for the network; a host that goes down again ends the wait: they could not be asked, and their
  buttons come back); **look up all** asks at most 200 a press (`MEDIA_LIMITS.again`,
  `INFO_LIMITS.again`) and says how many are left. The question sent is unchanged: the title (and an album's artist, a book's
  author). A press that finds nothing keeps a record found before. No details, look up again and look up all, the choice on a
  film, a show, an album and a book (kept over a reload), an album and a book that bring all their own details, an own
  cover beating the poster, lookups off (nothing shown, nothing
  asked) and 390 px were run in headless Chrome with every answer and picture stubbed and no bridge; never with a linked
  library as the scope, a real site or a phone.
  The audio dock and the full-screen player show a track's own cover, else its album's picture as the album page shows it
  (`dockPicture`), for every track. A film, show, album or book tile with no picture at all (another bridge's items, which are
  never looked up, or nothing found) shows a cover set from its title by CSS (`madeCover` in `format.js`, its tile colour):
  nothing is fetched or stored for it. So does the picture on its own page (16:9 for a film or a show, square for an album
  or a book), and a linked library's page (`#/devices/<id>`) draws its torrents as the films, shows, albums and books they
  are (`torrentItem` in `catalog.js`, from the catalog of everything whatever the scope switch shows): posters and squares
  with their pictures or that cover, the torrent's name below (`deviceShelf` in `shelves.js`); torrents it does not file go
  below them as wide tiles.
  Film and show tiles (movies, shows, collections, search, home shelves and continue) are 2:3 poster tiles (`tileShape` /
  `gridShape` in `format.js`); a frame or cover is cropped into that box. A home shelf mixing them with albums or books
  puts the squares in the poster columns. Run at 1280 and 390 px (three columns) in headless Chrome only.
  On by default, at most 200 items a visit; each host on its own clock (Apple 3.5 s, TVmaze and Cinemeta 1 s,
  TVmaze's pictures 0.5 s apart; TVmaze allows 20 requests in 10 s, Cinemeta publishes no limit), with its own failures
  (three in a row leave that host for the visit, its items pending) and its own wait after a 429/403/503, so one site's
  bad day holds up only the items that need it; a show TVmaze answered while Cinemeta waits is not asked of TVmaze again,
  and one Cinemeta fails for gets TVmaze's words at once, the poster another day; the movies, shows and
  music views say so and turn it off. Records from Apple for films and shows answered an older question (`movie`/`show`
  keys, now `movie.2`/`show.2`) and are asked again once; album records stay. Only items with a file in this library are
  asked about (`lookupLists`): a title from another bridge's merged list never is, though a record found for the library's
  own copy is shown on the merged item. Book lookups ask Apple on their own clock, so both together can be told to wait
  (429), which only slows them. A match needs the whole title and the year (a year either way, only when there is one
  work of that name), an album also its artist; two works of one name and year, or an item without a year among several
  of that name or a near namesake, match nothing, and a compilation needs its year. A title read from a file name that
  lost its colon or dash (a file name cannot hold a colon) is still the whole title: "Night Harbor Return" is "Night
  Harbor: Return" (`wholeKey`, for books too); so are an "'s" written without its apostrophe ("Sailors" for "Sailor's",
  "Its" for "It's"; other contractions are not closed up: "Shell" is not "She'll"), a part, chapter,
  book or volume numbered in words or roman numerals ("Part One", "Part II"), "Volume" for "Vol." and an article put last
  ("Long Night, The") (`spelled`, in the comparison only: the question sent and its key are unchanged). "X" is still not
  "X and Other Stories". Where an answer holds two titles that differ only by the separator, the one spelled as the item
  is goes first (`splitAlike`), unless its year rules it out. An item with a subtitle is not in doubt beside a work named
  only by its main part ("Night Harbor: Return" beside "Night Harbor"), with or without its separator. Misses stored before this matching (`miss: 1`) are asked again once (`MISS_GEN` in
  `bookinfo.js`, films, shows, albums and books); found records stay. A book's title (books only, at Open Library and Apple)
  also matches one that lacks or adds small words (the, an, of, and, &, in, on, at, to, for anywhere; "a" only as the first
  word, so "Plan A" is not "Plan") when its author agrees by `samePerson` ("The Lantern of Salt" is "The Lantern of the
  Salt" by the same writer; `looseFit`, `looseKey`). It is a fallback only, ranked below every other fit (`LOOSE_FIT`):
  at Open Library it is tried only when no work by that author fits the title otherwise (a subtitle only one side has
  included), at Apple only when no answer at all does (so another work's summary never stands in for the missing one of
  the work the title names). Every other word must be there in order ("Harbor of Glass" is not "Harbor of the Glass
  Kings"), a title of small words only never matches loosely, an author who is nobody in particular ("Various",
  "Anonymous", "Unknown") never does, and without the author it matches as before. Books' misses carry their own
  generation (`BOOK_MISS_GEN`, 3): a book's miss stored before this (`miss: 2`) is asked again once, a picked work's is not
  (it is asked by its key, never by title), and films', shows' and albums' stay. A miss of a later generation than the
  page's (a newer page in another tab) is kept and never lowered; a tab still open on a page from before that rule lowers
  it, so while one is open the two ask again in turn. A film's or a show's leading number
  is part of its title (`mediaFit`; a book's "03 - " is a shelf place, so books keep `titleFit`). A wrong poster is still possible when
  an unrelated film or show has the same name and year; **edit** changes the title and so the question, and the old record
  is no longer used. TVmaze's summaries are HTML: reduced to plain text and drawn as text. Run in headless Chrome with
  every answer and picture stubbed (1280 and 390 px); never against the real sites from the page, never on a phone.
* Audiobooks are told from music by names, tags, lengths and sizes only (`books.js`): a book of plainly named,
  untagged, small files (under ~12 MB each, fewer than 30, no "N of M") looks like an album until the user says
  otherwise (**edit**). A genre counts as music only if it names a kind of music (`musicGenre`). In one folder,
  files go together by the name that numbers their pieces or by album; a whole file (big, or "hours long" in its
  name) is a book on its own, and small loose works are one "Short stories" book. Titled chapters with no
  numbered pieces are one book. Peeks read the first file of each folder first, so most folders have one file read:
  the rules below are tested in that state. A name's shape alone never moves a folder from music to books: a folder of
  20 and more bare-numbered big pieces ("07.mp3", `BARE_MIN`), numbered pieces of one name only once the list number
  is off ("01 - Suite Part 1"), and part folders joined that are no book one by one are a book only with a sign of one:
  three lengths and more read that average 15 minutes (`BARE_LONG`), or a reason of its own that made a book before
  (a whole file, a tag or word, hours stated, chapters, long lengths read). What is beside it adds nothing, whatever the
  folder is called ("Saga 02 - Title" as much as "Summer Tour 02"): a live show, a suite or a soundtrack's cues have
  pieces like these, and a musician's folder holds a memoir or a mix as often. So a numbered book of bare files with
  only its first file read stays music, even among the author's other books, until the user says otherwise (**edit**);
  the older rule that a folder with two books and no music beside it goes with them still holds.
  A folder whose read album tags all name one book (the unread files go with them unless one is a whole book or is
  named for something else: "Glass Road 01" tagged beside "Salt Road 01" or "Glass Road Return 01" unread are two
  books, "tide01_0a_intro" tagged beside "tide01_05" one: only an intro, prologue, epilogue and the like may differ); a disc folder named after its book plus "Part/CD N"; and at least four numbered part
  folders whose read album tags all name the folder they are in (`partFolders`; none over 120 MB or a whole book, none
  named "Book/Vol N"; with an appendix, notes and folders not read yet, but a tagged folder named otherwise, like a
  reader's, stays a recording of its own). That last rule cannot tell a series box from one book in parts: "Saga/01 Title" … "Saga/05 Other", each under
  120 MB and tagged with the series' name, is joined into one book (**edit** splits it). "1. Kings Part 1" beside
  "2. Kings Part 1" are two books (`pieceKeys`), "01 - Title Part 1" beside "02 - Title Part 2" one (in a folder that
  is a book: the names alone make none); a list number
  goes only before a part, disc or chapter number ("01 - Variation 1", "02 - Movement 2" are songs, each its own
  name), and "Lantern 1 - 01" beside "Lantern 2 - 01" are two books. Names: a numbered series
  first ("Saga 09 - Title", "Saga 9 - Title - Author"; at most two digits, one with a third part, never a name that
  looks like a person's, nor a one-word title before names: "Voyage 2 - Author - Reader", "Station 07 - Author"), "(Saga II) Title" (not "(Disc II)", "(Act II)" or a one-word "(Henry V)"), "Title Book II of
  the Saga Trilogy" (not "Part I of Book II"; "Saga Book Two of Three", "Saga Book 2 of 3" and "… of the Trilogy" are book 2 of the series
  named before, the whole name its title; "Title Part One of Two" is a part, no series), "- (Saga) (Book One)",
  "- (Salt Saga) (Reader)" (a series without a number) and "Saga II: Title" beside a sibling that agrees
  are series and number, not authors or titles; series folders ("Series - Saga", "01 - Series - Sub") are skipped for
  the author folder above them (`ownerAbove`); "0 Title", "1 Title" side by side lose the number only when they count
  from 0 or 1 with no gap and the titles left differ ("1 Kings", "2 Kings" keep it); "Unb" (in brackets or a part of its own), "(digital)", "64K by chapter", "(Reader)
  chaptered", ": A Novel", an "Author: Title" album tag, a reader beside a bit rate, bracketed parts after the title
  (two or more: one alone stays, it may be a subtitle) and a ripper's "no title" album and "Author - Title Disc N"
  artist are not the title or author. A reader is read from brackets only where a name marks one: beside a running
  time (the ripper's slot), beside a bit rate, and last among bracketed parts after the title when another of them is a
  series ("- (Saga - Day 2) (Reader)"); never from a plain bracket after a title, nor one after another bracket ("Title
  (Saga #1) (X)": X may be a publisher or an edition), which stay as they were. There it must
  look like a person's name (`personish`: capitalised words, no digit, comma or country code, no small word inside, no
  publisher, ripper, release, edition, series or packaging word anywhere, no article, count or part word first; beside a
  running time small letters, one word and initials too; no rank and one word, "Inspector Morrow", though "Lord Odo
  Brant" is a name; a word that may be a surname, "Reading", "House", "Library", is refused only in a publisher's or
  edition's name ("(Penguin Random House)", "(Modern Library)", "(Bedtime Reading)", "(Odo Brant Reading)"), so "(Ann
  Reading)" is a reader; "Books", "Inc", "LLC" anywhere are no name; "(Odo House)" or "(Bloomsbury House)" is still taken
  for a reader there, as a name like "(Ann House)" is), or several people
  (`castish`): "(Full Cast)", "(Reader and others)", "(Reader and Cast)", "(A & B)", "(A, B & C)", and beside a running
  time a list by commas too ("(Brant,Lee)"; ";" and "/" count as commas). "(Reader Narrates)", "(Gelesen von …)" and
  the like are no name.
  "(A and B)" is as often a subtitle ("(Iron Gates and Salt Roads)"), so it is none, even beside a running time, where
  it was read before. A subtitle that looks like a name is still taken for a reader in those places;
  a name spelt surname first beside the same person tagged in the torrent is spelt as tagged; a book genre named with a word of music is
  no music. The catalog joins two books (same author) the user matched with the same work unless both name readers
  and those differ (an abridged reading beside a dramatisation; a book read by both bridges nothing; lengths are not
  compared), and "Saga IV - Title" or "Saga 04 - Title" with book 4 of Saga called "Title", as any recording of it
  says, unless they were matched with two different works or read by others (`sameBooks`); a joined
  book's old id still finds it, and one whose title or id changed this way is looked up again under its new id.
  Ids that changed because these rules read a name differently are not carried over: a `#/book/<id>` link, a
  per-book setting and a looked-up record made under the old id are lost once (the record is asked again). Only
  the patterns met in one real library are covered (tested on invented names); "Title - Author" with no other sign
  keeps the first part as the author, "Two Words 09 - Mara Vell" (a title of two words and a number, then a person)
  is read as series and title like "Saga 09 - Title", and "Saga I: Title" alone, a single-digit "1 Title" alone and a series
  counted in days are left as they are. **edit** offers a corrected author, ticked, for the torrent's other books that had the
  same author (`sameAuthorBooks`), never for other torrents'. Bare numbered folders are discs unless one holds a whole
  book (`DISC_MAX`, or hours long by its name). **needs a look** (`UNSURE`, a tab and a line in the audiobooks view)
  lists books the indexer was unsure of, for seven reasons only: reading by names alone is no reason, since most audio
  is. **fine as is** stores a bare `{ type: 'chapter' }` override, nothing new; the reasons themselves are never stored.
  The list, its edit and fine as is, focus, a reload and 390 px were run in headless Chrome without a bridge only. Only the tags the bridge has read count: most audio is read
  by name alone. Chapter marks are read from
  the `chpl` box only (Nero style, `x.ch`): a file with only a QuickTime chapter track, or an MP3 with ID3 `CHAP`,
  shows none. `io.github.jaminb.audiobooks`, the plugin this replaced, is
  retired by id in `plugin-manifest.js`.
* Films, shows and music (`naming.js`, `catalog.js`, `review.js`, `watching.js`): told apart by names and sizes
  only; season packs, parts ("part 1 of 3"), anime specials and openings, trailers and site junk, box-set numbers
  and disc folders follow rules tested on invented names. One film in several formats (`encodings` in `infer.js`: the same
  folder and the same name but for the extension, `_512kb` or `.ia`) is one film with a version per format. `identifyAll`
  alone decides that and marks the files with `m.enc`; it drops a group of samples or trailers, one whose edits differ,
  and an album's bonus clip, and reads those as if the names had nothing in common. An edit in the app
  goes to every format. Of the formats a kept one counts for keep, one left halfway (since any was finished) for play; else play takes the
  biggest a browser may play (`encodingOrder`: mpeg, avi, ogv and the like last; mkv and mov keep their place by size). Names are title-cased word by word: a word in small letters is
  capitalised, except small words (of, at, over, ...) inside the name (not first or last, a number aside, nor after a colon or
  a dash); a word that already has a capital is kept as it is (`title` in `infer.js`). Lookup questions and item ids go through `slug`, so a change of case asks nothing again. An
  album's running time is shown only when every track's length is known, or worked out from the file sizes at the bit
  rate of the tracks read so far, then marked "~" (`lengthOf`); never as the sum of the few lengths known. Its
  "long" doubt goes by the lengths read only. A film in parts, a film known only by size, a title
  that keeps release words, a show named by the torrent or a pack folder, an album with no artist, loose singles
  and very long files (maybe a book) go to **needs a look** (a tab in each view); **fine as is** stores a bare
  `{ type }` override, nothing new, and the reasons are never stored. A show without a name gets no fine as is (it
  needs one). An album's **edit** stores `artist`, `album` and `year` on a `track` override (optional keys, no
  migration). "Part N" files are joined into one film only when they are not each film-sized (1 GB) and not in a
  season folder; three-digit names in a season folder become episodes only when every video there agrees, from 01. One album in two formats is one album with
  versions (the one last played, else lossless, else the biggest, is shown). Up next (the next part, the next
  episode in the same torrent or resolution, specials only after specials) plays after a 10 s count that any key or
  press stops; the next film of a collection is only offered. The views, the look lists, fine as is, the up-next
  card and its count were run in headless Chrome at 1280 and 390 px with invented data and no bridge or peers:
  the card was raised by hand (`__mote.offerNext`, automated browsers only), never by a video that really ended,
  and never with the bridge, a phone or a TV remote.
* A plugin's shelves (`plugin-sources.js`): the screen is there at once and is drawn again as each list arrives
  (`pageActions.changed`). A list with `reuse` keeps its answer in the host's notes about the plugin (`source-keep.js`,
  `PL.store.host`), under `navigator.locks`, the pause written before the request goes out; with `onPress` only a press
  asks. The field over the shelves (when a definition has a `search`) puts its words into the address
  (`#/x/<pid>/<tab>?q=`, `pageActions.words`); the search runs from the address, so a redraw must never ask again
  (`finds`), and a stopped one tells nobody. `shelf-search.js`: what is found without asking, and `show`, the part of a
  longer list that a day shows. A torrent opened from a shelf leads back to it (`S.shelf`). `poster:` pictures and `{ page }` links are allowed in views Mote makes itself from definitions (`own` in
  `plugin-view.js` `check`), never in a code plugin's. How many share an item (`pageActions.sharing`) is asked only for
  torrents without trackers of their own: the bridge asks public trackers, which would say "nobody" of the others.
  Free to Share (`plugins/archive-search`, the id stays) reads etree.org with the site's agreement, within the limits in
  SOURCES.md: do not add requests there. Playing from a shelf was not run with a bridge.
* Source definitions: the interpreter, the data-only install, search, shelves, open/add and the stored
  record were run in headless Chrome without the bridge; playback of a torrent found through a source
  was not run (no bridge). Archive results carry the Archive's two trackers (the definition's `trackers`
  field, kept by the `trackers` permission); that a definition's trackers reach the engine was checked
  only in unit tests and in the page's library record, not with a bridge. Sites without CORS (most RSS
  feeds, `.torrent` downloads) are reachable only with the bridge's `/fetch`. Supplied metadata applies
  to single-feature movies, a show's episodes, a single episode, albums, audiobooks and single tracks;
  anything else keeps what file names say.

* Reading inside files (`peek.js`): run in headless Chrome only, in-page WebTorrent between two browsers on a
  loopback WebSocket tracker, with media generated by ffmpeg (mp3, m4b, flac, mkv, mp4). Never run with the
  bridge: there it is checked only in unit tests against API.md. Through the bridge peeks use `?peek=1`, which
  neither counts as playback nor keeps fetching after the read (unit-tested only). In the page whole pieces move (a 16 MiB-piece torrent
  costs 16 MiB per read; the 24 MiB per-torrent cap then stops it). MP4 chapter tracks (QuickTime style), Ogg running times,
  ID3 in front of FLAC and ID3v2.4 per-frame unsynchronisation are not read. Failures (no peers, slow reads)
  are remembered for the visit only, so a dead torrent is tried again once per visit. No video frame is
  grabbed in the background: a `<video>` asks for an open-ended range and WebTorrent then fetches the rest of
  the file (tried; it moved a whole 20 MB file), so a video without an attached cover or poster.jpg still gets
  its picture only when it is played.
* Long playback: the vendored ffmpeg.wasm leaks on every run and dies on the 122nd (`CORE_CHUNKS` restarts it
  at 50). That, gaps in a soundtrack, stalled reads, a stopped service worker and a lost stream were run in
  headless Chrome with generated files. Never run: a real audio device being unplugged or interrupted, other
  browsers, a phone, and recovery with the bridge. A restarted bridge keeps its port and token (`MOTE_RESUME`), so the page stays
  paired; a stream that was playing pauses for the restart, and its recovery after one was never run.
* Audio the browser cannot decode, in the dock (`dockaudio.js`, `asf.js`, PcmPlayer in `fixaudio.js`): WMA/ASF, APE,
  WavPack, TTA, Musepack and TAK (and AIFF/CAF where `canPlayType` says no) are converted at once; anything else is
  tried first and converted when the element fails before it ever played. The `<audio>` element then plays a silent WAV
  of the file's length (3 KB a second, one 64 KiB block repeated) and is the clock the converted sound follows,
  so books, places, the bar, speed, next track and media keys are unchanged. WMA is read in slices of packets around the
  playhead (fixed packet size up to 64 KiB; send times teach where a stretch lies; a file cut short counts only the
  packets it holds), Matroska by its index (one that does not say its length is copied), anything else is copied
  whole to OPFS first and its length asked of ffmpeg. A length over 100 hours is refused (`STAND_IN.maxSeconds`).
  Each copy (the dock's `fx-a-…`, Fix audio's `fx-…`) has a name of its tab's and a Web Lock while in use; it is
  removed when the dock or theater moves on, and at start-up only if no tab holds its lock (without Web Locks, e.g.
  plain http, start-up removes none). Only a decode error converts a file that was tried first (never a network
  error). One converter at a time: the theater's Fix audio stops the dock's (play there, or the element played by the
  OS, takes it back and the film plays on without converted sound); a dock file prepared meanwhile waits for play.
  Between the dock's files an idle converter is kept loaded, not started afresh. Run in headless Chrome against a stand-in bridge in Node with files made by ffmpeg
  (WMA v1/v2, TTA, MKA and MKV with AC3, MP4 with AC3), the sound checked with an analyser on its tones: play, the
  waiting line, seek (also far into a 15-minute file), pause/resume, the place kept, next track and a track ending,
  a two-file WMA book across its file boundary both ways, speed 1.5 (the place advances at 1.5 and the tone keeps its
  pitch), a WMA cut short (plays to its end, no read past it), a converter restart past 50 runs, the theater taking
  the converter and `play()` on the element giving it back, a copy surviving another tab's start-up while an unlocked
  one is removed. Not run (their decisions are unit-tested, the code around them is not): media-session play/pause
  (headless Chrome has no media keys), a pause during a hold, a dock file prepared while a film converts, the file's
  length asked while a film converts, the converter kept between files; the fades at chunk joins were not listened to. Never run: the real bridge, in-page WebTorrent, WMA Pro/Lossless/Voice and APE
  (ffmpeg cannot write them; only their decoders are in the converter), a phone, other browsers. Converted sound is
  made at the playing speed (atempo, pitch kept); a speed change holds the sound for the second or two it takes to
  make it again. WMA's encoder delay (about 46 ms) is kept, as ffmpeg
  decodes it. ASF without a fixed packet size, or a live broadcast, is copied whole. A part of a book starts only once
  20 s are converted (a second or two), so the gap between files is longer than for MP3.
  `.ac3`/`.dts` files are not counted as audio (beside a film they are its other soundtracks), so they never reach the dock.
* A Matroska film's slices for the converter (`mkvSlicer`): a cue gives a keyframe's time, and its cluster may begin up to a
  few seconds earlier, so a slice cut at the cue lost the last sound of its 10 s (up to 1.6 s, 0 to 6% of the chunks of a
  film). The cluster after the slice is now asked when it begins and the slice goes on while that is too early. That look is a
  read of its own of 64 bytes and at most 1 s: its bytes can lie in a torrent piece that is not there yet, and the slice
  must not wait for them. Without an answer the slice ends at the cue, so its last sound can be missing, as before. A slice's
  sound goes to 48 kHz before ffmpeg places it: 44.1 and 32 kHz tracks lost more sound with every chunk. Checked in the
  vendored converter in headless Chrome: made AC3 and DTS files (length, gaps, the tone's place) and nine real films
  against native ffmpeg; 48 kHz output is unchanged byte for byte. Not checked by ear.
  A slice in a gap of a DTS track makes ffmpeg fail; `soundless` (`pcm.js`) knows it by its words and it counts as silence,
  in a film of unknown length too. There an empty or short chunk is otherwise the end, unless the index has a cue after
  it (`until`), as for a gap in AC3, which gives nothing without an error. Only for DTS: a TrueHD track whose every
  packet is broken gives the same words, and that is a failure.
  The failed run damages the converter (later runs crash with "memory access out of bounds" or hang), so the next run gets a
  fresh one, made from the copy of the wasm the page already holds (about 45 ms in headless Chrome).
* Whether a film's sound plays (`soundVerdict`, `headerVerdict`, `audioCodecs`): the header is read first, and the hidden player
  probes only once that gave no answer or the video knows its metadata: a header read that hangs must not hold up a film
  that is there. The header settles it only when every audio track is AC3, E-AC3, DTS or TrueHD and the browser says it plays none of
  them. Chrome skips an AC3 first track for a later AAC one, so one other track leaves it to the probe, as do no audio
  track, tracks after the clusters and every file that is not Matroska (AC3 in MP4 takes the probe's 1.6 s). Never both
  while nothing of the film comes: each holds one of the browser's six connections to the bridge, and with both a window
  whose film does not arrive kept the film of a second window waiting. Checked
  in headless Chrome: on 19 real and 14 made files, no "silent" the probe did not also give, in about 10 ms instead of
  1.6 s; on five of them at 200 KB/s with nothing cached, no later than the probe alone; and in the page with a stand-in bridge. Not run: other
  browsers, a real swarm. A Matroska film with no audio track still goes through the probe, which calls it silent.
* A film that plays with no buffered ranges (`mediaFacts` `blind`, `bufferStep` in `stages.js`): Chrome 159 on Windows
  played one Matroska file (HEVC, two AAC tracks, 40 text tracks, a negative start time) with `video.buffered` empty the
  whole time, so the loader's "seconds ahead" never came and it sat on "buffering video" for ever, at any download
  percentage. With no ranges at all the loader now takes `readyState` 4 as enough, at the start and after a seek. Why
  Chrome reports none for that file is not known. Checked in headless Chrome with that file from a plain local server
  through `mediaFacts` and `pipeline` only; never in the page with the bridge.
* No buffered range at the playhead (`mediaFacts`): two large H.264 MP4s whose picture starts at 0.125 s (sound at 0) had
  no range at 0, so the loader sat on "buffering video", even with one whole on disk, while Chrome and Edge said
  `readyState` 4. The same happened at a seek, a resume or a `t=` link just before the next picture. The seconds now count
  from the next range once the element can play and is not seeking; in a real hole Chrome says `readyState` 1. (Chrome
  reports a range from 0 once about 1% of a file is read, so small samples do not show it.) Checked in headless Chrome and
  Edge, with both films from a plain server and with made films in the page with a stand-in bridge. Still open: a film with
  a box after its media data needs its last KB before it plays, and the loader does not say so.
* Fix audio, the bridge pairing flow and playback have only been verified by hand in Chrome.
  There is no automated browser (e2e) test yet; adding Playwright is the next quality step.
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
* Keep and warm without playing (`disk.js`, `diskLine` / `pressDisk` / `sendModes` / `fileDetails` in `app.js`): the
  line on a film's, season's, album's and book's page, the torrent page's bar for a torrent whose files the bridge does
  not know, and the header's "fetching N". An ask is shown at once from `DISK.pending` (memory only) laid over what the
  bridge says, and sent one request at a time, read again before each, so the last press wins; a torrent the bridge
  does not know is asked for its file details first (`POST /t`, never `bg`), and `gc` leaves that object alone. These
  go through `createAskQueue`, two at a time, and one more for a press that has none under way: each holds one of the
  browser's six connections to the bridge for up to a minute. Presses take turns, the newest first, and an item not
  asked for yet says "waiting its turn". A stop drops what waits and ends what runs, unless the page uses that torrent
  otherwise (`endAsk`). A page closed before they arrive has started nothing. A `/state` answer asked for before a mode
  was set is merged (`mergeState`), never thrown away: thrown away, a torrent the bridge had just got to know looked
  unknown and its ask was dropped with an error. An ask ends as sent, taken back or reported, or when its torrent
  leaves the library; what fails of one press is one message for each reason, once the press is over (`sayEnds`), and a
  stop is announced when it is done. `/state` and a mode wait 20 s and file details 70 s, so a request that hangs does
  not hold up the rest for good; whether the bridge did a mode that timed out is read from `/state` before it is asked
  again, once, or called failed (`afterTimeout`). The same mode can so be sent twice, which does no harm: it is set,
  not added to. A torrent something reads through keeps its object (`inHand`): the bridge is then asked for the details
  beside it. `setState` goes by `/state`, the events stream and `_dl`; a bridge without `_dl` (before 0.6) gives no ETA
  of its own and no header word. `fits` takes the free space `/state` has from 0.9.1 on, always through `roomOf`: missing or
  null is "not known" and never a refusal, so with an older bridge only the cache limit is checked and a full disk shows
  as "stopped by an error". What the cache clears counts as room, for a keep as for a warm, but only what the bridge can
  evict (`evictableOf` follows `evict_pinned`: change both) and for a keep only what its longest file is sure to push out. "waiting for peers" turns amber
  after 120 s this page saw without peers or growth (`createGrowth`), so a reload starts it again. Nothing orders a
  season's episodes. The corner of tiles and rows and its choice (`withCorner`, `drawCorner`, `openChoice`, the `DK`
  block): a tile at rest has a corner only when it has something to say, one set of listeners on `#view` serves all,
  and a tick redraws only the tiles of what is being fetched, so the corners cost little: 3008 film tiles with 5400
  torrents in `/state` drew in 448-914 ms (median 553) against 447-818 (602) without them, 15 draws each, the two in
  turn, and a tick under 1 ms. A corner and an open choice are found again after a redraw by `DK.ids`. What closes the
  choice does nothing else: the click outside it opens no tile, and a choice whose item becomes kept stays open and
  says so (`openLines`). A sheet has a history entry of its own (`moteSheet`, same address and depth), so a phone's
  Back closes it; the entry goes with it, and one left behind by a page change is stepped over, which leaves one dead
  step for Forward. "part cached" is said from a tenth on, and never on a show or album. A remote does not reach the
  corner; it can move in a choice somebody opened. A torrent's corner goes by its whole file list (`torrentRefs`): the
  library's once it is read, until then (`partial`, an array with gaps) the bridge's, and with neither it is one torrent
  without a list (`wholeRef`), so a half-read list never says "kept" while files are missing, and a press means all of it.
  A corner that cannot be drawn is left out and logged once (`drawnOr`); the view opens all the same. Run in headless Chrome against a stand-in bridge in Node with
  invented items at 1280 and 390 px: keyboard, mouse, a tap, a double press, a stop while the request was under way, a
  refusal, pause and resume, an error and try again, file details arriving late, never and stopped, leaving the page
  meanwhile, another Mote's item, a season of which one episode is only another Mote's, a season partly kept, a season
  of 20 torrents (known to the bridge and unknown to it, each at seven pairs of `/state` and mode delays up to 900 and
  400 ms; four of the twenty failing; none ever answering while another film is kept and played; stopped, and asked
  again at once), a removal while the details come, a mode request that hangs once and for good, one answered too late,
  `/state` hanging too (the 20 s cut to 2 for these), a dead season with another film asked for after it, a download
  pressed on a file being resolved and the keep then stopped, an album, a book, a bare magnet, a remote's keys through
  the page's own message handler, `--no-cache`, a bridge without `_dl`, no bridge. The tiles, the same way: mouse,
  keyboard, right-click, a held finger, a scroll that is no hold, a double press, a redraw with the choice open and
  with the focus on a corner, the tile removed, kept while open, Back and a remote's back with the sheet open, a reload
  with it open, the screen turned, a refusal, a whole show, one episode, another version, `--no-cache`, a bridge
  without `_dl`, no bridge; with every list half read: all, some and none of a torrent kept, one asked for before the
  bridge has its details, a corner made to fail. Never run: the real bridge, a real phone or TV (its own long-press menu among them),
  Firefox or Safari, a screen reader, two pages asking at once.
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
* Other bridges (`share.rs`, `remotes.rs`, `js/remotes.js`, the devices view and `#/devices/<id>`): unit-tested,
  the list requests against an in-process `127.0.0.1` server, and the page in headless Chrome against a fake
  bridge in Node. Never run: two real bridges, on two machines or one; `--share`; the share listener on a real
  LAN or over Tailscale; the Windows firewall prompt it will likely raise the first time it is turned on
  (unverified). Guests are told apart only by link key, not by machine: anyone on the network who has a link
  can read the list (names, file lists, magnet links with trackers) until it is revoked. The join link carries the machine's
  home-network address and, when it has one, its Tailscale address; the page and the console show Tailscale first, and a
  0.7 bridge tries it first when Tailscale runs there too. The home address is never a VPN's own /32, which the default
  route may use; a network this machine routes for, like Windows' connection sharing, comes after the one it is on.
  A VPN with a real subnet (`/16` to `/30`) that carries the default route is still taken for home: nothing
  tells it apart. Two real bridges, real Tailscale, and Tailscale installed but stopped were never run. Link traffic is plain HTTP on the LAN. No IPv6. A bridge connected by
  link whose address changes (DHCP) needs a new link or a re-add. The list is read every 30 s while its view is open
  (or the library is filtered to it) and every 2 min otherwise; nothing is pushed. Their lists are merged into the library's
  views in memory only (`js/sources.js`): one entry per torrent (this device's copy first, then the bridge connected first),
  a quiet badge on items with no copy here, a filter (the scope switch: everywhere, this device, each library) that starts at everywhere on every load. Nothing
  from another bridge is stored, peeked, looked up or given to plugins until the user opens it, queues it or plays a playlist it is in (then when its turn comes), or presses add to library.
  Adding it to a playlist only writes hash, file, title and artist into the list, and says that it joins the library when it plays. One whose torrent the user removed here comes back only by a press on its row.
  A list that stops answering stays merged; a revoked or removed one leaves at once. The merge, the filter, search, opening,
  adding, 502 and 403 answers, a reload and 390 px were run in headless Chrome against a stand-in bridge in Node only.
* The header (`js/topbar.js`, drawn by `header()` in `app.js`): the wordmark, the scope switch, search, then the status
  marks (updated, fetching, the bridge's dot, the remote's ring), a hairline and the words (open, settings, help, install).
  Whoever learns a fact calls `header({ fact })`; nothing else writes to these elements. Up to `NARROW` (760 px, the
  same number in `style.css`) it is two lines: the marks are glyphs in 44 px targets on the first, and search, fetching,
  updated and install are on the second. The elements themselves are moved, so the keyboard's order is the order seen; never place
  one with CSS `order` alone. To 1080 px a long library name is cut (never to nothing), and the marks lose their words while updated or install shows.
* Navigation (`js/nav.js`): plugin tabs live under one **apps** pivot and linked libraries under one **devices**
  pivot, so the row never holds more than eight; settings is the link in the corner: how this Mote behaves, in four tabs
  (plugins, bridge: the program, network: how it connects, backup), while devices is what it is connected to. A bridge
  setting has one home: its group's `tab` in `bridgeinfo.js` (`fieldTab`; a link to a field goes through `fieldLink`).
  Its hint is one line that still says what others learn; the rest is in `docs/bridge.md` behind `more`. Old routes
  (`#/plugins`, `#/bridge`, `#/backup`, `#/bridges`, `#/on/<id>`) still open and are rewritten in place. The scope switch beside
  the wordmark (and "show only this library" on a device) is the library filter of `js/sources.js` above
  (`librarySources()` / `setLibraryFilter()`), in memory only. An item's page the chosen library does not hold says "Not in
  <library>." with **show everything**, which clears the filter and stays on the item (`missingModel`), under the item's
  own title and line when this device or any linked library holds it (`missingHeading` in `labels.js`), the kind's word only
  when nothing does. A change of scope is told to screen readers only where the switch is drawn (`scopeNotice`): its label
  and the device tiles already show it, and a toast there covered the next tile's link on a phone. Toasts other than errors take no
  presses (what is under one gets them). Run in headless Chrome only, against a stand-in bridge in Node with invented
  libraries and a test plugin, at 1280 and 390 px; never with a real bridge, a real linked library, or a phone.
  A section's tabs (movies, shows, music, audiobooks, and the apps, devices and settings sub-pivots) are one strip
  (`.stabs`) that scrolls sideways on a narrow screen with the sort select fixed beside it: no scrollbar, snapped to a
  tab's start, the side with more fading out, the current tab (or a tab reached by the keyboard) brought clear of the
  fade (`revealBy` in `format.js`; a tab wider than the room between the fades is aligned to the strip's edge instead).
  The strip is drawn anew on every redraw (about once a second while lookups run): it starts where the last one stood,
  is moved only when another tab is selected (a new sort is none) or, while the user has not moved it since (the browser
  clamping it in a wider window is no move), when no part of its tab is clear of the fades (`stripStart` / `stripMove` /
  `userMoved`); a view without a strip forgets it, so coming back starts afresh. The tab
  that had the keyboard keeps it (matched without the sort) without the page moving. Run in headless
  Chrome at 320, 390 and 1280 px with invented items only (the user's scrolling as a set position and a mouse wheel,
  never a real swipe); never on a phone.
* Remotes (`js/pad-*.js`, `js/spatial.js`, `remote/`, devices → remotes): a phone pairs from a link or QR code
  (`remote/#p=<room>.<id>.<key>`, in the fragment) and drives the page over a WebRTC data channel. The two meet through the
  WebSocket trackers in `KNOWN_TRACKERS`, which relay one offer and one answer for the SHA-1 of the room (never the room, an id
  or a key; the offer goes out in `OFFER_COPIES` copies under their own ids, since a tracker hands each to another peer of the
  room and a remote still connecting is one; the page takes one per sender); all are tried at once. Both sides announce `left: 1`: `tracker.openwebtorrent.com`
  relays nothing between two peers that both say `left: 0`, and one side saying 1 is enough, so an old and a new side
  meet there too (each tracker and pairing of 0 and 1 run on 2026-12-26 with made-up keys: `tracker.webtorrent.dev` relays all
  four, the other three trackers refused the connection). ICE uses the STUN servers
  WebTorrent itself uses; nothing is relayed through a TURN server, so two devices that cannot reach each other directly do not
  connect. **Why not** is said by stage on both screens (`failState` / `statusLine` in `pad-remote.js`, `hostTrouble` in
  `pad-tv.js`): no tracker reached (`unmet`; the page: `hostSignal`'s `onReach`), no answer (`asleep`), an answer and no channel
  (`apart`, with what ICE saw by kind and count, never an address: `iceSaw`; the page: `onTrouble`, only when no phone connected
  since that offer, told for 10 minutes, `ageing`), a
  break while setting up (`cut`). A VPN, a firewall, a guest network are only ever "may be": the page cannot see one. Known
  gaps: behind a VPN that carries the default route Chrome offers no home address (measured on one Windows PC), so a phone at home may not get
  through and the words cannot name the VPN; a page whose offer never came (its tracker down on one side only) shows nothing;
  mobile data is known only where `navigator.connection.type` is (Chrome on Android; never run). Each sentence was seen in headless Chrome at 390 px except `cut` (unit-tested), through the
  real trackers, with trackers blocked by name, candidates pointed at a closed port or removed, and mobile data faked; never between two devices. Both ends prove the pairing key with HMACs over both DTLS fingerprints before any message is read,
  so a tracker that put itself in the middle is caught ("could not prove it"). A link works once, within 10 minutes: the first
  phone claims it with its install id, and later the key works only with that id. At most 4 remotes per page; a page hosts
  only while one is paired, in one tab (Web Lock `mote-pads`), and only in a secure context. A remote is a keyboard in the
  next room: it moves focus, presses what is focused (`el.click()`, so it also counts as a press in a plugin's
  own view), plays, pauses, seeks, sets the player's volume (never the system's) and types into an ordinary field; it is
  refused in settings and the backup page (except the pivots' links, which lead out), on anything marked `danger` or inside
  `[data-pad="no"]` (the open button, field and dialog, and "add to library" for an item only a linked library holds, among
  them), on every button of the devices view (only its links), and never reads a password field.
  **The 10-foot model** (`pad-focus.js`, `spatial.js`): its arrows reach only what a TV's own menus offer, nothing a pointer is
  for. Nothing is a target unless the table in `pad-focus.js` lists it (the pivots and tabs, a back link, tiles, a row's title,
  an item's play / resume / mark watched, a library, a dialog's buttons, a match, the loader's and fix audio's buttons in the
  player, the full-screen dock's play, skips and chapters, a plugin view's buttons, tabs and tiles) or the markup says
  `data-pad="target"`, and a remote may press it (`padMayPress`); `data-pad="skip"` (share, edit, save all, remove) and
  `data-pad="no"` never are; fields (whatever they say), selects, icon buttons in rows, the header's own buttons and the mini
  dock never are. Ok presses targets only (on anything else it lands on the view's start: `data-pad-start`, play or resume,
  else the first of the content, else a pivot); a start the page makes itself (a redraw, home) lands only on the view's own
  targets, so an empty view (a search with no results: focus stays in the box) moves nothing. Inside a box (`data-pad-group` or the groups table: a tab row, a grid, a list, an item's actions) geometry
  decides; out of it, up and down go to the next row, sideways only to what is level with it, and the box is entered at its
  current tab, the target last focused there (memory per route and box, 40 routes, in memory only, never stored) or where the
  move lands. Nothing wraps: at an edge a page that goes on scrolls by 60 % of the screen, never so far that the focused target
  goes under the sticky header or the dock, else the phone is told `nope` with
  `why: 'edge'`, which only ticks (no toast; a refused press still shows its toast on both). Back to a grid, and every redraw
  that took the focused tile (about once a second while lookups run), puts focus back on it; after a remote's search it
  lands on the first result; with the player's up-next card up, ok plays the next one and back puts the card away; on the player's own buttons (fix
  audio, the loader's) back gives the arrows back to seeking, and a second back closes the player. One
  floating ring (`#padring`) shows it, a teal box or a bar under a tab, never clipped by a strip that scrolls, kept inside
  the screen and, for the page's own targets, between the sticky header and the dock and under a card asking something; tiles
  lift. Finding the targets measures each once per press (about 4 ms in a grid of 800 films in headless Chrome); a redraw
  that leaves focus where it was measures nothing. All of it only in remote mode (`body.pad`): a mouse move or a key here ends it, so pointer and
  keyboard users see nothing of it, and the keyboard's own arrows are unchanged. It cannot open a
  magnet or a link: its Enter in the search box only searches, and an Enter on text that would open something is refused
  (`padMaySubmit`). Its back never leaves Mote: each history entry carries its depth among Mote's own (`navDepth`), and from
  the first one back goes home (`padBack`). The owner's rename of a remote stays when the phone connects under its own name. Real full screen needs a
  press on the TV, so "fill" only fills the window. Run in headless Chrome only (two tabs of one browser on 127.0.0.1, phone
  emulated at 390 px, through the real public tracker): pairing (1.3 to 4.7 s), the QR dialog closing itself, arrows,
  swipes, typing into search, a refused press, the phone reloading and reconnecting (about 1 to 2.5 s), and removal reaching the
  phone. Never run: a real phone or its camera, iOS, two devices on a real network or across networks, an installed remote,
  haptics, the wake lock, and any of the transport, seek, volume or now-playing mirror against a playing file (the sample did
  not load in headless Chrome); those are unit-tested only. iOS keeps a Safari tab's storage apart from a Home Screen app's,
  so a phone paired in Safari pairs again from the installed app. Playing, pausing, seeking and the player's volume work in every
  view, settings included (they bring nothing new). The page changes `mote:pads` only under the Web Lock `mote-pads-rec`
  (`padUpdate`), and a write that fails changes nothing (a claim it could not store is refused). The phone uses a link only
  once its pairing is saved, and a new link that fails for good gives back the pairing it replaced. A pairing link that
  focuses the installed remote is read from `launchQueue` (never run). A failed save, a dead link giving back the old pairing,
  and the open dialog refusing a remote were run in the same headless setup. The 10-foot model was run headless in Chrome on one
  TV tab with invented items, driven through the page's own message handler, at 1280 and 640 px: every view walked in every
  direction from its start (every stop a target), memory on back and over a redraw, the ring inside the screen on a pivot, a
  tab and a row's last tile, a mouse move ending it, the edge, a search, settings, the up-next card (raised by hand) and the
  full-screen dock (drawn as if a file played: none loads headless); and with a phone tab through the public tracker, an edge
  ticking without a toast and a refusal still showing one. Never run with a real phone, a real TV browser or a playing file.
  **Mounting.** `remote/remote.js` does nothing on import but mount itself where the page marks its root
  (`data-shell="page"`, remote/index.html). All state is made in `mountRemote`; every timer, every listener on the window or
  the document and a connection still being made belong to its `lifetime` (`pad-mount.js`), so `close()` leaves nothing. Only
  the page shell reads the address, registers the worker and takes the install and launch events. `remote.css` keeps every
  rule under `.rmt` (the root and its dialogs) or `.rmt-page` (the page itself); there are tests for both.
  **Inside Mote** (`#/remote`, `openRemote` in app.js): a layer over the page, imported on first use. The page under it is not
  drawn again: `overPage` (`pad-mount.js`) keeps its address, and app.js asks `pageRoute()`, never `parseRoute(location.hash)`,
  which page this is (the search field alone reads the real address). Closing the layer, or going anywhere, ends the
  connection. One mount per page; between windows the later claim wins once it is connected (`turns`, a BroadcastChannel) and the other shows
  `elsewhere` and never retries by itself, or the two would evict each other at the Mote for ever. What the
  controlled Mote sends is a stranger's: a message budget (`pad-client.js` MESSAGES, PICTURES), one refusal on screen at a time, its
  hint stored at most once a second (`hintKeeper`). A phone that controls this page is told nothing of a focus inside
  `[data-pad="no"]` (`mayTell`). Its keys are its own (`keyAction`'s
  `remote`), and a phone's presses are refused while it is open, but for the player's (`padPastLayer`). The layout asks its
  box by container queries, never the window. The ways in (the header's ring, devices › remotes, a pasted link) all go
  through `remoteWith`; the page reads `mote:pad` itself (`controlled`) and a mounted remote tells it of changes (`onChange`); a class that style.css has too is written `r-…` in remote.css (a test compares them).
  **The phone app** (`remote/`, `pad-remote.js`): two pivots, "remote" (the touchpad or the ring, the section strip, search,
  back and home, a mini bar of what plays) and "playing" (the picture, title, a line of who and the chapter, the bar, the
  transport, subtitles and fill for a film, chapters, half minutes and speeds for a book, volume and mute). A tap on a pivot's
  name or a sideways swipe off the touchpad switches by hand, and a pivot chosen by hand is never moved again on that
  connection. Otherwise (`autoSwitch`) it goes to "playing" on the connection's first play or on a play that starts after
  5 s with nothing open (`IDLE_MS`), and back to "remote" once nothing has been open for 5 s or when the TV's field wants
  typing; so the next episode after a short gap moves nothing. A player open on the TV whose file has not arrived is a play
  marked `loading` (the card and the mini bar keep its title and say "loading"). Landscape and a tablet show both side by side. The touchpad moves
  one step per 44 px along the axis the swipe started on (`padSteps`), ticks each step, takes a tap as ok (never with a
  second finger down: `touchMore`) and keeps moving while the finger is held at the edge it moved toward (`edgeDir`); a
  screen reader gets five plain buttons inside it. A picture that passed `artOk` but does not decode shows the placeholder. Search
  takes the screen while it has the keyboard; Enter searches on the TV, whose focus lands on the first result, and the
  keyboard goes. A Mote that is not answering (or a pairing that ended) gets a card of its own with try again and the other
  pairings (`screenOf`). Each end says its **feature level** (`f`, `FEATURES` = 4, in auth and ok; none is level 1) and both
  speak the lower: a level-1 phone drives a level-2 page as before and the reverse (unknown messages and fields are dropped on
  both ends); the phone shows the strip, subtitles, speeds and chapters only at level 2. Level 2 adds, phone to page, `go`
  (a closed list of sections, `GO_TO`, mapped by the page to its own hashes: never a route, link, magnet or id; refused with
  a menu, a dialog or the player open, `padGo`), `sub` (a track by its place in the list sent, or -1), `rate` (only a speed the
  page offered, `phoneRates`: 8 at most, the playing one always among them) and the keys `chap-prev` / `chap-next`; page to
  phone, `pivot`, `layer` and `offer` in state and the picture's id, shape, prev / next, fill, loading, chapter, subtitles (8 at
  most) and speeds in play; level 4 the keys `shuffle` and `repeat` (`to`: what it is to be) and a song's two in play (`songModes`; '' for a book, a film and
  an older page, and then the phone has no chips: `modesOf`; the wire carries no queue), and **pictures**: only a `data:` URL the page already holds, JPEG, PNG or WebP whose first bytes
  are what it says, 64 KB at most (`artOk`; never SVG, never an address), in parts of 3500 characters (`artParts`), once per
  picture per remote, joined on the phone for the playing item only and checked whole again (`artJoin`), at most 4 held in
  memory, never stored. Run in headless Chrome only (the TV and the phone in two windows of one throwaway browser on
  127.0.0.1, both visible, the phone at 390×844 and 844×390 with touch, through the real public tracker, invented items):
  the strip both ways, a go refused under a dialog, touchpad drags of 50 and 200 px giving 1 and 4 moves, a tap, a two-finger
  touch sending no ok, the mirror of the dock drawn as if a track played, the pivot kept through a stop for 5 s, a film's
  player loading (card kept, one switch in all), a pivot chosen by hand kept over a stop and a new play, a film's picture
  crossing in parts, one over 64 KB never sent and a corrupt PNG showing the placeholder, the subtitle
  picker against two tracks added to a video element the player was given by hand (no file loads headless), fill, the
  speed picker and a speed not offered refused, search, the disconnected card (the "not answering" state set by hand: a real
  one takes a minute of retries) and try again reconnecting, both layouts with nothing off the screen, and no
  installability errors for `remote/`. Never run: a real phone, a real touch, haptics, a playing file (so the bar, seeking,
  volume and the chapter keys moving a playing book), and a real Mote going away.
* Bridges nearby (`nearby.rs`, `js/nearby.js`, `js/qr.js`): unit-tested, ask → allow → sealed list in process on 127.0.0.1, and the
  page in headless Chrome against a fake bridge. Never run: any of it between two real bridges or on a real
  network, so also not the broadcast and its 1.5 s window, the firewall prompt on Windows (one is expected for TCP and
  UDP together), the Local Network prompt of macOS 15 for a bridge started at login, telling Tailscale's interface from others on
  each system, a DHCP change, and a phone camera reading the code from the screen (the code was read back from screenshots). Android
  filters incoming broadcasts, so a Termux bridge can search and ask but is not found. A network from before 0.12, or one whose
  router could not be read, is remembered by its subnet only: another network with the same subnet (a café on `192.168.1.0/24`)
  counts as home until the owner presses hide.
  **Found at home** (0.12; `home.rs`, `neighbours::routers`, `Data::show_at_home` / `linked_at`, `linked_at` in `api.rs`): a network kept without an end is its
  subnet and its router's hardware address. The router is the one in the system's table of ways out that lies on the network card's own
  subnet, as that card's neighbour table has it, whatever holds the default route; nothing is sent to learn it. Unit-tested over
  made-up tables; never run on a real network, nor beside any VPN. Silent at home, until a press or the next linking: after a new router,
  and while the system has no neighbour entry for the router (an idle card) or a VPN took the card's own route. Linking keeps nothing when
  the device came over Tailscale, or after a restart between the claim and the owner's word. A café where somebody links a device is
  kept as well. Who copies the router's hardware address passes for home. `nets` and `visible` stay beside `homes`, and an older
  bridge that reads the file is hidden where only `homes` was. Whoever is on a chosen network can read the computer's name. The four digits help only an owner who
  compares them; a wrong guess has 1 chance in 10,000 per rate-limited attempt. Blocking is by install id, which
  a hostile device can change; the rate limits are the bound. While the video element itself is fullscreen a request cannot be drawn and waits.
  **Finding** (0.11.2, #378; `ask_directly`, `neighbours.rs`, `usual_errands`, `sweep_errands`, `ask_each`, `Sweeps`): a search also
  asks, one by one, the neighbour table's addresses and those that answered before. When it found no Mote (the page's, from this
  computer), or did not bring the paired bridge looked for (only on the network of its stored address), each address around this
  computer's own is asked by itself, at most once in 5 minutes on a network. A network is told by its numbers only: a foreign
  Wi-Fi with the same ones as home is asked as home would be.
  Unit-tested over the pure parts and two sockets on 127.0.0.1; the handlers are checked as source text. By hand once (2026-12-31): Windows found an
  Android phone with the 0.11.1 app on a home Wi-Fi, and both were linked each way. Which of the questions found it is not known, so not proved: the unicasts, the Windows firewall letting their answers in, the ARP requests a run of 256 causes, the
  `GetIpNetTable2` call, `/proc/net/arp` and the macOS sysctl (parsed from made-up data only; macOS 15's Local Network prompt may
  cover it), and two adapters on one subnet. The broadcast still goes to every home network, a VPN's too; only the single
  questions leave those out. A VPN's adapter is told as in `is_tunnel`, by name and hardware address. The round by address asks
  one network at a time: the page's search the one in use, the search for a paired bridge the one its stored address is on. A man in the middle who passes the pair's sealed list request on can still have its own address stored
  as a paired bridge's: it can read nothing, only stand in the way.
  **Beside a VPN** (0.11.2, #421; `beside.rs`, `vpn_there` in `nearby.rs`): tested over made-up adapters, and on 127.0.0.1 with a usual way that leads nowhere.
  By hand once (2026-12-31, Windows, one VPN program): where that lets local devices through, the usual way works and the card is not needed; where it blocks them, the
  card's way is blocked as well, and the page says that the VPN may be why. So no VPN is known that it gets past. Never run: macOS (its Local Network prompt too) and
  Linux (before 5.7 no plain user may tie a socket to a card). On Windows only the card's address binds it, as for the gate's HTTP client. Tried only when no connection comes about:
  a stranger inside the VPN who has the same address and answers ends it there. A pair whose home address changed while a VPN holds the way is not followed, and a
  play link is not claimed beside one. Not on Android: `Network.bindSocket` passes a VPN only where the VPN app called `allowBypass`, which is off by default.
  `vpn_there` goes by the adapter: a VPN on the router is not seen, and one's own VPN home counts as one.
  **The meeting point** (0.10, `meet.rs`, setting `meet`, off by default): the bridge's half unit-tested and over one
  socket pair on 127.0.0.1. **The page's half** (`js/pad-meet.js`): the switch is in the remotes pane and the bridge's settings, only with a
  bridge that reports `meet`. While it is on, the pairing link carries `&h=<hint>` (an older remote reads the link without it), both ends
  add `stun:<addr>:<port>` and Tailscale's to their ICE servers, and the page says the hint again after the handshake (`{ t: 'at' }`,
  level 3, never to a lower one; '' when the switch is off). `GET /bridge` and `GET /share` are read at every offer (`meetWord`: after 0.8 s
  what was said last, never a hint from before the owner switched it; a later answer still redraws the switch and tells the phones). Private IPv4
  addresses never go to a tracker in what the bridge told: `sealSdp` takes them out of the SDP (also the `c=` line and `raddr`) and adds `a=x-mote:`,
  AES-256-GCM under HKDF of the pairing key and the room's hash; the page finds the phone by trying each paired key. A browser's own
  unhidden `host` address is sealed too, but stays as it was when the other end may not read the seal (an offer without one; a pairing without a
  hint), or an old end would lose a way it has. IPv6 is left as it was. A sealed answer whose hint is another one than the
  phone asked with makes the phone offer once more after 2.5 s (`HEAL_MS`), while the first try may still open. No address in a log, an
  error or the line of kinds: `offered` counts a private one as the device's own, whoever told it. Run in headless Chrome with stand-ins for
  the bridge, its STUN answers and the tracker, all on 127.0.0.1, `.local` names and public STUN removed so that only the sealed way was
  left: new with new, a moved bridge, and the page and remote of before with the new ones, both ways. Never run: a real bridge, two devices, a VPN. That browsers send a STUN server exactly 20 bytes was
  read in libwebrtc's and nICEr's sources and seen from desktop Chrome only. Never run: a phone asking, Safari or Firefox asking,
  the firewall letting a question in, and which address an answer leaves from with a VPN on the default route (the socket is
  bound to every address and the system picks by its route to the sender, as for a search's answer; a browser drops an answer from another
  address than it asked, as happens with two adapters on one subnet when it asked the other one), to an on-link and to
  a Tailscale sender. Any device on the home network can use up the 40 answers a second, and phones then ask in vain.
  **Plugins told to allowed bridges** (0.10.1, setting `sharePlugins`, off by default, `share::pair_listing`): the bridge's half only. Unit-tested,
  and off Windows both list routes over the whole `App` without a listener. The page neither has the switch nor reads the field yet. Never run between
  two bridges. The field is a claim of the other bridge: a page may use it as a hint, never as a source or a proof.
  **Addresses that follow** (0.10, `learn_home`, `find_hosts_again`): decisions unit-tested, the proof in process on 127.0.0.1. Never run
  between two bridges or across a real address change. A link without a Tailscale address stays dead after one. The proof sends a
  link's key in clear to the named address, so on a foreign network with the same subnet a stranger's machine there can receive it.
  **Play links** (0.10, `playlink.rs`): the bridge's half only, both sides in process without a socket; the wiring in `api.rs` is
  checked as source text. **The page's half** (`js/playlink.js`): only with a bridge whose `GET /share`
  has `plays` does **new link** open a dialog with the box **can play from here** (off; not offered to a page that is not on this computer), and an
  opened play link goes to `POST /remotes/play` once, never to `POST /remotes` (`bridge.js` refuses it) and never again by itself. The press also turns `fromMotes` on, as the
  dialog says. A pair that is `new` keeps its notice (`#askbar`, after a question, not over the theater) until **it is mine** or **remove**.
  `whyNot` draws one line on an item's page from `/state` `fromMotes.why`, which no bridge sends yet. Run in headless Chrome with a stand-in bridge only. Never run: a claim between two bridges, over a home network or
  Tailscale, and the local address each system reports for a Tailscale connection. What it leaves open: whoever sees the code first within its 10 minutes gets the pair,
  and the owner learns it from the new pair only. Someone on the network can end nothing without the key, but can keep the two from
  reaching each other. The asking bridge keeps an older entry of the same bridge beside the new one. A 0.9 bridge drops play links and
  a pair's `via` and `new` on its next save, but keeps the pair. A bridge claimed at its Tailscale address only keeps that one: its
  home address is not followed (`learn_home` fills no empty place). An unclaimed code ends when the bridge stops, and ten minutes are counted by
  this run's clock as well as the computer's (`Play::stands`, `settle`).
  **Sharing that waits** (0.10, `steady.rs`; the page: `shareState`, `shareChange`, `shareDue` in `js/remotes.js`): only the decisions are tested,
  and the page in headless Chrome against a stand-in. The page sends `wait: true` only to a bridge that says `wanted`, always shows a way to
  take a waiting wish back, and reads `GET /share` again every 5 s (2 s while it waits) while the sharing pane is open; a 0.9 bridge gets none of it. Never run: a start before Wi-Fi is up, a port that
  frees itself, an address changing while it runs. Addresses are read at each request (`/share`, `/bridge`, the lists' `addrs`, the
  knock guard) or at most 5 s late (searches and the meeting point); the start's console line and log are not rewritten, a new line
  says the new address (at most 3 in 10 minutes). LAN mode's line names the address at the start only. Visibility nearby is by
  subnet, so on another subnet this bridge stays hidden until the owner shows it there.
  **Lending to a pair** (0.9, `relay_host.rs`, `stream` per pair in `nearby.json`; the bridge's default is off, the page's box beside the four digits
  is ticked (the owner's decision of 0.11: typing the digits is the yes to what the box says), and the pair row has **can play from here**): unit-tested, and over HTTP in process on 127.0.0.1 (ask, allow with
  stream on, the epoch learnt from a sealed 409, `have` and every held piece opened and hash-checked, and the refusals:
  a piece not held, past the end, private, over 64 MiB, unknown, replayed, another epoch, a bad MAC, a pair that may
  not stream, an unknown pair, wrong `Host`, an `Origin`, `HEAD`/`POST`, a link's key, another field, over the places,
  streaming turned off, the info-hash or another pair's id in the path, the last counter, a refusal not opening as an
  answer, a replay not counted as a use); the guard's dispatch (`pair_path_ok`) and the router's wiring by a table and
  source scans only, since no test builds the whole `App` for them. The share listener's deadline and per-address cap
  were run in process on 127.0.0.1 (a reader that stopped reading, an idle connection, the ninth connection). Against a
  real librqbit session (Linux in CI only) every piece librqbit wrote read back equal, and a loaded torrent is lent by
  librqbit's bitfield over a stale `.bitv`. Over plain HTTP an observer on the network sees the pair's id, piece numbers,
  sizes and timing, not which torrent (`tid`). A pair that keeps connections open for the whole 90 s holds at most 8.
  The asking side (`relay_pull.rs`, below) is tested against these routes in process on 127.0.0.1 only, so **never run
  between two real bridges**, on a
  real network or over Tailscale. A torrent not loaded in this run is lent from its stored `.bitv` and info dict; the
  `.bitv` may be up to 16 MiB of pieces behind librqbit's memory (fewer lent, never a wrong one: every piece is
  hash-checked before it is sent). A paired bridge with the switch on learns which torrents of the list this one has
  downloaded and how much of each. A stolen `nearby.json` with the switch on yields data. 4 pieces
  at once: up to about 64 MiB in memory while lending pieces of up to 16 MiB. Larger ones (to 64 MiB, 0.11.3, `relay::large`) have a room
  of their own beside that (`relay::Room`: 128 MiB, 64 on Android, at most two at once), so up to about 160 MiB, 112 on
  Android. `upload` and `upLimit` do not apply to lending.
  **Playing from a pair** (0.9, reworked in 0.10: `relay_pull.rs`, `relay_peer.rs`, setting `fromMotes`, **off by
  default** until it has been run between two real bridges, applied at once; the page's switch **play from your other Motes** in the bridge's settings): when a request loads or starts a torrent
  (a play, a mode, a resume) the bridge asks each bridge that allowed this one and whose sealed list in this run (the
  page's, or one it asks itself, at most once a minute, again after 15 minutes; a list that could not be had is not asked
  again for 1, then 5, then 15 minutes; that of a lender left for its silence only for the minute, `silenced`) said `"relay": 1` and named the torrent what it holds (`have`, at most every
  20 s; one too busy to say, 429 or 503, again by itself 4 times, `ask_again`; one that answers 404 for
  a piece it said it holds gives none more before it said again what it holds, `gone_stale`; one that refuses the
  `have` after it held pieces has its list read once more, `relist`, since only that tells a leave taken back
  from data gone, `why`). Nothing waits for it. Once one holds a piece its lenders are librqbit's local peer of that torrent, running or not,
  no reload; librqbit picks who brings each piece by the pace the bridge declares (`Motes::pace`, measured on the last
  pieces; of several lenders the slowest needed, `slowest_needed`: librqbit does not say for which piece it asks). A torrent
  deleted or no longer loaded is let go (`Pull::let_go`, `let_go_unloaded` in the tick). Pieces that lender lacks come from the
  swarm as before: librqbit still announces to trackers and the DHT. A bridge taken away here (removed, a yes taken
  back) is sent nothing more at once (`Pull::forget_host`: `Motes::forget` bumps a generation that an attach, a list
  under way and every send of a request already holding that bridge check after each wait); one at another address or
  re-paired is asked there from the next load, the old pair sending nothing more and its 2 places shared with the new.
  Turned off, a prepare under way attaches nothing and nothing more is sent. **Worst case added to a play**: a piece only
  the lender was asked for and that it stalls on: `piece_bound` (6 s for pieces up to 2 MiB, up to 48 s for 16 MiB, 60 s over that)
  before it is counted as failed, unless librqbit asked another peer for it meanwhile; at most 4 times in a run (2, 4, 8 s apart), and answering its
  `have` between them does not start that count again (it did in 0.9); one busy (429, 503) is waited for (1 s, 2 s)
  within the same bound while a request still has room (12 s, at most
  a quarter of the bound), another lender not waiting asked first, and counted as a failure only when the request after
  the refusal brings less than half of the piece in time, or for the second time in a row not all of it (`late_counts`,
  `Standing::nearly`). **Pieces over 16 MiB** (0.11.3): only from a bridge whose list says how large a piece it lends (`relayPiece`,
  `lend_size`; else `why` is `too-big` and nobody is asked), one at a time of each. The 90 s cut of every connection stays, so they need a
  faster way: 64 MiB in 60 s. A lender found too slow for a size (`too_slow`) is not asked for it again in this run
  (`Peer::slow_from`) and still gives smaller ones. Under way and here they take the same room in memory as on the lending side. Never run
  between two devices, nor beside a real swarm. Unit-tested, against `relay_host`'s own routes and a scripted lender on
  127.0.0.1, and against real librqbit sessions (`relay_proof_*`; the ones with a real seed not on Windows).
  Never run between two real bridges, on a real network or over Tailscale. A wrong piece from one lender ends the
  torrent's connection to all its lenders for a moment (they are one peer). **A bridge before 0.10**
  counts its loopback peer among the peers: `stages.js` `peersOf` drops one peer of a torrent whose `/state` `fromMotes`
  is attached and has given pieces, unless `used` is there (`swarm.js` `motesNow` `apart`, 0.10), and
  `bridgeinfo.js` `strangers` drops `/bridge` `fromMotes.connections` (0 from 0.10 on); such a bridge may also say
  `available: false` (macOS, Android), and the page then draws one line instead of the switch. A Mote is a source only while
  `stages.js` `moteWatch` sees its `pieces` grow, for `MOTE_GIVING_FOR` (10 s) after, `/state` read again every
  `MOTE_POLL` (4 s) while a Mote holds a torrent in view (`attached`), or one being fetched is in its first
  `MOTE_JOIN_FOR` (20 s) in view (`motePollDue`), never else (`/state` is the whole library). The page's own read
  of `/state` every 3 s while visible comes first, so this one adds reads only while the page is hidden (audio in
  the background): there a Mote that attaches later than 20 s after a title came into view is named only from the
  next `/state` read (the page visible again, a reload, opening it again); then the loader, torrent line, dock,
  file lines and fetching now say "from <name>" for the one bridge whose list says `"relay": 1` and names the torrent
  (`remotes.js` `lenderName`; `mergeListing` drops `relay` when a list cannot be read), else "from your other
  Mote"; the name is words only. Pieces a lender gets after the last `have` are not announced until the
  next load asks; `downLimit` also limits pieces from a pair; a lender's list knowledge is in memory only, so after a
  restart a play's first pieces come from the swarm while its lists are had. The owner of the lending bridge learns which of its torrents this one loads (a play, a mode,
  a resume) and which pieces. Plain HTTP on the home network: the bodies are sealed, the piece numbers and sizes are not.
  Going back to a 0.8 bridge: one whose owner turned `fromMotes` on has a `settings.json` that 0.8 sets aside.
* **The peers one by one** (0.9.1, `/events` `swarm`, `peers::swarm`): only for a torrent a viewing lease watches, so loaded
  torrents cost nothing. A peer is told as a number: a hash of info-hash and address keyed by `App.peer_ids`, made once a
  run and never written, sent or logged. Never add an address, port, client name or peer id to it. `n`, `p` and `q` leave
  out librqbit's local peer (`LOCAL_PEER`, the lenders); its bytes used are `mote`. Above 256 live
  peers those whose bytes grew since that stream's last message (`Told`) go first, else the senders could be cut. One
  snapshot of the torrent's peers a second for each open page; with over 4096 addresses seen, of the live ones only. `lender_bytes` is checked against librqbit
  (`relay_proof_*`); never run against a real swarm.
* **The swarm in the loader** (`js/swarm.js`; `makeSwarm` in `app.js` owns the canvas and its frames): every dot, line
  and grain stands for data (the tests count them on a fake context). Sources, told apart by the `swarm` key being there,
  never by a version: the bridge's `/events` `swarm`; a count only from an older bridge (`fromCount`); in-page
  WebTorrent's `wires`, numbered through a `WeakMap`, never by address or peer id. The picture and the words must never
  disagree about your other Motes: the mark, "from Den and 4 peers" and the diamond all read `motesNow` (`swarm` when it
  is there, else `/state`), and the diamond is drawn as the mark says (`markNow`, `follow`), never by its own count.
  Both hold on together: a `swarm` missing for up to 3 s (`swarmHold`: the lease of a title opened again is on its way)
  and a lost events stream (`countHold`, `facts`) keep the last numbers in the words and in the picture. The picture fades
  in only once it has a sample.
  It must never cost playback: `requestAnimationFrame` is pending only while the picture is shown, the page visible, motion
  welcome and the film not started (`run`); `end()` stops it in the tick that starts the film, before `play()`; an error in it turns
  the picture off and nothing else. 30 frames a second at most. Off is the pref `swarm` = 0 (`lib.setPref`, as `autonext`), on is
  no pref. The loader dissolves when playback starts (`.loader.out`, 240 ms), once per play; reduced motion cuts it.
  Run in headless Chrome against a stand-in bridge in Node: 0 to 250 peers, stalled, from disk, a Mote sending / standing
  by / alone, a bridge without `swarm`, malformed data, hide and show, a reload, a hidden tab, cancel, the start of playback, a seek,
  reduced motion, forced colours, 390, 844, 1280 and 1920 px, and in-page WebTorrent with made-up connections. Never run:
  a real swarm, a bridge that sends `swarm` (only the stand-in does), a phone, a TV, another browser.
* **The peers' icon** (`js/peersicon.js`; `PEERS`, `togglePeers`, `filmPeers`, `dockPeers` in `app.js`): for every film, song and book.
  Its panel holds a `makeSwarm` of its own, made when it opens and ended when it closes, on `body` over player and dock. While a
  film starts, the loader has the picture and the icon is its switch, so there is never a second canvas. A song in the dock is
  watched by the page's lease, so the bridge sends its `swarm`; paused for 5 minutes it is not, and the dots are a count
  (`fromCount`). The panel closes with its player, when the dock goes in or out of full screen, and under the queue's sheet.
  Hidden, the icon keeps its room (`visibility`). The player changes the address through `LAYERS.settled`: a step back still
  under way, from the panel closed just before it, would undo the change and open the film again. `peersRoom` says what the panel may cover: never a button. Seen in headless
  Chrome with a stand-in bridge only.
* **The Mote mark** in the player (`js/motemark.js`, drawn by `renderMark` in `app.js`): a diamond and the lender's
  name, hollow while a Mote only holds part (`/state` `fromMotes.attached`), filled while it sends (`moteWatch`). One place at
  a time: the loader's head while loading (after a seek only when the player fills the window), the header while playing, and
  over the film only in `.theater.fill` (4 s at a start with a Mote sending, while paused, after 5 quiet minutes). While
  playing, "sending" holds 60 s (`MARK_HOLD`); the mark leaves 30 s after `attached` went false (`MARK_KEEP`), and a `/state`
  older than 15 s counts as not attached (`MARK_STALE`). `fromMotes` is the torrent's: a file whole on disk gets no mark
  (`markFacts`), a partial one beside another being fetched cannot be told apart. `moteWatch` compares only counts read at
  most 15 s apart. A share link's library never gets one. On a phone it takes the header chips'
  place, so the picture does not move. Not possible: over the browser's own full screen (that is the `<video>` alone).
  Run in headless Chrome against a stand-in bridge in Node (1280, 1920, 390 and 844 px, forced colours, a seek, two
  lenders, a bridge without `fromMotes`). Never run: two real Motes, a phone, a TV, a screen reader.
* **Room on the disks** (0.9.1, `space.rs`, `/state` `cache.free` / `keepFree` / `keepSameVolume`): a dead or sleeping disk must
  delay nothing, so the disk is asked only in a thread of its own (not `spawn_blocking`: a runtime waits for those when it
  ends), one a directory, never with a lock held; the routes copy what the last read found, `null` when unknown or 90 s old.
  `keepSameVolume` compares the volume only: a keep is a move there, on FAT too. Only what does not exist is looked for
  one directory up (`existing`): a junction or link whose disk is gone is unknown, not on its parent's disk.
  Run: the real disk of a Windows computer (one volume), a junction that leads nowhere, a hanging disk as a fake. Never run: two volumes, a FAT disk, a
  network share, a quota, macOS and Linux outside CI.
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
* Stream health for plugins (`mote.health.check`, `js/plugin-api.js`, the page glue `healthForPlugins` in `app.js`): the
  rules (permission, 50 a call, a hash it never listed, a library item without `library.read`, a row or magnet with its
  own trackers, the budget, malformed input, no bridge, the setting off, a failed ask) are unit-tested and run end to end
  in Node (`test/plugin-health.test.js`, through `test/pluginkit.js`). The hostile plugin's three health lines (a hash it
  never listed, 51 at once, 10 at once since answers take 1.6 s) were run in headless Chrome against a stand-in bridge in Node: all blocked with
  the permission (stopping after 6 for the budget), all blocked by the permission with it taken out, and unavailable once
  **stream health** was turned off on the bridge page. Never run: a real bridge or tracker behind it, a plugin's own
  `{ open }` view actions in a browser (unit-tested only), a code plugin in this repository using it (none lists
  torrents: archive-search has no code, and its rows keep the Archive's own trackers, so they are never checked). An
  answer the bridge had in the page's memory is given again without asking (fresh 10 minutes), also after the bridge's
  setting was turned off behind the page's back (another tab); a `pending` answer is asked again on the plugin's next
  call (the bridge waits at most 1.5 s for a round, so a first call often gets `score: null`). What a plugin can still
  learn about the user's browsing: a first answer for a torrent nobody asked about lately is more often `pending`
  (the timing floor and `firstAsked` hide the rest). The per-plugin budgets and `firstAsked` live in page memory, so
  "200 a day" is per page load. `health:` / `sort:health` see only the scores the page holds (tiles seen recently): the
  results say how many items have no score yet and the search re-runs as scores arrive (at most once a second). The
  page's queue pauses 60 s on a 429 or a network error and stops on a 403 until `/bridge` says the setting is on.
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
* In-page WebTorrent needs a secure context; on plain http (e.g. a phone on the LAN) only the
  bridge works, and Fix audio is unavailable. The service worker needs one too, so there the page is not
  installable and does not work offline.
* Installed app: the manifest, installability, the worker, offline loading and in-page streaming under the
  worker were checked in headless Chrome only (local root and a `/mote/` prefix). Never run: an install on
  a real device, the `magnet:` protocol handler, the share target, `.torrent` file handling and
  `launch_handler` launched from an OS, iOS Add to Home Screen, and the worker together with the bridge.
* The documentation site (`docs/`): every page, the nav, the outline, previous / next, search (Enter, no results), a deep
  link to a heading, an unknown page, the menu at 390 px, the app's help link, and offline (a page read before opens, one
  never read says so) were run in headless Chrome only, at 1280 and 390 px, at the root and under `/mote/`. Never on a
  phone, another browser or a screen reader. `docs/` registers no worker of its own: it works offline only once the app's
  worker controls the scope (the app was opened once), and then only the pages read before (search reads them all).
  Pages are fetched with `no-cache`, so each view asks the server (mostly 304s). The renderer reads a CommonMark subset
  (`js/markdown.js`): anything else is shown as text and fails the docs test, so a page that reads well on GitHub may
  still need rewriting. Example titles are invented or openly licensed; there are no screenshots yet.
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
* Plugins: the sandbox, installs from a zip and from a repository served on loopback, live Internet Archive
  and LibriVox searches, a media type's tab, settings, enable/disable and removal were run in headless
  Chrome only (no bridge). Never run: anything against a real bridge (`/fetch`, the plugin store, disk
  copies and offers are tested against fakes of the documented contract only), installing from github.com
  or gitlab.com (GitLab's raw files may lack CORS), playback started from a plugin's tab, and any
  browser other than Chrome. Without the bridge a declared host that resolves to a private address is
  reached directly (the browser's own Private Network Access checks are the only guard there). The
  `cast`/`lan` permissions are reserved only. A plugin that crashed stays stopped until restarted.
* Subtitles and the player panel (`subtitles.js`, `redraw` in `plugin-view.js`, actions on `player`): the parser, the
  limits, the API and the track bookkeeping are unit-tested. Run in headless Chrome without a bridge:
  over a playing video, the panel (also from a direct link), a track applied, moved, taken off and kept after
  `src` is set again, keys typed in the panel, a plugin that redraws itself while the user types (it gets no
  press), and the hostile-plugin check at API level 2. Never run: a track during Fix audio, turning a plugin off
  with its track on the video, two plugins' tracks at once, and any of it with the bridge attached.
  Torrent subtitles lose their cue positions and styles now that
  they go through the same parser. Only UTF-8 files read correctly, as before.
* Cast and facts (`plugins/xray`, actions on `item`): unit-tested, also in the real plugin host with faked sites and
  Mote's real search. Run in headless Chrome without a bridge, against the real sites, with five openly licensed
  titles: installing from a zip, the panel on a film's and a show's page and over a video that was still finding
  peers, at 1280 and 390 px, the panel closing on another page, the pass over that library, and the people tab.
  Also there: opening a page of a film directly, and a story shown once being hidden when the panel is opened again. Never
  run: a real library of hundreds of titles (the reading of more than 100 items is tested only with the real search
  in Node), the sites' own limits over a long pass (the waiting is tested with faked answers), two tabs at once in a
  browser (two stores over one storage are tested; two writes in the same few milliseconds can still lose one), a bridge
  carrying the requests, a playing video, a phone, a screen reader. Beyond the 100th item of exactly the same size added on one day, items are not
  found by the pass. A `back` that is an event is drawn as the browser's grey button, so the plugin uses a small button.
* Plugins and a slow database: the start waits 12 s for it (`openAtStart`, `idb.js`; a line says so after 2.5 s). One that takes
  longer leaves the page without any plugin, file list or picture until it is loaded again; a message with a button says
  that, and nothing tries again by itself. With the 3 s of before, 2 of 25 starts of headless Chrome right after another
  one was closed had no plugins; in the one that was timed, opening took 4.6 s.
* Library files (`#/settings/backup`, `libfile.js` / `libplan.js`): export, import (add and replace), undo, the old
  `mote-library.json`, damaged / non-library / newer files, a hostile picture address, drop on another screen,
  plugins in a file (consent dialog, settings, the hostile plugin's tab all "blocked"), 390 px width and keyboard
  use were run in headless Chrome only, with fixtures of 30 torrents; never on a phone, never with the bridge
  attached (so sync during an import is reasoned, not run), never with a library near the localStorage limit
  (the storage-full rollback is unit-tested only). `.mote` file handling launched from an OS was never run.
  Undo lives in memory and does not survive a reload. Up to 128 MiB of JSON is parsed in one piece: a very large
  file can exhaust a small phone's memory. Plugin `repos` are not written to the file (optional in the design).
  A plugin's settings are written only when **their settings** is ticked (off by default; the backup before a replace
  always holds them and says so). A setting marked `secret` in the manifest (text only, API level 4, `splitSettings`)
  is a password field, and is in a file only with **with keys** ticked, which goes off after each save and is never on for
  the backup; a file never fills or overwrites a key typed in here (`importSettings`, `updatePlan`), but replacing the plugin with a copy from
  another source deletes that key, and the dialog says so before; the file names the marked keys it left out
  (`left`, names only, a stranger's list when read: `keysMissing`), and the row, the dialog and then the plugin's line say
  "needs its key again" for those until one is typed in or its field is saved empty (`retype` in the record, names only).
  An update hands a key on only to the same repository, never from zip to zip, file to file or bridge copy to bridge copy (any
  paired browser may have replaced that one), and only
  while it stays marked (`carrySettings`; from another source also text that reads like a key, `unmarkedKeys`, whole words),
  in the same stored write as the new package. Every write of a plugin's record goes through `change` in `plugin-host.js`,
  one at a time. A plugin's own data (`pdata`) and the host's notes on it stay with the same
  repository; for any other source the dialog asks (**hand over what the old one stored**, off), and otherwise `store.replace`
  deletes it in the one IndexedDB transaction (`tx` in `idb.js`) that stores the new record with its settings. The old copy's
  writes are refused meanwhile. Its notes on library items stay. Tabs share the store: a record names its data by a random id (`data`; new
  on an install and a replacement without hand-over), and every read, write and delete of a plugin's data, and every write of its
  record (which also compares sha256 and source), checks the stored record in the same transaction. A mismatch is `changed`:
  that tab's copy stops until a reload. An update that keeps the data id does not stop the old copy in other tabs: it goes on with that data until reloaded
  or until its record is changed there. `onChanged` is ignored while the tab's own change of that plugin runs. Never reach `pdata` or `plugins` around `plugin-store.js`. Records from before have no id: `adopt`
  gives one at load, first tab wins, data kept. A page from before this checks nothing: it can still write into `pdata`, and write its own record
  back without the id; the new tabs then stop, and the next load goes by the mark kept with the data (the same package or
  repository keeps it, any other finds none). That lasts until the old tab is reloaded. A plugin that marks none, or
  leaves out a field that reads like a key, gets the warning on **their settings**.
  An installed plugin keeps its settings over a file's unless the user ticks otherwise, only
  settings that would change something are offered (`changedSettings`), and two library files are never one source (`sameSource`): the
  file's word for where a plugin came from proves nothing. The envelope is unchanged (`v: 2`, `f: 1`, no new part). A plugin named or labelled
  `network` or `backup` (`LATER_NAMES`) installs only from a library file or the bridge's copy (`restores`): neither proves
  it was installed before, so a stranger's file can bring one too, and the consent dialog is what stands before it.
* Plugins on your other Motes (`plugins` in a paired bridge's list, bridge 0.10.1): a stranger's claim (`checkPlugins`: the first 64
  entries, id pattern, `parseVersion`, 64 hex, each id once), kept in memory with the listing, never stored. It is a hint only:
  drawing it asks nobody; **review** reads the user's own repositories and goes through the consent dialog, which compares
  the checksum (`hintWords`) and never calls the plugin safe. `hintNow` looks again after the fetch: an id installed meanwhile stops there. A changed list redraws `#pmotes` only, never the page's forms. Never fetch a package, an address or an update from the other Mote.
  The repository a library file names (`claimedRepo`) is offered on the plugin's row, by a press with its own dialog, and never
  one on this computer or the home network, nor a ref, or a web address into a forge (a stranger's pull request is served under the owner's
  name; `borrowed` in `plugin-repo.js` warns when the user types one). Run in headless Chrome against a stand-in bridge only.
* Cache Storage: the shell is about 0.6 MB; after the first Fix audio (or converted dock file) the converter adds about 32 MB
  (`ffmpeg-core.wasm`), kept until the browser evicts it or site data is cleared. A file a deploy removes is
  deleted from the cache at the next re-check (the server answers 404).
* Bridge 0.6 install, start at login, self-update and uninstall: the decisions, entries, swap and rollback,
  signature checks and archive parsing are unit-tested; none of it has been run as a release build on any
  system (debug builds do nothing by design). Run by hand on Windows before trusting it: first start
  installs and hands off, login start, update from a signed release, `--uninstall`. Never on macOS, Linux.
  On Windows the login start may flash a console window for a moment before it restarts itself hidden.
  Headless Linux (no desktop session) has no start at login. Builds are not notarised (macOS) or
  Authenticode-signed (Windows); a release key that is lost means shipping a new key list in a build users
  install by hand.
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
* Viewing leases: only through the bridge. In-page WebTorrent (no bridge) keeps seeding a finished file while
  the page is open; stopping it after the file is done was not verified between two browsers and is not done.
  `warm`/`keep` downloads upload while they download (librqbit switches uploading per session only).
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
* A pause of a `warm`/`keep` file is answered once it holds in memory; if the index cannot be written it is
  tried again every 2 s and logged, so a bridge that stops while the disk is full can forget it.
* Stream first and "fetching now": unit-tested, and the panel run in headless Chrome against a fake bridge
  only (1280 and 390 px: rows, pause, stop all, resume all). Never run against a real bridge: holds through
  a restart, a second device's stream holding this page's queue, the peek queue waiting during a film,
  pausing a watched film and resuming it from the theater, and starved warm/keep yielding. A page cached
  from before 0.6 sends no `bg` flag, so its background resolves are not deferred. While a paused stream's
  torrent still runs for another file, an open reader keeps up to 32 MiB of it arriving. Per-file rates are
  estimated from progress. Without the bridge there is no panel; the page defers only its own peek queue.
* The player's torrent (`handles.js`, 0.7.4 bridge): a player once sat on "No peers yet" for a film the bridge was
  fetching with peers until the page was reloaded. The exact cause was not reproduced against a real bridge; the holes
  that can leave a player waiting on an object that gets no events are closed and unit-tested: `whenReady` of a torrent
  already closed waited for ever (now rejects), `connect` could hand a caller waiting on a shared connect a torrent let go
  of meanwhile, or one whose `promote` came after the bridge had deferred it (now a new one, one retry), and bridge.js'
  `destroy` of an old object removed a newer one for the same hash from the events map (`registry`). A destroyed
  torrent's `POST /t` is aborted. The theater checks four times a second, before its file is shown, that its torrent is
  not closed, deferred, replaced or dropped, and that the bridge, which lists the torrent, sent its file details within
  20 s; otherwise it opens it again (`reopenWhy`, 3 times a file). An events stream that the browser closed for good is
  opened again (1 s doubling to 30 s). A browser gives all pages of Mote together six connections to one bridge
  (HTTP/1.1), pages kept to go back to (bfcache) included, so only a page in sight, one that plays or saves, or one a phone controls
  holds the events stream (`holdsStream`); a page put aside ends its stream and long requests (`putAway`), and starts over
  when it comes back if it was reading or playing. Every request ends: after 20 s of
  silence for a read, 60 s for a write (a large answer that keeps coming is not cut off), 100 s for file details; the first
  view waits 3 s at most. A page without a stream still tells the bridge that it is there (`touch`: `GET /downloads` every 30 s,
  about once for all tabs; hidden timers run once a minute at worst): the bridge forgets a page after 90 s (`page_alive`), then
  fetches nothing for a read without a viewing lease (a save by the browser's download manager, a player outside Mote), lets
  that file be evicted and, with `--no-cache`, drops everything. A frozen tab says nothing, so a tab that handed a file to the
  download manager keeps its stream until the bridge has the whole file, or got nothing new of it for 10 minutes (`handOvers`). A tab
  the browser discarded holds nothing: such a save waits until a Mote page runs again. Six windows in sight still use all six: the next one says that the bridge did not
  answer. A paired page whose first probe (1.5 s) failed keeps looking (`createLooker`: soon, then every 15 s, each look
  waits 30 s, at once when shown or online), says so instead of offering a bridge, and switches by itself, never while
  something plays, downloads, is typed or a dialog is open, except the one of a scanned link: that waits for the bridge and goes on by itself (`mayLook`).
  A player whose torrent has no file list yet does not count as playing (`underWay`): it is opened again through the bridge.
  A torrent asked for before the first look is over waits for it, and one asked for while the page's own client starts goes
  to a bridge found meanwhile (`js/engine.js` `inPage`, `test/engine.test.js`). An unpaired page never looks. Checked headless against a
  stand-in bridge, not a real one; the wait while something plays in the page only through its unit test. The theater's reopen and the events reopen are browser-bound and were never run.
  The words: through the bridge the peers step says "still looking" after 25 s and warns at 60 s (`noPeersAfter`;
  in-page WebRTC still at 25 s), and names tcp and dht, and public trackers when the torrent holds any
  (`fallback` or `publicTrackers`); librqbit opens no uTP socket (with incoming connections on it listens on TCP only). A video that fails
  before it played says the bridge's reason (`playError`: the torrent's `err` from events, or a 1-byte read's answer;
  a full disk in plain words) and blames the format only when the bridge served bytes. Unit-tested only; never seen
  in a browser against a real bridge. A torrent in librqbit's error state is never started by librqbit's own restart
  (`unpause` deletes its resume file and checks every piece): `restart_errored` takes it out keeping its pieces (from its
  `<hash>.bitv` on disk, read before the delete, if its length is right: librqbit holds none in memory after an error,
  `resume_source`) and loads it again, paused, the next tick starting it (0.8.0). `ErrorRetry` decides when: never within
  its backoff (at once, then 30 s doubling to 10 min); the bridge by itself (a lease, warm, keep, a peek) only when that is
  cheap (a right-length `.bitv`) and the disk was not full (`classify_error`: by its words, and by this OS's own error
  number only), else it says so once in the log and waits (said again once it is seen running); any read that is not a
  peek (a player, a renderer, a download), a resume or resume all always may (`Asked::User`), even when that checks every
  piece. Within the backoff nothing is read (this runs every tick) and the user's ask is remembered (`ErrorRetry::take`)
  until one backoff period after the backoff ends, or until the torrent is seen running: a start in that window counts as
  the user's, once, but only the tick's pass for a torrent still wanted (a lease, warm, keep) makes one, so nothing
  promises it. A resume within it ends its holds (`resumed`), which makes a warm/keep file wanted; one whose load failed
  keeps them (`load_for_resume`). A client that leaves ends its request as before (axum drops the handler), so an
  aborted `POST /t` resolve registers nothing and an aborted wait for `ops` piles nothing up; only a section that has
  taken `ops` runs to its end in a task of its own (`with_ops` / `to_end` in `store/session.rs`: the lock is taken in the
  request's own future), since one dropped between a `take_out` and its load would lose the torrent's pieces. A request
  takes `ops` no other way, the read's two sections included (pinned by scans; the tick, start-up and tracker upkeep lock
  it directly). A torrent taken out whose load failed, or whose pieces could not be put back
  (then it is not loaded at all, nor dropped by a park), waits in `Store::unloaded` and is loaded again by the tick after a
  backoff that starts at that failure (`load_unloaded`, `unload_again`), its pieces put back first; a load from elsewhere
  (a play, reconcile) that fails leaves it there again (`load_waiting`). Forget and dropped data clear it. A stream of one is
  answered `503` `x-mote-status: error` at once, within the backoff with `Retry-After`, and the player says what to do
  (`bridgeReason`: free space, then play it again; within the backoff, play it again in about N s). A user's read that
  loaded it again itself (`Restart::Started`) gets `Retry-After: 3` (0.8.1, `STARTED_RETRY_S`): the next tick starts it.
  The page's player never sees it (`probeStream` asks only after the element failed, when the torrent no longer
  answers `503`); it is for other clients.
  Unit-tested: the rule over every (why, cheap, asked, time), the classifier with the real Windows, nix and std strings, the
  source choice. Against a real session (Linux in CI only): a torrent whose check failed taken out keeping the
  `.bitv` on disk and resuming from it, librqbit's `unpause` of one deleting it, one still checking taken out keeping its
  file. Never run: a real full disk, a real write error in a running bridge, the log line said once. librqbit 9.1's sample
  check counts only a piece it cannot read as broken (a hash that does not match passes with a warning), so a `.bitv` is
  never put back for data the bridge itself moved (`Resume::Discard`: a moved cache, a kept file moved back). Data changed
  in place by something else cannot be told: its pieces stay marked and are served unchecked until a full check. A read already open when the
  torrent fails may still wait.
* Keeping in step (#446, `instep.rs`, `instep_run.rs`, `js/instep.js`, `Y` in `js/app.js`): run in tests with two bridges in one process and in headless Chrome against a stand-in
  bridge, never between two real Motes, over Tailscale, beside a VPN or on Android. Locks: `nearby`, then the ledger, then the library; the switch is read under the first at every step. On the
  disk the library comes before the ledger. A browser that was behind when it changed the same item (no `seen`, or an older one) cannot clear a mark that came from
  another Mote: it is put back. A song or torrent that did not fit (`full`) is not told again until the pair is turned off and on. A library file that was lost is filled again from the other Motes (`Peer::all`), but without what never travels: names given by hand, covers, tags, trackers.
  A library that went back to an earlier state is known by its lower `rev` (`note`): one that was lost while an older bridge ran, and grew past that number since, is not, and then only the age of a tombstone
  or a list protects (`gone_here`, `list_here`), not marks. Marks cleared there and songs taken out of a list there cannot be put back.
  A device linked by two knocks has two rows until one side has read the other's list (the devices page does): only then does it show that both are one (`Nearby::join`).
  With an older Mote, and where a claim's offer of the other direction still waits for the owner, they stay two.
  A request that is held back on the way, with no later one of that pair in this run, is taken when it comes, its times moved by its age (`How::time`).
  Among three Motes, where two clocks are over 2 minutes apart, a time that is later by less than that is not passed on (`How::later`: small shifts would go round for ever): when the third changed
  the same value in between, it keeps its own until the value changes again.
* Download on another Mote (#280): the asked side is there (`wants.rs`, `want_host.rs`, `store/asked.rs`), with the cache's order for what is asked for (`cache.rs`).
  The page gives the permission and shows the requests (`js/wants.js`, `W` in `js/app.js`), only where the events carry `_wants`; run in headless Chrome against a stand-in
  bridge, never with a real one, a phone or a TV remote. The asking side is `want_ask.rs`, `js/there.js` and `TH` in `js/app.js`: offered only where this bridge says `asks` (`/state`, `remotes`) and that Mote's list `fetch`,
  drawn from that Mote's book, nothing stored; what it does not take yet is sent on while the page is open (`sendOn`, in memory only). Run on 127.0.0.1 and in headless Chrome against stand-ins, never between two real devices. The runner turns every 2 s and when a request came. Something new counts only
  once it is saved (`Host::change`); what already happened, or takes a permission away, counts at once and is saved again until it is (`Host::must`). Locks: `nearby`, then the
  book, then the index. A torrent's file details are looked for by its hash alone, and what was found is kept until the line starts or ends. Before something of the owner's
  is cleared the bridge asks at that moment whether it is watched (`clear_one`). While a watched film is not whole, what was asked for counts as `stream` (`apply_as`). It waits
  too while a download of the owner's own gets at least 1 MiB in 60 s (`HisFirst`). A disk that did not get freer, by two readings, is remembered for every request, in the book (`Stuck`). A disk that ran under `DISK_MARGIN` clears once per reading of the disk. The rules it keeps: `pick_evictions` clears the owner's torrents exactly as if nothing had been asked for, and what was asked
  for on top until the whole fits; in a torrent of the owner's only the asked files go (`Go::asked_only`), and of them only the
  pieces that lie wholly in them (`clear_lone_pieces`), so his file beside them stays whole. Whose the bytes are is kept once, per
  torrent and file, apart from the requests (`Mark` in `wants.rs`), and every sum is worked out from it: a request can end, be trimmed or be asked again
  without touching it, or its bytes would count as the owner's. A mark goes when the bytes are gone or the owner takes that file over (`taken_over`: kept, warmed,
  played, changed, or the torrent added). After a time with an older bridge, a torrent whose last use is not the one noted in
  its mark at the last save of `wants.json` is the owner's, and so is what he keeps; nothing is undone before `settle` said so. So whoever adds a torrent for a request, or moves
  the last use of a marked one, saves the book after it. Before one starts, `asked_room` may clear torrents of the owner's that are known to be watched to the
  end (`CacheItem::watched`), and nothing else of the owner's, ever. The bridge's own record of that
  is in `store/watched.rs` (`FileEntry::watched`); `CacheItem::watched` is false but where the runner asked `watched_now`. The page tells it
  (`js/watchtell.js`, `PUT /t/{hash}/watched`): that a file is watched only when this page played at least half of it (what another day or browser played it does not know)
  or the owner marked it by hand, so the library's tick says more than the bridge hears. That one is not watched is kept in localStorage (`mote:unwatched`) until the bridge
  it was meant for has taken it (a 404 counts only in the store's own words: a bare one is a token refused, perhaps by another bridge), and said again with each connection to that one, or a stale mark would stand. `/bridge` names the marks (`watched`, `marks_id` in the index);
  while the name is not known, the word waits for the next bridge of the same pairing. A new pairing token before that loses it. Played is what went no further than the clock and
  the speed allow; a lost `true` only keeps a file. The bridge takes it back by itself too, also at a piece lent
  to another Mote, and does not take it for a file that a TV (`Activity::renderers`) or a reader no page answers for has open. In doubt a file is not watched: a tab from before 0.11, a mark that came by
  a sync, an older bridge in between. A torrent counts only when every file with bytes of its own
  is watched, so the first minute of another episode or a sample keeps all of it; subtitles go along, and pictures and notes while together they are under a tenth of what was watched. Not tried with real films.
* Deferred to 0.8.1 (found by the review before 0.8.0): the reload path (`put_resume`'s rename of `<hash>.bitv.new`
  over `<hash>.bitv`) worked on NTFS in a hand run before 0.8.1, which tries it again after 50, 100, 200 and 400 ms
  (`RESUME_RETRY_MS`; 0.8.0 waited 50 ms twice). On a volume without POSIX rename semantics (exFAT, some shares) it may
  leave a torrent out of the session for 30 s. A tracker upkeep pass holds `ops` for its
  whole length (a keep copy across volumes no longer does from 0.8.1, "Keep moves" above).
