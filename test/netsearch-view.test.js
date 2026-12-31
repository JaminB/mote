import { describe, it, expect } from 'vitest'
import { El } from './fakedom.js'
import { netViews, refocus } from '../js/netsearch-view.js'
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
const card = (id, over = {}) => ({ id, title: hostile, artist: 'Ada Wren', sub: 'sub', line: 'line', others: '1 other copy', copy: { id }, copyId: id + 10, ...over })
const model = (over = {}) => ({ q: 'x', listening: false, searched: true, can: true, lines: [], head: 'head', albums: [], songs: [], moreAlbums: 0, moreSongs: 0, foot: '', ...over })

describe('the section', () => {
  it('has a mark for where each find came from, and none without', () => {
    const marked = netViews(h, { mark: net => new El('span', {}, [net]), href: () => '#' })
    const m = model({ albums: [card(1, { copy: { net: 'a1' } })] })
    const el = box(marked.section(m))
    expect(el.querySelector('.nline').textContent).toBe('line · a1 · 1 other copy') // in the words, after whose it is
    expect(el.querySelector('.ract span')).toBeNull() // and not among the buttons
    expect(box(views.section(m)).querySelector('.nline')).toBeNull()
  })
  it('has the albums and songs as rows, with a name as text', () => {
    const el = box(views.section(model({ albums: [card(1)], songs: [card(2, { sub: '', others: '' })], moreAlbums: 3, foot: 'foot' })))
    expect(el.querySelectorAll('.nrow')).toHaveLength(2)
    expect(el.querySelectorAll('img')).toHaveLength(0)
    expect(el.textContent).toContain(hostile)
    expect(el.querySelector('a.rt').getAttribute('href')).toBe('#/search?n=1')
    calls.length = 0
    for (const k of ['n1:play:11', 'n1:keep:11', 'nmore:albums', 'ngo']) press(el, k)
    expect(calls).toEqual([['fetch', { id: 1 }, 'warm'], ['fetch', { id: 1 }, 'keep'], ['more', 'albums'], ['search']])
    expect(el.querySelectorAll('dt')).toHaveLength(5)
  })
  it('offers the search, a stop while it listens, and neither where nothing is ready', () => {
    const label = over => by(box(views.section(model(over))), over.listening ? 'nstop' : 'ngo')?.textContent
    expect(label({ searched: false })).toBeUndefined() // it goes out by itself
    expect(label({})).toBe(T.again)
    expect(label({ listening: true })).toBe(T.stop)
    expect(label({ can: false })).toBeUndefined()
    calls.length = 0
    press(box(views.section(model({ listening: true }))), 'nstop')
    expect(calls).toEqual([['stop']])
  })
  it('the second click of a double press does neither search nor stop', () => {
    calls.length = 0
    by(box(views.section(model({ searched: true }))), 'ngo').listeners.click({ detail: 1 })
    by(box(views.section(model({ listening: true }))), 'nstop').listeners.click({ detail: 2 })
    expect(calls).toEqual([['search']])
  })
  it('tells two songs of one title apart by the artist in the label', () => {
    const el = box(views.section(model({ songs: [card(1, { title: 'Tide' }), card(2, { title: 'Tide', artist: 'Cobb Lane' })] })))
    expect([by(el, 'n1:play:11'), by(el, 'n2:play:12')].map(b => b.getAttribute('aria-label'))).toEqual(['play: Tide, Ada Wren', 'play: Tide, Cobb Lane'])
  })
  it('has a line for each state, with the way to the settings where that helps', () => {
    const el = box(views.section(model({ lines: [{ id: 'a', word: 'off', text: 't', link: true }, { word: '', text: 'u' }] })))
    expect(el.querySelectorAll('.nstate')).toHaveLength(2)
    expect(el.querySelectorAll('a')).toHaveLength(1)
  })
})

