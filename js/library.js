// The library: the torrents this browser knows, with what was learned about their files.
//
// Two tiers, both in the browser:
//   index   localStorage, under one prefix (db.js): per torrent only what is needed to list, group,
//           search, sort and resume without opening anything else. Light enough to load at once.
//   detail  IndexedDB (detail.js): full file lists and thumbnails, read when something is opened.
//
// Index document (format 3), one per torrent:
//   { h, u, n, size, tr, added, opened, pos?, w?, ov?, fc?, mf?, nm?, t?, tc?, fb?, nw? }
//   u    last-updated stamp (docs.js says when it moves); tombstones are { h, u, x: 1 }
//   fc   number of files in the torrent (absent: no file list yet)
//   mf   the media files the catalog places: [[idx, path, length, x?], ...]; samples and every
//        other file (subtitles, artwork, nfo...) live only in the detail tier
//   tf   the ebooks among the files: [[idx, path, length, x?], ...]. Not in mf, where an older page would take them for
//        media; counted in nm all the same. Absent in what a page from before 0.12.0 wrote, whatever files there are:
//        such a torrent is looked through once (lookThrough). A PDF, or a text file the user called a book, stands
//        here too. A pack of thousands is cut (TEXTS_MAX, TEXTS_ROOM): what is not listed is read from the detail
//   nm   counts of the files left out of mf, by kind, so the torrent is still described right
//   t    [torrent has a picture (0/1), ...file indexes with a picture]: local to this browser
//   tc   [...file indexes whose picture is the file's own cover (embedded, attached, a poster.jpg beside it)],
//        sorted: local to this browser. Absent: not known, taken for a frame captured while it played
//   fb   the full file list is backed up to the bridge (sync.js): local to this browser
//   tp   1: the trackers in tr may not be all of them (codec.js trackersTold 'part')
//   nw   { n, s, d, k }: the item is no torrent (netitem.js), `h` only looks like an info-hash. In memory `net` is its network
//   pos[idx] = [t, d, at]  resume point   w[idx] = at  watched   ov[idx] = manual identify
//   ov[idx].use  'own' | 'looked': which side's picture and words go first (a choice, not an identify:
//        { use } alone sets no type and settles no doubt)
//   ov[idx].apart  1: this book to read is not the recording of the same name (type 'ebook' only)
//   ov[idx].pick  the work the user picked by hand at a lookup site, by that site's id ("movie:tt0012345",
//        matchpick.js); like use, no identify: { pick } and { use, pick } set no type and settle no doubt
//   x    what tags and playback taught: title, artist, album, ..., dur, w, h, tg (1: read by the old tag
//        reader; 2: read by peek.js, complete, whatever it found). Of an ebook (peekbook.js) also series, si (its
//        number in it), lang, fl (1: fixed pages), lk (1: locked by its seller), rtl (1)
// `added`/`opened`/`u` are milliseconds, `at` unix seconds. Collections are the document `_cols`, the
// playlists have keys of their own beside the index (playlist-store.js), written after it.
//
// In memory every entry has `files` (the full list once the detail is loaded, else a sparse array
// holding only the media files, `partial: true`), `m` per file and `cls`, all derived on load and
// never written, so better naming rules re-sort old libraries for free. A file's or torrent's `th`
// in memory is a thumbnail key ('<hash>' or '<hash>:<idx>'): thumb(key) gives the picture.
//
// Before format 3 the whole library was ONE deflate+base64 blob, `mote:library:v1` (v2 payload
// { v: 2, items, cols, prefs? }; v1 a bare array). It is migrated on load and kept as a backup
// until both tiers have been written and read back.
import { Store, FORMAT, PREFIX } from './db.js'
import { createDetail, memoryBackend, readOnlyView, thumbKey, withPic } from './detail.js'
import { createIndex } from './search.js'
import { parse } from './query.js'
import * as D from './docs.js'
import { deflate, inflate, b64uEncode, b64uDecode } from './codec.js'
import { identifyAll, resolve } from './naming.js'
import { parseFile, classifyTorrent } from './infer.js'
import { applySupplied, suppliedOf } from './source-fields.js'
import { markBooks } from './books.js'
import { markTexts, mayBeText } from './texts.js'
import { PICK_ANY } from './matchpick.js'
import { networkOf } from './netitem.js'
import { PlaylistStore, LIST_PREFIX, listDoc } from './playlist-store.js'
import { LATE_PREFIX, dropLate, readLate, withoutNotes, writeLate } from './late.js'
import { PLAYLIST_LIMITS, refuse, cleanPlaylist, playlistInfo, playlistId, songsOf, holds, makePlaylist, renamePlaylist, addSongs, removeSongs, moveSong } from './playlists.js'

export const LEGACY_KEY = 'mote:library:v1' // the single blob of format 2 and before
const OLD_KEY = 'magnetic:library:v1' // its pre-rename name
export const VERSION = FORMAT
export const EXPORT_VERSION = 2 // exports stay v2, so any version of the page can import them
export const LIMIT = 5 * 1024 * 1024 // approximate: browsers budget localStorage per origin
export const WATCHED_RATIO = 0.9 // played this far, it counts as watched
const TAIL = 15 // or within this many seconds of the end
const CHAPTER_TAIL = 60 // an audiobook chapter: this close to the end, whatever its length
const X_KEYS = ['title', 'artist', 'album', 'albumArtist', 'track', 'disc', 'year', 'genre', 'comp', 'dur', 'w', 'h', 'resolution', 'tg', 'ch', 'series', 'si', 'lang', 'fl', 'lk', 'rtl']
const MARKS_MAX = 128 * 1024 // bytes of chapter marks kept per torrent: the bridge refuses an item over 256 KiB (sync.js)
// Bytes the ebooks of one torrent may take in its document: about half with what was read from them, then names only. Never
// more than all the rest leaves of TEXTS_ROOM. The bridge refuses an item over 256 KiB, and then no place in it is synced, so
// the other 40 KiB are for what an older page, which cannot cut the ebooks, adds to it: places and edits.
const TEXTS_MAX = 112 * 1024
const TEXTS_ROOM = 216 * 1024
const TEXTS_ROWS = 8000 // no document written here has more; another's are left unread before any work is done on them
// Characters that stay free in this browser's storage when it takes up the ebooks of an older library.
const LOOK_SPARE = 512 * 1024
const V1_TAGGED = ['title', 'artist', 'album', 'albumArtist', 'track', 'year', 'genre']
const OV_KEYS = ['type', 'title', 'year', 'show', 'season', 'episode', 'edition', 'author', 'series', 'seriesIndex', 'narrator', 'artist', 'album']
const BOOK_OPTIONAL = ['author', 'series', 'seriesIndex', 'narrator', 'year']
const OV_TYPES = new Set(['movie', 'episode', 'extra', 'track', 'chapter', 'ebook', 'other'])
const USES = new Set(['own', 'looked'])
// what an override keeps whatever the identify says: the source chosen and the work picked (no identify of their own)
const KEPT = ['use', 'pick']
const HEX40 = /^[0-9a-f]{40}$/
const MAX_PREFS = 32
const PREF_TYPES = new Set(['string', 'number', 'boolean'])
const te = new TextEncoder(); const td = new TextDecoder()

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v)
const finite = v => typeof v === 'number' && Number.isFinite(v)
const sec = () => Math.floor(Date.now() / 1000)
const isMedia = m => (m?.kind === 'video' || m?.kind === 'audio') && !m.sample

let cfg = { backend: undefined, lock: undefined, spare: [] }
let store = null
let detail = createDetail(null)
// Built on first use (a search, or warmSearch() when the page is idle), then kept current.
let index = null
let items = new Map() // infohash -> entry (in memory)
let tombs = new Map() // infohash -> tombstone document
let nets = new Map() // id -> `nw` of items removed since the page began, none of them a torrent: a tombstone does not say so
let cols = []; let colsU = 0
let lists = new PlaylistStore(null) // the playlists (playlist-store.js), their tombstones too
let listTimer = null // lists that did not fit are tried again
let prefs = {}
let own = new Map() // settings not saved yet: key -> [value, what was stored when it was changed, true: from another page's note], null: none
let sent = [] // of those, what the commit under way writes
let left = false // this page wrote down what waits (late.js)
let taken = [] // what pages before this one wrote down, in memory here and not saved yet
const LATE = LATE_PREFIX + Math.random().toString(36).slice(2)
let bad = new Map() // documents that could not be read: written back untouched
let held = new Map() // id -> { tf, nm? }: the ebooks its document has here in place of all of them: storage is full (takeBack)
let patient = false // a save that fails for room before a playlist or anything else makes way for it
let dirty = new Set() // ids changed in memory, not yet settled into the index store
let readOnly = false
let mode = 'index' // 'legacy': the index could not be written beside the old blob; saving the old way
let backup = null // { key, fp }: the old blob, kept because the detail tier could not take its data
let rev = 0
let timer = null
let flushing = Promise.resolve()
const LISTS_AGAIN = 60000
const listeners = new Set()
const errorListeners = new Set()
const stampListeners = new Set()
const pushedListeners = new Set()
const watchedListeners = new Set()
const pushedTold = new Set() // ids of lists the listeners heard of: once each, until it has a place again
export const onChange = fn => { listeners.add(fn); return () => listeners.delete(fn) }
export const onError = fn => { errorListeners.add(fn); return () => errorListeners.delete(fn) }
/** fn(id, kind): a document's synced content changed here (kind 'normal' | 'quiet'). For sync.js. */
export const onStamp = fn => { stampListeners.add(fn); return () => stampListeners.delete(fn) }
/** fn(names): these playlists were stored, and the growing library took their room: they are only in memory now. Told once for each list. */
export const onPushedOut = fn => { pushedListeners.add(fn); return () => pushedListeners.delete(fn) }
/** fn(h, idx, what): a player of this page is at a place (what: { t, d, over, replay }), or the owner marked the file by hand (true or false). Not what a sync brings, and never an item that is no torrent. For watchtell.js. */
export const onWatched = fn => { watchedListeners.add(fn); return () => watchedListeners.delete(fn) }
const tellWatched = (h, idx, what) => { if (items.get(h)?.nw == null) watchedListeners.forEach(fn => fn(h, idx, what)) }
const emit = () => listeners.forEach(fn => fn())
const fail = kind => errorListeners.forEach(fn => fn(kind))

/**
 * Before load(): backend for the detail tier (idb.js, or null for none), cross-tab lock for the index, spare: the
 * page's own localStorage keys that are dropped when a save of the library finds storage full, without a copy; the page may write them again.
 */
export function configure (o = {}) { cfg = { ...cfg, ...o } }

/* --------------------------------------------------------------- migration */

