import { describe, it, expect, vi } from 'vitest'
import { openIdb, STORES } from '../js/idb.js'
import { createMarkStore, createTexts, withMarks, MARKS, TEXTS, MINE } from '../js/markstore.js'
import { setPlace, setFinished, putMark, takeAway, clearAll, MARK_LIMITS, fromFile } from '../js/bookmarks.js'
import { createSync } from '../js/sync.js'
import { MemStorage } from './storage.js'
import { oldPage } from './old-page.js'
import * as lib from '../js/library.js'

const NOW = 1_800_000_000_000
const SEC = NOW / 1000
const B = 'b'.repeat(40); const FILE = { b: B, i: 2 }; const KEY = B + ':2'
const id = n => '_bm' + n.padEnd(12, 'a')
const other = (h, at, o) => ({ h: id(h), u: at * 1000, k: 1, b: B, i: 2, f: '', ti: '', au: '', ...o })

/** A database with one transaction at a time, whose writes all happen or none. */
function database () {
  const stores = new Map([MARKS, TEXTS].map(s => [s, new Map()]))
  let queue = Promise.resolve()
  const db = { stores, fail: null, txs: 0 }
  db.get = async (s, k) => structuredClone(stores.get(s).get(k))
  db.tx = (names, mode, fn) => {
    const run = async () => {
      db.txs++
      if (db.fail) throw db.fail
      const writes = []
      const look = (s, k) => { const w = writes.findLast(x => x[0] === s && x[1] === k); return w ? w[2] : stores.get(s).get(k) }
      const out = await fn({
        get: async (s, k) => structuredClone(look(s, k)),
        put: async (s, k, v) => { if (mode === 'readonly') throw new Error('readonly'); writes.push([s, k, structuredClone(v)]) },
        del: async (s, k) => { writes.push([s, k, undefined]) },
        keys: async s => [...stores.get(s).keys()]
      })
      for (const [s, k, v] of writes) if (v === undefined) stores.get(s).delete(k); else stores.get(s).set(k, v)
      return out
    }
    const p = queue.then(run, run)
    queue = p.catch(() => {})
    return p
  }
  return db
}
const clock = () => { const c = { t: NOW }; c.now = () => c.t; return c }
async function opened (o = {}) {
  const c = o.clock ?? clock()
  const stamps = []
  const s = createMarkStore({ backend: 'backend' in o ? o.backend : database(), now: c.now, onStamp: (h, k) => stamps.push([h, k]), ...o })
  await s.load(o.moved)
  return { s, c, stamps }
}
const place = (s, c, at = NOW) => s.change(FILE, d => setPlace(d, c, 1000, at))
const mark = (s, name, at = NOW) => s.change(FILE, d => putMark(d, { id: name.padEnd(8, '0'), kind: 1, c0: 5 }, at).doc)
const ids = s => (s.read(FILE)?.m ?? []).map(r => r[0].replace(/0+$/, ''))

describe('before the store was read', () => {
  it('nothing is written and no document is begun', async () => {
    const db = database()
    const s = createMarkStore({ backend: db, now: () => NOW })
    expect([s.ready, place(s, 5), s.read(FILE), s.syncDocs()]).toEqual([false, null, null, []])
    expect(s.applyRemote([other('a', SEC)])).toEqual({ applied: [], refused: [] })
    await s.heard({ ids: [id('a')] }); s.synced(NOW); s.leave(); await s.settled()
    expect([db.txs, db.stores.get(MARKS).size]).toEqual([0, 0])
  })
})

describe('a database that opens late', () => {
  it('is taken when the store is read; without one nothing is kept', async () => {
    const db = database(); const s = createMarkStore({ now: () => NOW })
    await s.load([], db); place(s, 5)
    expect(s.durable).toBe(true)
    await vi.waitFor(() => expect([...db.stores.get(MARKS).values()].some(v => v.pos?.[0] === 5)).toBe(true))
    const none = createMarkStore({ now: () => NOW }); await none.load([], null); expect(none.durable).toBe(false)
  })
})

