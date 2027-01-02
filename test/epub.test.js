import { describe, it, expect } from 'vitest'
import { openEpub, resolvePath, decodeText, cleanLine, isbnOf, EPUB_LIMITS } from '../js/epub.js'
import { BookError } from '../js/bookzip.js'
import { epubOf, reader, page, bytesOf, CONTAINER } from './bookkit.js'

const open = (parts, limits) => { const r = reader(epubOf(parts)); return openEpub(r.read, r.size, limits) }
const code = async p => { try { await p } catch (err) { expect(err).toBeInstanceOf(BookError); return err.code } return 'fine' }
const details = async (meta, version) => (await open({ meta, version })).details
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4])

describe('details', () => {
  it('EPUB 3, every field', async () => {
    expect(await details(`
      <dc:title id="s">A Tale in Two Lamps</dc:title><dc:title id="t">The Paper Lighthouse</dc:title>
      <meta refines="#s" property="title-type">subtitle</meta><meta refines="#t" property="title-type">main</meta>
      <dc:creator id="c1">Ivo Drawer</dc:creator><meta refines="#c1" property="role" scheme="marc:relators">ill</meta>
      <dc:creator>Nela Quist</dc:creator>
      <dc:creator id="c2">Oda Fenn</dc:creator><meta refines="#c2" property="role">aut</meta>
      <dc:language>en_GB</dc:language><dc:publisher>Harbour &amp; Sons</dc:publisher><dc:date>2019-04-01T00:00:00Z</dc:date>
      <dc:subject> </dc:subject><dc:subject>Sea stories</dc:subject><dc:subject>Lamps</dc:subject>
      <dc:identifier>urn:uuid:12345678-1234-1234-1234-123456789012</dc:identifier><dc:identifier>urn:isbn:978-3-16-148410-0</dc:identifier>
      <dc:description>&lt;p&gt;A keeper &amp;amp; a storm.&lt;/p&gt;&lt;script&gt;x()&lt;/script&gt;&lt;p&gt;Caf&amp;eacute;&lt;br/&gt;two&lt;/p&gt;</dc:description>
      <meta property="belongs-to-collection" id="k0">A boxed set</meta><meta refines="#k0" property="collection-type">set</meta>
      <meta property="belongs-to-collection" id="k">The Lamp Cycle</meta><meta refines="#k" property="collection-type">series</meta><meta refines="#k" property="group-position">2</meta>`)).toEqual({
      title: 'The Paper Lighthouse', authors: ['Oda Fenn', 'Nela Quist'], language: 'en-GB', publisher: 'Harbour & Sons', year: 2019,
      description: 'A keeper & a storm.\n\nCaf\u00e9\ntwo', subject: 'Sea stories', isbn: '9783161484100', series: 'The Lamp Cycle', seriesIndex: 2
    })
  })

  it('EPUB 2 with Calibre\'s fields', async () => {
    const book = await open({
      version: 2,
      meta: `<dc:title>Salt</dc:title><dc:creator opf:role="trl">T. Ranslator</dc:creator><dc:creator opf:role="aut">Oda Fenn</dc:creator><dc:creator opf:role="aut">Oda Fenn</dc:creator>
      <dc:date opf:event="modification">2021</dc:date><dc:date>2001</dc:date><dc:date opf:event="publication">1987-05</dc:date>
      <dc:identifier opf:scheme="ISBN">0-306-40615-2</dc:identifier><dc:language>not a language</dc:language>
      <meta name="calibre:series" content="The Lamp Cycle"/><meta name="calibre:series_index" content="1.5"/>`
    })
    expect(book.version).toBe(2)
    expect(book.details).toMatchObject({ title: 'Salt', authors: ['Oda Fenn'], year: 1987, isbn: '0306406152', language: '', series: 'The Lamp Cycle', seriesIndex: 1.5, description: '', subject: '' })
  })

  it('a book that says nothing', async () => {
    const none = { title: '', authors: [], language: '', publisher: '', year: null, description: '', subject: '', isbn: '', series: '', seriesIndex: null }
    expect(await details('')).toEqual(none)
    const opf = '<package><manifest><item id="one" href="one.xhtml"/></manifest><spine><itemref idref="one"/></spine></package>'
    expect((await open({ opf })).details).toEqual(none)
  })

  it('only other roles: they are named after all; the year 101 is none; an index needs a series', async () => {
    expect(await details('<dc:creator opf:role="edt">Ed Itor</dc:creator><dc:date>0101-01-01</dc:date><meta name="calibre:series_index" content="3"/>'))
      .toMatchObject({ authors: ['Ed Itor'], year: null, seriesIndex: null })
  })

  it('a description that is plain, or holds elements', async () => {
    expect((await details('<dc:description>Lamps &lt; stars, R&amp;D.\n\nSecond.</dc:description>')).description).toBe('Lamps < stars, R&D.\n\nSecond.')
    expect((await details('<dc:description><p>One</p><p>Two</p></dc:description>')).description).toBe('One\n\nTwo')
  })

  it('hostile strings are cut, turned the right way and left as text', async () => {
    const d = await details(`<dc:title>a\u202eb\u2066c\u0007 &lt;img src=x onerror=y&gt; ${'t'.repeat(5000)}</dc:title>${'<dc:creator>N&#x202e;</dc:creator>'}${
      Array.from({ length: 20 }, (_, i) => `<dc:creator>${i}${'n'.repeat(900)}</dc:creator>`).join('')}<dc:description>${'word '.repeat(20000)}</dc:description><dc:publisher>${'\u{1f4da}'.repeat(300)}</dc:publisher><dc:subject>${'s'.repeat(999)}</dc:subject>`)
    expect(d.title.startsWith('abc <img src=x onerror=y> ttt')).toBe(true)
    expect(d.title.length).toBe(300)
    expect(d.authors[0]).toBe('N')
    expect(d.authors.length).toBe(8)
    expect(Math.max(...d.authors.map(a => a.length))).toBe(200)
    expect(d.description.length).toBeLessThanOrEqual(4000)
    expect(d.description.length).toBeGreaterThan(3990)
    expect(d.subject.length).toBe(200)
    expect(d.publisher.isWellFormed()).toBe(true)
    expect(cleanLine('x\u{1f4da}', 2)).toBe('x')
    expect(cleanLine(null, 5)).toBe('')
  })

  it('names of Object.prototype are only names', async () => {
    const d = await details('<dc:title id="constructor">T</dc:title><meta refines="#__proto__" property="toString">x</meta><meta name="constructor" content="y"/>')
    expect(d.title).toBe('T')
    expect((await open({ spine: ['constructor', 'one'] })).spine.map(s => s.there)).toEqual([false, true])
  })

  it('isbnOf', () => {
    for (const [v, want] of [['978-3-16-148410-0', '9783161484100'], ['ISBN 0 306 40615 2', '0306406152'], ['ISBN-13: 9783161484100', '9783161484100'], ['080442957x', '080442957X'],
      ['9783161484101', ''], ['0306406153', ''], ['4006381333931', ''], ['', ''], [null, '']]) expect(isbnOf(v), String(v)).toBe(want)
  })

  it('a bare number of ten digits is no ISBN unless it says so', async () => {
    expect((await details('<dc:identifier>0306406152</dc:identifier>')).isbn).toBe('')
    expect((await details('<dc:identifier opf:scheme="SHOP">9783161484100</dc:identifier>')).isbn).toBe('')
    expect((await details('<dc:identifier>9783161484100</dc:identifier>')).isbn).toBe('9783161484100')
    expect((await details('<dc:identifier id="i">0306406152</dc:identifier><meta refines="#i" property="identifier-type" scheme="onix:codelist5">02</meta>')).isbn).toBe('0306406152')
  })
})

