// What other Motes ask this one to download, for its owner: what each may, what each asked for and what came of it,
// with every word of it. Pure: app.js fetches (GET /wants, PUT /nearby/pairs/<pid>; bridge/API.md) and draws.
//
// The names in it were given by other devices: they are read strictly, cleaned, and always drawn as text.
import { cleanName, cleanText, day } from './remotes.js'
import { fmtBytes } from './format.js'

const plain = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const get = (o, k) => plain(o) && Object.hasOwn(o, k) ? o[k] : undefined
const whole = v => Number.isSafeInteger(v) && v >= 0
const num = v => whole(v) ? v : 0
const text = (v, max) => typeof v === 'string' ? cleanText(v.slice(0, 4 * max), max) : ''
const RID = /^[0-9a-f]{16}$/
const HASH = /^[0-9a-f]{40}$/
const GIB = 2 ** 30

/** The most the bridge has: 128 of each of 16 devices, and as many taken back. */
export const LIMITS = { rows: 4096, left: 4096, name: 120 }
// the states of a request, and the words that may stand with each
const HELD = [null, 'held']
const STATES = new Map([['wait', [null]], ['line', ['turn', 'held']], ['details', HELD], ['fetching', HELD], ['there', [null]],
  ['no', ['refused', 'private', 'room', 'full', 'nofiles', 'nodetails', 'expired', 'removed', 'cleared', 'off', 'withdrawn']]])

/** One request as both sides have it, or null for one this page does not understand. name: the key of its name. */
export function readLine (x, name) {
  const rid = get(x, 'rid'); const hash = get(x, 'h'); const state = get(x, 'state'); const why = get(x, 'why') ?? null
  if (!RID.test(rid) || !HASH.test(hash) || !STATES.get(state)?.includes(why)) return null
  const done = num(get(x, 'done')); const total = get(x, 'total') ?? null
  if (total !== null && (!whole(total) || done > total)) return null
  const fresh = get(x, 'new') // began since the owner last looked; not every bridge says
  return { rid, hash, state, why, name: text(get(x, name), LIMITS.name), done, total, at: num(get(x, 'at')), ...(typeof fresh === 'boolean' && { new: fresh }) }
}

/** What the events stream says (`_wants`): how many wait for a yes, how many began since the owner looked. null: nothing can be asked of this Mote. */
export const countsOf = v => plain(v) ? { wait: num(get(v, 'wait')), new: num(get(v, 'new')) } : null

/** GET /wants -> { wait, new, rows, left }, the newest request first; null for no such answer. */
export function checkWants (json) {
  const wants = get(json, 'wants'); const left = get(json, 'left')
  if (!Array.isArray(wants) || !Array.isArray(left)) return null
  const rows = wants.slice(0, LIMITS.rows).map(x => {
    const l = readLine(x, 'real')
    const len = get(x, 'len')
    return l && { ...l, who: cleanName(text(get(x, 'who'), 256)) || TEXT.gone, said: text(get(x, 'said'), LIMITS.name), len: whole(len) ? len : null, taken: get(x, 'taken') === true, here: get(x, 'here') === true }
  }).filter(Boolean)
  return {
    ...countsOf(json),
    rows: rows.sort((a, b) => b.at - a.at),
    left: left.slice(0, LIMITS.left).filter(x => HASH.test(get(x, 'h'))).map(x => ({ hash: x.h, name: text(get(x, 'n'), LIMITS.name) || TEXT.noName, bytes: num(get(x, 'bytes')) }))
  }
}

export const TEXT = {
  title: 'asked of this Mote',
  none: 'Nothing yet.',
  gone: 'a device you removed',
  noName: 'a torrent without a name',
  region: 'Downloads for another Mote',
  box: 'can download on this Mote',
  each: 'ask me each time',
  atOnce: 'starts at once, without asking you',
  asks: 'asks you each time',
  room: 'space it may use',
  noLimit: 'no limit',
  elsewhere: 'This can be changed only on the computer Mote runs on.',
  later: 'Starts when torrents run again.',
  left: 'still here from an earlier request',
  see: 'see',
  allowed: name => `${name} can download on this Mote`,
  stopped: name => `${name} can no longer download here`,
  removed: 'Removed',
  taken: 'It is yours now',
  over: 'That request is over.',
  notConnected: 'That device is no longer connected.',
  notRead: 'Nothing was kept: the bridge did not answer.',
  noneAsked: 'Nothing was kept: the bridge does not say which files were asked for.',
  something: 'Something was downloaded on this Mote'
}