describe('kept', () => {
  it('a place, and which document is this browser\'s own', async () => {
    const db = database()
    const { s, stamps } = await opened({ backend: db })
    place(s, 5)
    expect(s.read(FILE).own[0]).toBe(5) // at once
    await s.settled()
    const h = db.stores.get(MARKS).get(MINE).m[KEY]
    expect(db.stores.get(MARKS).get(h).pos).toEqual([5, 1000, SEC])
    expect(stamps).toEqual([[h, 'normal']])
    place(s, 5, NOW); place(s, 9, NOW + 1)
    expect(stamps.at(-1)).toEqual([h, 'quiet'])
    await s.settled()
    const again = (await opened({ backend: db })).s
    expect(again.read(FILE).own[0]).toBe(9)
    expect(again.change(FILE, () => null).h).toBe(h)
    expect(again.change(FILE, d => d).h).toBe(h)
    expect(again.change({ b: B, i: 9 }, () => null)).toBe(null)
    expect(again.read({ b: B, i: 9 })).toBe(null)
  })
  it('without a database, or with one that fails: in memory, and it says so', async () => {
    const { s } = await opened({ backend: null })
    place(s, 5); await s.settled()
    expect([s.durable, s.read(FILE).own[0]]).toEqual([false, 5])
    const db = database(); const onFail = vi.fn()
    const two = await opened({ backend: db, onFail })
    expect(two.s.durable).toBe(true)
    db.fail = new Error('full')
    place(two.s, 5); await two.s.settled()
    expect([two.s.durable, two.s.read(FILE).own[0], onFail.mock.calls.length]).toEqual([false, 5, 1])
    db.fail = null
    place(two.s, 6, NOW + 1000); await two.s.settled()
    expect([two.s.durable, (await opened({ backend: db })).s.read(FILE).own[0]]).toEqual([true, 6])
    db.fail = new Error('gone')
    expect((await opened({ backend: db, onFail })).s.ready).toBe(true)
  })
})

describe('two tabs of one browser', () => {
  const tabs = async () => {
    const db = database()
    const ends = []
    const channel = () => { const me = { postMessage: m => ends.filter(e => e !== me).forEach(e => e.heard?.(structuredClone(m))) }; ends.push(me); return me }
    const open = async () => { const ch = channel(); const { s } = await opened({ backend: db, channel: ch }); ch.heard = m => s.heard(m); return s }
    return { db, one: await open(), two: await open() }
  }
  it('begin a book at the same moment: one document, and both marks', async () => {
    const { db, one, two } = await tabs()
    mark(one, 'a'); mark(two, 'b'); place(two, 7, NOW + 2000)
    await one.settled(); await two.settled(); await one.settled()
    expect([...db.stores.get(MARKS).keys()].filter(k => k !== MINE)).toHaveLength(1)
    expect([ids(one), ids(two)]).toEqual([['a', 'b'], ['a', 'b']])
    expect(one.read(FILE).own[0]).toBe(7)
    expect(one.syncDocs()).toEqual(two.syncDocs())
  })
  it('a change while the last one is being stored is stored as well', async () => {
    const { db, one } = await tabs()
    place(one, 1); await Promise.resolve(); await Promise.resolve()
    mark(one, 'late'); await one.settled()
    expect([...db.stores.get(MARKS).values()].find(d => d.k).m).toHaveLength(1)
  })
  it('hears nothing it cannot use', async () => {
    const { db, one } = await tabs()
    await one.heard(); await one.heard({ ids: 5 }); await one.heard({ ids: ['_cols', id('nobody')] })
    db.fail = new Error('x'); await one.heard({ ids: [id('a')] })
    expect(one.read(FILE)).toBe(null)
  })
})

