// The remote app's decisions: connection states and their words, the progress bar between the page's
// messages, believing its own presses before the page confirms them, holds and swipes, which buttons
// apply. Pure; remote/remote.js draws the screen and sends what these decide.
import { fmtTime } from './format.js'
import { parsePair } from './pad-pair.js'
import { APART, sawWords } from './pad-link.js'
import { onStep, stepWords } from './otherstep.js'
import { GO_TO, artOk } from './pad-wire.js'
import { cycleRepeat } from './playorder.js'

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

// A Mote answers a handful of offers, then one each 5 s (pad-host.js OFFERS), and says nothing to the ones between. So the
// first offer to a Mote used in the last minute may just have come too soon: it gets this long, then one more is sent.
export const AGAIN_MS = 5500
export const JUST_USED_MS = 60000
/** used: when it last connected. -> how long the first offer waits before the second, null when there is only one. */
export const askTwice = (used, now) => used > 0 && now >= used && now - used < JUST_USED_MS ? AGAIN_MS : null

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
export function nopeSays (m) {
  if (m?.why === 'edge') return { buzz: EDGE_BUZZ, toast: null }
  // a subtitle or a speed the TV no longer offers: the next state shows what it has
  if (m?.k === 'sub' || m?.k === 'rate') return { buzz: REFUSED_BUZZ, toast: null }
  return { buzz: REFUSED_BUZZ, toast: m?.k === 'go' ? REMOTE_TEXT.goRefused : REMOTE_TEXT.refused }
}

/** pace(ms) -> due(now): true at most once in ms. */
export function pace (ms) {
  let last = -Infinity
  return now => { if (now - last < ms) return false; last = now; return true }
}

/**
 * The page's words on where its bridge answers, kept: put(h) at once, then at most once in ms, with the last word given.
 * -> { give(h), stop() }: stop drops one still waiting (it was for the Mote the remote just left).
 */
export function hintKeeper (put, ms, timers = globalThis) {
  let t = 0; let next = null
  const run = () => { t = 0; if (next === null) return; const h = next; next = null; t = timers.setTimeout(run, ms); put(h) }
  return {
    give (h) { next = h; if (!t) run() },
    stop () { timers.clearTimeout(t); t = 0; next = null }
  }
}

/** Which buttons do something in the page's state. play: checkPlay's or null; f: the level both ends speak. */
export function liveKeys (play, f = 1, book = null) {
  const on = new Set(['up', 'down', 'left', 'right', 'ok', 'back', 'home'])
  if (book) for (const { k } of BOOK_KEYS) on.add(k)
  if (!play) return on
  for (const k of ['toggle', 'rew', 'ffw', 'prev', 'next', 'fill', 'vol-up', 'vol-down', 'mute']) on.add(k)
  if (f >= 2 && play.chap) { on.add('chap-prev'); on.add('chap-next') }
  if (modesOf(play, f)) { on.add('shuffle'); on.add('repeat') }
  return on
}

/**
 * The two chips of a song on the playing card -> { shuffle, repeat: { on, label, word } }, or null: nothing plays, it is no
 * song, or the page is older than level 4. label: for a screen reader, which hears repeat's three ways there; word: what is on the chip.
 */
export function modesOf (play, f = 1) {
  if (f < 4 || !play?.repeat) return null
  const { shuffle, repeat } = play
  return {
    shuffle: { on: shuffle, label: 'shuffle', word: 'shuffle' },
    repeat: { on: repeat !== 'off', label: 'repeat ' + repeat, word: repeat === 'one' ? 'repeat one' : 'repeat' }
  }
}
/** What a press on one of them asks for; undefined for any other key. */
export const modeWanted = (play, k) => k === 'shuffle' ? !play.shuffle : k === 'repeat' ? cycleRepeat(play.repeat) : undefined

/* ---- a book open on the TV ---- */