describe('the order of the chapters', () => {
  it('spine, types, sizes, a chapter that is missing, one that is not in the line', async () => {
    const one = page('<p>1</p>')
    const book = await open({ files: { 'one.xhtml': one, 'text/two words.xhtml': page('2') }, items: '<item id="gone" href="gone.xhtml" media-type="application/xhtml+xml"/>', spine: [{ id: 'one', more: 'linear="no"' }, 'gone', 'nothing', 'two words'], spineAttrs: 'page-progression-direction="rtl"' })
    expect(book.rtl).toBe(true)
    expect(book.reason).toBe('')
    expect(book.spine).toEqual([
      { name: 'OEBPS/one.xhtml', type: 'application/xhtml+xml', size: one.length, linear: false, there: true },
      { name: '', type: 'application/xhtml+xml', size: 0, linear: true, there: false },
      { name: '', type: '', size: 0, linear: true, there: false },
      { name: 'OEBPS/text/two words.xhtml', type: 'application/xhtml+xml', size: page('2').length, linear: true, there: true }
    ])
    expect(await book.text('OEBPS/one.xhtml')).toBe(one)
    expect(book.type('OEBPS/one.xhtml')).toBe('application/xhtml+xml')
    expect(book.type('constructor')).toBe('')
    expect(await code(book.text('OEBPS/gone.xhtml'))).toBe('missing')
    expect(await code(book.text('OEBPS/one.xhtml', 10))).toBe('too-large')
  })

  it('20,001 chapters are cut at 20,000', async () => {
    const book = await open({ spine: Array(20_001).fill('one') })
    expect(book.spine.length).toBe(EPUB_LIMITS.items)
  })

  it('fixed pages, told four ways', async () => {
    for (const parts of [
      { meta: '<meta property="rendition:layout">pre-paginated</meta>' },
      { meta: '<meta name="fixed-layout" content="true"/>' },
      { spine: [{ id: 'one', more: 'properties="page-spread-left rendition:layout-pre-paginated"' }] },
      { root: { 'META-INF/com.apple.ibooks.display-options.xml': '<display_options><platform name="*"><option name="fixed-layout">true</option></platform></display_options>' } }
    ]) expect(await open(parts)).toMatchObject({ fixed: true, reason: 'fixed-layout' })
    for (const parts of [
      { meta: '<meta property="rendition:layout">reflowable</meta><meta name="fixed-layout" content="false"/>' },
      { files: { 'one.xhtml': 'x', 'two.xhtml': 'y' }, spine: [{ id: 'one', more: 'properties="rendition:layout-pre-paginated"' }, 'two'] },
      { root: { 'META-INF/com.apple.ibooks.display-options.xml': 'nothing' } },
      { root: { 'META-INF/com.apple.ibooks.display-options.xml': 'x' }, zip: { 'META-INF/com.apple.ibooks.display-options.xml': { dir: { crc: 1 } } } }
    ]) expect(await open(parts)).toMatchObject({ fixed: false, reason: '' })
  })

  it('a package file without a prefix, with one, in UTF-16, and a second rootfile', async () => {
    const opf = '<opf:package version="2.0"><opf:metadata><DC:Title>Salt</DC:Title></opf:metadata><opf:manifest><opf:item id="a" href="one.xhtml"/></opf:manifest><opf:spine><opf:itemref idref="a"/></opf:spine></opf:package>'
    const utf16 = new Uint8Array(2 + opf.length * 2)
    utf16.set([0xff, 0xfe]); [...opf].forEach((c, i) => { utf16[2 + i * 2] = c.charCodeAt(0) })
    for (const v of [opf, utf16]) expect((await open({ opf: v })).details.title).toBe('Salt')
    const two = CONTAINER.replace('<rootfiles>', '<rootfiles><rootfile full-path="x.pdf" media-type="application/pdf"/>')
    expect((await open({ root: { 'META-INF/container.xml': two } })).spine.length).toBe(1)
  })
})

