// Playlists in the library: stored, synced, exported, and never why a library cannot be saved.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import './intl.js'
import { memoryBackend } from '../js/detail.js'
import { decode, encode, MANIFEST, ROOM } from '../js/db.js'
import { PLAYLIST_LIMITS as L, PLAYLIST_TEXT, refuse, cleanPlaylist, docBytes, makePlaylist } from '../js/playlists.js'
import { TOMB_MS } from '../js/docs.js'
import { pack, unpack, select, countParts, measure, LIMITS } from '../js/libfile.js'
import { plan, batchOf, touchedHashes, undoOf, undoBatch, previewModel, resultModel, fits } from '../js/libplan.js'
import { MemStorage } from './storage.js'

const H = n => String(n).padStart(40, '0')
const P = c => '_pl' + c.repeat(12)
const song = (n, i = 0) => ({ h: H(n), i, title: 'Song ' + n, artist: 'Band' })
const remote = (id, u, songs = [song(1)], n = 'theirs') => ({ ...makePlaylist({ id, name: n, songs, now: u }).doc })
let lib
const fresh = async () => {
  vi.resetModules()
  const mod = await import('../js/library.js')
  mod.configure({ backend: { ...memoryBackend(), durable: true } })
  await mod.load()
  return mod
}
beforeEach(async () => { vi.stubGlobal('localStorage', new MemStorage()); lib = await fresh() })
const realSetTimeout = globalThis.setTimeout
const pending = new Set()
globalThis.setTimeout = (fn, ms, ...rest) => { const id = realSetTimeout(() => { pending.delete(id); fn(...rest) }, ms); pending.add(id); return id }
afterEach(() => { for (const id of pending) clearTimeout(id); pending.clear(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

const used = () => [...localStorage.m.values()].reduce((n, v) => n + v.length, 0)
async function onDisk () {
  const m = JSON.parse(localStorage.getItem(MANIFEST))
  const out = {}
  for (const [b, g] of Object.entries(m.s)) Object.assign(out, await decode(localStorage.getItem('mote:db:s' + (+b).toString(16) + '.' + g)))
  return out
}
// repeatable "random" data: hashes that do not pack, titles made of words
let seed = 1
const rnd = n => { seed = Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x9e3779b9 >>> 0; return ((seed ^ (seed >>> 13)) >>> 0) % n }
const hex = () => Array.from({ length: 40 }, () => rnd(16).toString(16)).join('')
const syl = ['ka', 'lo', 'mi', 'ren', 'dor', 'sul', 'ta', 'vee', 'non', 'bri', 'gar', 'el', 'osh', 'pim', 'wen', 'zu', 'fal', 'chi', 'mor', 'est']
const word = () => Array.from({ length: 1 + rnd(3) }, () => syl[rnd(syl.length)]).join('')
const words = n => Array.from({ length: n }, word).join(' ')

describe('playlists in the library', () => {
  it('are made, changed, saved, loaded and deleted', async () => {
    const changes = vi.fn(); lib.onChange(changes)
    const stamped = []; lib.onStamp((id, kind) => stamped.push([id, kind]))
    const { ok, id } = await lib.createPlaylist('Kitchen', [song(1), song(2)])
    expect(ok).toBe(true)
    expect((await lib.addToPlaylist(id, [song(3)])).ok).toBe(true)
    expect((await lib.moveInPlaylist(id, { at: 2, h: H(3), i: 0 }, 0)).ok).toBe(true)
    expect((await lib.removeFromPlaylist(id, [{ at: 1, h: H(1), i: 0 }])).ok).toBe(true)
    expect((await lib.setPlaylistName(id, 'Garden')).ok).toBe(true)
    expect(changes).toHaveBeenCalledTimes(5)
    await lib.flush()
    expect(stamped).toEqual([[id, 'normal']])
    lib = await fresh()
    expect(lib.playlist(id)).toMatchObject({ id, name: 'Garden', songs: [song(3), song(2)] })
    expect(lib.playlists()).toMatchObject([{ id, name: 'Garden', songs: 2 }])
    expect([lib.inPlaylist(id, H(3), 0), lib.inPlaylist(id, H(1), 0), lib.inPlaylist(P('z'), H(1), 0)]).toEqual([true, false, false])
    expect(lib.playlistState()).toEqual({ kept: true, waiting: 0 })
    const u = lib.stampOf(id)
    expect((await lib.deletePlaylist(id)).ok).toBe(true)
    await lib.flush()
    expect(lib.syncDocs()).toEqual([{ h: id, u: expect.any(Number), x: 1 }])
    expect(lib.stampOf(id)).toBeGreaterThan(u)
    expect(lib.playlist(id)).toBeNull()
    expect(await lib.deletePlaylist(id)).toEqual(refuse('gone'))
    expect(await lib.addToPlaylist(id, [song(1)])).toEqual(refuse('gone'))
    lib = await fresh()
    expect(lib.playlists()).toEqual([])
  })

  it('lists the one changed last first; a change that changes nothing does not stamp', async () => {
    lib.applyRemote([remote(P('a'), 10), remote(P('b'), 30), remote(P('c'), 20), remote(P('d'), 20)])
    expect(lib.playlists().map(l => l.id)).toEqual([P('b'), P('c'), P('d'), P('a')])
    const stamped = vi.fn(); lib.onStamp(stamped)
    await lib.setPlaylistName(P('a'), 'theirs')
    await lib.flush()
    expect(stamped).not.toHaveBeenCalled()
  })

  it('refuse past 200 lists, and in a library that is not saved', async () => {
    lib.applyRemote(Array.from({ length: L.lists }, (_, i) => remote('_pl' + 'aaaaaaaaaa' + String.fromCharCode(97 + Math.floor(i / 26), 97 + i % 26), 5)))
    expect(await lib.createPlaylist('one more')).toEqual(refuse('lists'))
    expect((await lib.addToPlaylist(lib.playlists()[0].id, [song(2)])).ok).toBe(true)
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    localStorage.m.clear()
    localStorage.setItem(MANIFEST, JSON.stringify({ v: 4, id: 'x', s: {} }))
    lib = await fresh()
    expect(await lib.createPlaylist('x')).toEqual(refuse('readonly'))
    expect(await lib.deletePlaylist(P('a'))).toEqual(refuse('readonly'))
  })

  it('refuse in the old single-blob mode, where lists that arrive are only in memory', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const KEY = 'mote:library:v1'
    const items = Array.from({ length: 40 }, (_, i) => ({ h: H(i + 1), n: 'torrent ' + words(8), added: i, opened: i, files: [{ p: words(4) + '.mkv', l: 1e9 }] }))
    localStorage.setItem(KEY, (await encode({ v: 2, items, cols: [] })).slice(1))
    localStorage.quota = localStorage.getItem(KEY).length + 500
    lib = await fresh()
    expect(lib.status().legacy).toBe(true)
    expect(await lib.createPlaylist('x')).toEqual(refuse('legacy'))
    expect(await lib.deletePlaylist(P('a'))).toEqual(refuse('legacy'))
    lib.applyRemote([remote(P('a'), 5)])
    expect(lib.playlistState()).toEqual({ kept: false, waiting: 1 })
    expect(await lib.flush()).toBe(true)
    expect(await decode('z' + localStorage.getItem(KEY))).not.toHaveProperty('lists')
  })

  it('from the bridge: cleaned, the newer stamp wins, a deleted one stays deleted', async () => {
    lib.applyRemote([{ ...remote(P('a'), 10), n: 'x'.repeat(500), junk: 1 }, { h: P('b'), u: 5, e: 'no' }])
    expect(lib.syncDocs().find(d => d.h === P('a'))).toEqual({ ...remote(P('a'), 10), n: 'x'.repeat(80) })
    expect(lib.playlist(P('b'))).toMatchObject({ name: 'playlist', songs: [] })
    expect(lib.applyRemote([{ ...remote(P('a'), 10), n: 'x'.repeat(500), junk: 1 }], new Map([[P('a'), 10]])).applied).toEqual([]) // the same again: nothing to do
    expect(lib.applyRemote([remote(P('a'), 9, [], 'older')]).applied).toEqual([])
    lib.applyRemote([remote(P('a'), 11, [song(4)], 'newer')])
    expect(lib.playlist(P('a'))).toMatchObject({ name: 'newer', changed: 11, songs: [song(4)] })
    const now = Date.now()
    lib.applyRemote([{ h: P('a'), u: now, x: 1 }])
    expect(lib.playlist(P('a'))).toBeNull()
    lib.applyRemote([remote(P('a'), 12)])
    expect(lib.playlist(P('a'))).toBeNull()
    await lib.flush(); lib = await fresh()
    expect(lib.playlists().map(l => l.id)).toEqual([P('b')])
    // the tombstone goes after its time, like a torrent's
    vi.spyOn(Date, 'now').mockReturnValue(now + TOMB_MS + 1000)
    await lib.flush()
    expect(lib.stampOf(P('a'))).toBeUndefined()
  })

  it('a list that changes while its room is measured: the change is made on the newer one', async () => {
    lib.applyRemote([remote(P('a'), 10)])
    const adding = lib.addToPlaylist(P('a'), [song(9)])
    await Promise.resolve()
    lib.applyRemote([remote(P('a'), 20, [song(5), song(6)])])
    expect((await adding).ok).toBe(true)
    expect(lib.playlist(P('a')).songs).toEqual([song(5), song(6), song(9)])
  })

  it('go into a file under edits and come back by id, the newer copy winning', async () => {
    const { id } = await lib.createPlaylist('Kitchen', [song(1)])
    lib.upsert(H(1), { n: 'One' })
    await lib.flush()
    const snap = await lib.snapshot()
    expect(select(snap, { edits: false })).not.toHaveProperty('lists')
    expect(countParts(snap).lists).toBe(1)
    expect((await measure(snap, [])).edits).toMatchObject({ n: 1, bytes: expect.any(Number) })
    const open = async bytes => unpack(bytes, { migrate: lib.migrate, cleanOverride: lib.cleanOverride })
    const file = await open(await pack(snap, null))
    expect(file.meta.parts).toEqual(['edits'])
    expect(file.payload.lists).toEqual(snap.lists)
    const go = async (payload, mode) => {
      const p = plan(await lib.snapshot({ art: false }), payload, { mode })
      const before = await lib.snapshot({ only: touchedHashes(p), local: true })
      const res = await lib.applyImport(batchOf(p))
      expect(res.ok).toBe(true)
      return { p, back: async () => { const b = undoBatch(undoOf(p, before, res.stamps), lib.stampOf); expect((await lib.applyImport(b, { exactArt: true })).ok).toBe(true); return b } }
    }
    // the same file again: nothing to do
    const same = plan(await lib.snapshot({ art: false }), file.payload)
    expect(same.lists).toEqual({ put: [], remove: [] })
    expect(previewModel(same, file.meta).button.label).toBe('nothing to import')
    // changed here since: the file's older copy stays out; replacing takes it, and undo puts ours back
    await lib.setPlaylistName(id, 'Garden')
    const other = (await lib.createPlaylist('Only here')).id
    await lib.flush()
    expect(plan(await lib.snapshot({ art: false }), file.payload).lists.put).toEqual([])
    const rep = await go(file.payload, 'replace')
    expect(lib.playlists().map(l => l.name)).toEqual(['Kitchen'])
    const words = previewModel(rep.p, file.meta, { fileCounts: countParts(file.payload) })
    expect(words.rows.filter(r => r.key).map(r => [r.verb, r.n, r.words, r.names])).toEqual([['put in', '1', 'playlist', ['Kitchen']], ['remove', '1', 'playlist not in the file', ['Only here']]])
    expect(words.take).toContainEqual({ id: 'edits', label: 'edits', count: '1 playlist' })
    expect(resultModel(rep.p).line).toBe('Library replaced. 1 replaced · playlists changed.')
    await rep.back()
    expect(lib.playlists().map(l => l.name).sort()).toEqual(['Garden', 'Only here'])
    // a file without lists, as older pages write it, leaves them alone
    const bare = { ...file.payload }; delete bare.lists
    await go(bare, 'replace')
    expect(lib.playlists()).toHaveLength(2)
    // deleted here, then imported: it comes back, and undo takes it away again
    await lib.deletePlaylist(id); await lib.deletePlaylist(other); await lib.flush()
    const add = await go(file.payload, 'add')
    expect(lib.playlist(id).name).toBe('Kitchen')
    expect(previewModel(add.p, file.meta).button).toMatchObject({ label: 'import 1 playlist', disabled: false })
    expect(fits({ bytes: 0, count: 0, limit: 100 }, add.p)).toBe('tight')
    expect((await add.back()).remove).toEqual([id])
    expect(lib.playlists()).toEqual([])
    // changed since the import: undo leaves it
    const again = await go(file.payload, 'add')
    await lib.setPlaylistName(id, 'Mine now'); await lib.flush()
    expect((await again.back()).skipped).toBe(1)
    const third = await go({ ...file.payload, lists: [{ ...file.payload.lists[0], u: Date.now() + 1e6, n: 'Newer' }] }, 'add')
    await lib.setPlaylistName(id, 'Mine again'); await lib.flush()
    expect((await third.back()).skipped).toBe(1)
    expect(lib.playlist(id).name).toBe('Mine again')
  })

  it('from a stranger\'s file: cleaned, one of each id, 200 at most and the rest said', async () => {
    const lists = Array.from({ length: LIMITS.lists + 3 }, (_, i) => remote('_pl' + 'aaaaaaaaaa' + String.fromCharCode(97 + Math.floor(i / 26), 97 + i % 26), 5))
    const raw = { v: 2, items: [], cols: [], lists: [{ h: 'nope' }, ...lists, { ...lists[0], u: 9, n: 'newer', evil: 1 }, { ...lists[0], u: 2, n: 'older' }] }
    const file = await unpack(new TextEncoder().encode(JSON.stringify(raw)), { migrate: lib.migrate, cleanOverride: lib.cleanOverride })
    expect(file.payload.lists).toHaveLength(LIMITS.lists)
    expect(file.payload.lists[0]).toEqual({ ...lists[0], u: 9, n: 'newer' })
    expect(file.dropped.lists).toBe(4)
    expect(previewModel(plan({ items: [] }, file.payload), { ...file.meta, dropped: file.dropped }).left).toBe('Left out: 4 playlists that were not usable.')
    expect((await lib.applyImport({ lists: [{ h: 'nope' }, lists[1]] })).skipped).toBe(1)
    expect(await lib.importJSON(JSON.stringify(raw))).toBe(0)
    expect(lib.playlists()).toHaveLength(LIMITS.lists + 3)
    expect(await lib.importJSON(JSON.stringify({ v: 2, items: [] }))).toBe(0)
  })
})

describe('playlists: room in localStorage', () => {
  // titles and artists of a length songs have; `albums` torrents a list draws on
  const list = (id, songs, albums) => {
    const from = Array.from({ length: albums }, hex)
    return cleanPlaylist({ h: id, u: 1, n: words(2), c: 1, r: from, e: Array.from({ length: songs }, () => [rnd(albums), rnd(20), words(3), words(2)]) })
  }
  const idAt = i => '_plaaaaaaaaa' + String.fromCharCode(97 + Math.floor(i / 676), 97 + Math.floor(i / 26) % 26, 97 + i % 26)

  it('an ordinary set, 150 lists of 100 songs, fits; 200 full ones do not', async () => {
    const docs = Array.from({ length: 150 }, (_, i) => list(idAt(i), 100, 40))
    lib.applyRemote(docs)
    const stored = await lib.playlistsStored()
    expect(await lib.flush()).toBe(true)
    const real = lib.usage().bytes
    const full = list(idAt(900), 1000, 1000)
    const one = (await encode({ [full.h]: full })).length
    const text = cleanPlaylist({ ...full, e: full.e.map(([r, i]) => [r, i, words(40), words(40)]) })
    // measured: 570,759 characters, 489,112 in the store's segments; a full list 40,456 with ordinary titles, 87,016 with the longest
    expect(stored).toBeLessThan(L.stored / 2)
    expect(one).toBeGreaterThan(30000)
    expect((await encode({ [text.h]: text })).length).toBeGreaterThan(one)
    expect(docBytes(text)).toBeLessThan(L.bytes)
    expect(real).toBeLessThan(stored * 1.1)
    expect(one * L.lists).toBeGreaterThan(lib.usage().limit)
    expect((await lib.createPlaylist('one more', [song(1)])).ok).toBe(true)
  }, 60000)

  it('past the limit adding is refused with a sentence; less, a new name and what arrives are not', async () => {
    const docs = Array.from({ length: 60 }, (_, i) => list(idAt(i), 1000, 1000))
    lib.applyRemote(docs)
    expect(await lib.playlistsStored()).toBeGreaterThan(L.stored)
    expect(lib.playlists()).toHaveLength(60)
    const id = docs[0].h
    expect(await lib.createPlaylist('x', [song(1)])).toEqual({ ok: false, why: 'space', text: PLAYLIST_TEXT.space })
    const s = lib.playlist(id).songs
    expect((await lib.removeFromPlaylist(id, [{ at: 0, h: s[0].h, i: s[0].i }])).ok).toBe(true)
    expect(await lib.addToPlaylist(id, [song(1)])).toEqual(refuse('space'))
    expect((await lib.setPlaylistName(id, 'new name')).ok).toBe(true)
    expect(lib.playlist(id)).toMatchObject({ name: 'new name' })
  }, 60000)

  const torrent = i => ({ n: words(6), files: [{ p: words(12) + '.mkv', l: i }] })

  it('when the store is full the library is saved without them, they stay in memory, and are saved once there is room', async () => {
    lib.upsert(H(1), { n: 'One' })
    await lib.flush()
    localStorage.quota = used() + ROOM + 2000
    const docs = Array.from({ length: 4 }, (_, i) => list(idAt(i), 300, 300))
    lib.applyRemote(docs)
    const said = vi.fn(); lib.onError(said)
    lib.upsert(H(2), { n: 'Two' })
    expect(await lib.flush()).toBe(true)
    expect(said).not.toHaveBeenCalled()
    expect(Object.keys(await onDisk()).sort()).toEqual([H(1), H(2)])
    expect(lib.playlistState()).toEqual({ kept: false, waiting: 4 })
    expect(lib.playlists()).toHaveLength(4)
    expect(lib.syncDocs().filter(d => d.h.startsWith('_pl'))).toHaveLength(4) // the bridge still gets them
    expect([...localStorage.m.keys()]).not.toContain('mote:db:room')
    // while they wait, the library is saved as ever
    lib.upsert(H(3), { n: 'Three' })
    expect(await lib.flush()).toBe(true)
    expect(Object.keys(await onDisk())).toHaveLength(3)
    // room again: tried after a minute
    localStorage.quota = Infinity
    const now = Date.now()
    vi.spyOn(Date, 'now').mockReturnValue(now + 61000)
    const told = vi.fn(); lib.onChange(told)
    expect(await lib.flush()).toBe(true)
    expect(told).toHaveBeenCalled()
    expect(lib.playlistState()).toEqual({ kept: true, waiting: 0 })
    lib = await fresh()
    expect(lib.playlists()).toHaveLength(4)
  })

  it('a library that grows takes the room back from lists already stored, a part at a time', async () => {
    const docs = Array.from({ length: 24 }, (_, i) => list(idAt(i), 200, 200))
    lib.applyRemote(docs)
    for (let i = 0; i < 60; i++) lib.upsert(hex(), torrent(i))
    expect(await lib.flush()).toBe(true)
    localStorage.quota = used() + ROOM + 20000
    const said = vi.fn(); lib.onError(said)
    const seen = []
    for (let round = 0; round < 30; round++) {
      for (let i = 0; i < 40; i++) lib.upsert(hex(), torrent(i))
      expect(await lib.flush()).toBe(true)
      const disk = await onDisk()
      expect(Object.keys(disk).filter(id => !id.startsWith('_pl'))).toHaveLength(60 + 40 * (round + 1))
      const kept = Object.keys(disk).filter(id => id.startsWith('_pl')).length
      expect(lib.playlistState().waiting).toBe(24 - kept)
      expect(lib.playlists()).toHaveLength(24)
      seen.push(kept)
    }
    expect(said).not.toHaveBeenCalled()
    expect(seen[0]).toBeGreaterThan(0)
    expect(seen.at(-1)).toBeLessThan(24)
    expect(seen.some(n => n > 0 && n < 24)).toBe(true) // not all at once
  }, 60000)

  it('a tab killed at any write of a save that makes lists give way leaves a whole library', async () => {
    lib.applyRemote(Array.from({ length: 12 }, (_, i) => list(idAt(i), 200, 200)))
    const ids = Array.from({ length: 30 }, hex)
    ids.forEach((h, i) => lib.upsert(h, torrent(i)))
    await lib.flush()
    const start = new Map(localStorage.m)
    const quota = used() + ROOM + 5000
    let evicted = false
    for (let k = 1; k < 60; k++) {
      const st = new MemStorage(); st.m = new Map(start); vi.stubGlobal('localStorage', st)
      lib = await fresh()
      vi.spyOn(console, 'warn').mockImplementation(() => {})
      for (const h of ids) lib.upsert(h, { n: 'renamed' })
      st.quota = quota; st.writes = 0; st.failAt = k
      const saved = await lib.flush()
      if (st.writes < k) { expect(saved).toBe(true); break }
      st.failAt = null; st.quota = Infinity
      lib = await fresh()
      expect(lib.status().readOnly).toBe(false)
      expect(lib.all().map(e => e.h).sort()).toEqual([...ids].sort())
      if (lib.playlists().length < 12) evicted = true
    }
    expect(evicted).toBe(true)
  }, 60000)

  it('a change that does not fit leaves the list on disk as it was', async () => {
    const id = idAt(1)
    lib.applyRemote([list(id, 10, 10)])
    lib.upsert(H(1), { n: 'One' })
    await lib.flush()
    const was = (await onDisk())[id]
    localStorage.quota = used() + ROOM + 3000
    lib.applyRemote([{ ...list(id, 900, 900), u: 50 }])
    lib.upsert(H(1), { n: 'Uno' })
    expect(await lib.flush()).toBe(true)
    const disk = await onDisk()
    expect(disk[id]).toEqual(was)
    expect(disk[H(1)].n).toBe('Uno')
    expect(lib.playlist(id).songs).toHaveLength(900)
    expect(lib.playlistState()).toEqual({ kept: false, waiting: 1 })
    // deleting it needs no room
    await lib.deletePlaylist(id)
    expect(await lib.flush()).toBe(true)
    expect((await onDisk())[id]).toMatchObject({ x: 1 })
    expect(lib.playlistState().kept).toBe(true)
  })

  it('another tab that had no room for a list does not take it from this one', async () => {
    lib.applyRemote([list(idAt(1), 50, 50)])
    lib.upsert(H(1), { n: 'One' })
    await lib.flush()
    const other = await fresh()
    // this tab makes way, as save() does when the library needs the room
    localStorage.quota = used() + 1000
    lib.upsert(H(2), { n: 'Two' })
    expect(await lib.flush()).toBe(true)
    expect(Object.keys(await onDisk()).some(k => k.startsWith('_pl'))).toBe(false)
    await other.refresh()
    expect(other.get(H(2)).n).toBe('Two')
    expect(other.playlists()).toHaveLength(1)
    expect(other.playlistState().kept).toBe(false)
    localStorage.quota = Infinity
    other.upsert(H(3), { n: 'Three' })
    expect(await other.flush()).toBe(true)
    expect(Object.keys(await onDisk())).toContain(idAt(1))
  })

  it('a library that does not fit even without them says so, and a killed tab leaves nothing behind', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    lib.applyRemote([list(idAt(1), 5, 5)])
    await lib.flush()
    localStorage.quota = used() + 10
    const said = vi.fn(); lib.onError(said)
    for (let i = 0; i < 40; i++) lib.upsert(hex(), torrent(i))
    expect(await lib.flush()).toBe(false)
    expect(said).toHaveBeenCalledWith('index')
    localStorage.quota = Infinity
    localStorage.setItem('mote:db:room', 'x')
    lib = await fresh()
    expect(localStorage.getItem('mote:db:room')).toBeNull()
  })
})
