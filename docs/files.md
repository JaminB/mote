# Backups, keeping files and offline use

Your library lives in your browser, and with the bridge also on your computer. This page says how to keep a copy of it in a file and bring it back, how to keep the media files themselves on disk, and what Mote does when you install it as an app or lose the network.

## Back up your library

Open **settings**, then **backup** (also **backup** beside **torrents** under **files**, **import a library** on an empty home page, and **export or import** at the foot of the library views).

Under **export**, tick what goes in the file: **torrents and file lists** always, and if you like **progress and watched**, **edits**, **bookmarks, highlights and notes** (only when you have some), **thumbnails**, **plugins** and **their settings**. Everything but **their settings** is ticked at first. Each line shows how much it adds. Press **save file**: a file named like `mote-library-2026-12-25.mote` goes to your downloads.

A library file holds your torrents, where you stopped (in films, audiobooks and [ebooks](books.md)), your edits, your marks in ebooks, small pictures and plugins. Your notes are your own words: leave **bookmarks, highlights and notes** out of a file for someone else. It never holds the pairings with a bridge or a remote, what you allowed a plugin, the data a plugin keeps for itself, the repositories you added, this browser's settings, the details looked up online (they are looked up again), or anything on disk: no film, song or book is ever in it. Plugin settings can hold keys you typed in, so they are in the file only when you tick **their settings**: leave that out of a file you give to someone else. To move to another browser, tick it, or type them again there. Keys that a plugin marks as secret stay out even then. When a plugin holds one, there is also **with keys**: tick it to write the keys into this one file, where whoever has the file can use them. Tick it to move to another browser, or type the keys again there. It is off again after you save.

A file can be at most 64 MB. If yours would be larger, leave out thumbnails.

With the bridge, every browser paired with the same bridge already shows the same library: the bridge keeps a copy of it, without thumbnails (each browser makes its own). The **backup** page says whether yours is "Also stored by the bridge". That copy is on the same computer, so it is not a backup: if that disk fails, both are gone. To move a library to another browser on the same bridge you need no file; to keep it safe, save one with **thumbnails** ticked and keep it elsewhere.

## Bring a library back

On **backup**, drop the file on **import**, or press **choose file**. Mote reads `.mote` files and the older `mote-library.json` files. Nothing changes until you have seen what is in the file: it shows how many films, shows, albums and books it holds, and what importing would do.

Then choose one:

- **add to this library**: nothing here is removed. Where both have a torrent, the newer copy is kept, and progress from both is combined.
- **replace this library**: this library becomes the file. Torrents here that are not in the file are removed. **save a backup of this library first** is ticked for you: it saves your current library to a file before anything is replaced. That file includes your plugins and their settings, without the keys marked as secret, and your bookmarks, highlights and notes, so keep it to yourself. If that file would be over 64 MB, it is saved without thumbnails.

Under "take from the file" you can leave out progress, edits or thumbnails. Press **import** (or **replace library**). Afterwards, **undo** stays on the page until you reload or leave Mote. It does not take back the places and marks in ebooks that came with the file, and the message says that they stay.

When the file holds bookmarks, highlights and notes, it says how many and for how many books. They are left out until you tick **add them to mine**. They join yours: none of yours is replaced, and a file opened twice adds nothing. One browser has room for 1,000 marks in a book, and fewer with long notes; a file can hold more, from several browsers. Mote says how many found no room. Marks you removed here since stay away unless you also tick **bring them back**.

