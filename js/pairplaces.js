// The places a reader showed of a book and its recording (**this is the place**): these words, that second. Which of them can be
// reckoned from. One that is wrong, a slip or from another edition, must not spoil the others, so what does not go with the chapters
// and with the rest is left out, and said. Pure; bookmarks.js `a` keeps them, bookspan.js reckons from them.
import { errorOf, halfAt } from './bookspan.js'
import { placeAt, timeline } from './books.js'

export const SHOW = {
  near: 30, // seconds: one shown again so close to another stands for it
  same: 400, // and so many characters
  for: 600, // seconds after a switch in which the reader may say where the words heard last are
  slack: 90, // seconds a place may be off however short the chapter is
  wide: 3, // times the span that is right 9 times in 10: beyond that it is no reading any more
  ends: 0.08, // of a recording in one piece: what stands before and behind the words, nobody knows
  pace: 0.05, // and so the pace is not known better than this
  seeds: 12, // the newest places that are asked for a pace of their own
  other: 1.3, // times slower or faster than the usual one that pace may be
  two: 1.15, // and where there are only two of them, which always have one
  apart: 600 // characters two places lie apart at least when they bear each other out
}

/** Rows of bookmarks.js `a` -> [{ id, c, T, at }], without those of a file the recording has no more or past the book's end. */
export function placesIn (rows, v, n) {
  const line = timeline(v.chapters)
  const first = v.chapters[0]?.ref.h
  return (line ? rows : []).map(([id, c, file, t, at]) => ({ id, c, at, t, n: v.chapters.findIndex(x => x.ref.h === first && x.ref.i === file) }))
    .filter(p => p.n >= 0 && p.c <= n && p.t <= v.chapters[p.n].dur + 1)
    .map(({ id, c, at, t, n: k }) => ({ id, c, at, T: line.starts[k] + t }))
}
/** Where seconds into a recording lie in its files: { file, t }; null in a file of another torrent than the first, which `a` cannot name. */
export function fileAt (v, T) {
  const { at, t } = placeAt(v.chapters, T)
  const ref = v.chapters[at]?.ref
  return ref && ref.h === v.chapters[0].ref.h ? { file: ref.i, t: Math.round(t * 10) / 10 } : null
}

/**
 * places: placesIn(); pairs: what bookpair.js paired; ends: { c0, c1, total }; rate: characters a second; usual: the same as somebody reads in this language; one: one person reads;
 * pad: bookspan.js padOf(); weak: Mote did not trust the pairing, and has it only because the reader said that the two go together.
 * -> { used: those to reckon from, left: those left out, pairs: without what the used ones speak against; alone: { rate, ends: of
 *      both the points [c, T] that go with the places }, where they are used instead of all pairs }
 *
 * A place goes with the chapters when it lies where the lengths have it, give or take. One that does not counts only when another
 * such place bears it out: then the pairing is wrong there, and not the reader twice. Of what is left the longest row in which book
 * and recording both go on, at about the pace of the reading, is used; of two as long the one that lies
 * nearer to where the lengths have it, and then the newer one. A weak pairing counts for less than that: where more places go
 * together at one pace than go with it, it is given up.
 */