/** The strip it brings, in order; the first two are the large ones. */
export const BOOK_KEYS = [
  ['page-prev', 'previous page'], ['page-next', 'next page'], ['contents', 'contents'], ['larger', 'larger'], ['smaller', 'smaller'],
  ['listen', 'listen from here'], ['shut', 'close the book']
].map(([k, label]) => ({ k, label }))

/** The line under the book's title: the chapter and how far. book: checkBook's. */
export const bookLine = book => [book.chapter, book.pct >= 0 ? `${book.pct} %` : ''].filter(Boolean).join(' \u00b7 ')

/* ---- the screens ---- */

export const PIVOTS = ['remote', 'playing']

/**
 * Which screen the phone shows: 'pair' (no Mote to drive), 'down' (the disconnected card: the Mote is not
 * answering, or the pairing is over), else 'pad' (the pivots). state: STATES; paired: a Mote is chosen.
 */
export function screenOf ({ state, paired }) {
  if (!paired) return 'pair'
  const line = statusLine(state, '')
  return line.retry || line.forget ? 'down' : 'pad'
}

/** How long nothing must have been open before a new play (or the stop) moves the pivot by itself. */
export const IDLE_MS = 5000

/**
 * The pivot after a page state. A pivot the user chose by hand (a tap, a swipe) wins for the rest of the
 * connection: nothing moves it again. Otherwise: to "playing" on the connection's first play, or on a play
 * that starts after IDLE_MS with nothing open (so not the next episode after a short gap); back to "remote" once nothing has been open for IDLE_MS, or when the TV's field
 * wants typing. was / now: the play before and after (checkPlay's or null; a loading one counts as open);
 * typing: the TV's field (checkTyping's or null); byHand: the user chose the pivot since connecting;
 * first: no play was seen yet on this connection; idle: when nothing became open (ms), null while open; t: now.
 */
export function autoSwitch ({ pivot, was, now, typing = null, byHand = false, first = false, idle = null, t = 0 }) {
  const keep = PIVOTS.includes(pivot) ? pivot : 'remote'
  if (byHand) return keep
  if (typing && typing.kind !== 'secret') return 'remote'
  const quiet = idle != null && t - idle >= IDLE_MS
  if (now && !was) return first || quiet ? 'playing' : keep
  if (!now && quiet) return 'remote'
  return keep
}

/**
 * The section strip: GO_TO's sections with the TV's own one lit. pivot: the state's; layer: what the TV's
 * arrows move in (a dialog, a menu or the player refuses a go, so the strip rests).
 */
export function sectionStrip (pivot, layer = 'page') {
  const rests = layer === 'dialog' || layer === 'menu' || layer === 'player'
  return GO_TO.map(to => ({ to, label: to, on: to === pivot, rests }))
}

/* ---- the touchpad: a swipe moves one step per STEP_PX, along the axis it started on; a tap is ok ---- */

export const STEP_PX = 44
export const SLOP_PX = 10 // a finger that moved less than this has not picked an axis yet (and can still tap)
export const TAP_MS = 350
export const EDGE_PX = 28 // a finger held this close to the pad's edge keeps moving that way

/** A new gesture at (x, y). */
export const touchStart = (x, y) => ({ x0: x, y0: y, axis: null, sent: 0 })

/**
 * The finger moved to (x, y): -> { g, moves }, the gesture now and the steps to send since the last call
 * ('up' | 'down' | 'left' | 'right'). One axis per gesture (the first that passes SLOP_PX); going back over the
 * same line sends steps the other way.
 */
export function padSteps (g, x, y, step = STEP_PX) {
  const dx = x - g.x0; const dy = y - g.y0
  let axis = g.axis
  if (!axis) {
    if (!Number.isFinite(dx) || !Number.isFinite(dy) || Math.max(Math.abs(dx), Math.abs(dy)) < SLOP_PX) return { g, moves: [] }
    axis = Math.abs(dx) >= Math.abs(dy) ? 'x' : 'y'
  }
  const want = Math.trunc((axis === 'x' ? dx : dy) / step)
  const n = want - g.sent
  const dir = axis === 'x' ? (n > 0 ? 'right' : 'left') : (n > 0 ? 'down' : 'up')
  return { g: { ...g, axis, sent: want }, moves: Array(Math.abs(n)).fill(dir) }
}

