// "connect a device": one code for another Mote and for a phone as the remote, what each side is told, and the answer
// afterwards. Pure: app.js asks the bridge, holds the remote's pairing and draws.
//
// The link is <page>#c=<play>~<pin>~<remote>~<name>. play: a play code as in a join link (playlink.js); pin: which bridge
// made it (GET /share `pin`, bridge 0.11), without which no other direction is offered; remote: a pairing (pad-pair.js),
// or nothing; name: the computer's own, base64url, only for the eye. Whoever opens it uses one half, and the maker drops
// the other. It holds keys: motelink.js takes it out of the address, and it is never a search.
import { onStep } from './otherstep.js'
import { b64uDecode, b64uEncode } from './codec.js'
import { TEXT as BRIDGES, cleanName, isPrivate, isTailscale, joinLink, parseJoin, shareChange, shareLink, shareState } from './remotes.js'
import { pairLink, parsePair } from './pad-pair.js'
import { isPlayKey } from './playlink.js'

const PIN = /^[0-9a-f]{32}$/
const LINK = /#c=([^\s~]+)~([^\s~]*)~([^\s~]*)~([A-Za-z0-9_-]*)/
export const isPin = v => typeof v === 'string' && PIN.test(v)

/* ---- the link ---- */

/**
 * share: GET /share, the very answer that held the key: a pin of another run would fit no bridge; key: a play code's; pair: { room, id, key, h? } or null; name: this computer's.
 * fits(link): does it fit a picture? The name goes first, then the hint where the remote asks. -> the link, or null: this
 * computer has no address for it, or nothing fits.
 */
export function connectLink (base, { share, key, pair = null, name = '' }, fits = () => true) {
  const play = isPlayKey(key) && shareLink('', share, key)?.slice(3)
  if (!play) return null
  const link = { join: parseJoin('#j=' + play), pin: isPin(share.pin) ? share.pin : '', pair }
  return [{ ...link, name }, link, { ...link, pair: pair && { ...pair, h: '' } }].map(l => linkOf(base, l)).find(fits) ?? null
}
/** The link of its parts, as parseConnect gives them. */
export const linkOf = (base, { join, pin, pair, name = '' }) => `${String(base).replace(/#.*$/, '')}#c=${[
  joinLink('', join).slice(3), pin, pair ? pairLink('', pair).slice(3) : '', b64uEncode(new TextEncoder().encode(cleanName(name)))].join('~')}`

export const APP_ID = 'watch.mote.app' // the released app (android/app/build.gradle.kts)
/**
 * What the page gives the browser to open a link in the Android app: Android's `intent:` form with our package, so no other
 * app can be given the code. Never a bare `mote:` address: any app may claim that scheme. The app gets it as a mote: address, all of the
 * code in the fragment, which Android keeps out of its log. No fallback address: it would carry the code to a web server.
 */
export const appLink = link => `intent:${linkOf('', link)}#Intent;scheme=mote;package=${APP_ID};end`

/** A connect link in a text -> { join, pin ('' for none), pair (or null), name }, or null. Nothing of it is guessed: a half that does not hold makes it none. */
export function parseConnect (text) {
  const m = LINK.exec(String(text ?? '').slice(0, 65536))
  if (!m) return null
  const [, play, pin, remote, called] = m
  const join = parseJoin('#j=' + play)
  if (!join || !isPlayKey(join.key) || ![join.ip, join.alt ?? join.ip].every(isPrivate) || joinLink('', join) !== '#j=' + play || (pin && !isPin(pin))) return null
  const pair = remote ? parsePair('#p=' + remote) : null
  if (remote && (!pair || pairLink('', pair) !== '#p=' + remote)) return null
  return { join, pin, pair, name: nameIn(called) }
}
function nameIn (s) {
  try { return cleanName(new TextDecoder('utf-8', { fatal: true }).decode(b64uDecode(s))) } catch { return '' }
}

/* ---- the computer that shows the code ---- */

