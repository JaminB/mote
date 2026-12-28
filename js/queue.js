// What the queue's buttons and its dialog do and say. Pure: playorder.js steps through the queue, app.js draws and plays.
import { queueAdd, QUEUE_MAX } from './playorder.js'

/**
/**
 * Can a song be played? here: this library files it as a song. queued: the user put it into the queue. far: a linked Mote that
 * answers has it. away: one that does not answer had it. held: its torrent is in this library, listed: with its file list.
 * removed: it was, and was taken out. linked: every linked Mote's list is here to look at. revive: may this bring back a
 * torrent the user removed here? Not where nobody asks for the very song: a playlist goes past it, whether the Mote that has
 * it answers or not. -> true | 'away': not now, it may come back | false: gone
 */
export function reach ({ here, queued = false, far = false, away = false, held = false, listed = false, removed = false, linked = true, revive = true }) {
  if (here) return true
  if (!queued || (removed && !revive)) return false
  if (far) return true
  if (away) return 'away'
  return (held ? !listed : !removed && !linked) ? 'away' : false
}

/**
 * play next (front) and add to queue. dock: { any: something is in it, song: a song is, ended: it has played out }.
 * far: only a linked Mote has the song.
 * -> { act: 'play' }          nothing it could wait for
 *    { act: 'full', say }
 *    { act: 'step', queue }   the music has ended: go on with the queue now
 *    { act: 'wait', queue, say }
 */
export function enqueue ({ queue, song, id, front = false, dock, repeat = 'off', far = false }) {
  if (!dock.any) return { act: 'play' }
  const q = queueAdd(queue, song, id, front)
  if (!q) return { act: 'full', say: 'The queue is full' }
  if (dock.song && dock.ended) return { act: 'step', queue: q }
  const say = !dock.song ? 'In the queue, for when you play music again' : !front ? 'Added to the queue' : repeat === 'one' ? 'First in the queue. Repeat one is on: press next to hear it' : 'Plays next'
  return { act: 'wait', queue: q, say: far ? say + '. It joins your library when it plays' : say }
}

/** The queue after undoing clear: what was cleared, as far as there is room, then all that was added since. */
export const unclear = (queue, was) => [...was.slice(0, QUEUE_MAX - queue.length), ...queue]
/** What undo says. n: how many are in the queue now, all: how many were cleared or added. */
export const backWords = (n, all) => (n === 1 ? '1 song' : n + ' songs') + ' in the queue again' + (all > n ? `; ${all - n} had no room` : '')

export const goneWords = n => (n === 1 ? '1 song' : n + ' songs') + ' left the queue: no longer in a library'

/** What a row says of a song without a title. there: as reach says; loading: it is on its way, its file list still to come. */
export const lostWords = (there, loading = false) => loading ? 'Loading' : there === 'away' ? 'Not here right now' : 'No longer in a library'

/** The songs that follow, each named once: the order may go round, or be shorter than what is asked for. */
export function once (songs) {
  const seen = new Set()
  return songs.filter(s => !seen.has(s.id) && seen.add(s.id))
}

/**
 * Where the focus goes when the dialog is drawn again. had: the focused button's key ('up:<id>', 'down:<id>', 'drop:<id>',
 * or a button of its own), at: the row it was in. -> the key to focus: the same button; at the end of its way the other
 * one of its row; its row gone, remove in the row that took its place; null: the dialog itself.
 */
export function focusAfter (had, at, queue) {
  const [what, id] = had.split(':')
  if (!id) return had
  const n = queue.findIndex(s => s.id === id)
  if (n < 0) return queue.length ? 'drop:' + queue[Math.min(Math.max(at, 0), queue.length - 1)].id : null
  if (what === 'drop' || queue.length === 1) return 'drop:' + id
  if (what === 'up' && n === 0) return 'down:' + id
  return what === 'down' && n === queue.length - 1 ? 'up:' + id : had
}
