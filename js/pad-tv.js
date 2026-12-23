// The page's side of a remote: what a remote's press does in each state of the page, what a remote may
// not do at all, and what the page tells it. Pure, like keys.js: app.js gathers the state, asks here, and
// performs the answer with the same actions the keyboard uses (KEY_ACTIONS).
//
// A remote is a keyboard in the next room, nothing more: it moves focus, presses what is focused, plays
// and pauses, and types into a field. It cannot bring new content or new trust onto this machine, so it is
// refused in settings (plugins, the bridge), the library file page, on anything marked dangerous, on
// controls marked data-pad="no" (pairing, sharing, joining another bridge, the open field), and it never
// reads a secret field.
import { parsePair } from './pad-pair.js'

export const VOL_STEP = 0.05
export const REFUSED_VIEWS = new Set(['plugins', 'bridge', 'backup'])
export const SECRET_TYPES = new Set(['password'])
export const TEXT_TYPES = new Set(['', 'text', 'search', 'url', 'email', 'tel', 'number'])
export const FOCUS_IDLE_MS = 10000 // remote focus mode ends after this long without a remote press

const DIRS = new Set(['up', 'down', 'left', 'right'])

/**
 * A press -> the action to perform, or null (nothing to do here: the remote is told "no").
 * ctx: { theater, modal, menu, typing, book, dock, full, focused, offer }
 *   theater  the video player is open           dock   something plays in the audio dock
 *   book     the dock holds an audiobook         full   the dock is open full screen
 *   typing   focus is in a text field            focused  focus is on a remote's target (pad-focus.js)
 *   offer    the player's up-next card is up: ok plays the next one, back puts the card away
 * Actions: move:<dir>, click, back, blur, submit, home, caret:<dir>, vol-up, vol-down, mute, offer-play,
 * offer-close, theater-seek, and the keyboard's own (toggle, seek-back, seek-forward, next, prev, book-*, dock-*, close-*, fill).
 */
export function padAction (k, ctx = {}) {
  if (DIRS.has(k)) {
    if (ctx.typing) return k === 'left' || k === 'right' ? 'caret:' + k : 'blur-move:' + k
    if (ctx.theater && !ctx.modal && !ctx.focused && (k === 'left' || k === 'right')) return k === 'left' ? 'seek-back' : 'seek-forward'
    return 'move:' + k
  }
  switch (k) {
    case 'ok':
      if (ctx.typing) return 'submit'
      if (ctx.offer && !ctx.modal && !ctx.focused) return 'offer-play'
      if (ctx.theater && !ctx.modal && !ctx.focused) return 'toggle'
      return 'click'
    case 'back':
      if (ctx.menu) return 'close-menu'
      if (ctx.modal) return 'close-modal'
      if (ctx.typing) return 'blur'
      if (ctx.offer) return 'offer-close'
      // on the player's own buttons (fix audio, the loader's): back gives the arrows back to seeking first
      if (ctx.theater && ctx.focused) return 'theater-seek'
      if (ctx.theater) return 'close-theater'
      if (ctx.full) return 'dock-full'
      return 'back'
    case 'home': return 'home'
    case 'toggle': return ctx.theater ? 'toggle' : ctx.dock ? 'dock-toggle' : null
    case 'rew': return ctx.theater ? 'seek-back' : ctx.book ? 'book-back' : ctx.dock ? 'dock-back' : null
    case 'ffw': return ctx.theater ? 'seek-forward' : ctx.book ? 'book-ahead' : ctx.dock ? 'dock-ahead' : null
    case 'prev': return ctx.theater ? 'prev' : ctx.book ? 'book-prev' : ctx.dock ? 'dock-prev' : null
    case 'next': return ctx.theater ? 'next' : ctx.book ? 'book-next' : ctx.dock ? 'dock-next' : null
    case 'fill': return ctx.theater ? 'fill' : ctx.dock ? 'dock-full' : null
    case 'vol-up': case 'vol-down': case 'mute': return ctx.theater || ctx.dock ? k : null
    default: return null
  }
}