/** Was the gesture a tap (ok)? Short, and the finger never picked an axis. */
export const isTap = (g, ms) => !!g && !g.axis && !g.multi && ms < TAP_MS

/** A second finger came down: the gesture can no longer be a tap (a pinch never sends ok). */
export const touchMore = g => g && { ...g, multi: true }

/**
 * A finger held still near the edge it was moving toward -> that direction (it repeats), else null.
 * at: { x, y } in the pad's own box { w, h }.
 */
export function edgeDir (g, at, box) {
  if (!g?.axis || !g.sent) return null
  if (g.axis === 'x') return g.sent > 0 ? (at.x > box.w - EDGE_PX ? 'right' : null) : (at.x < EDGE_PX ? 'left' : null)
  return g.sent > 0 ? (at.y > box.h - EDGE_PX ? 'down' : null) : (at.y < EDGE_PX ? 'up' : null)
}

/* ---- pictures: joined from the TV's parts, checked whole, held for the playing item only, never stored ---- */

export const ART_KEEP = 4

/**
 * One art part arrived. held: the picture being joined ({ id, n, parts }) or null; m: checkArt's; want: the
 * id the playing item names. -> { held, url }: url is the whole picture once every part is in and it passes
 * artOk, else null. A part for another picture than the one playing is dropped.
 */
export function artJoin (held, m, want) {
  if (!m || !want || m.id !== want) return { held, url: null }
  const h = held && held.id === m.id && held.n === m.n ? { ...held, parts: held.parts.slice() } : { id: m.id, n: m.n, parts: Array(m.n).fill(null) }
  h.parts[m.i] = m.d
  if (h.parts.some(p => p === null)) return { held: h, url: null }
  const url = h.parts.join('')
  return { held: null, url: artOk(url) ? url : null }
}

/** The pictures kept in memory: the newest first, at most ART_KEEP. list: [{ id, url }]. */
export const keepArt = (list, id, url) => [{ id, url }, ...(list || []).filter(x => x.id !== id)].slice(0, ART_KEEP)

/** A picture kept for this id, or null. */
export const artFor = (list, id) => (id && (list || []).find(x => x.id === id)?.url) || null

/* ---- the playing card's words ---- */

/** The line under the title: who or what it is from, and the chapter. */
export const playLine = play => [play?.sub, play?.loading ? REMOTE_TEXT.loading : play?.chap?.title].filter(Boolean).join(' · ')

/** "1.25×". */
export const rateLabel = r => `${Math.round(r * 100) / 100}×`

