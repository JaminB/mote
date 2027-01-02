import { describe, it, expect } from 'vitest'
import { parseQuery, rank, order, likeness, nameFit, streams, edits, wordFit, nameWords, nearest, RANK_LIMITS } from '../js/rank.js'

const GB = 1e9
const me = { limit: 0, peak: 3e6 }
// number, typed, copy, m, s, tier, key, words: the table of the design
const TABLE = [
  [1, 'long harbor', { title: 'The Long Harbor', year: 1998, here: 'whole' }, 1, 1, 3, 4000, 'plays at once'],
  [2, 'long harbor', { title: 'The Long Harbor', year: 1998, seeds: 2, size: 2 * GB }, 1, 0.44, 3, 3662, 'few sources'],
  [3, 'long harbor', { title: 'Long Harbor Nights', year: 2011, health: 96, size: 1.4 * GB }, 0.9, 0.96, 2, 2936, 'streams well'],
  [4, 'long harbor', { title: 'The Long Harbor', year: 1998, health: 0, size: 2 * GB }, 1, 0, 2, 2400, 'no sources'],
  [5, 'long harbour', { title: 'The Long Harbor', year: 1998, mote: { name: 'Laptop', on: true } }, 0.9, 0.92, 2, 2912, 'on Laptop'],
  [6, 'harbor long', { title: 'The Long Harbor', year: 1998, health: 80 }, 0.92, 0.8, 2, 2848, 'streams well'],
  [7, 'long harbor 1998', { title: 'The Long Harbor', year: 1998, health: 60 }, 1, 0.6, 3, 3760, 'should stream'],
  [8, 'long harbor 1998', { title: 'The Long Harbor', year: 2019, health: 95 }, 0.75, 0.95, 2, 2870, 'streams well'],
  [9, 'long harbor 1998', { title: 'The Long Harbor', health: 95 }, 0.93, 0.95, 2, 2942, 'streams well'],
  [10, 'salt road s02e05', { title: 'Salt Road', season: 2, episode: 5, seeds: 140, size: 0.9 * GB, dur: 2700 }, 1, 0.7, 3, 3820, 'many sources'],
  [11, 'salt road s02e05', { title: 'Salt Road', season: 2, health: 88, size: 14 * GB, dur: 27000 }, 0.9, 0.88, 2, 2888, 'streams well'],
  [12, 'salt road s02e05', { title: 'Salt Road', season: 2, episode: 6, here: 'whole' }, 0.5, 1, 1, 1800, 'plays at once'],
  [13, 'cafe lumiere', { title: 'Café Lumière', year: 1964, seeds: 30, size: 1.1 * GB }, 1, 0.7, 3, 3820, 'many sources'],
  [14, 'paper kites', { title: 'Paper.Kites.2007.1080p.BluRay.x264-GRP', health: 70 }, 0.79, 0.7, 2, 2734, 'should stream'],
  [15, 'paper kites', { title: 'Paper Kites', year: 2007, health: 70 }, 1, 0.7, 3, 3820, 'should stream'],
  [16, 'paper ki', { title: 'Paper Kites', year: 2007 }, 0.95, null, 3, 3620, ''],
  [17, 'glass orchard', { title: 'Glass Orchard', year: 2021, seeds: 900, size: 58 * GB, dur: 6600 }, 1, 0.49, 3, 3694, 'big for this line'],
  [18, 'glass orchard', { title: 'Glass Orchard', year: 2021, seeds: 40, size: 2.1 * GB, dur: 6600 }, 1, 0.7, 3, 3820, 'many sources'],
  [19, 'glass orchard', { title: 'Glass Orchard', year: 2021, seeds: 500, size: 4 * GB, plays: false }, 1, 0.14, 3, 3484, 'will not play here'],
  [20, 'glass orchard', { title: 'Glass Orchard', year: 2021, mote: { name: 'Attic', on: false } }, 1, 0.1, 3, 3460, 'Attic is off'],
  [21, 'glass orchard', { title: 'Glass Orchard', year: 2021, private: true }, 1, null, 3, 3640, 'private'],
  [22, 'tin sparrow', { title: 'Tin Sparrows Live', seeds: 0 }, 0.855, 0.1, 2, 2402, 'no sources'],
  [23, 'winter', { title: 'Winter Almanac', year: 2003, here: 'part' }, 0.85, 0.95, 2, 2910, 'partly here']
]