/**
 * May a remote press this control? el: { view, danger, padNo, link, frame }
 *   view   the route's view          danger  the control or its dialog action is marked dangerous
 *   padNo  inside [data-pad="no"]    link    it is a link (a[href]): it only goes somewhere
 *   frame  it is in the pivot rows above the view (#tabs, #subnav), not the view itself
 * The devices view is where trust is given (pairing, sharing, joining another bridge): there a remote
 * follows links and nothing else. In a refused view only the pivots' links work: they lead out of it.
 */
export const padMayPress = ({ view = '', danger = false, padNo = false, link = false, frame = false } = {}) =>
  !danger && !padNo && (REFUSED_VIEWS.has(view) ? link && frame : link || view !== 'bridges')

export const NOPE_EDGE = 'edge'

/**
 * A message the page could not act on -> what the remote is told, or null. m: the checked message (pad-wire
 * fromPad); result: what doing it gave: true (done), 'edge' (an arrow with nothing that way), else refused.
 * An arrow at the edge is said quietly (nope with why 'edge': the phone ticks, no toast); a refused ok, text
 * or submit is also shown on this screen (toast). Seeks and volume are never answered.
 */
export function padNope (m, result) {
  if (result === true || !m || (m.t !== 'key' && m.t !== 'text' && m.t !== 'submit')) return null
  const k = m.t === 'key' ? m.k : 'text'
  if (result === NOPE_EDGE) return { msg: { t: 'nope', k, why: NOPE_EDGE }, toast: false }
  return { msg: { t: 'nope', k }, toast: m.t === 'submit' || k === 'ok' }
}

/** May a remote type into this field? Never in a refused view or a field marked data-pad="no". */
export const padMayType = ({ view = '', padNo = false, kind = null } = {}) => !!kind && kind !== 'secret' && !REFUSED_VIEWS.has(view) && !padNo

/**
 * Would Enter on this text open something rather than search for it: a magnet, an info-hash (hex or
 * base32), a link of any scheme, one of Mote's own fragments (#m=, #p=, #j=, #b=, a share code) or a
 * remote's pairing code? A remote may never open any of these (it cannot bring new content here).
 */
export function opensLink (v) {
  const s = String(v ?? '').trim()
  return /^magnet:/i.test(s) || /^[0-9a-f]{40}$/i.test(s) || /^[a-z2-7]{32}$/i.test(s) ||
    /[a-z][a-z0-9+.-]*:\/\//i.test(s) || /#[a-z]=/i.test(s) || /#[A-Za-z0-9_-]{27,}/.test(s) || !!parsePair(s)
}

/**
 * May a remote's Enter go to this field? As for typing into it (padMayType), never with a value that
 * opens something (opensLink), and in the devices view only in the search box (search: it is #q),
 * since everything else there gives trust.
 */
export const padMaySubmit = ({ view = '', padNo = false, kind = null, value = '', search = false } = {}) =>
  padMayType({ view, padNo, kind }) && !opensLink(value) && (search || view !== 'bridges')

/**
 * Where a remote's back goes when nothing is open to close. depth: how many of Mote's own history
 * entries lie behind this one (navDepth). Back only within Mote: from Mote's first entry it goes home
 * instead, and at home there is nowhere to go (null), so the TV never leaves Mote and its remotes.
 */
export const padBack = ({ depth = 0, view = '' } = {}) => depth > 0 ? 'back' : view === 'home' ? null : 'home'

/** A history entry's depth as stamped by stampNav, or null for an entry Mote has not stamped yet. */
export const navDepth = state => state && typeof state === 'object' && Number.isInteger(state.moteN) && state.moteN >= 0 ? state.moteN : null

/** The entry's state with its depth stamped in, anything else it held kept. */
export const stampNav = (state, n) => ({ ...(state && typeof state === 'object' ? state : {}), moteN: n })

/**
 * What kind of field the focused element is for a remote: 'secret' (its value is never sent), 'search',
 * 'text', or null (not a text field: checkbox, range, button…). el: { tag, type, padNo, editable }
 */
export function fieldKind ({ tag = '', type = '', padNo = false, editable = false } = {}) {
  tag = String(tag).toUpperCase(); type = String(type).toLowerCase()
  if (tag === 'TEXTAREA' || editable) return padNo ? 'secret' : 'text'
  if (tag !== 'INPUT') return null
  if (!TEXT_TYPES.has(type) && !SECRET_TYPES.has(type)) return null
  if (SECRET_TYPES.has(type) || padNo) return 'secret'
  return type === 'search' ? 'search' : 'text'
}

