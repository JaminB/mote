import { describe, it, expect } from 'vitest'
import { createPluginStore, pluginMemory, STORAGE_LIMITS } from '../js/plugin-store.js'
import { openIdb, STORES, PLUGIN_STORES } from '../js/idb.js'
import { STORES as DETAIL_STORES } from '../js/detail.js'
import { STORE as MEDIA_STORE } from '../js/mediainfo.js'

// One transaction on Map stores: its changes are seen only after the commit; one that throws or is aborted leaves nothing.
// They wait for each other, as readwrite ones over the same stores do.
let line = Promise.resolve()
function fakeTx (stores, names, failPut = null) {
  names = [].concat(names)
  if (names.some(n => !stores.has(n))) throw new Error('NotFoundError')
  const tx = { error: null }
  let own = null; let open = 0; let over = false; let free
  const waiting = []
  const before = line
  line = new Promise(resolve => { free = resolve })
  before.then(() => { own = new Map(names.map(n => [n, new Map(stores.get(n))])); for (const go of waiting.splice(0)) go() })
  const end = fn => { if (over) return; over = true; fn(); free() }
  // it commits once nothing was asked for in the turn after its last answer
  const settle = () => setTimeout(() => { if (!open) end(() => { for (const [n, m] of own) { stores.get(n).clear(); for (const [k, v] of m) stores.get(n).set(k, v) } tx.oncomplete?.() }) }, 0)
  const fail = err => end(() => { tx.error = err; tx.onabort?.(); tx.onerror?.() })
  tx.abort = () => fail(new Error('aborted'))
  const req = fn => {
    if (over) throw new Error('TransactionInactiveError')
    const r = {}; open++
    const go = () => queueMicrotask(() => {
      if (over) return
      try { r.result = fn() } catch (err) { r.error = err; r.onerror?.(); return fail(err) }
      r.onsuccess?.(); open--; settle()
    })
    if (own) go(); else waiting.push(go)
    return r
  }
  tx.objectStore = n => ({
    get: k => req(() => own.get(n).get(k)),
    put: (v, k) => { if (v?.uncloneable) throw new Error('DataCloneError'); return req(() => { if (failPut?.(n, k)) throw new Error('QuotaExceededError'); own.get(n).set(k, v) }) },
    delete: k => req(() => own.get(n).delete(k)),
    getAllKeys: () => req(() => [...own.get(n).keys()])
  })
  return tx
}

// An IndexedDB fake with versions: open() without a version opens the current one; a higher version
// runs onupgradeneeded; a lower one fails with VersionError, as browsers do.
function versionedIdb () {
  const dbs = new Map() // name -> { version, stores: Map }
  const later = fn => queueMicrotask(fn)
  const handle = rec => ({
    get version () { return rec.version },
    objectStoreNames: { contains: n => rec.stores.has(n) },
    createObjectStore: n => { rec.stores.set(n, new Map()) },
    closed: false,
    close () { this.closed = true },
    transaction: names => fakeTx(rec.stores, names)
  })
  return {
    dbs,
    opens: [],
    open (name, version) {
      this.opens.push(version)
      const req = {}
      later(() => {
        let rec = dbs.get(name)
        const fresh = !rec
        if (!rec) { rec = { version: 0, stores: new Map() }; dbs.set(name, rec) }
        const want = version ?? (fresh ? 1 : rec.version)
        if (want < rec.version) { req.error = new Error('VersionError'); req.onerror?.(); return }
        req.result = handle(rec)
        if (want > rec.version) { rec.version = want; req.onupgradeneeded?.() }
        req.onsuccess?.()
      })
      return req
    }
  }
}

const H = 'a'.repeat(40)

