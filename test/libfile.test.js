import { describe, it, expect, vi, afterEach } from 'vitest'
import { LIMITS, PARTS, fileName, fileKind, select, countParts, pluginSection, choosePlugins, pack, packBackup, measure, unpack, clean, cleanPicture, errorText, LibFileError } from '../js/libfile.js'
import { migrate, cleanOverride } from '../js/library.js'
import { b64uEncode } from '../js/codec.js'
import { ZIP_LIMITS } from '../js/plugin-zip.js'
import { createPluginStore } from '../js/plugin-store.js'
import { memoryBackend } from '../js/detail.js'
import { MemStorage } from './storage.js'

const H = n => String(n).padStart(40, '0')
const JPEG = 'data:image/jpeg;base64,/9j/4AAQSkZJRg=='
const PNG = 'data:image/png;base64,iVBORw0KGgo='
const opts = { migrate, cleanOverride }
const te = new TextEncoder()
const bytesOf = v => te.encode(typeof v === 'string' ? v : JSON.stringify(v))

async function gzip (text) {
  const s = new Blob([te.encode(text)]).stream().pipeThrough(new CompressionStream('gzip'))
  return new Uint8Array(await new Response(s).arrayBuffer())
}
async function gunzip (bytes) {
  const s = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))
  return new TextDecoder().decode(await new Response(s).arrayBuffer())
}
const code = async p => { try { await p; return 'ok' } catch (err) { expect(err).toBeInstanceOf(LibFileError); return err.code } }

function fixture () {
  return {
    v: 2,
    items: [
      { h: H(1), n: 'Sintel', size: 10, tr: ['wss://t.example/a'], added: 1000, opened: 2000, u: 5000, pos: { 0: [10, 100, 3] }, w: { 1: 4 }, ov: { 0: { type: 'movie', title: 'Sintel' } }, th: JPEG, files: [{ p: 'a.mkv', l: 5, th: PNG }, { p: 'b.mkv', l: 5, tr: 0 }, { p: 'c.srt', l: 1, x: { tg: 1 } }] },
      { h: H(2), n: 'Plain', added: 1, opened: 1, u: 10 }
    ],
    cols: [{ id: 'c1', n: 'set' }]
  }
}
const ZIP = new Uint8Array([80, 75, 5, 6, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])
const hostRow = { id: 'io.example.p', rec: { id: 'io.example.p', name: 'P', version: '1.0.0', sha256: 'a'.repeat(64), bytes: ZIP.length, zip: ZIP, source: { kind: 'zip', name: 'p.zip' }, enabled: true, settings: { key: 'x' }, granted: { permissions: ['net'] }, manifest: {}, installed: 1, ended: null } }

describe('libfile names', () => {
  it('names files by the local date', () => {
    const d = new Date(2026, 11, 5)
    expect(fileName(d)).toBe('mote-library-2026-12-05.mote')
    expect(fileName(d, 'before-import')).toBe('mote-library-2026-12-05-before-import.mote')
  })
  it('tells file kinds by extension', () => {
    expect(fileKind('a.TORRENT')).toBe('torrent')
    expect(fileKind('p.v1.2.zip')).toBe('plugin')
    expect(fileKind('mote-library.json')).toBe('library')
    expect(fileKind('x.Mote')).toBe('library')
    expect(fileKind('README')).toBe(null)
    expect(fileKind('a.txt')).toBe(null)
    expect(fileKind(undefined)).toBe(null)
  })
  it('has a sentence for every code', () => {
    for (const c of ['too-large', 'not-library', 'damaged', 'newer', 'too-many', 'empty', 'unreadable']) expect(errorText(c)).toMatch(/^[A-Z].*\.$/)
    expect(errorText('what')).toBe(errorText('not-library'))
    expect(PARTS).toEqual(['progress', 'edits', 'marks', 'art', 'plugins'])
  })
})

