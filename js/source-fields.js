// Mote's standard metadata fields: the vocabulary a source definition maps a site onto, and that the
// library stores and the catalog uses (SOURCES.md, "standard fields"). Shaped after how a media
// library organises things (kind, title, year, people, series structure, artwork, external ids) and
// aligned with what Mote infers from file names (infer.js / naming.js), so supplied and inferred
// metadata merge instead of competing. Release facts (resolution, codecs, size, seeders) describe one
// torrent and are kept apart from the work's own metadata. Pure.
import { distinctVideos } from './infer.js'

export const KINDS = ['movie', 'show', 'season', 'episode', 'album', 'track', 'audiobook', 'other']
export const RESOLUTIONS = ['2160p', '1440p', '1080p', '720p', '576p', '480p']
const SOURCES = { webdl: 'WEB-DL', web: 'WEB-DL', webrip: 'WEBRip', bluray: 'BluRay', bdrip: 'BDRip', brrip: 'BRRip', hdtv: 'HDTV', dvdrip: 'DVDRip', dvd: 'DVD', hdrip: 'HDRip', remux: 'Remux', cam: 'CAM', hdcam: 'CAM', ts: 'TS', telesync: 'TS', vhs: 'VHS', film: 'Film', digital: 'Digital' }
const VCODECS = { x264: 'x264', h264: 'x264', avc: 'x264', x265: 'x265', h265: 'x265', hevc: 'hevc', av1: 'av1', vp9: 'vp9', vp8: 'vp8', xvid: 'xvid', divx: 'divx', mpeg2: 'mpeg2', mpeg4: 'mpeg4', theora: 'theora' }
const ACODECS = ['AAC', 'AC3', 'EAC3', 'DTS', 'DTS-HD', 'DTS-HD-MA', 'TRUEHD', 'ATMOS', 'FLAC', 'OPUS', 'MP3', 'VORBIS', 'PCM', 'ALAC', 'DD5.1']
const HDRS = { hdr: 'HDR', hdr10: 'HDR10', 'hdr10+': 'HDR10+', hdr10plus: 'HDR10+', dv: 'DOLBY VISION', dolbyvision: 'DOLBY VISION', hlg: 'HLG' }

// ISO 639-1, from the code itself, ISO 639-2 (B and T) or the English name
const LANGS = ('en eng english|fr fre fra french|de ger deu german|es spa spanish|it ita italian|nl dut nld dutch|pt por portuguese|ru rus russian|' +
  'ja jpn japanese|zh chi zho chinese|ko kor korean|ar ara arabic|hi hin hindi|sv swe swedish|no nor norwegian|da dan danish|fi fin finnish|' +
  'pl pol polish|cs cze ces czech|el gre ell greek|tr tur turkish|he heb hebrew|hu hun hungarian|ro rum ron romanian|uk ukr ukrainian|' +
  'la lat latin|eo epo esperanto|ca cat catalan|id ind indonesian|th tha thai|vi vie vietnamese|fa per fas persian|bg bul bulgarian|' +
  'hr hrv croatian|sr srp serbian|sk slo slk slovak|sl slv slovenian|ga gle irish|cy wel cym welsh|is ice isl icelandic|ms may msa malay|' +
  'ta tam tamil|bn ben bengali|ur urd urdu|af afr afrikaans|et est estonian|lv lav latvian|lt lit lithuanian|tl tgl tagalog|sw swa swahili')
  .split('|').reduce((m, row) => { const [code, ...names] = row.split(' '); m[code] = code; for (const x of names) m[x] = code; return m }, {})

const T = 'text'
// a table lookup by a name from a site or a definition: own names only ("constructor" is not a language)
const own = (table, k) => typeof k === 'string' && Object.hasOwn(table, k) ? table[k] : undefined
/**
 * Every standard field: type, limits, the group it belongs to in the documentation, and whether the
 * library keeps it on an item (`stored`). Unknown fields are refused by the definition validator.
 */
