// Playlists in the library: stored, synced, exported, and never why a library cannot be saved.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import './intl.js'
import { memoryBackend } from '../js/detail.js'
import { Store, decode, encode, MANIFEST } from '../js/db.js'
import { PLAYLIST_LIMITS as L, PLAYLIST_TEXT, refuse, cleanPlaylist, docBytes, makePlaylist } from '../js/playlists.js'
import { LIST_PREFIX } from '../js/playlist-store.js'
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
afterEach(() => { for (const id of pending) clearTimeout(id); pending.clear(); vi.unstubAllGlobals(); vi.useRealTimers(); vi.restoreAllMocks() })

const used = () => [...localStorage.m.values()].reduce((n, v) => n + v.length, 0)
async function onDisk () {
  const m = JSON.parse(localStorage.getItem(MANIFEST))
  const out = {}
  for (const [b, g] of Object.entries(m.s)) Object.assign(out, await decode(localStorage.getItem('mote:db:s' + (+b).toString(16) + '.' + g)))
  return out
}
const listKeys = () => [...localStorage.m.keys()].filter(k => k.startsWith(LIST_PREFIX))
async function listsOnDisk () {
  const out = {}
  for (const k of listKeys()) out[k.slice(LIST_PREFIX.length)] = await decode(localStorage.getItem(k))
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
    expect(stamped).toEqual(Array(5).fill([id, 'normal']))
    expect(await onDisk()).toEqual({}) // never in the library's segments
    expect(Object.keys(await listsOnDisk())).toEqual([id])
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

  it('take a song at a place, as undo puts one back, and say whether they are saved', async () => {
    const { id } = await lib.createPlaylist('Kitchen', [song(1), song(2)])
    expect((await lib.addToPlaylist(id, [song(3)], 1)).ok).toBe(true)
    expect(lib.playlist(id).songs).toEqual([song(1), song(3), song(2)])
    expect(await lib.playlistKept(id)).toBe(true)
    expect(Object.keys(await listsOnDisk())).toEqual([id]) // it saved first
    expect(await lib.playlistKept(P('z'))).toBe(false)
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
    expect(await lib.playlistKept(lib.playlists()[0].id)).toBe(false)
    expect(await lib.flush()).toBe(true)
    expect(await decode('z' + localStorage.getItem(KEY))).not.toHaveProperty('lists')
  })

  it('from the bridge: cleaned, the newer stamp wins, a deleted one stays deleted', async () => {
    lib.applyRemote([{ ...remote(P('a'), 10), n: 'x'.repeat(500), t: 1 }, { h: P('b'), u: 5, e: 'no' }])
    expect(lib.syncDocs().find(d => d.h === P('a'))).toEqual({ ...remote(P('a'), 10), n: 'x'.repeat(80) })
    expect(lib.playlist(P('b'))).toMatchObject({ name: 'playlist', songs: [] })
    expect(lib.applyRemote([{ ...remote(P('a'), 10), n: 'x'.repeat(500), t: 1 }], new Map([[P('a'), 10]])).applied).toEqual([]) // the same again: nothing to do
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
    expect(same.lists).toEqual({ put: [], remove: [], stay: 0 })
    expect(previewModel(same, file.meta).button.label).toBe('nothing to import')
    // changed here since: the file's older copy stays out; replacing takes it, and undo puts ours back
    await lib.setPlaylistName(id, 'Garden')
    const other = (await lib.createPlaylist('Only here')).id
    await lib.flush()
    expect(plan(await lib.snapshot({ art: false }), file.payload).lists.put).toEqual([])
    const rep = await go(file.payload, 'replace')
    expect(lib.playlists().map(l => l.name)).toEqual(['Kitchen'])
    const words = previewModel(rep.p, file.meta, { fileCounts: countParts(file.payload) })
    expect(words.rows.filter(r => r.key).map(r => [r.verb, r.n, r.words, r.names])).toEqual([['replace', '1', 'playlist with the file\u2019s copy', ['Kitchen']], ['remove', '1', 'playlist not in the file', ['Only here']]])
    expect(words.take).toContainEqual({ id: 'edits', label: 'edits', count: '1 playlist' })
    expect(resultModel(rep.p).line).toBe('Library replaced. 1 replaced · playlists changed.')
    await rep.back()
    expect(lib.playlists().map(l => l.name).sort()).toEqual(['Garden', 'Only here'])
    // a file without lists, as older pages write it, leaves them alone
    const bare = { ...file.payload }; delete bare.lists
    const kept = await go(bare, 'replace')
    expect(previewModel(kept.p, file.meta).modes[1].words).toBe('This library becomes the file. Your 2 playlists stay.')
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
    const newer = previewModel(plan(await lib.snapshot({ art: false }), { ...file.payload, lists: [{ ...file.payload.lists[0], u: Date.now() + 1e6 }] }), file.meta)
    expect(newer.rows.filter(r => r.key).map(r => [r.verb, r.words])).toEqual([['replace', 'playlist with the file\u2019s newer copy']])
    const third = await go({ ...file.payload, lists: [{ ...file.payload.lists[0], u: Date.now() + 1e6, n: 'Newer' }] }, 'add')
    await lib.setPlaylistName(id, 'Mine again'); await lib.flush()
    expect((await third.back()).skipped).toBe(1)
    expect(lib.playlist(id).name).toBe('Mine again')
  })

  it('a file whose only edits are playlists still says that replacing removes the edits here', async () => {
    const local = { items: [{ h: H(1), n: 'One', u: 1, files: [{ p: 'a.mkv', l: 1 }], ov: { 0: { type: 'movie', title: 'Uno' } } }] }
    const file = { items: [{ h: H(1), n: 'One', u: 1, files: [{ p: 'a.mkv', l: 1 }] }], lists: [remote(P('a'), 5)] }
    const says = (f, mode, parts) => previewModel(plan(local, f, { mode, parts }), { parts: ['edits'] }, { fileCounts: countParts(f), localParts: { edits: true } }).notices
    const words = 'This file has no edits. Replacing removes yours.'
    expect(says(file, 'replace')).toEqual([words])
    expect(says(file, 'replace', { edits: false })).toEqual([]) // not taken: nothing is removed
    expect(says(file, 'add')).toEqual([])
    expect(says({ ...file, cols: [{ id: 'c' }] }, 'replace')).toEqual([])
    expect(says({ ...file, items: local.items }, 'replace')).toEqual([])
  })

  it('from a stranger\'s file: cleaned, one of each id, 200 at most and the rest said', async () => {
    const lists = Array.from({ length: LIMITS.lists + 3 }, (_, i) => remote('_pl' + 'aaaaaaaaaa' + String.fromCharCode(97 + Math.floor(i / 26), 97 + i % 26), 5))
    const raw = { v: 2, items: [], cols: [], lists: [{ h: 'nope' }, ...lists, { ...lists[0], u: 9, n: 'newer', t: 1 }, { ...lists[0], u: 2, n: 'older' }] }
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
    // measured: 570,759 characters; a full list 40,456 with ordinary titles, 87,016 with the longest
    expect(stored).toBeLessThan(L.stored / 2)
    expect(one).toBeGreaterThan(30000)
    expect((await encode({ [text.h]: text })).length).toBeGreaterThan(one)
    expect(docBytes(text)).toBeLessThan(L.bytes)
    expect(real).toBeLessThan(stored * 1.01)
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

  const waitingOf = l => l.playlistState().waiting

  it('when the store is full they stay in memory, the library is saved, small ones too, and a timer tries again', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    lib.upsert(H(1), { n: 'One' })
    await lib.flush()
    localStorage.quota = used() + 3000
    lib.applyRemote(Array.from({ length: 4 }, (_, i) => list(idAt(i), 300, 300)))
    const said = vi.fn(); lib.onError(said)
    lib.upsert(H(2), { n: 'Two' })
    expect(await lib.flush()).toBe(true)
    expect(said).not.toHaveBeenCalled()
    expect(Object.keys(await onDisk()).sort()).toEqual([H(1), H(2)])
    expect(lib.playlistState()).toEqual({ kept: false, waiting: 4 })
    expect(lib.playlists()).toHaveLength(4)
    expect(lib.syncDocs().filter(d => d.h.startsWith('_pl'))).toHaveLength(4) // the bridge still gets them
    // the big ones that wait do not hold back a small one, nor a change to it
    const { id } = await lib.createPlaylist('small', [song(1)])
    await lib.flush()
    expect((await listsOnDisk())[id].n).toBe('small')
    await lib.setPlaylistName(id, 'small still'); await lib.flush()
    expect((await listsOnDisk())[id].n).toBe('small still')
    expect(waitingOf(lib)).toBe(4)
    // room again and nothing else to save: within a minute they are written
    localStorage.quota = Infinity
    const told = vi.fn(); lib.onChange(told)
    await vi.advanceTimersByTimeAsync(60000)
    await vi.waitFor(() => expect(lib.playlistState()).toEqual({ kept: true, waiting: 0 }))
    expect(told).toHaveBeenCalled()
    expect(listKeys()).toHaveLength(5)
    lib = await fresh()
    expect(lib.playlists()).toHaveLength(5)
  })

  it('a library that grows takes the room of stored lists, the largest first, and no more than it needs', async () => {
    lib.applyRemote(Array.from({ length: 24 }, (_, i) => list(idAt(i), 200, 200)))
    for (let i = 0; i < 60; i++) lib.upsert(hex(), torrent(i))
    expect(await lib.flush()).toBe(true)
    localStorage.quota = used() + 20000
    const said = vi.fn(); lib.onError(said)
    const names = []; lib.onPushedOut(n => names.push(...n))
    const seen = []
    for (let round = 0; round < 12; round++) {
      for (let i = 0; i < 40; i++) lib.upsert(hex(), torrent(i))
      expect(await lib.flush()).toBe(true)
      expect(Object.keys(await onDisk())).toHaveLength(60 + 40 * (round + 1))
      expect(waitingOf(lib)).toBe(24 - listKeys().length)
      expect(names).toHaveLength(waitingOf(lib)) // each told once, though all wait on
      expect(lib.playlists()).toHaveLength(24)
      seen.push(listKeys().length)
    }
    expect(said).not.toHaveBeenCalled()
    expect(seen[0]).toBeGreaterThan(20)
    expect(seen.at(-1)).toBeLessThan(20)
    expect(seen.at(-1)).toBeGreaterThan(0)
  }, 60000)

  it('200 full lists arriving by sync into a small store: the library is saved, what fits is stored, some room is left', async () => {
    lib.upsert(H(1), { n: 'One' }); await lib.flush()
    localStorage.quota = used() + 1e6
    lib.applyRemote(Array.from({ length: 200 }, (_, i) => list(idAt(i), 300, 300)))
    lib.upsert(H(2), { n: 'Two' })
    expect(await lib.flush()).toBe(true)
    expect(Object.keys(await onDisk())).toHaveLength(2)
    expect(listKeys().length).toBeGreaterThan(20)
    expect(waitingOf(lib)).toBe(200 - listKeys().length)
    expect(localStorage.quota - used()).toBeGreaterThan(16000) // a pairing can still be saved
    for (let i = 0; i < 400; i++) lib.upsert(hex(), torrent(i))
    expect(await lib.flush()).toBe(true)
    expect(Object.keys(await onDisk())).toHaveLength(402)
    expect(lib.playlists()).toHaveLength(200)
  }, 60000)

  it('tells of a list the library pushed out, not of one that never fitted; once, until it had a place again', async () => {
    const told = vi.fn(); const off = lib.onPushedOut(told)
    lib.applyRemote([{ ...list(idAt(1), 300, 300), n: 'Kitchen' }])
    lib.upsert(H(1), { n: 'One' }); await lib.flush()
    const room = used()
    localStorage.quota = room + 500
    lib.applyRemote([{ ...list(idAt(2), 300, 300), n: 'Car' }]); await lib.flush()
    expect(waitingOf(lib)).toBe(1)
    expect(told).not.toHaveBeenCalled()
    for (let i = 0; i < 30; i++) lib.upsert(hex(), torrent(i))
    expect(await lib.flush()).toBe(true)
    expect(told.mock.calls).toEqual([[['Kitchen']]])
    for (let i = 0; i < 3; i++) { lib.upsert(hex(), torrent(i)); await lib.flush() }
    expect(told).toHaveBeenCalledTimes(1)
    localStorage.quota = Infinity; lib.upsert(H(1), { n: 'Uno' }); await lib.flush()
    expect(waitingOf(lib)).toBe(0)
    localStorage.quota = used() + 200
    for (let i = 0; i < 90; i++) lib.upsert(hex(), torrent(i))
    expect(await lib.flush()).toBe(true)
    expect(told.mock.calls.flat(2).filter(n => n === 'Kitchen')).toHaveLength(2)
    const n = told.mock.calls.length; off()
    localStorage.quota = used(); for (let i = 0; i < 60; i++) lib.upsert(hex(), torrent(i))
    await lib.flush(); expect(told).toHaveBeenCalledTimes(n)
  })

  it('writes what waits as soon as it is asked, and nothing when nothing waits', async () => {
    await lib.flush(); const put = vi.spyOn(localStorage, 'setItem')
    await lib.flushSoon(); expect(put).not.toHaveBeenCalled()
    const { id } = await lib.createPlaylist('Kitchen', [])
    await lib.flushSoon(); expect(localStorage.getItem(LIST_PREFIX + id)).not.toBeNull()
  })

  it('tells of a list whose key another tab took away, and not when it finds a place again', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const told = vi.fn(); lib.onPushedOut(told)
    lib.applyRemote([{ ...list(idAt(1), 20, 20), n: 'Kitchen' }]); await lib.flush()
    const key = LIST_PREFIX + idAt(1)
    localStorage.removeItem(key); await lib.refreshList(key); await lib.flush()
    expect(listKeys()).toEqual([key])
    expect(told).not.toHaveBeenCalled()
    localStorage.removeItem(key); localStorage.quota = used() + 10; await lib.refreshList(key); await lib.flush()
    expect(told.mock.calls).toEqual([[['Kitchen']]])
  })

  it('with little room left a song more is saved, a whole list more is not', async () => {
    const id = idAt(1)
    lib.applyRemote([list(id, 100, 40)])
    await lib.flush()
    localStorage.quota = used() + 10000
    expect((await lib.addToPlaylist(id, [song(1)])).ok).toBe(true)
    expect(await lib.flush()).toBe(true)
    expect(lib.playlistState()).toEqual({ kept: true, waiting: 0 })
    expect((await listsOnDisk())[id].e).toHaveLength(101)
    lib.applyRemote([list(idAt(2), 100, 40)]) // about 4,000 characters: it would fit, but not leave the page its room
    await lib.flush()
    expect(listKeys()).toHaveLength(1)
    expect(lib.playlistState()).toEqual({ kept: false, waiting: 1 })
  })

  it('a change that does not fit leaves the list on disk as it was; a deletion needs no room', async () => {
    const id = idAt(1)
    lib.applyRemote([list(id, 10, 10)])
    lib.upsert(H(1), { n: 'One' })
    await lib.flush()
    const was = (await listsOnDisk())[id]
    localStorage.quota = used() + 3000
    lib.applyRemote([{ ...list(id, 900, 900), u: 50 }])
    lib.upsert(H(1), { n: 'Uno' })
    expect(await lib.flush()).toBe(true)
    expect((await listsOnDisk())[id]).toEqual(was)
    expect((await onDisk())[H(1)].n).toBe('Uno')
    expect(lib.playlist(id).songs).toHaveLength(900)
    expect(lib.playlistState()).toEqual({ kept: false, waiting: 1 })
    await lib.deletePlaylist(id)
    await lib.flush()
    expect((await listsOnDisk())[id]).toMatchObject({ x: 1 })
    expect(lib.playlistState().kept).toBe(true)
  })

  it('an import whose lists find no room says so in its result', async () => {
    localStorage.quota = 3000
    const big = list(idAt(1), 300, 300)
    const p = plan(await lib.snapshot(), { items: [], lists: [big, remote(P('a'), 5)] })
    const res = await lib.applyImport(batchOf(p))
    expect(res).toMatchObject({ ok: true, waiting: 1 })
    expect(resultModel(p, true, res.waiting).line).toBe('Imported. playlists changed. This browser has no room to store 1 playlist: it is here only until you close or reload Mote.')
    expect(resultModel(p, true, 2).line).toMatch(/2 playlists: they are here only/)
  })

  it('a library that does not fit even without them says so, and the lists are back where they were', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    lib.applyRemote(Array.from({ length: 5 }, (_, i) => list(idAt(i), 5, 5)))
    await lib.flush()
    const was = await listsOnDisk()
    localStorage.quota = used() + 17000
    const said = vi.fn(); lib.onError(said)
    for (let i = 0; i < 200; i++) lib.upsert(hex(), torrent(i))
    expect(await lib.flush()).toBe(false)
    expect(said).toHaveBeenCalledWith('index')
    expect(await listsOnDisk()).toEqual(was)
    expect(lib.playlistState().kept).toBe(true)
  })

  it('spare keys go first and for good, before any list, and only when that makes the room', async () => {
    const now = 'n'.repeat(20000)
    const withSpare = async () => {
      vi.resetModules()
      const mod = await import('../js/library.js')
      mod.configure({ backend: { ...memoryBackend(), durable: true }, spare: ['mote:now', 'mote:none'] })
      await mod.load(); return mod
    }
    lib = await withSpare()
    lib.applyRemote(Array.from({ length: 3 }, (_, i) => list(idAt(i), 200, 200)))
    lib.upsert(H(1), { n: 'One' }); await lib.flush()
    localStorage.setItem('mote:now', now); localStorage.setItem('mote:bridge', 'kept')
    localStorage.quota = used() + 1000
    const said = vi.fn(); lib.onError(said)
    // a list that does not fit even without them is no reason to drop them
    lib.applyRemote([list(idAt(9), 1000, 1000)])
    lib.setPref('a', 1)
    expect(await lib.flush()).toBe(true)
    expect(waitingOf(lib)).toBe(1)
    expect(localStorage.getItem('mote:now')).toBe(now)
    // one that does is
    lib.applyRemote([list(idAt(8), 20, 20)])
    expect(await lib.flush()).toBe(true)
    expect(waitingOf(lib)).toBe(1)
    expect(localStorage.getItem('mote:now')).toBeNull()
    localStorage.quota = Infinity; localStorage.setItem('mote:now', now); localStorage.quota = used() + 1000
    // the library is: they go, no list does, and nothing is said
    const took = vi.spyOn(localStorage, 'removeItem')
    for (let i = 0; i < 40; i++) lib.upsert(hex(), torrent(i))
    expect(await lib.flush()).toBe(true)
    expect(said).not.toHaveBeenCalled()
    expect(localStorage.getItem('mote:now')).toBeNull()
    expect(localStorage.getItem('mote:bridge')).toBe('kept')
    expect(took.mock.calls.filter(([k]) => k.startsWith(LIST_PREFIX) && k !== LIST_PREFIX + idAt(9))).toEqual([])
    // the old single blob goes the same way
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const KEY = 'mote:library:v1'
    localStorage.m.clear(); localStorage.quota = Infinity
    localStorage.setItem(KEY, (await encode({ v: 2, items: Array.from({ length: 40 }, (_, i) => ({ h: H(i + 1), n: words(8), added: i, opened: i })), cols: [] })).slice(1))
    localStorage.quota = used() + 200
    lib = await withSpare()
    expect(lib.status().legacy).toBe(true)
    localStorage.quota = Infinity; localStorage.setItem('mote:now', now); localStorage.quota = used() + 10
    lib.upsert(H(1), { n: words(60) })
    expect(await lib.flush()).toBe(true)
    expect(localStorage.getItem('mote:now')).toBeNull()
  })

  // Keeps what storage held after each synchronous step: all that a tab closed at that moment can leave.
  class Steps extends MemStorage {
    constructor (m) { super(); this.m = new Map(m); this.steps = []; this.noted = false }
    note () { if (!this.noted) { this.noted = true; queueMicrotask(() => { this.noted = false; this.steps.push(new Map(this.m)) }) } }
    setItem (k, v) { super.setItem(k, v); this.note() }
    removeItem (k) { super.removeItem(k); this.note() }
  }
  const load = async m => { const st = new MemStorage(); st.m = new Map(m); vi.stubGlobal('localStorage', st); return fresh() }

  describe('a save that needs the lists\' room, cut short', () => {
    // 300 torrents renamed and one added, 12 lists renamed and one added, in a store with too little room for two libraries
    async function start () {
      lib.applyRemote(Array.from({ length: 12 }, (_, i) => list(idAt(i), 200, 200)))
      const ids = Array.from({ length: 300 }, hex)
      ids.forEach((h, i) => lib.upsert(h, torrent(i)))
      await lib.flush()
      return { ids, m: new Map(localStorage.m), quota: used() + 20000, names: new Map(lib.playlists().map(l => [l.id, l.name])) }
    }
    async function change ({ ids }) {
      for (const h of ids) lib.upsert(h, { n: 'renamed' })
      lib.upsert(H(7), { n: 'added' })
      for (const l of lib.playlists()) await lib.setPlaylistName(l.id, 'renamed')
      await lib.createPlaylist('added', [song(1)])
    }
    // the library is all old or all new; a list is old or new
    function check (was, gone = 0) {
      expect(lib.status().readOnly).toBe(false)
      const now = lib.all()
      const after = lib.has(H(7))
      expect(now).toHaveLength(was.ids.length + (after ? 1 : 0))
      expect(was.ids.every(h => (lib.get(h).n === 'renamed') === after)).toBe(true)
      let missing = 0
      for (const [id, name] of was.names) {
        const l = lib.playlist(id)
        if (!l) { missing++; continue }
        expect([name, 'renamed']).toContain(l.name)
        expect(l.songs).toHaveLength(200)
      }
      expect(missing).toBeLessThanOrEqual(gone)
      return missing
    }

    it('closed after any step: nothing is missing', async () => {
      const was = await start()
      const st = new Steps(was.m)
      vi.stubGlobal('localStorage', st)
      lib = await fresh()
      await change(was)
      st.quota = was.quota
      const took = vi.spyOn(st, 'removeItem')
      expect(await lib.flush()).toBe(true)
      expect(took.mock.calls.some(([k]) => k.startsWith(LIST_PREFIX))).toBe(true) // it did need their room
      expect(st.steps.length).toBeGreaterThan(5)
      for (const m of st.steps) { lib = await load(m); check(was) }
      expect(lib.playlists()).toHaveLength(13)
      expect(lib.playlists().every(l => ['renamed', 'added'].includes(l.name))).toBe(true)
    }, 60000)

    it('the process gone at any single write: the library is whole, at worst lists taken away are missing, none is damaged', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const was = await start()
      let most = 0; let k = 1
      for (; k < 200; k++) {
        lib = await load(was.m)
        await change(was)
        localStorage.quota = was.quota; localStorage.writes = 0; localStorage.failAt = k
        await lib.flush()
        const done = localStorage.writes < k
        if (done) break
        warn.mockClear()
        lib = await load(localStorage.m)
        most = Math.max(most, check(was, was.names.size))
        expect(warn).not.toHaveBeenCalled()
      }
      expect(k).toBeGreaterThan(10)
      expect(most).toBeLessThan(was.names.size)
    }, 120000)
  })
})

