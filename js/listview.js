// A playlist as its page and its tile show it: what each row says, the picture, the line of counts, moving a row, and
// the songs it plays. Pure; app.js draws it. The document itself and every change to it: playlists.js.
import { fmtDuration, plural } from './format.js'
import { slug } from './naming.js'

/**
 * The songs with an id each. A list may hold a file twice, so the id is "hash:index#n", n from 0: how often it was
 * there before. It stays the same while other songs move, come and go.
 */
export function entriesOf (songs) {
  const seen = new Map()
  return songs.map((s, at) => {
    const file = s.h + ':' + s.i
    const n = seen.get(file) || 0
    seen.set(file, n + 1)
    return { ...s, at, id: file + '#' + n }
  })
}

// album -> its files' tracks, once per album however many songs of it a list has
function finder (cat, known = new Map()) {
  return (h, i) => {
    const hit = cat?.byRef.get(h + ':' + i)
    if (hit?.kind !== 'album') return null
    const al = hit.item
    if (!known.has(al)) known.set(al, new Map(al.versions.flatMap(v => v.tracks).map(t => [t.ref.h + ':' + t.ref.i, t])))
    // a file that is there twice under one name is in the album, but none of its tracks (catalog.js)
    return { al, t: known.get(al).get(h + ':' + i) || {} }
  }
}

/**
 * What the page knows of each song. mine: the library's own catalog. whole: with the linked libraries. entry(h): the
 * library's torrent, or nothing. -> [{ id, at, h, i, state, title, artist, album, dur, by }]
 *   state  'here' it plays; 'far' only a linked library has it, playing it adds it; 'wait' its torrent is in the library
 *          and its files are not known yet; 'other' the file is not filed as music (edited, or not there); 'gone' its
 *          torrent is not in the library
 *   title, artist  the library's words, else the copies the list keeps
 *   album  { id, artistId, title, th }, null when the library files it in none
 *   by     whose song it is, for shuffle to spread them (playorder.js)
 */
export function rowsOf (songs, { mine, whole = mine, entry = () => null } = {}) {
  const here = finder(mine); const far = whole === mine ? () => null : finder(whole)
  return entriesOf(songs).map(e => {
    const own = here(e.h, e.i)
    const has = own ? null : entry(e.h)
    const hit = own || (has ? null : far(e.h, e.i))
    const state = own ? 'here' : hit ? 'far' : !has ? 'gone' : has.files?.length ? 'other' : 'wait'
    const artist = hit ? hit.t.artist || (hit.t.ref ? hit.al.artist : e.artist || hit.al.artist) : e.artist
    return {
      ...e,
      state,
      title: hit?.t.title || e.title || 'song ' + (e.at + 1),
      artist: artist || '',
      album: hit ? { id: hit.al.id, artistId: hit.al.artistId, title: hit.al.title, th: hit.al.th } : null,
      dur: hit?.t.dur > 0 ? hit.t.dur : 0,
      by: slug(artist || '') || e.id
    }
  })
}

export const ROW_TEXT = {
  gone: 'not in this library',
  wait: 'waiting for its list of files',
  other: 'not filed as music in this library'
}
/** What a row says beside the artist. from: the linked library that has it, by name. */
export const rowNote = (row, from = '') => row.state === 'far' ? (from ? 'on ' + from : 'on a linked library') : ROW_TEXT[row.state] || ''
export const plays = row => row.state === 'here' || row.state === 'far'

/** "23 songs · 1h 31m · 1 not in this library". The length is of the songs that play; "over" when some have none known. */
export function listLine (rows) {
  if (!rows.length) return 'no songs yet'
  const on = rows.filter(plays)
  const sum = on.reduce((n, r) => n + r.dur, 0)
  const gone = rows.filter(r => r.state === 'gone').length
  return [
    plural(rows.length, 'song'),
    sum > 0 && (on.every(r => r.dur) ? '' : 'over ') + fmtDuration(sum),
    gone > 0 && `${gone} ${ROW_TEXT.gone}`
  ].filter(Boolean).join(' · ')
}

