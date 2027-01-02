// Infer as much as we can about a file from its path alone (scene-style names,
// "Artist/Album/01 - Title.mp3" layouts, etc). Embedded tags (tags.js) and the
// media element (duration / dimensions) refine this later.

const EXT = {
  video: 'mp4 m4v webm mkv mov avi ogv ts m2ts wmv flv mpg mpeg 3gp',
  // ape wv tta mpc tak: lossless and music-only formats no browser decodes; the dock converts them (dockaudio.js).
  // Not ac3/dts: beside a film those are its other soundtracks, not music.
  audio: 'mp3 flac wav ogg oga opus m4a m4b aac wma aiff aif alac mka weba ape wv tta mpc tak',
  image: 'jpg jpeg png gif webp avif bmp svg',
  subtitle: 'srt vtt ass ssa sub',
  text: 'txt nfo md log cue',
  ebook: 'epub mobi azw3 azw fb2 cbz' // only epub is read (reading.js says so for the others); pdf is none of Mote's
}
const KIND_BY_EXT = {}
for (const [k, v] of Object.entries(EXT)) for (const e of v.split(' ')) KIND_BY_EXT[e] = k

export const extOf = p => (p.match(/\.([a-z0-9]{1,5})$/i) || ['', ''])[1].toLowerCase()
export const kindOf = p => KIND_BY_EXT[extOf(p)] || 'other'

/*
 * Encodings: one film in several formats side by side, as the Internet Archive's torrents have it ("film.mpeg",
 * "film.mp4", "film.ogv", "film_512kb.mp4", "film.ia.mp4"). The same folder and the same name but for the format
 * is all that counts: two films, a film and its trailer, or two episodes never share a name. identifyAll (naming.js)
 * decides which of these groups hold and marks their files with `m.enc`; everything else reads that mark.
 */
const ENC_SUFFIX = /(?:_\d{2,4}kb|\.ia)(?=\.[a-z0-9]{1,5}$)/i
/** What tells one format from another: ".mpeg", "_512kb.mp4". */
export const formatOf = p => (String(p).match(/(?:_\d{2,4}kb|\.ia)?\.[a-z0-9]{1,5}$/i) || [''])[0].toLowerCase()
/** A path without the mark of a smaller encoding: "film_512kb.mp4" -> "film.mp4". */
export const bareEncoding = p => String(p).replace(ENC_SUFFIX, '')
// Below this size a file with a bigger one's name must hold a fair share of it, or it is a sample of it
const ENC_SMALL = 50 * 1024 * 1024
const ENC_SHARE = 1 / 20
/**
 * The videos ({ p, l }) that are encodings of one another: index in the list -> the indexes of its group, itself
 * included. A video that stands alone is not in the map, nor are "Tape.mp4" and "tape.mp4": two files of one format.
 */
export function encodings (files) {
  const by = new Map()
  files.forEach((f, i) => {
    if (typeof f?.p !== 'string' || kindOf(f.p) !== 'video') return
    const k = bareEncoding(f.p).replace(/\.[a-z0-9]{1,5}$/i, '').toLowerCase()
    if (!by.has(k)) by.set(k, [])
    by.get(k).push(i)
  })
  const out = new Map()
  for (const all of by.values()) {
    if (all.length < 2) continue
    const top = Math.max(...all.map(i => files[i].l || 0))
    const group = all.filter(i => (files[i].l || 0) >= Math.min(ENC_SMALL, top * ENC_SHARE))
    if (group.length > 1 && new Set(group.map(i => formatOf(files[i].p))).size === group.length) for (const i of group) out.set(i, group)
  }
  return out
}
// Formats no current desktop browser plays (Chrome dropped Theora too). Not mkv and mov: many play, and the
// bigger file is the better picture.
const NEVER_PLAYS = new Set(['mpg', 'mpeg', 'avi', 'wmv', 'flv', 'ts', 'm2ts', 'ogv', '3gp'])
/** Order for encodings of one film ({ p, l }): what a browser can play first, then the biggest. */
export const encodingOrder = (a, b) => NEVER_PLAYS.has(extOf(a.p)) - NEVER_PLAYS.has(extOf(b.p)) || (b.l || 0) - (a.l || 0)

