// The catalog: movies, shows -> seasons -> episodes, artists -> albums -> tracks, books -> chapters, built from the
// library's entries and their derived file metadata (f.m). Pure and never stored: it is rebuilt
// whenever the library changes, so a removed torrent disappears from every group at once.
//
// A Ref is { h, i }: torrent hash + file index. Items keep `refs` (every file that makes them up).
import { slug, sortTitle, subtitlesFor, applyOverride, discNo } from './naming.js'
import { clean, RX, extOf, encodingOrder } from './infer.js'
import { chapterOrder, chapterTitle, realChapters, bookMarks, fillLengths, bookProgress, UNKNOWN_AUTHOR } from './books.js'
import { validPick } from './matchpick.js'
import { APART, readState, spokenLang, textOrder, UNREAD } from './texts.js'

export { applyOverride }
export const UNKNOWN_SHOW = 'Unknown show'
export const UNKNOWN_ARTIST = 'Unknown artist'
export const VARIOUS = 'Various Artists'

const ORDER = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }) // made once: a list of thousands is sorted with it
export const natural = (a, b) => ORDER.compare(String(a ?? ''), String(b ?? ''))
const resN = r => parseInt(r, 10) || 0
const push = (map, k, v) => { if (!map.has(k)) map.set(k, []); map.get(k).push(v) }
const refKey = (h, i) => h + ':' + i
const minOf = xs => Math.min(...xs)
const maxOf = xs => xs.length ? Math.max(...xs) : 0
// why an item may be filed wrongly (naming.js sets m.unsure; review.js lists them): nothing once the user edited
// any of its files or said it is fine as it is (any override)
const unsureOf = list => list.some(x => x.m.override) ? [] : [...new Set(list.flatMap(x => x.m.unsure || []))]

// opts.skip(e, f): true for a file a plugin's media type has claimed (plugin-registry.js); it then
// shows only in that plugin's tab. opts.info(bookId, pick): what was looked up about a book (bookinfo.js) for the
// work picked by hand (or automatically, without one), or null.
// opts.media(kind, item): the same for a movie, show or album (mediainfo.js).
// opts.prefer(ref): true for a file the library holds (sources.js canAct): with other bridges' lists merged in,
// the version of a movie, episode or book that is here comes first, so play, share, its picture and length are this one's.
// opts.cover(h, i): true when that file's picture is its own cover, not a frame (library.js isCover).
// opts.read(h, i): what is kept of reading that file (markstore.js read), or null.
export function build (entries, opts = {}) {
  const prefer = opts.prefer || null
  const cover = opts.cover || null
  const cat = { movies: [], shows: [], artists: [], albums: [], books: [], collections: [], others: [], byId: new Map(), byRef: new Map(), entries: new Map() }
  const movieGroups = new Map(); const showGroups = new Map(); const extras = []; const tracks = []; const chapters = []; const texts = []
  for (const e of entries || []) {
    if (!e?.files) continue
    cat.entries.set(e.h, e)
    e.files.forEach((f, i) => {
      const m = f.m
      if (!m || m.sample || opts.skip?.(e, f)) return
      const x = { e, f, i, m }
      if (m.kind === 'video') {
        if (m.type === 'movie') push(movieGroups, movieKey(m, e.h, i), x)
        else if (m.type === 'episode') push(showGroups, showKey(m, e), x)
        else if (m.type === 'extra') extras.push(x)
        else other(cat, x)
      } else if (m.kind === 'audio' && m.type === 'track') tracks.push(x)
      else if (m.kind === 'audio' && m.type === 'chapter') chapters.push(x)
      else if (m.type === 'ebook') texts.push(x)
    })
  }
  mergeUndated(movieGroups, list => slug(list[0].m.title))
  for (const [id, list] of movieGroups) add(cat, 'movie', movie(id, list, prefer, cover))
  mergeUndated(showGroups, list => slug(list[0].m.show))
  for (const [id, list] of showGroups) add(cat, 'show', show(id, list, prefer, cover))
  for (const x of extras) attachExtra(cat, x)
  music(cat, tracks, prefer, cover)
  books(cat, chapters, texts, opts, prefer)
  collections(cat, movieGroups)
  art(cat)
  // a looked-up cover only where neither the files nor the torrent have a picture, unless the user chose it
  for (const b of cat.books) {
    const own = b.th
    b.th = pictureOf('book', own, b.info, b)
    // a cover of a book to read, and one that was looked up, is upright; the square one is the recording's own
    if (b.forms.read) b.up = !b.forms.listen || !b.th || b.th !== b.heardTh
    if (b.info) b.pic = { own, looked: lookedPicture(b.info) }
  }
  if (opts.media) lookedUp(cat, opts.media)
  return cat
}

// The first of these files ({ e, f, i }) with a picture, and whether that picture is the file's own cover.
function ownPic (xs, cover) {
  // a known cover before a frame, whichever part or file it belongs to
  const x = xs.find(x => x?.f.th && cover?.(x.e.h, x.i)) || xs.find(x => x?.f.th)
  return { th: x?.f.th, cover: !!x && !!cover?.(x.e.h, x.i) }
}
// The source an item's files chose (library.js setSource), the first that says one.
const useOf = list => list.map(x => x.m.use).find(Boolean)
/** The work an item's files were matched with by hand (library.js setPick): the first pick of its own kind. */
export const pickOf = (kind, list) => list.map(x => x.m.pick).find(p => validPick(kind, p))
// a pick means "show what was looked up", unless the user said otherwise
const chosen = (kind, list) => {
  const pick = pickOf(kind, list)
  return { use: useOf(list) || (pick ? 'looked' : undefined), pick }
}

/** The picture a lookup found (mediainfo.js): a small copy kept here, else a poster's checked address. */
export const lookedPicture = info => info?.th || info?.poster || undefined
/**
 * The picture a film, show, album or book shows. own: what the files or the torrent gave (an attached cover,
 * poster.jpg, or a frame captured while it played). use: the user's choice ('own' | 'looked'), which wins.
 * Without one, an album or a book keeps its own picture first; a film or a show its own only when it is known
 * to be a cover (cover: library.js tc), else the looked-up poster goes before a frame.
 */
export function pictureOf (kind, own, info, { use, cover } = {}) {
  const looked = lookedPicture(info)
  if (use === 'looked') return looked || own || undefined
  if (use === 'own' || cover || kind === 'album' || kind === 'book') return own || looked || undefined
  return looked || own || undefined
}
/**
 * A "continue" tile's picture. file: the playing file's own picture (often a frame). An episode shows its
 * show's poster and a film its own, before that frame; anything else keeps the file's, then the item's.
 */
