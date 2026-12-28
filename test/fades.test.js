import { describe, it, expect } from 'vitest'
import { FADES, fadeNow, fadeOf, fadePref, fadeWords, gains } from '../js/fades.js'

describe('whether two songs run into each other', () => {
  const now = { setting: 4, rate: 1, at: 197, duration: 200, into: 180, neighbours: false, away: false, can: true }
  it('for the seconds set, at the end', () => {
    expect(fadeNow(now)).toBe(3)
    expect(fadeNow({ ...now, at: 196 })).toBe(4)
    expect(fadeNow({ ...now, at: 195.9 })).toBe(0) // not yet
    expect(fadeNow({ ...now, at: 199.5 })).toBe(0) // too late
    expect(fadeNow({ ...now, at: 192, rate: 2 })).toBe(8) // four seconds as heard
  })
  it('a quarter of either song at most', () => {
    expect(fadeNow({ ...now, setting: 12, duration: 24, at: 17 })).toBe(0)
    expect(fadeNow({ ...now, setting: 12, duration: 24, at: 18 })).toBe(6)
    expect(fadeNow({ ...now, setting: 12, into: 20, at: 195 })).toBe(5)
    expect(fadeNow({ ...now, setting: 12, into: 20, at: 194 })).toBe(0)
  })
  it.each([['off', { setting: 0 }], ['neighbours on an album', { neighbours: true }], ['a phone out of sight', { away: true }], ['one element, or no volume', { can: false }], ['a short song', { duration: 19, at: 17 }], ['a short one next', { into: 19 }], ['no length known', { into: NaN }], ['one without an end', { duration: Infinity }]])('never: %s', (_, but) => {
    expect(fadeNow({ ...now, ...but })).toBe(0)
  })
})
describe('how loud each is', () => {
  it('together as loud as one, all the way', () => {
    expect(gains(0)).toEqual({ out: 1, into: 0 })
    expect(gains(1)).toEqual({ out: 0, into: 1 })
    for (const p of [0.1, 0.5, 0.9]) { const g = gains(p); expect(g.out ** 2 + g.into ** 2).toBeCloseTo(1) }
    expect(gains(0.5).out).toBeCloseTo(gains(0.5).into)
    expect([gains(-1), gains(7)]).toEqual([gains(0), gains(1)])
  })
})
describe('the setting', () => {
  it('four seconds unless something else was chosen', () => {
    expect([undefined, null, 5, '8', 4, 0, 12].map(fadeOf)).toEqual([4, 4, 4, 4, 4, 0, 12])
    expect(FADES.map(fadePref)).toEqual([0, 2, null, 6, 8, 12])
    expect(FADES.map(n => fadeOf(fadePref(n)))).toEqual(FADES)
  })
  it('says what it does', () => {
    expect(fadeWords(6)[0]).toContain('The last 6 seconds')
    expect(fadeWords(0)).toHaveLength(1)
    expect(fadeWords(6, { settable: false, can: false })[0]).toContain('does not let')
    expect(fadeWords(6, { can: false })[0]).toContain('do not fade now')
  })
})
