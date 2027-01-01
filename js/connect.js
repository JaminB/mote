// "link a device": four sentences, the guided paths, "whose is it?", the dead ends, and one code for another Mote and for a
// phone as the remote. Pure: pathScreen and afterScreen say what each state of the dialog shows (every answer has a screen);
// app.js asks the bridge, holds the remote's pairing and draws.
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
 * What the press sends, in order: { share, asks, here, meet }, each a body or null. asks: requests are taken again where an older page stopped them. share: sharing on, without a link for the list.
 * here: this computer's name on this network, for 10 minutes; the bridge ends it. meet: where a phone asks for this
 * computer's address, only when the owner ticked the remote (uses.js). facts: { motes, share, nearby, info, remote: ticked and possible }
 */
export function openPlan ({ motes, share, nearby, info, remote }) {
  const yes = motes === 'yes'
  return {
    share: yes && shareState(share) === 'off' ? { ...shareChange(true, share), link: false } : null,
    asks: yes && nearby.here && nearby.asks === false ? { asks: true } : null,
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
  const waits = !nearby || nearby.asking.length > 0 || nearby.confirm?.some(c => c.pid) || nearby.out.some(o => mine.includes(o.id) && ['wait', 'yes'].includes(o.state))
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
  title: 'link a device',
  help: 'how linking works',
  starting: 'One moment…',
  lead: 'What do you want to do?',
  listOnly: 'only show this library, with a link',
  remoteDot: 'Use my phone as a remote',
  phoneDot: 'Link my phone',
  computerDot: 'Link another computer of mine',
  otherDot: 'Link with someone else’s Mote',
  // what each answer turns on, in one short line
  // the word in bold, then what it turns on
  mineLine: ['Mine', 'play both ways, keep in sync, download on each other, show plugins.'],
  otherLine: ['Someone else’s', 'see and play only. Nothing is mixed or downloaded.'],
  mine: 'It is mine',
  other: 'Someone else’s',
  mineSub: 'share everything',
  otherSub: 'libraries stay apart',
  unknown: 'I do not know it: unlink',
  later: 'decide later',
  back: 'back',
  goOn: 'go on',
  close: 'close',
  done: 'done',
  another: 'link another',
  tryAgain: 'try again',
  finish: 'finish from here',
  leave: 'leave it so',
  change: 'Change any of it under devices, on either one.',
  unread: 'The bridge did not say who else can read the library. Try again.',
  putOff: 'Somebody is asking right now. Sharing goes off once that is over, while this page stays open.',
  notEnded: 'The code before could not be ended. It works until its 10 minutes are over.',
  opens: name => `A link asks to link ${name || 'another Mote'}.`,
  once: 'The code works once.',
  noApp: ['No app yet? ', 'Get Mote for Android', ' first.'],
  copy: 'copy a link',
  sent: 'Opened from another app, such as your browser.',
  remoteMine: name => `Yours: this phone also becomes a remote for ${name || 'it'}.`,
  remoteToo: name => `This phone also becomes a remote for ${name || 'that Mote'}.`,
  remoteIs: name => `This phone is a remote for ${name || 'that Mote'} too.`,
  remoteMissed: 'This phone did not become its remote. For that, show a new code and scan it.',
  openApp: 'open in the Mote app',
  getApp: 'get the app',
  noCamera: 'no camera: copy a link',
  copied: 'Link copied. Keep this open until the other device is linked. Sharing stays on until you turn it off.',
  notConnected: 'not linked',
  turnsOn: 'This also turns on “play from each other” here.',
  until: 'Until you unlink it, on either device.',
  returns: name => `The other way round of what you just linked: ${name} then plays from this Mote too.`,
  returnsList: name => `The other way round of what you just linked: ${name} then sees this Mote’s library too.`,
  over: 'This code is over.',
  again: 'new code',
  onlyRemote: 'This code makes a phone the remote of this Mote, and nothing else.',
  remoteNo: 'No phone can become a remote with this code: this Mote has 4 already, or this browser cannot take one.',
  none: 'Nothing can be linked from here now.',
  noAddress: 'This computer is on no network, so no other device can reach it.',
  lan: 'Another Mote is linked only from Mote opened on the computer that runs the bridge.',
  old: 'This Mote’s bridge is older. Linking both ways with one code needs bridge 0.11.',
  oldStep: onStep('', '', 'update the bridge', 'this computer'),
  noShare: 'This Mote cannot share, so another Mote cannot be linked here.',
  full: '8 codes are open or belong to a device that can still play from here. Revoke one first.',
  seeCodes: 'see the codes',
  noCode: 'The bridge made no code.',
  box: 'Play from each other',
  boxOn: 'It can play what this Mote has downloaded, and this one can play from it. Never private torrents.',
  boxOff: 'Both see each other’s library, but it cannot play from this Mote.',
  askTurnsOn: 'Linking turns on “play from each other”: they see what this one fetches.',
  found: 'Motes on your home network:',
  link: 'link',
  linked: 'linked already',
  notHere: 'it is not here',
  findable: name => `For 10 minutes your home network can find ${name || 'this Mote'}.`,
  showCode: 'show a code instead',
  useCode: 'use a code instead',
  lookAgain: 'look again',
  looking: 'Looking on your home network…',
  searchOff: 'Looking for Motes is turned off in this Mote’s settings.',
  noneFound: 'no Mote found on your home network',
  checks: 'Three things to check, the likeliest first:',
  checkOpen: onStep('', 'link a device', 'press “Link another computer of mine”', 'the other computer'),
  checkOpenOther: onStep('', 'link a device', 'press “Link with someone else’s Mote”', 'the other computer'),
  checkNet: addr => ['Both on the same network?', addr ? `This one is at ${addr}.` : 'This computer is on no network now.'],
  checkVpn: ['A VPN on either one may hide home devices.', 'In the VPN app, allow local devices (LAN).'],
  typeTitle: name => `type this on ${name}`,
  typeThis: name => onStep(name, '', 'type this code on the card that asks for it'),
  noCard: name => `No card? Open Mote on ${name}.`,
  roundTwo: name => `Now the other way round: then this Mote plays from ${name} too.`,
  stop: 'stop',
  undone: name => onStep(name, 'devices', 'unlink this Mote if it is listed'),
  pressThereStep: (name, code) => onStep(name, '', `press “yes, it says ${code || 'so'}”`),
  noRoom: name => `This Mote remembers 8 others already, so it cannot play from ${name} yet. Unlink one under devices, and the rest happens by itself.`,
  whose: name => `${name} is linked. Whose is it?`,
  used: name => `${name} used your code`,
  at: ip => `A device at ${ip}.`,
  whoseLead: 'It can see this Mote’s library.',
  itIsMine: 'it is mine',
  updateForMore: 'To keep in sync with your own devices, update this Mote’s bridge.',
  connecting: 'linking…',
  half: 'This can take up to half a minute.',
  bothPlay: name => `${name} and this Mote see and play each other’s library.`,
  linkedWith: (name, code) => `linked with ${name}${code ? `, ${code}` : ''}`,
  onePress: name => `One step left, on ${name}. Then this Mote plays from it too.`,
  noPress: name => `${name} can play from this Mote. The press on ${name} did not come, so this Mote cannot play from it.`,
  linkedTitle: (mine, name) => `${mine || 'This Mote'} and ${name} are linked`,
  remoteDone: (phone, mine) => `${phone} is a remote for ${mine || 'this Mote'}`,
  remoteTry: 'Try it: press play on the phone.',
  remoteAlso: 'Your phone is a remote now. For the library too, open the code in the Mote app.',
  asRemote: 'use it as a remote only',
  oneStep: 'one step left',
  oneWay: 'linked one way only',
  oldEntry: 'remove the old entry',
  self: 'This link is from this very Mote.',
  selfStep: onStep('', '', 'open this link', 'your other device'),
  sawIt: (mine, ip) => `${mine} at ${ip}. Whose is it?`,
  onlySee: 'only see its library, give nothing',
  unreachTitle: name => `this Mote cannot reach ${name}`,
  unreachVpn: 'This Mote has a VPN on. Most block devices at home.',
  unreach: 'Both on the same network? A VPN here may block it.',
  unreachStep: onStep('', '', 'in the VPN app, allow local devices (LAN)', 'this Mote'),
  unreachKept: 'The code works for 10 minutes from when it was made.',
  gets: {
    mine: ['See and play each other’s library', 'One library on both: kept in sync', 'Download on each other', 'Show each other’s plugin names'],
    phone: 'The phone is also a remote',
    other: ['See and play each other’s library', '- Libraries stay apart: nothing is mixed or removed', '- Neither downloads on the other']
  },
  // the answer's lines
  oldRefuses: name => `The entry “${name}” from before lets this Mote in no more.`,
  unasked: name => `${name} can play from this Mote. This Mote could not ask ${name} for the same.`,
  oneDone: name => `${name} can play from this Mote.`,
  notFound: name => `${name} can play from this Mote. This Mote does not find ${name}, so it cannot play from it yet.`,
  notFoundStep: name => onStep(name, 'link a device', 'press “Link another computer of mine”')
}

/* ---- the dialog before a link exists ---- */

// A screen: { id, step, title, blocks, buttons }. blocks, each [kind, …]: p (text, class), step (onStep), qr (blocks beside the
// code; app.js has the link), choices, gets ('- ' marks what is not), rows, code (the digits), two, checks, box, done, status,
// left (the code's time, written into in place). buttons: { k, label, kind: 'btn' | 'sec' | 'link' }.
const screen = (id, title, blocks, buttons = [], step = '') => ({ id, step, title, blocks: blocks.filter(Boolean), buttons: buttons.filter(Boolean) })
const btn = (k, label) => ({ k, label, kind: 'btn' })
const sec = (k, label) => ({ k, label, kind: 'sec' })
const link = (k, label) => ({ k, label, kind: 'link' })
const BACK = sec('back', TEXT.back)
const PATHS = { remote: 'remote', phone: 'my phone', computer: 'my other computer', other: 'someone else’s mote' }
const DOT = { remote: TEXT.remoteDot, phone: TEXT.phoneDot, computer: TEXT.computerDot, other: TEXT.otherDot }
// linking by four digits: the last step is the look at the other screen, for somebody else's too where the bridge asks it
const steps = s => s.path === 'computer' || s.looks ? 3 : 2
const kicker = (path, n, of) => `${PATHS[path]} · ${n} of ${of}`
const sentence = path => DOT[path][0].toLowerCase() + DOT[path].slice(1)

/** The four sentences. knows: this bridge keeps whose a device is, so "mine" turns on more (0.11.4). */
export function chooseScreen (knows) {
  const row = (k, title, sub) => ({ k, title, sub, icon: { remote: 'remote', phone: 'phone', computer: 'device', other: 'person' }[k] })
  return screen('choose', TEXT.title, [['p', TEXT.lead, 'lead'], ['choices', [
    row('remote', TEXT.remoteDot, 'Play, pause and search from the sofa. No app.'),
    row('phone', TEXT.phoneDot, knows ? 'Android, with the Mote app. One library on both, and everything shared.' : 'Android, with the Mote app. Your library on the phone too.'),
    row('computer', TEXT.computerDot, knows ? 'Both share everything and keep in sync.' : 'Both see and play each other’s library.'),
    row('other', TEXT.otherDot, 'See and play each other’s library. Nothing is mixed.')
  ]], ['help']], [link('list', TEXT.listOnly), sec('close', TEXT.close)])
}

/** Is there something this path cannot get past? -> a screen, or null. */
function blocked (s) {
  if (s.path === 'remote') return null
  const title = sentence(s.path)
  if (s.lan || s.motes === 'lan') return screen('lan', title, [['p', TEXT.lan]], [BACK])
  if (s.old || s.motes === 'old') return screen('old', title, [['p', TEXT.old], ['step', TEXT.oldStep]], [BACK, link('sharing', 'devices, Advanced'), btn('nearby', 'devices')])
  if (s.motes === 'none') return screen('noshare', title, [['p', TEXT.noShare]], [BACK])
  return null
}

function codeScreen (s) {
  const path = s.path; const of = { remote: 2, phone: 3, computer: 2, other: 2 }[path]
  const beside = {
    remote: [['p', 'Open the phone’s camera and point it here.'], ['p', 'On the phone, press “use as a remote”.']],
    phone: [['step', { ...onStep('', 'camera', 'scan this, then open it in the Mote app', 'your phone'), icon: 'phone' }]],
    computer: [['step', onStep('', '', 'copy this link to it, then paste it into Mote’s search', 'the other computer')]],
    other: [['step', onStep('', '', 'paste this link into Mote’s search', 'their computer')]]
  }[path]
  const title = path === 'remote' || path === 'phone' ? 'scan this with your phone' : 'open this on the other computer'
  const copy = link('copy', path === 'remote' ? TEXT.noCamera : TEXT.copy)
  if (!s.url) return screen('nocode', sentence(path), [['p', TEXT.none], s.trouble && ['p', s.trouble.text, 'warn']], [BACK, troubleButton(s.trouble)])
  return screen('code', title, [
    ['qr', [...beside, ['left']]],
    path === 'phone' && ['app'],
    s.remoteNote && ['status', TEXT.remoteAlso],
    // a phone can still be the remote while the other half has trouble
    s.trouble && ['p', s.trouble.text, 'warn'],
    !s.plays && !s.trouble && path === 'remote' && ['p', TEXT.onlyRemote, 'small'],
    !s.pad && (path === 'remote' || path === 'phone') && ['p', TEXT.remoteNo, 'small'],
    s.plays && path === 'other' && ['box', { k: 'tick', label: TEXT.box, on: s.tick, note: s.tick ? TEXT.boxOn : TEXT.boxOff }],
    s.note && ['status', s.note],
    ['help']
  ], [copy, troubleButton(s.trouble), BACK], kicker(path, 1, of))
}
const troubleButton = t => t && (t.kind === 'full' ? btn('codes', TEXT.seeCodes) : btn('again', TEXT.tryAgain))

function foundScreen (s) {
  const of = steps(s)
  const rows = s.rows || []
  if (s.searchOff) return screen('searchoff', sentence(s.path), [['p', TEXT.searchOff]], [BACK, btn('code', TEXT.useCode)])
  if (!rows.length && (s.lost || s.searches >= 2)) {
    const [net, here] = TEXT.checkNet(s.myAddr)
    return screen('notfound', TEXT.noneFound, [['p', TEXT.checks, 'lead'], ['checks', [
      [['step', s.path === 'other' ? TEXT.checkOpenOther : TEXT.checkOpen]],
      [['p', net], ['p', here, 'small']],
      [['p', TEXT.checkVpn[0]], ['p', TEXT.checkVpn[1], 'small']]
    ]]], [link('code', TEXT.useCode), BACK, btn('look', TEXT.lookAgain)])
  }
  return screen('found', 'which one?', [
    s.path === 'other' && ['gets', TEXT.gets.other],
    s.path === 'other' && ['p', 'On the same home network, or both on Tailscale.', 'small'],
    ['p', TEXT.found, 'lead'],
    rows.length ? ['rows', rows.map(x => ({ k: x.act === 'ask' ? 'link:' + x.bid : null, name: x.name, sub: [x.addr, x.state === 'known' ? TEXT.linked : x.text].filter(Boolean).join(' · '), steps: x.steps, label: TEXT.link, aria: `Link ${x.name} at ${x.addr}` }))] : ['status', TEXT.looking],
    s.path === 'other' && ['box', { k: 'tick', label: TEXT.box, on: s.tick, note: s.tick ? TEXT.boxOn : TEXT.boxOff }],
    ['p', TEXT.findable(s.mine), 'small'],
    s.turnsOn && ['p', TEXT.askTurnsOn, 'small']
  ], [s.path === 'other' ? link('code', TEXT.showCode) : link('lost', TEXT.notHere), BACK], kicker(s.path, 1, of))
}

/** The four digits that the other computer's owner types. o: { name, code, ip, words } (words: nearby.js outWords, once it no longer waits). */
function typingScreen (o, { step = '', two = false, buttons }) {
  if (o.words) {
    return screen('askfail', o.name, [['p', o.words.text], ...(o.words.steps || []).map(t => ['step', t])], [sec('stop', TEXT.back), o.words.act === 'ask' && btn('ask', TEXT.tryAgain)])
  }
  return screen('typing', TEXT.typeTitle(o.name), [
    two && ['p', TEXT.roundTwo(o.name), 'lead'],
    o.code
      ? ['code', [...o.code].join(' '), TEXT.typeThis(o.name)]
      : ['status', `Asking ${o.name}…`],
    ['p', TEXT.noCard(o.name), 'small'],
  ], buttons, step)
}

/**
 * The dialog while nothing is linked yet. s: { path (null: choose), knows, old, lan, motes (motesHere), busy, back (comesBack),
 * unread, over, trouble: { kind: 'full' | 'other', text } | null, url, plays (the code lets another Mote in), pad (it makes a
 * remote), remoteNote, remote: the phone that became one, mine, tick, note, turnsOn, useCode, rows, searches, searchOff,
 * lost, myAddr, ask: { name, code, words } | null, confirm: nearby.js confirmOf, its rows with { tick } | null }
 */
export function pathScreen (s) {
  if (s.remote && s.path === 'remote') return screen('remotedone', TEXT.remoteDone(s.remote, s.mine), [['done', TEXT.remoteDone(s.remote, s.mine)], ['p', TEXT.remoteTry, 'lead']], [link('more', TEXT.another), btn('close', TEXT.done)])
  if (!s.path) return chooseScreen(s.knows)
  const title = sentence(s.path)
  const no = blocked(s)
  if (no) return no
  // the last press: the digits are the main thing on it, and all that wait are one question. key: other rows, another screen
  if (s.confirm) return { ...screen('confirm', s.confirm.title, [['p', s.confirm.text, 'lead'], ['held', s.confirm.rows]], [link('close', TEXT.later)], kicker(s.path, 3, 3)), key: s.confirm.id }
  if (s.ask) return typingScreen(s.ask, { step: kicker(s.path, 2, steps(s)), buttons: [link('stop', TEXT.stop)] })
  if (s.busy) return screen('starting', title, [['status', TEXT.starting]], [BACK])
  if (s.unread) return screen('unread', title, [['status', TEXT.unread]], [BACK, btn('again', TEXT.tryAgain)])
  if (s.back) return screen('back', title, [['p', s.back, 'lead']], [BACK, btn('agree', TEXT.goOn)])
  const byCode = s.path === 'remote' || s.path === 'phone' || s.useCode
  if (!byCode) return foundScreen(s)
  if (s.over) return screen('over', title, [['status', TEXT.over]], [BACK, btn('again', TEXT.again)])
  return codeScreen(s)
}

/* ---- "whose is it?" and how the link stands ---- */

const whoseBlocks = () => [['two', [{ k: 'mine', label: TEXT.mine, sub: TEXT.mineSub }, { k: 'other', label: TEXT.other, sub: TEXT.otherSub, sec: true }]], ['says', TEXT.mineLine], ['says', TEXT.otherLine]]

/**
 * The dialog once there is a link. a: { name, mine, path, knows, whose: null (not asked) | 'ask' | 'mine' | 'other', byCode, ip,
 * newCode (a code let it in, and this bridge knows no "whose"), typing: { name, code, words } | null (this Mote's own ask for
 * the other way round), returning: { code, full } | null (that one's owner has yet to press), missed: { text, steps } | null, answer (answer()),
 * trouble, old: names of entries for the same computer, refused: those of this name that let this Mote in no more }
 * Never "done" while only one direction works: that is the 'half' screen.
 */
export function afterScreen (a) {
  const unknown = a.byCode && link('unlink', TEXT.unknown)
  // the other computer's card first: it is what runs out
  if (a.typing) return typingScreen(a.typing, { two: true, buttons: [link('stop', TEXT.leave)] })
  // these words are what the other one's owner is asked to look for
  if (a.returning) {
    const { code = '', full = false } = a.returning
    return screen('returning', TEXT.linkedWith(a.name, code), full ? [['p', TEXT.noRoom(a.name), 'warn']] : [['p', TEXT.onePress(a.name), 'lead'], ['step', TEXT.pressThereStep(a.name, code)]], [sec('close', TEXT.close)])
  }
  if (a.whose === 'ask') {
    // the question stands once: in the title, or after the sentence under it
    return screen('whose', a.byCode ? TEXT.used(a.name) : TEXT.whose(a.name), [
      ['p', [a.ip && TEXT.at(a.ip), TEXT.whoseLead, a.byCode && 'Whose is it?'].filter(Boolean).join(' '), 'lead'],
      ...whoseBlocks(), a.trouble && ['p', a.trouble, 'warn']
    ], [unknown || link('close', TEXT.later)], a.path === 'phone' ? kicker('phone', 3, 3) : '')
  }
  if (a.newCode) {
    return screen('whoseold', TEXT.used(a.name), [['p', [a.ip && TEXT.at(a.ip), 'It can see this Mote’s library and play it.'].filter(Boolean).join(' '), 'lead'], ['p', TEXT.updateForMore, 'small']],
      [link('unlink', TEXT.unknown), btn('ismine', TEXT.itIsMine)])
  }
  const m = a.answer
  if (a.trouble) return screen('half', TEXT.oneStep, [['p', a.trouble, 'warn']], [sec('close', TEXT.leave), btn('again', TEXT.tryAgain)])
  if (a.missed) {
    return screen('half', TEXT.oneWay, [['p', a.missed.text, 'lead'], ...(a.missed.steps || []).map(t => ['step', t])], [sec('close', TEXT.leave), btn('again', TEXT.finish)])
  }
  if (m.state === 'asking') return screen('connecting', TEXT.connecting, [['status', TEXT.half]], [sec('close', TEXT.close)])
  // the ticks under "linked" say it already
  const lines = m.lines.filter(t => !(a.whose && t === TEXT.bothPlay(a.name))).map(t => typeof t === 'string' ? ['p', t] : ['step', t])
  const old = a.old?.length ? ['old', a.old] : a.refused?.length && ['refused', a.refused]
  if (m.state === 'works') {
    const gets = a.whose === 'mine' ? [...TEXT.gets.mine, ...(a.path === 'phone' ? [TEXT.gets.phone] : [])] : a.whose === 'other' ? TEXT.gets.other : null
    return screen('done', TEXT.linkedTitle(a.mine, a.name), [['done', TEXT.linkedTitle(a.mine, a.name)], gets && ['gets', gets], ...lines, m.away && ['away', m], gets && ['p', TEXT.change, 'small'], old], [link('more', TEXT.another), btn('close', TEXT.done)])
  }
  return screen('half', m.oneWay ? TEXT.oneWay : TEXT.oneStep, [...lines, old], [sec('close', TEXT.leave), m.state === 'missing' && btn('again', TEXT.tryAgain)])
}

/** Which ids still need the owner's answer: the pair, and the bridge asked there. needBoth: nothing until both are there (the side that typed last learnt last that nobody is between). sent: id -> times sent. own: id -> what the bridge says now, null: nothing. */
export function ownIds ({ whose, pid, rid, needBoth = false, own = {}, sent = {} }) {
  if (!['mine', 'other'].includes(whose) || (needBoth && !(pid && rid))) return []
  // sent again only where the bridge forgot it (two entries turned out to be one device), and not for ever
  return [pid, rid].filter(id => id && own[id] !== whose && (!sent[id] || (own[id] === null && sent[id] < 3)))
}

/**
 * The claiming side's question, where its bridge keeps whose a device is. w: moteAsk(); sent: another app handed the code over;
 * remote: "mine" also makes this phone its remote, and somebody else's never does. -> a screen
 */
export function claimScreen (w, { name, at = '', sent = false, remote = false }) {
  return screen('claim', `link with ${name || 'that Mote'}?`, [
    sent && ['p', TEXT.sent, 'small'],
    ['p', at ? TEXT.sawIt(name || 'The Mote', at) : 'Whose is it?', 'lead'],
    ...whoseBlocks(),
    remote && ['p', TEXT.remoteMine(name), 'small'],
    ...w.small.map(t => ['p', t, 'small']),
    ['help']
  ], [link('only', TEXT.onlySee), sec('close', TEXT.close)])
}

/** The claiming side could not reach it. vpn: the bridge saw a VPN; remote: the code holds a remote too. */
export const unreachScreen = ({ name, vpn = false, remote = false }) => screen('unreach', TEXT.unreachTitle(name || 'that Mote'), [
  ['p', vpn ? TEXT.unreachVpn : TEXT.unreach, 'lead'], ['step', TEXT.unreachStep], ['p', TEXT.unreachKept, 'small']
], [remote ? link('remote', TEXT.asRemote) : sec('close', TEXT.close), btn('again', TEXT.tryAgain)])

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
  const all = [...(n ? [n === 1 ? 'the link you made for the library' : `the ${n} links you made for the library`] : []), ...who]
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
    title: `link with ${who}?`,
    lines: [
      ...(sent ? [TEXT.sent] : []),
      two
        ? `${name || 'The Mote'}${at ? ` at ${at}` : ''} can then see this Mote’s whole library and play what is downloaded here, and this one can do the same there.`
        : `This Mote will show the library of ${who}${at ? ` at ${at}` : ''}. That one can see what this Mote fetches from it, and nothing else of this Mote.`,
      two ? 'Only for a device of your own: a code from somebody else gives them the same.' : 'Only for a device of your own.',
      ...(remote ? [TEXT.remoteToo(name)] : [])
    ],
    box: both ? TEXT.box : '',
    boxNote: tick ? 'Both ways. Never private torrents.' : `${name || 'That Mote'} gets nothing from this Mote.`,
    small: [
      unread ? 'The bridge did not say who else can read the library, so this goes only this way round. For both, open the link again.' : !both && 'Only this way round: for both, each side needs bridge 0.11.',
      // the tick is about what is given; to play from that one is what opening its code is for
      ...(two && !sharing && !back && turnsOn({ tick: true, plays })
        ? ['This also turns on sharing, for linked Motes only, and “play from each other”.']
        : [two && !sharing && (back || 'This also turns on sharing on this Mote, for the Motes you link only.'), turnsOn({ tick: true, plays }) && TEXT.turnsOn]),
      plays?.available === false && 'This Mote can see the library, but cannot play from other Motes yet.'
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
    title: `use this ${phone ? 'phone' : 'device'} as a remote for ${who}?`,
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
  return { missed: { text: TEXT.notFound(p.name), steps: [TEXT.notFoundStep(p.name)] } }
}

/** How long the remote's half stays after the library half was taken: the app takes both, one after the other. */
export const PAD_LINGER_MS = 2 * 60e3
export const RETURN_MS = 10 * 60e3
/**
 * Is this request the other direction of a Mote that let this one in a moment ago? asked: [{ name, ip, at, tick, rid }], every ask
 * that was answered with yes (rid: the bridge it stored). remotes: GET /remotes, or null when that is not known: a yes whose
 * bridge was removed since does not count. -> the newest that fits, or null. tick: "play from each other" as the owner left it when asking: the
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
const SEES = ['plays', 'list']

/**
 * How a link just made stands -> { state: 'asking' | 'works' | 'waits' | 'missing', lines, away, isAway, oneWay }.
 * takes: this one from the other: 'asking' | 'plays' | 'list' (it lets this one see only) | 'off' (switched off here) |
 *   'offline' | null (no such direction). gives: the other from this one: 'plays' | 'list' | 'quiet' (allowed, has not
 *   asked yet) | 'mine' (its owner has yet to say whose) | 'card' (its digits come up here) | 'sharing' | 'allowed' |
 *   'full' (why it could not be noted) | null. vpn: remotes.js vpnNear, of the last try. both: both directions were meant,
 *   so one alone is never 'works'; listOnly: this side chose not to be played from.
 */
export function answer ({ name, takes, gives, reached = '', mine = '', vpn = false, both = false, listOnly = false }) {
  const lines = []; let state = 'works'; let oneWay = false
  const worse = s => { const order = ['works', 'waits', 'missing']; if (order.indexOf(s) > order.indexOf(state)) state = s }
  if (takes === 'asking') return { state: 'asking', lines: [], away: '', isAway: false, oneWay }
  if (takes === 'plays' && gives === 'plays') lines.push(TEXT.bothPlay(name))
  else {
    if (takes === 'plays') lines.push(`This Mote plays from ${name}.`)
    if (takes === 'list') {
      lines.push(`This Mote sees ${name}’s library, but cannot play from ${name}.`)
      if (both) { lines.push(onStep(name, 'devices', 'turn on “play from each other”')); worse('missing') }
    }
    if (takes === 'off') { lines.push(`This Mote sees ${name}’s library, but “play from each other” is off here. Turn it on under devices, in the row of ${name}.`); worse('missing') }
    if (takes === 'offline') { lines.push(`This Mote does not reach ${name} yet.`, ...(vpn ? [BRIDGES.vpnMay] : []), FIREWALL(name), 'Then press “try again”.'); worse('missing') }
    if (gives === 'plays') lines.push(`${name} plays from this Mote.`)
    if (gives === 'list') lines.push(`${name} sees this Mote’s library, and cannot play from it.`)
    if (gives === 'quiet') { lines.push(`${name} may play from this Mote, but has not reached it yet. ${HERE}`); worse('waits') }
    if (gives === 'mine') { lines.push(`${name} does not play from this Mote yet.`, onStep(name, ['on the card about ', { name: mine, else: 'this computer' }], 'press “it is mine”')); worse('waits') }
    if (gives === 'card') { lines.push(`${name} asks for the same the other way round.`, onStep(name, '', 'type nothing yet: wait for its code, and type that on the card that comes up here')); worse('waits') }
    if (gives === 'sharing') { lines.push(`${name} cannot play from this Mote: sharing could not start here.`); worse('missing') }
    if (gives === 'allowed') { lines.push(`${name} cannot play from this Mote: 16 devices are linked here already. Unlink one.`); worse('missing') }
    if (gives === 'full') { lines.push(`${name} cannot play from this Mote: it remembers 8 others already.`, onStep(name, 'devices', 'unlink one')); worse('missing') }
    if (both && SEES.includes(takes) && !gives) { oneWay = true; lines.push(`${name} cannot see this Mote’s library.`, onStep(name, '', 'link again, and say whose this one is. An older Mote needs an update')); worse('missing') }
    if (both && SEES.includes(gives) && !takes && !listOnly) { oneWay = true; lines.push(`This Mote does not see ${name}’s library.`, onStep(name, '', 'link again, and say whose this one is. An older Mote needs an update')); worse('missing') }
  }
  const isAway = isPrivate(reached) && isTailscale(reached)
  const away = isAway ? 'They are linked over Tailscale, so it works away from home too.' : 'Away from home: not known.'
  return { state, lines, away, isAway, oneWay }
}

/** takes for answer(): status: statusOf's word for its list; relay: it lets this one play; on: play from your other Motes here; tried: ms since the first try. */
export function takesOf ({ status, relay, on, tried }) {
  if (status === 'online') return !relay ? 'list' : on ? 'plays' : 'off'
  return tried < 30e3 ? 'asking' : 'offline'
}
/** gives for answer(): pair: the other's place here, as checkNearby has it, or none; else: what is known without one. */
export const givesOf = (pair, otherwise = null) => !pair ? otherwise : !pair.stream ? 'list' : pair.used > 0 ? 'plays' : otherwise === 'mine' ? 'mine' : 'quiet'
