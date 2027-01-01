// What this Mote is for: the use cases, how each one stands, and what turning one on or off sends. Pure: the page gathers
// the answers and draws the rows.
//
// A use case is never stored as "on". Its state is worked out from the bridge's own answers, so a switch changed by hand
// under network shows here with its name. Stored is only what the owner ticked (PREF), which tells "waits for a device" from "off".
//
// facts, all as the page already holds them (nothing here asks for more):
//   info      GET /bridge, or null
//   share     GET /share (or shareUnread() of it), or null
//   nearby    checkNearby(GET /nearby), or null
//   remotes   the entries of GET /remotes
//   states    Map id -> statusOf(), how each one's list was last answered
//   listings  Map id -> checkListing()
//   pads      the remotes of this browser (checkHost().pads)
//   live      Set of the ids of the remotes connected now
//   wishes    the ticked keys (readWishes().on)
//   now       Unix seconds
//   proxy     the page offers a proxy with this bridge (gateRow; the guide only)
//   gate      what the bridge says of its hold on torrents (gate.js shownGate), or null. It also says whether this page is on
//             the bridge's own computer (editable)
//   lost      the last read failed: what is above was true once (the tab only)
import { plural } from './format.js'
import { fmtDec, motesAvailable, motesWhy, settingFields } from './bridgeinfo.js'
import { ago, cleanName, isTailscale, shareChange, shareState } from './remotes.js'
import { GATE_TEXT, markOf, offWords, whyWords } from './gate.js'
import { onStep, thisMote } from './otherstep.js'
import { TEXT as WANT_TEXT, UNDER, wayOf } from './wants.js'

export const PREF = 'uses' // library pref: this browser's, never synced or exported

/**
 * settings: the switches of `settingFields()` it sets. holds: what it needs to stay on; turned off with it unless another
 * ticked use case holds it too. with: ticking it ticks these. derived: never stored, its tick is what the bridge says.
 */
export const USES = [
  { key: 'base', name: 'Play on this computer', does: 'Mote plays on this computer.', opens: '', settings: [], holds: [], with: [], fixed: true },
  {
    key: 'motes',
    name: 'My Motes share with each other',
    does: 'Each of your Motes shows what the others have, and plays what another has already downloaded.',
    opens: 'Only Motes you connected can read this one’s list and fetch what it has downloaded. Private torrents are never lent.',
    settings: ['fromMotes', 'discover'],
    holds: ['share', 'fromMotes'],
    with: []
  },
  {
    key: 'away',
    name: 'Reach this Mote when I’m away from home',
    does: 'The same sharing, from another network. It needs Tailscale on both devices.',
    opens: 'Mote never opens this computer to the internet. Away from home it works only with Tailscale.',
    settings: ['fromMotes', 'discover'],
    holds: ['share', 'fromMotes'],
    with: ['motes']
  },
  {
    key: 'remote',
    name: 'Use my phone as the remote',
    does: 'Move around, play, pause and search from the sofa. The phone needs no app.',
    opens: 'This computer tells devices on your own networks which address they have there.',
    settings: ['meet'],
    holds: ['meet'],
    with: []
  },
  {
    key: 'address',
    name: 'Keep my address from strangers',
    does: 'Torrents go through your VPN or a proxy, or not at all.',
    opens: 'Ticking it asks for your VPN or a proxy. With a proxy fewer torrents start, and its owner can see what passes.',
    settings: [],
    holds: [],
    with: [],
    derived: true
  },
  {
    key: 'fetch',
    name: 'Let my other Motes download on this computer',
    does: 'Pick something on another of your Motes, and this computer downloads it.',
    opens: 'You allow it for each device. What it picks starts here at once, under this computer’s address.',
    settings: ['fromMotes', 'discover'],
    holds: ['share'],
    with: ['motes']
  },
  {
    key: 'tv',
    name: 'Play on a TV or speaker at home',
    does: 'Send a film or a song to a device on your home network. It needs a plugin for it.',
    opens: 'Any device on your network that has this Mote’s link can then use the bridge. It needs a restart of the bridge.',
    settings: ['discover', 'lan'],
    holds: ['lan'],
    with: []
  }
]
const useOf = key => USES.find(u => u.key === key) ?? null

export const LABEL = { off: 'off', waits: 'waits for a device', checking: 'checking…', works: 'works', missing: 'one thing is missing' }

/* ---- what the owner ticked ---- */

const WISHES = USES.filter(u => !u.fixed && !u.derived).map(u => u.key)
const VERSION = '1'
/**
 * The stored pref -> { asked, on }: was the owner ever asked, and the ticked keys. A browser from before this, a value
 * that is none and one of a newer form all read as never asked; a key this page does not know is left out.
 */
export function readWishes (v) {
  const [version, ...keys] = typeof v === 'string' ? v.split(' ') : []
  return version === VERSION ? { asked: true, on: WISHES.filter(k => keys.includes(k)) } : { asked: false, on: [] }
}
/** The ticked keys -> the pref's value: a short text, since prefs hold nothing else. */
export const writeWishes = on => [VERSION, ...WISHES.filter(k => on.includes(k))].join(' ')

/* ---- reading the facts ---- */

const labels = new Map(settingFields().map(f => [f.key, f.label]))
const quoted = s => `“${s}”`
const word = key => key === 'share' ? 'sharing' : quoted(labels.get(key))
const has = (o, k) => o != null && typeof o === 'object' && Object.hasOwn(o, k)
const knows = (f, key) => has(f.info?.settings, key) && typeof f.info.settings[key] === 'boolean'
const set = (f, key) => f.info?.settings?.[key] === true
const locked = (f, key) => Array.isArray(f.info?.locked) && f.info.locked.includes(key)
const list = v => Array.isArray(v) ? v : []
const wished = (f, key) => list(f.wishes).includes(key)
const sharing = f => shareState(f.share) !== 'off'
const nameOf = x => cleanName(typeof x?.name === 'string' ? x.name : '') || 'a device without a name'
const remotesOf = f => list(f.remotes).filter(x => x !== null && typeof x === 'object')
const pairsOf = f => list(f.nearby?.pairs)
const padsOf = f => list(f.pads).filter(p => p.inst)
const since = (f, t) => ago(Math.max(0, f.now - t))
const over = ip => typeof ip === 'string' && isTailscale(ip)

/** Names in a sentence: "Laptop", "Laptop and Den", "Laptop, Den and 2 more". */
function names (xs) {
  const all = [...new Set(xs.map(nameOf))]
  const shown = all.length > 3 ? [...all.slice(0, 2), `${all.length - 2} more`] : all
  return shown.length > 1 ? `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}` : shown[0]
}
const verb = (xs, one, many) => new Set(xs.map(nameOf)).size === 1 ? one : many

