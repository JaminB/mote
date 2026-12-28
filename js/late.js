// What a page that is going still has to save. Saving the library waits for a lock between tabs and for the compression, and a
// page that is reloaded or closed is gone before either answers. So whatever waits is written down at once under a key of this
// page's own (library.js keepLate), and the next start takes it over. The library's own keys are never written without the lock:
// a manifest from one tab could name segments another tab has just taken away.
//
//   mote:late:<page>   { v, at, prefs: { key: [value | null, was] }, docs: { id: doc }, lists: { id: doc } }
//
// was: what was stored when the setting was changed (null: nothing). Settings have no stamp: one counts only while that is still so.
import { isQuota } from './db.js'

export const LATE_PREFIX = 'mote:late:'
const FORMAT = 1
const KEEP = 30 * 24 * 3600e3 // ms one of a newer version is kept for the page that can read it
const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v)

/** Writes it down under key: all, or what is worth most and fits. -> { wrote, all } */
export function writeLate (storage, key, { prefs, docs, lists }, now = Date.now()) {
  const size = what => Object.values(what).reduce((n, o) => n + Object.keys(o).length, 0)
  const whole = size({ prefs, docs, lists })
  for (const what of [{ prefs, docs, lists }, { prefs, docs }, { prefs, lists }, { prefs }]) {
    if (!size(what)) continue
    try { storage.setItem(key, JSON.stringify({ v: FORMAT, at: now, ...what })); return { wrote: true, all: size(what) === whole } } catch { /* full */ }
  }
  return { wrote: false, all: !whole }
}

/**
 * What pages before this one left, the oldest first: [{ key, text, prefs, docs, lists }]. A damaged one goes, nobody can read it.
 * One of a newer version stays for the page that wrote it, but not for ever.
 */
export function readLate (storage, now = Date.now()) {
  const found = []; const out = []
  for (let i = 0; i < (storage.length ?? 0); i++) { const k = storage.key(i); if (k?.startsWith(LATE_PREFIX)) found.push(k) }
  for (const key of found) {
    const text = storage.getItem(key)
    let p = null
    try { p = JSON.parse(text) } catch { /* damaged */ }
    if (!isObj(p) || !Number.isFinite(p.v) || !Number.isFinite(p.at)) { storage.removeItem(key); continue }
    if (p.v !== FORMAT) { if (now - p.at > KEEP) storage.removeItem(key); continue }
    const part = name => isObj(p[name]) ? p[name] : {}
    out.push({ key, text, at: p.at, prefs: part('prefs'), docs: part('docs'), lists: part('lists') })
  }
  return out.sort((a, b) => a.at - b.at)
}

/** It is saved: gone, unless the page it is from wrote it anew meanwhile. */
export function dropLate (storage, { key, text }) { if (storage.getItem(key) === text) storage.removeItem(key) }

/**
 * write() (synchronous; it leaves nothing behind when it throws), and when storage is full once more without the notes under keys:
 * what they hold is in memory, and they must not take the room of the save that makes them needless. Failed even so, they are back.
 */
export function withoutNotes (storage, keys, write) {
  try { return write() } catch (err) {
    const were = isQuota(err) ? keys.map(k => [k, storage.getItem(k)]).filter(([, text]) => text != null) : []
    if (!were.length) throw err
    for (const [k] of were) storage.removeItem(k)
    try { return write() } catch (again) {
      for (const [k, text] of were) try { storage.setItem(k, text) } catch { /* it held this a moment ago */ }
      throw again
    }
  }
}
