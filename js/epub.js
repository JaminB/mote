// The inside of an EPUB: what the book is called, in which order its chapters stand, its contents, its
// cover, and whether it is locked. Every string in it is a stranger's: cut to its cap and cleaned, drawn
// only as text. A lock is told and never opened; there is no code here that could. Pure, over bookzip.js.
//
// Exports, exactly (others build on them):
//   EPUB_LIMITS   every cap below. They are part of how a place in a book is counted (chapter, items): a
//                 change moves places that are stored.
//   openEpub(read, size, limits?) -> Promise of a book; read and size as for openZip (bookzip.js).
//       Throws BookError: 'damaged' (no zip, no container, no package file, no spine), 'too-large' (the
//       file, or all text in it together, told before any of it is read), 'incomplete', or a lock's code
//       when even the package file is locked. Anything read() throws comes through as it is.
//     book.details    { title, authors: [..], language, publisher, year, description, subject, isbn, series,
//                       seriesIndex }: '' (authors: [], year and seriesIndex: null) where the book says nothing
//     book.reason     '' or 'fixed-layout' (it opens all the same) or 'locked:adobe' | 'locked:apple' |
//                     'locked:lcp' | 'locked:other' (details and cover only; text() refuses with this code)
//     book.fixed      made of fixed pages        book.rtl   its pages go from right to left
//     book.version    2 or 3
//     book.spine      [{ name, type, size, linear, there }] in reading order. there: false is a chapter that
//                     is not in the file; it keeps its number. size: bytes as claimed, 0 when not there
//     book.timings    names of the files that say which words are spoken when (media overlays), in reading order
//     book.type(name) the media type the package file gives a file, '' when it names none
//     book.hidden     Set of names that are scrambled or encrypted (fonts are scrambled in books that have
//                     no lock): bytes() and head() refuse them with 'locked'
//     book.fonts      the names of its font files that are not scrambled
//     book.contents() -> Promise<{ contents: [{ title, depth, name, hash, at }], pages: [{ label, name, hash, at }] }>
//                     the contents in order, nested by depth (0 to 7), and the printed pages. name: '' leads
//                     nowhere (a heading, or a place that is not in the book); at: the first spine item that
//                     is this file, or -1. Empty when there are none or the book is locked
//     book.cover()    -> Promise<name>: the cover picture's file, or ''
//     book.find(base, href) -> { name, hash } of a file that is in the book, or null ("not in the book")
//     book.text(name, max?) -> Promise<string>: a file as text (chapter's cap when max is left out).
//                     'too-large' over its cap, or when all text read passes the whole book's limit
//     book.bytes(name, max?), book.head(name, n) -> Promise<Uint8Array>: as of openZip, for pictures, fonts
//   packageDetails(bytes) -> details as above, of a package file that stands alone (Calibre's metadata.opf), or null
//   resolvePath(base, href) -> { name, hash } or null: where a link in the file `base` leads; null for an
//                     address with a scheme or a host, and for one that leaves the book's root
//   decodeText(bytes) -> string: by its mark, else by what its XML line says, else UTF-8
//   cleanLine(s, max) -> string: one line without control and direction characters, at most max long
//   isbnOf(s)         -> the ISBN's digits when form and check digit are right, else ''
import { openZip, kindOfName, BookError } from './bookzip.js'
import { parseDocument, DomError } from './source-dom.js'

const MiB = 1024 * 1024
export const EPUB_LIMITS = {
  text: 256 * MiB, // everything Mote parses as text, together
  chapter: 16 * MiB,
  package: 4 * MiB, // package file, contents and the files of META-INF, each (the parser itself stops at 2 Mi characters)
  page: MiB, // the cover's page, read only for its picture
  items: 20_000, // of the spine
  contents: 10_000,
  depth: 8,
  pages: 2_000,
  title: 300,
  name: 200, // an author, and every other detail
  authors: 8,
  description: 4_000
}

const fail = (code, message) => { throw new BookError(code, message) }

// ---- text ----
const BIDI = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g // could turn a name around on the screen
const cut = (s, max) => s.slice(0, max).replace(/[\ud800-\udbff]$/, '').trim() // never half a character
export const cleanLine = (s, max) => cut(String(s ?? '').slice(0, max * 8).replace(BIDI, '').replace(/\p{Cs}/gu, '').replace(/[\p{Cc}\s]+/gu, ' ').trim(), max)

