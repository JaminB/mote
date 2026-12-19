// Shelves, chapters and progress for the audiobooks tab. Pure.

// the host's audio kind (js/infer.js); the extension list is the same one, for a file list without kinds
const AUDIO = /\.(mp3|flac|wav|ogg|oga|opus|m4a|m4b|aac|wma|aiff|aif|alac|mka|weba)$/i
const isAudio = f => f.kind ? f.kind === 'audio' : AUDIO.test(f.path)
const natural = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })

/** A book's chapters in reading order: its audio files, by path, numbers counted as numbers. */
exports.chapters = function (detail) {
  return (detail.fileList || []).filter(isAudio).sort((a, b) => natural(a.path, b.path))
}

const DONE = 0.97

/**
 * How far through a book: -> { done (0..1), at: chapter index to resume, t: seconds into it, started,
 * finished: every chapter heard (then at and t point at the start) }. A chapter is heard when the player
 * marked it watched (it then drops the position) or its position is at the end; a position part way
 * through a watched chapter means it is being heard again, and wins. Chapters weigh their
 * length when every length is known; until then each chapter counts the same, so seconds are never
 * added to chapters of unknown length.
 */
exports.progress = function (chapters) {
  const none = { done: 0, at: 0, t: 0, started: false, finished: false }
  if (!chapters.length) return none
  const len = c => c.position?.d || c.dur || 0
  const atEnd = c => len(c) > 0 && (c.position?.t || 0) / len(c) >= DONE
  // a position part way through wins over watched: the chapter is being heard again ('listen again')
  const replaying = c => (c.position?.t || 0) > 0 && !atEnd(c)
  const heardAll = c => !replaying(c) && (!!c.watched || atEnd(c))
  const part = c => heardAll(c) ? 1 : len(c) ? Math.min(1, (c.position?.t || 0) / len(c)) : 0
  const timed = chapters.every(c => len(c) > 0)
  let total = 0; let heard = 0
  for (const c of chapters) {
    const w = timed ? len(c) : 1
    total += w; heard += part(c) * w
  }
  let last = -1; let lastAt = -Infinity
  chapters.forEach((c, n) => { if (c.position && (c.position.at || 0) >= lastAt) { last = n; lastAt = c.position.at || 0 } })
  const anyHeard = chapters.some(heardAll)
  if (last < 0 && !anyHeard) return none
  const done = Math.min(1, heard / total)
  if (last >= 0 && !heardAll(chapters[last])) return { done, at: last, t: chapters[last].position.t || 0, started: true, finished: false }
  // go on after the chapter last heard (or the furthest one marked heard), wrapping round to any left
  let from = last
  if (from < 0) chapters.forEach((c, n) => { if (heardAll(c)) from = n })
  for (let k = 1; k <= chapters.length; k++) {
    const n = (from + k) % chapters.length
    if (!heardAll(chapters[n])) return { done, at: n, t: 0, started: true, finished: false }
  }
  return { done: 1, at: 0, t: 0, started: true, finished: true }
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
