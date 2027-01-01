# Known gaps of what goes between devices (do not paper over them)

Other bridges, bridges nearby, play links, lending and playing from a pair, remotes, keeping in step,
downloads on another Mote: the bridge's half and the page's half together. Not loaded by itself: find your
topic in the list and read that entry before you change the area or say that something works. The page's
other gaps are in `gaps-page.md`, the bridge's in `../bridge/GAPS.md`.

The entries were written when they all stood in one file with the rules: "above" and "below" in an entry
mean another entry, named by its title, which may now stand in another of these files; "rule N" is the
numbered rule of the root `AGENTS.md`.

Topics, in the order they stand below (the parts of "Bridges nearby" are named in bold inside it: Finding, Found at home,
Beside a VPN, The meeting point, Plugins told to allowed bridges, Addresses that follow, Play links, Sharing
that waits, Lending to a pair, Playing from a pair, Whose it is):

- Other bridges
- Bridges nearby
- Plugins on your other Motes
- Remotes
- "Ask me now"
- Keeping in step
- Download on another Mote

## Entries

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
* Bridges nearby (`nearby.rs`, `js/nearby.js`, `js/qr.js`): unit-tested, ask → allow → sealed list in process on 127.0.0.1, and the
  page in headless Chrome against a fake bridge. Never run: any of it between two real bridges or on a real
  network, so also not the broadcast and its 1.5 s window, the firewall prompt on Windows (one is expected for TCP and
  UDP together), the Local Network prompt of macOS 15 for a bridge started at login, telling Tailscale's interface from others on
  each system, a DHCP change, and a phone camera reading the code from the screen (the code was read back from screenshots). Android
  filters incoming broadcasts, so a Termux bridge can search and ask but is not found. A network from before 0.11.4, or one whose
  router could not be read, is remembered by its subnet only: another network with the same subnet (a café on `192.168.1.0/24`)
  counts as home until the owner presses hide.
  **Found at home** (0.11.4; `home.rs`, `neighbours::routers`, `Data::found_at` / `show_at_home` / `linked_at`, `linked_at` in `api.rs`): a network kept without an end is its
  subnet and its router's hardware address. The router is the one in the system's table of ways out that lies on the network card's own
  subnet, as that card's neighbour table has it, whatever holds the default route; nothing is sent to learn it. Unit-tested over
  made-up tables; never run on a real network, nor beside any VPN. Silent at home, until a press or the next linking: after a new router,
  and while the system has no neighbour entry for the router (an idle card) or a VPN took the card's own route. Each way to link a device notes where (`met` in `nearby.json`), and it counts only while
  that device is the owner's own: an old link has no such note, so calling it "mine" keeps no network. Nothing is noted when
  the device came over Tailscale. A café where the owner links a device of his own is
  kept as well. Who copies the router's hardware address passes for home. `nets` and `visible` stay beside `homes`, and an older
  bridge that reads the file is hidden where only `homes` or `met` was. Whoever is on a chosen network can read the computer's name. The four digits help only an owner who
  compares them; a wrong guess has 1 chance in 10,000 per rate-limited attempt. Blocking is by install id, which
  a hostile device can change; the rate limits are the bound. While the video element itself is fullscreen a request cannot be drawn and waits.
  The page of the new linking (0.11.4: the four ways, the question after four digits, "whose is it?", the networks list, the told card) ran in headless Chrome against a stand-in
  bridge at 390 and 1280 px: never with a real bridge, two real Motes, a real phone or a television's keys.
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
  **Plugins told to allowed bridges** (0.10.1, `plugins` on a pair since 0.11.4, `share::pair_listing`; the setting `sharePlugins` is left for older pages and is a change of every pair): unit-tested,
  and off Windows both list routes over the whole `App` without a listener. The page's switch is in the device's row. Never run between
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
  **Playing from a pair** (0.9, reworked in 0.10: `relay_pull.rs`, `relay_peer.rs`, setting `fromMotes`, on by
  default from 0.11.4, off where bridges were linked before that, applied at once; never run between two real bridges; the page's switch **Play from each other** in this Mote's row under devices): when a request loads or starts a torrent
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
  Going back to a 0.8 bridge: from 0.11.4 on `settings.json` always holds `fromMotes`, and 0.8 sets it aside.
  **Whose it is** (0.11.4, `Nearby::set_own`, `PUT /nearby/own/{id}`): the owner's answer and what it opens, and `settle_links` in `lib.rs` for the first start after the
  update: unit-tested, off Windows over the whole `App`; the page asks it. Never run between two bridges. A bridge whose four-digit hold ran out without the press stays linked in one direction and
  in doubt (`look`): it is seen and played from, and cannot be called "mine" or kept in step before that press.
* Plugins on your other Motes (`plugins` in a paired bridge's list, bridge 0.10.1): a stranger's claim (`checkPlugins`: the first 64
  entries, id pattern, `parseVersion`, 64 hex, each id once), kept in memory with the listing, never stored. It is a hint only:
  drawing it asks nobody; **review** reads the user's own repositories and goes through the consent dialog, which compares
  the checksum (`hintWords`) and never calls the plugin safe. `hintNow` looks again after the fetch: an id installed meanwhile stops there. A changed list redraws `#pmotes` only, never the page's forms. Never fetch a package, an address or an update from the other Mote.
  The repository a library file names (`claimedRepo`) is offered on the plugin's row, by a press with its own dialog, and never
  one on this computer or the home network, nor a ref, or a web address into a forge (a stranger's pull request is served under the owner's
  name; `borrowed` in `plugin-repo.js` warns when the user types one). Run in headless Chrome against a stand-in bridge only.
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
* "Ask me now" (`nudge.rs`, `told.rs`, `js/told.js`, `TD` in `js/app.js`): run in tests with two bridges in one process, never between two real Motes, over Tailscale or on Android; the page in headless Chrome against a stand-in. Locks: `nearby` first and let go,
  then one of its own at a time. `changed` is called after a change of the owner's only, never for what another Mote sent: a new route that changes a pair, sharing or what is shared calls it. That a Mote paused is
  worked out (its message came, then nobody answers), so one that is switched off seconds after a change is said to have stopped sharing. A `404` for a pair has no seal, so another bridge at the
  same address can say it; it counts after a minute. Only a device linked in both directions, known to be one, is told. Whatever writes `nearby.json` is in `api.rs`, and
  `every_route_that_changes_a_pair_tells_the_linked_mote` goes over it: a new route calls `nudge::changed`, and `nudge::remember` before a device may go, or is named there with its reason.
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
