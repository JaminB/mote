// The gate: what the bridge says of its hold on torrent traffic (a VPN it holds to, a proxy, the stop by hand), what the
// page may show and press for it, and all its words. Pure; no bridge before 0.11 has a `gate`, and without one nothing
// here shows anything. Only what `gate.can` names is offered: the bridge says so once it keeps it.
//
// An answer that is missing or not understood is no gate: it shows nothing, and it changes nothing of what this browser
// remembers of a hold (GATE_KEY): an older bridge, a second one or a cut answer never lifts one.
import { ago } from './remotes.js'
import { ID as PLUGIN_ID } from './plugin-manifest.js'

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v)
const WAYS = ['direct', 'vpn', 'proxy', 'closed']
const WHYS = ['stopped', 'unreadable', 'starting', 'vpn-gone', 'vpn-aside', 'retie', 'unsupported', 'proxy-down', 'proxy-refused', 'proxy-tampered']
const MAX_NAME = 80
// a name comes from the system (an adapter) or the owner (a proxy): shown as text, on one line, without marks that turn it around
const nameOf = v => typeof v === 'string' ? v.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ').trim().slice(0, MAX_NAME) : ''
const count = v => Number.isSafeInteger(v) && v >= 0 ? v : null
const portOk = v => Number.isInteger(v) && v >= 1 && v <= 65535

/**
 * Does the bridge hold anything back? raw: the `gate` of /bridge and /state or `_gate` of the events stream, as it came.
 * The short form ({ way, why, n, rev, set } of the stream and /state) counts like the whole one (with `v`): `direct` there means
 * no hold and no stop. What says a hold or a stop counts, whatever else is missing or new in that answer (a later `v`); only an
 * answer with every part it must have clears, one cut short keeps. `set`: the owner has set something in this bridge at some
 * time, also when it is off again. Without that an open gate is no answer to what this browser remembers (the bridge lost its
 * record, or it is a new one), and a closed one is a bridge that has only just started.
 * -> 'set' | 'clear' (the owner turned it off) | 'unset' (nothing is held, and nothing was ever set) | 'keep' (no answer, or
 *    none this page understands: nothing changes).
 */
export function holdSeen (raw) {
  if (!isObj(raw)) return 'keep'
  if (raw.stop === true || raw.hold != null || raw.proxy != null || ['vpn', 'proxy'].includes(raw.way)) return 'set'
  if (raw.way === 'closed') return raw.set === false && raw.why !== 'stopped' ? 'keep' : 'set'
  const whole = raw.way === 'direct' && raw.why === null && count(raw.n) !== null && (raw.v === undefined ? raw.stop === undefined || raw.stop === false : raw.v === 1 && raw.stop === false)
  return !whole ? 'keep' : raw.set === true ? 'clear' : raw.set === false ? 'unset' : 'keep'
}

export const GATE_KEY = 'mote:gate'
/**
 * What this browser remembers of it, for when the bridge is away: there while the bridge it is paired with holds something
 * back. A key of its own, so that no link, new pairing or token takes it along. It goes only when a whole answer says that
 * nothing is held (hear), or by the owner's press (drop). Read afresh each time: another tab may have written it.
 */
export function gateMemory (storage) {
  let here = false // storage is full: this page only
  const on = () => { if (here) return true; try { return storage.getItem(GATE_KEY) !== null } catch { return false } }
  const keep = () => { if (!on()) try { storage.setItem(GATE_KEY, '1') } catch { here = true } }
  const drop = () => { storage.removeItem(GATE_KEY); here = false } // in this order: one that cannot be removed stays
  /** raw: as in holdSeen. -> did it change? */
  const hear = raw => {
    const says = holdSeen(raw)
    if (says === 'keep' || says === 'unset' || on() === (says === 'set')) return false
    if (says === 'set') keep(); else drop()
    return true
  }
  return { on, keep, drop, hear }
}

