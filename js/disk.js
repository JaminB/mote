// Keep and warm from an item's own page and its tile, without playing it first: which files one press covers,
// how a set of files stands, what can be done to it, and the words for all of it. Pure, so it is unit-tested:
// plain data in, plain data out; the clock and everything the bridge said are passed in, and app.js draws.
//
// cache.js knows one file and one torrent; this knows an item, whose files may lie on several torrents, some of
// which the bridge has never heard of. What the user asked for and the bridge has not answered yet (`pending`)
// lies over what the bridge says, in memory only: a page closed before a torrent's file details arrive has
// started nothing.
import { fmtBytes, fmtSpeed, plural } from './format.js'
import { pct, keptPlace, STATE_LABEL, MARK_LABEL, NO_DETAILS } from './cache.js'
import { etaWords } from './downloads.js'
import { fromText } from './stages.js'

export const STALLED_AFTER = 120 // s with no peers and nothing arriving before "waiting for peers" turns amber

const num = x => (typeof x === 'number' && isFinite(x) && x > 0 ? x : 0)
const refKey = (h, i) => h + '|' + i
const fetches = s => s === 'warming' || s === 'keeping'

/* ------------------------------------------------------------- which files */

/** targetsOf's `held` for one file's state (cache.js fileState), or null. */
export const holdOf = fs => fs?.mode === 'keep' ? 2 : fs?.ready || fs?.mode === 'warm' ? 1 : 0

/**
 * The files an item's press covers: the version **play** would play, and the file **read** opens. item: a catalog film, show, album or book,
 * or a library entry (kind 'torrent'); season: only that season's episodes; length(h, i): a file's size;
 * held(h, i): how much of a hold the bridge has on that file (2 kept, 1 warm or whole, 0 nothing). Where a film comes in
 * several formats, the one it holds most of counts: a film kept in one format is kept.
 * -> [{ h, i, l, u }] (u: which episode or track it belongs to, so they can be counted) or null when a torrent
 * has no file list yet. A file that holds two episodes is listed once.
 */
export function targetsOf (item, kind, { season = null, length = () => 0, held = () => 0 } = {}) {
  const out = []; const seen = new Set()
  const add = (r, u) => {
    const k = refKey(r.h, r.i)
    if (seen.has(k)) return
    seen.add(k); out.push({ h: r.h, i: r.i, l: num(length(r.h, r.i)), u })
  }
  const version = vs => {
    let [v] = vs
    if (!v?.formats) return v?.parts || []
    const hold = x => Math.min(...x.parts.map(r => held(r.h, r.i)))
    for (const x of vs) if (x.formats === v.formats && hold(x) > hold(v)) v = x
    return v.parts
  }
  if (kind === 'torrent') {
    if (!item?.files?.length) return null
    // a list still being read holds only the media files: its gaps are no files (torrentRefs has all of them)
    return item.files.flatMap((f, i) => f ? [{ h: item.h, i, l: num(f.l), u: i }] : [])
  }
  if (kind === 'show') {
    item.seasons.filter(s => season == null || s.n === season).flatMap(s => s.episodes).forEach((ep, u) => version(ep.versions).forEach(r => add(r, u)))
  } else if (kind === 'album') item.tracks.forEach((t, u) => add(t.ref, u))
  else {
    version(item.versions).forEach(r => add(r, 0))
    if (kind === 'book') item.texts?.slice(0, 1).forEach(t => add(t.ref, 0)) // the file **read** opens goes with the recording
  }
  return out
}

/**
 * Every file of a torrent, or null while nobody has the whole list: a press then means the torrent (its hash), and
 * wholeRef stands for it. en: the library's entry, or another Mote's; a list still being read (partial) or shortened
 * (cut) is not taken for all of it. known: the bridge's files ({ length }), when it knows the torrent.
 */
export function torrentRefs (en, known) {
  if (en?.files && !en.partial && !en.cut) return targetsOf(en, 'torrent')
  return en ? targetsOf({ h: en.h, files: known?.map(f => ({ l: f.length })) }, 'torrent') : null
}
/**
 * One ref for a torrent without a whole file list, on what was asked for, so the ask is seen: all of it (i: ALL, which
 * stands before the exceptions made to it, see want), else one of the files.
 */
export function wholeRef (h, size, pending) {
  const asked = [...pending?.get(h)?.files || []].find(([, mode]) => mode !== 'stream')
  return [{ h, i: asked?.[0] ?? 0, l: num(size), u: 0 }]
}

/** paint(), or where that fails clear() and one word of why, not one a second: a tile without its corner, not a view that does not open. */
export function drawnOr (e, paint, clear, log) {
  try { paint(); e.failed = false } catch (err) {
    clear()
    if (!e.failed) log(err)
    e.failed = true
  }
  return !e.failed
}

/* ------------------------------------- what was asked and not answered yet */

// pending: Map<hash, { files: Map<index, mode>, at, resolving }>. Index ALL stands for every file of a torrent
// whose file list nobody has yet. resolving: the bridge is getting the file details; nothing is sent until then.
// queued: that request waits for others like it.
export const ALL = -1

/**
 * The user asked for a mode of these files of one torrent (indexes, or null for all of them). A later press takes
 * the place of an earlier one, file by file; "stream" while the file details are still coming only takes the ask
 * back, since nothing was started. Where all of the torrent was asked for, it stands as this file's exception.
 */
