// The one devices page (#/devices) as data: this Mote, what was found on the home network, and one row for each linked
// device with its switches. Pure: app.js gathers the bridge's answers (GET /nearby, /remotes, /share, /sync, each
// library's list) and draws what these return.
//
// A device is one row only where the bridge says so (`pair` on a library of GET /remotes names the pair of GET /nearby).
// Never by name or address: two devices may carry the same ones.
//
// A switch is here only where this bridge has the field it turns. An older bridge sends no `own` and no `plugins`, and
// then neither the word nor the switch is shown.
import { ago, day, isPrivate, remoteAddr, shareState, stateWords } from './remotes.js'
import { linesOf, TEXT as STEP } from './instep.js'
import { introOf, pairFetchRow } from './wants.js'
import { doubtOf, TEXT as NEAR } from './nearby.js'
import { heardLine, stoodOf } from './told.js'

export const TEXT = {
  title: 'devices',
  link: 'link a device',
  self: 'this Mote',
  found: 'found on your home network',
  linked: 'linked',
  none: 'No device is linked yet.',
  advanced: 'Advanced',
  links: 'a link that only shows this library',
  hidden: 'hidden devices',
  away: 'away from home',
  noHidden: 'None. A device you always deny is listed here.',
  asks: 'asked of this Mote',
  mine: 'yours',
  other: 'someone else’s',
  play: 'Play from each other',
  sync: 'Keep in sync',
  fetch: 'Download on each other',
  fetchOther: 'Let it download here',
  plugins: 'Show each other’s plugins',
  find: 'Your home network can find this Mote',
  pluginsNote: 'Only their names and versions. Never their settings or keys.',
  fetchNote: 'Pick a film on one, and the other downloads it. It starts at once.',
  fetchAsks: 'Pick a film on one, and the other downloads it. It asks you here first.',
  fetchOtherNote: 'What it picks downloads here, from this computer’s address.',
  fetchOtherAsks: 'What it picks asks you here first, then downloads from this computer’s address.',
  more: 'more',
  atHome: 'It stays on at home, until you turn it off.',
  forGood: 'Turned on, it stays on at home.',
  open: 'open library',
  change: 'change',
  less: 'less',
  unlink: 'unlink',
  rename: 'rename',
  mineButton: 'it is mine',
  pause: 'pause sharing',
  again: 'share again',
  share: 'share',
  unwait: 'turn sharing off',
  askLink: 'link',
  notHere: 'This can be changed only on the computer Mote runs on.',
  motesOff: '“Play from each other” is off on this Mote.',
  turnOn: 'turn it on',
  keepOn: 'keep it on for this network',
  here: 'find it on this network too',
  homes: 'It is found on:',
  forget: 'forget',
  oneStep: 'one step left',
  askHeld: (code, name) => `Does the screen of ${name} say “linked with” and ${code}?`,
  askTyped: (code, name) => `Did you type ${code} on ${name}?`,
  elsewhere: 'Answer that on the computer Mote runs on.',
  lost: name => `Nobody compared the code with ${name}, and it is gone now.`,
  linkAgain: 'link again',
  padNote: 'A remote moves around and plays things here. It shows no library.',
  motesNote: 'This Mote plays what your linked Motes have downloaded, where they let it. Never private torrents.',
  motesLocked: 'Set when the bridge was started.',
  // a link from before 0.11.4: nothing about it changes until one of the two answers is pressed
  oldLead: 'New: your own devices can share everything.',
  oldAsk: name => `Is ${name} yours?`,
  oldNote: 'Yours: play, sync and download both ways. Someone else’s: nothing new opens, and sync and downloads stop.',
  someone: 'someone else’s',
  later: 'later'
}

const plural = (n, one) => `${n} ${n === 1 ? one : one + 's'}`
const list = v => Array.isArray(v) ? v : []
const get = (m, k) => m?.get?.(k)
const RECENT = 150 // seconds: a device that asked this lately is here

const fact = (on, text) => ({ on: !!on, text })

/** Whose the device is, as its owner said on this Mote (0.11.4): 'mine', 'other', or null (not said, or an older bridge). */
export const whoseOf = (pair, remote) => [pair?.own, remote?.own].find(v => v === 'mine' || v === 'other') ?? null

/**
 * One row for each device: every pair with the library that names it, then the libraries of their own.
 * -> [{ pair, remote }] (either may be null)
 */
