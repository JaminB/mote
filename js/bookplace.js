// A place in an ebook is a count of characters. THE COUNTING RULE, frozen: places are stored, in this browser, on the
// user's other devices and in library files, and nothing in them says under which rule they were counted.
//
//   1  The book's text is the text of every item of the spine, in the order of the spine, the first 20,000 items. The spine is
//      the one openEpub (epub.js) gives: the package file the container names first, parsed by parseDocument in mode 'xml'; each
//      `itemref` is an item, with the file the manifest gives for it. How that is read is part of the rule. An item
//      that stands there twice counts twice; one that is marked as not part of the reading order counts as well.
//   2  An item has text when it is a page: countable() decides from its type, or its name when it has no type that
//      says something. A picture or a drawing in the spine has none.
//   3  The item's file is decoded by decodeText (epub.js) and parsed by parseDocument (source-dom.js) in mode 'xhtml':
//      character references are decoded by XHTML's fixed table and only with their `;`. Nothing is collapsed or trimmed,
//      and line ends stay as they are in the file.
//   4  Its text is that of all text nodes under `body` (bodyIn, bookclean.js), in order, also what is never shown, the
//      inside of a program included.
//   5  An item that is not in the file, is locked or damaged, or is over a cap (16 MiB, 200,000 elements, 800,000
//      marks: each `<` that begins a tag, a comment or the like, four times the elements in source-dom.js) has no text.
//      What is nested deeper than 256 elements, or stands after an element's 64th attribute, counts all the same. The
//      caps are part of the rule.
//   6  It is counted in UTF-16 units. A place is the number of units before it, from 0 to the count of the whole book.
//
// The fingerprint: SHA-256 of each item's text as UTF-8 (an item without text: of nothing), then SHA-256 of those
// hashes, 32 bytes each, one after the other; the first 32 hex digits. The same fingerprint is the same characters.
//
// A change to any of this, or to what 'xhtml' or 'xml' gives, is a change of stored data: it needs a migration.
// test/bookplace.test.js has made-up books with their numbers written out. Pure; the hash is crypto.subtle's.
import { BookError } from './bookzip.js'
import { parseDocument, DomError } from './source-dom.js'
import { PLACE } from './bookmarks.js'
import { plainText } from './playlists.js'
import { bodyIn, cleanParsed, noLeft, addLeft, CHAPTER_LIMITS } from './bookclean.js'

export { PLACE }

const PAGE_TYPE = /^(?:application\/(?:xhtml\+xml|xml)|text\/(?:html|xml|x-oeb1-document))$/
const OTHER_TYPE = /^(?:image|audio|video|font)\/|^text\/css$/
/** Has this item of the spine text that counts? */
export const countable = ({ name, type }) => PAGE_TYPE.test(type) || (!OTHER_TYPE.test(type) && /\.(?:xhtml|html|htm|xml)$/i.test(name))

/** A parsed chapter -> its counted text, and where the ids in `want` (a Set) stand in it: a Map of id -> count. */
export function textUnder (doc, want = new Set(), heads = null) {
  const parts = []
  const ids = new Map()
  let at = 0
  const walk = node => {
    for (const c of node.children) {
      if (c.text != null) { parts.push(c.text); at += c.text.length; continue }
      for (const id of [c.attrs?.id, c.tag === 'a' ? c.attrs?.name : null]) if (id && want.has(id.trim()) && !ids.has(id.trim())) ids.set(id.trim(), at)
      const from = parts.length
      const level = heads && heads.length < HEADS && /^h[1-3]$/.exec(c.tag) ? +c.tag[1] : 0
      const start = at
      walk(c)
      if (level) {
        const title = plainText(parts.slice(from).join('').replace(/\s+/g, ' '), 300)
        if (title) heads.push([level, title, start])
      }
    }
  }
  walk(bodyIn(doc).body)
  return { text: parts.join(''), ids }
}

const HEADS = 2000 // headings that stand for a list of chapters, at most

const ours = err => err instanceof DomError || (err instanceof BookError && err.code !== 'incomplete')
/** One item of the spine, parsed: { doc } or null (rule 5). What reading the file throws comes through. */
export async function itemDoc (book, item, check) {
  if (!item?.there || !countable(item)) return null
  try { return parseDocument(await book.text(item.name), 'xhtml', check, CHAPTER_LIMITS) } catch (err) { if (ours(err)) return null; throw err }
}

