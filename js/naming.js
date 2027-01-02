// Plex-style naming rules on top of infer.parseFile(). Pure: paths and sizes in, metadata out.
//
// identify() looks at one path on its own. identifyAll() adds the rules that need the rest of the
// torrent: absolute (anime) numbering confirmed by siblings, samples, which movie or show an
// extras folder belongs to, 3-digit disc+track numbers, and a show name taken from the torrent.
// resolve() merges what playback and tags taught (the stored `x`) and a manual override on top.
//
// Rules marked "Plex" follow support.plex.tv naming; the rest are for real-world scene and torrent
// names. Each rule is a named constant or a single regex so a correction is a one-line change.
import { parseFile, kindOf, RX, clean, title as titleCase, encodings, bareEncoding, formatOf, SAMPLE_MAX_BYTES } from './infer.js'
import { TAG_KEYS } from './tags.js'
// used inside functions only: books.js imports this module too
import { DISC_DIR, NUM_WORDS } from './books.js'
// used inside a function only: matchpick.js imports this module too
import { PICK_ANY } from './matchpick.js'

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
export { SAMPLE_MAX_BYTES }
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
const OV_TYPES = ['movie', 'episode', 'extra', 'track', 'chapter', 'ebook', 'other'] // chapter: books.js says of which book, ebook: texts.js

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
// a season pack's own folder: "Night.Harbor.S03.1080p.WEB-DL-GRP", "Night Harbor 2019 Season 1 Complete"
const PACK_RX = /(?:^|[\s(_-])(?:S(\d{1,2})|season[\s_-]*(\d{1,2}))(?=$|[\s)_-])/i
// a year standing right before the season token: "Night Harbor 2019 Season 1", "Night.Harbor.(2019).S01"
const YEAR_BEFORE = /(?:^|\s)\(?((?:19|20)\d{2})\)?\s*$/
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
const techIn = s => TECH.some(rx => rx.test(String(s || '').replace(/[._]+/g, ' ')))

/**
 * A season pack's folder -> { season, show, year }, or null. Not a plain "Season 2" (SEASON_DIR) and not
 * one episode's own folder ("Show.S01E02"). A name that is only a year is a title: "1923 Season 1" has no year.
 */