// Any stored or imported v1/v2 payload -> a v2 payload. Throws on something that is not a library;
// a payload from a newer version throws an error with `newer: true`.
export function migrate (payload) {
  if (Array.isArray(payload)) return { v: 2, items: payload.map(e => entryOf(e, true)).filter(Boolean), cols: [], prefs: {} }
  if (isObj(payload) && payload.v === 2) {
    const out = { v: 2, items: (Array.isArray(payload.items) ? payload.items : []).map(e => entryOf(e, false)).filter(Boolean), cols: Array.isArray(payload.cols) ? payload.cols : [], prefs: prefsOf(payload.prefs) }
    if (Array.isArray(payload.dead)) out.dead = payload.dead.filter(d => isObj(d) && typeof d.h === 'string' && HEX40.test(d.h) && finite(d.u)).map(d => D.tomb(d.h, d.u))
    return out
  }
  if (isObj(payload) && finite(payload.v) && payload.v > 2) throw Object.assign(new Error('Library was written by a newer version'), { newer: true })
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
  if ('pa' in out) { const pa = annotationsOf(out.pa); if (pa) out.pa = pa; else delete out.pa }
  if ('by' in out && !(typeof out.by === 'string' && out.by.length <= 64 && PLUGIN_ID.test(out.by))) delete out.by
  if ('tp' in out && out.tp !== 1) delete out.tp
  return out
}

