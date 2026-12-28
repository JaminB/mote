import { describe, it, expect } from 'vitest'
import { build, find } from '../js/catalog.js'
import {
  onDeck, recentlyAdded, recentlyPlayed, sortItems, filterItems, neighbors, playlist, versionFor,
  ON_DECK_MAX_AGE_DAYS, ON_DECK_MAX, DEFAULT_DIR, SORTS, deviceShelf, songsOf, songsAround, picksOf, picksThatCount
} from '../js/shelves.js'
import { newOrder, next, prev } from '../js/playorder.js'
import { entry } from './fixtures.js'

const DAY = 86400
const NOW = 2_000_000_000 // seconds
const now = NOW * 1000
const ago = days => NOW - days * DAY

describe('onDeck', () => {
  it('in progress beats next up for the same show', () => {
    const e = entry(['S - s01e01.mkv', 'S - s01e02.mkv', 'S - s01e03.mkv'], { w: { 0: ago(2) }, pos: { 2: [300, 1200, ago(1)] } })
    const deck = onDeck(build([e]), now)
    expect(deck).toHaveLength(1)
    expect(deck[0]).toMatchObject({ kind: 'episode', ref: { h: e.h, i: 2 }, t: 300, d: 1200, at: ago(1) })
    expect(deck[0].next).toBeUndefined()
  })
  it('next up crosses a season boundary', () => {
    const e = entry(['S - s01e01.mkv', 'S - s01e02.mkv', 'S - s02e01.mkv'], { w: { 0: ago(3), 1: ago(2) } })
    const [x] = onDeck(build([e]), now)
    expect(x).toMatchObject({ kind: 'episode', next: true, ref: { h: e.h, i: 2 }, at: ago(2) })
    expect(x.item).toMatchObject({ season: 2, episode: 1 })
    expect(x.show.title).toBe('S')
  })
  it('next up skips specials, unless a special was the last one watched', () => {
    const e = entry(['S - s00e01.mkv', 'S - s01e01.mkv', 'S - s01e02.mkv'], { w: { 1: ago(2) } })
    expect(onDeck(build([e]), now)[0].ref.i).toBe(2)
    const sp = entry(['S - s00e01.mkv', 'S - s00e02.mkv', 'S - s01e01.mkv'], { w: { 0: ago(2) } })
    expect(onDeck(build([sp]), now)[0].ref.i).toBe(1)
  })
  it('next up uses the most recently watched episode, and the same torrent when it can', () => {
    const a = entry(['S - s01e01.mkv', 'S - s01e02.mkv', 'S - s01e03.mkv'], { w: { 2: ago(5), 0: ago(1) } })
    const b = entry(['S - s01e02.mkv'])
    const [x] = onDeck(build([b, a]), now)
    expect(x.ref).toEqual({ h: a.h, i: 1 })
  })
  it('a fully watched show is absent; a show with nothing watched too', () => {
    expect(onDeck(build([entry(['S - s01e01.mkv'], { w: { 0: ago(1) } })]), now)).toEqual([])
    expect(onDeck(build([entry(['S - s01e01.mkv'])]), now)).toEqual([])
  })
  it('ignores the first minute and finished resume points', () => {
    expect(onDeck(build([entry(['Heat (1995).mkv'], { pos: { 0: [59, 6000, ago(1)] } })]), now)).toEqual([])
    expect(onDeck(build([entry(['Heat (1995).mkv'], { pos: { 0: [5900, 6000, ago(1)] } })]), now)).toEqual([])
    const m = onDeck(build([entry(['Heat (1995).mkv'], { pos: { 0: [60, 0, ago(1)] } })]), now)
    expect(m[0]).toMatchObject({ kind: 'movie', t: 60 })
  })
  it('drops anything older than the cut-off', () => {
    const keep = entry(['Keep (2001).mkv'], { pos: { 0: [100, 6000, ago(ON_DECK_MAX_AGE_DAYS - 1)] } })
    const drop = entry(['Drop (2001).mkv'], { pos: { 0: [100, 6000, ago(ON_DECK_MAX_AGE_DAYS + 1)] } })
    expect(onDeck(build([keep, drop]), now).map(x => x.item.title)).toEqual(['Keep'])
    expect(ON_DECK_MAX_AGE_DAYS).toBe(112)
  })
  it('caps at 12, newest first', () => {
    const es = Array.from({ length: 15 }, (_, i) => entry([`Film${i} (2001).mkv`], { pos: { 0: [100, 6000, ago(i + 1)] } }))
    const deck = onDeck(build(es), now)
    expect(deck).toHaveLength(ON_DECK_MAX)
    expect(deck[0].item.title).toBe('Film0')
    expect(deck.map(x => x.at)).toEqual([...deck.map(x => x.at)].sort((a, b) => b - a))
  })
  it('never lists music', () => {
    expect(onDeck(build([entry(['Band/Al/01 - a.mp3'], { pos: { 0: [100, 300, ago(1)] } })]), now)).toEqual([])
  })
})

