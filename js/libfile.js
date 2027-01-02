// Library files: what "save file" writes and what import reads. Pure apart from Compression- and
// DecompressionStream, which browsers and Node both have.
//
// A `.mote` file is gzip of UTF-8 JSON: the v2 export (`{ v: 2, items, cols }`, EXPORT_VERSION in
// library.js) plus additive keys, so a gunzipped `.mote` still imports into an older page and one
// parser reads both. `lists` holds the playlists (playlists.js), part of the edits, and `books` where each ebook was
// left (bookmarks.js toFile), part of the progress, and `marks` the bookmarks, highlights and notes, a part of their own
// (markfile.js); an older page leaves all three out.
// `mote` says who wrote it and what it holds; `plugins` carries installed packages,
// which an import never installs by itself (rule 10: each goes through the consent dialog).
//
// A file is a stranger's data: it is read under hard limits (LIMITS, each with a refusing test), gzip's
// CRC-32 and length catch a damaged copy, and clean() keeps only what the page can use safely. Pictures
// in particular must be inline raster images: the page draws them as `background-image: url(...)`, so a
// remote address in a file would make every tile that shows it fetch from that address.
import { b64uEncode, b64uDecode } from './codec.js'
import { ZIP_LIMITS } from './plugin-zip.js'
import { splitSettings, secretKeys, unmarkedKeys } from './plugin-manifest.js'
import { cleanMarks } from './mp4.js'
import { PLAYLIST_LIMITS, cleanPlaylist } from './playlists.js'
import { nwFits } from './netitem.js'
import { fromFile as cleanBooks } from './bookmarks.js'
import { cleanFileMarks, marksIn } from './markfile.js'

export const LIMITS = {
  file: 64 * 1024 * 1024, // compressed, checked on File.size before anything is read
  unpacked: 128 * 1024 * 1024, // enforced while inflating
  items: 50000, // the bridge's own limit
  picture: 256 * 1024, // characters of one data: URL
  trackers: 50,
  tracker: 512,
  plugins: 64,
  name: 1000,
  lists: PLAYLIST_LIMITS.lists,
  cols: 256 * 1024 // characters of the collections' JSON: one synced document, the bridge's item limit
}
export const PARTS = ['progress', 'edits', 'marks', 'art', 'plugins']
export const FILE_REVISION = 1

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v)
const finite = v => typeof v === 'number' && Number.isFinite(v)
const te = new TextEncoder()
const PLUGIN_ID = /^[a-z0-9]+(\.[a-z0-9-]+)+$/
const PICTURE = /^data:image\/(jpeg|png|webp|gif);base64,[A-Za-z0-9+/]+=*$/
const TRACKER = /^(wss?|https?|udp):\/\//i

export class LibFileError extends Error {
  constructor (code) { super(errorText(code)); this.code = code }
}

const ERRORS = {
  'too-large': 'That file is larger than a library file can be (64 MB).',
  'not-library': 'That is not a Mote library file.',
  damaged: 'That file is damaged: it is cut off or fails its check. Copy it again from where it was made.',
  newer: 'That file was made by a newer version of Mote. Reload this page to update, then try again.',
  'too-many': 'That file lists more torrents than Mote can hold (50,000).',
  empty: 'That file has nothing in it.',
  unreadable: 'The file could not be read.'
}
export const errorText = code => ERRORS[code] || ERRORS['not-library']

const pad = n => String(n).padStart(2, '0')
/** 'mote-library-2026-12-20.mote' (local date); a suffix: 'mote-library-2026-12-20-before-import.mote'. */
export function fileName (date, suffix = '') {
  const d = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
  return `mote-library-${d}${suffix ? '-' + suffix : ''}.mote`
}

/** What a dropped or launched file is, by its extension: 'torrent' | 'plugin' | 'library' | null. */
export function fileKind (name) {
  const m = /\.([A-Za-z0-9]+)$/.exec(String(name || ''))
  const ext = m?.[1].toLowerCase()
  if (ext === 'torrent') return 'torrent'
  if (ext === 'zip') return 'plugin'
  if (ext === 'mote' || ext === 'json') return 'library'
  return null
}

/* ------------------------------------------------------------------- parts */

