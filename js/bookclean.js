// A book's chapter, made safe to build. A book is a stranger's HTML: from the plain tree source-dom.js reads, this makes
// a new tree that holds only what is on the lists below. Default: refuse. Nothing of it is ever parsed by the browser:
// bookframe.js builds it element by element, in a frame that can run and load nothing. This is the second layer, never
// the only one.
//
// A clean node is { text, at } or { tag, attrs, children, svg?, style?, pic? }. svg: an SVG element. style: properties
// for style.setProperty. pic: the name of an entry inside the book (the only form in which a picture appears). at: how
// many characters of the chapter's text stand before this text, counted on everything under `body`, shown or not: a
// place in a book is such a count. Namespaces a book declares are not looked at: what an element is, its name and the
// elements around it here decide, and the frame gives it that namespace. Pure.
import { parseDocument, DomError } from './source-dom.js'
import { imageType, imageSize } from './imagesize.js'

/** How much of a chapter is read. Places in a book are counted under these: a change moves stored places. */
export const CHAPTER_LIMITS = { input: 16 * 1024 * 1024, elements: 200_000, depth: 256 }
/** The most one piece of a chapter holds: what the frame shows at once. */
export const PIECE = { chars: 60_000, elements: 20_000, uses: 200 }
/** The most one drawing (SVG) holds, each `use` counted as often as it draws; data: characters of attributes. */
export const SVG_LIMITS = { input: 1024 * 1024, elements: 10_000, chars: 20_000, data: 2 * 1024 * 1024, uses: 200 }
/** All SVG files placed into one chapter together. */
export const PLACED_LIMITS = { elements: 60_000, data: 8 * 1024 * 1024 }
export const PICTURE_PIXELS = 40e6

const set = s => new Set(s.split(' '))
// ---- the lists ----
const KEPT = set('a abbr address article aside b bdi bdo big blockquote br caption cite code col colgroup dd del dfn div dl dt em figcaption figure ' +
  'footer h1 h2 h3 h4 h5 h6 header hgroup hr i img ins kbd li main mark nav ol p pre q rb rp rt rtc ruby s samp section small span strike strong ' +
  'sub sup table tbody td tfoot th thead time tr tt u ul var wbr')
const EMPTY = set('br col hr img wbr')
// not built, and nothing inside them either; the value is the kind they are counted under
const DROPPED = {
  script: 'programs', noscript: '', template: '', head: '', title: '', base: '', meta: '', canvas: 'programs', slot: '',
  style: 'styles', link: 'styles',
  iframe: 'frames', frame: 'frames', frameset: 'frames', noframes: '', object: 'frames', embed: 'frames', applet: 'programs', param: '', portal: 'frames',
  audio: 'media', video: 'media', bgsound: 'media', source: '', track: '',
  input: 'forms', button: 'forms', select: 'forms', textarea: 'forms', option: '', optgroup: '', datalist: '', output: '', keygen: 'forms', meter: '', progress: '',
  annotation: '', 'annotation-xml': '', // MathML's second spelling of the same formula
  map: '', area: '', xmp: '', noembed: '', plaintext: ''
}
// by the name in small letters -> as SVG writes it
const SVG = Object.fromEntries('svg g defs symbol use title desc path rect circle ellipse line polyline polygon text tspan image linearGradient radialGradient stop clipPath mask'
  .split(' ').map(t => [t.toLowerCase(), t]))
const SVG_DROPPED = set('foreignobject animate animatecolor animatemotion animatetransform set discard mpath filter pattern marker metadata font font-face glyph ' +
  'missing-glyph hkern vkern cursor view namedview handler listener tref color-profile solidcolor mesh hatch')
const SVG_ATTRS = Object.fromEntries(('x y width height viewBox preserveAspectRatio d points x1 y1 x2 y2 cx cy r rx ry fx fy fr dx dy rotate textLength lengthAdjust ' +
  'offset transform gradientTransform gradientUnits spreadMethod clipPathUnits maskUnits maskContentUnits pathLength').split(' ').map(a => [a.toLowerCase(), a]))
// attributes that are CSS properties too: an SVG's `style` is read for these and written as attributes
const SVG_LOOKS = set('fill fill-opacity fill-rule stroke stroke-width stroke-opacity stroke-linecap stroke-linejoin stroke-miterlimit stroke-dasharray stroke-dashoffset ' +
  'opacity color stop-color stop-opacity clip-path clip-rule mask display visibility font-size font-style font-weight text-anchor dominant-baseline ' +
  'letter-spacing word-spacing vector-effect paint-order')
