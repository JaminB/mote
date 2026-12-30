// Networks beside torrents, the page's side. Mote knows none by name: a plugin brings a network's id, a name and one sentence,
// and the bridge states the facts about it (GET /net/drivers). Every sentence about risk is made here from those
// facts, so a plugin can neither leave one out nor soften it. Pure; app.js draws it and asks the bridge.
import { NET_ID } from './netitem.js'
import { plainText, USES } from './plugin-manifest.js'

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v)

/* ---- what the bridge says ---- */

const SEEN_OPERATOR = ['name', 'password', 'address', 'searches', 'fetches']
const SEEN_OTHERS = ['name', 'presence', 'address', 'searches', 'list', 'counts', 'fetches', 'messages']
export const FACT_LIMITS = { drivers: 32, hosts: 8, name: 40, rules: 200 }
const KINDS = ['music', 'film', 'book']
const bool = v => typeof v === 'boolean'
const oneOf = (...all) => v => all.includes(v)
const listOf = all => v => Array.isArray(v) && v.every(x => all.includes(x)) && new Set(v).size === v.length
const count = v => Number.isSafeInteger(v) && v >= 0
const orNull = ok => v => v === null || ok(v)
const shaped = shape => Object.assign(v => isObj(v) && Object.entries(shape).every(([k, ok]) => ok(v[k])), { shape })
// a fact a bridge may leave out: left out it reads as no. makesName: the bridge makes the name itself at the first search
const MAY = { makesName: bool }
// a key this page has no words for, also one level down
const hasMore = (v, shape) => Object.keys(v).some(k => !Object.hasOwn(shape, k) && !(shape === FACTS && Object.hasOwn(MAY, k)) || (Object.hasOwn(shape, k) && isObj(v[k]) && shape[k].shape && hasMore(v[k], shape[k].shape)))
function httpsAddress (v) {
  if (!plainText(v, FACT_LIMITS.rules)) return false
  try { const u = new URL(v); return u.protocol === 'https:' && !u.username && !u.password } catch { return false }
}
const NAME_FORM = shaped({ min: count, max: count, chars: oneOf('ascii', 'word', 'any') })
const FACTS = {
  id: v => typeof v === 'string' && NET_ID.test(v),
  name: v => plainText(v, FACT_LIMITS.name),
  rules: orNull(httpsAddress),
  foreign: bool,
  can: listOf(['search', 'browse', 'share']),
  kinds: v => listOf(KINDS)(v) && v.length > 0,
  shares: listOf(KINDS),
  sources: oneOf('persons', 'servers'),
  account: oneOf('none', 'user-pass', 'url-user-pass'),
  firstSignInMakesAccount: bool,
  newEachStart: bool,
  passwordReset: bool,
  onePlace: bool,
  oneAnswer: bool,
  lists: bool,
  nameForm: Object.assign(orNull(v => NAME_FORM(v) && v.min >= 1 && v.min <= v.max), { shape: NAME_FORM.shape }),
  unusedNameDays: orNull(v => count(v) && v > 0),
  madeUpNames: oneOf('allowed', 'unsaid', 'against'),
  clearLogin: bool,
  clearData: bool,
  checks: bool,
  line: bool,
  ordered: bool,
  listSeen: bool,
  sharersFirst: bool,
  seen: shaped({ operator: listOf(SEEN_OPERATOR), others: listOf(SEEN_OTHERS) }),
  limits: shaped({ searchesAMinute: orNull(count), collect: orNull(count), signInsADay: orNull(count), sameAddress: orNull(count) }),
  hosts: v => Array.isArray(v) && v.length <= FACT_LIMITS.hosts && v.every(x => typeof x === 'string' && x.length <= 253 && /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/.test(x)),
  talk: shaped({ direct: bool, rooms: bool })
}

/**
 * One driver's record, checked field by field. A missing field or a value this page does not know makes the whole record
 * unusable (null): half a record would leave a risk unsaid. Fields this page does not know are left out, and `more: true`
 * says that there were some, which is said too.
 */
