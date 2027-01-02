import { describe, it, expect, vi } from 'vitest'
import { createStyles, readSheet, sheetsIn, isSound, CSS_LIMITS, FONT_LIMITS, OWN_SHEET, KEPT, READABLE } from '../js/bookcss.js'
import { cleanParsed, CHAPTER_LIMITS } from '../js/bookclean.js'
import { parseDocument } from '../js/source-dom.js'
import { hostileSheets } from './hostilebook.js'

const FAR = 'http://127.0.0.1:9'
const BODY = '<div id="top"><h1>A</h1><p class="a">b<span class="c">c</span></p><p>d</p><table><tr><td>e</td><th>f</th></tr></table><ul><li>g</li></ul><div class="in"><img class="i" src="p.png"/><a href="#top">h</a></div><section epub:type="sidebar"><p class="x1">i</p></section></div>'
/** A chapter with these sheets -> what is written. files: of the book, beside. */
async function write (css, { body = BODY, head = '<link rel="stylesheet" href="book.css"/>', files = {}, bodyAttrs = '', names = ['f.ttf', 'g.otf'] } = {}) {
  const all = { 'book.css': css, ...files }
  const book = {
    fonts: names,
    size: n => all[n]?.length ?? 0,
    text: vi.fn(async n => all[n]),
    find: (_, ref) => ref in all || names.includes(ref) || ref === 'p.png' ? { name: ref } : null
  }
  const doc = parseDocument(`<html><head>${head}</head><body ${bodyAttrs}>${body}</body></html>`, 'xhtml', undefined, CHAPTER_LIMITS)
  const mine = await createStyles(book).of(doc, 'one.xhtml')
  const { root } = cleanParsed(doc, { entry: r => r, inline: mine.inline })
  return { ...mine.sheet(root), root, book }
}
const text = async (css, o) => { const s = await write(css, o); return [s.layout, s.colors, s.fonts].filter(Boolean).join('\n') }
const one = async decl => (await text(`p{${decl}}`)).replace(/#own p\{|\}/g, '')

describe('every way out of a style sheet', () => {
  // in front of each row and behind it stands a rule that must survive, unless the row swallows what follows
  for (const [name, css] of Object.entries(hostileSheets(FAR))) {
    it(`${name}: not written`, async () => {
      const s = await write(css, { names: ['f.ttf'] })
      const all = [s.layout, s.colors, s.fonts].join('\n') + JSON.stringify(s.faces)
      expect(all).not.toMatch(/127\.0\.0\.1|url|import|http|data:|\\|<|fixed|absolute|sticky|animation|transition|filter|writing|image|cursor|expression|important|--x|attr|element\(|:has|:is|page\{/i)
      expect(s.faces).toEqual([])
      for (const t of [s.layout, s.colors, s.fonts]) expect(isSound(t)).toBe(true)
    })
  }
  it('the same in a style attribute', async () => {
    for (const css of ['background:url(x)', 'position:fixed', 'color:red;background:u\\72l(x)', '}*{color:red', 'width:expression(alert(1))']) {
      const s = await write('', { body: `<p style="${css}">a</p>` })
      expect(s.layout + s.fonts).toBe('')
      expect(s.colors).not.toMatch(/url|\*/)
    }
  })
  it('a name in a book cannot be one of Mote\'s', async () => {
    const s = await text('.box,.m-body,#own,.page,.flow,.m-1{display:none}', { body: '<p class="box m-body page flow m-1" id="own">a</p>' })
    expect(s).toBe('#own .b-box,#own .b-m-body,#own #b-own,#own .b-page,#own .b-flow,#own .b-m-1{display:none}')
  })
  it('no output line is one of the input\'s: each is made of known words, numbers, colors and prefixed names', async () => {
    const css = Object.values(hostileSheets(FAR)).join('\n}\n') + 'p{ COLOR : Navy ; MARGIN:1EM 2em  3px 4PT}'
    const s = await text(css)
    for (const line of s.split('\n')) { expect(css).not.toContain(line); expect(line).toMatch(/^(?:@media [(): a-z0-9,-]+\{)?#own[^{}]*\{[^{}]+\}\}?$/) }
  })
})

describe('the last look at a sheet', () => {
  it('lets through what is written here', async () => {
    expect(isSound(await text('div:first-child>p{content:"a (b"}p::before{content:"see(";margin:1rem}td:nth-child(2n+1){width:30vw}@media (min-width:9px){p{float:left;width:50%}}'))).toBe(true)
    expect(isSound('')).toBe(true)
  })
  it('and nothing that could ask, end early or call', () => {
    for (const no of ['p{background:url(x)}', 'p{background:URL("x")}', 'p{a:image-set("x")}', '@import "x";', '@font-face{}', 'p{}</style>', 'p{a:\\75}', 'p{a:b/*}', 'p{color:red!important}', 'p{a:attr(x)}', 'p{a:"}url(x)'] ) expect([no, isSound(no)]).toEqual([no, false])
  })
  it('Mote\'s own part has no address and no mark of an end', () => { expect(OWN_SHEET).not.toMatch(/url|@import|</) })
})

describe('what a rule becomes', () => {
  it('about 70 properties and more by side', () => {
    expect(KEPT.length).toBeGreaterThan(70)
    for (const no of ['position-anchor', 'z-index', 'overflow', 'opacity', 'visibility', 'transform', 'filter', 'animation', 'writing-mode', 'columns', 'cursor', 'min-width', 'max-height', 'clip-path', 'background-image', 'list-style-image', 'box-shadow', '--x', 'constructor', '__proto__']) expect(KEPT).not.toContain(no)
  })
  it('verse, tables and a textbook\'s boxes survive', async () => {
    expect(await one('margin:1em 0 .5em 2em;text-indent:-2em;text-align:right;font-style:italic')).toBe('margin-top:1em;margin-right:0;margin-bottom:0.5em;margin-left:2em;text-indent:-2em;text-align:right;font-style:italic')
    expect(await one('border:1px solid;border-collapse:collapse;padding:4px')).toBe('border-top-width:1px;border-top-style:solid;border-right-width:1px;border-right-style:solid;border-bottom-width:1px;border-bottom-style:solid;border-left-width:1px;border-left-style:solid;border-collapse:collapse;padding-top:4px;padding-right:4px;padding-bottom:4px;padding-left:4px')
    expect(await one('border-left:thick double #333;border-top-style:none;border-width:2px 0')).toContain('border-left-width:5px;border-left-style:double;border-top-style:none;border-top-width:2px')
    expect(await one('font:italic small-caps bold 12pt/1.5 "X", serif')).toContain('font-style:normal;font-weight:400;font-variant-caps:normal;font-style:italic;font-variant-caps:small-caps;font-weight:bold;line-height:1.5')
    expect(await one('list-style:square inside;white-space:pre;text-decoration:underline dotted;vertical-align:15%;widows:3;color:inherit')).toBe('list-style-type:square;list-style-position:inside;white-space:pre-wrap;text-decoration-line:underline;vertical-align:15%;widows:3\ncolor:inherit')
    expect(await one('-webkit-hyphens:none;letter-spacing:normal;word-spacing:.2em;border-radius:50%;background:none')).toBe('hyphens:none;letter-spacing:var(--track,normal);word-spacing:0.2em;border-radius:50%\nbackground-color:transparent')
  })
  it('sizes follow the size the reader chose, and stay within reach of it', async () => {
    expect([await one('font-size:12pt'), await one('font-size:1.5rem'), await one('font-size:x-large')]).toEqual(['font-size:calc(var(--size)*1)', 'font-size:calc(var(--size)*1.5)', 'font-size:calc(var(--size)*1.5)'])
    expect([await one('font-size:80%'), await one('font-size:1.5em'), await one('font-size:100%'), await one('font-size:smaller')]).toEqual(['font-size:max(0.8em,calc(var(--size)*.6))', 'font-size:min(1.5em,calc(var(--size)*5))', 'font-size:1em', 'font-size:max(0.83em,calc(var(--size)*.6))'])
    expect([await one('font-size:1px'), await one('font-size:900em'), await one('font-size:0')]).toEqual(['font-size:calc(var(--size)*0.6)', 'font-size:min(5em,calc(var(--size)*5))', ''])
    expect([await one('line-height:24px'), await one('line-height:0.1'), await one('line-height:150%'), await one('line-height:normal')]).toEqual(['line-height:1.5', 'line-height:1', 'line-height:1.5', 'line-height:var(--lead)'])
  })
  it('lengths are held to the page: nothing is pushed off it, squeezed to nothing or cut', async () => {
    expect([await one('margin-left:-9999px'), await one('text-indent:-9999px'), await one('margin-top:-5em'), await one('padding-left:15em'), await one('margin-top:50000px'), await one('margin-bottom:80%')])
      .toEqual(['', 'text-indent:-80px', 'margin-top:-1em', 'padding-left:min(10em,25%)', 'margin-top:200px', 'margin-bottom:min(50%,200px)'])
    expect([await one('width:0'), await one('width:1px'), await one('max-width:1px'), await one('height:0;overflow:hidden'), await one('max-width:900px'), await one('max-width:none')])
      .toEqual(['', '--iw:1px', '', '', 'max-width:min(900px,100%)', 'max-width:100%'])
    expect([await one('position:relative;top:-.3em;left:900em'), await one('position:fixed'), await one('position:absolute;top:0')]).toEqual(['position:relative;top:-0.3em;left:1em', '', 'top:0'])
  })
  it('a height is a picture\'s alone; a width by it keeps the shape', async () => {
    expect([await one('height:3em'), await one('height:100%;width:auto'), await one('width:50%;height:auto'), await one('width:auto')]).toEqual(['--ih:3em;--iw:auto', 'width:auto;--ih:calc(var(--high)*1)', 'width:50%;--ih:auto', 'width:var(--w,auto)'])
    expect(await one('height:50vh;width:40vw')).toBe('width:calc(var(--width)*0.4);--ih:calc(var(--high)*0.5)')
  })
  it('a box beside the words needs a wide window; a large first letter does not', async () => {
    expect(await text('.a{float:right;width:40%;margin-left:1em}')).toBe('#own .b-a{margin-left:1em}\n@media (min-width:600px){#own .b-a{float:right;width:40%}}')
    expect(await text('p:first-letter{float:left;font-size:3em;line-height:.8}')).toBe('#own p::first-letter{font-size:min(3em,calc(var(--size)*5));line-height:0.8;float:left}')
    expect(await one('float:none')).toBe('float:none')
  })
  it('even edges stay the reader\'s switch, a page break a new column', async () => {
    expect(await one('text-align:justify;page-break-before:always;break-inside:avoid;page-break-after:avoid')).toBe('text-align:var(--just,start);break-before:column;break-inside:avoid;break-after:avoid')
  })
  it('words a book adds: short and only before and after', async () => {
    expect(await text('p.a::before{content:"\u2014 " "x"}p:after{content:none}p{content:"no"}')).toBe('#own p.b-a::before{content:"\u2014 x"}\n#own p::after{content:none}')
    for (const no of ['attr(title)', 'counter(x)', 'url(x)', '"\\201c"', '"<"', `"${'x'.repeat(51)}"`]) expect(await text(`p:before{content:${no}}`)).toBe('')
  })
  it('a declaration is understood whole or left out', async () => {
    for (const no of ['margin:1em foo', 'margin:1em 2em 3em 4em 5em', 'margin:calc(1em + 2px)', 'padding:1em!x', 'font:12pt', 'font:caption', 'font:12pt url(x)', 'border:1px solid solid', 'border:1px 2px', 'display:flex', 'display:grid', 'white-space:nowrap', 'widows:2.5', 'width:1quux', 'font-size:1e9em', 'font-family:,', 'color:var(--x)', 'margin:', 'x:y', 'font-weight:450', 'list-style:url(x)', 'text-align:left right', 'border-spacing:-4px;x', `font-family:${'x,'.repeat(300)}x`]) expect([no, await one(no)]).toEqual([no, no.startsWith('border-spacing') ? 'border-spacing:0px' : ''])
  })
  it('`!important` is not carried', async () => { expect(await one('text-align:center ! important')).toBe('text-align:center') })
})

describe('colors', () => {
  it('stand apart, as light paper alone takes them, and only where words stay readable', async () => {
    const s = await write('p{color:#123;background:#eef3e6;font-style:italic}td{border:1px solid rgb(10% 20% 30%)}')
    expect([s.layout.includes('#1'), s.colors]).toEqual([false, '#own p{color:#112233;background-color:#eef3e6}\n#own td{border-top-color:#1a334d;border-right-color:#1a334d;border-bottom-color:#1a334d;border-left-color:#1a334d}'])
    expect(READABLE).toEqual({ words: 0.163, ground: 0.6 })
    // white on dark: neither, so Mote's words stand on Mote's paper
    for (const no of ['color:white', 'background:black', 'background-color:#1f4e79', 'color:#ccc', 'color:rgba(0,0,0,.1)', 'color:#12', 'color:#12345', 'color:notacolor', 'color:rgb(1,2)', 'color:rgb(a,b,c)', 'background:linear-gradient(red,blue)']) expect([no, await one(no)]).toEqual([no, ''])
    expect([await one('color:hsl(0,100%,20%)'), await one('color:hsla(-240deg 100% 20% / 1)'), await one('background:hsl(60 100% 90%)'), await one('color:#000f'), await one('border-color:red;color:NAVY')]).toEqual(['color:#660000', 'color:#006600', 'background-color:#ffffcc', 'color:#000000', 'border-top-color:#ff0000;border-right-color:#ff0000;border-bottom-color:#ff0000;border-left-color:#ff0000;color:#000080'])
  })
})

describe('selectors', () => {
  const sel = async (s, o) => (await text(`${s}{float:none}`, o)).replace(/\{[^]*$/, '')
  it('stand under the book\'s box, with the book\'s names prefixed', async () => {
    expect(await sel('p.a, #top > h1 , div.in a:link, td:nth-child( odd ), h1+p, *')).toBe('#own p.b-a,#own #b-top>h1,#own div.b-in:where(:not(.m-body,.box)) a[role=link],#own td:nth-child(odd),#own h1+p,#own *:where(:not(.m-body,.box))')
    expect(await sel('[epub|type~="sidebar"] p')).toBe('#own [data-type~="sidebar"]:where(:not(.m-body,.box)) p')
    expect(await sel('div > table')).toBe('#own div:where(:not(.m-body,.box))>.box>table')
    expect(await sel(':first-child')).toBe('#own :first-child:where(:not(.m-body,.box))')
    expect(await text('::before{content:"a"}')).toBe('#own *:where(:not(.m-body,.box))::before{content:"a"}')
  })
  it('`html` and `body` are the chapter\'s box, and take only what its words inherit', async () => {
    const o = { bodyAttrs: 'class="ch" style="text-align:center;margin:3em"' }
    expect(await text('body{margin:5em;font-size:5px;line-height:9;text-align:right;display:none}html{text-indent:1em}html body.ch p{float:none}:root>body>div{float:none}', o))
      .toBe('#own .m-body{text-align:right}\n#own .m-body{text-indent:1em}\n#own .m-body.b-ch p{float:none}\n#own .m-body>div:where(:not(.m-body,.box)){float:none}\n#own#own .m-0{text-align:center}')
  })
  it('what is not known, or meets nothing in the chapter, is not written', async () => {
    for (const no of ['p:has(span)', 'p:is(.a)', 'p:not(.a)', 'h1~p', 'p:hover', 'p::selection', 'p::marker', 'p[title]', 'p[class="a"]', '.a\\:b', 'p >', '> p', 'p||p', 'svg|p', 'p:nth-child(1000000n)', 'p:nth-child(2n+1 of .a)', 'p::before span', 'html+p', 'p:first-child(2)', ':root(1)', '.nowhere', '#nowhere p', 'nowhere', '&', 'p:before(1)', '']) expect([no, await sel(no)]).toEqual([no, ''])
  })
})

describe('sheets', () => {
  it('in their order: linked, in the page, by their media, and no other', async () => {
    const head = '<link rel="stylesheet" href="book.css"/><style>p{float:none}</style><style media="print">p{clear:both}</style><link rel="alternate stylesheet" href="b.css"/><link rel="stylesheet" type="text/less" href="b.css"/><link rel="icon" href="b.css"/><link rel="stylesheet" href="gone.css"/><link rel="stylesheet" media="screen and (min-width:20em)" href="c.css"/><meta/>'
    const s = await write('p{clear:left}', { head, files: { 'b.css': 'p{clear:both}', 'c.css': 'p{clear:right}' } })
    expect(s.layout).toBe('#own p{clear:left}\n#own p{float:none}\n@media (min-width:20em){#own p{clear:right}}')
    expect(s.book.text.mock.calls.map(c => c[0])).toEqual(['book.css', 'c.css'])
    expect(sheetsIn(parseDocument('<p><style>a</style></p>', 'xhtml'))).toEqual([{ text: 'a', media: '' }])
  })
  it('conditions are written anew or decided here', async () => {
    const m = async q => (await text(`@media ${q}{p{float:none}}`)).replace('#own p{float:none}', 'X')
    expect([await m('screen'), await m('all and (max-width: 30.50em) and (orientation:portrait)'), await m('print, (min-height:9px)'), await m('not print'), await m('only screen and (min-width:1px)')]).toEqual(['X', '@media (max-width:30.5em) and (orientation:portrait){X}', '@media (min-height:9px){X}', 'X', '@media (min-width:1px){X}'])
    for (const no of ['print', 'amzn-kf8', 'not screen', '(color)', '(min-width:calc(1px))', 'screen and', '(prefers-color-scheme:dark)', 'not print and (min-width:1px)', '?', '(min-width:1px) or (min-width:2px)']) expect([no, await m(no)]).toEqual([no, ''])
    const sup = async q => !!await text(`@supports ${q}{p{float:none}}`)
    expect([await sup('(float:left)'), await sup('(float:left) and (color:black)'), await sup('not (display:grid)'), await sup('(display:grid)'), await sup('not (float:left)'), await sup('selector(a)')]).toEqual([true, true, true, false, false, false])
    expect(await text('@media screen{@media (min-width:1px){@supports (float:left){@media (max-width:9px){@media screen{p{float:none}}p{clear:both}}}}}')).toBe('@media (min-width:1px){@media (max-width:9px){#own p{clear:both}}}')
  })
  it('comments, a string that never ends and stray signs spoil only their own rule', async () => {
    expect(await text('<!-- /* p{} */ p{/*;*/float:none} --> } } td{content:"abc\n;clear:both} h1{clear:left} /* never closed')).toBe('#own p{float:none}\n#own td{clear:both}\n#own h1{clear:left}')
    expect(await text('p{float:none;span{clear:both}}h1{clear:left}p{clear')).toBe('#own p{float:none}\n#own h1{clear:left}')
  })
  it('a sheet that cannot be read is passed over, a book that is not here yet is not', async () => {
    const book = code => ({ fonts: [], size: () => 1, find: () => ({ name: 'a.css' }), text: async () => { throw Object.assign(new Error(code), { code }) } })
    const doc = parseDocument('<html><head><link rel="stylesheet" href="a.css"/></head><body><p>a</p></body></html>', 'xhtml')
    expect((await createStyles(book('damaged')).of(doc, 'x')).sheet(cleanParsed(doc).root).layout).toBe('')
    await expect(createStyles(book('incomplete')).of(doc, 'x')).rejects.toThrow('incomplete')
  })
  it('chapters share the sheets that were read', async () => {
    const book = { fonts: [], size: () => 1, find: (_, r) => ({ name: r }), text: vi.fn(async () => 'p{float:none}') }
    const styles = createStyles(book)
    const doc = n => parseDocument(`<html><head><link rel="stylesheet" href="${n}"/></head><body><p>a</p></body></html>`, 'xhtml')
    await styles.of(doc('a'), 'x'); await styles.of(doc('a'), 'y')
    expect(book.text).toHaveBeenCalledTimes(1)
    for (let i = 0; i < 9; i++) await styles.of(doc('s' + i), 'x')
    await styles.of(doc('a'), 'x')
    expect(book.text).toHaveBeenCalledTimes(11)
  })
})

describe('letters', () => {
  const FACE = '@font-face{font-family:"My Face";src:local(x),url("f.ttf")format("truetype");font-weight:bold;unicode-range:U+20-7E, u+a0}'
  it('a font in the book gets Mote\'s name, and only when words ask for it', async () => {
    const s = await write(FACE + 'p{font-family:"my  face",Georgia}h1{font-family:Arial}td{font-family:Courier}li{font-family:Garamond}')
    expect(s.faces).toEqual([])
    const t = await write(FACE + 'p{font-family:"My Face",Georgia}h1{font-family:\'my face\',sans-serif}td{font-family:Courier New}li{font-family:Garamond}')
    expect(t.faces).toEqual([{ name: 'f.ttf', family: 'm-f1', weight: 'bold', style: 'normal', range: 'u+20-7e,u+a0' }])
    expect(t.fonts.split('\n').map(l => l.slice(0, 48))).toEqual(['#own p{font-family:"m-f1",var(--face)}', '#own h1{font-family:"m-f1","Segoe UI Variable Te', '#own td{font-family:ui-monospace,Consolas,monosp', '#own li{font-family:var(--face)}'])
    expect(t.layout).toBe('#own td{font-family:ui-monospace,Consolas,monospace}') // a listing stays one with any letters
    expect((await write(FACE)).faces).toEqual([])
  })
  it('only an entry of the book that is a font, never an address', async () => {
    for (const src of ['url(http://127.0.0.1/f.ttf)', 'url(data:font/ttf;base64,AAAA)', 'url(gone.ttf)', 'url(p.png)', 'url(f\\2ettf)', 'local("f.ttf")', '"f.ttf"', 'url(f.ttf', '']) expect([src, (await write(`@font-face{font-family:q;src:${src}}p{font-family:q}`)).faces]).toEqual([src, []])
    expect((await write('@font-face{src:url(f.ttf)}@font-face{font-family:a,b;src:url(f.ttf)}p{font-family:a}')).faces).toEqual([])
    expect((await write('@font-face{font-family:q;src:url(f.ttf);unicode-range:url(x);font-weight:1;font-style:x}p{font-family:q}')).faces).toEqual([{ name: 'f.ttf', family: 'm-f1', weight: 'normal', style: 'normal', range: '' }])
  })
  it(`at most ${FONT_LIMITS.faces} faces`, async () => {
    const s = await write(Array.from({ length: 30 }, (_, i) => `@font-face{font-family:f${i};src:url(f.ttf)}p{font-family:f${i}}`).join(''))
    expect(s.faces).toHaveLength(16)
  })
})

describe('style attributes', () => {
  it('become a class of Mote\'s, the same words one class', async () => {
    const s = await write('', { body: '<p class="a" style="margin-left:3em">a</p><p style="margin-left:3em">b</p><p style="x:y">c</p><p style="color:#111;float:right">d</p>' })
    expect(s.layout).toBe('#own#own .m-0{margin-left:min(3em,25%)}\n@media (min-width:600px){#own#own .m-2{float:right}}')
    expect([s.colors, s.root.children.map(c => c.attrs.class)]).toEqual(['#own#own .m-2{color:#111111}', ['b-a m-0', 'm-0', undefined, 'm-2']])
  })
  it('not without the layer, and none that is very long', async () => {
    const doc = parseDocument('<html><body><p style="margin-left:3em">a</p></body></html>', 'xhtml')
    expect(cleanParsed(doc).root.children[0]).toEqual({ tag: 'p', attrs: {}, children: [{ text: 'a', at: 0 }] })
    expect((await write('', { body: `<p style="float:none;${' '.repeat(CSS_LIMITS.inline)}">a</p>` })).layout).toBe('')
  })
})

describe('sheets made to be slow', () => {
  const timed = async f => { const t = performance.now(); const r = await f(); return [r, performance.now() - t] }
  const BOUND = 2500 // ms, on a busy machine; on an idle one each takes well under 200
  const lines = s => s.layout ? s.layout.split('\n').length : 0
  it('of 100,000 rules 5,000 are looked at', async () => {
    const [s, ms] = await timed(() => write('p{float:none}'.repeat(80_000) + 'h1{float:none}'))
    expect([lines(s), ms < BOUND]).toEqual([CSS_LIMITS.rules, true])
    const [t, ms2] = await timed(() => write('a{}'.repeat(100_000)))
    expect([lines(t), ms2 < BOUND]).toEqual([0, true])
    expect(readSheet('p,'.repeat(200) + 'p{float:none}', 50).rules[0].selectors).toHaveLength(50)
  })
  it('chains of :has() are not written, and cost nothing', async () => {
    const [s, ms] = await timed(() => write(`${':has(* '.repeat(60)}*${')'.repeat(60)}{float:none}`.repeat(1500)))
    expect([lines(s), ms < BOUND]).toEqual([0, true])
  })
  it('a sheet over its size is not read at all; the sheets of a chapter end at theirs', async () => {
    expect(lines(await write('p{float:none}' + ' '.repeat(CSS_LIMITS.sheet)))).toBe(0)
    const files = Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`s${i}`, 'p{float:none}' + ' '.repeat(CSS_LIMITS.sheet - 20)]))
    expect(lines(await write('', { files, head: Object.keys(files).map(n => `<link rel="stylesheet" href="${n}"/>`).join('') }))).toBe(4)
    expect(lines(await write('', { head: '<style>p{float:none}</style>'.repeat(60) }))).toBe(CSS_LIMITS.files)
  })
  it('a selector of 501 characters or 7 parts is not written', async () => {
    expect(lines(await write(`p${'.a'.repeat(249)}{float:none}p${'.a'.repeat(250)}{float:none}`))).toBe(1)
    expect([lines(await write('div div div div div p{float:none}', { body: '<div><p>a</p></div>' })), lines(await write('div div div div div div p{float:none}', { body: '<div><p>a</p></div>' }))]).toEqual([1, 0])
  })
  it('the work of matching is reckoned first: deep chains over many elements are left out, plain rules stay', async () => {
    const deep = '<div>'.repeat(50) + '<p>a</p>'.repeat(5000) + '</div>'.repeat(50)
    const s = await write('div>div div>div div p{float:none}' + 'div div p{clear:both}'.repeat(50) + 'p{clear:left}', { body: deep })
    expect(s.layout).not.toContain('float')
    expect(s.layout.match(/clear:both/g).length).toBeLessThan(5)
    expect(s.layout).toContain('clear:left')
  })
  it('boxes in boxes in boxes: a chapter that is very deep keeps the kinds of boxes it has', async () => {
    const css = 'div{display:inline-block;clear:both}p{float:left;display:block}'
    const at = n => text(css, { body: '<div>'.repeat(n) + '<p>a</p>' + '</div>'.repeat(n) })
    expect(await at(40)).toContain('inline-block')
    expect(await at(70)).toMatch(/^#own div[^{]*\{clear:both\}\n#own p\{display:block\}$/)
  })
  it('room and words that rules add are counted over the whole chapter', async () => {
    const many = '<p>a</p>'.repeat(10_000)
    expect(await text('p{margin-top:150px}', { body: many })).toBe('')
    expect(await text('p{margin-top:1em}', { body: many })).toBe('#own p{margin-top:1em}')
    expect(await text('p{break-before:page}', { body: many })).toBe('')
    expect(await text('p:before{content:"abc"}', { body: many })).toBe('')
    expect(await text('p{float:left}b{float:left}', { body: '<p>a</p>'.repeat(301) + '<b>a</b>'.repeat(300) })).toBe('@media (min-width:600px){#own b{float:left}}')
  })
  it('brackets, quotes and signs without an end are read once', async () => {
    for (const s of ['(', '[', '{', '"', '\'', '\\', '/*', 'p{', '@media screen{', 'url(', '-', ',', ':', '#', 'a b>']) {
      const [, ms] = await timed(() => write(s.repeat(Math.floor(CSS_LIMITS.sheet / s.length))))
      expect([s, ms < BOUND]).toEqual([s, true])
      const [, in2] = await timed(() => write(`p{margin:${s.repeat(400 / s.length)};float:none}${s.repeat(240 / s.length)}{float:none}`.repeat(1000)))
      expect([s, in2 < BOUND]).toEqual([s, true])
    }
  }, 60_000) // thirty passes, each with its own bound: together they take longer than one test has on a slow runner
})
