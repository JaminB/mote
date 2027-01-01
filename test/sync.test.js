import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { memoryBackend } from '../js/detail.js'
import { canon } from '../js/docs.js'
import { createSync, syncLine, ago, arrivedText, batches, backoff, FILE_LIST_BACKUP, QUIET_DELAY, PUSH_DELAY, RETRY_MAX } from '../js/sync.js'
import { MemStorage } from './storage.js'

const H = n => String(n).padStart(40, '0')
const ID = /^(?:[0-9a-f]{40}(?:\.[a-z]{1,8})?|_[a-z]{1,16})$/

// The bridge's library, as bridge/API.md describes it (including what the real bridge does beyond
// the first contract: clamped future stamps are returned, ties with other content return the stored
// copy, rejected entries may have h: null, a deleted torrent's attachments are tombstoned).
class FakeBridge {
  constructor () { this.docs = new Map(); this.revOf = new Map(); this.rev = 0; this.available = true; this.maxBody = Infinity; this.fail = 0; this.calls = []; this.clock = () => Date.now() }
  guard (kind) {
    this.calls.push(kind)
    if (this.fail > 0) { this.fail--; throw Object.assign(new Error('bridge responded 500'), { status: 500 }) }
    if (!this.available) throw Object.assign(new Error('library unavailable'), { status: 409 })
  }

  store (d) { this.rev++; this.docs.set(d.h, d); this.revOf.set(d.h, this.rev) }
  merge (sent) {
    if (typeof sent?.h !== 'string') return { rejected: { h: null, why: 'bad id' } }
    if (!ID.test(sent.h)) return { rejected: { h: sent.h, why: 'bad id' } }
    if (new TextEncoder().encode(JSON.stringify(sent)).length > 256 * 1024) return { rejected: { h: sent.h, why: 'item too large' } }
    const now = this.clock()
    const d = sent.u > now ? { ...sent, u: now } : sent
    const cur = this.docs.get(d.h)
    if (cur?.x && !d.x && d.h.includes('.')) return { back: cur }
    if (!cur || d.u > cur.u) {
      this.store(d)
      if (d.x && !d.h.includes('.')) for (const [id, a] of this.docs) if (id.startsWith(d.h + '.') && !a.x) this.store({ h: id, u: d.u, x: 1 })
      return { accepted: true, back: d !== sent ? d : null }
    }
    if (d.u === cur.u && canon(d) === canon(cur)) return {}
    return { back: cur }
  }

  async push (body) {
    this.guard('push')
    if (JSON.stringify(body).length > this.maxBody) throw Object.assign(new Error('too large'), { status: 413 })
    const out = { rev: 0, accepted: 0, rejected: [], items: [] }
    const ids = new Set()
    for (const sent of body.items) {
      if (typeof sent?.h === 'string') ids.add(sent.h)
      const r = this.merge(sent)
      if (r.rejected) out.rejected.push(r.rejected)
      if (r.accepted) out.accepted++
      if (r.back) out.items.push(JSON.parse(JSON.stringify(r.back)))
    }
    if (body.full) for (const [id, d] of this.docs) if (!ids.has(id) && !id.includes('.')) out.items.push(d)
    out.rev = this.rev
    return out
  }

  async pull (since = 0, att = 1) {
    this.guard('pull')
    return { rev: this.rev, items: [...this.docs.values()].filter(d => this.revOf.get(d.h) > since && (att || !d.h.includes('.'))) }
  }

  async get (id) {
    this.guard('get')
    const d = this.docs.get(id)
    if (!d) throw Object.assign(new Error('not found'), { status: 404 })
    return d
  }

  // another browser writes directly
  put (d) { this.store(d) }
  reset () { this.docs.clear(); this.revOf.clear(); this.rev = 0 }
}

let lib; let bridge; let sync; let backend; let statuses; let reports

async function freshLib (be = backend) {
  vi.resetModules()
  const mod = await import('../js/library.js')
  mod.configure({ backend: be })
  await mod.load()
  return mod
}
function wire (opts = {}) {
  statuses = []; reports = []
  const s = createSync({ transport: bridge, lib, onStatus: x => statuses.push(x), onReport: r => reports.push(...r.rejected), ...opts })
  lib.onStamp((id, kind) => s.changed(id, kind))
  sync = s
  return s
}