export function factsOf (v) {
  if (!isObj(v) || !Object.entries(FACTS).every(([k, ok]) => ok(v[k]))) return null
  if (Object.entries(MAY).some(([k, ok]) => v[k] !== undefined && !ok(v[k]))) return null
  if (v.shares.some(k => !v.kinds.includes(k)) || v.can.includes('share') !== v.shares.length > 0) return null
  return { ...Object.fromEntries(Object.keys(FACTS).map(k => [k, v[k]])), name: v.name.trim(), ...(v.makesName && { makesName: true }), ...(hasMore(v, FACTS) && { more: true }) }
}
/** The answer of GET /net/drivers, { drivers: [record] } -> the usable records, each id once. */
export function driversOf (answer) {
  const all = Array.isArray(answer?.drivers) ? answer.drivers.slice(0, FACT_LIMITS.drivers).map(factsOf).filter(Boolean) : []
  return all.filter((f, i) => all.findIndex(x => x.id === f.id) === i)
}
const STATES = ['off', 'signed-out', 'connecting', 'ready', 'refused', 'stopped']
/** The answer of GET /net -> [{ id, on, state, account, shares }]: what the page needs of it here. null when it is no such answer. */
export function statesOf (answer) {
  if (!Array.isArray(answer?.networks)) return null
  return answer.networks.filter(n => isObj(n) && typeof n.id === 'string' && NET_ID.test(n.id) && bool(n.on))
    .map(n => ({ id: n.id, on: n.on, state: STATES.includes(n.state) ? n.state : 'unavailable', account: isObj(n.account), shares: n.on && n.share?.on === true, ...(typeof n.why === 'string' && /^[a-z-]{1,32}$/.test(n.why) && { why: n.why }) }))
}

/* ---- the sentences ---- */

