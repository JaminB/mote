# Playing

Press play on a file, a film, an episode, a song or a book. Video opens in the player over the page; audio plays in the bar at the bottom (the dock), so you can keep browsing.

## The loader

Nothing plays until each step is done. The loader lists them in order, with what is happening now:

| Step | What it means |
| --- | --- |
| finding peers | looking for peers that have the file. With the bridge it names what it uses: tcp and dht, and public trackers when the torrent has some. "still looking" after 25 s; a warning at 60 s (25 s without the bridge). When [stream health](#stream-health) scored the torrent 49 or less, after 8 s it says how few share it: "few people share this: 3". |
| from the cache, from the kept file | the whole file is already on the bridge's disk: no peers needed. |
| getting file details | the file list and sizes are arriving from a peer. |
| buffering video | a few seconds are fetched ahead of where playback starts. It shows the speed and peers, "waiting for peers", or "waiting for one piece" when the bridge has waited 12 s on one piece while other data still arrives. |
| loading file | an image or a text file is being fetched. |
| checking audio | whether this browser can decode the sound. |
| preparing audio, converting audio | the sound is being converted (see [Audio the browser cannot play](#audio-the-browser-cannot-play)). |

After a seek the same list shows "buffering at" the new place. A close button stops it at any step.

## Stream health

With the bridge, Mote shows how well a torrent would stream: a score from 0 to 100, from how many share it by the public trackers' own counts, what this connection has managed, and how fast the bridge fetched it before. It is a forecast, never a promise: a torrent few people share may still play, slowly.

A small glyph of four bars says it on every tile not on this device, at the right end of the line under the picture, and beside each version of a film and each search result with its number:

| Bars | Words | Score |
| --- | --- | --- |
| 4 | streams well | 75 to 100 |
| 3 | should stream | 50 to 74 |
| 2, amber | may buffer | 25 to 49 |
| 1, red | unlikely to stream | 1 to 24 |
| none, a red dash | nobody is sharing it | 0 |

The bars breathe while the bridge is asked, and fade when the answer is hours old. Nothing is drawn for a private torrent (never asked about), for one with no answer yet, or for one on this device (it keeps its **cached** or **kept** mark). Nothing is asked either about a torrent that names a tracker outside Mote's built-in list (it may be private): its page says "stream health: not checked, it names trackers of its own (it may be private)". Only the tiles on screen are asked about. A plugin's search results show the glyph only when the plugin holds the **health** permission.

An item's page has a line such as **stream health 82 · streams well · 140 sharing · checked 2 min ago**. Press it to see why: each reason in a sentence, then the numbers behind them (sharing, downloading, the trackers that answered, this connection, what the file needs). **check again** asks the trackers again and also the peer network (DHT) for 2 seconds. When the forecast is poor and incoming connections are off, the sheet links to that setting.

Without the bridge the line says "stream health needs the bridge" and no glyph is shown. Turn it off with **stream health** on the bridge's page ([The bridge](bridge.md#settings)); what it tells trackers is in [Privacy](privacy.md#the-bridge).

A plugin can ask for the same score only with the **health** permission, which the install dialog names, and only about torrents it listed itself or, when it may also see your library, your library's items; it never learns your connection's speed. See [Privacy](privacy.md#plugins) and, for plugin authors, [PLUGINS.md](../PLUGINS.md).

## The player

The video player has play and pause, a seek bar, volume, the previous and next file of the torrent, share, download, and full screen. When a film in parts or an episode ends, the next part or episode plays after a 10 second count; any key or press stops the count. The next film of a collection is only offered.

Playback resumes where you stopped, a little earlier, from **continue** on the home page or the item's page.

## Subtitles

Subtitle files (`.srt`, `.vtt`) beside a video in the same torrent are added to the player; the first one is on. Choose another, or none, from the player's own subtitle menu. Only UTF-8 files read correctly, and their positions and styles are not kept.

A plugin can add subtitles too: the Subtitles plugin in this repository finds them for the video that is playing.

## Audio the browser cannot play

Browsers cannot decode AC3, E-AC3, DTS or TrueHD sound, common in `.mkv` files. Before a video starts, Mote checks whether its sound decodes. If not, the loader shows **preparing audio**: the sound is converted on this device by a converter that runs in the page (ffmpeg, about 32 MB, loaded the first time it is needed and then kept). The video itself is never converted.

- For a Matroska file it reads the file's index and converts pieces around where you are; other files are first copied whole into the browser's temporary storage, so they start only once fully fetched.
- Only the first audio track, mixed down to stereo.
- **fix audio** in the player does the same on request; skip it to play without sound.
- It needs a secure page (https or `localhost`): not on a plain http address.

In the dock the same converter plays audio the browser cannot (WMA, APE, WavPack and similar) without asking.

## Audiobooks

A book plays in the dock as one recording, whatever the number of files: one length, one seek bar, one place. It resumes a little earlier the longer you were away. Each book keeps its own speed (0.75 to 3 times).

- **chapters** come from file names or the chapter marks inside an `.m4b`.
- The moon is a sleep timer. When it stops the book, the dock offers the way back to where you last touched a control; so does a jump of more than a minute.
- The end of a book offers the next one of its series.
- **F** opens the full-screen player.

Two devices playing the same book at once overwrite each other's place. Lock-screen and headset buttons have not been tried.

## Keyboard shortcuts

Shortcuts do nothing while you type in a field, except `Esc`.

| Where | Key | What it does |
| --- | --- | --- |
| Everywhere but the player and dialogs | `/` | go to the search box |
| Everywhere | `Esc` | close the topmost thing: a menu, a dialog, the player, then the full-screen dock |
| Video player | `Space` or `K` | play or pause |
| Video player | `Left`, `Right` | back or ahead 10 seconds |
| Video player | `F` | full screen |
| Video player | `N`, `P` | the next or previous file |
| Audiobook in the dock | `Space` or `K` | play or pause |
| Audiobook in the dock | `Left`, `Right` | back or ahead 30 seconds |
| Audiobook in the dock | `Shift+Left`, `Shift+Right` | the previous or next chapter |
| Audiobook in the dock | `F` | the full-screen player, and back |

On a button or the video's own controls, `Space` and the arrows do what those controls do.

## Why a file may not play

The player says why in plain words. The usual reasons:

- **This browser cannot play the format.** Browsers play MP4 (H.264), WebM, MP3, AAC, FLAC and Ogg; many `.mkv` files play in Chrome and Edge. Others (some HEVC, AVI, WMV video) do not. Download the file and play it with another program.
- **No peers.** Without the bridge, most torrents have none: see [Troubleshooting](troubleshooting.md#no-peers).
- **The bridge stopped the torrent with an error.** A full disk or a folder it may not write to is named; free space, then play it again.
- **The bridge has too many files open at once.** Close another player or tab.
- **The bridge is not fetching this file (paused).** Resume it under **fetching now** on the bridge's page.
- **The bridge did not answer.** Check that it runs.
