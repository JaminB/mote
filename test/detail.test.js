import { readFileSync } from 'node:fs'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createDetail, memoryBackend, picOf, withPic, thumbKey, isQuota, STORES } from '../js/detail.js'
import { openIdb, openAtStart, START_TEXT, START_WAIT, STORES as ALL_STORES } from '../js/idb.js'
import { KEPT } from '../js/keptbooks.js'

const STORES_BEFORE = ALL_STORES.filter(s => s !== KEPT)

const H = 'a'.repeat(40)

describe('detail: art records', () => {
  it('stores a picture shared by several files once', () => {
    let r = withPic(null, 0, 'data:x')
    r = withPic(r, 1, 'data:x')
    r = withPic(r, 2, 'data:y')
    r = withPic(r, null, 'data:y')
    expect(r).toEqual({ e: 2, f: { 0: 'data:x', 1: 0, 2: 'data:y' } })
    expect(picOf(r, 1)).toBe('data:x')
    expect(picOf(r, null)).toBe('data:y')
    expect(picOf(r, 9)).toBeNull()
    expect(picOf(null, 0)).toBeNull()
    expect(withPic(r, 0, 'data:x')).toEqual(r) // the same picture again
    expect(withPic(null, null, 'data:z')).toEqual({ e: 'data:z', f: {} })
    expect(thumbKey(H, null)).toBe(H)
    expect(thumbKey(H, 3)).toBe(H + ':3')
    expect(isQuota({ name: 'QuotaExceededError' })).toBe(true)
    expect(isQuota(new Error('quota exceeded'))).toBe(true)
    expect(isQuota(null)).toBe(false)
  })
})

describe('detail: store', () => {
  it('files and pictures, cached in memory after the first read', async () => {
    const be = { ...memoryBackend(), durable: true }
    const get = vi.spyOn(be, 'get')
    const d = createDetail(be)
    expect(d.available).toBe(true)
    expect(d.durable).toBe(true)
    expect(d.cachedFiles(H)).toBeUndefined()
    expect(await d.files(H)).toBeNull()
    expect(await d.putFiles(H, [['a', 1]])).toBe(true)
    expect(await d.files(H)).toEqual([['a', 1]])
    expect(d.cachedFiles(H)).toEqual([['a', 1]])
    expect(d.cachedThumb(H + ':0')).toBeUndefined()
    await Promise.all([d.putThumb(H, 0, 'data:a'), d.putThumb(H, 1, 'data:a'), d.putThumb(H, null, 'data:own')])
    expect(await be.get('art', H)).toEqual({ e: 'data:own', f: { 0: 'data:a', 1: 0 } })
    expect(d.cachedThumb(H + ':1')).toBe('data:a')
    expect(await d.thumb(H)).toBe('data:own')
    const reads = get.mock.calls.length
    await d.files(H); await d.art(H)
    expect(get.mock.calls.length).toBe(reads)
    expect(await d.keys('files')).toEqual([H])
    await d.dropArt(H)
    expect(d.cachedThumb(H)).toBeNull()
    await d.remove(H)
    expect(await be.get('files', H)).toBeUndefined()
    expect(await d.files(H)).toBeNull()
  })

  it('evicts the least recently used from memory', async () => {
    const be = memoryBackend()
    const d = createDetail(be, { cache: 2 })
    for (const k of ['a', 'b', 'c']) await d.putFiles(k, [[k, 1]])
    expect(d.cachedFiles('a')).toBeUndefined()
    expect(d.cachedFiles('c')).toEqual([['c', 1]])
    expect(await d.files('a')).toEqual([['a', 1]]) // from the backend
  })

  it('with no backend: nothing stored, nothing thrown', async () => {
    const d = createDetail(null)
    expect(d.available).toBe(false)
    expect(d.durable).toBe(false)
    expect(await d.files(H)).toBeNull()
    expect(await d.putFiles(H, [])).toBe(false)
    expect(await d.putThumb(H, 0, 'data:x')).toBe(false)
    expect(await d.putMany('files', [[H, []]])).toBe(false)
    expect(await d.keys('files')).toEqual([])
    await d.remove(H)
  })

  it('a backend that fails: reads count as missing, writes report once each', async () => {
    const onError = vi.fn()
    const be = { durable: true, get: async () => { throw new Error('x') }, put: async () => { throw new Error('disk') }, del: async () => { throw new Error('x') }, keys: async () => { throw new Error('x') } }
    const d = createDetail(be, { onError })
    expect(await d.files(H)).toBeNull()
    expect(await d.putFiles(H, [])).toBe(false)
    expect(onError).toHaveBeenCalledWith('write', expect.any(Error))
    expect(await d.keys('art')).toEqual([])
    await d.remove(H); await d.dropArt(H)
    expect(await d.putMany('art', [[H, {}]])).toBe(false) // no putMany: one by one, and it fails
  })

  it('quota: sheds pictures and retries; reports when nothing is left to shed', async () => {
    let room = 0
    const be = memoryBackend(); delete be.putMany // file lists then go through put too
    const real = be.put
    be.put = async (s, k, v) => { if (room <= 0) throw Object.assign(new Error('full'), { name: 'QuotaExceededError' }); room--; return real(s, k, v) }
    const onError = vi.fn()
    let shedCalls = 0
    const d = createDetail(be, { onError, shed: async () => { shedCalls++; room = 1; return true } })
    expect(await d.putThumb(H, 0, 'data:a')).toBe(true)
    expect(shedCalls).toBe(1)
    const d2 = createDetail(be, { onError, shed: async () => false })
    expect(await d2.putThumb(H, 1, 'data:b')).toBe(false)
    expect(onError).toHaveBeenCalledWith('quota', expect.any(Error))
    expect(await d2.putFiles(H, [])).toBe(false) // file lists are never a reason to shed
  })
})

