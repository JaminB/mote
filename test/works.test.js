import { describe, it, expect } from 'vitest'
import { build } from '../js/catalog.js'
import { parse } from '../js/query.js'
import { searchResults } from '../js/plugin-page.js'
import { entry, GB } from './fixtures.js'
import { apply, readTyped } from '../js/filters.js'
import { askOf, formOf, gather, keeps, libraryOnly, libraryWork, metaWords, partWords, ranked, readName, resWord, rowWork, stand, WORK_LIMITS } from '../js/works.js'

const hash = n => n.toString(16).padStart(40, '0')
const PLUG = { id: 'finder', sid: 'films', name: 'Finder', via: null }
const ask = text => askOf(parse(text))
const row = (title, more = {}) => ({ title, hash: null, fields: null, size: null, year: null, image: null, link: null, resolvable: false, ...more })
const ctx = (more = {}) => ({ self: { kind: 'here', id: 'here', name: 'this Mote', via: null }, has: () => true, disk: () => false, motes: () => [], isPrivate: () => false, health: () => null, ...more })
const plug = (title, more, n) => rowWork(row(title, more), PLUG, n)

describe('words', () => {
  it('resolutions, seasons, forms', () => {
    expect(['2160p', '4k', '1080p', 1080, 'x', null, 'a'.repeat(1e5)].map(resWord)).toEqual(['4k', '4k', '1080p', '1080p', null, null, null])
    expect(partWords({ season: 2, episode: 5 })).toBe('season 2, episode 5')
    expect(partWords({ seasons: [1, 2, 3] })).toBe('seasons 1 to 3')
    expect(partWords({ seasons: [1, 3] })).toBe('seasons 1, 3')
    expect([partWords({ seasons: [0] }), partWords({ seasons: [4] }), partWords({})]).toEqual(['specials', 'season 4', ''])
    expect(['flac', 'LOSSLESS', 'mp3', 'ogg', null].map(formOf)).toEqual(['lossless', 'lossless', 'mp3', null, null])
  })
  it('the line under a name', () => {
    expect(metaWords({ raw: true })).toBe('no details')
    expect(metaWords({ year: 1998, dur: 6720 })).toBe('1998 · 1 h 52')
    expect(metaWords({ by: 'Tin Sparrows', year: 2014, len: '11 songs', dur: 9 })).toBe('Tin Sparrows · 2014 · 11 songs')
    expect(metaWords({ dur: 1500 })).toBe('25 min')
  })
})

describe('a bare name', () => {
  it.each([
    ['The.Long.Harbor.1998.1080p.BluRay.x264-GRP', { kind: 'film', title: 'The Long Harbor', year: 1998, res: '1080p' }],
    ['Paper Kites (2007)', { kind: 'film', title: 'Paper Kites', year: 2007 }],
    ['Salt.Road.S02E05.720p.WEB-DL', { kind: 'show', title: 'Salt Road', season: 2, episode: 5 }],
    ['Salt Road Season 2 1080p', { kind: 'show', title: 'Salt Road', season: 2, episode: null }],
    ['Salt Road S01-S03 1080p', { kind: 'show', title: 'Salt Road', seasons: [1, 2, 3] }],
    ['Tin Sparrows - Winter Fields (2014) [FLAC]', { kind: 'music', by: 'Tin Sparrows', title: 'Winter Fields', year: 2014, ext: 'FLAC' }],
    ['Ada Example - The Lamp Room M4B', { kind: 'book', by: 'Ada Example', title: 'The Lamp Room' }],
    ['harbor-tools.zip', { kind: 'other', raw: true, title: 'harbor-tools.zip' }],
    ['long harbor something', { kind: 'other', raw: true }]
  ])('%s', (name, want) => expect(readName(name)).toMatchObject(want))
  it('a hostile name is cut before it is read', () => {
    const at = performance.now()
    for (const s of ['('.repeat(1e6), '['.repeat(1e6), 's1-'.repeat(3e5), ' - '.repeat(3e5), '1999 '.repeat(2e5), 'season '.repeat(1e5), '\u202e'.repeat(1e5), '', null, 7]) expect(readName(s).title.length).toBeLessThanOrEqual(WORK_LIMITS.name)
    expect(performance.now() - at).toBeLessThan(500)
  })
})

