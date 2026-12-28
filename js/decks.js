// The dock's two audio elements: one plays, the other gets the next song ready shortly before the end, so that it starts
// sooner. Pure but for the elements it is given (make). What plays is `now`; everything in app.js speaks to that one and
// hears only that one. The second is an extra: whenever it is not ready, not allowed or fails, `now` itself loads the next
// song when it is asked for, as with one element.
const LEAD = 20 // seconds before the end
const FAILS = 3 // songs in a row that the second element could not load: then it is left alone
const TO_END = 1 // seconds: a length worked out from the bit rate can lie past what there is

/** Is all of the song from `at` on in the element? buffered: a TimeRanges. */
export function loadedToEnd (buffered, at, duration) {
  for (let n = 0; n < (buffered?.length || 0); n++) if (buffered.start(n) <= at + 0.5 && buffered.end(n) >= duration - TO_END) return true
  return false
}

/**
 * May the next song be loaded beside the one that plays? device: platform.js detectPlatform. converting: the converter makes
 * the sound. Not on an iPhone (one element at a time), nor on a phone whose page is out of sight; and nothing is taken from
 * the song that plays, which must be here to its end.
 */
export function mayLoad ({ device, hidden, book, converting, paused, at, duration, rate, buffered }) {
  if (device === 'ios' || (device === 'android' && hidden) || book || converting || paused) return false
  return (duration - at) / (rate || 1) <= LEAD && loadedToEnd(buffered, at, duration)
}

/** platform.js detectPlatform, but that an Android device which asks for desktop sites calls itself Linux. */
export const deviceOf = (platform, touchPoints = 0) => /^linux/.test(platform || '') && touchPoints > 0 ? 'android' : platform

const same = (a, b) => !!a && !!b && a.h === b.h && a.i === b.i

/**
 * Is the next song's torrent to be opened ahead of its turn? Once in a play, or one that cannot be opened would be tried all
 * the time; again when it was open and has been let go of since. play: the play in the dock, the same object as long as it
 * lasts. torrent: the song's, while the page has it.
 */
export function createAhead () {
  let asked = null // { play, song }
  return (play, song, torrent) => {
    if (torrent?.ready) asked = null
    if (torrent || (asked?.play === play && same(asked.song, song))) return false
    asked = { play, song }
    return true
  }
}

export function createDecks (make) {
  let now = make()
  let other = null // made when first needed
  let held = null // { h, i, url }: the song in it
  let left = false // it is the one that played before, kept until the new one sounds
  let off = false // this browser refused to play it, or it failed too often
  let fails = 0
  let bad = null // the song that could not be loaded there
  const heard = []
  const told = []
  let changed = () => {}
  const clear = el => { el.onloadedmetadata = null; el.removeAttribute('src'); el.load() }
  const wire = (el, type, fn) => el.addEventListener(type, ev => { if (el === now) fn(ev) })
  const drop = () => { if (held) { held = null; clear(other); changed() } }
  const count = () => { if (++fails >= FAILS) off = true }
  const failed = ev => { if (held && ev.target === other) { bad = held; count(); drop() } }
  const second = () => {
    other = make()
    for (const el of [now, other]) el.addEventListener('error', failed)
    for (const [type, fn] of heard) wire(other, type, fn)
  }
  const swap = () => {
    // before its first sound; the speed's default too, since loading a file goes back to that
    for (const k of ['volume', 'muted', 'preservesPitch', 'defaultPlaybackRate', 'playbackRate']) if (now[k] !== undefined) other[k] = now[k]
    ;[now, other] = [other, now]
    other.pause()
    for (const fn of told) fn(now)
  }
  const settle = () => { if (left) { left = false; clear(other) } }
  return {
    get now () { return now },
    /** The song in the second element: { h, i } | null */
    get held () { return held },
    /** Hears an event of the element that plays, whichever it is. */
    hear (type, fn) { heard.push([type, fn]); wire(now, type, fn); if (other) wire(other, type, fn) },
    /** fn(now): another element plays from here on, before it sounds. Its loadedmetadata has been: it is not heard any more. */
    turned (fn) { told.push(fn) },
    /** fn(): another song is in the second element, or none; not on take. */
    changed (fn) { changed = fn },
    load ({ h, i }, url) {
      const song = { h, i, url }
      if (off || same(bad, song) || (same(held, song) && held.url === url)) return
      if (!other) second()
      left = false; held = song
      other.src = url
      changed()
    },
    drop,
    /** This song is to be played. -> true: it was ready, `now` is the element that holds it, as loud and as fast, and the other is silent. */
    take ({ h, i }, url) {
      if (!same(held, { h, i }) || held.url !== url || other.error || other.readyState < 3) { drop(); return false }
      held = null; left = true
      swap()
      return true
    },
    /** The one taken was stopped, or something else was asked for, before it sounded: the one before lets go of its file. */
    settle,
    /** It sounds: the same, and failures count from the start again. */
    sounds () { fails = 0; settle() },
    /**
     * The one just taken did not play: back to the element that played before, which loads the song itself. refused: the
     * browser wants a press for it: one element for good. Anything else counts for this song.
     */
    back (refused = false) {
      swap()
      left = false
      if (refused) off = true; else count()
      clear(other)
    }
  }
}