const LATE_MS = 3000 // the whole gate has not come: the stream's own word is shown meanwhile
/** What the stream says ({ way, why }) laid over the gate g that the page has (null: none yet, then it is only said how it stands). */
function laidOver (g, raw) {
  if (!WAYS.includes(raw?.way)) return g
  const why = raw.way !== 'closed' ? null : WHYS.includes(raw.why) ? raw.why : 'other'
  if (g && g.way === raw.way && g.why === why) return g
  const blank = { can: { stop: true, vpn: false, proxy: false, android: false }, editable: false, brief: true, rev: null, hold: null, proxy: null, likely: false, noNames: false, hint: false, offer: [] }
  return { ...(g || blank), way: raw.way, why, stop: why === 'stopped', saved: null, ...(['direct', 'proxy'].includes(raw.way) && { hold: null }), ...(['direct', 'vpn'].includes(raw.way) && { proxy: null }) }
}
/**
 * The whole gate of the connected bridge. The stream says every second only the short form; when its `rev` is another one than
 * that of the gate the page has, the whole one is asked for. ask(): GET /gate; moved(): there is another gate to draw.
 * A bridge that sends no `rev` is never asked. While the whole gate cannot be had, or takes long, the short form is laid over the
 * one that is shown, so that the page never goes on saying what the stream has already taken back; it goes on asking.
 */
export function gateWatch ({ ask, moved }) {
  let now = null; let rev = null; let want = null
  let asking = null; let asked = 0; let taken = 0; let line = 0
  let brief = null; let briefAt = 0; let behind = false; let laid = false // the stream's last short form, how many requests had begun when its number came, and whether it is laid over
  let once = false // the bridge said that it could not save the stop
  const show = g => {
    if (g?.saved === null && g.stop && once) g = { ...g, saved: false } // a bridge that does not say it itself
    if (!g?.stop || g.saved === true) once = false
    const had = now; now = g
    if (JSON.stringify(now) !== JSON.stringify(had)) moved()
  }
  const lay = () => { const g = laidOver(now, brief); if (g !== now) { laid = true; show(g) } }
  /** Before a request that answers with the whole gate -> take(raw), for its answer: one asked for before the last one taken says nothing new. */
  const begin = () => {
    const at = ++asked; const mine = line
    return raw => {
      if (mine !== line || at < taken) return
      taken = at; rev = isObj(raw) ? count(raw.rev) : null // also of a gate this page does not understand: it is not asked for each second
      const g = gateOf({ gate: raw }); const old = g && brief && want !== rev && briefAt >= at // the stream has said something newer meanwhile
      behind = laid = !!old
      show(old ? laidOver(g, brief) : g)
    }
  }
  const late = () => { behind = true; lay() }
  async function look () {
    const mine = line
    // another change while the answer was under way: again, but not without end (the next message asks as well)
    for (let i = 0; i < 3 && mine === line && (want !== rev || laid); i++) {
      const take = begin(); const slow = setTimeout(() => { if (mine === line) late() }, LATE_MS)
      try { take(await ask()) } catch { if (mine === line) late(); return } finally { clearTimeout(slow) }
    }
  }
  return {
    begin,
    now: () => now,
    short (raw) {
      const n = isObj(raw) ? count(raw.rev) : null
      if (n !== want) briefAt = asked
      want = n
      if (n === null) return
      brief = raw
      if (behind || rev === null) lay() // also after the stream opened again: what stands may be from the run before
      if ((n === rev && !laid) || asking) return
      const mine = asking = look().finally(() => { if (asking === mine) asking = null })
    },
    /** The bridge stopped, and could not save it. */
    unsaved () { once = true; if (now?.stop && now.saved === null) show(now) },
    /** The stream opened again: perhaps another run, whose numbers start afresh. What is shown stays until it has answered. */
    again () { rev = want = brief = null; once = behind = laid = false; line++; asking = null },
    /** Another bridge, or none. */
    lost () { const had = now; now = rev = want = brief = null; once = behind = laid = false; line++; asking = null; if (had) moved() }
  }
}

/**
 * What the page says while this browser holds back: 'away' (no bridge), 'older' (the connected one's whole /state had no `gate`
 * at all: it goes direct, and this browser has no other way out), 'unset' (the connected one holds nothing and says that nothing
 * was ever set: its record is lost, or it is a new one, so the owner is asked) or null.
 */
export const heldNote = ({ held, bridge, older, unset = false }) => !held ? null : !bridge ? 'away' : older ? 'older' : unset ? 'unset' : null

/**
 * May this browser itself do it? held: the page's bridge holds something back, or did when it was last heard; bridge: this page
 * is connected with it. A torrent: only without the bridge. A plugin's request, its pictures, a repository: also beside a
 * bridge that does not carry them, but never past a hold.
 */
