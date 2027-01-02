// A place in a book and its place in the recording: what lies between known points is reckoned as a straight line, and is said as a
// span, never as a point. Pure. The pairing is bookpair.js's; nothing here is stored, and nothing here writes a place.
//
// THE SPAN is where the place lies 9 times in 10: nothing at a known point, widest halfway between two. Measured at chapter ends
// of public-domain readings: 3.7 * L^0.70 seconds for L minutes between two points, one person reading. Where several read, or
// nobody knows how many, it is 2.5 times that.
import { PAIR, pairBook, usualRate } from './bookpair.js'
import { placeAt, timeline } from './books.js'
import { placesIn, weigh } from './pairplaces.js'
import { fitTiming } from './timingfit.js'

export const SPAN = { at: 3.7, power: 0.7, many: 2.5, pages: 3, near: 120, slip: 1.5, pad: 8, most: 120 }
const MANY = /,|;|&|\/|\band\b|\bund\b|\bet\b|various|full cast|several|volunteers|librivox|multiple|divers/i
/** Is it one person who reads it aloud, as far as its own tags say? */
export const oneReader = name => !!name && !MANY.test(name)
/** Seconds, 9 times in 10, in the middle of so many minutes between two known points. */
export const errorOf = (minutes, one) => SPAN.at * Math.max(0, minutes) ** SPAN.power * (one ? 1 : SPAN.many)
/** The same a fraction f of the way from one point to the next. */
export const halfAt = (minutes, f, one) => errorOf(minutes, one) * 2 * Math.sqrt(Math.max(0, f * (1 - f)))

/**
 * The known points in order: [{ c, T, by: 'shown' | 'pairing', pair }]. What the reader showed goes first, the newest of it
 * before the rest; a point that would have the recording go backwards is left out.
 */
export function pointsOf (pairs, shown = [], ends = null) {
  const out = []
  const put = p => {
    let lo = 0; let hi = out.length
    while (lo < hi) { const mid = (lo + hi) >> 1; if (out[mid].c < p.c || (out[mid].c === p.c && out[mid].T < p.T)) lo = mid + 1; else hi = mid }
    const a = out[lo - 1]; const b = out[lo]
    // one time may stand at two places, and one place at two times: a chapter that is not read aloud, a part that is not in the book
    if ((a && a.T > p.T) || (b && (b.T < p.T || (b.c === p.c && b.T === p.T)))) return
    if (p.by === 'pairing' && [a, b].some(q => q?.by === 'shown' && (q.c === p.c || q.T === p.T))) return
    if (p.by === 'shown' && [a, b].some(q => q && (q.c === p.c || q.T === p.T))) return
    out.splice(lo, 0, p)
  }
  for (const p of [...shown].sort((x, y) => y.at - x.at)) put({ c: p.c, T: p.T, by: 'shown' })
  for (const x of Array.isArray(ends) ? ends : ends ? [[ends.c0, 0], [ends.c1, ends.total]] : []) put({ c: x[0], T: x[1], by: 'pairing' })
  for (const [n, p] of pairs.entries()) {
    put({ c: p.c0, T: p.t0, by: 'pairing', pair: n })
    put({ c: p.c1, T: p.t1, by: 'pairing', pair: n })
  }
  return out
}

/**
 * Seconds of every part that are not in the book: music, or "chapter one, read by". All parts together show it, as the time that
 * is there however short a chapter is. 0 where they are too few, or where it could as well be nothing.
 */
export function padOf (pairs) {
  const of = pairs.filter(q => q.i1 - q.i0 === 1 && q.j1 - q.j0 === 1 && q.secs >= 60)
  if (of.length < 8) return 0
  // a long chapter strays further from its line than a short one, and counts less
  const w = of.map(q => q.chars ** (-2 * SPAN.power)); const all = w.reduce((a, b) => a + b, 0)
  const mean = f => of.reduce((n, q, i) => n + w[i] * f(q), 0) / all
  const mc = mean(q => q.chars); const ms = mean(q => q.secs)
  const wide = mean(q => (q.chars - mc) ** 2)
  if (!wide) return 0
  const slope = mean(q => (q.chars - mc) * (q.secs - ms)) / wide
  const pad = ms - slope * mc
  const left = mean(q => (q.secs - pad - slope * q.chars) ** 2) * of.length / (of.length - 2)
  const unsure = Math.sqrt(left / of.length * (1 + mc * mc / wide))
  return pad > SPAN.pad && pad > 2 * unsure ? Math.min(pad, SPAN.most) : 0
}

