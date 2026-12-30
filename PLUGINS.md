# Mote plugins

A plugin adds a search source, a tab, a media type or buttons to Mote. It is a zip file (or a folder
in a git repository) holding `plugin.json` and the files it lists. Mote checks every package before it
is installed, shows what the plugin asks for, and installs nothing without your agreement. Plugins are
kept in this browser and can be removed in one step from **plugins** (the link at the top of the page).

This file is the standard. Everything in it is implemented by the page as of API level 11, but for `networks` (below, level 10), which is not offered yet; the code is in
`js/plugin-*.js`, each with its tests.

A plugin can also be made **without code**: one or more **source definitions**, JSON files that describe
a site (its requests, where the rows and fields are in its answers, how a result is followed to its
torrent) and that Mote reads itself. Such a plugin gets no sandbox at all. The format, the standard
metadata fields and the tooling are in [SOURCES.md](SOURCES.md).

## What a plugin can and cannot do

A plugin is untrusted code. It runs in a **Worker inside a sandboxed iframe**
(`sandbox="allow-scripts"`, an opaque origin) whose Content-Security-Policy forbids every network
request, `eval` and loading scripts (`js/plugin-sandbox.js`). Before the plugin's code runs, the worker's
network, storage and worker constructors are removed, and so are the parts of `navigator` that lead to storage,
locks, devices, permissions and the connection (`js/plugin-runtime.js`). What `navigator` says about the browser and the
computer stays readable, as for any web page: `userAgent`, `userAgentData`, `language`, `hardwareConcurrency`, `gpu` and the like. So a plugin:

* cannot read or change the page, its DOM, its address (the share link in the fragment), its storage,
  its service worker or its caches, or another plugin;
* never sees the bridge's token or address, and cannot name the bridge, this machine or your network: its
  hosts must be public host names (no IP addresses, `localhost` or local suffixes). Through the bridge's
  `/fetch` that also holds for where a name resolves (private, loopback and link-local addresses are
  refused). Without a bridge the page fetches directly and cannot see the resolved address: a public
  name that resolves to a local one is then up to the browser (some, such as recent Chrome, ask you
  before a site reaches your local network);
* can only reach the outside world through `mote.net.fetch`, to the hosts it declared, over https,
  without cookies, credentials or a referrer;
* draws only Mote's own components (a declarative view tree, below); its text is always text, never HTML.

Everything else goes through the host API (`mote.*`), one permission per area. A call without the
permission fails with `permission "x" was not granted`. Messages are checked in size and shape and
rate-limited; a plugin that floods the host, sends an oversized message, or does not answer in time is
stopped and shown as *stopped after an error* with a **restart** button. A broken plugin never stops
the page: Mote starts and works with every plugin crashed.

* **Messages are walked as trees.** Every message from a plugin is checked value by value before the
  host touches it: plain objects, dense arrays, strings, numbers, booleans, null and byte arrays only, at
  most 100,000 values and 64 levels deep, the whole counted as if every shared part were copied (so a
  400-byte message whose parts refer to each other cannot unfold into millions). Anything else stops
  the plugin. The platform delivers a message in one piece first, so one oversized message is still
  copied once (one spike) before it is refused; the second is never read.
* **Parsing has a budget.** `parse.extract` asks for at most 4,000 item × field values and stops after
  250 ms; one plugin may spend at most 1 s parsing in any 5 s.
* **A plugin that ended badly is not started again by itself.** A crash, a timeout or being stopped is
  remembered across page loads; the plugin stays stopped until the user presses **restart**.
* **Safe start.** When the page is opened straight at the plugins section (`#/settings`, `#/settings/plugins`, or the old `#/plugins`), no plugin is started at all (the
  section says so and offers **start plugins**); plugins start when the user leaves the section or
  starts one there. So the plugins section, and **remove**, are always reachable.
* **Nothing visible without a press.** `open`, `player.play` / `resume` / `next` / `prev`,
  `player.subtitles.set` / `offset`,
  `ui.navigate` and `cache.warm` / `keep` work only within 5 s after the user pressed something in that
  plugin's own tab, player panel, search results or torrent buttons, once per press. A plugin with no screen on show
  cannot open or play anything. `ui.navigate` moves only within the plugin's own tab while it is shown.
