import { describe, it, expect } from 'vitest'
import { cleanChapter, cleanSvg, placeSvg, pieces, blobType, pictureInfo, readTo, noLeft, addLeft, PIECE, SVG_LIMITS, CHAPTER_LIMITS, PICTURE_PIXELS } from '../js/bookclean.js'
import { parseDocument, decodeEntities, DomError } from '../js/source-dom.js'
import { waysOut, hostileChapter, pngBytes } from './hostilebook.js'
import { cpuTime } from './cpu.js'

const FAR = 'http://127.0.0.1:9'
const FILES = ['OPS/a.png', 'OPS/art.svg', 'OPS/two.xhtml']
const entry = ref => { const n = 'OPS/' + ref; return FILES.includes(n) ? n : null }
const page = body => `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>t</title></head><body>${body}</body></html>`
const clean = (body, o = {}) => cleanChapter(page(body), { entry, ...o })
const all = n => n.text != null ? [] : [n, ...n.children.flatMap(all)]
const text = n => n.text ?? n.children.map(text).join('')
/** A clean tree as short text, to read in an expectation. */
const show = n => n.text ?? `<${n.svg ? 's:' : ''}${n.tag}${Object.entries(n.attrs).map(([k, v]) => ` ${k}=${v}`).join('')}${n.style ? ` {${Object.entries(n.style).map(e => e.join(':')).join(';')}}` : ''}${n.pic ? ` @${n.pic}` : ''}>${n.children.map(show).join('')}</>`
const inside = (body, o) => clean(body, o).root.children.map(show).join('')

// What may ever come out, written down a second time and apart from the module's own lists.
const TAGS = new Set(('a abbr address article aside b bdi bdo big blockquote br caption cite code col colgroup dd del dfn div dl dt em figcaption figure footer h1 h2 h3 h4 h5 h6 header ' +
  'hgroup hr i img ins kbd li main mark nav ol p pre q rb rp rt rtc ruby s samp section small span strike strong sub sup table tbody td tfoot th thead time tr tt u ul var wbr').split(' '))