export const FIELDS = {
  // the work
  kind: { type: 'enum', values: KINDS, group: 'work', stored: true },
  title: { type: T, max: 200, group: 'work', stored: true },
  originalTitle: { type: T, max: 200, group: 'work', stored: true },
  sortTitle: { type: T, max: 200, group: 'work', stored: true },
  year: { type: 'year', group: 'work', stored: true },
  released: { type: 'date', group: 'work', stored: true },
  summary: { type: T, max: 2000, group: 'work', stored: true },
  tagline: { type: T, max: 200, group: 'work', stored: true },
  genres: { type: 'texts', max: 40, count: 10, group: 'work', stored: true },
  collections: { type: 'texts', max: 80, count: 10, group: 'work', stored: true },
  runtime: { type: 'duration', group: 'work', stored: true },
  contentRating: { type: T, max: 16, group: 'work', stored: true },
  language: { type: 'language', group: 'work', stored: true },
  country: { type: 'country', group: 'work', stored: true },
  studio: { type: T, max: 100, group: 'work', stored: true },
  network: { type: T, max: 100, group: 'work', stored: true },
  license: { type: T, max: 200, group: 'work', stored: true },
  // people
  directors: { type: 'texts', max: 100, count: 10, group: 'people', stored: true },
  writers: { type: 'texts', max: 100, count: 10, group: 'people', stored: true },
  cast: { type: 'cast', count: 20, group: 'people', stored: true },
  artist: { type: T, max: 100, group: 'people', stored: true },
  albumArtist: { type: T, max: 100, group: 'people', stored: true },
  author: { type: T, max: 100, group: 'people', stored: true },
  narrator: { type: T, max: 100, group: 'people', stored: true },
  // series structure
  show: { type: T, max: 200, group: 'structure', stored: true },
  season: { type: 'int', min: 0, max: 9999, group: 'structure', stored: true },
  episode: { type: 'int', min: 0, max: 99999, group: 'structure', stored: true },
  episodeTitle: { type: T, max: 200, group: 'structure', stored: true },
  absoluteEpisode: { type: 'int', min: 1, max: 99999, group: 'structure', stored: true },
  album: { type: T, max: 200, group: 'structure', stored: true },
  disc: { type: 'int', min: 1, max: 999, group: 'structure', stored: true },
  track: { type: 'int', min: 1, max: 9999, group: 'structure', stored: true },
  series: { type: T, max: 200, group: 'structure', stored: true },
  seriesIndex: { type: 'number', min: 0, max: 99999, group: 'structure', stored: true },
  // artwork (pictures on the plugin's declared hosts only)
  poster: { type: 'image', group: 'artwork', stored: true },
  backdrop: { type: 'image', group: 'artwork', stored: true },
  thumb: { type: 'image', group: 'artwork', stored: true },
  // identifiers
  imdb: { type: 'imdb', group: 'ids', stored: true },
  tmdb: { type: 'int', min: 1, max: 1e10, group: 'ids', stored: true },
  tvdb: { type: 'int', min: 1, max: 1e10, group: 'ids', stored: true },
  musicbrainz: { type: 'uuid', group: 'ids', stored: true },
  isbn: { type: 'isbn', group: 'ids', stored: true },
  id: { type: T, max: 200, group: 'ids', stored: true },
  url: { type: 'page', group: 'ids', stored: true },
  // the release: facts about this one torrent
  resolution: { type: 'resolution', group: 'release', stored: true },
  source: { type: 'source', group: 'release', stored: true },
  videoCodec: { type: 'vcodec', group: 'release', stored: true },
  audioCodec: { type: 'acodec', group: 'release', stored: true },
  hdr: { type: 'hdr', group: 'release', stored: true },
  releaseGroup: { type: T, max: 40, group: 'release', stored: true },
  size: { type: 'int', min: 0, max: 1e15, group: 'release', stored: true },
  files: { type: 'files', count: 1000, group: 'release', stored: false },
  seeders: { type: 'int', min: 0, max: 1e9, group: 'release', stored: false },
  leechers: { type: 'int', min: 0, max: 1e9, group: 'release', stored: false },
  uploaded: { type: 'datetime', group: 'release', stored: true },
  infoHash: { type: 'hash', group: 'release', stored: false },
  // how to get the torrent (never stored: the library keeps the info-hash as the item's key)
  magnet: { type: 'magnet', group: 'link', stored: false },
  torrent: { type: 'torrentUrl', group: 'link', stored: false },
  // the site's own trackers: kept on a link only with the `trackers` permission, at most 4, on the
  // plugin's declared hosts (plugin-page.js reduceMagnet, the one rule for every plugin link)
  trackers: { type: 'trackers', count: 8, max: 300, group: 'link', stored: false }
}
export const FIELD_NAMES = Object.keys(FIELDS)
// text cut to at most n UTF-16 units, never between the two halves of a character (a lone half cannot be
// encoded into a link: encodeURIComponent throws)
export const cutText = (s, n) => { const t = s.slice(0, n); const c = t.charCodeAt(t.length - 1); return c >= 0xd800 && c <= 0xdbff ? t.slice(0, -1) : t }
// a plain value a site may send for text: never an object (whose conversion can throw or lie)
const plain = x => typeof x === 'string' || typeof x === 'number' || typeof x === 'boolean'
// days in a month (m 1-12)
export const daysIn = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate()
// text cut to at most n characters, at the last space (no pattern: /\s+\S*$/ is quadratic on many spaces)
const cutAtWord = (s, n) => { const t = cutText(s, n); const at = t.lastIndexOf(' '); return (at > 0 ? t.slice(0, at) : t).trimEnd() }