beforeEach(async () => {
  vi.stubGlobal('localStorage', new MemStorage())
  backend = { ...memoryBackend(), durable: true }
  bridge = new FakeBridge()
  lib = await freshLib()
  wire()
})
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); vi.restoreAllMocks() })

describe('sync: connecting', () => {
  it('a full push sends everything and adopts what the bridge has that this browser does not', async () => {
    lib.upsert(H(1), { n: 'mine', files: [{ p: 'a.mkv', l: 1 }] }); await lib.flush()
    bridge.put({ h: H(2), u: 5, n: 'theirs', added: 1, opened: 1 })
    bridge.put({ h: H(3), u: 6, x: 1 })
    await sync.connect({ available: true, rev: bridge.rev })
    expect(bridge.docs.get(H(1)).n).toBe('mine')
    expect(lib.get(H(2)).n).toBe('theirs')
    expect(lib.has(H(3))).toBe(false)
    expect(sync.status()).toMatchObject({ state: 'synced', arrived: 1 })
    expect(sync.seen).toBeGreaterThan(0) // the handshake's revision (the file list backup after it is ours)
    expect(arrivedText(sync.status().arrived)).toBe('1 torrent arrived from the bridge')
  })

  it('adopting is not a change: nothing is pushed back', async () => {
    bridge.put({ h: H(2), u: 5, n: 'theirs', added: 1, opened: 1 })
    await sync.connect({ available: true })
    await lib.flush()
    expect(sync.pending).toBe(0)
    bridge.calls = []
    await sync.flush()
    expect(bridge.calls).toEqual([])
  })

  it('a newer copy on the bridge wins over an older local one, and the reverse', async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(10_000)
    lib.upsert(H(1), { n: 'old here' }); lib.upsert(H(2), { n: 'new here' }); await lib.flush()
    bridge.put({ h: H(1), u: 20_000, n: 'newer there', added: 1, opened: 1 })
    bridge.put({ h: H(2), u: 5_000, n: 'older there', added: 1, opened: 1 })
    vi.setSystemTime(30_000)
    await sync.connect({ available: true })
    expect(lib.get(H(1)).n).toBe('newer there')
    expect(bridge.docs.get(H(2)).n).toBe('new here')
  })

  it('adopts a stamp the bridge clamped, and does not stamp it again', async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(1_000_000)
    lib.upsert(H(1), { n: 'from the future' }); await lib.flush() // this browser's clock is ahead
    bridge.clock = () => 500_000
    const stamps = vi.fn(); lib.onStamp(stamps)
    await sync.connect({ available: true })
    expect(lib.get(H(1)).u).toBe(500_000)
    expect(bridge.docs.get(H(1)).u).toBe(500_000)
    await lib.flush()
    expect(stamps).not.toHaveBeenCalled()
    expect(sync.pending).toBe(0)
  })

  it('a tie with other content: the bridge keeps its copy and this browser adopts it', async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(7_000)
    lib.upsert(H(1), { n: 'here' }); await lib.flush()
    bridge.put({ h: H(1), u: 7_000, n: 'there', added: 1, opened: 1 })
    await sync.connect({ available: true })
    expect(lib.get(H(1)).n).toBe('there')
    // the same content with keys in another order: nothing comes back, nothing changes
    const before = lib.revision()
    await sync.connect({ available: true })
    expect(lib.revision()).toBe(before)
  })

  it('a bridge without a library (409, older bridge 404, available: false) leaves the library local', async () => {
    await sync.connect({ available: false })
    expect(sync.status().state).toBe('local')
    expect(bridge.calls).toEqual([])
    await sync.connect(null)
    expect(sync.status().state).toBe('local')
    await sync.connect({ available: true, rev: 0 })
    expect(sync.status().state).toBe('synced')
    bridge.available = false
    await sync.connect({ available: true })
    expect(sync.status().state).toBe('local')
    const old = { push: async () => { throw Object.assign(new Error('nope'), { status: 404 }) } }
    wire({ transport: old })
    await sync.connect({ available: true })
    expect(sync.status().state).toBe('local')
  })

  it('a read-only library is not synced at all', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    localStorage.setItem('mote:db:m', JSON.stringify({ v: 9, id: 'x', s: {} }))
    lib = await freshLib(); wire()
    await sync.connect({ available: true })
    expect(sync.status().state).toBe('readonly')
    expect(bridge.calls).toEqual([])
  })

  it('a library too big for one request goes in batches, then everything is pulled', async () => {
    for (let i = 1; i <= 30; i++) lib.upsert(H(i), { n: 'torrent ' + i + ' '.repeat(200) })
    await lib.flush()
    bridge.put({ h: H(99), u: 5, n: 'there only', added: 1, opened: 1 })
    bridge.maxBody = 4000
    await sync.connect({ available: true })
    expect(bridge.docs.size).toBe(31)
    expect(lib.get(H(99)).n).toBe('there only')
    expect(bridge.calls.filter(c => c === 'push').length).toBeGreaterThan(2)
    expect(sync.status().state).toBe('synced')
  })
})