describe('damaged', () => {
  for (const [name, parts] of Object.entries({
    'no container': { root: { 'META-INF/container.xml': null } },
    'a container that names nothing': { root: { 'META-INF/container.xml': '<container/>' } },
    'a container that names a file outside': { root: { 'META-INF/container.xml': CONTAINER.replace('OEBPS/', '../') } },
    'no package file': { root: { 'OEBPS/book.opf': null } },
    'a package file that is something else': { opf: '<html>hello</html>' },
    'a broken package file': { zip: { 'OEBPS/book.opf': { dir: { crc: 7 } } } },
    'too deep a pile of elements to hold a package': { opf: '<a>'.repeat(100_001) },
    'no spine': { opf: '<package><manifest><item id="one" href="one.xhtml"/></manifest></package>' },
    'no manifest': { opf: '<package><spine><itemref idref="one"/></spine></package>' },
    'a spine of missing chapters only': { spine: ['x', 'y'] }
  })) it(name, async () => expect(await code(open(parts))).toBe('damaged'))

  it('no zip at all; a package file over its cap', async () => {
    expect(await code(openEpub(async () => bytesOf('x'.repeat(50)), 50))).toBe('damaged')
    expect(await code(open({}, { package: 300 }))).toBe('damaged')
  })
})

describe('contents', () => {
  const nav = (toc, more = '') => page(`<nav epub:type="toc"><h1>Contents</h1><ol>${toc}</ol></nav>${more}`)
  const two = { 'one.xhtml': page('1'), 'two.xhtml': page('2') }

  it('EPUB 3: nested, a heading without a link, places that are not there, printed pages', async () => {
    const book = await open({
      files: { ...two, 'nav/nav.xhtml': nav(`<li><span>Part&nbsp;I</span><ol><li><a href="../one.xhtml">First <i>light</i></a></li><li><a href="../two.xhtml#p%203">Second</a></li></ol></li>
        <li><a href="../../../secret.xhtml">Outside</a></li><li><a href="http://a.example/x">Web</a></li><li><a href="../gone.xhtml">Gone</a></li><li><a href="../one.xhtml"> </a></li><li>loose</li>`,
      '<nav epub:type="page-list"><ol><li><a href="../one.xhtml#a">1</a></li><li><a href="../gone.xhtml">2</a></li><li><a href="../two.xhtml">iii</a></li></ol></nav>') },
      props: { 'nav/nav.xhtml': 'nav' },
      spine: ['one', 'two']
    })
    const nowhere = { name: '', hash: '', at: -1 }
    expect(await book.contents()).toEqual({
      contents: [
        { title: 'Part I', depth: 0, ...nowhere },
        { title: 'First light', depth: 1, name: 'OEBPS/one.xhtml', hash: '', at: 0 },
        { title: 'Second', depth: 1, name: 'OEBPS/two.xhtml', hash: 'p 3', at: 1 },
        { title: 'Outside', depth: 0, ...nowhere }, { title: 'Web', depth: 0, ...nowhere }, { title: 'Gone', depth: 0, ...nowhere }
      ],
      pages: [{ label: '1', name: 'OEBPS/one.xhtml', hash: 'a', at: 0 }, { label: 'iii', name: 'OEBPS/two.xhtml', hash: '', at: 1 }]
    })
  })

  const point = (title, src, inner = '') => `<navPoint><navLabel><text>${title}</text></navLabel><content src="${src}"/>${inner}</navPoint>`
  const ncx = (map, pages = '') => `<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/"><navMap>${map}</navMap>${pages}</ncx>`
  it('EPUB 2: the NCX by the spine\'s word or by its type', async () => {
    const files = { ...two, 'toc.ncx': ncx(point('One', 'one.xhtml', point('Inner', 'two.xhtml#x')) + point('', 'one.xhtml', point('Kept', 'nowhere')),
      '<pageList><pageTarget value="9"><content src="two.xhtml#p"/></pageTarget></pageList>') }
    for (const spineAttrs of ['toc="toc"', '']) {
      const got = await (await open({ version: 2, files, spineAttrs })).contents()
      expect(got.contents.map(c => [c.title, c.depth, c.name, c.hash, c.at])).toEqual([['One', 0, 'OEBPS/one.xhtml', '', 0], ['Inner', 1, 'OEBPS/two.xhtml', 'x', 1], ['Kept', 1, '', '', -1]])
      expect(got.pages).toEqual([{ label: '9', name: 'OEBPS/two.xhtml', hash: 'p', at: 1 }])
    }
  })

  it('an empty or broken nav gives way to the NCX; neither is no damage', async () => {
    const files = { ...two, 'nav.xhtml': page('<nav epub:type="toc"></nav>'), 'toc.ncx': ncx(point('One', 'one.xhtml')) }
    const props = { 'nav.xhtml': 'nav' }
    expect((await (await open({ files, props })).contents()).contents.length).toBe(1)
    expect((await (await open({ files, props, zip: { 'OEBPS/nav.xhtml': { dir: { crc: 1 } } } })).contents()).contents.length).toBe(1)
    expect(await (await open()).contents()).toEqual({ contents: [], pages: [] })
  })

  it('caps: entries, depth, printed pages', async () => {
    const limits = { contents: 3, depth: 2, pages: 2 }
    const li = (t, inner = '') => `<li><a href="one.xhtml">${t}</a>${inner && `<ol>${inner}</ol>`}</li>`
    const files = { ...two, 'nav.xhtml': nav(li('a', li('b', li('too deep'))) + li('c') + li('d'), `<nav epub:type="page-list"><ol>${li('1') + li('2') + li('3')}</ol></nav>`),
      'toc.ncx': ncx(point('a', 'one.xhtml', point('b', 'one.xhtml', point('too deep', ''))) + point('c', '') + point('d', ''), `<pageList>${'<pageTarget value="1"><content src="one.xhtml"/></pageTarget>'.repeat(3)}</pageList>`) }
    for (const props of [{ 'nav.xhtml': 'nav' }, {}]) {
      const got = await (await open({ files, props }, limits)).contents()
      expect(got.contents.map(c => c.title)).toEqual(['a', 'b', 'c'])
      expect(got.pages.length).toBe(2)
    }
    expect(EPUB_LIMITS).toMatchObject({ contents: 10_000, depth: 8, pages: 2_000 })
  })
})

