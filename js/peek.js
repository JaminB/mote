// Reading a few bytes from inside a torrent's files as soon as it is in the library, so tiles, albums,
// audiobooks and films get their real pictures and tags without anyone opening them. The decisions
// live here (what to read, in what order, how much, when to give up); app.js only carries them out.
// The readers themselves are tags.js, mp4.js and mkv.js.
import { cleanMarks } from './mp4.js'
import { imageType } from './imagesize.js'
import { TAG_KEYS, readerFor } from './tags.js'
import { artworkFor } from './naming.js'
export { imageType }

const MiB = 1 << 20
export const LIMITS = {
  fileBytes: 6 * MiB, // requested from one file: a 4 MiB cover plus headers, never a whole film
  torrentBytes: 24 * MiB, // moved for one torrent in one pass (whole pieces, see pieceCost)
  visitBytes: 256 * MiB, // moved by every automatic read in one visit of the page
  torrentsPerVisit: 24, // torrents read automatically in one visit
  filesInPage: 8, // media files read per torrent, per pass, without the bridge
  filesBridge: 3, // with it: each read keeps the bridge fetching that file for 30 s (API.md)
  filesOpen: 60, // the torrent the user has open: what opening it always read
  sidecars: 4, // cover.jpg-style pictures per torrent
  cards: 20, // Calibre's metadata.opf files per torrent, per pass: each is a few KB
  metadataMs: 60000, // a torrent with no peers by then is tried again next visit
  readMs: 20000, // one read
  concurrencyInPage: 2,
  concurrencyBridge: 1
}

/** A read refused because it would pass a cap. scope: 'file' | 'torrent' | 'visit'. */
export class PeekLimit extends Error {
  constructor (scope, want, left) { super(`peek ${scope} limit: ${want} bytes wanted, ${left} left`); this.name = 'PeekLimit'; this.scope = scope }
}

/**
 * A byte meter. charge(n) takes n from this meter and every parent, or throws PeekLimit (taking
 * nothing) when any of them has less left. add(n) records what moved anyway (a frame grab is
 * measured afterwards). child(limit, scope) makes a nested one.
 */
export function meter (limit, scope = 'visit', parent = null) {
  let spent = 0
  const m = {
    scope,
    get spent () { return spent },
    left: () => Math.min(limit - spent, parent ? parent.left() : Infinity),
    check (n) {
      if (n > limit - spent) throw new PeekLimit(scope, n, Math.max(0, limit - spent))
      parent?.check(n)
    },
    charge (n) { m.check(n); m.add(n) },
    add (n) { spent += n; parent?.add(n) },
    child: (l, s) => meter(l, s, m)
  }
  return m
}

/**
 * Bytes the transport moves to deliver file bytes [start, end] (inclusive): whole pieces, except
 * those in `seen` (already fetched for this torrent). offset: the file's start in the torrent;
 * pieceLength 0/unknown: the bytes asked for. -> { cost, pieces: [piece indexes charged] }
 */
export function pieceCost (offset, start, end, pieceLength, seen = null) {
  if (end < start) return { cost: 0, pieces: [] }
  if (!(pieceLength > 0)) return { cost: end - start + 1, pieces: [] }
  const pieces = []
  for (let p = Math.floor((offset + start) / pieceLength); p <= Math.floor((offset + end) / pieceLength); p++) if (!seen?.has(p)) pieces.push(p)
  return { cost: pieces.length * pieceLength, pieces }
}

/**
 * read(start, length) for one file that refuses before any byte moves: the file's own asks are
 * capped at fileLimit, the transfer (pieceCost) is charged to the torrent's meter (and through it
 * the visit's). raw(start, length) reads. file: { length, offset? }; t: { meter, pieceLength?, seen? }.
 */
export function metered (raw, file, t, fileLimit = LIMITS.fileBytes) {
  let asked = 0
  const read = async (start, length) => {
    const want = Math.max(0, Math.min(length, file.length - start))
    if (!want) return new Uint8Array(0)
    if (want > fileLimit - asked) throw new PeekLimit('file', want, fileLimit - asked)
    const { cost, pieces } = pieceCost(file.offset || 0, start, start + want - 1, t.pieceLength, t.seen)
    t.meter.charge(cost)
    for (const p of pieces) t.seen?.add(p)
    asked += want
    return raw(start, want)
  }
  read.asked = () => asked
  return read
}