const say = (state, words, more) => ({ state, label: LABEL[state], words, action: null, ...more })
const put = (path, body) => ({ method: 'PUT', path, body })
const shareOn = f => put('/share', { ...shareChange(true, f.share), link: false })

const AT_START = 'it was set when the bridge was started'
/** One switch is off: its name and the press that sets it back, or why it cannot be set here. */
const switchOff = (f, key, then) => say('missing', `${word(key)} is off${then}.${locked(f, key) ? ` It cannot be changed here: ${AT_START}.` : ''}`, {
  setting: key,
  action: locked(f, key) ? null : { label: 'turn it on', requests: [put('/settings', { [key]: true })] }
})
/** Sharing is on and only that is in question: the press that ends it, asked about where somebody is cut off by it. */
const sharingOff = f => ({ label: 'turn sharing off', requests: [put('/share', shareChange(false, f.share))], ask: LOSES.share(f) ? { title: 'turn sharing off?', lines: ENDS.share(f).filter(Boolean), yes: 'turn it off' } : null })
const restart = { label: 'restart now', act: 'restart' }

// Has this bridge what the row is about? An older one that does not say gets no row, rather than a wrong one.
const motesRow = f => f.nearby?.lends === true && knows(f, 'fromMotes') && knows(f, 'discover') && motesAvailable(f.info) !== null && (f.share?.available === true || f.share?.unread === true)
const ROW = {
  base: () => true,
  motes: motesRow,
  away: f => motesRow(f) && (has(f.share, 'tailscale') || f.share.unread === true),
  remote: f => knows(f, 'meet') && has(f.info.meet, 'on'),
  address: f => !!f.gate && !f.gate.brief && (f.gate.can.vpn || f.gate.can.proxy),
  fetch: f => motesRow(f) && f.info.wants?.can === true,
  tv: f => knows(f, 'lan') && knows(f, 'discover')
}

/* ---- the states ---- */

const WAITS = {
  network: 'Sharing is on, but this computer is on no network now.',
  port: 'Sharing is on, but another program uses its port.',
  save: 'Sharing is on, but the bridge could not write its sharing file.'
}
const stateOf = (f, x) => f.states?.get?.(x.id) ?? 'asking'

/** Sharing is off or not started, though somebody is connected who could ask; else null. */
function shareShut (f, guests) {
  // nobody is connected: that sharing is off is as it should be
  if (guests && !sharing(f)) return say('missing', 'Sharing is off, so your other Motes get nothing from this one.', { setting: 'share', action: { label: 'turn it on', requests: [shareOn(f)] } })
  if (guests && shareState(f.share) === 'waiting') return say('missing', has(WAITS, f.share.waiting) ? WAITS[f.share.waiting] : 'Sharing is on, but has not started yet.')
  return null
}
/** What stands between a Mote and its devices, whatever way it reaches them; null when nothing does. guests: how many could ask. */
function sharingMissing (f, guests = pairsOf(f).length) {
  if (motesAvailable(f.info) === false) return say('missing', motesWhy(f.info.fromMotes.why))
  if (!set(f, 'fromMotes')) return switchOff(f, 'fromMotes', ', so this Mote only sees the others’ lists')
  const pairs = pairsOf(f)
  const shut = shareShut(f, guests)
  if (shut) return shut
  if (pairs.length && !pairs.some(p => p.stream)) {
    return say('missing', `“can play from here” is off for ${names(pairs)}: only this Mote’s list is seen.`, { setting: 'stream' })
  }
  if (!set(f, 'discover')) return switchOff(f, 'discover', ', so Motes at home do not find each other')
  return null
}

/** Not ticked. Sharing that is on for another ticked use case is said as that, never as this one. */
function motesUnasked (f) {
  const holder = holderOf(f, 'motes', 'share')
  if (holder && sharing(f)) return say('off', `Sharing stays on: ${quoted(holder.name)} needs it.`)
  const plays = pairsOf(f).filter(p => p.stream)
  if (plays.length && shareState(f.share) === 'on') return say('works', `${names(plays)} can play what this Mote has downloaded.`)
  return sharing(f) ? say('off', 'Sharing is on, but no Mote can play from this one now.', { setting: 'share', action: sharingOff(f) }) : say('off', 'No other Mote can see this one’s list.')
}

function motes (f) {
  if (f.share.unread) return say('checking', 'Reading how sharing stands.')
  if (!wished(f, 'motes')) return motesUnasked(f)
  const missing = sharingMissing(f)
  if (missing) return missing
  const pairs = pairsOf(f); const remotes = remotesOf(f)
  if (!pairs.length && !remotes.length) {
    const n = list(f.share.links).length
    return say('waits', !sharing(f)
      ? 'Sharing stays off until you connect the first device.'
      : 'Sharing is on, but no Mote is connected yet.' + (n ? ` Whoever has ${n === 1 ? 'your link' : `one of your ${n} links`} can see this Mote’s list.` : ''))
  }
  const online = remotes.filter(x => stateOf(f, x) === 'online')
  const givers = online.filter(x => f.listings?.get?.(x.id)?.relay === true)
  if (givers.length) {
    const bytes = f.info.fromMotes.bytes
    const came = Number.isSafeInteger(bytes) && bytes > 0 ? `${fmtDec(bytes)} came from your Motes since the bridge started.` : 'Nothing was played from there yet.'
    return say('works', `${names(givers)} ${verb(givers, 'answers', 'answer')}. ${came}`)
  }
  if (online.length) return say('missing', `${names(online)} ${verb(online, 'does', 'do')} not let this Mote play yet.`, { steps: letPlaySteps(f, online) })
  if (remotes.length) {
    const out = remotes.filter(x => ['revoked', 'gone'].includes(stateOf(f, x)))
    return out.length === remotes.length
      ? say('missing', `${names(out)} no longer ${verb(out, 'lets', 'let')} this Mote in. Connect again.`)
      : say('checking', `Looking for ${names(remotes.filter(x => !out.includes(x)))}.`)
  }
  const plays = pairs.filter(p => p.stream)
  const last = Math.max(...plays.map(p => p.used))
  return last > 0
    ? say('works', `${names(plays)} can play from this Mote and last asked ${since(f, last)}.`)
    : say('waits', `${names(plays)} can play from this Mote, but ${verb(plays, 'has', 'have')} not asked since the bridge started.`)
}

