import { describe, it, expect } from 'vitest'
import { imageSize, fullPlan, samePicture, FULL_BYTES, FULL_SIDE, ALIKE } from '../js/fullcover.js'

const pad = (bytes, n = 64) => { const b = new Uint8Array(Math.max(n, bytes.length)); b.set(bytes); return b }
const hi = v => [v >> 8, v & 255]; const lo = v => [v & 255, v >> 8]
const text = s => [...s].map(c => c.charCodeAt(0))
const jpeg = (w, h, sof = 0xc0) => pad([0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 2, 0xff, 0xff, 0xc4, 0, 3, 9, 0xff, sof, 0, 17, 8, ...hi(h), ...hi(w), 3])
const png = (w, h) => pad([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, ...text('IHDR'), ...hi(w >>> 16), ...hi(w & 0xffff), ...hi(h >>> 16), ...hi(h & 0xffff)])
const gif = (w, h) => pad([...text('GIF89a'), ...lo(w), ...lo(h)])
const webp = (kind, rest) => pad([...text('RIFF'), 0, 0, 0, 0, ...text('WEBP'), ...text(kind), 0, 0, 0, 0, ...rest])

describe('the size of a picture, from its header', () => {
  it('of every kind the tag reader takes', () => {
    expect(imageSize(jpeg(1400, 1200))).toEqual({ w: 1400, h: 1200 })
    expect(imageSize(jpeg(600, 500, 0xc2))).toEqual({ w: 600, h: 500 }) // progressive
    expect(imageSize(png(3000, 2000))).toEqual({ w: 3000, h: 2000 })
    expect(imageSize(gif(300, 200))).toEqual({ w: 300, h: 200 })
    expect(imageSize(webp('VP8X', [0, 0, 0, 0, ...lo(1399), 0, ...lo(1199), 0]))).toEqual({ w: 1400, h: 1200 })
    expect(imageSize(webp('VP8 ', [0, 0, 0, 0x9d, 1, 0x2a, ...lo(640), ...lo(480)]))).toEqual({ w: 640, h: 480 })
    const bits = 639 | 479 << 14
    expect(imageSize(webp('VP8L', [0x2f, bits & 255, bits >> 8 & 255, bits >> 16 & 255, bits >>> 24]))).toEqual({ w: 640, h: 480 })
  })
  it('null for anything damaged, cut short or foreign', () => {
    const noFrame = jpeg(10, 10, 0xda)
    const broken = jpeg(10, 10); broken[8] = 7
    for (const b of [new Uint8Array(0), pad(text('<svg xmlns="x"/>')), png(0, 5), noFrame, broken, webp('ABCD', []), jpeg(10, 10).subarray(0, 14), pad([0xff, 0xd8, 0xff, 0xe0, 0x7f, 0xff])]) expect(imageSize(b)).toBeNull()
  })
})

describe('which embedded cover is decoded', () => {
  it('a larger one than is shown, brought down to what a display can use', () => {
    expect(fullPlan(jpeg(1400, 1400), 240)).toEqual({ type: 'image/jpeg', width: FULL_SIDE })
    expect(fullPlan(jpeg(600, 600), 240)).toEqual({ type: 'image/jpeg', width: 600 })
    expect(fullPlan(png(3000, 1500), 240)).toEqual({ type: 'image/png', width: 2048 })
  })
  it('never one that is no larger, too large, or no picture', () => {
    expect(fullPlan(jpeg(240, 240), 240)).toBeNull()
    expect(fullPlan(png(60000, 60000), 240)).toBeNull() // few bytes, very many pixels
    expect(fullPlan(png(0xffffffff, 1), 0)).toBeNull()
    expect(fullPlan(pad(jpeg(1400, 1400), FULL_BYTES + 1), 240)).toBeNull()
    expect(fullPlan(pad(text('plain text')))).toBeNull()
  })
})

describe('the same picture', () => {
  const flat = (r, g, b) => Uint8ClampedArray.from({ length: ALIKE * ALIKE * 4 }, (_, i) => [r, g, b, 255][i % 4])
  it('though it was packed again', () => {
    expect(samePicture(flat(100, 50, 30), flat(108, 44, 33))).toBe(true)
  })
  it('another one, or none', () => {
    expect(samePicture(flat(200, 80, 42), flat(32, 70, 90))).toBe(false)
    expect(samePicture(flat(1, 1, 1), null)).toBe(false)
    expect(samePicture(undefined, flat(1, 1, 1))).toBe(false)
    expect(samePicture(flat(1, 1, 1), new Uint8ClampedArray(8))).toBe(false)
  })
})
