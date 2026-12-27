// Where installed plugins live in this browser: three object stores in the page's IndexedDB database
// (idb.js), or memory when IndexedDB is unavailable (then plugins last for this visit only).
//
//   plugins  <id> -> { id, version, name, manifest, zip, sha256, bytes, source, granted, enabled,
//                      installed, updated, settings }
//   pdata    '<id>\n<key>' -> JSON text: the plugin's own key-value storage (mote.storage)
//            '<id>\n\u0001<key>' -> the host's own notes about the plugin (never shown to it)
//   pmeta    'repos' -> added repositories; 'sync' -> what was last agreed with the bridge's copy
//
// Removing a plugin removes its record and every pdata key under its id. IndexedDB gives no transaction
// across those deletes here, so a removal is marked first (pmeta 'removing:<id>'), deletes the data before
// the record, and unmarks last: one cut off half way (a failed write, a closed tab) is finished by
// finishRemovals at the next start, before anything is listed, so no plugin returns and none of its data
// is left for a later install of the same id.
import { PluginError } from './plugin-rpc.js'

// For this visit only (no IndexedDB).
export function pluginMemory () {
  const m = new Map()
  const at = s => { if (!m.has(s)) m.set(s, new Map()); return m.get(s) }
  return {
    durable: false,
    get: async (s, k) => at(s).get(k),
    put: async (s, k, v) => { at(s).set(k, v) },
    del: async (s, k) => { at(s).delete(k) },
    keys: async s => [...at(s).keys()],
    all: async ops => {
      for (const [op, s, k, v] of ops) {
        if (op === 'put') at(s).set(k, v)
        else for (const key of [...at(s).keys()]) if (typeof key === 'string' && key.startsWith(k)) at(s).delete(key)
      }
    }
  }
}

export const STORAGE_LIMITS = { bytes: 5 * 1024 * 1024, keys: 1000, key: 128, value: 1024 * 1024 }
const HOST = '\u0001'
const REMOVING = 'removing:'
const te = new TextEncoder()
const KEY = /^[\x20-\x7e]+$/ // printable ASCII: never the host's \u0001 prefix

/** backend: idb.js's (or detail.js's memoryBackend-shaped) { get, put, del, keys }; null for memory. */
export function createPluginStore (backend) {
  const be = backend || pluginMemory()
  const sizes = new Map() // id -> Map(key -> bytes), filled on first use
  const prefix = id => id + '\n'

  // one Map per plugin, shared by every call (the promise is kept, so concurrent first calls agree;
  // a scan that failed is dropped, so the next call reads again)
  function sizesOf (id) {
    if (!sizes.has(id)) {
      const scan = (async () => {
        const m = new Map()
        for (const k of await be.keys('pdata')) {
          if (typeof k !== 'string' || !k.startsWith(prefix(id)) || k.startsWith(prefix(id) + HOST)) continue
          const v = await be.get('pdata', k)
          m.set(k.slice(prefix(id).length), te.encode(String(v ?? '')).length + k.length)
        }
        return m
      })()
      sizes.set(id, scan)
      scan.catch(() => { if (sizes.get(id) === scan) sizes.delete(id) })
    }
    return sizes.get(id)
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

  return {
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
    put: rec => be.put('plugins', rec.id, rec),
    /** Store the record of a package from another source and delete all that is kept under its id, in one step. */
    async replace (rec) {
      const { id } = rec
      replacing.add(id)
      try {
        await inOrder(id, async () => {
          await be.all([['sweep', 'pdata', prefix(id)], ['put', 'plugins', id, rec]])
          sizes.delete(id)
        })
      } finally { replacing.delete(id) }
    },
    async remove (id) {
      removing.add(id)
      try {
        await inOrder(id, async () => {
          await be.put('pmeta', REMOVING + id, true)
          sizes.delete(id)
          for (const k of await be.keys('pdata')) if (typeof k === 'string' && k.startsWith(prefix(id))) await be.del('pdata', k)
          await be.del('plugins', id)
          await be.del('pmeta', REMOVING + id)
          sizes.delete(id)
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
      for (const id of ids) await this.remove(id)
      return ids
    },
    /** The plugin's own storage, with its quota. Values are JSON. */
    kv (id) {
      return {
        async get (k) {
          checkKey(k)
          const v = await be.get('pdata', prefix(id) + k)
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
            const m = await sizesOf(id)
            if (!m.has(k) && m.size >= STORAGE_LIMITS.keys) throw new PluginError('limit', `more than ${STORAGE_LIMITS.keys} keys`)
            let total = n
            for (const [key, b] of m) if (key !== k) total += b
            if (total > STORAGE_LIMITS.bytes) throw new PluginError('limit', 'storage is full (5 MiB)')
            await be.put('pdata', prefix(id) + k, text)
            m.set(k, n)
            return true
          })
        },
        async delete (k) {
          checkKey(k)
          notRemoving(id)
          return inOrder(id, async () => {
            const m = await sizesOf(id)
            await be.del('pdata', prefix(id) + k)
            m.delete(k)
            return true
          })
        },
        async keys () { return [...(await sizesOf(id)).keys()].sort() },
        async usage () {
          let n = 0
          for (const b of (await sizesOf(id)).values()) n += b
          return { bytes: n, limit: STORAGE_LIMITS.bytes, keys: (await sizesOf(id)).size }
        }
      }
    },
    /** Notes the host keeps about a plugin (what it already classified): out of the plugin's reach. */
    host (id) {
      return {
        get: async k => { const v = await be.get('pdata', prefix(id) + HOST + k); return v == null ? null : JSON.parse(v) },
        set: (k, v) => be.put('pdata', prefix(id) + HOST + k, JSON.stringify(v))
      }
    },
    meta: {
      get: async k => (await be.get('pmeta', k)) ?? null,
      set: (k, v) => be.put('pmeta', k, v),
      delete: k => be.del('pmeta', k)
    }
  }
}
