// The door: from 0.10.2 on, the bridge on this computer gives its pairing to a page of mote.watch that asks one of three
// fixed ports (bridge/API.md, "The door"). Here: who may ask, asking, what an answer means and the words. Pure: app.js
// passes fetch, the browser's permission and the timers, and draws. Only the main page imports this, never remote/.
import { readCapped } from './plugin-net.js'
import { doorOf } from './bridgeinfo.js'
import { samePairing } from './pairlink.js'

// Off until bridge 0.10.2 is out: a browser that was never paired cannot know whether its bridge has a door, so the button
// would raise the browser's question for nothing. Until then a browser with DOOR_TRY = '1' in localStorage has the button;
// the page never sets it. The key goes away with this constant.
export const DOOR_OUT = false
export const DOOR_TRY = 'mote:door-try'
export const DOOR_PROOF = 'mote:door-proof'
export const DOOR_NOTE = 'mote:door-note'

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
 * would take the question away: the time counts only once it is answered. A first answer shows that it is, so the others then
 * have DOOR_MS too: one silent program holds nobody up. unsure: how long where the browser does not say. most: the end, whatever it says. -> every valid answer
 */
async function askAll ({ get, permission, unsure = DOOR_UNSURE_MS, most = null, timers = globalThis }) {
  const ctl = new AbortController()
  let t = null
  const arm = () => { if (t === null && permission.state !== 'prompt') t = timers.setTimeout(() => ctl.abort(), permission.state === null ? unsure : DOOR_MS) }
  let grace = null
  const end = most === null ? null : timers.setTimeout(() => ctl.abort(), most)
  const first = a => { if (a) grace ??= timers.setTimeout(() => ctl.abort(), DOOR_MS); return a }
  arm()
  const stop = permission.onchange(arm)
  const said = (await Promise.all(DOOR_PORTS.map(port => askPort(port, get, ctl.signal).then(first)))).filter(Boolean)
  stop(); timers.clearTimeout(t); timers.clearTimeout(grace); timers.clearTimeout(end)
  return said
}
/**
 * io.proof: of a new pairing made in this browser (proofStore): the answer that fits it is the bridge's, whoever else answers.
 * -> { state: 'none' } | { state: 'conflict' } (two programs say different things) | { state: 'found', answer }
 */
