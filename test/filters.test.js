import { describe, it, expect } from 'vitest'
import { apply, chips, filterOf, langWord, press, outgoing, readTyped, without, CHIPS_SHOWN } from '../js/filters.js'

const GB = 1e9
const MOTES = [{ id: 'm1', name: 'Attic' }, { id: 'm2', name: 'Living Room' }]
const copy = (more = {}) => ({ id: Math.random() + '', here: null, mote: null, size: GB, res: null, form: null, lang: null, from: [{ kind: 'plugin', id: 'p' }], r: { key: 1 }, ...more })
const work = (kind, copies, more = {}) => ({ id: Math.random() + '', kind, year: null, copies, r: copies[0].r, ...more })
const keys = list => list.map(c => c.key)

describe('filters out of the field', () => {
  it('words that are filters, beside words that are searched for', () => {
    expect([...readTyped('long harbor 4k').keys]).toEqual(['res:4k'])
    expect(readTyped('long harbor 4k').words).toBe('long harbor')
    expect([...readTyped('sparrows flac on living', MOTES).keys]).toEqual(['form:lossless', 'at:m2'])
    expect([...readTyped('sparrows on here', MOTES).keys]).toEqual(['at:here'])
    expect([...readTyped('films harbor').keys]).toEqual(['kind:film'])
  })
  it('one word alone is a search, and so is "on" with no Mote of that name', () => {
    for (const t of ['4k', 'music', 'flac 720p', 'music -live']) expect(readTyped(t)).toMatchObject({ words: t, at: [] })
    expect(readTyped('life on mars', MOTES).words).toBe('life on mars')
    expect(readTyped(null).words).toBe('')
  })
  it('and out again', () => {
    expect(without('long 4k harbor on attic', 'res:4k', MOTES)).toBe('long harbor on attic')
    expect(without('long 4k harbor on attic', 'at:m1', MOTES)).toBe('long 4k harbor')
  })
})

describe('what is left', () => {
  const both = work('film', [copy({ res: '1080p', here: 'whole', from: [{ kind: 'here', id: 'here' }] }), copy({ res: '4k', size: 30 * GB, lang: 'de', r: { key: 9 } })], { year: 1998 })
  const song = work('music', [copy({ form: 'lossless', mote: { name: 'Attic', on: true }, from: [{ kind: 'mote', id: 'm1' }] })], { year: 2014 })
  it.each([['kind:film', 1, 2], ['kind:music', 1, 1], ['now', 2, 1], ['small', 2, 1], ['at:here', 1, 1], ['at:plug', 1, 1], ['at:m1', 1, 1], ['at:m2', 0], ['res:4k', 1, 1], ['form:lossless', 1, 1], ['lang:de', 1, 1], ['year:1998', 1, 2], ['form:mp3', 0]])('%s', (key, n, copies) => {
    const left = apply([both, song], new Set([key]), MOTES)
    expect(left).toHaveLength(n); if (n) expect(left[0].copies).toHaveLength(copies)
  })
  it('a card whose best copy was filtered out says what the next one says', () => {
    expect(apply([both], new Set(['res:4k']))[0].r.key).toBe(9)
    expect(apply([both], new Set())).toEqual([both])
  })
  it('names', () => {
    expect(['now', 'at:m1', 'at:here', 'at:plug', 'at:gone', 'kind:show', 'lang:de', 'year:1998'].map(k => filterOf(k, MOTES).label)).toEqual(['plays at once', 'Attic', 'this Mote', 'plugins', 'a linked Mote', 'shows', 'German', '1998'])
    expect(langWord('!!')).toBe('!!')
  })
})

describe('chips', () => {
  const films = [1, 2, 3].map(n => work('film', [copy({ res: n > 1 ? '1080p' : '720p', size: n * GB, lang: n > 2 ? 'de' : 'en' })], { year: 2000 + n }))
  it('only those that leave something out and something over', () => {
    expect(keys(chips(films, new Set()))).toEqual(['res:1080p', 'res:720p', 'small', 'lang:en', 'lang:de', 'year:2001', 'year:2002', 'year:2003'])
    expect(chips([films[0]], new Set())).toEqual([])
    const mixed = chips([...films, work('music', [copy()])], new Set())
    expect(mixed.map(c => [c.key, c.n])).toEqual([['kind:film', 3], ['kind:music', 1]])
  })
  it('music and books have their own', () => {
    expect(keys(chips([work('music', [copy({ form: 'lossless' }), copy({ form: 'mp3' })])], new Set()))).toEqual(['form:lossless', 'form:mp3'])
    expect(keys(chips([work('book', [copy({ lang: 'en' })]), work('book', [copy({ lang: 'fr' })])], new Set()))).toEqual(['lang:en', 'lang:fr'])
    expect(CHIPS_SHOWN).toBe(7)
  })
  it('the ones that are on stand first, one of a kind at a time', () => {
    const on = press(press(new Set(), 'res:720p'), 'res:1080p')
    expect([...on]).toEqual(['res:1080p']); expect(chips(films, on)[0]).toMatchObject({ key: 'res:1080p', on: true, n: 2 })
    expect([...press(on, 'res:1080p')]).toEqual([]); expect([...press(on, 'now')]).toEqual(['res:1080p', 'now'])
  })
})

describe('what leaves this computer', () => {
  const motes = [{ id: 'm1', name: 'Desk' }, { id: 'm2', name: 'Living Room' }]
  const out = text => outgoing(text, motes)
  it('never the name of a linked Mote that was typed as a filter', () => {
    expect(['harbor on desk', 'harbor on des', 'harbor on Living Room 4k', 'harbor on living ro', 'on desk', 'on desk 4k', 'on desk harbor on living'].map(out)).toEqual(['harbor', 'harbor', 'harbor 4k', 'harbor', '', '4k', 'harbor'])
  })
  it('all else as it was typed', () => {
    expect(['the kites of music', '  on   the road ', 'harbor on here', 'desk', 'living room'].map(out)).toEqual(['the kites of music', 'on the road', 'harbor on here', 'desk', 'living room'])
    expect(outgoing('harbor on desk', [])).toBe('harbor on desk'); expect(outgoing(null)).toBe('')
  })
  it('a name of several words is one filter', () => {
    expect(readTyped('harbor on living room', motes)).toMatchObject({ words: 'harbor', at: [{ key: 'at:m2', from: 1, to: 4 }] })
    expect(readTyped('harbor on living things', motes).words).toBe('harbor things')
  })
})

it('words in quotes are no filters', () => {
  for (const t of ['title:"The Music Room"', '"paper books" kites', 'kites "4k']) expect(readTyped(t)).toMatchObject({ words: t, at: [] })
  expect(readTyped('title:"The Music Room" 4k')).toMatchObject({ words: 'title:"The Music Room"' })
})
