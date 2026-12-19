# Internet Archive

A search provider: typing in Mote's search also searches the Internet Archive's films and audio
(`mediatype:movies` or `audio`). Every archive.org item has a torrent; a result opens or is added to
the library as a magnet link of its info-hash and title. Mote drops the trackers and web seeds of
links a plugin hands it, so peers come from Mote's own trackers and, with the bridge, the DHT; the
Archive seeds over BitTorrent, not WebRTC, so in practice these play through the bridge.

Asks for: `net` (only `archive.org`) and `search`.