/** What lets this Mote play, on each of the others: a tick where this one is connected both ways, else a new code (two at most). */
function letPlaySteps (f, online) {
  const paired = online.filter(x => x.via === 'nearby')
  if (paired.length) {
    return paired.slice(0, 2).map(x => onStep(x.name, 'settings, this mote', ['tick ', thisMote(f.nearby.name), ` under “${useOf('motes').name}”`]))
  }
  return [onStep(online[0].name, 'devices, sharing', 'press “new link” and tick “can play from here”'), onStep('', '', 'open that code within 10 minutes', 'this computer')]
}

const LINKED = 'a Mote with your link' // whoever has a link gives no name
const linksOf = f => list(f.share?.links).map(l => ({ name: LINKED, used: l?.used, from: l?.from }))
// The bridge keeps the time and the address of the latest request only: one from home hides an earlier one over Tailscale.
const cameOver = xs => xs.filter(x => x.used > 0 && over(x.from))
const reachedOver = f => remotesOf(f).filter(x => over(x.reached) && stateOf(f, x) === 'online')
// A device may bear its address as its name. This row and its guide show none.
const hideAddresses = f => {
  const hide = x => /^\d+(\.\d+){3}(:\d+)?$/.test(nameOf(x)) ? { ...x, name: '' } : x
  return { ...f, remotes: remotesOf(f).map(hide), nearby: { ...f.nearby, pairs: pairsOf(f).map(hide) } }
}
/** Mote's own words for a device at the start of a sentence; a name stays as it is. */
const first = s => s.startsWith('a device without a name') || s.startsWith(LINKED) ? 'A' + s.slice(1) : s

function away (facts) {
  const f = hideAddresses(facts)
  if (f.share.unread) return say('checking', 'Reading how sharing stands.')
  const guests = [...pairsOf(f), ...linksOf(f)]
  // the proof is a request that came in over Tailscale: that this one reaches another there says nothing of the way back
  const asked = cameOver(guests)
  const proof = asked.length ? first(`${names(asked)} last asked over Tailscale ${since(f, Math.max(...asked.map(p => p.used)))}.`) : ''
  const here = typeof f.share.tailscale === 'string'
  const blocks = f.share.vpn === true ? ' A VPN seems to be on, and it can block Tailscale.' : ''
  if (!wished(f, 'away')) {
    return proof && here && sharing(f) ? say('works', proof + blocks) : say('off', 'Mote does not check whether this one can be reached from elsewhere.')
  }
  if (!here) return say('missing', `Tailscale is not connected on this computer.${blocks}`)
  const missing = sharingMissing(f, guests.length)
  if (missing) return missing
  if (proof) return say('works', proof + blocks)
  if (!guests.length && !remotesOf(f).length) return say('waits', 'Connect a device first. It needs Tailscale too.')
  const reached = reachedOver(f)
  return say('waits', (reached.length ? `This Mote reaches ${names(reached)} over Tailscale, but no connected Mote’s latest request came that way.` : 'No connected Mote’s latest request came over Tailscale.') + ' Mote says here when one does.' + blocks, { label: 'not known' })
}

const MEET_WAITS = { port: 'another program uses its port', network: 'this computer is on no network now' }
function remote (f) {
  const pads = padsOf(f)
  const live = pads.filter(p => f.live?.has?.(p.id))
  const seen = pads.filter(p => p.seen > 0).sort((a, b) => b.seen - a.seen)[0]
  // a pad's times are this browser's, in milliseconds
  const last = seen ? `${nameOf(seen)} was last here ${since(f, Math.floor(seen.seen / 1000))}.` : ''
  if (!wished(f, 'remote')) {
    if (live.length) return say('works', `${names(live)} ${verb(live, 'is', 'are')} connected.`)
    return say('off', last || 'No phone controls this Mote.')
  }
  if (!pads.length) return say('waits', set(f, 'meet') ? 'The meeting point is on, but no phone is paired in this browser.' : 'The meeting point stays off until you connect the first phone.', { label: 'waits for a phone' })
  if (!set(f, 'meet')) return switchOff(f, 'meet', ', so a phone may not find this computer')
  const why = f.info.meet?.waiting
  if (why) return say('missing', `${word('meet')} is on, but ${has(MEET_WAITS, why) ? MEET_WAITS[why] : 'has not started yet'}.`)
  if (live.length) return say('works', `${names(live)} ${verb(live, 'is', 'are')} connected.`)
  return say('checking', [`Looking for ${names(pads)}.`, last].filter(Boolean).join(' '))
}

// Is something set that keeps this computer's address back, whether it answers now or not?
const guarded = g => !!(g.hold || g.proxy || ['vpn', 'proxy'].includes(g.way) || (g.way === 'closed' && !['choose', 'stopped'].includes(g.why)))
/** Why it is closed, beside the label "stopped", which is then not said twice. */
const because = g => { const s = whyWords(g).replace(/^Stopped: /, ''); return s[0].toUpperCase() + s.slice(1) }
const DIRECT = 'Your own Motes still talk to each other directly.'
const STAY = ' They stay stopped until you press “go on”.'
const UNKNOWN = say('off', GATE_TEXT.notKnown, { label: 'not known' })
function address ({ gate: g }) {
  if (g.silent) return UNKNOWN
  if (g.trying) return say('checking', g.calledOff ? GATE_TEXT.calledOff : GATE_TEXT.proxyStill, !g.calledOff && g.editable && g.can.proxy ? { action: { label: GATE_TEXT.callOff, act: 'off' } } : {})
  // what the words name has its press here: go on, start again, choose
  const found = g.way === 'closed' ? markOf(g).acts.find(a => ['go', 'useAgain', 'restart', 'choose', 'check'].includes(a.id)) : null
  const fix = found ? { action: { label: found.label, act: found.id } } : {}
  if (!guarded(g)) return say('off', (whyWords(g) && whyWords(g) + (g.why === 'stopped' ? STAY : '')) || (g.likely ? markOf(g).text : GATE_TEXT.holdOff), fix)
  const recheck = g.proxy?.caught && g.editable && (g.way !== 'closed' || g.why === 'proxy-tampered') ? { action: { label: GATE_TEXT.check, act: 'check' } } : {}
  if (g.way !== 'closed') {
    const words = `${markOf(g).text} ${DIRECT}`
    if (g.way === 'vpn') return say('works', words)
    if (g.proxy?.caught) return say('missing', words, recheck)
    // no check ever passed: nothing is known of this proxy
    return !g.proxy || (g.proxy.check !== 'pass' && g.proxy.checkedAgo === null) ? say('checking', words, { label: 'not checked yet' }) : say('works', words)
  }
  return g.why === 'starting' ? say('checking', whyWords(g)) : say('missing', because(g) + (g.why === 'stopped' ? STAY : ''), { label: 'stopped', ...recheck, ...fix })
}