describe('the page of a find', () => {
  const page = { id: 4, title: hostile, artist: 'Ada Wren', sub: 'sub', picked: 'picked', facts: 'facts', more: 2, copy: { id: 9 }, copyId: 7, songs: [{ no: 1, title: hostile, time: '3:20' }], copies: [{ key: 'a', id: 1, who: 'one', line: 'l', picked: true }, { key: 'b', id: 2, who: 'two', line: 'l', picked: false }] }
  it('has the pick, the songs and the copies', () => {
    const el = box(views.page(page))
    expect(el.querySelectorAll('li')).toHaveLength(1)
    expect(el.querySelectorAll('.ncopy')).toHaveLength(2)
    expect(el.querySelectorAll('img')).toHaveLength(0)
    expect(el.textContent).toContain('4 copies')
    calls.length = 0
    for (const k of ['npage:play:7', 'npage:keep:7', 'nuse:2', 'nmore:copies', 'nback']) press(el, k)
    expect(calls).toEqual([['fetch', { id: 9 }, 'warm'], ['fetch', { id: 9 }, 'keep'], ['use', 4, 'b'], ['more', 'copies'], ['back']])
    expect(by(box(views.page({ ...page, more: 0, sub: '' })), 'nmore:copies')).toBeUndefined()
  })
  it('a button keeps naming its copy when rows that arrive sort them anew', () => {
    const [a, b, c] = [1, 2, 3].map(n => ({ key: 'k' + n, id: n, who: 'p' + n, line: 'l', picked: false }))
    const keys = el => el.all().map(e => e.attrs['data-k']).filter(Boolean)
    const after = box(views.page({ ...page, copies: [c, b, a] }))
    const at = refocus(keys(after), 'nuse:2')
    calls.length = 0
    press(after, at)
    expect(calls).toEqual([['use', 4, 'k2']])
  })
  it('the focus never lands on a fetch or a pick of another copy', () => {
    const keys = ['n1', 'n1:play:12', 'n1:keep:12', 'nback', 'npage:play:5', 'nuse:6', 'ngo']
    expect(refocus(keys, 'n1:play:12')).toBe('n1:play:12')
    expect(refocus(keys, 'n1:play:11')).toBe('n1') // the pick of that row changed
    expect(refocus(keys, 'n1:keep:11')).toBe('n1')
    expect(refocus(keys, 'nuse:4')).toBe('nback')
    expect(refocus(keys, 'npage:play:4')).toBe('nback')
    expect(refocus(keys, 'n2:play:1')).toBeNull()
    expect(refocus(keys, 'nstop')).toBeNull()
  })
  it('says when it is gone', () => {
    expect(box(views.page(null)).textContent).toContain(T.gone)
  })
})

describe('the band over the results', () => {
  it('stands before what is said and found, and the count is then not read out by itself', () => {
    const band = h('div', { class: 'npic' })
    const kids = views.section(model({ lines: [{ word: 'off', text: 't' }] }), band)
    expect(kids.indexOf(band)).toBeGreaterThan(0)
    expect(kids.indexOf(band)).toBeLessThan(kids.findIndex(k => k.attrs.class?.includes('nstate')))
    expect(box(kids).all().some(e => e.attrs.role === 'status' && e.attrs.class === 'n')).toBe(false)
    expect(box(views.section(model())).all().some(e => e.attrs.role === 'status')).toBe(true)
  })
})

describe('the icon beside a person', () => {
  const seen = []
  const views = netViews(h, { href: () => '#', person: p => seen.push(['list', p.name]), read: w => seen.push(['read', w.name]), readIcon: sent => new El(sent ? 'b' : 'i') })
  const who = (over = {}) => card(1, { lead: 'FLAC', name: 'one-person', tail: '', person: { name: 'one-person' }, read: { name: 'one-person', wrote: false }, ...over })
  const icon = el => el.all().find(e => e.attrs['data-k'] === 'n1:read:11')
  it('stands after the name, says whose words it opens, and another one when they wrote', () => {
    const el = box(views.section(model({ songs: [who()] })))
    expect(icon(el).attrs['aria-label']).toBe('what one-person wrote')
    expect(icon(el).attrs.class).toBe('nread')
    expect(el.querySelector('.nline').textContent).toBe('FLAC · from one-person · 1 other copy')
    icon(el).listeners.click({ detail: 1 })
    expect(seen).toEqual([['read', 'one-person']])
    const sent = icon(box(views.section(model({ songs: [who({ read: { name: 'one-person', wrote: true } })] }))))
    expect(sent.attrs['aria-label']).toBe('one-person sent you a message')
    expect(sent.attrs.class).toBe('nread sent')
    expect(sent.all().map(e => e.tagName)).toEqual(['B'])
  })
  it('stands beside a name that cannot be pressed too, and nowhere without something to read', () => {
    const el = box(views.section(model({ songs: [who({ person: null })] })))
    expect(el.querySelector('.nline').textContent).toBe('FLAC · from one-person · 1 other copy')
    expect(icon(el)).toBeTruthy()
    expect(el.all().filter(e => e.attrs.class === 'link nperson')).toHaveLength(0)
    expect(icon(box(views.section(model({ songs: [who({ read: null })] }))))).toBeUndefined()
  })
  it('is on the page of copies too, and keeps the focus’s place', () => {
    const p = { id: 1, title: 't', artist: 'a', sub: '', picked: '', facts: '', songs: [], copy: {}, copyId: 2, more: 0, copies: [{ key: 'k', id: 5, who: 'one-person', name: 'one-person', tail: '', line: 'x', picked: true, read: { name: 'one-person', wrote: false } }] }
    expect(box(views.page(p)).all().some(e => e.attrs['data-k'] === 'nread:5')).toBe(true)
    expect(refocus(['n1'], 'n1:read:11')).toBe('n1')
    expect(refocus(['nback'], 'nread:5')).toBe('nback')
  })
})
