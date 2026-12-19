import { describe, it, expect } from 'vitest'
import { parseDocument, selectAll, compileSelector, textOf, decodeEntities, elements, DomError, DOM_LIMITS } from '../js/source-dom.js'

const html = `<!DOCTYPE html><html><head><title>A &amp; B</title><script>var x = "<p>not a tag</p>"</script><style>p{}</style></head>
<body><!-- a comment <p> -->
<ul id="list" class="results big">
  <li class="row" data-id="1"><a href="/d/1" title='one'>First &lt;film&gt;</a><span class=size>1.4 GB</span>
  <li class="row odd" data-id="2"><a href=/d/2>Second</a><img src="/i/2.png"><span class="size">700 MiB</span>
  <li class="row" data-id="3" lang="en-GB"><a href="/d/3">Third&nbsp;&#169;&#x41;&bogus;</a>
</ul>
<p>one<p>two<div>three</div>
<table><tr><td>a<td>b<tr><td>c</table>
<select><option>x<option>y</select>
<dl><dt>t<dd>d</dl>
</body></html>`

describe('source-dom: reading HTML', () => {
  const doc = parseDocument(html)
  it('builds a tree with implied end tags, void elements and raw text', () => {
    const lis = selectAll(doc, 'li')
    expect(lis).toHaveLength(3)
    expect(lis.map(li => li.attrs['data-id'])).toEqual(['1', '2', '3'])
    expect(elements(lis[1]).map(e => e.tag)).toEqual(['a', 'img', 'span'])
    expect(selectAll(doc, 'p').map(p => textOf(p))).toEqual(['one', 'two'])
    expect(selectAll(doc, 'td').map(x => textOf(x))).toEqual(['a', 'b', 'c'])
    expect(selectAll(doc, 'tr')).toHaveLength(2)
    expect(selectAll(doc, 'option').map(x => textOf(x))).toEqual(['x', 'y'])
    expect(selectAll(doc, 'dd').map(x => textOf(x))).toEqual(['d'])
    expect(textOf(selectAll(doc, 'title')[0])).toBe('A & B')
    expect(textOf(selectAll(doc, 'head')[0])).toBe('A & B') // script and style hold no text
    expect(selectAll(doc, 'script')[0].children).toEqual([])
  })
  it('decodes character references', () => {
    expect(textOf(selectAll(doc, 'a')[0])).toBe('First <film>')
    expect(textOf(selectAll(doc, 'a')[2])).toBe('Third\u00a0©A&bogus;')
    expect(decodeEntities('&#0;&#xD800;&amp', false)).toBe('\ufffd\ufffd&')
    expect(decodeEntities('&nbsp;&amp;', true)).toBe('&nbsp;&')
    expect(decodeEntities('plain')).toBe('plain')
  })
  it('reads attributes in every quoting', () => {
    const a = selectAll(doc, 'a')
    expect(a[0].attrs).toEqual({ href: '/d/1', title: 'one' })
    expect(a[1].attrs.href).toBe('/d/2')
    const odd = parseDocument('<input disabled value = "x" / ><b x=1 x=2 / a>t</b><i =x>')
    expect(selectAll(odd, 'input')[0].attrs).toEqual({ disabled: '', value: 'x' })
    expect(selectAll(odd, 'b')[0].attrs).toEqual({ x: '1', a: '' })
  })
  it('copes with broken markup', () => {
    const d = parseDocument('a < b <3 </> </div> <p>x</p><!doctype><?php ?><b>bold<i>both</b>end</i><x-y z="unterminated')
    expect(textOf(d)).toContain('a < b <3')
    expect(textOf(selectAll(d, 'b')[0])).toBe('boldboth')
    expect(selectAll(d, 'x-y')).toHaveLength(1)
    expect(textOf(parseDocument('<!-- never closed'))).toBe('')
    expect(textOf(parseDocument('<script>never closed'))).toBe('')
    expect(textOf(parseDocument('<textarea>a &amp; b'))).toBe('a & b')
  })
  it('keeps to its limits', () => {
    expect(() => parseDocument(5)).toThrow(DomError)
    expect(() => parseDocument('x'.repeat(DOM_LIMITS.input + 1))).toThrow('larger than')
    expect(() => parseDocument('<b>'.repeat(DOM_LIMITS.elements + 1))).toThrow('more than')
    const deep = parseDocument('<div>'.repeat(DOM_LIMITS.depth + 50) + 'deep')
    expect(selectAll(deep, 'div')).toHaveLength(DOM_LIMITS.depth + 50)
    expect(textOf(deep)).toBe('deep')
    expect(textOf(parseDocument('<p>' + 'x'.repeat(50) + '</p>'), 10)).toBe('x'.repeat(10))
    let checks = 0
    parseDocument('<b></b>'.repeat(1000), 'html', () => { checks++ })
    expect(checks).toBeGreaterThan(2)
    expect(() => parseDocument('<b></b>'.repeat(1000), 'html', () => { throw new Error('time') })).toThrow('time')
  })
})

