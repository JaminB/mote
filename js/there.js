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

/**
 * The bodies that ask for them. More than 64 files of one torrent go in several, so that nothing more is fetched than was
 * meant. many: the item has several torrents, each with a name of its own.
 */
export function askBodies (parts, name, nameOf = () => '', many = parts.length > 1) {
  return parts.flatMap(p => {
    const n = cleanText(String((many && nameOf(p.hash)) || name || nameOf(p.hash) || ''), LIMITS.name) || p.hash
    if (!p.files) return [{ hash: p.hash, name: n, ...(p.len > 0 && { len: p.len }) }]
    const out = []
    for (let i = 0; i < p.files.length; i += FILES) out.push({ hash: p.hash, name: n, files: p.files.slice(i, i + FILES) })
    if (out.length === 1 && p.len > 0) out[0].len = p.len
    return out
  })
}

/* ------------------------------------------------------------------ what came of it */

const RANK = ['no', 'wait', 'line', 'details', 'fetching', 'there']
// The newest requests for one part: { p, used: [{ l, took }], rest }. took: the files each speaks for (null: all of them),
// rest: those nobody asked for (null: all of them).
function askedOf (book, p) {
  const used = []
  const left = p.files && new Set(p.files)
  for (const l of book.lines) {
    if (l.hash !== p.hash || (!left && l.files)) continue
    const took = left && [...left].filter(f => !l.files || l.files.includes(f))
    if (took && !took.length) continue
    used.push({ l, took })
    if (!left) break
    for (const f of took) left.delete(f)
    if (!left.size) break
  }
  return { p, used, rest: left ? [...left] : used.length ? [] : null }
}
const sub = (p, files) => !files || files.length === p.files?.length ? p : { hash: p.hash, files, len: 0 }
// does a request, or a body that is still to go, ask for nothing but this item?
const inside = (x, parts) => parts.some(p => p.hash === x.hash && (!p.files || (!!x.files && x.files.every(f => p.files.includes(f)))))

/**
 * What a book says of an item, as one, or null when nothing of it was asked for. asked, of, failed: how many of its
 * torrents (of one torrent: files); missing: the parts nobody asked for; again: those that failed and can be asked for
 * again; open: [rid] to take back. larger: something open was asked for as part of more than this item, and is not taken
 * back from here. state, why, done and total are of what did not fail, unless all of it did.
 */
export function thereOf (book, parts) {
  if (!book || !parts.length) return null
  const all = parts.map(p => askedOf(book, p))
  const used = all.flatMap(a => a.used)
  if (!used.length) return null
  const many = parts.length > 1
  const of = many ? parts.length : parts[0].files?.length || 1
  const missing = all.filter(a => !a.rest || a.rest.length).map(a => sub(a.p, a.rest))
  const no = x => x.l.state === 'no'
  const count = (which, files) => many ? all.filter(which).length : of === 1 ? +which(all[0]) : files(all[0])
  const bad = used.filter(no)
  const list = (bad.length < used.length ? used.filter(x => !no(x)) : bad).map(x => x.l)
  const first = list.reduce((a, b) => RANK.indexOf(b.state) < RANK.indexOf(a.state) ? b : a)
  const known = list.every(l => l.total !== null)
  const sum = k => list.reduce((n, l) => n + l[k], 0)
  const open = used.map(x => x.l).filter(isOpen)
  const larger = open.some(l => !inside(l, parts))
  return {
    state: first.state,
    why: first.why,
    done: known ? sum('done') : first.done,
    total: known ? sum('total') : null,
    at: Math.max(...used.map(x => x.l.at)),
    asked: Math.max(1, count(a => !!a.rest && !a.rest.length, a => of - a.rest.length)),
    of,
    failed: count(a => a.used.some(no), a => a.used.filter(no).reduce((n, x) => n + (x.took?.length ?? of), 0)),
    missing,
    again: all.flatMap(a => a.used.filter(x => no(x) && AGAIN.has(x.l.why)).map(x => sub(a.p, x.took))),
    larger,
    open: larger ? [] : open.map(l => l.rid)
  }
}
/** What a press sends: only what the book does not have, or what failed. */
export function toAsk (at, parts) {
  if (!at) return parts
  const some = [...at.missing, ...at.again]
  return some.length || at.state !== 'no' ? some : parts
}
/** Bodies that are still to go (app.js sends them on), for this item alone. */
export const queuedOf = (queue, parts) => (queue || []).filter(b => inside({ hash: b.hash, files: b.files || null }, parts))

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
  if (l.state === 'there') return says(`on ${name}`, null)
  if (l.state === 'wait') return says(`asked · waiting for a yes on ${name}`)
  if (l.why === 'held') return says(`asked · ${name} is not downloading now`)
  if (l.state === 'line') return says('asked · in line')
  if (l.state === 'details') return says('asked · getting file details')
  const f = l.total ? l.done / l.total : null
  return says(`downloading on ${name}${f === null ? '' : ` · ${Math.floor(100 * l.done / l.total)} %`}`, 'back', f)
}

/**
 * An item's line about one Mote, or null. m: askable(), with busy (a press is on its way) and queue (still to go).
 * -> { words, presses: ['back', 'again'], see: its words lead to that Mote's page }
 */
