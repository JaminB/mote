// Where installed plugins live in this browser: three object stores in the page's IndexedDB database
// (idb.js), or memory when IndexedDB is unavailable (then plugins last for this visit only).
//
//   plugins  <id> -> { id, version, name, manifest, zip, sha256, bytes, source, granted, enabled,
//                      installed, updated, settings, data }   data: whose stored data this is (a random id)
//   pdata    '<id>\n<key>' -> JSON text: the plugin's own key-value storage (mote.storage)
//            '<id>\n\u0001<key>' -> the host's own notes about the plugin (never shown to it)
//            '<id>\n\u0001\u0001data' -> { data, sha256, source }: the package this data was last kept for
//   pmeta    'repos' -> added repositories; 'sync' -> what was last agreed with the bridge's copy
//
// Several tabs share all of this, and each runs its own copy of the plugins. So every read and write of a plugin's data and
// every change of its record is one transaction that first looks at the stored record: the data belongs to the
// record's `data` id (new for an install and for a package from another source, unless the user handed the data over), and
// a record is only changed by a tab that knows the package that is there. Otherwise it fails with `changed`, and that
// tab stops its copy (onChanged) until it is reloaded.
//
// Removing a plugin removes its record and every pdata key under its id in one step. It is marked first (pmeta
// 'removing:<id>'), so one that failed or whose tab closed is finished by finishRemovals at the next start, before
// anything is listed.
import { PluginError } from './plugin-rpc.js'
import { sameKeeper } from './plugin-manifest.js'

// For this visit only (no IndexedDB).
export function pluginMemory () {
  const m = new Map()
  let tail = Promise.resolve()
  const at = s => { if (!m.has(s)) m.set(s, new Map()); return m.get(s) }
  return {
    durable: false,
    get: async (s, k) => at(s).get(k),
    put: async (s, k, v) => { at(s).set(k, v) },
    del: async (s, k) => { at(s).delete(k) },
    keys: async s => [...at(s).keys()],
    // as idb.js's: one at a time, all or nothing
    tx (names, mode, fn) {
      const run = tail.then(async () => {
        const before = names.map(s => [s, new Map(at(s))])
        try { return await fn(this) } catch (err) { for (const [s, was] of before) m.set(s, was); throw err }
      })
      tail = run.catch(() => {})
      return run
    }
  }
}

