// Bridges on the same network: what the owner is asked and what the one asking sees, with every sentence
// of both. Pure: app.js fetches (GET /nearby, POST /nearby/search; bridge/API.md) and draws these.
//
// Names come from other computers on the network: they are read strictly, cleaned, and always drawn as
// text. The page never gives the bridge an address: it asks by the id a search returned.
import { cleanName, isPrivate, day, ago, shareState } from './remotes.js'
import { ROOMS } from './wants.js'
import { onStep } from './otherstep.js'

const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined
const plain = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const num = v => Number.isSafeInteger(v) && v >= 0 ? v : 0
const like = re => v => typeof v === 'string' && re.test(v) ? v : null
const ID = like(/^[0-9a-f]{8}$/)
const PID = like(/^p[0-9a-f]{7}$/)
const VIA = like(/^k[0-9a-f]{7}$/) // the play link that made a pair (0.10)
const BID = like(/^[0-9a-f]{16}$/)
const CODE = like(/^\d{4}$/)
const ip = v => typeof v === 'string' && v.length <= 15 && isPrivate(v) ? v : null
const addr = v => {
  const m = typeof v === 'string' && /^([\d.]{7,15}):\d{4,5}$/.exec(v)
  return m && ip(m[1]) ? v : null
}
const STATES = ['wait', 'yes', 'no', 'off', 'timeout', 'silent', 'gone', 'busy', 'bad', 'full', 'error']

/** The first `max` entries of a list that `read` accepts. */
function each (json, key, max, read) {
  const a = own(json, key)
  return Array.isArray(a) ? a.slice(0, max).map(x => plain(x) ? read(k => own(x, k)) : null).filter(Boolean) : []
}
// a name that has nothing to show is replaced by the address
const named = (get, at) => cleanName(typeof get('name') === 'string' ? get('name').slice(0, 256) : '') || at

// what it may ask this Mote to download (0.11, wants.js): off, with no question and no limit where nothing is said
const asks = get => ({ fetch: get('fetch') === true, fetchAsk: get('fetchAsk') === true, fetchRoom: ROOMS.includes(get('fetchRoom')) ? get('fetchRoom') : null })

/** GET /nearby -> the model, or null when this bridge does not do this (before 0.7, or no data directory). */
export function checkNearby (json) {
  if (!plain(json) || own(json, 'available') !== true) return null
  const net = plain(own(json, 'net')) ? own(json, 'net') : {}
  return {
    name: cleanName(typeof own(json, 'name') === 'string' ? own(json, 'name').slice(0, 256) : ''),
    visible: own(json, 'visible') === true,
    asks: own(json, 'asks') === true,
    here: typeof own(net, 'here') === 'string',
    allowed: own(net, 'allowed') === true,
    elsewhere: own(net, 'elsewhere') === true, // 0.10.1: visible on another network this computer is on
    kept: own(net, 'kept') === true, // 0.12: found here without an end, on this network by its router and on no other with its numbers
    router: own(net, 'router') === true, // 0.12: this network's router is known, so a press can keep it that way
    port: own(json, 'port') === true,
    held: num(own(json, 'held')),
    // 0.9: an allowed bridge may stream from this one (`stream` per pair; off until the owner ticks it)
    lends: own(json, 'lends') === true,
    timed: Object.hasOwn(json, 'left'), // 0.11: it can be visible for a time, and share without making a link
    left: Number.isSafeInteger(own(json, 'left')) && own(json, 'left') > 0 ? own(json, 'left') : null, // seconds of that time
    search: readSearch(own(json, 'search')),
    // one typing for both directions: this bridge can offer that; pairs held until the owner's press here; and those whose
    // other owner has that press still to make
    bothWays: own(json, 'bothWays') === true,
    confirm: each(json, 'confirm', 8, get => {
      const pid = PID(get('pid')); const at = ip(get('ip')); const remote = ID(get('remote'))
      // code: only to a page on the bridge's own computer; without it nothing is asked there (confirmOf)
      return pid && at && remote && { pid, name: named(get, at), ip: at, remote, code: CODE(get('code')) }
    }),
    returning: each(json, 'returning', 8, get => { const pid = PID(get('pid')); return pid && { pid, code: CODE(get('code')), full: get('full') === true } }),
    pairs: each(json, 'pairs', 16, get => {
      const pid = PID(get('pid')); const at = ip(get('ip'))
      return pid && at && { pid, name: named(get, at), ip: at, made: num(get('made')), used: num(get('used')), from: ip(get('from')), stream: get('stream') === true, via: VIA(get('via')), isNew: get('new') === true, back: get('back') === true, ...asks(get) }
    }),
    blocked: each(json, 'blocked', 32, get => {
      const bid = BID(get('bid'))
      return bid && { bid, name: named(get, 'unknown'), at: num(get('at')) }
    }),
    asking: each(json, 'asking', 4, get => {
      const rid = ID(get('rid')); const at = ip(get('ip')); const code = CODE(get('code'))
      return rid && at && code && { rid, name: named(get, at), ip: at, code, clash: get('clash') === true, both: get('both') === true }
    }),
    out: each(json, 'out', 8, readOut)
  }
}

