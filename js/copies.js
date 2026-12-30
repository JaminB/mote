// The rows of a search over networks, made into albums and songs: which copy is which, how good it is, and which one is picked
// first. Pure; nothing here is shown or fetched. A row is what GET /net/search/{sid} gives (bridge/API.md, networks), and every
// name in it is a stranger's text. The same rows in any order give the same result.
import { kindOf, extOf, clean } from './infer.js'
import { slug, discNo, albumFolder, isWrapper } from './naming.js'

export const COPY_LIMITS = { rows: 10000, name: 255, parts: 16, files: 200 }

export const QUALITY_WORDS = { full: 'full quality', high: 'high quality', good: 'good', low: 'low quality', unknown: 'not stated' }
const RANK = { full: 4, high: 3, good: 2, low: 1, unknown: 0 }
const LOSSLESS = new Set(['flac', 'alac', 'wav', 'aiff', 'aif', 'ape', 'wv', 'tta', 'tak'])

/** The quality of one file, from its ending and the bitrate (kbit/s) the network gave. Nothing is read out of a name. */
export function qualityOf (ext, bitrate) {
  if (LOSSLESS.has(ext)) return 'full'
  if (!bitrate) return 'unknown'
  return bitrate >= 256 ? 'high' : bitrate >= 160 ? 'good' : 'low'
}

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v)
const num = v => typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null
const HIDDEN = /[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029\s]+/gu
/** A stranger's name as one line: no control, direction or zero-width characters, cut to a length. */
const text = (v, max = COPY_LIMITS.name) => typeof v === 'string'
  ? Array.from(v.slice(0, max * 4).replace(HIDDEN, ' ').trim()).slice(0, max).join('').trim()
  : ''
const order = (a, b) => a < b ? -1 : a > b ? 1 : 0

/* ------------------------------------------------------------------ one row */

// folders that say nothing about what is in them
const GENERIC = new Set(('music my-music musik musica downloads download shared share shares complete completed incoming ' +
  'albums album singles mp3 flac audio media public files temp desktop new-folder unsorted various').split(' '))
const says = dir => { const s = slug(dir); return s.length > 1 && !s.startsWith('@') && !/^\d{4}$/.test(s) && !GENERIC.has(s) && !isWrapper(dir) }
// another recording of the same name is another album
const EDITION = /[[(][^\])[(]{0,60}?\b(live|remix|remixes|remixed|acoustic|demo|demos|instrumental)\b[^\])[(]{0,60}[\])]/i

/** The row's own facts, checked; null for a row that is not a song that could be fetched. */
function read (row, net, lines) {
  if (!isObj(row) || typeof row.file !== 'string' || !row.file || !Number.isSafeInteger(row.size) || row.size <= 0) return null
  const name = text(row.name)
  const ext = typeof row.ext === 'string' && /^[a-z0-9]{1,8}$/.test(row.ext) ? row.ext : extOf(name)
  if (!name || (kindOf('a.' + ext) !== 'audio' && !LOSSLESS.has(ext))) return null
  const who = text(row.fromName) || text(row.from)
  if (!who) return null
  const path = (Array.isArray(row.path) ? row.path.slice(-COPY_LIMITS.parts) : []).map(p => text(p)).filter(Boolean)
  const a = isObj(row.audio) ? row.audio : {}
  return {
    net,
    lines,
    who,
    // whose it is, as the network wrote it: two names that are shown alike are still two people
    id: typeof row.fromName === 'string' && row.fromName ? row.fromName.slice(0, COPY_LIMITS.name * 4) : who,
    path,
    name,
    ext,
    file: row.file,
    from: text(row.from),
    folder: text(row.folder),
    size: row.size,
    bitrate: num(a.bitrate),
    duration: num(a.duration),
    rate: num(a.rate),
    depth: num(a.depth),
    free: typeof row.free === 'boolean' ? row.free : null,
    queue: num(row.queue),
    speed: num(row.speed),
    checked: row.checked === true
  }
}
// everything a row says is in its key, so that two rows that differ never keep the order they came in
const rowKey = r => [r.net, r.who, r.path.join('/'), r.name, r.size, r.file, JSON.stringify(r)].join('\n')