describe('select', () => {
  it('removes exactly the fields of each part and leaves the input alone', () => {
    const p = fixture(); const before = JSON.stringify(p)
    const a = select(p, { progress: false })
    expect(a.items[0].pos).toBeUndefined(); expect(a.items[0].w).toBeUndefined(); expect(a.items[0].ov).toBeDefined(); expect(a.items[0].th).toBe(JPEG)
    const b = select(p, { edits: false })
    expect(b.items[0].ov).toBeUndefined(); expect(b.cols).toBeUndefined(); expect(b.items[0].pos).toBeDefined()
    const c = select(p, { art: false })
    expect(c.items[0].th).toBeUndefined()
    expect(c.items[0].files.map(f => [f.th, f.tr])).toEqual([[undefined, undefined], [undefined, undefined], [undefined, undefined]])
    expect(c.items[0].files[2].x).toEqual({ tg: 1 })
    expect(c.items[0].pos).toBeDefined()
    expect(select(p).items[0]).toEqual(p.items[0])
    expect(JSON.stringify(p)).toBe(before)
  })
})

describe('pack and unpack', () => {
  it('round-trips items, stamps, collections, plugins and meta', async () => {
    const plug = await pluginSection([hostRow], { settings: true })
    const bytes = await pack(fixture(), plug, { now: 1766200000000 })
    expect([bytes[0], bytes[1]]).toEqual([0x1f, 0x8b])
    const r = await unpack(bytes, opts)
    expect(r.payload.items.map(e => e.u)).toEqual([5000, 10])
    expect(r.payload.items[0].files[1].tr).toBe(0)
    expect(r.payload.items[0].th).toBe(JPEG)
    expect(r.payload.cols).toEqual([{ id: 'c1', n: 'set' }])
    expect(r.plugins[0].zip).toEqual(ZIP)
    expect(r.plugins[0].settings).toEqual({ key: 'x' })
    expect(r.meta).toEqual({ legacy: false, made: 1766200000000, parts: ['progress', 'edits', 'art', 'plugins'], f: 1, newer: false })
    expect(r.dropped).toEqual({ pictures: 0, trackers: 0, plugins: 0 })
  })

  it('keeps the backup before a replace importable: pictures go first, then it refuses', async () => {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
    let noise = ''
    for (let i = 0; i < 40000; i++) noise += chars[(i * 7919 + (i >> 3) * 104729) % 64 ^ (i % 13)] || 'A'
    const payload = { v: 2, items: [{ h: H(1), n: 'One', added: 1, opened: 1, th: 'data:image/png;base64,' + noise }], cols: [] }
    const whole = await pack(payload, null, { now: 1 })
    const bare = await pack(select(payload, { art: false }), null, { now: 1 })
    expect(whole.length).toBeGreaterThan(bare.length)
    expect(await packBackup(payload, null, { now: 1 })).toEqual({ bytes: whole, art: true })
    const between = { ...LIMITS, file: bare.length }
    expect(await packBackup(payload, null, { now: 1, limits: between })).toEqual({ bytes: bare, art: false })
    expect(await code(packBackup(payload, null, { now: 1, limits: { ...LIMITS, file: bare.length - 1 } }))).toBe('too-large')
  })

  it('claims only the parts present', async () => {
    const json = JSON.parse(await gunzip(await pack({ v: 2, items: [{ h: H(3), added: 1, opened: 1 }], cols: [] }, null)))
    expect(json.mote.parts).toEqual([])
    expect(json.plugins).toBeUndefined()
    expect(json.v).toBe(2)
  })

  it('keeps the promise to older pages: migrate of the new file equals migrate of its v2 core', async () => {
    const p = fixture()
    const json = JSON.parse(await gunzip(await pack(p, await pluginSection([hostRow]))))
    expect(migrate(json)).toEqual(migrate({ v: json.v, items: json.items, cols: json.cols }))
  })

  it('reads older files: a v1 array, a v2 export, BOM and whitespace, a gunzipped .mote', async () => {
    const v1 = await unpack(bytesOf([{ h: H(4).toUpperCase(), name: 'old', added: 5 }]), opts)
    expect(v1.payload.items[0].h).toBe(H(4))
    expect(v1.meta.legacy).toBe(true); expect(v1.meta.made).toBe(null)
    const v2 = await unpack(bytesOf(fixture()), opts)
    expect(v2.payload.items).toHaveLength(2)
    expect(v2.meta.parts).toEqual(['progress', 'edits', 'art'])
    const bom = await unpack(new Uint8Array([0xef, 0xbb, 0xbf, ...bytesOf('\n  \t\r' + JSON.stringify(fixture()))]), opts)
    expect(bom.payload.items).toHaveLength(2)
    const plain = await unpack(bytesOf(await gunzip(await pack(fixture(), null))), opts)
    expect(plain.meta.legacy).toBe(false)
  })

  it('refuses a damaged file', async () => {
    const bytes = await pack(fixture(), null)
    const flipped = bytes.slice(); flipped[Math.floor(bytes.length / 2)] ^= 0xff
    expect(await code(unpack(flipped, opts))).toBe('damaged')
    expect(await code(unpack(bytes.slice(0, bytes.length - 20), opts))).toBe('damaged')
    expect(await code(unpack(await gzip('not json at all'), opts))).toBe('damaged')
    expect(await code(unpack(await gzip('\xff'), opts))).toBe('damaged')
    expect(await code(unpack(new Uint8Array([0x1f, 0x8b, ...new Uint8Array([0xff, 0xfe, 0xfd])]), opts))).toBe('damaged')
    expect(await code(unpack(bytesOf('{"v":2,'), opts))).toBe('damaged')
    expect(await code(unpack(new Uint8Array([0x7b, 0xff, 0xfe]), opts))).toBe('damaged')
  })

  it('refuses what is not a library', async () => {
    for (const b of [bytesOf('d8:announce3:abc'), new Uint8Array([0x50, 0x4b, 3, 4]), bytesOf({ v: 2, mote: { kind: 'other' } }), bytesOf({ v: 2, mote: 'x' }), bytesOf({}), bytesOf('"text"'), new Uint8Array(0)]) {
      expect(await code(unpack(b, opts))).toBe('not-library')
    }
  })

  it('refuses a newer format and reads a newer revision', async () => {
    expect(await code(unpack(bytesOf({ v: 3 }), opts))).toBe('newer')
    const r = await unpack(await gzip(JSON.stringify({ v: 2, mote: { kind: 'library', f: 9, made: 'x', parts: ['progress', 'warp'] }, items: [{ h: H(5), added: 1, opened: 1, future: { a: 1 } }], extra: 1 })), opts)
    expect(r.meta).toMatchObject({ newer: true, f: 9, made: null, parts: ['progress'] })
    expect(r.payload.items[0].future).toEqual({ a: 1 })
  })

  it('refuses a file that is too large, before and while reading', async () => {
    const small = { ...LIMITS, file: 10 }
    expect(await code(unpack(new Uint8Array(11), { ...opts, limits: small }))).toBe('too-large')
    // a small gzip that inflates far past the limit stops early
    const bomb = await gzip(JSON.stringify({ v: 2, items: [{ h: H(1), n: 'x'.repeat(2_000_000) }] }))
    expect(bomb.length).toBeLessThan(10000)
    const t = performance.now()
    expect(await code(unpack(bomb, { ...opts, limits: { ...LIMITS, unpacked: 64 * 1024 } }))).toBe('too-large')
    expect(performance.now() - t).toBeLessThan(2000)
    expect(await code(unpack(bytesOf(fixture()), { ...opts, limits: { ...LIMITS, unpacked: 20 } }))).toBe('too-large')
  })

  it('refuses too many torrents', async () => {
    const items = [1, 2, 3].map(i => ({ h: H(i), added: 1, opened: 1 }))
    expect(await code(unpack(bytesOf({ v: 2, items }), { ...opts, limits: { ...LIMITS, items: 2 } }))).toBe('too-many')
    expect(await code(unpack(bytesOf(items), { ...opts, limits: { ...LIMITS, items: 2 } }))).toBe('too-many')
    expect((await unpack(bytesOf({ v: 2, items }), { ...opts, limits: { ...LIMITS, items: 3 } })).payload.items).toHaveLength(3)
  })

  it('refuses an empty file', async () => {
    expect(await code(unpack(bytesOf({ v: 2, items: [] }), opts))).toBe('empty')
    expect(await code(unpack(bytesOf([]), opts))).toBe('empty')
  })
})

