// The gate: what the bridge says of its hold on torrent traffic (a VPN it holds to, a proxy, the stop by hand), what the
// page may show and press for it, and all its words. Pure; no bridge before 0.11 has a `gate`, and without one nothing
// here shows anything. Only what `gate.can` names is offered: the bridge says so once it keeps it.
//
// An answer that is missing or not understood is no gate: it shows nothing, and it changes nothing of what this browser
// remembers of a hold (GATE_KEY): an older bridge, a second one or a cut answer never lifts one.
import { ago } from './remotes.js'
import { ID as PLUGIN_ID, NETWORKS_OFFERED } from './plugin-manifest.js'

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v)
const WAYS = ['direct', 'vpn', 'proxy', 'closed']
const WHYS = ['stopped', 'unreadable', 'starting', 'vpn-gone', 'vpn-aside', 'vpn-turned', 'vpn-twice', 'retie', 'unsupported', 'proxy-down', 'proxy-refused', 'proxy-tampered', 'choose']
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
  // nothing is chosen on a new installation: this browser holds back too, though nothing was ever set
  if (raw.way === 'closed' && raw.why === 'choose') return 'set'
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

const SAVE_MS = 3000 // `saved: false` that lasts this long is no moment before the writing any more
const LATE_MS = 3000 // the whole gate has not come: the stream's own word is shown meanwhile
/** What the stream says ({ way, why }) laid over the gate g that the page has (null: none yet, then it is only said how it stands). */
function laidOver (g, raw) {
  if (!WAYS.includes(raw?.way)) return g
  const why = raw.way !== 'closed' ? null : WHYS.includes(raw.why) ? raw.why : 'other'
  if (g && g.way === raw.way && g.why === why) return g
  const blank = { can: { stop: true, vpn: false, proxy: false, android: false }, editable: false, brief: true, rev: null, hold: null, proxy: null, likely: false, noNames: false, hint: false, offer: null }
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
  let sure = false; let doubt = null // `saved: false`: is it known to last?
  const settled = () => { clearTimeout(doubt); doubt = null; sure = false }
  const show = g => {
    // a stop holds before it is written, and says `saved: false` until it is: not said to be unsaved unless that lasts, or the bridge's answer to the change says it
    if (g?.saved !== false) settled()
    else if (!sure) { doubt ||= setTimeout(() => { doubt = null; sure = true; show({ ...now, saved: false }) }, SAVE_MS); g = { ...g, saved: null } }
    if (g && !g.offer && now?.offer) g = { ...g, offer: now.offer }
    if (g?.saved === null && g.stop && once) g = { ...g, saved: false } // a bridge that does not say it itself
    if (!g?.stop || g.saved === true) once = false
    const had = now; now = g
    if (JSON.stringify(now) !== JSON.stringify(had)) moved()
  }
  const lay = () => { const g = laidOver(now, brief); if (g !== now) { laid = true; show(g) } }
  /** Before a request that answers with the whole gate -> take(raw), for its answer: one asked for before the last one taken says nothing new. own: it is the answer to a change, which the bridge has finished. */
  const begin = () => {
    const at = ++asked; const mine = line
    return (raw, own = false) => {
      const newer = isObj(raw) && rev !== null && raw.rev > rev // the answer to a change that took long, overtaken by others: its number says so
      if (mine !== line || (at < taken && !newer)) return
      taken = Math.max(taken, at); rev = isObj(raw) ? count(raw.rev) : null // also of a gate this page does not understand: it is not asked for each second
      const g = gateOf({ gate: raw }); const old = g && brief && !(want < rev) && want !== rev && briefAt >= at // the stream has said something newer meanwhile
      behind = laid = !!old
      if (own && g?.saved === false) sure = true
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
    unsaved () { once = true; sure = true; if (now?.stop && now.saved === null) show({ ...now, saved: false }) },
    /** The stream opened again: perhaps another run, whose numbers start afresh. What is shown stays until it has answered. */
    again () { settled(); rev = want = brief = null; once = behind = laid = false; line++; asking = null },
    /** Another bridge, or none. */
    lost () { settled(); const had = now; now = rev = want = brief = null; once = behind = laid = false; line++; asking = null; if (had) moved() }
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
  if (!isObj(v) || typeof v.kind !== 'string') return null
  return { kind: v.kind, name: nameOf(v.name), there: v.there === true, v6: v.v6 !== false }
}
// where the proxy leads, as the bridge found it out: to none of Mote's own trackers, though to a site ('web'), or to neither
const REACH = new Map([['web', 'Mote’s own trackers can’t be reached through this proxy, so fewer torrents start.'], ['nothing', 'This proxy connected Mote to nothing it tried, neither a site nor a tracker.']])
const reachWords = p => REACH.get(p?.reach) || ''
/** What to say while a torrent has no peers and its proxy leads to no tracker of Mote's; '' when that is not so, or not known. */
export const unreached = g => g && !g.silent && g.way === 'proxy' ? reachWords(g.proxy) : ''
function readProxy (v) {
  if (!isObj(v) || !nameOf(v.host) || !portOk(v.port)) return null
  return {
    host: nameOf(v.host),
    port: v.port,
    auth: v.auth === true,
    caught: ['suspect', 'tampered'].includes(v.state) ? v.state : v.check === 'caught' ? 'tampered' : null, // the check failed at one site, or at both
    maybeLogin: v.maybeLogin === true,
    by: v.by === 'owner' || (typeof v.by === 'string' && v.by.startsWith('plugin:') && PLUGIN_ID.test(v.by.slice(7))) ? v.by : null,
    check: ['pass', 'unknown'].includes(v.check) ? v.check : 'never',
    checkedAgo: count(v.checkedAgo),
    ...(REACH.has(v.reach) && { reach: v.reach }) // only what has to be said: 'web' or 'nothing'
  }
}
/** info: an answer of GET /bridge (or /gate). -> its gate, checked, or null: this bridge has none, or none this page understands. */
export function gateOf (info) {
  const g = isObj(info) ? info.gate : null
  if (!isObj(g) || g.v !== 1 || !WAYS.includes(g.way) || !isObj(g.can)) return null
  const can = k => g.can[k] === true
  const offer = Array.isArray(g.offer) ? g.offer.filter(o => isObj(o) && idOk(o.id) && nameOf(o.name)).slice(0, 16).map(o => ({ id: o.id, name: nameOf(o.name), kind: typeof o.kind === 'string' ? o.kind : '', usable: o.usable !== false })) : null // only /gate looks which connections there are
  const r = g.remind
  return {
    can: { stop: can('stop'), vpn: can('vpn'), proxy: can('proxy'), ...(g.can.test === true && { test: true }), android: g.can.why === 'android', ...(g.can.look === false && { look: false }) },
    ...(isObj(r) && { remind: { age: count(r.age), n: count(r.n), never: typeof r.never === 'boolean' ? r.never : null } }),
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
    trying: g.trying === true, // it is trying a proxy, which it uses if that passes
    offer
  }
}
/** The gate as this page shows it: none before the bridge can keep a stop (0.11), so nothing of it is seen beside an older one. answers: the bridge's stream is there; else how it stands is not known. */
export const shownGate = (g, answers = true) => !g?.can.stop ? null : answers ? g : { ...g, silent: true }

/* ---- words ---- */

// what a stop or a hold is about; networks are named only beside a bridge that speaks one (app.js tells)
let nets = false
export const sayNetworks = on => { nets = NETWORKS_OFFERED && !!on }
const all = () => nets ? 'torrents, networks and plugin requests' : 'torrents and plugin requests'
const ALL = () => 'T' + all().slice(1)

export const GATE_TEXT = {
  hold: 'only use torrents through my VPN',
  howHead: 'How torrents connect',
  chooseHow: 'choose',
  holdOff: 'Torrents use this computer’s normal connection.',
  holdProxy: 'A proxy is set: torrents go only through that. To change without a gap: stop all torrent traffic, turn the proxy off, turn this on, then go on.',
  holdFirst: 'Connect your VPN first, then turn this on.',
  holdTo: 'hold to it',
  choose: 'Hold torrents to which connection?',
  get chooseSays () { return `${ALL()} will connect only through it, and stop when it is off. Mote cannot check what the VPN does with them.` },
  noOffer: 'Mote sees no VPN that is connected. Connect yours, then look again.',
  look: 'look again',
  android: 'Android can do this for every app: in its VPN settings, turn on always-on VPN and block connections without VPN for your VPN app.',
  ordinary: 'This looks like your normal connection, not a VPN.',
  unsureKind: 'Mote cannot tell whether this is a VPN.',
  twice: 'Two connections have the same address, so Mote cannot tell them apart. Turn one of them off.',
  useAgain: 'use the VPN again',
  noV4: 'This VPN carries IPv6 only. Mote cannot hold to it.',
  noV6: 'This VPN carries no IPv6. Mote uses IPv4 only while it holds to it.',
  proxy: 'proxy',
  proxySet: 'set a proxy',
  proxyHold: 'Torrents are held to a VPN. To change without a gap: stop all torrent traffic, turn that off, set the proxy, then go on.',
  proxyHead: 'Send torrents through a SOCKS5 proxy',
  proxyUse: 'use it',
  proxyTest: 'only test it',
  proxyHow: 'Mote tries it out first and uses it only if it answers, takes the login and is not caught opening https connections. For that the bridge connects to mote.watch, one.one.one.one and Mote’s own trackers through it.',
  proxyLogin: 'The bridge keeps the login and never gives it back. This page forgets the password as soon as it is sent.',
  proxyForget: 'The bridge then no longer keeps the login either.',
  proxyAuth: 'The proxy in use has a login. Type it again if it is still needed.',
  proxyTrying: 'Trying the proxy. This can take up to 45 seconds.',
  callOff: 'do not use it',
  calledOff: 'Called off. The bridge is still finishing the try, and will not use the proxy.',
  proxyStill: 'Mote is trying a proxy, and will use it if it passes.',
  proxyClosed: 'Mote is still trying the proxy, and will use it if it passes.',
  unsureProxy: 'The bridge did not confirm it, so Mote does not know whether the proxy will be used. The bridge may still be trying it.',
  checking: 'Checking the proxy again. If it passes, torrents go on by themselves.',
  passAgain: 'This page has forgotten the password: to send it again, type it again.',
  notUsed: 'Nothing has changed.',
  proxyFine: 'The proxy answers, and was not caught tampering. It is not in use yet.',
  proxyUnchecked: 'The proxy answers, but could not be checked. It is not in use yet.',
  proxyNone: 'With a proxy Mote finds peers through fewer ways, so fewer torrents start. The proxy’s owner can see what passes. SOCKS5 does not encrypt.',
  stop: 'stop all torrent traffic',
  go: 'go on',
  // "also after a restart" only where the bridge says that it is saved
  get stopSays () { return `Stops ${all()} until you press go on. Updates and your own Motes go on.` },
  get stopSaysLasting () { return `Stops ${all()} until you press go on, also after a restart. Updates and your own Motes go on.` },
  get stopped () { return `${ALL()} are stopped until you press go on. Updates and your own Motes go on.` },
  get stoppedLasting () { return `${ALL()} are stopped until you press go on, also after a restart. Updates and your own Motes go on.` },
  get stoppedOnce () { return `${ALL()} are stopped, but the bridge could not save it. After a restart of the bridge, look here whether they still are. Updates and your own Motes go on.` },
  get goOnce () { return `${ALL()} go on, but the bridge could not save that: after a restart of the bridge they are stopped again.` },
  lastNotSaved: 'The bridge could not save its last change.',
  saveAgain: 'save it again',
  // asking the bridge for a change that did not come about
  notHere: 'This bridge keeps nothing in this run, so this cannot be changed.',
  notYet: 'This bridge cannot do that yet.',
  unreadable: 'Torrents are stopped already: Mote could not read what was set (a stop, a VPN or a proxy). To go on, use Mote without it.',
  pairing: 'The bridge is taking a new pairing and starts again. Try once more when it is back.',
  notSaved: 'The bridge could not save it, so nothing has changed.',
  notDone: 'The bridge did not do it, so nothing has changed.',
  notOffered: 'That connection is no longer there. Choose again.',
  vpnOff: 'That VPN carries nothing now. Connect it, then try again.',
  either: 'Torrents go through a VPN or through a proxy, not both. Turn the other one off first.',
  noProxy: 'There is no proxy to check.',
  busy: 'The bridge is trying a proxy already, or has tried six in the last minute. Try again in a minute.',
  overtaken: 'Something else was pressed after that, so this was not done.',
  proxyOvertaken: 'The proxy was turned off while it was being tried, so it is not used.',
  busyHere: 'The bridge is still at the last change. Try again in a moment.',
  badBody: 'The bridge did not take what was typed, so nothing has changed.',
  notStopped: 'The bridge did not do it: torrents are not stopped.',
  unsure: 'The bridge did not confirm it, so Mote does not know whether it was done.',
  unsureStop: 'The bridge did not confirm it, so Mote does not know whether torrents are stopped.',
  without: 'use Mote without it',
  offSays: 'Turned off here, torrents use this computer’s normal connection, and peers and trackers can see its address.',
  offUnread: 'Turned off here, torrents start again over this computer’s normal connection, also if you had stopped them, and peers and trackers can see its address.',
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
  silent: 'The bridge is not answering. Torrents and plugin requests are stopped because a VPN or proxy is set, you stopped them, or how torrents connect is not chosen yet.',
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
  get nowStopped () { return `${ALL()} are stopped.` },
  nowHeld: 'Torrents and plugin requests now connect only through',
  get nowOn () { return `${ALL()} go on.` },
  withoutHere: 'This browser then fetches torrents and sends plugin requests itself, over this computer’s normal connection. Peers, trackers and those sites can see its address. The bridge keeps its setting, and the next time it answers this browser follows it again.'
}
const VPN = 'your VPN'
/** What follows when it is turned off, for beside the button. A stop by hand is in the record that could not be read, and goes with it. */
export const offWords = g => g?.why === 'unreadable' ? GATE_TEXT.offUnread : GATE_TEXT.offSays
const vpnName = g => g.hold?.name || VPN
/** What a connection that is offered needs said: one that is no tunnel is called what it looks like, and a kind this page does not know is not guessed at. */
export const offerWords = kind => kind === 'tunnel' ? '' : ['wired', 'wifi'].includes(kind) ? GATE_TEXT.ordinary : GATE_TEXT.unsureKind
const heldWords = g => !g.hold || g.hold.kind === 'vpn' ? '' : offerWords(g.hold.kind) // 'vpn': the bridge does not say what it looks like
const noNames = name => `Mote finds no name server through ${name}. Trackers with names are not asked while it holds to it, so fewer torrents start.`
function checkWords ({ check, checkedAgo, caught }) {
  if (caught) return caught === 'suspect' ? 'Its last check failed at one site.' : 'Its last check failed: https connections through it did not reach the real sites.'
  const when = checkedAgo === null ? '' : ago(checkedAgo)
  if (check === 'pass') return `Not caught tampering${when && ` (checked ${when})`}.`
  return check === 'unknown' ? `It could not be checked for tampering${when && `; the last check that passed was ${when}`}.` : 'Not checked for tampering yet.'
}
const CLOSED = {
  stopped: () => `You stopped ${all()}.`,
  unreadable: () => 'Stopped: Mote could not read what was set (a stop, a VPN or a proxy).',
  starting: g => g.proxy ? 'Checking the proxy.' : 'Looking at your VPN.',
  'vpn-gone': g => `Stopped: ${vpnName(g)} is off. ${GATE_TEXT.still} Mote goes on by itself when it is back.`,
  'vpn-aside': g => `Stopped: this computer now sends through another connection, not ${vpnName(g)}.`,
  // the program would do it again, so where to end it is said too
  'vpn-turned': () => 'Stopped: your VPN program sent Mote past the VPN, so others may have seen this computer’s own address. In that program, take Mote off the list of programs that skip the VPN.',
  'vpn-twice': () => GATE_TEXT.twice,
  retie: g => g.hold ? 'Stopped: the bridge has to start again to hold to your VPN. It does so by itself within a few minutes.' : 'Stopped for a moment: the bridge is starting again.',
  unsupported: () => 'Stopped: a VPN is set, and this bridge cannot hold to it here.',
  'proxy-down': g => g.proxy?.maybeLogin ? 'Stopped: the proxy closes the connection. It may not take this login.' : 'Stopped: the proxy is not answering.',
  'proxy-refused': () => 'Stopped: the proxy did not take the login.',
  // a company's network or a program that opens such connections looks the same: the proxy is not called a tamperer
  'proxy-tampered': g => g.proxy?.caught === 'suspect' ? 'Stopped: the check of this proxy failed at one site. Mote stopped using it for now.' : 'Stopped: https connections through this proxy did not reach the real sites. The proxy, or a network or program on the way, opens them. Mote stopped using it.',
  other: () => 'Stopped, for a reason this page does not know. Reload the page.',
  choose: g => g.editable ? 'Nothing is loaded yet. Choose how torrents connect.' : 'This has to be chosen on the computer Mote runs on.'
}
/** Why nothing is fetched, for the player, "fetching now" and the sheet; '' while the gate is open. */
export const whyWords = g => g?.way === 'closed' ? CLOSED[g.why](g) : ''

/* ---- what may be pressed ---- */

const act = (id, label) => ({ id, label })
const usable = g => (g.offer || []).filter(o => o.usable)
const mayCheck = g => g.why === 'proxy-tampered'
const viaProxy = g => !!g.proxy || g.way === 'proxy' // also where the bridge names no details
const held = g => !!(g.hold || g.way === 'vpn' || viaProxy(g) || ['unreadable', 'unsupported', 'other'].includes(g.why)) // 'other': it is closed, and there must be a way out of what this page does not know
// what each reason offers beside its words; every one only where the owner may change it, and what sets something only where the bridge can keep it
function closedActs (g) {
  if (g.why === 'stopped') return g.can.stop ? [act('go', GATE_TEXT.go)] : []
  const without = act('off', GATE_TEXT.without)
  if (g.why === 'starting') return []
  if (g.why === 'choose') return [act('choose', GATE_TEXT.chooseHow)]
  if (g.why.startsWith('proxy-')) return [g.can.proxy && mayCheck(g) && act('check', GATE_TEXT.check), g.can.proxy && act('proxy', GATE_TEXT.other), act('off', GATE_TEXT.off)].filter(Boolean)
  if (g.why === 'other') return [act('off', GATE_TEXT.off)]
  if (g.why === 'vpn-turned') return [g.can.stop && act('useAgain', GATE_TEXT.useAgain), g.can.vpn && act('set', GATE_TEXT.other), act('off', GATE_TEXT.off)].filter(Boolean)
  if (g.why === 'retie') return g.hold ? [act('restart', GATE_TEXT.restart), without] : []
  return [(g.can.vpn || g.can.proxy) && act('set', GATE_TEXT.again), without].filter(Boolean)
}

/**
 * The mark in the header and its sheet, or null for none. -> { word, stopped, text, acts: [{ id, label }], icon }
 * icon: 'vpn' a tunnel with a mote in it, 'likely' the tunnel alone (Mote does not hold to it), 'proxy' a way round by a station; absent: the square.
 * It says what Mote does, never what the VPN or the proxy is worth.
 */
export function markOf (g) {
  if (!g) return null
  const acts = list => g.editable ? list : []
  if (g.silent) return markOf({ ...g, silent: false }) && { word: 'not known', stopped: false, text: GATE_TEXT.notKnown, acts: [] }
  if (g.why === 'stopped' && g.saved === false) return { word: 'stopped', stopped: true, text: GATE_TEXT.stoppedOnce, acts: acts(closedActs(g)) }
  if (g.why === 'choose') return { word: 'not chosen', stopped: false, text: whyWords(g), acts: acts(closedActs(g)) }
  if (g.way === 'closed') return { word: g.why === 'starting' ? 'checking' : 'stopped', stopped: g.why !== 'starting', text: whyWords(g), acts: acts(closedActs(g)) }
  if (g.way === 'proxy') return { word: 'proxy', icon: 'proxy', stopped: false, text: `Torrents and plugin requests go through the proxy${g.proxy ? ' at ' + g.proxy.host : ''}. ${checkWords(g.proxy || { check: 'never', checkedAgo: null })}${unreached(g) && ' ' + unreached(g)}`, acts: acts(unreached(g) && g.can.proxy ? [act('proxy', GATE_TEXT.other), act('off', GATE_TEXT.off)] : []) }
  if (g.way === 'vpn') return { word: 'VPN', icon: 'vpn', stopped: false, text: `Torrents connect only through ${vpnName(g)}. Mote cannot check what the VPN does with them.${heldWords(g) && ' ' + heldWords(g)}${g.noNames ? ' ' + noNames(vpnName(g)) : ''}${g.hold && !g.hold.v6 ? ' ' + GATE_TEXT.noV6 : ''}`, acts: [] }
  return g.likely ? { word: 'VPN, probably', icon: 'likely', stopped: false, text: 'This computer seems to send through a VPN. Mote does not hold to it.', acts: acts(g.can.vpn ? [act('vpn', GATE_TEXT.holdTo)] : []) } : null
}


/** What the people and networks at the other end see of this computer's address: one short line wherever that is said. */
export const SEEN_TEXT = {
  vpn: name => `Protected by ${name}: they see its address, not yours.`,
  proxy: 'Through your proxy: they see its address, not yours.',
  found: 'Your proxy was found by a plugin. Networks go only through a proxy you set yourself, or without one.',
  likely: 'This computer seems to use a VPN, but Mote does not hold to it. If it drops, they see your address.',
  direct: 'No VPN or proxy: they see your address.'
}
/**
 * -> { text, icon: 'vpn' | 'likely' | 'proxy' | '', hold }. icon as markOf has it; hold: "hold to it" can be pressed and takes
 * the one connection at once. "Protected" only where the bridge says that this goes through a VPN it holds to.
 */
export function othersSee (g) {
  const line = (text, icon = '', hold = false) => ({ text, icon, hold })
  if (!g || g.silent) return line(GATE_TEXT.notKnown)
  if (g.way === 'closed') return line(markOf(g).text)
  if (g.way === 'vpn') return line(SEEN_TEXT.vpn(vpnName(g)), 'vpn')
  if (g.way === 'proxy') return g.proxy?.by?.startsWith('plugin:') ? line(SEEN_TEXT.found, 'proxy') : line(SEEN_TEXT.proxy, 'proxy')
  return g.likely ? line(SEEN_TEXT.likely, 'likely', holdPress(g)?.act === 'vpn') : line(SEEN_TEXT.direct)
}

/**
 * The group in the settings, or null when there is nothing to show. rows: { k, label, text, on (a switch) or absent, locked, acts }.
 * Where the page may not change anything the rows say how it stands and have no buttons.
 */
function stopWords (g) {
  if (!g.stop) return g.saved === false ? (g.way === 'closed' ? `${GATE_TEXT.lastNotSaved} ${GATE_TEXT.stopSays}` : GATE_TEXT.goOnce) : g.saved ? GATE_TEXT.stopSaysLasting : GATE_TEXT.stopSays
  return g.saved ? GATE_TEXT.stoppedLasting : g.saved === false ? GATE_TEXT.stoppedOnce : GATE_TEXT.stopped
}
/**
 * What a press on the switch, or on "hold to it", does: { act: 'off' }, { act: 'vpn', id, name } when there is exactly one connection
 * it can mean, { act: 'set' } when the owner has to choose or to connect a VPN first, or null: nothing can be done here.
 */
export function holdPress (g) {
  if (!g?.editable || g.silent || g.brief || viaProxy(g)) return null
  if (held(g)) return { act: 'off' }
  if (!g.can.vpn) return null
  const all = usable(g)
  return all.length === 1 && all[0].kind === 'tunnel' ? { act: 'vpn', id: all[0].id, name: all[0].name } : { act: 'set' }
}
/** The same once the bridge was asked again. shown: what the press was to do by what the page said then: another connection than the one it named is never taken. */
export const holdAfter = (shown, now) => now?.act === 'vpn' && shown?.act === 'vpn' && shown.name !== now.name ? { act: 'set' } : now?.act === 'off' ? null : now
/** Is this keydown only Enter or Space still held down? Then it presses nothing: what it would hit is not what was meant. */
export const heldKey = ev => ev.repeat === true && ['Enter', ' '].includes(ev.key)
/** Does this press have to wait? busy: how many changes are under way, stopping: one of them is a stop. A stop waits for nothing but itself: the bridge takes changes in the order they come. */
export const mustWait = (kind, { busy = 0, stopping = false } = {}) => kind === 'stop' ? stopping : busy > 0
/** Is this click the second of a double one? The first has been taken; the button may have changed since. */
export const secondClick = ev => ev?.detail > 1
/** The connections to choose from, or null where nothing can be chosen (any more). -> { list: [{ id, name, text, can }], text } */
export function choiceOf (g) {
  if (!g?.editable || g.silent || g.brief || viaProxy(g) || !g.can.vpn) return null
  const list = (g.offer || []).map(o => ({ id: o.id, name: o.name, can: o.usable, text: o.usable ? offerWords(o.kind) : GATE_TEXT.noV4 }))
  return { list, text: list.length ? GATE_TEXT.chooseSays : g.offer ? GATE_TEXT.noOffer : '' }
}
export function gateModel (g) {
  if (!g || g.brief) return null
  if (g.silent) return { rows: g.can.stop ? [{ k: 'stop', label: GATE_TEXT.stop, text: GATE_TEXT.notKnown, locked: true, acts: [] }] : [], note: '' }
  const rows = []
  const row = (k, label, text, more = {}) => rows.push({ k, label, text: Array.isArray(text) ? text.filter(Boolean).join(' ') : text, locked: !g.editable, ...more, acts: g.editable ? (more.acts || []).filter(Boolean) : [] })
  const toVpn = !!g.hold || g.way === 'vpn'; const turned = g.why === 'vpn-turned' && g.can.stop && act('useAgain', GATE_TEXT.useAgain)
  if (g.why === 'choose') row('choose', GATE_TEXT.howHead, whyWords(g), { acts: [act('choose', GATE_TEXT.chooseHow)] })
  if (g.can.vpn) {
    const on = held(g) && !viaProxy(g); const press = holdPress(g)
    const text = viaProxy(g) ? GATE_TEXT.holdProxy
      : toVpn ? [g.way === 'closed' && g.why !== 'stopped' ? whyWords(g) : `Torrents connect only through ${vpnName(g)}. When it is off, they stop.`, heldWords(g), g.noNames && noNames(vpnName(g)), g.hold && !g.hold.v6 && GATE_TEXT.noV6, offWords(g)]
        : on ? [whyWords(g), offWords(g)]
          : [g.why === 'choose' ? '' : GATE_TEXT.holdOff, press?.act === 'vpn' ? `Turned on, they connect only through ${press.name}, and stop when it is off.` : g.offer && !usable(g).length && (g.offer.length ? GATE_TEXT.noV4 : GATE_TEXT.holdFirst)]
    row('hold', GATE_TEXT.hold, text, { on, locked: !press, acts: [turned, toVpn && !viaProxy(g) && (turned || usable(g).length > 1) && act('set', GATE_TEXT.other)] })
  } else if (g.can.android) row('android', GATE_TEXT.hold, GATE_TEXT.android, { locked: true })
  if (g.can.proxy) {
    const trying = g.trying && (g.calledOff ? GATE_TEXT.calledOff : GATE_TEXT.proxyStill)
    const via = viaProxy(g); const now = g.why?.startsWith('proxy-') || ['starting', 'other'].includes(g.why) ? whyWords(g) : g.proxy ? checkWords(g.proxy) : ''
    row('proxy', GATE_TEXT.proxy, via ? [trying, g.proxy ? `${g.proxy.host}, port ${g.proxy.port}.` : 'A proxy is in use.', now, (g.way === 'proxy' || g.why === 'starting') && reachWords(g.proxy), offWords(g), g.proxy?.auth && GATE_TEXT.proxyForget] : toVpn ? GATE_TEXT.proxyHold : [trying, GATE_TEXT.proxyNone],
      { acts: via ? [mayCheck(g) && act('check', GATE_TEXT.check), !g.trying && act('proxy', GATE_TEXT.other), act('off', GATE_TEXT.off)] : toVpn ? [] : [g.trying ? !g.calledOff && act('off', GATE_TEXT.callOff) : act('proxy', GATE_TEXT.proxySet)] })
  }
  if (g.can.stop) row('stop', GATE_TEXT.stop, stopWords(g), { acts: g.stop ? [act('go', GATE_TEXT.go)] : [g.saved === false && g.way !== 'closed' && act('saveGo', GATE_TEXT.saveAgain), act('stop', GATE_TEXT.stop)] })
  if (held(g) && !(viaProxy(g) ? g.can.proxy : g.can.vpn)) row('without', GATE_TEXT.without, offWords(g), { acts: [turned, act('off', GATE_TEXT.without)] }) // where the bridge can no longer keep it: there is always a way out
  return rows.length ? { rows, note: g.editable ? '' : GATE_TEXT.elsewhere } : null
}

/** Why nothing is fetched while the gate is closed, in one word and a sentence, own: the owner stopped it, known: false while the bridge does not answer. -> { word, text, own, known } or null. */
export const closedNow = g => g?.way !== 'closed' ? null : g.silent ? { word: 'not known', text: GATE_TEXT.notKnown, own: false, known: false } : { word: g.why === 'starting' ? 'checking' : g.why === 'choose' ? 'waiting' : 'stopped', text: whyWords(g), own: g.why === 'stopped', known: true }

/* ---- PUT /gate: the bodies, and what is said when it did not work ---- */

const CODES = new Map([['not-this-computer', 'elsewhere'], ['not-here', 'notHere'], ['not-yet', 'notYet'], ['unreadable', 'unreadable'], ['not-saved', 'notSaved'], ['pairing', 'pairing'],
  ['ipv6-only', 'noV4'], ['not-offered', 'notOffered'], ['vpn-off', 'vpnOff'], ['vpn-twice', 'twice'], ['hold-and-proxy', 'either'], ['no-proxy', 'noProxy'], ['overtaken', 'overtaken'], ['busy', 'busy'], ['bad-body', 'badBody']])
const NO_ANSWER = new Map([['no-name', 'This name has no address.'], ['not-allowed', 'Mote does not connect to this address.'], ['not-socks5', 'What answers there is no SOCKS5 proxy.'], ['no', 'Nothing answers there.']])
const NO_LOGIN = new Map([['refused', 'The proxy did not take this login.'], ['needed', 'The proxy wants a login.'], ['maybe', 'The proxy closed the connection. It may not take this login.']])
/**
 * What came of trying a proxy out. t: { answers, login, check }, each a word of the bridge's own set; the sentence it sends is not used.
 * One that passed was only not caught: a proxy that knows the check can let just that through. -> { ok: may it be used?, text }
 */
export function triedWords (t) {
  const no = text => ({ ok: false, text: text || 'The proxy could not be tried.' })
  if (!isObj(t)) return no()
  if (t.answers !== 'yes') return no(NO_ANSWER.get(t.answers))
  if (t.login !== 'ok') return no(NO_LOGIN.get(t.login))
  if (t.check === 'failed') return no('Https connections through this proxy did not reach the real sites. The proxy, or a network or program on the way, opens them.')
  if (t.check === 'one-failed') return no('The check of this proxy failed at one site.')
  if (!['pass', 'unknown'].includes(t.check)) return no()
  return { ok: true, text: [t.check === 'pass' ? GATE_TEXT.proxyFine : GATE_TEXT.proxyUnchecked, reachWords(t)].filter(Boolean).join(' ') }
}
export const codeWords = code => CODES.has(code) ? GATE_TEXT[CODES.get(code)] : 'The bridge gave no answer about the proxy.'
/**
 * Does the gate g say that it was done? kind, more: as in askBody ('vpn' with the name of what was chosen).
 */
export const wasDone = (kind, g, { name, host, port, user, by = 'owner' } = {}) => !!g && (({
  stop: () => g.stop,
  go: () => !g.stop && g.why !== 'vpn-turned', // it also lets the VPN be used again
  off: () => !held(g) && g.why !== 'choose', // nothing is held while the choice is open: it must be gone too
  hint: () => !g.hint,
  never: () => g.remind?.never === true,
  again: () => g.remind?.never === false,
  check: () => !!g.proxy,
  vpn: () => !!g.hold && g.hold.name === nameOf(name),
  proxy: () => !!g.proxy && g.proxy.host.toLowerCase() === String(host).trim().toLowerCase() && g.proxy.port === +port && g.proxy.auth === !!user && (by === 'owner' || g.proxy.by === by)
})[kind]?.() ?? false)
const SETS = ['vpn', 'proxy', 'check'] // the gate may have looked the same before: only one with another number says that it was done
/**
 * kind: as in askBody. code: the word of the bridge's error, gate: the gate as it was read
 * afterwards, or null; was: the one before; more: as in wasDone; tried: what the bridge says of a proxy it did not take. -> { text ('' when it was done after all), unsaved: stopped, and perhaps only for this run }
 */
export function askFailed (kind, { code = '', gate = null, was = null, more, tried } = {}) {
  const said = (text, unsaved = false) => ({ text, unsaved })
  if (kind === 'stop' && code === 'not-saved' && gate?.stop) return said(GATE_TEXT.stoppedOnce, true)
  if (SETS.includes(kind) ? !code && gate?.rev !== was?.rev && wasDone(kind, gate, more) : wasDone(kind, gate)) return said('')
  if (code === 'not-stored') return said(`${triedWords(tried).text} ${GATE_TEXT.notUsed}`)
  if (kind === 'stop' && code === 'not-saved' && !gate) return said(GATE_TEXT.unsureStop) // stopped for this run, by all accounts, but nobody has seen it
  if (code === 'overtaken' && kind === 'proxy' && gate && !held(gate)) return said(GATE_TEXT.proxyOvertaken) // nothing took its place: it was turned off
  if (CODES.has(code)) return said(GATE_TEXT[CODES.get(code)])
  if (kind === 'proxy') return said(GATE_TEXT.unsureProxy)
  if (gate) return said(kind === 'stop' ? GATE_TEXT.notStopped : GATE_TEXT.notDone)
  return said(kind === 'stop' ? GATE_TEXT.unsureStop : GATE_TEXT.unsure)
}

const idOk = v => typeof v === 'string' && /^[a-z][0-9]{1,4}$/.test(v)
const bytes = s => new TextEncoder().encode(s).length
const MAX_BODY = 1024
const LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/i // as the bridge's `host_ok`: no underscore
/** An IPv4 address in its usual form, or a name; no scheme, path, login or port, and no number that some programs read as an address. */
export function proxyHostOk (host) {
  if (typeof host !== 'string' || host.length > 253) return false
  const parts = host.split('.')
  if (parts.length === 4 && parts.every(p => /^(0|[1-9]\d{0,2})$/.test(p) && +p <= 255)) return true
  return parts.every(p => LABEL.test(p)) && !/^(\d+|0x[0-9a-f]*)$/i.test(parts.at(-1))
}
const loginOk = s => bytes(s) <= 255 && !/\p{Cc}/u.test(s)
/**
 * What the page sends. kind: 'stop', 'go', 'off', 'hint', 'never' and 'again' (the reminder), 'check' (the proxy again), 'vpn' ({ id }: one the bridge offered) or 'proxy' ({ host, port, user, pass }; by: 'plugin:<id>' when a plugin suggested it).
 * -> { body } or { error }: words for the person who typed it. Neither the error nor anything else repeats a login.
 */
export function askBody (kind, { id, host, port, user = '', pass = '', by = 'owner' } = {}) {
  if (kind === 'stop') return { body: { stop: true } }
  if (kind === 'go') return { body: { stop: false } }
  if (kind === 'off') return { body: { off: true } }
  if (kind === 'check') return { body: { again: true } }
  if (kind === 'hint') return { body: { hint: false } }
  if (kind === 'never' || kind === 'again') return { body: { hint: kind } } // of the reminder
  if (kind === 'vpn') return idOk(id) ? { body: { vpn: { id } } } : { error: 'Choose the connection again.' }
  if (kind !== 'proxy') return { error: 'Mote does not know this request.' }
  const at = String(host ?? '').trim()
  if (!proxyHostOk(at)) return { error: 'Enter the proxy’s name or IPv4 address alone, without https:// or a port.' }
  const n = /^\d{1,5}$/.test(String(port ?? '').trim()) ? +port : 0
  if (!portOk(n)) return { error: 'The port is a number from 1 to 65535.' }
  if (typeof user !== 'string' || typeof pass !== 'string' || !loginOk(user) || !loginOk(pass)) return { error: 'The name or password is too long, or holds a character that cannot be sent.' }
  if (!user !== !pass) return { error: 'A login has both a name and a password.' }
  const body = { proxy: { host: at, port: n, ...(user && { user, pass }) }, by }
  return bytes(JSON.stringify(body)) > MAX_BODY ? { error: 'The name or password is too long, or holds a character that cannot be sent.' } : { body }
}

/** What is said beside it of a proxy that is used from now on, when it leads to no tracker; ''. */
export const doneBut = (kind, g) => kind === 'proxy' ? reachWords(g?.proxy) : ''
/** What is said when a change came about. g: the gate from then on. */
export const gateDone = (kind, g) => kind === 'stop' ? GATE_TEXT.nowStopped : kind === 'check' || (kind === 'proxy' && g?.why === 'proxy-tampered') ? GATE_TEXT.checking : kind === 'go' && g?.saved === false && g.way !== 'closed' ? GATE_TEXT.goOnce : whyWords(g) || (g?.way === 'vpn' ? `${GATE_TEXT.nowHeld} ${vpnName(g)}.` : kind === 'off' ? GATE_TEXT.holdOff : GATE_TEXT.nowOn)

/** What was said of a change that failed counts only for the gate it was said of. said: { text, of: gateKey then }. */
export const gateKey = g => g ? [g.way, g.why, g.stop, g.rev].join() : ''
export const stillSaid = (said, g) => said?.text && said.of === gateKey(g) ? said.text : ''
