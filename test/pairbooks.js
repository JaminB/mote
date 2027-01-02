// Made-up books and recordings, built in code: no real title, name or text. Lengths come from a seeded row of numbers, so a
// run is the same every time; the noise is what was measured between chapters of one reader (4 %) and between readers.
export function seeded (seed = 7) {
  const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
  const wave = () => Math.sqrt(-2 * Math.log(next() + 1e-9)) * Math.cos(2 * Math.PI * next())
  return { next, wave }
}
export const lengths = (r, n, sd = 0.4, mid = 14000) => Array.from({ length: n }, () => Math.round(Math.exp(Math.log(mid) + sd * r.wave())))
export const chapter = i => 'Chapter ' + (i + 1)
/** parts: [[title, characters, depth?]] -> what the reader counted. */
export function textOf (parts) {
  let c = 0
  const toc = parts.map(([title, n, depth = 0]) => { const e = [depth, title, c]; c += n; return e })
  return { n: c, f: 'f'.repeat(32), toc, s: parts.map(p => p[1]), pages: [], left: [] }
}
export const bookOf = (lens, name = chapter) => textOf(lens.map((n, i) => [name(i), n]))
const H = 'a'.repeat(40)
/** files: [[title, seconds]]; a title of '' is a file without a name of its own. marks: [[file, t, title]] of one that names its chapters itself. */
export function soundOf (files, { narrator = 'Ada Finch', marks = null, h = H, from = 0 } = {}) {
  const chapters = files.map(([title, dur], i) => ({ ref: { h, i: from + i }, dur, title: title || 'Chapter ' + (i + 1) }))
  const named = files.length > 1 && files.every(f => f[0])
  return { chapters, narrator, marks: marks ? marks.map(([at, t, title]) => ({ at, t, title })) : named ? chapters.map((c, at) => ({ at, t: 0, title: c.title })) : [] }
}
/** What reading these lengths aloud takes. */
export const aloud = (r, lens, { noise = 0.04, rate = () => 13.9 } = {}) => lens.map((n, i) => n / rate(i) * Math.exp(noise * r.wave()) + 20)
export const readBy = (secs, name = chapter, o) => soundOf(secs.map((s, i) => [name(i), s]), o)
