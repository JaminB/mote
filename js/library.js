// Persistent inventory: magnet links, metadata pulled from them, and the file lists.
// Stored as ONE deflate-compressed, base64 blob in localStorage. File contents are never stored.
import { deflate, inflate, b64uEncode, b64uDecode } from './codec.js'

const KEY = 'mote:library:v1'
const OLD_KEY = 'magnetic:library:v1' // pre-rename name; migrated once on load
const te = new TextEncoder(); const td = new TextDecoder()

let items = new Map() // infohash -> entry
let timer = null
const listeners = new Set()
export const onChange = fn => { listeners.add(fn); return () => listeners.delete(fn) }
const emit = () => listeners.forEach(fn => fn())

export async function load () {
  if (!localStorage.getItem(KEY) && localStorage.getItem(OLD_KEY)) {
    localStorage.setItem(KEY, localStorage.getItem(OLD_KEY)); localStorage.removeItem(OLD_KEY)
  }
  const raw = localStorage.getItem(KEY)
  items = new Map()
  if (!raw) return
  try {
    const json = td.decode(await inflate(b64uDecode(raw)))
    for (const e of JSON.parse(json)) items.set(e.h, e)
  } catch (err) { console.warn('library unreadable, starting fresh', err) }
}

async function write (list) {
  const json = JSON.stringify(list)
  localStorage.setItem(KEY, b64uEncode(await deflate(te.encode(json))))
}

export async function flush () {
  clearTimeout(timer); timer = null
  let list = [...items.values()]
  for (let attempt = 0; attempt < 6; attempt++) {
    try { await write(list); return true } catch {
      // Quota: shed the heaviest optional data first (thumbnails of oldest entries)
      const oldest = [...list].sort((a, b) => (a.opened || 0) - (b.opened || 0)).find(x => x.th || x.files?.some(f => f.th))
      if (!oldest) return false
      oldest.th = null; oldest.files?.forEach(f => { f.th = null })
    }
  }
  return false
}
function schedule () { emit(); clearTimeout(timer); timer = setTimeout(flush, 400) }

export const all = () => [...items.values()].sort((a, b) => (b.opened || 0) - (a.opened || 0))
export const get = h => items.get(h)
export const has = h => items.has(h)

export function upsert (h, patch) {
  const cur = items.get(h) || { h, added: Date.now(), opened: Date.now() }
  Object.assign(cur, patch)
  items.set(h, cur)
  schedule()
  return cur
}
export function touch (h) { const e = items.get(h); if (e) { e.opened = Date.now(); schedule() } }
export function remove (h) { items.delete(h); schedule() }
export function clear () { items.clear(); schedule() }

export function setProgress (h, idx, t, d) {
  const e = items.get(h); if (!e) return
  e.pos = e.pos || {}
  if (d && t > d - 15) delete e.pos[idx] // finished: forget
  else e.pos[idx] = [Math.floor(t), Math.floor(d || 0)]
  clearTimeout(timer); timer = setTimeout(flush, 1500)
}

export function usage () {
  const raw = localStorage.getItem(KEY) || ''
  return { bytes: raw.length, count: items.size }
}

export async function exportJSON () {
  return JSON.stringify([...items.values()])
}
export async function importJSON (text) {
  const list = JSON.parse(text)
  let n = 0
  for (const e of list) if (e?.h && /^[0-9a-f]{40}$/.test(e.h) && !items.has(e.h)) { items.set(e.h, e); n++ }
  schedule()
  return n
}