// 0.11.2: what the searches under way have heard; null on a bridge before
const readSearch = v => plain(v) ? { running: own(v, 'running') === true, found: checkFound(v) } : null

function readOut (get) {
  const id = ID(get('id')); const bid = BID(get('bid')); const at = addr(get('addr'))
  if (!id || !bid || !at) return null
  return { id, bid, name: named(get, at.split(':')[0]), addr: at, code: CODE(get('code')), state: STATES.includes(get('state')) ? get('state') : 'bad', remote: ID(get('remote')) }
}
/** The answer to POST /nearby/ask. */
export const checkOut = json => plain(json) ? readOut(k => own(json, k)) : null

/** POST /nearby/search -> [{ bid, name, addr, known }], at most 16. */
export function checkFound (json) {
  if (!plain(json)) return []
  return each(json, 'found', 16, get => {
    const bid = BID(get('bid')); const at = addr(get('addr'))
    return bid && at && { bid, name: named(get, at.split(':')[0]), addr: at, known: ID(get('known')) }
  })
}

/** Rows of a search under way, added to those on screen: by bridge, the newer word for one that was there. */
export function mergeFound (shown, heard) {
  const by = new Map(shown.map(f => [f.bid, f]))
  for (const f of heard) by.set(f.bid, f)
  return [...by.values()].slice(0, 16)
}

/**
 * The rows with what a poll heard during a search. A poll asked in another search than the one
 * under way (`asked` is not `now`), or answered when none is, changes nothing: it would bring back
 * what that search's own answer replaced.
 */
export function mergeHeard (shown, search, { asked, now, busy }) {
  return busy && search && asked === now ? mergeFound(shown, search.found) : shown
}

