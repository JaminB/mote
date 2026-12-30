// What the bridge holds on disk, shaped for drawing and put into words. Pure, so it is unit-tested;
// bridge.js fetches the JSON (bridge/API.md) and app.js renders what this returns.
//
// The bridge is the source of truth for what is on disk. Nothing here is stored by the page: the
// library keeps names and metadata, the bridge's /state keeps modes, sizes and kept paths, and the
// views merge the two each time they draw.
import { fmtBytes, fmtSpeed, plural } from './format.js'
import { parseMagnet, libraryTrackers } from './codec.js'
import { sourceOf } from './netitem.js'
import { parseVersion, compareVersions } from './plugin-manifest.js'
import { peersText, fromText } from './stages.js'
import { bridgeMessage } from './plugin-net.js'

export const MODES = ['stream', 'warm', 'keep']

const num = x => (typeof x === 'number' && isFinite(x) && x > 0 ? x : 0)
const clamp = x => Math.max(0, Math.min(1, x))

// Whole percent, never "100%" for something unfinished nor "0%" for something begun.
export function pct (x) {
  x = clamp(num(x))
  if (x >= 1) return '100%'
  if (x <= 0) return '0%'
  if (x < 0.01) return '<1%'
  return Math.min(99, Math.floor(x * 100)) + '%'
}

/**
 * One file's state. f: a file of a /state torrent { length, mode, have, complete, localPath, copying }.
 * live: verified bytes from the events stream (files[i]) when the torrent is loaded, else null.
 * -> { state, mode, have, length, fraction, localPath, ready, held, copying }
 *    state: 'none' | 'partial' | 'warming' | 'keeping' | 'cached' | 'kept'
 *    ready: the whole file is on disk, so playing it needs no peers
 *    copying: a kept file is being copied into a keep folder on another drive (0.8.1); it plays from the cache meanwhile
 */
export function fileState (f = {}, live = null) {
  const length = num(f.length)
  const mode = MODES.includes(f.mode) ? f.mode : 'stream'
  let have = Math.max(num(f.have), num(live))
  if (length) have = Math.min(have, length)
  const complete = !!f.complete || (length > 0 && have >= length)
  if (complete) have = length
  let state
  if (mode === 'keep') state = complete ? 'kept' : 'keeping'
  else if (complete) state = 'cached'
  else if (mode === 'warm') state = 'warming'
  else state = have > 0 ? 'partial' : 'none'
  // held: the user paused it under bridge ("fetching now"); a complete file has nothing to pause
  return { state, mode, have, length, fraction: length ? have / length : (complete ? 1 : 0), localPath: f.localPath || null, ready: complete, held: !complete && f.held === true, copying: state === 'kept' && f.copying === true }
}

export const STATE_LABEL = {
  none: 'not cached',
  partial: 'partly cached',
  warming: 'warming',
  keeping: 'keeping',
  cached: 'cached',
  kept: 'kept'
}

/**
 * The words for a file's state. live: { peers, down, state } of its torrent (events stream) or null; with
 * `mote` (stages.js pipeline()) when one of your other Motes gives it pieces now, `peers` then strangers only.
 * -> { label, detail }
 */
export function fileWords (fs, live = null) {
  const label = STATE_LABEL[fs.state]
  const amount = `${pct(fs.fraction)} · ${fmtBytes(fs.have)} of ${fmtBytes(fs.length)}`
  switch (fs.state) {
    case 'partial': return { label, detail: fs.held ? amount + ' · paused' : amount }
    case 'warming':
    case 'keeping': return { label, detail: [amount, fs.held ? 'paused' : fetchWords(live)].filter(Boolean).join(' · ') }
    case 'cached': return { label, detail: 'on disk · plays without peers' }
    case 'kept': return { label, detail: fs.localPath ? 'on disk · plays without peers' : keptPlace(fs) }
    default: return { label, detail: '' }
  }
}

/** Where a kept file without its place yet stands: copying to another drive, or about to be moved. */
export const keptPlace = fs => fs?.copying ? 'copying to the keep folder · plays from the cache' : 'moving into the keep folder'

function fetchWords (live) {
  if (!live) return 'starting'
  if (live.state === 'checking') return 'checking data on disk'
  if (live.state === 'error') return 'stopped by an error'
  const mote = live.mote ?? null
  if (num(live.peers) === 0 && mote == null) return 'waiting for peers'
  return `${fmtSpeed(live.down)} ${fromText(num(live.peers), mote)}`
}