const isMedia = f => (f?.m?.kind === 'audio' || f?.m?.kind === 'video') && !f.m.sample
const isText = f => f?.m?.type === 'ebook'
const isCard = f => /(?:^|\/)metadata\.opf$/i.test(f?.p || '') && f.l > 0 && f.l <= 256 << 10
const learnedTags = x => TAG_KEYS.some(k => x?.[k] != null && x[k] !== '')

const MARKED = /\.m4[ab]$/i // may hold chapter marks

/**
 * Does this file still want its insides read? tg 2: read by this reader, whatever it found. tg 1 (the
 * old reader, which also marked m4b / Ogg it could not read and reads cut short by slow peers): only
 * when it taught nothing and gave no picture, so it is read once more.
 */
export function needsPeek (f) {
  if (isText(f)) return /\.epub$/i.test(f.p) && !f.x?.tg && f.l > 0 // the one kind of book Mote can look into (peekbook.js)
  if (!isMedia(f) || !readerFor(f.p)) return false
  const tg = f.x?.tg
  // tg 3: an m4b read since chapter marks are; one read before that (2) is read once more for them
  if (tg === 3) return false
  if (tg === 2) return MARKED.test(f.p) && f.m.type === 'chapter'
  if (tg) return !f.th && !learnedTags(f.x)
  return true
}

/** Is there anything to read in this torrent? An entry without a file list needs its metadata first. */
export const wantsPeek = e => !!e && !e.net && (!Array.isArray(e.files) || e.files.some(needsPeek) || (e.files.every(Boolean) && e.files.some(f => isCard(f) && cardFor(e.files, f).length > 0)))

// The files a metadata.opf speaks of: of one book only, in one language as far as known, and those nothing was read of. What an EPUB says itself goes before it.
function cardFor (files, c) {
  const beside = files.flatMap((f, k) => isText(f) && dirOf(f.p) === dirOf(c.p) ? [k] : [])
  const one = of => new Set(beside.map(of).filter(Boolean)).size
  return one(k => files[k].m.bookId) === 1 && one(k => files[k].m.lang) <= 1 ? beside.filter(k => !files[k].x?.tg) : []
}
const dirOf = p => p.slice(0, Math.max(0, p.lastIndexOf('/')))
const natural = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })

/**
 * May a cover read from a file (its tags, an attachment, a poster.jpg beside it) take this file's place for a
 * picture? Yes when it has none, or only a frame captured while it played (or one of unknown origin); never over
 * a cover it already has.
 */
export const takesCover = (hasPicture, isCover) => !hasPicture || !isCover

const stem = p => p.slice(p.lastIndexOf('/') + 1).replace(/\.[^.]*$/, '').toLowerCase()
/**
 * Is a picture beside the media (art: { i, dir } of planTorrent's art) this file's own cover? Audio: the folder's
 * album or book. Video: only when the picture is named after the file, or the folder holds one film or one show's
 * episodes; a box set's picture beside several films is no film's cover (its origin is then unknown).
 */
// the video a picture is named after, in its folder ("First Light.jpg" beside "First Light.mkv"), or -1
const namedVideo = (files, art) => {
  const pic = files?.[art?.i]
  if (!pic) return -1
  return files.findIndex(x => x?.m?.kind === 'video' && dirOf(x.p) === art.dir && stem(x.p) === stem(pic.p))
}
/** May a picture beside the media fill this file's place when it has none? Not one named after another video. */
export function sidecarFills (files, art, i) {
  if (isText(files?.[i])) return ofText(files, art)
  const named = namedVideo(files, art)
  return named < 0 || named === i
}
// Beside a book to read it is the book's, unless the folder is also the recording's (whose square cover it then is) or a
// whole shelf: one picture for one book.
function ofText (files, art) {
  const there = files.filter(x => x && dirOf(x.p) === art.dir)
  return !there.some(x => x.m?.kind === 'audio') && new Set(there.filter(isText).map(x => x.m.bookId)).size === 1
}
export function sidecarCover (files, art, i) {
  const f = files?.[i]; const pic = files?.[art?.i]
  if (!f || !pic) return false
  if (isText(f)) return ofText(files, art)
  if (f.m?.kind !== 'video') return true
  if (stem(pic.p) === stem(f.p)) return true
  const named = namedVideo(files, art)
  if (named >= 0) return named === i
  // the films themselves: a sample or an extra beside one film does not make it two
  const videos = files.filter(x => x?.m?.kind === 'video' && !x.m.sample && x.m.type !== 'extra' && dirOf(x.p) === art.dir)
  if (videos.length === 1) return videos[0] === f
  if (!videos.length) return false
  const show = videos[0].m.show
  return !!show && videos.every(x => x.m.type === 'episode' && x.m.show === show)
}

