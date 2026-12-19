# Internet Archive

A search provider: typing in Mote's search also searches the Internet Archive's films and audio
(`mediatype:movies` or `audio`). Every archive.org item has a torrent; a result opens or is added to
the library as a magnet link with the Archive's two trackers (`bt1`/`bt2.archive.org`), which its
torrents need to find peers; Mote keeps them because the plugin asks for `trackers`. Results are items
with a torrent, most downloaded first.

Asks for: `net` and `trackers` (`archive.org` and every site under it) and `search`.
