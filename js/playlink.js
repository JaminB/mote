// Play links (bridge 0.10, bridge/API.md "Play links"): a code that lets one device of the owner's also fetch
// what this computer has downloaded, once, within 10 minutes. Every sentence of both sides, and why a torrent does
// not come from another Mote (`/state` `fromMotes.why`, a later bridge). Pure: app.js asks the bridge and draws.
//
// The key ("p" and 32 hex) goes to this page's own bridge only (POST /remotes/play), never to POST /remotes: that
// would put it in a request's path in the clear, and the bridge that made it voids it for that.
import { onStep, thisMote } from './otherstep.js'
import { cleanName } from './remotes.js'

export const TEXT = {
  newLink: 'new link',
  make: 'make the link',
  box: 'can play from here',
  boxNote: 'One device of yours that opens this code within 10 minutes may also fetch what this computer has already downloaded, on your home network and over Tailscale. It can do so until you remove it, under sharing. It can see which parts of which films this computer has.',
  listOnly: 'A link shows this bridge’s list to whoever has it, until you revoke it.',
  notHere: 'Only Mote opened on this computer itself can make a code that may also play from here.',
  codes: 'codes that play from here',
  full: '8 codes are open or belong to a device that can still play from here. Revoke one to make room.',
  qr: 'The first device that opens this code gets in, so show it only to yours. It needs bridge 0.10 or newer.',
  qrStep: onStep('', '', 'open this code in Mote', 'your other device'),
  gone: 'That code is over.',
  mine: 'it is mine',
  remove: 'remove',
  isNew: 'new',
  region: 'A device used your code',
  revokeOpen: 'Nobody can use it after this.',
  revoked: 'Code revoked',
  connectAsk: 'connect and play from it?',
  consent: 'This device will be able to see that computer’s list and play from what it has downloaded, until that computer removes this device. That computer can see which parts of which films this device fetches from it; this device can see which parts of which films it has.',
  once: 'The code works for one device, once.',
  turnsOn: 'This also turns on “play from your other Motes” on this device.',
  cannotHere: 'This device can see the list, but cannot play from other Motes yet.',
  busy: 'Connecting… This can take up to half a minute.',
  tooOld: 'This code needs bridge 0.10 or newer on this device too.',
  notOwn: 'Only Mote opened on the device that runs the bridge can use this code.',
  unsaved: 'Connected, but “play from your other Motes” could not be turned on. Turn it on under settings, network.',
  staysOn: '“play from your other Motes” is on now on this device. You can turn it off under settings, network.',
  sameAsk: 'remove the old entry?',
  howAsk: 'how to allow it'
}

const plain = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const KEY = /^p[0-9a-f]{32}$/
const ID = /^k[0-9a-f]{7}$/
const STATES = new Set(['open', 'used', 'expired', 'void'])

// on the computer a code came from. name: its name, '' where unknown
const there = (name, press, path = 'devices, sharing') => onStep(name, path, press, 'the other computer')
const newCode = name => there(name, 'press “new link” and tick “can play from here”')

/** Is this a play link's key? */
export const isPlayKey = key => typeof key === 'string' && KEY.test(key)

/** GET /share `plays` -> [{ id, key ('' when not told), made, state, left }], or null: this bridge has none (before 0.10). */
export function playsOf (share) {
  if (!Array.isArray(share?.plays)) return null
  return share.plays.slice(0, 64).filter(p => plain(p) && ID.test(p.id) && STATES.has(p.state)).map(p => ({
    id: p.id,
    key: p.state === 'open' && isPlayKey(p.key) ? p.key : '',
    made: Number.isSafeInteger(p.made) ? p.made : 0,
    state: p.state,
    left: Number.isSafeInteger(p.left) && p.left > 0 ? p.left : 0
  }))
}

/** The play link a request just made: the open one that was not there before. */
export const madeNow = (before, after) => (playsOf(after) || []).find(p => p.state === 'open' && !(playsOf(before) || []).some(b => b.id === p.id)) || null

