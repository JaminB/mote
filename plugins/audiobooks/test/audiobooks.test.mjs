import { describe, it, expect } from 'vitest'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import fs from 'node:fs'
import { readPluginDir, runPlugin, fakeDeps } from '../../../test/pluginkit.js'
import { check } from '../../../js/plugin-view.js'

const require = createRequire(import.meta.url)
const { classify, describe: about } = require('../lib/classify.js')
const books = require('../lib/books.js')
const librivox = require('../lib/librivox.js')
const dir = join(dirname(fileURLToPath(import.meta.url)), '..')
const f = (path, over = {}) => ({ path, size: 1, kind: 'audio', title: null, artist: null, album: null, track: null, dur: null, ...over })
const H = 'a'.repeat(40)

describe('audiobooks: what counts as an audiobook', () => {
  it('claims an m4b, a named audiobook and LibriVox file names', () => {
    expect(classify({ h: H, name: 'Dune', files: [f('Dune.m4b')] }).data.why).toBe('m4b')
    expect(classify({ h: H, name: 'Frank Herbert - Dune (Unabridged)', files: [f('01.mp3'), f('02.mp3')] }).data.why).toBe('named')
    expect(classify({ h: H, name: 'x', files: [f('a/01.mp3', { album: 'Dune Audiobook' })] }).data.why).toBe('named')
    expect(classify({ h: H, name: 'pride', files: ['01', '02', '03'].map(n => f(`pride_${n}_austen_64kb.mp3`)) }).data.why).toBe('librivox')
  })
  it('claims a folder of numbered chapters and long tracks', () => {
    expect(classify({ h: H, name: 'Some Book', files: [1, 2, 3, 4].map(n => f(`Some Book/Chapter ${n}.mp3`)) }).data.why).toBe('chapters')
    expect(classify({ h: H, name: 'Talks', files: [1, 2, 3].map(n => f(`${n}.mp3`, { dur: 1800 })) }).data.why).toBe('long')
  })
  it('leaves music alone', () => {
    expect(classify({ h: H, name: 'Album', files: [1, 2, 3, 4, 5].map(n => f(`0${n} Song ${n}.mp3`, { dur: 240, artist: 'Band', album: 'Album' })) })).toBe(null)
    expect(classify({ h: H, name: 'Film', files: [f('film.mkv', { kind: 'video' })] })).toBe(null)
    expect(classify({ h: H, name: 'Two chapters', files: [f('Chapter 1.mp3'), f('Chapter 2.mp3')] })).toBe(null)
    expect(classify({ h: H, name: 'scattered', files: [f('a/Chapter 1.mp3'), f('b/Chapter 2.mp3'), f('c/Chapter 3.mp3')] })).toBe(null)
  })
  it('reads author, title and series from tags or the name', () => {
    expect(about({ name: 'Frank Herbert - Dune (Dune Chronicles #1) [Unabridged]' }, [])).toEqual({ author: 'Frank Herbert', title: 'Dune', series: 'Dune Chronicles', number: 1 })
    expect(about({ name: 'whatever' }, [f('1.mp3', { artist: 'Jane Austen', album: 'Emma' })])).toMatchObject({ author: 'Jane Austen', title: 'Emma', series: null })
    expect(about({ name: 'The_Expanse_Book_2' }, [])).toMatchObject({ series: 'The Expanse', number: 2, author: null })
    expect(about({ name: '' }, []).title).toBe('untitled')
  })
})