export const mayGoDirect = (what, { held = false, bridge = false } = {}) => !held && (what === 'plugin' || (what === 'torrent' && !bridge))

function readHold (v) {
  if (!isObj(v) || v.kind !== 'vpn') return null
  return { name: nameOf(v.name), there: v.there === true, v6: v.v6 !== false }
}
function readProxy (v) {
  if (!isObj(v) || !nameOf(v.host) || !portOk(v.port)) return null
  return {
    host: nameOf(v.host),
    port: v.port,
    auth: v.auth === true,
    by: v.by === 'owner' || (typeof v.by === 'string' && v.by.startsWith('plugin:') && PLUGIN_ID.test(v.by.slice(7))) ? v.by : null,
    check: ['pass', 'unknown'].includes(v.check) ? v.check : 'never',
    checkedAgo: count(v.checkedAgo)
  }
}
/** info: an answer of GET /bridge (or /gate). -> its gate, checked, or null: this bridge has none, or none this page understands. */
export function gateOf (info) {
  const g = isObj(info) ? info.gate : null
  if (!isObj(g) || g.v !== 1 || !WAYS.includes(g.way) || !isObj(g.can)) return null
  const can = k => g.can[k] === true
  const offer = Array.isArray(g.offer) ? g.offer.filter(o => isObj(o) && idOk(o.id) && nameOf(o.name)).slice(0, 16).map(o => ({ id: o.id, name: nameOf(o.name), kind: typeof o.kind === 'string' ? o.kind : '', usable: o.usable !== false })) : []
  return {
    can: { stop: can('stop'), vpn: can('vpn'), proxy: can('proxy'), android: g.can.why === 'android' },
    editable: g.editable === true,
    rev: count(g.rev),
    way: g.way,
    why: g.way !== 'closed' ? null : WHYS.includes(g.why) ? g.why : 'other', // a newer bridge's reason: closed all the same
    stop: g.stop === true,
    saved: typeof g.saved === 'boolean' ? g.saved : null, // null: the bridge does not say whether it lasts
    hold: readHold(g.hold),
    proxy: readProxy(g.proxy),
    likely: g.vpn === 'likely',
    noNames: g.names === 'none',
    hint: g.hint === true,
    offer
  }
}
/** The gate as this page shows it: none before the bridge can keep a stop (0.11), so nothing of it is seen beside an older one. answers: the bridge's stream is there; else how it stands is not known. */
export const shownGate = (g, answers = true) => !g?.can.stop ? null : answers ? g : { ...g, silent: true }
/** What this page can already do. The switch for the VPN and the proxy's form are not built yet: their buttons and rows are left out. */
const BUILT = { acts: ['go', 'stop', 'off', 'restart', 'more', 'hint'], rows: ['android', 'stop', 'without'] }
export const builtActs = acts => acts.filter(a => BUILT.acts.includes(a.id))
export const builtRows = rows => rows.filter(r => BUILT.rows.includes(r.k)).map(r => ({ ...r, acts: builtActs(r.acts) }))

/* ---- words ---- */

