# Source definitions

A **source definition** is a JSON file that describes a site completely: which requests to send, where
the rows are in each answer, how each standard field is read out of a row, and how a result is followed
to its detail page or `.torrent` file. Mote reads the file and does the work itself
(`js/source-run.js`). A definition is data, never code. There is no expression language and no way to
name a function, only the fixed keys and transforms listed here. Anything else is refused when the
plugin is installed, with the reason.

A plugin can be made of definitions only. Such a plugin has no `main`, and it gets no sandbox, no
worker and no message channel. It still asks for permissions and shows the install dialog. A plugin
with code can use definitions as well, for some of its search providers or tabs. The plugin standard
itself (package, permissions, hosts, repositories) is [PLUGINS.md](PLUGINS.md).

* [A plugin of definitions](#a-plugin-of-definitions)
* [The format, key by key](#the-format-key-by-key)
* [Values and paths](#values-and-paths)
* [Transforms](#transforms)
* [Conditions](#conditions)
* [Standard fields](#standard-fields)
* [Where results go](#where-results-go)
* [Limits and the security model](#limits-and-the-security-model)
* [Testing: fixtures, dry runs, live runs](#testing-fixtures-dry-runs-live-runs)
* [A worked example](#a-worked-example)

## A plugin of definitions

```json
{
  "mote": 1,
  "id": "io.github.you.example-site",
  "name": "Example site",
  "version": "1.0.0",
  "description": "Search example.org's open-licensed films.",
  "author": "You",
  "license": "MIT",
  "files": ["sources/example.json", "README.md"],
  "permissions": ["net", "search", "ui"],
  "hosts": ["example.org"],
  "contributes": {
    "sources": ["sources/example.json"],
    "search": [{ "id": "films", "label": "example.org", "source": "example" }],
    "tabs": [{ "id": "browse", "label": "example", "shelves": [{ "source": "example", "list": "latest" }] }]
  }
}
```

* `contributes.sources` lists up to 8 definition files (`.json`, in `files`). They need `net`.
* A `search` entry with `"source": "<definition id>"` is served from that definition's `search`. In a
  plugin without `main`, an entry without `source` uses the definition whose id is the entry's id.
* A tab with `"shelves"` (1 to 6 `{ source, list }`) is drawn by Mote: one shelf per list, and each
  tile opens an item screen with **play** and **add to library**. No code is needed.
* A plugin without `main` may ask only for `net`, `search`, `ui`, `trackers` and `health` (an item's screen then
  says how many people share it, where the public trackers can know), must ask for `net`, and can have
  only tabs made of shelves (no media types, actions or settings). The install dialog says *This plugin
  contains no code*.

## The format, key by key

Unknown keys are refused everywhere, so a typo never passes silently. A file is at most 64 KiB.

### Top level

| key | required | rule |
|---|---|---|
| `mote-source` | yes | `1`, the version of this format |
| `id` | yes | short lowercase name (`[a-z][a-z0-9-]{0,31}`), unique within the plugin |
| `name` | yes | text, ≤ 40 characters |
| `description` | yes | text, ≤ 300 characters |
| `language` | no | language code of the site (`en`, `pt-BR`) |
| `kinds` | yes | the kinds of result the site has: `movie show season episode album track audiobook other` |
| `delay` | no | milliseconds between two requests to this site (0 to 60000). On top of the plugin's own rate limits |
| `requests` | yes | 1 to 8 named requests (below). Not needed when every list is written out (`items`) and there is no `search` or `detail` |
| `search` | one of these two | a query (below), used when the user searches |
| `lists` | one of these two | 1 to 8 named queries with a `label`: browse lists, shown as shelves |
| `detail` | no | 1 or 2 detail steps (below): how one result is completed |

### Requests

```json
"search": {
  "url": "https://example.org/api/search",
  "method": "GET",
  "query": { "q": "{query}", "page": "{page}", "fields": ["title", "year"] },
  "headers": { "accept": "application/json" },
  "response": "json",
  "maxBytes": 2097152
}
```

| key | rule |
|---|---|
| `url` | `https://<host>/<path>`, where the host is one of the plugin's `hosts` and has no port or credentials. `{slots}` may appear **in the path only**, and each is filled as exactly one percent-encoded segment. A `?query` or `#fragment` is refused: parameters go in `query`. `.` or `..` segments are refused. Alternatively, the whole URL is a single `{row.<field>}` slot, for detail steps that follow an address read from an answer. That address must be https on a declared host and is checked when it is used |
| `method` | `GET` (default) or `POST` |
| `query` | parameters added to the address. A value is a template or a number; a list repeats the parameter. At most 32 |
| `form` / `json` | the POST body: form-encoded, or a flat JSON object of strings. Use one, not both, and only with POST |
| `headers` | only `accept` and `accept-language` (one line each). Never cookies, authorization or anything else |
| `response` | `json`, `html`, `xml` or `text`. The answer is read as declared, and an answer of another kind is refused rather than guessed at |
| `maxBytes` | 1 KiB to 8 MiB (default 2 MiB). html and xml are read up to 2 MiB |

**Slots.** A query can use `{query}` (the user's words), `{page}`, `{offset}`, `{cursor}` (from paging),
`{kind}` and `{sort}` (from `kinds` / `sorts`), `{year}` and `{res}` (one `year:` or `res:`/`resolution:`
filter from the search words; a range, a negation or two of them leave them empty), and its own `vars`.
A definition owns the site's own syntax: a var that reads `{year}` can put a `prefix` on it behind an `if` on
it, so the clause appears only when there is a year (archive-search does exactly this; the Archive has no
resolution field to query, so `{res}` goes unused there). A detail step can use `{row.<field>}`, any field the
listing or an earlier step extracted. A slot that names anything else is refused when the plugin is checked.
A path slot whose value is empty or only dots stops the request.

### Queries (`search` and each list)

```json
"search": {
  "request": "search",
  "vars": { "terms": { "var": "query", "pipe": [{ "remove": "()\":" }] } },
  "kinds": { "*": "", "movie": "type:film", "audiobook": "type:audiobook" },
  "sorts": { "*": "relevance", "new": "date desc" },
  "paging": { "type": "page", "start": 1, "total": "$.total", "max": 10 },
  "rows": "results",
  "keep": [{ "field": "title", "contains": "{query}" }],
  "limit": 50,
  "fields": { "title": "name", "year": "year", "infoHash": "btih" }
}
```

| key | rule |
|---|---|
| `request` | the name of a request |
| `vars` | up to 16 values, worked out before the request from `{ "var": … }`, `{ "const": … }` or `{ "first": [...] }` with a `pipe`. Usable as `{name}` in the request. A var of your own cannot be named after a built-in slot (`query`, `page`, `offset`, `cursor`, `kind`, `sort`, `year`, `res`). In a search, a var made from `query` that comes out empty (the words were only operators or brackets) ends the search with no results and no request |
| `kinds` | Mote's kind → the text for `{kind}`. `*` is used when no kind is asked for. A kind the map lacks means the site has nothing of it, and no request is sent |
| `sorts` | sort name → the text for `{sort}`. `*` is the default |
| `paging` | how pages work (below). Without it, there is one page |
| `rows` | where the rows are: a path for json, a CSS selector for html and xml. A `text` answer has no rows |
| `keep` | up to 8 conditions a row must meet. With `keep`, up to 2000 rows are looked at, until `limit` are kept |
| `limit` | rows taken from one answer, 1 to 100 (default 50) |
| `fields` | 1 to 32 standard fields, each a value. `title` is required, and a row without a title is dropped |
| `label`, `kind` | lists only: the shelf's name (≤ 32 characters), and the kind asked for |

**Paging.**

| `type` | the request uses | more pages when |
|---|---|---|
| `page` | `{page}`, counted from `start` (0 or 1, default 1) | `total` (a value) is more than the pages read × `size` (default `limit`), or else a full page came back |
| `offset` | `{offset}` = (page − 1) × `size` (required) | as above |
| `cursor` | `{cursor}`, from the previous answer's `from` value | `from` has a value. Page *n* can only be read after page *n − 1* |
| `next` | the address in the previous answer's `from` | `from` is an https address on a declared host (relative ones are resolved against the answer). Anything else ends the listing |

`max` is the most pages ever read, 1 to 20 (default 5). `from` and `total` are read from the answer's
root.

A **list** takes these as well:

| key | rule |
|---|---|
| `label` | required: its name, ≤ 32 characters |
| `kind` | the kind of what it holds |
| `about` | a line under its heading, ≤ 200 characters: say why its titles may be shared |
| `show` | 4 to 50: how many of its titles are shown on one day (below). Needs `items`, or `reuse` without `onPress`; API level 7 |
| `reuse` | 60 to 86400 seconds: how long one answer serves (below). Such a list has one page |
| `onPress` | `true`: the site is asked only when the user presses the shelf's button. Needs `reuse` |
| `bridge` | `true`: the site cannot be read from a web page (no CORS); without the bridge the shelf says so and asks nothing |

**A site that wants few requests.** With `reuse`, Mote keeps the answer in this browser, with its own notes about the
plugin: every tab and every reload uses it until it is that old, and only then may the site be asked again, with
`if-modified-since` when the bridge asks. Two tabs never ask at the same time. After an error of the site the list waits
twice as long, after a 429 or 503 four times; when the site never answered (offline, the bridge busy), five minutes. The
shelf says when it may be asked again; nothing is tried again by itself. With `onPress` an item's address asks nothing: a title that is
not kept is no longer listed. Without it, a title that is not kept is asked for by its id (the `detail` request), except
during a pause. A `.torrent` is fetched only when the user plays or adds that item, once, also after a reload;
one that failed waits as the list does, also after a reload. A 429 or 503, for the list or for a `.torrent`, stops both. The
rows are kept without their file lists; an answer over 1 MiB is refused.

**A different choice each day.** With `show`, a list longer than that shows as many of its titles, others the next day,
until each has had its turn; when `show` is more than half of the list, some are there two days running. When a `reuse`
list gets a new answer, the choice may change within the day. The date on the device decides, so it is the same all day and for everybody with that date,
and it costs no request. **show all** shows the rest, and the tab's search finds every one. A list with `reuse` and
without `onPress` is asked when the tab is opened, and by a later look at it once its answer is that old.

**Titles written into the definition.** A list with `items` instead of `request` asks no site: 1 to 50 objects of
standard fields, each with a `title` and an `infoHash`, checked like the fields of an answer. Besides `items` it takes
only `label`, `kind` and `about`. When the definition has a `detail`, a press reads it first, so the torrent can be the
one the site has today; if the site does not answer, the `infoHash` written down is used.

```json
"lists": { "chosen": { "label": "classic films", "kind": "movie", "about": "Why these are free to share.",
  "items": [{ "id": "one", "title": "One", "year": 1940, "infoHash": "…", "license": "…", "imdb": "tt0000001" }] } }
```

### Detail steps

```json
"detail": [
  { "request": "item", "fields": { "summary": "description", "infoHash": "files[*].btih" }, "listing": 0 },
  { "request": "file", "rows": "torrent", "fields": { "size": "length" }, "when": "size" }
]
```

A result often lacks something in the listing: its description, its info-hash, or its file list. Detail
steps fetch those **only when the user presses open or add** (lazily), one or two requests in order.
Each step adds the fields it finds, and fields already present stay.

| key | rule |
|---|---|
| `request` | a request whose slots are `{row.<field>}` only |
| `rows` | optional: the first row matching this path or selector is the context for `fields` |
| `fields` | the fields this step adds. They can refer to listing fields with `{ "field": … }` |
| `when` | optional: a standard field. The step runs only while that field is still missing |
| `listing` | first step only, 0 to 10 (default 0): also run the detail for the first *n* rows of every listing, so the list shows what only the detail page has. Each row costs one more request, which is why it is explicit and capped |

When the result still has no `infoHash` but has a `torrent` address, Mote fetches the `.torrent` file
(from a declared host, at most 2 MiB) and computes the v1 info-hash itself (SHA-1 of the bencoded
`info` dictionary). It also takes `size` and `files` from the file when they are missing. Trackers,
web seeds and comments in the file are discarded unread. A v2-only torrent is refused, because Mote
finds torrents by their v1 hash.

## Values and paths

A field (or var, condition subject, `total`, `from`) is a **value**. A plain string is a path for a
json answer and a CSS selector for html and xml. Written out, a value has exactly one source:

| source | meaning |
|---|---|
| `{ "path": "a.b[0]" }` | a JSON path (below) from the current row (or `$` from the answer's root) |
| `{ "select": "td.size", "attr": "href", "all": true }` | the text (or `attr`) of the first element matching the selector inside the row, or of every match with `all` (≤ 100). `attr` alone reads the row element's own attribute |
| `{ "const": "movie" }` | a fixed text, number or true/false, or a list of up to 8 short texts (`{ "const": ["https://a", "https://b"] }`) for a field that takes a list |
| `{ "var": "query" }` | a var (`query`, `page`, … or the query's own vars) |
| `{ "field": "title" }` | a field listed before this one |
| `{ "first": [v1, v2, …] }` | the first of 2 to 6 values that is not empty |
| `{ "each": { "rows": …, "fields": { … } } }` | `cast` (`name`, `role`) and `files` (`path`, `size`) only: a list of objects, one per row |

Any value may add `"pipe": [transforms]` (applied in order) and `"if": [conditions]`. When a condition
fails the value is left out. In `if`, a condition without a `field` or `value` tests the value itself.

**JSON paths.** Steps are separated by `.` and written as `name`, `[n]` (from the end when negative),
`[*]` (every item of a list, or every value of an object), or `["any key"]`. `$` at the start means the
answer's root. At most 16 steps and two `[*]`. Only an object's own keys are read. A path with `[*]`
gives a list of every match, and one without gives the first match. Only text, numbers and true/false
come out (objects are never values).

**CSS selectors** (`js/source-dom.js`, the same in the page and in Node): type, `*`, `#id`, `.class`,
attributes `[a] [a=v] [a~=v] [a|=v] [a^=v] [a$=v] [a*=v]` (with ` i` for any case), combinators
(descendant, `>`, `+`, `~`), lists (`a, b`), `:first-child :last-child :nth-child(An+B|odd|even)
:nth-of-type() :not(simple) :scope`. XML names keep their case (`media\:title` for a prefixed name).
`:hover`, `:has()` and other dynamic pseudo-classes are refused.

## Transforms

A transform is a name, or `{ "name": argument }`. At most 16 in one pipe. On a list, a transform
applies to each item unless it is a list transform.

| transform | argument | what it does | example |
|---|---|---|---|
| `trim` | | strip spaces at both ends | `" a "` → `"a"` |
| `collapse` | | runs of whitespace → one space | `"a \n b"` → `"a b"` |
| `lower` / `upper` | | change case | |
| `text` | | HTML → its text (entities decoded, tags dropped) | `"<p>a &amp; b</p>"` → `"a & b"` |
| `prefix` / `suffix` | text | add text before or after | `{ "prefix": "https://example.org" }` |
| `remove` | characters | remove each of these characters | `{ "remove": "()[]" }` |
| `replace` | `[from, to]` or `{ pattern, with, flags }` | literal replace-all, or a pattern with `$1`–`$9` in `with` | `{ "replace": { "pattern": "^(\\w+), (\\w+)$", "with": "$2 $1" } }` |
| `match` | pattern or `{ pattern, group, flags, all }` | the first match's group (default: group 1 if there is one, else the whole match). With `all`, every match | `{ "match": "\\((\\d{4})\\)" }` |
| `split` | separator | text → list (parts trimmed, empty parts dropped) | `{ "split": ";" }` |
| `join` | separator | list → text | `{ "join": ", " }` |
| `pick` | position | one item of a list (`0` first, `-1` last) | `{ "pick": -1 }` |
| `first` / `last` | | the first or last item of a list | |
| `limit` | n | the first n items of a list | `{ "limit": 10 }` |
| `truncate` | n | the first n characters | |
| `unique` | | drop repeated items | |
| `compact` | | drop empty items | |
| `count` | | the number of items | |
| `number` | optional `{ thousands, decimal }` | the first number in the text | `"1.234,5"` with `{ "thousands": ".", "decimal": "," }` → `1234.5` |
| `size` | optional `"si"` or `"binary"` (default) | `"1.4 GB"`, `"700 MiB"` → bytes | `"1.4 GB"` → `1503238554` |
| `date` | optional format or list of formats | a date: `iso`, `rfc2822`, `epoch`, `epoch-ms`, `relative` (`"2 days ago"`, `"yesterday"`), or a pattern of `YYYY MM M DD D MMM MMMM HH H mm ss` | `{ "date": "DD/MM/YYYY" }` |
| `duration` | | `"1:35:00"`, `"95 min"`, `"PT1H35M"`, `"1h 35m"` → seconds | |
| `url` | | resolve against the answer's address. http(s) only | `"/t/1"` → `"https://example.org/t/1"` |
| `infohash` | | the info-hash in a magnet or the first 40-hex run | |
| `map` | `{ site value: standard value }` | translate, ignoring case. `"*"` covers anything else, and without it the value passes unchanged | `{ "map": { "films": "movie", "*": "other" } }` |
| `default` | value | used when the value is empty | `{ "default": "other" }` |
| `test` | a condition | true or false | `{ "test": { "matches": "^LibriVox" } }` |
| `filter` | a condition | keep the list items that meet it | `{ "filter": { "matches": "^fav-", "not": true } }` |

### Patterns

Patterns (`replace`, `match`, `matches`) use Mote's own linear-time engine (`js/source-regex.js`), never
the browser's `RegExp`. It supports literals, `.`, classes `[a-z] [^…]`, `\d \w \s \D \W \S \b \B`,
`\t \n \r \uXXXX \xXX`, groups `( )` and `(?: )`, `|`, greedy and lazy `* + ? {n} {n,} {n,m}` (m ≤ 100),
`^ $`, and the flag `i`. Backreferences, lookahead and lookbehind are refused (they cannot run in linear
time). A pattern is at most 200 characters, 9 groups and 1000 compiled instructions. It reads at most
16 KiB of text per value and has a step budget per answer. A pattern that runs out of steps stops the
answer with *a pattern in the definition took too much work*.

**Why not the browser's RegExp.** JavaScript's engine backtracks: `(a+)+b` against 30 `a`s takes
seconds, and against 16 KiB it never ends, freezing the page. A definition comes from a stranger, so its
patterns go only to an engine whose running time is bounded by pattern size × text size (a Pike VM, as
in RE2). The tests run `(a+)+b`, `(a|aa)*c`, `(\d*)*x`, `(x+x+)+y`, `(.*a){20}` and `\d*\d*\d*\d*\d*\d*z`
against 16,000 characters. Each finishes in milliseconds (`test/source-regex.test.js`).

## Conditions

Used in `keep`, `if`, `test` and `filter`. A condition has exactly one test:

| test | meaning |
|---|---|
| `"present": true` / `false` | has a value / has none |
| `"equals": x` | equal to x, ignoring case |
| `"in": [x, y]` | equal to one of these (≤ 50), ignoring case |
| `"above": n` / `"below": n` | a number above or below n |
| `"contains": "{query}"` | contains every word of this text (it may use vars) |
| `"matches": pattern` | matches the pattern (with `"flags": "i"` to ignore case) |

Add `"not": true` to invert. In `keep` and `if`, `"field": name` tests a field already extracted, and
`"value": {…}` tests another value of the row.

## Standard fields

Every definition maps its site onto these fields. They follow how a media library is organised (kind,
title and year, people, series structure, artwork, external ids) and match what Mote infers from file
names (`js/infer.js`, `js/naming.js`), so supplied and inferred metadata line up. Every value is brought
to its normal form when it is read. A value that does not fit is dropped and reported (dry runs print
it). `js/source-fields.js` is the reference.

| group | field | type and normal form | kept on the item |
|---|---|---|---|
| work | `kind` | one of `movie show season episode album track audiobook other` | yes |
| | `title`, `originalTitle`, `sortTitle` | text ≤ 200 | yes |
| | `year` | 1800–2200 (from a number, a date or a leading year) | yes |
| | `released` | `YYYY`, `YYYY-MM` or `YYYY-MM-DD` | yes |
| | `summary` | text ≤ 2000 | yes (shortened to fit) |
| | `tagline` | text ≤ 200 | yes |
| | `genres` | ≤ 10 texts (`;`-separated text is split), duplicates dropped | yes |
| | `collections` | ≤ 10 texts | yes |
| | `runtime` | seconds | yes |
| | `contentRating` | text ≤ 16 | yes |
| | `language` | ISO 639-1 (`en`, from `en`, `eng`, `English`, `en-GB`) | yes |
| | `country` | ISO 3166 alpha-2, upper case | yes |
| | `studio`, `network` | text ≤ 100 | yes |
| | `license` | text ≤ 200 (a name or a license address) | yes |
| people | `directors`, `writers` | ≤ 10 names | yes |
| | `cast` | ≤ 20 `{ name, role? }` | yes |
| | `artist`, `albumArtist`, `author`, `narrator` | name ≤ 100 | yes |
| structure | `show`, `episodeTitle`, `album`, `series` | text ≤ 200 | yes |
| | `season`, `episode`, `absoluteEpisode`, `disc`, `track` | whole numbers | yes |
| | `seriesIndex` | number (books: 1, 2.5) | yes |
| artwork | `poster`, `backdrop`, `thumb` | https address on a declared host | yes |
| ids | `imdb` | `tt` + 7–10 digits | yes |
| | `tmdb`, `tvdb` | whole numbers | yes |
| | `musicbrainz` | UUID, lower case | yes |
| | `isbn` | ISBN-10 or -13 with a valid check digit, no dashes | yes |
| | `id` | the site's own id, text ≤ 200 | yes |
| | `url` | the item's page: https on a declared host | yes |
| release | `resolution` | `2160p 1440p 1080p 720p 576p 480p` (from `4K`, `FHD`, `1920x1080`, …) | yes |
| | `source` | `WEB-DL WEBRip BluRay BDRip BRRip HDTV DVDRip DVD HDRip Remux CAM TS VHS Film Digital` | yes |
| | `videoCodec` | `x264 x265 hevc av1 vp9 vp8 xvid divx mpeg2 mpeg4 theora` | yes |
| | `audioCodec` | `AAC AC3 EAC3 DTS DTS-HD DTS-HD-MA TRUEHD ATMOS FLAC OPUS MP3 VORBIS PCM ALAC DD5.1` | yes |
| | `hdr` | `HDR HDR10 HDR10+ DOLBY VISION HLG` | yes |
| | `releaseGroup` | text ≤ 40 | yes |
| | `size` | bytes | yes |
| | `uploaded` | ISO date or `…T…Z` time | yes |
| | `files` | ≤ 1000 `{ path, size? }` | no (the torrent's own file list replaces it) |
| | `seeders`, `leechers` | whole numbers | no (they change by the minute) |
| | `infoHash` | 40 lower-case hex (from hex or base32) | no (it is the item's key) |
| link | `magnet` | a `magnet:?` link. Its hash becomes `infoHash`; everything else is dropped | no |
| | `torrent` | https address of a `.torrent` file on a declared host | no |
| | `trackers` | the site's own tracker addresses (up to 8 candidates, constant or read from the answer). Honoured only when the plugin has the `trackers` permission: see *Links* below | no |

## Where results go

* **Search.** Each result is shown in the plugin's section of Mote's search page with one row model:
  title, the person (author, artist, studio, …) and summary, kind / resolution / language / runtime,
  size, year, picture. **open** and **add** act on its info-hash. A result whose info-hash is only on
  its detail page or in its `.torrent` gets the detail on the press (*fetching…*).
* **Shelves.** A tab of shelves is there at once, and each list comes into it when it is read, with **more** when
  there is another page. A tile opens an item screen (people, year, runtime, language, genres, summary) with **play**
  (**open** for kind `other`) and **add to library**, the license in words, and a link to its page (`url`). When every
  title of a list has an `imdb` id, they stand as posters, the ones Mote shows in movies, and only while its lookups are
  on; without them the title's own `poster`, else its name. Covers of
  audiobooks and albums are square. A list of albums without any pictures is drawn as rows: person, title, source.
* **Search in the tab.** A tab of shelves has a field when one of the plugin's definitions has a `search`. On Enter or a
  press, never while typing, Mote first shows what matches on the tab's shelves (every title it has of them, without a
  request), then asks this plugin's own sources, each with **more**. The words are in the address, so back and reload
  bring the search again, and a title's address runs it again too, then asks for the title by its id if it is not in the
  answer. The plugin needs the `search` permission for the field. `kind:` and `year:` work as in Mote's search. The line under the field says what is searched,
  that Mote has not checked what is found, and, for a source with a `license` among its search's `fields`, to look at a title's
  page for it (a found title without one says **No license named in the search.**),
  and names a source of the tab's shelves that has no `search`: only what was loaded of it is looked through.
* **The library.** Adding (or opening a new item) stores the result's fields as the plugin's note on the
  item (`{ "md": { … } }`, at most 4 KiB). Only fields marked *kept* above are stored. If the record is
  too big, the summary is shortened (2000 → 1000 → 500 → 200 characters, then dropped), and then
  fields are given up in this order: `cast collections writers tagline backdrop thumb directors genres
  originalTitle sortTitle license studio network releaseGroup uploaded url id poster`. A typical
  Internet Archive record is 500–1500 bytes, so nothing is dropped. The note syncs with the library and
  is removed with the plugin. Only the page writes it: a plugin's own code cannot put `md` in a note
  (`library.annotate` refuses it), and only the note of the plugin that added the item counts. It is
  checked again each time it is read: links and pictures must still be on that plugin's declared hosts.
  If the plugin is removed and its notes kept, the record stays as plain text metadata, without links
  or pictures, and the user's own identify still overrides it.
* **The catalog** uses the stored record. The order of precedence is: **the file name < what the source
  supplied < the files' embedded tags < the user's own identify**. A `movie` record names a torrent with
  one feature film (title, year, ids, and an *about*: summary, genres, directors, runtime); one film in several
  formats, files of one folder with the same name (`film.mpeg`, `film.mp4`, `film_512kb.mp4`), counts as one. `show` /
  `season` name its episodes' show. `episode` names a single video. `album` / `audiobook` name the audio
  files' album and album artist (an audiobook's author, with genre *Audiobook*); an
  `audiobook` record also puts the files in the audiobooks section, with its narrator and series. `track` names a single
  audio file. A record that does not fit the files (a movie record on a torrent with three films)
  changes nothing. The torrent's page shows the stored record under *about*, with which plugin supplied
  it.

## Limits and the security model

The definition is checked in full when the plugin is installed (and again by `scripts/plugin.mjs` and
CI). Nothing in it is ever executed.

* **Network.** Every request goes through the plugin's own network path (`js/plugin-net.js`): declared
  hosts only, https, no cookies, credentials or referrer, no redirect off the declared hosts, the
  plugin's rate and concurrency limits, plus the definition's `delay`. Requests to one site are made
  one at a time.
* **Addresses.** A request template's host is fixed and checked against the plugin's hosts. Slot values
  are percent-encoded inside one path segment (`/ ? # @ :` cannot escape it), and values that are only
  dots are refused. Every address taken from an answer (next page, detail link, `.torrent`, picture,
  page link) is checked again: https, no port or credentials, on a declared host. Otherwise it is
  dropped (a next page ends the listing, a detail request is refused).
* **Links.** Results reach the library only as an info-hash, the title as its name and trackers. Open
  and add build a magnet from `infoHash`, `title` and `trackers` (`sourceLink` in `plugin-page.js`) and
  pass it through `reduceMagnet`, the same rule as for plugin code: trackers on Mote's public list stay;
  a site's own trackers stay only when the plugin has the `trackers` permission, at most 4 per link, on
  the plugin's declared hosts (`*.example.org` covers `tracker.example.org`), `http`, `https`, `udp` or
  `wss`, no IP address, no credentials. Everything else, web seeds included, is dropped. A definition
  that has a `trackers` field is refused at install when the plugin does not ask for `trackers` or
  declares no hosts. The `magnet` field gives only its hash: its own trackers are not used.
* **Work.** At most 100 rows from one answer (2000 looked at with `keep`), 20 pages, a detail fan-out of
  10, 2 detail steps, 8 requests, and 32 fields. Reading one answer (parsing and every value) has 1 s on
  the clock. Patterns have a step budget. HTML and XML are parsed by Mote's own parser: at most 2 MiB,
  100,000 elements, and nesting beyond 256 levels flattened. A larger answer is refused (*larger than …
  KiB*), and a match-all selector still yields at most 100 rows.
* **One run.** A search, a list or a detail is one run with one budget: 60 s of wall time (a `delay`
  counts against it), 32 requests and 16 MiB of answers. When it runs out, the work left (detail requests
  of a fan-out) is skipped and the rows found so far are the answer; a run that cannot make its first
  request ends with the reason. A newer search for the same provider stops the one before it, leaving the
  search and plugin screens stops every run, and stopping or removing the plugin stops its runs, each at
  its next request or row. Rows are read with a pause for the page between them. One pattern call stops
  after about 50 ms of steps, and the run's 1 s clock is consulted inside long matches too. The work of one
  answer is bounded by its size, not by what a definition makes of it: a selector has at most 8 parts and
  costs at most (elements × parts), every transform's text is capped at 100,000 characters and a list at
  1000 entries and 1 MiB, values are nested at most 16 deep, and a pattern that repeats something that
  matches nothing (`(?:)*`, `(?:^){50}`) is refused, as is one whose compiled form would be too large.
* **Why not a Worker.** The interpreter runs on the page's thread. A Worker would turn a stuck loop
  into one that can be killed, but every loop here is bounded by the limits above and checks the clock
  (selector matching, pattern steps, list transforms), so the longest stall is about one answer's 1 s.
  Moving it would mean shipping parsed documents and every result across a message boundary and a second
  copy of the network path; the bounds are the guarantee, and a Worker would only be a second line.
* **Torrent files.** Only canonical bencoding is read: keys in order and never twice, no lengths with
  leading zeros (with two `info` keys the hash and the name could come from different dictionaries).
  The size and file list a `.torrent` gives go through the same checks and caps as any field.
* **Fixed paths.** A request template's path may not contain `\` or an escaped `.`, `/` or
  `\` (`%2e`, `%2f`, `%5c`): the address parser would turn them into `/` and `..`.
* **Names.** Names a definition or a site chooses (request, list, field and attribute names, tag names,
  entities) are only ever looked up as the object's own keys, so `constructor` or `__proto__` is just
  an unknown name (`test/proto-keys.test.js`).
* **Author tooling.** `scripts/plugin.mjs` reads only regular files inside the plugin (or repository)
  directory, reached through no symbolic link, so a pull request cannot have it pack or print a file
  elsewhere on the machine. The private plugin repository's CI runs only Mote's own tooling and its own
  scripts: plugins there are definitions and fixtures, and nothing in a plugin is executed.
* **Wrong answers.** A json request answered with a web page, an xml request answered with HTML or JSON,
  an html request answered with JSON, a status other than 200, or a cut-off answer is refused with the
  reason, never guessed at.

## Testing: fixtures, dry runs, live runs

Every definition needs at least one **fixture**: a saved answer from the site and what must come out of
it. Fixtures live in the plugin's `fixtures/` folder, which is not packed into the zip.

```json
{
  "mote-fixture": 1,
  "source": "example",
  "run": "search",
  "input": { "query": "sintel", "kind": "movie" },
  "responses": [{ "file": "answers/search-sintel-1.json", "url": "https://example.org/api/search?q=sintel&page=1" }],
  "expect": { "count": 4, "more": true, "items": [{ "title": "Sintel", "year": 2010 }] }
}
```

`run` is `search`, `list` (`input: { list }`) or `detail` (`input: { fields }`). Answers are served in
order. Each request is first checked against the plugin's hosts as in the page, and against `url` when
it is given. `expect` takes `count`, `more`, `items` (the first rows, the fields listed must match),
`fields` (for a detail), or `error` (text the error must contain). The `status` and `type` of a response
can be set to test failures.

```
node scripts/plugin.mjs validate plugins/example          # checks the plugin and runs every fixture
node scripts/plugin.mjs dry-run plugins/example search-sintel.json
node scripts/plugin.mjs dry-run plugins/example example search sintel --response saved.json
node scripts/plugin.mjs live plugins/example example search sintel --detail
node scripts/plugin.mjs live plugins/example example list latest --save list-latest
```

`dry-run` runs a definition against saved answers and prints the requests and fields (no network).
`live` asks the real site through the same checks and prints what came out. It is for people writing a
definition, never for CI. `--save` writes the answers and a fixture whose expectations are what was
seen. Trim the saved answers to a few rows before committing them, and check that the expectations
are right.

## A worked example

A site with a JSON search API and HTML item pages that link to `.torrent` files:

```json
{
  "mote-source": 1,
  "id": "example",
  "name": "Example",
  "description": "Open-licensed films on example.org.",
  "kinds": ["movie", "other"],
  "delay": 500,
  "requests": {
    "search": { "url": "https://example.org/api/search", "query": { "q": "{query}", "type": "{kind}", "page": "{page}" }, "response": "json" },
    "latest": { "url": "https://example.org/api/latest", "response": "json" },
    "page": { "url": "{row.url}", "response": "html" }
  },
  "search": {
    "request": "search",
    "kinds": { "*": "all", "movie": "film" },
    "paging": { "type": "page", "total": "$.total", "max": 10 },
    "rows": "results",
    "fields": {
      "title": "title",
      "year": { "path": "date", "pipe": [{ "match": "^(\\d{4})" }] },
      "kind": { "path": "type", "pipe": [{ "map": { "film": "movie", "*": "other" } }] },
      "directors": { "path": "credits[*].name", "if": [{ "field": "kind", "equals": "movie" }] },
      "size": { "path": "size", "pipe": ["size"] },
      "url": { "path": "link", "pipe": ["url"] }
    }
  },
  "lists": {
    "latest": { "request": "latest", "label": "new films", "kind": "movie", "rows": "items", "limit": 30, "fields": { "title": "title", "url": "link" } }
  },
  "detail": {
    "request": "page",
    "fields": {
      "summary": { "select": "div.description", "pipe": ["collapse"] },
      "license": { "select": "a[rel=license]", "attr": "href" },
      "torrent": { "select": "a[href$='.torrent']", "attr": "href", "pipe": ["url"] }
    }
  }
}
```

The real definitions are worth reading:

* `plugins/archive-search/sources` (this repository, the plugin **Free to Share**). `openmovies.json` and `classics.json`
  are written out, the second with a detail step for the torrent. `etree.json` reads the feed of etree.org's tracker, on a
  press and at most every half hour, and links back to each show's page. It is used with the site's agreement (December
  2026), within these limits: the feed and the `.torrent` of a show somebody opens, nothing else; keep them if you
  change it. `archive.json` is the Internet Archive's JSON search
  and metadata APIs. It shows kinds, sort, `vars` that clean the user's words, page paging with a
  total, `if` that maps one site field (`creator`) to different standard fields by kind, and a detail
  step that reads the item's torrent hash and file list.
* The private plugin repository holds the same definition as a stand-alone plugin, plus FOSS Torrents
  (an RSS feed of free-software releases, with `.torrent` files hashed by Mote).
