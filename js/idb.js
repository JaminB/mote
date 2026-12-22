// The IndexedDB backend for detail.js and plugin-store.js: one database ("mote"), one object store per
// record kind. Deliberately thin; every decision is in detail.js / plugin-store.js. Resolves null when
// IndexedDB is missing, refuses to open (private modes) or stays blocked, and the page then runs
// without it.
//
// Upgrades only ever add stores. The database is opened at whatever version it has; only when a store
// this page needs is missing is it reopened one version higher to create it, so the stores already
// there (file lists, thumbnails) are never touched, and a database a newer page upgraded further
// opens here as it is instead of failing with a VersionError.
import { STORES as DETAIL_STORES } from './detail.js'
import { STORE as BOOKS } from './bookinfo.js'
import { STORE as MEDIA } from './mediainfo.js'

export const DB_NAME = 'mote'
export const PLUGIN_STORES = ['plugins', 'pdata', 'pmeta'] // plugin-store.js
export const STORES = [...DETAIL_STORES, ...PLUGIN_STORES, BOOKS, MEDIA]

export function openIdb (factory = globalThis.indexedDB, { name = DB_NAME, timeout = 3000, stores = STORES } = {}) {
  if (!factory?.open) return Promise.resolve(null)
  return new Promise(resolve => {
    let done = false
    const finish = v => { if (!done) { done = true; clearTimeout(timer); resolve(v) } }
    const timer = setTimeout(() => finish(null), timeout) // blocked by another tab, or never answers
    const attempt = (version, tries) => {
      let req
      try { req = version == null ? factory.open(name) : factory.open(name, version) } catch { return finish(null) }
      req.onupgradeneeded = () => {
        const db = req.result
        for (const s of stores) if (!db.objectStoreNames.contains(s)) db.createObjectStore(s)
      }
      req.onsuccess = () => {
        const db = req.result
        db.onversionchange = () => db.close() // a newer page is upgrading: let it
        if (done) { db.close(); return }
        if (stores.every(s => db.objectStoreNames.contains(s))) return finish(wrap(db))
        const next = (db.version || 1) + 1
        db.close()
        if (tries > 2) return finish(null)
        attempt(next, tries + 1)
      }
      req.onerror = () => finish(null)
    }
    attempt(null, 0)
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