const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')

/**
 * Counts a book, an item at a time. contents, pages: of book.contents(). pause(): a promise, between two items.
 * each(s): after every item, the counts so far. digest(bytes): SHA-256. signal: stops it, with its reason.
 * -> { s: [characters of each item], n, f, toc: [[depth, title, c]], pages: [[label, c]], left }; f is '' without a digest.
 * Throws BookError 'too-large'.
 */
export async function countBook (book, { contents = [], pages = [], pause = async () => {}, each = () => {}, digest, signal } = {}) {
  const s = []
  const hashes = []
  const want = book.spine.map(() => new Set())
  for (const e of [...contents, ...pages]) if (e.at >= 0 && e.hash) want[e.at].add(e.hash)
  const spots = []
  const heads = [] // for a book that has no list of chapters: [level, title, c]
  let n = 0
  let left = noLeft()
  for (const [i, item] of book.spine.entries()) {
    signal?.throwIfAborted()
    const doc = await itemDoc(book, item, () => signal?.throwIfAborted())
    const here = []
    const { text, ids } = doc ? textUnder(doc, want[i], contents.length ? null : here) : { text: '', ids: new Map() }
    for (const [level, title, at] of here) if (heads.length < HEADS) heads.push([level, title, n + at])
    if (doc) left = addLeft(left, cleanParsed(doc, { entry: ref => book.find(item.name, ref)?.name ?? null }).left)
    spots.push(new Map([...ids].map(([id, at]) => [id, n + at])))
    n += text.length
    if (n > PLACE.chars) throw new BookError('too-large', `the book has more than ${PLACE.chars} characters`)
    s.push(text.length)
    if (digest) hashes.push(new Uint8Array(await digest(new TextEncoder().encode(text))))
    each(s)
    await pause()
  }
  const starts = startsOf(s)
  const spot = e => spots[e.at].get(e.hash) ?? starts[e.at]
  const top = Math.min(...heads.map(e => e[0]))
  let f = ''
  if (digest) {
    const all = new Uint8Array(hashes.length * 32)
    hashes.forEach((h, i) => all.set(h, i * 32))
    f = hex(new Uint8Array(await digest(all))).slice(0, 32)
  }
  return {
    s,
    n,
    f,
    toc: contents.length ? contents.filter(e => e.at >= 0).map(e => [e.depth, e.title, spot(e)]) : heads.map(([level, title, c]) => [level - top, title, c]),
    pages: pages.filter(e => e.at >= 0).map(e => [e.label, spot(e)]),
    left
  }
}

/* ------------------------------------------------------------- places <-> items */

/** How many characters stand before each item, and, last, in all of them. */
export function startsOf (s) {
  const out = [0]
  for (const len of s) out.push(out[out.length - 1] + len)
  return out
}

/**
 * Which item a place is in: { item, at } with `at` counted from the item's start, or null when the counts do not reach
 * that far yet. The end of the book is the end of the last item that has text.
 */
export function itemOf (s, c, whole = true) {
  let before = 0
  let last = null
  for (const [item, len] of s.entries()) {
    if (len && c < before + len) return { item, at: Math.max(0, c - before) }
    if (len) last = { item, at: len }
    before += len
  }
  return whole ? last : null
}

/** The piece of a chapter a place in it belongs to. firsts: the count each piece begins at. */
export function pieceOf (firsts, at) {
  let i = firsts.length - 1
  while (i > 0 && firsts[i] > at) i--
  return Math.max(0, i)
}

/** The count a clean tree (a piece) begins at, or `none` when it has no text. */
export function firstAt (node, none = 0) {
  if (node.text != null) return node.at ?? none
  for (const c of node.children ?? []) { const at = firstAt(c, null); if (at != null) return at }
  return none
}

/**
 * A stored place against the book as it is counted now. pos: [c, n, at]; f: the fingerprint stored beside it; known:
 * { n, f }. -> { c, about }. about: the book is another one than it was counted in, so the place is the same share of
 * it, and must not be written back before a page is turned.
 */
export function readPlace (pos, f, known) {
  const [c, n] = pos
  const fits = (!f || !known.f || f === known.f) && (!n || n === known.n) && c <= known.n
  if (fits) return { c, about: false }
  return { c: n ? Math.min(known.n, Math.round(Math.min(1, c / n) * known.n)) : Math.min(c, known.n), about: true }
}

