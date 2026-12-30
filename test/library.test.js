import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { deflate, b64uEncode } from '../js/codec.js'
import { memoryBackend } from '../js/detail.js'
import { decode, encode, MANIFEST } from '../js/db.js'
import { build } from '../js/catalog.js'
import { MemStorage } from './storage.js'
import * as D from '../js/docs.js'
import { PREF as USES_PREF, readWishes, writeWishes } from '../js/uses.js'
import { cpuTime } from './cpu.js'

const H = n => String(n).padStart(40, '0')
const durable = () => ({ ...memoryBackend(), durable: true })
let lib
let backend

const fresh = async (be = backend) => {
  vi.resetModules()
  const mod = await import('../js/library.js')
  mod.configure({ backend: be })
  await mod.load()
  return mod
}
const reload = async () => { lib = await fresh(); return lib }

beforeEach(async () => {
  vi.stubGlobal('localStorage', new MemStorage())
  backend = durable()
  lib = await fresh()
})
// Each test gets a fresh storage and a fresh module, but a module instance left over from the test
// before still holds its save timer, and `localStorage` is looked up when that timer fires: it would
// write the old test's library into this test's storage. Cancel whatever a test left pending.
const realSetTimeout = globalThis.setTimeout
const pending = new Set()
globalThis.setTimeout = (fn, ms, ...rest) => { const id = realSetTimeout(() => { pending.delete(id); fn(...rest) }, ms); pending.add(id); return id }
afterEach(() => { for (const id of pending) clearTimeout(id); pending.clear(); vi.unstubAllGlobals(); vi.useRealTimers(); vi.restoreAllMocks() })

const KEY = 'mote:library:v1'
const put = async (obj, key = KEY) => localStorage.setItem(key, b64uEncode(await deflate(new TextEncoder().encode(JSON.stringify(obj)))))
const keys = () => [...localStorage.m.keys()]
// Every index document as stored, by id.
async function indexDocs () {
  const m = JSON.parse(localStorage.getItem(MANIFEST))
  const out = {}
  for (const [b, g] of Object.entries(m.s)) Object.assign(out, await decode(localStorage.getItem('mote:db:s' + (+b).toString(16) + '.' + g)))
  return out
}

describe('library', () => {
  it('starts empty', () => { expect(lib.all()).toEqual([]); expect(lib.usage()).toEqual({ bytes: 0, count: 0, limit: 5 * 1024 * 1024 }) })

  it('persists compressed index documents under one prefix and reloads them', async () => {
    lib.upsert(H(1), { name: 'Sintel', files: [{ p: 'a.mkv', l: 5 }] })
    expect(await lib.flush()).toBe(true)
    expect(keys().every(k => k.startsWith('mote:db:'))).toBe(true)
    expect(keys().some(k => localStorage.getItem(k).includes('Sintel'))).toBe(false) // compressed, not plain JSON
    await reload()
    expect(lib.get(H(1)).name).toBe('Sintel')
    expect(lib.usage().count).toBe(1)
    expect(lib.usage().bytes).toBeGreaterThan(0)
  })

  it('orders by most recently opened and supports touch/remove/clear', () => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(1000)
    lib.upsert(H(1), {}); vi.setSystemTime(2000); lib.upsert(H(2), {})
    expect(lib.all().map(e => e.h)).toEqual([H(2), H(1)])
    vi.setSystemTime(3000); lib.touch(H(1))
    expect(lib.all()[0].h).toBe(H(1))
    lib.touch(H(9)) // unknown: no-op
    lib.remove(H(1)); expect(lib.has(H(1))).toBe(false)
    lib.remove(H(1)) // already gone: no-op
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
    expect(localStorage.getItem(MANIFEST)).toBeNull()
    await vi.advanceTimersByTimeAsync(500)
    await vi.waitFor(() => expect(localStorage.getItem(MANIFEST)).not.toBeNull(), { timeout: 2000, interval: 10 })
  })

  it('reports when the index does not fit in localStorage', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const err = vi.fn(); lib.onError(err)
    lib.upsert(H(1), { name: 'n'.repeat(2000) })
    localStorage.quota = 5
    expect(await lib.flush()).toBe(false)
    expect(err).toHaveBeenCalledWith('index')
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

/* -------------------------------------------------- migration from the blob */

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

describe('library: migration from the single blob (v1 and v2)', () => {
  it('loads a v1 blob without losing anything', async () => {
    await put(V1)
    await reload()
    expect(lib.all().map(e => e.h)).toEqual([H(1), H(2)])
    const e = await lib.loadDetail(H(1))
    expect(e).toMatchObject({ n: 'Band - Album', name: 'kept as is', size: 30, tr: ['wss://t.example'], added: 1_000_000, opened: 2_000_000 })
    expect(e.pos).toEqual({ 0: [61, 200, 2000] }) // stamped with when the entry was last opened
    expect(e.files[0].x).toEqual({ tg: 1, title: 'Real Song', genre: 'Rock', albumArtist: 'Band', dur: 200 })
    expect(e.files[0].m).toMatchObject({ title: 'Real Song', tagged: true, type: 'track', label: '01 · Real Song' })
    expect(e.files[1].x).toBeUndefined() // untagged: nothing was learned
    expect(e.files[2].x).toEqual({ dur: 3000, w: 1280, h: 720, resolution: '720p' })
    expect(e.files[2].m.type).toBe('movie') // 50 minutes: a long undated video
    expect(e.files[3]).toMatchObject({ p: '', l: 0 }) // a broken record keeps its index
    expect(await Promise.all([e.th, ...e.files.map(f => f.th)].map(k => k ? lib.thumb(k) : null))).toEqual(['data:cover', 'data:cover', 'data:cover', null, null])
    expect(e.cls.kind).toBe('album') // derived again, not the stored one
    expect(lib.get(H(2))).toMatchObject({ n: 'No files yet', added: 0, opened: 0 })
    expect(lib.get(H(2)).files).toBeUndefined()
  })

  it('stamps unstamped items with their last activity, not with now', async () => {
    await put(V1)
    await reload()
    expect(lib.get(H(1)).u).toBe(2_000_000) // opened, later than added and than the resume point
    expect(lib.get(H(2)).u).toBe(0)
  })

  it('writes a lean index: no thumbnails, no non-media files, no derived fields', async () => {
    await put(V1)
    await reload()
    const docs = await indexDocs()
    const d = docs[H(1)]
    expect(d.cls).toBeUndefined()
    expect(d.files).toBeUndefined()
    expect(d.th).toBeUndefined()
    expect(d.fc).toBe(4)
    expect(d.mf.map(r => r[0])).toEqual([0, 1, 2])
    expect(d.nm).toEqual({ other: 1 })
    expect(d.t).toEqual([1, 0, 1]) // which pictures this browser has, not the pictures
    expect(JSON.stringify(docs)).not.toContain('data:')
    expect(docs[H(2)]).not.toHaveProperty('pos')
    // the detail tier has the whole list and the pictures, the shared one stored once
    expect(await backend.get('files', H(1))).toHaveLength(4)
    expect(await backend.get('art', H(1))).toEqual({ e: 0, f: { 0: 'data:cover', 1: 0 } })
  })

  it('removes the blob only after both tiers read back', async () => {
    await put(V1)
    await reload()
    expect(localStorage.getItem(KEY)).toBeNull()
    expect(lib.status()).toEqual({ readOnly: false, legacy: false, backup: false, detail: 'idb' })
  })

  it('loads an already-migrated library to the same state', async () => {
    await put(V1)
    await reload()
    const before = await lib.exportJSON()
    await lib.flush()
    await reload()
    expect(await lib.exportJSON()).toBe(before)
    expect(JSON.parse(before).items[0].files[1].tr).toBe(0) // the export joins the pictures back in
  })

  it('migrates the pre-rename key once', async () => {
    await put({ v: 2, items: [{ h: H(1), n: 'Old' }], cols: [] }, 'magnetic:library:v1')
    await reload()
    expect(lib.get(H(1)).n).toBe('Old')
    expect(localStorage.getItem('magnetic:library:v1')).toBeNull()
  })

  it('keeps the blob as a backup when there is no durable detail store, and finishes later', async () => {
    await put(V1)
    lib = await fresh(memoryBackend()) // IndexedDB unavailable: detail lives in this tab only
    expect(localStorage.getItem(KEY)).not.toBeNull()
    expect(lib.status()).toMatchObject({ backup: true, detail: 'memory' })
    expect((await lib.loadDetail(H(1))).partial).toBe(false) // this tab still has the full list
    lib.setWatched(H(1), 0, true)
    await lib.flush()
    // reloaded, still without IndexedDB: the index wins, the backup only supplies detail
    lib = await fresh(memoryBackend())
    expect(lib.get(H(1)).w[0]).toBeGreaterThan(0)
    expect(lib.status().backup).toBe(true)
    // and with IndexedDB again: detail moves over, then the blob goes
    lib = await fresh(backend)
    expect(localStorage.getItem(KEY)).toBeNull()
    expect(lib.status().backup).toBe(false)
    expect((await lib.loadDetail(H(1))).files).toHaveLength(4)
    expect(lib.get(H(1)).w[0]).toBeGreaterThan(0)
  })

  it('runs with no detail store at all: index only, nothing lost', async () => {
    await put(V1)
    lib = await fresh(null)
    expect(lib.status().detail).toBe('none')
    expect(localStorage.getItem(KEY)).not.toBeNull()
    expect(lib.get(H(1)).files).toHaveLength(4) // this session still holds what it migrated
    lib = await fresh(null)
    expect(lib.get(H(1)).partial).toBe(true) // after a reload: the media files the index keeps
    expect(lib.get(H(1)).files.filter(Boolean)).toHaveLength(3)
    expect(lib.get(H(1)).cls.kind).toBe('album')
  })

  it('merges a blob an older page wrote after the migration, newest stamp winning', async () => {
    await put({ v: 2, items: [{ h: H(1), n: 'one', added: 1000, opened: 1000 }, { h: H(2), n: 'two', added: 1000, opened: 1000 }], cols: [] })
    await reload()
    lib.upsert(H(2), { n: 'renamed here' }) // stamped now
    await lib.flush()
    // an old tab writes the blob again: H(1) opened later there, H(3) added there
    await put({ v: 2, items: [{ h: H(1), n: 'one, opened again', added: 1000, opened: Date.now() + 5000 }, { h: H(2), n: 'two', added: 1000, opened: 1000 }, { h: H(3), n: 'three', added: 2000, opened: 2000 }], cols: [] })
    await reload()
    expect(lib.get(H(1)).n).toBe('one, opened again')
    expect(lib.get(H(2)).n).toBe('renamed here')
    expect(lib.get(H(3)).n).toBe('three')
    expect(localStorage.getItem(KEY)).toBeNull()
  })

  it('a torn migration never loses the library: the blob stays until the index is complete', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    await put(V1)
    localStorage.failAt = localStorage.writes + 1 // the tab dies at the first write of the new index
    lib = await fresh()
    localStorage.failAt = null
    expect(localStorage.getItem(KEY)).not.toBeNull()
    expect(keys().filter(k => k.startsWith('mote:db:'))).toEqual([])
    await reload()
    expect(lib.get(H(1)).n).toBe('Band - Album')
    expect(localStorage.getItem(KEY)).toBeNull()
  })

  it('without room for the index beside the blob, keeps saving the blob, then converts when it can', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const big = { v: 2, items: Array.from({ length: 40 }, (_, i) => ({ h: H(i + 1), n: 'torrent ' + i + ' ' + Math.random().toString(36).repeat(4), added: i, opened: i, files: [{ p: 'Movie ' + i + ' (2001)/m.mkv', l: 1e9 }] })), cols: [] }
    await put(big)
    localStorage.quota = localStorage.getItem(KEY).length + 500
    lib = await fresh()
    expect(lib.status().legacy).toBe(true)
    expect(keys()).toEqual([KEY])
    lib.setWatched(H(1), 0, true)
    expect(await lib.flush()).toBe(true)
    localStorage.quota = Infinity
    await reload()
    expect(lib.status().legacy).toBe(false)
    expect(lib.get(H(1)).w[0]).toBeGreaterThan(0)
    expect(localStorage.getItem(KEY)).toBeNull()
  })

  it('migrate() accepts v1 and v2 and refuses the rest', () => {
    expect(lib.migrate([])).toEqual({ v: 2, items: [], cols: [], prefs: {} })
    expect(lib.migrate({ v: 2, items: 'garbage', cols: 'x' })).toEqual({ v: 2, items: [], cols: [], prefs: {} })
    expect(lib.migrate({ v: 2, items: [{ h: H(3), pos: { 1: [5, 9, 77], 2: [6, 9] } }], cols: [] }).items[0].pos).toEqual({ 1: [5, 9, 77], 2: [6, 9, 0] })
    expect(lib.migrate({ v: 2, items: [], dead: [{ h: H(4), u: 5, x: 1 }, { h: 'x', u: 1 }, { h: H(5) }] }).dead).toEqual([{ h: H(4), u: 5, x: 1 }])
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
    expect(lib.status().readOnly).toBe(true)
    lib.upsert(H(5), { n: 'in memory only' })
    expect(lib.get(H(5)).n).toBe('in memory only')
    expect(await lib.flush()).toBe(false)
    expect(keys()).toEqual([KEY])
    expect(localStorage.getItem(KEY)).toBe(raw)
    expect(err).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalled()
  })

  it('does not load or overwrite an index from a newer version', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    localStorage.setItem(MANIFEST, JSON.stringify({ v: 4, id: 'x', s: {} }))
    await reload()
    expect(lib.status().readOnly).toBe(true)
    lib.upsert(H(5), {})
    expect(await lib.flush()).toBe(false)
    expect(JSON.parse(localStorage.getItem(MANIFEST)).v).toBe(4)
  })

  it('an index with a missing segment opens read-only rather than losing the rest', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    lib.upsert(H(1), { n: 'one' }); await lib.flush()
    const m = JSON.parse(localStorage.getItem(MANIFEST))
    m.s[5] = 'gone'
    localStorage.setItem(MANIFEST, JSON.stringify(m))
    await reload()
    expect(lib.status().readOnly).toBe(true)
  })

  it('a blob that is not a library is left untouched and the page starts fresh', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    localStorage.setItem(KEY, 'not-a-valid-blob!!')
    await reload()
    expect(lib.all()).toEqual([])
    expect(lib.status().readOnly).toBe(false)
    expect(warn).toHaveBeenCalled()
    lib.upsert(H(1), {}); await lib.flush()
    expect(localStorage.getItem(KEY)).toBe('not-a-valid-blob!!')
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
    lib.configure({ backend })
    await lib.load()
    vi.doUnmock('../js/naming.js')
    expect(lib.all().map(e => e.n)).toEqual(['fine'])
    expect(warn).toHaveBeenCalled()
    await lib.flush()
    expect(Object.values(await indexDocs()).map(e => e.n).sort()).toEqual(['boom', 'fine'])
    expect(JSON.parse(await lib.exportJSON()).items).toHaveLength(2)
    expect(lib.syncDocs().map(d => d.n).sort()).toEqual(['boom', 'fine'])
  })
})

