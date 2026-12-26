# Troubleshooting

Start with what the player or the torrent's page says: its words name the step that is stuck. Then find that case here.

## No peers

The loader stays on **finding peers**, or says "No WebRTC peers yet" or "No peers yet".

- **Without the bridge**, only WebRTC peers can be reached, and most swarms have none. Get the bridge: see [The bridge](bridge.md#get-it).
- **With the bridge**, a swarm found only through the DHT can take a minute; the loader says "still looking" meanwhile. If it never finds anyone, the torrent may have no one sharing it now. Check that **dht** is on, on the bridge's page.
- Offline, the page says "No network connection". The library still works, and the bridge still plays what it has on disk.

## Buffering

The loader stays on **buffering video**, or a playing video stops to buffer.

- Look at the speed and the peers it shows. A few slow peers cannot keep up with a large video; with the bridge, **warm** the file on the torrent's page so it is fetched whole before you watch.
- "waiting for one piece": playback needs a piece that is slow to come, although other data arrives. The bridge already asks several peers for that piece at once (up to version 0.8.0, one peer at a time). With large pieces it can still take half a minute. If it stays, few peers have that piece: wait, or **warm** the file and watch later. While a peer is sending that piece, the bridge's log says so in a line that starts with `Held:`, at most once a minute for each torrent.
- "No data for a while": peers stopped sending. Wait, or try again later.
- Check the bridge's **download** limit and **peers per torrent** on its page.

## "Peers found, but none has sent the file details yet"

A magnet link carries no file list: it comes from peers. Wait a little; if it stays, the peers may be leaving. A `.torrent` file carries its own list and skips this step.

## The bridge is not found

The header says `webrtc` although the bridge runs.

1. Check that the bridge runs: its window is open, or (installed) it started at login. Run it again: a second start opens the running bridge's pairing link.
2. Open that link in the browser you use Mote in. Each browser profile pairs once.
3. If you pressed **new pairing**, every browser has to pair again from the new link.
4. The bridge only answers the site it was built for (by default `https://jaminb.github.io/mote/`). A copy of the page on another address needs a bridge started with `--site` for that address.
5. On a phone or another computer, the bridge is not reachable: it listens on `127.0.0.1` only, unless you use **lan mode** with a copy of the page served on your network (see [The bridge](bridge.md#network)).

## Firewall prompts

On Windows the firewall may ask once whether to allow the bridge. It asks again for each place the program runs from, which is why the bridge installs itself to one place and runs from there. Allow it for private networks.

Another prompt is likely when you first turn on **incoming connections**, sharing your list with other bridges, or **lan mode**, since those listen on your network (not yet seen in a test). A refused prompt leaves the feature on but unreachable, and the bridge cannot tell.

## A phone remote does not connect

The phone and the TV must be able to reach each other directly, and Mote must be open on the TV. [When it will not connect](remotes.md#when-it-will-not-connect) lists what the phone says and what to do.

## A file will not play

See [Why a file may not play](playing.md#why-a-file-may-not-play). For a video without sound, see [Audio the browser cannot play](playing.md#audio-the-browser-cannot-play).

## The bridge says its disk is full

Free some space on the disk that holds the cache, then play the file again. To keep the bridge from filling it, lower **cache limit** on the bridge's page; kept files never count toward it, so delete kept files you no longer need from **files**, then **on disk**.

## Going back to an older bridge

An installed bridge never replaces itself with an older version: an older one you run finds the installed one newer and starts that instead. To go back:

> [!WARNING]
> A 0.7 bridge cannot read a 0.8.0 settings file that holds **public tracker list** off, **incoming connections** on or an **incoming port**, and a 0.8.0 or older bridge cannot read one that holds **stream health** off. It then sets the whole file aside and starts with every setting at its default, not only the one it could not read: **send to peers** is on again, the **download** and **upload** limits are gone, **lan mode** is off, **plugin requests** and **find devices** are on, **dht**, **local peer discovery**, **peers per torrent** and **start at login** are back to their defaults, and the **cache limit** is 20 GB again, so cached data above that is deleted (kept files never are).

1. On the bridge's page, set **stream health** on, **public tracker list** on, **incoming connections** off and **incoming port** empty, and save. The file then holds nothing a 0.7 bridge cannot read, and your other settings carry over.
2. Quit the bridge (**quit the bridge** on its page).
3. Run the 0.8.0 program with `--uninstall` (see [Uninstalling](bridge.md#uninstalling)).
4. Run the older release without flags. It installs itself. (Any flag but `--no-open` would make it run where it is instead.)
5. Open the bridge's page and check the settings are as you left them.

From a 0.9 bridge to 0.8 the same holds for streaming from your other Motes: a 0.8 bridge sets aside a settings file in which the setting `fromMotes` was turned on (see [Streaming between your Motes](motes.md)). Turn it off first: untick **play from your other Motes** in the bridge's settings.

Or run the older one with `--no-install`: it runs from where it is and leaves the installed one in place (which still starts at the next login while **start at login** is on). A 0.5 bridge refuses a settings file that holds **start at login** in the same way.

None of this has been run by hand.

## The log

The bridge's log is `bridge.log` in its library-and-settings folder: `%LOCALAPPDATA%\Mote\bridge.log` on Windows, `~/Library/Application Support/Mote/bridge.log` on macOS, `~/.local/share/mote/bridge.log` on Linux. The bridge's page shows the folder under **on disk**.

It says what the bridge did at start-up (its version, settings and peer limit), each torrent's errors, and a line on peers every few minutes. **Read it before you share it**: it leaves out tokens, keys and peers' addresses, but not every file name. See [The bridge](bridge.md#the-log).

## Still stuck

Open an issue at [github.com/JaminB/mote/issues](https://github.com/JaminB/mote/issues) with what you did, what the page said, your system, the bridge's version, and the part of the log around it (read first).