describe('clean', () => {
  const run = (items, extra = {}) => clean({ items, cols: [], ...extra }, { cleanOverride })

  it('keeps only inline raster pictures, and their references with them', () => {
    const big = 'data:image/png;base64,' + 'A'.repeat(LIMITS.picture)
    const r = run([{ h: H(1), th: 'https://127.0.0.1:9/x.png', files: [{ p: 'a', l: 1, th: 'data:text/html;base64,PGI+' }, { p: 'b', l: 1, tr: 0 }, { p: 'c', l: 1, th: 'data:image/svg+xml;base64,PHN2Zz4=' }, { p: 'd', l: 1, th: big }, { p: 'e', l: 1, th: JPEG }, { p: 'f', l: 1, tr: 4 }, { p: 'g', l: 1, tr: 9 }, { p: 'h', l: 1, tr: 'x' }] }])
    const e = r.payload.items[0]
    expect(e.th).toBeUndefined()
    expect(e.files.map(f => f.th ?? f.tr ?? null)).toEqual([null, null, null, null, JPEG, 4, null, null])
    expect(r.dropped.pictures).toBe(4)
    for (const ok of [JPEG, PNG, 'data:image/webp;base64,UklGRg==', 'data:image/gif;base64,R0lGOD==']) expect(cleanPicture(ok)).toBe(ok)
    expect(cleanPicture(42)).toBe(null)
    expect(cleanPicture('data:image/png;base64,abc"),url(https://x')).toBe(null)
  })

  it('filters and caps trackers, cuts long names, keeps the newer duplicate', () => {
    const tr = ['udp://a:1', 'ftp://b', 'wss://' + 'x'.repeat(600), 7, 'udp://a:1', ...Array.from({ length: 60 }, (_, i) => 'https://t' + i + '.example/a')]
    const r = run([{ h: H(1), n: 'n'.repeat(2000), tr, u: 5 }, { h: H(1), n: 'older', u: 3 }, { h: H(2), tr: 'nope', u: 1 }, { h: H(3), n: 'first', u: 1 }, { h: H(3), n: 'second', u: 2 }])
    const [a, b, c] = r.payload.items
    expect(a.n).toHaveLength(LIMITS.name)
    expect(a.tr).toHaveLength(LIMITS.trackers)
    expect(a.tr[0]).toBe('udp://a:1')
    expect(b.tr).toEqual([])
    expect(c.n).toBe('second')
    expect(r.dropped.trackers).toBe(4 + 11)
  })

  it('chapter marks are the one list a file keeps, checked', () => {
    const r = run([{ h: H(1), files: [{ p: 'a.m4b', l: 1, x: { tg: 3, ch: [[0, 'One'], [60, 'Two'], ['x']] } }, { p: 'b.m4b', l: 1, x: { ch: 'no' } }] }])
    expect(r.payload.items[0].files.map(f => f.x)).toEqual([{ tg: 3, ch: [[0, 'One'], [60, 'Two']] }, {}])
  })
  it('reduces edits to the known keys and types', () => {
    const r = run([{ h: H(1), ov: { 0: { type: 'movie', title: 'T', evil: '<x>', year: { a: 1 } }, 1: { type: 'nope' }, x: { type: 'movie' } }, files: [{ p: 'a', l: 1, x: { title: 'a', bad: { deep: 1 } } }] }, { h: H(2), ov: { 0: null } }])
    expect(r.payload.items[0].ov).toEqual({ 0: { type: 'movie', title: 'T' } })
    expect(r.payload.items[0].files[0].x).toEqual({ title: 'a' })
    expect(r.payload.items[1].ov).toBeUndefined()
  })
  it('keeps a source chosen alone (use), and drops one that is not a choice', () => {
    const r = run([{ h: H(1), ov: { 0: { use: 'looked' }, 1: { use: 'x' }, 2: { type: 'movie', use: 'own' } }, files: [{ p: 'a', l: 1 }, { p: 'b', l: 1 }, { p: 'c', l: 1 }] }])
    expect(r.payload.items[0].ov).toEqual({ 0: { use: 'looked' }, 2: { type: 'movie', use: 'own' } })
    // a file without edits leaves it out with the rest of them
    const p = { v: 2, items: [{ h: H(1), ov: { 0: { use: 'looked' } }, files: [{ p: 'a', l: 1 }] }], cols: [] }
    expect(select(p, { edits: false }).items[0].ov).toBeUndefined()
  })
  it('keeps a pick alone or beside an edit, drops a malformed one; without edits it goes too', () => {
    const r = run([{ h: H(1), ov: { 0: { pick: 'show:tm7' }, 1: { pick: 'show:../x' }, 2: { type: 'movie', pick: 'movie:tt0012345', use: 'own' } }, files: [{ p: 'a', l: 1 }, { p: 'b', l: 1 }, { p: 'c', l: 1 }] }])
    expect(r.payload.items[0].ov).toEqual({ 0: { pick: 'show:tm7' }, 2: { type: 'movie', pick: 'movie:tt0012345', use: 'own' } })
    const p = { v: 2, items: [{ h: H(1), ov: { 0: { pick: 'show:tm7' } }, files: [{ p: 'a', l: 1 }] }], cols: [] }
    expect(select(p, { edits: false }).items[0].ov).toBeUndefined()
  })

  it('reads the names of left out keys as a stranger’s list', () => {
    const p = { id: 'io.example.a', name: 'A', version: '1.0.0', sha256: 'b'.repeat(64), bytes: 22, zip: b64uEncode(ZIP), source: {}, enabled: true }
    const left = v => run([{ h: H(1) }], { plugins: [{ ...p, left: v }] }).plugins[0].left
    expect(left(['k', 5, null, { a: 1 }, 'x'.repeat(65), 'j'])).toEqual(['k', 'j'])
    expect(left(Array.from({ length: 90 }, (_, i) => 'k' + i))).toHaveLength(16)
    expect(left('k')).toBe(undefined)
    expect(run([{ h: H(1) }], { plugins: [p] }).plugins[0]).not.toHaveProperty('left')
  })
  it('keeps plugin entries that are well formed, without extra keys', () => {
    const good = { id: 'io.example.a', name: 'A', version: '1.0.0', sha256: 'b'.repeat(64), bytes: 22, zip: b64uEncode(ZIP), source: { kind: 'zip', name: 'a.zip', evil: 1 }, enabled: true, settings: { k: 'v', n: 2, t: true, o: { x: 1 } }, granted: { permissions: ['net'] } }
    const huge = { ...good, id: 'io.example.huge', zip: 'A'.repeat(Math.ceil(ZIP_LIMITS.bytes * 4 / 3) + 8) }
    const r = run([{ h: H(1) }], {
      plugins: [good, { ...good }, huge, { ...good, id: 'Bad Id' }, { ...good, id: 'io.example.b', sha256: 'zz' }, { ...good, id: 'io.example.c', zip: 'not base64!' }, null, { ...good, id: 'io.example.d', name: '', version: 3, bytes: 'x', settings: null, source: null }]
    })
    expect(r.plugins.map(p => p.id)).toEqual(['io.example.a', 'io.example.huge', 'io.example.d'])
    const a = r.plugins[0]
    expect(a).not.toHaveProperty('granted')
    expect(a.source).toEqual({ kind: 'zip', name: 'a.zip' })
    expect(a.settings).toEqual({ k: 'v', n: 2, t: true })
    expect(a.zip).toEqual(ZIP)
    expect(r.plugins[1]).toMatchObject({ zip: null, error: expect.stringMatching(/larger than 2 MiB/) })
    expect(r.plugins[2]).toMatchObject({ name: 'io.example.d', version: '', source: {}, settings: {}, enabled: true })
    expect(r.dropped.plugins).toBe(5)
    const many = run([{ h: H(1) }], { plugins: Array.from({ length: 70 }, (_, i) => ({ ...good, id: 'io.example.p' + i })) })
    expect(many.plugins).toHaveLength(LIMITS.plugins)
    expect(many.dropped.plugins).toBe(6)
  })

  it('keeps collections that fit one synced document, and leaves out larger ones', () => {
    const fits = [{ id: 'c', n: 'x' }]
    expect(run([{ h: H(1) }], { cols: [...fits, 'not an object', null] }).payload.cols).toEqual(fits)
    const big = [{ id: 'c', n: 'x'.repeat(LIMITS.cols) }]
    expect(run([{ h: H(1) }], { cols: big }).payload.cols).toEqual([])
  })
})

