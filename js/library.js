// Persistent inventory: magnet links, metadata pulled from them, and the file lists.
// Stored as ONE deflate-compressed, base64 blob in localStorage. File contents are never stored.
//
// Stored shape, v2:  { v: 2, items: [Entry], cols: [], prefs? }  (cols: reserved for collections)
//   prefs  = { key: string | number | boolean }: small page settings, e.g. "continue without the
//            bridge". Optional and additive, so a page that predates it still reads the blob (and
//            drops the field when it writes); it is never exported or imported.
//   Entry  = { h, n, size, tr, added, opened, th?, files?: [File], pos?, w?, ov? }
//   File   = { p, l, x?, th?, tr? }
//     x    what tags and playback taught: title, artist, album, ..., dur, w, h, tg (1 = tags read)
//     tr   index of an earlier file with the identical thumbnail, which is stored only there
//   pos[idx] = [t, d, at]  resume point     w[idx] = at  watched     ov[idx] = manual identify
//   (`at` is unix seconds; `added` and `opened` are milliseconds, as in v1)
// v1 was a bare array of entries whose files carried the derived metadata `m` and a `cls`.
//
// In memory every file also has `m` (naming.identifyAll + x + ov) and every entry `cls`. Both are
// derived on load and never written, so better naming rules re-sort old libraries for free.
import { deflate, inflate, b64uEncode, b64uDecode } from './codec.js'
import { identifyAll, resolve } from './naming.js'
import { parseFile, classifyTorrent } from './infer.js'

const KEY = 'mote:library:v1' // the name predates v2; the version lives inside the payload
const OLD_KEY = 'magnetic:library:v1' // pre-rename name; migrated once on load
export const VERSION = 2
export const LIMIT = 5 * 1024 * 1024 // approximate: browsers budget localStorage per origin
export const WATCHED_RATIO = 0.9 // played this far, it counts as watched
const TAIL = 15 // or within this many seconds of the end
const SHED_ATTEMPTS = 12
const X_KEYS = ['title', 'artist', 'album', 'albumArtist', 'track', 'disc', 'year', 'genre', 'comp', 'dur', 'w', 'h', 'resolution', 'tg']
const V1_TAGGED = ['title', 'artist', 'album', 'albumArtist', 'track', 'year', 'genre']
const OV_KEYS = ['type', 'title', 'year', 'show', 'season', 'episode', 'edition']
const OV_TYPES = new Set(['movie', 'episode', 'extra', 'track', 'other'])
const HEX40 = /^[0-9a-f]{40}$/
const te = new TextEncoder(); const td = new TextDecoder()

let items = new Map() // infohash -> entry
let cols = []
let prefs = {}
let keep = [] // stored entries that could not be read back; written out untouched
let readOnly = false
let rev = 0
let timer = null
const listeners = new Set()
const errorListeners = new Set()
export const onChange = fn => { listeners.add(fn); return () => listeners.delete(fn) }
export const onError = fn => { errorListeners.add(fn); return () => errorListeners.delete(fn) }
const emit = () => listeners.forEach(fn => fn())
const sec = () => Math.floor(Date.now() / 1000)
const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v)
const finite = v => typeof v === 'number' && Number.isFinite(v)
const MAX_PREFS = 32
const PREF_TYPES = new Set(['string', 'number', 'boolean'])

/* --------------------------------------------------------------- migration */

// Any stored or imported payload -> a v2 payload. Throws on something that is not a library;
// a payload from a newer version throws an error with `newer: true`.
export function migrate (payload) {
  if (Array.isArray(payload)) return { v: VERSION, items: payload.map(e => entryOf(e, true)).filter(Boolean), cols: [], prefs: {} }
  if (isObj(payload) && payload.v === VERSION) {
    return { v: VERSION, items: (Array.isArray(payload.items) ? payload.items : []).map(e => entryOf(e, false)).filter(Boolean), cols: Array.isArray(payload.cols) ? payload.cols : [], prefs: prefsOf(payload.prefs) }
  }
  if (isObj(payload) && finite(payload.v) && payload.v > VERSION) throw Object.assign(new Error('Library was written by a newer version'), { newer: true })
  throw new Error('Not a library')
}

// Only short scalar values survive: prefs are flags, never data.
function prefsOf (p) {
  const out = {}
  if (!isObj(p)) return out
  for (const [k, v] of Object.entries(p).slice(0, MAX_PREFS)) {
    if (PREF_TYPES.has(typeof v) && (typeof v !== 'number' || Number.isFinite(v)) && String(v).length <= 200) out[k] = v
  }
  return out
}

