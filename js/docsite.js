// The documentation site (docs/index.html): its manifest, its routes, where a document's links go, the search
// over every page, and the parsed tree (markdown.js) built into elements. Pure: docs/site.js is the thin shell
// that fetches files and listens for events.
//
// Routes live in the fragment so the site is one static page and a document's relative links keep working on
// GitHub: `#/` is docs/README.md, `#/getting-started` is docs/getting-started.md and `#/playing/keyboard-shortcuts`
// is a heading on that page.
import { tokens } from './query.js'
import { plainText } from './markdown.js'
import { SOURCE } from './platform.js'

export const INDEX = 'README'
export const NAV_LIMITS = Object.freeze({ sections: 20, pages: 100, title: 80 })
const PAGE_FILE = /^(?:[a-z0-9][a-z0-9-]*|README)\.md$/

/**
 * docs/nav.json: { sections: [{ title, pages: [{ file, title }] }] }, checked. -> { sections: [{ title, pages:
 * [{ id, file, title }] }], pages: [the same pages in reading order] } or null when it is not a manifest.
 */
export function parseNav (json) {
  const secs = json?.sections
  if (!Array.isArray(secs) || !secs.length || secs.length > NAV_LIMITS.sections) return null
  const pages = []
  const seen = new Set()
  const okTitle = t => typeof t === 'string' && t.trim() && t.length <= NAV_LIMITS.title
  const sections = []
  for (const s of secs) {
    if (!okTitle(s?.title) || !Array.isArray(s.pages) || !s.pages.length) return null
    const list = []
    for (const p of s.pages) {
      if (!okTitle(p?.title) || typeof p.file !== 'string' || !PAGE_FILE.test(p.file) || seen.has(p.file)) return null
      seen.add(p.file)
      const page = { id: p.file.slice(0, -3), file: p.file, title: p.title.trim() }
      list.push(page)
      pages.push(page)
    }
    sections.push({ title: s.title.trim(), pages: list })
  }
  if (pages.length > NAV_LIMITS.pages || !pages.some(p => p.id === INDEX)) return null
  return { sections, pages }
}

/** A page's address on the site: '#/' for the index, '#/<id>', '#/<id>/<heading id>'. */
export function docHref (id, anchor = null) {
  const page = id === INDEX && !anchor ? '' : id
  return '#/' + page + (anchor ? '/' + anchor : '')
}

/**
 * The fragment -> { id, anchor } of a page the manifest lists, or { id: null, asked } for a page it does not.
 * pages: parseNav().pages.
 */
export function docRoute (hash, pages = []) {
  const h = String(hash ?? '')
  if (h === '' || h === '#' || h === '#/') return { id: INDEX, anchor: null }
  if (!h.startsWith('#/')) return { id: INDEX, anchor: null }
  let parts
  try { parts = h.slice(2).split('/').map(decodeURIComponent) } catch { return { id: null, asked: h.slice(2, 80) } }
  if (parts.length > 2 || parts.some(p => p.length > 200)) return { id: null, asked: h.slice(2, 80) }
  const [id, anchor = null] = parts
  if (!pages.some(p => p.id === id)) return { id: null, asked: id.slice(0, 80) }
  return { id, anchor: anchor || null }
}

/** The pages before and after one, in reading order. -> { prev, next } (pages or null). */
export function neighbours (pages, id) {
  const i = pages.findIndex(p => p.id === id)
  if (i < 0) return { prev: null, next: null }
  return { prev: pages[i - 1] || null, next: pages[i + 1] || null }
}

export const editUrl = file => `${SOURCE.repo}/edit/main/docs/${file}`
export const repoUrl = (path, anchor = null) => `${SOURCE.repo}/blob/main/${path}${anchor ? '#' + anchor : ''}`

/**
 * Where a link a document makes (markdown.js linkTarget) leads on the site, read from the page `from`.
 * -> { href, external } (external: opens apart from the docs, rel="noopener noreferrer")
 */
export function siteLink (target, from = INDEX) {
  switch (target?.kind) {
    case 'doc': return { href: docHref(target.page, target.anchor), external: false }
    case 'anchor': return { href: docHref(from, target.anchor), external: false }
    case 'app': return { href: '../' + (target.route === '#/' ? '' : target.route), external: false }
    case 'repo': return { href: repoUrl(target.path, target.anchor), external: true }
    case 'ext': return { href: target.url, external: true }
  }
  return null
}

/* ------------------------------------------------------------------ search */

const SNIPPET = 140
const flat = s => s.replace(/\s+/g, ' ').trim()

/**
 * Every page cut into sections at its h2 and h3 headings, for search. docs: [{ id, title, nodes }] in reading
 * order. -> [{ page, title, anchor, heading, text, order }]
 */
export function searchIndex (docs) {
  const out = []
  for (const d of docs || []) {
    let cur = { page: d.id, title: d.title, anchor: null, heading: '', parts: [] }
    const done = () => { out.push({ page: cur.page, title: cur.title, anchor: cur.anchor, heading: cur.heading, text: flat(cur.parts.join(' ')), order: out.length }) }
    for (const x of d.nodes || []) {
      if (x.t === 'h' && (x.level === 2 || x.level === 3)) {
        done()
        cur = { page: d.id, title: d.title, anchor: x.id, heading: flat(plainText(x.kids)), parts: [] }
      } else if (!(x.t === 'h' && x.level === 1)) cur.parts.push(plainText([x]))
    }
    done()
  }
  return out
}

const has = (text, tok) => tokens(text).some(w => w.startsWith(tok))

