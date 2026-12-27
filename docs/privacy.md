# Privacy

Mote has no server and no account. This page lists what is kept on your devices, and the hosts Mote talks to, when and with what. Plugins you install reach the sites they declared; see [Plugins](#plugins).

## What is kept, and where

**In the browser** (this browser profile only; clearing the site's data removes it):

- the library: torrents' magnet links, names, file lists, what each file is, your edits, what you watched and where you stopped, small thumbnails;
- the bridge pairing (its port and token), and remotes' pairings;
- installed plugins, their settings and their own data (at most 5 MiB each, deleted with the plugin);
- details looked up for films, shows, albums and books (pictures, years, summaries);
- the page's own files, for offline use (written only by its service worker). Never torrent data.
- While a file plays in the browser alone, its pieces are held in temporary browser storage and deleted when the torrent closes. Audio being converted is copied there too, and deleted when the player moves on.

**With the bridge**, in its folders (see [The bridge](bridge.md#where-its-files-are)): cached torrent data, kept files, its index of torrents (with the speeds it measured for stream health), a copy of your library (so each paired browser shows the same library), its settings, the pairing, sharing and other bridges' addresses, the public tracker list, and its log. On macOS, Linux and Android only your user can read the pairing, the nearby bridges' secrets and the log (mode 0600); on Windows they are as private as your user folder.

Neither the page nor the bridge has analytics or telemetry.

## What is sent, to whom

### The page itself

The page and these documents load from GitHub Pages (`jaminb.github.io`), which sees your address and which files are fetched, as any web host does. Share links keep the torrent in the part of the address after `#`, which browsers never send to a server.

One exception: when you share a link into the installed app from another app, the platform puts it in the address's query. The app moves it out at once and its service worker keeps it from reaching the server, but if the service worker is not in place that one request carries it to GitHub Pages.

### Torrents in the browser

Without the bridge, the page announces each torrent you open to four WebSocket trackers (`tracker.webtorrent.dev`, `tracker.openwebtorrent.com`, `tracker.btorrent.xyz`, `tracker.files.fm`) and connects to WebRTC peers, using two STUN servers (`stun.l.google.com`, `global.stun.twilio.com`) to find a way through your router. Trackers and peers see your address and which torrent it is; peers see what you fetch. While the page is open it also sends what it has to other peers.

The page also announces to the torrent's own trackers (the ones in its magnet link or `.torrent` file) that browsers can reach, and fetches from its web seeds: web servers named in the magnet (`ws=`, `as=`) or the `.torrent` (`url-list`). The Sintel sample's web seed is `webtorrent.io`. Those servers see your address and which file you fetch.

### The bridge

- **Torrents**: the bridge announces a torrent to the trackers in its magnet or `.torrent` and to the DHT, and connects to peers, while the torrent runs. It does not use web seeds. Trackers, DHT nodes and peers see your address and which torrent it is. A torrent runs only while something needs it, and is paused otherwise, so the bridge does not go on seeding finished files.
- **Hot start**: opening a film's or a show's page may start that title's torrent at once (see [The bridge](bridge.md#hot-start)), so it is announced when you look at the page, not first when you press play.
- **Public trackers**: torrents that are not private are also announced to up to 12 public trackers, built in or from the public tracker list, beside their own. Private torrents never are.
- **The public tracker list**: once a day the bridge fetches one fixed file from `raw.githubusercontent.com`, which sees your address and the time (run on Windows in a development build on 2026-12-24). The trackers on that list, chosen by its maintainers, then learn your address and which torrents you fetch (never private ones). Turn off **public tracker list** on the bridge's page to stop both.
- **Stream health** (on by default): for the torrents in your library that the page shows, the bridge asks up to 7 public trackers from its own list, and up to 2 of a torrent's own, how many share it (a "scrape"). They see your address and which torrents were asked about, also ones you never played. A scrape is not an announce: you are not added to the swarm's list of peers, and nobody is sent your address as someone to connect to. How often: a library tile on screen that a tracker answered is asked about at most once every 10 minutes; while no tracker answers it, it is asked again once after 2 seconds and then once a minute while it stays on screen. A torrent's own tracker learns that someone at your address still looks at it. Items that only a linked bridge holds are never asked about, and a plugin's search results only as [Plugins](#plugins) says. Never for a private torrent the bridge holds; a torrent it does not hold cannot be known to be private, so it is asked about at public trackers. **check again** on an item's page also looks the torrent up on the DHT for 2 seconds: the DHT nodes asked see your address and which torrent it is (nothing is announced). The answers are kept in the bridge's memory only, for a day at most. What the bridge measured while it fetched (its speed and peer counts, numbers only) is kept in its index. Turn off **stream health** on the bridge's page to stop it.
- **The picture of the peers** (bridge 0.9.1): while a video or the audio player is open, from the start of loading until you close it, the bridge tells the page how many peers there are and how much each one sent. The page draws the picture from it while a video loads. Each peer is only a number that changes when the bridge restarts: the page never gets a peer's address or the name of its program. Nothing about it is sent anywhere else, stored or written to the log.
- **Incoming connections** (off by default): anyone who connects to your port and names a torrent that is running learns that your computer has it, and the DHT and local discovery announce your running torrents. See [The bridge](bridge.md#network).
- **Bridges nearby that may play from here** (off for each bridge until you tick **can play from here** beside it, or **also let … play what this computer has downloaded** when you allow it): while sharing is on, that bridge can ask which parts of a torrent this computer holds, and fetch those parts, whole and checked against the torrent. It so learns which torrents in your list you have downloaded, and how much of each. This goes over plain HTTP on your network with the contents sealed: someone who sees that traffic sees that two computers exchange parts, their numbers and sizes, not which torrent. It gets nothing of a private torrent, nothing a link's guest could ask for, and never makes this bridge fetch, start or announce anything. Untick the box to stop it at its next request.
- **A code that lets a device play from here** (bridge 0.10): the first device that opens it within 10 minutes can read this bridge's list and fetch what this computer has downloaded, with nobody asked again. A device that plays from here can see which parts of which films this computer has. The code works once. Its key is never sent over the network, and a request that names it in the clear ends it. The device that used it is shown as new until you say you saw it, with **remove** beside it: look there after you show such a code, since anyone who photographs it could be first. Removing the device, or revoking the code, stops it at once. The two bridges find each other's names, install ids and public keys over plain HTTP on your home network, or inside Tailscale.
- **Playing from your other Motes** (0.9, the setting `fromMotes`, off by default; Windows and Linux only): when you play, change or resume a torrent, the bridge asks the bridges that let it play from there, and whose list names that torrent, which parts they hold, and fetches those parts from them over the same sealed plain HTTP, only at the address you paired with. That bridge so learns which of its torrents you play, change or resume, when, and which parts you fetch. Never for a private torrent. While a torrent gets parts this way, the swarm of that torrent may learn `127.0.0.1` and a port number that stays the same for the bridge's run (BitTorrent's peer exchange passes it on, and it cannot be turned off): not your address, but a sign that a Mote is there. See [Streaming between your Motes](motes.md).
- **The meeting point** (bridge 0.10, the setting `meet`, off by default): while it is on, the bridge tells a device that asks which address and port the question came from, so that a phone and this computer can find each other. It answers only this computer, devices on a private network this computer is connected to, and, while this computer has a Tailscale address, addresses in the block Tailscale uses (`100.64.0.0/10`). A private network is your home network, but also a VPN that gives this computer an address on a shared private subnet (such as `10.8.0.2` in `10.8.0.0/24`): the bridge cannot reliably tell the two apart, so others on that VPN are answered too, each with only their own address and port. The answer holds nothing of yours: no name, no key, nothing of your library. It does show that something here answers on UDP port 6683. No key protects it, because a browser cannot send one. Some mobile and home internet providers use the same block as Tailscale for their customers: if this computer is on such a network and also runs Tailscale, another customer whose question gets through the provider and your firewall would be answered too, and would learn only their own address. The bridge keeps when it last answered another device until it stops, not which one, and writes nothing about it to disk or the log.
- **Finding a bridge that moved** (bridge 0.10): when a bridge nearby that allowed this one stops answering, your bridge asks "is a Mote here?" on your home network, at most once in 5 minutes while **find devices** is on. And when a bridge you linked says over Tailscale that its home address is another one than stored, your bridge asks for its list there, with the link's key, over plain HTTP. An address that does not answer as that bridge is not asked again until your bridge restarts, and a link without a stored home address is never followed this way. Still, on somebody else's network that uses the same numbers as yours, a stranger's device at that address would receive the key. It opens only that bridge's list, and only from its own network or tailnet; revoke the link if that worries you. A bridge's list now also holds its install id, a random number.
- **Updates**: the bridge and the page ask GitHub for a newer bridge only when you press the button.
- **Plugins**: with **plugin requests** on, a plugin's requests to the sites it declared go out from the bridge, so those sites see your address.

The bridge answers only on `127.0.0.1`, and only to a page that holds its token, unless you turn on **lan mode**, sharing or the meeting point.

### Details looked up online

Films, shows, albums and books are looked up at Cinemeta, TVmaze, Apple and Open Library, sent the title (and an album's artist or a book's author). Pictures come from `images.metahub.space` (Cinemeta's posters, loaded each time they are shown; that host sees your address, the site's address as the referrer, and which poster it is), `static.tvmaze.com`, `mzstatic.com`, and `covers.openlibrary.org`, which sends the browser on to `archive.org` for the file. [The library](library.md#details-looked-up-online) has the full list, and the switch that turns it off.

### Remotes

Pairing a phone as a remote uses the same WebSocket trackers only to introduce the two devices: they pass on one offer and one answer under a hash of the room, never the room, the pairing key or anything sent after. The two then talk directly over WebRTC, using the same STUN servers.

With [the meeting point](remotes.md#the-meeting-point) on, the phone and this page also ask your bridge for their address on your home network or Tailscale. What the bridge answered never goes to the trackers in the clear: each device seals it with the pairing key, and the trackers see that there is a sealed line, not what is in it. When the other device runs an older remote or page, it is left out. Three things to know:

- The pairing link and its code then hold this computer's home and Tailscale address. They work once, for 10 minutes, but the addresses stay readable in a picture of the code.
- The phone keeps those addresses with the pairing, in its browser. It asks there each time it connects, also when it is on another network: a device that has the same private address there would see the question, which names nobody.
- Most browsers hide a device's own address from pages and trackers. One that does not still tells it to the trackers when the other device may not read the seal, as before.

### Plugins

Plugins reach only the sites they declared when you installed them, and you agree to each permission. What they send depends on the plugin.

A plugin with the **health** permission ("Check how well torrents would stream…") can ask the bridge's **stream health** about torrents it listed itself, or about your library's items when it may also see your library: at most 50 at a time, 6 times a minute and 200 a day. The bridge then asks public trackers about them, as for the tiles you see (above), and the plugin gets the score and the counts, never your connection's speed or what the bridge measured itself: the score it gets is worked out for a typical connection, so it cannot tell whether you played a torrent. Never a torrent the plugin gave its own trackers (unless it is in your library). Without **library.read**, a torrent it listed that is in your library is answered as any other: a private one is never looked up: the page asks instead about a random made-up torrent hash, which nobody shares, and passes on that answer, so the plugin cannot tell it is there. One small hint remains: the counts for a library torrent may include its own trackers, so they can be a little higher than for someone without it. A plugin's search results get stream-health marks for the rows in your library; other rows are asked about only when the plugin holds **health**, or after you press **check health** on its results (for that search only), so a plugin cannot make this computer ask trackers about torrents of its choosing on its own. A row that keeps the plugin's own trackers is never asked about. The plugin is told nothing of the marks.

Installing or updating a plugin from a repository asks that repository's host: `raw.githubusercontent.com` and `api.github.com` (for the latest commit) for one on GitHub, `gitlab.com` for one on GitLab, or the address you gave. They see your address and which plugin you fetch.

## Share links

A share link holds the torrent's hash, and optionally which file to play and from when. The name is left out unless you tick **Include the name**. Trackers in a link are only shareable ones: none with a private address, a login, or a passkey in its path or query. A passkey hidden in the tracker's host name is caught by its shape only, so a short one can slip through: check a private tracker's link before you share it. Anyone with the link can open the torrent.

## The bridge's log

The log stays on your computer. It leaves out the pairing token and link, keys and tracker passkeys, and peers' addresses and paths in the BitTorrent library's lines, and names torrents by their hash, not their name. It cannot catch everything: read it before you send it to anyone. See [The bridge](bridge.md#the-log).
