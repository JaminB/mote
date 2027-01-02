// A book's own style sheets, made into ones that Mote wrote. A sheet is a stranger's: nothing of its text is ever passed on.
// It is read into numbers, known words, colors and names, and every output line is written anew from those. What is not
// understood is not written. So it does not matter where a browser would read the same text in another way.
//
// What holds for every line written here:
//   - it can fetch nothing: no `url()` at all. A font is given as the name of an entry of the book; bookframe.js writes its address.
//   - it reaches nothing of Mote's: each selector stands under `#own`, the box of the book's words; a book's ids and classes
//     carry `b-` (bookclean.js), and Mote's own names there (`own`, `m-…`, `box`) cannot be written by a book.
//   - it cannot take words away from the page: no fixed or absolute boxes, no clipping, no fixed heights, sizes held to a range
//     around the size the reader chose. What a book hides all the same is found by the frame.
//   - its cost is known before the browser sees it: CSS_LIMITS, and for each selector how many elements it meets.
// The reader's own choices stay: the size on the whole, the margins, **even edges** and the paper. Pure.
import { bodyIn } from './bookclean.js'
import { LETTERS, PAPERS } from './readset.js'

export const CSS_LIMITS = {
  sheet: 1024 * 1024, // characters of one sheet
  sheets: 4 * 1024 * 1024, // of all sheets of one chapter
  files: 50,
  rules: 5000, // selectors of one chapter, `style` attributes among them, written or not
  selector: 500, // characters
  parts: 6, // elements one selector names
  value: 500,
  nest: 4,
  inline: 10_000, // characters of one `style` attribute
  steps: 2e6, // elements looked at for all selectors together
  floats: 300, // elements that stand beside the words: a browser's work grows with their square
  deep: 64, // elements in each other, above which a chapter keeps the kinds of boxes it has: Chrome hangs on 190 inline blocks in each other
  high: 1e6, // px of room above and below that rules may add to one chapter
  words: 20_000 // characters that rules may add (`content`)
}
/** Embedded fonts of one book. */
export const FONT_LIMITS = { file: 4 * 1024 * 1024, all: 16 * 1024 * 1024, faces: 16 }

/** What stands under a book's rules while its layout is on: Mote's words alone. Without weight, so any rule of the book wins.
 * `stretch` leaves room for a box's margins, which 100% does not: a wide box with a margin would be cut off at the edge. */
export const OWN_SHEET = `@property --iw{syntax:"*";inherits:false}@property --ih{syntax:"*";inherits:false}
.flow.even{--just:justify}
:where(#own *){max-width:100%;box-sizing:border-box;border-color:var(--dim)}
:where(#own :is(div,section,article,aside,header,footer,nav,main,figure,blockquote,p,h1,h2,h3,h4,h5,h6,ul,ol,dl,dt,dd,pre)){max-width:-webkit-fill-available;max-width:stretch}
:where(#own :is(table,thead,tbody,tfoot,tr,td,th,.box)){max-width:none}
#own img{width:var(--iw,var(--w,auto));height:var(--ih,auto)}
#own .box{margin:0;max-width:100%}#own .box.wide{margin:1em 0}#own .box.wide>table{margin:0!important}
#own [role=link]{color:var(--accent)!important}`

const set = s => new Set(s.split(' '))
const own = (o, k) => Object.hasOwn(o, k) ? o[k] : undefined
const num = n => String(Math.round(n * 1000) / 1000)
const clamp = (n, min, max) => Math.max(min, Math.min(max, n))

/* ------------------------------------------------------------- reading: no character is looked at more than once a level */

/** Where the first of `stops` stands from i on, outside of quotes and brackets; the end when there is none. */
function until (s, i, stops) {
  let depth = 0
  for (; i < s.length; i++) {
    const c = s[i]
    if (!depth && stops.includes(c)) return i
    if (c === '\\') i++
    else if (c === '"' || c === '\'') { // a string ends at the line's end at the latest
      for (i++; i < s.length && s[i] !== c && s[i] !== '\n'; i++) if (s[i] === '\\') i++
    } else if (c === '(' || c === '[' || c === '{') depth++
    else if (depth && (c === ')' || c === ']' || c === '}')) depth--
  }
  return s.length
}
function split (s, by) {
  const out = []
  for (let i = 0; i <= s.length;) { const e = until(s, i, by); out.push(s.slice(i, e).trim()); i = e + 1 }
  return out
}
function plain (text) { // without comments and the signs that once hid a sheet from old browsers
  const [first, ...rest] = text.split('/*')
  return (first + rest.map(p => { const e = p.indexOf('*/'); return e < 0 ? '' : ' ' + p.slice(e + 2) }).join('')).replace(/<!--|-->|\ufeff/g, ' ')
}

/** A value -> tokens [kind, value, unit], or null when anything in it is not known: a backslash, a function, a sign. */
function tokens (text) {
  const s = text.replace(/!\s*important\s*$/i, '').trim()
  if (!s || s.length > CSS_LIMITS.value) return null
  const re = /\s+|([+-]?(?:\d+(?:\.\d*)?|\.\d+))(%|[a-z]+)?|#([0-9a-f]{3,8})(?![\w-])|(rgba?|hsla?)\(([^()]*)\)|(-?[a-z_][\w-]*)(?![\w(-])|"([^"\\\n]*)"|'([^'\\\n]*)'|([,/])/iy
  const out = []
  while (re.lastIndex < s.length) {
    const m = re.exec(s)
    if (!m) return null
    if (m[1]) out.push(['n', +m[1], (m[2] ?? '').toLowerCase()])
    else if (m[3]) { const c = hex(m[3]); if (!c) return null; out.push(['c', c]) } else if (m[4]) { const c = mixed(m[4].toLowerCase(), m[5]); if (!c) return null; out.push(['c', c]) } else if (m[6]) out.push(['w', m[6]])
    else if (m[7] != null || m[8] != null) out.push(['s', m[7] ?? m[8]])
    else if (m[9]) out.push([m[9]])
  }
  return out.length ? out : null
}

