// Networks beside torrents, the page's side. Mote knows none by name: a plugin brings a network's id, a name and one sentence,
// and the bridge states the facts about it (GET /net/drivers). Every sentence about risk is made here from those
// facts, so a plugin can neither leave one out nor soften it. Pure; app.js draws it and asks the bridge.
import { NET_ID, networksOf } from './netitem.js'
import { parseVersion, compareVersions } from './plugin-manifest.js'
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
const MAY = { makesName: bool, profile: bool, messages: bool, link: v => v === null || (isObj(v) && typeof v.scheme === 'string' && /^[a-z][a-z0-9+.-]{1,31}$/.test(v.scheme) && ['where', 'what'].includes(v.says)) }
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
  return { ...Object.fromEntries(Object.keys(FACTS).map(k => [k, v[k]])), name: v.name.trim(), ...(v.makesName && { makesName: true }), ...(v.profile && { profile: true }), ...(v.messages && { messages: true }), ...(v.link !== undefined && { link: v.link && { scheme: v.link.scheme, says: v.link.says } }), ...(hasMore(v, FACTS) && { more: true }) }
}
// The first released bridge that speaks a network. To an older one the page says this and shows nothing else of networks.
export const NETS_SINCE = '0.11.1'
export const NETS_OLD = `needs bridge ${NETS_SINCE} or newer`
/** info: the bridge's answer about itself, null from one that has none. One that names a network speaks it, whatever its version. */
export const tooOldForNets = info => !networksOf(info)?.length && !(parseVersion(info?.version) && compareVersions(info.version, NETS_SINCE) >= 0)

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
    .map(n => ({ id: n.id, on: n.on, state: STATES.includes(n.state) ? n.state : 'unavailable', account: isObj(n.account), shares: n.on && n.share?.on === true, search: n.search === true, ...(count(n.wrote) && n.wrote > 0 && { wrote: n.wrote }), ...(typeof n.why === 'string' && /^[a-z-]{1,32}$/.test(n.why) && { why: n.why }) }))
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
  { id: 'operatorSees', at: ['install', 'signin'], when: f => sees('operator')(f).length > 0, say: (w, f) => `Whoever runs ${w.name} can see ${and(sees('operator')(f).filter(x => !w.quiet || x !== SEES.operator.searches))}.` },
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
  { id: 'wayReads', at: ['signin'], when: f => f.clearData, say: w => w.quiet ? 'Whoever carries your connection can read and change files on the way.' : 'Whoever carries your connection can read your searches and change files on the way.' },
  { id: 'elsewhere', at: ['elsewhere'], when: f => f.onePlace, say: w => `Your name signed in from another program. ${w.name} lets a name be in one place at a time.` },
  { id: 'looked', at: ['list'], when: f => f.listSeen, say: w => `${w.who} can see that ${w.you} looked at this list.` },
  { id: 'offered', at: ['offer'], when: f => !f.checks, say: () => 'Nobody can check it before the file is here.' },
  { id: 'foundProxy', at: ['proxy'], when: f => f.clearLogin, say: w => `Your proxy was found by a plugin. ${w.name} goes only through a proxy you typed in yourself, or without one: whoever runs it could read your password and change the files.` },
  { id: 'proxyReads', at: ['ownproxy'], when: f => f.clearLogin, say: () => 'Whoever runs your proxy can read the password.' },
  { id: 'budget', at: ['budget'], when: () => true, say: w => `Mote sends only so many searches a minute. Try again in ${w.n} ${w.n === 1 ? 'second' : 'seconds'}.` }
]
/**
 * What a screen says about a network. at: install · signin · typed (an account typed in) · fresh (a new name at each
 * start) · share (what I share) · elsewhere (thrown out by another program) · list (someone's list) · offer (a file) ·
 * proxy (one a plugin found) · ownproxy (it goes through the owner's) · budget. more: what only that moment knows ({ who, you } or { n }).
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
  unsure: name => `The bridge did not say whether ${name} is on now. If it is, this plugin can use it at once.`,
  // the permission's sentence where Mote makes the name: no account was signed in to
  permMade: 'Use the networks listed below through your bridge, under a name Mote makes there at the first search. It never sees your login, your address, or who the other people are.',
  more: 'more'
}
const mayDo = {
  search: name => `search ${name} as you`,
  browse: (name, source) => `look through what one ${source} there offers`,
  fetch: () => 'fetch files you press for'
}
/** The few points that decide an install, from the facts; the address has its own line (gate.js othersSee). state: statesOf() of it. */
function pointsOf (f, state, unsure) {
  const searches = others('searches')(f)
  const who = f.makesName === true && !unsure && !state?.account ? 'the made-up name' : 'your name there'
  return [
    (searches || others('name')(f)) && ['seen', `Others there see ${who}${searches ? ' and what is searched' : ''}.`],
    f.clearData ? ['plain', 'It is not encrypted.'] : f.clearLogin && ['plain', 'Your password is sent unencrypted.'],
    shares(f) && !unsure && ['share', state?.shares
      ? 'You share there already.'
      : f.makesName ? 'Nothing is shared until you say so.' : `${account(f) ? 'Signing in there' : 'Turning it on'} shares your kept and cached ${and(f.shares.map(k => KIND_WORDS[k]))} there, unless you say no.`]
  ].filter(Boolean).map(([id, text]) => ({ id, text }))
}
/**
 * A block for each network of a manifest. bridge: 'none', 'silent' (it did not answer), 'old' (netitem.js tooOldForNets) or 'ok'; drivers: driversOf() its
 * answer; speaks: the ids /bridge names; states: statesOf() what is on there now, null when it did not say; diff: grantDiff().networks of an update, or null for a new install.
 * -> [{ id, title, about, added, changed, uses: [{ text, added }], now: sentence | null, facts: [sentence], end: sentence | null,
 *   may: the uses in one line, mayNew, points: [{ id, text }], address: others see it, made: Mote makes the name there }]
 * Either `facts` or `end` is there: without a driver nothing is claimed about the network. now: the plugin can start at once.
 */
