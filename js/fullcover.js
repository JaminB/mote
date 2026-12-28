// The embedded cover of the song that plays, as large as it is, for the playing view: which picture may be decoded, how
// large, and whether it is the one that is shown already. Pure; app.js reads and draws it. It lives in memory only.
import { imageType } from './peek.js'

export const FULL_BYTES = 6 << 20
export const FULL_PIXELS = 24e6 // decoded first at its own size, at four bytes a pixel
export const FULL_SIDE = 1024 // its shorter side as kept: 440 px on a display of twice the density, and some

const be = (b, i) => b[i] << 8 | b[i + 1]
const le = (b, i) => b[i + 1] << 8 | b[i]

function jpegSize (b) {
  for (let i = 2; i + 9 < b.length;) {
    if (b[i] !== 0xff) return null
    const m = b[i + 1]
    if (m === 0xff) { i++; continue } // padding
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { w: be(b, i + 7), h: be(b, i + 5) }
    if (m === 0xda || m === 0xd9) return null
    i += 2 + be(b, i + 2)
  }
  return null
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
  const s = type === 'image/jpeg' ? jpegSize(b) : type === 'image/webp' ? webpSize(b) : type === 'image/gif' ? { w: le(b, 6), h: le(b, 8) } : { w: be(b, 16) * 65536 + be(b, 18), h: be(b, 20) * 65536 + be(b, 22) }
  return s && s.w > 0 && s.h > 0 ? s : null
}

/** May these bytes be decoded, and how wide? side: the shorter side of the small picture shown now. -> { type, width } | null */
export function fullPlan (b, side = 0) {
  if (b.length > FULL_BYTES) return null
  const type = imageType(b)
  const s = imageSize(b, type)
  if (!s || s.w * s.h > FULL_PIXELS) return null
  const own = Math.min(s.w, s.h)
  if (own <= side) return null // nothing to gain
  return { type, width: Math.max(1, Math.round(s.w * Math.min(1, FULL_SIDE / own))) }
}

export const ALIKE = 16 // both are compared at this many pixels a side
/** The same picture? a, b: RGBA of the two at ALIKE x ALIKE. Another one (a cover file beside the song) never takes its place. */
export function samePicture (a, b) {
  if (!a?.length || a.length !== b?.length) return false
  let off = 0
  for (let i = 0; i < a.length; i++) if (i % 4 !== 3) off += Math.abs(a[i] - b[i])
  return off / (a.length * 0.75) < 20
}
