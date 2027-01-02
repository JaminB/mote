// The reader over a stand-in frame: 100 characters are a page. What the browser does with real letters is in
// bookframe.test.js and scripts/book-check.mjs.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createHash } from 'node:crypto'
import { inflateRawSync } from 'node:zlib'
import { El, doc } from './fakedom.js'
import { epubOf, page, spokenEpub } from './bookkit.js'
import { timingOf } from '../js/timingfit.js'
import { createMarkStore } from '../js/markstore.js'
import { putMark, setPlace, takeAway } from '../js/bookmarks.js'
import { database } from './markkit.js'
import { MemStorage } from './storage.js'
import { createDrafts } from '../js/markdraft.js'
import { createSign, SIGN } from '../js/bookstart.js'
import { mountReader } from '../js/reader.js'
import { KEPT_TEXT } from '../js/keptbooks.js'
import { createPair } from '../js/bookspan.js'
import { soundOf } from './pairbooks.js'

const HASH = 'a'.repeat(40)
const ID = { b: HASH, i: 2 }
class Node3 extends El {
  nodeType = 1
  set className (v) { this.attrs.class = v }
  get className () { return this.attrs.class ?? '' }
  get dataset () { return new Proxy({}, { set: (_, k, v) => { this.attrs['data-' + k] = String(v); return true } }) }
  get hidden () { return !!this._hidden }
  set hidden (v) { this._hidden = !!v; if (v) this.attrs.hidden = ''; else delete this.attrs.hidden }
  removeAttribute (k) { delete this.attrs[k] }
  click () { this.dispatch('click', {}) }
}
let root
const flush = async (n = 60) => { for (let i = 0; i < n; i++) await new Promise(resolve => setImmediate(resolve)) }
beforeEach(() => {
  root = doc()
  root.createElement = t => new Node3(t)
  root.createElementNS = (_, t) => new Node3(t)
  root.createTextNode = text => ({ nodeType: 3, text, isText: true })
  vi.stubGlobal('document', root)
  // unpacked at once, not in another thread: then a number of ticks is enough on a busy machine too
  vi.stubGlobal('DecompressionStream', class extends TransformStream {
    constructor () { const all = []; super({ transform: c => { all.push(c) }, flush: c => { c.enqueue(new Uint8Array(inflateRawSync(Buffer.concat(all)))) } }) }
  })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

const PER = 100
const kids = n => n.children ?? []
function fakeFrame (told, log, { hears = true, hides = () => false } = {}) {
  let texts = []; let ids = new Map(); let open = 0
  const walk = n => { if (n.text != null) { texts.push({ at: n.at ?? 0, text: n.text }); return } if (n.attrs?.id) ids.set(n.attrs.id, texts.reduce((a, t) => a + t.text.length, 0)); kids(n).forEach(walk) }
  const length = () => texts.reduce((a, t) => a + t.text.length, 0)
  const from = () => texts[0]?.at ?? 0
  const pages = {
    look: (...a) => log.push(['look', ...a]),
    count: () => Math.max(1, Math.ceil(length() / PER)),
    page: () => open,
    go: (p, slide = false) => { open = Math.max(0, Math.min(p, pages.count() - 1)); log.push(['go', open, slide]); return open },
    first: () => length() ? from() + open * PER : null,
    last: () => length() ? Math.min(from() + length(), from() + (open + 1) * PER) - 1 : null,
    lines: (a, b) => { const top = Math.max(a, from() + open * PER); const end = Math.min(b, from() + (open + 1) * PER); return end > top ? [{ edge: 20, top: top % PER * 6, height: (end - top) * 6, rtl: false }] : [] },
    pageOf: at => Math.floor(Math.max(0, at - from()) / PER),
    pageOfId: id => ids.has('b-' + id) ? Math.floor(ids.get('b-' + id) / PER) : null,
    move: (by, slide) => { if (open + by < 0 || open + by >= pages.count()) return false; pages.go(open + by, slide); return true },
    breaks: () => true,
    linkAt: () => null,
    shotAt: () => null,
    // a character is a pixel wide, a page one line of them
    boxes: (a, b) => { const x0 = Math.max(a, from()); const x1 = Math.min(b, from() + length()); return x1 > x0 ? [{ left: (x0 - from()) % PER, top: 100, width: x1 - x0, height: 20 }].filter(() => Math.floor((x0 - from()) / PER) === open) : [] },
    spot: () => ({ left: 50, top: 60, width: 300, high: 400, x: 0, y: 0, slide: false }),
    laid: () => open + ':' + from(),
    shows: at => length() > 0 && at >= from() && at <= from() + length() && pages.pageOf(at) === open,
    unselect: () => log.push(['unselect']),
    mark: (ranges, chosen) => { if (ranges.length) log.push(['mark', ranges, chosen]) }
  }
  return { hears, pages, destroy: () => log.push(['destroy']), update: () => {}, show: async (tree, source, style) => { texts = []; ids = new Map(); open = 0; walk(tree); log.push(['show', texts.map(t => t.text).join('').trim().slice(0, 12), tree, style]); return hides(log) ? 'hidden' : undefined }, told }
}

const words = (n, c) => c.repeat(n)
const three = { files: { 'one.xhtml': page(`<p>${words(250, 'a')}</p>`), 'two.xhtml': page(`<p>${words(150, 'b')}</p><p id="note">${words(100, 'n')}</p>`), 'three.xhtml': page(`<p>${words(120, 'c')}</p>`), 'nav.xhtml': page('<nav epub:type="toc"><ol><li><a href="one.xhtml">First</a></li><li><a href="two.xhtml">Second</a></li><li><a href="three.xhtml">Third</a></li></ol></nav>') }, props: { 'nav.xhtml': 'nav' }, spine: ['one', 'two', 'three'] }

/** opens a book. over: of env; before(marks): what is stored already; files, whole… */
async function open ({ book = three, bytes = epubOf(book), name = 'The Paper Lighthouse.epub', before = () => {}, over = {}, hears, hides, settle = true, store = new Map(), db = null } = {}) {
  const layer = new Node3('div'); root.body.append(layer)
  let reader = null
  const marks = createMarkStore({ backend: db, onChange: () => reader?.news() }); await marks.load()
  before(marks)
  const session = new Map()
  const sign = createSign({ getItem: k => session.get(k) ?? null, setItem: (k, v) => session.set(k, v), removeItem: k => session.delete(k) })
  const log = []
  const way = { have: bytes.length, size: bytes.length, peers: 2, waited: 1, whole: true, fail: null }
  let frame
  const env = {
    file: { hash: HASH, idx: 2, name, ext: name.split('.').pop(), title: name.replace(/\.\w+$/, ''), torrent: 'Lantern books', size: bytes.length },
    way: () => way,
    read: vi.fn(async (a, n) => bytes.slice(a, a + n)),
    marks,
    texts: { read: async k => store.get(k) ?? null, write: vi.fn(async (k, v) => { store.set(k, v) }) },
    sign,
    digest: async b => createHash('sha256').update(b).digest(),
    timers: { setTimeout: (f, ms) => ms ? setTimeout(f, ms) : setImmediate(f), clearTimeout: t => clearTimeout(t) },
    told: () => true,
    tell: vi.fn(),
    vertical: () => false,
    start: vi.fn(), close: vi.fn(), browse: vi.fn(), showFile: vi.fn(), saveCopy: vi.fn(), onTitle: vi.fn(), onPlace: vi.fn(), onKey: vi.fn(() => true),
    view: { width: () => 400, height: () => 600, still: () => false },
    frame: async (_, { pages: told, onGone }) => { frame = { ...fakeFrame(told, log, { hears, hides }), onGone }; return frame },
    ...over
  }
  reader = mountReader(layer, env)
  const r = {
    layer, marks, session, log, way, env, reader, store,
    get frame () { return frame },
    at: () => reader.at(),
    $: s => layer.querySelector(s),
    text: s => layer.querySelector(s)?.textContent,
    button: label => layer.querySelectorAll('button').find(b => b.textContent === label),
    press: async (...names) => { for (const n of names) { reader.act(n); await flush() } },
    tell: async ev => { const was = frame.told(ev); await flush(); return was },
    place: () => marks.read(ID)?.own?.slice(0, 2)
  }
  if (settle) await flush()
  return r
}

describe('a book opens', () => {
  it('and says so once it stands, and what could not be kept is said at the foot', async () => {
    const opened = vi.fn(async () => KEPT_TEXT.large)
    const r = await open({ over: { opened } })
    expect([opened.mock.calls, r.text('.rmid'), r.layer.textContent.includes(KEPT_TEXT.large)]).toEqual([[['The Paper Lighthouse']], '', true])
    r.button('fine').click()
    expect(r.layer.textContent.includes(KEPT_TEXT.large)).toBe(false)
    const quiet = vi.fn(async () => undefined)
    const q = await open({ over: { opened: quiet } })
    expect([quiet.mock.calls.length, q.at().card]).toEqual([1, null])
  })
  it('is not told as opened when it cannot be read', async () => {
    const opened = vi.fn()
    await open({ bytes: new Uint8Array([1, 2, 3, 4]), over: { opened } })
    expect(opened).not.toHaveBeenCalled()
  })
  it('at its first page, with its title, and writes nothing by that', async () => {
    const r = await open()
    expect(r.at()).toMatchObject({ open: true, item: 0, piece: 0, page: 0, place: 0, percent: 0, counted: true, card: null, controls: false })
    expect([r.text('.rhead'), r.text('.rfoot'), r.env.onTitle.mock.calls]).toEqual(['The Paper Lighthouse', 'Firstunder 1 min left in the chapter', [['The Paper Lighthouse']]])
    expect([r.marks.read(ID), r.env.start.mock.calls.length, r.$('.rmid').hidden]).toEqual([null, 1, true])
    expect(r.store.get(HASH + ':2')).toMatchObject({ v: 1, n: 620, s: [250, 250, 120], toc: [[0, 'First', 0], [0, 'Second', 250], [0, 'Third', 500]] })
    expect(r.session.size).toBe(0)
  })
  it('the sign stands until it is open and counted', async () => {
    const r = await open({ settle: false }); await new Promise(resolve => setImmediate(resolve))
    expect(r.session.get(SIGN)).toBe(HASH + ':2')
    await flush(); expect(r.session.size).toBe(0)
  })
  it('a book that broke the page is opened only when that is asked for', async () => {
    const r = await open({ over: { crashed: true } })
    expect([r.text('.rmid'), r.env.read.mock.calls.length, root.activeElement]).toEqual(['×The Paper LighthouseThis book did not open last time.try againshow the file', 0, r.button('try again')])
    r.button('show the file').click(); expect(r.env.showFile).toHaveBeenCalled()
    r.button('try again').click(); await flush(); expect(r.at().open).toBe(true)
  })
  it('waits until all of it is here, and says what it waits for', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      let t = 0
      const r = await open({ settle: false, over: { now: () => t, again: KEPT_TEXT.again } })
      r.way.whole = false; Object.assign(r.way, { size: 1000, have: 400 })
      // the first look is made at once: again for a fresh one
      r.reader.destroy()
      const layer = new Node3('div'); root.body.append(layer)
      const again = mountReader(layer, { ...r.env })
      vi.advanceTimersByTime(500); expect(layer.querySelector('.rmid').textContent).toBe('')
      t = 700; vi.advanceTimersByTime(500)
      const mid = () => layer.querySelector('.rmid').textContent
      expect(mid()).toBe('×The Paper Lighthousefetching the book400 of 1000 B · from 2 peersIt opens when all of it is here. go on browsing and Mote tells you.Without the bridge, Mote keeps the books you open in this browser, up to 64 MB in all.')
      expect(layer.querySelector('.rway i').style.width).toBe('40.0%')
      const go = layer.querySelectorAll('button').find(b => b.textContent === 'go on browsing')
      go.click(); expect(r.env.browse).toHaveBeenCalled()
      r.way.have = 500; vi.advanceTimersByTime(500)
      expect([layer.querySelector('.rway i').style.width, go.isConnected]).toEqual(['50.0%', true]) // not drawn anew under a focus
      r.way.fail = 'Could not connect.'; vi.advanceTimersByTime(500)
      expect(mid()).toContain('stoppedCould not connect.try again')
      r.env.start.mockImplementation(() => { r.way.fail = null })
      layer.querySelectorAll('button').find(b => b.textContent === 'try again').click(); vi.advanceTimersByTime(500)
      expect(mid()).toContain('fetching the book')
      again.destroy()
    } finally { vi.useRealTimers() }
  })
})