describe('recentlyAdded / recentlyPlayed', () => {
  it('mixes movies, shows and albums by date added', () => {
    const cat = build([
      entry(['Heat (1995).mkv'], { added: 10 }), entry(['S - s01e01.mkv'], { added: 20 }), entry(['Band/Al/01 - a.mp3'], { added: 30 })
    ])
    expect(recentlyAdded(cat).map(x => x.kind)).toEqual(['album', 'show', 'movie'])
    expect(recentlyAdded(cat, 1)).toHaveLength(1)
  })
  it('a show with new episodes comes back to the front', () => {
    const cat = build([entry(['S - s01e01.mkv'], { added: 10 }), entry(['Heat (1995).mkv'], { added: 20 }), entry(['S - s02e01.mkv'], { added: 30 })])
    expect(recentlyAdded(cat).map(x => x.title)).toEqual(['S', 'Heat'])
  })
  it('albums by last played', () => {
    const cat = build([
      entry(['A/One/01 - a.mp3'], { pos: { 0: [10, 100, 5] } }), entry(['B/Two/01 - a.mp3'], { w: { 0: 9 } }), entry(['C/Three/01 - a.mp3'])
    ])
    expect(recentlyPlayed(cat).map(a => a.title)).toEqual(['Two', 'One'])
    expect(recentlyPlayed(cat, 1)).toHaveLength(1)
  })
})

describe('sortItems', () => {
  const items = [
    { sortTitle: 'b', year: 2001, added: 5, lastPlayed: 0 },
    { sortTitle: 'a', year: 1999, added: 9, lastPlayed: 7 },
    { sortTitle: 'c', year: 2001, addedLatest: 7, added: 1, lastPlayed: 3 },
    { sortTitle: 'a2', year: 2001, added: 9, lastPlayed: 7 }
  ]
  const t = list => list.map(x => x.sortTitle)
  it.each([
    ['title', 'asc', ['a', 'a2', 'b', 'c']], ['title', 'desc', ['c', 'b', 'a2', 'a']],
    ['year', 'desc', ['a2', 'b', 'c', 'a']], ['year', 'asc', ['a', 'a2', 'b', 'c']],
    ['added', 'desc', ['a', 'a2', 'c', 'b']], ['added', 'asc', ['b', 'c', 'a', 'a2']],
    ['played', 'desc', ['a', 'a2', 'c', 'b']], ['played', 'asc', ['b', 'c', 'a', 'a2']]
  ])('%s %s', (by, dir, want) => expect(t(sortItems(items, by, dir))).toEqual(want))
  it('defaults: title ascending, the rest newest first; unknown keys sort by title', () => {
    expect(t(sortItems(items))).toEqual(['a', 'a2', 'b', 'c'])
    expect(t(sortItems(items, 'year'))).toEqual(['a2', 'b', 'c', 'a'])
    expect(t(sortItems(items, 'nope'))).toEqual(['a', 'a2', 'b', 'c'])
    expect(DEFAULT_DIR).toEqual({ title: 'asc', year: 'desc', added: 'desc', played: 'desc' })
    expect(SORTS).toEqual(['title', 'year', 'added', 'played'])
  })
  it('is stable for full ties', () => {
    const same = [{ sortTitle: 'x', id: 1 }, { sortTitle: 'x', id: 2 }, { sortTitle: 'x', id: 3 }]
    expect(sortItems(same, 'year').map(x => x.id)).toEqual([1, 2, 3])
  })
  it('sorts numbers naturally', () => {
    expect(t(sortItems([{ sortTitle: 'film 10' }, { sortTitle: 'film 9' }]))).toEqual(['film 9', 'film 10'])
  })
})