/* ------------------------------------------------------------- two tiers */

describe('library: index and detail', () => {
  const files = [{ p: 'Show/Season 1/Show - s01e01.mkv', l: 9e8 }, { p: 'Show/Season 1/Show - s01e01.en.srt', l: 10 }, { p: 'Show/Season 1/Show - s01e02.mkv', l: 9e8 }, { p: 'Show/Sample/sample.mkv', l: 1e6 }, { p: 'Show/poster.jpg', l: 100 }]

  it('after a reload, an entry is partial: its media files, enough for the catalog', async () => {
    lib.upsert(H(1), { n: 'Show S01', files })
    const full = build(lib.all())
    await lib.flush()
    await reload()
    const e = lib.get(H(1))
    expect(e.partial).toBe(true)
    expect(e.files).toHaveLength(5)
    expect(Object.keys(e.files).map(Number)).toEqual([0, 2])
    const part = build(lib.all())
    expect(part.shows.map(s => [s.title, s.episodes.length])).toEqual(full.shows.map(s => [s.title, s.episodes.length]))
    expect(e.cls).toMatchObject({ kind: full.entries.get(H(1)).cls.kind, detail: full.entries.get(H(1)).cls.detail })
    expect((await lib.loadDetail(H(1))).files.map(f => f.p)).toEqual(files.map(f => f.p))
    expect(e.partial).toBe(false)
  })

  it('reads the full list again for entries whose index left files out as unrecognised (an extension learned since, e.g. .m4b)', async () => {
    lib.upsert(H(1), { n: 'Book', files: [{ p: 'Book/01.mp3', l: 5 }, { p: 'Book/whole.qqq', l: 9 }] })
    lib.upsert(H(2), { n: 'Show S01', files })
    await lib.flush()
    await reload()
    expect(lib.get(H(1)).partial).toBe(true)
    expect(lib.get(H(2)).partial).toBe(true)
    let told = 0
    const off = lib.onChange(() => told++)
    expect(lib.needsReindex()).toBe(true)
    expect(await lib.reindexOthers()).toEqual([H(1)]) // only the one with unrecognised files
    expect(told).toBe(1) // the open catalog is told once (CodeRabbit on 572b795)
    off()
    expect(lib.needsReindex()).toBe(false)
    expect(lib.get(H(1)).partial).toBe(false)
    expect(lib.get(H(1)).files.map(f => f.p)).toEqual(['Book/01.mp3', 'Book/whole.qqq'])
    expect(lib.get(H(2)).partial).toBe(true) // left lazy
    expect(await lib.reindexOthers()).toEqual([]) // done once per visit
    expect(told).toBe(1) // nothing changed: nobody is told
  })
  it('a missing detail record leaves the entry partial, never broken', async () => {
    lib.upsert(H(1), { n: 'Show S01', files })
    await lib.flush()
    await backend.del('files', H(1))
    await reload()
    const e = await lib.loadDetail(H(1))
    expect(e.partial).toBe(true)
    expect(build(lib.all()).shows).toHaveLength(1)
    expect(await lib.loadDetail(H(9))).toBeUndefined()
    lib.upsert(H(1), { files }) // the torrent connected again: the detail is learned again
    expect(lib.get(H(1)).partial).toBe(false)
    await lib.flush()
    expect(await backend.get('files', H(1))).toHaveLength(5)
  })

  it('a detail store that throws counts as missing', async () => {
    const broken = { ...durable(), get: async () => { throw new Error('blocked') } }
    lib.upsert(H(1), { n: 'Show S01', files })
    await lib.flush()
    lib = await fresh(broken)
    expect((await lib.loadDetail(H(1))).partial).toBe(true)
  })

  it('removing a torrent removes its detail', async () => {
    lib.upsert(H(1), { n: 'x', files })
    lib.setThumb(H(1), 0, 'data:a')
    await lib.flush()
    lib.remove(H(1))
    await new Promise(r => realSetTimeout(r, 0))
    expect(await backend.get('files', H(1))).toBeUndefined()
    expect(await backend.get('art', H(1))).toBeUndefined()
  })

  it('does not rewrite an unchanged file list', async () => {
    lib.upsert(H(1), { n: 'x', files })
    const spy = vi.spyOn(backend, 'put')
    lib.upsert(H(1), { files: files.map(f => ({ ...f })) })
    expect(spy).not.toHaveBeenCalled()
  })
})

describe('library: thumbnails', () => {
  it('stores identical thumbnails once and gives them all back', async () => {
    const th = 'data:image/jpeg;base64,' + 'A'.repeat(5000)
    lib.upsert(H(1), { files: Array.from({ length: 10 }, (_, i) => ({ p: `Al/${i + 1} - t.mp3`, l: 1, th })) })
    await lib.flush()
    await new Promise(r => realSetTimeout(r, 0))
    expect(JSON.stringify(await backend.get('art', H(1))).split(th).length - 1).toBe(1)
    await reload()
    expect(lib.cachedThumb(H(1) + ':3')).toBeUndefined() // not loaded yet
    expect(await lib.thumb(H(1) + ':3')).toBe(th)
    expect(lib.cachedThumb(H(1) + ':9')).toBe(th)
  })

  it('ignores a thumbnail reference that does not point back', async () => {
    await put({ v: 2, items: [{ h: H(1), files: [{ p: 'a.mp3', l: 1, tr: 0 }, { p: 'b.mp3', l: 1, tr: 5 }] }], cols: [] })
    await reload()
    expect(lib.get(H(1)).files.map(f => f.th)).toEqual([undefined, undefined])
  })

  it('setThumb sets the file and, if it has none, the torrent', async () => {
    lib.upsert(H(1), { files: [{ p: 'a.mkv', l: 1 }, { p: 'b.mkv', l: 1 }] })
    lib.setThumb(H(1), 1, 'data:b')
    expect(lib.get(H(1)).th).toBe(H(1))
    expect(await lib.thumb(H(1))).toBe('data:b')
    lib.setThumb(H(1), 0, 'data:a')
    expect(await lib.thumb(H(1))).toBe('data:b')
    lib.setThumb(H(1), null, 'data:own')
    expect(await lib.thumb(H(1))).toBe('data:own')
    lib.setThumb(H(1), 7, 'data:x') // no such file
    lib.setThumb(H(9), 0, 'data:x') // no such entry
    lib.setThumb(H(1), 0, null)
    expect(await lib.thumb(H(1) + ':0')).toBe('data:a')
  })

  it('sheds pictures of the oldest entries when the detail store is full, then reports once', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    let room = 2
    const full = { ...durable() }
    const realPut = full.put
    full.put = async (s, k, v) => { if (s === 'art' && room <= 0) throw Object.assign(new Error('full'), { name: 'QuotaExceededError' }); if (s === 'art') room--; return realPut(s, k, v) }
    full.del = async s => { if (s === 'art') room++ }
    lib = await fresh(full)
    const err = vi.fn(); lib.onError(err)
    vi.setSystemTime(1000); lib.upsert(H(1), {}); lib.setThumb(H(1), null, 'data:1')
    vi.setSystemTime(2000); lib.upsert(H(2), {}); lib.setThumb(H(2), null, 'data:2')
    await new Promise(r => realSetTimeout(r, 0))
    vi.setSystemTime(3000); lib.upsert(H(3), {}); lib.setThumb(H(3), null, 'data:3')
    await vi.waitFor(() => expect(lib.get(H(1)).th).toBeUndefined())
    expect(lib.get(H(3)).th).toBe(H(3))
    expect(err).not.toHaveBeenCalled()
    full.put = async () => { throw Object.assign(new Error('full'), { name: 'QuotaExceededError' }) }
    full.del = async () => {}
    lib.setThumb(H(3), null, 'data:again')
    await vi.waitFor(() => expect(err).toHaveBeenCalledWith('quota'))
  })
})

describe('library: learning, progress, overrides', () => {
  beforeEach(() => lib.upsert(H(1), { n: 'Pack', files: [{ p: 'Band/Album/01 - Song.mp3', l: 1 }, { p: 'Movie (2010).mkv', l: 1 }] }))

  it('derives metadata for every file on upsert', () => {
    expect(lib.get(H(1)).files.map(f => f.m.type)).toEqual(['track', 'movie'])
    expect(lib.get(H(1)).cls).toBeTruthy()
  })

  it('learn() merges tags and recomputes, and what was learned survives a reload', async () => {
    const m = lib.learn(H(1), 0, { title: 'Tagged', disc: 2, tg: 1, picture: 'not a key', artist: '' })
    expect(m).toMatchObject({ title: 'Tagged', disc: 2, tagged: true })
    expect(lib.get(H(1)).files[0].x).toEqual({ title: 'Tagged', disc: 2, tg: 1 })
    lib.learn(H(1), 0, { dur: 180 })
    expect(lib.get(H(1)).files[0].x).toEqual({ title: 'Tagged', disc: 2, tg: 1, dur: 180 })
    expect(lib.learn(H(1), 9, {})).toBeNull()
    expect(lib.learn(H(9), 0, {})).toBeNull()
    await lib.flush(); await reload()
    expect(lib.get(H(1)).files[0].m.title).toBe('Tagged')
    expect((await lib.loadDetail(H(1))).files[0].x.dur).toBe(180)
  })

  it('counts 90% played as watched, 89% as in progress', () => {
    lib.setProgress(H(1), 1, 890, 1000)
    expect(lib.get(H(1)).pos[1].slice(0, 2)).toEqual([890, 1000])
    expect(lib.get(H(1)).w?.[1]).toBeUndefined()
    lib.setProgress(H(1), 1, 900, 1000)
    expect(lib.get(H(1)).pos[1]).toBeUndefined()
    expect(lib.get(H(1)).w[1]).toBeGreaterThan(0)
  })

  it('tells where a player is, and what the owner marks by hand', () => {
    const told = []
    const off = lib.onWatched((...a) => told.push(a))
    const at = (t, over, replay = false, d = 1000) => [H(1), 0, { t, d, over, replay }]
    for (const t of [100, 950, 1000, 5, 10]) lib.setProgress(H(1), 0, t, 1000)
    lib.setProgress(H(1), 0, 10, NaN)
    expect(told).toEqual([at(100, false), at(950, true), at(1000, true), at(5, false, true), at(10, false), at(10, false, false, 0)])
    told.length = 0
    lib.setWatched(H(1), 1, true); lib.setWatched(H(1), 0, false)
    expect(told).toEqual([[H(1), 1, true], [H(1), 0, false]])
    lib.setWatched(H(9), 0, true) // not in the library
    off(); lib.setWatched(H(1), 0, true)
    expect(told.length).toBe(2)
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
    expect(lib.get(H(1)).files[1].m.type).toBe('episode') // from the index alone
    lib.setOverride(H(1), 1, null)
    expect(lib.get(H(1)).files[1].m.type).toBe('movie')
    lib.setOverride(H(1), 1, { type: 'bogus' })
    expect(lib.get(H(1)).ov[1]).toBeUndefined()
    lib.setOverride(H(1), 9, { type: 'movie' }) // no such file
    await lib.flush()
    expect((await indexDocs())[H(1)].ov).toBeUndefined() // empty maps are not written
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

/* ---------------------------------------------------------------- stamps */

describe('library: stamps and tombstones', () => {
  it('stamps only what changes what is synced; a resume point is a quiet change', async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(10_000)
    const stamps = []; lib.onStamp((id, kind) => stamps.push([id, kind]))
    lib.upsert(H(1), { n: 'x', files: [{ p: 'm.mkv', l: 1 }] })
    await lib.flush()
    expect(stamps).toEqual([[H(1), 'normal']])
    expect(lib.get(H(1)).u).toBe(10_000)
    vi.setSystemTime(20_000)
    lib.upsert(H(1), { n: 'x', files: [{ p: 'm.mkv', l: 1 }] }) // the same again, as when a torrent is reopened
    await lib.flush()
    expect(stamps).toHaveLength(1)
    lib.setProgress(H(1), 0, 100, 1000)
    await lib.flush()
    expect(stamps[1]).toEqual([H(1), 'quiet'])
    lib.setThumb(H(1), 0, 'data:x') // local to this browser: written, never stamped
    await lib.flush()
    expect(stamps).toHaveLength(2)
    expect((await indexDocs())[H(1)].t).toEqual([1, 0])
    lib.setWatched(H(1), 0, true)
    await lib.flush()
    expect(stamps[2]).toEqual([H(1), 'normal'])
    expect(lib.get(H(1)).u).toBe(20_001) // same millisecond as the quiet stamp: moved one past it
  })

  it('a stamp never goes back, even if the clock does', async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(50_000)
    lib.upsert(H(1), { n: 'a' }); await lib.flush()
    vi.setSystemTime(10_000)
    lib.upsert(H(1), { n: 'b' }); await lib.flush()
    expect(lib.get(H(1)).u).toBe(50_001)
  })

  it('removing leaves a stamped tombstone; re-adding brings the torrent back', async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(10_000)
    lib.upsert(H(1), { n: 'x' }); await lib.flush()
    vi.setSystemTime(20_000)
    lib.remove(H(1)); await lib.flush()
    expect((await indexDocs())[H(1)]).toEqual({ h: H(1), u: 20_000, x: 1 })
    expect(lib.syncDocs()).toContainEqual({ h: H(1), u: 20_000, x: 1 })
    vi.setSystemTime(30_000)
    lib.upsert(H(1), { n: 'back' }); await lib.flush()
    expect((await indexDocs())[H(1)]).toMatchObject({ n: 'back', u: 30_000 })
  })

  it('tombstones are kept 180 days, then purged', async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(1_000_000)
    lib.upsert(H(1), {}); lib.remove(H(1)); await lib.flush()
    vi.setSystemTime(1_000_000 + 179 * 86400000)
    await reload()
    expect((await indexDocs())[H(1)]).toBeTruthy()
    vi.setSystemTime(1_000_000 + 181 * 86400000)
    await reload(); await lib.flush()
    expect((await indexDocs())[H(1)]).toBeUndefined()
  })
})

