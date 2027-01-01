// What the ebooks of a library may never cost: a place, an edit, a playlist, or the room for them.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import * as lib from '../js/library.js'
import * as D from '../js/docs.js'
import { build } from '../js/catalog.js'
import { memoryBackend } from '../js/detail.js'
import { ITEM_MAX_BYTES } from '../js/sync.js'
import { finishWork } from '../js/booklines.js'
import { MemStorage } from './storage.js'
import { oldPage } from './old-page.js'

const H = c => c.repeat(40)
const T = 'Mara Vell - The Salt Road'
const book = () => [1, 2, 3].map(i => ({ p: `${T}/0${i} - Chapter ${i}.mp3`, l: 2e7 })).concat({ p: `${T}/${T}.epub`, l: 9e5 })
const doc = (h, page = lib) => page.syncDocs().find(d => d.h === h)
const bytes = d => new TextEncoder().encode(JSON.stringify(d)).length
let backend, old
const open = async (page = lib) => { page.configure({ backend }); await page.load(); return page }
const before = async () => { old = oldPage('bridge-v0.10.2'); return open(await old.load('library.js')) }
beforeEach(() => { vi.stubGlobal('localStorage', new MemStorage()); backend = { ...memoryBackend(), durable: true }; old = null; vi.spyOn(console, 'warn').mockImplementation(() => {}) })
afterEach(() => { old?.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers() })

describe('finished, of two forms', () => {
  const work = (heard, read, forms = { listen: true, read: true }) => finishWork({ forms, progress: { finished: heard }, reading: { finished: read } })
  it('is when both are; a press changes only the forms that are not as it says', () => {
    expect(work(false, true)).toEqual({ done: false, listen: true, read: false })
    expect(work(true, false)).toEqual({ done: false, listen: false, read: true })
    expect(work(true, true)).toEqual({ done: true, listen: true, read: true })
    expect(work(false, true, { listen: false, read: true })).toEqual({ done: true, listen: false, read: true })
    expect(work(true, false, { listen: true, read: false })).toEqual({ done: true, listen: true, read: false })
  })
  it('its undo puts back the places in the recording and what was heard', async () => {
    await open()
    lib.upsert(H('a'), { n: T, files: book() })
    lib.setWatched(H('a'), 0, true); lib.setProgress(H('a'), 1, 700, 1800)
    const refs = [0, 1, 2].map(i => ({ h: H('a'), i })); const was = structuredClone([lib.get(H('a')).w, lib.get(H('a')).pos])
    const marks = lib.marksOf(refs)
    for (const r of refs) lib.setWatched(r.h, r.i, true)
    expect(lib.get(H('a')).pos).toEqual({})
    lib.putMarks([...marks, { h: H('f'), i: 0 }])
    expect([lib.get(H('a')).w, lib.get(H('a')).pos]).toEqual(was)
  })
})

describe('a torrent\'s document stays under what the bridge takes', () => {
  const big = (na, ne) => [...Array.from({ length: na }, (_, i) => ({ p: `Ina Holt - Collected Works/Audio/Book ${i % 40} - A made-up title of some length/${i} - Chapter ${i}.mp3`, l: 2e7 })), ...Array.from({ length: ne }, (_, i) => ({ p: `Ina Holt - Collected Works/Ebooks/Ina Holt - A rather long title of a made-up book, number ${i}.epub`, l: 9e5 }))]
  const tags = i => ({ title: 'Chapter ' + i, artist: 'Ina Holt', album: 'A made-up title of some length ' + i % 40, track: i % 30, dur: 1800, tg: 2 })
  const pack = async (na, ne) => {
    await open()
    const files = big(na, ne)
    lib.upsert(H('b'), { n: 'pack', files })
    lib.get(H('b')).files.forEach((f, i) => { f.x = i < na ? tags(i) : { title: 'Book ' + i, artist: 'Ina Holt', lang: 'en', tg: 2 } })
    lib.touch(H('b'))
    return doc(H('b'))
  }
  it('900 chapters go first, 900 ebooks take what is left, with room to grow', async () => {
    const d = await pack(900, 900)
    expect(d.mf).toHaveLength(900)
    expect(d.tf.length).toBeGreaterThan(0)
    expect(bytes(d)).toBeLessThan(ITEM_MAX_BYTES - 32 * 1024)
    // and grows: a place in each chapter and an edit of each
    for (let i = 0; i < 900; i++) lib.get(H('b')).pos = { ...lib.get(H('b')).pos, [i]: [100 + i, 1800, 1798845286] }
    lib.touch(H('b'))
    const grown = doc(H('b'))
    expect(Object.keys(grown.pos)).toHaveLength(900)
    expect((grown.tf ?? []).length).toBeLessThan(d.tf.length)
    expect(bytes(grown)).toBeLessThan(ITEM_MAX_BYTES)
  })
  it('a document that is full without them has none of them', async () => {
    const d = await pack(1100, 900)
    expect([d.mf.length, 'tf' in d, d.nm]).toEqual([1100, false, { ebook: 900 }])
  })
})