describe('a page that goes', () => {
  it('writes down what is not stored, and the next one joins it with what was stored since', async () => {
    const db = database(); const storage = new MemStorage()
    const a = (await opened({ backend: db, storage })).s
    place(a, 1); await a.settled()
    a.leave()
    expect(storage.length).toBe(0) // nothing waits
    db.fail = new Error('the tab is closing')
    mark(a, 'note', NOW + 1000); a.leave()
    expect(storage.length).toBe(1)
    db.fail = null
    const b = (await opened({ backend: db })).s // it does not know of the note
    place(b, 9, NOW + 5000); await b.settled()
    const c = (await opened({ backend: db, storage, clock: { now: () => NOW + 9000 } })).s
    expect([ids(c), c.read(FILE).own[0], storage.length]).toEqual([['note'], 9, 0])
  })
  it('without a store the note waits for one; a damaged one goes, and a full storage is no error', async () => {
    const storage = new MemStorage(); const db = database()
    db.fail = new Error('x')
    const a = (await opened({ backend: db, storage })).s
    place(a, 3); a.leave()
    storage.setItem('mote:marks-late:x', '{'); storage.setItem('mote:marks-late:y', '{}'); storage.setItem('other', '1')
    const b = (await opened({ backend: db, storage })).s
    expect([b.read(FILE).own[0], storage.length]).toEqual([3, 4])
    db.fail = null
    const c = (await opened({ backend: db, storage })).s
    expect([c.read(FILE).own[0], storage.length]).toEqual([3, 1])
    storage.quota = 0
    db.fail = new Error('x'); place(c, 4, NOW + 1000)
    expect(() => c.leave()).not.toThrow()
  })
  it('its own note goes once all is stored', async () => {
    const storage = new MemStorage()
    const { s } = await opened({ storage })
    place(s, 1); s.leave()
    expect(storage.length).toBe(1)
    await s.settled()
    expect(storage.length).toBe(0)
  })
})