describe('audiobooks: chapters, progress and shelves', () => {
  const ch = [f('b/Chapter 10.mp3', { i: 2, dur: 100 }), f('b/Chapter 2.mp3', { i: 1, dur: 100 }), f('b/Chapter 1.mp3', { i: 0, dur: 100 }), f('b/cover.jpg', { i: 3, kind: 'image' })]
  it('orders chapters by number, audio only', () => {
    expect(books.chapters({ fileList: ch }).map(c => c.i)).toEqual([0, 1, 2])
    expect(books.chapters({})).toEqual([])
  })
  it('resumes where you stopped and moves on after a finished chapter', () => {
    const list = books.chapters({ fileList: ch })
    expect(books.progress(list)).toEqual({ done: 0, at: 0, t: 0, started: false, finished: false })
    expect(books.progress([])).toMatchObject({ started: false })
    list[0].position = { t: 100, d: 100, at: 1 }
    list[1].position = { t: 30, d: 100, at: 2 }
    expect(books.progress(list)).toEqual({ done: 130 / 300, at: 1, t: 30, started: true, finished: false })
    list[1].position = { t: 99, d: 100, at: 3 }
    expect(books.progress(list)).toMatchObject({ at: 2, t: 0 })
    const unknown = [f('a.mp3', { position: { t: 5, d: 0, at: 1 } }), f('b.mp3')]
    expect(books.progress(unknown)).toMatchObject({ done: 0, at: 0, t: 5, started: true }) // how far is not known yet
  })
  it('a chapter the player marked watched counts as heard, and resume moves to the next unfinished one', () => {
    // the player drops a finished chapter's position and records watched instead
    const list = [f('1.mp3', { i: 0, dur: 100, watched: true }), f('2.mp3', { i: 1, dur: 100 }), f('3.mp3', { i: 2, dur: 100 })]
    expect(books.progress(list)).toEqual({ done: 100 / 300, at: 1, t: 0, started: true, finished: false })
    list[1].position = { t: 40, d: 100, at: 7 }
    expect(books.progress(list)).toEqual({ done: 140 / 300, at: 1, t: 40, started: true, finished: false })
    // the chapter being heard finished: go on after it, past ones already heard
    list[1] = { ...list[1], position: null, watched: true }
    list[2].watched = true
    expect(books.progress(list)).toEqual({ done: 1, at: 0, t: 0, started: true, finished: true })
    const gap = [f('1.mp3', { i: 0, dur: 100 }), f('2.mp3', { i: 1, dur: 100, position: { t: 99, d: 100, at: 3 } }), f('3.mp3', { i: 2, dur: 100, watched: true })]
    expect(books.progress(gap)).toMatchObject({ at: 0, t: 0, finished: false }) // wraps round to the one not heard
  })
  // CodeRabbit on 572b795: after 'listen again' the new position was ignored because watched stayed set
  it('a book heard again resumes where the replay is, not as finished', () => {
    const list = [f('1.mp3', { i: 0, dur: 100, watched: true, position: { t: 30, d: 100, at: 9 } }), f('2.mp3', { i: 1, dur: 100, watched: true }), f('3.mp3', { i: 2, dur: 100, watched: true })]
    expect(books.progress(list)).toMatchObject({ at: 0, t: 30, started: true, finished: false })
    expect(books.progress(list).done).toBeCloseTo(230 / 300)
    list[0].position = null // only watched again: the chapter counts as heard
    expect(books.progress(list)).toMatchObject({ finished: true })
  })
  it('weighs chapters by length only when every length is known, else counts chapters', () => {
    const three = [f('1.mp3', { dur: null, position: { t: 300, d: 600, at: 1 } }), f('2.mp3'), f('3.mp3')]
    expect(books.progress(three).done).toBeCloseTo(0.5 / 3) // half of one chapter of three, not 300/602
    const known = [f('1.mp3', { dur: 600, position: { t: 300, d: 600, at: 1 } }), f('2.mp3', { dur: 200 })]
    expect(books.progress(known).done).toBeCloseTo(300 / 800)
  })
  it('counts every audio file the host knows as audio (WAV, AIFF, Matroska audio...), and no other', () => {
    const files = ['a.wav', 'b.aiff', 'c.mka', 'd.weba', 'e.oga', 'f.alac', 'g.aif'].map((p, i) => f(p, { i }))
    expect(books.chapters({ fileList: [...files, f('cover.jpg', { kind: 'image', i: 9 })] })).toHaveLength(7)
    expect(classify({ h: H, name: 'Dune (Unabridged)', files: [f('Dune.wav')] })?.data.why).toBe('named')
    expect(classify({ h: H, name: 'Dune (Unabridged)', files: [f('Dune.jpg', { kind: 'image' })] })).toBe(null)
  })
  it('groups by author or by series, in order', () => {
    const b = (title, author, series, number) => ({ annotation: { title, author, series, number } })
    const list = [b('B', 'Zed'), b('A', 'Amy'), b('Two', 'Amy', 'Saga', 2), b('One', 'Amy', 'Saga', 1), b('Lone', null)]
    expect(books.shelves(list, 'author').map(s => [s.title, s.books.map(x => x.annotation.title)])).toEqual([['Amy', ['A', 'One', 'Two']], ['unknown author', ['Lone']], ['Zed', ['B']]])
    expect(books.shelves(list, 'series').map(s => [s.title, s.books.map(x => x.annotation.title)])).toEqual([['not in a series', ['A', 'B', 'Lone']], ['Saga', ['One', 'Two']]])
  })
  it('writes times as clocks', () => {
    expect(books.clock(65)).toBe('1:05')
    expect(books.clock(3725)).toBe('1:02:05')
    expect(books.clock(null)).toBe(null)
  })
})