describe('source-dom: reading XML', () => {
  const rss = `<?xml version="1.0"?><rss xmlns:media="x"><channel><item><title>One</title><media:title>M1</media:title><link>https://a.org/1.torrent</link><Guid isPermaLink="false">g1</Guid><description><![CDATA[<b>bold</b> & raw]]></description></item>
<item><title>Two &amp; more</title><link>https://a.org/2.torrent</link><enclosure url="https://a.org/2.t" length="5"/></item></channel></rss>`
  const doc = parseDocument(rss, 'xml')
  it('keeps names as written, CDATA as text, self-closing tags', () => {
    const items = selectAll(doc, 'item')
    expect(items).toHaveLength(2)
    expect(textOf(selectAll(items[0], 'media\\:title')[0])).toBe('M1')
    expect(textOf(selectAll(items[0], 'description')[0])).toBe('<b>bold</b> & raw')
    expect(textOf(selectAll(items[1], 'title')[0])).toBe('Two & more')
    expect(selectAll(items[1], 'enclosure')[0].attrs.url).toBe('https://a.org/2.t')
    expect(selectAll(doc, 'guid')).toHaveLength(0) // case matters in XML
    expect(selectAll(doc, 'Guid[isPermaLink=false]')).toHaveLength(1) // and attribute names too, as written
    expect(selectAll(doc, 'Guid[ispermalink=false]')).toHaveLength(0)
  })
})

describe('source-dom: selectors', () => {
  const doc = parseDocument(html)
  const n = s => selectAll(doc, s).length
  it('supports the documented selector forms', () => {
    expect(n('*')).toBeGreaterThan(20)
    expect(n('#list')).toBe(1)
    expect(n('.row')).toBe(3)
    expect(n('ul.results.big')).toBe(1)
    expect(n('li.odd')).toBe(1)
    expect(n('[data-id]')).toBe(3)
    expect(n('[data-id="2"]')).toBe(1)
    expect(n("[data-id='2']")).toBe(1)
    expect(n('[class~=odd]')).toBe(1)
    expect(n('a[href^="/d/"]')).toBe(3)
    expect(n('img[src$=".png"]')).toBe(1)
    expect(n('a[title*=n]')).toBe(1)
    expect(n('[lang|=en]')).toBe(1)
    expect(n('[title=ONE i]')).toBe(1)
    expect(n('[href^=""]')).toBe(0)
    expect(n('ul > li > a')).toBe(3)
    expect(n('body > li')).toBe(0)
    expect(n('ul a')).toBe(3)
    expect(n('li + li')).toBe(2)
    expect(n('a ~ span')).toBe(2)
    expect(n('a ~ b')).toBe(0)
    expect(n('li:first-child')).toBe(1)
    expect(n('li:last-child a')).toBe(1)
    expect(n('li:nth-child(2)')).toBe(1)
    expect(n('li:nth-child(odd)')).toBe(2)
    expect(n('li:nth-child(even)')).toBe(1)
    expect(n('li:nth-child(2n+1)')).toBe(2)
    expect(n('li:nth-child(-n+2)')).toBe(2)
    expect(n('li:nth-child(n)')).toBe(3)
    expect(n('span:nth-of-type(1)')).toBe(2)
    expect(n('li:not(.odd)')).toBe(2)
    expect(n('a, img')).toBe(4)
    expect(selectAll(doc, 'li', { max: 2 })).toHaveLength(2)
    const ul = selectAll(doc, 'ul')[0]
    expect(selectAll(ul, ':scope > li')).toHaveLength(3)
    expect(selectAll(ul, 'ul li')).toHaveLength(3) // ancestors above the root count, as in the DOM
  })
  it('refuses what it does not support, with the reason', () => {
    for (const [s, why] of [['', 'some text'], ['a'.repeat(201), 'longer'], ['a:hover', ':hover'], ['a:has(b)', ':has'], ['a:not(b c)', 'simple'], ['[x', 'never closed'], ['[x="y]', 'quote'], ['a:nth-child(foo)', 'An+B'], ['a !', 'not a supported'], ['a,', 'part is empty'], ['a:nth-child(2', 'never closed'], ['.', 'name was expected']]) {
      expect(() => compileSelector(s)).toThrow(why)
    }
    expect(() => compileSelector(7)).toThrow(DomError)
  })
  it('calls the clock while it walks', () => {
    const big = parseDocument('<b></b>'.repeat(3000))
    let calls = 0
    selectAll(big, 'i', { check: () => { calls++ } })
    expect(calls).toBeGreaterThan(5)
  })
})