export function decodeText (b) {
  const as = label => new TextDecoder(label).decode(b)
  if (b[0] === 0xff && b[1] === 0xfe) return as('utf-16le')
  if (b[0] === 0xfe && b[1] === 0xff) return as('utf-16be')
  if (b[0] === 0x3c && b[1] === 0 && b[3] === 0) return as('utf-16le')
  if (b[0] === 0 && b[1] === 0x3c && b[2] === 0) return as('utf-16be')
  const said = /^\s*<\?xml[^>]*?\sencoding\s*=\s*["']([\w.:-]{1,40})["']/.exec(String.fromCharCode(...b.subarray(0, 200)))?.[1]
  // a file whose first line reads as ASCII is not UTF-16, whatever that line says
  if (said && !/^(?:utf-?8|utf-?16)/i.test(said)) try { return as(said) } catch { /* no such encoding */ }
  return as('utf-8')
}

export function isbnOf (v) {
  const s = String(v ?? '').slice(0, 100).replace(/^\s*(?:urn:)?isbn(?:-1[03])?[:\s]*/i, '').replace(/[\s\u2010-\u2015-]/g, '').toUpperCase()
  const sum = f => [...s].reduce((a, c, i) => a + (c === 'X' ? 10 : +c) * f(i), 0)
  if (/^97[89]\d{10}$/.test(s)) return sum(i => i % 2 ? 3 : 1) % 10 === 0 ? s : ''
  if (/^\d{9}[\dX]$/.test(s)) return sum(i => 10 - i) % 11 === 0 ? s : ''
  return ''
}

// ---- paths ----
const decoded = s => { try { return decodeURIComponent(s) } catch { return s } }
function walkPath (base, href, decode) {
  if (typeof href !== 'string' || /^\s*(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(href)) return null
  const [, path, hash] = /^([^?#]*)(?:\?[^#]*)?(?:#([\s\S]*))?$/.exec(href.trim())
  const parts = path === '' ? base.split('/') : path[0] === '/' ? [] : base.split('/').slice(0, -1)
  for (const raw of path === '' ? [] : path.split('/')) {
    const s = decode ? decoded(raw) : raw
    if (s === '' || s === '.') continue
    if (s === '..') { if (!parts.length) return null; parts.pop(); continue }
    if (decode && s.includes('/') && !raw.includes('/')) return null // a slash in disguise
    parts.push(s)
  }
  return { name: parts.join('/'), hash: decoded(hash ?? '').slice(0, 1000) }
}
export const resolvePath = (base, href) => walkPath(base, href, true)

// ---- trees: names without their prefix, since books choose any (`dc:title`, `opf:item`, `title`) ----
const local = s => s.slice(s.lastIndexOf(':') + 1).toLowerCase()
function all (node, name, out = []) {
  for (const c of node.children) {
    if (!c.tag) continue
    if (local(c.tag) === name) out.push(c)
    all(c, name, out)
  }
  return out
}
const first = (node, name) => node ? all(node, name)[0] : undefined
const kids = (node, name) => node.children.filter(c => c.tag && (!name || local(c.tag) === name))
const NOTHING = { attrs: {} }
function attr (node, name) { // name in small letters
  if (Object.hasOwn(node.attrs, name)) return node.attrs[name]
  const key = Object.keys(node.attrs).find(k => local(k) === name)
  return key === undefined ? '' : node.attrs[key]
}
const BLOCK = new Set(['p', 'div', 'li', 'tr', 'blockquote', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6'])
const SILENT = new Set(['script', 'style', 'template', 'noscript', 'iframe', 'title'])
// the words under a node, blocks on lines of their own; at most about max characters
function words (node, max) {
  let out = ''
  const walk = nd => {
    for (const c of nd.children) {
      if (out.length > max) return
      if (!c.tag) { out += c.text.slice(0, max).replace(/\s+/g, gap => /\n\s*\n/.test(gap) ? '\n\n' : ' '); continue }
      const t = local(c.tag)
      if (SILENT.has(t)) continue
      if (t === 'br') { out += '\n'; continue }
      if (BLOCK.has(t)) out += '\n'
      walk(c)
      if (BLOCK.has(t)) out += '\n'
    }
  }
  walk(node)
  return out
}
// A description is HTML written as text, or HTML itself, or plain: it becomes plain text with its paragraphs.
function plainText (node, max) {
  let s = words(node, max * 8)
  if (/<[a-z!/]|&[#a-z]/i.test(s)) s = words(parseDocument(s, 'html'), max * 4)
  const lines = s.replace(BIDI, '').replace(/\p{Cs}/gu, '').split('\n').map(l => l.replace(/[\p{Cc}\s]+/gu, ' ').trim())
  return cut(lines.join('\n').replace(/\n{3,}/g, '\n\n').trim(), max)
}

// ---- the package file ----
function detailsOf (meta, L) {
  const none = { title: '', authors: [], language: '', publisher: '', year: null, description: '', subject: '', isbn: '', series: '', seriesIndex: null }
  if (!meta) return none
  const line = (n, max = L.name) => n ? cleanLine(words(n, max * 8), max) : ''
  const metas = all(meta, 'meta')
  const more = new Map() // id -> { property: value }, EPUB 3's way to say more about an element
  for (const m of metas) {
    const of = attr(m, 'refines').replace(/^#/, '')
    if (!of) continue
    if (!more.has(of)) more.set(of, new Map())
    const prop = local(attr(m, 'property'))
    if (!more.get(of).has(prop)) more.get(of).set(prop, line(m))
  }
  const said = (n, prop) => more.get(attr(n, 'id'))?.get(prop) ?? ''
  const named = name => cleanLine(attr(metas.find(m => attr(m, 'name').toLowerCase() === name && attr(m, 'content')) ?? NOTHING, 'content'), L.name)

  const titles = all(meta, 'title').filter(t => line(t))
  const title = line(titles.find(t => said(t, 'title-type') === 'main') ?? titles[0], L.title)

  const people = all(meta, 'creator').map(n => ({ name: line(n), role: (attr(n, 'role') || said(n, 'role')).toLowerCase() })).filter(p => p.name)
  const wrote = [...people.filter(p => p.role === 'aut'), ...people.filter(p => !p.role)]
  const authors = [...new Set((wrote.length ? wrote : people).map(p => p.name))].slice(0, L.authors)

  const lang = all(meta, 'language').map(n => line(n).replace(/_/g, '-')).find(s => /^[a-z]{2,3}(?:-[a-z\d]{1,8})*$/i.test(s)) ?? ''
  const dates = all(meta, 'date').filter(n => attr(n, 'event') !== 'modification')
  // Calibre writes the year 101 where it knows none
  const years = [...dates.filter(n => /publication/i.test(attr(n, 'event'))), ...dates].map(n => +(/(?:^|\D)(\d{4})(?!\d)/.exec(line(n))?.[1] ?? 0))
  const year = years.find(y => y >= 1000 && y <= 2100) ?? null

  // A number that says it is an ISBN goes first; one that says nothing must be of the long form, since one
  // in eleven numbers of ten digits passes the short form's check by chance.
  const ids = all(meta, 'identifier').map(n => ({ v: line(n), scheme: attr(n, 'scheme') || said(n, 'identifier-type') }))
  const isbn = ids.filter(i => /isbn|^(?:02|15)$/i.test(i.scheme) || /^(?:urn:)?isbn/i.test(i.v)).map(i => isbnOf(i.v)).find(Boolean) ??
    ids.filter(i => !i.scheme).map(i => isbnOf(i.v)).find(s => s?.length === 13) ?? ''

  const set = metas.find(m => local(attr(m, 'property')) === 'belongs-to-collection' && !attr(m, 'refines') && ['', 'series'].includes(said(m, 'collection-type')) && line(m))
  const series = set ? line(set) : named('calibre:series')
  const no = /^\d{1,5}(?:\.\d{1,3})?(?![\d.])/.exec(set ? said(set, 'group-position') : named('calibre:series_index'))
  const about = first(meta, 'description')
  return {
    title,
    authors,
    language: cut(lang, 35),
    publisher: line(first(meta, 'publisher')),
    year,
    description: about ? plainText(about, L.description) : '',
    subject: all(meta, 'subject').map(n => line(n)).find(Boolean) ?? '',
    isbn,
    series,
    seriesIndex: series && no ? +no[0] : null
  }
}

export function packageDetails (bytes) {
  try {
    const pkg = first(parseDocument(decodeText(bytes), 'xml'), 'package')
    return pkg ? detailsOf(kids(pkg, 'metadata')[0], EPUB_LIMITS) : null
  } catch (err) { if (!(err instanceof DomError)) throw err; return null }
}

// ---- locks: only whether there is one, and whose ----
// Scrambled fonts (two public ways of hiding them from being copied) are no lock: the book can be read.
const FONT_WAYS = new Set(['http://www.idpf.org/2008/embedding', 'http://ns.adobe.com/pdf/enc#RC'])
const ADOBE = 'http://ns.adobe.com/adept'

// What META-INF says. lock: the whole book's code, or ''; hidden: all names listed as encrypted; strong: those
// of them that are more than scrambled fonts; way: the code that holds when a chapter is among these.
async function locksOf (zip, load, L) {
  const out = { lock: '', hidden: new Set(), strong: new Set(), way: 'locked:other' }
  if (zip.has('META-INF/rights.xml')) {
    let rights = ''
    try { rights = decodeText(await zip.bytes('META-INF/rights.xml', L.package)) } catch (err) { if (!damage(err)) throw err }
    if (rights.includes(ADOBE)) out.lock = 'locked:adobe'
  }
  if (!out.lock && zip.has('META-INF/sinf.xml')) out.lock = 'locked:apple'
  if (!out.lock && zip.has('META-INF/license.lcpl')) out.lock = 'locked:lcp'
  if (!out.lock && zip.locked) out.lock = 'locked:other'
  if (!zip.has('META-INF/encryption.xml')) return out
  try {
    const raw = decodeText(await zip.bytes('META-INF/encryption.xml', L.package))
    if (raw.includes(ADOBE)) out.way = 'locked:adobe'
    else if (/license\.lcpl|readium\.org\/2014\/01\/lcp/.test(raw)) out.way = 'locked:lcp'
    for (const d of all(load(raw), 'encrypteddata')) {
      const way = attr(kids(d, 'encryptionmethod')[0] ?? NOTHING, 'algorithm')
      const name = lookUp(zip, '', attr(first(d, 'cipherreference') ?? NOTHING, 'uri'))?.name
      if (!name) continue
      out.hidden.add(name)
      if (!FONT_WAYS.has(way)) out.strong.add(name)
    }
  } catch (err) {
    if (!damage(err)) throw err
    out.lock ||= out.way // it says something is encrypted, and not what
  }
  return out
}
const damage = err => err instanceof DomError || (err instanceof BookError && err.code !== 'incomplete')

// Some books write a name in a link as it stands in the zip, with its %20: tried second.
function lookUp (zip, base, href) {
  for (const decode of [true, false]) {
    const to = walkPath(base, href, decode)
    if (to && zip.has(to.name)) return to
  }
  return null
}

const TEXT_TYPE = /^(?:text\/|application\/(?:[\w.-]+\+)?xml\b|image\/svg)/i
const isPicture = type => /^image\/(?!svg)/i.test(type)
const PICTURE_TYPES = { jpg: 'image/jpeg', jpeg: 'image/jpeg', jpe: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp' }

export async function openEpub (read, size, limits = {}) {
  const { zip: zipLimits, ...own } = limits
  const L = { ...EPUB_LIMITS, ...own }
  const zip = await openZip(read, size, zipLimits)

  // The whole book's limit: first by the files' names alone, then with every file the package file calls
  // text, last with whatever is read as text all the same.
  let spent = zip.claims.text
  const counted = new Set()
  const charge = name => {
    if (kindOfName(name) !== 'text' && !counted.has(name)) { counted.add(name); spent += zip.info(name)?.size ?? 0 }
    if (spent > L.text) fail('too-large', `the book's text is larger than ${L.text} bytes`)
  }
  charge('')

  const load = raw => parseDocument(raw, 'xml')
  const locks = await locksOf(zip, load, L)
  const required = async (name, what) => { // a file without which there is no book
    if (!zip.has(name)) fail('damaged', `the book has no ${what}`)
    if (zip.info(name).locked || locks.strong.has(name)) fail(locks.lock || locks.way, `the book's ${what} is locked`)
    charge(name)
    try { return load(decodeText(await zip.bytes(name, L.package))) } catch (err) {
      if (!damage(err)) throw err
      throw new BookError('damaged', `the book's ${what} cannot be read: ${err.message}`, { cause: err })
    }
  }
  const roots = all(await required('META-INF/container.xml', 'container'), 'rootfile').filter(r => attr(r, 'full-path'))
  const root = roots.find(r => attr(r, 'media-type') === 'application/oebps-package+xml') ?? roots[0]
  const opfName = (root && lookUp(zip, '', attr(root, 'full-path'))?.name) ?? ''
  const pkg = first(await required(opfName, 'package file'), 'package')
  if (!pkg) fail('damaged', 'the book has no package file')

  const find = (base, href) => lookUp(zip, base, href)
  const items = new Map()
  const types = new Map()
  const manifest = kids(pkg, 'manifest')[0]
  for (const n of manifest ? all(manifest, 'item') : []) {
    const href = attr(n, 'href')
    const name = find(opfName, href)?.name ?? ''
    const item = { name, type: attr(n, 'media-type').trim().toLowerCase(), props: attr(n, 'properties').split(/\s+/), timing: attr(n, 'media-overlay') }
    if (!items.has(attr(n, 'id'))) items.set(attr(n, 'id'), item)
    if (name && !types.has(name)) types.set(name, item.type)
    if (name && TEXT_TYPE.test(item.type)) charge(name)
  }
  const spineNode = kids(pkg, 'spine')[0]
  const places = new Map() // name -> its first number in the spine
  let fixedItems = 0
  const spine = (spineNode ? all(spineNode, 'itemref') : []).slice(0, L.items).map((n, i) => {
    const it = items.get(attr(n, 'idref')) ?? { name: '', type: '' }
    if (/(?:^|[\s:])layout-pre-paginated(?:\s|$)/.test(attr(n, 'properties'))) fixedItems++
    if (it.name && !places.has(it.name)) places.set(it.name, i)
    if (it.name) charge(it.name)
    return { name: it.name, type: it.type, size: zip.info(it.name)?.size ?? 0, linear: attr(n, 'linear').toLowerCase() !== 'no', there: it.name !== '' }
  })
  if (!places.size) fail('damaged', 'the book has no chapters')

  // the files that say which words are spoken when: counted as text already, so reading them costs the book nothing of its limit
  const timings = [...new Set((spineNode ? all(spineNode, 'itemref') : []).slice(0, L.items).map(n => items.get(items.get(attr(n, 'idref'))?.timing)).filter(t => t?.name && t.type === 'application/smil+xml').map(t => t.name))]

  const meta = kids(pkg, 'metadata')[0]
  const metas = meta ? all(meta, 'meta') : []
  const byName = name => metas.find(m => attr(m, 'name').toLowerCase() === name)
  let fixed = fixedItems === spine.length ||
    metas.some(m => attr(m, 'property') === 'rendition:layout' && words(m, 100).trim() === 'pre-paginated') ||
    (!!byName('fixed-layout') && /^(?:true|yes)$/i.test(attr(byName('fixed-layout'), 'content')))
  const APPLE = 'META-INF/com.apple.ibooks.display-options.xml'
  if (!fixed && zip.has(APPLE)) {
    try {
      fixed = all(load(decodeText(await zip.bytes(APPLE, L.package))), 'option').some(o => attr(o, 'name') === 'fixed-layout' && words(o, 100).trim() === 'true')
    } catch (err) { if (!damage(err)) throw err }
  }

  const lock = locks.lock || (spine.some(s => locks.strong.has(s.name)) ? locks.way : '')
  const unhidden = name => { if (locks.hidden.has(name)) fail('locked', `"${name}" is locked`) }

  async function text (name, max = L.chapter) {
    if (lock) fail(lock, 'the book is locked')
    unhidden(name)
    if (zip.has(name)) charge(name)
    return decodeText(await zip.bytes(name, max))
  }

  // ---- contents ----
  const target = (base, href) => {
    const to = href ? find(base, href) : null
    return to ? { name: to.name, hash: to.hash, at: places.get(to.name) ?? -1 } : { name: '', hash: '', at: -1 }
  }
  const label = n => n ? cleanLine(words(n, L.name * 8), L.name) : ''
  function fromNav (doc, base) {
    const navs = all(doc, 'nav')
    const of = type => navs.find(n => attr(n, 'type').split(/\s+/).includes(type))
    const contents = []
    const list = (ol, depth) => {
      for (const li of kids(ol, 'li')) {
        if (contents.length >= L.contents) return
        const own = kids(li).find(c => !['ol', 'ul'].includes(local(c.tag)))
        const a = own && (local(own.tag) === 'a' ? own : first(own, 'a'))
        const title = label(own)
        if (title) contents.push({ title, depth, ...target(base, a ? attr(a, 'href') : '') })
        for (const sub of depth + 1 < L.depth ? kids(li, 'ol') : []) list(sub, depth + 1)
      }
    }
    const toc = first(of('toc'), 'ol')
    if (toc) list(toc, 0)
    const printed = of('page-list')
    const pages = (printed ? all(printed, 'a') : []).slice(0, L.pages).map(a => ({ label: label(a), ...target(base, attr(a, 'href')) }))
    return { contents, pages }
  }
  function fromNcx (doc, base) {
    const contents = []
    const src = n => attr(kids(n, 'content')[0] ?? NOTHING, 'src')
    const list = (node, depth) => {
      for (const p of kids(node, 'navpoint')) {
        if (contents.length >= L.contents) return
        const title = label(kids(p, 'navlabel')[0])
        if (title) contents.push({ title, depth, ...target(base, src(p)) })
        if (depth + 1 < L.depth) list(p, depth + 1)
      }
    }
    const map = first(doc, 'navmap')
    if (map) list(map, 0)
    const pages = all(doc, 'pagetarget').slice(0, L.pages).map(p => ({ label: label(kids(p, 'navlabel')[0]) || cleanLine(attr(p, 'value'), L.name), ...target(base, src(p)) }))
    return { contents, pages }
  }
  async function contents () {
    const out = { contents: [], pages: [] }
    if (lock) return out
    const listed = [...items.values()].filter(i => i.name)
    const nav = listed.find(i => i.props.includes('nav'))
    const ncx = [items.get(spineNode ? attr(spineNode, 'toc') : '')].find(i => i?.name) ?? listed.find(i => i.type === 'application/x-dtbncx+xml')
    // the nav is a page, so its named characters (&nbsp;) are those of HTML; the older file is plain XML
    for (const [it, mode, from] of [[nav, 'html', fromNav], [ncx, 'xml', fromNcx]]) {
      if (!it || (out.contents.length && out.pages.length)) continue
      try {
        const got = from(parseDocument(await text(it.name, L.package), mode), it.name)
        if (!out.contents.length) out.contents = got.contents
        if (!out.pages.length) out.pages = got.pages.filter(p => p.label && p.name)
      } catch (err) { if (!damage(err)) throw err } // a book without contents can still be read
    }
    return out
  }

  // ---- the cover ----
  const typeOf = name => types.get(name) || PICTURE_TYPES[/\.(\w+)$/.exec(name)?.[1].toLowerCase()] || ''
  const usable = name => name && isPicture(typeOf(name)) && !locks.hidden.has(name) ? name : ''
  async function cover () {
    const marked = [...items.values()].find(i => i.props.includes('cover-image') && usable(i.name))
    if (marked) return marked.name
    const said = attr(byName('cover') ?? NOTHING, 'content') // an id; some books write the file itself
    const old = said && (usable(items.get(said)?.name) || usable(find(opfName, said)?.name))
    if (old) return old
    const guide = kids(pkg, 'guide')[0]
    const ref = guide && all(guide, 'reference').find(r => attr(r, 'type').toLowerCase() === 'cover')
    const page = ref && find(opfName, attr(ref, 'href'))?.name
    if (page && usable(page)) return page
    if (page && !lock) {
      try {
        const doc = parseDocument(await text(page, L.page), 'html')
        for (const n of [...all(doc, 'img'), ...all(doc, 'image')]) {
          const name = usable(find(page, attr(n, 'src') || attr(n, 'href'))?.name)
          if (name) return name
        }
      } catch (err) { if (!damage(err)) throw err }
    }
    const called = zip.names.filter(n => /(?:^|\/)cover[^/]*$/i.test(n) && usable(n))
    return called.sort((a, b) => a.length - b.length)[0] ?? ''
  }

  return {
    details: detailsOf(meta, L),
    reason: lock || (fixed ? 'fixed-layout' : ''),
    fixed,
    rtl: !!spineNode && attr(spineNode, 'page-progression-direction').toLowerCase() === 'rtl',
    version: /^\s*3/.test(attr(pkg, 'version')) ? 3 : 2,
    spine,
    timings,
    hidden: locks.hidden,
    fonts: zip.names.filter(n => kindOfName(n) === 'font' && !locks.hidden.has(n) && !zip.info(n).locked),
    type: name => types.get(name) ?? '',
    size: name => zip.info(name)?.size ?? 0,
    find,
    contents,
    cover,
    text,
    async bytes (name, max) { unhidden(name); return zip.bytes(name, max) },
    async head (name, n) { unhidden(name); return zip.head(name, n) }
  }
}
