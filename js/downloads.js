// "fetching now" on the bridge page: what the bridge fetches, and the user's pause, resume, stop all
// and resume all (bridge/API.md, "What is fetching now"). The bridge sends the list on its events
// stream as `_dl`; this checks it and turns it into rows. Pure: no DOM, so it is unit-tested.
import { fmtSpeed } from './format.js'
import { peersOf, peersText } from './stages.js'
import { NET_ID } from './netitem.js'

export const SNAPSHOT_LIMITS = { files: 50, name: 1000, path: 4096 }
/** Torrents the panel draws. The rest are counted; pausing and "stop all" still know them. */
export const MAX_GROUPS = 1000
const STATES = new Set(['live', 'paused', 'checking', 'resolving', 'error'])
const WHYS = new Set(['watching', 'keep', 'warm', 'peek'])
const STATUSES = new Set(['fetching', 'paused', 'waiting'])
// a file from a network (an item with `net`) has these too, and `place` in a line, and may say why it failed
const NET_STATUSES = new Set([...STATUSES, 'queued', 'asking', 'stopped', 'failed'])
export const ONLY_SHARERS = { text: 'Some people there give only to those who share.', link: 'what I would share' }
export const NET_WHYS = {
  offline: 'whoever has it is not there now',
  refused: 'it is not given to you now',
  full: 'their line is full',
  gone: 'it is not there any more',
  unreachable: 'whoever has it cannot be reached',
  changed: 'it was not what the list said',
  slow: 'no answer for a while',
  cut: 'the connection was cut',
  limit: 'too much was asked of them for now',
  disk: 'no room on this disk'
}
// after these Mote does not ask again by itself
const NET_ENDED = new Set(['refused', 'gone', 'changed', 'disk'])
const HASH = /^[0-9a-f]{40}$/

const num = v => typeof v === 'number' && isFinite(v) && v >= 0
const str = (v, max) => typeof v === 'string' && v.length <= max

function checkFile (f, net) {
  if (!f || typeof f !== 'object') return null
  if (!Number.isInteger(f.index) || f.index < 0 || !str(f.path, SNAPSHOT_LIMITS.path) || !num(f.length) || !num(f.have)) return null
  // a failed file of a network says why in `why`
  const known = WHYS.has(f.why) || (net && f.status === 'failed' && typeof f.why === 'string')
  if (!known || !(net ? NET_STATUSES : STATUSES).has(f.status) || !num(f.down) || !(f.eta == null || num(f.eta))) return null
  return { index: f.index, path: f.path, length: f.length, have: Math.min(f.have, f.length), why: f.why, mode: String(f.mode || ''), status: f.status, down: f.down, eta: f.eta ?? null, ...(net && { place: Number.isSafeInteger(f.place) && f.place >= 0 ? f.place : null }) }
}

function checkItem (it) {
  if (!it || typeof it !== 'object' || !HASH.test(it.infoHash) || !str(it.name, SNAPSHOT_LIMITS.name) || !STATES.has(it.state)) return null
  if (it.state === 'resolving') {
    if (!num(it.since)) return null
    return { infoHash: it.infoHash, name: it.name, state: 'resolving', since: it.since, background: it.background === true, files: [] }
  }
  if (!Array.isArray(it.files) || it.files.length > SNAPSHOT_LIMITS.files) return null
  const net = typeof it.net === 'string' && NET_ID.test(it.net) ? it.net : null
  const files = it.files.map(f => checkFile(f, net))
  if (files.some(f => !f)) return null
  for (const k of ['peers', 'down', 'up', 'have', 'length', 'more']) if (!num(it[k])) return null
  if (!(it.eta == null || num(it.eta))) return null
  return { infoHash: it.infoHash, name: it.name, state: it.state, peers: it.peers, down: it.down, up: it.up, have: it.have, length: it.length, eta: it.eta ?? null, more: it.more, files, ...(net && { net }) }
}

/**
 * The bridge's list, checked: right types, within the caps. null when anything is off. The bridge sends
 * every torrent it fetches, however many, and all are kept: only the drawing is capped (MAX_GROUPS).
 */
