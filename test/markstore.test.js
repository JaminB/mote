import { describe, it, expect, vi } from 'vitest'
import { openIdb, STORES } from '../js/idb.js'
import { DETAILS, LOOKED, createMarkStore, createTexts, withMarks, MARKS, TEXTS, MINE } from '../js/markstore.js'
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
    place(s, 5); await s.settled()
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
  it('what a file says of itself and the note of a look through are counted apart, and take no place from a book that was read', async () => {
    const db = database(); const t = createTexts(db, 2); const d = createTexts(db, 2, DETAILS.mine)
    await t.write(LOOKED, { at: 1, none: [] })
    for (const i of [0, 1, 2]) await d.write(DETAILS.key('a', i), { at: i })
    for (const i of [0, 1]) await t.write('a:' + i, { at: 9 })
    await t.write(LOOKED, { at: 2, none: ['x'] })
    expect([...db.stores.get(TEXTS).keys()].sort()).toEqual(['a:0', 'a:1', 'd:a:1', 'd:a:2', LOOKED])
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

describe('a document this page cannot read', () => {
  const grown = d => ({ ...d, k: 2, u: d.u + 5000, m: { all: 'in another form' } })
  const at = (db, h) => db.stores.get(MARKS).get(h)
  const mine = db => at(db, MINE).m[KEY]
  /** A browser with a place, whose document a later version then wrote. */
  async function later () {
    const db = database(); const a = (await opened({ backend: db })).s
    mark(a, 'old'); place(a, 5); await a.settled()
    const h = mine(db); const two = grown(at(db, h))
    return { db, a, h, two, put: () => db.stores.get(MARKS).set(h, structuredClone(two)) }
  }
  it('an old tab that turns a page leaves it, and goes on in a new document', async () => {
    const { db, a, h, two, put } = await later(); put()
    place(a, 9, NOW + 9000); await a.settled()
    expect(at(db, h)).toEqual(two)
    expect(mine(db)).not.toBe(h)
    expect([at(db, mine(db)).pos[0], ids(a), a.read(FILE).own[0]]).toEqual([9, ['old'], 9])
    expect([a.wireDoc(h), a.syncDocs().filter(d => d.h === h)]).toEqual([two, [two]]) // and that is what goes to the bridge
    place(a, 10, NOW + 99000); await a.settled()
    expect([at(db, h), at(db, mine(db)).pos[0], db.stores.get(MARKS).size]).toEqual([two, 10, 3])
  })
  it('a page that went back a version, and one that finds garbage', async () => {
    for (const bad of [null, { h: 'x' }, 7]) {
      const { db, h, two, put } = await later(); put()
      if (bad) db.stores.get(MARKS).set(h, bad)
      const b = (await opened({ backend: db })).s
      expect(b.read(FILE)).toBe(null)
      place(b, 9, NOW + 9000); await b.settled()
      expect(at(db, h)).toEqual(bad ?? two)
      expect((await opened({ backend: db })).s.read(FILE).own[0]).toBe(9)
    }
  })
  it('what a closing page left, of either form', async () => {
    const { db, h, two, put } = await later(); put()
    const storage = new MemStorage()
    storage.setItem('mote:marks-late:a', JSON.stringify([other(h.slice(3), SEC, { pos: [77, 1000, SEC + 9] })]))
    const note = JSON.stringify([{ ...two, u: two.u + 1 }]); storage.setItem('mote:marks-late:b', note)
    const b = (await opened({ backend: db, storage })).s
    expect([at(db, h), b.read(FILE).own[0], at(db, mine(db)).pos[0]]).toEqual([two, 77, 77])
    expect([storage.getItem('mote:marks-late:a'), storage.getItem('mote:marks-late:b')]).toEqual([null, note]) // the later version's waits for it
  })
  it('another tab says it is there: what this one has goes on by itself', async () => {
    const { db, a, h, two, put } = await later(); put()
    db.fail = null; place(a, 8, NOW + 1); await a.heard({ ids: [h] }); await a.settled()
    expect([at(db, h), at(db, mine(db)).pos[0], ids(a)]).toEqual([two, 8, ['old']])
    expect(mine(db)).not.toBe(h)
  })
  it('the bridge brings it, also while a page is being stored', async () => {
    for (const busy of [false, true]) {
      const { db, a, h, two } = await later()
      if (busy) { place(a, 8, NOW + 1); await Promise.resolve() }
      expect(a.applyRemote([two])).toEqual({ applied: [h], refused: [] })
      expect(a.wireDoc(h)).toEqual(two)
      place(a, 9, NOW + 9000); await a.settled()
      expect([at(db, h), at(db, mine(db)).pos[0], ids(a)]).toEqual([two, 9, ['old']])
      const again = (await opened({ backend: db })).s
      expect([again.read(FILE).own[0], again.wireDoc(h)]).toEqual([9, two])
    }
  })
  it('an older page\'s index, and an import', async () => {
    const { db, h, two } = await later()
    const b = (await opened({ backend: db, moved: [two] })).s
    await b.settled()
    expect(at(db, h)).toEqual(two)
    b.fromFile(fromFile([{ b: B, i: 2, pos: [40, 900, SEC - 9] }])); await b.settled()
    expect(at(db, h)).toEqual(two)
  })
  it('what a later version added to the record of which are this browser\'s own stays', async () => {
    const { db, a } = await later()
    db.stores.get(MARKS).set(MINE, { ...at(db, MINE), name: 'Desk' })
    place(a, 9, NOW + 9000); await a.settled(); a.synced(NOW); await a.settled()
    expect(at(db, MINE)).toMatchObject({ name: 'Desk', t: NOW })
  })
  it('a tab that writes about one book does not undo where another moved on with a second', async () => {
    const { db, a, h, two, put } = await later()
    const b = (await opened({ backend: db })).s; put()
    place(a, 9, NOW + 9000); await a.settled()
    b.change({ b: B, i: 7 }, d => setPlace(d, 1, 9, NOW)); await b.settled()
    expect(mine(db)).not.toBe(h)
    place(b, 11, NOW + 99000); await b.settled()
    expect([at(db, h), at(db, mine(db)).pos[0], db.stores.get(MARKS).size]).toEqual([two, 11, 4])
  })
})

describe('this browser\'s own documents', () => {
  it('without the database none is sent: it would be another at every start', async () => {
    const bridge = new Map()
    for (let i = 0; i < 30; i++) {
      const { s, stamps } = await opened({ backend: null, storage: new MemStorage() })
      s.applyRemote([...bridge.values()]); place(s, i, NOW + i * 1000); await s.settled()
      for (const d of s.syncDocs()) bridge.set(d.h, d)
      expect([s.read(FILE).own[0], stamps]).toEqual([i, []])
    }
    expect(bridge.size).toBe(0)
  })
  it('one that could not be stored is sent once it is', async () => {
    const db = database(); const { s, stamps } = await opened({ backend: db })
    db.fail = new Error('full'); place(s, 5); await s.settled()
    expect([s.syncDocs(), stamps]).toEqual([[], []])
    db.fail = null; place(s, 6, NOW + 1000); await s.settled()
    const [d] = s.syncDocs()
    expect([d.pos[0], s.wireDoc(d.h), stamps]).toEqual([6, d, [[d.h, 'normal']]])
  })
  it('going back and forth between two versions stays in the same two, also with a tab left open', async () => {
    for (const open of [false, true]) {
      const db = database(); const m = db.stores.get(MARKS); let s = null
      for (let i = 0; i < 30; i++) {
        if (!s || !open) s = (await opened({ backend: db })).s
        if (i) expect(s.read(FILE).own[0]).toBe(i - 1)
        place(s, i, NOW + i * 9000); await s.settled()
        const was = m.get(MINE) // the later version: it goes on in its own, and says so
        m.set(id('later'), { h: id('later'), u: NOW + i * 9000 + 1, k: 2, b: B, i: 2 }); m.set(MINE, { ...was, m: { ...was.m, [KEY]: id('later') } })
        if (open) await s.heard({ ids: [id('later')] })
      }
      expect([open, m.size]).toEqual([open, 3])
      expect(s.syncDocs()).toHaveLength(2)
    }
  })
  it('another browser\'s document with a time beyond the horizon is stored without it', async () => {
    const db = database(); const { s } = await opened({ backend: db })
    const far = other('phone', SEC, { pos: [70, 1000, 9999999999] })
    s.applyRemote([far]); place(s, 5); await s.settled()
    expect([db.stores.get(MARKS).get(far.h), s.read(FILE).place[0]]).toEqual([{ ...far, pos: [70, 1000, 1] }, 5])
  })
})

describe('stamps of a wrong clock', () => {
  const YEAR = 365 * 86400000
  it('a bridge whose clock is behind lowers the stamp, and nothing in the document changes', async () => {
    const db = database(); const { s } = await opened({ backend: db })
    mark(s, 'a'); place(s, 5); await s.settled()
    const d = s.syncDocs()[0]
    s.applyRemote([{ ...d, u: d.u - 9 * YEAR }], new Map([[d.h, d.u]])); await s.settled()
    const again = (await opened({ backend: db })).s
    expect({ ...again.wireDoc(d.h), u: 0 }).toEqual({ ...d, u: 0 })
    again.change(FILE, x => takeAway(x, [{ id: 'a0000000', at: SEC }], NOW + 5000).doc); await again.settled()
    expect(ids((await opened({ backend: db })).s)).toEqual([])
  })
  it('the bridge holds this browser\'s document with a stamp far ahead and takes no newer one: it goes on under another id', async () => {
    const db = database(); const { s, stamps } = await opened({ backend: db })
    mark(s, 'a'); place(s, 5); await s.settled()
    const stuck = { ...s.syncDocs()[0], u: NOW + YEAR }
    s.applyRemote([stuck]); place(s, 9, NOW + 5000); await s.settled()
    const now = s.syncDocs()[0]
    expect(now.u).toBe(NOW + YEAR + 1)
    stamps.length = 0
    s.applyRemote([stuck], new Map([[now.h, now.u]])); await s.settled()
    const fresh = s.syncDocs().find(d => d.h !== stuck.h)
    expect([fresh.u, fresh.pos[0], fresh.m.length, s.read(FILE).own[0], s.read(FILE).place[0]]).toEqual([NOW, 9, 1, 9, 9])
    expect(stamps[0]).toEqual([fresh.h, 'normal'])
    expect(s.wireDoc(stuck.h)).toEqual(stuck)
    const again = (await opened({ backend: db })).s
    expect([again.change(FILE, () => null).h, again.read(FILE).own[0]]).toEqual([fresh.h, 9])
  })
  it('another browser\'s document with such a stamp is replaced by what the bridge has', async () => {
    const db = database(); const { s } = await opened({ backend: db })
    s.applyRemote([other('phone', SEC + YEAR / 1000, { pos: [1, 9, SEC] })]); await s.settled()
    const right = other('phone', SEC, { pos: [2, 9, SEC + 1] })
    expect(s.applyRemote([right]).applied).toEqual([right.h]); await s.settled()
    expect(db.stores.get(MARKS).get(right.h)).toEqual(right)
  })
})

describe('a clock 21 years ahead, put right later', () => {
  const DAY = 86400000; const FAR = NOW + 21 * 365.25 * DAY
  const stored = db => db.stores.get(MARKS).get(db.stores.get(MARKS).get(MINE).m[KEY])
  const right = (day, o) => other('phone', SEC + day * 86400, { pos: [70, 1000, SEC + day * 86400], m: [['p0000000', 1, 5, 5, SEC + 50, '']], ...o })
  /** A browser that cleared the book and read on while its clock was ahead. */
  async function ahead (o = {}) {
    const db = database(); const c = clock(); c.t = FAR
    const a = await opened({ backend: db, clock: c, ...o })
    a.s.change(FILE, d => clearAll(d, c.t)); await a.s.settled()
    return { db, c, a: a.s }
  }
  const holds = (s, day) => { s.applyRemote([right(day)]); expect([day, s.read(FILE).c, s.read(FILE).place[0], ids(s)]).toEqual([day, 0, 70, ['p']]) }
  it('its own document loses the time at the next start, and nothing wakes up, whenever that is', async () => {
    for (const first of [0, 1, 370]) {
      const { db, c } = await ahead()
      for (const day of [first, 380, 400]) {
        c.t = NOW + day * DAY
        const { s } = await opened({ backend: db, clock: c })
        await s.settled()
        expect(stored(db).c).toBe(undefined)
        holds(s, day); await s.settled()
      }
    }
  })
  it('a page that stayed open, a second tab, and the note of one that closed', async () => {
    const { db, c, a } = await ahead()
    const storage = new MemStorage()
    c.t = NOW
    const { s } = await opened({ backend: db, clock: c }); mark(s, 'b', NOW); await s.settled()
    await a.heard({ ids: [stored(db).h] })
    expect([a.read(FILE).c, ids(a)]).toEqual([0, ['b']])
    place(a, 9, NOW + 1000); await a.settled()
    expect([stored(db).c, stored(db).m.length, stored(db).pos[0]]).toEqual([undefined, 1, 9])
    storage.setItem('mote:marks-late:a', JSON.stringify([{ ...stored(db), u: FAR, c: FAR / 1000, pos: undefined, m: undefined }]))
    c.t = NOW + 370 * DAY
    const late = (await opened({ backend: db, clock: c, storage })).s
    expect([late.read(FILE).c, ids(late), stored(db).c]).toEqual([0, ['b'], undefined])
  })
  it('while it is still wrong: the bridge\'s answer settles it, in the store and in the other tab too', async () => {
    const ends = []
    const channel = () => { const me = { postMessage: m => ends.filter(e => e !== me).forEach(e => e.heard?.(structuredClone(m))) }; ends.push(me); return me }
    const one = channel(); const two = channel()
    const { db, c, a } = await ahead({ channel: one }); one.heard = m => a.heard(m)
    const b = (await opened({ backend: db, clock: c, channel: two })).s; two.heard = m => b.heard(m)
    const d = a.syncDocs()[0]
    expect(b.read(FILE).c).toBe(FAR / 1000)
    a.applyRemote([{ ...d, u: NOW }], new Map([[d.h, d.u]])); await a.settled(); await b.settled()
    expect([a.read(FILE).c, stored(db).c, b.read(FILE).c]).toEqual([0, undefined, 0])
    c.t = FAR + 370 * DAY
    place(b, 3, c.t); await b.settled(); await a.settled()
    const phone = (await opened({ clock: { now: () => NOW + 370 * DAY } })).s // what the bridge then has of it
    phone.applyRemote([{ ...b.syncDocs()[0], u: NOW + 370 * DAY }])
    holds(phone, 370)
  })
  it('another device that took it in, and a new one a year later', async () => {
    const db = database(); const c = clock()
    for (const u of [NOW, FAR]) {
      const raw = { ...other('broken', SEC, { c: FAR / 1000 }), u }
      for (const day of [1, 100, 300, 370, 400]) {
        c.t = NOW + day * DAY
        for (const backend of [db, database()]) {
          const { s } = await opened({ backend, clock: c })
          s.applyRemote([raw]); mark(s, 'a', c.t); holds2(s, day); await s.settled()
          expect(backend.stores.get(MARKS).get(raw.h).c).toBe(undefined)
        }
      }
    }
    function holds2 (s, day) { expect([day, s.read(FILE).c, ids(s)]).toEqual([day, 0, ['a']]) }
  })
})

describe('many books', () => {
  it('are read in steps that grow as their number does, not as its square', async () => {
    const steps = async n => {
      const db = database(); const m = {}
      for (let i = 0; i < n; i++) { const h = '_bm' + Array.from(String(i).padStart(12, '0'), c => 'abcdefghij'[c]).join(''); m[B + ':' + i] = h; db.stores.get(MARKS).set(h, { h, u: NOW, k: 1, b: B, i, f: '', ti: '', au: '', pos: [1, 9, SEC] }) }
      db.stores.get(MARKS).set(MINE, { m, t: NOW })
      let seen = 0
      const spies = ['filter', 'includes', 'map', 'flatMap', 'find', 'some'].map(k => { const real = Array.prototype[k]; return vi.spyOn(Array.prototype, k).mockImplementation(function (...a) { seen += this.length; return real.apply(this, a) }) })
      const from = Array.from; Array.from = (x, ...a) => { const out = from(x, ...a); seen += out.length; return out }
      const s = createMarkStore({ backend: db, now: () => NOW })
      try { await s.load(); s.read(FILE); s.toFile() } finally { for (const x of spies) x.mockRestore(); Array.from = from }
      expect(s.syncDocs()).toHaveLength(n)
      return seen
    }
    const few = await steps(100); const many = await steps(400)
    expect(few).toBeGreaterThan(100)
    expect(many / few).toBeLessThan(5)
  })
})
