// The search language, parsed. Pure: parse(text, now) -> a query that search.js runs.
//
//   free text          every word must match (a prefix of a word in a title, name, file name...)
//   "a phrase"         these words, in this order, in one field
//   field:value        kind: year: res: source: codec: is: has: disk: added: played: size: health:
//                      title: show: artist: album: author: book: series: file: name:   (text in that field only)
//   a,b                any of these values (kind:movie,show)
//   ranges             year:2010..2019  year:>=2000  size:>2gb  added:<30d  played:2024-05
//   -term              exclude (-kind:show, -is:watched, -sample)
//   sort:by[:dir]      title | year | added | played | health | relevance, dir asc | desc
//
// Anything that does not parse (an unknown field, a value that makes no sense for its field)
// degrades to plain text rather than failing: a search box should never refuse input.
export const fold = s => String(s ?? '').normalize('NFKD').replace(/\p{M}+/gu, '').toLowerCase()
export const tokens = s => fold(s).split(/[^\p{L}\p{N}]+/u).filter(Boolean)

const DAY = 86400000
const UNIT_MS = { h: 3600000, d: DAY, w: 7 * DAY, m: 30 * DAY, y: 365 * DAY }
const SIZE_UNIT = { b: 1, k: 1e3, kb: 1e3, m: 1e6, mb: 1e6, g: 1e9, gb: 1e9, t: 1e12, tb: 1e12, kib: 1024, mib: 1048576, gib: 1073741824, tib: 1099511627776 }

const ENUMS = {
  kind: { movie: ['movie', 'movies', 'film', 'films'], show: ['show', 'shows', 'tv', 'series', 'episode', 'episodes'], music: ['music', 'audio', 'album', 'albums', 'track', 'tracks', 'song', 'songs'], book: ['book', 'books'], audiobook: ['audiobook', 'audiobooks'], ebook: ['ebook', 'ebooks'], other: ['other', 'others', 'file', 'files'] },
  is: { watched: ['watched', 'seen', 'played'], unwatched: ['unwatched', 'unseen', 'new'], progress: ['progress', 'inprogress', 'started', 'resume', 'partial'] },
  has: { read: ['read', 'text', 'ebook'], listen: ['listen', 'recording', 'audiobook'] },
  disk: { cached: ['cached', 'cache', 'disk'], kept: ['kept', 'keep'] }
}
export const TEXT_FIELDS = ['title', 'show', 'artist', 'album', 'author', 'book', 'series', 'file', 'name']
const ALIAS = { type: 'kind', resolution: 'res', quality: 'res', src: 'source', vcodec: 'codec', acodec: 'codec', status: 'is', date: 'added', track: 'title', ep: 'title', episode: 'title', movie: 'title', torrent: 'name', path: 'file', band: 'artist', narrator: 'author', reader: 'author', chapter: 'title' }
export const FIELDS = ['kind', 'year', 'res', 'source', 'codec', 'is', 'has', 'disk', 'added', 'played', 'size', 'health', ...TEXT_FIELDS, 'sort']
export const SORTS = ['relevance', 'title', 'year', 'added', 'played', 'health']
const CODEC_ALIAS = { h264: 'x264', avc: 'x264', h265: 'x265', hevc: 'x265' }

// A source or codec as compared: "WEB-DL" and "webdl" are one value.
export const normCodec = s => { const k = fold(s).replace(/[^a-z0-9]/g, ''); return CODEC_ALIAS[k] || k }
export const normSource = s => fold(s).replace(/[^a-z0-9+]/g, '')
export function normRes (s) {
  const k = fold(s)
  if (k === '4k' || k === 'uhd') return '2160p'
  const m = /^(\d{3,4})p?$/.exec(k)
  return m ? m[1] + 'p' : null
}

/* --------------------------------------------------------------- tokenizer */