/* -------------------------------------------------- documents from the bridge */

describe('library: applying documents from elsewhere', () => {
  const doc = (n, u, more = {}) => ({ h: H(n), u, n: 'remote ' + n, added: 1, opened: 1, ...more })

  it('adopts newer documents without stamping them (no echo), and counts arrivals', async () => {
    const stamps = vi.fn(); lib.onStamp(stamps)
    lib.upsert(H(1), { n: 'local' }); await lib.flush()
    const u = lib.get(H(1)).u
    const r = lib.applyRemote([doc(1, u + 10), doc(2, 5), { h: 'bad', u: 1 }, null, { h: H(3) + '.fl', u: 1, files: [] }])
    expect(r).toEqual({ applied: [H(1), H(2)], arrived: 1, arrivedIds: [H(2)] })
    expect(lib.get(H(1)).n).toBe('remote 1')
    await lib.flush()
    expect(stamps).toHaveBeenCalledTimes(1) // only the local upsert
    expect((await indexDocs())[H(2)].u).toBe(5)
  })

  it('keeps ours when it is newer or equal, unless the document answers what we sent', async () => {
    lib.upsert(H(1), { n: 'local' }); await lib.flush()
    const u = lib.get(H(1)).u
    expect(lib.applyRemote([doc(1, u - 1)]).applied).toEqual([])
    expect(lib.applyRemote([doc(1, u)]).applied).toEqual([]) // a tie keeps what is here
    // the bridge clamped our future stamp, or kept its side of a tie: adopt, it answers what we sent
    expect(lib.applyRemote([doc(1, u - 100)], new Map([[H(1), u]])).applied).toEqual([H(1)])
    expect(lib.get(H(1)).u).toBe(u - 100)
    // but not when ours changed after we sent it
    lib.upsert(H(1), { n: 'changed since' })
    expect(lib.applyRemote([doc(1, u - 50)], new Map([[H(1), u - 100]])).applied).toEqual([])
    expect(lib.get(H(1)).n).toBe('changed since')
  })

  it('identical content with keys in another order is not a change', async () => {
    lib.applyRemote([{ h: H(1), u: 5, n: 'a', added: 1, opened: 1 }])
    expect(lib.applyRemote([{ opened: 1, added: 1, n: 'a', u: 5, h: H(1) }], new Map([[H(1), 5]])).applied).toEqual([])
  })

  it('a tombstone removes the torrent and its detail; an expired one for nothing here is ignored', async () => {
    lib.upsert(H(1), { n: 'x', files: [{ p: 'a.mkv', l: 1 }] }); await lib.flush()
    lib.applyRemote([{ h: H(1), u: Date.now() + 1000, x: 1 }, { h: H(2), u: 1, x: 1 }])
    expect(lib.has(H(1))).toBe(false)
    await new Promise(r => realSetTimeout(r, 0))
    expect(await backend.get('files', H(1))).toBeUndefined()
    await lib.flush()
    expect((await indexDocs())[H(2)]).toBeUndefined()
  })

  it('keeps this browser\'s local fields when a newer copy arrives', async () => {
    lib.upsert(H(1), { n: 'x', files: [{ p: 'a.mkv', l: 1 }] })
    lib.setThumb(H(1), 0, 'data:a')
    await lib.flush()
    const d = lib.wireDoc(H(1))
    expect(d.t).toBeUndefined() // never sent
    lib.applyRemote([{ ...d, u: d.u + 5, n: 'renamed' }])
    expect(lib.get(H(1)).th).toBe(H(1))
    expect(lib.wireDoc(H(9))).toBeNull()
  })

  it('adopts _cols and settles an unsaved local change before comparing', async () => {
    lib.applyRemote([{ h: '_cols', u: 9, cols: [{ id: 'c' }] }])
    expect(lib.syncDocs().find(d => d.h === '_cols')).toEqual({ h: '_cols', u: 9, cols: [{ id: 'c' }] })
    lib.upsert(H(1), { n: 'pending' }) // not flushed: stamped now, so an older remote copy loses
    expect(lib.applyRemote([doc(1, 5)]).applied).toEqual([])
  })

  it('a read-only library takes nothing', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    localStorage.setItem(MANIFEST, JSON.stringify({ v: 4, id: 'x', s: {} }))
    await reload()
    expect(lib.applyRemote([doc(1, 5)]).applied).toEqual([])
  })
})

describe('library: file list backups', () => {
  it('offers the full list as an attachment until it is marked backed up', async () => {
    lib.upsert(H(1), { n: 'x', added: 77, files: [{ p: 'a.mkv', l: 1 }, { p: 'a.srt', l: 2 }] })
    lib.upsert(H(2), { n: 'no files yet' })
    expect(lib.needsBackup()).toEqual([H(1)])
    expect(await lib.fileListDoc(H(1))).toEqual({ h: H(1) + '.fl', u: 77, files: [['a.mkv', 1], ['a.srt', 2]] })
    expect(await lib.fileListDoc(H(2))).toBeNull()
    lib.markBackedUp(H(1))
    expect(lib.needsBackup()).toEqual([])
    await lib.flush(); await reload()
    expect(lib.needsBackup()).toEqual([])
    expect(lib.wireDoc(H(1)).fb).toBeUndefined()
    expect((await lib.fileListDoc(H(1))).files).toHaveLength(2) // from the detail tier
  })

  it('restores a file list fetched from the bridge into the detail tier', async () => {
    lib.applyRemote([{ h: H(1), u: 5, n: 'x', added: 1, opened: 1, fc: 2, mf: [[0, 'a.mkv', 1]] }])
    expect(lib.get(H(1)).partial).toBe(true)
    expect(await lib.restoreFileList({ h: H(1) + '.fl', files: [['a.mkv', 1]] })).toBe(false) // wrong length
    expect(await lib.restoreFileList({ h: H(1) + '.fl', files: [['a.mkv', 1], [3, 'x']] })).toBe(false)
    expect(await lib.restoreFileList({ h: H(9) + '.fl', files: [] })).toBe(false)
    expect(await lib.restoreFileList({ h: H(1) + '.fl', files: [['a.mkv', 1], ['a.srt', 2]] })).toBe(true)
    expect(lib.get(H(1)).partial).toBe(false)
    expect(await backend.get('files', H(1))).toEqual([['a.mkv', 1], ['a.srt', 2]])
    expect(lib.needsBackup()).toEqual([])
  })
})

/* -------------------------------------------------------------- two tabs */

describe('library: two tabs', () => {
  it('a tab merges what another tab saved, and neither loses the other\'s changes', async () => {
    const a = lib
    a.upsert(H(1), { n: 'one' }); await a.flush()
    const b = await fresh()
    a.upsert(H(2), { n: 'from a' })
    b.upsert(H(3), { n: 'from b' })
    await a.flush()
    await b.flush() // b commits over a's commit: merges it first
    expect(b.has(H(2))).toBe(true)
    expect(await a.refresh()).toBeGreaterThan(0)
    expect([...a.all()].map(e => e.h).sort()).toEqual([H(1), H(2), H(3)])
    expect(await a.refresh()).toBe(0)
    const c = await fresh()
    expect(c.all()).toHaveLength(3)
  })

  it('the newer stamp wins when both tabs changed the same torrent', async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(1000)
    const a = lib
    a.upsert(H(1), { n: 'one' }); await a.flush()
    const b = await fresh()
    vi.setSystemTime(2000); a.upsert(H(1), { n: 'a' }); await a.flush()
    vi.setSystemTime(3000); b.upsert(H(1), { n: 'b' }); await b.flush()
    await a.refresh()
    expect(a.get(H(1)).n).toBe('b')
    vi.setSystemTime(4000); a.upsert(H(1), { n: 'a2' })
    vi.setSystemTime(3500); await b.refresh()
    expect(b.get(H(1)).n).toBe('b') // a's change is not saved yet
  })
})

/* ---------------------------------------------------------------- search */

describe('library: search', () => {
  it('the index follows upsert, update and remove', () => {
    lib.upsert(H(1), { n: 'Pack', files: [{ p: 'Alien (1979)/Alien.1979.1080p.mkv', l: 2e9 }] })
    expect(lib.search('alien').hits.map(x => x.id)).toContain(H(1) + ':0')
    expect(lib.search('alien year:1979').hits.map(x => x.id)).toEqual([H(1) + ':0'])
    lib.setWatched(H(1), 0, true)
    expect(lib.search('is:watched').hits.map(x => x.id)).toEqual([H(1) + ':0'])
    lib.setOverride(H(1), 0, { type: 'movie', title: 'Aliens', year: 1986 })
    expect(lib.search('year:1979').hits).toEqual([])
    expect(lib.search('aliens').hits.map(x => x.id)).toContain(H(1) + ':0')
    lib.remove(H(1))
    expect(lib.search('alien').hits).toEqual([])
  })
  it('is built on first use from what was loaded, then kept current', async () => {
    lib.upsert(H(1), { n: 'Pack', files: [{ p: 'Heat (1995)/Heat.1995.mkv', l: 2e9 }] })
    await lib.flush()
    lib = await fresh(durable())
    lib.upsert(H(2), { n: 'Other', files: [{ p: 'Heat 2 (2026)/Heat.2.2026.mkv', l: 2e9 }] }) // before the index exists
    const ix = lib.warmSearch()
    expect(lib.warmSearch()).toBe(ix)
    expect(lib.search('heat kind:movie').hits.map(x => x.h).sort()).toEqual([H(1), H(2)])
    lib.remove(H(2))
    expect(lib.search('heat').hits.map(x => x.h)).toEqual([H(1)])
  })
})

describe('library: size', () => {
  it('derives a 5,000-file library quickly', async () => {
    const files = Array.from({ length: 5000 }, (_, i) => ({ p: `Show/Season ${1 + (i % 9)}/Show - s0${1 + (i % 9)}e${String(i % 99).padStart(2, '0')} - Title.mkv`, l: 1e9 }))
    const ms = cpuTime(() => lib.upsert(H(1), { files }))
    expect(lib.get(H(1)).files[4999].m.type).toBe('episode')
    expect(ms).toBeLessThan(5000) // the plan's 200 ms is a local target, not a CI gate
  })
})