describe('the library', () => {
  const film = entry([['The Long Harbor (1998) - 1080p.mkv', 4 * GB]]); const film4k = entry([['The.Long.Harbor.1998.2160p.BluRay.mkv', 30 * GB]])
  const s1 = entry([['Salt Road/Season 1/Salt Road - S01E01.mkv', GB], ['Salt Road/Season 1/Salt Road - S01E02.mkv', GB], ['Salt Road/Season 2/Salt Road - S02E05.mkv', GB]])
  const cat = build([film, film4k, s1, entry([['Salt Road - S02E05 720p.mkv', GB / 2]])])
  it('a film: a copy for each version, each with what it is', () => {
    const w = libraryWork({ kind: 'movie', item: cat.movies[0] }, ctx({ disk: h => h === film.h, health: () => 90 }))
    expect(w).toMatchObject({ id: 'movie:' + cat.movies[0].id, kind: 'film', title: 'The Long Harbor', year: 1998 })
    expect(w.copies.map(c => [c.res, c.here, c.health, c.inLib])).toEqual([['4k', null, 90, true], ['1080p', 'whole', null, true]])
    expect(w.copies[0].from).toEqual([{ kind: 'here', id: 'here', name: 'this Mote', via: null }])
  })
  it('a show: a copy for each torrent, and the typed episode where it is', () => {
    const all = libraryWork({ kind: 'show', item: cat.shows[0] }, ctx())
    expect(all.copies).toHaveLength(2)
    expect(all.copies.map(c => [c.quality.split(' · ')[0], c.season, c.episode]).sort()).toEqual([['season 2, episode 5', 2, 5], ['seasons 1 to 2', 1, null]])
    const one = libraryWork({ kind: 'show', item: cat.shows[0] }, ctx({ disk: (h, i) => h === s1.h && i === 2 }), ask('salt road s02e05'))
    expect(one.copies.map(c => [c.season, c.episode, c.refs.length])).toEqual([[2, 5, 1], [2, 5, 1]])
    expect(one.copies.find(c => c.hash === s1.h).here).toBe('whole')
    expect(one.len).toBe('2 seasons')
  })
  it('music, books, files', () => {
    const c = build([entry([['Tin Sparrows/Winter Fields (2014)/01 One.flac', 1e7], ['Tin Sparrows/Winter Fields (2014)/02 Two.flac', 1e7]])])
    const a = libraryWork({ kind: 'album', item: c.albums[0] }, ctx())
    expect(a).toMatchObject({ kind: 'music', by: 'Tin Sparrows', len: '2 songs' })
    expect(a.copies[0]).toMatchObject({ form: 'lossless' })
    const f = libraryWork({ kind: 'file', item: { h: hash(2), i: 3, title: 'notes.txt', size: 9, media: false } }, ctx())
    expect(f).toMatchObject({ id: `file:${hash(2)}:3`, raw: true, kind: 'other' }); expect(f.copies[0].opens).toBe(true)
  })
  it('a book: to read and to listen are copies of one work, and a file the reader cannot open opens its page', () => {
    const both = build([entry([['Ada Example - The Lamp Room.epub', 2e6]], { n: 'Ada Example - The Lamp Room' }), entry([['Ada Example - The Lamp Room/Ada Example - The Lamp Room.m4b', 3e8]], { n: 'Ada Example - The Lamp Room' })]).books
    expect(both).toHaveLength(1)
    const w = libraryWork({ kind: 'book', item: both[0] }, ctx({ disk: () => true }))
    expect(w).toMatchObject({ kind: 'book', by: 'Ada Example', len: 'to read and to listen' })
    expect(w.copies.map(c => [c.quality, !!c.reads, !!c.opens])).toEqual([['M4B', false, false], ['EPUB · to read', true, false]])
    expect(ranked([w], ask('lamp room'))[0].copies.map(c => c.r.reason).sort()).toEqual(['opens at once', 'plays at once'])
    const away = libraryWork({ kind: 'book', item: both[0], why: [{ field: 'book', text: 'The Lamp Room' }, { field: 'series', text: 'Lamps' }] }, ctx({ health: () => 80 }))
    expect(ranked([away], ask('lamp room'))[0].copies.map(c => c.r.reason).sort()).toEqual(['opens quickly', 'streams well'])
    expect(away.why).toEqual([{ field: 'series', text: 'Lamps' }]) // the card says its name already
    const shut = libraryWork({ kind: 'book', item: { ...both[0], forms: { read: true, listen: false }, versions: [], texts: [{ ...both[0].texts[0], ext: 'mobi' }] } }, ctx())
    expect(shut.copies).toMatchObject([{ quality: 'MOBI · to read', reads: false, opens: true }]); expect(shut.len).toBe('to read')
  })
  it('kind: of a book asks for a form only where a row says one', () => {
    const kept = (kind, text) => keeps(plug('Ada Example - The Lamp Room EPUB', { fields: kind ? { kind } : null }), { row: { x: { title: '', fields: kind ? { kind } : {} } } }, parse(text))
    expect(['book', 'ebook', 'audiobook'].map(k => kept('ebook', 'kind:' + k))).toEqual([true, true, false])
    expect(['book', 'ebook', 'audiobook', 'movie'].map(k => kept(null, 'kind:' + k))).toEqual([true, true, true, false])
    expect(libraryOnly(parse('has:read'))).toBe(true)
  })
  it('a linked Mote: on and lending plays as if here, off says so, private is never asked about', () => {
    const at = (on, lends, more) => libraryWork({ kind: 'movie', item: cat.movies[0] }, ctx({ has: () => false, motes: () => [{ id: 'm1', name: 'Attic', on, lends }], health: () => 50, ...more })).copies[0]
    expect(at(true, true)).toMatchObject({ mote: { name: 'Attic', on: true }, health: null, inLib: false, from: [{ kind: 'mote', id: 'm1' }] })
    expect(at(false, false).mote).toEqual({ name: 'Attic', on: false })
    expect(at(true, false)).toMatchObject({ mote: null, health: 50 })
    expect(at(true, false, { isPrivate: () => true })).toMatchObject({ private: true, health: null })
  })
})