/* ------------------------------------------------- IndexedDB, with a fake */

function fakeIndexedDB ({ fail = null, blocked = false, throwOpen = false, failTx = false } = {}) {
  const dbs = new Map()
  const opens = { n: 0 }
  const later = fn => queueMicrotask(fn)
  return {
    dbs,
    opens,
    open (name, version) {
      if (throwOpen) throw new Error('SecurityError')
      const req = {}
      later(() => {
        if (fail) { req.error = new Error(fail); req.onerror?.(); return }
        if (blocked) return // never answers
        let db = dbs.get(name)
        const upgrade = !db
        if (!db) {
          const stores = new Map()
          db = {
            version,
            closed: false,
            objectStoreNames: { contains: n => stores.has(n) },
            createObjectStore: n => { stores.set(n, new Map()) },
            close () { this.closed = true },
            transaction (store, mode) {
              if (failTx || this.closed) throw new Error('InvalidStateError')
              const data = stores.get([store].flat()[0]) // one store is all a test here needs of a tx
              const tx = { error: null }
              const request = fn => { const r = {}; later(() => { r.result = fn(); later(() => tx.oncomplete?.()) }); return r }
              tx.objectStore = () => ({
                get: k => request(() => data.get(k)),
                put: (v, k) => {
                  if (v?.late) { later(() => tx.onerror?.({ target: { error: Object.assign(new Error('full'), { name: 'QuotaExceededError' }) } })); return {} }
                  if (v?.boom) { later(() => { tx.error = Object.assign(new Error('full'), { name: 'QuotaExceededError' }); tx.onabort?.() }); return {} }
                  if (mode !== 'readwrite') throw new Error('ReadOnlyError')
                  return request(() => { data.set(k, v); return k })
                },
                delete: k => request(() => data.delete(k)),
                clear: () => request(() => data.clear()),
                getAllKeys: () => request(() => [...data.keys()])
              })
              return tx
            }
          }
          dbs.set(name, db)
        }
        db.closed = false // a new connection to the same data
        opens.n++
        req.result = db
        if (upgrade) req.onupgradeneeded?.()
        req.onsuccess?.()
      })
      return req
    }
  }
}

