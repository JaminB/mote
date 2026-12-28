// The Android app around this page, when there is one. The app shows the page's own files from one fixed origin and sets
// `moteHost` before any script runs: where its bridge listens, and what the app can do for the page. In a browser there
// is none, and nothing here changes anything. At the app's origin without a valid one the page does not start (startHost).
//
// Who could pretend to be it? A plugin runs in a frame of an opaque origin (rule 10): it can neither set a property of
// this window nor read one. A frame's name or an element's id does put a property of that name within reach of
// `window.moteHost`, but as an inherited one, never an own one that cannot be changed. And any other origin than the
// app's is refused outright.
import { SOURCE } from './platform.js'
import { fmtBytes } from './format.js'

export const APP_ORIGIN = 'https://appassets.androidplatform.net' // reserved by Android: never reaches the network
export const PUBLIC_PAGE = 'https://mote.watch/' // what a link for others opens, until the bridge has said its site
const NAME = 'moteHost'
const PORT = 'moteHostPort'
const MAX_MESSAGE = 65536
const FORM = {
  v: v => v === 1,
  port: v => Number.isInteger(v) && v >= 1024 && v <= 65535,
  token: v => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v),
  channel: v => v === 'github' || v === 'play',
  app: v => typeof v === 'string' && /^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(v),
  can: v => typeof v === 'string' && /^([a-z]{1,20}( [a-z]{1,20}){0,19})?$/.test(v)
}
const fixed = d => !!d && 'value' in d && !d.writable && !d.configurable

/** The host object of a window, checked, as an object of this module's own; null in a browser and for anything odd. */
export function readHost (win) {
  try {
    if (win.location.origin !== APP_ORIGIN || win.top !== win) return null
    const own = Object.getOwnPropertyDescriptor(win, NAME)
    const h = own?.value
    if (!fixed(own) || h === null || typeof h !== 'object' || !Object.isFrozen(h) || Object.getPrototypeOf(h) !== Object.prototype) return null
    const keys = Reflect.ownKeys(h)
    if (keys.length !== Object.keys(FORM).length) return null
    for (const k of keys) if (!Object.hasOwn(FORM, k) || !fixed(Object.getOwnPropertyDescriptor(h, k)) || !FORM[k](h[k])) return null
    return Object.freeze({ port: h.port, token: h.token, channel: h.channel, app: h.app, can: Object.freeze(h.can.split(' ').filter(Boolean)) })
  } catch { return null }
}

const NO_HOST = 'Mote could not start: the app did not tell the page where its bridge is. Close Mote and open it again. If this stays, update the app.'
/**
 * The host for this page, or null in a browser. At the app's origin there is no third case: without a valid host the page
 * says so and this throws, so no module that imports this one runs (no install steps, no pairing link, no service worker).
 * A service worker found at that origin is unregistered: it would answer for the app's own files.
 */
export function startHost (win) {
  if (win.location?.origin !== APP_ORIGIN) return null
  const host = readHost(win)
  try { win.navigator?.serviceWorker?.getRegistrations().then(all => Promise.all(all.map(r => r.unregister()))).catch(() => {}) } catch { /* this WebView has none to offer */ }
  if (host) return host
  const doc = win.document; const main = doc?.querySelector('main')
  if (main) {
    const p = doc.createElement('p'); p.className = 'quietline pad-note'; p.style.margin = '16px 24px'; p.setAttribute('role', 'alert'); p.textContent = NO_HOST
    main.replaceChildren(p); doc.body.replaceChildren(main) // the header's buttons do nothing now
  }
  throw new Error(NO_HOST)
}

/** Read once, before a plugin or anything the user opens is in the page. */
export const HOST = startHost(globalThis)

/**
 * Calls to the app over the port it gave this origin. port: { postMessage(string), onmessage }.
 * -> { ask(what, args) -> promise of its value (rejects with a word), on(event, fn) }
 */
