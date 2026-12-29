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
import { plural } from './format.js'
import { fmtDec, motesAvailable, motesWhy, settingFields } from './bridgeinfo.js'
import { ago, cleanName, isTailscale, shareChange, shareState } from './remotes.js'

export const PREF = 'uses' // library pref: this browser's, never synced or exported

const OFF_YET = 'not in this version yet'

/**
 * settings: the switches of `settingFields()` it sets. holds: what it needs to stay on; turned off with it unless another
 * ticked use case holds it too. with: ticking it ticks these. soon: only `off` and a tag until its own issues are in.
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
    opens: 'Mote never opens this computer to the internet. Without Tailscale this does nothing.',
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
  { key: 'address', name: 'Keep my address from strangers', does: 'Torrents go through a proxy or your VPN, or not at all.', opens: 'Fewer torrents start.', settings: [], holds: [], with: [], soon: true },
  { key: 'fetch', name: 'Let my other Motes download on this one', does: 'A Mote you connected can ask this computer to fetch something.', opens: 'This computer then joins that torrent’s peers, with its own address.', settings: [], holds: [], with: [], soon: true },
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

const WISHES = USES.filter(u => !u.fixed).map(u => u.key)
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

/** One switch is off: its name, where it is, and the press that sets it back. */
const switchOff = (f, key, then) => say('missing', `${word(key)} is off under settings, network${then}.`, {
  setting: key,
  action: locked(f, key) ? null : { label: 'turn it on', requests: [put('/settings', { [key]: true })] }
})

// Has this bridge what the row is about? An older one that does not say gets no row, rather than a wrong one.
const motesRow = f => f.nearby?.lends === true && knows(f, 'fromMotes') && knows(f, 'discover') && motesAvailable(f.info) !== null && (f.share?.available === true || f.share?.unread === true)
const ROW = {
  base: () => true,
  motes: motesRow,
  away: f => motesRow(f) && (has(f.share, 'tailscale') || f.share.unread === true),
  remote: f => knows(f, 'meet') && has(f.info.meet, 'on'),
  address: () => true,
  fetch: () => true,
  tv: f => knows(f, 'lan') && knows(f, 'discover')
}

/* ---- the states ---- */

const WAITS = {
  network: 'Sharing is on, but this computer is on no network now.',
  port: 'Sharing is on, but another program uses its port.',
  save: 'Sharing is on, but the bridge could not write its sharing file.'
}
const stateOf = (f, x) => f.states?.get?.(x.id) ?? 'asking'