describe('idb: the IndexedDB backend', () => {
  it('creates its stores and reads back what it wrote', async () => {
    const f = fakeIndexedDB()
    const be = await openIdb(f)
    expect(be.durable).toBe(true)
    await be.put('files', H, [['a', 1]])
    expect(await be.get('files', H)).toEqual([['a', 1]])
    await be.putMany('art', [[H, { e: 'x', f: {} }], ['b', { f: {} }]])
    expect((await be.keys('art')).sort()).toEqual([H, 'b'])
    await be.del('art', 'b')
    expect(await be.keys('art')).toEqual([H])
    expect(STORES.every(s => f.dbs.get('mote').objectStoreNames.contains(s))).toBe(true)
    // opening again does not recreate anything
    const again = await openIdb(f)
    expect(await again.get('files', H)).toEqual([['a', 1]])
    f.dbs.get('mote').onversionchange()
    expect(f.dbs.get('mote').closed).toBe(true)
  })

  it('opens again after another tab\'s upgrade closed the connection, keeping what was stored', async () => {
    const f = fakeIndexedDB()
    const be = await openIdb(f)
    await be.put('files', H, [['a', 1]])
    const n = f.opens.n
    f.dbs.get('mote').onversionchange() // a newer page upgrades: this tab lets go
    expect(f.dbs.get('mote').closed).toBe(true)
    // two requests at once share one reopen
    const [got, keys] = await Promise.all([be.get('files', H), be.keys('files')])
    expect(got).toEqual([['a', 1]])
    expect(keys).toEqual([H])
    expect(f.opens.n).toBe(n + 1)
    await be.put('files', 'b', 1)
    expect(f.opens.n).toBe(n + 1) // open again: no further reopen
  })

  it('a reopen that fails rejects, and the next request tries again', async () => {
    const f = fakeIndexedDB()
    const be = await openIdb(f)
    const open = f.open
    f.open = () => { throw new Error('SecurityError') }
    f.dbs.get('mote').onversionchange()
    await expect(be.get('files', H)).rejects.toThrow('IndexedDB is closed')
    f.open = open
    expect(await be.get('files', H)).toBeUndefined()
  })

  it('a failing write rejects with the transaction error', async () => {
    const be = await openIdb(fakeIndexedDB())
    await expect(be.put('art', H, { boom: true })).rejects.toMatchObject({ name: 'QuotaExceededError' })
    const bad = await openIdb(fakeIndexedDB({ failTx: true }))
    await expect(bad.get('files', H)).rejects.toThrow('InvalidStateError')
  })

  it('a full store costs the kept books first, never the write that asked for the room', async () => {
    const f = fakeIndexedDB()
    const be = await openIdb(f)
    const once = () => { let n = 0; return { get boom () { return n++ === 0 } } }
    await be.put(KEPT, 'm:x', { n: 1 })
    await be.put('files', H, once())
    expect([await be.keys(KEPT), await be.keys('files')]).toEqual([[], [H]])
    await be.put(KEPT, 'm:x', { n: 1 })
    const v = once()
    await be.tx(['marks'], 'readwrite', async t => { await t.put('marks', 'one', v) })
    expect([await be.keys(KEPT), await be.keys('marks')]).toEqual([[], ['one']])
    // the request's own error, before the transaction has one
    await be.put(KEPT, 'm:x', { n: 1 })
    let late = 0
    await be.put('files', 'c', { get late () { return late++ === 0 } })
    expect(await be.keys(KEPT)).toEqual([])
    // nothing kept to give up, or the kept store's own write: the error is the caller's
    await expect(be.put('files', 'b', once())).rejects.toMatchObject({ name: 'QuotaExceededError' })
    await be.put(KEPT, 'm:x', { n: 1 })
    await expect(be.put(KEPT, 'd:x', once())).rejects.toMatchObject({ name: 'QuotaExceededError' })
    expect(await be.keys(KEPT)).toEqual(['m:x'])
  })

  it('adds the store for kept books to a database from before it, keeping its data', async () => {
    let version = 7
    const made = new Set(STORES_BEFORE)
    const factory = { open (_, v) { const r = {}; queueMicrotask(() => { r.result = { get version () { return version }, close () {}, objectStoreNames: { contains: s => made.has(s) }, createObjectStore: s => made.add(s) }; if (v > version) { version = v; r.onupgradeneeded() } r.onsuccess() }); return r } }
    await openIdb(factory)
    expect([version, made.has(KEPT), STORES_BEFORE.every(s => made.has(s))]).toEqual([8, true, true])
  })

  it('resolves null when IndexedDB is missing, refuses, throws or stays blocked', async () => {
    expect(await openIdb(undefined)).toBeNull()
    expect(await openIdb({})).toBeNull()
    expect(await openIdb(fakeIndexedDB({ fail: 'denied' }))).toBeNull()
    expect(await openIdb(fakeIndexedDB({ throwOpen: true }))).toBeNull()
    expect(await openIdb(fakeIndexedDB({ blocked: true }), { timeout: 20 })).toBeNull()
  })

  it('closes a database that opens after it gave up waiting', async () => {
    const f = fakeIndexedDB()
    const slow = { open: (n, v) => { const req = f.open(n, v); const real = Object.getOwnPropertyDescriptor(req, 'onsuccess'); void real; return new Proxy(req, { set (t, k, val) { t[k] = k === 'onsuccess' ? () => setTimeout(val, 30) : val; return true } }) } }
    expect(await openIdb(slow, { timeout: 5 })).toBeNull()
    await new Promise(r => setTimeout(r, 60))
    expect(f.dbs.get('mote').closed).toBe(true)
  })
})

