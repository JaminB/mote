# Cast and facts

A code plugin that says who is in a film or show, whom they play, where else in your library you have them,
and what is known about it. Press **cast & facts** under a playing video, or on a film's or a show's page.

* **cast**: the actors with their characters and pictures, and who made it. In the player, an episode's guests
  come first. "in 2 more of yours" means that you have two more titles with that
  person. A name alone is never enough: an actor TVmaze lists without a Wikidata number is counted apart from others of
  that name, until you open that person and Wikidata confirms who it is.
* **about**: the first paragraph about it, where it is set and was filmed, awards, and parts of its Wikipedia
  article to read, with those about what is true listed first.
* What tells the story (the plot, an episode's summary) is marked **spoilers** and shown only after you press
  **show it**. Articles are written by many people, so another section can still give something away.
* Press a person for who they are, their other titles in your library, and what they are known for.
* When several titles have the same name, it asks instead of guessing. **wrong title?** lets you choose, by a
  title or an IMDb id. The choice holds for every file of that title. Two shows of one name are told apart by the
  year in the file name, where there is one.
* The **people** tab (under **apps**) shows the people you have most of, finds one by name, and lists the titles
  that could not be matched.

Nothing is timed to the scene: no free source says who is on the screen at a given moment.

It needs a Mote with plugin API level 6; an older one refuses to install it and says so.

## The whole library

With **look up the whole library** on (the default), every film and show in your library is looked up once,
slowly: one title at a time, at least 6 seconds apart, never more than 40 requests a minute, and whatever you open
goes first. 300 titles take 30 minutes or more. Mote starts a plugin when it is first used after the page was
loaded, so this begins 5 seconds after you first press **cast & facts** or open **people**, and continues the next
time if you close the page. Turned off, a title is looked up only when you open **cast & facts** on it.

When a site asks for a pause, the pass waits and comes back to the same title, at most four times; what was missing
then is asked for again after a week. A title that nothing was found for is sent again after 30 days. What was found is
fetched again after 90 days, when you open it, and the list of a show's episodes after a day when yours is new or not in it.

## Services

None needs an account, a key or a login, and none needs Mote's bridge.

| service | gives | sites contacted | is sent |
|---|---|---|---|
| Cinemeta | which film a title is | `v3-cinemeta.strem.io` | the film's title |
| TVmaze | a show's cast, characters, episodes, guests, pictures | `api.tvmaze.com`, `static.tvmaze.com` | the show's name, then TVmaze's own numbers |
| Wikidata | cast, crew, places, awards, a person's titles | `query.wikidata.org`, `www.wikidata.org` | an IMDb id, a person's number or name; a film's title when Cinemeta does not have it |
| Wikipedia (English) | the texts | `en.wikipedia.org` | the name of an article |
| Wikimedia Commons | pictures of people | `commons.wikimedia.org`, `thumb.wikimedia.org`, `upload.wikimedia.org` | the names of picture files |

Each of them also sees your address (the bridge's, when it carries the request). Through the bridge, a request names the
plugin, its version and `https://mote.watch`, as Wikimedia asks of every program; without it, your browser names itself. Never sent: whole file names,
torrents, what you watched or where you stopped.

**Know what a title is.** Mote usually reads it from the file's or the folder's name, so what is sent is that part of
the name. With **look up the whole library** on, this is done for everything Mote counts as a film or a show, also a
home video it takes for a film ("Our Holiday 2019"): its title goes to Cinemeta and Wikidata as any other does. Each is
sent once, and one that nothing was found for again every 30 days. To keep such titles to yourself, turn the setting
off before you first press **cast & facts**, and press it only on titles you want looked up.

**pictures of people** turns the pictures off.

A request that failed is sent once more after 4 seconds. If that fails too, the screen says what failed: the site, Mote's
bridge, or the connection. What the other sites said is shown. A site that asks for a pause is left alone for that long.

Text from Wikipedia and data from TVmaze are CC BY-SA 4.0, and are named beside the text. Wikidata is CC0. Pictures
from Wikimedia Commons have licences of their own: **picture credits** names the file, the author and the licence of
each. Volunteers write all of this, so it can be wrong, and a picture can be of somebody else.

## What it asks for

* `net`: the nine sites above.
* `ui`: the buttons, the panel, the tab and two settings.
* `player.read`: which film or episode is playing.
* `library.read`: the button on film and show pages, the titles to look up, and "in your library".
* `storage`: what was looked up, in this browser (at most 5 MiB; the titles opened longest ago make room). Two tabs keep each
  other's titles and choices.
* `open`: the **open** button on a title in the **people** tab.

## Tests

```
npx vitest run plugins/xray
```

`host.test.mjs` runs the plugin in Mote's real plugin host, `library.test.mjs` reads libraries through Mote's real
search. The answers in `test/world.mjs` are trimmed from real ones for openly licensed titles (Sintel, Pioneer One);
the rest is invented. No test uses the network.