export const TEXT = {
  here: 'on this network',
  allowed: 'allowed',
  blocked: 'blocked',
  links: 'links',
  nearby: 'nearby',
  withLink: 'with a link',
  noOne: 'No one yet.',
  looking: 'Looking on this network…',
  nothing: 'No bridges found on this network.',
  nothingStep: onStep('', 'devices, sharing', 'press “share this bridge’s list”'),
  onlyBridges: 'Only devices running the bridge on this network appear here; it does not look over Tailscale. A phone without the bridge is paired under',
  off: 'Looking for bridges is turned off in this bridge’s settings.',
  tooOld: 'Finding bridges nearby needs bridge 0.7.0.',
  held: 'More requests are waiting.',
  stopAsks: 'stop taking requests',
  stopped: 'Not taking requests',
  region: 'Request from another Mote',
  digits: 'the four digits',
  notIt: left => `Those are not the digits. ${left === 1 ? 'One try is' : `${left} tries are`} left.`,
  threeWrong: 'Denied: the digits were wrong three times.',
  clash: 'Another device already uses this name.',
  denied: 'Denied',
  gone: 'That request is over.',
  allowFull: '16 bridges are allowed already. Remove one first.',
  removeAsk: name => `remove ${name}?`,
  removeBody: 'It loses access at once. It can ask again.',
  removeBoth: 'It loses access at once, and this Mote forgets it too. Things you opened from it stay in your library.',
  allowedToast: name => `${name} can see this Mote’s list`,
  streamBox: 'Share files with it',
  streamAsk: name => `let ${name} play what this computer has downloaded`,
  streamNote: 'It can play what this computer has downloaded, and so learns what that is. Never private torrents.',
  streamMore: 'It can then fetch the parts this computer has, as well as from peers, and so learns which of your torrents you have downloaded.', // a bridge before 0.11
  streamBack: 'If it shares too, this Mote then asks it for the same.',
  streamBoth: name => `This Mote can then play from ${name} too, once “yes” is pressed there.`,
  saysSo: code => `yes, it says ${code}`,
  saysNot: 'no, it does not',
  whichDigits: 'Which digits does the other screen show?',
  confirmed: name => `${name} can use this Mote too`,
  refused: name => `Not linked with ${name}. Check that it is the right computer, then ask again.`,
  streamRow: 'can play from here',
  streamOn: name => `${name} can play what this computer has downloaded`,
  streamOff: name => `${name} no longer plays from here`,
  blockedToast: name => `${name} is blocked`,
  connected: name => `Connected to ${name}`,
  show: 'make visible for 10 minutes',
  keep: 'let my home network find it',
  keepNote: 'Found here from then on, and on no other network.',
  noPort: 'Another program uses the discovery port, so others cannot find this computer.',
  unseenShare: 'Others cannot find this computer: sharing is off.',
  linked: 'already connected',
  qr: 'For another device that runs the bridge: a computer, or Android with Termux. A phone without the bridge cannot use this code: pair it here, under devices, then remotes.'
}

/** Can other bridges here find this one? -> { text, act: { label, change } | null, more: a second act or none }; change: a PUT /nearby body. */
export function nearbyLine (n) {
  if (!n.port) return { text: 'Another program uses the discovery port, so this bridge cannot be found. Links still work.', act: null }
  if (!n.asks) return { text: 'Not taking requests.', act: { label: 'take requests', change: { asks: true } } }
  if (!n.here) return { text: 'This computer is not on a home network right now.', act: null }
  if (!n.visible) return { text: 'Hidden. Bridges here cannot find this computer.', act: { label: 'let them find it', change: { here: true } } }
  const here = { label: 'make visible here', change: { here: true } }
  const hide = { label: 'hide', change: { visible: false } }
  if (!n.allowed && n.elsewhere) return { text: 'Not visible on this network, but visible on another one this computer is on, which may be a VPN’s. “hide” ends that.', act: hide, more: here }
  if (!n.allowed) return { text: 'Not visible on this network.', act: here }
  const as = n.name ? `Visible as ${n.name}` : 'Visible by its address'
  return { text: n.elsewhere ? `${as}, on this network and on another one this computer is on, which may be a VPN’s. Bridges there can ask; you allow or deny. “hide” ends both.` : `${as}. Bridges here can ask; you allow or deny.`, act: hide }
}

/**
 * "nearby": can others find this computer, and the press that changes it, here and never in the settings.
 * -> { text, note, acts: [{ label, id?: 'share', change?: PUT /nearby body }] }, or null where that cannot be told or a
 * bridge before 0.11 has no time for it. share: GET /share; back: connect.js comesBack(); lan: the page is not on the
 * bridge's own computer, so it presses nothing.
 */
