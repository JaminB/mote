// What a picture is and how large, from its first bytes: known before anything is decoded. Pure.

const SIG = [
  ['image/jpeg', [0xff, 0xd8, 0xff]],
  ['image/png', [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]],
  ['image/gif', [0x47, 0x49, 0x46, 0x38]]
]
/** What a picture really is, by its first bytes (never the name or the container's word): mime or null. */
export function imageType (b) {
  if (!b || b.length < 12) return null
  for (const [mime, sig] of SIG) if (sig.every((v, i) => b[i] === v)) return mime
  const s = (o, n) => String.fromCharCode(...b.subarray(o, o + n))
  if (s(0, 4) === 'RIFF' && s(8, 4) === 'WEBP') return 'image/webp'
  return null
}

export const MAX_PIXELS = 64e6 // for a small picture kept: photographed and scanned covers have up to 50 million

const be = (b, i) => b[i] << 8 | b[i + 1]
const le = (b, i) => b[i + 1] << 8 | b[i]

function jpegSize (b) {
  for (let i = 2; i + 9 < b.length;) {
    if (b[i] !== 0xff) return null
    const m = b[i + 1]
    if (m === 0xff) { i++; continue } // padding
    if (m < 0xc0 || (m >= 0xd0 && m <= 0xd9)) return null // no segment may stand here
    if (m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { w: be(b, i + 7), h: be(b, i + 5) }
    if (m === 0xda) return null
    i += 2 + be(b, i + 2)
  }
  return null
}
// A browser makes room for a first frame larger than the screen it is meant for: such a file is refused.
function gifSize (b) {
  const s = { w: le(b, 6), h: le(b, 8) }
  let i = 13 + (b[10] & 0x80 ? 3 << (b[10] & 7) + 1 : 0)
  while (b[i] === 0x21) {
    i += 2
    while (b[i]) i += b[i] + 1
    i++
  }
  if (b[i] !== 0x2c || i + 8 >= b.length) return null
  return le(b, i + 1) + le(b, i + 5) <= s.w && le(b, i + 3) + le(b, i + 7) <= s.h ? s : null
}
function webpSize (b) {
  const kind = String.fromCharCode(...b.subarray(12, 16))
  if (kind === 'VP8X') return { w: 1 + (b[26] << 16 | le(b, 24)), h: 1 + (b[29] << 16 | le(b, 27)) }
  if (kind === 'VP8 ') return { w: le(b, 26) & 0x3fff, h: le(b, 28) & 0x3fff }
  if (kind === 'VP8L') return { w: 1 + (le(b, 21) & 0x3fff), h: 1 + ((b[24] & 15) << 10 | b[23] << 2 | b[22] >> 6) }
  return null
}

/** A picture's own size, from its header alone: known before anything is decoded. -> { w, h } | null */
export function imageSize (b, type = imageType(b)) {
  if (!type || b.length < 30) return null
  const s = type === 'image/jpeg' ? jpegSize(b) : type === 'image/webp' ? webpSize(b) : type === 'image/gif' ? gifSize(b) : { w: be(b, 16) * 65536 + be(b, 18), h: be(b, 20) * 65536 + be(b, 22) }
  return s && s.w > 0 && s.h > 0 ? s : null
}

/** Few bytes can hold very many pixels. A picture whose size cannot be read is not said to be too large. */
export const tooLarge = b => { const s = imageSize(b); return !!s && s.w * s.h > MAX_PIXELS }