* **Links from plugins are reduced.** Every magnet, info-hash or share link a plugin hands Mote (search
  results, `open`, `library.add`, a view's `{ open }`) is reduced to its info-hash, a plain name of at
  most 200 characters and only those trackers that are on Mote's own public list (`KNOWN_TRACKERS` in
  `js/codec.js`). Other trackers, web seeds (`ws=`), `xs=`, `as=` and every other parameter are dropped,
  so a plugin can never make the engine contact a host it chose. A torrent already in the library is
  opened as it is: nothing a plugin sends is merged into it. One opt-in exception: with the `trackers`
  permission, up to 4 trackers per link whose host is one of the plugin's declared hosts stay too
  (`http`, `https`, `udp` or `wss`; matched like `net.fetch`, so `*.archive.org` covers
  `bt1.archive.org`). Their addresses are kept plain: a host name of letters, digits and hyphens (no IP
  address, no escapes), no credentials, query or fragment, a path of at most 64 plain characters (`udp`:
  none or `/announce`), and no port below 1024 other than 80 and 443. The plugin's author controls what
  those names resolve to, and the page cannot see DNS: a declared name that resolves to a private or
  loopback address is refused only by the bridge, not by the in-page engine. Web seeds stay dropped either way: Mote never hands them to an engine
  (`buildMagnet` carries trackers only, and the bridge's librqbit ignores `ws=` in a magnet).
* **Additions are bounded and attributed.** `library.add` takes at most 20 items a minute and 200 a day
  per plugin; `cache.warm` / `keep` 10 a minute and 100 an hour. Items a plugin adds (or opens new)
  remember which plugin added them; removing the plugin offers to remove those you never used: never
  played (no resume point), never marked watched, and nothing of them kept, warming or fully cached on
  the bridge. Looking at an item's page does not count, since the plugin's own open button does that.

## Package

* A zip of at most **2 MiB**, at most **200 entries**, at most **8 MiB unpacked**; only stored or
  deflated entries; no encryption, zip64, data descriptors, archive comment or bytes after the end
  record; local headers identical to the central directory; entries in order, packed from the first
  byte to the directory with nothing before, between or after them (as the bridge requires).
* Names: relative, `/`-separated, no `..`, `.`, `\`, `:`, control characters or empty parts; at most
  200 characters; no two names that differ only in case or a trailing `/`; no name that is both a file
  and a folder.
* `plugin.json` at the root, and exactly the files it lists in `files`: nothing more, nothing missing.
* Allowed extensions: `.js .mjs .json .md .txt .svg .png .jpg .webp`. Text files must be UTF-8.

The bridge's plugin store applies the same structural rules, so a package that installs in the
browser can always be copied to the bridge's disk.

## plugin.json

```json
{
  "mote": 1,
  "id": "io.github.you.example",
  "name": "Example",
  "version": "1.0.0",
  "description": "What it does, in a sentence or two.",
  "author": "You",
  "license": "MIT",
  "homepage": "https://github.com/you/example",
  "main": "main.js",
  "files": ["main.js", "lib/parse.js"],
  "permissions": ["net", "search"],
  "hosts": ["example.org", "*.example.net"],
  "contributes": { "search": [{ "id": "items", "label": "example" }] },
  "api": 1
}
```

Unknown fields are refused, so a typo never passes silently.

| field | rule |
|---|---|
| `mote` | `1` |
| `id` | lowercase reverse-DNS name, at most 64 characters, `[a-z0-9]` labels (later labels may contain `-`); the first label must not be a Windows device name (`con`, `prn`, `aux`, `nul`, `com0`–`com9`, `lpt0`–`lpt9`) |
| `name`, `description`, `author`, `license` | text with visible characters and no control, direction (bidi), zero-width or other invisible characters, nor line or paragraph separators (name ≤ 40, description ≤ 300, author ≤ 80). A name or label that reads as Mote's own (`mote`, `home`, `movies`, `shows`, `music`, `audiobooks`, `files`, `plugins`, `search`, `library`, `settings`, `bridge`, `open`, `apps`, `devices`, `libraries`, `nearby`, `sharing`, `everywhere`, `this device`, ignoring case, spaces and punctuation) is refused; `network` and `backup` are refused only where the plugin is not installed yet, so one that already had such a name keeps working and updating, and can be installed again from a library file or the bridge's copy (with the consent dialog) |
| `homepage` | optional, an https address |
| `version` | semver `MAJOR.MINOR.PATCH` (an optional `-pre` part) |
| `main` | the file whose `module.exports` is the plugin; must be in `files`. Left out only by a plugin made of source definitions (SOURCES.md), pictures (docs/pictures.md) or both. With sources it may then ask only for `net`, `search`, `ui`, `trackers`, `health` and `visuals`; with pictures alone only for `visuals`, and it names no `hosts` |
| `files` | every file of the package except `plugin.json` |
| `permissions` | names from the table below |
| `hosts` | host names `net.fetch` and images may use: exact names, or `*.name` for subdomains. No IP addresses, no single-label or local names (`localhost`, `.local`, `.lan`, `.home`, `.internal`, `.test`, `.home.arpa`, ...) nor names that answer with any address (`nip.io`, `sslip.io`, `localtest.me`, `lvh.me`, ...), no wildcard over a country suffix or over a shared-hosting name (`*.github.io`, `*.cloudfront.net`, `*.herokuapp.com`, `*.blogspot.com`, `*.s3.amazonaws.com`, `*.kyoto.jp`, ...: a curated list in `js/plugin-manifest.js`, not the whole public suffix list). At most 16. `*.x` means every site under `x` (never `x` itself), and the install dialog says so |
| `networks` | which networks beside torrents the plugin brings or uses, at most 4 ([Networks](#networks)). Needs the `networks` permission and `"api": 10`: not offered yet |
| `contributes` | what the plugin adds (below) |
| `api` | optional: the lowest API level it needs (this page is level 11: level 2 added `player.subtitles` and actions on the player, level 3 `health`, level 4 `secret` settings, level 5 what SOURCES.md says of `items`, `about`, `reuse`, `onPress` and `bridge`, and `health` without code, level 6 actions on film and show pages, level 7 `show` of SOURCES.md, level 8 `visuals`, level 9 more than 4 of them, level 10 `networks`, not offered yet, level 11 `proxy`). An older page refuses a plugin that asks for more |

## Permissions

The install dialog shows each requested permission in these words.

| permission | what the user reads |
|---|---|
| `net` | Send requests to the sites listed below and show pictures from them, without your cookies or logins. |
| `library.read` | See your library: names, file lists, what you watched and where you stopped. |
| `library.write` | Add torrents to your library and attach its own notes to items. It cannot remove or rename anything it did not add. |
| `open` | Open torrents and links for you to view. |
| `player.read` | See what is playing and how far along it is. |
| `player.control` | Play, pause, seek, skip and change playback speed. |
| `player.subtitles` | Show subtitles it supplies on the video you are playing. |
| `cache.read` | See which files the bridge has on disk. |
| `cache.write` | Ask the bridge to fetch (warm) or keep files on disk. It cannot delete anything. |
| `health` | Check how well torrents would stream. This asks public trackers about them, which lets those trackers see your address and which torrents were asked about. A plugin without code may ask too (level 5): its items' screens then say how many share them |
| `storage` | Keep up to 5 MiB of its own data in this browser. |
| `ui` | Add its own tab, settings, buttons and short messages, drawn with Mote's own controls. |
| `search` | Add results from its sources when you search. |
| `trackers` | Torrents it offers may contact trackers on the sites listed below, which lets those sites see what you download. Needs `hosts` |
| `media` | Sort library items into a new kind, which then moves out of its usual section. |
| `visuals` | Add pictures to the music player, drawn by Mote from shapes it describes. The pictures tell it nothing about what you play. Needs `"api": 8` |
| `networks` | Use the networks listed below through your bridge, with the account you signed in to there. It never sees your login, your address, or who the other people are. Needs `"api": 10`: not offered yet |
| `proxy` | Have your bridge try free proxies at addresses it names, which shows them your address and can tell them what the plugin knows, and suggest one. None is used before you agree. Needs `ui` and `"api": 11` ([Proxies](#proxies)) |

Parsing HTML and XML (`mote.parse`) needs no permission.

**Reserved:** `cast` (casting to a device) and `lan` (reaching devices on your network) are known names
that every page refuses today with a clear message. They are kept for a later version; nothing in this
version implements them.

An update that asks for a permission, host, network or use of a network the installed version did not have shows the dialog
again, with the new items marked. Every update dialog says what it replaces (name, version and where it
came from), and warns before an older version or a package from a different source replaces the
installed one. Nothing is ever installed or updated automatically.

## Networks

A **network** is a way to get files that is not a torrent. The bridge has to speak it: a plugin names networks, it cannot
bring the code for one. **`networks` belongs to API level 10 and is not offered yet,** though this page's level is higher: the released bridge speaks one
(the Play Store app speaks none), but a plugin that names a network is still refused as needing a newer Mote (`NETWORKS_OFFERED` in `js/plugin-manifest.js`). The page has the calls, and they are tested against a stand-in for the bridge only.

```json
"api": 10,
"permissions": ["networks"],
"networks": [{
  "id": "example",
  "name": "Example",
  "about": "People who share music from their own computers.",
  "use": ["search", "browse", "fetch"]
}]
```

| key | rule |
|---|---|
| `id` | the bridge's word for the network: a lowercase letter, then 1 to 15 lowercase letters or digits; each network once |
| `name` | at most 40 characters, the text rules of the plugin's own `name`, and none of Mote's own names |
| `about` | at most 160 characters: one sentence that says what the network is |
| `use` | one or more of `search`, `browse` (look through what one person or server offers) and `fetch`, each once |

A plugin without code cannot name a network. The dialog shows `name` and `about` in quotation marks, as the plugin's words, and a
line of Mote's for each use. Everything about risk comes from the bridge: whether a password or the files travel
unencrypted, whether files can be checked, what others there see, whether signing in shares your music, and who runs
it. A plugin has no key for any of that. Without a bridge that speaks the network the dialog says so instead.

A network can have links of its own. With the `open` permission, `mote.open(link)` hands one in, right after a press:
Mote shows its card only if the link is of a network your manifest names, and nothing goes there before the user presses
on the card. The call answers the same whatever comes of it, and no call tells you what a link says.

Installing never turns a network on and never signs in. An update that adds a network or a use asks again, with the
new lines marked; another `name` or `about` is marked as changed. When the last plugin that names a network is
removed or turned off, Mote turns that network off at the bridge first. An update that drops a network no other plugin
names ends it too, and its dialog says so. A bridge that does not answer never keeps a plugin installed or on: the dialog says
what stays on there, and Mote turns it off when that bridge answers this browser again.

### The calls

All on `mote.networks`, with the `networks` permission, and only for the networks and uses the manifest names. A **press** is a
fresh one in the plugin's own screen; it covers one call.

| call | rule |
|---|---|
| `list()` -> `[{ id, name, state, can, ordered, sources, kinds, account, line, checks }]` | `state`: `ready`, or `unavailable`, `off`, `signed-out`, `connecting`, `refused`, `stopped`. In every state but `ready` the other calls answer `unavailable` |
| `search(id, query, { kind }?)` -> `{ search }` | 2 to 120 characters; `kind` `'audio'` (default) or `'any'`. Allowed once inside `search()` in round 0, with words the user typed into Mote's search field and no others, each sent as it was typed (words that came with a link or an address are refused with `activation` until the user presses Mote's button for them); or after a press, with any words that can be seen: Mote then shows them while the search runs, and lists them in the plugin's row. Two open at once, a third closes the oldest. 6 a minute, 60 an hour, 300 a day |
| `results(search, { after, limit, wait }?)` -> `{ items, next, done, cut, people }` | rows in the order they came; `after`: the `next` of the call before; `wait` up to 10,000 ms for the first new row. 60 a minute |
| `close(search)` | stops it and forgets its rows |
| `browse(at, { after }?)` -> `{ folder, from, name, path, files, folders, next }` | `at`: a folder (`nd_…`), a person or server (`np_…`), or `{ network: id }` for the top of a network that has one. `name` is empty where it could be a person's. A press covers that place and its further pages for a minute. 10 a minute, 100 a day |
| `fetch(what, { keep, play }?)` -> `{ h, name, files: [{ file, i }] }` | one folder, or 1 to 200 files of one folder. A press, and then Mote's own sheet, where the user agrees: a refusal is `activation`. A folder of more than 2,000 files is refused. `keep` needs `cache.write` too, `play` `player.control`. 10 a minute, 100 an hour, and none while 64 files of the plugin are unfinished |
| `transfers()` -> `[{ h, i, file, name, state, have, length, speed, eta, place, why, moved }]` | what this plugin fetched since it started. 30 a minute |
| `cancel(h, i?)` | only files this plugin started, that are not done and that the user did not choose otherwise since |

A row is `{ file, from, folder, name, path, size, ext, audio, free, speed, queue, checked, have }`. `path` has at most the last three
folder names, and `audio` is what the other side claims. `file`, `from` and `folder` are **handles**: they say nothing about
what they stand for, work only for the plugin that got them, and are gone (`not-found`) when it stops, when the page is
reloaded or after two hours without use. What lasts is `{ h, i }` of the library item that `fetch` made: `player.play` works on its files that are whole, chosen, or
started by the user, `cache.warm` and `cache.keep` on those that are whole or chosen. For any other they fail with `permission`: ask with `fetch`. A plugin never gets a
user name, the owner's or anybody else's, nor an address.

`mote.on('networks', fn)` tells `{ type: 'state', id, state }`, `{ type: 'results', search, count, done }` and
`{ type: 'transfer', h, i, state, have, length, place, why }`, the last two at most once a second for each search and file. A file
goes from `asking` through `queued` and `fetching` to one of `done`, `failed` and `cancelled`; it is `stopped` while the network is.
Events are hints: `results` and `transfers()` have everything. Ignore keys, states and types you do not know.

**Rows that Mote fetches.** A search result may have `net: <file or folder>` in place of `magnet` or `link`, and a `tile`, an `item` or a
`button` the action `{ net: <file or folder> }` (not in a panel). Both need the use `fetch`. A press opens Mote's sheet with **play**,
**download** and **keep**, and the plugin hears nothing of it.

**Answers that come bit by bit.** `search()` also gets `round`, 0 at first. When its answer has `again` (1,000 to 5,000 ms), Mote calls it
again after that time while the section is on screen, with `round` one higher, at most 30 times, and the new rows replace the old. With
`notice: <state>` Mote says in its own words which of your networks is not ready, and in what state it really is. Do not search on a timer: what you send goes out under the user's name.

## Proxies

A plugin with `proxy` can look for free SOCKS5 proxies for the user. It reads the lists itself (`net.fetch`); the bridge tries the
addresses, and only Mote's own dialog puts one to use. **`proxy` needs API level 11.** It works
with a bridge that can do it (0.11), on the bridge's own computer; anywhere else both calls fail with `unavailable`.

`proxy.test(step, [{ host, port }, …])` tries one step at each address and answers in the order of the list. `host` is an IPv4
address in numbers, never a name, and `port` 1024 or above. The first call after the page was loaded, or the plugin started, needs a
**press** (a fresh one, as `open` does); those after it do not. An empty list asks nothing and only begins, also while another test runs:
call that at the press, then read your lists. One call runs at a time, for all plugins together (`limit` meanwhile),
at most 12 a minute, and one can take a minute: never wait for it inside `event()`, which has 10 s.

| `step` | addresses | what is tried | beside `ok` |
|---|---|---|---|
| `greet` | up to 32 | is it a SOCKS5 proxy that wants no login? | `ms` |
| `check` | up to 8 | does it lead to two known sites, and are their certificates their own? | `ms`, `sites`: how many of the two were reached, 1 or 2 |
| `rate` | 1 | how fast does a file of 256 KiB come through it, and is it that file? | `ms`, `kbit`: at least so many kbit/s, in steps |

`is` in each result: `ok`; `no-answer`, `not-socks5`, `needs-login`; `no-route` (it leads nowhere), `unknown` (could not be judged),
`short` (the file did not come whole); `swapped`, `changed` (caught: the certificate or the file was another's); `rests` (tried a short
while ago, so nothing was sent; `again`: seconds until it can be; no fault of anybody's); `not-allowed` (an address or port that is never tried); `busy` (named
twice in the call); `held` (torrents are stopped, or held to a VPN or a proxy: no proxy can be tried now) and `not-now` (this computer's own
trouble). `greet-first`: `check` and `rate` go only where a proxy answered a greeting in the last 24 hours, as far as this run of the bridge knows;
greet it, then ask again. After these three nothing is known about the address: do not count it as a miss. How long an address rests is in
`bridge/API.md`, "Looking for proxies". `ok` means "not caught", never "safe": say it so.

`proxy.propose({ host, port })` needs a press each time. Mote asks in its own words whether to use that proxy, tries it once more, and answers
`set`, `declined` or `failed`. The plugin is never told why it failed, nor which proxy is in use.
A proxy that was set stays set when the plugin is turned off or removed: torrents never go back to the normal connection by themselves.
The user turns it off under **settings**, **torrent traffic**.

What a test tells others: whoever is at an address sees the user's address, and which address and port you have tried is itself a message
that somebody there can read. So a plugin with `proxy` can tell a stranger what it knows, also one that is not among its `hosts`; the
permission's words say so.

## Contributions

| `contributes.` | entries | needs | what it adds |
|---|---|---|---|
| `search` | ≤ 4 `{ id, label }` | `search` | a section of results on Mote's search page, after the library's own, named after the plugin |
| `tabs` | ≤ 2 `{ id, label }` | `ui` | a tab under the apps pivot (a sub-pivot there, and a line on `#/apps`), attributed, at `#/x/<plugin id>/<tab id>/...` |
| `media` | ≤ 2 `{ id, label, tab?, from }` | `media` (+ `library.read`) | a media type: items the plugin claims leave `from` (`music`, `movies`, `shows`, `audiobooks`) while it is on |
| `settings` | ≤ 16 `{ key, label, type, default, options?, hint?, secret? }` | `ui` | a settings form in the plugins section; `type` is `text`, `number`, `toggle` or `select`; `secret` for a key (below) |
| `actions` | ≤ 4 `{ id, label, on }` | `ui` (+ `player.read` for `player`, `library.read` for `item`) | `on: "torrent"`: a button on a torrent's page. `on: "player"`: a button under a playing video, which opens the plugin's panel (below). `on: "item"` (with `"api": 6`): a button on a film's or a show's page, which opens the same panel |
| `sources` | ≤ 8 `.json` files of the package | `net` | source definitions Mote runs itself ([SOURCES.md](SOURCES.md)). A `search` entry may add `"source": "<definition id>"`, and a tab may be `"shelves": [{ "source", "list" }]` (≤ 6) instead of code |
| `visuals` | ≤ 12 `.json` files of the package (more than 4 need `"api": 9`) | `visuals` | pictures for the playing view, each a scene of shapes that Mote draws and moves ([docs/pictures.md](docs/pictures.md)). Mote decides how fast a shape may follow the sound, so that nothing flashes; the plugin gets nothing back, and with code beside them neither does the code |

**A setting that holds a key.** Mark an API key, a token or a password `"secret": true`, with `"api": 4` in the
manifest (an older page then says it needs a newer Mote). Only a `text` setting can be secret, and it has no
`default`: a package is not a place for a key. Mote then hides it while it is typed, and leaves it out of library files
unless the user ticks **with keys** for that one file. The file then names the
setting, never its value, so that an import can ask for it. A file never fills or overwrites a key typed in
here, but replacing the plugin with a copy from another source deletes that key, and the dialog says so before. An
update gets the key only from the same repository and
only while the setting stays marked; otherwise it is blank and the user is asked to type it in again. Keep the setting's
`key` and its mark between versions. A `text` setting holds at most 200 characters, a secret one 1,000; a longer value
is refused, never cut. It is never in the bridge's copy, which holds packages only.
`settings.get()` gives your code the value as before: do not put it in a view, a notice, an item's notes or an error's
text. `npm run plugins` notes a text setting that reads like a key and is not marked.

```json
"api": 4,
"contributes": { "settings": [{ "key": "apiKey", "label": "API key", "type": "text", "secret": true }] }
```

## Code

Plugin code is CommonJS-style: `main` sets `module.exports`, and `require('./lib/x.js')` loads the
package's own `.js` and `.json` files (nothing else can be required). Everything is bundled into the
worker's one script when the plugin starts; plugins start the first time they are needed.

The exports the host calls, each async, each optional:

```js
module.exports = {
  // contributes.search: -> { items: [{ title, subtitle?, meta?: [text], magnet?, link?, image?, size?, year? }], more? }
  //   `query` holds the search's plain words: Mote's own field words are taken out of it before you get them,
  //   and `kind` ('movie', 'show', 'album', 'audiobook' or 'other'), `year` (a string) and `res` (a
  //   resolution as Mote spells it: '720p', '1080p', '2160p') carry what the search named beside them, each
  //   null when it named none (a range, a negation or two of them)
  //   a plugin with `networks` also gets `round`, and may answer `net` rows, `again` and `notice` (Networks, above)
  async search ({ provider, query, page, kind, year, res }) {},
  // contributes.tabs: -> a view tree
  async view ({ tab, path, query }) {},
  // an `event` action in the plugin's view (or a form submit); the view is drawn again afterwards
  async event ({ tab, path, event, value, values }) {},
  // contributes.media: [{ h, name, size, files: [{ i, path, size, kind, title, artist, album, track, dur }] }]
  //   -> [{ h, kind: <media id> | null, data? }]   (data: a small object kept on the item for you)
  async classify ({ media, items }) {},
  // contributes.actions on "player" and "item": view({ panel, at, h, i, opened, media, showing, path: '', query: {} }) and
  //   event({ panel, at, h, i, opened, media, showing, event, value, values }), where panel is the action's id
  // contributes.actions on "torrent": -> optional text shown as a message
  async action ({ action, h }) {}
}
```

The host API, on the global `mote` (every call returns a promise):

| call | permission |
|---|---|
| `parse.text(html)`, `parse.links(html, base)`, `parse.extract(input, spec)` | none (an inert parser on the host; no scripts run, nothing loads) |
| `net.fetch(url | { url, method, headers, body, as, maxBytes, timeoutMs })` | `net`; https, declared hosts only; `as`: `text`, `json` or `bytes`; a `user-agent` header is sent only through the bridge (else it is in the answer's `dropped`) |
| `library.query(text, { limit })`, `library.get(h, { files })`, `library.annotated()` | `library.read` |
| `library.add({ magnet, name })`, `library.annotate(h, data)` | `library.write` |
| `open(link)` | `open`, and a press (above); an unknown torrent becomes a library item, as when you open one |
| `player.state()` | `player.read` |
| `player.play({ h, i, at?, rate? })`, `pause()`, `resume()`, `seek(t)`, `rate(r)`, `next()`, `prev()` | `player.control`; for a song `next` and `prev` follow the queue, shuffle and repeat, and `prev` starts it again after 3 s, as the dock's buttons do. Both also work while a song is loading, and return true when something is in the dock or on its way there; `player.state()` still names the song before it then, or `null` |
| `player.subtitles.set({ h, i, text, label, lang?, offset? })` -> `{ cues, dropped }`, `.offset(seconds)`, `.clear()` | `player.subtitles`; `set` and `offset` need a press |
| `cache.state(h)` / `cache.warm(h, i)`, `cache.keep(h, i)` | `cache.read` / `cache.write` |
| `health.check([hash or magnet, …])` -> `[{ h, score, band, seeders, leechers, age }]` | `health`; no press needed (below) |
| `storage.get/set/delete/keys/usage` | `storage` |
| `ui.toast(text)`, `ui.refresh()`, `ui.navigate(path)` | `ui` |
| `networks.list`, `search`, `results`, `close`, `browse`, `fetch`, `transfers`, `cancel` | `networks`; level 10, not offered yet ([The calls](#the-calls)) |
| `proxy.test(step, list)`, `proxy.propose({ host, port })` | `proxy`; level 11 ([Proxies](#proxies)) |
| `settings.get()` | none |
| `on(name, fn)`: `library`, `player`, `route`, `settings`, `networks` | the read permission of that area |

`net.fetch` limits: URLs ≤ 4096 characters, request bodies ≤ 256 KiB, responses 2 MiB by default and
8 MiB at most, 15 s timeout by default and 30 s at most, 60 requests a minute and 2 at once per plugin.
Without the bridge, requests go from the page with `credentials: "omit"`, no referrer and no redirects
(the site must allow cross-origin requests). With a bridge that offers `/fetch`, they go through the
bridge, which refuses private, loopback and link-local addresses (and sends them through the owner's proxy, if one is set
in a bridge from 0.11 on: that proxy then looks the names up). Every request carries the plugin's
declared hosts (`"hosts"` in `POST /fetch`, `bridge/API.md`): the bridge checks the address and every
redirect hop against them and contacts nothing off the list; the page checks the final address again.
A refused request gets one of a few fixed messages: never the bridge's own text, an address it
resolved, or where a redirect pointed. When the bridge itself was closed or is starting again, the error is
`failed` with the message `the bridge did not answer`; the request is not sent from the page instead.

**Stream health** (`health.check`, API level 3): how well each torrent would stream through the bridge, the
same 0-100 score the page shows (docs/playing.md, "Stream health"). Give at most 50 info-hashes or magnet
links. The answer lists each torrent asked about once: `score` (0-100, or `null` when nothing is known yet:
asked for the first time, a tracker still answering, or a private torrent), `band` (`well`, `should`,
`buffer`, `unlikely`, `nobody`, or `null`), `seeders` and `leechers` (the largest counts the trackers gave,
`null` when none answered) and `age` (seconds since they answered, counted at most from this plugin's
own first ask about that torrent). A score that is `null` because the trackers had not answered yet is
usually there when asked again a few seconds later. The score is the trackers' counts alone, worked out for a
typical connection: it does not change with this connection's speed, limit or incoming connections, with the
bridge having fetched the torrent before, or with a DHT count the user's own **check again** fetched, so it can
tell the plugin none of them. Never more than that.

* Only torrents the plugin listed itself in this session (its search results and the `{ open }` actions of
  its views, the last 500), and, with `library.read`, items in the library. Any other hash is left out
  without a word; a list with nothing left fails with `limit`.
* Never a torrent that kept some of the plugin's own trackers (the `trackers` permission), as a result row
  or in the magnet given: it may be a private torrent. A private torrent the bridge knows is never asked
  about anywhere; with `library.read` it answers `score: null`, without it as below.
* A library item is scored for its own largest file only with `library.read`; otherwise every torrent is
  scored for 1 MiB/s.
* Without `library.read`, a torrent the plugin listed that is also in the library is answered as any torrent
  it listed: asked of the bridge as the page asks it, with the same score, counts and age rules. One that is
  private (the bridge reads that from its info dict and scrapes nothing) is answered as a torrent nobody
  shares: the page asks the public trackers, in its place, about a random info-hash it made up for this
  plugin and torrent, and gives the plugin that answer (all `null` at first, then `nobody` with an age that
  grows, or still `null` while no tracker answers), so it reads exactly as a stranger's torrent nobody
  shares. The private torrent itself is never asked about anywhere. What still differs: the counts of a library torrent may include its own
  trackers' answers, so they can be a little higher than a stranger would see. That is a weak hint, not a
  way to tell that it is in the library.
* A library item is asked about whatever trackers it names: the bridge reads its info dict and never asks
  about a private one (nor one whose info dict it cannot read). A torrent the bridge does not hold cannot
  be known to be private, so it is asked about at public trackers.
* At most 6 calls a minute and 200 a day per plugin, answered from the page's memory or not (both counted
  from when the page was loaded).
* An answer takes at least 1.6 s, also when the page already held it, so how fast it comes does not tell
  whether you looked at the torrent. What still can: the first answer about a torrent nobody asked about
  lately is more often `pending`.
* Fails with `unavailable` without the bridge, when the bridge is older than stream health, or when
  **stream health** is off in the bridge's settings.

The bridge, not the plugin, chooses which public trackers to ask (its own lists, `bridge/API.md`, "Stream
health"): a plugin names no host. The page itself badges a plugin's result rows, only for the rows on
screen and only with **stream health** on in the bridge's settings:

* A row that is in the library is checked like any library tile.
* Any other row is asked about at public trackers only when the plugin holds `health` (its consent names the
  trackers), or after the user presses **check health** on that results section. One press checks the rows
  then on screen, those scrolled to later and those loaded with **more**, for that search only; a new search needs a new press. So a
  plugin with only `search` cannot choose hashes that this machine then sends to public trackers.
* Never a row that kept the plugin's own trackers and is not in the library.

Once rows may be checked, the section offers **sort: health** (score, then seeders, then the plugin's
order). The plugin is told nothing of the marks; only `mote.health.check` gives a plugin answers.

## Views

A tab's screen is a tree of plain JSON objects. Components: `stack`, `row`, `heading`, `text`, `back`,
`detail`, `shelf`, `tile`, `list`, `item`, `button`, `link`, `chips`, `notice`, `empty`, `meter`,
`image`, `tabs`, `form`, `input`, `select`, `toggle` (properties in `js/plugin-view.js`). Unknown
components or properties are refused: there is no `style`, `class`, `html` or event-handler property.
Images are `data:` images, `asset:<file>` from the package, `thumb:<hash>[:<file>]` (library thumbnails,
with `library.read`), or https images on the declared hosts on the default port. Raster types only.
At most 120 pictures a screen. With a bridge that fetches, pictures come through it (no cookies exist
there; at most 1 MiB, PNG, JPEG, WebP or GIF) into `blob:` addresses. A tab, a panel or a
search's section that is drawn again asks for each picture once (at most 240 are held, one whose fetch failed, or whose site was
busy, is tried again by a drawing 30 seconds later); they are released when it closes. Without a bridge they load with `crossorigin="anonymous"` and no referrer: no cookies are sent,
and a site that does not allow cross-origin use (the Internet Archive's thumbnails, for one) shows no
picture. Actions are `"name"` / `{ event, value }` (calls `event`), `{ route: "a/b" }` (a path in the
plugin's tab), `{ open: link }` (needs `open`; the link is reduced as above) and
`{ play: { h, i }, at }` (needs `player.control`), and `{ net: handle }` ([Networks](#networks)). A `shelf`, `tile` or `detail` may be `square` or `portrait` (2:3); a
`shelf`, a `heading` or a `form` may have a line under it (`about`), a `form` may stand in one row (`inline`), and a shelf, while it has no tiles yet, `waiting`: empty tiles, and these words
for screen readers. `poster:` images and `{ page }` links are for the shelves Mote draws from source definitions.

When a screen is drawn again (after an `event`, or by `ui.refresh()`), Mote keeps what the user changed in a named
field since its value last went to the plugin, and puts focus back on the same field or button; otherwise a field
shows the `value` the view gives it. A field's `action` runs when the user changes it, not when the screen it is
on is replaced: a refresh is never a press.

## The player panel

An action with `"on": "player"` is a button under the video. Pressing it opens a dialog over the video, which
keeps playing, and Mote draws the plugin's view tree in it: `view({ panel, at, h, i, opened, media, showing, ... })`, where `panel` is
the action's id, `at` is `player`, `h` and `i` name the file, and `media` says what Mote knows about it: `{ name, file, size, type,
title, year, show, season, episode, epTitle, dur, imdb }`, null where it knows nothing (`type` is `movie`,
`episode` or `extra`). `showing` is the plugin's own subtitles on this video, `{ label, offset }`, or null when it
has none; go by it rather than by what the plugin remembers, since tracks end when the video is closed. Another
plugin's are never told. Presses go to `event({ panel, at, h, i, opened, media, showing, event, value, values })` and the panel is drawn again,
as it is by `ui.refresh()`. It has no address of its own: `{ route }` actions do nothing, and `{ open }` and
`{ play }` are refused, since they would close the video. The panel closes when the file changes.
`opened` is a plain count of the panels opened since the page was loaded: the same number for every drawing and press
of one opening, a new one when the user opens the panel again.
`player.state()` and the `player` event are about the audio dock only, not the video.

An action with `"on": "item"` is a button on the page of a film or a show that is in the user's own library, and
opens the same panel: `at` is `item`, `h`, `i` and `media` name the file the page's play button starts (of a show,
an episode of it), and `showing` is null. It closes when the user goes to another page.

`player.subtitles.set` puts one track per plugin on that video, shown at once in place of any other; a second
`set` replaces it. `text` is SRT or WebVTT of at most 400,000 characters and 10,000 cues. Mote reads the times
and the words and writes its own file: `<i>`, `<b>` and `<u>` stay, and every other tag, style, region, note and
position is left out; numeric and common named character references (`&#39;`, `&eacute;`) are read. Cues with
impossible times, no text or more than 1,000 characters without their tags are skipped (`dropped`).
`label` (≤ 60 characters) is what the player's subtitle menu shows, with the plugin's name; `lang` is a tag such
as `en`; `offset` moves every cue by up to 600 seconds either way. `offset(seconds)` moves the track that is on
(from its own times, not from the last offset) and `clear()` removes it; the subtitles that were on before come
back, unless the user has changed them since. Limits: 10 `set` calls a minute, reading them counts as parsing
(at most 1 s in any 5 s), and
tracks from at most 4 plugins on one video. `set` fails with `not-found` when `{ h, i }` is not the video on
screen, so an answer that arrives after the user moved on is never shown on the wrong one. A press lasts 5 s: when
a download took longer, `set` fails with `activation`; keep the text and ask for one more press. A track set
before the video has loaded is kept and shown when it has. Tracks end with the video, when the plugin is turned off or removed, and are not remembered by Mote.

## Storage

Each plugin's package and settings are kept in Mote's IndexedDB database (`mote`, stores `plugins`,
`pdata`, `pmeta`); its own data (`storage`) is kept in `pdata` under its id, at most 5 MiB and 1000 keys.
Notes a media type leaves on library items (`data` from `classify`, and `library.annotate`) are part of
the library (≤ 4 KiB per plugin per item) and sync with it. Removing a plugin deletes its package,
settings, data, tabs and search sections, and its copy on the bridge's disk; you choose whether its notes
on library items stay.

An update from the same repository keeps the data. A package from any other source, a new zip or the bridge's copy
included, starts without it unless the user ticks **hand over what the old one stored**: the old data is deleted in the
same step that stores the new package. So do not count on data being there, and check its shape when you read it: with
the tick, another author's version may have written it.

## Disk copies (bridge)

With a bridge that offers a plugin store, every install and removal is copied to the bridge's disk
(`<data>/plugins/<id>.zip`), and packages there that this browser does not have, or has in an older
version, are offered in the plugins section. Offered packages go through the same checks and the same
install dialog. A removal made in this browser while the bridge is away is applied when it is back.

## Repositories

A git repository (or any https folder) is a plugin repository when it has `mote-plugins.json` at its
root:

```json
{ "mote": 1, "name": "my plugins", "plugins": [ { "id": "io.github.you.example", "path": "plugins/example" } ] }
```

Each `path` is a folder holding `plugin.json` and its files, exactly as in a zip. Add a repository in the
plugins section as `github.com/owner/repo[@ref]`, `gitlab.com/group/project[@ref]`, or an https address
of the folder holding `mote-plugins.json` (`http://127.0.0.1:<port>/` is accepted for developing
locally). Mote lists what the repository offers and installs or updates from it on request, with the
same checks and dialog. GitHub repositories are read from `raw.githubusercontent.com`; GitLab's raw
files may not allow cross-origin requests, in which case they need the bridge.

This repository is one: `github.com/JaminB/mote` offers the reference plugins in `plugins/`.

## Writing a plugin

```
node scripts/plugin.mjs validate plugins/example     # the page's own checks, and every source fixture
node scripts/plugin.mjs pack plugins/example out.zip # a package, checked and read back
node scripts/plugin.mjs dry-run plugins/example <fixture.json>   # a source definition against saved answers
node scripts/plugin.mjs live plugins/example <source> search <words>   # against the real site (by hand)
```

`npm run check` validates every plugin listed in this repository's `mote-plugins.json`, and runs every
source definition's fixtures (SOURCES.md, "testing"). Set `MOTE_PLUGINS_REPO=<folder>` to validate
another plugin repository with the same checks. A plugin's tests
live in its folder (`plugins/<name>/test/*.test.mjs`) and run with `npm test`; `test/pluginkit.js` runs a
plugin in the real host with a faked page (`runPlugin`, `fakeDeps`).

Reference plugins:

* `plugins/archive-search`: **Free to Share**, with **no code**: four source definitions, fixtures for each. Open movies,
  classic films, Prelinger films and audiobooks written out, etree.org's newest concerts from its feed, and a search of the Internet Archive (films,
  audio and LibriVox audiobooks; only items with a torrent and a public domain mark or Creative Commons license, most
  downloaded first). It asks for `trackers`: the definitions name the Archive's (`http://bt1.archive.org:6969/announce` and
  `bt2`, what the items' `.torrent` files announce to; the metadata API does not list them) and etree's, without which
  their torrents find no peers. Web seeds are not sent. These torrents are shared over BitTorrent, not WebRTC, so in
  practice they play through the bridge, and only while somebody shares them. `health` tells how many share an open
  movie; the public trackers know nothing of torrents with trackers of their own, so of the others nothing is said.
* `plugins/proxy-finder` (**Proxy Finder**): free SOCKS5 proxies from public lists, tried by the bridge at a press. How it chooses stands in one file,
  `method.json`, that the code follows and its own page shows.
* `plugins/music-visualizer` (**Music Visualizer**): twelve music visualizations for the playing view, with **no code**. Its first id,
  `io.github.jaminb.visuals-example`, is retired as the one below.

Audiobooks were a plugin (`io.github.jaminb.audiobooks`) and are now a section of Mote itself. That id is
retired: it cannot be installed, and a copy already installed is listed as not needed and never runs.

* `plugins/subtitles`: a **code** plugin with a button on the player that searches for subtitles for the playing
  video and shows the one picked at once (`on: "player"`, `player.subtitles`). OpenSubtitles through Stremio's
  public add-on, and Gestdown for shows; no account or key. Searches run detached, and a download is waited for
  only as long as the press lasts: the pattern for anything slower than a call may be.
* `plugins/xray` (**Cast and facts**): a **code** plugin with a button on the player and on film and show pages
  (`on: "player"` and `on: "item"`) that shows who is in it, who they play, where else in the library they are, and
  what is known about it, with a **people** tab over the whole library. It keeps what it looked up in its own
  storage, draws from there first, and looks the rest up behind the screen in one paced queue. Metadata and
  pictures from Wikidata, Wikipedia, Wikimedia Commons, TVmaze and Cinemeta; no account or key.

Plugins must follow Mote's content rule: never bundle, link or hard-code copyrighted content or sites
that exist to distribute it. `plugins/subtitles` is an approved exception, and the sites
`plugins/xray` may ask for metadata are listed (both in CLAUDE.md, conventions).