/**
 * Which other Motes can this one connect -> 'yes' | 'lan' (the page is not on the bridge's own computer) | 'old' (a bridge
 * before 0.11) | 'none' (it cannot share at all).
 */
export function motesHere ({ lan, share, nearby }) {
  if (lan) return 'lan'
  if (share?.available !== true) return 'none'
  return isPin(share.pin) && nearby?.timed === true ? 'yes' : 'old'
}

/**
 * What the press sends, in order: { share, here, meet }, each a body or null. share: sharing on, without a link for the list.
 * here: this computer's name on this network, for 10 minutes; the bridge ends it. meet: where a phone asks for this
 * computer's address, only when the owner ticked the remote (uses.js). facts: { motes, share, nearby, info, remote: ticked and possible }
 */
export function openPlan ({ motes, share, nearby, info, remote }) {
  const yes = motes === 'yes'
  return {
    share: yes && shareState(share) === 'off' ? { ...shareChange(true, share), link: false } : null,
    here: yes && nearby.here ? { here: true, for: 600 } : null,
    meet: remote && info?.settings?.meet === false && !info.locked?.includes?.('meet') ? { meet: true } : null
  }
}

/**
 * What closing the screen takes back -> { code, share, later }. Not while a copied link still works: it is on its way to the
 * other device. over: the code ran out. share: this screen turned sharing on, and nobody came or is on the way. later: somebody
 * asks right now, so it is looked at again when that has ended; else a stranger's request would keep sharing on for good.
 * was: the pids of the pairs before it did; mine: the ids of this Mote's own asks from the screen that may bring the other one back.
 */
export function undo ({ turned, copied, over = false, nearby, was = [], mine = [] }) {
  if (copied && !over) return { code: false, share: false, later: false }
  const came = !!nearby && nearby.pairs.some(p => !was.includes(p.pid))
  const waits = !nearby || nearby.asking.length > 0 || nearby.confirm?.length > 0 || nearby.out.some(o => mine.includes(o.id) && ['wait', 'yes'].includes(o.state))
  return { code: true, share: turned && !came && !waits, later: turned && !came && waits }
}

/**
 * May sharing still go off for a screen closed a while ago? was, now: { ids: of the links and codes, uses: the ticked ones }.
 * Not when the owner made something of it meanwhile; a code that ran out since is no such thing.
 * Two limits: sharing turned off and on again elsewhere leaves no trace here, and a use ticked in another browser is not seen.
 */
export const untouched = (was, now) => now.ids.every(id => was.ids.includes(id)) && now.uses.every(u => was.uses.includes(u))

/**
 * May a link's question come up now? now: the dialog on the screen, or null; from: the only one it may replace, or null: this
 * very link's own that waited for the bridge (waits), or what was open when "look" was pressed.
 * -> 'ask' | 'drop' (what waited was closed) | 'tell' (another dialog is open, whenever it was opened: never in its place)
 */
export const askNow = ({ now, from = null, waits = false }) => now ? now === from ? 'ask' : 'tell' : waits ? 'drop' : 'ask'

