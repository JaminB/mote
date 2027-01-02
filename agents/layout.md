# What each file is for

The page, the remote app, the docs, the tests, the scripts. Not loaded by itself: read the part you need. A
file's own head comment says more; where the two differ, the code is right and this file is corrected. The
bridge's files are in `../bridge/LAYOUT.md`, the Android app's in `../android/AGENTS.md`.

A line here may hold a limit or a rule of that file (a bound, what it never does). Keep it when you change
the file.
"See Commands" in a line means the release checks in `../bridge/AGENTS.md`, "see Testing" the tests in
`plugins.md`.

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
js/bookzip.js   a book's zip read by ranges: directory first, one entry at a time under its cap (tested)
js/epub.js      the inside of an EPUB: details, chapters, contents, cover, locks (told, never opened) (tested)
js/booktext.js  a plain text or one-file HTML page as a book, in the shape epub.js gives; encodings and bounds (tested)
js/bookclean.js a book's chapter to a clean tree: the allow-list, SVG files as elements, pieces, what a book's bytes are (tested)
js/bookframe.js the frame a book is shown in: sandbox, policy, building the clean tree, pictures near the window, its pages
                (tested over a stand-in; the real one: scripts/book-check.mjs)
js/bookplace.js ebooks: how a book's characters are counted, its fingerprint, chapters (tested). The count can never change: places are stored by it
js/bookmarks.js the stored document of a book: place, finished, marks; what several browsers' documents say together (tested)
js/markstore.js where those documents are kept (IndexedDB), between tabs, with the bridge; what was worked out of a book (tested)
js/reading.js   the reader, pure: words of every card, what a press, swipe, wheel and key do, the page's measures (tested)
js/reader.js    the reader's layer over the page: opening, turning, controls, cards, the place (tested over a stand-in frame)
js/bookcss.js   a book's style sheets to Mote's own: allowed properties, values and selectors written anew, colors that can be read, which fonts, every bound (tested)
js/bookstill.js the first frame of a moving GIF, PNG or WebP (tested)
js/otherplace.js  the newer place of another device: when it is offered, its words, both places on the book's page (tested)
js/readmarks.js  bookmarks, highlights and notes in the reader: the ribbon, the bar, the note's card, the lists (tested over a stand-in page)
js/markwords.js  marks in words: counts, a row of a list, what stays when a torrent is removed (tested)
js/markview.js  **your marks** on a book's page (tested)
js/markfile.js  marks in a library file: what an import would do, and doing it (tested)
js/bookpair.js  which chapter of a book is which part of its recording: names, numbers, order, lengths, changes by hand (tested)
js/bookspan.js  from a page to a time and back, as a span as wide as the measured error; which place is further on (tested)
js/pairwords.js every word about a book and its recording: cards, question, check, the lines on the book's page (tested)
js/pairkeep.js  the answer whether the two go together, the places shown, and where a recording was heard to; writes neither place (tested)
js/pairplaces.js  which of the places a reader showed can be reckoned from, and which are left out (tested)
js/heardback.js the way back to where a recording was heard, after a switch; when the new place may be written (tested)
js/pairview.js  the question and **check**: drawing only (tested over a stand-in)
js/readlisten.js  the switch inside the reader: its cards, the marked lines, the offer (tested over a stand-in)
js/alongwords.js  listening with the pages open: when a page turns by itself, and the words of the bar (tested)
js/readalong.js   the bar at the reader's foot while the recording plays, and the following (tested over a stand-in)
js/markdraft.js  notes that could not be stored yet, kept in this browser until they can be (tested)
js/marktext.js  a book's marks as a Markdown file: its text, escaped, and its name (tested)
js/markclear.js  clearing a book's marks as a whole, books whose torrent is gone, the words for both (tested)
js/booktiming.js  reads a book's own timing (EPUB media overlays) within bounds (tested)
js/timingfit.js   whether that timing goes with a recording, and which sentence a place is in (tested)
js/booklink.js  which links out of a book the reader is asked about, and which are never offered (tested)
js/booknote.js  which links in a book are notes, and what a note says as plain text (tested)
js/bookfind.js  search in a book, pure: folding, matching, order, the cap (tested)
js/bookpicture.js  a book's picture alone, in a frame of its own: closer, drag, close (tested)
js/readsearch.js  the reader's search sheet: the field, the hits by chapter, next and before (tested through reader.js)
js/readpanels.js  the reader's sheets **type** and **contents**: drawing only (tested through reader.js)
js/readset.js   the reader's choices, pure: the type setting, papers, foot line and time left, contents rows, the way back, the awake screen (tested)
js/bookstart.js the little of ebooks that loads with the page: formats, the row's line, the sign of a book that broke the page (tested)
js/texts.js     ebooks in the library: which files are books to read, whose, and which recording is the same book (tested)
js/booklines.js every word and number a book's page, tiles and "continue" say about reading and listening (tested)
js/peekbook.js  what an EPUB or a metadata.opf says of itself and its cover, read by ranges; loaded when first needed (tested)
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
js/rank.js      how well a name fits what was typed, and how well a copy will play here; the order of the search (tested)
js/works.js     what a search found as works, each once with its copies: library items, linked ones, plugins' rows (tested)
js/filters.js   the search's filters: which there are, which typed words mean one, which are worth showing (tested)
js/searchlayer.js  the search over the page: its moments and words (createFind, pure) and how they are drawn (findView) (tested)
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
js/pad-wire.js  remotes: every message checked, the handshake MACs over both DTLS fingerprints, rate buckets; an open book is told as title, chapter, percent and nothing else (tested)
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
test/           vitest unit tests, one file per module; test/docs-content.test.js keeps docs/ current (rule 11)
scripts/build.mjs   copies the site into dist/ (never plugins/ or test/)
scripts/plugin.mjs  validate / pack / dry-run / live: plugins with the page's own checks and every source
                    fixture (npm run plugins, part of check)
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
scripts/book-check.mjs  the hostile-book check of the reader's frame in headless Chrome or Edge (by hand, see `page.md`)
scripts/plugin-check.mjs  the hostile-plugin check of the sandbox in headless Chrome or Edge (by hand, see Testing)
scripts/icons.mjs   renders icons/*.png from the SVGs with headless Chrome (by hand; PNGs are committed)
.github/workflows/ci.yml   lint, test, coverage, build; deploys to GitHub Pages from main
```