describe('measure and pluginSection', () => {
  it('counts each part and sizes it close to the packed file', async () => {
    const plug = await pluginSection([hostRow], { settings: true })
    const p = fixture()
    const m = await measure(p, [hostRow])
    expect(m.settings.n).toBe(1)
    expect(m.torrents.n).toBe(2)
    expect(m.progress.n).toBe(2)
    expect(m.edits.n).toBe(2) // a collection is one too: it is in the file
    expect(m.art.n).toBe(2)
    expect(m.plugins.n).toBe(1)
    for (const k of Object.keys(m)) if (k !== 'keys') expect(m[k].bytes).toBeGreaterThan(0)
    const sum = Object.values(m).reduce((n, x) => n + x.bytes, 0)
    const packed = (await pack(p, plug)).length
    expect(Math.abs(sum - packed) / packed).toBeLessThan(0.6) // tiny fixture: gzip headers dominate
    const empty = await measure({ items: [{ h: H(1) }], cols: [] }, null)
    expect(empty.settings).toEqual({ n: 0, bytes: 0, unmarked: 0 })
    expect(empty.keys).toEqual({ n: 0, bytes: 0 })
    expect([empty.progress.n, empty.edits.n, empty.art.n, empty.plugins.n]).toEqual([0, 0, 0, 0])
    expect([empty.progress.bytes, empty.edits.bytes, empty.art.bytes, empty.plugins.bytes]).toEqual([0, 0, 0, 0])
    expect(countParts(null)).toEqual({ torrents: 0, progress: 0, edits: 0, art: 0 })
  })

  it('sizes a realistic library within 15% of the packed file', async () => {
    const items = Array.from({ length: 300 }, (_, i) => ({
      h: H(i + 1), n: 'Torrent number ' + i + ' ' + (i * 7919).toString(36), size: i * 1000, added: i, opened: i, u: i,
      pos: { 0: [i, 3000, i] }, w: i % 3 ? { 1: i } : undefined, ov: i % 5 ? undefined : { 0: { type: 'movie', title: 'T' + i } },
      th: 'data:image/jpeg;base64,' + b64uEncode(crypto.getRandomValues(new Uint8Array(300))).replace(/-/g, '+').replace(/_/g, '/'),
      files: [{ p: 'Show/S01E0' + (i % 9) + '.mkv', l: i * 10 }, { p: 'Show/info ' + i + '.nfo', l: 5 }]
    }))
    const p = { v: 2, items, cols: [] }
    const m = await measure(p, null)
    const sum = Object.values(m).reduce((n, x) => n + x.bytes, 0)
    const packed = (await pack(p, null)).length
    expect(Math.abs(sum - packed) / packed).toBeLessThan(0.15)
  })

  it('never writes what was granted or the manifest', async () => {
    const [p] = await pluginSection([hostRow])
    expect(Object.keys(p).sort()).toEqual(['bytes', 'enabled', 'id', 'name', 'sha256', 'source', 'version', 'zip'])
    expect(await pluginSection(null)).toEqual([])
    const [q] = await pluginSection([{ rec: { ...hostRow.rec, enabled: false, settings: undefined } }], { settings: true })
    expect(q.enabled).toBe(false); expect(q.settings).toEqual({})
  })

  it('writes settings only when their tick and the plugins’ are on, and sizes them apart', async () => {
    const bare = { ...hostRow, rec: { ...hostRow.rec, id: 'io.example.q', settings: {} } }
    const list = [hostRow, bare]
    expect(await choosePlugins(list, { plugins: true, settings: true })).toEqual(await pluginSection(list, { settings: true }))
    expect(await choosePlugins(list, { plugins: true, settings: false })).toEqual(await pluginSection(list))
    expect(await choosePlugins(list, { plugins: false, settings: true, keys: true })).toBe(null)
    expect(await choosePlugins(null, { plugins: true, settings: true })).toBe(null)
    const m = await measure(fixture(), list)
    expect([m.plugins.n, m.settings.n, m.settings.unmarked, m.keys.n]).toEqual([2, 1, 1, 0])
  })
})