export function deckPicture ({ file, item, show }) {
  const top = show || (item?.kind === 'movie' ? item : null)
  // what the item's page shows (pictureOf decided it: its own cover may go before the poster)
  const looked = lookedPicture(top?.info)
  return (looked && (top.th || looked)) || file || item?.th || show?.th || undefined
}

/**
 * The picture the audio dock and the full-screen player show. A book: its cover (the book's page picks it; the
 * recording's own, which is square, when the page shows the one of the book to read), else the file's. A track: its own cover, else its album's as the album page shows it (pictureOf: the album's own, else the
 * looked-up one, for every track of it), else the torrent's. hit: the catalog's byRef entry for the file.
 */
export function dockPicture ({ book, file, hit, entry }) {
  if (book) return book.heardTh || book.th || file?.th || undefined
  return file?.th || (hit?.kind === 'album' ? hit.item.th : undefined) || entry?.th || undefined
}

// What was looked up about films, shows and albums (mediainfo.js), and its picture (pictureOf).
function lookedUp (cat, media) {
  for (const [kind, list] of [['movie', cat.movies], ['show', cat.shows], ['album', cat.albums]]) {
    for (const item of list) {
      const info = media(kind, item)
      if (!info) continue
      item.info = info
      const own = item.th
      item.th = pictureOf(kind, own, info, item)
      // both sides, for the choice between them (infosource.js sourceChoice)
      item.pic = { own, looked: lookedPicture(info) }
      // its own picture stays known: drawn under a poster that is only an address, it shows when that cannot load
      if (own && own !== item.th) item.ownTh = own
    }
  }
  for (const a of cat.artists) if (!a.th) a.th = a.albums.map(al => al.th).find(Boolean)
  // a collection shows its first film's picture, now that a poster may have taken that film's place
  for (const c of cat.collections) {
    c.th = c.movies.map(mv => mv.th).find(Boolean) || c.th
    const own = c.movies.find(mv => mv.th === c.th)?.ownTh
    if (own) c.ownTh = own
  }
}

function add (cat, kind, item) {
  cat[kind + 's'].push(item)
  cat.byId.set(kind + ':' + item.id, item)
  for (const r of item.refs || []) cat.byRef.set(refKey(r.h, r.i), { kind, item })
}
function other (cat, x) {
  const item = { kind: 'other', id: refKey(x.e.h, x.i), title: x.m.extraTitle || x.m.title || x.f.p, ref: { h: x.e.h, i: x.i }, refs: [{ h: x.e.h, i: x.i }], th: x.f.th, size: x.f.l, added: x.e.added, ...play([x]) }
  cat.others.push(item)
  cat.byRef.set(refKey(x.e.h, x.i), { kind: 'other', item })
}

export const find = (cat, kind, id) => cat?.byId.get(kind + ':' + id) || null
export const refOf = (cat, h, i) => cat?.byRef.get(refKey(h, i)) || null
/** The first catalog (cats, in order; any may be null) that knows the item. */
export const findIn = (cats, kind, id) => cats.reduce((hit, c) => hit || find(c, kind, id), null)

const HELD_KINDS = new Set(['movie', 'show', 'album', 'book'])
/**
 * The film, show, album or book a torrent holds, for its tile on a linked library's page: the item of its first
 * file the catalog files as one (an episode gives its show). -> { kind, item } | null (nothing the catalog files)
 */
export function torrentItem (cat, e) {
  const n = e?.files?.length || 0
  for (let i = 0; i < n; i++) {
    const hit = cat?.byRef.get(refKey(e.h, i))
    if (hit?.kind === 'episode') return { kind: 'show', item: hit.show }
    if (hit && HELD_KINDS.has(hit.kind)) return { kind: hit.kind, item: hit.item }
  }
  return null
}

/* -------------------------------------------------------------- play state */

export const ON_DECK_MIN_SECONDS = 60 // a minute in; less than that was probably a misclick
const FINISHED = 0.9
/** A resume point worth offering: a minute in, not at the end. */
export const inProgress = p => !!p && p.t >= ON_DECK_MIN_SECONDS && !(p.d > 0 && p.t >= FINISHED * p.d)

// watched: any file watched. progress: the latest resume point. lastPlayed: latest of either.
function play (xs) {
  let watched = false; let progress = null; let lastPlayed = 0
  for (const { e, i } of xs) {
    const w = e.w?.[i]
    if (w) { watched = true; lastPlayed = Math.max(lastPlayed, w) }
    const p = e.pos?.[i]
    if (p) {
      lastPlayed = Math.max(lastPlayed, p[2] || 0)
      if (!progress || (p[2] || 0) > progress.at) progress = { ref: { h: e.h, i }, t: p[0], d: p[1], at: p[2] || 0 }
    }
  }
  return { watched, progress, lastPlayed }
}

// A film in parts whose parts come in several formats: each format is a version of its own and holds every part, a
// missing one taken from the format that plays best. Files that do not say this clearly (a part twice in one format,
// no number) stay one stack.
function partVersions (xs) {
  const byFormat = new Map()
  for (const x of xs) push(byFormat, x.m.fmt, x)
  const clear = [...byFormat.values()].every(own => own.every(x => x.m.part && x.m.fmt) && new Set(own.map(x => x.m.part)).size === own.length)
  if (byFormat.size < 2 || !clear) return [{ xs }]
  const best = [...xs].sort((a, b) => encodingOrder(a.f, b.f))
  const nums = [...new Set(xs.map(x => x.m.part))]
  const out = new Map() // the files a version plays -> it: two formats that would play the same are one
  // of two formats that play the same, the one that has more of it, or its first part, names the version
  const first = own => Math.min(...own.map(x => x.m.part))
  for (const own of [...byFormat.values()].sort((a, b) => b.length - a.length || first(a) - first(b))) {
    const all = nums.map(n => own.find(x => x.m.part === n) || best.find(x => x.m.part === n))
    const k = all.map(x => x.i).join()
    if (!out.has(k)) out.set(k, { xs: all, own })
  }
  return [...out.values()]
}