describe('sync: changes', () => {
  beforeEach(async () => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }); await sync.connect({ available: true }) })

  it('pushes a change after a short delay, in one batch', async () => {
    lib.upsert(H(1), { n: 'a' }); lib.upsert(H(2), { n: 'b' })
    await lib.flush()
    expect(bridge.docs.size).toBe(0)
    await vi.advanceTimersByTimeAsync(PUSH_DELAY + 10)
    await vi.waitFor(() => expect(bridge.docs.size).toBe(2))
    expect(bridge.calls.filter(c => c === 'push')).toHaveLength(2) // the connect, then one batch
  })

  it('batches resume points: a position saved every few seconds is pushed once a minute', async () => {
    lib.upsert(H(1), { n: 'a', files: [{ p: 'm.mkv', l: 1 }] }); await lib.flush()
    await vi.advanceTimersByTimeAsync(PUSH_DELAY + 10)
    await vi.waitFor(() => expect(bridge.docs.size).toBe(2)) // the torrent and its file list backup
    const pushes = () => bridge.calls.filter(c => c === 'push').length
    const n0 = pushes()
    for (let s = 0; s < 6; s++) { lib.setProgress(H(1), 0, 100 + s * 5, 1000); await lib.flush(); await vi.advanceTimersByTimeAsync(5000) }
    expect(pushes()).toBe(n0)
    await vi.advanceTimersByTimeAsync(QUIET_DELAY)
    await vi.waitFor(() => expect(pushes()).toBe(n0 + 1))
    expect(bridge.docs.get(H(1)).pos[0][0]).toBe(125)
  })

  it('a removal is pushed as a tombstone, and the bridge tombstones its attachments', async () => {
    lib.upsert(H(1), { n: 'a', files: [{ p: 'm.mkv', l: 1 }] }); await lib.flush()
    await vi.advanceTimersByTimeAsync(PUSH_DELAY + 10)
    await vi.waitFor(() => expect(bridge.docs.get(H(1) + '.fl')).toBeTruthy())
    vi.setSystemTime(Date.now() + 1000)
    lib.remove(H(1)); await lib.flush()
    await vi.advanceTimersByTimeAsync(PUSH_DELAY + 10)
    await vi.waitFor(() => expect(bridge.docs.get(H(1)).x).toBe(1))
    expect(bridge.docs.get(H(1) + '.fl').x).toBe(1)
  })

  it('a failed request is retried with backoff and the change is not dropped', async () => {
    lib.upsert(H(1), { n: 'a' }); await lib.flush()
    bridge.fail = 2
    await vi.advanceTimersByTimeAsync(PUSH_DELAY + 10)
    await vi.waitFor(() => expect(sync.status().state).toBe('retrying'))
    expect(syncLine(sync.status(), { bridge: true })).toMatch(/retrying/)
    await vi.advanceTimersByTimeAsync(RETRY_MAX)
    await vi.waitFor(() => expect(bridge.docs.get(H(1))?.n).toBe('a'))
    expect(sync.status().state).toBe('synced')
  })

  it('splits a batch the bridge finds too large (413)', async () => {
    for (let i = 1; i <= 8; i++) lib.upsert(H(i), { n: 'x'.repeat(300) })
    await lib.flush()
    bridge.maxBody = 1200
    await sync.flush()
    expect(bridge.docs.size).toBe(8)
  })

  it('reports a rejected document once and keeps it here', async () => {
    lib.upsert(H(1), { n: 'big', junk: 'x'.repeat(300 * 1024) }); await lib.flush()
    await sync.flush()
    expect(reports).toEqual([{ h: H(1), why: 'too large to send (over 256 KiB)' }])
    lib.upsert(H(1), { n: 'big again' }); await lib.flush()
    await sync.flush()
    expect(reports).toHaveLength(1)
    expect(lib.get(H(1)).n).toBe('big again')
  })

  it('reports a rejection the bridge gives without an id', async () => {
    const odd = { ...bridge, push: async () => ({ rev: 1, accepted: 0, rejected: [{ h: null, why: 'id is not a string' }], items: [] }) }
    wire({ transport: odd })
    await sync.connect({ available: true })
    expect(reports).toEqual([{ h: null, why: 'id is not a string' }])
  })

  it('says which revision a change was made from, but not for a document that never took the bridge’s newer copy', async () => {
    const bodies = []
    wire({ transport: { push: b => { bodies.push(b); return bridge.push(b) }, pull: (s, a) => bridge.pull(s, a), get: id => bridge.get(id) } })
    await sync.connect({ available: true })
    expect('seen' in bodies[0]).toBe(false) // all of it: what the bridge has is not known yet
    bridge.put({ h: H(5), u: 9, n: 'theirs', added: 1, opened: 1 })
    await sync.remoteRev(bridge.rev)
    lib.upsert(H(1), { n: 'a' }); await lib.flush(); await sync.flush()
    expect(bodies[1]).toMatchObject({ full: false, seen: 1, items: [{ h: H(1) }] })
    await sync.remoteRev(bridge.rev)
    // changed here, and before it went the bridge got an older one from another Mote
    vi.setSystemTime(Date.now() + 5000)
    lib.upsert(H(1), { n: 'b' }); lib.upsert(H(2), { n: 'c' }); await lib.flush()
    bridge.put({ ...bridge.docs.get(H(1)), u: Date.now() - 1000, w: { 0: 5 } })
    await sync.remoteRev(bridge.rev)
    await sync.flush()
    expect(bodies.slice(2).map(b => [b.items.map(d => d.h), b.seen])).toEqual([[[H(2)], bridge.rev - 2], [[H(1)], undefined]])
    expect(bridge.docs.get(H(1)).n).toBe('b')
    vi.setSystemTime(Date.now() + 5000)
    lib.upsert(H(1), { n: 'd' }); await lib.flush(); await sync.flush()
    expect(bodies.at(-1).seen).toBe(bridge.rev - 3) // it was sent once: from here on as any other
  })

  it('does not say that it has read what it did not take: an edit during the handshake, one not settled before a pull, one the bridge refused', async () => {
    const bodies = []; let during = null
    wire({ transport: { push: async b => { bodies.push(b); const r = await bridge.push(b); during?.(); during = null; return r }, pull: (s, a) => bridge.pull(s, a), get: id => bridge.get(id) } })
    lib.upsert(H(1), { n: 'a' }); lib.upsert(H(2), { n: 'b' }); await lib.flush()
    // the bridge's copy has a mark this browser has not; edited here before the answer came
    bridge.put({ h: H(1), u: Date.now() + 1, n: 'a', added: 1, opened: 1, w: { 0: 5 } })
    during = () => { vi.setSystemTime(Date.now() + 5000); lib.upsert(H(1), { n: 'mine' }) }
    await sync.connect({ available: true })
    await lib.flush(); await sync.flush()
    expect(bodies.at(-1)).toMatchObject({ full: false, items: [{ h: H(1), n: 'mine' }] })
    expect('seen' in bodies.at(-1)).toBe(false)
    // changed here and not yet settled when the pull comes
    bridge.put({ ...bridge.docs.get(H(2)), u: Date.now() + 1, w: { 0: 5 } })
    vi.setSystemTime(Date.now() + 5000)
    lib.upsert(H(2), { n: 'mine too' })
    await sync.remoteRev(bridge.rev)
    // refused for its size: it stays as it was, and the next one says nothing of a revision either
    lib.upsert(H(2), { n: 'x'.repeat(300 * 1024) }); await lib.flush(); await sync.flush()
    vi.setSystemTime(Date.now() + 5000)
    lib.upsert(H(2), { n: 'short' }); await lib.flush(); await sync.flush()
    expect(bodies.at(-1)).toMatchObject({ items: [{ h: H(2), n: 'short' }] })
    expect('seen' in bodies.at(-1)).toBe(false)
  })

  it('pulls when the events stream says the bridge is ahead, and only then', async () => {
    bridge.put({ h: H(5), u: 9, n: 'from another browser', added: 1, opened: 1 })
    await sync.remoteRev(sync.seen) // not ahead: nothing
    expect(lib.has(H(5))).toBe(false)
    await sync.remoteRev(bridge.rev)
    expect(lib.get(H(5)).n).toBe('from another browser')
    expect(sync.seen).toBe(bridge.rev)
    bridge.put({ h: H(5), u: 10, x: 1 })
    await sync.remoteRev(bridge.rev)
    expect(lib.has(H(5))).toBe(false)
  })

  it('a revision lower than seen means the bridge was reset: push everything again', async () => {
    lib.upsert(H(1), { n: 'a' }); await lib.flush(); await sync.flush()
    await sync.remoteRev(bridge.rev) // the events stream reports our own push
    expect(sync.seen).toBe(1)
    bridge.reset()
    await sync.remoteRev(0)
    await vi.waitFor(() => expect(bridge.docs.get(H(1))?.n).toBe('a'))
  })

  it('another bridge with a higher revision: only a session begun anew gives it this library', async () => {
    lib.upsert(H(1), { n: 'mine' }); await lib.flush(); await sync.flush()
    const other = () => { bridge.reset(); for (let i = 0; i < 20; i++) bridge.put({ h: H(9), u: i + 1, n: 'theirs', added: 1, opened: 1 }) }
    other(); await sync.remoteRev(bridge.rev)
    expect(lib.has(H(9))).toBe(true); expect(bridge.docs.has(H(1))).toBe(false) // only read from
    sync.disconnect(); expect(sync.status().state).toBe('off') // app.js takeLink; its next look at /state connects
    await sync.connect({ available: true, rev: bridge.rev })
    expect(bridge.docs.get(H(1)).n).toBe('mine')
  })

  it('two tabs: the second one pulling the first one\'s push does not push it back', async () => {
    lib.upsert(H(1), { n: 'a' }); await lib.flush(); await sync.flush()
    const tabA = { lib, sync }
    lib = await freshLib(); wire() // tab B, same storage
    await sync.connect({ available: true })
    bridge.calls = []
    tabA.lib.upsert(H(2), { n: 'b' }); await tabA.lib.flush(); await tabA.sync.flush()
    await lib.refresh() // B hears the storage event
    await sync.remoteRev(bridge.rev) // and the events stream
    await lib.flush()
    expect(sync.pending).toBe(0)
    expect(bridge.calls.filter(c => c === 'push')).toHaveLength(1) // only A's
  })
})