/** The transport the playing card shows for a kind: a book's chapters and half minutes, else the item's. */
export function transport (play, f = 1) {
  if (play?.kind === 'book') return f >= 2 && play.chap ? ['chap-prev', 'rew', 'toggle', 'ffw', 'chap-next'] : ['prev', 'rew', 'toggle', 'ffw', 'next']
  return ['prev', 'rew', 'toggle', 'ffw', 'next']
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

/**
 * The connection as one state: idle | connecting | slow | live | lost | gone | used | fake, or the stage a try
 * ended at: offline (this phone has no network) | unmet (no tracker reached) | asleep (no answer) | apart (an
 * answer, no channel) | cut (it broke off while being set up).
 */
export const STATES = new Set(['idle', 'connecting', 'slow', 'live', 'lost', 'gone', 'used', 'fake', 'offline', 'unmet', 'asleep', 'apart', 'cut', 'elsewhere'])
/** Stages a connection that worked before is tried again after (retryDelay), before the phone says so. */
export const RETRIED = new Set(['unmet', 'asleep', 'apart', 'cut'])

const RAN_OUT = 'The link may also have run out: it works for 10 minutes.'
// a step on the Mote being controlled, or on the phone itself
const onTv = (tv, path, press) => onStep(tv === 'Mote' ? '' : tv, path, press, 'the TV')
const newPair = tv => onTv(tv, 'devices, remotes', 'press “pair a remote”')

/**
 * What to say under the header, and on the card when it is not connected. tv: the page's name; gesture: the TV
 * needs a press; others: remotes also connected; fresh: this pairing never connected, so its
 * link may have run out; saw: iceSaw's, for 'apart'; mobile: the browser says this
 * phone is on mobile data. -> { dot, text, note, detail, retry, forget, check (link to what to check) }
 */
export function statusLine (state, tv, { gesture = false, others = [], saw = null, mobile = false, fresh = false } = {}) {
  const name = tv || 'Mote'
  // a page without a bridge has no name of its own: "Mote is not answering. Mote must be open" says nothing
  const it = name === 'Mote' ? 'the TV' : name
  const It = name === 'Mote' ? 'The TV' : name
  switch (state) {
    case 'connecting': return { dot: 'wait', text: 'Connecting…' }
    case 'slow': return { dot: 'wait', text: `Still looking for ${name}…` }
    case 'live':
      if (gesture) return { dot: 'live', text: `${It} waits for a first key press.`, steps: [onTv(name, '', 'press any key once')] }
      if (others.length) return { dot: 'live', text: `${others.join(', ')} ${others.length === 1 ? 'is' : 'are'} also connected.` }
      return { dot: 'live', text: '' }
    case 'lost': return { dot: 'warn', text: `Lost ${name}. Reconnecting…` }
    case 'asleep': return {
      dot: 'off',
      text: `${It} is not answering.`,
      note: fresh ? RAN_OUT : '',
      steps: [onTv(name, '', 'open Mote, in a tab you can see'), fresh ? newPair(name) : onTv(name, 'devices, remotes', 'read why, if Mote is open')],
      retry: true,
      check: true
    }
    case 'gone':
      if (fresh) return { dot: 'off', text: 'That link no longer works: it ran out or was removed.', steps: [newPair(name)], forget: true }
      return { dot: 'off', text: `Removed on ${name}.`, forget: true }
    case 'used': return { dot: 'off', text: 'That link is used up.', steps: [newPair(name)], forget: true }
    case 'fake': return { dot: 'bad', text: `Something answered as ${name} but could not prove it.`, steps: [newPair(name)], forget: true }
    case 'elsewhere': return { dot: 'off', text: `The remote for ${name} is used in another window.`, note: 'One window at a time controls a Mote. Opened later, that one has it now.', retry: true, again: REMOTE_TEXT.takeBack }
    case 'offline': return { dot: 'off', text: 'This phone is offline.', note: `Connect to a network, best the same Wi-Fi as ${it}.`, retry: true }
    case 'unmet': return { dot: 'off', text: `This phone cannot reach the service that introduces it to ${it}.`, note: 'Check its internet connection. Some networks block that service.', retry: true, check: true }
    case 'cut': return { dot: 'off', text: `The connection to ${it} broke off while it was being set up.`, retry: true, check: true }
    case 'apart': {
      const detail = sawWords(saw, 'this phone', it)
      const more = { dot: 'off', detail, retry: true, check: true }
      if (saw && !saw.mine.near && !saw.mine.far) return { ...more, text: 'This phone’s browser gave no address to connect to.', note: 'A setting or an extension in it may have turned WebRTC off.' }
      if (saw && !saw.theirs.near && !saw.theirs.far) return { ...more, text: `The browser on ${it} gave no address to connect to.`, note: 'WebRTC seems to be turned off.', steps: [onTv(name, 'the browser’s settings or extensions', 'allow WebRTC')] }
      if (mobile) return { ...more, text: `This phone is on mobile data, and could not reach ${it} from there.`, note: `Connect this phone to the same Wi-Fi as ${it}.` }
      return { ...more, text: `${It} answered, but this phone cannot reach it directly.`, note: `${APART} Put this phone and ${it} on one Wi-Fi first.` }
    }
    default: return { dot: 'off', text: '' }
  }
}

/** A handshake's or signal's failure code -> the state to show. */
export function failState (code) {
  if (code === 'gone' || code === 'used' || code === 'fake') return code
  if (code === 'bad') return 'fake'
  return { offline: 'unmet', timeout: 'asleep', unreachable: 'apart' }[code] || 'cut'
}

/** A name for this phone the page shows until the owner renames it. other: when nothing says what it is. */
export function phoneName ({ ua = '', platform = '', mobile = null, other = 'phone' } = {}) {
  ua = String(ua)
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && /Mobile/.test(ua))) return 'iPad'
  if (/iPhone/.test(ua)) return 'iPhone'
  if (/Android/.test(ua) || platform === 'Android') return mobile === false || !/Mobile/.test(ua) ? 'Android tablet' : 'Android phone'
  return other
}

