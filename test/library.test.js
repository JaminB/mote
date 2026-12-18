import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { deflate, inflate, b64uEncode, b64uDecode } from '../js/codec.js'

class MemStorage {
  constructor () { this.m = new Map(); this.quota = Infinity }
  getItem (k) { return this.m.has(k) ? this.m.get(k) : null }
  setItem (k, v) { if (String(v).length > this.quota) throw new Error('QuotaExceededError'); this.m.set(k, String(v)) }
  removeItem (k) { this.m.delete(k) }
}
const H = n => String(n).padStart(40, '0')
let lib

beforeEach(async () => {
  vi.stubGlobal('localStorage', new MemStorage())
  vi.resetModules()
  lib = await import('../js/library.js')
  await lib.load()
})
// Each test gets a fresh storage and a fresh module, but a module instance left over from the test
// before still holds its save timer, and `localStorage` is looked up when that timer fires: it would
// write the old test's library into this test's storage. Cancel whatever a test left pending.
const realSetTimeout = globalThis.setTimeout
const pending = new Set()
globalThis.setTimeout = (fn, ms, ...rest) => { const id = realSetTimeout(() => { pending.delete(id); fn(...rest) }, ms); pending.add(id); return id }
afterEach(() => { for (const id of pending) clearTimeout(id); pending.clear(); vi.unstubAllGlobals(); vi.useRealTimers() })

describe('library', () => {
  it('starts empty', () => { expect(lib.all()).toEqual([]); expect(lib.usage()).toEqual({ bytes: 0, count: 0, limit: 5 * 1024 * 1024 }) })

  it('persists a compressed blob and reloads it', async () => {
    lib.upsert(H(1), { name: 'Sintel', files: [{ p: 'a.mkv', l: 5 }] })
    expect(await lib.flush()).toBe(true)
    const raw = localStorage.getItem('mote:library:v1')
    expect(raw).not.toContain('Sintel') // compressed, not plain JSON
    vi.resetModules()
    const again = await import('../js/library.js')
    await again.load()
    expect(again.get(H(1)).name).toBe('Sintel')
    expect(again.usage().count).toBe(1)
  })

  it('orders by most recently opened and supports touch/remove/clear', () => {
    vi.useFakeTimers(); vi.setSystemTime(1000)
    lib.upsert(H(1), {}); vi.setSystemTime(2000); lib.upsert(H(2), {})
    expect(lib.all().map(e => e.h)).toEqual([H(2), H(1)])
    vi.setSystemTime(3000); lib.touch(H(1))
    expect(lib.all()[0].h).toBe(H(1))
    lib.touch(H(9)) // unknown: no-op
    lib.remove(H(1)); expect(lib.has(H(1))).toBe(false)
    lib.clear(); expect(lib.all()).toEqual([])
  })

  it('notifies listeners and lets them unsubscribe', () => {
    const fn = vi.fn(); const off = lib.onChange(fn)
    lib.upsert(H(1), {}); expect(fn).toHaveBeenCalledTimes(1)
    off(); lib.upsert(H(2), {}); expect(fn).toHaveBeenCalledTimes(1)
  })

  it('debounces writes', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    lib.upsert(H(1), { a: 1 }); lib.upsert(H(1), { a: 2 })
    expect(localStorage.getItem('mote:library:v1')).toBeNull()
    await vi.advanceTimersByTimeAsync(500)
    await vi.waitFor(() => expect(localStorage.getItem('mote:library:v1')).not.toBeNull(), { timeout: 2000, interval: 10 })
  })

  it('migrates the pre-rename key once', async () => {
    lib.upsert(H(1), { name: 'Old' }); await lib.flush()
    const blob = localStorage.getItem('mote:library:v1')
    localStorage.removeItem('mote:library:v1'); localStorage.setItem('magnetic:library:v1', blob)
    await lib.load()
    expect(lib.get(H(1)).name).toBe('Old')
    expect(localStorage.getItem('magnetic:library:v1')).toBeNull()
  })

  it('starts fresh (and warns) when the stored blob is corrupt', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    localStorage.setItem('mote:library:v1', 'not-a-valid-blob!!')
    await lib.load()
    expect(lib.all()).toEqual([]); expect(warn).toHaveBeenCalled()
  })

  it('tracks playback position and forgets finished files', () => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(5_000_000)
    lib.upsert(H(1), {})
    lib.setProgress(H(1), 0, 30.9, 1000)
    expect(lib.get(H(1)).pos[0]).toEqual([30, 1000, 5000])
    lib.setProgress(H(1), 0, 995, 1000) // within 15 s of the end
    expect(lib.get(H(1)).pos[0]).toBeUndefined()
    expect(lib.get(H(1)).w[0]).toBe(5000)
    lib.setProgress(H(404), 0, 1, 1) // unknown hash: no-op
    lib.setProgress(H(1), 1, NaN, 1) // no position: no-op
    expect(lib.get(H(1)).pos[1]).toBeUndefined()
  })

  it('sheds thumbnails, oldest first, when localStorage is full', async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(1000)
    const noise = n => Array.from({ length: n }, (_, i) => ((i * 2654435761) >>> 0).toString(36)).join('') // incompressible
    lib.upsert(H(1), { th: noise(1500) }); vi.setSystemTime(2000)
    lib.upsert(H(2), { th: noise(1500) + 'b' })
    localStorage.quota = 3000
    expect(await lib.flush()).toBe(true)
    expect(lib.get(H(1)).th).toBeNull()
    expect(lib.get(H(2)).th).toBeNull() // both had to go to fit
  })

  it('gives up cleanly when nothing more can be shed', async () => {
    lib.upsert(H(1), { name: 'n'.repeat(2000) })
    localStorage.quota = 5
    expect(await lib.flush()).toBe(false)
  })

  it('exports and imports, skipping invalid and duplicate entries', async () => {
    lib.upsert(H(1), { name: 'keep' })
    const text = await lib.exportJSON()
    lib.clear()
    expect(await lib.importJSON(text)).toBe(1)
    expect(await lib.importJSON(text)).toBe(0) // already present
    expect(await lib.importJSON(JSON.stringify([{ h: 'bad' }, null, { h: H(7) }]))).toBe(1)
    await expect(lib.importJSON('not json')).rejects.toThrow()
  })
})