/**
 * The sections that hold every word of the query, best first: a word in the page's title counts most, then in
 * the heading, then in the text. -> [{ page, anchor, title, heading, snippet, score }], at most `limit`.
 */
export function searchDocs (index, query, limit = 10) {
  const want = tokens(query).slice(0, 8)
  if (!want.length) return []
  const hits = []
  for (const e of index || []) {
    let score = 0
    let all = true
    for (const t of want) {
      const s = (has(e.title, t) ? 6 : 0) + (has(e.heading, t) ? 4 : 0) + (has(e.text, t) ? 1 : 0)
      if (!s) { all = false; break }
      score += s
    }
    if (all) hits.push({ e, score })
  }
  hits.sort((a, b) => b.score - a.score || a.e.order - b.e.order)
  return hits.slice(0, limit).map(({ e, score }) => ({ page: e.page, anchor: e.anchor, title: e.title, heading: e.heading, snippet: snippet(e.text, want), score }))
}

// A piece of the text around the first word of the query found in it.
function snippet (text, want) {
  const low = text.toLowerCase()
  let at = -1
  for (const t of want) { const i = low.indexOf(t); if (i >= 0 && (at < 0 || i < at)) at = i }
  if (at < 0 || text.length <= SNIPPET) return text.slice(0, SNIPPET) + (text.length > SNIPPET ? '…' : '')
  const start = Math.max(0, Math.min(at - 40, text.length - SNIPPET))
  const cut = text.slice(start, start + SNIPPET)
  return (start > 0 ? '…' : '') + cut + (start + SNIPPET < text.length ? '…' : '')
}

/* ------------------------------------------------------------------ elements */

const NOTE_WORD = { note: 'Note', tip: 'Tip', important: 'Important', warning: 'Warning', caution: 'Caution' }

/**
 * The parsed document as elements: createElement and text nodes only, never HTML. doc: a document (or anything
 * with createElement / createTextNode); from: the page being shown, for its anchors.
 * -> an array of elements to put in the article
 */
export function toDom (nodes, doc, from = INDEX) {
  const el = (tag, attrs = {}, kids = []) => {
    const e = doc.createElement(tag)
    for (const [k, v] of Object.entries(attrs)) if (v != null && v !== false) e.setAttribute(k, String(v))
    for (const k of kids) if (k) e.append(k)
    return e
  }
  const text = v => doc.createTextNode(v)
  const inlines = list => (list || []).map(x => {
    switch (x.t) {
      case 'text': return text(x.v)
      case 'code': return el('code', {}, [text(x.v)])
      case 'em': return el('em', {}, inlines(x.kids))
      case 'strong': return el('strong', {}, inlines(x.kids))
      case 'br': return el('br')
      case 'img': return el('img', { src: x.target.src, alt: x.alt, loading: 'lazy' })
      case 'a': {
        const l = siteLink(x.target, from)
        if (!l) return el('span', {}, inlines(x.kids))
        return el('a', l.external ? { href: l.href, target: '_blank', rel: 'noopener noreferrer', class: 'ext' } : { href: l.href }, inlines(x.kids))
      }
    }
    return null
  })
  const item = (it, tight) => {
    const kids = tight ? it.kids.flatMap(b => b.t === 'p' ? inlines(b.kids) : [block(b)]) : it.kids.map(block)
    return el('li', {}, kids)
  }
  const block = x => {
    switch (x.t) {
      case 'h': {
        // h2 and h3 carry a link to themselves, to copy an address that opens the page at that section
        const self = x.level === 2 || x.level === 3
          ? el('a', { class: 'self', href: docHref(from, x.id), 'aria-label': 'Link to the section ' + plainText(x.kids) }, [text('#')])
          : null
        return el('h' + x.level, { id: x.id }, [...inlines(x.kids), self])
      }
      case 'p': return el('p', {}, inlines(x.kids))
      case 'hr': return el('hr')
      case 'pre': return el('pre', { tabindex: '0' }, [el('code', x.lang ? { 'data-lang': x.lang } : {}, [text(x.text)])])
      case 'ul': return el('ul', {}, x.items.map(it => item(it, x.tight)))
      case 'ol': return el('ol', { start: x.start !== 1 ? x.start : null }, x.items.map(it => item(it, x.tight)))
      case 'quote':
        if (!x.note) return el('blockquote', {}, x.kids.map(block))
        return el('aside', { class: 'note ' + x.note, role: 'note' }, [el('p', { class: 'note-h' }, [text(NOTE_WORD[x.note])]), ...x.kids.map(block)])
      case 'table': {
        const cell = (tag, c, i) => el(tag, x.align[i] ? { 'data-align': x.align[i], ...(tag === 'th' ? { scope: 'col' } : {}) } : tag === 'th' ? { scope: 'col' } : {}, inlines(c))
        return el('div', { class: 'tablewrap', tabindex: '0' }, [el('table', {}, [
          el('thead', {}, [el('tr', {}, x.head.map((c, i) => cell('th', c, i)))]),
          el('tbody', {}, x.rows.map(r => el('tr', {}, r.map((c, i) => cell('td', c, i)))))
        ])])
      }
    }
    return null
  }
  return (nodes || []).map(block).filter(Boolean)
}

/**
 * The sticky header's height as the CSS value docs.css keeps an anchored heading below (--dtop-h): whole pixels, rounded
 * up so a fraction never leaves the heading's top under the header. Anything that is not a positive number is null
 * (the caller then leaves the fixed margin in docs.css).
 */
export function headerOffset (height) {
  const n = Number(height)
  return Number.isFinite(n) && n > 0 ? Math.ceil(n) + 'px' : null
}
