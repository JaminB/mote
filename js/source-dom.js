// A small, forgiving HTML/XML reader and CSS selector engine for source definitions (SOURCES.md).
// The page's DOMParser would do, but a definition's fixtures are also run in Node (scripts/plugin.mjs,
// the plugin repository's CI), and a definition must extract exactly the same rows there as in the
// page. So the page and the tools share this one reader. It builds a plain tree (no scripts, no
// loading, no styles: it is data), with hard limits on input size, element count and depth, and the
// selector engine checks a clock between steps. Pure.
//
// HTML: tag names are lowercased; void elements, raw-text elements (script, style) and the usual
// implied end tags (p, li, td, tr, option, dt, dd) are handled; everything else is nested as written
// and stray end tags are ignored. XML: names are kept as written (`media:title`), CDATA is text.
// Selectors: `*`, tag, `#id`, `.class`, `[a]`, `[a=v]`, `[a~=v]`, `[a^=v]`, `[a$=v]`, `[a*=v]`, `[a|=v]`
// (add ` i` for any case), `:first-child`, `:last-child`, `:nth-child(An+B|odd|even)`,
// `:nth-of-type(…)`, `:not(…)`, `:scope`, combinators ` `, `>`, `+`, `~`, and `,` lists. A colon in
// a tag name is escaped: `media\:title`.

export const DOM_LIMITS = { input: 2 * 1024 * 1024, elements: 100_000, depth: 256, selector: 200, text: 100_000 }

export class DomError extends Error {}

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr', 'keygen'])
const RAW = new Set(['script', 'style', 'noscript', 'template', 'iframe', 'xmp', 'noembed', 'noframes'])
const RCDATA = new Set(['title', 'textarea'])
// an open element of the key's kind is closed by a new start tag of one of these
const CLOSED_BY = {
  p: new Set(['p', 'div', 'ul', 'ol', 'dl', 'table', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'section', 'article', 'header', 'footer', 'nav', 'aside', 'blockquote', 'pre', 'form', 'hr', 'figure', 'main', 'li', 'dd', 'dt']),
  li: new Set(['li']),
  dt: new Set(['dt', 'dd']),
  dd: new Set(['dt', 'dd']),
  option: new Set(['option', 'optgroup']),
  td: new Set(['td', 'th', 'tr', 'tbody', 'thead', 'tfoot']),
  th: new Set(['td', 'th', 'tr', 'tbody', 'thead', 'tfoot']),
  tr: new Set(['tr', 'tbody', 'thead', 'tfoot']),
  thead: new Set(['tbody', 'tfoot']),
  tbody: new Set(['tbody', 'tfoot'])
}
const ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', copy: '©', reg: '®', trade: '™', hellip: '…', mdash: '—', ndash: '–',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', laquo: '«', raquo: '»', middot: '·', bull: '•', euro: '€', pound: '£', yen: '¥', cent: '¢',
  sect: '§', deg: '°', plusmn: '±', times: '×', divide: '÷', frac12: '½', frac14: '¼', frac34: '¾', shy: '\u00ad', iexcl: '¡', iquest: '¿',
  aacute: 'á', eacute: 'é', iacute: 'í', oacute: 'ó', uacute: 'ú', agrave: 'à', egrave: 'è', ograve: 'ò', auml: 'ä', euml: 'ë', ouml: 'ö', uuml: 'ü',
  Auml: 'Ä', Ouml: 'Ö', Uuml: 'Ü', szlig: 'ß', ccedil: 'ç', ntilde: 'ñ', Eacute: 'É', acirc: 'â', ecirc: 'ê', ocirc: 'ô', aring: 'å', oslash: 'ø', aelig: 'æ'
}
const XML_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }

/** Decode character references. */
export function decodeEntities (s, xml = false) {
  if (!s.includes('&')) return s
  const named = xml ? XML_ENTITIES : ENTITIES
  return s.replace(/&(#[xX][0-9a-fA-F]{1,6}|#\d{1,7}|[A-Za-z][A-Za-z0-9]{1,31});?/g, (all, e) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
      return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : '\ufffd'
    }
    return Object.prototype.hasOwnProperty.call(named, e) ? named[e] : all
  })
}

