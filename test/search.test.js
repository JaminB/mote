import { describe, it, expect } from 'vitest'
import { createIndex, docsOf, group, WEIGHT, whyText, HINT, cap, SHOW_MAX, rowsFor, usesHealth } from '../js/search.js'
import { parse } from '../js/query.js'
import { build } from '../js/catalog.js'
import { classifyTorrent } from '../js/infer.js'
import { entry, GB } from './fixtures.js'

const NOW = Date.UTC(2026, 11, 18)
const withCls = e => { e.cls = classifyTorrent(e.files); return e }
const lib = () => {
  const movie = withCls(entry(['Alien (1979)/Alien.1979.1080p.BluRay.x264-GRP.mkv', 'Alien (1979)/Sample/sample.mkv'], { n: 'Alien 1979', added: NOW - 5 * 86400000 }))
  const amelie = withCls(entry(['Amélie (2001)/Amelie.2001.720p.WEB-DL.mkv'], { n: 'Amelie', added: Date.UTC(2020, 0, 1) }))
  const show = withCls(entry(['The Wire/Season 1/The.Wire.S01E01.The.Target.720p.HDTV.mkv', 'The Wire/Season 1/The.Wire.S01E02.The.Detail.720p.HDTV.mkv'], { n: 'The Wire S01', added: NOW - 40 * 86400000, w: { 0: 1700000000 }, pos: { 1: [100, 3000, 1700000100] } }))
  const album = withCls(entry([['Pink Floyd/The Wall (1979)/01 - In the Flesh.flac', 30e6], ['Pink Floyd/The Wall (1979)/02 - The Thin Ice.flac', 30e6], ['Pink Floyd/The Wall (1979)/cover.jpg', 1e5]], { n: 'The Wall' }))
  const iso = withCls(entry([['linux.iso', 2 * GB]], { n: 'Some Linux ISO' })); iso.size = 2 * GB
  const pending = { h: 'f'.repeat(40), n: 'waiting for metadata', added: 1 }
  return { movie, amelie, show, album, iso, pending }
}

function setup () {
  const L = lib()
  const ix = createIndex()
  for (const e of Object.values(L)) ix.put(e)
  const run = (q, ctx) => ix.run(parse(q, NOW), ctx)
  return { L, ix, run }
}

describe('search: documents', () => {
  it('one per media file (samples and pictures left out) and one per torrent', () => {
    const { movie, album, pending } = lib()
    expect(docsOf(movie).map(d => d.id)).toEqual([movie.h, movie.h + ':0'])
    expect(docsOf(album).map(d => d.i)).toEqual([null, 0, 1])
    expect(docsOf(pending)).toHaveLength(1)
    const d = docsOf(movie)[1]
    expect(d).toMatchObject({ kind: 'movie', year: 1979, res: '1080p', source: 'bluray', codec: ['x264'], is: 'unwatched', size: 1073741824 })
    expect(docsOf(movie)[0]).toMatchObject({ kind: 'movie', text: { name: 'Alien 1979' } })
  })

  it('a torrent of one episode is a show', () => {
    const e = entry(['Night.Harbor.S01E03.mkv'])
    e.cls = classifyTorrent(e.files)
    expect(e.cls.kind).toBe('episode')
    expect(docsOf(e)[0].kind).toBe('show')
  })
  it('episodes are shows, tracks music; watched and in progress come from the entry', () => {
    const { show, album } = lib()
    const [, e1, e2] = docsOf(show)
    expect(e1).toMatchObject({ kind: 'show', is: 'watched', played: 1700000000000 })
    expect(e1.text).toMatchObject({ show: 'The Wire', title: 'The Target' })
    expect(e2).toMatchObject({ is: 'progress', played: 1700000100000 })
    expect(docsOf(album)[1]).toMatchObject({ kind: 'music', text: { artist: 'Pink Floyd', album: 'The Wall', title: 'In the Flesh' } })
  })
})