describe('a plugin\'s row', () => {
  it('standard fields before the bare name', () => {
    const w = plug('Salt.Road.S02E05.720p', { hash: hash(1), size: GB, fields: { kind: 'episode', show: 'Salt Road', season: 2, episode: 5, resolution: '720p', seeders: 1e12, language: 'de', runtime: 2700 } })
    expect(w).toMatchObject({ kind: 'show', title: 'Salt Road', dur: null })
    expect(w.copies[0]).toMatchObject({ season: 2, episode: 5, res: '720p', lang: 'de', seeds: WORK_LIMITS.seeds, opens: false, from: [{ kind: 'plugin', id: 'finder', via: null }] })
  })
  it('keeps the place of the Mote a plugin was borrowed from', () => {
    expect(rowWork(row('A (1999)'), { ...PLUG, via: 'm1' }).copies[0].from[0].via).toBe('m1')
  })
  it('a name out of Object.prototype is no kind', () => {
    for (const kind of ['constructor', '__proto__', 'toString']) expect(plug('Paper Kites (2007)', { fields: { kind } }).kind).toBe('film')
  })
  it('what is known of it here', () => {
    const own = stand(plug('Paper Kites (2007)', { hash: hash(1), ownTrackers: true }), ctx({ has: () => false, health: () => 99 })).copies[0]
    expect(own).toMatchObject({ private: true, health: null })
    const known = stand(plug('Paper Kites (2007)', { hash: hash(1) }), ctx({ health: () => 99 })).copies[0]
    expect(known).toMatchObject({ inLib: true, health: 99 }); expect(known.from.map(s => s.kind)).toEqual(['here', 'plugin'])
    expect(stand(plug('Paper Kites (2007)'), ctx()).copies[0].inLib).toBe(false)
  })
  it('hostile rows come out as plain values, whatever they hold', () => {
    const raw = { items: [null, 7, [], {}, { title: '<img src=x onerror=alert(1)>', year: 1e9, size: -1, link: 'javascript:alert(1)', image: 'http://127.0.0.1/x' }, { title: 'x'.repeat(1e6), fields: 'no' }, { title: 'A', fields: { title: { toString: 1 }, kind: [], seeders: NaN, season: -4 } }, { title: '\u202eevil' }] }
    const items = searchResults(raw, [], 100).items
    const list = ranked(gather(items.map((x, n) => stand(rowWork(x, PLUG, n), ctx()))), ask('img'), {})
    for (const w of list) { expect(typeof w.title).toBe('string'); expect(w.copies.every(c => c.link === null)).toBe(true); expect(w.pic).toBeNull() }
    expect(items.length).toBeLessThanOrEqual(4)
  })
})