export const ACTION = {
  warm: { label: 'warm', tip: 'Fetch the whole file into the cache now, so it plays without waiting later' },
  keep: { label: 'keep', tip: 'Download the whole file and keep it on disk; it is never evicted' },
  stopWarm: { label: 'stop warming', tip: 'Back to streaming: fetch only while playing. What is on disk stays cached.' },
  stopKeep: { label: 'stop keeping', tip: 'Back to streaming: fetch only while playing. What is on disk stays cached.' },
  unkeep: { label: 'move to cache', tip: 'Move the file back into the cache, where it can be evicted when room is needed' },
  deleteKept: { label: 'delete file', tip: 'Delete the kept file from disk' },
  resume: { label: 'resume', tip: 'Paused under bridge: fetch it again' }
}

/**
 * What can be done to one file. -> [{ id, mode?, label, tip }] in display order. mode: the mode the
 * action sets (PUT …/mode); deleteKept is its own request and is always confirmed first.
 */
export function fileActions (fs) {
  const a = (id, mode) => ({ id, mode, ...ACTION[id] })
  const rest = actionsByState(fs, a)
  return fs.held ? [{ id: 'resume', mode: null, ...ACTION.resume }, ...rest] : rest
}

/** What a file's row is built from: it is rebuilt when this changes (a pause changes its buttons, not its state). */
export const rowKey = fs => [fs.state, fs.localPath || '', ...fileActions(fs).map(a => a.id)].join('|')

function actionsByState (fs, a) {
  switch (fs.state) {
    case 'none':
    case 'partial': return [a('warm', 'warm'), a('keep', 'keep')]
    case 'warming': return [a('keep', 'keep'), a('stopWarm', 'stream')]
    case 'keeping': return [a('stopKeep', 'stream')]
    case 'cached': return [a('keep', 'keep')]
    case 'kept': return [a('unkeep', 'stream'), { id: 'deleteKept', mode: null, ...ACTION.deleteKept }]
    default: return []
  }
}

/**
 * Where warm and keep controls can be shown. cache: the /state `cache` object, or null before it
 * has been read. -> 'controls' | 'bridge' (needs the bridge) | 'off' (bridge runs with --no-cache)
 *    | 'unknown' (not known yet: draw nothing rather than something that may be wrong)
 */
export function controlsFor ({ bridge = false, cache = null } = {}) {
  if (!bridge) return 'bridge'
  if (!cache) return 'unknown'
  return cache.persistent && cache.limit != null ? 'controls' : 'off'
}

export const CONTROLS_TEXT = {
  bridge: 'Warming and keeping files on disk need the bridge.',
  off: 'This bridge runs with --no-cache: nothing is kept after it exits, and warming and keeping are off.'
}

/**
 * A torrent from /state, summarised. live: its entry in the events stream (files[], peers, down,
 * state) or null. -> { files: [fileState], total, cached, kept, keptFiles, warming, mark, text }
 *   cached: bytes in the cache (not kept), kept: bytes of kept files, warming: files being fetched
 *   mark: the tile marker 'kept' | 'cached' | 'partial' | null
 */
export function torrentSummary (t, live = null) {
  const files = (t?.files || []).map((f, i) => fileState(f, live?.files?.[i] ?? null))
  let total = 0; let cached = 0; let kept = 0; let keptFiles = 0; let warming = 0; let ready = 0
  for (const fs of files) {
    total += fs.length
    if (fs.state === 'kept') { kept += fs.have; keptFiles++ } else cached += fs.have
    if (fs.state === 'warming' || fs.state === 'keeping') warming++
    if (fs.ready) ready++
  }
  const mark = keptFiles ? 'kept' : ready ? 'cached' : cached > 0 ? 'partial' : null
  const parts = []
  if (cached > 0) parts.push(`${fmtBytes(cached)} cached`)
  if (keptFiles) parts.push(`${plural(keptFiles, 'file')} kept (${fmtBytes(kept)})`)
  if (warming) parts.push(`fetching ${plural(warming, 'file')}`)
  return { files, total, cached, kept, keptFiles, warming, mark, text: parts.length ? parts.join(' · ') : 'nothing on disk' }
}