/**
 * What to read in one torrent, in order: { art: [{ i, dir, scope }] sidecar pictures, files: [i]
 * media files }. limit: media files this pass. The first file of every folder comes first (it gives
 * the folder its picture), the biggest video before anything else. cover(i): the file's picture is
 * already its own cover (library.js isCover); a sidecar is read for a file whose picture is not.
 * cards: [{ i, to: [i] }] the metadata.opf beside a book and the files it speaks of.
 * may(i): whether the file may be read at all. Reading makes the bridge fetch it, so of an item from a network only what is whole.
 */
export function planTorrent (e, { limit = LIMITS.filesInPage, cover = () => true, may = () => true } = {}) {
  const files = Array.isArray(e?.files) ? e.files : []
  const want = []
  files.forEach((f, i) => { if (f && needsPeek(f) && may(i)) want.push({ i, f }) })
  want.sort((a, b) => (b.f.m.kind === 'video') - (a.f.m.kind === 'video') || (a.f.m.kind === 'video' ? b.f.l - a.f.l : 0) || natural(a.f.p, b.f.p))
  const first = []; const rest = []; const dirs = new Set()
  for (const x of want) { const d = dirOf(x.f.p); if (dirs.has(d)) rest.push(x.i); else { dirs.add(d); first.push(x.i) } }
  const list = [...first, ...rest].slice(0, Math.max(0, limit))
  // a sidecar is worth reading only for media that has no cover yet (or a torrent without a picture)
  const dense = files.every(Boolean)
  const art = !dense
    ? []
    : artworkFor(files).filter(a => may(a.i)).filter(a => (a.scope === 'entry' && !e.th) || files.some((f, i) => (isMedia(f) || isText(f)) && dirOf(f.p) === a.dir && (f.th ? takesCover(true, cover(i)) && sidecarCover(files, a, i) : sidecarFills(files, a, i)))).slice(0, LIMITS.sidecars)
  const cards = []
  if (dense) {
    files.forEach((c, i) => {
      if (!isCard(c) || cards.length >= LIMITS.cards || !may(i)) return
      const to = cardFor(files, c)
      if (to.length) cards.push({ i, to })
    })
  }
  return { art, files: list, ...(cards.length && { cards }) }
}

const clean = (s, max = 300) => typeof s === 'string' && s.trim() ? s.trim().slice(0, max) : undefined
const int = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi ? v : undefined

/**
 * What a read teaches the library about one file (library.learn's patch). Video learns no names (a
 * release's title tag would undo naming.js) but its running time and picture size; audio learns its
 * tags. Every value is checked: a stranger's file wrote them. Always tg: 2 (3 for an m4b / m4a, by its
 * path), so it is not read again.
 */
export function learnedFrom (r, m = {}, path = '') {
  const out = { tg: MARKED.test(path) ? 3 : 2 }
  if (!r) return out
  const dur = typeof r.dur === 'number' && r.dur > 0 && r.dur < 1e6 ? Math.round(r.dur) : undefined
  if (dur) out.dur = dur
  if (m.kind === 'video') {
    const w = int(r.w, 1, 16384); const h = int(r.h, 1, 16384)
    if (w && h) { out.w = w; out.h = h; if (!m.resolution) out.resolution = h + 'p' }
    return out
  }
  for (const k of ['title', 'artist', 'album', 'albumArtist', 'genre']) { const v = clean(r[k]); if (v) out[k] = v }
  const track = int(r.track, 1, 9999); if (track) out.track = track
  const disc = int(r.disc, 1, 999); if (disc) out.disc = disc
  const year = int(r.year, 1000, 2999); if (year) out.year = year
  if (r.comp === true) out.comp = true
  const ch = cleanMarks(r.chapters); if (ch.length) out.ch = ch
  return out
}

// No frame is grabbed from a video here: a <video> element asks for an open-ended range, WebTorrent then
// selects the rest of the file, and on a fast link all of it arrives before anything can stop it. A
// video's picture still comes from an attachment, a poster.jpg, or the frame taken when it is played.