export const RX = {
  // S02E05, S02E05-06, S02E05E06E07: group 3 is the whole chain after the first episode (lastEpisode)
  se: /\bS(\d{1,2})[ ._-]?E(\d{1,3})((?:-?E\d{1,3}|-\d{1,3})*)\b/i,
  nx: /\b(\d{1,2})x(\d{2,3})\b/i,
  year: /(?:^|[\s([._-])((?:19|20)\d{2})(?=$|[\s)\]._-])/,
  res: /\b(2160p|1440p|1080p|720p|576p|480p|4k|uhd)\b/i,
  src: /\b(blu-?ray|bdrip|brrip|web-?dl|web-?rip|hdtv|dvdrip|hdrip|remux|hdcam|camrip|telesync|amzn|nf|dsnp|hmax)\b/i,
  vc: /\b(x264|x265|h\.?264|h\.?265|hevc|av1|xvid|divx|vp9|10bit)\b/i,
  ac: /\b(aac(?:2\.0)?|ac3|eac3|dd5\.?1|dts(?:-hd)?(?:-ma)?|flac|truehd|atmos|opus)\b/i,
  hdr: /\b(hdr10\+?|hdr|dolby[ .]?vision)\b/i
}
const SRC = { webdl: 'WEB-DL', webrip: 'WEBRip', bluray: 'BluRay', bdrip: 'BDRip', brrip: 'BRRip', hdtv: 'HDTV', dvdrip: 'DVDRip', hdrip: 'HDRip', remux: 'Remux', hdcam: 'CAM', camrip: 'CAM', telesync: 'TS', amzn: 'Amazon', nf: 'Netflix', dsnp: 'Disney+', hmax: 'Max' }
const SERVICES = new Set(['amzn', 'nf', 'dsnp', 'hmax'])
/** The last episode of a chain "E06E07" / "-07" (RX.se group 3), or undefined. */
export const lastEpisode = chain => { const ns = String(chain || '').match(/\d{1,3}/g); return ns ? +ns[ns.length - 1] : undefined }
export const clean = s => s.replace(/[._]+/g, ' ').replace(/\s+/g, ' ').replace(/^[\s\-–]+|[\s\-–]+$/g, '').trim()
// Words a title keeps in small letters unless they open or close it, or follow a colon or a dash. Not "out", "up"
// or "off": as often the end of a phrase ("Drift Out", "Grown Up") as a preposition.
export const SMALL_WORDS = new Set(('a an the and but or nor for so yet as at by in of on to per via vs v ' +
  'from into onto over upon with than till').split(' '))
/**
 * Title case for names typed in small letters: "echoes of tessaly" -> "Echoes of Tessaly". Word by word: a word
 * someone already gave a capital ("Extended", "iPhone", "NCOP") stays as it is, a word in small letters is
 * capitalised unless it is a small word inside the name. A number does not count as the first or last word
 * ("2001 A Quiet Orbit", "Drift Out 2"). Unicode-aware, so "amélie" is not "AméLie"; "kessler's" is "Kessler's".
 */
export function title (s) {
  const words = [...s.matchAll(/[\p{L}\p{N}'’]+/gu)]
  const named = words.map((w, i) => /\p{L}/u.test(w[0]) ? i : -1).filter(i => i >= 0)
  const first = named[0]; const last = named[named.length - 1]
  let out = ''; let at = 0
  words.forEach((w, i) => {
    const gap = s.slice(at, w.index)
    const word = w[0]
    // a fresh start: the first word, the last, and the one after "Name: " or "Name - "
    const edge = i <= first || i >= last || /:|\s[-–—]\s|[–—]/.test(gap)
    const keep = /\p{Lu}/u.test(word) || (!edge && SMALL_WORDS.has(word))
    out += gap + (keep ? word : word.replace(/^\p{L}/u, c => c.toUpperCase()))
    at = w.index + word.length
  })
  return out + s.slice(at)
}
const stripBrackets = s => s.replace(/^\s*[[(][^\])]*[\])]\s*/, '').replace(/\s*[[(][^\])]*[\])]\s*$/g, '')

export function parseFile (path, length = 0) {
  const parts = path.split('/')
  const fname = parts.pop()
  const ext = extOf(fname)
  const kind = KIND_BY_EXT[ext] || 'other'
  const base = fname.replace(/\.[a-z0-9]{1,5}$/i, '')
  const m = { kind, ext, size: length }
  if (kind === 'video') parseVideo(m, base, parts)
  else if (kind === 'audio') parseAudio(m, base, parts)
  else m.title = clean(base)
  m.label = labelOf(m)
  return m
}

