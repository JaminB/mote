// Does a book's own timing go with this recording? It tells of the sound inside the book, and that may be another reading, or a lie:
// it counts only when the recording is as long, in total and in each part, and when what it says can be at all. Pure; bookspan.js
// reckons from it, booktiming.js reads it.
//
// What is kept of a book: { v: 1, f, n: the fingerprint and the length it was counted with, at, files: the seconds of each sound
// file it names, rows: Int32Array of [from, to: characters of the book, file, begin, end: hundredths of a second into it, kind] }.
// kind 1: one sentence or less, 2: a paragraph, 0: more than that.
import { PAIR, usualRate } from './bookpair.js'
import { timeline } from './books.js'
import { weigh } from './pairplaces.js'

export const TIMING = {
  entries: 100_000, // read of one book
  files: 2_000, // of sound that are told apart
  elements: 400_000, // of one timing file
  input: 16 * 1024 * 1024,
  seconds: 1_000_000, // no clip begins later in its file
  sentence: 600, // characters: what is longer is no sentence
  paragraph: 6_000,
  off: 2 / 3600, // seconds a second the lengths may differ
  least: 1, // and so many seconds however short a part is
  kept: 0.8, // of the entries have to run forward, and to fill so much of the sound
  tries: 24, // places that are held against what the lengths say
  gap: 300, // characters between two sentences that are still one place: a number, a line of stars
  rest: 10, // and seconds
  shown: 60 // seconds from it at which a place the reader showed speaks against it
}
const WIDTH = 6 // numbers to an entry

/** A record as it was kept -> it, when it is of this book and well formed, else null. */
export function timingOf (r, facts) {
  if (!r || r.v !== 1 || !facts?.f || r.f !== facts.f || r.n !== facts.n || !Array.isArray(r.files) || !(r.rows instanceof Int32Array)) return null
  const { rows, files } = r
  if (!rows.length || rows.length % WIDTH || rows.length > TIMING.entries * WIDTH || files.length > TIMING.files || !files.every(x => x > 0 && x <= TIMING.seconds)) return null
  for (let i = 0, c = 0, file = 0, t = 0; i < rows.length; i += WIDTH) {
    if (rows[i + 2] !== file) { if (!(rows[i + 2] > file && rows[i + 2] < files.length)) return null; file = rows[i + 2]; t = 0 }
    if (!(rows[i] >= c && rows[i + 1] > rows[i] && rows[i + 1] <= facts.n && rows[i + 3] >= t && rows[i + 4] > rows[i + 3] && rows[i + 4] <= files[file] * 100 + 1)) return null
    c = rows[i + 1]; t = rows[i + 4]
  }
  return r
}

const startsOf = lens => { const out = [0]; for (const x of lens) out.push(out.at(-1) + x); return out }
const near = (a, b) => Math.abs(a - b) <= Math.max(TIMING.least, TIMING.off * b)
/**
 * Where each sound file of the timing begins in the recording, when the two are as long in total and part by part; else null. Two readings
 * can have the same total. parts: where the recording's own begin; turns: [from, to] between which a chapter of the timing ends
 * and the next begins, for a timing that names one file.
 */
function laid (lens, parts, total, turns) {
  const begin = startsOf(lens); const sum = begin.at(-1)
  if (!near(sum, total)) return null
  if (lens.length === 1) return parts.slice(1).every(t => turns.some(([a, b]) => t >= a - TIMING.least && t <= b + TIMING.least)) ? [0] : null
  if (parts.length === 1) return begin.slice(0, -1)
  const mine = begin.slice(0, -1)
  // the list with fewer parts says which of the other's belong together
  const few = mine.length <= parts.length
  const [a, b] = few ? [[...mine, sum], [...parts, total]] : [[...parts, total], [...mine, sum]]
  const at = [0]
  for (let i = 1, k = 1; i < a.length; i++) {
    const want = b[at[i - 1]] + a[i] - a[i - 1]
    while (k < b.length - 1 && Math.abs(b[k + 1] - want) <= Math.abs(b[k] - want)) k++
    if (k <= at[i - 1] || !near(a[i] - a[i - 1], b[k] - b[at[i - 1]])) return null
    at.push(k)
  }
  if (at.at(-1) !== b.length - 1) return null
  if (few) return at.slice(0, -1).map(k => parts[k])
  return mine.map((t, k) => { const i = at.findLastIndex(x => x <= k); return parts[i] + t - mine[at[i]] })
}

