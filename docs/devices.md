# Other devices and sharing

When you run the bridge on more than one device, each Mote can show what the others have. You share a bridge's list with a link or with a bridge nearby, and the other Mote shows it as a library beside its own. With one more switch on each side, one Mote can also play from what another has already downloaded. Everything here needs the bridge on both devices: computers, or an Android phone with the bridge in Termux. All of it is under **devices**. New to this? Start with [Connect your devices](connect.md).

> [!NOTE]
> Connecting to a shared computer, to see its list, has worked between real devices over Tailscale, and connecting both ways and playing from the other one between a Windows computer and an Android phone on one Wi-Fi. Much of this page has been tested only inside the bridge's own tests and in headless Chrome against stand-ins.

## Connect a device

One code connects another Mote, and makes a phone a remote. It needs bridge 0.11 on both computers to work in both directions.

1. Open **settings**, then **this mote**, and press **connect a device**. A code appears. It works for one device, once, for 10 minutes.
2. On the other device, scan it with the camera. Or press **copy the link**, send it to yourself, and open it in Mote there (paste it into the search box or into **open**).
3. The other device says what connecting gives, to whom and at which address, and asks once. Press **connect**.
4. The first computer says that a device used your code. Press **it is mine**. Until then your Mote asks nothing of that device. If it is not yours, press **remove**.

Both screens then say what works, or the one thing that is missing.

**Share files with it** is ticked, on both sides. Ticked, both Motes see each other's list and play what the other has downloaded, never private torrents. Untick it on the first computer, and the other device sees the list but cannot play from there; changing the tick makes a new code. Untick it on the other device, and that device gives nothing.

What the press turns on is said beside it:

- On the computer that shows the code: sharing, for the Motes you connect, and its name on this home network for 10 minutes. If you had links or connected Motes before, they could read the list again too: then the screen says so first, and nothing happens until you press **show the code**. Close the screen before anyone connected, and the code ends and sharing goes off again; if somebody is asking at that moment, the page says so, and it goes off once you denied that or it is over, while that page stays open. Sharing that you turned on in another tab meanwhile, or a link you made there, is left alone; turned off and on again there, it is not noticed. If you copied the link, both stay, so that it still works. Sharing then stays on until you turn it off.
- On the device that opens it: sharing, for the Motes you connect, if the box is ticked, and **play from your other Motes**. If connecting fails, sharing goes off again; **play from your other Motes** stays on, and the page says so.

While you connect, your computer's name shows on your home network, for 10 minutes at most. Once you have linked a device there and said that it is yours, it stays: from bridge 0.12 your home network can then find this computer whenever sharing is on. A device of somebody else does not do that. When you unlink the last of your devices that was linked there, or say that it is someone else's, it ends. Mote knows that network by its numbers and by its router, so another network with the same numbers, such as a café's, does not find it. **hide**, under **devices**, then **nearby**, ends it, and linking another device does not bring it back. Where Mote cannot read the router (on Android, beside some VPNs), nothing stays after the 10 minutes. If you made the computer visible yourself before, that stays as it was.

