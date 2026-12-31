// Networks in the settings: a row for each one that appears, the sign-in, the account, and the one mark in the header. What is
// shown, which buttons there are and every word; app.js draws it and asks the bridge. Names no network, and is pure.
//
// The bridge keeps the login (bridge/API.md, "Networks"). A password passes through here once, from the field into the
// request's body (loginBody), and is in no text this module makes. Only a page on the bridge's own computer (`own`) sets, shows or forgets one.
import { appearing, saidAt } from './networks.js'
import { NET_ID } from './netitem.js'
import { GATE_TEXT, whyWords } from './gate.js'
import { fmtBytes, isolate } from './format.js'

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v)
const STATES = ['off', 'signed-out', 'connecting', 'ready', 'refused', 'stopped']
const KINDS = ['kept', 'fresh', 'own']
const secs = v => Number.isSafeInteger(v) && v >= 0 ? v : null
const word = v => typeof v === 'string' && /^[a-z-]{1,32}$/.test(v) ? v : null
// a name there: on one line, without marks that turn the text around it
const nameOf = v => typeof v === 'string' ? v.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ').trim().slice(0, 1000) || null : null // a network without a longest name takes 255 letters

/** GET /net or `_net` of the stream -> [{ id, on, state, why, via, whyUser, since, retryAt, account, saved, leftSaved, share, shares }], null when it is no such answer. */
export function readNets (answer) {
  if (!Array.isArray(answer?.networks)) return null
  return answer.networks.filter(n => isObj(n) && typeof n.id === 'string' && NET_ID.test(n.id) && typeof n.on === 'boolean').map(n => ({
    id: n.id,
    on: n.on,
    state: STATES.includes(n.state) ? n.state : 'unavailable',
    why: word(n.why),
    ...(word(n.via) && { via: n.via }), // the way it goes: direct, vpn, proxy, closed
    whyUser: nameOf(n.whyUser),
    since: secs(n.since),
    retryAt: secs(n.retryAt),
    account: isObj(n.account) ? { kind: KINDS.includes(n.account.kind) ? n.account.kind : null, user: nameOf(n.account.user), waits: n.account.accepted === false, ...(n.account.auto === true && { auto: true }) } : null,
    saved: n.share?.saved !== false,
    ...(n.search === true && { search: true }),
    leftSaved: n.share?.leftSaved !== false, // what was left out of sharing: is it on the disk?
    ...(secs(n.wrote) > 0 && { wrote: n.wrote }), // another number whenever something was written to the owner
    ...(n.first === true && { first: true }), // a first file from there is here and whole, and nothing was asked about sharing yet
    share: isObj(n.share) ? { on: n.share.on === true, why: word(n.share.why), songs: secs(n.share.files) ?? 0 } : null,
    shares: n.on && n.share?.on === true
  }))
}
/**
 * The address each network sees (`seenAt` of GET /net, which the bridge gives to its own computer alone and never in the
 * stream): { id: { ip, since } }. since: of the sign-in it was said for.
 */
export function readSeen (answer) {
  const all = Array.isArray(answer?.networks) ? answer.networks : []
  return Object.fromEntries(all.filter(n => isObj(n) && typeof n.id === 'string' && NET_ID.test(n.id) && typeof n.seenAt?.ip === 'string' && /^[0-9a-f.:]{2,45}$/i.test(n.seenAt.ip))
    .map(n => [n.id, { ip: n.seenAt.ip, since: secs(n.since) }]))
}
/** The networks that appear (networks.js), each with what the bridge says of it now (`now`, null: nothing). states: readNets() or null. */
export function netsOf (plugins, { drivers = [], states = null, offered } = {}) {
  return appearing(plugins, { drivers, states: states || [], offered }).map(n => ({ ...n, now: states?.find(s => s.id === n.id) || null }))
}

/* ---- words ---- */