export const GATE_TEXT = {
  hold: 'only use torrents through my VPN or proxy',
  holdOff: 'Torrents use this computer’s normal connection.',
  holdProxy: 'Always on while a proxy is set.',
  holdFirst: 'Connect your VPN first, then turn this on.',
  holdTo: 'hold to it',
  android: 'Android can do this for every app: in its VPN settings, turn on always-on VPN and block connections without VPN for your VPN app.',
  ordinary: 'This looks like your normal connection, not a VPN.',
  noV4: 'This VPN carries IPv6 only. Mote cannot hold to it.',
  noV6: 'This VPN carries no IPv6. Mote uses IPv4 only while it holds to it.',
  proxy: 'proxy',
  proxyNone: 'With a proxy Mote finds peers through fewer ways, so fewer torrents start. The proxy’s owner can see what passes. SOCKS5 does not encrypt.',
  stop: 'stop all torrent traffic',
  go: 'go on',
  // "also after a restart" only where the bridge says that it is saved
  stopSays: 'Stops all torrent traffic and plugin requests until you press go on. Updates and your own Motes go on.',
  stopSaysLasting: 'Stops all torrent traffic and plugin requests until you press go on, also after a restart. Updates and your own Motes go on.',
  stopped: 'All torrent traffic and plugin requests are stopped until you press go on. Updates and your own Motes go on.',
  stoppedLasting: 'All torrent traffic and plugin requests are stopped until you press go on, also after a restart. Updates and your own Motes go on.',
  stoppedOnce: 'All torrent traffic and plugin requests are stopped, but the bridge could not save it: after a restart of the bridge they go on. Updates and your own Motes go on.',
  // asking the bridge for a change that did not come about
  notHere: 'This bridge keeps nothing in this run, so this cannot be changed.',
  notYet: 'This bridge cannot do that yet.',
  unreadable: 'Torrents are stopped already: Mote could not read its setting for the VPN or proxy. To go on, use Mote without it.',
  pairing: 'The bridge is taking a new pairing and starts again. Try once more when it is back.',
  notSaved: 'The bridge could not save it, so nothing has changed.',
  notDone: 'The bridge did not do it, so nothing has changed.',
  notStopped: 'The bridge did not do it: torrents are not stopped.',
  unsure: 'The bridge did not confirm it, so Mote does not know whether it was done.',
  unsureStop: 'The bridge did not confirm it, so Mote does not know whether torrents are stopped.',
  without: 'use Mote without it',
  withoutBody: 'Torrents will use this computer’s normal connection. Peers and trackers can then see its address.',
  still: 'What was already downloaded still plays.',
  again: 'set it again',
  restart: 'start again now',
  other: 'choose another',
  check: 'check again',
  off: 'turn off',
  elsewhere: 'This can be changed only on the bridge’s own computer.',
  advice: 'Peers and trackers can see the address this computer uses.',
  adviceMore: 'what can be done',
  adviceNo: 'not now',
  // a page whose bridge does not answer
  silent: 'The bridge is not answering. Torrents and plugin requests are stopped because a VPN or proxy is set, or you stopped them.',
  notKnown: 'The bridge is not answering, so it is not known whether torrents are stopped or held to a VPN or proxy.',
  tryAgain: 'try again',
  ended: 'The bridge holds torrents to a VPN or proxy, or you stopped them. What this browser fetched by itself was ended.',
  // beside a connected bridge that knows no gate at all
  older: 'This bridge is older than the VPN or proxy setting and does not follow it: its torrents use this computer’s normal connection. This browser still holds back what it would send itself.',
  update: 'update the bridge',
  withoutOlder: 'This browser then sends plugin requests itself again, over this computer’s normal connection, and fetches torrents itself when no bridge is there. Peers, trackers and those sites can see its address. If a newer bridge holds torrents again, this browser follows it again.',
  // beside a connected bridge that never had anything set, while this browser remembers a hold or a stop
  unset: 'This browser remembers a VPN, a proxy or a stop, but the bridge has none: its torrents use this computer’s normal connection. This browser still holds back what it would send itself.',
  withoutUnset: 'This browser then sends plugin requests itself again, over this computer’s normal connection, and fetches torrents itself when no bridge is there. Peers, trackers and those sites can see its address. If the bridge holds torrents again, this browser follows it again.',
  nowStopped: 'All torrent traffic and plugin requests are stopped.',
  nowOn: 'Torrents and plugin requests go on.',
  withoutHere: 'This browser then fetches torrents and sends plugin requests itself, over this computer’s normal connection. Peers, trackers and those sites can see its address. The bridge keeps its setting, and the next time it answers this browser follows it again.'
}
const VPN = 'your VPN'
const vpnName = g => g.hold?.name || VPN
/** What a connection that is offered needs said: one that is no tunnel is called what it looks like. */
export const offerWords = kind => kind === 'tunnel' ? '' : GATE_TEXT.ordinary
const noNames = name => `Mote finds no name server through ${name}. Trackers with names are not asked while it holds to it, so fewer torrents start.`
/** The question before a hold. { name, kind }: the connection the bridge offered; none: it found no name server through it. */
export const holdQuestion = ({ name, kind = 'tunnel', none = false } = {}) => ({
  title: `Hold to ${name || VPN}?`,
  body: ['Torrents and plugin requests will connect only through it, and stop when it is off. Mote cannot check what the VPN does with them.', offerWords(kind), none && noNames(name || VPN)].filter(Boolean),
  yes: GATE_TEXT.holdTo
})
function checkWords ({ check, checkedAgo }) {
  const when = checkedAgo === null ? '' : ago(checkedAgo)
  if (check === 'pass') return `Not caught tampering${when && ` (checked ${when})`}.`
  return check === 'unknown' ? `It could not be checked for tampering${when && `; the last check that passed was ${when}`}.` : 'Not checked for tampering yet.'
}
const CLOSED = {
  stopped: () => 'You stopped all torrent traffic and plugin requests.',
  unreadable: () => 'Stopped: Mote could not read its setting for the VPN or proxy.',
  starting: g => g.proxy ? 'Checking the proxy.' : 'Looking at your VPN.',
  'vpn-gone': g => `Stopped: ${vpnName(g)} is off. ${GATE_TEXT.still} Mote goes on by itself when it is back.`,
  'vpn-aside': g => `Stopped: this computer now sends through another connection, not ${vpnName(g)}.`,
  retie: g => g.hold ? 'Stopped: your VPN came back changed. Mote starts again in a few minutes.' : 'Stopped for a moment: the bridge is starting again.',
  unsupported: () => 'Stopped: a VPN is set, and this bridge cannot hold to it here.',
  'proxy-down': () => 'Stopped: the proxy is not answering.',
  'proxy-refused': () => 'Stopped: the proxy did not take the login.',
  // a company's network or a program that opens such connections looks the same: the proxy is not called a tamperer
  'proxy-tampered': () => 'Stopped: https connections through this proxy did not reach the real sites. The proxy, or a network or program on the way, opens them. Mote stopped using it.',
  other: () => 'Stopped, for a reason this page does not know. Reload the page.'
}
/** Why nothing is fetched, for the player, "fetching now" and the sheet; '' while the gate is open. */
export const whyWords = g => g?.way === 'closed' ? CLOSED[g.why](g) : ''