describe('search: running a query', () => {
  it('text matches word prefixes, all words required, diacritics folded', () => {
    const { L, run } = setup()
    expect(run('alie').map(x => x.id)).toEqual([L.movie.h + ':0', L.movie.h])
    expect(run('amelie').map(x => x.h)).toContain(L.amelie.h)
    expect(run('AMÉLIE 2001').map(x => x.id)).toEqual([L.amelie.h + ':0'])
    expect(run('alien zzz')).toEqual([])
    expect(run('')).toHaveLength(Object.values(L).reduce((n, e) => n + docsOf(e).length, 0))
  })

  it('ranks the title above the file name, and says why when it is not the title', () => {
    const { L, run } = setup()
    const hits = run('thin')
    expect(hits[0]).toMatchObject({ id: L.album.h + ':1', score: WEIGHT.title, why: [] })
    const why = run('hdtv')
    expect(why[0].why).toEqual([{ field: 'file', text: 'The Wire/Season 1/The.Wire.S01E01.The.Target.720p.HDTV.mkv' }])
    expect(run('wire').find(x => x.i === null).why).toEqual([]) // a torrent matched by its name: obvious
  })

  it('phrases need the words in order, side by side', () => {
    const { L, run } = setup()
    expect(run('"the wall"').map(x => x.h)).toContain(L.album.h)
    expect(run('"wall the"')).toEqual([])
    expect(run('"the targ"').map(x => x.id)).toEqual([L.show.h + ':0'])
  })

  it('field filters, ranges, negation and field text', () => {
    const { L, run } = setup()
    const ids = q => run(q).map(x => x.id).sort()
    expect(ids('kind:movie -kind:show year:1970..1989')).toEqual([L.movie.h + ':0'])
    expect(ids('res:720p kind:show')).toEqual([L.show.h + ':0', L.show.h + ':1'])
    expect(ids('is:progress')).toEqual([L.show.h + ':1'])
    expect(ids('kind:show -is:unwatched').filter(id => id.includes(':'))).toEqual([L.show.h + ':0', L.show.h + ':1'])
    expect(ids('source:web-dl')).toEqual([L.amelie.h + ':0'])
    expect(ids('codec:h264')).toEqual([L.movie.h + ':0'])
    expect(ids('added:<7d kind:movie')).toEqual([L.movie.h, L.movie.h + ':0'])
    expect(ids('played:2023 kind:show')).toEqual([L.show.h + ':0', L.show.h + ':1'])
    expect(ids('size:>1.5gb')).toEqual([L.iso.h])
    expect(ids('artist:floyd')).toEqual([L.album.h + ':0', L.album.h + ':1'])
    expect(ids('alien -name:alien')).toEqual([])
    expect(ids('the -kind:music -kind:show')).toEqual([])
  })

  it('health comes with the query: a score in range matches, no score never does', () => {
    const { L, run } = setup()
    const health = h => h === L.movie.h ? 90 : h === L.amelie.h ? 20 : null
    const ids = q => run(q, { health }).map(x => x.id).sort()
    expect(ids('health:>70')).toEqual([L.movie.h, L.movie.h + ':0'].sort())
    expect(ids('health:<25')).toEqual([L.amelie.h, L.amelie.h + ':0'].sort())
    expect(ids('health:>70 -health:>70').length).toBe(0)
    expect(run('health:>0')).toEqual([]) // no scores known: nothing matches a range
    expect(run('health:>70', { health: () => 'high' })).toEqual([])
  })

  it('disk comes from the bridge at query time, not from the index', () => {
    const { L, run } = setup()
    const disk = (h, i) => h === L.movie.h && i === 0 ? 'kept' : h === L.amelie.h && i === 0 ? 'cached' : null
    expect(run('disk:cached', { disk }).map(x => x.id).sort()).toEqual([L.amelie.h + ':0', L.movie.h + ':0'].sort())
    expect(run('disk:kept', { disk }).map(x => x.id)).toEqual([L.movie.h + ':0'])
    expect(run('kind:movie -disk:cached', { disk })).toEqual([]) // disk is about files: their torrents do not stand in for them
    expect(run('disk:kept')).toEqual([]) // no bridge: nothing is on disk
  })

  it('stays correct through upsert, update and remove', () => {
    const { L, ix, run } = setup()
    expect(ix.size).toBeGreaterThan(5)
    L.movie.files[0].m = { ...L.movie.files[0].m, title: 'Aliens', year: 1986 }
    ix.put(L.movie)
    expect(run('year:1979 kind:movie')).toEqual([])
    expect(run('aliens').map(x => x.id)).toContain(L.movie.h + ':0')
    expect(run('alien').map(x => x.id)).toContain(L.movie.h + ':0') // prefix of aliens
    ix.remove(L.movie.h)
    expect(run('alien')).toEqual([])
    expect(run('kind:movie').map(x => x.h)).toEqual([L.amelie.h, L.amelie.h])
    expect(ix.doc(L.movie.h)).toBeUndefined()
    ix.remove('nope')
    // a token used by two docs survives removing one of them
    ix.put(L.movie)
    ix.remove(L.amelie.h)
    expect(run('1979').length).toBeGreaterThan(0)
  })
})