function entryOf (e, v1) {
  if (!isObj(e) || typeof e.h !== 'string' || !HEX40.test(e.h.toLowerCase())) return null
  const out = { ...e }
  delete out.cls // derived in v1, derived again on load
  out.h = e.h.toLowerCase()
  if (!finite(out.added)) out.added = finite(out.opened) ? out.opened : 0
  if (!finite(out.opened)) out.opened = out.added
  if ('files' in out) {
    if (Array.isArray(out.files)) out.files = out.files.map(f => fileOf(f, v1))
    else delete out.files
  }
  const at = Math.floor(out.opened / 1000)
  if (isObj(out.pos)) {
    const pos = {}
    for (const [k, v] of Object.entries(out.pos)) if (Array.isArray(v) && finite(v[0])) pos[k] = [Math.floor(v[0]), Math.floor(v[1] || 0), v1 || !finite(v[2]) ? at : v[2]]
    out.pos = pos
  } else delete out.pos
  for (const k of ['w', 'ov']) if (!isObj(out[k])) delete out[k]
  return out
}

function fileOf (f, v1) {
  const r = { p: typeof f?.p === 'string' ? f.p : '', l: finite(f?.l) ? f.l : 0 } // a bad record keeps its index
  if (!isObj(f)) return r
  if (typeof f.th === 'string' && f.th) r.th = f.th
  if (Number.isInteger(f.tr)) r.tr = f.tr
  if (isObj(f.x)) r.x = f.x
  if (v1 && isObj(f.m)) {
    // v1 wrote tag values over the parsed ones in place; what differs from a fresh parse is what
    // the tags taught. (Compared with parseFile, which is what v1 parsed with.)
    const m = f.m
    const fresh = parseFile(r.p, r.l)
    const x = {}
    for (const k of ['dur', 'w', 'h']) if (finite(m[k]) && m[k] > 0) x[k] = m[k]
    if (m.resolution && m.resolution !== fresh.resolution) x.resolution = m.resolution
    if (m.tagged) {
      x.tg = 1
      for (const k of V1_TAGGED) if (m[k] != null && m[k] !== '' && m[k] !== fresh[k]) x[k] = m[k]
    }
    if (Object.keys(x).length) r.x = x
  }
  return r
}

/* ----------------------------------------------------- stored <-> in memory */

function hydrate (s) {
  const e = { ...s }
  if (s.files) {
    e.files = []
    s.files.forEach((f, i) => {
      const r = { p: f.p, l: f.l }
      if (f.x) r.x = f.x
      const th = f.th || (Number.isInteger(f.tr) && f.tr >= 0 && f.tr < i ? e.files[f.tr].th : null)
      if (th) r.th = th
      e.files.push(r)
    })
  }
  derive(e)
  return e
}

function dehydrate (e) {
  const s = { ...e }
  delete s.cls
  if (s.th == null) delete s.th
  if (e.files) {
    const seen = new Map()
    s.files = e.files.map((f, i) => {
      const r = { p: f.p, l: f.l }
      if (f.x && Object.keys(f.x).length) r.x = f.x
      if (f.th) {
        if (seen.has(f.th)) r.tr = seen.get(f.th)
        else { seen.set(f.th, i); r.th = f.th }
      }
      return r
    })
  }
  for (const k of ['pos', 'w', 'ov']) if (s[k] && !Object.keys(s[k]).length) delete s[k]
  return s
}

// Recompute the derived metadata of one entry from its paths, x and overrides.
function derive (e) {
  if (!e.files) { delete e.cls; return }
  const ms = identifyAll(e.files, e.n || '')
  e.files.forEach((f, i) => { f.m = resolve(ms[i], f.x, e.ov?.[i]) })
  e.cls = classifyTorrent(e.files)
}

/* --------------------------------------------------------------- load/save */

export async function load () {
  if (!localStorage.getItem(KEY) && localStorage.getItem(OLD_KEY)) {
    localStorage.setItem(KEY, localStorage.getItem(OLD_KEY)); localStorage.removeItem(OLD_KEY)
  }
  const raw = localStorage.getItem(KEY)
  items = new Map(); cols = []; prefs = {}; keep = []; readOnly = false; rev++
  if (!raw) return
  let lib
  try {
    lib = migrate(JSON.parse(td.decode(await inflate(b64uDecode(raw)))))
  } catch (err) {
    // Never overwrite a library a newer page wrote: run from memory until reloaded by that page.
    if (err.newer) readOnly = true
    console.warn(err.newer ? 'library written by a newer version; not saving' : 'library unreadable, starting fresh', err)
    return
  }
  cols = lib.cols
  prefs = lib.prefs
  for (const s of lib.items) {
    try { items.set(s.h, hydrate(s)) } catch (err) { keep.push(s); console.warn('library entry unreadable, kept as is', err) }
  }
}

async function write (list) {
  const out = { v: VERSION, items: list.map(dehydrate).concat(keep), cols }
  if (Object.keys(prefs).length) out.prefs = prefs // absent rather than empty: unchanged blobs stay byte-identical
  const json = JSON.stringify(out)
  localStorage.setItem(KEY, b64uEncode(await deflate(te.encode(json))))
}