const clean = s => String(s).replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, ' ').replace(/\s+/g, ' ').trim()
const asText = (v, max) => {
  if (Array.isArray(v)) v = v.find(x => plain(x) && String(x).trim() !== '')
  if (!plain(v)) return undefined
  const s = clean(v)
  return s ? cutText(s, max) : undefined
}
const asNumber = v => {
  if (Array.isArray(v)) v = v[0]
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined
  if (typeof v === 'string' && /^\s*-?\d+(\.\d+)?\s*$/.test(v)) return +v
  return undefined
}
const list = v => Array.isArray(v) ? v : v == null ? [] : [v]
// Whatever a site sent is cut to this before any pattern reads it (no field keeps more than 4096
// characters, and a link longer than 2048 is refused, never shortened), so no pattern ever runs on
// a long text: some of the patterns below backtrack.
export const IN_MAX = 4096
const cut = x => typeof x === 'string' && x.length > IN_MAX ? x.slice(0, IN_MAX) : x
const capIn = v => Array.isArray(v) ? v.slice(0, 1000).map(x => x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).slice(0, 8).map(([k, y]) => [k, cut(y)])) : cut(x)) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).slice(0, 8).map(([k, y]) => [k, cut(y)])) : cut(v)
const pad = n => String(n).padStart(2, '0')

/** Seconds from "1:23:45", "95 min", "1h 35m", "PT1H35M", "14 minutes 48 seconds" or a number of seconds. */
export function parseDuration (v) {
  if (typeof v === 'number') return Number.isFinite(v) && v >= 0 ? Math.round(v) : undefined
  if (typeof v !== 'string') return undefined
  const s = v.trim().toLowerCase()
  if (!s || s.length > 64) return undefined
  let m = /^(\d{1,3}):([0-5]?\d)(?::([0-5]?\d))?(?:\.\d+)?$/.exec(s)
  if (m) return m[3] != null ? +m[1] * 3600 + +m[2] * 60 + +m[3] : +m[1] * 60 + +m[2]
  m = /^p(?:t)?(?:(\d+(?:\.\d+)?)h)?(?:(\d+(?:\.\d+)?)m)?(?:(\d+(?:\.\d+)?)s)?$/.exec(s)
  if (m && (m[1] || m[2] || m[3])) return Math.round((+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0))
  if (/^\d+(\.\d+)?$/.test(s)) return Math.round(+s)
  let total = 0
  let any = false
  const rest = s.replace(/(\d+(?:\.\d+)?)\s*(hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)\b/g, (_, n, u) => {
    any = true
    total += +n * (u[0] === 'h' ? 3600 : u[0] === 'm' ? 60 : 1)
    return ' '
  })
  return any && !/\d/.test(rest.replace(/[\s,and]+/g, '')) ? Math.round(total) : undefined
}