A phone or a browser without the bridge becomes a remote with the same code (see [Remotes](remotes.md)). An iPhone or iPad can only be a remote. On Android, the camera opens the link in the browser: to connect the Mote app instead, press **open in the Mote app** there. The app asks before it does anything, and one press connects it: its library, and the phone as the remote. The button names the Mote app, so no other app is given the code. If the Play Store opens, the app is not on the phone yet: Mote is not in the Play Store, so do not install anything from there. Get it as [The Android app](getting-started.md#the-android-app) says, then scan a new code. If nothing happens or the browser shows an error, go back, press **copy link**, and paste it in the app.

**remove** beside a device ends both directions at once.

### On the same home network, without a camera

1. Press **connect a device** on both computers. Each finds the other under "found on this network" after a few seconds, with its name and address.
2. On one, press **connect** beside the other's name. It shows four digits.
3. On the other, a card appears: "… wants to connect". Type the four digits there. The fourth is the yes; there is nothing else to press. If the other computer shows no code, press **deny**.
4. If the box was ticked there, that computer now says "linked with", the name of the first one and the four digits. On the first one a card asks for them. Look at the other screen: when it shows the same digits, press **yes, it says** with those digits. Now both can play from each other.

Until that press the other computer gets nothing from the first one, and after 10 minutes it no longer can; then only one direction is linked. You cannot say that the other computer is yours either, nor keep in step with it, before you pressed, also when it has an older bridge. If Mote was restarted before you did, link the two again. Press **no, it does not** when the other screen shows other digits or none: somebody else on the network may have answered in its place, under the same name, and what was just connected is removed again. If you asked two computers, the card shows the digits of both; say yes only to those on the other screen. **Share files with it** on that card stands as you left it when you connected; unticked, the other one only sees the list. The card comes up only in Mote on the computer itself.

One typing is enough when both computers have bridge 0.12 and sharing is on at the one that shows the digits. Otherwise the computer where you typed asks the other way round by itself and shows four digits of its own; type them on the first one. If it cannot find the other one to ask it back, it says so, with **try again**: the two are then linked one way only. On the other computer, open **devices**, then **nearby**, press **make visible for 10 minutes**, and then press **try again**.

Three wrong tries deny the request. The card never shows the digits: whoever types them has seen the other screen, which keeps a stranger on your network from passing for your computer. A phone used as a remote cannot type them.

### With an older bridge

On a computer with bridge 0.10, **connect a device** leads to **sharing** and **remotes** under **devices**, where codes for another Mote and for a phone are made one by one. It can open the code of a newer one: then it plays from there, and not the other way round. Its card for a computer nearby still shows the digits and has **allow**: press it only when they match the other screen.

## Share this bridge's list

On the computer whose list you want to see elsewhere, open **devices**, then **sharing**, and press **share this bridge’s list**. The dialog says what others will see; press **share**. Your system may ask whether the bridge may use the network: allow it on private networks.

Sharing needs this computer to have an address on a home network or on Tailscale. When there is none yet (the bridge starts at login before Wi-Fi is up), or another program has its port, sharing stays on and the bridge keeps trying by itself until it can start (bridge 0.10; before, it had to be turned on again). **sharing** then says what it waits for, such as “Sharing starts once this computer is on a network”, and **turn sharing off** takes the wish back. The bridge then answers only computers with a private address (a home network, Tailscale) that hold a link, or that you allowed. The bridge can also be started with `--share` (see [The bridge](bridge.md#start-flags)).

What other bridges then see is the list of torrents this bridge knows: their names, their file lists and their magnet links, with the trackers that can be shared. Private torrents are in the list too, by name and file list, without their private trackers. Never your library itself, what you watched, where you stopped, your edits or the files on your disk. They cannot add, change or delete anything here, and they cannot make this bridge download anything.

While sharing is on, **sharing** shows this computer's addresses, the bridges nearby you allowed, and your links. **stop sharing** turns it off: every link and every allowed bridge stops at its next request.

## Link another library

To connect a device of your own, use [connect a device](#connect-a-device). Under **devices** there are two more ways: a link that shows the list only, and **nearby**, for a computer on the same home network.

**What each gives you.** A link shares the list only: names, file lists and magnet links. Playing from what the other Mote has downloaded needs its owner's yes, in one of two ways: [a code that may also play from here](#a-code-that-may-also-play-from-here) (bridge 0.10 on both), at home or over Tailscale, or allowing yours under **nearby**, where asking works on the same home network only. Once allowed there, it goes on working over Tailscale too. A 0.9 bridge on Android or macOS cannot play from another Mote; from 0.10 on it can.

### With a link

1. On the computer that shares, under **sharing**, a link is made for you when you turn sharing on. Press **copy link**, or **qr** to show it as a code. **new link** makes another one (up to 8).
2. Open the link in Mote on the other computer, or open **devices**, then **libraries**, and paste it into **with a link**, then press **connect**. Nothing is contacted until you press it. You can give that library a name.

A link works without asking, for as long as sharing is on, until you **revoke** it. Anyone on your network who has it can see the list, so give it only to your own computers. Each link shows when it was made and when it was last used, and from which address. The link holds the sharing computer's address, and a router can hand out a new one. When the link holds both a home and a Tailscale address and Tailscale runs on both computers, the bridge (0.10) learns the new home address by itself (a link with only a Tailscale address needs none). Without Tailscale, make a new link on the sharing computer. A bridge nearby that allowed this one is looked for again by itself while **find devices** is on. None of this has been run between two computers yet.

The code is for another device that runs the bridge. Opened on a phone where no bridge runs, Mote says so: "this code is for another device". An Android phone can run the bridge (see [Get it](bridge.md#get-it)) and then open the link. To use a phone without it with that computer, make it a remote instead: on the computer, open **devices**, then **remotes** (see [Remotes](remotes.md#pair-a-phone)). A remote moves around and plays things on that computer; it does not show its library on the phone.

### Nearby

1. On the computer that shares, open **devices**, then **nearby**. The line at the top says whether others can find this computer. If it says that they cannot, press **make visible for 10 minutes**; while it is visible, the line says how long is left, with **hide**. **let my home network find it** (bridge 0.12) has no end, and counts for this network only. If sharing is off, the line says so, with **turn sharing on**; turning it on also lets the Motes and links you had before read the list again, and the line says that before you press. On a page that is not on the computer the bridge runs on, the line has no button. (Under **sharing**, "on this network" shows the same for a computer you made visible without an end.)
2. On the other computer, open **devices**, then **nearby**. Bridges that share on the same network appear after a few seconds. Press **ask** beside the one you want.
3. This computer shows four digits. On the computer that shares, a card appears over whatever is open: "… wants to connect". Type the digits there. **deny** refuses this once; **always deny** blocks that computer. (With an older bridge the card shows the digits itself: [press **allow** only when they match](#with-an-older-bridge).)
4. The asking computer opens that library.

A computer you are connected with that the search does not find is listed under **nearby** too, as "already connected", with **open** for its library.

With bridge 0.11, **share files with it** on the card is ticked: that computer can then play what this one has downloaded, and this one asks for the same in return if the other shares too. Untick it to share the list only. The card waits 10 minutes for an answer. Finding bridges nearby needs the bridge's **find devices** setting on, on the computer that looks. Only devices running the bridge on this network appear there: never a phone without the bridge, which is paired under **remotes**, and never a computer that only has Mote's page open. With one bridge at home the list stays empty. Bridges are never found over Tailscale, though an allowed one keeps working over it. A bridge on Android can look and ask, but cannot be found.

#### How a Mote is looked for

While **nearby** is open, the bridge asks several times over about three seconds, and a Mote shows as soon as it answers. It asks the whole home network at once, and from bridge 0.11.2 also these, one by one: the devices your computer has already talked to on that network, and Motes that answered before. Some Wi-Fi drops questions sent to everyone, and some phones sleep through them; a question to one address still gets there. Android does not let an app see which devices the phone has talked to, so a bridge there goes without that.

When that finds no Mote at all, the bridge goes on by itself and asks each address on your network once, which takes a few seconds more. It does this at most once in 5 minutes on a network, for the page on the computer the bridge runs on, and on the one network that computer is using. On a network with more than 256 addresses, only the 256 around the computer's own are asked. It does not help on a guest Wi-Fi that keeps devices apart (a [link](#with-a-link) over Tailscale does), past a firewall on the other computer that blocks Mote, or past a VPN that blocks your devices from each other.

An allowed Mote that stops answering at its address is looked for in the same way, and each address is asked only while your computer is on the network that Mote's stored address belongs to. Its new address is kept only after it has proved that it is the same one.

Bridges you allowed are listed under **allowed** in **sharing**, each with **remove**; blocked ones under **blocked**, with **unblock**. Up to 16 can be allowed, and one computer remembers up to 8 other libraries.

### A code that may also play from here

This is the older code, in one direction only. With bridge 0.10 or newer, **new link** (under **sharing**) asks what the link is for. Tick **can play from here** for a device of yours that should also play what this computer has already downloaded. The tick is off unless you set it, and only Mote opened on the computer that shares can make such a code.

1. Press **new link**, tick **can play from here**, and press **make the link**. The code appears with the time it has left.
2. Within 10 minutes, open it on the other device, which needs bridge 0.10 or newer too. It says what you agree to: that device can see which parts of which films this computer has, and this computer can see which parts that device fetches. Press **connect**. This also turns on **play from your other Motes** there.
3. The computer that shares shows that a device used your code. Press **it is mine**, or **remove** if it is not. The notice stays until you do.

The code works for one device, once: the first that opens it gets in, so show it only to your own. You can also paste its link into Mote's search box or the open box; it opens the same question and is never searched for. It works on your home network and over Tailscale. The device keeps the one address that answered: connected over Tailscale, it goes on using Tailscale, also at home. Under **sharing** each code says how long it has left, which device used it, or that it ran out. **revoke** ends an open code, or takes the access of the device that used it away at once. With 8 codes open or in use, revoke one to make room. An ordinary link never becomes such a code.

## What a linked library shows

Under **devices**, then **libraries**, each linked library has a tile beside this device's. Its page shows how many torrents it has, its address, and its films, shows, music and audiobooks, sorted as your own library is. Items you already have say **in your library**. **rename** gives it another name here, and **remove** forgets it; what you opened from it stays in your library.

Its items also appear in your own sections, marked with that library's name. The switch beside the views chooses **everywhere**, **this device**, or one library.

Opening or playing an item adds it to your library, and **this computer fetches it from peers itself**: nothing is copied from the other Mote, unless you turn on playing from your other Motes (below). **warm** and **keep** on such an item's page (marked **on** and that library's name) add it to your library too, and fetch it whole to this computer ([Keep files on disk](files.md#keep-files-on-disk)). Items that only a linked library has are not looked up online, get no [stream health](playing.md#stream-health) and are not shown to plugins until you open or add them.

When the other Mote cannot be reached, its page says it is not answering, with **try again**. It may be off, on another network, or have a new address. If its address changed, make a new link on that computer under **devices**, **sharing**, or, for one connected from **nearby**, open **nearby**: it is found again by itself. With a VPN on, the page adds that the VPN may be why: [VPNs and your home network](vpn.md) says what to turn on. From away it needs Tailscale on both, see [Reaching this Mote from away](troubleshooting.md#reaching-this-mote-from-away). If neither helps, see [VPNs, kill switches and Tailscale](troubleshooting.md#vpns-kill-switches-and-tailscale).

## Play from your other Motes

A bridge can also give another of your bridges the parts of a torrent it has already downloaded, so playing there needs fewer strangers. It takes a switch on each side, and it is off on both until you connect a device or turn it on.

- **With [connect a device](#connect-a-device)** (bridge 0.11): both directions at once.
- **With a code** (bridge 0.10): [one code](#a-code-that-may-also-play-from-here) does both sides at once.
- **On the computer that has the files:** under **sharing**, then **allowed**, tick **can play from here** beside the other bridge. On the card where you type the digits, **share files with it** is ticked.
- **On the computer that plays:** open **settings**, then **network**, and turn on **play from your other Motes** (under **other devices**).

While pieces come from your other Mote, the player says so where it names peers: "from Desk", or "from Desk and 3 peers". This works with a bridge 0.9 or newer; with 0.9 on Windows and Linux only, where on macOS and Android a line says it is not available on that computer. It is never used for a private torrent. [Streaming between your Motes](motes.md) says exactly what happens, and when it falls back to the swarm.

## Download on this Mote from another one

With bridge 0.11, a device you connected can be allowed to download on this computer: tick **can download on this Mote** beside it, under **devices**, **sharing**. It is off for every device until you do. What it means is under [Download for another Mote](bridge.md#download-for-another-mote).

## Keep two libraries the same

With bridge 0.11.3 on both, tick **keep in step with** a device under **devices**, on both computers. What it does and what stays out of it is under [Keep in step](motes.md#keep-in-step).

## What each side learns

- A computer with a link, or one you allowed: the names, file lists and magnet links of every torrent this bridge knows, this computer's name and addresses, and when it asks.
- A computer you allowed, only while you let it know (bridge 0.10.1, **tell your other Motes your plugins**, off by default; kept for each computer from 0.12): also which plugins are installed here, by id, version and checksum. Never the plugins themselves, their settings or their data, or where you got them. A computer with a link never learns this.
- The computer that shares: the address of each computer that asks, and when.
- Anyone on the home network: that a computer shares, and its name, while it is visible there.
- The computer that lends, with **can play from here**: which of its torrents you play, change or resume, when, and which parts you fetch.
- The computer that plays from it: which torrents of that list the other has downloaded, and how much of each.
- The computer that downloads for another: what that device asked for, and when. The device learns how far it is, or why it did not start, and nothing about what else is there.

- With **keep in step** ticked on both: each learns the other's library, what is watched there and how far, and the playlists; not the private torrents, unless the list shows them anyway.

The list goes over plain HTTP, only to private addresses: your home network or Tailscale. A list read with a link is not sealed: someone who can watch your home network or your Tailscale network could read it. Between bridges nearby that you allowed, the list and the pieces are sealed with the pair's own key: someone watching sees that two computers exchange data, how much and when, not which torrent. [Privacy](privacy.md#the-bridge) has the rest.

## Your phone, and sharing one torrent

- A phone can be a remote for Mote, without the bridge: see [Remotes](remotes.md).
- This device can control another Mote in the same way, from inside Mote: see [In the Mote app](remotes.md#in-the-mote-app).
- To send one torrent to someone, use **share** on an item: it makes a short link (see [Privacy](privacy.md#share-links)).
