# Connect your devices

Start here to use Mote on more than one device. This page says what you can ask for, how to connect, and what Mote cannot do. [Other devices and sharing](devices.md), [Remotes](remotes.md) and [Streaming between your Motes](motes.md) have the detail.

> [!NOTE]
> Linking a phone as the remote and to a shared computer has worked between real devices over Tailscale. Playing from another Mote, and the one code of 0.11.0, have not been confirmed there yet.

When the next step is on another device, Mote puts it on a line of its own that starts with that device, such as **On study:**, followed by where to go there and what to press.

## What do you want to do?

With the bridge running, open **settings**, then **this mote**. Tick what you want. Each line says what it opens before you tick it, and then whether it works.

| What you want | What it does | What it opens |
| --- | --- | --- |
| **Play on this computer** | Mote plays here. It is always on. | Nothing. |
| **My devices share with each other** | Each of your Motes shows what the others have, and plays what another has downloaded. | Only Motes you linked can read this library and fetch what is downloaded. Private torrents are never lent. |
| **Reach this Mote when I’m away from home** | The same, from another network. It needs Tailscale on both devices. | Mote never opens this computer to the internet. |
| **Use my phone as a remote** | Move around, play, pause and search from the sofa. | This computer tells devices on your own networks which address they have there. |
| **Keep my address from strangers** | Torrents go through your VPN or a proxy, or not at all. | Nothing. With a proxy fewer torrents start, and its owner can see what passes. |
| **Let my other Motes download on this computer** | Pick something on another of your Motes, and this computer downloads it. | What a device you allow picks starts here at once, under this computer’s address, or through your VPN or proxy. |
| **Play on a TV or speaker at home** | Send a film or a song to a device on your network. It needs a plugin. | Any device on your network that has this Mote’s link can use the bridge. It needs a restart of the bridge. |

You only see the lines your bridge can do. Your library and files open to no other device until you link it yourself. A line says **waits for a device** until you link one. When something else is needed, it says **one step left** and names it.

The lines for your address and for downloads need bridge 0.11, and can be changed only on the computer the bridge runs on. Which of the two, a VPN or a proxy, Mote offers depends on the bridge: see [Torrents only through a VPN](bridge.md#torrents-only-through-a-vpn) and [Torrents through a proxy](bridge.md#torrents-through-a-proxy).

## Link a device

Open **devices** and press **link a device** (or **start, and link a device** the first time, under **what is this mote for?**). The dialog asks **What do you want to do?** and then leads you through it. Where the next step is on another device, it says which one.

| Press | What you get |
| --- | --- |
| **Use my phone as a remote** | A code to scan with the phone's camera. The phone plays, pauses and searches; it needs no app and no bridge. |
| **Link my phone** | A code for an Android phone with the Mote app: scan it with the camera, then open it in the app. |
| **Link another computer of mine** | The Motes on your home network, by name. Or, with **it is not here** and **use a code instead**, a link to paste there. |
| **Link with someone else’s Mote** | The same, and **show a code instead**. Nothing of the two libraries is mixed. |

**only show this library, with a link** makes a link that lets the other side see this library and nothing else (see [Share this Mote's list](devices.md#share-this-motes-list)).

### Whose is it?

Both sides are asked: **It is mine** or **Someone else’s**. The answer is sent only when you press it.

- **It is mine:** both play from each other, keep in sync, download on each other and show plugin names. If it is a phone, it is the remote too.
- **Someone else’s:** both see and play each other's library. Nothing is mixed, removed or downloaded.

If a device used your code and you do not know it, press **I do not know it: unlink**.

A bridge before 0.11.4 does not keep this answer. There the side that showed the code is asked **it is mine** or **I do not know it: unlink**, and nothing is kept in sync.

The dialog says **are linked** only when both directions work. Until then it says what is left, on which device, and offers **try again**, **finish from here** or **leave it so**.

With bridge 0.11.4 on two computers, the four digits typed on one link both directions. The other computer then asks whether that screen says **linked with**, its name and **those digits**; press **yes, it says** only when the digits are the same. If more than one connection waits, one question shows the digits of each.

The steps in detail are in [Link a device](devices.md#link-a-device).

## What a linked device can do

- **Another Mote** shows this Mote’s list. Where you let it play, it also plays what is downloaded here. Never private torrents.
- **A phone as a remote** moves around and plays things on this Mote. It does not show your library on the phone.
- **The Mote app on Android** can be both. Scan the code, then press **open in the Mote app** on the page the camera opened. See [Link a device](devices.md#link-a-device).

To end it, press **unlink** on the device's row on **devices** (**your devices** under **settings**, **this mote** leads there), or **I do not know it: unlink** right after it used your code. [Privacy](privacy.md#the-bridge) says what each side learns.

## What Mote cannot do

- **Reach it from anywhere with nothing else installed.** Mote never opens your computer to the internet. Away from home it needs Tailscale on both devices, or a VPN of your own that joins them.
- **Watch your library on an iPhone.** An iPhone cannot run Mote’s bridge. It can be the remote.
- **See your library on a phone without the app.** A phone without the Mote app is a remote. To play on an Android phone, get the Mote app.
- **Show a friend only part of your library.** A linked Mote sees the whole list. To send one torrent, use **share** on it.
- **Keep one library on every Mote.** Each Mote has its own library. Another Mote’s titles show beside yours. What you watched is not copied.
- **Lend a private torrent.** Private torrents are never lent to another Mote.
- **Wake your computer.** The computer at home has to be on.
- **Play only from your other Mote.** The torrent still joins its peers from this device. Your Mote is one more source.
- **Link by typing a short code.** Scan the code or copy the link instead. On the same home network you can ask by name, and four digits confirm it.
- **Use Tailscale beside any VPN.** A VPN app can block Tailscale. See [VPNs, kill switches and Tailscale](troubleshooting.md#vpns-kill-switches-and-tailscale).