describe('one work, one card', () => {
  it('the same hash twice is one copy with two sources', () => {
    const two = gather([plug('The.Long.Harbor.1998.1080p.BluRay', { hash: hash(1) }, 0), rowWork(row('Long Harbour something else', { hash: hash(1), size: GB, fields: { seeders: 9 } }), { ...PLUG, id: 'other', name: 'Other' }, 0)])
    expect(two).toHaveLength(1)
    expect(two[0].copies).toHaveLength(1)
    expect(two[0].copies[0]).toMatchObject({ size: GB, seeds: 9 }); expect(two[0].copies[0].from.map(s => s.name)).toEqual(['Finder', 'Other'])
  })
  it('the same name and year, or the same number, is one work; a remake or another maker is not', () => {
    const n = list => gather(list).length
    expect(n([plug('Paper Kites (2007)', { hash: hash(1) }), plug('Paper.Kites.2007.720p.WEB-DL', { hash: hash(2) })])).toBe(1)
    expect(n([plug('Paper Kites (2007)', { hash: hash(1) }), plug('Paper Kites (2019)', { hash: hash(2) })])).toBe(2)
    expect(n([plug('A (2007)', { fields: { kind: 'movie', imdb: 'tt1' } }), plug('B (2007)', { fields: { kind: 'movie', imdb: 'tt1' } })])).toBe(1)
    expect(n([plug('A - Hits FLAC'), plug('B - Hits FLAC')])).toBe(2)
    expect(n([plug('A - Hits FLAC'), plug('A - Hits (2001) MP3')])).toBe(1)
  })
  it('the library\'s card takes a plugin\'s copy in; what came first keeps its id', () => {
    const cat = build([entry([['Paper Kites (2007).mkv', GB]])])
    const lib = libraryWork({ kind: 'movie', item: cat.movies[0] }, ctx())
    const [w, ...rest] = gather([lib, plug('Paper.Kites.2007.1080p.BluRay', { hash: hash(5), link: 'https://site.example/1' })])
    expect(rest).toEqual([]); expect(w.id).toBe(lib.id); expect(w.copies).toHaveLength(2); expect(w.copies[1].link).toBe('https://site.example/1')
  })
  it('a work holds so many copies and no more', () => {
    const list = Array.from({ length: WORK_LIMITS.copies + 50 }, (_, n) => plug('Paper Kites (2007)', { hash: hash(n + 1) }, n))
    expect(gather(list)[0].copies).toHaveLength(WORK_LIMITS.copies)
  })
})