export function seenLine (n, { share, back = '', lan = false } = {}) {
  if (!n?.timed || share?.available !== true) return null
  const line = (text, acts = [], note = '') => ({ text, note, acts: lan ? [] : acts })
  const show = { label: TEXT.show, change: { here: true, for: 600 } }
  const hide = { label: 'hide', change: { visible: false } }
  // the port is open only while sharing is, so what is said of it comes after that
  if (shareState(share) === 'off') return line(TEXT.unseenShare, [{ id: 'share', label: 'turn sharing on' }], back)
  if (!n.here) return line('This computer is on no home network now.')
  if (!n.port) return line(shareState(share) === 'waiting' ? 'Others cannot find this computer yet: sharing has not started.' : TEXT.noPort)
  if (!n.asks) return line('Not taking requests.', [{ label: 'take requests', change: { asks: true } }])
  if (n.kept) return line('Your home network can find this computer.', [hide])
  if (n.visible && n.allowed) return line(n.left ? `Others can find this computer for ${Math.ceil(n.left / 60)} more min.` : 'Others can find this computer.', [hide])
  if (n.visible && n.elsewhere) return line('Visible on another network only, which may be a VPN’s.', [show, hide])
  return n.router
    ? line('Others cannot find this computer.', [{ label: TEXT.keep, change: { here: true } }, show], TEXT.keepNote)
    : line('Others cannot find this computer.', [show])
}

/** An allowed bridge's line. now: Unix seconds. */
export function pairLine (p, now) {
  const used = p.used ? `last asked ${ago(Math.max(0, now - p.used))}${p.from && p.from !== p.ip ? ' from ' + p.from : ''}` : ''
  return [p.ip, `${p.via ? 'came with a code' : 'allowed'} ${day(p.made)}`, used].filter(Boolean).join(' · ')
}
export const blockedLine = b => `blocked ${day(b.at)}`

/**
 * What the owner is asked now, or null. One request at a time, the oldest first. fullscreen: the video
 * itself fills the screen and nothing can be drawn over it: the request waits until that ends.
 */
export function promptOf (n, { fullscreen = false } = {}) {
  const a = n?.asking[0]
  if (!a || fullscreen) return null
  const p = {
    rid: a.rid,
    typed: true,
    name: a.name,
    title: `${a.name} wants to connect`,
    ip: a.ip,
    code: a.code, // never on the screen: whoever sees it here could type it without looking at the other device
    check: `Type the code ${a.name} shows. If ${a.name} shows no code, press deny.`,
    clash: a.clash ? TEXT.clash : '',
    both: a.both, // it lets this Mote in as well, if that is taken up with the same digits
    count: n.asking.length > 1 ? `1 of ${n.asking.length}` : '',
    held: n.held > 0,
    // the box is ticked when it is shown: typing the digits lets it play, and the owner sees that and can untick it
    stream: n.lends
  }
  return n.timed ? p : comparing(p, a.name)
}

/** Wrong entries for one request, after which it is denied. */
export const TRIES = 3
/**
 * The digits typed on the card. was: what it holds, { rid, value, wrong }, or null; p: promptOf's; text: the field now; ready:
 * pressOk, so that no key meant for the card before counts. -> { rid, value, wrong, act }; act: 'yes' | 'wrong' (typed
 * anew) | 'no' (three times wrong) | null
 */
export function typeDigits (was, p, text, ready) {
  const { wrong } = was?.rid === p.rid ? was : { wrong: 0 }
  const value = ready ? String(text ?? '').replace(/\D/g, '').slice(0, 4) : ''
  if (value.length < 4) return { rid: p.rid, value, wrong, act: null }
  if (value === p.code) return { rid: p.rid, value, wrong, act: 'yes' }
  return { rid: p.rid, value: '', wrong: wrong + 1, act: wrong + 1 >= TRIES ? 'no' : 'wrong' }
}

/** The card beside a bridge before 0.11: as it was, both compare the code and the owner presses "allow". */
const comparing = (p, name) => ({ ...p, typed: false, title: `${name} wants to see this bridge’s list`, check: 'check that it shows the same code', ask: p.stream ? `also ${TEXT.streamAsk(name)}` : '' })

