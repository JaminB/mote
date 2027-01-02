# Playing

Press play on a file, a film, an episode, a song or a book. Video opens in the player over the page; audio plays in the bar at the bottom (the dock), so you can keep browsing.

## The loader

Nothing plays until each step is done. The loader lists them in order, with what is happening now:

| Step | What it means |
| --- | --- |
| finding peers | looking for peers that have the file. With the bridge it names what it uses: tcp and dht, and public trackers when the torrent has some. "still looking" after 25 s; a warning at 60 s (25 s without the bridge). When [stream health](#stream-health) scored the torrent 49 or less and the trackers counted fewer than 10 who have the whole file, after 8 s it says how few share it: "few people share this: 3". |
| from the cache, from the kept file | the whole file is already on the bridge's disk: no peers needed. |
| getting file details | the file list and sizes are arriving from a peer. |
| buffering video | a few seconds are fetched ahead of where playback starts. It shows the speed and peers, "waiting for peers", or "waiting for one piece" when the bridge has waited 12 s on one piece while other data still arrives. From version 0.9.2 the bridge fetches the piece playback waits on from several peers at once. |
| loading file | an image or a text file is being fetched. |
| checking audio | whether this browser can decode the sound. |
| preparing audio, converting audio | the sound is being converted (see [Audio the browser cannot play](#audio-the-browser-cannot-play)). |

After a seek the same list shows "buffering at" the new place. A close button stops it at any step.

When one of your other Motes holds part of what you play, a small diamond and that Mote's name stand at the right of the loader's first line, and beside the title while it plays: filled while that Mote sends, hollow while it only stands by. See [Streaming between your Motes](motes.md#the-mark-in-the-player).

### The picture of the peers

While a video loads from the network, a small picture above the steps shows who sends it. The square in the middle is this device: filled while data arrives, hollow while none does.

| In the picture | What it is |
| --- | --- |
| a hollow ring on the outer circle | a peer the bridge is connecting to |
| a small grey dot on the inner circle | a peer that is connected and sends nothing now |
| a larger dot inside, with a line | a peer that is sending; a bigger dot and a stronger line mean a bigger share |
| grains moving along a line | data from that peer, more often the faster it sends |
| a teal diamond at the top | your other Motes: filled while they send, hollow while they only hold part (see [Streaming between your Motes](motes.md#the-mark-in-the-player)) |

It is drawn from what the bridge measures once a second, and only that: no dot without a peer, no line without data. It cannot show who or where a peer is, since the page is only given a number for each one. At most 24 lines and 256 connected peers are drawn; the count in the words is the whole one. With a bridge that sends the page only a count of peers (0.9 and older), there are as many dots as peers, all waiting, and only the square and the diamond say that data arrives. Without the bridge it shows the WebRTC peers.

**hide peers**, at the right of **cancel**, turns the picture off for this browser from then on, and **show peers** brings it back. There is no picture when the whole file is already on disk, after a seek, or when the window is too low for it (a phone held sideways). It stops when the video starts (the [icon](#the-peers-icon) opens it again), and while the tab is hidden. When your system asks for reduced motion, it is a still picture that changes once a second.

### The peers' icon

A small square with three dots stands at the end of the details of what plays, for a film, an episode, a song and an audiobook: beside the video's details, and in the dock and its full screen under the title. The square is filled and the dots fall into it while data comes in. Else it is still.

- **Press it** to see the same picture with who sends and how fast. What plays goes on. Press it again, or press `Esc` or your phone's Back, to close it. A remote's arrows reach it in the player and in full screen. The panel never covers the player's buttons. In a very low window it is only words.
- While a video loads, the picture is already in the loader: there the icon is the same as **hide peers** and **show peers**.
- When everything is here and nobody shares it, there is no icon. Without the bridge it is there only while the page itself has found peers.
- The speed and the peers are those of the whole torrent, so on an album the next song may still come in while this one is all here.
- With reduced motion the dots stay where they are, and only the square says that data comes in.

The icon has been checked in headless Chrome with a stand-in for the bridge, not on a phone or with a real remote.

## Stream health

With the bridge, Mote tells you before you press play how well a torrent is likely to stream: whether enough people share it to send the file as fast as it plays.

**To check a title:** look at the four small bars on its tile, or on its page press the **stream health** line to see why. Four bars mean it should stream well; one red bar means it will probably stall, and a red dash that nobody shares it now. Without the bridge the line says "stream health needs the bridge" and no bars are shown.

### The bars and the words

The bars are at the right end of the line under a tile's picture, and beside each version of a film, with the score. The [search](library.md#search) says it in words:

| Bars | Words | Score |
| --- | --- | --- |
| 4 | streams well | 75 to 100 |
| 3 | should stream | 50 to 74 |
| 2, amber | may buffer | 25 to 49 |
| 1, red | unlikely to stream | 1 to 24 (the number is not shown) |
| none, a red dash | nobody is sharing it | 0 |

The score, from 0 to 100, is the chance that the people sharing the torrent can send it as fast as it plays. It is a forecast, never a promise: a torrent few people share may still play, slowly, and a well-shared one can still pause now and then.

While the bridge is asked, the bars are four empty outlines. They fade when the answer is more than 10 minutes old, and the bridge is asked again the next time the tile is on screen. A torrent already on this device shows no bars: it keeps its **cached** or **kept** mark, since it plays without anyone. A private torrent the bridge holds never gets bars: it is never asked about.

### Why it says what it says

An item's page has a line such as **stream health 82 · streams well · 140 sharing · checked 2 min ago**. Press it to see why: each reason in a sentence, then the numbers behind them (how many share it, the trackers that know it, the peer network, this connection, what the file needs). People still downloading the torrent do not count, only those who have all of it.

- When the torrent's pieces are 4 MiB or bigger, the sheet says the first seconds can take a while to arrive, even with a high score.
- When the forecast is poor and **incoming connections** are off, the sheet links to that setting.
- **check again** asks the trackers again, and also the peer network (DHT) for 2 seconds.
- When one of your other Motes has the torrent and **play from your other Motes** is on, the sheet says it can play from there, whatever the score. The score itself only counts strangers: what your other Motes lend never counts toward it. See [Streaming between your Motes](motes.md).

### How the score is made

It comes mostly from how many people have the whole file, as the public trackers count them, a little from how fast the file needs to arrive, and, when this bridge fetched the torrent before, from how fast that went.

- From the trackers' counts alone the score goes no higher than 97, and no higher than 70 when only one tracker says anyone has the whole file (one tracker alone can be wrong).
- When this bridge fetched the torrent fast in the past week, the score can go up to 100, but only when people share it now.

How it was checked: the formula was fitted on about a hundred real torrents, each played through a bridge on one home connection. It held up for files that need up to about 760 KiB/s. Files that need more (high-bitrate films) were not tested, so a score for one is a reasonable guess, no more. The low scores were checked mostly on Internet Archive items.

### Which torrents are checked

On its own, the bridge checks only torrents in your library, and only while their tiles are on screen. Beyond that, it checks a torrent when you press **check again** on its page, and a plugin's search results as below. A torrent is checked whatever trackers it names, but the bridge never asks about one it knows is private. An item that only a linked library holds gets no bars.

In the search, what is in your library is checked by itself. What a plugin found is checked only when the plugin holds the **health** permission, or after you press **check the sources** (for that search; a new search needs a new press). A result that keeps the plugin's own trackers is never checked until you add it to the library. New scores change the words at once; **show in order** then sorts the cards by them. See [Plugins and sources](plugins.md#searching-with-plugins).

The search box knows only the scores of tiles you have seen: `health:>50` or `sort:health` right after the page loads finds few items. The results say how many items have no score yet, and the search runs again as scores arrive.

### What it sends, and the switch

To count who shares a torrent, the bridge asks up to 7 public trackers, and up to 2 of the torrent's own. They see your computer's address and which torrents were asked about, also ones you never played. **check again** on an item's page also asks the peer network (DHT) for 2 seconds; the computers it asks see your address and which torrent it is. Nothing else is sent, and you are not added to anyone's list of peers. [Privacy](privacy.md#the-bridge) has the details.

Turn it off with **stream health** under **settings**, then **network** ([The bridge](bridge.md#finding-peers)): then nothing is asked and no bars are shown.

A plugin can ask for the same score only with the **health** permission, which the install dialog names, and only about torrents it listed itself or, when it may also see your library, your library's items; it never learns your connection's speed. See [Privacy](privacy.md#plugins) and, for plugin authors, [PLUGINS.md](../PLUGINS.md).

## The player

The video player has play and pause, a seek bar, volume, the previous and next file of the torrent, share, download, and full screen. When a film in parts or an episode ends, the next part or episode plays after a 10 second count; any key or press stops the count. The next film of a collection is only offered.

Playback resumes where you stopped, a little earlier, from **continue** on the home page or the item's page.

## Subtitles

Subtitle files (`.srt`, `.vtt`) beside a video in the same torrent are added to the player; the first one is on. Choose another, or none, from the player's own subtitle menu. Only UTF-8 files read correctly, and their positions and styles are not kept.

A plugin can add subtitles too: the Subtitles plugin in this repository finds them for the video that is playing.

## Audio the browser cannot play

Browsers cannot decode AC3, E-AC3, DTS or TrueHD sound, common in `.mkv` files. Before a video starts, Mote checks whether its sound decodes: a Matroska file names its sound in its first bytes, and when the browser can play none of its tracks that settles it at once; otherwise a second or so of the file is tried out of sight. If it does not decode, the loader shows **preparing audio**: the sound is converted on this device by a converter that runs in the page (ffmpeg, about 32 MB, loaded the first time it is needed and then kept). The video itself is never converted.

- For a Matroska file it reads the file's index and converts pieces around where you are; other files are first copied whole into the browser's temporary storage, so they start only once fully fetched.
- Only the first audio track, mixed down to stereo.
- **fix audio** in the player does the same on request; skip it to play without sound.
- It needs a secure page (https or `localhost`): not on a plain http address.

In the dock the same converter plays audio the browser cannot (WMA, APE, WavPack and similar) without asking.

## Music

A song you press plays in the dock, and its album goes on after it. An album's and an artist's page have **play**, which starts at the first song and goes on in order, and **shuffle**. **shuffle all**, at the top of the music view, plays all the music in your library in a random order.

- **Shuffle** in the dock (or `S`) mixes what you are listening to: the album, the artist, the playlist or all your music. Every song plays once before the end, also when songs are added or their tags are read meanwhile. Mote tries to play no more than two songs of one artist in a row; when most of the songs are by one artist, more can follow each other. In an artist's own songs, the same holds for albums. The song that plays goes on, and a new order starts from it.
- **Repeat** (or `R`) goes from **Repeat off** to **Repeat all** to **Repeat one**. **Repeat all** starts again at the end, with shuffle in a new order that does not begin with the song you just heard. **Repeat one** plays the same song again when it ends; next still goes on to another.
- **Previous track** starts the song again after its first 3 seconds, and goes back to the song before when pressed earlier than that. With shuffle it goes back through the last 50 songs as you heard them, and next then plays them again in the same order. A song that never started is not among them.
- **F** opens the [playing view](#the-playing-view). On a window up to 900 pixels wide, Shuffle, Repeat and the queue's button are only there; while Shuffle or Repeat is on, its sign stands before the song's title in the bar.
- **Previous track** and **Next track** also work while a song is still loading, so you can go past one that nobody shares. Mote does not skip it by itself.

### From one song to the next

A song fades into the next one: for 4 seconds both are heard, one getting quieter, the other louder. **settings**, then **playback**, has other lengths and **off**. Songs that follow each other on an album do not fade, nor do audiobooks, files Mote has to convert, or songs under 20 seconds. On a phone or tablet songs fade only while Mote is in sight. When you press **next** or another song, the one that plays goes quiet at once and the new one starts. Fades have been checked in headless Chrome and tried in the Android test app, on one phone; Bluetooth, the lock screen and phone calls have not been looked at closely.

A [remote](remotes.md) can set the volume, and it stays for what plays next, audiobooks too. While it is below full, the dock and its full screen show it, such as **volume 40%**. Press that to go back to full volume over a second.

Mote gets the next song ready shortly before the end, so it starts sooner also where nothing fades. Album tracks that run into each other can still have a very short gap. On an Android phone this happens only while Mote is in sight, and on an iPhone or iPad not at all: there the next song is loaded when the last one has ended.

### The playing view

**Full screen** in the dock (or `F`) opens a view of its own for music. At the top you choose the picture. Below it are the cover and the song's words, very large, and at the bottom the title, what it plays from (an album, an artist, a playlist or all your music), the bar and the buttons.

- **Cover** is a still picture. **Words**, **tiles**, **bars**, **disc** and **ridge** move with the music. This browser remembers your choice. See [Pictures that move](#pictures-that-move).
- **Queue** (or `Q`) opens the queue beside the picture, or over it on a phone and in a narrow window.
- **More** has **add to playlist…**, **share**, **download**, **speed** and **stop**.
- After 30 seconds without a key, a press or a move, the buttons leave and the picture fills the view. Any of them brings the buttons back. A key does only that, except the ones for play or pause, next and previous. The buttons stay while the music is paused or loading, and while the queue, a menu or a dialog is open.
- `Esc` and your browser's or phone's Back close one thing at a time: a menu, then the peers, then the queue, then the view. Beside the picture, only `Esc` closes the queue alone.

The cover is at first the small picture Mote keeps. When the song's file holds a larger one, it takes that one's place once the song has loaded. It is read from the file that plays, only when Mote may read tags and covers from files, and is not stored. Nor is it read when your browser says that you save data or use mobile data; Safari and Firefox do not tell Mote.

#### Pictures that move

In Chrome, Edge and other browsers built on Chromium the pictures follow the sound. Other browsers do not let Mote hear what they play: there the pictures move slowly with the song's clock. To have that everywhere, turn off **picture follows the sound** under **More**. The sound itself is not touched, and nothing of it is kept or sent.

The pictures are made so that no large part of them flashes more than three times a second, the limit web standards set to protect people who can get a seizure from flashing light. This is a rule of the design, checked by automatic tests, and not a medical promise: if flashing light is a risk for you, keep **cover**. With your system set to reduce motion, each picture stands still, one per song.

A [plugin](plugins.md) can add more pictures. They stand after Mote's own, and the row moves sideways when there are more than fit. You can [write one yourself](pictures.md). When a plugin is turned off or removed, you see the cover in place of its picture.

A picture stops when you cannot see it, and shortly after the music pauses. On a device that is too slow for it, the song shows its cover instead. While **cover** is chosen nothing is drawn, and nothing of the sound is captured until you choose a picture that moves.

An audiobook has its own full-screen player, without these. The playing view has been checked in headless Chrome. The moving pictures have also been tried in the Android test app, on one phone. Other phones and a remote have not been tried.

### The queue

The queue holds songs you want to hear before the music goes on. The button with the three dots at the end of a song's row, on an album's page, in a [playlist](library.md#playlists) and in search results, has these entries:

- **play next** puts the song in front of the queue.
- **add to queue** puts it at the end.

With nothing in the dock, or when the music has ended, both play the song at once. With **Repeat one** on, press next to get to the queue. The queue takes up to 200 songs.

Queued songs play in the queue's own order, also with shuffle on, and each from its beginning. Then the album, artist or shuffled music goes on where it was. **Repeat all** does not repeat them. **Previous track** goes back to them too, and one you go back from returns to the front of the queue. When the queue is full, it plays after the queue instead.

**Queue** in the dock (or `Q`) shows what is playing, what is queued and the next songs after that. There you can move a queued song up or down, remove it, or **clear** the queue; **undo** brings the cleared songs back, as many as fit beside those you added since.

The queue stays when you press another song or stop the music. It does not play into an audiobook: queued songs wait until you play music again. It comes back when you reload the page. A queued song that only a linked library has is added to yours when its turn comes. While that library is not connected, its songs are passed over and stay in the queue. Songs that are in no library any more leave the queue, and so do those of a torrent you remove, also when a linked library still has it. Mote says how many. A song you queue from the linked library after that stays.

### What is remembered

**play** turns shuffle off; a song you press leaves it as it is. This browser remembers whether shuffle and repeat are on.

After a reload the song you listened to stands in the dock again, paused where you left it, with its order, the songs heard before it and the queue. A playlist goes on too, as it is by then. Nothing is fetched until you press play, and headset and lock-screen buttons work only from then on. **Stop** forgets the song and keeps the queue, and so does playing an audiobook. A torrent you remove takes its songs along. This is kept in this browser only; with two tabs open, the tab that changed something last counts. When the browser's storage is full, it gives way to your library, and the player is empty after the next reload.

With shuffle or repeat on, each song that follows starts at its beginning. With both off, a song you left half way goes on from there, as it does when you press it.

Only music in your library is played this way. Songs that only a linked library has are left out until you add them, except in a playlist, where one is added to your library when its turn comes; **play** or **shuffle** on an album of a linked library adds the torrent it starts with. Audiobooks, other sound files and files a plugin has claimed are never shuffled or repeated.

The previous and next buttons of a [remote](remotes.md), a headset or a keyboard, and of a plugin that controls the player, follow the same order. The order is covered by tests, and the buttons, keys and layout have been checked in headless Chrome; headset and lock-screen buttons, a phone and a remote have not been tried.

## Audiobooks

A book plays in the dock as one recording, whatever the number of files: one length, one seek bar, one place. It resumes a little earlier the longer you were away. Each book keeps its own speed (0.75 to 3 times).

- **chapters** come from file names or the chapter marks inside an `.m4b`.
- The moon is a sleep timer. When it stops the book, the dock offers the way back to where you last touched a control; so does a jump of more than a minute.
- **read**, when you have the book as an ebook too, pauses the recording and opens the page you are at, as near as Mote can tell. See [Read and listen](books.md#read-and-listen). In the full-screen player, **this is the place** tells Mote that the page you last read is what plays now.
- It can play while the ebook is open, with the pages turning along where Mote knows the place well enough, and sentence by sentence where the book itself says which words are spoken when. See [Read and listen](books.md#read-and-listen).
- The end of a book offers the next one of its series.
- **F** opens the full-screen player. `Esc`, `F` or Back leaves it.

Two devices playing the same book at once overwrite each other's place. Lock-screen and headset buttons have not been tried.

## Keyboard shortcuts

Shortcuts do nothing while you type in a field, except `Esc`.

| Where | Key | What it does |
| --- | --- | --- |
| Everywhere but the player and dialogs | `/` | go to the search box |
| Search | arrows | from the box to the cards, and among them |
| Search | `Enter` | in the box: search, then go to the first card. On a card: play its best copy |
| Search | `Tab` | from the box to the filters |
| Everywhere | `Esc` | close the topmost thing: a menu, a dialog, the peers, the player, the queue in the playing view, the full-screen dock, the search, then a film that is being opened from it |
| Video player | `Space` or `K` | play or pause |
| Video player | `Left`, `Right` | back or ahead 10 seconds |
| Video player | `F` | full screen |
| Video player | `N`, `P` | the next or previous file |
| Music in the dock | `Space` or `K` | play or pause |
| Music in the dock | `Shift+Left`, `Shift+Right` | the previous or next song |
| Music in the dock | `S` | shuffle on or off |
| Music in the dock | `R` | repeat: off, all, one |
| Music in the dock | `Q` | the queue; in the playing view, open or closed |
| Music in the dock | `F` | the [playing view](#the-playing-view), and back |
| Audiobook in the dock | `Space` or `K` | play or pause |
| Audiobook in the dock | `Left`, `Right` | back or ahead 30 seconds |
| Audiobook in the dock | `Shift+Left`, `Shift+Right` | the previous or next chapter |
| Audiobook in the dock | `F` | the full-screen player, and back |
| Open [ebook](books.md) | `Right`, `Space` or `Page Down` | the next page |
| Open ebook | `Left`, `Shift+Space` or `Page Up` | the page before |
| Open ebook | `Shift+Left`, `Shift+Right` | back or ahead by a chapter |
| Open ebook | `Up` or `Enter` | show the controls |
| Open ebook | `Down` or `Esc` | put the controls away; without them, `Esc` closes the book |
| Open ebook | `Backspace` | back to where you were before a jump |
| Open ebook | `C` | the contents, and away again |
| Open ebook | `B` | set a bookmark on this page, or take it off |
| Open ebook | `/` or `Ctrl+F` | search in this book |
| Open ebook, with hits marked | `Enter`, `Shift+Enter` | the next hit, the one before |
| Open ebook | `T` | **type**, and away again |
| Open ebook | `+`, `-` | larger or smaller letters |
| Open ebook | `F` | full screen, and back |

In a book read from right to left, `Left` and `Right` change places. On a button or the video's own controls, `Space` and the arrows do what those controls do. The letters for music work on the page's buttons too, but not while a video is open: there the video's own keys count.

## Why a file may not play

The player says why in plain words. The usual reasons:

- **This browser cannot play the format.** Browsers play MP4 (H.264), WebM, MP3, AAC, FLAC and Ogg; many `.mkv` files play in Chrome and Edge. Others (some HEVC, AVI, WMV video) do not. Download the file and play it with another program.
- **No peers.** Without the bridge, most torrents have none: see [Troubleshooting](troubleshooting.md#no-peers).
- **The bridge stopped the torrent with an error.** A full disk or a folder it may not write to is named; free space, then play it again.
- **The bridge has too many files open at once.** Close another player or tab.
- **The bridge is not fetching this file (paused).** Resume it under **fetching now** on the bridge's page.
- **The bridge did not answer.** Check that it runs.