export function packOf (dir) {
  const d = String(dir ?? '')
  if (SEASON_DIR.test(d) || RX.se.test(d)) return null
  const norm = d.replace(/\.+/g, ' ')
  const r = PACK_RX.exec(norm)
  if (!r) return null
  let before = norm.slice(0, r.index).replace(/^\s*\[[^\]]*\]\s*/, '')
  let year
  const y = YEAR_BEFORE.exec(before)
  if (y && /\p{L}/u.test(before.slice(0, y.index))) { year = +y[1]; before = before.slice(0, y.index) }
  const show = tidy(cutAtTech(before.replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')))
  return { season: +(r[1] ?? r[2]), show: bad(show) ? '' : titleCase(show), year }
}

/* ------------------------------------------------------------------ identify */

export function identify (path, length = 0, torrentName = '') {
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
  else if (kind === 'audio') m = audio(p, dirs, fname, length, torrentName)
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
  const pack = showDir ? packOf(showDir) : null
  let year = ly ? +ly[1] : undefined
  if (!year && showDir) year = yearIn(clean(showDir)) ?? pack?.year
  delete m.year
  if (year) { m.showYear = year; m.year = year }
  const named = tidy(ly ? before.slice(0, ly.index) : before)
  const fromDir = showDir && (pack ? pack.show : tidy(showDir.replace(/\s*\(\d{4}\)\s*$/, '')))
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

// The nearest folder that says which season its videos are: "Season 2", "Specials" or a pack's own folder.
function seasonDir (dirs) {
  for (let i = dirs.length - 1; i >= 0; i--) {
    const sd = SEASON_DIR.exec(dirs[i])
    if (sd) return { i, season: +sd[1] }
    if (SPECIALS_DIR.test(dirs[i])) return { i, season: 0 }
    const pack = packOf(dirs[i])
    if (pack) return { i, season: pack.season, pack }
  }
  return null
}

// "Great Show/Season 1/05 - Pilot.mkv": the season is the folder, the episode the leading number.
// In a pack's own folder ("Night.Harbor.S03.1080p/E01.mkv") the show and its year come from that folder.
function seasonFolderEpisode (m, norm, dirs) {
  const sd = seasonDir(dirs)
  if (!sd) return
  const si = sd.i
  const e = norm.match(/(?:^|\s)(?:e|ep|episode)\s?(\d{1,3})(?!\d)/i) || norm.match(/^\s*(\d{1,3})(?=$|\s)/)
  if (!e) return
  m.season = sd.season
  m.episode = +e[1]
  delete m.year
  const showDir = dirs.slice(0, si).reverse().find(d => !EXTRA_FOLDERS[folderKey(d)])
  if (sd.pack?.show) {
    m.show = sd.pack.show
    m.title = m.show
    const year = sd.pack.year ?? (showDir ? yearIn(clean(showDir)) : undefined)
    if (year) { m.showYear = year; m.year = year }
    m.unsure = ['pack-folder']
  } else if (showDir) {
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

// Folders that hold albums without being an artist: "Ada Wren - Discography (2015-2021) [MP3 320]",
// "Complete Albums", "[FLAC]". A bare "Complete" may well be a band.
const WRAP_RX = /\b(?:discography|discografia|diskografie|anthology)\b/i
const WRAP_WORD = /\b(?:complete|collection|albums|singles)\b/i
const FORMAT_DIR = /^[\s[\]()._-]*(?:(?:mp3|flac|aac|m4a|ogg|opus|alac|wav|ape|lossless|cbr|vbr|v0|v2|\d{3}(?:\s?kbps)?|\d{2}[\s-]?bit|\d{2}(?:\.\d)?\s?khz|web|cd|vinyl|hi-?res)[\s[\]()._-]*)+$/i
const BONUS_DISC = /^bonus[\s._-]*(?:cd|dis[ck])?$/i
// a scene release's tags after the album: Artist-Album-WEB-2019-GRP
const SCENE_TAG = /^(?:web|cd|cdda|cdm|cdr|cds|vinyl|vls|lp|ep|flac|mp3|aac|320|v0|v2|vbr|cbr|promo|retail|bootleg|dvd|bd|sat|fm|tape|\d{3}kbps|\d{1,2}cd|\d{1,2}lp|\d{2}bit|hi-?res)$/i
const YEAR_ONLY = /^(?:19|20)\d{2}$/
// "1-01 Open", "2.03 - Close": disc and track, when the folder's other files say so too
const DT_RX = /^(\d)[-.](\d{2})(?:\s*[-.)]\s*|\s+)(?=\S)(.+)$/
// spaces stay spaces and a spaced name keeps its dots ("Tide feat. Glass Hours"); a dotted name is spaced
const cleanName = s => { const t = String(s ?? '').slice(0, 300).replace(/_+/g, ' '); return /\s/.test(t.trim()) ? t.replace(/\s+/g, ' ').trim() : clean(t) }
const unbracket = s => s.replace(/[[(][^\])]*[\])]/g, ' ').replace(/\s+/g, ' ').trim()
const capital = s => s === s.toLowerCase() ? titleCase(s) : s
const FORMAT_TAG = /\b(?:mp3|flac|aac|m4a|ogg|opus|alac|lossless|\d{3}\s?kbps|v0|\d{2}[\s-]?bit|web)\b/i
const YEAR_RANGE = /(?:19|20)\d{2}\s*[-–]\s*(?:(?:19|20)?\d{2})\b/
// a word like "Collection" marks a wrapper only beside brackets, a year range or a format: "The Singles" is a band.
// A bare "Albums" is one only under another folder, which is then the artist's.
export function isWrapper (d, inner = false) {
  const t = unbracket(cleanName(d))
  return WRAP_RX.test(d) || FORMAT_DIR.test(d) || !t ||
    (WRAP_WORD.test(d) && (/[[(]/.test(d) || YEAR_RANGE.test(d) || FORMAT_TAG.test(d))) ||
    (inner && /^(?:albums|singles|eps?)$/i.test(t))
}
/** A disc folder's number: "CD 2", "Disc 1 - Morning", "Disk One", "D03" -> 2, 1, 1, 3; null when it is none. */
export function discNo (dir) {
  const d = String(dir ?? '').trim()
  // "Part 2" and "Side A" are names as often as discs: only cd, disc, disk and D01 count
  if (!DISC_DIR.test(d) || /^(?:part|side|tape)/i.test(d)) return null
  const r = /(?:cd|dis[ck]|part|side|tape|^d)\s*[-_.]?\s*(\d{1,3}|[a-z]+)/i.exec(d)
  if (!r) return null
  return /^\d+$/.test(r[1]) ? +r[1] : NUM_WORDS.split('|').indexOf(r[1].toLowerCase()) + 1 || null
}
/**
 * An album's folder -> { artist, album, whole, year }: "Ada Wren - 2019 - Paper Lanterns [FLAC]",
 * "(2015) Salt Roads", "2015 - Salt Roads", "Ada_Wren-Paper_Lanterns-WEB-2019-GRP". whole: the album
 * with any "Artist - " kept, for a folder that sits under its artist's own.
 */
export function albumFolder (raw, file = '') {
  const s = String(raw ?? '').slice(0, 300).trim()
  if (!/\s/.test(s) && s.includes('-')) {
    const t = s.split('-').map(x => x.replace(/[_.]+/g, ' ').trim())
    const k = t.findIndex((x, j) => j > 0 && (SCENE_TAG.test(x.replace(/\s+/g, '')) || YEAR_ONLY.test(x)))
    if (k >= 2) {
      // where the artist ends: as a track's own name says ("01-abc-123-song"), else numbers and single
      // letters stay with it ("Abc-123", "Xy-Z"); still more than one piece left is a guess not made
      const f = String(file).toLowerCase().replace(/^\d{1,3}-/, '').split('-').map(x => x.replace(/[_.]+/g, ' ').trim())
      let j = 0
      // (the track goes on with its own title, not the album's next word)
      for (let q = k - 1; q >= 1 && !j; q--) if (f.length > q && f[q] !== t[q].toLowerCase() && t.slice(0, q).every((x, n) => x.toLowerCase() === f[n])) j = q
      const seen = j > 0
      if (!j) { j = 1; while (j < k - 1 && /^(?:\d+|\p{L})$/u.test(t[j])) j++ }
      if (seen || k - j === 1) {
        const album = t.slice(j, k).filter(Boolean).join(' - ')
        const year = t.slice(k).find(x => YEAR_ONLY.test(x))
        const artist = t.slice(0, j).join('-')
        return { artist, album, whole: album, year: year ? +year : undefined }
      }
    }
  }
  let c = cleanName(s)
  const ym = c.match(RX.year)
  let year = ym ? +ym[1] : undefined
  const lead = /^\s*(?:((?:19|20)\d{2})\s*[-–]\s+|[[(]((?:19|20)\d{2})[\])]\s*[-–]?\s*)(?=\S)/.exec(c)
  if (lead && /\p{L}/u.test(c.slice(lead[0].length))) { year = +(lead[1] || lead[2]); c = c.slice(lead[0].length) }
  let a = unbracket(c) || unbracket(cleanName(s)) || cleanName(s)
  const ay = a.match(/^(.+?)\s+-\s+((?:19|20)\d{2})\s+-\s+(.+)$/)
  if (ay) return { artist: ay[1], album: ay[3], whole: ay[3], year: +ay[2] }
  const whole = a
  let artist
  const dash = a.match(/^(.+?)\s+-\s+(.+)$/)
  if (dash) { artist = dash[1]; a = dash[2] }
  return { artist, album: a, whole, year }
}

function audio (p, dirs, fname, length, torrentName = '') {
  const m = parseFile(p, length)
  m.type = 'track'
  for (const k of ['artist', 'album', 'year', 'disc', 'track']) delete m[k]
  // loose files at the top take the torrent's name for their folder: "Ada Wren - Salt Roads (2015)"
  const tn = String(torrentName ?? '').trim()
  const top = !dirs.length && tn && kindOf(tn) === 'other' ? [tn] : dirs
  // disc and format folders count only at the end of the path: "D12/Some Album" is no disc 12
  const ds = [...top]
  while (ds.length) {
    const d = ds[ds.length - 1]
    const n = discNo(d)
    if (n != null) { if (m.disc == null) m.disc = n } else if (BONUS_DISC.test(d.trim())) m.bonusDisc = true // its number is the last disc's + 1 (identifyAll)
    else if (!(ds.length > 1 && FORMAT_DIR.test(d))) break
    ds.pop()
  }
  if (m.disc != null) delete m.bonusDisc
  const albumDir = ds[ds.length - 1]
  const raw = stripExt(fname)
  let wrapArtist = null
  const keep = []
  for (const [q, d] of ds.slice(0, -1).entries()) {
    if (!isWrapper(d, q > 0)) { keep.push(d); continue }
    const a = /^(.+?)\s+-\s+/.exec(unbracket(cleanName(d)))
    if (a && !isWrapper(a[1])) wrapArtist = a[1].trim()
  }
  const al = albumDir ? albumFolder(albumDir, !/\s/.test(raw) ? raw : '') : null
  const folderArtist = keep.length ? clean(keep[keep.length - 1]) : wrapArtist || al?.artist || null
  if (al) {
    m.album = folderArtist && folderArtist !== al.artist ? (al.artist && slug(al.artist) === slug(folderArtist) ? al.album : al.whole) : al.album
    if (al.year) m.year = al.year
  }
  let name
  let fileArtist = null
  // a scene file: "01-ada_wren-first_light". The piece after the number is an artist only when it is the
  // folder's ("abc-123" for "Abc-123"), on a compilation, or when the folder's other files repeat it (identifyAll)
  const sc = !/\s/.test(raw) && /^(\d{1,3})-(.*\p{L}.*)$/u.exec(raw)
  if (sc) {
    m.track = +sc[1]
    const part = x => capital(cleanName(x.replace(/-/g, ' - ')))
    const rest = sc[2]
    const fa = folderArtist && !VA_RX.test(folderArtist) ? folderArtist.toLowerCase().replace(/\s+/g, '_') + '-' : null
    const d = /^([^-]*\p{L}[^-]*)-(.+)$/u.exec(rest)
    if (fa && rest.toLowerCase().replace(/\s+/g, '_').startsWith(fa) && rest.length > fa.length) { fileArtist = folderArtist; name = part(rest.slice(fa.length)) } else if (d && folderArtist && VA_RX.test(folderArtist)) { fileArtist = part(d[1]); name = part(d[2]) } else {
      name = part(rest)
      if (d) m.sceneSplit = [part(d[1]), part(d[2])]
    }
  } else {
    name = cleanName(raw)
    const tr = name.match(/^(\d{1,3})(?:\/\d+)?\s*[-.)\]]?\s+(.+)$/)
    if (tr) { m.track = +tr[1]; name = tr[2] }
  }
  const dash = fileArtist ? [null, fileArtist, name] : m.sceneSplit ? null : name.match(/^(.+?)\s+-\s+(.+)$/)
  if (folderArtist && VA_RX.test(folderArtist)) {
    m.comp = true
    m.albumArtist = 'Various Artists'
    if (dash) { m.artist = dash[1]; m.title = dash[2] } else m.title = name
  } else if (folderArtist) {
    m.albumArtist = folderArtist
    m.artist = folderArtist
    // "01 - Artist - Title" repeats the folder artist; any other dash belongs to the title
    m.title = fileArtist ? name : dash && slug(dash[1]) === slug(folderArtist) ? dash[2] : name
  } else if (dash) {
    m.artist = dash[1]
    m.title = dash[2]
  } else m.title = name
  if (!m.album) m.album = '[Singles]'
  m.label = (m.track ? pad(m.track) + ' · ' : '') + m.title
  return m
}

/* --------------------------------------------------------------- identifyAll */

// a special's ".5", never "1.0" (a film's version number)
const ABS_RX = /^(.+?)(?:\s+-\s+|\s+(?:ep?|#)\s?)(\d{1,4}(?:\.[1-9])?)(?:v\d)?$/i
// "Show S2 - 03", "Show Season 2 - 03", "Show 2nd Season - 03": numbered within one season
const ABS_SEASON = /^(.+?)\s+(?:S(\d{1,2})|Season\s*(\d{1,2})|(\d{1,2})(?:st|nd|rd|th)\s+Season)$/i
// creditless openings and endings, promotional videos: extras of the show they sit beside
const ABS_EXTRA = /^(.+?)\s+-\s+((?:NC)?(?:OP|ED)\s?\d{0,2}|PV\s?\d{0,2}|CM\s?\d{0,2})(?:v\d)?$/i
// "Night Harbor 201", "201": season 2, episode 1, inside a "Season 2" folder
const SEE_RX = /^(?:(.*?)[\s-]+)?(\d)(\d{2})$/
// "Glass Hours part 3": a film cut into numbered parts
const PART_WORD = /^(.*?)[\s-]*\bpart[\s-]*(\d{1,2})(?:\s*of\s*(\d{1,2}))?$/i
const TRAILER_RX = /(?:^|[\s._-])trailer(?:[\s._-]?\d{1,2})?$/i
const SITE_RX = /\.(?:com|org|net|mx|to)$/i // "RARBG.com.mp4": a release site's advert
const ORDINAL_RX = /^\d{1,2}\s*[-.]\s+(?=\S)/

// a file's name for the numbering rules: no brackets, no release tags; "12.5" keeps its dot
const absName = path => cutAtTech(stripExt(baseOf(path)).replace(/\[[^\]]*\]/g, ' ').replace(/\([^)]*\)/g, ' ').replace(/_+/g, ' ').replace(/(?<!\d)\.|\.(?!\d)/g, ' ')).replace(/\s+/g, ' ').trim()
function absParts (path) {
  const r = absName(path).match(ABS_RX)
  if (!r || /^(?:19|20)\d{2}$/.test(r[2])) return null // a year, not an episode ("Blade Runner - 2049")
  let show = tidy(r[1]); let season
  const s = ABS_SEASON.exec(show)
  if (s) { show = tidy(s[1]); season = +(s[2] ?? s[3] ?? s[4]) }
  return { show, n: +r[2], season }
}
const dirsOf = p => dirOf(p) ? dirOf(p).split('/') : []
const flag = (m, k) => { if (!m.unsure?.includes(k)) m.unsure = [...(m.unsure || []), k] }

/**
 * apart: indexes of files that are never taken for another file's format (the user said they are something else).
 * A video that is one of several formats of the same film or episode carries `enc`, the same for all of them.
 */
export function identifyAll (files, torrentName = '', apart = null) {
  const enc = new Map()
  for (const group of new Set(encodings(files.map((f, i) => apart?.has(i) ? null : f)).values())) for (const i of group) enc.set(i, group)
  // A group that does not hold is dropped and the torrent read again, as if the names had nothing to do with each other.
  for (;;) {
    const ms = readAll(files, torrentName, enc)
    const wrong = [...new Set(enc.values())].filter(g => !holds(g, ms, files))
    if (!wrong.length) { for (const [i, g] of enc) ms[i].enc = g[0]; return ms }
    for (const g of wrong) for (const i of g) enc.delete(i)
  }
}
function holds (g, ms, files) {
  const first = ms[g[0]]
  // samples and trailers are told by their size too: each file for itself
  if (g.some(i => ms[i].sample || ms[i].type === 'extra')) return false
  // an album's bonus clip, in however many formats, is no film: only a video that is big, dated or an episode is one there
  return first.type === 'episode' || !!first.year || g.some(i => files[i].l >= MOVIE_MIN_BYTES) || files.filter(f => kindOf(f.p) === 'audio').length < 2
}

function readAll (files, torrentName, enc) {
  // one film in several formats: each is named after the film, not "Film 512kb"
  const named = files.map((f, i) => enc.has(i) ? { p: bareEncoding(f.p), l: f.l } : f)
  const ms = named.map(f => identify(f.p, f.l, torrentName))
  const vids = ms.map((m, i) => ({ m, i, f: named[i] })).filter(x => x.m.kind === 'video')
  seasonDigits(vids)
  absolute(vids)
  parts(vids, enc)
  stackFormats(vids, enc, files)

  // A small video beside a bigger one with the same title is a sample (episodes share a title), unless it is
  // the same film in another format.
  const biggest = new Map()
  const titleKey = m => slug(m.title) + '~' + (m.year ?? '')
  for (const y of vids) if (y.m.type !== 'extra') { const k = titleKey(y.m); if (!(biggest.get(k)?.f.l >= y.f.l)) biggest.set(k, y) }
  for (const x of vids) {
    if (x.m.sample || x.m.part || x.m.type === 'episode' || x.m.type === 'extra' || x.f.l >= SAMPLE_MAX_BYTES) continue
    const top = biggest.get(titleKey(x.m))
    if (top?.f.l > x.f.l && !enc.get(x.i)?.includes(top.i)) { x.m.sample = true; x.m.type = 'other' }
  }

  junk(vids)
  // the big original is a film by its size: so are the smaller formats beside it
  for (const { m, i } of vids) if (m.type === 'other' && !m.sample && enc.get(i)?.some(j => ms[j].type === 'movie')) m.type = 'movie'
  // videos counted once however many formats each comes in
  const units = list => new Set(list.map(x => enc.get(x.i)?.[0] ?? x.i)).size
  // a short undated video in a folder of songs is a music video, never the torrent's film
  // (several of them beside several songs: a film beside its own theme stays the film)
  const songs = new Map()
  for (const f of files) if (kindOf(f.p) === 'audio') songs.set(dirOf(f.p), (songs.get(dirOf(f.p)) || 0) + 1)
  const maybe = vids.filter(x => x.m.type !== 'episode' && x.m.type !== 'extra' && !x.m.sample && !x.m.year && (enc.get(x.i) || [x.i]).every(j => files[j].l < MOVIE_MIN_BYTES) && songs.get(dirOf(x.f.p)) >= 2)
  const clips = new Set(units(maybe) >= 2 ? maybe : [])
  for (const x of clips) x.m.type = 'other'

  // A torrent's only feature video is a film, however short and whether or not its name has a year
  // (a short such as "Sintel/Sintel.mp4"). Samples, extras and music videos do not count as features.
  const features = vids.filter(x => !x.m.sample && x.m.type !== 'extra' && !clips.has(x))
  const count = units(features)
  if (count === 1) for (const { m } of features) if (m.type === 'other') m.type = 'movie'
  ordinals(vids)
  for (const { m } of features) {
    if (m.type !== 'movie') continue
    // a film only because it is big, among other videos: it may be an episode or a part
    if (!m.year && !m.part && count > 1) flag(m, 'size-only')
    if (techIn(m.title)) flag(m, 'noise')
  }

  // Episodes whose show is only in the torrent name ("Season 2/02.mkv").
  const fromTorrent = torrentShow(torrentName)
  for (const { m } of vids) {
    if (m.type !== 'episode' || m.show) continue
    if (fromTorrent) { m.show = fromTorrent; m.title = fromTorrent; flag(m, 'torrent-name') } else flag(m, 'unknown-show')
    m.label = episodeLabel(m)
  }

  // 3-digit track numbers (101, 205) mean disc + track when the whole folder is numbered that way.
  const byDir = new Map()
  ms.forEach((m, i) => { if (m.kind === 'audio' && m.track && !m.disc) push(byDir, dirOf(files[i].p), m) })
  for (const list of byDir.values()) {
    if (list.length < 2 || !list.every(m => m.track >= 101 && m.track < 1000 && m.track % 100 > 0)) continue
    for (const m of list) { m.disc = Math.floor(m.track / 100); m.track = m.track % 100; m.label = pad(m.track) + ' · ' + m.title }
  }
  discTracks(ms, files)
  sceneArtists(ms, files)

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
const push = (map, k, v) => { if (!map.has(k)) map.set(k, []); map.get(k).push(v) }

// "Season 2/Night Harbor 201.mkv": three digits that begin with the folder's season. Only when every video
// there reads so, the numbers start at 01, and none lands on an episode the torrent already has; never for
// zero-padded runs ("001" … "120": absolute numbers).
function seasonDigits (vids) {
  // what each file was read as before any folder is converted: "720p/201" and "1080p/201" beside each other
  // become the same episode 1 whichever folder comes first, while an SxxEyy file already there still conflicts
  const was = new Map(vids.map(y => [y, { type: y.m.type, season: y.m.season, episode: y.m.episode }]))
  const byDir = new Map()
  for (const x of vids) if (!x.m.sample && x.m.type !== 'extra') push(byDir, dirOf(x.f.p), x)
  for (const list of byDir.values()) {
    const dirs = dirsOf(list[0].f.p)
    const sd = seasonDir(dirs)
    if (!sd?.season || list.length < 2) continue
    const fit = list.map(x => {
      // a bare "201" in "Season 2" was read as episode 201 of it; an SxxEyy name is no such number
      if (x.m.season != null && !(x.m.season === sd.season && x.m.episode >= 100 && x.m.episodeEnd == null)) return null
      const r = SEE_RX.exec(absName(x.f.p))
      return r && +r[2] === sd.season && +r[3] > 0 ? { x, r } : null
    })
    if (fit.some(y => !y)) continue
    const ns = fit.map(y => +y.r[3])
    if (new Set(ns).size !== ns.length || Math.min(...ns) !== 1) continue
    const mine = new Set(list)
    const taken = new Set(vids.filter(y => !mine.has(y) && was.get(y).type === 'episode' && was.get(y).season === sd.season).map(y => was.get(y).episode))
    if (ns.some(n => taken.has(n))) continue
    for (const { x: { m }, r } of fit) {
      Object.assign(m, { type: 'episode', season: sd.season, episode: +r[3] })
      delete m.year
      const named = tidy(r[1] || '')
      const showDir = dirs.slice(0, sd.i).reverse().find(d => !EXTRA_FOLDERS[folderKey(d)])
      const show = !bad(named) ? titleCase(named) : sd.pack?.show || (showDir ? titleCase(tidy(showDir.replace(/\s*\(\d{4}\)\s*$/, ''))) : '')
      if (show) { m.show = show; m.title = show } else delete m.show
      const year = sd.pack?.year ?? (showDir ? yearIn(clean(showDir)) : undefined)
      if (year) { m.showYear = year; m.year = year }
      m.label = episodeLabel(m)
    }
  }
}

// Absolute numbering ("[Group] Show - 05"), only when a sibling confirms the pattern. "- 12.5" beside them
// is a special; "S2 - 03" is season 2; "- NCOP" beside them is the show's extra.
function absolute (vids) {
  const groups = new Map()
  for (const x of vids) {
    if (x.m.sample || x.m.extra || x.m.season != null || (x.m.type === 'movie' && x.m.year)) continue
    const a = absParts(x.f.p)
    if (!a || !a.show) continue
    push(groups, dirOf(x.f.p) + '|' + slug(a.show) + '|' + (a.season ?? ''), { ...x, a })
  }
  const owners = new Map() // folder|show -> a confirmed episode, for openings and endings beside it
  for (const list of groups.values()) {
    if (new Set(list.filter(x => Number.isInteger(x.a.n)).map(x => x.a.n)).size < 2) continue
    for (const { m, a, i, f } of list) {
      const special = !Number.isInteger(a.n)
      const season = special ? 0 : a.season ?? seasonDir(dirsOf(f.p))?.season ?? 1
      Object.assign(m, { type: 'episode', season, episode: a.n, show: a.show, title: a.show })
      if (a.season == null) m.abs = a.n; else delete m.abs
      delete m.year
      m.label = episodeLabel(m)
      const k = dirOf(f.p) + '|' + slug(a.show)
      if (!owners.has(k)) owners.set(k, i)
    }
  }
  for (const x of vids) {
    if (x.m.type === 'episode' || x.m.type === 'extra' || x.m.sample) continue
    const r = ABS_EXTRA.exec(absName(x.f.p))
    if (!r) continue
    const s = ABS_SEASON.exec(tidy(r[1]))
    const owner = owners.get(dirOf(x.f.p) + '|' + slug(s ? s[1] : r[1]))
    if (owner == null) continue
    Object.assign(x.m, { type: 'extra', extra: 'other', extraTitle: r[2].toUpperCase().replace(/\s+/g, ' '), ownerIdx: owner })
    x.m.label = x.m.extraTitle
  }
}

// "Glass Hours part 1" … "part 8" in one folder, none dated: one film in parts, its year from the folder.
// A lone "… Part 2 (2011)" is a title, not a part.
function parts (vids, enc) {
  const stacks = new Map()
  for (const x of vids) {
    const m = x.m
    if (m.type === 'episode' || m.type === 'extra' || m.sample || m.part || m.year || seasonDir(dirsOf(x.f.p))) continue
    const r = PART_WORD.exec(absName(x.f.p))
    if (r) push(stacks, dirOf(x.f.p) + '|' + slug(r[1]), { m, i: x.i, l: x.f.l, n: +r[2], of: r[3] ? +r[3] : null, stem: tidy(r[1]) })
  }
  for (const [k, list] of stacks) {
    // a part that comes in several formats counts once, by its biggest
    const byPart = new Map()
    for (const y of list) push(byPart, enc.get(y.i)?.[0] ?? y.i, y)
    const each = [...byPart.values()].map(ys => ({ n: ys[0].n, l: Math.max(...ys.map(y => y.l)) }))
    const ns = each.map(y => y.n).sort((a, b) => a - b)
    // each a whole film by its size ("… Part 1", "… Part 2" of 3 GB each), or a mini-series: never joined
    if (each.every(y => y.l >= 2 * MOVIE_MIN_BYTES)) continue
    if (ns.length < 2 || ns.some((n, j) => n !== j + 1) || list.some(y => y.of != null && y.of !== ns.length)) continue
    const dir = k.slice(0, k.lastIndexOf('|'))
    const folder = dir ? parseFile(baseOf(dir) + '.mkv') : null
    const name = list[0].stem ? titleCase(list[0].stem) : folder?.title
    if (!name) continue
    for (const { m, n } of list) {
      Object.assign(m, { type: 'movie', part: n, stack: dir + '/' + slug(name), title: name })
      if (folder?.year) m.year = folder.year
      m.label = m.year ? `${name} (${m.year})` : name
      flag(m, 'parts')
    }
  }
}

// "Film cd1.avi", "Film cd1.mp4", "Film cd2.avi", "Film cd2.mp4": one film in parts, twice. `fmt` keeps the formats
// apart, so each is a whole version of the film.
function stackFormats (vids, enc, files) {
  const stacks = new Map()
  for (const x of vids) if (x.m.stack) push(stacks, x.m.stack, x)
  for (const list of stacks.values()) {
    if (!list.some(x => enc.get(x.i)?.some(j => j !== x.i && list.some(y => y.i === j)))) continue
    for (const x of list) x.m.fmt = formatOf(files[x.i].p)
  }
}

// A loose "Trailer.mp4" is the film's trailer, a tiny "RARBG.com.mp4" a sample: only beside a feature.
function junk (vids) {
  const found = []
  for (const x of vids) {
    if (x.m.type === 'episode' || x.m.type === 'extra' || x.m.sample) continue
    const stem = stripExt(baseOf(x.f.p)).trim()
    if (TRAILER_RX.test(stem) && x.f.l < MOVIE_MIN_BYTES) found.push([x, 'trailer'])
    else if (SITE_RX.test(stem) && x.f.l < SAMPLE_MAX_BYTES) found.push([x, 'sample'])
  }
  const junked = new Set(found.map(([x]) => x))
  if (!found.length || !vids.some(y => !junked.has(y) && !y.m.sample && y.m.type !== 'extra')) return
  for (const [{ m, f }, what] of found) {
    if (what === 'sample') { m.sample = true; m.type = 'other'; continue }
    Object.assign(m, { type: 'extra', extra: 'trailer', owner: dirOf(f.p), extraTitle: tidy(stripExt(baseOf(f.p))) || 'Trailer' })
    m.label = m.extraTitle
  }
}

// "Trilogy/1 - First Light (1931).mkv": a box set's numbers, dropped only when every dated film there has one.
function ordinals (vids) {
  const dated = new Map()
  for (const x of vids) if (x.m.type === 'movie' && x.m.year) push(dated, dirOf(x.f.p), x.m)
  for (const list of dated.values()) {
    if (list.length < 2 || !list.every(m => ORDINAL_RX.test(m.title))) continue
    for (const m of list) { m.title = m.title.replace(ORDINAL_RX, ''); m.label = `${m.title} (${m.year})` }
  }
}

// "01-hello-goodbye.mp3": "hello" is an artist only when the folder's other files start with it too
function sceneArtists (ms, files) {
  const byDir = new Map()
  ms.forEach((m, i) => { if (m.sceneSplit) push(byDir, dirOf(files[i].p), m) })
  for (const list of byDir.values()) {
    const same = list.length >= 2 && new Set(list.map(m => slug(m.sceneSplit[0]))).size === 1
    for (const m of list) {
      if (same) {
        if (!m.albumArtist) m.artist = m.sceneSplit[0]
        if (!m.albumArtist || slug(m.albumArtist) === slug(m.sceneSplit[0])) { m.title = m.sceneSplit[1]; m.label = (m.track ? pad(m.track) + ' · ' : '') + m.title }
      }
      delete m.sceneSplit
    }
  }
}

// "1-01 Open.mp3" beside "1-02 …": disc 1, track 1. A "Bonus Disc" folder follows the last disc.
function discTracks (ms, files) {
  const byDir = new Map()
  ms.forEach((m, i) => {
    if (m.kind !== 'audio') return
    const r = DT_RX.exec(cleanName(stripExt(baseOf(files[i].p))))
    if (r) push(byDir, dirOf(files[i].p), { m, r })
  })
  for (const list of byDir.values()) {
    if (list.length < 2) continue
    for (const { m, r } of list) {
      m.disc = +r[1]; m.track = +r[2]
      const dash = r[3].match(/^(.+?)\s+-\s+(.+)$/)
      m.title = dash && m.albumArtist && slug(dash[1]) === slug(m.albumArtist) ? dash[2] : r[3]
      m.label = pad(m.track) + ' · ' + m.title
    }
  }
  // every pass keys by the album's own folder, past disc and format folders ("Album/CD2/FLAC" -> "Album") as audio() reads them
  const last = new Map()
  ms.forEach((m, i) => { if (m.kind === 'audio' && m.disc) { const up = albumParent(files[i].p); last.set(up, Math.max(last.get(up) || 0, m.disc)) } })
  const loose = new Set() // folders with disc-less songs of their own: the album the bonus disc follows
  ms.forEach((m, i) => { if (m.kind === 'audio' && !m.disc && !m.bonusDisc) loose.add(albumParent(files[i].p)) })
  ms.forEach((m, i) => {
    if (!m.bonusDisc) return
    delete m.bonusDisc
    const up = albumParent(files[i].p)
    m.disc = (last.get(up) || (loose.has(up) ? 1 : 0)) + 1
  })
}

// The album's folder of an audio file: its folders less the disc, bonus-disc and format folders at the end
// (never the first one), as audio() reads them.
function albumParent (p) {
  const ds = dirsOf(p)
  while (ds.length > 1) {
    const d = ds[ds.length - 1]
    if (discNo(d) == null && !BONUS_DISC.test(d.trim()) && !FORMAT_DIR.test(d)) break
    ds.pop()
  }
  return ds.join('/')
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
  // which side's picture and words go first (library.js setSource) and the work picked by hand (setPick): choices,
  // not an identify
  let base = ov?.use === 'own' || ov?.use === 'looked' ? { ...m, use: ov.use } : m
  if (typeof ov?.pick === 'string' && PICK_ANY.test(ov.pick)) base = { ...base, pick: ov.pick }
  if (!ov || !OV_TYPES.includes(ov.type)) return base
  const r = { ...base, type: ov.type, override: true }
  delete r.sample
  delete r.unsure // the user looked: whatever the indexer doubted is settled
  if (ov.type === 'movie') {
    for (const k of ['season', 'episode', 'episodeEnd', 'date', 'abs', 'show', 'showYear', 'extra', 'owner', 'ownerIdx']) delete r[k]
    // a part given another title leaves the film it was joined to; parts renamed together stay one film
    if (ov.title && r.stack && slug(ov.title) !== slug(m.title)) r.stack = dirOf(r.stack) + '/' + slug(ov.title)
    if (ov.title) r.title = ov.title
    if (ov.year) { r.year = +ov.year; r.yearSaid = true } // typed by the user: a lookup's year never goes first
    if (ov.edition != null) r.edition = ov.edition || undefined
    r.label = r.year ? `${r.title} (${r.year})` : r.title
  } else if (ov.type === 'episode') {
    for (const k of ['extra', 'owner', 'ownerIdx', 'edition']) delete r[k]
    // a file made an episode by hand takes its title as the show; one that was an episode without a show
    // stays without one (each file's own title would make one show per file)
    r.show = ov.show || r.show || (m.type !== 'episode' ? r.title : undefined)
    if (r.show) r.title = r.show; else delete r.show
    if (ov.season != null && ov.season !== '') { r.season = +ov.season; delete r.date }
    if (ov.episode != null && ov.episode !== '') { r.episode = +ov.episode; delete r.abs }
    if (r.season == null) r.season = 1
    if (r.episode == null && !r.date) r.episode = 1
    r.label = episodeLabel(r)
  } else if (ov.type === 'track') {
    if (ov.artist) { r.artist = ov.artist; r.albumArtist = ov.artist; delete r.comp }
    if (ov.album) r.album = ov.album
    if (ov.year) { r.year = +ov.year; r.yearSaid = true }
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
// whose name they start with; a lone video takes every subtitle in its folder. Formats of one film (f.m.enc) are one
// video here: what belongs to one of them belongs to all.
export function subtitlesFor (files, idx) {
  const v = files[idx]
  if (!v || kindOf(v.p) !== 'video') return []
  const vdir = dirOf(v.p)
  const vids = files.map((f, i) => ({ f, i })).filter(x => kindOf(x.f.p) === 'video' && dirOf(x.f.p) === vdir && !SAMPLE_RX.test(baseOf(x.f.p)))
  const same = (a, b) => a === b || (files[a]?.m?.enc != null && files[a].m.enc === files[b]?.m?.enc)
  const out = []
  files.forEach((f, i) => {
    const s = subtitleInfo(f.p)
    if (!s) return
    let sdir = dirOf(f.p)
    if (/^(?:subs|subtitles)$/i.test(baseOf(sdir))) sdir = dirOf(sdir)
    if (sdir !== vdir) return
    let owner
    if (vids.length && vids.every(x => same(x.i, vids[0].i))) owner = vids[0].i
    else {
      const hits = vids.filter(x => { const st = stripExt(baseOf(x.f.p)); return s.base.startsWith(st) || (s.base.length > 2 && st.startsWith(s.base)) })
      owner = hits.sort((a, b) => b.f.p.length - a.f.p.length)[0]?.i
    }
    if (owner != null && same(owner, idx)) out.push({ i, lang: s.lang, forced: s.forced, sdh: s.sdh, loadable: s.loadable })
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
  // a picture named after a video beside it ("First Light.jpg" by "First Light.mkv") is that film's
  const videos = new Set(files.filter(f => kindOf(f.p) === 'video').map(f => dirOf(f.p) + '/' + stripExt(baseOf(f.p)).toLowerCase()))
  for (const [dir, list] of pics) {
    for (const i of list) if (i >= 0 && !out.some(a => a.i === i) && videos.has(dir + '/' + stripExt(baseOf(files[i].p)).toLowerCase())) out.push({ i, dir, scope: dir === top ? 'entry' : 'folder', rank: ART_NAMES.length + 1 })
  }
  return out.sort((a, b) => a.rank - b.rank || a.dir.length - b.dir.length).map(x => ({ i: x.i, dir: x.dir, scope: x.scope }))
}
function common (a, b) {
  const x = a.split('/'); const y = b.split('/'); const out = []
  for (let i = 0; i < x.length && x[i] === y[i]; i++) out.push(x[i])
  return out.join('/')
}
