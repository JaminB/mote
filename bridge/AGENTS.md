# The bridge (`bridge/`)

Read this whole before you change anything in `bridge/` or `android/bridge-jni/`. The root `AGENTS.md` has the
rules that hold everywhere (tests, docs, git); this file has what only the bridge needs. Rules 8 and 9 stand
here word for word: the root file gives them in short form only, and these are the ones that bind.

* `API.md` is the HTTP contract; change it with the code.
* `LAYOUT.md` says what each source file is for. Read the part you need.
* `GAPS.md` lists what was never run, what is not supported and what cannot be closed. It starts with a list
  of its topics: look there before you say that something works, and before you change one of them.
* What goes between two devices (sharing, nearby, play links, lending, keeping in step) has its gaps in
  `../agents/gaps-motes.md`.

## Rule 8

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
   never turns it off, `steady.rs`), a separate listener on its own port with exactly eight routes. The first is `GET`/`HEAD /guest/{key}/list`: metadata only, from the bridge's own index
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
   while `plugins` is on for that pair (off until the owner says on this bridge's own computer that the device is his own, or ticks it), `plugins`, the id, version and sha256 of each installed package
   (at most 64) and nothing else: no name, package, setting, plugin data or source, and no route that gives a package (`share::pair_listing`). Beside it `ties` (`Nearby::mark_ties`): four tags, of which one shows, only to a device that holds the secrets of both directions,
   that this bridge was let in by it, and `gives`: whether this pair may stream, ask for downloads, keep in step and see the plugins here, as four booleans; a `bid` alone never joins two entries (`Nearby::join`). The next two are for a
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
   on the computer the bridge runs on: `own_computer`; the owner's answer that the device is his own turns it on; no answer of the other side does). Peer, `Host` and no `Origin` as for a pair's list; the body sealed, at most 1 KiB before the sealing (28 bytes more as sent), and nothing of it opened before a MAC under
   the pair's secret over the whole request is right; a counter that is never accepted twice; the answer sealed. The engine gets the hash, and which file numbers to fetch, and nothing else that came from the other side:
   never a name, tracker, address or path. What it fetches goes through the gate, only into the cache, never to `keep`, never a private torrent, and gives way to
   what the owner has: nothing of the owner's leaves the cache for it but a torrent the bridge knows, at that moment, to be watched to the end. While a download of his own gets something, it waits. A torrent that was not here before is in the lists of the pairs that asked for it,
   lent to them, and in no other list and lent to nobody else until the owner makes it his own; one that was his stays in the lists it was in, with what is fetched in it. The switch off, the pair removed or sharing stopped ends what waits and runs, once that is saved.
   The seventh is `POST /pair/{pid}/sync` (`instep_run.rs`), for a pair whose owner turned on keeping in step (`sync` on that pair, off until then, only on the computer
   the bridge runs on: `own_computer`; the owner's answer that the device is his own turns it on; no answer of the other side does). Peer, `Host` and no `Origin` as for a pair's list; the body sealed, at most 300 KiB before the sealing, and nothing of it opened before
   a MAC under a key of its own is right; only a counter above the highest one seen from that pair in this run, also after the switch was off; the answer sealed. It changes only
   entries, marks and playlists of the library (`Ledger::take`): it never deletes a file, starts a torrent or makes this bridge fetch. A removal from there always follows, without a
   bound or a question, but only one that is a tombstone in that Mote's library and was made after the switch was turned on here; a library that is missing, empty, set aside or
   from a backup removes nothing. What it removed is kept for 30 days, and only the owner puts it back, on this computer (`put_back`); when a linked Mote adds it again, it returns from
   that kept document. Other Motes add nothing new once the library holds 25,000 documents, removed ones included, nor more than 200,000 marks in all. No private torrent is told,
   nor one of which the bridge cannot tell, unless that pair's list shows it or that Mote named it first; never a tracker, setting, plugin or key.
   The eighth is `POST /pair/{pid}/nudge`: peer, `Host` and no `Origin` as for a pair's list, no body, a MAC under the pair's secret, a counter never accepted twice; it changes nothing and makes this bridge read that pair's list once, at most every 5 s for a pair. Never add a ninth route.
   Beside them the
   **UDP responder** on 6683, open only while sharing is on: it answers a well-formed 300-byte question from an on-link
   address, only on networks the owner made this bridge visible on; a network kept without an end is known by its subnet and its router's hardware address, and is kept so by the owner's press, or as long as a device that was linked there is the owner's own by his answer on this bridge's own computer (`Data::found_at`): when the last such device is unlinked or becomes someone else's, it ends, and a later "mine" does not bring it back, with name, install id, port and public key and, to a seeker that reads them,
   its home addresses on the networks it was made visible on, never more bytes than it was asked with; nothing is announced unasked. Being visible may have an end (`PUT /nearby` with `for`, 60 to 600 s,
   `Brief` in `nearby.rs`): the bridge ends it, never the page, by whichever clock is there first (`Data::settle`, before every search, knock
   and answer to the page), also over a restart. It is kept apart from `visible` and `nets`: it never brings a remembered network back and never changes what the
   owner chose without an end. Asking without a play link never works over Tailscale or carrier NAT.
   Where the router cannot be read nothing is kept so, and a network kept by its subnet alone from before stays so until the owner's press. Hiding forgets them, and linking keeps none until the owner makes this bridge visible without an end again. The router's address is only in `nearby.json`: never sent, logged or given to the page.
   The page sees the kept networks by the names of the owner's devices that were linked there, and can forget one (`DELETE /nearby/homes/{id}`); its id there is another one in each run, and the router cannot be worked out from it.
   A **play link** (`playlink.rs`) is a kind of its own, made only by the owner with "can play from here" ticked, never out of an
   existing link: its key is `p` + 32 hex, which bridges before 0.10 refuse. The key is never sent, logged or put in a path, only
   MACs made with it; the page gets it only over loopback; `/guest` never takes it, a request that names it in its path ends that link, and nothing
   falls back to `/guest`. It becomes one pair with `stream` on through `POST /knock` (`"v": 2`): the MAC is checked first (wrong ones have a limit apart
   from the four-digit knocks'), the reveal's MAC covers both public keys, both ids and both nonces, and nothing is kept before it is right. The
   first right reveal uses the link up for good within its 10 minutes; it never replaces a pair, whatever `bid` it claims, and the owner is shown the new pair
   until they acknowledge it. A claim may offer **both directions** (0.11, `Back` in `playlink.rs`): only when the claiming page asked with the token, and only
   to the bridge whose key the code names (`pin_of`), so nobody who read the code is let in; the offer is only in the reveal and part of the pair's secret, since who read the code has every MAC's key, and the other direction has a secret of its own.
   The link's bridge keeps it in the pair, never among `hosts`, and asks that bridge nothing before the owner's "it is mine" or "someone else's" (`Nearby::mine`, `Nearby::set_own`). That protects the link's owner; the claiming side is open to that bridge from the `yes` on, and its pair is `new` until its page has shown it. Write order: used, then the pair, then the answer; to revoke, the pair, then the link: a crash between two writes leaves less access, never
   more. Turning `stream` off, removing a pair or stopping sharing also cuts answers under way (`Lender::forget` / `only`), once it is saved: a change that failed or took nothing away cuts nothing (`pair_changed`).
   A four-digit knock may offer the other direction in its reveal, bound into the pair's secret. The asker keeps its pair for it held, answering nothing under it, until its owner confirms on its own computer.
   The bridge that was asked tries the asker's sealed list for at most 11 minutes, only at the address the knock came from, on-link and never past a VPN, and stores it only once that list opened (`bothways.rs`). On the asking side a pair is only held, in memory, for at most 10 minutes: over without the press, it gives nothing and does not come back.
   Every yes to a four-digit ask made here opens a question, also where the other side offered nothing back. It shows the four digits of its own ask, in memory only, until the owner answers or the bridge stops; several that wait are one question.
   Until that press a bridge that let this one in over four digits is in doubt (`look` in `nearby.json`; what cannot be read is a doubt): it can be seen and played from, but is neither the owner's own nor someone else's, is not kept in step (`Nearby::waits`) and is not joined to a pair, since this one would send its library to whoever said yes. Neither time nor a restart lifts that, only the press, linking again or unlinking. Links from before 0.12 and by a code are not in doubt. What the owner said of a pair holds for the direction that comes back later.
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
   while the setting `fromMotes` is on (on by default from 0.12; a data folder with linked bridges and no stored value stores off at its first start; applied at once), on a torrent that is not private, once a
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
   `remotes.json`, `nearby.json`, `told.json` (`told.rs`: how each linked bridge stood and what it ended that the owner has not read; owner-only, set aside when unreadable), `trackers.json` (the maintained tracker list, below), librqbit's DHT table (`dht.json`, never librqbit's own OS default place),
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
   (`remotes.rs`, `nearby.rs`, `relay_pull.rs`, `want_ask.rs`, `instep_run.rs`) are only for their list, to keep in step with a bridge that allowed this one (only while the owner turned that on here), to knock, to say that the owner changed something here (only after a change of the owner's, never after a message or a list), and to read each linked bridge's list once at a start, when sharing is turned on and when told to, to ask a bridge that allowed this one and whose own list said `fetch` to download a torrent the page names there, to look at what became of that, or to take it back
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

## Rule 9

9. **Every change to the bridge's access rules (`host_allowed`, `origin_allowed`, `sites` in `lib.rs`, `Config::parse` / `https_origin` in `host.rs`, `cors`, the token
   check, `host_owns`, the ticket route's `stream_host_ok` / `peer_ok` / ticket lookup, the fetch rules in `netguard.rs`, `check` / `row` and the table readers in `owner.rs`, `Door::load` / `change` / `wanted` in `door.rs`, `parse_file` / `load` / `save` / `already` / `host_ok` / `addr_allowed` / `login_ok` / `by_ok` / `may_be_stopped` in `egress/record.rs`, `decide` / `policy` / `engine_opts` in `egress/way.rs`, `fresh` in `lib.rs`, `ask_first` in `egress/record.rs`, `read` / `mend` in `egress/remind.rs`, `change_times` in `egress/ask.rs`, `parse_ask` / `own_computer` in `egress/ask.rs`, `press` / `carry_out` / `asked` / `keep` / `reread` / `look_again` / `turn` / `run` / `by` / `learned` / `marked` / `with_marks_of` / `prove` / `tried` in `egress/gate.rs`, `Watch` / `find` / `may_be_stored` in `egress/proxied.rs`, `public_name` / `decide_trackers_by_form` in `netguard.rs`, `may` / `port_allowed` / `checked` / `at_proxy` in `egress/stream.rs`, `parse` / `allowed` / `may` / `run` / `one` / `Book::rests` / `Book::greeted` / `Book::found` in `egress/finder.rs`, the networks' `source_ok` / `folder_ok` / `name_ok` / `query_ok` / `size_ok` in `net/rules.rs`, `Item::make` / `Item::parse` / `begins_right` in `net/item.rs`, `Asker::parse` / `Handles::get` in `net/handles.rs`, `scheme_ok` / `given` / `split` / `unescape` / `linked_ok` / `as_link` / `not_ours` / `link_of` in `net/link.rs` with each driver's `read_link`, `is_account` in `net/layer.rs`, `clean` / `Notes::add` / `owner` / `hide` in `net/notes.rs`, `whose` in `net/api.rs`, `source_of` / `messages` / `hide` / `about` in `net/layer.rs`, `read_part` / `start_of` in `net/drivers/soulseek/wire.rs`, `browse_link` (`first` on a link) in `net/api.rs`, `load` / `load_by` / `read` / `set_aside` / `save` / `forget` in `net/settings.rs`, `login` / `Kind::fits` / `choose` / `accepted` / `refused` / `join` / `Who::forget` / `Who::first` / `song` / `First::parse` / `Who::parse` / `Who::file` / `Who::shown` / `next_name` / `Presses::press` in `net/account.rs`, `Up::parse` / `order` / `within` in `net/send.rs`, `shareable` / `part` / `has_id` / `parse_names` / `Is::of` / `Sharing::open` / `Own::of` / `Named::hidden` / `says` / `renamed` / `Left::parse` / `Left::change` / `looked` / `back` / `drop_gone` in `net/share.rs`, `private` / `untold` / `asked` / `vouch` / `whole_files` in `store/shared.rs`, `whole` in `relay_host.rs`, `may` / `asked` / `vouch_for` in `net/shared.rs`, `magnet_told` / `TorrentEntry::tell` / `own_tracker` / `vouch` / `has_all_trackers` in `cache.rs`, `split_torrent` / `all_stored` / `is_less` in `store/mod.rs`, `his` / `note` in `store/asked.rs`, `owners` / `account` in `net/api.rs`, `sign_in_as` / `sign_in_again` / `have_read` / `login` / `forget_account` in `net/layer.rs`, `waits` / `connect_first` / `may_first` / `way_out` / `begin_first` / `left` in `net/first.rs`, `NetGate::end` in `net/driver.rs`, `can_read` in `net/layer.rs`, `body` / `item_ask` / `document` in `net/api.rs`, `hold` / `may_hold` / `may_proxy` / `take_hold` / `carries` / `sent` in `egress/gate.rs`, `from` / `here` in `egress/bound.rs`, `answer` / `records` / `question` / `order` in `egress/dns.rs`, `dht_as_held` in `lib.rs`, `judge` / `same` / `offer` / `likely` and `Looks`' `add` / `turned` / `forgive` in `egress/watch.rs`, the `kind` of `egress/sample_*.rs`, `shape` / `asks` / `possible` in `hello.rs`,
   the SSDP `accept` / `description_ok`, `local_or_on_link`, the plugin zip `validate`, the settings `patch` / `parse_file` / `port_clash` / `save_clash` and `parse_resume` in `settings.rs`, the incoming listener's `listen_opts` / `port_free` in `lib.rs`, the guard's `Gate::check` in `api.rs`, `viewers::parse`,
   `pairing::parse`, `update::verify` / `parse_manifest` / `unpack` / `can`, `install::decide`, `downloads::wanted` / `next_hold` /
   `background_blocked` / `preroll_allowed`, `viewers::pick_prerolls`, the share listener's
   `guest_request_ok` / `guest_host_ok` / `guest_peer_ok` / `v4_cgnat` / `Shares::check` / `Shares::opened` / `parse_ask` / `listing` / `pair_listing` with `Pair::plugins` and the settings patch for `sharePlugins` /
   `start_on` / `knock_request_ok` / `pair_request_ok` in `share.rs`, `home_nets` / `on_link` / `tailscale_ip` / `parse_query` / `accept_reply` /
   `parse_knock` / `Nearby::knock` / `read_ties` / `Nearby::join` / `check_pair` / `parse_change` / `show_for` / `Data::settle` / `findable` / `parse_brief` / `parse_answer` / `parse_pair_change` / `check_relay` in `nearby.rs`,
   the new linking's `parse_own` / `Nearby::set_own` / `set_plugins` / `stored_own` / `parse_ask` / `Asker::step` / `check_nudge` / `show_at_home` / `linked_at` / `found_at` / `met_too` / `tidy_met` / `forget_home` / `parse_homes` / `parse_met` in `nearby.rs`, `settle_links` in `lib.rs`, `Mac::of` / `is_home` / `home_on` in `home.rs`, `routers` / `join` and the table readers in `neighbours.rs`, `secret` / `parse_confirm` / `settle_both` / `hold` / `waits` / `confirm` / `confirm_json` / `refuse` / `returning` / `returned` in `bothways.rs`, `nearby_confirm` / `keep_return` in `api.rs`, `is_nudge` / `request_ok` / `admit` / `answer` / `begin` / `note` / `remember` / `changed` / `gives` / `parse_seen` in `nudge.rs`, `read` / `parse_file` / `heard` / `ended` in `told.rs`,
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

## Commands and release checks

```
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

## How to test Rust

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
