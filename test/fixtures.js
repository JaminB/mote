// Shared test fixtures (not a test file itself).
import { identifyAll, resolve } from '../js/naming.js'
import { markBooks } from '../js/books.js'
import { markTexts } from '../js/texts.js'

export const GB = 1024 ** 3
let seq = 0
// An entry as library.js holds it in memory: files carry the derived m.
//   files: paths (1 GB each; audio 8 MB, a song's size) or [path, bytes]; x / ov: per-index learned values and overrides
export function entry (files, { n = '', h, added = 1000, x = {}, ov = {}, th, w, pos } = {}) {
  const fs = files.map(f => Array.isArray(f) ? { p: f[0], l: f[1] } : { p: f, l: /\.(?:mp3|m4a|aac|ogg|oga|opus|wma|flac|wav)$/i.test(f) ? 8e6 : GB })
  const ms = identifyAll(fs, n)
  fs.forEach((f, i) => { f.m = resolve(ms[i], x[i], ov[i]); if (x[i]?.th) f.th = x[i].th })
  const list = fs.map((f, i) => ({ p: f.p, l: f.l, x: x[i], m: f.m, ov: ov[i] }))
  markBooks(list, { name: n })
  h ||= String(++seq).padStart(40, '0')
  markTexts(list, { name: n, hash: h })
  fs.forEach((f, i) => { if (x[i]) f.x = x[i] })
  return { h, n, added, opened: added, files: fs, th, w, pos, ov }
}