function stripArt (e) {
  delete e.th
  if (Array.isArray(e.files)) e.files = e.files.map(f => { if (!isObj(f)) return f; const r = { ...f }; delete r.th; delete r.tr; return r })
  return e
}

/**
 * A copy of a v2 payload without the parts that are off. parts: { progress, edits, marks, art } (missing =
 * on). progress: pos, w and the books; edits: ov, the collections and the playlists; marks: those in books; art: every picture and picture reference.
 */
export function select (payload, parts = {}) {
  const out = { ...payload, items: (payload.items || []).map(s => {
    const e = { ...s }
    if (parts.progress === false) { delete e.pos; delete e.w }
    if (parts.edits === false) delete e.ov
    if (parts.art === false) stripArt(e)
    return e
  }) }
  if (parts.edits === false) { delete out.cols; delete out.lists }
  if (parts.progress === false) delete out.books
  if (parts.marks === false) delete out.marks
  return out
}

/** How much of each part a payload holds: files with progress, files with edits, distinct pictures, and playlists if any. */
export function countParts (payload) {
  const c = { torrents: 0, progress: 0, edits: 0, art: 0 }
  for (const e of payload?.items || []) {
    c.torrents++
    const prog = new Set([...Object.keys(isObj(e.pos) ? e.pos : {}), ...Object.keys(isObj(e.w) ? e.w : {})])
    c.progress += prog.size
    c.edits += isObj(e.ov) ? Object.keys(e.ov).length : 0
    const pics = new Set()
    if (typeof e.th === 'string' && e.th) pics.add(e.th)
    for (const f of Array.isArray(e.files) ? e.files : []) if (typeof f?.th === 'string' && f.th) pics.add(f.th)
    c.art += pics.size
  }
  if (payload?.lists?.length) c.lists = payload.lists.length
  c.progress += payload?.books?.length || 0
  if (payload?.marks?.length) c.marks = marksIn(payload.marks)
  return c
}

function partsPresent (payload, plug) {
  const c = countParts(payload)
  return [
    c.progress > 0 && 'progress',
    (c.edits > 0 || payload.cols?.length > 0 || c.lists > 0) && 'edits',
    payload.marks?.length > 0 && 'marks',
    c.art > 0 && 'art',
    plug?.length > 0 && 'plugins'
  ].filter(Boolean)
}

/* ----------------------------------------------------------------- plugins */

/**
 * Installed plugins (host.list() rows) -> the file's `plugins` array. Never what was granted. Their
 * settings are written only when asked for, and those marked secret only when the keys are asked for too. `left` names
 * the keys typed in here that are not in the file (names only), so that an import can ask for them.
 */
export async function pluginSection (hostList, { settings = false, keys = false } = {}) {
  return (hostList || []).map(({ rec }) => ({
    id: rec.id,
    name: rec.name,
    version: rec.version,
    sha256: rec.sha256,
    bytes: rec.bytes,
    zip: b64uEncode(rec.zip),
    // the name of the file it was imported from says nothing elsewhere; the repository that file named goes on, as a claim
    source: rec.source?.kind === 'library' ? { kind: 'library', ...(rec.source.address ? { address: rec.source.address } : {}) } : rec.source,
    enabled: !!rec.enabled,
    ...(settings || keys ? { settings: { ...(settings ? splitSettings(rec).open : {}), ...(keys ? splitSettings(rec).keys : {}) } } : {}),
    ...(!keys && Object.keys(splitSettings(rec).keys).length ? { left: Object.keys(splitSettings(rec).keys) } : {})
  }))
}
/** The section the export's ticks (parts) ask for, or null. */
export const choosePlugins = async (hostList, parts) => parts.plugins && hostList ? pluginSection(hostList, { settings: !!parts.settings, keys: !!parts.keys }) : null

/* -------------------------------------------------------------------- gzip */

async function gzip (text) {
  const s = new Blob([te.encode(text)]).stream().pipeThrough(new CompressionStream('gzip'))
  return new Uint8Array(await new Response(s).arrayBuffer())
}