// Files of one movie or episode -> versions; split parts of one release stack into one version.
// prefer: see build; a version here goes before any other, then the best first
const hereFirst = (prefer, a, b) => prefer ? !!prefer(b.parts[0]) - !!prefer(a.parts[0]) : 0
function versions (list, prefer = null) {
  const byKey = new Map()
  for (const x of list) push(byKey, x.e.h + '|' + (x.m.stack ?? x.i), x)
  const sets = [...byKey.values()].flatMap(xs => xs.some(x => x.m.fmt) ? partVersions(xs) : [{ xs }])
  const out = sets.map(({ xs, own }) => {
    xs.sort((a, b) => (a.m.part || 0) - (b.m.part || 0) || natural(a.f.p, b.f.p))
    const m = xs[0].m
    // one film's formats in one torrent share this
    const formats = own ? xs[0].e.h + '|' + m.stack : m.enc == null || m.stack != null ? undefined : xs[0].e.h + '|' + m.enc
    return {
      ...(formats ? { formats, path: (own || xs)[0].f.p } : {}),
      parts: xs.map(x => ({ h: x.e.h, i: x.i })),
      resolution: m.resolution,
      source: m.source,
      vcodec: m.vcodec,
      hdr: m.hdr,
      label: m.version,
      size: xs.reduce((s, x) => s + (x.f.l || 0), 0),
      dur: xs.reduce((s, x) => s + (x.m.dur || 0), 0) || undefined,
      subs: subtitlesFor(xs[0].e.files, xs[0].i).map(s => ({ ...s, h: xs[0].e.h }))
    }
  }).sort((a, b) => hereFirst(prefer, a, b) || resN(b.resolution) - resN(a.resolution) || b.size - a.size)
  // among the formats of one film, a whole one a browser plays takes the first of the places they hold together
  const groups = new Map()
  for (const v of out) if (v.formats) push(groups, v.formats, v)
  for (const vs of groups.values()) {
    const places = vs.map(v => out.indexOf(v))
    const file = v => ({ p: v.path, l: v.size })
    if (vs.length > 1) for (const v of vs) v.label ||= extOf(v.path).toUpperCase()
    vs.sort((a, b) => b.parts.length - a.parts.length || encodingOrder(file(a), file(b)))
    places.forEach((n, k) => { out[n] = vs[k] })
    for (const v of vs) { delete v.path; if (vs.length < 2) delete v.formats }
  }
  return out
}

/* ------------------------------------------------------------------ movies */

function movieKey (m, h, i) {
  const ed = m.edition ? '~' + slug(m.edition) : ''
  if (m.ids?.tmdb) return 'tmdb-' + m.ids.tmdb + ed
  if (m.ids?.imdb) return 'imdb-' + m.ids.imdb + ed
  const s = slug(m.title)
  return (s ? s + '~' + (m.year ?? '') : refKey(h, i)) + ed
}

// An undated group joins the one dated group with the same name, never one of several.
function mergeUndated (groups, base) {
  const key = list => base(list) + '|' + slug(list[0].m.edition)
  const dated = new Map()
  for (const [k, list] of groups) if (yearOf(list) && base(list)) push(dated, key(list), k)
  for (const [k, list] of [...groups]) {
    if (yearOf(list) || !base(list)) continue
    const target = dated.get(key(list))
    if (target?.length === 1) { groups.get(target[0]).push(...list); groups.delete(k) }
  }
}
const yearOf = list => list.map(x => x.m.type === 'movie' ? x.m.year : x.m.showYear).find(Boolean)

function movie (id, list, prefer, cover) {
  const rep = [...list].sort((a, b) => !!b.m.year - !!a.m.year || b.f.l - a.f.l)[0].m
  const vs = versions(list, prefer)
  const pic = ownPic(vs.flatMap(v => v.parts).map(r => list.find(x => x.e.h === r.h && x.i === r.i)), cover)
  return {
    kind: 'movie',
    id,
    title: rep.title,
    sortTitle: sortTitle(rep.title),
    year: rep.year,
    edition: rep.edition,
    ids: Object.assign({}, ...list.map(x => x.m.ids || {})),
    versions: vs,
    extras: [],
    refs: list.map(x => ({ h: x.e.h, i: x.i })),
    th: pic.th,
    cover: pic.cover,
    ...chosen('movie', list),
    yearSaid: list.some(x => x.m.yearSaid),
    added: minOf(list.map(x => x.e.added || 0)),
    dur: vs.map(v => v.dur).find(Boolean),
    collection: null,
    // what a source said about the film (summary, genres, ...), when one supplied its metadata
    about: list.map(x => x.m.about).find(Boolean) || null,
    unsure: unsureOf(list),
    ...play(list)
  }
}

/* ------------------------------------------------------------------- shows */

function showKey (m, e) {
  if (m.ids?.tvdb) return 'tvdb-' + m.ids.tvdb
  if (m.ids?.tmdb) return 'tmdb-' + m.ids.tmdb
  const s = slug(m.show)
  return s ? s + (m.showYear ? '~' + m.showYear : '') : e.h
}

function show (id, list, prefer, cover) {
  const rep = list.find(x => x.m.show && x.m.showYear) || list.find(x => x.m.show) || list[0]
  const eps = new Map()
  for (const x of list) push(eps, x.m.date ? 'd' + x.m.date : x.m.season + '~' + x.m.episode, x)
  const episodes = [...eps].map(([k, xs]) => {
    const m = xs.find(x => x.m.epTitle)?.m || xs[0].m
    const vs = versions(xs, prefer)
    const pic = ownPic(xs, cover)
    return {
      kind: 'episode',
      id: id + '/' + k,
      showId: id,
      season: m.season,
      episode: m.episode,
      episodeEnd: m.episodeEnd,
      abs: m.abs,
      date: m.date,
      title: m.epTitle,
      versions: vs,
      refs: xs.map(x => ({ h: x.e.h, i: x.i })),
      th: pic.th,
      cover: pic.cover,
      added: minOf(xs.map(x => x.e.added || 0)),
      dur: vs.map(v => v.dur).find(Boolean),
      span: m.episodeEnd > m.episode ? m.episodeEnd - m.episode + 1 : 1,
      ...play(xs)
    }
  }).sort(episodeOrder)
  const seasons = new Map()
  for (const ep of episodes) push(seasons, ep.season, ep)
  const s = {
    kind: 'show',
    id,
    title: rep.m.show || UNKNOWN_SHOW,
    sortTitle: sortTitle(rep.m.show || UNKNOWN_SHOW),
    year: rep.m.showYear,
    ids: Object.assign({}, ...list.map(x => x.m.ids || {})),
    seasons: [...seasons].map(([n, episodes]) => ({ n, episodes })),
    episodes,
    dated: episodes.every(ep => ep.date),
    absolute: episodes.every(ep => ep.abs != null),
    extras: [],
    refs: list.map(x => ({ h: x.e.h, i: x.i })),
    th: (episodes.find(ep => ep.th && ep.cover) || episodes.find(ep => ep.th))?.th,
    cover: episodes.some(ep => ep.th && ep.cover),
    ...chosen('show', list),
    added: minOf(list.map(x => x.e.added || 0)),
    addedLatest: maxOf(list.map(x => x.e.added || 0)),
    lastPlayed: maxOf(episodes.map(ep => ep.lastPlayed)),
    unsure: unsureOf(list),
    counts: {
      episodes: episodes.reduce((n, ep) => n + ep.span, 0),
      unwatched: episodes.reduce((n, ep) => n + (ep.watched ? 0 : ep.span), 0)
    }
  }
  s.watched = s.counts.unwatched === 0
  return s
}