describe('idb: upgrading the existing database', () => {
  it('adds the plugin stores to a version 1 database and keeps its file lists and thumbnails', async () => {
    const f = versionedIdb()
    // what the current site leaves behind: version 1 with the detail stores and data in them
    const v1 = await openIdb(f, { stores: DETAIL_STORES })
    await v1.put('files', H, [['a.mkv', 10]])
    await v1.put('art', H, { e: 'data:x' })
    expect(f.dbs.get('mote').version).toBe(1)

    const be = await openIdb(f)
    expect(f.dbs.get('mote').version).toBe(2)
    expect(f.opens).toEqual([undefined, undefined, 2])
    expect(STORES.every(s => f.dbs.get('mote').stores.has(s))).toBe(true)
    expect(await be.get('files', H)).toEqual([['a.mkv', 10]])
    expect(await be.get('art', H)).toEqual({ e: 'data:x' })
    await be.put('plugins', 'org.x.y', { id: 'org.x.y' })

    // opening again changes nothing; an older page asking only for its own stores opens it as it is
    await openIdb(f)
    expect(f.dbs.get('mote').version).toBe(2)
    const old = await openIdb(f, { stores: DETAIL_STORES })
    expect(await old.get('files', H)).toEqual([['a.mkv', 10]])
  })

  it('adds the store for looked-up film, show and album info to a database that has the books store, keeping everything', async () => {
    const f = versionedIdb()
    // what the site left behind before this store existed: every other store, with data in them
    const before = STORES.filter(s => s !== MEDIA_STORE)
    const old = await openIdb(f, { stores: before })
    await old.put('files', H, [['a.mkv', 10]])
    await old.put('books', 'book:x', { v: 1, at: 1, miss: 1 })
    await old.put('plugins', 'org.x.y', { id: 'org.x.y' })
    const v = f.dbs.get('mote').version
    expect(f.dbs.get('mote').stores.has(MEDIA_STORE)).toBe(false)

    const be = await openIdb(f)
    expect(f.dbs.get('mote').version).toBe(v + 1)
    expect(STORES).toContain(MEDIA_STORE)
    expect(f.dbs.get('mote').stores.has(MEDIA_STORE)).toBe(true)
    expect(await be.get('files', H)).toEqual([['a.mkv', 10]])
    expect(await be.get('books', 'book:x')).toEqual({ v: 1, at: 1, miss: 1 })
    expect(await be.get('plugins', 'org.x.y')).toEqual({ id: 'org.x.y' })
    await be.put(MEDIA_STORE, 'movie:a', { v: 1 })
    expect(await be.get(MEDIA_STORE, 'movie:a')).toEqual({ v: 1 })
    // the page before this one still opens it as it is
    const back = await openIdb(f, { stores: before })
    expect(await back.get('books', 'book:x')).toEqual({ v: 1, at: 1, miss: 1 })
    expect(f.dbs.get('mote').version).toBe(v + 1)
  })

  it('creates every store in a new database at once', async () => {
    const f = versionedIdb()
    await openIdb(f)
    expect(f.dbs.get('mote').version).toBe(1)
    expect([...f.dbs.get('mote').stores.keys()].sort()).toEqual([...STORES].sort())
    expect(PLUGIN_STORES).toEqual(['plugins', 'pdata', 'pmeta'])
  })

  it('gives up after a few upgrade attempts', async () => {
    const f = versionedIdb()
    const stubborn = { open: (n, v) => { const r = f.open(n, v); return new Proxy(r, { set (t, k, val) { t[k] = k === 'onupgradeneeded' ? () => {} : val; return true } }) } }
    expect(await openIdb(stubborn)).toBeNull()
  })
})

