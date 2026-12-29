import { describe, it, expect } from 'vitest'
import { El } from './fakedom.js'
import { netViews } from '../js/netsearch-view.js'
import { FIND_TEXT as T } from '../js/netsearch.js'

const h = (tag, props, ...kids) => {
  const el = new El(tag)
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue
    if (k.startsWith('on')) el.listeners[k.slice(2)] = v
    else if (k === 'data') Object.assign(el.attrs, Object.fromEntries(Object.entries(v).map(([a, b]) => ['data-' + a, String(b)])))
    else el.attrs[k] = String(v)
  }
  el.append(...kids)
  return el
}
const calls = []
const note = name => (...a) => calls.push([name, ...a])
const views = netViews(h, { search: note('search'), stop: note('stop'), more: note('more'), fetch: note('fetch'), use: note('use'), back: note('back'), href: id => '#/search?n=' + id, settings: '#/settings/mote' })
const box = kids => { const el = new El('section'); el.append(kids); return el }
const by = (el, k) => el.all().find(e => e.attrs['data-k'] === k)
const press = (el, k) => by(el, k).listeners.click()
const hostile = '<img src=x onerror=alert(1)>\u202e'
const card = (id, over = {}) => ({ id, title: hostile, sub: 'sub', line: 'line', others: '1 other copy', copy: { id }, ...over })
const model = (over = {}) => ({ q: 'x', listening: false, searched: true, can: true, lines: [], head: 'head', albums: [], songs: [], moreAlbums: 0, moreSongs: 0, foot: '', ...over })

describe('the section', () => {
  it('has the albums and songs as rows, with a name as text', () => {
    const el = box(views.section(model({ albums: [card(1)], songs: [card(2, { sub: '', others: '' })], moreAlbums: 3, foot: 'foot' })))
    expect(el.querySelectorAll('.nrow')).toHaveLength(2)
    expect(el.querySelectorAll('img')).toHaveLength(0)
    expect(el.textContent).toContain(hostile)
    expect(el.querySelector('a.rt').getAttribute('href')).toBe('#/search?n=1')
    calls.length = 0
    for (const k of ['n1:play', 'n1:keep', 'nmore:albums', 'ngo']) press(el, k)
    expect(calls).toEqual([['fetch', { id: 1 }, 'warm'], ['fetch', { id: 1 }, 'keep'], ['more', 'albums'], ['search']])
    expect(el.querySelectorAll('dt')).toHaveLength(5)
  })
  it('offers the search, a stop while it listens, and neither where nothing is ready', () => {
    const label = over => by(box(views.section(model(over))), 'ngo')?.textContent
    expect(label({ searched: false })).toBe(T.search)
    expect(label({})).toBe(T.again)
    expect(label({ listening: true })).toBe(T.stop)
    expect(label({ can: false })).toBeUndefined()
    calls.length = 0
    press(box(views.section(model({ listening: true }))), 'ngo')
    expect(calls).toEqual([['stop']])
  })
  it('has a line for each state, with the way to the settings where that helps', () => {
    const el = box(views.section(model({ lines: [{ id: 'a', word: 'off', text: 't', link: true }, { word: '', text: 'u' }] })))
    expect(el.querySelectorAll('.nstate')).toHaveLength(2)
    expect(el.querySelectorAll('a')).toHaveLength(1)
  })
})

describe('the page of a find', () => {
  const page = { id: 4, title: hostile, sub: 'sub', picked: 'picked', facts: 'facts', more: 2, copy: { id: 9 }, songs: [{ no: 1, title: hostile, time: '3:20' }], copies: [{ key: 'a', who: 'one', line: 'l', picked: true }, { key: 'b', who: 'two', line: 'l', picked: false }] }
  it('has the pick, the songs and the copies', () => {
    const el = box(views.page(page))
    expect(el.querySelectorAll('li')).toHaveLength(1)
    expect(el.querySelectorAll('.ncopy')).toHaveLength(2)
    expect(el.querySelectorAll('img')).toHaveLength(0)
    expect(el.textContent).toContain('4 copies')
    calls.length = 0
    for (const k of ['npage:play', 'npage:keep', 'nuse:1', 'nmore:copies', 'nback']) press(el, k)
    expect(calls).toEqual([['fetch', { id: 9 }, 'warm'], ['fetch', { id: 9 }, 'keep'], ['use', 4, 'b'], ['more', 'copies'], ['back']])
    expect(by(box(views.page({ ...page, more: 0, sub: '' })), 'nmore:copies')).toBeUndefined()
  })
  it('says when it is gone', () => {
    expect(box(views.page(null)).textContent).toContain(T.gone)
  })
})