/** Words on the remote. */
// The remotes guide in the documentation, beside the remote app (remote/ and docs/ are siblings on every host).
export const REMOTE_HELP = '../docs/#/remotes'
export const REMOTE_CHECK = REMOTE_HELP + '/when-it-will-not-connect'

export const REMOTE_TEXT = {
  help: 'help',
  // only inside Mote (pad-mount.js)
  close: 'close the remote',
  takeBack: 'use it here',
  itself: 'this Mote',
  ownLink: 'That link is for this Mote. Open it on the device that should control it.',
  ownApp: 'open as its own app',
  phones: 'remotes of this Mote',
  check: 'what to check',
  title: 'mote remote',
  pairHead: 'pair a mote',
  pairHow: 'Then scan the code, or paste the link here.',
  pairStep: onStep('', 'devices, remotes', 'press “pair a remote”', 'the TV'),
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
  notForgotten: 'This phone could not save that. Nothing changed.',
  refused: 'Do that on the TV itself.',
  goRefused: 'Close what is open on the TV first.',
  touch: 'swipe to move · tap for ok',
  search: 'search on the TV',
  loading: 'loading',
  searchNote: 'The results show on the TV. Search takes you to the first one.',
  subs: 'subtitles',
  subsOff: 'off',
  speed: 'speed',
  pairedHere: 'paired with this phone',
  surfPad: 'touchpad',
  surfRing: 'ring'
}

/**
 * The remote's words inside Mote, where it runs on any device and drives any Mote: "this device" for "this phone", "the
 * other Mote" for "the TV". names: what people chose, left as it is where it stands in the text. At remote/, a phone's
 * page, the words stay the phone's.
 */
export function deviceWords (text, ...names) {
  const [name, ...more] = names.filter(Boolean)
  if (name) return text.split(name).map(part => deviceWords(part, ...more)).join(name)
  return text.replace(/\b([Tt])his phone\b/g, '$1his device').replace(/\b([Tt])he TV\b/g, '$1he other Mote')
}
/** REMOTE_TEXT and a sentence's words for a shell (pad-mount.js). */
export function wordsFor (shell) {
  if (shell !== 'app') return { TEXT: REMOTE_TEXT, w: text => text }
  const w = (text, ...names) => typeof text === 'string' ? deviceWords(text, ...names) : text
  return { w, TEXT: { ...Object.fromEntries(Object.entries(REMOTE_TEXT).map(([k, v]) => [k, w(v)])), search: 'search that Mote', pairHow: 'Then copy the link and paste it here.', pairStep: onStep('', 'devices, remotes', 'press “pair a remote”', 'the Mote to control'), pairPlaceholder: 'link from the other Mote' } }
}
/** What statusLine says, in the shell's words. While connected it names other people's devices: left alone. */
export const lineWords = (line, w, name) => {
  const steps = line.steps && { steps: line.steps.map(s => stepWords(s, t => w(t, name))) }
  return line.dot === 'live' ? { ...line, ...steps } : { ...line, ...steps, text: w(line.text, name), note: w(line.note, name), detail: w(line.detail, name) }
}