export const PRIORITY = { added: 1, visible: 2 }

/**
 * Why background reading waits, if it does. video: a film plays in the theater; local: this page's own
 * player is still missing data (viewing.js streamingIncomplete); bridge: the bridge's word for the same,
 * over every page and device (downloads.js blocked: 'stream' | 'stopped' | null).
 * -> null | 'theater' | 'stream' | 'stopped'
 */
export function holdReason ({ video = false, local = false, bridge = null } = {}) {
  if (video) return 'theater'
  if (bridge === 'stopped') return 'stopped'
  if (local || bridge === 'stream') return 'stream'
  return null
}

/** What run() throws when the bridge said to wait (503): the torrent goes back in the queue. */
export const deferred = () => Object.assign(new Error('deferred'), { deferred: true })

/**
 * One add to the bridge that background reading and the user may share. post(bg) asks the bridge; a
 * background one it defers (503) closes quietly with defer(), unless promote() was called meanwhile
 * (the user opened the torrent): then it is asked again as the user's own, which the bridge never defers.
 * gone(): the page let go of the torrent; nothing is reported then. promote() says whether it took: false
 * once the add was deferred (the torrent is closed then, and the user needs a new one: handles.js).
 */
export function sharedResolve ({ bg = false, post, fill, defer, fail, gone = () => false }) {
  let deferredNow = false
  const go = () => {
    const asked = bg
    post(asked).then(fill, err => {
      if (gone()) return
      if (!asked || err?.status !== 503) return fail(err)
      if (bg) { deferredNow = true; defer() } else go()
    })
  }
  go()
  return { promote () { if (deferredNow) return false; bg = false; return true } }
}

/**
 * The background queue: torrents to read, best first (on screen, then newest), `concurrency` at a
 * time, each at most once per visit and at most `max` in all. run(h) -> Promise does the work;
 * blocked() true holds every start back (a film is playing in the theater) and retries after
 * `wait` ms. enabled(): the user's setting. A run that rejects with `deferred: true` was not a try:
 * it goes back with its priority, does not count against `max`, and the queue waits `wait` ms.
 */
export function createPeekQueue ({ run, concurrency = 1, max = LIMITS.torrentsPerVisit, blocked = () => false, enabled = () => true, wait = 2000, timer = setTimeout } = {}) {
  const pending = new Map() // h -> { prio, at }
  const tried = new Set()
  let running = 0; let started = 0; let held = null
  const best = () => {
    let pick = null
    for (const [h, x] of pending) if (!pick || x.prio > pick.x.prio || (x.prio === pick.x.prio && x.at > pick.x.at)) pick = { h, x }
    return pick?.h ?? null
  }
  function pump () {
    if (held) return // waiting for its timer, whoever asks
    while (running < concurrency && pending.size && started < max && enabled()) {
      if (blocked()) { held = timer(() => { held = null; pump() }, wait); return }
      const h = best(); const x = pending.get(h)
      pending.delete(h); tried.add(h); running++; started++
      // deferred (the bridge said a stream plays): not a try; back in the queue with its priority
      Promise.resolve().then(() => run(h)).catch(err => {
        if (!err?.deferred) return
        tried.delete(h); started--
        if (!pending.has(h)) pending.set(h, x)
        if (!held) held = timer(() => { held = null; pump() }, wait)
      }).finally(() => { running--; pump() })
    }
  }
  return {
    /** Queue h (once per visit). at: when it was added (newer first among equals). */
    add (h, at = 0, prio = PRIORITY.added) {
      if (tried.has(h)) return false
      const cur = pending.get(h)
      pending.set(h, { prio: Math.max(prio, cur?.prio || 0), at: Math.max(at, cur?.at || 0) })
      pump()
      return true
    },
    /** h is on screen: it goes before the rest (when it is queued). */
    prefer (h) { const x = pending.get(h); if (x && x.prio < PRIORITY.visible) { x.prio = PRIORITY.visible; return true } return false },
    has: h => pending.has(h),
    tried: h => tried.has(h),
    pump,
    clear () { pending.clear() },
    /** With the bridge one at a time (each read keeps it fetching); takes effect for the next start. */
    setConcurrency (n) { concurrency = n; pump() },
    get running () { return running },
    get started () { return started },
    get size () { return pending.size }
  }
}