const and = l => l.length < 2 ? l.join('') : l.slice(0, -1).join(', ') + ' and ' + l[l.length - 1]
const KIND_WORDS = { music: 'music', film: 'films', book: 'books' }
const SEES = {
  operator: { name: 'your name', password: 'your password', address: 'your address', searches: 'what you search', fetches: 'what you fetch' },
  // name, address and searches have sentences of their own
  others: { presence: 'when you are there', list: 'a list of what you share', counts: 'how much you share', fetches: 'what you fetch', messages: 'what you write there' }
}
const sees = who => f => f.seen[who].map(x => SEES[who][x]).filter(Boolean)
const others = what => f => f.seen.others.includes(what)
const account = f => f.account !== 'none'
const shares = f => f.can.includes('share')
/** at: the screens that show it; when: the fact it stands for; say: (the words to fill in, the facts). */
export const SENTENCES = [
  { id: 'persons', at: ['install', 'signin'], when: f => f.sources === 'persons', say: w => `What comes from ${w.name} comes from single people’s computers.` },
  { id: 'searches', at: ['install'], when: others('searches'), say: w => `Whoever is on ${w.name}, the maker of this plugin included, can see your name there beside what is searched.` },
  { id: 'address', at: ['install'], when: others('address'), say: () => 'Whoever you fetch from, and that can be the maker of this plugin, sees your address, or your proxy’s or VPN’s.' },
  { id: 'operatorSees', at: ['install', 'signin'], when: f => sees('operator')(f).length > 0, say: (w, f) => `Whoever runs ${w.name} can see ${and(sees('operator')(f))}.` },
  { id: 'othersSee', at: ['install', 'signin'], when: f => sees('others')(f).length > 0, say: (w, f) => `Others there can see ${and(sees('others')(f))}.` },
  { id: 'listSeen', at: ['install'], when: f => f.listSeen, say: w => `A ${w.source} is told who looks at their list.` },
  { id: 'clearLogin', at: ['install'], when: f => f.clearLogin, say: w => `${w.name} takes your password unencrypted.` },
  { id: 'clearData', at: ['install'], when: f => f.clearData, say: () => 'Searches and files travel unencrypted: whoever carries your connection can read and change them.' },
  { id: 'unchecked', at: ['install'], when: f => !f.checks, say: () => 'Nothing can check that a file arrived unchanged.' },
  { id: 'checked', at: ['install'], when: f => f.checks, say: () => 'Files are checked when they arrive.' },
  { id: 'share', at: ['install'], when: f => shares(f) && account(f) && !f.makesName, say: w => `Signing in there shares your kept and cached ${w.kinds}, unless you say no at the sign-in.` },
  { id: 'made', at: ['install'], when: f => f.makesName === true && account(f), say: (w, f) => `At your first search for music Mote makes a name there, which goes there with this computer’s address (or your proxy’s or VPN’s) and what you search${shares(f) ? '; nothing of yours is shared until you say so' : ''}.` },
  { id: 'shareOpen', at: ['install'], when: f => shares(f) && !account(f), say: w => `Turning it on shares your kept and cached ${w.kinds} there, unless you say no then.` },
  { id: 'foreign', at: ['install'], when: f => f.foreign, say: w => `${w.name} is run by others. They have rules of their own${w.rules ? ` (${w.rules})` : ''} and can refuse Mote.` },

  { id: 'more', at: ['install', 'signin'], when: f => f.more === true, say: w => `Your bridge says more about ${w.name} than this page can show. Reload the page to see it.` },

  { id: 'rules', at: ['signin'], when: f => f.foreign, say: w => `${w.name} is not part of Mote. It has rules of its own${w.rules ? ` (${w.rules})` : ''} and can refuse Mote.` },
  { id: 'newName', at: ['signin'], when: f => f.firstSignInMakesAccount, say: () => 'If nobody has this name yet, it is yours from the first sign-in.' },
  { id: 'newNameTyped', at: ['typed'], when: f => f.firstSignInMakesAccount, say: () => 'If this name is new, it is made now.' },
  { id: 'password', at: ['signin'], when: f => f.clearLogin, say: w => `The password goes to ${w.name} unencrypted: never one you use anywhere else.` },
  { id: 'noReset', at: ['signin'], when: f => account(f) && !f.passwordReset, say: w => `${w.name} cannot give you a new password. If it is lost, the name is lost.` },
  { id: 'nameSeen', at: ['signin'], when: others('name'), say: () => 'Everyone there sees this name, so do not use your own.' },
  { id: 'addressSeen', at: ['signin', 'share'], when: others('address'), say: () => 'They also see the address you come from: your proxy’s, your VPN’s, or this computer’s.' },
  { id: 'searchesSeen', at: ['signin'], when: others('searches'), say: w => `Whoever is on ${w.name}, the maker of a plugin included, can see your name there beside what is searched.` },
  { id: 'sharersFirst', at: ['signin'], when: f => f.sharersFirst, say: () => 'Some people there give only to those who share.' },
  { id: 'shareNow', at: ['signin'], when: shares, say: w => `Anyone on ${w.name} can then see the list and fetch the files.` },
  { id: 'madeUp', at: ['fresh'], when: f => f.madeUpNames === 'against', say: w => `${w.name}’s own rules do not allow made-up names. They may close such a name or refuse this address.` },
  { id: 'unused', at: ['signin'], when: f => f.unusedNameDays !== null, say: (w, f) => `A name that is not used for ${f.unusedNameDays} ${f.unusedNameDays === 1 ? 'day' : 'days'} is given up there.` },
  { id: 'wayReads', at: ['signin'], when: f => f.clearData, say: () => 'Whoever carries your connection can read your searches and change files on the way.' },
  { id: 'elsewhere', at: ['elsewhere'], when: f => f.onePlace, say: w => `Your name signed in from another program. ${w.name} lets a name be in one place at a time.` },
  { id: 'looked', at: ['list'], when: f => f.listSeen, say: w => `${w.who} can see that ${w.you} looked at this list.` },
  { id: 'offered', at: ['offer'], when: f => !f.checks, say: () => 'Nobody can check it before the file is here.' },
  { id: 'foundProxy', at: ['proxy'], when: f => f.clearLogin, say: w => `Your proxy was found by a plugin. ${w.name} goes only through a proxy you typed in yourself, or without one: whoever runs it could read your password and change the files.` },
  { id: 'budget', at: ['budget'], when: () => true, say: w => `Mote sends only so many searches a minute. Try again in ${w.n} ${w.n === 1 ? 'second' : 'seconds'}.` }
]
/**
 * What a screen says about a network. at: install · signin · typed (an account typed in) · fresh (a new name at each
 * start) · share (what I share) · elsewhere (thrown out by another program) · list (someone's list) · offer (a file) ·
 * proxy (one a plugin found) · budget. more: what only that moment knows ({ who, you } or { n }).
 */
