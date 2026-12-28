// What a page that is going still has to save. Saving the library waits for a lock between tabs and for the compression, and a
// page that is reloaded or closed is gone before either answers. So whatever waits is written down at once under a key of this
// page's own (library.js keepLate), and the next start takes it over. The library's own keys are never written without the lock:
// a manifest from one tab could name segments another tab has just taken away.
//
//   mote:late:<page>   { v, at, prefs: { key: value | null }, docs: { id: doc }, lists: { id: doc } }
export const LATE_PREFIX = 'mote:late:'
const FORMAT = 1
const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v)

/** Writes it down under key. When not all of it fits, the settings alone. -> written */
export function writeLate (storage, key, { prefs, docs, lists }, now = Date.now()) {
  for (const what of [{ prefs, docs, lists }, { prefs }]) {
    if (!Object.values(what).some(o => Object.keys(o).length)) return false
    try { storage.setItem(key, JSON.stringify({ v: FORMAT, at: now, ...what })); return true } catch { /* full */ }
  }
  return false
}

/** What pages before this one left, the oldest first: [{ key, text, prefs, docs, lists }]. One of a newer version is left alone. */
export function readLate (storage) {
  const found = []
  for (let i = 0; i < (storage.length ?? 0); i++) { const k = storage.key(i); if (k?.startsWith(LATE_PREFIX)) found.push(k) }
  return found.flatMap(key => {
    const text = storage.getItem(key)
    try {
      const p = JSON.parse(text)
      if (!isObj(p) || p.v !== FORMAT) return []
      const part = name => isObj(p[name]) ? p[name] : {}
      return [{ key, text, at: Number.isFinite(p.at) ? p.at : 0, prefs: part('prefs'), docs: part('docs'), lists: part('lists') }]
    } catch { return [] }
  }).sort((a, b) => a.at - b.at)
}

/** It is saved: gone, unless the page it is from wrote it anew meanwhile. */
export function dropLate (storage, { key, text }) { if (storage.getItem(key) === text) storage.removeItem(key) }