const mayFetch = f => pairsOf(f).filter(p => p.fetch)
const own = f => f.gate?.editable === true && !f.gate.silent
function fetch (f) {
  if (f.share.unread) return say('checking', 'Reading how sharing stands.')
  const may = mayFetch(f); const pairs = pairsOf(f)
  if (!may.length && !wished(f, 'fetch')) return say('off', 'No other Mote can download on this computer.')
  if (!pairs.length) return say('waits', 'No Mote is connected that could ask this one.')
  const shut = shareShut(f, pairs.length)
  if (shut) return shut
  const setting = 'may' // under devices, sharing: what each device may
  if (!may.length) {
    return say('missing', pairs.some(p => !p.isNew) ? `“${WANT_TEXT.box}” is off for ${names(pairs)}.` : `Say first that ${names(pairs)} ${verb(pairs, 'is', 'are')} yours.`, { setting })
  }
  if (f.gate?.silent) return { ...UNKNOWN, setting }
  const can = `${names(may)} can download on this computer`
  if (f.gate?.way === 'closed') {
    const found = markOf(f.gate).acts.find(a => ['go', 'useAgain', 'restart', 'choose', 'check'].includes(a.id))
    return say('missing', `${can}, but nothing starts now. ${because(f.gate)}`, { label: 'stopped', setting, ...(found && { action: { label: found.label, act: found.id } }) })
  }
  // on the bridge's own computer a tick in the row says it
  const asks = !own(f) && may.every(p => p.fetchAsk) ? ' Mote asks you each time.' : ''
  const last = Math.max(...may.map(p => p.used ?? 0))
  return last > 0
    ? say('works', `${can}, ${UNDER[wayOf(f.gate)]}.${asks} Last heard from ${since(f, last)}.`, { setting })
    : say('waits', `${can}, but ${verb(may, 'has', 'have')} not been heard from since the bridge started.`, { setting })
}

function tv (f) {
  const saved = set(f, 'lan'); const runs = f.info.lan?.on === true
  const off = { label: 'turn it off', requests: [put('/settings', { lan: false })] }
  if (!wished(f, 'tv') && !saved) return runs ? say('off', 'It is off once the bridge restarts.', { setting: 'lan', action: restart }) : say('off', 'Only this computer can use the bridge.')
  if (!wished(f, 'tv') && !runs) return say('off', 'It is on once the bridge restarts.', { setting: 'lan', action: restart, also: off })
  if (!wished(f, 'tv') && locked(f, 'lan')) return say('off', `${word('lan')} stays on: ${AT_START}.`)
  if (wished(f, 'tv') && !saved) return switchOff(f, 'lan', ', so no TV can fetch from this computer')
  if (wished(f, 'tv') && !set(f, 'discover')) return switchOff(f, 'discover', ', so no TV is found')
  if (!runs) return say('missing', 'The bridge has to restart first.', { action: restart })
  const n = f.info.renderers
  return Number.isSafeInteger(n) && n > 0
    ? say('works', `${plural(n, 'device')} found since the bridge started.`)
    : say('waits', 'No TV or speaker was found since the bridge started.')
}

const STATE = {
  base: f => f.info ? say('works', 'The bridge is connected.') : say('missing', 'The bridge does not answer.'),
  motes,
  away,
  remote,
  address,
  fetch,
  tv
}

/**
 * How a use case stands -> { state, label, words, action, setting?, also?, ...perDevice() }, or null: no row, this bridge does not have it.
 * state: 'off' | 'waits' | 'checking' | 'works' | 'missing'; label: its word; words: the proof, or the one thing;
 * action, also: a press of the owner, { label, requests, ask? } or { label, act } (gate.js), or null; setting: the switch
 * that the words name, which the row itself sets: no row leads to another tab.
 */
export function useState (key, facts) {
  const u = useOf(key)
  if (!u || !ROW[key](facts)) return null
  const s = STATE[key](facts)
  return { ...s, ...perDevice(key, facts, s) }
}

/**
 * The switches that stand for each device -> { ticks?, caption?, each?, mine? }. ticks: one each, { id, label, on, requests,
 * ask }; caption: what they are, left out where the words name it; each: “ask me each time” for all that may download;
 * mine: the devices not yet said to be the owner's, which get no tick before that.
 */
function perDevice (key, f, s) {
  const play = (key === 'motes' && !f.share.unread && sharing(f)) || (key === 'away' && s.setting === 'stream')
  const load = key === 'fetch' && !f.share.unread && own(f) && sharing(f) && (wished(f, 'fetch') || mayFetch(f).length > 0)
  if (!play && !load) return {}
  const field = play ? 'stream' : 'fetch'
  const known = pairsOf(f).filter(p => !p.isNew); const fresh = pairsOf(f).filter(p => p.isNew)
  const change = (p, body) => ({ ...put(`/nearby/pairs/${p.pid}`, body), name: nameOf(p) })
  const ticks = known.map(p => ({
    id: p.pid,
    label: nameOf(p),
    on: !!p[field],
    requests: [change(p, { [field]: !p[field] })],
    ask: load && p.fetch ? fetchEnds([p]) : null // what waits or runs for it ends at once
  }))
  const may = load ? mayFetch(f) : []
  const all = may.every(p => p.fetchAsk)
  return {
    ...(ticks.length && { ticks, caption: s.setting === (play ? 'stream' : 'may') && s.state === 'missing' && !known.some(p => p[field]) ? '' : play ? STREAM : WANT_TEXT.box }),
    ...(may.length && { each: { id: 'each', label: WANT_TEXT.each, on: all, requests: may.map(p => change(p, { fetchAsk: !all })) } }),
    ...(fresh.length && { mine: fresh.map(p => ({ pid: p.pid, name: nameOf(p) })) })
  }
}
const STREAM = 'can play from here'
const fetchEnds = may => ({ title: 'turn this off?', lines: [`${names(may)} can no longer download here. What waits or runs for ${verb(may, 'it', 'them')} ends at once.`, 'What has come stays until its room is needed.'], yes: 'turn it off' })

/* ---- turning one on or off ---- */

/** The first other ticked use case that needs `what` on, of those with a row here: another could not be unticked. */
function holderOf (f, key, what) {
  return USES.find(u => u.key !== key && wished(f, u.key) && ROW[u.key](f) && u.holds.includes(what)) ?? null
}

const isOn = (f, what) => what === 'share' ? sharing(f) : set(f, what)