export const sentencesAt = (at, f, more) => saidAt(at, f, more).map(s => s.text)
/** The same with each sentence's id, for a screen that puts them in different places. -> [{ id, text }] */
export function saidAt (at, f, more = {}) {
  const w = { ...more, name: f.name, source: f.sources === 'persons' ? 'person' : 'server', kinds: and(f.shares.map(k => KIND_WORDS[k])), rules: f.rules }
  return SENTENCES.filter(s => s.at.includes(at) && s.when(f)).map(s => ({ id: s.id, text: s.say(w, f) }))
}

/* ---- the install dialog ---- */

// A plugin's words stand in quotation marks that they cannot close, so that a name such as "X. Mote checked it" does not read as Mote's.
// Everything that is or looks like such a mark becomes a plain apostrophe, several in a row one ("’’" looks like "”").
export const quoted = v => `“${v.replace(/['"\p{Pi}\p{Pf}‚„⹂＂〝〞〟″‴⁗‶‷ʺ˝ˮ״〃❛-❠\u{1F676}-\u{1F678}]+/gu, '\'')}”`
const useLine = {
  search: name => `Search ${name} as you.`,
  browse: (name, source) => `Look through what one ${source} there offers.`,
  fetch: () => 'Fetch files from there, only after you press something in this plugin.'
}
export const NETWORK_TEXT = {
  lead: 'Networks it may use:',
  says: 'In the plugin’s words:',
  may: 'There the plugin may:',
  knows: 'What your bridge says of it:',
  noBridge: name => `${name} needs the bridge. Mote cannot say yet what it shows of you. Nothing of it works until then.`,
  noDriver: name => `This bridge cannot speak to ${name}.`,
  unread: name => `Your bridge can speak to ${name}, but this page cannot read what it says of it. Reload the page before you agree.`,
  silent: name => `The bridge did not say what it knows of ${name}, so Mote cannot say yet what it shows of you.`,
  signedIn: name => `You are signed in to ${name} now: this plugin can use it at once.`,
  isOn: name => `${name} is on now: this plugin can use it at once.`,
  unsure: name => `The bridge did not say whether ${name} is on now. If it is, this plugin can use it at once.`
}
/**
 * A block for each network of a manifest. bridge: 'none', 'silent' (it did not answer) or 'ok'; drivers: driversOf() its
 * answer; speaks: the ids /bridge names; states: statesOf() what is on there now, null when it did not say; diff: grantDiff().networks of an update, or null for a new install.
 * -> [{ id, title, about, added, changed, uses: [{ text, added }], now: sentence | null, facts: [sentence], end: sentence | null }]
 * Either `facts` or `end` is there: without a driver nothing is claimed about the network. now: the plugin can start at once.
 */
export function networkBlocks (manifest, { bridge = 'none', drivers = [], speaks = [], states } = {}, diff = null) {
  return (manifest.networks || []).map(n => {
    const f = bridge === 'ok' ? drivers.find(d => d.id === n.id) : null
    const d = diff?.find(x => x.id === n.id)
    const name = f ? f.name : quoted(n.name)
    const on = bridge === 'ok' && states?.find(x => x.id === n.id && x.on)
    const source = !f ? 'person or server' : f.sources === 'persons' ? 'person' : 'server'
    return {
      id: n.id,
      title: f && f.name !== n.name ? `${quoted(n.name)} (its driver calls it ${f.name})` : name,
      about: quoted(n.about),
      added: !!d?.added,
      changed: !!d?.changed.length,
      uses: n.use.map(u => ({ text: useLine[u](name, source), added: !!d?.use.includes(u) })),
      now: on ? NETWORK_TEXT[on.account ? 'signedIn' : 'isOn'](name) : f && states === null ? NETWORK_TEXT.unsure(name) : null,
      facts: f ? sentencesAt('install', f) : [],
      end: f ? null : NETWORK_TEXT[bridge === 'ok' ? speaks.includes(n.id) ? 'unread' : 'noDriver' : bridge === 'silent' ? 'silent' : 'noBridge'](name)
    }
  })
}
/** An installed plugin's networks in its row's list of access: "“Example”: search, fetch". */
export const networkAccess = manifest => (manifest.networks || []).map(n => `${quoted(n.name)}: ${n.use.filter(u => USES.includes(u)).join(', ')}`)