export const TEXT = {
  title: 'connect a device',
  help: 'how connecting works',
  starting: 'One moment…',
  scan: onStep('', 'camera', 'scan this code', 'your other device'),
  noCamera: ['No camera? ', 'copy the link', ' for Mote on your other device.'],
  show: 'show the code',
  notEnded: 'The code before could not be ended. It works until its 10 minutes are over.',
  unread: 'The bridge did not say who else can read the list. Try again.',
  putOff: 'Somebody is asking right now. Sharing goes off once that is over, while this page stays open.',
  opens: name => `A link asks to connect ${name || 'another Mote'}.`,
  finds: name => ['Same Wi-Fi? For 10 minutes the other computer finds ', name || 'this one', ' by itself.'],
  findsStep: onStep('', 'settings, this mote', 'press “connect a device”', 'the other computer'),
  notFound: 'This computer is on no home network now, so others do not find it by name.',
  noAsks: 'This Mote takes no requests from others now.',
  takeAsks: 'take requests',
  box: 'Share files with it',
  boxOn: 'It can play what this computer has downloaded, and this one can play from it. Never private torrents.',
  boxOff: 'Both see each other’s lists, but it cannot play from this computer.',
  sent: 'Opened from another app, such as your browser.',
  remoteToo: name => `This phone also becomes a remote for ${name || 'that Mote'}.`,
  remoteIs: name => `This phone is a remote for ${name || 'that Mote'} too.`,
  remoteMissed: 'This phone did not become its remote. For that, show a new code and scan it.',
  openApp: 'open in the Mote app',
  getApp: 'get the app',
  copied: 'Link copied. For a phone as the remote, keep this open until it is connected. Sharing stays on until you turn it off.',
  over: 'This code is over.',
  again: 'new code',
  onlyRemote: 'This code makes a phone the remote of this Mote.',
  remoteNo: 'No phone can become a remote with this code: this Mote has 4 already, or this browser cannot take one.',
  none: 'Nothing can be connected from here now.',
  noAddress: 'This computer is on no network now, so no other device can reach it.',
  lan: 'Another Mote is connected only from Mote opened on the computer that runs the bridge.',
  old: 'To connect another Mote with this code, this computer needs bridge 0.11. Until then: devices, then sharing.',
  noShare: 'This bridge cannot share, so another Mote cannot be connected here.',
  full: '8 codes are open or belong to a device that can still play from here. Remove one under devices, sharing.',
  found: 'found on this network',
  connect: 'connect',
  known: 'connected already',
  noCode: 'The bridge made no code for another Mote.',
  askTurnsOn: '“connect” also turns on “play from your other Motes” here. Those Motes can then see what this one fetches from them.',
  notConnected: 'not connected',
  typeThis: (name, at) => onStep(name, '', `type this code${at ? ` (${at})` : ''}`),
  typeOld: name => `Does ${name} show a code too?`,
  typeOldStep: name => onStep(name, '', 'check that it matches and press “allow”'),
  waiting: name => `Waiting for ${name}`,
  second: name => `One step is left: the same the other way round. Then this Mote plays from ${name} too.`,
  turnsOn: 'This also turns on “play from your other Motes” here.',
  until: 'Until you remove it, on either device.',
  asRemote: 'use it as the remote',
  self: 'This link is from this very Mote.',
  selfStep: onStep('', '', 'open this link', 'your other device'),
  returns: name => `The other way round of what you just connected: ${name} then plays from this Mote too.`,
  returnsList: name => `The other way round of what you just connected: ${name} then sees this Mote’s list too.`,
  back: 'back',
  oldEntry: 'remove the old entry',
  works: 'it works',
  connecting: 'connecting…',
  half: 'This can take up to half a minute.',
  missing: 'connected. one thing is missing',
  waits: 'connected. one press is left',
  tryAgain: 'try again',
  linkedWith: (name, code) => `linked with ${name}${code ? `, ${code}` : ''}`,
  onePress: name => `One press is left, on ${name}. Then this Mote plays from it too.`,
  oldRefuses: name => `The entry “${name}” from before lets this Mote in no more.`,
  oneDone: name => `${name} can play from this Mote.`,
  unasked: name => `${name} can play from this Mote. This Mote could not ask ${name} for the same.`,
  oneWay: name => `${name} can play from this Mote. This Mote does not find ${name}, so it cannot play from it yet.`,
  oneWayStep: name => onStep(name, 'devices, nearby', 'press “make visible for 10 minutes”'),
  leave: 'leave it so',
  another: 'connect another',
  done: 'done'
}

/* ---- the device that opens the link ---- */

/**
 * Which half this device takes -> 'mote' | 'old' (its bridge is before 0.10) | 'lan' (its page is not on the bridge's own
 * computer) | 'wait' (its bridge is being looked for) | 'remote' | 'none'. plays: does its bridge know codes that play.
 */