describe('library: prefs', () => {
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

  it('saves a pref in the index manifest, with no other storage key, and reads it back', async () => {
    expect(lib.pref('noBridge')).toBeUndefined()
    lib.setPref('noBridge', 1)
    expect(lib.pref('noBridge')).toBe(1)
    await lib.flush()
    expect(keys()).toEqual([MANIFEST])
    await reload()
    expect(lib.pref('noBridge')).toBe(1)
    lib.setPref('noBridge', null)
    expect(lib.pref('noBridge')).toBeUndefined()
    lib.setPref('bad', { x: 1 }) // not a scalar: dropped
    expect(lib.pref('bad')).toBeUndefined()
  })

  it('keeps what the owner ticked under “what this Mote is for”, and a library from before has never been asked', async () => {
    await put({ v: 2, items: [], cols: [], prefs: { noBridge: 1 } })
    await reload()
    expect(readWishes(lib.pref(USES_PREF))).toEqual({ asked: false, on: [] })
    lib.setPref(USES_PREF, writeWishes(['motes', 'away', 'remote', 'fetch', 'tv']))
    await lib.flush()
    await reload()
    expect(readWishes(lib.pref(USES_PREF)).on).toHaveLength(5)
    expect(lib.pref('noBridge')).toBe(1)
  })

  it('freshPref: a second tab sees what the first one saved, and its own change counts first', async () => {
    await put({ v: 2, items: [], cols: [], prefs: { [USES_PREF]: 'motes away', noBridge: 1 } })
    await reload()
    lib.setPref(USES_PREF, 'motes')
    await lib.flush()
    const m = JSON.parse(localStorage.getItem(MANIFEST))
    m.meta.prefs[USES_PREF] = 'tv'
    localStorage.setItem(MANIFEST, JSON.stringify(m)) // the other tab
    expect(lib.pref(USES_PREF)).toBe('motes')
    expect(lib.freshPref(USES_PREF)).toBe('tv')
    expect(lib.pref(USES_PREF)).toBe('tv')
    expect(lib.freshPref('nothing')).toBeUndefined()
    lib.setPref(USES_PREF, 'remote')
    expect(lib.freshPref(USES_PREF)).toBe('remote')
  })

  it('carries prefs over from the old blob', async () => {
    await put({ v: 2, items: [], cols: [], prefs: { noBridge: 1 } })
    await reload()
    expect(lib.pref('noBridge')).toBe(1)
  })

  it.each(['mote:door-proof', 'mote:door-note', 'mote:gate'])('never exports, backs up or syncs what the door or the gate left here (%s)', async key => {
    localStorage.setItem(key, 'ab'.repeat(32))
    await reload()
    lib.upsert(H(1), { n: 'one' })
    for (const out of [await lib.exportJSON(), JSON.stringify(await lib.snapshot()), JSON.stringify(lib.syncDocs())]) expect(out).not.toContain('ab'.repeat(32))
  })
  it('never exports or syncs the music to come back to', async () => {
    localStorage.setItem('mote:now', '{"v":1,"mark":"nowmark"}')
    await reload()
    lib.upsert(H(1), { n: 'one' })
    expect(await lib.exportJSON()).not.toContain('nowmark')
    expect(JSON.stringify(lib.syncDocs())).not.toContain('nowmark')
    expect(localStorage.getItem('mote:now')).toContain('nowmark')
  })

  it('never exports or syncs prefs and ignores them on import; clear() keeps them', async () => {
    lib.setPref('noBridge', 1)
    lib.upsert(H(1), { n: 'one' })
    const text = await lib.exportJSON()
    expect('prefs' in JSON.parse(text)).toBe(false)
    expect(JSON.stringify(lib.syncDocs())).not.toContain('noBridge')
    lib.clear()
    expect(lib.pref('noBridge')).toBe(1)
    lib.setPref('noBridge', null)
    await lib.importJSON(JSON.stringify({ v: 2, items: [], prefs: { noBridge: 1 } }))
    expect(lib.pref('noBridge')).toBeUndefined()
  })
})

/* ----------------------------------------------------- review fixes (PR #10) */

// ids spread over the bucket space, so a library of them spans several segments
const HX = n => ((n * 2654435761) >>> 0).toString(16).padStart(8, '0') + 'a'.repeat(32)
// A detail backend whose writes wait until release() is called. `reached` resolves at the first one: by
// then the load has read the blob. Before that, whether it reads the blob a test puts there next is a race.
function gated () {
  let release; const gate = new Promise(resolve => { release = resolve })
  let arrive; const reached = new Promise(resolve => { arrive = resolve })
  const be = durable()
  const putMany = be.putMany
  be.putMany = async (...a) => { arrive(); await gate; return putMany(...a) }
  return { be, release, reached }
}
async function loading (be) {
  vi.resetModules()
  const mod = await import('../js/library.js')
  mod.configure({ backend: be })
  return { mod, done: mod.load() }
}

describe('library: review fixes', () => {
  it('a second resume point after a save is stamped and saved (the index does not share maps with memory)', async () => {
    lib.upsert(H(1), { n: 'x', files: [{ p: 'Movie (2001)/movie.mkv', l: 9e8 }] }); await lib.flush()
    lib.setProgress(H(1), 0, 100, 1000); await lib.flush()
    const u1 = (await indexDocs())[H(1)].u
    lib.setProgress(H(1), 0, 200, 1000); await lib.flush()
    expect((await indexDocs())[H(1)].pos[0][0]).toBe(200)
    expect((await indexDocs())[H(1)].u).toBeGreaterThan(u1)
    lib.setOverride(H(1), 0, { type: 'movie', title: 'T' }); await lib.flush()
    lib.setOverride(H(1), 0, null); await lib.flush()
    expect((await indexDocs())[H(1)].ov).toBeUndefined()
    await reload()
    lib.setProgress(H(1), 0, 300, 1000); await lib.flush() // an entry loaded from the index, too
    lib.setWatched(H(1), 0, true); await lib.flush()
    await reload()
    expect(lib.get(H(1)).w[0]).toBeGreaterThan(0)
    expect(lib.get(H(1)).pos?.[0]).toBeUndefined()
  })

  it('a refresh from another tab keeps an edit not saved here yet, and one made while it reads', async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(1000)
    const a = lib
    a.upsert(H(1), { n: 'one' }); a.upsert(H(2), { n: 'two' }); await a.flush()
    const b = await fresh()
    vi.setSystemTime(2000); a.upsert(H(1), { n: 'a' }); a.upsert(H(2), { n: 'a2' }); await a.flush()
    vi.setSystemTime(3000); b.upsert(H(1), { n: 'b' }) // newer, not saved yet
    const r = b.refresh()
    b.upsert(H(2), { n: 'b2' }) // while the refresh reads
    await r
    expect(b.get(H(1)).n).toBe('b')
    expect(b.get(H(2)).n).toBe('b2')
    await b.flush()
    const c = await fresh()
    expect(c.get(H(1)).n).toBe('b')
    expect(c.get(H(2)).n).toBe('b2')
  })

  it('a migration that fails in one tab does not wipe the index another tab finished', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    await put({ v: 2, items: [{ h: H(1), n: 'one', added: 1000, opened: 1000, files: [{ p: 'a.mkv', l: 1 }] }], cols: [] })
    const g = gated()
    const b = await loading(g.be); await g.reached // tab B: read the blob, now waiting on its detail writes
    lib = await fresh() // tab A migrates completely and removes the blob
    expect(localStorage.getItem(KEY)).toBeNull()
    localStorage.quota = [...localStorage.m].reduce((n, [k, v]) => n + k.length + v.length, 0) // B's index will not fit
    g.release(); await b.done
    expect(localStorage.getItem(MANIFEST)).not.toBeNull()
    expect(b.mod.get(H(1)).n).toBe('one') // B runs on A's index
    expect(b.mod.status().legacy).toBe(false)
    localStorage.quota = Infinity
    expect((await fresh()).get(H(1)).n).toBe('one')
  })

  it('removes only the blob it verified: one an older tab wrote meanwhile stays, for the next load', async () => {
    await put({ v: 2, items: [{ h: H(1), n: 'one', added: 1000, opened: 1000 }], cols: [] }, 'magnetic:library:v1')
    const g = gated()
    const b = await loading(g.be); await g.reached
    await put({ v: 2, items: [{ h: H(1), n: 'one', added: 1000, opened: 1000 }, { h: H(2), n: 'two', added: 1000, opened: Date.now() + 5000 }], cols: [] })
    const newer = localStorage.getItem(KEY)
    g.release(); await b.done
    expect(localStorage.getItem('magnetic:library:v1')).toBeNull()
    expect(localStorage.getItem(KEY)).toBe(newer) // not the one migrated
    await reload()
    expect(lib.get(H(2)).n).toBe('two')
    expect(localStorage.getItem(KEY)).toBeNull()
  })

  it('a blob changed while it was being absorbed is kept', async () => {
    await put({ v: 2, items: [{ h: H(1), n: 'one', added: 1000, opened: 1000 }], cols: [] })
    await reload()
    await put({ v: 2, items: [{ h: H(1), n: 'one again', added: 1000, opened: Date.now() + 5000 }], cols: [] })
    const g = gated()
    const b = await loading(g.be); await g.reached
    await put({ v: 2, items: [{ h: H(3), n: 'three', added: 1000, opened: Date.now() + 9000 }], cols: [] })
    const newest = localStorage.getItem(KEY)
    g.release(); await b.done
    expect(localStorage.getItem(KEY)).toBe(newest)
  })

  it('the winning entry of a blob written after the migration brings its own file list and picture', async () => {
    await put({ v: 2, items: [{ h: H(1), n: 'one', added: 1000, opened: 1000, th: 'data:old', files: [{ p: 'a.mkv', l: 1 }] }], cols: [] })
    await reload()
    expect(await lib.thumb(H(1))).toBe('data:old')
    await put({ v: 2, items: [{ h: H(1), n: 'one', added: 1000, opened: Date.now() + 5000, th: 'data:new', files: [{ p: 'b.mkv', l: 2 }, { p: 'b.srt', l: 3 }] }], cols: [] })
    await reload()
    expect(localStorage.getItem(KEY)).toBeNull()
    expect(await backend.get('files', H(1))).toEqual([['b.mkv', 2], ['b.srt', 3]])
    await reload()
    expect(await lib.thumb(H(1))).toBe('data:new')
  })

  it('flush() is false when the file list did not reach the detail store', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    backend.putMany = async () => { throw new Error('disk gone') }
    lib = await fresh()
    lib.upsert(H(1), { n: 'x', files: [{ p: 'a.mkv', l: 1 }] })
    await Promise.resolve(); await Promise.resolve() // the batch has failed before anyone asks
    expect(await lib.flush()).toBe(false)
  })

  it('a failed file-list write is tried again when the same list comes back', async () => {
    let fail = true
    const putMany = backend.putMany
    backend.putMany = async (...a) => { if (fail) throw new Error('blocked'); return putMany(...a) }
    lib = await fresh()
    lib.upsert(H(1), { n: 'x', files: [{ p: 'a.mkv', l: 1 }] }); await lib.flush()
    fail = false
    lib.upsert(H(1), { files: [{ p: 'a.mkv', l: 1 }] }); await lib.flush()
    expect(await backend.get('files', H(1))).toEqual([['a.mkv', 1]])
  })

  it('restoreFileList is false when the list could not be saved', async () => {
    lib = await fresh(null) // no detail store
    lib.applyRemote([{ h: H(1), u: 5, n: 'x', added: 1, opened: 1, fc: 2, mf: [[0, 'a.mkv', 1]] }])
    expect(await lib.restoreFileList({ h: H(1) + '.fl', files: [['a.mkv', 1], ['a.srt', 2]] })).toBe(false)
    expect(lib.needsBackup()).toEqual([H(1)])
  })

  it('a read-only library never writes or deletes detail records', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    for (let n = 1; n <= 400; n++) lib.upsert(HX(n), { n: 'torrent ' + n + ' '.repeat(300), files: [{ p: 'f' + n + '.mkv', l: n }] })
    lib.setThumb(HX(1), 0, 'data:one')
    await lib.flush()
    const m = JSON.parse(localStorage.getItem(MANIFEST))
    const buckets = Object.keys(m.s)
    expect(buckets.length).toBeGreaterThan(1)
    const last = buckets[buckets.length - 1]
    localStorage.removeItem('mote:db:s' + (+last).toString(16) + '.' + m.s[last])
    await reload()
    expect(lib.status().readOnly).toBe(true)
    const h = lib.all()[0].h
    const files = await backend.get('files', h)
    const before = await backend.keys('art')
    lib.remove(h)
    lib.upsert(lib.all()[0].h, { files: [{ p: 'other.mkv', l: 9 }] })
    lib.setThumb(lib.all()[0].h, null, 'data:x')
    await lib.importJSON(JSON.stringify({ v: 2, items: [{ h: H(77), n: 'imported', files: [{ p: 'i.mkv', l: 1 }], th: 'data:i' }] }))
    await lib.flush(); await new Promise(resolve => realSetTimeout(resolve, 0))
    expect(await backend.get('files', h)).toEqual(files)
    expect(await backend.get('files', lib.all()[0].h)).not.toEqual([['other.mkv', 9]])
    expect(await backend.get('files', H(77))).toBeUndefined()
    expect(await backend.keys('art')).toEqual(before)
    expect(await lib.thumb(lib.all()[0].h)).toBe('data:x') // the change still shows, for this visit
  })

  it('keeps the picture of a file that is not loaded yet', async () => {
    lib.upsert(H(1), { n: 'pics', files: [{ p: 'a.mkv', l: 1 }, { p: 'cover.jpg', l: 2 }] })
    lib.setThumb(H(1), 1, 'data:cover-own')
    lib.upsert(H(1), {}) // a save of the partial entry must keep the flag too
    await lib.flush()
    await reload()
    expect(lib.get(H(1)).partial).toBe(true)
    lib.touch(H(1)); await lib.flush() // saved while partial
    await reload()
    const e = await lib.loadDetail(H(1))
    expect(e.files[1].th).toBe(H(1) + ':1')
    expect(await lib.thumb(e.files[1].th)).toBe('data:cover-own')
  })
})