const DRAWN = new Set('svg g defs symbol use title desc path rect circle ellipse line polyline polygon text tspan image linearGradient radialGradient stop clipPath mask'.split(' '))
const WORDS = new Set(['title', 'alt', 'aria-label', 'data-out', 'data-to'])
const NAMES = /^(?:id|class|lang|dir|title|alt|width|height|tabindex|role|aria-label|data-(?:to|out|type|lost|more)|colspan|rowspan|span|start|reversed|type|value)$/
const DRAWN_NAMES = /^(?:id|class|href|d|points|x[12]?|y[12]?|c[xy]|r[xy]?|f[xyr]|d[xy]|width|height|viewBox|preserveAspectRatio|offset|rotate|textLength|lengthAdjust|(?:gradientT|t)ransform|spreadMethod|(?:gradient|clipPath|mask|maskContent)Units|pathLength|data-lost|role|aria-label|title|data-type|(?:fill|stroke|stop|clip|font|text|letter|word)-[a-z]+|fill|stroke|opacity|color|mask|display|visibility|dominant-baseline|vector-effect|paint-order)$/
function audit (root) {
  const bad = []
  const ids = new Set()
  for (const n of all(root)) {
    if (!(n.svg ? DRAWN : TAGS).has(n.tag)) bad.push('element ' + n.tag)
    for (const k of Object.keys(n)) if (!['tag', 'svg', 'attrs', 'children', 'style', 'pic'].includes(k)) bad.push('field ' + k)
    if (n.pic != null && (!FILES.includes(n.pic) || !['img', 'image'].includes(n.tag))) bad.push('picture ' + n.pic)
    for (const [k, v] of Object.entries(n.attrs)) {
      if (typeof v !== 'string' || !(n.svg ? DRAWN_NAMES : NAMES).test(k)) bad.push(`${n.tag} ${k}`)
      if (k === 'href' && !/^#b-[\w.:~-]+$/.test(v)) bad.push('href ' + v)
      if (k === 'id') { if (ids.has(v) || !v.startsWith('b-')) bad.push('id ' + v); ids.add(v) }
      if (!WORDS.has(k) && /\/\/|\\|script|url\((?!#b-)|[<>"']/i.test(v)) bad.push(`${k}=${v}`)
    }
    for (const [k, v] of Object.entries(n.style ?? {})) if (!/^(?:font-style|font-weight|text-align|font-variant|font-variant-caps|display|visibility)$/.test(k) || !/^[a-z0-9-]+$/.test(v)) bad.push(`style ${k}:${v}`)
  }
  return bad
}

describe('a chapter read as XHTML', () => {
  const read = s => parseDocument(s, 'xhtml')
  it('knows all 253 names of XHTML, and no entity of the document', () => {
    expect(decodeEntities('&nbsp;&yuml;&OElig;&alpha;&thetasym;&hearts;&lang;&apos;&Agrave;&frac34;&times;', 'xhtml')).toBe('\u00a0ÿŒαϑ♥\u2329\'À¾×')
    expect(decodeEntities('?a=1&copy=2&lt;&bogus;&#x41;&#66', 'xhtml')).toBe('?a=1&copy=2<&bogus;A&#66')
    const d = read('<!DOCTYPE html PUBLIC "x" [ <!ENTITY a "b>"> <!-- ]> \' --> <?p ]> ?> <!ENTITY c SYSTEM \'http://127.0.0.1/]>\'> ]><p>&a;&c;</p>')
    expect(text(d)).toBe('&a;&c;')
    expect(text(read('<!DOCTYPE html [ <!ENTITY a "b"><p>still here</p>'))).toContain('still here')
    expect(text(read('a<!DOCTYPE html ['))).toBe('a')
    expect(text(read('<!DOCTYPE html'))).toBe('')
    expect(text(read('<!DOCTYPE html [ ]'))).toBe('')
  })
  it('nests as XML, but a <br> holds nothing; text stays in one piece', () => {
    expect(all(read('<p>a<br>b<p>c</p></p>')).map(n => n.tag)).toEqual(['#document', 'p', 'br', 'p'])
    expect(read('<p>a<br></br>b</p>').children[0].children).toHaveLength(3)
    expect(read('<p>a<!-- x -->b<![CDATA[<c>]]>&amp;</wrong>d<?pi a>b?></p>').children[0].children).toEqual([{ text: 'ab<c>&d' }])
    expect(read('<a id="x"/>t').children).toHaveLength(2)
    expect(text(read('a<?never closed'))).toBe('a')
    expect(text(read('<title>a<b>c</b></title>'))).toBe('ac')
  })
  it('keeps to the limits it is given', () => {
    const lim = { input: 1000, elements: 10, depth: 3 }
    const go = s => () => parseDocument(s, 'xhtml', () => {}, lim)
    expect(go('x'.repeat(1001))).toThrow(DomError)
    expect(go('<b/>'.repeat(11))).toThrow('more than 10 elements')
    expect(go('</b>'.repeat(41))).toThrow('marks')
    expect(all(go('<b>'.repeat(9))())).toHaveLength(10)
  })
})

describe('the allow-list: what is not built', () => {
  for (const [what, markup] of Object.entries(waysOut(FAR))) {
    for (const mode of ['xhtml', 'html']) it(`${what} (${mode})`, () => { expect(audit(clean(markup, { mode }).root)).toEqual([]) })
  }
  it('the whole hostile chapter, and it is counted', () => {
    const c = cleanChapter(hostileChapter(FAR), { entry })
    expect(audit(c.root)).toEqual([])
    expect(text(c.root)).toContain('The end.')
    expect(text(c.root)).toContain('&ext;&lol9;&img;')
    for (const k of ['programs', 'pictures', 'styles', 'media', 'frames']) expect([k, c.left[k].net > 0]).toEqual([k, true])
    expect(c.left.forms.here).toBeGreaterThan(0)
    expect(c.pictures).toEqual([])
  })
  it('thousands of chapters made of random parts of it', () => {
    let seed = 7
    const rnd = n => (seed = (seed * 48271) % 2147483647) % n
    const src = hostileChapter(FAR) + '<svg id="a"><use href="#a"/><g id="b" mask="url(#a)"><image href="a.png"/></g></svg>'
    const bits = src.match(/<[^>]*>|[^<]+/g)
    for (let i = 0; i < 1500; i++) {
      let s = ''
      for (let k = 0; k < 12; k++) { const b = bits[rnd(bits.length)]; s += rnd(4) ? b : b.slice(rnd(b.length)) }
      const c = cleanChapter(s, { entry, mode: i % 2 ? 'xhtml' : 'html' })
      const bad = audit(c.root)
      if (bad.length) throw new Error(bad.join() + '\n' + s)
      placeSvg(c, new Map([['OPS/art.svg', { text: s, entry }]]))
      if (audit(c.root).length) throw new Error(s)
    }
  })
  it('an address is only ever data: the book, the web, or nothing', () => {
    expect(inside('<a href="two.xhtml#n%201">x</a>')).toBe('<a data-to=OPS%2Ftwo.xhtml#n%201 tabindex=0 role=link>x</>')
    expect(inside('<a href="#n1">x</a>')).toBe('<a data-to=#n1 tabindex=0 role=link>x</>')
    expect(inside('<a href="HTTPS://Example.org/a b">x</a>')).toBe('<a data-out=https://example.org/a%20b tabindex=0 role=link>x</>')
    for (const no of ['javascript:x', 'data:text/html,x', 'file:///c:/x', 'blob:x', 'mailto:a@example.org', 'ftp://example.org/', 'https://me:pw@example.org/', 'http://', '//example.org/x', '\\\\example.org\\x', '/\\example.org', 'gone.xhtml', '../../x', '', 'x'.repeat(5000), '&#xd800;']) {
      expect([no, inside(`<a href="${no}">x</a>`)]).toEqual([no, '<a>x</>'])
    }
    expect(inside('<a href="#&#xd800;">x</a>')).toContain('%EF%BF%BD') // never half a character
    expect(readTo('OPS%2Ftwo.xhtml#n%201')).toEqual({ name: 'OPS/two.xhtml', id: 'n 1' })
    expect([readTo('x'), readTo('a#%'), readTo(undefined)]).toEqual([null, null, null])
    expect(inside('<a href="#%">x</a>')).toContain('data-to=#%25')
  })
  it('a style gives only what carries meaning', () => {
    expect(inside('<p style="FONT-STYLE: Italic !important; font-weight:700; text-align:center;/* x */font-variant:small-caps;color:red;position:fixed">x</p>'))
      .toBe('<p {font-style:italic;font-weight:700;text-align:center;font-variant:small-caps}>x</>')
    expect(inside('<p style="display:none">x</p><p style="visibility:hidden">x</p><p hidden="">x</p><center>x</center><p align="center">x</p>'))
      .toBe('<p {display:none}>x</><p {visibility:hidden}>x</><p {display:none}>x</><div {text-align:center}>x</><p {text-align:center}>x</>')
    for (const no of ['display:block', 'font-weight:url(x)', 'font-style:\\69talic', 'constructor:x', 'text-align:var(--x)', 'font-style', 'a/*b', 'x'.repeat(10_001)]) expect(inside(`<p style="${no}">x</p>`)).toBe('<p>x</>')
  })
  it('ids and classes get a prefix, and an id stands once', () => {
    expect(inside('<p id="menu" class="a b\u00e9 x&quot;y">1</p><p id="menu">2</p><a name="n"/><p id="a b">3</p>')).toBe('<p id=b-menu class=b-a b-bé>1</><p>2</><a id=b-n></><p>3</>')
  })
  it('numbers and names are held to their form', () => {
    expect(inside('<p lang="en-GB" dir="RTL">x</p><p xml:lang="x y" dir="up">x</p>')).toBe('<p lang=en-GB dir=rtl>x</><p>x</>')
    expect(inside('<ol start="5" type="i" reversed=""><li value="9">x</li></ol><ol start="1e9" type="z"/>')).toBe('<ol start=5 reversed= type=i><li value=9>x</></><ol></>')
    expect(inside('<img src="a.png" width="50%" height="20px" alt="a"/>')).toBe('<img alt=a height=20 @OPS/a.png></>')
    const row = clean(`<table><colgroup>${'<col span="100"/>'.repeat(20)}</colgroup><tr>${'<td colspan="100" rowspan="2">x</td>'.repeat(20)}<td colspan="5000">y</td></tr></table>`)
    const cells = all(row.root)
    for (const [tag, k] of [['td', 'colspan'], ['col', 'span']]) expect(cells.filter(n => n.tag === tag).reduce((s, n) => s + +(n.attrs[k] ?? 0), 0)).toBe(1000)
  })
})

describe('the allow-list: what must survive', () => {
  it('italics, a table, a note, ruby, a picture, unknown elements\' words', () => {
    expect(inside('<p>A <i>made-up</i> <b>book</b></p>')).toBe('<p>A <i>made-up</> <b>book</></>')
    expect(inside('<table><tbody><tr><td colspan="2">x</td></tr></tbody></table>')).toBe('<table><tbody><tr><td colspan=2>x</></></></>')
    expect(inside('<a epub:type="noteref" type="x" href="#n1"><sup>1</sup></a><aside epub:type="footnote" id="n1">Note</aside>')).toBe('<a data-type=noteref data-to=#n1 tabindex=0 role=link><sup>1</></><aside id=b-n1 data-type=footnote>Note</>')
    expect(inside('<ruby>字<rp>(</rp><rt>ji</rt></ruby>')).toBe('<ruby>字<rp>(</><rt>ji</></>')
    expect(inside('<img src="a.png" alt="A tree"/><image src="a.png"/>')).toBe('<img alt=A tree @OPS/a.png></><img @OPS/a.png></>')
    expect(inside('<odd><font>kept <blink>words</blink></font></odd><x:p xmlns:x="y">named</x:p>')).toBe('kept words<p>named</>')
    expect(inside('<math><msup><mi>x</mi><mn>2</mn></msup><annotation>x^2</annotation></math>')).toBe('x2')
    expect(inside('<br>a</br>b<hr>')).toBe('<br></>ab<hr></>')
  })
  it('the chapter\'s own frame: body, language, unclosed and missing parts', () => {
    const root = s => show(cleanChapter(s, { entry }).root)
    expect(root('<html xml:lang="de"><head><title>t</title><script>x</script></head><body class="c" epub:type="bodymatter" style="text-align:center">x</body></html>')).toBe('<div class=b-c lang=de data-type=bodymatter {text-align:center}>x</>')
    expect(root('<html><head><title>t</title><body><p>x</p></body></html>')).toBe('<div><p>x</></>')
    expect(root('<p>x</p>')).toBe('<div><p>x</></>')
    expect(root('<html><head><title>t</title></head><p>x</p></html>')).toBe('<div><p>x</></>')
    expect(cleanChapter('').root.children).toEqual([])
  })
  it('every text knows its place, counted with what is not shown', () => {
    const c = clean('ab<script>123</script><p>cd<br>ef</p><svg><text>gh</text><filter><x>45</x></filter></svg>i')
    const texts = n => n.text != null ? [[n.text, n.at]] : n.children.flatMap(texts)
    expect(texts(c.root)).toEqual([['ab', 0], ['cd', 5], ['ef', 7], ['gh', 9], ['i', 13]])
    expect(c.chars).toBe(14)
  })
  it('counts what it left out', () => {
    const c = clean('<img src="http://example.org/a"/><img src="gone.png"/><img src="data:image/png;base64,x"/><link rel="stylesheet" href="gone.css"/><link rel="stylesheet" href="two.xhtml"/><link rel="next" href="http://example.org/"/><audio/><form><input/></form>')
    expect(c.left).toEqual({ ...noLeft(), pictures: { net: 1, gone: 1, here: 1 }, styles: { net: 0, gone: 1, here: 0 }, media: { net: 0, gone: 0, here: 1 }, forms: { net: 0, gone: 0, here: 2 } })
    expect(addLeft(c.left, c.left).pictures).toEqual({ net: 2, gone: 2, here: 2 })
    expect(all(c.root).filter(n => n.tag === 'img').map(n => n.attrs['data-lost'])).toEqual(['net', 'gone', 'here'])
  })
})

describe('drawings', () => {
  const svg = (body, attrs = 'viewBox="0 0 9 9"') => `<svg xmlns="http://www.w3.org/2000/svg" ${attrs}>${body}</svg>`
  const draw = body => { const r = cleanSvg(svg(body)); return r && r.root.children.map(show).join('') }
  it('keeps shapes and looks, from attributes and from a style', () => {
    expect(draw('<path d="M0 0L9,9z" fill="#f00" style="stroke:rgb(1, 2, 3); stroke-width:2;behavior:url(x)"/>')).toBe('<s:path d=M0 0L9,9z fill=#f00 stroke=rgb(1, 2, 3) stroke-width=2></>')
    expect(draw('<LINEARGRADIENT id="g" gradienttransform="rotate(5)"><stop offset="0"/></LINEARGRADIENT><rect fill="url(\'#g\') red"/>')).toBe('<s:linearGradient id=b-1~g gradientTransform=rotate(5)><s:stop offset=0></></><s:rect fill=url(#b-1~g)></>')
    expect(draw('<switch><foreignObject><p>x</p></foreignObject><a href="http://example.org"><text>t</text></a></switch>')).toBe('<s:text>t</>')
    expect(draw('<rect fill="expression(1)" stroke="(1)" transform="url (1)" d="M0;" x="1;2" width="calc(1)" opacity="\\31"/>')).toBe('<s:rect></>')
    expect(show(cleanSvg(svg('', 'id="top" viewBox="0 0 2 1" width="2" x="5" transform="scale(9)"')).root)).toBe('<s:svg id=b-1~top viewBox=0 0 2 1 width=2></>')
  })
  it('a use: only inside the drawing, only of a part without one, never in a circle', () => {
    expect(draw('<rect id="a"/><use href="#a" x="1"/>')).toBe('<s:rect id=b-1~a></><s:use x=1 href=#b-1~a></>')
    for (const no of ['<use href="#gone"/>', '<use/>', '<use href="x.svg#a"/>', '<g id="g"><use href="#g"/></g>', '<use id="u" href="#u"/>']) expect([no, draw(no).includes('use')]).toEqual([no, false])
    expect(draw('<rect id="a"/><g id="b"><use href="#a"/></g><use href="#b"/>').match(/s:use/g)).toHaveLength(1)
    expect(cleanSvg(svg('<use href="#top"/>', 'id="top"')).root.children).toEqual([])
    // the page's ids and another drawing's are never meant
    expect(inside('<p id="a">x</p>' + svg('<use href="#a"/>') + svg('<rect id="a"/>'))).not.toContain('use')
    expect(draw(`<rect id="a"/>${'<use href="#a"/>'.repeat(200)}`).match(/s:use/g)).toHaveLength(200)
    expect(draw(`<rect id="a"/>${'<use href="#a"/>'.repeat(201)}`)).toBe(null)
  })
  it('clips and masks lead no further than they may', () => {
    const ok = draw('<rect id="r"/><clipPath id="c"><use href="#r"/></clipPath><g clip-path="url(#c)"><rect/></g>')
    expect(ok).toContain('<s:g clip-path=url(#b-1~c)>')
    expect(draw('<clipPath id="c"><rect clip-path="url(#c)"/></clipPath>')).not.toContain('url')
    expect(draw('<clipPath id="c"><rect/></clipPath><g id="r" clip-path="url(#c)"/><mask id="m"><use href="#r"/></mask><g mask="url(#m)"/>')).not.toContain('s:use')
    expect(draw('<rect id="r"/><g clip-path="url(#r)" mask="url(#r)" fill="url(#r)" opacity="url(#r)"/><linearGradient href="#r"/><clipPath id="c"/><use href="#c"/>')).toBe('<s:rect id=b-1~r></><s:g></><s:linearGradient></><s:clipPath id=b-1~c></>')
  })
  it('a gradient takes its colours from another over a few steps only', () => {
    const row = n => Array.from({ length: n }, (_, i) => `<linearGradient id="g${i}" href="#g${i + 1}"/>`).join('') + `<linearGradient id="g${n}"/>`
    const hrefs = s => draw(s).match(/href=/g)?.length ?? 0
    expect([hrefs(row(1)), hrefs(row(3)), hrefs(row(100))]).toEqual([1, 3, 3])
    expect(hrefs('<linearGradient id="a" href="#b"/><radialGradient id="b" href="#a"/><linearGradient id="c" href="#c"/>')).toBe(0)
    expect(hrefs('<linearGradient id="a" href="#b"/><linearGradient id="b" href="#gone"/>')).toBe(1)
  })
  it('each part counts as often as it is drawn', () => {
    const shapes = '<rect/>'.repeat(99)
    expect(draw(`<g id="g">${shapes}</g>${'<use href="#g"/>'.repeat(90)}`)).not.toBe(null)
    expect(draw(`<g id="g">${shapes}</g>${'<use href="#g"/>'.repeat(110)}`)).toBe(null) // over 10,000 elements
    expect(draw(`<clipPath id="g">${shapes}</clipPath>${'<g clip-path="url(#g)"/>'.repeat(110)}`)).toBe(null)
    expect(draw(`<text id="g">${'x'.repeat(SVG_LIMITS.chars / 2)}</text><use href="#g"/><use href="#g"/>`)).toBe(null)
    expect(draw(`<path id="g" d="${'1 '.repeat(3e5)}"/>${'<use href="#g"/>'.repeat(4)}`)).toBe(null)
    expect(draw(`<mask id="m"/>${'<g mask="url(#m)"/>'.repeat(201)}`)).toBe(null)
    const c = clean(`a${svg('<text>lost</text>' + '<rect/>'.repeat(SVG_LIMITS.elements))}b`)
    expect(c.root.children.map(show)).toEqual(['a', '<img data-lost=here></>', 'b'])
    expect([c.left.pictures.here, c.chars, c.root.children[2].at]).toEqual([1, 6, 5])
  })
  it('a file that is no drawing, or too large, is not shown', () => {
    for (const no of ['', '<p>x</p>', '<html><svg/></html>', null, svg('x'.repeat(SVG_LIMITS.input)), '<svg>' + '<g/>'.repeat(CHAPTER_LIMITS.elements + 1)]) expect(cleanSvg(no)).toBe(null)
    expect(() => cleanSvg('<svg/>', { check () { throw new Error('time') } })).toThrow('time')
  })
  it('an SVG file stands in the chapter as elements', () => {
    const c = clean('<p>a<img id="i" class="c" src="art.svg" alt="A tree" width="50" style="display:none"/><img src="art.svg"/></p>')
    expect(c.pictures).toEqual(['OPS/art.svg'])
    const more = placeSvg(c, new Map([['OPS/art.svg', { text: '<?xml version="1.0"?>' + svg('<script>x</script><rect id="r" onclick="x"/><use href="#r"/><image href="a.png"/>'), entry }]]))
    expect(more).toEqual(['OPS/a.png'])
    expect(audit(c.root)).toEqual([])
    expect(show(c.root)).toBe('<div><p>a<s:svg viewBox=0 0 9 9 id=b-i width=50 class=b-c role=img aria-label=A tree {display:none}><s:rect id=b-f1~r></><s:use href=#b-f1~r></><s:image @OPS/a.png></></>' +
      '<s:svg viewBox=0 0 9 9><s:rect id=b-f2~r></><s:use href=#b-f2~r></><s:image @OPS/a.png></></></></>')
  })
  it('a file that fails, names itself, or comes too often is "not shown"', () => {
    const put = (body, t) => { const c = clean(body); placeSvg(c, new Map([['OPS/art.svg', { text: t, entry }]])); return c }
    const c = put('<img src="art.svg"/><img src="art.svg"/>', 'no drawing')
    expect(c.root.children.map(show)).toEqual(['<img data-lost=here></>', '<img data-lost=here></>'])
    expect(c.left.pictures.here).toBe(2)
    expect(show(put('<img src="art.svg"/>', svg('<image href="art.svg"/>')).root)).toBe('<div><s:svg viewBox=0 0 9 9><s:image data-lost=here></></></>')
    const many = put('<img src="art.svg"/>'.repeat(20), svg('<rect/>'.repeat(9000)))
    expect(many.root.children.filter(n => n.svg)).toHaveLength(6)
    expect(put('<img src="art.svg"/>'.repeat(20), svg(' '.repeat(1e6))).root.children.filter(n => n.svg).length).toBeLessThan(9)
  })
})

describe('the caps, in bounded time', () => {
  const fast = (what, fn) => it(what, () => { expect(cpuTime(fn)).toBeLessThan(4000) }, 20000)
  const safe = s => { try { return cleanChapter(s, { entry }) } catch (e) { if (!(e instanceof DomError)) throw e; return null } }
  fast('200,000 nested elements', () => { const c = safe('<div>'.repeat(199_000) + 'deep'); expect(text(c.root)).toBe('deep'); pieces(c.root) })
  fast('a million elements', () => { expect(safe('<b/>'.repeat(1e6))).toBe(null) })
  fast('100,000 attributes', () => { expect(all(safe(`<p ${Array.from({ length: 1e5 }, (_, i) => `a${i}="x"`).join(' ')}>x</p>`).root)).toHaveLength(2) })
  fast('attributes of 2 MB', () => {
    const big = 'x'.repeat(2e6)
    const c = safe(`<p title="${big}" class="${big}" id="${big}" style="${big}" epub:type="${big}"><a href="${big}">x</a><img src="${big}" alt="${big}"/></p>`)
    expect(JSON.stringify(c.root).length).toBeLessThan(5000)
    for (const v of ['rgb '.repeat(5e5), '('.repeat(2e6), ' '.repeat(2e6) + 'x', 'url(#' + 'a'.repeat(2e6)]) safe(`<svg><path d="${v}" fill="${v}" transform="${v}" style="fill:${v}"/></svg>`)
  })
  fast('comments, stray ends and signs without end', () => {
    for (const s of ['</x>', '<', '<!---->', 'a<!', '<?x?>', '&', '<!DOCTYPE [']) safe(s.repeat(1e6))
    safe(`<p style="${'/*'.repeat(4000)}">`.repeat(1000))
  })
  fast('entities in entities', () => { expect(text(safe(`<!DOCTYPE x [<!ENTITY l0 "ha">${Array.from({ length: 9 }, (_, i) => `<!ENTITY l${i + 1} "${`&l${i};`.repeat(10)}">`).join('')}]><p>&l9;</p>`).root)).toBe('&l9;') })
  it('a chapter over its size is refused', () => { expect(() => cleanChapter('x'.repeat(CHAPTER_LIMITS.input + 1))).toThrow(DomError) })
})

describe('pieces', () => {
  const caps = { chars: 100, elements: 12, uses: 2 }
  const cut = (body, c = caps) => { const whole = clean(body).root; const list = pieces(whole, c); check(whole, list, c); return list }
  function check (whole, list, c) {
    expect(list.map(text).join('')).toBe(text(whole))
    expect(list.filter(p => text(p).length > c.chars || all(p).length > c.elements)).toEqual([])
    expect(list.flatMap(audit)).toEqual([])
    const ids = l => l.flatMap(all).map(n => n.attrs.id).filter(Boolean)
    expect(ids(list)).toEqual(ids([whole]))
    const ats = list.flatMap(function f (n) { return n.text != null ? [n] : n.children.flatMap(f) })
    const full = text(whole)
    expect(ats.filter(n => full.slice(n.at, n.at + n.text.length) !== n.text)).toEqual([])
  }
  const p = (n, ch = 'x') => `<p>${ch.repeat(n)}</p>`
  it('a small chapter is one piece, the tree itself', () => { const r = clean(p(5)).root; expect(pieces(r)).toEqual([r]); expect(pieces(r)[0]).toBe(r) })
  it('cuts between blocks', () => {
    expect(cut(p(60) + p(60) + p(30)).map(n => n.children.length)).toEqual([1, 2])
    expect(cut(`<section id="s" class="c"><h1 id="h">T</h1>${p(60)}${p(60)}</section>`).map(show)).toEqual([
      `<div><section id=b-s class=b-c><h1 id=b-h>T</><p>${'x'.repeat(60)}</></></>`, `<div data-more=><section class=b-c data-more=><p>${'x'.repeat(60)}</></></>`])
    // opened, but its first block goes to the next piece: it begins there
    expect(cut(`${p(60)}<div id="d">${p(60)}${p(60)}</div>`).map(show)[1]).toContain('<div id=b-d><p>')
    // a line between two blocks is not broken
    expect(cut(`<div>${p(60)}one <i>line of text</i> ${'y'.repeat(60)}${p(60)}</div>`).map(text)[1]).toMatch(/^one line/)
  })
  it('cuts a block larger than a piece at a space, never inside one character', () => {
    const list = cut('<p id="p">' + 'made up words '.repeat(30) + '</p>')
    expect(list.slice(0, -1).every(n => text(n).endsWith(' '))).toBe(true)
    cut(`<p>${'😀'.repeat(120)}</p>`, { ...caps, chars: 99 }).forEach(n => expect(text(n).isWellFormed()).toBe(true))
    cut(`<p>${'<i>abcdefgh</i>'.repeat(50)}</p>`)
    cut(`<p>a${'<br/>'.repeat(50)}b</p>`)
    cut(`${p(95)}<p>${'z'.repeat(250)}</p>`)
  })
  it('a list counts on', () => {
    const starts = s => cut(s).map(n => n.children.at(-1).attrs.start)
    expect(starts(`<ol>${`<li>${'x'.repeat(40)}</li>`.repeat(5)}</ol>`)).toEqual(['1', '3', '5'].map((v, i) => i ? v : undefined))
    expect(starts(`<ol reversed="">${`<li>${'x'.repeat(40)}</li>`.repeat(5)}</ol>`)).toEqual([undefined, '3', '1'])
    expect(starts(`<ol><li>${p(60)}${p(60)}</li><li value="7">${p(60)}${p(60)}</li></ol>`)).toEqual([undefined, '1', '7', '7'])
  })
  it('a drawing is never cut, and uses are counted', () => {
    const one = '<svg><rect id="r"/><use href="#r"/><use href="#r"/></svg>'
    const list = cut(one + one + p(5))
    expect(list.map(n => n.children.length)).toEqual([1, 2])
    expect(pieces(clean('<p>a</p><svg>' + '<rect/>'.repeat(20) + '</svg><p>b</p>').root, caps).map(text).join('')).toBe('ab')
  })
  it('random chapters: nothing lost, nothing doubled, none over its caps', () => {
    let seed = 11
    const rnd = n => (seed = (seed * 48271) % 2147483647) % n
    const make = d => Array.from({ length: 1 + rnd(5) }, () => {
      const t = ['p', 'div', 'i', 'li', 'ol', 'table', 'span', 'section'][rnd(8)]
      return d && rnd(3) ? `<${t} id="n${rnd(1e6)}">${make(d - 1)}</${t}>` : 'abc de '.repeat(rnd(40))
    }).join('')
    for (let i = 0; i < 150; i++) cut(make(4))
  })
  it('a real size: 2 million characters in 40 pieces or so', () => {
    const body = ('<p>' + 'made up words '.repeat(40) + '</p>').repeat(3600)
    const list = cut(body, PIECE)
    expect(list.length).toBeLessThan(40)
    expect(list.length).toBeGreaterThan(33)
  })
})

describe('what a book\'s bytes are', () => {
  const b = (...parts) => Uint8Array.from(parts.flatMap(x => typeof x === 'string' ? [...x].map(c => c.charCodeAt(0)) : x).concat(Array(40).fill(0)))
  it('one of ten types, by the first bytes alone', () => {
    const rows = [
      [pngBytes(), 'image/png'], [b([0xff, 0xd8, 0xff, 0xe0]), 'image/jpeg'], [b('GIF89a'), 'image/gif'], [b('RIFF', [0, 0, 0, 0], 'WEBP'), 'image/webp'],
      [b('wOF2'), 'font/woff2'], [b('wOFF'), 'font/woff'], [b('OTTO'), 'font/otf'], [b([0, 1, 0, 0]), 'font/ttf'], [b('true'), 'font/ttf'], [b('%PDF-1.7'), 'application/pdf'],
      [b('<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>'), null], [b('<?xml version="1.0"?><svg/>'), null], [b([0xef, 0xbb, 0xbf], '<svg/>'), null],
      [b('<!doctype html><script>'), null], [b(' %PDF-'), null], [b('BM'), null], [b('\0\0\x01\0'), null], [b('function'), null], [b(''), null], [new Uint8Array(0), null], [null, null], [new Uint8Array([0x25]), null]
    ]
    for (const [bytes, type] of rows) expect(blobType(bytes)).toBe(type)
  })
  it('a picture\'s size before it is decoded, and none over 40 million pixels', () => {
    const png = (w, h) => { const x = b([0x89], 'PNG\r\n\x1a\n', [0, 0, 0, 13], 'IHDR'); new DataView(x.buffer).setUint32(16, w); new DataView(x.buffer).setUint32(20, h); return x }
    expect(pictureInfo(pngBytes())).toEqual({ type: 'image/png', w: 8, h: 8 })
    expect(pictureInfo(png(PICTURE_PIXELS / 1000, 1000))).toEqual({ type: 'image/png', w: 40000, h: 1000 })
    expect(pictureInfo(png(60000, 60000))).toBe(null)
    expect(pictureInfo(b('<svg/>'))).toBe(null)
    expect(pictureInfo(b([0xff, 0xd8, 0xff, 0xe0, 0xff, 0xff]))).toEqual({ type: 'image/jpeg', more: true })
    expect(pictureInfo(b([0xff, 0xd8, 0xff, 0xe0, 0xff, 0xff]), true)).toBe(null)
  })
})