const el = (tag, attrs, parent) => ({ tag, attrs, children: [], parent })

/**
 * text -> a document node { tag: '#document', children }. mode: 'html' | 'xml'.
 * check(): called now and then; throws to stop (the caller's clock).
 */
export function parseDocument (text, mode = 'html', check = () => {}) {
  if (typeof text !== 'string') throw new DomError('a document must be text')
  if (text.length > DOM_LIMITS.input) throw new DomError(`the document is larger than ${DOM_LIMITS.input / 1048576} MiB`)
  const xml = mode === 'xml'
  const doc = el('#document', {}, null)
  const stack = [doc]
  let lower = null
  let count = 0
  let i = 0
  const n = text.length
  const top = () => stack[stack.length - 1]
  const addText = s => { if (s) top().children.push({ text: s }) }
  const close = tag => {
    for (let k = stack.length - 1; k > 0; k--) {
      if (stack[k].tag === tag) { stack.length = k; return }
    }
  }
  while (i < n) {
    if ((count & 255) === 0) check()
    const lt = text.indexOf('<', i)
    if (lt < 0) { addText(decodeEntities(text.slice(i), xml)); break }
    if (lt > i) addText(decodeEntities(text.slice(i, lt), xml))
    i = lt
    if (text.startsWith('<!--', i)) { const e = text.indexOf('-->', i + 4); i = e < 0 ? n : e + 3; continue }
    if (text.startsWith('<![CDATA[', i)) { const e = text.indexOf(']]>', i + 9); addText(text.slice(i + 9, e < 0 ? n : e)); i = e < 0 ? n : e + 3; continue }
    if (text[i + 1] === '!' || text[i + 1] === '?') { const e = text.indexOf('>', i); i = e < 0 ? n : e + 1; continue }
    if (text[i + 1] === '/') {
      const m = /^<\/\s*([^\s/>]+)[^>]*>?/.exec(text.slice(i, i + 300))
      if (!m) { addText('<'); i++; continue }
      close(xml ? m[1] : m[1].toLowerCase())
      i += m[0].length
      continue
    }
    const nm = /^<([A-Za-z_][^\s/>]*)/.exec(text.slice(i, i + 300))
    if (!nm) { addText('<'); i++; continue }
    const tag = xml ? nm[1] : nm[1].toLowerCase()
    i += nm[0].length
    // attributes, up to the end of the tag
    const attrs = {}
    let self = false
    for (;;) {
      while (i < n && /\s/.test(text[i])) i++
      if (i >= n) break
      if (text[i] === '>') { i++; break }
      if (text[i] === '/' && text[i + 1] === '>') { self = true; i += 2; break }
      if (text[i] === '/') { i++; continue }
      const am = /^[^\s/>=]+/.exec(text.slice(i, i + 300))
      if (!am) { i++; continue }
      const name = xml ? am[0] : am[0].toLowerCase()
      i += am[0].length
      while (i < n && /\s/.test(text[i])) i++
      let value = ''
      if (text[i] === '=') {
        i++
        while (i < n && /\s/.test(text[i])) i++
        const q = text[i]
        if (q === '"' || q === "'") {
          const e = text.indexOf(q, i + 1)
          value = text.slice(i + 1, e < 0 ? n : e)
          i = e < 0 ? n : e + 1
        } else {
          const vm = /^[^\s>]*/.exec(text.slice(i, i + 4096))
          value = vm[0]
          i += value.length
        }
      }
      if (!Object.prototype.hasOwnProperty.call(attrs, name) && Object.keys(attrs).length < 64) attrs[name] = decodeEntities(value, xml)
    }
    if (!xml) {
      // implied end tags
      for (let k = stack.length - 1; k > 0; k--) {
        const open = stack[k].tag
        const closers = Object.hasOwn(CLOSED_BY, open) ? CLOSED_BY[open] : null // a tag name is the page's text
        if (closers?.has(tag)) { stack.length = k; break }
        if (!closers || open === tag) break
      }
    }
    if (++count > DOM_LIMITS.elements) throw new DomError(`the document has more than ${DOM_LIMITS.elements} elements`)
    const parent = stack.length > DOM_LIMITS.depth ? stack[DOM_LIMITS.depth] : top()
    const node = el(tag, attrs, parent)
    if (xml) node.xml = true
    parent.children.push(node)
    if (self || (!xml && VOID.has(tag))) continue
    if (!xml && (RAW.has(tag) || RCDATA.has(tag))) {
      // once per document, not once per raw-text element; ASCII only, so every index stays where it was
      // (toLowerCase can change the length: 'İ' becomes two characters)
      lower ??= text.replace(/[A-Z]+/g, x => x.toLowerCase())
      // its own end tag only: </scriptfoo> is text inside a script
      let end = lower.indexOf('</' + tag, i)
      while (end >= 0 && !/[\s/>]/.test(lower[end + 2 + tag.length] ?? '>')) end = lower.indexOf('</' + tag, end + 2)
      const body = text.slice(i, end < 0 ? n : end)
      if (RCDATA.has(tag)) node.children.push({ text: decodeEntities(body) })
      i = end < 0 ? n : text.indexOf('>', end) + 1 || n
      continue
    }
    if (stack.length <= DOM_LIMITS.depth) stack.push(node)
  }
  return doc
}

