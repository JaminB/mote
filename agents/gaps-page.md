# Known gaps of the page (do not paper over them)

What was never run, what is not supported, what cannot be closed, and why some things are as they are. Not
loaded by itself: find your topic in the list and read that entry before you change the area or say that
something works. Gaps of what goes between devices are in `gaps-motes.md`, the bridge's in
`../bridge/GAPS.md`, the Android app's in `../android/AGENTS.md`.

The entries were written when they all stood in one file with the rules: "above" and "below" in an entry
mean another entry, named by its title, which may now stand in another of these files; "rule N" is the
numbered rule of the root `AGENTS.md`.

Topics, in the order they stand below:

- The bridge's link in a paired browser
- Networks in the settings and what I share
- The page's part of the door was run in headless Chrome and Edge with a stand-in bridge and
- Film
- Audiobooks are told from music by names
- Films
- Reading inside files
- Library files
- Audiobook player and lookups
- Shuffle and repeat
- Pictures that follow the music
- The queue
- Long playback
- Audio the browser cannot decode
- A Matroska film's slices for the converter
- Whether a film's sound plays
- A film that plays with no buffered ranges
- No buffered range at the playhead
- Fix audio
- Keep and warm without playing
- The swarm in the loader
- The peers' icon
- The Mote mark in the player
- Viewing leases
- The player's torrent
- A plugin's shelves
- Source definitions
- Stream health for plugins
- Plugins
- Subtitles and the player panel
- Cast and facts
- Plugins and a slow database
- The header
- Navigation
- In-page WebTorrent needs a secure context; on plain http
- Installed app
- The documentation site
- Share target
- Updates
- Cache Storage

## Pairing, the door, networks in the page

* **The bridge's link in a paired browser** (`pairlink.js`): what it decides is tested; that `app.js` asks, saves and connects by it was looked at in
  headless Chrome and Edge with two stand-in bridges, by hand, never with two real ones.
* **Networks in the settings and what I share** (`netsettings.js`, `sharing.js`): decisions are tested; the rows, the sign-in, the account, the mark and the list were looked at in headless Chrome at 1280 and 390 px with a stand-in bridge (`test/network-bridge.js`) only,
  never with a real bridge or network. A bridge that keeps no settings (`--no-cache`) says that the gate is not to be changed there, which the page takes for another computer: no sign-in is offered beside it.
* **The page's part of the door** was run in headless Chrome and Edge with a stand-in bridge and door, the built files handed to the
  browser as mote.watch, and on 2026-12-28 by hand with a real bridge in Chrome 159 and Edge 159 on Windows (all seven steps passed). Both are run by hand; the wiring in `app.js` (what the notice asks, what a press leads to) is covered by nothing in CI. Never on Linux with a real bridge, in Firefox or Safari, or with two accounts on one computer. Whether asking three ports at once raises one question or three was not measured. A paired page
  that lost its bridge asks only on a press (issue 173 says what that loses). A tab whose pairing another tab undid or
  made anew says so (`strayTab`, `overPart`: **reload** once the other tab is connected, else that the pairing was ended; told over the BroadcastChannel `mote:over` by the token's sum, never by the storage event). It never
  reloads by itself; a link opened in another tab changes nothing for it.

## The library: lookups, naming, reading files, library files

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

## Playing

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
* Viewing leases: only through the bridge. In-page WebTorrent (no bridge) keeps seeding a finished file while
  the page is open; stopping it after the file is done was not verified between two browsers and is not done.
  `warm`/`keep` downloads upload while they download (librqbit switches uploading per session only).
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

## Plugins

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

## The header, navigation, the installed app, the docs site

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
* Cache Storage: the shell is about 0.6 MB; after the first Fix audio (or converted dock file) the converter adds about 32 MB
  (`ffmpeg-core.wasm`), kept until the browser evicts it or site data is cleared. A file a deploy removes is
  deleted from the cache at the next re-check (the server answers 404).
* The book's own layout has been run in headless Chrome and Edge only, with made-up books; never in Firefox or Safari or with real
  books.
