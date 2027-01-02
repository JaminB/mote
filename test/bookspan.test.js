import { describe, it, expect } from 'vitest'
import { SPAN, oneReader, errorOf, halfAt, pointsOf, createPair, reckon, listenAt, readAt, playerPlace, compare } from '../js/bookspan.js'
import { PAIR } from '../js/bookpair.js'
import { seeded, lengths, bookOf, textOf, soundOf, aloud, readBy } from './pairbooks.js'

const EN = ['en', 'en']
const r = seeded(); const L = lengths(r, 14, 0.3, 8000); const S = aloud(r, L)
const facts = bookOf(L)
const sec = i => S.slice(0, i).reduce((a, b) => a + b, 0)
const made = (o = {}) => createPair({ facts, v: readBy(S), lang: EN, ...o })
const LONG = [66000, 78000, 59000, 71000]; const ROADS = ['The Lower Gate', 'The Long Jetty', 'The Lamp Room', 'The Winter Stairs']
const long = (o = {}) => createPair({ facts: textOf(LONG.map((n, i) => [ROADS[i], n])), v: soundOf(LONG.map((n, i) => [ROADS[i], n / 13.9]), { narrator: 'Various' }), lang: EN, ...o })
const ONE = { facts: bookOf(Array(20).fill(35000)), v: soundOf([['', 700000 / 13.9]]), lang: EN }

describe('the span', () => {
  it('is the measured one: nothing at a known point, widest halfway', () => {
    for (const [min, s] of [[10, 18.5], [20, 30.1], [80, 79.5]]) expect(Math.abs(errorOf(min, true) - s)).toBeLessThan(0.6)
    expect([halfAt(20, 0, true), halfAt(20, 1, true), halfAt(20, 0.5, true)]).toEqual([0, 0, errorOf(20, true)])
    expect(halfAt(20, 0.5, false)).toBe(SPAN.many * errorOf(20, true))
  })
  it('who reads', () => {
    for (const x of ['Ada Finch', 'Anders Sand']) expect(oneReader(x)).toBe(true)
    for (const x of ['', null, 'Ada Finch, Odo Brant', 'Ada Finch and Odo Brant', 'Various', 'Full Cast', 'LibriVox Volunteers']) expect(oneReader(x)).toBe(false)
  })
  it('a shown point goes before a reckoned one, the newer first, and never backwards', () => {
    const got = pointsOf([{ c0: 0, c1: 100, t0: 0, t1: 10 }, { c0: 100, c1: 200, t0: 10, t1: 20 }], [{ c: 150, T: 5, at: 1 }, { c: 150, T: 14, at: 2 }])
    expect(got.map(p => [p.c, p.T, p.by])).toEqual([[0, 0, 'pairing'], [100, 10, 'pairing'], [150, 14, 'shown'], [200, 20, 'pairing']])
  })
})

describe('how sure', () => {
  it('about here up to three pages, by chapter beyond', () => {
    const c = facts.toc[3][2] + 4000
    const at = reckon(made(), { c })
    expect([at.degree, at.T > sec(3) && at.T < sec(4), 2 * at.halfChars <= 3 * PAIR.page]).toEqual(['about', true, true])
    const p = long()
    expect(reckon(p, { c: 66000 + 39000 })).toMatchObject({ degree: 'chapter', c: 66000, T: 66000 / 13.9 })
    expect(reckon(p, { c: 66000 + 300 }).degree).toBe('about')
  })
  it('a pair whose lengths speak for its neighbour: only the chapter', () => {
    const p = made(); const c = facts.toc[3][2] + 4000
    const q = { ...p, pairs: p.pairs.map((x, i) => i === 3 ? { ...x, doubt: true } : x) }
    expect([reckon(p, { c }).degree, reckon(q, { c }).degree, reckon(q, { c: facts.toc[4][2] + 900 }).degree]).toEqual(['about', 'chapter', 'about'])
  })
  it('there and back is the same place', () => {
    const p = made()
    for (let c = 500; c < facts.n; c += 3777) expect(Math.abs(reckon(p, { T: reckon(p, { c }).T }).c - c)).toBeLessThanOrEqual(1)
  })
  it('between two shown places close by that agree with the pace it is this paragraph; a slip is not', () => {
    const c = facts.toc[5][2] + 3000; const T = reckon(made(), { c }).T
    const shown = d => [['aaaaaaaa', c, 5, T - sec(5), 100], ['bbbbbbbb', c + 1000, 5, T - sec(5) + d, 101]]
    expect(reckon(made({ shown: shown(72) }), { c: c + 500 }).exact).toBe('paragraph')
    expect(reckon(made({ shown: shown(30) }), { c: c + 500 })).not.toHaveProperty('exact')
    expect(reckon(made({ shown: shown(200) }), { c: c + 500 })).not.toHaveProperty('exact')
    expect(reckon(made(), { c: c + 500 })).not.toHaveProperty('exact')
  })
})