const KINDS_SAID = { music: 'music', film: 'films', book: 'books' }
const kindWords = l => l.map(k => KINDS_SAID[k]).join(' and ')
const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`
/** "in 40 seconds". left: seconds, which a clock that is off can make less than none. */
export const dueWords = left => !(left > 1) ? 'in a moment' : left < 90 ? `in ${plural(Math.ceil(left), 'second')}` : left < 5400 ? `in ${plural(Math.ceil(left / 60), 'minute')}` : `in ${plural(Math.ceil(left / 3600), 'hour')}`

export const NETSET_TEXT = {
  head: 'networks',
  on: 'on',
  works: 'works',
  checking: 'checking…',
  off: 'off',
  stopped: 'stopped',
  missing: 'one thing is missing',
  silent: 'The bridge is not answering.',
  reading: 'Asking the bridge about it.',
  noDriver: 'This bridge cannot speak to it. A newer one may.',
  unread: 'This page cannot read what your bridge says of it. Reload the page.',
  isOff: 'Nothing is asked there.',
  notYet: 'Your first search for music makes a name there. Nothing is shared until you say so.',
  searchThere: 'Search once on the computer Mote runs on.',
  refusesUs: name => `${name} does not take this Mote.`,
  again2: name => `Your next search for music signs in there again as ${name}.`,
  // the address the network said this sign-in comes from; via: the way it goes
  seen: (ip, via) => `They see ${ip}${via === 'vpn' ? ', your VPN’s' : via === 'proxy' ? ', your proxy’s' : ''}.`,
  // without a plugin here: none of these words says more than the row can do
  nameKept: 'The name Mote made there is kept.',
  unused: 'No plugin here uses it.',
  notKept: 'This bridge keeps nothing in this run, so it makes no name there.',
  ownAccount: 'use my own account',
  signedOut: 'You are signed out there.',
  notSignedIn: 'You are not signed in there.',
  elsewhere: 'Sign in on the computer Mote runs on: accounts are set, shown and forgotten only there.',
  noAccount: 'It needs no account.',
  noWay: 'This page cannot sign in there yet: it needs a newer one.',
  nothingSent: 'Nothing is sent right now.',
  foundProxy: 'Your proxy was found by a plugin. Networks go only through a proxy you set yourself, or without one.',
  notSavedOn: 'The bridge could not save this. After a restart it may be as it was before.',
  notSavedOff: 'The bridge could not save this and keeps trying. If it ends before that, this network is on again at its next start.',
  leftNotSaved: 'The bridge could not save what you left out of sharing and keeps trying. If it ends before that, it may be shared again.',
  leftBehind: 'The bridge could not read or change what is saved about it, so a login may still be in a file on that computer.',
  deleteIt: 'delete it',
  traffic: 'torrent traffic',
  signIn: 'sign in',
  turnOn: 'turn on',
  signOut: 'sign out',
  turnOff: 'turn off',
  again: 'try again',
  account: 'account',
  update: 'bridge',
  // the sign-in
  ways: { kept: ['Keep one name', 'Mote makes its password.'], fresh: ['A new name each time Mote starts', 'Nothing to type, and nothing is kept.'], own: ['I have an account', ''] },
  name: 'name',
  pass: 'password',
  otherName: 'another name',
  freshSays: 'The bridge makes a name and a password at each start and writes neither down.',
  freshAddress: 'It does not hide the address they see.',
  freshLine: 'After a restart you lose your place in every line there.',
  nothingShared: 'Nothing of yours is shared: this network cannot fetch from you.',
  shareTick: kinds => `Share my ${kinds} there`,
  shareWhat: 'It is what you kept and what is in the cache, also songs you only tried once.',
  shareLater: 'What you keep or play later joins the list by itself.',
  shareMore: 'more about sharing',
  shareUntold: 'Music from before, of which Mote cannot tell where it came from, waits until you say so under “what i share”.',
  shareNever: 'Only whole files, and never anything from a private torrent.',
  shareApart: 'The setting for sending torrents changes nothing here.',
  shareRight: 'You are responsible for having the right to share what you share.',
  signInShare: 'sign in and share',
  signInNot: 'sign in without sharing',
  share: 'share my music',
  unshare: 'stop sharing',
  shareOff: 'Nothing of yours is shared.',
  unnamed: 'Mote has not told the bridge yet what of it is music, so nothing is shared so far.',
  leftUnread: 'The bridge cannot read now what you left out of sharing, so nothing is shared until it can.',
  leftLost: 'The list of what you left out of sharing is damaged, so nothing is shared. If you go on, everything counts as not left out, and you have to leave it out again.',
  looked: 'share without that list',
  more: 'your name there, and what others see',
  keeps: 'The bridge keeps the login on this computer, as plain text. This page forgets a password as soon as it is sent.',
  asking: 'Asking the bridge…',
  cancel: 'cancel',
  cancelling: 'Stopping it…',
  // older: the account that was signed in until then
  cancelled: (name, older = null) => `Mote stopped. ${name} may have got the login before that. ${older ? `The account before, ${isolate(older)}, is signed out there now too.` : 'You are signed out there now.'}`,
  notSent: name => `Mote stopped before anything was sent to ${name}. Nothing changed there.`,
  cancelledOn: name => `Mote stopped. ${name} is off.`,
  notCancelled: name => `The bridge did not say that it stopped, so it may still sign in. The row of ${name} says how it stands.`,
  typeName: 'Type a name.',
  typePass: 'Type the password.',
  badPass: 'A password has at most 128 characters, fewer with accents or signs, and no line breaks.',
  passAgain: 'To send the password again, type it again.',
  made: 'Mote made a password for this name. Write it down if you want to keep the name.',
  see: 'see it',
  // the account
  show: 'show the password',
  hide: 'hide',
  hides: 'It hides again after half a minute.',
  other: 'use another account',
  // the one notice after the first song from a network where Mote makes the name
  firstSong: name => `Your first song from ${name} is here. People there share music with each other; you share nothing so far.`,
  seeShare: 'see what you would share',
  notNow: 'not now',
  forget: 'forget this account',
  forgetAll: 'forget them all',
  kept: 'One name, kept.',
  fresh: 'A new name each time Mote starts. There is no password to show.',
  own: 'An account of your own. Mote does not show its password.',
  forgot: 'Forgotten on this computer.',
  deleted: 'Deleted on this computer.',
  notForgotten: 'You are signed out and the bridge no longer uses this account, but it could not delete it: it is still in a file on this computer. The bridge tries again at its next start.',
  out: name => `Signed out of ${name}. Its account stays on this computer.`
}
const T = NETSET_TEXT
const act = (id, label) => ({ id, label })

/** Why nothing goes out while a network is `stopped`. gate: as this page shows it (gate.js), or null. */
export function stoppedWords (gate) {
  if (gate?.way === 'closed') return whyWords(gate)
  return gate?.way === 'proxy' ? T.foundProxy : T.nothingSent // through any other proxy, and a VPN, networks go
}
const CHARS = { ascii: 'plain letters, digits, spaces and signs, without accents', word: 'letters without accents, digits, and . _ -', any: 'characters' }
const formWords = f => f?.nameForm ? `A name there has ${f.nameForm.min} to ${f.nameForm.max} ${CHARS[f.nameForm.chars]}.` : 'That is no name the network takes.'
/** The refusal of a sign-in. own: may names be said here? */
function refusedWords (n, { own, left }) {
  const { why, whyUser, account } = n.now
  const who = (own && whyUser && isolate(whyUser)) || 'this name'
  const before = own && whyUser && account?.user && account.user !== whyUser ? ` The account before, ${isolate(account.user)}, is still kept.` : ''
  const say = {
    'wrong-password': () => (n.facts.oneAnswer ? `${n.name} did not take ${who} with this password, and does not say which of the two is wrong.` : `${n.name} did not take the password for ${who}.`) + (n.facts.firstSignInMakesAccount ? ' If the name is new, somebody else has it.' : ''),
    'bad-name': () => `${n.name} does not take a name such as ${who}. ${formWords(n.facts)}`,
    elsewhere: () => saidAt('elsewhere', n.facts)[0]?.text || `Your name signed in to ${n.name} from another program.`,
    silent: () => `${n.name} took the connection three times and said nothing. Mote has stopped trying.`,
    home: () => `The server of ${n.name} is in your own home, and nothing at home is reached through a VPN or a proxy. Mote tries it again once torrents connect another way.`,
    'no-name': () => 'Mote found no new name that was taken, or could not write down that it made one. It does not go on by itself.',
    'too-many-names': () => `Mote has made as many new names as it may for now. It goes on by itself ${dueWords(left)}.`
  }
  return (say[why]?.() || `${n.name} refused the sign-in, for a reason this page does not know.`) + before
}

/** How sharing stands on a network that can take from here. share: of readNets() */
function shareWords (share) {
  if (!share?.on) return T.shareOff
  if (share.why === 'unnamed') return T.unnamed
  if (share.why === 'left-unread') return T.leftUnread
  if (share.why === 'left-unreadable') return T.leftLost
  return share.why ? 'Nothing is shared, for a reason this page does not know.' : `Sharing ${songs(share.songs)}.`
}
const many = n => n.toLocaleString('en-US')
const songs = n => `${many(n)} ${n === 1 ? 'song' : 'songs'}`
/** What would be shared, for beside the tick. sum: GET /net/{id}/shared/summary, or null: it was not said. */
export function sumWords (sum) {
  const n = k => secs(sum?.[k])
  if (!isObj(sum) || [n('albums'), n('songs'), n('bytes')].includes(null)) return ''
  if (sum.why === 'unnamed') return T.unnamed
  if (sum.why === 'left-unread') return T.leftUnread
  if (sum.why === 'left-unreadable') return T.leftLost
  if (!n('songs')) return 'Nothing is there to share yet.'
  return `Now that is ${many(n('albums'))} ${n('albums') === 1 ? 'album' : 'albums'}, ${songs(n('songs'))}, ${fmtBytes(n('bytes'))}.`
}

// the row says "stopped" already
const beside = t => { const s = t.replace(/^Stopped: /, ''); return s[0].toUpperCase() + s.slice(1) }

/* ---- the rows ---- */

/**
 * One network's row. at: { gate, own, alive, bridge: 'ok' | 'silent' (its answer about its networks), speaks: [ids], now: seconds,
 * seen: readSeen() }
 * own: is this page on the bridge's own computer; null: not known yet.
 * -> { id, name, said, state, label, words, acts: [{ id, label }] }. state: works · checking · off · stopped · missing, as in the rows above it (uses.js).
 */
export function netRow (n, at) {
  const { gate = null, own = false, alive = true, bridge = 'ok', speaks = [], now = 0 } = at
  const row = (state, words, acts = [], label = T[state]) => ({ id: n.id, name: n.name, said: n.said, state, label, words: [words].flat().filter(Boolean).join(' '), acts: acts.filter(Boolean) })
  if (!alive || bridge === 'silent') return row('missing', T.silent)
  if (!n.facts) return speaks.includes(n.id) ? row('missing', T.unread) : row('missing', T.noDriver, [act('bridge', T.update)])
  if (!n.now) return row('checking', T.reading)
  const s = n.now
  const login = n.facts.account !== 'none'
  const def = n.facts.makesName === true
  const quiet = n.plugins?.length === 0 // no plugin here names it
  const made = def && s.account?.auto === true // the name the bridge made by itself
  const out = act('off', login && !def ? T.signOut : T.turnOff)
  const can = kindsOf(n.facts, n).length > 0
  // after a made login was forgotten, the sign-in screen offers to keep a new name
  const sheet = own && can && act('signin', def && !forgot(n) ? T.ownAccount : T.signIn)
  const account = login && own && s.account && act('account', T.account)
  const gives = login && n.facts.can.includes('share') && !!s.account && s.on
  const lost = gives && s.share?.on && s.share.why === 'left-unreadable'
  const shared = !gives ? '' : shareWords(s.share)
  const share = gives && (s.share?.on ? act('unshare', T.unshare) : own && act('share', T.share))
  const leftOut = s.leftSaved ? '' : T.leftNotSaved
  const saved = [s.saved ? '' : s.on ? T.notSavedOn : T.notSavedOff, leftOut].filter(Boolean).join(' ')
  const left = s.retryAt === null ? 0 : s.retryAt - now
  // where Mote makes the name: before the first search it is off, and not by the owner
  if (def && s.why === 'not-kept') return row('off', [T.notKept, saved], [sheet, account])
  if (def && s.why === 'first-use' && s.state === 'off') {
    if (quiet) return row('off', [s.account ? T.nameKept : T.unused, saved], [out, s.account ? account : sheet], T.on)
    return s.account
      ? row('off', [T.again2(own && s.account.user ? isolate(s.account.user) : 'before'), saved], [out, account], T.on)
      : row('off', [T.notYet, own === false && T.searchThere, saved], [out, sheet], T.on)
  }
  if (def && login && !s.account && s.state === 'off') return row('off', [T.isOff, saved], [act('on', T.turnOn), sheet])
  if (login && !s.account && ['off', 'signed-out'].includes(s.state)) {
    return row(s.on || !s.saved ? 'missing' : 'off', [T.notSignedIn, !can ? T.noWay : own === false && T.elsewhere, !s.saved && T.leftBehind, leftOut], [sheet, !s.saved && own && act('delete', T.deleteIt), def && s.on && out])
  }
  // a name that was called off or signed out before the network took it: another account may be kept behind it, so the owner says which one
  if (s.state === 'off' && login && s.account.waits) return row('off', [T.signedOut, own === false && T.elsewhere, saved], [sheet, account])
  if (s.state === 'off') return row('off', [login && !def ? T.signedOut : T.isOff, saved], [login ? act('on', def ? T.turnOn : T.signIn) : act('signin', T.turnOn), account])
  if (s.state === 'stopped') return row('stopped', [beside(stoppedWords(gate)), saved], [gate && (gate.why === 'choose' && gate.editable ? act('choose', GATE_TEXT.chooseHow) : act('gate', T.traffic)), out, s.share?.on && share, account])
  if (s.state === 'connecting') {
    if (s.why) return row('missing', [`${n.name} ${s.why === 'full' ? 'is full' : 'does not answer'}. Mote tries again ${dueWords(left)}.`, saved], [act('again', T.again), out, account])
    return row('checking', [!login ? 'Connecting.' : s.account?.kind === 'fresh' && !s.account.user ? 'Signing in with a new name.' : own && s.account?.user ? `Signing in as ${isolate(s.account.user)}.` : 'Signing in.', saved], [out, account])
  }
  if (s.state === 'ready') {
    const as = made ? (own && s.account.user ? `Connected as ${isolate(s.account.user)}, a name Mote made.` : 'Connected.')
      : own && s.account?.user ? `Signed in as ${isolate(s.account.user)}${s.account.kind === 'fresh' ? ', a new name since the bridge started' : ''}.` : 'Signed in.'
    const seen = own && at.seen?.[n.id]
    return row(lost ? 'missing' : 'works', [login ? as : T.noAccount, seen && seen.since === s.since && T.seen(seen.ip, s.via), shared, saved], [lost && own && act('looked', T.looked), out, share, account])
  }
  if (s.state === 'refused') {
    const mayTry = (s.account || !login) && !['too-many-names', 'denied'].includes(s.why)
    // denied: a name the bridge made was turned away for itself, and no other one follows
    const words = s.why === 'denied' ? T.refusesUs(n.name) : refusedWords(n, { own, left })
    return row('missing', [words, own === false && !s.account && T.elsewhere, saved], [mayTry && act('again', T.again), sheet && { ...sheet, label: def ? T.ownAccount : T.other }, out, account])
  }
  return row('missing', T.unread)
}

/* ---- the sign-in ---- */

const SEEN = ['persons', 'operatorSees', 'othersSee', 'searchesSeen', 'sharersFirst', 'noReset', 'unused']
/**
 * What the screen says before a sign-in, or before a network without an account is turned on: all from the bridge's facts.
 * In sight is what has to be known before the press, in few lines; the rest is said in full under two folds (`more`).
 * -> { title, kinds: [{ id, label, text, notes: in sight, more: in the fold }], lead, near, address, more: { label, lines } | null, press, nothing,
 *      share: { label, on, lines, right, more: { label, lines } } | null }
 */
export function signInModel (n) {
  const f = n.facts
  const quiet = n.plugins?.length === 0
  const said = saidAt('signin', f, { quiet }).filter(s => !(quiet && s.id === 'searchesSeen'))
  const pick = ids => said.filter(s => ids.includes(s.id)).map(s => s.text)
  const lead = pick(['rules', 'more'])
  if (f.account === 'none') return { title: n.name, kinds: [], lead: [...lead, ...pick(SEEN)], near: pick(['wayReads']), nothing: T.nothingShared, more: null, press: T.turnOn, address: f.seen.others.includes('address') }
  const kinds = kindsOf(f, n)
  // where Mote makes the name, only the owner's own account is typed, and nothing is shared until a tick says so
  const def = f.makesName === true
  const gives = f.can.includes('share')
  const fresh = saidAt('fresh', f).map(s => s.text)
  const notes = {
    kept: [[...pick(['nameSeen']), ...fresh], [...pick(['newName']), T.keeps]],
    fresh: [fresh, [T.freshSays, f.seen.others.includes('address') && T.freshAddress, f.line && T.freshLine].filter(Boolean)],
    own: [pick(['password']), [...pick(['nameSeen']), T.keeps]]
  }
  const typed = saidAt('typed', f).map(s => s.text).join(' ')
  const near = f.clearData ? `whoever carries your connection can read ${quiet ? 'and change what passes' : 'your searches'}` : ''
  // their seeing the address is its own line, by the way things go now (gate.js othersSee)
  const address = f.seen.others.includes('address')
  return {
    title: n.name,
    kinds: kinds.map(id => ({ id, label: T.ways[id][0], text: T.ways[id][1] || typed, notes: notes[id][0], more: notes[id][1] })),
    lead,
    address,
    near: [near && near[0].toUpperCase() + near.slice(1) + '.', ...(n.now?.via === 'proxy' ? saidAt('ownproxy', f).map(s => s.text) : [])].filter(Boolean),
    nothing: gives ? null : T.nothingShared,
    // on when nothing was chosen before; else as the owner left it
    share: gives ? { label: T.shareTick(kindWords(f.shares)), on: n.now?.account && n.now.share ? n.now.share.on : !def, lines: [...pick(['shareNow']), T.shareWhat], right: T.shareRight, more: { label: T.shareMore, lines: [T.shareLater, T.shareUntold, T.shareNever, T.shareApart] } } : null,
    more: { label: T.more, lines: pick(['wayReads', ...SEEN]) },
    press: gives ? T.signInShare : T.signIn,
    pressNot: T.signInNot
  }
}
/** The kinds of account this network can have, the one Mote proposes first. */
export const forgot = n => !!n.now && !n.now.account && n.now.state === 'signed-out'
/** n: with the state, where Mote makes the name: then only the owner's own account is typed, but after "forget". */
export const kindsOf = (f, n) => f.account !== 'user-pass' ? [] : f.makesName && !(n && forgot(n)) ? ['own'] : [f.firstSignInMakesAccount && 'kept', f.firstSignInMakesAccount && f.newEachStart && f.nameForm && 'fresh', 'own'].filter(Boolean)
/** The kind a sign-in opens with: the one in use, else the one Mote proposes. */
export const firstKind = n => { const all = kindsOf(n.facts, n); const k = n.now?.account?.kind; return all.includes(k) ? k : all[0] }

const ASCII = { ascii: /^[\x20-\x7e]+$/, word: /^[A-Za-z0-9_.-]+$/ }
function nameOk (user, form) {
  const n = [...user].length
  return !form ? n <= 255 : n >= form.min && n <= form.max && (!ASCII[form.chars] || ASCII[form.chars].test(user))
}
/** The body of PUT /net/{id}/account. give: the tick for sharing. -> { body } or { error, field }: what is wrong with what was typed, without repeating it. */
export function loginBody (kind, typed, f, give = false) {
  const share = give && f.can.includes('share')
  if (kind === 'fresh') return { body: { kind, share } }
  const user = String(typed.user ?? '').trim()
  if (!user) return { error: T.typeName, field: 'user' }
  if (!nameOk(user, f.nameForm)) return { error: formWords(f), field: 'user' }
  if (kind === 'kept') return { body: { kind, share, user, make: true } }
  const pass = String(typed.pass ?? '')
  if (!pass) return { error: T.typePass, field: 'pass' }
  if (new TextEncoder().encode(pass).length > 128 || /\p{Cc}/u.test(pass)) return { error: T.badPass, field: 'pass' }
  return { body: { kind, share, user, pass } }
}
/** The account that a new sign-in would take the place of: the one that the network took. sent: the login that goes out. -> { kind, user, on } | null */
export function olderOf (n, sent) {
  const a = n?.now?.account
  return a && a.user && !a.waits && a.user !== nameOf(sent?.user) ? { kind: a.kind, user: a.user, on: n.now.on } : null
}
/** What the sign-in begins with: the account before a called-off one, else the name that waits (its password is still there), else nothing typed. */
export function beginWith (n, older = null) {
  const a = n.now?.account; const kinds = kindsOf(n.facts, n)
  if (n.facts.makesName && !forgot(n)) return { kind: kinds[0], user: older?.kind === 'own' ? older.user : '' }
  if (older && kinds.includes(older.kind)) return { kind: older.kind, user: older.kind === 'fresh' ? '' : older.user }
  return { kind: firstKind(n), user: a?.waits && a.kind === 'kept' && firstKind(n) === 'kept' ? a.user : '' }
}
/**
 * How the sign-in that was just sent stands. floor: `since` of the first answer after it was taken: what says less is from before, and
 * without one (null) nothing is known yet. as: the login that was sent, { kind, user }, null for a network without one.
 * -> { is: 'wait' | 'ready' | 'later' | 'no' | 'other': the bridge is at another login by now, text }
 */
export function outcomeOf (n, floor, at, as = null) {
  if (!n?.now || floor === null || (n.now.since !== null && n.now.since < floor)) return { is: 'wait', text: T.asking }
  const { state, account, whyUser } = n.now
  const user = as && nameOf(as.user) // as the bridge's answer is read
  if (as && ((state === 'ready' && (account?.kind !== as.kind || (user && account.user !== user))) || (state === 'refused' && user && whyUser && whyUser !== user))) return { is: 'other', text: '' }
  const r = netRow(n, { ...at, own: true })
  return { is: { works: 'ready', checking: 'wait' }[r.state] || (n.now.state === 'connecting' || n.now.state === 'stopped' ? 'later' : 'no'), text: r.words }
}

/**
 * Why the bridge did not do it, in words, and what can be pressed then: never what was typed. what: 'signin' (a login),
 * 'again', 'on', 'off', 'name', 'show' or 'forget'. err: { status, message: the bridge's fixed word, retry: seconds }
 * -> { text, acts }
 */
export function netError (err, n, { what = 'signin', gate = null } = {}) {
  const say = (text, ...acts) => ({ text, acts })
  const { status = 0, message = '', retry = 0 } = err || {}
  if (!status) return say(what === 'signin' ? 'The bridge did not answer, so this page does not know whether it signs in. Its row says so once the bridge answers.' : 'The bridge did not answer. Try again.')
  if (status === 403) return say(T.elsewhere)
  if (status === 429) return say(`That was pressed too often. Try again ${dueWords(retry || 60)}.`)
  if (message === 'too-many-waiting') {
    const last = n.now?.account?.kind === 'kept' && n.now.account.waits
    return say(`Eight names that Mote made still wait for an answer from ${n.name}, and it makes no more until one is answered. ${last ? 'Try the last one again, sign' : 'Sign'} in with an account you have, or forget them all.`, ...(last ? [act('again', T.again)] : []), act('forget', T.forgetAll))
  }
  if (message === 'not-saved') return what === 'forget' ? say(T.notForgotten, act('forget', T.again)) : say(`The bridge could not write to its folder, or not read what is saved there, so it sent nothing to ${n.name}. Look whether the disk is full, then try again.`)
  if (message === 'stopped') return say(`${stoppedWords(gate)} Nothing was sent to ${n.name}.`)
  if (message === 'unchecked') return say(`Mote could not check your proxy in time. Nothing was sent to ${n.name}. Try again.`)
  if (message === 'cache-off') return say('This bridge keeps nothing in this run, so it cannot keep a password it makes. Choose another way to sign in.')
  if (message === 'signed-out' || message === 'no-account') return say(what === 'show' ? 'There is no password to show.' : T.notSignedIn)
  if (message === 'off') return say(T.isOff)
  if (message === 'share') return say(T.nothingShared)
  if (message === 'user') return say(formWords(n.facts))
  if (message === 'pass') return say(T.badPass)
  if (message === 'no-driver') return say(T.noDriver)
  return say('The bridge did not do it. Reload the page, then try again.')
}

/* ---- the account ---- */

/** The account that is there, for the owner's own page. -> { title, user, text, mayShow } or null */
export function accountModel (n) {
  const a = n?.now?.account
  if (!a || !n.facts) return null
  return { title: n.name, user: a.user, text: T[a.kind] || '', mayShow: a.kind === 'kept' }
}
/** What is said before a login is forgotten. all: also those that wait for an answer; 'left': only what may still lie in the file, with nobody signed in. */
export function forgetModel (n, all = false) {
  if (all === 'left') return { title: 'delete what is saved?', lines: [`The bridge deletes every login for ${n.name} that is still in its file on this computer. The accounts themselves stay at ${n.name}.`], yes: 'delete', done: T.deleted }
  const kept = all || n.now?.account?.kind === 'kept'
  return {
    title: all ? 'forget all these names?' : 'forget this account?',
    lines: [
      `Mote signs out of ${n.name} and deletes ${all ? 'every name and password it holds for it, also the one you used until now,' : 'the name and its password'} from this computer. What has arrived stays in your library.`,
      kept && !n.facts?.passwordReset && 'Nobody can bring back a password that Mote made. If you want to keep the name, show the password first and write it down.',
      n.now?.account?.kind !== 'fresh' && `The account itself stays at ${n.name}: Mote cannot delete it there.`
    ].filter(Boolean),
    yes: 'forget',
    done: T.forgot
  }
}

/** The network whose one notice about sharing is due: its first song is here and nobody was asked. -> the network, or undefined */
export const firstDue = nets => nets.find(n => n.facts?.makesName && n.now?.first && n.now.on && !n.now.shares && n.now.account?.kind !== 'own' && n.facts.can.includes('share'))

/* ---- the mark in the header ---- */

/**
 * One mark for all networks together: is music from here offered to anybody? null while no network is on that can take any.
 * -> { word, is: 'on' | 'stopped' | '', text, lines: [a sentence for each network], stop: the ids to end it for in one press }
 */
export function netMarkOf (nets, { alive = true, gate = null } = {}) {
  const on = nets.filter(n => n.now?.on && (n.now.shares || n.facts?.can.includes('share')))
  if (!on.length) return null
  const lines = on.map(n => `${n.name}: ${!n.now.shares ? 'nothing of yours is shared.' : n.now.state === 'ready' ? 'others there can see what you share and fetch it.' : 'sharing waits until you are connected there.'}`)
  if (!alive) return { word: 'not known', is: '', text: T.silent, lines: [], stop: [] }
  const sharing = on.filter(n => n.now.shares)
  const stop = sharing.map(n => n.id)
  if (sharing.some(n => n.now.state === 'ready')) return { word: 'sharing', is: 'on', text: 'Others can fetch what you share.', lines, stop }
  if (sharing.some(n => n.now.state === 'stopped')) return { word: 'sharing stopped', is: 'stopped', text: `${stoppedWords(gate)} Nobody can see or fetch what you share.`, lines: [], stop }
  return { word: 'not sharing', is: '', text: 'Nobody can see or fetch anything of yours.', lines, stop }
}
