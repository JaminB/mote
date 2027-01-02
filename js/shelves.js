// Shelves, sorting, filtering and play order over a built catalog. Pure.
import { refOf, fileOrder, natural, torrentItem, inProgress, ON_DECK_MIN_SECONDS } from './catalog.js'
import { tileShape, gridShape } from './format.js'
import { slug } from './naming.js'
import { nextInSeries } from './books.js'

export const ON_DECK_MAX_AGE_DAYS = 112 // Plex's default is 16 weeks, as far as we know
export const ON_DECK_MAX = 12
export { inProgress, ON_DECK_MIN_SECONDS }
const live = inProgress
// Numeric order (specials first) for "what comes next": after a regular episode, specials are skipped.
const numeric = (a, b) => a.season - b.season || natural(a.date, b.date) || (a.episode ?? 0) - (b.episode ?? 0)

// The version to keep playing: the one holding ref, else one from the same torrent, else the best.
export function versionFor (item, ref) {
  const vs = item.versions
  return vs.find(v => v.parts.some(p => p.h === ref?.h && p.i === ref?.i)) || vs.find(v => v.parts.some(p => p.h === ref?.h)) || vs[0]
}

// Continue: resume points, then the next episode of shows in progress and books part way through. Music never.
export function onDeck (cat, now = Date.now()) {
  const oldest = now / 1000 - ON_DECK_MAX_AGE_DAYS * 86400
  const out = []
  for (const mv of cat.movies) {
    if (live(mv.progress)) out.push({ kind: 'movie', item: mv, ref: mv.progress.ref, t: mv.progress.t, d: mv.progress.d, at: mv.progress.at })
  }
  for (const s of cat.shows) {
    const cur = s.episodes.filter(ep => live(ep.progress)).sort((a, b) => b.progress.at - a.progress.at)[0]
    if (cur) { out.push({ kind: 'episode', item: cur, show: s, ref: cur.progress.ref, t: cur.progress.t, d: cur.progress.d, at: cur.progress.at }); continue }
    const seen = s.episodes.filter(ep => ep.watched)
    if (!seen.length) continue
    const last = seen.sort((a, b) => b.lastPlayed - a.lastPlayed)[0]
    const order = [...s.episodes].sort(numeric)
    const next = order.slice(order.indexOf(last) + 1).find(ep => !ep.watched && (last.season === 0 || ep.season !== 0))
    if (next) out.push({ kind: 'episode', item: next, show: s, ref: versionFor(next, last.refs[0]).parts[0], next: true, at: last.lastPlayed })
  }
  out.push(...listening(cat))
  return out.filter(x => x.at >= oldest).sort((a, b) => b.at - a.at).slice(0, ON_DECK_MAX)
}

// Where a book goes on, as it is heard: a minute in, or past the first of its files.
function heardTo (b) {
  const p = b.progress
  if (!p.started || p.finished || (p.at === 0 && p.t < ON_DECK_MIN_SECONDS)) return null
  const c = b.chapters[p.at]
  const v = b.versions[0]
  return { kind: 'book', item: b, ref: c.ref, t: p.t, d: c.dur, done: p.done, left: p.left, at: b.texts ? v.lastPlayed : b.lastPlayed }
}
// The same as it is read: past its very first page (a cover and a title page are no reading).
const READ_MIN = 1500
function readTo (b) {
  const r = b.reading
  if (!r?.started || r.finished || r.c < READ_MIN) return null
  return { kind: 'book', form: 'read', item: b, ref: b.texts[0].ref, done: r.done, left: null, at: r.at }
}
/** Books part way through, last heard or read first, however long ago: a book is put down for months. form 'read': it goes on in the reader. */
export function listening (cat) {
  const out = []
  for (const b of cat.books || []) {
    const x = [heardTo(b), readTo(b)].filter(Boolean).sort((a, b) => b.at - a.at)
    // finished in the form used last: not one to go on with in the other, where it was left long before
    if (x.length && !(b.last === 'read' ? b.reading : b.progress).finished) out.push(x[0])
  }
  // a finished book leads to the next of its series, unless one of the series is being heard already
  const last = new Map()
  for (const b of cat.books || []) { const k = slug(b.series || ''); if (k && b.lastPlayed > (last.get(k)?.lastPlayed || 0)) last.set(k, b) }
  for (const b of last.values()) {
    const next = (b.progress.finished || b.reading?.finished) && nextInSeries(cat.books, b)
    if (!next || next.progress.started || next.reading?.started) continue
    // the next one in the form this one ended in, if there is that
    const read = next.texts?.length && (b.last === 'read' || !next.chapters.length)
    out.push(read
      ? { kind: 'book', form: 'read', item: next, ref: next.texts[0].ref, done: 0, left: null, next: true, at: b.lastPlayed }
      : { kind: 'book', item: next, ref: next.chapters[0].ref, t: 0, d: next.chapters[0].dur, done: 0, left: null, next: true, at: b.lastPlayed })
  }
  return out.sort((a, b) => b.at - a.at)
}