describe('what cannot be read', () => {
  const why = async o => { const r = await open(o); return [r.$('.rmid h2')?.textContent, r] }
  it('says what it is, by its name or by what is in it', async () => {
    const [format, a] = await why({ name: 'Notes.azw3' })
    expect([format, a.env.read.mock.calls.length, a.env.start.mock.calls.length]).toEqual(['Mote cannot read this kind of book yet.', 0, 0])
    a.button('save a copy').click(); expect(a.env.saveCopy).toHaveBeenCalled()
    expect((await why({ bytes: new TextEncoder().encode('<html>not a book at all, whatever it says</html>') }))[1].text('.rmid')).toContain('It is not an EPUB inside')
    expect((await why({ bytes: epubOf({ ...three, root: { 'META-INF/container.xml': null } }) }))[1].text('.rmid')).toContain('list of chapters')
    const [locked, b] = await why({ book: { ...three, root: { 'META-INF/rights.xml': '<r xmlns="http://ns.adobe.com/adept"/>' } } })
    expect([locked, b.session.size, b.at().open]).toEqual(['This book is locked by its seller.', 0, false])
    expect((await why({ over: { file: { hash: HASH, idx: 2, name: 'a.epub', ext: 'epub', title: 'a', size: 2 * 1024 ** 3 } } }))[0]).toBe('This book is too large to open here.')
  })
  it('a chapter that is not in the file: the rest can be read', async () => {
    const book = { files: { 'one.xhtml': page('<p>one</p>'), 'gone.xhtml': null, 'two.xhtml': page('<p>two</p>') } }
    const [title, r] = await why({ book })
    expect([title, r.text('.rmid')]).toEqual(['This file is not a whole book.', expect.stringContaining('Chapter 2 is not in the file.')])
    r.button('read the rest').click(); await flush()
    expect(r.at()).toMatchObject({ open: true, item: 0 })
    await r.press('next'); expect(r.log.filter(x => x[0] === 'show').at(-1)[1]).toBe('This chapter')
    await r.press('next'); expect(r.at().item).toBe(2)
  })
  it('fixed pages are shown when that is asked for', async () => {
    const [title, r] = await why({ book: { ...three, meta: '<dc:title>Plates</dc:title><meta property="rendition:layout">pre-paginated</meta>' } })
    expect(title).toBe('This book is made of fixed pages.')
    r.button('open it so').click(); await flush(); expect(r.at().open).toBe(true)
  })
  it('a read that fails says so, and trying again reads again', async () => {
    const r = await open({ over: { read: vi.fn(async () => { throw new Error('offline') }) } })
    expect(r.$('.rmid h2').textContent).toBe('This book could not be read just now.')
    await r.press('right'); expect(root.activeElement).toBe(r.button('show the file'))
    await r.press('left', 'ok'); expect(r.env.start).toHaveBeenCalledTimes(2)
    expect([r.reader.act('next'), r.reader.act('escape'), r.env.close.mock.calls.length]).toEqual([false, true, 1])
  })
  it('a frame that went elsewhere ends it', async () => {
    const r = await open(); r.frame.onGone(); await flush()
    expect([r.at().open, r.$('.rmid h2').textContent]).toEqual([false, 'This book could not be read just now.'])
  })
})

describe('turning', () => {
  it('goes through the pages, the chapters and back; each turn is said and kept', async () => {
    const r = await open()
    await r.press('right'); expect([r.at().page, r.at().place, r.place(), r.text('.sr')]).toEqual([1, 100, [100, 620], 'First, 16 %'])
    expect(r.log.at(-1)).toEqual(['go', 1, true])
    await r.press('next', 'next'); expect(r.at()).toMatchObject({ item: 1, page: 0, place: 250 })
    await r.press('left'); expect(r.at()).toMatchObject({ item: 0, page: 2, place: 200 })
    await r.press('prev', 'prev', 'prev'); expect(r.at()).toMatchObject({ item: 0, page: 0, place: 0 })
  })
  it('does not slide where less motion is asked for', async () => {
    const r = await open({ over: { view: { width: () => 400, height: () => 600, still: () => true } } })
    await r.press('right'); expect(r.log.at(-1)).toEqual(['go', 1, false])
  })
  it('a press, a swipe, a wheel and a key in the book', async () => {
    const r = await open()
    await r.tell({ type: 'press', x: 390, width: 400 }); expect(r.at().page).toBe(1)
    await r.tell({ type: 'press', x: 10, width: 400 }); expect(r.at().page).toBe(0)
    await r.tell({ type: 'swipe', dx: -90, dy: 3, ms: 200 }); expect(r.at().page).toBe(1)
    await r.tell({ type: 'swipe', dx: 3, dy: 90, ms: 200 }); expect(r.at().page).toBe(1)
    await r.tell({ type: 'wheel', dx: 0, dy: 120, mode: 0 }); expect(r.at().page).toBe(2)
    expect([await r.tell({ type: 'key', key: 'x' }), r.env.onKey.mock.calls]).toEqual([true, [[{ type: 'key', key: 'x' }]]])
    await r.tell({ type: 'moved' }); expect(await r.tell({ type: 'else' })).toBe(false)
  })
  it('a book from right to left: the left side is next', async () => {
    const r = await open({ book: { ...three, spineAttrs: 'page-progression-direction="rtl"' } })
    await r.tell({ type: 'press', x: 10, width: 400 }); expect(r.at().page).toBe(1)
    await r.press('right'); expect(r.at().page).toBe(0)
    expect(r.log.find(x => x[0] === 'look')[3]).toMatchObject({ rtl: true })
  })
  it('by chapter: back goes to the start of this one first', async () => {
    const r = await open()
    await r.press('far-right'); expect(r.at().place).toBe(250)
    await r.press('next', 'far-left'); expect(r.at().place).toBe(250)
    await r.press('far-left', 'far-left'); expect(r.at().place).toBe(0)
    await r.press('chapter-next', 'chapter-next', 'chapter-next'); expect(r.at().place).toBe(500)
  })
  it('passes what is empty or stands outside the order', async () => {
    const r = await open({ book: { files: { 'one.xhtml': page('<p>one</p>'), 'blank.xhtml': page('<p> </p>'), 'aside.xhtml': page('<p>aside</p>'), 'two.xhtml': page('<p>two</p>') }, spine: ['one', 'blank', { id: 'aside', more: 'linear="no"' }, 'two'] } })
    await r.press('next'); expect(r.at().item).toBe(3)
    await r.press('prev'); expect(r.at().item).toBe(0)
  })
  it('a picture as a page, and an SVG file drawn in its place', async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 9 9"><rect width="4" height="4"/></svg>'
    const r = await open({ book: { files: { 'one.xhtml': page('<p><img src="a.svg"/></p>'), 'a.svg': svg, 'plate.png': new Uint8Array(30) }, spine: ['one', 'plate'] } })
    const trees = () => r.log.filter(x => x[0] === 'show').map(x => JSON.stringify(x[2]))
    expect(trees()[0]).toContain('"rect"')
    await r.press('next'); expect(trees().at(-1)).toContain('"pic":"OEBPS/plate.png"')
    expect(r.at()).toMatchObject({ place: 0, percent: null })
  })
  it('a key held down does not pile up turns', async () => {
    const r = await open(); for (let i = 0; i < 20; i++) r.reader.act('next')
    await flush(); expect(r.at()).toMatchObject({ item: 1, page: 0 })
  })
})

describe('the controls and the cards', () => {
  it('come with the middle, go with a page, and are walked with the arrows', async () => {
    const r = await open()
    await r.tell({ type: 'press', x: 200, width: 400 }); expect([r.at().controls, r.$('.rbar').textContent]).toEqual([true, '‹The Paper LighthouseFirstcontentssearchtype⋯'])
    await r.tell({ type: 'press', x: 390, width: 400 }); expect([r.at().controls, r.at().page]).toEqual([false, 0]) // it only puts them away
    await r.press('up'); expect([r.at().controls, root.activeElement.textContent]).toEqual([true, 'previous chapter'])
    await r.press('right'); expect(root.activeElement.textContent).toBe('next chapter')
    await r.press('ok'); expect(r.at().place).toBe(250)
    await r.press('down'); expect([r.at().controls, root.activeElement]).toEqual([false, r.layer])
    await r.press('ok'); expect(r.at().controls).toBe(true)
    await r.press('escape'); expect([r.at().controls, r.env.close.mock.calls.length]).toEqual([false, 0])
    await r.press('escape'); expect(r.env.close).toHaveBeenCalled()
  })
  it('a mouse that rests at an edge brings them, and away from it they go', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const r = await open({ over: { timers: { setTimeout: (f, ms) => ms ? setTimeout(f, ms) : setImmediate(f), clearTimeout: t => clearTimeout(t) } } })
      r.frame.told({ type: 'move', y: 5, height: 600 }); r.frame.told({ type: 'move', y: 300, height: 600 }); vi.advanceTimersByTime(300)
      expect(r.at().controls).toBe(false)
      r.frame.told({ type: 'move', y: 595, height: 600 }); vi.advanceTimersByTime(300); expect(r.at().controls).toBe(true)
      r.frame.told({ type: 'move', y: 300, height: 600 }); vi.advanceTimersByTime(3000)
      r.$('.rbar').dispatch('pointerenter', {}); vi.advanceTimersByTime(9000); expect(r.at().controls).toBe(true)
      r.$('.rbar').dispatch('pointerleave', { pointerType: 'mouse' }); vi.advanceTimersByTime(5000); expect(r.at().controls).toBe(false)
    } finally { vi.useRealTimers() }
  })
  it('the first book says how to turn, once', async () => {
    const r = await open({ over: { told: () => false } })
    expect(r.text('.rcard')).toBe('Press a side to turn the page, the middle for everything else. The arrow keys and the space bar turn too. This is said once.fine')
    await r.press('next'); expect([r.at().card, r.env.tell.mock.calls.length, r.at().page]).toEqual([null, 1, 1])
    const s = await open({ over: { told: () => false } }); await s.press('up'); expect(root.activeElement).toBe(s.button('fine'))
    await s.press('ok'); expect([s.at().card, s.env.tell.mock.calls.length, root.activeElement]).toEqual([null, 1, s.layer])
  })
  it('about this file', async () => {
    const r = await open({ over: { again: true } })
    r.$('[data-k=about]').click()
    expect(r.text('.rcard')).toContain('The Paper Lighthouse.epub')
    expect(r.text('.rcard')).toContain('from the torrent “Lantern books”')
    expect([r.at().card, r.reader.controlled()]).toEqual(['about', true])
    await r.press('next'); expect(r.at().page).toBe(0) // a card that waits for an answer: no page turns under it
    await r.tell({ type: 'press', x: 390, width: 400 }); expect([r.at().card, r.at().page]).toEqual([null, 0])
  })
  it('a link inside the book is a jump; one to the web is asked about', async () => {
    const r = await open()
    await r.tell({ type: 'link', to: 'OEBPS%2Ftwo.xhtml#note', out: null }); expect(r.at()).toMatchObject({ item: 1, page: 1, place: 350 })
    expect(r.marks.read(ID).j.map(x => x[0])).toEqual([0])
    await r.tell({ type: 'link', to: '#', out: null }); expect(r.at()).toMatchObject({ item: 1, page: 0 })
    await r.tell({ type: 'link', to: 'nowhere.xhtml#', out: null }); await r.tell({ type: 'link', to: 'bad', out: null })
    await r.tell({ type: 'link', to: null, out: 'https://example.org/a?b' })
    const a = r.$('.rcard a')
    expect([r.$('.rcard h3').textContent, a.attrs.href, a.attrs.rel, a.attrs.target]).toEqual(['Open example.org in your browser?', 'https://example.org/a?b', 'noopener noreferrer', '_blank'])
    await r.press('escape'); expect(r.at().card).toBe(null)
  })
  it('a browser whose frame tells nothing gets a pane above it', async () => {
    const r = await open({ hears: false })
    const pane = r.$('.rplate')
    pane.dispatch('click', { clientX: 390, clientY: 9, target: pane }); await flush()
    expect(r.at().page).toBe(1)
  })
})