/* ---- what may be pressed ---- */

const act = (id, label) => ({ id, label })
const usable = g => g.offer.filter(o => o.usable)
const viaProxy = g => !!g.proxy || g.way === 'proxy' // also where the bridge names no details
const held = g => !!(g.hold || g.way === 'vpn' || viaProxy(g) || ['unreadable', 'unsupported'].includes(g.why))
// what each reason offers beside its words; every one only where the owner may change it, and what sets something only where the bridge can keep it
function closedActs (g) {
  if (g.why === 'stopped') return g.can.stop ? [act('go', GATE_TEXT.go)] : []
  const without = act('off', GATE_TEXT.without)
  if (g.why === 'starting') return []
  if (g.why.startsWith('proxy-')) return [g.can.proxy && g.why === 'proxy-tampered' && act('check', GATE_TEXT.check), g.can.proxy && act('proxy', GATE_TEXT.other), act('off', GATE_TEXT.off)].filter(Boolean)
  if (g.why === 'other') return []
  if (g.why === 'retie') return g.hold ? [act('restart', GATE_TEXT.restart), without] : []
  return [(g.can.vpn || g.can.proxy) && act('set', GATE_TEXT.again), without].filter(Boolean)
}

/**
 * The mark in the header and its sheet, or null for none. -> { word, stopped, text, acts: [{ id, label }] }
 * It says what Mote does, never what the VPN or the proxy is worth.
 */
export function markOf (g) {
  if (!g) return null
  const acts = list => g.editable ? list : []
  if (g.silent) return markOf({ ...g, silent: false }) && { word: 'not known', stopped: false, text: GATE_TEXT.notKnown, acts: [] }
  if (g.why === 'stopped' && g.saved === false) return { word: 'stopped', stopped: true, text: GATE_TEXT.stoppedOnce, acts: acts(closedActs(g)) }
  if (g.way === 'closed') return { word: g.why === 'starting' ? 'checking' : 'stopped', stopped: g.why !== 'starting', text: whyWords(g), acts: acts(closedActs(g)) }
  if (g.way === 'proxy') return { word: 'proxy', stopped: false, text: `Torrents and plugin requests go through the proxy${g.proxy ? ' at ' + g.proxy.host : ''}. ${checkWords(g.proxy || { check: 'never', checkedAgo: null })}`, acts: [] }
  if (g.way === 'vpn') return { word: 'VPN', stopped: false, text: `Torrents connect only through ${vpnName(g)}. Mote cannot check what the VPN does with them.${g.noNames ? ' ' + noNames(vpnName(g)) : ''}${g.hold && !g.hold.v6 ? ' ' + GATE_TEXT.noV6 : ''}`, acts: [] }
  return g.likely ? { word: 'VPN, probably', stopped: false, text: 'This computer seems to send through a VPN. Mote does not hold to it.', acts: acts(g.can.vpn ? [act('vpn', GATE_TEXT.holdTo)] : []) } : null
}