/** What the folders say: the album's name and artist, the disc, and the folders that are one copy. */
function folders (r) {
  const dirs = [...r.path]
  const kept = []
  let disc = null
  // disc folders and folders that say nothing, in either order: "Album/CD1/FLAC". The second kind still tells copies apart
  while (dirs.length) {
    const last = dirs[dirs.length - 1]
    const n = discNo(last)
    if (n != null) disc ??= n
    else if (says(last)) break
    else kept.unshift(last)
    dirs.pop()
  }
  const copy = [...dirs, ...kept].join('/')
  const dir = dirs.pop() || ''
  // "Artist/Albums/Title": the artist is above it
  while (dirs.length && isWrapper(dirs[dirs.length - 1], true)) dirs.pop()
  const above = dirs[dirs.length - 1] || ''
  return { disc, copy, dir, above: says(above) ? above : '' }
}

/** A file name's number, artist and title: "03 - Ada Wren - Tide", "03-ada_wren-tide", "Tide". */
function fileName (name) {
  let base = name.replace(/\.[a-z0-9]{1,8}$/i, '')
  if (!/\s/.test(base) && /^\d{1,3}-/.test(base)) base = base.replace(/-/g, ' - ')
  let s = clean(base)
  let no = null
  const lead = /^(\d{1,3})(?:\s*[-.)\]]\s*|\s+)(?=\S)/.exec(s)
  if (lead) { no = +lead[1]; s = s.slice(lead[0].length) } else if (/^\d{1,3}$/.test(s)) no = +s
  const parts = s.split(/\s+[-–]\s+/).filter(Boolean)
  const n = parts.findIndex((p, i) => i < parts.length - 1 && /^\d{1,3}$/.test(p))
  if (n >= 0 && no == null) no = +parts.splice(n, 1)[0]
  return { no, parts: parts.length ? parts : [s || name] }
}

/** A row with what it is a copy of: { album, albumKey, artist, title, no, disc, copy, year }. */
function place (r) {
  const f = folders(r)
  const own = fileName(r.name)
  // the file's name tells where the artist ends in "Abc-123-Salt_Roads-WEB-2019-GRP"
  const found = albumFolder(f.dir, r.name)
  let album = found.album || ''
  let artist = found.artist || ''
  if (f.above) {
    const up = slug(f.above)
    if (!artist) artist = clean(f.above)
    else if (slug(artist) !== up && own.parts.length > 1 && slug(own.parts[0]) === up) { artist = clean(f.above); album = found.whole }
  }
  const parts = [...own.parts]
  // the artist's name in front of the title, in as many pieces as its own dashes made of it
  const k = artist ? parts.findIndex((_, i) => i > 0 && slug(parts.slice(0, i).join(' ')) === slug(artist)) : parts.length > 1 ? 1 : -1
  if (k > 0) {
    const first = parts.splice(0, k).join(' - ')
    artist ||= first
  }
  const mark = EDITION.exec(f.dir)?.[1].toLowerCase().replace(/(?:es|ed|s)$/, '')
  if (album && mark && !EDITION.test(album)) album += ` (${mark})`
  return {
    ...r,
    album: f.dir ? album : '',
    artist,
    title: parts.join(' - '),
    no: own.no,
    disc: f.disc,
    copy: [r.net, r.id, f.copy || r.folder].join('\n'),
    year: found.year ?? null
  }
}

/* ------------------------------------------------------------------ copies */

const better = (a, b) => RANK[qualityOf(b.ext, b.bitrate)] - RANK[qualityOf(a.ext, a.bitrate)]