describe('sync: idle', () => {
  it('says whether anything of this browser is left to send', async () => {
    vi.useFakeTimers()
    expect(sync.idle()).toBe(true)
    sync.changed(H(1)); expect(sync.idle()).toBe(false)
  })
})

describe('sync: playlists', () => {
  const song = (n, i = 0) => ({ h: H(n), i, title: 'Song ' + n, artist: 'Band' })
  // a second browser with its own storage, paired with the same bridge
  async function browser () {
    vi.stubGlobal('localStorage', new MemStorage())
    const l = await freshLib({ ...memoryBackend(), durable: true })
    const s = createSync({ transport: bridge, lib: l })
    l.onStamp((id, kind) => s.changed(id, kind))
    return { l, s }
  }
  const settled = async b => { await b.l.flush(); await b.s.flush() }

  it('reach the other browser; the last writer wins, and a deleted one does not come back', async () => {
    const a = { l: lib, s: sync }; const b = await browser()
    await a.s.connect({ available: true }); await b.s.connect({ available: true })
    const { id } = await a.l.createPlaylist('Kitchen', [song(1), song(2)])
    await settled(a)
    await b.s.remoteRev(bridge.rev)
    expect(b.l.playlist(id)).toEqual(a.l.playlist(id))
    // both edit: the later one stays, whole
    await a.l.addToPlaylist(id, [song(3)]); await a.l.flush()
    await new Promise(resolve => setTimeout(resolve, 5))
    await b.l.setPlaylistName(id, 'Garden'); await b.l.flush()
    await b.s.flush(); await a.s.flush()
    await a.s.remoteRev(bridge.rev); await b.s.remoteRev(bridge.rev)
    expect(a.l.playlist(id)).toEqual(b.l.playlist(id))
    expect(a.l.playlist(id)).toMatchObject({ name: 'Garden', songs: [song(1), song(2)] })
    // deleted in one; an older copy pushed by a third browser changes nothing
    const old = { ...bridge.docs.get(id) }
    await a.l.deletePlaylist(id); await settled(a)
    await bridge.push({ full: false, items: [old] })
    await b.s.remoteRev(bridge.rev)
    expect(b.l.playlist(id)).toBeNull()
    await b.s.connect({ available: true })
    expect(bridge.docs.get(id)).toMatchObject({ x: 1 })
    a.s.disconnect(); b.s.disconnect()
  })

  it('a full list in Chinese is one the bridge takes', async () => {
    const wide = Array.from({ length: 1000 }, (_, i) => ({ h: H(i), i, title: '\u97f3'.repeat(80), artist: '\u4e50'.repeat(60) }))
    await sync.connect({ available: true })
    const { id } = await lib.createPlaylist('\u97f3\u4e50', wide)
    await lib.flush(); await sync.flush()
    expect(reports).toEqual([])
    expect(bridge.docs.get(id).e).toHaveLength(1000)
  })

  // What pages from before playlists do with one: they know neither the id nor the shape. The same code
  // still runs here for a singleton of the same length that this page does not know.
  it('a page that does not know the document keeps it whole through every path', async () => {
    const ID = '_qlabcdefghijkl'
    const shape = async (u, songs) => { const { makePlaylist } = await import('../js/playlists.js'); return { ...makePlaylist({ id: '_plabcdefghijkl', name: 'Kitchen', songs, now: u }).doc, h: ID } }
    const stored = () => lib.syncDocs().find(d => d.h === ID)
    const one = await shape(5, [song(1)])
    bridge.put(one)
    await sync.connect({ available: true })
    expect(stored()).toEqual(one)
    // changed elsewhere: a torrent more, and once only the order of the same torrents
    const two = await shape(6, [song(1), song(2)])
    bridge.put(two); await sync.remoteRev(bridge.rev)
    expect(stored()).toEqual(two)
    const three = { ...await shape(7, [song(2), song(1)]), e: two.e }
    bridge.put(three); await sync.remoteRev(bridge.rev)
    expect(stored()).toEqual(three)
    // the library is used, exported, imported and emptied, saved and loaded again
    lib.upsert(H(1), { n: 'One' }); lib.setPref('a', 1); await lib.flush()
    const file = await lib.exportJSON()
    expect(file).not.toContain(ID)
    await lib.importJSON(file)
    await lib.applyImport({ put: [], remove: [H(1)], cols: [] })
    lib.clear(); await lib.flush()
    sync.disconnect()
    lib = await freshLib(); wire()
    expect(stored()).toEqual(three)
    // full resync against the same bridge, then one that lost everything
    await sync.connect({ available: true })
    expect(bridge.docs.get(ID)).toEqual(three)
    bridge.reset()
    await sync.connect({ available: true })
    expect(bridge.docs.get(ID)).toEqual(three)
    // and a deletion made elsewhere is kept as one
    bridge.put({ h: ID, u: 9, x: 1 }); await sync.remoteRev(bridge.rev)
    expect(stored()).toEqual({ h: ID, u: 9, x: 1 })
  })
})