describe('the order', () => {
  const typed = (text, rows) => { const t = readTyped(text); return ranked(gather(rows.map((x, n) => rowWork(x, PLUG, n))), ask(t.words), {}, t.at.length ? { ask: ask(text), at: t.at } : null) }
  it('what a plugin answered is never hidden: a weak match stands last', () => {
    expect(typed('lanterns season 2', [row('Lanterns.S02.1080p.WEB-DL.x265'), row('Lanterns.S02E01.1080p.WEB-DL'), row('Lanterns Season 2 Complete 720p')])[0].copies).toHaveLength(3)
    expect(typed('harbor x265', [row('Long.Harbor.1998.1080p.BluRay.x265')])[0].r.tier).toBeGreaterThan(0) // the name as its source wrote it counts too
    const got = typed('castle in the sky', [row('Sora no Shiro 1986 1080p BluRay'), row('Castle in the Sky (1986)')])
    expect(got.map(w => [w.title, w.r.tier])).toEqual([['Castle in the Sky', 3], ['Sora No Shiro', 0]])
    expect(typed('zzz -sora', [row('Sora no Shiro 1986 1080p BluRay')])).toEqual([]) // what the words leave out stays out
  })
  it('typed words that are a title are no filter for it, and it comes first', () => {
    for (const [text, name] of [['the kites of music', 'The.Kites.of.Music.1965.1080p.BluRay'], ['black books', 'Black.Books.S01.1080p'], ['music and letters', 'Music.and.Letters.2007.1080p.BluRay']]) {
      const got = typed(text, [row('Kites Black Letters - Hits FLAC', { fields: { seeders: 900 } }), row(name)])
      expect(got[0], text).toMatchObject({ whole: true }); const t = readTyped(text)
      expect(apply(got, t.keys, [], t.keys).map(w => w.title), text).toContain(got[0].title)
      expect(apply(got, t.keys).includes(got[0]), text).toBe(false) // the same filter pressed is one
    }
  })
  it('what a row says of itself stays with its copy', () => {
    const c = x => rowWork(row('Paper Kites (2007)', x), PLUG).copies[0]
    expect(c({ subtitle: 'from the archive', meta: ['FLAC', '12 files'], link: 'https://site.example/1' })).toMatchObject({ note: 'from the archive · FLAC · 12 files', link: 'https://site.example/1' })
    expect(c({ subtitle: 'Ada Example', meta: ['film', '4 seeders'], fields: { seeders: 4 } })).toMatchObject({ note: 'Ada Example', seeds: 4 }) // the fields are said by themselves
    expect(c({ subtitle: 'x'.repeat(1e5) }).note.length).toBeLessThanOrEqual(WORK_LIMITS.name)
  })
  it('a plugin is not asked for what only the library knows', () => {
    expect(['is:watched harbor', 'added:<7d', 'file:x'].map(t => libraryOnly(parse(t)))).toEqual([true, true, true])
    expect(['harbor', 'kind:movie harbor', 'year:1998 harbor'].map(t => libraryOnly(parse(t)))).toEqual([false, false, false])
  })
  it('rows keep to the query words', () => {
    const w = plug('The.Long.Harbor.1998.1080p.BluRay', { size: 4 * GB })
    const ok = t => keeps(w, w.copies[0], parse(t))
    expect(['kind:movie harbor', 'kind:show harbor', '-kind:movie harbor', 'year:1998 harbor', 'year:<1990 harbor', 'res:1080p harbor', 'res:720p harbor', 'harbor -long', 'harbor -short'].map(ok)).toEqual([true, false, false, true, false, true, false, false, true])
  })
  it('the best copy first, whatever does not fit gone, the same order every time', () => {
    const rows = [plug('Glass Orchard (2021)', { hash: hash(1), size: 58 * GB, fields: { kind: 'movie', runtime: 6600, seeders: 900 } }), plug('Glass.Orchard.2021.720p.WEB-DL', { hash: hash(2), size: 2 * GB, fields: { seeders: 40 } }), plug('Nothing Alike (1980)', { hash: hash(3) })]
    const a = ranked(gather(rows), ask('glass orchard'), { peak: 3e6 })
    expect(a.map(w => w.r.tier > 0)).toEqual([true, false]); expect(a[0].copies.map(c => c.hash)).toEqual([hash(2), hash(1)])
    const b = ranked(gather([rows[1], rows[0], rows[2]]), ask('glass orchard'), { peak: 3e6 })
    expect(b[0].copies.map(c => c.hash)).toEqual([hash(2), hash(1)])
  })
  it('what the library found by a file\'s name stays, in the last tier at least; `sort:` keeps its own order', () => {
    const cat = build([entry([['Paper Kites (2007).mkv', GB]]), entry([['Glass Orchard (2021).mkv', GB]])])
    const works = [1, 0].map((i, n) => libraryWork({ kind: 'movie', item: cat.movies[i], floor: true, n }, ctx()))
    expect(ranked(gather(works), ask('zzzz'), {})).toHaveLength(2)
    expect(ranked(gather(works), ask('sort:title kites'), {}).map(w => w.id)).toEqual(works.map(w => w.id))
  })
  it('10,000 rows in time', () => {
    const rows = Array.from({ length: 10000 }, (_, n) => row(n % 3 ? `Long Harbor ${n % 900} (${1950 + n % 70})` : `Long.Harbor.S${n % 40}E${n % 20}.720p.WEB`, { hash: hash(n + 1), size: GB }))
    const at = performance.now()
    const out = ranked(gather(rows.map((x, n) => stand(rowWork(x, PLUG, n), ctx()))), ask('long harbor 12'), {})
    expect(out.length).toBeGreaterThan(100)
    expect(performance.now() - at).toBeLessThan(6000)
  }, 20000)
  it('a list all of one name is no slower', () => {
    const rows = Array.from({ length: 10000 }, (_, n) => row(`Artist ${n} - Hits (${1900 + n % 120}) FLAC`, { hash: hash(n + 1) }))
    const at = performance.now()
    gather(rows.map((x, n) => rowWork(x, PLUG, n)))
    expect(performance.now() - at).toBeLessThan(6000)
  }, 20000)
})