export function want (pending, hash, mode, idxs, at = 0) {
  const e = pending.get(hash) || { files: new Map(), at, resolving: false }
  if (idxs == null) e.files.clear()
  for (const i of idxs ?? [ALL]) {
    if (mode === 'stream' && e.resolving && (i === ALL || !e.files.has(ALL))) e.files.delete(i); else e.files.set(i, mode)
  }
  if (e.files.size) pending.set(hash, e); else pending.delete(hash)
}

/**
 * The next request for one torrent, or null when nothing is left to ask. files: the torrent's fileStates as the
 * bridge says them now. An ask for all files becomes one per file once the list is known; what is already as
 * asked is dropped without a request. -> { idx (null: the whole torrent), mode, files: [index] }
 */
export function nextPut (pending, hash, files) {
  const e = pending.get(hash)
  if (!e || !files?.length) return null
  if (e.files.has(ALL)) {
    const mode = e.files.get(ALL)
    e.files.delete(ALL)
    files.forEach((_, i) => { if (!e.files.has(i)) e.files.set(i, mode) })
  }
  for (const mode of new Set(e.files.values())) {
    const idxs = [...e.files].filter(([, m]) => m === mode).map(([i]) => i)
    const put = modePlan(idxs.map(i => ({ h: hash, i })), mode, () => files).puts[0]
    if (put) return { idx: put.idx, mode, files: put.idx == null ? idxs : [put.idx] }
    for (const i of idxs) e.files.delete(i)
  }
  pending.delete(hash)
  return null
}

/** The bridge did it: that ask is over, except where the user has asked for something else meanwhile. */
export function settle (pending, hash, put) {
  const e = pending.get(hash)
  if (!e) return
  for (const i of put.files) if (e.files.get(i) === put.mode) e.files.delete(i)
  if (!e.files.size) pending.delete(hash)
}

/**
 * A request for a mode that took too long: whether the bridge did it is not known, so its state is read before anything
 * is said or asked again. put: nextPut's; files: the torrent's fileStates read since, or null when the bridge does not
 * know it; read: that state could be read at all; tries: how often this torrent's requests took too long.
 * -> 'done' | 'again' (a mode is set, not added to, so the same request twice does no harm) | 'failed' | 'silent'
 */
export function afterTimeout (put, { files, read, tries }) {
  if (!read) return 'silent'
  if (files?.length && !modePlan(put.files.map(i => ({ h: '', i })), put.mode, () => files).puts.length) return 'done'
  return tries < 2 ? 'again' : 'failed'
}
export const LATE = {
  failed: 'The bridge did not answer in time. Try again in a moment.',
  silent: 'The bridge does not answer, so it is not known whether it did this. Look again in a moment.'
}

/** One message for a press that asked for `total` torrents, of which n ended for this reason (cache.js bridgeError's words). */
export function failWords (why, n, total) {
  if (total < 2) return why
  return why === NO_DETAILS ? `The bridge could not get the file details of ${n} of ${total} torrents. Try again when they have peers.` : `${n} of ${total} torrents: ${why}`
}

/**
 * The torrents whose file details are asked for, a few at a time: each holds one of the browser's six connections to the
 * bridge for as long as peers take, and playing, stopping and the page itself need the others. Presses take turns, the
 * newest first, and one with nothing under way may start one beside the two: a season nobody shares does not hold up the
 * film asked for after it. run(hash) -> Promise. drop(hash) -> 'running' (the caller ends it), 'waiting' (nothing was
 * sent) or null.
 */
export const DETAILS_AT_ONCE = 2
export function createAskQueue ({ run, max = DETAILS_AT_ONCE }) {
  const waiting = new Map() // hash -> its press, in the order asked
  const running = new Map()
  const turns = new Map() // press -> its last turn; one that had none is before all others
  let turn = 0
  function next () {
    let best = null
    for (const [hash, press] of waiting) {
      if (running.has(hash)) continue // stopped and asked again: once the first is over
      const mine = [...running.values()].filter(p => p === press).length
      if (running.size >= max && (mine || running.size > max)) continue
      const at = turns.get(press) ?? -press
      if (!best || mine < best.mine || (mine === best.mine && at < best.at)) best = { hash, press, mine, at }
    }
    return best
  }
  function pump () {
    for (let n = next(); n; n = next()) {
      const { hash, press } = n
      waiting.delete(hash); running.set(hash, press); turns.set(press, ++turn)
      Promise.resolve().then(() => run(hash)).catch(() => {}).finally(() => {
        running.delete(hash)
        if (!waiting.size && !running.size) turns.clear()
        pump()
      })
    }
  }
  return {
    /** press: a number that grows with each press, from 1. */
    add (hash, press = 1) { if (waiting.get(hash) !== press) waiting.delete(hash); waiting.set(hash, press); pump() },
    drop (hash) { const w = waiting.delete(hash); return running.has(hash) ? 'running' : w ? 'waiting' : null },
    running: hash => running.has(hash),
    get size () { return running.size + waiting.size }
  }
}

const askOf = (pending, h, i) => { const e = pending?.get(h); return e ? e.files.get(i) ?? e.files.get(ALL) ?? null : null }

