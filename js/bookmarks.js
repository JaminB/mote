// What a browser keeps about a book: the document, its cleaning, every change to it, and how the documents of all
// browsers are read together. Pure; markstore.js stores them. Loaded when the page starts, so nothing here needs the
// reader's modules.
//
// One document for each browser and book. ONLY THE BROWSER THAT MADE IT WRITES IT, and none is ever replaced by a
// tombstone: sync takes the newest copy of a document whole, so a phone that was offline would bring back what was removed.
//
//   h    '_bm' + 12 random letters (docs.js isMarksId)        u    last change, ms (docs.js)
//   k    1, this form. A document with another is kept and sent on, and not read
//   b i  the file: the torrent's id (40 hex) and the file's index in it
//   f    the fingerprint of the book's text (bookplace.js), '' until it was counted
//   ti au  title and author, 120 characters each
//   e    when f, ti, au or a key of a later version was last set. Of two states the one with the newer `e` gives all of these, and a
//        clearing takes them; where there was a clearing and no `e`, they are from before it
//   c    cleared at: everything about this file up to that moment is gone, on every device. It never expires
//   pos  [c, n, at]   this browser's place: characters before it, characters in the book (0: not counted yet), when
//   w    [1 or 0, at] finished, or said not to be
//   j    [[c, at], …] the 3 newest places a jump left
//   m    [[id, kind, c0, c1, at, quote, note?], …] marks. kind 1 bookmark (c0 = c1), 2 highlight
//   g    [[id, at], …] taken away: the ids of marks and of shown places
//   a    { '<40 hex>:<first file>': [[id, c, file, seconds, at], …] } places in a recording that the reader showed
//   p    { '<40 hex>:<first file>': [answer, at] } 0 keep apart, 1 the same words, 2 another edition
//   s    [f, at]      "start fresh" was answered for the other copy with this fingerprint
//
// Every `at` is unix seconds. A key that says nothing is left out. This form is stored and synced: it can only be added to.
//
// WHAT A LATER VERSION MAY ADD UNDER k 1, because this one keeps it, joins it and sends it on, without showing it:
//   - keys at the top, MARK_LIMITS.more characters of JSON together. Never docs.js LOCAL, and never `x`. Whoever sets
//     one sets `e` as well
//   - values at the end of any row (a mark's colour is its eighth; a mark without a note has '' there then), MARK_LIMITS.extra
//     characters of JSON a row
//   - kinds of marks from 3 to 99, whose row begins as the others' do: readTogether gives them apart, as `strange`
// Anything else (another meaning, a longer quote, more than the caps) needs another `k`. A page that finds its own document
// written with one leaves that alone and goes on in a new document (markstore.js), so a later version has to read both.
//
// TIMES order what was said of ONE thing (a place, a mark, a clearing); they are no record of when. Every change is stamped later
// than all that this browser has seen of that thing, in any browser's document (`seen`: readTogether), or as now, whichever is later.
// They are stored and read exactly as they were written: not held to this clock, which may be behind for one start, nor to `u`,
// which the bridge lowers to its own clock.
//   What holds: a clock that is wrong, now or once, here, there or on the bridge, loses nothing that is stored; and a change made
//   after seeing another is the newer one on every device, also when that other carries a time far ahead.
//   What does not: a time far ahead wins over changes made WITHOUT having seen it, until the next change of the same thing; and a
//   clearing with such a time takes what other browsers made before they saw it. A time may be ahead of the clock: shown, that is "just now".
//   THE HORIZON: a time counts only up to 20 years after its document's own `u`, or after MARK_LIMITS.since where `u` is earlier
//   than that or more than a day ahead of this clock. One that does not count is replaced for good where the document is taken in
//   or written: by the oldest there is, and a clearing by none.
//   So the answer does not change as years go by, and is the same on every device: the bridge lowers `u` to when it got the document,
//   and a browser that is told of it holds its own copy to that as well (markstore.js). No change is stamped past the horizon of
//   now, so nobody can write a time that later changes run into, but for the one second in which it is the horizon itself. Left
//   over: where the bridge's clock was as far ahead as the writer's, a device that first sees the document when that date has come.
//
// A LATER FORM (another `k`) belongs in a document of its own beside the one of this form, both noted in `_mine` (markstore.js):
// then going back and forth between two versions goes on in the same two.
//
// A document from elsewhere is a stranger's: cleanMarks() holds each field to its type, range and cap, every time it is read.
import { isMarksId, isItemId, LOCAL, canon } from './docs.js'
import { plainText } from './playlists.js'