describe('a copy that was added', () => {
  const film = (n, year = 2000, title = 'Kite Winter') => plug(title, { hash: hash(n), size: GB, fields: { kind: 'movie', title, year } }, n)
  const raw = (n, i = null) => libraryWork({ kind: 'file', item: { h: hash(n), i, name: 'kw', title: 'kw.' + n, size: GB, media: true } }, ctx())
  const movie = (n, title, year) => ({ ...raw(n), id: 'movie:' + title + n, kind: 'film', raw: false, title, year, item: { kind: 'movie', item: { id: title + n } } })
  const cards = (list, mine) => gather(list, mine).map(w => [w.title, w.copies.map(c => parseInt(c.hash, 16)).sort()])
  it('stays in its card, whichever of its rows came first', () => {
    for (const n of [1, 2, 3]) expect(cards([raw(n), film(1), film(2), film(3)])).toEqual([['Kite Winter', [1, 2, 3]]])
    expect(cards([raw(1), raw(3), film(1), film(2), film(3)])).toEqual([['Kite Winter', [1, 2, 3]]])
    expect(cards([raw(1), movie(9, 'Kite Winter', 2000), film(1), film(2)])).toEqual([['Kite Winter', [1, 2, 9]]])
    expect(cards([movie(2, 'Kite Winter', null), film(1), film(2)])).toEqual([['Kite Winter', [1, 2]]])
  })
  it('also when the library reads another name in it, if it was added here', () => {
    const list = [movie(2, 'Kw', null), film(1), film(2)]
    expect(cards(list, new Set([hash(2)]))).toEqual([['Kw', [1, 2]]])
    expect(ranked(gather(list, new Set([hash(2)])), ask('kite winter'), {})).toHaveLength(1)
    expect(cards(list)).toEqual([['Kw', [2]], ['Kite Winter', [1]]]) // a plugin's word alone joins no others to it
  })
  it('another film of that name, and a torrent of several files, stay apart', () => {
    expect(cards([raw(1), film(1), film(2, 1980)])).toEqual([['Kite Winter', [1]], ['Kite Winter', [2]]])
    expect(cards([raw(1, 0), raw(1, 1), film(1), film(2)])).toHaveLength(3)
  })
  it('each copy knows the library item it is', () => {
    const [w] = gather([movie(9, 'Kite Winter', 2000), raw(1), film(1)]); expect(w.item.kind).toBe('movie')
    expect(gather([raw(1), plug('Kite Winter', { hash: hash(1), fields: { kind: 'movie', title: 'Kite Winter', year: 2000, resolution: '720p' } })])[0].copies[0].quality).toBe('720p'); expect(w.copies.map(c => c.lib.kind)).toEqual(['file', 'file'])
  })
})

it('one plugin that keeps its own trackers is enough: the hash is asked about nowhere', () => {
  const at = own => stand(plug('Kite Winter', { hash: hash(1), ownTrackers: own }, 1), ctx({ has: () => false, health: () => ({ s: 1 }) }))
  for (const list of [[false, true], [true, false]]) { const [w] = gather(list.map(at)); expect(w.copies).toHaveLength(1); expect(w.copies[0]).toMatchObject({ private: true, health: null }) }
})
