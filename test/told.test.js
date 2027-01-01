import { describe, it, expect } from 'vitest'
import { checkTold, wordOf, cardOf, missedLine, answersOf, toldPress, stoodOf, heardLine, TEXT } from '../js/told.js'

const news = more => ({ n: 1, id: '0000000a', pair: 'p0000001', name: 'Laptop', what: 'sync', at: 1800000000, missed: false, here: true, ...more })
const told = more => ({ pair: 'p0000001', name: 'Pocket', state: 'told', change: 3, ...more })
const read = (n = [], t = [], name = 'Desk') => checkTold({ rev: 3, name, news: n, there: [], told: t })

describe('what the bridge says of other Motes', () => {
  it('is read as the bridge sends it', () => {
    expect(read([news()], [told()])).toEqual({
      name: 'Desk',
      news: [{ n: 1, what: 'sync', pair: 'p0000001', name: 'Laptop', at: 1800000000, missed: false, here: true }],
      told: [{ pair: 'p0000001', name: 'Pocket', state: 'told', at: 0, change: 3 }],
      there: []
    })
  })
  it('is nothing when it is no such answer', () => {
    for (const bad of [null, undefined, [], {}, { news: [] }, { told: [] }, { news: {}, told: [] }, 'x']) expect(checkTold(bad)).toBe(null)
  })
  it('leaves out what it cannot tell, and cleans names', () => {
    const d = read([null, news({ n: -1 }), news({ n: '1' }), news({ what: 'constructor' }), news({ what: 5 }), news({ pair: '../x', name: 7, here: 'yes', missed: 1, at: 'x' }), news({ name: 'Lap\u202Etop\n' })],
      [null, told({ state: 'fine' }), told({ pair: 5 })])
    expect(d.told).toEqual([])
    expect(d.news).toHaveLength(2)
    expect(d.news[0]).toMatchObject({ pair: null, name: TEXT.noName, here: false, missed: false, at: 0 })
    expect(d.news[1].name).toBe('Laptop')
    expect(read(Array(99).fill(news()), Array(99).fill(told()))).toMatchObject({ news: { length: 48 }, told: { length: 64 } })
  })
  it('is asked for when its word changed', () => {
    expect(wordOf({ run: 'ab', rev: 0, news: 0 })).toEqual({ run: 'ab', word: 'ab:0:0', ask: false })
    expect(wordOf({ run: 'ab', rev: 0, news: 2 })).toEqual({ run: 'ab', word: 'ab:0:2', ask: true })
    expect(wordOf({ rev: 1, news: 0 })).toEqual({ run: '', word: ':1:0', ask: true })
    for (const old of [undefined, null, 4, []]) expect(wordOf(old).word).toBe('')
  })
})

describe('the card', () => {
  const card = (more, o) => cardOf(read([news(more)]), { own: true, ...o })
  it('says what ended and what stays', () => {
    expect(card()).toEqual({ n: 1, title: 'Laptop turned off sync with Desk.', text: 'Both libraries stay as they are.', off: { what: 'sync', pair: 'p0000001' }, count: '' })
    expect(card({ what: 'stream' }).title).toBe('Laptop stopped Desk from playing its files.')
    expect(card({ what: 'fetch' }).title).toBe('Laptop stopped downloads from Desk.')
    expect(card({ what: 'plugins' }).title).toBe('Laptop no longer shows its plugins.')
    expect(card({ what: 'sharing' }).title).toBe('Laptop stopped sharing.')
    expect(card({ what: 'link' }).title).toBe('Laptop unlinked itself.')
    expect(cardOf(read([news()], [], 5)).title).toContain('with this Mote')
  })
  it('offers to turn it off here too only where this page may, and where it is on', () => {
    expect(card({}, { own: false }).off).toBe(null)
    expect(card({ what: 'fetch' }, { own: false }).off).toBe(null)
    expect(card({ what: 'fetch' }).off).toEqual({ what: 'fetch', pair: 'p0000001' })
    expect(card({ what: 'stream' }, { own: false }).off).toEqual({ what: 'stream', pair: 'p0000001' })
    expect(card({ here: false }).off).toBe(null)
    expect(card({ pair: null }).off).toBe(null)
    expect(card({ what: 'plugins' }, { own: false }).off).toEqual({ what: 'plugins', pair: 'p0000001' })
    for (const what of ['sharing', 'link']) expect(card({ what }).off).toBe(null)
  })
  it('comes for what ended while this Mote ran, one at a time', () => {
    expect(cardOf(null)).toBe(null)
    expect(card({ missed: true })).toBe(null)
    expect(cardOf(read([news({ n: 4, missed: true }), news({ n: 5 }), news({ n: 6 })]))).toMatchObject({ n: 5, count: '1 of 2' })
  })
})

