# Plugins and source definitions

Read this before you change the plugin host, the sandbox, the plugin API, source definitions, `js/host.js` or
anything a plugin is given or can reach. The root `AGENTS.md` has the rules that hold everywhere. Rule 10
stands here word for word: the root file gives it in short form only, and this is the one that binds.

* `PLUGINS.md` is the contract for plugin authors, `SOURCES.md` the format of source definitions.
* The hosts a reference plugin may ask are in the root `AGENTS.md`, under Conventions.
* Known gaps: `gaps-page.md`, under "Plugins".

## Rule 10

10. **Plugins are untrusted code, and the page is the boundary** (PLUGINS.md). Plugin code runs only in
   a Worker inside an `allow-scripts`-only sandboxed iframe under the CSP in `plugin-sandbox.js`
   (`connect-src 'none'`, no eval, workers from blob: only), after `lockdown()`; the worker's script names nothing before that (`runtimeSource`), since a file can leave the function around it; plugin code is never evaluated
   in the page, never given the DOM, the URL fragment, the bridge token or address, library storage or
   Cache Storage. It reaches the page only through the RPC channel (`plugin-rpc.js`: size, rate and
   in-flight limits, timeouts) and the API table in `plugin-api.js`, one permission per call; its UI is
   a view tree checked by `plugin-view.js` and drawn with Mote's own components, text as text. Every
   package passes `plugin-zip.js` / `plugin-package.js` / `plugin-manifest.js` before it is stored,
   whatever its source (zip, repository, bridge disk), and nothing is installed or updated without the
   consent dialog; an update that adds a permission, host, network or use of one asks again (networks: API level 10; `NETWORKS_OFFERED` in `plugin-manifest.js` is true since bridge 0.11.1, the first released one with a driver. Beside an older bridge the page shows nothing of networks but one sentence with the way to update, at a plugin that names one and at a pasted link: `tooOldForNets` in `networks.js`; test/old-bridge-networks.test.js).
   What a plugin does on a network goes through `plugin-networks.js` alone: each call for a declared network and use, a search
   only with typed words or after a press and then shown, a fetch only after Mote's own sheet. Such a search may be the first on a `makesName` network;
   nothing else a plugin does connects it. A plugin gets handles and cut
   paths (`forPlugin`, a list of allowed keys), never a user name, an address, the bridge's words or whether the name is a kept one.
   A plugin never gets a source's name or a network's link; it may hand one in only for a network it names, through the card.
   Free proxies go through `plugin-proxy.js` alone (permission `proxy`, API level 11, with a bridge that has `can.test`, 0.11): a test only on the bridge's own computer and the
   first after a start only after a press, a proxy put to use only by a press in Mote's own dialog, stored as `plugin:<id>`. The plugin gets words and numbers about the addresses it named, never which proxy is in use or why none can be tried. Network access goes only to
   declared https hosts (`plugin-net.js`), without credentials or referrer; through the bridge only via
   `/fetch` with the plugin's declared `hosts` (checked on every redirect), which refuses private addresses.
   Plugin messages are walked as trees with node and depth caps before anything reads them. Every link
   from a plugin goes through `reduceMagnet` / `reduceLink` (`plugin-page.js`): info-hash, plain name and
   `KNOWN_TRACKERS` only (plus, with the `trackers` permission, at most 4 of its own trackers on its declared
   hosts; a source definition's `trackers` field takes the same path via `sourceLink`); never pass a plugin's
   other trackers, web seeds or other URLs to the engine and never merge them into an existing item. Anything the user sees happen (open, play, navigate, warm/keep)
   needs a fresh press in that plugin's own UI (`createActivation`). A field's `change` counts as one only while the field
   is still on the page (`plugin-view.js`): a browser also fires it on a field that a redraw removes. Subtitles, from a plugin or a torrent, reach a
   `<track>` only as a file `toVtt` wrote from `parseSubtitles`' cues, never as the text that was supplied. A plugin that ended badly is not
   auto-started, and a load at the plugins section (`#/settings[/plugins]`, or the old `#/plugins`) starts none. `cast` and `lan` are reserved and refused. The Android app's
   object (`moteHost`, read once by `js/host.js`) carries the bridge's token: only the app's own origin, the top window and an
   own, fixed property count, and no part of it goes into an API call, a link, a log or storage. At that origin without a valid
   one the page shows an error and does not start (`startHost`), and no service worker is ever registered there. Never add an
   API call without a permission, a limit and tests for the refusing case; never widen the sandbox or
   the CSP; a change to any of these needs the hostile-plugin browser check (below) run again.
   `mote.health.check` (permission `health`, API level 3) asks only about torrents the plugin listed itself this session
   (its search results and its views' `{ open }` actions, `createReturned`, 500 per plugin, memory only) or, with
   `library.read`, library items; never one whose reduced link kept the plugin's own trackers (`carriesOwn`); at most 50
   a call, 6 calls a minute and 200 a day (`BUDGETS.health`, cached answers count); `unavailable` without the bridge or
   with its setting off. It gets back only `pluginView` (score, band, seeders, leechers, age): the score is the trackers'
   counts alone (`score({ ...f, own: null, dht: null }, {}, need)`), so it never moves with this connection's
   peak, limit or incoming, with the bridge's own measurements (a watch-history probe otherwise) or with the DHT count of
   the user's deep check; `me` is never in the plugin path. Without `library.read` a listed hash the library holds is
   asked and answered as any listed hash; one the bridge says is `private` (nothing scraped) is answered with what
   the bridge says of a random stand-in hash asked in its place (`standIn`, one per plugin and torrent, memory only;
   `PENDING` on the first ask while the stand-in's first ask goes out), so it follows a dead stranger's real answers,
   trackers answering or not, and the private torrent itself is never scraped; residual: a held public torrent's counts may include its own trackers; `age` counts at most
   from the plugin's own first ask (`firstAsked`) and every answer takes at least `API_LIMITS.healthFloor` (1.6 s), so an
   answer the page already held does not say the user looked at it; a private torrent has no score there. A library item
   is asked about whatever trackers it names (also for tiles and item lines): the bridge is the privacy gate (its info
   dict's `private`, or one it cannot read: no target, state `private`). Health is automatic only for torrents in this
   library (`checkable`'s `inLib`): an item only a linked bridge holds is never asked about. A plugin's result row not in
   the library is checked only when the plugin holds `health` or after the user presses **check the sources** in the
   search, for those words only (`askFindHealth` in app.js, `badgesRow(x, inLib, allowed)`; never a row that kept its own trackers and is not in
   the library): a plugin with only `search` cannot choose hashes this machine sends to public trackers.
   **Source definitions** (SOURCES.md) are a stranger's data run by trusted code (`source-*.js`): they are
   never evaluated, their requests go only through the plugin's `net.fetch`, every address built from or
   read out of an answer is re-checked against the declared hosts, their patterns run only on the
   linear-time engine in `source-regex.js` (never `RegExp`), and every limit in `SOURCE_LIMITS` /
   `RUN_LIMITS` / `DOM_LIMITS` has a test for the refusing case. Never add an expression language, a
   header beyond `HEADERS`, or a way for a definition to name code.

## How to test plugins and source definitions

* **Plugins**: the plugin-*.js modules are plain vitest. `test/pluginkit.js` runs a whole plugin in the
  real host, RPC and runtime with a Node stand-in for the sandbox (`runPlugin`, `fakeDeps`); a plugin's own
  tests use it (`plugins/*/test/*.test.mjs`). The Node stand-in is not a sandbox: the isolation itself
  (CSP, opaque origin, lockdown of the real worker globals) is verified only in headless Chrome, with the
  hostile plugin in `test/fixtures/hostile-plugin` installed from a zip on a port of your own; its tab
  lists every escape it tried, and every line must say blocked. `test/fixtures/throws-plugin` shows the
  page starting normally with a plugin that throws at load.
  `node scripts/plugin-check.mjs [chrome|edge|<path>]` does this check: the hostile plugin's tab and views, files that leave the
  function around them, then that Free to Share, Subtitles and Cast and facts start and answer (every site is stubbed, no bridge).
  By hand, never in CI. Without a bridge the three `mote.health.check` lines are blocked for want of one: they need a stand-in.
* **Source definitions**: every definition needs fixtures (saved answers + expected rows) in its plugin's
  `fixtures/`; `npm run plugins` runs them. Build hostile definitions and answers in the test
  (`test/source-run.test.js`). `node scripts/plugin.mjs live …` asks a real site; never in CI or tests.
