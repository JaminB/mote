# Internet Archive

Search the Internet Archive's films, audio and LibriVox audiobooks from Mote's search, and browse its
popular feature films and new LibriVox recordings in a tab of shelves. The plugin has **no code**: it is
one source definition, `sources/archive.json`, that Mote reads itself (see SOURCES.md in Mote's
repository).

* Search uses the Archive's `advancedsearch.php` JSON API, only items with a torrent (`btih:*`), most
  downloaded first (the Archive's default relevance put podcasts that mention a film before the film).
  A search that names a kind (`kind:movie`, `kind:music`) searches only that kind. Each result carries
  the Archive's own info-hash, title, year, description, creator (as studio for films: usually the
  uploader or publisher, not a director; artist for audio, author for audiobooks), subjects,
  collections, runtime, language, license, size and a picture.
* Opening a result reads `/metadata/<id>` for the full description, its file list, a film's director
  (when the Archive names one), the reader of a LibriVox recording, and the torrent's hash when the
  search had none.
* A result opens, or is added to the library, as its info-hash, its title and the Archive's two
  trackers (`http://bt1.archive.org:6969/announce` and `bt2`, what the items' `.torrent` files announce
  to; the metadata API does not list them, so the definition names them in its `trackers` field).
  Without them the Archive's torrents find no peers. Mote keeps them only because the plugin asks for
  `trackers` and declares `*.archive.org`. Web seeds are not sent. The Archive seeds over BitTorrent,
  not WebRTC, so in practice these play through the bridge.

Asks for: `net` and `trackers` (`archive.org` and every site under it), `search` and `ui` (its tab).

Without the bridge, pictures do not show: `archive.org/services/img` sends no CORS header. With the
bridge they are fetched through it.

`fixtures/` holds answers saved from the Archive and what must come out of them. `npm run check` runs
them. `node scripts/plugin.mjs live plugins/archive-search archive search <words>` asks the real site.