/** What ends when something is turned off, in sentences. */
const ENDS = {
  share: f => {
    const n = list(f.share.links).length
    const pairs = pairsOf(f)
    return [
      pairs.length ? `${names(pairs)} can no longer see this Mote’s list or play from it, at once.` : 'No other Mote can see this one’s list any more.',
      n ? `${n === 1 ? 'The link you made for the list stops' : `The ${n} links you made for the list stop`} working too, until sharing is on again.` : '',
      pairs.length ? 'They stay connected: turn it on again and it works as before.' : ''
    ]
  },
  fromMotes: () => ['This Mote stops playing from your other Motes. Their lists still show here.'],
  // the switch is the bridge's, the phones are each browser's: one paired elsewhere is not known here
  meet: f => [padsOf(f).length ? 'Paired phones stay remotes, but may not find this computer on their own.' : 'A phone paired in another browser may not find this computer any more.'],
  lan: () => ['After a restart of the bridge only this computer can use it.']
}

/** Is somebody or something cut off by it? Only then is the owner asked. */
const LOSES = {
  share: f => pairsOf(f).length > 0 || list(f.share.links).length > 0,
  fromMotes: f => remotesOf(f).length > 0,
  meet: () => true,
  lan: () => false
}

function planOff (u, f) {
  const wishes = list(f.wishes).filter(k => k !== u.key)
  if (u.key === 'fetch') { // sharing stays as it is: only the permissions go
    const may = mayFetch(f)
    return {
      requests: may.map(p => ({ ...put(`/nearby/pairs/${p.pid}`, { fetch: false }), name: nameOf(p) })),
      ask: may.length ? { ...fetchEnds(may), lines: [quoted(u.name), ...fetchEnds(may).lines] } : null,
      keeps: [],
      wishes
    }
  }
  const on = u.holds.filter(w => isOn(f, w))
  const stays = on.map(w => [w, holderOf(f, u.key, w)]).filter(([, by]) => by)
  // what lets others in goes first: one that fails in between leaves less open, never more
  const ends = on.filter(w => !stays.some(([s]) => s === w) && !(w !== 'share' && locked(f, w)))
  const keeps = [...new Set(stays.map(([, by]) => by))].map(by => {
    const held = stays.filter(([, b]) => b === by).map(([w]) => word(w))
    const text = `${held.join(' and ')} ${held.length > 1 ? 'stay' : 'stays'} on: ${quoted(by.name)} needs ${held.length > 1 ? 'them' : 'it'}.`
    return text[0].toUpperCase() + text.slice(1)
  })
  if (on.includes('lan') && locked(f, 'lan')) keeps.push(`${word('lan')} stays on: ${AT_START}.`)
  return {
    requests: ends.map(w => w === 'share' ? put('/share', shareChange(false, f.share)) : put('/settings', { [w]: false })),
    ask: ends.some(w => LOSES[w](f)) ? { title: 'turn this off?', lines: [quoted(u.name), ...ends.flatMap(w => ENDS[w](f)).filter(Boolean), ...keeps], yes: 'turn it off' } : null,
    keeps,
    wishes
  }
}

function planOn (u, f) {
  const wishes = WISHES.filter(k => k === u.key || u.with.includes(k) || wished(f, k))
  // nothing opens before there is a device for it: until then connecting the first one does
  const due = u.settings.filter(k => !set(f, k) && !locked(f, k) && (k !== 'meet' || padsOf(f).length) && (k !== 'fromMotes' || motesAvailable(f.info)))
  const requests = due.length ? [put('/settings', Object.fromEntries(due.map(k => [k, true])))] : []
  // what lets others in goes last. Never a pair's own “can play from here”: which may play is asked for each
  if (u.holds.includes('share') && pairsOf(f).length && !sharing(f)) requests.push(shareOn(f))
  // with one device there is nothing to choose; of several the row asks for the first, and the rest stands under sharing
  const known = pairsOf(f).filter(p => !p.isNew)
  if (u.key === 'fetch' && known.length === 1 && !mayFetch(f).length) requests.push(put(`/nearby/pairs/${known[0].pid}`, { fetch: true }))
  // no question: the row says what it opens before it is ticked
  return { requests, ask: null, keeps: [], wishes }
}

/**
 * What ticking (on) or unticking a use case comes to -> { requests, ask, keeps, wishes }, or null: it is no switch of this
 * list (`derived`: the page opens gate.js's own sheets), or this page may not change it, or this bridge does not have it, or how sharing stands is not read yet.
 * requests: { method, path, body }, one after the other, the next only once the last was answered well; paths follow the
 * bridge's token. ask: { title, lines, yes }, the confirm dialog, or null: only what cuts off a
 * connected device or a link is asked about. keeps: the sentences about what stays on, and why.
 * wishes: the ticked keys afterwards (writeWishes).
 */
export function plan (key, on, facts) {
  const u = useOf(key)
  if (!u || u.fixed || u.derived || !ROW[key](facts) || (key === 'fetch' && !own(facts)) || (u.holds.includes('share') && facts.share.unread)) return null
  return on ? planOn(u, facts) : planOff(u, facts)
}

/* ---- the tab "this mote" ---- */

const gives = r => r.path === '/share' ? r.body.on === true : r.path === '/settings' ? r.body.lan === true || r.body.meet === true : r.body.stream === true || r.body.fetch === true
/** What sharing on does beside the Motes: links are kept while it is off, and a bridge before 0.11 makes one where there is none. */
function linksOpen (f, requests) {
  if (!requests.some(r => r.path === '/share' && r.body.on)) return []
  const n = list(f.share?.links).length
  if (n) return [n === 1 ? 'The link you made for the list works again too.' : `The ${n} links you made for the list work again too.`]
  return f.nearby?.timed === true ? [] : ['This bridge also makes a link for the list by itself. You can revoke it under devices, sharing.']
}

/**
 * The ticked keys as the tab shows them. asked: readWishes().asked. An owner who was never asked sees ticked what works by
 * the switches set before; the first tick or untick then keeps those (they go into plan() as wishes).
 */
export function tickedOf (asked, facts) {
  // these two are seen in what the bridge says, wherever they were set
  const seen = [ROW.address(facts) && guarded(facts.gate) && 'address', ROW.fetch(facts) && mayFetch(facts).length > 0 && 'fetch']
  const wishes = list(facts.wishes).filter(k => WISHES.includes(k))
  if (asked) return USES.map(u => u.key).filter(k => wishes.includes(k) || seen.includes(k))
  const bare = { ...facts, wishes: [] }
  // the TV's switch may be on and wait for a restart, which is said as off
  return USES.map(u => u.key).filter(k => k !== 'base').filter(k => seen.includes(k) || useState(k, bare)?.state === 'works' || (k === 'tv' && ROW.tv(facts) && set(facts, 'lan')))
}