/* ------------------------------------------------------------------- v2 */

const KEY = 'mote:library:v1'
const put = async obj => localStorage.setItem(KEY, b64uEncode(await deflate(new TextEncoder().encode(JSON.stringify(obj)))))
const stored = async () => JSON.parse(new TextDecoder().decode(await inflate(b64uDecode(localStorage.getItem(KEY)))))
const reload = async () => { vi.resetModules(); lib = await import('../js/library.js'); await lib.load(); return lib }

// What a v1 page wrote: derived metadata in f.m (tags already written over the parsed values),
// a cls, and two-element positions.
const V1 = [{
  h: H(1).toUpperCase(),
  n: 'Band - Album',
  name: 'kept as is',
  size: 30,
  tr: ['wss://t.example'],
  added: 1_000_000,
  opened: 2_000_000,
  th: 'data:cover',
  cls: { kind: 'stale' },
  pos: { 0: [61, 200], 9: 'junk' },
  files: [
    { p: 'Band/Album/01 - Song.mp3', l: 10, th: 'data:cover', m: { kind: 'audio', title: 'Real Song', artist: 'Band', album: 'Album', albumArtist: 'Band', track: 1, genre: 'Rock', tagged: true, dur: 200 } },
    { p: 'Band/Album/02 - Other.mp3', l: 10, th: 'data:cover', m: { kind: 'audio', title: 'Other', artist: 'Band', album: 'Album', track: 2 } },
    { p: 'Band/Album/clip.mkv', l: 10, th: null, m: { kind: 'video', title: 'Clip', dur: 3000, w: 1280, h: 720, resolution: '720p' } },
    null
  ]
}, { h: 'not-a-hash' }, null, { h: H(2), n: 'No files yet', files: 'nope', pos: 'x', w: [], ov: 3 }]

