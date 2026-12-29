// Asking another Mote to download something there: which can be asked, what is sent, and what came of it, with every
// word of it. Pure: app.js fetches (/remotes/<id>/wants; bridge/API.md) and draws. The other side is js/wants.js.
//
// Nothing of it is stored here: what was asked for stands in that Mote's own book, which is read strictly.
import { cleanText } from './remotes.js'
import { readLine, LIMITS } from './wants.js'
import { fmtBytes } from './format.js'

const whole = v => Number.isSafeInteger(v) && v >= 0
export const FILES = 64 // file numbers in one request; the bridge takes no more
const LINES = 128 // in one book
const OPEN = new Set(['wait', 'line', 'details', 'fetching'])
export const isOpen = l => OPEN.has(l.state)

/** GET /remotes/<id>/wants -> { ask, room: { of, left } or null, lines }, the newest first; null for no such answer. */
export function checkBook (json) {
  if (!Array.isArray(json?.wants) || typeof json.ask !== 'boolean') return null
  const r = json.room
  const lines = json.wants.slice(0, LINES).map(x => {
    const l = readLine(x, 'n')
    const f = x?.f ?? null
    return l && (f === null || (Array.isArray(f) && f.length <= FILES && f.every(whole))) ? { ...l, files: f } : null
  }).filter(Boolean)
  return { ask: json.ask, room: whole(r?.of) && whole(r?.left) ? { of: r.of, left: r.left } : null, lines: lines.reverse().sort((a, b) => b.at - a.at) }
}

/* ------------------------------------------------------------------ what is asked for */

/**
 * The parts of an item, one for each torrent: refs of js/disk.js, or a hash alone where nobody knows its files.
 * count(hash): how many files the torrent has, 0 if not known. -> [{ hash, files (null: all of them), len }]
 */
export function partsOf (refs, count = () => 0) {
  if (typeof refs === 'string') return [{ hash: refs, files: null, len: 0 }]
  const by = new Map()
  for (const r of refs || []) { if (!by.has(r.h)) by.set(r.h, new Map()); by.get(r.h).set(r.i, r.l || 0) }
  return [...by].map(([hash, fs]) => {
    const files = [...fs.keys()].sort((a, b) => a - b)
    const all = count(hash) > 0 && files.length >= count(hash)
    return { hash, files: all ? null : files, len: [...fs.values()].reduce((n, l) => n + l, 0) }
  })
}

/** The bodies that ask for them. More than 64 files of one torrent go in several, so that nothing more is fetched than was meant. */
export function askBodies (parts, name, nameOf = () => '') {
  return parts.flatMap(p => {
    const n = cleanText(String((parts.length > 1 && nameOf(p.hash)) || name || nameOf(p.hash) || ''), LIMITS.name) || p.hash
    if (!p.files) return [{ hash: p.hash, name: n, ...(p.len > 0 && { len: p.len }) }]
    const out = []
    for (let i = 0; i < p.files.length; i += FILES) out.push({ hash: p.hash, name: n, files: p.files.slice(i, i + FILES) })
    if (out.length === 1 && p.len > 0) out[0].len = p.len
    return out
  })
}

/* ------------------------------------------------------------------ what came of it */

const RANK = ['no', 'wait', 'line', 'details', 'fetching', 'there']
/**
 * What a book says of an item: the newest requests that cover every file of it, as one, or null when some of it was not
 * asked for. -> { state, why, done, total, at, open: [rid] }
 */
export function thereOf (book, parts) {
  if (!book || !parts.length) return null
  const used = []
  for (const p of parts) {
    const left = p.files && new Set(p.files)
    for (const l of book.lines) {
      if (l.hash !== p.hash) continue
      if (!l.files) { used.push(l); left?.clear(); if (!left) break } else if (left && l.files.some(f => left.has(f))) { used.push(l); for (const f of l.files) left.delete(f) }
      if (left && !left.size) break
    }
    if (left ? left.size : !used.some(l => l.hash === p.hash && !l.files)) return null
  }
  const first = used.reduce((a, b) => RANK.indexOf(b.state) < RANK.indexOf(a.state) ? b : a)
  const known = used.every(l => l.total !== null)
  const sum = k => used.reduce((n, l) => n + l[k], 0)
  return { state: first.state, why: first.why, done: known ? sum('done') : first.done, total: known ? sum('total') : null, at: Math.max(...used.map(l => l.at)), open: used.filter(isOpen).map(l => l.rid) }
}

const NO = {
  refused: n => `not downloaded: ${n}’s owner said no`,
  private: () => 'not downloaded: private torrents are not downloaded for others',
  room: n => `not downloaded: larger than what ${n} allows this device`,
  full: n => `not downloaded: no free room in ${n}’s cache or on its disk`,
  nofiles: () => 'not downloaded: the torrent has no such files',
  nodetails: () => 'not downloaded: no file details found',
  expired: n => `not downloaded: nobody answered on ${n}`,
  removed: n => `no longer on ${n}`,
  cleared: n => `no longer on ${n}: its owner needed the room`,
  off: n => `${n} no longer takes requests from this device`,
  withdrawn: () => 'taken back'
}
const AGAIN = new Set(['refused', 'full', 'nodetails', 'expired', 'removed', 'cleared'])
/** A request in words, for who asked. l: a line of checkBook, or thereOf. -> { words, press: 'back' | 'again' | null, fraction } */
export function askedWords (l, name) {
  const says = (words, press = 'back', fraction = null) => ({ words, press, fraction })
  if (l.state === 'no') return says(NO[l.why](name), AGAIN.has(l.why) ? 'again' : null)
  if (l.state === 'there') return says(`there · on ${name}`, null)
  if (l.state === 'wait') return says(`asked · waiting for a yes on ${name}`)
  if (l.why === 'held') return says(`asked · ${name} is not downloading now`)
  if (l.state === 'line') return says('asked · in line')
  if (l.state === 'details') return says('asked · getting file details')
  const f = l.total ? l.done / l.total : null
  return says(`downloading on ${name}${f === null ? '' : ` · ${Math.floor(100 * l.done / l.total)} %`}`, 'back', f)
}