describe('the place', () => {
  const at = (c, n = 620, f = '') => m => m.change(ID, d => ({ ...d, f, pos: [c, n, 1700000000] }))
  it('opens where it was left, counted or not, and the same page after the window changed', async () => {
    const r = await open({ before: at(350) })
    expect([r.at().item, r.at().page, r.at().place, r.place()]).toEqual([1, 1, 350, [350, 620]])
    expect(r.marks.read(ID).f).toMatch(/^[0-9a-f]{32}$/)
    const s = await open({ before: at(375), store: r.store }); expect(s.at()).toMatchObject({ item: 1, page: 1, place: 375 }) // the word itself, not the page's first
    s.reader.fit(); await flush(); expect(s.at()).toMatchObject({ page: 1, place: 375 })
    expect(s.env.texts.write).not.toHaveBeenCalled()
  })
  it('of another text it is a share, said as that, and not written before a turn', async () => {
    for (const store of [new Map(), (await open()).store]) {
      const r = await open({ before: at(300, 1240, 'f'.repeat(32)), store: new Map(store) })
      expect([r.at().place, r.at().card, r.text('.rcard p')]).toEqual([store.size ? 150 : 150, 'about', 'This book changed since you read it, so this is about where you were.'])
      expect(r.place()).toEqual([300, 1240])
      await r.press('next'); expect(r.place()).toEqual([200, 620])
    }
  })
  it('another device\'s place is taken where this one has none, and said', async () => {
    const other = m => m.applyRemote([{ h: '_bmabcdefghijkl', u: 1700000000000, k: 1, b: HASH, i: 2, f: '', ti: '', au: '', pos: [260, 620, 1700000000] }])
    const r = await open({ before: other })
    expect([r.at().place, r.text('.rcard')]).toEqual([260, 'This device had no place in this book, so it opened where another device was: Second.start at the beginningfine'])
    expect(r.marks.read(ID).own).toBe(null)
    r.button('start at the beginning').click(); await flush(); expect(r.at().place).toBe(0)
  })
  it('the same words in another copy are offered, never taken', async () => {
    const long = { files: { 'one.xhtml': page(`<p>${words(1500, 'a')}</p>`) } }
    const first = await open({ book: long }); const { f } = first.store.get(HASH + ':2')
    const copy = m => m.change({ b: 'b'.repeat(40), i: 0 }, d => ({ ...d, f, pos: [700, 1500, 1700000000] }))
    const r = await open({ book: long, before: copy })
    expect([r.at().place, r.text('.rcard p')]).toEqual([0, 'You have read these words before, in another copy of this book: a place.'])
    r.button('use them').click(); await flush(); expect([r.at().place, r.place()]).toEqual([700, [700, 1500]])
    const s = await open({ book: long, before: copy }); s.button('start fresh').click(); await flush()
    expect([s.at().card, s.marks.read(ID).s[0], s.marks.read(ID).place]).toEqual([null, f, null])
  })
  it('the same words in another copy: **use them** brings the marks as well, once, and the other copy keeps its own', async () => {
    const long = { files: { 'one.xhtml': page(`<p>${words(1500, 'a')}</p>`) } }
    const { f } = (await open({ book: long })).store.get(HASH + ':2')
    const OTHER = { b: 'b'.repeat(40), i: 0 }
    const before = m => m.change(OTHER, d => putMark(putMark({ ...d, f, pos: [700, 1500, 1700000000] }, { id: 'mark0001', kind: 1, c0: 300, c1: 300 }, 1.7e12).doc, { id: 'mark0002', kind: 2, c0: 710, c1: 730, quote: 'aaa', note: 'why' }, 1.7e12).doc)
    const db = database(); const r = await open({ book: long, before, db })
    expect(r.text('.rcard p')).toContain('in another copy of this book')
    r.button('use them').click(); await flush()
    expect([r.at().place, r.marks.read(ID).m.map(x => [x[0], x[2], x[6]])]).toEqual([700, [['mark0001', 300, undefined], ['mark0002', 710, 'why']]])
    expect([r.$('.rmarks').querySelectorAll('i').length, r.marks.read(OTHER).m.length]).toEqual([1, 2])
    r.marks.change(ID, d => takeAway(d, [{ id: 'mark0002', at: d.m[1][4] }], Date.now()).doc); await r.marks.settled()
    expect([r.marks.read(ID).m.length, r.marks.read(OTHER).m.length]).toEqual([1, 2])
    const again = await open({ book: long, db }); expect([again.at().card, again.marks.read(ID).m.length]).toEqual([null, 1])
  })
  it('where the library has a page for the book, its buttons lead there', async () => {
    const words = 'the book\u2019s page'; const over = { fileWords: words }
    const tried = async r => { expect(r.text('.rmid') + r.text('.rcard')).not.toContain('show the file'); r.button(words).click(); expect(r.env.showFile).toHaveBeenCalledTimes(1) }
    await tried(await open({ over: { ...over, crashed: true } }))
    await tried(await open({ over, bytes: new Uint8Array(50) }))
    const end = await open({ over, before: at(480) })
    for (let i = 0; i < 3; i++) await end.press('next')
    await tried(end)
    const about = await open({ over }); about.$('[data-k=about]').click()
    await tried(about)
  })
  it('turning to the last page finishes it; the end sheet says so, and can take it back', async () => {
    const r = await open({ before: at(480) })
    await r.press('next'); expect(r.marks.read(ID).w).toBe(null)
    await r.press('next'); expect(r.marks.read(ID).w[0]).toBe(1)
    await r.press('next'); expect([r.at().card, r.text('.rcard')]).toEqual(['end', 'The Paper Lighthousefinishednot finishedshow the fileback to the page'])
    r.button('not finished').click(); expect(r.marks.read(ID).w[0]).toBe(0)
    r.button('mark finished').click(); expect(r.marks.read(ID).w[0]).toBe(1)
    expect([r.layer.attrs['data-end'], r.text('.rfoot')]).toEqual(['', 'Thirdunder 1 min left in the chapter'])
    r.button('back to the page').click(); expect([r.at().card, r.layer.attrs['data-end']]).toEqual([null, undefined])
    await r.press('next', 'prev'); expect([r.at().card, r.at().percent]).toEqual([null, 100])
    await r.press('next'); r.$('.rstage').click(); r.$('.rstage').dispatch('click', { target: r.$('.rstage') }); expect(r.at().card).toBe(null)
    await r.press('prev'); expect(r.at().percent).toBe(80)
  })
  it('what waits is written when the reader goes, and the sign with it', async () => {
    const r = await open()
    await r.press('next', 'next'); expect(r.place()).toEqual([100, 620]) // the second within five seconds waits
    r.reader.leave(); expect(r.place()).toEqual([200, 620])
    await r.press('prev'); r.reader.destroy(); r.reader.destroy()
    expect([r.place(), r.layer.children.length, r.session.size]).toEqual([[100, 620], 0, 0])
  })
  it('says it when places are kept in memory only, and that upright lines are level here', async () => {
    const r = await open({ over: { memory: true }, book: { ...three, spineAttrs: 'page-progression-direction="rtl"', meta: '<dc:title>x</dc:title><dc:language>ja</dc:language>' } })
    expect(r.text('.rcard')).toContain('storage did not open')
    await r.press('next'); expect(r.text('.rcard p')).toBe('This book is set in vertical lines. Mote shows it in horizontal lines for now.')
  })
})

describe('the end of the book', () => {
  it('is 100 % on its last page, in a short book too', async () => {
    const r = await open({ book: { files: { 'one.xhtml': page('<p>one</p>'), 'two.xhtml': page(`<p>${words(130, 't')}</p>`), 'blank.xhtml': page('<p> </p>') } } })
    expect(r.at().percent).toBe(0)
    await r.press('next'); expect(r.at().percent).toBeLessThan(10)
    await r.press('next'); expect([r.at().percent, r.text('.sr').endsWith('100 %')]).toEqual([100, true])
    r.reader.fit(); await flush(); expect(r.at().percent).toBe(100)
    const one = await open({ book: { files: { 'one.xhtml': page('<p>one</p>') } } }); expect(one.at().percent).toBe(100)
  })
})

const nav = (...list) => page(`<nav epub:type="toc"><ol>${list.join('')}</ol></nav>`) + ''
const long = { files: { 'one.xhtml': page(`<p>${words(3000, 'a')}</p>`), 'two.xhtml': page(`<p>${words(3000, 'b')}</p>`), 'nav.xhtml': nav('<li><a href="one.xhtml">First</a></li>', '<li><a href="two.xhtml">Second</a></li>') }, props: { 'nav.xhtml': 'nav' }, spine: ['one', 'two'] }
const held = (first = {}) => { const m = { read: first.read, speed: first.speed }; return { m, read: () => m.read, write: t => { m.read = t }, speed: () => m.speed, setSpeed: n => { m.speed = n } } }

describe('type and paper', () => {
  it('every press changes the page in place, with the same words on it, and is kept', async () => {
    const prefs = held()
    const r = await open({ book: { ...long, meta: '<dc:title>Lamps</dc:title><dc:language>en</dc:language>' }, over: { prefs, view: { width: () => 1280, height: () => 800, still: () => false } } })
    await r.press('next', 'next')
    const place = r.at().place; const stored = r.place()
    await r.press('type')
    expect([r.at().card, r.$('.rcard').attrs.class]).toEqual(['type', 'rcard sheet type'])
    const look = () => r.log.filter(x => x[0] === 'look').at(-1)
    for (const [label, want] of [['sepia', 'paper=sepia'], ['sans', 'letters=sans;paper=sepia'], ['open', 'letters=sans;paper=sepia;lines=open'], ['wide', 'letters=sans;paper=sepia;lines=open;margins=wide'], ['one', 'letters=sans;paper=sepia;lines=open;margins=wide;cols=one']]) {
      r.button(label).click(); await flush()
      expect([prefs.m.read, r.at().place]).toEqual([want, place])
    }
    expect([r.layer.attrs['data-paper'], look()[2].bg, look()[1].cols]).toEqual(['sepia', '#f0e6cf', 1])
    await r.press('larger'); expect([look()[1].size, prefs.m.read]).toEqual([22, expect.stringContaining('size=4')])
    await r.press('smaller', 'smaller'); expect(look()[1].size).toBe(18)
    r.button('back to Mote’s choice').click(); await flush()
    expect([prefs.m.read, look()[1].size, look()[1].cols]).toEqual(['', 20, 2])
    r.button('one long page').click(); await flush()
    expect([look()[3].long, prefs.m.read, r.button('two')]).toEqual([true, 'turn=long', undefined])
    const even = () => r.$('.rcard').querySelectorAll('button').find(b => b.attrs.role === 'switch')
    const was = even().attrs['aria-checked']
    even().click(); await flush(); expect(even().attrs['aria-checked']).not.toBe(was)
    await r.press('type'); expect(r.at().card).toBe(null)
    expect(r.place()).toEqual(stored) // choosing writes nothing of the place
  })
  it('a book without a language keeps a ragged edge and says why', async () => {
    const r = await open({ book: { ...long, meta: '<dc:title>Nameless</dc:title>' } })
    await r.press('type')
    const toggle = r.$('.rcard').querySelectorAll('button').find(b => b.attrs.role === 'switch')
    expect([toggle.attrs.disabled != null, r.text('.rwhy')]).toEqual([true, 'This book does not say its language, so words cannot be broken, and the right edge stays ragged.'])
    await r.tell({ type: 'press', x: 10, width: 400 }); expect([r.at().card, r.at().page]).toEqual([null, 0])
  })
  it('the window changes while the panel is open, and it is drawn again', async () => {
    const r = await open(); await r.press('type'); r.reader.fit(); await flush()
    expect(r.at().card).toBe('type')
  })
  it('a press on either side turns forward when chosen', async () => {
    const r = await open({ book: long, over: { prefs: held({ read: 'forward=1;slide=0' }) } })
    await r.tell({ type: 'press', x: 10, width: 400 }); expect([r.at().page, r.log.at(-1)]).toEqual([1, ['go', 1, false]])
  })
})

