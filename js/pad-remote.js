// The remote app's decisions: connection states and their words, the progress bar between the page's
// messages, believing its own presses before the page confirms them, holds and swipes, which buttons
// apply. Pure; remote/remote.js draws the screen and sends what these decide.
import { fmtTime } from './format.js'
import { parsePair } from './pad-pair.js'

export const HOLD_MS = 400 // a press held this long starts repeating
export const REPEAT_MS = 110
export const TRUST_MS = 2000 // the phone's own press wins over older page states for this long
export const TYPED_MS = 500 // the phone's text wins over the page's for this long after a keystroke
export const TEXT_EVERY_MS = 80 // the whole field is sent at most this often while typing
export const SWIPE_PX = 24 // a move this far inside the ring is a swipe, not a tap
export const SLOW_MS = 4000 // "still looking"
export const GIVE_UP_MS = 12000 // "not answering"
export const RETRY_S = [1, 2, 4, 8]

/**
 * A button that sends its press when the finger lands also gets the click the browser makes when it
 * lifts, however long the hold was: that click is the same press and is skipped. A click with no
 * pointerdown before it (a keyboard, a screen reader: detail 0, or a click alone) is a press of its own.
 * -> { down() on a pointerdown that sent, cancel() when no click will follow, click(detail) -> send? }
 */
export function tapGuard () {
  let sent = false
  return {
    down () { sent = true },
    cancel () { sent = false },
    click (detail) {
      const was = sent
      sent = false
      return detail === 0 || !was
    }
  }
}

/**
 * One finger owns a hold until it lifts: a second finger on the same control (or the ring) is ignored, so
 * its timers never overwrite the first's and a repeat always stops when the hold ends.
 * -> { take(id) -> owns it now?, is(id), free(id) -> was it the owner? }
 */
export function pointerOwner () {
  let owner = null
  return {
    take (id) { if (owner !== null) return false; owner = id; return true },
    is: id => owner !== null && owner === id,
    free (id) { if (owner === null || owner !== id) return false; owner = null; return true }
  }
}

/**
 * A new pairing that failed for good ('gone', 'used', 'fake') gives back the pairings it replaced or
 * pushed out: a dead link never costs the phone a pairing that works.
 */
export const undoPairing = state => state === 'gone' || state === 'used' || state === 'fake'

/**
 * A launch that focused the installed remote (launch_handler focus-existing) -> the pairing its address
 * carries, or null. Only an address of this origin counts. url: launchQueue's targetURL.
 */
export function launchPair (url, origin) {
  let u
  try { u = new URL(String(url)) } catch { return null }
  return u.origin === origin && u.hash.includes('p=') ? parsePair(u.hash) : null
}

/** Which way a swipe went, or null for a tap. */
export function swipeDir (dx, dy, min = SWIPE_PX) {
  if (!Number.isFinite(dx) || !Number.isFinite(dy) || Math.hypot(dx, dy) < min) return null
  return Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : (dy > 0 ? 'down' : 'up')
}

/** The delay before reconnect attempt n (0-based), in ms; past the list, null: stop and offer "try again". */
export const retryDelay = n => Number.isInteger(n) && n >= 0 && n < RETRY_S.length ? RETRY_S[n] * 1000 : null

/** Where the item is now, moved on from the page's last word by the phone's own clock. */
export function livePos (play, now, skew = 0) {
  if (!play) return 0
  const pos = play.paused ? play.pos : play.pos + Math.max(0, now - skew - play.at) / 1000 * play.rate
  return play.dur > 0 ? Math.min(play.dur, pos) : pos
}

/**
 * The page's clock against the phone's: the page stamps `at` when it sends, so the difference at arrival
 * (less half the round trip, unknown here, so none) is the skew. Smoothed so one late message does not jump the bar.
 */
export const nextSkew = (skew, at, arrived) => skew == null ? arrived - at : skew + ((arrived - at) - skew) / 4

/**
 * Should a page state replace what the phone shows? Not while the phone's own newer press is unconfirmed
 * (the state's ack is below the press's seq) and younger than TRUST_MS: that state predates the press.
 */
export const takeState = ({ ack, sent, sentAt, now }) => ack >= sent || now - sentAt > TRUST_MS

/** Should the page's field value replace the phone's? Not while the phone is typing. */
export const takeText = ({ typedAt, now }) => now - typedAt > TYPED_MS

export const REFUSED_BUZZ = [6, 40, 6]
export const EDGE_BUZZ = 4 // a tick: as far as it goes that way

/**
 * What the phone does with a nope (pad-wire fromTv): an arrow at the edge only ticks; a refusal buzzes and
 * says so. -> { buzz: a vibrate pattern, toast: words or null }
 */