/** The same under an item, where several Motes can be asked: it always says which. */
export const namedWords = (words, name, many) => many && !words.includes(name) ? `${name}: ${words}` : words

/** Why a request did not go through. e: the error of a call (bridge.js): { status, message, why }. */
export function thereError ({ status = 0, message = '', why = '' } = {}, name = '') {
  if (status === 429 && why === 'open') return `Too many requests are open on ${name}.`
  if (status === 429 && why === 'burst') return 'Too many requests at once. Try again in a minute.'
  if (status === 429) return `${name} is busy. Try again in a moment.`
  if (status === 403) return `${name} no longer takes requests from this device.`
  if (status === 409 && message === 'private') return 'Private torrents are not downloaded for others.'
  if (status === 404) return `${name} is no longer connected.`
  if (status === 502 && message === 'unreachable') return `${name} is not reachable now.`
  return `${name} did not take the request.`
}

/* ------------------------------------------------------------------ the choice */

/**
 * The Motes that can be asked, in the order of the devices view. here: this bridge can ask (`remotes.asks` of /state);
 * remotes: GET /remotes; listings, status, books: by their id. Only one that allowed this device, whose own list says
 * that it may ask (`fetch`). -> [{ id, name, reach, asks, room, book }]
 */
export function askable ({ here = false, remotes = [], listings, status, books }) {
  if (!here) return []
  return remotes.filter(x => x.via === 'nearby' && listings.get(x.id)?.fetch === true).map(x => {
    const book = books.get(x.id) || null
    return { id: x.id, name: x.name, reach: status.get(x.id) === 'online', asks: book?.ask === true, room: book?.room || null, book }
  })
}

const SHOWN = 3
/**
 * The lines of a choice that ask another Mote, below warm and keep. motes: askable(); parts: partsOf(); all: past the
 * first three too. -> [{ id: 'on:<id>' | 'back:<id>' | 'onMore', mote, label, detail, disabled }]
 */
export function thereLines (motes, parts, { all = false } = {}) {
  if (!parts?.length) return []
  const line = m => {
    const at = thereOf(m.book, parts)
    const says = (id, label, detail, disabled = false) => ({ id: `${id}:${m.id}`, mote: m.id, label, detail, disabled })
    const label = `download on ${m.name}`
    if (!m.reach) return says('on', label, `${m.name} is not reachable now`, true)
    if (at?.open.length) return says('back', `take back from ${m.name}`, askedWords(at, m.name).words)
    if (at?.state === 'there') return says('on', label, askedWords(at, m.name).words, true)
    return says('on', label, [m.asks ? 'asks its owner first' : m.book && 'starts there at once', m.room && `${fmtBytes(m.room.left)} left`].filter(Boolean).join(' · '))
  }
  const list = motes.map(line)
  return all || list.length <= SHOWN ? list : [...list.slice(0, SHOWN), { id: 'onMore', mote: null, label: 'another Mote…', detail: `${list.length - SHOWN} more`, disabled: false }]
}

/** The one link on an item's page, beside warm and keep, or null: it asks at once with one Mote, else it opens the choice. */
export function thereLink (motes, parts) {
  const free = thereLines(motes, parts, { all: true }).filter(l => l.id.startsWith('on:') && !l.disabled)
  if (!free.length) return null
  return motes.length === 1 ? { ...free[0], mode: null } : { id: 'onAny', mote: null, mode: null, label: 'download on…', detail: '', disabled: false }
}

/**
 * What to know before the press: the first time for a Mote (its book is empty), and always while this device's own
 * torrents leave through a VPN or a proxy, or are stopped. way: wayOf (wants.js); closed: they are stopped. '' for nothing.
 */
export function askNote (motes, { way = 'direct', closed = false } = {}) {
  const on = motes.filter(m => m.reach)
  if (!on.length) return ''
  const who = on.length === 1 ? on[0].name : ''
  const own = `${who || 'It'} downloads over its own connection${way === 'vpn' ? ', not through this device’s VPN' : way === 'proxy' ? ', not through this device’s proxy' : ''}.`
  const first = on.some(m => m.book && !m.book.lines.length)
  if (!first && way === 'direct' && !closed) return ''
  return first ? `${who ? who + '’s' : 'The other Mote’s'} owner sees what you ask for. ${own}` : who ? own : own.replace('It', 'The other Mote')
}

export const TEXT = {
  title: 'asked there',
  asked: name => `Asked ${name} to download it.`,
  back: 'Taken back.',
  press: { back: 'take back', again: 'ask again' },
  left: r => `${fmtBytes(r.left)} of ${fmtBytes(r.of)} left for this device`
}

/** When to look at a book again, in ms: soon while something runs that somebody looks at. */
export const lookEvery = ({ open = false, watching = false } = {}) => watching ? open ? 3000 : 10000 : open ? 30000 : 120000
