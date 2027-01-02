import { describe, it, expect, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { openEpub } from '../js/epub.js'
import { cleanChapter, pieces } from '../js/bookclean.js'
import { BookError } from '../js/bookzip.js'
import { PLACE, countable, countBook, textUnder, startsOf, itemOf, pieceOf, firstAt, readPlace, percent, chapterAt, chapterStep, createKeeper, readText, writeText, TEXTS } from '../js/bookplace.js'
import { parseDocument } from '../js/source-dom.js'
import { epubOf, page, reader } from './bookkit.js'
import { hostileChapter } from './hostilebook.js'

const digest = bytes => crypto.subtle.digest('SHA-256', bytes)
const opened = async o => { const r = reader(epubOf(o)); return openEpub(r.read, r.size) }
const counted = async (book, o = {}) => countBook(book, { ...await book.contents(), digest, ...o })
const sha = b => createHash('sha256').update(b).digest()

/* FROZEN. A number here that changes means that every stored place moves: that needs a migration, not a new number. */
const FILES = {
  'one.xhtml': page('<h1>One</h1>\n<p>A lamp &amp; a&#160;door.</p>'),
  'two.xhtml': page('<p>x&nbsp;&hellip;&nope;&amp</p><p>two  spaces\tand\n a line</p><script>never()</script><p hidden="hidden">unseen</p>'),
  'three.xhtml': page('<p>\u{1F3EE} caf\u0065\u0301</p><svg xmlns="http://www.w3.org/2000/svg"><text>in a drawing</text></svg><video>no video</video>'),
  'four.xhtml': page('<p id="a">before</p><p id="b">after</p><!-- a remark --><![CDATA[<raw>]]>'),
  'empty.xhtml': page('')
}
describe('the counting rule (frozen)', () => {
  it('the numbers of a made-up book', async () => {
    const got = await counted(await opened({ files: FILES }))
    expect(got.s).toEqual([20, 49, 28, 16, 0])
    expect(got.n).toBe(113)
    expect(got.f).toBe('5b5dadf5b549703eca73599996ca7759')
  })
  it('the text that is counted, written out', () => {
    const text = k => textUnder(parseDocument(FILES[k], 'xhtml')).text
    expect(text('one.xhtml')).toBe('One\nA lamp & a\u00a0door.')
    expect(text('two.xhtml')).toBe('x\u00a0…&nope;&amptwo  spaces\tand\n a linenever()unseen')
    expect(text('three.xhtml')).toBe('\u{1F3EE} cafe\u0301in a drawingno video')
    expect(text('four.xhtml')).toBe('beforeafter<raw>')
  })
  it('the fingerprint is the hash of the items\' hashes', async () => {
    const book = await opened({ files: { 'a.xhtml': page('<p>ab</p>'), 'b.xhtml': page('<p>é</p>') } })
    expect((await counted(book)).f).toBe(sha(Buffer.concat([sha('ab'), sha('é')])).toString('hex').slice(0, 32))
    expect((await counted(book, { digest: undefined })).f).toBe('')
  })
  it('which items of the spine have text', () => {
    const yes = [['a.xhtml', 'application/xhtml+xml'], ['a', 'text/html'], ['a', 'application/xml'], ['a', 'text/x-oeb1-document'], ['a', 'text/xml'], ['a.HTM', ''], ['a.html', 'application/octet-stream']]
    const no = [['a.svg', 'image/svg+xml'], ['a.xhtml', 'image/jpeg'], ['a.css', 'text/css'], ['a.html', 'text/css'], ['a.txt', ''], ['', ''], ['a.html', 'font/ttf']]
    for (const [name, type] of yes) expect([name, type, countable({ name, type })]).toEqual([name, type, true])
    for (const [name, type] of no) expect([name, type, countable({ name, type })]).toEqual([name, type, false])
  })
  it('a missing, damaged or oversized item has no text and keeps its number; one that stands twice, or outside the reading order, counts', async () => {
    const deep = '<i>x</i>'.repeat(200_001)
    const book = await opened({
      files: { 'a.xhtml': page('<p>aaaa</p>'), 'nested.xhtml': page('<div>'.repeat(300) + 'deep' + '</div>'.repeat(300)), 'bad.xhtml': page('<p>bbbb</p>'), 'deep.xhtml': page(deep), 'z.xhtml': page('<p>zz</p>'), 'p.svg': '<svg xmlns="http://www.w3.org/2000/svg"><text>drawn</text></svg>' },
      spine: ['a', 'nowhere', 'bad', 'deep', 'p', 'nested', { id: 'z', more: 'linear="no"' }, 'a'],
      zip: { 'OEBPS/bad.xhtml': { dir: { crc: 1 }, head: { crc: 1 } } }
    })
    expect((await counted(book)).s).toEqual([4, 0, 0, 0, 0, 4, 2, 4])
  })
  it('no more than 64 million characters, and a stop half way', async () => {
    const book = { spine: [1, 2].map(i => ({ name: i + '.xhtml', type: '', there: true })), text: async () => page('x'.repeat(8e6)), find: () => null }
    const many = { ...book, spine: Array(9).fill(book.spine[0]) }
    await expect(countBook(many)).rejects.toMatchObject({ code: 'too-large' })
    const ctl = new AbortController()
    await expect(countBook(book, { pause: async () => ctl.abort(new Error('closed')), signal: ctl.signal })).rejects.toThrow('closed')
  })
  it('a file that cannot be read now is no empty chapter', async () => {
    const spine = [{ name: 'a.xhtml', type: '', there: true }]
    await expect(countBook({ spine, text: async () => { throw new Error('no answer') } })).rejects.toThrow('no answer')
    await expect(countBook({ spine, text: async () => { throw new BookError('incomplete', 'x') } })).rejects.toMatchObject({ code: 'incomplete' })
  })
  it('counts what the reader shows: every piece of text stands where it was counted', () => {
    for (const body of [FILES['two.xhtml'], FILES['three.xhtml'], hostileChapter('https://far.example')]) {
      const { text } = textUnder(parseDocument(body, 'xhtml'))
      const clean = cleanChapter(body)
      expect(clean.chars).toBe(text.length)
      const look = n => n.text != null ? n.at != null && expect(text.slice(n.at, n.at + n.text.length)).toBe(n.text) : n.children.forEach(look)
      for (const part of pieces(clean.root, { chars: 20, elements: 20, uses: 1 })) look(part)
    }
  })
})

describe('the contents, as counts', () => {
  const nav = '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol><li><a href="one.xhtml">First</a><ol><li><a href="two.xhtml#mid">Middle</a></li></ol></li><li><a href="two.xhtml#none">Lost</a></li><li><span>Nowhere</span></li></ol></nav><nav epub:type="page-list"><ol><li><a href="two.xhtml#mid">12</a></li></ol></nav></body></html>'
  it('a chapter stands where its anchor does, else at the start of its file', async () => {
    const book = await opened({ files: { 'one.xhtml': page('<p>12345</p>'), 'two.xhtml': page('<p>67</p><p><a name=" mid "/>89</p>'), 'nav.xhtml': nav }, props: { 'nav.xhtml': 'nav' }, spine: ['one', 'two'] })
    const got = await counted(book)
    expect(got.toc).toEqual([[0, 'First', 0], [1, 'Middle', 7], [0, 'Lost', 5]])
    expect(got.pages).toEqual([['12', 7]])
    expect(got.left.programs.here).toBe(0)
  })
  it('the chapter of a place, and the next and the last one', () => {
    const toc = [[0, 'A', 5], [1, 'B', 5], [0, 'C', 9]]
    expect([0, 5, 8, 9, 99].map(c => chapterAt(toc, c)?.[1])).toEqual([undefined, 'B', 'B', 'C', 'C'])
    expect(chapterAt(undefined, 3)).toBe(null)
    expect([[0, 1], [5, 1], [9, 1], [9, -1], [7, -1], [0, -1]].map(([c, by]) => chapterStep([9, 0, 5, 5], c, by))).toEqual([5, 9, null, 5, 5, null])
  })
})

describe('places to items and back', () => {
  it('finds the item, skipping those without text', () => {
    const s = [0, 10, 0, 5, 0]
    expect(startsOf(s)).toEqual([0, 0, 10, 10, 15, 15])
    expect([0, 9, 10, 14, 15, 99].map(c => itemOf(s, c))).toEqual([{ item: 1, at: 0 }, { item: 1, at: 9 }, { item: 3, at: 0 }, { item: 3, at: 4 }, { item: 3, at: 5 }, { item: 3, at: 5 }])
    expect(itemOf([10], 10, false)).toBe(null)
    expect(itemOf([0, 0], 0)).toBe(null)
  })
  it('finds the piece', () => {
    expect([0, 99, 100, 250].map(at => pieceOf([0, 100, 200], at))).toEqual([0, 0, 1, 2])
    expect(pieceOf([], 5)).toBe(0)
    expect(firstAt({ children: [{ children: [] }, { children: [{ text: 'x', at: 7 }] }] })).toBe(7)
    expect(firstAt({ children: [] }, 3)).toBe(3)
  })
  it('a place counted in another book, or under another rule, is the same share of this one', () => {
    const F = 'a'.repeat(32); const G = 'b'.repeat(32)
    const known = { n: 1000, f: F }
    expect(readPlace([500, 1000, 1], F, known)).toEqual({ c: 500, about: false })
    expect(readPlace([500, 1000, 1], '', known)).toEqual({ c: 500, about: false })
    expect(readPlace([500, 0, 1], F, known)).toEqual({ c: 500, about: false })
    expect(readPlace([500, 2000, 1], F, known)).toEqual({ c: 250, about: true })
    expect(readPlace([500, 1000, 1], G, known)).toEqual({ c: 500, about: true })
    expect(readPlace([5000, 0, 1], G, known)).toEqual({ c: 1000, about: true })
    expect([percent(0, 0), percent(0, 9), percent(1, 3), percent(3, 3), percent(4, 3)]).toEqual([null, 0, 33, 100, 100])
  })
})

describe('when a place is written', () => {
  const kept = () => {
    vi.useFakeTimers({ now: 1e6 })
    const out = { wrote: [], back: [] }
    out.k = createKeeper({ write: c => out.wrote.push(c), back: c => out.back.push(c) })
    return out
  }
  it('opening writes nothing, however long it stays open', () => {
    const { k, wrote } = kept()
    k.open(7); vi.advanceTimersByTime(1e6); k.leave()
    expect(wrote).toEqual([])
    vi.useRealTimers()
  })
  it('turning writes, at most every 5 seconds, and the last page when it is left', () => {
    const { k, wrote } = kept()
    k.open(0); k.turn(10)
    expect(wrote).toEqual([10])
    k.turn(20); k.turn(30)
    expect(wrote).toEqual([10])
    vi.advanceTimersByTime(PLACE.every)
    expect(wrote).toEqual([10, 30])
    k.turn(40); k.leave(); vi.advanceTimersByTime(1e6)
    expect(wrote).toEqual([10, 30, 40])
    vi.useRealTimers()
  })
  it('a jump is the place after a turn there or 20 seconds, and what it left is a way back', () => {
    const { k, wrote, back } = kept()
    k.open(5); k.jump(500)
    vi.advanceTimersByTime(PLACE.settle - 1); k.leave()
    expect(wrote).toEqual([])
    k.jump(600); vi.advanceTimersByTime(PLACE.settle)
    expect(wrote).toEqual([600])
    k.jump(700); k.turn(710); vi.advanceTimersByTime(PLACE.every)
    expect(wrote).toEqual([600, 710])
    k.turn(720); k.jump(0) // what was turned to just before is not lost
    expect(wrote).toEqual([600, 710, 720])
    expect([back, k.at]).toEqual([[5, 500, 600, 720], 0])
    vi.useRealTimers()
  })
})

describe('a book without a list of chapters', () => {
  it('gets one from its headings, nested, and counted the same', async () => {
    const book = await opened({ files: { 'one.xhtml': page('<h2>Dawn <i>light</i></h2><p>a</p><h3>Noon</h3><h4>too deep</h4><h2> </h2>'), 'two.xhtml': page('<h2>Dusk</h2>') } })
    const got = await countBook(book, { contents: [], digest })
    expect(got.toc.map(e => e.slice(0, 2))).toEqual([[0, 'Dawn light'], [1, 'Noon'], [0, 'Dusk']])
    expect(got.toc[2][2]).toBe(got.s[0])
    expect(got.f).toBe((await counted(book)).f)
    expect(readText(writeText(got, 1), 2).toc).toEqual(got.toc)
  })
  it('going back leaves no new way back', () => {
    const back = vi.fn()
    const k = createKeeper({ write: () => {}, back, timers: { setTimeout: () => 1, clearTimeout: () => {} } })
    k.open(5); k.jump(9, { keep: false }); expect([back.mock.calls.length, k.at]).toEqual([0, 9])
  })
})

describe('what was worked out about a book', () => {
  const known = { s: [3, 0, 4], n: 7, f: 'c'.repeat(32), toc: [[0, 'A', 0]], pages: [['1', 3]] }
  it('comes back as it was written, and not when it was touched', async () => {
    known.left = (await counted(await opened({}))).left
    const r = writeText(known, 5)
    expect(readText(JSON.parse(JSON.stringify(r)), 3)).toEqual(known)
    for (const bad of [null, { ...r, v: 2 }, { ...r, n: 8 }, { ...r, n: -1 }, { ...r, f: 'x' }, { ...r, s: [3, 4] }, { ...r, s: [3, 'a', 4] }, { ...r, toc: [[0, 5, 0]] }, { ...r, toc: [[0, 'A', 8]] }, { ...r, pages: 'x' }, { ...r, pages: [['1', 9]] }, { ...r, left: {} }]) expect(readText(bad, 3)).toBe(null)
    expect(readText(r, 4)).toBe(null)
  })
  it('stays under its size', () => {
    const many = Array.from({ length: 20000 }, (_, i) => ['page ' + i, 0])
    expect(writeText({ ...known, pages: many }, 5).pages).toEqual([])
    expect(writeText({ ...known, toc: many.map(([t]) => [0, t, 0]) }, 5)).toBe(null)
    expect(TEXTS.bytes).toBe(262144)
  })
})