/**
 * `first` of a search: the page's word that a plugin which is on declares this network, and how the owner asked ('typed' or
 * 'pressed'). The bridge then makes a name there if it has none, so it goes only where all of this holds. -> how | undefined
 */
/** A network's last plugin left: 'left' where Mote makes the name (not the owner's "turn off"), else 'off'. */
export const partingCall = f => f?.makesName ? 'left' : 'off'
export const firstWord = (how, f, named, kind) => how && f?.makesName && named && kind === 'audio' ? how : undefined

/* ---- which networks there are for this page ---- */

// rows of host.list(): one that is turned off, or being removed, declares nothing
const declaring = plugins => plugins.filter(p => p.rec.enabled && p.state !== 'removing' && p.rec.manifest.networks?.length)
  .sort((a, b) => a.rec.id < b.rec.id ? -1 : 1)
/**
 * The networks that appear: each one a plugin that is on declares, once, however many plugins do. Before a driver answered
 * it has the words of the plugin whose id sorts first, and `said` says that they are a plugin's: drawn in quotation marks (quoted). One that is on at the bridge without a plugin here has no
 * row and no search, but while it shares it stands in the header and in "what I share" (`only: 'share'`): what leaves
 * this computer is never hidden.
 * -> [{ id, name, said, about, plugins: [ids], facts, state, only }]
 */
export function appearing (plugins, { drivers = [], states = [] } = {}) {
  const out = new Map()
  const facts = id => drivers.find(d => d.id === id) || null
  const state = id => (facts(id) && states.find(s => s.id === id)?.state) || 'unavailable'
  for (const p of declaring(plugins)) {
    for (const n of p.rec.manifest.networks) {
      if (out.has(n.id)) out.get(n.id).plugins.push(p.rec.id)
      else out.set(n.id, { id: n.id, name: facts(n.id)?.name || n.name, said: !facts(n.id), about: n.about, plugins: [p.rec.id], facts: facts(n.id), state: state(n.id), only: null })
    }
  }
  for (const s of states) if (s.shares && !out.has(s.id)) out.set(s.id, { id: s.id, name: facts(s.id)?.name || s.id, said: false, about: null, plugins: [], facts: facts(s.id), state: s.state, only: 'share' })
  return [...out.values()]
}

/**
 * The networks that go with this plugin: those no other plugin that is on declares. next: the networks of the version that
 * replaces it, which stay. -> [{ id, name }]
 */
export function lastOf (id, plugins, next = []) {
  const all = declaring(plugins)
  const rest = new Set([...next, ...all.filter(p => p.rec.id !== id).flatMap(p => p.rec.manifest.networks)].map(n => n.id))
  return (all.find(p => p.rec.id === id)?.rec.manifest.networks || []).filter(n => !rest.has(n.id)).map(n => ({ id: n.id, name: n.name }))
}
/**
 * The plugins as they are stored: another tab may have removed or replaced one that this tab still lists. list(): the stored
 * records; here(): this tab's rows, host.list().
 */
export async function storedNow (list, here) {
  try {
    const recs = await list()
    return recs.map(rec => ({ id: rec.id, rec, state: here().find(p => p.id === rec.id)?.state === 'removing' ? 'removing' : 'idle' }))
  } catch { return here().filter(p => p.state !== 'changed') }
}
/**
 * Which of these networks a plugin of another browser names: a package on the bridge's disk that this browser has not got. One it has
 * tells nothing (the copy there may be its own). list(): the bridge's packages; here: ids installed here; read(id): that package's
 * manifest, or null when this page cannot read the package.
 * -> { named: Set, unread: how many this page cannot read, failed: how many did not come }. With any of the last two nothing may be turned off.
 */
export async function namedElsewhere (ids, { list, here, read }) {
  const out = { named: new Set(), unread: 0, failed: 0 }
  if (!ids.length) return out
  for (const { id } of (await list()).filter(p => !here.includes(p.id))) {
    let m
    try { m = await read(id) } catch { out.failed++; continue }
    if (!m) { out.unread++; continue }
    for (const n of m.networks || []) if (ids.includes(n.id)) out.named.add(n.id)
  }
  return out
}
/**
 * Networks left on, now that the bridge answers. ids: those nobody here names; elsewhere: namedElsewhere(); off(id): turns one off at the bridge;
 * same(): is it still that bridge. -> { still: ids to try again, unsure: ids left on because a package there cannot be read } or null: another bridge
 */