describe('the table of the design', () => {
  it.each(TABLE)('%i %s', (n, typed, c, m, s, tier, key, words) => {
    const r = rank(parseQuery(typed), c, me)
    expect(r.m).toBeCloseTo(m, 2)
    if (s == null) expect(r.s).toBeNull(); else expect(r.s).toBeCloseTo(s, 2)
    expect([r.tier, r.key, r.reason]).toEqual([tier, key, words])
  })
  it.each([
    ['long harbor', [1, 2, 3, 4]], ['glass orchard', [18, 17, 21, 19, 20]], ['salt road s02e05', [10, 11, 12]],
    ['long harbor 1998', [7, 9, 8]], ['paper kites', [15, 14]]
  ])('%s: the order, however they come in', (typed, want) => {
    const rows = TABLE.filter(x => x[1] === typed).map(([n, q, c]) => ({ n, c: { ...c, id: n }, r: rank(parseQuery(q), c, me) }))
    expect(rows.slice().sort(order).map(x => x.n)).toEqual(want)
    expect(rows.slice().reverse().sort(order).map(x => x.n)).toEqual(want)
  })
})

describe('names', () => {
  it('a season in words, or alone', () => {
    for (const t of ['lanterns season 2', 'lanterns s2', 'lanterns s02', 'season 2 lanterns']) expect(parseQuery(t), t).toEqual({ words: ['lanterns'], year: null, season: 2, episode: null })
    expect(parseQuery('lanterns season 2 episode 5')).toMatchObject({ words: ['lanterns'], season: 2, episode: 5 })
    expect(parseQuery('season 2')).toMatchObject({ words: ['season', '2'], season: null })
    expect(parseQuery('the open season')).toMatchObject({ words: ['open', 'season'], season: null })
    const fit = c => likeness(parseQuery('lanterns season 2'), { title: 'Lanterns', ...c })
    expect([fit({ season: 2 }), fit({ season: 2, episode: 1 }), fit({}), fit({ season: 3 })]).toEqual([1, 0.9, 0.7, 0.5])
  })
  it('a year and an episode are taken out of what is typed, small words count only alone', () => {
    expect(parseQuery('The Long Harbor 1998')).toEqual({ words: ['long', 'harbor'], year: 1998, season: null, episode: null })
    expect(parseQuery('salt road 2x05')).toMatchObject({ words: ['salt', 'road'], season: 2, episode: 5 })
    expect(parseQuery('1923')).toMatchObject({ words: ['1923'], year: null })
    expect(parseQuery('the of')).toMatchObject({ words: ['the', 'of'] })
  })
  it('a number fits only itself, a beginning only as the last word', () => {
    expect(wordFit('1998', '1999')).toBe(0)
    expect(wordFit('har', 'harbor')).toBe(0)
    expect(wordFit('har', 'harbor', true)).toBe(0.9)
    expect(wordFit('ahrbor', 'harbor')).toBe(0.8)
    expect(wordFit('almanach', 'almanacs')).toBe(0.8)
    expect(wordFit('lighthoses', 'lighthouse')).toBe(0.6)
    expect(wordFit('cat', 'cut')).toBe(0)
  })
  it('counts letters changed and stops early', () => {
    expect(edits('abcd', 'abdc')).toBe(1)
    expect(edits('abcd', '', 2)).toBe(3)
    expect(edits('abcd', 'wxyz', 2)).toBe(3)
  })
  it('a word that is missing keeps a name low', () => {
    expect(likeness(parseQuery('long harbor'), { title: 'Long Walk' })).toBeLessThan(0.45)
    expect(likeness(parseQuery('long harbor'), { title: 'Salt Road' })).toBe(0)
    expect(likeness(parseQuery(''), { title: 'Salt Road' })).toBe(0)
    expect(likeness(parseQuery('salt'), { title: '···' })).toBe(0)
  })
  it('who made it and other titles are names too', () => {
    const q = parseQuery('tin sparrows')
    expect(nameFit(q, { title: 'Salt Songs', by: 'Tin Sparrows' })).toBe(1)
    expect(nameFit(parseQuery('tin sparrows salt songs'), { title: 'Salt Songs', by: 'Tin Sparrows' })).toBe(1)
    expect(nameFit(q, { title: 'Blechspatzen', also: ['Tin Sparrows'] })).toBe(1)
  })
  it('a stranger\'s endless name is cut before anything is compared', () => {
    expect(nameWords('a b '.repeat(1e5)).length).toBeLessThanOrEqual(RANK_LIMITS.words)
    expect(nameWords('x'.repeat(1e6))[0]).toHaveLength(RANK_LIMITS.word)
    expect(parseQuery('word '.repeat(500)).words).toHaveLength(RANK_LIMITS.typed)
  })
  it('finds 10,000 names in time', () => {
    const q = parseQuery('long harbour nights')
    const t = performance.now()
    for (let i = 0; i < 10000; i++) rank(q, { title: `The Long Harbor of Night Number ${i} and what came after it`, year: 1990, seeds: i }, me)
    expect(performance.now() - t).toBeLessThan(1500)
  })
})

