import { describe, it, expect } from 'vitest'
import { openTextBook, decodeBook, textKind, TEXT_LIMITS } from '../js/booktext.js'
import { countBook, itemDoc, textUnder } from '../js/bookplace.js'
import { cleanParsed } from '../js/bookclean.js'
import { createFinder } from '../js/bookfind.js'
import { BookError } from '../js/bookzip.js'
import { markTexts } from '../js/texts.js'
import { canRead } from '../js/booklines.js'
import { textOrder, mayFile, readsInRow } from '../js/texts.js'
import { cannotRead, aboutRows, reasonOf } from '../js/reading.js'
import { identify } from '../js/naming.js'
import { reader, bytesOf, join } from './bookkit.js'
import { waysOut, hostileChapter } from './hostilebook.js'

const open = (content, kind = 'text', limits) => {
  const r = reader(bytesOf(content))
  return openTextBook(r.read, r.size, { kind, limits })
}
const refused = async (promise, code) => { await expect(promise).rejects.toMatchObject({ code }); await expect(promise).rejects.toBeInstanceOf(BookError) }
const doc = (book, i = 0) => itemDoc(book, book.spine[i])
const paras = async (book, i = 0) => cleanParsed(await doc(book, i)).root.children.filter(c => c.tag === 'p').map(p => p.children.map(c => c.text).join(''))

describe('booktext: which files', () => {
  it('reads .txt, .html and .htm, and nothing else', () => {
    expect([textKind('txt'), textKind('html'), textKind('htm')]).toEqual(['text', 'html', 'html'])
    for (const e of ['epub', 'nfo', 'md', 'log', 'rtf', 'docx', '', 'constructor']) expect(textKind(e)).toBeNull()
  })
})

describe('booktext: encodings', () => {
  const u16 = (s, big) => join([new Uint8Array(big ? [0xfe, 0xff] : [0xff, 0xfe]), new Uint8Array([...s].flatMap(c => big ? [c.charCodeAt(0) >> 8, c.charCodeAt(0) & 255] : [c.charCodeAt(0) & 255, c.charCodeAt(0) >> 8]))])
  it('UTF-8, with or without a mark', () => {
    expect(decodeBook(bytesOf('café “x”'))).toBe('café “x”')
    expect(decodeBook(join([new Uint8Array([0xef, 0xbb, 0xbf]), bytesOf('café')]))).toBe('café')
  })
  it('UTF-16 by its mark, both ways round', () => {
    expect(decodeBook(u16('Grün', false))).toBe('Grün')
    expect(decodeBook(u16('Grün', true))).toBe('Grün')
  })
  it('else Windows-1252: its quotes and its euro', () => {
    expect(decodeBook(new Uint8Array([0x93, 0x63, 0x61, 0x66, 0xe9, 0x94, 0x20, 0x80]))).toBe('“café” €')
  })
  it('one bad byte in otherwise UTF-8 bytes: Windows-1252 for all of it, and no hang', () => {
    expect(decodeBook(new Uint8Array([0xc3, 0xa9, 0xff]))).toBe('Ã©ÿ')
  })
  it('refuses what is no text: zero bytes (UTF-16 without a mark too), control characters, nothing', async () => {
    await refused(open(new Uint8Array([0x50, 0x4b, 3, 4, 0, 0, 0, 0])), 'not-text')
    await refused(open(new Uint8Array([97, 0, 98, 0])), 'not-text')
    await refused(open(new Uint8Array(1000).fill(1)), 'not-text')
    await refused(open(''), 'not-text')
    await refused(open(' \n\n \t\n', 'html'), 'not-text')
  })
  it('a DOS end mark is no reason to refuse', async () => {
    expect((await open('word '.repeat(100) + '\x1a')).spine).toHaveLength(1)
  })
})