export async function flush () {
  clearTimeout(timer); timer = null
  if (readOnly) return false
  const list = [...items.values()]
  for (let attempt = 0; attempt < SHED_ATTEMPTS; attempt++) {
    try { await write(list); return true } catch {
      // Quota: shed the heaviest optional data first (thumbnails of oldest entries)
      const oldest = [...list].sort((a, b) => (a.opened || 0) - (b.opened || 0)).find(x => x.th || x.files?.some(f => f.th))
      if (!oldest) break
      oldest.th = null; oldest.files?.forEach(f => { delete f.th })
    }
  }
  errorListeners.forEach(fn => fn())
  return false
}
function changed () { rev++; emit(); clearTimeout(timer); timer = setTimeout(flush, 400) }
function quiet () { rev++; clearTimeout(timer); timer = setTimeout(flush, 1500) }

/* ------------------------------------------------------------------ reading */

export const all = () => [...items.values()].sort((a, b) => (b.opened || 0) - (a.opened || 0))
export const get = h => items.get(h)
export const has = h => items.has(h)
export const revision = () => rev // changes on every mutation, including quiet ones
export const status = () => ({ readOnly })
export const pref = k => prefs[k]

export function usage () {
  const raw = localStorage.getItem(KEY) || ''
  return { bytes: raw.length, count: items.size, limit: LIMIT }
}

/* ------------------------------------------------------------------ writing */

export function upsert (h, patch) {
  const cur = items.get(h) || { h, added: Date.now(), opened: Date.now() }
  Object.assign(cur, patch)
  if ('files' in patch || 'n' in patch) derive(cur)
  items.set(h, cur)
  changed()
  return cur
}
// A setting, saved with the library. null or undefined removes it. Not an onChange event: the
// catalog does not depend on it.
export function setPref (k, v) {
  const next = { ...prefs }
  if (v == null) delete next[k]
  else next[k] = v
  prefs = prefsOf(next)
  clearTimeout(timer); timer = setTimeout(flush, 400)
}
export function touch (h) { const e = items.get(h); if (e) { e.opened = Date.now(); changed() } }
export function remove (h) { items.delete(h); changed() }
export function clear () { items.clear(); keep = []; changed() }

// Merge learned values (tags, duration, dimensions) into one file. Returns its new metadata.
export function learn (h, idx, patch) {
  const e = items.get(h); const f = e?.files?.[idx]
  if (!f) return null
  const x = { ...f.x }
  for (const k of X_KEYS) if (patch?.[k] != null && patch[k] !== '') x[k] = patch[k]
  f.x = x
  derive(e)
  changed()
  return f.m
}

// idx null: the torrent's own picture. A file's picture also becomes the torrent's if it has none.
export function setThumb (h, idx, dataUrl) {
  const e = items.get(h)
  if (!e || !dataUrl) return
  if (idx == null) e.th = dataUrl
  else {
    const f = e.files?.[idx]
    if (!f) return
    f.th = dataUrl
    if (!e.th) e.th = dataUrl
  }
  changed()
}

// Called every few seconds during playback, so it saves quietly; finishing a file is a change.
export function setProgress (h, idx, t, d) {
  const e = items.get(h); if (!e || !finite(t)) return
  e.pos = e.pos || {}
  if (d > 0 && (t >= WATCHED_RATIO * d || t > d - TAIL)) {
    delete e.pos[idx]
    e.w = e.w || {}
    e.w[idx] = sec()
    changed()
  } else {
    e.pos[idx] = [Math.floor(t), Math.floor(d || 0), sec()]
    quiet()
  }
}

export function setWatched (h, idx, on) {
  const e = items.get(h); if (!e) return
  e.w = e.w || {}
  if (on) e.w[idx] = sec()
  else delete e.w[idx]
  if (e.pos) delete e.pos[idx]
  changed()
}

export function setOverride (h, idx, ov) {
  const e = items.get(h); if (!e?.files?.[idx]) return
  e.ov = e.ov || {}
  if (ov && OV_TYPES.has(ov.type)) {
    const clean = {}
    for (const k of OV_KEYS) if (ov[k] != null && ov[k] !== '') clean[k] = ov[k]
    e.ov[idx] = clean
  } else delete e.ov[idx]
  derive(e)
  changed()
}

/* ------------------------------------------------------------ export/import */

export async function exportJSON () {
  return JSON.stringify({ v: VERSION, items: [...items.values()].map(dehydrate).concat(keep), cols })
}

// Accepts v1 (bare array) and v2 exports. Entries already in the library are left alone.
export async function importJSON (text) {
  const lib = migrate(JSON.parse(text))
  let n = 0
  for (const s of lib.items) if (!items.has(s.h)) { items.set(s.h, hydrate(s)); n++ }
  changed()
  return n
}