/* ------------------------------------------------------------- colors: kept only where words stay readable on Mote's paper */

const NAMES = { black: '000', white: 'fff', gray: '808080', grey: '808080', silver: 'c0c0c0', maroon: '800000', red: 'f00', purple: '800080', fuchsia: 'f0f', magenta: 'f0f', green: '008000', lime: '0f0', olive: '808000', yellow: 'ff0', navy: '000080', blue: '00f', teal: '008080', aqua: '0ff', cyan: '0ff', orange: 'ffa500', brown: 'a52a2a', darkred: '8b0000', darkblue: '00008b', darkgreen: '006400', darkgray: 'a9a9a9', darkgrey: 'a9a9a9', dimgray: '696969', dimgrey: '696969', lightgray: 'd3d3d3', lightgrey: 'd3d3d3', gainsboro: 'dcdcdc', whitesmoke: 'f5f5f5', beige: 'f5f5dc', ivory: 'fffff0', lightyellow: 'ffffe0', lightblue: 'add8e6', lightgreen: '90ee90', pink: 'ffc0cb', gold: 'ffd700', crimson: 'dc143c', firebrick: 'b22222', indigo: '4b0082', steelblue: '4682b4', slategray: '708090', darkslategray: '2f4f4f', midnightblue: '191970', saddlebrown: '8b4513', sienna: 'a0522d', tan: 'd2b48c', linen: 'faf0e6', aliceblue: 'f0f8ff', lavender: 'e6e6fa', cornsilk: 'fff8dc', khaki: 'f0e68c', wheat: 'f5deb3', royalblue: '4169e1', darkorange: 'ff8c00' }
function hex (s) {
  const d = s.length < 5 ? [...s].map(c => c + c) : s.match(/../g)
  if (![3, 4, 6, 8].includes(s.length)) return null
  const v = d.map(x => parseInt(x, 16))
  return [v[0], v[1], v[2], (v[3] ?? 255) / 255]
}
function mixed (name, args) {
  const v = args.trim().split(/\s*[,/]\s*|\s+/).map(a => /^[+-]?(?:\d{1,6}(?:\.\d{0,9})?|\.\d{1,9})(%|deg)?$/i.test(a) ? [parseFloat(a), a.endsWith('%')] : null)
  if (v.length < 3 || v.length > 4 || v.includes(null)) return null
  const alpha = v[3] ? clamp(v[3][0] / (v[3][1] ? 100 : 1), 0, 1) : 1
  if (name.startsWith('rgb')) return [...v.slice(0, 3).map(([n, pct]) => clamp(pct ? n * 2.55 : n, 0, 255)), alpha]
  const [h, s, l] = [((v[0][0] % 360) + 360) % 360, clamp(v[1][0], 0, 100) / 100, clamp(v[2][0], 0, 100) / 100]
  const f = n => { const k = (n + h / 30) % 12; return 255 * (l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1))) }
  return [f(0), f(8), f(4), alpha]
}
const PAPER = hex(PAPERS.paper.bg.slice(1))
const light = c => [0.2126, 0.7152, 0.0722].reduce((a, w, i) => { const v = c[i] / 255; return a + w * (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4) }, 0)
/** Words this dark on paper this light have a contrast of 3 at the least, and of 4.5 on the bare paper, whichever two meet. */
export const READABLE = { words: 0.163, ground: 0.6 }
const colorOf = t => {
  const c = t[0] === 'c' ? t[1] : t[0] === 'w' && own(NAMES, t[1].toLowerCase()) ? hex(NAMES[t[1].toLowerCase()]) : null
  return c && [0, 1, 2].map(i => Math.round(c[i] * c[3] + PAPER[i] * (1 - c[3])))
}
const write = c => '#' + c.map(v => v.toString(16).padStart(2, '0')).join('')

/* ------------------------------------------------------------- lengths: every one within a range, and none that ignores the chosen size */

const PX = { px: 1, pt: 4 / 3, pc: 16, in: 96, cm: 37.8, mm: 3.78, q: 0.945 }
const ROUGH = { em: 20, rem: 20, ex: 10, ch: 10 } // about, for a bound
const SIZE = 'var(--size)'
/** A token as a length -> { css, px: about } held to [min, max] (px), or null. share: the most a percentage may be (none when left out). */
function length (t, min, max, share = 0) {
  if (t?.[0] !== 'n') return null
  const [, n, u] = t
  if (!n) return { css: '0', px: 0 }
  if (u === '%') return share && n > 0 ? { css: num(Math.min(n, share)) + '%', px: max, pct: Math.min(n, share) } : null
  if (u === 'vw' || u === 'vh') return n > 0 && share ? { css: `calc(var(${u === 'vw' ? '--width' : '--high'})*${num(Math.min(n, share) / 100)})`, px: max } : null
  const each = own(PX, u) ?? own(ROUGH, u)
  if (!each) return null
  const px = clamp(n * each, min, max)
  return { css: u === 'rem' ? `calc(${SIZE}*${num(px / 20)})` : own(PX, u) ? num(px) + 'px' : num(px / each) + u, px }
}
/** Times the chosen size (absolute sizes stand to 16 px as they did in the book), or times the size around it. */
function times (t) {
  if (t?.[0] !== 'n' || !(t[1] > 0)) return null
  const [, n, u] = t
  if (u === 'em' || u === '%' || u === 'ex') return { of: 'em', n: u === '%' ? n / 100 : u === 'ex' ? n / 2 : n }
  const px = u === 'rem' ? 16 : own(PX, u)
  return px ? { of: 'size', n: n * px / 16 } : null
}