describe('the cover', () => {
  const png = { 'one.xhtml': page('1'), 'art.png': PNG }
  const from = async parts => (await open(parts)).cover()
  it('EPUB 3\'s mark, EPUB 2\'s by id and by file, the guide\'s page and picture, a picture called cover', async () => {
    expect(await from({ files: png, props: { 'art.png': 'cover-image' } })).toBe('OEBPS/art.png')
    expect(await from({ files: png, meta: '<meta name="cover" content="art"/>' })).toBe('OEBPS/art.png')
    expect(await from({ files: png, meta: '<meta name="cover" content="art.png"/>' })).toBe('OEBPS/art.png')
    const guide = href => `<guide><reference type="cover" href="${href}"/></guide>`
    expect(await from({ files: { ...png, 'c/front.xhtml': page('<img src="../gone.png"/><img alt="" src="../art.png"/>') }, guide: guide('c/front.xhtml') })).toBe('OEBPS/art.png')
    expect(await from({ files: { ...png, 'front.xhtml': page('<svg><image xlink:href="art.png"/></svg>') }, guide: guide('front.xhtml') })).toBe('OEBPS/art.png')
    expect(await from({ files: png, guide: guide('art.png') })).toBe('OEBPS/art.png')
    expect(await from({ files: png, root: { 'OEBPS/img/cover-large.jpg': PNG, 'Cover.JPG': PNG } })).toBe('Cover.JPG')
  })
  it('none: not there, not a picture, an SVG file, a broken page', async () => {
    expect(await from({ files: png })).toBe('')
    expect(await from({ files: { ...png, 'cover.svg': '<svg/>', 'cover.xhtml': page('') }, props: { 'cover.svg': 'cover-image' } })).toBe('')
    expect(await from({ files: png, meta: '<meta name="cover" content="nothing"/>', guide: '<guide><reference type="cover" href="one.xhtml"/></guide>', zip: { 'OEBPS/one.xhtml': { dir: { crc: 1 } } } })).toBe('')
  })
})

