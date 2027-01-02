// What the library says of a book that can be read, heard or both: its marks, the rows **read** and **listen** on its
// page, the line for the whole book, its other files, and how it stands on "continue". Pure; app.js draws it.
import { fmtBytes, fmtDuration, fmtTime, plural } from './format.js'
import { FORMATS, chapterAt, percent, textKind } from './bookstart.js'
import { bookTime, markAt } from './books.js'

export const BOOK_TEXT = {
  read: 'to read',
  listen: 'to listen',
  both: 'to read and to listen',
  none: 'No books.',
  noRead: 'No books to read. Open a torrent or a magnet link with an EPUB in it, and it stands here.',
  noListen: 'No books to listen to.',
  done: 'Every book is finished.',
  one: 'they are one book',
  apart: 'keep them apart',
  apartNow: 'Kept apart',
  oneNow: 'One book now'
}
/** The line for the ebooks that are in the library and not listed (library.unshownBooks). */
export const unshownLine = n => (n === 1 ? '1 ebook is not listed here' : n + ' ebooks are not listed here') +
  ': this browser had no room for ' + (n === 1 ? 'it' : 'them') + ' and keeps no file lists between visits. Open the torrent under files to see ' + (n === 1 ? 'it' : 'them') + ' again.'

/** What a book's marks mean, in words: for who cannot see them, and on hover. */
/** What the button for the whole book does: it is finished when every form of it is. -> { done, listen, read }: the forms a press changes. here: the forms that can be marked (one only a linked library has cannot). */
export function finishWork (b, here = b.forms) {
  const heard = !!b.progress?.finished; const read = !!b.reading?.finished
  const done = (!here.listen || heard) && (!here.read || read)
  return { done, listen: here.listen && heard === done, read: here.read && read === done }
}
/** Whether a text's place and mark are still as they were left: only then may an undo put them back. What was read since stays. */
export const sameMark = (a, b) => JSON.stringify([a?.place ?? null, a?.w ?? null]) === JSON.stringify([b?.place ?? null, b?.w ?? null])
export const formWords = b => b.forms.read && b.forms.listen ? BOOK_TEXT.both : b.forms.read ? BOOK_TEXT.read : BOOK_TEXT.listen

// A book page is about 1,800 characters with its spaces, and most people read some 250 words of 6 in a minute.
const PER_MINUTE = 1500
/** Seconds it takes to read this many characters: a guess, always said with "about". */
export const readingTime = chars => chars > 0 ? Math.round(chars / PER_MINUTE) * 60 : 0
// "4h", "50 min": a guess of hours is not said to the minute
function about (chars) {
  const s = readingTime(chars)
  return s >= 5400 ? 'about ' + Math.round(s / 3600) + 'h' : 'about ' + fmtDuration(Math.max(300, Math.round(s / 300) * 300))
}

const DAY = 86400000
/** When, as one says it: "today", "yesterday", "on Friday", "on 12 December", "on 12 December 2025". at: unix seconds. */
export function dayWords (at, now = Date.now()) {
  const d = new Date(at * 1000); const t = new Date(now)
  const mid = x => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  const days = Math.round((mid(t) - mid(d)) / DAY)
  if (days <= 0) return 'today'
  if (days === 1) return 'yesterday'
  if (days < 7) return 'on ' + d.toLocaleDateString('en', { weekday: 'long' })
  return 'on ' + d.getDate() + ' ' + d.toLocaleDateString('en', { month: 'long' }) + (d.getFullYear() === t.getFullYear() ? '' : ' ' + d.getFullYear())
}

/* ------------------------------------------------------- where in the text */