export function weigh (places, { pairs = [], ends, rate, usual = rate, one, pad = 0, weak = false }) {
  const loose = secs => SHOW.wide * errorOf(secs / 60, one)
  // how far from it, as a part of what is let through: 1 and more is too far
  const inPair = (q, p) => {
    const f = Math.max(0, Math.min(1, (p.c - q.c0) / Math.max(1, q.c1 - q.c0)))
    const T = q.t0 + f * (q.t1 - q.t0)
    const over = Math.max(0, q.c0 - p.c, p.c - q.c1) / rate
    return (Math.abs(p.T - T) + over) / Math.max(SHOW.slack, pad + 60, SHOW.wide * halfAt((q.t1 - q.t0) / 60, f, one))
  }
  const far = p => {
    if (!pairs.length) return Math.abs(p.T - (p.c - ends.c0) / rate) / (loose(ends.total) + SHOW.ends * ends.total)
    const best = Math.min(...pairs.map(q => inPair(q, p)))
    if (best <= 1) return best
    const byC = pairs.find(q => p.c >= q.c0 && p.c < q.c1); const byT = pairs.find(q => p.T >= q.t0 && p.T < q.t1)
    if (byC || byT) return (!byC || byC.doubt) && (!byT || byT.doubt) ? 1 : 2
    // beside every pair, in the book and in the recording: between the same two of them
    return pairs.findLastIndex(q => q.c1 <= p.c) === pairs.findLastIndex(q => q.t1 <= p.T) ? 1 : 2
  }
  // a before b: may they both be right? sure: the pairing bears out both, and what lies between need not be read at one pace
  const pace = (a, b) => Math.abs((b.T - a.T) - (b.c - a.c) / rate) <= Math.max(45, loose(b.T - a.T) + (pairs.length ? 0 : SHOW.pace * (b.T - a.T)))
  const goes = (a, b) => b.c > a.c && b.T > a.T && ((pairs.length > 0 && a.fits && b.fits) || pace(a, b))
  const all = places.map(p => { const x = far(p); return { ...p, far: x, fits: x <= 1 } }).sort((a, b) => a.c - b.c || a.T - b.T)
  const backed = p => all.some(q => !q.fits && Math.abs(q.c - p.c) >= SHOW.apart && Math.abs(q.T - p.T) <= 3600 && (q.c < p.c ? goes(q, p) : goes(p, q)))
  const row = all.filter(p => p.fits || backed(p))
  const worth = new Map([...row].sort((a, b) => a.at - b.at).map((p, i) => [p, 1 - Math.min(1, p.far) / (row.length + 1) + i * 1e-6]))
  const used = longest(row, goes, p => worth.get(p))
  const own = weak ? together(all, used.length, { rate, usual, ends, loose }) : null
  if (own) return { used: own.used, left: all.filter(p => !own.used.includes(p)), pairs: [], alone: own }
  const against = q => used.some(p => !p.fits && ((p.c >= q.c0 && p.c < q.c1) || (p.T >= q.t0 && p.T < q.t1)) && inPair(q, p) > 1)
  return { used, left: all.filter(p => !used.includes(p)), pairs: used.some(p => !p.fits) ? pairs.filter(q => !against(q)) : pairs }
}

// Of places in the book's order the row that is worth most, in which each goes with the one before it.
function longest (row, goes, worth) {
  const best = []
  row.forEach((p, i) => {
    best[i] = { sum: worth(p), by: -1 }
    for (let k = 0; k < i; k++) if (goes(row[k], p) && best[k].sum + worth(p) > best[i].sum) best[i] = { sum: best[k].sum + worth(p), by: k }
  })
  let at = best.reduce((m, x, i) => m < 0 || x.sum > best[m].sum ? i : m, -1)
  const out = []
  for (; at >= 0; at = best[at].by) out.push(row[at])
  return out.reverse()
}

// More than `than` places that lie on one line, at a pace somebody reads at: { used, rate, ends }, or null.
// The whole recording's pace is not this book's where it holds several books: the usual one counts as well.
function together (all, than, { rate, usual, ends, loose }) {
  const asked = [...all].sort((a, b) => b.at - a.at).slice(0, SHOW.seeds).sort((a, b) => a.c - b.c)
  let got = null
  for (const [i, a] of asked.entries()) {
    for (const b of asked.slice(i + 1)) {
      const own = (b.c - a.c) / (b.T - a.T)
      const off = Math.min(...[rate, usual].map(x => Math.abs(Math.log(own / x)))) // not a number, and so never small, where it goes backwards
      if (b.c - a.c < SHOW.apart || !(off <= Math.log(SHOW.other))) continue
      const used = longest(all, (x, y) => y.c > x.c && y.T > x.T && Math.abs((y.T - x.T) - (y.c - x.c) / own) <= Math.max(45, loose(y.T - x.T)), () => 1)
      if (used.length < 2 || used.length <= than || (used.length === 2 && off > Math.log(SHOW.two))) continue
      if (!got || used.length > got.used.length || (used.length === got.used.length && off < got.off)) got = { used, rate: own, off }
    }
  }
  if (!got) return null
  // do the two begin together, and end together? An omnibus and a recording of one of its books do not
  const [first, last] = [got.used[0], got.used.at(-1)]
  const fits = (chars, secs) => chars >= 0 && secs >= 0 && Math.abs(secs - chars / got.rate) <= loose(secs) + SHOW.ends * secs + SHOW.slack
  return { used: got.used, rate: got.rate, ends: [fits(first.c - ends.c0, first.T) && [ends.c0, 0], fits(ends.c1 - last.c, ends.total - last.T) && [ends.c1, ends.total]].filter(Boolean) }
}