/** How long an open code still works. secs: `left` less the time since it was read. */
export const leftWords = secs => secs >= 60 ? `${Math.ceil(secs / 60)} min left` : secs > 0 ? 'less than a minute left' : 'over'

/**
 * Must GET /nearby be read again for the notice of a new device? fresh: the events stream's count of them; pairs:
 * checkNearby's, or none yet. A read that failed must not lose the notice.
 */
export const pairsDue = (fresh, pairs) => fresh > 0 && !(pairs || []).some(p => p.isNew)

/**
 * When each code was first seen as used, and whether the devices were read since: only then does a used code without
 * its device mean that the device was removed. seen(plays, now): after each read of the share; read(at): a read of the
 * devices that began at `at` arrived; knows(id).
 */
export function usedCodes () {
  const used = new Map(); let readAt = 0
  return {
    seen (plays, now) { for (const p of plays || []) if (p.state === 'used' && !used.has(p.id)) used.set(p.id, now) },
    read (at) { if (at > readAt) readAt = at },
    knows: id => used.has(id) && readAt > used.get(id)
  }
}

/** Seconds since the answer that is shown was asked for; a failed read since then changes nothing. */
export const sinceRead = (readAt, now) => readAt > 0 ? Math.max(0, Math.floor((now - readAt) / 1000)) : 0

/**
 * A code's row. pairs: checkNearby's (a pair's `via` names the code that made it); since: seconds since the share
 * was read; known: the devices were read after the code was used (usedCodes). -> { state, text, act: 'revoke' (it takes something away) | 'remove' (only the line), pair: the device or null,
 * unsure: used, by a device not known yet }
 */
export function playRow (p, pairs = [], since = 0, known = true) {
  const pair = pairs.find(x => x.via === p.id) || null
  if (pair) return { state: 'used', text: `used by ${pair.name}`, act: 'revoke', pair }
  const left = p.left - since
  if (p.state === 'open' && left > 0) return { state: 'open', text: `for one device, once · ${leftWords(left)}`, act: 'revoke', pair }
  if (p.state === 'used' && !known) return { state: 'used', text: 'used', act: 'revoke', pair, unsure: true }
  if (p.state === 'used') return { state: 'used', text: 'used · that device was removed', act: 'remove', pair }
  if (p.state === 'void') return { state: 'void', text: 'ended: the bridge was started again, or its key was sent over the network unprotected', act: 'remove', pair }
  return { state: 'expired', text: 'ran out before a device used it', act: 'remove', pair }
}

/** What the revoke dialog says. links: this bridge has ordinary links too, and nobody knows which device holds one. */
export function revokeWords (row, links = false) {
  if (!row.pair && !row.unsure) return TEXT.revokeOpen
  const who = row.pair ? row.pair.name : 'The device that used it'
  return `${who} can no longer play from here, and the access this code gave it ends at once.${links ? ` If it also has an ordinary link, it still sees the list until you revoke that link.` : ''}`
}

/** Why a code or link could not be revoked. status: null when nothing answered. */
export function revokeError (status) {
  if (status === 404) return 'It is gone already.'
  return `${status == null ? 'The bridge did not answer' : 'The bridge could not do it'}, so it may still work. Look at the list, and try again.`
}

/** What "it is mine" starts, for a pair that offered the other direction (`back`): said wherever that button is. */
export const backLine = p => `This Mote ${p.stream ? 'plays from it' : 'sees its list'} once you say it is yours.`

