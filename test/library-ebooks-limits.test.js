// What the ebooks of a library may never cost: a place, an edit, a playlist, or the room for them.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import * as lib from '../js/library.js'
import * as D from '../js/docs.js'
import { build } from '../js/catalog.js'
import { memoryBackend } from '../js/detail.js'
import { ITEM_MAX_BYTES } from '../js/sync.js'
import { finishWork, sameMark } from '../js/booklines.js'
import { MemStorage, QuotaExceededError } from './storage.js'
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

describe('an undo later on', () => {
  it('leaves what was heard since, and puts back the rest', async () => {
    await open()
    lib.upsert(H('a'), { n: T, files: book() })
    lib.setProgress(H('a'), 0, 300, 1800); lib.setProgress(H('a'), 1, 700, 1800)
    const refs = [0, 1, 2].map(i => ({ h: H('a'), i })); const was = lib.marksOf(refs)
    for (const r of refs) lib.setWatched(r.h, r.i, true)
    const left = lib.marksOf(refs)
    lib.setProgress(H('a'), 0, 900, 1800)
    lib.putMarks(was, left)
    expect([0, 1, 2].map(i => lib.get(H('a')).pos[i]?.[0])).toEqual([900, 700, undefined])
    expect(Object.keys(lib.get(H('a')).w)).toEqual(['0'])
  })
  it('of a book that is read: only while its mark and its place are as the press left them', () => {
    const left = { place: [5, 9, 1], w: [1, 2], more: 1 }
    expect([sameMark({ place: [5, 9, 1], w: [1, 2] }, left), sameMark({ ...left, place: [6, 9, 3] }, left), sameMark({ ...left, w: [0, 3] }, left), sameMark(null, null), sameMark(null, left)]).toEqual([true, false, false, true, false])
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
  const MAX = 5e6 // what browsers allow, about
  const ballast = to => { localStorage.m.delete('ballast'); localStorage.m.set('ballast', 'x'.repeat(to - used())) } // the rest of a big library
  const onDisk = page => page.load().then(() => page.all().filter(e => e.files.some(f => f?.m.type === 'ebook')).length)
  const shown = () => lib.all().filter(e => e.files.some(f => f?.m.type === 'ebook')).length
  it('a library that has grown: the ebooks go while there is plenty of room, unstamped, and are still shown and sent', async () => {
    await fill(await before())
    localStorage.quota = MAX
    await open(); await lib.lookForTexts(); await lib.flush()
    const h = lib.all().find(e => e.n === 'Pack 3').h
    const was = doc(h)
    expect(was.tf).toBeTruthy()
    const save = async t => { lib.setProgress(H('a'), 0, t, 1800); expect(await lib.flush()).toBe(true) }
    const keys = () => [...localStorage.m].filter(([k]) => k.startsWith('mote:db:s')).reduce((n, [, v]) => n + v.length, 0)
    const full = keys()
    ballast(MAX - 1.02e6); await save(800)
    expect(keys()).toBeGreaterThan(full * 0.9) // under the line they stay
    ballast(MAX - 0.98e6); await save(801)
    const left = keys()
    expect(left).toBeLessThan(full)
    expect(MAX - used()).toBeGreaterThan(1e6)
    await save(802)
    expect(keys()).toBeLessThanOrEqual(left + 100) // not to and fro
    expect([shown(), D.canon(doc(h))]).toEqual([20, D.canon(was)])
    ballast(MAX - 0.5e6); await save(803)
    expect(await onDisk(lib)).toBe(0)
    expect([lib.get(H('a')).pos[0][0], lib.playlists().length, lib.get(h).u]).toEqual([803, 4, was.u])
    // a copy from elsewhere with the same stamp is no other copy; they are found again from the file lists, and not stored
    expect(lib.applyRemote([was]).refused).toEqual([])
    await lib.lookForTexts()
    expect(shown()).toBe(20)
    expect(await lib.flush()).toBe(true)
    expect(await onDisk(lib)).toBe(0)
    // a newer copy from elsewhere brings its ebooks: shown, not stored
    lib.applyRemote([{ ...was, u: was.u + 9 }]); await lib.flush()
    expect([shown(), await onDisk(lib)]).toEqual([1, 0])
    // there is room again
    localStorage.removeItem('ballast')
    await open(); await lib.lookForTexts(); await lib.flush()
    expect(await onDisk(lib)).toBe(20)
  })
  it.each(['busy', 'full'])('a place another tab saved is there after a save that failed twice: %s', async how => {
    const two = await import('../js/library.js?merged' + how)
    await open(); r = 1
    lib.upsert(H('a'), { n: T, files: book() }); packs(lib, 3); await lib.flush()
    await open(two)
    two.setProgress(H('a'), 1, 600, 1800); await two.flush()
    // full for this tab; then, after what the other one saved was read, busy or still full
    const set = localStorage.setItem.bind(localStorage); let n = 0
    localStorage.setItem = (k, v) => {
      if (!k.startsWith('mote:db:')) return set(k, v)
      if (how === 'busy' && n++) throw Object.assign(new Error('busy'), { busy: true })
      throw new QuotaExceededError()
    }
    lib.touch(lib.all().find(e => e.n === 'Pack 1').h)
    expect(await lib.flush()).toBe(false)
    expect(lib.get(H('a')).pos?.[1]?.[0]).toBe(600)
    localStorage.setItem = set
    lib.setProgress(H('a'), 0, 500, 1800)
    expect(await lib.flush()).toBe(true)
    await open()
    expect([0, 1].map(i => lib.get(H('a')).pos[i]?.[0])).toEqual([500, 600])
  })
  it.each([66e3, 80e3, 100e3])('the note of a closing page and the pairing fit, with %i left', async free => {
    await open(); r = 1
    lib.upsert(H('a'), { n: T, files: book() }); packs(lib, 3); await lib.flush()
    localStorage.quota = used() + free
    lib.setProgress(H('a'), 0, 60, 1800); await lib.flush()
    lib.setProgress(H('a'), 1, 700, 1800)
    expect(lib.keepLate()).toBe(true)
    localStorage.setItem('mote:bridge', 'x'.repeat(400))
    const next = await import('../js/library.js?late' + free); await open(next)
    expect(next.get(H('a')).pos[1][0]).toBe(700)
    await next.flush()
  })
  it('a page from before saves in a library that is as full as the ebooks may make it', async () => {
    await open(); r = 1
    localStorage.quota = MAX
    lib.upsert(H('a'), { n: T, files: book() }); await lib.flush()
    ballast(MAX - 1.31e6)
    packs(lib); await lib.flush()
    expect(MAX - used()).toBeGreaterThan(1e6)
    const o = await before(); o.setProgress(H('a'), 0, 500, 1800)
    expect(await o.flush()).toBe(true)
    await open()
    expect(lib.get(H('a')).pos[0][0]).toBe(500)
  })
  it('two tabs: what one takes off the disk the other still shows, and both save', async () => {
    const two = await import('../js/library.js?two')
    let q = Promise.resolve(); const lock = fn => { const p = q.then(fn, fn); q = p.catch(() => {}); return p }
    localStorage.quota = MAX; r = 1
    lib.configure({ backend, lock }); await lib.load()
    lib.upsert(H('a'), { n: T, files: book() }); packs(lib); await lib.flush()
    two.configure({ backend, lock }); await two.load()
    ballast(MAX - 0.9e6)
    lib.setProgress(H('a'), 0, 500, 1800); expect(await lib.flush()).toBe(true)
    await two.refresh()
    expect(two.all().filter(e => e.files.some(f => f?.m.type === 'ebook'))).toHaveLength(21)
    two.setProgress(H('a'), 1, 600, 1800); two.setOverrides([{ h: H('a'), i: 3 }], { type: 'ebook', title: 'Mine' })
    expect(await two.flush()).toBe(true)
    await lib.refresh(); expect([0, 1].map(i => lib.get(H('a')).pos[i][0])).toEqual([500, 600])
    expect(await lib.flush()).toBe(true)
    expect(await onDisk(lib)).toBeLessThan(21)
    expect([lib.get(H('a')).pos[1][0], lib.get(H('a')).ov[3].title]).toEqual([600, 'Mine'])
    lib.configure({ backend, lock: fn => fn() })
  })
  it('a browser that allows less: after it was full once the ebooks stay off its disk; the keys of a page before are gone', async () => {
    localStorage.setItem('mote:look-spare', ' '); localStorage.setItem('mote:look-room', ' ')
    await open(); r = 1
    expect(localStorage.length).toBe(0)
    lib.upsert(H('a'), { n: T, files: book() }); packs(lib); await lib.flush()
    localStorage.quota = used() + 5e3
    await lib.createPlaylist('More', Array.from({ length: 900 }, (_, k) => ({ h: H('a'), i: k, title: w(), artist: w() })))
    await lib.flush()
    expect([lib.playlistState().waiting, shown()]).toEqual([0, 21])
    lib.setProgress(H('a'), 0, 500, 1800); expect(await lib.flush()).toBe(true)
    expect(await onDisk(lib)).toBe(0)
    await lib.lookForTexts(); await lib.flush()
    expect([shown(), await onDisk(lib)]).toEqual([21, 0])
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