/** The text of a node and its descendants (raw-text elements such as script hold none), at most max characters. */
export function textOf (node, max = DOM_LIMITS.text) {
  if (node.text != null) return node.text.slice(0, max)
  let out = ''
  const walk = nd => {
    for (const c of nd.children) {
      if (out.length >= max) return
      if (c.text != null) out += c.text
      else if (c.xml || !RAW.has(c.tag)) walk(c) // in XML a <script> is just a name
    }
  }
  walk(node)
  return out.slice(0, max)
}

export const elements = node => node.children.filter(c => c.tag)

// A parent's element children and each one's position, computed once per parent (the tree is not
// changed after parsing): :nth-child and the sibling combinators would otherwise filter the list
// again for every test, which is quadratic in the number of siblings.
const SIBS = new WeakMap()
function siblingsOf (n) {
  const p = n.parent
  if (!p) return { list: [n], at: new Map([[n, 0]]) }
  let s = SIBS.get(p)
  if (!s) {
    const list = p.children.filter(x => x.tag)
    s = { list, at: new Map(list.map((x, i) => [x, i])), types: null }
    SIBS.set(p, s)
  }
  return s
}
function typePos (n) {
  const s = siblingsOf(n)
  if (!s.types) {
    s.types = new Map()
    const count = new Map()
    for (const x of s.list) { const c = (count.get(x.tag) || 0) + 1; count.set(x.tag, c); s.types.set(x, c) }
  }
  return s.types.get(n)
}

// ---- selectors ----
const SELECTOR_PARTS = 8
// compiled: [ complex ], complex: [ { comb, compound } ] left to right; compound: [ simple tests ]
const IDENT = /^(?:\\.|[\w\u00a0-\uffff-])+/
const unesc = s => s.replace(/\\(.)/g, '$1')

