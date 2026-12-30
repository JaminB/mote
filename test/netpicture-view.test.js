import { describe, it, expect } from 'vitest'
import { El } from './fakedom.js'
import { netBand, fillAround } from '../js/netpicture-view.js'
import { newNet, begin, answer, geometry, setState } from '../js/netpicture.js'

const h = (tag, props, ...kids) => {
  const attrs = {}; const on = []; let data = null
  for (const [k, v] of Object.entries(props || {})) { if (k === 'data') data = v; else if (k.startsWith('on')) on.push([k.slice(2), v]); else attrs[k] = v }
  const el = new El(tag, attrs, kids)
  el.dataset = { ...data }
  return el
}
const person = (i, more = {}) => ({ key: 'k' + i, name: 'person-' + i, songs: 1, free: true, line: null, speed: null, album: false, find: i, title: 'Tide', of: 1, has: 1, finds: [i], ...more })
function setup (list = [person(1), person(2)]) {
  const M = newNet(geometry(800, 160)); begin(M, 1, 0); answer(M, list, 0)
  const log = { lights: [], go: [], paint: 0 }
  const view = netBand(h, { model: () => M, now: () => 9999, paint: () => log.paint++, lights: n => log.lights.push(n), go: n => log.go.push(n) })
  view.update(list.length)
  const [line, , told, dot] = view.el.elements.slice(1)
  return { M, view, log, line, told, dot }
}
const at = (M, k, more = {}) => ({ offsetX: M.people.get(k).x, offsetY: M.people.get(k).y, ...more })
const key = (canvas, name, more = {}) => { let kept = false; canvas.dispatch('keydown', { key: name, preventDefault: () => { kept = true }, stopPropagation () {}, ...more }); return kept }

describe('netBand', () => {
  it('a canvas that takes the keyboard and a remote, a line, a legend and one sentence', () => {
    const { view, line, told } = setup()
    expect(view.canvas.attrs).toMatchObject({ tabindex: '0', role: 'application' })
    expect(view.canvas.dataset).toEqual({ k: 'npic', pad: 'target' })
    expect(line.textContent).toContain('Point at a dot')
    expect(told.textContent).toBe('2 people answered, 2 can start now.')
    expect(view.el.textContent).toContain('a whole album')
  })
  it('pointing names the person, in an isolated element, and lights the row', () => {
    const { M, view, log, line } = setup([person(1, { name: '<b>x</b>' }), person(2)])
    view.canvas.dispatch('pointermove', at(M, 'k1'))
    expect(line.elements[0].tagName).toBe('BDI')
    expect(line.elements[0].textContent).toBe('<b>x</b>')
    expect(log.lights).toEqual([1]); expect([...M.lit]).toEqual(['k1'])
    view.canvas.dispatch('pointerleave', {})
    expect(M.lit).toBe(null); expect(log.lights).toEqual([1, null])
  })
  it('a press goes to the find; a press beside every dot does nothing', () => {
    const { M, view, log } = setup()
    view.canvas.dispatch('click', { offsetX: -99, offsetY: -99, detail: 1 })
    expect(log.go).toEqual([])
    view.canvas.dispatch('click', at(M, 'k2', { detail: 1 }))
    view.canvas.dispatch('click', { detail: 0 }) // a remote's ok
    expect(log.go).toEqual([2, 2])
  })
  it('arrows go from dot to dot and say it, Enter shows the find, Escape lets go', () => {
    const { M, view, log, dot } = setup()
    expect(key(view.canvas, 'Enter')).toBe(false)
    expect(key(view.canvas, 'Escape')).toBe(false)
    expect(key(view.canvas, 'ArrowRight')).toBe(true)
    const first = view.pointed().key
    expect(dot.textContent).toContain('person-')
    key(view.canvas, 'ArrowRight')
    expect(view.pointed().key).not.toBe(first)
    expect(key(view.canvas, 'Enter')).toBe(true)
    expect(log.go).toEqual([M.people.get(view.pointed().key).find])
    expect(key(view.canvas, 'Tab')).toBe(false)
    expect(key(view.canvas, 'ArrowLeft', { ctrlKey: true })).toBe(false)
    expect(key(view.canvas, 'Escape')).toBe(true)
    expect(view.pointed()).toBe(null)
  })
  it('a row pointed at lights its dots and leaves a row’s own pointing alone', () => {
    const { M, view } = setup()
    view.find(2)
    expect([...M.lit]).toEqual(['k2'])
    view.find(null)
    expect(M.lit).toBe(null)
  })
  it('one who is gone is no longer pointed at; stopped is said', () => {
    const { M, view, line } = setup()
    key(view.canvas, 'Home')
    M.people.clear(); M.order = []; setState(M, 'stopped'); view.update()
    expect(view.pointed()).toBe(null)
    expect(line.textContent).toBe('stopped · Nothing is asked and nothing is sent.')
  })
})

describe('fillAround', () => {
  it('keeps one child in place and fills around it', () => {
    const made = []
    const node = name => ({ name, parentNode: null, remove () { el.childNodes.splice(el.childNodes.indexOf(this), 1); this.parentNode = null }, before (...x) { el.childNodes.splice(el.childNodes.indexOf(this), 0, ...x) }, after (...x) { el.childNodes.splice(el.childNodes.indexOf(this) + 1, 0, ...x) } })
    const keep = node('band')
    const el = { childNodes: [], replaceChildren (...x) { made.push('all'); this.childNodes = x; for (const c of x) c.parentNode = this } }
    fillAround(el, [node('a'), keep, node('b')], keep)
    fillAround(el, [node('c'), node('d'), keep, node('e')], keep)
    expect(el.childNodes.map(c => c.name)).toEqual(['c', 'd', 'band', 'e'])
    expect(made).toEqual(['all'])
    fillAround(el, [node('f')], keep)
    expect(made).toEqual(['all', 'all'])
  })
})
