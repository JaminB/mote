// What Mote says about a book and its recording: on the book's page, in the reader, in the question and in **check**. Every word
// keeps to what is known: a span and never a point, "most likely" and never "exactly". Pure; pairview.js and readlisten.js draw it.
import { fmtDuration, fmtTime, plural } from './format.js'
import { PAIR } from './bookpair.js'
import { reckon } from './bookspan.js'

export const PAIR_TEXT = {
  listen: 'listen from here',
  short: 'listen',
  read: 'read',
  about: 'about here',
  paragraph: 'in this paragraph',
  sentence: 'at the same sentence',
  chapter: 'by chapter',
  far: 'far from the place you showed',
  ask: 'do these two go together?',
  why: 'Mote can take you from a page to the same place in the recording, and back. For that it has to know whether both hold the same words.',
  change: 'You can change this on the book\u2019s page.',
  answers: [
    { id: 1, label: 'yes, the same words', small: 'Mote reckons the place from the lengths. It says \u201cabout here\u201d, and gets surer each time you show it the true place.' },
    { id: 2, label: 'the same book, but shortened or another edition', small: 'Mote pairs only what it can tell by name, and says \u201cby chapter\u201d.' },
    { id: 0, label: 'keep them apart', small: 'One book in the library, two places. Nothing is offered.' }
  ],
  together: 'they do go together',
  apart: 'keep them apart',
  check: 'the book and its recording',
  nothing: 'not read aloud',
  notThere: 'not in the book',
  same: 'the same place, as near as Mote can tell',
  once: 'Open the book once. Then Mote can tell how the two go together.',
  counting: 'Mote is still counting the words of this book. Press again in a moment.',
  full: 'There is no room for more changes. Take back some of them first.',
  back: 'take back my changes',
  saved: 'Changed',
  stay: 'stay here',
  tie: 'this is the place',
  ties: 'ties this second to the page you last read',
  find: 'When you have found the sentence, select it and choose \u201cthis is the place\u201d: Mote is surer from then on.',
  show: 'show a place',
  shown: 'places you showed',
  forget: 'forget',
  out: 'does not fit, left out',
  other: 'not used: another edition',
  kept: 'Kept. Near this place Mote is surer from now on.',
  unfit: 'This does not fit the chapters or the other places, so Mote leaves it out.',
  unkept: 'This place could not be kept.',
  stuck: 'This could not be undone.'
}
const cut = s => s.length > 60 ? s.slice(0, 59).trimEnd() + '\u2026' : s
const small = s => cut(s.trim()).replace(/^(Chapter|Part|Book) (?=\d+$)/, x => x.toLowerCase())
const langName = tag => { try { return new Intl.DisplayNames(['en'], { type: 'language' }).of(tag) } catch { return tag } }
const COUNT = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten']
const many = (n, what) => n === 1 ? 'a ' + what : (COUNT[n] ?? n) + ' ' + what + 's'

/** What a part of the recording is called in a sentence. */
export const soundName = (p, j) => small(p.book.A[j]?.title ?? '') || 'part ' + (j + 1)
export const textName = t => cut(t.title.trim()) || (t.before ? 'before the first chapter' : 'without a name')
const partAt = (p, T) => p.book.A.findLastIndex(a => a.t0 <= T)
/** "1:05 in chapter 1", of a recording in one piece "3:41:10". */
function timeIn (p, T) {
  const j = partAt(p, T)
  return p.book.A.length < 2 || j < 0 ? fmtTime(T) : fmtTime(T - p.book.A[j].t0) + ' in ' + soundName(p, j)
}
/** How far into a chapter, as one says it. */
export function shareWords (x) {
  const at = [[0.05, 'just begun'], [0.18, 'a little way in'], [0.29, 'about a quarter of the way in'], [0.42, 'about a third of the way in'], [0.58, 'about halfway in'], [0.71, 'about two thirds of the way in'], [0.86, 'about three quarters of the way in']]
  return at.find(a => x <= a[0])?.[1] ?? 'near its end'
}
function backWords (chars) {
  const n = Math.round(Math.abs(chars) / PAIR.page)
  if (!n) return Math.abs(chars) > 200 ? chars > 0 ? ', less than a page back from here' : ', less than a page on from here' : ''
  return ', ' + (n === 1 ? 'a page' : n + ' pages') + (chars > 0 ? ' back from here' : ' on from here')
}

/* ------------------------------------------------------------- the switch */