describe('the book’s own layout and letters', () => {
  const styled = { ...long, files: { ...long.files, 'one.xhtml': long.files['one.xhtml'].replace('<title>', '<link rel="stylesheet" href="s.css"/><title>').replace('<p>', '<p style="float:none">'), 's.css': '@font-face{font-family:f;src:url(f.ttf)}p{margin-left:2em;font-family:f}', 'f.ttf': 'x' } }
  const keep = (first, lay = false) => { const p = held({ read: first }); return Object.assign(p, { lay: () => lay, setLay: vi.fn() }) }
  const last = (r, what) => r.log.filter(x => x[0] === what).at(-1)
  const toggle = r => r.$('.rcard').querySelectorAll('button').find(b => b.attrs['data-k'] === 'layout')
  it('off at first: no sheet is read and nothing of it reaches the page', async () => {
    const r = await open({ book: styled, over: { prefs: keep() } })
    expect([last(r, 'show')[3], last(r, 'look')[3].own]).toEqual([null, { layout: false, letters: false, colors: false }])
    expect(r.$('.rcard').textContent).toBe('')
  })
  it('the switch changes the page in place, with the same words on it, and is kept for this book', async () => {
    const prefs = keep()
    const r = await open({ book: styled, over: { prefs } })
    await r.press('next', 'next', 'type')
    const place = r.at().place; const stored = r.place()
    expect(toggle(r).attrs['aria-checked']).toBe('false')
    toggle(r).click(); await flush()
    expect([r.at().place, r.place(), prefs.setLay.mock.calls, prefs.m.read, toggle(r).attrs['aria-checked'], r.at().card]).toEqual([place, stored, [[true]], '', 'true', 'type'])
    expect([last(r, 'look')[3].own.layout, last(r, 'show')[3].layout]).toEqual([true, '#own p{margin-left:2em}\n#own#own .m-0{float:none}'])
    r.button('back to Mote’s choice').click(); await flush()
    expect([prefs.setLay.mock.calls.at(-1), last(r, 'show')[3], r.at().place]).toEqual([[false], null, place])
  })
  it('on from the start where it was chosen; colors on light paper alone', async () => {
    const r = await open({ book: styled, over: { prefs: keep('paper=paper', true) } })
    expect([last(r, 'look')[3].own, last(r, 'show')[3].faces]).toEqual([{ layout: true, letters: false, colors: true }, [{ name: 'OEBPS/f.ttf', family: 'm-f1', weight: 'normal', style: 'normal', range: '' }]])
  })
  it('book’s own letters are offered where the book has some, and mean serif elsewhere', async () => {
    const r = await open({ book: styled, over: { prefs: keep() } })
    await r.press('type'); r.button('book\u2019s own').click(); await flush()
    expect([last(r, 'look')[3].own.letters, last(r, 'show')[3].fonts, r.button('book\u2019s own').attrs['aria-pressed']]).toEqual([true, '#own p{font-family:"m-f1",var(--face)}', 'true'])
    const other = await open({ book: long, over: { prefs: keep('letters=own') } })
    await other.press('type')
    expect([last(other, 'look')[3].own.letters, other.button('book\u2019s own'), other.button('serif').attrs['aria-pressed']]).toEqual([false, undefined, 'true'])
  })
  it('a layout that hides the words is turned off for this book, with a line', async () => {
    const prefs = keep('', true)
    const r = await open({ book: styled, over: { prefs }, hides: log => log.filter(x => x[0] === 'look').at(-1)[3].own.layout })
    expect([r.at().card, r.text('.rcard'), prefs.setLay.mock.calls, last(r, 'show')[3], r.at().place]).toEqual(['lay', 'This book’s own layout hides its words, so Mote shows them in its own.', [[false]], null, 0])
  })
  it('presses one after the other end at the last one', async () => {
    const r = await open({ book: styled, over: { prefs: keep() } })
    await r.press('type')
    for (let i = 0; i < 5; i++) toggle(r).click()
    await flush(); expect(last(r, 'show')[3].layout).toContain('margin-left')
  })
})

describe('the foot line', () => {
  const open2 = (prefs, o = {}) => open({ book: long, over: { prefs, ...o } })
  it('says the time, and a press goes to the next form', async () => {
    const prefs = held()
    const r = await open2(prefs)
    const foot = () => r.$('.rfoot').querySelectorAll('button').find(b => b.attrs['data-k'] === 'foot')
    expect(foot().textContent).toBe('about 2 min left in the chapter')
    foot().click(); await flush(); expect([foot().textContent, prefs.m.read]).toEqual(['about 4 min left in the book', 'foot=book'])
    foot().click(); await flush(); expect(foot().textContent).toBe('0 %') // no printed pages
    foot().click(); await flush(); expect([foot().textContent, foot().attrs['aria-label']]).toEqual(['', 'at the foot: nothing. Press for the next.'])
    foot().click(); await flush(); expect(prefs.m.read).toBe('')
  })
  it('the printed page, where the book has them', async () => {
    const book = { ...long, files: { ...long.files, 'nav.xhtml': page('<nav epub:type="toc"><ol><li><a href="one.xhtml">First</a></li></ol></nav><nav epub:type="page-list"><ol><li><a href="one.xhtml">212</a></li></ol></nav>') } }
    const r = await open({ book, over: { prefs: held({ read: 'foot=page' }) } })
    expect(r.text('.rfoot')).toBe('Firstpage 212 of the print')
    expect(r.$('.rmeta').textContent).toContain('0 %')
  })
  it('learns how fast the pages are read, and then no longer says about', async () => {
    const prefs = held(); let t = 0
    const r = await open2(prefs, { now: () => t })
    for (let i = 0; i < 10; i++) { t += 10000; await r.press('next') }
    expect([prefs.m.speed, r.$('.rfoot').textContent]).toEqual([100, expect.not.stringContaining('about')])
  })
})

describe('contents, the line for the whole book and the way back', () => {
  const back = r => r.$('.rfoot').querySelectorAll('button').find(b => b.attrs['data-k'] === 'way')
  it('lists the chapters with their time, says where you are, and jumps with a way back', async () => {
    const r = await open({ book: long })
    await r.press('contents')
    expect(r.$('.rcard').textContent).toBe('×contentsbookmarkshighlightsFirstyou are here · 2 min leftSecond2 min')
    r.button('Second2 min').click(); await flush()
    expect([r.at().place, r.at().card, back(r).hidden, back(r).textContent]).toEqual([3000, null, false, '‹ back to First, where you were'])
    await r.press('next', 'next'); expect(back(r).hidden).toBe(false)
    await r.press('next'); expect(back(r).hidden).toBe(true) // three pages from the new place
    await r.press('way'); expect([r.at().place, r.reader.act('way')]).toEqual([0, false])
    await r.press('contents', 'contents'); expect(r.at().card).toBe(null)
  })
  it('pressing the offer goes back and leaves no new one', async () => {
    const r = await open({ book: long })
    await r.press('chapter-next')
    back(r).click(); await flush()
    expect([r.at().place, back(r).hidden]).toEqual([0, true])
  })
  it('the ways back of the book’s document survive a reload', async () => {
    const before = m => m.change(ID, d => ({ ...d, pos: [3000, 6000, 1000], j: [[100, 1000]] }))
    const r = await open({ book: long, before })
    expect([r.at().place, back(r).hidden]).toEqual([3000, false])
    await r.press('way'); expect(r.at().place).toBe(100)
    const later = await open({ book: long, before: m => m.change(ID, d => ({ ...d, pos: [3000, 6000, 9000], j: [[100, 1000]] })) })
    expect(back(later).hidden).toBe(true) // pages were turned since
    await later.press('way'); expect(later.at().place).toBe(100) // and the key still goes
  })
  it('the line moves the page only when let go', async () => {
    const r = await open({ book: long })
    await r.tell({ type: 'press', x: 200, width: 400 })
    const range = r.$('.rsl').querySelectorAll('input')[0]
    range.value = '750'; range.dispatch('input', {})
    expect([r.at().place, r.text('.rbubble'), r.$('.rbubble').hidden]).toEqual([0, 'Second · 75 %', false])
    range.dispatch('change', {}); await flush()
    expect([r.at().place, r.$('.rbubble').hidden, back(r).hidden]).toEqual([4500, true, false])
  })
  it('a book without a list gets one from its headings, or says it has none', async () => {
    const r = await open({ book: { files: { 'one.xhtml': page('<h2>Dawn</h2><p>a</p><h3>Noon</h3><p>b</p>') }, spine: ['one'] } })
    await r.press('contents')
    expect(r.$('.rcard').textContent).toContain('Dawn')
    expect(r.$('.rcard').textContent).toContain('Noon')
    const none = await open({ book: { files: { 'one.xhtml': page('<p>a</p>') }, spine: ['one'] } })
    await none.press('contents')
    expect(none.$('.rcard').textContent).toBe('×contentsbookmarkshighlightsThis book has no list of chapters.')
    none.$('.rcard').querySelectorAll('button')[0].click(); expect(none.at().card).toBe(null)
  })
})

describe('full screen and the awake screen', () => {
  it('more offers full screen where there is one', async () => {
    let on = false
    const toggle = vi.fn(() => { on = !on })
    const r = await open({ over: { screen: { is: () => on, toggle } } })
    await r.tell({ type: 'press', x: 200, width: 400 })
    const more = () => r.$('.rbar').querySelectorAll('button').find(b => b.attrs['data-k'] === 'about')
    more().click(); r.button('full screen').click(); expect(toggle).toHaveBeenCalledTimes(1)
    more().click(); expect(r.button('leave full screen')).toBeTruthy()
    r.button('about this file').click(); expect(r.at().card).toBe('about')
    await r.press('escape', 'full'); expect(toggle).toHaveBeenCalledTimes(2)
  })
  it('the screen is held while pages turn and let go when the book is closed', async () => {
    const release = vi.fn(async () => {})
    const wake = vi.fn(async () => ({ release }))
    const r = await open({ over: { wake } })
    expect(wake).toHaveBeenCalledTimes(1)
    r.reader.destroy(); expect(release).toHaveBeenCalled()
    const off = await open({ over: { wake: vi.fn(), prefs: held({ read: 'awake=0' }) } })
    expect(off.env.wake).not.toHaveBeenCalled()
  })
})

describe('one long page', () => {
  it('a scroll becomes a turn once it rests', async () => {
    const r = await open({ book: long, over: { prefs: held({ read: 'turn=long' }), timers: { setTimeout: f => setImmediate(f), clearTimeout: () => {} } } })
    r.frame.pages.go(3)
    await r.tell({ type: 'moved', scrolled: true })
    await r.tell({ type: 'moved', scrolled: true })
    await flush()
    expect([r.at().place, r.place()]).toEqual([300, [300, 6000]])
  })
})