export function networkBlocks (manifest, { bridge = 'none', drivers = [], speaks = [], states } = {}, diff = null) {
  return (manifest.networks || []).map(n => {
    const f = bridge === 'ok' ? drivers.find(d => d.id === n.id) : null
    const d = diff?.find(x => x.id === n.id)
    const name = f ? f.name : quoted(n.name)
    const state = bridge === 'ok' ? states?.find(x => x.id === n.id) : null
    const on = state?.on && state
    const source = !f ? 'person or server' : f.sources === 'persons' ? 'person' : 'server'
    return {
      id: n.id,
      title: f && f.name !== n.name ? `${quoted(n.name)} (its driver calls it ${f.name})` : name,
      about: quoted(n.about),
      added: !!d?.added,
      changed: !!d?.changed.length,
      uses: n.use.map(u => ({ text: useLine[u](name, source), added: !!d?.use.includes(u) })),
      now: on ? NETWORK_TEXT[on.account ? 'signedIn' : 'isOn'](name) : f && states === null ? NETWORK_TEXT.unsure(name) : null,
      may: `It may ${and(n.use.map(u => mayDo[u](name, source)))}.`,
      mayNew: !d?.added && n.use.some(u => d?.use.includes(u)),
      points: f ? pointsOf(f, state, states === null) : [],
      address: !!f && others('address')(f),
      made: !!f && f.makesName === true && states !== null && !state?.account,
      facts: f ? sentencesAt('install', f) : [],
      ...(bridge === 'old' && { old: true }),
      end: f ? null : bridge === 'old' ? `${name} ${NETS_OLD}.` : NETWORK_TEXT[bridge === 'ok' ? speaks.includes(n.id) ? 'unread' : 'noDriver' : bridge === 'silent' ? 'silent' : 'noBridge'](name)
    }
  })
}
/** An installed plugin's networks in its row's list of access: "“Example”: search, fetch". */
export const networkAccess = manifest => (manifest.networks || []).map(n => `${quoted(n.name)}: ${n.use.filter(u => USES.includes(u)).join(', ')}`)