/**
 * The tab's rows -> { ready, rows: [{ key, name, does, opens, ticked, guide, locked, traffic, ...useState() }], fewer }.
 * locked: this page may not change it, only one on the bridge's own computer. traffic: the row opens "torrent traffic" in place.
 * guide: awayGuide() has something to say for this row.
 * ready: may a tick be changed; not while something is still being read, since a tick would then be made without knowing
 * what is on. After a read that failed (`lost`) no row says how it stands, and nothing can be pressed. fewer: this bridge does not have them all. What is not in this version is left out.
 */
export function tabModel (asked, facts) {
  const ticked = tickedOf(asked, facts)
  const rows = USES.map(u => ({ u, s: useState(u.key, facts) })).filter(r => r.s)
    .map(({ u, s }) => ({ guide: u.key === 'away' && ticked.includes('away') && (['missing', 'waits'].includes(s.state) || (s.state === 'works' && facts.share.vpn === true)), key: u.key, name: u.name, does: u.derived && !facts.gate.can.vpn ? 'Torrents go through a proxy, or not at all.' : u.does, locked: ['address', 'fetch'].includes(u.key) && !own(facts), traffic: (!!u.derived && !facts.gate.silent && (ticked.includes(u.key) || facts.gate.way === 'closed')) || (u.key === 'fetch' && s.label === 'stopped'), opens: opensOf(u, s, ticked.includes(u.key), asked, facts), fixed: !!u.fixed, ticked: ticked.includes(u.key), ...s }))
  if (facts.lost) {
    const rest = r => ({ ...r, opens: '', action: null, also: undefined, ticks: undefined, each: undefined, mine: undefined, setting: undefined, guide: false, traffic: false, ...(r.fixed ? say('missing', 'The bridge does not answer.') : { state: 'off', label: 'not known', words: '' }) })
    return { ready: false, rows: rows.map(rest), fewer: false }
  }
  return { ready: !facts.share?.unread, rows, fewer: USES.some(u => !ROW[u.key](facts) && !never(u.key, facts)) }
}

// A bridge that knows what the row is about and cannot do it here (Android): a newer one would not have it either.
const never = (key, f) => (key === 'address' && !!f.gate) || (key === 'fetch' && f.info?.wants?.can === false)

/** plan() for a press in the tab: with what an owner who was never asked has on already. */
export const press = (key, on, asked, facts) => plan(key, on, { ...facts, wishes: tickedOf(asked, facts).filter(k => WISHES.includes(k)) })

/** What stands in a row before the press that opens something: beside an empty tick, and beside a button that lets others in. */
function opensOf (u, state, ticked, asked, f) {
  if (['address', 'fetch'].includes(u.key) && !own(f)) return f.gate?.silent ? '' : GATE_TEXT.elsewhere
  if (u.key === 'address') return ticked ? offWords(f.gate) + (f.gate.proxy?.auth ? ' Mote then forgets the proxy’s login.' : '') : f.gate.can.vpn ? u.opens : 'Ticking it asks for a proxy. Fewer torrents start with one, and its owner can see what passes.'
  const requests = ticked ? [...state.action?.requests ?? [], ...(state.ticks ?? []).filter(t => !t.on).flatMap(t => t.requests)] : press(u.key, true, asked, f)?.requests ?? []
  // a restart that brings lan mode up opens this computer too
  const opening = requests.some(gives) || (u.key === 'tv' && state.action?.act === 'restart' && set(f, 'lan'))
  // one tick less, and what is picked no longer waits for the owner
  if (ticked && !opening && state.each?.on) return `Without “${WANT_TEXT.each}” a pick starts at once, ${UNDER[wayOf(f.gate)]}.`
  if (u.fixed || (ticked && !opening)) return ''
  const also = ticked ? [] : u.with.filter(k => !tickedOf(asked, f).includes(k)).map(k => `This also turns on ${quoted(useOf(k).name)}${u.key === 'away' ? ', at home too' : ''}.`)
  return [u.key === 'fetch' ? fetchOpens(f) : u.opens, ...also, ...linksOpen(f, requests)].join(' ')
}

function fetchOpens (f) {
  const known = pairsOf(f).filter(p => !p.isNew)
  return `${known.length === 1 ? `What ${nameOf(known[0])} picks` : 'You allow it for each device. What it picks'} starts here at once, ${UNDER[wayOf(f.gate)]}.`
}

/** One read at a time, shared by all who ask. fresh(): one that began after this call, for after a change. */
export function sharedRead (read) {
  let asking = null
  const share = () => (asking ||= read().finally(() => { asking = null }))
  return { share, fresh: async () => { await asking?.catch(() => {}); return share() } }
}

/** One line for each device: what it last asked over, and whether this Mote reaches it over Tailscale. */
function guestLines (f, pairs, links) {
  const reached = reachedOver(f); const joined = new Set()
  const named = (xs, x) => xs.filter(y => cleanName(y.name) && nameOf(y) === nameOf(x))
  const lines = pairs.map(p => {
    const came = cameOver([p]).length > 0
    // one that has this name alone on both sides is taken for the same device
    const [r, more] = named(reached, p)
    const both = !!r && !more && named(pairs, p).length === 1
    if (both) joined.add(r)
    const text = came ? `Last asked over Tailscale ${since(f, p.used)}.` : p.used > 0 ? 'Its latest request did not come over Tailscale.' : 'Has not asked since the bridge started.'
    return { where: first(nameOf(p)), text: text + (both && !came ? ' This Mote reaches it over Tailscale.' : ''), ok: came || null }
  })
  if (links.length) {
    const came = cameOver(links); const used = links.some(l => l.used > 0); const one = links.length === 1
    const last = came.length ? since(f, Math.max(...came.map(l => l.used))) : ''
    lines.push({
      where: one ? first(LINKED) : `Motes with your ${links.length} links`,
      text: came.length ? `${one ? 'Last' : 'One last'} asked over Tailscale ${last}.` : used ? (one ? 'Its latest request did not come over Tailscale.' : 'None of their latest requests came over Tailscale.') : `${one ? 'Has not' : 'None has'} asked since the bridge started.`,
      ok: came.length > 0 || null
    })
  }
  lines.push(...reached.filter(r => !joined.has(r)).map(r => ({ where: first(nameOf(r)), text: 'This Mote reaches it over Tailscale.', ok: null })))
  return pairs.length || links.length ? lines : [...lines, { where: 'Your other device', text: 'No Mote is connected that could ask this one.', ok: false }]
}

// Tailscale's own pages, looked at on 2026-12-28. What a step says of Tailscale is from there.
const TS = 'https://tailscale.com/docs/'
const TS_PAGES = {
  start: { text: 'Tailscale: getting started', href: TS + 'how-to/quickstart' },
  vpns: { text: 'Tailscale: beside other VPNs', href: TS + 'reference/faq/other-vpns' },
  unattended: { text: 'Tailscale: when nobody is signed in', href: TS + 'how-to/run-unattended' },
  expiry: { text: 'Tailscale: when a sign-in ends', href: TS + 'features/access-control/key-expiry' }
}

