// "add to playlist": which songs an album or an artist gives, what the chooser offers, and what is asked and said. Pure;
// app.js draws it, library.js does it.
import { plural } from './format.js'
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

/**
 * The chooser's rows after "new playlist…". lists: library.js playlists(), last changed first. n: how many songs would go
 * in. -> [{ id, name, line, why }]; why: the reason it cannot take them, '' when it can.
 */
export const chooserRows = (lists, n) => lists.map(l => ({
  id: l.id,
  name: l.name,
  line: l.songs ? plural(l.songs, 'song') : 'no songs yet',
  why: l.songs + n <= PLAYLIST_LIMITS.songs
    ? ''
    : l.songs >= PLAYLIST_LIMITS.songs ? PLAYLIST_TEXT.full : `Room for ${plural(PLAYLIST_LIMITS.songs - l.songs, 'song')} more, not for ${n.toLocaleString('en')}.`
}))

const file = s => s.h + ':' + s.i
/** Of the songs to add, those the list does not have yet. */
export function newOnes (list, songs) {
  const there = new Set(list.map(file))
  return songs.filter(s => !there.has(file(s)))
}
/** What is asked when some are in the list already, null when none is. fresh: those that are not. -> { text, all, rest } */
export function askAgain (songs, fresh) {
  const again = songs.length - fresh.length
  if (!again) return null
  if (songs.length === 1) return { text: 'This song is already in it.', all: 'add again', rest: '' }
  if (!fresh.length) return { text: 'These songs are all in it already.', all: 'add again', rest: '' }
  return { text: `${again} of these ${songs.length} songs ${again === 1 ? 'is' : 'are'} already in it.`, all: 'add all', rest: `add the other${fresh.length === 1 ? '' : ` ${fresh.length}`}` }
}

export const addedWords = (n, name) => n === 1 ? `Added to ${name}` : `Added ${n} songs to ${name}`

/** The places of the songs just added, which are the last ones, for undo; null when the end of the list is not them. */
export function addedRefs (list, songs) {
  const from = list.length - songs.length
  return from >= 0 && songs.every((s, n) => file(list[from + n]) === file(s)) ? songs.map((s, n) => ({ at: from + n, h: s.h, i: s.i })) : null
}