describe('locks are told and never opened', () => {
  const enc = (way, uri, key = '') => `<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:enc="http://www.w3.org/2001/04/xmlenc#"><enc:EncryptedData><enc:EncryptionMethod Algorithm="${way}"/>${key}<enc:CipherData><enc:CipherReference URI="${uri}"/></enc:CipherData></enc:EncryptedData></encryption>`
  const AES = 'http://www.w3.org/2001/04/xmlenc#aes128-cbc'
  const files = { 'one.xhtml': page('1'), 'cover.png': PNG, 'f.ttf': PNG }
  const E = 'META-INF/encryption.xml'
  for (const [name, want, root, zip] of [
    ['Adobe\'s rights', 'locked:adobe', { 'META-INF/rights.xml': '<adept:rights xmlns:adept="http://ns.adobe.com/adept"/>' }],
    ['Adobe\'s key', 'locked:adobe', { [E]: enc(AES, 'OEBPS/one.xhtml', '<KeyInfo><resource xmlns="http://ns.adobe.com/adept"/></KeyInfo>') }],
    ['Apple', 'locked:apple', { 'META-INF/sinf.xml': '<sinf/>' }],
    ['LCP\'s license', 'locked:lcp', { 'META-INF/license.lcpl': '{}' }],
    ['LCP\'s key', 'locked:lcp', { [E]: enc(AES, 'OEBPS/one.xhtml', '<KeyInfo><RetrievalMethod URI="license.lcpl#/encryption/content_key"/></KeyInfo>') }],
    ['one nobody knows', 'locked:other', { [E]: enc(AES, 'OEBPS/one.xhtml') }],
    ['a list that cannot be read', 'locked:other', { [E]: '<a>'.repeat(100_001) }],
    ['the zip\'s own', 'locked:other', {}, { 'OEBPS/one.xhtml': { dir: { flags: 1 } } }]
  ]) {
    it(name, async () => {
      const book = await open({ files, root, zip })
      expect(book.reason).toBe(want)
      expect(book.details.title).toBe('The Paper Lighthouse')
      expect(await book.cover()).toBe('OEBPS/cover.png')
      expect(await book.contents()).toEqual({ contents: [], pages: [] })
      expect(await code(book.text('OEBPS/one.xhtml'))).toBe(want)
    })
  }

  it('a locked package file or container', async () => {
    expect(await code(open({ root: { [E]: enc(AES, 'OEBPS/book.opf') } }))).toBe('locked:other')
    expect(await code(open({ zip: { 'OEBPS/book.opf': { dir: { flags: 1 } } } }))).toBe('locked:other')
    expect(await code(open({ zip: { 'META-INF/container.xml': { dir: { flags: 1 } } } }))).toBe('locked:other')
  })

  it('scrambled fonts, rights that are not Adobe\'s, a picture of its own: no lock', async () => {
    for (const way of ['http://www.idpf.org/2008/embedding', 'http://ns.adobe.com/pdf/enc#RC']) {
      const book = await open({ files, root: { [E]: enc(way, 'OEBPS/f.ttf'), 'META-INF/rights.xml': '<rights/>' } })
      expect(book.reason).toBe('')
      expect([...book.hidden]).toEqual(['OEBPS/f.ttf'])
      expect(book.fonts).toEqual([])
      expect(await code(book.bytes('OEBPS/f.ttf'))).toBe('locked')
      expect(await code(book.head('OEBPS/f.ttf', 4))).toBe('locked')
      expect(await book.bytes('OEBPS/cover.png')).toEqual(PNG)
      expect(await book.head('OEBPS/cover.png', 2)).toEqual(PNG.slice(0, 2))
      expect(await book.text('OEBPS/one.xhtml')).toContain('1')
    }
    const book = await open({ files, root: { [E]: enc(AES, 'OEBPS/cover.png') + enc(AES, 'nowhere') } })
    expect([book.reason, await book.cover()]).toEqual(['', ''])
    const bad = await open({ files, root: { 'META-INF/rights.xml': 'x' }, zip: { 'META-INF/rights.xml': { dir: { crc: 1 } } } })
    expect(bad.reason).toBe('')
  })
})

