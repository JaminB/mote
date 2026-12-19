# Audiobooks

A media type and a tab. Library items that look like audiobooks (an `.m4b` file; a name or album
saying audiobook, LibriVox, unabridged or "read by"; LibriVox's own `_64kb.mp3` file names; a folder
of three or more numbered chapters; or tracks averaging 20 minutes or more) move out of **music** into
the **audiobooks** tab while the plugin is on, and back when it is turned off or removed.

The tab shows a shelf by author or series (a setting), books in progress first, and a page per book
with its chapters, a resume button and the playback speed. *find on librivox* searches LibriVox's
public-domain recordings on the Internet Archive and adds them to the library.

Asks for: `library.read`, `library.write` (adding LibriVox results), `media`, `ui`, `player.read`,
`player.control`, `net` and `trackers` (`archive.org` and every site under it: LibriVox torrents
need the Archive's own trackers, `bt1`/`bt2.archive.org`, to find peers).