describe('library v2: migration from v1', () => {
  it('loads a v1 blob without losing anything', async () => {
    await put(V1)
    await reload()
    expect(lib.all().map(e => e.h)).toEqual([H(1), H(2)].sort((a, b) => lib.get(b).opened - lib.get(a).opened))
    const e = lib.get(H(1))
    expect(e).toMatchObject({ n: 'Band - Album', name: 'kept as is', size: 30, tr: ['wss://t.example'], added: 1_000_000, opened: 2_000_000, th: 'data:cover' })
    expect(e.pos).toEqual({ 0: [61, 200, 2000] }) // stamped with when the entry was last opened
    expect(e.files[0].x).toEqual({ tg: 1, title: 'Real Song', genre: 'Rock', albumArtist: 'Band', dur: 200 })
    expect(e.files[0].m).toMatchObject({ title: 'Real Song', tagged: true, type: 'track', label: '01 · Real Song' })
    expect(e.files[1].x).toBeUndefined() // untagged: nothing was learned
    expect(e.files[2].x).toEqual({ dur: 3000, w: 1280, h: 720, resolution: '720p' })
    expect(e.files[2].m.type).toBe('movie') // 50 minutes: a long undated video
    expect(e.files[3]).toMatchObject({ p: '', l: 0 }) // a broken record keeps its index
    expect(e.files.map(f => f.th)).toEqual(['data:cover', 'data:cover', undefined, undefined])
    expect(e.cls.kind).toBe('album') // derived again, not the stored one
    expect(lib.get(H(2))).toMatchObject({ n: 'No files yet', added: 0, opened: 0 })
    expect(lib.get(H(2)).files).toBeUndefined()
  })

  it('writes v2: no derived fields, shared thumbnails stored once', async () => {
    await put(V1)
    await reload()
    expect(await lib.flush()).toBe(true)
    const s = await stored()
    expect(s.v).toBe(2)
    expect(s.cols).toEqual([])
    const e = s.items.find(x => x.h === H(1))
    expect(e.cls).toBeUndefined()
    expect(e.files.every(f => !('m' in f))).toBe(true)
    expect(e.files[0].th).toBe('data:cover')
    expect(e.files[1]).toEqual({ p: 'Band/Album/02 - Other.mp3', l: 10, tr: 0 })
    expect(s.items.find(x => x.h === H(2)).pos).toBeUndefined()
  })

  it('loads an already-migrated blob to the same state', async () => {
    await put(V1)
    await reload()
    const before = await lib.exportJSON()
    await lib.flush()
    await reload()
    expect(await lib.exportJSON()).toBe(before)
    await lib.flush()
    await reload()
    expect(await lib.exportJSON()).toBe(before)
    expect(lib.get(H(1)).files[1].th).toBe('data:cover')
  })

  it('migrate() accepts v1 and v2 and refuses the rest', () => {
    expect(lib.migrate([])).toEqual({ v: 2, items: [], cols: [], prefs: {} })
    expect(lib.migrate({ v: 2, items: 'garbage', cols: 'x' })).toEqual({ v: 2, items: [], cols: [], prefs: {} })
    expect(lib.migrate({ v: 2, items: [{ h: H(3), pos: { 1: [5, 9, 77], 2: [6, 9] } }], cols: [] }).items[0].pos).toEqual({ 1: [5, 9, 77], 2: [6, 9, 0] })
    expect(() => lib.migrate({ v: 3 })).toThrow(expect.objectContaining({ newer: true }))
    expect(() => lib.migrate({ foo: 1 })).toThrow('Not a library')
    expect(() => lib.migrate(null)).toThrow('Not a library')
  })

  it('does not load or overwrite a blob from a newer version', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await put({ v: 3, items: [{ h: H(1) }] })
    const raw = localStorage.getItem(KEY)
    await reload()
    const err = vi.fn(); lib.onError(err)
    expect(lib.all()).toEqual([])
    expect(lib.status()).toEqual({ readOnly: true })
    lib.upsert(H(5), { n: 'in memory only' })
    expect(lib.get(H(5)).n).toBe('in memory only')
    expect(await lib.flush()).toBe(false)
    expect(localStorage.getItem(KEY)).toBe(raw)
    expect(err).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalled()
  })

  it('a blob that is not a library starts fresh', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await put({ hello: 'world' })
    await reload()
    expect(lib.all()).toEqual([])
    expect(lib.status().readOnly).toBe(false)
    expect(warn).toHaveBeenCalled()
  })

  it('keeps an entry it cannot read, untouched, instead of dropping it', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await put({ v: 2, items: [{ h: H(1), n: 'fine', files: [{ p: 'a.mkv', l: 1 }] }, { h: H(2), n: 'boom', files: [{ p: 'boom.mkv', l: 1 }] }], cols: [] })
    vi.resetModules()
    vi.doMock('../js/naming.js', async orig => {
      const real = await orig()
      return { ...real, identifyAll: (files, name) => { if (name === 'boom') throw new Error('bug'); return real.identifyAll(files, name) } }
    })
    lib = await import('../js/library.js')
    await lib.load()
    vi.doUnmock('../js/naming.js')
    expect(lib.all().map(e => e.n)).toEqual(['fine'])
    expect(warn).toHaveBeenCalled()
    await lib.flush()
    expect((await stored()).items.map(e => e.n)).toEqual(['fine', 'boom'])
    expect(JSON.parse(await lib.exportJSON()).items).toHaveLength(2)
  })
})