export function joinDevices (pairs, remotes) {
  const taken = new Set()
  const rows = list(pairs).map(pair => {
    const remote = list(remotes).find(r => r.pair === pair.pid && !taken.has(r.id)) ?? null
    if (remote) taken.add(remote.id)
    return { pair, remote }
  })
  return rows.concat(list(remotes).filter(r => !taken.has(r.id)).map(remote => ({ pair: null, remote })))
}

// what the row says of where the device is now
function presence (f, pair, remote, name) {
  if (pair?.isNew) return { text: 'came with your code', dot: 'wait' }
  if (remote) {
    const st = get(f.states, remote.id) || 'asking'
    if (st === 'online') return { text: 'here now', dot: 'live', state: st }
    if (st === 'asking') return { text: 'looking', dot: 'wait', state: st }
    if (st === 'offline') return { text: 'not here now', dot: '', state: st }
    return { text: stateWords(st, { name, via: remote.via }).row, dot: '', state: st }
  }
  if (!pair.used) return { text: 'not here yet', dot: '' }
  const since = Math.max(0, f.now - pair.used)
  return since < RECENT ? { text: 'here now', dot: 'live' } : { text: 'last here ' + ago(since), dot: '' }
}

// `fromMotes` is null where the bridge did not say: then nothing is claimed about it
const takesPlay = (f, listing) => listing?.relay === true && f.fromMotes !== false

function playFact (f, pair, listing) {
  const gives = !!pair?.stream && f.nearby?.lends === true
  const takes = takesPlay(f, listing)
  if (gives && takes) return fact(true, 'plays both ways')
  if (gives) return fact(true, 'plays from here only')
  if (takes) return fact(true, 'plays from there only')
  return fact(false, 'no playing')
}

function factsOf (f, pair, remote, listing, step) {
  if (pair?.isNew) return [fact(false, 'asks nothing until you say it is yours')]
  const facts = []
  if (!pair) facts.push(fact(true, 'shows its library here'))
  if (pair || takesPlay(f, listing)) facts.push(playFact(f, pair, listing))
  if (step) facts.push(step.on && step.state !== 'refused' ? fact(true, 'in sync') : fact(false, 'not in sync'))
  const downloads = !!pair?.fetch || listing?.fetch === true
  if (downloads || (f.wants && pair)) facts.push(fact(downloads, downloads ? 'downloads' : 'no downloads'))
  return facts
}

// on here, and not there: what a device that answers now has said, else what it said last
const offThere = (listing, here, there, name) => listing && here && !there ? `off on ${name}` : ''
/** What the other one gives, by its list while it answers, else as this bridge last heard it (told.js); null: not known. */
const givenBy = (live, stood) => live ?? (stood && Object.keys(stood.gives).length ? { relay: stood.gives.stream, fetch: stood.gives.fetch, plugins: stood.gives.plugins } : null)
// since when, where the bridge noted that it was ended there
const offSince = (stood, what, side, name) => side.startsWith('off on ') && stood?.since[what] ? [`${name} turned it off on ${day(stood.since[what])}.`] : []

