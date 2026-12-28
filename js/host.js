// The Android app around this page, when there is one. The app shows the page's own files from one fixed origin and sets
// `moteHost` before any script runs: where its bridge listens, and what the app can do for the page. In a browser there
// is none, and nothing here changes anything. At the app's origin without a valid one the page does not start (startHost).
//
// Who could pretend to be it? A plugin runs in a frame of an opaque origin (rule 10): it can neither set a property of
// this window nor read one. A frame's name or an element's id does put a property of that name within reach of
// `window.moteHost`, but as an inherited one, never an own one that cannot be changed. And any other origin than the
// app's is refused outright.
import { SOURCE } from './platform.js'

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

/** The channel of the app around this page, or null: in a browser, and for a call the app does not offer. */
export function channelFor (win, need, host = HOST) {
  if (!host?.can.includes(need)) return null
  const port = Object.getOwnPropertyDescriptor(win, PORT)?.value
  return typeof port?.postMessage === 'function' ? createChannel(port) : null
}

/** Hears of the app's update: what it says from now on, and once what it found before this page was there. */
export function watchUpdate (channel, heard) {
  channel.on('update', heard)
  channel.ask('update.state').then(heard, () => {}) // nobody pressed anything: no answer is no news
}

const PHASES = new Set(['idle', 'checking', 'latest', 'found', 'downloading', 'ready', 'failed'])
/** What the app says about its update, checked: { phase, version, done, error }. */
export function updateState (v) {
  const s = v !== null && typeof v === 'object' ? v : {}
  return {
    phase: PHASES.has(s.phase) ? s.phase : 'idle',
    version: FORM.app(s.version) ? s.version : null,
    done: typeof s.done === 'number' && s.done >= 0 && s.done <= 1 ? s.done : null,
    error: typeof s.error === 'string' ? s.error : null
  }
}

export const HOST_TEXT = {
  silent: 'The bridge inside the app has not answered yet. If this stays, close Mote and open it again.',
  noPairing: 'The app has its own bridge: a pairing link is for a browser.',
  page: 'all versions'
}
const FAILED = { network: 'Could not reach the server.', timeout: 'The app did not answer.', signature: 'Not signed by Mote. Nothing was changed.', refused: 'Android did not install it. Nothing was changed.' }

/**
 * "updates" inside the app: its version, where new ones come from, and a button when the app can look for them.
 * s: updateState(). -> { line, text, button: { label, call } | null, busy, link: { text, href } | null }
 */
export function updateRow (host, s = updateState(null)) {
  const play = host.channel === 'play'
  const can = host.can.includes('update')
  const line = `Mote ${host.app}. ` + (play ? 'Updates come through Google Play.' : can ? 'Updates come from Mote’s releases on GitHub, signed by Mote.' : 'This version does not update itself: new ones are on GitHub.')
  const link = play ? null : { text: HOST_TEXT.page, href: SOURCE.repo + '/releases' } // the Play version never points elsewhere
  const row = (text = '', label = 'check for updates', call = 'update.check', busy = false) => ({ line, text, button: can ? { label, call } : null, busy, link })
  const v = s.version || 'a new version'
  switch (can ? s.phase : 'idle') {
    case 'checking': return row('checking…', undefined, undefined, true)
    case 'downloading': return row(`downloading ${v}${s.done == null ? '' : ` · ${Math.floor(s.done * 100)}%`}`, undefined, undefined, true)
    case 'latest': return row(`${host.app} is the latest`)
    case 'found': return row(`${v} is out`, s.version ? `update to ${v}` : 'update', 'update.install')
    case 'ready': return row(`${v} is ready`, 'restart to finish', 'update.install')
    case 'failed': return row((Object.hasOwn(FAILED, s.error || '') && FAILED[s.error]) || 'The update failed. Nothing was changed.', 'try again')
  }
  return row()
}