/** "2010", "2010-09-30", "2010-09-30T12:00:00Z", "30 Sep 2010"… -> { y, m?, d?, t? } or null. */
export function parseDateParts (v) {
  if (typeof v === 'number' && Number.isFinite(v)) {
    if (v >= 1800 && v <= 2200 && Number.isInteger(v)) return { y: v }
    return null
  }
  if (typeof v !== 'string') return null
  const s = v.trim()
  let m = /^(\d{4})(?:-(\d{2})(?:-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?)?)?)?$/.exec(s)
  if (m) {
    const y = +m[1]; const mo = m[2] ? +m[2] : undefined; const d = m[3] ? +m[3] : undefined
    if (mo != null && (mo < 1 || mo > 12)) return null
    if (d != null && (d < 1 || d > daysIn(y, mo))) return null // 2023-02-29 is no day
    let t
    if (m[4] != null) {
      const ms = Date.UTC(y, mo - 1, d, +m[4], +m[5], +(m[6] || 0)) - offsetMs(m[7])
      t = Number.isFinite(ms) ? ms : undefined
    }
    return { y, m: mo, d, t }
  }
  m = /^(\d{4})$/.exec(s)
  if (m) return { y: +m[1] }
  const ms = Date.parse(s)
  if (/[a-z]/i.test(s) && Number.isFinite(ms) && s.length <= 64) {
    const dt = new Date(ms)
    return { y: dt.getUTCFullYear(), m: dt.getUTCMonth() + 1, d: dt.getUTCDate(), t: ms }
  }
  return null
}
function offsetMs (z) {
  if (!z || z === 'Z') return 0
  const m = /^([+-])(\d{2}):?(\d{2})$/.exec(z)
  return (m[1] === '-' ? -1 : 1) * (+m[2] * 60 + +m[3]) * 60000
}

const HEX40 = /^[0-9a-f]{40}$/
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
/** A 40-hex or 32-character base32 info-hash -> lowercase hex, or undefined. */
export function normalHash (v) {
  if (typeof v !== 'string') return undefined
  const s = v.trim()
  if (HEX40.test(s.toLowerCase())) return s.toLowerCase()
  if (/^[A-Z2-7]{32}$/i.test(s)) {
    let bits = ''
    for (const c of s.toUpperCase()) bits += B32.indexOf(c).toString(2).padStart(5, '0')
    let hex = ''
    for (let i = 0; i < 160; i += 4) hex += parseInt(bits.slice(i, i + 4), 2).toString(16)
    return hex
  }
  return undefined
}

function isbn (v) {
  const s = String(Array.isArray(v) ? v[0] : v ?? '').replace(/[\s-]/g, '').toUpperCase()
  if (/^\d{13}$/.test(s)) {
    const sum = [...s].reduce((a, c, i) => a + +c * (i % 2 ? 3 : 1), 0)
    return sum % 10 === 0 ? s : undefined
  }
  if (/^\d{9}[\dX]$/.test(s)) {
    const sum = [...s].reduce((a, c, i) => a + (c === 'X' ? 10 : +c) * (10 - i), 0)
    return sum % 11 === 0 ? s : undefined
  }
  return undefined
}
// a link longer than the limit is refused, never cut: a shortened address is another address
const link = v => { const s = asText(v, 4096); return s && s.length <= 2048 ? s : undefined }
const https = v => {
  if (typeof v !== 'string') return undefined
  try { const u = new URL(v); return u.protocol === 'https:' && !u.username && !u.password && !u.port ? u.href : undefined } catch { return undefined }
}

/**
 * One field's value in its normal form, or undefined when it does not fit the field.
 * ctx.hosts: the plugin's declared hosts (pictures, page links and .torrent links must be on them);
 * ctx.allowed(url): the host check (plugin-manifest.js hostAllowed bound to the hosts).
 */