describe('the limit on the whole book', () => {
  it('by honest sums: refused from the directory, before anything in the book is read', async () => {
    const lie = { size: 200 * 2 ** 20 }
    const r = reader(epubOf({ files: { 'one.xhtml': 'x', 'two.xhtml': 'y' }, zip: { 'OEBPS/one.xhtml': { dir: lie }, 'OEBPS/two.xhtml': { dir: lie } } }))
    expect(await code(openEpub(r.read, r.size))).toBe('too-large')
    expect(r.asked.length).toBe(1)
    const pictures = epubOf({ files: { 'one.xhtml': 'x', 'a.png': PNG }, zip: { 'OEBPS/a.png': { dir: { size: 300 * 2 ** 20 } } } })
    expect((await openEpub(reader(pictures).read, pictures.length)).spine.length).toBe(1)
  })
  it('by names that lie: chapters called pictures are counted when the package file calls them text', async () => {
    const parts = { files: { 'one.xhtml': 'x' }, items: '<item id="big" href="big.png" media-type="application/xhtml+xml"/>', root: { 'OEBPS/big.png': 'y'.repeat(5000) } }
    expect(await code(open(parts, { text: 4000 }))).toBe('too-large')
    expect(await code(open({ ...parts, items: '<item id="big" href="big.png"/>', spine: ['one', 'big'] }, { text: 4000 }))).toBe('too-large')
  })
  it('by names that lie all the way: counted while reading, each file once', async () => {
    const book = await open({ root: { 'a.bin': 'y'.repeat(2000), 'b.bin': 'z'.repeat(2000) } }, { text: 4500 })
    for (let i = 0; i < 5; i++) expect((await book.text('a.bin')).length).toBe(2000)
    expect(await code(book.text('b.bin'))).toBe('too-large')
  })
  it('by sizes that lie: the file stops at what it claims', async () => {
    const book = await open({ files: { 'one.xhtml': 'x', 'two.xhtml': 'y'.repeat(1e6) }, zip: { 'OEBPS/two.xhtml': { dir: { size: 10 }, head: { size: 10 } } } })
    expect(await code(book.text('OEBPS/two.xhtml'))).toBe('damaged')
    expect(await book.text('OEBPS/one.xhtml')).toBe('x')
  })
})