export const PLACE = {
  chars: 64e6, // characters a book may have
  same: 1000, // a shorter one says nothing about being the same words: books of pictures have no text at all
  every: 5000, // ms between two writes while pages turn
  settle: 20000 // ms after which a jump is the place, when no page was turned
}

export const MARK_LIMITS = {
  doc: 64 * 1024, // characters of JSON without `g`. An older page may keep these documents in its localStorage
  held: 8 * 1024, // of that, what marks leave free for the place, shown places and answers
  refuse: 256 * 1024, // bytes: the bridge takes no larger document, so none that is larger was ever made by Mote
  marks: 1000,
  gone: 1000, // entries of `g`, beside `doc`: removing works in a full document
  note: 4000,
  quote: 280,
  name: 120,
  back: 3,
  recordings: 16,
  shown: 200, // places of one recording
  more: 4096, // all keys together that this page does not know
  keep: 180 * 86400, // seconds an entry of `g` is kept at least
  since: 1798761600, // seconds: 2027, for a clock that starts at 1970. Never raised: refused times would count
  horizon: 20 * 31557600, // seconds
  ahead: 86400000, // ms: a stamp further ahead of this clock than this was made by a wrong one
  extra: 200, // what a later version added to one row
  bytes: 240 * 1024 // the whole document as the bridge counts it, in UTF-8 and with `g`: below `refuse`, for whatever a change makes
}
const L = MARK_LIMITS
const ID = /^[0-9A-Za-z]{8}$/
const FILE = /^[0-9a-f]{40}:\d{1,6}$/
const PRINT = /^[0-9a-f]{32}$/
const KEYS = new Set(['h', 'u', 'k', 'b', 'i', 'f', 'ti', 'au', 'e', 'c', 'pos', 'w', 'j', 'm', 'g', 'a', 'p', 's', 'x', '__proto__', ...LOCAL])

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v)
const list = v => Array.isArray(v) ? v : []
const count = v => Number.isSafeInteger(v) && v >= 0 && v <= PLACE.chars
const time = v => Number.isSafeInteger(v) && v > 0
const index = v => Number.isInteger(v) && v >= 0 && v < 1e6
const sec = now => Math.floor(now / 1000)
const horizon = now => Math.max(sec(now), L.since) + L.horizon
// text of several lines: no control characters but the line's end, no direction characters, no halves
const text = (v, max) => typeof v === 'string' ? v.slice(0, max * 2).replace(/\r\n?/g, '\n').replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]|(?!\n)\p{Cc}|\p{Cs}/gu, '').slice(0, max).replace(/[\ud800-\udbff]$/, '') : ''

/** The file a document is about, as a key: '<40 hex>:<index>'. */
export const fileOf = d => d.b + ':' + d.i

const letters = (n, from, fill) => Array.from(fill(new Uint8Array(n)), b => from[b % from.length]).join('')
const fillRandom = a => crypto.getRandomValues(a)
/** A new document's id. */
export const marksId = (fill = fillRandom) => '_bm' + letters(12, 'abcdefghijklmnopqrstuvwxyz', fill)
/** The id of a mark or a shown place. */
export const markId = (fill = fillRandom) => letters(8, '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz', fill)

/** What is kept of the words of a mark: a long highlight keeps its beginning and its end. */
export const quoteOf = (s, kind) => {
  const all = String(s ?? '').replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '').replace(/[\p{Cc}\s]+/gu, ' ').trim()
  const half = t => t.replace(/[\ud800-\udbff]$/, '').replace(/^[\udc00-\udfff]/, '')
  return kind === 1 ? half(all.slice(0, 80)) : all.length <= L.quote ? all : half(all.slice(0, 180)) + '…' + half(all.slice(-90))
}

/* ------------------------------------------------------------- cleaning */

const utf8 = new TextEncoder()
/** Its size as the bridge counts it: bytes of JSON. Infinity for what is no JSON. */
export const bytesOf = d => { try { return utf8.encode(JSON.stringify(d)).length } catch { return Infinity } }
// what a later version wrote behind the values this one knows
const tail = (r, n) => {
  const more = r.slice(n)
  if (!more.length) return more
  try { return JSON.stringify(more).length <= L.extra ? more : [] } catch { return [] }
}