describe('search: groups', () => {
  it('groups hits the way the catalog does', () => {
    const { L, run } = setup()
    const cat = build(Object.values(L))
    const get = h => Object.values(L).find(e => e.h === h)
    const g = group(cat, run('the'), get)
    expect(g.shows.map(r => r.item.title)).toEqual(['The Wire'])
    expect(g.shows[0].episodes.map(ep => ep.episode)).toEqual([1, 2])
    expect(g.music.map(r => r.item.title)).toEqual(['The Wall'])
    expect(g.music[0].tracks.map(t => t.title).sort()).toEqual(['In the Flesh', 'The Thin Ice'])
    expect(g.files).toEqual([]) // both torrents are represented by their matching files
    expect(g.total).toBe(g.movies.length + g.shows.length + g.music.length + g.files.length)
    const m = group(cat, run('1979'), get)
    expect(m.movies.map(r => r.item.title)).toEqual(['Alien'])
    expect(group(cat, run('linux'), get).files.map(r => [r.entry.n, r.i])).toEqual([['Some Linux ISO', null]])
    expect(group(cat, [{ h: 'nope', i: null, score: 1, why: [] }], get).total).toBe(0)
  })

  it('an extra counts for its film, with the reason', () => {
    const e = withCls(entry(['Heat (1995)/Heat.1995.mkv', 'Heat (1995)/Featurettes/Making Of.mkv'], { n: 'Heat' }))
    const ix = createIndex(); ix.put(e)
    const cat = build([e])
    const g = group(cat, ix.run(parse('making', NOW)), () => e)
    expect(g.movies.map(r => r.item.title)).toEqual(['Heat'])
    expect(g.movies[0].why[0].field).toBe('extra')
  })

  it('sorts by relevance, or by the field asked for', () => {
    const { L, run } = setup()
    const cat = build(Object.values(L))
    const get = h => Object.values(L).find(e => e.h === h)
    const hits = run('kind:movie')
    expect(group(cat, hits, get, { by: 'year', dir: 'asc' }).movies.map(r => r.item.year)).toEqual([1979, 2001])
    expect(group(cat, hits, get, { by: 'year', dir: null }).movies.map(r => r.item.year)).toEqual([2001, 1979])
    expect(group(cat, hits, get, { by: 'relevance' }).movies).toHaveLength(2)
    const files = run('kind:movie,other')
    expect(group(cat, files, get, { by: 'added', dir: 'asc' }).files.map(r => r.entry.n)[0]).toBe('waiting for metadata')
    expect(group(cat, files, get, { by: 'played' }).files.length).toBeGreaterThan(0)
    expect(group(cat, files, get, { by: 'title', dir: 'desc' }).files.map(r => r.entry.n)[0]).toBe('waiting for metadata')
  })
})

