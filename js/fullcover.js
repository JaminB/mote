// The embedded cover of the song that plays, as large as it is, for the playing view: which picture may be decoded, how
// large, and whether it is the one that is shown already. Pure; app.js reads and draws it. It lives in memory only.
import { imageType, imageSize } from './imagesize.js'

export const FULL_BYTES = 6 << 20
export const FULL_PIXELS = 24e6 // decoded at its own size, at four bytes a pixel: 96 MB
export const FULL_SIDE = 1024 // its shorter side as kept: 440 px on a display of twice the density, and some
const LONGEST = 4 // times its shorter side

/** May these bytes be decoded, and how wide? side: the shorter side of the small picture shown now. -> { type, width } | null */
export function fullPlan (b, side = 0) {
  if (b.length > FULL_BYTES) return null
  const type = imageType(b)
  const s = imageSize(b, type)
  if (!s || s.w * s.h > FULL_PIXELS) return null
  const own = Math.min(s.w, s.h)
  if (Math.max(s.w, s.h) > LONGEST * own) return null
  if (own <= side) return null // nothing to gain
  return { type, width: Math.max(1, Math.round(s.w * Math.min(1, FULL_SIDE / own))) }
}

export const RETRY = 30000 // ms after a read the bridge refused, or that came out short
/** Does the browser say that data costs? connection: navigator.connection, which not every browser has. */
export const saving = connection => !!connection && (connection.saveData === true || connection.type === 'cellular')
/**
 * Is the embedded cover of the song that plays to be read now? asked: it was already; shown: the view stands there with its
 * small cover; wait: the page or another song is in the way; at: seconds into the song; after: ms, not before; hold(): something still
 * streams, which the bridge answers with 503 and which a read in the page would slow down. Asked last: it costs the most.
 */
export function wantsFull ({ asked, shown, may, wait, connection, at, after = 0, now, hold }) {
  return !asked && shown && may && !wait && !saving(connection) && at > 1 && now >= after && !hold()
}

export const ALIKE = 16 // both are compared at this many pixels a side
const FLAT = 3 // of 255: a picture that varies less has no shapes to compare
/**
 * The same picture? a, b: RGBA of the two at ALIKE x ALIKE. Another one (a cover file beside the song) never takes its place.
 * What counts is where it is lighter and darker than its own mean, in each colour, whatever the contrast: two dark covers are near each other
 * in every pixel, and one packed again may have become a little lighter.
 */
export function samePicture (a, b) {
  if (!a?.length || a.length !== b?.length) return false
  const n = a.length / 4
  const mean = p => [0, 1, 2].map(c => { let s = 0; for (let i = c; i < p.length; i += 4) s += p[i]; return s / n })
  const ma = mean(a); const mb = mean(b)
  let aa = 0; let bb = 0; let ab = 0
  for (let i = 0; i < a.length; i++) {
    const c = i % 4
    if (c === 3) continue
    const x = a[i] - ma[c]; const y = b[i] - mb[c]
    aa += x * x; bb += y * y; ab += x * y
  }
  const flat = v => Math.sqrt(v / (3 * n)) < FLAT
  if (flat(aa) || flat(bb)) return flat(aa) && flat(bb) && ma.every((m, c) => Math.abs(m - mb[c]) < 12)
  return ab / Math.sqrt(aa * bb) > 0.9
}