const SELF = 'This book says itself which words are spoken when.'
/** From the page to the recording. at: bookspan.js listenAt(). -> { label, title, text, go, other, T } */
export function listenWords (p, at) {
  if (at.degree === 'guess') return { label: p.shown ? PAIR_TEXT.far : '', title: 'Mote can only guess here.', text: p.shown ? 'The place you showed is far from this page.' : 'It knows no place near this page.', go: '', other: 'choose the place in the recording', T: null }
  if (at.degree === 'beside') {
    return {
      label: '',
      title: at.lost ? 'Mote did not find this page in the recording.' : 'This page is not read aloud.',
      text: at.next ? `The recording goes on with ${soundName(p, at.next.j0)}.` : at.lost ? '' : 'Nothing after it is read aloud either.',
      go: at.next ? 'listen from there' : '',
      other: 'choose the place in the recording',
      T: at.next ? at.T : null
    }
  }
  if (at.degree === 'chapter') {
    return {
      label: PAIR_TEXT.chapter,
      title: 'Listen from the start of this chapter',
      text: `Here Mote can only pair chapters. The recording starts at the beginning of ${soundName(p, at.pair.j0)}${backWords(at.back)}.`,
      go: 'listen from the start',
      other: 'choose the place in the recording',
      T: at.T
    }
  }
  const self = at.lo?.by === 'timing'
  if (at.exact === 'sentence') return { label: PAIR_TEXT.sentence, title: 'Listen from the marked sentence', text: `${SELF} The recording starts at ${timeIn(p, at.T)}.`, go: 'listen', other: '', T: at.T }
  const shown = at.lo?.by === 'shown' || at.hi?.by === 'shown'
  const how = self ? SELF : at.exact ? 'You showed Mote two places close by.' : at.pair && shown ? 'Mote reckons the place from its chapter and from what you showed.' : at.pair ? 'Mote paired the chapters and reckons the place inside this one from its length.' : p.shown ? 'Mote reckons the place from the one you showed.' : 'Mote reckons the place from the lengths.'
  return { label: at.exact ? PAIR_TEXT.paragraph : PAIR_TEXT.about, title: 'Listen from about here', text: `${how} The recording starts most likely ${at.exact ? 'in the tinted paragraph' : 'in the marked lines'}: at about ${timeIn(p, at.T)}.`, go: 'listen', other: '', T: at.T }
}

/** From the recording to the page. at: bookspan.js readAt(); T: where it was heard. -> { label, title, text } */
export function readWords (p, at, T) {
  if (at.degree === 'guess') return { label: p.shown ? PAIR_TEXT.far : '', title: `You were listening at ${timeIn(p, T)}.`, text: 'Mote can only guess which page that is, so this one stays.' }
  if (at.degree === 'beside') {
    return { label: '', title: `You were listening at ${timeIn(p, T)}.`, text: (at.lost ? 'Mote did not find that part in the book. ' : 'That part is not in the book. ') + (at.next ? 'This is where the next one begins.' : 'So this page stays.') }
  }
  if (at.degree === 'chapter') {
    const where = soundName(p, partAt(p, T))
    const one = at.pair.i1 - at.pair.i0 === 1 && at.part != null
    return { label: PAIR_TEXT.chapter, title: `You were listening in ${where}${one ? ', ' + shareWords((T - p.book.A[partAt(p, T)].t0) / (p.book.A[partAt(p, T)].t1 - p.book.A[partAt(p, T)].t0)) : ''}.`, text: 'This is the chapter\u2019s start.' }
  }
  if (at.exact === 'sentence') return { label: '', title: 'You were listening here.', text: '' }
  return { label: at.exact ? PAIR_TEXT.paragraph : PAIR_TEXT.about, title: `You were listening at ${timeIn(p, T)}.`, text: `That is most likely in the ${at.exact ? 'tinted paragraph' : 'marked lines'}.` }
}