// Metadata a source supplied (a plugin's note { md }, SOURCES.md): file name < supplied < embedded
// tags < the user's own identify.
describe('library: supplied metadata and its precedence', () => {
  const md = (extra = {}) => ({ md: { kind: 'movie', title: 'Sintel', year: 2010, imdb: 'tt1727587', summary: 'A girl and a dragon.', genres: ['Animation'], ...extra } })
  it('names a movie from what its source said over what the file name says', () => {
    lib.upsert(H(1), { by: 'org.a.source', n: 'sintel.2010.1080p', files: [{ p: 'sintel.2010.1080p.x264.mkv', l: 5e8 }] })
    expect(lib.get(H(1)).files[0].m.title).not.toBe('Sintel (supplied)')
    expect(lib.setAnnotation(H(1), 'org.a.source', md({ title: 'Sintel (supplied)', year: 2011 }))).toBe(true)
    const m = lib.get(H(1)).files[0].m
    expect(m).toMatchObject({ type: 'movie', title: 'Sintel (supplied)', year: 2011, supplied: true, ids: { imdb: 'tt1727587' } })
    const mv = build(lib.all()).movies[0]
    expect(mv).toMatchObject({ title: 'Sintel (supplied)', year: 2011 })
    expect(mv.about).toMatchObject({ summary: 'A girl and a dragon.', genres: ['Animation'] })
    // removing the note goes back to the file name
    lib.setAnnotation(H(1), 'org.a.source', null)
    expect(lib.get(H(1)).files[0].m.supplied).toBeUndefined()
    expect(build(lib.all()).movies[0].about).toBe(null)
  })
  // CodeRabbit on 572b795: a plugin's later note (or the classifier's) replaced the whole note and dropped md
  it('a later note from the same plugin keeps the md the page wrote; null still removes everything', () => {
    lib.upsert(H(1), { by: 'org.a.source', n: 'x', files: [{ p: 'x.mkv', l: 5e8 }] })
    lib.setAnnotation(H(1), 'org.a.source', md({ title: 'Kept' }))
    expect(lib.setAnnotation(H(1), 'org.a.source', { seen: 1 })).toBe(true)
    expect(lib.get(H(1)).pa['org.a.source']).toMatchObject({ seen: 1, md: { title: 'Kept' } })
    expect(lib.get(H(1)).files[0].m.title).toBe('Kept')
    lib.setAnnotation(H(1), 'org.a.source', null)
    expect(lib.get(H(1)).pa).toBeUndefined()
  })
  it('the user\'s own identify wins over supplied metadata', () => {
    lib.upsert(H(1), { by: 'org.a.source', n: 'x', files: [{ p: 'x.mkv', l: 5e8 }] })
    lib.setAnnotation(H(1), 'org.a.source', md())
    lib.setOverride(H(1), 0, { type: 'movie', title: 'My Title', year: 1999 })
    expect(lib.get(H(1)).files[0].m).toMatchObject({ title: 'My Title', year: 1999 })
    lib.setOverride(H(1), 0, null)
    expect(lib.get(H(1)).files[0].m).toMatchObject({ title: 'Sintel', year: 2010 })
  })
  it('embedded tags win over supplied metadata for audio', () => {
    lib.upsert(H(1), { by: 'org.a.source', n: 'book', files: [{ p: 'book/01.mp3', l: 1 }, { p: 'book/02.mp3', l: 1 }] })
    lib.setAnnotation(H(1), 'org.a.source', { md: { kind: 'audiobook', title: 'A Study in Scarlet', author: 'Arthur Conan Doyle' } })
    expect(lib.get(H(1)).files.map(f => [f.m.album, f.m.albumArtist, f.m.genre])).toEqual([['A Study in Scarlet', 'Arthur Conan Doyle', 'Audiobook'], ['A Study in Scarlet', 'Arthur Conan Doyle', 'Audiobook']])
    lib.learn(H(1), 0, { album: 'Tagged Album', tg: 1 })
    expect(lib.get(H(1)).files[0].m.album).toBe('Tagged Album')
    expect(lib.get(H(1)).files[1].m.album).toBe('A Study in Scarlet')
  })
  it('a note without md, a bad md or another plugin\'s note change nothing; md survives a reload', async () => {
    lib.upsert(H(1), { by: 'org.a.source', n: 'x', files: [{ p: 'Some Film (2001).mkv', l: 5e8 }] })
    const before = lib.get(H(1)).files[0].m.title
    lib.setAnnotation(H(1), 'org.b.other', { seen: 1 })
    lib.setAnnotation(H(1), 'org.c.bad', { md: { kind: 'movie', year: 'soon' } })
    expect(lib.get(H(1)).files[0].m.title).toBe(before)
    lib.setAnnotation(H(1), 'org.a.source', md())
    await lib.flush(); await reload()
    expect(lib.get(H(1)).files[0].m).toMatchObject({ title: 'Sintel', supplied: true })
  })
  it('applies to an item whose full file list is not loaded yet', async () => {
    await put({ v: 2, items: [{ h: H(1), by: 'org.a.source', n: 'x', files: [{ p: 'x.mkv', l: 5e8 }], pa: { 'org.a.source': md() } }], cols: [] })
    await reload()
    expect(lib.get(H(1)).files[0].m).toMatchObject({ title: 'Sintel', supplied: true })
  })
})

describe('library: plugin annotations', () => {
  it('records which plugin added an item and lists the ones never opened since', async () => {
    lib.upsert(H(1), { n: 'a', by: 'org.a.books' })
    lib.upsert(H(2), { n: 'b', by: 'org.a.books' })
    lib.upsert(H(3), { n: 'c' })
    // looking at an item's page (opening it from the plugin's button does that) is not using it: only
    // playing it, marking it watched, or files of it on the bridge's disk count
    lib.touch(H(2)); lib.get(H(2)).opened = lib.get(H(2)).added + 1000
    expect(lib.unopenedBy('org.a.books')).toEqual([H(1), H(2)])
    lib.get(H(1)).pos = { 0: [5, 10, 1] }
    expect(lib.unopenedBy('org.a.books')).toEqual([H(2)])
    lib.get(H(2)).w = { 0: 1 }
    expect(lib.unopenedBy('org.a.books')).toEqual([])
    delete lib.get(H(2)).w
    expect(lib.unopenedBy('org.a.books', h => h === H(2))).toEqual([]) // cached or kept on the bridge
    await put({ v: 2, items: [{ h: H(4), by: 'org.a.books' }, { h: H(5), by: 'Not An Id' }, { h: H(6), by: 5 }] })
    await reload()
    expect(lib.get(H(4)).by).toBe('org.a.books')
    expect(lib.get(H(5)).by).toBeUndefined()
    expect(lib.get(H(6)).by).toBeUndefined()
  })
  it('keeps one small note per plugin per item, saved and reloaded with the index', async () => {
    lib.upsert(H(1), { n: 'Book' })
    expect(lib.setAnnotation(H(1), 'org.a.books', { kind: 'book', author: 'X' })).toBe(true)
    expect(lib.setAnnotation(H(1), 'org.a.books', { kind: 'book', author: 'X' })).toBe(true) // no change
    expect(lib.setAnnotation(H(1), 'org.b.other', { seen: 1 })).toBe(true)
    expect(lib.annotatedBy('org.a.books')).toBe(1)
    await lib.flush()
    await reload()
    expect(lib.get(H(1)).pa).toEqual({ 'org.a.books': { kind: 'book', author: 'X' }, 'org.b.other': { seen: 1 } })
    expect((await indexDocs())[H(1)].pa).toEqual({ 'org.a.books': { kind: 'book', author: 'X' }, 'org.b.other': { seen: 1 } })
  })
  it('refuses notes that are not small objects or not from a plugin id, and unknown items', () => {
    lib.upsert(H(1), {})
    expect(lib.setAnnotation(H(2), 'org.a.b', {})).toBe(false)
    expect(lib.setAnnotation(H(1), 'Not An Id', {})).toBe(false)
    expect(lib.setAnnotation(H(1), 'org.a.b', [1])).toBe(false)
    expect(lib.setAnnotation(H(1), 'org.a.b', { x: 'y'.repeat(lib.ANNOTATION_MAX) })).toBe(false)
    for (let i = 0; i < 16; i++) expect(lib.setAnnotation(H(1), 'org.p.n' + i, { i })).toBe(true)
    expect(lib.setAnnotation(H(1), 'org.p.more', { i: 17 })).toBe(false)
    expect(lib.setAnnotation(H(1), 'org.p.n0', { i: 'replaced' })).toBe(true)
  })
  it('clears one plugin\'s notes and drops an emptied map', async () => {
    lib.upsert(H(1), {}); lib.upsert(H(2), {})
    lib.setAnnotation(H(1), 'org.a.b', { kind: 'x' })
    lib.setAnnotation(H(2), 'org.a.b', { kind: 'x' })
    lib.setAnnotation(H(2), 'org.c.d', { n: 1 })
    expect(lib.clearAnnotations('org.a.b')).toBe(2)
    expect(lib.get(H(1)).pa).toBeUndefined()
    expect(lib.get(H(2)).pa).toEqual({ 'org.c.d': { n: 1 } })
    expect(lib.setAnnotation(H(1), 'org.a.b', null)).toBe(true)
    await lib.flush()
    expect((await indexDocs())[H(1)].pa).toBeUndefined()
  })
  it('cleans notes arriving from elsewhere or from an old export', async () => {
    await put({ v: 2, items: [{ h: H(1), n: 'a', pa: { 'org.a.b': { kind: 'x' }, BAD: { a: 1 }, 'org.c.d': 'text', 'org.e.f': { big: 'z'.repeat(5000) } } }, { h: H(2), pa: [] }, { h: H(3), pa: { bad: 1 } }] })
    await reload()
    expect(lib.get(H(1)).pa).toEqual({ 'org.a.b': { kind: 'x' } })
    expect(lib.get(H(2)).pa).toBeUndefined()
    expect(lib.get(H(3)).pa).toBeUndefined()
    const many = {}
    for (let i = 0; i < 20; i++) many['org.p.n' + i] = { i }
    lib.applyRemote([{ h: H(4), u: 5, n: 'r', added: 1, opened: 1, pa: many }])
    expect(Object.keys(lib.get(H(4)).pa).length).toBe(16)
    lib.applyRemote([{ h: H(5), u: 5, n: 'r', added: 1, opened: 1, pa: 'junk' }])
    expect(lib.get(H(5)).pa).toBeUndefined()
  })
})