describe('reads that fail come through as they are', () => {
  it('at every read of opening, contents and cover', async () => {
    const files = { 'one.xhtml': page('1'), 'nav.xhtml': page('<nav epub:type="toc"><ol><li><a href="one.xhtml">1</a></li></ol></nav>') }
    const bytes = epubOf({ files, props: { 'nav.xhtml': 'nav' }, guide: '<guide><reference type="cover" href="one.xhtml"/></guide>',
      root: { 'META-INF/rights.xml': 'x', 'META-INF/encryption.xml': '<encryption/>', 'META-INF/com.apple.ibooks.display-options.xml': '<x/>' } })
    const gone = new Error('the peer left')
    let fine = false
    let n = 0
    for (; !fine; n++) {
      let left = n
      try {
        const book = await openEpub(async (s, len) => { if (left-- <= 0) throw gone; return bytes.slice(s, s + len) }, bytes.length)
        await book.contents()
        await book.cover()
        fine = true
      } catch (err) { expect(err).toBe(gone) }
    }
    expect(n).toBe(9) // eight reads that can fail, then the time all is well
  })
})

describe('paths and text', () => {
  it('resolvePath', () => {
    for (const [base, href, want] of [
      ['OEBPS/text/a.xhtml', '../img/b%20c.png', 'OEBPS/img/b c.png'], ['a.xhtml', './b.xhtml?x=1#h', 'b.xhtml'], ['d/a.xhtml', '#here', 'd/a.xhtml'],
      ['d/a.xhtml', '/b.xhtml', 'b.xhtml'], ['d/a.xhtml', '../../b', null], ['d/a.xhtml', '%2e%2e/%2e%2e/b', null], ['a', '..%2fb', null], ['a', '100%.xhtml', '100%.xhtml'],
      ['a', 'http://x.example/', null], ['a', '//x.example/b', null], ['a', ' javascript:x()', null], ['a', 'data:,x', null], ['a', null, null], ['d/a', '..\\..\\b', 'd/..\\..\\b']
    ]) expect(resolvePath(base, href)?.name ?? null, `${base} ${href}`).toBe(want)
    expect(resolvePath('a', 'b#x%20y%').hash).toBe('x%20y%')
    expect(resolvePath('a', 'b#' + 'x'.repeat(2000)).hash.length).toBe(1000)
  })
  it('a link finds a file whose name keeps its %20, and nothing outside', async () => {
    const book = await open({ root: { 'OEBPS/a%20b.png': PNG, '../up.png': PNG } })
    expect(book.find('OEBPS/one.xhtml', 'a%20b.png')).toEqual({ name: 'OEBPS/a%20b.png', hash: '' })
    expect(book.find('OEBPS/one.xhtml', '../../up.png')).toBe(null)
    expect(book.find('OEBPS/one.xhtml', 'none')).toBe(null)
  })
  it('decodeText', () => {
    const utf16 = (s, big) => new Uint8Array([...s].flatMap(c => big ? [0, c.charCodeAt(0)] : [c.charCodeAt(0), 0]))
    const latin = (enc, ...more) => new Uint8Array([...bytesOf(`<?xml version="1.0" encoding="${enc}"?>`), ...more])
    expect(decodeText(new Uint8Array([0xef, 0xbb, 0xbf, 0x61]))).toBe('a')
    expect(decodeText(new Uint8Array([0xfe, 0xff, 0, 0x61]))).toBe('a')
    expect(decodeText(utf16('<?xml?>'))).toBe('<?xml?>')
    expect(decodeText(utf16('<?xml?>', true))).toBe('<?xml?>')
    expect(decodeText(latin('ISO-8859-1', 0xe9)).endsWith('\u00e9')).toBe(true)
    expect(decodeText(latin('utf-16', 0xc3, 0xa9)).endsWith('\u00e9')).toBe(true)
    expect(decodeText(latin('no-such-thing', 0xc3, 0xa9)).endsWith('\u00e9')).toBe(true)
    expect(decodeText(new Uint8Array(0))).toBe('')
  })
})
