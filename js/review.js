// "Needs a look" for films, shows and albums: the items the indexer was unsure of, why, and what settles
// them. Pure. naming.js and catalog.js put the reasons on each item (`unsure`); nothing here is stored, and
// "fine as is" stores only a bare `{ type }` override, as audiobooks do (books.js UNSURE).
import { natural, UNKNOWN_ARTIST } from './catalog.js'

/** Each kind's reasons, in the order they are shown (labels.js unsureWords has the words). */
export const REASONS = {
  movie: ['parts', 'size-only', 'noise'],
  show: ['unknown-show', 'torrent-name', 'pack-folder'],
  album: ['no-artist', 'singles', 'long']
}
/** The list view each kind's look tab sits in. */
export const LOOK_VIEW = { movie: 'movies', show: 'shows', album: 'music' }
const KIND_OF_VIEW = { movies: 'movie', shows: 'show', music: 'album' }
const NOUN = { movie: ['film', 'films'], show: ['show', 'shows'], album: ['album', 'albums'] }

/** An item's reasons of its own kind, in order. */
export const reasonsOf = item => (REASONS[item?.kind] || []).filter(k => item.unsure?.includes(k))

/**
 * A view's items that need a look: most reasons first, then by title. view: movies, shows or music.
 * has(h): this device holds that torrent; an item with no file here (only on another bridge, sources.js) is
 * never listed, since nothing of it can be edited or marked here.
 */
export function needLook (cat, view, { has = () => true } = {}) {
  const kind = KIND_OF_VIEW[view]
  if (!kind || !cat) return []
  return (cat[kind + 's'] || []).filter(item => (item.refs || []).some(r => has(r.h)))
    .map(item => ({ item, n: reasonsOf(item).length })).filter(x => x.n > 0)
    .sort((a, b) => b.n - a.n || natural(a.item.sortTitle || a.item.title, b.item.sortTitle || b.item.title))
    .map(x => x.item)
}

/** The quiet line on a view's first tab: "2 films may be filed wrongly." ('' for none). */
export function lookLine (view, n) {
  const kind = KIND_OF_VIEW[view]
  if (!kind || !(n > 0)) return ''
  return `${n === 1 ? '1 ' + NOUN[kind][0] : n + ' ' + NOUN[kind][1]} may be filed wrongly.`
}

/** What "fine as is" stores on every file of the item: the type it already has, nothing else. */
export function asIs (item) {
  // an episode without a show has nothing to keep: it needs a name, not a yes
  if (item?.unsure?.includes('unknown-show')) return null
  const type = { movie: 'movie', show: 'episode', album: 'track' }[item?.kind]
  return type ? { type } : null
}

/** An album flagged as long may be a book: the fields the audiobook dialog opens with. */
export function asBook (al) {
  return { type: 'chapter', title: al.title === '[Singles]' ? '' : al.title, author: al.artist === UNKNOWN_ARTIST ? '' : al.artist, year: al.year }
}

/** The music dialog's fields for an album: artist, album and year, empty where the indexer had none. */
export function albumFields (al) {
  return { type: 'track', artist: al.artist === UNKNOWN_ARTIST ? '' : al.artist, album: al.title === '[Singles]' ? '' : al.title, year: al.year }
}

/** The music dialog's answer -> the override every track of the album gets: what was filled in, nothing else. */
export function trackOverride (d) {
  const ov = { type: 'track' }
  const artist = String(d?.artist ?? '').trim().slice(0, 200)
  const album = String(d?.album ?? '').trim().slice(0, 200)
  const year = +String(d?.year ?? '').trim()
  if (artist) ov.artist = artist
  if (album) ov.album = album
  if (Number.isInteger(year) && year >= 1000 && year <= 2999) ov.year = year
  return ov
}