export async function askDoor (io) {
  const said = await askAll(io)
  if (!said.length) return { state: 'none' }
  const fits = await Promise.all(said.map(a => fitsProof(a.token, io.proof)))
  if (fits.includes(true)) return { state: 'found', answer: said[fits.indexOf(true)] }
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
 * What to do with an answer. saved: this browser's pairing ({ port, token }) or null; pressed: somebody pressed the button;
 * proven: false when a new pairing made in this browser has a proof and this answer does not fit it.
 * -> 'take' | 'ask' (it has another pairing: a press of its own) | 'other' (certainly not that bridge: no way to it) | 'nothing'
 */
export function decide ({ answer, saved = null, pressed = false, proven = null }) {
  if (saved?.token === answer.token) return 'take'
  if (proven === false) return 'other'
  if (saved) return 'ask'
  return pressed ? 'take' : 'nothing'
}

/** What a press leads to. r: askDoor's result or pressDoor's; saved(): the pairing now; proof: proofStore's, or null. -> { take, state, answer } */
export async function afterPress ({ r, saved, proof = null }) {
  if (r.state !== 'found') return { take: false, state: r.state, answer: null }
  const proven = proof === null ? null : await fitsProof(r.answer.token, proof)
  const what = decide({ answer: r.answer, saved: saved(), pressed: true, proven })
  return { take: what === 'take', state: what === 'take' ? 'looking' : what, answer: what === 'other' ? null : r.answer }
}

/**
 * Is this the token the bridge made? proof: from the answer to "new pairing" (bridge/API.md): the SHA-256 of the token's 32
 * letters, in hex. While the bridge restarts another program can take its ports, so a port proves nothing. No proof: false.
 */
export async function fitsProof (token, proof, subtle = globalThis.crypto?.subtle) {
  if (typeof proof !== 'string' || !/^[0-9a-f]{64}$/.test(proof) || !subtle) return false
  return await tokenSum(token, subtle) === proof
}
/**
 * The proof of the last new pairing made in this browser, under DOOR_PROOF: every tab reads it before a press, also after a
 * reload, however late. Without it another program's answer could be taken for the new pairing's. It goes only when an answer
 * that fits it has connected (connected), when the bridge of a link has answered (drop), or when a newer pairing takes its place (keep; null: that one has none).
 */
export function proofStore (storage) {
  let held = null // storage was full: this page alone knows it
  const read = () => { const x = held ?? storage.getItem(DOOR_PROOF); return /^[0-9a-f]{64}$/.test(x ?? '') ? x : null }
  const drop = () => { held = null; storage.removeItem(DOOR_PROOF) }
  return {
    read,
    drop,
    keep (proof) { drop(); if (proof) try { storage.setItem(DOOR_PROOF, proof) } catch { held = proof } },
    /** The page is connected with this token -> true when it was the new pairing's. */
    async connected (token) { const x = read(); if (!await fitsProof(token, x)) return false; if (read() === x) drop(); return true }
  }
}
/** The SHA-256 of a token's letters, in hex. */
export async function tokenSum (token, subtle = globalThis.crypto.subtle) {
  return Array.from(new Uint8Array(await subtle.digest('SHA-256', new TextEncoder().encode(token))), x => x.toString(16).padStart(2, '0')).join('')
}

export const BACK_MS = 20000
export const SLOW_MS = 5000
/**
 * After a new pairing made in this page, while the door was open: asks once a second for 20 s until an answer fits the proof.
 * Every other answer is passed over. slow(): 5 s went by, whatever the asking waits for. going(): false ends it (the page has a bridge or a pairing again).
 * -> { state: 'take', answer }, 'denied', 'over', or 'none': then it takes a press, as at once without a proof.
 */
export async function awaitNew ({ proof, subtle, slow = () => {}, going = () => true, now = Date.now, ...io }) {
  if (typeof proof !== 'string') return { state: 'none' }
  const timers = io.timers || globalThis
  const from = now()
  const late = timers.setTimeout(() => { if (going()) slow() }, SLOW_MS)
  const over = r => { timers.clearTimeout(late); return r }
  while (now() - from < BACK_MS) {
    const next = now() + 1000
    if (io.permission.state === 'denied') return over({ state: 'denied' })
    const said = await askAll({ ...io, unsure: DOOR_MS, most: from + BACK_MS - now() }) // this page had its bridge a moment ago: no question should be open
    const fits = await Promise.all(said.map(a => fitsProof(a.token, proof, subtle)))
    if (!going()) return over({ state: 'over' })
    const answer = said.find((_, i) => fits[i])
    if (answer) return over({ state: 'take', answer })
    await new Promise(resolve => timers.setTimeout(resolve, Math.max(0, next - now())))
    if (!going()) return over({ state: 'over' })
  }
  return over({ state: 'none' })
}

/** May an attempt that failed, or its undo, put back what was there before? Only while the browser still holds what it wrote. */
export const mayRestore = ({ wrote, saved }) => !!saved && samePairing(wrote, saved)
/**
 * Another tab says that a pairing is over (overPart): is it the one this tab runs on? A link
 * opened in another tab says nothing: two tabs with two bridges go on side by side. live: the token in use, or null; over:
 * what was said, the tokenSum of the token that is over.
 */
export const strayTab = async ({ live, over }) => !!live && await fitsProof(live, over)
/** What a tab says when its pairing is over. how: 'undone' | 'renewed' (the other tab is connected with the new one) | 'ended' (it is not). -> { text, reload }, or null */
export const overPart = how => ['undone', 'renewed', 'ended'].includes(how) ? { text: DOOR_TEXT[how], reload: how !== 'ended' } : null
/** Does the notice still belong to the bridge in use? Else it is neither told nor turned off. noted, live, saved: tokens. */
export const noticeStands = ({ noted, live, saved }) => !!noted && noted === live && noted === saved

const AGAIN = 'Start the bridge again on its computer: it opens the link.'
export const DOOR_TEXT = {
  connect: 'connect to the bridge on this computer',
  prompt: 'Your browser will ask whether mote.watch may reach programs on this device. Mote uses that only to talk to its bridge.',
  unsure: 'Your browser may ask whether mote.watch may reach programs on this device. Mote uses that only to talk to its bridge.',
  looking: 'Looking for the bridge…',
  none: 'No bridge found on this computer. Start it, or open its pairing link: the link always works.',
  denied: 'This browser does not let mote.watch reach programs on this device, so Mote cannot find the bridge. Allow it in the site’s settings, left of the address, or open the bridge’s link.',
  conflict: 'Two programs on this computer answered as the bridge. Open the bridge’s link to choose.',
  ask: 'A program on this computer answers as the bridge, with another pairing than this browser had. Connect only if you made a new pairing. If not, open the bridge’s link.',
  other: 'The program that answers is not the bridge with your new pairing. Start the bridge again on its computer: it opens the link.',
  again: 'look again',
  take: 'connect',
  connected: 'Connected to the bridge on this computer.',
  undo: 'undo',
  renewed: 'This computer’s bridge has a new pairing. Reload this tab to connect again.',
  ended: 'The bridge’s pairing was ended from another tab. Open the bridge’s link.',
  undone: 'The connection made from another tab was taken back. Reload this tab.',
  reload: 'reload',
  notUndone: 'This browser has another pairing by now, so nothing was undone.',
  back: 'The bridge is making its new pairing. This page connects again by itself.',
  slow: AGAIN,
  noticeHead: 'New: other browsers on this computer can connect',
  notice: 'Every browser of your user account here can now connect to this bridge at mote.watch, without its link.',
  off: 'turn it off',
  saving: 'saving',
  ok: 'ok',
  turnedOff: 'Turned off. It can be turned on again under settings, network.'
}

/**
 * What stands where a page has no bridge. state: '' (nothing yet), 'looking', 'back', 'slow' or a result's; permission: its state.
 * -> { text, button: null | 'connect' | 'take' | 'again', busy }
 */
export function doorPart (state, permission) {
  if (state === 'ask') return { text: DOOR_TEXT.ask, button: 'take', busy: false }
  if (state === 'other') return { text: DOOR_TEXT.other, button: 'again', busy: false }
  if (state === 'looking') return { text: permission === 'prompt' ? DOOR_TEXT.prompt : DOOR_TEXT.looking, button: 'connect', busy: true }
  if (state === 'back' || state === 'slow') return { text: DOOR_TEXT[state], button: null, busy: true }
  if (permission === 'denied' || state === 'denied') return { text: DOOR_TEXT.denied, button: null, busy: false }
  const text = state === 'late' ? DOOR_TEXT.slow : DOOR_TEXT[state] || (permission === 'prompt' ? DOOR_TEXT.prompt : permission === null ? DOOR_TEXT.unsure : '')
  return { text, button: 'connect', busy: false }
}

/* ---- the notice, and saying that it was seen ---- */

/**
 * Is the notice due? page: { top, app, lan }: a frame, the app and a page whose bridge is another computer's never show it, nor say that it was seen.
 * owed: this browser showed it and nobody answered it (noteStore): then also once the bridge has been told.
 */
export const noticeDue = (info, { top, app, lan }, owed = false) => top === true && !app && !lan && doorOf(info)?.on === true && (info.door.told === false || (owed && info.door.told === true))
/**
 * What an answer of the bridge means for the notice on the screen. info: null when none came. noted, live: tokens.
 * -> 'stay' | 'hide' (another bridge, or one without a door) | 'over' (its door was turned off: nothing is owed any more)
 */
export function noticeNews (info, { noted, live }) {
  if (noted !== live) return 'hide'
  if (!info || doorOf(info)?.on === true) return 'stay'
  return doorOf(info)?.on === false ? 'over' : 'hide'
}
/**
 * The notice that was shown here and not answered, under DOOR_NOTE: the tokenSum of its bridge's token, never the token. It
 * comes back after a reload until somebody presses ok or turns the door off. When it counts as seen is not decided here.
 */
export function noteStore (storage) {
  let run = 0
  return {
    async keep (token) {
      const mine = ++run; const sum = await tokenSum(token)
      if (mine === run) try { storage.setItem(DOOR_NOTE, sum) } catch { /* storage is full: it is shown in this page only */ }
    },
    drop () { run++; storage.removeItem(DOOR_NOTE) },
    owed: async token => await fitsProof(token, storage.getItem(DOOR_NOTE))
  }
}

export const SEEN_MS = 3000
/** Was it really on the screen? Asked again and again: look(there, now) is true once it was there for 3 s, with no look missing (the computer slept, the tab was frozen). */
export function seenFor (ms = SEEN_MS) {
  let since = null; let last = null
  return (there, now) => {
    if (!there || (last !== null && now - last > 1000)) since = null
    last = now
    if (!there) return false
    since ??= now
    return now - since >= ms
  }
}
/**
 * Is all of it there to read? hidden: the tab is out of sight; stands: noticeStands; box: its rectangle; width, height: the
 * window's; at(x, y): is it the notice that is seen at this point (not a dialog, the player or a card over it)?
 */
export function inSight ({ hidden, stands, box, width, height, at }) {
  if (hidden || !stands || !box.width || box.top < 0 || box.left < 0 || box.bottom > height || box.right > width) return false
  return [[0.02, 0.5], [0.5, 0.5], [0.98, 0.5], [0.5, 0.1], [0.5, 0.9]].every(([x, y]) => at(box.left + box.width * x, box.top + box.height * y))
}
/**
 * The notice while it is shown. tell() -> did the bridge save it? It runs once by itself, after shows() held for 3 s, and
 * when the person presses ok (close), unless one has arrived; one under way is waited for. rest(): no more watching, ok
 * still tells. stop(): neither, but what close() began goes on.
 */
export function watchNotice ({ shows, tell }) {
  const seen = seenFor()
  let t = null; let said = null; let over = false
  const rest = () => { clearInterval(t); t = null }
  const say = () => {
    rest()
    try { said = Promise.resolve(tell()).then(x => x === true, () => false) } catch { said = Promise.resolve(false) }
  }
  t = setInterval(() => { if (seen(shows(), Date.now())) say() }, 500)
  return {
    rest,
    stop () { rest(); over = true },
    close () { if (over) return; rest(); if (said) said.then(arrived => { if (!arrived) say() }); else say() }
  }
}
/** What turning the control on sends: whoever presses it has read what it does; from a frame or another computer that is not said. */
export const turnOn = ({ top, app, lan }) => top === true && !app && !lan ? { on: true, told: true } : { on: true }