Plugins in a file are never installed by importing. Under **plugins in this file** each one says whether it is installed here and is the same package, what it asks for in a few words, and where the file says it came from. Press **review** to see everything it asks for in the usual [dialog](plugins.md#the-dialog-before-installing) and install it. When the same package is installed and the file holds other settings for it, **use its settings** takes them. Installing another version or copy from a file keeps the settings you have here, unless you tick **replace my settings with the ones in the file** in the dialog. A plugin from a file gets updates only once you add its repository under **plugins**; the repository named in the file is that file's word, so check it first. A key you typed in here is never replaced by one in a file. But when another version or copy from a file takes the plugin's place, that key is deleted, and the dialog says so before. The file names the keys it left out, never their values. A plugin with one says **needs its key again**: type it in under its **settings** after installing, or save the field empty if you do not want it. After such a replacement the plugin says the same.

When the browser has no room for the whole file, nothing is changed, and the page says so. A file made by a newer version of Mote either opens with a warning that what this version does not know is left out, or, when this version cannot read it at all, asks you to reload the page first. A damaged file says so, and nothing is read from it.

> [!NOTE]
> Importing has been run in headless Chrome only, with small libraries: never on a phone, never with the bridge attached, never near a full browser storage. Opening a `.mote` file from your system with the installed app has never been run.

## Keep files on disk

With the bridge, a film, a season, an album or a book can be fetched whole without opening it first. Its page has a line under the buttons (a show's is under the season's name) that says what is on disk, how big it is, and offers two words:

- **warm** fetches it into the cache now, so it plays later without waiting for peers.
- **keep** fetches it and moves it into your keep folder, where it stays until you delete it.

One press starts it, and it goes on with the page closed. The same line then says how far it is, how long it will take and from how many peers it comes, with **stop warming** or **stop keeping** under the bar. Stopping deletes nothing: what is on disk stays in the cache, and pressing the word again carries on from there. Once it is whole the line says **cached** or **kept** and "plays without peers" (or "opens without peers", for a book to read); for something kept, **files** opens the torrent's page, where you can delete it.

What a press fetches:

- For a film with several versions, the one **play** opens, named on the line ("1080p · 4.2 GB"). For a book, the recording shown and the file **read** opens; the line names both sizes.
- For a show, the season on the page. Episodes you already kept or cached are left alone, and each episode's row says how far it is. Episodes arrive in no particular order, not the first one first. When some of them are only in a linked library, the line says how many ("1 not in this library"), and the press adds those to yours.
- Something larger than the whole cache cannot be warmed: the line says so and offers only **keep**.
- What a disk has no room for is not offered here or on a tile, and the line says how much is free ("3.0 GB free on the keep disk"). Older cached files that would be cleared for it count as room. When the keep folder is on another drive than the cache, a kept file needs room on both. Each item is looked at alone, so several that fit one by one may not all fit, and the buttons on a torrent's page and in the player do not check. The bridge tells Mote how much is free from version 0.9.1 on; with an older one, a full disk shows as **stopped by an error**.

The line can also say:

- **getting file details**: the bridge does not have the torrent's file list yet and asks peers for it first. If you close Mote before it arrives, nothing was started for that torrent.
- **waiting its turn**: Mote asks for the file details of a few torrents at a time, and this one is not asked for yet. What you pressed last goes first.
- **waiting for the stream**: something is playing and needs the connection. It goes on by itself.
- **paused**: you paused it under **fetching now** on the bridge's page. **resume** starts it again.
- **waiting for peers**: nobody is sending it right now. The words turn amber after two minutes; the bridge keeps trying.
- **stopped by an error**: often a full disk. Free some space, then press **try again**.

While something is being warmed or kept, the header says **fetching** and for how many torrents, or how many are **waiting** or **paused**. Select it to see them all on the bridge's page.

### From a tile

You do not have to open an item first. On a computer, point at a tile, or move to it with Tab, and a small download mark appears in the corner of its picture. Press it to choose **warm** or **keep**, or to stop what is under way. A right-click on the tile, or the menu key (Shift+F10), opens the same choice. On a phone or tablet, press and hold the tile; Back closes the choice again.

- A film's tile stands for the version **play** opens, a show's for the whole show, an album's for all its tracks. A tile you are part way through stands for what it goes on with: that episode, not the whole show.
- The rows of a season's episodes, of a film's versions and of an album's or audiobook's other recordings have the same mark and the same choice, each for that one; press and hold works on them too.
- The corner stays when it has something to say: **kept**, **cached**, **part cached**, how far a fetch is ("34%", or "3 of 12" for a show), or only the mark while it gets file details or waits its turn. Amber means it is stuck: open the choice to read why.
- Something kept has nothing left to choose, so a right-click there opens the browser's own menu. You also get it on a row's other buttons and on selected text. Elsewhere, hold Shift while you right-click.

### File by file

Each file of a torrent has the same buttons on the torrent's page, and a few more:

- **warm** fetches the whole file now, into the cache, so it plays later without waiting for peers. The cache may still delete it when it needs room.
- **keep** fetches the whole file and moves it into your keep folder (`Downloads/Mote` on most systems; [Where its files are](bridge.md#where-its-files-are) lists each one), under its own name. The bridge never deletes a kept file.
- **stop warming** and **stop keeping** go back to fetching only while you play. What is on disk stays in the cache.
- **move to cache** gives a kept file back to the cache, and **delete file** deletes it.

**warm all** and **keep all** do the same for every file of the torrent, also before its file list has arrived. The file's line says how far it is, for example **warming** or **keeping** with how much is there and how fast it comes, and then **cached** or **kept**, "on disk · plays without peers".

When the keep folder is on another drive, the file is copied there in the background once it is whole. Meanwhile its line says "copying to the keep folder · plays from the cache": you can play it as usual. If you change its mode or drop its cached data while it copies, the copy stops and its unfinished part is deleted. **files**, then **on disk**, lists everything the bridge holds. More about the cache, and the limits, is in [The bridge](bridge.md#cache-warm-and-keep).

Without the bridge nothing is kept: a file's data stays only while the page is open.

## Install Mote as an app

In Chrome and Edge, an **install** button appears in the header when the browser offers it; you can also install from the browser's own menu. On iPhone and iPad, choose Share, then Add to Home Screen. Installing needs the hosted site, or another https or `localhost` address.

The installed app opens in its own window. It also opens magnet links, `.torrent` files and `.mote` library files from your system, and on a phone it can receive a link shared from another app.

When a new version of Mote is out, the header shows **updated · reload**. Nothing reloads by itself, and the button waits while something plays. Without the press, the new version is used the next time Mote opens.

## Without a network

Once Mote has been opened on a secure address (the hosted site, another https address, or `localhost`), its own files are kept in the browser, so it opens without a network too: the library, search and your edits work, and so do the pages of this documentation you have read before. What needs the network says so: finding peers ("No network connection"), looking up details, and plugins. With the bridge, everything it has on disk still plays.

Only Mote's own files are kept for this. Torrent data, answers from the bridge and other sites are never part of this offline copy. The audio converter (about 32 MB) is kept only after it has been used once. Separately, while a file's sound is converted, a copy of that file can be held in the browser's temporary storage; it is deleted when the player moves on (see [Audio the browser cannot play](playing.md#audio-the-browser-cannot-play)).