/** A selector list -> compiled form. Throws DomError with a reason. */
export function compileSelector (sel) {
  if (typeof sel !== 'string' || !sel.trim()) throw new DomError('a selector must be some text')
  if (sel.length > DOM_LIMITS.selector) throw new DomError(`a selector is longer than ${DOM_LIMITS.selector} characters`)
  let i = 0
  const s = sel
  const fail = why => { throw new DomError(`not a supported selector (${why}): ${sel.slice(0, 60)}`) }
  const ws = () => { while (/\s/.test(s[i] || '')) i++ }
  const ident = () => { const m = IDENT.exec(s.slice(i)); if (!m) fail('a name was expected'); i += m[0].length; return unesc(m[0]) }

  function nth (arg) {
    const a = arg.replace(/\s+/g, '').toLowerCase()
    if (a === 'odd') return [2, 1]
    if (a === 'even') return [2, 0]
    const m = /^([+-]?\d*)n([+-]\d+)?$/.exec(a)
    if (m) return [m[1] === '' || m[1] === '+' ? 1 : m[1] === '-' ? -1 : +m[1], m[2] ? +m[2] : 0]
    if (/^[+-]?\d+$/.test(a)) return [0, +a]
    fail('nth-child takes An+B, odd or even')
  }
  const nthOk = ([a, b], pos) => a === 0 ? pos === b : (pos - b) / a >= 0 && (pos - b) % a === 0

  function compound () {
    const tests = []
    if (s[i] === '*') { i++ } else if (IDENT.test(s.slice(i))) { const t = ident(); tests.push(n => n.xml ? n.tag === t : n.tag === t.toLowerCase()) }
    for (;;) {
      const c = s[i]
      if (c === '#') { i++; const v = ident(); tests.push(n => n.attrs.id === v) } else if (c === '.') { i++; const v = ident(); tests.push(n => typeof n.attrs.class === 'string' && n.attrs.class.split(/\s+/).includes(v)) } else if (c === '[') {
        i++; ws()
        const raw = ident(); const name = raw.toLowerCase(); ws() // XML names keep their case
        let op = null; let val = null; let ci = false
        const om = /^([~^$*|]?=)/.exec(s.slice(i))
        if (om) {
          op = om[1]; i += op.length; ws()
          const q = s[i]
          if (q === '"' || q === "'") { const e = s.indexOf(q, i + 1); if (e < 0) fail('a quote is never closed'); val = s.slice(i + 1, e); i = e + 1 } else val = ident()
          ws()
          if (/^[iI]\b/.test(s.slice(i))) { ci = true; i++; ws() }
        }
        if (s[i++] !== ']') fail('a [ is never closed')
        const v = ci && val != null ? val.toLowerCase() : val
        tests.push(n => {
          const key = n.xml ? raw : name
          let a = key != null && Object.hasOwn(n.attrs, key) ? n.attrs[key] : undefined
          if (a === undefined) return false
          if (!op) return true
          if (ci) a = a.toLowerCase()
          switch (op) {
            case '=': return a === v
            case '~=': return a.split(/\s+/).includes(v)
            case '^=': return v !== '' && a.startsWith(v)
            case '$=': return v !== '' && a.endsWith(v)
            case '*=': return v !== '' && a.includes(v)
            default: return a === v || a.startsWith(v + '-')
          }
        })
      } else if (c === ':') {
        i++
        const name = ident().toLowerCase()
        let arg = null
        if (s[i] === '(') {
          let depth = 0; const st = i
          for (; i < s.length; i++) { if (s[i] === '(') depth++; else if (s[i] === ')' && --depth === 0) break }
          if (s[i] !== ')') fail('a ( is never closed')
          arg = s.slice(st + 1, i); i++
        }
        if (name === 'first-child') tests.push(n => siblingsOf(n).list[0] === n)
        else if (name === 'last-child') tests.push(n => { const l = siblingsOf(n).list; return l[l.length - 1] === n })
        else if (name === 'nth-child' && arg != null) { const ab = nth(arg); tests.push(n => nthOk(ab, siblingsOf(n).at.get(n) + 1)) } else if (name === 'nth-of-type' && arg != null) { const ab = nth(arg); tests.push(n => nthOk(ab, typePos(n))) } else if (name === 'not' && arg != null) {
          const inner = compileSelector(arg)
          if (inner.some(cx => cx.length > 1)) fail(':not() takes simple selectors only')
          tests.push((n, scope) => !inner.some(cx => cx[0].compound.every(t => t(n, scope))))
        } else if (name === 'scope') tests.push((n, scope) => n === scope)
        else fail(`:${name} is not supported`)
      } else break
    }
    if (!tests.length && s[i - 1] !== '*') fail('a selector part is empty')
    return tests
  }

  const list = []
  ws()
  for (;;) {
    const complex = [{ comb: null, compound: compound() }]
    for (;;) {
      const before = i
      ws()
      const c = s[i]
      if (c === undefined || c === ',' || c === ')') break
      let comb = ' '
      if (c === '>' || c === '+' || c === '~') { comb = c; i++; ws() } else if (before === i) fail('unexpected "' + c + '"')
      complex.push({ comb, compound: compound() })
      if (complex.length > SELECTOR_PARTS) fail(`a selector has at most ${SELECTOR_PARTS} parts`)
    }
    list.push(complex)
    if (s[i] === ',') { i++; ws(); continue }
    if (i < s.length) fail('unexpected "' + s[i] + '"')
    break
  }
  return list
}