describe('notes, links, pictures and search', () => {
  const noted = {
    files: {
      'one.xhtml': page(`<p>Michaelmas<a epub:type="noteref" href="#n1">1</a> ${words(250, 'a')} <a href="two.xhtml">on</a> lantern</p><aside epub:type="footnote" id="n1"><p>A quarter day.</p></aside>`),
      'two.xhtml': page(`<p>${words(150, 'b')}</p><p>a Lantern and two lanterns</p>`),
      'nav.xhtml': page('<nav epub:type="toc"><ol><li><a href="one.xhtml">First</a></li><li><a href="two.xhtml">Second</a></li></ol></nav>')
    },
    props: { 'nav.xhtml': 'nav' },
    spine: ['one', 'two']
  }
  const heading = r => r.$('.rcard h3')?.textContent

  it('a note is a card over the same page, and a press closes it', async () => {
    const r = await open({ book: noted })
    await r.tell({ type: 'link', to: '#n1', out: null })
    expect([r.at().card, r.$('.rcard').attrs.class, heading(r), r.$('.rnote').textContent, r.at().page]).toEqual(['note', 'rcard note', 'note 1', 'A quarter day.', 0])
    await r.tell({ type: 'press', x: 390, width: 400 })
    expect([r.at().card, r.at().page]).toEqual([null, 0])
  })
  it('go to the notes is a jump with the way back', async () => {
    const r = await open({ book: noted })
    await r.tell({ type: 'link', to: '#n1', out: null })
    r.button('go to the notes').click(); await flush()
    expect([r.at().card, r.at().page > 0, r.text('.rway2').startsWith('‹ back to')]).toEqual([null, true, true])
    await r.press('way'); expect(r.at().place).toBe(0)
  })
  it('a note\'s card scrolls with up and down', async () => {
    const r = await open({ book: noted })
    await r.tell({ type: 'link', to: '#n1', out: null })
    Object.assign(r.$('.rnote'), { scrollHeight: 500, clientHeight: 100, scrollTop: 0 })
    await r.press('down'); expect(r.$('.rnote').scrollTop).toBe(60)
    await r.press('up'); expect(r.$('.rnote').scrollTop).toBe(0)
    await r.press('escape'); expect(r.at().card).toBe(null)
  })
  it('a link inside the book that is no note is a jump', async () => {
    const r = await open({ book: noted })
    await r.tell({ type: 'link', to: 'OEBPS%2Ftwo.xhtml#', out: null })
    expect([r.at().card, r.at().item]).toEqual([null, 1])
    await r.tell({ type: 'link', to: 'nowhere#', out: null })
    expect(r.at().item).toBe(1)
  })
  it('a link to the web asks first; no remote answers it; the address can be copied', async () => {
    const copy = vi.fn(async () => true)
    const r = await open({ book: noted, over: { copy, site: 'pages.example.net' } })
    await r.tell({ type: 'link', to: null, out: 'https://example.org/a?b=1' })
    expect([heading(r), r.$('.mono').textContent, r.$('.rcard .acts').textContent]).toEqual(['Open example.org in your browser?', 'https://example.org/a?b=1', 'opencopy the addressno'])
    const a = r.$('.rcard a')
    expect(a.attrs).toMatchObject({ href: 'https://example.org/a?b=1', target: '_blank', rel: 'noopener noreferrer', referrerpolicy: 'no-referrer' })
    expect([r.$('.rcard .acts').attrs['data-owner'], root.activeElement]).toEqual(['', r.button('no')])
    const pressed = vi.fn(); a.addEventListener('click', pressed); a.focus()
    await r.press('ok')
    expect([pressed.mock.calls.length, r.at().card]).toEqual([0, 'out'])
    const button = r.button('copy the address'); button.click(); await flush()
    expect([copy.mock.calls, button.textContent]).toEqual([[['https://example.org/a?b=1']], 'copied'])
    r.button('no').click(); expect(r.at().card).toBe(null)
    await r.tell({ type: 'link', to: null, out: 'https://example.org/' })
    r.$('.rcard a').click(); expect(r.at().card).toBe(null)
  })
  it('a copy that fails says so', async () => {
    const r = await open({ over: { copy: vi.fn(async () => { throw new Error('no') }) } })
    await r.tell({ type: 'link', to: null, out: 'https://example.org/' })
    r.button('copy the address').click(); await flush()
    expect(r.button('could not copy')).toBeTruthy()
    await r.tell({ type: 'link', to: null, out: 'ftp://example.org/' })
  })
  it('a link that leads inward says one line with no button, and a press takes it away without turning', async () => {
    const r = await open({ over: { site: 'pages.example.net' } })
    for (const out of ['http://192.168.1.1/', 'http://127.0.0.1:6683/', 'https://pages.example.net/#j=x']) await r.tell({ type: 'link', to: null, out })
    expect([r.at().card, r.$('.rcard').textContent, r.layer.querySelectorAll('.rcard button').length]).toEqual(['never', 'Mote does not open this link. It leads into your own network or to Mote itself, where a book has no business.', 0])
    await r.tell({ type: 'press', x: 390, width: 400 })
    expect([r.at().card, r.at().page]).toEqual([null, 0])
    await r.tell({ type: 'link', to: null, out: 'http://localhost/' })
    await r.press('next'); expect([r.at().card, r.at().page]).toEqual([null, 1])
  })
  it('a press on a picture opens it alone; one that fills the page leaves the sides for turning', async () => {
    const made = []
    const book = { show: vi.fn(async () => {}), update: vi.fn(), destroy: vi.fn() }
    const q = await open()
    const real = q.env.frame
    q.env.frame = async (host, options) => { if (options.pages) return real(host, options); made.push([host, options]); return book }
    q.reader.destroy()
    const layer = new Node3('div'); root.body.append(layer)
    const reader = mountReader(layer, q.env); await flush()
    const frame = () => q.frame
    const picture = { tag: 'img', attrs: {}, pic: 'a.png', children: [] }
    const press = async ev => { frame().told({ type: 'press', width: 400, ...ev }); await flush() }
    await press({ x: 390, picture, big: true })
    expect([reader.at().page, layer.querySelector('.rpic')]).toEqual([1, null])
    await press({ x: 390, picture, big: false })
    expect([!!layer.querySelector('.rpic'), made.length, book.show.mock.calls.length, reader.at().page]).toEqual([true, 1, 1, 1])
    expect([reader.act('next'), reader.act('larger'), reader.act('smaller'), reader.at().page]).toEqual([true, true, true, 1])
    reader.fit(); await flush(); expect(book.update).toHaveBeenCalled()
    reader.act('escape')
    expect([layer.querySelector('.rpic'), book.destroy.mock.calls.length]).toEqual([null, 1])
    await press({ x: 200, picture, big: true }); expect(layer.querySelector('.rpic')).toBeTruthy()
    reader.act('ok'); expect(layer.querySelector('.rpic')).toBe(null)
    await press({ x: 200, picture, big: false }); reader.destroy()
    expect(book.destroy).toHaveBeenCalledTimes(3)
  })

  async function searched (r, value) {
    const field = r.$('.rfield')
    field.value = value; field.dispatch('input', {})
    await new Promise(resolve => setTimeout(resolve, 300)); await flush()
    return field
  }
  const key = (key, more = {}) => ({ key, preventDefault: vi.fn(), stopPropagation: vi.fn(), ...more })
  const hitButtons = r => r.layer.querySelectorAll('.rsl2 button')

  it('search: by chapter, whole words first, with the count; a press goes there, marks and offers the way back', async () => {
    const r = await open({ book: noted })
    await r.press('search')
    expect([r.at().card, r.$('.rcard').attrs.class, heading(r), root.activeElement === r.$('.rfield'), r.text('.rscount')]).toEqual(['search', 'rcard sheet search', 'search in this book', true, ''])
    await searched(r, 'lantern')
    expect(r.text('.rscount')).toBe('3 places · nothing you type here leaves this device')
    expect(r.layer.querySelectorAll('.rsl2 li').map(li => li.attrs.class ?? 'hit')).toEqual(['rsch', 'hit', 'rsch', 'hit', 'rsch part', 'rsch', 'hit'])
    expect(r.layer.querySelectorAll('.rsl2 mark').map(m => m.textContent)).toEqual(['lantern', 'Lantern', 'lantern'])
    hitButtons(r)[1].click(); await flush()
    expect([r.at().card, r.at().item, r.text('.rway2').startsWith('‹ back to')]).toEqual([null, 1, true])
    const marked = () => r.log.filter(x => x[0] === 'mark').at(-1)
    expect(marked()[1]).toHaveLength(2)
    expect(marked()[2]).toBe(0)
    // the next and the one before, in the order of the book
    await r.press('ok'); expect(marked()[2]).toBe(1)
    await r.press('ok'); expect(r.at().item).toBe(0)
    await r.press('hit-prev'); expect([r.at().item, marked()[2]]).toEqual([1, 1])
    // the way back still leads to where the search began
    await r.press('way'); expect([r.at().item, r.at().page]).toEqual([0, 0])
    expect(r.reader.act('hit-prev')).toBe(false)
    // the sheet remembers while the book is open
    await r.press('search'); expect([r.$('.rfield').attrs.value, hitButtons(r).length]).toEqual(['lantern', 3])
  })
  it('search: a turn and Escape take the marks away', async () => {
    const r = await open({ book: noted })
    await r.press('search'); await searched(r, 'lantern')
    hitButtons(r)[0].click(); await flush()
    await r.press('escape')
    expect([r.at().open, r.env.close.mock.calls.length, r.reader.act('hit-prev')]).toEqual([true, 0, false])
    await r.press('search'); hitButtons(r)[0].click(); await flush()
    await r.press('prev'); expect(r.reader.act('hit-prev')).toBe(false)
  })
  it('search: Enter in the field goes to the hit from here on, Escape shuts it; nothing found is said', async () => {
    const r = await open({ book: noted })
    await r.press('search')
    const field = await searched(r, 'nerwes')
    expect([r.text('.rscount'), hitButtons(r).length]).toEqual(['Nothing in this book for "nerwes".', 0])
    field.dispatch('keydown', key('Enter')); await flush(); expect(r.at().card).toBe('search')
    await searched(r, '  '); expect(r.text('.rscount')).toBe('')
    field.value = 'lantern'; field.dispatch('input', {})
    field.dispatch('keydown', key('Enter')); await flush() // before it was looked for: looked for now
    expect(hitButtons(r)).toHaveLength(3)
    field.dispatch('keydown', key('Enter')); await flush(); expect(r.at().card).toBe(null)
    await r.press('search'); r.$('.rfield').dispatch('keydown', key('Enter', { shiftKey: true })); await flush()
    expect(r.at().item).toBe(1)
    await r.press('search'); r.$('.rfield').dispatch('keydown', key('Escape')); expect(r.at().card).toBe(null)
    await r.press('search', 'search'); expect(r.at().card).toBe(null)
  })
  it('search: the reader\'s notes are found and marked as theirs', async () => {
    const before = marks => marks.change(ID, d => ({ ...d, m: [['abcdefgh', 2, 30, 40, 1, 'quoted', 'Ask about the lantern.']] }))
    const r = await open({ book: noted, before })
    await r.press('search'); await searched(r, 'about the')
    expect(r.layer.querySelectorAll('.rsl2 button').map(b => b.textContent)).toEqual(['your note Ask about the lantern.'])
    hitButtons(r)[0].click(); await flush()
    expect([r.at().card, r.reader.act('hit-prev')]).toEqual([null, false])
  })
  it('search: before the book is counted it says that it is being read', async () => {
    let let_
    const held = new Promise(resolve => { let_ = resolve })
    const r = await open({ book: noted, over: { digest: async b => { await held; return createHash('sha256').update(b).digest() } } })
    await r.press('search'); await searched(r, 'lantern')
    expect(r.text('.rscount')).toBe('Reading the book for the first search…')
    let_(); await flush()
    expect(r.text('.rscount')).toContain('3 places')
  })
})