const FUNCTIONS = set('rgb rgba hsl hsla matrix translate scale rotate skewX skewY')
const DEFS = new Set(['clipPath', 'mask'])
const PAINT = new Set(['linearGradient', 'radialGradient'])

const own = (o, k) => Object.hasOwn(o, k) ? o[k] : undefined
const local = name => name.slice(name.lastIndexOf(':') + 1).toLowerCase()
const isText = n => n.text != null
const KINDS = ['programs', 'pictures', 'fonts', 'styles', 'media', 'forms', 'frames']
/** What was left out, by kind. net: wanted from the internet; gone: named, but not in the book; here: in the book, never shown. */
export const noLeft = () => Object.fromEntries(KINDS.map(k => [k, { net: 0, gone: 0, here: 0 }]))
/** Two such counts as one (a book's chapters together). */
export const addLeft = (a, b) => Object.fromEntries(KINDS.map(k => [k, { net: a[k].net + b[k].net, gone: a[k].gone + b[k].gone, here: a[k].here + b[k].here }]))

// ---- addresses ----
// As browsers read one: spaces and control characters at the ends go, tabs and line ends go everywhere.
const bare = s => String(s).replace(/[\t\n\r]/g, '').replace(/^[\0-\x20]+/, '').replace(/[\0-\x20]+$/, '')
const ADDRESS = 4096

/** What an address in a book points at. entry(ref) -> the name of the entry it means, or null. Never a network address. */
function addressOf (value, entry) {
  const ref = bare(value ?? '')
  if (!ref || ref.length > ADDRESS) return { kind: 'gone' }
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(ref)?.[1].toLowerCase()
  if (scheme === 'http' || scheme === 'https') return { kind: 'net', ref }
  if (scheme) return { kind: /^(ftp|wss?)$/.test(scheme) ? 'net' : 'here', scheme, ref }
  if (/^[\\/]{2}/.test(ref)) return { kind: 'net' }
  const name = ref[0] === '#' ? '' : entry(ref.split('#')[0])
  if (typeof name !== 'string' || (ref[0] !== '#' && !name)) return { kind: 'gone' }
  const hash = ref.indexOf('#')
  let id = hash < 0 ? '' : ref.slice(hash + 1)
  try { id = decodeURIComponent(id) } catch { /* as written */ }
  return { kind: 'book', name, id }
}