describe('library: audiobooks', () => {
  const files = [1, 2, 3].map(n => ({ p: `Jane Austen - Emma/Chapter ${n}.mp3`, l: 1 }))
  it('are told from music on load, with nothing new stored, whole list loaded or not', async () => {
    lib.upsert(H(1), { n: 'Emma', files: [{ p: 'Jane Austen - Emma/cover.txt', l: 1 }, ...files] })
    const want = [['chapter', 'Emma', 'Jane Austen'], ['chapter', 'Emma', 'Jane Austen'], ['chapter', 'Emma', 'Jane Austen']]
    const got = () => lib.get(H(1)).files.slice(1).map(f => [f.m.type, f.m.book, f.m.author])
    expect(got()).toEqual(want)
    expect(lib.get(H(1)).cls).toMatchObject({ kind: 'audiobook', detail: '3 chapters' })
    await lib.flush(); await lib.load()
    expect(lib.get(H(1)).partial).toBe(true)
    expect(got()).toEqual(want)
    expect(JSON.stringify((await indexDocs())[H(1)])).not.toMatch('chapter"')
  })
  it('a choice for every chapter is kept, and can be taken back', async () => {
    lib.upsert(H(1), { n: 'LP', files: [{ p: 'Band/LP/01 a.mp3', l: 1 }, { p: 'Band/LP/02 b.mp3', l: 1 }] })
    const refs = [{ h: H(1), i: 0 }, { h: H(1), i: 1 }, { h: H(1), i: 9 }, { h: H(404), i: 0 }]
    lib.setOverrides(refs, { type: 'chapter', title: 'Emma', author: 'Jane Austen', series: 'S', seriesIndex: 2, narrator: 'N', junk: 1 })
    expect(lib.get(H(1)).ov).toEqual({ 0: { type: 'chapter', title: 'Emma', author: 'Jane Austen', series: 'S', seriesIndex: 2, narrator: 'N' }, 1: expect.any(Object) })
    await lib.flush(); await lib.load()
    expect(lib.get(H(1)).files[1].m).toMatchObject({ type: 'chapter', book: 'Emma', author: 'Jane Austen', seriesIndex: 2 })
    lib.setOverrides(refs, null)
    expect(lib.get(H(1)).files.map(f => f.m.type)).toEqual(['track', 'track'])
  })
  it('a book said to be fine as is stays so after a reload; why it was doubted is never stored', async () => {
    lib.upsert(H(1), { n: 'x', files: [{ p: 'Audiobooks/A Tale/01.m4b', l: 1 }, { p: 'Audiobooks/A Tale/02.m4b', l: 1 }] })
    expect(lib.get(H(1)).files[0].m.unsure).toEqual(['no-author'])
    await lib.flush()
    expect(JSON.stringify((await indexDocs())[H(1)])).not.toMatch('unsure')
    lib.setOverrides([{ h: H(1), i: 0 }, { h: H(1), i: 1 }], { type: 'chapter' })
    await lib.flush(); await lib.load()
    expect(lib.get(H(1)).ov).toEqual({ 0: { type: 'chapter' }, 1: { type: 'chapter' } })
    expect(lib.get(H(1)).files.map(f => [f.m.unsure, f.m.asIs, f.m.book])).toEqual([[undefined, true, 'A Tale'], [undefined, true, 'A Tale']])
    expect(JSON.stringify((await indexDocs())[H(1)])).not.toMatch('unsure')
  })
  it('an author set on several books keeps what each file already said', async () => {
    lib.upsert(H(1), { n: 'x', files: [{ p: 'Some Saga Standalones/One/01.m4b', l: 1 }, { p: 'Some Saga Standalones/Two/01.m4b', l: 1 }] })
    lib.setOverrides([{ h: H(1), i: 1 }], { type: 'chapter', title: 'Second', narrator: 'N' })
    expect(lib.mergeOverrides([{ h: H(1), i: 0 }, { h: H(1), i: 1 }, { h: H(1), i: 7 }, { h: H(404), i: 0 }], { type: 'chapter', author: 'A Writer' })).toBe(1)
    expect(lib.get(H(1)).ov).toEqual({ 0: { type: 'chapter', author: 'A Writer' }, 1: { type: 'chapter', title: 'Second', narrator: 'N', author: 'A Writer' } })
    await lib.flush(); await lib.load()
    expect(lib.get(H(1)).files.map(f => [f.m.book, f.m.author])).toEqual([['One', 'A Writer'], ['Second', 'A Writer']])
    expect(lib.mergeOverrides([{ h: H(1), i: 0 }], { type: 'nonsense' })).toBe(0)
  })
  it('a field emptied in the editor stays empty after a reload', async () => {
    lib.upsert(H(1), { n: 'x', files: [{ p: 'Jane Austen - Saga 02 - Emma/01.m4b', l: 1 }] })
    expect(lib.get(H(1)).files[0].m.series).toBe('Saga')
    lib.setOverrides([{ h: H(1), i: 0 }], { type: 'chapter', title: '', author: 'Jane Austen', series: '', seriesIndex: '', narrator: '', year: '' })
    await lib.flush(); await lib.load()
    expect(lib.get(H(1)).ov[0]).toEqual({ type: 'chapter', author: 'Jane Austen', series: '', seriesIndex: '', narrator: '', year: '' })
    expect(lib.get(H(1)).files[0].m).toMatchObject({ book: 'Emma', author: 'Jane Austen' })
    expect(lib.get(H(1)).files[0].m.series).toBe(undefined)
  })
  it('a short last file is heard at its end, not from its start', () => {
    lib.upsert(H(1), { n: 'b', files })
    lib.setProgress(H(1), 0, 1, 45, { tail: 60 })
    expect(lib.get(H(1)).pos[0].slice(0, 2)).toEqual([1, 45])
    lib.setProgress(H(1), 0, 42, 45, { tail: 60 })
    expect(lib.get(H(1)).pos[0]).toBeUndefined()
  })
  it('chapter marks are kept with what tags taught, over a reload and in an export', async () => {
    const ch = [[0, 'One'], [60, 'Two']]
    lib.upsert(H(1), { n: 'b', files: [{ p: 'Emma.m4b', l: 5 }] })
    lib.learn(H(1), 0, { tg: 3, ch })
    await lib.flush()
    expect((await lib.snapshot()).items[0].files[0].x).toEqual({ tg: 3, ch })
    lib = await fresh()
    expect(lib.get(H(1)).files[0].x.ch).toEqual(ch)
  })
  it('chapter marks of a huge collection stop before its document is too large to sync', () => {
    const ch = Array.from({ length: 255 }, (_, i) => [i * 60, 'Ж'.repeat(80)])
    lib.upsert(H(1), { n: 'all of them', files: Array.from({ length: 12 }, (_, i) => ({ p: `Book ${i}.m4b`, l: 5 })) })
    for (let i = 0; i < 12; i++) lib.learn(H(1), i, { tg: 3, title: 'T' + i, ch })
    const xs = lib.get(H(1)).files.map(f => f.x)
    expect(xs[0].ch).toEqual(ch)
    expect([xs[11].ch, xs[11].title, xs[11].tg]).toEqual([undefined, 'T11', 3])
    expect(new TextEncoder().encode(JSON.stringify(xs)).length).toBeLessThan(200 * 1024)
    lib.learn(H(1), 0, { ch }) // read again: its own marks do not count against it
    expect(lib.get(H(1)).files[0].x.ch).toEqual(ch)
  })
  it('a file in the middle of a book is heard only at its very end', () => {
    lib.upsert(H(1), { n: 'b', files })
    lib.setProgress(H(1), 0, 3570, 3600, { tail: 2 })
    expect(lib.get(H(1)).pos[0].slice(0, 2)).toEqual([3570, 3600])
    lib.setProgress(H(1), 0, 3599, 3600, { tail: 2 })
    expect([lib.get(H(1)).pos[0], !!lib.get(H(1)).w[0]]).toEqual([undefined, true])
  })
  it('a long chapter is heard a minute from its end, not a tenth', () => {
    lib.upsert(H(1), { n: 'Emma', files: [{ p: 'Emma.m4b', l: 1 }] })
    lib.setProgress(H(1), 0, 36000, 39600) // an hour to go
    expect(lib.get(H(1)).pos[0][0]).toBe(36000)
    lib.setProgress(H(1), 0, 39550, 39600)
    expect([lib.get(H(1)).pos[0], lib.get(H(1)).w[0] > 0]).toEqual([undefined, true])
    lib.upsert(H(2), { n: 'Emma', files: [{ p: 'Emma.m4b', l: 1 }] })
    lib.setProgress(H(2), 0, 50, 100) // a short one: the usual nine tenths
    expect(lib.get(H(2)).w?.[0]).toBe(undefined)
    lib.setProgress(H(2), 0, 90, 100)
    expect(lib.get(H(2)).w[0]).toBeGreaterThan(0)
  })
})

/* ------------------------------------------------------ library files (backup) */