describe('a stamp says when somebody did something', () => {
  it('what Mote reads from a book by itself never beats a place from elsewhere', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(1.79e12 - 30 * 864e5)
    const o = await before()
    o.upsert(H('d'), { n: T, files: book() }); o.setProgress(H('d'), 0, 90, 3600); await o.flush()
    const was = structuredClone(doc(H('d'), o))
    const newer = { ...was, pos: { 0: [3000, 3600, 1.788e9] }, u: was.u + 864e5 }
    vi.setSystemTime(1.79e12)
    await open(); await lib.lookForTexts(); await lib.flush()
    lib.learn(H('d'), 3, { title: 'The Salt Road', series: 'Coast', si: 2, tg: 2 }); await lib.flush()
    lib.setThumb(H('d'), 3, 'data:image/png;base64,AA==', { cover: true }); await lib.flush()
    expect(doc(H('d')).tf[0][3].title).toBe('The Salt Road')
    expect(doc(H('d')).u - was.u).toBe(2)
    expect(D.wins(newer, doc(H('d')))).toBe(true)
    lib.applyRemote([newer])
    expect(lib.get(H('d')).pos[0][0]).toBe(3000)
    // what the user does is stamped as ever
    lib.partText([{ h: H('d'), i: 3 }])
    expect(doc(H('d')).u).toBe(1.79e12)
  })
  it('nor does a kind of file that Mote has learned to play, found while it looks for books', async () => {
    const o = await before()
    o.upsert(H('d'), { n: 'x', files: book() }); await o.flush()
    const u = doc(H('d'), o).u
    await open()
    lib.get(H('d')).opened++ // done here meanwhile: stamped for itself, before
    lib.touch(H('d')); await lib.lookForTexts()
    expect(doc(H('d')).u).toBeGreaterThan(u)
  })
})