// Seasons ascending with specials (season 0) last; date-based episodes by date.
export function episodeOrder (a, b) {
  const sa = a.season === 0 ? Infinity : a.season
  const sb = b.season === 0 ? Infinity : b.season
  return sa - sb || natural(a.date, b.date) || (a.episode ?? 0) - (b.episode ?? 0)
}

// Index a byRef entry under each episode, so refOf finds the episode, not just the show.
function indexEpisodes (cat) {
  for (const s of cat.shows) {
    for (const ep of s.episodes) {
      cat.byId.set('episode:' + ep.id, ep)
      for (const r of ep.refs) cat.byRef.set(refKey(r.h, r.i), { kind: 'episode', item: ep, show: s })
    }
  }
}

/* ------------------------------------------------------------------ extras */

function attachExtra (cat, x) {
  let owner = null
  if (x.m.ownerIdx != null) {
    const hit = cat.byRef.get(refKey(x.e.h, x.m.ownerIdx))?.item // a movie or a show
    if (hit?.extras) owner = hit
  }
  if (!owner && x.m.title) owner = find(cat, 'movie', movieKey({ ...x.m, edition: undefined }, x.e.h, x.i))
  const ref = { h: x.e.h, i: x.i }
  if (!owner) return other(cat, x)
  owner.extras.push({ ref, type: x.m.extra, title: x.m.extraTitle || x.m.title })
  cat.byRef.set(refKey(x.e.h, x.i), { kind: 'extra', item: owner })
}

/* ------------------------------------------------------------------- music */

// Music: an album is one artist's album, whatever torrents it came from. Each recording (a torrent's folder,
// or one format in it) is a version: the album shows and plays the one last played, else lossless, else the
// largest. Tracks of two recordings are never mixed.
export const LOSSLESS = new Set(['FLAC', 'ALAC', 'WAV', 'APE', 'AIFF', 'AIF', 'WV'])
const LONG_TRACKS = 30 // more files than this on one disc ...
const LONG_MEDIAN = 10 * 1024 * 1024 // ... each this large, or ...
const LONG_SECONDS = 5 * 3600 // ... this long in all, by the tags: more like a book than an album
function music (cat, tracks, prefer, cover) {
  // Pass 1: one torrent's tracks of one album decide together whether it is a compilation
  // and whose album it is, so a guest artist on one track does not split the album.
  const folders = new Map()
  for (const x of tracks) push(folders, x.e.h + '|' + slug(x.m.album), x)
  const albums = new Map()
  for (const list of folders.values()) {
    const comp = list.some(x => x.m.comp) || (!list.some(x => x.m.albumArtistTag) && new Set(list.map(x => slug(x.m.artist)).filter(Boolean)).size >= 3)
    const artist = comp
      ? VARIOUS
      : list.find(x => x.m.albumArtistTag)?.m.albumArtist || list.find(x => x.m.albumArtist)?.m.albumArtist || mostCommon(list.map(x => x.m.artist)) || UNKNOWN_ARTIST
    for (const x of list) push(albums, slug(artist) + '~' + slug(x.m.album), { ...x, artist, comp })
  }
  const artists = new Map()
  const comps = []
  for (const [id, list] of albums) {
    const rep = list[0]
    // a recording this device holds goes first (other bridges' lists merged in), then as said above
    const versions = recordings(list).map(albumVersion).sort((a, b) =>
      hereFirst(prefer, a, b) || b.lastPlayed - a.lastPlayed || LOSSLESS.has(b.ext) - LOSSLESS.has(a.ext) || b.size - a.size)
    const v = versions[0]
    const artistId = slug(rep.artist) || 'unknown'
    const album = {
      kind: 'album',
      id,
      artistId,
      artist: rep.artist,
      title: rep.m.album,
      sortTitle: sortTitle(rep.m.album),
      year: list.map(x => x.m.year).find(Boolean),
      genre: list.map(x => x.m.genre).find(Boolean),
      compilation: rep.comp,
      versions,
      discs: v.discs,
      tracks: v.tracks,
      dur: v.dur,
      durEst: v.durEst,
      refs: list.map(x => ({ h: x.e.h, i: x.i })),
      th: list.map(x => x.f.th).find(Boolean),
      cover: ownPic(list, cover).cover,
      ...chosen('album', list),
      yearSaid: list.some(x => x.m.yearSaid),
      added: minOf(list.map(x => x.e.added || 0)),
      ...play(list)
    }
    album.unsure = albumUnsure(album, list)
    add(cat, 'album', album)
    if (album.compilation) comps.push(album)
    if (!artists.has(artistId)) artists.set(artistId, { kind: 'artist', id: artistId, name: rep.artist, sortTitle: sortTitle(rep.artist), albums: [], appearsOn: [], added: album.added, lastPlayed: 0 })
    const a = artists.get(artistId)
    a.albums.push(album)
    a.added = Math.min(a.added, album.added)
    a.lastPlayed = Math.max(a.lastPlayed, album.lastPlayed)
  }
  // a compilation is also on the page of each artist who has albums of their own and a track on it
  for (const al of comps) {
    for (const k of new Set(al.tracks.map(t => slug(t.artist)).filter(Boolean))) {
      const a = artists.get(k)
      if (a && a.id !== al.artistId && !a.appearsOn.includes(al)) a.appearsOn.push(al)
    }
  }
  for (const a of artists.values()) {
    const order = (x, y) => (x.year || 0) - (y.year || 0) || natural(x.sortTitle, y.sortTitle)
    a.albums.sort(order)
    a.appearsOn.sort(order)
    a.th = a.albums.map(al => al.th).find(Boolean)
    a.albumIds = a.albums.map(al => al.id)
    cat.artists.push(a)
    cat.byId.set('artist:' + a.id, a)
  }
}

