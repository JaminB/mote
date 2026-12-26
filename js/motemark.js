// The Mote mark: a small diamond and a name that say part of what plays comes from one of your other
// Motes (never from a library a share link opened: nothing is fetched from there). Hollow: that Mote holds
// part of it and stands by; filled: its pieces are arriving. Pure: app.js gathers the facts and draws the
// answer in the loader's head, in the player's header and, when the player fills the window, over the film.
import { MOTE_GIVING_FOR } from './stages.js'

export const MARK_KEEP = 30 // seconds a mark stays after the last Mote let go: a Mote that comes and goes must not blink
export const MARK_HOLD = 60 // seconds after its last piece a Mote still counts as sending while the film plays: a film buffered ahead takes pieces in bursts
export const MARK_NAME = 16 // characters of a Mote's name the mark shows
export const MARK_STALE = 15 // seconds after which what `/state` said of your Motes is no longer gone by: the bridge went away
export const OVER_FOR = 4 // seconds the mark lies over a film that fills the window
export const OVER_QUIET = 300 // seconds without a piece after which the next one shows it there again

/**
 * The mark's words, or null (no mark). attached: one of your Motes holds pieces of this torrent; giving: it
 * sends them now; name: lenderName(), '' when it cannot be told which.
 * -> { state: 'giving' | 'by', text (cut to fit), words (for a screen reader, the whole name), said (a sentence) }
 */
export function moteMark ({ attached = false, giving = false, name = '' } = {}) {
  if (!attached && !giving) return null
  const chars = [...(typeof name === 'string' ? name.trim() : '')]
  const who = chars.join('') || 'your other Mote'
  const Who = chars.join('') || 'Your other Mote'
  const text = chars.length > MARK_NAME ? chars.slice(0, MARK_NAME - 1).join('').trimEnd() + '…' : who
  return giving
    ? { state: 'giving', text, words: who + ', sending this', said: Who + ' is sending this.' }
    : { state: 'by', text, words: who + ', holds part of this', said: Who + ' holds part of this and is not sending now.' }
}

/**
 * What the mark goes by. fromMotes: the torrent's (`/state`, or with `live` the events stream), read at `at` (ms);
 * giving: moteWatch's word, about the torrent; whole: the file that plays is whole on disk, so whatever a Mote
 * sends now is another file of the torrent, and this one takes nothing from anyone; on, fromMotesOn: the bridge's
 * settings as last read (on null: not read yet).
 * -> { attached, giving, off, whole } for markHold
 */
export function markFacts ({ fromMotes = null, at = null, giving = false, whole = false, on = null, fromMotesOn = false } = {}, now) {
  const fresh = fromMotes?.live === true || now - (at ?? 0) < MARK_STALE * 1000
  return { attached: !whole && fromMotes?.attached === true && fresh, giving: !whole && giving, off: on !== null && !fromMotesOn, whole }
}

/**
 * The facts held still, so the mark never flickers. prev: the last answer or null; facts: { attached, giving
 * (moteWatch: it lasts MOTE_GIVING_FOR s after a piece), off (the setting "play from your other Motes" is known
 * to be off), whole (markFacts: "sending" ends at once) }; now in ms; playing: the film plays (not the loader before it).
 * -> null (no mark) | { giving, gaveAt, lostAt }
 */
export function markHold (prev, { attached = false, giving = false, off = false, whole = false } = {}, now, playing = false) {
  if (!attached && (off || !prev)) return null
  const lostAt = attached ? null : prev.lostAt ?? now
  if (lostAt != null && now - lostAt >= MARK_KEEP * 1000) return null
  const gaveAt = giving ? now : whole ? null : prev?.gaveAt ?? null
  const hold = playing ? (MARK_HOLD - MOTE_GIVING_FOR) * 1000 : 0
  return { giving: giving || (gaveAt != null && now - gaveAt < hold), gaveAt, lostAt }
}

/**
 * Whether the mark lies over the film. Only where the header is off screen (fill): while paused, for OVER_FOR s
 * when playback starts with a Mote sending, and again when one sends after OVER_QUIET s of none. prev: the last
 * answer, null before playback (call it once per tick from the first tick that plays). giving: moteWatch's word.
 * -> { on, until, gaveAt }
 */
export function overDue (prev, { fill = false, paused = false, giving = false } = {}, now) {
  const from = prev || { until: giving ? now + OVER_FOR * 1000 : 0, gaveAt: now }
  const again = giving && now - from.gaveAt >= OVER_QUIET * 1000
  const until = again ? now + OVER_FOR * 1000 : from.until
  return { on: fill && (paused || now < until), until, gaveAt: giving ? now : from.gaveAt }
}