/**
 * The POST /nearby/answer body. `stream` only with an allow, and only to a bridge that knows it (older ones refuse the key).
 * both: take up the other direction; only where the request offered it, and only with `stream`.
 */
export function answerBody (rid, allow, block, stream, lends, both = false) {
  return allow && stream && lends ? { rid, allow: true, block: false, stream: true, ...(both && { both: true }) } : { rid, allow: !!allow, block: !!block }
}

/**
 * This Mote asked, the digits were typed there, and that one may come in here too: only once the owner has seen the other
 * screen say so, with the digits of this very connection, since somebody between, or a stranger with the same name, could have
 * answered in its place. All that wait are one question, never one after the other. -> { id, title, text, rows: the held ones }
 * or null. ownPage: only a page on the bridge's own computer may press; said: the digits the owner said yes to a moment ago.
 */
export function confirmOf (n, { ownPage = false, fullscreen = false, said = [] } = {}) {
  const rows = (n?.confirm || []).filter(c => c.code)
  if (!rows.length || !ownPage || fullscreen) return null
  const me = n.name || 'this computer'; const [c] = rows
  const asked = n.out.filter(o => o.state === 'wait' && o.code).map(o => o.code)
  const many = rows.length > 1
  return {
    id: rows.map(r => r.pid).join(' '),
    rows,
    title: many ? TEXT.whichDigits : `Does ${c.name} say “linked with ${me}, ${c.code}”?`,
    text: [
      many
        ? `${rows.length} connections wait for your answer. Only the one whose digits stand beside “linked with ${me}” on the other screen is right. Say no to the rest.`
        : `Look at the screen of ${c.name}. The digits must be the same: the name alone proves nothing.`,
      said.length > 0 && `You said yes to ${said.join(' and ')} already. This is another connection.`,
      asked.length > 0 && `Still being asked: ${asked.join(' and ')}.`
    ].filter(Boolean).join(' ')
  }
}
/** The POST /nearby/confirm body. */
export const confirmBody = (pid, yes, stream) => ({ pid, yes: !!yes, ...(yes && stream && { stream: true }) })

/** A request that has just taken another's place must not be answered by a press meant for that one. */
export const PRESS_AFTER = 600
export const pressOk = (shownAt, now) => now - shownAt >= PRESS_AFTER

/** Why the bridge did not take the owner's answer. */
export const answerError = (status, error = '') => status === 404 ? TEXT.gone : status === 409 && /16/.test(error) ? TEXT.allowFull : error || 'The bridge did not answer.'

const FULL = 'This bridge already remembers 8 others. Remove one first.'
/** One ask's words. -> { text, note, act } where act: 'cancel' | 'ask' | null */
export function outWords ({ state, name, code }, timed = true) {
  const again = text => ({ text, note: '', act: 'ask' })
  switch (state) {
    case 'wait': return code && !timed
      ? { text: `Waiting for ${name} to allow it · code ${code}`, note: '', act: 'cancel', steps: [onStep(name, '', 'check that the code matches and press “allow”')] }
      : code ? { text: `Type ${code} on ${name}`, note: '', act: 'cancel', steps: [onStep(name, 'if a code shows', 'check it matches and press “allow”')] }
      : { text: `Asking ${name}…`, note: '', act: 'cancel' }
    case 'no': return { text: `${name} said no.`, note: '', act: null }
    case 'off': return { ...again(`${name} isn’t taking requests right now.`), steps: [onStep(name, 'devices, sharing', 'press “take requests”')] }
    case 'timeout': return { ...again(`No answer from ${name}.`), steps: [onStep(name, '', 'open Mote, then ask again from here')] }
    case 'silent': return again(`${name} stopped answering.`)
    case 'gone': return again(`${name} restarted.`)
    case 'busy': return again(`${name} has too many requests right now. Try again in a few minutes.`)
    case 'full': return again(FULL)
    case 'error': return again('This bridge could not save the connection.')
    default: return again(`${name} sent an answer this page cannot read.`)
  }
}

