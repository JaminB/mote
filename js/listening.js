// The moments around listening to a book: coming back after a while, falling asleep, a thumb that slipped
// on the seek bar, another device that went further. Decisions only; app.js holds the player and the clock.
// A place is { at: which file of the recording, t: seconds into it }; a time is seconds into the book.
import { bookProgress, bookTime, placeAt, timeline } from './books.js'
import { fmtDuration } from './format.js'

/** Seconds to go back on resuming after so many seconds away: enough to pick up the thread again. */
export const rewindFor = away => !(away >= 60) ? 0 : away < 3600 ? 10 : away < 86400 ? 30 : 60

/** `by` seconds before a place, over the start of its file if need be, never before the book's start. */
export function backFrom (chapters, { at, t }, by) {
  if (!(by > 0)) return { at, t }
  const now = bookTime(chapters, at, t)
  return now == null ? { at, t: Math.max(0, t - by) } : placeAt(chapters, now - by)
}

/** When the listener was last heard from in this recording, in seconds. */
export const lastHeard = chapters => chapters.reduce((m, c) => Math.max(m, c.pos?.[2] || 0, c.w || 0), 0)

/** Where "resume" starts a recording: a little before the place it was left, by how long ago that was. */
export function resumePlace (chapters, now = Date.now() / 1000) {
  const p = bookProgress(chapters)
  if (!p.started || p.finished) return { at: 0, t: 0 }
  return backFrom(chapters, p, rewindFor(now - lastHeard(chapters)))
}

/**
 * Did another device or tab go somewhere else while this player sat paused? here: this player's place;
 * savedAt: when it last kept it (seconds). -> the newer place, or null. Without this a paused page would
 * play on from its old place and, saving it, lose the newer one.
 */
export function newerPlace (chapters, here, savedAt) {
  if (!(lastHeard(chapters) > savedAt + 1)) return null
  const p = bookProgress(chapters)
  if (!p.started || p.finished) return null
  const a = bookTime(chapters, p.at, p.t); const b = bookTime(chapters, here.at, here.t)
  const near = a != null && b != null ? Math.abs(a - b) <= 30 : p.at === here.at && Math.abs(p.t - here.t) <= 30
  return near ? null : { at: p.at, t: p.t }
}

/* ---- sleep timer ---- */

export const SLEEP_CHOICES = [15, 30, 45, 60]
const FADE = 20 // the last seconds get quieter
const AWAKE = 120 // a control used this close to the stop asks for the whole time again

/**
 * Counts only while the book plays: a pause does not use it up. choice: minutes, or 'chapter' for the end
 * of the chapter playing (never faded: its last words matter). It remembers where the listener last did
 * something, which is the last place they were surely awake.
 */
export function createSleep ({ now = Date.now } = {}) {
  let s = null
  return {
    get choice () { return s ? s.minutes || 'chapter' : 0 },
    /** Seconds until it stops, as of the last tick; null when off or not known yet. */
    get left () { return s ? s.left : null },
    set (choice, { time = 0, chapter = 0 } = {}) {
      const minutes = choice === 'chapter' ? 0 : choice
      s = choice ? { minutes, chapter, left: minutes ? minutes * 60 : null, time, last: null } : null
    },
    /** The listener used a control: play, skip, a jump. */
    touch ({ time, chapter }) {
      if (!s) return
      s.time = time
      if (!s.minutes) s.chapter = chapter
      else if (s.left <= AWAKE) s.left = s.minutes * 60
    },
    pause () { if (s) s.last = null },
    /** While playing. chapterLeft: seconds of listening to the chapter's end. -> null when off. */
    tick ({ chapter = 0, chapterLeft = Infinity } = {}) {
      if (!s) return null
      const t = now()
      if (s.minutes) { if (s.last != null) s.left -= Math.max(0, t - s.last) / 1000 } else s.left = chapterLeft
      s.last = t
      const stop = s.minutes ? s.left <= 0 : chapter !== s.chapter || chapterLeft <= 0.4
      const out = { stop, time: s.time, gain: s.minutes && !stop ? Math.min(1, s.left / FADE) : 1 }
      if (stop) s = null
      return out
    }
  }
}

export const sleepText = ({ choice, left }) => !choice ? '' : choice === 'chapter' ? 'stops after this chapter' : 'stops in ' + fmtDuration(left)

/* ---- the way back ---- */

const JUMP = 60 // a shorter jump needs no way back
const SAME_MOVE = 10 // seconds of listening: jumps this close together are one search for a place

/** One place to go back to, offered for a while of listening after a big jump. */
export function createWayBack () {
  let w = null
  return {
    get time () { return w ? w.time : null },
    jump (from, to) {
      if (from == null || to == null) return
      const start = w && w.heard < SAME_MOVE ? w.time : from
      if (Math.abs(start - to) > JUMP) w = { time: start, left: 120, heard: 0 }
      else if (start !== from) w = null // back where it began
    },
    /** Offer this place, for so many seconds of listening. */
    keep (time, left = 600) { w = { time, left, heard: SAME_MOVE } },
    clear () { w = null },
    /** So many seconds were heard. -> true when the offer just ran out. */
    tick (seconds) {
      if (!w) return false
      w.left -= seconds; w.heard += seconds
      if (w.left > 0) return false
      w = null
      return true
    }
  }
}

/** Seconds of the whole recording as { left } text at a playback speed: "4h 2m left". */
export function leftText (chapters, time, rate = 1) {
  const line = timeline(chapters)
  return line && time != null ? fmtDuration(Math.max(1, (line.total - time) / (rate > 0 ? rate : 1))) + ' left' : ''
}
