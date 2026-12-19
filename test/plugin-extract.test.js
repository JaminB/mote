import { describe, it, expect } from 'vitest'
import { checkSpec, extract, run, links, text, EXTRACT_LIMITS } from '../js/plugin-extract.js'
import { El, doc } from './fakedom.js'

const page = () => doc(
  new El('div', { class: 'result' }, [
    new El('a', { class: 'title', href: '/details/one' }, ['  One  Title ']),
    new El('span', { class: 'year' }, ['1999']),
    new El('img', { src: 'https://img.example/1.jpg' })
  ]),
  new El('div', { class: 'result' }, [
    new El('a', { class: 'title', href: 'javascript:alert(1)' }, ['Two']),
    new El('span', { class: 'tag' }, ['a']),
    new El('span', { class: 'tag' }, ['b'])
  ]),
  new El('a', { href: 'data:text/html,x' }, ['data']),
  new El('a', { href: 'https://other.example/z' }, ['abs'])
)
const parse = d => (input, mime) => { parse.last = mime; return d }

describe('plugin-extract: spec', () => {
  it('normalises a valid spec', () => {
    expect(checkSpec({ items: '.result', fields: { t: '.title', u: { select: 'a', attr: 'href', url: true } }, base: 'https://x.org/' })).toEqual({
      type: 'html',
      base: 'https://x.org/',
      items: '.result',
      limit: 500,
      fields: [{ name: 't', select: '.title', attr: null, all: false, url: false }, { name: 'u', select: 'a', attr: 'href', all: false, url: true }]
    })
  })
  it('refuses bad specs with a reason', () => {
    const bad = [
      [null, 'spec object'], [{ type: 'json', fields: { a: 'b' } }, 'spec.type'], [{ base: 'nope', fields: { a: 'b' } }, 'not a valid address'],
      [{ base: 'ftp://x.org', fields: { a: 'b' } }, 'http(s)'], [{ items: '', fields: { a: 'b' } }, 'CSS selector'], [{ fields: [] }, 'named fields'],
      [{ fields: {} }, '1 to 32'], [{ fields: { '1a': 'b' } }, 'simple name'], [{ fields: { a: 5 } }, 'selector or an object'],
      [{ fields: { a: { css: 'x' } } }, 'unknown option'], [{ fields: { a: { attr: 'on click' } } }, 'attribute name'],
      [{ fields: { a: { url: true } } }, 'needs spec.base'], [{ fields: { a: 'x'.repeat(EXTRACT_LIMITS.selector + 1) } }, 'CSS selector']
    ]
    for (const [spec, why] of bad) expect(() => checkSpec(spec), JSON.stringify(spec)).toThrow(why)
  })
})

describe('plugin-extract: extracting', () => {
  it('pulls fields out of repeated items, resolving only http(s) links', () => {
    const r = run('<html>', { base: 'https://site.example/search', items: '.result', fields: { title: '.title', href: { select: '.title', attr: 'href', url: true }, year: '.year', tags: { select: '.tag', all: true }, img: { select: 'img', attr: 'src' } } }, parse(page()))
    expect(r.items).toEqual([
      { title: 'One Title', href: 'https://site.example/details/one', year: '1999', tags: [], img: 'https://img.example/1.jpg' },
      { title: 'Two', href: null, year: null, tags: ['a', 'b'], img: null }
    ])
    expect(parse.last).toBe('text/html')
  })
  it('reads one item from the whole document', () => {
    expect(run('<x>', { fields: { first: '.year', self: {} } }, parse(page()))).toEqual({ item: { first: '1999', self: expect.stringContaining('One Title') } })
    expect(run('<x>', { limit: 1, items: '.result', fields: { t: '.title' } }, parse(page())).items).toHaveLength(1)
  })
  it('checks XML for parse errors', () => {
    const d = doc(new El('parsererror', {}, ['bad']))
    expect(() => run('<x', { type: 'xml', fields: { a: 'b' } }, parse(d))).toThrow('not well-formed XML')
    const ok = doc(new El('item', {}, [new El('title', {}, ['t'])]))
    expect(run('<rss/>', { type: 'xml', items: 'item', fields: { t: 'title' } }, parse(ok))).toEqual({ items: [{ t: 't' }] })
    expect(parse.last).toBe('application/xml')
  })
  it('refuses input that is not text or too large, and unsupported selectors', () => {
    expect(() => run(5, { fields: { a: 'b' } }, parse(page()))).toThrow('as a string')
    expect(() => run('x'.repeat(EXTRACT_LIMITS.input + 1), { fields: { a: 'b' } }, parse(page()))).toThrow('larger than 2 MiB')
    expect(() => extract(page(), checkSpec({ fields: { a: 'a > b' } }))).toThrow('not a valid selector')
  })
  it('lists links and readable text', () => {
    expect(links('<x>', 'https://site.example/', parse(page()))).toEqual([
      { text: 'One Title', href: 'https://site.example/details/one' },
      { text: 'abs', href: 'https://other.example/z' }
    ])
    expect(text('<p>', parse(doc(new El('p', {}, ['  a  ', new El('b', {}, ['b'])]))))).toBe('a b')
    const noBody = { documentElement: { textContent: ' root ' } }
    expect(text('<p>', () => noBody)).toBe('root')
    expect(text('<p>', () => ({}))).toBe('')
    expect(() => text(5, parse(page()))).toThrow('needs a string')
    expect(() => text('x'.repeat(EXTRACT_LIMITS.input + 1), parse(page()))).toThrow('2 MiB')
  })
  it('caps long attribute values', () => {
    const d = doc(new El('i', { title: 'x'.repeat(5000) }))
    expect(run('', { fields: { t: { select: 'i', attr: 'title' } } }, parse(d)).item.t).toHaveLength(EXTRACT_LIMITS.text)
    expect(run('', { fields: { t: { select: 'i', attr: 'missing' } } }, parse(d)).item.t).toBeNull()
    expect(run('', { fields: { t: { select: 'i' } } }, parse(d)).item.t).toBeNull() // empty text
  })
})

describe('plugin-extract: a work budget, so no spec holds the main thread', () => {
  it('caps items × fields', () => {
    const fields = Object.fromEntries(Array.from({ length: 32 }, (_, i) => ['f' + i, '.x']))
    expect(checkSpec({ items: 'a', fields }).limit).toBe(Math.floor(EXTRACT_LIMITS.work / 32))
    expect(checkSpec({ items: 'a', limit: 3, fields }).limit).toBe(3)
  })
  it('stops when reading takes longer than its time', () => {
    let t = 0
    const budget = { now: () => (t += 100), ms: 250 }
    expect(() => run('<x>', { items: '.result', fields: { t: '.title', y: '.year' } }, parse(page()), budget)).toThrow('took too long')
    expect(run('<x>', { items: '.result', fields: { t: '.title' } }, parse(page()), { now: () => 0, ms: 250 }).items).toHaveLength(2)
  })
})