describe('a plugin that came from a file, saved again', () => {
  it('names the repository as a claim, and not the file it came from', async () => {
    const from = source => pluginSection([{ rec: { ...hostRow.rec, source } }]).then(p => p[0].source)
    expect(await from({ kind: 'library', name: 'mine.mote', address: 'github.com/a/b' })).toEqual({ kind: 'library', address: 'github.com/a/b' })
    expect(await from({ kind: 'library', name: 'mine.mote' })).toEqual({ kind: 'library' })
    expect(await from({ kind: 'repo', address: 'github.com/a/b' })).toEqual({ kind: 'repo', address: 'github.com/a/b' })
    const again = await unpack(await pack(fixture(), [{ ...(await pluginSection([hostRow]))[0], source: { kind: 'library', address: 'github.com/a/b' } }]), opts)
    expect(again.plugins[0].source).toEqual({ kind: 'library', address: 'github.com/a/b' })
  })
})

describe('what a file may hold', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.resetModules() })
  it('never a pairing, a grant or a plugin’s own data; its settings only when ticked', async () => {
    const storage = new MemStorage()
    vi.stubGlobal('localStorage', storage)
    for (const k of ['mote:bridge', 'mote:pads', 'mote:pad']) storage.setItem(k, JSON.stringify({ x: 'MARK-' + k }))
    vi.resetModules()
    const lib = await import('../js/library.js')
    lib.configure({ backend: { ...memoryBackend(), durable: true } })
    await lib.load()
    await lib.applyImport({ put: [{ h: H(1), n: 'Sintel', u: 5 }] })
    const store = createPluginStore(null)
    await store.put({ ...hostRow.rec, granted: { permissions: ['MARK-grant'], hosts: ['MARK-host'] }, settings: { tone: 'MARK-settings', k: 'MARK-key' }, manifest: { contributes: { settings: [{ key: 'tone', label: 'tone', type: 'text' }, { key: 'k', type: 'text', secret: true }] } } })
    await store.kv('io.example.p').set('k', 'MARK-pdata')
    const list = (await store.list()).map(rec => ({ id: rec.id, rec }))
    const snap = await lib.snapshot()
    expect(snap.items).toHaveLength(1)
    const marks = async parts => (await gunzip(await pack(snap, await choosePlugins(list, parts)))).match(/MARK-[\w:]+/g)
    expect(await marks({ plugins: true, settings: false })).toBe(null)
    expect(await marks({ plugins: true, settings: true })).toEqual(['MARK-settings'])
    expect(await marks({ plugins: true, settings: true, keys: true })).toEqual(['MARK-settings', 'MARK-key'])
    expect(await marks({ plugins: true, settings: false, keys: true })).toEqual(['MARK-key'])
    expect(await marks({ plugins: false, settings: true, keys: true })).toBe(null)
    const m = await measure(snap, list)
    expect([m.settings.n, m.settings.unmarked, m.keys.n]).toEqual([1, 0, 1])
    // one marked field does not vouch for another that reads like a key
    const rec = list[0].rec
    const both = { contributes: { settings: [...rec.manifest.contributes.settings, { key: 'token', label: 'token', type: 'text' }] } }
    expect((await measure(snap, [{ rec: { ...rec, manifest: both } }])).settings.unmarked).toBe(1)
    // the file names the keys it left out, and only those that were typed in here
    const left = async (parts, settings = rec.settings) => (await choosePlugins([{ rec: { ...rec, settings } }], { plugins: true, ...parts }))[0].left
    expect(await left({})).toEqual(['k'])
    expect(await left({ settings: true })).toEqual(['k'])
    expect(await left({ keys: true })).toBe(undefined)
    expect(await left({}, { tone: 'x', k: '' })).toBe(undefined)
  })

  it('keeps the envelope earlier versions read, and opens a file they wrote', async () => {
    const out = await pack(fixture(), await choosePlugins([hostRow], { plugins: true, settings: false }))
    const j = JSON.parse(await gunzip(out))
    expect([j.v, j.mote.f]).toEqual([2, 1])
    expect(j.mote.parts).toEqual(PARTS.filter(p => p !== 'marks')) // none here: the file is as it always was
    expect((await unpack(out, opts)).plugins[0]).toMatchObject({ id: 'io.example.p', settings: {}, zip: ZIP })
    // as 0.10.0 writes one: the settings always inside each plugin
    const old = await gzip(JSON.stringify({ v: 2, mote: { kind: 'library', f: 1, made: 1, parts: PARTS }, ...fixture(), plugins: [{ id: 'io.example.p', name: 'P', version: '1.0.0', sha256: 'a'.repeat(64), bytes: ZIP.length, zip: b64uEncode(ZIP), source: { kind: 'zip', name: 'p.zip' }, enabled: true, settings: { key: 'x' } }] }))
    const r = await unpack(old, opts)
    expect(r.meta.newer).toBeFalsy()
    expect(r.payload.items).toHaveLength(2)
    expect(r.plugins[0]).toMatchObject({ settings: { key: 'x' }, source: { kind: 'zip', name: 'p.zip' } })
  })
})