// One album's files -> its recordings: per torrent and folder (disc folders are part of it); a folder that
// holds the album in two formats, each with several files, is two. Discs that came apart (disc 1 in one
// torrent, disc 2 in another, in one format) are one recording again.
function recordings (list) {
  const units = new Map()
  for (const x of list) push(units, x.e.h + '|' + albumHome(x.f.p), x)
  const split = [...units.values()].flatMap(xs => {
    const byExt = new Map()
    for (const x of xs) push(byExt, extOf(x.f.p), x)
    return byExt.size > 1 && [...byExt.values()].every(g => g.length > 1) ? [...byExt.values()] : [xs]
  })
  const out = []
  for (const xs of split) {
    const discs = new Set(xs.map(x => x.m.disc))
    const joins = !discs.has(undefined) && out.find(g => g.numbered && g.ext === extOf(xs[0].f.p) && ![...discs].some(d => g.discs.has(d)))
    if (joins) { joins.xs.push(...xs); for (const d of discs) joins.discs.add(d) } else out.push({ xs, discs, numbered: !discs.has(undefined), ext: extOf(xs[0].f.p) })
  }
  return out.map(g => g.xs)
}
const albumHome = p => {
  const dirs = p.split('/'); dirs.pop()
  while (dirs.length && (discNo(dirs[dirs.length - 1]) != null || /^bonus[\s._-]*(?:cd|dis[ck])?$/i.test(dirs[dirs.length - 1].trim()))) dirs.pop()
  return dirs.join('/')
}

function albumVersion (xs) {
  const discs = new Map()
  const seen = new Set()
  for (const x of [...xs].sort((a, b) => (a.m.track || 999) - (b.m.track || 999) || natural(a.f.p, b.f.p))) {
    const d = x.m.disc || 1
    const k = d + '~' + (x.m.track ?? '') + '~' + slug(x.m.title)
    if (seen.has(k)) continue // the same track twice in one folder
    seen.add(k)
    push(discs, d, { ref: { h: x.e.h, i: x.i }, track: x.m.track, title: x.m.title, artist: x.m.artist, dur: x.m.dur, disc: d, th: x.f.th, size: x.f.l || 0 })
  }
  const sorted = [...discs].sort((a, b) => a[0] - b[0])
  const tracks = sorted.flatMap(([, ts]) => ts)
  const lengths = trackLengths(tracks)
  const ds = sorted.map(([n, ts]) => ({ n, tracks: ts, ...lengthOf(ts.map(t => lengths[tracks.indexOf(t)])) }))
  return {
    parts: tracks.map(t => t.ref),
    discs: ds,
    tracks,
    ext: extOf(xs[0].f.p).toUpperCase(),
    size: xs.reduce((s, x) => s + (x.f.l || 0), 0),
    ...lengthOf(lengths),
    lastPlayed: play(xs).lastPlayed
  }
}
/**
 * Every track's length, the ones not read or played yet worked out from their sizes at the bit rate of the
 * ones that were (the files of one recording share it, as a book's do: books.js fillLengths): [{ dur, est }].
 */
export const trackLengths = tracks => fillLengths(tracks.map(t => ({ dur: t.dur, size: t.size })))
/**
 * The running time of tracks (trackLengths): { dur, durEst } with durEst when some of it is worked out, or
 * nothing while any is unknown, so that a sum of the few known lengths never passes for the whole.
 */
export function lengthOf (lengths) {
  if (!lengths.length || !lengths.every(l => l.dur > 0)) return {}
  const dur = lengths.reduce((s, l) => s + l.dur, 0)
  return lengths.some(l => l.est) ? { dur, durEst: true } : { dur }
}

// no-artist, singles, long (many large files on one disc, or hours of them: maybe a book)
// "long" goes by what was read only: a length worked out from sizes (lengthOf) could make an album of large
// lossless files look hours long when one track was played
const knownLength = tracks => tracks.reduce((n, t) => n + (t.dur > 0 ? t.dur : 0), 0)
function albumUnsure (al, list) {
  if (list.some(x => x.m.override)) return []
  const out = []
  if (al.artist === UNKNOWN_ARTIST) out.push('no-artist')
  if (al.title === '[Singles]') out.push('singles')
  const median = xs => { const s = xs.map(t => t.size).sort((a, b) => a - b); return s.length ? s[s.length >> 1] : 0 }
  if (al.discs.some(d => d.tracks.length > LONG_TRACKS && median(d.tracks) > LONG_MEDIAN) || knownLength(al.tracks) > LONG_SECONDS) out.push('long')
  return out
}
function mostCommon (xs) {
  const n = new Map()
  for (const x of xs) if (x) n.set(x, (n.get(x) || 0) + 1)
  return [...n].sort((a, b) => b[1] - a[1])[0]?.[0]
}

/* ------------------------------------------------------------------- books */

