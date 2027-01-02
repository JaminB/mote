# The library

Everything you open is added to your library. Mote files each file as a film, an episode, a song, an audiobook, a book to read or something else, from its name, its folder, its size and its tags, and groups them into the sections.

## How files are filed

Nothing is looked up to decide what a file is: names and tags decide. `Sintel (2010)/Sintel.mkv` is a film, `Season 1/Show Name S01E02.mkv` an episode, a folder of tagged `.mp3` files an album, an `.m4b` or a folder of long numbered parts an audiobook, an `.epub` or a Kindle file (`.mobi`, `.azw`, `.azw3`) a book to read. A PDF is a book when nothing in its torrent is to be watched or heard, or when it has the name of a book beside it; booklets, manuals and the like are not. Plain text and HTML are never taken for a book by themselves; [you can add such a file to books](books.md#text-and-html-files). Names follow the conventions media servers use, so a well-named torrent lands where you expect.

Tags and covers are read from inside the files when a torrent arrives: small reads, capped per torrent (in the browser at most 24 MB, since a read takes whole pieces). Until a file has been read, its name alone decides. Of an EPUB only its description and its cover are read, never its chapters; a `metadata.opf` and a `cover.jpg` beside a book are read too, as Calibre leaves them.

When Mote is unsure, the item goes to **needs a look** (below). When it is wrong, use **edit**.

## The views

- **home**: continue (what you are part way through, and the next episode), recently added and recently played.
- **movies**: all, unwatched, collections (a torrent of several films), other videos, and the **needs a look** and **no details** tabs when they have something.
- **shows**: all, unwatched, then each show by season and episode.
- **music**: artists, albums and your playlists (below). **shuffle all** plays all of it in a random order (see [Playing](playing.md#music)).
- **books**: all, **to read**, **to listen**, authors, series and unfinished. A book in many files plays as one, and a book you have as an ebook and as a recording is one book with both (see [Books](books.md#a-book-in-your-library)). Small marks on a tile say which it is. This section was called audiobooks; old links to it still work.
- **files**: every torrent (torrents), what the bridge holds (on disk, with the bridge only) and a link to the library's backup.

When you remove a torrent, your [marks in its books](books.md#bookmarks-highlights-and-notes) stay, unless you tick **remove them too**. A [book kept in this browser](books.md#books-kept-in-this-browser) is removed with its torrent.

Each view has a sort beside its tabs (title, year, date added, last played, where they apply). A file counts as watched at 90 %.

A film that comes in several formats side by side (`film.mpeg`, `film.mp4`) is one film: **play** opens one your browser can play, and the others are under **versions**. If you stopped one halfway, **play** goes on with that one, and a film you keep in one format counts as kept. A film in parts always plays all its parts: one that is missing in a format comes from another.

An item's page shows its versions, files, details and actions: play or resume, mark watched, share, download, and edit. With the bridge, tiles and the item's page also show [stream health](playing.md#stream-health): how well each torrent would stream.

## Search

Type in the search box in the header of any page (or press `/`). The results open over the page you are on. `Esc`, **esc** in the box or a press beside them closes the search, and the page is as you left it. A book or a film you open from the search leads back to it when you close it: the same words, filters and card.

It looks through your library and the libraries of linked Motes with every letter. Your search plugins are asked when you stop typing for a moment, with three letters or more, or when you press Enter (see [Plugins and sources](plugins.md#searching-with-plugins)).

- **One card for each film, show, album or book**, with every copy of it inside. The best match is first: how close the name is, then how well it would play here. A small mistake in a word is fine.
- **Two words under each card** say how it plays: **plays at once** is on this computer's disk, **on** and a name is on a linked Mote. **streams well** to **no sources** is the score of its [stream health](playing.md#stream-health) (**opens quickly** for a book to read). **many sources** and **few sources** are only what the plugin's site says.
- **Choose a card** to see its copies, each with its size, where it comes from and how many share it, and with **details** and **add**. **play** takes the best one; a book to read has **read**. On a phone, a tap on a card opens this. A middle click, or a click with `Ctrl`, opens a library card's page in a new tab.
- **Filters** stand above the cards, each with what it would leave. You can type some of them too: `4k`, `1080p`, `flac`, `films`, `on` and the name of a linked Mote. Such a word does not hide a card that has it in its title. Opened from movies, shows, music or books, the search begins with that kind; **everywhere** takes the filter away.
- **3 more results**: a card you see does not move. What is found later waits behind this button.
- **check the sources** asks trackers how many share the copies shown, for this search only.
- **where it searches** lists the linked Motes and plugins; turn one off for this search.

Searches are kept only while the page is open, as **searched today**. At most 8 cards without a picture, and one you choose, are [looked up online](#details-looked-up-online) for the search.

More exact words work too. Every word must match the start of a word somewhere: a title, a name, a file name.

| Write | To find |
| --- | --- |
| `harbor night` | items with both words |
| `"night harbor"` | the words together, in this order |
| `-sample` | without that word |
| `kind:` | `kind:movie`, `kind:show`, `kind:music`, `kind:book`, `kind:other` (also `film`, `tv`, `album`, `file`); `kind:ebook` and `kind:audiobook` for one kind of book |
| `has:` | `has:read`, `has:listen`: books you can read, books you can hear; `has:read has:listen` finds those with both |
| `year:` | `year:2010`, `year:2000..2009`, `year:>=2015` |
| `res:` | `res:1080p`, `res:2160p` (also `res:4k`) |
| `source:` | `source:bluray`, `source:webdl` (as release names write it) |
| `codec:` | `codec:x265` (`h265` and `hevc` mean the same), `codec:x264` (`h264` and `avc` mean the same) |
| `is:` | `is:watched`, `is:unwatched`, `is:progress` (a book counts as it is read and as it is heard) |
| `disk:` | `disk:cached`, `disk:kept` (with the bridge) |
| `added:` | `added:<30d` (in the last 30 days), `added:2026-05` |
| `played:` | `played:<1w`, `played:2026` |
| `size:` | `size:>2gb`, `size:<700mb` (a bare number is GB) |
| `health:` | `health:>70` (a stream-health score, 0 to 100, with the bridge; an item with no score yet never matches) |
| `title:`, `show:`, `artist:`, `album:` | the words in that field only |
| `author:`, `book:`, `series:` | the same, for books |
| `file:`, `name:` | a file's path, a torrent's name |
| `sort:` | `sort:year`, `sort:added:desc`, `sort:title`, `sort:played`, `sort:health`, `sort:relevance` |

`health:` and `sort:health` use the stream-health scores the page has already asked the bridge for (the tiles you have seen in the last few hours): `health:>70` finds nothing among items you have not scrolled past, and its results can grow as more tiles are scored; `sort:health` puts the best first and items with no score last.

Values can be listed with commas (`kind:movie,show`) and any filter can be negated (`-is:watched`). Ages use `h`, `d`, `w`, `m` and `y`. Anything Mote cannot read as a filter is searched as plain words, so the box never refuses what you type.

## Needs a look

**needs a look** (a tab in movies, shows, music and books) lists items Mote filed on thin evidence: a film known only by its size, a title that still holds release words, a show named after its torrent, an album without an artist, loose tracks, very long files that may be a book, a book whose author came from a folder's name or is not known, a recording and a book to read that may be the same book, and the like. Each row says why.

- **fine as is** takes it off the list and changes nothing else.
- **edit** corrects it.
- **they are one book** joins a recording and a book to read; **keep them apart** leaves them two, and Mote does not ask again.

## Edit

**edit** on an item (or on a file in a torrent's list) sets what Mote got wrong: the kind, the title, the year, a show's name, season and episode, an album's artist and name, a book's author. Your edit is kept in the library and wins over what names and tags say. For a book, it offers to give the same author to the torrent's other books that had the old one. A book that is read and heard takes the edit for both, and **keep them apart** there makes them two again.

## Details looked up online

Films, shows, albums and books get a picture, a year, a genre and a summary from sites that publish them. This is on by default. The footer of the movies, shows and music views, and of the books view, says what is asked and has **turn off**. Turned off, nothing is asked and nothing looked up is shown.

| For | Asked | Sent |
| --- | --- | --- |
| Films | Cinemeta (`v3-cinemeta.strem.io`); posters load from `images.metahub.space` each time they are shown | the title |
| Shows | TVmaze (`api.tvmaze.com`, pictures from `static.tvmaze.com`), then Cinemeta | the title |
| Albums | Apple (`itunes.apple.com`, pictures from `mzstatic.com`) | the title and the artist |
| Books | Open Library (`openlibrary.org`, covers from `covers.openlibrary.org`), then Apple Books (among its ebooks for a book you only read, else among its audiobooks) | the title and the author |

Never a year, a file name, a book's ISBN or anything else. Only items with a file in this library are asked about, at most 200 a visit, each site at its own pace. A match needs the whole title (and the year when there is one). When a site's answer holds two works of the same name and year, nothing matches. Details are kept in this browser only, never synced or exported.

On an item's page:

- **no details** (a tab, and a line on the item): items nothing was found for yet. **look up again** asks again at once; **look up all** asks for up to 200 at a press.
- **use looked up** or **use its own**: when the item brings its own picture, year, genre or summary (a cover in the file, tags) and the site says otherwise, choose which side is shown. Your choice is kept. A title you see is never replaced.
- **pick a match**: search the site by a name you type and pick the right work. From then on that work is asked for by the site's own id. **back to automatic** undoes it.

A wrong match is still possible when the site's answer holds only an unrelated work of the same name and year (the one you have is not in it): **edit** the title, or **pick a match**.

## Playlists

**playlists**, in music, holds the lists you make. **new playlist** asks for a name and opens the list. To fill it, use **add to playlist…**: in the menu at the end of a song's row (the three dots), on an album's or an artist's page for all its songs, and in the menu of the full-screen player (the three dots) for the song that plays. It lists your playlists, the one changed last first, after **new playlist…**. If a song is already in the list, Mote asks once whether to add it again. **undo** takes back what you just added. Audiobooks cannot go into a playlist. Its picture is made of the first four different album covers in it, or of one cover while there are fewer.

- **play** starts at the first song, **shuffle** plays the list in a random order, and a song you press goes on with the songs after it. Songs that cannot be played now are passed over. See [Playing](playing.md#music).
- The button with the three dots at the end of a row has **play next**, **add to queue**, **add to playlist…**, **go to album**, **go to artist**, **move up**, **move down** and **remove from** the list (with **undo**). A song you take out while it plays is played to its end, and the next one follows.
- **Move a song** by the grip at the start of its row. With the keyboard: `Space` on the grip picks the row up, the arrow keys move it, `Space` drops it, `Escape` puts it back. On a narrow window there are no grips: use **move up** and **move down**.
- **rename** and **delete** are on the list's page. Deleting asks first, and removes the list from every browser that shares this library. The songs stay in the library.
- A song whose torrent you removed keeps its row and says **not in this library**. **add it back** adds the torrent again and opens its page. The song can play once its list of files has arrived, so somebody has to share the torrent.
- A song that only a linked library has says which one. Playing it adds its torrent to yours.

Your lists are part of the library: with the bridge every paired browser has them, and a library file saves them under **edits**. If two browsers change the same list at the same moment, one of the two changes is lost. There can be 200 lists of 1,000 songs each, as far as the browser's storage has room. When it has none, the page says so: such a list is gone when you close the page, unless you use the bridge. The torrents go first: when your library grows and takes the room of a list that was stored, Mote tells you once, wherever you are, and offers the **backup** page. A library file keeps the list; removing torrents or songs makes room.

## The same library on another computer

Two computers that run the bridge can keep one library: see [Keep in step](motes.md#keep-in-step).

## What it does not do

- It does not scan folders on your disk: only torrents you open.
- There are no collections you make yourself; they come from torrents.
- Lookups are not offered for collections or artists, Apple Books is not offered in **pick a match**, and you cannot type a site's id.
- Chapter marks are read only from `.m4b`/`.mp4` files' Nero-style chapter list, not from an MP3's `CHAP` frames.
