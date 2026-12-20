// Plex-style naming rules on top of infer.parseFile(). Pure: paths and sizes in, metadata out.
//
// identify() looks at one path on its own. identifyAll() adds the rules that need the rest of the
// torrent: absolute (anime) numbering confirmed by siblings, samples, which movie or show an
// extras folder belongs to, 3-digit disc+track numbers, and a show name taken from the torrent.
// resolve() merges what playback and tags taught (the stored `x`) and a manual override on top.
//
// Rules marked "Plex" follow support.plex.tv naming; the rest are for real-world scene and torrent
// names. Each rule is a named constant or a single regex so a correction is a one-line change.
import { parseFile, kindOf, RX, clean, title as titleCase } from './infer.js'
import { TAG_KEYS } from './tags.js'

export const MOVIE_MIN_BYTES = 500 * 1024 * 1024 // an undated video this large is probably a film
export const MOVIE_MIN_SECONDS = 40 * 60 // likewise for running time, once playback has told us
// Audio codecs browsers cannot decode, as release names spell them: AC3, E-AC3 / DD+ / DDP5.1, DTS,
// TrueHD, Atmos. Only a hint, used where the browser cannot tell us whether audio decoded.
// Digits follow the letters directly in names like "DDP5.1" and "DD5.1", so a letter (not \b) ends the word:
// "Atmosphere" and "Addams" must not match.
const UNDECODABLE_AUDIO = /(^|[^a-z0-9])(e-?ac-?3|ac-?3|dd[p+]?|dts(-?hd|-?x)?|truehd|atmos)(?![a-z])/i
const DECODABLE_AUDIO = /(^|[^a-z0-9])(aac|he-?aac|opus|flac|mp3|vorbis|l?pcm)(?![a-z])/i
/** The file name decides. Only when it names no audio codec at all do the folders above it get a say (release packs). */
export function hintsUndecodableAudio (path) {
  const parts = String(path || '').split('/')
  const name = parts.pop()
  if (UNDECODABLE_AUDIO.test(name)) return true
  if (DECODABLE_AUDIO.test(name)) return false
  return parts.some(p => UNDECODABLE_AUDIO.test(p))
}
export const SAMPLE_MAX_BYTES = 50 * 1024 * 1024
export const ART_MAX_BYTES = 3 * 1024 * 1024

// Plex: inline "-trailer" suffixes and extras folders. Extras/Bonus/Special Features are not Plex
// names but are common in torrents.
export const EXTRA_SUFFIXES = ['behindthescenes', 'deleted', 'featurette', 'interview', 'scene', 'short', 'trailer', 'other']
export const EXTRA_FOLDERS = {
  'behind the scenes': 'behindthescenes',
  'deleted scenes': 'deleted',
  featurettes: 'featurette',
  interviews: 'interview',
  scenes: 'scene',
  shorts: 'short',
  trailers: 'trailer',
  other: 'other',
  extras: 'other',
  bonus: 'other',
  'special features': 'other'
}
const LEARNED = [...TAG_KEYS, 'dur', 'w', 'h', 'resolution']
const OV_TYPES = ['movie', 'episode', 'extra', 'track', 'chapter', 'other'] // chapter: books.js says of which book