/** One person's files of one thing, each song once (the better file where one folder has it twice). */
function copyOf (rows, key = rows[0].copy) {
  const songs = new Map()
  for (const r of rows) {
    const t = slug(r.title) || `no-${r.no ?? r.name}`
    let key = t
    // the same title under another number, or on another disc, is another song
    const other = had => (had.no != null && r.no != null && had.no !== r.no) || (had.disc != null && r.disc != null && had.disc !== r.disc)
    for (let i = 2; i <= COPY_LIMITS.files && songs.has(key) && other(songs.get(key)); i++) key = `${t}#${i}`
    const had = songs.get(key)
    if (!had || better(had, r) > 0) songs.set(key, { ...r, song: key })
  }
  const files = [...songs.values()].sort((a, b) => (a.disc ?? 0) - (b.disc ?? 0) || (a.no ?? 1000) - (b.no ?? 1000) || order(a.song, b.song))
    .slice(0, COPY_LIMITS.files)
  const [one] = files
  const known = k => files.map(f => f[k]).filter(v => v != null)
  return {
    // what stays the same while more of it arrives: the network, the person and the folder
    key,
    net: one.net,
    from: one.from,
    fromName: one.who,
    folders: [...new Set(files.map(f => f.folder).filter(Boolean))],
    files: files.map(f => ({ file: f.file, name: f.name, title: f.title, song: f.song, no: f.no, disc: f.disc, size: f.size, ext: f.ext, bitrate: f.bitrate, duration: f.duration, rate: f.rate, depth: f.depth, folder: f.folder })),
    songs: files.length,
    // a copy is as good as its worst song
    quality: files.map(f => qualityOf(f.ext, f.bitrate)).reduce((a, b) => RANK[b] < RANK[a] ? b : a),
    size: files.reduce((n, f) => n + f.size, 0),
    lines: one.lines,
    free: files.some(f => f.free === false) ? false : files.every(f => f.free === true) ? true : null,
    queue: known('queue').length ? Math.max(...known('queue')) : null,
    speed: known('speed').length ? Math.min(...known('speed')) : null,
    checked: files.every(f => f.checked)
  }
}

// [can it start, how long the line]: now; a line of a known length; a line; nothing said
function start (c) {
  if (!c.lines || c.free === true) return [0, 0]
  if (c.queue != null) return [1, c.queue]
  return [c.free === false ? 2 : 3, 0]
}

/**
 * Which copy comes first: more songs, the better sound ('high': high quality is enough, so full is no better), what can start
 * now and the shorter line, what can be checked, the faster person; then the names, so that the order never changes.
 */
export function copyOrder (want = 'best') {
  const sound = c => want === 'high' ? Math.min(RANK[c.quality], RANK.high) : RANK[c.quality]
  return (a, b) => {
    const [s, t] = [start(a), start(b)]
    return b.songs - a.songs || sound(b) - sound(a) || s[0] - t[0] || s[1] - t[1] || b.checked - a.checked ||
      (b.speed ?? 0) - (a.speed ?? 0) || order(a.net, b.net) || order(a.fromName, b.fromName) || order(a.files[0].name, b.files[0].name) || order(a.files[0].file, b.files[0].file)
  }
}

/* ------------------------------------------------------------------ groups */

const groupBy = (list, keyOf) => {
  const out = new Map()
  for (const x of list) {
    const k = keyOf(x)
    const at = out.get(k)
    if (at) at.push(x)
    else out.set(k, [x])
  }
  return out
}

/** Rows by artist and name; those with no artist join the only artist that has the same name. */
function byName (rows, nameOf) {
  const groups = groupBy(rows, r => `${slug(r.artist)}\n${slug(nameOf(r)) || nameOf(r)}`)
  const artists = groupBy([...groups.keys()].filter(k => !k.startsWith('\n')), k => k.slice(k.indexOf('\n')))
  for (const [key, list] of [...groups]) {
    const named = key.startsWith('\n') && artists.get(key)
    if (named?.length === 1) { groups.get(named[0]).push(...list); groups.delete(key) }
  }
  return groups
}

// the spelling most rows have; of two as frequent, the first in order, so capitals before small letters
function usual (values) {
  let best = ''
  let n = 0
  for (const [v, list] of groupBy(values.filter(Boolean), v => v)) if (list.length > n || (list.length === n && v < best)) { best = v; n = list.length }
  return best
}

const peopleOf = copies => new Set(copies.map(c => `${c.net}\n${c.from || c.fromName}`)).size
const shown = (a, b) => b.people - a.people || RANK[b.pick.quality] - RANK[a.pick.quality] || order(a.key, b.key)

/**
 * How many songs "all the songs" means, and each copy's `songs` of them. With three people or more only a song that two of them
 * have counts, so that one folder with extra files under the album's name does not come first; else the fullest copy.
 */
function countShared (copies) {
  if (peopleOf(copies) >= 3) {
    const holders = new Map() // song -> who has it
    for (const c of copies) {
      for (const f of c.files) {
        if (!holders.has(f.song)) holders.set(f.song, new Set())
        holders.get(f.song).add(`${c.net}\n${c.from || c.fromName}`)
      }
    }
    const shared = new Set([...holders].filter(([, who]) => who.size > 1).map(([song]) => song))
    if (shared.size) {
      for (const c of copies) c.songs = c.files.filter(f => shared.has(f.song)).length
      return shared.size
    }
  }
  return Math.max(...copies.map(c => c.songs))
}