describe('filterItems', () => {
  const cat = build([
    entry(['Heat (1995).mkv'], { w: { 0: 1 } }), entry(['Alien.1979.2160p.mkv']), entry(['Amélie (2001) 1080p.mkv']),
    entry(['S - s01e01.mkv', 'S - s01e02.mkv'], { w: { 0: 1 } }), entry(['T - s01e01.mkv'], { w: { 0: 1 } }),
    entry(['Band/Al/01 - a.mp3'], { x: { 0: { genre: 'Rock' } } }), entry(['Band/Bl/01 - a.mp3'], { x: { 0: { genre: 'Jazz' } } })
  ])
  const titles = list => list.map(x => x.title).sort()
  it('unwatched movies and shows', () => {
    expect(titles(filterItems(cat.movies, { unwatched: true }))).toEqual(['Alien', 'Amélie'])
    expect(titles(filterItems(cat.shows, { unwatched: true }))).toEqual(['S'])
  })
  it('resolution, decade, genre, search', () => {
    expect(titles(filterItems(cat.movies, { resolution: '2160p' }))).toEqual(['Alien'])
    expect(titles(filterItems(cat.movies, { decade: '1990' }))).toEqual(['Heat'])
    expect(titles(filterItems(cat.movies, { decade: 1970 }))).toEqual(['Alien'])
    expect(titles(filterItems(cat.movies, { decade: '' }))).toHaveLength(3)
    expect(titles(filterItems(cat.albums, { genre: 'rock' }))).toEqual(['Al'])
    expect(titles(filterItems(cat.movies, { q: 'ame' }))).toEqual(['Amélie'])
    expect(filterItems(cat.artists, { q: 'band' })).toHaveLength(1)
    expect(filterItems(cat.movies)).toHaveLength(3)
  })
})

describe('neighbors / playlist', () => {
  it('steps through a show across torrents and stops at the ends', () => {
    const a = entry(['S - s01e01.mkv', 'S - s01e02.mkv'])
    const b = entry(['S - s01e03.mkv'])
    const cat = build([a, b])
    expect(neighbors(cat, { h: a.h, i: 0 })).toEqual({ prev: null, next: { h: a.h, i: 1 } })
    expect(neighbors(cat, { h: a.h, i: 1 })).toEqual({ prev: { h: a.h, i: 0 }, next: { h: b.h, i: 0 } })
    expect(neighbors(cat, { h: b.h, i: 0 }).next).toBeNull()
  })
  it('stays in the same torrent when an episode has two versions', () => {
    const a = entry(['S.S01E01.720p.mkv', 'S.S01E02.720p.mkv'])
    const b = entry(['S.S01E01.1080p.mkv', 'S.S01E02.1080p.mkv'])
    const cat = build([a, b])
    expect(neighbors(cat, { h: a.h, i: 0 }).next).toEqual({ h: a.h, i: 1 })
    expect(neighbors(cat, { h: b.h, i: 0 }).next).toEqual({ h: b.h, i: 1 })
  })
  it('steps through an album across discs', () => {
    const e = entry(['B/A/CD2/01 - c.mp3', 'B/A/CD1/02 - b.mp3', 'B/A/CD1/01 - a.mp3'])
    const cat = build([e])
    expect(playlist(cat, { h: e.h, i: 0 }).map(r => r.i)).toEqual([2, 1, 0])
    expect(neighbors(cat, { h: e.h, i: 1 })).toEqual({ prev: { h: e.h, i: 2 }, next: { h: e.h, i: 0 } })
  })
  it('steps through the parts of a film', () => {
    const e = entry(['M (2010) - pt2.avi', 'M (2010) - pt1.avi', 'Other (2011).mkv'])
    expect(neighbors(build([e]), { h: e.h, i: 1 })).toEqual({ prev: null, next: { h: e.h, i: 0 } })
  })
  it('falls back to same-kind files of the torrent', () => {
    const e = entry([['b.mp4', 10], ['a.mp4', 10], ['x.jpg', 1]])
    expect(neighbors(build([e]), { h: e.h, i: 0 })).toEqual({ prev: { h: e.h, i: 1 }, next: null })
    expect(neighbors(build([e]), { h: 'nope', i: 0 })).toEqual({ prev: null, next: null })
  })
  it('versionFor picks the version holding the ref, then the same torrent, then the best', () => {
    const a = entry(['S.S01E01.720p.mkv'])
    const b = entry(['S.S01E01.1080p.mkv'])
    const ep = build([a, b]).shows[0].episodes[0]
    expect(versionFor(ep, { h: a.h, i: 0 }).resolution).toBe('720p')
    expect(versionFor(ep, { h: a.h, i: 9 }).resolution).toBe('720p')
    expect(versionFor(ep, null).resolution).toBe('1080p')
    expect(find(build([a]), 'show', 's')).toBeTruthy()
  })
})

