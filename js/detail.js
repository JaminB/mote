// The detail tier: what the library index (localStorage) leaves out because it is heavy and only
// needed when something is opened. Full file lists and thumbnails, keyed by info-hash, loaded on
// demand and kept in a small in-memory cache. The storage behind it is a backend:
//
//   idb.js         IndexedDB (durable; the normal case)
//   memoryBackend  a Map, for when IndexedDB is unavailable or blocked (private modes, some
//                  Firefox setups): this tab keeps what it learns, and after a reload the page
//                  works from the index alone and learns the detail again when a torrent is opened.
//
// Records:  files/<hash> = [[path, length], ...]   (learned tags live in the index, not here)
//           art/<hash>   = { e?: pic, f: { <idx>: pic } }   pic: a data: URL, or a number naming
//                          another file of the same record whose picture is identical (stored once)
// Thumbnail keys, as the in-memory library hands them out: '<hash>' (the torrent's) or '<hash>:<idx>'.
import { canon } from './docs.js'

export const STORES = ['files', 'art']
export const SHED_ATTEMPTS = 12

export function memoryBackend () {
  const m = Object.fromEntries(STORES.map(s => [s, new Map()]))
  return {
    durable: false,
    get: async (s, k) => m[s].get(k),
    put: async (s, k, v) => { m[s].set(k, v) },
    putMany: async (s, list) => { for (const [k, v] of list) m[s].set(k, v) },
    del: async (s, k) => { m[s].delete(k) },
    keys: async s => [...m[s].keys()]
  }
}

// A read-only library (a newer page's or a damaged index) must not change what is stored: reads go
// to the real backend, writes and deletions stay in memory for this visit.
export function readOnlyView (be) {
  if (!be) return null
  const over = new Map() // store + '\n' + key -> value (undefined: deleted here)
  const at = (s, k) => s + '\n' + k
  return {
    durable: false,
    get: async (s, k) => over.has(at(s, k)) ? over.get(at(s, k)) : be.get(s, k),
    put: async (s, k, v) => { over.set(at(s, k), v) },
    putMany: async (s, list) => { for (const [k, v] of list) over.set(at(s, k), v) },
    del: async (s, k) => { over.set(at(s, k), undefined) },
    async keys (s) {
      const out = new Set(await be.keys(s))
      for (const [key, v] of over) {
        const [st, k] = key.split('\n')
        if (st !== s) continue
        if (v === undefined) out.delete(k); else out.add(k)
      }
      return [...out]
    }
  }
}

class Lru {
  constructor (max) { this.max = max; this.m = new Map() }
  has (k) { return this.m.has(k) }
  get (k) { const v = this.m.get(k); if (this.m.has(k)) { this.m.delete(k); this.m.set(k, v) } return v }
  set (k, v) { this.m.delete(k); this.m.set(k, v); if (this.m.size > this.max) this.m.delete(this.m.keys().next().value) }
  delete (k) { this.m.delete(k) }
}

export const isQuota = err => /quota/i.test(err?.name || '') || /quota/i.test(err?.message || '')
export const thumbKey = (h, i) => i == null ? h : h + ':' + i
function parseKey (key) {
  const at = String(key).indexOf(':')
  return at < 0 ? { h: key, i: null } : { h: key.slice(0, at), i: +key.slice(at + 1) }
}
// A picture out of an art record: e or f[i], following one reference.
export function picOf (rec, i) {
  if (!rec) return null
  const v = i == null ? rec.e : rec.f?.[i]
  const pic = typeof v === 'number' ? rec.f?.[v] : v
  return typeof pic === 'string' && pic ? pic : null
}
// Art record with `pic` set for file i (null: the torrent's own), stored once if a sibling has it.
export function withPic (rec, i, pic) {
  const out = { ...(rec?.e != null ? { e: rec.e } : {}), f: { ...(rec?.f || {}) } }
  // file i's picture is about to change: whatever pointed at it gets that picture itself, so
  // references stay one hop deep and a sibling never loses its own artwork
  if (i != null && typeof out.f[i] === 'string' && out.f[i] !== pic) {
    const old = out.f[i]
    const deps = Object.keys(out.f).filter(k => out.f[k] === i)
    if (deps.length) { out.f[deps[0]] = old; for (const k of deps.slice(1)) out.f[k] = +deps[0] }
    if (out.e === i) out.e = deps.length ? +deps[0] : old
  }
  const same = Object.keys(out.f).find(k => typeof out.f[k] === 'string' && out.f[k] === pic)
  if (i == null) out.e = same != null ? +same : pic
  else if (same == null || +same === i) out.f[i] = pic
  else out.f[i] = +same
  return out
}