/** Is file i of a /state torrent, or all of it (i null), on this disk? Then nothing of it is fetched from anywhere. */
export function completeHere (t, i = null) {
  const files = t?.files || []
  const these = i == null ? files : files.slice(i, i + 1)
  return these.length > 0 && these.every(f => fileState(f).ready)
}

export const MARK_LABEL = { kept: 'kept', cached: 'cached', partial: 'part cached' }

/**
 * What can be done to a whole torrent. -> [{ id, mode?, label, tip, only? }]
 *   only: the file indexes to set one by one, when setting the whole torrent would touch kept files.
 *   warmAll / keepAll set every file; stopAll only when nothing is kept (setting a kept file to
 *   stream moves it back into the cache, which must be its own choice); drop deletes cached data.
 */
export function torrentActions (sum) {
  const out = []
  const isKept = f => f.state === 'kept' || f.state === 'keeping'
  const open = sum.files.filter(f => !f.ready && f.state !== 'warming' && f.state !== 'keeping')
  if (open.length) {
    const a = { id: 'warmAll', mode: 'warm', label: 'warm all', tip: 'Fetch every file into the cache now' }
    // Setting the whole torrent to warm would move kept files out of the keep folder: name the others instead.
    if (sum.files.some(isKept)) a.only = sum.files.map((f, i) => isKept(f) ? -1 : i).filter(i => i >= 0)
    out.push(a)
  }
  if (sum.files.some(f => f.state !== 'kept' && f.state !== 'keeping')) out.push({ id: 'keepAll', mode: 'keep', label: 'keep all', tip: 'Download every file and keep it on disk' })
  if (sum.warming && !sum.keptFiles) out.push({ id: 'stopAll', mode: 'stream', label: 'stop fetching', tip: 'Back to streaming for every file. What is on disk stays cached.' })
  if (sum.cached > 0) out.push({ id: 'drop', mode: null, label: 'drop cached data', tip: 'Delete the cached data. The torrent stays in the library, and kept files stay on disk.' })
  return out
}

/**
 * The cache against its limit. cache: /state `cache`. -> { on, used, limit, fraction, text }
 */
export function cacheUsage (cache) {
  if (!cache) return { on: false, used: 0, limit: null, fraction: null, text: '' }
  const used = num(cache.used)
  const on = !!cache.persistent && cache.limit != null
  if (!on) return { on, used, limit: null, fraction: null, text: `${fmtBytes(used)} in a temporary folder, deleted on exit` }
  const limit = num(cache.limit)
  return { on, used, limit, fraction: limit ? clamp(used / limit) : null, text: `${fmtBytes(used)} of ${fmtBytes(limit)} cache used` }
}

/**
 * Verified byte ranges ([start, end), from …/have) as fractions of the file, for the strip along
 * the seek bar. Clamped, sorted and merged; ranges thinner than `min` are widened to it so a
 * single piece stays visible. -> { spans: [[left, width]], fraction }
 */
export function haveSpans (ranges, length, min = 0.002) {
  const L = num(length)
  if (!L || !Array.isArray(ranges)) return { spans: [], fraction: 0 }
  const rs = ranges
    .filter(r => Array.isArray(r) && r.length === 2)
    .map(([a, b]) => [Math.max(0, num(a)), Math.min(L, num(b))])
    .filter(([a, b]) => b > a)
    .sort((x, y) => x[0] - y[0])
  const merged = []
  for (const r of rs) {
    const last = merged[merged.length - 1]
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1])
    else merged.push([...r])
  }
  const bytes = merged.reduce((s, [a, b]) => s + b - a, 0)
  const spans = merged.map(([a, b]) => {
    const left = a / L
    const width = Math.max(min, (b - a) / L)
    return [left, Math.min(width, 1 - left)]
  })
  return { spans, fraction: clamp(bytes / L) }
}

// "75% from cache, 25%": the two parts always add up to 100, and neither reads 0 or 100 when both happened.
function splitPct (share) {
  let n = Math.round(clamp(share) * 100)
  if (share > 0 && share < 1) n = Math.max(1, Math.min(99, n))
  return `${n}% from cache, ${100 - n}%`
}

