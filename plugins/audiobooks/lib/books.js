// Shelves, chapters and progress for the audiobooks tab. Pure.

const AUDIO = /\.(mp3|m4a|m4b|aac|ogg|opus|flac|wma)$/i
const natural = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })

/** A book's chapters in reading order: its audio files, by path, numbers counted as numbers. */
exports.chapters = function (detail) {
  return (detail.fileList || []).filter(f => AUDIO.test(f.path)).sort((a, b) => natural(a.path, b.path))
}

const DONE = 0.97

/** How far through a book: -> { done, at: chapter index to resume, t: seconds into it, started } */
exports.progress = function (chapters) {
  if (!chapters.length) return { done: 0, at: 0, t: 0, started: false }
  let total = 0; let heard = 0; let last = -1; let lastAt = 0
  chapters.forEach((c, n) => {
    const d = c.position?.d || c.dur || 0
    const t = c.position?.t || 0
    total += d || 1
    heard += d ? Math.min(t, d) : (t > 0 ? 1 : 0)
    if (c.position && (c.position.at || 0) >= lastAt) { last = n; lastAt = c.position.at || 0 }
  })
  if (last < 0) return { done: 0, at: 0, t: 0, started: false }
  const c = chapters[last]
  const d = c.position.d || c.dur || 0
  const finished = d && c.position.t / d >= DONE
  const at = finished ? Math.min(last + 1, chapters.length - 1) : last
  return { done: Math.min(1, heard / total), at, t: finished ? 0 : c.position.t, started: true }
}

/** Books grouped for the shelf: by author or by series, each group's books in order. */
exports.shelves = function (books, by) {
  const groups = new Map()
  for (const b of books) {
    const a = b.annotation || {}
    const key = by === 'series' ? (a.series || 'not in a series') : (a.author || 'unknown author')
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(b)
  }
  const order = (x, y) => by === 'series' ? ((x.annotation?.number ?? 1e9) - (y.annotation?.number ?? 1e9)) || natural(x.annotation?.title || '', y.annotation?.title || '') : natural(x.annotation?.title || '', y.annotation?.title || '')
  return [...groups.entries()].sort((a, b) => natural(a[0], b[0])).map(([title, list]) => ({ title, books: list.sort(order) }))
}

exports.clock = function (s) {
  if (typeof s !== 'number' || !(s >= 0)) return null
  s = Math.round(s)
  const h = Math.floor(s / 3600); const m = Math.floor(s / 60) % 60; const x = s % 60
  return (h ? h + ':' + String(m).padStart(2, '0') : String(m)) + ':' + String(x).padStart(2, '0')
}