/** The lasting notice of a device that came in with a code, or null. The oldest first; the asking card (promptOf) goes before it. */
export function newPairNotice (n) {
  const list = (n?.pairs || []).filter(p => p.isNew)
  if (!list.length) return null
  const p = list.reduce((a, b) => b.made < a.made ? b : a)
  return {
    pid: p.pid,
    name: p.name,
    ip: p.ip,
    // no code of this Mote made it: this one opened the other's, and the page that did was closed before it said how it went
    title: p.via === null ? `${p.name} can play from here` : `${p.name} used your code`,
    // a bridge that keeps whose a device is (0.12) asks that, in place of "it is mine"
    ask: p.knows === true,
    text: p.knows
      ? `It can see this Mote’s library${p.stream ? ' and play what is downloaded here' : ''}. Whose is it?`
      : p.via === null
        ? 'It can see this Mote’s library and play from here, since you opened its code. If it is not yours, unlink it.'
        : `It can see this Mote’s library${p.stream ? ' and play what is downloaded here' : ''}, until you unlink it.${p.back ? ' ' + backLine(p) : ''} If it is not yours, unlink it.`,
    back: p.back === true,
    stream: p.stream === true,
    count: list.length > 1 ? `1 of ${list.length}` : ''
  }
}

const ADDRESS = 'That computer is on no network this device is on.'

/**
 * What is to be done after codeError's words -> steps, at most two. name: of the computer the code came from; mine: this one's.
 */
export function codeSteps (status, why = '', error = '', { name = '', mine = '' } = {}) {
  const me = thisMote(mine, 'this device')
  switch (why) {
    case 'used': return [there(name, 'remove devices you do not know, then “new link”')]
    case 'expired': case 'void': case 'refused': case 'bad': return [newCode(name)]
    case 'full': return [there(name, 'press “remove” on one device')]
    case 'no': return [there(name, ['under “blocked”, press “unblock” beside ', me])]
    case 'unreachable': return [there(name, 'press “share this bridge’s list” if sharing is off')]
    case 'lost': return [there(name, ['remove ', me, ' if listed, then “new link”'])]
  }
  return status === 403 && /address/.test(String(error || ''))
    ? [onStep('', '', 'join its home network, or turn on Tailscale', 'this device'), there(name, 'turn on Tailscale, if this device is away', '')]
    : []
}

/** Why a play link did not connect, in words. why: the bridge's word for it (POST /remotes/play). */
export function codeError (status, why = '', error = '', addr = '') {
  switch (why) {
    case 'used': return 'That code was used already. It works for one device, once. If you just used it here, look under devices, then libraries.'
    case 'expired': return 'That code ran out: it works for 10 minutes.'
    case 'void': return 'That code was ended: the bridge that made it was started again, or its key was sent over the network unprotected.'
    case 'full': return 'The other computer allows 16 devices already. Open this code again once one is removed.'
    case 'no': return 'The other computer does not let this device in: this device is blocked, or the code is from this very device.'
    case 'refused': return 'The other computer does not know that code. It may have been revoked, or its bridge is older than 0.10.'
    case 'busy': return 'Too many wrong codes came from here. Try again in a few minutes.'
    case 'unreachable': return `No answer${addr ? ` at ${addr}` : ''}. Both need one home network, or Tailscale on both.`
    case 'bad': return 'What answered is not the bridge that made this code.'
    case 'lost': return 'The last step did not finish, and the other computer may have let this device in.'
  }
  const e = String(error || '')
  if (status === 0) return 'This needs the bridge on this device.'
  if (status == null) return 'The bridge on this device stopped answering. Look under devices, then libraries, before you open the code again: it may have connected.'
  if (status === 403 && /address/.test(e)) return ADDRESS
  if (status === 403) return TEXT.notOwn
  if (status === 404 || status === 405) return TEXT.tooOld
  if (status === 409) return 'This bridge already remembers 8 others. Remove one first, then open this code again.'
  if (status === 400) return 'That is not a code from a bridge.'
  return 'This bridge could not begin to connect. The code was not used: open it again.'
}

/** The dialog for a play link: what the press agrees to. available, on: play from your other Motes on this device (null: not known). */
export function consentLines ({ available, on }) {
  return [TEXT.consent, available === false ? TEXT.cannotHere : on === false ? TEXT.turnsOn : '', TEXT.once].filter(Boolean)
}