describe('the switch', () => {
  it('to the recording: it starts a little before the page rather than after it, inside the chapter', () => {
    const p = made(); const c = facts.toc[2][2] + 3000
    const at = listenAt(p, c, c + 900)
    expect([at.degree, at.T <= reckon(p, { c }).T, at.T >= sec(2), at.from <= at.c, at.to >= at.c]).toEqual(['about', true, true, true, true])
    // every part has 20 s that are not in the book: they may stand before the words
    const first = listenAt(p, facts.toc[2][2], facts.toc[2][2] + 900)
    expect([first.T - sec(2) > 0, first.T - sec(2) <= p.pad / 2 + 0.01, first.half >= p.pad / 2]).toEqual([true, true, true])
    expect(listenAt(long(), 66000 + 39000, 66000 + 40000)).toMatchObject({ degree: 'chapter', from: null, back: 39000, T: 66000 / 13.9 })
  })
  it('to the page: the start of the span, or of the chapter and how far in it was', () => {
    const p = made(); const at = readAt(p, sec(4) + 200)
    expect([at.degree, at.c === at.from, at.c < reckon(p, { T: sec(4) + 200 }).c, at.to > at.c]).toEqual(['about', true, true, true])
    const far = readAt(long(), 66000 / 13.9 + 78000 / 13.9 / 3)
    expect([far.degree, far.c, Math.round(far.part * 100)]).toEqual(['chapter', 66000, 33])
  })
  it('the player gets a file and seconds into it', () => {
    const got = playerPlace(made(), sec(3) + 5)
    expect([got.at, Math.round(got.t)]).toEqual([3, 5])
  })
})

