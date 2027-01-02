// A book and its recording, put together from what the library, the reader and this browser's documents know. It reads both
// places and writes neither: all it ever writes is an answer of the reader's (bookmarks.js `p`).
import { createPair } from './bookspan.js'
import { setAnswer } from './bookmarks.js'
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
  return {
    /** ref: the file that is read; facts: what the reader counted in it (bookplace.js readText), or null; lang: its language. -> bookspan.js createPair(), or null */
    of (v, ref, facts, lang = ['', '']) {
      if (!facts || !v?.chapters.length) return null
      const rec = recordingKey(v)
      const kept = marks.read(file(ref))
      const row = kept?.p?.[rec] ?? null; const shown = kept?.a?.[rec] ?? []
      const sig = JSON.stringify([facts.f, facts.n, facts.toc.length, lang, row, shown, v.narrator, v.marks.length, v.chapters.map(c => [c.ref.i, c.dur, c.title])])
      const k = ref.h + ':' + ref.i + '|' + rec
      const was = made.get(k)
      if (was?.sig === sig) return was.pair
      const pair = createPair({ facts, v, lang, row, shown })
      made.delete(k); made.set(k, { sig, pair })
      if (made.size > 8) made.delete(made.keys().next().value)
      return pair
    },
    answer (v, ref, answer, hand = '') {
      const rec = recordingKey(v)
      marks.change(file(ref), (d, seen) => setAnswer(d, rec, answer, hand, now(), seen))
    }
  }
}
