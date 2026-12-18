// The IndexedDB backend for detail.js: one database ("mote"), one object store per record kind.
// Deliberately thin; every decision is in detail.js. Resolves null when IndexedDB is missing,
// refuses to open (private modes) or stays blocked, and the page then runs without it.
import { STORES } from './detail.js'

export const DB_NAME = 'mote'
export const DB_VERSION = 1

export function openIdb (factory = globalThis.indexedDB, { name = DB_NAME, timeout = 3000 } = {}) {
  if (!factory?.open) return Promise.resolve(null)
  return new Promise(resolve => {
    let done = false
    const finish = v => { if (!done) { done = true; clearTimeout(timer); resolve(v) } }
    const timer = setTimeout(() => finish(null), timeout) // blocked by another tab, or never answers
    let req
    try { req = factory.open(name, DB_VERSION) } catch { return finish(null) }
    req.onupgradeneeded = () => {
      const db = req.result
      for (const s of STORES) if (!db.objectStoreNames.contains(s)) db.createObjectStore(s)
    }
    req.onsuccess = () => {
      const db = req.result
      db.onversionchange = () => db.close() // a newer page is upgrading: let it
      if (done) { db.close(); return }
      finish(wrap(db))
    }
    req.onerror = () => finish(null)
  })
}

function wrap (db) {
  const run = (store, mode, fn) => new Promise((resolve, reject) => {
    let tx; let r
    try { tx = db.transaction(store, mode); r = fn(tx.objectStore(store)) } catch (err) { return reject(err) }
    tx.oncomplete = () => resolve(r?.result)
    tx.onerror = tx.onabort = () => reject(tx.error || new Error('IndexedDB request failed'))
  })
  return {
    durable: true,
    get: (s, k) => run(s, 'readonly', o => o.get(k)),
    put: (s, k, v) => run(s, 'readwrite', o => o.put(v, k)),
    putMany: (s, list) => run(s, 'readwrite', o => { for (const [k, v] of list) o.put(v, k) }),
    del: (s, k) => run(s, 'readwrite', o => o.delete(k)),
    keys: s => run(s, 'readonly', o => o.getAllKeys())
  }
}