function moreOf (d) {
  const out = {}
  let room = L.more
  for (const [k, v] of Object.entries(d)) {
    if (KEYS.has(k)) continue
    let size = Infinity
    try { size = k.length + (JSON.stringify(v)?.length ?? Infinity) } catch { /* nested too deep: not kept */ }
    if (size <= room) { room -= size; out[k] = v }
  }
  return out
}

// of two things with the same id: the newer; at the same moment the one that sorts last, so that every browser takes the same
const later = (a, b, at) => !a || at(b) > at(a) || (at(b) === at(a) && canon(b) > canon(a)) ? b : a
const newest = (rows, id, at) => {
  const by = new Map()
  for (const r of rows) by.set(id(r), later(by.get(id(r)), r, at))
  return [...by.values()]
}
const upTo = (rows, at, max) => rows.sort((a, b) => at(b) - at(a) || (canon(a) < canon(b) ? 1 : -1)).slice(0, max)
const MARK_AT = r => r[4]
const SECOND = r => r[1]
const FIRST = r => r[0]
const byPlace = (a, b) => a[2] - b[2] || (a[0] < b[0] ? -1 : 1)

/** A document as this page reads it, or null when it is none of this form. now: only for whether `u` can be right. */
export function cleanMarks (d, now = Date.now()) {
  if (!isObj(d) || !isMarksId(d.h) || d.k !== 1 || d.x || !isItemId(d.b) || !index(d.i)) return null
  if (bytesOf(d) > L.refuse) return null
  const u = Number.isSafeInteger(d.u) && d.u > 0 ? d.u : 0
  const out = { h: d.h, u, k: 1, b: d.b, i: d.i, f: PRINT.test(d.f) ? d.f : '', ti: plainText(d.ti, L.name), au: plainText(d.au, L.name) }
  const end = horizon(u <= now + L.ahead ? u : 0)
  if (time(d.c) && d.c <= end) out.c = d.c
  const at = v => v <= end ? v : (out.c ?? 0) + 1
  if (time(d.e)) out.e = at(d.e)
  if (Array.isArray(d.pos) && count(d.pos[0]) && count(d.pos[1]) && time(d.pos[2])) out.pos = [d.pos[0], d.pos[1], at(d.pos[2]), ...tail(d.pos, 3)]
  if (Array.isArray(d.w) && (d.w[0] === 1 || d.w[0] === 0) && time(d.w[1])) out.w = [d.w[0], at(d.w[1]), ...tail(d.w, 2)]
  out.j = list(d.j).filter(r => Array.isArray(r) && count(r[0]) && time(r[1])).map(r => [r[0], at(r[1]), ...tail(r, 2)])
  out.m = list(d.m).filter(r => Array.isArray(r) && ID.test(r[0]) && Number.isInteger(r[1]) && r[1] > 0 && r[1] < 100 && count(r[2]) && count(r[3]) && r[2] <= r[3] && time(r[4]))
    .map(r => { const note = text(r[6], L.note); const more = tail(r, 7); return [r[0], r[1], r[2], r[3], at(r[4]), text(r[5], L.quote + 1), ...(note || more.length ? [note] : []), ...more] })
  out.g = list(d.g).filter(r => Array.isArray(r) && ID.test(r[0]) && time(r[1])).map(r => [r[0], at(r[1]), ...tail(r, 2)])
  out.a = {}
  for (const [k, rows] of Object.entries(isObj(d.a) ? d.a : {})) {
    if (!FILE.test(k)) continue
    out.a[k] = list(rows).filter(r => Array.isArray(r) && ID.test(r[0]) && count(r[1]) && index(r[2]) && Number.isFinite(r[3]) && r[3] >= 0 && r[3] < 1e7 && time(r[4])).map(r => [r[0], r[1], r[2], r[3], at(r[4]), ...tail(r, 5)])
  }
  out.p = {}
  for (const [k, r] of Object.entries(isObj(d.p) ? d.p : {})) if (FILE.test(k) && Array.isArray(r) && [0, 1, 2].includes(r[0]) && time(r[1])) out.p[k] = [r[0], at(r[1]), ...tail(r, 2)]
  if (Array.isArray(d.s) && PRINT.test(d.s[0]) && time(d.s[1])) out.s = [d.s[0], at(d.s[1]), ...tail(d.s, 2)]
  return tidy({ ...moreOf(d), ...out })
}

