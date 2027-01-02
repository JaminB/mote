# Plugins and sources

Plugins add to Mote: places to search for torrents, tabs to browse, subtitles for what you watch, new kinds of media, pictures for the music player. Nothing is installed until you agree to what a plugin asks for, and each one can do only that. This page is about using plugins; how to write one is in [PLUGINS.md](../PLUGINS.md) and [SOURCES.md](../SOURCES.md).

> [!NOTE]
> Plugins have been run in headless Chrome only, without the bridge: installing from a zip and from a repository on the same computer, searching the Internet Archive, a plugin's tab, its settings, turning it off and removing it. Never run: anything through a real bridge, installing from github.com or gitlab.com, playing something started from a plugin's tab, and any browser other than Chrome.

## Install a plugin

Open **settings**, then **plugins**. There are four ways to add one, under **add a plugin**, **on your other Motes** and **repositories**.

- **From Mote's own repository.** Under **repositories**, press **add it** beside "Mote’s own repository: github.com/JaminB/mote". Its plugins are listed, each with **install**.
- **From another repository.** Type its address, such as `github.com/owner/repo`, into the field under **repositories** and press **add**. GitHub, GitLab and plain https addresses work. After an `@` you can name a branch or tag. An address that names one commit or a pull request gets a warning there and in the dialog: such code may not be the owner's.
- **From a zip file.** Press **add from zip**, or drop the `.zip` anywhere on the page. A zip can be at most 2 MiB.
- **One that another Mote of yours runs.** When a bridge that allowed this one tells which plugins it has ([see below](#plugins-on-your-other-motes)), those you do not have are listed under **on your other Motes**. **review** looks for the plugin in the repositories you added, and shows the dialog.

Every way leads to the same dialog, below. A plugin that fails Mote's checks is not installed, and the page lists what failed.

With the bridge, what you install is also copied to the bridge's disk. Another browser paired with the same bridge then lists it under **on the bridge’s disk**, with **install**, so you do not have to find it again. A [library file](files.md#back-up-your-library) can carry plugins too, and their settings when you tick them; they are never installed without the same dialog. A plugin with a name Mote took for itself later (`network`, `backup`) can still be installed from a library file or the bridge's disk, but not from a zip or a repository.

Mote's own repository has five plugins:

- **Free to Share** adds a tab of films and concerts you may share: open movies, classic films whose copyright has ended in the United States (it may still run in other countries), old ads and school films from the Prelinger Archives, audiobooks read by LibriVox, and the newest live concerts from etree.org. A field at the top searches these shelves and the Internet Archive. Anyone can upload there, and only the shelves are checked: what the search finds carries a license that its uploader named, so look at the title's page. It also searches the Internet Archive's freely licensed films, audio and LibriVox audiobooks from the search box. A title's page says why it may be shared. The concerts are read when you press **show live concerts**, at most every half hour. Opening the tab loads up to 16 pictures from archive.org (more after **show all**), which sees your address, also when Mote's lookups are off. Most of it needs the bridge, and a title plays only while somebody is sharing it.
- **Subtitles** finds subtitles for the video that is playing, from OpenSubtitles (through Stremio's public add-on) and Gestdown, and shows them on it. It adds a **subtitles** button under the player. No account is needed.
- **Cast and facts** shows who is in a film or show, whom they play, where else in your library they are, and what is known about it, from Wikidata, Wikipedia and TVmaze. It adds a **cast & facts** button under the player and on the pages of films and shows, and a **people** tab. What tells the story is shown only after you press **show it**. Unless you turn off **look up the whole library** in its settings, it sends the title of everything in your library that counts as a film or show, home videos included, to those sites (and Cinemeta): once, and again every 30 days while nothing is found. A title usually comes from the file name. No account is needed. Run in headless Chrome without the bridge, with five openly licensed titles.
- **Music Visualizer** adds twelve [music visualizations](playing.md#pictures-that-move) to the full-screen player. It has no code and contacts nobody. You can also [write your own](pictures.md).
- **Proxy Finder** looks for free proxies when you press its button, and shows those that answered twice and were not caught tampering. A free proxy is a stranger's computer: it sees your address and what you load, and most are slow or gone soon. None is used before you agree. It needs bridge 0.11 and a browser on the computer the bridge runs on, and is not on the front page of the Android app from Google Play. It was tried by hand once: it found more than ten, and a film did load through one, but too slowly to play.

## Plugins on your other Motes

A bridge names its plugins to the bridges it allowed only while its owner has turned on **tell your other Motes your plugins** (under **settings**, then **network**; off by default, bridge 0.10.1). It tells the id, the version and a checksum. While none does, the section says so; an older bridge and one that keeps it to itself look the same from here.

This is a hint, not a source. The plugin never comes from the other Mote: **review** fetches it from a repository you added, and only then does anything leave this page. When several have it, the first in your list is meant, and the others are named with **review that one**. Many come from Mote's own repository: while you have not added it, **add it** stands above the list. When none of your repositories has a plugin, add the one it comes from, or on the other computer save it in a [library file](files.md#back-up-your-library) and import that here. Updates are never offered from such a hint.

The dialog then says how the package compares: the same one the other Mote says it runs, another version, or the same version with another checksum, which means that it was changed or only packed another way. "The same" does not mean that a plugin is safe. Read what it asks for.

This has been run against a stand-in for the bridge only, never between two real bridges.

## The dialog before installing

The dialog names the plugin, who made it, its version, its license and where it came from. Then it lists what the plugin asks to do, in the sentences below, and which sites it may contact. Read them: the plugin can do nothing that is not on the list. Press **install** to agree, or close the dialog to install nothing.

- "Send requests to the sites listed below and show pictures from them, without your cookies or logins."
- "See your library: names, file lists, what you watched and where you stopped."
- "Add torrents to your library and attach its own notes to items. It cannot remove or rename anything it did not add."
- "Open torrents and links for you to view."
  It does so only after you press something in it.
- "See what is playing and how far along it is."
- "Play, pause, seek, skip and change playback speed."
- "Show subtitles it supplies on the video you are playing."
- "See which files the bridge has on disk."
- "Ask the bridge to fetch (warm) or keep files on disk. It cannot delete anything."
  It does so only after you press something in it.
- "Check how well torrents would stream. This asks public trackers about them, which lets those trackers see your address and which torrents were asked about."
  This is [stream health](playing.md#stream-health); see below.
- "Keep up to 5 MiB of its own data in this browser."
- "Add its own tab, settings, buttons and short messages, drawn with Mote’s own controls."
- "Add results from its sources when you search."
- "Torrents it offers may contact trackers on the sites listed below, which lets those sites see what you download."
  Torrents from it keep up to 4 of its own trackers, on those sites.
- "Sort library items into a new kind, which then moves out of its usual section."
- "Add pictures to the music player, drawn by Mote from shapes it describes. The pictures tell it nothing about what you play."
- "Use the networks listed below through your bridge, with the account you signed in to there. It never sees your login, your address, or who the other people are."
  See [Plugins that name a network](#plugins-that-name-a-network).
- "Have your bridge try free proxies at addresses it names, which shows them your address and can tell them what the plugin knows, and suggest one. None is used before you agree."
  It needs bridge 0.11. Your bridge does the tests, and only after you press something in the plugin. What a free proxy sees of you stands in the question that comes before one is used. Turning off or removing the plugin does not turn off a proxy you agreed to: do that in **settings**, under **torrent traffic**.

A plugin that may check how well torrents would stream (the **health** permission) asks only about torrents it showed you itself, or about your library's items when it may also see your library, at most 50 torrents a request, 6 requests a minute and 200 requests a day (counted from when the page was loaded). It gets the score and how many people share each torrent, never how fast your own connection is. [Privacy](privacy.md#plugins) has the details.

At the bottom, the dialog says what no plugin can do: "Plugins run in a sandbox: they cannot read this page, your other plugins, the bridge or your files. They get only what is listed here." A plugin made only of sources (below) or pictures says instead that it contains no code.

## Plugins that name a network

A plugin can name a network: a way to get files that is not a torrent, which the bridge has to speak. It needs bridge 0.11.1 or newer: the bridge you download, and the one in the Android app, speak [Soulseek](https://www.slsknet.org/). Searching a network needs a plugin that names it. With an older bridge the plugin installs, says "needs bridge 0.11.1 or newer" and offers to update the bridge.

The dialog has a part for each network. In sight are one line with what the plugin may do there (search, look through what others offer, or fetch files after you press something) and the few points that decide it: what others there see, which address they see, whether it is unencrypted, and whether your music is shared. Everything else is under **more**, word for word: what the plugin says about the network, in quotation marks, and all that your bridge says of it, such as whether your password travels unencrypted. What there is to know about risk comes from your bridge and never from the plugin. Where Mote makes the name there itself, the permission reads "Use the networks listed below through your bridge, under a name Mote makes there at the first search. It never sees your login, your address, or who the other people are." Without a bridge that speaks the network the dialog says "This bridge cannot speak to" it, that the bridge needs to be 0.11.1 or newer, or that it needs the bridge.

- An update that names another network, or wants to do more on one, is marked **new**. Other words about a network are marked **changed**.
- Removing or turning off the last plugin that names a network disconnects nothing: it stays signed in, or on, and keeps its row, where you can turn it off. Nothing is searched there any more. An update that no longer names it does the same.
- When you are signed in to a network already, or it is on, the dialog says that the plugin can use it at once.

For a network that is on without a sign-in, a plugin's search with words you typed can be the first one (see [On without a sign-in](bridge.md#on-without-a-sign-in)). You sign in to any other such network, or turn it on, under **settings**, **this mote**: see [Networks beside torrents](bridge.md#networks-beside-torrents). Installing a plugin signs you in nowhere.

What such a plugin can do:

- **Search.** On Mote's search page it can send only words you typed there. When the words came with a link, with a tab that was opened again or from a remote, nothing is sent until you press **search … for these words** on that page. When you press something in its own tab it can search for anything, under your name there. Mote then shows "searches … for" with the words at the search box while it runs, and lists them under the plugin in the plugins section until you reload the page.
- **Fetch.** Before anything is fetched, Mote shows a sheet of its own with the files, their size and whom they come from. Nothing is fetched until you agree there. Its buttons work half a second after your last press, so that quick presses do not agree by themselves. **More from this folder** lists the other files there, to choose from.
- **Nothing more by itself.** The other files of that folder stand in your library too, but Mote does not read them, play on to them or let a plugin fetch them. Press play or download on one to get it.
- It never learns a name: not yours, and not that of the person a file comes from. It sees at most three folder names above a file.
- What was fetched is yours. It stays in your library, and goes on arriving, when you remove the plugin.

This has been run in headless Chrome against a stand-in for the bridge only.

## Updating, turning off, removing

Each installed plugin has a row under **installed**:

- **on** turns it on or off. Turned off, it does not run, and its tabs and results are gone until you turn it on again.
- **access** lists what it may do, its sites and its networks. **settings** holds its own settings, with **save**. A key that the plugin marks as secret is hidden while you type it, and stays out of library files unless you tick **with keys** for one. A setting holds at most 200 characters, a key marked as secret 1,000; a longer one is refused, not cut. An update keeps the key only when it comes from the same repository and still marks the key as secret. Any other copy does not get it (a new zip, the bridge's copy, which any browser paired with that bridge may have replaced, or an older version that does not mark the key yet), and the plugin's line says **needs its key again**. For other plugins, a text setting that reads like a key (a word such as key, token, password or PIN) is treated the same when the source differs. When an update that keeps your key adds a site, the dialog says it may send the key there.
- What a plugin stored for itself stays with it when an update comes from the same repository. For a copy from anywhere else, a zip file or the bridge's copy included, the dialog has a choice, **hand over what the old one stored**, with the size. It is off, and the button then says **update and delete its data**. Without the tick that data is deleted and cannot be brought back, also when you return to the old copy. Cancelling the dialog changes nothing, and the update happens whole or not at all, also when the tab closes half way. Its notes on your library's items stay either way. When a plugin is removed in one tab, or replaced without handing over its data, its copy in every other tab stops as soon as it stores or reads something there, or you change it there; its row then says so, with **reload**. After an update that keeps the data, the old copy in another tab goes on with that data until you reload the tab or change the plugin there. A tab that was open since before Mote checked this does not stop: reload it once.
- A plugin that came from a library file gets no updates until you add its repository. When the file named one, the plugin's row shows the address with **add that repository**. That address is only what the file says: check it first. It is always the project itself: a branch, commit or pull request the file named is left out.
- **update to** a newer version appears when one of your repositories has one. Nothing updates by itself. An update shows the dialog again, and anything it asks for that the old version did not is marked **new**.
- **remove** deletes it, its settings and its own data from this browser, and its copy on the bridge's disk (at once, or the next time the bridge can be reached). You can also remove the torrents it added that you never played or kept.
- **restart** appears when a plugin stopped after an error. A plugin that stopped is not started again by itself, not even when you reload the page.

If the page was opened straight at the plugins section, it starts no plugin and says so, with **start plugins**. That way a plugin that breaks the page can still be removed.

## Searching with plugins

Type in the search box as usual. What your search plugins find stands among your library's results: a copy of something you have joins its card, and each copy names the plugin it came from, with what its site says of it. What fits your words badly stands last, under **also found**. Choose a card, then, for each copy:

- a press on the copy, or **play** for the best one, adds the torrent if needed and plays it. `Esc` calls it off while it is being opened;
- **details** adds it if needed and goes to its page;
- **add** only adds it to your library;
- **its page** opens the site's own page, where the plugin gives one. A remote does not open it.

They get the words you typed, but never `on` and the name of a linked Mote. They are asked once you stop typing for a moment, with three letters or more, or when you press Enter. The same words are not sent again for 10 minutes: what was found is kept that long, in memory only. When one is slow or does not answer, a word beside the filters (at the foot on a phone) says so, with **try again**, and what a plugin said went wrong stands under the results. Plugins are not asked for words only your library can answer, such as `is:watched`, nor while torrent traffic is stopped. **where it searches** turns one off for this search.

With the bridge and its **stream health** setting on, copies in your library are checked for [stream health](playing.md#stream-health) by themselves. Others are not, because a check asks public trackers about torrents the plugin chose: until then **many sources** and **few sources** are the site's own word. Press **check the sources** to check what is shown, for this search only; a new search needs a new press. Then **show in order** sorts the cards anew. A plugin with the **health** permission has its copies checked without the press. One that keeps the plugin's own trackers is never checked until you add it.

Most search plugins need the bridge's **plugin requests** setting (see [The bridge](bridge.md#plugins)): the sites they search usually do not answer a web page directly, so the bridge asks them instead. Those sites then see your address.

## The apps section

A plugin that adds a tab puts it under **apps** in the row of sections. With one such tab, **apps** opens it; with more, it lists them by plugin. Each tab says which plugin it is from.

A tab made of shelves can have a search field at the top. Type and press Enter: it looks through the shelves of that tab first, then asks the sites that plugin searches, and nobody else. The line under the field says which they are, and which shelves can only be searched as far as they are loaded. Mote does not check what such a site finds. When a search reads licenses, a found title's page shows its license, or **No license named in the search.** The search box at the top of Mote still searches everything.

## Sources

A source is a description of one site: what to ask it, and where the torrents are in its answers. Mote reads the description itself and runs no code from it, so a plugin made only of sources can do even less than one with code. You never add a source on its own: it comes inside a plugin, installed as above. The Internet Archive plugin is one.

## What a plugin can never do

- Read or change the page, its address, your library's storage or your other plugins.
- Reach the bridge, your computer or anything on your home network. One limit: without the bridge, a site's name that points to an address on your network is not caught by Mote; then only the browser's own rules stand in the way.
- Reach a site it did not list, or send your cookies or logins.
- Open a torrent, start playing (play, resume, the next or previous file), go to another page, set subtitles, or warm or keep a file, unless you just pressed something in its own tab, results or buttons. Pausing, seeking and changing the speed need no press, for a plugin allowed to control the player. Nor does adding torrents to your library or putting its notes on items, for a plugin allowed to, at most 20 a minute and 200 a day.
- Remove or rename anything in your library that it did not add.

A plugin that sends too much or stops answering is stopped and marked "stopped after an error".