describe('with a recording', () => {
  const pair = facts => createPair({ facts, v: soundOf([['First', 40], ['Second', 40], ['Third', 29]]), lang: ['en', 'en'], row: [1, 5] })
  // a page is 100 characters here: a pace for which these chapters are long enough
  const sound = o => ({ sound: () => ({ on: false }), along: vi.fn(), toggle: vi.fn(), pair, heard: () => ({ T: null, at: 0 }), play: vi.fn(), open: vi.fn(), answer: vi.fn(), info: { title: 'The Paper Lighthouse', kind: 'EPUB' }, arrive: null, ...o })
  it('has **listen from here** among its controls; without one there is none', async () => {
    const r = await open({ over: { listen: sound() } })
    expect([r.button('listen from here') != null, r.button('listen') != null, (await open()).button('listen from here')]).toEqual([true, true, undefined])
    await r.press('next', 'listen')
    expect([r.at().card, r.$('.rspans').children.length]).toEqual(['listen', 1])
    r.button('not now').click(); await flush()
    expect([r.at().card, r.$('.rspans').children.length]).toEqual([null, 0])
    await r.press('listen', 'escape'); expect([r.at().card, r.env.close.mock.calls.length]).toEqual([null, 0])
    await r.press('listen', 'next'); expect(r.at()).toMatchObject({ card: null, page: 2 })
  })
  it('comes from the recording to its place, writes nothing by that, and one press goes back', async () => {
    const before = marks => marks.change(ID, d => setPlace(d, 120, 620, 5000))
    const r = await open({ before, over: { listen: sound({ arrive: 85 }) } })
    const at = r.at()
    expect([at.card, at.item, r.place()]).toEqual(['arrive', 2, [120, 620]])
    r.button('back to where you last read').click(); await flush()
    expect([r.at().item, r.at().page, r.place()]).toEqual([0, 1, [120, 620]])
  })
  it('a line that stood there comes again after the card', async () => {
    const r = await open({ over: { listen: sound({ arrive: 85 }), told: () => false } })
    expect(r.at().card).toBe('arrive')
    r.button('close').click(); await flush()
    expect(r.at().card).toBe('hint')
  })
})

describe('the recording plays with the pages open', () => {
  const pair = facts => createPair({ facts, v: soundOf([['First', 40], ['Second', 40], ['Third', 29]]), lang: ['en', 'en'], row: [1, 5] })
  // heard(T): the sound is there now
  const along = async ({ before, ...o } = {}) => {
    let t = 1e6; const s = { on: true, playing: true, T: 0, total: 109, rate: 1, rates: [1, 1.2], ...o }
    const listen = { pair, heard: () => ({ T: null, at: 0 }), sound: () => s, along: vi.fn(T => { s.on = true; s.playing = true; s.T = T }), toggle: vi.fn(() => { s.playing = !s.playing }), skip: vi.fn(), setRate: vi.fn(), play: vi.fn(), open: vi.fn(), answer: vi.fn(), info: {}, arrive: null }
    const r = await open({ before, over: { listen, now: () => t } })
    return Object.assign(r, { s, listen, bar: () => r.$('.ralong').hidden ? null : r.$('.what').textContent, later: ms => { t += ms }, heard: async T => { s.T = T; t += 1000; r.reader.sound(); await flush() } })
  }
  const begun = async () => { const r = await along({ on: false }); await r.press('listen'); r.button('listen, and the pages turn').click(); await flush(); return r }
  it('the pages turn with it, over the chapters too, and nothing is written by that', async () => {
    const r = await begun()
    expect([r.listen.along.mock.calls.length, r.listen.play.mock.calls.length, r.at().card, r.bar()]).toEqual([1, 0, null, 'First \u00b7 0:00 of 0:40about here \u00b7 the pages turn by themselves'])
    await r.heard(8); expect([r.at().page, r.$('.rspans').children.length]).toEqual([0, 1])
    await r.heard(20); expect(r.at()).toMatchObject({ item: 0, page: 1, place: 100 })
    await r.heard(45); expect(r.at()).toMatchObject({ item: 1, page: 0, place: 250 })
    expect([r.place(), r.marks.read(ID)?.j]).toEqual([undefined, undefined])
  })
  it('a turn by hand stops the following and not the sound; the place the pages left is one press away', async () => {
    const r = await begun(); await r.heard(20); await r.heard(45)
    r.later(5000); await r.press('next')
    expect([r.at().page, r.s.playing, r.listen.toggle.mock.calls.length]).toEqual([1, true, 0])
    expect(r.bar()).toBe('Second \u00b7 0:05 of 0:40about here \u00b7 follow again')
    await r.heard(75); expect(r.at()).toMatchObject({ item: 1, page: 1 })
    expect(r.$('.rfoot').textContent).toContain('back to First, where you were')
    r.button('follow again').click(); await flush(); expect(r.at()).toMatchObject({ item: 1, page: 2 })
    await r.press('prev', 'way'); await r.press('way'); expect(r.at().place).toBe(0)
  })
  it('a press for the next page that comes just as it turned is that same turn', async () => {
    const r = await begun(); await r.heard(20)
    await r.press('next'); expect([r.at().page, r.bar()]).toEqual([1, expect.stringContaining('the pages turn')])
    r.later(800); await r.press('next'); expect([r.at().page, r.bar()]).toEqual([2, expect.stringContaining('follow again')])
  })
  it('no page turns under something that is open', async () => {
    const r = await begun(); await r.press('contents'); await r.heard(20)
    expect(r.at()).toMatchObject({ page: 0, card: 'contents' })
    await r.press('escape'); await r.heard(21); expect(r.at().page).toBe(1)
  })
  it('no page turns under the card of **listen**: what it says is about the page that is open', async () => {
    const r = await begun(); await r.press('listen'); const says = r.$('.rcard').textContent
    await r.heard(20); await r.heard(45)
    expect([r.at().item, r.at().page, r.at().card, r.$('.rcard').textContent]).toEqual([0, 0, 'listen', says])
    await r.press('escape'); await r.heard(46); expect(r.at()).toMatchObject({ item: 1, page: 0, card: null })
  })
  it('a book opened while it plays stays at its page until **follow again**', async () => {
    const r = await along({ T: 60, before: marks => marks.change(ID, d => setPlace(d, 300, 620, 5000)) })
    expect([r.at().place, r.bar()]).toEqual([300, 'Second \u00b7 0:20 of 0:40about here \u00b7 follow again'])
    await r.heard(61); expect(r.at().place).toBe(300)
    r.button('follow again').click(); await flush(); expect([r.at().item, r.at().page, r.place()]).toEqual([1, 1, [300, 620]])
  })
  it('the cross closes the bar: the sound goes on, the page stays and the place left is offered', async () => {
    const r = await begun(); await r.heard(20)
    r.$('[data-k=along-close]').click(); await flush()
    expect([r.bar(), r.s.playing, r.at().page, r.$('.rspans').children.length]).toEqual([null, true, 1, 0])
    expect(r.$('.rfoot').textContent).toContain('where you were')
    await r.heard(45); expect([r.bar(), r.at().page]).toEqual([null, 1])
  })
  it('the bar\u2019s room goes with the reader: the next book begins without it', async () => {
    const r = await begun(); expect(r.layer.style['--r-along']).toBe('64px')
    r.reader.destroy(); expect(r.layer.style['--r-along']).toBe('0px')
  })
  it('a recording that is paused brings no bar; the page is smaller while there is one', async () => {
    const high = r => r.log.filter(x => x[0] === 'look').at(-1)[1].high
    const r = await along({ playing: false }); const all = high(r); expect(r.bar()).toBe(null)
    r.s.playing = true; await r.heard(3); expect([r.bar() != null, all - high(r)]).toEqual([true, 64])
    r.$('[data-k=along-play]').click(); expect([r.s.playing, r.$('[data-k=along-play]').attrs['aria-label'], r.bar() != null]).toEqual([false, 'Play', true])
  })
})

describe('a book that says itself which words are spoken when', () => {
  const LINES = Array.from({ length: 4 }, (_, c) => Array.from({ length: 24 }, (_, s) => 'abcdefghijklmnopqrstuvwx'[s] + ' lamp went out at the gate ' + 'of salt '.repeat((c + s) % 3) + 'again.'))
  const begun = async ({ other = 0, kept = null, ...o } = {}) => {
    const made = spokenEpub({ chapters: LINES }); let timing = kept; let t = 1e6
    const v = soundOf(made.lens.map((x, i) => ['Chapter ' + (i + 1), x + other * (i % 2 ? -1 : 1)]), { narrator: 'Ada Finch' })
    const s = { on: false, playing: false, T: 0, total: 99, rate: 1, rates: [1] }
    const listen = { pair: (facts, lang) => createPair({ facts, v, lang: [lang, 'en'], row: [1, 5], timing: timingOf(timing, facts) }), time: vi.fn(async (facts, read) => { timing ??= await read() }), heard: () => ({ T: null, at: 0 }), sound: () => s, along: vi.fn(T => { s.on = s.playing = true; s.T = T }), toggle: vi.fn(), play: vi.fn(), open: vi.fn(), answer: vi.fn(), info: {}, arrive: null, ...o }
    const r = await open({ bytes: made.bytes, over: { listen, now: () => t } })
    return Object.assign(r, { s, listen, made, heard: async T => { s.T = T; t += 1000; r.reader.sound(); await flush() } })
  }
  it('**listen from the marked sentence**, and the text follows, each sentence washed', async () => {
    const r = await begun(); expect(r.listen.time).toHaveBeenCalledOnce()
    await r.press('next', 'listen')
    expect(r.$('.rcard').textContent).toMatch(/at the same sentence.*Listen from the marked sentence.*This book says itself which words are spoken when\. The recording starts at 0:\d\d in chapter 1\./)
    expect(r.$('.rspans').children.map(x => x.attrs.class)).toEqual(['wash'])
    r.button('listen, and the text follows').click(); await flush()
    const T = r.s.T; expect(r.$('.ralong').textContent).toContain('at the same sentence \u00b7 the text follows')
    const wash = () => r.$('.rspans').children.map(x => x.style.top + ' ' + x.style.width)
    const first = wash(); await r.heard(T + 4); expect([first.length, wash().length, first[0] === wash()[0]]).toEqual([1, 1, false])
    const at = r.at(); await r.heard(r.made.lens[0] + 1); expect([at.item, r.at().item]).toEqual([0, 1])
    expect(r.marks.read(ID).j).toEqual([])
  })
  it('comes from the recording to the sentence, says it in one line, and that goes with the next page', async () => {
    const r = await begun({ arrive: 30 })
    expect([r.at().card, r.$('.rcard').querySelector('.rtit').textContent, r.$('.rspans').children.length]).toEqual(['arrive', 'You were listening here.', 1])
    await r.press('next'); expect([r.at().card, r.$('.rspans').children.length]).toEqual([null, 0])
  })
  it('another reading: as if the book said nothing', async () => {
    const r = await begun({ other: 3 }); await r.press('next', 'listen')
    expect(r.$('.rcard').textContent).not.toMatch(/sentence/)
  })
  it('a timing that cannot be read stops nothing', async () => {
    const r = await begun({ time: async () => { throw new Error('gone') } }); await r.press('listen')
    expect(r.at().card).toBe('listen')
  })
})