// facts: what the reader worked out when the book was open (bookplace.js readText): { n, toc: [[depth, title, c], …] }, or null
const ROMAN = { i: 1, v: 5, x: 10, l: 50, c: 100 }
const roman = s => { let n = 0; let last = 0; for (const ch of [...s.toLowerCase()].reverse()) { const v = ROMAN[ch]; n += v < last ? -v : v; last = Math.max(last, v) } return n }
const NUMBERED = /^(?:(?:chapter|chap\.?|kapitel|chapitre|cap[ií]tulo|capitolo|hoofdstuk)\s+(\d{1,4}|[ivxlc]{1,8})\b|(\d{1,4}|[IVXLC]{1,8})(?=$|[.:)\s–—-]))/i
function numberOf (title) {
  const m = NUMBERED.exec(String(title).trim())
  if (!m) return null
  const s = m[1] ?? m[2]
  // "I Remember" is no chapter one: a bare roman number stands alone or before a point
  if (!m[1] && !/^\d/.test(s) && !/^[IVXLC]+(?:$|[.:)])/.test(String(title).trim())) return null
  return /^\d/.test(s) ? +s : roman(s)
}
// The chapters a contents list counts by itself: 1, 2, 3 … without a gap; 0 when it does not (parts that begin anew, names).
function counted (toc) {
  const nos = toc.map(e => numberOf(e[1])).filter(n => n != null)
  return nos.length > 1 && nos.every((n, i) => n === i + 1) ? nos.length : 0
}
/** "chapter 34 of 61", else the chapter's own name, or '' while nothing is known. short: without "of 61". */
export function chapterWords (facts, c, { short = false } = {}) {
  const now = chapterAt(facts?.toc, c)
  if (!now) return ''
  const all = counted(facts.toc); const n = numberOf(now[1])
  if (all && n) return 'chapter ' + n + (short ? '' : ' of ' + all)
  const name = now[1].trim()
  return name.length > 60 ? name.slice(0, 59).trimEnd() + '…' : name
}
const howMany = toc => { const n = counted(toc) || toc.length; return n > 1 ? plural(n, 'chapter') : '' }
const pct = r => r.n > 0 ? Math.min(99, percent(r.c, r.n)) + ' %' : ''
const join = xs => xs.filter(Boolean).join(' · ')
/** A stored record of what a file says of itself (peekbook.js detailsOf), checked again when it is read. */
export function readDetails (r) {
  const text = (v, max) => typeof v === 'string' && v.length <= max ? v : ''
  if (!r || typeof r !== 'object' || r.v !== 1) return null
  return { about: text(r.about, 4000), publisher: text(r.publisher, 200), isbn: /^(?:97[89]\d{10}|\d{9}[\dX])$/.test(r.isbn) ? r.isbn : '' }
}
const langName = tag => { try { return tag ? new Intl.DisplayNames(['en'], { type: 'language' }).of(tag) : '' } catch { return '' } }
/** What the file to read says besides its title and author. d: peekbook.js readDetails; lang: 'en'. */
export const fileLine = (d, lang) => join([d.publisher, langName(lang), d.isbn && 'ISBN ' + d.isbn])
/** Joined by hand over two languages: why a place in one is none in the other. '' where there is nothing to say. */
export function langLine (b) {
  const heard = b.forms.listen && b.lang; const t = b.texts?.[0]?.lang
  return heard && t && heard !== t ? `The book is in ${langName(t)}, the recording in ${langName(heard)}: their places stay apart.` : ''
}

/* -------------------------------------------------------------- its page */

const named = t => t.ext.toUpperCase()
/** Can the reader open it, by what is known before it is opened? */
export const canRead = t => (t.ext === 'epub' || !!textKind(t.ext)) && !t.lock
/**
 * The row **read**. t: the book's first text; facts: see above; here: all of it is on this device; now: ms.
 * -> { line, small, button, save: the button saves a copy, since Mote cannot read the file }
 */
export function readRow (t, { facts = null, here = false, now = Date.now() } = {}) {
  const size = fmtBytes(t.size)
  if (!canRead(t)) {
    return t.lock
      ? { line: 'locked by its seller', small: join([named(t), size, 'Mote does not open locked books']), button: 'save a copy', save: true }
      : { line: 'Mote cannot read this kind of book yet', small: join([FORMATS[t.ext] ? 'this is ' + FORMATS[t.ext] : named(t), size]), button: 'save a copy', save: true }
  }
  const r = t.reading
  const n = r.n || facts?.n || 0
  const line = r.finished ? 'finished' : r.started ? join([chapterWords(facts, r.c), pct(r)]) || 'begun' : 'not started'
  const when = r.at ? (r.finished ? 'read ' : 'last read ') + dayWords(r.at, now) : ''
  const small = r.finished
    ? join([when, !here && 'not here'])
    : r.started
      ? join([n > r.c && about(n - r.c) + ' left', when, !here && 'not here'])
      : !here
          ? join(['not here', size, 'it is fetched when you press read'])
          : join([n > 0 && about(n), facts && howMany(facts.toc)]) || join([named(t), size])
  return { line, small, button: 'read', save: false }
}
/** The row **listen**, of a book that can be read too: { line, small, button }. */
export function listenRow (b, { now = Date.now() } = {}) {
  const p = b.progress; const v = b.versions[0]
  const when = v.lastPlayed ? (p.finished ? 'heard ' : 'last heard ') + dayWords(v.lastPlayed, now) : ''
  const size = fmtBytes(v.size)
  if (p.finished) return { line: 'finished', small: when || size, button: 'listen again' }
  if (!p.started) return { line: 'not started', small: join([fmtDuration(b.dur), b.marks.length > 1 && plural(b.marks.length, 'chapter')]) || join([v.ext, size]), button: 'listen' }
  const t = bookTime(b.chapters, p.at, p.t)
  const mark = b.marks[markAt(b.marks, p.at, p.t)]
  const name = mark?.title.replace(/^Chapter (?=\d+$)/, 'chapter ')
  return {
    line: join([t != null && b.dur ? fmtTime(t) + ' of ' + fmtTime(b.dur) : Math.min(99, Math.round(p.done * 100)) + ' %', name]),
    small: join([p.left && fmtDuration(p.left) + ' left', when]) || 'started',
    button: 'listen'
  }
}