describe('with the bridge', () => {
  it('an older copy of this browser\'s own document is joined, and what it lacks goes out again', async () => {
    const { s, stamps } = await opened()
    mark(s, 'a'); await s.settled()
    const old = structuredClone(s.syncDocs()[0])
    s.change(FILE, d => takeAway(d, [{ id: 'a0000000', at: SEC }], NOW + 1000).doc)
    place(s, 50, NOW + 2000); await s.settled()
    stamps.length = 0
    expect(s.applyRemote([old])).toEqual({ applied: [], refused: [old.h] })
    expect(stamps).toEqual([[old.h, 'normal']])
    expect([ids(s), s.read(FILE).own[0]]).toEqual([[], 50])
    // one with something new in it, from this browser's other tab
    const newer = { ...old, u: old.u + 9000, m: [['zzzzzzzz', 1, 1, 1, SEC, '']] }
    expect(s.applyRemote([newer]).applied).toEqual([old.h])
    expect([ids(s), s.wireDoc(old.h).u > newer.u]).toEqual([['zzzzzzzz'], true])
  })
  it('the same again changes nothing but the stamp; a tombstone nothing at all', async () => {
    const { s, stamps } = await opened()
    place(s, 5); await s.settled(); stamps.length = 0
    const d = s.syncDocs()[0]
    s.applyRemote([{ ...d, u: d.u - 5 }], new Map([[d.h, d.u]])) // held to the bridge's clock
    expect(s.wireDoc(d.h).u).toBe(d.u - 5)
    s.applyRemote([{ ...d, u: d.u - 90 }])
    expect(s.wireDoc(d.h).u).toBe(d.u - 5)
    expect(s.applyRemote([{ h: d.h, u: d.u + 9e9, x: 1 }]).refused).toEqual([d.h])
    expect([s.read(FILE).own[0], stamps.filter(x => x[1] === 'quiet')]).toEqual([5, []])
    expect(s.applyRemote([{ h: id('none'), u: 5, x: 1 }])).toEqual({ applied: [], refused: [] })
  })
  it('exactly what this page has of it, from another tab of it', async () => {
    const { s } = await opened()
    place(s, 5); await s.settled()
    const d = s.syncDocs()[0]
    const more = { ...d, u: d.u + 1000, w: [1, SEC] }
    s.applyRemote([more])
    expect(s.wireDoc(d.h)).toEqual(more)
  })
  it('another browser\'s document: only a newer one, never changed here', async () => {
    const db = database(); const { s, stamps } = await opened({ backend: db })
    const a = other('phone', SEC - 50, { pos: [70, 1000, SEC - 50], m: [['a0000000', 1, 5, 5, SEC - 50, '']] })
    expect(s.applyRemote([a, { h: id('x'), k: 1 }, null].filter(Boolean)).applied).toEqual([a.h])
    expect(s.applyRemote([{ ...a, u: a.u - 5, pos: [1, 1000, SEC - 50] }])).toEqual({ applied: [], refused: [a.h] })
    expect(s.applyRemote([a])).toEqual({ applied: [], refused: [] })
    expect(s.read(FILE)).toMatchObject({ own: null, place: [70, 1000, SEC - 50, ''] })
    s.change(FILE, d => clearAll(d, NOW, SEC))
    expect([s.read(FILE).place, ids(s)]).toEqual([null, []])
    await s.settled()
    expect(db.stores.get(MARKS).get(a.h)).toEqual(a)
    expect(stamps.every(([h]) => h !== a.h)).toBe(true)
  })
  it('what another took away or cleared goes out of this one\'s document', async () => {
    const { s } = await opened()
    mark(s, 'a', NOW - 9000); mark(s, 'b', NOW - 9000); place(s, 5, NOW - 9000); await s.settled()
    s.applyRemote([other('phone', SEC, { g: [['a0000000', SEC - 1]] })]); await s.settled()
    const own = () => s.syncDocs().find(d => d.h !== id('phone'))
    expect(own().m.map(r => r[0])).toEqual(['b0000000'])
    s.applyRemote([other('desk', SEC, { c: SEC - 1 })]); await s.settled()
    expect([own().m, own().pos]).toEqual([undefined, undefined])
  })
  it('an entry of what was taken away goes after 180 days and a finished sync, and stays gone', async () => {
    const db = database(); const c = clock(); const { s } = await opened({ backend: db, clock: c })
    mark(s, 'a'); s.change(FILE, d => takeAway(d, [{ id: 'a0000000', at: SEC }], NOW).doc); await s.settled()
    s.synced(c.t + 1000); await s.settled()
    expect(s.syncDocs()[0].g).toHaveLength(1)
    c.t += (MARK_LIMITS.keep + 99) * 1000
    const again = await opened({ backend: db, clock: c })
    await again.s.settled()
    expect(again.s.syncDocs()[0].g).toBe(undefined)
    expect((await opened({ backend: db, clock: c })).s.syncDocs()[0].g).toBe(undefined)
    again.s.synced(c.t); again.s.synced(c.t + 5); await again.s.settled()
    expect(db.stores.get(MARKS).get(MINE).t).toBe(c.t)
  })
  it('a later form of the document is kept, sent on and not read', async () => {
    const db = database(); const { s } = await opened({ backend: db })
    const d = { h: id('later'), u: 5, k: 2, new: 'form' }
    expect(s.applyRemote([d]).applied).toEqual([d.h])
    await s.settled()
    const again = (await opened({ backend: db })).s
    expect([again.wireDoc(d.h), again.read(FILE), again.syncDocs()]).toEqual([d, null, [d]])
    expect(again.applyRemote([{ ...d, u: 4, new: 'older' }]).refused).toEqual([d.h])
  })
  it('takes over what an older page keeps in the index', async () => {
    const db = database()
    const a = other('phone', SEC - 50, { pos: [70, 1000, SEC - 50] })
    const first = (await opened({ backend: db })).s
    place(first, 5); await first.settled()
    const mine = first.syncDocs()[0]
    const { s } = await opened({ backend: db, moved: [a, { ...mine, u: mine.u + 5, w: [1, SEC] }, { h: id('bad') }] })
    await s.settled()
    expect([s.read(FILE).own[0], s.read(FILE).other[0], s.read(FILE).w]).toEqual([5, 70, [1, SEC]])
    expect(db.stores.get(MARKS).get(mine.h).w).toEqual([1, SEC])
    expect(db.stores.get(MARKS).has(a.h)).toBe(true)
  })
  it('beside the library: sync sends and takes both kinds, each to its own', async () => {
    const { s } = await opened()
    place(s, 5)
    const torrent = { h: B, u: 3, t: [0] }
    const fake = { status: () => ({ readOnly: fake.ro }), syncDocs: () => [torrent], wireDoc: h => h === B ? torrent : null, applyRemote: vi.fn(docs => ({ applied: docs.map(d => d.h), arrived: 1, arrivedIds: [B] })) }
    const both = withMarks(fake, s)
    const own = both.syncDocs()[1]
    expect([both.wireDoc(own.h), both.wireDoc(B), both.wireDoc(id('none'))]).toEqual([own, { h: B, u: 3 }, null])
    expect(both.applyRemote([torrent, other('phone', SEC, { pos: [1, 2, SEC] })])).toEqual({ applied: [B, id('phone')], arrived: 1, arrivedIds: [B], refused: [] })
    fake.ro = true
    expect(both.applyRemote([other('tablet', SEC)]).applied).toEqual([])
    expect(both.applyRemote(null).applied).toEqual([])
    const sent = []
    fake.ro = false
    const sync = createSync({ transport: { push: async b => { sent.push(...b.items); return { rev: 1, items: [], rejected: [] } } }, lib: { ...both, needsBackup: () => [] } })
    await sync.connect({ available: true })
    expect(sent.map(d => d.h)).toContain(own.h)
  })
})