describe('audiobooks: LibriVox on the Internet Archive', () => {
  it('searches the librivoxaudio collection and keeps items with torrents', () => {
    expect(new URL(librivox.searchUrl('emma (austen)')).searchParams.get('q')).toBe('(emma AND austen) AND collection:librivoxaudio')
    const r = librivox.results({ response: { docs: [{ identifier: 'emma_0904_librivox', title: 'Emma', creator: ['Jane Austen'], btih: 'B'.repeat(40) }, { identifier: 'x' }] } })
    expect(r).toHaveLength(1)
    expect(r[0]).toMatchObject({ title: 'Emma', author: 'Jane Austen' })
    expect(r[0].magnet).toMatch('xt=urn:btih:' + 'b'.repeat(40))
    expect(r[0].magnet).toMatch('&tr=' + encodeURIComponent('http://bt1.archive.org:6969/announce') + '&tr=' + encodeURIComponent('http://bt2.archive.org:6969/announce'))
    expect(() => librivox.results({})).toThrow('does not understand')
  })
})

describe('audiobooks: the plugin, run in the host', () => {
  const seeded = () => {
    const deps = fakeDeps()
    deps.lib.items.set(H, { h: H, n: 'Jane Austen - Emma', added: 1, partial: false, files: [1, 2, 3].map(n => ({ p: `Emma/Chapter ${n}.mp3`, l: 10, m: { kind: 'audio', dur: 600 } })), pos: { 1: [120, 600, 5] } })
    deps.lib.items.set('b'.repeat(40), { h: 'b'.repeat(40), n: 'Band - Album', added: 2, files: [{ p: '01 Song.mp3', l: 5, m: { kind: 'audio', dur: 200, artist: 'Band', album: 'Album' } }] })
    return deps
  }
  const ctx = { hosts: ['archive.org'], assets: new Set(), thumbs: true }
  it('classifies, shows a shelf and a book, and plays a chapter at the right speed', async () => {
    const deps = seeded()
    const p = await runPlugin(readPluginDir(dir), { deps })
    const items = [...deps.lib.items.values()].map(e => ({ h: e.h, name: e.n, size: 0, files: e.files.map((x, i) => ({ i, path: x.p, size: x.l, kind: 'audio', title: null, artist: x.m.artist || null, album: x.m.album || null, track: null, dur: x.m.dur })) }))
    const claims = await p.call('classify', { media: 'audiobook', items })
    expect(claims).toEqual([{ h: H, kind: 'audiobook', data: expect.objectContaining({ author: 'Jane Austen', title: 'Emma', why: 'chapters' }) }, { h: 'b'.repeat(40), kind: null }])
    deps.lib.annotate(H, p.id, { ...claims[0].data, kind: 'audiobook' })
    const shelf = check(await p.call('view', { tab: 'books', path: '', query: {} }), ctx)
    expect(JSON.stringify(shelf)).toMatch('"title":"continue"')
    expect(JSON.stringify(shelf)).toMatch('book/' + H)
    const book = check(await p.call('view', { tab: 'books', path: 'book/' + H, query: {} }), ctx)
    expect(JSON.stringify(book)).toMatch('resume')
    await p.call('event', { tab: 'books', path: 'book/' + H, event: 'play', value: { i: 1, at: 120 }, values: null })
    expect(deps.calls).toContainEqual(['play', { h: H, i: 1, at: 120, rate: 1 }])
    await p.call('event', { tab: 'books', path: 'book/' + H, event: 'rate', value: null, values: { rate: '1.5' } })
    expect(deps.calls).toContainEqual(['rate', 1.5])
    // a speed chosen before anything plays is kept for the book: shown, and used when it starts
    await p.call('event', { tab: 'books', path: 'book/' + H, event: 'rate', value: null, values: { rate: '1.75' } })
    const again = check(await p.call('view', { tab: 'books', path: 'book/' + H, query: {} }), ctx)
    expect(JSON.stringify(again)).toMatch('"name":"rate","label":"speed","value":"1.75"')
    await p.call('event', { tab: 'books', path: 'book/' + H, event: 'play', value: { i: 0, at: 0 }, values: null })
    expect(deps.calls).toContainEqual(['play', { h: H, i: 0, at: 0, rate: 1.75 }])
    const gone = check(await p.call('view', { tab: 'books', path: 'book/' + 'c'.repeat(40), query: {} }), ctx)
    expect(JSON.stringify(gone)).toMatch('no longer in the library')
    p.close()
  })
  it('an empty shelf, and LibriVox search and add from the tab', async () => {
    const deps = fakeDeps()
    deps.net = { bridge: () => null, fetch: async () => new Response(JSON.stringify({ response: { docs: [{ identifier: 'emma_librivox', title: 'Emma', btih: 'd'.repeat(40) }] } }), { status: 200 }) }
    const p = await runPlugin(readPluginDir(dir), { deps })
    expect(JSON.stringify(await p.call('view', { tab: 'books', path: '', query: {} }))).toMatch('No audiobooks')
    await p.call('event', { tab: 'books', path: 'find', event: 'find', value: null, values: { q: 'emma' } })
    const found = check(await p.call('view', { tab: 'books', path: 'find', query: {} }), ctx)
    expect(JSON.stringify(found)).toMatch('"title":"Emma"')
    await p.call('event', { tab: 'books', path: 'find', event: 'add', value: { magnet: 'magnet:?xt=urn:btih:' + 'd'.repeat(40), name: 'Emma' }, values: null })
    expect(deps.lib.items.has('d'.repeat(40))).toBe(true)
    expect(deps.calls.some(c => c[0] === 'toast')).toBe(true)
    deps.net.fetch = async () => new Response('{}', { status: 500 })
    await p.call('event', { tab: 'books', path: 'find', event: 'find', value: null, values: { q: 'x' } })
    expect(JSON.stringify(await p.call('view', { tab: 'books', path: 'find', query: {} }))).toMatch('Could not search')
    p.close()
  })
})