// Inflate under a hard budget: a small file that expands without end is stopped after `max` bytes.
async function gunzip (bytes, max) {
  const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip')).getReader()
  const chunks = []
  let n = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      n += value.length
      if (n > max) { reader.cancel().catch(() => {}); throw new LibFileError('too-large') }
      chunks.push(value)
    }
  } catch (err) {
    if (err instanceof LibFileError) throw err
    throw new LibFileError('damaged')
  }
  const out = new Uint8Array(n)
  let at = 0
  for (const c of chunks) { out.set(c, at); at += c.length }
  return out
}

/** The file's bytes (gzip). plug: pluginSection() or null. Writes the parts actually present. */
export async function pack (payload, plug, { now = Date.now() } = {}) {
  const out = {
    v: 2,
    mote: { kind: 'library', f: FILE_REVISION, made: now, parts: partsPresent(payload, plug) },
    items: payload.items || [],
    cols: payload.cols || []
  }
  if (payload.lists?.length) out.lists = payload.lists
  if (payload.books?.length) out.books = payload.books
  if (payload.marks?.length) out.marks = payload.marks
  if (plug?.length) out.plugins = plug
  return gzip(JSON.stringify(out))
}

/**
 * The backup made before a replace: it must import again, so it stays under limits.file, leaving out
 * pictures when it has to. -> { bytes, art: pictures included }. Throws LibFileError('too-large').
 */
export async function packBackup (payload, plug, { limits = LIMITS, now = Date.now() } = {}) {
  const whole = await pack(payload, plug, { now })
  if (whole.length <= limits.file) return { bytes: whole, art: true }
  const bare = await pack(select(payload, { art: false }), plug, { now })
  if (bare.length <= limits.file) return { bytes: bare, art: false }
  throw new LibFileError('too-large')
}

/** The size of each part, gzipped on its own, and how much of it there is: 0 only where nothing of it would be in the file (libplan.js exportParts). hostList: host.list() rows. */
export async function measure (payload, hostList) {
  const c = countParts(payload)
  const edits = c.edits + (c.lists || 0) + (payload.cols?.length || 0)
  const items = payload.items || []
  const size = async v => (await gzip(JSON.stringify(v))).length
  const bare = select(payload, { progress: false, edits: false, art: false }).items
  const packages = await pluginSection(hostList)
  const filled = o => Object.keys(o).length > 0
  const split = (hostList || []).map(({ rec }) => ({ ...splitSettings(rec), sure: secretKeys(rec.manifest).length > 0 && !unmarkedKeys(rec.manifest).length }))
  const open = split.filter(s => filled(s.open))
  const keys = split.filter(s => filled(s.keys))
  const pics = items.map(e => [e.th || null, ...(Array.isArray(e.files) ? e.files.map(f => f?.th || f?.tr || null) : [])])
  return {
    torrents: { n: c.torrents, bytes: await size(bare) },
    progress: { n: c.progress, bytes: c.progress ? await size([items.map(e => [e.pos, e.w]), payload.books]) : 0 },
    edits: { n: edits, bytes: edits ? await size([items.map(e => e.ov), payload.cols, payload.lists]) : 0 },
    // the ones only a later version knows have a row as well
    ...(payload.marks?.length && { marks: { n: c.marks || payload.marks.reduce((n, e) => n + e.m.length, 0), bytes: await size(payload.marks) } }),
    art: { n: c.art, bytes: c.art ? await size(pics) : 0 },
    plugins: { n: packages.length, bytes: packages.length ? await size(packages) : 0 },
    // unmarked: plugins that mark nothing as secret, or leave out a field that reads like a key
    settings: { n: open.length, bytes: open.length ? await size(open.map(s => s.open)) : 0, unmarked: open.filter(s => !s.sure).length },
    keys: { n: keys.length, bytes: keys.length ? await size(keys.map(s => s.keys)) : 0 }
  }
}

/* ---------------------------------------------------------------- cleaning */

/** A picture a file may bring: an inline raster image within the size limit, else null. */
export function cleanPicture (s, limits = LIMITS) {
  return typeof s === 'string' && s.length <= limits.picture && PICTURE.test(s) ? s : null
}

const scalar = v => (typeof v === 'string' && v.length <= 2000) || typeof v === 'boolean' || finite(v)