/** `data-to` of a link -> { name, id }: the entry ('' is this chapter) and the book's own id there ('' is its start), or null. */
export function readTo (to) {
  const m = /^([^#]*)#([^#]*)$/.exec(to ?? '')
  if (!m) return null
  try { return { name: decodeURIComponent(m[1]), id: decodeURIComponent(m[2]) } } catch { return null }
}
const writeTo = ({ name, id }) => { try { return encodeURIComponent(name) + '#' + encodeURIComponent(id) } catch { return null } } // half a surrogate pair

/** A link to the web -> the address as the browser reads it, or null. Whether it is offered to the reader is not decided here. */
function webAddress (ref) {
  let u
  try { u = new URL(ref) } catch { return null }
  return /^https?:$/.test(u.protocol) && u.hostname && !u.username && !u.password && u.href.length <= ADDRESS ? u.href : null
}

// ---- values ----
const ID = /^[\w.:\u00a0-\ud7ff\uf900-\ufdcf-]{1,200}$/
const idOf = v => { const s = (v ?? '').trim(); return ID.test(s) ? s : null }
const int = (v, min, max) => { const s = (v ?? '').trim(); return /^[+-]?\d{1,7}$/.test(s) && +s >= min && +s <= max ? String(+s) : null }
const size = v => int((v ?? '').trim().replace(/px$/i, ''), 1, 10_000)
const LANG = /^[a-z]{2,3}(?:-[a-z0-9]{1,8}){0,4}$/i

// The declarations of a style attribute. Text in quotes or brackets may be cut in the middle: each value is held to a
// list of its own afterwards, so a cut one is refused or means nothing more than what it says.
function declarations (style) {
  if (!style || style.length > 10_000 || style.includes('\\')) return []
  const [first, ...rest] = style.split('/*') // comments go; no pattern here looks at a character twice
  const text = first + rest.map(p => { const e = p.indexOf('*/'); return e < 0 ? '' : ' ' + p.slice(e + 2) }).join('')
  return text.split(';').map(d => {
    const c = d.indexOf(':')
    return c < 0 ? null : [d.slice(0, c).trim().toLowerCase(), d.slice(c + 1).replace(/!\s*important\s*$/i, '').trim()]
  }).filter(Boolean)
}
const MEANING = {
  'font-style': v => /^(?:italic|oblique|normal)$/.test(v) && v,
  'font-weight': v => /^(?:bold|bolder|normal|[1-9]00)$/.test(v) && v,
  'text-align': v => v === 'center' && v,
  'font-variant': v => /^(?:small-caps|normal)$/.test(v) && v,
  'font-variant-caps': v => /^(?:small-caps|normal)$/.test(v) && v,
  display: v => v === 'none' && v,
  visibility: v => v === 'hidden' && v
}
function meaning (style) {
  const out = {}
  for (const [k, v] of declarations(style)) { const good = own(MEANING, k)?.(v.toLowerCase()); if (good) out[k] = good }
  return out
}

/** A value of an SVG attribute, or null. Letters, numbers and a few signs; only colours and movements as functions. */
function svgValue (name, v) {
  const s = v.trim()
  if (name === 'd' || name === 'points') return /^[\sMmZzLlHhVvCcSsQqTtAaEe0-9.,+-]*$/.test(s) ? s : null
  if (!s || s.length > 2000 || !/^[\w\s#%.,()+-]*$/.test(s)) return null
  let before = ''
  for (const t of s.match(/[A-Za-z][\w-]*|\(/g) ?? []) { if (t === '(' && !FUNCTIONS.has(before)) return null; before = t }
  return s
}
// An id inside a drawing is `b-<the drawing's number>~<id>`: no id of a book holds a `~`, so it can never be another's.
// `url(#name)` and nothing else of its kind; a colour for want of it may follow and is left out
const LOCAL = /^url\(\s*(["']?)#([^"'()\\\s]{1,200})\1\s*\)(?:\s+[\w#]{1,40})?$/i
const localName = v => idOf(/^\s*#(.*)$/s.exec(v ?? '')?.[1])

// ---- a chapter ----
/** The attributes of a source node by their local name in small letters (`xlink:href` is `href`); the first of two wins. */
function attrsOf (node) {
  const out = Object.create(null)
  for (const k of Object.keys(node.attrs)) { const n = local(k); if (!(n in out)) out[n] = node.attrs[k] }
  if (node.attrs['epub:type'] != null) out['epub:type'] = node.attrs['epub:type'] // `type` alone is another thing
  return out
}

function cleaner (entry, drawingName = n => `b-${n}~`, inline = null) {
  const left = noLeft()
  const ids = new Set() // every id is written once: the first element that has it
  const pictures = new Set()
  let at = 0
  let drawings = 0
  const lose = (kind, a) => { if (kind) left[kind][a === 'net' || a === 'gone' ? a : 'here']++ }
  const putId = (attrs, id, prefix = 'b-') => { if (id && !ids.has(prefix + id)) { ids.add(prefix + id); attrs.id = prefix + id } }

  /** Count what is not shown, and pass over its text. */
  function pass (node, count = true) {
    for (const c of node.children) {
      if (isText(c)) at += c.text.length
      else { if (count) dropped(c); pass(c, count) }
    }
  }
  function dropped (node) {
    const tag = local(node.tag)
    const a = attrsOf(node)
    const kind = own(DROPPED, tag)
    events(node)
    if (!kind) return
    const ref = a.src ?? a.data ?? a.href ?? a.poster
    if (tag === 'link' && !/\bstylesheet\b/i.test(a.rel ?? '')) return
    const where = ref == null ? 'here' : addressOf(ref, entry).kind
    if (kind === 'styles' && where === 'book') return // the book's own sheet: not lost, only not used here
    if (tag !== 'style') lose(kind, where)
  }
  const events = node => { for (const k of Object.keys(node.attrs)) if (/^on/.test(local(k))) lose('programs') }

  /** What every element may carry. */
  function common (a, tag) {
    const attrs = {}
    putId(attrs, idOf(a.id) ?? (tag === 'a' ? idOf(a.name) : null))
    const cls = (a.class ?? '').slice(0, 2000).split(/\s+/).filter(c => ID.test(c)).slice(0, 20)
    if (cls.length) attrs.class = cls.map(c => 'b-' + c).join(' ')
    if (LANG.test(a.lang ?? '')) attrs.lang = a.lang
    if (/^(?:ltr|rtl|auto)$/i.test(a.dir ?? '')) attrs.dir = a.dir.toLowerCase()
    if (a.title) attrs.title = a.title.slice(0, 1000)
    // what a part is: a note, a print page's start
    if (a['epub:type'] && /^[\w:.\s-]{1,200}$/.test(a['epub:type'])) attrs['data-type'] = a['epub:type'].trim().replace(/\s+/g, ' ')
    // the book's own layout (bookcss.js): what a `style` attribute says stands in Mote's sheet, under a class of Mote's
    const look = inline && a.style ? inline(a.style, tag === 'body') : null
    if (look) attrs.class = attrs.class ? attrs.class + ' ' + look : look
    return attrs
  }

  function picture (a, out, ref) {
    const to = addressOf(ref, entry)
    if (to.kind === 'book' && to.name) { out.pic = to.name; pictures.add(to.name) } else { lose('pictures', to.kind); out.attrs['data-lost'] = to.kind === 'net' || to.kind === 'gone' ? to.kind : 'here' }
  }

  function kids (node, out, walk) {
    for (const c of node.children) {
      if (isText(c)) { out.push({ text: c.text, at }); at += c.text.length } else walk(c, out)
    }
  }

  function html (node, out) {
    const tag = local(node.tag)
    if (tag === 'svg') { drawing(node, out); return }
    if (own(DROPPED, tag) !== undefined) { dropped(node); pass(node); return }
    if (tag === 'image') { html({ ...node, tag: 'img' }, out); return } // as HTML reads this old name
    events(node)
    const a = attrsOf(node)
    if (tag === 'form') lose('forms')
    if (!KEPT.has(tag) && tag !== 'center') { kids(node, out, html); return } // unknown: what is inside it stays
    const me = { tag: tag === 'center' ? 'div' : tag, attrs: common(a, tag), children: [] }
    const style = meaning(a.style)
    if (tag === 'center' || (/^center$/i.test(a.align ?? '') && !style['text-align'])) style['text-align'] = 'center'
    if (a.hidden != null) style.display = 'none'
    if (Object.keys(style).length) me.style = style
    const keep = (name, value) => { if (value != null) me.attrs[name] = value }
    if (tag === 'img') {
      if (a.alt) me.attrs.alt = a.alt.slice(0, 2000)
      keep('width', size(a.width)); keep('height', size(a.height))
      picture(a, me, a.src ?? (a.srcset ?? '').trim().split(/[\s,]/)[0])
    } else if (tag === 'a' && a.href != null) {
      const to = addressOf(a.href, entry)
      const data = to.kind === 'book' ? ['data-to', writeTo(to)] : to.kind === 'net' && to.ref ? ['data-out', webAddress(to.ref)] : []
      if (/^(?:javascript|vbscript)$/.test(to.scheme ?? '')) lose('programs')
      if (data[1]) { me.attrs[data[0]] = data[1]; me.attrs.tabindex = '0'; me.attrs.role = 'link' }
    } else if (tag === 'td' || tag === 'th') {
      keep('colspan', int(a.colspan, 2, 100)); keep('rowspan', int(a.rowspan, 0, 1000))
    } else if (tag === 'col' || tag === 'colgroup') keep('span', int(a.span, 2, 100))
    else if (tag === 'ol') {
      keep('start', int(a.start, -1e6, 1e6))
      if (a.reversed != null) me.attrs.reversed = ''
      if (/^[1aAiI]$/.test(a.type ?? '')) me.attrs.type = a.type
    } else if (tag === 'li') keep('value', int(a.value, -1e6, 1e6))
    if (EMPTY.has(tag)) pass(node)
    else kids(node, me.children, html)
    if (tag === 'tr' || tag === 'colgroup') { // few cells can ask for very many columns
      let sum = 0
      for (const c of me.children) for (const k of ['colspan', 'span']) { const n = +(c.attrs?.[k] ?? 0); if ((sum += n) > 1000) delete c.attrs[k] }
    }
    out.push(me)
  }

  // ---- drawings ----
  function drawing (node, out) {
    const from = at
    const me = drawn(node, true)
    if (me) { out.push(me); return }
    at = from // too much for a drawing: not shown, its text is passed over
    pass(node, false)
    lose('pictures')
    out.push({ tag: 'img', attrs: { 'data-lost': 'here' }, children: [] })
  }

  /** One <svg> -> a clean one or null. Its inner ids get a number of their own, so two drawings never mix. */
  function drawn (node, inPage) {
    const prefix = drawingName(++drawings)
    const inner = new Map() // id as the book writes it -> clean node
    const wants = []
    const style = a => {
      const looks = Object.create(null)
      for (const k of Object.keys(a)) if (SVG_LOOKS.has(k)) looks[k] = a[k]
      for (const [k, v] of declarations(a.style)) if (SVG_LOOKS.has(k)) looks[k] = v
      return looks
    }
    function walk (n, kidsOut, root = false) {
      const name = local(n.tag)
      if (SVG_DROPPED.has(name) || (own(DROPPED, name) !== undefined && name !== 'title') || /^fe[a-z]/.test(name)) { dropped(n); pass(n); return }
      events(n)
      const tag = own(SVG, name)
      if (!tag) { kids(n, kidsOut, walk); return } // a link, a switch: what is inside stays
      const a = attrsOf(n)
      const me = { tag, svg: true, attrs: {}, children: [] }
      const id = idOf(a.id)
      if (root && inPage) putId(me.attrs, id)
      if (id && !inner.has(id)) { inner.set(id, me); if (!me.attrs.id) putId(me.attrs, id, prefix) }
      for (const k of Object.keys(a)) {
        const known = own(SVG_ATTRS, k)
        if (!known) continue
        const v = svgValue(known, a[k])
        if (v != null) me.attrs[known] = v
      }
      if (root) for (const k of ['x', 'y', 'transform']) delete me.attrs[k]
      const looks = style(a)
      for (const k of Object.keys(looks)) {
        const to = LOCAL.exec(looks[k].trim())
        if (to) { const target = idOf(to[2]); if (target) wants.push({ me, key: k, target }) } else {
          const v = svgValue(k, looks[k])
          if (v != null) me.attrs[k] = v
        }
      }
      if (tag === 'use' || PAINT.has(tag)) { const target = localName(a.href); if (target) wants.push({ me, key: 'href', target }) }
      if (tag === 'image') { picture(a, me, a.href ?? a.src); pass(n) } else if (tag === 'use') pass(n)
      else kids(n, me.children, walk)
      kidsOut.push(me)
    }
    const out = []
    walk(node, out, true)
    const root = out[0]
    const w = connect(root, inner, wants)
    return Object.keys(SVG_LIMITS).every(k => k === 'input' || w[k] <= SVG_LIMITS[k]) ? root : null
  }

  // Inside a drawing one part may name another: a gradient, a clip, a mask, a part to draw again. Parts that name parts
  // that name parts double the work at each step, so the steps are few and none can lead back: a `use` draws a part
  // that holds no `use`; a clip or a mask is never itself clipped or masked; what is drawn again inside one names neither.
  function connect (root, inner, wants) {
    const holds = new Map() // clean node -> what it holds: { use, clip }
    const byNode = new Map()
    for (const w of wants) { if (!byNode.has(w.me)) byNode.set(w.me, []); byNode.get(w.me).push(w) }
    const inDefs = new Set()
    const look = (n, inside) => {
      const h = { use: n.tag === 'use', clip: !!byNode.get(n)?.some(w => w.key === 'clip-path' || w.key === 'mask') }
      if (inside || DEFS.has(n.tag)) { inDefs.add(n); inside = true }
      for (const c of n.children) if (!isText(c)) { const g = look(c, inside); h.use ||= g.use; h.clip ||= g.clip }
      holds.set(n, h)
      return h
    }
    look(root, false)
    // a gradient may take its colours from another, which may too, twice at most: a browser walks the whole row for each
    const ends = (n, steps = 2) => {
      const next = byNode.get(n)?.find(w => w.key === 'href')
      return !next || (steps > 0 && (!inner.has(next.target) || ends(inner.get(next.target), steps - 1)))
    }
    const refs = new Map() // clean node -> the nodes it draws
    for (const { me, key, target } of wants) {
      const to = inner.get(target)
      if (!to?.attrs.id || !holds.has(to) || !holds.has(me)) continue
      const h = holds.get(to)
      if (key === 'href' && me.tag === 'use') {
        if (h.use || to === root || DEFS.has(to.tag) || (inDefs.has(me) && h.clip)) continue
      } else if (key === 'href' || key === 'fill' || key === 'stroke') {
        if (!PAINT.has(to.tag) || (key === 'href' && !ends(to))) continue
      } else if (key === 'clip-path' || key === 'mask') {
        if (to.tag !== (key === 'mask' ? 'mask' : 'clipPath') || inDefs.has(me)) continue
      } else continue
      me.attrs[key] = key === 'href' ? '#' + to.attrs.id : `url(#${to.attrs.id})`
      if (!PAINT.has(to.tag)) { if (!refs.has(me)) refs.set(me, []); refs.get(me).push(to) }
    }
    // a `use` without a part draws nothing
    const prune = n => { n.children = n.children.filter(c => isText(c) || (c.tag !== 'use' || !!c.attrs.href)); for (const c of n.children) if (!isText(c)) prune(c) }
    prune(root)
    return weigh(root, refs)
  }

  function chapter (html_, head, body) {
    if (head) pass(head) // its programs and sheets are counted, its text is no text of the book
    at = 0
    events(body)
    const a = attrsOf(body)
    a.lang ??= attrsOf(html_).lang
    const root = { tag: 'div', attrs: common(a, 'body'), children: [] }
    const style = meaning(a.style)
    if (Object.keys(style).length) root.style = style
    kids(body, root.children, html)
    return { root, left, pictures: [...pictures], chars: at }
  }

  return { chapter, drawn, pictures }
}

// ---- weights ----
const WEIGHT = new WeakMap() // a clean <svg> -> what it costs to draw
const dataOf = n => { let d = 0; for (const k of Object.keys(n.attrs)) d += n.attrs[k].length; return d }
/** What a drawing costs, each part counted as often as it is drawn. */
function weigh (root, refs) {
  const known = new Map()
  const of = n => {
    if (isText(n)) return { chars: n.text.length, elements: 0, data: 0, uses: 0 }
    const k = known.get(n)
    if (k) return k
    const w = { chars: 0, elements: 1, data: dataOf(n), uses: n.tag === 'use' ? 1 : 0 }
    const add = o => { for (const key of Object.keys(w)) w[key] += o[key] }
    if (n.attrs.mask) w.uses++ // each is a picture of its own to the browser
    n.children.forEach(c => add(of(c)))
    refs.get(n)?.forEach(r => add(of(r)))
    known.set(n, w)
    return w
  }
  const w = of(root)
  WEIGHT.set(root, w)
  return w
}
const weightOf = svg => WEIGHT.get(svg) ?? weigh(svg, new Map())

// ---- what the page calls ----
const child = (n, want) => n?.children.find(c => !isText(c) && local(c.tag) === want)

/** Where a chapter's text stands: { html, head, body } of its parsed document. Part of the counting rule (bookplace.js). */
export function bodyIn (doc) {
  const html = child(doc, 'html') ?? doc
  const head = child(html, 'head')
  const inHead = child(head, 'body') // a head that was never closed
  const body = child(html, 'body') ?? inHead ?? html
  return { html, head: body === html || body === inHead ? null : head, body }
}

/** cleanChapter for a chapter that is parsed already (parseDocument). inline(text, body): bookcss.js; null: `style` is read for its meaning alone. */
export function cleanParsed (doc, { entry = () => null, inline = null } = {}) {
  const { html, head, body } = bodyIn(doc)
  return cleaner(entry, undefined, inline).chapter(html, head, body)
}

/**
 * A chapter's text -> { root, left, pictures, chars }. Throws DomError when it is over a limit.
 * entry(ref): the name of the book's entry an address in this chapter means (without its `#…`), or null.
 * mode: 'xhtml', or 'html' for a file that is no XML.
 * root: a clean <div> with what the chapter's body carried. left: noLeft(). pictures: the names of all entries wanted
 * as pictures; the ones that are SVG files are given to placeSvg. chars: all characters under body.
 */
export const cleanChapter = (text, { entry, mode = 'xhtml', check } = {}) => cleanParsed(parseDocument(text, mode, check, CHAPTER_LIMITS), { entry })

/** An SVG file of the book -> a clean <svg> or null ("not shown"). entry: as for a chapter, seen from the file. */
export function cleanSvg (text, { entry = () => null, check, name } = {}) {
  if (typeof text !== 'string' || text.length > SVG_LIMITS.input) return null
  let doc
  try { doc = parseDocument(text, 'xhtml', check, { ...CHAPTER_LIMITS, input: SVG_LIMITS.input }) } catch (e) { if (e instanceof DomError) return null; throw e }
  const first = doc.children.find(n => !isText(n))
  if (!first || local(first.tag) !== 'svg') return null
  const c = cleaner(entry, name)
  const root = c.drawn(first, false)
  return root && { root, pictures: [...c.pictures] }
}

/**
 * Put the SVG files a chapter names as pictures into its clean tree, as elements. files: a Map of the entry's name ->
 * { text, entry }. What fails its check, or is too much for one chapter, is "not shown" there.
 * -> the names of pictures these files want themselves.
 */
export function placeSvg (chapter, files) {
  const wanted = new Set()
  const bad = new Set()
  const room = { ...PLACED_LIMITS }
  let n = 0
  const made = name => {
    if (bad.has(name) || room.elements <= 0 || room.data <= 0) return null
    const { text, entry } = files.get(name)
    const number = ++n
    const svg = cleanSvg(text, { entry, name: () => `b-f${number}~` })
    room.data -= text.length
    if (!svg) { bad.add(name); return null }
    const w = weightOf(svg.root)
    room.elements -= w.elements
    room.data -= w.data
    return room.elements < 0 || room.data < 0 ? null : svg
  }
  const walk = node => {
    node.children.forEach((c, i) => {
      if (isText(c)) return
      if (c.pic == null || !files.has(c.pic)) { walk(c); return }
      const svg = c.svg ? null : made(c.pic) // an SVG file named inside a drawing is not shown
      if (!svg) {
        delete c.pic
        c.attrs['data-lost'] = 'here'
        chapter.left.pictures.here++
        return
      }
      const { root } = svg
      for (const k of ['id', 'width', 'height', 'class', 'title', 'data-type']) if (c.attrs[k]) root.attrs[k] = c.attrs[k]
      if (c.attrs.alt) { root.attrs.role = 'img'; root.attrs['aria-label'] = c.attrs.alt }
      if (c.style) root.style = c.style
      walk(root)
      svg.pictures.forEach(p => { if (!files.has(p)) wanted.add(p) })
      node.children[i] = root
    })
  }
  walk(chapter.root)
  return [...wanted]
}

// ---- pieces ----
const BLOCK = set('address article aside blockquote caption dd div dl dt figcaption figure footer h1 h2 h3 h4 h5 h6 header hgroup hr li main nav ol p pre section ' +
  'table tbody td tfoot th thead tr ul')

/**
 * A clean tree -> its pieces, each a tree of its own within PIECE: cut between two blocks, and only inside a block that
 * is larger than a whole piece by itself (at a space where there is one). Nothing is lost or doubled: an element that
 * goes on in the next piece has `data-more` there and no id, and a list counts on. A drawing is never cut.
 */
export function pieces (root, caps = PIECE) {
  const sums = new Map()
  const sum = n => {
    if (isText(n)) return { chars: n.text.length, elements: 0, uses: 0 }
    let w = sums.get(n)
    if (w) return w
    if (n.svg) w = weightOf(n)
    else {
      w = { chars: 0, elements: 1, uses: 0 }
      for (const c of n.children) { const k = sum(c); w.chars += k.chars; w.elements += k.elements; w.uses += k.uses }
    }
    sums.set(n, w)
    return w
  }
  const all = sum(root)
  if (all.chars <= caps.chars && all.elements <= caps.elements && all.uses <= caps.uses) return [root]
  const out = []
  const path = [] // the elements that are open: { from: the whole one, to: its part in this piece, begun, number }
  let now
  const begin = () => {
    for (let i = path.length - 1; i > 0 && !path[i].begun; i--) path[i - 1].to.children.pop() // opened, but nothing came into it
    path.forEach((p, i) => {
      const { from } = p
      p.to = { ...from, attrs: { ...from.attrs }, children: [] }
      if (p.begun) { delete p.to.attrs.id; p.to.attrs['data-more'] = '' }
      if (from.tag === 'ol') p.to.attrs.start = String(p.number)
      if (from.tag === 'li' && p.begun) delete p.to.attrs.value
      if (i) path[i - 1].to.children.push(p.to)
    })
    now = { chars: 0, elements: path.length, uses: 0, empty: true }
    out.push(path[0].to)
  }
  const fits = w => now.chars + w.chars <= caps.chars && now.elements + w.elements <= caps.elements && now.uses + w.uses <= caps.uses
  const alone = w => w.chars <= caps.chars && w.elements + path.length <= caps.elements && w.uses <= caps.uses
  const put = (n, w) => {
    path[path.length - 1].to.children.push(n)
    for (const k of ['chars', 'elements', 'uses']) now[k] += w[k]
    now.empty = false
    for (const p of path) p.begun = true
  }
  const text = n => {
    for (let from = 0; from < n.text.length;) {
      let room = caps.chars - now.chars
      const rest = n.text.length - from
      if (!now.empty && room < rest && room < Math.min(200, caps.chars / 10)) { begin(); continue }
      if (room < rest) {
        const space = n.text.lastIndexOf(' ', from + room - 1)
        if (space > from + room / 2) room = space + 1 - from
        else if (/[\ud800-\udbff]/.test(n.text[from + room - 1])) room-- // not between the halves of one character
      }
      const part = n.text.slice(from, from + room)
      put({ text: part, at: n.at + from }, { chars: part.length, elements: 0, uses: 0 })
      from += part.length
    }
  }
  const isBlock = n => !isText(n) && !n.svg && (BLOCK.has(n.tag) || n.children.some(isBlock))
  const add = n => {
    const w = sum(n)
    if (fits(w)) { put(n, w); return }
    if (isText(n)) { text(n); return }
    const whole = n.svg || !n.children.length || (BLOCK.has(n.tag) && !n.children.some(isBlock))
    if (whole && !now.empty) { begin(); if (fits(w)) { put(n, w); return } }
    if (n.svg) return // over the caps by itself: none is made
    if (now.elements >= caps.elements) begin()
    const items = n.children.filter(c => c.tag === 'li').length
    const me = { from: n, to: { ...n, attrs: { ...n.attrs }, children: [] }, number: +(n.attrs.start ?? (n.attrs.reversed == null ? 1 : items)) }
    path[path.length - 1].to.children.push(me.to)
    now.elements++
    path.push(me)
    addAll(n, me)
    path.pop()
  }
  const addAll = (n, me) => {
    const mixed = n.children.some(isBlock)
    for (let i = 0; i < n.children.length; i++) {
      const c = n.children[i]
      if (mixed && !isBlock(c) && (i === 0 || isBlock(n.children[i - 1]))) { // a line of text between blocks stays one
        const w = { chars: 0, elements: 0, uses: 0 }
        for (let j = i; j < n.children.length && !isBlock(n.children[j]); j++) for (const k of Object.keys(w)) w[k] += sum(n.children[j])[k]
        if (!fits(w) && alone(w) && !now.empty) begin()
      }
      const item = n.tag === 'ol' && c.tag === 'li'
      if (item && c.attrs.value != null) me.number = +c.attrs.value
      add(c)
      if (item) me.number += n.attrs.reversed == null ? 1 : -1
    }
  }
  path.push({ from: root, number: 1 })
  begin()
  addAll(root, path[0])
  return out
}

// ---- what a book's bytes are ----
const FONTS = [['font/woff2', 'wOF2'], ['font/woff', 'wOFF'], ['font/otf', 'OTTO'], ['font/ttf', '\0\x01\0\0'], ['font/ttf', 'true']]
/**
 * The type under which bytes of a book may be handed to the browser (a Blob), or null: never. Told by the first bytes
 * alone, whatever the book calls the file. There is no SVG here and must never be: an SVG opened by itself ("open image
 * in new tab") is a page with programs, on Mote's own address.
 */
export function blobType (bytes) {
  const image = imageType(bytes)
  if (image) return image
  const four = String.fromCharCode(...(bytes?.subarray(0, 5) ?? []))
  if (four === '%PDF-') return 'application/pdf'
  return FONTS.find(([, sig]) => four.startsWith(sig))?.[0] ?? null
}

/**
 * A picture of the book from its first bytes -> { type, w, h }, { type, more: true } when its size stands further in
 * (read all of it, then ask with whole), or null: not shown. Never decoded before its size is known.
 */
export function pictureInfo (bytes, whole = false) {
  const type = imageType(bytes)
  if (!type) return null
  const s = imageSize(bytes, type)
  if (!s) return whole ? null : { type, more: true }
  return s.w * s.h > PICTURE_PIXELS ? null : { type, ...s }
}