const ID_RX = /\s*[{[](tmdb|tvdb|imdb)(?:id)?-((?:tt)?\d+)[}\]]/gi
const EDITION_RX = /\s*\{edition-([^}]+)\}/gi
const SUFFIX_RX = new RegExp(`(\\S)-(${EXTRA_SUFFIXES.join('|')})$`, 'i')
const SAMPLE_RX = /(?:^|[\W_])sample(?:[\W_]|$)/i
// Split parts: "- pt1", ".CD1", "part2" glued to its number. A bare " Part 2" is left alone: it is
// usually part of the title ("Deathly Hallows Part 2").
const PART_RX = [
  /[ ._]*-[ ._]*(?:cd|disc|disk|dvd|part|pt)[ ._]?([1-8])$/i,
  /(?:^|[ ._])(?:cd|disc|disk|dvd|part|pt)([1-8])$/i,
  /[ ._](?:cd|disc|disk|dvd|pt)[ ._]([1-8])$/i
]
const SEASON_DIR = /^(?:season|series|s)[ ._-]*(\d{1,3})$/i
const SPECIALS_DIR = /^specials?$/i
const DATE_YMD = /(?:^|[\s(-])((?:19|20)\d{2})[\s.-](0[1-9]|1[0-2])[\s.-](0[1-9]|[12]\d|3[01])(?=$|[\s)-])/
const DATE_DMY = /(?:^|[\s(-])(0[1-9]|[12]\d|3[01])[\s.-](0[1-9]|1[0-2])[\s.-]((?:19|20)\d{2})(?=$|[\s)-])/
const EDITIONS = [
  [/\bextended(?:[ .]cut|[ .]edition)?\b/i, 'Extended'],
  [/\bunrated\b/i, 'Unrated'],
  [/\b(?:director'?s[ .]cut|dc)\b/i, 'Director\'s Cut'],
  [/\btheatrical(?:[ .]cut)?\b/i, 'Theatrical'],
  [/\bfinal[ .]cut\b/i, 'Final Cut'],
  [/\bremastered\b/i, 'Remastered'],
  [/\bimax\b/i, 'IMAX']
]
const VA_RX = /^(?:various(?: artists)?|va|v\.a\.?)$/i
const TECH = [RX.res, RX.src, RX.vc, RX.ac, RX.hdr]
const SUB_EXT = new Set(['srt', 'vtt', 'ass', 'ssa', 'smi', 'sub'])
const SUB_LOADABLE = new Set(['srt', 'vtt'])
// ISO 639-2 codes seen in subtitle names. Two-letter codes are accepted as they are.
const LANG3 = new Set('ara bul chi zho cze ces dan dut nld eng est fin fre fra ger deu gre ell heb hin hrv hun ind ita jpn kor lav lit may msa nor per fas pol por rum ron rus slo slk slv spa srp swe tha tur ukr vie'.split(' '))
const ART_NAMES = ['poster', 'folder', 'cover', 'front', 'album', 'movie', 'show']
const ART_RX = /^(poster|folder|cover|front|album|movie|show|season\s?\d{1,2}|season-specials)$/i
// Pictures music and book rips carry that are not the cover: a lone one must not stand in for it
// (it would also hide the cover embedded in every file, which is read after sidecars).
const NOT_COVER_RX = /spectr|\bspek\b|screen[\s_-]?shot|^(?:back|inlay|tray|matrix|label|booklet|tracklist|log|cd\s?\d*|dis[ck]\s?\d*)$/i

// "Amélie" -> "amelie", "千と千尋" -> "千と千尋", "Tom & Jerry" -> "tom-and-jerry"
export function slug (s) {
  return String(s ?? '').normalize('NFKD')
    .replace(/(\p{Script=Latin})\p{M}+/gu, '$1') // drop accents on Latin letters only; kana marks stay
    .normalize('NFC').toLowerCase().replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '')
}
export const sortTitle = s => String(s ?? '').trim().replace(/^(?:the|a|an)\s+/i, '').toLowerCase()

const pad = n => String(n).padStart(2, '0')
const stripExt = f => f.replace(/\.[a-z0-9]{1,5}$/i, '')
const folderKey = f => f.toLowerCase().replace(/[._]+/g, ' ').replace(/\s+/g, ' ').trim()
const dirOf = p => p.slice(0, Math.max(0, p.lastIndexOf('/')))
const baseOf = p => p.slice(p.lastIndexOf('/') + 1)
const cutAtTech = s => { let cut = s.length; for (const rx of TECH) { const r = s.match(rx); if (r && r.index < cut) cut = r.index } return s.slice(0, cut) }
const tidy = s => clean(s).replace(/^[\s\-–:]+|[\s\-–:]+$/g, '')
const bad = s => !s || /^\s*(?:e|ep|episode)?\s*\d{1,3}\s*$/i.test(s) || /^S\d{1,2}[ ._-]?E\d{1,3}/i.test(s) || SEASON_DIR.test(s)

/* ------------------------------------------------------------------ identify */

