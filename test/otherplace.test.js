import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { agoWords, offerWords, twoPlaces, createOffer } from '../js/otherplace.js'

const NOW = new Date(2026, 11, 20, 12).getTime()
const SEC = NOW / 1000
const facts = { n: 10000, toc: [[0, 'Chapter 1', 0], [0, 'Chapter 2', 4000], [0, 'Chapter 3', 8000]] }

describe('the words', () => {
  it('how long ago', () => {
    expect([-500, 30, 60, 300, 3600, 7200, 86400].map(s => agoWords(SEC - s, NOW))).toEqual(['just now', 'just now', 'a minute ago', '5 minutes ago', 'an hour ago', '2 hours ago', 'yesterday'])
  })
  it('further on, and further back', () => {
    expect(offerWords(facts, 100, 8100, SEC - 3600, NOW)).toEqual({ title: 'On another device you went further: chapter 3.', text: 'An hour ago. This page stays where it is until you choose.', go: 'go to chapter 3', stay: 'stay here' })
    expect(offerWords(facts, 8100, 4100, SEC - 3600, NOW)).toMatchObject({ title: 'On another device you went back to chapter 2.', text: 'An hour ago.', go: 'go to chapter 2' })
  })
  it('the percent within one chapter, and in a book without chapters', () => {
    expect(offerWords(facts, 4100, 6000, SEC, NOW).go).toBe('go to chapter 2, 60 %')
    expect(offerWords({ n: 10000, toc: [] }, 4100, 6000, SEC, NOW).go).toBe('go to 60 %')
  })
})

describe('two places on the page of a book', () => {
  const t = (own, other, more = {}) => ({ own, other, place: own, w: null, ...more })
  it('are shown where they are a page apart, whichever is newer', () => {
    const x = twoPlaces(t([500, 10000, SEC], [8100, 10000, SEC - 3600, '']), facts, NOW)
    expect(x).toMatchObject({ reading: { c: 500, started: true }, other: 'on another device: chapter 3 · an hour ago' })
    expect(twoPlaces(t([500, 10000, SEC], [900, 10000, SEC, '']), facts, NOW)).toBe(null)
    expect(twoPlaces(t([500, 10000, SEC], [8100, 10000, SEC, ''], { w: [1, SEC] }), facts, NOW)).toBe(null)
    expect([twoPlaces(null), twoPlaces(t(null, [1, 2, 3])), twoPlaces(t([1, 2, 3], null))]).toEqual([null, null, null])
  })
  it('a place counted in other words is the same share, and nothing is said without a count', () => {
    expect(twoPlaces(t([500, 10000, SEC], [500, 1000, SEC, '']), null, NOW).other).toBe('on another device: 50 % · just now')
    expect(twoPlaces(t([500, 0, SEC], [5000, 0, SEC, '']), null, NOW)).toBe(null)
  })
})

describe('the offer', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })
  const make = (t, o = {}) => {
    const s = { t, on: true, free: true, show: vi.fn(), tell: vi.fn() }
    return Object.assign(s, { offer: createOffer({ read: () => s.t, on: () => s.on, free: () => s.free, show: s.show, tell: s.tell, ...o }) })
  }
  const pass = ms => vi.advanceTimersByTime(ms)
  it('is made once for each place, in both directions', () => {
    const s = make({ own: [5000, 9, 100], other: [9000, 9, 200] })
    s.offer.news(); pass(5000); expect(s.show).not.toHaveBeenCalled() // the book is not open yet
    s.offer.start(100); pass(600); expect([s.show.mock.calls, s.tell.mock.calls]).toEqual([[[[9000, 9, 200]]], [[200]]])
    s.offer.news(); pass(5000); expect(s.show).toHaveBeenCalledTimes(1)
    s.t = { own: [5000, 9, 100], other: [10, 9, 300] }; s.offer.news(); pass(600); expect(s.show).toHaveBeenCalledTimes(2)
  })
  it('an older place, one offered before and one older than this device\'s own are none', () => {
    const s = make({ own: [5000, 9, 100], other: [9000, 9, 200] })
    s.offer.start(200); pass(5000)
    s.t = { own: [5000, 9, 900], other: [9000, 9, 800] }; s.offer.news(); pass(5000)
    expect(s.show).not.toHaveBeenCalled()
  })
  it('waits while something else goes on, and a page that is turned meanwhile neither answers it nor is covered by it', () => {
    const s = make({ own: null, other: [9000, 9, 200] }); s.free = false
    s.offer.start(0); pass(5000); expect([s.show.mock.calls.length, s.tell.mock.calls.length]).toEqual([0, 0])
    s.free = true; pass(1000); expect(s.show).toHaveBeenCalledTimes(1)
    s.free = false; s.t = { own: [1, 9, 250], other: [9000, 9, 300] }; s.offer.news(); pass(1000)
    s.t = { own: [1, 9, 400], other: [9000, 9, 300] }; s.free = true
    for (let i = 0; i < 5; i++) { s.offer.turned(); pass(500) }
    expect(s.show).toHaveBeenCalledTimes(1)
    pass(100); expect(s.show).toHaveBeenCalledTimes(2)
    s.offer.turned(); pass(5000); expect(s.show).toHaveBeenCalledTimes(2)
  })
  it('turned off, or the book closed: nothing', () => {
    const s = make({ other: [9000, 9, 200] }); s.on = false
    s.offer.start(0); pass(5000)
    s.on = true; s.offer.news(); s.on = false; pass(5000)
    s.on = true; s.t = { other: [9000, 9, 300] }; s.offer.news(); s.offer.stop(); pass(5000); s.offer.news(); pass(5000)
    expect(s.show).not.toHaveBeenCalled()
  })
})
