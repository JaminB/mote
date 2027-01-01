// Ebooks in a torrent's document: a key of their own, `tf`, which pages from before 0.12.0 keep without knowing it.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import * as lib from '../js/library.js'
import { kindOf, classifyTorrent } from '../js/infer.js'
import { canon } from '../js/docs.js'
import { MemStorage } from './storage.js'
import { oldPage } from './old-page.js'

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