function cleanPluginEntry (p) {
  if (!isObj(p) || typeof p.id !== 'string' || p.id.length > 64 || !PLUGIN_ID.test(p.id)) return null
  if (typeof p.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(p.sha256)) return null
  if (typeof p.zip !== 'string' || !/^[A-Za-z0-9_-]+$/.test(p.zip)) return null
  // decoded length known before decoding: an oversize package is never decoded, only reported
  const size = Math.floor(p.zip.length * 3 / 4)
  let zip = null
  if (size <= ZIP_LIMITS.bytes) { try { zip = b64uDecode(p.zip) } catch { return null } }
  const settings = {}
  if (isObj(p.settings)) for (const [k, v] of Object.entries(p.settings).slice(0, 100)) if (k.length <= 64 && scalar(v)) settings[k] = v
  const source = {}
  if (isObj(p.source)) for (const k of ['kind', 'name', 'address', 'path', 'commit']) if (typeof p.source[k] === 'string') source[k] = p.source[k].slice(0, 300)
  return {
    id: p.id,
    name: typeof p.name === 'string' && p.name ? p.name.slice(0, 100) : p.id,
    version: typeof p.version === 'string' ? p.version.slice(0, 32) : '',
    sha256: p.sha256,
    bytes: finite(p.bytes) ? p.bytes : size,
    zip,
    error: zip ? null : `the package is larger than ${ZIP_LIMITS.bytes / 1048576} MiB`,
    source,
    enabled: p.enabled === true,
    settings,
    ...(Array.isArray(p.left) ? { left: p.left.slice(0, 16).filter(k => typeof k === 'string' && k.length <= 64) } : {})
  }
}

function cleanEntry (s, dropped, opts) {
  const { limits, cleanOverride } = opts
  const e = { ...s }
  if (e.nw == null) delete e.nw; else e.tr = [] // no torrent (netitem.js), so nothing to ask a tracker
  if (typeof e.n === 'string' && e.n.length > limits.name) e.n = e.n.slice(0, limits.name)
  if ('tr' in e) {
    const all = Array.isArray(e.tr) ? e.tr : []
    const ok = [...new Set(all.filter(t => typeof t === 'string' && t.length <= limits.tracker && TRACKER.test(t)))].slice(0, limits.trackers)
    dropped.trackers += all.length - ok.length
    e.tr = ok
  }
  if ('th' in e && !cleanPicture(e.th, limits)) { if (e.th) dropped.pictures++; delete e.th }
  if (Array.isArray(e.files)) {
    const has = []
    e.files = e.files.map((f, i) => {
      const r = { ...f }
      if ('th' in r && !cleanPicture(r.th, limits)) { if (r.th) dropped.pictures++; delete r.th }
      // a reference names an earlier file that kept its picture, or it goes with that picture
      if ('tr' in r && !(Number.isInteger(r.tr) && r.tr >= 0 && r.tr < i && has[r.tr])) delete r.tr
      if (isObj(r.x)) {
        const ch = cleanMarks(r.x.ch) // chapter marks: the one value that is a list
        r.x = Object.fromEntries(Object.entries(r.x).filter(([k, v]) => k !== 'ch' && scalar(v)))
        if (ch.length) r.x.ch = ch
      }
      has[i] = !!r.th
      return r
    })
  }
  if (isObj(e.ov)) {
    const ov = {}
    for (const [k, v] of Object.entries(e.ov)) {
      if (!/^\d{1,6}$/.test(k)) continue
      const c = cleanOverride(v)
      if (c) ov[k] = c
    }
    if (Object.keys(ov).length) e.ov = ov; else delete e.ov
  }
  return e
}

/**
 * A migrated payload (plus the file's raw `plugins`, `lists`, `books` and `marks`) -> what an import may use, and what was left out.
 * opts.cleanOverride: library.js's, so a file's edits pass the same rules as the page's own.
 */
