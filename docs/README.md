# Mote documentation

Mote is a small media center for BitTorrent, made for watching, listening and reading. Paste a magnet link and it starts playing while it downloads. It sorts what you add into films, shows, music and books by itself, finds posters and details, remembers where you stopped and plays the next episode. These pages say how to use it, what it sends where, and what to do when something does not work.

Open Mote at [mote.watch](https://mote.watch/). Its front page is always at [`#/about`](https://mote.watch/#/about). Its first address, [jaminb.github.io/mote](https://jaminb.github.io/mote/), still works. These documents are also readable [on the site](https://mote.watch/docs/) and in the repository's `docs/` folder.

## How it fits together

Mote has two parts, and neither needs an account.

- **The app** is a set of static files that runs in your browser. There is no Mote server and no database: your library is kept on your own devices. Because it is only files, anyone can host a copy: on GitHub Pages as now, in a storage bucket, or on your own computer (see [Hosting it yourself](getting-started.md#hosting-it-yourself)).
- **The bridge** is a small program you run on your computer. It joins ordinary BitTorrent swarms for the app, keeps a cache on disk, and is what makes most torrents playable.

The app talks to the bridge on your computer, and your library and what you watch never go to a Mote server. Beyond that, it loads its own files from wherever it is hosted, looks up posters and details by title at a few public sites (you can turn this off), uses public WebSocket trackers when it plays without the bridge or pairs a phone remote, and lets plugins you install reach the sites they declared. [Privacy](privacy.md) lists every host.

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
- [Reading ebooks](books.md): open an EPUB, turn its pages, where your place is kept, what Mote leaves out.
- [Remotes](remotes.md): a phone as a remote for Mote, what it can and cannot do, and what to do when it does not connect.
- [Plugins and sources](plugins.md): installing plugins, what each permission means, searching with them, and the apps section.
- [Pictures for the music player](pictures.md): writing a picture that moves with the music, as a plugin without code.
- [Backups, keeping files and offline use](files.md): library files (`.mote`), keeping files on disk, the installed app and using Mote without a network.
- [The bridge](bridge.md): getting it, pairing, start at login, updating, uninstalling, every setting (under **settings**, then **bridge** or **network**) and start flag, where its files are.
- [Connect your devices](connect.md): what you can ask for, how to connect another Mote or a phone, and what Mote cannot do.
- [Other devices and sharing](devices.md): sharing a bridge's list, linking another Mote's library with a link or nearby, and what each side learns.
- [Streaming between your Motes](motes.md): playing a torrent from what another of your bridges already downloaded, and what each side learns.
- [VPNs and your home network](vpn.md): the setting that lets your devices reach each other while a VPN is on, app by app.
- [Privacy](privacy.md): what is stored where, and what is sent to which host and when.
- [Troubleshooting](troubleshooting.md): no peers, buffering, a bridge that is not found, firewall prompts, VPNs and Tailscale, going back a version, the log.
- [For developers](developer.md): how the code is laid out, running and testing it, and where the contracts are.

## About these pages

Every change to something you can see or set in Mote updates these pages in the same change; a test fails the build when a setting, a start flag, a shortcut or a section is not described here. If something here is wrong, use the "edit this page on GitHub" link at the bottom of each page, or open an issue.