describe('sync: file lists', () => {
  it('backs up each full file list once, as an attachment', async () => {
    lib.upsert(H(1), { n: 'a', files: [{ p: 'a.mkv', l: 1 }, { p: 'a.srt', l: 2 }] }); await lib.flush()
    await sync.connect({ available: true })
    expect(bridge.docs.get(H(1) + '.fl').files).toEqual([['a.mkv', 1], ['a.srt', 2]])
    bridge.calls = []
    await sync.connect({ available: true })
    expect(bridge.calls).toEqual(['push']) // the handshake only: the list is not sent again
  })

  it('a new browser restores the file lists of what arrived; nothing else ever reads them back', async () => {
    lib.upsert(H(1), { n: 'a', files: [{ p: 'Movie (2001)/movie.mkv', l: 9e8 }, { p: 'Movie (2001)/movie.srt', l: 2 }] }); await lib.flush()
    await sync.connect({ available: true })
    // a brand-new browser: empty storage, empty detail store
    vi.stubGlobal('localStorage', new MemStorage())
    backend = { ...memoryBackend(), durable: true }
    lib = await freshLib(); wire()
    bridge.calls = []
    await sync.connect({ available: true })
    expect(bridge.calls).toEqual(['push', 'get']) // restored lists count as backed up: nothing to send
    expect(lib.get(H(1)).partial).toBe(false)
    expect(lib.get(H(1)).files.map(f => f.p)).toEqual(['Movie (2001)/movie.mkv', 'Movie (2001)/movie.srt'])
    expect(await backend.get('files', H(1))).toHaveLength(2)
    expect(sync.status().restored).toBe(1)
    bridge.calls = []
    await sync.remoteRev(bridge.rev + 1)
    expect(bridge.calls.includes('get')).toBe(false)
  })

  it('with the switch off, file lists stay in this browser', async () => {
    expect(FILE_LIST_BACKUP).toBe(true)
    wire({ fileLists: false })
    lib.upsert(H(1), { n: 'a', files: [{ p: 'a.mkv', l: 1 }] }); await lib.flush()
    await sync.connect({ available: true })
    expect([...bridge.docs.keys()]).toEqual([H(1)])
  })

  it('a restore that finds no backup leaves the torrent browsable from its index entry', async () => {
    bridge.put({ h: H(1), u: 5, n: 'x', added: 1, opened: 1, fc: 2, mf: [[0, 'x.mkv', 9e8]] })
    await sync.connect({ available: true })
    expect(lib.get(H(1)).partial).toBe(true)
    expect(lib.get(H(1)).files[0].m.type).toBe('movie')
  })
})