/**
 * answers: [{ net, items, lines }] — one for each network asked; lines: false where the network has no lines to wait in.
 * -> { albums, songs, cut, other }. An album has { key, artist, title, year, of, people, copies, pick }; a song
 * { key, artist, title, album, duration, people, copies, pick }. copies are in the order of copyOrder, pick is the first.
 * of: the songs that "all the songs" means (countShared). cut: rows past the limit. other: rows that are no song.
 */
export function groupCopies (answers, { want = 'best' } = {}) {
  const kept = []
  let other = 0
  for (const a of Array.isArray(answers) ? answers : []) {
    if (!isObj(a) || !Array.isArray(a.items)) continue
    const net = text(a.net, 16)
    for (const item of a.items) {
      const r = read(item, net, a.lines !== false)
      if (r) kept.push({ r, key: rowKey(r) })
      else other++
    }
  }
  kept.sort((a, b) => order(a.key, b.key))
  const cut = Math.max(0, kept.length - COPY_LIMITS.rows)
  const rows = kept.slice(0, COPY_LIMITS.rows).map(x => place(x.r))
  const copiesOf = list => [...groupBy(list, r => r.copy).values()].map(l => copyOf(l))

  const albums = []
  const loose = rows.filter(r => !r.album)
  for (const [key, list] of byName(rows.filter(r => r.album), r => r.album)) {
    const copies = copiesOf(list)
    // nobody has two songs of it: these are songs, whatever their folders are called
    if (Math.max(...copies.map(c => c.songs)) < 2) { for (const r of list) loose.push(r); continue }
    const of = countShared(copies)
    copies.sort(copyOrder(want))
    albums.push({ key, artist: usual(list.map(r => r.artist)), title: usual(list.map(r => r.album)), year: Number(usual(list.map(r => r.year && String(r.year)))) || null, of, people: peopleOf(copies), copies, pick: copies[0] })
  }
  const songs = []
  for (const [key, list] of byName(loose, r => r.title)) {
    // each file is a copy of the song by itself: a person who has it twice has two
    const copies = list.map(r => copyOf([r], `${r.copy}\n${r.name}`)).sort(copyOrder(want))
    const lengths = list.map(r => r.duration).filter(d => d != null).sort((a, b) => a - b)
    songs.push({ key, artist: usual(list.map(r => r.artist)), title: usual(list.map(r => r.title)), album: usual(list.map(r => r.album)), duration: lengths[lengths.length >> 1] ?? null, people: peopleOf(copies), copies, pick: copies[0] })
  }
  return { albums: albums.sort(shown), songs: songs.sort(shown), cut, other }
}

/* ------------------------------------------------------------------ words */

const ordinal = n => n + (n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th')

/** "all 11 songs", "8 of 9 songs"; nothing where there is one song. */
export const songsWords = (n, of) => n < of ? `${n} of ${of} songs` : of > 1 ? `all ${of} songs` : ''

/** "can start now", "starts at once" (no lines there), "7th in line"; nothing where the network did not say. */
export function startWords (c) {
  if (!c.lines) return 'starts at once'
  if (c.free === true) return 'can start now'
  return c.queue == null ? '' : c.queue ? `${ordinal(c.queue + 1)} in line` : 'next in line'
}

/** Why this copy, in the order of the line under an album: sound, songs, start, check. */
export const copyWords = (c, of = c.songs) => [QUALITY_WORDS[c.quality], songsWords(c.songs, of), startWords(c), c.checked ? 'checked on arrival' : ''].filter(Boolean)

/** The files' own facts, where all agree: "FLAC, as on a CD", "MP3, 320 kbit/s", "MP3". Nothing for mixed endings. */
export function formatWords (c) {
  const same = k => c.files.every(f => f[k] === c.files[0][k]) ? c.files[0][k] : null
  const ext = same('ext')
  if (!ext) return ''
  const name = ext.toUpperCase()
  if (!LOSSLESS.has(ext)) return same('bitrate') ? `${name}, ${same('bitrate')} kbit/s` : name
  // finer: at least a CD's in both, and more in one
  if (c.files.every(f => f.rate >= 44100 && f.depth >= 16 && (f.rate > 44100 || f.depth > 16))) return `${name}, finer than a CD`
  return same('rate') === 44100 && same('depth') === 16 ? `${name}, as on a CD` : name
}
