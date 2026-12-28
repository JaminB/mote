// The dock's two audio elements: one plays, the other gets the next song ready shortly before the end, so that it starts
// sooner, or sounds already while the last one goes quiet (fades.js). Pure but for the elements it is given (make). What
// plays is `now`; everything in app.js speaks to that one and hears only that one. The second is an extra: whenever it is
// not ready, not allowed or fails, `now` itself loads the next song when it is asked for, as with one element.
import { gains } from './fades.js'

const LEAD = 20 // seconds before the end, or before the fade
const FAILS = 3 // songs in a row that the second element could not load: then it is left alone
const LATE = 400 // ms between two steps of a fade: a tab that is held back makes no curve
const TO_END = 1 // seconds: a length worked out from the bit rate can lie past what there is

/** Is the song in the element from `at` to `end`? buffered: a TimeRanges. */
export function loadedTo (buffered, at, end) {
  for (let n = 0; n < (buffered?.length || 0); n++) if (buffered.start(n) <= at + 0.5 && buffered.end(n) >= end) return true
  return false
}

/**
 * May the next song be loaded beside the one that plays? device: deviceOf. converting: the converter makes the sound.
 * fade: seconds the two are to be heard together. Not on an iPhone (one element at a time), nor on a phone whose page is out
 * of sight; and nothing is taken from the song that plays, which must be here to its end.
 */
export function mayLoad ({ device, hidden, book, converting, paused, at, duration, rate, buffered, fade = 0 }) {
  if (device === 'ios' || (device === 'android' && hidden) || book || converting || paused) return false
  return (duration - at) / (rate || 1) <= LEAD + fade && loadedTo(buffered, at, duration - TO_END)
}

/** platform.js detectPlatform, but that an Android device which asks for desktop sites calls itself Linux. */
export const deviceOf = (platform, touchPoints = 0) => /^linux/.test(platform || '') && touchPoints > 0 ? 'android' : platform

const same = (a, b) => !!a && !!b && a.h === b.h && a.i === b.i

