// Ebooks in a torrent's document: a key of their own, `tf`, which pages from before 0.12.0 keep without knowing it.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import * as lib from '../js/library.js'
import { kindOf, classifyTorrent } from '../js/infer.js'
import { canon } from '../js/docs.js'
import { MemStorage } from './storage.js'
import { oldPage } from './old-page.js'
import { memoryBackend } from '../js/detail.js'

const H = 'e'.repeat(40)
const files = [{ p: 'Quill/The Paper Lighthouse.epub', l: 900 }, { p: 'Quill/The Paper Lighthouse.mp3', l: 5000 }, { p: 'Quill/notes.txt', l: 10 }, { p: 'Quill/The Paper Lighthouse.azw3', l: 950 }]
const TF = [[0, files[0].p, 900], [3, files[3].p, 950]]
const start = async page => { page.configure({ backend: null }); await page.load() }
const doc = page => page.syncDocs().find(d => d.h === H)

beforeEach(() => vi.stubGlobal('localStorage', new MemStorage()))
afterEach(() => vi.unstubAllGlobals())

describe('the ebooks of a torrent', () => {
  it('are a kind of their own; plain text and PDF are what they were', () => {
    expect(['a.epub', 'a.MOBI', 'a.azw3', 'a.azw', 'a.fb2', 'a.cbz', 'a.txt', 'a.nfo', 'a.pdf', 'a.cbr'].map(kindOf)).toEqual([...Array(6).fill('ebook'), 'text', 'text', 'other', 'other'])
    expect(classifyTorrent(files.map(f => ({ ...f, m: { kind: kindOf(f.p) } }))).counts).toMatchObject({ ebook: 2, audio: 1, text: 1 })
  })
  it('stand in tf, never in mf, are counted in nm as before, and are there when the file list is not loaded', async () => {
    await start(lib)
    lib.upsert(H, { n: 'Quill', files: structuredClone(files) })
    const d = doc(lib)
    expect([d.tf, d.mf, d.nm]).toEqual([TF, [[1, files[1].p, 5000]], { ebook: 2, text: 1 }])
    const cls = lib.get(H).cls
    await lib.flush(); await start(lib)
    const e = lib.get(H)
    expect([e.partial, e.files[0].p, e.files[0].m.kind, e.files[2], 'tf' in e]).toEqual([true, files[0].p, 'ebook', undefined, false])
    expect([e.cls.kind, e.cls.counts]).toEqual([cls.kind, cls.counts])
    lib.touch(H); await lib.flush()
    expect(doc(lib).tf).toEqual(TF)
  })
  it('without one there is no tf', async () => {
    await start(lib)
    lib.upsert(H, { n: 'Quill', files: structuredClone(files.slice(1, 3)) })
    expect('tf' in doc(lib)).toBe(false)
  })
  it('a page from before 0.12.0 keeps tf when it saves the torrent', async () => {
    const old = oldPage('bridge-v0.10.2')
    try {
      await start(lib)
      lib.upsert(H, { n: 'Quill', files: structuredClone(files) })
      await lib.flush()
      const before = doc(lib)
      const page = await old.load('library.js')
      await start(page)
      page.setProgress(H, 1, 60, 600); page.touch(H); await page.flush()
      const after = doc(page)
      expect(after.pos[1][0]).toBe(60)
      expect(canon(after.tf)).toBe(canon(before.tf))
      await start(lib)
      expect(lib.get(H).files[3].m.kind).toBe('ebook')
    } finally { old.remove() }
  })
  it('the export has every file as before', async () => {
    await start(lib)
    lib.upsert(H, { n: 'Quill', files: structuredClone(files) })
    const snap = await lib.snapshot()
    expect(snap.items[0].files).toHaveLength(4)
    expect('tf' in snap.items[0]).toBe(false)
  })
})