/** Why the two are apart: a whole sentence. */
export function apartWords (p) {
  const takes = p.book.T.length ? p.n / PAIR.rate : 0
  switch (p.reason) {
    case 'language': return `The book is in ${langName(p.lang[0])}, the recording in ${langName(p.lang[1])}.`
    case 'shortened': return `The recording is a shortened version: ${fmtDuration(p.total)}, where the book would take about ${aboutHours(takes)}.`
    case 'lengths': return 'Their lengths do not agree.'
    case 'by-hand': return 'You said so.'
    case 'unknown': return 'Mote does not know yet how long the recording is.'
    default: return 'Mote could pair too few of their chapters.'
  }
}
function aboutHours (s) { return s >= 5400 ? Math.round(s / 3600) + 'h' : fmtDuration(Math.max(300, Math.round(s / 300) * 300)) }
/** May the reader answer that away? Not two languages, and not a length nobody knows. */
/** May a place be shown? Where the two go together as the same words, and in a recording in one piece, which has no other way in. */
export const mayShow = p => !!p && (p.reason === 'one-piece' || (p.state === 'go' && p.answer !== 2))
export const mayAnswer = p => !['language', 'unknown', 'one-piece'].includes(p.reason)
/** The card where **listen from here** is pressed and the two are apart. heard: seconds, 0 when it was not begun. */
export function apartCard (p, heard) {
  if (p.reason === 'one-piece') return { title: 'This recording is one piece without chapters, so Mote cannot find this page in it.', text: 'Find the place in the recording once, then press \u201cthis is the place\u201d.', go: 'open the recording', again: '' }
  const still = heard > 0 ? `You can still listen: it goes on at ${fmtTime(heard)}, where you last heard it.` : 'You can still listen: it starts at the beginning.'
  const lang = p.reason === 'language'
  return {
    title: lang ? apartWords(p) : 'This recording does not follow this book.',
    text: (lang ? 'Mote keeps their places apart. ' : p.reason === 'by-hand' ? 'You keep them apart. ' : apartWords(p).replace(/^The recording is a/, 'It is a') + ' ') + still,
    go: heard > 0 ? 'listen at ' + fmtTime(heard) : 'listen from the beginning',
    again: mayAnswer(p) ? PAIR_TEXT.together : ''
  }
}
/** The offer in the reader, once the book is open: only ever a place further on. chapter: where it was heard, in the book's words. */
export const offerText = chapter => `You heard further than this${chapter ? ': ' + small(chapter) : ''}.`

/* ------------------------------------------------------------- the book's page */

const BY = { names: 'by their names', order: 'by their order and length', hand: 'as you said' }
const paired = p => `Mote paired ${p.book.paired} of ${plural(p.book.chapters, 'chapter')} ${BY[p.book.by]}.`
/** What the pairing rests on. */
export function howWords (p) {
  const out = p.answer === 2 ? 0 : p.places.left.length
  const no = out ? ` ${out === 1 ? 'A place' : plural(out, 'place')} you showed ${out === 1 ? 'does' : 'do'} not fit and ${out === 1 ? 'is' : 'are'} left out.` : ''
  if (p.shown) return `${p.pairs?.length ? paired(p) + ' ' : ''}Mote reckons ${p.pairs?.length ? 'also ' : ''}from ${plural(p.shown, 'place')} you showed it.` + no
  if (!p.pairs?.length) return 'Mote reckons the place from the lengths alone.'
  return paired(p) + (p.answer === 2 ? ' It tells the place by chapter.' : ' Inside a chapter the place is an estimate.') + no
}
const sounds = p => p.book.A.some(a => a.title) ? plural(p.book.A.length, 'chapter') : plural(p.book.A.length, 'part') + ' without names'
/** Why Mote asks. */
export function askWords (p) {
  const [a, b] = p.lang
  if (p.ask.includes('names')) return `The recording has ${sounds(p)}, the book ${plural(p.book.chapters, 'chapter')}.`
  if (p.ask.includes('partial')) return `Mote could pair ${p.book.paired} of ${plural(p.book.chapters, 'chapter')}.`
  if (p.ask.includes('numbers')) return 'The numbers of their chapters and their lengths do not say the same.'
  if (p.ask.includes('language')) return !a && !b ? 'Neither says which language it is in.' : `The ${a ? 'recording' : 'book'} does not say which language it is in.`
  return 'Their lengths agree only roughly.'
}
/** The two places against each other. how: bookspan.js compare(); c, T: read and heard to. -> { strong, go: 'read' | 'listen', label, text } or null */
export function furtherWords (how, p, c, T) {
  if (!how || how.is === 'same') return null
  const by = how.chapters ? many(how.chapters, 'chapter') : many(Math.max(1, how.pages), 'page')
  const heard = how.is === 'heard'
  const at = heard ? reckon(p, { T }) : reckon(p, { c })
  if (!at || at.degree === 'guess' || (at.degree === 'beside' && !at.next)) return null
  const there = at.exact === 'sentence' ? 'at that sentence' : at.degree === 'beside' ? 'where the next chapter begins' : at.degree === 'chapter' ? 'at the start of that chapter' : 'about there'
  return heard
    ? { strong: `You heard further than you read, by about ${by}.`, go: 'read', label: 'read from where you heard', text: `opens the book ${there}, and the place you read to stays one press away.` }
    : { strong: `You read further than you heard, by about ${by}.`, go: 'listen', label: 'listen from where you read', text: `starts ${there}, and the place you heard to stays one press away.` }
}
/** The line under the two rows: { tone: 'go' | 'ask' | 'apart', strong, text, act: 'check' | 'answer' | 'together' | 'show' | null } */
export function standLine (p) {
  if (p.state === 'go' && p.timed) return { tone: 'go', strong: '', text: `Read and listen go together here, ${p.timed.kind === 1 ? 'sentence by sentence' : 'paragraph by paragraph'}: the book itself says which words are spoken when.`, act: p.pairs?.length || p.shown ? 'check' : 'answer' }
  if (p.state === 'go') return { tone: 'go', strong: '', text: 'Read and listen go together here: ' + howWords(p), act: p.pairs?.length || p.shown ? 'check' : 'answer' }
  if (p.state === 'ask') return { tone: 'ask', strong: 'Do the book and the recording go together?', text: askWords(p), act: 'answer' }
  if (p.reason === 'one-piece') return { tone: 'apart', strong: 'The recording is one piece without chapters.', text: p.places.left.length ? 'The place you showed does not fit its length, so it is left out.' : 'Mote cannot find a page in it until you have shown it one place.', act: p.places.left.length ? 'check' : 'show' }
  return { tone: 'apart', strong: 'The book and the recording keep their own places.', text: apartWords(p), act: mayAnswer(p) ? 'together' : null }
}

