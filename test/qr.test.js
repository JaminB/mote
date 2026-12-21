import { describe, it, expect } from 'vitest'
import jsQR from 'jsqr'
import { encode, svgPath, ecc, formatBits, versionBits, capacity, penalty } from '../js/qr.js'

// the matrix as a camera would see it: dark on white, `px` pixels a module, four modules of margin
function picture (qr, px = 3, quiet = 4) {
  const w = (qr.size + 2 * quiet) * px
  const data = new Uint8ClampedArray(w * w * 4).fill(255)
  for (let y = 0; y < w; y++) {
    for (let x = 0; x < w; x++) {
      const on = qr.rows[Math.floor(y / px) - quiet]?.[Math.floor(x / px) - quiet]
      if (on) data.fill(0, (y * w + x) * 4, (y * w + x) * 4 + 3)
    }
  }
  return { data, w }
}
const read = qr => { const p = picture(qr); return jsQR(p.data, p.w, p.w)?.data }
const text = n => 'https://example.org/mote/#j='.padEnd(n, '192.168.1.20.6683.0a9f').slice(0, n)

describe('the parts', () => {
  it('Reed-Solomon: the worked example of the standard’s annex (version 1-M)', () => {
    const data = [0x10, 0x20, 0x0c, 0x56, 0x61, 0x80, 0xec, 0x11, 0xec, 0x11, 0xec, 0x11, 0xec, 0x11, 0xec, 0x11]
    expect(ecc(data, 10)).toEqual([0xa5, 0x24, 0xd4, 0xc1, 0xed, 0x36, 0xc7, 0x87, 0x2c, 0x55])
  })
  it('format and version information', () => {
    expect(formatBits(0)).toBe(0b101010000010010)
    expect(formatBits(5)).toBe(0b100000011001110)
    expect(versionBits(7)).toBe(0b000111110010010100)
  })
  it('holds what the standard says at level M', () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(capacity)).toEqual([14, 26, 42, 62, 84, 106, 122, 152, 180, 213])
  })
  it('scores a uniform square as hard to read', () => {
    const flat = Array.from({ length: 21 }, () => new Array(21).fill(true))
    // runs: 42 of 21 (19 each); blocks: 20 × 20 × 3; all dark: 100
    expect(penalty(flat)).toBe(42 * 19 + 1200 + 100)
    const board = Array.from({ length: 11 }, (_, y) => Array.from({ length: 11 }, (_, x) => (x + y) % 2 === 0))
    expect(penalty(board)).toBe(0)
    board[0] = [...'10111010000'].map(c => c === '1') // looks like a corner of the code
    expect(penalty(board)).toBeGreaterThanOrEqual(40)
  })
})

describe('encode', () => {
  it.each([0, 1, 14, 15, 60, 84, 100, 106, 107, 150, 180, 181, 200, 213])('%i bytes come back from a reader', n => {
    const qr = encode(text(n))
    expect(n <= capacity(qr.version) && (qr.version === 1 || n > capacity(qr.version - 1))).toBe(true)
    expect(qr.size).toBe(17 + 4 * qr.version)
    if (n) expect(read(qr)).toBe(text(n))
  })
  it.each([0, 1, 2, 3, 4, 5, 6, 7])('mask %i gives a code a reader takes', mask => {
    const qr = encode(text(100), [mask])
    expect(qr.mask).toBe(mask)
    expect(read(qr)).toBe(text(100))
  })
  it('counts bytes, not characters', () => {
    expect(encode('é'.repeat(7)).version).toBe(1)
    expect(encode('é'.repeat(8)).version).toBe(2)
  })
  it('is null when the text is too long', () => {
    expect(encode('x'.repeat(214))).toBe(null)
    expect(encode('x'.repeat(100000))).toBe(null)
  })
  it('takes nothing for an empty text', () => expect(encode(null).version).toBe(1))
})

describe('svgPath', () => {
  it('draws exactly the dark modules, inside the quiet zone', () => {
    const qr = encode(text(84))
    const seen = qr.rows.map(r => r.map(() => false))
    for (const [, x, y, w, back] of svgPath(qr).matchAll(/M(\d+) (\d+)h(\d+)v1h-(\d+)z/g)) {
      expect(w).toBe(back)
      for (let i = 0; i < +w; i++) seen[y - 4][+x - 4 + i] = true
    }
    expect(seen).toEqual(qr.rows)
    expect(svgPath(qr, 0).startsWith('M0 0h7')).toBe(true)
  })
})