/** The pictures of the first four different albums, or of the first alone when there are fewer. -> [{ id, th }], 4, 1 or 0 */
export function mosaic (rows) {
  const out = new Map()
  for (const { album } of rows) {
    if (album?.th && !out.has(album.id)) out.set(album.id, { id: album.id, th: album.th })
    if (out.size === 4) return [...out.values()]
  }
  return [...out.values()].slice(0, 1)
}
/** The letter that stands for a list without a picture. */
export const letterOf = name => (name.match(/[\p{L}\p{N}]/u)?.[0] || Array.from(name)[0] || '').toLowerCase()

/** What the page says while lists are only in memory (library.js playlistState), '' when all are kept. */
export const waitingLine = n => !n
  ? ''
  : `This browser has no room for ${n === 1 ? 'one of your playlists' : `${n} of your playlists`}. Without the bridge ${n === 1 ? 'it is' : 'they are'} gone when you close this page: remove some torrents or songs to make room.`

/* ------------------------------------------------------------------------ playing */

/** The songs an order goes through (playorder.js), those that play now. reach(row): can a linked library's song be had? */
export const songsOfRows = (rows, reach = () => true) => rows.filter(r => r.state === 'here' || (r.state === 'far' && reach(r))).map(({ id, h, i, by }) => ({ id, h, i, by }))

/**
 * The song the order stands at was taken from the list while it played: it keeps its place until the order has gone on,
 * so what followed it follows. was: the songs before the change, songs: those now. -> { songs, kept: its id, or null }
 */
export function keepPlace (was, songs, at) {
  if (songs.some(s => s.id === at.id)) return { songs, kept: null }
  const k = was.findIndex(s => s.id === at.id)
  if (k < 0) return { songs, kept: null }
  const now = new Map(songs.map((s, n) => [s.id, n]))
  const before = was.slice(0, k).findLast(s => now.has(s.id))
  const to = before ? now.get(before.id) + 1 : 0
  return { songs: [...songs.slice(0, to), was[k], ...songs.slice(to)], kept: at.id }
}

/**
 * The order when the song it stands at is not in the list: at the last one played that is. queue songs (q) are of no list.
 * The same order when it stands well, or when nothing it played is there.
 */
export function standAt (songs, order) {
  const there = new Set(songs.map(s => s.id))
  if (there.has(order.at.id)) return order
  const at = [...order.back, order.now].findLast(s => !s.q && there.has(s.id))
  return at ? { ...order, at } : order
}

/* ------------------------------------------------------------------- moving a row */

const spot = (at, n) => `${at + 1} of ${n}`
/**
 * The grip as a button. held: null, or { from, at } while a row is picked up. n: how many rows, at: this one's place.
 * -> { held, act, say } or null when the key is not one of these. act: 'move' (show it at held.at), 'drop' (it was moved
 * to `to`), 'back' (it returns to where it was), or '' (only said).
 */
export function gripKey (key, held, { at, n, name }) {
  const pick = key === ' ' || key === 'Enter'
  if (!held) return pick ? { held: { from: at, at }, act: '', say: `${name} picked up, ${spot(at, n)}. The arrow keys move it, Space drops it, Escape puts it back.` } : null
  if (pick) return { held: null, act: 'drop', to: held.at, say: `${name} dropped, ${spot(held.at, n)}.` }
  if (key === 'Escape' || key === 'Tab') return { held: null, act: 'back', say: `${name} put back, ${spot(held.from, n)}.` }
  const to = { ArrowUp: held.at - 1, ArrowDown: held.at + 1, Home: 0, End: n - 1 }[key]
  if (to == null) return null
  const next = Math.max(0, Math.min(n - 1, to))
  return { held: { ...held, at: next }, act: next === held.at ? '' : 'move', say: `${name}: ${spot(next, n)}` }
}
