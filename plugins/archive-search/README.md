# Free to Share

Films and concerts you may share, in a tab of shelves, and the Internet Archive's freely licensed films, audio and
LibriVox audiobooks in Mote's search. The plugin has **no code**: four source definitions that Mote reads itself (see
SOURCES.md in Mote's repository).

| shelf | definition | where it comes from |
|---|---|---|
| open movies | `sources/openmovies.json` | three Blender Foundation films from WebTorrent's free list, written into the file |
| classic films | `sources/classics.json` | thirty films on the Internet Archive, chosen by hand, written into the file; fourteen are shown a day |
| live concerts | `sources/etree.json` | the newest shows in the public feed of etree.org's tracker |

## Why these may be shared

**Open movies.** Creative Commons Attribution 3.0, as their own sites say: Big Buck Bunny (peach.blender.org/about), Sintel
(durian.blender.org/sharing), Tears of Steel (mango.blender.org/sharing). WebTorrent's list also has a fourth film and a music
album; what they may be used for could not be shown clearly enough, so they are not here.

**Classic films.** In the public domain **in the United States**. In other countries their copyright may still run.

| film | reason | source |
|---|---|---|
| The Cabinet of Dr. Caligari (1920) | published before 1931; this copy is silent, without a later score | its age |
| Africa Screams (1949), Angel and the Badman (1947), Bird of Paradise (1932), Blood on the Sun (1945), D.O.A. (1950), Fear and Desire (1953), Go for Broke! (1951), Gulliver's Travels (1939), His Girl Friday (1940), Letter of Introduction (1938), The Little Princess (1939), Love Affair (1939), Love Laughs at Andy Hardy (1946), Meet John Doe (1941), My Favorite Brunette (1947), Of Human Bondage (1934), Rain (1932), Road to Bali (1952), Royal Wedding (1951), Santa Fe Trail (1940), Second Chorus (1940), The Strange Love of Martha Ivers (1946), The Stranger (1946), Suddenly (1954), Teenagers from Outer Space (1959), Three Guys Named Mike (1951), Topper Returns (1941) | copyright not renewed | Wikipedia, List of films in the public domain in the United States, each with its source |
| Dressed to Kill (1946), Sherlock Holmes and the Secret Weapon (1943) | copyright not renewed | Wikipedia, Sherlock Holmes (1939 film series) |

Checked in December 2026. Left out: Scarlet Street (named as public domain, but no reason given), silent films whose copy has a score of unknown origin, and films with no source for their
status or with somebody claiming them, and films whose own copyright ended while the play or novel behind them is still protected
(Life with Father, Beat the Devil, Algiers, The Animal Kingdom and others). A film goes in only with a reason that can be shown.

**Live concerts.** etree.org is a community for sharing the live recordings of trade-friendly artists: bands that allow
taping and trading without profit. That is the bands' permission, not a license.

**Search.** Only items the Archive lists with a public domain mark or a Creative Commons license. Whoever uploaded them
set it.

## What it asks, and when

* Which classic films a day shows is worked out from the date, without a request. **show all** and the tab's search have the rest.
* Opening the tab asks no site. Posters come from where Mote's own do, while its lookups are on.
* Playing or adding a classic film reads `archive.org/metadata/<id>`, for the torrent the Archive has today.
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