describe('booktext: plain text', () => {
  it('makes paragraphs from blank lines, whatever the line ends', async () => {
    const book = await open('One line\r\nand more.\r\n \t\r\nTwo.\r\r\rThree.')
    expect(await paras(book)).toEqual(['One line\nand more.', 'Two.', 'Three.'])
    expect(book.format).toBe('plain text')
    expect(book.spine).toMatchObject([{ linear: true, there: true, type: 'application/xhtml+xml' }])
  })
  it('shows markup in a text as text, never as elements', async () => {
    const book = await open('<script>alert(1)</script> & <img src=http://example.invalid/x>')
    const { root, left, pictures } = cleanParsed(await doc(book))
    expect(root.children.map(c => c.tag)).toEqual(['p'])
    expect(root.children[0].children[0].text).toBe('<script>alert(1)</script> & <img src=http://example.invalid/x>')
    expect([pictures, left.programs.here + left.programs.net]).toEqual([[], 0])
  })
  it('counts as written here: a change moves stored places', async () => {
    const got = await countBook(await open('Ab & <c>\n\n\nDe\nfg\n'), {})
    expect(got.s).toEqual(['Ab & <c>\nDe\nfg'.length])
    expect(got.n).toBe(14)
  })
  it('cuts a very long paragraph at a space, losing nothing', async () => {
    const line = 'abcde '.repeat(40)
    const got = await paras(await open(line, 'text', { paragraph: 20 }))
    expect(got.every(p => p.length <= 20 && p.endsWith(' '))).toBe(true)
    expect(got.join('')).toBe(line)
    const solid = await paras(await open('x'.repeat(9) + '😀'.repeat(9), 'text', { paragraph: 10 }))
    expect(solid.join('')).toBe('x'.repeat(9) + '😀'.repeat(9))
    expect(solid.every(p => !/[\ud800-\udbff]$/.test(p))).toBe(true)
  })
  it('splits into parts of whole paragraphs', async () => {
    const book = await open(Array.from({ length: 10 }, (_, i) => 'paragraph ' + i).join('\n\n'), 'text', { item: 25 })
    expect(book.spine.length).toBeGreaterThan(2)
    const all = []
    for (let i = 0; i < book.spine.length; i++) all.push(...await paras(book, i))
    expect(all).toHaveLength(10)
  })
  it('a line of any length costs its length', async () => {
    const time = async n => { const s = 'x'.repeat(n); const t = performance.now(); await open(s); return performance.now() - t }
    await time(100_000)
    const small = Math.max(await time(500_000), 2)
    expect(await time(4_000_000)).toBeLessThan(small * 40) // 8 times as long; quadratic would be 64 times
  })
  it('refuses a file over the size before it is read', async () => {
    let read = 0
    await refused(openTextBook(async () => { read++ }, TEXT_LIMITS.file + 1), 'too-large')
    expect(read).toBe(0)
  })
  it('refuses more parts and more paragraphs than its caps', async () => {
    await refused(open('a\n\nb\n\nc', 'text', { item: 1, items: 2 }), 'too-large')
    await refused(open('a\n\nb\n\nc', 'text', { paragraphs: 2 }), 'too-large')
  })
  it('tells when not all of the file came', async () => {
    await refused(openTextBook(async () => new Uint8Array([97]), 5), 'incomplete')
  })
  it('has nothing beside the text', async () => {
    const book = await open('words')
    expect([book.find('part-1.xhtml', 'a.png'), await book.cover(), await book.contents()]).toEqual([null, '', { contents: [], pages: [] }])
    await refused(book.bytes('a.png'), 'missing')
    await refused(book.head('a.png', 4), 'missing')
    await refused(book.text('other'), 'missing')
    expect([book.type('nope'), book.size('nope')]).toEqual(['', 0])
  })
  it('is searched like any book', async () => {
    const book = await open('The first.\n\nA lantern stood here.')
    const got = await countBook(book, {})
    const finder = createFinder({ count: 1, total: got.n, load: async i => cleanParsed(await doc(book, i)).root, pause: async () => {} })
    const found = await finder.find('lantern')
    expect(JSON.stringify(found)).toContain('lantern')
  })
})

const HOSTILE = `<!DOCTYPE html><html><head><title>t</title><meta http-equiv="refresh" content="0;url=http://example.invalid/r">
<link rel="stylesheet" href="http://example.invalid/s.css"><script src="http://example.invalid/a.js"></script></head>
<body onload="alert(1)"><h1>Part one</h1><p onclick="x()">Hello<br>there<p>again &mdash; now
<img src="cover.jpg" alt="beside"><img src="http://example.invalid/p.png"><img src="data:image/png;base64,AAAA">
<iframe src="http://example.invalid/f">inside</iframe><object data="x.swf"></object><form action="http://example.invalid/"><input name="q"></form>
<a href="javascript:alert(1)">js</a><a href="other.html">other</a><a href="#end">down</a><base href="http://example.invalid/">
<video src="a.mp4"></video><svg><image href="http://example.invalid/i.png"/><script>x()</script></svg>
<h2 id="end">Part two</h2><style>body{background:url(http://example.invalid/bg.png)}</style>`