describe('marks in the reader', () => {
  const sel = (r, from, to) => r.tell({ type: 'select', from, to, touch: false })
  const click = async (r, k) => { r.$(`[data-k=${k}]`).click(); await flush() }
  it('B sets a bookmark and takes it off; the lists stand beside **contents**', async () => {
    const r = await open({ db: database() })
    await r.press('next', 'bookmark')
    expect(r.marks.read(ID).m.map(x => x.slice(1, 4))).toEqual([[1, 100, 100]])
    expect([r.$('.rribbon').hidden, r.$('.rbm').attrs['aria-pressed']]).toEqual([false, 'true'])
    await r.press('contents'); await click(r, 'tab-bookmarks')
    expect([r.$('.rcard').textContent, root.activeElement.attrs['data-k']]).toEqual([expect.stringContaining('1 bookmark'), 'tab-bookmarks'])
    expect(await r.press('bookmark')).toBe(undefined); expect(r.marks.read(ID).m).toHaveLength(1)
    await r.press('escape', 'next', 'contents'); await click(r, 'tab-bookmarks')
    r.$('.rml').querySelector('button').click(); await flush()
    expect(r.at()).toMatchObject({ place: 100, card: null })
    await r.press('bookmark'); expect(r.marks.read(ID).m).toEqual([])
  })
  it('chosen words get the bar; Escape puts it away before anything else, and a press on the page only that', async () => {
    const r = await open({ db: database() })
    await sel(r, 5, 9); expect(r.$('.rsel').hidden).toBe(false)
    await r.press('escape'); expect([r.$('.rsel').hidden, r.env.close.mock.calls.length, r.log.some(x => x[0] === 'unselect')]).toEqual([true, 0, true])
    await sel(r, 5, 9); await r.tell({ type: 'press', x: 390, y: 20, width: 400 }); expect(r.at().page).toBe(0)
    await sel(r, 5, 9); await r.press('next'); expect([r.$('.rsel').hidden, r.at().page]).toEqual([true, 1])
    await sel(r, 105, 109); await r.tell({ type: 'shifted' }); expect(r.$('.rsel').hidden).toBe(true)
  })
  it('a highlight is pressed, noted and searched for', async () => {
    const r = await open({ db: database() })
    await sel(r, 5, 9); await click(r, 'highlight')
    expect(r.$('.rmarks').querySelectorAll('i')).toHaveLength(1)
    await r.tell({ type: 'press', x: 56, y: 165, width: 400 }); await click(r, 'note')
    expect([r.at().card, root.activeElement.tagName]).toEqual(['mine', 'TEXTAREA'])
    r.$('textarea').value = 'why'; await r.press('escape')
    expect([r.at().card, r.marks.read(ID).m[0][6]]).toEqual([null, 'why'])
    await sel(r, 20, 30); await click(r, 'search'); expect([r.at().card, r.$('input').attrs.type]).toEqual(['search', 'range'])
    expect(r.layer.querySelector('[data-k=find]').attrs.value).toBe('a'.repeat(10))
  })
  it('the bar is walked with a remote, once a list led to a highlight', async () => {
    const r = await open({ db: database() })
    await sel(r, 5, 9); await click(r, 'highlight'); await r.press('contents'); await click(r, 'tab-highlights')
    r.$('.rml').querySelector('button').click(); await flush()
    expect([root.activeElement.textContent, r.reader.controlled()]).toEqual(['note', true])
    for (const b of r.$('.rsel').querySelectorAll('button')) b.offsetParent = r.$('.rsel')
    await r.press('right'); expect(root.activeElement.textContent).toBe('remove')
    // it takes something away: a remote's ok leaves it, the device's own press does it
    await r.press('ok'); expect(r.marks.read(ID).m).toHaveLength(1)
    root.activeElement.click(); await flush(); expect(r.marks.read(ID).m).toEqual([])
  })
  it('a mark that cannot be stored is said at once, also over another line, and after the book was closed', async () => {
    const db = database(); const r = await open({ db, over: { told: () => false, lost: vi.fn(), drafts: createDrafts([new MemStorage()]), saveMarks: vi.fn() } })
    expect(r.at().card).toBe('hint'); db.fail = new Error('full')
    await r.press('bookmark'); expect([r.at().card, r.text('.rcard')]).toEqual(['mark', 'This mark could not be saved.fine'])
    r.button('fine').click(); db.fail = null
    await sel(r, 5, 9); await click(r, 'note'); r.$('textarea').value = 'why'; db.fail = new Error('full')
    r.reader.destroy(); await flush(); expect(r.env.lost).toHaveBeenCalledWith('This note could not be saved. What you wrote is kept in this browser, in the list of highlights, until it can be.', undefined)
  })
  it('two bookmarks on one page: the message has **undo**', async () => {
    const db = database()
    const r = await open({ db, before: m => m.change(ID, d => putMark(putMark(d, { id: 'mark0001', kind: 1, c0: 10, c1: 10 }, 1.7e12).doc, { id: 'mark0002', kind: 1, c0: 40, c1: 40 }, 1.7e12).doc) })
    await r.press('bookmark'); expect([r.marks.read(ID).m, r.text('.rcard')]).toEqual([[], '2 bookmarks taken off.fineundo'])
    r.button('undo').click(); await flush(); expect([r.marks.read(ID).m.length, r.at().card]).toEqual([2, null])
  })
  it('a full room leads to the text file, as do the list and **more**', async () => {
    const full = m => m.change(ID, d => { let out = d; for (let i = 0; i < 1000; i++) out = { ...out, m: [...(out.m ?? []), ['m' + String(i).padStart(7, '0'), 1, 500, 500, 1.7e9, '']] }; return out })
    const saveMarks = vi.fn(); const r = await open({ db: database(), before: full, over: { saveMarks, screen: { is: () => false, toggle () {} } } })
    await r.press('bookmark'); expect(r.text('.rcard')).toContain('fill the room'); r.button('save my marks as a text file').click(); await flush()
    expect([saveMarks.mock.calls.length, saveMarks.mock.calls[0][0].n, r.at().card]).toEqual([1, 620, null])
    await r.press('contents'); r.button('bookmarks').click(); r.button('save as a text file').click(); expect(saveMarks).toHaveBeenCalledTimes(2)
    await r.press('escape'); r.$('[data-k=about]').click(); r.button('save my marks as a text file').click(); expect(saveMarks).toHaveBeenCalledTimes(3)
    const q = await open({ db: database(), before: full, over: { saveMarks } }); await q.press('escape'); q.$('[data-k=about]').click(); q.button('save my marks as a text file').click(); expect(saveMarks).toHaveBeenCalledTimes(4) // no full screen here
  })
  it('made before the book was counted, it learns which book it is', async () => {
    const db = database(); let go; const hold = new Promise(resolve => { go = resolve })
    const r = await open({ db, over: { digest: async b => { await hold; return createHash('sha256').update(b).digest() } } })
    expect(r.at().counted).toBe(false); await r.press('bookmark'); expect(r.marks.read(ID)).toMatchObject({ f: '' })
    go(); await flush(); expect(r.marks.read(ID).f).toMatch(/^[0-9a-f]{32}$/)
  })
  it('opened at a mark, the reader\'s own place stays the way back', async () => {
    const r = await open({ settle: false, before: m => m.change(ID, d => setPlace(d, 100, 620, Date.now())) }); r.reader.openAt(400); await flush()
    expect(r.at().place).toBe(400); await r.press('way'); expect(r.at().place).toBe(100)
    r.reader.openAt(300); await flush(); expect(r.at().place).toBe(300)
  })
})

describe('the place on another device', () => {
  const SEC = Math.floor(Date.now() / 1000)
  const theirs = (c, at, n = 'a') => ({ h: '_bm' + n.repeat(12), u: at * 1000, k: 1, ...ID, f: '', ti: '', au: '', pos: [c, 620, at] })
  const own = c => m => { m.change(ID, d => setPlace(d, c, 620, (SEC - 5000) * 1000)) }
  const later = async () => { await new Promise(resolve => setTimeout(resolve, 650)); await flush() }
  it('is offered once, and nothing moves by itself', async () => {
    const store = new Map()
    const before = m => { own(100)(m); m.applyRemote([theirs(510, SEC - 3600)]) }
    const r = await open({ store, before }); await later()
    expect([r.at().place, r.text('.rcard')]).toEqual([100, 'On another device you went further: Third. An hour ago. This page stays where it is until you choose.go to Thirdstay here'])
    r.button('stay here').click(); await flush(); expect(r.at()).toMatchObject({ place: 100, card: null })
    expect(store.get(HASH + ':2').offered).toBe(SEC - 3600)
    const again = await open({ store, before }); await later(); expect(again.at()).toMatchObject({ place: 100, card: null, counted: true })
  })
  it('comes while the book is open, leads there and back; further back is said as that', async () => {
    const r = await open({ before: own(510) }); await later(); expect(r.at().card).toBe(null)
    r.marks.applyRemote([theirs(10, SEC - 60)]); await later()
    expect(r.text('.rcard')).toBe('On another device you went back to First. A minute ago.go to Firststay here')
    r.button('go to First').click(); await flush(); expect(r.at().place).toBe(10)
    await r.press('way'); expect(r.at().place).toBe(510)
  })
  it('never while a page is turning: it waits until the page stands', async () => {
    const r = await open({ before: own(100) })
    r.marks.applyRemote([theirs(510, SEC + 60)]); await new Promise(resolve => setTimeout(resolve, 350)); await r.press('next')
    await new Promise(resolve => setTimeout(resolve, 350)); expect(r.at()).toMatchObject({ place: 200, card: null })
    await new Promise(resolve => setTimeout(resolve, 1000)); await flush()
    expect([r.at().place, r.text('.rcard')]).toEqual([200, expect.stringContaining('On another device you went further: Third.')])
  })
  it('beside the place from the recording: one at a time, the newer first; staying brings the other, going does not', async () => {
    const N = 37200; const book = { ...three, files: { ...three.files, 'one.xhtml': page(`<p>${words(15000, 'a')}</p>`), 'two.xhtml': page(`<p>${words(15000, 'b')}</p>`), 'three.xhtml': page(`<p>${words(7200, 'c')}</p>`) } }
    const sound = at => ({ sound: () => ({ on: false }), pair: facts => createPair({ facts, v: soundOf([['First', 900], ['Second', 900], ['Third', 432]]), lang: ['en', 'en'], row: [1, 5] }), heard: () => ({ T: 2000, at }), play: vi.fn(), open: vi.fn(), answer: vi.fn(), info: { title: 'The Paper Lighthouse', kind: 'EPUB' }, arrive: null })
    const both = (at, c = 20000) => open({ book, before: m => { m.change(ID, d => setPlace(d, 5000, N, (SEC - 5000) * 1000)); m.applyRemote([{ ...theirs(c, SEC - 600), pos: [c, N, SEC - 600] }]) }, over: { listen: sound(at) } })
    const a = await both(SEC - 900); expect(a.at().card).toBe(null); await later(); expect(a.at().card).toBe('offer')
    a.button('stay here').click(); await flush(); expect(a.at().card).toBe('form')
    a.button('stay here').click(); await flush(); await later(); expect(a.at().card).toBe(null)
    const b = await both(SEC - 900); await later(); b.$('[data-k=go]').click(); await flush(); await later(); expect(b.at()).toMatchObject({ card: null, place: 20000 })
    const c = await both(SEC - 60); await later(); expect(c.at().card).toBe('form')
    c.button('read from there').click(); await flush(); expect(c.at()).toMatchObject({ card: 'arrive', item: 2 })
    c.button('close').click(); await new Promise(resolve => setTimeout(resolve, 1100)); await flush(); expect(c.at()).toMatchObject({ card: null, item: 2 })
    // theirs is this very page: nothing to say of it, and the recording's turn comes
    const d = await both(SEC - 900, 5010); await later(); expect(d.at().card).toBe('form')
  }, 20000)
  it('opening **contents** over it only puts it by: it comes back once the list is closed', async () => {
    const r = await open({ before: m => { own(100)(m); m.applyRemote([theirs(510, SEC - 3600)]) } }); await later(); expect(r.at().card).toBe('offer')
    await r.press('contents'); expect(r.at().card).toBe('contents')
    await r.press('contents'); await flush(); expect(r.at().card).toBe('offer')
    await r.press('search'); expect(r.at().card).toBe('search'); await r.press('escape'); await flush()
    // the page is another one by now: the offer speaks of it from there
    expect([r.at().card, r.text('.rcard')]).toEqual(['offer', expect.stringContaining('On another device you went further: Third.')])
    r.button('stay here').click(); await flush(); await later(); expect(r.at().card).toBe(null)
    await r.press('contents', 'contents'); await flush(); expect(r.at().card).toBe(null)
    // a chapter is chosen in the list, and the other device's place is on that very page: nothing is left to offer
    const to = await open({ before: m => { own(100)(m); m.applyRemote([theirs(510, SEC - 3600)]) } }); await later(); await to.press('contents')
    to.$('.rcard').querySelectorAll('button').find(b => b.textContent.startsWith('Third')).click(); await flush(); expect(to.at()).toMatchObject({ place: 500, card: null })
  })
  it('on this very page, turned off, and while a card is open: nothing', async () => {
    const r = await open({ before: own(100) }); r.marks.applyRemote([theirs(150, SEC - 60)]); await later(); expect(r.at().card).toBe(null)
    const off = await open({ before: own(100), over: { prefs: { read: () => 'other=0', write () {}, speed: () => 0 } } }); off.marks.applyRemote([theirs(510, SEC - 60)]); await later(); expect(off.at().card).toBe(null)
    const busy = await open({ before: own(100) }); await busy.press('contents'); busy.marks.applyRemote([theirs(510, SEC - 60)]); await later(); expect(busy.at().card).toBe('contents')
    busy.reader.destroy()
  })
  it('marks of another device are drawn while the book is open', async () => {
    const r = await open(); r.marks.applyRemote([{ ...theirs(1, SEC - 60), m: putMark({}, { id: 'theirs00', kind: 2, c0: 4, c1: 9, quote: 'x' }, Date.now()).doc.m }]); await flush()
    expect(r.$('.rmarks').querySelectorAll('i')).toHaveLength(1)
  })
})