/**
 * The requests that give these files a mode. torrentOf(hash): its fileStates, or null when the bridge does not
 * know it. -> { resolve: [hash], puts: [{ hash, idx }] } in the order given; idx null is the whole torrent, only
 * when every file of it is asked for and none is kept or being kept (setting a kept file to anything else moves
 * it). "stream" goes only to files being fetched, so a stop never touches what is already kept.
 */
export function modePlan (refs, mode, torrentOf) {
  const resolve = []; const puts = []
  const by = new Map()
  for (const r of refs) { if (!by.has(r.h)) by.set(r.h, []); by.get(r.h).push(r.i) }
  const needs = fs => mode === 'keep' ? fs.state !== 'kept' && fs.state !== 'keeping'
    : mode === 'warm' ? !fs.ready && !fetches(fs.state)
      : fetches(fs.state)
  for (const [hash, idxs] of by) {
    const files = torrentOf(hash)
    if (!files?.length) { resolve.push(hash); continue }
    const todo = idxs.filter(i => files[i] && needs(files[i]))
    if (!todo.length) continue
    const every = new Set(idxs)
    const whole = files.every((fs, i) => every.has(i) && fs.state !== 'kept' && (mode === 'stream' || fs.state !== 'keeping'))
    if (whole) puts.push({ hash, idx: null })
    else for (const idx of todo) puts.push({ hash, idx })
  }
  return { resolve, puts }
}

/** What the user asked of a file: the ask still under way, else the mode the bridge has. -> 'keep' | 'warm' | 'stream' */
export const askedMode = (pending, fs, h, i) => askOf(pending, h, i) || fs?.mode || 'stream'

/**
 * What "stop" may take back of these files, and what has to stay: two versions of a film in parts can share a file (one
 * format lacks that part), and one of them that is kept or warmed still needs it. versionsOf(ref): the versions of the
 * film or episode that file belongs to; modeOf(ref): askedMode; wholeOf(ref): all of it is on disk. A version whose
 * every file is among refs is being stopped itself. A finished part keeps its mode after a stop, so nobody can tell
 * whether its version is still wanted: a shared file is held back only by a press that stops something else. The next
 * press then stops it, and no stop ever does nothing. -> { stop: refs, stay: refs }
 */
export function stopPlan (refs, { versionsOf, modeOf, wholeOf }) {
  const these = new Set(refs.map(r => refKey(r.h, r.i)))
  const inHere = p => these.has(refKey(p.h, p.i))
  const needed = r => (versionsOf(r) || []).some(v => v.parts.some(p => p.h === r.h && p.i === r.i) &&
    !v.parts.every(inHere) && v.parts.every(p => modeOf(p) !== 'stream'))
  const going = r => !wholeOf(r) && modeOf(r) !== 'stream'
  const stay = refs.filter(r => going(r) && needed(r))
  const stop = refs.filter(r => !stay.includes(r))
  return stop.some(going) ? { stop, stay } : { stop: refs, stay: [] }
}

/* ------------------------------------------------------- how the set stands */

/**
 * When a torrent last had peers or got anything, per torrent: "waiting for peers" is a state of the last two
 * minutes, which no single message from the bridge says. see(hash, live, now ms) is called as messages come.
 */
export function createGrowth () {
  const m = new Map()
  return {
    see (hash, live, now) {
      const have = (live?.files || []).reduce((s, n) => s + num(n), 0)
      const was = m.get(hash)
      if (!was || was.have !== have || num(live?.peers) > 0 || live?.state !== 'live') m.set(hash, { have, at: now })
    },
    since: (hash, now) => m.has(hash) ? (now - m.get(hash).at) / 1000 : 0
  }
}

// One file with the user's unanswered ask laid over it.
function overlay (r, fs, ask) {
  const f = fs || { state: 'none', mode: 'stream', have: 0, length: r.l, ready: false, held: false, copying: false, localPath: null }
  const length = f.length || r.l
  if (!ask) return { ...f, length }
  if (ask === 'stream') return { ...f, length, state: fetches(f.state) ? (f.have > 0 ? 'partial' : 'none') : f.state }
  if (ask === 'keep') return { ...f, length, state: f.ready ? 'kept' : 'keeping' } // whole already: nothing to fetch, only to move
  return { ...f, length, state: f.ready || fetches(f.state) ? f.state : 'warming' }
}

// Why a file being fetched stands where it stands. The first that applies.
function statusOf (r, f, w) {
  const e = w.pending?.get(r.h)
  if (e?.resolving && askOf(w.pending, r.h, r.i)) return e.queued ? 'queued' : 'resolving'
  if (askOf(w.pending, r.h, r.i)) return 'starting'
  const live = w.liveOf(r.h)
  if (live?.state === 'error') return 'error'
  if (f.held) return 'paused'
  if (w.stopped) return 'stopped' // the bridge lets no torrent out: that is no want of peers
  const row = w.rows.get(refKey(r.h, r.i))
  if (row) { if (row.status !== 'fetching') return row.status } else if (w.dl?.starved) return 'waiting' // the bridge lists 50 files a torrent
  if (live?.state === 'checking') return 'checking'
  if (live?.state !== 'live') return 'starting'
  if (num(live.peers) > 0 || num(live.down) > 0) return 'fetching'
  return w.since(r.h) >= STALLED_AFTER ? 'stalled' : 'peers'
}
// What a set says when its files differ: something arriving first, then what will go on by itself, then what needs
// the user. A torrent in error beside one still fetching is said once the other is done.
const ORDER = ['fetching', 'checking', 'starting', 'resolving', 'queued', 'waiting', 'stopped', 'error', 'peers', 'stalled', 'paused']