/**
 * A book and its recording, as far as Mote knows them now.
 * facts: { n, toc, s } (bookplace.js); v: the recording (catalog.js); lang: [the book's, the recording's]; row: what the reader
 * answered, [answer, at, changes?] of bookmarks.js `p`; shown: its `a`, the places the reader showed;
 * timing: what the book says of its own (timingfit.js timingOf()), or null.
 * -> { pad: padOf(), state, lang, reason, ask, book (pairBook()), one: one person reads it, total: seconds, points, answer }
 *   state 'go'     a place in one has a place in the other
 *         'ask'    the reader has to say first whether the two go together
 *         'apart'  each keeps its own place; reason: also 'by-hand'
 *   timed: the book's own timing, where it goes with this recording (timingfit.js fitTiming()), else null
 *   places: what was shown, as pairplaces.js has it: { used, left }; rate: characters a second
 */
export function createPair ({ facts, v, lang = ['', ''], row = null, shown = [], timing = null }) {
  const book = pairBook({ facts, v, lang, hand: row?.[2] })
  const line = timeline(v.chapters)
  const answer = row?.[0] ?? null
  const out = { state: 'apart', lang, hand: row?.[2] ?? '', reason: book.reason, ask: book.ask, book, one: oneReader(v.narrator), total: line?.total ?? 0, points: [], answer, v, n: facts.n, shown: 0, places: { used: [], left: [] }, rate: 0, pad: 0, timed: null }
  // no answer lifts these
  if (book.reason === 'language' || book.reason === 'unknown') return out
  if (answer === 0) return { ...out, reason: 'by-hand' }
  const body = book.T.filter(t => t.kind !== 'never')
  const ends = { c0: body[0]?.c0 ?? 0, c1: body.at(-1)?.c1 ?? facts.n, total: out.total }
  out.rate = book.pairs.length ? book.rate : (ends.c1 - ends.c0) / out.total
  const given = placesIn(shown, v, facts.n)
  // another edition: only what a name pairs. The same words: what is paired, or, where that is nothing, both ends
  const named = answer === 2 ? book.pairs.filter(p => p.name === 1 || p.byHand) : book.pairs
  const pad = padOf(named)
  const { pairs, alone = null, ...places } = answer === 2 ? { pairs: named, used: [], left: given } : weigh(given, { pairs: book.reason === 'one-piece' ? [] : named, ends, rate: out.rate, usual: usualRate(lang[0] || lang[1]), one: out.one, pad, weak: !!book.reason && !row?.[2] })
  out.places = places; out.shown = places.used.length
  // not where the reader called it another edition, nor over two that the lengths have kept apart
  if (answer !== 2 && (!book.reason || book.reason === 'one-piece' || answer === 1)) out.timed = fitTiming({ timing, v, book, lang: lang[0] || lang[1], ends, rate: out.rate, one: out.one, used: places.used })
  if (out.timed && (!book.reason || book.reason === 'one-piece')) return { ...out, state: 'go', reason: null, pairs, pad, points: pointsOf(pairs, places.used) }
  if (book.reason === 'one-piece') return out.shown ? { ...out, state: 'go', reason: null, points: pointsOf([], places.used, ends) } : out
  if (answer == null && !out.shown) {
    if (book.reason) return out
    if (book.ask.length) return { ...out, state: 'ask' }
  }
  if (alone) return { ...out, state: 'go', reason: null, pairs, rate: alone.rate, points: pointsOf([], places.used, alone.ends) }
  return { ...out, state: 'go', reason: null, pairs, pad, points: pointsOf(pairs, places.used, pairs.length || answer === 2 ? null : ends) }
}

// The two points around a place. key: 'c' or 'T'
function around (points, key, x) {
  let lo = 0; let hi = points.length
  while (lo < hi) { const mid = (lo + hi) >> 1; if (points[mid][key] <= x) lo = mid + 1; else hi = mid }
  // the end of everything still belongs to the stretch before it
  if (lo === points.length) while (lo > 1 && points[lo - 1][key] === x) lo--
  return [points[lo - 1] ?? null, points[lo] ?? null]
}

// Beside what the book's timing speaks of: the two sides of the hole, or the stretch itself where that is too long to be one place.
// null where the one goes on and the other does not: that is not read aloud, or not in the book
function between ({ on, before, after }, rate) {
  const [a, b] = on ? [[on.c0, on.t0], [on.c1, on.t1]] : before && after ? [[before.c1, before.t1], [after.c0, after.t0]] : []
  return a && Math.abs(Math.log((b[0] - a[0]) / (b[1] - a[1]) / rate)) <= Math.LN2 ? [a, b].map(([c, T]) => ({ c, T, by: 'timing' })) : null
}