// Movies, shows, albums and books by date added. A show counts from its newest torrent, so a new
// season brings it back to the front.
export function recentlyAdded (cat, n = 12) {
  return [...cat.movies, ...cat.shows, ...cat.albums, ...cat.books]
    .map(item => ({ item, at: item.addedLatest || item.added || 0 }))
    .sort((a, b) => b.at - a.at || natural(a.item.sortTitle, b.item.sortTitle))
    .slice(0, n).map(x => x.item)
}

/** Albums, shows and films last played, newest first. */
export function recentlyPlayed (cat, n = 8, deck = []) {
  // what "continue" already shows is not shown twice
  const shown = new Set(deck.map(x => x.show || x.item))
  return [...cat.albums, ...(cat.shows || []), ...(cat.movies || [])].filter(a => a.lastPlayed > 0 && !shown.has(a)).sort((a, b) => b.lastPlayed - a.lastPlayed).slice(0, n)
}

export const SORTS = ['title', 'year', 'added', 'played']
export const DEFAULT_DIR = { title: 'asc', year: 'desc', added: 'desc', played: 'desc' }
const KEY = {
  year: x => x.year || 0,
  added: x => x.addedLatest || x.added || 0,
  played: x => x.lastPlayed || 0
}

// Stable; ties fall back to title. Unknown keys sort by title.
export function sortItems (list, by = 'title', dir) {
  if (!KEY[by]) by = 'title'
  const sign = (dir || DEFAULT_DIR[by]) === 'desc' ? -1 : 1
  const cmp = by === 'title' ? (a, b) => natural(a.sortTitle, b.sortTitle) : (a, b) => KEY[by](a) - KEY[by](b)
  return list.map((x, i) => ({ x, i }))
    .sort((a, b) => sign * cmp(a.x, b.x) || natural(a.x.sortTitle, b.x.sortTitle) || a.i - b.i)
    .map(o => o.x)
}

export function filterItems (list, f = {}) {
  const q = f.q ? slug(f.q) : ''
  return list.filter(x => {
    if (f.unwatched && (x.kind === 'show' ? x.counts.unwatched === 0 : x.watched)) return false
    if (f.form && !x.forms?.[f.form]) return false
    if (f.resolution && !(x.versions || []).some(v => v.resolution === f.resolution)) return false
    if (f.decade != null && f.decade !== '' && Math.floor((x.year || 0) / 10) * 10 !== +f.decade) return false
    if (f.genre && slug(x.genre) !== slug(f.genre)) return false
    if (q && !slug(x.title ?? x.name).includes(q)) return false
    return true
  })
}

// The files to step through from ref: a show's episodes (across torrents), an album's tracks of the
// recording being played (across discs), a book's chapters, a film's parts; anything else steps through same-kind files of its torrent.
export function playlist (cat, ref) {
  const hit = refOf(cat, ref.h, ref.i)
  if (hit?.kind === 'episode') return hit.show.episodes.flatMap(ep => versionFor(ep, ref).parts)
  if (hit?.kind === 'album') return (hit.item.versions ? versionFor(hit.item, ref) : hit.item).tracks.map(t => t.ref)
  // a book to read is no file to step to from another
  if (hit?.kind === 'book' && hit.item.textRefs?.some(r => r.h === ref.h && r.i === ref.i)) return [{ h: ref.h, i: ref.i }]
  if (hit?.kind === 'movie' || hit?.kind === 'book') return versionFor(hit.item, ref).parts
  const e = cat.entries.get(ref.h)
  const kind = e?.files?.[ref.i]?.m?.kind
  if (!kind) return []
  return e.files.map((f, i) => ({ f, i, m: f.m || {} })).filter(x => x.m.kind === kind).sort(fileOrder).map(x => ({ h: ref.h, i: x.i }))
}

export function neighbors (cat, ref) {
  const list = playlist(cat, ref)
  const at = list.findIndex(r => r.h === ref.h && r.i === ref.i)
  return { prev: at > 0 ? list[at - 1] : null, next: at >= 0 && at < list.length - 1 ? list[at + 1] : null }
}

/**
 * The songs an order goes through (playorder.js), in album order: { id, h, i, by }. ctx: 'album:<id>', 'artist:<id>' or
 * 'music'. by: whose song it is, for shuffle to spread them; in an artist's own songs that is the album. Of an album
 * held in several recordings it is the one picks names, whichever song plays: a pass that changed over would play some
 * titles twice and leave others out; only when ref is in another one, its album goes on in that. When ctx is gone or does
 * not have ref (an edit or a tag moved it), the list is ref's own album. No songs (a book, a film): [].
 */