describe('whether they go together', () => {
  it('good: at once; unsure: once it was answered', () => {
    expect(made()).toMatchObject({ state: 'go', reason: null })
    expect(made({ lang: ['', 'en'] })).toMatchObject({ state: 'go', ask: [] })
    const few = { facts: bookOf(L.slice(0, 6)), v: readBy(S.slice(0, 6), () => '') }
    expect(made(few)).toMatchObject({ state: 'ask', ask: ['names'] })
    expect(made({ ...few, row: [1, 5] }).state).toBe('go')
    expect(made({ row: [0, 5] })).toMatchObject({ state: 'apart', reason: 'by-hand' })
    expect(reckon(made({ row: [0, 5] }), { c: 5 })).toBe(null)
  })
  it('no answer lifts two languages or an unknown length', () => {
    for (const row of [null, [1, 5], [2, 5, '0=0.0']]) expect(made({ lang: ['de', 'en'], row })).toMatchObject({ state: 'apart', reason: 'language' })
    expect(createPair({ facts, v: readBy(S.map(() => 0)), lang: EN, row: [1, 5] })).toMatchObject({ state: 'apart', reason: 'unknown' })
  })
  it('a shortened one, when the reader says so, by chapter only', () => {
    const v = readBy(S.map(x => x * 0.35))
    expect(createPair({ facts, v, lang: EN })).toMatchObject({ state: 'apart', reason: 'shortened' })
    const p = createPair({ facts, v, lang: EN, row: [2, 5] })
    expect([p.state, p.pairs.length > 10]).toEqual(['go', true])
    for (let c = 10; c < facts.n; c += 4000) expect(reckon(p, { c }).degree).toBe('chapter')
    expect(compare(p, facts.toc[2][2] + 10, 1)).toMatchObject({ is: 'read', chapters: 2 })
    expect(compare(p, facts.toc[2][2] + 4000, sec(2) * 0.35 + 1)).toBe(null)
  })
  it('the same words by the reader\'s word where nothing could be paired: the two ends', () => {
    const p = createPair({ facts: bookOf([9000, 100, 30000, 200]), v: soundOf([['', 1700], ['', 1190]]), lang: EN, row: [1, 5] })
    expect([p.state, reckon(p, { c: 19000 }).T > 0]).toEqual(['go', true])
  })
  it('one piece: nothing before a place was shown, then from that and both ends, and a guess far from it', () => {
    expect(createPair(ONE)).toMatchObject({ state: 'apart', reason: 'one-piece' })
    expect(createPair({ ...ONE, row: [1, 5] }).state).toBe('apart')
    const p = createPair({ ...ONE, shown: [['aaaaaaaa', 350000, 0, 25000, 9]] })
    expect([p.state, reckon(p, { c: 350100 }).degree, reckon(p, { c: 175000 })?.degree, listenAt(p, 175000).degree, readAt(p, 12500).degree]).toEqual(['go', 'about', 'guess', 'guess', 'guess'])
  })
  it('shown places of a file the recording has no more, or past the end, count for nothing', () => {
    expect(createPair({ ...ONE, shown: [['aaaaaaaa', 350000, 7, 25000, 9], ['bbbbbbbb', 9e6, 0, 5, 9]] }).state).toBe('apart')
  })
  it('a chapter that is not in the recording: it goes on with the next, never with the one before', () => {
    const v = readBy(S.filter((_, i) => i !== 6), i => 'Chapter ' + (i + (i >= 6) + 1))
    const p = createPair({ facts, v, lang: EN, row: [1, 1] }); const t7 = sec(6)
    expect(listenAt(p, facts.toc[6][2] + 2000)).toMatchObject({ degree: 'beside', T: t7, c: facts.toc[7][2], lost: false })
    expect(listenAt(p, facts.toc[7][2] + 3000).degree).toBe('about')
    // the chapter after the gap is reckoned from its own beginning
    expect(reckon(p, { c: facts.toc[7][2] }).T - t7).toBeLessThanOrEqual(p.pad / 2 + 0.01)
    expect(compare(p, facts.toc[6][2] + 2000, sec(2))).toMatchObject({ is: 'read' })
    expect(compare(p, facts.toc[6][2] + 2000, sec(9))).toMatchObject({ is: 'heard', chapters: 3 })
    expect(compare(p, facts.toc[7][2] - 100, sec(6) + 20)).toEqual({ is: 'same' })
  })
  it('a part that nothing was paired with may be what stands beside it, and behind the last there is nothing', () => {
    const p = made(); const q = { ...p, pairs: p.pairs.filter((_, i) => i !== 3), points: [] }
    expect(reckon(q, { c: facts.toc[3][2] + 5 })).toMatchObject({ degree: 'beside', lost: true, next: p.pairs[4] })
    expect(reckon({ ...q, pairs: p.pairs.slice(0, 3) }, { c: facts.n - 5 })).toMatchObject({ degree: 'beside', next: null, T: p.pairs[2].t1 })
    const more = createPair({ facts, v: readBy([...S, 900], i => i < 14 ? 'Chapter ' + (i + 1) : 'A talk with the author'), lang: EN, row: [1, 1] })
    expect(readAt(more, sec(14) + 300)).toMatchObject({ degree: 'beside', next: null, lost: false })
  })
  it('music at the head of every part is seen in the lengths, and the span is as much wider', () => {
    const r = seeded(11); const l = lengths(r, 24); const s = l.map(x => x / 13.9 * Math.exp(0.02 * r.wave()))
    const pad = x => createPair({ facts: bookOf(l), v: readBy(s.map(y => y + x)), lang: EN, row: [1, 1] }).pad
    expect([pad(0), pad(45) > 25, pad(45) < 65]).toEqual([0, true, true])
  })
  it('beside every pair: the next beginning, and nothing where there is no pair', () => {
    const p = made()
    expect(reckon({ ...p, points: p.points.slice(4), pairs: p.pairs.slice(2) }, { c: 10 })).toMatchObject({ degree: 'beside', c: facts.toc[2][2] })
    expect(reckon({ ...p, points: [], pairs: [] }, { c: 10 })).toMatchObject({ degree: 'guess', T: null })
  })
})

describe('the two places against each other', () => {
  it('which is further on, and by how much', () => {
    const p = made(); const T = i => sec(i) + 200; const c = i => reckon(p, { T: T(i) }).c
    expect(compare(p, c(2), T(5))).toMatchObject({ is: 'heard', chapters: 3 })
    expect(compare(p, c(5), T(2))).toMatchObject({ is: 'read', chapters: 3 })
    expect(compare(p, c(5) + 900, T(5))).toEqual({ is: 'same' })
    expect(compare(p, 0, facts.n)).not.toBe(null)
    expect(compare(made({ row: [0, 1] }), 5, 5)).toBe(null)
  })
  it('in one long chapter, by pages', () => {
    expect(compare(long(), 66000 + 1000, 66000 / 13.9 + 5000)).toMatchObject({ is: 'heard', chapters: 0 })
    expect(compare(long(), 66000 + 40000, 66000 / 13.9 + 40000 / 13.9)).toEqual({ is: 'same' })
  })
})