// The bridge's list by file, made once per list: a grid asks about many sets of the same one.
const rowsBy = new WeakMap()
function rowsOf (dl) {
  if (dl && rowsBy.has(dl)) return rowsBy.get(dl)
  const rows = new Map()
  for (const it of dl?.items || []) for (const f of it.files) rows.set(refKey(it.infoHash, f.index), f)
  if (dl) rowsBy.set(dl, rows)
  return rows
}

/**
 * How a set of files stands. refs: targetsOf's; fileOf(h, i): fileState or null (the bridge does not know it);
 * liveOf(h): its events-stream entry or null; dl: checkSnapshot's list or null; stopped: the bridge lets no torrent out; pending: the asks above;
 * since(h): seconds without peers or growth; now: ms.
 * -> { state, mode, status, waited, files, units, done, wanted, open, size, have, need, left, fraction, eta, down, live, hashes, place }
 *   state: 'none' | 'partial' | 'fetching' | 'cached' | 'kept' | 'mixed' (some whole, some not) | 'unknown' (the bridge
 *     knows none of it); mode: 'keep' | 'warm' | null; status: ORDER's words or null; waited: s of file details
 *   units / done / wanted: episodes or tracks in all, whole on disk, being fetched; open: files neither whole nor being fetched
 *   need: bytes missing of everything; left: of what is being fetched; rest: the size of the units not kept;
 *   cacheable: the bytes that would lie in the cache; longest: the length of the longest file not whole yet; resume: the paused or errored files; place: keptPlace's words while a kept file has no place yet
 */
export function setState (refs, { fileOf, liveOf = () => null, stopped = false, dl = null, pending = null, since = () => 0, now = 0 }) {
  const rows = rowsOf(dl)
  const w = { liveOf, dl, stopped, pending, since, rows }
  const units = new Map()
  const t = { size: 0, have: 0, left: 0, open: 0, ready: 0, kept: 0, known: 0, cacheable: 0, longest: 0 }
  const going = []
  let place = ''
  for (const r of refs) {
    const raw = fileOf(r.h, r.i)
    const f = overlay(r, raw, askOf(pending, r.h, r.i))
    const have = f.ready ? f.length : Math.min(f.have, f.length || f.have)
    const whole = f.ready && !fetches(f.state)
    if (raw) t.known++
    t.size += f.length; t.have += have
    if (f.state === 'kept') { t.kept++; if (f.copying || !f.localPath) place ||= keptPlace(f) } else t.cacheable += f.length
    if (!whole) t.longest = Math.max(t.longest, f.length)
    if (whole) t.ready++
    else if (fetches(f.state)) { going.push({ r, f, status: statusOf(r, f, w) }); t.left += f.length - have } else t.open++
    const u = units.get(r.u) || { whole: true, going: false, kept: true, rest: 0 }
    units.set(r.u, u)
    if (!whole) u.whole = false
    if (fetches(f.state)) u.going = true
    if (f.state !== 'kept') { u.kept = false; u.rest += f.length }
  }
  const n = refs.length
  const state = going.length ? 'fetching'
    : n && t.kept === n ? 'kept'
      : n && t.ready === n ? 'cached'
        : t.ready ? 'mixed'
          : t.have > 0 ? 'partial'
            : t.known ? 'none' : 'unknown'
  const status = ORDER.find(s => going.some(g => g.status === s)) || null
  const hashes = [...new Set(refs.map(r => r.h))]
  const us = [...units.values()]
  const { eta, down } = speedOf(going, rows, liveOf, t.left)
  const mode = !going.length ? null : going.some(g => g.f.state === 'keeping') ? 'keep' : 'warm'
  return {
    state, mode, status, eta, down, hashes, place,
    keptAny: t.kept > 0,
    waited: status === 'resolving' ? resolvedFor(going, dl, pending, now) : 0,
    files: n,
    units: us.length,
    done: us.filter(u => u.whole).length,
    wanted: us.filter(u => u.going).length,
    keptUnits: us.filter(u => u.kept).length,
    rest: us.reduce((s, u) => s + u.rest, 0),
    open: t.open,
    size: t.size,
    have: t.have,
    need: t.size - t.have,
    left: t.left,
    cacheable: t.cacheable,
    longest: t.longest,
    fraction: t.size ? t.have / t.size : 0,
    resume: going.filter(g => g.status === status && (status === 'paused' || status === 'error')).map(g => ({ h: g.r.h, i: g.r.i }))
  }
}

// The bridge's own estimate for one file; for several, what is left over what arrives.
function speedOf (going, rows, liveOf, left) {
  const listed = going.map(g => rows.get(refKey(g.r.h, g.r.i))).filter(Boolean)
  if (going.length === 1 && listed.length === 1) return { eta: listed[0].eta, down: listed[0].down }
  // more files than the bridge lists of a torrent: its own rate, which is theirs too
  const down = listed.length === going.length
    ? listed.reduce((s, f) => s + f.down, 0)
    : [...new Set(going.map(g => g.r.h))].reduce((s, h) => s + num(liveOf(h)?.down), 0)
  return { eta: down > 0 ? left / down : null, down }
}
function resolvedFor (going, dl, pending, now) {
  const h = going.find(g => g.status === 'resolving').r.h
  const said = dl?.items.find(it => it.infoHash === h && it.state === 'resolving')
  return Math.floor(said ? said.since : Math.max(0, now - pending.get(h).at) / 1000)
}