describe('snapshot and applyImport', () => {
  const PIC = 'data:image/jpeg;base64,/9j/AAAA'
  const PIC2 = 'data:image/png;base64,iVBORw0K'
  const noU = p => ({ ...p, items: p.items.map(e => { const r = { ...e }; delete r.u; return r }).sort((a, b) => a.h < b.h ? -1 : 1) })
  const seed = async () => {
    lib.upsert(H(1), { n: 'One', files: [{ p: 'One (2001)/one.mkv', l: 9 }, { p: 'One (2001)/x.srt', l: 1 }] })
    lib.setThumb(H(1), 0, PIC)
    lib.upsert(H(2), { n: 'Two', files: [{ p: 'two.mp3', l: 3 }] })
    lib.setWatched(H(2), 0, true)
    expect(await lib.flush()).toBe(true)
  }

  it('snapshots everything, some hashes, or without pictures', async () => {
    await seed()
    const all = await lib.snapshot()
    expect(all.v).toBe(2)
    expect(all.items.map(e => e.h).sort()).toEqual([H(1), H(2)])
    const one = all.items.find(e => e.h === H(1))
    expect(one.th).toBe(PIC); expect(one.files[0].th).toBe(PIC); expect(one.u).toBeGreaterThan(0)
    const some = await lib.snapshot({ only: [H(2)] })
    expect(some.items.map(e => e.h)).toEqual([H(2)])
    const bare = await lib.snapshot({ art: false })
    expect(bare.items.find(e => e.h === H(1)).th).toBeUndefined()
    expect(JSON.parse(await lib.exportJSON()).items).toHaveLength(2)
  })

  it('tells pictures, kinds, overrides and stamps', async () => {
    await seed()
    expect(lib.hasArt(H(1))).toBe(true)
    expect(lib.hasArt(H(2))).toBe(false)
    expect(lib.hasArt(H(9))).toBe(false)
    expect(lib.kindOf({ h: H(5), n: 'Film', files: [{ p: 'Film (1999)/film.mkv', l: 1e9, th: PIC }] })).toBe('movie')
    expect(lib.kindOf({ h: H(5), n: 'x' })).toBe('other')
    expect(lib.kindOf(null)).toBe('other')
    expect(lib.cleanOverride({ type: 'movie', title: 'T', bad: 1, year: {} })).toEqual({ type: 'movie', title: 'T' })
    expect(lib.cleanOverride({ type: 'chapter', series: '', title: '' })).toEqual({ type: 'chapter', series: '' })
    expect(lib.cleanOverride({ type: 'nope' })).toBe(null)
    expect(lib.cleanOverride({ type: 'track', artist: 'Ada Wren', album: 'Salt Roads', year: 2015, x: 1 })).toEqual({ type: 'track', artist: 'Ada Wren', album: 'Salt Roads', year: 2015 }) // an album's artist and name, set by hand
    expect(lib.cleanOverride(null)).toBe(null)
    expect(lib.stampOf(H(1))).toBe(lib.get(H(1)).u)
    lib.remove(H(2)); await lib.flush()
    expect(lib.stampOf(H(2))).toBeGreaterThan(0)
    expect(lib.stampOf(H(9))).toBeUndefined()
  })

  it('adds, updates, keeps or replaces pictures, removes with tombstones, sets collections, once', async () => {
    await seed()
    const stamped = []; lib.onStamp(id => stamped.push(id))
    const changes = vi.fn(); lib.onChange(changes)
    const progress = vi.fn()
    const res = await lib.applyImport({
      put: [
        { h: H(1), n: 'One renamed', added: 1, opened: 1, files: [{ p: 'One (2001)/one.mkv', l: 9 }, { p: 'One (2001)/x.srt', l: 1 }] },
        { h: H(3), n: 'Three', added: 1, opened: 1, th: PIC2, files: [{ p: 'three.mkv', l: 1, th: PIC2 }, { p: 'b.mkv', l: 1, tr: 0 }] },
        { h: 'bad' },
        { h: H(4), files: 'nope', n: { not: 'a string' } }
      ],
      remove: [H(2), H(8)],
      cols: [{ id: 'c' }]
    }, { onProgress: progress, chunk: 2 })
    expect(res.ok).toBe(true)
    expect([res.put, res.removed, res.skipped]).toEqual([3, 1, 1])
    expect(changes).toHaveBeenCalledTimes(1)
    expect(progress).toHaveBeenCalledWith(6, 6)
    expect(progress.mock.calls.length).toBeGreaterThan(1)
    expect(lib.get(H(1)).n).toBe('One renamed')
    expect(lib.hasArt(H(1))).toBe(true) // the entry carried no pictures: the stored ones stay
    expect(await lib.thumb(H(1) + ':0')).toBe(PIC)
    expect(await lib.thumb(H(3) + ':1')).toBe(PIC2)
    expect(lib.has(H(2))).toBe(false)
    expect(res.stamps.get(H(2))).toBe(lib.stampOf(H(2)))
    expect(res.stamps.get(H(1))).toBe(lib.get(H(1)).u)
    expect(stamped).toEqual(expect.arrayContaining([H(1), H(2), H(3), '_cols']))
    expect((await lib.snapshot()).cols).toEqual([{ id: 'c' }])
    await reload()
    expect(lib.get(H(3)).n).toBe('Three')
    expect(lib.has(H(2))).toBe(false)
    expect(lib.get(H(1)).th).toBeTruthy()
  })

  it('replaces pictures when the entry brings its own, and drops them with exactArt', async () => {
    await seed()
    const one = (await lib.snapshot({ only: [H(1)] })).items[0]
    await lib.applyImport({ put: [{ ...one, th: PIC2, files: one.files.map((f, i) => i ? f : { ...f, th: PIC2 }) }] })
    expect(await lib.thumb(H(1) + ':0')).toBe(PIC2)
    const bare = { ...one }; delete bare.th; bare.files = one.files.map(f => ({ p: f.p, l: f.l }))
    await lib.applyImport({ put: [bare] }, { exactArt: true })
    expect(lib.hasArt(H(1))).toBe(false)
    expect(await lib.thumb(H(1))).toBe(null)
  })

  it('does not let a file press "open as a torrent"; an undo puts the owner\u2019s own press back', async () => {
    await seed()
    const one = (await lib.snapshot({ only: [H(1)] })).items[0]
    await lib.applyImport({ put: [{ ...one, ot: 1 }] })
    expect(lib.get(H(1)).ot).toBeUndefined()
    lib.upsert(H(1), { ot: 1 })
    await lib.applyImport({ put: [one] })
    expect(lib.get(H(1)).ot).toBe(1)
    await lib.applyImport({ put: [{ ...one, ot: 1 }] }, { exactArt: true })
    expect(lib.get(H(1)).ot).toBe(1)
    await reload()
    expect(lib.get(H(1)).ot).toBe(1) // it is saved, and so synced
  })

  it('keeps the backed-up mark when the file list is the one already here', async () => {
    await seed()
    lib.markBackedUp(H(2)); await lib.flush()
    const two = (await lib.snapshot({ only: [H(2)] })).items[0]
    await lib.applyImport({ put: [two] })
    expect(lib.get(H(2)).fb).toBe(1)
    await lib.applyImport({ put: [{ ...two, files: [{ p: 'other.mp3', l: 1 }] }] })
    expect(lib.get(H(2)).fb).toBeUndefined()
  })

  it('is not ok when the detail tier refuses the pictures', async () => {
    await seed()
    const err = Object.assign(new Error('full'), { name: 'QuotaExceededError' })
    backend.putMany = async () => { throw err }
    const res = await lib.applyImport({ put: [{ h: H(5), n: 'Five', added: 1, opened: 1, th: PIC2 }] })
    expect(res.ok).toBe(false)
    expect(res.stamps.get(H(5))).toBe(lib.stampOf(H(5)))
    // without pictures nothing is refused
    const plain = await lib.applyImport({ put: [{ h: H(6), n: 'Six', added: 1, opened: 1 }] })
    expect(plain.ok).toBe(true)
  })

  it('refuses a read-only library', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    localStorage.setItem(MANIFEST, JSON.stringify({ v: 4, id: 'x', s: {} }))
    await reload()
    await expect(lib.applyImport({ put: [{ h: H(1) }] })).rejects.toMatchObject({ code: 'readonly' })
  })

  it('reports a failed save, and an undo batch puts the previous documents back', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    await seed()
    const before = await lib.snapshot({ only: [H(1), H(2)] })
    const docs = await indexDocs()
    localStorage.quota = [...localStorage.m].reduce((n, [k, v]) => n + k.length + v.length, 0) // nothing more fits
    const big = Array.from({ length: 30 }, (_, i) => ({ h: H(100 + i), n: 'big ' + i + Math.random().toString(36).repeat(20), added: 1, opened: 1 }))
    const res = await lib.applyImport({ put: [...big, { ...before.items[0], n: 'changed' }], remove: [H(2)] }, { retryMs: 1 })
    expect(res.ok).toBe(false)
    expect(await indexDocs()).toEqual(docs) // nothing on disk changed
    // the crash-safe commit needs room for new segments beside the old ones: room comes back (the
    // page reports "rollback also failed" when it does not)
    localStorage.quota = Infinity
    const undo = await lib.applyImport({ put: before.items, remove: big.map(e => e.h) }, { exactArt: true, retryMs: 1 })
    expect(undo.ok).toBe(true)
    const now = await indexDocs()
    const strip = d => { const r = { ...d }; delete r.u; return D.canon(r) }
    for (const h of [H(1), H(2)]) expect(strip(now[h])).toBe(strip(docs[h]))
    expect(lib.get(H(1)).n).toBe('One')
    expect(await lib.thumb(H(1) + ':0')).toBe(PIC)
  })

  it('works in the old single-blob mode', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const big = { v: 2, items: Array.from({ length: 40 }, (_, i) => ({ h: H(i + 1), n: 'torrent ' + i + ' ' + Math.random().toString(36).repeat(4), added: i, opened: i, files: [{ p: 'Movie ' + i + ' (2001)/m.mkv', l: 1e9 }] })), cols: [] }
    await put(big)
    localStorage.quota = localStorage.getItem(KEY).length + 500
    lib = await fresh()
    expect(lib.status().legacy).toBe(true)
    const res = await lib.applyImport({ put: [{ ...big.items[0], n: 'renamed' }] })
    expect(res.ok).toBe(true)
    localStorage.quota = Infinity
    await reload()
    expect(lib.get(H(1)).n).toBe('renamed')
  })

  it('round-trips: snapshot -> pack -> unpack -> plan(replace) -> applyImport into an empty library', async () => {
    const { pack, unpack } = await import('../js/libfile.js')
    const { plan, batchOf } = await import('../js/libplan.js')
    await seed()
    lib.setOverride(H(1), 0, { type: 'movie', title: 'Uno' })
    lib.setProgress(H(1), 0, 30, 1000)
    await lib.flush()
    const a = await lib.snapshot()
    const bytes = await pack(a, null)
    localStorage.m.clear(); backend = durable()
    await reload()
    expect(lib.all()).toEqual([])
    const file = await unpack(bytes, { migrate: lib.migrate, cleanOverride: lib.cleanOverride })
    const p = plan(await lib.snapshot({ art: false }), file.payload, { mode: 'replace', hasArt: lib.hasArt, kindOf: lib.kindOf })
    expect(p.adds).toHaveLength(2)
    const res = await lib.applyImport(batchOf(p))
    expect(res.ok).toBe(true)
    expect(noU(await lib.snapshot())).toEqual(noU(a))
  })
})

describe('derive: the same classification for entries that are not in the library', () => {
  it('fills m and cls from a plain entry and stores nothing', () => {
    const e = { h: H(77), n: 'Big Film (2020)', files: [{ p: 'Big Film (2020)/Big.Film.2020.1080p.mkv', l: 2e9 }, { p: 'Big Film (2020)/sample.mkv', l: 1e6 }] }
    lib.derive(e)
    expect(e.cls.kind).toBe('movie')
    expect(e.files[0].m.kind).toBe('video')
    expect(lib.has(H(77))).toBe(false)
    const none = { h: H(78) }
    lib.derive(none)
    expect(none.cls).toBeUndefined()
  })
})

describe('library: media uplift re-derives on load', () => {
  it('a stored entry takes the new rules with its places, watched marks and overrides intact; no reason is stored', async () => {
    const MB = 1024 ** 2
    const files = [1, 2, 3].map(n => ({ p: `Glass Hours 1926/Glass Hours part ${n}.avi`, l: 300 * MB }))
    lib.upsert(H(7), { n: 'Glass Hours 1926', files: [...files, { p: 'Night Harbor/Season 2/Night Harbor 201.mkv', l: 300 * MB }, { p: 'Night Harbor/Season 2/Night Harbor 202.mkv', l: 300 * MB }] })
    lib.setProgress(H(7), 1, 120, 1600)
    lib.setWatched(H(7), 0, true)
    lib.setOverride(H(7), 4, { type: 'episode', show: 'Night Harbor', season: 2, episode: 9 })
    await lib.flush()
    expect(JSON.stringify((await indexDocs())[H(7)])).not.toMatch(/unsure|"part"|stack/)
    await reload()
    const e = lib.get(H(7))
    expect(e.files.slice(0, 3).map(f => [f.m.type, f.m.title, f.m.year, f.m.part])).toEqual([1, 2, 3].map(n => ['movie', 'Glass Hours', 1926, n]))
    expect(e.files[3].m).toMatchObject({ type: 'episode', show: 'Night Harbor', season: 2, episode: 1 })
    expect(e.files[4].m).toMatchObject({ type: 'episode', episode: 9, override: true })
    expect(e.pos[1]).toEqual([120, 1600, expect.any(Number)])
    expect(e.w[0]).toEqual(expect.any(Number))
    expect(e.ov[4]).toEqual({ type: 'episode', show: 'Night Harbor', season: 2, episode: 9 })
    const c = build([e])
    expect(c.movies[0]).toMatchObject({ title: 'Glass Hours', year: 1926, unsure: ['parts'], watched: true })
    expect(c.movies[0].versions[0].parts).toHaveLength(3)
  })
})