function switchesOf (f, { pair, remote, listing, step, name, stood }) {
  const out = []
  const live = givenBy(get(f.states, remote?.id) === 'online' ? listing : null, stood)
  const put = (what, s) => out.push({ ...s, notes: [...offSince(stood, what, s.side, name), ...s.notes] })
  if (pair && f.nearby?.lends === true) {
    put('stream', {
      id: 'play',
      label: TEXT.play,
      on: pair.stream,
      disabled: false,
      side: offThere(live, pair.stream, live?.relay, name) || (pair.stream ? 'on' : 'off'),
      notes: [remote ? `Films start faster: what ${name} already has comes from ${name}. Never private torrents.` : `${name} can play what this Mote has downloaded. Never private torrents.`],
      motesOff: !!remote && f.fromMotes === false
    })
  }
  if (step) {
    const notes = [pair?.isNew ? STEP.first : 'One library on both: what you add, remove and watch, your places, your playlists. No file is sent.']
    if (!step.isNew) notes.push(...linesOf(step, f.now * 1000, !!stood?.since.sync).filter(Boolean).map(t => t[0].toUpperCase() + t.slice(1)))
    if (whoseOf(pair, remote) !== 'mine') notes.push(STEP.passes)
    put('sync', {
      id: 'sync',
      label: TEXT.sync,
      on: step.on,
      disabled: !f.own || (step.isNew && !step.on),
      side: step.state === 'refused' && step.on ? `off on ${name}` : step.on ? 'on' : 'off',
      notes,
      removed: step.removed > 0 ? { text: STEP.removed(step.removed), back: f.own } : null
    })
  }
  const may = f.wants && pair ? pairFetchRow(pair, { own: f.own }) : null
  if (may) {
    const other = whoseOf(pair, remote) === 'other'
    const asks = may.box.on && pair.fetchAsk
    put('fetch', {
      id: 'fetch',
      label: other ? TEXT.fetchOther : TEXT.fetch,
      on: may.box.on,
      disabled: may.locked,
      side: live?.fetch === false ? `off on ${name}` : may.box.on ? 'on' : 'off',
      notes: [other ? (asks ? TEXT.fetchOtherAsks : TEXT.fetchOtherNote) : (asks ? TEXT.fetchAsks : TEXT.fetchNote)],
      detail: introOf({ own: true, way: f.way, who: name }),
      more: may.more
    })
  }
  if (pair && typeof pair.plugins === 'boolean') {
    put('plugins', {
      id: 'plugins',
      label: TEXT.plugins,
      on: pair.plugins,
      disabled: false,
      side: offThere(live, pair.plugins, live?.plugins, name) || (pair.plugins ? 'on' : 'off'),
      notes: [TEXT.pluginsNote]
    })
  }
  return out
}

function footOf (f, pair, remote) {
  if (pair) {
    const used = pair.used ? `last asked ${ago(Math.max(0, f.now - pair.used))}${pair.from && pair.from !== pair.ip ? ' from ' + pair.from : ''}` : ''
    return [pair.ip, `${pair.via ? 'linked by a code' : 'linked'} ${day(pair.made)}`, used].filter(Boolean).join(' · ')
  }
  const at = remoteAddr(remote)
  const ip = isPrivate(at.ip) ? at.label ? `${at.ip} (${at.label})` : at.ip : ''
  return [ip, remote.added ? `linked ${day(remote.added)}` : ''].filter(Boolean).join(' · ')
}

// Is this a link the owner has not said whose it is, that this bridge can keep an answer for, on a page that may give one?
// An older bridge sends no `own`; a library that came by a link is no device.
// Nor while the owner has yet to say what its screen shows: the bridge takes no answer before that.
const unsaid = (f, pair, remote) => !doubtOf(f.nearby, remote) && !!f.own && !f.lan && !pair?.isNew && whoseOf(pair, remote) === null &&
  (pair ? pair.knows === true : remote.via === 'nearby' && Object.hasOwn(remote, 'own'))

// The one plain line of a device whose screen nobody has compared yet, with what can be pressed for it
function doubtLine ({ state, row }, name) {
  if (state === 'elsewhere') return { state, text: TEXT.elsewhere }
  if (state === 'lost') return { state, text: TEXT.lost(name) }
  return row.pid
    ? { state, row, text: TEXT.askHeld(row.code, name), yes: NEAR.saysSo(row.code), no: NEAR.saysNot }
    : { state, row, text: TEXT.askTyped(row.code, name), yes: NEAR.typedSo(row.code), no: NEAR.typedNot }
}