describe('where books were left', () => {
  const book = { b: 'b'.repeat(40), i: 2, f: '', ti: 'The Paper Lighthouse', au: 'Ada Vell', pos: [300, 1000, 1700000000] }
  const payload = () => ({ ...fixture(), books: [book] })
  it('are progress: counted with it, and left out with it', async () => {
    expect(countParts(payload()).progress).toBe(countParts(fixture()).progress + 1)
    expect(select(payload(), { progress: false }).books).toBeUndefined()
    expect(select(payload(), { edits: false }).books).toEqual([book])
    expect((await measure(payload())).progress.bytes).toBeGreaterThan((await measure(fixture())).progress.bytes)
  })
  it('go into the file and come back checked; a file of them alone is a library', async () => {
    const back = await unpack(await pack(payload()), opts)
    expect(back.payload.books).toHaveLength(1); expect(back.payload.books[0]).toMatchObject({ b: book.b, i: 2, pos: book.pos })
    expect((await unpack(await pack({ items: [], books: [book] }), opts)).payload.books).toHaveLength(1)
    expect(await code(unpack(await pack({ items: [], books: [{ b: 'no', i: -1 }] }), opts))).toBe('empty')
    expect((await unpack(await pack(fixture()), opts)).payload).not.toHaveProperty('books')
  })
})

