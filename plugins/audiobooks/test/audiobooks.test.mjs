import { describe, it, expect } from 'vitest'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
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
  const ch = [f('b/Chapter 10.mp3', { i: 2, dur: 100 }), f('b/Chapter 2.mp3', { i: 1, dur: 100 }), f('b/Chapter 1.mp3', { i: 0, dur: 100 }), f('b/cover.jpg', { i: 3 })]
  it('orders chapters by number, audio only', () => {
    expect(books.chapters({ fileList: ch }).map(c => c.i)).toEqual([0, 1, 2])
    expect(books.chapters({})).toEqual([])
  })
  it('resumes where you stopped and moves on after a finished chapter', () => {
    const list = books.chapters({ fileList: ch })
    expect(books.progress(list)).toEqual({ done: 0, at: 0, t: 0, started: false })
    expect(books.progress([])).toMatchObject({ started: false })
    list[0].position = { t: 100, d: 100, at: 1 }
    list[1].position = { t: 30, d: 100, at: 2 }
    expect(books.progress(list)).toEqual({ done: 130 / 300, at: 1, t: 30, started: true })
    list[1].position = { t: 99, d: 100, at: 3 }
    expect(books.progress(list)).toMatchObject({ at: 2, t: 0 })
    const unknown = [f('a.mp3', { position: { t: 5, d: 0, at: 1 } }), f('b.mp3')]
    expect(books.progress(unknown)).toMatchObject({ done: 0.5, at: 0, t: 5 })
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