describe('songsOf: the songs an order goes through', () => {
  const salt = entry(['Ada Wren/Salt Roads (2015)/01 - Open.mp3', 'Ada Wren/Salt Roads (2015)/02 - Close.mp3'])
  const early = entry(['Ada Wren/Early Tides (2009)/01 - Ebb.mp3'])
  const vale = entry(['Tamsin Vale/Glass Orchard (2020)/01 - Seed.mp3'])
  const mix = entry(['Harbour Mix/01.mp3', 'Harbour Mix/02.mp3', 'Harbour Mix/03.mp3'], {
    x: Object.fromEntries(['Ada Wren', 'Tamsin Vale', 'Oren Pike'].map((artist, i) => [i, { tg: 1, title: 'Song ' + i, artist, album: 'Harbour Mix', albumArtist: 'Various Artists', comp: true, track: i + 1 }]))
  })
  const book = entry(['An Author - A Tale/Chapter 01.mp3', 'An Author - A Tale/Chapter 02.mp3'], { ov: { 0: { type: 'chapter' }, 1: { type: 'chapter' } } })
  const cat = build([vale, salt, mix, early, book])
  const at = list => list.map(s => s.h + ':' + s.i)
  const refs = (e, ...is) => is.map(i => e.h + ':' + i)
  const albumOf = e => cat.byRef.get(e.h + ':0').item

  it('an album: its tracks', () => {
    expect(at(songsOf(cat, 'album:' + albumOf(salt).id))).toEqual(refs(salt, 0, 1))
  })
  it('an artist: album by album, then their tracks on compilations, each with its album', () => {
    const list = songsOf(cat, 'artist:' + albumOf(salt).artistId)
    expect(at(list)).toEqual([...refs(early, 0), ...refs(salt, 0, 1), ...refs(mix, 0)])
    expect(list.map(s => s.by)).toEqual([early, salt, salt, mix].map(e => albumOf(e).id))
  })
  it('all the music: every song once, by artist, a compilation\'s by its own artists, never a book', () => {
    const list = songsOf(cat, 'music')
    expect(at(list).sort()).toEqual([...refs(early, 0), ...refs(salt, 0, 1), ...refs(vale, 0), ...refs(mix, 0, 1, 2)].sort())
    const by = new Map(list.map(s => [s.h + ':' + s.i, s.by]))
    expect(by.get(mix.h + ':0')).toBe(by.get(salt.h + ':0'))
    expect(by.get(mix.h + ':1')).toBe(by.get(vale.h + ':0'))
  })
  it('a context that is gone, or lost the song, gives the song\'s own album', () => {
    const ref = { h: salt.h, i: 1 }
    for (const ctx of [null, 'album:gone', 'artist:gone', 'album:' + albumOf(vale).id]) expect(at(songsOf(cat, ctx, { ref }))).toEqual(refs(salt, 0, 1))
    expect(songsOf(cat, 'album:gone')).toEqual([])
  })
  it('a book has no songs, asked for in any way', () => {
    expect(cat.byRef.get(book.h + ':0').kind).toBe('book')
    for (const ctx of ['music', 'book:' + cat.books[0].id, null]) expect(at(songsOf(cat, ctx, { ref: { h: book.h, i: 0 } })).filter(x => x.startsWith(book.h))).toEqual([])
  })
  it('an album in two recordings gives the one being played, in every context', () => {
    const flac = entry(['Ada Wren - Salt Roads [FLAC]/01 - Open.flac', 'Ada Wren - Salt Roads [FLAC]/02 - Close.flac'])
    const two = build([salt, flac])
    for (const e of [salt, flac]) {
      const ref = { h: e.h, i: 0 }
      for (const ctx of ['music', 'artist:' + two.artists[0].id, 'album:' + two.albums[0].id]) {
        const picks = picksOf(two, ctx, ref)
        expect(picks).toEqual([e.h + ':0'])
        expect(at(songsOf(two, ctx, { ref, picks }))).toEqual(refs(e, 0, 1))
      }
      expect(at(songsOf(two, 'gone', { ref }))).toEqual(refs(e, 0, 1))
    }
    expect(picksOf(two, 'gone', { h: salt.h, i: 0 })).toEqual([])
    // picks from before a reload go first; only an album held twice needs one stored
    expect(picksOf(two, 'music', { h: salt.h, i: 0 }, [flac.h + ':0'])).toEqual([flac.h + ':0'])
    const more = build([salt, flac, vale])
    expect(picksThatCount(more, [flac.h + ':0', vale.h + ':0', 'f'.repeat(40) + ':0'])).toEqual([flac.h + ':0'])
  })
  it('a second recording that comes later does not change the one an order goes through', () => {
    const ctx = 'music'
    const order = newOrder(ctx, 1, { h: vale.h, i: 0 }, picksOf(build([salt, vale]), ctx, { h: vale.h, i: 0 }))
    const flac = entry(['Ada Wren - Salt Roads [FLAC]/01 - Open.flac', 'Ada Wren - Salt Roads [FLAC]/02 - Close.flac'])
    for (const both of [[salt, flac, vale], [flac, salt, vale]]) expect(at(songsAround(build(both), order).songs).sort()).toEqual([...refs(salt, 0, 1), ...refs(vale, 0)].sort())
    // the picked one left, the other plays: its album goes on in that, with the rest of the music
    expect(at(songsOf(build([flac, vale]), ctx, { ref: { h: flac.h, i: 1 }, picks: order.picks })).sort()).toEqual([...refs(flac, 0, 1), ...refs(vale, 0)].sort())
  })
  it('an order whose song left stands at the one that plays, else at the last one played', () => {
    const song = (e, i) => ({ id: e.h + ':' + i, h: e.h, i })
    const start = newOrder('music', 1, song(salt, 0), picksOf(cat, 'music', { h: salt.h, i: 0 }))
    const order = { ...start, at: song(vale, 0), now: song(salt, 0), back: [song(early, 0)], ahead: [song(vale, 0)] }
    expect(songsAround(cat, order).order).toBe(order)
    const less = build([salt, early])
    const moved = songsAround(less, order)
    expect(moved.order).toEqual({ ...order, at: song(salt, 0) })
    expect(at(moved.songs)).toEqual([...refs(early, 0), ...refs(salt, 0, 1)])
    expect(next(moved.songs, moved.order).song.i).toBe(1)
    // the one that plays came from the queue: the list's own entry of its file, else the order had nowhere to go on
    const queued = { id: 'q1', h: salt.h, i: 0, q: true }
    for (const ctx of ['music', 'gone']) {
      const from = songsAround(less, { ...order, ctx, now: queued })
      expect(from.order.at).toEqual(song(salt, 0))
      expect(next(from.songs, from.order).song.i).toBe(1)
    }
    // the one that plays was filed elsewhere, or is gone as well
    const { order: last } = songsAround(build([early]), order)
    expect(last.at).toEqual(song(early, 0))
    // nothing of it is left where the order plays: the song's own album, else nothing
    expect(at(songsAround(cat, { ...order, ctx: 'gone', at: song(salt, 1) }).songs)).toEqual(refs(salt, 0, 1))
    expect(songsAround(build([book]), order)).toEqual({ songs: [], order })
  })
  it('an album in two torrents, one of which holds another album too: every title once, whichever it began with', () => {
    // as app.js does it: the catalog is built again after every song, since a song just heard puts its recording first
    const one = ['Ada Wren/Salt Roads (2015)/01 - Open.mp3', 'Ada Wren/Salt Roads (2015)/02 - Close.mp3', 'Ada Wren/Salt Roads (2015)/03 - Ferry.mp3']
    const both = [...one, 'Ada Wren/Early Tides (2009)/01 - Ebb.mp3', 'Ada Wren/Early Tides (2009)/02 - Neap.mp3']
    const T1 = '1'.repeat(40); const T2 = '2'.repeat(40)
    const posOf = (heard, h) => Object.fromEntries(heard.map((s, n) => [s, n]).filter(([s]) => s.h === h).map(([s, n]) => [s.i, [20, 200, 100 + n]]))
    const catalog = heard => build([entry(one, { h: T1, pos: posOf(heard, T1) }), entry(both, { h: T2, pos: posOf(heard, T2) })])
    const title = s => (s.h === T1 ? one : both)[s.i]
    const artist = 'artist:' + catalog([]).artists[0].id
    for (const ctx of ['music', artist]) for (const shuffle of [false, true]) for (let seed = 0; seed < 25; seed++) {
      for (const ref of [{ h: T1, i: 0 }, { h: T2, i: 0 }, { h: T2, i: 3 }]) {
        const heard = [ref]
        const list = o => songsOf(catalog(heard), ctx, { ref: o.at, picks: o.picks })
        let to = { song: ref, order: newOrder(ctx, seed, ref, picksOf(catalog([]), ctx, ref)) }
        if (!shuffle) { // from the top
          const s = list(to.order)[0]
          heard[0] = s; to = { song: s, order: newOrder(ctx, seed, s, to.order.picks) }
        }
        while ((to = next(list(to.order), to.order, { shuffle }))) { heard.push(to.song); if (heard.length > 20) break; heard.order = to.order }
        expect(heard.map(title).sort()).toEqual([...both].sort())
        let o = heard.order
        for (let n = heard.length - 2; n >= 0; n--) { const b = prev(list(o), o, { shuffle }); expect(title(b.song)).toBe(title(heard[n])); o = b.order }
      }
    }
  })
})