describe('plugin-store', () => {
  const rec = (id, installed) => ({ id, installed, version: '1.0.0' })

  it('lists, reads, writes and removes plugins in install order', async () => {
    const s = createPluginStore(null)
    expect(s.durable).toBe(false)
    await s.put(rec('org.b.x', 2))
    await s.put(rec('org.a.x', 2))
    await s.put(rec('org.c.x', 1))
    expect((await s.list()).map(r => r.id)).toEqual(['org.c.x', 'org.a.x', 'org.b.x'])
    expect(await s.get('org.a.x')).toMatchObject({ id: 'org.a.x' })
    expect(await s.get('nope')).toBeNull()
    await s.kv('org.a.x').set('k', 1)
    await s.host('org.a.x').set('memo', { v: 1 })
    await s.kv('org.b.x').set('k', 2)
    await s.remove('org.a.x')
    expect(await s.get('org.a.x')).toBeNull()
    expect(await s.kv('org.a.x').get('k')).toBeNull()
    expect(await s.host('org.a.x').get('memo')).toBeNull()
    expect(await s.kv('org.b.x').get('k')).toBe(2)
  })

  it('skips damaged records', async () => {
    const be = pluginMemory()
    await be.put('plugins', 'org.a.x', { id: 'org.other.x' })
    await be.put('plugins', 'org.b.x', null)
    expect(await createPluginStore(be).list()).toEqual([])
  })

  it('keeps each plugin to its own keys and its quota', async () => {
    const s = createPluginStore(null)
    const kv = s.kv('org.a.x')
    expect(await kv.set('a', { x: [1, 2] })).toBe(true)
    expect(await kv.get('a')).toEqual({ x: [1, 2] })
    expect(await kv.get('none')).toBeNull()
    expect(await s.kv('org.a.xy').keys()).toEqual([]) // a longer id is not a prefix match
    await kv.set('b', 'text')
    expect(await kv.keys()).toEqual(['a', 'b'])
    expect((await kv.usage()).keys).toBe(2)
    await kv.delete('b')
    expect(await kv.keys()).toEqual(['a'])
    for (const k of ['', 'x'.repeat(129), 'a\u0001b', 5, 'tab\there']) await expect(kv.set(k, 1)).rejects.toThrow('printable text')
    await expect(kv.set('u', undefined)).rejects.toThrow('must be JSON')
    await expect(kv.set('f', () => 1)).rejects.toThrow('must be JSON')
    await expect(kv.set('big', 'x'.repeat(STORAGE_LIMITS.value))).rejects.toThrow('larger than 1 MiB')
    for (let i = 0; i < 5; i++) await kv.set('fill' + i, 'x'.repeat(STORAGE_LIMITS.value - 100))
    await expect(kv.set('more', 'x'.repeat(200000))).rejects.toThrow('storage is full')
    await kv.set('fill0', 'small') // replacing a value counts its new size only
  })

  it('cannot pass its quota with writes made at the same time', async () => {
    const s = createPluginStore(pluginMemory())
    const kv = s.kv('org.a.x')
    const all = await Promise.allSettled(Array.from({ length: 32 }, (_, i) => kv.set('k' + i, 'x'.repeat(STORAGE_LIMITS.value - 100))))
    expect(all.filter(r => r.status === 'fulfilled')).toHaveLength(5)
    expect((await kv.usage()).bytes).toBeLessThanOrEqual(STORAGE_LIMITS.bytes)
    const failing = createPluginStore({ ...pluginMemory(), put: async () => { throw new Error('disk') } }).kv('org.b.x')
    await expect(failing.set('a', 1)).rejects.toThrow('disk')
    expect((await failing.usage()).keys).toBe(0) // the reservation is given back
  })

  it('caps the number of keys', async () => {
    const s = createPluginStore(null)
    const kv = s.kv('org.a.x')
    for (let i = 0; i < STORAGE_LIMITS.keys; i++) await kv.set('k' + i, 1)
    await expect(kv.set('one-more', 1)).rejects.toThrow('more than 1000 keys')
    await kv.set('k1', 2)
  })

  it('counts what was stored before this visit', async () => {
    const be = pluginMemory()
    await createPluginStore(be).kv('org.a.x').set('k', 'v')
    await createPluginStore(be).host('org.a.x').set('memo', 1)
    await be.put('pdata', 5, 'odd key')
    const usage = await createPluginStore(be).kv('org.a.x').usage()
    expect(usage).toEqual({ bytes: 3 + 'org.a.x\n'.length + 1, limit: STORAGE_LIMITS.bytes, keys: 1 })
  })

  it('keeps repositories and sync notes in pmeta', async () => {
    const s = createPluginStore(null)
    expect(await s.meta.get('repos')).toBeNull()
    await s.meta.set('repos', ['github.com/a/b'])
    expect(await s.meta.get('repos')).toEqual(['github.com/a/b'])
    await s.meta.delete('repos')
    expect(await s.meta.get('repos')).toBeNull()
  })

  it('works on the IndexedDB backend', async () => {
    const be = await openIdb(versionedIdb())
    const s = createPluginStore(be)
    expect(s.durable).toBe(true)
    await s.put(rec('org.a.x', 1))
    await s.kv('org.a.x').set('k', 1)
    expect((await s.list()).length).toBe(1)
    await s.remove('org.a.x')
    expect(await be.keys('pdata')).toEqual([])
  })
})