export async function endLeft (ids, elsewhere, { off, same }) {
  const go = ids.filter(id => !elsewhere.named.has(id))
  if (elsewhere.failed || elsewhere.unread) return { still: go, unsure: elsewhere.failed ? [] : go }
  const still = []
  for (const id of go) {
    if (!await same()) return null
    try { await off(id) } catch (err) { if (err.status !== 404) still.push(id) }
  }
  return { still, unsure: [] }
}
/** Whether a plugin that is on names the network. */
export const isNamed = (id, plugins) => declaring(plugins).some(p => p.rec.manifest.networks.some(n => n.id === id))
/**
 * What a network's last plugin leaving does and says, be it removed, turned off or (update) replaced by a version without the
 * network. last: lastOf(); states: statesOf() the bridge's answer; speaks: the ids /bridge names. A network it speaks whose
 * state this page cannot read may be on: that is said, never passed over.
 * -> { lines, names: { id: its name in a sentence }, ids, unread: [ids], forget: { label, ids } | null }
 */
export function partingOf (last, { drivers = [], states = null, speaks = [] } = {}, update = false) {
  const there = last.map(n => ({ ...n, f: drivers.find(d => d.id === n.id), s: states?.find(s => s.id === n.id) })).filter(n => n.s || speaks.includes(n.id))
    .map(n => ({ ...n, name: n.f?.name || quoted(n.name) }))
  const held = there.filter(n => n.s?.account)
  return {
    lines: there.map(n => {
      const does = !n.s
        ? 'This page could not read the bridge’s answer about it, so it may still be on there. Mote asks the bridge to turn it off.'
        : n.s.on && `Mote ${n.f?.makesName ? 'disconnects from it' : n.s.account ? 'signs out there' : 'turns it off'}, for your other browsers too${n.f && !shares(n.f) ? '' : ', and stops sharing with it'}.`
      return [update ? `This version no longer uses ${n.name}, and no other plugin that is on in this browser does.` : `This is the last plugin for ${n.name} in this browser.`, does, 'What has arrived stays in your library.'].filter(Boolean).join(' ')
    }),
    names: Object.fromEntries(there.map(n => [n.id, n.name])),
    ids: there.map(n => n.id),
    unread: there.filter(n => !n.s).map(n => n.id),
    forget: held.length ? { label: `also forget the ${held.length === 1 ? 'account' : 'accounts'} on this computer`, ids: held.map(n => n.id) } : null
  }
}
// later: this browser can turn it off once the bridge answers again (leftWith)
const after = (them, later) => later ? `Mote turns ${them} off when this bridge answers this browser again, for your other browsers too, unless a plugin that is on here, or one on the bridge’s disk that this browser does not have, names ${them} by then.` : `Mote does not turn ${them} off later.`
/** What was not done at the bridge. names: as they stand in a sentence. The owner's plugin goes all the same when he says so. */
export const PARTING_TEXT = {
  silent: (names, later) => names.length === 1
    ? `The bridge is not answering, so ${names[0]} stays on there, with what it shares, if it is on now. ${after('it', later)}`
    : `The bridge is not answering, so ${and(names)} stay on there, with what they share, if they are on now. ${after('them', later)}`,
  notOff: (names, why, later) => `The bridge did not turn ${and(names)} off (${why}), so ${names.length === 1 ? 'it' : 'they'} may still be on there and share. ${after(names.length === 1 ? 'it' : 'them', later)}`,
  isOff: names => `${and(names)} ${names.length === 1 ? 'is' : 'are'} already off.`,
  notForgotten: (names, why) => `The bridge did not forget the account for ${and(names)} (${why}), so it stays on that computer.`
}
/**
 * The bridge's part of it, for app.js, which asks and draws. facts: { bridge, speaks, drivers }; get, off, forget: the bridge's
 * calls; still(ids): those that no other plugin names at the moment of the press; leave(ids): notes them for later, null
 * when that cannot be done; why(err): in words.
 * -> null (nothing to say or do) | { lines, forget, anyway, end(forgetToo) }. end -> null (done), or what was not done:
 * { lines, leave() }. anyway: the page does not know what is on there, and the button says so.
 */