/** The facts in the question: [name, line, small]. title: of the book; kind: 'EPUB'. */
export function askRows (p, { title, kind, sound = title }) {
  const lang = t => t ? langName(t) : 'no language stated'
  const files = p.v.chapters.length
  return [
    ['the book', `${plural(p.book.chapters, 'chapter')} \u00b7 about ${aboutHours(p.n / PAIR.rate)} of reading aloud`, [title, kind, lang(p.lang[0])].join(' \u00b7 ')],
    ['the recording', `${sounds(p)} \u00b7 ${fmtDuration(p.total)}`, [sound, plural(files, 'file'), lang(p.lang[1])].join(' \u00b7 ')]
  ]
}

/* ------------------------------------------------------------- check */

const length = (a, b) => fmtTime(Math.round(b.t1 - a.t0))
const from = (list, a, b, name) => b - a > 1 ? name(list[a], a) + ' to ' + name(list[b - 1], b - 1) : name(list[a], a)
/**
 * The pairs as rows, in order: [{ left, right, is: '=' | '', i, j }]. i, j: the chapter and the part a change is about, null where there is
 * none. What is not read aloud and stands together before or behind the chapters is one row.
 */
export function checkRows (p) {
  const { T, A } = p.book
  const pairs = p.pairs ?? p.book.pairs
  const out = []
  const sound = (a, j) => cut(a.title) || 'Part ' + (j + 1)
  let i = 0; let j = 0
  const rest = (i1, j1) => {
    while (i < i1) {
      const first = i
      while (i < i1 && T[i].kind !== 'body') i++
      if (i === first) i++
      const names = T.slice(first, i).map(textName)
      out.push({ left: names.length > 3 ? names.slice(0, 2).join(', ') + ` and ${names.length - 2} more` : names.join(', '), right: PAIR_TEXT.nothing, is: '', i: i - first === 1 ? first : null, j: null })
    }
    for (; j < j1; j++) out.push({ left: PAIR_TEXT.notThere, right: sound(A[j], j) + ' \u00b7 ' + length(A[j], A[j]), is: '', i: null, j })
  }
  for (const q of pairs) {
    rest(q.i0, q.j0)
    out.push({ left: from(T, q.i0, q.i1, textName), right: from(A, q.j0, q.j1, sound) + ' \u00b7 ' + length(A[q.j0], A[q.j1 - 1]), is: '=', i: q.i0, j: q.j0 })
    i = q.i1; j = q.j1
  }
  rest(T.length, A.length)
  return out
}

/** The places that were shown, in the book's order: [{ id, left: where in the book, right: where in the recording, out: '' or why it is left out }] */
export function placeRows (p) {
  const chapter = c => { const t = p.book.T.findLast(t => t.kind !== 'never' && t.c0 <= c); return t ? textName(t) + ', ' : '' }
  const row = out => x => ({ id: x.id, c: x.c, left: chapter(x.c) + Math.round(100 * x.c / Math.max(1, p.n)) + ' %', right: timeIn(p, x.T), out })
  return [...p.places.used.map(row('')), ...p.places.left.map(row(p.answer === 2 ? PAIR_TEXT.other : PAIR_TEXT.out))].sort((a, b) => a.c - b.c)
}