/** After connecting: entries this device had for the same computer already. names: theirs. */
export const sameWords = names => `That computer says it is the one this device already knows as ${names.map(n => `“${n}”`).join(' and ')}. ${names.length > 1 ? 'Those entries still show' : 'That entry still shows'} its list, but only the new one can play from it. Remove nothing you are not sure about.`

/**
 * Whose list names this torrent, from the listings the page already holds: null when nobody's does, its name when
 * exactly one does, '' when more than one (or its name is unusable). Lending or not: see remotes.js lenderOf.
 */
export function listerOf (remotes, listings, hash) {
  const h = typeof hash === 'string' ? hash.toLowerCase() : ''
  const who = (remotes || []).filter(r => listings?.get(r.id)?.torrents?.some(t => t.infoHash === h))
  return who.length ? who.length === 1 ? cleanName(who[0].name) : '' : null
}

/**
 * Why a torrent another Mote lists is not played from it: one sentence and at most one press, or null. why: `/state`'s
 * `fromMotes.why`, a word this page knows (bridges before it say none); name: listerOf.
 * -> { text, act: null | { id: 'how' | 'on' | 'again', label } }
 * here: what the line is about is complete on this disk (cache.js completeHere): nothing to say.
 */
export function whyNot (fromMotes, name, here = false) {
  if (here || !plain(fromMotes) || fromMotes.attached === true) return null
  // the one reason that holds for a torrent no list names: a list is what is missing
  if (fromMotes.why === 'no-list') return { text: 'One of your other Motes did not answer, so this device cannot tell whether it has this one.', act: { id: 'again', label: 'try again' } }
  if (name == null) return null
  const who = name || 'your other Mote'; const Who = name || 'Your other Mote'
  switch (fromMotes.why) {
    case 'not-allowed': return { text: `${Who} shares its list with this device but does not let this device play.`, act: { id: 'how', label: 'how to allow it' } }
    case 'off-here': return { text: 'Playing from your other Motes is switched off on this device.', act: { id: 'on', label: 'turn on' } }
    case 'too-big': return { text: 'This torrent is too big to play from another Mote. Playing from peers.', act: null }
    case 'not-held': return { text: `${Who} has not downloaded this one. Playing from peers.`, act: null }
    case 'unreachable': return { text: `${Who} is not answering. Playing from peers.`, act: { id: 'again', label: 'try again' } }
    case 'private': return { text: 'Private torrents are never fetched from another Mote.', act: null }
    case 'old-bridge': return { text: `The bridge on ${who} is too old to play from.`, act: null, steps: [onStep(name, 'settings, bridge', 'press “check for updates”')] }
    case 'no-list': return null // said above, whoever is named
    case 'not-here': return { text: 'This device cannot play from other Motes yet.', act: null }
    default: return null
  }
}

/**
 * What lets this device play from another -> steps. paired: that one lists this one among its devices (a tick is enough);
 * mine: this bridge's name.
 */
export function howSteps (name, { paired = false, mine = '' } = {}) {
  if (paired) return [there(name, ['tick ', thisMote(mine, 'this device'), ' under “My Motes share with each other”'], 'settings, this mote')]
  return [newCode(name), onStep('', '', 'open its code within 10 minutes', 'this device')]
}

/**
 * The Motes "try again" asks: those whose list names the torrent. When a list is missing, every one that is not
 * online, whatever its last list said; all of them when each seems to be, since the bridge says otherwise.
 * status: Map id -> statusOf().
 */
export function againOf (remotes, listings, status, hash, why) {
  const all = remotes || []
  if (why !== 'no-list') return all.filter(x => listings?.get(x.id)?.torrents.some(t => t.infoHash === hash))
  const off = all.filter(x => status?.get(x.id) !== 'online')
  return off.length ? off : all
}