export function identify (path, length = 0) {
  const ids = {}
  let edition
  const p = String(path)
    .replace(ID_RX, (_, k, v) => { ids[k.toLowerCase()] = v; return '' })
    .replace(EDITION_RX, (_, v) => { edition = v.trim(); return '' })
  const dirs = p.split('/')
  const fname = dirs.pop()
  const kind = kindOf(fname)
  let m
  if (kind === 'video') m = video(dirs, fname, length, edition)
  else if (kind === 'audio') m = audio(p, dirs, fname, length)
  else { m = parseFile(p, length); m.type = 'other' }
  if (Object.keys(ids).length) m.ids = ids
  return m
}

function video (dirs, fname, length, edition) {
  const ext = fname.slice(fname.lastIndexOf('.') + 1)
  let b = stripExt(fname)
  let extra, owner, part, stack
  const sx = b.match(SUFFIX_RX)
  if (sx) { extra = sx[2].toLowerCase(); b = b.slice(0, sx.index + 1) }
  let xi = -1
  for (let i = dirs.length - 1; i >= 0 && xi < 0; i--) if (EXTRA_FOLDERS[folderKey(dirs[i])]) xi = i
  if (xi >= 0) { extra = extra || EXTRA_FOLDERS[folderKey(dirs[xi])]; owner = dirs.slice(0, xi).join('/') } else if (sx) owner = dirs.join('/')
  for (const rx of PART_RX) {
    const r = b.match(rx)
    if (r) { part = +r[1]; b = b.slice(0, r.index); stack = dirs.concat(b).join('/'); break }
  }
  const sample = SAMPLE_RX.test(b) || dirs.some(d => SAMPLE_RX.test(d))

  const m = parseFile(dirs.concat(b + '.' + ext).join('/'), length)
  if (m.group) b = b.slice(0, b.length - m.group.length - 1)
  const norm = b.replace(/^\s*\[[^\]]*\]\s*/, '').replace(/[._]+/g, ' ')
  if (edition) m.edition = edition
  if (part) { m.part = part; m.stack = stack }

  const ep = norm.match(RX.se) || (m.season != null && norm.match(RX.nx))
  if (ep) episodeFromToken(m, norm, ep, dirs)
  else {
    const date = norm.match(DATE_YMD) || norm.match(DATE_DMY)
    if (date) dateEpisode(m, norm, date, dirs)
    else seasonFolderEpisode(m, norm, dirs)
  }

  if (sample) { m.sample = true; m.type = 'other' } else if (extra) {
    m.type = 'extra'; m.extra = extra; m.owner = owner; m.extraTitle = tidy(b) || m.title
    m.label = m.extraTitle
  } else if (m.season != null) m.type = 'episode'
  else if (m.year || length >= MOVIE_MIN_BYTES) m.type = 'movie'
  else m.type = 'other'

  if (m.type === 'movie') {
    if (!m.edition && m.year) {
      const after = norm.slice(norm.lastIndexOf(String(m.year)) + 4)
      const hit = EDITIONS.find(([rx]) => rx.test(after))
      if (hit) m.edition = hit[1]
    }
    const v = b.match(/\)\s*-\s*(.+)$/)
    if (v) m.version = tidy(v[1])
  }
  if (m.type === 'episode') m.label = episodeLabel(m)
  return m
}

// SxxExx / NxNN: parseFile found the numbers; add the show year and the episode title.
function episodeFromToken (m, norm, ep, dirs) {
  const before = norm.slice(0, ep.index)
  const showDir = dirs.find(d => !SEASON_DIR.test(d) && !SPECIALS_DIR.test(d) && !EXTRA_FOLDERS[folderKey(d)])
  // the show is what comes before the token, minus a trailing year; a name that is only a year
  // ("1923") is a title, not a year
  const ys = [...before.matchAll(/(?:^|[\s(])((?:19|20)\d{2})\)?(?=\s|$)/g)].filter(y => y.index > 0)
  const ly = ys[ys.length - 1]
  let year = ly ? +ly[1] : undefined
  if (!year && showDir) year = yearIn(clean(showDir))
  delete m.year
  if (year) { m.showYear = year; m.year = year }
  const named = tidy(ly ? before.slice(0, ly.index) : before)
  const fromDir = showDir && tidy(showDir.replace(/\s*\(\d{4}\)\s*$/, ''))
  const show = !bad(named) ? named : !bad(fromDir) ? fromDir : ''
  if (show) { m.show = titleCase(show); m.title = m.show } else delete m.show
  const t = tidy(cutAtTech(norm.slice(ep.index + ep[0].length)))
  if (t) m.epTitle = t
}

