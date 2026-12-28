import { describe, it, expect } from 'vitest'
import { imageSize, tooLarge } from '../js/imagesize.js'
import { imageType } from '../js/peek.js'
import { thumbnail } from '../js/tags.js'
import { pad, text, lo, jpeg, png, gif, webp } from './pictures.js'

describe('the size of a picture, from its header', () => {
  it('of every kind the tag reader takes', () => {
    expect(imageSize(jpeg(1400, 1200))).toEqual({ w: 1400, h: 1200 })
    expect(imageSize(jpeg(600, 500, 0xc2))).toEqual({ w: 600, h: 500 }) // progressive
    expect(imageSize(png(3000, 2000))).toEqual({ w: 3000, h: 2000 })
    expect(imageSize(gif(300, 200))).toEqual({ w: 300, h: 200 })
    expect(imageSize(gif(300, 200, 40, 30, false))).toEqual({ w: 300, h: 200 })
    expect(imageSize(webp('VP8X', [0, 0, 0, 0, ...lo(1399), 0, ...lo(1199), 0]))).toEqual({ w: 1400, h: 1200 })
    expect(imageSize(webp('VP8 ', [0, 0, 0, 0x9d, 1, 0x2a, ...lo(640), ...lo(480)]))).toEqual({ w: 640, h: 480 })
    const bits = 639 | 479 << 14
    expect(imageSize(webp('VP8L', [0x2f, bits & 255, bits >> 8 & 255, bits >> 16 & 255, bits >>> 24]))).toEqual({ w: 640, h: 480 })
  })
  it('a GIF whose first frame is larger than it says', () => {
    expect(imageSize(gif(10, 10, 60000, 60000))).toBeNull()
    expect(imageSize(gif(300, 200, 300, 201))).toBeNull()
    expect(imageSize(gif(300, 200).subarray(0, 31))).toBeNull() // cut short before it
  })
  it('a marker that is none in a JPEG', () => {
    for (const m of [0x00, 0xbf, 0xd0, 0xd8, 0xd9]) { const b = jpeg(10, 10); b[3] = m; expect(imageSize(b)).toBeNull() }
  })
  it('null for anything damaged, cut short or foreign', () => {
    const noFrame = jpeg(10, 10, 0xda)
    const broken = jpeg(10, 10); broken[8] = 7
    for (const b of [new Uint8Array(0), pad(text('<svg xmlns="x"/>')), png(0, 5), noFrame, broken, webp('ABCD', []), jpeg(10, 10).subarray(0, 14), pad([0xff, 0xd8, 0xff, 0xe0, 0x7f, 0xff])]) expect(imageSize(b)).toBeNull()
  })
})

describe('too many pixels', () => {
  it('is known without decoding, and such a picture makes no thumbnail', async () => {
    expect([png(8001, 8000), jpeg(8000, 8000), jpeg(8200, 6000), pad(text('BM'))].map(tooLarge)).toEqual([true, false, false, false])
    let decoded = 0
    globalThis.createImageBitmap = async () => { decoded++; throw new Error('not here') }
    try {
      expect(await thumbnail(new Blob([png(60000, 60000)]))).toBeNull()
      expect(decoded).toBe(0)
      expect(await thumbnail(new Blob([png(600, 600)]))).toBeNull()
      expect(decoded).toBe(1)
    } finally { delete globalThis.createImageBitmap }
  })
  it('peek.js still says what kind it is', () => { expect(imageType(png(1, 1))).toBe('image/png') })
})
