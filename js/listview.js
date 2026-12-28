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

/** The same, said once wherever the user is, when the growing library took the room of these lists (library.js onPushedOut). */
export const pushedLine = names => `Your library has grown, and this browser has no more room for ${names.length === 1 ? `your playlist “${names[0]}”` : `${names.length} of your playlists`}. Without the bridge ${names.length === 1 ? 'it is' : 'they are'} gone when you close this page. Save a backup, or remove some torrents or songs.`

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

// Where the songs of `was` stand in `now`: [place in now, or null]. By the edit, when it explains the change; else (another
// browser's, or several at once) by the longest run of songs both have, and what is left over by its file.
function placesAfter (was, now, edit) {
  const file = s => s.h + ':' + s.i
  const same = (a, b) => file(was[a]) === file(now[b])
  if (edit) {
    let from = was.map((_, at) => at) // place in now -> place in was, -1: it was not there
    if (edit.out) from = from.filter(at => !edit.out.includes(at))
    else if (edit.in != null) from.splice(edit.in, 0, -1)
    else from.splice(edit.to, 0, ...from.splice(edit.from, 1))
    if (from.length === now.length && from.every((at, k) => at < 0 || same(at, k))) return was.map((_, at) => { const k = from.indexOf(at); return k < 0 ? null : k })
  }
  const to = was.map(() => null)
  const n = was.length; const m = now.length
  const best = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1))
  for (let a = n - 1; a >= 0; a--) for (let b = m - 1; b >= 0; b--) best[a][b] = same(a, b) ? best[a + 1][b + 1] + 1 : Math.max(best[a + 1][b], best[a][b + 1])
  const left = new Map() // file -> its places in now nothing stands at yet
  const rest = b => { const f = file(now[b]); left.set(f, [...(left.get(f) || []), b]) }
  let b = 0
  for (let a = 0; a < n; a++) {
    while (b < m && best[a][b] === best[a][b + 1]) rest(b++)
    if (b < m && same(a, b)) to[a] = b++
  }
  while (b < m) rest(b++)
  return to.map((at, a) => at ?? left.get(file(was[a]))?.shift() ?? null)
}
/**
 * The ids count copies from the top (entriesOf), so an edit can give an entry the id another copy had. was, now: the
 * list's songs before and after. edit: what was done, when it is known: { out: [places] } | { from, to } | { in: place,
 * as: the id that song had been given when it was taken out }. spare(): a number from 1,000 on, which no entry of a list
 * has, for the id of one that is gone. -> Map: old id -> new id, of every entry there was
 */
export function idsAfter (was, now, edit, spare) {
  const after = entriesOf(now); const to = placesAfter(was, now, edit)
  const ids = new Map(entriesOf(was).map(e => [e.id, to[e.at] == null ? `${e.h}:${e.i}#${spare()}` : after[to[e.at]].id]))
  if (edit?.as && after[edit.in]?.id.split('#')[0] === edit.as.split('#')[0]) ids.set(edit.as, after[edit.in].id)
  return ids
}
/** Such a number from a random one. Below a million: comeback.js reads no larger one back. */
export const spareNo = random => 1000 + random % 999000

/**
 * All songs of a list as playorder.js wants them, by the list alone: the same after a reload, before a linked library
 * has answered. For what a pass had played (comeback.js), not for playing.
 */
export const everyEntry = songs => entriesOf(songs).map(({ id, h, i, artist }) => ({ id, h, i, by: slug(artist || '') || id }))

/** The order with its entries' new ids. A song of the queue is of no list. */
export function renamed (order, ids) {
  const id = x => ids.get(x) ?? x
  const song = s => s.q ? s : { ...s, id: id(s.id) }
  return { ...order, first: id(order.first), heard: order.heard.map(id), at: song(order.at), now: song(order.now), back: order.back.map(song), ahead: order.ahead.map(song) }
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