// Chapters of one title by one author are one book, whatever torrent they came from. Each recording
// (a torrent's folder, or one format in it) is a version: the book shows and resumes the one last
// listened to, else the best. Chapters of two recordings are never mixed.
//
// A book to read of the same title and author is the same book (texts.js): the recordings are what they are without it,
// and it stands beside them as `texts`. forms says which there are; `refs` are the files that are heard, and those that
// are read when there are only such (bookRefs has all).
function books (cat, chapters, written, { info: lookup, cover, read }, prefer) {
  const groups = new Map()
  for (const x of chapters) push(groups, x.m.bookId || refKey(x.e.h, x.i), x)
  const same = sameBooks(groups)
  const texts = beside(same, written)
  for (const [id, list] of same.out) {
    const units = new Map()
    for (const x of list) push(units, x.e.h + '|' + x.m.unit, x)
    const versions = [...units.values()].map(recording).sort((a, b) =>
      hereFirst(prefer, a, b) || b.lastPlayed - a.lastPlayed || (a.ext === 'OGG') - (b.ext === 'OGG') || (b.chapters.length > 1) - (a.chapters.length > 1) || b.size - a.size)
    const v = versions[0]
    const shown = list.find(x => x.e.h === v.parts[0].h && x.i === v.parts[0].i).m
    const first = k => shown[k] ?? list.find(x => x.m[k] != null)?.m[k]
    const progress = bookProgress(v.chapters)
    // the user's choice of source and the work picked by hand
    const { use, pick } = chosen('book', list)
    const info = lookup?.(id, pick) || null
    // names and tags give a recording's year; a book's is when it was first published. The user's word wins
    // (a bare override only says the book is fine as it is: what was looked up still counts)
    const said = shown.override && !shown.asIs
    // use: what was looked up first ('looked'), or the files' own year too ('own')
    // why it may be filed wrongly (books.js UNSURE); a lookup that found its author settles that one
    const unsure = list.some(x => x.m.override) ? [] : (shown.unsure || []).filter(k => k !== 'no-author' || !info?.author)
    const t = textsOf(texts.to.get(id), { prefer, cover, read })
    const more = k => first(k) ?? t.say[k]
    const th = list.map(x => x.f.th).find(Boolean)
    add(cat, 'book', {
      kind: 'book',
      id,
      title: first('book'),
      sortTitle: sortTitle(first('book')),
      author: (use === 'looked' && !said && info?.author) || first('author') || (!said && info?.author) || t.say.author || UNKNOWN_AUTHOR,
      series: more('series'),
      seriesIndex: first('series') ? first('seriesIndex') : more('seriesIndex'),
      narrator: shown.narrator, // this recording's reader, never another's
      year: said ? first('year') : use === 'own' ? first('year') ?? info?.year : info?.year ?? first('year'),
      // what the files themselves say, for the choice between them and a lookup (infosource.js sourceChoice)
      ownFields: { author: first('author'), year: first('year') },
      use,
      pick,
      about: list.map(x => x.m.about).find(Boolean) || null,
      info,
      versions,
      chapters: v.chapters,
      listed: v.listed, // its files are chapters worth listing, not just the pieces it came in
      marks: v.marks, // its chapters as the listener knows them (books.js bookMarks)
      dur: v.dur,
      refs: list.map(x => ({ h: x.e.h, i: x.i })),
      th: t.th || th,
      ...(t.texts.length && { heardTh: th }),
      added: minOf(list.map(x => x.e.added || 0)),
      progress,
      watched: progress.finished || t.reading.finished,
      lastPlayed: Math.max(v.lastPlayed, t.reading.at),
      unsure,
      forms: { listen: true, read: t.texts.length > 0 },
      lang: langHeard(list),
      ...t.part,
      last: t.reading.at > v.lastPlayed ? 'read' : v.lastPlayed ? 'listen' : null
    })
    index(cat, id, t)
    // a page open on a book that was joined to this one still finds it
    for (const w of [...same.was.get(id), ...texts.was.get(id) || []]) if (!cat.byId.has('book:' + w)) cat.byId.set('book:' + w, cat.byId.get('book:' + id))
  }
  // books there is nothing to hear of
  for (const [id, list] of texts.out) {
    const t = textsOf(list, { prefer, cover, read })
    const said = list.some(x => x.m.override && !x.m.asIs)
    const { use, pick } = chosen('book', list)
    const info = lookup?.(id, pick) || null
    add(cat, 'book', {
      kind: 'book',
      id,
      title: t.say.book,
      sortTitle: sortTitle(t.say.book),
      author: (use === 'looked' && !said && info?.author) || t.say.author || (!said && info?.author) || UNKNOWN_AUTHOR,
      series: t.say.series,
      seriesIndex: t.say.seriesIndex,
      year: said ? t.say.year : use === 'own' ? t.say.year ?? info?.year : info?.year ?? t.say.year,
      ownFields: { author: t.say.author, year: t.say.year },
      use,
      pick,
      about: null,
      info,
      versions: [],
      chapters: [],
      listed: false,
      marks: [],
      refs: t.part.textRefs,
      th: t.th,
      added: minOf(list.map(x => x.e.added || 0)),
      progress: bookProgress([]),
      watched: t.reading.finished,
      lastPlayed: t.reading.at,
      unsure: list.some(x => x.m.override) ? [] : [...new Set(list.flatMap(x => x.m.unsure || []))].filter(k => k !== 'no-author' || !(info?.author || t.say.author)),
      forms: { listen: false, read: true },
      lang: t.texts.map(x => x.lang).find(Boolean) || '',
      apart: list.some(x => x.e.ov?.[x.i]?.apart),
      ...t.part,
      last: t.reading.at ? 'read' : null
    })
    index(cat, id, t)
    for (const w of texts.was.get(id) || []) if (!cat.byId.has('book:' + w)) cat.byId.set('book:' + w, cat.byId.get('book:' + id))
  }
}
function index (cat, id, t) {
  const item = cat.byId.get('book:' + id)
  for (const r of t.part.textRefs ?? []) cat.byRef.set(refKey(r.h, r.i), { kind: 'book', item })
}
const langHeard = list => { for (const x of list) { const l = spokenLang({ p: x.f.p, m: x.m }); if (l) return l } return '' }

// The files of a book to read, as its page lists them (texts.js textOrder), how far it is read, and what they say of it.
function textsOf (list = [], { prefer, cover, read }) {
  const at = new Map(list.map(x => [refKey(x.e.h, x.i), x]))
  const texts = textOrder(list.map(({ e, f, i, m }) => {
    const ref = { h: e.h, i }
    const reading = read ? readState(read(e.h, i)) : UNREAD
    return {
      ref,
      ext: extOf(f.p).toLowerCase(),
      size: f.l || 0,
      title: m.book,
      unit: e.h + '|' + m.unit,
      lang: m.lang || '',
      th: f.th,
      cover: !!f.th && !!cover?.(e.h, i),
      here: !!prefer?.(ref),
      lock: !!f.x?.lk,
      fixed: !!f.x?.fl,
      how: m.how,
      reading,
      at: reading.at
    }
  }))
  const shown = texts.map(t => at.get(refKey(t.ref.h, t.ref.i)))
  const first = k => shown.map(x => x.m[k]).find(v => v != null && v !== '')
  const reading = texts[0]?.reading ?? UNREAD
  return {
    texts,
    reading,
    th: (texts.find(t => t.cover) || texts.find(t => t.th))?.th,
    say: { book: first('book'), author: first('author') || shown.map(x => x.m.override ? '' : x.f.x?.artist).find(Boolean), series: first('series'), seriesIndex: first('seriesIndex'), year: first('year') },
    part: texts.length ? { texts, reading, textRefs: texts.map(t => t.ref) } : {}
  }
}

/**
 * Which books to read stand beside which recordings. same: sameBooks()'s answer; written: the files that are read.
 * One book: joined in its torrent or by hand (texts.js), or the same title and author, or the same work picked by hand;
 * never by the last two when both say their language and it differs. -> { to: Map(recording's id -> files), out: the
 * others' groups, was: Map(id -> ids it also had) }. Each file's m.how says why (texts.js JOINED).
 */