/** The line shown once under the header, where Mote can offer something and has seen no VPN; else null. */
export const adviceOf = g => !g?.silent && g?.way === 'direct' && g.hint && g.editable && !g.likely && (g.can.vpn || g.can.proxy)
  ? { text: GATE_TEXT.advice, acts: [act('more', GATE_TEXT.adviceMore), act('hint', GATE_TEXT.adviceNo)] }
  : null

/**
 * The group in the settings, or null when there is nothing to show. rows: { k, label, text, on (a switch) or absent, locked, acts }.
 * Where the page may not change anything the rows say how it stands and have no buttons.
 */
function stopWords (g) {
  if (!g.stop) return g.saved ? GATE_TEXT.stopSaysLasting : GATE_TEXT.stopSays
  return g.saved ? GATE_TEXT.stoppedLasting : g.saved === false ? GATE_TEXT.stoppedOnce : GATE_TEXT.stopped
}
export function gateModel (g) {
  if (!g || g.brief) return null
  if (g.silent) return { rows: g.can.stop ? [{ k: 'stop', label: GATE_TEXT.stop, text: GATE_TEXT.notKnown, locked: true, acts: [] }] : [], note: '' }
  const rows = []
  const row = (k, label, text, more = {}) => rows.push({ k, label, text: Array.isArray(text) ? text.filter(Boolean).join(' ') : text, locked: !g.editable, ...more, acts: g.editable ? (more.acts || []).filter(Boolean) : [] })
  if (g.can.vpn || g.can.proxy) {
    const on = held(g)
    const text = viaProxy(g) ? GATE_TEXT.holdProxy : g.hold || g.way === 'vpn' ? [`Torrents connect only through ${vpnName(g)}. When it is off, they stop.`, g.noNames && noNames(vpnName(g)), g.hold && !g.hold.v6 && GATE_TEXT.noV6] : on ? whyWords(g) : [GATE_TEXT.holdOff, g.can.vpn && !usable(g).length && (g.offer.length ? GATE_TEXT.noV4 : GATE_TEXT.holdFirst)]
    // turning it off goes by "use Mote without it", which asks first; with a proxy it is the proxy that is turned off
    row('hold', GATE_TEXT.hold, text, { on, locked: !g.editable || viaProxy(g) || (!on && !(g.can.vpn && usable(g).length)) })
  } else if (g.can.android) row('android', GATE_TEXT.hold, GATE_TEXT.android, { locked: true })
  if (g.can.proxy) row('proxy', GATE_TEXT.proxy, g.proxy ? [`${g.proxy.host}, port ${g.proxy.port}.`, checkWords(g.proxy)] : viaProxy(g) ? 'A proxy is in use.' : GATE_TEXT.proxyNone, { acts: [act('proxy', viaProxy(g) ? GATE_TEXT.other : 'set a proxy'), viaProxy(g) && act('off', GATE_TEXT.off)] })
  if (g.can.stop) row('stop', GATE_TEXT.stop, stopWords(g), { acts: [g.stop ? act('go', GATE_TEXT.go) : act('stop', GATE_TEXT.stop)] })
  if (held(g) && !viaProxy(g)) row('without', GATE_TEXT.without, GATE_TEXT.withoutBody, { acts: [act('off', GATE_TEXT.without)] }) // also where the bridge can no longer keep it: there is always a way out
  return rows.length ? { rows, note: g.editable ? '' : GATE_TEXT.elsewhere } : null
}

/** Why nothing is fetched while the gate is closed, in one word and a sentence, own: the owner stopped it, known: false while the bridge does not answer. -> { word, text, own, known } or null. */
export const closedNow = g => g?.way !== 'closed' ? null : g.silent ? { word: 'not known', text: GATE_TEXT.notKnown, own: false, known: false } : { word: g.why === 'starting' ? 'checking' : 'stopped', text: whyWords(g), own: g.why === 'stopped', known: true }

