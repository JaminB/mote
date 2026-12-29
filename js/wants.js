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
function readLine (x, name) {
  const rid = get(x, 'rid'); const hash = get(x, 'h'); const state = get(x, 'state'); const why = get(x, 'why') ?? null
  if (!RID.test(rid) || !HASH.test(hash) || !STATES.get(state)?.includes(why)) return null
  const done = num(get(x, 'done')); const total = get(x, 'total') ?? null
  if (total !== null && (!whole(total) || done > total)) return null
  return { rid, hash, state, why, name: text(get(x, name), LIMITS.name), done, total, at: num(get(x, 'at')) }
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
  room: 'space it may use',
  noLimit: 'no limit',
  elsewhere: 'This can be changed only on the computer Mote runs on.',
  answerThere: 'Answer on the computer Mote runs on.',
  later: 'Starts when torrents run again.',
  left: 'still here from an earlier request',
  see: 'see',
  allowed: name => `${name} can download on this Mote`,
  stopped: name => `${name} can no longer download here`,
  removed: 'Removed',
  taken: 'It is yours now',
  over: 'That request is over.'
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

/**
 * The notice that something was downloaded here, or null. view: checkWants; seen: how many of the new ones this page has
 * shown already, for one that may not tell the bridge. It waits until nothing covers the page and needs no answer.
 * -> { who, n, title, text }
 */
export function noticeOf (view, { fullscreen = false, film = false, seen = 0 } = {}) {
  const n = view?.new || 0
  if (n <= seen || fullscreen || film) return null
  const began = view.rows.filter(l => l.state !== 'wait' && l.why !== 'withdrawn').slice(0, n)
  if (!began.length) return null
  const { who } = began[0]
  const more = began.some(l => l.who !== who)
  return { who, n, title: more ? `${who} and others download on this Mote` : `${who} downloads on this Mote`, text: `${n} since you last looked` }
}

/**
 * The question of a device whose owner wants to be asked each time, or null: one at a time, the oldest first, never over a
 * film in full screen. own: this page is on the computer Mote runs on; closed: no torrent runs now. -> { rid, who, title, said, size, later, more,
 * buttons: ['no', 'allow'], or [] where it cannot be answered }
 */
export function questionOf (view, { fullscreen = false, own = false, closed = false } = {}) {
  const waits = view?.rows.filter(l => l.state === 'wait') || []
  const l = waits.at(-1)
  if (!l || fullscreen) return null
  return {
    rid: l.rid,
    who: l.who,
    title: `${l.who} asks to download here`,
    said: nameWords(l),
    size: l.len ? fmtBytes(l.len) : '',
    later: closed ? TEXT.later : '',
    more: waits.length > 1 ? `and ${waits.length - 1} more` : '',
    buttons: own ? ['no', 'allow'] : []
  }
}

/** How torrents leave this Mote now, by its gate (gate.js), for the sentence below. */
export const wayOf = g => !g ? 'direct' : g.proxy || g.way === 'proxy' ? 'proxy' : g.hold || g.way === 'vpn' ? 'vpn' : 'direct'
const UNDER = { direct: 'under its own address', vpn: 'through your VPN', proxy: 'through your proxy' }

/** What a limit for one device can be; the bridge takes nothing else. */
export const ROOMS = [5, 10, 20, 50, 100, 200].map(n => n * GIB)
export const roomChoices = () => [{ value: '', label: TEXT.noLimit }, ...ROOMS.map(n => ({ value: String(n), label: fmtBytes(n) }))]

/**
 * What a connected device may ask this Mote for, under its row, or null for one that came with a code and was not
 * acknowledged yet. pair: a pair of checkNearby; own: this page is on the computer Mote runs on; way: wayOf.
 * -> { box: { on, label }, sentence, locked, more: null or { ask: { on, label }, room: { value, label, choices } } }
 */
export function pairFetchRow (pair, { own = false, way = 'direct' } = {}) {
  if (pair.isNew) return null
  const each = pair.fetch && pair.fetchAsk
  return {
    box: { on: pair.fetch, label: TEXT.box },
    sentence: `${each ? `Whatever torrent ${pair.name} chooses waits for your yes.` : `Whatever torrent ${pair.name} chooses then starts here at once, without asking you.`} This Mote joins those torrents ${UNDER[way]} and uploads while it downloads. They use free room in this Mote’s cache. They never push out anything you keep, are watching or have not watched yet. Old things you have watched may go to make room. Everything it asks for is listed under “${TEXT.title}”.`,
    locked: own ? '' : TEXT.elsewhere,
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