export function halfFor (link, { bridge, plays, lan, looking, remote }) {
  if (bridge) return lan ? 'lan' : plays ? 'mote' : 'old'
  if (looking) return 'wait'
  return link.pair && remote ? 'remote' : 'none'
}

/** Can this device offer the other direction? share: its own GET /share. */
export const canBoth = (link, share) => !!link.pin && isPin(share?.pin)

/**
 * Whom turning sharing on lets in again beside the new device: links are kept while it is off, and so are the Motes that
 * were connected. -> a sentence, or ''. `link: false` only keeps a first link from being made.
 */
export function comesBack (share, nearby) {
  const n = Array.isArray(share?.links) ? share.links.length : 0
  const who = [...new Set((nearby?.pairs || []).map(p => p.name))]
  const all = [...(n ? [n === 1 ? 'the link you made for the list' : `the ${n} links you made for the list`] : []), ...who]
  if (shareState(share) !== 'off' || !all.length) return ''
  return `This turns sharing on again, also for ${all.length > 1 ? `${all.slice(0, -1).join(', ')} and ${all.at(-1)}` : all[0]}.`
}

/**
 * The one question of a device with a bridge -> { title, lines, box, boxNote, small }. at: the link's address; both: canBoth;
 * tick: the box as it stands; plays: play from your other Motes, { available, on, locked }; sharing: is it on here; back: comesBack();
 * unread: this device's own lists could not be read, so nothing is turned on for the other direction.
 * sent: another app handed the code over; remote: this press also makes the phone its remote.
 */
export function moteAsk ({ name, at = '', both, tick, plays, sharing, back = '', unread = false, sent = false, remote = false }) {
  const who = name || 'that Mote'
  const two = both && tick
  return {
    title: `connect to ${who}?`,
    lines: [
      ...(sent ? [TEXT.sent] : []),
      two
        ? `${name || 'The Mote'}${at ? ` at ${at}` : ''} can then see this Mote’s whole list and play what is downloaded here, and this one can do the same there.`
        : `This Mote will show the list of ${who}${at ? ` at ${at}` : ''}. That one can see what this Mote fetches from it, and nothing else of this device.`,
      two ? 'Only for a device of your own: a code from somebody else gives them the same.' : 'Only for a device of your own.',
      ...(remote ? [TEXT.remoteToo(name)] : [])
    ],
    box: both ? TEXT.box : '',
    boxNote: tick ? 'Both ways. Never private torrents.' : `${name || 'That Mote'} gets nothing from this device.`,
    small: [
      unread ? 'The bridge did not say who else can read the list, so this goes only this way round. For both, open the link again.' : !both && 'Only this way round: for both, each side needs bridge 0.11.',
      two && !sharing && (back || 'This also turns on sharing on this device, for the Motes you connect only.'),
      // the tick is about what is given; to play from that one is what opening its code is for
      turnsOn({ tick: true, plays }) && TEXT.turnsOn,
      plays?.available === false && 'This device can see the list, but cannot play from other Motes yet.'
    ].filter(Boolean)
  }
}
/** Does connecting turn on "play from your other Motes" here? */
export const turnsOn = ({ tick, plays }) => !!tick && plays?.available === true && plays.on === false && !plays.locked

/**
 * A device without a bridge -> { title, lines, more, app }. phone: it is one; android: it could run the app. app: offer to
 * open the code there (appLink); a browser says nothing when no app takes the address, so `more` says what to do then.
 */
export function remoteAsk ({ name, phone, android }) {
  const who = name || 'that Mote'
  return {
    title: `use this ${phone ? 'phone' : 'device'} as the remote for ${who}?`,
    lines: [`It moves around and plays things on ${who}. It does not show ${name ? name + '’s' : 'its'} library here.`],
    more: phone
      ? android ? `To play ${name ? name + '’s' : 'its'} library on this phone too, open this code in the Mote app. Play Store, an error or nothing? Mote is not in the Play Store: press “get the app”, then scan a new code, or press “copy link” and paste it in the app.` : 'An iPhone or iPad can only be a remote.'
      : `To play ${who}’s films here, this computer needs the bridge. With it running, open this link again.`,
    app: !!phone && !!android
  }
}

