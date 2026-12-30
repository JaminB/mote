import { describe, it, expect } from 'vitest'
import { El } from './fakedom.js'
import { MARK_TEXT, SHAPES, markOf, factsNamed, marking, markDraw, hashesOf, markNode } from '../js/marks.js'
import { panelModel } from '../js/downloads.js'

const people = { name: 'Example', sources: 'persons' }
const servers = { name: 'Example Hall', sources: 'servers' }

describe('which mark', () => {
  it.each([
    ['a torrent', null, null, 'torrent', 'BitTorrent', false],
    ['single people', 'a1', people, 'people', 'Example', true],
    ['servers', 'b1', servers, 'servers', 'Example Hall', true],
    ['another sort', 'c1', { name: 'Third', sources: 'ships' }, 'network', 'Third', true],
    ['no sort said', 'c1', { name: 'Third' }, 'network', 'Third', true],
    ['a word of Object', 'c1', { name: 'Third', sources: 'toString' }, 'network', 'Third', true],
    ['no facts: no guess', 'a1', null, 'network', 'from a network', true],
    ['no name in them', 'a1', { sources: 'persons' }, 'people', 'from a network', true],
    ['one that cannot be read', '?', null, 'network', 'from a network', true]
  ])('%s', (_, net, facts, shape, name, isNet) => {
    expect(markOf(net, facts)).toEqual({ shape, name, net: isNet })
    expect(SHAPES[shape].length).toBeGreaterThan(0)
  })
  it('takes facts only of a network a plugin names and the bridge has spoken of', () => {
    const map = factsNamed([
      { id: 'a1', facts: people, plugins: ['p'] },
      { id: 'b1', facts: null, plugins: ['p'] },
      { id: 'c1', facts: servers, plugins: [] } // its plugin is gone
    ])
    expect([...map]).toEqual([['a1', people]])
  })
})

const nets = { n: 'a1', s: 'b1', q: '?' }
const from = { netOf: h => nets[h] || null }

describe('when marks show', () => {
  it.each([
    ['torrents only', { entries: [{ h: 't' }, { h: 'u' }], fetched: [{}] }, false],
    ['nothing at all', {}, false],
    ['a network item in the library', { entries: [{ h: 't' }, { h: 'n' }] }, true],
    ['one whose network cannot be read', { entries: [{ h: 'q' }] }, true],
    ['one being fetched', { fetched: [{}, { net: 'a1' }] }, true],
    ['the list on screen', { entries: [{ h: 't' }], screen: true }, true]
  ])('%s', (_, what, on) => expect(marking({ ...what, ...from })).toBe(on))

  it('gives no mark anywhere while off', () => {
    const d = markDraw({ on: false, ...from })
    expect([d.of(['t', 'n']), d.net('a1'), d.net(null)]).toEqual([[], null, null])
    expect(d.named('a1').net).toBe(true) // a find is from a network all the same
  })
  it('gives each source of an item once', () => {
    const d = markDraw({ on: true, ...from, facts: new Map([['a1', people], ['b1', servers]]) })
    expect(d.of(['t', 'u']).map(m => m.name)).toEqual(['BitTorrent'])
    expect(d.of(['n', 't', 'n', undefined, 's', 'q']).map(m => m.name)).toEqual(['Example', 'BitTorrent', 'Example Hall', MARK_TEXT.unnamed])
    expect(d.net('a1').shape).toBe('people')
    expect(d.net(null).name).toBe('BitTorrent')
  })
  it('names an item of a catalog by the torrents it is made of', () => {
    expect(hashesOf({ refs: [{ h: 'a' }, { h: 'a' }, { h: 'b' }] })).toEqual(['a', 'b'])
    expect(hashesOf(null)).toEqual([])
  })
})

describe('the mark drawn', () => {
  const h = (tag, attrs, ...kids) => new El(tag, attrs, kids)
  const svg = (tag, attrs, kids = []) => new El(tag, attrs, kids)
  it('has the picture and the name, teal for a network only', () => {
    const el = markNode(h, svg, markOf('a1', people))
    expect([el.getAttribute('class'), el.getAttribute('title'), el.textContent]).toEqual(['src net', 'Example', 'Example'])
    expect(el.querySelector('svg').getAttribute('aria-hidden')).toBe('true')
    expect(markNode(h, svg, markOf(null)).getAttribute('class')).toBe('src')
  })
  it('alone keeps the name as title and for a screen reader', () => {
    const el = markNode(h, svg, markOf(null), { alone: true })
    expect(el.getAttribute('title')).toBe('BitTorrent')
    expect(el.querySelector('.sr').textContent).toBe('BitTorrent')
    expect(el.querySelector('.st')).toBeNull()
  })
  it('puts a name from the bridge in as text', () => {
    const el = markNode(h, svg, markOf('a1', { name: '<img src=x>', sources: 'persons' }))
    expect(el.querySelector('.st').textContent).toBe('<img src=x>')
    expect(el.querySelector('img')).toBeNull()
  })
})

describe('the downloads', () => {
  const file = { index: 0, path: 'a.flac', length: 10, have: 1, why: 'keep', mode: '', status: 'arriving', down: 0, eta: null }
  it('say which network a group is of', () => {
    const item = (infoHash, extra) => ({ infoHash, name: 'x', state: 'live', peers: 0, down: 0, up: 0, have: 0, length: 10, eta: null, more: 0, files: [file], ...extra })
    const m = panelModel({ items: [item('a'.repeat(40)), item('b'.repeat(40), { net: 'a1' })], at: 0, down: 0, up: 0, held: 0 })
    expect(m.groups.map(g => g.net)).toEqual([undefined, 'a1'])
  })
})