/* -------------------------------------------------- does it fit, what to do */

const limitText = n => fmtBytes(n).replace('.0 ', ' ') // "20 GB", as the user set it

// What the cache could clear for a set of these torrents (hashes), as the bridge does it (cache.rs `evict_pinned`,
// store/mod.rs `cached_of`): whole torrents, not one that is checked, read, copied or still being warmed or kept (but for
// what is warmed for another Mote alone); a file in the keep folder is not in the cache. null: not known.
function evictableOf (torrents, hashes, reading) {
  if (!Array.isArray(torrents)) return null
  const pinned = f => f.copying || (f.mode === 'warm' && !f.complete && !f.asked) || (f.mode === 'keep' && !f.localPath)
  let sum = 0
  for (const t of torrents) {
    const files = t.files || []
    if (hashes.includes(t.infoHash) || t.state === 'checking' || files.some(pinned) || reading(t.infoHash)) continue
    for (const f of files) if (!f.localPath) sum += num(f.have)
  }
  return sum
}

const isRoom = x => typeof x === 'number' && isFinite(x) && x >= 0

/**
 * The room there is, from `/state`: what `fits` takes. `cache.free`, `keepFree` and `keepSameVolume` are missing before
 * bridge 0.9.1 and null while the bridge does not know them; both are null here, as is anything that is no such value.
 * hashes: the set's own torrents; reading(hash): whether something reads that torrent now. evictable: see below.
 */
export function roomOf (state, { hashes = [], reading = () => false } = {}) {
  const { limit = null, used = 0, free } = state?.cache || {}
  const known = x => isRoom(x) ? x : null
  const same = state?.keepSameVolume
  return { limit, used, evictable: evictableOf(state?.torrents, hashes, reading), cacheFree: known(free), keepFree: known(state?.keepFree), sameVolume: typeof same === 'boolean' ? same : null }
}

const sameSize = (a, b) => fmtBytes(a) === fmtBytes(b)
const needWords = (need, free) => sameSize(need, free) ? `needs slightly more than the ${fmtBytes(free)} free` : `needs ${fmtBytes(need)} · ${fmtBytes(free)} free`

/**
 * Whether warm and keep can work. room: roomOf's. { limit, used } of the cache; cacheFree, keepFree (bytes free on
 * their disks) and sameVolume (a kept file is the cached one moved, so it takes no second copy) are null when the bridge
 * does not say: unknown is never a refusal.
 * The page checks the set because the bridge checks each request: a season sent file by file would pass, then
 * push out its own first episodes. -> { warm: { ok, why, evicts, over: larger than the whole cache }, keep: { ok, why, disk }, copy: { ok, why, disk } }
 * Both may use what the cache clears for them (evictable at most). A keep goes through the cache too, but each file
 * leaves it once whole: only what the longest one pushes out is sure to go.
 * copy: the keep disk alone, for what is on its way into the cache already: on the cache's volume it takes no more.
 */
export function fits (st, { limit = null, used = 0, evictable = null, cacheFree = null, keepFree = null, sameVolume = null } = {}) {
  const warm = { ok: true, why: '', evicts: 0 }
  const keep = { ok: true, why: '', disk: '' }
  const free = isRoom
  // others: what the cache holds beside this set
  const others = Math.max(0, num(used) - (st.cacheable - st.need))
  const clears = n => limit == null ? 0 : Math.max(0, Math.min(evictable ?? others, others, n - limit))
  if (limit != null) {
    if (st.cacheable > limit) Object.assign(warm, { ok: false, over: true, why: `larger than the ${limitText(limit)} cache` })
    else warm.evicts = clears(num(used) + st.need)
  }
  if (warm.ok && free(cacheFree) && st.need - warm.evicts > cacheFree) Object.assign(warm, { ok: false, why: needWords(st.need, cacheFree) })
  // fetched into the cache first; on another disk the whole file is then copied
  const second = sameVolume === false
  const evicts = clears(others + (st.longest ?? st.cacheable))
  const short = (n, x, disk) => ({ ok: false, why: needWords(n, x), disk: `${sameSize(n, x) ? 'not quite enough' : fmtBytes(x)} free on the ${disk} disk` })
  if (free(cacheFree) && st.need - evicts > cacheFree) Object.assign(keep, short(st.need, cacheFree, 'cache'))
  const n = second ? st.cacheable : st.need
  const small = free(keepFree) && n - (second ? 0 : evicts) > keepFree ? short(n, keepFree, 'keep') : null
  if (keep.ok && small) Object.assign(keep, small)
  return { warm, keep, copy: (second && small) || { ok: true, why: '', disk: '' } }
}
const ANY = { warm: { ok: true, why: '', evicts: 0 }, keep: { ok: true, why: '', disk: '' }, copy: { ok: true, why: '', disk: '' } }
// Whether a keep pressed now can work: all of it has to fit, but of a set all of which is being warmed only the copy.
const keepFit = (st, fit) => st.state === 'fetching' && !st.open ? fit.copy : fit.keep