describe('streaming', () => {
  it('has a word for each step of a checked score', () => {
    expect([90, 50, 30, 1, 0].map(health => streams({ health }).reason)).toEqual(['streams well', 'should stream', 'may buffer', 'few sources', 'no sources'])
  })
  it('a limit counts for what comes from elsewhere only', () => {
    const big = { size: 50 * GB, dur: 6000 }
    expect(streams({ ...big, seeds: 500 }, { limit: 2e6 })).toEqual({ s: 0.2, reason: 'over your limit' })
    expect(streams({ ...big, here: 'whole' }, { limit: 2e6 }).s).toBe(1)
    expect(streams({ ...big, mote: { name: 'Desk', on: true } }, { limit: 2e6 }).s).toBe(0.92)
  })
  it('what must be converted is a little worse, what cannot play much, known or not', () => {
    expect(streams({ here: 'whole', plays: 'convert' }).s).toBe(0.8)
    expect(streams({ plays: false })).toEqual({ s: 0.08, reason: 'will not play here' })
  })
  it('ties: the library, more copies, the name, the id', () => {
    const r = { key: 1, m: 1 }
    const x = (id, c) => ({ r, c: { title: 'b', id, ...c } })
    expect([x(5), x(4), x(3, { title: 'A' }), x(2, { copies: 3 }), x(1, { inLib: true })].sort(order).map(y => y.c.id)).toEqual([1, 2, 3, 4, 5])
  })
})

describe('what was meant', () => {
  const titles = ['The Long Harbor', 'Long Harbor Nights', 'Salt Road', 'Winter Almanac']
  it('is the nearest title within two mistakes', () => {
    expect(nearest('lnog habror', titles)).toBe('long harbor')
    expect(nearest('sallt raod', titles)).toBe('salt road')
  })
  it('is nothing when nothing is near, and never what was typed', () => {
    expect(nearest('zzzz', titles)).toBeNull()
    expect(nearest('', titles)).toBeNull()
    expect(nearest('salt road', titles)).toBeNull()
    expect(nearest('saltroad', titles)).toBe('salt road')
    expect(nearest('quiet pages of winter somewhere else', titles)).toBeNull()
  })
})
