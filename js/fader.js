// When the dock's songs run into each other, and everything that ends it. Pure: the elements are decks.js's, how loud is
// fades.js's, and what it asks of the dock and tells it is given (app.js). Whatever ends a fade, one element is left.
import { SKIP, fadeNow } from './fades.js'

const EVERY = 50 // ms between two steps
const same = (a, b) => !!a && !!b && a.h === b.h && a.i === b.i

/**
 * createFader's dock, from the page's state S. around(hash, idx): a file's neighbours; book(), converting(): what the dock has
 * besides songs; progress(hash, idx, at, duration). The rest is passed on.
 */
export const fadeDock = ({ S, around, book, converting, progress, ...rest }) => ({
  ...rest,
  play: () => S.play,
  neighbour: () => around(S.play.hash, S.play.idx).next,
  opening: () => S.opening && { h: S.opening.hash, i: S.opening.idx },
  book: () => !!book() || !!converting(),
  heard: ({ hash, idx }, at, duration) => progress(hash, idx, at, duration)
})

/**
 * dock: what it knows, asked when it is needed; a song is { h, i } or null.
 *   play()       the play in the dock ({ hash, idx }, the same object as long as it lasts)
 *   song()       that song as the order has it, for step
 *   next()       the song that follows it by itself;  neighbour(): the next one on its album
 *   opening()    a song asked for that is still on its way
 *   film(), book(), away()  a film is open; the dock has a book or a converted file; a phone's page is out of sight
 *   hidden()     the page is out of sight, on a computer too
 *   setting()    seconds
 *   step(song)   goes on to the next song, as at an end;  pause(): the listener's pause
 *   heard(play, at, duration)  how far the song that went quiet was heard
 */
export function createFader (decks, dock, { clock = () => performance.now(), timers = globalThis } = {}) {
  let timer = 0
  let from = null // the play that goes quiet, once the dock is about the next one
  let never = null // the play that is not to fade any more
  let own = false

  const end = () => {
    timers.clearInterval(timer)
    const was = decks.cut()
    if (was && from) dock.heard(from, was.at, was.duration)
    from = null
  }
  // Half way the dock goes over to the next song, by the same way as at an end; the last one's sound goes on beside it.
  const over = () => {
    const song = dock.song()
    if (!song || decks.unheard || !same(dock.next(), decks.held)) { // the queue or the order changed, or the next one begins anew
      end()
      if (song && decks.now.ended) dock.step(song)
      return
    }
    const { hash, idx } = dock.play()
    from = { hash, idx }
    own = true
    try { dock.step(song) } finally { own = false }
  }
  const step = () => {
    if (dock.film()) return end()
    const at = decks.step(clock(), dock.hidden())
    if (at === 'half') { if (!dock.opening()) over() } // else the end came first
    else if (at === 'late' || at === 'silent') {
      if (at === 'late' && decks.held && same(dock.opening(), decks.held)) return // it is about to be taken as it sounds
      if (decks.held) never = dock.play() // not once more in this song
      end()
    } else if (at === 'over' && !decks.held) end()
    if (!decks.fading) timers.clearInterval(timer)
  }
  const begin = () => {
    const { held, now } = decks
    const play = dock.play()
    if (!held || !play || play === never || decks.fading || dock.opening() || now.paused || dock.film()) return
    const length = fadeNow({
      setting: dock.setting(),
      rate: now.playbackRate,
      at: now.currentTime,
      duration: now.duration,
      into: decks.length,
      neighbours: same(dock.neighbour(), held),
      away: dock.away(),
      can: decks.can
    })
    if (length && decks.join(length)) timer = timers.setInterval(step, EVERY)
  }
  decks.hear('timeupdate', begin)
  decks.hear('pause', () => { if (!decks.now.ended) { end(); decks.drop() } })
  decks.hear('seeking', end)
  return {
    /** The step to the next song under way is the fade's, not the listener's. */
    get own () { return own },
    /** The song that plays has ended while both sound. */
    over,
    end,
    /** Another file is asked for by hand. song: it is one: this one goes quiet quickly, where songs fade; anything else stops at once. */
    leave (song) {
      if (!song || dock.book() || decks.now.paused || dock.away() || !decks.can || !dock.setting()) return dock.pause()
      decks.leave(SKIP, () => !!dock.opening(), { clock, timers })
      end()
    }
  }
}