// The oldest shown place goes, of whichever recording. -> was there one?
function dropShown (a) {
  const k = Object.keys(a).sort((x, y) => a[x].at(-1)[4] - a[y].at(-1)[4])[0]
  if (!k) return false
  a[k] = a[k].slice(0, -1)
  if (!a[k].length) delete a[k]
  return true
}

/** What has no time of its own: what names the book, and the keys of a later version. All of it is as old as `e`. */
const namesOf = d => Object.fromEntries(Object.entries(d).filter(([k, v]) => v !== undefined && (!KEYS.has(k) || k === 'e' || k === 'f' || k === 'ti' || k === 'au')))
const without = (d, keys) => Object.fromEntries(Object.entries(d).filter(([k]) => !(k in keys)))
const NAMELESS = { f: '', ti: '', au: '' }

/** One of each id, the order every browser gives, the caps; and nothing that says nothing. */
function tidy (d) {
  const c = d.c ?? 0
  const away = newest(d.g ?? [], FIRST, SECOND)
  const gone = new Map(away)
  const stays = (id, at) => at > c && !(gone.get(id) >= at)
  const out = c && (d.e ?? 0) <= c ? { ...without(d, namesOf(d)), ...NAMELESS } : { ...d }
  if (d.pos && d.pos[2] <= c) delete out.pos
  if (d.w && d.w[1] <= c) delete out.w
  if (d.s && d.s[1] <= c) delete out.s
  out.j = upTo(newest((d.j ?? []).filter(r => r[1] > c), FIRST, SECOND), SECOND, L.back)
  out.m = upTo(newest(d.m ?? [], FIRST, MARK_AT).filter(r => stays(r[0], r[4])), MARK_AT, L.marks).sort(byPlace)
  out.g = upTo(away, SECOND, L.gone)
  out.a = {}
  for (const k of Object.keys(d.a ?? {}).sort().slice(0, L.recordings)) {
    const rows = upTo(newest(d.a[k], FIRST, MARK_AT).filter(r => stays(r[0], r[4])), MARK_AT, L.shown)
    if (rows.length) out.a[k] = rows
  }
  out.p = Object.fromEntries(Object.keys(d.p ?? {}).filter(k => d.p[k][1] > c).sort().slice(0, L.recordings).map(k => [k, d.p[k]]))
  while (sizeOf(out) > L.doc && dropShown(out.a));
  // Joining two nearly full states can make more than the bridge takes, and a document that nobody takes, or reads again, would lose
  // everything. So what a later version wrote behind the rows goes, of `g` first, and then the oldest marks
  if (bytesOf(out) > L.bytes) out.g = out.g.map(r => r.slice(0, 2))
  if (bytesOf(out) > L.bytes) out.m = out.m.map(r => r.slice(0, r[6] ? 7 : 6))
  for (let over = bytesOf(out) - L.bytes; over > 0 && out.m.length; over = bytesOf(out) - L.bytes) {
    const old = upTo([...out.m], MARK_AT, Infinity)
    while (over > 0 && old.length) over -= bytesOf(old.pop()) + 1
    out.m = old.sort(byPlace)
  }
  for (const k of ['j', 'm', 'g']) if (!out[k].length) delete out[k]
  for (const k of ['a', 'p']) if (!Object.keys(out[k]).length) delete out[k]
  return out
}

/** A new document of this browser for a file. */
export const newMarks = ({ h = marksId(), b, i }) => ({ h, u: 0, k: 1, b, i, f: '', ti: '', au: '' })

/* ------------------------------------------------------------- joining */

/**
 * Two states of one document (clean): what this browser stored, and a change made in another tab, one written down by a page
 * that closed, or an older copy the bridge hands back. The order does not matter, nor does doing it twice.
 */
