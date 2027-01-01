# Other devices and sharing

When you run the bridge on more than one device, each Mote can show what the others have. You share a bridge's list with a link or with a bridge nearby, and the other Mote shows it as a library beside its own. With one more switch on each side, one Mote can also play from what another has already downloaded. Everything here needs the bridge on both devices: computers, or an Android phone with the bridge in Termux. All of it is under **devices**. New to this? Start with [Connect your devices](connect.md).

> [!NOTE]
> Connecting to a shared computer, to see its list, has worked between real devices over Tailscale, and connecting both ways and playing from the other one between a Windows computer and an Android phone on one Wi-Fi. Much of this page has been tested only inside the bridge's own tests and in headless Chrome against stand-ins.

## The devices page

**devices** is one page. It has one row for this Mote, then what is found on your home network, then one row for each device you linked, whether it is another Mote or a phone used as a remote.

- A row shows the device's name, whether it is yours or somebody else's where you said so, how it stands (**here now**, **looking**, **not here now**, **unlinked**), and what works between the two (**plays both ways**, **plays from here only**, **plays from there only**, in sync, downloads).
- **open library** shows what that device has. **change** opens the row: its switches, each changed right there, its address, **rename** and **unlink**.
- The switches are **Play from each other**, **Keep in sync**, **Download on each other** (for a device that is not yours: **Let it download here**) and **Show each other’s plugins**. A switch the other bridge or yours is too old for is not shown. They are described below.
- On this Mote's row: **pause sharing** or **share again**, and under **change** the switch **Your home network can find this Mote**, this computer's addresses, **on disk** and **settings**.
- **Your home network can find this Mote** is one switch for being found and for being asked. Off, your home network does not find this Mote, and no new device there can ask to link. What is linked already goes on.
- Under that switch stands where this Mote is found at home (bridge 0.11.4), under **It is found on:**, one line for each network, by the devices you linked there: **the network you are on now, where you linked Pocket**. **forget** ends it for that network, right away. The devices stay linked. Linking another device of yours there, or the switch, brings it back.
- When a linked Mote turned something off, a card under the heading says so, such as **Laptop turned off sync with Desk.**, until you read it. Its row says **off on Laptop** with the day, and the bridge learns it at once, or when it starts again. After your own change the row says whether that device heard of it: **Laptop was told.** or **Laptop did not answer. It hears this when it is back.** This needs bridge 0.11.4.
- Under **Advanced** at the bottom: **a link that only shows this library** (links, codes, **new link**, and the field for another Mote's link), **hidden devices** (the ones you said **always deny** to, each with **unblock**), **remotes** (link a phone, and control another Mote by its link) and **away from home** (**phones find this Mote**).

Addresses of the former tabs, such as `#/devices/nearby`, open this page.

## After an update: is it yours?

A link from before bridge 0.11.4 keeps exactly what it had. The page asks once for each: **New: your own devices can share everything.** **Is Attic yours?**

- **it is mine**: the two play from each other, keep in sync, download on each other and show plugin names, on this side. The other computer is asked on its own.
- **someone else’s**: nothing new opens. Keeping in sync and downloads with it stop.
- **later**: it is not asked here again. The two buttons stay in its row, under **change**.

Nothing changes until you press one. The question is shown only in Mote opened on the computer the bridge runs on.

## Link a device

One code lets another Mote in, and makes a phone a remote. It needs bridge 0.11 on both computers to work in both directions.

1. Open **devices** and press **link a device**. Press what you want to do (see [Connect your devices](connect.md#link-a-device)). For a phone a code appears; it works for one device, once, for 10 minutes.
2. On the other device, scan it with the camera. Or press **copy a link** (**no camera: copy a link** for a remote), send it to yourself, and open it in Mote there (paste it into the search box or into **open**).
3. The other device says what linking gives, to whom and at which address, and asks **whose is it?** Press **It is mine** or **Someone else’s**. Between bridges before 0.11.4 it asks once, with **link**. **only see its library, give nothing** links one way only.
4. The first computer says that a device used your code and asks the same. Until you answer, your Mote asks nothing of that device. If it is not yours, press **I do not know it: unlink**.

Both screens then say what works, or the one thing that is missing.

**Play from each other** is ticked. Ticked, both Motes see each other's library and play what the other has downloaded, never private torrents. Untick it on the computer that shows the code, and the other device sees the library but cannot play from there; changing the tick makes a new code.

What the press turns on is said beside it:

- On the computer that shows the code: sharing, for the Motes you link, and its name on this home network for 10 minutes. If you had links or linked Motes before, they could read the library again too: then the screen says so first, and nothing happens until you press **go on**. Close the dialog before anyone linked, and the code ends and sharing goes off again; if somebody is asking at that moment, the page says so, and it goes off once you denied that or it is over, while that page stays open. Sharing that you turned on in another tab meanwhile, or a link you made there, is left alone; turned off and on again there, it is not noticed. If you copied the link, both stay, so that it still works. Sharing then stays on until you turn it off.
- On the device that opens it: sharing, for the Motes you link, and **play from each other**. If linking fails, sharing goes off again; **play from each other** stays on, and the page says so. If the device cannot reach the computer, the page says what to check, with **try again**.

While you link, your computer's name shows on your home network, for 10 minutes at most. Once you have linked a device there and said that it is yours, it stays: from bridge 0.11.4 your home network can then find this computer whenever sharing is on. A device of somebody else does not do that. When you unlink the last of your devices that was linked there, or say that it is someone else's, it ends. Mote knows that network by its numbers and by its router, so another network with the same numbers, such as a café's, does not find it. Turning **Your home network can find this Mote** off ends it, and linking another device does not bring it back. Where Mote cannot read the router (on Android, beside some VPNs), nothing stays after the 10 minutes. If you made the computer visible yourself before, that stays as it was.

A phone or a browser without the bridge becomes a remote with the same code (see [Remotes](remotes.md)). An iPhone or iPad can only be a remote. On Android, the camera opens the link in the browser: to link the Mote app instead, press **open in the Mote app** there. The app asks whose the computer is before it does anything, and one press links it: its library, and, when you say that it is yours, the phone as the remote. The button names the Mote app, so no other app is given the code. If the Play Store opens, the app is not on the phone yet: Mote is not in the Play Store, so do not install anything from there. Get it as [The Android app](getting-started.md#the-android-app) says, then scan a new code. If nothing happens or the browser shows an error, go back, press **copy link**, and paste it in the app.

**unlink** on a device's row ends both directions at once.

### On the same home network, without a camera

1. Press **link a device** on both computers, and **Link another computer of mine** (or **Link with someone else’s Mote**). Each finds the other after a few seconds, under "Motes on your home network:", with its name and address.
2. On one, press **link** beside the other's name. It shows four digits.
3. On the other, a card appears: "… wants to link". Type the four digits there. The fourth is the yes; there is nothing else to press. If the other computer shows no code, press **deny**.
4. If **play from each other** was ticked there, that computer now says "linked with", the name of the first one and the four digits. On the first one a card asks for them. Look at the other screen: when it shows the same digits, press **yes, it says** with those digits. Now both can play from each other, and each side is asked whose the other is.

Until that press the other computer gets nothing from the first one: it is only seen and played from, and you cannot say that it is yours or keep it in sync. This holds for every link by four digits, also when the other computer has an older bridge. After 10 minutes only one direction is linked, and the other screen no longer shows the digits; the card then asks whether you typed them there (**yes, typed** with the digits, or **no, not typed**), and a yes only says who it is. Press **no, it does not** when the other screen shows other digits or none: somebody else on the network may have answered in its place, under the same name, and what was just linked is removed again. If you asked two computers, the card shows the digits of both; say yes only to the right one. The card comes up only in Mote on the computer itself.

On **devices** the question stands under that computer's row instead of on a card, as **one step left**. If Mote was restarted before you answered, the digits are gone: the row then has **link again** and **unlink**.

One typing is enough when both computers have bridge 0.11.4 and sharing is on at the one that shows the digits. Otherwise the computer where you typed asks the other way round by itself and shows four digits of its own; type them on the first one.

If the computer on which you typed the digits cannot find the other one to ask it back, it says **linked one way only**, with **finish from here** and **leave it so**. On the other computer, press **link a device**, then **Link another computer of mine**, and then **finish from here** on the first.

Where nothing is found, the dialog names three things to check: the other computer has the dialog open, both are on the same network, and no VPN hides home devices. **use a code instead** always works there.

Three wrong tries deny the request. The card never shows the digits: whoever types them has seen the other screen, which keeps a stranger on your network from passing for your computer. A phone used as a remote cannot type them.

### With an older bridge

On a computer with bridge 0.10, **Use my phone as a remote** opens the pairing code for a remote. The other paths say that the bridge is older, with a way to the **devices** page, where codes and requests are made one by one. It can open the code of a newer one: then it plays from there, and not the other way round. Its card for a computer nearby still shows the digits and has **link**: press it only when they match the other screen.

## Share this Mote's list

On the computer whose list you want to see elsewhere, open **devices** and press **share** on this Mote's row. The dialog says what others will see; press **share**. Your system may ask whether the bridge may use the network: allow it on private networks.

Sharing needs this computer to have an address on a home network or on Tailscale. When there is none yet (the bridge starts at login before Wi-Fi is up), or another program has its port, sharing stays on and the bridge keeps trying by itself until it can start (bridge 0.10; before, it had to be turned on again). This Mote's row then says **one step left**, its details say what it waits for, such as “Sharing starts once this computer is on a network”, and **turn sharing off** takes the wish back. The bridge then answers only computers with a private address (a home network, Tailscale) that hold a link, or that you allowed. The bridge can also be started with `--share` (see [The bridge](bridge.md#start-flags)).

What other bridges then see is the list of torrents this bridge knows: their names, their file lists and their magnet links, with the trackers that can be shared. Private torrents are in the list too, by name and file list, without their private trackers. Never your library itself, what you watched, where you stopped, your edits or the files on your disk. They cannot add, change or delete anything here, and they cannot make this bridge download anything.

While sharing is on, **change** on this Mote's row shows this computer's addresses. **pause sharing** turns it off: every link and every linked device stops at its next request, and nothing is unlinked. **share again** turns it back on.

## Link another library

To link a device of your own, use [link a device](#link-a-device). There are two more ways: a link that shows the list only, and asking a Mote found on your home network.

**What each gives you.** A link shares the list only: names, file lists and magnet links. Playing from what the other Mote has downloaded needs its owner's yes, in one of two ways: [a code that may also play from here](#a-code-that-may-also-play-from-here) (bridge 0.10 on both), at home or over Tailscale, or allowing yours when it asks from the same home network, where asking works on the same home network only. Once allowed there, it goes on working over Tailscale too. A 0.9 bridge on Android or macOS cannot play from another Mote; from 0.10 on it can.

### With a link

1. On the computer that shares, open **devices**, then **a link that only shows this library** under **Advanced**. A link is made for you when you turn sharing on. Press **copy link**, or **qr** to show it as a code. **new link** makes another one (up to 8).
2. Open the link in Mote on the other computer, or paste it under **a link that only shows this library** there and press **link**. Nothing is contacted until you press it. You can give that library a name.

A link works without asking, for as long as sharing is on, until you **revoke** it. Anyone on your network who has it can see the list, so give it only to your own computers. Each link shows when it was made and when it was last used, and from which address. The link holds the sharing computer's address, and a router can hand out a new one. When the link holds both a home and a Tailscale address and Tailscale runs on both computers, the bridge (0.10) learns the new home address by itself (a link with only a Tailscale address needs none). Without Tailscale, make a new link on the sharing computer. A bridge on your home network that allowed this one is looked for again by itself while **find devices** is on. None of this has been run between two computers yet.

The code is for another device that runs the bridge. Opened on a phone where no bridge runs, Mote says so: "this code is for another device". An Android phone can run the bridge (see [Get it](bridge.md#get-it)) and then open the link. To use a phone without it with that computer, make it a remote instead: on the computer, open **devices**, then **remotes** under **Advanced** (see [Remotes](remotes.md#pair-a-phone)). A remote moves around and plays things on that computer; it does not show its library on the phone.

### Found on your home network

1. On the computer that shares, open **devices**, press **change** on this Mote's row and turn on **Your home network can find this Mote**. With bridge 0.11 it stays on for 10 minutes and the line says how long is left (with bridge 0.11.4, where it can read your router, it stays on at home until you turn it off); **find it on this network too** is offered where you moved to another network. If sharing is off, turning it on turns sharing on too, which lets the Motes and links you had before read the list again, and the line says that before you press. On a page that is not on the computer the bridge runs on, the switch cannot be pressed.
2. On the other computer, open **devices**. Motes that share on the same network appear under **found on your home network** after a few seconds. Press **link** beside the one you want.
3. This computer shows four digits. On the computer that shares, a card appears over whatever is open: "… wants to link". Type the digits there. **deny** refuses this once; **always deny** blocks that computer. (With an older bridge the card shows the digits itself: [press **link** only when they match](#with-an-older-bridge).)
4. The asking computer opens that library.

With bridge 0.11, **play from each other** on the card is ticked: that computer can then play what this one has downloaded, and this one asks for the same in return if the other shares too. Untick it to share the list only. The card waits 10 minutes for an answer. Finding bridges nearby needs the bridge's **find devices** setting on, on the computer that looks. Only devices running the bridge on this network appear there: never a phone without the bridge, which is linked as a remote, and never a computer that only has Mote's page open. With one bridge at home the list stays empty. Bridges are never found over Tailscale, though an allowed one keeps working over it. A bridge on Android can look and ask, but cannot be found.

#### How a Mote is looked for

While **devices** is open, the bridge asks several times over about three seconds, and a Mote shows as soon as it answers. It asks the whole home network at once, and from bridge 0.11.2 also these, one by one: the devices your computer has already talked to on that network, and Motes that answered before. Some Wi-Fi drops questions sent to everyone, and some phones sleep through them; a question to one address still gets there. Android does not let an app see which devices the phone has talked to, so a bridge there goes without that.

When that finds no Mote at all, the bridge goes on by itself and asks each address on your network once, which takes a few seconds more. It does this at most once in 5 minutes on a network, for the page on the computer the bridge runs on, and on the one network that computer is using. On a network with more than 256 addresses, only the 256 around the computer's own are asked. It does not help on a guest Wi-Fi that keeps devices apart (a [link](#with-a-link) over Tailscale does), past a firewall on the other computer that blocks Mote, or past a VPN that blocks your devices from each other.

An allowed Mote that stops answering at its address is looked for in the same way, and each address is asked only while your computer is on the network that Mote's stored address belongs to. Its new address is kept only after it has proved that it is the same one.

Every device you linked has its row, with **unlink** under **change**; blocked ones are under **hidden devices**, with **unblock**. Up to 16 can be allowed, and one computer remembers up to 8 other libraries.

### A code that may also play from here

This is the older code, in one direction only. With bridge 0.10 or newer, **new link** (under **a link that only shows this library**) asks what the link is for. Tick **a code for an older Mote** for a device of yours that should also play what this computer has already downloaded. The tick is off unless you set it, and only Mote opened on the computer that shares can make such a code.

1. Press **new link**, tick **a code for an older Mote**, and press **make the link**. The code appears with the time it has left.
2. Within 10 minutes, open it on the other device, which needs bridge 0.10 or newer too. It says what you agree to: that device can see which parts of which films this computer has, and this computer can see which parts that device fetches. Press **link**. This also turns on **play from each other** there.
3. The computer that shares shows that a device used your code. Press **it is mine** (or **someone else’s**, where asked), or **unlink** if it is not. The notice stays until you do.

The code works for one device, once: the first that opens it gets in, so show it only to your own. You can also paste its link into Mote's search box or the open box; it opens the same question and is never searched for. It works on your home network and over Tailscale. The device keeps the one address that answered: connected over Tailscale, it goes on using Tailscale, also at home. Under **a link that only shows this library** each code says how long it has left, which device used it, or that it ran out. **revoke** ends an open code, or takes the access of the device that used it away at once. With 8 codes open or in use, revoke one to make room. An ordinary link never becomes such a code.

## What a linked library shows

On **devices**, the row of a Mote whose library you see has **open library**. Its page shows how many torrents it has, its address, and its films, shows, music and audiobooks, sorted as your own library is. Items you already have say **in your library**. **rename** gives it another name here, and **unlink** forgets it; what you opened from it stays in your library.

Its items also appear in your own sections, marked with that library's name. The switch beside the views chooses **everywhere**, **this device**, or one library.

Opening or playing an item adds it to your library, and **this computer fetches it from peers itself**: nothing is copied from the other Mote, unless you turn on playing from your other Motes (below). **warm** and **keep** on such an item's page (marked **on** and that library's name) add it to your library too, and fetch it whole to this computer ([Keep files on disk](files.md#keep-files-on-disk)). Items that only a linked library has are not looked up online, get no [stream health](playing.md#stream-health) and are not shown to plugins until you open or add them.

When the other Mote cannot be reached, its page says it is not answering, with **try again**. It may be off, on another network, or have a new address. If its address changed, make a new link on that computer under **devices**, **Advanced**, or, for one linked on your home network, keep **devices** open: it is found again by itself. With a VPN on, the page adds that the VPN may be why: [VPNs and your home network](vpn.md) says what to turn on. From away it needs Tailscale on both, see [Reaching this Mote from away](troubleshooting.md#reaching-this-mote-from-away). If neither helps, see [VPNs, kill switches and Tailscale](troubleshooting.md#vpns-kill-switches-and-tailscale).

## Play from your other Motes

A bridge can also give another of your bridges the parts of a torrent it has already downloaded, so playing there needs fewer strangers. It takes a switch on each side, and it is off on both until you link a device or turn it on.

- **With [link a device](#link-a-device)** (bridge 0.11): both directions at once.
- **With a code** (bridge 0.10): [one code](#a-code-that-may-also-play-from-here) does both sides at once.
- **On the computer that has the files:** on the **devices** page, press **change** on the other Mote's row and turn on **Play from each other**. On the card where you type the digits, **play from each other** is ticked.
- **On the computer that plays:** on the **devices** page, press **change** on this Mote's row and turn on **Play from each other**, or press **turn it on** on the other Mote's row.

While pieces come from your other Mote, the player says so where it names peers: "from Desk", or "from Desk and 3 peers". This works with a bridge 0.9 or newer; with 0.9 on Windows and Linux only, where on macOS and Android a line says it is not available on that computer. It is never used for a private torrent. [Streaming between your Motes](motes.md) says exactly what happens, and when it falls back to the swarm.

## Download on this Mote from another one

With bridge 0.11, a device you connected can be allowed to download on this computer: turn on **Download on each other** on its row on the **devices** page (for a device that is not yours: **Let it download here**). It is off for every device until you do. What it means is under [Download for another Mote](bridge.md#download-for-another-mote).

## Keep two libraries the same

With bridge 0.11.3 on both, turn on **Keep in sync** on a device's row on the **devices** page, on both computers. What it does and what stays out of it is under [Keep in sync](motes.md#keep-in-sync).

## What each side learns

- A computer with a link, or one you allowed: the names, file lists and magnet links of every torrent this bridge knows, this computer's name and addresses, and when it asks.
- A computer you allowed, only while you let it know (**Show each other’s plugins** on its row; with a bridge before 0.11.4 the setting under **settings**, then **network**; off by default): also which plugins are installed here, by id, version and checksum. Never the plugins themselves, their settings or their data, or where you got them. A computer with a link never learns this.
- The computer that shares: the address of each computer that asks, and when.
- Anyone on the home network: that a computer shares, and its name, while it is visible there.
- The computer that lends, with **play from each other**: which of its torrents you play, change or resume, when, and which parts you fetch.
- The computer that plays from it: which torrents of that list the other has downloaded, and how much of each.
- The computer that downloads for another: what that device asked for, and when. The device learns how far it is, or why it did not start, and nothing about what else is there.

- With **Keep in sync** on at both: each learns the other's library, what is watched there and how far, and the playlists; not the private torrents, unless the list shows them anyway.

The list goes over plain HTTP, only to private addresses: your home network or Tailscale. A list read with a link is not sealed: someone who can watch your home network or your Tailscale network could read it. Between bridges nearby that you allowed, the list and the pieces are sealed with the pair's own key: someone watching sees that two computers exchange data, how much and when, not which torrent. [Privacy](privacy.md#the-bridge) has the rest.

## Your phone, and sharing one torrent

- A phone can be a remote for Mote, without the bridge: see [Remotes](remotes.md).
- This device can control another Mote in the same way, from inside Mote: see [In the Mote app](remotes.md#in-the-mote-app).
- To send one torrent to someone, use **share** on an item: it makes a short link (see [Privacy](privacy.md#share-links)).