export function checkSnapshot (raw) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.items)) return null
  if (!num(raw.at) || !num(raw.down) || !num(raw.up) || !num(raw.held)) return null
  const items = raw.items.map(checkItem)
  if (items.some(i => !i)) return null
  return { at: raw.at, streamFirst: raw.streamFirst === true, starved: raw.starved === true, quiet: raw.quiet === true, down: raw.down, up: raw.up, held: raw.held, items }
}

/** Why background work (covers, file details) waits: 'stopped', 'stream' or null. */
export const blocked = snap => snap?.quiet ? 'stopped' : snap?.streamFirst ? 'stream' : null

/** The user paused this file in the bridge (the player then says so instead of reloading). */
export const heldFor = (snap, hash, idx) =>
  !!snap?.items.some(it => it.infoHash === hash && it.files.some(f => f.index === idx && f.status === 'paused'))

export const WHY = { watching: 'watching', warm: 'warm', keep: 'keep', peek: 'reading tags', metadata: 'getting file details' }
export const whyWord = why => WHY[why] || ''

export const NOTE = {
  stream: 'covers and file details wait while something plays.',
  stopped: 'stopped. covers and file details wait until you resume.'
}

/** "1 min left", "2 h 5 min left", '' when unknown. */
export function etaWords (secs) {
  if (!num(secs)) return ''
  if (secs < 60) return `${Math.max(1, Math.round(secs))} s left`
  const m = Math.round(secs / 60)
  if (m < 60) return `${m} min left`
  const h = Math.floor(m / 60); const r = m % 60
  return r ? `${h} h ${r} min left` : `${h} h left`
}

// "54 of 129 MB": decimal units, the same for both numbers
function ofBytes (have, len) {
  const units = [[1e12, 'TB'], [1e9, 'GB'], [1e6, 'MB'], [1e3, 'KB']]
  const [d, u] = units.find(([d]) => len >= d) || [1, 'B']
  const f = n => { const v = n / d; return v >= 100 || d === 1 ? v.toFixed(0) : String(Math.round(v * 10) / 10) }
  return `${f(have)} of ${f(len)} ${u}`
}

const pct = (have, len) => len ? Math.floor(have / len * 100) : 100

function fileText (f, stopped) {
  if (f.status === 'paused') return 'paused'
  if (stopped) return `${pct(f.have, f.length)}% · ${ofBytes(f.have, f.length)} · ${stopped}`
  if (f.status === 'waiting') return 'waiting for the stream'
  const parts = [`${pct(f.have, f.length)}%`, ofBytes(f.have, f.length)]
  if (f.why !== 'peek') {
    if (f.down > 0) { parts.push(fmtSpeed(f.down)); const e = etaWords(f.eta); if (e) parts.push(e) } else parts.push('waiting for peers')
  }
  return parts.join(' · ')
}

/** An action key on a button: `op|hash|idx` (idx empty for the whole torrent). */
export const actionKey = (op, hash, idx = null) => `${op}|${hash}|${idx ?? ''}`
export function actionOf (key) {
  const [op, hash, idx, ...rest] = String(key).split('|')
  if (rest.length || !['pause', 'resume'].includes(op) || !HASH.test(hash || '')) return null
  if (idx === '' || idx === undefined) return { op, hash, idx: null }
  return /^\d+$/.test(idx) ? { op, hash, idx: Number(idx) } : null
}

const nameOf = p => p.split('/').pop() || p