describe('sync: what was removed elsewhere', () => {
  it('is told after each connect, and after a pull that brings a removal, also one this browser has already', async () => {
    const onGone = vi.fn()
    const s = wire({ onGone })
    await s.connect({ available: true })
    expect(onGone).toHaveBeenCalledTimes(1)
    bridge.put({ h: H(1), u: 10, n: 'a', added: 1 })
    await s.remoteRev(bridge.rev)
    expect(onGone).toHaveBeenCalledTimes(1)
    bridge.put({ h: H(2), u: Date.now(), x: 1 })
    await s.remoteRev(bridge.rev)
    expect(onGone).toHaveBeenCalledTimes(2)
  })
})

describe('sync: words', () => {
  it('says where the library is kept', () => {
    const now = 10 * 60000
    expect(syncLine(null)).toBe('Stored in this browser only.')
    expect(syncLine({ state: 'synced', at: now }, { bridge: false })).toBe('Stored in this browser only.')
    expect(syncLine({ state: 'local' }, { bridge: true })).toMatch(/browser only: this bridge keeps no library/)
    expect(syncLine({ state: 'readonly' }, { bridge: true })).toMatch(/newer version/)
    expect(syncLine({ state: 'syncing' }, { bridge: true })).toBe('Also stored by the bridge · syncing…')
    expect(syncLine({ state: 'synced', at: now - 3 * 60000 }, { bridge: true, now })).toBe('Also stored by the bridge · synced 3 min ago')
    expect(syncLine({ state: 'retrying', at: 0 }, { bridge: true, now })).toMatch(/not synced yet/)
    expect(syncLine({ state: 'retrying', at: now }, { bridge: true, now })).toMatch(/last synced just now/)
  })

  it('ago, arrivals, batches, backoff', () => {
    expect(ago(0, 30_000)).toBe('just now')
    expect(ago(0, 2 * 3600_000)).toBe('2 h ago')
    expect(ago(0, 3 * 86400_000)).toBe('3 d ago')
    expect(arrivedText(0)).toBeNull()
    expect(arrivedText(5)).toBe('5 torrents arrived from the bridge')
    expect(batches([{ a: 'x'.repeat(10) }, { a: 'x'.repeat(10) }, { a: 'x'.repeat(10) }], 40).map(b => b.length)).toEqual([2, 1])
    expect(batches([])).toEqual([])
    expect(backoff(0)).toBe(2000)
    expect(backoff(20)).toBe(RETRY_MAX)
  })
})