export function createChannel (port, { wait = 30000 } = {}) {
  const open = new Map(); const heard = new Map(); let last = 0
  port.onmessage = ev => {
    let m; try { m = typeof ev.data === 'string' && ev.data.length <= MAX_MESSAGE ? JSON.parse(ev.data) : null } catch { return }
    if (m === null || typeof m !== 'object') return
    if (typeof m.event === 'string') { for (const fn of heard.get(m.event) || []) fn(m.value); return }
    const call = open.get(m.id)
    if (!call) return
    open.delete(m.id); clearTimeout(call.timer)
    if (m.ok === true) call.resolve(m.value); else call.reject(new Error(typeof m.error === 'string' ? m.error : 'refused'))
  }
  return {
    ask: (what, args) => new Promise((resolve, reject) => {
      const id = ++last
      const timer = setTimeout(() => { open.delete(id); reject(new Error('timeout')) }, wait)
      open.set(id, { resolve, reject, timer })
      try { port.postMessage(JSON.stringify({ id, do: what, ...(args && { args }) })) } catch (e) { open.delete(id); clearTimeout(timer); reject(e) }
    }),
    on: (event, fn) => { heard.set(event, [...heard.get(event) || [], fn]) }
  }
}

const channels = new WeakMap() // one for each port: a second one would take the first one's answers
/** The channel of the app around this page, or null: in a browser, and for a call the app does not offer. */
export function channelFor (win, need, host = HOST) {
  if (!host?.can.includes(need)) return null
  const port = Object.getOwnPropertyDescriptor(win, PORT)?.value
  if (typeof port?.postMessage !== 'function') return null
  if (!channels.has(port)) channels.set(port, createChannel(port))
  return channels.get(port)
}

const PIECE = 32768 // bytes in one message, which is a third longer as text and may have 64 KiB
/**
 * "Save a copy" through Android's own dialog: a WebView has no downloads. channel: channelFor(win, 'save').
 * file: { hash, index, name }; said: { started(), progress(bytes) }, both optional.
 * Both -> true when it is written, false when the user went back or stopped it; reject with one of saveFailed's words.
 */
export function createSaver (channel) {
  const open = new Map()
  channel.on('save', v => open.get(v?.id)?.(v))
  const follow = (id, { started, progress, signal } = {}) => new Promise((resolve, reject) => {
    const stop = () => { channel.ask('save.cancel', { id }).catch(() => {}) }
    const end = fn => { open.delete(id); signal?.removeEventListener('abort', stop); fn() }
    let begun = false
    open.set(id, v => {
      if (v.phase === 'saving') { if (!begun) { begun = true; started?.() } if (typeof v.done === 'number') progress?.(v.done) }
      if (v.phase === 'saved') end(() => resolve(true))
      if (v.phase === 'cancelled') end(() => resolve(false))
      if (v.phase === 'failed') end(() => reject(new Error(typeof v.error === 'string' ? v.error : 'refused')))
    })
    signal?.addEventListener('abort', stop)
    if (signal?.aborted) stop()
  })
  return {
    file: async ({ hash, index, name }, said) => follow(await channel.ask('save.file', { hash, index, name }), said),
    bytes: async (bytes, name) => {
      const id = await channel.ask('save.begin', { name, size: bytes.length })
      const done = follow(id)
      done.catch(() => {}) // it is awaited below, after the pieces
      for (let at = 0; at < bytes.length; at += PIECE) {
        const piece = bytes.subarray(at, at + PIECE); let s = ''
        for (let i = 0; i < piece.length; i += 8192) s += String.fromCharCode(...piece.subarray(i, i + 8192))
        await channel.ask('save.put', { id, data: btoa(s) })
      }
      return done
    }
  }
}
/**
 * What another app handed to Mote: a magnet link, shared text, a file. The app keeps it until the page asks, and gives each thing once.
 * Text and bytes are a stranger's. on: { text(string), file(File), failed() }
 */
