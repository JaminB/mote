# Mote bridge HTTP API

For whoever writes the page against the bridge. Everything here is what the code in
`bridge/src/api.rs`, `bridge/src/store/`, `bridge/src/library.rs` and the plugin modules
(`netguard.rs`, `fetch.rs`, `ssdp.rs`, `tickets.rs`, `plugins.rs`) and other bridges
(`share.rs`, `remotes.rs`) does today.

## Pairing and access

The bridge prints and opens `<site>/#b=<port>.<token>`. Every route is
`http://127.0.0.1:<port>/<token>/...`.

The pairing is remembered (0.6): `<data>/pairing.json` holds the port and the token, owner-only. The
token is per install, not per run: every start reuses it, and the saved port when that port is free
(otherwise a new port with the same token; the page then pairs again from the printed or opened link).
A bridge started at login (`--autostart`) opens nothing and prints no link, since the link outlives the
run and its output may be kept in a log. A second copy started by hand while one runs
opens the running bridge's link and exits. `POST /pairing/rotate` makes a new token.

- Wrong or missing token: `404` with an empty body.
- `Host` must be `127.0.0.1:<port>` or `localhost:<port>` (with `--lan`, also `<IPv4>:<port>`). Otherwise `403`.
- `Origin`, when present, must be the site or, since 0.10.1, its second built-in address (`MOTE_SITE_ALSO`; none with
  `--site`), compared whole: scheme, host and port (with `--lan`, also `http://<IPv4>:<site port>`). Otherwise `403`.
- CORS names the origin that asked, never `*`, with `Vary: Origin`; it allows `GET, POST, PUT, DELETE`, request headers `Range, Content-Type`, and exposes
  `Content-Range, Content-Length, Accept-Ranges`. Preflights are answered.