// A share link's place (#341): shown as a jump, and the reader's own place, finished and marks stay as they were until they read on.
describe('a place from a share link', () => {
  const T = Date.now() - 100000
  const mine = c => m => m.change(ID, d => putMark(setPlace(d, c, 620, T), { id: 'mark0001', kind: 1, c0: 10, c1: 10 }, T).doc)
  const kept = r => structuredClone(r.marks.read(ID))
  const timed = async fn => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); try { await fn() } finally { vi.useRealTimers() } }
  const wait = async () => { vi.advanceTimersByTime(60000); await flush() }
  const link = async (r, c, done) => { r.reader.openAt(c, { link: true, done }); await flush() }

  it('is shown; nothing is written, however long it stands or the reader goes back', () => timed(async () => {
    const r = await open({ settle: false, before: mine(100) }); const done = vi.fn()
    await link(r, 400, done); const was = kept(r)
    expect([r.at().place, done.mock.calls.length, r.text('.rway2')]).toEqual([400, 1, expect.stringContaining('where you were')])
    await wait(); expect(kept(r)).toEqual(was)
    await r.press('way'); expect(r.at().place).toBe(100)
    await wait(); r.reader.destroy(); expect(kept(r)).toEqual(was)
  }))
  it('read on from there: the new place is kept, and the own one stays a way back', () => timed(async () => {
    const r = await open({ settle: false, before: mine(100) })
    await link(r, 300); await r.press('next'); await wait()
    const t = r.marks.read(ID)
    expect([t.own[0], t.j.map(x => x[0]), t.m.length, t.w]).toEqual([350, [100], 1, null])
  }))
  it('a jump elsewhere from there keeps the own place too', () => timed(async () => {
    const r = await open({ settle: false, before: mine(100) })
    await link(r, 300); r.reader.openAt(550); await flush(); await wait()
    const t = r.marks.read(ID)
    expect(t.j.map(x => x[0])).toContain(100)
    expect(t.own[0]).toBe(550)
  }))
  it('beyond the end of the book leads to its last page, and finishes nothing', () => timed(async () => {
    for (const c of [621, 2 ** 40, 1e300]) {
      const r = await open({ settle: false, before: mine(100) })
      await link(r, c); const was = kept(r)
      expect([r.at().item, r.at().page, r.at().card]).toEqual([2, 1, null])
      await wait(); r.reader.destroy(); expect(kept(r)).toEqual(was)
      expect(was.w).toBe(null)
    }
  }))
  it('what is no place does nothing', async () => {
    for (const c of [0, -5, NaN, Infinity]) {
      const r = await open({ before: mine(100) }); await link(r, c)
      expect([r.at().place, r.env.lost]).toEqual([100, undefined])
    }
  })
  it('for someone who never opened the book, nothing is written', () => timed(async () => {
    const r = await open({ settle: false })
    await link(r, 400); await wait(); r.reader.destroy()
    expect(r.marks.read(ID)).toBe(null)
  }))
  it('is on a page that can be seen, also after the reader was closed at the end of a book with its controls up', async () => {
    const r = await open()
    await r.press('next', 'next', 'next', 'next', 'next', 'next', 'next', 'next')
    expect([r.at().card, r.layer.attrs['data-end']]).toEqual(['end', ''])
    r.layer.setAttribute('data-ui', 'on')
    r.reader.destroy()
    expect([r.layer.attrs['data-end'], r.layer.attrs['data-ui']]).toEqual([undefined, undefined])
  })
  it('the end card left by a remote’s keys leaves the page to be seen, here and in the next book', async () => {
    for (const leave of [['escape'], ['close'], ['prev']]) {
      let reader = null
      const r = await open({ over: { close: () => reader.destroy() } }); reader = r.reader
      await r.press('next', 'next', 'next', 'next', 'next', 'next', 'next', 'next')
      expect([r.at().card, r.layer.attrs['data-end']]).toEqual(['end', ''])
      await r.press(...leave)
      expect(r.layer.attrs['data-end']).toBe(undefined)
    }
  })
  it('comes with the book still being counted', async () => {
    const r = await open({ settle: false, before: mine(100) }); const done = vi.fn()
    r.reader.openAt(400, { link: true, done }); expect(done).not.toHaveBeenCalled()
    await flush(); expect([r.at().place, done.mock.calls.length]).toEqual([400, 1])
  })
})

describe('from a remote: the arrows, ok and back alone', () => {
  const book = {
    files: {
      'one.xhtml': page(`<p>Michaelmas<a epub:type="noteref" href="#n1">1</a> ${words(250, 'a')}</p><aside epub:type="footnote" id="n1"><p>A quarter day.</p></aside>`),
      'two.xhtml': page(`<p>${words(150, 'b')}</p>`),
      'nav.xhtml': page('<nav epub:type="toc"><ol><li><a href="one.xhtml">First</a></li><li><a href="two.xhtml">Second</a></li></ol></nav>')
    },
    props: { 'nav.xhtml': 'nav' },
    spine: ['one', 'two']
  }
  const at = () => root.activeElement
  const label = () => at().textContent

  it('says the title, the chapter and the percent of the open book, and nothing else', async () => {
    const moved = vi.fn()
    const r = await open({ over: { moved } })
    expect(r.reader.told()).toEqual({ title: 'The Paper Lighthouse', chapter: 'First', pct: 0 })
    moved.mockClear()
    await r.press('next', 'next', 'next')
    expect(r.reader.told()).toEqual({ title: 'The Paper Lighthouse', chapter: 'Second', pct: 40 })
    expect(moved).toHaveBeenCalled()
    r.reader.destroy(); expect(r.reader.told()).toBe(null)
  })
  it('**close the book** closes it whatever is open', async () => {
    const r = await open()
    await r.press('contents', 'close')
    expect(r.env.close).toHaveBeenCalledTimes(1)
  })
  it('a line with no button does not keep the controls out of reach', async () => {
    const r = await open({ over: { site: 'pages.example.net' } })
    await r.tell({ type: 'link', to: null, out: 'http://192.168.1.1/' })
    await r.press('up'); expect([r.at().controls, label()]).toEqual([true, 'previous chapter'])
  })
  it('in a line at the foot the arrows stay in it, and back leaves the line, not the book', async () => {
    const tell = vi.fn()
    const r = await open({ over: { told: () => false, tell } })
    await r.press('up'); expect(label()).toBe('fine')
    await r.press('down', 'up'); expect(label()).toBe('fine')
    await r.press('escape'); expect([r.at().card, at(), r.env.close.mock.calls.length, tell.mock.calls.length]).toEqual([null, r.layer, 0, 1])
  })
  it('a control that goes with its own press leaves the focus on one that is there', async () => {
    const r = await open({ book })
    await r.tell({ type: 'link', to: '#n1', out: null })
    r.button('go to the notes').click(); await flush()
    await r.press('up')
    const way = r.layer.querySelectorAll('.rbar')[1].querySelector('.rway2')
    way.focus(); await r.press('ok')
    expect([way.hidden, label()]).toEqual([true, 'previous chapter'])
  })
  it('the controls that take something away are not a remote’s to press', async () => {
    const r = await open({ db: database() })
    await r.tell({ type: 'select', from: 5, to: 9, touch: false })
    r.$('[data-k=note]').click(); await flush()
    const remove = r.button('remove the highlight'); expect(remove.attrs['data-pad']).toBe('no')
    remove.focus()
    expect([r.reader.act('ok'), r.at().card, r.marks.read(ID).m.length]).toEqual(['no', 'mine', 1])
    await r.press('escape'); await r.tell({ type: 'select', from: 5, to: 9, touch: false })
    const bar = r.$('[data-k=remove]'); expect(bar.attrs['data-pad']).toBe('no')
    bar.focus(); expect(r.reader.act('ok')).toBe('no')
  })
  it('a link to the web is refused, and so is said', async () => {
    const r = await open({ book, over: { site: 'pages.example.net' } })
    await r.tell({ type: 'link', to: null, out: 'https://example.org/' })
    r.$('.rcard a').focus(); expect([r.reader.act('ok'), r.at().card]).toEqual(['no', 'out'])
    await r.press('escape'); expect([r.at().card, at()]).toEqual([null, r.layer])
  })
  it('without a recording, **listen from here** only ticks', async () => {
    const r = await open()
    expect(r.reader.act('listen')).toBe('edge')
  })
  it('ok on a list to choose from goes to the next choice', async () => {
    const listen = { pair: () => null, heard: () => ({ T: null, at: 0 }), sound: () => ({ on: true, playing: true, T: 1, total: 9, rate: 1, rates: [1, 1.2] }), along: vi.fn(), toggle: vi.fn(), skip: vi.fn(), setRate: vi.fn(), play: vi.fn(), open: vi.fn(), answer: vi.fn(), info: {}, arrive: null }
    const r = await open({ over: { listen } })
    const rate = r.$('select'); const changed = vi.fn()
    rate.addEventListener('change', changed)
    rate.dispatchEvent = ev => rate.dispatch(ev.type, ev)
    await r.press('up')
    for (let i = 0; i < 12 && at() !== rate; i++) await r.press('right')
    expect(at()).toBe(rate)
    await r.press('ok'); expect([rate.value, listen.setRate.mock.calls]).toEqual(['1.2', [[1.2]]])
    await r.press('ok'); expect(rate.value).toBe('1')
    // the bar's own cross takes the bar away: the focus stays on something that is there
    r.$('[data-k=along-close]').focus(); await r.press('ok')
    expect([r.$('.ralong').hidden, label()]).toEqual([true, 'previous chapter'])
  })
  it('the search field lets go downwards, onto what was found', async () => {
    const r = await open({ book })
    await r.press('search')
    const field = r.$('.rfield')
    const key = { key: 'ArrowDown', preventDefault: vi.fn(), stopPropagation: vi.fn() }
    field.dispatch('keydown', key); expect(key.preventDefault).not.toHaveBeenCalled()
    field.value = 'Michaelmas'; field.dispatch('input', {})
    await new Promise(resolve => setTimeout(resolve, 300)); await flush()
    field.dispatch('keydown', key)
    expect([key.preventDefault.mock.calls.length, at()]).toEqual([1, r.$('.rsl2').querySelector('button')])
  })
})