/**
 * The one line for the whole book, of one with both forms: where it was read to (above the line) and heard to (below it).
 * facts: for its chapters' ticks; same: both are one place, as far as Mote can tell. -> { ticks: [%], marks: [{ at: %, text, below, side: '' | 'l' | 'r' }], fill, gap: [from, width] | null }, or
 * null when nothing was begun. side: near an end the word moves inwards and the stroke stays at the place.
 */
export function wholeLine (b, facts = null, same = false) {
  const r = b.reading; const p = b.progress
  const read = r?.started && (r.finished || r.n > 0) ? r.done * 100 : null
  const heard = p.started ? p.done * 100 : null
  if (read == null && heard == null) return null
  const side = at => at < 9 ? 'l' : at > 91 ? 'r' : ''
  const marks = same && (read ?? heard) != null ? [{ at: read ?? heard, text: 'you are here', below: false, side: side(read ?? heard) }] : [read != null && { at: read, text: 'read to here', below: false, side: side(read) }, heard != null && { at: heard, text: 'heard to here', below: true, side: side(heard) }].filter(Boolean)
  const ats = marks.map(m => m.at).sort((x, y) => x - y)
  // at most some twenty ticks: a hundred are a grey bar
  const starts = facts?.n > 0 ? facts.toc.filter(e => e[0] === 0 && e[2] > 0).map(e => 100 * e[2] / facts.n) : []
  const step = Math.ceil(starts.length / 20)
  return { ticks: starts.filter((_, i) => !((i + 1) % step)), marks, fill: ats[0], gap: ats.length > 1 && ats[1] > ats[0] ? [ats[0], ats[1] - ats[0]] : null }
}

/**
 * A row of **other files**. t: that file; first: the one **read** opens; f, mine: the fingerprints of their words, once both
 * were opened ('' before); here: it is on this device. -> { title, small }
 */
export function otherRow (t, first, { here = false, f = '', mine = '' } = {}) {
  const same = t.unit === first.unit
  return {
    title: same ? t.title + ' (' + named(t) + ')' : t.title,
    small: join([named(t), fmtBytes(t.size), here ? 'here' : 'not here', t.lock ? 'locked by its seller'
      : !canRead(t) ? 'Mote cannot read this kind of book yet'
        : f && mine ? (f === mine ? 'the same words: your place fits it too' : 'another edition: its pages and yours do not share a place')
          : same ? '' : 'another copy, with a place of its own'])
  }
}

/* ----------------------------------------------------------- tiles, search */

/** "continue", of a book: "reading · chapter 34", "listening · 2h 10m left", "next up · book 3". x: shelves.js listening(). */
export function bookDeckLine (x, facts = null) {
  if (x.next) return 'next up · book ' + x.item.seriesIndex
  if (x.form === 'read') return join(['reading', chapterWords(facts, x.item.reading.c, { short: true }) || pct(x.item.reading)])
  return join(['listening', x.left ? fmtDuration(x.left) + ' left' : x.done >= 0.01 ? Math.min(99, Math.round(x.done * 100)) + ' %' : ''])
}
/** How far a book is, in the form used last: "41%", "finished", or ''. */
export function farWords (b) {
  if (b.last === 'read') return b.reading.finished ? 'finished' : pct(b.reading).replace(' ', '')
  const p = b.progress
  return p.finished ? 'finished' : p.started && p.done >= 0.01 ? Math.min(99, Math.round(p.done * 100)) + '%' : ''
}
/** What a search says of a found book that can be read: "to read and to listen · chapter 34 of 61". */
export const foundWords = (b, facts = null) => join([formWords(b), b.last === 'read' && !b.reading.finished && chapterWords(facts, b.reading.c)])
/** The share of a book behind its reader or listener, for a tile's line; null when there is nothing to show. */
export function farShare (b) {
  if (b.last === 'read') return b.reading.finished || !(b.reading.done > 0) ? null : b.reading.done
  return b.progress.started && !b.progress.finished ? b.progress.done : null
}
/** The sizes on the disk line of a book with both forms: "the book 0.7 MB, the recording 412 MB". */
export const sizesLine = b => 'the book ' + fmtBytes(b.texts[0].size) + ', the recording ' + fmtBytes(b.versions[0].size)

/** "2 books may be one: a recording and a book with nearly the same name." n: how many pairs. */
export const mayBeLine = n => n === 1
  ? '2 books may be one: a recording and a book with nearly the same name. '
  : `${n} books to read may each belong to a recording with nearly the same name. `
/** Why a book to read stands in "needs a look": there is a recording that may be the same book. */
export const pairWords = heard => `a book to read · there is a recording named “${heard.title}”${heard.ownFields.author ? ' by ' + heard.ownFields.author : ''}`
