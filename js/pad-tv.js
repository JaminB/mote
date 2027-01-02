// The page's side of a remote: what a remote's press does in each state of the page, what a remote may
// not do at all, and what the page tells it. Pure, like keys.js: app.js gathers the state, asks here, and
// performs the answer with the same actions the keyboard uses (KEY_ACTIONS).
//
// A remote is a keyboard in the next room, nothing more: it moves focus, presses what is focused, plays
// and pauses, and types into a field. It cannot bring new content or new trust onto this machine, so it is
// refused in settings (plugins, the bridge, its network, the library file), on anything marked dangerous, on
// controls marked data-pad="no" (pairing, sharing, joining another bridge, the open field), and it never
// reads a secret field.
import { onStep } from './otherstep.js'
import { parsePair } from './pad-pair.js'
import { APART, sawWords } from './pad-link.js'
import { songModes } from './pad-wire.js'

export const VOL_STEP = 0.05
export const REFUSED_VIEWS = new Set(['mote', 'plugins', 'playback', 'bridge', 'network', 'backup'])
export const SECRET_TYPES = new Set(['password'])
export const TEXT_TYPES = new Set(['', 'text', 'search', 'url', 'email', 'tel', 'number'])
export const FOCUS_IDLE_MS = 10000 // remote focus mode ends after this long without a remote press

const DIRS = new Set(['up', 'down', 'left', 'right'])
// the phone's strip for an open book -> the reader's own names
const STRIP_KEYS = { 'page-prev': 'read-prev', 'page-next': 'read-next', contents: 'read-contents', larger: 'read-larger', smaller: 'read-smaller', listen: 'read-listen', shut: 'read-close' }

/**
 * A press -> the action to perform, or null (nothing to do here: the remote is told "no").
 * ctx: { theater, modal, menu, typing, book, song, dock, full, focused, offer }
 *   theater  the video player is open           dock   something plays in the audio dock
 *   song     the dock holds a song of the library's music, also one still on its way
 *   book     the dock holds an audiobook         full   the dock is open full screen
 *   typing   focus is in a text field            focused  focus is on a remote's target (pad-focus.js)
 *   peers    the peers' panel is open: back closes it
 *   offer    the player's up-next card is up: ok plays the next one, back puts the card away
 *   reader   a book is open to be read: the arrows, ok and back are its own (reading.js readerDoes)
 * Actions: move:<dir>, click, back, blur, submit, home, caret:<dir>, vol-up, vol-down, mute, offer-play,
 * offer-close, theater-seek, and the keyboard's own (toggle, seek-back, seek-forward, next, prev, book-*, dock-*, close-*, fill).
 */
export function padAction (k, ctx = {}) {
  if (ctx.reader && !ctx.menu && !ctx.modal && (DIRS.has(k) || k === 'ok' || k === 'back')) return 'read-' + (k === 'back' ? 'escape' : k)
  if (Object.hasOwn(STRIP_KEYS, k)) return ctx.reader && !ctx.menu && !ctx.modal ? STRIP_KEYS[k] : null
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
      if (ctx.peers) return 'close-peers'
      if (ctx.offer) return 'offer-close'
      // on the player's own buttons (fix audio, the loader's): back gives the arrows back to seeking first
      if (ctx.theater && ctx.focused) return 'theater-seek'
      if (ctx.theater) return 'close-theater'
      if (ctx.queue) return 'close-queue'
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
    // a book's chapters (level 2): the same as the book's own prev / next
    case 'chap-prev': return ctx.book && !ctx.theater ? 'book-prev' : null
    case 'chap-next': return ctx.book && !ctx.theater ? 'book-next' : null
    // a song's two modes (level 4): a book has neither
    case 'shuffle': case 'repeat': return ctx.song && !ctx.book && !ctx.theater ? 'music-' + k : null
    default: return null
  }
}

// The section strip's names (pad-wire GO_TO) -> this page's own hashes. The phone names a section, never a route.
export const GO_HASH = { home: '#/', movies: '#/movies', shows: '#/shows', music: '#/music', books: '#/audiobooks' }
const STRIP_OF = { home: 'home', movies: 'movies', shows: 'shows', music: 'music', audiobooks: 'books' }

