// The door: from 0.10.2 on, the bridge on this computer gives its pairing to a page of mote.watch that asks one of three
// fixed ports (bridge/API.md, "The door"). Here: who may ask, asking, what an answer means and the words. Pure: app.js
// passes fetch, the browser's permission and the timers, and draws. Only the main page imports this, never remote/.
import { readCapped } from './plugin-net.js'
import { doorOf } from './bridgeinfo.js'

// Off until bridge 0.10.2 is out: a browser that was never paired cannot know whether its bridge has a door, so the button
// would raise the browser's question for nothing. Until then a browser with DOOR_TRY = '1' in localStorage has the button;
// the page never sets it. The key goes away with this constant.
export const DOOR_OUT = false
export const DOOR_TRY = 'mote:door-try'

export const DOOR_ORIGIN = 'https://mote.watch' // the one page the door serves
export const DOOR_PORTS = [16683, 21683, 26683]
export const DOOR_MS = 2000
export const DOOR_UNSURE_MS = 60000 // the browser does not say whether it is asking the person: as long as the door waits
const MAX_ANSWER = 512
const DOOR_SYSTEMS = ['windows', 'linux-x64', 'linux-arm64']

/** May this page ask at all? origin: its own; top: it is no frame; app: inside the Android app, which has its bridge. */
export const mayAsk = ({ origin, top, app }) => origin === DOOR_ORIGIN && top === true && !app
/** Is the button there? mark: what DOOR_TRY holds; platform: currentPlatform(): the bridge has a door on Windows and Linux only. */
export const offersDoor = ({ mark = null, platform = null, out = DOOR_OUT, ...page }) => mayAsk(page) && (out || mark === '1') && DOOR_SYSTEMS.includes(platform)

/** An answer of the door -> { port, token }, or null for anything that is not exactly one. */
export function readAnswer (text) {
  let a
  try { a = JSON.parse(text) } catch { return null }
  if (a === null || typeof a !== 'object' || Array.isArray(a) || Object.keys(a).sort().join() !== 'port,token,v') return null
  if (a.v !== 1 || !Number.isInteger(a.port) || a.port < 1024 || a.port > 65535) return null
  return typeof a.token === 'string' && /^[0-9a-f]{32}$/.test(a.token) ? { port: a.port, token: a.token } : null
}

async function askPort (port, get, signal) {
  try {
    const r = await get(`http://127.0.0.1:${port}/hello`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}', redirect: 'error', credentials: 'omit', cache: 'no-store', signal })
    if (r.status !== 200) return null
    const { bytes, truncated } = await readCapped(r.body, MAX_ANSWER)
    return truncated ? null : readAnswer(new TextDecoder().decode(bytes))
  } catch { return null }
}

/**
 * The browser's own permission for programs on this device. query: navigator.permissions.query, bound.
 * -> { get state(): 'granted' | 'denied' | 'prompt' | null (this browser has no such name), onchange(fn) -> stop }
 */
export async function readPermission (query) {
  for (const name of ['loopback-network', 'local-network-access']) {
    try {
      const p = await query({ name })
      return { get state () { return p.state }, onchange (fn) { p.addEventListener('change', fn); return () => p.removeEventListener('change', fn) } }
    } catch { /* not known here: the older name, or none */ }
  }
  return { state: null, onchange: () => () => {} }
}

/**
 * All three ports at once, all three waited for. A person may think about the browser's question for minutes, and giving up
 * would take the question away: the time counts only once it is answered.
 * -> { state: 'none' } | { state: 'conflict' } (two programs say different things) | { state: 'found', answer }
 */
export async function askDoor ({ get, permission, timers = globalThis }) {
  const ctl = new AbortController()
  let t = null
  const arm = () => { if (t === null && permission.state !== 'prompt') t = timers.setTimeout(() => ctl.abort(), permission.state === null ? DOOR_UNSURE_MS : DOOR_MS) }
  arm()
  const stop = permission.onchange(arm)
  const said = (await Promise.all(DOOR_PORTS.map(port => askPort(port, get, ctl.signal)))).filter(Boolean)
  stop(); timers.clearTimeout(t)
  if (!said.length) return { state: 'none' }
  return said.every(a => a.port === said[0].port && a.token === said[0].token) ? { state: 'found', answer: said[0] } : { state: 'conflict' }
}

/**
 * One press. Where the browser asked the person and the request was over before the answer, all three are asked once more
 * when it is "allow": once per press, never in a loop. later(result): that second time came after this returned.
 * -> { result, cancel() }; cancel: another press, or the page has its bridge.
 */
export async function pressDoor (io, later = () => {}) {
  const { permission } = io
  if (permission.state === 'denied') return { result: { state: 'denied' }, cancel () {} }
  const asked = permission.state === 'prompt'
  let result = await askDoor(io)
  let stop = () => {}
  if (asked && result.state === 'none') {
    if (permission.state === 'granted') result = await askDoor(io)
    else if (permission.state === 'denied') result = { state: 'denied' }
    else {
      stop = permission.onchange(async () => {
        stop()
        later(permission.state === 'granted' ? await askDoor(io) : { state: permission.state === 'denied' ? 'denied' : 'none' })
      })
    }
  }
  return { result, cancel: () => stop() }
}

