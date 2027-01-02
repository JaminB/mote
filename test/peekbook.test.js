// What is read of a book before anyone opens it: its details and its cover (js/peekbook.js), within the caps of js/peek.js.
import { describe, it, expect } from 'vitest'
import { peekBook, saidByOpf, learnedOf, detailsOf } from '../js/peekbook.js'
import { LIMITS, PeekLimit, meter, metered, needsPeek, planTorrent, sidecarCover, sidecarFills, wantsPeek } from '../js/peek.js'
import { packageDetails } from '../js/epub.js'
import { epubOf, page, reader, bytesOf } from './bookkit.js'
import { entry } from './fixtures.js'

const META = '<dc:title>The Salt Road</dc:title><dc:creator>Vell, Mara</dc:creator><dc:creator>Odo Brant</dc:creator><dc:language>en-GB</dc:language><dc:publisher>Pier Nine</dc:publisher><dc:date>2011-04-02</dc:date><dc:identifier>urn:isbn:9780306406157</dc:identifier><dc:description>&lt;p&gt;A &lt;b&gt;quiet&lt;/b&gt; harbour.&lt;/p&gt;&lt;script&gt;x()&lt;/script&gt;</dc:description><meta name="calibre:series" content="Coast"/><meta name="calibre:series_index" content="2"/>'
const PIC = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3])
const files = { 'one.xhtml': page('<p>One.</p>'), 'cover.png': PIC }
const book = (o = {}) => epubOf({ meta: META, files, props: { 'cover.png': 'cover-image' }, ...o })
const peek = b => peekBook(reader(b).read, b.length)

describe('what an EPUB says of itself', () => {
  it('goes to the library, and what only the page shows stays apart from that', async () => {
    const r = await peek(book())
    expect(r.learn).toEqual({ tg: 2, title: 'The Salt Road', artist: 'Mara Vell, Odo Brant', year: 2011, series: 'Coast', si: 2, lang: 'en' })
    expect(r.details).toMatchObject({ publisher: 'Pier Nine', isbn: '9780306406157' })
    expect(r.details.about).toContain('A quiet harbour.')
    expect(r.details.about).not.toContain('<')
    expect([...r.cover]).toEqual([...PIC])
  })
  it('one that says nothing is known to have been read', async () => {
    const b = epubOf({ meta: '', files: { 'one.xhtml': page('<p>One.</p>') } })
    expect(await peek(b)).toEqual({ learn: { tg: 2 }, details: null, cover: null })
    const no = bytesOf('no book at all')
    expect(await peek(no)).toEqual({ learn: { tg: 2 }, details: null, cover: null })
  })
  it('what the transport throws is no fault of the file', async () => {
    const b = book()
    await expect(peekBook(async () => { throw new Error('no peers') }, b.length)).rejects.toThrow('no peers')
    // at the cover too: nothing half read is marked as read
    let n = 0; const { read } = reader(b)
    await expect(peekBook(async (...a) => { if (++n > 3) throw new Error('slow'); return read(...a) }, b.length)).rejects.toThrow('slow')
  })
  it('fixed pages, from right to left, and a lock are kept', () => {
    expect(learnedOf({ authors: [], series: '', seriesIndex: 4 }, { fixed: true, rtl: true, lock: 'locked:adobe' })).toEqual({ tg: 2, fl: 1, rtl: 1, lk: 1 })
    expect(learnedOf({ authors: ['Ina Holt, Odo Brant'] }).artist).toBe('Ina Holt, Odo Brant')
    expect([detailsOf(null), detailsOf({ publisher: '' })]).toEqual([null, null])
  })
  it('reads the end, the package file and the cover, never the chapters', async () => {
    const big = new Uint8Array(3 << 20).map((_, i) => (i * 2654435761) >>> 13)
    const b = book({ files: { ...files, 'two.xhtml': page('<p>' + 'x'.repeat(50) + '</p>'), 'photo.jpg': big } })
    let got = 0; const { read } = reader(b)
    await peekBook(async (at, n) => { got += n; return read(at, n) }, b.length)
    expect(got).toBeLessThan(300 << 10)
  })
  it('a cap refuses, as for a song', async () => {
    const b = book()
    const t = meter(10, 'torrent')
    const read = metered(async (at, n) => b.subarray(at, at + n), { length: b.length }, { meter: t, pieceLength: 0, seen: new Set() })
    await expect(peekBook(read, b.length)).rejects.toBeInstanceOf(PeekLimit)
  })
})