export function itemWords (m, parts) {
  const at = thereOf(m.book, parts)
  const queued = queuedOf(m.queue, parts).length > 0
  const says = (words, presses = [], see = false) => ({ words, presses, see })
  if (!at && !queued) return null
  if (!m.reach && at?.state !== 'there') return says(`${m.name} is not reachable now`)
  if (!at) return says(`${m.name} takes no more now: asked by itself later`, ['back'])
  if (at.larger) return says(`part of what you asked of ${m.name}`, [], true)
  const { asked, of, failed } = at
  const good = asked - failed
  let words = askedWords(at, m.name).words
  if (at.state === 'no') words = [asked < of && `${asked} of ${of} asked`, words].filter(Boolean).join(' · ')
  else {
    if (at.state === 'there') words = good < of ? `${Math.max(1, good)} of ${of} on ${m.name}` : words
    else if (asked < of) words = `${asked} of ${of} asked`
    if (failed) words += ` · ${failed} of ${of} not downloaded`
  }
  if (queued) words += ' · the rest goes by itself'
  return says(words, [(at.open.length || queued) && 'back', at.again.length && 'again'].filter(Boolean))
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
  if (status === 409 && message === 'maybe private') return 'This torrent may be private, so nobody was asked.'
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
 * first three too. -> [{ id: 'on:<id>' | 'back:<id>' | 'see:<id>' (its page) | 'onMore', mote, label, detail, disabled }]
 */
export function thereLines (motes, parts, { all = false } = {}) {
  if (!parts?.length) return []
  const lines = m => {
    const at = thereOf(m.book, parts)
    const says = (id, label, detail, disabled = false, more = {}) => ({ id: `${id}:${m.id}`, mote: m.id, label, detail, disabled, ...more })
    const label = `download on ${m.name}`
    if (!m.reach) return [says('on', label, `${m.name} is not reachable now`, true)]
    if (m.busy) return [says('on', label, `asking ${m.name}…`, true)]
    if (at?.larger) return [says('see', `part of what you asked of ${m.name}`, `see all of it on ${m.name}’s page`)]
    const queued = queuedOf(m.queue, parts).length > 0
    const back = (queued || at?.open.length) && says('back', `take back from ${m.name}`, itemWords(m, parts).words)
    const some = at && at.state !== 'no' && toAsk(at, parts).length > 0
    if (back) return [back, !queued && some && says('on', `download the rest on ${m.name}`, `${at.of - at.asked + at.failed} of ${at.of}`, false, { again: !at.missing.length })].filter(Boolean)
    if (some) return [says('on', `download the rest on ${m.name}`, itemWords(m, parts).words, false, { again: !at.missing.length })]
    if (at?.state === 'there') return [says('on', label, 'already there', true)]
    return [says('on', label, [m.asks ? 'asks its owner first' : m.book && 'starts there at once', m.room && `${fmtBytes(m.room.left)} left`].filter(Boolean).join(' · '))]
  }
  const more = all || motes.length <= SHOWN ? 0 : motes.length - SHOWN
  const list = (more ? motes.slice(0, SHOWN) : motes).flatMap(lines)
  return more ? [...list, { id: 'onMore', mote: null, label: 'another Mote…', detail: `${more} more`, disabled: false }] : list
}

/** The one link on an item's page, beside warm and keep, or null: it asks at once with one Mote, else it opens the choice. */
export function thereLink (motes, parts) {
  const free = thereLines(motes, parts, { all: true }).filter(l => l.id.startsWith('on:') && !l.disabled && !l.again) // what only failed has its press beside the words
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
  const by = way === 'vpn' ? ', not through this device’s VPN' : way === 'proxy' ? ', not through this device’s proxy' : ''
  const first = on.some(m => m.book && !m.book.lines.length)
  if (!first && way === 'direct' && !closed) return ''
  const who = on.length === 1 ? on[0].name : ''
  return [first && (who ? `${who}’s owner sees what you ask for.` : 'Their owners see what you ask for.'), `${who ? `${who} downloads over its` : first ? 'Each downloads over its' : 'The other Motes download over their'} own connection${by}.`].filter(Boolean).join(' ')
}

/** After a request that did not go through: ms until it is sent on by itself, or 0 for never. e: as thereError's */
export const sendAgain = ({ status = 0, message = '', why = '' } = {}) => status === 429 ? (why === 'burst' ? 10000 : why === 'open' ? 30000 : 3000) : status === 502 && message === 'unreachable' ? 10000 : 0

export const TEXT = {
  title: 'asked there',
  asked: name => `Asked ${name} to download it.`,
  some: (name, n, of) => n ? `Asked ${name} for ${n} of ${of}. The rest goes by itself while this page is open.` : `${name} takes no more requests now. It is asked by itself while this page is open.`,
  asking: name => `asking ${name}…`,
  queue: n => `${n} more to ask for: they go by themselves while this page is open`,
  away: name => `${name} is not reachable now`,
  back: 'Taken back.',
  press: { back: 'take back', again: 'ask again' },
  left: r => `${fmtBytes(r.left)} of ${fmtBytes(r.of)} left for this device`
}

const AGAIN_MS = 3000
/**
 * Is a Mote's book to be read now? place: where its words stand on the page now ('' for nowhere), seen: the place it was
 * read for last, open: something shown at this place is not finished there, since: ms since it was last asked. Once when
 * a place is opened, and again only while something is open: that Mote sees each look.
 */
export const lookDue = ({ place = '', seen = '', open = false, since = Infinity } = {}) => !!place && since >= AGAIN_MS && (place !== seen || open)
