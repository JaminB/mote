// Does a book's own timing go with this recording? It tells of the sound inside the book, and that may be another reading, or a lie:
// it counts only when every chapter is as long, or when the places the reader showed bear it out, and when what it says can be at all. Pure; bookspan.js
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
  // of its own files. One that is over ends it all: no list a book needs is so large, and each costs time and memory
  lists: 1_000,
  input: 3 * 1024 * 1024, // of one, unpacked
  all: 24 * 1024 * 1024,
  marks: 400_000, // in one: what begins a tag, an attribute or a value
  seconds: 1_000_000, // no clip begins later in its file
  sentence: 600, // characters: what is longer is no sentence
  paragraph: 6_000,
  off: 2 / 3600, // seconds a second the lengths may differ
  least: 1, // and so many seconds however short a chapter is
  most: 3, // but no more however long: that is half a sentence
  chapters: 4, // that agree, each by itself: fewer may do so by chance
  chapter: 60, // seconds: a shorter one is no proof
  close: 2, // seconds from it that places shown may lie, where the lengths are too little
  edge: 0.1, // of a recording: no place nearer to an end is asked
  apart: 0.2, // of a recording: two of them lie so far from each other
  kept: 0.8, // of the entries have to run forward, and to fill so much of the sound
  tries: 24, // places that are held against what the lengths say
  gap: 300, // characters between two sentences that are still one place: a number, a line of stars
  rest: 10, // and seconds
  shown: 60 // seconds from it at which a place the reader showed speaks against it
}
const WIDTH = 6 // numbers to an entry

/** A record as it was kept -> it, when it is of this book and well formed, else null. Without rows: the book was looked through for nothing. */
export function timingOf (r, facts) {
  if (!r || r.v !== 1 || !facts?.f || r.f !== facts.f || r.n !== facts.n || !Array.isArray(r.files) || !(r.rows instanceof Int32Array)) return null
  const { rows, files } = r
  if (!rows.length !== !files.length || rows.length % WIDTH || rows.length > TIMING.entries * WIDTH || files.length > TIMING.files || !files.every(x => x > 0 && x <= TIMING.seconds)) return null
  for (let i = 0, c = 0, file = 0, t = 0; i < rows.length; i += WIDTH) {
    if (rows[i + 2] !== file) { if (!(rows[i + 2] > file && rows[i + 2] < files.length)) return null; file = rows[i + 2]; t = 0 }
    if (!(rows[i] >= c && rows[i + 1] > rows[i] && rows[i + 1] <= facts.n && rows[i + 3] >= t && rows[i + 4] > rows[i + 3] && rows[i + 4] <= files[file] * 100 + 1)) return null
    c = rows[i + 1]; t = rows[i + 4]
  }
  return r
}

const near = (a, b) => Math.abs(a - b) <= Math.min(TIMING.most, Math.max(TIMING.least, TIMING.off * b))

/**
 * Where the entries stand in the recording, by the chapters that were paired: each has to be as long in the timing as it is in the recording,
 * every one, however many agree: a list that is right in nine of ten names wrong sentences in the tenth.
 * -> { on: numbers of the entries that lie in a chapter, T: seconds each begins at, more: seconds each ends at, sure: how many chapters
 * say so }, or null where one does not agree
 */
function byChapter ({ rows, files }, pairs) {
  const n = rows.length / WIDTH
  const ends = files.map(() => [-1, -1]) // the first and the last entry of each sound file
  for (let i = 0; i < n; i++) { const e = ends[rows[i * WIDTH + 2]]; if (e[0] < 0) e[0] = i; e[1] = i }
  const out = { on: [], T: [], more: [], sure: 0 }
  let i = 0
  for (const q of pairs) {
    while (i < n && rows[i * WIDTH] < q.c0) i++
    const from = i
    while (i < n && rows[i * WIDTH] < q.c1) i++
    let secs = 0; const put = []
    for (let k = from; k < i;) {
      const file = rows[k * WIDTH + 2]; const [a, b] = ends[file]; let end = k
      while (end < i && rows[end * WIDTH + 2] === file) end++
      // a file that is this chapter's alone counts from its beginning, silence included; of one for several, what is spoken
      const alone = a >= from && b < i
      const begin = alone ? 0 : rows[k * WIDTH + 3] / 100
      for (let x = k; x < end; x++) put.push([x, secs - begin])
      secs += (alone ? files[file] : rows[(end - 1) * WIDTH + 4] / 100) - begin
      k = end
    }
    if (!put.length || !near(secs, q.t1 - q.t0)) return null
    if (q.t1 - q.t0 >= TIMING.chapter) out.sure++
    for (const [x, by] of put) {
      const at = t => Math.min(q.t1, q.t0 + by + rows[x * WIDTH + t] / 100)
      out.on.push(x); out.T.push(at(3)); out.more.push(at(4))
    }
  }
  return out
}
/** The same where nothing is paired: one file after the other, when both are as long. */
function inARow ({ rows, files }, total) {
  const begin = [0]; for (const x of files) begin.push(begin.at(-1) + x)
  if (!near(begin.at(-1), total)) return null
  const on = Array.from({ length: rows.length / WIDTH }, (_, i) => i)
  const at = t => on.map(i => Math.min(total, begin[rows[i * WIDTH + 2]] + rows[i * WIDTH + t] / 100))
  return { on, T: at(3), more: at(4), sure: 0 }
}