function parseVideo (m, base, folders) {
  let b = base.replace(/^\s*\[[^\]]*\]\s*/, '') // leading [Group]
  const g = b.match(/-([A-Za-z0-9]{2,12})$/)
  if (g && !/^(\d{1,4}|\d+p|x26[45]|hevc|aac|dl|rip|e\d{1,3})$/i.test(g[1])) { m.group = g[1]; b = b.slice(0, g.index) }
  const norm = b.replace(/[._]+/g, ' ')
  let cut = norm.length
  const mark = (rx, fn) => {
    const r = norm.match(rx)
    if (r) { fn(r); const at = rx === RX.year ? r.index : r.index; if (at < cut && at > 0) cut = at }
    return r
  }
  let ep = mark(RX.se, r => { m.season = +r[1]; m.episode = +r[2]; const end = lastEpisode(r[3]); if (end > m.episode) m.episodeEnd = end })
  if (!ep) mark(RX.nx, r => { m.season = +r[1]; m.episode = +r[2] })
  // last plausible year wins ("2001 A Space Odyssey 1968")
  const ys = [...norm.matchAll(new RegExp(RX.year.source, 'g'))].filter(y => y.index > 0 || norm.slice(y[1].length).trim())
  const yl = ys[ys.length - 1]
  if (yl) { m.year = +yl[1]; const at = yl.index; if (at > 0 && at < cut) cut = at }
  mark(RX.res, r => { m.resolution = /4k|uhd/i.test(r[1]) ? '2160p' : r[1].toLowerCase() })
  // A streaming-service tag (AMZN, NF...) must not shadow the real source (WEBRip, BluRay...)
  const srcs = [...norm.matchAll(new RegExp(RX.src.source, 'gi'))]
  const srcKey = r => r[1].replace(/-/g, '').toLowerCase()
  const real = srcs.find(r => !SERVICES.has(srcKey(r))) || srcs[0]
  if (real) { m.source = SRC[srcKey(real)] || real[1]; if (real.index > 0 && real.index < cut) cut = real.index }
  mark(RX.vc, r => { m.vcodec = r[1].toLowerCase().replace('h.', 'h').replace('h264', 'x264').replace('h265', 'x265') })
  mark(RX.ac, r => { m.acodec = r[1].toUpperCase() })
  mark(RX.hdr, r => { m.hdr = r[1].toUpperCase() })
  // a cut inside brackets ("Show - NCOP [1080p]") leaves an opening one behind
  let t = clean(stripBrackets(norm.slice(0, cut).replace(/\s*[[({][^\])}]*$/, '')))
  if (RX.res.test(t) && t.length <= 5) t = '' // a bare "1080p.mkv" has no title of its own
  if (!t || t.length < 2) {
    // fall back to nearest folder that is not just "Season 1"
    const f = [...folders].reverse().find(x => !/^(season|series|s)\s*\d+$/i.test(x) && x.length > 1)
    t = f ? clean(f.replace(/[\s([._-]*(?:19|20)\d{2}[)\]]?\s*$/, '')) : clean(base)
  }
  // In a folder structure like Show/Season 1/ep.mkv, the show lives in the folder
  if (m.season != null && (/^\s*(e|ep|episode)?\s*\d+\s*$/i.test(t) || /^S\d{1,2}[ ._-]?E\d{1,3}/i.test(t) || t.length < 2)) {
    const f = folders.find(x => !/^(season|series)\s*\d+$/i.test(x))
    if (f) t = clean(f)
  }
  m.title = title(t)
  if (m.season != null) m.show = m.title
}

function parseAudio (m, base, folders) {
  const dirs = folders.filter(f => !/^(cd|disc|disk)\s*\d+$/i.test(f))
  const disc = folders.map(f => f.match(/^(?:cd|disc|disk)\s*(\d+)$/i)).find(Boolean)
  if (disc) m.disc = +disc[1]
  let name = clean(base)
  const tr = name.match(/^(\d{1,3})(?:\/\d+)?\s*[-.)\]]?\s+(.+)$/)
  if (tr) { m.track = +tr[1]; name = tr[2] }
  // album / artist from folders
  const albumDir = dirs[dirs.length - 1]
  const artistDir = dirs.length > 1 ? dirs[dirs.length - 2] : null
  const albumRaw = albumDir && clean(albumDir)
  if (albumRaw) {
    const y = albumRaw.match(RX.year)
    if (y) m.year = +y[1]
    let a = albumRaw.replace(/[[(][^\])]*[\])]/g, ' ').replace(/\s+/g, ' ').trim()
    const dash = a.match(/^(.+?)\s+-\s+(.+)$/) // "Artist - Album"
    if (dash && !artistDir) { m.artist = dash[1]; a = dash[2] }
    m.album = a
  }
  if (artistDir) m.artist = clean(artistDir)
  const dash = name.match(/^(.+?)\s+-\s+(.+)$/)
  if (dash) { if (!m.artist) m.artist = dash[1]; name = dash[2] }
  m.title = name
}