describe('audiobooks: views the host accepts with the plugin\'s own permissions', () => {
  const man = JSON.parse(fs.readFileSync(join(dir, 'plugin.json'), 'utf8'))
  const ctx = { hosts: man.hosts, assets: new Set(), thumbs: true, perms: new Set(man.permissions) }
  it('a book whose file list is not loaded still shows, with words instead of an action it may not use', async () => {
    const deps = fakeDeps()
    deps.lib.items.set(H, { h: H, n: 'Emma', added: 1, partial: true, files: [{ p: 'Emma/Chapter 1.mp3', l: 10, m: { kind: 'audio' } }] })
    const p = await runPlugin(readPluginDir(dir), { deps })
    deps.lib.annotate(H, p.id, { kind: 'audiobook', title: 'Emma' })
    const v = check(await p.call('view', { tab: 'books', path: 'book/' + H, query: {} }), ctx)
    expect(JSON.stringify(v)).toMatch('Open it in the library')
    p.close()
  })
  // CodeRabbit on 572b795: 1000 books by 1000 authors made one screen of more than the host's 2000 components
  it('every book is reachable through the shelf\'s pages, each screen within the host\'s limits and call budget', async () => {
    const deps = fakeDeps()
    const hx = n => n.toString(16).padStart(40, '0')
    const N = 1000
    let clock = 0 // the screens are a user's pages apart, not a burst: the host's message budget refills
    for (let n = 1; n <= N; n++) deps.lib.items.set(hx(n), { h: hx(n), n: 'Book ' + n, added: n, files: [{ p: 'b.m4b', l: 1, m: { kind: 'audio' } }] })
    const p = await runPlugin(readPluginDir(dir), { deps, now: () => clock })
    for (let n = 1; n <= N; n++) deps.lib.annotate(hx(n), p.id, { kind: 'audiobook', title: 'Book ' + n, author: 'Author ' + n })
    const seen = new Set()
    let path = ''
    for (let screens = 0; screens < 40 && path != null; screens++) {
      clock += 5000
      const v = check(await p.call('view', { tab: 'books', path, query: {} }), ctx) // throws past 2000 components
      const text = JSON.stringify(v)
      for (const m of text.matchAll(/book\/([0-9a-f]{40})/g)) seen.add(m[1])
      const next = [...text.matchAll(/"label":"later[^"]*","action":\{"route":"(page\/\d+)"\}/g)][0]
      path = next ? next[1] : null
    }
    expect(seen.size).toBe(N)
    p.close()
  })
})