export function clean (payload, { limits = LIMITS, cleanOverride } = {}) {
  const dropped = { pictures: 0, trackers: 0, plugins: 0 }
  const byHash = new Map()
  for (const s of payload.items || []) {
    // left out whole: without its `nw` it would come in as a torrent
    if (s.nw != null && !nwFits(s.nw)) { dropped.items = (dropped.items || 0) + 1; continue }
    const e = cleanEntry(s, dropped, { limits, cleanOverride })
    const had = byHash.get(e.h)
    if (!had || (e.u || 0) > (had.u || 0)) byHash.set(e.h, e)
  }
  const raw = Array.isArray(payload.plugins) ? payload.plugins : []
  const plugins = []
  for (const p of raw) {
    const c = plugins.length < limits.plugins ? cleanPluginEntry(p) : null
    if (c && !plugins.some(x => x.id === c.id)) plugins.push(c); else dropped.plugins++
  }
  // collections are one document: past the size the bridge takes for one, the file's are left out
  let cols = Array.isArray(payload.cols) ? payload.cols.filter(isObj) : []
  if (JSON.stringify(cols).length > limits.cols) cols = []
  // playlists: one of each id, the newer copy; without any the key stays away, as in a file from before them
  const lists = new Map()
  for (const d of Array.isArray(payload.lists) ? payload.lists : []) {
    const list = cleanPlaylist(d)
    const had = list && lists.get(list.h)
    if (!list || (!had && lists.size >= limits.lists)) { dropped.lists = (dropped.lists || 0) + 1; continue }
    if (!had || list.u > had.u) lists.set(list.h, list)
  }
  const books = cleanBooks(payload.books)
  const marks = cleanFileMarks(payload.marks, Date.now(), dropped)
  return {
    payload: { v: 2, items: [...byHash.values()], cols, ...(lists.size ? { lists: [...lists.values()] } : {}), ...(books.length ? { books } : {}), ...(marks.length ? { marks } : {}) },
    plugins,
    dropped
  }
}

/* --------------------------------------------------------------- unpacking */

function parseJson (bytes) {
  let text
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes) } catch { throw new LibFileError('damaged') }
  try { return JSON.parse(text.replace(/^\uFEFF/, '')) } catch { throw new LibFileError('damaged') }
}

/**
 * The bytes of a library file (a `.mote`, or an older `mote-library.json`) -> { payload, meta,
 * plugins, dropped }. Throws LibFileError (code: too-large | not-library | damaged | newer |
 * too-many | empty). opts.migrate: library.js's migrate (v1 and v2 conversion live there).
 */
export async function unpack (bytes, { migrate, cleanOverride, limits = LIMITS }) {
  if (bytes.length > limits.file) throw new LibFileError('too-large')
  let raw
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) raw = parseJson(await gunzip(bytes, limits.unpacked))
  else {
    let i = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0
    while (i < bytes.length && (bytes[i] === 0x20 || bytes[i] === 0x09 || bytes[i] === 0x0a || bytes[i] === 0x0d)) i++
    if (bytes[i] !== 0x7b && bytes[i] !== 0x5b) throw new LibFileError('not-library') // { or [
    if (bytes.length > limits.unpacked) throw new LibFileError('too-large')
    raw = parseJson(bytes)
  }
  if (isObj(raw) && 'mote' in raw && (!isObj(raw.mote) || raw.mote.kind !== 'library')) throw new LibFileError('not-library')
  const list = Array.isArray(raw) ? raw : raw?.items
  if (Array.isArray(list) && list.length > limits.items) throw new LibFileError('too-many')
  let lib
  try { lib = migrate(raw) } catch (err) { throw new LibFileError(err?.newer ? 'newer' : 'not-library') }
  const out = clean({ items: lib.items, cols: lib.cols, plugins: isObj(raw) ? raw.plugins : null, lists: isObj(raw) ? raw.lists : null, books: isObj(raw) ? raw.books : null, marks: isObj(raw) ? raw.marks : null }, { limits, cleanOverride })
  if (!out.payload.items.length && !out.plugins.length && !out.payload.lists && !out.payload.books && !out.payload.marks) throw new LibFileError('empty')
  const legacy = !isObj(raw) || !isObj(raw.mote)
  const f = !legacy && finite(raw.mote.f) ? raw.mote.f : null
  const written = !legacy && Array.isArray(raw.mote.parts) ? raw.mote.parts.filter(p => PARTS.includes(p)) : null
  return {
    payload: out.payload,
    plugins: out.plugins,
    dropped: out.dropped,
    meta: {
      legacy,
      made: !legacy && finite(raw.mote.made) ? raw.mote.made : null,
      parts: written || partsPresent(out.payload, out.plugins),
      f,
      newer: f != null && f > FILE_REVISION
    }
  }
}