export function createDecks (make) {
  let now = make()
  let other = null // made when first needed
  let held = null // { h, i, url, at }: the song in it, and the second it starts at
  let left = false // it is the one that played before, kept until the new one sounds
  let off = false // this browser refused to play it, or it failed too often
  let fails = 0
  let bad = null // the song that could not be loaded there
  let fade = null // { out, into, from, length, half, last }: both sound. From take on, `now` is into
  let volume = 1; let level = 1 // the listener's, and what the page makes of it (a sleep timer, a song left by hand)
  const heard = []
  const told = []
  let changed = () => {}
  // an iPhone keeps the volume to itself
  now.volume = 0.5
  const settable = now.volume === 0.5
  now.volume = 1

  const part = () => fade.out.ended ? 1 : (fade.out.currentTime - fade.from) / fade.length
  const sound = () => {
    const loud = (el, gain) => { el.volume = Math.min(1, Math.max(0, volume * level * gain)) }
    if (!fade) return loud(now, 1)
    const g = gains(part())
    loud(fade.out, g.out); loud(fade.into, g.into)
  }
  // the speed's default too, since loading a file goes back to that
  const alike = (el, as) => { for (const k of ['muted', 'preservesPitch', 'defaultPlaybackRate', 'playbackRate']) if (as[k] !== undefined) el[k] = as[k] }
  const clear = el => { el.onloadedmetadata = null; el.removeAttribute('src'); el.load() }
  const wire = (el, type, fn) => el.addEventListener(type, ev => { if (el === now) fn(ev) })
  const drop = () => {
    if (!held) return
    held = fade = null
    other.pause(); clear(other)
    sound(); changed()
  }
  const count = () => { if (++fails >= FAILS) off = true }
  const lost = () => { bad = held; count(); drop() }
  const failed = ev => { if (held && ev.target === other) lost() }
  const second = () => {
    other = make()
    for (const el of [now, other]) el.addEventListener('error', failed)
    for (const [type, fn] of heard) wire(other, type, fn)
  }
  const swap = () => {
    alike(other, now);
    [now, other] = [other, now]
    if (!fade) other.pause()
    sound()
    for (const fn of told) fn(now)
  }
  const settle = () => { if (left && !fade) { left = false; clear(other) } }
  return {
    get now () { return now },
    /** The song in the second element: { h, i, at } | null */
    get held () { return held },
    /** Its length, once known. */
    get length () { return held ? other.duration : NaN },
    /** May songs fade here, as far as is known: volumes can be set, and a second element was not refused. */
    get can () { return settable && !off },
    get settable () { return settable },
    /** The listener's volume, whatever a fade makes of it at the moment. */
    get volume () { return settable ? volume : now.volume },
    set volume (v) { volume = v; sound() },
    get muted () { return now.muted },
    set muted (v) { now.muted = v; if (fade) alike(other, now) },
    set level (v) { level = v; sound() },
    set rate (r) { now.defaultPlaybackRate = r; now.playbackRate = r; if (fade) alike(other, now) },
    /** Hears an event of the element that plays, whichever it is. */
    hear (type, fn) { heard.push([type, fn]); wire(now, type, fn); if (other) wire(other, type, fn) },
    /** fn(now): another element plays from here on, before it sounds alone. Its loadedmetadata has been: it is not heard any more. */
    turned (fn) { told.push(fn) },
    /** fn(): another song is in the second element, or none; not on take. */
    changed (fn) { changed = fn },
    /** place(duration): the second the song starts at, null for its beginning. */
    load ({ h, i }, url, place = () => null) {
      const song = { h, i, url, at: 0 }
      if (off || same(bad, song) || (same(held, song) && held.url === url)) return
      if (fade && !held) return // the song before still goes quiet in it
      if (fade) drop()
      if (!other) second()
      left = false; held = song
      other.onloadedmetadata = () => { song.at = place(other.duration) ?? 0; if (song.at) other.currentTime = song.at }
      other.src = url
      changed()
    },
    drop,
    /**
     * This song is to be played. -> { at }: it was ready, and `now` is the element that holds it, as loud and as fast. It starts
     * at `at`, or did already, when they fade; else the other is silent. null: it was not ready.
     */
    take ({ h, i }, url) {
      if (!same(held, { h, i }) || held.url !== url || other.error || (!fade && other.readyState < 3)) { drop(); return null }
      const { at } = held
      held = null; left = true
      other.onloadedmetadata = null
      swap()
      return { at }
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
    },

    /** Both sound now. */
    get fading () { return !!fade },
    /** The song held starts beside the one that plays, for the `length` seconds that are left of that. -> false: it is not ready for it */
    join (length) {
      if (!held || fade || other.readyState < 3 || !loadedTo(other.buffered, held.at, held.at + length)) return false
      const mine = fade = { out: now, into: other, from: now.currentTime, length, half: false, last: null }
      alike(other, now)
      sound()
      other.play().catch(err => {
        if (fade !== mine || !held || err.name === 'AbortError') return
        if (err.name === 'NotAllowedError') { off = true; drop() } else lost()
      })
      return true
    },
    /**
     * Makes them as loud as they are to be now, at the place the first has come to. t: ms, any clock. -> 'late': the steps come too
     * seldom, so the fade is to be cut; 'half': the second is to be taken (said once); 'silent': it does not move, so
     * the fade is to be cut; 'over': the first has ended; else null
     */
    step (t) {
      if (!fade) return null
      const late = fade.last != null && t - fade.last > LATE
      fade.last = t
      if (late) return 'late'
      sound()
      const p = part()
      if (held && !fade.half && p >= 0.5) {
        if (fade.into.currentTime <= held.at) return 'silent'
        fade.half = true
        return 'half'
      }
      return p >= 1 ? 'over' : null
    },
    /**
     * Ends the fade, at the listener's volume. Before the second is taken, the first plays on, and the second waits at its start
     * again; after that the first stops. -> { at, duration } of the first where it stopped; else null
     */
    cut () {
      if (!fade) return null
      const { out, into } = fade
      const over = part() >= 1
      fade = null
      if (held) {
        into.pause(); into.currentTime = held.at
        sound()
        return null
      }
      const { currentTime, duration } = out
      out.pause()
      settle(); sound()
      return { at: over ? duration : currentTime, duration }
    }
  }
}