describe('booktext: one-file HTML', () => {
  const walk = (n, out = []) => { if (n.tag) out.push(n); for (const c of n.children ?? []) walk(c, out); return out }
  it('goes through the chapter cleaner: nothing runs, nothing is asked for', async () => {
    const book = await open(HOSTILE, 'html')
    expect([book.format, book.spine.length, book.spine[0].mode]).toEqual(['HTML', 1, 'html'])
    const { root, pictures, left } = cleanParsed(await doc(book), { entry: ref => book.find('page.html', ref)?.name ?? null })
    const all = walk(root)
    expect(all.map(n => n.tag)).not.toEqual(expect.arrayContaining(['script']))
    for (const bad of ['script', 'iframe', 'object', 'form', 'input', 'video', 'base', 'meta', 'link', 'style']) expect(all.some(n => n.tag === bad)).toBe(false)
    expect(all.flatMap(n => Object.keys(n.attrs)).filter(k => /^on|^(?:src|href|action|srcset)$/.test(k) && k !== 'href')).toEqual([])
    expect(JSON.stringify(root)).not.toContain('example.invalid/p.png')
    expect(all.some(n => n.attrs['data-out'])).toBe(false)
    expect(pictures).toEqual([]) // nothing beside the page is loaded
    expect(left.programs.here + left.programs.net + left.programs.gone).toBeGreaterThan(0)
    expect(all.find(n => n.attrs['data-to'])?.attrs['data-to']).toBe('#end')
  })
  it('every way out of the hostile chapter is shut in a file too', async () => {
    const far = 'http://far.invalid'
    for (const [name, markup] of [...Object.entries(waysOut(far)), ['all', hostileChapter(far)]]) {
      const book = await open('<html><body><p>x</p>' + markup, 'html')
      const { root, pictures } = cleanParsed(await doc(book), { entry: ref => book.find('page.html', ref)?.name ?? null })
      expect(pictures, name).toEqual([])
      for (const n of walk(root)) {
        expect(['script', 'iframe', 'object', 'embed', 'link', 'meta', 'style', 'form', 'base', 'frame', 'video', 'audio'], name).not.toContain(n.tag)
        for (const [k, v] of Object.entries(n.attrs)) if (String(v).includes('far.invalid')) expect([name, k]).toEqual([name, expect.stringMatching(/^(?:data-out|alt|title)$/)])
      }
    }
  })
  it('its headings are the chapters, and its places are counted on the text that is parsed', async () => {
    const got = await countBook(await open(HOSTILE, 'html'), {})
    expect(got.toc.map(e => [e[0], e[1]])).toEqual([[0, 'Part one'], [1, 'Part two']])
    expect(got.n).toBe(textUnder(await doc(await open(HOSTILE, 'html'))).text.length)
    const small = await countBook(await open('<p>Ab<p>cd<script>zz</script>', 'html'), {})
    expect(small.n).toBe(4)
  })
  it('refuses more marks or elements than its caps', async () => {
    await refused(open('<p>a'.repeat(5), 'html', { marks: 4 }), 'too-large')
    await refused(open('<p>a'.repeat(5), 'html', { elements: 4 }), 'too-large')
    await refused(open('<'.repeat(TEXT_LIMITS.marks + 1), 'html'), 'too-large')
  })
  it('deep nesting costs its length', async () => {
    const book = await open('<div>'.repeat(50_000) + 'deep', 'html')
    expect((await countBook(book, {})).n).toBe(4)
  })
})