export function joinSame (a, b) {
  const c = Math.max(a.c ?? 0, b.c ?? 0)
  const newer = (k, at) => a[k] && b[k] ? later(a[k], b[k], at) : a[k] ?? b[k]
  const [na, nb] = [namesOf(a), namesOf(b)]
  const out = { ...NAMELESS, ...later(na, nb, n => n.e ?? 0), h: a.h, u: Math.max(a.u, b.u), k: 1, b: a.b, i: a.i }
  for (const [k, v] of [['pos', newer('pos', r => r[2])], ['w', newer('w', SECOND)], ['s', newer('s', SECOND)], ['c', c || undefined]]) if (v) out[k] = v; else delete out[k]
  for (const k of ['j', 'm', 'g']) out[k] = [...(a[k] ?? []), ...(b[k] ?? [])]
  out.a = {}; out.p = {}
  for (const k of new Set([...Object.keys(a.a ?? {}), ...Object.keys(b.a ?? {})])) out.a[k] = [...(a.a?.[k] ?? []), ...(b.a?.[k] ?? [])]
  for (const k of new Set([...Object.keys(a.p ?? {}), ...Object.keys(b.p ?? {})])) out.p[k] = a.p?.[k] && b.p?.[k] ? later(a.p[k], b.p[k], SECOND) : a.p?.[k] ?? b.p?.[k]
  return tidy(out)
}

/**
 * All browsers' documents about one file, read together (clean ones). mine: the id of this browser's own, if it has one.
 * -> { c, f, ti, au, place, own, other, w, j, m, strange, a, p, s, gone }
 *   place  the newest place of all, own this browser's, other the newest of the others: [c, n, at, f] each, or null
 *   m      the marks this version knows; strange: those of a later version's kinds
 *   w      the newest word on whether it is finished; j this browser's ways back; gone: a Map of id -> when it was taken away
 */
export function readTogether (docs, mine = null) {
  const c = Math.max(0, ...docs.map(d => d.c ?? 0))
  const sorted = [...docs].sort((a, b) => a.h < b.h ? -1 : 1) // at the same moment the greater id holds
  const gone = new Map(newest(docs.flatMap(d => d.g ?? []), FIRST, SECOND))
  const stays = (id, at) => at > c && !(gone.get(id) >= at)
  const over = (out, d, r, at) => !out || at(r) >= at(out.r) ? { d, r } : out
  const pick = (from, k, at) => { let out = null; for (const d of from) if (d[k] && at(d[k]) > c) out = over(out, d, d[k], at); return out }
  const spot = from => { const x = pick(from, 'pos', r => r[2]); return x && [...x.r.slice(0, 3), x.d.f] }
  const rows = (get, at) => {
    const by = new Map()
    for (const d of sorted) for (const r of get(d)) if (stays(r[0], at(r))) by.set(r[0], over(by.get(r[0]), d, r, at))
    return [...by.values()].map(x => x.r)
  }
  const a = {}; const p = {}
  for (const k of new Set(docs.flatMap(d => Object.keys(d.a ?? {})))) { const r = upTo(rows(d => d.a?.[k] ?? [], MARK_AT), MARK_AT, L.shown); if (r.length) a[k] = r }
  for (const d of sorted) for (const [k, r] of Object.entries(d.p ?? {})) if (r[1] > c && !(p[k]?.[1] > r[1])) p[k] = r
  const own = sorted.filter(d => d.h === mine)
  const all = rows(d => d.m ?? [], MARK_AT).sort(byPlace)
  const named = sorted.filter(d => !c || (d.e ?? 0) > c).sort((x, y) => (x.e ?? 0) - (y.e ?? 0))
  const name = k => (named.find(d => d.h === mine && d[k]) ?? named.findLast(d => d[k]))?.[k] ?? '' // what this browser read in the book itself goes first
  return {
    c,
    f: name('f'),
    ti: name('ti'),
    au: name('au'),
    place: spot(sorted),
    own: spot(own),
    other: spot(sorted.filter(d => d.h !== mine)),
    w: pick(sorted, 'w', SECOND)?.r ?? null,
    j: (own[0]?.j ?? []).filter(r => r[1] > c),
    m: all.filter(r => r[1] <= 2),
    strange: all.filter(r => r[1] > 2),
    a,
    p,
    s: pick(sorted, 's', SECOND)?.r ?? null,
    gone
  }
}

/** The place a share link takes, as read() gives the book: this browser's own, 0 for none or a finished book. */
export const sharePlace = t => t?.own?.[0] > 0 && !t.w?.[0] ? t.own[0] : 0

/** In progress: it has a place, and the last word on it is not that it is finished. */
export const inProgress = t => !!t.place && !t.w?.[0]

