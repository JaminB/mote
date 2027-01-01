# The bridge

The bridge is a small program you run on your computer. It makes the BitTorrent connections a browser cannot, keeps what it fetched on disk, and serves it to the page.

## What it does

A browser can only reach WebRTC peers, and most swarms have none. The bridge connects to ordinary peers over TCP, asks UDP trackers and the DHT for them, and gives the page each file as a stream. It runs on `127.0.0.1` only: other devices cannot reach it unless you turn on **lan mode**.

What it fetches stays in a cache on disk, up to a limit (20 GB by default), so a file played before plays again without peers. A torrent runs only while something needs it: a file being played, a file you asked it to warm or keep, a short read of a new torrent, or a hot start for the title you are looking at. Otherwise it is paused, so the bridge does not go on seeding.

The page works without the bridge (see [Getting started](getting-started.md#what-works-without-the-bridge)); it uses the bridge whenever one is paired and answering.

## Get it

The page offers the right download: select the `webrtc` dot in the header, or use **the bridge** on the front page (home while your library is empty, or `#/about`). It always lists every system as well, because a browser's guess can be wrong. The files come from the [latest release](https://github.com/JaminB/mote/releases/latest) on GitHub, built from the code in [bridge/](../bridge).

| System | File | Notes |
| --- | --- | --- |
| Windows (x64) | `mote-bridge-windows-x64.exe` | Not code-signed: Windows may say the publisher is unknown. Choose "More info", then "Run anyway". |
| macOS | `mote-bridge-macos.tar.gz` | One file for Apple silicon and Intel. Not notarised: download it with `curl` as below, or clear the quarantine flag. |
| Linux (x86-64) | `mote-bridge-linux-x64.tar.gz` | Statically linked: any distribution, nothing else to install. |
| Linux (ARM64) | `mote-bridge-linux-arm64.tar.gz` | For 64-bit ARM, such as a Raspberry Pi 4 or 5 with a 64-bit system. |
| Android (ARM64) | `mote-bridge-android-arm64.tar.gz` | Runs inside the Termux app. Trackers with https addresses are not used there. |

iPhone and iPad cannot run the bridge.

**Windows:** download the program and run it.

**macOS and Linux:** open a terminal and paste (with your system's file name):

```
curl -LO https://github.com/JaminB/mote/releases/latest/download/mote-bridge-linux-x64.tar.gz
tar xzf mote-bridge-linux-x64.tar.gz
./mote-bridge
```

If you downloaded the macOS file with a browser instead, macOS blocks it. Clear that with `xattr -d com.apple.quarantine mote-bridge`.

**Android:** install Termux from F-Droid or its GitHub releases (the Play Store edition may not run downloaded programs). In Termux, run `pkg install -y curl termux-tools` and `termux-wake-lock`, then the three lines above with the Android file. Leave Termux running; press Ctrl+C there to stop the bridge.

> [!NOTE]
> Only the Windows build has been run by hand. The macOS and Linux builds are checked in CI to start and say their version; the Android build is compiled only and has never run on a device.

## First start and pairing

1. Run the program. On Windows, macOS and Linux a release build started without flags first installs itself for your user (no administrator rights), turns on start at login, and starts the installed copy. Windows may ask whether to allow it on networks: it asks for the installed program. This first start has not yet been run as a release build on any system.
2. The bridge opens a tab in your default browser with its pairing link, `https://mote.watch/#b=<port>.<token>` (a bridge before 0.10.1 opens `https://jaminb.github.io/mote/` instead). Opening that link pairs that browser with the bridge. The header's dot turns to `bridge`.
3. If no tab opened, or you want to pair another browser or profile, open the link the bridge printed in its window there.

### Browsers that connect by themselves

> [!NOTE]
> From bridge 0.10.2 on, on Windows and Linux. It has been run by hand in Chrome 159 and Edge 159 on Windows. By hand it has not been tried on Linux, in Firefox, or with two accounts on one computer.

A page of `https://mote.watch` in any browser of **your** user account can get the pairing from the bridge on the same computer, without the link. It is on by default, but it opens only after a page here has told you about it: a page that is paired already shows a notice at its top, with **ok** and **turn it off** on it. It stays there, also after a reload, until you press one of them. It counts as seen once it has been on the screen for 3 seconds with nothing of the page over it, or once you press **ok**. The bridge listens for it on your own computer only (port 16683, 21683 or 26683), and asks the system whose program is connecting: a program of another account on this computer gets nothing, and neither does one the system says nothing certain about. It does not work while the bridge runs as root or as administrator. A web shield or proxy that runs as the system makes it refuse too; use the link then.

Any program you run yourself can get the pairing this way. Most could read it from the bridge's files before. A sandboxed one that may not read your files, but shares this computer's network, could not, and now it can: a Flatpak, for example, or a container on the host's network that runs as your user. Anyone who can use a proxy or tunnel you run on this computer can get the pairing too, and so can whoever is handed a connection by a program of yours.

What the page does:

- **A browser that was never paired** connects only when you press **connect to the bridge on this computer** (on the home page, and where the page says that it has no bridge). The first time, the browser may ask whether mote.watch may reach programs on this device. Allow it, and Mote goes on by itself. Afterwards **undo** takes the pairing away again; what the page had sent to the bridge by then stays there. Other open tabs of that browser connect with the first one, and when you press **undo** they say so and have to be reloaded.
- **A paired browser** that has lost its bridge has the same button. If the bridge only changed its port, that press mends it. If a program answers with another pairing than the browser had, the page says so and asks for one more press: connect only if you made a new pairing. After a **new pairing** made in this browser, the page knows its own bridge: when another program answers, it says so and does not connect, and **look again** asks once more.
- If two programs answer as the bridge, the page connects to neither. Open the bridge's link to choose.
- The page never does this inside another page, in the Android app, or at Mote's first address, `jaminb.github.io/mote`.

To turn it off, press **turn it off** on the notice or clear **browsers on this computer** under **settings**, then **network**.

### With the link

The link always works, in every browser. Without the button above, only the link pairs a browser. **I’ve started it** on the home page does not: it only looks again for a bridge this browser is already paired with (after you started one that was not running).

A link does not take a working pairing away. In a browser that is paired already, the page first asks the bridge of the link:

- Only the old bridge answers: the browser keeps its pairing, and the page says so.
- The bridge of the link answers: the page asks once, **connect** or **stay**, and says so if the old bridge does not answer (you made a new pairing elsewhere, or installed the bridge anew). Connect only if the link comes from your own bridge: it gets your library. After a **new pairing** made in this browser, the new bridge's own link needs no question.
- Neither answers yet: the page looks for both until one is there, also after a reload of that tab. The question waits while something plays or downloads, while you type, or while a dialog is open.
- The bridge only changed its port: the page connects without a question.

The page you are on stays open.

The pairing is kept on both sides: the bridge keeps its port and token across starts, and the browser keeps the pairing. Every browser profile pairs once, from the link.

Starting the program again (without flags) while a bridge runs prints the running bridge's pairing link, opens it in your default browser, and exits. To pair another browser later, copy that link into it.

If the link reached someone it should not have, press **new pairing** on the bridge's page: every page paired with the bridge, this one included, loses it, and the bridge restarts and opens its new link on its own computer. Sharing links, paired Motes and remotes stay: unlink those under **devices**.

While browsers there connect by themselves, it opens no link: the page you pressed it in connects again by itself. Once it has, other open tabs of that browser ask to be reloaded; where it does not, they say that the pairing was ended. Such a message waits while a film is open. Other browsers on that computer ask once. **new pairing, and close this computer’s browsers out too** turns that off as well: no browser gets in by itself any more, and the new link opens in your default browser. If a browser does not get back in (it may not reach programs on this device, or it is at Mote's first address), start the bridge program again on its computer: that opens the link.

## Start at login

The installed bridge starts with your computer, in the background, while **start at login** is on (it is on unless you turned it off). It writes one entry for your user:

| System | Program | Start-at-login entry |
| --- | --- | --- |
| Windows | `%LOCALAPPDATA%\Programs\mote\mote-bridge.exe` | registry value `MoteBridge` under `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` |
| macOS | `~/Applications/Mote/mote-bridge` | `~/Library/LaunchAgents/io.github.jaminb.mote-bridge.plist` |
| Linux | `~/.local/bin/mote-bridge` | `~/.config/autostart/mote-bridge.desktop` |
| Android | runs where it is | none |

A bridge started at login opens no tab and prints no pairing link. On Windows a console window may flash for a moment. Linux without a desktop session has no start at login. This has not been run by hand on any system yet.

## The bridge's page

Open **settings**, then **bridge** (or select the `bridge` dot in the header). It is about the program itself, and shows:

- whether it runs, its version, system and address;
- while torrents are stopped, from bridge 0.11 on: a mark **stopped** in the header, on every page, says so. Select it for the reason and **go on**;
- from bridge 0.11 on, while torrents go only through a VPN or a proxy: a mark in the header says which, with a small tunnel for a VPN and a detour by a ring for a proxy. A VPN that Mote sees but does not hold to is shown too, as a tunnel without the dot inside;
- figures: download and upload speed, peers, torrents, and what was fetched and sent since it started;
- **fetching now**: what the bridge is fetching, with pause and resume for each file, **stop all** and **resume all**, and from bridge 0.11 on [**stop all torrent traffic**](#stopping-all-torrent-traffic);
- **on disk**: the cache's size against its limit, the **cache limit** itself, and the folders for the cache, kept files, and library and settings;
- **this program**: where it runs from, **start at login**, **restart the bridge**, **quit the bridge** and **new pairing**;
- **updates**.

How the bridge connects is on the next tab, **network**. Settings waiting for a restart are listed at the top of both tabs.

## What this Mote is for

Open **settings**, then **this mote**. Each row is something you can use Mote for:

- **My devices share with each other**: see [Streaming between your Motes](motes.md).
- **Reach this Mote when I’m away from home**: the same over Tailscale. Ticking it also turns on the row above, at home too. It says **works** while the latest request of a connected Mote, or of one with your link, came over Tailscale; otherwise **what to do** shows [the steps](troubleshooting.md#reaching-this-mote-from-away). Mote takes any address from 100.64.0.0 to 100.127.255.255 for one of Tailscale's, though some internet providers and other VPNs [use them too](https://tailscale.com/docs/reference/faq/other-vpns).
- **Use my phone as a remote**: see [Remotes](remotes.md).
- **Keep my address from strangers** (bridge 0.11): ticking it opens the choice of a VPN or a proxy, or the proxy's form where the bridge can use only that. The tick shows what the bridge does now, wherever it was set. Unticking it sends torrents over your normal connection again, and Mote forgets the proxy's login. If you stopped torrents by hand, they stay stopped until you press **go on**, whatever you choose here. The rest is under [Torrents only through a VPN](#torrents-only-through-a-vpn) and [Torrents through a proxy](#torrents-through-a-proxy).
- **Let my other Motes download on this computer** (bridge 0.11): with one device connected, ticking it allows that one. With several, it allows none by itself: tick each one in the row. Unticking the row takes the permission from all of them. See [Download for another Mote](#download-for-another-mote).
- **Play on a TV or speaker at home**: needs a plugin, and a restart of the bridge.

A row says how it stands: **off**, **waits for a device**, **checking…**, **works**, **stopped** when all torrent traffic is, or **one step left** with what it is. What a row names, you set in the row itself: a button, or a tick for each connected device (**play from each other**, **Download on each other**; five at once, the rest behind **more**), and **ask me each time**. A change that waits for a restart of the bridge offers the restart there, and **torrent traffic** opens over the page. A row that is not ticked says what ticking it opens. Mote asks only before you turn off something that cuts off a connected device or a link. A tick sets the switches under **network** and sharing under **devices** for you; every switch stays there, and one you change by hand shows here by its name. What you ticked is kept in this browser. With an older bridge some rows can be missing, and turning sharing on also makes a link for the list, which you can revoke under **devices**, **Advanced**.

**your devices** leads to **devices**, where each linked Mote and remote has its row with **unlink**, and **link a device** shows a code for another Mote or a phone (bridge 0.11; see [Link a device](devices.md#link-a-device)).

## Networks beside torrents

A network is a way to get files that is not a torrent. It needs bridge 0.11.1 or newer: the bridge you download, and the one in the Android app, speak [Soulseek](https://www.slsknet.org/). With an older bridge, a plugin that names a network and a pasted link of one say so, with **update the bridge**.

The people and the server of a network see the address you come from, and what goes there is not encrypted. To show them another address, hold torrents to a VPN or set a proxy before you open a link or search. **stop all torrent traffic** stops networks too.

When a plugin that names a network is installed and on, **settings**, **this mote** has a part called **networks**, with a row for each network that such a plugin names. A row says how the network stands: **works**, **checking…**, **off**, **stopped** or **one step left**, with the reason and a button.

### Searching on networks

While a plugin that names a network is on, Mote's search asks that network by itself, under **from networks**. There is no button for it.

- It asks when you press Enter, or when the words you typed have stood still for a second and a half and have at least three characters. The same words are not asked twice in a row, and new words end the search before.
- Only words you typed there go out: no pasted link, nothing from a remote, a plugin, an address or a page that was opened again. Press Enter to search for those.
- While torrents are stopped, or before you have chosen how they connect, nothing is asked, and nothing is sent later by itself. Press Enter once that is done.
- **search again** asks once more, and **stop** ends the search. When the bridge has had too many searches in a minute, the page waits and asks your last words once.
- Press a person's name in a result to see the list of what they share, in a card like the one for a link. That works on the computer Mote runs on. They can see that you looked, where the network tells them.
- A small speech bubble beside a person's name opens what they wrote about themselves and their collection, and what they sent you, for example asking you to share something too. It has a dot, in another colour, when they sent you something. Whoever wrote and is in no search is found in the network's row in the settings: **read** beside "1 person wrote to you" lists their names. You can read, not answer. **hide this person** drops what they sent until the bridge restarts. The bubble is there on the computer Mote runs on, for networks that have such texts.
- Once you are connected, the row under **networks** says which address the network sees: yours, your VPN's or your proxy's.

Above the results, a picture shows who answered. The square is this Mote, each dot a person. Inside the ring are those who can start now, outside it those with a line, further out the longer it is. A brighter dot has more of what you searched for, and three dots together are a whole album. More than 100 people are shown as a soft band with a number.

- A line runs to a person you fetch from. Short arrows leaving downwards are songs going out to others, without saying to whom.
- Point at a dot, or move to it with the arrow keys, and the line under the picture says what they have. Press it to go to that find in the list.
- When networks are stopped, the picture turns grey. With reduced motion it stands still.
- A server, such as a shelf of files, has no dot.

While a song from a person loads, a small round picture of the same takes the place of the one with the peers.

### When a song has to wait

A person may let you wait in a line. The player then says **in line**, with your place and the person's name, and plays by itself as soon as the song begins to arrive. When it cannot be had, one sentence says why: the person is not there, refused it or does not have it any more, the network is off or you are not signed in, or networks are stopped. **try again** is there where it can help.

In an album, a queue or a playlist, a song whose turn comes and has to wait does not hold up the rest: when a later one can start, that one plays, and the waiting one plays once, as soon as the song then running ends and it is here. The list keeps its order. A song you press yourself is waited for. One that cannot be had is passed over, with its sentence.

### On without a sign-in

For some networks there is nothing to sign in to. Mote makes a name and a password there itself, once, at your first search for music on the computer the bridge runs on, or when you first press **open** on one of its [links](#a-networks-own-link):

- That is your own search on Mote's search page (see [Searching](#searching-on-networks)), or a plugin's search with words you typed. A start of Mote sends nothing, and neither does a page that is opened again.
- What goes to the network then is the made name, this computer's address (or your proxy's or VPN's) and what you search.
- Nothing of yours is shared until you say so. After your first song from there, one notice asks: **see what you would share** or **not now**. Sharing begins only with **share my music**. The notice is not shown again.
- Something is searched there only while a plugin that names it is on. Turning the last such plugin off, or removing it, disconnects nothing: the network keeps its row, with your account, what you share and **turn off**, for as long as it is on or Mote has a name for it.
- **turn off**, in its row or under the search results, ends it until you turn it on again, also before it ever connected.
- To use an account you have, press **use my own account**. The tick for sharing is off there.
- If the network turns the name away, Mote makes no other one.

For any other network, to sign in, press **sign in** in its row. The screen says who sees what there, from what your bridge knows about that network. Then choose the account:

- **Keep one name**: Mote proposes a name, and the bridge makes a password for it. You can type another name, or press **another name**. Many networks cannot give you a new password, so look at it once with **show the password** and write it down if you want to keep the name.
- **A new name each time Mote starts**: there is nothing to type, and neither the name nor its password is written down. It does not hide the address others see.
- **I have an account**: type its name and password.

Only the ways that network allows are there. With **use my own account**, nothing is sent before you press **sign in**. A network without an account has **turn on** in place of the sign-in, with what its servers see.

Where others can fetch from you, the screen has a tick for sharing your music there. It is on (off for a network that is on without a sign-in), and the button then says **sign in and share**. Without it the button says **sign in without sharing**. What this means:

- From the moment you turn sharing on, anyone on that network can see a list of your music and fetch whole files from this computer.
- The list has the music you kept and what is in the cache, also a song you only tried once. The screen says how much that is before you sign in. What you keep or play later joins it.
- Only whole files are shared, and never anything from a private torrent.
- This is a switch of its own: the setting for sending torrents changes nothing about it.
- You are responsible for having the right to share what you share.

**stop sharing** in the network's row ends it there, and **share my music** begins it again. You stay signed in either way.

### A network's own link

A network can have links of its own, as torrents have magnets; Soulseek's begin with `slsk://`. Searching a network needs a [plugin that names it](plugins.md#plugins-that-name-a-network); a link needs none. Paste one, drop it, or give it to **open**, and Mote shows a card: what it names, whose it is, and what opening it tells the other side. Nothing goes to the network until you press **open** there, also when the link came with a web address, another app or a plugin.

- The card then lists the folder, with the file the link names marked. Tick what you want, and press **play** or **keep**.
- It opens only on the computer the bridge runs on. Other devices show the card and say so.
- If the person is not there, the card says so, and **try again** asks once more. Nothing is asked by itself.
- **share** on something that came from a network gives its link instead of a magnet. The link names the person and their folder.

### What I share

**music**, **what i share** is the one list for all networks. It is there while a plugin names a network that can fetch from you, and while the bridge shares on one, also when this browser has no plugin for it.

- At the top: whether your music is shared, how many albums and songs that is, and with whom. **stop sharing** ends it on every network. With more than one network, each has a switch of its own.
- Below, artist by artist, each album says how many of its songs are shared, or why not: you left it out, it is not whole yet, it is from a private torrent, its torrent uses a tracker that is not on a public list, Mote cannot tell where it came from, or another Mote asked for it and you have neither played nor kept it.
- **leave out** takes an artist, an album or a song off the list of every network at once. Music by that artist that comes later stays out too, and so do their songs on compilations. If the bridge does not take your library's names at that moment, the page leaves out what is here and says that later music may still be shared. **share again** puts it back, only on the computer the bridge runs on. Putting back one album of an artist you left out shares later music by that artist again; the others that are here stay out.
- Of music from before, or added by its id alone, nobody may be able to tell where it came from. It is not shared, and the page says how much of it there is. **share them too** shares exactly what the page shows then, and **share this too** beside an album only that album's songs. Both are there only on the computer the bridge runs on.
- **the list as others read it** shows the names others see. Mote makes them from what your library says (artist, album, year, song), never from a place on your disk, and from a torrent's name only in one case, below. An artist that only the torrent's name says is "Unknown Artist" there, and such an album "Unknown Album", until the songs' tags or your own words say it; **leave out** works by the artist you see all the same. A song without a title in its tags has its file's name there, without the ending; where a torrent is that one file, this is the torrent's name too. A song on a compilation stands under its own artist.

Your browser tells the bridge what of your library is music and how it is called, and audiobooks are not music. Music that arrives while no browser is open is shared once one was.

### Your account there

- **sign out** or **turn off** ends it at once. The account stays, and **sign in** in the row brings it back.
- **account** shows the name. **show the password** is there for a name that Mote made the password for; it hides again after half a minute, and when you close the screen or go to another tab. **use another account** opens the sign-in again. **forget this account** deletes the login from this computer. The account itself stays at the network.
- While a sign-in waits for its answer, **cancel** ends it. The network may have got the login before that. An account you were signed in with is signed out too; it is kept, and the next sign-in offers it first.
- When a sign-in is refused, the row says why. The account you used before is kept until the network takes the new one.
- When a network does not answer, Mote tries again by itself, and the row says when. **try again** does it at once.
- While [all torrent traffic is stopped](#stopping-all-torrent-traffic), or your VPN or proxy is not there, networks are stopped too, and the row says why. They sign in again by themselves when it is back; when it comes and goes, they wait a little longer each time.
- With **only use torrents through my VPN** on, or with a proxy you set, networks go only that way too. Whoever runs the proxy can read what a network does not encrypt, which can be your password. A proxy that a plugin found is not used for networks: they stay stopped while it is set. Before a login goes through your proxy, Mote checks the proxy once more if nothing used it lately.
- With a VPN or a proxy, a network's server in your own home cannot be reached, and the row says so. Nobody can connect to Mote from a network, with or without a VPN: from people whose own program cannot be reached either, you cannot fetch.
- This has been run only in tests so far, never with a real VPN, proxy or network.
- When the bridge could not save a change, the row says so, and what may happen after a restart.

You can sign in, see a password and forget an account only on the computer the bridge runs on. Other devices see how the network stands without the name, and can turn it off or stop sharing.

When a song stops because its source is gone, Mote can go on with another copy of the same song. The buttons for this are not in Mote yet; this is what the bridge does with them:

- Once you asked for a song to be found again, the bridge notes its artist, title, album, length and quality beside the file, on your computer. From then on it may look for another copy by itself when the source fails, at most once an hour for a file. The network gets the artist and the title, as with a search of yours.
- It takes a copy by itself only when it is surely the same song in the quality you asked for. When there is only a lesser one, it leaves the choice to you. The other copy is fetched from its start: parts of two people's files are never mixed.
- You can have up to 10 songs for each network looked for once an hour, also after a restart, until they are here. The list is on your computer beside the login.
- What you left out of sharing stays out, whichever copy it comes from. If you left out any single song or album, a song that Mote looked for and found is not shared either until you press **share again**: it cannot tell whether it is one of those.
- Nobody is asked while torrent traffic is stopped, or while the network is off or signed out.
- You can start this only on the computer the bridge runs on.

While a network is on that could take music from you, the header has one mark for all networks together: a triangle with **sharing**, **not sharing** or **sharing stopped**. On a phone only the triangle is there. Press it to see how each network stands, and to stop sharing on all of them at once.

### Where an item came from

Once your library or what is being fetched holds something from a network, or the search on screen has finds from one, each item has a small mark and a name: grey **BitTorrent** for a torrent, teal and the network's own name for anything else. Two people stand for a network of single people's computers, two boxes for one with servers, a ring for one of neither kind or one that this browser cannot name, which then reads **from a network**. On a tile, and on a phone, the mark stands alone and its name is read out and shown on pointing at it. With torrents only there is no mark at all. A mark changes nothing in a link or a backup.

This has been run in headless Chrome against a stand-in for the bridge only.

## Settings

Settings are saved by the bridge in its own folder, so they apply to every browser paired with it. Some apply at once; the others say "applies at restart" and wait for **restart the bridge**, which pauses playback for a few seconds and keeps the page paired.

### Restarting

**restart the bridge** (under **this program**, or **restart now** in the bar that lists the settings waiting for it) stops the bridge as a quit does and starts it again at once, on the same address and with the same pairing, so the page stays paired. Playback pauses for a few seconds; the page says "Bridge restarted." when it is back.

- From 0.8.1 the bridge notes which parts of each torrent it has when it pauses a torrent and when it quits or restarts, so a restart normally loses nothing it fetched. When that note cannot be written in time (the disk is busy for more than 3 seconds, or the write fails), or the bridge crashes or is stopped by force, it can lose up to the last 16 MiB fetched of each torrent; that is fetched again.
- After the restart, files you asked to **warm** or **keep** go on fetching, and those you paused stay paused. A paused stream and **stop all** are forgotten.
- An update and **new pairing** restart the bridge too.

Restarting has been run against a development build on Windows only, never on macOS, Linux or Android. There, a bridge started from a terminal would go on running after the restart without that terminal's Ctrl+C reaching it: stop it with **quit the bridge** instead.

### Storage

On the **bridge** tab, under **on disk**.

- **cache limit**: in GB, 0.5 GB or more. Empty is the default, 20 GB. Beyond it, the least recently played data is deleted. Kept files never count. Applies at once. A start with `--cache-limit` fixes it, and the page then cannot change it.

### Startup

On the **bridge** tab, under **this program**.

- **start at login**: see [Start at login](#start-at-login). Only the installed bridge can change it.

### Network

Everything about how the bridge connects is on the **network** tab, in four groups (five from bridge 0.11 on). Each switch has one line that says what it does; **more** beside it leads here.

### Speed

- **download** and **upload**: limits in MB/s, at least 16 KB/s (about 0.016 MB/s). Empty means no limit. Apply at once.

### Other devices

Who is connected is under **devices** (see [Other devices and sharing](devices.md)); these say what may connect.

- **find devices**: finds other bridges on your network, and lets plugins look for TVs and speakers on it. On by default; applies at once.
- **phones find this Mote** (`meet`, bridge 0.10): off by default; applies at once. On: your bridge answers one kind of question, "what is my address?", to devices on a private network this computer is connected to (your home network, but also a VPN that puts this computer on a shared private subnet) and, while Tailscale runs here, on your Tailscale network. A phone and this computer can then find each other on a network they share, also when a VPN on this computer hides its home address. Nothing else is answered, and never to an address on the internet. It uses UDP port 6683, the one bridges nearby use; while another program has that port the bridge keeps trying. Windows may ask once whether to allow the bridge through the firewall. It is also a switch under **devices**, **away from home** (see [Remotes](remotes.md#phones-find-this-mote)). It has never been tried between two devices. See [Privacy](privacy.md#the-bridge).
- **lan mode**: lets phones and other devices on your network use the bridge with its link. Anyone on the network who has the link can drive the bridge. Applies at restart. It is meant for a copy of the page served on your own network over plain http (see [`--site`](#start-flags)); the hosted https page cannot reach a bridge over http. A start with `--lan` fixes it on. A restart into LAN mode has not been run. While it is on, the address phones on your network open stands under the switch.
- **play from each other** (`fromMotes`, bridge 0.9; the switch is on this Mote's row under **devices**): on by default from bridge 0.11.4 (off before; where other Motes were linked already, an update leaves it as it was). When another of your computers running Mote lets this one play (**play from each other** on its row there), the parts of a torrent it has downloaded come from it over your home network or Tailscale, and the rest from peers as usual. That computer learns which of its torrents you play and which parts you fetch. Never for a private torrent; the torrent's peers learn nothing of it. Applies at once. With a 0.9 bridge not on macOS or Android: there **settings**, **network** shows one line instead. See [Streaming between your Motes](motes.md) and [Privacy](privacy.md#the-bridge).
- **browsers on this computer** (bridge 0.10.2, Windows and Linux): on by default; applies at once. Every browser of your user account on this computer can connect at `https://mote.watch` without the link: see [Browsers that connect by themselves](#browsers-that-connect-by-themselves). Under it the page says how many did and when the last one did, and which of the three ports another program had. Turned off, browsers that are already connected stay connected; the button below it closes them out too. A bridge that cannot do this has no such switch.
- **show each other’s plugins** (`sharePlugins`, bridge 0.10.1): off by default; applies at once, to every Mote you have linked so far. From 0.11.4 the bridge keeps it for each of them, and the switch is on its row under **devices**; this one is here only with an older bridge. They see which plugins are installed here, by id, version and checksum, so that their owner can add them there too. Never the plugins, their settings or their data. An id can show which sites you use. A computer that only has a link never sees them. See [Plugins on your other Motes](plugins.md#plugins-on-your-other-motes).

### Stopping all torrent traffic

From bridge 0.11 on, **stop all torrent traffic** is on the **network** tab under **torrent traffic**, and on the **bridge** tab under **fetching now**.

- It stops everything torrents send and receive (peers, trackers, the DHT) and every request of a plugin, until you press **go on**. It stays stopped after a restart of the bridge or the computer.
- Updates of Mote, and your other Motes, go on. What is already on your disk still plays.
- **stop all** beside **fetching now** is something else: it pauses what is being fetched, and the next film you play fetches again. **resume all**, and pause or resume of a file, never lift the stop. What you had paused is still paused after **go on**.
- A browser that has seen the stop starts no torrents itself either while the bridge is away. It says so at the top of the page, with **use Mote without it** for that browser alone.
- Only a browser on the bridge's own computer can stop or go on. Another device sees that it is stopped.
- If the bridge cannot save the stop, the page says so. Torrents are stopped all the same. After a restart they are usually still stopped, and the bridge then says that it could not read what was set; look there. If it cannot save that you pressed **go on**, they go on now and are stopped again after a restart; **save it again** tries once more. With a full disk, free space first: until then nothing you change here lasts.
- If the bridge cannot read what was set (a stop, a VPN or a proxy), it stops too. **use Mote without it** gives up what was set, a stop too: torrents then start again over your normal connection.
- A second bridge on the same folders follows within a few seconds. A bridge started with another `--data-dir` has a stop of its own, and [a bridge before 0.11 knows none](troubleshooting.md#going-back-to-an-older-bridge).
- While the bridge does not answer, the header says **not known** in the place of **stopped**.
- On Android, in the app and in Termux, the same group says how to keep torrents to a VPN: Android can do it for every app. In its VPN settings, turn on always-on VPN and block connections without VPN for your VPN app.
- If the bridge has lost its record (its data folder was deleted, say) while this browser still remembers a stop, the page asks you: torrents of the bridge then use the normal connection already.

### Before the first torrent

A new installation of bridge 0.11 or later loads nothing from peers until you have said how torrents connect. Peers and trackers can see the address of whoever loads a torrent. An installation that was there before is not asked.

The choice comes when you start a torrent (play, open, warm, keep or add), or in the [first run](getting-started.md#open-mote) under **How torrents connect**, where nothing is picked for you:

- **set up a VPN**: hold torrents to the VPN that is running, as under [Torrents only through a VPN](#torrents-only-through-a-vpn). If Mote sees none, it says so and looks again every few seconds. Wi-Fi or a cable is not taken for a VPN; if your VPN looks like one of those, or runs in your router, **choose a connection yourself** lists them. On macOS and Linux this is not offered yet. On Android, Mote cannot hold to one and says how Android does it itself.
- **use a proxy**: the form of [Torrents through a proxy](#torrents-through-a-proxy).
- **go on without**: torrents use this computer's normal connection.

The torrent you started goes on by itself once you have chosen, if you are still on the page where you started it; going to another page forgets it, and so does a proxy that fails with its form closed. Only the newest press waits, also one made while a proxy is checked. The two minutes it waits do not count while the choice or one of its forms is open or a proxy is being tried; ten minutes is the most. Closing the choice sends nothing and loads nothing, and the next torrent asks again; the torrent's page says that it waits, with **choose**. Meanwhile the header says **not chosen**, with the same choice behind it, and so does the **network** tab. The bridge keeps the answer for every browser paired with it. A torrent started by a plugin or another page does not wait: it is refused until somebody has chosen. Plugin searches are not held back.

Only a browser on the bridge's own computer can choose. Another device, or a remote's press, is told that it has to be done on the computer. A browser without a bridge is not asked.

While the choice is open, a browser that has heard of it starts no torrent and sends no plugin request itself when the bridge is away, as after a stop.

### The reminder

If torrents go out on the computer's normal connection and Mote sees no VPN running, it reminds you from time to time, with a line at the top of the page: first a week after your choice (or after the update, on an installation that was there before), then about once a month. This needs bridge 0.11.

It comes only when you start a torrent yourself, on the bridge's own computer, and after the start is under way. It does not come while something plays, at a remote's press, or for a torrent that a plugin or another page started. It stops nothing and delays nothing. It is not shown while a film is open: it comes when the player is closed. A line you do not answer comes at most once a day in the same browser.

- **what can be done** opens the same choices as before the first torrent. Opening them counts as an answer, whether you choose one or not.
- **not now** puts it away until the next time.
- **don't remind me** ends it. To undo that, press **remind me about a VPN or proxy** on the **network** tab.

Mote can miss a VPN, for example one that runs in your router. On Android it cannot see whether one is on, and says so.

### Torrents only through a VPN

On the **network** tab under **torrent traffic**. It is there only beside a bridge that can do it: on Windows, from bridge 0.11 on. On macOS and Linux it is not there yet.

- **only use torrents through my VPN**: connect your VPN in its own program, then turn this on. With one VPN connected Mote holds to it at once. With several, or when what is connected does not look like a VPN, it asks which connection you mean. Of some connections Mote cannot tell whether they are a VPN, such as the VPNs built into Windows; it says so and never takes one by itself.
- Torrents and plugin requests then connect only through that connection. When it is off they stop, and go on by themselves when it is back. What is on your disk still plays.
- Mote uses IPv4 only while it holds to a VPN. A VPN that carries IPv6 only cannot be chosen.
- If Mote finds no name server through the VPN, it says so: trackers with names are then not asked, so fewer torrents start.
- **start again now** appears when the bridge has to start again to hold to the VPN. It does so by itself after a while too.
- Some VPN programs let chosen programs skip the VPN. If yours does that with Mote, torrents stop, and others may have seen this computer's own address. It does not go on by itself while the VPN stays on, and from the second time on not at all: take Mote off that list in the VPN program, then press **use the VPN again**.
- If two connections have the same address, Mote cannot tell them apart and stops. Turn one of them off.
- If the bridge stops for a reason the page does not know, reload the page. **turn off** is there too; torrents then use your normal connection.
- Mote cannot check what the VPN does with your traffic.
- Turning it off sends torrents over your computer's normal connection again, at once.

### Torrents through a proxy

Also under **torrent traffic**, and only beside a bridge that can do it. A VPN or a proxy, not both. To change from one to the other with nothing sent over your normal connection in between: **stop all torrent traffic**, turn the one off, set the other, then **go on**.

- **set a proxy** takes the address and port of a SOCKS5 proxy, and a name and password if it wants a login. Where your provider gives a numeric address, use that: the name of a proxy is looked up over your normal connection.
- **use it** tries the proxy first, which can take 45 seconds. It is used only if it answers, takes the login, and is not caught opening https connections. Closing the form does not end the try; the page says how it ended. **only test it** does the same and changes nothing.
- For the check the bridge connects to `mote.watch` and `one.one.one.one` through the proxy. "Not caught tampering" is all that says: whoever runs the proxy still sees what passes, and SOCKS5 does not encrypt.
- The bridge also tries whether the proxy leads to Mote's own trackers. If it says **Mote's own trackers can't be reached through this proxy**, the proxy lets the web through but not those trackers. Peers often use ports like theirs, so few torrents or none will start. You may still use it: plugin requests go through it. A torrent with trackers of its own on the web's ports may find peers. Once a peer came through the proxy, the page stops saying so. If the proxy connected Mote to nothing it tried, the page says that instead. The bridge's log has the proxy's answer for each address.
- If a later check fails, torrents stop. **check again** asks once more; **choose another** and **turn off** are beside it. The cause may also be a network or a program on the way.
- The bridge keeps the login and never gives it back. The page forgets the password as soon as it is sent, so type it again to try again or to change the proxy. After **turn off** the bridge no longer keeps the login.
- With a proxy Mote finds peers through fewer ways, so fewer torrents start: a SOCKS5 proxy as Mote uses it carries no UDP, so there is no DHT, no `udp:` tracker, no local discovery, no incoming connection and no stream health.
- When the proxy is off or refuses the login, torrents and plugin requests stop until it is back. They never go beside it. It can read and change what plain `http` trackers are asked and answer.
- Updates, the public tracker list, your other Motes and devices at home do not use it.
- It was tried with two real proxies so far. Through one, a torrent was loaded, but too slowly to play. The other was accepted, but none of Mote's own trackers was reached through it, and the torrent got no peers. The likely cause is that it does not let their ports through; that is not proven.

Only a browser on the bridge's own computer can change either. Another device sees how it stands.

### Finding peers

- **dht**: finds peers without trackers. Most torrents need it. On by default. Applies at restart.
- **public tracker list**: on by default. Once a day the bridge fetches a list of public trackers from `raw.githubusercontent.com` (GitHub), which sees your computer's address. Each torrent that is not private may then also be announced to up to 8 of those trackers (of 12 public trackers in all, with those built in), which learn your address and which torrent it is, as any tracker does. A tracker joins only after 20 hours on the list. Never for private torrents. Off: only the trackers built into the bridge, at once. See [Privacy](privacy.md#the-bridge).
- **stream health**: on by default; applies at once. To judge how well a torrent would stream, the bridge asks up to 7 public trackers from its own list, plus up to 2 of the torrent's own, how many people share it. Those trackers see your computer's address and which torrents were asked about, including torrents you only looked at and never played. A private torrent the bridge holds is never asked about (one it does not hold cannot be known to be private). **check again** on an item's page also asks the DHT for its peers for 2 seconds, without announcing you; the DHT nodes it asks still see your computer's address and which torrent it is, as for any lookup. Off: nothing is asked, and no health is shown. See [Privacy](privacy.md#the-bridge).
- **local peer discovery**: finds peers on your network. With incoming connections on, it also announces your running torrents to it. Applies at restart.
- **peers per torrent**: 5 to 500. Empty is the default, 250 (on macOS, Linux and Android it may be held lower by the system's open-file limit; the field then shows the number in effect). Applies at restart.

### Holding to a VPN

From bridge 0.11 the bridge can hold everything it sends for torrents and plugins to one connection, on Windows. On macOS and Linux it is built but switched off, until it was tried there with a real VPN; what is said of them below is how it is meant to work. When that VPN is not there, or the computer sends past it, all of it stops. It opens again a few seconds after the VPN is back; a tracker may be asked again only after a minute. It stays set after a restart and an update. Turning it on or off, or choosing another VPN, starts the bridge again by itself.

What to know:

- It reaches IPv4 peers only, and nobody can connect in. A VPN with IPv6 only cannot be chosen.
- Names of trackers are asked through the VPN only. If no name server answers there, those trackers are not asked, and fewer torrents start.
- A VPN that is connected but carries nothing looks like one that works. A VPN on your router cannot be seen, so it cannot be held to.
- On Linux another VPN whose connection has the same name and kind counts as the same one. On macOS a single tunnel that carries everything counts as the chosen one, since the system gives it a new name each time.
- If your VPN program sends some programs past its tunnel ("split tunnelling"), keep Mote out of that list. Mote notices it when a connection to a peer or a plugin's site has gone out that way, and stops, so your own address may have been seen a few times. It does not notice it for trackers whose address starts with `http`. It then stays stopped until the VPN has been off and on again or you press **use the VPN again**; from the second time on, only until you do. When the bridge starts again (after an update or a reboot), it tries once more by itself.
- For some connections Mote cannot tell whether they are a VPN: Windows' own VPNs look the same as an internet connection that this computer dials. You choose those yourself.
- With two VPNs on at once that gave this computer the same address, all stays stopped until one of them is off.
- It is not on Android, where the system has its own setting ("block connections without VPN"), and not on a Linux older than 5.7.
- Updates, the public tracker list, your other Motes and devices at home go on over your normal connection.

It has been run by hand with one VPN program, on one computer: a commercial one, over OpenVPN, on Windows 11, with that program's own always-on kill switch off. A film loaded through the VPN. When the VPN was turned off in the middle, loading stopped and what was there played on. When it was back, loading went on by itself after some seconds. A bridge started again without the VPN stayed stopped, and went on by itself once the VPN was connected; one started again with the VPN on went on loading through it. When the computer slept and woke up, everything was stopped until the VPN was back, and then went on by itself.

Never run:

- loading over WireGuard (while the VPN program was switched to it, the bridge, which held to the OpenVPN connection, stayed stopped), and any other VPN program;
- a VPN program that sends Mote past its tunnel;
- macOS and Linux, except in tests with adapters made for them.

The computer's network card was recorded twice on that evening, for an hour and for 23 minutes, in which the VPN went off several times, once while a film was loading, and the computer slept once. No packet of the bridge was found on it but its fetch of the public tracker list, which goes over the normal connection on purpose, and in the first hour, the one looked through for them, no name of a tracker from that list. That is what one evening showed, not a proof that none can get out.

### Sending and incoming

- **send to peers**: uploads while a torrent is fetching, never after it is done. Off: fetch only; some peers then send more slowly. Applies at restart.
- **incoming connections**: off by default. On: your computer accepts BitTorrent connections from the internet on the port below, so peers that cannot be reached can reach you. It helps only if that port is forwarded to your computer by your router or a VPN. Anyone who connects and names a torrent that is running learns that your computer has it. TCP only; no UPnP. Windows may ask once whether to allow it. Applies at restart. If the port cannot be used, that run is outbound only and the page says so. It has never been tried on a real network.
- **incoming port**: the TCP port for incoming connections, 1024 to 65535. Empty is 6684. It cannot be the bridge's own port or the sharing port.

### Plugins

On the **plugins** tab, under **through the bridge** (only while a bridge is connected).

- **plugin requests**: plugins may reach the sites they declared through the bridge. Most search plugins need it. On by default; applies at once.

**plugin requests** and **find devices** have been tested only against stand-ins: never against the real internet, a real network or a real TV, and never on macOS, Linux or Android.

## Cache, warm and keep

Each file the bridge knows is in one of three modes, chosen on the page of the film, season, album or audiobook it belongs to, or file by file on the torrent's page ([Keep files on disk](files.md#keep-files-on-disk)):

- **stream** (the default): fetched while you play it; what arrived stays in the cache until the limit pushes it out.
- **warm**: the whole file is fetched now, into the cache, so it plays later without waiting. It can still be deleted when room is needed.
- **keep**: the whole file is fetched and moved to the keep folder under its real name. Kept files are never deleted by the bridge; **delete file** removes one, and **move to cache** gives it back to the cache. When the keep folder is on another drive, the file is copied there in the background: while the copy runs its line says "copying to the keep folder · plays from the cache", you can still play it from the cache, and the bridge goes on answering. The files of one torrent move into place together, once all their copies are whole and nobody is playing that torrent (at most two files are copied at a time); if you change its mode, drop its cached data or remove the torrent meanwhile, the copy stops and its unfinished copy is deleted. A copy cut off by a quit is started again later.

**drop cached data** deletes a torrent's cached data; the torrent stays in your library and kept files stay on disk. **files**, then **on disk**, lists what the bridge holds.

## Download for another Mote

With bridge 0.11, a device you connected can be allowed to download on this computer: its owner picks something there, and it is downloaded here. It is off for every device until you allow it, once, on the computer Mote runs on. How to ask is under [Download on another Mote](motes.md#download-on-another-mote).

1. Open **devices**, press **change** on the device's row and turn on **Download on each other** (for a device that is not yours: **Let it download here**).
2. From then on, what that device asks for starts here at once, without asking you. This Mote joins those torrents under this computer's address (or through your VPN or proxy, if you set one) and uploads while it downloads. There is no limit unless you set one.

Two choices appear once it is ticked, both off: **ask me each time**, and **space it may use**. With the first, a card on this computer asks you about each one: **no** or **allow**. It never lies over a film in full screen, and can be answered only on the computer Mote runs on.

What a device asks for uses free room in this Mote's cache. It never pushes out anything you keep, are watching or have not watched yet. Old things you have watched to the end may go to make room, and what was asked for goes first when you need room yourself. While you watch something that is not whole yet, or a download of your own is running, it waits. A private torrent is never downloaded for another device. See [Keep files on disk](files.md#keep-files-on-disk) for the cache.

**Asked of this Mote**, in the same place, lists everything: who asked, when, and what came of it, also what the device took back (for a day). **remove** ends a request and deletes what it brought, after saying how much. **keep** makes it yours, and **play** opens it. A note on every page says when something was downloaded since you last looked at the list. **fetching now** on the bridge page says for whom a download is.

Take the tick away and the device can no longer ask; what still ran for it stops. After going back to an older bridge the permission is off, and what was downloaded for others counts as yours.

## Hot start

When you open a film's or a show's page, a 0.8.0 or later bridge may start that title's torrent and fetch the beginning and the end of the file play would open (about 32 MB and 2 MB), so it starts sooner. It does so only for a torrent already loaded in this run, while nothing is streaming and the cache has room, for at most 2 torrents. The torrent is then announced to its trackers and the DHT when you open the page, not first when you press play.

## Updating

The installed bridge updates itself. On its page, under **updates**, press **check for updates**. It asks GitHub for a release signed by Mote, and only when you press it; it checks the signature and the download's checksum, and installs it once nothing plays. It never installs an older version.

A bridge that is not installed (started with flags, or with `--no-install`) cannot update itself: **check for a newer bridge** says whether one is out and links the release page. Download it and run it as on a first start.

Self-update has not been run from a real signed release yet.

## Uninstalling

1. On the bridge's page, press **quit the bridge** (or stop it with Ctrl+C in its window).
2. Run the program you downloaded with `--uninstall`, from a terminal. It removes the installed program and its start-at-login entry and prints the folders it leaves.
3. Delete those folders yourself if you want the cache, the kept files and the library copy gone (see [Where its files are](#where-its-files-are)).

On Windows a running program cannot delete itself: run from the installed copy, `--uninstall` removes the start-at-login entry and names the folder to delete once it has quit (`%LOCALAPPDATA%\Programs\mote`). Uninstalling has not been run by hand yet.

To go back to an older version, see [Troubleshooting](troubleshooting.md#going-back-to-an-older-bridge). A bridge before 0.11 does not know the choice how torrents connect: it loads them directly, also where you have not chosen yet.

## Start flags

Flags are for running the bridge by hand. A copy started with any flag other than `--no-open` or `--autostart` runs where it is instead of installing itself (`--install` overrides that), and so does any copy started with `--no-install` or with the environment variable `MOTE_NO_INSTALL` set. A value follows its flag after a space, not after `=`: from 0.10.1 on, `--site` and the three folder flags stop the start with an error when their value is missing.

| Flag | What it does |
| --- | --- |
| `--site <url>` | The page to pair with, and then the only one the bridge answers. Default: the hosted site, at both its addresses (`mote.watch`, from 0.10.1 on, and `jaminb.github.io/mote`). For a copy of the page you serve yourself. It holds for this run only: a bridge that starts at login starts without it and answers the hosted site again. |
| `--no-open` | Do not open a browser tab. |
| `--lan` | LAN mode for this run: listen on every network, so phones on your network can use it with its link. The page cannot turn it off. |
| `--cache-limit <size>` | The cache limit, such as `500MB` or `1.5GiB`. The page cannot change it while this is given. |
| `--cache-dir <path>` | Where cached data goes (an absolute path). |
| `--keep-dir <path>` | Where kept files go. |
| `--data-dir <path>` | Where the index, settings, pairing and log go. |
| `--no-cache` | Keep nothing: a temporary folder, deleted on exit; no settings, no library copy, no log. |
| `--share` | Turn on sharing this bridge's list with other bridges, and save it on: later starts share too, with or without the flag, until you turn it off in the page. Never run with two real bridges. |
| `--install` | Install even though other flags are given. |
| `--no-install` | Run from here; never install or update. |
| `--uninstall` | Remove the installed program and its start-at-login entry. Quit the bridge first. |
| `--autostart` | Used by the start-at-login entry: no tab, no pairing link. |
| `--background` | Used by the start-at-login entry on Windows: no window. |
| `--version`, `-V` | Print the version and exit. |
| `--licenses` | Print Mote's licence, and the notice and licence of librqbit, the BitTorrent library built into the bridge, and exit. Bridges up to 0.8.0 do not know it and start as usual. |

A bridge does not start when `--site`, `--data-dir`, `--cache-dir` or `--keep-dir` has no value after it, or is written with `=`. It says which one in its console and, from 0.10.2, in [its log](#the-log).

## Where its files are

| System | Library and settings | Cache | Kept files |
| --- | --- | --- | --- |
| Windows | `%LOCALAPPDATA%\Mote` | `%LOCALAPPDATA%\Mote\Cache` | `%USERPROFILE%\Downloads\Mote` |
| macOS | `~/Library/Application Support/Mote` | `~/Library/Caches/Mote` | `~/Downloads/Mote` |
| Linux | `~/.local/share/mote` | `~/.cache/mote` | `~/Downloads/Mote` |
| Android | `~/.local/share/mote` | `~/.cache/mote` | `~/storage/downloads/Mote` after `termux-setup-storage`, else `~/Downloads/Mote` |

On Linux, `XDG_DATA_HOME`, `XDG_CACHE_HOME` and `XDG_DOWNLOAD_DIR` move them. Only the Windows folders have been used by a running bridge; the others are tested in code only. The bridge's page shows the folders it uses. The page can never name a folder: only the flags above can.

The library-and-settings folder holds the bridge's index of torrents, a copy of your library (so every browser paired with it shows the same library), its settings, the pairing, its sharing and tracker-list files, what other Motes asked it to download (0.11), and the log.

## The log

The bridge writes what it prints, and the warnings of the BitTorrent library it uses, to `bridge.log` in its library-and-settings folder (on Windows `%LOCALAPPDATA%\Mote\bridge.log`). At 1 MiB it becomes `bridge.log.1`. On macOS, Linux and Android only your user can read it (the file is made with mode 0600); on Windows it is as private as your user folder, whose permissions it relies on. It has been written by a bridge on Windows only (a development build, 2026-12-24).

It leaves out the pairing token and link, sharing keys and tracker passkeys, and from 0.8.0 peers' addresses and file paths in the BitTorrent library's lines. Torrents are named by their hash, not their name. Some things are not caught (a file name without quotes, unusual address forms), so **read the log before you send it to anyone**. A run with `--no-cache` writes no log.