/** The strip's section a page pivot (routes.js pivotOf) belongs to, or '' (files, apps, devices, a search). */
export const stripOf = pivot => Object.hasOwn(STRIP_OF, pivot ?? '') ? STRIP_OF[pivot] : ''

/**
 * Where a remote's go lands -> the hash, or null (refused). Refused wherever home would leave something
 * open behind it that a question waits on or a film plays in: a menu, a dialog, the player. ctx: padAction's.
 */
export const padGo = (to, ctx = {}) => Object.hasOwn(GO_HASH, to ?? '') && !ctx.menu && !ctx.modal && !ctx.theater ? GO_HASH[to] : null

/** What a remote's arrows move in now, for the phone (pad-wire LAYERS). ctx: padAction's. */
export const layerOf = (ctx = {}) => ctx.menu ? 'menu' : ctx.modal ? 'dialog' : ctx.reader ? 'reader' : ctx.theater ? 'player' : ctx.full ? 'dock' : 'page'

// The speeds a book offers the phone: BOOK_RATES (stages.js) is too long for its sheet.
export const PHONE_BOOK_RATES = [0.75, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5]

/**
 * The speeds offered to the phone, at most 8: `base`, with the current speed in place of the nearest one
 * when it is none of them (a plugin may set 1.15), so the phone always shows the speed that plays.
 */
export function phoneRates (current, base = PHONE_BOOK_RATES) {
  const list = base.slice(0, 8)
  if (!Number.isFinite(current) || current < 0.25 || current > 4 || list.includes(current)) return list
  let near = 0
  for (let i = 1; i < list.length; i++) if (Math.abs(list[i] - current) < Math.abs(list[near] - current)) near = i
  list[near] = current
  return list.sort((a, b) => a - b)
}

/** May the phone's speed be set? Only to one this page offered it. */
export const rateOffered = (v, offered) => Array.isArray(offered) && offered.includes(v)

/**
 * A video's text tracks as the phone's subtitle list: [{ label, on }], at most 8 (pad-wire MAX_SUBS).
 * tracks: [{ label, language, mode }]. A track without a label is named by its language, else by its place.
 */
export function subsOf (tracks) {
  return [...(tracks || [])].slice(0, 8).map((t, i) => ({ label: String(t.label || t.language || `track ${i + 1}`).slice(0, 64), on: t.mode === 'showing' }))
}

/**
 * The modes after the phone picked track i (-1: none) among n tracks -> an array of 'showing' | 'disabled',
 * or null when there is no such track.
 */
export function subModes (i, n) {
  if (!Number.isInteger(i) || i < -1 || i >= Math.min(n, 8)) return null
  return Array.from({ length: n }, (_, j) => j === i ? 'showing' : 'disabled')
}

/**
 * A short id for a picture, the same for the same data: URL (FNV-1a over it, base 36). It names the
 * picture to the phone, never an item; the phone keeps a picture only under it, and only while it plays.
 */
