// A book and its recording, put together from what the library, the reader and this browser's documents know. It reads both
// places and writes neither: all it ever writes is what the reader said of the two together, an answer and the places shown
// (bookmarks.js `p` and `a`).
import { createPair } from './bookspan.js'
import { markId, putShown, setAnswer, takeAway } from './bookmarks.js'
import { SHOW, fileAt, placesIn } from './pairplaces.js'
import { bookTime } from './books.js'

/** A recording is named by its torrent and its first file: a torrent can hold several. */
export const recordingKey = v => v.chapters[0].ref.h + ':' + v.chapters[0].ref.i

/** Where a book was heard to: { T: seconds into the recording, null where that is not known, at: when, started, finished }. */
export function heardTo (b) {
  const p = b.progress
  return { T: p.started ? bookTime(b.chapters, p.at, p.t) : null, at: b.versions[0]?.lastPlayed || 0, started: p.started, finished: p.finished }
}

/** marks: markstore.js. */
export function createPairs ({ marks, now = Date.now }) {
  const made = new Map() // file and recording -> the last pairing, and what it was made from
  const file = ref => ({ b: ref.h, i: ref.i })
  const rowsOf = (v, ref) => marks.read(file(ref))?.a?.[recordingKey(v)] ?? []
  // make(doc, seen) -> { ok, doc }. -> a promise of whether it is stored; what could not be is taken back out of memory
  async function change (ref, make, undo) {
    let ok = false
    marks.change(file(ref), (d, seen) => { const r = make(d, seen); ok = r.ok; return r.ok ? r.doc : null })
    if (ok && await marks.kept(file(ref))) return true
    if (ok) marks.change(file(ref), (d, seen) => { const r = undo(d, seen); return r.ok ? r.doc : null })
    return false
  }
  const put = (v, rows) => (d, seen) => rows.reduce((out, [, c, i, t]) => out.ok ? putShown(out.doc, recordingKey(v), { id: markId(), c, file: i, t }, now(), seen) : out, { ok: true, doc: d })
  const away = (v, ref, ids) => d => { const rows = rowsOf(v, ref).filter(r => ids.includes(r[0])); return rows.length ? takeAway(d, rows.map(r => ({ id: r[0], at: r[4] })), now()) : { ok: false } }
  return {
    /** ref: the file that is read; facts: what the reader counted in it (bookplace.js readText), or null; lang: its language; timing: timingfit.js timingOf(). -> bookspan.js createPair(), or null */
    of (v, ref, facts, lang = ['', ''], timing = null) {
      if (!facts || !v?.chapters.length) return null
      const rec = recordingKey(v)
      const kept = marks.read(file(ref))
      const row = kept?.p?.[rec] ?? null; const shown = kept?.a?.[rec] ?? []
      const sig = JSON.stringify([timing?.at ?? 0, facts.f, facts.n, facts.toc.length, lang, row, shown, v.narrator, v.marks.map(m => [m.at, m.t, m.title]), v.chapters.map(c => [c.ref.i, c.dur, c.title])])
      const k = ref.h + ':' + ref.i + '|' + rec
      const was = made.get(k)
      if (was?.sig === sig) return was.pair
      const pair = createPair({ facts, v, lang, row, shown, timing })
      made.delete(k); made.set(k, { sig, pair })
      if (made.size > 8) made.delete(made.keys().next().value)
      return pair
    },
    /** hand: bookpair.js, the chapters paired by hand; left out: they stay as they are */
    answer (v, ref, answer, hand = null) {
      const rec = recordingKey(v)
      hand ??= marks.read(file(ref))?.p?.[rec]?.[2] ?? ''
      marks.change(file(ref), (d, seen) => setAnswer(d, rec, answer, hand, now(), seen))
    },
    /**
     * **this is the place**: c characters into the book are T seconds into the recording. One shown close by goes for it.
     * -> a promise of { id, undo(): puts back how it was }, null when it could not be kept
     */
    async show (v, ref, n, c, T) {
      const at = fileAt(v, T)
      if (!at || !(c >= 0) || c > n) return null
      const near = placesIn(rowsOf(v, ref), v, n).filter(p => Math.abs(p.T - T) < SHOW.near || Math.abs(p.c - c) < SHOW.same).map(p => p.id)
      const were = rowsOf(v, ref).filter(r => near.includes(r[0]))
      const id = markId()
      const back = (d, seen) => { const r = takeAway(d, [{ id, at: d.a?.[recordingKey(v)]?.find(x => x[0] === id)?.[4] }], now()); return r.ok ? put(v, were)(r.doc, seen) : r }
      const make = (d, seen) => {
        const r = near.length ? away(v, ref, near)(d) : { ok: true, doc: d }
        const put = r.ok ? putShown(r.doc, recordingKey(v), { id, c, ...at }, now(), seen) : r
        // the oldest goes where there is no more room: undo brings it back too
        if (put.ok) were.push(...(r.doc.a?.[recordingKey(v)] ?? []).filter(x => !put.doc.a[recordingKey(v)].some(y => y[0] === x[0])))
        return put
      }
      return await change(ref, make, back) ? { id, undo: () => change(ref, back, d => ({ ok: true, doc: d })) } : null
    },
    /** One or several of them go, also those another device showed. -> a promise of whether that is stored */
    forget (v, ref, ids) {
      const were = rowsOf(v, ref).filter(r => ids.includes(r[0]))
      return change(ref, away(v, ref, ids), put(v, were))
    }
  }
}