/* ------------------------------------------------------------- properties */

const one = (t, words) => t.length === 1 && t[0][0] === 'w' && words.has(t[0][1].toLowerCase()) ? t[0][1].toLowerCase() : null
const words = list => { const ok = set(list); return (t, out, p) => { const w = one(t, ok); return !!w && out.layout.push([p, w]) } }
const SIDES = ['top', 'right', 'bottom', 'left']
const four = t => t.length > 4 ? null : [t[0], t[1] ?? t[0], t[2] ?? t[0], t[3] ?? t[1] ?? t[0]]
const isUp = side => /top|bottom|block/.test(side)
function room (kind, side, t, out) {
  const up = isUp(side)
  if (!up && kind === 'margin' && one([t], set('auto'))) { out.layout.push([`margin-${side}`, 'auto']); return true }
  if (!up && t[0] === 'n' && t[1] < 0) return false // would lie on the page beside it
  const l = length(t, kind === 'margin' ? -20 : 0, 200, 50)
  if (!l) return false
  // wide on a desk is too wide on a phone
  out.layout.push([`${kind}-${side}`, up ? l.pct ? `min(${l.css},200px)` : l.css : l.px > 40 && !l.pct ? `min(${l.css},25%)` : l.css])
  if (up) out.high += Math.max(0, l.px)
  return true
}
const LINES = set('none hidden solid dotted dashed double groove ridge inset outset')
const WIDTHS = { thin: 1, medium: 3, thick: 5 }
function edge (kind, side, t, out) { // kind: width, style or color
  const w = t[0] === 'w' ? t[1].toLowerCase() : ''
  const name = `border-${side}-${kind}`
  if (kind === 'style') return LINES.has(w) && !!out.layout.push([name, w])
  if (kind === 'color') { const c = colorOf(t); return !!c && !!out.colors.push([name, write(c)]) }
  const l = own(WIDTHS, w) ? { css: WIDTHS[w] + 'px', px: WIDTHS[w] } : length(t, 0, 20)
  if (!l) return false
  out.layout.push([name, l.css])
  if (isUp(side)) out.high += l.px
  return true
}
function border (sides, t, out) {
  if (t.length > 3) return false
  const found = {}
  for (const x of t) {
    const w = x[0] === 'w' ? x[1].toLowerCase() : ''
    const kind = LINES.has(w) ? 'style' : x[0] === 'n' || own(WIDTHS, w) ? 'width' : 'color'
    if (found[kind]) return false
    found[kind] = x
  }
  found.style ??= ['w', 'none']; found.width ??= ['w', 'medium']
  return sides.every(s => Object.keys(found).every(k => edge(k, s, found[k], out) || k === 'color'))
}
const KEYWORDS = { 'xx-small': 0.6, 'x-small': 0.65, small: 0.82, medium: 1, large: 1.13, 'x-large': 1.5, 'xx-large': 2 }
function fontSize (t, out) {
  const w = t.length === 1 && t[0][0] === 'w' ? t[0][1].toLowerCase() : ''
  const k = w === 'smaller' ? { of: 'em', n: 0.83 } : w === 'larger' ? { of: 'em', n: 1.2 } : own(KEYWORDS, w) ? { of: 'size', n: KEYWORDS[w] } : t.length === 1 ? times(t[0]) : null
  if (!k) return false
  const n = clamp(k.n, 0.6, 5)
  out.size = n
  // sizes inside sizes multiply: held to the chosen one at both ends
  out.layout.push(['font-size', k.of === 'size' ? `calc(${SIZE}*${num(n)})` : n < 1 ? `max(${num(n)}em,calc(${SIZE}*.6))` : n > 1 ? `min(${num(n)}em,calc(${SIZE}*5))` : '1em'])
  return true
}
function lineHeight (t, out) {
  if (t.length !== 1) return false
  if (one(t, set('normal'))) { out.layout.push(['line-height', 'var(--lead)']); return true }
  const n = t[0][0] === 'n' && !t[0][2] ? t[0][1] : times(t[0])?.n
  if (!(n > 0)) return false
  out.lead = n // written once the whole block is known
  return true
}
/** A list of fonts -> names in small letters. */
function families (t) {
  const out = ['']
  for (const x of t) {
    if (x[0] === ',') out.push('')
    else if (x[0] === 'w' || x[0] === 's') out[out.length - 1] = (out.at(-1) + ' ' + x[1]).trim().toLowerCase()
    else return null
  }
  return out.every(Boolean) ? out : null
}
function family (t, out) {
  const names = families(t)
  if (!names) return false
  if (names.some(n => MONO.test(n))) out.layout.push(['font-family', MONO_FACE])
  out.fonts.push(['font-family', names])
  return true
}
const MONO = /mono|courier|consolas/
const MONO_FACE = 'ui-monospace,Consolas,monospace'
const WEIGHT = t => t.length !== 1 ? null : t[0][0] === 'n' ? !t[0][2] && /^[1-9]00$/.test(t[0][1]) ? String(t[0][1]) : null : one(t, set('normal bold bolder lighter'))
function font (t, out) {
  const at = t.findIndex(x => (x[0] === 'n' && x[2]) || (x[0] === 'w' && own(KEYWORDS, x[1].toLowerCase())))
  if (at < 0) return false
  let next = at + 1
  const lead = t[next]?.[0] === '/' ? t[next + 1] : null
  if (lead) next += 2
  const list = t.slice(next)
  if (!list.length || !families(list) || !fontSize([t[at]], out)) return false
  out.layout.push(['font-style', 'normal'], ['font-weight', '400'], ['font-variant-caps', 'normal'])
  for (const x of t.slice(0, at)) {
    const w = one([x], set('italic oblique small-caps normal'))
    if (w === 'small-caps') out.layout.push(['font-variant-caps', w])
    else if (w && w !== 'normal') out.layout.push(['font-style', w])
    else if (!w) { const b = WEIGHT([x]); if (!b) return false; out.layout.push(['font-weight', b]) }
  }
  if (lead) lineHeight([lead], out); else out.layout.push(['line-height', 'var(--lead)'])
  return family(list, out)
}
const MARKERS = set('disc circle square decimal decimal-leading-zero lower-roman upper-roman lower-alpha upper-alpha lower-latin upper-latin lower-greek none')
const put = (name, min, max, { share = 0, word = '' } = {}) => (t, out) => {
  if (t.length !== 1) return false
  const w = word && one(t, set(word))
  const l = w ? { css: w } : length(t[0], min, max, share)
  return !!l && !!out.layout.push([name, l.css])
}
const breaks = t => { const w = one(t, set('auto avoid always page column left right recto verso')); return w && (w === 'auto' || w === 'avoid' ? w : 'column') }
const breakAt = where => (t, out) => { const w = breaks(t); if (!w) return false; out.layout.push([`break-${where}`, w]); if (w === 'column') out.high += 600; return true }
const inside = (t, out) => { const w = one(t, set('auto avoid')); return !!w && !!out.layout.push(['break-inside', w]) }
const nudge = side => (t, out) => { const l = t.length === 1 ? length(t[0], -20, 20) : null; return !!l && !!out.layout.push([side, l.css]) }
const few = name => (t, out) => t.length === 1 && t[0][0] === 'n' && !t[0][2] && Number.isInteger(t[0][1]) && t[0][1] > 0 && t[0][1] < 10 && !!out.layout.push([name, String(t[0][1])])
function ground (t, out) {
  if (one(t, set('none transparent'))) return !!out.colors.push(['background-color', 'transparent'])
  const c = t.length === 1 ? colorOf(t[0]) : null
  return !!c && light(c) >= READABLE.ground && !!out.colors.push(['background-color', write(c)])
}