describe('detail: file lists written together', () => {
  it('go to the backend in one transaction, and read back before it lands', async () => {
    const be = { ...memoryBackend(), durable: true }
    const many = vi.spyOn(be, 'putMany')
    const d = createDetail(be, { cache: 1 })
    const writes = Array.from({ length: 50 }, (_, i) => d.putFiles('h' + i, [['f' + i, i]]))
    expect(await d.files('h3')).toEqual([['f3', 3]]) // not in the tiny cache: from the pending batch
    expect(await d.settle()).toBe(true)
    expect(await d.settle()).toBe(true) // nothing pending
    expect(await Promise.all(writes)).toEqual(Array(50).fill(true))
    expect(many).toHaveBeenCalledTimes(1)
    expect(many.mock.calls[0][1]).toHaveLength(50)
    expect(await be.get('files', 'h49')).toEqual([['f49', 49]])
  })

  it('a removal before the batch lands is not undone by it; a backend without putMany writes one by one', async () => {
    const be = memoryBackend(); delete be.putMany
    const d = createDetail(be)
    const w = d.putFiles('a', [['x', 1]]); d.putFiles('b', [['y', 1]])
    await d.remove('a')
    expect(await w).toBe(true)
    expect(await be.get('files', 'a')).toBeUndefined()
    expect(await be.get('files', 'b')).toEqual([['y', 1]])
  })

  it('a failed batch is reported once', async () => {
    const onError = vi.fn()
    const be = { ...memoryBackend(), putMany: async () => { throw Object.assign(new Error('full'), { name: 'QuotaExceededError' }) } }
    const d = createDetail(be, { onError })
    expect(await Promise.all([d.putFiles('a', []), d.putFiles('b', [])])).toEqual([false, false])
    expect(onError).toHaveBeenCalledTimes(1)
    expect(onError).toHaveBeenCalledWith('quota', expect.any(Error))
  })
})