- Any request that passes the guard counts as "the page is in touch" (see the dead-man switch below).
- One route has no token and no `Origin` check: `GET`/`HEAD /s/{ticket}/{name}`, for a media
  renderer on the LAN. See [Stream tickets](#stream-tickets).
- One listener beside the API gives the port and token to a page of https://mote.watch in a browser of the same user on
  this computer (0.10.2, Windows and Linux). See [The door](#the-door-post-hello).
- A second listener, off by default, serves other bridges; it has its own eight routes and its own
  rules, and a UDP responder that lets bridges on the same home network find this one. See
  [Other bridges](#other-bridges) and [Bridges nearby](#bridges-nearby).
- librqbit itself listens for BitTorrent peers only when the owner turns incoming connections on
  (0.8.0, off by default): no HTTP there. See [Incoming connections](#incoming-connections).

A request whose client leaves (an abort) is ended, and does nothing more, unless it already
began changing the bridge's torrents (the part under the bridge's one lock): that part runs to its
end. So an aborted `POST /t` that was still resolving adds nothing.

Errors other than the guard are `text/plain` messages with these codes (the plugin routes,
[below](#plugin-support), answer JSON `{"error": "..."}` instead):

| Code | Meaning |
| --- | --- |
| 400 | Bad info-hash, bad body, bad query, unsafe file names in the torrent, bad library id |
| 404 | Unknown torrent or file index; file is not kept (for `/kept`); no stored library document |
| 409 | Conflict: cache off (`--no-cache`), warm larger than the cache limit, torrent being read, kept files need an explicit choice, library sync unavailable |
| 413 | `POST /library` body over 16 MiB (axum's plain-text message) |
| 416 | Range not satisfiable (`Content-Range: bytes */<len>`) |
| 500 | Internal error (disk, librqbit) |
| 503 | Background work that waits (`POST /t?bg=1`, `?peek=1`, see Stream first); from 0.7.4 also a stream of a torrent librqbit stopped with an error (`x-mote-status: error`, see `GET /t/{hash}/{i}`); from 0.8.0 also a read over the bridge's cap of open reads (`x-mote-status: busy`) |
| 504 | No metadata from peers within 60 s |

`{hash}` is the 40-character hex info-hash (any case accepted; responses are lowercase).
`{i}` is the file index in the torrent's file list.

## Modes

Every file has one mode. The default is `stream`.

| Mode | Fetches | Where it lives | Evicted |
| --- | --- | --- | --- |
| `stream` | Only while it is watched: a page's [viewing lease](#put-tokenviewing) lists it, or (for pages without a lease) it has open readers, or had one in the last 30 s, while a page is in touch and no lease holds it idle. Peek reads (`?peek=1`) never count. Pieces already fetched stay in the cache. | cache dir | yes, least recently used first |
| `warm` | The whole file, in the background, even with no page connected. The torrent pauses when done. | cache dir | yes, once complete (never while warming) |
| `keep` | The whole file, even with no page connected. When complete, the file is moved to the keep dir under its real name (from 0.8.0 all of a torrent's finished keep files at once, its other data checked only by a sample: see `PUT …/mode`). | keep dir | never |

A torrent runs (is connected to peers) only while it has something to fetch, while a peek read of it
is open and part of it is missing, for 30 s after the page opened it (so playback starts fast), or,
last of all, while a page shows a title whose play would read one of its files (a lease's `next`, 0.8.0:
see [`PUT /viewing`](#put-tokenviewing)); otherwise it is paused, with `--no-cache` too. Uploading (setting `upload`) happens only while a
torrent runs: never after the watched file is complete, never for a finished `warm`/`keep` file. librqbit
cannot switch uploading per torrent, so a `warm`/`keep` download uploads while it downloads.

**Stream first** (0.6, `downloads.rs`). While a watched file is incomplete (`streamFirst`, held 10 s
after the last such moment), the bridge resolves no background magnet (`POST /t?bg=1` answers `503`) and
serves no peek of missing data (`?peek=1` answers `503`). While such a stream also waits on peers on two
ticks in a row (about 4 s, `starved`), `warm`/`keep` files step aside: a `warm`/`keep` torrent elsewhere
pauses and such files inside the watched torrent are deselected, until 60 s after the stream last waited.
A file the user paused ([fetching now](#what-is-fetching-now)) is not fetched: a paused watched file
(`stopped`) not at all until it is resumed or watched afresh; a paused `warm`/`keep` file (`parked`) only
while it is watched.

The magnet (with trackers) of every torrent the bridge has seen is kept in the index until
the torrent is forgotten (`DELETE` without `scope=cache`). Eviction and `scope=cache` never
remove it.

## Routes

### `POST /{token}/t`

From 0.11 a magnet may say `&x.mote=all`: nothing was left out of its trackers, as the page takes it of a link from the user, and another Mote of one it was told so. Of a plugin's link the page never says it: a plugin often puts public trackers on a bare id. Only then, with the bytes or the address of a
`.torrent`, or when the owner vouches for it, may its music ever be shared over a network (**Sharing** under Networks). `&x.mote=part`, from another Mote, says that some are held back or that it cannot tell, and that stays.

Body: a magnet link, an `http(s)://` URL of a `.torrent`, or raw `.torrent` bytes.

`?bg=1` (0.6): a background resolve (the page's peek queue). For a magnet whose metadata the bridge does
not have yet it answers `503` `a stream is playing` while a stream is incomplete, or `503` `stopped` after
stop all; one already in flight ends with the same `503` when a stream starts or everything is stopped, also when
its metadata had just arrived. Without `bg` a resolve is
never deferred; only stop all cancels it (`409` `stopped`). Stored metadata and `.torrent` bytes or URLs
are never refused.

Returns the metadata (same shape as before, plus `magnet` and, from 0.7.3, `original`). If the
bridge already knows the torrent (in the index), no peers are needed for metadata, even after
eviction. `magnet` carries only the shareable trackers (see **Shareable** below), and from 0.11 at its end `&x.mote=all`, or `&x.mote=part` when others are held back or the bridge cannot tell whether there are any, never which; `original` and
`announce` carry every stored tracker as given, for the owner's page only.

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

**Trackers.** Every tracker the bridge hands to librqbit, from a magnet, a `.torrent` (uploaded or
downloaded) or the stored index, is checked first, with the same address rules as
[`POST /fetch`](#outbound-fetch-post-tokenfetch). A tracker is used only if: its scheme is `http`,
`https` or `udp` (the only ones librqbit announces to; `ws`/`wss` are not); it has no
credentials; it has a port (udp needs one; http/https ports on the refused-port list are not
used); its host is a public IP literal or a dotted name that is not `localhost` or `*.localhost`
(single labels such as `nas` and numeric spellings such as `udp://2130706433:6969` are not used);
and every address the name resolves to is public and not this machine. Names are resolved
concurrently, all within 3 s per add, so adding a torrent is never held up longer than that.

The check decides only what librqbit is handed in the current run (fail closed: for a magnet not
even while it fetches metadata). It never changes what is stored (0.7.3): every tracker as given,
up to 32 per torrent and 512 bytes each, is kept in the index and in the `announce`/`original` the
bridge returns to the owner's page, whether it was refused (its form, a private or own address) or its name did not
answer in time (at a start at login the network or a VPN may not be up yet). Before 0.7.3 a
refused tracker, and one whose name did not resolve within the deadline, was dropped from the
index for good. The bridge prints one line with the counts; the page gets no error.

A load (playing, warm, keep, a start-up resume) never waits for a name under the lock every route
shares: it gives librqbit only what this run already knows. A request that waits for the load (a
stream, a mode change, a resume, and resume all for every torrent it loads, together in one pass)
first checks, before that lock and within one 3 s deadline in all, what the load would not know yet (after a start with no network, its trackers until the next pass);
anything still left goes to a background check, which loads the torrent again once it is paused. A tracker not usable now is checked again later: at the next add of the
torrent, at that background check after a load, and at the passes below. One found usable stays
usable for the rest of the run unless a later check finds a private address. Trackers waiting for a
check are checked in lists of 32 (the cap of one decision), at most 512 a pass (as many names as one
resolution pass looks up), in the order they were asked; any past 512 are checked in the pass that
follows at once (0.8.0; before, a check of more than 32 at once left the rest unchecked until a later
load asked them again, and a load with 26 or more unchecked trackers of its own could miss the fallback).
A check that finds a refused name merely silent keeps the refusal, and the check of every stored
tracker records nothing for a name its pass did not look up (0.8.0; before, both were recorded as
silent, so a handle holding a refused tracker could stop being loaded again for it).

Over the 32, trackers whose form librqbit could ever use (the rules above, before any lookup) take
the places first, in the order given; the others fill what is left. A usable tracker is never
dropped for one that will never be.

Stored trackers are never replaced by a shorter list: an add of a torrent the bridge already
knows (a magnet with fewer trackers, an info-hash only, a `.torrent`) adds its new trackers after
the stored ones, without duplicates, up to the 32.

**Public trackers** (0.7.3 as the fallback; the union from 0.8.0). A torrent that is not private
is announced to its own usable trackers and, beside them, to the first 12 usable trackers of a
public list (`trackers::PUBLIC_PER_TORRENT`, in the list's order, one that is another spelling
of its own left out, at most 8 of them from the maintained list below, `trackers::FETCHED_PER_TORRENT`): at most 32 of its own and 12 public. Up to 0.7.5 the public list was given
only to a torrent with no usable tracker of its own (none stored, as for a plugin's hash-and-name
magnet, or none usable in this run), and only then does it still hold public ones alone. The list
(`trackers::public_list`) is the UDP entries of the page's `KNOWN_TRACKERS` in its order, less four
whose names no longer resolve (from 0.7.4: `tracker.openbittorrent.com`, `tracker.tiny-vps.com`,
`tracker.moeking.me` and `opentracker.i2p.rocks`, `trackers::FALLBACK_SKIPPED`; each only cost a
lookup that ran to the deadline) (`trackers::FALLBACK`, a test keeps them tied), then, from 0.8.0,
six more over UDP (`trackers::PUBLIC_MORE`): `tracker.qu.ax:6969`, `tracker-udp.gbitt.info:80`,
`tracker.dler.org:6969`, `tracker.bittor.pw:1337`, `tracker.theoks.net:6969` and
`tracker.tryhackx.org:6969`. The list is UDP only (a test keeps it so): the bridge adds no http or
https tracker by its own choice (see "Limit, in plain words"). They were taken from public
tracker lists as published on 2026-12-24; whether each answers is not known in advance. Each is
checked like any other tracker, so one whose name does not resolve or answers a private address is
left out, and one that never answers costs librqbit an announce retried in the background.

**The maintained list** (0.8.0, `tracklist.rs`, the setting `trackerList`, on by default). After the
built-in entries the public list holds those of a list fetched once a day from one fixed address,
`https://raw.githubusercontent.com/ngosang/trackerslist/master/trackers_best.txt`, on that host only
(https; every redirect checked against it before anything is resolved; addresses resolved once, checked
public and the connection pinned to them, as for `/fetch`; no cookies, credentials or proxy; 64 KiB;
30 s in all and 15 s without a byte; `If-None-Match` with the last good list's ETag, and a `304`
keeps the list). This is the one request the bridge makes that nobody asked for: it tells GitHub's
raw host this machine's address (a VPN's, if one is up), the time and the User-Agent
`Mozilla/5.0 (compatible; mote-bridge)`, and nothing else (no identifier, nothing about the library).
Never in a temporary run (`--no-cache`), never while the setting is off. When: not sooner than a
minute (plus up to a minute) after start, then a day (plus up to an hour, drawn once per run) after
the last `200` or `304`, which the file keeps, so restarts add no request; after a failure 15 minutes,
then 1 hour, 4 hours, then a day after the last try; a failure keeps the last good list.

Of the file, at most 20 entries are kept, in its order (`tracklist::parse_list`): a line of at
most 256 printable ASCII bytes, `udp://` only (an http, https or websocket entry is skipped:
librqbit's HTTP tracker client follows redirects unchecked, so a list from elsewhere must not
point announces anywhere), a name and never an address literal, an explicit port the fetch allows
(not 53, 123, 25 and the rest of `netguard`'s refused ports, for udp too), the shareable form
(below), one entry per host. At most 400 lines are read; a file over 64 KiB, not UTF-8 or with
no entry is refused whole. An entry is used only once it has been on the list for 20 hours (one
that leaves and comes back starts again), so a change reverted within a day reaches no bridge.
The list is then the built-in entries, then the fetched ones in use that are not among them, 32 at
most; a torrent's 12 public places go to the first usable ones in that order, at most 8 of them
fetched, so while the built-in entries answer the fetched ones only fill the places of those that
do not. Each is checked like any other tracker before librqbit gets it, is never given to a private
torrent, never replaces a tracker of the torrent's own, and is never stored with a torrent, put in
a magnet or shared. A new list reloads no torrent that already holds public trackers (it holds some
of the list, as above). Turned off (`PUT /settings`), the fetched entries leave the list at once
(a torrent already loaded keeps announcing to them until it is next loaded) and nothing is
fetched; `trackers.json` stays, so every URL it ever held is still known as public. The log says
`Trackers: public list updated (N entries; new: <hosts>; …)` and
`Trackers: public list not fetched (<why>); trying again in N min` (host names only, never the
ETag); a `304` says nothing.

Supply chain, in plain words. Whoever writes the list (that repository's maintainers, anyone who
takes it over, or GitHub's raw host) can, a day after an edit, on every bridge with the setting on
and with no action by its user (unlike a tracker in a magnet the user added):
- have the public torrents it loads announced to at most 8 hosts of their choosing per torrent,
  which learn this address, the info-hash and progress, and can answer with any peer addresses
  (librqbit connects to them, LAN ones included, as for any tracker);
- point those names anywhere later: whoever writes the list also controls DNS for the names on it,
  and librqbit resolves a tracker's name again on every announce with nothing pinned (see "Limit,
  in plain words"). A name that answered public addresses when the bridge checked it can then
  answer a LAN address, and the bridge sends UDP announce packets (BitTorrent's fixed connect
  packet, then announces) to that address and port for every non-private torrent holding it, until
  the next start checks the name again.

What limits it: the 20-hour rule; udp only, so no http redirects and a fixed payload the list cannot
shape; the refused ports (no DNS, NTP, SNMP and the like); names only; 8 a torrent; and the switch,
which drops the list's entries at once (a torrent already loaded keeps them until it is next loaded).

Never for a private torrent (`private=1` in its info dict, BEP 27: librqbit keeps it off the DHT,
and the public list would give its info-hash and this machine's address to public trackers), by
any path: a load, a reload, an add, resume all. For a magnet still fetching its metadata only when
it carries no trackers at all (one with trackers of its own, even all refused, may be private).
Public trackers are never stored with a torrent, never in `magnet`, `original` or `announce`, and never in a
shared list: a torrent whose index is rebuilt from what librqbit holds stores none of them (every
URL ever on the list, the skipped ones, `PUBLIC_MORE` and every URL the maintained list held that
`trackers.json` remembers, 500 at most, included), unless it is private: a
private torrent is never given one, so every tracker its handle holds is its own.

A request that waits for a load (a stream, a mode change, a resume, resume all, an add) waits for
the public list only when the torrent has no usable tracker of its own and no public one is known
usable yet (`Seen::must_wait_for_public`, 0.8.0): otherwise it would get nothing at all. Every other
public name a load lacks is checked in the background, so a play of a torrent with a tracker of its
own never waits for a public name that does not answer. With no torrent stored, the list is checked
in the background soon after start-up.

When an existing torrent gains them: librqbit restores a torrent with the trackers it had, and a
torrent loaded before 0.8.0 holds none of the public ones. That alone never reloads it (a reload
checks a sample of its pieces), so the first 0.8.0 start reloads no torrent that 0.7.5 would not,
except one holding nothing that may still work when a newly added list entry is the only usable
tracker (by the background check: at most 4 per pass, its piece bitfield kept).
A torrent that was loaded again for another reason, added again or dropped and added gets them at
that load. One that ran in this run and was then paused, holding none of the public ones a load
would give, is loaded again once with them (its first pause wakes nothing for that alone; a later
pause in this run may), by the background check like any other reload (paused,
nobody reading it, its info dict on disk and whole, at most 4 per pass); afterwards it holds some
of the list, so it is not loaded again for them, whichever 12 a later load would give. A running
torrent gets them at its next load. A temporary run (`--no-cache`) has no background check: there a
torrent gets public trackers only when a request waits for them (above).

Going back to a 0.8 bridge after 0.9: it sets aside a `settings.json` that holds `fromMotes` (written only when it
is on) and starts with the default settings, as below; turn `fromMotes` off before going back. The same goes for
`meet` and a bridge before 0.10, and for `sharePlugins` and one before 0.10.1. From 0.11.4 on the file always holds `fromMotes`, so a 0.8
bridge always sets it aside.
A bridge before 0.11 does not know the [stop](#the-gate): it leaves `gate.json` alone, and its torrents run as soon as it starts.

Going back to a 0.7.x bridge after 0.8.0: librqbit restores each torrent with the trackers it
held, public ones included, and the older bridge has no reason to reload it, so it keeps announcing
to them until it is next loaded again. If that bridge also rebuilds its index from such a torrent, it
does not know the six new entries, nor the maintained list's, as public and stores them as the torrent's own.
It also sets aside a `settings.json` that holds `trackerList`, `incoming` or `peerPort` (fields it
does not know) and starts with the default settings, so incoming connections are then simply off; the
bridge writes each only once it differs from its default (`trackerList` off, `incoming` on, `peerPort`
set), so the file of a bridge where nobody changed them stays readable. The default settings include the
default cache limit (20 GB), so a limit set higher from the page goes with the file and the older bridge
evicts cached data above 20 GB (kept files are never evicted): set `incoming`, `peerPort` and
`trackerList` back to their defaults (or start the older bridge with `--cache-limit`) before going back.
A bridge with stream health writes `health` into `settings.json` only when it is off; a 0.8.0 or older bridge
does not know that field and sets the whole file aside the same way, so turn **stream health** back on before going
back. An older release started plainly never replaces an installed 0.8.0 (never a downgrade: it starts the
installed one instead). Quit the bridge, then run a 0.8.0 copy from another folder (the downloaded file)
with `--uninstall`, which removes the installed program and its start-at-login entry; or run the
installed one with `--uninstall`, which on Windows cannot delete itself: it removes the start-at-login
entry and names the folder (`%LOCALAPPDATA%\Programs\mote`) to delete by hand once it has quit. The older
release started plainly then installs itself. Started with `--no-install` it runs from where it is and
leaves 0.8.0 installed (still started at login if that is on).

`GET /state` says `"fallback": true` when the loaded torrent holds only public-list trackers that
are not its own (this run's list or an earlier one's, the skipped names included: librqbit restores
a torrent at start-up with what it was given last time), and `"publicTrackers": true` (0.8.0) when
it holds at least one. Both are read off the loaded torrent: `false` when it is not loaded, and a
stored tracker of its own that is another spelling of a public one counts as its own.

**Shareable** (0.7.3). What leaves the owner (a guest's or a nearby bridge's list, and the
`magnet` field of every answer) carries only trackers that pass the rules of form above and say
nothing private: no control character, no query, no fragment, a path of nothing, `/`, `/announce`
or `/announce.php`, no name under `.local`, `.lan`, `.home`, `.home.arpa`, `.internal`,
`.localdomain`, `.corp` or `.intranet`, and no label anywhere in the host that looks like a key
(12 or more letters and digits, all hex, or letters and digits mixed and either 16 or more long,
with 2 or more runs of digits, or a digit in every 3 characters or more; a word with a number in
it, such as `ipv4announce`, passes) (`netguard::tracker_shareable`; the page's `shareTrackers`
decides the same, and both are tested against one table, `bridge/testdata/shareable-trackers.json`). A private tracker's passkey (in the path or the
query), credentials, private or local addresses and local names stay in `original`, which only the owner's page gets
(`POST /t`, `GET /state` and the routes that answer a torrent as `/state` does). A passkey as a subdomain is caught only by
that guess at its shape: a key of 12 to 15 letters and digits with a single short run of digits looks
like a name and is shared (8-16% of random keys of 12 to 15 characters). That is the price of not refusing
real public trackers: with no list of private trackers, a label can only be judged by its shape. A name that
resolves to a private address is not known without a lookup, so it can be shared; it is never used.

`?trackers=1` (0.7.3): the body is a magnet of a torrent the index already holds (`404` otherwise,
`400` for anything but a magnet). Its trackers are checked and added after the stored ones as above;
nothing is loaded, started or fetched from peers. The answer is the same shape as above. The page
uses it to give back trackers a bridge before 0.7.3 dropped, from its own library.

At every start-up the stored trackers of every torrent are checked again (one resolution pass,
same 3 s deadline). A pass in which not one name resolves is tried again after 15 s, then 30 s,
doubling up to every 5 minutes, until the network answers. Then every 30 minutes, while some name
did not answer or was refused for where it points (a captive portal or a DNS answer at start-up
may give a private address; a tracker refused for its form is never asked again), every stored
tracker is checked again.

librqbit cannot change a loaded torrent's trackers, and taking one out to load it again deletes its
piece bitfield with the handle. The bridge puts the bitfield back first, so only a sample of the pieces
is checked again (up to 0.7.4 every piece on disk was). From 0.7.4 a handle is
loaded again only for a real reason (`trackers::Held::need`; where and when, `trackers::action`): it
holds a tracker this run refused (a private or own address), or it lacks a tracker this run found
usable (public ones count only when nothing it holds may still work, or once after it ran, see
**Public trackers**). A tracker that was merely
silent or not checked in this run is no reason: a start-up lookup that ran to the deadline for one
name no longer reloads (and checks again) every torrent that has it. At start-up only a torrent
librqbit restored running (after a hard kill; also while it still checks its data before it runs)
with a refused tracker is reloaded; a paused one with a
refused tracker is reloaded just before it next starts (a lease, warm or keep), and the background
check reloads paused, unread torrents with a gain, at most 4 per pass (another pass follows 2 min
later while some are left). A running one is reloaded when it is next paused. From 0.7.5 a stream
that starts a paused torrent holding a refused tracker reloads it first, unless another read holds the
handle (it is running for that read already), and a torrent in `error` holding a refused tracker is
loaded again instead of started, and left as it is while another read holds it. From 0.8.0 every
torrent in `error` is loaded again rather than started (see `state` under `GET /state`), which gives
it this run's trackers, whoever else reads it (a read of a torrent in `error` gets no more bytes).

Consequences: a private tracker on your own LAN (or on this machine) is never used by the bridge.
There is no switch for it.

Limit, in plain words: the check happens when the tracker is added, at each start-up and at the
later passes above; a tracker found usable stays usable for the rest of the run. librqbit
resolves the name again on every announce and offers no way to pin the address or supply a
resolver, so a tracker name whose DNS answers with a public address when checked and with a
local one later (DNS rebinding) still makes the bridge announce to that local address until the
next start-up. For the same reason a torrent restored by librqbit after a hard kill may announce
once with its old trackers before the start-up check drops it. Peers that trackers, the DHT or
other peers report are not filtered: the bridge may open BitTorrent connections to private
addresses they name. librqbit's HTTP tracker client sets no timeout and follows up to 10 redirects
to any address without a check, so an `http`/`https` tracker of a torrent's own can send the
announce to a local address, and one that never answers holds a connection while the torrent runs.
The bridge cannot change that; its own public list is UDP only, so it adds no such tracker.

An `http(s)://` `.torrent` URL is now downloaded under the `/fetch` rules (public addresses only,
redirects checked, at most 8 MiB, 30 s) instead of by librqbit: a URL on the LAN or this machine
is refused with `400` and the `/fetch` block message. While [the gate](#the-gate) is closed it is not asked for (`504`).

### `GET /{token}/state`

The cache and every known torrent. This is how the page lists cached and kept content after
a restart (of the page or of the bridge).

```json
{
  "cache": {
    "dir": "C:\\Users\\a\\AppData\\Local\\Mote\\Cache",
    "used": 129302391,
    "limit": 20000000000,
    "persistent": true,
    "free": 61200000000
  },
  "keepDir": "C:\\Users\\a\\Downloads\\Mote",
  "keepFree": 61200000000,
  "keepSameVolume": true,
  "torrents": [
    {
      "infoHash": "08ada5a7a6183aae1e09d831df6748d566095a10",
      "name": "Sintel",
      "magnet": "magnet:?xt=urn:btih:08ada5a7…&dn=Sintel&tr=…",
      "original": "magnet:?xt=urn:btih:08ada5a7…&dn=Sintel&tr=…",
      "fallback": false,
      "publicTrackers": true,
      "fromMotes": { "attached": false, "pieces": 0, "bytes": 0 },
      "lastUsed": 1797616425,
      "added": 1797616100,
      "cached": true,
      "state": "paused",
      "files": [
        { "path": "Sintel/Sintel.mp4", "length": 129241752, "mode": "warm",
          "have": 129241752, "complete": true, "localPath": null, "copying": false },
        { "path": "Sintel/poster.jpg", "length": 46115, "mode": "keep",
          "have": 46115, "complete": true,
          "localPath": "C:\\Users\\a\\Downloads\\Mote\\Sintel\\poster.jpg", "copying": false }
      ]
    }
  ],
  "library": { "available": true, "rev": 42, "items": 118, "attachments": 97,
               "tombstones": 6, "bytes": 1840221 },
  "plugins": { "available": true, "count": 2 },
  "fetch": true,
  "lan": { "discover": true, "tickets": false },
  "share": { "available": true, "on": false, "port": null, "links": 0 },
  "remotes": { "available": true, "count": 1 },
  "nearby": { "available": true, "asking": 0 }
}
```

- `asked` (0.11), per torrent: the names of the Motes that something here was fetched for, else `null`. Per file: `true` while it is `warm` only for
  such a request, so the cache may clear it before it is whole ([Downloading for another Mote](#downloading-for-another-mote-011)).
- `plugins`, `fetch`, `lan` (added with plugin support; older bridges lack them, so treat a
  missing key as "not supported"): `"plugins": { "available": true, "count": 3 }` (see
  [Plugin packages](#plugin-packages)), `"fetch": true`, `"lan": { "discover": true, "tickets":
  false }` (`tickets` is `true` only when the bridge runs with `--lan`).
- `share`, `remotes` (added in 0.6.0; missing on older bridges): see [Other bridges](#other-bridges). `remotes.asks` (0.11) is `true`: this bridge has the routes to ask another one to download.
- `nearby` (added in 0.7.0; missing on older bridges): `asking` is how many bridges wait for the
  owner's answer. See [Bridges nearby](#bridges-nearby).
  `share.port` is the port the share listener is on, `null` when it is off.
- `library`: see [Library sync](#library-sync). `items`: live main documents (info-hash and
  singleton ids); `attachments`: live attachment documents; `tombstones`: deleted documents of
  either kind still remembered; `bytes`: size of `library.json` on disk (0 before the first
  save). With `available: false` every number is 0.
- `used`: verified bytes in the cache directory (kept files not included). `limit` is `null`
  and `keepDir` is `null` with `--no-cache`.
- `cache.free`, `keepFree` (0.9.1): bytes free to the user the bridge runs as, on the disk of the
  cache directory and on the keep directory's (while that is not made yet, on the disk it would be
  made on). `keepSameVolume`: both directories are on one volume, so a kept file is the cached one
  moved and needs no room of its own. (On Linux, two bind mounts of one volume read as `true`, though a
  file cannot be moved between them and is copied.) A directory that is there but leads nowhere (a
  junction or link whose disk is gone) is unknown. `null`, or missing on older bridges, means unknown:
  do not check.
  They are read in the background, at most every 15 s while a page asks for `/state` or listens to
  `/events`, and an answer never waits for a disk: it has what the last read found, and `null` before
  the first read, when the disk could not be read, when that read began 90 s ago or more, and with
  `--no-cache`.
- `state`: `unloaded` (no data loaded, e.g. after eviction), `checking` (librqbit is verifying
  data on disk), `paused`, `live` (connected to peers), `error` (librqbit stopped it: a write that
  failed, a disk that was full). From 0.7.4 a torrent in `error` is started again while something
  wants it to run (a lease, a stream, warm or keep): the first time at once, then no sooner than 30 s
  after the last try, doubling up to 10 min (forgotten after 20 min without one). Before 0.7.4 it stayed
  in `error` until the bridge restarted. In 0.7.4 and 0.7.5 librqbit checked all its data again on each
  such start. From 0.8.0 it is loaded again from the pieces it had verified (its resume file, if its
  length is right), so only a sample is checked; it shows `checking`, then `paused`, and the next pass
  starts it. The bridge does that by itself (a lease, warm or keep) only when such a resume file is
  there and the error was not a full disk (or quota); otherwise it stays in `error` until the user plays
  a file of it (`GET /t/{hash}/{i}`), resumes it (`POST …/resume`) or resumes all, which start it again
  even when every piece is then checked. Any read that is not a peek counts as the user's (a player, a
  LAN renderer, `?dl=1`); a peek counts as the bridge's own. The backoff applies to the user's asks too,
  but one made within it is remembered for a while: if something still wants the torrent to run (a
  lease, warm or keep) when the bridge's own pass comes after the backoff, within one more backoff
  period, that pass starts it as the user asked (even after a full disk, or with no usable resume
  file), once. Nothing promises that start: a stream-only file whose player was closed is wanted by
  nothing, and the ask lapses (also once the torrent is seen running). A resume of a `warm`/`keep` file
  of one within its backoff ends the hold and answers as usual, so the file is wanted and the start
  follows; a resume whose restart failed answers the error and keeps the hold. A torrent
  whose reload failed is loaded again by the bridge after 30 s, doubling to 10 min. What survives a
  bridge restart: the verified pieces on disk; the backoff and a remembered ask are memory only.
- `have`: verified bytes of the file on disk, the bytes of its pieces in librqbit's piece bitfield (0.8.0: never librqbit's own per-file counter, which can count a piece twice). `complete`: `have >= length`, so every piece of the file is verified.
- `localPath`: only for kept files that exist; for display only. The page can never send a path.
- `cached`: the cache directory may hold data for this torrent.
- `fallback` (0.7.3): the loaded torrent holds only public-list trackers that are not its own (see
  **Public trackers** under `POST /t`), since none of its own was usable. `false` when it is not loaded
  (0.8.0; before, it said what a load earlier in this run was planned with).
- `publicTrackers` (0.8.0): the loaded torrent holds at least one public-list tracker that is not its
  own (beside its own, or only those). `false` when it is not loaded, and for a private torrent
  unless an older bridge rebuilt its stored list from a handle holding public trackers.
- `fromMotes` (0.9): `{"attached": bool, "pieces": N, "bytes": N, "used": N, "of": N, "why": word or null}`. `attached`:
  whether a paired bridge that lends holds a piece of it now. `pieces`, `bytes`: what this run took from such bridges.
  `used` and `of` (0.10): of the bytes the torrent took from everybody since it last started (`of`), those that came
  from such bridges (`used`); both 0 while not `attached` or not running. `why` (0.10): why it is not played from another
  bridge, or `null` when it is, when that is still being asked, and when no bridge's list names the torrent (but see `no-list`):

  | `why` | Meaning |
  | --- | --- |
  | `private` | the torrent is private: never |
  | `not-allowed` | one has it, and none that has it allowed this one to play from it (also a library linked with a share link); or the one that did refuses now, and refuses its list too or no longer says there that this bridge may play |
  | `old-bridge` | the same, and every one that has it is from before 0.10 |
  | `off-here` | one allows it, and `fromMotes` is off here |
  | `too-big` (0.11.2) | one allows it, and the torrent cannot be lent for its size: pieces over 64 MiB (16 MiB before 0.11.3), or over what those that allow it say they lend (16 MiB for a bridge from before 0.11.3), or more pieces than a peer's bitfield holds. Nobody is asked for it. From 0.11.3 also when the way to the one that has it turned out too slow for pieces of that size; only for a torrent that was played (or kept, or resumed) meanwhile |
  | `unreachable` | one allows it, and does not answer (or failed too often) |
  | `not-held` | one allows it and answered, and holds no piece of it; or it refuses it after it held some, and its list, read again since, still allows it |
  | `no-list` (0.10.1) | no list names it, and that of a paired bridge could not be had in this run, so nobody can say whether that one has it; only for a torrent that was played (or kept, or resumed) meanwhile |

  The first that fits, in that order, over all bridges whose list names it. A page may know `not-here` too; this bridge
  never sends it (there is no system any more where it cannot). A page must take a word it does not know as `null`.
  Numbers and words only, never which bridge (see "Playing from a pair"). A bridge that sends `used` counts its lenders
  in no number of peers (`peers` here, in `/events` and in `/bridge`); one before 0.10 counts them as one peer.

### `GET /{token}/t/{hash}/{i}`

File bytes. Same as before: `Range` (`bytes=a-b`, `a-`, `-n`; first range only) gives `206`
with `Content-Range`; `?dl=1` adds `Content-Disposition: attachment`. `Cache-Control: no-store`,
`X-Content-Type-Options: nosniff`.
`Content-Type` is a media type by extension, never HTML or SVG.

- A kept file is read straight from the keep directory: no torrent, no peers.
- Otherwise the torrent is loaded if needed (from stored metadata, no peers needed), the
  file is selected, and the torrent is resumed if any requested piece is missing. Reads wait
  for missing pieces.
- A torrent librqbit stopped with an error (0.7.4) is never waited on: the answer is at once `503`
  with `x-mote-status: error` (an exposed header) and a `text/plain` body `torrent error: <librqbit's
  text>`, e.g. a disk that was full. The request counts as the user wanting the torrent to run, so it is
  started again if its backoff allows (see `state` under `GET /state`; a peek counts as the bridge's own);
  asking again later may then succeed. Within the backoff (0.8.0) a read that is not a peek also gets
  `Retry-After: <seconds>` (an exposed header, at least 1): asking again sooner changes nothing; asking
  then may start it. The bridge starts it by itself then only if something still wants it to run (see
  `state` under `GET /state`). A read that is not a peek and that started it again gets `Retry-After: 3`
  (0.8.1): it is loaded again paused and the next tick (every 2 s) starts it. Only a client that reads
  that answer sees it: the page's player does not today (it reads `Retry-After` only from its own
  second request after the element failed, and by then the torrent is loaded and answers no `503`). A peek never gets it. A read that waited for another
  request's work on the torrent and found the file kept meanwhile is read from the keep directory. From 0.8.0 a stream that would reload a paused torrent holding a
  refused tracker, and whose load fails, is answered with that error instead of reading the old handle.
  A read already open when the torrent fails may wait for pieces that do not come; the page's player
  loads it again, and that request gets the `503`.
- At most 24 reads through librqbit are open at once (players and LAN renderers), and apart from them
  8 peeks (`?peek=1`), since librqbit holds one of its blocking permits for each open read and needs the
  rest to write pieces (0.8.0). One more is answered at once `503` with `x-mote-status: busy` and a
  `text/plain` body `too many streams open (at most 24); close a player and try again` (for a peek
  `too many peek reads open (at most 8); try again later`); nothing is loaded or started for it. A kept file takes no slot.
- A read that has waited 10 minutes for data without a single byte, for a file no live
  [viewing lease](#put-tokenviewing) names (watched or idle), is ended (the response stops short of its
  `Content-Length`), so a read nobody is behind gives its slot back (0.8.0). Only time spent waiting for
  data counts: a player that stopped reading (paused, its buffer full) is never ended for it, and a read of
  a file a lease names (a player's or a peek's) waits as long as the lease lives. A read of a file no lease
  names (from a page that sends none, a renderer, a peek of such a file) ends after 10 minutes without data.
- Reading marks the file as being played for a page that sends no [viewing lease](#put-tokenviewing):
  it keeps fetching while there are readers and for 30 s after the last one ends, unless a lease holds
  the file idle. The torrent's `lastUsed` is updated (eviction order).
- `?peek=1`: a read inside the file (tags, a cover, a length), not playback. It does not update
  `lastUsed`, does not count as a reader or start the 30 s grace, and never selects the file. While
  it is open the torrent stays connected so the read can finish (librqbit fetches the pieces an open
  stream asks for), and it pauses again when the read ends. While a stream plays or after stop all, a
  peek of a file that is not complete on disk (or kept) answers `503` at once; a peek of an incomplete
  file the user paused answers `409` `paused`.

### `PUT /{token}/viewing`

Added in 0.6. What this page's players show, so the bridge fetches a streamed file only while
someone is looking at it. Body (at most 4 KiB), exactly:

```json
{ "client": "<16 lowercase hex>", "watch": [["<info-hash>", 0]], "idle": [["<info-hash>", 3]] }
```

From 0.8.0 the body may also hold `"next": [["<info-hash>", 2]]` (see below).

- `client`: one random id per page load. Each client has one lease; a new `PUT` replaces it.
- `watch`: files a player shows (playing, loading, briefly paused, or converting its sound). `idle`:
  files a player holds but nobody watches (paused over 5 minutes, ended, or paused in a hidden tab).
  At most 8 each, index at most 100 000. Unknown fields, bad hashes and anything else: `400`, plain text.
- A lease lasts 90 s; the page sends it again every 20 s and on every change. An empty lease
  (`"watch": [], "idle": []`) ends it at once (the page sends one on `pagehide`, with `keepalive`).
- At most 16 clients; a 17th is refused with `409` until one ends or expires.
- Leases are unioned: a file one client watches is watched, whatever another holds idle.
- Answers `204`. Every torrent named in the new or the replaced lease is brought in line at once, so
  a release pauses it straight away: for 45 s after a client lets go of a file (an empty lease, or a new
  one without it) only open readers count for it, not the 30 s grace, unless some lease names it. Kept in memory only; nothing is written.
- **`next`** (0.8.0, optional; hot start): files the page shows the title of (its page is open, in
  sight) that pressing play would read: a film's resume point and its start, a show's next episode. At
  most 2, the same pairs; more than 2, a bad hash or index, or `null` is `400` like the rest (a bridge
  before 0.8.0 answers `400` `unknown field "next"`, so the page sends it only to a bridge whose
  `GET /bridge` `version` is 0.8.0 or later). Duplicates are dropped, and a file the lease watches or
  holds idle is never `next`. A lease of only `next` is held (it is not a release). A hash the bridge
  does not hold, or holds but has not loaded in this run, is accepted and ignored: nothing is ever added,
  loaded or reloaded for it.
  What the bridge does with it: while no watched file is incomplete (stream first), nothing is stopped
  (stop all) and no torrent stopped on a full disk, it keeps such a torrent running and opens a stream of
  the file itself that it never reads. librqbit fetches the pieces covering an open stream's position up
  to 32 MiB further, selected or not, so with nothing selected only the pieces covering the file's first
  32 MiB arrive, then (the stream moved there once the head is on disk) the pieces covering its last 2 MiB,
  where an MP4 may keep its index. Whole pieces move, so with 16 MiB pieces that is up to 64 MiB more at
  worst (`cache::preroll_window`). Once head and tail are both on disk the stream is let go and the torrent
  pauses at the next pass (no peers held with nothing to fetch); it is not opened again while that stays
  so. The file is pre-rolled from its start, also for a resume point: the resume position itself is not
  fetched ahead. It never selects the file, changes its mode, marks anything kept or held, counts it as
  watched or read (no stream first, no `lastUsed`) or starts a torrent in librqbit's error state. While a
  torrent holds a pre-roll it is not evicted (its head would go with it), and a pre-roll not yet held
  starts only while the cache's bytes, the windows of the others starting with it and its own window stay
  within the cache limit, so a pre-roll never makes the bridge evict anything. It yields: a file being fetched for
  its mode or a watch, a complete or kept file, a torrent with any file the user paused, and one that would
  have to be loaded again first (it holds a tracker refused in this run) get none. At most 2 torrents and
  4 files are pre-rolled at once, the newest `next` first. A file a lease stops naming is pre-rolled
  30 s longer (a page closed and opened again does not stop and start the torrent); a lease that names the
  same `next` for 10 minutes stops counting (a tab left on a title's page); a lease that expires (90 s
  without a heartbeat) takes its `next` with it. The torrent then goes back to what the rest says
  (paused if nothing else wants it). With `--no-cache` it works the same; the data goes with the temp dir.
  Opening an item's page on a 0.8.0 bridge starts its torrent when it may pre-roll it (the rules above:
  no watched file incomplete, nothing stopped, no full disk, the file incomplete, the torrent loaded in
  this run, its window fitting under the cache limit, at most 2 torrents): the bridge then announces to
  its trackers and the DHT at the page view, not first at play.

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

### `PUT /{token}/t/{hash}/watched`

Added in 0.11, where `/bridge` has `watched` (its `wants` says whether other Motes can be let ask this one to download; `why` not: `android` or `no-data-dir`): an id (32 hex digits) that names this bridge's marks, `null` with `--no-cache`. A new one ends every mark. It is lost with
the marks (a new index, an older bridge in between), so a page that keeps a "not watched" for later knows whom it is for. Body: `{"files":[0,3],"watched":true}`, 1 to 5000
file indexes, exactly these two fields. The page's word that these files were watched to their end, or that they are not
watched after all. `204`; `404` with the text `unknown torrent` or `no such file` for one that is not here (then nothing of the request is taken; a `404` without those words is a token refused); `400` for any other body.

The bridge keeps the time per file (`watched` in `index.json`) and takes it away by itself when the file is played again
(a read that is no `?peek=1`; the end of the play that set it is not one, nor what is read in its second half while a player still has
it open), lent piece by piece to another Mote, set to `warm` or `keep`, resumed, or deleted. While a TV reads the file, or more readers have it open than
pages say they show it, `true` is answered with `204` and not kept: that reader may stop anywhere. Once, at the first start of a bridge that keeps this, it takes over the marks its copy
of the library holds, only those newer by a day than the torrent's `lastUsed` and than the file on the disk (a page's clock is not the bridge's). Nothing acts on it yet: it is for making room for
what another Mote asks for (#280), and whatever is not certain counts as not watched.

### `PUT /{token}/t/{hash}/{i}/mode` and `PUT /{token}/t/{hash}/mode`

Body: `{"mode":"stream"}`, `{"mode":"warm"}` or `{"mode":"keep"}` (`Content-Type:
application/json`; the bridge does not check the header). The first form sets one file, the
second every file of the torrent. Returns the torrent as in `/state` (one element of
`torrents`).

- `warm` / `keep` start fetching at once, page or no page.
- A `keep` file that is complete moves to the keep directory on the next pass with no open read
  of the torrent, all of a torrent's at once (0.8.0). The torrent keeps its verified pieces but
  the moved files' (and the up to 2 pieces they share with a neighbour, fetched again when that
  neighbour needs them), so only a sample is checked; before 0.8.0 every piece was checked once
  per kept file. librqbit makes an empty file in the cache for each kept file whenever it loads the torrent; from
  0.8.1 the bridge removes it when the torrent leaves librqbit's session, only while the kept copy is a regular file
  of the file's length, and never when it holds part of a piece the torrent keeps (one shared with a
  neighbour) or its name, case folded, is another file's of the torrent that is not kept. The files move one at a time, and each is recorded kept (the index saved, the
  pieces left written to the torrent's resume file) as it lands, so a quit or an update part way
  loses neither. A file that cannot be moved, or has no free or safe name there, stays in the cache
  and is tried again after 30 s, doubling up to 10 min. A copy across volumes is written as
  `.<name>.mote-part` beside its place, a file the copy itself creates (a file already of that name is
  never written over: the move waits), and linked into place when whole, never replacing a file that
  appeared there meanwhile (that name counts as taken); one that fails is removed. From 0.8.1 that copy
  runs in the background with the torrent loaded (at most 2 at once), so requests are not held up
  meanwhile and a play of the file reads the cache's copy; every whole piece inside the file is
  compared with the torrent's own hash as it is copied, and the part is flushed to disk once whole. A
  later pass, once every copy of that torrent has ended and nobody reads it, links them into place
  together, only if each file is still `keep`, still has every piece verified, its cache copy has the
  length and change time it had when the copy began, its part is the one the copy wrote, and its place
  is still free, and its bytes outside the file's whole pieces equal the cache's, else that part is
  removed (and tried again later, unless the file left `keep`); each placed copy is flushed before its
  cache copy is removed. A part the bridge did not make is never removed. Two copies never write to one place: a
  place being copied to counts as taken. A mode change away from `keep`, dropping the cached data and
  removing the torrent tell the copy to stop without waiting for it: one waiting for its turn ends at
  once and makes nothing, one copying ends within 1 MiB and removes its part; the torrent is not
  evicted while one runs. Each file in `/t` and `/state` says `copying` (0.8.1): `true` while a copy of
  it to the keep folder is under way or waits for its commit. A move on one
  volume is a hard link too. On a volume without hard links (FAT, exFAT, some network shares) the
  bridge renames only into a place it found free; a file created there in the instant between is
  replaced. The index records each part before its copy starts, and keeps it until the file is gone;
  one a quit or crash cut off is removed by the next copy to it, or at the next start (before any
  move begins), only if the index recorded it, it is in the keep directory and it is no kept
  file's place. A crash between linking a file on one volume and removing the cache's copy leaves
  the data under a second name; the next move uses `name (1)`. A 0.7.5 bridge drops the record when
  it next saves the index. No folder is listed. Moving a file back into the cache copies it straight to its
  place. Two bridges sharing one keep directory are not supported.
- `keep` → `stream`/`warm` on a kept file moves it back from the keep directory into the
  cache, then librqbit re-verifies it in full (pieces shared with neighbouring files whose data is
  gone are fetched again when needed); pieces the torrent kept for its next load are dropped first
  (0.8.0), or the moved file would be fetched again rather than found.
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

### What is fetching now

Added in 0.6. The bridge page's list of what the bridge fetches, with pause and resume. Every route takes
only an info-hash in the bridge's own index (else `404` `unknown torrent`) and a file index within it
(else `404` `no such file`); the `POST`s take no body (`400` otherwise; `downloads/stop` may have one, below) and answer the new list. Nothing
to pause is not an error.

| Route | |
| --- | --- |
| `GET /{token}/downloads` | the list |
| `POST /{token}/t/{hash}/pause`, `/resume` | every file of the torrent that is being fetched now / every held file |
| `POST /{token}/t/{hash}/{i}/pause`, `/resume` | one file |
| `POST /{token}/downloads/stop` | stop all: holds every fetching file, cancels every resolve in flight, and makes background resolves and peeks wait (`503` `stopped`) until resume all or a restart |
| `POST /{token}/downloads/stop` with `{"except":"watched"}` (0.10.2) | pauses what is fetched for later, not what is watched: below |
| `POST /{token}/downloads/resume` | resume all: every hold ends. A torrent that cannot be loaded again keeps its hold, the rest resume, and the answer is the error |

Resuming a `warm`/`keep` file of an unloaded torrent loads it first; if that fails (its metadata is
gone: `404`) the answer is the error and the file stays paused.

**`{"except":"watched"}`** pauses, in one step and with one save, every unfinished `warm` or `keep` file of a loaded
torrent, as a pause of each would. A file that is watched goes on: a `stream` file is not touched, and a `warm` or `keep` one
is fetched as long as somebody watches it and is paused from then on. The files a lease names in `next` are paused too when
they are `warm` or `keep`; like every paused one they play as soon as somebody watches them, so it does not matter who
starts just then (a torrent with a paused file is not pre-rolled). Unlike stop all it does not set `quiet`: no resolve is cancelled and nothing is made to wait, so a file
marked `warm` or `keep` afterwards is fetched. `resume`, one by one or all, ends these pauses. The answer is the list with
two more numbers: `paused`, files that were being fetched for later (or waiting to be) and are not any more, and
`pausedLater`, watched ones that will be paused when nobody watches them. Both are 0 when there was nothing to do. Any
other body is `400`; a bridge before 0.10.2 refuses this one (`413`) and changes nothing.

The same list rides every `/events` message as `_dl`, rebuilt every 2 s and after every pause.

```json
{ "at": 1766264000, "streamFirst": true, "starved": false, "quiet": false,
  "down": 1234567, "up": 2345, "held": 1,
  "items": [
    { "infoHash": "08ad…", "name": "Sintel", "state": "live", "peers": 12,
      "down": 1200000, "up": 30000, "have": 54000000, "length": 129241752, "eta": 63, "more": 0,
      "files": [ { "index": 0, "path": "Sintel/Sintel.mp4", "length": 129241752, "have": 54000000,
                   "why": "watching", "mode": "stream", "status": "fetching", "down": 1200000, "eta": 63 } ] },
    { "infoHash": "c9e1…", "name": "", "state": "resolving", "why": "metadata",
      "since": 12, "background": true, "files": [] } ] }
```

- A torrent is listed when one of its files is being fetched, paused, waiting for a starved stream, or
  peeked; a magnet while its metadata is fetched (`resolving`, `since` in seconds). At most 50 files per
  torrent (fetching first, the watched file first of those; `more` counts the rest) and 32 resolves; any number of torrents. A name is cut to 300
  characters, a path to its last 1000.
- `why`: `watching` > `keep` > `warm` > `peek`. `status`: `fetching`, `paused` (held by the user) or
  `waiting` (a `warm`/`keep` file yielding to a starved stream). `path` is the display path, never a
  filesystem path. A torrent's `have`/`length`/`eta` are over its listed files.
- `down` per file is the torrent's rate when one file fetches, otherwise estimated from that file's
  progress; `eta` is `null` below 1 KiB/s. Upload is per torrent only.
- `held` in `GET /state`'s file objects: the user paused it.
- Holds on `warm`/`keep` files are written to `index.json` (`"held": true`) and survive a restart as
  parked; a paused watched stream, stop all's `quiet` and the levels are memory only. Changing a file's
  mode, dropping its data or deleting its kept file ends its hold.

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
                        "waiting": false, "source": "disk", "waited": 0 } },
    "swarm": { "n": 41, "p": [[2779096485, 1900544], [91822, 0]], "q": [3318208471], "mote": 524288 }
} }
```

| Field | Meaning |
| --- | --- |
| `_lib` | Top-level, beside the info-hashes: the library's current `rev`. Present only when library sync is available. When it differs from the `rev` the page last saw, another tab or browser changed the library: `GET /library?since=<that rev>`. It is not a 40-hex key, so code that looks every key up as a torrent ignores it. |
| `_ask` | Top-level (0.7): how many bridges nearby wait for the owner's answer (`GET /nearby` has them). Missing without a data directory. |
| `_gate` | Top-level (0.11): the short form of [the gate](#the-gate). |
| `_wants` | Top-level (0.11): `{"wait", "new"}`: how many requests of other Motes wait for the owner's answer, and how many have started since `POST /wants/seen`. Missing where nothing can be asked (`wants.can` in `GET /bridge`). |
| `_told` | Top-level (0.11.4): `{"run", "rev", "news"}`: `run` is another text after each start, `rev` goes up with everything `GET /told` may say anew in this run, `news` is how many things linked Motes ended that the owner has not read. Missing without a data directory. See [Ask me now](#ask-me-now-0114). |
| `_new` | Top-level (0.10): how many pairs a play link made that the owner has not acknowledged (`new` in `GET /nearby`). Missing without a data directory. |
| `_net` | Top-level (0.11): the [networks](#networks), as `GET /net` answers them. Always present; missing on a bridge built without them. |
| `_dl` | Top-level (0.6): the [fetching now](#what-is-fetching-now) list, as `GET /downloads` answers it. Always present. |
| `peers`, `down`, `up` | Live peers, download/upload speed in bytes/s (0 when paused). |
| `have` | Unchanged legacy field: verified bytes of the *selected* files. Use `onDisk`. |
| `files` | Verified bytes on disk per file index: the bytes of the file's pieces in librqbit's piece bitfield (0.8.0; before, librqbit's own per-file counter, which can count a piece twice and reach a file's length with a piece of it missing). A file is complete when this equals its length, and only then. |
| `err` | librqbit error text or `null`. |
| `state` | `checking`, `paused`, `live`, `error`. |
| `onDisk` | Verified bytes of the torrent on disk (cache): the sum of `files`. |
| `fromPeers` | Bytes fetched from peers by this bridge run (resets on bridge restart, and from 0.8.0 when the torrent is forgotten). |
| `serving` | Per file index read in the last 30 s. `fromDisk`: bytes served that were already on disk when asked for. `fromPeers`: bytes served only after waiting for peers. Both count since the bridge started. `waiting`: a read is waiting for peers right now. `source`: where the most recent chunk came from (`disk` or `peers`). `readers`: open HTTP responses. Kept files always count as `disk`. `waited` (0.8.0): whole seconds the longest-waiting player's read of the file (not a peek, a kept file or a hot start) has waited at one place for a missing piece, 0 when none waits; the page says "waiting for one piece" from 12 s on while data still arrives (`PIECE_WAIT` in `stages.js`, the same as the bridge's `HOLD_SECS` in `stuck.rs`). From 0.9.2 other peers, at most 6 at a time, help fetch the piece a read waits on, from the start of the wait (the bridge's patched librqbit; 0.8.0 to 0.9.1 instead asked for the file's missing pieces again after 12 s). Nothing about that is in this answer. While a read has waited 12 s or more on a piece that has been asked for, the log has one `Held:` line a minute at most per torrent: the piece's number, the seconds and how many other peers are asked for what it still misses, never an address. |
| `swarm` | From 0.9.1, and only for a torrent of which a viewing lease watches a file (`PUT /viewing`) while it runs: its peers one by one, for the picture in the page's loader. Missing otherwise and on older bridges: use `peers`. See below. |

`swarm`, once a second (about 5 KB with 256 peers):

| Field | Meaning |
| --- | --- |
| `n` | Live peers, all of them: the strangers. Other Motes are not counted (bridges before 0.10 count them as one in `peers`, never here). |
| `p` | At most 256 of them, `[id, bytes]`: `bytes` is what this bridge fetched from that peer since it last started the torrent. Those whose bytes grew since this stream's last message come first, so above 256 no peer that sends now is left out for one that sent before; then most bytes first, then by id. |
| `q` | Ids of at most 32 peers it is connecting to. Empty when the bridge has seen more than 4096 addresses for the torrent. |
| `mote` | `null` while no other Mote holds a part of the torrent, else the bytes other Motes gave it that were used, since this bridge last started the torrent. |

An id is a number from 0 to 2^32 - 1: a hash of the info-hash and the peer's address, keyed with a
random key made when the bridge starts and held in memory only. One peer keeps its id in one torrent
for one run; it has another in another torrent and after a restart. Two peers may share an id by
chance. The bridge never sends a page a peer's address, port, client name or peer id.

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
- The bridge writes documents itself only for [Keeping in step](#keeping-in-step-0113), with a `u` later than that of the stored one.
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

`seen` (0.11.3, optional, a number): the `rev` up to which the page had read the library when it made these documents. It changes nothing in the
merge above. Only where this bridge keeps in step with another ([Keeping in step](#keeping-in-step-0113)): what came from there after `seen` (or at
any time, without `seen`) and is missing in a document sent was not taken away by the page, and is put back in a newer copy, which the page gets
with its next `GET`. An older bridge ignores the field.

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

## Plugin support

Plugins are untrusted code that the page runs in a sandbox with no network access of its own.
The page checks each plugin's declared permissions and forwards what it allows to these routes
with the normal token. The routes are built to stay safe **even if those page-side checks fail**:
a caller holding the token still cannot reach loopback or private-network services (except
discovered renderers, below), name a path, run anything, or read outside the bridge's directories.

All four answer errors as JSON, `{"error": "<message>"}`, except where the HTTP framework
itself refuses an oversize body (`413`, plain text).

### Outbound fetch: `POST /{token}/fetch`

What it is for: a plugin searching and parsing external web sites that a browser cannot read
because of CORS. What it cannot do: reach this machine, the LAN, link-local cloud metadata or any
other non-public address; send cookies, credentials, `Origin` or `Referer`; keep any state
between calls. It is an anonymous, size- and time-bounded HTTP client, nothing more. Note that
upstream sites see the user's IP address, as with any fetch from the user's machine.

While [the gate](#the-gate) is closed nothing is looked up or sent: `502` `torrent traffic and plugin requests are
stopped in the bridge`. Behind a proxy the request goes through it, and the proxy looks the name up: a name is then judged by its form only (a public one, not `localhost`,
one word or a home network's), an address literal as before, at every redirect too. A request under way ends with the same answer when the gate closes or its way changes. `lan`
requests to one's own devices go on.

```json
{ "url": "https://example.org/search?q=sintel",
  "method": "GET",
  "headers": { "Accept": "text/html", "Accept-Language": "en" },
  "maxBytes": 1048576, "timeoutMs": 10000 }
```

| Field | | |
| --- | --- | --- |
| `url` | required | absolute `http` or `https` URL, at most 8 KiB |
| `method` | `GET` | `GET`, `POST` or `HEAD` (case-insensitive) |
| `headers` | `{}` | object of string values, at most 32; see the allowlist |
| `body` | none | string, only with `POST`, at most 256 KiB (UTF-8 bytes) |
| `lan` | `false` | `true`: talk to a discovered renderer instead (see below) |
| `hosts` | none | array of 1-32 host patterns; when given, the URL and every redirect hop must match one (see below). Not allowed with `lan: true` (`400`) |
| `maxBytes` | 2 MiB | response body cap, a positive integer; larger values are clamped to 8 MiB |
| `timeoutMs` | 15000 | whole exchange (resolution, every redirect, the body); clamped to 1000-30000 |

**Response** whenever the upstream answered (whatever its status): `200`, the raw upstream body
(decompressed), `Content-Type: application/octet-stream`, `X-Content-Type-Options: nosniff`,
`Cache-Control: no-store`, and:

| Header | |
| --- | --- |
| `X-Mote-Status` | upstream status, e.g. `404` |
| `X-Mote-Url` | final URL after redirects (fragment removed) |
| `X-Mote-Content-Type` | upstream `Content-Type`, when it sent one |
| `X-Mote-Truncated` | `1` when the body was cut at `maxBytes`, else `0` |
| `X-Mote-Dropped` | request header names that were not forwarded, lowercase, comma-separated (absent when none) |

All five are in `Access-Control-Expose-Headers`.

```
HTTP/1.1 200 OK
content-type: application/octet-stream
x-content-type-options: nosniff
x-mote-status: 200
x-mote-url: https://example.org/search?q=sintel
x-mote-content-type: text/html; charset=utf-8
x-mote-truncated: 0
x-mote-dropped: cookie

<!doctype html>…
```

Rules, applied to the first request and again to every redirect hop:

- **Scheme**: `http` or `https`; `lan` fetches `http` only. No userinfo (`user:pass@`).
- **Port**: any, except the ports browsers refuse (the Fetch standard's "bad port" list: 21, 22,
  23, 25, 110, 143, 465, 587, 993, 995, 6667, 5060 and the rest): those speak other protocols
  (mail, IRC, SIP...) and could be fed HTTP-shaped bytes from the user's address. Other odd ports
  (8080, 8443, 3000...) are allowed because real sites use them.
- **Address**: the bridge resolves the host itself and refuses the request unless **every**
  address is public. Refused: `0.0.0.0/8`, `10/8`, `100.64/10` (CGNAT), `127/8`, `169.254/16`,
  `172.16/12`, `192.0.0/24`, `192.0.2/24`, `192.88.99/24`, `192.168/16`, `198.18/15`,
  `198.51.100/24`, `203.0.113/24`, `224/4` (multicast), `240/4` (reserved, broadcast); for IPv6
  everything outside `2000::/3` (loopback, unspecified, link-local, unique-local, site-local,
  multicast, IPv4-compatible) plus `2001::/23`, `2001:db8::/32`, `2002::/16` (6to4) and
  `3fff::/20`. IPv4-mapped (`::ffff:a.b.c.d`) and NAT64 (`64:ff9b::/96`, which DNS64 hands out
  on IPv6-only mobile networks) addresses are judged by the IPv4 address inside. Literal IPs in
  the URL, in any spelling the URL standard accepts (`2130706433`, `0x7f.1`, `127.1`), get the
  same check.
- **Not this machine, not its IPv6 link**: a public address can still be the bridge's own
  machine (a service bound to all interfaces) or, on an IPv6 network, a neighbour with a global
  address. Before connecting, the bridge asks the OS which local address it would use toward each
  checked address (a connected UDP socket; no packet is sent) and refuses the destination when it
  is that local address, or for IPv6 when it shares that address's /64. Known limits: for IPv4
  only "is it this machine" can be told, so a machine holding a public IPv4 directly can still
  reach its subnet neighbours; and a router answering on its own WAN address from inside
  (hairpin NAT) looks like any public server and cannot be recognised.
- **Names**: a name that does not resolve, resolves to a refused address, or resolves to this
  machine or its link gets one and the same answer, `403 blocked (address): the host does not
  resolve to a reachable public address`, so a plugin cannot tell which internal names exist (it
  can still time the answer). At most 8 OS name lookups run at once, across all fetches; a
  lookup keeps its place until the OS returns, even if its fetch already timed out (`429`).
- **Pinning**: the connection goes only to the addresses that were checked; the HTTP client's
  own resolver refuses every name, so nothing is resolved a second time (no DNS rebinding).
- **`hosts`** (optional): each pattern is a lowercase ASCII host name (punycode `xn--` labels for
  international names; labels of `a-z`, `0-9`, `-`, 1-63 characters, not starting or ending with
  `-`; no trailing dot; not an IP address) or `*.` followed by one. A pattern matches the URL's host
  as the URL standard normalises it (lowercase, punycode), with a trailing dot removed: exactly, or
  for `*.example.org` any strict subdomain (`a.example.org`, `b.a.example.org`, but **not**
  `example.org` itself, which must be listed separately). IP-literal hosts never match. The request
  URL is checked first (`403 blocked (hosts)`), and each redirect before anything is resolved or
  sent for it (`403 blocked (hosts): a redirect left the allowed hosts`): the off-list host
  receives nothing. Without `hosts` redirects go to any host the other rules allow. Patterns that
  are malformed, or more than 32, or an empty list: `400`. With `lan: true`: `400` (the
  discovered renderers are that mode's scope).
- **Redirects**: at most 5 are followed; a 6th `3xx` is returned as the result. `301`/`302`
  after `POST` and every `303` become `GET` without a body; `307`/`308` keep method and body on the
  same origin, and when they point to another origin with a body the `3xx` itself is returned
  (a body never crosses origins). Across origins only `accept`, `accept-language`, `user-agent`
  and `x-requested-with` are kept.
- **Request headers**: only `accept`, `accept-language`, `content-type`, `range`,
  `if-none-match`, `if-modified-since`, `x-requested-with` and `user-agent` are forwarded
  (`soapaction` too, for `lan` fetches only). Everything else (`cookie`, `authorization`, `host`,
  `origin`, `referer`, proxy and forwarding headers...) is dropped and listed in
  `X-Mote-Dropped`. Without a `user-agent` the bridge sends `Mozilla/5.0 (compatible;
  mote-bridge)`. No cookie jar, no proxy (system proxy settings are ignored), no connection reuse.
- **Decompression**: `gzip` and `deflate` are decoded; `maxBytes` counts decoded bytes. `br` is
  not offered.
- **TLS**: rustls with Mozilla's root certificates built in (webpki-roots), the same on every
  OS, Android included; the OS certificate store is not used, so a private CA the user installed
  is not trusted.
- At most 8 fetches in flight. This and every other quota on these routes (8 lookups, one
  discovery at a time, 16 tickets) is **bridge-wide**, not per plugin: one plugin can use all of
  it. The page must enforce fairness between plugins itself.

| Code | When |
| --- | --- |
| 400 | body is not JSON / not an object; `url` missing, not absolute or over 8 KiB; bad `method`, `lan`, `maxBytes`, `timeoutMs`; `body` with a method other than `POST`; malformed or too many headers |
| 403 | blocked; the message is always one of the fixed strings below, never an address, host, port or redirect target |
| 413 | `body` over 256 KiB (JSON), or the whole request over 1 MiB (plain text, from the framework) |
| 429 | 8 fetches already in flight, or 8 name lookups still running |
| 502 | connection refused/unreachable; TLS failure; HTTP protocol error; body unreadable (a name that does not resolve is a `403`, see above) |
| 504 | the exchange did not finish within `timeoutMs` |

The complete set of `error` strings a `403` (or a refused redirect URL, `400`) can carry; the
page may pass them to plugins as they are:

| `error` | |
| --- | --- |
| `blocked (scheme): only http and https; lan fetches only http` | |
| `blocked (userinfo): credentials in the URL are not allowed` | |
| `blocked (port): the port is on the refused-port list` | |
| `blocked (address): the URL's address is not a public address` | literal IP in the URL |
| `blocked (address): the host does not resolve to a reachable public address` | a name: unknown, refused, or this machine |
| `blocked (address): the URL's address is this machine or on its local link` | literal IP |
| `blocked (lan): lan fetches may only reach an http ip:port origin found by a discovery in this bridge run` | |
| `blocked (hosts)` | the request URL matches no `hosts` pattern |
| `blocked (hosts): a redirect left the allowed hosts` | not followed, not requested |
| `bad URL` | `400`: a redirect target without a host or port |

**`lan: true`**, for casting: the address rule is replaced by "the URL is `http`, its host is an
IPv4 literal, and its `ip:port` is a renderer origin recorded by a discovery in this bridge run"
(see below). Redirects are followed only to such origins. Everything else is unchanged.

```json
{ "url": "http://192.168.1.40:49152/upnp/control/AVTransport1", "method": "POST", "lan": true,
  "headers": { "Content-Type": "text/xml; charset=\"utf-8\"",
               "SOAPAction": "\"urn:schemas-upnp-org:service:AVTransport:1#SetAVTransportURI\"" },
  "body": "<?xml version=\"1.0\"?><s:Envelope …</s:Envelope>" }
```

### LAN discovery: `POST /{token}/lan/ssdp`

What it is for: a cast plugin finding DLNA/UPnP media renderers and DIAL receivers, which a page
cannot do (no UDP). What it cannot do: search for anything but media targets (in particular not
`ssdp:all`, `upnp:rootdevice` or internet gateway devices, so a plugin cannot find and then
reconfigure the router), or make any device other than the one that answered reachable.

```json
{ "st": "urn:schemas-upnp-org:device:MediaRenderer:1", "waitMs": 2000 }
```

`st` must be one of `urn:schemas-upnp-org:device:MediaRenderer:1`, `…:MediaRenderer:2`,
`urn:schemas-upnp-org:service:AVTransport:1`, `…:AVTransport:2`,
`urn:schemas-upnp-org:service:RenderingControl:1`, `…:RenderingControl:2`,
`urn:dial-multiscreen-org:service:dial:1`. `waitMs` defaults to 2000 and is clamped to 500-4000.

The bridge sends an SSDP `M-SEARCH` to `239.255.255.250:1900` (TTL 2, `MX` = wait in seconds
minus one, 1-3; sent again after 300 ms), collects unicast replies for `waitMs`, then
**verifies** each candidate (up to 2 s more, so the whole call takes up to `waitMs` + 2 s) and
answers with the verified devices only:

```json
{ "devices": [
  { "location": "http://192.168.1.40:49152/description.xml",
    "st": "urn:schemas-upnp-org:device:MediaRenderer:1",
    "usn": "uuid:4d696e69-444c-164e-9d41-b827eb000001::urn:schemas-upnp-org:device:MediaRenderer:1",
    "server": "Linux/5.4 UPnP/1.0 MediaRenderer/1.0",
    "origin": "192.168.1.40:49152" } ] }
```

A reply is accepted only if: it is at most 4096 bytes of UTF-8, starts `HTTP/1.1 200` (or
`1.0`), every header line is well formed (no control characters, values at most 512
characters, at most 32 lines); its `ST` equals the request; it has a `USN`; its `LOCATION` is an
`http` URL without userinfo whose host is a private (RFC 1918) IPv4 literal **equal to the
address the reply came from**. Devices are de-duplicated by `USN`, at most 64 per discovery.

A datagram alone admits nothing (UDP source addresses can be forged). For the first 16
candidates the bridge fetches `LOCATION` over TCP (http, no redirects, no proxy, at most 64 KiB,
2 s) and accepts the device only if that answers `200` with a description that:

- is UTF-8 without a DTD, entity or CDATA section, with every `<deviceType>` closed and holding
  plain text (at most 16 of them; comments are ignored). This is a small, tested scan for
  `<deviceType>` values, not an XML parser;
- has a `urn:schemas-upnp-org:device:MediaRenderer:*` device type, root or embedded (for the DIAL
  search target, an `Application-URL` response header is accepted instead);
- mentions no internet gateway anywhere (`InternetGatewayDevice`, `WANDevice`,
  `WANConnectionDevice`, `WANIPConnection`, `WANPPPConnection`, `WANCommonInterfaceConfig`,
  `Layer3Forwarding`): a router that also embeds a renderer is refused, because admitting its
  port would open its gateway control to `lan: true` fetches.

One of this machine's own addresses is never admitted. The `ip:port` of each verified device is
remembered as a renderer origin for this run (at most 64, oldest dropped, forgotten when the
bridge exits); that set is all a `lan: true` fetch can reach.

`server`, `usn` and `location` are whatever the device sent (control characters removed by
refusal, at most 512 characters): render them as text, never as HTML.

Errors: `400` bad body or `st`; `429` a discovery is already running (one at a time); `502` the
search could not be sent (no network).

What this does **not** protect against: a device on the LAN that really serves a renderer
description at an `ip:port` (its own, or any LAN host's port that it can make answer with one)
is admitted, and `lan: true` fetches can then send it anything a plugin likes over http. A
forged datagram can still make the bridge fetch one description URL on a private host (a GET
with no body). Devices that serve their description elsewhere than their control port expose
only the description's `ip:port`; plugins then cannot reach the control URL (a known
limitation of keying on the `LOCATION` origin). The search goes out on the default multicast interface only, so
renderers on a second network adapter are not found. On Windows the first discovery may raise a
firewall prompt for the bridge's UDP socket; if it is declined, replies never arrive.

### Stream tickets

What they are for: a renderer on the LAN (a TV) fetching one file while it plays, without ever
seeing the token (it sends no `Origin`, and anything it is given may be logged or shown). What
they cannot do: name any other file, write anything, or work without `--lan`.

#### `POST /{token}/t/{hash}/{i}/ticket`

Optional body `{"for": "192.168.1.40:49152"}`: a renderer origin recorded by a discovery in
this run; the URL then carries the local address the OS would use to reach that device (useful
with several network adapters). Without it, the address of the default route.

```json
{ "url": "http://192.168.1.20:52814/s/3f9c0a6e1b2d4c5e8f7a9b0c1d2e3f40/Sintel.mp4",
  "expires": 1797659625000 }
```

The ticket is 128 bits from the OS random number generator, bound to exactly this file, valid
for 12 hours (`expires`, ms since the epoch) and until the bridge exits (tickets live in memory
only). At most 16 live tickets; issuing a 17th drops the oldest. Errors: `400` bad info-hash or
body, or `for` is not a recorded renderer origin; `404` unknown torrent or file index; `409`
the bridge runs without `--lan` ("casting needs `--lan`"), or this machine has no IPv4 address.

#### `DELETE /{token}/ticket/{ticket}`

Revokes it. `204`, whether or not it existed.

#### `GET` / `HEAD /s/{ticket}/{name}`

The one route without the token. Serves the ticket's file exactly as
`GET /{token}/t/{hash}/{i}` does (same code: `Range`, `206`, `416`, kept files from the keep
directory, fetching from peers when needed), plus `transferMode.dlna.org: Streaming` and a
`contentFeatures.dlna.org` header for DLNA renderers. Reads through a ticket count as "the page is
in touch" when they get bytes and for as long as they wait for some, so playback on the TV keeps
fetching after the page is closed, also after a long pause. `{name}` is decoration
for renderers that look at the extension and is never used to find anything.

- Without `--lan`: always `404`. (Without `--lan` the bridge listens on `127.0.0.1` only, so the
  route is unreachable from the LAN anyway.)
- `Host` must be an IPv4 literal with the bridge's port; a name, even `localhost`, gets `403`.
- The peer must be a private (RFC 1918) or loopback address, else `403`.
- Unknown, expired, revoked and malformed tickets: `404`. Refusals have empty bodies.
- No CORS headers at all, so a web page elsewhere cannot read the file through a ticket URL.
  `X-Content-Type-Options: nosniff` is set (as on the token-guarded stream route).
- CGNAT peers (`100.64/10`, e.g. Tailscale) are refused on purpose: on some ISPs that range is
  the shared space outside the home router, so it may hold other customers, and a TV on the home
  LAN never needs it.

Anyone on the LAN who learns a ticket URL (it travels to the renderer in clear text) can read
that one file until the ticket expires or is revoked. Revoke tickets when casting stops.

### Plugin packages

The page stores installed plugins in the browser and mirrors them here so they survive a cleared
profile and reach other browsers. A package is a zip with `plugin.json` at its root. The bridge
validates and stores it; it never unpacks it to disk, never executes anything in it, and serves
it back only as an opaque download.

#### `GET /{token}/plugins`

```json
{ "plugins": [ { "id": "org.example.search", "version": "1.2.0",
                 "sha256": "9f2c…64 hex…", "bytes": 18234, "updated": 1797616425000 } ] }
```

Sorted by id. `updated`: ms since the epoch of the last `PUT` (file time for packages found at
startup).

#### `PUT /{token}/plugins/{id}`

Body: the zip (`Content-Type: application/zip`; not checked). Everything is checked before
anything is written; the first failed rule is named in a `400`:

- `id` matches `^[a-z0-9]+(\.[a-z0-9-]+)+$`, at most 64 characters, and does not start with a
  DOS device name (`con`, `prn`, `aux`, `nul`, `com0`-`com9`, `lpt0`-`lpt9`, `conin$`,
  `conout$`) before its first dot;
- body at most 2 MiB (`413`);
- a zip whose end-of-central-directory record ends the file exactly (no trailing bytes), not
  zip64, not multi-part, at most 200 entries, central directory consistent with its declared
  count and size;
- every entry: UTF-8 name, at most 255 bytes, not absolute, no `..` anywhere, no backslash, no
  `:` (drive letters, alternate streams), no control characters; no two names that differ only in
  case or a trailing `/`; no name that is both a file and a folder (`lib` and `lib/x.js`); not
  encrypted; stored or deflate only;
- every entry's local header exists and repeats the central directory's name, flags and
  method; the entries' data ranges follow one another in central-directory order without
  overlapping, and all end before the central directory;
- declared uncompressed sizes add up to at most 8 MiB;
- a root `plugin.json` declared at most 64 KiB, found through its local header (which must
  agree with the central directory), inflated under a hard 64 KiB output limit whatever the zip
  declares, and matching the declared size and CRC-32; it parses as a JSON object whose `"id"`
  equals `{id}` and whose `"version"` is a string of 1-64 characters.

The check is structural. The central directory is trusted for the entry list (that is what an
unzip program uses) and cross-checked against the local headers; only `plugin.json` is actually
inflated. The declared sizes and CRCs of other entries are bounded but not verified, so the page
must still bound its own unpacking (sizes, ratio, count) and treat every file as untrusted.

On success the package is written to `<data>/plugins/<id>.zip` (temp file, then rename) and:

```json
{ "id": "org.example.search", "version": "1.2.0", "sha256": "9f2c…", "bytes": 18234 }
```

`409` when 64 packages are stored and `{id}` is not one of them.

#### `GET /{token}/plugins/{id}`

The zip, `Content-Type: application/zip`, `X-Content-Type-Options: nosniff`,
`Content-Disposition: attachment; filename="<id>.zip"`, `Cache-Control: no-store`. `404` if
absent, `400` bad id.

#### `DELETE /{token}/plugins/{id}`

`200` `{"deleted": "<id>"}` whether or not it existed; `400` bad id. Only a package the bridge
stored or validated (one it lists) is removed; any other file in the directory is never
touched.

Packages found in `<data>/plugins/` at startup are validated again; anything that is not a
regular file (a link, a folder) or is over 2 MiB is not read, and a file that fails is left alone
(never deleted) and not listed. The temp file of a write is created fresh (an existing one of
that name, link or not, is removed first, and creation refuses to reuse one).

Plugin storage is unavailable (`409` on every `/plugins` route, `plugins.available: false` in
`/state`) in the same cases as library sync: `--no-cache`, or another bridge holds the data
directory.

## Networks

Added in 0.11. A network is a place other than BitTorrent that files come from: persons who hold lists, or a server. The bridge has
one part that does all the work (`bridge/src/net/`) and one driver for each network, which knows how that network talks and nothing
else. Released bridges have one driver from 0.11.1 on, `soulseek` ([Soulseek](https://www.slsknet.org/)). Beside an older bridge the page shows nothing of networks but that it needs 0.11.1 or newer. A bridge built without a driver has none:
there `networks` in `GET /bridge` is `[]`, `GET /net` and `GET /net/drivers` answer empty lists, and
every other route under `/net/` answers `404` `no-driver`. What a bridge with a network left in the cache is still shown, read, kept, counted and deleted by the routes of `/t/{h}`.

Everything goes out through [the gate](#the-gate) and by no other way. While it is closed nothing is opened, streams that were open end at
once, and the gate's change wakes a network, never a timer. A sign-in belongs to the way that held when it began: any other way, also from one open one
to the next, cuts all its connections and signs in anew. Between two sign-ins that nobody pressed for are at least 15 s, then 60 s, then 300 s, until ten minutes passed without one; `retryAt` says when, with `why` `null`. After an answer that there is no room (`why` `full`; it can also mean that too many programs come from one address, which people behind one VPN share) the next try by itself is after 5, 15 and then each 30 minutes, also when the way changes meanwhile, and also when the server says nothing at all after that; until it lets the bridge in.
Under a VPN hold every connection to a network is tied to that VPN, over IPv4 only, and names are asked through it. Through a proxy that the owner set, each is a `CONNECT` there:
names of the driver and names the owner typed go to the proxy as they are, addresses that a server or a person named as numbers, and a name that one of them named is refused, since
nobody here can check where it leads. Whoever runs the proxy can read what the network does not encrypt, a login too. With either, a server at home is not reached: `refused` with `why` `home`.
A login goes through the proxy only once that was greeted and [checked](#the-gate) since it last rested or was gone; until then the network is `connecting`, and the request that sets a login waits, at most 45 s (`409` `unchecked`, below). A network that is on keeps the proxy looked at, also with no torrent.
A proxy that a plugin suggested carries no network: it is `stopped`, with `why` `plugin-proxy`.
Nobody can connect to the bridge from a network (`listen`), under a VPN hold neither: two people who both cannot be reached cannot fetch from each other. What of the music here is listed for others, and when it is sent, is under **Sharing**, below.

An error is `{ "error": word }` with a fixed word, never text or a name from the other side. `400` names what is wrong (`key`: a key the route does not know).

| Route | |
| --- | --- |
| `GET /{token}/net/drivers` | `{ "drivers": [facts] }`: what each network is, fixed in the driver's code. The only source for what the page says about its risks |
| `GET /{token}/net` | `{ "networks": [state] }`. For a page on the bridge's own computer alone each state has `seenAt` too: `null`, or `{ "ip", "public" }`, the address the network said this sign-in comes from and whether it is one of the internet. The bridge does not know its own address there, so whether it is the owner's or his VPN's is his to compare. It is in no other answer, not in `/events`, and in no log |
| `PUT /{token}/net/{id}` | `{ "on": bool, "seen": true }`. Answers the state. `seen` is needed to turn on a network without an account: the page showed the facts. `share` turns sharing on or off for the account there: for `true` `409` `signed-out` without one, `400` `share` where the driver cannot share, `403` `not-this-computer` for `true` from another device. `"on": false` holds also when `share` beside it fails. `slots` (1 to 8, 2 at first) is how many may fetch from here there at once, `limit` how many bytes a second go out there: `0` (at first) or 16384 and more. To allow more than before is only for a page on the bridge's own computer (`403` `not-this-computer`). `listen` may only be `false`. `"search"`: may this network be searched (**Is it searched**, below); only from this computer (`403` `not-this-computer`), and `400` `search` for `true` where the driver has no search. `"asked": true` (only `true`, only from this computer: `400` `asked`, `403` `not-this-computer`) says that the owner has seen the question about sharing: `first` below is `false` from then on, for good. `404` `no-driver` |
| `GET /{token}/net/{id}/uploads` | what goes out there now: `{ "now": [{ "id", "as", "sent", "length", "speed" }], "waiting", "today": { "songs", "people" }, "week": { … } }`, below. Never who |
| `DELETE /{token}/net/{id}/uploads/{uid}` | ends one of `now`: `204`, `404` `unknown` |
| `PUT /{token}/net/{id}/account` | sets the login, turns the network on and signs in: below. `202` `{ "state": "connecting" }` |
| `DELETE /{token}/net/{id}/account` | signs out, turns it off and forgets the login: at once in the memory, then in every file. `204`; `500` `not-saved` when the disk refused, so that it is still in a file there. An empty `<data>/net-<id>.forget` then keeps later starts from using it, and they try again to delete it |
| `POST /{token}/net/{id}/account/name` | `{ "user" }`: a made-up name to begin with. Nothing is sent anywhere. 10 in a minute. `400` `kind` where a sign-in makes no account |
| `POST /{token}/net/{id}/account/show` | `{ "pass" }` of a name that is kept, with `Cache-Control: no-store`. The only answer with a password in it. 5 in a minute. `404` `no-account` for any other |
| `POST /{token}/net/{id}/signin` | tries the same login again; does nothing while it is `ready`. `202`, or `409` `off`, `stopped`, `signed-out`. 5 in 10 minutes and 20 in a day, counted for other devices apart from this computer |
| `GET /{token}/net/{id}/wrote` | `{ "from": [{ "at", "name" }], "hidden": [handle] }`: who wrote to the owner there (nobody hidden), and whom they hid: [what a source wrote](#what-a-source-wrote), below |
| `POST /{token}/net/{id}/wrote/read`, `…/wrote/hide` | `{ "at": "np_…" }`: what that source sent; or hides them: below |
| `POST /{token}/net/{id}/about` | `{ "at": "np_…" }`: what that source wrote about themselves, asked of them now: below |
| `POST /{token}/net/{id}/search` | `{ "q", "kind": "audio" or "any", "for", "first" }` → `{ "search": "ns_…" }`. `first`: **without a sign-in**, below. `409` with the state's word unless it is `ready`, `409` `no-search` while its state says `"search": false`, whatever else holds, `400` `no-search` where the driver has none, `429` with `Retry-After` after 20 in a minute (or the network's own lower number), `503` `busy` with 16 open |
| `GET /{token}/net/search/{sid}?after=&limit=&wait=` | `{ "items", "next", "done", "cut", "people" }`; waits up to `wait` ms (at most 10,000) for the first new row; at most 200 rows. `404` `unknown` |
| `DELETE /{token}/net/search/{sid}` | `204` |
| `POST /{token}/net/link` | `{ "link" }` → what a network's own link says, without asking anybody: [links](#a-networks-own-link), below |
| `GET /{token}/t/{h}/link`, `/t/{h}/{i}/link` | the link of an item's folder, or of one of its files: below |
| `POST /{token}/net/browse` | `{ "at": "nd_…" or "np_…" }`, `{ "network": id }` or `{ "link" }` (below), with `after` (the `next` of the page before) and `for` → a folder's list, 500 files a page. `400` `no-top`, `404`, `502` `unreachable`, `504` `no-answer` after 30 s. One list at a time for a network: the next waits, `503` `busy` after 30 s |
| `POST /{token}/net/items` | makes an item and begins to fetch: below |
| `POST /{token}/net/find` | searches every ready network with music for a song: [another copy](#another-copy), below |
| `GET /{token}/t/{h}/{i}/copy`, `PUT` | where a file comes from now; binds it to another copy: below |
| `GET /{token}/net/{id}/looking`, `POST`, `DELETE …/{lid}` | songs that are searched for again and again: below |

Each state also has `wrote`, a number that is another one whenever something was written to the owner or somebody was hidden. It says neither what nor who.

State: `off`, `signed-out`, `connecting`, `ready`, `stopped` (`why`: `gate`, it is closed; `plugin-proxy`, above) or `refused`, with `why` as a fixed word or `null` (`first-use` and `not-kept`: **without a sign-in**, below), `search` (below), `via` (`direct`, `vpn`, `proxy`, `closed`) and
`account` (`null`, or `kind`, `user`, `accepted`: did the network take it yet, and `auto`), which is for the owner's own screen. Never a password. `retryAt` is the time of the next try by itself, or
`null`. `whyUser` is the name that was refused or got no answer, or `null`: after a new login was refused, `account` is the one before it again.
`share.saved` is `false` while the settings (the login, on or off, and whether it shares) could not be read or written, and `share.leftSaved` while the list of what was left out could not. "Off" that could not be saved is
tried again every 10 s, also for `share`; a bridge that ends before that signs in, or shares, again at its next start. `why` when it is `refused`: `wrong-password`, `bad-name`, `elsewhere` (the same name signed in at another place), `silent` (three times in a row the server took the connection and said nothing for 30 s; behind a proxy that is not counted, and it is tried on), `home` (the server is at home, and all is held to a VPN or a proxy),
`denied` (a login the bridge made by itself, for any reason but its name),
`no-name` (no made-up name was taken, or its time could not be written down; a name the bridge made and the network took once, but refuses now for its password alone, lapsed and is somebody else's: another one is made, as many as for a new one) or `too-many-names`. Of these only `too-many-names` ends by itself, at `retryAt`, and `silent` and `home` when the way out changes; the others wait for somebody to press.

### What a source wrote

A driver's facts may say `profile` (a source can be asked for the words they wrote about themselves) and `messages` (people there can write to the owner). Both are `false` for a network without it, and the page then shows nothing of it.
**Reading only**: there is no route that sends a message or answers one, and nothing of it goes to a plugin. All four routes above are for a page on the bridge's own computer (`403` `not-this-computer`), name a source by the handle that a row of that page's own screen has (`404` `unknown`), and answer with `Cache-Control: no-store`.

- **Messages** are kept in memory only, for the account they were written to: at most 1,000 characters each, 20 of one source, 300 in all and 100 sources (the one quiet longest goes first; when all 300 are taken, the oldest of whoever wrote most). `…/wrote/read` answers `{ "messages": [{ "text", "cut", "at" }], "hidden" }`, `at` in Unix seconds. The network is told that each came, also one that is cut or not kept, so that it is not sent again. They are gone when the bridge ends, when the network is turned off or the login forgotten, and when another account signs in.
- **Hiding** a source (`204`) drops what they sent and keeps nothing more of them until the bridge ends. At most 1,000 are hidden: past that it is `409` `full`, and none of the earlier ones is shown again.
- **About** (`{ "about", "cut" }`) is asked of the source at this request and at no other time, through [the gate](#the-gate) like everything else, and is not kept: at most 4,000 characters. A picture that comes with it is passed over unread. `400` `no-about` where the driver has none, `409` with the state's word unless it is `ready`, `503` `busy` while another is asked, `429` `limit` after 20 in a minute, `404` `gone` or `hidden`, `502` `unreachable`, `504` `no-answer` after 20 s.

All text is plain: control characters and those that turn text round are taken out, at most 60 lines and no two empty lines in a row. Make no link of it and load nothing for it. Neither a name nor a text of it is in the log.

**The login.** Only a page on the bridge's own computer sets, shows or forgets one, as with [the gate](#the-gate): `403` `not-this-computer` for any other. The body has always `kind` and `share`
(`false` where the network's driver cannot share), and by kind:

| `kind` | and | |
| --- | --- | --- |
| `own` | `user`, `pass` | an account the user has |
| `kept` | `user`, and `pass` or `"make": true` | one name for good; with `make` the bridge makes the password. Only where the first sign-in makes the account |
| `fresh` | nothing | a new name and password at each start of the bridge, in the memory only. Only where the driver's facts say `newEachStart` |

`400` `kind`, `share`, `user` (not of the form the network takes), `pass` (empty, over 128 bytes, or with a control character), `make`, `key`. `409` `stopped` while the gate is closed or everything goes through a proxy that a plugin suggested,
also when that comes between the request and the first use of the login: then nothing was sent, and the bridge holds nothing of it. The same with `409` `unchecked`, when the owner's proxy could not be greeted and checked in 45 s, or when "forget" or `"share": false` came while it waited: they do not wait for it. `500` `not-saved`: a password that the bridge makes is
written down before it is sent, and when that fails it is not used. The same word for any login while the file with the one before cannot be read: nothing is written over what was not read. The same word when the gate closed in between and that password could not be taken out of the file again. `429` with `Retry-After` after 5 sign-ins in 10 minutes or 20 in a day.
`409` `too-many-waiting` for one more made password while 8 wait for an answer (below). The ways out: `signin` until one is answered, `make` again for a name that waits, any other login that is taken, or forgetting them all.

A typed login is written once the network took it. Until then the account before it stays in the file, and is there again when the new one is refused. A made password is written before, as not yet taken: a
bridge that ended in between tries that same login again and makes no second name. While the network has neither taken nor refused it, it stays in the file beside whatever is tried after it, and is there again
when that is refused or the gate closes; it goes once a newer login is taken. `make` for a name that has a made password uses that one. A bridge makes at most 3 `fresh` names in an hour and 12 in a day for a network, also when it starts again and again.

The login is in `<data>/net-<id>.json` and nowhere else, as plain text, because the network wants the password itself. On Linux, macOS and Android the file is readable by the owner's account alone. On Windows it has the rights of
the data directory, as `pairing.json` has: whoever may read that directory can read it. Any program that runs as the owner can read it everywhere.
Of a `fresh` name only the times are written. Nothing of a login is in the log, the library, its copy, or what another Mote gets.

**Is it searched.** `"search": true` in `PUT /net/{id}` is the page's word that a plugin which is on names this network; `false`, that the last one left. It is `false` until a page says it, is kept over a restart and a "forget", and
holds for the whole bridge, not for one browser. **The bridge cannot check it**: it keeps the plugins' packages and never looks into them. While it is `false`, `POST /net/{id}/search`, with `first` too, and `GET` and `POST /net/{id}/looking` answer `409` `no-search`;
`/net/find` leaves the network out, and answers the same when no other is left. Nobody is asked, no song is noted and no name is made. A search that was under way ends with the rows it has. The bridge looks for no other copy there by itself, and the songs that are looked for each hour stay on
their list and wait; `DELETE …/looking/{lid}` works. **Nothing is connected or disconnected by it**: items, lists of folders, files and transfers go on, and the network is turned off with `{"on": false}` alone.

**Without a sign-in.** A driver may say `"makesName": true` in its facts; none of today does. Nobody is asked to sign in to such a network: the bridge makes a name and a password when the owner first presses for it.
No start, no timer and no request without `first` does that. Until then its state is `"on": false`, `off`, `why` `first-use`: nothing is connected, and such a press turns it on.

**`first` is the page's word that the owner pressed for this network, here.** It says nothing about plugins: that is `search`, above. A search takes it, and `POST /net/browse` with a [link](#a-networks-own-link).
A plain `{"on": false}` is the owner's own "turn off": `why` is `null`, and it stays off for every browser, also when a plugin comes or goes, until somebody turns it on (`{"on": true}`; without a login that is `first-use` again). "Forget" deletes the login and is an "off" like that.

`first` in the body of a search says how the owner asked for it: `"typed"` (their own words, sent with Enter or once they stood still) or `"pressed"` (a press that searches this network).
The page sends it for these alone, never for a search that it or a plugin makes by itself. `400` `first` for another value, with `kind` `any`, and for `"pressed"` beside `for`: a plugin's search may be the first only with
typed words. For any other network it changes nothing. For one with `makesName` that is not `ready`, the bridge does this before it searches:

1. `409` `off` when the owner turned it off; `403` `not-this-computer` from another device while there is no login that the network has taken.
2. It asks the gate. `409` `choose`: how torrents connect is not chosen yet; say so or open that choice, and search again after it. `409` `starting`: the bridge waited 5 s and still has no certain way out.
   `409` `stopped`: any other reason (`_gate` says which). In all three no name was made, nothing was sent and nothing was turned on. `stopped` is also the answer when the gate closed later than that, be it for a moment: the state is `first-use` again.
3. It turns the network on. A login that is there is used. Without one it makes a `kept` name and a password, with `share` `false`, writes them down (`500` `not-saved` when it cannot: then they are not used) and signs in. Behind the owner's proxy that waits for the look at it; `409` `unchecked` when that did not come. A name that was not sent is none of the three below.
   A search that comes meanwhile, from this browser or another, waits for the same sign-in and makes nothing.
4. It waits until the network has answered, at most 15 s for all of this, and searches. `409` `connecting`: not yet; send the same search once more when the state is `ready`. `409` `refused`: `why` in the state says it. `409` `signed-out`: a login was forgotten here, and the owner has to sign in.

A name that somebody has, or whose form is not taken, is replaced by itself after 15 s and again after 120 s; then the state is `refused`, `no-name`. The owner's next press may try again. A bridge makes at most 3 names in an hour and 12 in a day,
together with the `fresh` ones and counted over restarts: `429` `too-many-names` with `Retry-After`. When the network refuses the login for any other reason the state is `refused`, `denied`, and the bridge never makes a name there again: not after a restart, an update, "off" and
"on", a plugin that comes back, or "forget". An account that the owner sets still works. A login that the network took once is never replaced, and none is made after "forget", whoever made the login that was forgotten. A login without an answer is used again at the owner's next press, not at a start, nor when the gate opens again after it closed meanwhile or torrents connect another way since (`first-use` again).
After `silent` such a press counts as a press on "sign in", with its limit.

Without a place that lasts (`--no-cache`, or another bridge has the data directory) a password that nobody saw cannot be kept: the network is `off` there with `why` `not-kept`, and `first` does nothing. An account that the owner sets works for the run.
When its record makes no sense, or cannot be read, it is off as if the owner had turned it off. After one that made no sense no name is made: it may have said so. While it cannot be read a first press answers `500` `not-saved`.

In a network's state `account.auto` is `true` when the bridge made the login by itself, and is left out otherwise. `first` is `true` when the page should tell the owner that people there share: from the first song of this network that is whole and was looked over,
through such a login, until `asked`; also after a restart; never while `share` is on. The bridge turns sharing on for such a login only at `"share": true` from this computer.

**Sharing.** Music that is here, kept or only cached (also a song that was tried once), and only through an account whose `share` is on. One rule decides for each file, `shareable` in `net/share.rs`. `state`
in a row is `shared`, or the first of these that holds:

| `state` | |
| --- | --- |
| `private` | of a private torrent, or the bridge cannot tell |
| `tracker` | its torrent has or had a tracker that is not on Mote's public list: a stored one, one that was too long or too many to store, or one that another Mote held back or could not tell of |
| `other` | no page named it as music, its ending is none of music, or its first bytes do not fit its ending |
| `part` | not all of it is here and checked |
| `asked` | it is here because another Mote asked for it, and the owner has neither played nor kept it since. To make it warm, or to add its torrent, is not enough. While the book of requests cannot be read, every file |
| `left` | the owner left it out: the file, its item, or its artist |
| `unsure` | what was left out cannot be read, so nothing is shared |
| `untold` | nothing above, but nobody can tell whether its torrent has such a tracker, or who asked for the file: it was added by its id alone, an older bridge added it, or a Mote before 0.11 gave it. The owner may vouch for it (below) |

| Route | |
| --- | --- |
| `PUT /{token}/net/shared/names` | how the page says what is music: `{ "<h>": { "kind": "music", "artist", "album", "year", "files": { "<i>": "01 Title" } } }`, or for a file with an album, a year or an artist of its own, as in a discography, `"<i>": { "title", "album", "year", "artist" }`, where the item says what is missing; `"artistShown": false` beside an `artist`, of the item or in a file's object, when the page knows that artist only from where nothing may go out, as a torrent's name (below); or `{ "kind": null }` (or another word) for what is none. At most 256 KiB, more in more calls. `200` `{ "taken", "saved" }`: private torrents, what is not here and what has no file of music are not taken. An album or a title that is the torrent's own name, a path in it or one of its file names with the ending is dropped. When a file loses an artist who was left out, the file itself is left out in the same step. An unknown artist, album or year is `null` or left out. `409` `names-full` over 20,000 items or 16 MiB, `left-full`; `500` `not-saved` while what was left out cannot be read |
| `GET /{token}/net/{id}/shared?after=&limit=` | `{ "items": [{ "h", "i", "as", "artist", "artistShown", "length", "state" }], "next" }`: every file here with an ending of music, at most 500. `as` is the name others would see, `null` when there is none. `artist` is for the owner: the file's own or its item's, `null` when no page gave one, and `artistShown` is `false` when others are not told |
| `GET /{token}/net/{id}/shared/summary` | `{ "albums", "songs", "bytes", "left", "untold", "why" }`, also signed out, so that the sign-in can say it before. `untold` is what would be shared too if the owner vouched for it: `{ "items", "albums", "songs", "bytes", "all" }`, where `all` stands for exactly these songs. Nobody is contacted |
| `POST /{token}/net/shared/vouch` | the owner says that others may have what nobody can tell of: `{ "h" }` for one item, with `"files": [i]` for only these of it (each must be `untold` now, else `409` `changed` and none is taken), or `{ "all" }`, as the summary gave it, for all that they saw there. It holds for exactly the songs that are `untold` at this press: what was not whole, left out or without a name then stays as it is. `{ "items", "songs" }`: how many it changed. `409` `changed` when these are not the same songs under the same names any more: ask again and show it again. Never for one of a private torrent (`409` `private`), or known to have or have had a tracker off the public list (`tracker`); a file that another Mote is known to have asked for stays `asked`, and when every song of the item is, `409` `asked`. A later `&x.mote=part` takes the word back. What was left out stays out |
| `PUT /{token}/net/shared/{h}`, `…/{h}/{i}` | `{ "share": bool }`: leaves an item or a file out of every network's sharing, or puts it back. `{ "saved" }`: it holds at once, and `false` says that it is not on the disk yet. `409` `left-full` over 10,000, `left-unreadable`, or `artist-left` with `"artists"`: which of the song's artists, or of the item's songs, were left out and have to be shared again first; `500` `not-saved` |
| `PUT /{token}/net/shared/artist` | `{ "artist", "share" }`: the same with everything by an artist, also what comes later: every file whose own artist or whose item's artist it is, so also a song with a guest on their album, and one by somebody else on it. The answer to `false` is `{ "saved", "took" }`: how many songs this press left out that would have been shared or could be vouched for, but for those left out already. They are left out at once, also when nobody waits for the answer; the count comes after. Capitals, spaces beside each other and the Unicode form of a letter do not matter. `409` `no-artist` for "Unknown Artist", the name shown for what has none: leave out the items |
| `POST /{token}/net/shared/gone` | takes everything off the list of what was left out that is not here any more: `{ "dropped", "saved" }`. Artists stay. One torrent that is gone can be put back by its id too. What a network brought is out again only when the owner says so, once it is fetched anew; what is then looked for and found may be shared as well |
| `POST /{token}/net/shared/looked` | the owner has seen that what they had left out is lost: `204`, that file is set aside, and sharing goes on |

`true` in these, `vouch`, `gone` and `looked` are only for a page on the bridge's own computer (`403` `not-this-computer`); to share less, any page may ask. `share` in a network's state is `on`, `why` (`null`, `unnamed`: no page has said what
is music yet; `left-unread`: the file cannot be read for now; `left-unreadable`: it makes no sense, and the owner has to look), `saved` and `leftSaved` (above), and the numbers of the last list that was made (0 while `why` begins with `left`).

A name is `Music\<artist>\<album> (<year>)\<title>.<ending>` and made of what the page gave alone. The bridge never puts a torrent's name, a path in it or a source's folder there; the page must not give them either.
`\`, `/`, `:`, `<`, `>`, `|`, `?`, `*`, `"` and control characters become `-`, characters nobody sees go, and each part has at most 255 bytes. A part with an id in it, as 40 hex digits or a word of 32 letters, also with signs between them, is dropped.
A name that Windows keeps for a device gets a `-`: `CON-`. Names of what is gone are forgotten within a minute. While `net-names.json` makes no sense no item has a name, so nothing is shared until the page has sent them again.

**An artist others are not told.** With `"artistShown": false` (only `true` or `false`, else `400` `artistShown`; left out is `true`) others get "Unknown Artist" for that file, or for every file of the item without an artist of its own. Neither that artist nor the item's hidden one is in any part of the file's name: an artist, an album or a title with either in it, as whole words, becomes "Unknown Artist", "Unknown Album" or "Track 3", also for a song by a guest and whatever the song says itself. The bridge still goes by the name when an artist is left out, for `took`, and when a name is corrected, and tells it to the owner's page alone.

**What goes out.** While `share` is on, the network is `ready`, and the gate is open, others can search what is `shared`, list it and fetch it, through the network's driver. The driver gets names and sizes, never a path, an id or an open file.
- What others see is made anew at once after the owner changed something. A change that nobody pressed, such as a file deleted by hand, may stay in the names for 60 s. A driver makes its link first and asks for the names again just before it writes them (`Names::now`). What is on its way by then is out: names that others already have cannot be called back.
- The names of the list before are understood for 10 minutes more, but no longer once an artist was hidden.
- Whoever asks for a file gives a name. It is compared as a whole with these names, and `shareable` is asked again when the file goes into the line, when its turn comes, and of all that waits or goes out every 5 s. A name that is on no list and a file that may not be shared (any more) get the same answer, not shared, also when the line is full: only a file that may be shared is told so. (How long the answer takes may differ.)
- One person asks for at most 120 files and 20 lists a minute; `too-many` is then the answer to any name. All together get 5 lists a second. The same wish again joins the look at the file that is under way, and one file is looked at for a person at a time.
- `slots` at once for a network, one for a person; the same address is one person. 100 wait, 20 of one person. Each person's first song comes before anybody's second, and who has just had one is behind the others. A wish that is not repeated in 30 minutes ends, and so does a turn that is not taken in 90 s.
- The bridge's upload limit (`upLimit` in `/settings`), if the owner has set one, holds for songs and torrents together; the network's `limit` holds as well. A paired page may raise `upLimit` through `PUT /settings`, as before; the network's `limit` only a page on the bridge's own computer.
- While something played here waits for its data nothing goes out. Who takes less than 64 KiB in 2 minutes of waiting for him is given up, or less than 512 KiB while somebody else waits. Time in which a limit held him back does not count.
- A search is answered with at most 100 songs, 5 times a second, and not under 3 characters.
- A file that somebody fetches is not evicted, and a move to the keep directory waits for it, for at most 30 minutes, then it is cut; so does the cache's own cleaning. Only when the cache is over its limit, nothing else can go and its disk has under 2 GiB free, it is cut and goes.
- It is cut, and whoever waits is refused, before the route answers: when a file, an item or an artist is left out, an item is no music any more, a tracker off the public list becomes known, the owner deletes the file, moves it back into the cache or takes another copy of it, `share` or the network is turned off. When the gate closes, at once. What waits in this computer to be sent is dropped too.
- `uploads` in a network's state is `{ "now", "waiting", "slots", "limit" }`, numbers. `today` and `week` count whole songs and people, by the day in UTC, a week from Monday; only these numbers are stored, so after a restart a person counts again. To forget the login takes them away too. `as` is the name others see.

Known limits. A pasted magnet with a tracker counts as complete, and one with `x.mote=all` and none as having none, whoever wrote it: one copied out of a Mote before 0.11 may lack a tracker without saying so. And when `net-names.json` was damaged, an artist who was left out is only known by the name it had then: under a corrected name their songs are shared again.

**Handles.** `nf_…` (a file), `nd_…` (a folder) and `np_…` (a source) are random and say nothing. One is good only for the `for` it was
given to (22 characters of base64url, which the page makes anew for each plugin at each start; left out for the owner's own screens), for 2 hours
unused, and until the network is turned off or the bridge ends. `fromName` in a row is the source's name there: the page never gives it to a plugin.

**`POST /{token}/net/items`** has two bodies, of at most 128 KiB:

- `{ "folder": "nd_…" }` or `{ "files": ["nf_…"] }` (1 to 200 of one folder), with `count` and `size` (what the user agreed to; `409` `changed` when it is
  something else now), `mode` (`warm` when left out), `for` and `by` (a plugin's id); with `files` also `want`: for each of them, in their order, the song it is (below) or `null`;
- out of a library document: `{ "h", "nw": { "n", "s", "d", "k" }, "list": [[name, size]], "select": [i], "mode" }`. Everything is checked as a row of the network is, and
  then `h` must be the id of exactly that: `400` `id`. So no document can put other files behind an id. A third element of a list's entry is the name's own bytes in hex, when they were not UTF-8.

The answer is the item as in `GET /state`, and here alone `nw`: `n` the network, `s` the source, `d` the folder, `k` 16 random bytes made with the item. `409` `too-large`, `cache-off`, or the state; `507` `disk`; `400` `one-folder` or `kind` (a file whose ending may not be
fetched from this network).

**An item's id** has 40 hex digits like an info-hash and is no torrent's: `GET /state` says `"net": "<network>"` for it. It takes the same routes, `/t/{h}…`,
`/downloads`, tickets, and counts against the cache limit. The differences:

- `POST /t` with a magnet of that id answers the item and asks no tracker. When only the library says that it is one, `409` `net-item`. `POST /health` leaves such ids out.
- `GET /t/{h}/{i}` of a file that still arrives gives what is here and then waits. `503` with `x-mote-status: queued`, `Retry-After` and the body `in line, place 7` (or `in line`) when the source
  lets it wait. When the bytes are not here and its network cannot fetch now, `503` with the word of its state as `x-mote-status` and as the body: `off`, `signed-out`,
  `refused`, `stopped` (the gate is closed), `no-driver` (this bridge does not know the network), or `connecting` with `Retry-After` when its server does not answer. Bytes that are here are
  always given, and a read that waits past them ends when its network is turned off, signed out or refused; while the gate is closed it waits. An answer that needs the source begins with its first
  word, or after 5 s. `?peek=1` never fetches what is paused: it ends after the bytes that are here. A play asks the source again at once, whenever its next try was due.
- `/downloads`: an item has `net`; a file's `status` may also be `asking`, `queued` (with `place`), `stopped` or `failed` (with `why`: `offline`, `refused`, `full`, `gone`, `unreachable`, `changed`, `slow`, `cut`, `limit`, `disk`). `moved` and `arrived`: [another copy](#another-copy).
- What does not arrive is asked for again after 1, 5, 15 and 60 minutes, then each hour for a day. `refused`, `gone` and `changed` are not asked again by themselves, with one exception: what was asked, in their line or arriving when the bridge cut it off itself (stop, a pause, the gate, another way, the network off, a restart) may be refused at the next ask by somebody who still has the old one. That one refusal is asked once more, 45 s later; the next one stays. A file of another size than the list said, or with other first bytes than its ending has, or with a wrong check value, is `changed`.
  A file is `complete`, and is kept, only after that look over all of it, also when the bridge ended or the network was turned off in the middle; until then `GET …/have` says `checking`.
- A source that takes the connection and says nothing about the file for a minute (unless the file waits in a line there), or stops in the middle of it for two, is given up as `slow` and asked again as above.
- Turned off, or stopped by the gate, a network ends its searches, lists and transfers at once: a request that waits for a list gets `409` with the state's word, and makes no item.
- An unfinished `warm` or `keep` file holds its place in the cache only while it can go on: not while it is paused or failed, nor while its network is off, signed out, refused or not in this bridge.
- `POST /downloads/stop` with `{"except":"watched"}` counts an item's files in `paused` and `pausedLater` like a torrent's.
- `GET /t/{h}/{i}` has an `ETag`, which is another one when the file comes from another copy. `If-Range` with one that no longer holds gets the whole of the file that is there now.
- A kept file that is gone from the keep directory at a start, or has another length, is no longer kept: its mode is `stream` again.
- `PUT /t/{h}/{i}/mode` with `stream` stops the fetch of a file that nobody reads.

#### A network's own link

A network may have links of its own, as torrents have magnets. Its facts say so: `link` is `{ "scheme", "says" }`, or `null`. `says` is `where` (a person or a server, and a folder or a file there) or `what` (a file's check value, size and name, whoever has it).
The driver alone reads and writes them. No two networks have one scheme, and none has `http`, `https`, `magnet`, `mote`, `file`, `data`, `blob`, `content` or `javascript`. The examples are of the invented network of the tests.

**`POST /net/link`** `{ "link": "example://example-person/Music/Example%20Album/01%20First.flac" }`, for every page with the token, also while the network is off. It connects to nobody and writes nothing:

```json
{ "network": "example", "says": "where", "folder": false, "from": "example-person", "name": "01 First.flac",
  "link": "example://example-person/Music/Example%20Album/01%20First.flac" }
```

`from` is the source's name (`null` for `what`), `name` that of the file or of the folder, `link` the link as Mote writes it. `400` `link` for all that is no such link: over 2,048 bytes (as it came, or as Mote writes it), a character nobody sees, an escape that is none,
a name that is empty, `.`, `..`, over 255 bytes or has a separator in it, a folder over 16 parts or 1,024 bytes, a source of another form than the network's names. `404` `no-driver`: no network here has that scheme. `409` `own`: it names a login of this bridge there. `500` `not-saved`: the network's record cannot be read, so nobody can tell that.
No refusal repeats a part of the link, and nothing of it is logged.

**`POST /net/browse`** `{ "link", "first": "pressed" }` opens one: the answer is the folder's list as for a handle, for the owner's own screen, and `linked`, the row of the file that the link names, also when it stands on a later page; `null` for a folder, or when the file is not there. What follows goes by the handles in it: `POST /net/items`, and the next page by `{ "at": folder, "after": next }`.
Only from a page on the bridge's own computer, connected or not: `403` `not-this-computer`. `first` is the owner's press on the link, exactly as **without a sign-in** describes it for a search, with the same refusals; whether the network may be searched does not matter. Without `first` nothing is connected that was not: `409` with the state's word.
`400` `no-list` for a link that says `what`: there is no place to list. `400` with the key for `at`, `network`, `after` or `for` beside `link` (no plugin opens one), and `400` `first` for any other value, or beside a handle. The refusals of the link as above, and those of any list.

**`GET /t/{h}/link`** and **`GET /t/{h}/{i}/link`** answer the same as `/net/link`, for an item's folder or for a file where it comes from now. For every page with the token; the page never gives it to a plugin. It names the source and its folder (a folder's own name is passed on as it is), and never as the source a login of this bridge (`409` `own`, for an item out of a library that was made where the source was somebody else), a path here or an address of this computer.
`409` `no-link`: the network has none, a name was not UTF-8, the link would be too long or would not lead back to the same thing, or it says `what` and is asked for a folder. `404` `unknown` for a torrent, `404` `no-driver` when the bridge does not have the network.

#### Another copy

A song (`want`) is `{ "artist", "title", "album", "no", "duration", "q" }`: what the page read in the song's tags. `album`, `no` and `duration` (seconds) may be left out or `null`; `q` is the lowest quality that will do:
`full` (without loss), `high` (from 256 kbit/s), `good` (from 160) or `low`. Texts of at most 200 characters, no other key: `400` `want`. It is never taken out of a library document, which has no key for it.
What lets the bridge act by itself is pressed on its own computer, as with a login: `403` `not-this-computer` for `find` with a file, `PUT …/copy`, `POST` and `DELETE …/looking`, and a `want` in `/net/items` from any other. Reading, and `find` with a song alone, are for every page with the token.

**`POST /net/find`** takes `{ "h", "i" }` for a file of an item, `{ "h", "i", "want" }`, or `{ "want" }` alone, and searches each network that is ready, has search and carries music, for artist and title:
`{ "searches": [{ "net", "search" }] }`. The rows come as those of any search (`GET /net/search/{sid}`), in the order in which they arrive, and each has `fit`: `same` (the check value says that it is the same file), `size` (the song, and as many bytes as the file has), `song`, `lesser` (the song in a
lower quality, or one that nobody can tell) or `null`. The page sorts them. With `h` and `i` the song is noted with the file. That is the press which allows the bridge to go on with another copy of it by itself. `400` `want` when nobody said what song it is; `400` `no-search` when no network can, `409` `no-search` when each that can has `"search": false`.

A row is the song only when nothing speaks against it: its name is the title, beside it only the artist, the album, a number in front, guests (`feat.`) and words about the file; the artist is a folder, a part of its name, or a part of the file's name; words such as `live`, `remix`, `cover`, `instrumental` or `edit` stand in the file's name, also among the guests, only when they are the title's, the artist's or the album's, and in a folder only when that folder, or a part of its name, is one of these three; an album with such a word is in the path;
and the lengths are known and at most 2 s apart, or size and ending are those of the file. When in doubt it is not.

**`PUT /t/{h}/{i}/copy`** `{ "file": "nf_…" }` binds a file to a row that the owner's own screen was given in this run; a plugin's handle is `404` `unknown`. The item, its id and the file's number stay. Bytes of two people are never mixed: unless it is the copy the file has already, or both have the same size and the same check value, what is
here is deleted, the file begins anew with the new length, and a read that was under way ends with an error. An answer that had not begun is `503` with `x-mote-status: changed` and `Retry-After`. With the same check value the bytes stay and a read goes on.
`404` `unknown`; `409` the word of that network's state, `kept` (a kept file stays what it is), `busy` (it is being moved or deleted), `kind` (sound for sound, film for film…), `too-large`; `507` `disk` when the old bytes could not be deleted: then the file stays with the old copy; `500` `not-saved` when it was left out of sharing and that cannot be noted for the new copy: the same.
The answer, also of `GET`: `{ "copy", "want" }`; `copy` is `[network, source, folder, name, size]`, or `null` while it is the one that was listed first. A file's name has the new copy's ending. A file in `GET /state` has `moved`.
The mode stays: a file in mode `stream` that nobody plays is bound and not fetched, so a page that wants it here sets its mode too. A player that asks again with `Range` alone, without `If-Range`, as most televisions do, gets the new copy's bytes at that place, and the bridge cannot tell; a page loads the file anew when it sees it in `_dl.moved`.

**By itself** the bridge goes on with another copy only for a file that has a `want`, that somebody plays or that is `warm` or `keep`, that is not paused, and whose source failed: for good, once with nothing of it here, or four times in a row with something here.
It takes only `same`, `size` or `song`, never a source it gave up for that file before; when there is only a `lesser` one, the file stays failed with its reason and the owner decides. Nor one that is too large for the length its row says (1.2 MB a second without loss, else 80 KB, and 32 MiB for pictures). In one run of the bridge it is one such search a minute in all and one an hour for a file, within the network's 20 searches a minute. Nobody is asked while the gate is closed, the network is off or signed out, or after "stop all" (then only for what somebody plays).
`_dl.moved` lists the last 20 as `{ "h", "i", "at" }` (ms), until the bridge ends. It names nobody; `GET /t/{h}/{i}/copy` does, for the owner's own screen.

**Looking.** `POST /net/{id}/looking` takes the same body as `/net/find` and answers the entry `{ "id", "want", "last", "next" }` (with `h` and `i` when it is for a file; times in Unix seconds). The network is asked at once and then once an hour, also over a restart: the time is written down before it is asked, and what cannot be written is not asked.
`GET` → `{ "items", "max": 10, "every": 3600 }`. The same song again is the entry that is there. `409` `too-many` for an eleventh, `409` `cache-off`, `400` `no-search`, `500` `not-saved` (then it is not on the list; after a `DELETE` it is only still in the file). What fits is fetched as `warm`: as the file's other copy, or as an item of its own, whose `h` and `i` the entry then has. A file in mode `stream` becomes `warm` with this press (`409` `too-large` when it is larger than the cache's limit): its own source is asked first, and another copy takes its place only after that one failed. One that waits, or that was set back to `stream` since and has not failed, stays. A file that is in an item already is only marked `warm`; one that is paused or failed there, or that comes from another copy, stays as it is, and the entry too. What is here of a `warm` or `keep` file is given up only after its source failed for good or four times in a row.
**Left out of sharing** stays out: a file that was left out is so with every copy it comes from, and the place it comes from now is left out too, as an item of its own, also when the owner leaves it out only then; to share it again takes back both. Whether a song that is looked for without a file is one that was left out, nobody can tell once it comes from elsewhere: while any single song or album is on the list of what was left out (an artist alone is told by the names), what is found is `left` too, until the owner shares it (`PUT /net/shared/{h}/{i}`).
The entry leaves the list when the file is whole and was looked at, and `_dl.arrived` has `{ "id", "h", "i", "at" }`, the last 20; or when the file is deleted. One that turns out to be another file is looked for again after the hour. What is found after the entry was deleted, or after "stop all", begins nothing. To forget the login does not end it, but nobody is asked while signed out.

The most the bridge takes from strangers: 2,000 rows for a search, 100 of one source and 500 sources; 2,000 files in a folder; names of 255 bytes, paths of 16 parts; 64 MiB of
memory for all of it (32 on Android), also for a list that still arrives, which is then `cut`; the oldest list kept for its next page goes first. A name reaches the disk in the keep folder only, cleaned as a torrent's.

## This bridge and its settings

Added in 0.5. Older bridges answer `404` here; the page then says so and offers the release page.

### `GET /{token}/bridge`

```json
{
  "version": "0.5.0", "os": "windows", "arch": "x86_64", "pid": 4120,
  "started": 1797800000, "uptime": 8040, "site": "https://mote.watch", "port": 50123,
  "origins": [ "https://mote.watch", "https://jaminb.github.io" ],
  "lan": { "on": false, "address": null, "sitePort": null },
  "persistent": true,
  "dirs": { "data": "C:\\Users\\a\\AppData\\Local\\Mote", "cache": "…\\Cache", "keep": "…\\Downloads\\Mote" },
  "cacheLimit": 20000000000, "cacheDefault": 20000000000,
  "traffic": { "down": 2400000, "up": 1024, "fetched": 3000000000, "uploaded": 1000000, "peers": 12,
               "connecting": 40, "connects": { "tried": 2210, "made": 201 } },
  "torrents": { "known": 30, "loaded": 4, "live": 2 },
  "renderers": 0, "tickets": 0,
  "wants": { "can": true, "why": null },
  "settings": { "cacheLimit": null, "downLimit": null, "upLimit": null, "fetch": true, "discover": true,
                "lan": false, "dht": true, "localDiscovery": true, "upload": true, "peerLimit": null,
                "autostart": true, "trackerList": true, "fromMotes": true, "incoming": false,
                "peerPort": null, "health": true, "meet": false, "sharePlugins": false },
  "running": { "…": "the same fields, as in effect now", "peerLimitInEffect": 250 },
  "locked": [], "pending": [],
  "live": ["cacheLimit", "downLimit", "upLimit", "fetch", "discover", "autostart", "trackerList", "fromMotes",
           "health", "meet", "sharePlugins"],
  "atStart": ["lan", "dht", "localDiscovery", "upload", "peerLimit", "incoming", "peerPort"],
  "install": { "state": "installed", "path": "C:\\Users\\a\\AppData\\Local\\Programs\\mote\\mote-bridge.exe",
               "autostart": { "supported": true, "on": true } },
  "update": { "can": true, "why": null, "phase": "idle", "found": null, "result": null, "error": null,
              "received": 0, "total": 0 },
  "trackerList": { "on": true, "entries": 20, "onList": 19, "perTorrent": 8, "age": 3600 },
  "incoming": { "on": false, "port": null, "listening": false, "peers": 0, "reached": false },
  "health": { "on": true, "trackers": { "usable": 11, "answering": 9 }, "peak": 11744051 },
  "fromMotes": { "on": true, "available": true, "why": null, "listening": false, "connections": 0,
                 "joined": 0, "attached": 0, "pieces": 0, "bytes": 0, "failed": 0 },
  "meet": { "on": false, "port": null, "waiting": null, "heard": null },
  "door": { "on": true, "open": true, "port": 16683, "inUse": [], "why": null, "told": true, "last": [],
            "unreadable": null }
}
```

- `down`/`up`: bytes per second now; `fetched`/`uploaded`: bytes since this process started.
  `peers`: peers connected now. `connecting` (0.8.0): peer connections being opened now, over the running
  torrents. `connects` (0.8.0): TCP connections to peers `tried` and `made` since librqbit's session started.
- `lan.address`: the IPv4 address other devices use, only with LAN mode on.
- `origins` (0.10.1): every origin this bridge answers beside the `--lan` ones: the site's, then its second built-in address; one
  with `--site`. A page that offers to go on at Mote's other address looks here first.
- `heldBy`: the process id of another bridge that holds the data directory, so this one runs in a
  temporary directory without settings (`null` otherwise). Read from `<data>/bridge.pid`.
- `dirs`: for display only; the page can never send a path. `data` and `keep` are `null` without a
  persistent data directory.
- `settings`: what is saved; `null` without a persistent data directory (`--no-cache`, or another
  bridge holds it), or when an unusable `settings.json` could not be moved aside. `running`: what is in effect. `pending`: start-time fields whose saved value differs
  from what runs (a restart applies them). `running.peerLimitInEffect` (0.8.0): the peers per torrent librqbit was
  given, the `peerLimit` in effect held to the open-file budget (below); not a setting, never in `settings`. `locked`: fields a start flag decides (`--lan` → `lan`,
  `--cache-limit` → `cacheLimit`); the page shows them but cannot change them. `autostart` is locked
  unless this is the installed copy.
- `fromMotes` (0.9): playing from paired bridges in numbers only: `on` (the setting in effect), `joined` (0.10: torrents
  that have lenders beside their peers now), `attached` (torrents a lender holds pieces of), `pieces`/`bytes` taken from
  lenders and `failed` requests, since start. Never a pair's name or address. `available` (`true`), `why` (`null`),
  `listening` (`false`) and `connections` (0) are always so from 0.10 on: before, playing from pairs went through a
  loopback connection that was one of the peers counted and not available on macOS and Android (`available` `false`,
  `why` `"owner-unknown"`).
- `trackerList` (0.8.0): the maintained tracker list in numbers only: `on` (the setting in effect),
  `entries` (on the list as last fetched), `onList` (of them, on the bridge's public list now: 20
  hours listed, 32 in all with the built-in ones; not how many torrents use them, since a torrent
  gets at most `perTorrent`, 8, and only those its check found usable), `age` (seconds since the
  last good answer, a `200` or a `304`; `null`: never). `null`
  without a persistent data directory, or when an unusable `trackers.json` could not be moved aside
  (then nothing is fetched in that run).
- `incoming` (0.8.0): incoming connections in numbers and booleans only. `on`: the setting this run
  started with. `listening`: librqbit's listener is bound (from librqbit's own session, the one source of
  truth), and `port` is its port (`null` when not listening): `on` without `listening` means the port could
  not be had and the run is outbound only. `listening` means the port is bound, not that it can be reached
  from outside. `peers`: live peers, over the running torrents, that connected in (0 when not listening).
  `reached`: a peer has connected in during this run (seen by a reading every 2 s over the running
  torrents' peers, gone ones too, so a short connection still counts while its torrent runs). Both read
  librqbit's own counter per peer address, which also counts an incoming attempt refused while every
  peer place was taken when that address was already known, so a peer dialed at that same address
  counts too (rare: an incoming peer's address is its outgoing port). Never an address.
- `networks` (0.11): the ids of the [networks](#networks) this bridge can speak, `[]` when it speaks none.
- `health` (stream health): its presence says the bridge answers [`POST /health`](#stream-health).
  `on`: the setting in effect. `trackers.usable`: the public UDP trackers this run found usable;
  `answering`: of them, those whose last scrape was answered. `peak`: the highest 10 s average download
  rate this bridge measured, bytes/s (`null`: none yet), kept in `index.json` as `line`.
- `door` (0.10.2): whether browsers on this computer may find this bridge without its link, see
  [`PUT /door`](#put-tokendoor). `null` where they never can: macOS, Android, inside an app, in a run
  without a persistent data directory, in a development build, with a `--site` other than https://mote.watch, and when
  the bridge runs as root, as administrator (elevated) or as a service of the system.
- `meet` (0.10): the [meeting point](#meeting-point-udp-6683); its presence says the bridge has it. `on`: the
  setting in effect. `port`: the UDP port that answers (6683), or `null` while it is off or when another program
  has the port. `waiting`: why no other device can use it although it is on: `"port"` (another program has UDP
  6683; the bridge keeps trying), `"network"` (this computer is on no home network and not on Tailscale now), or `null`
  (nothing is wrong, or it is off). `heard`: whole seconds since the
  last answer to a device other than this computer, `null` when there was none since it was turned on in this
  run. Never an address: the addresses to ask at are `addr` and `tailscale` of [`GET /share`](#get-tokenshare),
  there also while sharing is off.
- `install` (0.6): `state` is `installed` (running from the install path), `portable` (another copy:
  started with flags, `--no-install`, or the install failed), `dev` (a debug build) or `unsupported`
  (Android, in Termux) or `embedded` (inside Mote's Android app, which owns the bridge). `path`: the program's
  path, for display only; `null` when `embedded`. `autostart.supported`: this copy can start
  at login; `on`: the entry is there and names this program.
- `update` (0.6): see [`POST /update`](#post-tokenupdate). `can`/`why`: whether this bridge can update
  itself (`why`: `not installed`, `development build`, `unsupported system`, `no release key`,
  `no data directory`, and `host`: it comes with the app). `phase`: `idle`, `checking`, `downloading`, `verifying`, `ready`,
  `restarting`, `failed`. `found`: the signed version being installed. `result`: `latest` after a
  check found nothing newer. `error`: `network`, `signature` (unsigned, tampered, or a checksum that
  does not match), `replace` (the new program would not run or could not be put in place), `system`
  (no build for this system). `received`/`total`: download progress in bytes.

### `PUT /{token}/settings`

Body: a JSON object with any of the fields below (at most 4 KiB). Unknown fields, wrong types and
values out of range are refused with `400` and nothing changes. `null` returns `cacheLimit`,
`downLimit`, `upLimit` or `peerLimit` to its default; the switches take only `true` or `false`.
Answers with `GET /bridge`'s body. `409` without a persistent data directory.

| Field | Type | Applies | |
| --- | --- | --- | --- |
| `cacheLimit` | bytes, 500 000 000 to 2^50, or `null` (`cacheDefault` of `GET /bridge`: 20 GB; inside an app it goes by the disk, worked out at the start, when the last torrent goes from the cache, and when this goes back to `null`) | now | refused while `--cache-limit` is given |
| `downLimit`, `upLimit` | bytes/s, 16 384 to 1 000 000 000, or `null` (none) | now | librqbit's rate limiter (it cannot limit above 1e9) |
| `fetch` | bool | now | `POST /fetch` answers `403` `turned off in the bridge settings` when false |
| `discover` | bool | now | `POST /lan/ssdp` the same; also `POST /nearby/search` and `/nearby/ask` (`409`) |
| `lan` | bool | at start | as `--lan`; refused while `--lan` is given |
| `dht`, `localDiscovery`, `upload` | bool | at start | librqbit's DHT, local service discovery, uploading |
| `peerLimit` | 5 to 500, or `null` (250; before 0.8.0 librqbit's 128) | at start | peers per torrent, connecting or connected. On macOS, Linux and Android it is also held to what the open-file limit allows: that limit less 128 and less one per file of every torrent in the library (librqbit holds each open, paused torrents too), shared by 6 torrents (4 before 0.8.1; the 2 hot starts now count), at least 32; the setting too, and `null` then gives at most 128. A limit of 2^31 or more counts as none. `running.peerLimitInEffect` and the start's `Files:` log line say what it came to. Not a setting (0.8.0): each peer is asked for at most 32 chunks of 16 KiB at once (librqbit's default 128), so one peer gives about 2.6 MB/s at a 200 ms round trip, for every torrent; a torrent with few fast distant seeds may fetch slower than before |
| `incoming` | bool (default `false`, 0.8.0) | at start | accept BitTorrent connections from peers on `peerPort`, TCP only, on every interface (see [Incoming connections](#incoming-connections)) |
| `peerPort` | 1024 to 65535, or `null` (6684), 0.8.0 | at start | the TCP port for incoming connections; a save that turns `incoming` on, or moves its port while on, is refused with `400` `peerPort is the bridge's own port` or `peerPort is the share port` (the share listener's port, or 6683) |
| `trackerList` | bool (default `true`, 0.8.0) | now | the maintained public tracker list (see "The maintained list"): off drops its entries from the public list at once and fetches nothing; on uses the stored list again and fetches when due. It names nothing: the address is fixed |
| `fromMotes` | bool (default `true`; `false` before 0.11.4, 0.9) | now | A start of 0.11.4 that finds none stored stores one, before anything reads it: `false` where a bridge is linked already (`pairs` or `hosts` in `nearby.json`), else `true`. Play from other Motes that let this one stream (see "Playing from a pair"): off lets go of every lender at once and asks none; never for a private torrent. On every system from 0.10 on (before: Windows and Linux only) |
| `health` | bool (default `true`) | now | stream health (see [Stream health](#stream-health)): off answers `POST /health` with `403` `turned off in the bridge settings` and asks no tracker. It names nothing: the trackers are the bridge's own |
| `meet` | bool (default `false`, 0.10) | now | the [meeting point](#meeting-point-udp-6683): answer "which address do you see me at?" on UDP 6683 to devices on this computer's own networks. Off closes the port at once unless sharing needs it. It names nothing: no address, port or device |
| `sharePlugins` | bool (default `false`, 0.10.1) | now | From 0.11.4 only for older pages: what counts is `plugins` on each pair ([below](#put-tokennearbypairspid-09)). Here it is `true` while any pair has that on, and a change sets it on every pair there is; with no pair it stays `false`. One stored as on by an older bridge becomes `plugins` on the pairs there are at the first start, once. What it does: the list for a bridge the owner allowed also names the installed plugins by id, version and sha256 (see [`plugins`](#get-pairpidlistn24-hexetagetagm64-hex)). Never in a link's list. Off: that list is as before, from its next answer. It names nothing: no plugin and no bridge |
| `autostart` | bool (default `true`) | now | start at login; refused (`autostart needs the installed bridge`) unless this is the installed copy. The bridge changes the start-at-login entry first; if that fails, `500` and nothing is saved; if saving fails, the entry is put back |

The bridge writes its own serialisation of the checked values to `<data>/settings.json`
(`{"v":1, …the fields…}`, via a `.tmp` file and a rename; `trackerList` and `health` only when `false`, `meet` only when `true`, `fromMotes` once it was chosen (at the first start), `sharePlugins` no more from 0.11.4 on,
`incoming` only when `true` and `peerPort` only when set, so a file a 0.7.x bridge can read stays
readable until the user changes one of them). An unreadable file, or one from another
version, is renamed `settings.json.unusable-<time>` and the defaults apply.

### `PUT /{token}/door`

Added in 0.10.2 (`door.rs`), Windows and Linux: the owner's choice whether browsers on this computer may get the
pairing by themselves, at [the door](#the-door-post-hello). Body, at most 64 bytes: `{"on": true|false}`,
`{"told": true}` or both, nothing else. It is saved, then the door is opened or closed, then this answers with
`GET /bridge`'s body; `400` for another body, `409` where `door` of `GET /bridge` is `null`, and for `"on": true` between
a [new pairing](#post-tokenpairingrotate) and the restart, `500` when it could not be saved (nothing changes then).

`open`, `port`: whether it is open, and where. `inUse`: ports that another program had when it was opened. `why`: why it
is shut although `on` is `true` and `unreadable` `null`: `untold`, or `ports` (none of the three was free; the next
`PUT /door` with it on tries again). `null` while it is being opened, up to 10 s after a restart.

`on` (default `true`): the owner's choice. `told`: the owner has seen on a page that there is such a thing, and how to
turn it off. **It opens only when both are `true`**: a page of a paired browser shows the notice and sends
`{"told": true}` once it was really on the screen, never before, and never for a plugin or a remote. `last`: when a browser was given
the pairing, at most the last 8 times (Unix seconds). `unreadable`: `door.json` or `settings.json` when that file could
not be used at this start; it then stays shut whatever `on` says. For `door.json` until `{"on": true}` is saved, for
`settings.json` until the next start that can read it.

It is kept in `<data>/door.json` (`{"v":1,"on","told","last"}`, through `door.json.tmp`), not in `settings.json`: a
bridge before 0.10.2 would set that file aside for a field it does not know. A `door.json` with anything else in it is
copied to `door.json.unusable-<time>` and replaced by one that says off, so the next start is off too; if it cannot be
replaced it stays, without a copy, and the next start finds it again. One that could not be read (another program had
it) is left as it is: off for this run, and until `on` is sent `{"told": true}` alone answers `500`.

A page will look on 16683, 21683 and 26683, so a save that moves `peerPort` to one of them is refused (`400`
`peerPort is a port where browsers look for the bridge`). One that was saved before 0.10.2 stays in use, other settings
can be saved beside it, and the door leaves that port alone.

### The gate

From 0.11.0 (`egress/`): whether anything goes out for torrents and plugins. It knows the owner's stop, a
VPN to hold to and a SOCKS5 proxy (`can` says what there is).

`GET /{token}/gate`, and `gate` in `GET /bridge` (and in the answers of `PUT /settings` and `PUT /door`):

```json
{ "v": 1, "can": { "stop": true, "vpn": false, "proxy": true, "test": true, "ask": false, "look": true, "why": "unsupported" }, "editable": true,
  "way": "direct", "why": null, "n": 1, "rev": 1, "set": false,
  "saved": true, "stop": false, "hold": null, "proxy": null, "names": "system", "vpn": "unknown", "hint": true,
  "remind": { "age": 86400, "n": 0, "never": false } }
```

`way`: `direct`, `vpn`, `proxy` or `closed`. `why`, always there: `null`, or for `closed` one word: `stopped` (the
owner's stop), `unreadable` (what was set cannot be read), `choose` (a new installation: the owner has not chosen yet
how torrents connect, see below), `retie` (the bridge must start again first, and does by itself),
`starting` (nothing certain yet, or a proxy is not proved yet; it opens by itself), `vpn-gone` (the chosen connection is not there), `vpn-aside` (it is, but the
system sends another way; it opens by itself when that is over), `vpn-turned` (another program sent one of the bridge's own connections past it:
it stays closed until that connection has gone and come back, or the owner sends `{"stop": false}` or chooses it again; from the second
time in one run on only the owner opens it, and `why` stays `vpn-turned` also while the connection is gone. A new start of the bridge opens it once more), `vpn-twice` (another connection
of this computer has the same address, so nobody can say which of the two is used: it opens when one of them ends), `unsupported` (a VPN is set, and this system cannot hold to one), `proxy-down`, `proxy-refused` (it does not take the login), `proxy-tampered`, and later more; a page takes an unknown one for closed. `n` rises when the way or its reason changes: what was
under way then ends. `rev` rises with every change of `way`, `why`, `set`, `stop`, `hold`, `proxy` (but for `checkedAgo`), `trying` or `saved`, and when a round of checks
of the proxy has ended, whatever it found. `saved`: `false`
while what stands in this run is not written (yet, or it could not be), so that the next start will not know it. `set`: `false` when the owner never
set anything here, `true` also when it is off again or cannot be read, and while a new installation has still to choose (`choose`). `editable`: this page may change it (below). `can.why`:
why there is no VPN to hold to, `"android"` there and `"unsupported"` on a system that lets no program tie a socket (Linux before 5.7), and on macOS and Linux until
this was tried with a real VPN there (`HOLD_WINDOWS`, `HOLD_LINUX` and `HOLD_MACOS` in `bound.rs`: only Windows is on). `can.look`: whether this
system lets the bridge see its connections; `false` on Android, where `vpn` is `unknown` whatever is on. `remind`: how many seconds ago the owner last chose or answered a reminder
(or this bridge first knew of it; a clock that was set back or was not set yet counts from when it is right), how many reminders he has answered since the last choice, and whether he wants none; `null` where this page may not change the gate. When to remind is the page's to
say. `hint`, for a page from before that: `n` is 0 and `never` is `false`.

Under a VPN hold `hold` is `{ "kind": "tunnel", "name": "...", "there": true, "v6": false }`: `kind` as in `offer`, `there` says whether the connection is up (its change
raises `rev`), `v6` that no IPv6 goes out. `names`, who answers for names: `system` without a hold or a proxy; under one `adapter` (the servers the system has
for that connection), `system-through-it` (others it knows, asked through it), `none` (no server answers there, so trackers with names are not
asked), or `null` before the first question. `vpn`: `likely` when a VPN seems to carry this computer's traffic, else `unknown`, never "no".

`GET /gate`, and the answer to a `PUT`, look at the connections at that moment, and have `offer` for a page that may change it, where `can.vpn` is true: what carries
everything now, `[{ "id": "a1", "name": "...", "kind": "tunnel", "usable": true, "reason": null }]`. `kind`: `tunnel`, `mesh` (such as Tailscale),
`wired`, `wifi` or `other`, where the bridge cannot tell whether it is a VPN: a dialled connection (PPP: Windows' own VPNs, but also
DSL or a phone card) and whatever is not known to be hardware. Only a `tunnel` may be held to without asking the owner. `reason`: `ipv6-only` when it cannot be held to. The ids are of this run. No answer has an address.

Behind a proxy `names` is `proxy`: it looks up the names of trackers and of plugin requests. `proxy`, while one is set:

```json
{ "host": "proxy.example.org", "port": 1080, "auth": true, "by": "owner",
  "state": "ok", "check": "pass", "checkedAgo": 312, "maybeLogin": false, "reach": "web",
  "asked": [{ "to": "mote.watch:443", "got": "open" }, { "to": "tracker.opentrackr.org:1337", "got": "reply-2" }] }
```

`auth`: there is a login; it is never given out. `by`: `owner`, or `plugin:<id>` when a plugin proposed it. `state`: `unproven` (not asked yet, or stopped by
hand), `ok`, `down`, `refused`, `suspect` (one of the two sites failed the check) or `tampered` (both did); the last two also while all is stopped by hand and right after a start. `check`: `caught` (with those two), `pass`, `unknown` (three
checks in a row came to nothing) or `never`; `checkedAgo`: seconds since one last passed, or `null`. "Not caught tampering" is the most a page may
say of `pass`. `maybeLogin`: it hangs up where the login is sent, as some do that refuse it.

`reach`: where the proxy leads. `trackers`: to at least one of the five built-in trackers; `web`: to none of them, but to a site of the check on port 443; `nothing`: to neither, so it
is not the trackers' ports; `peers`: a peer that is no other Mote was connected through it since it opened, whatever became of the trackers; `unknown`: not asked yet, or not to be told. The others speak for the built-in trackers only, not for a torrent's own or for peers. `asked`: each `CONNECT` it rests on, first the last check of
each site, then the trackers: `open`, `reply-<n>` (the proxy's own number, RFC 1928), `closed` (it closed the connection without a reply), `silent`, `odd` (no SOCKS5) or `not-asked` (it did not take the greeting).
While the proxy is open and something runs the bridge asks for the trackers by name, first for one of each port at once, then for the others, until one is reached (at most 10 s each, after the greeting), sends nothing to it and closes. While none
was reached and no peer came it asks again every 5 minutes (after 30 seconds when the proxy did not take a greeting: the last answers then stay), else only once the proxy was gone. All of it is forgotten when the proxy closes, is caught or is found at another address. Each answer that is another than the last one from there is one line in the log, and so is each new result of the check at a site.

`trying`: a proxy from a `PUT` is being tried out now, and is stored if it is good, also when the page that sent it is gone.

The short form `{ "way", "why", "n", "rev", "set" }` is `gate` in `GET /state` and `_gate` in every message of `GET /events`, the
first too. "Fetching now" says `"quiet": true` while the gate is closed, and pausing or resuming files there never lifts it.

While it is closed the engine sends and takes nothing (its torrents wait as they are, and go on without a restart), a magnet is refused with
`409` `stopped`, and `/fetch`, `/health` and `.torrent` URLs answer as said there. What is on the disk still plays. Updates, the
tracker list, lists from other Motes, lending to them, taking pieces from them and devices at home go on.

`PUT /{token}/gate`, at most 1 KiB, exactly one of these, else `400` `bad-body`:

| Body | |
| --- | --- |
| `{"stop": true}` | stop. It closes at once, also while an earlier change is still being written, and is saved then |
| `{"stop": false}` | go on. It lifts the stop and no other hold |
| `{"off": true}` | without a VPN or a proxy; the stop stays. Also the way out of `unreadable`: what could not be read is given up with it, a stop too, so torrents start again |
| `{"vpn": {"id": "a1"}}` | only through this connection, of `offer`; the stop stays. It is looked at first (at most 3 s), then it closes and is saved. What could not be read is read once more before it, and given up only if it still cannot be; if only `gate.stop` or `gate.held` is left of it, it counts as a stop. Last a name is looked up through it (at most 10 s): the answer's `names` is `none` if no server answers there, and it is held to all the same |
| `{"hint": false}` | a reminder was answered: `n` goes up, the time begins anew |
| `{"hint": "never"}` | the same, and none is wanted any more. A later choice does not change that |
| `{"hint": "again"}` | they are wanted again, from now on |
| `{"proxy": {"host", "port", "user"?, "pass"?}, "by"}` | this proxy: tried out, then stored (below) |
| `{"again": true}` | **check again**, of a proxy that was caught; `state` says what came of it |

It answers with `GET /gate`'s body. Every answer of `/gate` and `/gate/test` has `Cache-Control: no-store`. Only a page on this computer may change it: the connection comes from this machine, `Host` is a
loopback name and there is an allowed `Origin`; any other gets `403` `not-this-computer`, whatever the body. A forward that ends on
this computer (`ssh -L`, `adb reverse`, a reverse proxy here) counts as this computer. `409`: `not-here` (a
run that keeps nothing, or beside another bridge on the same directory), `unreadable` (a stop cannot be written into a record
that cannot be read; one that only failed to be read for a moment is read again every 30 s, and the stop then counts and is saved),
`overtaken` (it would have opened, and a stop was pressed after it, or another choice was made after this one, a VPN, a proxy or `off`, and did not come to nothing itself: nothing was done.
A proxy is a choice of the moment it was sent, but only once it is stored; a stop does not overtake one), `not-yet` (a VPN where `can.vpn` is false), `no-proxy` (nothing to check again: none is set, or all is stopped by hand),
`not-offered` (no such id in this run), `vpn-off` (it does not carry everything now), `vpn-twice`, `ipv6-only`, `hold-and-proxy` (one or the other: `off` first; a proxy is not tried out then), `pairing` (anything but the stop between a [new
pairing](#post-tokenpairingrotate) and the restart). `500` `not-saved`: after `{"stop": true}` and `{"vpn": ...}` it is so all the same (`saved` is `false`; the same body again tries to write it).
After a stop the next start, also after a restart, an update or a crash, is then closed too and says `unreadable`, not `stopped`, unless not even
the empty `gate.held` could be written (over a VPN or a proxy: the empty `gate.stop`): then the stop ends with this run, as a VPN's hold that was not saved does. Over a VPN or a proxy `gate.held` stands already, so there the stop goes
into an empty `gate.stop`: that is as good as written (`200`, `saved` is `true`, the next start says `stopped`). After any other body nothing was opened. Going on needs no
writing where the disk holds no stop and no hold but what this run could not finish saving: it answers `200`, and `saved` is `false`
if `gate.held` could not be taken away, so that this run is open and the next start is not. With a full disk, free space first: until
something can be written, a start that finds that file stays closed. Changes count in the order in which they arrived.
An answer to a reminder (`hint`) that got `500` counts for this run too: `remind` says so, `saved` does not speak of it, and the next start does not know it.
Errors are `{"error": "<word>"}`.

**The choice of a new installation.** The first start in a data directory in which no bridge has run writes `"ask": true` into `gate.json`, before any other
file. Until the owner has chosen, the gate is `closed` with `why` `choose`: torrents and networks of peers send nothing, whoever adds them, also what another Mote asks for; plugins'
requests (and a `.torrent` by address) go on. `{"off": true}`, a VPN or a proxy is the choice, once it is saved (a proxy that is still tried out, or did not pass, is none yet); the stop, "go on" and `hint` are none. A page can close
its question without an answer, and nothing is sent then. A directory with any file of an earlier run is never asked, nor is one whose `gate.json` was
lost, nor one beside a cache with the engine's list (`.session`) or a folder for kept files. A plugin's request that is under way goes on after `{"off": true}` and ends under a VPN or a proxy. If the mark cannot be written, nothing is asked. A second bridge and one with `--no-cache` wait with the bridge whose directory it is.

**Holding to a VPN** (`bound.rs`, `watch.rs`, `dns.rs`; on Windows, and built for macOS and Linux but switched off there, see `can.why`). Every socket for torrents and plugins is tied to that connection by the system and
bound to its IPv4 address, so none can leave by another. Once a second, and whenever the system tells of a change, the bridge looks which
way its own sockets would leave, without sending; one bad sign closes at once, 3 s of good ones open again. Names are asked by the bridge itself through the
connection, never of the system: of the servers the system has for it, 300 ms after one another, and of the others it knows only when none of those answers.
Without IPv6, an incoming port or local discovery. Turning a hold on or off, or going from one connection to another, starts the bridge again by itself, with a
new peer id and a new DHT node id, so that neither links the two addresses; a VPN that drops and comes back, also with another address, restarts nothing.

Known gap: a program that sends others past its tunnel ("split tunnelling" by program) can turn a connection round though it is tied, and no look sees that. The
bridge compares the address each TCP connection of a peer, and each answer to a plugin's request, came from. The connection is refused and the gate closes within
about a second (`vpn-turned`), but it has gone out by then, and with a plugin's request the request itself has. A request that gets no answer is not compared. The engine's requests to `http` trackers are not compared.

**A proxy.** `host`: an IPv4 address or a name of plain letters, no IPv6 address; `user` and `pass`: both (1 to 255 bytes each) or neither; `by`: `owner` or
`plugin:<id>`. A home address or this computer is taken only from `owner`, a port of the bridge's own there never. The bridge looks the name up, greets the
proxy with the login and asks two sites through it whether their certificates are still their own (`mote.watch` and `one.one.one.one`, by name, a TLS handshake
each), then for the built-in trackers (`reach`); at most 45 s in all. A proxy that leads to no tracker may be stored: plugins can still use it. Nothing is stored unless it answered, took the login and failed at neither site: else `422`

```json
{ "error": "not-stored", "answers": "yes", "login": "ok", "check": "one-failed",
  "says": "The check of this proxy failed at one site.", "reach": "unknown", "asked": [] }
```

`answers`: `yes`, `no`, `not-socks5`, `no-name`, `not-allowed`. `login`: `ok` (also when none was wanted), `refused`, `needed`, `maybe` (it hung up), `unknown`.
`check`: `pass`, `one-failed`, `failed`, `unknown`. `says`: the same as one of thirteen fixed sentences. `reach`, `asked`: as above. Nothing the other side sent is in it but the numbers in `asked`.
When it is stored the way closes (`starting`), the watch proves the proxy, and the bridge starts again by itself (`retie`), since its engine was made for another way.

`POST /{token}/gate/test` with the same body does only that try, stores nothing and answers `200` with those six fields. For both: `403` as above, and `429` `busy`
while another try runs or after six in a minute.

**Looking for proxies** (for a plugin). `POST /{token}/proxy/test`, at most 4 KiB: `{"step": "greet", "list": [{"host": "203.0.113.7", "port": 1080}]}` tries one step at each address and answers
`{"results": [{"is": "ok", "ms": 850}]}` in the order of the list. Only for a page on this computer (`403` as above). `400` `bad-body`; `429` `busy` while another call runs. `can.test` of `GET /gate` says that
this bridge has it.

| `step` | List | What the bridge does |
| --- | --- | --- |
| `greet` | up to 32 | connects and greets, without a login, within 5 s; 8 at once |
| `check` | up to 8 | a TLS handshake through the proxy with `mote.watch` and with `one.one.one.one`, each on a connection of its own and at most 20 s. `ok` has `sites`: with how many of the two it was made, 1 or 2 |
| `rate` | 1 | fetches `https://mote.watch/speed-1.bin` (256 KiB) through the proxy and compares it with the hash it knows, within 50 s. `ok` has `kbit`: at least 0, 250, 500, 1000, 1500, 2500 or 4000 kbit/s |

`check` and `rate` go only to an address and port where a proxy answered in the last 24 h, and say `no-answer`, `not-socks5` or `needs-login` themselves when there is none any more.

| `is` | |
| --- | --- |
| `ok` | with `ms`, rounded up to 50 |
| `no-answer`, `not-socks5`, `needs-login` | no proxy for this. It is left alone for 24 h, but not one that was a proxy in the last 24 h |
| `no-route` | it leads to neither site |
| `unknown` | the site gave another answer, or its certificate could not be judged (a wrong clock does that too) |
| `short` | the file did not come whole |
| `swapped`, `changed` | the certificate was not the site's, or the file was another. It is left alone for 30 days |
| `rests` | tried already, and nothing was sent now. `again`: seconds until it may be tried again. It is no failure |
| `not-allowed` | no public IPv4 address in numbers, a port below 1024 or one of another service, this computer or its own network. Nothing was sent. The address that a home router shows outside cannot be told here, nor can public addresses that a company's VPN leads inside: such a test can reach a port the router forwards |
| `busy` | the same address twice in this call |
| `greet-first` | no proxy answered there in the last 24 h, as far as this run of the bridge knows. Nothing was sent |
| `held` | the gate lets no test out: it is closed (also while the first choice is open, `choose`), a VPN is held to, or a proxy is set, whether it works or not; or that changed meanwhile |
| `not-now` | this computer's own trouble: no network, no clock, or nobody can say which addresses are its own |

After the last four it may be tried again at once, at the same port. Between two tests of one kind at an address lie 5 minutes; one port of a computer in 24 h; 2,000 different addresses in 24 h. When
nobody in a call answers at all, they rest 10 minutes and not a day. This is kept in memory only, for all plugins together, and no address goes into the log. So one plugin can spoil the search for the others: by
greeting good addresses at a wrong port, using up the 2,000, or keeping the one call busy. And a plugin can tell a stranger something with this, by which address and port it has tried, and hear something from
him in the word and `ms`; the bridge cannot prevent that. "Not caught" is all that `ok` says of a proxy.

**Behind a proxy** torrents and plugin requests go through it and nowhere else, over TCP: no DHT, no local discovery, no incoming connections, no `udp:` trackers,
and none whose name is one of a home network (`.lan`, `.local` and the like).
Trackers are the torrent's own `http` and `https` ones and, unless it is private, five built-in ones and up to eight of the maintained list. `POST /health` answers
`503`. When the proxy is gone, everything stops; nothing ever goes direct until `{"off": true}`. It is greeted every 30 s while something runs (three misses close, one
answer opens) and checked at the start and every 15 to 30 minutes. One failed check closes; two sites that fail are written into the record, and so is one,
and after a restart too only a check that passes opens again. Setting the same host and port once more keeps that mark
(also with another login) and has it checked at once; `off` forgets it with the proxy. Marks go by the host as it was typed: the same proxy as a number
in place of its name is another one, and comes in without them. A try (`PUT` or `/gate/test`) that catches the proxy in use closes nothing itself, but has both
sites asked at once by the check that does. **check again** looks the proxy's name up anew. The proxy's own name, updates, the tracker list, other Motes and devices at home do not go through it.
The first direct run after one behind a proxy loads running torrents again so that they get their own `udp:` trackers back. If the index is lost during
a run behind a proxy, a torrent's own `udp:` trackers are lost with it, since the engine never had them.

### The door: `POST /hello`

Not a route of the API: a listener of its own (`hello.rs`), on `127.0.0.1` only, at the first free one of 16683, 21683 and
26683, while [`door`](#put-tokendoor) says `open`. It is the one place that gives the pairing without the token.

```
POST /hello HTTP/1.1
Host: 127.0.0.1:16683
Origin: https://mote.watch
Content-Type: application/json
Content-Length: 2

{}
```

answers `200` `{"v":1,"port":<the API's>,"token":"<32 hex>"}`, `Cache-Control: no-store`, CORS for that one origin. Its
preflight (`OPTIONS /hello`) answers `204`. One request per connection, `Connection: close`.

**Whoever is refused gets no answer: the connection closes without a byte**, whatever the reason:
- any other request, method, path, body, `Content-Type` or `Host`, a header there twice, `Transfer-Encoding`, a head over
  4 KiB, anything that is not exactly this;
- any `Origin` but `https://mote.watch`;
- a connection whose other end is not a program of the user the bridge runs as, or where the system does not say so
  without doubt (`owner.rs`), checked at the start and again before the answer, for the preflight too;
- nothing sent for 60 s, or not all of it 2 s after the first byte;
- more than 16 connections at once, more than 12 answers a minute (only given ones count), or a new pairing under way.

What passes: any program of the same user that sends this request, a sandboxed one that shares the host's network too, and what comes through a proxy or tunnel of that user.
Each time is a line in the log and in `last`, without saying who asked.

### Incoming connections

Added in 0.8.0 (`listen_opts` in `lib.rs`). librqbit is outbound only (`listen: None`) unless the owner
turns incoming connections on (setting `incoming`, off by default, applied at start): then librqbit
listens for BitTorrent peers on every interface (`[::]`, IPv4 too) on one TCP port (`peerPort`, 1024
to 65535, default 6684, never the API's or the share listener's port), announces that port to
trackers, the DHT and local discovery, and answers only a handshake that names a torrent that is
running. No uTP (librqbit-utp 0.7.0's socket stops for good after one receive error, which Windows
raises for an ICMP port unreachable), no UPnP or NAT-PMP, no second port. It is never turned on by a
start flag or a link.

- A port that cannot be bound (another program holds it, it is the API's or the share port, or
  librqbit's own bind fails: "error starting listeners") leaves that run outbound only, with one WARN
  line in `bridge.log`: `Incoming: could not listen on port N (…); outbound only until the next start`.
  Never a failed start, never a set-aside session list. A start that fails for any other reason (the
  kept DHT table's port, an unreadable session list) keeps the listener and is retried as without it.
  Before the start the port is bound once and let go on `0.0.0.0` and `[::]` (5 times 200 ms apart
  after a restart), so a busy port is reported plainly; librqbit's own bind failing after that still
  leaves the run outbound only.
- At most 32 incoming handshakes are checked at once (librqbit's default is 256); each holds a
  socket and a 32 KiB buffer for at most 10 s. An incoming peer only takes a free place under
  `peerLimit` (outbound peers waiting for a place go first). On macOS, Linux and Android 33 open files
  are kept back for the listener from the open-file budget.
- What is sent: to a peer that names a running torrent, a handshake back, then as on an outbound
  connection: pieces only with `upload` on and only while that torrent runs (a finished or paused one
  is never served), the torrent's info dictionary when asked (not for a private torrent), and peer
  addresses through PEX. With `upload` off no bitfield is sent and a peer that asks for a piece is
  dropped.
- Privacy: anyone who connects and names the info-hash of a torrent that is running gets a handshake
  back, so learns this computer has it. With incoming on, the DHT and local discovery also announce the
  info-hashes of running torrents that are not private, and trackers get the real port. An unknown hash
  and a paused torrent get no answer at all.
- It helps only when the port is reachable: forwarded to this computer by the router or a VPN.
  `/bridge` `incoming.listening` means the port is bound, not that it can be reached; `reached` turns
  true once a peer has connected in.
- Memory: librqbit never forgets an incoming peer's address while its torrent runs (it has no cap), so
  a host that connects again and again, each time from a new port, grows that table until the torrent
  pauses. The bridge reads every peer of every running torrent for `reached` only until it is true;
  after that it reads live peers only.
- A peer's extended handshake can name an address (its own IP) that librqbit may later dial, as with
  peer addresses from PEX and trackers, which are not filtered either.

### Stream health

`POST /{token}/health` (the ordinary guard; body at most 8 KiB). The facts the page scores "will this
stream" with (`js/health.js`): how many share each torrent by the public trackers' own counts (a BEP 15
scrape over UDP), and what this bridge measured itself. The bridge never scores. Answered in a
temporary run and after stop all; `503` `unavailable: torrent traffic is stopped` while [the gate](#the-gate) is closed, `unavailable: not asked behind a proxy` while one is set; `403` `turned off in the bridge settings` with the
setting `health` off; `429` after 30 requests in a minute.

```json
{"h": ["08ada5a7a6183aae1e09d831df6748d566095a10"], "deep": false}
```

`h`: 1 to 100 distinct info-hashes, 40 lowercase hex characters each. `deep` (optional): also sample
the DHT, for at most 2 hashes. Any other key (a tracker, an address), a key given twice, a hash in
upper case, of another length or given twice: `400`. The request can name no tracker.

```json
{"at": 1798100000,
 "me": {"incoming": false, "peak": 11744051, "limit": null},
 "trackers": {"asked": 7, "answered": 5},
 "t": {"08ada5a7a6183aae1e09d831df6748d566095a10":
        {"state": "fresh", "s": 140, "l": 12, "c": 5231, "n": 4, "ns": 3, "a": 5, "age": 0, "dht": null,
         "piece": 4194304, "own": {"peak": 1992294, "peers": 31, "secs": 412, "age": 86400}}}}
```

Numbers and booleans only. `me` (this connection): `incoming`: a peer connected in during this run; `peak`: the highest 10 s average download rate the bridge measured
(bytes/s, `null`: none yet); `limit`: the `downLimit` in effect. `trackers`: of the trackers the last
round asked, how many answered. Per hash: `state` is `fresh` (answered within 10 minutes), `stale`
(up to 6 hours old; asked again in this request's round), `pending` (no answer yet: the page asks once
more after 2 s) or `private` (a private torrent the bridge holds: nothing is asked anywhere). `s`,
`l`, `c`: seeders, leechers and times completed, the most any answering tracker said (a healthy torrent
often lives on one tracker), each held to 10 000 000; when two or more trackers report seeders (above
0) for it, seeders are held to 4 times the next of those trackers' count plus 4, and leechers the same
against the trackers reporting leechers (a tracker that answers 0 for a count does not report it), so
one tracker that inflates its counts cannot lift a torrent far above what the others say (one that is
alone, or that all the trackers asked agree on, still can); `n`: trackers that report
anyone for it (seeders plus leechers above 0: a tracker that does not know a hash answers zeros, so
an answer alone says nothing), `ns`: of those, the trackers that report seeders (0 exactly when `s` is
0; the page caps a torrent only one of them vouches for), `a`: trackers that answered for it (`n` of them reported anyone; all
zeros from every one is "nobody"); `age`: seconds since. `dht` (deep only): distinct peer addresses the DHT gave within 2 s, at
most 200 (`null` otherwise, with the setting `dht` off, for a private torrent, or past 6 samples a
minute). `piece`: the piece length of a torrent librqbit holds (`null` otherwise). `own`: what the
bridge measured while it last fetched the torrent (its highest 10 s average rate, the most live
peers, the seconds it fetched, and how long ago), `null` when it never fetched it. Bytes other Motes
lent (`fromMotes`) never count: `own` and `peak`
are the swarm's alone, so a torrent only a Mote lends never reads as well shared. Nor is a lender
ever asked about or reported: the trackers' counts are theirs, and the DHT sample is public
nodes only.

What is asked, and of whom (`health.rs` decides, `healthnet.rs` sends):

- Trackers come only from the bridge's own lists: the public list's UDP entries this run found usable
  (`trackers::public_list`, checked as every tracker is), the 6 that served best and 1 more (the one
  asked longest ago), and for a torrent in the index up to 2 of its own usable UDP trackers. "Served
  best" is how often it answers times how much it knows: an average of answered (1) or not (0), and
  an average of its share (over the round's hashes anyone reports, its seeders plus leechers over the
  most any tracker of the round said; a seeders or leechers count above its hold (as for `s` and `l`)
  is not believed and counts as none, so a tracker answering 10 000 000 for everything ranks last), each newest weighted 0.2 and starting at 0.5, multiplied;
  ties by latency, then the built-in list's order (so a run starts in that order, no tracker
  favoured by name). Never http or https, never a tracker
  left out after 3 misses in a row (for 10 minutes), never a private torrent's (`private=1` in its
  info dict). A hash the bridge does not hold is asked of the public ones only: the bridge cannot
  know whether it is private.
- Each tracker's name is resolved by the bridge within 1 s, every address checked like any tracker's
  (public, not this machine), the packet sent only to that checked IPv4 address, which is kept for 10
  minutes. A connection id is used again for 60 s. One IPv4 UDP socket on a port the OS picks,
  bound at the first request; an answer counts only from the address asked, with the transaction id
  asked (32 bits from the OS RNG), of exactly the length its action has. An error answer is a miss;
  its text is never read, logged or passed on. One try per round, no retransmit. The bridge never
  answers anything it receives, so it amplifies nothing: a scrape is larger than its answer, a
  connect the same size (16 bytes).
- One round at a time, at most 1.5 s, every tracker at once; a request that finds a round running
  is answered from the cache. One tracker is asked once a round however it is spelled (host and
  port) and whatever names lead to its address; at most 8 torrents' own trackers in a round in all.
  At most 74 hashes a packet, 1 packet a second to a tracker (a burst of 4), 600 hashes not asked
  about in the last day per 10 minutes, counted only for hashes a round really asks about (the rest
  stay `pending`). With the setting turned off, a round under way sends nothing more. Answers are
  kept in memory only: 5000 hashes, dropped after a day.
- The DHT sample (`deep`) looks peers up without announcing: librqbit-dht 9.1 announces only when a
  port is given, and none is. Looking up still tells each DHT node it asks, for those 2 s, this
  machine's address and the info-hash, also of a torrent the bridge does not hold (which may be
  private; one the bridge holds as private is never looked up). One request at a time (its 2
  hashes at once), at most 6 a minute, counted only when the sample runs.

What a scrape tells a tracker: this machine's address (the VPN's, if one is up) and the info-hashes
asked about, which the page asks for the torrents it shows. The bridge's own announces tell the same
trackers the same for torrents it fetches; a scrape tells it for torrents it does not. A tracker that
gives false counts is not caught by the bridge (the page caps one tracker's say, and the bridge's own
measurement and the DHT sample weigh against it).

### `POST /{token}/restart`

Answers `202 {"restarting": true}`, then shuts down as Ctrl+C does (library saved, torrents paused)
and starts the same executable again (the program path it read once at start, so after an update it
is the new program at the same path), with the arguments it was started with plus `--no-open`. The environment variable `MOTE_RESUME=<port>.<token>` hands over the port and token (the new process takes it out of its environment at once: nothing it starts gets it), so
the page stays paired; the new process waits up to 10 s for the old one to release the port and the
data directory lock. Nothing from the page reaches the command line. With LAN mode turned on in the
settings, the new process listens on every interface and its console says the setting came from the
page. On Linux and macOS the new process is no longer the terminal's foreground job: stop it with
`kill <pid>` (its console says so).

### `POST /{token}/quit`

Added in 0.6. No body (`400` otherwise). Answers `202 {"quitting": true}`, then shuts down as Ctrl+C
does. The installed bridge starts again at the next login if start at login is on.

Inside Mote's app (`install.state` `embedded`) this route, `/pairing/rotate` and `/update` answer
`409 {"error": "the app owns this bridge"}`: the app starts and stops the bridge, hands out a new token at each
start and brings a new version with itself. The code of `/update` is not even in that library.

### `POST /{token}/pairing/rotate`

Added in 0.6. No body, or since 0.10.2 `{"door":false}` (below). Makes a new token, saves it in `pairing.json`, answers
`202 {"rotating": true, "proof": "<64 hex>"}` (`proof` below, since 0.10.2) and restarts (as `POST /restart`, same port). Every page holding the old
link, this one included, loses the bridge; the new process opens its new pairing link on its own
computer (environment `MOTE_NEW_PAIRING=1` and `MOTE_OPEN_PAIRING=1`, set only by this restart), unless
[the door](#the-door-post-hello) was open: then it opens no tab, and browsers there connect again through the door (a
browser that cannot: start the bridge program again, it opens the link). Links to a share, paired bridges and remotes
have keys of their own and stay. A second request before the
restart joins the first: there is one new token, the one saved. If it cannot be saved: `500`, nothing changes.

With `{"door":false}` browsers on this computer no longer get the pairing by themselves either: first the door is saved
as off and closed, then the token is made, so what a crash leaves in between lets in fewer, not more. If "off" cannot
be saved: `500`, nothing changes. If the token cannot be saved after that: `500` with `"door": false` beside `error`:
the pairing is the old one, but the door is off. `409` where `door` of `GET /bridge` is `null`, `400` for any other body.
A bridge before 0.10.2 answers `400` to it and changes nothing.

`proof` is the SHA-256 of the new token, as 64 lowercase hex digits. What is hashed are the token's 32 characters as they
stand in the pairing link (ASCII, lowercase hex digits; 32 bytes, not the 16 they spell), with nothing before or after
them. While the bridge restarts, a program of another account can take its ports and answer at the door with a token of
its own; the page that asked knows the right one by the proof, and must not go by the port. The proof does not give the
token away. It is only in this answer: not in `GET /bridge`, at the door or in the log. A second request before the restart gets
the same one. A bridge that sends none is older: then only a press or the link connects.

### `POST /{token}/update`

Added in 0.6. No body. Only the installed copy updates itself; otherwise `409` with
`{"error": "<why>"}` (the same words as `update.why`). Answers `202 {"update": {…}}` (as in
`GET /bridge`) and runs in the background; a second `POST` while one runs changes nothing, and a
`POST` while it waits in `ready` applies it now. The page names nothing: no URL, version, path or
command.

1. `checking`: fetches `https://github.com/JaminB/mote/releases/latest/download/mote-bridge.manifest`
   (at most 16 KiB, 30 s) and `mote-bridge.manifest.sig` (exactly 64 bytes, 30 s), and checks the
   Ed25519 signature over the exact manifest bytes against the public keys built into the program
   (`bridge/release-keys.txt`) before reading the manifest. Unsigned or not parseable: `failed`
   (`signature`). Not strictly newer than the running version: `idle`, `result: "latest"`.
2. `downloading`: `https://github.com/JaminB/mote/releases/download/bridge-v<signed version>/<this
   system's file>` (at most 64 MiB, 10 min, no 30 s without a byte); its SHA-256 must be the one the
   manifest gives.
3. `verifying`: unpacks it (a `.exe` as it is; a `.tar.gz` must hold exactly one regular file named
   `mote-bridge`, inflated under a 128 MiB cap), checks it is a program for this system, writes it as
   `mote-bridge.new[.exe]` beside the installed program, and runs it with `--version` (10 s); it must
   name the signed version.
4. `ready`: waits until no lease watches anything and no player reads (checked every 2 s).
5. Swap: takes the install lock, re-hashes the staged file, asks the installed program its version (it
   must still be older), sets the old program aside (`mote-bridge.old[.exe]`, Windows) or
   renames over it (macOS, Linux). A failure puts the old one back
   and ends in `failed` (`replace`).
6. `restarting`: restarts as `POST /restart` does, at the same path, still paired.

Every download goes only to `github.com`, `objects.githubusercontent.com` and
`release-assets.githubusercontent.com` over https, every redirect checked against that list before it
is followed, resolved and pinned like `/fetch` (public addresses only), with no proxy, cookies or
credentials. A staged file left by a quit is never applied; the next update writes over
it (a start leaves it, since another bridge may be waiting to swap it in).

The manifest (UTF-8, LF):

```
mote-bridge-manifest 1
version 0.6.1
sha256 <64 hex> mote-bridge-windows-x64.exe
sha256 <64 hex> mote-bridge-macos.tar.gz
…
```

## Other bridges

A bridge can share its list (metadata only) with other Mote bridges on the same home network or
Tailscale network, and can connect to up to 8 bridges that share theirs. The page only ever talks
to its own bridge on `127.0.0.1`; the bridge asks the other bridge for its list (`share.rs`,
`remotes.rs`). Torrent data is served to another bridge only by [lending](#lending-pieces-to-a-pair-09)
(0.9): whole verified pieces, to a bridge nearby the owner allowed and let stream, never to a link's
guest. Libraries are kept the same between two bridges only where both owners turned that on ([Keeping in step](#keeping-in-step-0113)). Otherwise
nothing is synced: the other bridge's list is read when asked for, and a torrent opened from it
is added to this page's library and this bridge fetches it from the swarm like any other magnet. Every
device keeps its own cache.

Both features need a data directory (not with `--no-cache` or a second bridge on the same data
directory): otherwise `/state` says `available: false` and every route below answers `409`
`{"error": "..."}`. All answers are JSON; errors are `{"error": "..."}`.

### Sharing (the host)

Sharing is off until turned on, from the page (`PUT /share`) or with `--share` at start-up. Then
the bridge opens a second listener, on every IPv4 interface, at the port saved in `share.json`, else `6683`, else a port
the OS picks (a saved port that is taken is an error, never silently changed: links already
handed out name it). It is turned on again at the next start-up while `share.json` says `on`, and
always with `--share` (the flag wins over the file; the page can still turn it off for that run).
Turning it on needs a private IPv4 address or a Tailscale address on this machine (`409` otherwise, unless the request says `wait`).

There are two ways in. A **link** (below) is approval by itself: whoever holds it can read the list.
A bridge without a link has to **ask**, on the home network only, and the owner allows or denies
it: [Bridges nearby](#bridges-nearby). From 0.10 a [play link](#play-links-010) makes one device a pair that may also play.

Access is by **link**: a random 128-bit key (OS RNG, 32 lowercase hex) with an id (`k` + 7 hex).
At most 8 links; turning sharing on makes the first one, unless the request says `"link": false` (0.11). A link stays valid until revoked; there
is no expiry. Revoking it, or stopping sharing, takes effect at the next request.

#### `GET /{token}/share`

```json
{ "available": true, "on": true, "wanted": true, "waiting": null, "port": 6683, "addr": "192.168.1.20",
  "tailscale": "100.101.102.103", "vpn": false, "vpnAddr": null, "addrVpn": false, "site": "https://mote.watch", "name": "DESK-PC", "torrents": 12,
  "links": [ { "id": "k3f9c0a6", "key": "3f9c0a6e1b2d4c5e8f7a9b0c1d2e3f40", "made": 1797616100,
               "used": 1797616425, "from": "192.168.1.33" } ],
  "plays": [ { "id": "k0a1b2c3", "key": "p3f9c0a6e1b2d4c5e8f7a9b0c1d2e3f40", "made": 1797616100, "state": "open", "left": 540 } ] }
```

- `on`: the share listener is open. `wanted` (0.10): the owner turned sharing on, open or not. `waiting` (0.10): why other
  computers cannot use it although it is wanted, one of four values: `"network"` (this computer has no address on a home
  network or Tailscale now; also beside `on: true`, when the network went away while it runs), `"port"` (another program has the
  share port), `"save"` (`share.json` could not be written), or `null`. So `wanted` and `on` with `waiting: null` is
  "on"; `wanted` with a word is "on, waiting for" that; `wanted: false` is off.
- `addr` and `tailscale` are read from the interfaces at each request, never remembered from the start, and so are the
  `addrs` in a list. An address can change while the bridge runs (DHCP, Wi-Fi later than login, Tailscale coming
  online): read this again before showing a link.
- `addr`: this machine's private IPv4 address on its home network (`null` when it has none). From 0.7.2 it is
  not a VPN's own address when that address has a /31 or /32 mask or a wide one (`/8` to `/15`) on a tunnel
  interface (while a VPN carries the default route the OS reaches the internet from an address no other
  computer can reach). A VPN that gives this machine an ordinary `/16` to `/30` private network is not told
  apart from a home network: on its default route that address can still be chosen. In this order: the home network the default route uses (see
  [Bridges nearby](#bridges-nearby)); a private default-route address on a wider network (a `/8` to `/15`)
  that is not on a point-to-point, Tailscale or tunnel (`utun`, `tun`, `wg`, `ppp`, `ipsec`) interface; else
  the first home network, where virtual switches and networks this machine is the router of (such as
  Windows' connection sharing on `192.168.137.1`) come last. With no list of interfaces, the default route's
  private address.
- `tailscale` (0.7): its Tailscale address, or `null`. Read from the interfaces, without the Tailscale
  program: an address in `100.64.0.0/10` on an interface whose name starts with `tailscale`, or with
  a /32 mask on one that is not a modem (carriers use the same block).
- `vpn` (0.10.1): a VPN seems to carry this computer's default route now (its interface is a tunnel by its name, by a TAP
  adapter's hardware address, or by having none while another interface has one, and no modem or dial-up line; Tailscale
  only as an exit node). Devices at home may then be kept out: whether they are, the bridge cannot tell. Never which VPN.
- `vpnAddr` (0.10.1): this computer's address on that VPN, when others there could reach it and `addr` is another one; else
  `null`. The VPN may be the owner's own. Only this route and the links and hints the page makes from it name it.
- `addrVpn` (0.10.1): `addr` itself is one on a VPN, since this computer is on no home network. A link must then hold it only when
  the owner asks, as `vpnAddr`; a play code may.
- `site` (0.7): the page's address, for links made by a page served locally. `name` (0.7): the name other bridges see.
- The page builds the **join link** `<page>/#j=<addr>.<port>.<key>` from these, followed by
  `-<tailscale>` (without Tailscale `-<vpnAddr>`, 0.10.1: in a play code always, in a link only when its owner ticks it, since a link's key goes out in clear with the first request) when both addresses exist (Tailscale's alone when there is no other). A page or
  bridge of 0.6 reads the first address and ignores the rest; a bridge of 0.7 tries Tailscale first by
  itself when it runs there (below). The page shows Tailscale first; the link keeps this order.
- `plays` (0.10): the [play links](#play-links-010), which may also play: codes for one device each. A bridge without this
  field cannot make one (it would make an ordinary link), so the page offers the box only when it is there. `state`: `open`,
  `used` (one device claimed it; the pair with `via` = this `id` in `GET /nearby`), `expired` (10 minutes over) or `void` (its key
  came in a request's path, or the bridge stopped before anyone claimed it). One that is over stays over, whatever the clock does. `left`: seconds an open one can still be claimed. `key`: only while it is open, and only for a page on
  this computer (a loopback peer); else `null`: with `--lan` a page elsewhere is served in the clear.
- `pin` (0.11): says which bridge a play link of this run is from: 32 hex, the first 16 bytes of `SHA-256("mote-play-host-1" ‖ hpk)`.
  No secret; another in every run, as is `hpk` (`null` without a data directory). A bridge that has it knows
  [both directions](#both-directions-011) and `"stream": false` below. The page puts it into the code it shows.
- `torrents`: torrents in this bridge's index, which is what guests see.
- `used`, `from`: the last guest request with this link and the address it came from, since the
  bridge started (`null` before). Kept in memory only.

#### `PUT /{token}/share`

Body `{"on": true}` or `{"on": false}`, with the optional booleans `wait` (0.10; default `false`) and `link` (0.11; default `true`);
another type is `400`, as is a body without a boolean `on`. Answers like `GET /share`. `on: true` while already on changes
nothing. When it cannot start now:

- without `"wait": true`: `409` when this machine has no address to share at, `500` when the share port is taken,
  each with an `error` text, and nothing is saved, as before 0.10. (A wish saved earlier stays as it was.)
- `{"on": true, "wait": true}` (0.10): saved as the owner's wish first, and answered `200` with `"on": false,
  "wanted": true` and a `waiting` word. Send it only from a page that shows `wanted` and `waiting` and can then send
  `{"on": false}`, which takes the wish back (`wait` means nothing with it). A bridge before 0.10 ignores
  the field and answers as in the first case.

`{"on": true, "link": false}` (0.11) makes no first link: a [play link](#play-links-010) or a bridge that asks needs none. It is
kept in `share.json`, so none is made at a later start either, until sharing is turned on from off without it. Links that are there
stay, and while sharing is already on it changes nothing. A bridge before 0.11 ignores the field and makes a link; one that has `left` in
`GET /nearby` knows it.

`500` when `share.json` cannot be written; nothing changed then.

A bridge whose sharing is wanted keeps trying by itself (0.10, `steady.rs`), also after a start with no network yet: after 2, 4, 8 and 16 s,
then every 30 s, for sharing and for the UDP port 6683. It logs the first failure and the success after it. It never
turns the setting off, and never moves sharing to another port than the saved one, which links carry.

#### `POST /{token}/share/links`

Makes a link. Answers like `GET /share`; `409` at 8 links. No body or `{"play": false}`: an ordinary link. `{"play": true}`
(0.10): a [play link](#play-links-010); `403` for a page that is not on this computer, `409` with 8 that are open or whose pair
is still there (the oldest other one makes room: expired, void, or used and its pair removed; revoke one to get room). `{"play": true, "stream": false}` (0.11): the pair it makes sees the list
and does not play from here until the owner lets it; a bridge without `pin` in `GET /share` answers `400`. Any other body is `400`. An ordinary link is never changed into a play link.

#### `DELETE /{token}/share/links/{id}`

Revokes a link at once. `204`, also for an unknown id. For a play link the pair it made (`via`) goes first, then the link, also when
`plays` no longer lists it, and pieces
on their way to that device are cut. `500` when a file could not be written: ask again (the pair may be gone already).

### The share listener (guests)

The share listener serves exactly eight routes and nothing else: no token routes, no CORS, no
tickets, and no torrent data for a guest. `GET /guest/{key}/list` is described here; `POST /knock` and
`GET /pair/{pid}/list` are in [Bridges nearby](#the-share-listeners-other-two-routes), and the two that
lend pieces to a pair in [Lending pieces to a pair](#lending-pieces-to-a-pair-09), the one a pair asks for a download through in
[Downloading for another Mote](#downloading-for-another-mote-011), the one that keeps two libraries the same in [Keeping in step](#keeping-in-step-0113), and the one that says that something changed in
[Ask me now](#ask-me-now-0114). A guest's request must be `GET` or `HEAD` (else `405`), with an IPv4-literal
`Host` and the share port (else `403`), from a private (RFC 1918), CGNAT/Tailscale
(`100.64.0.0/10`) or loopback peer (else `403`), with no
`Origin` header (else `403`: no page can read an answer; a tag's no-cors `GET` carries no
`Origin` but gets an opaque answer, so the key is what keeps pages out), and with a live link key in the path
(else `404`, empty body). Refusals have empty bodies. Every answer has `Cache-Control: no-store`
and `X-Content-Type-Options: nosniff`. At most 16 lists are in flight at once, counted until each answer has been sent (`429`).

#### `GET /guest/{key}/list?etag=<etag>`

The torrents this bridge knows: every torrent in its index, newest first. Metadata only.

```json
{ "v": 1, "name": "DESK-PC", "etag": "0123456789abcdef", "truncated": false,
  "torrents": [ { "infoHash": "08ada5a7…", "name": "Sintel", "magnet": "magnet:?xt=…",
                  "added": 1797616100,
                  "files": [ { "path": "Sintel/Sintel.mp4", "length": 129241752 } ] } ] }
```

- `name`: the computer's name (`COMPUTERNAME` / `HOSTNAME`, else the system's host name on macOS and
  Linux; `localhost` counts as none), at most 32 characters, without control, zero-width and
  text-direction characters.
- `magnet`: the magnet link with the shareable trackers only (0.7.3, from 0.11 also `&x.mote=all` or `=part`; see **Shareable** under
  `POST /t`). The trackers as stored (`original`) never leave the owner: a private tracker's passkey,
  credentials or an address on the owner's network are not in this list.
- `addrs`: this machine's addresses now, Tailscale first; `bid` (0.10): its install id, the one its answer to a search
  gives. Both are outside the etag and also on the short `same` answer.
- `etag`: 16 hex characters of the SHA-256 of the list and its `truncated` flag. With `?etag=` equal to it the answer is
  `{"v": 1, "same": true, "etag": "…"}`.
- The list is capped at 16 MiB; past that the oldest torrents are left out and `truncated` is `true`.
- Taken from the bridge's own index, never from the library mirror: no library documents,
  thumbnails, plugins, plugin data, local paths, modes or progress leave the machine.
- `addrs` (0.7.2): this machine's own addresses, Tailscale first, as in `GET /share` (also on a `same`
  answer). A guest already has them from its link; a guest of 0.7.2 learns from it a Tailscale address
  that came up after the link was made (see `GET /remotes/{id}/list`).

### Connecting (the guest side)

#### `GET /{token}/remotes`

```json
{ "remotes": [ { "id": "a1b2c3d4", "name": "desk-pc", "addr": "192.168.1.20:6683", "added": 1797616100,
                "via": "link", "addrs": ["100.101.102.103", "192.168.1.20"], "reached": "100.101.102.103" } ] }
```

`way` (0.11.2, only beside `via: "nearby"`): which way that bridge was reached last in this run, `"usual"` or `"beside"`
([beside a VPN](#beside-a-vpn-0112)); `null` before the first connection and after a restart. Unlike `reached` it stays after an answer that failed. It goes by
the connection, so whatever answered at a stored address counts, also with an error or without the pair's key. It is only told, never set.

`pair` (0.11, only beside `via: "nearby"`): the `pid` of the pair in `GET /nearby` that the same claim made, so the same device the other
way round; else `null`. That pair may have been removed since.

`own` (0.11.4, only beside `via: "nearby"`): whose the device is, as on a pair in `GET /nearby`.

`look` (0.11.4, only beside `via: "nearby"`): it said yes to four digits, and the owner has not said yet that its screen shows them ([`confirm`](#post-tokennearbyconfirm-0114)).

`via` (0.7) is `link`, or `nearby` for a bridge that allowed this one. The routes below work for both.
`addrs` (0.7.2): every address stored for it, Tailscale first. `reached` (0.7.2): the address its list last
came from in this run (`null` before the first answer, after one that failed, and after a restart); kept in
memory only. `addr` stays the first address stored, as before.
Neither a key nor a pair's secret is ever sent back to the page.

#### `POST /{token}/remotes`

Body `{"ip": "192.168.1.20", "port": 6683, "key": "<32 hex>", "name": "desk-pc", "alt": "100.101.102.103"}`
(`name` optional, at most 32 characters; `alt`, from 0.7, optional; no other fields; at most 4 KiB). `ip` must
be a dotted IPv4 literal (no leading zeros) and `port` 1024-65535. `alt` is the link's second address, under the
same rules as `ip`.

With two addresses the Tailscale one is tried first when this machine has Tailscale too, and the other
only when nothing answers there, or beside it when the first has not finished after half the time. When this machine has no Tailscale, a `100.64.0.0/10` address beside
another one is not tried at all: there it could be a stranger behind the same carrier.

Every address must be private IPv4 (RFC 1918) or CGNAT/Tailscale (`100.64.0.0/10`), and one of them not this
machine's (another home network may use the same numbers; an address of this machine is never called): else `403` `blocked (address): other bridges are reached on a private network or
Tailscale only`. IPv6, loopback, link-local, public addresses and names are refused. Then the
other bridge is asked for its list once (10 s in all, over both addresses); only when it answers with a list (`"v": 1` and a `torrents` array, else `502` `bad answer`) is anything stored. The
same key again updates that entry (`"updated": true`). `409` at 8 bridges, those that allowed this one included. The name is the
one given, else the name the other bridge reports, else its address.

Answers `{"id", "name", "addr", "added", "via", "addrs", "reached", "updated"}`, or the errors below.

#### `POST /{token}/remotes/play` (0.10)

Opens a [play link](#play-links-010) another bridge made. The body is that of `POST /remotes`, with a play key (`p` and 32 hex);
each route refuses the other's kind of key (`400`). Only from a page on this computer (`403`). It does not turn `fromMotes`
on: the page does, with the user's press.

Two more fields (0.11): `pin`, the `pin` of the bridge that made the link as its code says it (any other bridge that answers is `bad`,
also when it knows the key), and `both`, a boolean: that bridge may see this one's list and play from it too
([both directions](#both-directions-011)). `both` without `pin` is `400`. The page sends it only for what the owner pressed. A
bridge without `pin` in its own `GET /share` refuses both fields (`400`).

Answers like `POST /remotes` without `updated` (`via` is `nearby`: it is a pair), plus `same`: the ids of entries this bridge
already had for the same bridge. They stay as they are; the page may offer to
remove them, but must never preselect that: `same` rests on the `bid` alone, which every bridge says in answer to a search and anybody
can claim, so whoever made this link may name another bridge's. Takes up to about 25 s (two addresses,
a repeated reveal, the first list); a page that closes meanwhile stops nothing. Send it once: a second request for the same code
answers `used`.

`both` in the answer (0.11): `null` when it was not asked for, `"yes"`, or why the claim went one way only: `"sharing"` (sharing is not on
here, or stopped meanwhile), `"allowed"` (16 bridges are allowed here already) or `"full"` (the other bridge has no place left
among the 8 it can ask). The code is used up all the same.
After `sharing` or `allowed` the other computer may still offer it; what it then adds does not answer. Remove it there.

Errors have a `why` beside `error` when the other side was asked:

| Code | `why` | Meaning |
| --- | --- | --- |
| `409` | `used` | One device used that code already: "already used". |
| `409` | `expired` | It is older than 10 minutes. |
| `409` | `void` | Its key was named in the clear, or its bridge was started again since. |
| `409` | `full` | The other bridge allows 16 bridges already. The code is not used up. |
| `409` | `no` | Its owner blocked this bridge, or it is this bridge itself. |
| `409` | `refused` | It does not know that code, or is older than 0.10. |
| `429` | `busy` | Too many wrong codes from here; try again in a few minutes. |
| `502` | `unreachable` | No answer at any address. |
| `502` | `bad` | What answers is not the bridge that made the code. Only before the reveal. |
| `502` | `lost` | After the reveal nothing came back that proves itself (no answer, or a `404`, `429` or `500`, which anyone on the way can say): the other bridge may have allowed this one. Tell the user to look there, remove this device if it is listed, and make a new code. |
| `500` | `lost` | The other bridge allowed this one, but this one could not store it: the same advice. |

Without `why`: `403` `blocked (address)` when no address of the link is on a network this computer is on, `409` at 8 other
bridges, `500` when the claim could not be started.

#### `PUT /{token}/remotes/{id}` and `DELETE /{token}/remotes/{id}`

`PUT` body `{"name": "…"}` renames (`404` unknown id). `DELETE` forgets it (`204`). The device's own access, the pair in `pair`, stays; with
`?both=1` (0.11) it goes in the same write. A bridge before 0.11 ignores the word: there a page deletes the pair first, then this.

#### `GET /{token}/remotes/{id}/list?etag=<etag>`

The other bridge's list, checked (an object, at most 16 MiB, within 15 s in all, over both addresses) and passed on as is.
From 0.7.2 a link's bridge that names a Tailscale address in its own list (`addrs`, a `100.64.0.0/10`
address only) can have it stored as the link's **second** address in `remotes.json`, in the background, only
when all of these hold: this machine has a Tailscale address and the OS reaches that address from it (the
request is then sent from that Tailscale address, its connection bound to it: if Tailscale stopped routing
there in between, it fails rather than leave from another of this machine's addresses); the
second place is empty or holds a `100.64.0.0/10` address (the first stored address is never changed, and a
second home-network address from the link is never replaced); one list request there with the same key
answers as a bridge (`"v": 1` and a `torrents` array); and the entry still holds that key and the addresses
it had when the list was asked for. So a link made before Tailscale ran there keeps working from elsewhere.
A bridge that allowed this one keeps the address from its sealed list, as in 0.7.

From 0.10 a list that came over the other bridge's **Tailscale** address also corrects its **home** address (DHCP gave it
another one): the RFC 1918 address in its `addrs` takes the place of the stored home address, first or second,
in the background and only when all of these hold: it is on a home network this machine shares and
the OS reaches it from there (the request is bound to this machine's address on it); one list request there with
the same key answers as a bridge; the entry has not changed meanwhile. For a bridge that allowed this one the request
carries the pair's MAC and the answer must open under its key. Each address is asked at most once in 10 minutes; one that did not answer
as the link's bridge is not asked again with that link's key until this bridge restarts, and after 8 such addresses no other is.
An entry with only a Tailscale address never gets a home address this way: the key would go in clear to a
network the owner never named. The
Tailscale address that answered is never touched by this, and a list from a home address corrects no home address.
A link's bridge's `bid` is stored too (`remotes.json`), and never sent to the page.

When a bridge that allowed this one answers at none of its addresses, this bridge searches the home networks
once by itself (0.10; while `discover` is on, at most once in 5 minutes, none while another search runs), tries at most
3 answers with that bridge's `bid` (one from an address), and keeps the address where its sealed list opened. The request that found it
missing still answers `502`; the next one finds it. For a link nothing is searched: its key is never sent to an address a search found.
#### `GET`, `POST /{token}/remotes/{id}/wants`, `DELETE /{token}/remotes/{id}/wants/{rid}` (0.11)

What this bridge asked that one to download (`want_ask.rs`). Only for a bridge that allowed this one (`via: "nearby"`) and whose last list
said `"fetch": 1`; the request goes as its list does, sealed, to the same addresses, and nothing is stored here. The other side is under
[Downloading for another Mote](#downloading-for-another-mote-011).

- `GET` looks. A look within 2 s gets the last answer again.
- `POST {"hash", "name", "len"?, "files"?}` (exactly these) asks for a torrent, or for these file numbers of it (at most 64, ascending). `409` `private` for a torrent
  this bridge knows to be private, `409` `maybe private` for one it cannot tell: in its index with trackers of its own, not loaded, its info file missing. Nothing is sent.
- `DELETE` takes a request back.

All three answer that bridge's book, `{"ask", "room", "wants": [...]}` with the lines and states listed there, checked strictly. Else: `403` `refused` (this one may not ask, or no longer),
`404` no such bridge, `409` one known by a link, `429` with `"why"` (`open`, `burst`, or `now`: try again), `502` `unreachable` or `bad answer`. Each within 10 s from when it goes out; one at a time goes to a bridge, so
one may wait for those before it.

An answer counts when it is sealed for that very request, from whichever address it came. A `404` or `429` without a seal, which anybody could give, counts only when no address
gave a sealed one. A bridge taken away here is sent nothing more, also of a request that waits: `404`.

There is no route for another bridge's files: open the torrent (`POST /t` with its magnet) and this
bridge fetches it from peers.

| Code | `error` | Meaning |
| --- | --- | --- |
| `403` | `refused` | The other bridge does not accept this link (revoked, or sharing restarted with new links). |
| `403` | `blocked (address): …` | The address is not one this bridge reaches. |
| `502` | `unreachable` | No answer (off, asleep, sharing off, firewall). With `GET …/list` from 0.11.2 on also `"vpn"`: `true` when this computer has an adapter that looks like a VPN's (not Tailscale's), which may be why. |
| `502` | `bad answer` | It answered with something that is not a bridge's answer. |

Requests to other bridges: plain HTTP/1.1, no proxy, no redirects followed, no cookies, no
`Referer`, no compression, no DNS (an IP literal only), 3 s to connect.

#### Beside a VPN (0.11.2)

A VPN can take the way to the home network over. So a request to a bridge that allowed this one (its list, its pieces, a request to
download there) goes the usual way first; when no connection comes about, the same request goes once more from the home network card
(`beside.rs`): bound to its address, on macOS and Linux to the card itself too. Nothing sets this up or turns it off. Only when all of these hold:

- it is for a pair, at an address stored for it: never a knock, a claim, a search, an address a search found, or a bridge known by a link, whose key would go in clear;
- the address is private (RFC 1918) and on the own subnet of an adapter that is no VPN's, modem's, virtual switch's or Tailscale's, and is not this computer's;
- a VPN's adapter is there, or the system would send another way than by that card. Else a bridge that is off would be waited for twice.

A request that may have arrived is never sent again: a connection that came about and then brings no answer is not tried by the
card. Nor is a piece's request whose lender was taken away, or `fromMotes` turned off, meanwhile. After the card worked where the usual way did not, it goes first for that address for 5 minutes. The proof is
the pair's key as ever. It is no part of the gate: a stop or a hold changes nothing here, and nothing the gate holds can go this way. Nothing is
changed in the VPN program, the routes or a firewall. Not on Android: there a VPN app decides whether apps may go beside it, and by default they may not.

## Bridges nearby

Added in 0.7.0 (`nearby.rs`). Bridges on the same home network find each other, and one can ask another for
its list; the owner there allows or denies it. It works only while sharing is on at the host, and
never over Tailscale or from outside (a link does that). The list is metadata only; pieces cross only to a pair the
owner let stream ([lending](#lending-pieces-to-a-pair-09), 0.9).

A **home network** is one this machine has a private (RFC 1918) address on, with a /16 to /30 mask, on an
interface that is neither internal nor Tailscale's. "On-link" means: another machine's address in one of them.

### Finding (UDP 6683)

| | |
| --- | --- |
| Question | exactly 300 bytes: `MOTE-FIND 1 <16 hex nonce>`, padded with spaces, ending in `\n` |
| Answer | at most 300 bytes, to the sender: `MOTE-HERE 1 <nonce> {"bid":"<16 hex>","name":"…","port":6683,"pk":"<64 hex>"}`, from 0.11.2 with `"ips":["192.168.1.20","192.168.7.4"]` too |

- **Who is asked, and when (0.11.2).** A search (a page's `POST /nearby/search`, or the bridge's own for a paired
  bridge that answers nowhere) sends the question at 0, 300, 1000 and 2000 ms and takes answers until 3000 ms, to:
  the broadcast address of each home network; each address the system's neighbour (ARP) table holds; and each that
  answered an earlier search of this run. An address that answered is not asked again within the search. Before
  0.11.2: the broadcast address alone, at 0 and 300 ms, for 1.5 s.
- **One by one** only addresses of other machines on a home network of an adapter that is no VPN's, modem's,
  virtual switch's or Tailscale's, and only when the system would send there from this machine's address on that
  network; at most 256 in a search. The neighbour table is read with `GetIpNetTable2` (Windows), `/proc/net/arp`
  (Linux) or the `NET_RT_FLAGS` sysctl (macOS), without admin rights and without starting a program; Android and
  the other systems go without it, as does any on which the reading fails.
- **Each address, by itself**, when those questions found no Mote: the question once to each address of one home
  network, one every 12 ms (a little over 3 s), then 1.5 s of listening; nothing to a broadcast address. On a network
  with more than 256 addresses, only the 256 around this machine's own. One run at a time, each network at most once
  in 5 minutes (kept by the bridge, this run's memory; opening a page or searching again starts none sooner), and it
  ends when `discover` is turned off. It follows:
  - a page's `POST /nearby/search` that got no answer from any Mote, for a request from this machine: the network in
    use;
  - the bridge's own search for a paired bridge that answers nowhere, when that bridge answered neither from its
    stored address nor from one it then proved: only the network its stored address is on.
- Nothing is ever announced unasked, and an answer is never longer than its question.
- A host answers only while sharing is on, it is visible, the network is one its owner made it visible on
  (at most 4; from 0.11.4 known by subnet and router, `net.kept` [below](#the-pages-routes), else by subnet), and the sender is on-link; at most 1 answer a second per address and 20 in all.
- A seeker takes an answer only with its nonce, from an on-link address, with exactly those four fields, or
  those and `ips`, and not its own `bid`; at most 16. The address is the one the answer came from.
- `ips`: the host's addresses on the networks it was made visible on, when there are two to four (more are left
  out). It is sent only to a question whose nonce starts with `6d6f7465`, which is how a 0.11.2 seeker says it reads
  the field (an older one takes exactly four fields, and its nonce is random). A seeker takes only private addresses
  there, and uses them for one thing: a paired bridge whose stored address is among them has not moved. A name that
  would not fit in 300 bytes beside them is cut.
- `bid` is a random id of this install, `pk` an X25519 key made at each start and kept in memory.
- When UDP 6683 is taken by another program the bridge cannot be found (`"port": false`); links still work.

So any device on a network the owner chose can learn the computer's name, `bid`, share port and `pk`.

The same port also answers one other question, only while the setting `meet` is on: see
[Meeting point](#meeting-point-udp-6683). When only `meet` opened the port, searches get no answer.

### Asking

1. The guest makes an X25519 key and 16 random bytes `gn` for this ask, and posts a **knock** with
   `c = SHA-256("mote-nearby-commit-1" ‖ gpk ‖ gn)`. The host answers `open` with its own 16 random bytes `hn`.
2. The guest posts the same body plus `gn` (the **reveal**). The host compares it with `c`. Only now does the owner see
   the request.
3. Both sides have the pair's secret `S = HKDF-SHA256(salt "mote-nearby-1", X25519, "pair" ‖ gpk ‖ hpk ‖ gbid ‖ hbid)`,
   and show the code `u32_be(HMAC(S, "code" ‖ gn ‖ hn)[0..4]) mod 10000`, four digits.
4. The guest repeats the body every 2 s until the owner answers.

What the code is worth: someone in the middle, or someone who copies a computer's name, gets another code,
and because of step 1 cannot try keys until one matches. The chance of a match by luck is 1 in 10,000 for each attempt,
and attempts are rate limited. It protects only an owner who compares the two codes.

No key travels at any point, so listening on the network gains nothing.

### The share listener's other two routes

Refusals have empty bodies; no CORS, `no-store` and `nosniff` as for guests.

#### `POST /knock`

`POST` only (`405`); IPv4-literal `Host` with the share port, a private peer that is on-link (never this machine; CGNAT/Tailscale
only for a [play link](#play-links-010)), no `Origin` (`403`); `Content-Type: application/json` (`415`); at most 512 bytes (`413`); exactly
`{"v":1,"pk","hpk","bid","name","c"}`, plus `gn` from the reveal on (`400`).

| Answer | Meaning |
| --- | --- |
| `{"v":1,"state":"open","hn":"<32 hex>"}` | send the reveal |
| `{"v":1,"state":"wait","ttl":580}` | the owner sees it; the same body again asks for the answer (at most once a second, else `429`) |
| `{"v":1,"state":"yes","pid":"p3f9c0a6","tag":"<64 hex>"}` | allowed; repeated for 60 s. `tag = HMAC(S, "ok\n" + pid)`, checked by the guest before it stores anything |
| `{"v":1,"state":"no"}` | denied, or this address or `bid` was denied in the last 10 minutes, or is blocked |
| `409 {"state":"gone"}` | the host restarted: search again |
| `429` | too many requests |
| `404` | not visible or no requests taken here, the ask is over (also when its 10 minutes are up or the access was taken away), or it did not match its commitment |

Limits: one open request per address (a new one replaces it) and 4 in all; 3 new knocks per address and 12 in all
in 10 minutes, those never revealed included; 15 s to reveal; 10 minutes for the owner; a
request whose bridge has not asked for 30 s is dropped. A request is bound to the address that made it.

From 0.11.4 on `open` has `"both": true` as well, and the reveal may have `both`:
[below](#both-directions-with-four-digits-0114).

#### `GET /pair/{pid}/list?n=<24 hex>&etag=<etag>&m=<64 hex>`

The guest list for an allowed bridge, sealed. Method, `Host`, peer and `Origin` as for `/guest`, so this also works over
Tailscale. `m = HMAC(HMAC(S, "req"), "list\n{pid}\n{n}\n{etag or empty}")`, checked in constant time. The body
(`application/octet-stream`) is a 12-byte nonce and ChaCha20-Poly1305 under `HMAC(S, "res")` with the AAD
`"list\n{pid}\n{n}"`, so an old answer cannot be replayed. Inside is the same JSON as `/guest/{key}/list`, plus
`"addrs"`: this machine's Tailscale address and home address (in that order from 0.7.2), which the guest uses to reach it from elsewhere,
and from 0.9 `"relay": 1` when the owner lets this pair stream (beside `addrs`, outside the etag, also on the short
`same` answer).

`"ties": {"n": "<32 hex>", "t": [<4 of 64 hex>]}` (0.11.3, beside `addrs` too) shows that the bridge that answers is one the asking one let in, by another knock.
Two bridges that allowed each other have a pair each way, with a secret of its own, `S` of this link and `S2` of the other one; `bid` is only what a bridge says of itself. A tag is
`HMAC(HMAC(S2, "tie"), "tie\n" ‖ n ‖ HMAC(S, "tie"))`, for each bridge with the asking one's `bid` that let this one in; the others of the 4 are random, so a list tells nobody else
whether there is one. The asking bridge tries its own pairs: a tag that fits makes that pair and this link one device, for good (`pair` in `GET /remotes`), as if one claim had made both. It is looked for
when `GET /remotes/{id}/list` is asked. Without such a tag, as from an older bridge, the two stay apart.

`"gives": {"stream", "fetch", "sync", "plugins"}` (0.11.4, beside `addrs` too, also on the short `same` answer): four booleans, what the owner lets this pair do now: play from here,
ask for downloads, keep in step, see which plugins are here. It says and allows nothing more: each door checks for itself. Missing from an older bridge.

`plugins` (0.10.1), only while the owner has `plugins` on for this pair (before 0.11.4: the setting `sharePlugins`, for all), and only here, never in `/guest/{key}/list`:

```json
"plugins": [ { "id": "org.example.one", "version": "1.2.0", "sha256": "<64 hex>" } ]
```

- The packages in this bridge's `<data>/plugins/`, sorted by id, at most 64; `[]` when there are none. Exactly these three fields, as
  [`GET /plugins`](#get-tokenplugins) gives them: `version` is the package's own text (1 to 64 bytes, any characters), `sha256` that of the whole zip. No name,
  no package, no setting, no plugin data, no size or date, and not where it was installed from. No route gives a package to another bridge.
- **The field is absent** while that is off, from a bridge before 0.10.1, and where plugin storage is unavailable. The list is then byte for
  byte what it was before.
- Inside the etag: the switch turned on or off, or a plugin added, updated or removed, gives a new `etag` and a full answer. The short `same` answer never
  carries it: what was read with that `etag` still stands. A full answer without the field means the names read before are to be forgotten.
- It counts towards the 16 MiB.
- The asking bridge does not look at it: `GET /remotes/{id}/list` passes the object through as it came, also in versions before 0.10.1. A page
  must treat it as hostile (an id by the plugin id's pattern, a `version` of at most 64 bytes that may hold any character, checked with `parseVersion`, 64 hex, at most 64 entries, each id once) and as a hint only: it says what the other bridge
  claims to run, never that it is safe or where to get it.
`404` for an unknown `pid` or a wrong `m`; `429` above one request a second per pair or 16 lists in flight.

### Both directions with four digits (0.11.4)

`bothways.rs`. G asks H. One typing at H and one press at G link both directions.

1. H says in `open` that it understands an offer: `"both": true`. An older asking bridge passes over the field.
2. If G's page asked for it, sharing is on there and it has a place for a pair, every body from the reveal on has one more field,
   `"both": {"pid": "p0000abc", "port": 6683}`: the id of the pair G would make for H, and G's share port. Exactly these two; before the
   reveal the field is `400`. `name` must then be as `clean_name` leaves it. Without `"both": true` in `open` the bodies are byte for byte as before.
3. The pair's secret is `S1 = HKDF-SHA256(salt "mote-nearby-1", X25519, "pair-both" ‖ gpk ‖ hpk ‖ gbid ‖ hbid ‖ pid ‖ port ‖ name)`, `pid` 8 ASCII characters,
   `port` 2 bytes big-endian. **The four digits are still made with `S`**, without the offer.
4. Each poll must repeat the offer and the name; another one ends the request (`404`).
5. `yes` has `"both": bool`, whether H took the offer up, and `tag = HMAC(S1, "ok-both\n" + pid + "\n" + ("1" | "0"))`. G takes no `yes` without `both`, nor one whose tag
   does not fit. To a knock without an offer, `yes` is as before.
6. The other direction's secret is `HMAC(S1, "mote-play-back-1")`.

**At H**, where the digits were typed, the pair is stored as for any knock. G is not stored yet: H asks it for its sealed list every 3 s, for 11 minutes at most, only at
the address the knock came from with the port offered, only while that address is on a home network this machine is on (looked at before each try) and only the usual way (never past a VPN). When that list opens, G becomes one of the bridges in `GET /remotes`, joined to the pair.
It takes no other entry's place, whatever `bid` it claims and whatever that entry answers now: a `404` has no seal, so anybody at its address can give it. The page offers to remove an old one.
With the 8 places taken it is tried on, and `returning` says `full`. Trying ends with the pair.

**At G** H is stored as after any `yes`, and the pair for H is **held**: in memory, beside the pairs and not among them, so every route of the share listener
answers under it as under an unknown one (an empty `404`), and no switch can be set on it. Its owner's press ([`POST /nearby/confirm`](#post-tokennearbyconfirm-0114)), only from a page on
the computer G runs on, makes it a pair. It is over after 10 minutes by either clock (the run's or the computer's), when the bridge stops, when sharing stops, and when the entry for H is removed, linked anew or blocked.

The entry for H is **in doubt** until that press (`look` in `GET /remotes` and in `nearby.json`), whether or not H took an offer up: an older H, or a stranger who acts like one, makes no held pair. Neither the end
of the held pair nor a restart lifts it. G reads its list and plays from it as from any other, but it can be called neither `mine` nor `other`, is not kept in step (`409`) and is not joined to a pair by its `ties`, so nothing of G's library goes there.
The press lifts it, also where no pair is held, and then does nothing else. The digits are kept in memory only, for as long as the question is open: after a restart there is none, and H is linked again or removed.
Not in doubt are links from before 0.11.4 (`nearby.json` without `look`), links by a code, and a bridge that came back by an offer (its digits were typed here).

Why the press: the digits typed at H prove to H that nobody is between. They prove nothing to G, which has nothing typed into it: whoever is between could say `yes`
himself. G's owner therefore looks at H's screen, which says "linked with", G's name and the four digits only after the digits were right there. G keeps
the digits with the held pair and asks for exactly those: two asks may run at once, and a name is anybody's.

| Against | What holds | Test in `bothways.rs` |
| --- | --- | --- |
| Somebody in between who passes the knock on with keys of his own | Both screens show other digits (`S` has both keys in it, the commitment keeps him from trying keys). As without the offer: 1 in 10,000 for each try. | `somebody_between_who_says_yes_himself_gets_no_answer` |
| … who tries offers until the digits fit | The offer comes after both random values are known, so it is not in the digits. | `no_offer_changes_the_digits` |
| … who changes, adds or strikes the offer or the name | H then has another secret: no `yes` fits at G, which stores nothing. What H tries, nobody answers. | `a_changed_offer_gives_no_yes` |
| … who strikes or adds `both` in `open`, or turns the word in `yes` round | One direction as before, or a knock that fails. | `a_yes_says_truly_whether_the_offer_was_taken_up`, `a_mote_that_does_not_know_the_offer_is_asked_as_before` |
| … who says `yes` to G himself | G stores him as a bridge to ask, as it did before 0.11.4, and holds a pair that answers nothing. The press "it does not" takes both away. | `somebody_between_who_says_yes_himself_gets_no_answer`, `a_held_pair_answers_nothing_on_any_route_until_the_owners_press` |
| H lies: it says `yes` though nobody typed anything | The same: nothing opens without G's owner, who sees H's screen. | the same two |
| … or says it without taking the offer up, or waits until the held pair is over | He stays in doubt: never `mine`, never kept in step, without the press. | `a_bridge_that_offered_nothing_back_is_in_doubt_too`, `a_hold_that_ran_out_leaves_the_bridge_in_doubt`, `a_restart_keeps_the_doubt_and_only_linking_again_lifts_it`, `sharing_stopped_in_between_ends_the_hold_and_not_the_doubt`, `a_bridge_in_doubt_is_not_joined_to_a_pair` |
| A stranger who answers G's search as a second "desk", and says `yes` to an ask of his own while the real one is linked | Each held pair carries the digits of its own ask, which no one can steer (the commitment). G's page shows all that wait as one question with their digits; H's screen shows one set. A yes to one leaves the other held. By luck the same: 1 in 10,000. | `of_two_asks_at_once_each_question_has_the_digits_of_its_own`, and `confirmOf` in `test/nearby.test.js` |
| G lies about its `bid` | It gets a place of its own beside the entry with that `bid`, which stays, also when that one answers `404` now. | `who_offers_cannot_take_the_place_of_another_bridge`, `the_other_direction_replaces_no_entry` in `api.rs` |
| H lies about its `bid` | The press takes the place of a pair with that `bid` only when it is at the same address. | `who_offers_cannot_take_the_place_of_another_bridge` |
| H is on another network when it tries | It waits: the address is somebody else's there. | `it_is_tried_only_on_a_network_this_machine_is_on_now` |
| G lies about its port | H asks a device on the home network, at the knock's own address, for a list that does not open; nothing is stored. | `an_offer_is_only_in_a_reveal_and_fits_the_limit` (form only) |
| G offers and never lets H in | H tries for 11 minutes and keeps nothing. | `a_hold_that_is_never_confirmed_is_over_by_either_clock_and_by_a_restart` |
| A replay of a knock, a reveal or a `yes` | `hn` and both keys are new; a reveal counts from its own address only. An old request under the other direction is asked anew by the list's nonce and the lending routes' counter. | `what_was_heard_before_opens_nothing_again` |
| A request of one direction used in the other | Each has a secret of its own. | `a_request_of_one_direction_opens_nothing_in_the_other` |
| An older H | No `both` in `open`: nothing is offered. | `a_mote_that_does_not_know_the_offer_is_asked_as_before` |
| An older G | Offers nothing; its `yes` is the one it checks. | `a_mote_that_offers_nothing_is_let_in_as_before` |
| An older page at either one | At G it does not send `"both"`; at H it does not either, so the offer is declined. | `a_yes_says_truly_whether_the_offer_was_taken_up` |

What stays open: a G's owner who presses "yes" without comparing the digits lets in whoever answered. Somebody on the network can keep the knock from arriving at all.

### Play links (0.10)

`playlink.rs`. A code the owner makes with "can play from here" ticked: whoever opens it first becomes a pair with `stream`
on, without four digits. For one of the owner's own devices, once, within 10 minutes.

**The key** is `p` and 32 lowercase hex: `K`, 16 bytes from the OS RNG. Older bridges refuse it as a link's key. It is never
sent to another bridge, only MACs made with it, and `/guest` never takes it: a request to the share listener with such a key anywhere in its path
is an empty `404`, and that link is `void` from then on (a used one stays used). There is no fallback from a play link to
`/guest`; a page must never send one to `POST /remotes`. The page's join link is the ordinary one with this key in the key's place:
`#j=<addr>.<port>.p<32 hex>[-<tailscale>]`.

`POST /knock` with these bodies, `v` being `2`. All binary values are lowercase hex in the JSON and raw bytes below; `bid`s are
their 16 ASCII characters, `name` its UTF-8 bytes, `‖` joins without separators, quoted labels are ASCII without a
terminator. `L = SHA-256("mote-play-key-1" ‖ K)`; `c = SHA-256("mote-nearby-commit-1" ‖ gpk ‖ gn)` as in [Asking](#asking).

| | JSON (exactly these fields) | `m` |
| --- | --- | --- |
| Knock | `v`, `pk` (gpk), `bid` (gbid), `name`, `c`, `m` | `HMAC(L, "mote-play-knock-1" ‖ gpk ‖ c ‖ gbid ‖ name)` |
| Open | `v`, `state: "open"`, `hpk`, `hbid`, `hn`, `m` | `HMAC(L, "mote-play-open-1" ‖ gpk ‖ c ‖ gbid ‖ hpk ‖ hbid ‖ hn)` |
| Reveal | the knock's, with `gn` and its own `m` | `HMAC(L, "mote-play-reveal-1" ‖ gpk ‖ hpk ‖ gbid ‖ hbid ‖ gn ‖ hn)` |
| Yes | `v`, `state: "yes"`, `pid`, `tag` | none; `tag = HMAC(S, "ok\n" + pid)` |
| End | `v`, `state`, `m` | `HMAC(L, "mote-play-end-1" ‖ gpk ‖ c ‖ state)` |

`pk`, `c`, `hpk`, `m` and `tag` are 32 bytes, `gn` and `hn` 16. `name` must be as `clean_name` leaves it. The pair's secret is
`S = HKDF-SHA256(salt "mote-nearby-1", X25519, "pair-link" ‖ gpk ‖ hpk ‖ gbid ‖ hbid ‖ K)`; everything after is as for any pair.

- The knock has no `hpk`: the asking bridge learns it from the answer, which only the bridge that made the link can MAC. It sends
  the reveal only to an address that proved itself so, up to three times when no answer comes.
- The host checks `m` first, against each of its play links. A wrong one is an empty `404`; more than 5 from one address or 40 in
  all in 10 minutes are `429`. That limit is apart from the one for four-digit knocks: neither uses up the other, and a
  right `m` passes however many wrong ones came.
- The host stores nothing before a right reveal: `hn` is an HMAC, under a secret of this run, of the link, the sender's address and the knock.
  So a recorded knock gets the same public answer again, and a recorded reveal fits no other address, run or knock;
  after the claim it gets at most the winner's `yes`, which holds nothing secret.
- The first right reveal uses the link up: `share.json` is written (used), then `nearby.json` (the pair), then `yes` goes out,
  repeated for 60 s to the same key and address. The asking bridge sends it up to three times and takes only a `yes` or an end state it can check. When a write fails: `500`, and no pair. It adds a pair and
  never replaces one, whatever `bid` it claims.
- End states: `used`, `expired`, `void`, `full` (16 pairs) and `no` (that `bid` is blocked, or the host's own), told only to who has the key. The last two do not use the link up.
- Peers: on-link private addresses as for a knock, and `100.64.0.0/10`, only when the connection's local address is this machine's
  own Tailscale address. The asking bridge likewise calls a `100.64.0.0/10` address only from its own Tailscale address, and a private one only
  when on-link. A `"v": 1` knock over Tailscale is `403`.
- It needs sharing on, also when the claim ends (`404` when it was stopped meanwhile; the link is not used up), not `visible` or `asks`.
- Only the address that answered the claim is stored, never the link's other one, which nothing proved. A bridge claimed at its
  Tailscale address so has that one and no home address. The
  one its lists name is then not learnt ([above](#get-tokenremotesidlistetagetag)): it is reached over Tailscale, also at home.

#### Both directions (0.11)

A claim may offer that its own bridge lends to the link's bridge as well. Knock and `open` are as above; the reveal has one
more field, `"both": {"pid": "p0000abc", "port": 6683}`: the id of the pair the claiming bridge will make, and its share port. With
`B = pid ‖ port` (8 ASCII characters, 2 bytes big-endian) its label is `mote-play-reveal-2`, followed by `B`, and `S` is derived with
the link's raw key ‖ `B` ‖ the claimer's name in place of the raw key. So nobody without the key can add, change or take off the offer. Who has
read the code can alter it on the way, but then no `yes` fits: the claim ends as `lost`, and the pair it left at the link's bridge opens nothing. `yes` has
`"both": bool` and `tag = HMAC(S, "ok-both\n" + pid + "\n" + ("1" | "0"))`: whether the link's bridge noted it (`false`: its 8 places are
taken, or the claim's address is none it may ask). A claim without the field is byte for byte as in 0.10.

- **The claiming side.** Its page asked for it, with the token. It offers only to the bridge the code's `pin` names, checked before the
  reveal: whoever merely read the code can use it up, but cannot answer it and be let in. With the `yes` it writes the other
  bridge and its own pair for it (with `stream`) in one write of `nearby.json`; without one it stores neither. That pair is `new` and has
  no `via` until the page sends `{"seen": true}`, which it does by itself once it has shown the result.
- **The link's side** keeps the offer in the new pair (`back` in `nearby.json`: `pid` and `port`) and asks that bridge nothing. Only
  `{"seen": true, "back": true}` from the page, the owner's "it is mine", makes it one of the bridges in `GET /remotes`. Removing the pair
  or revoking the link before that takes the offer away too. This protects the link's owner. The claiming side is open to that bridge from the
  moment of the `yes`.
- The other direction's secret is `HMAC(S, "mote-play-back-1")`, so no request or answer of one direction fits the other.
- Nothing is replaced on either side: a device that connects again is a second entry.
- Sharing has to be on at the claiming side. A page that turns it on for this lets in again whoever could read before: every link and pair of
  `GET /share` and `GET /nearby`. It says so beforehand, and turns sharing off again when the claim fails, or `both` is not `yes`, and it was off before.
- A bridge from before 0.11 that reads such a `nearby.json` drops the offer and keeps what was made.

A device that plays from here can see which parts of which films this computer has.

### Lending pieces to a pair (0.9)

`relay_host.rs`. Two routes for a pair whose `stream` is on (`PUT /{token}/nearby/pairs/{pid}`, off until the owner
turns it on). The bridge that plays from them is described below ("Playing from a pair").

- `GET` only (`HEAD`, `POST`: `405`); `Host`, peer and no `Origin` as for `/pair/{pid}/list` (`403`); `pid` of the
  pair's shape (`404`).
- The path names the torrent by the pair's own id for it, never its info-hash: `{tid}` is 40 hex, the first 20 bytes of
  `HMAC(HMAC(S, "tid"), hash)`. Only for a request whose `m` is right does this bridge look the id up: it works out
  every id of its index for that pair when first asked (and again, at most once a second, for an id it does not know;
  a pair taken away or switched off loses them at once); an id that is no torrent of its index is the same empty
  `404`.
- The query is exactly `e`, `c`, `n` and `m`, each once (`404` otherwise): `e` 16 hex, this bridge's epoch for this run
  (8 random bytes); `c` a decimal counter with no sign or leading zero; `n` 24 hex, random per request.
- `m = HMAC(HMAC(S, "relay"), msg)`, 64 hex, checked in constant time, where `msg` is
  `"have\n{pid}\n{e}\n{c}\n{n}\n{tid}\n"` or `"piece\n{pid}\n{e}\n{c}\n{n}\n{tid}\n{index}"` (`tid` as sent in
  the path, 40 lowercase hex: being a keyed hash of the info-hash under the pair's secret, it binds the torrent too;
  `index` decimal; every field has one spelling, so no two requests share a message). `m` is checked before anything
  else is looked up. A pair that is unknown or may not stream, any other spelling, and a wrong `m` are all the same
  empty `404`.
- Each counter is taken once under the current epoch: a window of 64 per pair from the highest seen; `c` = 2^64-1 is
  never taken. Another epoch (an old run's, or unknown at first), a counter seen or older than the window: `409`, sealed
  `{"epoch": "<16 hex>", "next": <the lowest counter that is new>}`. Only a request taken counts as the pair's use
  (`used`, `from`).
- Answers and that `409` are sealed as the list is (12-byte nonce, ChaCha20-Poly1305 under `HMAC(S, "res")`), with
  `"{status}\n" + msg` as the AAD (`200` or `409`): an answer opens only for its own request and status.
- At most 4 answers are being read or sent at once in all and 2 for one pair; past this pair's 2, `429`, past the 4,
  `503`. One `have` a second per pair and torrent (`429`). Empty bodies.
- An answer is read off disk within 10 s (`503` past it) and sent within 10 s, or as long as a piece of that size takes at
  256 KiB/s (at most 64 s), one over 16 MiB within 80 s; past that its places are freed and the answer ends.
- Pieces over 16 MiB (0.11.3) take their length of a room in memory, and at least half of it, from before the read until they
  are sent: 128 MiB, on Android 64 MiB. Without room, `503`. So at most two go at once, and smaller pieces and `have` are
  answered beside them as before.
- From 0.10, once it is saved, turning `stream` off, removing or blocking the pair, revoking its play link or stopping sharing also ends answers under way: one
  being read is `404`, one being sent is cut at its next chunk (what the system already took to send still goes).
- The share listener closes every connection 90 s after it was accepted, whatever it is doing (a reader that stopped
  reading included; keep-alive does not outlive it), and takes at most 8 connections from one address at once: another
  is closed as it is accepted. This holds for all eight routes. The asking side should open a fresh connection for
  each request: one kept alive may be cut at its 90 s whatever it is in the middle of.
- Plain HTTP on the home network: the bodies are sealed, but someone who sees the traffic sees the pair's id, the piece
  numbers, sizes and timing, not which torrent it is.

What is lent: only a torrent in this bridge's own index, not private, whose info dict is on disk and whose pieces are
at most 64 MiB (16 MiB before 0.11.3); anything else is `404` for both routes, so they say nothing of a torrent they do not
lend. How large a piece a bridge lends is in its sealed list: `"relayPiece": 67108864`, in bytes, beside `"relay": 1` and like it
outside the etag and on the short answer. A list without it is from a bridge that lends up to 16 MiB. A piece is
lent only when every file it covers gives its part: a kept file on disk at its full length, or the cache when the
piece is verified there (librqbit's bitfield when the torrent is loaded, `<cache>/.session/<hash>.bitv` when not;
nothing while librqbit checks it, and nothing from the cache when the index says it holds none), the file holding
those bytes; padding files are zeros. The piece is read whole from the files the index names (`join_inside`) and sent
only if its SHA-1 is the one in the info dict. A piece not lent is `404`.

Lending never loads, starts, selects, touches or pins a torrent, changes no mode, hold or `lastUsed` (only that a file was watched to its end, see
`PUT /t/{hash}/watched`, no longer holds once a piece of it is lent), announces
nothing and fetches nothing; `upload` and `upLimit` do not apply to it. It takes no `ops`.

#### `GET /pair/{pid}/have/{tid}?e=&c=&n=&m=`

Sealed `{"v":1,"pieces":N,"pieceLen":L,"have":"<base64 bitfield>","epoch":"<16 hex>"}`: the pieces `piece` would give
now, and nothing it would not (a failed piece costs the asking bridge a long wait before it asks again).

#### `GET /pair/{pid}/piece/{tid}/{index}?e=&c=&n=&m=`

Sealed: exactly one whole piece (the last one may be short).

### Downloading for another Mote (0.11)

`wants.rs`, `want_host.rs`, `store/asked.rs`. A pair whose `fetch` the owner turned on can ask this bridge to download a torrent into its
cache. The page gives the permission and shows the requests (`js/wants.js`).

#### `POST /pair/{pid}/want?e=&c=&n=&m=`

- `POST` only (else `405`); `Host`, peer and no `Origin` as for `/pair/{pid}/list` (`403`); `Content-Type: application/octet-stream` (else `415`).
- `e`, `c` and `n` as for lending. The body is sealed: a nonce and ChaCha20-Poly1305 under the pair's secret, bound to the request;
  at most 1024 bytes before sealing, and it must arrive within 5 s.
- `m = HMAC(HMAC(S, "want"), "want\n{pid}\n{e}\n{c}\n{n}\n{sha256 of the body as sent}")`, checked before the body is opened. An unknown pair,
  one that may not ask, a wrong `m` and any other spelling are the same empty `404`.
- Then the counter, once under this run's epoch: else a sealed `409` `{"epoch": "<16 hex>", "next": n}`. At most 2 requests of a pair and 4 of
  all are answered at a time, and one `look` of a pair a second: else an empty `429`.

The body is one of these, with exactly these fields (else a sealed `400`):

```json
{ "v": 1, "op": "ask", "h": "<40 hex>", "n": "a name", "len": 123, "f": [0, 2] }
{ "v": 1, "op": "drop", "rid": "<16 hex>" }
{ "v": 1, "op": "look" }
```

`len` (how many bytes the asker expects) and `f` (file numbers, ascending, at most 64; missing: all files) may be left out. The bridge takes the hash and the
file numbers from it, shows the name to its owner, and uses `len` only after the owner said yes to a question. Trackers are its own.

A sealed `200` is the pair's own book:

```json
{ "v": 1, "ask": false, "room": { "of": 5368709120, "left": 5368709120 },
  "wants": [ { "rid": "<16 hex>", "h": "<40 hex>", "n": "a name", "f": [0, 2], "at": 1767000000, "state": "fetching", "why": null, "done": 1, "total": 2 } ] }
```

`f`: the file numbers as asked for, or `null` for all.

| `state` | `why` |
| --- | --- |
| `wait` | for the owner's answer; it ends after 7 days |
| `line` | `turn`: for its turn (16 run at once); `held`: nothing runs here now, for whatever reason |
| `details` | looks for the file details; `held` or `null` |
| `fetching` | `held` or `null` |
| `there` | whole, in the cache |
| `no` | why it ended, for example `private`, `room` (the pair's own limit), `full` (the cache or the disk), `cleared`, `off` |

A sealed `429` `{"busy": "open"}` (64 open requests of a pair, 256 of all) or `{"busy": "burst"}` (30 new ones in a minute; one that is listed already is not counted): nothing was listed.

What the bridge does with a request:

- It starts by itself, unless the owner wants to be asked each time. Then it waits, except for what is whole here already and in the pair's list: nothing is
  downloaded for that.
- One that gets nothing for 5 minutes, without a pause, lets another that waits go first, and comes back later.
- It never keeps a file, and never starts one that the owner paused.
- It starts only if there is room. For it the bridge clears what was asked for before, and torrents of the owner's only where every file is known to be watched to
  the end. If that would take more than the request needs and one torrent, the request ends as `full`. So does it if two readings of the disk show less than
  half of what went: then nothing more is cleared for the disk, for any request, for a day or until clearly more is free (1 GiB, or half of what went if that
  is more), over restarts too.
- It waits (`held`) while the owner watches something that is not whole, and while a download of the owner's own (warm, or to be kept) goes on: one
  that got less than 1 MiB in 60 s does not count until it does again.
- A file that lies between others in a torrent of the owner's is cleared by a hole in it. On a disk that can make none (exFAT, for example) it stays, still
  as asked for.
- When the cache is over its limit, or its disk has less than 2 GiB free, what was asked for goes first.
- A torrent that is here only because of a request is, but for the pairs that asked for it, in no pair's list and in no link's, and is lent to nobody else, until the owner keeps, plays or changes it.

A pair's list says `"fetch": 1` while it may ask (beside `relay`, outside the etag).

#### `GET /{token}/wants`

What other Motes asked for: `{"wait", "new", "wants": [...], "left": [...]}`. `wants` has every request of every pair with the pair's name (`who`); one that its asker took back stays here for a day (`no`, `withdrawn`; the latest 128 of each pair), counts in no limit, is never in the asker's
own book, and cannot be removed. `new` on a request: it began since the owner last looked; `new` beside `wait` counts them. `left` has the torrents with something
that was asked for by a request no book has any more. `409` where nothing can be asked.

The changes below answer the same, are saved to `wants.json` first, and are taken only from a page on the computer the bridge runs on (else `403`). `404` for an id that is gone.

- `POST /{token}/wants/seen`: the owner has looked; `new` is 0.
- `POST /{token}/wants/{rid}` with exactly `{"allow": bool}`: the answer to one in `wait`.
- `DELETE /{token}/wants/{rid}`: stops it; what is there stays in the cache. `?data=1`: that goes too. With a torrent's hash in place of `rid`: what is `left` of it.

### Keeping in step (0.11.3)

Two linked bridges tell each other what was added to the library, removed and watched, the places in films and books, and the playlists. No file, and nothing of
the settings, the plugins, the names given by hand, covers, tags or trackers. It is off until the owner of each turned it on for the other, `"sync": true` in
`nearby.json` (`GET /{token}/sync` below). While it is on with nobody there is no file, no timer and no request. Code: `instep.rs` (what is
told and taken), `instep_run.rs` (the door, asking, keeping).

The bridge notes each change of the library in a ledger, `<data>/sync.json`, with a number that goes up and a time for each value: is the item there, and per file
when it was watched and the place. A removal is a tombstone of the library, never an item that is missing.

#### `POST /pair/{pid}/sync?e=&c=&n=&m=`

As `/pair/{pid}/want` above, with `"sync"` for `"want"` in both places of `m`, the switch `sync` in place of `fetch`, a body and an answer of at most
300 KiB before sealing, 20 s for the body to arrive, one request of a pair and 4 of all at a time, 300 of a pair in a minute (else an empty `429`). Only a counter above the highest one seen is taken, and that is kept as long as the
pair and the run, also while the switch is off: an earlier request brought later is a `409`. With the switch off the
body is not read. An older bridge answers `405`.

The bridge that was let in asks, 10 s after a change and once a minute; when there is no answer after 30 s, then twice as long each time up to 15 minutes. The body
and the sealed `200` have one form, so one exchange carries the changes of both:

```json
{ "v": 1, "now": 1800000000000, "id": "<16 hex>", "have": ["<16 hex>", 41], "after": 7, "upto": 9, "more": false, "recs": [] }
```

`now`: the sender's clock. `id`: its ledger. `have`: the other's ledger and up to which number all of it was taken (`null`: nothing). `recs` are all changes with a
number after `after` up to `upto`; `more`: there are further ones. A bridge starts at 0 when `have` names another ledger. When `have` is lower than before, the other one lost
its library or its ledger: then it is told what it said itself, too. A bridge whose library was lost or went back says 0. The first message of a bridge
that does not know the other's ledger has no records. A message in another form, or with the same id twice, is a sealed `400`. Up to 5,000 records; one
that cannot be read is passed over.

| Record | |
| --- | --- |
| `{"h","a","n","s","fc","f"}` | the torrent is there since `a`; name, size, and where known the number of files and the media files `[number, path, length]` (left out above 48 KiB) |
| `{"h","x"}` | removed at `x` |
| `{"h","m"}`, also beside `a` | per file `[number, time, watched]` (seconds, 0: not) or `[number, time, at, of]` (the place, `0, 0`: none) |
| `{"h":"_pl…","u","n","c","r","e"}` | a playlist, as the page keeps it, changed at `u` |

Times are ms. For each value the later time wins. At the same time removed wins, then the larger value.

- **Clocks.** When the clocks are over 2 minutes apart, the times in a message are moved by the difference. A time that is still ahead (by over 2 minutes, where the clocks agree) is stored as now. Over a day apart
  nothing is exchanged. A change made here is always later than the value it changes.
- **Removals.** Only the library's entry goes, never a file. A removal from before the switch was turned on here counts for nothing, so turning it on takes nothing away.
  It is done without a question, however many they are. Only a tombstone in the library counts: not an item that is missing, not a library that is empty, was set aside or came from a
  backup (its `rev` went back: what is missing in it is forgotten in the ledger), and not a tombstone or a playlist over 2 minutes older than what is known of the item, as a
  browser's old copy brings it into such a library. Removals are remembered for 180 days, and longer until each linked bridge has heard of them.
- **Added again.** What another bridge removed here and any of them adds again is here as it was: its kept document (below), with the name, size and time of the record. Its marks are told as changes made here.
- **Put back.** The document of what another bridge removed here is kept for 30 days in `<data>/sync-back.json`, at most 5,200 and 16 MiB. What the bridge that removed it had brought itself goes first, then the oldest. It is dropped once the item is
  here again, or the device is removed; turning the switch off keeps it. Cleared marks and songs taken out of a playlist are not kept.
- **Private torrents.** Told only when the pair's list shows the torrent, when this bridge knows that it is not private, or when the other bridge named it first. The others are counted
  (`kept`). A song of such a torrent is left out of a playlist, and stays in it here when the other's version comes. Items of [networks](#networks) are never told.
- **Limits.** Nothing is added beyond 5,000 torrents, 200 playlists or 8 MiB of library text, and what is there does not grow beyond 16 MiB. 1,000 songs in a list, 4,000 values in a torrent, and
  no value of another file beyond 200,000 in all, cleared ones included. A linked bridge adds nothing new once the library holds 25,000 documents, removed ones included; the other half is for the owner's own.

What one linked bridge told is told to another one, too.

#### `GET /{token}/sync`

```json
{ "devices": [ { "id": "p3f9c0a6", "name": "Laptop", "on": true, "new": false, "asks": true, "state": "ok", "last": 1800000000, "waits": 0, "kept": 1, "full": 0, "removed": 24 } ] }
```

One row for each device of `/nearby`'s `pairs` and each bridge that let this one in; one for both where they are known to be one device (`ties` in the
[sealed list](#get-pairpidlistn24-hexetagetagm64-hex)). Where it was on for either of them it is on for that one, and what waits or can be put back goes with it. `asks`: this bridge is one that asks. `state`: `off`, `never` (not yet), `ok`, `silent`, `refused` (not turned on
there, or an older bridge), `clock` (over a day apart), `bad`. `last`: when both had everything (seconds, 0: never). `waits`: changes it has not
got. `kept`: torrents it is not told of. `full`: things from there that did not fit. `removed`: what it removed here that can be put back, also while it is off.
`409` without a data directory, `404` from an older bridge.

#### `PUT /{token}/sync/{id}` and `POST /{token}/sync/{id}/back`

`{"on": bool}` for one device, both directions of it. `back` (no body) puts back what that device removed here, with its marks and places, as a change made now, so that every bridge in step gets
it too; `409` when the library has no room for all of it. Its thumbnails are gone, the page makes them anew. Both answer as `GET`, only for a page on the computer the bridge runs on (else `403`). `409` for a new device that was not acknowledged, `404` for an unknown one.
Turned off, or with the device removed, an exchange under way is cut, what was known of that device is forgotten, and both libraries stay as they are.

### Ask me now (0.11.4)

When the owner changes what a pair is given, pauses sharing or removes the pair, that Mote is told at once to read its list again. The message says nothing else: what is so
stands in the list alone (`gives`). Code: `nudge.rs` (the door, who is told, whose list is read), `told.rs` (what is kept for the owner).

#### `POST /pair/{pid}/nudge?e=&c=&n=&m=`

As `/pair/{pid}/want` above, with `"nudge"` for `"want"` in both places of `m`, and **no body** (one of any length is the same empty `404`). Any pair that is not waiting for its owner may send it, whatever it may
do here. `405` for another method, `403` for a wrong `Host`, peer or an `Origin`, an empty `404` for everything else that is wrong: nothing is looked up before the MAC but
the pair's key. Only a counter above the highest one seen in this run is taken, else a sealed `409` with `{"epoch","next"}`; 60 a minute for a pair, else an empty `429`. The
sealed answer is `{"v":1}`, whatever comes of it. An older bridge answers `405`.

It changes nothing. The bridge then reads the list of the bridge that is the same device the other way round (`pair` in `GET /remotes`), once, and at most every 5 s however many
messages came. Where this one has no link to that device, nothing is read.

- **Who sends.** Only a change made by the owner here: a pair's `stream`, `fetch`, `sync` or `plugins`, `sharePlugins` (for every pair), whose a device is, a press that opens or refuses a held pair, sharing on or off, a pair removed or blocked, a play link revoked.
  Never a message that came nor a list that was read, so two bridges cannot keep each other busy. A pair this bridge has no address for (linked in one direction only), and an older bridge, learn it with
  their next question, as before. Without an answer it is sent again after 5 s, 30 s and 2 minutes, then no more.
- **Who was off** reads the list of each linked bridge once at its start, and when sharing is turned on again; without an answer again after 30 s, then twice as long each time up to 15 minutes, until it was heard once.
- **What is kept.** Something that bridge gave before and gives no more, once, until the owner has read it. Given again before that, it is taken back. The first list ever read is where it begins. What is not
  used here (`fromMotes` off, `sync` off here) is no news.
- **Paused** is not said anywhere: that bridge's message came, and two questions 5 s apart find nobody. **Unlinked** is its `404`, which has no seal: right after its own message
  it counts, else only when it is still so at least a minute later.

#### `GET /{token}/told`

```json
{
  "rev": 4, "name": "Desk",
  "news": [ { "n": 7, "id": "5e6f7a8b", "pair": "p3f9c0a6", "name": "Laptop", "what": "sync", "at": 1800000000, "missed": false, "here": true } ],
  "there": [ { "id": "5e6f7a8b", "stands": "on", "gives": { "stream": true, "fetch": true, "sync": false, "plugins": true }, "since": { "sync": 1800000000 } } ],
  "told": [ { "pair": "p3f9c0a6", "name": "Laptop", "state": "told", "at": 1800000000, "change": 3 } ]
}
```

`name`: this bridge's own. `news`: what linked Motes ended, the oldest first. `what`: `stream`, `fetch`, `sync`, `plugins`, `sharing` (it paused) or `link` (it removed this one). `id`: as in `GET /remotes`; `pair`: that device in
`GET /nearby`, or `null`. `missed`: it happened while this bridge was off. `here`: the same switch is still on here. `there`: how each linked Mote stood when it was last heard: `stands` is `on`, `paused` or
`unlinked`, `gives` is `null` for an older bridge, `since` has the time for what it ended. `told`: the last change here for each pair: `asking`, `told`, or `later` (no answer, no address, or an older
bridge: it learns it with its next question); `change` is a number that goes up with each, within one run. In memory only. Names come from other bridges: a page cleans them. `409` without a data directory, `404` from an older bridge.

#### `POST /{token}/told/seen`

`{"n": [7]}`, 1 to 64 numbers: the owner has read these. Answers as `GET`. An unknown number does nothing. `400` for another body, `500` when it could not be saved.

### Playing from a pair (0.9)

`relay_pull.rs`, `relay_peer.rs`, the setting `fromMotes` (on by default from 0.11.4, applied at once). The other side of the two
routes above, reworked in 0.10; the two routes and what goes over the network are the same as in 0.9, so either side may
be a 0.9 bridge.

When a request loads or starts a torrent (`/stream`, a mode, a resume), the bridge looks at the paired bridges whose
sealed list said `"relay": 1` (the list the page asks for through `/remotes`, or one the bridge asks itself: at most once
a minute a bridge, not while the last is younger than 15 minutes, and after a list that could not be had not for 1, 5,
then 15 minutes; for the list of a lender left for its silence, see below) and named the torrent, and asks them `have` (again at most every 20 s). **No request waits for any of
this.** Once one holds a piece, the lenders of that torrent join its peers as one more, running or not, with no reload:
librqbit's local peer (`ManagedTorrent::set_local_peer`), a pipe inside the process with no address or port. The ordinary
peers, the trackers and the DHT go on as without it. librqbit asks each peer, this one too, for what it brings soonest:
the bridge tells it the lenders' pace, measured on their last pieces (none before the first; of several lenders that of
the slowest one needed, which holds a piece still missing here that no faster one holds). A torrent deleted here, or out of the session for a
minute with no play, is let go, and no bridge is asked about it again.

The lenders leave the torrent, which plays on from its peers, when none holds a piece any more, one stalls or fails, or
the setting goes off; they join again when a `have` says one holds pieces. A bridge removed here (`DELETE /remotes/{id}`,
or a yes taken back with `DELETE /nearby/ask/{id}`) is sent nothing more at once: not by a list or a `have` under way,
nor by a request that already held it (each send checks), though one already sent may still be answered. Re-paired, the
old pair sends nothing more and shares its 2 places with the new. With `fromMotes` turned off nothing more is sent.

- Never a private torrent, never with `fromMotes` off, never stored with a torrent, shared or put in a magnet, and never
  told to the swarm (librqbit leaves its local peer out of PEX). A torrent nobody lends loads as before.
- Requests: `GET` only, plain HTTP, to a stored pair address that passes the rules for another bridge (a stored
  private or CGNAT IPv4 literal, not this machine), no proxy, redirects or cookies, `Connection: close` (a fresh
  connection each), at most 2 at once to one bridge and 4 pieces at once in all. The `tid` is made from the pair's
  secret, the MAC covers the request as sent, each request takes the next counter (never back, never `2^64-1`); a `409`
  is opened and taken only as exactly `{"epoch","next"}`, and an epoch moved asks `have` again.
- A torrent of pieces over 16 MiB (0.11.3) is asked only of the bridges whose list says `relayPiece` and at least that size
  (not even `have` of the others). Such pieces are asked of one bridge one at a time, and those under way or here hold
  at most 128 MiB (64 MiB on Android) over all torrents; one more waits until there is room, and smaller ones do not.
- Of several lenders that hold a piece the fastest one measured is asked (one not measured yet counts as 256 KiB/s), one
  that waits out a refusal last; each piece of one lender at a time.
- Time limits: 3 s to connect, 12 s for the answer's headers, and for one piece, from the first of a lender's 2 places it
  gets, everything included: 6 s, or 3/4 of the piece at 256 KiB/s when that is longer (48 s at 16 MiB), and 60 s for one over 16 MiB (so 64 MiB need about 1.1 MiB/s, 32 MiB half
  of that). One over 16 MiB that is still coming when its time is over, or after half of it when another peer was faster, and would not have
  come in time at that rate, is no failure: its lender is not asked for pieces of that size or larger again in this run,
  and smaller ones come from it as before. The same when its `503` came only after 10 s: it could not read one in time. No
  request starts with less than half of it left. A lender sent the request that brings no piece within it counts as
  failed, except one asked again (after a `429`/`503`, or after another lender) that sent at least half the piece by then. Bodies over what was
  asked (the piece's length, or 128 bytes for a refusal, plus the seal) are refused, by their `Content-Length` before a
  byte is read and as they come.
- What librqbit cancels, because another peer brought it, is not sent on; a piece none of which is wanted any more is
  dropped before its bytes come, and after that as soon as another is asked.
- Nothing from another bridge is trusted: an answer opens only under the pair's key for its own request and status,
  and a piece goes to librqbit only once its SHA-1 is the info dict's (librqbit checks it again).
- A lender that refuses (`404`) a torrent it held pieces of does not say why, on purpose. Its list is read once more, not
  within a minute of the last time, and `why` in `/state` follows from it.
- A lender that answers `404` for a piece it said it holds is asked for nothing more of that torrent until it said again
  what it holds: asked at once (one `have` a second), then 2, 4 … 70 s later while it gives no piece between.
  `429` and `503` wait 1 s and 2 s (another lender that holds the piece and is not waiting is
  asked first) and, when no other lender holds the piece, the same lender is asked again while half of the
  piece's bound is left; neither is counted as a failure. What comes of that last request when the bound ends counts as
  one if it is less than half of the piece, or not all of it for the second time in a row. Anything else (no answer in time,
  a bad seal, a wrong piece) hides that lender until a `have` answers, after 2 s, doubling to 2 minutes; after 4 pieces
  in a row that failed, whatever its `have` answered between them, it is left for this run. One that leaves 4 `have` in a
  row unanswered is left until its list is had again; one absence counts once each try, however many torrents it lends.
  A play asks for that list again however new the last one is: a minute after it was last asked for, 5 minutes in the
  second absence, 15 from the third, counted from one again an hour after the last; 5 lists in a row that could not be
  had are waited out as any other.
- Log lines (`Motes: …`) say when lenders join a torrent, refuse, leave and why, in numbers and words only, never a
  title, a hash, a key, or a pair's name or address.

### The page's routes

#### `GET /{token}/nearby`

```json
{ "available": true, "name": "DESK-PC", "visible": true, "left": null, "asks": true, "port": true,
  "net": { "here": "192.168.1.0/24", "allowed": true, "elsewhere": false, "kept": true, "router": true },
  "asking": [ { "rid": "a1b2c3d4", "name": "anna-laptop", "ip": "192.168.1.33", "code": "4827", "left": 580, "clash": false, "both": true } ],
  "held": 0,
  "homes": [ { "id": "7d3e01ab", "net": "192.168.1.0/24", "here": true, "with": ["anna-laptop"], "pressed": false, "router": true } ],
  "pairs": [ { "pid": "p3f9c0a6", "name": "anna-laptop", "ip": "192.168.1.33", "made": 1797616100, "used": null, "from": null,
               "stream": false, "via": null, "new": false, "back": false,
               "own": null, "fetch": false, "fetchAsk": false, "fetchRoom": null, "plugins": false } ],
  "blocked": [ { "bid": "0123456789abcdef", "name": "x", "at": 1797616100 } ],
  "out": [ { "id": "0a1b2c3d", "bid": "aaaaaaaaaaaaaaaa", "name": "ATTIC", "addr": "192.168.1.22:6683", "code": "1093",
             "state": "wait", "left": 580, "remote": null } ],
  "lends": true, "bothWays": true,
  "confirm": [ { "pid": "p0000abc", "name": "ATTIC", "ip": "192.168.1.22", "remote": "0a1b2c3d", "code": "1093", "left": 590 } ],
  "returning": [ { "pid": "p3f9c0a6", "code": "4827", "full": false, "left": 650 } ] }
```

- `lends` (0.9): this bridge can lend pieces, and `stream` on each pair says whether that pair may ask
  ([lending](#lending-pieces-to-a-pair-09)). `used` and `from` count those requests too.

- `stream` is the pair's "can play from here". `via` (0.10): the [play link](#play-links-010) that made this pair (its `id` in
  `GET /share`), else `null`. `new` (0.10): a play link made it and the owner has not acknowledged it; kept over restarts. Show it
  until then, with **remove**: whoever got hold of the code first would appear here. `back` (0.11): it offered that this bridge plays from
  it too, and waits for the owner's word; it may stay `true` after an older page's `{"seen": true}`.
- `own` (0.11.4): whose the device is, as the owner said [here](#put-tokennearbyownid-0114): `"mine"`, `"other"`, or `null` while he has not (every link
  from before 0.11.4). Never what the device says. `fetch`, `fetchAsk`, `fetchRoom` and `plugins` (0.11.4 here): the pair's own switches, [below](#put-tokennearbypairspid-09).
- **One row for each device**: a pair, with the bridge of `GET /remotes` whose `pair` is its `pid`; a bridge whose `pair` is `null` or names no pair here is a device of
  its own. What is on here: `stream`, `fetch` and `plugins` above, and keeping in step in `GET /sync`, whose `id` is that `pid`, or that of the bridge. What is on
  there, where it let this bridge in: its list (`GET /remotes/{id}/list`) says `relay`, `fetch` and `plugins` while they are, and `state` in `GET /sync` is `refused` while keeping in step is not.
- `left` (0.11): seconds this bridge stays visible on a network it is on now when that has an end (`for`, below); `null` when it
  is not visible, or visible without an end. `visible` and `net` count such a time too.
- `net.here`: the home network this machine is on now (`null`: none); `allowed`: visible there.
  `elsewhere` (0.10.1): also, or only, visible on another network this machine is on now (a VPN's, made visible on by 0.10.0).
- `net.kept` (0.11.4): this is a network the bridge is found on without an end, known by its subnet and its router's hardware address. On
  another network with the same numbers, and while the router cannot be read (always on Android; beside a VPN that takes the
  card's own route away), it is `false` and the bridge is silent, but for what else makes it visible. `net.router` (0.11.4): the
  router of `here` is known now, so `{"here": true}` keeps it this way. Neither says the router's address; no answer does.
  A network is kept by that request, or as long as a device that was linked there is the owner's own: he [said](#put-tokennearbyownid-0114) `"mine"`, and it is
  still linked. Linking alone keeps none, nor does an older page's `{"seen": true}`. When the last such device is unlinked or becomes `"other"`, the network goes with it, at once, and a later `"mine"`
  does not bring it back; one the owner made the bridge visible on himself stays. Where a device was linked is noted in `nearby.json` with the pair or the bridge, so the answer may come later.
  Nothing is noted where the bridge is visible by the numbers alone already, nor after `{"visible": false}` until the owner makes it visible without an end again.
- `homes` (0.11.4): every network this bridge is found on without an end. `with`: the owner's own devices that were linked there, by name: how he knows which network it is. `here`: this machine is on it
  now. `pressed`: he made the bridge visible there himself. `router`: known by its router too; `false`: by its numbers alone, from before 0.11.4 or where the router could not be read.
  `id`: for `DELETE /nearby/homes/{id}`, another one in each run; the router's address cannot be worked out from it.
- `asking`: requests for the owner, oldest first. `clash`: an allowed bridge or another request has the same name.
  `held`: addresses turned away by the limits in the last 2 minutes.
- `out`: asks of this bridge. `state` is `wait`, `yes` (then `remote` is the new bridge's id), `no` (denied or blocked), `off` (it takes no requests now: `404` to the first knock), `timeout`, `silent` (three polls without
  an answer), `gone` (restarted), `busy`, `bad`, `full` (8 bridges remembered) or `error` (could not be saved, or this bridge failed). After 10 minutes no answer is `timeout`, also when the
  other bridge no longer knows the request.
- `bothWays` (0.11.4): this bridge knows [both directions with four digits](#both-directions-with-four-digits-0114); a page sends `"both"` only then. `both` in `asking`: that request
  offers it. `confirm`: the open questions whether another screen shows the digits (`remote`: the bridge in `GET /remotes` that said yes; `code`: the four digits of that ask, only to a page on the computer the bridge runs on;
  `pid`: the pair held until that press, and `left`: its seconds; both `null` where none is held, or not any more: the question stays). All
  that wait are one question: a page shows their digits side by side, never one after the other. `returning`: pairs whose own bridge is tried
  until its owner pressed (`code`: the digits typed here; `full`: it pressed, and the 8 places are taken); gone from there, `GET /remotes` has an entry with that `pair`, or nobody pressed. `_ask` in `/events` counts `asking` and `confirm`.
- `{"available": false}` without a data directory; the other routes then answer `409`.

#### `PUT /{token}/nearby`

Exactly one of `{"visible": bool}`, `{"asks": bool}`, `{"here": true}`, `{"here": true, "for": 60 to 600}`. `here` and `visible: true` make this bridge visible
on the network it is on now (`409` when on none), from 0.11.4 known by its router too where that can be read (`net.kept`), which takes
the place of the same numbers alone. `visible: false` also forgets the networks it is on now
(0.10.1) and every one known by its router (0.11.4), so that a later `here` brings back only the one it is on then. `asks: false` drops what waits; a bridge allowed a moment ago is still told.
Answers like `GET`.

`for` (0.11): visible on this network for that many seconds only, a whole number (else `400`). The bridge ends it by itself, with no page
open, and by whichever of its two clocks (its own run's and the computer's) is there first. A restart inside the time keeps the rest;
after it nothing is left. The last such request counts. It changes nothing else: networks made visible without an end stay so, and
where this bridge is visible without an end already the request changes nothing (`left` stays `null`). Hiding, `here` without `for`, and
stopping sharing end it. A request begun before the end goes on after it, as after hiding. Another
network with the same addresses counts as the same one. If the computer's clock was set back while the bridge was off, at most 11 minutes
are left. A bridge before 0.11 answers `400`.

After an update from 0.6 a bridge is not visible until its owner says so. After one to 0.11.4 it is visible where it was, as it was.

#### `DELETE /{token}/nearby/homes/{id}` (0.11.4)

The owner takes back one network of `homes`: the bridge is silent there from now on, unless it is visible there in another way. No body; answers like `GET /nearby`, `404` for an unknown `id`. The devices
linked there stay linked and do not bring it back, whatever is said of them later; `here`, or another device linked there, does.

#### `POST /{token}/nearby/search`

No body. `{"found": [{"bid", "name", "addr", "known", "moved"}]}`; `known` is the id of a bridge already connected. `moved` (0.10): the
id of a link whose bridge has this `bid` but another address stored, else `null`: it says it has a new address, which anyone who
heard the id can say, so nothing is asked there and nothing changes; offer to ask it, or a new link. One at a time
(`429`); `409` while `discover` is off. A bridge that allowed this one and answers from a new address (and does not
name its stored one among its own) is asked for its sealed list there, at most 3 places; only when that opens is the
new address stored, and the answer waits at most 20 s for those checks. A link is never sent to an address found this way. Takes a little over 3 s; what has answered so
far is in `GET /nearby` meanwhile. With the round by address it takes about 8 s, and up to 20 s more while moved bridges
prove themselves.

`GET /nearby` has, from 0.11.2, `"search": {"running": bool, "found": […as above]}`. `found` holds what the searches
under way have heard, and is empty when none of the page's runs (a paired bridge at a new address is not in it before it
has proved itself). A page takes its absence as a bridge that answers only at the end.

#### `POST /{token}/nearby/ask` and `DELETE /{token}/nearby/ask/{id}`

Body `{"bid": "<16 hex>"}` of a bridge a search in this run found (else `404`): the page never names an address. Answers the
entry of `out` once the other bridge shows the request or did not take it. `429` at 2 asks at once; `409` at 8 remembered
bridges. With `"both": true` (0.11.4) the other direction is offered as well, where sharing is on and a place for a pair is free; else it goes one way as without. Only a page that can show
what `confirm` asks sends it. The bridge keeps asking without the page, also when the page goes away before this is answered. `DELETE` stops
(`204`) and wins over a yes that arrives with it: a bridge that ask had just connected is forgotten again.

#### `POST /{token}/nearby/answer`

Exactly `{"rid": "a1b2c3d4", "allow": bool, "block": bool}` (not both `true`), and from 0.9 with an allow also
`"stream": true` to let it stream from this bridge (`stream` with a deny, or not a boolean: `400`; a 0.8 bridge refuses
the key). Deny keeps that address and `bid` away for 10
minutes; `block` keeps the `bid` away until unblocked (at most 32, the oldest forgotten) and takes away the access it had. `404` when the request is over;
`409` at 16 allowed bridges. Answers like `GET`.

With an allow also `"both": true` (0.11.4; with a deny or not a boolean `400`): take up the other direction. Without an offer, or with no place among the 8 bridges, it changes nothing. Where it was taken up,
`returning` has the new pair, and the page must then say "linked with", the other bridge's name and the digits that were typed (`code`): that is what the other owner is asked to look for.

#### `POST /{token}/nearby/confirm` (0.11.4)

Exactly `{"pid", "yes": bool}`, and with a yes optionally `"stream": bool` (else `400`), for a `pid` of `confirm`; or, where that is `null`, exactly `{"remote", "yes": bool}` with its `remote`. Only from a page on the computer the bridge runs on (else `403` `not-this-computer`).

- `"yes": true`: the other screen shows `code`. The held pair is stored and answers from now on, with "can play from here" as `stream` says and every other switch off. It takes the place of a pair with the same `bid` and address. `409` at 16 allowed bridges; it is still held then.
  With `remote` only the doubt goes (`look`): no pair is made.
- `"yes": false`: it does not. The held pair and the bridge that said yes are forgotten in one write.

`404` when it is over, and for a yes with `remote` while a pair is held. Answers like `GET`.

#### `PUT /{token}/nearby/pairs/{pid}` (0.9)

Exactly `{"stream": bool}` (else `400`): let this allowed bridge stream from this one, or stop it at its next request.
Saved to `nearby.json` first. `404` for a pair that is not allowed. Answers like `GET`. In `nearby.json` a pair carries
`"stream"`; a file without it (before 0.9) loads with it off, and a 0.8 bridge ignores it and drops it on its next save
(so streaming is off again, never on).
A pair also carries `"fetch"`, `"fetchAsk"` and `"fetchRoom"` from 0.11 on (may it ask this bridge to download, with a question each time, at most
how many bytes): off, off and none in a file without them, and dropped by an older bridge in the same way.
One that cannot be read turns `fetch` off for that pair, and the pair stays.

Or exactly `{"plugins": bool}` (0.11.4): its list also names [the plugins installed here](#get-pairpidlistn24-hexetagetagm64-hex). Off until the owner turns it on
or says that the device is his. In `nearby.json` off where it is missing.

Or exactly one of these (0.11), taken only from a page on the computer the bridge runs on (else `403` `not-this-computer`):

- `{"fetch": bool}`: this bridge may ask this one to download ([below](#downloading-for-another-mote-011)). `409` while it is `new`, and where
  nothing can be asked (`wants.can`). Turned off, what waits or runs for it ends at once, and what has come stays in the cache, first to go.
- `{"fetchAsk": bool}`: each request waits for the owner's answer.
- `{"fetchRoom": n}`: the most bytes its requests may hold here: 5, 10, 20, 50, 100 or 200 GiB, or `null` for no limit of its own.

Or exactly `{"seen": true}` (0.10): the owner saw the new pair; `new` is `false` from then on, and nothing else changes.

Or exactly `{"seen": true, "back": true}` (0.11): the owner says that it is theirs. As above, and a pair with `back` becomes a bridge to ask
as well (`GET /remotes`, `pair` there). `409` when 8 are remembered already: nothing changed, and the pair stays `new`. For a pair without `back` it is
`{"seen": true}`. The page sends it only for a press on a notice that says so.

#### `PUT /{token}/nearby/own/{id}` (0.11.4)

Exactly `{"own": "mine"}` or `{"own": "other"}` (else `400`): the owner says whose a linked device is. `id` as for `PUT /sync/{id}`: the `pid` of a pair, or the
`id` of a bridge that let this one in; the answer is for both directions of that device. Taken only from a page on the computer the bridge runs on (else `403`
`not-this-computer`). One change, saved to `nearby.json` first:

| | `stream` | keeping in step | `fetch` | `plugins` |
|---|---|---|---|---|
| `mine` | on | on | on (stays off where nothing can be asked, `wants.can`) | on |
| `other`, the first answer | on | off | off | off |
| `other`, after `mine` | as it is | off | off | off |

- `fetchAsk` and `fetchRoom` stay as they are. Each switch can be changed by itself afterwards, and the same answer again changes none.
- What `other` turns off ends as with the switch itself: what waits or runs for that device is cut, and both libraries stay as they are.
- A `new` pair is acknowledged by either answer, and its `back` taken up, as by `{"seen": true, "back": true}` (`409` when 8 bridges are remembered). That older request says nothing of whose it is.
- Two entries that turn out to be one device (`ties`) have one answer. What the owner said of one of them holds for the other, in the same write and as if he had said
  it there; a switch he turned off by itself stays off for both. Only where he said different things `own` is `null` again and nothing opens: keeping in step then
  stays on only if it was on for both. A `new` pair is not joined before it is acknowledged. The answer is the one stored here, never anything the other bridge sent.
- Linked anew, an entry has no answer, unless it turns out to be a device that has one. `404` for an unknown `id`. Answers like `GET /nearby`.
- `409` for a bridge in doubt (`look` in `GET /remotes`): first its owner looks at the other screen. Until then `PUT /sync/{id}` does not turn keeping in step on for it either (`409`), since this bridge would send its library to
  whoever said yes. After the press it is a device without an answer, in both directions where a pair was held.
- `mine` also keeps the network the device was linked on, and `other` lets it go (`homes`).

#### `DELETE /{token}/nearby/pairs/{pid}` and `DELETE /{token}/nearby/blocked/{bid}`

Takes access away at the next request (a bridge allowed a moment ago and not told yet is not told any more), or unblocks. `204`, also for an unknown id.
`?both=1` for a pair (0.11): the bridges of `GET /remotes` that name it in `pair` are forgotten in the same write.

## Meeting point (UDP 6683)

Added in 0.10 (`meet.rs`). Off until the setting `meet` is turned on ([`PUT /settings`](#put-tokensettings)); sharing does
not turn it on. A browser hides its own home address from a page, and with a VPN that carries the default route it
offers only the VPN's. So this computer's page and a phone's page each name the bridge as a STUN server,
`stun:<addr>:6683` with the `addr` and `tailscale` of `GET /share`: the bridge tells each the address it sees it at,
which is the one the other can reach. A phone that reaches neither address gets no extra candidate and loses nothing.

A subset of STUN (RFC 8489) over IPv4 UDP, on the port searches use (6683, never another: when a program has it,
`meet.port` is `null`):

| Request (exactly 20 bytes) | |
| --- | --- |
| 0..2 | `00 01` Binding request |
| 2..4 | `00 00` length: no attributes |
| 4..8 | `21 12 a4 42` magic cookie |
| 8..20 | transaction id, any |

| Answer (exactly 32 bytes) | |
| --- | --- |
| 0..2 | `01 01` Binding success |
| 2..4 | `00 0c` length 12 |
| 4..8 | `21 12 a4 42` |
| 8..20 | the request's transaction id |
| 20..24 | `00 20 00 08` XOR-MAPPED-ADDRESS, 8 bytes |
| 24..26 | `00 01` IPv4 |
| 26..28 | the sender's port XOR `2112`, big-endian |
| 28..32 | the sender's address XOR `2112a442`, big-endian |

- Anything else gets silence, never a STUN error: another length, type or cookie, or any attribute. Browsers
  send a STUN server the bare 20 bytes: libwebrtc (`StunBindingRequest` in `stun_port.cc`: Chrome, Edge, Safari)
  adds no attribute, and Firefox (nICEr's `nr_stun_build_req_no_auth`) none either. Read in their sources on 2026-12-26; seen
  on the wire from desktop Chrome only.
- Answered: this computer (loopback, or one of its own private or `100.64.0.0/10` addresses), another device on-link on a home network
  (as [above](#bridges-nearby): any adapter with a private address and a /16 to /30 mask, so also a VPN's shared subnet, whose
  hosts then learn their own address), and any `100.64.0.0/10` address while this computer has a Tailscale address. Never a public
  address, IPv6, or a source port below 1024.
- At most 4 answers a second to one address and 40 in all. Both browsers ask again when an answer does not
  come (after 100 to 250 ms, then ever later).
- The answer leaves from the address the system picks by its route to the sender (the socket is bound to every
  address), as a search's answer does. Browsers take it only from the address they asked. That is the same one
  for a device on the home network and one on the tailnet, but not when this computer has two adapters
  on one subnet and was asked at the other one; that request then goes unanswered for the browser.
- It says only what the sender's own packet carried: no name, id, key or version. It shows that something
  answers STUN here.

It cannot carry a key (a browser sends a bare request), so a sender's address can be forged by a device that can already send
to this port. Such a device makes the bridge send at most 128 bytes a second of STUN to one private address, 1280
in all, 1.6 times what it sent itself, less than it could send there directly. An answer is never a question, so
two bridges cannot be set to answer each other.

## Flags

| Flag | Default | |
| --- | --- | --- |
| `--site <url>` | built-in `MOTE_SITE` | Page to pair with, and then the only origin answered: neither built-in one is |
| `--no-open` | | Do not open the browser |
| `--install` | | Install even when other flags are given (normally a copy started with flags runs where it is) |
| `--no-install` | | Run from here; never install or update (also the environment variable `MOTE_NO_INSTALL`) |
| `--uninstall` | | Remove the installed program, its version file and the start-at-login entry; refused while a bridge runs (`quit the bridge first`). Data, cache and kept files stay; their paths are printed. On Windows, run from the installed copy, it prints the folder to delete |
| `--autostart` | | Given by the start-at-login entry: no browser, and on Windows no window (it starts itself again with `--background`) |
| `--share` | | Share this bridge's list with other bridges at start-up (see [Other bridges](#other-bridges)); the page can turn it off for that run |
| `--lan` | | Listen on all interfaces (IPv4 literal Host/Origin); enables stream tickets |
| `--cache-dir <abs path>` | per OS, below | Cached torrent data |
| `--keep-dir <abs path>` | per OS, below | Kept files |
| `--data-dir <abs path>` | per OS, below | Index and stored metadata |
| `--cache-limit <size>` | `20GB` | `500MB`, `1.5GiB`, bytes… (decimal units, `KiB/MiB/GiB/TiB` binary) |
| `--no-cache` | | Old behaviour: temp dir, wiped on exit, `stream` only, everything dropped 90 s after the page goes away |
| `--version` | | |
| `--licenses` | | Print Mote's licence, librqbit's notice and the Apache License 2.0, and exit |

Defaults:

| OS | data | cache | keep |
| --- | --- | --- | --- |
| Windows | `%LOCALAPPDATA%\Mote` | `%LOCALAPPDATA%\Mote\Cache` | `%USERPROFILE%\Downloads\Mote` |
| macOS | `~/Library/Application Support/Mote` | `~/Library/Caches/Mote` | `~/Downloads/Mote` |
| Linux | `$XDG_DATA_HOME/mote` or `~/.local/share/mote` | `$XDG_CACHE_HOME/mote` or `~/.cache/mote` | `$XDG_DOWNLOAD_DIR/Mote` or `~/Downloads/Mote` |
| Android (Termux) | `~/.local/share/mote` | `~/.cache/mote` | `~/storage/downloads/Mote` if `termux-setup-storage` was run, else `~/Downloads/Mote` |

The cache and keep directories must not contain each other (startup error). If another bridge
already uses the data directory (lock file), a second copy started without flags opens the running
bridge's pairing link and exits; one started with flags runs as `--no-cache` and says so.

### Install and start at login (0.6)

A release build started without flags (other than `--no-open`) installs itself for the user, before
it opens any socket or the data directory: it copies itself to the install path,
registers start at login (as saved, on by default) and starts the installed copy, which is the only
one that ever listens. If a program is installed already it is asked its version (`--version`): the
same or a newer one is started instead (never downgraded), an older one is replaced, and one that does
not answer is left alone (this copy then runs where it is; `--uninstall` clears the way). Installs and
updates take turns (`mote-bridge.lock`), and a swap that was cut off is undone at the next start (from 0.10.2 only one that left `mote-bridge.swap`, and not with `--no-install`; a program somebody removed is not put back). A copy started with other flags, `--no-install`,
`MOTE_NO_INSTALL`, a restart, a debug build, or Android runs where it is. If a bridge is already
running, the new version is installed and the console says to quit that one and then start the installed
one (a restart from the page starts the program it ran from, which may be another path).

| OS | Program | Start at login |
| --- | --- | --- |
| Windows | `%LOCALAPPDATA%\Programs\mote\mote-bridge.exe` | `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`, value `MoteBridge` = `"<path>" --autostart` |
| macOS | `~/Applications/Mote/mote-bridge` | `~/Library/LaunchAgents/io.github.jaminb.mote-bridge.plist` (`RunAtLoad`, never `KeepAlive`; `launchctl` is never run) |
| Linux | `~/.local/bin/mote-bridge` | `$XDG_CONFIG_HOME/autostart/mote-bridge.desktop` or `~/.config/autostart/` (a path the `Exec` key cannot hold safely: no autostart) |
| Android (Termux) | none | none |

## On disk

```
<data>/index.json              the index (JSON, written to index.json.tmp then renamed). From 0.11 a torrent has "origin": {"all","asked","before","vouched"}: are its stored trackers
                               all it has (null: nobody can tell), which files another Mote asked for that the owner neither played nor kept, of which nobody can tell, and for which the owner vouched.
                               `torrents/<hash>.less`, empty, says that it has a tracker off the public list or that some are not known, also when the index is lost. From 0.11 a file may hold "watched" (when it
                               was watched to its end, unix seconds), and the index "marks" (since when the bridge keeps that)
                               and "marks_id" (what names them); an older bridge drops all three on its next save. From 0.8.0 it may hold
                               "parts": the keep directory's part files the bridge is copying (below), recorded
                               before each copy starts, so a start can remove one a quit or crash left. Since
                               stream health it may hold "line" ({"peak","at"}: the highest download rate the
                               bridge measured) and per torrent "seen" ({"at","peak","peers","secs"}: what it
                               measured while it last fetched it); numbers only, and a 0.8.0 bridge drops both
<data>/torrents/<hash>.info    the torrent's info dict (what the info-hash is the SHA-1 of; written to
                               <hash>.info.tmp then renamed)
<data>/lock                    held while a bridge runs
<data>/library.json            the library mirror (written to library.json.tmp then renamed)
<data>/bridge.pid              the process id of the bridge holding the data directory
<data>/settings.json           settings changed from the page (written to settings.json.tmp then renamed)
<data>/net-<id>.json           a network (0.11): {"v":1,"on","account","next","made","looking","search","first","up"}: what is looked for there, if anything; `search`, only when it is true: may it be searched; `first`, only for one without a sign-in: whether it waits for a first press, what became of the name the bridge made, and whether the owner was asked about sharing; is it on, the login as plain text, those with a made password that
                               the network has not answered yet (at most 8), when names were made up, and, once there is any, "up":
                               {"slots","limit","day","songs","people"}: how much may go out and how much did, never to whom. Owner-only (on Windows with the
                               directory's rights); written to net-<id>.json.tmp then renamed. One that makes no sense is renamed
                               net-<id>.json.unusable-<time> and the network is off; one that cannot be read stays, and is read again before
                               anything is written
<data>/net-names.json          what the page said is music (0.11): {"v":1,"items":{"<h>":{"kind","artist","artistShown","album","year","files"}}}, only of what is here. Owner-only
<data>/net-left.json           what the owner left out of sharing, for all networks (0.11): {"v":1,"key","left"}: ids of torrents, `<h>:<i>`, artists, and for
                               what a network brought marks (HMAC-SHA-256 under `key`, which never leaves the bridge). Owner-only. While it cannot be read, or makes
                               no sense, nothing is shared and nothing is written over it; set aside as .unusable-<time> only when the owner has looked
<data>/net-<id>.forget         empty: the login in the file beside it was forgotten and could not be deleted. It is not used
<data>/plugins/<id>.zip        plugin packages (written to <id>.zip.tmp then renamed; never unpacked)
<data>/share.json              sharing: on/off, its port, the links (keys), whether a first link is made by itself (0.11) (written to share.json.tmp then renamed)
<data>/remotes.json            other bridges: addresses, port, key, name (written to remotes.json.tmp then renamed)
<data>/nearby.json             this install's id, where it is visible and until when (0.11), with the hardware address of the router there (0.11.4), allowed and blocked bridges (and whether each
                               may stream from this one, 0.9), and those that allowed this one, with the pairs'
                               secrets (owner-only like pairing.json)
<data>/told.json               how each linked bridge stood when its list was last read, and what it ended that the owner has not read (0.11.4): owner-only; one that cannot be
                               read is renamed told.json.unusable-<time>, and the next lists are taken as they are
<data>/sync.json               keeping in step (0.11.3), only while it is on with somebody: when each entry of the library and each mark of a file changed, and how far each
                               linked bridge is with it; owner-only; one that cannot be read is renamed sync.json.unusable-<time>, and the bridges begin anew
<data>/sync-back.json          what linked bridges removed from the library here in the last 30 days, to be put back (0.11.3); owner-only, only while there is something
<data>/wants.json              what other bridges asked this one to download (0.11): {"v":1,"lines":[…],"withdrawn":[…],"marks":{…}},
                               the requests and, per torrent and file, whose the bytes are; owner-only; one that cannot be read is renamed wants.json.unusable-<time>
<data>/trackers.json           the maintained tracker list (0.8.0): {"v":1,"etag","fetched","checked","tried","fails",
                               "list":[{"u","since"}],"ever":[…]}, the bridge's own serialisation (written to
                               trackers.json.tmp then renamed), from 0.11.0 also "web" (as "list", the http entries for a run behind
                               a proxy) and "proxied":true after such a run; read strictly, every entry checked again; one that
                               is not the bridge's own is renamed trackers.json.unusable-<time>. None in a temporary run
<data>/pairing.json            the pairing: {"v":1,"port":N,"token":"…"}, owner-only (written to pairing.json.tmp then renamed)
<data>/gate.json               what the owner asked of the gate (0.11.0): {"v":1,…}, a stop, a VPN's connection or a proxy with
                               its login; owner-only (as pairing.json; on Windows it has the directory's rights). Only
                               there once something was asked, or in a new installation (`"ask":true`). Read before the engine starts, and while it says stop, or
                               cannot be read, nothing goes out for torrents. One that is no record is renamed
                               gate.json.unusable-<time> and torrents stay stopped; one of a newer bridge, or that could
                               not be read, stays, and is read again every 30 s. A bridge that did not get the lock, and
                               one with --no-cache, obey the record of the directory they would have used and never write it
<data>/gate.stop               empty; there only after a stop over a hold that could not be written into gate.json
                               (0.11.0): the record then reads as stopped. The next record that is saved takes it away
<data>/gate.held               empty; there while gate.json holds something. gate.json gone with this still here is closed
<data>/gate.hint               when the owner was last asked about a VPN or a proxy: {"v":2,"at","n","never"}; owner-only, says
                               nothing about the gate. There from the first start of 0.11.0 on. One that cannot be read
                               counts as answered now and is read again before it is written; one of a newer bridge is
                               never written over (answers then count for that run: `500` `not-saved`)
<data>/dht.json                librqbit's DHT routing table, peer store and DHT port (0.7.3; every 60 s, written to
                               dht.json.tmp.<pid> then renamed); none in a temporary run. One that is not JSON is
                               set aside as dht.json.unusable-<time> and the table starts empty; one that cannot be
                               read (held by another program) is left alone and not kept in that run. A start that
                               fails with it (its remembered UDP port taken) starts again without it, on a random
                               port, and never touches <cache>/.session for that. It keeps the DHT node id and port
                               across restarts, so DHT nodes can tell it is the same install on another network
                               (as libtorrent's saved state does). A VPN hold turned on or off gives it a new id and port;
                               the nodes it knows stay
<data>/dht.held                empty; there while dht.json was last used under a VPN hold
<data>/bridge.log              the bridge's log (0.8.0): every line it prints, librqbit's warnings and errors, its
                               data-check lines ("Doing initial checksum validation", "Initial check results"), the
                               start-up settings and a panic, each with a UTC time. Owner-only (as pairing.json).
                               At 1 MiB it becomes bridge.log.1 (one older file, replaced each time). Every line is
                               redacted: no token, pairing link, link key, ticket, pair secret or 32+ hex key (info-
                               hashes stay), and URLs only in their shareable form (a tracker's passkey path, query
                               or credentials become /[redacted]). From 0.8.0 librqbit's lines have an IPv4 address
                               written as four dotted numbers (with or without a port) and a bracketed or plain IPv6
                               address replaced by [address], a quoted string and an absolute path replaced by
                               [path], and lose their address and path fields (the bridge's own lines keep its own
                               listen and LAN addresses). Not caught: an IPv4 address with leading zeros, an
                               unbracketed IPv4-mapped IPv6 address with a port, an unquoted relative file name in
                               librqbit's text. A kept file is named by its torrent's info-hash and file index, an
                               error of librqbit's the bridge logs loses quoted strings and absolute paths ([path]),
                               and the start-up line names no directory (the console does). Read the log before
                               sending it to anyone. The bridge's own lines: the same line at most
                               5 times a minute, 2000 a minute in all; librqbit's: 10 a minute from one place in
                               its code, 120 in all, and its data-check lines by text, 1000 a minute ("… repeated
                               K more times"). A file that cannot be rotated is emptied in place, which its first
                               line says. None in a temporary run (--no-cache, or another bridge holds the data
                               directory). From 0.10.2 a start refused because --site, --data-dir, --cache-dir or
                               --keep-dir has no value, or has it after a "=", says so here too: "not started:"
                               and the reason, which names the flag and never what was given with it. It goes to the
                               log in --data-dir, or in the usual data directory when that flag is not given or is
                               itself the wrong one; not with --no-cache, not into a directory without a `lock` or
                               `bridge.log` (no bridge has been there), and not while another bridge holds it. From 0.8.0 the start line gives the peer limit in effect, and on
                               macOS, Linux and Android a line "Files: this program may hold N open at once" (the
                               open-file limit after raising it to the system's maximum; "Files: no limit on open
                               files" when there is none). When the raise fails the line is a WARN: "Files: could not
                               raise the open-file limit (why); it stays at N" (or "; there is no limit"), or, when
                               the limit cannot be read either, "Files: could not raise or read the open-file limit
                               (why); assuming 256". Any of them ends with "; peers per torrent limited to M" when
                               the limit cut the peer limit, and with ", since the library's torrents keep K files
                               open" when those files alone put it at the floor of 32. While torrents run, a
                               "Peers:" line (15 s after a torrent starts, then every 5 minutes, only when connects
                               were tried since the last one; a start soon after a line waits until a minute after
                               it, so at most one a minute) counts the running torrents' peers (connected,
                               connecting, waiting, failed, known) and the connects tried and made (IPv4 and IPv6):
                               numbers only: that line names no torrent, name or address (other lines name a
                               torrent by its info-hash)
<data>/bridge.log.1            the previous bridge.log
<install dir>/mote-bridge[.exe]          the installed program (release builds; see Install above)
<install dir>/mote-bridge.lock           empty; held during an install or a swap
<install dir>/mote-bridge.new[.exe]      transient: a staged update
<install dir>/mote-bridge.swap           transient, empty: a swap is between its two renames (0.10.2, Windows)
<install dir>/mote-bridge.setup[.exe]    transient: a staged install; deleted at the next start
<install dir>/mote-bridge.old[.exe]      transient (Windows): the program set aside by a swap; deleted at the next start
<cache>/<hash>/<file path>     torrent files, sparse, as in the torrent (no name folder)
<cache>/<id>/item.json         an item of a network (0.11): where it comes from, its files, what of each is on the disk for
                               certain, whether it was looked at, and a copy into the keep directory that is under way; for a file
                               also "want" (what song it is) and "copy" (whose copy it comes from now), if any (written
                               to item.tmp, synced, then renamed). One that cannot be read is renamed item.json.unusable-<time>
<cache>/<id>/<i>.part          the bytes of its file i. No name from a network is in the cache directory
<cache>/.session/              librqbit's session (fastresume): session.json (the torrent list), <hash>.bitv (each
                               torrent's verified pieces) and <hash>.torrent. A session.json librqbit cannot start
                               from (torn by a power cut, one entry it refuses) is renamed session.json.unusable-<time>
                               (with session.json.tmp, if there) and librqbit starts again without it; every
                               <hash>.bitv stays and is used when the index adds that torrent again, so only a sample
                               of pieces is checked (0.8.0; before, the whole directory was set aside and every
                               torrent was hashed in full)
<cache>/.session/<hash>.bitv.new  transient (0.8.0): the bridge's own copy of a torrent's piece bitfield, written there
                               then renamed over <hash>.bitv (pieces kept across a take-out, a reload or a keep move)
<keep>/<torrent name>/<path>   kept files of a multi-file torrent
<keep>/<file name>             kept file of a single-file torrent
<keep>/.<name>.mote-part       transient (0.8.0): a kept file being copied across volumes, beside its place; made by
                               the copy itself, hard-linked (or renamed) into place when whole, recorded in index.json's
                               "parts" until it is gone
```

Names in the keep directory are sanitised for every OS (`<>:"/\|?*`, control characters,
reserved Windows names, trailing dots/spaces, length). An existing file is never overwritten:
` (1)`, ` (2)`… is added.

## What survives a restart

- The index: every torrent's magnet, name, file list, modes, last use, kept paths.
- Cached data, with librqbit's per-torrent piece bitfield, so nothing is re-hashed in full
  (a sample of pieces is re-checked). librqbit writes that bitfield only every 16 MiB of
  pieces and when a torrent's selection finishes; from 0.8.1 the bridge also writes it when it
  pauses a torrent and at exit (a quit, a restart, an update, Ctrl+C, closing the console
  window), so those normally lose nothing; not when that write fails, or at an exit that waited
  3 s for other work or for the disk (one log line says so), nor when Windows ends a closing
  console window's process (after about 5 s) part way, nor when a 16 MiB write librqbit queued
  just before a pause lands after the bridge's. In each of those the file is only older. Before
  it writes, the bridge makes the data of the pieces it adds durable (`fsync`), so a power cut just
  after a pause or an exit leaves no piece claimed without its data; if that fails, nothing is
  written. After a pause this runs in the background (from 0.9.1), so on a busy disk no request
  waits for it but one that must take that torrent out, load it again or delete it (a play that
  needs its trackers changed first, whose write then goes before the others; a kept file moved back,
  a drop, a delete): it waits up to 30 s, holding up nothing else. Evictions, keep moves and tracker changes of that torrent come after
  it. A torrent started again before it ends is not written then, but at its next pause; one taken
  out before it ends keeps only the pieces known to be on disk, the rest is fetched again.
  A hard kill or a crash mid-download can still lose up to 16 MiB of recent pieces per torrent,
  fetched again. librqbit's own 16 MiB writes do not make the data durable first, so a power cut
  or OS crash within the OS's write-back window after one of those can still leave a piece claimed
  whose data never reached the disk, which the next start's sample check may not catch (this
  predates 0.8.1). A real power cut was never tried.
- Torrents with cached data are loaded paused; unfinished `warm`/`keep` files resume at once.
- A kept file deleted or moved by the user is no longer listed as kept (its mode becomes
  `stream`); the bridge does not fetch it again on its own.
- An unreadable or newer `index.json` is renamed `index.json.unusable-<time>` and the bridge
  starts with an empty index, then rebuilds entries for every torrent librqbit still has
  (modes reset to `stream`). An unreadable librqbit session list is renamed
  `.session/session.json.unusable-<time>` and its piece bitfields are kept (see On disk; a `.session` that is not
  a directory is renamed `.session.unusable-<time>`). Nothing is deleted in either case.
- A cache directory that moved since the last run (librqbit's restored torrents name the old place): each torrent
  is loaded again from the new place and checked in full. Its bitfield is not carried over: it describes the old
  place, and a copy cut off part way could pass librqbit's sample check.
- The library mirror: every document, its `rev`, and the library `rev`. It is written at most
  every 2 s while it changes and once more on a clean exit (Ctrl+C, closing the console,
  SIGTERM); a hard kill can lose the last 2 s of changes, which the page still holds and pushes
  again on its next `full` push. An unreadable `library.json`, or one written by a newer bridge
  (`"v"` other than 1), is renamed `library.json.unusable-<time>` and the bridge starts with
  an empty library (`rev` 0); nothing is deleted. File shape:
  `{"v":1,"rev":7,"items":[{"r":3,"d":{…the document…}}, …]}` (`r`: the `rev` at which the
  item last changed).
- With no page in touch for 90 s and no live lease, reading stops; `warm`/`keep` downloads continue
  until done, then the torrent pauses. A torrent with nothing to fetch is always paused, so the
  bridge does not sit seeding. Viewing leases are memory only: a restart forgets them and the page
  sends its lease again within 20 s.
- The pairing (`pairing.json`): the same token, and the same port when it is free.
- The maintained tracker list (`trackers.json`): its entries and since when each is listed, the ETag
  and when it was last fetched, so a restart neither fetches before a day has passed nor starts
  the 20 hours again.
- Pauses ("fetching now"): a paused `warm`/`keep` file stays paused (it plays when watched); a paused
  stream and stop all are forgotten.
- Sharing: on/off, its port and the links (`share.json`); when it says `on` (or with `--share`),
  sharing starts again at start-up. Other bridges (`remotes.json`). Visibility, allowed and blocked bridges and the pairs' secrets
  (`nearby.json`); requests, asks and denials are not kept. When a link was last used is not kept. An unreadable
  `share.json`, `remotes.json` or `nearby.json` (or `"v"` other than 1) is renamed `<file>.unusable-<time>` and the
  bridge starts with sharing off / no other bridges.