/**
 * This browser's own document, after the others were seen: what another took away or cleared goes out of it too, and an
 * entry of `g` goes when it is old enough, no document holds what it names, and a sync has finished since it was made.
 * docs: at least all documents about this file; synced: when this browser's last sync finished (ms), 0 for never.
 */
export function afterOthers (own, docs, { now, synced = 0 }) {
  const others = docs.filter(d => d.h !== own.h && fileOf(d) === fileOf(own))
  const c = Math.max(0, ...others.map(d => d.c ?? 0))
  const taken = new Map(newest(others.flatMap(d => d.g ?? []), FIRST, SECOND))
  const goes = (id, at) => at <= c || taken.get(id) >= at
  const out = c && (own.e ?? 0) <= c ? { ...without(own, namesOf(own)), ...NAMELESS } : { ...own }
  for (const [k, at] of [['pos', 2], ['w', 1], ['s', 1]]) if (own[k] && own[k][at] <= c) delete out[k]
  if (own.j) out.j = own.j.filter(r => r[1] > c)
  if (own.m) out.m = own.m.filter(r => !goes(r[0], r[4]))
  if (own.a) out.a = Object.fromEntries(Object.entries(own.a).map(([k, rows]) => [k, rows.filter(r => !goes(r[0], r[4]))]))
  if (own.p) out.p = Object.fromEntries(Object.entries(own.p).filter(([, r]) => r[1] > c))
  if (own.g?.some(([, at]) => at < sec(now) - L.keep && synced > at * 1000)) {
    const held = new Set([out, ...others].flatMap(d => [...(d.m ?? []), ...Object.values(d.a ?? {}).flat()].map(FIRST)))
    out.g = own.g.filter(([id, at]) => at >= sec(now) - L.keep || held.has(id) || synced <= at * 1000)
  }
  return tidy(out)
}

/* ------------------------------------------------------------- changes: a document -> a new one (not stamped) */

/** Its size as the limit counts it: without what was taken away. */
export const sizeOf = d => JSON.stringify({ ...d, g: undefined }).length
// Later than what it changes, also within the same second and when a clock was ahead. `seen` in the changes below: readTogether()
// of the file, so that what other browsers said is meant too
const after = (now, ...were) => Math.min(horizon(now), Math.max(sec(now), ...were.map(t => (t ?? 0) + 1)))

export const setPlace = (d, c, n, now, seen = null) => ({ ...d, pos: [c, n, after(now, d.c, d.pos?.[2], seen?.c, seen?.place?.[2])] })
export const setFinished = (d, yes, now, seen = null) => ({ ...d, w: [yes ? 1 : 0, after(now, d.c, d.w?.[1], seen?.c, seen?.w?.[1])] })
export const setFresh = (d, f, now, seen = null) => ({ ...d, s: [f, after(now, d.c, d.s?.[1], seen?.c, seen?.s?.[1])] })
/** Do the book and a recording ('<40 hex>:<first file>') go together? hand: what was paired by hand (bookpair.js), behind the answer. */
export const setAnswer = (d, rec, answer, hand, now, seen = null) => ({ ...d, p: { ...d.p, [rec]: [answer, after(now, d.c, d.p?.[rec]?.[1], seen?.c, seen?.p?.[rec]?.[1]), ...(hand ? [hand] : [])] } })
export const addBack = (d, c, now, seen = null) => tidy({ ...d, j: [...(d.j ?? []), [c, after(now, d.c, seen?.c, ...(d.j ?? []).map(SECOND))]] })
/** What the book is, once it is known. A place written before the count was done gets its total. */
export function setBook (d, { f, n, ti, au }, now, seen = null) {
  const names = { f: f || d.f, ti: plainText(ti, L.name) || d.ti, au: plainText(au, L.name) || d.au }
  const out = ['f', 'ti', 'au'].every(k => names[k] === d[k]) ? { ...d } : { ...d, ...names, e: after(now, d.e, d.c, seen?.c) }
  if (d.pos && !d.pos[1] && n && d.pos[0] <= n) out.pos = [d.pos[0], n, ...d.pos.slice(2)]
  return out
}

/**
 * A mark, new or changed, also one another browser made: the changed copy is this browser's, and keeps what a later version wrote in it.
 * -> { ok: true, doc } or { ok: false, why: 'many' | 'full' }
 */