/** What stands between a Mote and its devices, whatever way it reaches them; null when nothing does. */
function sharingMissing (f) {
  if (motesAvailable(f.info) === false) return say('missing', motesWhy(f.info.fromMotes.why))
  if (!set(f, 'fromMotes')) return switchOff(f, 'fromMotes', ', so this Mote only sees the others’ lists')
  const pairs = pairsOf(f)
  // nobody is connected who could ask: that sharing is off is as it should be
  if (pairs.length && !sharing(f)) return say('missing', 'Sharing is off under devices, sharing, so your other Motes get nothing from this one.', { setting: 'share', action: { label: 'turn it on', requests: [shareOn(f)] } })
  if (pairs.length && shareState(f.share) === 'waiting') return say('missing', has(WAITS, f.share.waiting) ? WAITS[f.share.waiting] : 'Sharing is on, but has not started yet.')
  if (pairs.length && !pairs.some(p => p.stream)) {
    const p = pairs.find(p => !p.isNew)
    return say('missing', `“can play from here” is off for ${names(pairs)} under devices, sharing: only this Mote’s list is seen.`, { setting: 'stream', action: p ? { label: `let ${nameOf(p)} play`, requests: [put(`/nearby/pairs/${p.pid}`, { stream: true })] } : null })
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
  return say('off', sharing(f) ? 'Sharing is on, but no Mote can play from this one now.' : 'No other Mote can see this one’s list.')
}

function motes (f) {
  if (f.share.unread) return say('checking', 'Reading how sharing stands.')
  if (!wished(f, 'motes')) return motesUnasked(f)
  const missing = sharingMissing(f)
  if (missing) return missing
  const pairs = pairsOf(f); const remotes = remotesOf(f)
  if (!pairs.length && !remotes.length) return say('waits', 'Nothing is open until you connect the first device.')
  const online = remotes.filter(x => stateOf(f, x) === 'online')
  const givers = online.filter(x => f.listings?.get?.(x.id)?.relay === true)
  if (givers.length) {
    const bytes = f.info.fromMotes.bytes
    const came = Number.isSafeInteger(bytes) && bytes > 0 ? `${fmtDec(bytes)} came from your Motes since the bridge started.` : 'Nothing was played from there yet.'
    return say('works', `${names(givers)} ${verb(givers, 'answers', 'answer')}. ${came}`)
  }
  if (online.length) return say('missing', `${names(online)} ${verb(online, 'does', 'do')} not let this Mote play yet. Tick “can play from here” there, under devices, sharing.`)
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

function away (f) {
  if (f.share.unread) return say('checking', 'Reading how sharing stands.')
  const reached = remotesOf(f).filter(x => over(x.reached) && stateOf(f, x) === 'online')
  const asked = pairsOf(f).filter(p => p.used > 0 && over(p.from || p.ip))
  const proof = reached.length
    ? `${names(reached)} ${verb(reached, 'answers', 'answer')} over Tailscale.`
    : asked.length ? `${names(asked)} last asked over Tailscale ${since(f, Math.max(...asked.map(p => p.used)))}.` : ''
  const here = typeof f.share.tailscale === 'string'
  if (!wished(f, 'away')) {
    return proof && here && sharing(f) ? say('works', proof) : say('off', 'Mote does not check whether this one can be reached from elsewhere.')
  }
  if (!here) return say('missing', `Tailscale is not connected on this computer.${f.share.vpn === true ? ' A VPN seems to be on, and it can block Tailscale.' : ''}`)
  const missing = sharingMissing(f)
  if (missing) return missing
  if (proof) return say('works', proof)
  if (!pairsOf(f).length && !remotesOf(f).length) return say('waits', 'Connect a device first. It needs Tailscale too.')
  return say('waits', 'Mote says here once it has worked.', { label: 'not tried yet' })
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
    return last ? say('works', last) : say('off', 'No phone controls this Mote.')
  }
  if (!pads.length) return say('waits', 'Nothing is open until you connect the first phone.', { label: 'waits for a phone' })
  if (!set(f, 'meet')) return switchOff(f, 'meet', ', so a phone may not find this computer')
  const why = f.info.meet?.waiting
  if (why) return say('missing', `${word('meet')} is on, but ${has(MEET_WAITS, why) ? MEET_WAITS[why] : 'has not started yet'}.`)
  if (live.length) return say('works', `${names(live)} ${verb(live, 'is', 'are')} connected.`)
  return say('checking', [`Looking for ${names(pads)}.`, last].filter(Boolean).join(' '))
}

function tv (f) {
  const saved = set(f, 'lan'); const runs = f.info.lan?.on === true
  if (!wished(f, 'tv') && !saved) return say('off', runs ? 'It is off once the bridge restarts.' : 'Only this computer can use the bridge.')
  if (!wished(f, 'tv') && !runs) return say('off', 'It is on once the bridge restarts.')
  if (wished(f, 'tv') && !saved) return switchOff(f, 'lan', ', so no TV can fetch from this computer')
  if (wished(f, 'tv') && !set(f, 'discover')) return switchOff(f, 'discover', ', so no TV is found')
  if (!runs) return say('missing', 'The bridge has to restart first.')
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
  tv
}

/**
 * How a use case stands -> { state, label, words, action, setting?, tag? }, or null: no row, this bridge does not have it.
 * state: 'off' | 'waits' | 'checking' | 'works' | 'missing'; label: its word; words: the proof, or the one thing;
 * action: { label, requests } or null, for a press of the owner; setting: the switch that `missing` names.
 */
export function useState (key, facts) {
  const u = useOf(key)
  if (!u || !ROW[key](facts)) return null
  return u.soon ? say('off', '', { tag: OFF_YET }) : STATE[key](facts)
}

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
  meet: f => padsOf(f).length ? ['Paired phones stay remotes, but may not find this computer on their own.'] : [],
  lan: () => ['After a restart of the bridge only this computer can use it.']
}

function planOff (u, f) {
  const wishes = list(f.wishes).filter(k => k !== u.key)
  const on = u.holds.filter(w => isOn(f, w))
  const stays = on.map(w => [w, holderOf(f, u.key, w)]).filter(([, by]) => by)
  // what lets others in goes first: one that fails in between leaves less open, never more
  const ends = on.filter(w => !stays.some(([s]) => s === w) && !(w !== 'share' && locked(f, w)))
  const keeps = [...new Set(stays.map(([, by]) => by))].map(by => {
    const held = stays.filter(([, b]) => b === by).map(([w]) => word(w))
    const text = `${held.join(' and ')} ${held.length > 1 ? 'stay' : 'stays'} on: ${quoted(by.name)} needs ${held.length > 1 ? 'them' : 'it'}.`
    return text[0].toUpperCase() + text.slice(1)
  })
  if (on.includes('lan') && locked(f, 'lan')) keeps.push(`${word('lan')} stays on: it was set when the bridge was started.`)
  return {
    requests: ends.map(w => w === 'share' ? put('/share', shareChange(false, f.share)) : put('/settings', { [w]: false })),
    ask: { title: 'turn this off?', lines: [quoted(u.name), ...ends.flatMap(w => ENDS[w](f)).filter(Boolean), ...keeps], yes: 'turn it off' },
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
  const also = u.with.filter(k => !wished(f, k)).map(k => `This also ticks ${quoted(useOf(k).name)}.`)
  return { requests, ask: { title: 'turn this on?', lines: [quoted(u.name), u.opens, ...also], yes: 'turn it on' }, keeps: [], wishes }
}

/**
 * What ticking (on) or unticking a use case comes to -> { requests, ask, keeps, wishes }, or null: it is no switch, or this
 * bridge does not have it, or how sharing stands is not read yet.
 * requests: { method, path, body }, one after the other, the next only once the last was answered well; paths follow the
 * bridge's token. ask: { title, lines, yes }, the confirm dialog. keeps: the sentences in it about what stays on, and why.
 * wishes: the ticked keys afterwards (writeWishes).
 */
export function plan (key, on, facts) {
  const u = useOf(key)
  if (!u || u.fixed || u.soon || !ROW[key](facts) || (u.holds.includes('share') && facts.share.unread)) return null
  return on ? planOn(u, facts) : planOff(u, facts)
}