describe('media uplift: recently played and album versions', () => {
  it('recently played holds shows and films too', () => {
    const cat = build([
      entry(['A/One/01 - a.mp3'], { pos: { 0: [10, 100, 5] } }), entry(['Night.Harbor.S01E01.mkv'], { w: { 0: 9 } }), entry(['First Light (1925).mkv'], { pos: { 0: [100, 6000, 7] } })
    ])
    expect(recentlyPlayed(cat).map(a => a.kind)).toEqual(['show', 'movie', 'album'])
  })
  it('the next track stays in the recording being played', () => {
    const mp3 = entry(['Ada Wren/Salt Roads (2015)/01 - Open.mp3', 'Ada Wren/Salt Roads (2015)/02 - Close.mp3'])
    const flac = entry(['Ada Wren - Salt Roads [FLAC]/01 - Open.flac', 'Ada Wren - Salt Roads [FLAC]/02 - Close.flac'])
    const cat = build([mp3, flac])
    expect(cat.albums).toHaveLength(1)
    expect(neighbors(cat, { h: mp3.h, i: 0 }).next).toEqual({ h: mp3.h, i: 1 })
    expect(neighbors(cat, { h: flac.h, i: 0 }).next).toEqual({ h: flac.h, i: 1 })
  })
})

describe('recently played after continue', () => {
  it('leaves out what continue already shows', () => {
    const film = entry(['First Light (1925).mkv'], { pos: { 0: [600, 6000, NOW - 60] } })
    const album = entry(['A/One/01 - a.mp3'], { pos: { 0: [10, 100, NOW - 120] } })
    const show = entry(['Night.Harbor.S01E01.mkv', 'Night.Harbor.S01E02.mkv'], { w: { 0: NOW - 30 } })
    const cat = build([film, album, show])
    const deck = onDeck(cat, now)
    expect(deck.map(x => x.kind)).toEqual(['episode', 'movie'])
    expect(recentlyPlayed(cat, 8, deck).map(x => x.kind)).toEqual(['album'])
    expect(recentlyPlayed(cat).map(x => x.kind)).toEqual(['show', 'movie', 'album'])
  })
})

