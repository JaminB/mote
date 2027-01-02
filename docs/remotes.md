# Remotes

A phone can be a remote for Mote: move around the screen, play and pause, seek, change the volume and type a search, from the sofa. It works while Mote is open on the computer or TV it controls. It needs no bridge and no account. [Connect your devices](connect.md) shows the other ways to connect.

> [!NOTE]
> Connecting a phone as the remote has worked between real devices over Tailscale. Much of what this page says about the controls comes from the code and its tests.

## Pair a phone

The quickest way, with bridge 0.11: open **settings**, then **this mote**, press **connect a device** and scan the code with the phone. The phone asks once, then it is the remote (see [Connect a device](devices.md#connect-a-device)). Without the bridge, or to make a code for a remote only:

1. On the computer or TV, open **devices**, then **remotes**, and press **pair a remote**.
2. A code and a link appear: "Scan with the phone's camera. The link works once, for 10 minutes." Scan the code with the phone's camera, or press **send link** or **copy link** and open the link on the phone.
3. The phone opens Mote's remote and asks "Pair with this Mote?". Give the phone a name if you like, then press **pair**. Nothing is contacted until you press it.
4. The dialog on the TV closes by itself, and the TV says the phone is paired.

Use the code under **remotes**, not the one under **sharing**: that one is for another device that runs the bridge, and a phone without the bridge cannot use it (see [Other devices and sharing](devices.md#with-a-link)).

A link works for one phone only: the first one to use it. Up to 4 phones can be paired with one Mote; when there are 4, remove one first. A phone can be the remote of up to 8 Motes and switches between them from the name at the top of its screen.

On the phone, you can also open the remote without a link and paste one into the field **link from the TV**.

The list under **phones that control this Mote** shows each phone and whether it is **connected**, **waiting for the phone** (the link was not used yet), **paired**, or when it was last there. While a phone is connected, the header shows a ring with a dot in it and **remote** (or **2 remotes**; in a narrower window only the ring), beside the bridge's dot. Select it to come back to this list (if this device controls a Mote itself, the ring shows and opens that remote instead, and names the phones when you point at it). **rename** gives it another name on the TV (yours wins over the phone's own), and **remove** takes control away at once; it can be paired again.

On the phone, the menu (**⋯**) has **name:** to change the phone's name, and **forget** to stop being that Mote's remote. Forgetting on the phone does not remove it on the TV: remove it there too.

## The meeting point

With the bridge (0.10 or newer) on this computer, the remotes pane has one more switch: **let phones find this computer on your network and over Tailscale**. It is off until you turn it on, and is the same setting as **meeting point** under **settings**, then **network**.

A browser often does not know, or does not say, which address another device can reach it at, above all while a VPN carries the computer's traffic. With the switch on, the phone and this page each ask your bridge "what is my address?" and then try that address too. The bridge answers nothing else, and only devices on this computer's private networks.

- Turn it on before you make a pairing link: the link then says where the bridge answers. A phone paired earlier learns it the next time it connects.
- When the computer's address changes, the phone gets the new one through the trackers, sealed so that they cannot read it, and tries once more. That takes a few seconds longer, once.
- A line under the switch says how it stands, such as "another program uses its port".
- It does not get through everything. A firewall on the computer, a guest network that keeps devices apart, or a VPN that [blocks your home network](vpn.md) still can stop a phone.

This was run only in headless Chrome on one computer, with a stand-in for the bridge, never between two devices.

## In the Mote app

A device with Mote open can itself be the remote of another Mote, without leaving Mote. To pair, open **devices**, then **remotes** on the other Mote, press **pair a remote** and copy the link. On this device, paste it in the same place under **Motes this device controls**, and press **pair**. A pairing link pasted into **open** does the same. It is the same remote as the one below, with the same list of Motes: one paired in either place is in both.

Once a Mote is paired, the remote is one press away:

- The ring in the header is always there. Select it to open the remote on the Mote used last. While it is connected, the ring is filled with color and shows that Mote's name.
- **Motes this device controls** lists each Mote with **open remote** and **forget**. Forgetting works on this device only: remove the device on the other Mote too.
- The installed Mote has **Remote** in the menu of its icon, where the system shows one (a long press or a right click). The address is `#/remote`.

While it is open:

- In a narrow or low window the remote fills it. Otherwise it is a panel on the right, and the page beside it stays usable.
- Music or an audiobook on this device goes on playing, and the bar at the bottom still controls it. A film or episode that is open is closed; it keeps its place. Only a very low window, such as a phone held sideways, covers the bar.
- With a keyboard, the arrow keys move on the other Mote and Enter is ok, while the remote has the focus.
- **×**, Esc, the browser's back button, or going to another page of Mote closes it. **Closing it ends the connection.** Open it again and it connects to the Mote used last.
- **⋯** has **open as its own app**, which leads to the remote's own page, where it can be installed.
- **⋯** also has **remotes of this Mote**: the phones that control this one. The header's ring leads there only while this device controls no Mote.
- A Mote is never its own remote: in the list it is called "this Mote".
- While the remote is open here, a phone that controls this Mote still has the player: play, pause, seek, previous and next, chapters, speed, subtitles, shuffle, repeat and volume. Anything that moves, opens or types here is refused, and so is full screen.

One window at a time controls a Mote. When you open the remote in a second window of the same browser, or in the installed remote, that one takes over once it is connected, and the first says "The remote for Living room is used in another window." Press **use it here** to take it back.

This was run only in headless Chrome, between tabs of one browser.

## Install the remote on the phone

The remote can be installed as an app of its own. Android browsers offer it from the menu, and the remote shows an install button once a press has worked. On iPhone and iPad, choose Share, then Add to Home Screen. On iOS the installed remote keeps its own storage, apart from Safari, so pair again from the TV after installing. The installed Mote on iOS is apart in the same way: a scanned code opens Safari, so paste the link in Mote instead.

## The remote screen

The phone has two screens: **remote** and **playing**. Swipe sideways or tap a name to switch; a screen you choose by hand stays until the phone disconnects. It moves to **playing** by itself when something starts, and back to **remote** when nothing is open for 5 seconds or the TV wants you to type. On a tablet, or a phone held sideways, both are side by side.

**The touchpad** is what a new remote starts with. Swipe to move the highlight on the TV, one step for a short swipe, several for a longer one; tap for ok. Keep your finger near the edge you moved toward to keep moving. On an item's page, down from **play** reaches **warm** and **keep**, but not for an item that only a linked library has: adding something to the library is done at the TV.

**The ring** is five buttons instead: up, left, ok, right and down. A short flick anywhere inside the ring moves one step that way, and holding an arrow repeats. Choose between them with **move with:** in the menu.

Below it:

- **home**, **movies**, **shows**, **music** and **books** jump to that section on the TV.
- **back** and **home**, with a search field between them. What you type there is searched on the TV, and the results show on the TV. When the TV asks for a password, the remote does not send it: type it on the TV.
- A bar with what plays now. Tap it to open **playing**.

On Android the phone gives a short buzz for each step; turn it off with **vibrate** in the menu.

## The playing screen

It shows the picture, the title and the time of what plays on the TV, and its controls:

- play and pause, back and ahead 10 seconds (30 seconds for an audiobook), the previous and next file, and for a book the previous and next chapter;
- a bar to seek;
- **shuffle** and **repeat** for a song. A press on **repeat** goes from off to all songs to **repeat one**. Previous and next follow the shuffled order and the queue, as they do on the TV;
- **subtitles** for a film, to choose a track or **off**;
- for an audiobook, the speed;
- **fill**, which fills the TV's window with the video. Real full screen needs a press on the TV itself.
- volume and mute. The volume is Mote's own on the TV, not the TV's or the computer's. For music and audiobooks it stays until you change it; on the TV the player shows it while it is below full, and a press there brings it back.

**shuffle** and **repeat** need a Mote on the TV that is as new as the remote. With an older one they are not there; everything else works as before.

When nothing plays it says "Nothing playing."

## While a book is open

When a [book](books.md) is open on the TV, the phone shows the book's title, the chapter and how far you are, and these buttons where the sections are: **previous page**, **next page**, **contents**, **larger**, **smaller**, **listen from here** and **close the book**. **listen from here** does nothing for a book that has no recording. The arrows, **ok** and **back** work in the book too: up, or ok, shows the controls, the arrows move among them and in a sheet or a card, and back leaves what is open, then closes the book. A list to choose from, such as the speed of the recording, goes to its next choice with **ok**. This needs a Mote on the TV as new as the remote; with an older one the phone has the arrows.

The phone is told the title, the chapter's name and the percent of the open book, and nothing else of it: no words of the book, no highlight and no note.

From a remote you cannot:

- answer whether to open a link to a website, or copy its address;
- **remove** a highlight or **start fresh**;
- write a note or type in the search of the book;
- choose words in the text, so no new highlight and no **this is the place**;
- drag the line for the whole book. **previous chapter**, **next chapter** and **contents** move instead.

A TV's own remote, or a gamepad, works in the reader when the browser turns its buttons into arrow keys and Enter. Mote has no gamepad code of its own.

This was run only in headless Chrome, between tabs of one browser.

## What a remote cannot do

A remote can do what a keyboard in the next room could, and no more. It cannot bring anything new onto the TV:

- It cannot open a magnet link, a share link or a pairing code.
- It cannot use **settings** (this mote, plugins, playback, bridge, network, backup).
- Under **devices** it can only move between the tabs: it cannot pair, share, link another library or press any of the buttons there.
- It never reads a password field.
- Back never leaves Mote: from the first page it goes home.

When a press is refused, the phone says "Do that on the TV itself."

## When it will not connect

The two devices find each other through the public WebSocket trackers Mote also uses for torrents, which pass one short message each way (see [Privacy](privacy.md#remotes)). After that the phone and the TV talk to each other directly. There is no Mote server in between, and nothing else carries the traffic: **both devices must be able to reach each other**. Two devices on the same home network usually can. Some networks do not let them: a guest network or a hotel network that keeps devices apart, some mobile networks, a strict firewall or VPN.

What the phone says, and what to do (here the TV's Mote is called Living room):

- "Connecting…", then "Still looking for Living room…". Wait a few seconds. When a connection that worked is lost, the phone tries again by itself after 1, 2, 4 and 8 seconds.
- "This phone is offline." Connect the phone to a network, best the same Wi-Fi as the TV, and press **try again**.
- "This phone cannot reach the service that introduces it to Living room." The phone has a network, but no tracker that introduces the two devices could be reached, or each closed the connection. Check that the phone's internet works. A network that blocks those trackers cannot pair or connect remotes: try another one.
- "Living room is not answering. Mote must be open on it, in a tab you can see." The trackers were reached, and nothing answered through them. Open Mote on the TV, bring its tab to the front (a browser may put a hidden tab to sleep) and press **try again**. If Mote is open there, look under **devices**, then **remotes** on the TV: it says when it cannot be reached. On a phone that never connected yet, the link may also have run out: it works for 10 minutes. Press **pair a remote** on the TV for a new one.
- "Living room answered, but this phone cannot reach it directly." The two found each other, and then no direct way between them worked. Put both on the same Wi-Fi, not a guest network. If they are, a VPN or a firewall on either of them may be in the way ([what to turn on in a VPN app](vpn.md)). With the bridge on that computer, [the meeting point](#the-meeting-point) may help. See also [VPNs, kill switches and Tailscale](troubleshooting.md#vpns-kill-switches-and-tailscale).
- "This phone is on mobile data, and could not reach Living room from there." Connect the phone to the same Wi-Fi as the TV. Only some browsers tell Mote this.
- "The browser on Living room gave no address to connect to", or the same about the phone's browser. A setting or an extension in that browser may have turned WebRTC off.
- "The connection to Living room broke off while it was being set up." Press **try again**.
- "Press any key on Living room once." Press a key or click once on the TV. Its browser does not start playing for a page nobody has touched yet.
- "Removed on Living room." The TV removed this phone. Press **pair again** and scan a new code.
- "That link no longer works: it ran out or was removed. Make a new one on the TV." Press **pair a remote** on the TV again.
- "That link is used up. Make a new one on the TV." Each link works once, for 10 minutes. Press **pair a remote** on the TV again.
- "Something answered as Living room but could not prove it. Pair again." Something other than your Mote answered. Pair again from the TV.

When the two could not reach each other, a small line below says what was seen: how many ways were tried, when the browser still knows, and whether each side offered an address of its own (on the home network or a VPN's: it cannot tell), the address the internet sees, or none. It names no address. Quote it when you ask for help.

It also tries again by itself when you turn the phone's screen back on and when the network comes back.

The TV says its half under **devices**, then **remotes**, and in the pairing dialog:

- "This Mote cannot reach the service that introduces a phone to it." None of the trackers answers the TV. Check its internet connection.
- "A phone asked to connect 2 min ago, but no connection came about." The TV answered the phone, and no direct way worked, or the phone stopped trying. This goes away when a phone connects, or after 10 minutes.

"Remotes need Mote opened over https." usually means the page was opened on a plain http address. The hosted site is https. A copy of your own needs an https address the phone can reach: `localhost` counts as secure on the TV, but on the phone it would mean the phone itself (see [Hosting it yourself](getting-started.md#hosting-it-yourself)). The same message shows when the browser lacks something remotes need (WebRTC or its built-in cryptography): then update the browser, or try another one. "A phone cannot control Mote in this browser." means only the locks between tabs are missing: that browser can still be the remote of another Mote. The TV waits for its remotes in one tab only, and only while at least one remote is paired.