// Matching, right to left, with every answer remembered per (node, part): "does this node match parts
// 0..k", "does some ancestor" and "does some earlier sibling". Each is worked out once per node and part,
// so a selector costs O(elements x parts) however its combinators are arranged. tick() counts the work
// and lets the caller's clock end it.
function matcher (scope, tick) {
  const memo = new Map() // complex -> [ per part: { self, anc, sib } WeakMaps ]
  const tables = cx => {
    let t = memo.get(cx)
    if (!t) { t = cx.map(() => ({ self: new WeakMap(), anc: new WeakMap(), sib: new WeakMap() })); memo.set(cx, t) }
    return t
  }
  const real = n => !!n && !!n.tag && n.tag !== '#document'
  function match (node, cx, k) {
    const T = tables(cx)[k]
    const known = T.self.get(node)
    if (known !== undefined) return known
    tick()
    let r = cx[k].compound.every(t => t(node, scope))
    if (r && k > 0) {
      const comb = cx[k].comb
      if (comb === '>') r = real(node.parent) && match(node.parent, cx, k - 1)
      else if (comb === ' ') r = someAncestor(node, cx, k - 1)
      else {
        const s = siblingsOf(node); const at = s.at.get(node)
        r = comb === '+' ? at > 0 && match(s.list[at - 1], cx, k - 1) : at > 0 && someEarlier(s, at - 1, cx, k - 1)
      }
    }
    T.self.set(node, r)
    return r
  }
  // does an ancestor of node match parts 0..k? (iterative: the tree may be 256 deep)
  function someAncestor (node, cx, k) {
    const T = tables(cx)[k].anc
    const path = []
    let r = false
    for (let p = node.parent; real(p); p = p.parent) {
      const known = T.get(p)
      if (known !== undefined) { r = known; break }
      path.push(p)
    }
    // path runs from the parent upwards; fill in from the top down
    for (let j = path.length - 1; j >= 0; j--) { r = r || match(path[j], cx, k); T.set(path[j], r) }
    return r
  }
  // does sibling list[0..j] hold one matching parts 0..k? (iterative: there may be thousands)
  function someEarlier (s, j, cx, k) {
    const T = tables(cx)[k].sib
    let from = j
    while (from >= 0 && T.get(s.list[from]) === undefined) from--
    let r = from >= 0 ? T.get(s.list[from]) : false
    for (let x = from + 1; x <= j; x++) { r = r || match(s.list[x], cx, k); T.set(s.list[x], r) }
    return r
  }
  return (node, cx) => match(node, cx, cx.length - 1)
}

/**
 * Every descendant of root matching the selector, in document order, at most max.
 * check(): the caller's clock, called every few hundred nodes.
 */
export function selectAll (root, selector, { max = Infinity, check = () => {} } = {}) {
  const list = typeof selector === 'string' ? compileSelector(selector) : selector
  const out = []
  let seen = 0
  const tick = () => { if ((++seen & 255) === 0) check() }
  const matches = matcher(root, tick)
  const walk = nd => {
    for (const c of nd.children) {
      if (!c.tag) continue
      tick()
      if (list.some(cx => matches(c, cx))) { out.push(c); if (out.length >= max) return true }
      if (walk(c)) return true
    }
    return false
  }
  // root itself can match only through :scope; DOM's querySelectorAll looks at descendants
  walk(root)
  return out
}