describe('storage that is nearly full', { timeout: 30000 }, () => {
  const hex = i => (i * 37 % 256).toString(16).padStart(2, '0').repeat(20) // spread, as hashes are
  const used = () => [...localStorage.m.values()].reduce((a, b) => a + b.length, 0)
  // words that do not pack well
  let r; const w = () => { let s = ''; for (let k = 0; k < 4; k++) { r = (r * 48271) % 2147483647; s += ' ' + r.toString(36) } return s }
  const packs = (page, n = 20) => { for (let i = 0; i < n; i++) page.upsert(hex(i + 1), { n: 'Pack ' + i, files: Array.from({ length: 400 }, (_, k) => ({ p: `W${w()}/Title${w()} ${k}.epub`, l: 9e5 })) }) }
  const fill = async page => {
    r = 1
    packs(page)
    page.upsert(H('a'), { n: T, files: book().slice(0, 3) })
    for (let i = 0; i < 4; i++) await page.createPlaylist('L' + i, Array.from({ length: 300 }, (_, k) => ({ h: H('a'), i: k, title: w(), artist: w() })))
    await page.flush()
  }
  it.each([['hardly any', 40e3], ['some', 300e3], ['a little more than it looks for', 1.2e6]])('looking through an old library leaves it able to save, and the playlists where they are: %s', async (_, free) => {
    await fill(await before())
    localStorage.quota = used() + free
    await open()
    const errors = []; const off = [lib.onError(k => errors.push(k)), lib.onPushedOut(x => errors.push(x))]
    const { found } = await lib.lookForTexts()
    expect(found).toHaveLength(20)
    expect(await lib.flush()).toBe(true)
    expect(lib.get(found[0]).files[0].m.type).toBe('ebook') // there as long as the page is open
    lib.setProgress(H('a'), 0, 700, 1800)
    expect(await lib.flush()).toBe(true)
    expect([errors, lib.playlistState().waiting]).toEqual([[], 0])
    await open()
    expect([lib.get(H('a')).pos[0][0], lib.playlists().length]).toEqual([700, 4])
    off.forEach(f => f?.())
  })
  it('full later on: the ebooks make way for a place and for a playlist, unstamped, and go out all the same', async () => {
    await fill(await before())
    await open(); await lib.lookForTexts(); await lib.flush()
    const h = lib.all().find(e => e.n === 'Pack 3').h
    const was = doc(h)
    expect(was.tf).toBeTruthy()
    localStorage.quota = used() + 200
    lib.setProgress(H('a'), 0, 800, 1800)
    expect(await lib.flush()).toBe(true)
    await lib.createPlaylist('More', Array.from({ length: 300 }, (_, k) => ({ h: H('a'), i: k, title: w(), artist: w() })))
    await lib.flush()
    expect(lib.playlistState().waiting).toBe(0)
    expect(D.canon(doc(h))).toBe(D.canon(was))
    await open()
    expect([lib.get(H('a')).pos[0][0], lib.playlists().length, lib.get(h).u]).toEqual([800, 5, was.u])
    expect(lib.all().filter(e => e.files.some(f => f?.m.type === 'ebook')).length).toBeLessThan(20)
    // they are found again from the file lists; a copy from elsewhere with the same stamp is no other copy
    expect(lib.applyRemote([was]).refused).toEqual([])
    await lib.lookForTexts()
    expect(lib.all().filter(e => e.files.some(f => f?.m.type === 'ebook')).length).toBe(20)
    expect(await lib.flush()).toBe(true)
  })
  it('a small storage that fills up with the ebooks of a new torrent still takes its places', async () => {
    await open()
    localStorage.quota = 20000
    lib.upsert(H('a'), { n: T, files: [...book(), ...Array.from({ length: 180 }, (_, i) => ({ p: `${T}/papers/Ina Holt - Made-up title number ${i * 7919}.epub`, l: 9e5 }))] })
    expect(await lib.flush()).toBe(true)
    localStorage.setItem('filler', 'x'.repeat(20000 - used() - 1500))
    lib.setProgress(H('a'), 0, 700, 1800)
    expect(await lib.flush()).toBe(true)
    expect(lib.get(H('a')).files.filter(f => f.m.type === 'ebook')).toHaveLength(181)
    await open()
    expect(lib.get(H('a')).pos[0][0]).toBe(700)
  })
  it('what was read from a book is not saved then, an edit of it is', async () => {
    await open(); r = 1
    lib.upsert(H('a'), { n: T, files: book() }); packs(lib, 6); await lib.flush()
    const u = doc(H('a')).u
    localStorage.quota = used() + 2000
    for (const e of lib.all().filter(x => x.n !== T)) for (let i = 0; i < 4; i++) lib.learn(e.h, i, { title: w().repeat(3) + w() + w() + w() + w(), artist: w(), tg: 2 })
    lib.setOverrides([{ h: H('a'), i: 3 }], { type: 'ebook', title: 'Mine' })
    expect(await lib.flush()).toBe(true)
    expect(doc(H('a')).u).toBeGreaterThanOrEqual(u)
    lib.applyRemote([{ ...doc(H('a')), u: doc(H('a')).u + 5, n: 'Theirs' }])
    expect(await lib.flush()).toBe(true)
    await open()
    expect([lib.get(H('a')).ov[3].title, lib.get(H('a')).n]).toEqual(['Mine', 'Theirs'])
  })
})