describe('what a row says of it', () => {
  const there = more => ({ id: '0000000a', stands: 'on', gives: { stream: true, fetch: true, sync: false, plugins: 'x' }, since: { sync: 1800000000 }, ...more })
  const all = rows => checkTold({ name: 'Desk', news: [], told: [], there: rows })
  it('how the other one stood when it was last heard', () => {
    expect(stoodOf(all([there()]), '0000000a')).toEqual({ id: '0000000a', paused: false, gives: { stream: true, fetch: true, sync: false }, since: { stream: 0, fetch: 0, sync: 1800000000, plugins: 0 } })
    expect(stoodOf(all([there({ stands: 'paused', gives: null, since: null })]), '0000000a')).toMatchObject({ paused: true, gives: {} })
    for (const [d, id] of [[all([there()]), '0000000b'], [all([there()]), null], [null, '0000000a'], [all([null, there({ id: '../' })]), '../'], [all('x'), '0000000a']]) expect(stoodOf(d, id)).toBe(null)
  })
  it('whether it heard of the last change here', () => {
    const at = (rows, now = 1100) => heardLine(read([], rows), 'p0000001', now)
    expect(at([told({ state: 'later' })])).toBe('Pocket did not answer. It hears this when it is back.')
    expect(at([told({ at: 1000 })])).toBe('Pocket was told.')
    expect(at([told({ at: 1000 })], 1400)).toBe('') // no news any more
    expect(at([told({ state: 'later', change: 2 }), told({ state: 'asking', change: 4 })])).toBe('')
    expect([at([]), heardLine(null, 'p0000001', 1), heardLine(read([], [told()]), null, 1)]).toEqual(['', '', ''])
  })
})

describe('the line', () => {
  it('says all that ended while this Mote was off', () => {
    const all = [news({ n: 1, what: 'link', name: 'Robin’s Mote', missed: true }), news({ n: 2, what: 'fetch', missed: true }), news({ n: 3 })]
    expect(missedLine(read(all))).toEqual({ ns: [1, 2], text: 'While Desk was off: Robin’s Mote unlinked itself, and Laptop stopped downloads from Desk.' })
    const three = [...all.slice(0, 2), news({ n: 3, what: 'plugins', missed: true })]
    expect(missedLine(read(three, [], '')).text).toBe('While this Mote was off: Robin’s Mote unlinked itself, Laptop stopped downloads from this Mote, and Laptop no longer shows its plugins.')
    expect(missedLine(read(all.slice(1, 2))).text).toBe('While Desk was off: Laptop stopped downloads from Desk.')
  })
  it('is not there when nothing did', () => {
    expect(missedLine(null)).toBe(null)
    expect(missedLine(read([news()]))).toBe(null)
  })
})

describe('after a switch was toldPress here', () => {
  const row = (pair, change, state, name = 'Pocket') => told({ pair, change, state, name })
  const press = (rows, pair = 'p0000001') => [toldPress(read([], rows), pair, 1000)]
  const go = (rows, waits, now = 2000) => answersOf(read([], rows), waits, now)
  it('says once whether the other one heard of it', () => {
    const before = [row('p0000001', 3, 'later')]
    let r = go([row('p0000001', 4, 'asking')], press(before))
    expect(r).toEqual({ texts: [], waits: [{ change: 4 }] })
    r = go([row('p0000001', 4, 'later')], r.waits)
    expect(r.texts).toEqual(['Pocket did not answer. It hears this when it is back.'])
    r = go([row('p0000001', 4, 'later')], r.waits)
    expect(r.texts).toEqual([])
    expect(go([row('p0000001', 4, 'told')], r.waits)).toEqual({ texts: ['Pocket was told.'], waits: [] })
  })
  it('says nothing of what was not toldPress here', () => {
    const first = go([row('p0000001', 4, 'told')], press([]))
    expect(first).toEqual({ texts: ['Pocket was told.'], waits: [] })
    expect(go([row('p0000001', 5, 'told')], first.waits).texts).toEqual([])
    expect(go([row('p0000002', 5, 'told')], press([])).texts).toEqual([])
    expect(go([row('p0000001', 3, 'told')], press([row('p0000001', 3, 'asking')])).texts).toEqual([])
    // another change took its place
    expect(go([row('p0000001', 6, 'told')], [{ change: 4 }])).toEqual({ texts: [], waits: [] })
  })
  it('knows two presses for one Mote apart, and one for all', () => {
    expect(go([row('p0000001', 5, 'told')], [...press([]), ...press([])]).texts).toEqual(['Pocket was told.'])
    const all = go([row('p0000001', 4, 'told'), row('p0000002', 5, 'asking', 'Attic')], press([], null))
    expect(all).toEqual({ texts: ['Pocket was told.'], waits: [{ change: 5 }] })
  })
  it('waits only so long for a press that changed nothing', () => {
    expect(go([], press([])).waits).toHaveLength(1)
    expect(go([], press([]), 32000).waits).toEqual([])
    expect(answersOf(null, [], 0)).toEqual({ texts: [], waits: [] })
  })
})