export function createTaker (channel, on) {
  let busy = false; let again = false
  const bytesOf = async ({ id, size }) => {
    const out = new Uint8Array(size); let at = 0
    while (at < size) {
      const piece = Uint8Array.from(atob(await channel.ask('take.part', { id, at })), c => c.charCodeAt(0))
      if (!piece.length) throw new Error('refused')
      out.set(piece, at); at += piece.length
    }
    return out
  }
  const look = async () => {
    if (busy) { again = true; return }
    busy = true
    do {
      again = false
      try {
        const it = await channel.ask('take.next')
        if (typeof it?.text === 'string') await on.text(it.text)
        else if (it) await on.file(new File([await bytesOf(it)], it.kind === 'library' ? 'shared.mote' : 'shared.torrent'))
      } catch { on.failed() }
    } while (again)
    busy = false
  }
  channel.on('take', look)
  return look()
}

const PLACE_MS = 60000 // the app ends a film that has not moved for five minutes
/**
 * Tells the app whether something plays, or is wished to, so that it may go on out of sight. on: { pause: the user paused it in the
 * notification, stop: ended it there, play: plays it on there, leave: the page may go at any time now (document.hidden does not say it while something plays), seen: it is back }.
 * -> tell(playing, seconds, held), which says only what is new, and now and then the place. held: it is paused, and can be played on
 */
export function createNow (channel, on, now = Date.now) {
  let last = null; let kept = false; let place = 0; let told = 0 // null: also that nothing plays is said once, since the page before this one may have played
  channel.on('now', v => { if (['pause', 'stop', 'play', 'leave', 'seen'].includes(v?.do)) on[v.do]?.() })
  return (playing, at = 0, held = false) => {
    at = Math.floor(at) || 0
    held = held && !playing
    if (playing === last && held === kept && (!playing || at === place || now() - told < PLACE_MS)) return
    last = playing; kept = held; place = at; told = now()
    channel.ask('now.state', { playing, at, held }).catch(() => { last = null }) // said again at the next look
  }
}

const SAVE_FAILED = { busy: 'Some copies are still being made. Wait for them, then try again.', read: 'The file did not arrive whole.', write: 'Android could not write the file. Is there room for it?', lost: 'The file at that place is not whole now, and what was in it before is gone. Save it again.', timeout: 'The app did not answer.' }
/** Why a copy was not made, in words. */
export const saveFailed = err => 'Not saved. ' + ((Object.hasOwn(SAVE_FAILED, err?.message || '') && SAVE_FAILED[err.message]) || 'The app refused it.')

/**
 * What Android's back button does in the page. escape: what the Escape key would do now (keys.js keyAction), depth: how many
 * of Mote's pages lie behind (pad-tv.js navDepth). A player goes with the page it was opened from, as in a browser.
 * -> a KEY_ACTIONS name | 'back' | null: nothing is left here, the app leaves the screen
 */
export const backStep = ({ escape = null, depth = 0 } = {}) => escape && escape !== 'close-theater' ? escape : depth > 0 ? 'back' : escape

/** Hears of the app's update: what it says from now on, and once what it found before this page was there. */
export function watchUpdate (channel, heard) {
  channel.on('update', heard)
  channel.ask('update.state').then(heard, () => {}) // nobody pressed anything: no answer is no news
}

const isDay = v => typeof v === 'string' && /^\d{4}-\d\d-\d\d$/.test(v) && !Number.isNaN(Date.parse(v))
const PHASES = new Set(['idle', 'checking', 'latest', 'found', 'downloading', 'ready', 'failed'])
/**
 * What the app says about its update, checked: { phase, version, done, error, auto, at, named, dated, size }.
 * auto: does it look by itself once a day? null: an app that does not say so. at: when it last had an answer (ms), which named that version,
 * released on that day. size: of the new version, in bytes.
 */
export function updateState (v) {
  const s = v !== null && typeof v === 'object' ? v : {}
  return {
    phase: PHASES.has(s.phase) ? s.phase : 'idle',
    version: FORM.app(s.version) ? s.version : null,
    done: typeof s.done === 'number' && s.done >= 0 && s.done <= 1 ? s.done : null,
    error: typeof s.error === 'string' ? s.error : null,
    auto: typeof s.auto === 'boolean' ? s.auto : null,
    at: Number.isSafeInteger(s.at) && s.at > 0 && s.at < 8.64e15 ? s.at : null,
    named: FORM.app(s.named) ? s.named : null,
    dated: isDay(s.dated) ? s.dated : null,
    size: Number.isSafeInteger(s.size) && s.size > 0 ? s.size : null
  }
}