function beside (same, written) {
  const to = new Map(); const was = new Map(); const rest = new Map()
  const alias = new Map([...same.was].flatMap(([id, ids]) => ids.map(w => [w, id])))
  const authorOf = list => slug(list.map(x => x.m.author).find(Boolean) || '')
  const picks = new Map()
  for (const [id, list] of same.out) { const p = written.length && pickOf('book', list); if (p && !picks.has(authorOf(list) + '|' + p)) picks.set(authorOf(list) + '|' + p, id) }
  const langs = new Map()
  const langOf = id => { if (!langs.has(id)) langs.set(id, langHeard(same.out.get(id))); return langs.get(id) }
  const other = (id, x) => { const a = langOf(id); return !!a && !!x.m.lang && a !== x.m.lang }
  for (const x of written) {
    const id = x.m.bookId
    const own = same.out.has(id) ? id : alias.get(id)
    const pick = validPick('book', x.m.pick) ? x.m.pick : null
    const work = !id.endsWith(APART) && !own && pick ? picks.get(slug(x.m.author) + '|' + pick) : null
    const at = own ?? work
    if (at && (x.m.how || !other(at, x))) {
      push(to, at, { ...x, m: x.m.how ? x.m : { ...x.m, how: own ? 'same-title-author' : 'same-work' } })
      if (at !== id) push(was, at, id)
    } else push(rest, at ? id + '~' + x.m.lang : id, x)
  }
  // one title in two languages is two books here as well; what says no language, or was named by hand, goes with the first
  for (const [id, list] of [...rest]) {
    const langs = [...new Set(list.filter(x => x.m.how !== 'by-hand').map(x => x.m.lang).filter(Boolean))].sort()
    for (const l of langs.slice(1)) {
      const theirs = x => x.m.lang === l && x.m.how !== 'by-hand'
      rest.set(id + '~' + l, [...rest.get(id + '~' + l) ?? [], ...list.filter(theirs)])
      rest.set(id, rest.get(id).filter(x => !theirs(x)))
    }
  }
  const texts = sameBooks(rest)
  for (const [id, ids] of texts.was) if (ids.length) was.set(id, ids)
  return { to, out: texts.out, was }
}

// Books told apart by their names that are one: two recordings the user matched with the same work (by the same
// author), and "Saga IV - Title" beside the fourth book of the series Saga called "Title". -> the groups, joined
// under the id of the one that is not named after its series, else of the bigger one.
const ROMANS = ['', 'i', 'ii', 'iii', 'iv', 'v', 'vi', 'vii', 'viii', 'ix', 'x', 'xi', 'xii', 'xiii', 'xiv', 'xv', 'xvi', 'xvii', 'xviii', 'xix', 'xx']
function sameBooks (groups) {
  const ids = [...groups.keys()]
  const up = new Map(ids.map(id => [id, id]))
  const find = id => { while (up.get(id) !== id) id = up.get(id); return id }
  const authorOf = list => slug(list.map(x => x.m.author).find(Boolean) || '')
  // what each joined set of books holds: the readers named in it, the work it was matched with
  const readers = new Map(ids.map(id => [id, new Set(groups.get(id).map(x => slug(x.m.narrator || '')).filter(Boolean))]))
  const picked = new Map()
  // the languages in each joined set of books to read (a recording says none here), but for what was named by hand
  const tongues = new Map(ids.map(id => [id, new Set(groups.get(id).filter(x => x.m.how !== 'by-hand').map(x => x.m.lang).filter(Boolean))]))
  const twoTongues = (a, b) => { const x = tongues.get(find(a)); const y = tongues.get(find(b)); return x.size > 0 && y.size > 0 && new Set([...x, ...y]).size > 1 }
  // one work, but read by others (an abridged reading beside a dramatisation): books of their own; a reader known on
  // one side only is no difference
  // (two sets that name readers are apart unless they name the same: one read by both is no bridge between them)
  const apart = (a, b) => { const x = readers.get(find(a)); const y = readers.get(find(b)); return twoTongues(a, b) || (x.size > 0 && y.size > 0 && (x.size !== y.size || [...x].some(r => !y.has(r)))) }
  const join = (keep, other) => {
    const a = find(keep); const b = find(other)
    if (a === b) return
    up.set(b, a)
    for (const r of readers.get(b)) readers.get(a).add(r)
    for (const l of tongues.get(b)) tongues.get(a).add(l)
    if (!picked.has(a) && picked.has(b)) picked.set(a, picked.get(b))
  }
  const byPick = new Map() // author|pick -> the roots of its sets, each read by others
  const order = (a, b) => natural(a, b) || (a < b ? -1 : a > b ? 1 : 0)
  for (const id of [...ids].sort((a, b) => groups.get(b).length - groups.get(a).length || order(a, b))) {
    const list = groups.get(id)
    const pick = pickOf('book', list)
    if (!pick) continue
    picked.set(id, pick)
    const k = authorOf(list) + '|' + pick
    if (!byPick.has(k)) byPick.set(k, [])
    const to = byPick.get(k).find(r => !apart(r, id))
    if (to) join(to, id); else byPick.get(k).push(id)
  }
  // in a fixed order: which book a joined one is called after must not hang on the order torrents were opened
  for (const id of [...ids].sort(order)) {
    // the series as any recording of the book says it ("4", "04", "IV")
    const said = new Map()
    for (const { m } of groups.get(id)) if (m.series && m.seriesIndex > 0 && Number.isInteger(m.seriesIndex)) said.set(slug(m.series) + '|' + m.seriesIndex, m)
    const author = authorOf(groups.get(id)) || 'unknown'
    for (const m of said.values()) for (const n of new Set([String(m.seriesIndex), String(m.seriesIndex).padStart(2, '0'), ROMANS[m.seriesIndex]].filter(Boolean))) {
      const alias = author + '~' + slug(`${m.series} ${n} ${m.book}`)
      if (alias === id || !groups.has(alias)) continue
      // never two books the user matched with two different works, nor two readings by others
      const a = picked.get(find(id)); const b = picked.get(find(alias))
      if ((a && b && a !== b) || apart(id, alias)) continue
      join(id, alias)
    }
  }
  const out = new Map(); const was = new Map()
  for (const id of ids) {
    const r = find(id)
    if (!out.has(r)) { out.set(r, []); was.set(r, []) }
    out.get(r).push(...groups.get(id))
    if (id !== r) was.get(r).push(id)
  }
  return { out, was }
}