function labelOf (m) {
  if (m.kind === 'video') {
    if (m.season != null) return `${m.show || m.title} · S${String(m.season).padStart(2, '0')}E${String(m.episode).padStart(2, '0')}`
    return m.year ? `${m.title} (${m.year})` : m.title
  }
  if (m.kind === 'audio') {
    return (m.track ? String(m.track).padStart(2, '0') + ' · ' : '') + m.title
  }
  return m.title
}

export const SAMPLE_MAX_BYTES = 50 * 1024 * 1024
// Videos that are not samples or extras, a film's parts and its encodings counted once
function features (files) {
  const vids = files.filter(f => f.m.kind === 'video' && !f.m.sample && f.m.type !== 'extra')
  return new Set(vids.map((f, i) => f.m.stack || (f.m.enc != null ? 'enc' + f.m.enc : i))).size
}

// Describe the whole torrent from its files. extra: counts by kind of files not in `files` (the
// library index keeps only media files; it counts the rest). texts: the books to read (texts.js) when `files` is
// without them: a torrent with nothing to watch or hear is what they are.
export function classifyTorrent (files, extra = null, texts = files.filter(f => f.m.type === 'ebook')) {
  // a sample is counted apart: it is neither a second video nor an episode, whether the full list
  // is here or only the index's media files and counts are
  const c = { video: 0, audio: 0, image: 0, other: 0, subtitle: 0, text: 0, sample: 0 }
  let size = 0
  for (const f of files) { const k = f.m.sample ? 'sample' : f.m.kind; c[k] = (c[k] || 0) + 1; size += f.l }
  for (const [k, n] of Object.entries(extra || {})) if (Number.isInteger(n) && n > 0) c[k] = (c[k] || 0) + n
  const media = c.video + c.audio
  // a tiny format beside a bigger one of the same film is no second video that outnumbers the songs, unless the user said it is a film
  const small = files.filter(f => f.m.enc != null && f.m.type === 'movie' && !f.m.override && !f.m.part && f.l < SAMPLE_MAX_BYTES && files.some(g => g.m.enc === f.m.enc && g.l > f.l)).length
  let kind = 'other'
  let detail = ''
  if (c.video && c.video - small >= c.audio) {
    const eps = files.filter(f => f.m.kind === 'video' && !f.m.sample && f.m.season != null && f.m.type !== 'extra')
    // one episode in two qualities is still one episode, not a series and not a film; S01E01 of two shows is two
    const showOf = m => String(m.show || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
    const distinct = new Set(eps.map(f => showOf(f.m) + '|' + (f.m.date || f.m.season + '~' + f.m.episode))).size
    if (distinct > 1) { kind = 'series'; const s = new Set(eps.map(f => f.m.season)); detail = `${s.size} season${s.size > 1 ? 's' : ''} · ${distinct} episodes` } else if (distinct === 1) { kind = 'episode'; detail = eps.length > 1 ? `${eps.length} versions` : '' } else if (c.video === 1 || features(files) === 1) { kind = 'movie' } else { kind = 'video'; detail = `${c.video} videos` }
  } else if (c.audio) {
    const audio = files.filter(f => f.m.kind === 'audio' && !f.m.sample)
    const chapters = audio.filter(f => f.m.type === 'chapter')
    if (chapters.length * 2 > audio.length) {
      // formats of one book side by side are one book: count its longest recording (books.js, unit)
      const books = new Map()
      for (const { m } of chapters) { const k = m.bookId || m.unit; if (!books.has(k)) books.set(k, new Map()); books.get(k).set(m.unit, (books.get(k).get(m.unit) || 0) + 1) }
      const n = Math.max(...[...books.values()].flatMap(u => [...u.values()]))
      return { kind: 'audiobook', detail: books.size > 1 ? `${books.size} books` : n > 1 ? `${n} chapters` : '', media, counts: c, size }
    }
    const albums = new Set(audio.map(f => f.m.album || ''))
    kind = albums.size === 1 && c.audio > 1 ? 'album' : (c.audio === 1 ? 'track' : 'music')
    detail = `${c.audio} track${c.audio > 1 ? 's' : ''}`
  } else if (texts.length) {
    const n = new Set(texts.map(f => f.m.bookId)).size
    kind = 'ebook'; detail = n > 1 ? `${n} books` : ''
  } else if (c.image) { kind = 'images'; detail = `${c.image} images` }
  return { kind, detail, media, counts: c, size }
}