export function songsOf (cat, ctx, { ref = null, picks = [] } = {}) {
  if (!ref) return songsUnder(cat, ctx, new Set(picks))
  const list = songsWith(cat, ctx, ref, picks)
  if (list) return list
  const hit = refOf(cat, ref.h, ref.i)
  return hit?.kind === 'album' ? songsIn(hit.item, new Set([fileId(recordingOf(hit.item, ref).parts[0])])) : []
}
// The songs of ctx when ref is one of them, else null.
function songsWith (cat, ctx, ref, picks) {
  const has = list => list.some(s => sameRef(s, ref))
  const list = songsUnder(cat, ctx, new Set(picks))
  if (has(list)) return list
  const hit = refOf(cat, ref.h, ref.i)
  if (hit?.kind !== 'album') return null
  const its = new Set(hit.item.versions.flatMap(v => v.parts.map(fileId)))
  const again = songsUnder(cat, ctx, new Set([...picks.filter(id => !its.has(id)), fileId(recordingOf(hit.item, ref).parts[0])]))
  return has(again) ? again : null
}
/**
 * The songs of an order (playorder.js), and the order standing at one of them: when the song it stood at has left, at the
 * one that plays, else at the last one played that is still there. -> { songs, order }
 */
export function songsAround (cat, order) {
  const { ctx, picks, at, now, back } = order
  // at the list's own entry of that file: a queued song has an id no list knows
  const standing = (s, songs) => {
    if (s === at) return order
    const { id, h, i } = songs.find(x => sameRef(x, s))
    return { ...order, at: { id, h, i } }
  }
  for (const s of [at, now]) {
    const songs = songsWith(cat, ctx, s, picks)
    if (songs) return { songs, order: standing(s, songs) }
  }
  const songs = songsOf(cat, ctx, { picks })
  const there = new Set(songs.map(s => s.id))
  const last = back.findLast(s => there.has(s.id))
  if (last) return { songs, order: standing(last, songs) }
  for (const s of [at, now]) {
    const own = songsOf(cat, ctx, { ref: s, picks })
    if (own.length) return { songs: own, order: standing(s, own) }
  }
  return { songs: [], order }
}
/**
 * For every album of ctx one file of the recording to play: the one ref is in, else its first. Also for an album held only
 * once: a second recording can come while the order is in use. was: picks from before a reload, which go first.
 */
export function picksOf (cat, ctx, ref, was = []) {
  const old = new Set(was)
  const item = cat.byId.get(ctx)
  const albums = ctx === 'music' ? cat.albums : item?.kind === 'artist' ? [...item.albums, ...item.appearsOn] : item?.kind === 'album' ? [item] : []
  return albums.map(al => fileId((al.versions.find(v => v.parts.some(p => old.has(fileId(p)))) || recordingOf(al, ref)).parts[0]))
}
/** Those picks that say something: of an album held in several recordings. */
export const picksThatCount = (cat, picks) => picks.filter(id => { const [h, i] = id.split(':'); return refOf(cat, h, +i)?.item?.versions?.length > 1 })
const fileId = r => r.h + ':' + r.i
const sameRef = (a, b) => a.h === b.h && a.i === b.i
const recordingOf = (al, ref) => al.versions.find(v => v.parts.some(p => p.h === ref.h && p.i === ref.i)) || al.versions[0]
const songsIn = (al, picked) => (al.versions.find(v => v.parts.some(p => picked.has(fileId(p)))) || al.versions[0]).tracks
  .map(t => ({ id: fileId(t.ref), h: t.ref.h, i: t.ref.i, by: (al.compilation && slug(t.artist)) || al.artistId }))
function songsUnder (cat, ctx, picked) {
  if (ctx === 'music') return sortItems(cat.artists).flatMap(a => a.albums.flatMap(al => songsIn(al, picked)))
  const item = cat.byId.get(ctx) // its ids are named the same way
  if (item?.kind === 'album') return songsIn(item, picked)
  if (item?.kind !== 'artist') return []
  // their albums, then their tracks on the compilations their page shows
  return [
    ...item.albums.flatMap(al => songsIn(al, picked).map(s => ({ ...s, by: al.id }))),
    ...item.appearsOn.flatMap(al => songsIn(al, picked).filter(s => s.by === item.id).map(s => ({ ...s, by: al.id })))
  ]
}

/**
 * A shelf of a linked library's page: the torrents the catalog files as a film, show, album or book, each in its own
 * shape (a poster, a square) in one grid of poster or square columns, as a home shelf mixes them; the rest apart, as
 * wide tiles, so one torrent the catalog does not file never turns the others wide.
 * -> { filed: [{ e, held, shape }], grid: 'poster' | 'sq' | 'wide' (none filed), loose: [e] }
 */
export function deviceShelf (cat, entries = []) {
  const filed = []
  const loose = []
  for (const e of entries) {
    const held = torrentItem(cat, e)
    if (held) filed.push({ e, held, shape: tileShape(held.kind) }); else loose.push(e)
  }
  return { filed, grid: gridShape(filed.map(x => x.shape)), loose }
}