/**
 * What to do with an answer. saved: this browser's pairing ({ port, token }) or null; pressed: somebody pressed the button.
 * -> 'take' | 'ask' (it has another pairing: a press of its own) | 'nothing'
 */
export function decide ({ answer, saved = null, pressed = false }) {
  if (saved) return saved.token === answer.token ? 'take' : 'ask'
  return pressed ? 'take' : 'nothing'
}

export const BACK_MS = 20000
export const SLOW_MS = 5000
/**
 * After a new pairing made in this page, while the door was open: asks once a second for 20 s until there is another token
 * than the old one. was: the pairing until now. slow(): 5 s went by. going(): false ends it (the page found its bridge).
 * -> { state: 'take', answer } (the same API port, which a new pairing does not change), { state: 'ask', answer } (another
 *    port: a program may have come in between, so it takes a press), 'conflict', 'denied', 'none' or 'over'.
 */
export async function awaitNew ({ was, slow = () => {}, going = () => true, now = Date.now, ...io }) {
  const timers = io.timers || globalThis
  const from = now()
  let told = false
  while (now() - from < BACK_MS) {
    const next = now() + 1000
    if (io.permission.state === 'denied') return { state: 'denied' }
    const r = await askDoor(io)
    if (!going()) return { state: 'over' }
    if (r.state === 'conflict') return r
    if (r.state === 'found' && r.answer.token !== was.token) return { state: r.answer.port === Number(was.port) ? 'take' : 'ask', answer: r.answer }
    if (!told && now() - from >= SLOW_MS) { told = true; slow() }
    await new Promise(resolve => timers.setTimeout(resolve, Math.max(0, next - now())))
    if (!going()) return { state: 'over' }
  }
  return { state: 'none' }
}

const AGAIN = 'Start the bridge again on its computer: it opens the link.'
export const DOOR_TEXT = {
  connect: 'connect to the bridge on this computer',
  prompt: 'Your browser will ask whether mote.watch may reach programs on this device. Mote uses that only to talk to its bridge.',
  unsure: 'Your browser may ask whether mote.watch may reach programs on this device. Mote uses that only to talk to its bridge.',
  looking: 'Looking for the bridge…',
  none: 'No bridge found on this computer. Start it, or open its pairing link: the link always works.',
  denied: 'This browser does not let mote.watch reach programs on this device, so Mote cannot find the bridge. Allow it in the site’s settings, left of the address, or open the bridge’s link.',
  conflict: 'Two programs on this computer answered as the bridge. Open the bridge’s link to choose.',
  ask: 'The bridge on this computer has a new pairing.',
  take: 'connect',
  connected: 'Connected to the bridge on this computer.',
  undo: 'undo',
  back: 'The bridge is making its new pairing. This page connects again by itself.',
  slow: AGAIN,
  notice: 'New: every browser of your user account on this computer can now connect to this bridge at mote.watch, without its link.',
  off: 'turn it off',
  close: 'close',
  turnedOff: 'Turned off. It can be turned on again under settings, network.'
}

/**
 * What stands where a page has no bridge. state: '' (nothing yet), 'looking', 'back', 'slow' or a result's; permission: its state.
 * -> { text, button: null | 'connect' | 'take', busy }
 */
export function doorPart (state, permission) {
  if (state === 'ask') return { text: DOOR_TEXT.ask, button: 'take', busy: false }
  if (state === 'looking') return { text: permission === 'prompt' ? DOOR_TEXT.prompt : DOOR_TEXT.looking, button: 'connect', busy: true }
  if (state === 'back' || state === 'slow') return { text: DOOR_TEXT[state], button: null, busy: true }
  if (permission === 'denied' || state === 'denied') return { text: DOOR_TEXT.denied, button: null, busy: false }
  const text = state === 'late' ? DOOR_TEXT.slow : DOOR_TEXT[state] || (permission === 'prompt' ? DOOR_TEXT.prompt : permission === null ? DOOR_TEXT.unsure : '')
  return { text, button: 'connect', busy: false }
}

/* ---- the notice, and saying that it was seen ---- */

/** Is the notice due? page: { top, app, lan }: a frame, the app and a page whose bridge is another computer's never show it, nor say that it was seen. */
export const noticeDue = (info, { top, app, lan }) => top === true && !app && !lan && doorOf(info)?.on === true && info.door.told === false

export const SEEN_MS = 3000
/** Was it really on the screen? Asked again and again: look(there, now) is true once it was there for 3 s without a break. */
export function seenFor (ms = SEEN_MS) {
  let since = null
  return (there, now) => {
    if (!there) { since = null; return false }
    since ??= now
    return now - since >= ms
  }
}
/** What turning the control on sends: whoever presses it has read what it does; from a frame or another computer that is not said. */
export const turnOn = ({ top, app, lan }) => top === true && !app && !lan ? { on: true, told: true } : { on: true }