/* ---- four digits: the same the other way round ---- */

/**
 * The owner typed the digits of `p` ({ name, ip }) with the box ticked. Which of the Motes found just now is that one? Only
 * a single one at that address and with that name, which this Mote does not know yet; else null, and nothing is asked.
 */
export function otherWayOf (found, p) {
  const fits = (found || []).filter(f => f.addr.split(':')[0] === p.ip && f.name === p.name)
  return fits.length === 1 && !fits[0].known ? fits[0] : null
}

/**
 * After the digits: ask the one found ({ ask }), say nothing where it is linked already (null: by the search's word, or
 * `remotes` has one at that address), else what is left to do ({ missed: { text, steps } }): the other Mote is found only
 * while it is visible, and without a word the two would stay linked one way. revoked: ids whose link no longer lets this
 * Mote in.
 */
export function seekOther (found, p, remotes = [], revoked = new Set()) {
  const open = (found || []).map(f => revoked.has(f.known) ? { ...f, known: null } : f)
  const ask = otherWayOf(open, p)
  if (ask) return { ask: found.find(f => f.bid === ask.bid) }
  const at = a => a.split(':')[0] === p.ip
  if (open.some(f => f.known && f.name === p.name && at(f.addr)) || (remotes || []).some(r => at(r.addr) && !revoked.has(r.id))) return null
  return { missed: { text: TEXT.oneWay(p.name), steps: [TEXT.oneWayStep(p.name)] } }
}

/** How long the remote's half stays after the library half was taken: the app takes both, one after the other. */
export const PAD_LINGER_MS = 2 * 60e3
export const RETURN_MS = 10 * 60e3
/**
 * Is this request the other direction of a Mote that let this one in a moment ago? asked: [{ name, ip, at, tick, rid }], every ask
 * that was answered with yes (rid: the bridge it stored). remotes: GET /remotes, or null when that is not known: a yes whose
 * bridge was removed since does not count. -> the newest that fits, or null. tick: "share files with it" as the owner left it when asking: the
 * card's box stands like that, so four digits give nothing that was declined a moment before. out: checkNearby's: after a reload
 * or in another tab only the bridge still knows that this Mote asked, and not with which tick, so it counts as unticked.
 */
export function returning (p, asked, now, out = [], remotes = null) {
  if (!p) return null
  const stays = id => !remotes || remotes.some(r => r.id === id)
  const note = (asked || []).filter(a => a.ip === p.ip && a.name === p.name && now - a.at < RETURN_MS && (!a.rid || stays(a.rid))).at(-1)
  return note ?? (out.some(o => o.state === 'yes' && stays(o.remote) && (o.addr.split(':')[0] === p.ip || o.name === p.name)) ? { name: p.name, ip: p.ip, at: now, tick: false } : null)
}

/* ---- the answer ---- */

const FIREWALL = name => onStep(name, 'if asked', 'let the bridge use private networks')
const HERE = 'If this computer asks whether the bridge may use the network, allow it on private networks.'

/**
 * How a connection just made stands -> { state: 'asking' | 'works' | 'waits' | 'missing', title, lines, away, isAway }.
 * takes: this one from the other: 'asking' | 'plays' | 'list' (it lets this one see only) | 'off' (switched off here) |
 *   'offline' | 'press' (its owner has the last press, on that computer) | 'unpressed' (that never came) | 'noroom' (no place for it here) | null (no such direction). gives: the other from this one: 'plays' | 'list' | 'quiet' (allowed, has not
 *   asked yet) | 'mine' (its owner presses "it is mine" there) | 'card' (its digits come up here) | 'confirm' (this owner's own last press) | 'sharing' | 'allowed' |
 *   'full' (why it could not be noted) | null. vpn: remotes.js vpnNear, of the last try.
 */
