# Troubleshooting

Start with what the player or the torrent's page says: its words name the step that is stuck. Then find that case here.

## No peers

The loader stays on **finding peers**, or says "No WebRTC peers yet" or "No peers yet".

- **Without the bridge**, only WebRTC peers can be reached, and most swarms have none. Get the bridge: see [The bridge](bridge.md#get-it).
- **With the bridge**, a swarm found only through the DHT can take a minute; the loader says "still looking" meanwhile. If it never finds anyone, the torrent may have no one sharing it now. Check that **dht** is on, under **settings**, then **network**.
- Offline, the page says "No network connection". The library still works, and the bridge still plays what it has on disk.

## Buffering

The loader stays on **buffering video**, or a playing video stops to buffer.

- Look at the speed and the peers it shows. A few slow peers cannot keep up with a large video; with the bridge, press **warm** on the film's or season's page so it is fetched whole before you watch.
- "waiting for one piece": playback needs a piece that is slow to come, although other data arrives. From version 0.9.2 the bridge asks several peers for that piece at once. With large pieces it can still take half a minute. If it stays, few peers have that piece: wait, or press **warm** and watch later. Once that piece has been asked for, the bridge's log says so in a line that starts with `Held:`, at most once a minute for each torrent.
- "No data for a while": peers stopped sending. Wait, or try again later.
- Check the bridge's **download** limit and **peers per torrent** on its page.

## "Peers found, but none has sent the file details yet"

A magnet link carries no file list: it comes from peers. Wait a little; if it stays, the peers may be leaving. A `.torrent` file carries its own list and skips this step.

## The bridge is not found

The header says `looking…` or `webrtc` although the bridge runs.

`looking…` means this browser is paired and the bridge has not answered yet. A busy disk can hold its first answer back. Mote keeps looking and switches to the bridge by itself, without a reload. It waits while something plays or downloads in the page, also while a player is only paused, while a field you are in holds text, and while a dialog is open: close them, and it switches. A film or song whose file list has not come yet does not hold it back: it is opened again through the bridge. One opened from a `.torrent` file does, and so does a download you asked for: close the player or reload the page. A scanned link that waits for the bridge can stay open: it goes on by itself.

1. Check that the bridge runs: its window is open, or (installed) it started at login. Run it again: a second start opens the running bridge's pairing link. If the program is gone, [Windows may have removed it](#windows-removed-the-bridge).
2. Open that link in the browser you use Mote in. Each browser profile pairs once. If the page says that no bridge answers at this link, the link is an old one or that bridge is not running: start the bridge program again, and it opens the right one. If it asks whether to connect to another bridge, press **connect** when the link comes from your own bridge.
   With bridge 0.10.2 on Windows or Linux you can press **connect to the bridge on this computer** instead. If it finds nothing although the bridge runs, use the link. Reasons can be:
   - The bridge is older than 0.10.2. Update it under **settings**, then **bridge**, in a browser that is already connected, or install it again.
   - The browser does not let mote.watch reach programs on this device. The page says so when it can tell: allow it in the site's settings, left of the address.
   - The bridge has not shown its notice yet, or **browsers on this computer** is off under **settings**, then **network**.
   - Other programs have all three of its ports, for example the bridges of other users of this computer. The same switch then says so and has **try again**.
   - The bridge runs as administrator or root, or a web shield or proxy of the system stands between.
3. If you pressed **new pairing**, every browser has to pair again from the new link. The bridge opens that link on its own computer, except while [browsers there connect by themselves](bridge.md#browsers-that-connect-by-themselves). If none opened, start the bridge program again there: that opens it.
4. The bridge only answers the site it was built for: `https://mote.watch/` (from 0.10.1 on) and Mote's first address, `https://jaminb.github.io/mote/`. A browser keeps the two apart: open the bridge's pairing link once at the address you want to use. A copy of the page on another address needs a bridge started with `--site` for that address.
5. On a phone or another computer, the bridge is not reachable: it listens on `127.0.0.1` only, unless you use **lan mode** with a copy of the page served on your network (see [The bridge](bridge.md#network)).

## Windows removed the bridge

Microsoft Defender has taken the Windows bridge (seen with 0.10.1, in December 2026) for a trojan, "Trojan:Win32/Bearfoos.A!ml", and removed it together with its start-at-login entry. The bridge is then gone without a word from Mote, which cannot see why. To find out, open **Windows Security**, then **Protection history**.

We believe this is a mistake: the name ends in "ml", which stands for a rule made by machine learning, and the file is the one GitHub built from Mote's public source. We cannot prove it to you.

- Your library and settings are in another folder, `%LOCALAPPDATA%\Mote`, and are not part of the program.
- Do not turn Defender off for Mote. Let Windows update its protection first (**Windows Security**, **Virus & threat protection**, **Protection updates**): a scan of the same file with newer definitions found nothing.
- Or wait for a newer bridge. Mote works without one meanwhile, with WebRTC peers only.
- Before you use the file again, compare its SHA-256 with the one in `SHA256SUMS` on the [release page](https://github.com/JaminB/mote/releases). In PowerShell: `Get-FileHash .\mote-bridge-windows-x64.exe`. If they match, the file is ours and unchanged. That does not show that it is harmless.

## The page stays empty, or the bridge does not answer

- **"Mote could not load all of its files"** or **"Mote has not started yet".** Press **load again**. A network that changes while the page loads, as when a VPN goes on or off, can cause it. After a file failed, the page may have loaded itself again already.
- **Mote open in many windows.** A browser opens only six connections to the bridge for all of them together. Each window in sight uses one all the time; tabs out of sight use none unless they play, save a file or serve a phone as its remote. A tab from which the browser downloads a file keeps one until the bridge has the whole file, or got nothing new of it for 10 minutes. With six or more windows side by side, new ones say that the bridge did not answer, or "Looking for the bridge… Close other Mote tabs if this stays": close some.

## Firewall prompts

On Windows the firewall may ask once whether to allow the bridge. It asks again for each place the program runs from, which is why the bridge installs itself to one place and runs from there. Allow it for private networks.

Another prompt is likely when you first turn on **incoming connections**, sharing your library with other Motes, or **lan mode**, since those listen on your network (not yet seen in a test). A refused prompt leaves the feature on but unreachable, and the bridge cannot tell.

## A phone remote does not connect

The phone and the TV must be able to reach each other directly, and Mote must be open on the TV. [When it will not connect](remotes.md#when-it-will-not-connect) lists what the phone and the TV say and what to do.

## VPNs, kill switches and Tailscale

Remotes, links between bridges and bridges nearby all need your devices to reach each other directly. A VPN on either one can prevent that. Mote cannot see whether one does, so it only says that it may be the reason. A bridge from 0.10.1 on says on the **devices** page, under **change** on this Mote's row, when a VPN seems to be on. It says so only while sharing is on and the VPN carries the computer's traffic: with split tunneling, or with sharing off, a VPN can be on without a note.

- **A VPN hides the computer's home address from the browser.** While a VPN carries all traffic, the browser may offer a phone only the VPN's own addresses, which nothing at home can reach. Seen in Chrome on one Windows computer, with the kill switch on and off. A remote then connects only if the computer can reach the phone first. With bridge 0.10, [phones find this Mote](remotes.md#phones-find-this-mote) can tell both their home address; whether that is enough depends on the VPN, and it was not tried with one.
- **Your linked Motes go beside the VPN at home** (bridge 0.11.2, on Windows, macOS and Linux). When no connection to a Mote that let this one in comes about the usual way, your bridge tries once more straight from this computer's network card, cable or Wi-Fi. There is nothing to set up. Only the connection to that Mote's own home address goes so, also for what you play from there: never one to other peers, a tracker or a network, a plugin's request or the lookup of a name. Your VPN program, routes and firewall stay as they are, so a VPN program that blocks your home network still blocks this. A Mote you connected with a link that shows the list only is asked the usual way alone. On Android an app may go beside a VPN only if the VPN app allows it, so Mote does not try there: let the VPN app leave Mote out, or allow local devices in it. Tried with one VPN program on Windows: it blocked this too while local devices were not allowed in it, and with them allowed the usual way worked. So allow local devices (LAN) in your VPN program first: [VPNs and your home network](vpn.md) says where, app by app.
- **"Your VPN may block devices at home."** The page says this where a linked Mote is not reached while this device has a VPN on. It is a guess: that Mote may also be off. Allow local devices (LAN) in the VPN app, on both devices: see [VPNs and your home network](vpn.md).
- **Let the VPN use your home network.** Many VPN apps have a setting for it, often called "allow LAN" or "local network". Without it nothing at home may reach the computer. [VPNs and your home network](vpn.md) has the steps for the common VPN apps.
- **A link or code made while a VPN was on.** Bridge 0.10.0 and older could put the VPN's own address into it, which only devices on the same VPN can reach, if the VPN lets them. Newer bridges name your home network's address first; if a VPN is the only network the computer is on, a link can only hold the VPN's address, and Mote asks you first. This Mote's row shows the VPN's address below it. If the VPN is your own and your devices use it away from home, tick **also in links** under **a link that only shows this library**: links then hold that address too, unless the computer has a Tailscale address, which works from anywhere already. A code that lets a device play from here holds it without the tick. Make a new link or code after the update; the VPN can stay on. A bridge that was already connected keeps the address it has.
- **Visible to bridges on the VPN.** With bridge 0.10.0, making the computer findable while a VPN was on made it visible on the VPN's network. This Mote's row says so from 0.10.1 on; turning **Your home network can find this Mote** off ends it for every network the computer is on then, and turning it on afterwards counts for the network it is on then: the home network, if there is one.
- **Not found at home any more.** From bridge 0.11.4 a network that is kept is known by its router too. After a new router, or while a VPN hides the router, this computer is silent there. Open **devices**, press **change** on this Mote's row, and turn on **Your home network can find this Mote**.
- **A kill switch** stops traffic that does not go through the VPN. It can also stop Tailscale, which then shows as offline or signed out. If your VPN has split tunneling, let Tailscale's programs bypass the VPN, then sign in to Tailscale again. That may not be enough, see the next point.
- **A VPN and Tailscale together.** On one Windows computer Tailscale did not connect while a VPN using OpenVPN was on, even with Tailscale's service left out of the VPN; with the VPN off it did. At home, use the Wi-Fi: a phone on the same network reached that computer with the VPN on. Away from home, turn the VPN off to use Tailscale. A bridge gives out a Tailscale address only while Tailscale's network adapter has one. It cannot see whether Tailscale works, so an address left from before may still be in a link.
- **Tailscale** must be on and signed in on both devices. It helps links between bridges: a link holds the computer's Tailscale address too, if it had one when the link was made. Bridges nearby are never found over it.

To find out whether the VPN is the reason, you can turn it off on both devices for a minute and try again, after reading this:

> [!WARNING]
> While a VPN is off, sites and torrent peers see your home address. To try a remote, which does not need the bridge, quit the bridge first (**quit the bridge** on its page), and turn the VPN on again before you start it. Links between bridges and Tailscale can only be tried with the bridge running: it may then contact trackers and peers from your home address, also with your downloads paused. If you do not want that, leave the VPN on and look for its "allow LAN" setting instead.

### Reaching this Mote from away

Mote opens nothing to the internet, so from another network your devices reach each other only over [Tailscale](https://tailscale.com/docs/how-to/quickstart). **what to do**, under **Reach this Mote when I’m away from home** in **settings**, then **this mote**, shows how it stands on each device and these steps:

1. **Tailscale on both devices.** On this computer: install Tailscale and sign in. On your other device: install Tailscale and sign in with the same account. Look that both show as connected in Tailscale.
2. **Keep this computer reachable.** Leave it on and awake, with the bridge running. On Windows, Tailscale disconnects when you sign out, unless [**Run unattended**](https://tailscale.com/docs/how-to/run-unattended) is on in its menu. A sign-in to Tailscale [ends after a time](https://tailscale.com/docs/features/access-control/key-expiry), 180 days by default: sign in again on that device.
3. **If one of them uses a VPN.** A VPN can block Tailscale. Tailscale says that [in most cases the two do not work together without a workaround](https://tailscale.com/docs/reference/faq/other-vpns), and that iOS and Android run only one VPN at a time. Turn the VPN off while you use Tailscale, on the computer or phone that has it, after reading the warning above. Or, if the VPN has split tunneling (a setting that lets chosen programs or addresses go around it), let Tailscale's programs and its addresses go past the VPN, then connect Tailscale again. That is not sure to help: on the Windows computer named above, Tailscale could not be reached as soon as the VPN was on, also with split tunneling set. If your Mote offers a proxy for torrents, a proxy instead of the VPN leaves Tailscale alone; the two were not tried together.
4. **Try it.** On your other device, at home and with Tailscale on: open this Mote's library once (link first), so that it learns this computer's Tailscale address. Then, on that device, join another network (a phone: turn Wi-Fi off) and open this Mote's library again: if it opens, it works. The row may already say **works** from home.

The row says **works** while the latest request of a connected Mote, or of one with your link, came over Tailscale. The bridge keeps only the latest request of each, and only since it started: once that Mote asks from home again, the row can say **not known**. Mote cannot try it from inside your home, and asks no service outside to. That this Mote reaches another one over Tailscale does not count, since it says nothing of the way back.

## A file will not play

See [Why a file may not play](playing.md#why-a-file-may-not-play). For a video without sound, see [Audio the browser cannot play](playing.md#audio-the-browser-cannot-play).

## The bridge says its disk is full

Free some space on the disk that holds the cache, then play the file again. To keep the bridge from filling it, lower **cache limit** on the bridge's page; kept files never count toward it, so delete kept files you no longer need from **files**, then **on disk**.

## Going back to an older bridge

An installed bridge never replaces itself with an older version: an older one you run finds the installed one newer and starts that instead. To go back:

> [!WARNING]
> A 0.7 bridge cannot read a 0.8.0 settings file that holds **public tracker list** off, **incoming connections** on or an **incoming port**, a 0.8.0 or older bridge cannot read one that holds **stream health** off, a bridge before 0.10 cannot read one that holds **phones find this Mote** on, and a bridge before 0.10.1 cannot read one that holds **show each other’s plugins** on. A bridge before 0.9 cannot read any settings file of bridge 0.11.4 or newer. It then sets the whole file aside and starts with every setting at its default, not only the one it could not read: **send to peers** is on again, the **download** and **upload** limits are gone, **lan mode** is off, **plugin requests** and **find devices** are on, **dht**, **local peer discovery**, **peers per torrent** and **start at login** are back to their defaults, and the **cache limit** is 20 GB again, so cached data above that is deleted (kept files never are).

1. Under **settings**, then **network**, set **stream health** on, **public tracker list** on, **incoming connections** off, **phones find this Mote** off, **show each other’s plugins** off and **incoming port** empty, and save. The file then holds nothing a 0.7 bridge cannot read, and your other settings carry over. From bridge 0.11.4 on that holds only for going back to 0.9 or newer; for an older one, note your settings and set them again there.
2. Quit the bridge (**quit the bridge** on its page).
3. Run the 0.8.0 program with `--uninstall` (see [Uninstalling](bridge.md#uninstalling)).
4. Run the older release without flags. It installs itself. (Any flag but `--no-open` would make it run where it is instead.)
5. Open **settings**, then **bridge** and **network**, and check the settings are as you left them.

From a 0.9, 0.10 or 0.11 bridge to 0.8 the same holds for streaming from your other Motes: a 0.8 bridge sets aside a settings file in which the setting `fromMotes` was turned on (see [Streaming between your Motes](motes.md)). Turn it off first: turn off **Play from each other** on this Mote's row under **devices**. A bridge before 0.10.1 does the same with a file in which **tell your other Motes your plugins** (`sharePlugins`) was turned on: untick it in the same place first.

A bridge before 0.11 cannot hold torrents to a VPN or proxy: it does not follow it, and its torrents use this computer's normal connection. A browser that had heard the setting says so at the top of the page, and still sends no plugin request itself until you update the bridge or press **use Mote without it**.

A bridge before 0.11 does not know the [stop](bridge.md#stopping-all-torrent-traffic) either: if you stopped all torrent traffic, its torrents run again as soon as it starts. Pause each file under **fetching now** first if they should not (**stop all** there is forgotten at a restart). The stop is still set when you return to 0.11.

Or run the older one with `--no-install`: it runs from where it is and leaves the installed one in place (which still starts at the next login while **start at login** is on). A 0.5 bridge refuses a settings file that holds **start at login** in the same way.

None of this has been run by hand.

## The log

The bridge's log is `bridge.log` in its library-and-settings folder: `%LOCALAPPDATA%\Mote\bridge.log` on Windows, `~/Library/Application Support/Mote/bridge.log` on macOS, `~/.local/share/mote/bridge.log` on Linux. The bridge's page shows the folder under **on disk**.

It says what the bridge did at start-up (its version, settings and peer limit), each torrent's errors, and a line on peers every few minutes. **Read it before you share it**: it leaves out tokens, keys and peers' addresses, but not every file name. See [The bridge](bridge.md#the-log).

## Still stuck

Open an issue at [github.com/JaminB/mote/issues](https://github.com/JaminB/mote/issues) with what you did, what the page said, your system, the bridge's version, and the part of the log around it (read first).
