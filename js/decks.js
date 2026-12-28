// The dock's two audio elements: one plays, the other gets the next song ready shortly before the end, so that it starts
// sooner, or sounds already while the last one goes quiet (fades.js). Pure but for the elements it is given (make). What
// plays is `now`; everything in app.js speaks to that one and hears only that one. The second is an extra: whenever it is
// not ready, not allowed or fails, `now` itself loads the next song when it is asked for, as with one element.
import { gains } from './fades.js'

const LEAD = 20 // seconds before the end, or before the fade
const FAILS = 3 // songs in a row that the second element could not load: then it is left alone
const LATE = 400 // ms between two steps of a fade: a hidden tab that is held back makes no curve; a page in sight has hung
const CATCH_UP = 200 // ms in which the volumes go to their place after a page hung
const STILL = 500 // ms without a move: the song that goes quiet has stopped, though it never ended
const RISE = 0.1 // of full: a tab that is held back must not come back loud all at once
const TICK = 25 // ms between two steps of what is set in motion here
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

/** What the dock says of a volume below full; '' at full, or where the browser keeps it. */
export const volumeWords = ({ volume, muted, settable }) => settable && (muted || volume < 1) ? `volume ${muted ? 0 : Math.min(99, Math.round(volume * 100))}%` : ''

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
  let held = null // { h, i, url, at }: the song in it, and the second it starts at
  let left = false // it is the one that played before, kept until the new one sounds
  let off = false // this browser refused to play it, or it failed too often
  let fails = 0
  let bad = null // the song that could not be loaded there
  let fade = null // { out, into, from, length, whole, half, last, seen, p, loud, hung, waited }: both sound. From take on, `now` is into
  let volume = 1; let level = 1 // the listener's, and what the page makes of it (a sleep timer)
  let quit = null // { gain, done }: the song that plays is left by hand and goes quiet
  let rising = null // the timer of the volume on its way back to full
  const heard = []
  const told = []
  let changed = () => {}
  let volumed = () => {}
  // an iPhone keeps the volume to itself
  now.volume = 0.5
  const settable = now.volume === 0.5
  now.volume = 1

  const part = () => fade.out.ended ? 1 : (fade.out.currentTime - fade.from) / fade.length
  const sound = () => {
    const loud = (el, gain) => { el.volume = Math.min(1, Math.max(0, volume * level * gain)) }
    if (!fade) return loud(now, quit ? quit.gain : 1)
    fade.p = part()
    const to = gains(fade.p)
    const { from, done } = fade.hung || { from: to, done: 1 }
    fade.loud = { out: from.out + (to.out - from.out) * done, into: from.into + (to.into - from.into) * done }
    loud(fade.out, fade.loud.out); loud(fade.into, fade.loud.into)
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
  const unheard = () => !!fade && !!held && fade.out.ended && fade.p < 1 / 3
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
  // step(p): p from 0 to 1 in so many seconds by the clock, however seldom the timer comes, until step says false
  const during = (seconds, step, { clock = () => performance.now(), timers = globalThis } = {}) => {
    const from = clock()
    const timer = timers.setInterval(() => {
      const p = Math.min(1, (clock() - from) / 1000 / seconds)
      let on = false
      try { on = step(p) } finally { if (!on) stop() }
    }, TICK)
    const stop = () => timers.clearInterval(timer)
    return stop
  }
  const stay = () => { rising?.(); rising = null }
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
    set volume (v) { stay(); volume = v; sound(); volumed() },
    get muted () { return now.muted },
    set muted (v) { if (v) stay(); now.muted = v; if (fade) alike(other, now); volumed() },
    /** fn(): the listener's volume changed, or whether it is muted. */
    volumed (fn) { volumed = fn },
    /** The listener's volume goes back to full in so many seconds, from silence when it was muted, and never by a leap. Setting one stops it, and so does muting. */
    rise (seconds, by) {
      stay()
      if (now.muted) { volume = 0; sound(); this.muted = false }
      const from = volume
      rising = during(seconds, p => { volume = Math.min(volume + RISE, from + (1 - from) * p); sound(); volumed(); return volume < 1 }, by)
    },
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
    /** The first ended while the page hung, and too little of the second was loud enough to be heard: it is to begin anew. */
    get unheard () { return unheard() },
    /** The song held starts beside the one that plays, for the `length` seconds that are left of that. -> false: it is not ready for it */
    join (length) {
      if (!held || fade || other.readyState < 3 || !loadedTo(other.buffered, held.at, held.at + length)) return false
      const mine = fade = { out: now, into: other, from: now.currentTime, length, whole: now.duration, half: false, last: null, seen: null }
      alike(other, now)
      sound()
      other.play().catch(err => {
        if (fade !== mine || !held || err.name === 'AbortError') return
        if (err.name === 'NotAllowedError') { off = true; drop() } else lost()
      })
      return true
    },
    /**
     * Makes them as loud as they are to be now, at the place the first has come to. t: ms, any clock. A page in sight that hung
     * goes on from there, in CATCH_UP. -> 'late': the page is hidden and the steps come too seldom, or the second is unheard, so
     * the fade is to be cut; 'half': the
     * second is to be taken (said once); 'silent': the second does not move, so the fade is to be cut; 'over': the first has
     * ended, or once the second is taken it stopped in any other way; else null
     */
    step (t, hidden = false) {
      if (!fade) return null
      const first = fade.last == null
      const late = !first && t - fade.last > LATE
      fade.last = t
      const { out } = fade
      if (fade.seen?.at !== out.currentTime) fade.seen = { at: out.currentTime, t }
      else if (late && !fade.seen.hung) Object.assign(fade.seen, { t, hung: true }) // while the page hung nobody looked whether it moves
      if ((late && hidden) || unheard()) return 'late'
      if (late && !(fade.hung?.done < 1)) fade.hung = { from: fade.loud, t }
      if (fade.hung) fade.hung.done = Math.min(1, (t - fade.hung.t) / CATCH_UP)
      sound()
      if (!held && (out.error || (out.paused && !out.ended) || t - fade.seen.t >= STILL)) return 'over'
      const p = part()
      if (held && !fade.half && p >= 0.5) {
        if (fade.into.currentTime <= held.at) {
          if (!(late || first) || fade.waited) return 'silent'
          fade.waited = true // it had no time to begin: one step more
          return null
        }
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
      const { out, into, whole, seen } = fade
      const over = part() >= 1
      fade = null
      if (held) {
        into.pause(); into.currentTime = held.at
        sound()
        return null
      }
      const at = over ? whole : out.currentTime || seen?.at || 0 // one that failed may have lost its place
      out.pause()
      settle(); sound()
      return { at, duration: whole }
    },
    /** A song left by hand goes quiet: a promise while it does, else null. */
    get leaving () { return quit?.done || null },
    /**
     * The one that plays goes quiet in so many seconds, from as loud as it is, and is paused; at once when it is paused meanwhile or
     * wanted() says no. Then `now` is as loud as the listener has it again. Asked again meanwhile, it goes on as it does.
     */
    leave (seconds, wanted = () => true, by) {
      if (quit) return quit.done
      const from = fade ? fade.loud[now === fade.out ? 'out' : 'into'] : 1
      const mine = quit = { gain: from, done: null }
      mine.done = new Promise(resolve => {
        during(seconds, p => {
          let on = false
          try {
            mine.gain = from * gains(p).out
            on = p < 1 && !now.paused && wanted()
            if (on) sound()
          } finally { if (!on) { now.pause(); quit = null; sound(); resolve() } }
          return on
        }, by)
      })
      return mine.done
    }
  }
}
