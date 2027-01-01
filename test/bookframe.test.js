import { describe, it, expect, vi, afterEach } from 'vitest'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { createFrame, frameHtml, framePolicy, bookBlob, picturesNear, SANDBOX, SHEET, PICTURES } from '../js/bookframe.js'
import { cleanChapter } from '../js/bookclean.js'
import { pngBytes } from './hostilebook.js'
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
  const NEW = /^(?:book(?:clean|css|frame|zip|place|marks|pair|name|page)|epub|reading|texts)\.js$/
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
    for (const f of ['app.js', 'ui.js']) expect(readFileSync('js/' + f, 'utf8')).not.toMatch(/from '\.\/book(?:clean|frame)\.js'/)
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
    this.classList = { add: c => { this.attrs.class = [...new Set([...has(), c])].join(' ') }, remove: c => { this.attrs.class = has().filter(x => x !== c).join(' ') } }
  }

  hasAttribute (k) { return k in this.attrs }
  removeAttribute (k) { delete this.attrs[k] }
  getBoundingClientRect () { return this.rect }
}
function world ({ url = 'about:srcdoc', hears = true } = {}) {
  const inner = fakeDoc()
  Object.assign(inner, {
    URL: url,
    createElement: t => new Node2(t),
    createElementNS: (ns, t) => new Node2(t, ns),
    createTextNode: text => ({ text, isText: true }),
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