function moteRow (f, { pair, remote }) {
  const name = (pair ?? remote).name
  const listing = remote ? get(f.listings, remote.id) ?? null : null
  const doubt = doubtOf(f.nearby, remote)
  const step = doubt ? null : list(f.sync).find(d => d.id === pair?.pid || d.id === remote?.id) ?? null
  const stood = stoodOf(f.told, remote?.id)
  const whose = whoseOf(pair, remote)
  const where = presence(f, pair, remote, name)
  const state = remote ? get(f.states, remote.id) || 'asking' : null
  const words = remote && state !== 'online' && state !== 'asking'
    ? stateWords(state, { name, addr: remote.addr, via: remote.via, vpn: !!f.vpn?.has?.(remote.id) })
    : null
  return {
    key: 'mote:' + (pair?.pid ?? remote.id),
    kind: 'mote',
    name,
    status: [doubt ? TEXT.oneStep : whose === 'mine' ? TEXT.mine : whose === 'other' ? TEXT.other : '', where.text, state === 'offline' && stood?.paused && `sharing was paused on ${name}`].filter(Boolean).join(' · '),
    dot: doubt ? 'wait' : where.dot,
    doubt: doubt && doubtLine(doubt, name),
    heard: heardLine(f.told, pair?.pid, f.now),
    facts: factsOf(f, pair, remote, listing, step),
    whose,
    canSay: !doubt && !!f.own && !f.lan && (pair ? pair.knows === true : remote.via === 'nearby' && Object.hasOwn(remote, 'own')),
    unsaid: unsaid(f, pair, remote),
    pid: pair?.pid ?? null,
    rid: remote?.id ?? null,
    pair: pair ?? null,
    remote: remote ?? null,
    step,
    isNew: !!pair?.isNew,
    switches: switchesOf(f, { pair, remote, listing, step, name, stood }),
    // a library that came by a link or from there plays here while the setting is on, with no pair of ours to switch
    motesOff: !pair && listing?.relay === true && f.fromMotes === false,
    trouble: words && { text: words.view, state, hint: words.hint || '', vpn: words.vpn || '', steps: words.steps || [], askAgain: state === 'revoked' && remote.via === 'nearby', retry: state === 'offline' },
    foot: footOf(f, pair, remote)
  }
}

const padRow = p => ({ key: 'pad:' + p.id, kind: 'pad', name: p.name, status: 'remote · ' + p.line.text, dot: p.line.dot, facts: [fact(true, 'plays and pauses this Mote'), fact(false, 'shows no library')], pad: p })
const controlRow = t => ({ key: 'ctl:' + t.room, kind: 'control', name: t.name, status: t.line.text, dot: t.line.dot, facts: [fact(true, 'this device is its remote')], control: t })

/** "found on your home network": the rows of nearby.js nearbyRows that are not linked yet. */
export function foundRows (rows, pairs) {
  return list(rows).filter(x => !x.linked && x.state !== 'known').map(x => ({
    ...x,
    key: 'found:' + x.bid,
    // an address alone joins nothing: it only says why a device that is linked one way shows here too
    status: x.text || (list(pairs).some(p => p.ip === x.addr) ? 'a Mote, its library is not linked here' : 'a Mote, not linked')
  }))
}

/**
 * Can others find this Mote on its home network, and ask it -> { on, disabled, changes: what the press sends, in order, notes,
 * more: { label, change } | null, share (turning it on turns sharing on first) } or null where this bridge cannot tell.
 * Found and not asked (an older page could stop that alone) is off: nobody new comes in, and the press takes requests again.
 * back: connect.js comesBack(), said before sharing goes on.
 */
export function findSwitch ({ nearby: n, share, lan = false, back = '' }) {
  if (!n) return null
  const notes = []
  const off = share?.available === true && shareState(share) === 'off'
  const shown = n.kept === true || (n.visible && (n.allowed || n.elsewhere))
  const on = !off && n.asks && shown
  let more = null
  if (off) notes.push('Sharing is off, so nothing finds it. Turning this on turns sharing on too.', ...(back ? [back] : []))
  else if (!n.port) notes.push(shareState(share) === 'waiting' ? 'Others cannot find this Mote yet: sharing has not started.' : 'Another program uses the discovery port, so others cannot find this Mote. Links still work.')
  else if (shown && !n.asks) notes.push('Your home network sees it, but no new device can ask to link.')
  else if (on && n.kept) {
    notes.push(TEXT.atHome)
    if (n.elsewhere) notes.push('Also visible on another network, which may be a VPN’s.')
  } else if (on && !n.allowed) {
    notes.push('Visible on another network this computer is on, which may be a VPN’s.')
    if (n.here) more = { label: TEXT.here, change: { here: true } }
  } else if (on) {
    if (n.left) {
      notes.push(`For ${Math.ceil(n.left / 60)} more min.`)
      more = { label: TEXT.keepOn, change: { here: true } }
    } else notes.push('Until you turn it off. A device there can ask; you link or deny.')
    if (n.elsewhere) notes.push('Also visible on another network, which may be a VPN’s.')
  } else if (n.router) notes.push(TEXT.forGood)
  else if (n.timed) notes.push('Turned on, it lasts 10 minutes.')
  if (!n.here) notes.push('This computer is on no home network now.')
  return {
    on,
    disabled: lan || (!on && !shown && !n.here),
    // where the router is known (0.11.4) the bridge keeps this network; else it is for 10 minutes
    changes: on ? [{ visible: false }] : [!n.asks && { asks: true }, (!shown || off) && n.here && { here: true, ...(n.timed && !n.router && { for: 600 }) }].filter(Boolean),
    notes,
    more: lan ? null : more,
    share: off
  }
}

