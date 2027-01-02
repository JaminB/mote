// A picture alone: its tree, how close it can be looked at, and what closes it.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { El, doc } from './fakedom.js'
import { alone, zoomed, held, pictureSheet, openPicture, ZOOM } from '../js/bookpicture.js'
import { frameHtml } from '../js/bookframe.js'
import { PAPERS } from '../js/readset.js'

class Node3 extends El {
  nodeType = 1
  set className (v) { this.attrs.class = v }
  get dataset () { return new Proxy({}, { set: (_, k, v) => { this.attrs['data-' + k] = String(v); return true } }) }
  click () { this.dispatch('click', {}) }
}
let root
beforeEach(() => {
  root = doc()
  root.createElement = t => new Node3(t)
  root.createTextNode = text => ({ text, isText: true })
  vi.stubGlobal('document', root)
})
afterEach(() => vi.unstubAllGlobals())
const tick = () => new Promise(resolve => setImmediate(resolve))

describe('the picture\'s own tree', () => {
  it('is the picture as it is on the page, a drawing as elements, and never a file', () => {
    const svg = { tag: 'svg', svg: true, attrs: { width: '40', height: '30', class: 'b-x' }, style: { display: 'none' }, children: [{ tag: 'rect', svg: true, attrs: {}, children: [] }] }
    expect(alone(svg)).toEqual({ tag: 'div', attrs: {}, children: [{ tag: 'svg', svg: true, attrs: { width: '40', height: '30', viewBox: '0 0 40 30' }, children: svg.children }] })
    expect(alone({ tag: 'img', attrs: { width: '10' }, pic: 'a.png', children: [] }).children[0]).toEqual({ tag: 'img', attrs: { width: '10' }, pic: 'a.png', children: [] })
    expect(alone({ tag: 'svg', svg: true, attrs: {}, children: [] }).children[0].attrs).toEqual({})
  })
  it('has a sheet of Mote\'s words alone, which the frame takes', () => {
    const sheet = pictureSheet(PAPERS.dark)
    expect(sheet).not.toMatch(/url\(|@import|</)
    expect(() => frameHtml('0'.repeat(32), sheet)).not.toThrow()
  })
})

describe('looking closer', () => {
  it('grows about the point, up to eight times, and never leaves the window', () => {
    expect(zoomed({ z: 1, x: 0, y: 0 }, 2, 100, 50, 400, 200)).toEqual({ z: 2, x: -100, y: -50 })
    expect(zoomed({ z: 2, x: -100, y: -50 }, 0.25, 0, 0, 400, 200)).toEqual({ z: 1, x: 0, y: 0 })
    expect(zoomed({ z: 1, x: 0, y: 0 }, 99, 0, 0, 400, 200).z).toBe(ZOOM.most)
    expect(held({ z: 2, x: 50, y: -900 }, 400, 200)).toEqual({ z: 2, x: 0, y: -200 })
  })
})

describe('the picture on the screen', () => {
  const open = (over = {}) => {
    const host = new Node3('div'); root.body.append(host)
    const book = { show: vi.fn(async () => {}), update: vi.fn(), destroy: vi.fn() }
    const onClose = vi.fn()
    const made = vi.fn(async () => book)
    const view = openPicture({ host, node: { tag: 'img', attrs: { alt: 'a lamp' }, pic: 'a.png', children: [] }, source: 'src', paper: PAPERS.dark, frame: made, size: () => ({ width: 400, height: 200 }), onClose, ...over })
    const stage = host.querySelector('.rpicin'); const pane = host.querySelector('.rpicpane')
    const point = (type, id, x, y) => pane.dispatch(type, { pointerId: id, clientX: x, clientY: y })
    return { host, book, made, view, stage, pane, point, onClose, el: host.querySelector('.rpic') }
  }
  it('is built in a frame of its own, named, and closed by a press', async () => {
    const p = open(); await tick()
    expect([p.el.attrs['aria-label'], p.made.mock.calls[0][0] === p.stage, root.activeElement.attrs['aria-label']]).toEqual(['a lamp', true, 'close the picture'])
    expect(p.book.show).toHaveBeenCalledWith(expect.objectContaining({ tag: 'div' }), 'src')
    p.point('pointerup', 9, 0, 0); expect(p.onClose).not.toHaveBeenCalled()
    p.point('pointerdown', 1, 10, 10); p.point('pointerup', 1, 11, 10)
    p.view.close()
    expect([p.onClose.mock.calls.length, p.book.destroy.mock.calls.length, p.host.children]).toEqual([1, 1, []])
  })
  it('the wheel, two fingers and a drag look closer and move, and none of them closes', async () => {
    const p = open(); await tick()
    const preventDefault = vi.fn()
    p.pane.dispatch('wheel', { deltaY: -400, deltaMode: 0, clientX: 0, clientY: 0, preventDefault })
    expect(preventDefault).toHaveBeenCalled()
    expect(p.stage.style.transform).toMatch(/^translate\(0px, 0px\) scale\(2\.2/)
    p.view.fit(); expect([p.stage.style.transform, p.book.update.mock.calls.length]).toEqual(['translate(0px, 0px) scale(1)', 1])
    p.point('pointermove', 1, 5, 5) // a mouse that only passes
    p.point('pointerdown', 1, 100, 100); p.point('pointerdown', 2, 200, 100)
    p.point('pointermove', 2, 300, 100)
    expect(p.stage.style.transform).toContain('scale(2)')
    p.point('pointerup', 2, 300, 100); p.point('pointerup', 1, 100, 100)
    p.point('pointerdown', 1, 100, 100); p.point('pointermove', 1, 60, 90); p.point('pointerup', 1, 60, 90)
    p.point('pointerdown', 3, 1, 1); p.pane.dispatch('pointercancel', { pointerId: 3 })
    expect(p.onClose).not.toHaveBeenCalled()
    p.view.zoom(0.01); expect(p.stage.style.transform).toBe('translate(0px, 0px) scale(1)')
    p.host.querySelector('.rx').click(); expect(p.onClose).toHaveBeenCalled()
  })
  it('a frame that comes after the picture was closed, or does not come, is no picture left behind', async () => {
    let give
    const book = { destroy: vi.fn(), show: vi.fn() }
    const p = open({ frame: () => new Promise(resolve => { give = resolve }) })
    p.view.close(); give(book); await tick()
    expect([book.destroy.mock.calls.length, book.show.mock.calls.length]).toEqual([1, 0])
    const q = open({ frame: async () => { throw new Error('no frame') } }); await tick()
    expect([q.onClose.mock.calls.length, q.host.children]).toEqual([1, []])
  })
})