describe('search: sort:health', () => {
  it('orders items and files by their stream-health score, best first, no score last', () => {
    const { L, run } = setup()
    const cat = build(Object.values(L))
    const get = h => Object.values(L).find(e => e.h === h)
    const score = { [L.amelie.h]: 90, [L.movie.h]: 20 }
    const hOf = x => score[x.h ?? x.versions?.[0]?.parts?.[0]?.h] ?? null
    const hits = run('kind:movie')
    expect(group(cat, hits, get, { by: 'health' }, hOf).movies.map(r => hOf(r.item))).toEqual([90, 20])
    expect(group(cat, hits, get, { by: 'health', dir: 'asc' }, hOf).movies.map(r => hOf(r.item))).toEqual([20, 90])
    expect(group(cat, hits, get, { by: 'health' }).movies).toHaveLength(2) // no scores: still listed
    const files = group(cat, run('kind:movie,other'), get, { by: 'health' }, hOf).files
    expect(files.length).toBeGreaterThan(0)
    expect(files.every(r => hOf(r.entry) === null)).toBe(true)
  })
  it('a tie goes to more seeders, then to relevance', () => {
    const { L, run } = setup()
    const cat = build(Object.values(L))
    const get = h => Object.values(L).find(e => e.h === h)
    const key = x => x.h ?? x.versions?.[0]?.parts?.[0]?.h
    const hOf = () => 50
    const hits = run('kind:movie')
    const rel = group(cat, hits, get, null).movies.map(r => key(r.item))
    expect(group(cat, hits, get, { by: 'health' }, hOf).movies.map(r => key(r.item))).toEqual(rel)
    const seeds = { [L.amelie.h]: 3, [L.movie.h]: 900 }
    expect(group(cat, hits, get, { by: 'health' }, hOf, x => seeds[key(x)]).movies.map(r => key(r.item))).toEqual([L.movie.h, L.amelie.h])
    const seeds2 = { [L.amelie.h]: 900, [L.movie.h]: 3 }
    expect(group(cat, hits, get, { by: 'health', dir: 'asc' }, hOf, x => seeds2[key(x)]).movies.map(r => key(r.item))).toEqual([L.amelie.h, L.movie.h])
  })
  it('usesHealth: a health filter or sort:health', () => {
    expect(usesHealth(parse('health:>60'))).toBe(true)
    expect(usesHealth(parse('kind:movie sort:health'))).toBe(true)
    expect(usesHealth(parse('kind:movie sort:year'))).toBe(false)
    expect(usesHealth(parse('-health:<10 x'))).toBe(true)
    expect(usesHealth(null)).toBe(false)
  })
})

describe('search: words', () => {
  it('says why, with a file reduced to its name', () => {
    expect(whyText([{ field: 'file', text: 'a/b/c.mkv' }, { field: 'name', text: 'Some Torrent' }])).toBe('file: c.mkv · torrent: Some Torrent')
    expect(whyText([{ field: 'odd', text: 1 }])).toBe('odd: 1')
    expect(whyText(null)).toBe('')
    expect(HINT).toMatch(/kind:movie/)
  })
  it('caps a long group', () => {
    expect(cap([1, 2, 3], 2)).toEqual({ shown: [1, 2], more: 1 })
    expect(cap([1]).more).toBe(0)
    expect(SHOW_MAX).toBeGreaterThan(10)
  })
})

describe('search: torrents and their files', () => {
  it('a torrent is listed by itself only when none of its files matched', () => {
    const { L, run } = setup()
    const cat = build(Object.values(L))
    const get = h => Object.values(L).find(e => e.h === h)
    const g = group(cat, run('kind:music'), get)
    expect(g.music).toHaveLength(1)
    expect(g.files).toEqual([])
    expect(g.total).toBe(1)
    expect(group(cat, run('linux'), get).files.map(r => r.i)).toEqual([null]) // the ISO is not media: the torrent stands for it
  })
})

describe('search: rows under a tile', () => {
  it('lists episodes or tracks only when the match narrows them, a few at most', () => {
    expect(rowsFor({ episodes: [1, 2], tracks: [] }, 10)).toEqual([1, 2])
    expect(rowsFor({ episodes: [1, 2], tracks: [] }, 2)).toEqual([])
    expect(rowsFor({ episodes: [], tracks: [1, 2, 3, 4, 5, 6, 7] }, 12)).toEqual([1, 2, 3, 4, 5])
    expect(rowsFor({ episodes: [] }, 3)).toEqual([])
  })
})

