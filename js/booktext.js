// A plain text file or a one-file HTML page as a book: the same shape openEpub (epub.js) gives, so that the reader, the
// count of places, search, marks and pairing take it as they take an EPUB. The file is a stranger's: what comes out of
// here is only ever text or markup that goes through parseDocument, bookclean.js and the frame like a chapter. There is
// no second way to the screen. Nothing is fetched: find() leads nowhere, so a page's pictures and sheets beside it are
// not there. Pure.
//
// The encoding (decodeBook): by a UTF-8 or UTF-16 mark; else UTF-8 when every byte of the file is; else Windows-1252.
// A file with zero bytes, or mostly other control characters, is no text.
//
// THE COUNTING RULE of these books, frozen with that of bookplace.js: places are stored.
//   plain text  line ends become \n. A paragraph is a run of lines that are not blank (spaces, tabs, form feeds); one of
//               more than TEXT_LIMITS.paragraph characters is cut after the last line end or space before that. An
//               item is a run of whole paragraphs of at least TEXT_LIMITS.item characters (the last one any), each
//               written as `<p>` with its lines, and "\n" between two paragraphs.
//   HTML        the whole decoded file is one item, parsed in mode 'html'.
// TEXT_LIMITS are part of the rule.
import { BookError } from './bookzip.js'
import { parseDocument, DomError } from './source-dom.js'
import { CHAPTER_LIMITS } from './bookclean.js'
import { textKind, TEXT_FILE_MAX } from './bookstart.js'

export { textKind }

export const TEXT_LIMITS = {
  file: TEXT_FILE_MAX, // bytes
  paragraph: 4000,
  item: 100_000,
  items: 2000,
  paragraphs: 200_000, // of the whole text file
  marks: 800_000, // each `<` of an HTML file
  elements: CHAPTER_LIMITS.elements
}
const fail = (code, message) => { throw new BookError(code, message) }

export function decodeBook (b) {
  const as = (label, options) => new TextDecoder(label, options).decode(b)
  if (b[0] === 0xff && b[1] === 0xfe) return as('utf-16le')
  if (b[0] === 0xfe && b[1] === 0xff) return as('utf-16be')
  try { return as('utf-8', { fatal: true }) } catch { /* not UTF-8 */ }
  return as('windows-1252')
}

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0001-\u0008\u000b\u000e-\u001f]/g
function checkText (s) {
  if (s.includes('\u0000')) fail('not-text', 'the file holds zero bytes')
  let bad = 0
  CONTROL.lastIndex = 0
  while (CONTROL.exec(s)) if (++bad > s.length / 100) fail('not-text', 'the file is mostly control characters')
  if (!/\S/.test(s)) fail('not-text', 'the file holds no words')
}

// One paragraph, cut where it is too long. Only a window of it is ever searched, so a line of any length costs its length.
function cut (s, max, out) {
  let from = 0
  while (s.length - from > max) {
    const window = s.slice(from, from + max)
    let end = Math.max(window.lastIndexOf('\n'), window.lastIndexOf(' ')) + 1
    if (end < max / 2) end = /[\ud800-\udbff]$/.test(window) ? max - 1 : max
    out.push(s.slice(from, from + end))
    from += end
  }
  out.push(s.slice(from))
}

function paragraphs (s, L) {
  const out = []
  let lines = []
  const end = () => {
    if (!lines.length) return
    cut(lines.join('\n'), L.paragraph, out)
    lines = []
    if (out.length > L.paragraphs) fail('too-large', `the file has more than ${L.paragraphs} paragraphs`)
  }
  for (let from = 0; from <= s.length;) {
    let to = s.indexOf('\n', from)
    if (to < 0) to = s.length
    const line = s.slice(from, to)
    if (/\S/.test(line)) lines.push(line); else end()
    from = to + 1
  }
  end()
  return out
}

function itemsOf (list, L) {
  const items = []
  let from = 0
  let n = 0
  list.forEach((p, i) => {
    n += p.length
    if (n < L.item && i < list.length - 1) return
    if (items.length >= L.items) fail('too-large', `the file makes more than ${L.items} parts`)
    items.push([from, i + 1])
    from = i + 1
    n = 0
  })
  return items
}

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;' }
const escape = s => s.replace(/[&<>]/g, c => ESCAPES[c])

function checkHtml (s, L) {
  let marks = 0
  for (let i = s.indexOf('<'); i >= 0; i = s.indexOf('<', i + 1)) if (++marks > L.marks) fail('too-large', `the page has more than ${L.marks} marks`)
  try { parseDocument(s, 'html', undefined, { ...CHAPTER_LIMITS, elements: L.elements }) } catch (err) {
    if (!(err instanceof DomError)) throw err
    throw new BookError('too-large', err.message, { cause: err })
  }
}

/**
 * read(start, length), size: as openEpub takes them. kind: textKind()'s. -> a book as openEpub gives one.
 * Throws BookError 'not-text', 'too-large' (the size, told before anything is read) or 'incomplete'.
 */
export async function openTextBook (read, size, { kind = 'text', limits = {} } = {}) {
  const L = { ...TEXT_LIMITS, ...limits }
  if (size > L.file) fail('too-large', `the file is larger than ${L.file} bytes`)
  const bytes = await read(0, size)
  if (bytes.length < size) fail('incomplete', 'not all of the file is here')
  const source = decodeBook(bytes)
  checkText(source)

  const html = kind === 'html'
  let spine
  let textOf
  if (html) {
    checkHtml(source, L)
    spine = [{ name: 'page.html', type: 'text/html', mode: 'html', size: source.length, linear: true, there: true }]
    textOf = () => source
  } else {
    const list = paragraphs(source.replace(/\r\n?/g, '\n'), L)
    const items = itemsOf(list, L)
    spine = items.map(([from, to], i) => ({ name: `part-${i + 1}.xhtml`, type: 'application/xhtml+xml', size: list.slice(from, to).reduce((n, p) => n + p.length, 0), linear: true, there: true }))
    textOf = i => '<html><body>' + list.slice(...items[i]).map(p => '<p>' + escape(p) + '</p>').join('\n') + '</body></html>'
  }
  const at = new Map(spine.map((s, i) => [s.name, i]))
  const missing = async name => fail('missing', `the book has no "${name}"`)
  return {
    format: html ? 'HTML' : 'plain text',
    details: { title: '', authors: [], language: '', publisher: '', year: null, description: '', subject: '', isbn: '', series: '', seriesIndex: null },
    reason: '',
    fixed: false,
    rtl: false,
    version: 0,
    spine,
    hidden: new Set(),
    fonts: [],
    type: name => spine[at.get(name)]?.type ?? '',
    size: name => spine[at.get(name)]?.size ?? 0,
    find: () => null,
    contents: async () => ({ contents: [], pages: [] }),
    cover: async () => '',
    text: async name => at.has(name) ? textOf(at.get(name)) : missing(name),
    bytes: missing,
    head: missing
  }
}