export async function parting (last, { facts, get, off, forget, still, leave, why }, update = false) {
  if (!last.length || (facts.bridge === 'ok' && !last.some(n => facts.speaks.includes(n.id)))) return null
  const note = async ids => { if (leave && ids.length) await leave(ids) }
  const said = facts.bridge === 'ok' && await get().then(a => ({ states: statesOf(a) }), () => null)
  if (!said) {
    return { lines: [PARTING_TEXT.silent(last.map(n => quoted(n.name)), !!leave)], forget: null, anyway: true, end: async () => { await note(await still(last.map(n => n.id))); return null } }
  }
  const p = partingOf(last, { drivers: facts.drivers, states: said.states, speaks: facts.speaks }, update)
  const ask = async (ids, call) => {
    const out = { done: [], not: [], why: '' }
    for (const id of ids) try { await call(id); out.done.push(id) } catch (err) { if (err.status !== 404) { out.not.push(id); out.why = why(err) } } // 404: the bridge has no such network
    return out
  }
  const names = ids => ids.map(id => p.names[id])
  return {
    lines: p.lines,
    forget: p.forget,
    anyway: p.unread.length > 0,
    end: async forgetToo => {
      const go = await still(p.ids)
      const on = await ask(go, off) // also one that was off when the dialog opened: it does no harm twice
      const kept = await ask(forgetToo && p.forget ? p.forget.ids.filter(id => go.includes(id)) : [], forget)
      if (!on.not.length && !kept.not.length) return null
      const lines = [on.not.length && PARTING_TEXT.notOff(names(on.not), on.why, !!leave), on.done.length && PARTING_TEXT.isOff(names(on.done)), kept.not.length && PARTING_TEXT.notForgotten(names(kept.not), kept.why)]
      return { lines: lines.filter(Boolean), leave: () => note(on.not) }
    }
  }
}

/* ---- networks left on at a bridge that did not answer ---- */

// { bridge: [ids] } in the page's own store; bridge: the sum of its token, never the token.
/** all with these ids left on at that bridge; none: the bridge has no entry any more. */
export function leftWith (all, bridge, ids) {
  const rest = Object.fromEntries(Object.entries(isObj(all) ? all : {}).filter(([k]) => k !== bridge))
  return ids.length ? { ...rest, [bridge]: [...new Set(ids)] } : rest
}
/** The ids left on at that bridge. */
export const leftAt = (all, bridge) => (isObj(all) && Object.hasOwn(all, bridge) && Array.isArray(all[bridge]) ? all[bridge] : []).filter(id => typeof id === 'string' && NET_ID.test(id))

/* ---- what a plugin gets of the bridge's answers ---- */

const HANDLE = /^n([sfdp])_[A-Za-z0-9_-]{22}$/
/** What a handle stands for: 's' a search, 'f' a file, 'd' a folder, 'p' a person or server. null when it is none. */
export const handleKind = v => (typeof v === 'string' && HANDLE.exec(v)?.[1]) || null
const isKind = (v, k) => handleKind(v) === k
const NAME_MAX = 255
const cut = (v, max = NAME_MAX) => [...v].slice(0, max).join('')
const names = v => Array.isArray(v) ? v.filter(x => typeof x === 'string') : []
const numOr = v => typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null
const boolOr = v => typeof v === 'boolean' ? v : null
export const PATH_SHOWN = 3
/**
 * A row of the bridge as a plugin gets it (spec A4, File): only these keys. The bridge's row also has the name of whose file it is
 * and the whole path, which can hold a real name: both stay here. null when it is no row.
 */