/**
 * A place, given by { c } characters into the book or { T } seconds into the recording, in both.
 * -> { degree: 'about' | 'chapter' | 'beside' | 'guess', exact?: 'paragraph' | 'sentence', c, T, half: seconds, halfChars, pair: the pair it lies in or null, c0, t0: where that begins }, null when the two are not together.
 * 'beside': what is there has no place in the other; c and T are where the next begins. 'chapter': the nearest beginning is all that is known, and c or T is that beginning. 'guess': there is not even that.
 */
export function reckon (p, { c = null, T = null }) {
  if (p.state !== 'go') return null
  const key = c != null ? 'c' : 'T'
  const x = c ?? T
  const pairs = p.pairs ?? []
  const pair = pairs.find(q => key === 'c' ? x >= q.c0 && x < q.c1 : x >= q.t0 && x < q.t1) ?? pairs.findLast(q => key === 'c' ? x === q.c1 : x === q.t1) ?? null
  const said = p.timed?.at(key, x)
  if (said?.on?.kind) {
    const { c0, c1, t0, t1, kind } = said.on
    const f = Math.max(0, Math.min(1, key === 'c' ? (x - c0) / (c1 - c0) : (x - t0) / (t1 - t0)))
    return { degree: 'about', exact: kind === 1 ? 'sentence' : 'paragraph', c: Math.min(c1 - 1, Math.round(c0 + f * (c1 - c0))), T: t0 + f * (t1 - t0), half: 0, halfChars: 0, pair, c0, t0, lo: { c: c0, T: t0, by: 'timing' }, hi: { c: c1, T: t1, by: 'timing' } }
  }
  const [a, b] = (said && between(said, p.rate)) ?? around(p.points, key, x)
  const known = a && b && b.c > a.c && b.T > a.T && (pair || a.by === 'timing' || a.by === 'shown' || b.by === 'shown' || !pairs.length)
  if (known) {
    // what is not in the book stands before the words or behind them, nobody knows which: half of it is taken for before
    // and at a place the reader showed there is none of it
    const [head, tail] = [pair && a.by === 'pairing' && a.T === pair.t0, pair && b.by === 'pairing' && b.T === pair.t1]
    const all = head || tail ? Math.min(p.pad, (b.T - a.T) / 4) : 0
    const pad = head ? all : 0
    const t0 = a.T + pad / 2
    const f = key === 'c' ? (x - a.c) / (b.c - a.c) : Math.max(0, (x - t0) / (b.T - t0))
    const rate = (b.c - a.c) / (b.T - t0)
    const half = halfAt((b.T - a.T) / 60, f, p.one) + all / 2 * (head && tail ? 1 : head ? 1 - f : f)
    const at = { c: Math.round(a.c + f * (b.c - a.c)), T: t0 + f * (b.T - t0), half, halfChars: half * rate, pair, c0: a.c, t0: a.T, lo: a, hi: b }
    const close = a.by === 'shown' && b.by === 'shown' && b.T - a.T < SPAN.near && Math.abs(Math.log(rate / p.rate)) <= Math.log(SPAN.slip)
    if (p.answer !== 2 && (!pair?.doubt || a.by !== 'pairing' || b.by !== 'pairing') && 2 * at.halfChars <= SPAN.pages * PAIR.page) return { degree: 'about', ...(close && { exact: 'paragraph' }), ...at }
    if (pair) return { ...at, degree: 'chapter', c: pair.c0, T: pair.t0, c0: pair.c0, t0: pair.t0 }
    return { ...at, degree: 'guess' }
  }
  // beside every pair: it goes on with the next one. lost: on the other side too something stands there that nothing was paired with,
  // and it may be that; else this is not in it
  const n = pairs.findIndex(q => (key === 'c' ? q.c0 : q.t0) > x)
  const next = pairs[n] ?? null; const last = n < 0 ? pairs.at(-1) : pairs[n - 1]
  if (!next && !last) return { degree: 'guess', c: null, T: null, half: 0, halfChars: 0, pair: null }
  const [list, i0, i1] = key === 'c' ? [p.book.A, last?.j1 ?? 0, next?.j0 ?? p.book.A.length] : [p.book.T, last?.i1 ?? 0, next?.i0 ?? p.book.T.length]
  const lost = list.slice(i0, i1).some(y => y.kind === 'body')
  return { degree: 'beside', c: next?.c0 ?? last.c1, T: next?.t0 ?? last.t1, half: 0, halfChars: 0, pair: null, next, lost, nth: (n < 0 ? pairs.length : n) - 0.5 }
}

/**
 * From the open page to the recording. c: its first character, end: its last. Somewhere on the page is where the reader is, so the
 * recording starts with the page's first words, and earlier where the span is wider than half a page: a little before the place
 * rather than after it.
 * -> { degree, exact, T: where it starts, from, to: characters between which that lies, 9 times in 10, back: characters the
 * beginning of the chapter lies before the page }
 */