/**
 * `first` of a search: the page's word that a plugin which is on declares this network, and how the owner asked ('typed' or
 * 'pressed'). The bridge then makes a name there if it has none, so it goes only where all of this holds. -> how | undefined
 */
export const firstWord = (how, f, named, kind) => how && f?.makesName && named && kind === 'audio' ? how : undefined

/* ---- which networks there are for this page ---- */

// rows of host.list(): one that is turned off, or being removed, declares nothing
const declaring = plugins => plugins.filter(p => p.rec.enabled && p.state !== 'removing' && p.rec.manifest.networks?.length)
  .sort((a, b) => a.rec.id < b.rec.id ? -1 : 1)
/**
 * The networks that appear: each one a plugin that is on declares, once, however many plugins do, and each one the bridge has a
 * login for, or has on, or shares with, though no plugin here names it (`plugins` is then empty): nothing is searched there
 * from this browser, and what is on or leaves this computer is never hidden. Before a driver answered, a plugin's network has
 * the words of the plugin whose id sorts first, and `said` says that they are a plugin's: drawn in quotation marks (quoted).
 * -> [{ id, name, said, about, plugins: [ids], facts, state }]
 */
export function appearing (plugins, { drivers = [], states = [], offered = true } = {}) {
  const out = new Map()
  const facts = id => drivers.find(d => d.id === id) || null
  const state = id => (facts(id) && states.find(s => s.id === id)?.state) || 'unavailable'
  for (const p of declaring(plugins)) {
    for (const n of p.rec.manifest.networks) {
      if (out.has(n.id)) out.get(n.id).plugins.push(p.rec.id)
      else out.set(n.id, { id: n.id, name: facts(n.id)?.name || n.name, said: !facts(n.id), about: n.about, plugins: [p.rec.id], facts: facts(n.id), state: state(n.id) })
    }
  }
  // without a plugin a row needs the bridge's facts; sharing is said even without them
  const kept = s => s.shares || (offered && !!(s.account || s.on) && !!facts(s.id))
  for (const s of states) if (!out.has(s.id) && kept(s)) out.set(s.id, { id: s.id, name: facts(s.id)?.name || s.id, said: false, about: null, plugins: [], facts: facts(s.id), state: s.state })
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
 * -> { named: Set, unread: how many this page cannot read, failed: how many did not come }. With any of the last two the bridge is told nothing.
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
 * Tells the bridge that no plugin names these networks. ids: those nobody here names; elsewhere: namedElsewhere(); off(id): tells it of one;
 * same(): is it still that bridge. -> { still: ids to try again } or null: another bridge
 */
export async function endLeft (ids, elsewhere, { off, same }) {
  const go = ids.filter(id => !elsewhere.named.has(id))
  if (elsewhere.failed || elsewhere.unread) return { still: go }
  const still = []
  for (const id of go) {
    if (!await same()) return null
    // 404: no such network there; 403: this is not the bridge's own computer, and never will be
    try { await off(id) } catch (err) { if (err.status !== 404 && err.status !== 403) still.push(id) }
  }
  return { still }
}
/** Whether a plugin that is on names the network. */
export const isNamed = (id, plugins) => declaring(plugins).some(p => p.rec.manifest.networks.some(n => n.id === id))
/**
 * The networks to tell the bridge "search" of: a plugin here names each, it can be searched, and the bridge has not heard.
 * nets: netsettings.js netsOf(). -> [ids]
 */
export const toAllow = nets => nets.filter(n => n.plugins.length && n.facts?.can.includes('search') && n.now && n.now.search !== true).map(n => n.id)

/**
 * Tells the bridge "search" of each of toAllow(nets), once. told: the ids it was said of, kept by the caller. One that failed is
 * forgotten after `ms`, so that a later look says it again.
 */
export function tellSearch (nets, told, { allow, later, ms = 30000 }) {
  for (const id of toAllow(nets)) {
    if (told.has(id)) continue
    told.add(id)
    allow(id).then(null, () => later(() => told.delete(id), ms))
  }
}

/* ---- networks whose last plugin left, which the bridge has yet to be told ---- */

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