describe('plugin-store: a removal cut off half way is finished at the next start', () => {
  // a backend whose deletes fail once asked to (a full disk, a closed tab), sharing its data with a fresh one
  const flaky = () => {
    const mem = pluginMemory()
    let failAt = -1; let n = 0
    return { mem, failAfter: k => { failAt = k; n = 0 }, be: { ...mem, del: async (s, k) => { if (failAt >= 0 && n++ >= failAt) throw new Error('disk full'); return mem.del(s, k) } } }
  }
  it('a failed delete leaves a marker; finishRemovals completes it and wipes every key', async () => {
    const f = flaky()
    const s = createPluginStore(f.be)
    await s.put({ id: 'org.a.x', installed: 1 })
    for (const k of ['a', 'b', 'c']) await s.kv('org.a.x').set(k, 1)
    await s.host('org.a.x').set('memo', 1)
    f.failAfter(1) // the second delete fails
    await expect(s.remove('org.a.x')).rejects.toThrow('disk full')
    f.failAfter(-1)
    const again = createPluginStore(f.mem) // the next start
    expect(await again.pendingRemovals()).toEqual(['org.a.x'])
    expect(await again.finishRemovals()).toEqual(['org.a.x'])
    expect(await again.get('org.a.x')).toBeNull()
    expect(await f.mem.keys('pdata')).toEqual([])
    expect(await again.pendingRemovals()).toEqual([])
  })
  it('the data goes before the record, so a cut-off removal never leaves data without its plugin unmarked', async () => {
    const f = flaky()
    const s = createPluginStore(f.be)
    await s.put({ id: 'org.a.x', installed: 1 })
    await s.kv('org.a.x').set('a', 1)
    f.failAfter(1) // the data is deleted, the record is not
    await expect(s.remove('org.a.x')).rejects.toThrow('disk full')
    expect(await f.mem.get('plugins', 'org.a.x')).toBeTruthy()
    expect(await s.pendingRemovals()).toEqual(['org.a.x'])
  })
})

