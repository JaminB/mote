// Bookmarks, highlights and notes in words: how many, one row of a list, and what is said when one cannot be kept or stays
// behind. Pure; loaded with the page. A mark is a row of bookmarks.js: [id, kind, c0, c1, at, quote, note?].
import { plural } from './format.js'
import { chapterWords, dayWords } from './booklines.js'
import { percent } from './bookstart.js'

export const MARK_TEXT = {
  full: 'This book’s marks fill the room Mote keeps for them on this device. Remove one to add one.',
  failed: 'This mark could not be saved.',
  stays: 'This mark could not be removed.',
  gone: 'This book’s marks can only be cleared as a whole.',
  meanwhile: 'This note was changed elsewhere meanwhile. Both texts are here: save what you want to keep.',
  now: 'This note was changed elsewhere meanwhile. This is what it says now.',
  kept: 'This note was changed elsewhere meanwhile. Both texts are in it now.',
  parts: 'This text was too long for one note. The rest is in another note on the same words.',
  still: 'This note was changed elsewhere meanwhile, so it was not emptied.',
  noBookmarks: 'No bookmarks in this book.',
  noHighlights: 'No highlights in this book.',
  title: 'your marks',
  all: 'all of them'
}

/**
 * A note's text as a document keeps it (bookmarks.js takes out what this does, a test holds the two together), but with a space for
 * a tab. What is typed is compared in this form: otherwise a tab, or a mark that only turns the direction, reads as another text.
 */
export const plainNote = s => s.replace(/\r\n?/g, '\n').replace(/[\t\v\f\x85]/g, ' ').replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]|(?!\n)\p{Cc}|\p{Cs}/gu, '').trim()
/** A text in pieces of at most `most` letters, broken between paragraphs or words where it can be. */
export function notePieces (text, most) {
  const out = []
  let rest = text
  while (rest.length > most) {
    let at = rest.lastIndexOf('\n\n', most)
    if (at < 1) at = rest.slice(0, most + 1).search(/\s\S*$/)
    if (at < 1) at = /[\ud800-\udbff]/.test(rest[most - 1]) ? most - 1 : most
    out.push(rest.slice(0, at).trim())
    rest = rest.slice(at).trim()
  }
  return [...out, rest]
}

export const isBookmark = r => r[1] === 1
export const noteIn = r => typeof r[6] === 'string' ? r[6] : ''

export function countMarks (rows) {
  const out = { bookmarks: 0, highlights: 0, notes: 0 }
  for (const r of rows ?? []) {
    if (isBookmark(r)) out.bookmarks++; else if (r[1] === 2) out.highlights++; else continue
    if (noteIn(r)) out.notes++
  }
  return { ...out, total: out.bookmarks + out.highlights }
}
/** '3 bookmarks, 14 highlights, 5 with a note' */
export const countLine = c => [c.bookmarks && plural(c.bookmarks, 'bookmark'), c.highlights && plural(c.highlights, 'highlight'), c.notes && c.notes + ' with a note'].filter(Boolean).join(', ')

/** What is left behind when a torrent leaves the library; '' when nothing is. books: how many of its books have marks. */
export function stayWords (c, books = 1) {
  const list = [c.bookmarks && plural(c.bookmarks, 'bookmark'), c.highlights && plural(c.highlights, 'highlight'), c.notes && plural(c.notes, 'note')].filter(Boolean)
  if (!list.length) return ''
  const one = c.bookmarks + c.highlights + c.notes === 1
  const all = list.length > 1 ? list.slice(0, -1).join(', ') + ' and ' + list.at(-1) : list[0]
  return `Its ${all} ${one ? 'stays, and is' : 'stay, and are'} there again when you add the ${books > 1 ? 'books' : 'book'} again.`
}

/** The newest marks, for the book's page. */
export const newestMarks = (rows, n = 3) => [...rows].sort((a, b) => b[4] - a[4] || a[2] - b[2]).slice(0, n)

// a bookmark keeps the first 80 letters of its page: a word broken by that is left out
const cut = s => s.length < 78 ? s : s.replace(/\s+\S*$/, '')

/** One mark in a list. facts: { n, toc } or null. kind: say what it is as well. -> { words, note, small } */
export function markLine (r, facts, { now = Date.now(), kind = false } = {}) {
  const where = chapterWords(facts, r[2], { short: true }) || (facts?.n ? percent(r[2], facts.n) + ' %' : '')
  const what = isBookmark(r) ? 'bookmark' : 'highlight'
  return {
    words: r[5] ? (isBookmark(r) ? cut(r[5]).replace(/[\s.,;:…]+$/, '') + '…' : r[5]) : what,
    note: noteIn(r),
    small: [kind && what, where, dayWords(r[4], now).replace(/^on (?=\d)/, '')].filter(Boolean).join(' · ')
  }
}
