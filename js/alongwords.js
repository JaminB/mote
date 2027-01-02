// Listening with the pages open: when a page may turn by itself, what the sound asks of the open page now, and the words of the
// bar. Pure; readalong.js draws it and the reader turns. A span is all that is known: a page is turned when the middle of it is
// past the page, never for a sentence.
import { fmtTime } from './format.js'
import { readAt } from './bookspan.js'
import { PAIR_TEXT, soundName } from './pairwords.js'

export const ALONG = {
  begins: 120, // seconds after its start for which a chapter "begins"
  near: 30, // seconds from where the sound was sent: it has arrived
  wait: 5000, // ms until it counts as arrived anyway
  gap: 4000, // ms between two files of one recording in which the bar stays
  start: 20000, // ms the bar waits for a recording that does not start
  again: 700, // ms after a page turned by itself in which a press for the next one is taken as the same turn
  redraw: 30, // characters the span moves before it is drawn again: half a line
  step: 30, // seconds of the two buttons
  high: 64 // of the bar, in pixels (style.css .ralong)
}
export const ALONG_TEXT = {
  listen: 'listen, and the pages turn',
  stay: 'listen, and the page stays',
  turns: 'the pages turn by themselves',
  stays: 'the page stays where you put it',
  again: 'follow again',
  follow: 'listen, and the text follows',
  follows: 'the text follows',
  turn: 'turn to it',
  retry: 'try again',
  starts: 'starting\u2026',
  shut: 'Close this bar. The sound goes on.'
}

/** Pages turn by themselves only where the span is under a page, or the sentence is known. at: bookspan.js readAt() or listenAt(); room: characters on a page. */
export const mayTurn = (at, room) => at?.exact === 'sentence' || (at?.degree === 'about' && at.from != null && at.to - at.from < room)

/**
 * What the sound asks of the open page. p: bookspan.js createPair() or null; T: seconds into the recording; page: { c, end } of the
 * open page or null; room: characters on a page; led: the pages follow; put: the
 * reader chose that the page stays, so following is not offered.
 * -> { label: the degree, text: what the page does, begins: a chapter does, which is said instead of both, act: 'again' | 'turn' | null, c: where act or the turn
 *      leads, turn: the page turns by itself now, span: { from, to, exact } to be marked, or null, until: where that ends, in seconds, or null }
 */
export function alongStep ({ p, T, page, room, led, put = false }) {
  const out = { label: '', text: ALONG_TEXT.stays, begins: false, act: null, c: null, turn: false, span: null, until: null }
  const at = p?.state === 'go' && T != null ? readAt(p, T) : null
  if (!at) return out
  const about = at.degree === 'about'
  if (about) {
    out.label = PAIR_TEXT[at.exact ?? 'about']
    out.until = at.until ?? null
    out.span = { from: at.from, to: at.to, exact: at.exact }
  } else if (at.degree === 'chapter') out.label = PAIR_TEXT.chapter
  else if (at.degree === 'beside') out.label = at.lost ? 'not found in the book' : PAIR_TEXT.notThere
  else if (p.shown) out.label = PAIR_TEXT.far
  const turns = mayTurn(at, room); const c = turns ? Math.min(at.mid, p.n - 1) : null
  // on: the middle is past the page. Back, which only the listener brings about: the whole span is before it
  if (turns && led) return { ...out, text: at.exact === 'sentence' ? ALONG_TEXT.follows : at.exact ? '' : ALONG_TEXT.turns, c, turn: !page || c > page.end || at.to < page.c }
  // a chapter has just begun, and the page is still before it
  const pair = about || at.degree === 'chapter' ? at.pair : null
  if (pair && at.exact !== 'sentence' && page && page.end < pair.c0 && T - pair.t0 < ALONG.begins) return { ...out, text: '', begins: true, act: 'turn', c: pair.c0 }
  if (turns && !put) return { ...out, text: '', act: 'again', c }
  return out
}

/** "Chapter 1 · 1:05 of 4:52", and how much of that part is over, 0 to 1. total: where nothing of the recording is known. */
export function playsWords (p, T, total = 0) {
  const A = p?.book.A ?? []
  const j = A.length > 1 ? A.findLastIndex(a => a.t0 <= T) : -1
  const [t0, t1] = j < 0 ? [0, p?.total || total] : [A[j].t0, A[j].t1]
  const name = j < 0 ? '' : soundName(p, j)
  const time = fmtTime(Math.max(0, T - t0)) + (t1 > t0 ? ' of ' + fmtTime(t1 - t0) : '')
  return { text: (name && name[0].toUpperCase() + name.slice(1) + ' \u00b7 ') + time, part: t1 > t0 ? Math.min(1, Math.max(0, (T - t0) / (t1 - t0))) : 0 }
}
export const beginsWords = chapter => (chapter || 'The next chapter') + ' begins.'