/**
 * The rows of "nearby": what searches found, and what is being asked even when the last search missed it.
 * found: checkFound(); out: the model's asks; remotes: [{ id, addr }] this bridge remembers; revoked: the ids
 * that no longer let it in; starting: the bid being asked right now, before there is an answer.
 * -> [{ bid, name, addr, state, text, note, act, id }]; act: 'ask' | 'cancel' | 'open' | null, id: what it acts on
 */
export function nearbyRows ({ found: heard = [], off = false, out = [], remotes = [], revoked = new Set(), starting = null, timed = true }) {
  const found = off ? [] : heard // what was found before the search was turned off says nothing now
  const row = f => {
    const base = { bid: f.bid, name: f.name, addr: f.addr.split(':')[0], note: '', act: null, id: null }
    if (starting === f.bid) return { ...base, state: 'wait', text: `Asking ${f.name}…` }
    const o = out.find(x => x.bid === f.bid && x.state !== 'yes')
    const id = remotes.find(r => r.id === f.known || r.addr === f.addr)?.id
    // connected since, by a link or from another page: how an earlier ask ended does not matter then
    if (id && !revoked.has(id) && o?.state !== 'wait') return { ...base, state: 'known', text: TEXT.linked, act: 'open', id }
    if (o) { const w = outWords(o, timed); return { ...base, ...w, state: o.state, id: w.act === 'cancel' ? o.id : null } }
    return { ...base, state: 'found', text: '', act: 'ask' }
  }
  const missed = out.filter(o => o.state === 'wait' && !found.some(f => f.bid === o.bid))
  const seen = [...found, ...missed]
  // linked ones that no search found: visible or not, the owner sees where they are
  const linked = remotes.filter(r => !revoked.has(r.id) && !seen.some(f => f.known === r.id || f.addr === r.addr))
    .map(r => ({ bid: null, linked: true, name: r.name, addr: r.addr.split(':')[0], state: 'known', text: TEXT.linked, note: '', act: 'open', id: r.id }))
  return [...seen.map(row), ...linked]
}

/** The line where rows would be, or '' when there are some. searches: how many came back. */
export const emptyLine = (rows, searches) => rows ? '' : searches < 2 ? TEXT.looking : TEXT.nothing

export const SEARCH = { soon: 5000, later: 15000, eager: 60000 }
/** Is a search due? Only while the bridges view is on screen: every 5 s for a minute, then every 15 s. */
export function searchDue ({ now, opened, last = 0, visible = true, busy = false, off = false }) {
  if (!visible || busy || off) return false
  return !last || now - last >= (now - opened < SEARCH.eager ? SEARCH.soon : SEARCH.later)
}

/**
 * Reads of a state that other calls change. A read that was under way when a change was made may bring
 * back the state from before it, so it is thrown away and made again. One read at a time.
 * -> { load, changed, after }; load() resolves to the newest state and rejects when it cannot be read;
 * after(promise) passes on a change's own answer, or its failure, and marks the change.
 */
export function newest (get) {
  let gen = 0; let loading = null
  const changed = () => { gen++ }
  const read = async () => {
    for (;;) {
      const at = gen
      const got = await get().then(value => ({ value }), error => ({ error }))
      if (at !== gen) continue
      if ('error' in got) throw got.error
      return got.value
    }
  }
  return {
    changed,
    load: () => (loading ||= read().finally(() => { loading = null })),
    after: promise => promise.finally(changed)
  }
}

/** Why asking did not start: { text, again } (again: the search is out of date, look anew). */
export function askError (status, error = '', name = '') {
  const e = String(error)
  if (status === 409 && /remembers/.test(e)) return { text: FULL }
  if (status === 409 && /turned off/.test(e)) return { text: TEXT.off }
  if (status === 429) return { text: 'Two bridges are being asked already. Wait for one or cancel it.' }
  if (status === 404) return { text: `${name} is not on this network any more.`, again: true }
  return { text: e || 'The bridge did not answer.' }
}