describe('detail: review fixes', () => {
  it('changing a picture other files point at gives them the old one, one hop deep', () => {
    let r = withPic(null, 0, 'data:x')
    r = withPic(r, 1, 'data:x')
    r = withPic(r, 3, 'data:x')
    r = withPic(r, null, 'data:x')
    r = withPic(r, 2, 'data:y')
    r = withPic(r, 0, 'data:y')
    expect(picOf(r, 0)).toBe('data:y')
    expect(picOf(r, 1)).toBe('data:x')
    expect(picOf(r, 3)).toBe('data:x')
    expect(picOf(r, null)).toBe('data:x')
    expect(Object.values(r.f).every(v => typeof v === 'string' || typeof r.f[v] === 'string')).toBe(true)
    const own = withPic(withPic(null, 0, 'data:a'), null, 'data:a') // only the torrent points at it
    expect(picOf(withPic(own, 0, 'data:b'), null)).toBe('data:a')
  })
})

describe('idb: the page\'s start', () => {
  // the database answers after ms
  const slowly = (f, ms) => ({ open: (n, v) => new Proxy(f.open(n, v), { set (t, k, val) { t[k] = k === 'onsuccess' ? () => setTimeout(val, ms) : val; return true } }) })
  const page = () => {
    const shown = []
    const toast = vi.fn(text => { shown.push(text); return { remove: () => shown.splice(shown.indexOf(text), 1) } })
    return { shown, toast, reload: vi.fn() }
  }
  const start = async (factory, p) => {
    const out = { done: false }
    openAtStart(factory, p).then(be => { out.done = true; out.be = be })
    await vi.advanceTimersByTimeAsync(0)
    return out
  }
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('says nothing when the database opens at once', async () => {
    const p = page()
    const out = await start(fakeIndexedDB(), p)
    expect(out.be.durable).toBe(true)
    await vi.advanceTimersByTimeAsync(60000)
    expect(p.toast).not.toHaveBeenCalled()
  })

  it('waits for one that takes longer than 3 s, says so meanwhile, and has what was stored', async () => {
    const f = fakeIndexedDB()
    const p = page()
    const before = await openIdb(f)
    const put = before.put('plugins', 'org.x.y', { id: 'org.x.y' })
    await vi.advanceTimersByTimeAsync(0)
    await put
    const out = await start(slowly(f, 4600), p)
    await vi.advanceTimersByTimeAsync(START_WAIT.slow)
    expect(p.shown).toEqual([START_TEXT.slow])
    expect(out.done).toBe(false)
    await vi.advanceTimersByTimeAsync(4600 - START_WAIT.slow)
    expect(out.done).toBe(true)
    expect(p.shown).toEqual([])
    const got = out.be.get('plugins', 'org.x.y')
    await vi.advanceTimersByTimeAsync(0)
    expect(await got).toEqual({ id: 'org.x.y' })
  })

  it('goes on without one that does not open in time, and offers to load the page again', async () => {
    const p = page()
    const out = await start(fakeIndexedDB({ blocked: true }), p)
    await vi.advanceTimersByTimeAsync(START_WAIT.timeout)
    expect(out).toEqual({ done: true, be: null })
    expect(p.shown).toEqual([START_TEXT.late])
    const act = p.toast.mock.calls.at(-1)[2]
    expect(act).toMatchObject({ label: START_TEXT.reload, stay: true })
    expect(p.reload).not.toHaveBeenCalled()
    act.run()
    expect(p.reload).toHaveBeenCalledOnce()
  })

  it('says nothing when there is no database at all or it refuses', async () => {
    const p = page()
    expect((await start(null, p)).be).toBeNull()
    expect((await start(fakeIndexedDB({ fail: 'denied' }), p)).be).toBeNull()
    await vi.advanceTimersByTimeAsync(60000)
    expect(p.toast).not.toHaveBeenCalled()
  })

  it('gives up before index.html says that Mote has not started', () => {
    const boot = Number(/Mote has not started yet\. '\) \}, (\d+)\)/.exec(readFileSync('index.html', 'utf8'))[1])
    expect(START_WAIT.timeout).toBeLessThan(boot)
    expect(readFileSync('js/app.js', 'utf8')).toContain('await openAtStart(globalThis.indexedDB, {')
  })
})