describe('booktext: only what the reader filed is a book', () => {
  const names = ['readme.txt', 'README.TXT', 'Read Me.txt', 'info.nfo', 'release.nfo', 'tracker.txt', 'Downloaded from example.invalid.txt', 'notes.html', 'index.htm', 'index.html',
    'Mara Vell - Glass Road.txt', 'Glass Road.html', 'Books/Glass Road/Glass Road.txt', 'ebooks/novel.htm', 'chapter 1.txt', 'log.log', 'liner notes.txt']
  const sizes = [1, 80, 4096, 300_000, 5_000_000, TEXT_LIMITS.file * 2]
  const file = (p, l, ov) => ({ p, l, m: identify(p, l), ov })
  const beside = [[], ['Books/Glass Road/01.mp3', 'Books/Glass Road/02.mp3'], ['Film.mkv'], ['Mara Vell - Glass Road.epub'], ['setup.exe']]
  it.each(beside)('never by its name or size, beside %s', (...extra) => {
    for (const l of sizes) {
      const files = [...names.map(p => file(p, l)), ...extra.flat().filter(Boolean).map(p => file(p, 5_000_000))]
      markTexts(files, { name: 'Mara Vell - Glass Road', hash: 'ab'.repeat(20) })
      expect(files.filter(f => /\.(?:txt|html?|nfo|log)$/i.test(f.p) && f.m.type === 'ebook').map(f => f.p)).toEqual([])
    }
  })
  it('is one once filed, and can be read', () => {
    const files = [file('notes/Glass Road.txt', 300_000, { type: 'ebook' }), file('readme.txt', 100)]
    markTexts(files, { hash: 'ab'.repeat(20) })
    expect(files.map(f => f.m.type)).toEqual(['ebook', files[1].m.type])
    expect(files[1].m.type).not.toBe('ebook')
    for (const ext of ['txt', 'html', 'htm', 'epub']) expect(canRead({ ext })).toBe(true)
    for (const ext of ['pdf', 'rtf', 'mobi']) expect(canRead({ ext })).toBe(false)
  })
  it('comes after an EPUB and before what cannot be read', () => {
    const t = (ext, extra) => ({ ref: { h: ext, i: 0 }, ext, size: 1, ...extra })
    expect(textOrder([t('pdf', { here: true }), t('txt'), t('epub'), t('html')]).map(x => x.ext)).toEqual(['epub', 'html', 'txt', 'pdf'])
  })
})

describe('booktext: the row of a file', () => {
  const row = (p, l, m) => ({ p, l, m: { ...identify(p, l), ...m } })
  it('offers "add to books" for a text or HTML file that is no book yet', () => {
    for (const p of ['a.txt', 'b.html', 'dir/c.htm']) expect(mayFile(row(p, 100))).toBe(true)
  })
  it('not for other kinds, an empty or too large file, a Mac shadow file, or a book', () => {
    for (const p of ['a.nfo', 'a.md', 'a.epub', 'a.pdf', 'a.rtf', 'dir/._a.txt']) expect(mayFile(row(p, 100))).toBe(false)
    expect(mayFile(row('a.txt', 0))).toBe(false)
    expect(mayFile(row('a.txt', TEXT_LIMITS.file + 1))).toBe(false)
    expect(mayFile(row('a.txt', 100, { type: 'ebook' }))).toBe(false)
  })
  it('has a read button once it is a book, and an EPUB as before', () => {
    expect(readsInRow(row('a.txt', 100, { type: 'ebook' }))).toBe(true)
    expect(readsInRow(row('a.html', 100, { type: 'ebook' }))).toBe(true)
    expect(readsInRow(row('a.epub', 100))).toBe(true)
    expect(readsInRow(row('a.txt', 100))).toBe(false)
    expect(readsInRow(row('a.mobi', 100))).toBe(false)
    expect(readsInRow(row('a.pdf', 100, { type: 'ebook' }))).toBe(false)
  })
})

describe('booktext: what is said', () => {
  it('a file that is no text, and one that is too large', () => {
    expect(reasonOf({ code: 'not-text' })).toBe('not-text')
    expect(cannotRead('not-text').text).toContain('not text')
    expect(cannotRead('format', { ext: 'mobi' }).text).toContain('Mote reads EPUB, plain text and HTML.')
  })
  it('about this file names the format', () => {
    const row = aboutRows({ file: 'a.txt', size: 1, format: 'plain text', details: { authors: [] } })[0]
    expect(row.text).toContain('plain text')
    expect(row.text).not.toContain('EPUB')
  })
})
