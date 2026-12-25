# Backups, keeping files and offline use

Your library lives in your browser, and with the bridge also on your computer. This page says how to keep a copy of it in a file and bring it back, how to keep the media files themselves on disk, and what Mote does when you install it as an app or lose the network.

## Back up your library

Open **files**, then **backup** (also **import a library** on an empty home page, and **export or import** at the foot of the library views).

Under **export**, tick what goes in the file: **torrents and file lists** always, and if you like **progress and watched**, **edits**, **thumbnails**, and **plugins and their settings**. Each line shows how much it adds. Press **save file**: a file named like `mote-library-2026-12-25.mote` goes to your downloads.

A library file holds your torrents, where you stopped, your edits, small pictures and plugins. It never holds the bridge pairing, this browser's settings, the details looked up online (they are looked up again), or anything on disk: no film, song or book is ever in it. Plugin settings can hold keys you typed in, so leave plugins out of a file you give to someone else.

A file can be at most 64 MB. If yours would be larger, leave out thumbnails.

With the bridge, every browser paired with the same bridge already shows the same library: the bridge keeps a copy of it, without thumbnails (each browser makes its own). The **backup** page says whether yours is "Also stored by the bridge". That copy is on the same computer, so it is not a backup: if that disk fails, both are gone. To move a library to another browser on the same bridge you need no file; to keep it safe, save one with **thumbnails** ticked and keep it elsewhere.

## Bring a library back

On **backup**, drop the file on **import**, or press **choose file**. Mote reads `.mote` files and the older `mote-library.json` files. Nothing changes until you have seen what is in the file: it shows how many films, shows, albums and books it holds, and what importing would do.

Then choose one:

- **add to this library**: nothing here is removed. Where both have a torrent, the newer copy is kept, and progress from both is combined.
- **replace this library**: this library becomes the file. Torrents here that are not in the file are removed. **save a backup of this library first** is ticked for you: it saves your current library to a file before anything is replaced. If that file would be over 64 MB, it is saved without thumbnails.

Under "take from the file" you can leave out progress, edits or thumbnails. Press **import** (or **replace library**). Afterwards, **undo** stays on the page until you reload or leave Mote.

Plugins in a file are never installed by importing: each one waits on the page for you to review and install, with the usual [dialog](plugins.md#the-dialog-before-installing).

When the browser has no room for the whole file, nothing is changed, and the page says so. A file made by a newer version of Mote either opens with a warning that what this version does not know is left out, or, when this version cannot read it at all, asks you to reload the page first. A damaged file says so, and nothing is read from it.

> [!NOTE]
> Importing has been run in headless Chrome only, with small libraries: never on a phone, never with the bridge attached, never near a full browser storage. Opening a `.mote` file from your system with the installed app has never been run.

## Keep files on disk

With the bridge, each file of a torrent has buttons on the torrent's page:

- **warm** fetches the whole file now, into the cache, so it plays later without waiting for peers. The cache may still delete it when it needs room.
- **keep** fetches the whole file and moves it into your keep folder (`Downloads/Mote` on most systems; [Where its files are](bridge.md#where-its-files-are) lists each one), under its own name. The bridge never deletes a kept file.
- **stop warming** and **stop keeping** go back to fetching only while you play. What is on disk stays in the cache.
- **move to cache** gives a kept file back to the cache, and **delete file** deletes it.

**warm all** and **keep all** do the same for every file of the torrent. The file's line says how far it is, for example **warming** or **keeping** with how much is there and how fast it comes, and then **cached** or **kept**, "on disk · plays without peers".

When the keep folder is on another drive, the file is copied there in the background once it is whole. Meanwhile its line says "copying to the keep folder · plays from the cache": you can play it as usual. If you change its mode or drop its cached data while it copies, the copy stops and its unfinished part is deleted. **files**, then **on disk**, lists everything the bridge holds. More about the cache, and the limits, is in [The bridge](bridge.md#cache-warm-and-keep).

Without the bridge nothing is kept: a file's data stays only while the page is open.

## Install Mote as an app

In Chrome and Edge, an **install** button appears in the header when the browser offers it; you can also install from the browser's own menu. On iPhone and iPad, choose Share, then Add to Home Screen. Installing needs the hosted site, or another https or `localhost` address.

The installed app opens in its own window. It also opens magnet links, `.torrent` files and `.mote` library files from your system, and on a phone it can receive a link shared from another app.

When a new version of Mote is out, the header shows **updated · reload**. Nothing reloads by itself, and the button waits while something plays. Without the press, the new version is used the next time Mote opens.

## Without a network

Once Mote has been opened on a secure address (the hosted site, another https address, or `localhost`), its own files are kept in the browser, so it opens without a network too: the library, search and your edits work, and so do the pages of this documentation you have read before. What needs the network says so: finding peers ("No network connection"), looking up details, and plugins. With the bridge, everything it has on disk still plays.

Only Mote's own files are kept for this. Torrent data, answers from the bridge and other sites are never part of this offline copy. The audio converter (about 32 MB) is kept only after it has been used once. Separately, while a file's sound is converted, a copy of that file can be held in the browser's temporary storage; it is deleted when the player moves on (see [Audio the browser cannot play](playing.md#audio-the-browser-cannot-play)).