/**
 * What is there and what to do for "away from home" -> { title, lead, have: [{ where, text, ok }], parts: [{ key, title,
 * lines, steps, links }] }. ok: true, false, or null where this Mote cannot see it. Never an address, and nothing is asked
 * of anyone: it is all from what the bridge has said.
 */
export function awayGuide (facts) {
  const f = hideAddresses(facts)
  const here = typeof f.share?.tailscale === 'string'
  const vpn = f.share?.vpn === true
  const known = !f.lost && !!f.share && !f.share.unread
  const pairs = pairsOf(f); const links = linksOf(f)
  const missing = known ? sharingMissing(f, pairs.length + links.length) : null
  // the one other device, where only one is known
  const known1 = [...new Set([...pairs, ...remotesOf(f)].filter(x => cleanName(x.name)).map(x => x.name))]
  const other = known1.length === 1 ? known1[0] : ''
  const have = !known ? [{ where: 'This computer', text: 'The bridge does not answer, so Mote does not know how it stands.', ok: null }] : [
    { where: 'This computer', text: here ? 'It has a Tailscale address. Mote cannot see whether Tailscale works.' : 'Tailscale is not connected.', ok: here ? null : false },
    ...(vpn ? [{ where: 'This computer', text: 'A VPN seems to be on.', ok: null }] : []),
    { where: 'This computer', text: missing?.words ?? (sharing(f) ? 'Sharing is on.' : 'Sharing is off.'), ok: !missing && sharing(f) },
    ...guestLines(f, pairs, links)
  ]
  const blocked = {
    key: 'vpn',
    title: vpn ? 'the VPN on this computer' : 'if one of them uses a VPN',
    lines: [
      'A VPN can block Tailscale. On one Windows computer Tailscale could not be reached as soon as the VPN was on, also with split tunneling (a setting that lets chosen programs or addresses go around it) set. Tailscale says that in most cases the two do not work together without a workaround, and that iOS and Android run only one VPN at a time.',
      'These can help. None of them is sure to.'
    ],
    steps: [
      'Turn the VPN off while you use Tailscale, on the computer or phone that has it. On one Windows computer this helped. Sites and torrent peers then see your connection’s own address.',
      'If the VPN has split tunneling, let Tailscale’s programs and its addresses go past the VPN, then connect Tailscale again. Tailscale’s page names the addresses. On one Windows computer this was not enough.',
      ...(f.proxy ? ['Use a proxy in Mote instead of the VPN: only torrents and plugin requests go through it, so Tailscale is left alone. We have not tried the two together.'] : [])
    ],
    links: [TS_PAGES.vpns]
  }
  const rest = [
    {
      key: 'tailscale',
      title: 'Tailscale on both devices',
      lines: ['Mote opens nothing to the internet. Tailscale is a program of its own that joins your devices into one private network.'],
      steps: [
        onStep('', '', 'install Tailscale and sign in', 'this computer'),
        onStep(other, '', 'install Tailscale and sign in with the same account', 'your other device'),
        'Look that both show as connected in Tailscale.'
      ],
      links: [TS_PAGES.start]
    },
    {
      key: 'on',
      title: 'keep this computer reachable',
      lines: [],
      steps: ['Leave it on and awake, with the bridge running.', 'On Windows, Tailscale disconnects when you sign out, unless “Run unattended” is on in its menu.', 'A sign-in to Tailscale ends after a time, 180 days by default. Then sign in again.'],
      links: [TS_PAGES.unattended, TS_PAGES.expiry]
    }
  ]
  return {
    title: 'away from home',
    lead: known && here && !missing && sharing(f) && cameOver([...pairs, ...links]).length ? 'It has worked since the bridge started.' : 'Mote cannot try this from inside your home, and asks no service outside to.',
    have,
    parts: [...(vpn ? [blocked, ...rest] : [...rest, blocked]), {
      key: 'try',
      title: 'try it',
      lines: ['Opening the list once tells your other device this computer’s Tailscale address.'],
      steps: [
        onStep(other, 'at home, with Tailscale on', 'open this Mote’s list once (connect first)', 'your other device'),
        onStep(other, '', 'join another network (a phone: turn Wi-Fi off)', 'your other device'),
        onStep(other, '', 'open this Mote’s list again: if it opens, it works', 'your other device')
      ],
      links: []
    }]
  }
}

/**
 * The connected Motes and remotes in one list -> [{ k, name, kind, dot, text, pid, rid, pad }].
 * A Mote that this one lets in (pid) and one whose list this one reads (rid) are one row when one code made both (`pair`, bridge 0.11), or when one address and one name fit
 * exactly one of each: that is a guess for the eye only, and removing the row says both.
 */
export function devices (f) {
  const remotes = remotesOf(f)
  const addrs = x => [x.ip, x.from, x.reached, ...list(x.addrs), typeof x.addr === 'string' ? x.addr.split(':')[0] : null].filter(Boolean)
  const same = (p, r) => nameOf(p) === nameOf(r) && addrs(p).some(a => addrs(r).includes(a))
  const taken = new Set()
  const rows = pairsOf(f).map(p => {
    const made = remotes.find(r => r.pair === p.pid && !taken.has(r.id))
    const fits = remotes.filter(r => !r.pair && same(p, r))
    const r = made ?? (fits.length === 1 && pairsOf(f).filter(q => same(q, fits[0])).length === 1 ? fits[0] : null)
    if (r) taken.add(r.id)
    return moteRow(f, p, r)
  })
  rows.push(...remotes.filter(r => !taken.has(r.id)).map(r => moteRow(f, null, r)))
  for (const p of padsOf(f)) {
    const live = !!f.live?.has?.(p.id)
    rows.push({ k: 'pad:' + p.id, name: nameOf(p), kind: 'remote', dot: live ? 'live' : '', text: 'remote · ' + (live ? 'connected' : p.seen > 0 ? `last here ${since(f, Math.floor(p.seen / 1000))}` : 'not here yet'), pid: null, rid: null, pad: p.id })
  }
  return f.lost ? rows.map(d => ({ ...d, dot: '', text: d.kind })) : rows
}
function moteRow (f, p, r) {
  const state = r && stateOf(f, r)
  const online = state === 'online'
  const takes = online && f.listings?.get?.(r.id)?.relay === true // it lets this one play
  const gives = !!p?.stream && sharing(f)
  const out = p && !sharing(f) ? 'sharing is off here' : gives ? 'plays from this one' : p ? 'sees this one’s list' : ''
  const words = gives && takes ? ['shares both ways'] : [out, r && (takes ? 'this one plays from it' : 'this one sees its list')]
  if (p?.isNew) words.push('new')
  if (r && !online) words.push({ asking: 'looking for it', offline: 'not reached now', revoked: 'lets this one in no more', gone: 'lets this one in no more' }[state] ?? 'no list from it now')
  else if (!r && p.used > 0) words.push(`last asked ${since(f, p.used)}`)
  return { k: 'mote:' + (p?.pid ?? r.id), name: nameOf(p ?? r), kind: 'Mote', dot: online || (!r && gives && p.used > 0) ? 'live' : state === 'asking' ? 'wait' : '', text: ['Mote', ...words].filter(Boolean).join(' · '), pid: p?.pid ?? null, rid: r?.id ?? null, pad: null }
}

