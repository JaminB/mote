# Internet Archive

Search the Internet Archive's films, audio and LibriVox audiobooks from Mote's search, and browse its
popular feature films and new LibriVox recordings in a tab of shelves. The plugin has **no code**: it is
one source definition, `sources/archive.json`, that Mote reads itself (see SOURCES.md in Mote's
repository).

* Search uses the Archive's `advancedsearch.php` JSON API. A search that names a kind (`kind:movie`,
  `kind:music`) searches only that kind. Each result carries the Archive's own info-hash, title, year,
  description, creator (as studio for films, artist for audio, author for audiobooks), subjects, collections, runtime,
  language, license, size and a picture.
* Opening a result reads `/metadata/<id>` for the full description, its file list, a film's director
  (when the Archive names one), the reader of a LibriVox recording, and the torrent's hash when the
  search had none.
* Every Archive item has a torrent. A result opens, or is added to the library, as its info-hash and
  title. Mote drops the trackers and web seeds of links from plugins, so peers come from Mote's own
  trackers and, with the bridge, the DHT. The Archive seeds over BitTorrent, not WebRTC, so in practice
  these play through the bridge.

Asks for: `net` (only `archive.org`), `search` and `ui` (its tab).

Without the bridge, pictures do not show: `archive.org/services/img` sends no CORS header.

`fixtures/` holds answers saved from the Archive and what must come out of them. `npm run check` runs
them. `node scripts/plugin.mjs live plugins/archive-search archive search <words>` asks the real site.