export function normalize (name, v, ctx = {}) {
  const f = own(FIELDS, name)
  if (!f || v == null) return undefined
  v = capIn(v)
  const onHosts = u => u && (!ctx.allowed || ctx.allowed(new URL(u).hostname)) ? u : undefined
  switch (f.type) {
    case 'enum': { const s = asText(v, 32)?.toLowerCase(); return f.values.includes(s) ? s : undefined }
    case T: return asText(v, f.max)
    case 'texts': {
      const out = []
      for (const x of list(v).flatMap(x => typeof x === 'string' ? x.split(';') : [x])) {
        const s = asText(x, f.max)
        if (s && !out.some(o => o.toLowerCase() === s.toLowerCase())) out.push(s)
        if (out.length >= f.count) break
      }
      return out.length ? out : undefined
    }
    case 'int': case 'number': {
      const n = asNumber(v)
      if (n == null || n < f.min || n > f.max) return undefined
      return f.type === 'int' ? (Number.isInteger(n) ? n : undefined) : Math.round(n * 1000) / 1000
    }
    case 'year': {
      const x = Array.isArray(v) ? v[0] : v
      if (!plain(x)) return undefined
      const p = typeof x === 'number' ? { y: x } : parseDateParts(String(x).trim().slice(0, 64)) || (/^\s*(\d{4})\b/.exec(String(x).slice(0, 64)) ? { y: +/^\s*(\d{4})/.exec(String(x))[1] } : null)
      return p && Number.isInteger(p.y) && p.y >= 1800 && p.y <= 2200 ? p.y : undefined
    }
    case 'date': {
      const p = parseDateParts(Array.isArray(v) ? v[0] : v)
      if (!p || p.y < 1800 || p.y > 2200) return undefined
      return p.d ? `${p.y}-${pad(p.m)}-${pad(p.d)}` : p.m ? `${p.y}-${pad(p.m)}` : String(p.y)
    }
    case 'datetime': {
      const x = Array.isArray(v) ? v[0] : v
      const p = parseDateParts(x)
      if (!p || p.y < 1970 || p.y > 2200) return undefined
      if (p.t != null) return new Date(p.t).toISOString().replace(/\.\d{3}Z$/, 'Z')
      return p.d ? `${p.y}-${pad(p.m)}-${pad(p.d)}` : undefined
    }
    case 'duration': { const n = parseDuration(Array.isArray(v) ? v[0] : v); return n != null && n > 0 && n < 1e6 ? n : undefined }
    case 'language': { const s = asText(v, 40)?.toLowerCase().replace(/[_-].*$/, ''); return own(LANGS, s) }
    case 'country': { const s = asText(v, 2)?.toUpperCase(); return s && /^[A-Z]{2}$/.test(s) && asText(v, 3).length === 2 ? s : undefined }
    case 'cast': {
      const out = []
      for (const x of list(v)) {
        const name = typeof x === 'string' ? asText(x, 100) : x && typeof x === 'object' ? asText(x.name, 100) : undefined
        if (!name) continue
        const role = x && typeof x === 'object' ? asText(x.role, 100) : undefined
        out.push(role ? { name, role } : { name })
        if (out.length >= f.count) break
      }
      return out.length ? out : undefined
    }
    case 'files': {
      const out = []
      for (const x of list(v)) {
        if (!x || typeof x !== 'object') continue
        const path = asText(x.path, 500)
        const size = asNumber(x.size)
        if (!path) continue
        out.push(size != null && size >= 0 && Number.isInteger(size) ? { path, size } : { path })
        if (out.length >= f.count) break
      }
      return out.length ? out : undefined
    }
    case 'image': case 'page': case 'torrentUrl': return onHosts(https(link(v)))
    case 'imdb': { const s = asText(v, 16); return s && /^tt\d{7,10}$/.test(s) ? s : undefined }
    case 'uuid': { const s = asText(v, 36)?.toLowerCase(); return s && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(s) ? s : undefined }
    case 'isbn': return isbn(v)
    case 'hash': return normalHash(asText(v, 64))
    case 'trackers': {
      // only the shape here (an address of the right length); which ones stay is reduceMagnet's call
      const out = []
      for (const x of list(v)) {
        const s = typeof x === 'string' ? x.trim() : ''
        if (!s || s.length > f.max || /\s/.test(s) || out.includes(s)) continue
        try { new URL(s) } catch { continue }
        out.push(s)
        if (out.length >= f.count) break
      }
      return out.length ? out : undefined
    }
    case 'magnet': { const s = asText(v, 8192); return s && /^magnet:\?/i.test(s) ? s : undefined }
    case 'resolution': {
      const s = asText(v, 20)?.toLowerCase().replace(/\s+/g, '')
      if (!s) return undefined
      if (/^(4k|uhd|2160[pi]?)$/.test(s)) return '2160p'
      if (/^(fhd|1080[pi]?)$/.test(s)) return '1080p'
      if (/^(hd|720[pi]?)$/.test(s)) return '720p'
      if (/^(sd|480[pi]?)$/.test(s)) return '480p'
      if (/^(1440|576)[pi]?$/.test(s)) return s.slice(0, s.length - (/[pi]$/.test(s) ? 1 : 0)) + 'p'
      const wh = /^(\d{3,4})x(\d{3,4})$/.exec(s)
      if (wh) { const h = +wh[2]; return RESOLUTIONS.find(r => h >= parseInt(r, 10) * 0.9) }
      return undefined
    }
    case 'source': return own(SOURCES, asText(v, 20)?.toLowerCase().replace(/[^a-z0-9]/g, ''))
    case 'vcodec': return own(VCODECS, asText(v, 20)?.toLowerCase().replace(/[^a-z0-9]/g, ''))
    case 'acodec': { const s = asText(v, 20)?.toUpperCase().replace(/[ ._]/g, '-').replace(/^DD\+$/, 'EAC3'); return ACODECS.includes(s) ? s : s === 'E-AC3' || s === 'E-AC-3' ? 'EAC3' : s === 'AC-3' ? 'AC3' : undefined }
    case 'hdr': return own(HDRS, asText(v, 20)?.toLowerCase().replace(/[\s._-]/g, ''))
  }
  return undefined
}