/** What removing a device ends -> { title, lines }. */
export function removal (d) {
  if (d.pad) return { title: `remove ${d.name}?`, lines: ['It loses control at once. It can be paired again.'] }
  return {
    title: `remove ${d.name}?`,
    lines: [d.pid && 'It can no longer see this Mote’s list or play from it, at once.', d.rid && 'This Mote forgets it. Things you opened from it stay in your library.'].filter(Boolean)
  }
}

/* ---- the first run, and those who have Mote already ---- */

export const LINE_PREF = 'usesline' // library pref: the line on home was answered

export const FIRST = ['motes', 'remote'] // ticked when the first run opens; away from home is the owner's to add

/**
 * What home shows about this -> 'screen' (the first run) | 'line' | 'wait' (still being read) | null.
 * f: the facts, null while they are read, or { unread: true }. paired: this page made this browser's first pairing just now.
 * empty: nothing in the library. kept: the bridge keeps library documents. The screen is for a Mote on which nothing was
 * ever set up; whatever could not be read counts as set up. `fromMotes` tells nothing: from 0.12 on a new Mote has it on.
 */
export function greet ({ bridge, asked, seen, lan, app, paired, empty, kept, facts: f }) {
  if (!bridge || asked || lan) return null
  if (paired && !app && empty) {
    if (!f) return 'wait'
    if (!kept && untouched(f)) return 'screen'
  }
  return seen ? null : 'line'
}
function untouched (f) {
  return f.info?.torrents?.known === 0 && ['meet', 'lan'].every(k => f.info.settings?.[k] === false) &&
    f.share?.available === true && !sharing(f) && Array.isArray(f.share.links) && !f.share.links.length &&
    Array.isArray(f.nearby?.pairs) && !f.nearby.pairs.length && Array.isArray(f.remotes) && !f.remotes.length && !list(f.pads).length
}

/** The first run's ticks after a press on one -> the ticked keys: what it needs goes on with it, what needs it goes off with it. */
export const pick = (keys, key, on) => on
  ? WISHES.filter(k => k === key || useOf(key).with.includes(k) || keys.includes(k))
  : WISHES.filter(k => k !== key && !useOf(k).with.includes(key) && keys.includes(k))

/**
 * The first run's rows -> [{ key, name, does, opens, tag }], of those this bridge has. How torrents connect is asked under
 * them (protect.js), and what a device may download is allowed once there is one.
 */
export const firstRows = facts => USES.filter(u => !['base', 'address', 'fetch'].includes(u.key) && ROW[u.key](facts)).map(u => ({
  key: u.key, name: u.name, does: u.does, opens: u.opens, tag: { motes: 'waits for a device', away: 'needs Tailscale', remote: 'waits for a phone', tv: 'needs a plugin' }[u.key]
}))

/** What "start" sends for the ticked keys -> { requests, wishes }: at most one change of the settings, and never sharing. */
export function startPlan (keys, facts) {
  let f = { ...facts, wishes: [] }
  const body = {}
  for (const k of keys) {
    const p = plan(k, true, f)
    if (!p) continue
    for (const r of p.requests) if (r.path === '/settings') Object.assign(body, r.body)
    f = { ...f, wishes: p.wishes }
  }
  return { requests: Object.keys(body).length ? [put('/settings', body)] : [], wishes: f.wishes }
}

/* ---- reading and sending ---- */

/**
 * Everything the first run is decided by, read once. io: { info, share, nearby, remotes }, each a question to the bridge.
 * -> { info, share, nearby, remotes }, or { unread: true } when one of them gave no answer.
 */
export async function readAll (io) {
  try {
    const [info, share, nearby, remotes] = await Promise.all([io.info(), io.share(), io.nearby(), io.remotes()])
    return { info, share, nearby, remotes }
  } catch { return { unread: true } }
}

/**
 * Sends requests one after the other, the next only once the last was answered well (the first failure is thrown). A permission
 * is taken from every device, whatever one of them answered; the failure then names those that keep it.
 * io: { settings(body), share(body), stream(pid, on), may(pid, change) }
 */
export async function send (requests, io) {
  const left = []
  for (const { path, body, name } of requests) {
    if (path === '/settings') await io.settings(body)
    else if (path === '/share') await io.share(body)
    else if ('stream' in body) await io.stream(path.slice('/nearby/pairs/'.length), body.stream)
    else {
      try { await io.may(path.slice('/nearby/pairs/'.length), body) } catch (e) {
        if (body.fetch !== false) throw e
        if (e.status !== 404) left.push({ name }) // 404: that device is gone, and its permission with it
      }
    }
  }
  if (left.length) throw new Error(`This could not be changed for ${names(left)}. Try again.`)
}

/** The words of the tab, the first run and the line. */
export const TEXT = {
  tab: 'what this mote is for',
  mine: 'is mine',
  traffic: 'torrent traffic',
  under: ['These set the switches under ', 'network', ' for you. A switch you change there by hand shows here as “one thing is missing”, with its name.'],
  fewer: 'This bridge does not have every use. A newer one may.',
  devices: 'your devices',
  none: 'No other device is connected.',
  connect: 'connect a device',
  connectNote: 'A computer, an Android phone with the Mote app, or any phone as a remote.',
  // beside a bridge before 0.11 (connect.js does the rest)
  connectAsk: 'What do you want to connect?',
  connectMote: 'another Mote',
  connectPad: 'a phone as the remote',
  title: 'what is this mote for?',
  lead: 'Pick what you want to do. Mote sets the rest. Your list and files open to no other device until you connect it yourself.',
  start: 'start',
  startConnect: 'connect a device now',
  notNow: 'not now',
  later: 'Change this any time under settings, this mote. Every single switch stays under settings, network.',
  line: 'New: say what this Mote is for.',
  lineLink: 'this mote'
}