export function forPlugin (row) {
  if (!isObj(row) || !isKind(row.file, 'f') || !isKind(row.from, 'p') || !isKind(row.folder, 'd') || typeof row.name !== 'string' || !row.name || !count(row.size)) return null
  const a = isObj(row.audio) ? row.audio : {}
  const v = isObj(row.video) ? row.video : null
  const who = row.fromName
  return {
    file: row.file,
    from: row.from,
    folder: row.folder,
    name: cut(row.name),
    path: names(row.path).slice(-PATH_SHOWN).filter(x => x !== who).map(x => cut(x)),
    size: row.size,
    ext: typeof row.ext === 'string' && /^[a-z0-9]{1,8}$/.test(row.ext) ? row.ext : '',
    audio: { bitrate: numOr(a.bitrate), vbr: boolOr(a.vbr), duration: numOr(a.duration), rate: numOr(a.rate), depth: numOr(a.depth) },
    ...(v && { video: { duration: numOr(v.duration), width: numOr(v.width), height: numOr(v.height) } }),
    free: boolOr(row.free),
    speed: numOr(row.speed),
    queue: numOr(row.queue),
    checked: row.checked === true,
    have: null
  }
}
/**
 * The same for one page of a folder (A4, Listing): its own name is the last of the three. top: it is all that a person shares, whose name there may be
 * the person's: none is given. `next` is the bridge's cursor, which the page keeps to itself (plugin-networks.js).
 */
export function listingForPlugin (list, { top = false } = {}) {
  if (!isObj(list) || !isKind(list.folder, 'd') || !isKind(list.from, 'p') || !Array.isArray(list.files) || !Array.isArray(list.folders)) return null
  const who = list.fromName
  const named = v => typeof v === 'string' && v !== who ? cut(v) : ''
  return {
    folder: list.folder,
    from: list.from,
    name: top ? '' : named(list.name),
    path: names(list.path).slice(1 - PATH_SHOWN).filter(x => x !== who).map(x => cut(x)),
    files: list.files.map(x => forPlugin(isObj(x) ? { ...x, fromName: x.fromName ?? who } : x)).filter(Boolean),
    folders: list.folders.filter(d => isObj(d) && isKind(d.folder, 'd') && typeof d.name === 'string').map(d => ({ folder: d.folder, name: named(d.name), files: count(d.files) ? d.files : null })),
    next: typeof list.next === 'string' && list.next.length <= 200 ? list.next : null
  }
}

/* ---- Mote's own words where a plugin uses a network ---- */

export const NET_STATES = ['unavailable', ...STATES]
const files = n => n === 1 ? '1 file' : `${n.toLocaleString('en-US')} files`
export const USE_TEXT = {
  line: (plugin, name, query) => `${plugin} searches ${name} for: ${quoted(query)}`,
  untyped: names => `These words came with a link or an address, so they were not sent to ${names}.`,
  agree: name => `search ${name} for these words`,
  unsure: names => names.length === 1
    ? `${names[0]} is still on at the bridge: a plugin on its disk, which this page cannot read, may use it.`
    : `${and(names)} are still on at the bridge: a plugin on its disk, which this page cannot read, may use them.`,
  asked: n => n === 1 ? 'one search it made for you' : `${n} searches it made for you`,
  notice: {
    unavailable: name => `${name} needs a bridge that speaks it.`,
    off: name => `${name} is off.`,
    'signed-out': name => `You are not signed in to ${name}.`,
    connecting: name => `${name} is connecting…`,
    refused: name => `${name} refused the sign-in.`,
    stopped: name => `Mote sends nothing right now, so ${name} waits.`
  },
  gone: 'That is no longer known. Search again.',
  reading: 'Reading the folder…',
  noList: 'The other side did not say what is in this folder.',
  more: 'more from this folder',
  open: 'from other people',
  of: (who, name) => who ? `From ${quoted(who)} on ${name}` : `From ${name}`,
  asks: (plugin, n, { keep, play }) => `${plugin} asks to ${keep ? 'fetch and keep' : 'fetch'} ${files(n)}${play ? ' and play' : ''}.`,
  sum: (n, size) => `${files(n)}, ${size}`,
  folder: (n, size) => `This folder has ${files(n)}, ${size}. Only the ticked ones are fetched.`,
  whole: (n, size) => `This folder has ${files(n)}, ${size}. All of them are fetched.`,
  over: n => `This folder has more than ${files(n)}. Only the ticked ones are fetched.`,
  rest: n => `and ${files(n)} more`,
  restOut: n => `and ${files(n)} more, which are not fetched`,
  restOver: 'and more files, which are not fetched',
  tooMany: n => `this folder has more than ${n.toLocaleString('en-US')} files; choose some of them`
}