describe('a library file', () => {
  it('brings the places to another browser, once', async () => {
    const a = (await opened()).s; place(a, 5); a.change({ b: B, i: 3 }, d => putMark(d, { id: 'aaaaaaaa', kind: 1, c0: 1 }, NOW).doc)
    const rows = a.toFile()
    expect(rows.map(r => r.i)).toEqual([2])
    const b = (await opened()).s
    expect([b.fromFile(fromFile(rows, NOW)), b.read(FILE).own[0]]).toEqual([1, 5])
    expect(b.fromFile(fromFile(rows, NOW))).toBe(0)
    b.change(FILE, d => setFinished(d, true, NOW + 5000))
    expect(b.copies({ b: B, i: 7 }, '')).toEqual([])
  })
  it('finds other copies of the same words', async () => {
    const { s } = await opened()
    s.change(FILE, d => ({ ...setPlace(d, 5, 10, NOW), f: 'f'.repeat(32) }))
    expect(s.copies({ b: B, i: 7 }, 'f'.repeat(32)).map(t => t.place[0])).toEqual([5])
    expect(s.copies(FILE, 'f'.repeat(32))).toEqual([])
  })
})

describe('the store of what was worked out', () => {
  it('keeps the newest records', async () => {
    const db = database(); const t = createTexts(db, 2)
    for (const [k, at] of [['a', 5], ['b', 3], ['c', 9]]) await t.write(k, { at })
    await t.write('c', { at: 10 })
    expect([...db.stores.get(TEXTS).keys()].sort()).toEqual(['a', 'c'])
    expect([await t.read('c'), await t.read('b')]).toEqual([{ at: 10 }, null])
    db.fail = new Error('full'); await t.write('d', { at: 1 }); await t.write('d', null)
    const none = createTexts(null); await none.write('a', { at: 1 })
    expect(await none.read('a')).toBe(null)
    expect(await createTexts({ get: async () => { throw new Error('x') } }).read('a')).toBe(null)
  })
  it('both stores are made in the database of a page from before them', async () => {
    const made = new Set(STORES.filter(s => s !== MARKS && s !== TEXTS)); let version = 2
    const factory = { open (_, v) { const r = {}; queueMicrotask(() => { r.result = { get version () { return version }, close () {}, objectStoreNames: { contains: s => made.has(s) }, createObjectStore: s => made.add(s) }; if (v > version) { version = v; r.onupgradeneeded() } r.onsuccess() }); return r } }
    await openIdb(factory)
    expect([version, made.has(MARKS), made.has(TEXTS), made.size]).toEqual([3, true, true, STORES.length])
  })
})

describe('a page from before 0.12.0', () => {
  it('keeps such a document untouched, and this page moves it out', async () => {
    const old = oldPage('bridge-v0.10.2')
    const storage = new MemStorage(); vi.stubGlobal('localStorage', storage)
    try {
      const page = await old.load('library.js')
      page.configure({ backend: null }); await page.load()
      const d = other('phone', 1000, { pos: [5, 9, 999], m: [['a0000000', 2, 1, 5, 999, 'the lamp', 'a note']], g: [['b0000000', 9]] })
      page.applyRemote([d])
      page.setPref('x', 1); await page.flush()
      expect(page.syncDocs()).toContainEqual(d)
      lib.configure({ backend: null }); await lib.load()
      expect(lib.syncDocs().some(x => x.h === d.h)).toBe(false)
      const moved = lib.indexedMarks()
      expect(moved).toEqual([d])
      lib.dropMarks(moved); await lib.flush()
      expect(lib.indexedMarks()).toEqual([])
      const again = await old.load('library.js')
      again.configure({ backend: null }); await again.load()
      expect(again.syncDocs().some(x => x.h === d.h)).toBe(false)
    } finally { vi.unstubAllGlobals(); old.remove() }
  })
})
