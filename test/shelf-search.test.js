import { describe, it, expect } from 'vitest'
import { daily, dayOf, matching } from '../js/shelf-search.js'

const items = n => Array.from({ length: n }, (_, i) => ({ key: 'k' + i }))
const keys = a => a.map(x => x.key)

describe('shelf-search: what a longer list shows on a day', () => {
  it('the same all day, for everybody with that date; the next day others', () => {
    const at = (d, h) => dayOf(new Date(2026, 11, d, h, 30).getTime())
    expect(at(28, 0)).toBe(at(28, 23))
    expect(at(29, 0)).toBe(at(28, 23) + 1)
    const a = keys(daily(items(26), 12, at(28, 9)))
    expect(a).toHaveLength(12)
    expect(keys(daily(items(26).reverse(), 12, at(28, 21))).sort()).toEqual([...a].sort()) // the site's order changes nothing
    expect(keys(daily(items(26), 12, at(29, 9))).filter(k => a.includes(k))).toEqual([])
  })
  it('keeps the list\'s own order, and every title has its turn', () => {
    const seen = new Set()
    for (let d = 0; d < 3; d++) {
      const t = keys(daily(items(26), 12, d))
      expect(t).toEqual([...t].sort((a, b) => +a.slice(1) - +b.slice(1)))
      t.forEach(k => seen.add(k))
    }
    expect(seen.size).toBe(26)
  })
  it('a list that fits, or has no number, is shown whole', () => {
    expect(daily(items(5), 5, 1)).toHaveLength(5)
    expect(daily(items(5), null, 1)).toHaveLength(5)
    expect(daily(items(5), 4, -3)).toHaveLength(4)
  })
})

describe('shelf-search: the titles already here', () => {
  const rows = [{ f: { title: 'Déjà Two', year: 1941, kind: 'movie', directors: ['Ann Example'] } }, { f: { title: 'Harbor Hall', artist: 'The Glass Hours', released: '2026-07-29', kind: 'album' } }]
  const find = (query, more) => matching(rows, { query, ...more }).map(x => x.f.title)
  it('every word, in the title or the people, whatever the case and the accents', () => {
    expect(find('deja')).toEqual(['Déjà Two'])
    expect(find('EXAMPLE two')).toEqual(['Déjà Two'])
    expect(find('glass harbor')).toEqual(['Harbor Hall'])
    expect(find('glass two')).toEqual([])
  })
  it('kind and year as the search takes them', () => {
    expect(find('ha', { kind: 'movie' })).toEqual([])
    expect(find('ha', { year: '2026' })).toEqual(['Harbor Hall'])
    expect(find('two', { year: '1940' })).toEqual([])
  })
})