/**
 * A book's timing held against a recording. timing: timingOf(); v: the recording; book: bookpair.js pairBook(); ends, rate, one: as for
 * pairplaces.js weigh(); used: the places the reader showed that count.
 *
 * It counts when every paired chapter agrees with it, and they are four or more. With fewer, or none, lengths are too little: another
 * reading can have the same total, and an opening of ten seconds moves every sentence. Then the reader has to have shown places
 * apart from each other that it agrees with. None near an end: there two readings of one length agree anyway.
 * -> { n, kind: 1 | 2: what most of it is, at('c' or 'T', x) -> { on: the entry that holds x, or the one
 *   that goes for it in a small gap, before, after }: entries { c0, c1, t0, t1, kind } or null } or null where it does not go with it
 */
export function fitTiming ({ timing, v, book, lang = '', ends, rate, one, used = [] }) {
  const line = timing?.rows.length ? timeline(v.chapters) : null
  const laid = line && (book.pairs.length ? byChapter(timing, book.pairs) : inARow(timing, line.total))
  if (!laid?.on.length) return null
  const { rows } = timing; const n = laid.on.length
  const C = (i, k) => rows[laid.on[i] * WIDTH + k]
  let spoken = 0; let chars = 0; let single = 0
  for (let i = 0; i < n; i++) { spoken += (C(i, 4) - C(i, 3)) / 100; chars += C(i, 1) - C(i, 0); single += C(i, 5) === 1 ? 1 : 0 }
  const long = book.pairs.length ? book.pairs.reduce((x, q) => x + q.t1 - q.t0, 0) : line.total
  const pace = chars / spoken; const usual = usualRate(lang)
  if (spoken < TIMING.kept * long || pace > usual / PAIR.short || pace < usual * PAIR.slow / PAIR.rate) return null
  // the last entry that begins at or before x
  const find = (key, x) => { let lo = 0; let hi = n; while (lo < hi) { const mid = (lo + hi) >> 1; if ((key === 'c' ? C(mid, 0) : laid.T[mid]) <= x) lo = mid + 1; else hi = mid } return lo - 1 }
  const entry = i => i < 0 || i >= n ? null : { c0: C(i, 0), c1: C(i, 1), t0: laid.T[i], t1: laid.more[i], kind: C(i, 5) }
  const at = (key, x) => {
    const i = find(key, x); const [a, b] = [entry(i), entry(i + 1)]
    const to = key === 'c' ? 'c1' : 't1'
    const small = a && b && b.c0 - a.c1 <= TIMING.gap && b.t0 - a.t1 <= TIMING.rest
    return { on: a && x < a[to] ? a : small ? key === 'c' ? b : a : null, before: a, after: b }
  }
  const secs = c => { const { before: a, after: b } = at('c', c); return a && c < a.c1 ? a.t0 + (c - a.c0) / (a.c1 - a.c0) * (a.t1 - a.t0) : a ? a.t1 : b.t0 }
  const off = used.map(p => Math.abs(secs(p.c) - p.T))
  if (laid.sure < TIMING.chapters) {
    const inner = used.map(p => p.T / line.total).filter(x => x >= TIMING.edge && x <= 1 - TIMING.edge)
    if (inner.length < 2 || Math.max(...inner) - Math.min(...inner) < TIMING.apart || off.some(x => x > TIMING.close)) return null
  } else {
    const against = off.filter(x => x > TIMING.shown).length
    if (against > 1 && against > used.length / 2) return null
  }
  // what it says inside a chapter has to be possible too
  const some = Array.from({ length: Math.min(n, TIMING.tries) }, (_, k, all = Math.min(n, TIMING.tries)) => { const e = entry(Math.floor((k + 0.5) * n / all)); return { id: k, c: e.c0, T: e.t0, at: k } })
  if (weigh(some, { pairs: book.pairs, ends, rate, usual, one }).used.length < some.length * TIMING.kept) return null
  return { n, kind: single * 2 > n ? 1 : 2, at }
}
