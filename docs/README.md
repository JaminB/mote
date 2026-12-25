# Mote documentation

Mote is a web page that plays films, shows, music and audiobooks from magnet links and `.torrent` files, and keeps a library of what you opened. These pages say how to use it, what it sends where, and what to do when something does not work.

Open Mote at [jaminb.github.io/mote](https://jaminb.github.io/mote/). These documents are also readable [on the site](https://jaminb.github.io/mote/docs/) and in the repository's `docs/` folder.

## Two ways to run it

**In the browser alone.** The page fetches torrents itself with WebTorrent. A browser can only reach peers that speak WebRTC, and most swarms have none, so many torrents find nobody this way. It needs a secure page (https, or `localhost`). Nothing to install.

**With the bridge.** The bridge is a small program you run on your computer. It makes the ordinary BitTorrent connections a browser cannot (TCP peers, UDP trackers, the DHT) and hands the data to the page. It also keeps what it fetched on disk, so playing something again needs no peers. Most torrents need it.

| | In the browser | With the bridge |
| --- | --- | --- |
| Peers reached | WebRTC peers only | TCP peers, trackers, the DHT |
| Install | nothing | one program, per user, no admin rights |
| Data kept | until the page closes | a cache on disk (20 GB by default), and files you keep |
| iPhone and iPad | yes | no: iOS cannot run it |
| Plain http (a phone on your network) | no | yes, in LAN mode |

## The pages

- [Getting started](getting-started.md): open the page, add a magnet link, play it, and find your way around.
- [The library](library.md): the views, searching, fixing what was filed wrongly, and the details looked up online.
- [Playing](playing.md): the player, what its loader says, subtitles, audio the browser cannot play, audiobooks and keyboard shortcuts.
- [The bridge](bridge.md): getting it, pairing, start at login, updating, uninstalling, every setting and start flag, where its files are.
- [Privacy](privacy.md): what is stored where, and what is sent to which host and when.
- [Troubleshooting](troubleshooting.md): no peers, buffering, a bridge that is not found, firewall prompts, going back a version, the log.

## Not written yet

These pages are planned and not written. Until they are, the app's own words and the repository's other files are the reference.

- Remotes: using a phone as a remote for Mote.
- Other devices and sharing: linking other bridges' libraries, bridges nearby, sharing your list.
- Plugins and sources for users: installing and using plugins (the format is in [PLUGINS.md](../PLUGINS.md) and [SOURCES.md](../SOURCES.md)).
- Backup and import: library files (`.mote`).
- The installed app and offline use.
- For developers: architecture, the bridge's HTTP API ([bridge/API.md](../bridge/API.md)) and contributing ([CLAUDE.md](../CLAUDE.md)).

## About these pages

Every change to something you can see or set in Mote updates these pages in the same change; a test fails the build when a setting, a start flag, a shortcut or a section is not described here. If something here is wrong, use the "edit this page on GitHub" link at the bottom of each page, or open an issue.