/**
 * A book's timing held against a recording. timing: timingOf(); v: the recording; book: bookpair.js pairBook(); ends, rate, one: as for
 * pairplaces.js weigh(); used: the places the reader showed that count.
 * -> { n, kind: 1 | 2: what most of it is, at('c' or 'T', x) -> { on: the entry that holds x, or the one
 *   that goes for it in a small gap, before, after }: entries { c0, c1, t0, t1, kind } or null } or null where it does not go with it
 */
export function fitTiming ({ timing, v, book, lang = '', ends, rate, one, used = [] }) {
  const line = timing && timeline(v.chapters)
  if (!line) return null
  const { rows, files } = timing; const n = rows.length / WIDTH
  const turns = []; let spoken = 0; let chars = 0; let single = 0
  const firsts = book.T.map(t => t.c0); let first = 0
  for (let i = 0; i < n; i++) {
    const o = i * WIDTH; const was = i ? rows[o - WIDTH + 4] / 100 : 0
    spoken += (rows[o + 4] - rows[o + 3]) / 100; chars += rows[o + 1] - rows[o]; single += rows[o + 5] === 1 ? 1 : 0
    let turn = false
    while (firsts[first] <= rows[o]) turn = firsts[first++] >= (i ? rows[o - WIDTH + 1] : 0) || turn
    if (i && turn) turns.push([was, rows[o + 3] / 100])
  }
  const parts = v.chapters.length > 1 ? line.starts : book.A.length > 1 ? book.A.map(a => a.t0) : [0]
  const begin = laid(files, parts, line.total, turns)
  const pace = chars / spoken; const usual = usualRate(lang)
  if (!begin || spoken < TIMING.kept * line.total || pace > usual / PAIR.short || pace < usual * PAIR.slow / PAIR.rate) return null
  const T = (i, k) => Math.min(line.total, begin[rows[i * WIDTH + 2]] + rows[i * WIDTH + k] / 100)
  const C = (i, k) => rows[i * WIDTH + k]
  // the last entry that begins at or before x
  const find = (key, x) => { let lo = 0; let hi = n; while (lo < hi) { const mid = (lo + hi) >> 1; if ((key === 'c' ? C(mid, 0) : T(mid, 3)) <= x) lo = mid + 1; else hi = mid } return lo - 1 }
  const entry = i => i < 0 || i >= n ? null : { c0: C(i, 0), c1: C(i, 1), t0: T(i, 3), t1: T(i, 4), kind: C(i, 5) }
  const at = (key, x) => {
    const i = find(key, x); const [a, b] = [entry(i), entry(i + 1)]
    const to = key === 'c' ? 'c1' : 't1'
    const small = a && b && b.c0 - a.c1 <= TIMING.gap && b.t0 - a.t1 <= TIMING.rest
    return { on: a && x < a[to] ? a : small ? key === 'c' ? b : a : null, before: a, after: b }
  }
  const secs = c => { const { before: a, after: b } = at('c', c); return a && c < a.c1 ? a.t0 + (c - a.c0) / (a.c1 - a.c0) * (a.t1 - a.t0) : a ? a.t1 : b.t0 }
  // what it says has to be possible: the lengths of the chapters and what the reader showed are asked
  const some = Array.from({ length: Math.min(n, TIMING.tries) }, (_, k, all = Math.min(n, TIMING.tries)) => { const e = entry(Math.floor((k + 0.5) * n / all)); return { id: k, c: e.c0, T: e.t0, at: k } })
  const fits = weigh(some, { pairs: book.pairs, ends, rate, usual, one }).used.length
  if (fits < some.length * TIMING.kept) return null
  const against = used.filter(p => Math.abs(secs(p.c) - p.T) > TIMING.shown).length
  if (against > 1 && against > used.length / 2) return null
  return { n, kind: single * 2 > n ? 1 : 2, at }
}