describe('marks in books', () => {
  const book = { b: 'b'.repeat(40), i: 2, f: '', ti: 'The Paper Lighthouse', au: 'Ada Vell' }
  const marks = [{ ...book, m: [['aaaaaaaa', 1, 5, 5, 1700000000, 'It was'], ['bbbbbbbb', 2, 9, 20, 1700000001, 'the lamp', 'mine']] }]
  it('are a part of their own, with a size, and left out when that is unticked', async () => {
    const p = { ...fixture(), marks }
    expect([countParts(p).marks, countParts(fixture()).marks, (await measure(p)).marks.n, (await measure(fixture())).marks]).toEqual([2, undefined, 2, undefined])
    expect([select(p, { marks: false }).marks, select(p, { progress: false, edits: false }).marks]).toEqual([undefined, marks])
    const back = await unpack(await pack(p), opts)
    expect([back.payload.marks, back.meta.parts.includes('marks'), back.meta.newer]).toEqual([marks, true, false])
    const without = await unpack(await pack(select(p, { marks: false })), opts)
    expect(['marks' in without.payload, without.meta.parts.includes('marks')]).toEqual([false, false])
  })
  it('a file with marks alone is a library file, and rubbish in it is left out', async () => {
    const only = await gzip(JSON.stringify({ v: 2, mote: { kind: 'library', f: 1, made: 1, parts: ['marks'] }, items: [], cols: [], marks: [...marks, { b: 'x', i: 1, m: [] }, null, { ...book, i: 3, m: 'no' }] }))
    expect((await unpack(only, opts)).payload.marks).toEqual(marks)
  })
})