/**
 * The quiet line under the player: where the bytes being played come from right now, and how much
 * of this file's reads came from the cache. s: the file's `serving` entry from the events stream (or
 * null if it was not read in the last 30 s); live: { peers, down, mote } of the torrent (as for fileWords); fs: fileState.
 * -> { source: 'disk' | 'peers' | 'waiting' | null, text, share: fraction from disk or null }
 */
export function servingLine (s, live = null, fs = null) {
  const kept = fs?.state === 'kept'
  const from = num(s?.fromDisk); const peersBytes = num(s?.fromPeers)
  const total = from + peersBytes
  const share = total > 0 ? from / total : null
  let source = null; let now = ''
  if (s?.waiting) {
    source = 'waiting'
    now = num(live?.peers) || live?.mote != null ? `waiting for data · ${peersText(num(live.peers), live.mote ?? null)}` : 'waiting for peers'
  } else if (s?.source === 'disk' || (!s && fs?.ready)) {
    source = 'disk'
    now = kept ? 'from the kept file' : 'from the cache'
  } else if (s?.source === 'peers') {
    source = 'peers'
    now = `${fromText(num(live?.peers), live?.mote ?? null)} at ${fmtSpeed(live?.down)}`
  }
  // a Mote giving pieces now: what came over the network may have come from it too (the bridge counts them as one)
  const net = live?.mote != null ? `from ${live.mote || 'your other Mote'} and peers` : 'from peers'
  const split = share == null || kept ? '' : `read ${splitPct(share)} ${net}`
  return { source, text: [now, split].filter(Boolean).join(' · '), share }
}

/**
 * Before forgetting a torrent: what it would delete. t: the /state torrent or null.
 * -> { confirm, kept: [{ idx, path, localPath, length }], cached }
 *   confirm: anything is on disk, so ask first; kept files then need "leave" or "delete".
 */
export function forgetPlan (t) {
  if (!t) return { confirm: false, kept: [], cached: 0 }
  const sum = torrentSummary(t)
  const kept = (t.files || []).map((f, idx) => ({ idx, path: f.path, localPath: f.localPath || null, length: num(f.length) }))
    .filter((f, i) => sum.files[i].state === 'kept')
  return { confirm: sum.cached > 0 || kept.length > 0, kept, cached: sum.cached }
}

/**
 * The cached-and-kept overview. state: /state; has(hash): the library knows it.
 * -> { usage, keepDir, rows, known, totals: { cached, kept } }
 *   a row's net: not a torrent (netitem.js), so /state is not enough to make a library item of it
 *   rows: torrents with something on disk or being fetched, most recently used first
 *   known: the other torrents the bridge remembers (magnet only), for adopting into the library
 */
export function overview (state, has = () => false) {
  const torrents = state?.torrents || []
  const rows = []; const known = []
  let cached = 0; let kept = 0
  for (const t of torrents) {
    const sum = torrentSummary(t)
    const row = { hash: t.infoHash, name: t.name || t.infoHash.slice(0, 12), magnet: t.net ? '' : t.magnet || '', inLibrary: !!has(t.infoHash), net: !!t.net, lastUsed: num(t.lastUsed), sum, t }
    cached += sum.cached; kept += sum.kept
    if (sum.cached > 0 || sum.keptFiles || sum.warming) rows.push(row)
    else if (!row.inLibrary && !row.net) known.push(row)
  }
  rows.sort((a, b) => b.lastUsed - a.lastUsed)
  return { usage: cacheUsage(state?.cache), keepDir: state?.keepDir || null, rows, known, totals: { cached, kept } }
}

/** Library fields for a torrent the bridge knows and the page does not. trackers: from the magnet. */
export function adoptEntry (t, trackers = []) {
  const files = (t.files || []).map(f => ({ p: f.path, l: num(f.length) }))
  return { n: t.name || '', size: files.reduce((s, f) => s + f.l, 0), files, tr: trackers }
}