describe('plugin-store: storage accounting under overlapping calls', () => {
  // a backend whose writes wait until released, one gate per call
  function gated () {
    const mem = pluginMemory()
    const gates = []
    const hold = fn => (...a) => new Promise((resolve, reject) => gates.push({ go: () => fn(...a).then(resolve, reject), fail: err => reject(err) }))
    return { be: { ...mem, put: hold(mem.put), del: hold(mem.del) }, mem, gates }
  }
  const settle = () => new Promise(resolve => setTimeout(resolve, 0))

  it('a failed write does not take away the accounting of a later write to the same key that succeeded', async () => {
    const g = gated()
    const kv = createPluginStore(g.be).kv('org.a.x')
    const first = kv.set('k', 'one')
    const second = kv.set('k', 'two')
    await settle()
    g.gates[0].fail(new Error('disk'))
    await expect(first).rejects.toThrow('disk')
    await settle()
    g.gates[1]?.go()
    await second
    expect(await kv.get('k')).toBe('two')
    expect(await kv.keys()).toEqual(['k'])
    expect((await kv.usage()).keys).toBe(1)
  })
  it('a set started while a delete of the same key is pending stays counted', async () => {
    const g = gated()
    const kv = createPluginStore(g.be).kv('org.a.x')
    await settle()
    const del = kv.delete('k')
    const set = kv.set('k', 'v')
    await settle()
    g.gates[0].go()
    await del
    await settle()
    g.gates[1]?.go()
    await set
    expect(await kv.get('k')).toBe('v')
    expect(await kv.keys()).toEqual(['k'])
  })
  // CodeRabbit on 572b795: a write queued before a removal could land after its sweep and outlive it
  it('a removal waits for writes already queued, sweeps after them, and refuses writes asked for later', async () => {
    const g = gated()
    const store = createPluginStore(g.be)
    const kv = store.kv('org.a.x')
    const one = kv.set('a', 1)
    const two = kv.set('b', 2)
    await settle()
    const removed = store.remove('org.a.x')
    await expect(kv.set('c', 3)).rejects.toThrow('being removed')
    await expect(kv.delete('a')).rejects.toThrow('being removed')
    for (let n = 0; n < 20; n++) { await settle(); while (g.gates.length) g.gates.shift().go() }
    await Promise.all([one, two, removed])
    expect((await g.mem.keys('pdata')).filter(k => k.startsWith('org.a.x\n'))).toEqual([])
    const later = kv.set('d', 4) // a later install of the same id starts afresh
    for (let n = 0; n < 5; n++) { await settle(); while (g.gates.length) g.gates.shift().go() }
    expect(await later).toBe(true)
  })
  it('a failed first read of the sizes is tried again, not kept', async () => {
    const mem = pluginMemory()
    await mem.put('pdata', 'org.a.x\nk', '1')
    let fail = true
    const kv = createPluginStore({ ...mem, keys: async s => { if (fail) throw new Error('busy'); return mem.keys(s) } }).kv('org.a.x')
    await expect(kv.keys()).rejects.toThrow('busy')
    fail = false
    expect(await kv.keys()).toEqual(['k'])
  })
})

describe('several changes in one step', () => {
  // an IndexedDB with real transactions: changes are seen only after commit; one that throws or is aborted leaves nothing
  function txIdb ({ failPut = null } = {}) {
    const stores = new Map(STORES.map(s => [s, new Map()]))
    const db = {
      version: 1,
      objectStoreNames: { contains: n => stores.has(n) },
      close () {},
      transaction: names => fakeTx(stores, names, failPut)
    }
    return { stores, open () { const r = {}; queueMicrotask(() => { r.result = db; r.onsuccess() }); return r } }
  }
  const rec = (v, more) => ({ id: 'org.x.y', version: v, ...more })
  async function filled (opts) {
    const f = txIdb(opts)
    const store = createPluginStore(await openIdb(f))
    await store.kv('org.x.y').set('a', 1)
    await store.host('org.x.y').set('n', 1)
    await store.kv('org.x.yz').set('a', 2)
    await store.kv('org.x.y').usage()
    return { f, store }
  }
  it('stores the record and deletes what is under its id, nobody else’s', async () => {
    const { f, store } = await filled()
    await store.put(rec('1'))
    await store.replace(rec('2'), rec('1'), ['a'])
    expect((await store.get('org.x.y')).version).toBe('2')
    expect([...f.stores.get('pdata').keys()]).toEqual(['org.x.yz\na', 'org.x.y\n\u0001\u0001data'])
    expect(await store.kv('org.x.y').usage()).toMatchObject({ bytes: 0, keys: 0 })
  })
  it('leaves everything when the store is full or refuses the record, and works again after', async () => {
    let full = false
    const { f, store } = await filled({ failPut: s => full && s === 'plugins' })
    await store.put(rec('1'))
    full = true
    await expect(store.replace(rec('2'), rec('1'), ['a'])).rejects.toThrow('QuotaExceededError')
    full = false
    await expect(store.replace(rec('2', { uncloneable: true }), rec('1'), ['a'])).rejects.toThrow('DataCloneError')
    expect((await store.get('org.x.y')).version).toBe('1')
    expect([...f.stores.get('pdata').keys()]).toHaveLength(3)
    expect(await store.kv('org.x.y').get('a')).toBe(1)
    expect(await store.kv('org.x.y').set('b', 1)).toBe(true) // no longer refused
  })
  it('for this visit only: the same', async () => {
    const store = createPluginStore(null)
    await store.kv('org.x.y').set('a', 1); await store.kv('org.x.yz').set('a', 2)
    await store.replace(rec('2'))
    expect([(await store.get('org.x.y')).version, await store.kv('org.x.y').get('a'), await store.kv('org.x.yz').get('a')]).toEqual(['2', null, 2])
  })
})