describe('deviceShelf: a shelf on a linked library\'s page', () => {
  const film = entry(['Quill Harbour (2011) 1080p.mkv'])
  const album = entry(['Tamsin Vale - Glass Orchard (2020)/01 - Seed.mp3', 'Tamsin Vale - Glass Orchard (2020)/02 - Root.mp3'])
  const clip = entry([['photos/beach.jpg', 2e6], ['photos/pier.jpg', 2e6]], { n: 'photos' })
  const notes = entry(['notes/readme.pdf'])
  const cat = build([film, album, clip, notes])
  it('each filed torrent in its own shape; posters and squares share the poster columns', () => {
    const s = deviceShelf(cat, [album, film])
    expect(s.filed.map(x => [x.e, x.held.kind, x.shape])).toEqual([[album, 'album', 'sq'], [film, 'movie', 'poster']])
    expect(s.grid).toBe('poster')
    expect(s.loose).toEqual([])
    expect(deviceShelf(cat, [album]).grid).toBe('sq')
  })
  it('a torrent the catalog does not file goes apart, wide, and never turns the others wide', () => {
    const s = deviceShelf(cat, [film, clip, notes])
    expect(s.filed.map(x => x.e)).toEqual([film])
    expect(s.grid).toBe('poster')
    expect(s.loose).toEqual([clip, notes])
    expect(deviceShelf(cat, [notes])).toEqual({ filed: [], grid: 'wide', loose: [notes] })
    expect(deviceShelf(cat)).toEqual({ filed: [], grid: 'wide', loose: [] })
  })
})