/** A bridge refusal, in words for a toast. resolving: it was asked for the torrent's file details first; closed: why the bridge lets no torrent out (gate.js closedNow), or null. */
export const NO_DETAILS = 'The bridge could not get this torrent\'s file details. Try again when it has peers.'
export function bridgeError (status, text = '', { resolving = false, closed = null } = {}) {
  const t = bridgeMessage(text) // some routes answer { "error": "..." }: nobody is shown the braces
  if (resolving && closed && (status === 404 || status === 504 || (status === 409 && /stopped/.test(t)))) return closed.text
  if (resolving && (status === 404 || status === 504)) return NO_DETAILS
  if (resolving && status === 409 && /stopped/.test(t)) return 'Everything was stopped on the bridge page. Resume there, then try again.'
  if (/being read/.test(t)) return 'It is being played right now. Close the player, wait a moment and try again.'
  if (/cache limit/.test(t)) return 'That is larger than the cache limit. Keep it instead, or start the bridge with a bigger --cache-limit.'
  if (/--no-cache/.test(t)) return CONTROLS_TEXT.off
  if (/kept files/.test(t)) return 'This torrent has kept files. Choose whether they stay on disk.'
  if (status === 404) return 'The bridge does not know this torrent or file any more.'
  return t || `The bridge refused (${status}).`
}

/**
 * The bridge's /state answer, for a page that changed something while the answer was under way: it was asked for before
 * that, so the torrents changed meanwhile (hashes) stand as the page has them, there or not. Everything else is the
 * answer's: one change must not make the page miss a torrent the bridge has just got to know.
 */
export function mergeState (answer, current, changed) {
  if (!current || !changed.size) return answer
  const own = t => changed.has(t.infoHash)
  return { ...answer, torrents: [...(answer.torrents || []).filter(t => !own(t)), ...(current.torrents || []).filter(own)] }
}

/** The torrent page's footer: what happens to fetched data, for this mode. */
export function storageNote ({ bridge = false, cache = null } = {}) {
  if (!bridge) return 'Streamed data is held by this tab only and discarded when it closes. Only downloads are saved.'
  const c = controlsFor({ bridge, cache })
  if (c === 'off') return 'This bridge runs with --no-cache: fetched data is deleted when it exits.'
  return 'What is played or warmed stays in the bridge cache until the room is needed. Kept files stay until you delete them.'
}

/*
 * Trackers to give back to the bridge. A bridge before 0.7.3 dropped every stored tracker whose name
 * did not resolve at that moment (a start at login before the network), for good; the library here
 * may still hold them. For each torrent of this library that the bridge's /state lists, the trackers
 * the library holds and the bridge's stored magnet lacks, as one magnet for POST /t?trackers=1
 * (which adds them after the stored ones and loads nothing). At most once a torrent per visit
 * (`done`, the hashes already sent), at most `max` at a time. items: library entries { h, n, tr };
 * torrents: /state torrents { infoHash, original, magnet }. -> [{ hash, magnet }]
 */
export const RESTORE_MAX = 8
// POST /t?trackers=1 is there from this bridge version on.
export const RESTORE_SINCE = '0.7.3'
export const restoreSupported = v => !!parseVersion(v) && compareVersions(v, RESTORE_SINCE) >= 0

// When to ask the bridge's version again: not yet known to be new enough, at most once a minute;
// known, every 10 minutes (a self-update or another bridge on the same port changes it). A lost
// connection forgets the answer (the caller sets ok to false), so a bridge that comes back is asked.
export const RESTORE_ASK = { again: 60000, verify: 600000 }
export const restoreCheckDue = ({ ok, asked }, now) => now - asked >= (ok ? RESTORE_ASK.verify : RESTORE_ASK.again)
export function trackersToRestore (items, torrents, done, max = RESTORE_MAX) {
  const out = []
  const norm = t => String(t).replace(/\/+$/, '')
  const stored = new Map()
  for (const t of torrents || []) {
    // `original` (0.7.3) holds every stored tracker; `magnet` only the shareable ones
    const m = typeof t?.original === 'string' ? t.original : t?.magnet
    if (t && typeof t.infoHash === 'string' && typeof m === 'string') stored.set(t.infoHash, m)
  }
  for (const e of items || []) {
    if (out.length >= max) break
    if (!e || typeof e.h !== 'string' || done.has(e.h) || !stored.has(e.h)) continue
    if (sourceOf(e).net) continue // no torrent: it has no trackers
    const mine = libraryTrackers([], e.tr)
    if (!mine.length) continue
    const theirs = new Set((parseMagnet(stored.get(e.h))?.trackers || []).map(norm))
    const missing = mine.filter(t => !theirs.has(t))
    if (missing.length) out.push({ hash: e.h, magnet: sourceOf({ h: e.h, tr: missing }).magnet })
  }
  return out
}
