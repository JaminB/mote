// A book's marks as a text file: Markdown, one file a book. Everything that comes from a book or a reader is escaped, since many
// Markdown programs load a picture or run a tag that stands in a quote. Pure.
import { chapterWords } from './booklines.js'
import { percent } from './bookstart.js'
import { isBookmark, noteIn, countMarks, countLine } from './markwords.js'

const HIDDEN = /[\u061c\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]|\p{Cs}/gu
/** One line of anybody's text, so that it reads as it is in any Markdown program: no picture, link, tag, heading or list. */
export const plainLine = s => String(s ?? '').replace(HIDDEN, '').replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, ' ').trim()
  .replace(/[\\`*_[\]!|~$=^#{}@]/g, '\\$&')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/:(?=\/\/)/g, '\\:').replace(/\b(www)\./gi, '$1\\.') // an address some programs make a link of
  .replace(/^[-+]/, '\\$&').replace(/^(\d+)([.)])/, '$1\\$2')
const lines = s => String(s ?? '').split(/\r\n?|\n/).map(plainLine)
// a note keeps its lines: a backslash at the end of one breaks it, an empty one ends the paragraph
const noteText = s => lines(s).join('\n').trim().replace(/\n{3,}/g, '\n\n').replace(/([^\n])\n(?=[^\n])/g, '$1\\\n')

/** book: { title, author, rows (bookmarks.js rows, waiting notes in them), facts: { n, toc } or null }. -> the file's text */
export function marksText ({ title, author = '', rows, facts = null }) {
  const out = ['# ' + (plainLine(title) || 'A book without a title')]
  if (plainLine(author)) out.push(plainLine(author))
  out.push(countLine(countMarks(rows)))
  let chapter = ''
  for (const r of rows.filter(r => r[1] <= 2).sort((a, b) => a[2] - b[2] || a[3] - b[3])) {
    const name = plainLine(chapterWords(facts, r[2], { short: true }))
    if (name && name !== chapter) out.push('## ' + name)
    chapter = name
    if (plainLine(r[5])) out.push('> ' + plainLine(r[5]))
    if (noteText(noteIn(r))) out.push(noteText(noteIn(r)))
    out.push('*' + [isBookmark(r) ? 'bookmark' : 'highlight', facts?.n && percent(r[2], facts.n) + ' %', new Date(r[4] * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })].filter(Boolean).join(' · ') + '*')
  }
  return out.join('\n\n') + '\n'
}

/** 'The Salt Road - marks.md'. taken: a Set of the names already given, in small letters, which gets this one. */
export function marksFileName (title, taken = new Set()) {
  const name = String(title ?? '').replace(HIDDEN, '').replace(/[\p{Cc}\p{Cf}<>:"/\\|?*]/gu, ' ').replace(/\s+/g, ' ').replace(/^[\s.]+/, '')
  const base = [...name].slice(0, 80).join('').replace(/[\s.]+$/, '') || 'book'
  for (let n = 1; ; n++) {
    const full = `${base} - marks${n > 1 ? ' ' + n : ''}.md`
    if (taken.has(full.toLowerCase())) continue
    taken.add(full.toLowerCase())
    return full
  }
}