/** The player's volume after a volume press. */
export function nextVolume (vol, k) {
  const v = Number.isFinite(vol) ? vol : 1
  if (k === 'vol-up') return Math.min(1, Math.round((v + VOL_STEP) * 100) / 100)
  if (k === 'vol-down') return Math.max(0, Math.round((v - VOL_STEP) * 100) / 100)
  return v
}

/** A seek target clamped into the file (a little short of its end, so it does not end at once). */
export const seekTarget = (to, dur) => Math.max(0, Number.isFinite(dur) && dur > 0 ? Math.min(to, Math.max(0, dur - 1)) : to)

/**
 * The playing item as the page tells its remotes -> pad-wire's play shape, or null.
 * p: { kind, title, sub, pos, dur, paused, rate, vol, muted } from the theater or the dock; at: now (ms).
 */
export function playState (p, at) {
  if (!p || !p.title || !Number.isFinite(p.pos)) return null
  return {
    kind: p.kind === 'video' || p.kind === 'book' ? p.kind : 'audio',
    title: String(p.title),
    sub: String(p.sub ?? ''),
    pos: Math.max(0, p.pos),
    dur: Number.isFinite(p.dur) && p.dur > 0 ? p.dur : 0,
    paused: !!p.paused,
    rate: Number.isFinite(p.rate) && p.rate >= 0.25 && p.rate <= 4 ? p.rate : 1,
    vol: Number.isFinite(p.vol) ? Math.min(1, Math.max(0, p.vol)) : 1,
    muted: !!p.muted,
    at
  }
}

/**
 * Is there a state change worth sending now? Heartbeats carry the rest. A position alone changes every
 * frame; the remote moves its own bar, so a jump counts only when it leaves the line the last state drew.
 */
export function stateChanged (a, b) {
  if (!a || !b) return a !== b
  const { play: pa, ...ra } = a; const { play: pb, ...rb } = b
  if (JSON.stringify(ra) !== JSON.stringify(rb)) return true
  if (!pa || !pb) return pa !== pb
  for (const k of ['kind', 'title', 'sub', 'dur', 'paused', 'rate', 'vol', 'muted']) if (pa[k] !== pb[k]) return true
  const expected = pa.paused ? pa.pos : pa.pos + (pb.at - pa.at) / 1000 * pa.rate
  return Math.abs(pb.pos - expected) > 1.5
}

/** Words on the page, in Mote's voice. */
export const PAD_TEXT = {
  title: 'remotes',
  pair: 'pair a remote',
  off: 'No phone can control this Mote.',
  intro: 'A phone can be its remote: arrows, play and pause, typing. It works while Mote is open here.',
  paired: 'paired',
  qr: 'Scan with the phone’s camera. The link works once, for 10 minutes.',
  full: n => `${n} remotes at most. Remove one first.`,
  insecure: 'Remotes need Mote opened over https.',
  removeAsk: name => `Remove ${name}?`,
  removeBody: 'It loses control at once. It can be paired again.',
  refused: 'Do that on this device.',
  connected: name => `${name} connected`,
  pairedToast: name => `${name} paired`,
  waiting: 'waiting for the phone',
  unnamed: 'phone',
  renameAsk: 'Rename remote',
  unsaved: 'Could not save the remotes on this device. Nothing changed.',
  onDesktop: 'This link pairs a phone as a remote. Open it on the phone.'
}

/** One remote's line in the list. pad: checkHost's entry; live: connected now; now: ms. */
export function padLine (pad, live, now) {
  if (live) return { dot: 'live', text: 'connected' }
  if (!pad.inst) return { dot: 'wait', text: PAD_TEXT.waiting }
  if (!pad.seen) return { dot: '', text: 'paired' }
  return { dot: '', text: 'last here ' + ago(now - pad.seen) }
}

export function ago (ms) {
  const m = Math.floor(Math.max(0, ms) / 60e3)
  if (m < 1) return 'just now'
  if (m < 60) return `${m} min ago`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h} h ago`
  const d = Math.floor(h / 24)
  return d === 1 ? 'yesterday' : `${d} days ago`
}