export function answer ({ name, code = '', takes, gives, reached = '', mine = '', vpn = false }) {
  const lines = []; let state = 'works'
  const worse = s => { const order = ['works', 'waits', 'missing']; if (order.indexOf(s) > order.indexOf(state)) state = s }
  // the title is what the owner of the other one is asked to look for: nearby.js confirmOf; code: the digits typed here
  if (takes === 'press') return { state: 'waits', title: TEXT.linkedWith(name, code), lines: [TEXT.onePress(name), onStep(name, '', `press “yes, it says ${code || 'so'}”`)], away: '', isAway: false }
  if (takes === 'asking') return { state: 'asking', title: TEXT.connecting, lines: [TEXT.half], away: '' }
  if (takes === 'plays' && gives === 'plays') lines.push(`${name} and this Mote see each other’s lists and play from each other.`)
  else {
    if (takes === 'plays') lines.push(`This Mote plays from ${name}.`)
    if (takes === 'list') lines.push(`This Mote sees ${name}’s list, but cannot play from ${name}.`)
    if (takes === 'off') { lines.push(`This Mote sees ${name}’s list, but “play from your other Motes” is off here, under settings, network.`); worse('missing') }
    if (takes === 'offline') { lines.push(`This Mote does not reach ${name} yet.`, ...(vpn ? [BRIDGES.vpnMay] : []), FIREWALL(name), 'Then press “try again”.'); worse('missing') }
    if (takes === 'unpressed') { lines.push(`This Mote cannot play from ${name}: “yes” was not pressed there in time.`); worse('missing') }
    if (takes === 'noroom') { lines.push(`This Mote cannot play from ${name} yet: it remembers 8 others already. Remove one under devices, and the rest happens by itself.`); worse('missing') }
    if (gives === 'plays') lines.push(`${name} plays from this Mote.`)
    if (gives === 'list') lines.push(`${name} sees this Mote’s list, and cannot play from it.`)
    if (gives === 'quiet') { lines.push(`${name} may play from this Mote, but has not reached it yet. ${HERE}`); worse('waits') }
    if (gives === 'mine') { lines.push(`${name} does not play from this Mote yet.`, onStep(name, ['on the card about ', { name: mine, else: 'this computer' }], 'press “it is mine”')); worse('waits') }
    if (gives === 'card') { lines.push(`${name} may ask for the same the other way round. When ${name}’s card comes up here, type the code shown on ${name}.`); worse('waits') }
    if (gives === 'confirm') { lines.push(`${name} does not use this Mote yet. Answer the question about ${name}’s screen here.`); worse('waits') }
    if (gives === 'sharing') { lines.push(`${name} cannot play from this Mote: sharing could not start here.`); worse('missing') }
    if (gives === 'allowed') { lines.push(`${name} cannot play from this Mote: 16 devices are connected here already.`); worse('missing') }
    if (gives === 'full') { lines.push(`${name} cannot play from this Mote: it remembers 8 others already.`); worse('missing') }
  }
  const isAway = isPrivate(reached) && isTailscale(reached)
  const away = isAway ? 'They are connected over Tailscale, so it works away from home too.' : 'Away from home: not known.'
  return { state, title: { works: TEXT.works, waits: gives === 'quiet' ? 'connected' : gives === 'card' ? 'connected. one step is left' : TEXT.waits, missing: TEXT.missing }[state], lines, away, isAway }
}

/** takes for answer(): status: statusOf's word for its list; relay: it lets this one play; on: play from your other Motes here; tried: ms since the first try; press: 'press', 'unpressed' or 'noroom' while nothing is stored. */
export function takesOf ({ status, relay, on, tried, press }) {
  if (press) return press
  if (status === 'online') return !relay ? 'list' : on ? 'plays' : 'off'
  return tried < 30e3 ? 'asking' : 'offline'
}
/** gives for answer(): pair: the other's place here, as checkNearby has it, or none; else: what is known without one. */
export const givesOf = (pair, otherwise = null) => !pair ? otherwise : !pair.stream ? 'list' : pair.used > 0 ? 'plays' : otherwise === 'mine' ? 'mine' : 'quiet'