// Security review #1: descendant and sibling combinators retried every ancestor or sibling, with no memo,
// so a short selector against a small page ran for minutes and the caller's clock never fired.
describe('source-dom: matching stays linear in the size of the page', () => {
  const ms = fn => { const a = performance.now(); const r = fn(); return { r, t: performance.now() - a } }
  it('"b a a a a a a" against 256 nested <a> (was 3 s for 4 parts, minutes for 5)', () => {
    const doc = parseDocument('<a>'.repeat(256) + 'x', 'html')
    const { r, t } = ms(() => selectAll(doc, 'b a a a a a a').length)
    expect(r).toBe(0)
    expect(t).toBeLessThan(500)
    expect(selectAll(doc, 'a a a').length).toBe(254)
  })
  it('"b ~ a ~ a" and "a ~ a ~ a" over 3000 siblings (did not finish)', () => {
    const doc = parseDocument('<a></a>'.repeat(3000), 'html')
    expect(ms(() => selectAll(doc, 'b ~ a ~ a').length)).toMatchObject({ r: 0 })
    const { r, t } = ms(() => selectAll(doc, 'a ~ a ~ a').length)
    expect(r).toBe(2998)
    expect(t).toBeLessThan(500)
    expect(ms(() => selectAll(doc, 'a:nth-child(2n)').length).t).toBeLessThan(500)
  })
  it('the caller\'s clock is consulted inside matching, and a selector has at most 8 parts', () => {
    const doc = parseDocument('<a>'.repeat(256), 'html')
    let calls = 0
    selectAll(doc, 'a', { check: () => calls++ })
    const walkOnly = calls; calls = 0
    selectAll(doc, 'b a a a', { check: () => calls++ })
    expect(calls).toBeGreaterThan(walkOnly) // matching work counts too, not only the elements walked
    expect(() => compileSelector('a b c d e f g h')).not.toThrow()
    expect(() => compileSelector('a b c d e f g h i')).toThrow('at most 8')
  })
  it('same answers as before for ordinary selectors', () => {
    const doc = parseDocument('<div><p class=x>1</p><span>s</span><p>2</p><p>3</p></div><div><p>4</p></div>', 'html')
    const t = s => selectAll(doc, s).map(n => textOf(n))
    expect(t('div p')).toEqual(['1', '2', '3', '4'])
    expect(t('.x ~ p')).toEqual(['2', '3'])
    expect(t('.x + span')).toEqual(['s'])
    expect(t('span + p')).toEqual(['2'])
    expect(t('div > p:last-child')).toEqual(['3', '4'])
    expect(t('p:nth-of-type(2)')).toEqual(['2'])
    expect(t('div:first-child p:first-child')).toEqual(['1'])
  })
})

describe('source-dom: raw-text elements cost what they hold', () => {
  it('3000 <title> elements in a 1.5 MB page parse in well under a second (the page was lower-cased for each)', () => {
    const page = ('<title>t</title>' + 'x'.repeat(480)).repeat(3000)
    const a = performance.now()
    const doc = parseDocument(page, 'html')
    expect(performance.now() - a).toBeLessThan(400)
    expect(selectAll(doc, 'title').length).toBe(3000)
    expect(textOf(parseDocument('<TITLE>a</Title>b<script>x</SCRIPT>c', 'html'))).toBe('abc')
  })
})

// CodeRabbit on 572b795
describe('source-dom: names and raw text', () => {
  it('a raw-text element ends only at its own end tag, not at a longer name', () => {
    const doc = parseDocument('<script>var a = "</scriptfoo><a class=row>x</a>"</script><a class=row>real</a>', 'html')
    expect(selectAll(doc, 'a.row').map(n => textOf(n))).toEqual(['real'])
    const t = parseDocument('<title>A </titles> B</title><p>p</p>', 'html')
    expect(textOf(selectAll(t, 'title')[0])).toBe('A </titles> B')
    expect(selectAll(parseDocument('<script>x</script >y', 'html'), 'script').length).toBe(1)
  })
  it('XML keeps the text of elements named like HTML raw-text tags', () => {
    const doc = parseDocument('<root><script>Transcript</script><style>s</style></root>', 'xml')
    expect(textOf(selectAll(doc, 'root')[0])).toBe('Transcripts')
  })
  it('XML attribute names keep their case; HTML ones do not', () => {
    const doc = parseDocument('<items><item ID="one" id="two"/></items>', 'xml')
    expect(selectAll(doc, 'item[id=two]').length).toBe(1)
    expect(selectAll(doc, 'item[ID=one]').length).toBe(1)
    expect(selectAll(doc, 'item[id=one]').length).toBe(0)
    expect(selectAll(doc, 'item[ID=ONE i]').length).toBe(1)
    expect(selectAll(parseDocument('<a DATA-X="v">t</a>', 'html'), '[Data-X=v]').length).toBe(1)
  })
})