/** Every field of a row in its normal form. -> { fields, dropped: [names that did not fit] } */
export function normalizeFields (raw, ctx = {}) {
  const fields = {}
  const dropped = []
  if (!raw || typeof raw !== 'object') return { fields, dropped }
  for (const [k, v] of Object.entries(raw)) {
    if (v == null || v === '' || (Array.isArray(v) && !v.length)) continue
    const n = normalize(k, v, ctx)
    if (n === undefined) dropped.push(k)
    else fields[k] = n
  }
  if (!fields.infoHash && fields.magnet) {
    const m = /xt=urn:btih:([0-9a-z]+)/i.exec(fields.magnet)
    const hsh = m && normalHash(m[1])
    if (hsh) fields.infoHash = hsh
  }
  return { fields, dropped }
}

// What is given up first when a record does not fit: the longest and least needed fields.
export const DROP_ORDER = ['cast', 'collections', 'writers', 'tagline', 'backdrop', 'thumb', 'directors', 'genres', 'originalTitle', 'sortTitle', 'license', 'studio', 'network', 'releaseGroup', 'uploaded', 'url', 'id', 'poster']
const SUMMARY_STEPS = [2000, 1000, 500, 200]

/**
 * The fields the library keeps on an item, made to fit `max` characters of JSON (the annotation
 * limit, 4096, less room for its wrapper). The summary is shortened first, then fields are given up
 * in DROP_ORDER. -> { md, dropped: [names given up or shortened] }
 */
export function storedFields (fields, max = 4000) {
  const md = {}
  for (const [k, v] of Object.entries(fields || {})) if (own(FIELDS, k)?.stored && v !== undefined) md[k] = v
  const dropped = []
  const size = () => JSON.stringify(md).length
  for (const n of SUMMARY_STEPS) {
    if (size() <= max || !md.summary) break
    if (md.summary.length > n) { md.summary = cutAtWord(md.summary, n - 1) + '…'; if (!dropped.includes('summary')) dropped.push('summary') }
  }
  if (size() > max && md.summary) { delete md.summary; if (!dropped.includes('summary')) dropped.push('summary') }
  for (const k of DROP_ORDER) {
    if (size() <= max) break
    if (k in md) { delete md[k]; dropped.push(k) }
  }
  return { md, dropped }
}

/**
 * The supplied record of a library entry: the `md` in the note of the plugin that added the item
 * (ctx.by, the entry's `by`) and no other plugin's, normalised again on every read. ctx.allowed(host):
 * the adding plugin's declared hosts as they are now; without it (the plugin was removed, or the caller
 * needs no links) links and pictures are dropped and the text fields stay.
 */