// What a press can do now, in display order, at most two: { id, mode, label }.
const LABEL = { warm: 'warm', keep: 'keep', stopWarm: 'stop warming', stopKeep: 'stop keeping', resume: 'resume', retry: 'try again' }
const act = (id, mode = null) => ({ id, mode, label: LABEL[id] })
function actsOf (st) {
  if (st.state === 'kept') return []
  if (st.state === 'cached') return [act('keep', 'keep')]
  if (st.state !== 'fetching') return [act('warm', 'warm'), act('keep', 'keep')]
  const stop = st.mode === 'keep' ? act('stopKeep', 'stream') : act('stopWarm', 'stream')
  if (st.status === 'error') return [act('retry'), stop]
  if (st.status === 'paused') return [act('resume'), stop]
  // some of it is being kept and some was never asked for: keep takes the rest along
  return st.mode === 'warm' || st.open ? [act('keep', 'keep'), stop] : [stop]
}

/* ------------------------------------------------------------------- words */

const join = xs => xs.filter(Boolean).join(' · ')
// "5.9 of 14.8 GB", "760 MB of 4.2 GB": the unit once when both have it
function ofBytes (have, size) {
  const [a, b] = [fmtBytes(have), fmtBytes(size)]
  return (a.split(' ')[1] === b.split(' ')[1] ? a.split(' ')[0] : a) + ' of ' + b
}
const sizeText = n => n > 0 ? fmtBytes(n) : 'size not known yet'
const AMBER = new Set(['error', 'stalled'])

// what stands in the way of a fetch, or how long and from whom
function progressWords (st, live, noun) {
  switch (st.status) {
    case 'waiting': return 'waiting for the stream'
    case 'paused': return 'paused'
    case 'stopped': return 'starts when torrents go on'
    case 'checking': return 'checking data on disk'
    case 'starting': return 'starting'
    case 'peers':
    case 'stalled': return 'waiting for peers'
  }
  const pace = etaWords(st.down > 0 ? st.eta : null) || (st.down > 0 ? fmtSpeed(st.down) : '')
  // a season's peers are a sum over torrents that says nothing; that one of your own Motes gives it does
  const from = live && (live.mote != null || (!noun && live.peers > 0)) ? fromText(live.peers, live.mote ?? null) : ''
  return join([pace, from])
}

/**
 * The line on an item's page. live: { peers, mote } of its torrent (stages.js words) or null; version: "1080p" when the item has
 * several; noun: 'episode' or 'track' when the set is counted; origin: the Mote that has it when this library does not; elsewhere: how many of the set
 * only another Mote has, which a press would add here.
 * parts: the sizes of what it is made of, in words; without: what it does without peers (a book that is read opens).
 * -> { label, cls, words, warn, fraction (null: no bar), links: [{ id, mode, label }] }
 * A link that cannot work is left out and the words say why; nothing is ever drawn disabled.
 */
export function lineWords (st, fit = ANY, live = null, { version = '', noun = '', origin = '', elsewhere = 0, parts = '', without = '' } = {}) {
  const free = without || 'plays without peers'
  const count = noun && plural(st.units, noun)
  const adds = noun && elsewhere > 0 && `${elsewhere} not in this library`
  const k = keepFit(st, fit)
  // while it is warmed: no keep where its disk cannot take the copy, and the words end with why
  const acts = actsOf(st)
  const no = st.state === 'fetching' && !k.ok && acts.some(a => a.id === 'keep')
  const line = (label, cls, words, more = {}) => ({ label, cls, words: no ? join([words, k.disk]) : words, warn: false, fraction: null, links: no ? acts.filter(a => a.id !== 'keep') : acts, ...more })
  if (st.state === 'fetching') {
    const label = STATE_LABEL[st.mode === 'keep' ? 'keeping' : 'warming']
    const cls = st.mode === 'keep' ? 'keeping' : 'warming'
    if (st.status === 'resolving') return line(label, cls, `getting file details · ${st.waited} s`)
    if (st.status === 'queued') return line(label, cls, 'waiting its turn')
    if (st.status === 'error') return line(label, cls, `stopped by an error · ${pct(st.fraction)} is on disk`, { warn: true, fraction: st.fraction })
    if (st.status === 'starting' && !st.have) return line(label, cls, 'starting', { fraction: 0 })
    const amount = `${pct(st.fraction)} of ${fmtBytes(st.size)}`
    // a set of which only some was asked for: how many are on their way; the time left is theirs, not the set's
    const how = !noun ? amount : st.open ? `${st.wanted} of ${count}` : `${st.done} of ${count} · ${amount}`
    return line(label, cls, join([how, progressWords(st, live, noun)]), { warn: AMBER.has(st.status), fraction: st.fraction })
  }
  if (st.state === 'kept') {
    const words = join([count, parts || fmtBytes(st.size), parts ? free : st.place || free])
    return line('kept', 'kept', words, { links: [{ id: 'files', mode: null, label: 'files' }] })
  }
  if (st.state === 'cached') {
    return line('cached', 'cached', join([count, parts, free, k.ok ? 'cleared when room is needed' : k.disk]), { links: k.ok ? actsOf(st) : [] })
  }
  const links = actsOf(st).filter(a => fit[a.id].ok)
  // both missing for the cache disk's sake: said once
  const why = fit.keep.ok ? fit.warm.why : join([fit.warm.over && fit.warm.why, fit.keep.disk])
  if (st.state === 'mixed' || st.state === 'partial') {
    const label = st.keptAny ? 'partly kept' : STATE_LABEL.partial
    const amount = noun && st.state === 'mixed'
      ? join([`${st.done} of ${count}`, ofBytes(st.have, st.size)])
      : join([pct(st.fraction), ofBytes(st.have, st.size)])
    return line(label, st.keptAny ? 'kept' : 'partial', join([amount, adds, why]), { links })
  }
  if (origin) return line('on ' + origin, 'remote', join([count, version, sizeText(st.size), why || 'not in this library']), { links })
  return line(STATE_LABEL.none, 'none', join([count, version, sizeText(st.size), adds, why]), { links })
}