// Plugins' notes on an item (plugin-api.js library.annotate): { <plugin id>: small JSON object }.
// Synced and exported with the item like the rest of its index document.
export const ANNOTATION_MAX = 4096
const MAX_ANNOTATORS = 16
const PLUGIN_ID = /^[a-z0-9]+(\.[a-z0-9-]+)+$/
function annotationsOf (pa) {
  if (!isObj(pa)) return null
  const out = {}
  for (const [id, v] of Object.entries(pa)) {
    if (Object.keys(out).length >= MAX_ANNOTATORS) break
    if (PLUGIN_ID.test(id) && id.length <= 64 && isObj(v) && JSON.stringify(v).length <= ANNOTATION_MAX) out[id] = v
  }
  return Object.keys(out).length ? out : null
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

// A v2 stored entry -> { e: in-memory entry, files: [[p, l]] | null, art: record | null }.
function fromV2 (s) {
  const pics = []
  let art = null
  const e = { ...s }
  // tc is this browser's own: never taken from a file or another copy (an undo puts it back itself, applyImport)
  delete e.files; delete e.th; delete e.tc
  if (Array.isArray(s.files)) {
    e.files = s.files.map((f, i) => {
      const r = { p: f.p, l: f.l }
      if (f.x) r.x = f.x
      const pic = f.th || (Number.isInteger(f.tr) && f.tr >= 0 && f.tr < i ? pics[f.tr] : null)
      pics[i] = pic || null
      if (pic) { art = withPic(art, i, pic); r.th = thumbKey(s.h, i) }
      return r
    })
    e.partial = false
  }
  if (typeof s.th === 'string' && s.th) { art = withPic(art, null, s.th); e.th = s.h }
  e.u = finite(s.u) ? s.u : D.lastActivity(s)
  derive(e)
  return { e, files: e.files ? e.files.map(f => [f.p, f.l]) : null, art }
}

/* --------------------------------------------------- index document <-> memory */

// Recompute the derived metadata of one entry from its paths, x and overrides. A partial entry
// (detail not loaded) derives from its media files alone, keeping their real indexes. Metadata a
// source supplied (a plugin's note { md }, SOURCES.md) sits between the two: file names < supplied <
// embedded tags (x) < the user's own identify (ov).
export function derive (e) {
  const net = networkOf(e)
  if (net) e.net = net; else delete e.net
  if (!e.files) { delete e.cls; return }
  const md = e.pa ? suppliedOf(e.pa, { by: e.by })?.md : null
  if (!e.partial) {
    const ms = applySupplied(readNames(e.files, e, i => i), md)
    e.files.forEach((f, i) => { f.m = resolve(ms[i], f.x, e.ov?.[i]) })
    books(e, e.files, i => i, md)
    e.cls = classifyTorrent(e.files)
    return
  }
  const idx = []; const list = []
  e.files.forEach((f, i) => { idx.push(i); list.push(f) })
  const ms = applySupplied(readNames(list, e, k => idx[k]), md)
  ms.forEach((m, k) => {
    if (m.ownerIdx != null) m.ownerIdx = idx[m.ownerIdx]
    list[k].m = resolve(m, list[k].x, e.ov?.[idx[k]])
  })
  books(e, list, k => idx[k], md)
  const texts = list.filter(f => f.m?.type === 'ebook')
  e.cls = classifyTorrent(list.filter(f => f.m?.kind !== 'ebook' && f.m?.type !== 'ebook'), e.nm, texts) // nm counts those already
}
// What the names say. Files the user made something else (an extra) are no format of the film any more; formats whose
// edits differ, or of which only some were edited, are read each for itself.
function readNames (list, e, indexOf) {
  const edit = k => { const o = e.ov?.[indexOf(k)]; return o?.type ? o : null }
  const what = o => o && JSON.stringify(Object.entries(o).filter(([k]) => !KEPT.includes(k)).sort(([a], [b]) => a < b ? -1 : 1))
  const apart = new Set(list.flatMap((f, k) => edit(k) && !WORKS.has(edit(k).type) ? [k] : []))
  const ms = identifyAll(list, e.n || '', apart)
  const said = new Map() // group -> what its first file's edit says
  const torn = new Set()
  ms.forEach((m, k) => {
    if (m.enc == null) return
    if (!said.has(m.enc)) said.set(m.enc, what(edit(k)))
    else if (said.get(m.enc) !== what(edit(k))) torn.add(m.enc)
  })
  if (!torn.size) return ms
  ms.forEach((m, k) => { if (torn.has(m.enc)) apart.add(k) })
  return identifyAll(list, e.n || '', apart)
}
const WORKS = new Set(['movie', 'episode']) // edits that say which film or episode a file is
// This file, and the others that are the same film or episode in another format.
function formatsOf (e, i) {
  const enc = e.files[i].m?.enc
  return enc == null ? [i] : e.files.flatMap((f, j) => f?.m?.enc === enc ? [j] : [])
}
// The edit a file takes when its own is taken back: the one the film's other formats share, if they do. Which files
// those are is read from the names alone: the file's own edit set it apart. `leaving`: files reset with it.
function sharedEdit (e, i, leaving) {
  const at = e.files.flatMap((f, j) => f ? [j] : []) // a partial entry holds its media files only
  const enc = identifyAll(at.map(j => e.files[j]), e.n || '').map(m => m.enc)
  const group = enc[at.indexOf(i)]
  if (group == null) return null
  const edits = at.filter((j, k) => enc[k] === group && !leaving.has(j)).map(j => cleanOverride(e.ov?.[j])).filter(o => !o?.type || WORKS.has(o.type))
  const said = edits.map(o => { const x = o?.type ? { ...o } : {}; for (const k of KEPT) delete x[k]; return x })
  return said.length && said[0].type && said.every(o => D.canon(o) === D.canon(said[0])) ? said[0] : null
}
// Audio that is a book, not music (books.js), then the books to read beside it (texts.js): decided over a torrent's
// files together, once each is read.
function books (e, list, indexOf, md) {
  const files = list.map((f, k) => ({ p: f.p, l: f.l, x: f.x, m: f.m, ov: e.ov?.[indexOf(k)] }))
  markBooks(files, { name: e.n || '', md, hash: e.h })
  markTexts(files, { name: e.n || '', hash: e.h })
}

function hydrate (doc, full = null) {
  // a copy: memory is edited in place (pos, w, ov), the stored document must not change with it
  const { mf, tf, fc, t, tc, ...rest } = structuredClone(doc)
  const e = rest
  if ('pa' in e) { const pa = annotationsOf(e.pa); if (pa) e.pa = pa; else delete e.pa } // from another browser: same rules
  if (fc != null || mf) {
    const n = Number.isInteger(fc) && fc >= 0 ? fc : 0
    const whole = Array.isArray(full) && full.length === n
    e.files = whole ? full.map(([p, l]) => ({ p, l })) : new Array(n)
    e.partial = !whole
    const media = Array.isArray(mf) ? mf : []
    const heard = new Set(media.map(r => r?.[0]))
    for (const r of [...media, ...(Array.isArray(tf) ? tf.slice(0, TEXTS_ROWS).filter(r => !heard.has(r?.[0])) : [])]) {
      const [i, p, l, x] = Array.isArray(r) ? r : []
      if (!Number.isInteger(i) || i < 0 || i >= n) continue
      if (!whole) e.files[i] = { p: String(p ?? ''), l: finite(l) ? l : 0 }
      if (isObj(x)) e.files[i].x = x
    }
  }
  if (Array.isArray(t)) {
    if (t[0]) e.th = e.h
    // a file not loaded yet (partial) keeps its picture flag aside until its record arrives
    const tx = []
    for (const i of t.slice(1)) { if (e.files?.[i]) e.files[i].th = thumbKey(e.h, i); else if (Number.isInteger(i) && i >= 0 && i < (e.files?.length ?? 0)) tx.push(i) }
    if (tx.length) e.tx = tx
    // covers: only files that still have a picture
    const own = Array.isArray(tc) ? [...new Set(tc)].filter(i => Number.isInteger(i) && t.slice(1).includes(i)).sort((a, b) => a - b) : []
    if (own.length) e.tc = own
  }
  derive(e)
  return e
}

function nonMedia (files) {
  const c = {}
  for (const f of files) if (f && !isMedia(f.m)) { const k = f.m?.type === 'ebook' ? 'ebook' : f.m?.sample ? 'sample' : f.m?.kind || 'other'; c[k] = (c[k] || 0) + 1 }
  return c
}

const DERIVED = ['files', 'partial', 'cls', 'th', 'nm', 'tx', 'tc', 'net']
const omit = (o, keys) => { const r = { ...o }; for (const k of keys) delete r[k]; return r }

const row = (f, i) => f.x && Object.keys(f.x).length ? [i, f.p, f.l, f.x] : [i, f.p, f.l]
const bytesOf = v => te.encode(JSON.stringify(v)).length
// The ebooks as they are stored, in at most `room` bytes.
function textRows (files, room) {
  const out = []; let size = 2
  for (let i = 0; i < files.length && size < room && out.length < TEXTS_ROWS; i++) {
    const f = files[i]
    if (f?.m?.kind !== 'ebook' && f?.m?.type !== 'ebook') continue
    let r = row(f, i)
    if (size + bytesOf(r) > room * 4 / 7) r = f.x?.tg ? [i, f.p, f.l, { tg: f.x.tg }] : [i, f.p, f.l]
    size += bytesOf(r) + 1
    if (size <= room) out.push(r)
  }
  return out
}
// d: the document without them, which goes first whatever it holds
const textsIn = (d, files) => files.some(f => f?.m?.kind === 'ebook' || f?.m?.type === 'ebook') ? textRows(files, Math.min(TEXTS_MAX, TEXTS_ROOM - bytesOf(d))) : []

function dehydrate (e) {
  const { files, partial, th, nm, tx, tc } = e
  const d = structuredClone(omit(e, DERIVED)) // see hydrate: never share maps with memory
  if (files) {
    d.fc = files.length
    const mf = []
    files.forEach((f, i) => { if (isMedia(f.m)) mf.push(row(f, i)) })
    if (mf.length) d.mf = mf
    const n = held.get(e.h) && 'nm' in held.get(e.h) ? held.get(e.h).nm : partial ? nm : nonMedia(files)
    if (n && Object.keys(n).length) d.nm = n
  }
  const pics = []
  files?.forEach((f, i) => { if (f.th) pics.push(i) })
  if (partial && tx) pics.push(...tx.filter(i => !pics.includes(i)))
  pics.sort((a, b) => a - b)
  if (th || pics.length) d.t = [th ? 1 : 0, ...pics]
  const covers = (tc || []).filter(i => pics.includes(i))
  if (covers.length) d.tc = covers
  for (const k of ['pos', 'w', 'ov', 'pa']) if (d[k] && !Object.keys(d[k]).length) delete d[k]
  for (const k of Object.keys(d)) if (d[k] === undefined || d[k] === null) delete d[k]
  if (files) {
    const was = held.get(e.h)
    const tf = !was ? textsIn(d, files) : was.tf && bytesOf(d) + bytesOf(was.tf) <= TEXTS_ROOM ? was.tf : []
    if (tf.length) d.tf = tf
  }
  return d
}

// The keys of the notes whose content is in memory here: the first to make room.
const notes = () => [LATE, ...taken.filter(l => localStorage.getItem(l.key) === l.text).map(l => l.key)]
// The notes of other pages this one has not in memory yet.
const untaken = () => readLate(localStorage).filter(l => l.key !== LATE && !taken.some(t => t.key === l.key && t.text === l.text))
// No list makes room while there is such a note: the save fails, takes it over (doFlush) and is tried again.
const room = write => { const save = () => withoutNotes(localStorage, notes(), write); return patient || untaken().length ? save() : lists.withRoom(save) }
const newStore = () => new Store(localStorage, { lock: cfg.lock, room })

// The index document this browser holds for an id, from memory.
function docFor (id) {
  if (items.has(id)) return dehydrate(items.get(id))
  if (tombs.has(id)) return { ...tombs.get(id) }
  if (id === D.COLS) return cols.length || colsU ? { h: D.COLS, u: colsU, cols } : null
  return null
}

function setU (id, u) {
  if (items.has(id)) items.get(id).u = u
  else if (tombs.has(id)) tombs.get(id).u = u
  else if (id === D.COLS) colsU = u
}

// Settle one changed id into the store: stamp it if what syncs changed (docs.js), write it if
// anything changed at all. look: its file list was read again by itself, nothing was done to it.
function settle (id, look = false) {
  const next = docFor(id)
  const prev = store.get(id)
  if (!next) { if (prev && !bad.has(id)) store.del(id); return }
  const kind = D.changeKind(prev, next)
  if (kind) {
    // Which ebooks there are and what was read from them is Mote's own doing: stamped as little as a change can be, so
    // a copy with anything newer in it, a place heard elsewhere, still wins over this one.
    next.u = ownDoing(prev, next, look) ? D.stamp(prev.u, 0) : D.stamp(prev?.u, Date.now())
    setU(id, next.u)
  } else if (prev) { next.u = prev.u; setU(id, prev.u) }
  if (!prev || D.canon(prev) !== D.canon(next)) store.put(id, next)
  if (kind) stampListeners.forEach(fn => fn(id, kind))
}
const ownDoing = (prev, next, look) => {
  // nm: an older page may have counted them as other files. mf: a kind of file Mote learned to play since
  const keys = look ? ['tf', 'nm', 'mf'] : ['tf', 'nm']
  return !!prev && !D.isTomb(prev) && !D.isTomb(next) && !D.changeKind(omit(prev, keys), omit(next, keys))
}
function settleAll () { for (const id of dirty) settle(id); dirty.clear() }

// The item goes, its id stays known as no torrent's.
function leave (id) {
  const nw = items.get(id)?.nw
  if (nw != null) nets.set(id, nw)
  items.delete(id)
}

// A stored document (loaded, merged from another tab, or received from the bridge) -> memory.
function adopt (id, doc) {
  if (!doc) { items.delete(id); tombs.delete(id); index?.remove(id); return }
  if (id === D.COLS) { cols = Array.isArray(doc.cols) ? doc.cols : []; colsU = doc.u || 0; return }
  if (D.isPlaylistId(id)) { // an older page pulled it into the index: saveLists() moves it out
    const list = listDoc(id, doc)
    if (list && D.wins(list, lists.get(id))) lists.put(id, list)
    return
  }
  if (!HEX40.test(id)) return // a document kind from a newer page: kept in the store, untouched
  if (D.isTomb(doc)) { leave(id); bad.delete(id); tombs.set(id, D.tomb(id, doc.u)); index?.remove(id); return }
  try {
    const e = hydrate(doc, detail.cachedFiles(id))
    items.set(id, e); tombs.delete(id); bad.delete(id)
    index?.put(e)
  } catch (err) { bad.set(id, doc); items.delete(id); index?.remove(id); console.warn('library entry unreadable, kept as is', err) }
}

/* --------------------------------------------------------------- load/save */

function reset () {
  items = new Map(); tombs = new Map(); nets = new Map(); lists = new PlaylistStore(localStorage, { lock: cfg.lock, spare: cfg.spare }); cols = []; colsU = 0; prefs = {}; own = new Map(); sent = []; left = false; taken = []; bad = new Map(); dirty = new Set(); held = new Map(); patient = false
  readOnly = false; mode = 'index'; backup = null; rev++
  index = null
  clearTimeout(timer); timer = null
  clearTimeout(listTimer); listTimer = null
}

// A cheap fingerprint of the old blob, so a later load can tell the untouched backup from a blob
// an older page (still open in another tab) wrote after the migration.
export function fingerprint (s) {
  let x = 0x811c9dc5
  for (let i = 0; i < s.length; i += 7) { x ^= s.charCodeAt(i); x = Math.imul(x, 0x01000193) >>> 0 }
  return s.length + ':' + x.toString(36)
}

async function readLegacy () {
  let key = LEGACY_KEY; let raw = localStorage.getItem(key)
  if (raw == null) { key = OLD_KEY; raw = localStorage.getItem(key) }
  if (raw == null) return null
  try {
    return { key, raw, lib: migrate(JSON.parse(td.decode(await inflate(b64uDecode(raw))))) }
  } catch (err) { return { key, raw, error: err } }
}

export async function load () {
  reset()
  store = newStore()
  await lists.load()
  const backend = cfg.backend === undefined ? memoryBackend() : cfg.backend
  detail = createDetail(backend, { onError: kind => fail(kind), shed: shedArt })
  let meta
  try {
    meta = await store.load()
  } catch (err) {
    // Never overwrite an index a newer page wrote, or one with a missing piece: run from memory.
    goReadOnly(backend)
    console.warn(err.newer ? 'library written by a newer version; not saving' : 'library index damaged; not saving', err)
    for (const [id, doc] of store.docs) adopt(id, doc)
    return
  }
  const legacy = await readLegacy()
  if (legacy?.error) {
    // a newer page's blob and no index: hands off. Unreadable: left exactly where it is, never
    // overwritten (it is under its own key), and the page starts without it.
    if (legacy.error.newer && !meta) { goReadOnly(backend); console.warn('library written by a newer version; not saving', legacy.error); return }
    console.warn('old library blob unreadable, left untouched', legacy.error)
  }
  if (meta) {
    prefs = prefsOf(meta.prefs)
    for (const [id, doc] of store.docs) adopt(id, doc)
    if (legacy?.lib) await absorb(legacy, meta.lg === fingerprint(legacy.raw))
  } else if (legacy?.lib) await migrateLegacy(legacy)
  if (takeLate()) flush()
  purge()
  if (indexedLists().length && mode === 'index') schedule(400)
}

// Nothing is saved, and the detail store (shared with the index's other readers) is not changed
// either: what this visit learns stays in memory.
function goReadOnly (backend) {
  readOnly = true
  detail = createDetail(readOnlyView(backend), { onError: kind => fail(kind) })
}

// Write the detail records; resolves true only when the store is durable and they read back as written.
async function writeDetail (fileRecs, artRecs) {
  const okF = await detail.putMany('files', fileRecs)
  const okA = await detail.putMany('art', artRecs)
  if (!detail.durable || !okF || !okA) return false
  return await detail.verify('files', fileRecs) && await detail.verify('art', artRecs)
}

// Remove the old blob only if it is still the one that was read and written into the new tiers:
// an older page in another tab may have saved a newer one meanwhile (the next load merges that).
function dropLegacy (legacy) {
  if (localStorage.getItem(legacy.key) === legacy.raw) localStorage.removeItem(legacy.key)
}

function collect (payload) {
  const fileRecs = []; const artRecs = []; const entries = []
  for (const s of payload.items) {
    try {
      const { e, files, art } = fromV2(s)
      if (files) fileRecs.push([e.h, files])
      if (art) artRecs.push([e.h, art])
      entries.push(e)
    } catch (err) { console.warn('library entry unreadable, kept as is', err); bad.set(s.h, { ...s, u: finite(s.u) ? s.u : D.lastActivity(s) }) }
  }
  return { fileRecs, artRecs, entries }
}

// Format 2 blob -> index + detail. The blob is removed only once both tiers read back.
async function migrateLegacy (legacy) {
  const lib = legacy.lib
  prefs = lib.prefs
  cols = lib.cols; colsU = lib.cols.length ? Date.now() : 0
  const { fileRecs, artRecs, entries } = collect(lib)
  for (const e of entries) { items.set(e.h, e); index?.put(e) }
  for (const d of lib.dead || []) if (!items.has(d.h)) tombs.set(d.h, d)
  const detailOk = await writeDetail(fileRecs, artRecs)
  for (const id of [...items.keys(), ...tombs.keys(), ...(cols.length ? [D.COLS] : [])]) store.put(id, docFor(id))
  for (const [id, doc] of bad) store.put(id, doc)
  const fp = fingerprint(legacy.raw)
  if (!detailOk) backup = { key: legacy.key, fp }
  let indexOk = false
  let ours = null // the manifest this tab committed (a merge on the way adopts another tab's id first)
  try {
    await store.commit(metaOf, { all: true })
    ours = store.token
    const check = new Store(localStorage)
    await check.load()
    indexOk = check.size === store.size && [...store.ids()].every(id => D.canon(check.get(id)) === D.canon(store.get(id)))
  } catch (err) { console.warn('library index could not be written beside the old blob', err) }
  if (!indexOk) {
    // Another tab finished the same migration first (both read "no index"): run on its index, and
    // never wipe it, since that tab may already have removed the blob.
    let other = null
    try { other = store.readManifest() } catch { /* unreadable: treated as none */ }
    if (other && other.id !== ours) return adoptIndex()
    // Not enough room for both: the old blob stays THE library, saved in its own format, and the
    // migration is tried again on the next load.
    wipeIndex()
    mode = 'legacy'
    backup = { key: legacy.key, fp }
    return
  }
  if (detailOk) dropLegacy(legacy)
}

// Throw away what this tab built and load the index another tab committed.
async function adoptIndex () {
  items = new Map(); tombs = new Map(); bad = new Map(); dirty = new Set(); index = null
  cols = []; colsU = 0; backup = null; mode = 'index'
  store = newStore()
  let meta
  try { meta = await store.load() } catch (err) { goReadOnly(cfg.backend === undefined ? memoryBackend() : cfg.backend); console.warn('library index unreadable', err) }
  prefs = prefsOf(meta?.prefs)
  for (const [id, doc] of store.docs) adopt(id, doc)
}

// Remove whatever part of a new index was written (the migration could not complete).
function wipeIndex () {
  const keys = []
  for (let i = 0; i < (localStorage.length ?? 0); i++) { const k = localStorage.key(i); if (k?.startsWith(PREFIX)) keys.push(k) }
  for (const k of keys) localStorage.removeItem(k)
  store = newStore()
}

// An old blob next to an index: the kept backup (its detail still to move), or a blob an older page
// wrote after the migration (its changes merged in, newest stamp wins).
async function absorb (legacy, untouched) {
  const { fileRecs, artRecs, entries } = collect(legacy.lib)
  const won = new Set() // entries whose blob copy is newer: their detail replaces what is stored
  if (!untouched) {
    for (const e of entries) {
      if (!D.wins(e, store.get(e.h))) continue
      items.set(e.h, e); tombs.delete(e.h); index?.put(e); dirty.add(e.h); won.add(e.h)
    }
    for (const d of legacy.lib.dead || []) if (D.wins(d, store.get(d.h))) { items.delete(d.h); tombs.set(d.h, d); index?.remove(d.h); dirty.add(d.h) }
  }
  // the untouched backup only fills in what is missing; a winning entry brings its own detail
  const have = new Set(await detail.keys('files'))
  const haveArt = new Set(await detail.keys('art'))
  const ok = await writeDetail(fileRecs.filter(([h]) => won.has(h) || !have.has(h)), artRecs.filter(([h]) => won.has(h) || !haveArt.has(h)))
  if (ok) {
    backup = null
    if (await flush()) dropLegacy(legacy)
    return
  }
  // no durable detail tier here: the blob stays, and is this tab's source of file lists and pictures
  backup = { key: legacy.key, fp: fingerprint(legacy.raw) }
  if (!untouched) await flush()
}

// stored: the meta on disk. Another tab may have changed other settings since: only what was changed here goes over it.
function metaOf (stored) {
  // from a note, and another page changed it since
  for (const [k, p] of own) if (p[2] && stored && (stored.prefs?.[k] ?? null) !== p[1]) { own.delete(k); prefs = prefsWith(prefs, [[k, [stored.prefs?.[k]]]]) }
  sent = [...own]
  const m = { prefs: stored ? prefsWith(prefsOf(stored.prefs), sent) : prefs }
  if (backup?.fp) m.lg = backup.fp
  return m
}

function purge (now = Date.now()) {
  for (const [h, d] of tombs) if (D.expired(d, now)) { tombs.delete(h); if (store.get(h)) store.del(h) }
  for (const [id, d] of lists.docs) if (D.expired(d, now)) lists.drop(id)
}

function prefsWith (base, changes) {
  const next = { ...base }
  for (const [k, [v]] of changes) if (v == null) delete next[k]; else next[k] = v
  return prefsOf(next)
}

// What is not on disk yet. A list there was no room for has none in a note either: it would take it from the library and from the
// page's small keys.
function unsaved () {
  settleAll()
  const docs = {}; const pl = {}
  for (const id of store.dirty) if (store.get(id)) docs[id] = store.get(id)
  for (const id of lists.dirty) if (lists.get(id) && !lists.waiting.has(id)) pl[id] = lists.get(id)
  // a setting from another page's note stays in that note until it is saved
  return { prefs: Object.fromEntries([...own].filter(([, p]) => !p[2])), docs, lists: pl }
}
/**
 * Writes down what waits, at once: this page may be gone before a save is through (late.js). It starts no save: a page that is
 * closed can be given the lock and keep it for seconds, and no other could save meanwhile. If it stays, the save comes as planned.
 * -> is all of it written down? If not, a save is the only chance it has.
 */
export function keepLate () {
  if (readOnly || !store) return true
  if (mode !== 'index') return !timer
  const { wrote, all } = writeLate(localStorage, LATE, unsaved())
  left ||= wrote
  return all
}
// The library is saved: a note stays only for what changed meanwhile. Not for the lists: they are saved next, into the room of the note.
function tidyLate () {
  if (!left && !taken.length) return
  for (const l of taken) dropLate(localStorage, l)
  localStorage.removeItem(LATE)
  taken = []; left = writeLate(localStorage, LATE, { ...unsaved(), lists: {} }).wrote
}
function storedPref (k) { try { return store.readManifest()?.meta?.prefs?.[k] ?? null } catch { return null } }
// What other pages could not save: taken over into memory where it is newer. Their notes go once it is saved (tidyLate). -> any?
function takeLate () {
  if (readOnly || mode !== 'index') return false
  const found = untaken()
  if (!found.length) return false
  settleAll() // stamps what was changed here
  const mine = new Set([...own].filter(([, p]) => !p[2]).map(([k]) => k)) // chosen here
  for (const l of found) {
    // a setting another page changed later is no longer what this one was changed from
    for (const [k, p] of Object.entries(l.prefs)) if (Array.isArray(p) && !mine.has(k) && storedPref(k) === (p[1] ?? null)) own.set(k, [p[0] ?? null, p[1] ?? null, true])
    for (const [id, doc] of Object.entries(l.docs)) if (D.wins(doc, store.get(id))) { store.put(id, doc); adopt(id, doc) }
    for (const [id, d] of Object.entries(l.lists)) { const doc = listDoc(id, d); if (doc && D.wins(doc, lists.get(id))) lists.put(id, doc) }
  }
  taken = [...taken.filter(t => !found.some(l => l.key === t.key)), ...found]
  prefs = prefsWith(prefs, own)
  rev++; emit()
  return true
}

export function flush () {
  clearTimeout(timer); timer = null
  if (readOnly) return Promise.resolve(false)
  // the file lists written with this change land too: flushed means both tiers are written
  flushing = flushing.then(doFlush, doFlush).then(async ok => (await detail.settle()) && ok)
  return flushing
}

// What the store took from another tab. An edit made here meanwhile stays: the next save stamps it over theirs.
// The rest is read from the store as it is now, since the bridge may have delivered a newer copy meanwhile.
function takeMerged (merged) { for (const [id] of merged) if (!dirty.has(id)) adopt(id, store.get(id)) }

/* The ebooks of a torrent can be read again from its file list; a place, an edit or a playlist cannot. So when storage is
   full they make way before anything else does, and are still in memory as long as this page is open. */
const hasTexts = () => [...store.docs.values()].some(d => d.tf)
// What is changed is written beside the old before that goes, which takes room too. This key holds it, as long as there are
// ebooks that may have to make way; where it does not fit, there are none.
const RESERVE_KEY = 'mote:look-spare'
const RESERVE = 64 * 1024
// storage that is blocked or gone holds nothing in reserve
const reserved = () => { try { return localStorage.getItem(RESERVE_KEY) != null } catch { return false } }
function dropReserve () {
  if (!reserved()) return false
  localStorage.removeItem(RESERVE_KEY)
  return true
}
function reserveNow () {
  if (reserved()) return true
  try { localStorage.setItem(RESERVE_KEY, ' '.repeat(RESERVE)); return true } catch { return false }
}
async function reserve () {
  if (lists.waiting.size) return
  while (hasTexts()) {
    if (reserveNow()) return // no room for it: for the ebooks neither
    patient = true
    try {
      if (!await takeBack()) return
    } catch { return } finally { patient = false }
  }
  dropReserve()
}
// The ebooks that would be new on disk: as they were there, and nothing to write for them. -> were there any?
function holdNew () {
  let any = false
  for (const id of [...store.dirty]) {
    const was = store.base.get(id); const now = store.get(id)
    if (!now?.tf || !items.has(id) || (was && D.canon(was.tf) === D.canon(now.tf))) continue
    held.set(id, was ? { tf: was.tf, nm: was.nm } : { tf: null }); any = true
    if (dirty.has(id)) { settle(id); dirty.delete(id); continue } // changed meanwhile: stamped as that
    const next = docFor(id)
    next.u = ownDoing(was, now) ? was.u : now.u
    setU(id, next.u)
    if (was && D.canon(was) === D.canon(next)) store.back(id); else store.put(id, next)
  }
  return any
}
// Those on disk, the largest first, each saved on its own: a segment is written before the old one goes. -> did any make way?
async function takeBack () {
  if (!detail.durable) return false
  let any = false
  const have = new Set(await detail.keys('files'))
  const size = d => JSON.stringify(d.tf).length
  const all = [...store.docs.values()].filter(d => d.tf && items.has(d.h) && have.has(d.h)).sort((a, b) => size(b) - size(a))
  for (let n = 0, freed = 0; n < all.length && freed < 128 * 1024; n++) {
    const id = all[n].h
    held.set(id, { tf: null }); any = true
    freed += size(all[n])
    if (dirty.has(id)) { settle(id); dirty.delete(id) }
    store.put(id, omit(store.get(id), ['tf'])) // not stamped: other browsers keep theirs
    try { takeMerged(await store.commit(metaOf, { only: [id] })) } catch (err) { if (!err.quota) throw err; takeMerged(err.merged) }
  }
  return any
}
// A commit for which the ebooks make way first, then what always did (room).
async function commitFully () {
  const merged = []
  if (hasTexts() && !reserveNow()) holdNew()
  for (let more = true; ;) {
    patient = more && hasTexts()
    const last = !patient
    try { return merged.concat(await store.commit(metaOf)) } catch (err) {
      merged.push(...(err.merged || []))
      if (!err.quota) throw Object.assign(err, { merged })
      if (holdNew() || dropReserve()) continue
      if (last) throw Object.assign(err, { merged })
      more = await takeBack()
    } finally { patient = false }
  }
}

async function doFlush () {
  settleAll()
  purge()
  if (mode === 'legacy') return writeLegacy()
  if (taken.length) takeLate() // a page whose note is here may have written it anew
  const saved = () => {
    for (const [k, p] of sent) if (own.get(k) === p) own.delete(k); else if (own.has(k)) own.set(k, [own.get(k)[0], p[0]]) // changed again meanwhile
    tidyLate()
  }
  const take = merged => { takeMerged(merged); if (merged.length) { rev++; emit() } }
  try {
    try { take(await commitFully()) } catch (err) {
      // full, with what another page wrote down, or lists an older page left in the index: taken into memory, they make way too
      const late = err.quota && takeLate()
      if (!err.quota || !(late || indexedLists().length)) throw err
      take(err.merged)
      for (const id of indexedLists()) store.del(id)
      take(await commitFully())
    }
    saved()
    return true
  } catch (err) {
    take(err.merged || [])
    if (err.busy) { schedule(2000); return false }
    console.warn('library index not saved', err)
    fail('index')
    return false
  } finally { await saveLists(); await reserve() }
}

// Playlist documents in the index: only an older page puts them there (it takes them from the bridge).
const indexedLists = () => [...store.ids()].filter(D.isPlaylistId)

// After the library, and whether or not it could be saved. Lists that did not fit are tried again after every
// save and, with nothing to save, once a minute.
async function saveLists () {
  clearTimeout(listTimer); listTimer = null
  if (readOnly || mode === 'legacy') return
  const was = lists.waiting.size
  let theirs = await lists.save()
  while (lists.waiting.size && hasTexts()) {
    patient = true
    let more = false
    try { more = dropReserve() || await takeBack() } catch (err) { if (!err.busy) throw err } finally { patient = false }
    if (!more) break
    theirs = theirs.concat(await lists.save())
  }
  if (theirs.length || lists.waiting.size !== was) { rev++; emit() }
  for (const id of pushedTold) if (!lists.waiting.has(id)) pushedTold.delete(id)
  const pushed = lists.takePushed().filter(id => !pushedTold.has(id))
  if (pushed.length) {
    for (const id of pushed) pushedTold.add(id)
    pushedListeners.forEach(fn => fn(pushed.map(id => lists.get(id).n)))
  }
  if (lists.waiting.size || lists.aside.size) listTimer = setTimeout(() => { flushing = flushing.then(saveLists, saveLists) }, LISTS_AGAIN)
  // moved out of the index once they have a key of their own
  const moved = indexedLists().filter(id => lists.stored(id) || !lists.get(id)) // or are past keeping
  for (const id of moved) store.del(id)
  if (moved.length) schedule(400)
}

function schedule (ms) { clearTimeout(timer); timer = setTimeout(flush, ms) }
function touchIndex (h) {
  dirty.add(h)
  if (items.has(h)) index?.put(items.get(h)); else index?.remove(h)
}
function changed (h) { rev++; if (h) touchIndex(h); emit(); schedule(400) }
function quiet (h) { rev++; touchIndex(h); schedule(1500) }

/** Another tab saved the index (a storage event): merge its changes into this tab. */
export async function refresh () {
  if (readOnly || mode === 'legacy' || !store) return 0
  settleAll() // edits not saved yet take part in the merge, stamped, so the newer one wins
  let merged
  try { merged = await store.refresh() } catch (err) { console.warn('library index unreadable after another tab saved', err); return 0 }
  if (!merged.length) return 0
  takeMerged(merged)
  if (indexedLists().length) schedule(400) // an older page in the other tab
  rev++; emit()
  return merged.length
}

/** Another tab changed a playlist's key (a storage event). */
export async function refreshList (key) {
  if (readOnly || !key?.startsWith(LIST_PREFIX)) return false
  const changed = await lists.refresh(key.slice(LIST_PREFIX.length))
  if (changed) { rev++; emit() }
  if (lists.waiting.size && !listTimer && mode === 'index') listTimer = setTimeout(() => { flushing = flushing.then(saveLists, saveLists) }, LISTS_AGAIN)
  return changed
}

/* ------------------------------------------------------- the old blob, still */

async function exportEntry (e, withArt = true) {
  let files = null
  if (e.files) {
    const full = e.partial ? await detail.files(e.h) : null
    if (!e.partial) files = e.files
    else if (full?.length === e.files.length) files = full.map(([p, l], i) => ({ p, l, x: e.files[i]?.x }))
    else files = Array.from(e.files, f => f ? { p: f.p, l: f.l, x: f.x } : { p: '', l: 0 })
  }
  const art = withArt && hasArt(e.h) ? await detail.art(e.h) : null
  const s = omit(e, [...DERIVED, 'fb'])
  const pic = i => { const v = i == null ? art?.e : art?.f?.[i]; return typeof v === 'number' ? art.f?.[v] : v }
  if (pic(null)) s.th = pic(null)
  if (files) {
    const seen = new Map()
    s.files = files.map((f, i) => {
      const r = { p: f.p, l: f.l }
      if (f.x && Object.keys(f.x).length) r.x = f.x
      const p = pic(i)
      if (p) { if (seen.has(p)) r.tr = seen.get(p); else { seen.set(p, i); r.th = p } }
      return r
    })
  }
  for (const k of ['pos', 'w', 'ov']) if (s[k] && !Object.keys(s[k]).length) delete s[k]
  return s
}

/**
 * The library as a v2 payload ({ v, items, cols }), file lists and pictures joined back in: what an
 * export writes and what an import is compared with. art: false skips reading pictures (fast);
 * only: a list of hashes to copy (what an import is about to change, so undo can put it back). local: an undo's
 * copy, which also says which pictures are covers (`tc`); never for a file.
 */
export async function snapshot ({ art = true, only = null, withPrefs = false, local = false } = {}) {
  const want = only ? new Set(only) : null
  const out = { v: EXPORT_VERSION, items: [], cols: structuredClone(cols) }
  for (const e of items.values()) {
    if (want && !want.has(e.h)) continue
    const x = await exportEntry(e, art)
    // an undo's copy, never a file: which pictures are covers stays in this browser
    if (local && e.tc?.length) x.tc = [...e.tc]
    out.items.push(x)
  }
  for (const d of bad.values()) if (!want || want.has(d.h)) out.items.push(d)
  const pl = lists.live().filter(d => !want || want.has(d.h))
  if (pl.length) out.lists = structuredClone(pl)
  if (withPrefs && Object.keys(prefs).length) out.prefs = prefs
  return out
}

// Saving in the old single-blob format: only when the new index could not be written beside it.
async function writeLegacy () {
  for (let attempt = 0; attempt < 12; attempt++) {
    const out = await snapshot({ withPrefs: true })
    delete out.lists // no page reads them from this format
    if (tombs.size) out.dead = [...tombs.values()]
    try {
      const blob = b64uEncode(await deflate(te.encode(JSON.stringify(out))))
      lists.withRoom(() => localStorage.setItem(backup?.key || LEGACY_KEY, blob))
      return true
    } catch {
      if (!await shedArt()) break // quota: shed the oldest entries' pictures first
    }
  }
  fail('quota')
  return false
}

// Free room by dropping the pictures of the least recently opened entry that has any.
async function shedArt () {
  const oldest = [...items.values()].filter(e => e.th || e.tx || e.files?.some(f => f?.th)).sort((a, b) => (a.opened || 0) - (b.opened || 0))[0]
  if (!oldest) return false
  delete oldest.th; delete oldest.tx; delete oldest.tc
  oldest.files?.forEach(f => { if (f) delete f.th })
  await detail.dropArt(oldest.h)
  dirty.add(oldest.h)
  return true
}

/* ------------------------------------------------------------------ reading */

export const all = () => [...items.values()].sort((a, b) => (b.opened || 0) - (a.opened || 0))
export const get = h => items.get(h)
export const has = h => items.has(h)
/** The network of an item that is no torrent, also of one removed since the page began; null: a torrent, or not known. */
export const netOf = h => items.has(h) ? items.get(h).net || null : networkOf({ nw: nets.get(h) })
/** Does this browser hold any picture for the torrent? */
export const hasArt = h => { const e = items.get(h); return !!(e && (e.th || e.tx?.length || e.files?.some(f => f?.th))) }
/** Is this file's picture its own cover (embedded, attached, a poster.jpg beside it), not a frame? false when not known. */
export const isCover = (h, i) => !!items.get(h)?.tc?.includes(i)
/** The stamp of an entry or its tombstone (undo compares it with the one an import left). */
export const stampOf = h => items.get(h)?.u ?? lists.get(h)?.u ?? tombs.get(h)?.u
/** What a v2 entry (one from a file) is: the catalog's kind, or 'other'. */
export function kindOf (s) {
  try {
    const bare = { ...s }
    delete bare.th
    if (Array.isArray(bare.files)) bare.files = bare.files.map(f => ({ p: f?.p, l: f?.l, x: f?.x }))
    return fromV2(bare).e.cls?.kind || 'other'
  } catch { return 'other' }
}
export const revision = () => rev // changes on every mutation, including quiet ones
export const pref = k => prefs[k]
/**
 * readOnly: nothing is saved (a newer page's or a damaged index). legacy: saving in the old single
 * blob (no room for the new index beside it). backup: the old blob is kept because the detail tier
 * is not durable here. detail: 'idb' | 'memory' | 'none'.
 */
export const status = () => ({ readOnly, legacy: mode === 'legacy', backup: !!backup && mode !== 'legacy', detail: detail.durable ? 'idb' : detail.available ? 'memory' : 'none' })

export function usage () {
  const blob = backup ? (localStorage.getItem(backup.key) || '').length : 0
  const bytes = mode === 'legacy' ? blob : (store?.bytes() || 0) + lists.bytes() + blob
  return { bytes, count: items.size, limit: LIMIT }
}

/** The full file list of an entry, from the detail tier; the entry stays partial if it has none. */
export async function loadDetail (h) {
  const e = items.get(h)
  if (!e?.files || !e.partial) return e
  const full = await detail.files(h)
  if (items.get(h) !== e || !e.partial || !Array.isArray(full) || full.length !== e.files.length) return e
  const old = e.files
  e.files = full.map(([p, l], i) => {
    const f = { p, l }
    if (old[i]?.x) f.x = old[i].x
    if (old[i]?.th) f.th = old[i].th
    return f
  })
  for (const i of e.tx || []) if (e.files[i]) e.files[i].th = thumbKey(h, i)
  delete e.tx
  e.partial = false
  delete e.nm
  derive(e)
  quiet(h)
  return e
}

/**
 * Read the full file list again for entries whose index counted some files as unrecognised ("other"):
 * an extension the page learned since (.m4b became audio) is then classified, and the entry's index is
 * saved with it. Other entries stay lazy. Once per visit; the page calls it once per browser (audiobooks
 * indexed before .m4b was audio) and when a plugin's media type needs every audio file. -> the hashes read again
 */
let reindexed = false
/** Are there entries reindexOthers() still has to read (or could not)? */
export const needsReindex = () => [...items.values()].some(e => e.partial && e.nm?.other > 0)
export async function reindexOthers () {
  if (reindexed) return []
  reindexed = true
  const out = []
  for (const e of [...items.values()]) {
    if (!e.partial || !(e.nm?.other > 0)) continue
    const r = await loadDetail(e.h).catch(() => null)
    if (r && !r.partial) out.push(e.h)
  }
  // the entries may now belong elsewhere (an .m4b is a book): the open catalog is told once, if anything changed
  if (out.length) emit()
  return out
}

/**
 * The torrents whose ebooks are not all listed: what a page from before 0.12.0 wrote (no `tf`), and packs too big to
 * list (more counted than listed). Only such with files of a kind that may be a book.
 */
export const unlookedTexts = () => [...items.values()].filter(e => e.partial && ((e.nm?.ebook || 0) > listedTexts(e) || ((e.nm?.other > 0) && !listedTexts(e)))).map(e => e.h)
const listedTexts = e => e.files.reduce((n, f) => n + (f?.m?.type === 'ebook' || f?.m?.kind === 'ebook' ? 1 : 0), 0)
/**
 * Look them through, but for those in `looked` (a Set of hashes in which this browser found nothing before: what a
 * torrent holds never changes). -> { found: [h], none: [h] }; those without a file list here are in neither.
 */
export async function lookForTexts (looked = new Set()) {
  const out = { found: [], none: [] }
  const room = { left: null }
  for (const h of unlookedTexts()) {
    if (looked.has(h)) continue
    const books = await lookThrough(h, room).catch(() => null)
    if (books != null) out[books ? 'found' : 'none'].push(h)
  }
  if (out.found.length) emit() // told once: a library's first time may find hundreds
  return out
}
// One of them: its file list is read, and only when a book is in it does the torrent take it up (and its document get
// `tf`, unless storage is nearly full: then it has them while the page is open). -> found? null: this browser has no file
// list of it (yet)
async function lookThrough (h, room) {
  const e = items.get(h)
  if (!e?.partial) return null
  const full = await detail.files(h)
  if (!Array.isArray(full) || full.length !== e.files.length) return null
  const probe = full.map(([p, l], i) => ({ p, l, x: e.files[i]?.x, m: e.files[i]?.m || parseFile(p, l), ov: e.ov?.[i] }))
  // on copies: what the torrent's files are is not to change by looking
  const copies = probe.map(f => ({ ...f, m: { ...f.m } }))
  markTexts(copies, { name: e.n || '', hash: h })
  if (!copies.some(f => f.m.type === 'ebook')) return false
  if (dirty.has(h)) { settle(h); dirty.delete(h) } // what was done to it is stamped for itself
  const was = store.get(h)
  await loadDetail(h)
  if (!was || items.get(h) !== e || readOnly) return true
  const size = d => d?.tf ? JSON.stringify(d.tf).length : 0
  const more = size(docFor(h)) - size(was)
  room.left ??= freeRoom() - LOOK_SPARE
  if (more > room.left) held.set(h, { tf: was.tf, nm: was.nm }); else room.left -= Math.max(0, more)
  settle(h, true); dirty.delete(h)
  return true
}
// Characters storage takes, as far as anyone here wants to know; asked by writing them and taking them away at once.
function freeRoom () {
  const k = 'mote:look-room'
  for (const n of [2 << 20, 1 << 20]) {
    try { localStorage.setItem(k, ' '.repeat(n)); return n } catch { /* not so much */ } finally { localStorage.removeItem(k) }
  }
  return 0
}

export const thumb = key => detail.thumb(key)
export const cachedThumb = key => detail.cachedThumb(key)

/** Run a query (query.js syntax). ctx.disk(h, i) -> 'kept' | 'cached' | null. -> { q, hits } */
export function search (text, ctx = {}) {
  const q = parse(text, ctx.now ?? Date.now())
  return { q, hits: warmSearch().run(q, ctx) }
}
/** Build the search index now (the page calls this when idle, so the first search is instant). */
export function warmSearch () {
  if (!index) { index = createIndex(); for (const e of items.values()) index.put(e) }
  return index
}

/* ------------------------------------------------------------------ writing */

// Pictures handed in as data: URLs go to the detail tier; memory keeps only their keys.
function takePictures (e) {
  if (typeof e.th === 'string' && e.th.startsWith('data:')) { detail.putThumb(e.h, null, e.th); e.th = e.h }
  e.files?.forEach((f, i) => {
    if (typeof f?.th === 'string' && f.th.startsWith('data:')) { detail.putThumb(e.h, i, f.th); f.th = thumbKey(e.h, i) }
  })
}

function saveFiles (e) {
  const list = e.files.map(f => [f.p, f.l])
  const had = detail.cachedFiles(e.h)
  if (had && D.canon(had) === D.canon(list)) return
  delete e.fb
  detail.putFiles(e.h, list)
}

export function upsert (h, patch) {
  const cur = items.get(h) || { h, added: Date.now(), opened: Date.now(), ...(nets.has(h) && { nw: nets.get(h) }) }
  tombs.delete(h) // opening a removed torrent again brings it back
  Object.assign(cur, patch)
  if ('files' in patch) {
    delete cur.nm
    held.delete(h)
    if (Array.isArray(patch.files)) { cur.partial = false; saveFiles(cur) } else { delete cur.files; delete cur.partial }
  }
  takePictures(cur)
  if ('files' in patch || 'n' in patch || cur.nw != null) derive(cur)
  items.set(h, cur)
  changed(h)
  return cur
}
// A setting, saved with the index (this browser only: never synced or exported). null or
// undefined removes it. Not an onChange event: the catalog does not depend on it.
/** The pref as it is stored now: another tab may have changed it since this page read it. One not saved yet counts first. */
export function freshPref (k) {
  if (mode === 'index' && !own.has(k)) {
    let m = null
    try { m = store.readManifest() } catch { /* then as this page has it */ }
    if (m) prefs = prefsWith(prefs, [[k, [m.meta?.prefs?.[k]]]])
  }
  return prefs[k]
}
export function setPref (k, v) {
  own.set(k, [v ?? null, storedPref(k)])
  prefs = prefsWith(prefs, [[k, own.get(k)]])
  schedule(400)
}
export function touch (h) { const e = items.get(h); if (e) { e.opened = Date.now(); changed(h) } }
// Removing leaves a tombstone (stamped when saved), so the removal reaches other browsers; the
// detail (file list, pictures) goes at once.
export function remove (h) {
  if (!items.has(h) && !bad.has(h)) return
  leave(h); bad.delete(h)
  tombs.set(h, D.tomb(h, 0)); held.delete(h)
  detail.remove(h)
  changed(h)
}
export function clear () { for (const h of [...items.keys(), ...bad.keys()]) remove(h) }

const marksSize = lists => lists.reduce((n, ch) => n + (ch ? te.encode(JSON.stringify(ch)).length : 0), 0)
// Merge learned values (tags, duration, dimensions) into one file. Returns its new metadata.
export function learn (h, idx, patch) {
  const e = items.get(h); const f = e?.files?.[idx]
  if (!f) return null
  const x = { ...f.x }
  for (const k of X_KEYS) if (patch?.[k] != null && patch[k] !== '') x[k] = patch[k]
  // a collection of hundreds of books goes without the last ones' chapters rather than without sync
  if (patch?.ch && marksSize(e.files.map((o, i) => i === idx ? x.ch : o?.x?.ch)) > MARKS_MAX) delete x.ch
  f.x = x
  derive(e)
  changed(h)
  return f.m
}

// idx null: the torrent's own picture. A file's picture also becomes the torrent's if it has none.
// cover: the picture is the file's own cover (its tags, an attachment, a poster.jpg beside it), not a frame
// captured while it played; only this browser knows it (tc), and a frame taken later replaces it as a frame.
export function setThumb (h, idx, dataUrl, { cover = false } = {}) {
  const e = items.get(h)
  if (!e || !dataUrl) return
  if (idx == null) { detail.putThumb(h, null, dataUrl); e.th = h } else {
    const f = e.files?.[idx]
    if (!f) return
    detail.putThumb(h, idx, dataUrl)
    f.th = thumbKey(h, idx)
    const tc = (e.tc || []).filter(i => i !== idx)
    if (cover) tc.push(idx)
    if (tc.length) e.tc = tc.sort((a, b) => a - b); else delete e.tc
    if (!e.th) { detail.putThumb(h, null, dataUrl); e.th = h }
  }
  changed(h)
}

// Called every few seconds during playback, so it saves quietly; finishing a file is a change.
// tail: how close to its end this file counts as heard (books.js chapterTail: a book's files run on into
// each other, so only the last one has credits to skip).
export function setProgress (h, idx, t, d, { tail = null } = {}) {
  const e = items.get(h); if (!e || !finite(t)) return
  e.pos = e.pos || {}
  // a tenth of an hour-long chapter, or of a book in one file, is far more than end credits
  const near = t >= WATCHED_RATIO * d && (e.files?.[idx]?.m?.type !== 'chapter' || d - t <= CHAPTER_TAIL)
  if (d > 0 && (tail != null ? t >= d - Math.min(tail, d / 10) : near || t > d - TAIL)) {
    delete e.pos[idx]
    e.w = e.w || {}
    e.w[idx] = sec()
    changed(h)
    tellWatched(h, idx, { t, d, over: true, replay: false })
  } else {
    const replay = !!e.w?.[idx] && !e.pos[idx]
    e.pos[idx] = [Math.floor(t), Math.floor(d || 0), sec()]
    quiet(h)
    tellWatched(h, idx, { t, d: finite(d) ? d : 0, over: false, replay })
  }
}

export function setWatched (h, idx, on) {
  const e = items.get(h); if (!e) return
  e.w = e.w || {}
  if (on) e.w[idx] = sec()
  else delete e.w[idx]
  if (e.pos) delete e.pos[idx]
  changed(h)
  tellWatched(h, idx, !!on)
}

/** The places and marks of these files, for an undo; and back. */
export const marksOf = refs => refs.map(({ h, i }) => ({ h, i, w: items.get(h)?.w?.[i], pos: items.get(h)?.pos?.[i] }))
export function putMarks (list) {
  for (const { h, i, w, pos } of list) {
    const e = items.get(h); if (!e) continue
    for (const [k, v] of [['w', w], ['pos', pos]]) if (v == null) { if (e[k]) delete e[k][i] } else e[k] = { ...e[k], [i]: v }
    changed(h)
    tellWatched(h, i, !!w)
  }
}

export const setOverride = (h, idx, ov) => setOverrides([{ h, i: idx }], ov)
// The same choice for many files (every chapter of a book), each torrent derived and saved once. An edit, a
// reset or "fine as is" that says nothing of `use` or `pick` keeps the source chosen and the work picked before.
export function setOverrides (refs, ov) {
  const touched = new Set()
  const clean = cleanOverride(ov)
  const put = (e, i, edit) => {
    e.ov = e.ov || {}
    const next = edit ? { ...edit } : {}
    for (const k of KEPT) if (!next[k] && e.ov[i]?.[k]) next[k] = e.ov[i][k]
    if (Object.keys(next).length) e.ov[i] = next
    else delete e.ov[i]
  }
  for (const { h, i } of refs) {
    const e = items.get(h); if (!e?.files?.[i]) continue
    // naming a film or taking its name back goes for every format of it; made something else, a file leaves them
    const same = !clean?.type || WORKS.has(clean.type) ? formatsOf(e, i) : [i]
    const text = clean?.type && textEdit(e.files[i], clean, e.ov?.[i])
    if (text === null) continue
    if (text) { put(e, i, text); touched.add(e); continue }
    const edit = clean || (same.length === 1 && e.files[i].m?.kind === 'video' ? sharedEdit(e, i, new Set(refs.flatMap(r => r.h === h ? [r.i] : []))) : null)
    for (const j of same) put(e, j, edit)
    touched.add(e)
  }
  for (const e of touched) { derive(e); changed(e.h) }
}
/**
 * Which side an item's picture and words come from first: 'own' (its files, tags, a source's metadata) or
 * 'looked' (what a lookup found); null forgets the choice. Only `use` changes: the identify stays as it is.
 */
export const setSource = (refs, use) => setKept(refs, 'use', USES.has(use) ? use : null)
/**
 * The work an item's files were matched with by hand (matchpick.js: "movie:tt0012345", ...); null goes back to
 * automatic. Only `pick` changes: the identify and the source chosen stay as they are.
 */
export const setPick = (refs, pick) => setKept(refs, 'pick', typeof pick === 'string' && PICK_ANY.test(pick) ? pick : null)
// one of the kept keys (KEPT) for many files; null removes it, and an override left empty goes
function setKept (refs, key, value) {
  const touched = new Set()
  for (const { h, i } of refs) {
    const e = items.get(h); if (!e?.files?.[i]) continue
    const cur = { ...e.ov?.[i] }
    if (value != null) cur[key] = value; else delete cur[key]
    if (Object.keys(cur).length) { e.ov = e.ov || {}; e.ov[i] = cur } else if (e.ov) delete e.ov[i]
    touched.add(e)
  }
  for (const e of touched) { derive(e); changed(e.h) }
}
/**
 * A show's name for many files: an episode's override keeps its season and number (set by hand), any other file
 * becomes an episode of that show. The source choice stays.
 */
export function setShow (refs, show) {
  const touched = new Set()
  for (const { h, i } of refs) {
    const e = items.get(h); if (!e?.files?.[i]) continue
    const cur = e.ov?.[i] || {}
    e.ov = e.ov || {}
    e.ov[i] = cleanOverride(cur.type === 'episode' ? { ...cur, show } : { type: 'episode', show, use: cur.use, pick: cur.pick })
    touched.add(e)
  }
  for (const e of touched) { derive(e); changed(e.h) }
}
/** Some fields for many files, kept beside what each already says (one author for several books). */
export function mergeOverrides (refs, patch) {
  const touched = new Set()
  for (const { h, i } of refs) {
    const e = items.get(h); if (!e?.files?.[i]) continue
    const both = cleanOverride({ ...(e.ov?.[i] || {}), ...patch })
    const text = both?.type && textEdit(e.files[i], both, e.ov?.[i])
    const clean = text === undefined ? both : text
    if (!clean) continue
    e.ov = e.ov || {}
    e.ov[i] = { ...clean }
    touched.add(e)
  }
  for (const e of touched) { derive(e); changed(e.h) }
  return touched.size
}
const namesOf = o => Object.fromEntries(['title', 'author'].filter(k => typeof o?.[k] === 'string').map(k => [k, o[k].slice(0, 500)]))
/** A book to read is the recording of this name: it takes it, and keeps (`was`) what the user had called it before. */
export function joinText (refs, { title, author }) {
  for (const { h, i } of refs) {
    const cur = items.get(h)?.ov?.[i]
    mergeOverrides([{ h, i }], { type: 'ebook', title, author: author || '', apart: 0, was: cur?.was ?? namesOf(cur) })
  }
}
/** It is not: its own name again, the user's or the file's, and with it everything else that was said of it. */
export function partText (refs) {
  for (const { h, i } of refs) {
    const cur = items.get(h)?.ov?.[i]
    const names = cur?.was ? { title: undefined, author: undefined, ...namesOf(cur.was), was: undefined } : {}
    mergeOverrides([{ h, i }], { type: 'ebook', apart: 1, ...names })
  }
}
// A book's edit goes to all its files: the ones that are read take it as what they are (-> the edit for this one).
// undefined: as it is, nothing to read here; null: no edit for this file ("it is music" of a book with both, a book
// to read of a recording).
function textEdit (f, clean, was) {
  const text = f.m?.kind === 'ebook' || f.m?.type === 'ebook'
  const book = clean.type === 'chapter' || clean.type === 'ebook'
  if (!text && !(book && mayBeText(f.p))) return clean.type === 'ebook' ? null : undefined
  if (clean.type === 'other') return clean
  if (!book) return null
  const out = { ...clean, type: 'ebook' }
  delete out.narrator
  if (was?.apart && clean.apart == null) out.apart = 1
  if (!out.apart) delete out.apart
  return out
}
/**
 * One file's manual identify, reduced to the keys and types the page knows; null when it is none. A source
 * choice (`use`) and a work picked by hand (`pick`) are kept, and without a type they are { use?, pick? } and
 * nothing else.
 */
export function cleanOverride (ov) {
  if (!isObj(ov)) return null
  const clean = {}
  if (USES.has(ov.use)) clean.use = ov.use
  if (typeof ov.pick === 'string' && PICK_ANY.test(ov.pick)) clean.pick = ov.pick
  if (!OV_TYPES.has(ov.type)) return Object.keys(clean).length ? clean : null
  for (const k of OV_KEYS) if (ov[k] != null && ov[k] !== '' && (typeof ov[k] === 'string' || finite(ov[k]))) clean[k] = ov[k]
  // of a book, an emptied field is an answer too ("in no series"): kept as ''
  if (ov.type === 'chapter' || ov.type === 'ebook') for (const k of BOOK_OPTIONAL) if (ov[k] === '') clean[k] = ''
  // kept apart, or (0) no longer: the callers take a 0 as the answer it is and store none
  if (ov.type === 'ebook' && (ov.apart === 1 || ov.apart === 0)) clean.apart = ov.apart
  if (ov.type === 'ebook' && isObj(ov.was)) clean.was = namesOf(ov.was)
  return clean
}

/* ---------------------------------------------------------------- playlists */

/** Every playlist, the one changed last first: { id, name, created, changed, songs (how many) }. */
export const playlists = () => lists.live().map(playlistInfo).sort((a, b) => b.changed - a.changed || (a.id < b.id ? -1 : 1))
/** One playlist with its songs in order ([{ h, i, title, artist }]), or null. */
export function playlist (id) {
  const doc = liveList(id)
  return doc ? { ...playlistInfo(doc), songs: songsOf(doc) } : null
}
const liveList = id => { const d = lists.get(id); return d && !D.isTomb(d) ? d : null }
/** Is file i of torrent h in the playlist already? */
export const inPlaylist = (id, h, i) => { const doc = liveList(id); return !!doc && holds(doc, h, i) }
/**
 * kept: every playlist is in this browser's storage as it is here. Otherwise `waiting` of them are only in
 * memory (there was no room), and are gone from this browser after a reload unless a bridge has them.
 */
export function playlistState () {
  const waiting = lists.live().filter(d => readOnly || mode === 'legacy' ? !lists.stored(d.h) : lists.waiting.has(d.h)).length
  return { kept: waiting === 0, waiting }
}
/** Characters all playlists take in localStorage, packed (PLAYLIST_LIMITS.stored is the most they may). */
export const playlistsStored = () => lists.size()

// A list's new document: stamped here, since nothing else changes one, and told to sync.js.
function putList (id, doc) {
  lists.put(id, doc)
  stampListeners.forEach(fn => fn(id, 'normal'))
}
// One change after another; each is made from the list as it is when its turn comes. id null: a new list.
// grows: more songs, so the room for all lists is looked at (a list may always get smaller or be renamed).
// -> { ok: true, id } or { ok: false, why, text } (playlists.js refuse)
let editing = Promise.resolve()
function editPlaylist (id, change, grows = false) {
  const run = async () => {
    for (;;) {
      if (readOnly) return refuse('readonly')
      if (mode === 'legacy') return refuse('legacy')
      const cur = id == null ? null : liveList(id)
      if (id != null && !cur) return refuse('gone')
      const r = change(cur)
      if (!r.ok) return r
      if (r.doc === cur) return { ok: true, id }
      if (grows) {
        const full = await lists.size(r.doc.h) + (await lists.pack(r.doc)).length > PLAYLIST_LIMITS.stored
        if (id != null && liveList(id) !== cur) continue // another browser's copy arrived while it was measured
        if (full) return refuse('space')
      }
      putList(r.doc.h, { ...r.doc, u: D.stamp(cur?.u) })
      changed()
      return { ok: true, id: r.doc.h }
    }
  }
  editing = editing.then(run, run)
  return editing
}
export function createPlaylist (name, songs = []) {
  return editPlaylist(null, () => {
    let id = playlistId()
    while (lists.get(id)) id = playlistId()
    return makePlaylist({ id, name, songs, have: lists.live().length })
  }, true)
}
export const setPlaylistName = (id, name) => editPlaylist(id, doc => renamePlaylist(doc, name))
/** Songs ({ h, i, title, artist }) at the end, or before the one at `at`; all or none. */
export const addToPlaylist = (id, songs, at) => editPlaylist(id, doc => addSongs(doc, songs, at), true)
/** Saves, and says whether this browser now has the list as it is here (see playlistState). */
export async function playlistKept (id) {
  await flush()
  return !!liveList(id) && lists.stored(id) && !lists.waiting.has(id)
}
/** refs: [{ at, h, i }], the places and the songs expected there. */
export const removeFromPlaylist = (id, refs) => editPlaylist(id, doc => removeSongs(doc, refs))
export const moveInPlaylist = (id, ref, to) => editPlaylist(id, doc => moveSong(doc, ref, to))
/** Leaves a tombstone, as remove() does for a torrent. -> { ok } like the edits. */
export async function deletePlaylist (id) {
  if (readOnly) return refuse('readonly')
  if (mode === 'legacy') return refuse('legacy')
  if (!dropPlaylist(id)) return refuse('gone')
  changed()
  return { ok: true, id }
}
function dropPlaylist (id) {
  const doc = liveList(id)
  if (!doc) return false
  putList(id, D.tomb(id, D.stamp(doc.u)))
  return true
}

// One plugin's note on one item; null removes it. Returns false when it does not fit.
export function setAnnotation (h, pid, data) {
  const e = items.get(h)
  if (!e || !PLUGIN_ID.test(pid)) return false
  const pa = { ...e.pa }
  if (data == null) delete pa[pid]
  else {
    if (!isObj(data) || JSON.stringify(data).length > ANNOTATION_MAX) return false
    if (!(pid in pa) && Object.keys(pa).length >= MAX_ANNOTATORS) return false
    pa[pid] = structuredClone(data)
    // md is written by the page alone (SOURCES.md): a note without it keeps the one already there
    if (!('md' in data) && isObj(e.pa?.[pid]?.md)) {
      pa[pid].md = e.pa[pid].md
      if (JSON.stringify(pa[pid]).length > ANNOTATION_MAX) return false
    }
  }
  if (D.canon(pa) === D.canon(e.pa || {})) return true
  const hadMd = !!suppliedOf(e.pa, { by: e.by })
  if (Object.keys(pa).length) e.pa = pa
  else delete e.pa
  if (hadMd || suppliedOf(e.pa, { by: e.by })) derive(e) // supplied metadata changes what the catalog makes of it
  changed(h)
  return true
}
// Every note a plugin left (when it is removed and the user chose to clear them). -> how many.
export function clearAnnotations (pid) {
  let n = 0
  for (const e of items.values()) if (e.pa?.[pid] !== undefined) { setAnnotation(e.h, pid, null); n++ }
  return n
}
export const annotatedBy = pid => [...items.values()].filter(e => e.pa?.[pid] !== undefined).length
// Items a plugin added (`by`, set by the page when a plugin adds or opens a torrent) that were never
// opened or played since: what removing the plugin offers to remove with it.
// Items a plugin added that the user never used: never played (no resume point), never marked
// watched, and (onDisk, from the bridge's cache state) nothing of it cached or kept. Looking at its
// page does not count: a plugin's own open button does that, so it cannot be the line.
const used = o => !!(o && Object.keys(o).length)
export const unopenedBy = (pid, onDisk = () => false) => [...items.values()].filter(e => e.by === pid && !used(e.pos) && !used(e.w) && !onDisk(e.h)).map(e => e.h)

/* ------------------------------------------------------------ export/import */

// v2, with file lists and pictures joined back in, so older pages can import it. No prefs.
export async function exportJSON () {
  return JSON.stringify(await snapshot())
}

// The picture flags of the entry in memory, carried onto its replacement (whose file carries none).
function keepArtFlags (cur, e) {
  if (!cur) return
  if (cur.th) e.th = e.h
  const n = e.files?.length ?? 0
  const idx = new Set([...(cur.files || []).map((f, i) => f?.th ? i : -1), ...(cur.tx || [])].filter(i => i >= 0 && i < n))
  for (const i of idx) e.files[i].th = thumbKey(e.h, i)
  // the same pictures, so the same covers
  const tc = (cur.tc || []).filter(i => idx.has(i))
  if (tc.length) e.tc = tc
}

/**
 * Apply an import (libplan.js batchOf / undoBatch) in one go: one change event and one save at the
 * end, not one per torrent. put: v2 entries; each replaces what is here, stamped as a change made
 * here. An entry that carries no pictures keeps the ones stored for it, unless exactArt (an undo:
 * the torrent is to be exactly as it was). remove: hashes and playlist ids, removed with tombstones as
 * remove() does. lists: playlists, each put in place of the one with its id. cols: when given, replaces the
 * collections. -> { ok: saved, pictures included, put, removed, skipped, waiting: playlists only in memory,
 * stamps: Map(h -> u) }
 */
export async function applyImport ({ put = [], remove: gone = [], cols: nextCols, lists: putLists = [] } = {}, { onProgress, exactArt = false, chunk = 50, retryMs = 2500 } = {}) {
  if (readOnly) throw Object.assign(new Error('This library is read-only.'), { code: 'readonly' })
  const total = put.length + gone.length
  let done = 0; let skipped = 0; let n = 0; let removed = 0
  let arts = []
  let artLost = false // pictures the detail tier refused (its quota): the import did not fit
  const putArts = async () => { if (arts.length && !(await detail.putMany('art', arts)) && detail.available) artLost = true; arts = [] }
  const touched = []
  const step = async () => {
    if (++done % chunk) return
    await putArts()
    onProgress?.(done, total)
    await new Promise(resolve => setTimeout(resolve, 0)) // let the page paint between chunks
  }
  for (const s of put) {
    let got = null
    const tc = exactArt && Array.isArray(s?.tc) ? s.tc : null // an undo puts back which pictures were covers
    try { const clean = entryOf(s, false); if (clean) got = fromV2(clean) } catch { got = null }
    if (!got) { skipped++; await step(); continue }
    const { e, files, art } = got
    delete e.u // stamped when saved: importing is a change made here
    const cur = items.get(e.h) // read now: a document that arrived from the bridge meanwhile is the one replaced
    if (files) {
      const had = detail.cachedFiles(e.h)
      if (had && D.canon(had) === D.canon(files)) { if (cur?.fb) e.fb = cur.fb } else detail.putFiles(e.h, files)
    }
    if (art) arts.push([e.h, art])
    else if (exactArt) await detail.dropArt(e.h)
    else keepArtFlags(cur, e)
    if (art && tc) { const keep = [...new Set(tc)].filter(i => Number.isInteger(i) && e.files?.[i]?.th).sort((a, b) => a - b); if (keep.length) e.tc = keep }
    items.set(e.h, e); tombs.delete(e.h); bad.delete(e.h); touchIndex(e.h)
    touched.push(e.h); n++
    await step()
  }
  // past the room for playlists too: what a file brings is not dropped, only the user's own adding stops there
  for (const d of putLists) {
    const list = cleanPlaylist(d)
    if (!list) { skipped++; continue }
    putList(list.h, { ...list, u: D.stamp(stampOf(list.h)) })
    touched.push(list.h)
  }
  for (const h of gone) {
    if (dropPlaylist(h)) { touched.push(h); removed++ }
    if (items.has(h) || bad.has(h)) {
      leave(h); bad.delete(h)
      tombs.set(h, D.tomb(h, 0))
      detail.remove(h)
      touchIndex(h)
      touched.push(h); removed++
    }
    await step()
  }
  await putArts()
  if (Array.isArray(nextCols)) { cols = structuredClone(nextCols); dirty.add(D.COLS) }
  onProgress?.(total, total)
  rev++; emit()
  let ok = await flush()
  // flush() is false for a lock another tab holds too (it retries in 2 s): one more try before failing
  if (!ok) { await new Promise(resolve => setTimeout(resolve, retryMs)); ok = await flush() }
  const stamps = new Map(touched.map(h => [h, stampOf(h)]))
  // saved, but without pictures it says it has: not ok, so the caller puts the library back
  return { ok: ok && !artLost, put: n, removed, skipped, waiting: putLists.filter(d => liveList(d?.h) && !lists.stored(d.h)).length, stamps }
}

// Accepts v1 (bare array) and v2 exports. Entries already in the library are left alone.
export async function importJSON (text) {
  const raw = JSON.parse(text)
  const lib = migrate(raw)
  for (const d of Array.isArray(raw.lists) ? raw.lists : []) {
    const list = cleanPlaylist(d)
    if (list && !liveList(list.h)) putList(list.h, { ...list, u: D.stamp(stampOf(list.h)) })
  }
  let n = 0
  for (const s of lib.items) {
    if (items.has(s.h)) continue
    let got
    try { got = fromV2(s) } catch { continue }
    const { e, files, art } = got
    delete e.u // stamped when saved: importing is a change made here
    if (files) await detail.putFiles(e.h, files)
    if (art) await detail.putMany('art', [[e.h, art]])
    items.set(e.h, e); tombs.delete(e.h); touchIndex(e.h)
    n++
  }
  changed()
  return n
}

/* --------------------------------------------------------------- for sync.js */

/** Every document to offer the bridge (tombstones and _cols included), as sent. */
export function syncDocs () {
  settleAll()
  return [...[...store.ids()].filter(id => D.isDocId(id) && !D.isPlaylistId(id) && !D.isMarksId(id)).map(id => store.get(id)), ...lists.docs.values()].map(wired)
}
/** What browsers keep about books (bookmarks.js) has a store of its own (markstore.js). Only an older page puts such documents in the index: these. */
export const indexedMarks = () => readOnly || !store ? [] : [...store.ids()].filter(D.isMarksId).map(id => store.get(id))
/** They are in their store now. One an older page changed meanwhile stays for the next time. */
export function dropMarks (docs) {
  for (const d of docs) if (store.get(d.h) === d) store.del(d.h)
  if (docs.length) schedule(400)
}
// Ebooks there is no room for here are sent all the same, or the other browsers would lose them with the next place.
function wired (d) {
  const e = held.has(d.h) && !D.isTomb(d) ? items.get(d.h) : null
  if (!e?.files) return D.wire(d)
  const bare = omit(D.wire(d), ['tf'])
  const tf = textsIn(bare, e.files)
  return tf.length ? { ...bare, tf } : bare
}
/** One document as sent, or null. */
export function wireDoc (id) {
  if (dirty.has(id)) { settle(id); dirty.delete(id) }
  const d = (D.isPlaylistId(id) ? lists : store).get(id)
  return d ? wired(d) : null
}

/**
 * Documents from the bridge, applied without stamping them again (so they are never echoed back).
 * A document replaces ours when it is strictly newer (docs.js `wins`), or when it answers what we
 * sent: `sent` maps id -> the u we sent, and the bridge's reply to it (a newer copy, a clamped
 * future stamp, the stored side of a tie) is adopted as long as ours has not changed since.
 * -> { applied: [ids], arrived, arrivedIds: the torrents this browser did not have, refused: [ids] whose copy here stays another one }
 */
export function applyRemote (docs, sent = null) {
  const applied = []; const arrivedIds = []; const refused = []
  if (readOnly || !store) return { applied, arrived: 0, arrivedIds, refused }
  for (const got of Array.isArray(docs) ? docs : []) {
    if (!isObj(got) || !D.isDocId(got.h) || D.isAttachmentId(got.h)) continue
    const id = got.h
    const home = D.isPlaylistId(id) ? lists : store
    const d = home === lists ? listDoc(id, got) : got
    if (dirty.has(id)) { settle(id); dirty.delete(id) }
    const local = home.get(id)
    const answer = sent?.has(id) && (local?.u ?? null) === sent.get(id)
    if (!answer && !D.wins(d, local)) {
      // The other way round: this page made the bare copy, on its way to an address before the bridge had answered, and theirs
      // knows better. What was done here since stays, what only they know is filled in, and it goes out stamped past both.
      if (home !== store || d.nw == null || D.isTomb(d) || !local || D.isTomb(local) || local.nw != null) {
        // of the same stamp, with other ebooks: one of them had no room for all, or has read one more
        const bare = x => D.canon(omit(D.wire(x), x.u === d.u && x.u === local.u ? ['tf', 'nm'] : []))
        if (local && bare(local) !== bare(d)) refused.push(id)
        continue
      }
      const has = Object.fromEntries(Object.entries(local).filter(([, v]) => v != null && v !== '' && !(Array.isArray(v) && !v.length)))
      const ours = { ...D.wire(d), ...has, nw: d.nw, u: D.stamp(Math.max(local.u || 0, d.u || 0)) }
      home.put(id, ours); adopt(id, ours); applied.push(id)
      stampListeners.forEach(fn => fn(id, 'normal'))
      continue
    }
    if (local && D.canon(D.wire(local)) === D.canon(D.wire(d))) continue
    // removed here since the page began: a tombstone does not hold the `nw`, `nets` does
    const nw = home === store && d.nw == null && !D.isTomb(d) ? local?.nw ?? (D.isTomb(local) ? nets.get(id) : null) : null
    if (nw != null) {
      // Every page keeps `nw`: this copy was made anew from the bare id by one that had not got the item (an old address opened
      // before the first sync). Taken over, the item would be a torrent for every browser: ours goes on, stamped past it; what
      // was removed here comes back as that copy, with its `nw`. In one case an older state then wins over a newer change (B marks
      // a file watched, C makes a bare copy, A answers first with what it had before B's mark): accepted, else the whole item is lost.
      const ours = { ...(local.nw != null ? local : { ...d, nw }), u: D.stamp(Math.max(local.u || 0, d.u || 0)) }
      if (!items.has(id)) arrivedIds.push(id)
      home.put(id, ours); adopt(id, ours); applied.push(id)
      stampListeners.forEach(fn => fn(id, 'normal'))
      continue
    }
    if (D.isTomb(d) && !local && D.expired(d)) continue // purged here long ago: nothing to delete
    const next = { ...d }
    if (local && !D.isTomb(d)) for (const k of D.LOCAL) if (local[k] != null) next[k] = local[k]
    home.put(id, held.has(id) && !D.isTomb(d) ? { ...omit(next, ['tf']), ...(held.get(id).tf && { tf: held.get(id).tf }) } : next)
    if (home === lists) { applied.push(id); continue }
    if (D.isTomb(d) && items.has(id)) detail.remove(id)
    if (HEX40.test(id) && !D.isTomb(d) && !items.has(id)) arrivedIds.push(id)
    adopt(id, next)
    applied.push(id)
  }
  if (applied.length) { rev++; emit(); schedule(400) }
  return { applied, arrived: arrivedIds.length, arrivedIds, refused }
}

/** Entries whose full file list the bridge does not have a backup of yet. */
export const needsBackup = () => [...items.values()].filter(e => e.files && !e.fb).map(e => e.h)
/** The `<hash>.fl` attachment document, or null when this browser has no full list for it. */
export async function fileListDoc (h) {
  const e = items.get(h)
  if (!e?.files) return null
  const list = e.partial ? await detail.files(h) : e.files.map(f => [f.p, f.l])
  if (!Array.isArray(list) || list.length !== e.files.length) return null
  return { h: D.fileListId(h), u: e.added || 1, files: list }
}
export function markBackedUp (h) { const e = items.get(h); if (e && !e.fb) { e.fb = 1; dirty.add(h); schedule(1500) } }
/** A file list fetched from the bridge during a first-connection restore -> the detail tier. */
export async function restoreFileList (doc) {
  const h = typeof doc?.h === 'string' ? doc.h.slice(0, 40) : ''
  const e = items.get(h)
  if (!e?.files || !e.partial || !Array.isArray(doc.files) || doc.files.length !== e.files.length) return false
  if (!doc.files.every(f => Array.isArray(f) && typeof f[0] === 'string' && finite(f[1]))) return false
  if (!await detail.putFiles(h, doc.files.map(f => [f[0], f[1]]))) return false
  markBackedUp(h)
  await loadDetail(h)
  return true
}