// A show folder's year: "Doctor Who (2005)". Only in parentheses, so "1923" stays a name.
function yearIn (s) {
  const ys = [...s.matchAll(/\(((?:19|20)\d{2})\)/g)]
  return ys.length ? +ys[ys.length - 1][1] : undefined
}

// Plex: "Show - 2011-11-15 - Title" (or 15-11-2011). Season is the year, as Plex pivots by year.
function dateEpisode (m, norm, d, dirs) {
  const [y, mo, da] = d[1].length === 4 ? [d[1], d[2], d[3]] : [d[3], d[2], d[1]]
  m.date = `${y}-${mo}-${da}`
  m.season = +y
  delete m.episode
  delete m.year
  let show = tidy(norm.slice(0, d.index))
  if (bad(show)) { const f = dirs.find(x => !SEASON_DIR.test(x)); show = f ? tidy(f) : '' }
  if (show) { m.show = titleCase(show); m.title = m.show } else delete m.show
  const t = tidy(cutAtTech(norm.slice(d.index + d[0].length)))
  if (t) m.epTitle = t
}

// "Great Show/Season 1/05 - Pilot.mkv": the season is the folder, the episode the leading number.
function seasonFolderEpisode (m, norm, dirs) {
  let si = -1
  for (let i = dirs.length - 1; i >= 0 && si < 0; i--) if (SEASON_DIR.test(dirs[i]) || SPECIALS_DIR.test(dirs[i])) si = i
  if (si < 0) return
  const e = norm.match(/(?:^|\s)(?:e|ep|episode)\s?(\d{1,3})(?!\d)/i) || norm.match(/^\s*(\d{1,3})(?=$|\s)/)
  if (!e) return
  const sd = dirs[si].match(SEASON_DIR)
  m.season = sd ? +sd[1] : 0
  m.episode = +e[1]
  delete m.year
  const showDir = dirs.slice(0, si).reverse().find(d => !EXTRA_FOLDERS[folderKey(d)])
  if (showDir) {
    const year = yearIn(clean(showDir))
    if (year) { m.showYear = year; m.year = year }
    m.show = titleCase(tidy(showDir.replace(/\s*\(\d{4}\)\s*$/, '')))
    m.title = m.show
  } else delete m.show
  const t = tidy(cutAtTech(norm.slice(e.index + e[0].length)))
  if (t) m.epTitle = t
}

function episodeLabel (m) {
  const who = m.show || 'Unknown show'
  if (m.date) return `${who} · ${m.date}`
  if (m.abs != null) return `${who} · ${m.abs}`
  return `${who} · S${pad(m.season)}E${pad(m.episode)}` + (m.episodeEnd ? `-E${pad(m.episodeEnd)}` : '')
}

function audio (p, dirs, fname, length) {
  const m = parseFile(p, length)
  m.type = 'track'
  const ds = dirs.filter(f => !/^(?:cd|disc|disk)\s*\d+$/i.test(f))
  const albumDir = ds[ds.length - 1]
  let folderArtist = ds.length > 1 ? clean(ds[ds.length - 2]) : null
  if (!folderArtist && albumDir) {
    const d = clean(albumDir).replace(/[[(][^\])]*[\])]/g, ' ').replace(/\s+/g, ' ').trim().match(/^(.+?)\s+-\s+(.+)$/)
    if (d) folderArtist = d[1]
  }
  const name = clean(stripExt(fname)).replace(/^\d{1,3}(?:\/\d+)?\s*[-.)\]]?\s+(?=.)/, '')
  const dash = name.match(/^(.+?)\s+-\s+(.+)$/)
  if (folderArtist && VA_RX.test(folderArtist)) {
    m.comp = true
    m.albumArtist = 'Various Artists'
    if (dash) { m.artist = dash[1]; m.title = dash[2] } else { delete m.artist; m.title = name }
  } else if (folderArtist) {
    m.albumArtist = folderArtist
    m.artist = folderArtist
    // "01 - Artist - Title" repeats the folder artist; any other dash belongs to the title
    m.title = dash && slug(dash[1]) === slug(folderArtist) ? dash[2] : name
  }
  if (!m.album) m.album = '[Singles]'
  m.label = (m.track ? pad(m.track) + ' · ' : '') + m.title
  return m
}