/**
 * A row's own word: 'kept', 'cached', a bare percent, or nothing. Under a line that already speaks for the set a file
 * still queued says nothing; a row on its own (alone) says that it was asked for, and what is there of it.
 */
export function rowWord (st, { alone = false } = {}) {
  if (st.state === 'kept' || st.state === 'cached') return { text: STATE_LABEL[st.state], cls: st.state }
  if (alone && partly(st)) return { text: MARK_LABEL.partial, cls: '' }
  if (st.state === 'fetching' && (alone || st.have > 0)) return { text: pct(st.fraction), cls: AMBER.has(st.status) ? 'stuck' : 'keeping' }
  return { text: '', cls: '' }
}

/**
 * Where focus goes when the line's links are made again. at: the link that had it (-1: none); count: the links there
 * are now; held: the place it had when the last link went, with onLine whether focus is still on the line.
 * -> { to: a link's place | 'line' | null (leave it), held }
 */
export function focusAfter ({ at = -1, count = 0, held = -1, onLine = false } = {}) {
  const was = at >= 0 ? at : onLine ? held : -1
  if (was < 0) return { to: null, held: -1 }
  if (count) return { to: Math.min(was, count - 1), held: -1 }
  return { to: at >= 0 ? 'line' : null, held: was }
}

/** What a screen reader is told once, at the press and at the finish; '' for a press that says nothing. closed: the bridge lets no torrent out; known: it has the file details. */
export function pressWords (mode, name, size, { stay = 0, closed = false, known = true } = {}) {
  if (mode === 'stream' && stay) return `Stopped fetching ${name}, but not ${plural(stay, 'file')} that another version needs.`
  if (mode === 'stream') return `Stopped fetching ${name}. What is on disk stays cached.`
  return `${mode === 'keep' ? 'Keeping' : 'Warming'} ${name}${size > 0 ? ', ' + fmtBytes(size) : ''}${!closed ? '' : known ? '. It starts when torrents go on.' : '. Torrents are stopped, so its file details may not come.'}`
}
/** Said when a set that was being fetched became whole. */
export const finishWords = (was, st, name) => was === 'fetching' && st.state === 'kept' ? `${name} is kept`
  : was === 'fetching' && st.state === 'cached' ? `${name} is cached` : ''

/**
 * The header's word for what is being fetched: torrents with a warm or keep file (a peek or a stream being
 * watched is no choice of the user's to follow). What is arriving goes before what waits, that before what is paused.
 */
export function fetchingWord (dl) {
  const n = { fetching: 0, waiting: 0, paused: 0 }
  for (const it of dl?.items || []) {
    const s = it.files.filter(f => f.why === 'warm' || f.why === 'keep').map(f => f.status)
    const k = ['fetching', 'waiting', 'paused'].find(k => s.includes(k))
    if (k) n[k]++
  }
  return n.fetching ? 'fetching ' + n.fetching : n.waiting ? n.waiting + ' waiting' : n.paused ? n.paused + ' paused' : ''
}

/* ------------------------------------------- a tile's corner and its choice */

// "part cached" is said from a tenth on. Less is what a look inside the file, a hot start or a few watched seconds
// leave behind: nothing the user put there, and it would stand on nearly every tile.
const PART_SAID = 0.1
const partly = st => (st.state === 'partial' || st.state === 'mixed') && st.fraction >= PART_SAID

/**
 * The corner of a tile or row. noun as for lineWords. -> { cls, text, percent (null: no hairline), said, button }
 * said: its accessible name after the item's; button false only when all is kept: there is nothing left to choose.
 * cls 'idle': nothing to say at rest. A show or an album some of which is on disk is idle too: that is every show being
 * watched, and the choice's header says how much of it there is.
 */
export function cornerWords (st, { noun = '' } = {}) {
  const at = (cls, text, said, percent = null) => ({ cls, text, percent, said, button: st.state !== 'kept' })
  switch (st.state) {
    case 'kept': return at('kept', 'kept', 'kept')
    case 'cached': return at('cached', 'cached', 'cached')
    case 'mixed':
    case 'partial': return !noun && partly(st) ? at('part', MARK_LABEL.partial, MARK_LABEL.partial) : at('idle', '', 'warm or keep')
    case 'none':
    case 'unknown': return at('idle', '', 'warm or keep')
  }
  const verb = STATE_LABEL[st.mode === 'keep' ? 'keeping' : 'warming']
  if (st.status === 'resolving') return at('wait', '', verb + ', getting file details')
  if (st.status === 'queued') return at('wait', '', verb + ', waiting its turn')
  const text = noun ? `${st.done} of ${st.units}` : pct(st.fraction)
  const why = { waiting: 'waiting for the stream', paused: 'paused', stalled: 'waiting for peers', error: 'stopped by an error' }[st.status]
  const cls = AMBER.has(st.status) ? 'stuck' : why ? 'wait' : 'going'
  return at(cls, text, [verb, noun ? text + ' ' + noun + 's' : text, why].filter(Boolean).join(', '), Math.floor(st.fraction * 100))
}

