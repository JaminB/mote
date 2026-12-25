# Privacy

Mote has no server and no account. This page lists what is kept on your devices, and every host Mote talks to, when and with what.

## What is kept, and where

**In the browser** (this browser profile only; clearing the site's data removes it):

- the library: torrents' magnet links, names, file lists, what each file is, your edits, what you watched and where you stopped, small thumbnails;
- the bridge pairing (its port and token), and remotes' pairings;
- installed plugins, their settings and their own data (at most 5 MiB each, deleted with the plugin);
- details looked up for films, shows, albums and books (pictures, years, summaries);
- the page's own files, for offline use (written only by its service worker). Never torrent data.
- While a file plays in the browser alone, its pieces are held in temporary browser storage and deleted when the torrent closes. Audio being converted is copied there too, and deleted when the player moves on.

**With the bridge**, in its folders (see [The bridge](bridge.md#where-its-files-are)): cached torrent data, kept files, its index of torrents, a copy of your library (so each paired browser shows the same library), its settings, the pairing, sharing and other bridges' addresses, the public tracker list, and its log. Only your user can read the pairing, the nearby bridges' secrets and the log.

Neither the page nor the bridge has analytics or telemetry.

## What is sent, to whom

### The page itself

The page and these documents load from GitHub Pages (`jaminb.github.io`), which sees your address and which files are fetched, as any web host does. Share links keep the torrent in the part of the address after `#`, which browsers never send to a server.

One exception: when you share a link into the installed app from another app, the platform puts it in the address's query. The app moves it out at once and its service worker keeps it from reaching the server, but if the service worker is not in place that one request carries it to GitHub Pages.

### Torrents in the browser

Without the bridge, the page announces each torrent you open to four WebSocket trackers (`tracker.webtorrent.dev`, `tracker.openwebtorrent.com`, `tracker.btorrent.xyz`, `tracker.files.fm`) and connects to WebRTC peers, using two STUN servers (`stun.l.google.com`, `global.stun.twilio.com`) to find a way through your router. Trackers and peers see your address and the torrent's info-hash; peers see what you fetch. While the page is open it also sends what it has to other peers.

### The bridge

- **Torrents**: the bridge announces a torrent to its trackers and the DHT, and connects to peers, while the torrent runs. Trackers, DHT nodes and peers see your address and the info-hash. A torrent runs only while something needs it, and is paused otherwise, so the bridge does not go on seeding finished files.
- **Hot start**: opening a film's or a show's page may start that title's torrent at once (see [The bridge](bridge.md#hot-start)), so it is announced when you look at the page, not first when you press play.
- **Public trackers**: torrents that are not private are also announced to up to 12 public trackers, built in or from the public tracker list, beside their own. Private torrents never are.
- **The public tracker list**: once a day the bridge fetches one fixed file from `raw.githubusercontent.com`, which sees your address and the time. The trackers on that list, chosen by its maintainers, then learn your address and the info-hashes of your torrents that are not private. Turn off **public tracker list** on the bridge's page to stop both.
- **Incoming connections** (off by default): anyone who connects to your port and names a torrent that is running learns that your computer has it, and the DHT and local discovery announce your running torrents. See [The bridge](bridge.md#network).
- **Updates**: the bridge and the page ask GitHub for a newer bridge only when you press the button.
- **Plugins**: with **plugin requests** on, a plugin's requests to the sites it declared go out from the bridge, so those sites see your address.

The bridge answers only on `127.0.0.1`, and only to a page that holds its token, unless you turn on **lan mode**.

### Details looked up online

Films, shows, albums and books are looked up at Cinemeta, TVmaze, Apple and Open Library, sent the title (and an album's artist or a book's author). Cinemeta's posters are loaded from `images.metahub.space` each time they are shown, which then sees your address and which poster it is. [The library](library.md#details-looked-up-online) has the full list, and the switch that turns it off.

### Remotes

Pairing a phone as a remote uses the same WebSocket trackers only to introduce the two devices: they relay one offer and one answer under a hash of the room, never the room, the pairing key or anything sent after. The two then talk directly over WebRTC, using the same STUN servers.

### Plugins

Plugins reach only the sites they declared when you installed them, and you agree to each permission. What they send depends on the plugin.

## Share links

A share link holds the torrent's info-hash, and optionally which file to play and from when. The name is left out unless you tick **Include the name**. Trackers in a link are only shareable ones: never one with a passkey or a private address. Anyone with the link can open the torrent.

## The bridge's log

The log stays on your computer. It leaves out the pairing token and link, keys and tracker passkeys, and peers' addresses and paths in the BitTorrent library's lines, and names torrents by info-hash. It cannot catch everything: read it before you send it to anyone. See [The bridge](bridge.md#the-log).
