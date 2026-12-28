# Free to Share

Films and concerts you may share, in a tab of shelves, and the Internet Archive's freely licensed films, audio and
LibriVox audiobooks in Mote's search. The plugin has **no code**: four source definitions that Mote reads itself (see
SOURCES.md in Mote's repository).

| shelf | definition | where it comes from |
|---|---|---|
| open movies | `sources/openmovies.json` | three Blender Foundation films from WebTorrent's free list, written into the file |
| classic films | `sources/classics.json` | films on the Internet Archive, chosen by hand, written into the file |
| Prelinger Archives | `sources/classics.json` | old ads, school and work films on the Internet Archive, written into the file; at most eight are shown a day |
| audiobooks | `sources/classics.json` | LibriVox recordings on the Internet Archive, written into the file; at most eight are shown a day |
| live concerts | `sources/etree.json` | the newest shows in the public feed of etree.org's tracker |

## Why these may be shared

**Open movies.** Creative Commons Attribution 3.0, as their own sites say: Big Buck Bunny (peach.blender.org/about), Sintel
(durian.blender.org/sharing), Tears of Steel (mango.blender.org/sharing). WebTorrent's list also has a fourth film and a music
album; what they may be used for could not be shown clearly enough, so they are not here.

**Classic films.** In the public domain **in the United States**. In other countries their copyright may still run.

| film | reason | source |
|---|---|---|
| D.O.A. (1950), Gulliver's Travels (1939), His Girl Friday (1940), Rain (1932), The Strange Love of Martha Ivers (1946), The Stranger (1946), Suddenly (1954) | copyright not renewed | Wikipedia, List of films in the public domain in the United States, each with its source |
| Dressed to Kill (1946), Sherlock Holmes and the Secret Weapon (1943) | copyright not renewed | Wikipedia, Sherlock Holmes (1939 film series) |

Checked in December 2026. Left out: The Cabinet of Dr. Caligari (3.0.0 had it; this copy has no H.264 file, so a browser may show no
picture), Scarlet Street (named as public domain, but no reason given), silent films whose copy has a score of unknown origin, and films with no source for their
status or with somebody claiming them, and films whose own copyright ended while the play or novel behind them is still protected
(Life with Father, Beat the Devil, Algiers, The Animal Kingdom and others). Second Chorus is left out too: it is widely called
public domain, but we found no source for its renewal records that could be cited. A film goes in only with a reason that can be shown.

**Prelinger Archives.** Only films that the archives put on the Internet Archive themselves (no other uploader is named) and
whose own page carries the Creative Commons Public Domain Dedication, checked one by one, never the collection as a whole: the archives themselves say "DO NOT ASSUME that all
Prelinger Archives films are in the public domain" and that the dedications they made stand (panix.com/~footage/prelarch.html).
Left out, though somebody shared them: A Right to Health and Babies and Breadwinners (another account uploaded them),
Experiments in the Revival of Organisms (a Soviet film whose rights in the United States we could not settle), two collections of
television commercials (many makers, the years up to 1969), two films of sex education and an army film on washing (by their
descriptions, not for a front page), and From the Ground Up (advertising for a food supplement whose brand still exists). Duck and Cover
is out too: Chrome played its sound without a picture. The `.mp4` Mote opens there is not H.264; that of every classic and
Prelinger film here is, by the Archive's own file list. The search still finds them.

**Audiobooks.** LibriVox reads only texts that are in the public domain in the United States, and gives its recordings to the
public domain (librivox.org/pages/public-domain). In other countries a book's text or its translation may still be protected.

**A title stands on these three shelves only if somebody was named for it.** The Archive's tracker was asked several times about
each, and at least once it named somebody sharing it. That can change, and it does not promise that the title plays. Other
titles are found through the search.

| titles | asked on |
|---|---|
| classic films | December 27 and 28, 2026 |
| audiobooks; About Bananas, Design for Dreaming, Don't Be a Sucker, Health: Your Posture, Spot News | December 27 and 28, 2026 |
| the other Prelinger films | December 28, 2026 |

New titles are data only: an entry in the list, with its reason and its date here. A list holds at most 50.

**Live concerts.** etree.org is a community for sharing the live recordings of trade-friendly artists: bands that allow
taping and trading without profit. That is the bands' permission, not a license.

**Search.** Only items the Archive lists with a public domain mark or a Creative Commons license. Anyone can upload there, and
whoever uploaded a title named its license: nobody here checked it, unlike the shelves, and it can be wrong. The line under the
field says so, and a title's page shows the license.

## What it asks, and when

* A shelf with more titles than it shows picks today's by the date, without a request. **show all** and the tab's search have the
  rest. A list that is no longer than that is shown whole. The classic films are always all shown. The longer a list is, the
  more of its shelf changes from one day to the next: all of it once the list has twice as many titles as are shown.
* Opening the tab loads the pictures of the Prelinger films and the audiobooks from archive.org, up to 16 (more with **show
  all**), also when Mote's lookups are off. That site sees your address. Posters of the other films come from where Mote's own do,
  only while its lookups are on. The titles themselves are in the plugin and are not asked for.
* Playing or adding a title of these three shelves reads `archive.org/metadata/<id>`, for the torrent the Archive has today.
* **show live concerts** reads etree's feed. The answer is kept and used by every tab for half an hour. After an error of
  the site the next request waits an hour, after "too many requests" two (and no `.torrent` is asked for either); when etree
  never answered, five minutes. Nothing is tried again by itself. The `.torrent` of a show is fetched only when that show is
  played or added, once. Nothing else is read there: no pages, no search. Each show
  links to its page. This is used with the site's agreement (December 2026), within these limits.
* Search uses the Archive's `advancedsearch.php` JSON API, only items with a torrent (`btih:*`), most downloaded first.
  A search that names a kind (`kind:movie`, `kind:music`) searches only that kind. Opening a result reads `/metadata/<id>`.

Torrents keep the trackers their `.torrent` files name: the Archive's two (`http://bt1.archive.org:6969/announce` and `bt2`)
and etree's (`http://tracker.etree.org:6969/announce`). Without them they find no peers. Mote keeps them only because the
plugin asks for `trackers` and declares those hosts. Web seeds are not sent. All of this is ordinary BitTorrent, not WebRTC, so
in practice it plays through the bridge, except the open movies, which browsers share too. A title plays only while
somebody shares it: an open movie's page says how many do; of the others only their own trackers know. The Archive's tracker
gives a part of its answer at a time: somebody it names is there, and "nobody" proves nothing.

Asks for: `net` and `trackers` (`archive.org` and every site under it, `bt.etree.org`, `tracker.etree.org`), `search`, `ui`
(its tab) and `health` (how many share an open movie).

`fixtures/` holds answers saved from the Archive, invented shows in the shape of etree's feed, and what must come out of
them. `npm run check` runs them. `node scripts/plugin.mjs live plugins/archive-search archive search <words>` asks the real
site; please do not run it against etree in a loop.