describe('library v2: thumbnails', () => {
  it('stores identical thumbnails once and restores them all', async () => {
    const th = 'data:image/jpeg;base64,' + 'A'.repeat(5000)
    lib.upsert(H(1), { files: Array.from({ length: 10 }, (_, i) => ({ p: `Al/${i + 1} - t.mp3`, l: 1, th })) })
    await lib.flush()
    const json = JSON.stringify(await stored())
    expect(json.split(th).length - 1).toBe(1)
    await reload()
    expect(lib.get(H(1)).files.every(f => f.th === th)).toBe(true)
  })

  it('ignores a thumbnail reference that does not point back', async () => {
    await put({ v: 2, items: [{ h: H(1), files: [{ p: 'a.mp3', l: 1, tr: 0 }, { p: 'b.mp3', l: 1, tr: 5 }] }], cols: [] })
    await reload()
    expect(lib.get(H(1)).files.map(f => f.th)).toEqual([undefined, undefined])
  })

  it('sheds thumbnails, including shared ones, when storage is full, then reports', async () => {
    const noise = n => Array.from({ length: n }, (_, i) => ((i * 2654435761) >>> 0).toString(36)).join('')
    lib.upsert(H(1), { files: [{ p: 'a.mp3', l: 1, th: noise(1500) }, { p: 'b.mp3', l: 1, th: noise(1500) }] })
    localStorage.quota = 1200
    expect(await lib.flush()).toBe(true)
    expect(lib.get(H(1)).files.map(f => f.th)).toEqual([undefined, undefined])
    const err = vi.fn(); lib.onError(err)
    lib.upsert(H(2), { n: 'x'.repeat(5000) })
    localStorage.quota = 10
    expect(await lib.flush()).toBe(false)
    expect(err).toHaveBeenCalledTimes(1)
  })

  it('setThumb sets the file and, if it has none, the torrent', () => {
    lib.upsert(H(1), { files: [{ p: 'a.mkv', l: 1 }, { p: 'b.mkv', l: 1 }] })
    lib.setThumb(H(1), 1, 'data:b')
    expect(lib.get(H(1))).toMatchObject({ th: 'data:b' })
    lib.setThumb(H(1), 0, 'data:a')
    expect(lib.get(H(1)).th).toBe('data:b')
    lib.setThumb(H(1), null, 'data:own')
    expect(lib.get(H(1)).th).toBe('data:own')
    lib.setThumb(H(1), 7, 'data:x') // no such file
    lib.setThumb(H(9), 0, 'data:x') // no such entry
    lib.setThumb(H(1), 0, null)
    expect(lib.get(H(1)).files[0].th).toBe('data:a')
  })
})