describe('two tabs on one database', () => {
  const id = 'org.x.y'
  const repo = { kind: 'repo', address: 'github.com/a/b' }; const zip = { kind: 'zip', name: 'x.zip' }
  const rec = (sha256, data, source = repo) => ({ id, version: '1.0.0', sha256, data, source })
  const both = () => { const f = txDb(); return Promise.all([openIdb(f), openIdb(f)]).then(([a, b]) => ({ f, one: createPluginStore(a), two: createPluginStore(b) })) }
  function txDb () {
    const stores = new Map(STORES.map(s => [s, new Map()]))
    const db = () => ({ version: 1, objectStoreNames: { contains: n => stores.has(n) }, close () {}, transaction: names => fakeTx(stores, names) })
    return { stores, open () { const r = {}; queueMicrotask(() => { r.result = db(); r.onsuccess() }); return r } }
  }
  const changed = { code: 'changed' }

  it('data belongs to the record there now: another tab’s copy can neither read, write nor delete it', async () => {
    const { one, two } = await both()
    const S = rec('s', 'd1'); const T = rec('t', 'd2', zip)
    await one.put(S)
    await two.kv(id, 'd1').set('k', 'S') // this tab counts its sizes, too
    const said = []
    two.onChanged = (...a) => said.push(a)
    await one.replace(T, S, ['k'])
    await one.kv(id, 'd2').set('k', 'T')
    const late = two.kv(id, 'd1')
    for (const go of [() => late.get('k'), () => late.set('k', 'S'), () => late.set('new', 'S'), () => late.delete('k'), () => late.keys(), () => late.stored(), () => late.usage(), () => two.host(id, 'd1').get('n'), () => two.host(id, 'd1').set('n', 1)]) {
      await expect(go()).rejects.toMatchObject(changed)
    }
    expect(said).toHaveLength(9); expect(said[0]).toEqual([id, 'd1'])
    expect(await one.kv(id, 'd2').stored()).toMatchObject({ names: ['k'] })
    expect(await one.kv(id, 'd2').get('k')).toBe('T')
  })
  it('a record is changed only by a tab that knows the package there', async () => {
    const { one, two } = await both()
    const S = rec('s', 'd1')
    await one.put(S)
    await one.replace(rec('t', 'd2', zip), S)
    for (const go of [() => two.put({ ...S, enabled: false }, S), () => two.replace(rec('u', 'd3'), S), () => two.remove(id, S)]) await expect(go()).rejects.toMatchObject(changed)
    expect(await one.get(id)).toMatchObject({ sha256: 't', data: 'd2' })
    expect(await one.pendingRemovals()).toEqual([])
    // the same data and bytes, but handed on to another source meanwhile
    await one.put(rec('t', 'd2', { kind: 'zip', name: 'y.zip' }), rec('t', 'd2', zip))
    await expect(two.put(rec('t', 'd2', zip), rec('t', 'd2', zip))).rejects.toMatchObject(changed)
    // removed there: gone here too, and nothing to write to
    await one.remove(id)
    await expect(two.kv(id, 'd1').set('k', 1)).rejects.toMatchObject(changed)
    expect(await two.remove(id, S)).toBe(undefined)
  })
  it('asks again when more is stored than the user was told of', async () => {
    const { one, two } = await both()
    const S = rec('s', 'd1'); const T = rec('t', 'd2', zip)
    await one.put(S)
    expect(await one.kv(id, 'd1').stored()).toEqual({ bytes: 0, names: [] })
    await two.kv(id, 'd1').set('k', 'much')
    await expect(one.replace(T, S, [])).rejects.toMatchObject({ code: 'ask' })
    expect(await two.kv(id, 'd1').get('k')).toBe('much')
    expect(await one.kv(id, 'd1').stored()).toMatchObject({ names: ['k'] }) // afresh, not what this tab counted before
    await one.replace(T, S, ['k', 'gone'])
    expect(await one.kv(id, 'd2').keys()).toEqual([])
  })
  it('finishing a removal leaves a plugin alone that another tab finished removing and installed again meanwhile', async () => {
    const { f, one, two } = await both()
    f.stores.get('plugins').set(id, rec('s', 'd1'))
    f.stores.get('pmeta').set('removing:' + id, true)
    const list = two.pendingRemovals
    two.pendingRemovals = async () => {
      const ids = await list()
      expect(await one.finishRemovals()).toEqual([id])
      await one.replace(rec('t', 'd2', zip))
      await one.kv(id, 'd2').set('k', 'T')
      return ids
    }
    expect(await two.finishRemovals()).toEqual([])
    expect((await one.get(id)).sha256).toBe('t')
    expect(await one.kv(id, 'd2').get('k')).toBe('T')
  })
  it('an install inherits nothing that lies under its id, and is refused when another tab installed first', async () => {
    const { f, one, two } = await both()
    f.stores.get('pdata').set(id + '\nlate', '1')
    f.stores.get('pdata').set(id + '\n\u0001memo', '1')
    f.stores.get('pmeta').set('removing:' + id, true)
    await one.replace(rec('s', 'd1'))
    expect(await one.kv(id, 'd1').keys()).toEqual([])
    expect(await one.host(id, 'd1').get('memo')).toBe(null)
    expect(await two.pendingRemovals()).toEqual([]) // or the next start would remove the new one
    await expect(two.replace(rec('t', 'd2', zip))).rejects.toMatchObject(changed)
  })

  describe('records from before they named their data', () => {
    const old = (sha256 = 's', source = repo) => { const r = rec(sha256, undefined, source); delete r.data; return r }
    const seed = async (f, r) => { f.stores.get('plugins').set(id, r); f.stores.get('pdata').set(id + '\nk', '"mine"') }
    it('get one id, whichever tab is first, and lose nothing', async () => {
      const { f, one, two } = await both()
      await seed(f, old())
      const [a, b] = await Promise.all([one.adopt(id), two.adopt(id)])
      expect(a.data).toMatch(/^[0-9a-f]{32}$/)
      expect(b).toEqual(a)
      expect(await two.kv(id, a.data).get('k')).toBe('mine')
      expect(await one.adopt(id)).toEqual(a)
      expect(await one.adopt('org.not.here')).toBe(null)
    })
    it('a tab that could not store the id goes on, until another tab does', async () => {
      const { f, one, two } = await both()
      await seed(f, old())
      expect(await one.kv(id, undefined).get('k')).toBe('mine')
      await two.adopt(id)
      await expect(one.kv(id, undefined).get('k')).rejects.toMatchObject(changed)
    })
    it('an older page writing its own record back: the same package keeps the data, a replaced one does not get the new one’s', async () => {
      const { f, one } = await both()
      await seed(f, old())
      const S = await one.adopt(id)
      f.stores.get('plugins').set(id, { ...old(), enabled: false }) // turned off in the older page
      await expect(one.kv(id, S.data).get('k')).rejects.toMatchObject(changed) // until the reload
      expect(await one.adopt(id)).toMatchObject({ data: S.data, enabled: false })
      expect(await one.kv(id, S.data).get('k')).toBe('mine')
      // updated there from the same repository
      f.stores.get('plugins').set(id, old('s2'))
      expect((await one.adopt(id)).data).toBe(S.data)
      // replaced here from elsewhere, then the older page puts the first one back
      await one.replace(rec('t', 'd2', zip), rec('s2', S.data), ['k'])
      await one.kv(id, 'd2').set('t', 'theirs')
      f.stores.get('plugins').set(id, old())
      const back = await one.adopt(id)
      expect(back.data).not.toBe('d2')
      expect(await one.kv(id, back.data).keys()).toEqual([])
    })
  })
})
