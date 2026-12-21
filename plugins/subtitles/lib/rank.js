'use strict'
// Which subtitles to show, best first: those made for the same release as the playing file fit its timing.

const STOP = new Set(['srt', 'vtt', 'sub', 'mkv', 'mp4', 'avi', 'webm', 'the', 'a', 'and', 'of'])
const tokens = v => new Set(String(v || '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(t => t && !STOP.has(t)))

/** Hearing-impaired and forced marks in a release or file name. In a Hindi file HI is the language. */
function flagsIn (name, lang) {
  const s = String(name || '')
  return {
    hi: /(?:^|[^a-z0-9])(?:sdh|cc|hearing[ ._-]?impaired)(?![a-z0-9])/i.test(s) || (lang !== 'hi' && /[._-]HI(?![A-Za-z0-9])/.test(s)),
    forced: /(?:^|[^a-z0-9])forced(?![a-z0-9])/i.test(s)
  }
}

/** How much of the subtitle's name is in the file's name, 0..1. */
function overlap (name, file) {
  const a = tokens(name)
  const b = tokens(file)
  if (!a.size || !b.size) return 0
  let n = 0
  for (const t of a) if (b.has(t)) n++
  return n / Math.max(a.size, b.size)
}

/** rows of one language -> sorted copy. hearing: 'avoid' | 'allow' | 'prefer' */
function rankRows (rows, { lang, file, hearing }) {
  const hiScore = r => hearing === 'prefer' ? (r.hi ? 0 : 1) : hearing === 'allow' ? 0 : (r.hi ? 1 : 0)
  return rows.filter(r => r.lang === lang)
    .map((r, i) => ({ r, i, fit: overlap(r.name, file) }))
    .sort((a, b) => (!!a.r.maybe - !!b.r.maybe) || (a.r.forced - b.r.forced) || (hiScore(a.r) - hiScore(b.r)) || (b.fit - a.fit) || (a.i - b.i))
    .map(x => x.r)
}

module.exports = { rankRows, flagsIn, overlap }