describe('search: review fixes', () => {
  it('a torrent does not slip past what excluded all its files', () => {
    const { L, run } = setup()
    const ids = q => run(q).map(x => x.id)
    expect(ids('kind:show -is:watched -is:progress')).toEqual([])
    expect(ids('kind:show -res:720p')).toEqual([])
    expect(ids('wire -title:target -title:detail')).toEqual([])
    expect(ids('-codec:x264 kind:movie').filter(id => id.startsWith(L.movie.h))).toEqual([])
    const cat = build(Object.values(L))
    expect(group(cat, run('kind:show -is:watched -is:progress'), h => Object.values(L).find(e => e.h === h)).total).toBe(0)
    // what the torrent document itself carries still finds it
    expect(ids('linux size:>1gb')).toEqual([L.iso.h])
    expect(ids('"the wire s01"')).toContain(L.show.h)
  })
})

describe('search: audiobooks', () => {
  const setupBooks = () => {
    const book = withCls(entry([1, 2, 3].map(n => `Jane Austen/Highbury Tales/01 - Emma (read by Ann Reader)/Chapter ${n}.mp3`), { n: 'emma', x: { 0: { artist: 'Jane Austen', album: 'Emma', title: 'The Ball' } } }))
    const album = withCls(entry(['Emma Band/Emma/01 - a.mp3', 'Emma Band/Emma/02 - b.mp3'], { n: 'lp' }))
    const ix = createIndex()
    for (const e of [book, album]) ix.put(e)
    const cat = build([book, album])
    const find = q => group(cat, ix.run(parse(q, NOW)), h => [book, album].find(e => e.h === h))
    return { find, book }
  }
  it('are a kind and a group of their own, with author, narrator, book and series fields', () => {
    const { find, book } = setupBooks()
    expect(docsOf(book)[0].kind).toEqual(['audiobook', 'book'])
    for (const q of ['kind:audiobook', 'kind:books', 'author:austen', 'narrator:reader', 'book:emma', 'series:highbury']) {
      const g = find(q)
      expect([q, g.books.map(r => r.item.title), g.music.length]).toEqual([q, ['Emma'], 0])
    }
    expect(find('kind:music').books).toEqual([])
    expect(find('artist:austen').total).toBe(0)
  })
  it('plain words find both, and a match that picks out a chapter lists it', () => {
    const { find } = setupBooks()
    const g = find('emma')
    expect([g.books.length, g.music.length, g.total]).toEqual([1, 1, 2])
    const r = find('ball').books[0]
    expect(rowsFor(r, r.item.chapters.length).map(c => c.title)).toEqual(['The Ball'])
    // a chapter only another recording has is still listed, and plays from that one
    const a = withCls(entry(['Emma A (Unabridged)/Chapter 1.mp3', 'Emma A (Unabridged)/Chapter 2.mp3'].map(p => p.replace(' A', '')), { pos: { 0: [90, 600, 9] } }))
    const b = withCls(entry(['Emma (Unabridged)/1.mp3', 'Emma (Unabridged)/2.mp3', 'Emma (Unabridged)/3.mp3'], { x: { 1: { title: 'Prologue' } } }))
    const ix = createIndex(); ix.put(a); ix.put(b)
    const [row] = group(build([a, b]), ix.run(parse('title:prologue', NOW)), h => h === a.h ? a : b).books
    expect(row.item.versions).toHaveLength(2)
    expect(row.chapters.map(c => [c.title, c.ref])).toEqual([['Prologue', { h: b.h, i: 1 }]])
    // pieces without names of their own are not listed
    const pieces = withCls(entry([1, 2, 3].map(n => `Emma (Unabridged)/Emma 0${n}.mp3`)))
    const iy = createIndex(); iy.put(pieces)
    expect(group(build([pieces]), iy.run(parse('emma', NOW)), () => pieces).books[0].chapters).toEqual([])
    expect(whyText(find('austen').books[0].why)).toBe('author: Jane Austen / Ann Reader')
  })
})