export function suppliedOf (pa, ctx = {}) {
  if (!pa || typeof pa !== 'object' || typeof ctx.by !== 'string' || !Object.hasOwn(pa, ctx.by)) return null
  const md = pa[ctx.by]?.md
  if (!md || typeof md !== 'object' || Array.isArray(md)) return null
  const { fields } = normalizeFields(md, { ...ctx, allowed: ctx.allowed || (() => false) })
  for (const k of Object.keys(fields)) if (!FIELDS[k].stored) delete fields[k]
  return Object.keys(fields).length ? { pid: ctx.by, md: fields } : null
}

const feature = m => m.kind === 'video' && !m.sample && m.type !== 'extra'
/**
 * Supplied metadata over what file names said (precedence: file name < supplied < embedded tags <
 * the user's own identify, which resolve() in naming.js applies after this). ms: identifyAll()'s
 * per-file metadata; md: suppliedOf().md; files: the same files ({ p, l }), so that one film in several formats
 * counts as one. -> a new array; changed files carry `supplied: true`.
 */
export function applySupplied (ms, md, files = null) {
  if (!md || !md.kind || !Array.isArray(ms)) return ms
  const out = ms.map(m => m ? { ...m } : m)
  const mark = m => { m.supplied = true }
  const ids = keys => { const o = {}; for (const k of keys) if (md[k] != null) o[k] = md[k]; return o }
  const about = { summary: md.summary, genres: md.genres, directors: md.directors, runtime: md.runtime, released: md.released, language: md.language, license: md.license }
  for (const k of Object.keys(about)) if (about[k] == null) delete about[k]
  const vids = out.filter(m => m && feature(m))
  const one = vids.length === 1 || (vids.length > 1 && !!files && distinctVideos(files.filter((f, i) => out[i] && feature(out[i]))) === 1)
  const audio = out.filter(m => m && m.kind === 'audio' && !m.sample)
  if (md.kind === 'movie' && md.title) {
    if (one && vids.every(m => m.type !== 'episode')) for (const m of vids) {
      m.type = 'movie'
      m.title = md.title
      if (md.year) m.year = md.year
      m.ids = { ...(m.ids || {}), ...ids(['imdb', 'tmdb']) }
      if (!Object.keys(m.ids).length) delete m.ids
      if (Object.keys(about).length) m.about = about
      m.label = m.year ? `${m.title} (${m.year})` : m.title
      mark(m)
    }
  } else if ((md.kind === 'show' || md.kind === 'season') && (md.show || md.title)) {
    for (const m of vids) {
      if (m.type !== 'episode') continue
      m.show = md.show || md.title
      m.title = m.show
      if (md.year) m.showYear = md.year
      m.ids = { ...(m.ids || {}), ...ids(['tvdb', 'tmdb', 'imdb']) }
      if (!Object.keys(m.ids).length) delete m.ids
      mark(m)
    }
  } else if (md.kind === 'episode' && (md.show || md.title) && md.season != null && md.episode != null && one) for (const m of vids) {
    Object.assign(m, { type: 'episode', show: md.show || md.title, title: md.show || md.title, season: md.season, episode: md.episode })
    if (md.episodeTitle) m.epTitle = md.episodeTitle
    if (md.absoluteEpisode) m.abs = md.absoluteEpisode
    delete m.year
    m.label = `${m.show} · S${pad(m.season)}E${pad(m.episode)}`
    mark(m)
  } else if ((md.kind === 'album' || md.kind === 'audiobook') && audio.length) {
    const album = md.album || md.title
    const who = md.kind === 'audiobook' ? md.author || md.artist : md.albumArtist || md.artist // books.js makes them chapters
    for (const m of audio) {
      if (album) m.album = album
      if (who) { m.albumArtist = who; if (!m.artist) m.artist = who }
      if (md.year) m.year = md.year
      if (md.kind === 'audiobook') { m.genre = 'Audiobook'; if (Object.keys(about).length) m.about = about }
      else if (md.genres) m.genre = md.genres[0]
      mark(m)
    }
  } else if (md.kind === 'track' && audio.length === 1 && md.title) {
    const m = audio[0]
    m.title = md.title
    if (md.artist) m.artist = md.artist
    if (md.album) m.album = md.album
    if (md.year) m.year = md.year
    m.label = (m.track ? pad(m.track) + ' · ' : '') + m.title
    mark(m)
  }
  return out
}