describe('ebooks there is no room to list, where no file lists are kept', () => {
  const full = () => lib.setPref('full', 1000)
  const add = () => lib.upsert(H, { n: 'Quill', files: structuredClone(files) })
  const reload = async () => { await lib.flush(); await start(lib) }
  it('are counted after a reload, and nothing else is taken out of storage', async () => {
    await start(lib); full(); add()
    lib.setProgress(H, 1, 60, 600); lib.touch(H)
    await reload()
    expect([lib.unshownBooks(), lib.get(H).nm.ebook, lib.get(H).pos[1][0], 'tf' in doc(lib)]).toEqual([2, 2, 60, false])
    add() // the torrent was opened: its files are known again
    expect(lib.unshownBooks()).toBe(0)
  })
  it('are none where they had room, or where the file lists are kept', async () => {
    await start(lib); add(); await reload()
    expect(lib.unshownBooks()).toBe(0)
    const backend = { ...memoryBackend(), durable: true }
    const open = async () => { lib.configure({ backend }); await lib.load() }
    vi.stubGlobal('localStorage', new MemStorage())
    await open(); full(); add(); await lib.flush(); await open()
    expect([lib.unshownBooks(), 'tf' in doc(lib)]).toEqual([0, false])
  })
})

describe('a book to read in the library', () => {
  const T = 'Mara Vell - The Salt Road'
  const song = { p: `${T}/01 - Chapter 1.mp3`, l: 2e7 }
  const both = [song, { p: `${T}/02 - Chapter 2.mp3`, l: 2e7 }, { p: `${T}/${T}.epub`, l: 9e5 }, { p: `${T}/note.nfo`, l: 9 }, { p: `${T}/03 - Chapter 3.mp3`, l: 2e7 }]
  const add = (list = both, h = H) => lib.upsert(h, { n: T, files: structuredClone(list) })
  // an index as a page before 0.12.0 left it: no tf, its file lists beside it
  const aged = async (old, list, h = H) => {
    const page = await old.load('library.js')
    page.configure({ backend: shared() }); await page.load()
    page.upsert(h, { n: T, files: structuredClone(list) })
    page.setProgress(h, 0, 90, 600)
    await page.flush()
    return page
  }
  let idb = null
  const shared = () => (idb ??= { ...memoryBackend(), durable: true })
  const open = async () => { lib.configure({ backend: shared() }); await lib.load() }
  beforeEach(() => { idb = null })

  it('is an ebook beside the audiobook, whose files and words stay what they were', async () => {
    await start(lib); add()
    const e = lib.get(H)
    expect(e.files.map(f => f.m.type)).toEqual(['chapter', 'chapter', 'ebook', 'other', 'chapter'])
    expect(e.files[2].m).toMatchObject({ bookId: e.files[0].m.bookId, how: 'same-torrent' })
    const was = e.files.slice(0, 2).map(f => canon(f.m)); const cls = e.cls
    add([...both.slice(0, 2), ...both.slice(3)])
    expect(lib.get(H).files.slice(0, 2).map(f => canon(f.m))).toEqual(was)
    expect(lib.get(H).cls.kind).toBe(cls.kind)
    add([both[2]])
    expect(lib.get(H).cls).toMatchObject({ kind: 'ebook', detail: '' })
  })
  it('an old library is looked through once: its audiobooks, places and stamps stay, nothing is looked at twice', async () => {
    const old = oldPage('bridge-v0.10.2')
    try {
      const B = 'b'.repeat(40); const C = 'c'.repeat(40)
      await aged(old, both)
      await aged(old, [song, { p: `${T}/extra.bin`, l: 9 }], B)
      await aged(old, [{ p: 'Ina Holt - Cold Sand.pdf', l: 9e5 }], C)
      await open()
      const before = new Map(lib.syncDocs().map(d => [d.h, d]))
      expect(before.get(H).tf).toBeUndefined()
      const r = await lib.lookForTexts()
      expect([r.found.sort(), r.none]).toEqual([[C, H].sort(), [B]])
      await lib.flush()
      expect(lib.get(C).files[0].m).toMatchObject({ type: 'ebook', book: 'Cold Sand', author: 'Ina Holt' })
      expect(lib.get(H).pos[0][0]).toBe(90)
      for (const d of lib.syncDocs()) {
        const { tf, u, ...rest } = d; const { u: was, ...had } = before.get(d.h)
        delete rest.nm; delete had.nm // the page from before counted an ebook as some other file
        expect(rest).toEqual(had)
        expect([!!tf, u - was]).toEqual(d.h === B ? [false, 0] : [true, 1])
      }
      expect(await lib.lookForTexts(new Set(r.none))).toEqual({ found: [], none: [] })
      await open()
      expect(lib.unlookedTexts()).toEqual([B])
    } finally { old.remove() }
  })
  it('what was said of it by hand outlives a page from before, and its edits stay off the recording', async () => {
    const old = oldPage('bridge-v0.10.2')
    try {
      await start(lib); add()
      const refs = [0, 1, 2].map(i => ({ h: H, i }))
      lib.setOverrides(refs, { type: 'chapter', title: 'Salt', author: 'Mara Vell', narrator: 'Odo Brant' })
      expect(lib.get(H).ov).toMatchObject({ 0: { type: 'chapter', narrator: 'Odo Brant' }, 2: { type: 'ebook', title: 'Salt' } })
      expect('narrator' in lib.get(H).ov[2]).toBe(false)
      lib.setOverrides([refs[2]], { type: 'ebook', apart: 1 })
      expect(lib.get(H).files[2].m.bookId).toMatch(/~text$/)
      await lib.flush()
      const page = await old.load('library.js')
      await start(page); page.touch(H); page.setProgress(H, 0, 70, 600); await page.flush()
      await start(lib)
      expect(lib.get(H).ov[2]).toEqual({ type: 'ebook', apart: 1 })
      // a new author for the book reaches it and leaves it apart; "it is music" passes it by; reset undoes it all
      lib.mergeOverrides(refs, { type: 'chapter', author: 'M. Vell' })
      expect(lib.get(H).ov[2]).toMatchObject({ type: 'ebook', apart: 1, author: 'M. Vell' })
      lib.setOverrides(refs, { type: 'track', artist: 'x' })
      expect([lib.get(H).ov[0].type, lib.get(H).ov[2].type]).toEqual(['track', 'ebook'])
      lib.setOverrides(refs, { type: 'ebook', title: 'No' })
      expect(lib.get(H).ov[0].type).toBe('track')
      lib.setOverrides(refs, null)
      expect([Object.keys(lib.get(H).ov ?? {}), lib.get(H).files[2].m.how]).toEqual([[], 'same-torrent'])
    } finally { old.remove() }
  })
  it('a pack of 5,000 stays under what a bridge takes, and every book is there once its list is read', async () => {
    await open()
    const list = Array.from({ length: 5000 }, (_, i) => ({ p: `A pack of many books/Writer ${i % 90}/A rather long title of a made-up book, number ${i}.epub`, l: 9e5 }))
    lib.upsert(H, { n: 'pack', files: list })
    lib.learn(H, 0, { title: 'Cold Sand', artist: 'Ina Holt', lang: 'en', tg: 2 })
    await lib.flush()
    const d = doc(lib)
    expect(new TextEncoder().encode(JSON.stringify(d)).length).toBeLessThan(256 * 1024)
    expect(d.tf.length).toBeGreaterThan(300)
    await open()
    expect(lib.get(H).files[0].m).toMatchObject({ book: 'Cold Sand', author: 'Ina Holt' })
    expect(lib.unlookedTexts()).toEqual([H])
    await lib.lookForTexts()
    expect(lib.get(H).files.filter(f => f?.m.type === 'ebook')).toHaveLength(5000)
  })
  it('search finds it by its words, its form and how far it is read', async () => {
    await start(lib); add(); add([{ p: 'Ina Holt - Cold Sand.epub', l: 9e5 }], 'b'.repeat(40))
    const find = (q, ctx) => lib.search(q, ctx).hits.filter(x => x.i != null).map(x => x.h[0] + x.i)
    expect(find('kind:ebook').sort()).toEqual(['b0', 'e2'])
    expect(find('kind:audiobook').sort()).toEqual(['e0', 'e1', 'e4'])
    expect(find('kind:book').sort()).toEqual(['b0', 'e0', 'e1', 'e2', 'e4'])
    expect(find('has:read').sort()).toEqual(['b0', 'e2'])
    expect(find('has:listen has:read', { forms: h => h[0] === 'e' ? ['read', 'listen'] : ['read'] }).sort()).toEqual(['e0', 'e1', 'e2', 'e4'])
    expect(find('author:holt')).toEqual(['b0'])
    const read = h => h[0] === 'b' ? 'progress' : 'unwatched'
    expect(find('is:progress', { read })).toEqual(['b0'])
    expect(find('kind:ebook is:unwatched', { read })).toEqual(['e2'])
  })
})