/** A torrent's own name once it is known, else what the other device said, as its words. */
export const nameWords = l => l.name || (l.said ? `“${l.said}”` : TEXT.noName)
const percent = ({ done, total }) => total ? ` · ${Math.floor(100 * done / total)} %` : ''

const NO = {
  refused: () => 'you said no',
  private: () => 'not downloaded: it is a private torrent',
  room: who => `not downloaded: larger than what you allow ${who}`,
  full: () => 'not downloaded: no free room in this Mote’s cache or on its disk',
  nofiles: () => 'not downloaded: the torrent has no such files',
  nodetails: () => 'not downloaded: no file details found',
  expired: () => 'not downloaded: nobody answered',
  removed: () => 'removed here',
  cleared: () => 'cleared to make room',
  off: who => `ended: ${who} may no longer ask`,
  withdrawn: who => `taken back by ${who}`
}
/**
 * What came of a request, for the owner. l: a row of checkWants; closed: why no torrent runs at all (gate.js closedNow), or null.
 * -> { words, press }; press: what can be done with it: 'no', 'allow', 'play', 'keep', 'remove'
 */
export function wantWords (l, { closed = null } = {}) {
  const says = (words, ...press) => ({ words, press })
  if (l.state === 'wait') return says('waits for your answer', 'no', 'allow')
  // one taken back is there to be seen, and goes by itself after a day
  if (l.state === 'no') return says(NO[l.why](l.who), ...(l.why === 'withdrawn' ? [] : ['remove']))
  if (l.taken) return says(l.state === 'there' ? 'here · yours now' : `yours now${percent(l)}`, 'play', 'remove')
  if (l.why === 'held') return says(`waits${percent(l)} · ${closed ? 'no torrent runs now' : 'your own watching and downloads go first'}`, 'remove')
  if (l.state === 'line') return says('in line', 'remove')
  if (l.state === 'details') return says('getting file details', 'remove')
  if (l.state === 'fetching') return says(`downloading${percent(l)}`, 'keep', 'remove')
  return says('here', 'play', 'keep', 'remove')
}
/** What a removal takes along: the bytes of a request that go from the cache with it, 0 for a line alone. */
export const goesWith = l => l.here && !l.taken ? l.done : 0
/** When, in a row: the day, as in the lists beside it. */
export const whenLine = (l, words) => [l.who, l.at && day(l.at), words].filter(Boolean).join(' · ')

// what ends with one of these words never began
const NEVER_BEGAN = ['refused', 'private', 'nofiles', 'expired', 'withdrawn']
/**
 * The notice that something was downloaded here, or null. view: checkWants; seen: how many of the new ones this page has
 * shown already, for one that may not tell the bridge. It waits until nothing covers the page and needs no answer.
 * A device is named only where one alone can be meant: by the lines the bridge marks `new`, and where a line is not
 * marked either way, by all that may have begun. -> { who (or null), n, title, text }
 */
export function noticeOf (view, { fullscreen = false, film = false, seen = 0 } = {}) {
  const n = view?.new || 0
  if (n <= seen || fullscreen || film) return null
  const began = view.rows.filter(l => l.state !== 'wait' && !NEVER_BEGAN.includes(l.why))
  const marked = view.rows.filter(l => l.new === true)
  const meant = marked.length && began.every(l => l.new !== undefined) ? marked : began
  if (!meant.length) return null
  const who = meant.every(l => l.who === meant[0].who) ? meant[0].who : null
  return { who, n, title: who ? `${who} downloads on this Mote` : TEXT.something, text: `${n} new download${n === 1 ? '' : 's'} since you last looked` }
}