/**
 * backend: as above, or null (no detail store at all). opts.onError(kind, err): a write failed
 * for good (kind 'quota' | 'write'). opts.shed(): free room for thumbnails (delete the oldest
 * entries' art); resolves false when there is nothing left to shed.
 */
export function createDetail (backend, { cache = 64, onError = () => {}, shed = async () => false } = {}) {
  const files = new Lru(cache)
  const art = new Lru(cache * 4)
  const chain = new Map()
  // File lists written in the same task go to IndexedDB in one transaction: an import or a sync
  // that brings thousands of torrents would otherwise queue thousands of transactions, and the
  // read for the torrent someone opens next would wait behind all of them.
  let batch = null
  let last = Promise.resolve(true) // the result of the latest batch, once it has gone

  async function read (store, lru, h) {
    if (store === 'files' && batch?.list.has(h)) return batch.list.get(h)
    if (lru.has(h)) return lru.get(h)
    let v
    try { v = (await backend?.get(store, h)) ?? null } catch { v = null }
    lru.set(h, v)
    return v
  }

  async function write (store, h, v, lru, sheddable) {
    if (!backend) return false
    lru.set(h, v)
    for (let attempt = 0; ; attempt++) {
      try { await backend.put(store, h, v); return true } catch (err) {
        if (isQuota(err) && sheddable && attempt < SHED_ATTEMPTS && await shed()) continue
        onError(isQuota(err) ? 'quota' : 'write', err)
        return false
      }
    }
  }

  function putFiles (h, list) {
    if (!backend) return Promise.resolve(false)
    files.set(h, list)
    if (!batch) {
      const b = batch = { list: new Map() }
      // a microtask: the upserts of one import or sync batch arrive in one synchronous loop
      b.done = Promise.resolve().then(async () => {
        batch = null
        const entries = [...b.list]
        try {
          if (backend.putMany) await backend.putMany('files', entries)
          else for (const [k, v] of entries) await backend.put('files', k, v)
          return true
        } catch (err) {
          // the cache must not pass for a saved list: the next time the list comes, write it again
          for (const [k, v] of entries) if (files.has(k) && files.get(k) === v) files.delete(k)
          onError(isQuota(err) ? 'quota' : 'write', err)
          return false
        }
      })
      last = b.done
    }
    batch.list.set(h, list)
    return batch.done
  }

  return {
    get available () { return !!backend },
    get durable () { return !!backend?.durable },
    /** -> [[path, length]] or null when the store does not have it. */
    files: h => read('files', files, h),
    cachedFiles: h => files.has(h) ? files.get(h) : undefined,
    putFiles,
    /** Resolves once file lists already handed to putFiles are written. */
    settle: () => batch ? batch.done : last,
    /** True when the backend holds exactly these records (read past the cache): proof of a write. */
    async verify (store, recs) {
      if (!backend) return false
      try {
        for (const [k, v] of recs) if (canon(await backend.get(store, k)) !== canon(v)) return false
        return true
      } catch { return false }
    },
    art: h => read('art', art, h),
    /** undefined: not loaded yet (call thumb()); null: there is none. */
    cachedThumb (key) { const { h, i } = parseKey(key); return art.has(h) ? picOf(art.get(h), i) : undefined },
    async thumb (key) {
      const { h, i } = parseKey(key)
      await chain.get(h)?.catch(() => {}) // a picture being saved right now is the one to give
      return picOf(await read('art', art, h), i)
    },
    // One art record holds every picture of a torrent: read-modify-write, one at a time per torrent.
    putThumb (h, i, pic) {
      const run = (chain.get(h) || Promise.resolve()).then(async () => {
        const rec = withPic(await read('art', art, h), i, pic)
        return write('art', h, rec, art, true)
      })
      chain.set(h, run)
      run.finally(() => { if (chain.get(h) === run) chain.delete(h) })
      return run
    },
    async dropArt (h) { art.set(h, null); try { await backend?.del('art', h) } catch { /* gone anyway */ } },
    async remove (h) {
      files.delete(h); art.delete(h); batch?.list.delete(h)
      for (const s of STORES) { try { await backend?.del(s, h) } catch { /* nothing to remove */ } }
    },
    async keys (store) { try { return (await backend?.keys(store)) || [] } catch { return [] } },
    // Many records at once (migration): one transaction where the backend can.
    async putMany (store, list) {
      if (!backend) return false
      try {
        if (backend.putMany) await backend.putMany(store, list)
        else for (const [k, v] of list) await backend.put(store, k, v)
        for (const [k, v] of list) (store === 'files' ? files : art).set(k, v)
        return true
      } catch (err) { onError(isQuota(err) ? 'quota' : 'write', err); return false }
    }
  }
}
