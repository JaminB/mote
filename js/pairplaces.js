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
 * places: placesIn(); pairs: what bookpair.js paired; ends: { c0, c1, total }; rate: characters a second; one: one person reads;
 * pad: bookspan.js padOf().
 * -> { used: those to reckon from, left: those left out, pairs: without what the used ones speak against }
 *
 * A place goes with the chapters when it lies where the lengths have it, give or take. One that does not counts only when another
 * such place bears it out: then the pairing is wrong there, and not the reader twice. Of what is left the longest row in which book
 * and recording both go on, at about the pace of the reading, is used; of two as long the one that lies
 * nearer to where the lengths have it, and then the newer one.
 */
export function weigh (places, { pairs = [], ends, rate, one, pad = 0 }) {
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
  const best = []
  row.forEach((p, i) => {
    best[i] = { sum: worth.get(p), by: -1 }
    for (let k = 0; k < i; k++) if (goes(row[k], p) && best[k].sum + worth.get(p) > best[i].sum) best[i] = { sum: best[k].sum + worth.get(p), by: k }
  })
  let at = best.reduce((m, x, i) => m < 0 || x.sum > best[m].sum ? i : m, -1)
  const taken = new Set()
  for (; at >= 0; at = best[at].by) taken.add(row[at])
  const used = [...taken].reverse()
  const against = q => used.some(p => !p.fits && ((p.c >= q.c0 && p.c < q.c1) || (p.T >= q.t0 && p.T < q.t1)) && inPair(q, p) > 1)
  return { used, left: all.filter(p => !taken.has(p)), pairs: used.some(p => !p.fits) ? pairs.filter(q => !against(q)) : pairs }
}