export const STORAGE_LIMITS = { bytes: 5 * 1024 * 1024, keys: 1000, key: 128, value: 1024 * 1024 }
const HOST = '\u0001'
const REMOVING = 'removing:'
const MARK = HOST + HOST + 'data'
const ALL = ['plugins', 'pdata', 'pmeta']
/** Whose data it is: an id nobody can guess or hit by chance. */
export const newDataId = () => [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('')
const changed = () => new PluginError('changed', 'it was changed in another tab: reload this page')
const sameSource = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
const samePackage = (a, b) => a.sha256 === b.sha256 && sameSource(a.source, b.source)
const te = new TextEncoder()
const KEY = /^[\x20-\x7e]+$/ // printable ASCII: never the host's \u0001 prefix

/** backend: idb.js's (or detail.js's memoryBackend-shaped) { get, put, del, keys }; null for memory. */
export function createPluginStore (backend) {
  const be = backend || pluginMemory()
  const sizes = new Map() // '<id>\n<data>' -> Map(key -> bytes), filled on first use
  const prefix = id => id + '\n'
  const forget = id => { for (const k of [...sizes.keys()]) if (k.startsWith(prefix(id))) sizes.delete(k) }
  const under = async (t, id) => (await t.keys('pdata')).filter(k => typeof k === 'string' && k.startsWith(prefix(id)))
  const own = (id, keys) => keys.map(k => k.slice(prefix(id).length)).filter(k => !k.startsWith(HOST))
  // a transaction on a plugin's data, by the copy that data belongs to
  const withData = (id, data, mode, fn) => be.tx(['plugins', 'pdata'], mode, async t => {
    if ((await t.get('plugins', id))?.data !== data) throw changed()
    return fn(t)
  }).catch(err => { if (err.code === 'changed') { forget(id); api.onChanged?.(id, data) } throw err })
  // the stored record, when it is still the one `was` was read from
  const still = async (t, was) => {
    const r = await t.get('plugins', was.id)
    if (!r || r.data !== was.data || !samePackage(r, was)) throw changed()
  }
  const mark = (t, rec) => t.put('pdata', prefix(rec.id) + MARK, JSON.stringify({ data: rec.data, sha256: rec.sha256, source: rec.source }))
  const sweep = async (t, id) => { for (const k of await under(t, id)) await t.del('pdata', k) }

  // one Map per plugin, shared by every call (the promise is kept, so concurrent first calls agree;
  // a scan that failed is dropped, so the next call reads again)
  function sizesOf (id, data) {
    const at = prefix(id) + data
    if (!sizes.has(at)) {
      const scan = withData(id, data, 'readonly', async t => {
        const m = new Map()
        for (const k of own(id, await under(t, id))) {
          const v = await t.get('pdata', prefix(id) + k)
          m.set(k, te.encode(String(v ?? '')).length + prefix(id).length + k.length)
        }
        return m
      })
      sizes.set(at, scan)
      scan.catch(() => { if (sizes.get(at) === scan) sizes.delete(at) })
    }
    return sizes.get(at)
  }
  // A plugin's writes and deletes run one at a time, each with its quota check and its accounting, so an
  // overlapping set or delete of the same key can neither undo nor drop another's accounting.
  const queues = new Map()
  function inOrder (id, fn) {
    const run = (queues.get(id) || Promise.resolve()).then(fn)
    const tail = run.catch(() => {})
    queues.set(id, tail)
    tail.then(() => { if (queues.get(id) === tail) queues.delete(id) })
    return run
  }
  // ids being removed: their writes asked for from now on are refused; ones already queued run first,
  // since the removal's sweep waits behind them in the same queue
  const removing = new Set()
  const replacing = new Set() // the same while another source's package takes its place without its data
  const notRemoving = id => {
    if (removing.has(id)) throw new PluginError('not-found', 'this plugin is being removed')
    if (replacing.has(id)) throw new PluginError('stopped', 'this plugin is being replaced')
  }
  const checkKey = k => {
    if (typeof k !== 'string' || !k || k.length > STORAGE_LIMITS.key || !KEY.test(k)) throw new PluginError('bad-args', `storage keys are printable text of 1 to ${STORAGE_LIMITS.key} characters`)
  }

  const api = {
    /** (id, data): a copy of this tab reached for data, or for a record, that is another's by now. */
    onChanged: null,
    get durable () { return !!be.durable },
    async list () {
      const out = []
      for (const k of await be.keys('plugins')) {
        const r = await be.get('plugins', k)
        if (r && typeof r === 'object' && r.id === k) out.push(r)
      }
      return out.sort((a, b) => (a.installed || 0) - (b.installed || 0) || (a.id < b.id ? -1 : 1))
    },
    get: id => be.get('plugins', id).then(r => r ?? null),
    /** Store a changed record. was: the stored one it was made from; without it nothing is compared. */
    put: (rec, was = null) => !was
      ? be.put('plugins', rec.id, rec)
      : be.tx(['plugins', 'pdata'], 'readwrite', async t => {
        await still(t, was)
        await t.put('plugins', rec.id, rec)
        if (rec.data !== was.data || !samePackage(rec, was)) await mark(t, rec)
      }),
    /**
     * The record of a plugin installed before records named their data: given an id, once, whichever tab is first.
     * -> the stored record, or null when there is none. A page from before this can write its own record back over a
     * newer one, without the id: the mark says whose the data is. The same package, or another from the same
     * repository, goes on with it; any other finds none, as after a replacement.
     */
    adopt: id => be.tx(['plugins', 'pdata'], 'readwrite', async t => {
      const r = await t.get('plugins', id)
      if (!r || r.data) return r ?? null
      const m = JSON.parse(await t.get('pdata', prefix(id) + MARK) ?? 'null')
      const theirs = m && (samePackage(r, m) || sameKeeper(r.source, m.source))
      if (m && !theirs) await sweep(t, id)
      const rec = { ...r, data: theirs ? m.data : newDataId() }
      await t.put('plugins', id, rec)
      await mark(t, rec)
      return rec
    }),
    /**
     * Store the record of a package from another source and delete all that is kept under its id, in one step. was: the
     * record it replaces, null for an install (whatever still lies under the id is nobody's). seen: the keys the user was
     * told about; with others there it fails with `ask`.
     */
    async replace (rec, was = null, seen = []) {
      const { id } = rec
      replacing.add(id)
      try {
        await inOrder(id, async () => {
          await be.tx(ALL, 'readwrite', async t => {
            if (was) {
              await still(t, was)
              if (own(id, await under(t, id)).some(k => !seen.includes(k))) throw new PluginError('ask', 'it stored something meanwhile')
            } else if ((await t.get('plugins', id))?.id === id) throw changed()
            await sweep(t, id)
            await t.put('plugins', id, rec)
            await mark(t, rec)
            await t.del('pmeta', REMOVING + id)
          })
          forget(id)
        })
      } finally { replacing.delete(id) }
    },
    /** was: the record this tab knows; another package there stays. Without it whatever is there goes. */
    async remove (id, was = null) {
      removing.add(id)
      try {
        await inOrder(id, async () => {
          const mine = async t => { if (was && await t.get('plugins', id)) await still(t, was) }
          await be.tx(ALL, 'readwrite', async t => { await mine(t); await t.put('pmeta', REMOVING + id, true) })
          await be.tx(ALL, 'readwrite', async t => {
            await mine(t)
            await sweep(t, id)
            await t.del('plugins', id)
            await t.del('pmeta', REMOVING + id)
          })
          forget(id)
        })
      } finally { removing.delete(id) }
    },
    /** Ids whose removal was started and not finished. */
    async pendingRemovals () {
      return (await be.keys('pmeta')).filter(k => typeof k === 'string' && k.startsWith(REMOVING)).map(k => k.slice(REMOVING.length)).sort()
    },
    /** Finish every removal a previous visit left half done. -> the ids finished */
    async finishRemovals () {
      const ids = await this.pendingRemovals()
      const done = []
      for (const id of ids) {
        const mine = await inOrder(id, () => be.tx(ALL, 'readwrite', async t => {
          // another tab finished it meanwhile, and what is there now may be a new install
          if (!await t.get('pmeta', REMOVING + id)) return false
          await sweep(t, id)
          await t.del('plugins', id)
          await t.del('pmeta', REMOVING + id)
          return true
        }))
        forget(id)
        if (mine) done.push(id)
      }
      return done
    },
    /** The plugin's own storage, with its quota. Values are JSON. data: the `data` of the record this copy runs from. */
    kv (id, data) {
      return {
        async get (k) {
          checkKey(k)
          const v = await withData(id, data, 'readonly', t => t.get('pdata', prefix(id) + k))
          return v == null ? null : JSON.parse(v)
        },
        async set (k, value) {
          checkKey(k)
          notRemoving(id)
          let text
          try { text = JSON.stringify(value) } catch { throw new PluginError('bad-args', 'storage values must be JSON') }
          if (text === undefined) throw new PluginError('bad-args', 'storage values must be JSON')
          const n = te.encode(text).length + prefix(id).length + k.length
          if (n > STORAGE_LIMITS.value) throw new PluginError('limit', 'one value is larger than 1 MiB')
          return inOrder(id, async () => {
            const m = await sizesOf(id, data)
            if (!m.has(k) && m.size >= STORAGE_LIMITS.keys) throw new PluginError('limit', `more than ${STORAGE_LIMITS.keys} keys`)
            let total = n
            for (const [key, b] of m) if (key !== k) total += b
            if (total > STORAGE_LIMITS.bytes) throw new PluginError('limit', 'storage is full (5 MiB)')
            await withData(id, data, 'readwrite', t => t.put('pdata', prefix(id) + k, text))
            m.set(k, n)
            return true
          })
        },
        async delete (k) {
          checkKey(k)
          notRemoving(id)
          return inOrder(id, async () => {
            const m = await sizesOf(id, data)
            await withData(id, data, 'readwrite', t => t.del('pdata', prefix(id) + k))
            m.delete(k)
            return true
          })
        },
        keys: () => withData(id, data, 'readonly', async t => own(id, await under(t, id)).sort()),
        /** What is there now, other tabs' writes too. -> { bytes, names } */
        async stored () {
          sizes.delete(prefix(id) + data)
          const m = await sizesOf(id, data)
          return { bytes: [...m.values()].reduce((a, b) => a + b, 0), names: [...m.keys()] }
        },
        async usage () {
          let n = 0
          const m = await sizesOf(id, data)
          for (const b of m.values()) n += b
          return { bytes: n, limit: STORAGE_LIMITS.bytes, keys: m.size }
        }
      }
    },
    /** Notes the host keeps about a plugin (what it already classified): out of the plugin's reach. */
    host (id, data) {
      return {
        get: async k => { const v = await withData(id, data, 'readonly', t => t.get('pdata', prefix(id) + HOST + k)); return v == null ? null : JSON.parse(v) },
        set: (k, v) => withData(id, data, 'readwrite', t => t.put('pdata', prefix(id) + HOST + k, JSON.stringify(v)))
      }
    },
    meta: {
      get: async k => (await be.get('pmeta', k)) ?? null,
      set: (k, v) => be.put('pmeta', k, v),
      delete: k => be.del('pmeta', k)
    }
  }
  return api
}
