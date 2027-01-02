import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { createFrame, frameHtml, framePolicy, bookBlob, picturesNear, hearPages, SANDBOX, SHEET, PAGE_SHEET, PICTURES } from '../js/bookframe.js'
import { cleanChapter, pieces } from '../js/bookclean.js'
import { pngBytes } from './hostilebook.js'
import { fontBytes } from './fontkit.js'
import { FONT_LIMITS, OWN_SHEET } from '../js/bookcss.js'
import { El, doc as fakeDoc } from './fakedom.js'

const NONCE = '0123456789abcdef0123456789abcdef'
const tick = async (n = 30) => { for (let i = 0; i < n; i++) await Promise.resolve() }

describe('the frame, as text', () => {
  it('is Mote\'s words alone: the policy first, then a base, then Mote\'s sheet', () => {
    expect(SANDBOX).toBe('allow-same-origin')
    expect(framePolicy(NONCE)).toBe(`default-src 'none'; img-src data: blob:; font-src data: blob:; style-src 'nonce-${NONCE}'; base-uri 'none'; form-action 'none'`)
    expect(frameHtml(NONCE, 'p{}')).toBe(`<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${framePolicy(NONCE)}"><base target="_blank"><style nonce="${NONCE}">p{}</style></head><body></body></html>`)
    expect(SHEET).not.toMatch(/url\(|@import|</)
  })
  it('takes no other nonce and no sheet that ends early', () => {
    for (const no of ['', 'x', NONCE + '"', NONCE.toUpperCase()]) expect(() => frameHtml(no)).toThrow()
    expect(() => frameHtml(NONCE, 'p{}</STYLE><script>')).toThrow()
  })
})

describe('the sources of the reader', () => {
  // every module for books from 0.12.0 on; the ones that are not there yet are held once they are
  const NEW = /^(?:book(?:clean|css|frame|zip|place|marks|pair|name|page|link|note|find|picture|still)|epub|reader|reading|readsearch|texts)\.js$/
  const files = readdirSync('js').filter(f => NEW.test(f))
  const code = f => readFileSync('js/' + f, 'utf8').replace(/^\s*(?:\/\/|\/?\*).*$/gm, '')
  it('never let the browser parse a book, and carry no node over', () => {
    expect(files).toEqual(expect.arrayContaining(['bookclean.js', 'bookframe.js']))
    for (const f of files) expect([f, code(f).match(/innerHTML|outerHTML|insertAdjacentHTML|setHTML|parseHTML|DOMParser|importNode|adoptNode|createContextualFragment|document\.write|XMLSerializer/g)]).toEqual([f, null])
  })
  it('one module touches the frame, its sandbox is exactly allow-same-origin, and one line makes files', () => {
    const src = code('bookframe.js')
    expect(src.match(/sandbox/gi)).toHaveLength(3) // the constant, and the one line that sets it
    expect(src).toContain("export const SANDBOX = 'allow-same-origin'\n")
    expect(src).toContain("frame.setAttribute('sandbox', SANDBOX)")
    expect(src).not.toMatch(/allow-(?!same-origin)/)
    expect(src.match(/new env\.Blob\(|new Blob\(/g)).toHaveLength(1)
    expect(src.match(/createObjectURL\(/g)).toHaveLength(1)
    for (const f of files.filter(f => f !== 'bookframe.js')) expect([f, code(f).match(/contentDocument|contentWindow|srcdoc|createElement|createObjectURL|new Blob/g)]).toEqual([f, null])
  })
  it('nothing of it is loaded when the page starts yet', () => {
    for (const f of ['app.js', 'ui.js']) expect(readFileSync('js/' + f, 'utf8')).not.toMatch(/from '\.\/(?:book(?:clean|frame|place|zip)|epub|reader|reading)\.js'/)
    expect(existsSync('scripts/book-check.mjs')).toBe(true)
  })
})

describe('bytes of a book as a file', () => {
  it('only under a type told from the bytes, never SVG', () => {
    expect(bookBlob(pngBytes()).type).toBe('image/png')
    expect(bookBlob(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>'))).toBe(null)
  })
})

describe('which pictures have an address', () => {
  const view = { width: 400, height: 600 }
  const at = (name, left, top, o = {}) => ({ name, left, top, right: left + 100, bottom: top + 100, pixels: 1e6, bytes: 1e5, ...o })
  const near = (boxes, room) => [...picturesNear(boxes, view, room)]
  it('those within a page of the window, on either side and either way', () => {
    expect(near([at('in', 0, 0), at('below', 0, 1199), at('too low', 0, 1201), at('above', 0, -699), at('too high', 0, -701), at('next page', 799, 0), at('page after', 801, 0), at('page before', -499, 0), at('two before', -501, 0)]).sort())
      .toEqual(['above', 'below', 'in', 'next page', 'page before'])
    expect(near([])).toEqual([])
  })
  it('the nearest first, while there is room in pixels and in bytes; what does not fit waits', () => {
    const big = { pixels: 40e6 }
    expect(near([at('far', 0, 900, big), at('a', 0, 0, big), at('b', 0, 700, big)])).toEqual(['a', 'b'])
    const heavy = { bytes: PICTURES.file, pixels: 1 } // a thousand of one pixel would pass a limit on pixels alone
    expect(near(Array.from({ length: 1000 }, (_, i) => at('p' + i, 0, 0, heavy)))).toHaveLength(2)
    expect(near([at('a', 0, 0, big), at('b', 0, 1, { pixels: 50e6 }), at('small', 0, 2)])).toEqual(['a', 'small'])
  })
  it('one picture used often counts once, by its nearest place', () => {
    expect(near([at('x', 0, 1100, { pixels: 50e6 }), at('y', 0, 700, { pixels: 50e6 }), at('x', 0, 0, { pixels: 50e6 }), at('x', 0, 50, { pixels: 50e6 })])).toEqual(['x'])
  })
})

/* ---- the frame, over a small stand-in for a document ---- */
class Node2 extends El {
  constructor (tag, ns = 'http://www.w3.org/1999/xhtml') {
    super(tag)
    this.namespaceURI = ns
    this.rect = { left: 0, top: 0, right: 10, bottom: 10 }
    const has = () => (this.attrs.class ?? '').split(' ').filter(Boolean)
    this.classList = { contains: c => has().includes(c), add: c => { this.attrs.class = [...new Set([...has(), c])].join(' ') }, remove: c => { this.attrs.class = has().filter(x => x !== c).join(' ') } }
  }

  hasAttribute (k) { return k in this.attrs }
  removeAttribute (k) { delete this.attrs[k] }
  replaceWith (el) { const kids = this.parent.children; el.parent = this.parent; kids[kids.indexOf(this)] = el; this.parent = null }
  getBoundingClientRect () { return this.rect }
}
function world ({ url = 'about:srcdoc', hears = true } = {}) {
  const inner = fakeDoc()
  Object.assign(inner, {
    URL: url,
    createElement: t => new Node2(t),
    createElementNS: (ns, t) => new Node2(t, ns),
    createTextNode: text => ({ text, isText: true, get parentNode () { return this.parent } }),
    dispatchEvent: ev => { if (hears) inner.dispatch(ev.type, ev) }
  })
  Object.assign(inner.documentElement, { clientWidth: 400, clientHeight: 600 })
  const made = []; const revoked = []
  const env = {
    document: { createElement: t => Object.assign(new Node2(t), { contentDocument: inner }) },
    crypto: { getRandomValues: a => a.fill(7) },
    URL: { createObjectURL: b => { made.push(b); return 'blob:' + made.length }, revokeObjectURL: u => revoked.push(u) },
    Blob, Event: class { constructor (type) { this.type = type } },
    setTimeout: (...a) => setTimeout(...a), clearTimeout: t => clearTimeout(t)
  }
  const parent = new El('div')
  const files = new Map([['a.png', pngBytes()], ['b.png', pngBytes()], ['no.png', new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>')]])
  const source = { size: n => files.get(n).length, head: async n => files.get(n).slice(0, PICTURES.head), whole: vi.fn(async n => files.get(n)) }
  const open = async o => { const p = createFrame(parent, o, env); parent.children[0].dispatch('load'); return p }
  const tree = body => cleanChapter(`<html><body>${body}</body></html>`, { entry: r => files.has(r) ? r : null }).root
  return { inner, env, parent, files, source, made, revoked, open, tree, els: t => inner.body.all().filter(e => e.tagName === t.toUpperCase()) }
}
afterEach(() => vi.useRealTimers())

describe('the frame', () => {
  it('is made with the sandbox, asks its question, and gives no node away', async () => {
    const w = world()
    const book = await w.open()
    const { attrs } = w.parent.children[0]
    expect(attrs.sandbox).toBe('allow-same-origin')
    expect(attrs).toMatchObject({ referrerpolicy: 'no-referrer', tabindex: '-1' })
    expect(attrs.srcdoc).toBe(frameHtml('07'.repeat(16)))
    expect(book.hears).toBe(true)
    expect(Object.values(book).every(v => ['function', 'boolean'].includes(typeof v))).toBe(true)
    expect([await book.show(w.tree('<p>x</p>'), w.source), book.update(), book.pictures(), book.destroy()]).toEqual([undefined, undefined, [], undefined])
    expect((await world({ hears: false }).open()).hears).toBe(false)
  })
  it('a link that should not be there is held', async () => {
    const w = world(); await w.open()
    for (const type of ['click', 'auxclick', 'submit']) { const preventDefault = vi.fn(); w.inner.dispatch(type, { preventDefault }); expect(preventDefault).toHaveBeenCalled() }
  })
  it('builds the clean tree element by element', async () => {
    const w = world(); const book = await w.open()
    await book.show(w.tree('<p style="font-style:italic" title="t">a<br/>b</p><svg><rect id="r" width="5"/></svg>'), w.source)
    const p = w.els('p')[0]
    expect([p.attrs.title, p.style['font-style'], p.textContent]).toEqual(['t', 'italic', 'ab'])
    expect([w.els('rect')[0].namespaceURI, w.els('p')[0].namespaceURI]).toEqual(['http://www.w3.org/2000/svg', 'http://www.w3.org/1999/xhtml'])
    await book.show(w.tree('<h1>next</h1>'), w.source)
    expect(w.inner.body.textContent).toBe('next')
  })
  it('a picture has its address while it is near, its box all the time', async () => {
    const w = world(); const book = await w.open()
    await book.show(w.tree('<img src="a.png"/><img src="b.png" width="100"/><img src="b.png" height="50"/><img src="b.png" width="30" height="40"/><svg><image href="a.png"/><image href="a.png" width="3"/></svg>'), w.source)
    const [a, ...b] = w.els('img')
    const [s, s2] = w.els('image')
    expect([a, ...b].map(e => [e.style.width, e.style['aspect-ratio']])).toEqual([['8px', '8 / 8'], ['100px', '8 / 8'], ['50px', '8 / 8'], ['30px', '30 / 40']])
    expect([s.attrs.width, s.attrs.height, s2.attrs.width, s2.attrs.height]).toEqual(['8', '8', '3', undefined])
    await tick()
    expect(book.pictures()).toEqual(['a.png', 'b.png'])
    expect([a.attrs.src, a.attrs.class, s.attrs.href, b[0].attrs.src]).toEqual(['blob:1', '', 'blob:1', 'blob:2'])
    expect(w.made.map(m => m.type)).toEqual(['image/png', 'image/png'])
    for (const e of b) e.rect = { left: 5000, top: 0, right: 5010, bottom: 10 }
    book.update()
    expect([book.pictures(), w.revoked, 'src' in b[0].attrs, b[0].attrs.class]).toEqual([['a.png'], ['blob:2'], false, 'wait'])
    b[0].rect = a.rect
    book.update(); book.update(); await tick()
    expect([b[0].attrs.src, w.source.whole.mock.calls.length]).toEqual(['blob:3', 3])
    book.destroy(); book.destroy(); book.update(); await book.show(w.tree('x'), w.source)
    expect(w.revoked.sort()).toEqual(['blob:1', 'blob:2', 'blob:3'])
    expect(w.parent.children).toEqual([])
  })
  it('what is no picture, too large, gone or not what it said is "not shown"', async () => {
    const w = world(); const book = await w.open()
    w.source.size = n => n === 'a.png' ? PICTURES.file + 1 : w.files.get(n).length
    await book.show(w.tree('<img src="no.png"/><img src="a.png"/>'), w.source)
    expect(w.els('img').map(e => [e.attrs['data-lost'], e.attrs.class])).toEqual([['here', ''], ['here', '']])
    const odd = async change => {
      const v = world(); const bk = await v.open()
      change(v)
      await bk.show(v.tree('<img src="a.png"/>'), v.source); await tick()
      return [v.els('img')[0].attrs['data-lost'], v.made.length]
    }
    expect(await odd(() => {})).toEqual([undefined, 1])
    expect(await odd(v => { v.source.head = async () => { throw new Error('damaged') } })).toEqual(['here', 0])
    expect(await odd(v => { v.source.whole = async () => { throw new Error('damaged') } })).toEqual(['here', 0])
    expect(await odd(v => { v.source.whole = async () => { const x = pngBytes(); x[19] = 9; return x } })).toEqual(['here', 0]) // another size than its start said
    expect(await odd(v => { v.source.size = () => 20 })).toEqual(['here', 0]) // more bytes than it said
    // the size stands further in than the part that was read
    const jpeg = new Uint8Array(70000); jpeg.set([0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff]); jpeg.set([0xff, 0xc0, 0, 11, 8, 0, 5, 0, 6, 1], 2 + 2 + 0xffff)
    expect(await odd(v => v.files.set('a.png', jpeg))).toEqual([undefined, 1])
    expect(await odd(v => { v.files.set('a.png', jpeg); v.source.whole = async () => new Uint8Array(PICTURES.file + 1) })).toEqual(['here', 0])
  })
  it('an answer for a piece that is gone changes nothing', async () => {
    for (const late of ['head', 'whole']) {
      const w = world(); const book = await w.open()
      let answer; const real = w.source[late]
      w.source[late] = n => new Promise(resolve => { answer = () => resolve(w.files.get(n)) })
      const first = book.show(w.tree('<img src="a.png"/>'), w.source); await tick()
      w.source[late] = real
      await book.show(w.tree('<p>next</p>'), w.source)
      answer(); await first; await tick()
      expect([late, w.made.length, book.pictures()]).toEqual([late, 0, []])
    }
    const w = world(); const book = await w.open() // the size asked for twice, the page turned in between
    w.source.head = async () => Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0xff, 0xff, ...Array(40).fill(0)])
    let answer; w.source.whole = () => new Promise(resolve => { answer = resolve })
    const first = book.show(w.tree('<img src="a.png"/>'), w.source); await tick()
    await book.show(w.tree('<p>next</p>'), w.source); answer(pngBytes()); await first
    expect(w.made).toEqual([])
  })
  it('a frame that goes elsewhere, is not Mote\'s, or never starts is taken away', async () => {
    const w = world(); const onGone = vi.fn()
    await w.open({ onGone })
    const frame = w.parent.children[0]
    frame.dispatch('load'); frame.dispatch('load')
    expect([onGone.mock.calls.length, w.parent.children.length]).toEqual([1, 0])
    const other = world({ url: 'http://127.0.0.1/' })
    await expect(other.open()).rejects.toThrow('not Mote')
    expect(other.parent.children).toEqual([])
    vi.useFakeTimers()
    const never = world()
    const p = expect(createFrame(never.parent, {}, never.env)).rejects.toThrow('did not start')
    vi.advanceTimersByTime(8000); await p
    expect(never.parent.children).toEqual([])
  })
})

/* ---- a piece as pages. The stand-in lays 10 characters on a page of 100 px with 20 px between two; '_' is not drawn ---- */
const PER = 10
async function paged (body, { rtl = false, look = {}, own } = {}) {
  const w = world()
  const told = vi.fn(() => true)
  const textsOf = n => n.isText ? [n] : n.children.flatMap(textsOf)
  const flow = () => w.inner.body.all().find(e => e.attrs.class?.startsWith('flow'))
  const shift = () => parseFloat(/-?[\d.]+/.exec(flow().style.transform ?? '0')?.[0] ?? 0) || 0
  const at = (node, i) => { let n = 0; for (const t of textsOf(flow())) { if (t === node) return n + i; n += t.text.length } }
  const rect = p => { const left = (rtl ? -p * 120 - 100 : p * 120) + shift(); return { left: left + 1, right: left + 99, top: 0, bottom: 10 } }
  w.inner.createRange = () => { const r = {}; return Object.assign(r, { setStart (n, i) { r.n = n; r.a = i }, setEnd (n, i) { r.b = i }, getClientRects: () => Array.from({ length: r.b - r.a }, (_, i) => r.a + i).filter(i => r.n.text[i] !== '_').map(i => rect(Math.floor(at(r.n, i) / PER))) }) }
  w.inner.getSelection = () => w.chosen ?? ''
  w.inner.elementFromPoint = () => w.under ?? null
  const book = await w.open({ pages: told })
  const f = flow()
  Object.defineProperty(f, 'scrollWidth', { get: () => Math.ceil(textsOf(f).reduce((n, t) => n + t.text.length, 0) / PER) * 120 - 20 })
  f.getBoundingClientRect = () => ({ left: shift() - (rtl ? 100 : 0), right: shift(), top: 0 })
  const shape = { size: 20, lead: 1.5, top: 1, foot: 2, cols: 1, gap: 20, column: 100, width: 100, left: 5, high: 300, ...look }
  const paper = { bg: 'black', text: 'white', dim: 'x', line: 'x', accent: 'x', plate: 'x', chosen: 'x' }
  book.pages.look(shape, paper, { face: 'serif', rtl, lang: 'en', even: true, own })
  const show = async b => { const [t] = pieces(cleanChapter(`<html><body>${b}</body></html>`, { entry: r => r }).root); await book.show(t, { size: () => 20, head: async () => { throw new Error('no') }, whole: async () => new Uint8Array(0) }) }
  await show(body)
  return { ...w, w, book, pages: book.pages, told, flow: f, show, box: f.parent }
}
const letters = n => Array.from({ length: n }, (_, i) => 'abcdefghij'[i % 10]).join('')

describe('a piece as pages', () => {
  it('has one sheet of Mote\'s own, without an address in it', async () => {
    expect(PAGE_SHEET).not.toMatch(/url\(|@import|</)
    const p = await paged('<p>x</p>')
    expect(p.parent.children[0].attrs.srcdoc).toContain(PAGE_SHEET)
    expect(Object.keys(p.pages).every(k => typeof p.pages[k] === 'function')).toBe(true)
  })
  it('says where lines stand on the open page, and which character is the last on it', async () => {
    for (const rtl of [false, true]) {
      const { pages } = await paged(`<p>${letters(15)}</p><p>${letters(20)}</p>`, { rtl, look: { top: 40, left: 5 } })
      pages.go(1)
      expect(pages.lines(12, 18)).toEqual([{ edge: rtl ? 105 : 5, top: 40, height: 10, width: 100, rtl }])
      expect([pages.lines(0, 5), pages.lines(5, 12).length, pages.lines(12, 12), pages.last()]).toEqual([[], 1, [], 19])
      // the whole paragraph: what of it stands on this page
      pages.go(1); expect(pages.lines(16, 17, true).length).toBe(1); pages.go(0); expect([pages.lines(16, 17, true), pages.lines(12, 13), pages.lines(12, 13, true).length]).toEqual([[], [], 1])
      pages.go(3); expect(pages.last()).toBe(34)
    }
    expect((await paged('<hr/>')).pages.last()).toBe(null)
  })
  it('these words alone: a box to each line on the open page, where they stand', async () => {
    for (const rtl of [false, true]) {
      const { pages } = await paged(`<p>${letters(15)}</p><p>${letters(20)}</p>`, { rtl, look: { top: 40, left: 5 } })
      pages.go(1)
      const [a, ...more] = pages.lines(12, 14, 'each')
      expect([a.top, a.width < 100, a.edge >= 5 && a.edge + a.width <= 105, more]).toEqual([40, true, true, []])
      expect(a.edge).toBe(pages.boxes(12, 14)[0].left + 5 + (rtl ? 120 - 100 + 100 : -120))
      pages.go(0); expect(pages.lines(12, 14, 'each')).toEqual([])
    }
  })
  it('in two columns each has its own stretch', async () => {
    const { pages } = await paged(`<p>${letters(40)}</p>`, { look: { cols: 2, width: 220, gap: 20 } })
    pages.go(0)
    expect(pages.lines(0, 40)).toEqual([{ edge: 5, top: 1, height: 10, width: 100, rtl: false }, { edge: 125, top: 1, height: 10, width: 100, rtl: false }])
    expect(pages.last()).toBe(19)
  })
  it('counts its pages, opens one, and holds the number inside the piece', async () => {
    const { pages, flow, box } = await paged(`<p>${letters(35)}</p>`)
    expect(box.attrs.class).toBe('page wait')
    expect([pages.count(), pages.go(0), pages.first()]).toEqual([4, 0, 0])
    expect(box.attrs.class).toBe('page')
    expect([pages.go(2, true), flow.style.transform, flow.attrs.class, pages.page(), pages.first()]).toEqual([2, 'translateX(-240px)', 'flow even slide', 2, 20])
    expect([pages.go(99), flow.attrs.class, pages.go(-1)]).toEqual([3, 'flow even', 0])
  })
  it('two columns are one page', async () => {
    const { pages } = await paged(`<p>${letters(35)}</p>`, { look: { cols: 2, width: 220 } })
    expect(pages.count()).toBe(2)
    expect([pages.pageOf(15), pages.pageOf(25), pages.go(1), pages.first()]).toEqual([0, 1, 1, 20])
  })
  it('finds the page of every character, and of every page its first one, over several texts', async () => {
    const { pages } = await paged(`<p>${letters(7)}</p><p>${letters(3)}<b>${letters(14)}</b></p><p id="here">${letters(12)}</p>`)
    for (let c = 0; c < 36; c++) expect([c, pages.pageOf(c)]).toEqual([c, Math.floor(c / 10)])
    for (let p = 0; p < 4; p++) { pages.go(p); expect([p, pages.first()]).toEqual([p, p * 10]) }
    expect([pages.pageOf(-5), pages.pageOf(999)]).toEqual([0, 3])
  })
  it('what is not drawn is no first word, and a place in it is the next that is', async () => {
    const { pages } = await paged(`<p>${letters(8)}______${letters(8)}</p><p>____</p><p>${letters(6)}</p>`)
    pages.go(1); expect(pages.first()).toBe(14)
    expect([pages.pageOf(9), pages.pageOf(23), pages.pageOf(24)]).toEqual([1, 2, 2])
  })
  it('a piece without text has pages and no place', async () => {
    const { pages } = await paged('<p></p>')
    expect([pages.go(0), pages.first(), pages.pageOf(5)]).toEqual([0, null, 0])
  })
  it('right to left: the pages lie to the left', async () => {
    const { pages, flow } = await paged(`<p>${letters(35)}</p>`, { rtl: true })
    expect([pages.go(2), flow.style.transform, pages.first(), pages.pageOf(31), flow.attrs.dir]).toEqual([2, 'translateX(240px)', 20, 3, 'rtl'])
  })
  it('an id of the book leads to its page; one that is not here to none', async () => {
    const { pages, flow } = await paged(`<p>${letters(20)}</p><p id="note">${letters(5)}</p>`)
    flow.all().find(e => e.attrs.id === 'b-note').rect = { left: 241, right: 260, top: 0, bottom: 9 }
    expect([pages.pageOfId('note'), pages.pageOfId('no'), pages.pageOfId('constructor')]).toEqual([2, null, null])
  })
  it('a shift the browser makes by itself (a find, a focus) becomes a page', async () => {
    const { pages, box, told } = await paged(`<p>${letters(35)}</p>`)
    pages.go(0); box.scrollLeft = 245; box.dispatch('scroll')
    expect([box.scrollLeft, pages.page(), told.mock.calls]).toEqual([0, 2, [[{ type: 'moved', page: 2 }]]])
    box.dispatch('scroll'); expect(told).toHaveBeenCalledTimes(1)
  })
  it('a picture that is left out is a box that says so', async () => {
    const { flow, show } = await paged('<p><img src="https://far.example/a.png"/></p>')
    expect(flow.textContent).toBe('not shown')
    await show('<p><img src="here.png"/></p>'); await tick()
    expect(flow.textContent).toBe('not shown') // it could not be read
  })
  it('asks the browser once whether it breaks words of a language', async () => {
    const { pages, inner } = await paged('<p>x</p>')
    const real = inner.createElement
    inner.createElement = t => { const el = real(t); el.getBoundingClientRect = () => ({ height: el.style.hyphens === 'auto' && el.attrs.lang !== 'xx' ? 60 : 30 }); return el }
    expect([pages.breaks('en'), pages.breaks('ru'), pages.breaks('xx'), pages.breaks('')]).toEqual([true, true, false, false])
    expect(inner.body.textContent).toBe('x')
  })
  it('a link at a point, for the pane above a frame that hears nothing', async () => {
    const { w, flow, pages } = await paged('<p><a href="#note">a</a><b>b</b></p>')
    w.under = flow.all().find(e => e.attrs['data-to'])
    expect(pages.linkAt(1, 1)).toEqual({ to: '#note', out: null })
    w.under = flow.all().find(e => e.tagName === 'B'); expect(pages.linkAt(1, 1)).toBe(null)
  })
})

describe('the book\'s own layout', () => {
  const files = { 'f.ttf': fontBytes(), 'no.ttf': new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>'), 'a.png': pngBytes() }
  const source = { size: n => files[n]?.length ?? (n === 'big.ttf' ? FONT_LIMITS.file + 1 : 9), head: async n => files[n], whole: vi.fn(async n => { if (!files[n]) throw new Error('gone'); return files[n] }) }
  const style = (o = {}) => ({ layout: '#own p{margin-left:2em}', colors: '#own p{color:#112233}', fonts: '#own p{font-family:"m-f1",var(--face)}', faces: [{ name: 'f.ttf', family: 'm-f1', weight: 'bold', style: 'normal', range: 'u+20-7e' }], ...o })
  const paper = { bg: 'x', text: 'x', dim: 'x', line: 'x', accent: 'x', plate: 'x', chosen: 'x' }
  const on = { layout: true, letters: true, colors: true }
  const tree = body => pieces(cleanChapter(`<html><body>${body}</body></html>`, { entry: r => r }).root)[0]
  async function worn (own, s = style(), body = '<p>abc</p>') {
    const p = await paged('<p>x</p>', { own })
    const css = () => p.inner.documentElement.children.filter(e => e.tagName === 'STYLE')
    const wear = o => p.pages.look({ size: 20, lead: 1.5, top: 1, cols: 1, gap: 20, width: 100, left: 5, high: 300 }, paper, { face: 'serif', own: o })
    const show = (b = body, x = s) => p.book.show(tree(b), source, x)
    return { ...p, css, wear, show, said: await show() }
  }
  it('off: no second sheet, and a picture as ever', async () => {
    const p = await worn(undefined, null, '<p>abc<img src="a.png"/></p>')
    expect([p.css(), p.els('img')[0].style.width, p.said]).toEqual([[], '8px', undefined])
  })
  it('a sheet with Mote\'s nonce and words; colors, layout and letters each by themselves', async () => {
    const p = await worn(on)
    const [el] = p.css()
    expect(el.attrs).toEqual({ nonce: '07'.repeat(16) })
    expect(el.textContent).toBe(`@font-face{font-family:"m-f1";src:url("blob:1");font-weight:bold;font-style:normal;unicode-range:u+20-7e}\n${OWN_SHEET}\n${Object.values(style()).slice(0, 3).join('\n')}`)
    expect([p.made[0].type, p.flow.attrs.id, p.flow.children[0].attrs.class]).toEqual(['font/ttf', 'own', 'm-body'])
    p.wear({ ...on, colors: false }); expect(el.textContent).not.toContain('color:#1')
    p.wear({ letters: true }); expect([el.textContent.includes('margin-left'), el.textContent.includes('m-f1')]).toEqual([false, true])
    p.wear({ layout: true }); expect(el.textContent).toBe(OWN_SHEET + '\n#own p{margin-left:2em}')
    p.wear({}); expect([el.textContent, p.css().length]).toEqual(['', 1])
  })
  it('a sheet that does not read like one of Mote\'s is not used at all', async () => {
    const p = await worn(on, style({ colors: 'p{background:url(x)}' })); expect(p.css()).toEqual([])
  })
  it('a picture leaves its width to the book, and stands still', async () => {
    const p = await worn(on, style(), '<p>abc<img src="a.png"/></p>')
    expect([p.els('img')[0].style['--w'], p.els('img')[0].style.width]).toEqual(['8px', undefined])
    const gif = Uint8Array.from([71, 73, 70, 56, 57, 97, 1, 0, 1, 0, 0, 0, 0, ...Array(2).fill([0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 68, 1, 0]).flat(), 0x3b])
    files['m.gif'] = gif
    await p.show('<p><img src="m.gif"/></p>'); await tick()
    expect(p.made.at(-1).size).toBe(gif.length - 15)
    const webp = new Uint8Array(40); webp.set(new TextEncoder().encode('RIFF....WEBPVP8X')); webp[20] = 2; files['m.webp'] = webp
    await p.show('<p><img src="m.webp"/></p>'); await tick()
    expect(p.els('img')).toEqual([])
  })
  it('fonts: held until the book is closed; none too large, damaged or beyond the limits', async () => {
    source.whole.mockClear()
    const face = (name, i = 0) => ({ name, family: 'm-f' + i, weight: 'normal', style: 'normal', range: '' })
    const p = await worn(on, style({ faces: ['f.ttf', 'no.ttf', 'gone.ttf', 'big.ttf'].map(face) }))
    await p.show()
    expect([source.whole.mock.calls.map(c => c[0]), p.made.length, p.css()[0].textContent.match(/@font-face/g).length, p.revoked]).toEqual([['f.ttf', 'no.ttf', 'gone.ttf'], 1, 1, []])
    for (let i = 0; i < 30; i++) files[`f${i}.ttf`] = files['f.ttf']
    await p.show('<p>a</p>', style({ faces: Array.from({ length: 30 }, (_, i) => face(`f${i}.ttf`, i)) }))
    expect(source.whole.mock.calls).toHaveLength(FONT_LIMITS.faces)
    p.book.destroy(); expect(p.revoked).toHaveLength(14)
  })
  it('all fonts of a book have one limit together', async () => {
    const large = new Uint8Array(FONT_LIMITS.file); large.set(files['f.ttf'])
    for (let i = 0; i < 6; i++) files[`l${i}`] = large
    const p = await worn(on, style({ faces: Array.from({ length: 6 }, (_, i) => ({ name: 'l' + i, family: 'm-f' + i, weight: 'normal', style: 'normal', range: '' })) }))
    expect(p.made).toHaveLength(4)
  })
  it('letters are waited for, but not for long', async () => {
    const p = await worn(on)
    const load = vi.fn(async () => {}); p.inner.fonts = new Set([{ load }])
    await p.show(); expect(load).toHaveBeenCalledTimes(1)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    p.inner.fonts = new Set([{ load: () => new Promise(() => {}) }])
    let done = false; const shown = p.show().then(() => { done = true })
    await tick(); expect(done).toBe(false)
    vi.advanceTimersByTime(3000); await shown; expect(done).toBe(true)
  })
  it('a piece that came meanwhile wins', async () => {
    const p = await worn(on)
    const a = p.show('<p>aaa</p>', style({ faces: [{ name: 'f1.ttf', family: 'm-f1', weight: 'normal', style: 'normal', range: '' }] })); const b = p.show('<p>bbb</p>')
    await Promise.all([a, b]); expect(p.flow.textContent).toBe('bbb')
  })
  it('a layout that hides the words is taken off, and said', async () => {
    const p = await worn(on)
    const hidden = by => { const make = p.inner.createRange; p.inner.createRange = () => { const r = make(); const all = r.getClientRects; return Object.assign(r, { getClientRects: () => by(p.css()[0]?.textContent ?? '') ? [] : all().map(x => ({ ...x, bottom: 20 })) }) } }
    hidden(css => css.includes('margin-left'))
    expect(await p.show(`<p>${letters(150)}</p>`)).toBe(undefined) // few words say nothing
    expect(await p.show(`<p>${letters(300)}</p>`)).toBe('hidden')
    expect(p.css()[0].textContent).not.toContain('margin-left')
    p.wear(on); hidden(() => true) // hidden in Mote's layout too: not the book's doing
    expect(await p.show(`<p>${letters(300)}</p>`)).toBe(undefined)
    expect(p.css()[0].textContent).toContain('margin-left')
  })
})

describe('one long page', () => {
  async function tall () {
    const p = await paged(`<p>${letters(35)}</p>`, { look: { high: 130, size: 20, lead: 1.5 } })
    const { pages, flow, box } = p
    Object.defineProperty(flow, 'scrollHeight', { get: () => 430 })
    const paper = { bg: 'black', text: 'white', dim: 'x', line: 'x', accent: 'x', plate: 'x', chosen: 'x' }
    box.scrollTop = 0
    pages.look({ size: 20, lead: 1.5, top: 1, foot: 2, cols: 1, gap: 20, column: 100, width: 100, left: 5, high: 130 }, paper, { face: 'serif', long: true })
    // ten characters a line, lines of 100 px
    box.getBoundingClientRect = () => ({ top: 0 })
    flow.getBoundingClientRect = () => ({ top: -box.scrollTop, left: 0, right: 100 })
    const textsOf = n => n.isText ? [n] : n.children.flatMap(textsOf)
    p.w.inner.createRange = () => { const r = {}; return Object.assign(r, { setStart (n, i) { r.n = n; r.a = i }, setEnd (n, i) { r.b = i }, getClientRects: () => Array.from({ length: r.b - r.a }, (_, i) => r.a + i).map(i => { const line = Math.floor((textsOf(flow).slice(0, textsOf(flow).indexOf(r.n)).reduce((n, t) => n + t.text.length, 0) + i) / 10); return { top: line * 100 - box.scrollTop, bottom: line * 100 + 100 - box.scrollTop, left: 0, right: 10 } }) }) }
    return p
  }
  it('counts screenfuls, scrolls, and knows the first character and the place of one', async () => {
    const { pages, box, flow } = await tall()
    expect([pages.count(), pages.go(0), pages.first(), flow.style.transform]).toEqual([4, 0, 0, 'none'])
    expect(pages.move(1)).toBe(true)
    expect([box.scrollTop, pages.page(), pages.first()]).toEqual([100, 1, 10])
    expect(pages.move(1) && pages.move(1)).toBe(true)
    expect([box.scrollTop, pages.page(), pages.move(1)]).toEqual([300, 3, false])
    expect(pages.move(-1)).toBe(true)
    pages.go(pages.pageOf(15)); expect([box.scrollTop, pages.first()]).toEqual([100, 10])
    pages.go(0); expect(pages.move(-1)).toBe(false)
  })
  it('lines are where they were scrolled to', async () => {
    const { pages } = await tall()
    pages.go(1)
    expect(pages.lines(10, 20, 'each').length).toBeGreaterThan(0)
    expect([pages.lines(10, 20), pages.lines(0, 10), pages.last()]).toEqual([[{ edge: 0, top: 1, height: 99, width: 100, rtl: false }], [], null])
  })
  it('a scroll of the reader’s is told, Mote’s own is not', async () => {
    const { pages, box, told } = await tall()
    pages.go(1); box.dispatch('scroll'); expect(told).not.toHaveBeenCalled()
    box.scrollTop = 220; box.dispatch('scroll')
    expect(told.mock.calls).toEqual([[{ type: 'moved', scrolled: true }]])
  })
  it('the wheel scrolls by itself until the end, and what follows at once turns nothing', async () => {
    const { pages, box, told, w } = await tall()
    pages.go(0)
    const wheel = (dy, t) => { const ev = { deltaX: 0, deltaY: dy, deltaMode: 0, timeStamp: t, preventDefault: vi.fn() }; w.inner.dispatch('wheel', ev); return ev.preventDefault.mock.calls.length }
    expect([wheel(50, 0), told.mock.calls.length]).toEqual([0, 0])
    box.scrollTop = 300
    expect([wheel(50, 100), told.mock.calls.length]).toEqual([1, 0])
    expect([wheel(50, 900), told.mock.calls.at(-1)[0].type]).toEqual([1, 'wheel'])
    expect(wheel(-50, 1000)).toBe(0)
  })
})

describe('what is done on a page', () => {
  const pane = opts => { const el = new El('div'); const told = vi.fn(() => true); hearPages(el, told, { size: () => ({ width: 300, height: 600 }), ...opts }); return { el, told, last: () => told.mock.calls.at(-1)?.[0], at: (x, y = 0, o) => ({ clientX: x, clientY: y, timeStamp: 0, pointerType: 'touch', target: el, preventDefault: vi.fn(), ...o }) } }
  it('a press, and not the one that ends a drag or chose words', () => {
    let chosen = false
    const { el, told, last, at } = pane({ chosen: () => chosen })
    el.dispatch('pointerdown', at(250)); el.dispatch('pointerup', at(252)); el.dispatch('click', at(252))
    expect(last()).toEqual({ type: 'press', x: 252, width: 300 })
    el.dispatch('pointerdown', at(250, 0, { pointerType: 'mouse' })); el.dispatch('pointerup', at(100, 0, { pointerType: 'mouse' })); el.dispatch('click', at(100))
    expect(told).toHaveBeenCalledTimes(1)
    chosen = true; el.dispatch('click', at(5)); el.dispatch('pointerdown', at(250)); el.dispatch('pointerup', at(0))
    expect(told).toHaveBeenCalledTimes(1)
  })
  it('a tap whose click the browser keeps counts once, a little later', () => {
    vi.useFakeTimers()
    const { el, told, last, at } = pane()
    const tap = t => { el.dispatch('pointerdown', at(9, 0, { timeStamp: t })); el.dispatch('pointerup', at(9, 0, { timeStamp: t + 50 })) }
    tap(0); expect(told).not.toHaveBeenCalled()
    vi.advanceTimersByTime(80); expect([last(), told.mock.calls.length]).toEqual([{ type: 'press', x: 9, width: 300 }, 1])
    el.dispatch('click', at(9, 0, { timeStamp: 200 })); expect(told).toHaveBeenCalledTimes(1) // it came after all
    tap(2000); el.dispatch('click', at(9, 0, { timeStamp: 2051 })); vi.advanceTimersByTime(500); expect(told).toHaveBeenCalledTimes(2)
    el.dispatch('pointerdown', at(9, 0, { timeStamp: 4000 })); el.dispatch('pointerup', at(9, 0, { timeStamp: 4900 })); vi.advanceTimersByTime(500) // held: the browser's own
    expect(told).toHaveBeenCalledTimes(2)
    vi.useRealTimers()
  })
  it('a swipe by a finger; a second finger and a gesture the browser took are none', () => {
    const { el, told, last, at } = pane()
    el.dispatch('pointerdown', at(250)); el.dispatch('pointerup', at(100, 8, { timeStamp: 120 }))
    expect(last()).toEqual({ type: 'swipe', dx: -150, dy: 8, ms: 120 })
    el.dispatch('pointerdown', at(250, 0, { isPrimary: false })); el.dispatch('pointerup', at(0))
    el.dispatch('pointerdown', at(250)); el.dispatch('pointercancel'); el.dispatch('pointerup', at(0))
    expect(told).toHaveBeenCalledTimes(1)
  })
  it('the wheel, but not with Ctrl (the browser\'s zoom); the mouse, but no finger', () => {
    const { el, told, last, at } = pane()
    const ev = at(0, 0, { deltaX: 1, deltaY: 120, deltaMode: 0 }); el.dispatch('wheel', ev)
    expect([last(), ev.preventDefault.mock.calls.length]).toEqual([{ type: 'wheel', dx: 1, dy: 120, mode: 0 }, 1])
    el.dispatch('wheel', at(0, 0, { ctrlKey: true })); el.dispatch('pointermove', at(0, 9))
    expect(told).toHaveBeenCalledTimes(1)
    el.dispatch('pointermove', at(0, 9, { pointerType: 'mouse' })); expect(last()).toEqual({ type: 'move', y: 9, height: 600 })
  })
  it('a key is told as it is and taken from the browser when it was used; Enter follows a link', () => {
    const { el, told, last, at } = pane({ hit: x => x === 7 ? { to: '#a', out: null } : null })
    const key = { ...at(0), key: 'ArrowRight', shiftKey: true, ctrlKey: false, altKey: false, metaKey: false }
    el.dispatch('keydown', key)
    expect([last(), key.preventDefault.mock.calls.length]).toEqual([{ type: 'key', key: 'ArrowRight', shiftKey: true, ctrlKey: false, altKey: false, metaKey: false }, 1])
    told.mockReturnValue(false); el.dispatch('keydown', key); expect(key.preventDefault).toHaveBeenCalledTimes(1)
    el.dispatch('keydown', { ...at(7), key: 'Enter' }); expect(last()).toEqual({ type: 'link', to: '#a', out: null })
    el.dispatch('click', at(7)); expect(last()).toEqual({ type: 'link', to: '#a', out: null })
  })
})

describe('tables, pictures and marks of a piece', () => {
  it('a table stands in a box that scrolls only when it is wider than the column', async () => {
    const p = await paged('<p>a</p><table><tr><td>one</td></tr></table>')
    const box = () => p.flow.all().find(e => e.attrs.class?.startsWith('box'))
    const table = () => box().children[0]
    expect([box().tagName, table().tagName]).toEqual(['DIV', 'TABLE'])
    p.pages.go(0)
    expect(box().attrs.class).toBe('box')
    await p.show('<table><tr><td>wide</td></tr></table>')
    Object.assign(box(), { clientWidth: 100, scrollWidth: 300, scrollLeft: 0, clientHeight: 100, scrollHeight: 100, scrollTop: 0 })
    box().rect = { left: 1, right: 99, top: 0, bottom: 10 }
    Object.assign(table(), { offsetWidth: 300, offsetHeight: 50 })
    p.pages.look({ size: 20, lead: 1.5, top: 1, foot: 2, cols: 1, gap: 20, column: 100, width: 100, left: 5, high: 300 }, { bg: 'x', text: 'x', dim: 'x', line: 'x', accent: 'x', plate: 'x', chosen: 'x' }, { face: 'serif' })
    p.pages.go(0)
    expect(box().attrs.class).toBe('box wide more')
    // its words are on the box's page, however far they are scrolled
    expect([p.pages.pageOf(0), p.pages.first()]).toEqual([0, 0])
    box().scrollLeft = 200; p.inner.dispatch('scroll', { target: box() })
    expect(box().attrs.class).toBe('box wide less')
    const wheel = (target, over = {}) => { const ev = { target, deltaX: 0, deltaY: 0, deltaMode: 0, timeStamp: 5000, preventDefault: vi.fn(), ...over }; p.inner.dispatch('wheel', ev); return ev.preventDefault.mock.calls.length }
    expect(wheel(box(), { deltaX: 40 })).toBe(0)
    expect(wheel(box(), { deltaY: 40, shiftKey: true, timeStamp: 6000 })).toBe(0)
    expect(wheel(box(), { deltaY: 40, timeStamp: 7000 })).toBe(1) // nothing to scroll down: a turn
  })
  it('a press on a picture says which, and whether it fills the page; a small or lost one is words', async () => {
    const p = await paged('<p>x</p>')
    await p.book.show(p.w.tree('<img src="a.png"/>'), p.w.source)
    const img = p.flow.all().find(e => e.tagName === 'IMG')
    const press = rect => {
      img.rect = rect; img.parentNode = img.parent
      p.told.mockClear()
      p.inner.dispatch('click', { target: img, clientX: 7, timeStamp: 9000, preventDefault () {} })
      return p.told.mock.calls[0][0]
    }
    const big = press({ left: 0, right: 390, top: 0, bottom: 580 })
    expect([big.big, big.picture.tag, big.picture.pic]).toEqual([true, 'img', 'a.png'])
    expect(press({ left: 0, right: 100, top: 0, bottom: 100 })).toMatchObject({ big: false })
    expect(press({ left: 0, right: 20, top: 0, bottom: 20 }).picture).toBeUndefined()
    p.w.under = img; img.rect = { left: 0, right: 100, top: 0, bottom: 100 }
    expect(p.pages.shotAt(1, 1).picture).toBeTruthy()
    img.attrs['data-lost'] = 'here'
    expect(press({ left: 0, right: 390, top: 0, bottom: 580 }).picture).toBeUndefined()
  })
  it('marks stretches of the chapter, the chosen one apart; without the browser\'s highlights nothing is done', async () => {
    const p = await paged('<p>abcde <i>fghij</i> klmno</p>')
    p.pages.go(0)
    expect(() => p.pages.mark([[0, 3]], 0)).not.toThrow()
    const all = new Map()
    p.inner.defaultView = { CSS: { highlights: all }, Highlight: class { constructor (...r) { this.ranges = r } } }
    const made = []
    p.inner.createRange = () => { const r = { setStart (n, i) { r.a = [n.text, i] }, setEnd (n, i) { r.b = [n.text, i] } }; made.push(r); return r }
    p.pages.mark([[0, 3], [6, 11], [12, 17], [90, 95]], 1)
    expect(all.get('mote-hit').ranges.map(r => [r.a, r.b])).toEqual([[['abcde ', 0], ['abcde ', 3]], [[' klmno', 1], [' klmno', 6]]])
    expect(all.get('mote-cur').ranges[0].a).toEqual(['fghij', 0])
    p.pages.mark([])
    expect([...all]).toEqual([])
  })
})

describe('what is chosen in the book, and where a stretch of it lies', () => {
  beforeEach(() => { vi.useFakeTimers() })
  const range = (a, i, b, j) => ({ startContainer: a, startOffset: i, endContainer: b, endOffset: j, intersectsNode: n => n === a || n === b })
  const choose = (r, sel) => { r.inner.getSelection = () => sel ? { rangeCount: 1, isCollapsed: false, getRangeAt: () => sel, removeAllRanges: vi.fn(), toString: () => 'x' } : { rangeCount: 0, isCollapsed: true }; r.inner.dispatch('selectionchange', {}) }
  const texts = n => n.isText ? [n] : n.children.flatMap(texts)
  const said = r => r.told.mock.calls.map(c => c[0]).filter(e => e.type === 'select')
  it('is told as counts once it rests, and not while the button is down', async () => {
    const r = await paged('<p>abcde</p><p>fghij</p>')
    const [a, b] = texts(r.flow)
    r.inner.dispatch('pointerdown', { pointerType: 'mouse' })
    choose(r, range(a, 2, b, 3)); vi.advanceTimersByTime(3000)
    expect(said(r)).toEqual([])
    r.inner.dispatch('pointerup', {}); vi.advanceTimersByTime(20)
    expect(said(r)).toEqual([{ type: 'select', from: 2, to: 8, touch: false }])
    r.inner.dispatch('pointerup', {}); choose(r, null); vi.advanceTimersByTime(250)
    expect(said(r).at(-1)).toEqual({ type: 'select', from: null, to: null, touch: false })
  })
  it('a finger\'s choice is told as one, and nothing after the frame is gone', async () => {
    const r = await paged('<p>abcde</p>'); const [a] = texts(r.flow)
    r.inner.dispatch('pointerdown', { pointerType: 'touch' })
    choose(r, range(a, 1, a, 1)); vi.advanceTimersByTime(250); expect(said(r).at(-1)).toMatchObject({ from: null })
    choose(r, range(a, 1, a, 4)); vi.advanceTimersByTime(250); expect(said(r).at(-1)).toEqual({ type: 'select', from: 1, to: 4, touch: true })
    r.pages.unselect()
    const n = said(r).length; choose(r, range(a, 1, a, 4)); r.book.destroy(); vi.advanceTimersByTime(250); expect(said(r)).toHaveLength(n)
  })
  it('a stretch has a box for each line, counted from the piece, wherever the piece is moved to', async () => {
    const r = await paged(`<p>${letters(25)}</p>`)
    expect(r.pages.boxes(8, 12)).toEqual([{ left: 1, top: 0, width: 98, height: 10 }, { left: 121, top: 0, width: 98, height: 10 }])
    const was = r.pages.boxes(8, 12); r.pages.go(1)
    expect(r.pages.boxes(8, 12)).toEqual(was)
    expect([r.pages.boxes(5, 5), r.pages.boxes(90, 99), r.pages.spot().x, r.pages.spot().y]).toEqual([[], [], -120, 0])
    r.pages.go(0, true); expect(r.pages.spot()).toMatchObject({ slide: true, left: 5, width: 100, high: 300 })
  })
  it('says which characters are on the open page, and when lines may lie elsewhere', async () => {
    const r = await paged(`<p>${letters(25)}</p>`)
    expect([0, 9, 10, 24].map(r.pages.shows)).toEqual([true, true, false, false]); r.pages.go(2)
    expect([24, 99, -1].map(r.pages.shows)).toEqual([true, false, false])
    const n = r.pages.laid(); r.pages.go(1); expect(r.pages.laid()).toBe(n)
    await r.show('<p>x</p>'); expect(r.pages.laid()).not.toBe(n)
    await r.show(''); expect([r.pages.shows(0), r.pages.boxes(0, 5)]).toEqual([false, []])
  })
  it('on one long page it goes by what the window shows', async () => {
    const r = await paged(`<p>${letters(25)}</p>`, { look: {} })
    r.pages.look({ size: 20, lead: 1.5, top: 1, foot: 2, cols: 1, gap: 20, column: 100, width: 100, left: 5, high: 300 }, { bg: 'black', text: 'white', dim: 'x', line: 'x', accent: 'x', plate: 'x', chosen: 'x' }, { face: 'serif', lang: 'en', long: true })
    // what stands above the piece (a heading's own room) is in the measure, not only how far it was scrolled
    r.flow.getBoundingClientRect = () => ({ left: 9, top: 18 })
    expect(r.pages.spot()).toMatchObject({ left: 9, top: 1, x: 0, y: 17 }); expect(typeof r.pages.shows(0)).toBe('boolean')
  })
})