/* ---- PUT /gate: the bodies, and what is said when it did not work ---- */

const CODES = new Map([['not-this-computer', 'elsewhere'], ['not-here', 'notHere'], ['not-yet', 'notYet'], ['unreadable', 'unreadable'], ['not-saved', 'notSaved'], ['pairing', 'pairing']])
/**
 * Does the gate g say that it was done? kind: as in askBody.
 */
export const wasDone = (kind, g) => !!g && ({ stop: g.stop, go: !g.stop, off: !held(g), hint: !g.hint }[kind] ?? false)
/**
 * kind: as in askBody. code: the word of the bridge's error, gate: the gate as it was read
 * afterwards, or null. -> { text ('' when it was done after all), unsaved: stopped, but only for this run }
 */
export function askFailed (kind, { code = '', gate = null } = {}) {
  const said = (text, unsaved = false) => ({ text, unsaved })
  if (kind === 'stop' && code === 'not-saved' && gate?.stop) return said(GATE_TEXT.stoppedOnce, true)
  if (wasDone(kind, gate)) return said('')
  if (kind === 'stop' && code === 'not-saved' && !gate) return said(GATE_TEXT.unsureStop) // stopped for this run, by all accounts, but nobody has seen it
  if (CODES.has(code)) return said(GATE_TEXT[CODES.get(code)])
  if (gate) return said(kind === 'stop' ? GATE_TEXT.notStopped : GATE_TEXT.notDone)
  return said(kind === 'stop' ? GATE_TEXT.unsureStop : GATE_TEXT.unsure)
}

const idOk = v => typeof v === 'string' && /^[a-z][0-9]{1,4}$/.test(v)
const bytes = s => new TextEncoder().encode(s).length
const MAX_BODY = 1024
const LABEL = /^[a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?$/i
/** An IPv4 address in its usual form, or a name; no scheme, path, login or port, and no number that some programs read as an address. */
export function proxyHostOk (host) {
  if (typeof host !== 'string' || host.length > 253) return false
  const parts = host.split('.')
  if (parts.length === 4 && parts.every(p => /^(0|[1-9]\d{0,2})$/.test(p) && +p <= 255)) return true
  return parts.every(p => LABEL.test(p)) && !/^(\d+|0x[0-9a-f]*)$/i.test(parts.at(-1))
}
const loginOk = s => bytes(s) <= 255 && !/\p{Cc}/u.test(s)
/**
 * What the page sends. kind: 'stop', 'go', 'off', 'hint', 'vpn' ({ id }: one the bridge offered) or 'proxy' ({ host, port, user, pass }).
 * -> { body } or { error }: words for the person who typed it. Neither the error nor anything else repeats a login.
 */
export function askBody (kind, { id, host, port, user = '', pass = '' } = {}) {
  if (kind === 'stop') return { body: { stop: true } }
  if (kind === 'go') return { body: { stop: false } }
  if (kind === 'off') return { body: { off: true } }
  if (kind === 'hint') return { body: { hint: false } }
  if (kind === 'vpn') return idOk(id) ? { body: { vpn: { id } } } : { error: 'Choose the connection again.' }
  if (kind !== 'proxy') return { error: 'Mote does not know this request.' }
  const at = String(host ?? '').trim()
  if (!proxyHostOk(at)) return { error: 'Enter the proxy’s name or IPv4 address alone, without https:// or a port.' }
  const n = /^\d{1,5}$/.test(String(port ?? '').trim()) ? +port : 0
  if (!portOk(n)) return { error: 'The port is a number from 1 to 65535.' }
  if (typeof user !== 'string' || typeof pass !== 'string' || !loginOk(user) || !loginOk(pass)) return { error: 'The name or password is too long, or holds a character that cannot be sent.' }
  if (pass && !user) return { error: 'A password needs a name.' }
  const body = { proxy: { host: at, port: n, ...(user && { user, pass }) }, by: 'owner' }
  return bytes(JSON.stringify(body)) > MAX_BODY ? { error: 'The name or password is too long, or holds a character that cannot be sent.' } : { body }
}

/** What was said of a change that failed counts only for the gate it was said of. said: { text, of: gateKey then }. */
export const gateKey = g => g ? [g.way, g.why, g.stop, g.rev].join() : ''
export const stillSaid = (said, g) => said?.text && said.of === gateKey(g) ? said.text : ''