const ordinal = n => n + (n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th')

// "arriving", "in line" or the reason, for a file from a network
function netFileText (f, stopped, person) {
  const got = `${pct(f.have, f.length)}% · ${ofBytes(f.have, f.length)}`
  if (f.status === 'paused') return 'paused'
  if (stopped || f.status === 'stopped') return `stopped · ${got}${stopped ? ' · ' + stopped : ''}`
  if (f.status === 'failed') {
    if (person && f.why === 'refused') return 'Refused by that person.'
    const why = Object.hasOwn(NET_WHYS, f.why) ? NET_WHYS[f.why] : 'it could not be fetched'
    return `${why[0].toUpperCase()}${why.slice(1)}.${NET_ENDED.has(f.why) ? '' : ' Mote tries again later.'}`
  }
  if (f.status === 'queued') return f.place == null ? 'in line' : f.place ? `in line, ${ordinal(f.place)}` : 'next in line'
  if (f.status === 'asking') return 'asking…'
  if (f.status === 'waiting') return `waiting · ${got}`
  const e = f.down > 0 ? etaWords(f.eta) : ''
  return ['arriving', got, f.down > 0 ? fmtSpeed(f.down) : '', e].filter(Boolean).join(' · ')
}

function groupOf (it, title, motes, stopped, asked, netName, netRefused) {
  const name = it.name || title?.(it.infoHash) || it.infoHash.slice(0, 12)
  if (it.state === 'resolving') {
    return { key: 't:' + it.infoHash, hash: it.infoHash, name, line: `${asked ? asked + ' · ' : ''}${whyWord('metadata')} · ${stopped || it.since + ' s'}`, action: null, label: '', more: '', files: [] }
  }
  const refused = it.net ? netRefused?.(it.net) : null
  const files = it.files.map(f => {
    const op = f.why === 'peek' ? null : f.status === 'paused' ? 'resume' : 'pause'
    return {
      key: `f:${it.infoHash}:${f.index}`,
      idx: f.index,
      name: nameOf(f.path),
      why: it.net ? '' : whyWord(f.why), // a network's file says where it stands instead
      text: it.net ? netFileText(f, stopped, !!refused) : fileText(f, stopped),
      ...(refused?.sharers && f.status === 'failed' && f.why === 'refused' && !stopped && { only: true }),
      fraction: f.length ? f.have / f.length : 1,
      action: op && actionKey(op, it.infoHash, f.index),
      label: op || ''
    }
  })
  const ctl = it.files.filter(f => f.why !== 'peek')
  const op = !ctl.length ? null : ctl.every(f => f.status === 'paused') ? 'resume' : 'pause'
  // the peers as everywhere else on the page: your other Mote is not a stranger (stages.js peersOf)
  const m = motes?.(it.infoHash) || null
  const p = peersOf(it.peers, m?.fromMotes, m?.giving)
  const line = it.net ? [['from networks', netName?.(it.net)].filter(Boolean).join(' · ')] : [fmtSpeed(it.down) + ' down', fmtSpeed(it.up) + ' up', peersText(p.peers, p.mote ? (m.name || '') : null)]
  if (it.state !== 'live') line.push(it.state)
  if (stopped) line.splice(0, line.length, stopped) // nothing goes in or out, and that is not for want of peers
  if (asked) line.unshift(asked)
  return {
    key: 't:' + it.infoHash,
    hash: it.infoHash,
    ...(it.net && { net: it.net }),
    name,
    line: line.join(' · '),
    action: op && actionKey(op, it.infoHash),
    label: op || '',
    more: it.more ? `and ${it.more} more ${it.more === 1 ? 'file' : 'files'}` : '',
    files
  }
}

/**
 * The panel: a group per torrent, a row per file. title(hash) names a torrent the bridge sent without a
 * name (a magnet still resolving) from the library. motes(hash) -> { fromMotes (`/state`), giving
 * (stages.js moteWatch), name (remotes.js lenderName) } or null: one of your other Motes is not counted
 * as a peer, and is named while it gives pieces. closed: why the bridge lets no torrent out at all ({ word, text, own: the owner
 * stopped it }, gate.js closedNow) or null: pause and resume of a file stay, and none of them lifts it.
 * asked(hash): whom it is fetched for (wants.js forWhom), or ''. netName(id): a network's name, said only while there are several.
 * netRefused(id): for a network of persons where Mote makes the name, { sharers: some give only to those who share, and nothing is shared }.
 */
export function panelModel (snap, { title, motes, closed = null, asked, netName, netRefused } = {}) {
  if (!snap) return null
  const groups = snap.items.slice(0, MAX_GROUPS).map(it => groupOf(it, title, motes, closed?.word, asked?.(it.infoHash), netName, netRefused))
  const fetching = snap.items.some(it => it.state === 'resolving' || it.files.some(f => f.status !== 'paused' && f.why !== 'peek'))
  const rest = snap.items.length - groups.length
  return {
    empty: groups.length === 0,
    more: rest ? `and ${rest} more ${rest === 1 ? 'torrent' : 'torrents'}` : '',
    note: closed ? closed.own ? '' : closed.text : NOTE[blocked(snap)] || '',
    stopAll: fetching && !closed,
    resumeAll: !closed && (snap.quiet || snap.held > 0),
    groups
  }
}