describe('joined and parted by hand', () => {
  const ref = { h: H('b'), i: 0 }
  const apartOnes = () => {
    lib.upsert(H('a'), { n: T, files: book().slice(0, 3) })
    lib.upsert(H('b'), { n: 'x', files: [{ p: 'saltroad.epub', l: 9e5 }] })
  }
  const mine = { type: 'ebook', title: 'The Salt Road, illustrated', author: 'M. Vell', series: 'My shelf', seriesIndex: 3 }
  it('an edit made before is there again after', async () => {
    await open(); apartOnes()
    lib.setOverrides([ref], mine)
    lib.joinText([ref], { title: 'The Salt Road', author: 'Mara Vell' })
    lib.joinText([ref], { title: 'The Salt Road', author: 'Mara Vell' }) // twice: still the first name
    expect(build(lib.all()).books).toHaveLength(1)
    await lib.flush(); await open()
    lib.partText([ref])
    expect(lib.get(H('b')).ov[0]).toEqual({ ...mine, apart: 1 })
    expect(build(lib.all()).books).toHaveLength(2)
    lib.joinText([ref], { title: 'The Salt Road' , author: 'Mara Vell' })
    expect(build(lib.all()).books).toHaveLength(1)
  })
  it('one nobody had named has the name of its file again', async () => {
    await open(); apartOnes()
    lib.joinText([ref], { title: 'The Salt Road', author: 'Mara Vell' }); lib.partText([ref])
    expect(lib.get(H('b')).ov[0]).toEqual({ type: 'ebook', apart: 1 })
  })
  it('two browsers that say the opposite end with the later answer, both of them', async () => {
    const other = await import('../js/library.js?other')
    const mem = [localStorage, new MemStorage()]
    const on = async (n, f) => { vi.stubGlobal('localStorage', mem[n]); return f([lib, other][n]) }
    for (const n of [0, 1]) await on(n, async p => { p.configure({ backend: { ...memoryBackend(), durable: true } }); await p.load() })
    await on(0, async p => { apartOnes(); p.setOverrides([ref], mine); await p.flush() })
    await on(1, async p => { p.applyRemote(structuredClone(lib.syncDocs())); await p.flush() })
    vi.useFakeTimers({ toFake: ['Date'] }); const t = Date.now()
    for (const [first, later, want] of [[0, 1, 2], [1, 0, 1]]) {
      const act = n => p => n ? p.partText([ref]) : p.joinText([ref], { title: 'The Salt Road', author: 'Mara Vell' })
      vi.setSystemTime(t + want * 1e5); await on(first, act(first)); const a = structuredClone(doc(H('b'), [lib, other][first]))
      vi.setSystemTime(t + want * 1e5 + 1e4); await on(later, act(later)); const b = structuredClone(doc(H('b'), [lib, other][later]))
      await on(first, p => p.applyRemote([b])); await on(later, p => p.applyRemote([a]))
      expect(D.canon(doc(H('b')))).toBe(D.canon(doc(H('b'), other)))
      for (const p of [lib, other]) expect(build(p.all()).books).toHaveLength(want === 2 ? 2 : 1)
    }
    lib.partText([ref])
    expect(lib.get(H('b')).ov[0]).toEqual({ ...mine, apart: 1 })
  })
  it('a library file there and back keeps the answer, what was said before, and the places', async () => {
    await open(); apartOnes()
    lib.setOverrides([ref], mine); lib.joinText([ref], { title: 'The Salt Road', author: 'Mara Vell' }); lib.setProgress(H('a'), 1, 300, 1800)
    await lib.flush(); const text = await lib.exportJSON(); const ov = structuredClone(lib.get(H('b')).ov)
    vi.stubGlobal('localStorage', new MemStorage()); backend = { ...memoryBackend(), durable: true }
    await open(); await lib.importJSON(text); await lib.flush(); await open()
    expect([lib.get(H('b')).ov, lib.get(H('a')).pos[1][0], build(lib.all()).books.length]).toEqual([ov, 300, 1])
    expect(JSON.parse(await lib.exportJSON()).items.sort((a, b) => a.h < b.h ? -1 : 1).map(x => ({ ...x, u: 0 }))).toEqual(JSON.parse(text).items.sort((a, b) => a.h < b.h ? -1 : 1).map(x => ({ ...x, u: 0 })))
  })
})

describe('a document from a stranger', () => {
  const good = { h: H('a'), u: 5, n: T, fc: 60003, mf: [[0, `${T}/01 - Chapter 1.mp3`, 2e7]] }
  it('with 60,000 ebooks is cut before any work is done on it', async () => {
    await open()
    lib.applyRemote([{ ...good, tf: Array.from({ length: 60000 }, (_, i) => [i + 2, `d${i}/t${i % 7}.epub`, 5]) }])
    build(lib.all())
    expect(lib.get(H('a')).files.filter(Boolean).length).toBeLessThan(9000) // of which the work is a third of a second, where it was eight
  })
  it('cannot put an ebook in the place of a chapter', async () => {
    await open()
    lib.applyRemote([{ ...good, tf: [[0, 'b/other.epub', 9], null, 7] }])
    expect(lib.get(H('a')).files[0].p).toMatch(/Chapter 1/)
  })
})