describe('what stands beside a book', () => {
  const opf = `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/">${META}</metadata></package>`
  it('a metadata.opf', () => {
    expect(saidByOpf(bytesOf(opf)).learn).toMatchObject({ title: 'The Salt Road', series: 'Coast' })
    expect([saidByOpf(bytesOf('<html/>')), saidByOpf(bytesOf('<')), packageDetails(bytesOf('<package/>'))?.title]).toEqual([null, null, ''])
  })
  const lib = (paths, o) => entry(paths.map(p => [p, 50000]), o)
  const dir = 'Ina Holt/Night Ferry (12)/'
  it('is read once for the files of its one book, and its cover.jpg is theirs', () => {
    const e = lib([dir + 'Night Ferry - Ina Holt.epub', dir + 'Night Ferry - Ina Holt.mobi', dir + 'metadata.opf', dir + 'cover.jpg'])
    const plan = planTorrent(e)
    expect(plan.cards).toEqual([{ i: 2, to: [0, 1] }])
    expect(plan.files).toEqual([0])
    expect(plan.art.map(a => a.i)).toEqual([3])
    expect([0, 1].map(i => [sidecarCover(e.files, plan.art[0], i), sidecarFills(e.files, plan.art[0], i)])).toEqual([[true, true], [true, true]])
    const read = lib([dir + 'Night Ferry - Ina Holt.epub', dir + 'metadata.opf'], { x: { 0: { tg: 2 } } })
    expect([planTorrent(read).cards, wantsPeek(read)]).toEqual([undefined, false])
    expect(wantsPeek(lib([dir + 'Night Ferry - Ina Holt.mobi', dir + 'metadata.opf']))).toBe(true)
  })
  it('one picture beside many books is nobody\'s cover, and one beside a recording is the recording\'s', () => {
    const shelf = lib(['x/Ina Holt - Night Ferry.epub', 'x/Odo Brant - Long Jetty.epub', 'x/cover.jpg', 'x/metadata.opf'])
    expect([sidecarCover(shelf.files, { i: 2, dir: 'x' }, 0), planTorrent(shelf).cards]).toEqual([false, undefined])
    const T = 'Mara Vell - The Salt Road'
    const both = lib([`${T}/01 - Chapter 1.mp3`, `${T}/02 - Chapter 2.mp3`, `${T}/${T}.epub`, `${T}/cover.jpg`])
    expect(sidecarCover(both.files, { i: 3, dir: T }, 2)).toBe(false)
  })
  it('a metadata.opf speaks for the files nothing was read of, of one book', () => {
    const x = { x: { 0: { tg: 2 } } }
    expect(planTorrent(lib([dir + 'a.epub', dir + 'a.mobi', dir + 'metadata.opf'], x)).cards).toEqual([{ i: 2, to: [1] }])
    const two = lib(['x/Ina Holt - Night Ferry.mobi', 'x/Odo Brant - Long Jetty.mobi', 'x/metadata.opf'])
    expect([wantsPeek(two), planTorrent(two).cards]).toEqual([false, undefined])
  })
  it('a metadata.opf is not read for one book in two languages', () => {
    const named = lib([dir + 'Night Ferry [German].mobi', dir + 'Night Ferry [English].mobi', dir + 'metadata.opf'])
    expect([wantsPeek(named), planTorrent(named).cards]).toEqual([false, undefined])
    const read = lib([dir + 'a.epub', dir + 'b.epub', dir + 'c.mobi', dir + 'metadata.opf'], { x: { 0: { tg: 2, lang: 'de' }, 1: { tg: 2, lang: 'eng' } } })
    expect([wantsPeek(read), planTorrent(read).cards]).toEqual([false, undefined])
    const one = lib([dir + 'Night Ferry [German].mobi', dir + 'Night Ferry.azw3', dir + 'metadata.opf'])
    expect(planTorrent(one).cards).toEqual([{ i: 2, to: [0, 1] }])
  })
  it('only an EPUB is opened for it', () => {
    const e = lib(['Ina Holt - Night Ferry.epub', 'Ina Holt - Night Ferry.azw3'])
    expect(e.files.map(needsPeek)).toEqual([true, false])
    expect(LIMITS.cards).toBeGreaterThan(0)
  })
})