const PROPERTIES = {
  display: words('block inline inline-block none list-item table table-row table-cell table-row-group table-header-group table-footer-group table-caption'),
  'text-align': (t, out) => { const w = one(t, set('left right center start end justify')); return !!w && !!out.layout.push(['text-align', w === 'justify' ? 'var(--just,start)' : w]) },
  'text-align-last': words('left right center start end auto'),
  'text-transform': words('none uppercase lowercase capitalize'),
  'text-decoration': (t, out) => { const w = one(t.slice(0, 1), set('none underline overline line-through')); return !!w && !!out.layout.push(['text-decoration-line', w]) },
  'text-indent': (t, out) => { const l = t.length === 1 ? length(t[0], -80, 200, 50) : null; return !!l && !!out.layout.push(['text-indent', l.css]) },
  'white-space': (t, out) => { const w = one(t, set('normal pre pre-wrap pre-line')); return !!w && !!out.layout.push(['white-space', w === 'pre' ? 'pre-wrap' : w]) },
  'letter-spacing': (t, out) => one(t, set('normal')) ? !!out.layout.push(['letter-spacing', 'var(--track,normal)']) : put('letter-spacing', -1, 10)(t, out),
  'word-spacing': put('word-spacing', -2, 20, { word: 'normal' }),
  'vertical-align': (t, out) => t.length === 1 && t[0][2] === '%' ? !!out.layout.push(['vertical-align', num(clamp(t[0][1], -100, 100)) + '%']) : put('vertical-align', -20, 30, { word: 'baseline sub super top middle bottom text-top text-bottom' })(t, out),
  hyphens: words('none manual'),
  direction: words('ltr rtl'),
  color: (t, out) => { const c = t.length === 1 ? colorOf(t[0]) : null; return !!c && light(c) <= READABLE.words && !!out.colors.push(['color', write(c)]) },
  'background-color': ground,
  background: ground,
  font,
  'font-size': fontSize,
  'font-family': family,
  'font-style': words('normal italic oblique'),
  'font-weight': (t, out) => { const w = WEIGHT(t); return !!w && !!out.layout.push(['font-weight', w]) },
  'font-variant': words('normal small-caps'),
  'font-variant-caps': words('normal small-caps all-small-caps'),
  'line-height': lineHeight,
  'list-style-type': (t, out) => { const w = one(t, MARKERS); return !!w && !!out.layout.push(['list-style-type', w]) },
  'list-style-position': words('inside outside'),
  'list-style': (t, out) => t.length < 3 && t.every(x => { const w = one([x], MARKERS); const p = one([x], set('inside outside')); return !!(w || p) && !!out.layout.push(w ? ['list-style-type', w] : ['list-style-position', p]) }),
  width: (t, out) => {
    if (one(t, set('auto'))) out.wide = 'auto'
    else { const l = t.length === 1 ? length(t[0], 0, 2000, 100) : null; if (!l?.px) return false; out[l.px < 40 ? 'narrow' : 'wide'] = l.css }
    return true
  },
  'max-width': (t, out) => { const l = one(t, set('none')) ? { css: '100%', px: 99, pct: 100 } : t.length === 1 ? length(t[0], 0, 2000, 100) : null; return !!l && l.px >= 40 && !!out.layout.push(['max-width', l.pct ? l.css : `min(${l.css},100%)`]) },
  // pictures only: a box of words is as high as its words
  height: (t, out) => {
    const l = one(t, set('auto')) ? { css: 'auto' } : t.length === 1 ? t[0][2] === '%' && t[0][1] > 0 ? { css: `calc(var(--high)*${num(Math.min(t[0][1], 100) / 100)})` } : length(t[0], 0, 1200, 100) : null
    if (!l || l.css === '0') return false
    out.tall = l.css
    return true
  },
  float: (t, out) => { const w = one(t, set('left right none')); if (w) out.float = w; return !!w },
  clear: words('none left right both'),
  position: words('static relative'),
  ...Object.fromEntries(SIDES.map(s => [s, nudge(s)])),
  'border-collapse': words('collapse separate'),
  'border-spacing': put('border-spacing', 0, 40),
  'border-radius': put('border-radius', 0, 40, { share: 50 }),
  'caption-side': words('top bottom'),
  'empty-cells': words('show hide'),
  'break-before': breakAt('before'),
  'break-after': breakAt('after'),
  'break-inside': inside,
  'page-break-before': breakAt('before'),
  'page-break-after': breakAt('after'),
  'page-break-inside': inside,
  widows: few('widows'),
  orphans: few('orphans'),
  border: (t, out) => border(SIDES, t, out),
  content: (t, out) => {
    const w = one(t, set('none normal open-quote close-quote'))
    const text = w ? '' : t.map(x => x[0] === 's' ? x[1] : '\\').join('')
    if (text.length > 50 || !/^[^\p{Cc}\p{Cs}\\"<]*$/u.test(text)) return false
    out.content = w ?? `"${text}"`
    return true
  }
}
for (const kind of ['margin', 'padding']) {
  PROPERTIES[kind] = (t, out) => { const f = four(t); return !!f && f.every((x, i) => room(kind, SIDES[i], x, out)) }
  for (const s of [...SIDES, 'block-start', 'block-end', 'inline-start', 'inline-end']) PROPERTIES[`${kind}-${s}`] = (t, out) => t.length === 1 && room(kind, s, t[0], out)
}
for (const s of SIDES) PROPERTIES[`border-${s}`] = (t, out) => border([s], t, out)
for (const k of ['width', 'style', 'color']) {
  PROPERTIES[`border-${k}`] = (t, out) => { const f = four(t); return !!f && f.every((x, i) => edge(k, SIDES[i], x, out)) }
  for (const s of SIDES) PROPERTIES[`border-${s}-${k}`] = (t, out) => t.length === 1 && edge(k, s, t[0], out)
}
/** The properties that are understood. */
export const KEPT = Object.keys(PROPERTIES)
const INHERIT = set('color font-size font-style font-weight font-variant font-variant-caps text-align text-transform text-indent letter-spacing word-spacing white-space list-style-type list-style-position')
// on the whole chapter only what its words inherit: the page's own margins, size and lines are the reader's
const ON_BODY = set('text-align text-indent letter-spacing word-spacing hyphens color font-family font-style font-variant-caps list-style-type list-style-position')

/** One declaration: understood? What it means goes to out. */
function declare (name, text, out) {
  const p = name.toLowerCase().replace(/^-(?:webkit|moz|ms|epub)-/, '')
  const read = own(PROPERTIES, p)
  const t = read && tokens(text)
  if (!t) return false
  if (INHERIT.has(p) && one(t, set('inherit'))) { out[p === 'color' ? 'colors' : 'layout'].push([p, 'inherit']); return true }
  // all of a declaration or nothing of it
  const mine = { layout: [], colors: [], fonts: [], high: 0 }
  if (!read(t, mine, p)) return false
  for (const k of ['layout', 'colors', 'fonts']) out[k].push(...mine[k])
  out.high += mine.high
  for (const k of ['size', 'lead', 'wide', 'narrow', 'tall', 'float', 'content']) if (mine[k] !== undefined) out[k] = mine[k]
  return true
}
/** The inside of a block -> { layout, colors, fonts: [[property, value]], desk: what holds only beside enough room, high, content }. */
function block (body) {
  const out = { layout: [], colors: [], fonts: [], desk: [], high: 0, content: null, size: 1 }
  for (const d of split(body, ';')) {
    const c = d.indexOf(':')
    if (c > 0 && c < 60) declare(d.slice(0, c).trim(), d.slice(c + 1), out)
  }
  // a large first letter stands beside the lines; other boxes beside the words need a wide window
  out.cap = out.size >= 1.8
  if (out.lead) out.layout.push(['line-height', num(clamp(out.lead, out.cap ? 0.7 : 1, 4))])
  const aside = out.float && out.float !== 'none' && !out.cap ? out.desk : out.layout
  if (out.float) aside.push(['float', out.float])
  if (out.wide) aside.push(['width', out.wide === 'auto' && !out.tall ? 'var(--w,auto)' : out.wide]) // --w: a picture's own width
  // so narrow a box is a picture's: words in it would stand one letter a line
  if (out.narrow) out.layout.push(['--iw', out.narrow])
  if (out.tall) { out.layout.push(['--ih', out.tall]); if (out.tall !== 'auto' && !out.wide && !out.narrow) out.layout.push(['--iw', 'auto']) }
  return out
}

/* ------------------------------------------------------------- selectors */

const NAME = '[\\w\\u00a0-\\ud7ff\\uf900-\\ufdcf-]{1,200}'
const PART = new RegExp(`([a-z][a-z0-9]{0,20}|\\*)|([.#])(${NAME})|::?([a-z-]+)(?:\\(([^()]{1,30})\\))?|\\[epub\\|type\\s*(~?=)\\s*["']?([\\w-]{1,60})["']?\\]`, 'iy')
const PLACES = set('first-child last-child only-child first-of-type last-of-type only-of-type')
const ELEMENTS = set('before after first-letter first-line')
const NTH = /^(?:odd|even|[+-]?\d{1,4}|[+-]?\d{0,4}n(?:\s*[+-]\s*\d{1,4})?)$/i
// not the box of a chapter and not Mote's box around a table, which are no elements of the book
const NOT_MOTES = ':where(:not(.m-body,.box))'

/** One selector -> { text, parts: [{ keys, comb }], body, pseudo } or null. */
function selector (source) {
  const s = source.trim().replace(/\s*([>+])\s*/g, '$1').replace(/\s+/g, ' ')
  if (!s || s.length > CSS_LIMITS.selector) return null
  const parts = []
  let comb = ''
  let pseudo = ''
  for (let i = 0; i < s.length;) {
    const me = { comb, tag: '', keys: [], text: '', bare: true }
    const from = i
    for (let m; (PART.lastIndex = i, m = PART.exec(s)); i = PART.lastIndex) {
      if (pseudo) return null
      if (m[1]) { if (i !== from) return null; me.tag = m[1].toLowerCase() } else if (m[2]) { me.keys.push(m[2] + 'b-' + m[3]); me.text += m[2] + 'b-' + m[3]; me.bare = false } else if (m[4]) {
        const w = m[4].toLowerCase()
        if (ELEMENTS.has(w) && !m[5]) pseudo = '::' + w
        else if (w === 'root' && !m[5] && i === from) me.tag = 'html'
        else if (PLACES.has(w) && !m[5]) me.text += ':' + w
        else if ((w === 'nth-child' || w === 'nth-of-type') && NTH.test(m[5]?.trim() ?? '')) me.text += `:${w}(${m[5].toLowerCase().replace(/\s+/g, '')})`
        else if (w === 'link' && !m[5]) me.text += '[role=link]'
        else return null
      } else me.text += `[data-type${m[6]}"${m[7]}"]`
    }
    if (i === from) return null
    parts.push(me)
    if (i === s.length) break
    comb = s[i]
    if (!' >+'.includes(comb) || ++i === s.length) return null
  }
  if (pseudo && parts.at(-1).text === '' && !parts.at(-1).tag) parts.at(-1).tag = '*'
  // the chapter's box stands for `html` and `body`, which the frame keeps for itself
  if (parts[0]?.tag === 'html' && parts.length > 1) { if (parts[1].comb === '+') return null; parts.shift(); parts[0].comb = '' }
  if (!parts.length || parts.length > CSS_LIMITS.parts) return null
  let text = '#own '
  parts.forEach((p, i) => {
    if (i) text += p.comb
    if (p.tag === 'html' || p.tag === 'body') { p.tag = 'body'; text += '.m-body' + p.text; return }
    if (p.tag === 'table' && p.comb === '>') text += '.box>'
    const any = !p.tag || p.tag === '*'
    text += (any ? p.text ? '' : '*' : p.tag) + p.text + (p.tag === 'div' || (any && p.bare) ? NOT_MOTES : '')
  })
  return { text: text + pseudo, parts, body: parts.at(-1).tag === 'body', pseudo }
}

/* ------------------------------------------------------------- sheets */

/** A list of media queries -> written anew, '' when it always holds, null when it never does here. */
function media (text) {
  const all = []
  for (const q of split(text.toLowerCase(), ',')) {
    const [, no, type = 'all', rest = ''] = /^(?:(only|not)\s+)?([a-z][\w-]*)?\s*((?:and\b|\()[\s\S]*)?$/.exec(q) ?? [null, null, '?']
    const seen = type === 'all' || type === 'screen'
    if (type === '?' || (no === 'not' ? seen || rest : !seen)) continue
    const features = rest ? rest.replace(/^and\b/, '').split(/\band\b/).map(feature) : []
    if (features.includes(null)) continue
    if (!features.length) return ''
    all.push(features.join(' and '))
  }
  return all.length && all.length < 20 ? all.join(',') : null
}
function feature (text) {
  const m = /^\(\s*(?:(min|max)-(width|height)\s*:\s*(\d{1,5}(?:\.\d{1,3})?)(px|em|rem)|orientation\s*:\s*(portrait|landscape))\s*\)$/.exec(text.trim())
  return m && (m[5] ? `(orientation:${m[5]})` : `(${m[1]}-${m[2]}:${num(+m[3])}${m[4]})`)
}
/** `@supports`: is every declaration it asks for one that is understood here? */
function supports (text) {
  return text.split(/\band\b/i).every(part => {
    const m = /^(not\s)?\s*\(\s*([\w-]{1,40})\s*:([^()]*)\)$/i.exec(part.trim())
    return !!m && declare(m[2], m[3], { layout: [], colors: [], fonts: [], high: 0 }) === !m[1]
  })
}

/** `@font-face` -> { family, refs: addresses as the book wrote them, weight, style, range } or null. */
function face (body) {
  const d = new Map(split(body, ';').map(x => { const c = x.indexOf(':'); return [x.slice(0, c).trim().toLowerCase(), x.slice(c + 1).trim()] }))
  const names = families(tokens(d.get('font-family') ?? '') ?? [[',']])
  const refs = split(d.get('src') ?? '', ',').map(x => /^url\(\s*(?:"([^"\\]{1,1000})"|'([^'\\]{1,1000})'|([^"'()\\\s]{1,1000}))\s*\)(?:\s*format\([^()\\]*\))?$/i.exec(x)).filter(Boolean).map(m => m[1] ?? m[2] ?? m[3])
  if (names?.length !== 1 || !refs.length) return null
  const weight = /^(?:normal|bold|[1-9]00(?:\s+[1-9]00)?)$/i.exec(d.get('font-weight') ?? '')?.[0].toLowerCase() ?? 'normal'
  const style = /^(?:italic|oblique)$/i.exec(d.get('font-style') ?? '')?.[0].toLowerCase() ?? 'normal'
  const range = (d.get('unicode-range') ?? '').toLowerCase().replace(/\s+/g, '')
  return { family: names[0], refs: refs.slice(0, 8), weight, style, range: range.length <= 2000 && /^u\+[0-9a-f?]{1,6}(?:-[0-9a-f]{1,6})?(?:,u\+[0-9a-f?]{1,6}(?:-[0-9a-f]{1,6})?)*$/.test(range) ? range : '' }
}

/** A sheet -> { rules: [{ selectors, block, media: [..] }], faces, seen }. At most `most` selectors are looked at, then it ends. */
export function readSheet (text, most = CSS_LIMITS.rules) {
  const out = { rules: [], faces: [], seen: 0 }
  if (typeof text !== 'string' || text.length > CSS_LIMITS.sheet) return out
  const walk = (s, conditions) => {
    for (let i = 0; i < s.length && out.seen < most;) {
      const e = until(s, i, '{;')
      const head = s.slice(i, e).replace(/^[\s}]+/, '').trimEnd()
      if (s[e] !== '{') { i = e + 1; continue } // `@import`, `@charset`, a rest
      const end = until(s, e + 1, '}')
      const body = s.slice(e + 1, end)
      i = end + 1
      out.seen++
      const at = /^@([a-z-]+)/i.exec(head)?.[1].toLowerCase()
      if (at === 'font-face') { const f = out.faces.length < 200 && face(body); if (f) out.faces.push(f) } else if ((at === 'media' || at === 'supports') && conditions.length < CSS_LIMITS.nest && head.length <= CSS_LIMITS.value) {
        const rest = head.slice(at.length + 1).trim()
        if (at === 'supports') { if (supports(rest)) walk(body, [...conditions, '']) } else { const m = media(rest); if (m != null) walk(body, [...conditions, m]) }
      } else if (!at && head) {
        const list = head.length <= CSS_LIMITS.selector * 100 ? split(head, ',').slice(0, most - out.seen + 1) : []
        out.seen += Math.max(0, list.length - 1)
        const selectors = list.map(selector).filter(Boolean)
        if (selectors.length) out.rules.push({ selectors, block: block(body), media: conditions.filter(Boolean) })
      }
    }
  }
  walk(plain(text), [])
  return out
}

/** The style sheets a chapter names, in their order: [{ href } | { text }, each with media]. */
export function sheetsIn (doc) {
  const out = []
  const walk = n => {
    for (const c of n.children) {
      if (!c.tag || out.length >= CSS_LIMITS.files) continue
      const tag = c.tag.slice(c.tag.lastIndexOf(':') + 1).toLowerCase()
      const a = Object.fromEntries(Object.entries(c.attrs).map(([k, v]) => [k.toLowerCase(), v]))
      const rel = (a.rel ?? '').toLowerCase().split(/\s+/)
      const css = !a.type?.trim() || /^\s*text\/css\b/i.test(a.type)
      if (tag === 'link' && css && a.href && rel.includes('stylesheet') && !rel.includes('alternate')) out.push({ href: a.href, media: a.media ?? '' })
      else if (tag === 'style' && css) out.push({ text: c.children.map(t => t.text ?? '').join(''), media: a.media ?? '' })
      else walk(c)
    }
  }
  const { html, head, body } = bodyIn(doc)
  for (const n of head ? [head, body] : [html]) walk(n)
  return out
}

/* ------------------------------------------------------------- writing */

/** How many elements of a clean tree have a name, a class, an id. */
function countTree (root) {
  const n = new Map()
  let all = 0
  let depth = 0
  const add = k => n.set(k, (n.get(k) ?? 0) + 1)
  const walk = (x, d) => {
    if (x.text != null) return
    all++
    depth = Math.max(depth, d)
    add(x.tag)
    if (x.attrs.id) add('#' + x.attrs.id)
    for (const c of new Set((x.attrs.class ?? '').split(' '))) if (c) add('.' + c)
    for (const c of x.children) walk(c, d + 1)
  }
  walk(root, 1)
  n.set('body', 1)
  return { all, depth, of: p => Math.min(...[...p.keys, ...(p.tag && p.tag !== '*' ? [p.tag] : [])].map(k => n.get(k) ?? 0), all) }
}
const PLAIN_BOX = set('block inline none')
/** What a selector costs: the elements its end meets, times the ancestors looked through; where a close step follows, all ways are tried. */
function costOf ({ parts }, tree) {
  const meets = Math.min(...parts.map(p => tree.of(p))) ? tree.of(parts.at(-1)) : 0
  const loose = parts.filter(p => p.comb === ' ').length
  return { meets, steps: meets * (parts.some(p => p.comb && p.comb !== ' ') ? tree.depth ** loose : 1 + tree.depth * loose) * parts.length }
}

/**
 * The styles of one book. book: { text(name, max), size(name), find(base, ref) } as epub.js makes it.
 * of(doc, name) -> a promise of a chapter's: {
 *   inline(text, body?)  a `style` attribute -> the class that stands for it, or null; to be asked while the chapter is cleaned
 *   sheet(root)          the clean tree -> { layout, colors, fonts: sheets as text; faces: [{ name, family, weight, style, range }] } }
 * colors only fit light paper. A face's name is the entry of the book that holds the font.
 */
export function createStyles (book) {
  const read = new Map() // a sheet's name -> what readSheet made of it: chapters share their sheets
  async function sheetOf (name) {
    if (read.has(name)) return read.get(name)
    let text = ''
    if (book.size(name) <= CSS_LIMITS.sheet * 2) try { text = await book.text(name, CSS_LIMITS.sheet * 2) } catch (err) { if (err.code === 'incomplete' || err.name === 'AbortError') throw err }
    const made = { ...readSheet(text), size: text.length }
    read.set(name, made)
    if (read.size > 8) read.delete(read.keys().next().value)
    return made
  }
  async function of (doc, chapter) {
    const sheets = []
    let size = 0
    for (const s of sheetsIn(doc)) {
      const when = s.media ? media(s.media) : ''
      if (when == null) continue
      const name = s.href == null ? chapter : book.find(chapter, s.href)?.name
      if (!name) continue
      const got = s.href == null ? { ...readSheet(s.text), size: s.text.length } : await sheetOf(name)
      if ((size += got.size) > CSS_LIMITS.sheets) break
      sheets.push({ ...got, when, name })
    }
    const inlines = new Map() // text -> [class, block, body]
    return {
      inline (text, body = false) {
        const key = (body ? 'b' : ' ') + text
        if (!inlines.has(key)) {
          if (text.length > CSS_LIMITS.inline || inlines.size >= CSS_LIMITS.rules) return null
          const b = block(plain(text))
          inlines.set(key, b.layout.length || b.colors.length || b.fonts.length || b.desk.length ? [`m-${inlines.size}`, b, body] : null)
        }
        return inlines.get(key)?.[0] ?? null
      },
      sheet: root => writeSheets(root, sheets, [...inlines.values()].filter(Boolean), book)
    }
  }
  return { of }
}

function writeSheets (root, sheets, inlines, book) {
  const tree = countTree(root)
  const faces = [] // every face of the chapter whose file is in the book
  for (const s of sheets) {
    for (const f of s.faces) {
      const name = f.refs.map(r => book.find(s.name, r)?.name).find(n => n && book.fonts.includes(n))
      if (name) faces.push({ ...f, name })
    }
  }
  const called = new Map() // a family the book brings -> Mote's name for it
  const familyOf = names => {
    const mine = names.find(n => faces.some(f => f.family === n))
    if (mine && !called.has(mine)) called.set(mine, `m-f${called.size + 1}`)
    const rest = names.some(n => MONO.test(n)) ? MONO_FACE : names.some(n => /sans|arial|helvetica|verdana/.test(n)) ? LETTERS.sans.face : 'var(--face)'
    return (mine ? `"${called.get(mine)}",` : '') + rest
  }
  const out = { layout: [], colors: [], fonts: [] }
  const left = { rules: CSS_LIMITS.rules, steps: CSS_LIMITS.steps, high: CSS_LIMITS.high, words: CSS_LIMITS.words, floats: CSS_LIMITS.floats }
  function put (selectors, b, conditions) {
    const good = []
    for (const s of selectors) {
      if (--left.rules < 0) break
      const { meets, steps } = costOf(s, tree)
      const added = b.content && /before|after/.test(s.pseudo) ? meets * b.content.length : 0
      const high = meets * b.high
      const floats = b.float && b.float !== 'none' ? meets : 0
      if (!meets || steps > left.steps || high > left.high || added > left.words || floats > left.floats) continue
      left.steps -= steps; left.high -= high; left.words -= added; left.floats -= floats
      good.push(s)
    }
    const line = (list, kind, all) => {
      const decl = tree.depth > CSS_LIMITS.deep ? all.filter(([p, v]) => p !== 'float' && (p !== 'display' || PLAIN_BOX.has(v))) : all
      if (!list.length || !decl.length) return
      const text = `${list.map(s => s.text).join(',')}{${decl.map(([p, v]) => `${p}:${Array.isArray(v) ? familyOf(v) : v}`).join(';')}}`
      out[kind].push(conditions.reduceRight((t, c) => `@media ${c}{${t}}`, text))
    }
    const bodies = good.filter(s => s.body && !s.pseudo)
    const others = good.filter(s => !s.body || s.pseudo)
    const made = others.filter(s => /before|after/.test(s.pseudo))
    for (const kind of ['layout', 'colors', 'fonts']) {
      line(bodies, kind, b[kind].filter(([p]) => ON_BODY.has(p)))
      line(others, kind, b[kind])
    }
    if (b.content) line(made, 'layout', [['content', b.content]])
    if (b.desk.length) { const was = conditions; conditions = [...was, '(min-width:600px)']; line(others, 'layout', b.desk); conditions = was }
  }
  for (const s of sheets) for (const r of s.rules) put(r.selectors, r.block, [s.when, ...r.media].filter(Boolean))
  for (const [name, b, body] of inlines) put([{ text: `#own#own .${name}`, parts: [{ comb: '', tag: '', keys: ['.' + name] }], body, pseudo: '' }], b, [])
  const used = faces.filter(f => called.has(f.family)).slice(0, FONT_LIMITS.faces).map(f => ({ name: f.name, family: called.get(f.family), weight: f.weight, style: f.style, range: f.range }))
  return { layout: out.layout.join('\n'), colors: out.colors.join('\n'), fonts: out.fonts.join('\n'), faces: used }
}

const CALLS = set('calc min max var where not nth-child nth-of-type and')
/** The frame's last look at a sheet before the browser gets it: nothing that ends it early, no other rule and no other function. */
export const isSound = text => !/[\\<]|\/\*/.test(text) && !/@(?!media \()|!/.test(text = text.replace(/"[^"\n]*"/g, '""')) && [...text.matchAll(/([\w-]*)\(/g)].every(m => !m[1] || CALLS.has(m[1]))
