# Getting started

Open Mote, add a torrent, and play it. This page also says what works without the bridge, where everything is, and how to host a copy of your own. Mote has been checked mostly in Chrome.

## Open Mote

Go to [mote.watch](https://mote.watch/) in a current browser. There is no account and nothing to sign in to. What you add is kept in this browser, and with the bridge also on your computer (see [Privacy](privacy.md)).

On a first visit, the home page says what Mote is and has a box for a link. Beside it and below:

- **the bridge**: the button downloads it (Windows) or opens the commands for your system, and the steps come with it. **other systems** lists the rest, **I’ve started it** looks for the bridge again (from bridge 0.10.2 on, **connect to the bridge on this computer** stands there on Windows and Linux), and **continue without it** folds this part away. See [The bridge](bridge.md).
- **plugins**: a tile for each plugin of Mote's own repository. A press adds that repository to your list and opens the usual question, which lists the plugin's access. Nothing is installed until you agree there. See [Plugins and sources](plugins.md).

You can get the bridge later from the `webrtc` dot in the header.

When a new bridge connects for the first time and nothing is set up yet, Mote asks **what is this mote for?** Leave ticked what you want and press **start**, or **not now** to leave everything off. Your list and files open to no other device until you connect it yourself. If you have used Mote before, one line on home leads to the same list instead, and nothing is changed for you. In the Android app it is always that line.

On a new installation of a bridge that asks it (none released yet), the same page also has **How torrents connect**: **set up a VPN**, **use a proxy** or **go on without**. Nothing is picked for you, and **start** sends what you picked with the rest; see [Before the first torrent](bridge.md#before-the-first-torrent).

Home shows your library as soon as you add something. Without the bridge, one line above it offers the bridge until you press **continue without the bridge**. To read the first page again, press **settings**, then **plugins**, then **about Mote**; in a browser, [`#/about`](https://mote.watch/#/about) opens it too.

On iPhone and iPad there is no bridge (iOS does not let a page reach a program on the device), so the page says so and works with WebRTC peers only.

## The Android app

Mote for Android is for phones with Android 8 or newer and a 64-bit ARM processor. [Obtainium](https://github.com/ImranR98/Obtainium) installs it from GitHub and tells you about new versions:

1. Install Obtainium on the phone.
2. Press **add app** in Obtainium and give it `https://github.com/JaminB/mote`, or open [this link](https://apps.obtainium.imranr.dev/redirect?r=obtainium://add/https://github.com/JaminB/mote) on the phone. Leave the settings as they are.
3. Press **install**. The first time, Android asks you to allow installs from Obtainium.

To check what you installed, compare the SHA-256 of the certificate it is signed with (Obtainium and apps such as AppVerifier can show it):

```
87:64:5C:4C:91:48:8E:DD:C0:9E:7D:34:D1:F3:68:89:E7:0C:A2:F2:D6:80:AF:32:30:EC:BC:A5:3E:19:A1:3D
```

The app also looks for new versions itself; both give you the same file signed with the same key, so either may do it.

## Add a torrent

Any of these opens a torrent and adds it to your library:

- Paste a magnet link or a torrent's hash (the 40-character code that names it) into the box on the home page and press **open**.
- Press **open** in the header and paste the link there, or choose a `.torrent` file.
- Drop a `.torrent` file anywhere on the page.
- Paste a magnet link anywhere on the page (not into a field).
- Open a Mote share link someone sent you.

To try it with something openly licensed, press **play the sample** on the empty home page. Sintel is a short film by the Blender Foundation (CC BY).

Adding a torrent fetches its file list and small parts of some files, to read their tags and covers. Whole files are fetched when you play them, or when you tell the bridge to warm or keep them.

## Play a file

The torrent's page lists its files. Press a video's or a song's play button. A loader shows each step (finding peers, getting file details, buffering) and the player starts once enough is there. [Playing](playing.md) explains each step and what to do when one stalls.

Films, shows, albums and books also appear in their own sections, named and grouped from their file names and tags. If something lands in the wrong place, [The library](library.md) says how to fix it.

## What works without the bridge

| | Without the bridge | With the bridge |
| --- | --- | --- |
| Library, search, lookups, edits | yes | yes |
| Torrents whose swarm has WebRTC peers | yes | yes |
| Torrents with only ordinary BitTorrent peers (most of them) | no | yes |
| Playing again without peers | no: data is kept only while the page is open | yes, from the bridge's cache |
| Keeping a file on disk under its own name | no | yes (**keep**) |
| A phone on your home network over plain http | no | yes, in LAN mode |
| Linking other bridges' libraries, sharing your list | no | yes |
| Plugins that search sites without CORS | no | yes (**plugin requests**) |

Without the bridge the page also needs a secure context: https (the hosted site) or `localhost`. On a plain http address only the bridge works.

## Finding your way around

The row of large words under the header is the sections:

- **home**: what you are in the middle of (continue), recently added and recently played.
- **movies**, **shows**, **music** and **books** (to read and to hear): your library by kind. See [The library](library.md).
- **files**: every torrent you added, what the bridge holds on disk, and a way to the library's backup.
- **apps**: tabs that plugins add. It appears once a plugin adds one. See [Plugins and sources](plugins.md).
- **devices**: this device and other libraries. Its tabs are **libraries** (this device and libraries linked to it), **nearby** (other bridges on your home network), **sharing** (sharing your list with other bridges) and **remotes** (a phone as a remote for this Mote, and the Motes this device controls). Without the bridge only libraries and remotes are offered. See [Other devices and sharing](devices.md) and [Remotes](remotes.md).

In the header's corner, first what Mote is doing and connected to, then, after a thin line, what you can do. In a narrow window (a phone) the marks are shown without their words (a hollow dot is `webrtc`, a filled one `bridge`), and **fetching** stands beside the search box:

- The dot shows how the page fetches: `webrtc` (the browser alone) or `bridge`. Select it to get the bridge, or to open the bridge's page.
- With the bridge, **fetching** and a number appear while it fetches something you chose to warm or keep. Select it to see what. See [Files on disk](files.md#keep-files-on-disk).
- A ring with a dot in it, **remote**, appears while a phone controls this Mote; select it to see which. It is always there once this device is paired as the remote of another Mote, and then it opens that remote. See [Remotes](remotes.md).
- **open** adds a torrent.
- **settings** has seven tabs: **this mote** (what you use Mote for, see [What this Mote is for](bridge.md#what-this-mote-is-for)), **plugins** (see [Plugins and sources](plugins.md)), **playback** (how songs run into each other), **reading** (how [ebooks](books.md) turn and what stands at the foot of a page), **bridge** (the running bridge: what it fetches, its disk, updates) and **network** (how it connects), both in [The bridge](bridge.md#the-bridges-page), and **backup** (your library as a file, see [Backups](files.md)). Plugins, playback, reading and backup work without a bridge.
- **help** opens these pages.

The search box (press `/` to reach it) searches the whole library. Its syntax is in [The library](library.md#search).

## Hosting it yourself

Mote is only files, so you can serve your own copy instead of the one at mote.watch.

1. **Take the files.** Either the repository as it is, or the `dist/` folder that `npm run build` makes from it (only the files the browser needs).
2. **Serve them** with anything that serves files: a web host, a storage bucket such as Amazon S3, or your own computer. For example, run `python -m http.server 8137 --bind 127.0.0.1` in that folder and open `http://127.0.0.1:8137/`.
3. **Use https, or your own computer's address.** The browser allows some things only on a secure address: playing torrents without the bridge, converting audio, pairing a phone remote, and installing Mote as an app. Secure means https, or `localhost` and `127.0.0.1`. On any other plain http address (a storage bucket's website address is one), torrents play only through the bridge.
4. **Pair the bridge with your copy.** The released bridge answers only the hosted site. Start it with `--site` and your copy's address, folder included if it has one, for example `mote-bridge --site http://127.0.0.1:8137` (on Windows, the `.exe` you downloaded, from a terminal). It opens the pairing link for that address. Use the very address you open in the browser: scheme, host and port must match, so `localhost` and `127.0.0.1` count as two different sites.

A bridge started with `--site` runs from where it is: it does not install itself or start at login. Quit an installed bridge first; while another bridge runs, this one keeps nothing on disk. The bridge's other start flags are in [The bridge](bridge.md#start-flags).