const together = names => names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
/**
 * The networks this Mote is found on without an end (0.11.4), each in the words its owner knows it by -> [{ id, text }], the one it
 * is on now first. An older bridge says none, and then nothing is shown.
 */
export const homesOf = n => list(n?.homes).slice().sort((a, b) => b.here - a.here).map(x => {
  const where = x.with.length ? `where you linked ${together(x.with)}` : 'where you turned this on'
  return { id: x.id, text: x.here ? `the network you are on now, ${where}` : x.with.length ? `the network ${where}` : `a network ${where}${x.net ? ` (${x.net})` : ''}` }
})

// how many can read this Mote's library: the pairs; a link's guests are not counted by anybody
function sharingFact (share, pairs, links) {
  if (share?.available !== true) return null
  const st = shareState(share)
  if (st === 'off') return fact(false, pairs || links ? 'sharing is paused' : 'not sharing yet')
  if (st === 'waiting') return fact(false, { network: 'sharing waits for a network', port: 'sharing waits for its port' }[share.waiting] || 'sharing has not started')
  return fact(true, pairs ? `shares with ${plural(pairs, 'device')}` : links ? `shares by ${plural(links, 'link')}` : 'sharing is on')
}

function selfRow (f) {
  if (!f.bridge) return { key: 'self', kind: 'self', name: TEXT.self, status: 'this browser', dot: '', facts: [], find: null, share: null }
  const n = f.nearby
  const find = findSwitch({ nearby: n, share: f.share, lan: f.lan, back: f.back })
  const pairs = list(n?.pairs).length
  const links = list(f.share?.links).length
  const st = f.share?.available === true ? shareState(f.share) : null
  const motes = f.motes?.available === true
    ? { on: f.motes.on === true, disabled: !!f.motes.locked, notes: [TEXT.motesNote, f.motes.figures, f.motes.locked && TEXT.motesLocked].filter(Boolean) }
    : null
  return {
    key: 'self',
    kind: 'self',
    name: n?.name || TEXT.self,
    status: !n ? 'connected' : n.here ? 'on your home network' : 'on no home network now',
    dot: 'live',
    facts: [find && fact(find.on, find.on ? 'your devices find it here' : 'your devices cannot find it'), sharingFact(f.share, pairs, links)].filter(Boolean),
    find,
    homes: homesOf(n),
    lan: !!f.lan,
    motes,
    share: st && { state: st, button: st === 'off' ? (pairs || links ? TEXT.again : TEXT.share) : st === 'waiting' && !f.share.on ? TEXT.unwait : TEXT.pause, on: st !== 'off' }
  }
}

/**
 * f: { bridge, nearby: checkNearby() | null, share: GET /share | null, remotes, states, listings, vpn: Set, sync: checkSync().devices,
 *      found: nearbyRows(), pads: [{ id, inst, name, line }], controls: [{ room, id, name, line }], fromMotes: bool | null, wants: bool,
 *      motes: { available, on, locked, figures } | null (playing from the others), later: key -> was "later" pressed,
 *      told: checkTold() | null, way, own: this page is on the bridge's computer, lan, back, now: Unix seconds }
 * -> { notice, asks: the rows to ask "is it yours?", self, found, linked }
 */
export function devicesModel (f) {
  const motes = f.bridge ? joinDevices(f.nearby?.pairs, f.remotes).map(x => moteRow(f, x)) : []
  // said once, at the top, where a switch on this page is one that only the bridge's own computer turns
  const elsewhere = f.bridge && (f.lan || (!f.own && (f.wants || list(f.sync).length > 0)))
  return {
    notice: elsewhere ? TEXT.notHere : '',
    asks: motes.filter(x => x.unsaid && !f.later?.(x.pid ?? x.rid)),
    self: selfRow(f),
    found: f.bridge ? foundRows(f.found, f.nearby?.pairs) : [],
    linked: [...motes, ...list(f.pads).map(padRow), ...list(f.controls).map(controlRow)]
  }
}