/** How far into the book, in whole percent: 100 only at its very end, and no number while the book is not counted. */
export const percent = (c, n) => n > 0 ? Math.max(0, Math.min(100, Math.floor(100 * c / n))) : null

/** The chapter a place is in, of toc [[depth, title, c], …]: the last entry that begins at it or before, or null. */
export function chapterAt (toc, c) {
  let now = null
  for (const e of toc ?? []) if (e[2] <= c && (!now || e[2] >= now[2])) now = e
  return now
}

/** Where the chapter after (by 1) or before (by -1) begins, or null. Back goes to the start of this one first. */
export function chapterStep (starts, c, by) {
  const list = [...new Set(starts)].sort((a, b) => a - b)
  return (by > 0 ? list.find(x => x > c) : list.findLast(x => x < c)) ?? null
}

/* ------------------------------------------------------------- when a place is written */

/**
 * Decides when the page that is open becomes the stored place. write(c) stores it; back(c): a place that a jump left.
 * Opening a book writes nothing. Turning writes, at most every PLACE.every. A jump writes only after the first turn there or
 * PLACE.settle. leave(): the page goes away, so what waits is written now.
 */
export function createKeeper ({ write, back = () => {}, timers = globalThis, now = Date.now }) {
  let c = null // the page that is open
  let due = false // it is not written yet
  let wrote = -Infinity
  let timer = null
  const stop = () => { timers.clearTimeout(timer); timer = null }
  const save = () => { stop(); due = false; wrote = now(); write(c) }
  const later = ms => { if (!timer) timer = timers.setTimeout(() => { timer = null; save() }, ms) }
  return {
    open (at) { stop(); due = false; c = at },
    turn (at) {
      if (!due) stop() // the wait after a jump is over
      c = at; due = true
      const rest = wrote + PLACE.every - now()
      if (rest <= 0) save(); else later(rest)
    },
    /** keep: false for going back, which leaves no new way back. */
    jump (to, { keep = true } = {}) {
      if (due) save()
      stop()
      if (keep && c != null && c !== to) back(c)
      c = to
      later(PLACE.settle)
    },
    /** The same page, whose first word is another one now: the window or the letters changed. Nothing is written. */
    get at () { return c },
    leave () { if (due) save(); stop() }
  }
}

/* ------------------------------------------------------------- what was worked out about a book */

export const TEXTS = { records: 300, bytes: 256 * 1024 }
const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v)
const count = v => Number.isSafeInteger(v) && v >= 0 && v <= PLACE.chars
const line = (v, max) => typeof v === 'string' && v.length <= max

/** A record of the store `texts`, checked again when it is read: null when anything in it is not as it was written. items: of the spine. */
export function readText (r, items) {
  if (!isObj(r) || r.v !== 1 || !count(r.n) || !/^(?:[0-9a-f]{32})?$/.test(r.f) || !Array.isArray(r.s) || r.s.length !== items || !r.s.every(count)) return null
  if (r.s.reduce((a, b) => a + b, 0) !== r.n) return null
  const toc = Array.isArray(r.toc) && r.toc.every(e => Array.isArray(e) && e.length === 3 && count(e[0]) && e[0] < 8 && line(e[1], 300) && count(e[2]) && e[2] <= r.n) ? r.toc : null
  const pages = Array.isArray(r.pages) && r.pages.every(e => Array.isArray(e) && e.length === 2 && line(e[0], 300) && count(e[1]) && e[1] <= r.n) ? r.pages : null
  const left = isObj(r.left) && Object.entries(noLeft()).every(([k, v]) => Object.keys(v).every(w => Number.isSafeInteger(r.left[k]?.[w]) && r.left[k][w] >= 0)) ? r.left : null
  return toc && pages && left ? { s: r.s, n: r.n, f: r.f, toc, pages, left } : null
}

/** What countBook found, as it is stored: without the printed pages when it is too large with them, null when it is even so. */
export function writeText ({ s, n, f, toc, pages, left }, at) {
  const fits = r => JSON.stringify(r).length <= TEXTS.bytes
  const r = { v: 1, f, n, s, toc, pages, left, at }
  return fits(r) ? r : fits({ ...r, pages: [] }) ? { ...r, pages: [] } : null
}
