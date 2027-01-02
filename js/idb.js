// The IndexedDB backend for detail.js and plugin-store.js: one database ("mote"), one object store per
// record kind. Deliberately thin; every decision is in detail.js / plugin-store.js. Resolves null when
// IndexedDB is missing, refuses to open (private modes) or stays blocked, and the page then runs
// without it.
//
// Upgrades only ever add stores. The database is opened at whatever version it has; only when a store
// this page needs is missing is it reopened one version higher to create it, so the stores already
// there (file lists, thumbnails) are never touched, and a database a newer page upgraded further
// opens here as it is instead of failing with a VersionError.
import { STORES as DETAIL_STORES, isQuota } from './detail.js'
import { STORE as BOOKS } from './bookinfo.js'
import { STORE as MEDIA } from './mediainfo.js'
import { MARKS, TEXTS } from './markstore.js'
import { KEPT } from './keptbooks.js'

export const DB_NAME = 'mote'
export const PLUGIN_STORES = ['plugins', 'pdata', 'pmeta'] // plugin-store.js
export const STORES = [...DETAIL_STORES, ...PLUGIN_STORES, BOOKS, MEDIA, MARKS, TEXTS, KEPT]

export async function openIdb (factory = globalThis.indexedDB, opts = {}) {
  const db = await connect(factory, opts)
  return db && wrap(db, () => connect(factory, { name: opts.name, stores: opts.stores }))
}

// The page's start waits longer than a reopen does: without the database it runs without the plugins, file lists and
// pictures it has, until it is loaded again. Less than the 20 s after which index.html says that nothing has started.
export const START_WAIT = { slow: 2500, timeout: 12000 }
export const START_TEXT = {
  slow: 'Opening what this browser keeps for Mote…',
  late: 'This browser\'s storage did not open in time. Your plugins, file lists and pictures are missing until you load Mote again.',
  reload: 'load again'
}
/** openIdb for the page's start. toast: ui.js's; reload(): loads the page again. A wait is shown, and so is giving up. */
export async function openAtStart (factory, { toast, reload, slow = START_WAIT.slow, timeout = START_WAIT.timeout }) {
  let note = null
  const timer = setTimeout(() => { note = toast(START_TEXT.slow, '', { stay: true }) }, slow)
  const onTimeout = () => toast(START_TEXT.late, 'bad', { label: START_TEXT.reload, stay: true, run: reload })
  try { return await openIdb(factory, { timeout, onTimeout }) } finally { clearTimeout(timer); note?.remove() }
}

// A raw connection, or null. Its onclosed runs when another tab's newer page upgrades the database and
// this connection is let go.
function connect (factory, { name = DB_NAME, timeout = 3000, stores = STORES, onTimeout } = {}) {
  if (!factory?.open) return Promise.resolve(null)
  return new Promise(resolve => {
    let done = false
    const finish = v => { if (!done) { done = true; clearTimeout(timer); resolve(v) } }
    const timer = setTimeout(() => { finish(null); onTimeout?.() }, timeout) // blocked by another tab, or never answers
    const attempt = (version, tries) => {
      let req
      try { req = version == null ? factory.open(name) : factory.open(name, version) } catch { return finish(null) }
      req.onupgradeneeded = () => {
        const db = req.result
        for (const s of stores) if (!db.objectStoreNames.contains(s)) db.createObjectStore(s)
      }
      req.onsuccess = () => {
        const db = req.result
        db.onversionchange = () => { db.close(); db.onclosed?.() } // a newer page is upgrading: let it
        if (done) { db.close(); return }
        if (stores.every(s => db.objectStoreNames.contains(s))) return finish(db)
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

// After another tab upgraded the database this tab's connection is closed: the next request opens it
// again (at the new version, with every store) instead of failing on the closed one until a reload.
function wrap (first, reconnect) {
  let db = first
  let opening = null
  const watch = d => {
    if (d) d.onclosed = () => { if (db === d) db = null }
    return d
  }
  watch(first)
  const current = () => db ? Promise.resolve(db) : (opening ||= reconnect().then(d => { opening = null; db = watch(d); return d }))
  const run = (store, mode, fn) => current().then(d => new Promise((resolve, reject) => {
    if (!d) return reject(new Error('IndexedDB is closed'))
    let tx; let r
    try { tx = d.transaction(store, mode); r = fn(tx.objectStore(store)) } catch (err) { return reject(err) }
    tx.oncomplete = () => resolve(r?.result)
    // a full store may be said by the request first, while the transaction has no error yet
    tx.onerror = e => reject(e?.target?.error || tx.error || new Error('IndexedDB request failed'))
    tx.onabort = () => reject(tx.error || new Error('IndexedDB request failed'))
  }))
  // Opened books are kept only so that they need not be fetched again (keptbooks.js), so they are the first thing to go: a
  // write that finds the browser full takes them away and runs once more. It changed nothing the first time.
  const giving = async (stores, write) => {
    try { return await write() } catch (err) {
      if (!isQuota(err) || stores.includes(KEPT)) throw err
      const freed = await run(KEPT, 'readonly', o => o.getAllKeys()).then(k => k.length && run(KEPT, 'readwrite', o => o.clear()).then(() => true)).catch(() => false)
      if (!freed) throw err
      return write()
    }
  }
  return {
    durable: true,
    get: (s, k) => run(s, 'readonly', o => o.get(k)),
    put: (s, k, v) => giving([s], () => run(s, 'readwrite', o => o.put(v, k))),
    putMany: (s, list) => giving([s], () => run(s, 'readwrite', o => { for (const [k, v] of list) o.put(v, k) })),
    del: (s, k) => run(s, 'readwrite', o => o.delete(k)),
    // one transaction over several stores: fn(t) reads with t and decides what to write, awaiting nothing but t. All of
    // its writes happen or none does (it threw, the store is full, the tab closed), and no other tab's fall between.
    tx: (names, mode, fn) => giving(names, () => current().then(d => new Promise((resolve, reject) => {
      if (!d) return reject(new Error('IndexedDB is closed'))
      let out; let failed = null
      const tx = d.transaction(names, mode)
      const ask = (s, make) => {
        const p = new Promise((resolve, reject) => { const r = make(tx.objectStore(s)); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error) })
        p.catch(() => {}) // the transaction reports it
        return p
      }
      tx.oncomplete = () => resolve(out)
      tx.onabort = () => reject(failed || tx.error || new Error('IndexedDB request failed'))
      const t = { get: (s, k) => ask(s, o => o.get(k)), put: (s, k, v) => ask(s, o => o.put(v, k)), del: (s, k) => ask(s, o => o.delete(k)), keys: s => ask(s, o => o.getAllKeys()) }
      fn(t).then(v => { out = v }, err => { failed = err; try { tx.abort() } catch { reject(err) } })
    }))),
    keys: s => run(s, 'readonly', o => o.getAllKeys())
  }
}
