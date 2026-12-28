// "add to playlist": which songs an album or an artist gives, what the chooser offers, and what is asked and said. Pure;
// app.js draws it, library.js does it.
import { isolate, plural } from './format.js'
import { slug } from './naming.js'
import { PLAYLIST_LIMITS, PLAYLIST_TEXT } from './playlists.js'

/** A track as a playlist keeps it. al: its album, whose artist stands in for one the track does not name. */
export const songOfTrack = (t, al) => ({ h: t.ref.h, i: t.ref.i, title: t.title || '', artist: t.artist || al?.artist || '' })

/**
 * Every song of an album (disc and track order) or of an artist (album by album as on their page, then their tracks on
 * compilations). Of an album held in several recordings, the one its page shows.
 */
export function songsOfItem (item) {
  if (item?.kind === 'album') return item.tracks.map(t => songOfTrack(t, item))
  if (item?.kind !== 'artist') return []
  return [
    ...item.albums.flatMap(songsOfItem),
    ...item.appearsOn.flatMap(al => al.tracks.filter(t => slug(t.artist) === item.id).map(t => songOfTrack(t, al)))
  ]
}

const file = s => s.h + ':' + s.i
/** Of the songs to add, those the list does not have yet. */
export function newOnes (list, songs) {
  const there = new Set(list.map(file))
  return songs.filter(s => !there.has(file(s)))
}
const most = PLAYLIST_LIMITS.songs
/**
 * The chooser's rows after "new playlist…". lists: [{ id, name, songs: [{ h, i }] }], last changed first; songs: those to
 * add. -> [{ id, name, line, why }]; why: the reason it cannot take them, '' when it can. Songs it has already need no room,
 * since the others can go alone.
 */
export const chooserRows = (lists, songs) => lists.map(l => {
  const has = l.songs.length
  const n = newOnes(l.songs, songs).length || songs.length
  return {
    id: l.id,
    name: l.name,
    line: has ? plural(has, 'song') : 'no songs yet',
    why: has + n <= most ? '' : has >= most ? PLAYLIST_TEXT.full : `Room for ${plural(most - has, 'song')} more, not for ${n.toLocaleString('en')}.`
  }
})
/** Why n songs cannot make a new list, '' when they can. */
export const newWhy = n => n <= most ? '' : `A playlist holds ${most.toLocaleString('en')} songs at most, and these are ${n.toLocaleString('en')}.`
/**
 * What is asked when some are in the list already, null when none is. fresh: those that are not. room: for how many songs.
 * -> { text, all, rest }: the two answers, '' for one there is not
 */
export function askAgain (songs, fresh, room = Infinity) {
  const again = songs.length - fresh.length
  if (!again) return null
  if (songs.length === 1) return { text: 'This song is already in it.', all: 'add again', rest: '' }
  if (!fresh.length) return { text: 'These songs are all in it already.', all: 'add again', rest: '' }
  return { text: `${again} of these ${songs.length} songs ${again === 1 ? 'is' : 'are'} already in it.`, all: songs.length <= room ? 'add all' : '', rest: `add the other${fresh.length === 1 ? '' : ` ${fresh.length}`}` }
}

/** far: how many of n songs only a linked library has. */
export const farLine = (far, n) => !far
  ? ''
  : n === 1 ? 'It joins your library when it plays.' : far === n ? 'They join your library when they play.' : `${far} of them ${far === 1 ? 'joins' : 'join'} your library when ${far === 1 ? 'it plays' : 'they play'}.`
/** kept: this browser could save it (library.js playlistKept). */
export const addedWords = (n, name, { far = 0, kept = true } = {}) => [
  `Added ${n === 1 ? '' : n + ' songs '}to ${isolate(name)}` + (far || !kept ? '.' : ''),
  farLine(far, n),
  !kept && 'This browser had no room to save it: without the bridge it is gone when you close this page.'
].filter(Boolean).join(' ')
export const sameSongs = (a, b) => a.length === b.length && a.every((s, n) => file(s) === file(b[n]))

/** The places of the songs just added, which are the last ones, for undo; null when the end of the list is not them. */
export function addedRefs (list, songs) {
  const from = list.length - songs.length
  return from >= 0 && songs.every((s, n) => file(list[from + n]) === file(s)) ? songs.map((s, n) => ({ at: from + n, h: s.h, i: s.i })) : null
}
