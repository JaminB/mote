# The bridge's source files

What each file of `bridge/` is for. Not loaded by itself: read the part you need. A file's own head comment
says more; where the two differ, the code is right and this file is corrected.

```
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
                bothways.rs four digits for both directions: the offer in a knock's reveal, the pair held until the owner's press, the bridge tried until then, the doubt
                until it (tested in process, a test for each line of the threat table in API.md)
                beside.rs a request to a paired bridge at home once more from the network card, when a VPN took the usual way: which address may go so
                (`card`), the order of the two ways, which one worked last (tested on 127.0.0.1; `egress/sources.rs` holds who may use it)
                neighbours.rs the system's neighbour table and its ways out, read only (parsers tested)
                home.rs the networks the bridge is found on for good: subnet and router's hardware address (tested)
                wants.rs what other Motes asked this one to download: the wire, the book and its states, wants.json (tested)
                want_host.rs the door for such a request (`POST /pair/{pid}/want`), and the one place that keeps the book and saves it
                want_ask.rs asking another Mote to download there: sealed, only where its list said `fetch`, its book checked before the page gets it (tested on 127.0.0.1)
                instep.rs linked Motes keep in step (#446): the ledger (`sync.json`), the records, the merge and its bounds; pure (tested)
                instep_back.rs what linked Motes removed here, kept for 30 days to be put back (`sync-back.json`, tested)
                nudge.rs "ask me now" (`POST /pair/{pid}/nudge`): its door, who is told of a change, whose list is read; told.rs what linked Motes ended, kept for the owner (tested,
                with two bridges in one process on 127.0.0.1)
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
```
