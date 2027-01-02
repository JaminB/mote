import { describe, it, expect } from 'vitest'
import { stillPicture } from '../js/bookstill.js'
import { imageSize, imageType } from '../js/imagesize.js'
import { pngBytes } from './hostilebook.js'

const ascii = s => [...s].map(c => c.charCodeAt(0))
const join = (...p) => Uint8Array.from(p.flat())
const frame = n => [0x21, 0xf9, 4, 0, 9, 0, 0, 0, 0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, n, 1, 0]
const head = [...ascii('GIF89a'), 1, 0, 1, 0, 0x80, 0, 0, 0, 0, 0, 255, 255, 255]
const loop = [0x21, 0xff, 11, ...ascii('NETSCAPE2.0'), 3, 1, 0, 0, 0]
const chunk = (name, data) => [...ascii(name), data.length & 255, data.length >> 8, 0, 0, ...data, ...(data.length % 2 ? [0] : [])]
const riff = (...chunks) => { const body = [...ascii('WEBP'), ...chunks.flat()]; return join(ascii('RIFF'), [body.length & 255, body.length >> 8, 0, 0], body) }
const vp8x = (flags, w = 4, h = 4) => chunk('VP8X', [flags, 0, 0, 0, w - 1, 0, 0, h - 1, 0, 0])
const anmf = (x, w, h, data) => chunk('ANMF', [x, 0, 0, 0, 0, 0, w - 1, 0, 0, h - 1, 0, 0, 100, 0, 0, 0, ...data])

describe('an animated picture as its first frame', () => {
  it('GIF: everything after the first picture goes', () => {
    const b = join(head, loop, frame(68), frame(69), frame(70), [0x3b])
    const s = stillPicture(b, 'image/gif')
    expect([...s]).toEqual([...head, ...loop, ...frame(68), 0x3b])
    expect([imageType(s), imageSize(s)]).toEqual(['image/gif', { w: 1, h: 1 }])
    const one = join(head, frame(68), [0x3b]); expect([...stillPicture(one, 'image/gif')]).toEqual([...one])
  })
  it('PNG: the sign that it moves goes, the picture stays', () => {
    const p = pngBytes()
    const moving = join([...p.subarray(0, 33)], [0, 0, 0, 8, ...ascii('acTL'), 0, 0, 0, 2, 0, 0, 0, 0, 1, 2, 3, 4], [...p.subarray(33)])
    expect([...stillPicture(moving, 'image/png')]).toEqual([...p])
    expect(stillPicture(p, 'image/png')).toBe(p)
    const headless = p.slice(0, 40); expect(stillPicture(headless, 'image/png')).toBe(headless)
  })
  it('WebP: the first frame alone, with what it is made of', () => {
    const data = chunk('VP8L', [1, 2, 3])
    const s = stillPicture(riff(vp8x(0x12), chunk('ANIM', [0, 0, 0, 0, 0, 0]), anmf(0, 4, 4, data), anmf(0, 4, 4, data)), 'image/webp')
    expect([...s]).toEqual([...riff(vp8x(0x10), data)])
    const still = riff(vp8x(0x10), data); expect(stillPicture(still, 'image/webp')).toBe(still)
    for (const no of [riff(vp8x(2)), riff(vp8x(2), anmf(1, 4, 4, data)), riff(vp8x(2), anmf(0, 3, 4, data)), riff(vp8x(2), anmf(0, 4, 4, []))]) expect(stillPicture(no, 'image/webp')).toBe(null)
  })
  it('what is cut off or damaged is left to the browser, and never read past its end', () => {
    for (let n = 13; n < 60; n++) { const b = join(head, loop, frame(68), frame(69)).slice(0, n); expect(stillPicture(b, 'image/gif').length).toBeLessThanOrEqual(n + 1) }
    const odd = join(head, [7, 7, 7]); expect(stillPicture(odd, 'image/gif')).toBe(odd)
    const jpeg = Uint8Array.of(0xff, 0xd8); expect(stillPicture(jpeg, 'image/jpeg')).toBe(jpeg)
  })
})