export const nopeSays = m => m?.why === 'edge' ? { buzz: EDGE_BUZZ, toast: null } : { buzz: REFUSED_BUZZ, toast: REMOTE_TEXT.refused }

/** Which buttons do something in the page's state. play: checkPlay's or null. */
export function liveKeys (play) {
  const on = new Set(['up', 'down', 'left', 'right', 'ok', 'back', 'home'])
  if (!play) return on
  for (const k of ['toggle', 'rew', 'ffw', 'prev', 'next', 'fill', 'vol-up', 'vol-down', 'mute']) on.add(k)
  return on
}

/** How far ⏪ / ⏩ jump, in seconds, for the words on the buttons. */
export const jump = play => play?.kind === 'book' ? 30 : 10

/** "12:04". */
export const clock = s => fmtTime(Math.max(0, s || 0))

/** The scrub bar's words for a screen reader: "12 minutes 4 seconds of 14 minutes 48 seconds". */
export function spokenTime (pos, dur) {
  const say = s => {
    s = Math.floor(Math.max(0, s || 0))
    const h = Math.floor(s / 3600); const m = Math.floor(s / 60) % 60; const sec = s % 60
    const part = (n, w) => n ? `${n} ${w}${n === 1 ? '' : 's'}` : ''
    return [part(h, 'hour'), part(m, 'minute'), part(sec, 'second')].filter(Boolean).join(' ') || '0 seconds'
  }
  return dur > 0 ? `${say(pos)} of ${say(dur)}` : say(pos)
}

/** The connection as one state: idle | connecting | slow | live | lost | gone | used | fake | offline | asleep. */
export const STATES = new Set(['idle', 'connecting', 'slow', 'live', 'lost', 'gone', 'used', 'fake', 'offline', 'asleep'])

/** What to say under the header. tv: the page's name; play: what plays (for "press any key"). */
export function statusLine (state, tv, { gesture = false, others = [] } = {}) {
  const name = tv || 'Mote'
  switch (state) {
    case 'connecting': return { dot: 'wait', text: 'Connecting…' }
    case 'slow': return { dot: 'wait', text: `Still looking for ${name}…` }
    case 'live':
      if (gesture) return { dot: 'live', text: `Press any key on ${name} once.` }
      if (others.length) return { dot: 'live', text: `${others.join(', ')} ${others.length === 1 ? 'is' : 'are'} also connected.` }
      return { dot: 'live', text: '' }
    case 'lost': return { dot: 'warn', text: `Lost ${name}. Reconnecting…` }
    case 'asleep': return { dot: 'off', text: `${name} is not answering. Mote must be open on it.`, retry: true }
    case 'gone': return { dot: 'off', text: `Removed on ${name}.`, forget: true }
    case 'used': return { dot: 'off', text: 'That link is used up. Make a new one on the TV.', forget: true }
    case 'fake': return { dot: 'bad', text: `Something answered as ${name} but could not prove it. Pair again.`, forget: true }
    case 'offline': return { dot: 'off', text: 'This phone is offline.', retry: true }
    default: return { dot: 'off', text: '' }
  }
}

/** A handshake's or signal's failure code -> the state to show. */
export function failState (code) {
  if (code === 'gone' || code === 'used' || code === 'fake') return code
  if (code === 'offline') return 'offline'
  if (code === 'bad') return 'fake'
  return 'asleep'
}

/** A name for this phone the page shows until the owner renames it. */
export function phoneName ({ ua = '', platform = '', mobile = null } = {}) {
  ua = String(ua)
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && /Mobile/.test(ua))) return 'iPad'
  if (/iPhone/.test(ua)) return 'iPhone'
  if (/Android/.test(ua) || platform === 'Android') return mobile === false || !/Mobile/.test(ua) ? 'Android tablet' : 'Android phone'
  return 'phone'
}

/** Words on the remote. */
export const REMOTE_TEXT = {
  title: 'mote remote',
  pairHead: 'pair a mote',
  pairHow: 'On the TV, open devices, then remotes, and pair a remote. Scan the code, or paste the link here.',
  pairPlaceholder: 'link from the TV',
  pairBad: 'That is not a remote link from Mote.',
  pairAsk: 'Pair with this Mote?',
  namePlaceholder: 'name for this phone',
  noPair: 'Not paired with any Mote yet.',
  forgetAsk: name => `Forget ${name}?`,
  volNote: 'Volume here is Mote’s own.',
  iosInstall: 'To install, choose Share, then Add to Home Screen. Then pair again from the TV.',
  secret: 'Type this on the TV.',
  typing: name => `Typing on ${name}.`,
  nothing: 'Nothing playing.',
  insecure: 'The remote needs https.',
  unsaved: 'This phone could not save the pairing, so it did not use the link. Free some storage and try again.',
  refused: 'Do that on the TV itself.'
}
