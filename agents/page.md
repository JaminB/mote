# The page: what it stores, and how to test it

Read this before you change what the page keeps (localStorage, sessionStorage, IndexedDB, Cache Storage), the
service worker, `remote/` or `docs/site.js`. The root `AGENTS.md` has the rules that hold everywhere. Rule 5
stands here word for word: the root file gives it in short form only, and this is the one that binds.

* `layout.md` says what each file is for. Read the part you need.
* `gaps-page.md` and `gaps-motes.md` list what was never run and what is not supported. Each starts with a
  list of its topics: look there before you say that something works.
* Plugins: `plugins.md`.

## Rule 5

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
   one tab: `mote:link`, a bridge's link that waits (`linkKeeper`), until it is taken, refused, replaced, or only the old bridge answers.
   In the same database, the store `marks` holds one document for each ebook and browser (`bookmarks.js`: place, finished, bookmarks and highlights with the words they stand on; synced like the library; the place and **finished** are in a library file with the progress, the bookmarks, highlights and notes in a part of their own, `marks`, which an import takes only when it is ticked and which never replaces or removes a mark). A document this page cannot read is never written over: its changes go into a new one. Whether a book and its recording go together is a row of `p` in the book's document (`pairkeep.js`: the recording's torrent and first file, the answer, its time, and at most 200 characters of chapters paired by hand, `bookpair.js`). The place read and the place heard are stored apart, and nothing may write one from the other: a switch only opens a page or starts the recording. A place the reader showed of a book and its recording (**this is the place**) is a row of `a` in the book's document (`pairkeep.js`: id, characters into the book, the file's index, seconds into it, when; under the recording's torrent and first file; at most 200 a recording and 16 recordings, `bookmarks.js` `putShown`). It is checked when read, synced with the document, and taken away by its id in `g`, so an older copy does not bring it back. One that does not fit stays stored and is left out of the reckoning. It never moves the place read or the place heard. Pages that turn along with the recording (`readalong.js`) write nothing: the place read changes only by a turn or jump of the reader's own, and the place the pages left becomes a way back then. The store also holds `_mine`, which of them are this browser's own, now and before (never synced; an own document is sent to the bridge only once it is named there); the store `texts` holds what was worked out about at most 300 ebooks (`bookplace.js`: the lengths and names of chapters and the fingerprint, never a book's text; never synced; `offered` in it is the time of the newest place of another device that the reader was offered); the same store holds, counted apart, what at most 1000 ebook files say of themselves (`peekbook.js`, keys `d:<hash>:<index>`: description, publisher, ISBN; checked again when read, never synced or exported, and the ISBN is sent nowhere) and one record `looked` with the torrents that were looked through and hold no book. Under `s:<hash>:<file>` it also holds what a book says of its own timing (`timingfit.js`), for the last 20 such books, in this browser only. It is a stranger's data: it is checked each time it is read, and it counts for a recording only when every paired chapter agrees, four at least, or when places the reader showed bear it out. Its files are measured and their marks counted before they are parsed. The sound it names is never opened or fetched. A torrent's document lists its ebooks in `tf` (`[index, path, bytes, learned?]`), never in `mf`: a page from before 0.12.0 keeps the key without knowing it. An ebook may also be a `.txt` or `.html` file, only when the reader filed it as one (`booktext.js`); how places are counted in it is stated there and is frozen like `bookplace.js`'s. It takes what the rest of the document leaves of 216 KB, at most 112 KB, is there only while 1.3 million characters of localStorage stay free and taken off when 1 million are, and never stamps a document as changed now; what is not listed is read from the file list in IndexedDB. An ebook's edit has the type `ebook`, `apart: 1` keeps it from its recording, and `was` holds the title and author it had before it was joined by hand. The setting `full` (never synced) holds how much a browser took that was full with less than 5 million.
   In localStorage, `mote:marks-late:<random>` holds the changes to those documents that a closing page could not write any more; the next start takes them over and deletes it. `mote:note-waits:<hash>:<index>:<mark>` (localStorage, or sessionStorage where that is full) holds one note that could not be stored yet: its text, the note it was written over, the highlight, the time, and whether it is known not to be stored. It goes once the text is stored (looked at again at each start, before the sync), the highlight is removed or the book's marks are cleared; never synced or exported in a library file. The library's preferences gained `readhint` and `readlines` (the two lines said once), and `read` (the reader's type, paper, foot line and habits, one short string of what differs from Mote's own, `readset.js`) and `readSpeed` (words a minute measured in this browser, one number, kept only after ten turns), and `readlay` (for which books the book's own layout is on: at most 200 characters, six hex digits of the torrent's id and the file's number each, newest first, `readset.js`); `read` may also say `letters=own`. All are checked when read, never synced, exported or sent. The library's preference `back` holds, for at most three recordings, where each was heard to before a switch from reading (`heardback.js`: `<torrent>:<first file>|<seconds, or f for finished>|<when this browser last wrote the place heard>|<seconds heard since>`, at most 200 characters): checked when read, out of date once the recording was heard elsewhere, gone after ten minutes of listening in all or with its torrent, never synced, exported or sent. After a switch the place heard is not written before the recording has played on.
   In sessionStorage, `mote:reading` names the ebook that is being opened (`<hash>:<index>`), deleted once it stands, when the reader is closed and when the page goes.
   Tabs tell each other of a changed document over the BroadcastChannel `mote:marks`: ids only.
   Changing the shape of the localStorage or
   IndexedDB data means a migration in `library.js` plus a test for it.

## How to test the page

* **Pure modules** (`codec`, `infer`, `books`, `listening`, `review`, `watching`, `bookinfo`, `mediainfo`, `infosource`, `matchpick`, `tags`, `mp4`, `mkv`, `asf`, `dockaudio`, `pcm`, `peek`, `bookzip`, `epub`, `bookclean`, `booktext`, `bookplace`, `bookmarks`, `reading`, `readset`, `bookstart`, `texts`, `booklines`, `peekbook`, `booklink`, `booknote`, `bookfind`, `bookcss`, `bookstill`, `otherplace`, `markwords`, `markfile`, `markdraft`, `marktext`, `markclear`, `bookpair`, `bookspan`, `pairwords`, `pairkeep`, `pairplaces`, `heardback`, `alongwords`, `booktiming`, `timingfit`, `library`, `playlists`, `playlist-store`, `late`, `listview`, `adding`, `libfile`, `libplan`, `db`, `detail`, `docs`, `query`, `search`, `sync`, `format`, `routes`, `nav`, `subtitles`, `keys`, `playorder`, `queue`, `rowmenu`, `comeback`, `docksong`, `layers`, `playing`, `fades`, `fader`, `decks`, `spectrum`, `palette`, `soundtap`, `visuals`, `imagesize`, `fullcover`, `platform`, `onboard`, `front`, `stages`, `swarm`, `netpicture`, `netpicture-view`, `netwait`, `peersicon`, `gate`, `protect`, `motemark`, `handles`, `cache`, `disk`, `health`, `remotes`, `sources`, `nearby`, `connect`, `qr`, `pad-pair`, `pad-wire`, `pad-signal`, `pad-link`, `pad-host`, `pad-client`, `pad-tv`, `pad-remote`, `spatial`, `pad-focus`, `viewing`, `downloads`, `bridgeinfo`, `pwa`, `swpolicy`, `markdown`, `docsite`): plain vitest. `swpolicy` is imported for its side effect (it publishes `globalThis.MoteSW`; it must stay free of `import`/`export` so `sw.js` can `importScripts` it, and a test checks that). `library` and `db` run against
  the in-memory `localStorage` in `test/storage.js` (it can fail a write mid-commit) and an in-memory
  detail backend; `idb` against a fake IndexedDB; `sync` against a fake bridge that merges like the real one; `tags` runs against a fake file with a `stream({start,end})`, `mp4`/`mkv`/`asf` against a `read(start, length)` over bytes built in the test. Every cap in `LIMITS` (peek.js), `TAG_LIMITS`, `MP4_LIMITS`, `PEEK_LIMITS` (mkv.js), `ASF_LIMITS` and `STAND_IN.maxSeconds` (dockaudio.js) has a test for the refusing case.
  Build binary fixtures in the test (see `test/tags.test.js`), do not commit sample media.
* **The service worker and the installed app** are browser-bound: drive headless Chrome over the DevTools
  protocol on a port of your own (127.0.0.1 is a secure context), with a fresh profile. `Page.getAppManifest`
  lists manifest errors, `Page.getInstallabilityErrors` must be empty; reload with the server stopped to prove
  the shell comes from Cache Storage; serve `dist/` under a `/mote/` prefix as well, since base-path mistakes
  only show there. Never register or unregister a worker, or clear storage, on someone's real profile.
* **Books**: `node scripts/book-check.mjs [chrome|edge|<path>]` shows a hostile book in the real frame, presses everything in it
  and opens each of its pictures in a tab of its own; any request, connection or program that ran fails it. By hand, never in CI;
  run it for every change to `bookframe.js`, `bookclean.js`, `bookcss.js` or the policy, and say in the pull request with which browser.
* **The docs** (`docs/`): `markdown` and `docsite` are plain vitest (hostile input, every cap's refusing case, the
  elements built against `test/fakedom.js`); `test/docs-content.test.js` reads the real documents and sources. The
  page itself (`docs/site.js`) is run in headless Chrome: every page, nav, outline, previous/next, search, a deep
  link, 390 and 1280 px, and under a `/mote/` prefix.

Browser-bound code is verified by running it (root `AGENTS.md`, "How to test things").