describe('sync: review fixes', () => {
  const via = over => ({ push: b => bridge.push(b), pull: (...a) => bridge.pull(...a), get: id => bridge.get(id), ...over })

  it('a handshake reply that arrives after disconnect is not applied and does not set the status', async () => {
    let answer = null
    wire({ transport: via({ push: () => new Promise(resolve => { answer = resolve }) }) })
    const p = sync.connect({ available: true })
    await vi.waitFor(() => expect(answer).toBeTypeOf('function'))
    sync.disconnect()
    answer({ rev: 3, accepted: 0, rejected: [], items: [{ h: H(9), u: 5, n: 'late', added: 1, opened: 1 }] })
    await p
    expect(lib.has(H(9))).toBe(false)
    expect(sync.status().state).toBe('off')
  })

  it('a push reply that arrives after disconnect is not applied and does not set the status', async () => {
    await sync.connect({ available: true })
    let answer = null
    const t = via({})
    wire({ transport: t })
    await sync.connect({ available: true })
    t.push = () => new Promise(resolve => { answer = resolve })
    lib.upsert(H(1), { n: 'a' }); await lib.flush()
    const p = sync.flush()
    await vi.waitFor(() => expect(answer).toBeTypeOf('function'))
    sync.disconnect()
    answer({ rev: 9, accepted: 0, rejected: [], items: [{ h: H(1), u: Date.now() + 1, n: 'from the past session' }] })
    await p
    expect(lib.get(H(1)).n).toBe('a')
    expect(sync.status().state).toBe('off')
  })

  it('a file-list restore that failed is tried again at the next handshake', async () => {
    lib.upsert(H(1), { n: 'a', files: [{ p: 'Movie (2001)/movie.mkv', l: 9e8 }, { p: 'Movie (2001)/movie.srt', l: 2 }] }); await lib.flush()
    await sync.connect({ available: true })
    vi.stubGlobal('localStorage', new MemStorage())
    backend = { ...memoryBackend(), durable: true }
    lib = await freshLib()
    let fails = 1
    wire({ transport: via({ get: async id => { if (fails-- > 0) throw Object.assign(new Error('bridge responded 500'), { status: 500 }); return bridge.get(id) } }) })
    await sync.connect({ available: true })
    expect(lib.get(H(1)).partial).toBe(true)
    await sync.connect({ available: true })
    expect(lib.get(H(1)).partial).toBe(false)
    expect(sync.status().restored).toBe(1)
  })

  it('a pull that failed is retried even with nothing to push', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    let fails = 1
    wire({ transport: via({ pull: async (...a) => { if (fails-- > 0) throw Object.assign(new Error('bridge responded 500'), { status: 500 }); return bridge.pull(...a) } }) })
    await sync.connect({ available: true })
    bridge.put({ h: H(5), u: 9, n: 'from another browser', added: 1, opened: 1 })
    await sync.remoteRev(bridge.rev)
    expect(sync.status().state).toBe('retrying')
    expect(sync.pending).toBe(0)
    await vi.advanceTimersByTimeAsync(RETRY_MAX)
    await vi.waitFor(() => expect(lib.get(H(5))?.n).toBe('from another browser'))
    expect(sync.status().state).toBe('synced')
  })
})
