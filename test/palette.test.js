import { describe, it, expect } from 'vitest'
import { PLAIN, contrast, luminance, paletteOf, saturatedRed, stronger, tint } from '../js/palette.js'

const pixels = (...parts) => new Uint8ClampedArray(parts.flatMap(([n, r, g, b, a = 255]) => Array(n).fill([r, g, b, a]).flat()))
const hue = hex => { const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)); return r >= g && r >= b ? 'red' : g >= b ? 'green' : 'blue' }

// what each palette has to keep, whatever the cover
function holds (p) {
  for (const c of Object.values(p)) expect(c).toMatch(/^#[0-9a-f]{6}$/)
  expect(contrast(p.ink, p.bg)).toBeGreaterThanOrEqual(7)
  expect(Math.abs(luminance(p.a) - luminance(p.bg))).toBeLessThan(0.1)
  expect(contrast(p.a, p.bg)).toBeGreaterThanOrEqual(2.7)
  expect(contrast(p.b, p.bg)).toBeGreaterThanOrEqual(4.5)
  for (const c of Object.values(p)) expect(saturatedRed(c)).toBe(false)
}

describe('paletteOf', () => {
  it('takes the two hues of the cover, the darker one as a and for the ground', () => {
    const p = paletteOf(pixels([600, 20, 40, 120], [300, 250, 190, 80]))
    holds(p)
    expect([hue(p.bg), hue(p.a), hue(p.b)]).toEqual(['blue', 'blue', 'red'])
  })
  it('one hue alone gives its dark and its light', () => {
    const p = paletteOf(pixels([500, 30, 110, 50]))
    holds(p)
    expect([hue(p.a), hue(p.b)]).toEqual(['green', 'green'])
  })
  it('a speck of another colour is not a colour of the cover', () => {
    const p = paletteOf(pixels([1000, 30, 110, 50], [3, 40, 60, 250]))
    expect(hue(p.b)).toBe('green')
  })
  it('a red cover gives no saturated red', () => {
    for (const rgb of [[255, 0, 0], [120, 0, 0], [200, 10, 20]]) holds(paletteOf(pixels([500, ...rgb])))
  })
  it('black and white stays grey', () => {
    for (const v of [0, 90, 255]) {
      const p = paletteOf(pixels([500, v, v, v]))
      holds(p)
      expect(p.a.slice(1, 3)).toBe(p.a.slice(3, 5))
    }
  })
  it('without a cover, or with one that shows nothing, it is Mote\'s own', () => {
    holds(PLAIN)
    for (const none of [null, undefined, new Uint8ClampedArray(0), pixels([50, 255, 0, 0, 0])]) expect(paletteOf(none)).toBe(PLAIN)
  })
  it('holds for any cover', () => {
    let x = 7
    const next = () => (x = Math.imul(x, 48271) >>> 1) % 256
    for (let n = 0; n < 200; n++) holds(paletteOf(pixels([40, next(), next(), next()], [25, next(), next(), next()], [10, next(), next(), next()])))
  })
})

it('more contrast: a at 4.5:1, of the same hue, the rest as it was', () => {
  const p = paletteOf(pixels([600, 20, 40, 120], [300, 250, 190, 80]))
  for (const pal of [p, PLAIN]) {
    const s = stronger(pal)
    expect(contrast(s.a, s.bg)).toBeGreaterThanOrEqual(4.5)
    expect(saturatedRed(s.a)).toBe(false)
    expect({ ...s, a: pal.a }).toEqual(pal)
  }
  expect(hue(stronger(p).a)).toBe('blue')
})

describe('the numbers', () => {
  it('of the palettes the design was drawn with: two of them would flash, and none that does not reaches 3:1', () => {
    const drawn = [['#0b1416', '#1f6f78', 0.124, 3.2], ['#140d14', '#7a2e62', 0.065, 2.18], ['#0d1210', '#2f6b3f', 0.109, 2.97], ['#0e1018', '#34489a', 0.072, 2.3]]
    for (const [bg, a, apart, against] of drawn) {
      expect(luminance(a) - luminance(bg)).toBeCloseTo(apart, 2)
      expect(contrast(a, bg)).toBeCloseTo(against, 1)
    }
    // 3:1 needs a >= 3 bg + 0.1, no flash needs a < bg + 0.1: never both, on the blackest ground too
    for (let bg = 0; bg < 0.05; bg += 0.001) expect((bg + 0.1 - 1e-9 + 0.05) / (bg + 0.05)).toBeLessThan(3)
  })
  it('contrast and saturated red as WCAG has them', () => {
    expect(contrast('#000000', '#ffffff')).toBeCloseTo(21, 5)
    expect([saturatedRed('#ff0000'), saturatedRed('#ff9090'), saturatedRed('#000000')]).toEqual([true, false, false])
  })
})

it('tint: a colour as it looks at that strength on another', () => {
  expect(['#000000', '#336699', '#ffffff'].map(c => tint(c, c, 0.3))).toEqual(['#000000', '#336699', '#ffffff'])
  expect([0, 0.5, 1, 2, NaN].map(k => tint('#ffffff', '#000000', k).length)).toEqual([7, 7, 7, 7, 7])
  expect([-1, 0, 0.5, 1, 2].map(k => tint('#ff8000', '#000000', k))).toEqual(['#000000', '#000000', '#804000', '#ff8000', '#ff8000'])
})