export const HOST_TEXT = {
  silent: 'The bridge inside the app has not answered yet. If this stays, close Mote and open it again.',
  noPairing: 'The app has its own bridge: a pairing link is for a browser.',
  saving: name => `Saving ${name}… Keep Mote open. Press download again to cancel.`,
  saved: name => `Saved ${name}.`,
  page: 'all versions'
}
const FAILED = { network: 'Could not reach the server.', timeout: 'The app did not answer.', signature: 'Not signed by Mote. Nothing was changed.', refused: 'Android did not install it. Nothing was changed.', none: 'GitHub names no version right now. Try again later.', old: 'GitHub named an older version than one Mote already knows. Nothing was changed. Try again later.', space: 'Not enough room on this device.' }
// the new version is there and checked, but cannot go in yet
const WAITS = { busy: 'Something still plays, or files are being fetched or saved. Stop that first.', permission: 'Android must allow Mote to install apps. Allow it, come back and press again.', refused: 'Android did not install it.', space: 'Not enough room on this device.' }
const word = (texts, error) => Object.hasOwn(texts, error || '') ? texts[error] : null
export const AUTO_LABEL = 'look for a new version once a day'

/**
 * "updates" inside the app: its version, where new ones come from, and a button when the app can look for them.
 * s: updateState(). when(ms), day(ms) -> the words for a time and a day. -> { line, text, button: { label, call } | null, busy, link: { text, href } | null,
 *   auto: { on, note } | null (a switch for looking by itself), last: when GitHub last answered, and what | null }
 */
export function updateRow (host, s = updateState(null), when = ms => new Date(ms).toLocaleString(), day = ms => new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })) {
  const play = host.channel === 'play'
  const can = !play && host.can.includes('update')
  const line = `Mote ${host.app}. ` + (play ? 'Updates come through Google Play.' : can ? 'Updates come from Mote’s releases on GitHub, signed by Mote.' : 'This version does not update itself: new ones are on GitHub.')
  const link = play ? null : { text: HOST_TEXT.page, href: SOURCE.repo + '/releases' } // the Play version never points elsewhere
  const row = (text = '', label = 'check for updates', call = 'update.check', busy = false) => ({ line, text, button: can ? { label, call } : null, busy, link, auto, last })
  const auto = can && s.auto !== null ? { on: s.auto, note: 'When you open Mote it asks GitHub, at most once a day, which version is the newest. GitHub then sees your address and the time. Nothing is fetched or installed until you press.' } : null
  // shows when GitHub does not answer. News that somebody holds back looks like no news: only the day of the newest version can make a reader wonder
  const last = can && s.at !== null && s.named ? `Last answer: ${when(s.at)}, the newest was ${s.named}${s.dated ? ` of ${day(Date.parse(s.dated))}` : ''}.` : null
  const v = s.version || 'a new version'
  switch (can ? s.phase : 'idle') {
    case 'checking': return row('checking…', undefined, undefined, true)
    case 'downloading': return row(`downloading ${v}${s.done == null ? '' : ` · ${Math.floor(s.done * 100)}%`}. Keep Mote open.`, undefined, undefined, true)
    case 'latest': return row(`${host.app} is the latest`)
    case 'found': return row(`${v} is out${s.size ? ` · ${fmtBytes(s.size)}` : ''}`, s.version ? `update to ${v}` : 'update', 'update.install')
    case 'ready': return row(word(WAITS, s.error) || `${v} is ready. Android closes Mote to install it: open it again afterwards.`, 'restart to finish', 'update.install')
    case 'failed': return row(word(FAILED, s.error) || 'The update failed. Nothing was changed.', 'try again')
  }
  return row()
}