/**
 * The choice's second header line. nobody: its stream health says nobody has it; scope: "season 2"; elsewhere as for
 * lineWords.
 */
export function headWords (st, { version = '', noun = '', origin = '', nobody = false, scope = '', elsewhere = 0 } = {}) {
  if (st.state === 'fetching') {
    const verb = STATE_LABEL[st.mode === 'keep' ? 'keeping' : 'warming']
    const l = lineWords(st, ANY, null, { noun })
    return join([verb, l.words])
  }
  const count = noun && plural(st.units, noun)
  if (st.state === 'cached') return join(['cached', scope, count, fmtBytes(st.size), 'plays without peers'])
  return join([scope, count, version, sizeText(st.size), noun && st.keptUnits > 0 && `${st.keptUnits} kept`,
    origin ? `on ${origin}, not in this library` : noun && elsewhere > 0 && `${elsewhere} not in this library`, nobody && 'nobody is sharing it'])
}

/**
 * The lines of the choice: at most two, never one that moves or deletes a file (those are on the files page).
 * remote: only another Mote has it. -> [{ id, mode, label, detail, disabled }]
 */
export function choices (st, fit = ANY, { noun = '', remote = false } = {}) {
  const rest = noun && st.keptUnits > 0 && st.keptUnits < st.units ? `the other ${st.units - st.keptUnits} · ${fmtBytes(st.rest)}` : ''
  const first = remote ? 'adds it here' : st.state === 'unknown' && !st.size ? 'gets its file details first' : ''
  const detail = {
    warm: () => fit.warm.evicts > 0 ? join([rest || first, `clears ${fmtBytes(fit.warm.evicts)} of older cached files`])
      : rest ? rest + ' · into the cache' : first ? first + ' · into the cache' : 'into the cache · plays without waiting',
    keep: () => st.state === 'cached' ? 'on disk until you delete it · no download'
      : rest ? rest + ' · on disk' : join([first, 'on disk until you delete it']),
    stopWarm: () => 'what is on disk stays cached',
    stopKeep: () => 'what is on disk stays cached',
    resume: () => 'paused: fetch it again',
    retry: () => 'start it again'
  }
  return actsOf(st).map(a => {
    const f = a.id === 'keep' ? keepFit(st, fit) : fit[a.id] // none for a stop, resume or try again
    const no = !!f && !f.ok
    return { ...a, detail: no ? f.why : detail[a.id](), disabled: no }
  })
}

/* ------------------------------------------------- how the choice is opened */

/**
 * The lines of a choice that is open. All of it became kept meanwhile: it stays and says so, since a press on its way
 * to "stop keeping" would else land on the tile under it.
 */
export const openLines = list => list.length ? list : [{ id: 'kept', label: 'kept', detail: 'on disk until you delete it', disabled: true }]
export const SETTLE = 500 // ms after its lines changed by themselves in which a press on them does nothing: it was meant for the old ones

/** Whether the glyph (a box) covers a line of the title drawn in the picture. lines: the boxes of its text, a little taller than its lines; foot: where the title is cut off */
export const covers = (box, lines, foot = Infinity) => box.right > box.left &&
  lines.some(l => (l.top + l.bottom) / 2 < foot && l.right > box.left && l.left < box.right && l.bottom > box.top && l.top < box.bottom)

export const HOLD = { ms: 500, slop: 10 } // a long press: this long, moving less than this many px

/** Whether a finger down for ms, moved by dx, dy, is a long press. */
export const longPress = ({ ms = 0, dx = 0, dy = 0 } = {}) => ms >= HOLD.ms && Math.hypot(dx, dy) < HOLD.slop

export const SHEET_MAX = 760 // px: up to this width the choice is a sheet at the foot of the screen (style.css)
export const isSheet = w => w <= SHEET_MAX
const EDGE = 8

/**
 * Where the choice goes. anchor: { left, top, right, bottom } of what opened it, in the window; size: { w, h } of the
 * choice; view: { w, h, top, bottom }, the window and what the header and the dock cover of it.
 * -> { sheet } or { sheet: false, left, top }: under the anchor, starting where it starts; to the left and above it
 * where it would leave the room there is.
 */
export function menuPlace (anchor, size, view) {
  if (isSheet(view.w)) return { sheet: true, left: 0, top: 0 }
  const [lo, hi] = [(view.top || 0) + EDGE, view.h - (view.bottom || 0) - EDGE]
  let left = anchor.left
  if (left + size.w > view.w - EDGE) left = anchor.right - size.w
  let top = anchor.bottom + 2
  if (top + size.h > hi && anchor.top - 2 - size.h >= lo) top = anchor.top - 2 - size.h
  return { sheet: false, left: Math.max(EDGE, Math.min(left, view.w - EDGE - size.w)), top: Math.max(lo, Math.min(top, hi - size.h)) }
}
