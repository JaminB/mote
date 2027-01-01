# Streaming between your Motes

When two of your computers run the bridge on the same home network (or over Tailscale), one can play a torrent from what the other already downloaded, instead of fetching all of it from strangers. This page says what each side does and what each learns. To set it up, start with [Connect your devices](connect.md).

## On the computer that has the files

To let another of your bridges play from this one, [link it](devices.md#link-a-device): **play from each other** is ticked there, and works in both directions with bridge 0.11. With an older bridge, or for one you linked before, open **devices**, press **change** on its row and turn on **Play from each other**. No bridge can play from this one before you did one of the two.

With bridge 0.10 on both, a code does this in one step, also over Tailscale: see [A code that may also play from here](devices.md#a-code-that-may-also-play-from-here).

While it is ticked and sharing is on, that bridge can ask which pieces of a torrent this computer holds and fetch those pieces, each one whole and checked against the torrent before it is sent. It never gets a private torrent, a link's guest never gets anything this way, and this bridge never starts, fetches or announces anything for it. Untick the box to stop it at its next request.

## On the computer that plays

From bridge 0.11.4 on, playing from your other Motes is on, unless Motes were linked here before that update: then it stays as it was. Before 0.11.4 it is off until you turn it on. The switch is **Play from each other** on this Mote's row under **devices** (press **change**); turn it off to stop at once. Below the switch the bridge says how much came from your other Motes since it started. It needs bridge 0.9 or newer. A 0.9 bridge can do it on Windows and Linux only and says so on macOS and Android; from 0.10 on it works on every system.

When you play a torrent, change how it is kept, or resume it, the bridge asks each bridge that lets it play from there, and whose list names that torrent, which pieces it holds. Nothing waits for the answer: the torrent starts from its peers as usual, and your other Mote joins them, as one more, as soon as it says it holds pieces, also in the middle of a film. (A 0.9 bridge asks first, and a start may wait up to 3 seconds for it.) From then on each piece is asked of whoever is likely to bring it soonest, so a Mote on your home network usually gives most of them, and one on a slow line only what it can bring in time. The torrent is still announced to its trackers and the DHT.

A torrent with pieces over 64 MiB (or with more pieces than the player can take from another Mote) is not played from one: the film's page says that it is too big, and it plays from peers. With a bridge from before 0.11.3 on either side the limit is 16 MiB. Pieces over 16 MiB also need a fast enough connection between the two: about 1.1 MiB a second for 64 MiB, half of that for 32 MiB. When it turns out too slow, the page says the same, and until the bridge starts again only torrents with smaller pieces are played from that Mote. That takes a bridge from 0.11.2 to be said.

If your other Mote is switched off, goes out of reach or is no longer allowed in the middle of a film, the film plays on from its peers. A piece it was asked for and does not send in time (6 seconds for most torrents, longer for torrents with very large pieces) is fetched from the peers instead, and that Mote is not asked for pieces again until it answers; after four such failures in a row it is not asked again until the bridge restarts. A Mote that says it is busy is asked again after a second or two and is not set aside for it. A Mote that cannot be reached is asked for its list again only after 1, then 5, then 15 minutes; one that gave pieces and then went quiet (asleep, or its Wi-Fi gone for a moment) is asked again at your next play, at most once a minute, and is then back for everything it holds.

If it refuses a film it gave parts of before, the film's page says why: it "has not downloaded this one" when what it had downloaded of it is gone, or it "shares its list with this device but does not let it play from it" when it stopped letting this device play from it. The bridge looks at that Mote's list to tell the two apart, so this can take up to a minute.

Nothing it sends is trusted: every piece is checked against the torrent before it is used, and checked again before it is written. Pieces from your other Mote count against the **download** limit like any other.

While a Mote gives pieces of what you play, the player says so where it names peers: **from Desk**, or **from Desk and 3 peers** (Desk being that bridge's name), and the same on the torrent's page, in the audio dock and in **fetching now**; the line under the player says how much was read **from Desk and peers**. It says so while that Mote's pieces keep arriving, and for 10 seconds after the last one: a Mote that holds only the first half of a file gives nothing once you play past it, and then the player looks for peers and warns as it would without it. When the page cannot tell which of your Motes it is (it knows only from the lists it has read, and more than one may lend that torrent), it says **from your other Mote**; when it cannot read a Mote's list, it does not name that Mote. Your other Mote is never counted among the peers.

### The mark in the player

While one of your other Motes holds pieces of the video, picture or text you open, the player shows a small diamond with that Mote's name:

| The diamond | What it means |
| --- | --- |
| filled | that Mote is sending pieces now. |
| hollow | that Mote holds part of this and is not sending now. |
| not there | none of your other Motes holds any of it, the file is whole on this device, or **play from each other** is off. |

The mark is about the whole torrent, since that is what the bridge counts: when the file you play is only partly on this device and another file of the same torrent is fetched too, **filled** may mean that other file. A file that is whole on this device needs nobody and gets no mark.

It is in the loader's first line while the video loads, and after the title's details once it plays. When the player fills the window its top line is hidden, so the mark lies over the top left corner of the picture instead: for 4 seconds when playback starts with a Mote sending, while the video is paused, and when a Mote starts to send again after 5 minutes of nothing. It cannot be shown in the browser's own full screen.

A name longer than 16 characters is cut; point at the mark to read all of it. When the page cannot tell which Mote it is, or two of them lend the same torrent, the mark says **your other Mote**. While a video plays the diamond stays filled for 60 seconds after the last piece, because a video that is well ahead fetches in bursts, and the mark goes away 30 seconds after the last Mote lets go of the torrent. A library you opened from a share link never gets a mark: it is only a list, and its titles are fetched from the swarm.

### Stream health and your Motes

**Stream health** (the bars on a tile, see [Playing](playing.md#stream-health)) is about strangers only: what your other Motes lend never counts toward it, so a torrent only your Mote has may read **nobody is sharing it** and still play from there. Its why-sheet then says so in one more sentence, naming the Mote when only one lends it, from the lists the page already read.

It never asks for a private torrent. Turned off, the bridge stops using your other Motes at once and asks them nothing more. When you remove a bridge from this one's devices, nothing more is sent to it from that moment (a request already on its way may still be answered).

## Download on another Mote

With bridge 0.11 on both, one of your other Motes can download something for you, on its own computer. Its owner allows it once, on that computer: **devices**, **change** on this device's row, **Download on each other** or **Let it download here** (see [Download for another Mote](bridge.md#download-for-another-mote)). Until then nothing of it is shown here.

- **download on Desk** (Desk being that Mote's name) stands beside **warm** and **keep** on a film's, season's, album's or audiobook's page, and in the choice on a tile. With several Motes the page says **download on…** and opens them.
- One press is all. It starts on that computer at once, unless its owner wants to be asked each time; the line says which.
- The line then says how far it is, or why it did not start. **take back** ends it. One episode or track of something larger that you asked for has no **take back** of its own: its line leads to that Mote's page. What was asked is also listed under **asked there** on that Mote's own page, from **open library** on its row.
- A season in many torrents goes in many requests, and a Mote takes 30 new ones a minute and 64 at once. The page then says **30 of 33 asked** and sends the rest by itself while it is open.
- Nothing is downloaded here. Once it is there, that Mote's list shows it.
- Desk downloads over its own connection. A VPN or a proxy of this device does not cover it, and the page says so. If a VPN keeps your devices apart at home, see [VPNs and your home network](vpn.md).

A private torrent cannot be asked for. A Mote you only have a link to cannot be asked.

## Keep in sync

With bridge 0.11.3 on both, two of your Motes can keep one library: what you add, remove and watch, your places in films and books, and your playlists. Open **devices** on each of the two computers, press **change** on the other one's row and turn on **Keep in sync**. Nothing is sent until both are on. It can be changed only on the computer Mote runs on.

- Two Motes that allowed each other on the home network may have two rows at first. Once **devices** has been open for a moment while both run, they are one row, with the switch on if it was on in one of the two.
- The first time, both libraries are put together. Nothing is taken away by that.
- After that a change is on the other one within about a minute while both run, else once they see each other again. Under the tick Mote says when both were last in sync and how many changes wait.
- **Files are not sent.** A film that comes from the other library plays as any other does. See above for playing it from the other Mote.
- **What you remove goes there too, but only the entry**, without a question and however much it is. No file is ever deleted by it.
- **Put back**: what the other Mote removed here is kept for 30 days. The line under its tick says how many, and **put back** brings them back with what you watched and your places, on the other Mote too. Soon after such a removal, a message such as **Desk removed 2 things** also shows wherever you are in Mote, with **put back** in it on the computer Mote runs on. The line stays when you untick the device. Removing the device ends it, so put back first.
- Something that was removed there and is added again there comes back here as it was, with your own name for it and what you watched, for the same 30 days.
- If one of the two loses its library, it gets it back from the other, without the names, covers and tags you chose there.
- When both changed the same thing, the later change stays. A computer whose clock is wrong does not win by that.
- What is not sent: names you gave by hand, chosen covers, tags, what came from a network beside torrents, plugins, and every setting.
- **Private torrents** stay out of it, unless that Mote can see them in your list anyway. The line under the tick says how many stay here.

Untick it on either of the two, or remove the device, and it ends at once. Both libraries stay as they are.

With somebody else’s Mote, think first: both of you then get everything of the other’s library, also what comes from a third Mote that one of you keeps in sync with.

This has been run only in tests on one computer, not yet between two real ones.

## When you turn something off

Turn off a switch for another Mote, remove it or stop sharing, and that Mote is told at once. Under **devices** on your side a message says **Laptop was told**, or that it did not answer and hears it when it is back.

On the other one a card says what ended, such as **Laptop turned off sync with Desk**. **ok** closes it; **turn it off here too** does the same on that side. Nothing else changes there. What ended while it was off is one line on top of its **devices** page, until you press **ok**.

Both need bridge 0.11.4, and must have allowed each other. Otherwise the other one learns it the next time it asks, as before. This has been run only in tests, not yet between two real Motes.

## What the other Mote learns

The bridge that lends learns which of its torrents you play, change or resume, when, and which pieces you fetch from it. It learns nothing else: not what you watch from the swarm, not your library, unless you both turned on [Keep in sync](#keep-in-sync).

## What the swarm can see

Nothing of your other Mote. This bridge hands its pieces to its own BitTorrent program inside itself, without a connection or an address, and that program tells no other peer about them. This computer itself is a peer in the torrent's swarm as always.

A 0.9 bridge used a connection on the computer itself, so there a stranger in that torrent's swarm may learn `127.0.0.1` and a port number that stays the same until the bridge restarts: not your computer's address, but a sign that a Mote is there.

## On the network

The requests go over plain HTTP on your home network or Tailscale, to the address you paired with, never to the internet. The contents are sealed with the pair's own key, so someone who sees the traffic sees that two computers exchange pieces, their numbers and sizes and the timing, but not which torrent.

## Not supported yet

This has been tested only inside the bridge's own tests, on one computer. It has never been run between two real bridges, on a real network or over Tailscale. Going back to a 0.8 bridge: see [Going back to an older bridge](troubleshooting.md#going-back-to-an-older-bridge).
