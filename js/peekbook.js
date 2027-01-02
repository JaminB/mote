// What an EPUB says of itself, read from its end, its package file and its cover picture as soon as its torrent is in the
// library, inside the caps of peek.js; and the metadata.opf Calibre puts beside a book. Every word is a stranger's: cut and
// cleaned by epub.js, and drawn as text. Nothing of it is sent anywhere: a lookup asks with a title and an author as
// before. Pure; loaded when the first book is read.
import { openEpub, packageDetails } from './epub.js'
import { BookError } from './bookzip.js'
import { langCode } from './texts.js'

export const COVER_MAX = 4 << 20 // bytes of a cover picture; a larger one is left out
export const OPF_MAX = 256 << 10 // of a metadata.opf

// "Vell, Mara", as a library's card has it, is Mara Vell; "Mara Vell, Odo Brant" are two people
const person = s => { const m = /^([^,\s]+(?:[ -][^,\s]+)?),\s+([^,\s]+(?:\s[^,\s]+)?)$/.exec(s); return m && !/\s/.test(m[1]) ? m[2] + ' ' + m[1] : s }

/** What the library keeps of a book's file (library.js learn): tg 2: it was read, whatever it said. */
export function learnedOf (d, { fixed = false, rtl = false, lock = '' } = {}) {
  const out = { tg: 2 }
  const put = (k, v) => { if (v != null && v !== '' && v !== false) out[k] = v }
  put('title', d?.title)
  put('artist', d?.authors?.map(person).join(', ').slice(0, 300))
  put('year', d?.year)
  put('series', d?.series)
  if (d?.series) put('si', d.seriesIndex)
  put('lang', langCode(d?.language))
  put('fl', fixed && 1)
  put('lk', lock && 1)
  put('rtl', rtl && 1)
  return out
}
/** What the page shows beside that, kept in this browser only (booklines.js readDetails): { about, publisher, isbn }, or null when it says none. */
export function detailsOf (d) {
  const out = {}
  for (const [k, v] of [['about', d?.description], ['publisher', d?.publisher], ['isbn', d?.isbn]]) if (v) out[k] = v
  return Object.keys(out).length ? out : null
}
/** An opened book -> { learn, details, cover: bytes or null }. */
export async function saidBy (book) {
  const learn = learnedOf(book.details, { fixed: book.fixed, rtl: book.rtl, lock: /^locked/.test(book.reason) ? book.reason : '' })
  let cover = null
  try {
    const name = await book.cover()
    if (name) cover = await book.bytes(name, COVER_MAX)
  } catch (err) { if (!(err instanceof BookError) || err.code === 'incomplete') throw err }
  return { learn, details: detailsOf(book.details), cover }
}
/**
 * read(start, length), size: as openEpub takes them. What the transport throws comes through (the file is read another
 * time); a file that is no book, is damaged or locked whole is known for that: { learn: { tg: 2 } }.
 */
export async function peekBook (read, size) {
  let book
  try { book = await openEpub(read, size) } catch (err) {
    if (!(err instanceof BookError) || err.code === 'incomplete') throw err
    return { learn: learnedOf(null, { lock: /^locked/.test(err.code) ? err.code : '' }), details: null, cover: null }
  }
  return saidBy(book)
}
/** The text of a metadata.opf -> { learn, details }, or null when it is none. */
export function saidByOpf (bytes) {
  const d = packageDetails(bytes)
  return d && (d.title || d.authors.length) ? { learn: learnedOf(d), details: detailsOf(d) } : null
}
