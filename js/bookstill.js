// An animated picture as its first frame: the bytes of a book's picture, cut so that nothing moves. Nothing is decoded. Pure.
const word = (b, i) => String.fromCharCode(b[i], b[i + 1], b[i + 2], b[i + 3])
const le32 = (b, i) => (b[i] | b[i + 1] << 8 | b[i + 2] << 16 | b[i + 3] << 24) >>> 0
const be32 = (b, i) => (b[i] << 24 | b[i + 1] << 16 | b[i + 2] << 8 | b[i + 3]) >>> 0

/** A GIF up to the end of its first picture, with the sign that ends a file. */
function gif (b) {
  const table = flags => flags & 0x80 ? 3 << (flags & 7) + 1 : 0
  const blocks = i => { while (i < b.length && b[i]) i += b[i] + 1; return i + 1 }
  for (let i = 13 + table(b[10]); i < b.length;) {
    if (b[i] === 0x21) i = blocks(i + 2)
    else if (b[i] === 0x2c) {
      const end = blocks(i + 10 + table(b[i + 9]) + 1)
      if (end >= b.length) return b
      const out = b.slice(0, end + 1)
      out[end] = 0x3b
      return out
    } else return b
  }
  return b
}
/** A PNG without the chunk that says it moves: the picture every program shows is left. */
function png (b) {
  for (let i = 8; i + 12 <= b.length;) {
    const size = be32(b, i) + 12
    const name = word(b, i + 4)
    if (name === 'IDAT') return b // later it means nothing
    if (name === 'acTL' && i + size <= b.length) { const out = new Uint8Array(b.length - size); out.set(b.subarray(0, i)); out.set(b.subarray(i + size), i); return out }
    i += size
  }
  return b
}
/** A WebP with its first frame as the whole picture; null when there is none that fills it. */
function webp (b) {
  if (word(b, 12) !== 'VP8X' || !(b[20] & 2)) return b
  for (let i = 30; i + 8 <= b.length;) {
    const size = le32(b, i + 4)
    if (word(b, i) === 'ANMF') {
      const whole = !(b[i + 8] | b[i + 9] | b[i + 10] | b[i + 11] | b[i + 12] | b[i + 13]) && [0, 1, 2, 3, 4, 5].every(k => b[i + 14 + k] === b[24 + k])
      const data = b.subarray(i + 24, Math.min(b.length, i + 8 + size))
      if (!whole || !data.length) return null
      const out = new Uint8Array(30 + data.length)
      out.set(b.subarray(0, 30)); out.set(data, 30)
      out[20] &= ~2
      new DataView(out.buffer).setUint32(4, out.length - 8, true)
      return out
    }
    i += 8 + size + (size & 1)
  }
  return null
}
/** The bytes of a picture that stands still, or null: not shown. */
export const stillPicture = (bytes, type) => type === 'image/gif' ? gif(bytes) : type === 'image/png' ? png(bytes) : type === 'image/webp' ? webp(bytes) : bytes