describe('library v2: learning, progress, overrides', () => {
  beforeEach(() => lib.upsert(H(1), { n: 'Pack', files: [{ p: 'Band/Album/01 - Song.mp3', l: 1 }, { p: 'Movie (2010).mkv', l: 1 }] }))

  it('derives metadata for every file on upsert', () => {
    expect(lib.get(H(1)).files.map(f => f.m.type)).toEqual(['track', 'movie'])
    expect(lib.get(H(1)).cls).toBeTruthy()
  })

  it('learn() merges tags and recomputes', () => {
    const m = lib.learn(H(1), 0, { title: 'Tagged', disc: 2, tg: 1, picture: 'not a key', artist: '' })
    expect(m).toMatchObject({ title: 'Tagged', disc: 2, tagged: true })
    expect(lib.get(H(1)).files[0].x).toEqual({ title: 'Tagged', disc: 2, tg: 1 })
    lib.learn(H(1), 0, { dur: 180 })
    expect(lib.get(H(1)).files[0].x).toEqual({ title: 'Tagged', disc: 2, tg: 1, dur: 180 })
    expect(lib.learn(H(1), 9, {})).toBeNull()
    expect(lib.learn(H(9), 0, {})).toBeNull()
  })

  it('counts 90% played as watched, 89% as in progress', () => {
    lib.setProgress(H(1), 1, 890, 1000)
    expect(lib.get(H(1)).pos[1].slice(0, 2)).toEqual([890, 1000])
    expect(lib.get(H(1)).w?.[1]).toBeUndefined()
    lib.setProgress(H(1), 1, 900, 1000)
    expect(lib.get(H(1)).pos[1]).toBeUndefined()
    expect(lib.get(H(1)).w[1]).toBeGreaterThan(0)
  })

  it('setWatched toggles and always clears the resume point', () => {
    lib.setProgress(H(1), 1, 100, 1000)
    lib.setWatched(H(1), 1, true)
    expect(lib.get(H(1)).pos[1]).toBeUndefined()
    expect(lib.get(H(1)).w[1]).toBeGreaterThan(0)
    lib.setProgress(H(1), 1, 100, 1000)
    lib.setWatched(H(1), 1, false)
    expect(lib.get(H(1)).w[1]).toBeUndefined()
    expect(lib.get(H(1)).pos[1]).toBeUndefined()
    lib.setWatched(H(9), 1, true) // no-op
  })

  it('setOverride re-identifies the file and can be reset', async () => {
    lib.setOverride(H(1), 1, { type: 'episode', show: 'Clips', season: 2, episode: 3, junk: 'dropped', title: '' })
    expect(lib.get(H(1)).ov[1]).toEqual({ type: 'episode', show: 'Clips', season: 2, episode: 3 })
    expect(lib.get(H(1)).files[1].m).toMatchObject({ type: 'episode', show: 'Clips' })
    await lib.flush(); await reload()
    expect(lib.get(H(1)).files[1].m.type).toBe('episode')
    lib.setOverride(H(1), 1, null)
    expect(lib.get(H(1)).files[1].m.type).toBe('movie')
    lib.setOverride(H(1), 1, { type: 'bogus' })
    expect(lib.get(H(1)).ov[1]).toBeUndefined()
    lib.setOverride(H(1), 9, { type: 'movie' }) // no such file
    await lib.flush()
    expect((await stored()).items[0].ov).toBeUndefined() // empty maps are not written
  })

  it('bumps the revision on every change, quiet ones included', () => {
    const fn = vi.fn(); lib.onChange(fn)
    const r0 = lib.revision()
    lib.setProgress(H(1), 1, 100, 1000)
    expect(lib.revision()).toBeGreaterThan(r0)
    expect(fn).not.toHaveBeenCalled() // a resume point is not worth a re-render
    lib.setProgress(H(1), 1, 1000, 1000)
    expect(fn).toHaveBeenCalledTimes(1)
  })

  it('a file list is re-derived when the torrent name changes', () => {
    lib.upsert(H(2), { files: [{ p: 'Season 2/02.mkv', l: 1 }] })
    expect(lib.get(H(2)).files[0].m.show).toBeUndefined()
    lib.upsert(H(2), { n: 'Great Show' })
    expect(lib.get(H(2)).files[0].m.show).toBe('Great Show')
    lib.upsert(H(2), { files: undefined })
    expect(lib.get(H(2)).cls).toBeUndefined()
  })
})