/**
 * The question of a device whose owner wants to be asked each time, or null: one at a time, the oldest first, never over a
 * film in full screen. own: this page is on the computer Mote runs on, and nowhere else is it asked: a card that cannot be
 * answered could not be closed. closed: no torrent runs now. -> { rid, who, title, said, size, later, more, buttons }
 */
export function questionOf (view, { fullscreen = false, own = false, closed = false } = {}) {
  const waits = view?.rows.filter(l => l.state === 'wait') || []
  const l = waits.at(-1)
  if (!l || fullscreen || !own) return null
  return {
    rid: l.rid,
    who: l.who,
    title: `${l.who} asks to download here`,
    said: nameWords(l),
    size: l.len ? fmtBytes(l.len) : '',
    later: closed ? TEXT.later : '',
    more: waits.length > 1 ? `and ${waits.length - 1} more` : '',
    buttons: ['no', 'allow']
  }
}

/** How torrents leave this Mote now, by its gate (gate.js), for the sentence below. */
export const wayOf = g => !g ? 'direct' : g.proxy || g.way === 'proxy' ? 'proxy' : g.hold || g.way === 'vpn' ? 'vpn' : 'direct'
export const UNDER = { direct: 'under this computer’s address', vpn: 'through your VPN', proxy: 'through your proxy' }

/** What a limit for one device can be; the bridge takes nothing else. */
export const ROOMS = [5, 10, 20, 50, 100, 200].map(n => n * GIB)
export const roomChoices = () => [{ value: '', label: TEXT.noLimit }, ...ROOMS.map(n => ({ value: String(n), label: fmtBytes(n) }))]

/** What the permission means, readable before any press. way: wayOf; own: as below; who: on a device's own row, its name. */
export const introOf = ({ own = false, way = 'direct', who = `a device with “${TEXT.box}”` } = {}) =>
  `What ${who} picks starts here at once, ${UNDER[way]}, unless you tick “${TEXT.each}” for it. Only things you have watched to the end may go to make room.${own ? '' : ' ' + TEXT.elsewhere}`

/**
 * What a connected device may ask this Mote for, under its row, or null for one that came with a code and was not
 * acknowledged yet. pair: a pair of checkNearby; own: this page is on the computer Mote runs on.
 * -> { box: { on, label }, line, locked, more: null or { ask: { on, label }, room: { value, label, choices } } }
 */
export function pairFetchRow (pair, { own = false } = {}) {
  if (pair.isNew) return null
  return {
    box: { on: pair.fetch, label: TEXT.box },
line: pair.fetch ? (pair.fetchAsk ? TEXT.asks : TEXT.atOnce) : '',
    locked: !own,
    more: pair.fetch ? { ask: { on: pair.fetchAsk, label: TEXT.each }, room: { value: pair.fetchRoom ? String(pair.fetchRoom) : '', label: TEXT.room, choices: roomChoices() } } : null
  }
}

/** Whom a torrent is fetched for (`asked` of /state), for "fetching now", or ''. */
export const forWhom = asked => {
  const names = Array.isArray(asked) ? [...new Set(asked.slice(0, 16).map(n => cleanName(text(n, 256))).filter(Boolean))] : []
  return names.length ? 'for ' + names.join(', ') : ''
}

/** Why a change was not taken. */
export const changeError = (status, error = '') => status === 403 ? TEXT.elsewhere : status === 404 ? TEXT.over : error || 'The bridge did not answer.'
/** The same of a change to what a device may: there a 404 is the device that has gone. */
export const mayError = (status, error) => status === 404 ? TEXT.notConnected : changeError(status, error)

/** The files of a torrent (/state) that are here only because another Mote asked: what "keep" keeps, and never more. */
export const askedFiles = files => Array.isArray(files) ? files.flatMap((f, i) => f?.asked === true ? [i] : []) : []
/** Did a button move? was, now: the list's rows, [id, its buttons] in order. A press right after may be meant for another. */
export const rowsMoved = (was, now) => was.some(([id, acts], i) => {
  const at = now.findIndex(r => r[0] === id)
  return at >= 0 && (at !== i || now[at][1] !== acts)
})