describe('library: the source an item uses, and which pictures are covers', () => {
  const film = () => lib.upsert(H(1), { n: 'Pack', files: [{ p: 'First Light (1931).mkv', l: 2e9 }, { p: 'Second Light (1932).mkv', l: 2e9 }] })

  it('cleanOverride keeps a valid use, drops another, and alone it is { use } and nothing else', () => {
    expect(lib.cleanOverride({ type: 'movie', title: 'T', use: 'looked' })).toEqual({ type: 'movie', title: 'T', use: 'looked' })
    expect(lib.cleanOverride({ type: 'movie', use: 'x' })).toEqual({ type: 'movie' })
    expect(lib.cleanOverride({ use: 'own', title: 'ignored' })).toEqual({ use: 'own' })
    expect(lib.cleanOverride({ use: 'x' })).toBeNull()
    expect(lib.cleanOverride({ title: 'no type' })).toBeNull()
  })

  it('setSource sets and clears only use; a choice alone sets no type and settles no doubt', () => {
    film()
    lib.setSource([{ h: H(1), i: 0 }], 'looked')
    expect(lib.get(H(1)).ov).toEqual({ 0: { use: 'looked' } })
    const m = lib.get(H(1)).files[0].m
    expect(m).toMatchObject({ type: 'movie', title: 'First Light', use: 'looked' })
    expect(m.override).toBeUndefined()
    lib.setOverride(H(1), 1, { type: 'movie', title: 'Other', year: 1940 })
    lib.setSource([{ h: H(1), i: 1 }], 'own')
    expect(lib.get(H(1)).ov[1]).toEqual({ type: 'movie', title: 'Other', year: 1940, use: 'own' })
    lib.setSource([{ h: H(1), i: 1 }], null)
    expect(lib.get(H(1)).ov[1]).toEqual({ type: 'movie', title: 'Other', year: 1940 })
    lib.setSource([{ h: H(1), i: 0 }], 'bogus') // anything else forgets it: the emptied entry goes
    expect(lib.get(H(1)).ov[0]).toBeUndefined()
    lib.setSource([{ h: H(1), i: 9 }, { h: H(9), i: 0 }], 'own') // no such file, no such entry
    expect(Object.keys(lib.get(H(1)).ov)).toEqual(['1'])
  })

  it('an edit, a reset or fine as is keeps the source chosen before', () => {
    film()
    lib.setSource([{ h: H(1), i: 0 }], 'looked')
    lib.setOverride(H(1), 0, { type: 'movie', title: 'Renamed' })
    expect(lib.get(H(1)).ov[0]).toEqual({ type: 'movie', title: 'Renamed', use: 'looked' })
    lib.setOverride(H(1), 0, { type: 'movie' }) // fine as is
    expect(lib.get(H(1)).ov[0]).toEqual({ type: 'movie', use: 'looked' })
    lib.setOverride(H(1), 0, { type: 'movie', use: 'own' }) // a new choice with it wins
    expect(lib.get(H(1)).ov[0].use).toBe('own')
    lib.setOverride(H(1), 0, null) // reset
    expect(lib.get(H(1)).ov[0]).toEqual({ use: 'own' })
    expect(lib.get(H(1)).files[0].m.override).toBeUndefined()
  })

  it('a choice and fine as is on a book: still "as is"', () => {
    lib.upsert(H(2), { n: 'Emma', files: [{ p: 'Emma/01 - Chapter 1.mp3', l: 9e6 }, { p: 'Emma/02 - Chapter 2.mp3', l: 9e6 }] })
    const refs = [{ h: H(2), i: 0 }, { h: H(2), i: 1 }]
    lib.setOverrides(refs, { type: 'chapter' })
    lib.setSource(refs, 'looked')
    expect(lib.get(H(2)).files[0].m).toMatchObject({ type: 'chapter', asIs: true, use: 'looked' })
  })

  it('cleanOverride keeps a valid pick beside use, drops a malformed one; without a type { use?, pick? }', () => {
    expect(lib.cleanOverride({ pick: 'movie:tt0012345' })).toEqual({ pick: 'movie:tt0012345' })
    expect(lib.cleanOverride({ use: 'own', pick: 'show:tm12', title: 'ignored' })).toEqual({ use: 'own', pick: 'show:tm12' })
    expect(lib.cleanOverride({ type: 'movie', title: 'T', pick: 'movie:tt0012345' })).toEqual({ type: 'movie', title: 'T', pick: 'movie:tt0012345' })
    for (const bad of ['movie:tt../x', 'film:tt0012345', 'movie:' + 'a'.repeat(30), 5, { a: 1 }, '']) {
      expect(lib.cleanOverride({ pick: bad })).toBeNull()
      expect(lib.cleanOverride({ type: 'movie', pick: bad })).toEqual({ type: 'movie' })
    }
  })

  it('setPick sets and clears only pick; a pick alone sets no type and settles no doubt', () => {
    lib.upsert(H(1), { n: 'Pack', files: [{ p: 'Glass Hours part 1.avi', l: 3e8 }, { p: 'Glass Hours part 2.avi', l: 3e8 }] })
    const before = lib.get(H(1)).files[0].m.unsure
    lib.setPick([{ h: H(1), i: 0 }, { h: H(1), i: 1 }], 'movie:tt0012345')
    expect(lib.get(H(1)).ov).toEqual({ 0: { pick: 'movie:tt0012345' }, 1: { pick: 'movie:tt0012345' } })
    const m = lib.get(H(1)).files[0].m
    expect(m.pick).toBe('movie:tt0012345')
    expect(m.override).toBeUndefined()
    expect(m.unsure).toEqual(before)
    lib.setSource([{ h: H(1), i: 0 }], 'own')
    lib.setPick([{ h: H(1), i: 0 }], 'movie:tt0099999')
    expect(lib.get(H(1)).ov[0]).toEqual({ pick: 'movie:tt0099999', use: 'own' })
    lib.setPick([{ h: H(1), i: 0 }], null) // back to automatic: the choice of source stays
    expect(lib.get(H(1)).ov[0]).toEqual({ use: 'own' })
    lib.setPick([{ h: H(1), i: 1 }], 'bogus') // anything else forgets it: the emptied entry goes
    expect(lib.get(H(1)).ov[1]).toBeUndefined()
    lib.setPick([{ h: H(1), i: 9 }, { h: H(9), i: 0 }], 'movie:tt0012345') // no such file, no such entry
    expect(Object.keys(lib.get(H(1)).ov)).toEqual(['0'])
  })

  it('an edit, a reset, fine as is, a show\'s new name and a merged field keep the pick', () => {
    film()
    lib.setPick([{ h: H(1), i: 0 }], 'movie:tt0012345')
    lib.setOverride(H(1), 0, { type: 'movie', title: 'Renamed' })
    expect(lib.get(H(1)).ov[0]).toEqual({ type: 'movie', title: 'Renamed', pick: 'movie:tt0012345' })
    lib.setOverride(H(1), 0, { type: 'movie' }) // fine as is
    expect(lib.get(H(1)).ov[0]).toEqual({ type: 'movie', pick: 'movie:tt0012345' })
    lib.setOverride(H(1), 0, null) // reset
    expect(lib.get(H(1)).ov[0]).toEqual({ pick: 'movie:tt0012345' })
    lib.mergeOverrides([{ h: H(1), i: 0 }], { type: 'movie', year: 1931 })
    expect(lib.get(H(1)).ov[0]).toEqual({ type: 'movie', year: 1931, pick: 'movie:tt0012345' })
    lib.setShow([{ h: H(1), i: 1 }], 'Harbor')
    lib.setPick([{ h: H(1), i: 1 }], 'show:tm7')
    lib.setShow([{ h: H(1), i: 1 }], 'Night Harbor')
    expect(lib.get(H(1)).ov[1]).toEqual({ type: 'episode', show: 'Night Harbor', pick: 'show:tm7' })
    lib.setOverride(H(1), 0, { type: 'episode' })
    lib.setShow([{ h: H(1), i: 0 }], 'Harbor') // an episode already: its own keys stay, the pick with them
    expect(lib.get(H(1)).ov[0]).toEqual({ type: 'episode', show: 'Harbor', pick: 'movie:tt0012345' })
  })

  it('a pick and fine as is on a book: still "as is"', () => {
    lib.upsert(H(2), { n: 'Emma', files: [{ p: 'Emma/01 - Chapter 1.mp3', l: 9e6 }, { p: 'Emma/02 - Chapter 2.mp3', l: 9e6 }] })
    const refs = [{ h: H(2), i: 0 }, { h: H(2), i: 1 }]
    lib.setOverrides(refs, { type: 'chapter' })
    lib.setPick(refs, 'book:OL1W')
    lib.setSource(refs, 'looked')
    expect(lib.get(H(2)).files[0].m).toMatchObject({ type: 'chapter', asIs: true, use: 'looked', pick: 'book:OL1W' })
  })

  it('setThumb records which pictures are covers; a frame taken later is a frame', () => {
    film()
    lib.setThumb(H(1), 1, 'data:cover', { cover: true })
    lib.setThumb(H(1), 0, 'data:frame')
    expect(lib.isCover(H(1), 1)).toBe(true)
    expect(lib.isCover(H(1), 0)).toBe(false)
    expect(lib.isCover(H(9), 0)).toBe(false)
    lib.setThumb(H(1), 0, 'data:cover0', { cover: true })
    expect(lib.get(H(1)).tc).toEqual([0, 1])
    lib.setThumb(H(1), 1, 'data:frame1')
    expect(lib.get(H(1)).tc).toEqual([0])
    lib.setThumb(H(1), 0, 'data:frame0')
    expect(lib.get(H(1)).tc).toBeUndefined()
  })

  it('covers are kept across a reload, only for files with a picture, never stamped, synced or exported', async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(10_000)
    film()
    lib.setThumb(H(1), 0, 'data:image/jpeg;base64,AAAA')
    await lib.flush()
    const stamps = []; lib.onStamp((id, kind) => stamps.push([id, kind]))
    lib.setThumb(H(1), 1, 'data:image/jpeg;base64,BBBB', { cover: true })
    await lib.flush()
    expect(stamps).toEqual([]) // local to this browser
    const doc = (await indexDocs())[H(1)]
    expect(doc.tc).toEqual([1])
    expect(D.wire(doc).tc).toBeUndefined()
    expect((await lib.snapshot()).items[0].tc).toBeUndefined()
    await reload()
    expect(lib.isCover(H(1), 1)).toBe(true)
    expect(lib.isCover(H(1), 0)).toBe(false)
  })

  it('a stored cover mark for a file without a picture is dropped on load', async () => {
    lib.upsert(H(1), { n: 'x', files: [{ p: 'a.mkv', l: 1 }, { p: 'b.mkv', l: 1 }] })
    await lib.flush()
    // the stored document, changed in place: file 1 has a picture, file 0 has none
    const m = JSON.parse(localStorage.getItem(MANIFEST))
    for (const [bk, g] of Object.entries(m.s)) {
      const k = 'mote:db:s' + (+bk).toString(16) + '.' + g
      const seg = await decode(localStorage.getItem(k))
      if (!seg[H(1)]) continue
      seg[H(1)] = { ...seg[H(1)], t: [0, 1], tc: [0, 1, 1, 'x'] }
      localStorage.setItem(k, await encode(seg))
    }
    await reload()
    expect(lib.isCover(H(1), 1)).toBe(true)
    expect(lib.isCover(H(1), 0)).toBe(false)
    expect(lib.get(H(1)).tc).toEqual([1])
  })

  it('an index written before covers were recorded loads unchanged, and nothing is written again', async () => {
    lib.upsert(H(1), { n: 'x', files: [{ p: 'a.mkv', l: 1 }] })
    lib.setThumb(H(1), 0, 'data:image/jpeg;base64,AAAA')
    lib.setOverride(H(1), 0, { type: 'movie', title: 'A' })
    await lib.flush()
    const segments = () => new Map([...localStorage.m].filter(([k]) => k !== MANIFEST))
    const before = segments()
    await reload()
    expect(lib.isCover(H(1), 0)).toBe(false) // not known: taken for a frame
    expect(lib.get(H(1)).ov[0]).toEqual({ type: 'movie', title: 'A' })
    await lib.flush()
    expect(segments()).toEqual(before) // no segment written again
  })

  it('an index of edits and choices made before picks existed loads unchanged; a pick is kept over a reload and a snapshot', async () => {
    lib.upsert(H(1), { n: 'x', files: [{ p: 'a.mkv', l: 1 }, { p: 'b.mkv', l: 1 }] })
    lib.setOverride(H(1), 0, { type: 'movie', title: 'A', use: 'own' })
    await lib.flush()
    const segments = () => new Map([...localStorage.m].filter(([k]) => k !== MANIFEST))
    const before = segments()
    await reload()
    expect(lib.get(H(1)).ov).toEqual({ 0: { type: 'movie', title: 'A', use: 'own' } })
    await lib.flush()
    expect(segments()).toEqual(before) // no segment written again
    lib.setPick([{ h: H(1), i: 1 }], 'movie:tt0012345')
    await lib.flush()
    await reload()
    expect(lib.get(H(1)).ov[1]).toEqual({ pick: 'movie:tt0012345' })
    expect(lib.get(H(1)).files[1].m.pick).toBe('movie:tt0012345')
    const snap = await lib.snapshot({ art: false })
    expect(snap.items[0].ov[1]).toEqual({ pick: 'movie:tt0012345' })
  })

  it('pictures carried onto an imported replacement keep their cover marks', async () => {
    film()
    lib.setThumb(H(1), 0, 'data:image/jpeg;base64,AAAA', { cover: true })
    await lib.flush()
    const snap = await lib.snapshot({ art: false })
    await lib.applyImport({ put: snap.items })
    expect(lib.isCover(H(1), 0)).toBe(true)
  })

  it('an import never brings cover marks of its own, whatever it holds', async () => {
    film()
    await lib.flush()
    const snap = await lib.snapshot({ art: true })
    await lib.applyImport({ put: [{ ...snap.items[0], tc: true }] })
    await lib.flush() // a mark that is no list must not stop the save
    expect(lib.isCover(H(1), 0)).toBe(false)
    lib.setThumb(H(1), 0, 'data:image/jpeg;base64,AAAA')
    const withPic = await lib.snapshot({ art: true })
    await lib.applyImport({ put: [{ ...withPic.items[0], tc: [0] }] })
    expect(lib.isCover(H(1), 0)).toBe(false)
    await lib.importJSON(JSON.stringify({ v: 2, items: [{ ...withPic.items[0], tc: true }] }))
    await lib.flush()
    expect(lib.isCover(H(1), 0)).toBe(false)
  })

  it('an import undone puts its cover marks back with its pictures', async () => {
    film()
    lib.setThumb(H(1), 0, 'data:image/jpeg;base64,AAAA', { cover: true })
    lib.setThumb(H(1), 1, 'data:image/jpeg;base64,BBBB')
    await lib.flush()
    expect((await lib.snapshot({ only: [H(1)] })).items[0].tc).toBeUndefined() // a file's copy: never
    const before = await lib.snapshot({ only: [H(1)], art: true, local: true })
    expect(before.items[0].tc).toEqual([0])
    // the import replaced it with no pictures at all
    await lib.applyImport({ put: [{ ...before.items[0], th: undefined, files: before.items[0].files.map(f => ({ ...f, th: undefined })), tc: undefined }] }, { exactArt: true })
    expect(lib.isCover(H(1), 0)).toBe(false)
    await lib.applyImport({ put: [{ ...before.items[0], tc: [0, 0, 1.5, 7] }] }, { exactArt: true })
    expect(lib.isCover(H(1), 0)).toBe(true)
    expect(lib.isCover(H(1), 1)).toBe(false)
    expect(lib.get(H(1)).tc).toEqual([0])
  })

  it('a show\'s new name keeps each episode\'s own season and number, and the source chosen', () => {
    lib.upsert(H(3), { n: 'Harbor S01', files: [{ p: 'Harbor S01/Harbor - S01E01.mkv', l: 9e8 }, { p: 'Harbor S01/Harbor - S01E02.mkv', l: 9e8 }, { p: 'Harbor S01/extra.mkv', l: 9e8 }] })
    lib.setOverride(H(3), 0, { type: 'episode', show: 'Harbor', season: 2, episode: 5 })
    lib.setOverride(H(3), 2, { type: 'movie', title: 'Extra', year: 2001 })
    lib.setSource([{ h: H(3), i: 2 }], 'looked')
    lib.setShow([0, 1, 2, 9].map(i => ({ h: H(3), i })).concat({ h: H(9), i: 0 }), 'Night Harbor')
    const ov = lib.get(H(3)).ov
    expect(ov[0]).toEqual({ type: 'episode', show: 'Night Harbor', season: 2, episode: 5 })
    expect(ov[1]).toEqual({ type: 'episode', show: 'Night Harbor' })
    expect(ov[2]).toEqual({ type: 'episode', show: 'Night Harbor', use: 'looked' })
    expect(lib.get(H(3)).files[0].m).toMatchObject({ show: 'Night Harbor', season: 2, episode: 5 })
  })
  it('keeps that some trackers may be missing, and nothing else under that key', async () => {
    lib.upsert(H(4), { n: 'x', tp: 1 })
    const doc = lib.wireDoc(H(4))
    expect(doc.tp).toBe(1)
    await lib.applyImport({ put: [{ ...doc, h: H(5) }, { ...doc, h: H(6), tp: 'all' }] })
    expect(lib.get(H(5)).tp).toBe(1)
    expect(lib.get(H(6))).not.toHaveProperty('tp')
  })
})