export function listenAt (p, c, end = c) {
  const at = reckon(p, { c })
  if (!at || at.degree === 'guess' || at.degree === 'beside') return at
  if (at.degree === 'chapter') return { ...at, from: null, to: null, back: c - at.c }
  const open = at.exact === 'sentence' && p.timed.at('c', c)
  if (open) { // the first sentence that begins on the page, else the one that fills it
    const s = open.on.c0 < c && open.after?.c0 <= end && open.after.kind === 1 ? open.after : open.on
    return { ...at, c: s.c0, T: s.t0, c0: s.c0, t0: s.t0, from: s.c0, to: s.c1, back: 0 }
  }
  const floor = at.pair?.c0 ?? at.c0
  const want = Math.max(floor, Math.min(c, Math.round((c + end) / 2 - at.halfChars)))
  const start = reckon(p, { c: want })
  return { ...start, pair: at.pair ?? start.pair, from: Math.max(0, Math.round(want - start.halfChars)), to: Math.min(p.n, Math.round(want + start.halfChars)), back: 0 }
}

/** From the recording to the page. -> { degree, exact, c: where the book is opened, the start of the span, mid: the middle of it, from, to, until: where a sentence ends, in seconds, part: how far into the chapter, 0 to 1 } */
export function readAt (p, T) {
  const at = reckon(p, { T })
  if (!at || at.degree === 'guess' || at.degree === 'beside') return at
  if (at.degree === 'chapter') return { ...at, from: null, to: null, part: (T - at.pair.t0) / (at.pair.t1 - at.pair.t0) }
  if (at.exact && at.lo.by === 'timing') return { ...at, c: at.c0, mid: at.c, from: at.c0, to: at.hi.c, until: at.hi.T, part: null }
  const from = Math.max(at.c0, Math.round(at.c - at.halfChars))
  return { ...at, c: from, mid: at.c, from, to: Math.min(at.hi.c, Math.round(at.c + at.halfChars)), part: null }
}

/** Seconds into the recording as a place the player takes: { at, t }. */
export const playerPlace = (p, T) => placeAt(p.v.chapters, T)

/**
 * How the two places stand. c: read to here, T: heard to here. -> { is: 'same' | 'read' | 'heard': which is further on, chapters,
 * pages: by how many }, null where Mote cannot tell.
 */
export function compare (p, c, T) {
  const at = p.state === 'go' ? reckon(p, { T }) : null
  if (!at || at.degree === 'guess') return null
  const mine = reckon(p, { c })
  const pairs = p.pairs ?? []
  const nth = x => x.nth ?? (x.pair ? pairs.indexOf(x.pair) : -1)
  const [a, b] = [nth(mine), nth(at)]
  if (mine.degree === 'beside' || at.degree === 'beside') {
    // one of them in what the other does not have
    const d = mine.c - at.c
    if (a === b || Math.abs(d) <= PAIR.page) return { is: 'same' }
    return { is: a > b ? 'read' : 'heard', chapters: Math.floor(Math.abs(a - b)), pages: Math.max(1, Math.round(Math.abs(d) / PAIR.page)) }
  }
  if (at.degree === 'chapter' || mine.degree === 'chapter') {
    if (a < 0 || b < 0) return null
    if (a === b) {
      // in one chapter, and no more is known than that: only what is wider than the span is a difference
      const heard = at.pair.c0 + (T - at.pair.t0) / (at.pair.t1 - at.pair.t0) * (at.pair.c1 - at.pair.c0)
      const d = c - heard
      const half = halfAt((at.pair.t1 - at.pair.t0) / 60, 0.5, p.one) * (at.pair.c1 - at.pair.c0) / (at.pair.t1 - at.pair.t0)
      return p.answer === 2 ? null : Math.abs(d) <= Math.max(half, PAIR.page) ? { is: 'same' } : { is: d > 0 ? 'read' : 'heard', chapters: 0, pages: Math.round(Math.abs(d) / PAIR.page) }
    }
    return { is: a > b ? 'read' : 'heard', chapters: Math.abs(a - b), pages: 0 }
  }
  const d = c - at.c
  if (Math.abs(d) <= Math.max(at.halfChars, PAIR.page)) return { is: 'same' }
  // chapters of the book, not files: several may be in one
  const T0 = p.book.T.filter(t => t.kind === 'body')
  const of = x => T0.findLastIndex(t => t.c0 <= x)
  return { is: d > 0 ? 'read' : 'heard', chapters: Math.abs(of(c) - of(at.c)), pages: Math.max(1, Math.round(Math.abs(d) / PAIR.page)) }
}