export function putMark (d, { id, kind, c0, c1 = c0, quote = '', note = '', was = 0 }, now, seen = null) {
  const others = (d.m ?? []).filter(r => r[0] !== id)
  const mark = r => r[0] === id
  const before = [d.m, seen?.m, seen?.strange].flatMap(l => l?.filter(mark) ?? []).reduce((a, b) => a && a[4] >= b[4] ? a : b, null)
  const more = before?.slice(7) ?? []
  const words = text(note, L.note)
  const row = [id, kind, c0, c1, after(now, d.c, was, before?.[4], d.g?.find(mark)?.[1], seen?.c, seen?.gone.get(id)), quoteOf(quote, kind), ...(words || more.length ? [words] : []), ...more]
  if (others.length >= L.marks) return { ok: false, why: 'many' }
  const doc = tidy({ ...d, m: [...others, row] })
  return sizeOf(doc) > L.doc - L.held || doc.m?.length !== others.length + 1 ? { ok: false, why: 'full' } : { ok: true, doc }
}

/**
 * A place of a recording that the reader showed: characters into the book, the file by its index in the torrent, seconds into it.
 * A later place of more than MARK_LIMITS.shown takes the oldest one's. -> as putMark
 */
export function putShown (d, rec, { id, c, file, t }, now, seen = null) {
  const rows = (d.a?.[rec] ?? []).filter(r => r[0] !== id)
  if (!d.a?.[rec] && Object.keys(d.a ?? {}).length >= L.recordings) return { ok: false, why: 'many' }
  // newer than every other one here: the oldest goes first where there is no room
  const row = [id, c, file, t, after(now, d.c, seen?.c, seen?.gone.get(id), ...Object.values(d.a ?? {}).flat().map(MARK_AT), ...Object.values(seen?.a ?? {}).flat().map(MARK_AT))]
  const doc = tidy({ ...d, a: { ...d.a, [rec]: [...rows, row] } })
  return doc.a?.[rec]?.some(r => r[0] === id) ? { ok: true, doc } : { ok: false, why: 'full' }
}

/** Marks or shown places taken away, each { id, at }: at is the `at` it has now. -> as putMark, why: 'gone' (only clearing helps). */
export function takeAway (d, things, now) {
  const ids = new Set(things.map(t => t.id))
  const rest = (d.g ?? []).filter(r => !ids.has(r[0]))
  if (rest.length + things.length > L.gone) return { ok: false, why: 'gone' }
  return { ok: true, doc: tidy({ ...d, g: [...rest, ...things.map(({ id, at }) => [id, after(now, (at ?? 0) - 1)])] }) }
}

/** Everything about this file up to now goes, on every device: what names the book too. last: the newest time in any document of the file. */
export function clearAll (d, now, last = 0) {
  const own = [d.e, d.pos?.[2], d.w?.[1], d.s?.[1], ...[d.j, d.g, ...Object.values(d.p ?? {}).map(r => [r])].flatMap(l => l?.map(SECOND) ?? []), ...[d.m, ...Object.values(d.a ?? {})].flatMap(l => l?.map(MARK_AT) ?? [])]
  return { h: d.h, u: d.u, k: 1, b: d.b, i: d.i, ...NAMELESS, c: after(now, d.c, Math.max(0, last, ...own.map(t => t ?? 0)) - 1) }
}

/**
 * The same words in another copy: what was read together there (readTogether) comes into this document. Twice is once. It was
 * asked for, so it holds also after a clearing here. Marks come while there is room, the newest first; what has none stays there.
 */