describe('playlists: two tabs, and older pages', () => {
  const key = id => LIST_PREFIX + id

  it('each takes the other\'s changes; the newer one stays when both changed a list', async () => {
    const a = lib
    a.applyRemote([remote(P('a'), 10), remote(P('b'), 10)]); await a.flush()
    const b = await fresh()
    await a.setPlaylistName(P('a'), 'from a'); await a.flush()
    const told = vi.fn(); b.onChange(told)
    expect(await b.refreshList(key(P('a')))).toBe(true)
    expect(told).toHaveBeenCalledTimes(1)
    expect(b.playlist(P('a')).name).toBe('from a')
    expect(await b.refreshList(key(P('a')))).toBe(false)
    expect(await b.refreshList('mote:bridge')).toBe(false)
    expect(await b.refreshList(null)).toBe(false)
    // both change b before either hears of the other
    await b.setPlaylistName(P('b'), 'older')
    await new Promise(resolve => setTimeout(resolve, 5))
    await a.setPlaylistName(P('b'), 'newer')
    await b.flush()
    expect(await a.refreshList(key(P('b')))).toBe(false) // a has a newer change of its own
    await a.flush()
    expect((await listsOnDisk())[P('b')].n).toBe('newer')
    await b.refreshList(key(P('b')))
    expect(b.playlist(P('b')).name).toBe('newer')
    // the same without the event: the save itself looks
    await a.setPlaylistName(P('b'), 'older again')
    await new Promise(resolve => setTimeout(resolve, 5))
    await b.setPlaylistName(P('b'), 'newest'); await b.flush()
    await a.flush()
    expect(a.playlist(P('b')).name).toBe('newest')
    // deleted there
    await b.deletePlaylist(P('b')); await b.flush()
    await a.refreshList(key(P('b')))
    expect(a.playlist(P('b'))).toBeNull()
  })

  it('a missing key is no deletion, and a list another tab could store waits no longer', async () => {
    const a = lib
    a.applyRemote([remote(P('a'), 10)]); await a.flush()
    const b = await fresh()
    const text = localStorage.getItem(key(P('a')))
    localStorage.removeItem(key(P('a')))
    expect(await b.refreshList(key(P('a')))).toBe(false)
    expect(b.playlist(P('a'))).not.toBeNull()
    expect(waitingIn(b)).toBe(1)
    localStorage.setItem(key(P('a')), text)
    expect(await b.refreshList(key(P('a')))).toBe(false)
    expect(waitingIn(b)).toBe(0)
    localStorage.removeItem(key(P('a')))
    await b.refreshList(key(P('a')))
    await b.flush()
    expect(Object.keys(await listsOnDisk())).toEqual([P('a')])
    expect(waitingIn(b)).toBe(0)
  })
  const waitingIn = l => l.playlistState().waiting

  it('a list another tab wrote, taken away for room before this tab knew it, is not lost', async () => {
    const a = lib
    a.upsert(H(1), { n: 'One' }); await a.flush()
    const b = await fresh()
    b.applyRemote([remote(P('a'), 10, Array.from({ length: 300 }, (_, i) => ({ ...song(i), title: words(4) })))]); await b.flush()
    localStorage.quota = used() + 100
    for (let i = 0; i < 20; i++) a.upsert(hex(), { n: words(6) })
    expect(await a.flush()).toBe(true)
    localStorage.quota = Infinity
    await a.flush()
    expect(Object.keys(await listsOnDisk())).toEqual([P('a')])
    expect(a.playlist(P('a')).songs).toHaveLength(300)
  })

  it('an unreadable key is left as it is, and a leftover of a killed tab goes', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    localStorage.setItem(key(P('a')), 'zzz'); localStorage.setItem('mote:pl-spare', 'x')
    lib = await fresh()
    expect(lib.playlists()).toEqual([])
    await lib.flush()
    expect(localStorage.getItem(key(P('a')))).toBe('zzz')
    expect(localStorage.getItem('mote:pl-spare')).toBeNull()
    expect(await lib.refreshList(key(P('a')))).toBe(false)
    lib.applyRemote([remote(P('a'), 10)]); await lib.flush() // a copy from elsewhere takes its place
    expect((await listsOnDisk())[P('a')].u).toBe(10)
  })

  it('an edit made while a save takes in another tab\'s changes stays', async () => {
    const a = lib
    a.upsert(H(1), { n: 'One' }); await a.flush()
    const b = await fresh()
    a.upsert(H(1), { n: 'from a' }); a.upsert(H(2), { n: 'Two' }); await a.flush()
    b.upsert(H(3), { n: 'Three' })
    const saving = b.flush()
    await Promise.resolve()
    b.upsert(H(1), { n: 'edited meanwhile' })
    expect(await saving).toBe(true)
    expect(b.get(H(2)).n).toBe('Two')
    expect(b.get(H(1)).n).toBe('edited meanwhile')
    await b.flush()
    expect((await onDisk())[H(1)].n).toBe('edited meanwhile')
  })

  it('what the bridge delivers while a save takes in another tab\'s changes stays, being newer', async () => {
    const a = lib
    a.upsert(H(1), { n: 'One' }); await a.flush()
    vi.resetModules()
    const b = await import('../js/library.js')
    let after = null // runs once a commit has merged, before the save hears what
    const lock = async fn => { const r = await fn(); const f = after; after = null; f?.(); return r }
    b.configure({ backend: { ...memoryBackend(), durable: true }, lock })
    await b.load()
    a.upsert(H(1), { n: 'from a' }); await a.flush()
    const doc = a.syncDocs().find(d => d.h === H(1))
    b.upsert(H(3), { n: 'Three' })
    let applied = null
    after = () => { applied = b.applyRemote([{ ...doc, u: doc.u + 1000, n: 'from the bridge' }]).applied }
    expect(await b.flush()).toBe(true)
    expect(applied).toEqual([H(1)])
    expect(b.get(H(1)).n).toBe('from the bridge')
    await b.flush()
    expect((await onDisk())[H(1)].n).toBe('from the bridge')
  })

  // An older page knows no list keys and takes lists from the bridge into the library's segments.
  const olderPage = async docs => {
    const s = new Store(localStorage); await s.load()
    for (const d of docs) s.put(d.h, d)
    await s.commit(); return s
  }

  it('lists an older page put into the library move out at the next load, the newer copy winning', async () => {
    lib.upsert(H(1), { n: 'One' })
    lib.applyRemote([remote(P('a'), 10, [song(1)], 'mine'), remote(P('b'), 10, [song(1)], 'mine'), remote(P('d'), 10)])
    await lib.flush()
    const old = await olderPage([])
    expect([...old.ids()]).toEqual([H(1)]) // it neither sees nor offers them
    await olderPage([remote(P('a'), 20, [song(2)], 'newer'), remote(P('b'), 5, [], 'older'), remote(P('c'), 7), { h: P('d'), u: Date.now(), x: 1 }, { h: P('f'), u: 30, x: 1 }])
    lib = await fresh()
    const names = () => Object.fromEntries(lib.playlists().map(l => [l.id, l.name]))
    const want = { [P('a')]: 'newer', [P('b')]: 'mine', [P('c')]: 'theirs' }
    expect(names()).toEqual(want)
    expect(lib.syncDocs().filter(d => d.h.startsWith('_pl'))).toHaveLength(4)
    await lib.flush(); await lib.flush()
    expect(Object.keys(await onDisk())).toEqual([H(1)])
    expect(Object.keys(await listsOnDisk()).sort()).toEqual([P('a'), P('b'), P('c'), P('d')])
    // the older page, still open in another tab, does it again while this one runs
    await olderPage([remote(P('e'), 3)])
    await lib.refresh()
    expect(names()).toEqual({ ...want, [P('e')]: 'theirs' })
    await lib.flush(); await lib.flush()
    expect(Object.keys(await onDisk())).toEqual([H(1)])
    lib = await fresh()
    expect(names()).toEqual({ ...want, [P('e')]: 'theirs' })
  })

  it('left in a full library by an older page, they make way for it too', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    lib.upsert(H(1), { n: 'One' }); await lib.flush()
    await olderPage([remote(P('a'), 10, Array.from({ length: 500 }, (_, i) => ({ h: hex(), i, title: words(4), artist: words(2) })))])
    localStorage.quota = used() + 2000
    lib = await fresh()
    lib.upsert(H(1), { n: 'Uno' })
    expect(await lib.flush()).toBe(true)
    expect(await onDisk()).toMatchObject({ [H(1)]: { n: 'Uno' } })
    expect(Object.keys(await onDisk())).toEqual([H(1)])
    expect(lib.playlist(P('a')).songs).toHaveLength(500)
  })
})