export function artId (url) {
  let x = 0x811c9dc5
  const s = String(url ?? '')
  for (let i = 0; i < s.length; i++) { x ^= s.charCodeAt(i); x = Math.imul(x, 0x01000193) >>> 0 }
  return x.toString(36) + s.length.toString(36)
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

const PLAYS = new Set(['toggle', 'rew', 'ffw', 'prev', 'next', 'vol-up', 'vol-down', 'mute', 'chap-prev', 'chap-next', 'shuffle', 'repeat'])
/**
 * While this page itself is open as another Mote's remote: is a phone's message still carried out? Only what works
 * the player (it goes on beside the layer). Nothing that moves, opens or types, nor changes what is on screen ('fill'
 * lays the dock's full screen over the layer): a phone must not steer a third Mote
 * through this one, nor a page its user cannot see.
 */
export const padPastLayer = m => m?.t === 'key' ? PLAYS.has(m.k) : ['seek', 'vol', 'sub', 'rate'].includes(m?.t)

export const NOPE_EDGE = 'edge'

/**
 * A message the page could not act on -> what the remote is told, or null. m: the checked message (pad-wire
 * fromPad); result: what doing it gave: true (done), 'edge' (an arrow with nothing that way), else refused.
 * An arrow at the edge is said quietly (nope with why 'edge': the phone ticks, no toast); a refused ok, text
 * or submit is also shown on this screen (toast). Seeks and volume are never answered.
 */
export function padNope (m, result) {
  if (result === true || !m || !['key', 'text', 'submit', 'go', 'sub', 'rate'].includes(m.t)) return null
  const k = m.t === 'key' ? m.k : m.t === 'submit' ? 'text' : m.t
  if (result === NOPE_EDGE) return { msg: { t: 'nope', k, why: NOPE_EDGE }, toast: false }
  // a go refused here: what is open (a dialog, the player) is seen on this screen; a stale subtitle or speed is not
  return { msg: { t: 'nope', k }, toast: m.t === 'submit' || k === 'ok' || k === 'go' }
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

/**
 * What a remote is told of the focused element: its name and, when it is a text field, its label. Nothing inside
 * [data-pad="no"]: that is not the phone's to use, and may name other devices (the open remote does).
 */
export const mayTell = el => !!el && !el.closest?.('[data-pad="no"]')
/** Did this press move the focus here, or find an edge? A refused one tells the phone nothing about where it stands. */
export const movedFocus = (m, ok) => m.t === 'key' && /^(up|down|left|right)$/.test(m.k) && (ok === true || ok === NOPE_EDGE)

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
 * Level 2 adds, all optional: art (artId of the picture), shape, prev / next (there is one), fill (the player
 * fills the window), loading (the player is open, its file not yet: the phone keeps the card and says so),
 * chap ({ i, n, title }), subs (subsOf), rates (phoneRates). Level 4: a song's shuffle and repeat (pad-wire songModes).
 */
export function playState (p, at) {
  if (!p || !p.title || !Number.isFinite(p.pos)) return null
  const chap = p.chap && Number.isInteger(p.chap.n) && p.chap.n > 0 && Number.isInteger(p.chap.i) && p.chap.i >= 0 && p.chap.i < p.chap.n
    ? { i: p.chap.i, n: p.chap.n, title: String(p.chap.title ?? '') }
    : null
  return {
    art: typeof p.art === 'string' ? p.art : '',
    shape: p.shape || (p.kind === 'video' ? 'poster' : 'square'),
    prev: !!p.prev,
    next: !!p.next,
    fill: !!p.fill,
    loading: !!p.loading,
    ...songModes(p),
    chap,
    subs: Array.isArray(p.subs) ? p.subs.slice(0, 8) : [],
    rates: Array.isArray(p.rates) ? p.rates.slice(0, 8) : [],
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
  for (const k of ['kind', 'title', 'sub', 'dur', 'paused', 'rate', 'vol', 'muted', 'art', 'shape', 'prev', 'next', 'fill', 'loading', 'shuffle', 'repeat']) if (pa[k] !== pb[k]) return true
  for (const k of ['chap', 'subs', 'rates']) if (JSON.stringify(pa[k] ?? null) !== JSON.stringify(pb[k] ?? null)) return true
  const expected = pa.paused ? pa.pos : pa.pos + (pb.at - pa.at) / 1000 * pa.rate
  return Math.abs(pb.pos - expected) > 1.5
}

/** Words on the page, in Mote's voice. */
export const PAD_TEXT = {
  title: 'remotes',
  pair: 'pair a remote',
  off: 'No phone can control this Mote.',
  intro: 'A phone can be its remote: arrows, play and pause, typing. It works while Mote is open here.',
  paired: 'phones that control this Mote',
  qr: 'The link works once, for 10 minutes.',
  qrStep: onStep('', '', 'scan this code with the camera', 'your phone'),
  full: n => `${n} remotes at most. Remove one first.`,
  insecure: 'Remotes need Mote opened over https.',
  noHost: 'A phone cannot control Mote in this browser.',
  controls: 'Motes this device controls',
  control: 'This device can be the remote of another Mote. Paste its link here.',
  controlStep: onStep('', 'devices, remotes', 'press “pair a remote”, then copy the link', 'the other Mote'),
  linkField: 'link from the other Mote',
  linkPair: 'pair',
  linkBad: 'That is not a remote link from Mote.',
  openRemote: 'open remote',
  forget: 'forget',
  forgetAsk: name => `Forget ${name}?`,
  forgetBody: 'This device stops being its remote.',
  forgetStep: (name, mine) => onStep(name, 'devices, remotes', ['press “remove” beside ', { name: mine, else: 'this device' }]),
  noRemote: 'The remote could not be loaded. Check the connection and try again.',
  removeAsk: name => `Remove ${name}?`,
  removeBody: 'It loses control at once. It can be paired again.',
  refused: 'Do that on this device.',
  connected: name => `${name} connected`,
  pairedToast: name => `${name} paired`,
  waiting: 'waiting for the phone',
  unnamed: 'phone',
  meet: 'let phones find this computer on your network and over Tailscale',
  meetWhat: 'The bridge then answers one question, “what is my address?”, for devices on this computer’s private networks.',
  renameAsk: 'Rename remote',
  unsaved: 'Could not save the remotes on this device. Nothing changed.',
  onDesktop: 'This link pairs a phone as a remote.',
  onDesktopStep: onStep('', '', 'open this link', 'your phone')
}

export const TROUBLE_MS = 10 * 60e3 // a failed try is told this long

/**
 * Why a phone may not get through to this page, or null. reach: hostSignal's last word (null: none yet);
 * trouble: { at, saw } of the last phone that was answered and never got a channel, or null.
 * -> { text, note, detail }
 */
export function hostTrouble ({ reach = null, trouble = null, now = 0 } = {}) {
  if (reach === false) return { text: 'This Mote cannot reach the service that introduces a phone to it.', note: 'Check this device’s internet connection. Some networks block that service.', detail: '' }
  if (!trouble || now - trouble.at > TROUBLE_MS) return null
  const { saw } = trouble
  const text = `A phone asked to connect ${ago(now - trouble.at)}, but no connection came about.`
  const none = who => `The browser on ${who} gave no address to connect to. A setting or an extension on ${who} may have turned WebRTC off.`
  return { text, note: saw && !hasAny(saw.mine) ? none('this device') : saw && !hasAny(saw.theirs) ? none('the phone') : APART, detail: sawWords(saw, 'this device', 'the phone') }
}
/** When hostTrouble's words change next by themselves: ms from now, or null (nothing shown, or nothing that ages). */
export function troubleNext ({ reach = null, trouble = null, now = 0 } = {}) {
  const age = trouble ? now - trouble.at : Infinity
  return reach === false || age > TROUBLE_MS ? null : Math.min(60e3 - age % 60e3, TROUBLE_MS - age + 1)
}

/**
 * Draws again when what is shown gets old. next(): ms until then or null; draw() -> is it still on screen?
 * arm() after every draw: one timer at most, and none while nothing is shown.
 */
export function ageing ({ next, draw, timers = globalThis }) {
  let t = null
  const arm = () => {
    timers.clearTimeout(t); t = null
    const ms = next()
    if (ms != null) t = timers.setTimeout(() => { t = null; if (draw()) arm() }, ms)
  }
  return { arm }
}

const hasAny = o => o.near || o.far

/** One remote's line in the list. pad: checkHost's entry; live: connected now; now: ms. */
export function padLine (pad, live, now) {
  if (live) return { dot: 'live', text: 'connected' }
  if (!pad.inst) return { dot: 'wait', text: PAD_TEXT.waiting }
  if (!pad.seen) return { dot: '', text: 'paired' }
  return { dot: '', text: 'last here ' + ago(now - pad.seen) }
}

/** The line of a Mote this device controls (pad-mount.js controlled). */
export const controlLine = (t, now) => t.live ? { dot: 'live', text: 'connected' } : { dot: '', text: t.name ? 'last used ' + ago(now - t.used) : 'not connected yet' }

export function ago (ms) {
  const m = Math.floor(Math.max(0, ms) / 60e3)
  if (m < 1) return 'just now'
  if (m < 60) return `${m} min ago`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h} h ago`
  const d = Math.floor(h / 24)
  return d === 1 ? 'yesterday' : `${d} days ago`
}