/* --------------------------------------------------------------- identifyAll */

const ABS_RX = /^(.+?)(?:\s+-\s+|\s+(?:ep?|#)\s?)(\d{1,4})(?:v\d)?$/i
function absParts (path) {
  let b = stripExt(baseOf(path)).replace(/\[[^\]]*\]/g, ' ').replace(/\([^)]*\)/g, ' ').replace(/[._]+/g, ' ')
  b = cutAtTech(b).replace(/\s+/g, ' ').trim()
  const r = b.match(ABS_RX)
  if (!r || /^(?:19|20)\d{2}$/.test(r[2])) return null // a year, not an episode ("Blade Runner - 2049")
  return { show: tidy(r[1]), n: +r[2] }
}

export function identifyAll (files, torrentName = '') {
  const ms = files.map(f => identify(f.p, f.l))
  const vids = ms.map((m, i) => ({ m, i, f: files[i] })).filter(x => x.m.kind === 'video')

  // Absolute numbering ("[Group] Show - 05"), only when a sibling confirms the pattern.
  const groups = new Map()
  for (const x of vids) {
    if (x.m.sample || x.m.extra || x.m.season != null || (x.m.type === 'movie' && x.m.year)) continue
    const a = absParts(x.f.p)
    if (!a || !a.show) continue
    const k = dirOf(x.f.p) + '|' + slug(a.show)
    if (!groups.has(k)) groups.set(k, [])
    groups.get(k).push({ ...x, a })
  }
  for (const list of groups.values()) {
    if (new Set(list.map(x => x.a.n)).size < 2) continue
    for (const { m, a } of list) {
      Object.assign(m, { type: 'episode', season: 1, episode: a.n, abs: a.n, show: a.show, title: a.show })
      delete m.year
      m.label = episodeLabel(m)
    }
  }

  // A small video beside a bigger one with the same title is a sample (episodes share a title).
  const biggest = new Map()
  const titleKey = m => slug(m.title) + '~' + (m.year ?? '')
  for (const y of vids) if (y.m.type !== 'extra') { const k = titleKey(y.m); biggest.set(k, Math.max(biggest.get(k) || 0, y.f.l)) }
  for (const x of vids) {
    if (x.m.sample || x.m.type === 'episode' || x.m.type === 'extra' || x.f.l >= SAMPLE_MAX_BYTES) continue
    if (biggest.get(titleKey(x.m)) > x.f.l) { x.m.sample = true; x.m.type = 'other' }
  }

  // A torrent's only feature video is a film, however short and whether or not its name has a year
  // (a short such as "Sintel/Sintel.mp4"). Samples and extras do not count as features.
  const features = vids.filter(x => !x.m.sample && x.m.type !== 'extra')
  if (features.length === 1 && features[0].m.type === 'other') features[0].m.type = 'movie'

  // Episodes whose show is only in the torrent name ("Season 2/02.mkv").
  const fromTorrent = torrentShow(torrentName)
  for (const { m } of vids) {
    if (m.type !== 'episode' || m.show) continue
    if (fromTorrent) { m.show = fromTorrent; m.title = fromTorrent }
    m.label = episodeLabel(m)
  }

  // 3-digit track numbers (101, 205) mean disc + track when the whole folder is numbered that way.
  const byDir = new Map()
  ms.forEach((m, i) => { if (m.kind === 'audio' && m.track && !m.disc) { const d = dirOf(files[i].p); if (!byDir.has(d)) byDir.set(d, []); byDir.get(d).push(m) } })
  for (const list of byDir.values()) {
    if (list.length < 2 || !list.every(m => m.track >= 101 && m.track < 1000 && m.track % 100 > 0)) continue
    for (const m of list) { m.disc = Math.floor(m.track / 100); m.track = m.track % 100; m.label = pad(m.track) + ' · ' + m.title }
  }

  // Extras belong to the movie or show in the folder that holds the extras folder.
  for (const x of vids) {
    if (x.m.type !== 'extra' || x.m.owner == null) continue
    const o = x.m.owner
    const main = vids.filter(y => (y.m.type === 'movie' || y.m.type === 'episode') && (o === '' || y.f.p.startsWith(o + '/')))
    const keys = new Set(main.map(y => y.m.type === 'episode' ? 'e' + slug(y.m.show) : 'm' + slug(y.m.title) + '~' + (y.m.year ?? '')))
    if (keys.size === 1) x.m.ownerIdx = main.sort((a, b) => b.f.l - a.f.l)[0].i
  }
  return ms
}