export function useCopy (d, from, now, seen = null) {
  const c = Math.max(d.c ?? 0, seen?.c ?? 0)
  const lift = (r, i) => r[i] > c ? r : [...r.slice(0, i), c + 1, ...r.slice(i + 1)]
  const out = { ...d }
  if (!d.pos && from.place) out.pos = [from.place[0], from.place[1], after(now, c)]
  if (!d.w && from.w) out.w = lift(from.w, 1)
  out.p = { ...Object.fromEntries(Object.entries(from.p).map(([k, r]) => [k, lift(r, 1)])), ...d.p }
  out.a = { ...d.a }
  for (const [k, rows] of Object.entries(from.a)) out.a[k] = [...(d.a?.[k] ?? []), ...rows.map(r => lift(r, 4))]
  const have = new Map((d.m ?? []).map(r => [r[0], r[4]]))
  const come = [...from.m, ...(from.strange ?? [])].map(r => lift(r, 4)).filter(r => !(have.get(r[0]) >= r[4]))
  const bare = tidy({ ...out, a: {}, g: undefined })
  let chars = L.doc - L.held - sizeOf(bare)
  let bytes = L.bytes - bytesOf({ ...bare, g: d.g?.map(r => r.slice(0, 2)) })
  let room = L.marks - have.size
  out.m = [...(d.m ?? [])]
  for (const r of upTo(come, MARK_AT, Infinity)) {
    const was = have.has(r[0]) ? 0 : 1
    chars -= JSON.stringify(r).length + 1; bytes -= bytesOf(r) + 1; room -= was
    if (chars < 8 || bytes < 8 || room < 0) break
    out.m.push(r)
  }
  return tidy(out)
}

/**
 * Is there something to offer from another copy of the same words? here: readTogether() of this file (null: no document);
 * copies: [readTogether()] of files with the same fingerprint. -> { from, place, marks } or null.
 */
export function copyOffer (here, copies, { f, n }) {
  if (!f || n < PLACE.same || here?.place || here?.w || here?.m.length || here?.s?.[0] === f) return null
  const best = copies.filter(t => t.place || t.m.length).sort((a, b) => (b.place?.[2] ?? 0) - (a.place?.[2] ?? 0))[0]
  return best ? { from: best, place: !!best.place, marks: best.m.length } : null
}

/* ------------------------------------------------------------- a library file */

/**
 * What a library file's **progress** says of a book: [{ b, i, f, ti, au, pos?, w?, j?, a?, s? }], without id, without what was
 * taken away or cleared: a file never removes anything. together: readTogether() and the file it is about.
 */
export function toFile ({ b, i, ...t }) {
  const out = { b, i, f: t.f, ti: t.ti, au: t.au }
  const pos = t.own ?? t.place
  if (pos) out.pos = pos.slice(0, 3)
  if (t.w) out.w = t.w
  if (t.j.length) out.j = t.j
  if (Object.keys(t.a).length) out.a = t.a
  if (t.s) out.s = t.s
  return out.pos || out.w || out.j || out.a || out.s ? out : null
}

/** Entries of a library file, cleaned: one for each file, and only the keys of toFile. */
export function fromFile (rows, now = Date.now()) {
  const out = new Map()
  for (const r of list(rows).slice(0, 50000)) {
    if (!isObj(r)) continue
    const d = cleanMarks({ h: '_bmaaaaaaaaaaaa', u: Math.floor(now), k: 1, b: r.b, i: r.i, f: r.f, ti: r.ti, au: r.au, pos: r.pos, w: r.w, j: r.j, a: r.a, s: r.s }, now)
    if (!d || !(d.pos || d.w || d.j || d.a || d.s) || out.has(fileOf(d))) continue
    for (const k of ['h', 'u', 'k']) delete d[k]
    out.set(fileOf(d), d)
  }
  return [...out.values()]
}

/**
 * An entry of a file into this browser's document. here: readTogether() now. A place never moves one that is here: it becomes a
 * way back. It keeps the time it has in the file, so that it does not pass for newer than another device's (after a clearing: just
 * later than that, since it was asked for).
 */
export function takeFile (d, e, here, now) {
  const out = setBook(d, { f: d.f || e.f, n: 0, ti: d.ti || e.ti, au: d.au || e.au }, now, here)
  out.j = [...(d.j ?? []), ...(e.j ?? [])]
  if (e.pos && !here?.place) out.pos = [e.pos[0], e.pos[1], Math.max(e.pos[2], ...[d.c, here?.c].map(c => (c ?? 0) + 1))]
  else if (e.pos && e.pos[0] !== here.place[0] && e.pos[0] !== here.own?.[0]) out.j.push([e.pos[0], after(now, d.c)])
  if (e.w && !(here?.w?.[1] >= e.w[1])) out.w = e.w
  if (e.s && !d.s) out.s = e.s
  out.a = { ...d.a }
  for (const [k, rows] of Object.entries(e.a ?? {})) out.a[k] = [...(d.a?.[k] ?? []), ...rows]
  return tidy(out)
}
