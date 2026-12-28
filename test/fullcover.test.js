import { describe, it, expect } from 'vitest'
import { fullPlan, samePicture, saving, wantsFull, FULL_BYTES, FULL_SIDE, ALIKE } from '../js/fullcover.js'
import { pad, text, jpeg, png } from './pictures.js'

describe('which embedded cover is decoded', () => {
  it('a larger one than is shown, brought down to what a display can use', () => {
    expect(fullPlan(jpeg(1400, 1400), 240)).toEqual({ type: 'image/jpeg', width: FULL_SIDE })
    expect(fullPlan(jpeg(600, 600), 240)).toEqual({ type: 'image/jpeg', width: 600 })
    expect(fullPlan(png(3000, 1500), 240)).toEqual({ type: 'image/png', width: 2048 })
    expect(fullPlan(png(4000, 1000), 240)).toEqual({ type: 'image/png', width: 4000 })
    expect(fullPlan(png(4001, 1000), 240)).toBeNull() // a strip
  })
  it('never one that is no larger, too large, or no picture', () => {
    expect(fullPlan(jpeg(240, 240), 240)).toBeNull()
    expect(fullPlan(png(60000, 60000), 240)).toBeNull() // few bytes, very many pixels
    expect(fullPlan(jpeg(6000, 4000), 240)).not.toBeNull()
    expect(fullPlan(jpeg(6001, 4000), 240)).toBeNull() // still small enough for a thumbnail
    expect(fullPlan(png(0xffffffff, 1), 0)).toBeNull()
    expect(fullPlan(pad(jpeg(1400, 1400), FULL_BYTES + 1), 240)).toBeNull()
    expect(fullPlan(pad(text('plain text')))).toBeNull()
  })
})

describe('the same picture', () => {
  const flat = (r, g, b) => Uint8ClampedArray.from({ length: ALIKE * ALIKE * 4 }, (_, i) => [r, g, b, 255][i % 4])
  // a cover: a disc of one shade on another, its middle at x
  const disc = (x, back, front) => Uint8ClampedArray.from({ length: ALIKE * ALIKE * 4 }, (_, i) => {
    const px = i >> 2; const on = Math.hypot(px % ALIKE - x, (px >> 4) - 8) < 5
    return i % 4 === 3 ? 255 : (on ? front : back)[i % 4]
  })
  it('though it was packed again, or became a little lighter', () => {
    expect(samePicture(flat(100, 50, 30), flat(108, 44, 33))).toBe(true)
    expect(samePicture(disc(5, [10, 10, 14], [40, 20, 20]), disc(5, [30, 31, 33], [66, 45, 43]))).toBe(true)
  })
  it('two dark covers that differ', () => {
    expect(samePicture(disc(4, [8, 8, 10], [24, 22, 20]), disc(11, [8, 8, 10], [24, 22, 20]))).toBe(false)
    expect(samePicture(disc(5, [8, 8, 10], [24, 22, 20]), disc(5, [24, 22, 20], [8, 8, 10]))).toBe(false)
    expect(samePicture(disc(5, [8, 8, 10], [24, 22, 20]), flat(8, 8, 10))).toBe(false)
  })
  it('another one, or none', () => {
    expect(samePicture(flat(200, 80, 42), flat(32, 70, 90))).toBe(false)
    expect(samePicture(flat(1, 1, 1), null)).toBe(false)
    expect(samePicture(undefined, flat(1, 1, 1))).toBe(false)
    expect(samePicture(flat(1, 1, 1), new Uint8ClampedArray(8))).toBe(false)
  })
})

describe('when it is read', () => {
  const now = { asked: false, shown: true, may: true, wait: false, connection: undefined, at: 5, after: 0, now: 1000, hold: () => false }
  it('once the song in the view has loaded', () => {
    expect(wantsFull(now)).toBe(true)
    expect(wantsFull({ ...now, hold: () => true })).toBe(false)
  })
  it.each([['asked already', { asked: true }], ['the view is closed', { shown: false }], ['reading files is off', { may: false }], ['another song is on its way', { wait: true }], ['it does not sound yet', { at: 0.4 }], ['after a read that was refused', { after: 1001 }], ['the user saves data', { connection: { saveData: true } }]])('not: %s, and then nothing else is asked', (_, but) => {
    expect(wantsFull({ ...now, ...but, hold: () => { throw new Error('asked') } })).toBe(false)
  })
  it('data that costs, where the browser says so', () => {
    expect([undefined, {}, { type: 'wifi' }, { saveData: false }, { type: 'cellular' }, { saveData: true }].map(saving)).toEqual([false, false, false, false, true, true])
  })
})