function torrentShow (name) {
  if (!name) return ''
  const m = parseFile(name + '.mkv')
  const s = (m.show || m.title || '').replace(/\s+(?:S\d{1,2}|Season\s*\d+)\b.*$/i, '').replace(/\s+(?:complete|series)$/i, '').trim()
  return bad(s) ? '' : s
}

/* -------------------------------------------------------- learned + override */

// The file's metadata as shown: parsed name, then what tags and playback taught, then the
// user's override. Never stored; recomputed on load so better rules re-sort old libraries.
export function resolve (m, x, ov) {
  const r = { ...m }
  if (x) {
    for (const k of LEARNED) if (x[k] != null && x[k] !== '') r[k] = x[k]
    if (x.tg) r.tagged = true
    if (x.albumArtist) { r.albumArtistTag = true; if (VA_RX.test(x.albumArtist)) r.comp = true }
    if (r.kind === 'audio') r.label = (r.track ? pad(r.track) + ' · ' : '') + r.title
  }
  if (r.kind === 'video' && r.type === 'other' && !r.sample && r.dur >= MOVIE_MIN_SECONDS) r.type = 'movie'
  return ov ? applyOverride(r, ov) : r
}

export function applyOverride (m, ov) {
  if (!ov || !OV_TYPES.includes(ov.type)) return m
  const r = { ...m, type: ov.type, override: true }
  delete r.sample
  if (ov.type === 'movie') {
    for (const k of ['season', 'episode', 'episodeEnd', 'date', 'abs', 'show', 'showYear', 'extra', 'owner', 'ownerIdx']) delete r[k]
    if (ov.title) r.title = ov.title
    if (ov.year) r.year = +ov.year
    if (ov.edition != null) r.edition = ov.edition || undefined
    r.label = r.year ? `${r.title} (${r.year})` : r.title
  } else if (ov.type === 'episode') {
    for (const k of ['extra', 'owner', 'ownerIdx', 'edition']) delete r[k]
    r.show = ov.show || r.show || r.title
    r.title = r.show
    if (ov.season != null && ov.season !== '') { r.season = +ov.season; delete r.date }
    if (ov.episode != null && ov.episode !== '') { r.episode = +ov.episode; delete r.abs }
    if (r.season == null) r.season = 1
    if (r.episode == null && !r.date) r.episode = 1
    r.label = episodeLabel(r)
  } else if (ov.type === 'extra') r.extra = r.extra || 'other'
  return r
}

/* ----------------------------------------------------------------- subtitles */

// "Movie (2010).en.forced.srt" -> { lang: 'en', forced: true, base: 'Movie (2010)' }
export function subtitleInfo (path) {
  const name = baseOf(String(path))
  const dot = name.lastIndexOf('.')
  const ext = name.slice(dot + 1).toLowerCase()
  if (dot < 0 || !SUB_EXT.has(ext)) return null
  const toks = name.slice(0, dot).split('.')
  const out = { lang: undefined, forced: false, sdh: false, ext, loadable: SUB_LOADABLE.has(ext) }
  while (toks.length > 1) {
    const t = toks[toks.length - 1].toLowerCase()
    if (t === 'forced') out.forced = true
    else if (t === 'sdh' || t === 'cc' || t === 'hi') out.sdh = true
    else if (!out.lang && (/^[a-z]{2}$/.test(t) || LANG3.has(t))) out.lang = t
    else break
    toks.pop()
  }
  out.base = toks.join('.')
  return out
}