function recording (xs) {
  const byPath = new Map(xs.map(x => [x.f.p, x]))
  const list = chapterOrder(xs.map(x => ({ p: x.f.p, x: x.f.x, m: x.m })))
  const first = list[0].m
  const chapters = fillLengths(list.map((c, n) => {
    const { e, f, i, m } = byPath.get(c.p)
    const pos = e.pos?.[i] || null
    const w = e.w?.[i] || 0
    const ref = { h: e.h, i }
    return { ref, n: n + 1, title: chapterTitle(c, n + 1, list.length), dur: m.dur || pos?.[1] || undefined, pos, w, size: f.l || 0 }
  }), { stated: first.stated, kbps: first.kbps })
  const listed = realChapters(chapters.map((c, n) => ({ title: c.title, file: list[n].p, tag: list[n].x?.title })))
  return {
    parts: chapters.map(c => c.ref),
    chapters,
    listed,
    marks: bookMarks(chapters, { listed, inside: list.map(c => c.x?.ch) }),
    narrator: first.narrator,
    ext: extOf(list[0].p).toUpperCase(),
    size: chapters.reduce((s, c) => s + c.size, 0),
    // the running time only when every chapter's is known: part of it would read as the whole
    dur: chapters.every(c => c.dur) ? chapters.reduce((s, c) => s + c.dur, 0) : undefined,
    lastPlayed: maxOf(chapters.map(c => Math.max(c.pos?.[2] || 0, c.w)))
  }
}

/* ------------------------------------------------------------- collections */

// A torrent holding two or more distinct movies is a collection, named after its folder.
function collections (cat, groups) {
  const byEntry = new Map()
  for (const [id, list] of groups) for (const x of list) { if (!byEntry.has(x.e.h)) byEntry.set(x.e.h, { e: x.e, ids: new Set() }); byEntry.get(x.e.h).ids.add(id) }
  const byId = new Map()
  for (const { e, ids } of byEntry.values()) {
    if (ids.size < 2) continue
    const name = collectionName(e)
    const id = slug(name) || e.h
    if (!byId.has(id)) byId.set(id, { kind: 'collection', id, name, sortTitle: sortTitle(name), movieIds: [], added: e.added || 0 })
    const c = byId.get(id)
    for (const mid of ids) if (!c.movieIds.includes(mid)) c.movieIds.push(mid)
  }
  for (const c of byId.values()) {
    c.movies = c.movieIds.map(mid => find(cat, 'movie', mid)).filter(Boolean).sort((a, b) => (a.year || 0) - (b.year || 0) || natural(a.sortTitle, b.sortTitle))
    for (const mv of c.movies) if (!mv.collection) mv.collection = c.id
    c.th = c.movies.map(mv => mv.th).find(Boolean)
    c.refs = c.movies.flatMap(mv => mv.refs)
    cat.collections.push(c)
    cat.byId.set('collection:' + c.id, c)
  }
}

export function collectionName (e) {
  const tops = new Set((e.files || []).filter(Boolean).map(f => f.p.includes('/') ? f.p.slice(0, f.p.indexOf('/')) : ''))
  const raw = tops.size === 1 && !tops.has('') ? [...tops][0] : (e.n || '')
  let s = clean(raw).replace(/\[[^\]]*\]/g, ' ').replace(/\(?\b(?:19|20)\d{2}\s*[-–]\s*(?:19|20)\d{2}\b\)?/g, ' ')
  let cut = s.length
  for (const rx of [RX.res, RX.src, RX.vc, RX.ac, RX.hdr]) { const r = s.match(rx); if (r && r.index < cut) cut = r.index }
  s = s.slice(0, cut).replace(/[()]/g, ' ').replace(/\s+/g, ' ').replace(/^[\s\-–]+|[\s\-–]+$/g, '').trim()
  return s || e.n || 'Collection'
}

/* ------------------------------------------------------------------ artwork */

// Items without a picture of their own borrow the torrent's, when the torrent is only about them.
function art (cat) {
  indexEpisodes(cat)
  const owners = new Map()
  for (const { kind, item } of cat.byRef.values()) {
    if (kind === 'extra' || kind === 'other') continue
    const top = kind === 'episode' ? cat.byId.get('show:' + item.showId) : item
    for (const r of top.refs) { if (!owners.has(r.h)) owners.set(r.h, new Set()); owners.get(r.h).add(top) }
  }
  for (const [h, set] of owners) {
    if (set.size !== 1) continue
    const item = [...set][0]
    const th = cat.entries.get(h)?.th
    if (!item.th && th) item.th = th
  }
  for (const a of cat.artists) if (!a.th) a.th = a.albums.map(al => al.th).find(Boolean)
  for (const c of cat.collections) if (!c.th) c.th = c.movies.map(mv => mv.th).find(Boolean)
}

/* -------------------------------------------------------------- per torrent */

// What to play when a whole torrent is chosen: the first episode of a season pack, the main
// film, the first track of an album, else the biggest picture. A video that comes in several formats: the one a
// browser plays.
export function defaultRef (e) {
  const fs = (e?.files || []).map((f, i) => ({ f, i, m: f.m || {} }))
  const main = fs.filter(x => x.m.kind === 'video' && !x.m.sample && x.m.type !== 'extra').sort((a, b) => b.f.l - a.f.l)
  if (main.length) {
    const pick = main[0].m.type !== 'episode' ? main[0] : main.filter(x => x.m.type === 'episode').sort((a, b) => episodeOrder(a.m, b.m) || natural(a.f.p, b.f.p))[0]
    if (pick.m.enc == null) return pick.i
    // of its formats: the one left halfway since any of them was finished, else the one a browser plays
    const same = main.filter(x => x.m.enc === pick.m.enc && x.m.type === pick.m.type)
    const seen = Math.max(...same.map(x => e.w?.[x.i] || 0))
    const at = ({ i }) => { const [t, d, on] = e.pos?.[i] || []; return on > seen && inProgress({ t, d }) ? on : 0 }
    return same.sort((a, b) => at(b) - at(a) || encodingOrder(a.f, b.f))[0].i
  }
  const audio = fs.filter(x => x.m.kind === 'audio').sort(fileOrder)
  if (audio.length) return audio[0].i
  const img = fs.filter(x => x.m.kind === 'image').sort((a, b) => b.f.l - a.f.l)
  return img.length ? img[0].i : null
}

// Catalog order inside one torrent: season/episode, then disc/track, then path.
export const fileOrder = (a, b) =>
  (a.m.season ?? 0) - (b.m.season ?? 0) || (a.m.episode ?? 0) - (b.m.episode ?? 0) ||
  (a.m.disc ?? 0) - (b.m.disc ?? 0) || (a.m.track ?? 0) - (b.m.track ?? 0) || natural(a.f.p, b.f.p)