describe('library v2: export and import', () => {
  it('exports v2 and imports both v1 arrays and v2 exports', async () => {
    lib.upsert(H(1), { n: 'one', files: [{ p: 'a.mkv', l: 1, th: 'data:t' }, { p: 'b.mkv', l: 1, th: 'data:t' }] })
    const text = await lib.exportJSON()
    expect(JSON.parse(text)).toMatchObject({ v: 2, cols: [] })
    lib.clear()
    expect(await lib.importJSON(text)).toBe(1)
    expect(lib.get(H(1)).files[1].th).toBe('data:t')
    expect(await lib.importJSON(JSON.stringify(V1))).toBe(1) // H(1) is already there; H(2) is new
    expect(lib.get(H(2)).n).toBe('No files yet')
    await expect(lib.importJSON(JSON.stringify({ v: 9 }))).rejects.toThrow('newer')
    await expect(lib.importJSON('{"x":1}')).rejects.toThrow('Not a library')
  })
})

describe('library v2: size', () => {
  it('derives a 5,000-file library quickly', async () => {
    const files = Array.from({ length: 5000 }, (_, i) => ({ p: `Show/Season ${1 + (i % 9)}/Show - s0${1 + (i % 9)}e${String(i % 99).padStart(2, '0')} - Title.mkv`, l: 1e9 }))
    const t0 = performance.now()
    lib.upsert(H(1), { files })
    const ms = performance.now() - t0
    expect(lib.get(H(1)).files[4999].m.type).toBe('episode')
    expect(ms).toBeLessThan(5000) // the plan's 200 ms is a local target, not a CI gate
  })
})

describe('library v2: prefs', () => {
  it('migrate() gives v1 and pre-prefs v2 payloads empty prefs, and keeps only short scalars', () => {
    expect(lib.migrate([]).prefs).toEqual({})
    expect(lib.migrate({ v: 2, items: [] }).prefs).toEqual({})
    expect(lib.migrate({ v: 2, items: [], prefs: 'x' }).prefs).toEqual({})
    expect(lib.migrate({ v: 2, items: [], prefs: [1] }).prefs).toEqual({})
    expect(lib.migrate({ v: 2, items: [], prefs: { a: 1, b: 'x', c: true, d: { no: 1 }, e: null, f: NaN, g: 'y'.repeat(201) } }).prefs)
      .toEqual({ a: 1, b: 'x', c: true })
    const many = Object.fromEntries(Array.from({ length: 40 }, (_, i) => ['k' + i, i]))
    expect(Object.keys(lib.migrate({ v: 2, items: [], prefs: many }).prefs)).toHaveLength(32)
  })

  it('saves a pref inside the library blob, with no other storage key, and reads it back', async () => {
    expect(lib.pref('noBridge')).toBeUndefined()
    lib.setPref('noBridge', 1)
    expect(lib.pref('noBridge')).toBe(1)
    await lib.flush()
    expect([...localStorage.m.keys()]).toEqual(['mote:library:v1'])
    vi.resetModules()
    const again = await import('../js/library.js')
    await again.load()
    expect(again.pref('noBridge')).toBe(1)
    again.setPref('noBridge', null)
    expect(again.pref('noBridge')).toBeUndefined()
    again.setPref('bad', { x: 1 }) // not a scalar: dropped
    expect(again.pref('bad')).toBeUndefined()
  })

  it('writes no prefs field while there are none, so existing blobs stay identical', async () => {
    lib.upsert(H(1), { n: 'one' })
    await lib.flush()
    const raw = JSON.parse(new TextDecoder().decode(await inflate(b64uDecode(localStorage.getItem('mote:library:v1')))))
    expect('prefs' in raw).toBe(false)
  })

  it('never exports prefs and ignores them on import; clear() keeps them', async () => {
    lib.setPref('noBridge', 1)
    lib.upsert(H(1), { n: 'one' })
    const text = await lib.exportJSON()
    expect('prefs' in JSON.parse(text)).toBe(false)
    lib.clear()
    expect(lib.pref('noBridge')).toBe(1)
    lib.setPref('noBridge', null)
    await lib.importJSON(JSON.stringify({ v: 2, items: [], prefs: { noBridge: 1 } }))
    expect(lib.pref('noBridge')).toBeUndefined()
  })
})