// Splits on whitespace, keeping quoted runs whole: '-kind:show "the wire" x' -> 3 words.
function words (text) {
  const out = []
  let i = 0
  const s = String(text ?? '')
  while (i < s.length) {
    while (i < s.length && /\s/.test(s[i])) i++
    if (i >= s.length) break
    let w = ''; let quoted = false
    while (i < s.length && !/\s/.test(s[i])) {
      if (s[i] === '"') {
        const end = s.indexOf('"', i + 1)
        const stop = end < 0 ? s.length : end
        w += '"' + s.slice(i + 1, stop) + '"'
        quoted = true
        i = stop + 1
      } else w += s[i++]
    }
    out.push({ w, quoted })
  }
  return out
}
const unquote = v => v.replace(/"/g, '')

/* ------------------------------------------------------------------ values */

function enumValues (field, raw) {
  const out = []
  for (const part of raw.split(',').map(fold).filter(Boolean)) {
    const hit = Object.entries(ENUMS[field]).find(([, names]) => names.includes(part))
    if (!hit) return null
    if (!out.includes(hit[0])) out.push(hit[0])
  }
  return out.length ? out : null
}

function listValues (raw, norm) {
  const out = raw.split(',').map(norm).filter(Boolean)
  return out.length && out.length === raw.split(',').filter(Boolean).length ? [...new Set(out)] : null
}

// "2010", ">2010", "2010..2019", "..2019": a point value -> [lo, hi] inclusive.
function range (raw, point) {
  const m = /^(>=|<=|>|<)?([^]*)$/.exec(raw) // [^]: a quoted value may hold a line break
  if (!m) return null
  const op = m[1]; const body = m[2]
  if (!op && body.includes('..')) {
    const ends = body.split('..')
    if (ends.length !== 2) return null // 2000..2001..2002 is not a range
    const [a, b] = ends
    const lo = a === '' ? null : point(a); const hi = b === '' ? null : point(b)
    if ((a !== '' && !lo) || (b !== '' && !hi) || (a === '' && b === '')) return null
    return { min: lo ? Math.min(lo[0], hi ? hi[0] : Infinity) : -Infinity, max: hi ? Math.max(hi[1], lo ? lo[1] : -Infinity) : Infinity }
  }
  const p = point(body)
  if (!p) return null
  if (!op) return { min: p[0], max: p[1] }
  if (op === '>') return { min: p[1] + 1, max: Infinity }
  if (op === '>=') return { min: p[0], max: Infinity }
  if (op === '<') return { min: -Infinity, max: p[0] - 1 }
  return { min: -Infinity, max: p[1] }
}

// a stream-health score is a whole number, 0 to 100
const healthPoint = s => /^\d{1,3}$/.test(s) && +s <= 100 ? [+s, +s] : null
const yearPoint = s => /^\d{4}$/.test(s) && +s >= 1800 && +s <= 2200 ? [+s, +s] : null
function sizePoint (s) {
  const m = /^(\d+(?:\.\d+)?)([a-z]*)$/.exec(fold(s))
  if (!m) return null
  const unit = m[2] === '' ? SIZE_UNIT.gb : SIZE_UNIT[m[2]] // a bare number is gigabytes: the scale torrents come in
  if (!unit) return null
  const v = Math.round(+m[1] * unit)
  return [v, v]
}
// A date: an age ("30d", meaning that long ago) or a calendar span (2024, 2024-05, 2024-05-01).
function datePoint (s, now) {
  const rel = /^(\d+)([hdwmy])$/.exec(fold(s))
  if (rel) { const t = now - +rel[1] * UNIT_MS[rel[2]]; return Object.assign([t, t], { age: true }) }
  const m = /^(\d{4})(?:-(\d{1,2}))?(?:-(\d{1,2}))?$/.exec(s)
  if (!m) return null
  const y = +m[1]; const mo = m[2] ? +m[2] - 1 : null; const d = m[3] ? +m[3] : null
  if (mo != null && (mo < 0 || mo > 11)) return null
  if (d != null && (d < 1 || d > 31)) return null
  const start = Date.UTC(y, mo ?? 0, d ?? 1)
  if (d != null && new Date(start).getUTCDate() !== d) return null // Feb 30 is not March 1
  const end = d != null ? Date.UTC(y, mo, d + 1) : mo != null ? Date.UTC(y, mo + 1, 1) : Date.UTC(y + 1, 0, 1)
  return [start, end - 1]
}
// Ages read the other way round: "added:<30d" is "added less than 30 days ago", so after now-30d.
function dateRange (raw, now) {
  const m = /^(>=|<=|>|<)?([^]*)$/.exec(raw)
  if (!m) return null
  const p = datePoint(m[2], now)
  if (p?.age && !m[2].includes('..')) {
    if (!m[1] || m[1] === '<' || m[1] === '<=') return { min: p[0], max: Infinity }
    return { min: -Infinity, max: p[0] }
  }
  return range(raw, s => datePoint(s, now))
}

/* ------------------------------------------------------------------- parse */

function textTerm (raw, neg, field = null, phrase = false) {
  const toks = tokens(raw)
  return toks.length ? { tokens: toks, phrase: phrase && toks.length > 1, field, neg, raw } : null
}

export function parse (text, now = Date.now()) {
  const q = { terms: [], filters: [], sort: null }
  for (const { w: word, quoted } of words(text)) {
    let w = word; let neg = false
    if (w.length > 1 && w[0] === '-') { neg = true; w = w.slice(1) }
    else if (w === '-') continue
    const colon = w.indexOf(':')
    const fieldName = colon > 0 && !w.slice(0, colon).includes('"') ? fold(w.slice(0, colon)) : null
    const field = fieldName && (ALIAS[fieldName] || fieldName)
    if (field && FIELDS.includes(field)) {
      const value = w.slice(colon + 1)
      const plain = unquote(value).trim()
      const term = fieldTerm(field, plain, neg, now, value.includes('"'))
      if (term === 'sort') { if (!neg) q.sort = sortOf(plain); continue } // "-sort:x" means nothing: dropped
      if (term?.tokens) { q.terms.push(term); continue }
      if (term) { q.filters.push(term); continue }
    }
    // plain text: a quoted run is a phrase; anything else (including a malformed field) is words
    const t = textTerm(unquote(w), neg, null, quoted && w.startsWith('"'))
    if (t) q.terms.push(t)
  }
  return q
}

function fieldTerm (field, v, neg, now, quoted) {
  if (!v) return null
  if (field === 'sort') return sortOf(v) ? 'sort' : null
  if (TEXT_FIELDS.includes(field)) return textTerm(v, neg, field, quoted)
  if (ENUMS[field]) { const values = enumValues(field, v); return values && { field, values, neg } }
  if (field === 'res') { const values = listValues(v, normRes); return values && { field, values, neg } }
  if (field === 'source') { const values = listValues(v, normSource); return values && { field, values, neg } }
  if (field === 'codec') { const values = listValues(v, normCodec); return values && { field, values, neg } }
  const r = field === 'year' ? range(v, yearPoint) : field === 'size' ? range(v, sizePoint) : field === 'health' ? range(v, healthPoint) : dateRange(v, now)
  return r && { field, min: r.min, max: r.max, neg }
}

function sortOf (v) {
  const parts = fold(v).split(':')
  if (parts.length > 2) return null
  const [by, dir] = parts
  const b = by === 'score' ? 'relevance' : by === 'date' ? 'added' : by
  if (!SORTS.includes(b)) return null
  if (dir != null && dir !== 'asc' && dir !== 'desc') return null
  return { by: b, dir: dir || null }
}

// True when the query asks for nothing at all (empty box, or only a sort).
export const isEmpty = q => !q.terms.length && !q.filters.length
