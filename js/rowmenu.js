// The menu at the end of a row: which entries it has where. Pure; app.js draws it and does what an entry says.

import { isolate } from './format.js'

/**
 * ctx: { kind: what the row is ('song'), queueFull, dockEmpty: a song would play at once, plays: can it be played, album,
 * artist: has it a page to go to, list: { name, first, last } the playlist whose row it is }, or for the song the playing view
 * shows { kind: 'playing', loading, kept: it came back after a reload and nothing is loaded, gone: the library no longer holds it, rate,
 * hear: while a picture moves, does it follow the sound: 'on' | 'off' | 'none' (the browser gives none) }.
 * -> [{ id, label, why, note }]; why: the reason it cannot be pressed now, '' when it can; note: a second line that stops
 * nothing. Nothing to offer: [].
 */
export function rowMenu ({ kind, queueFull = false, dockEmpty = false, plays = true, album = false, artist = false, list = null, loading = false, kept = false, gone = false, rate = 1, hear = '' } = {}) {
  if (kind === 'playing') {
    const list = { id: 'list-add', label: 'add to playlist…', why: '' }
    const stop = { id: 'stop', label: 'stop', why: '' }
    if (gone) return [stop]
    if (loading) return [list, stop]
    return [list, { id: 'share', label: 'share', why: '' }, { id: 'download', label: 'download', why: '' }, ...(kept ? [] : [{ id: 'speed', label: 'speed', why: '', note: rate + '×' }]), ...(hear ? [{ id: 'hear', label: 'picture follows the sound', why: hear === 'none' ? 'This browser does not let Mote hear it' : '', note: hear }] : []), stop]
  }
  if (kind !== 'song') return []
  const why = queueFull && !dockEmpty ? 'The queue is full' : ''
  return [
    plays && { id: 'play-next', label: 'play next', why },
    plays && { id: 'queue-add', label: 'add to queue', why },
    { id: 'list-add', label: 'add to playlist…', why: '' },
    album && { id: 'go-album', label: 'go to album', why: '' },
    artist && { id: 'go-artist', label: 'go to artist', why: '' },
    // at every width: the grip is for a pointer and a keyboard, a remote has neither
    list && { id: 'move-up', label: 'move up', why: list.first ? 'It is the first song' : '' },
    list && { id: 'move-down', label: 'move down', why: list.last ? 'It is the last song' : '' },
    list && { id: 'list-remove', label: 'remove from ' + isolate(list.name), why: '' }
  ].filter(Boolean)
}

/**
 * An entry was pressed. sheet: the menu stands on a history entry of its own, which close() takes back. The browser goes
 * back only later, and would undo a page change made before: run waits for that. left(fn): calls fn once it has gone back.
 */
export function actAfter ({ sheet, close, left, run }) {
  if (sheet) left(run)
  close()
  if (!sheet) run()
}