// Subtitles for the video at idx: same folder or a Subs/ folder beside it, matched to the video
// whose name they start with; a lone video takes every subtitle in its folder.
export function subtitlesFor (files, idx) {
  const v = files[idx]
  if (!v || kindOf(v.p) !== 'video') return []
  const vdir = dirOf(v.p)
  const vids = files.map((f, i) => ({ f, i })).filter(x => kindOf(x.f.p) === 'video' && dirOf(x.f.p) === vdir && !SAMPLE_RX.test(baseOf(x.f.p)))
  const out = []
  files.forEach((f, i) => {
    const s = subtitleInfo(f.p)
    if (!s) return
    let sdir = dirOf(f.p)
    if (/^(?:subs|subtitles)$/i.test(baseOf(sdir))) sdir = dirOf(sdir)
    if (sdir !== vdir) return
    let owner
    if (vids.length === 1) owner = vids[0].i
    else {
      const hits = vids.filter(x => { const st = stripExt(baseOf(x.f.p)); return s.base.startsWith(st) || (s.base.length > 2 && st.startsWith(s.base)) })
      owner = hits.sort((a, b) => b.f.p.length - a.f.p.length)[0]?.i
    }
    if (owner === idx) out.push({ i, lang: s.lang, forced: s.forced, sdh: s.sdh, loadable: s.loadable })
  })
  return out.sort((a, b) => (b.loadable - a.loadable) || (a.forced - b.forced) || (a.lang == null) - (b.lang == null) || String(a.lang ?? '').localeCompare(String(b.lang ?? '')))
}

/* ------------------------------------------------------------------- artwork */

// Sidecar pictures (poster.jpg, folder.jpg, cover.png, season01.jpg) worth fetching, best first.
// scope 'entry' = the torrent's own art (top folder); 'folder' = art for the media in that folder.
export function artworkFor (files) {
  const dirs = files.map(f => dirOf(f.p))
  const top = dirs.reduce((a, d) => (a == null ? d : common(a, d)), null) ?? ''
  const out = []
  const pics = new Map() // dir -> pictures in it that have no artwork name
  const audioDirs = new Set()
  files.forEach((f, i) => {
    const name = baseOf(f.p)
    const ext = name.slice(name.lastIndexOf('.') + 1).toLowerCase()
    if (kindOf(f.p) === 'audio') audioDirs.add(dirOf(f.p))
    if (!/^(?:jpe?g|png|webp)$/.test(ext) || !(f.l > 0) || f.l > ART_MAX_BYTES) return
    const stem = stripExt(name)
    const dir = dirOf(f.p)
    if (!ART_RX.test(stem)) { if (!pics.has(dir)) pics.set(dir, []); pics.get(dir).push(NOT_COVER_RX.test(stem) ? -1 : i); return }
    const rank = ART_NAMES.indexOf(stem.toLowerCase())
    out.push({ i, dir, scope: dir === top ? 'entry' : 'folder', rank: rank < 0 ? ART_NAMES.length : rank })
  })
  // an audiobook or album often carries one picture named after itself ("Dune.jpg"): beside audio,
  // the only picture of a folder without a cover.jpg is its cover
  for (const [dir, list] of pics) {
    if (list.length !== 1 || list[0] < 0 || !audioDirs.has(dir) || out.some(a => a.dir === dir)) continue
    out.push({ i: list[0], dir, scope: dir === top ? 'entry' : 'folder', rank: ART_NAMES.length + 1 })
  }
  return out.sort((a, b) => a.rank - b.rank || a.dir.length - b.dir.length).map(x => ({ i: x.i, dir: x.dir, scope: x.scope }))
}
function common (a, b) {
  const x = a.split('/'); const y = b.split('/'); const out = []
  for (let i = 0; i < x.length && x[i] === y[i]; i++) out.push(x[i])
  return out.join('/')
}
