// What the page shows about plugins and how it handles what they hand back: words for the plugins
// section and the consent dialog, search provider results, the classification pass, the dock's
// chapter order for claimed items. Pure; app.js draws it.
import { consentLines, hostAllowed, compareVersions, retired, sameKeeper } from './plugin-manifest.js'
import { networkBlocks, networkAccess, NETWORK_TEXT, NET_STATES } from './networks.js'
import { parseRepo, borrowed, BORROWED } from './plugin-repo.js'
import { toClassify, classifyInput, claimsFrom, remember, entrySig } from './plugin-registry.js'
import { parseMagnet, buildMagnet, decodeShare, decodeLink, KNOWN_TRACKERS } from './codec.js'
import { resultOf, checkedFields } from './plugin-sources.js'
import { cutText } from './source-fields.js'
import { readCapped } from './plugin-net.js'

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v)
const str = (v, max) => typeof v === 'string' && v.trim() ? cutText(v.replace(/\s+/g, ' ').trim(), max) : null

/*
 * Links from plugins. A magnet carries addresses the torrent engine (WebTorrent, or the bridge) will
 * contact: trackers (tr=), web seeds (ws=), sources (xs=, as=) and more. A plugin-supplied link must not
 * make the page reach a host the plugin never declared, or carry data out in a tracker URL. So every
 * link that comes from a plugin, by any path (search results, mote.open, library.add, view actions),
 * is reduced to the info-hash, a short plain name and only trackers in KNOWN_TRACKERS (the same public
 * list the share-link format uses). Mote's own engines add their default trackers; nothing else is kept.
 *
 * One exception, opt-in and shown at install: with the `trackers` permission (rules: { hosts, trackers:
 * true }), up to OWN_TRACKERS_MAX trackers on the plugin's own declared hosts stay too. The plugin's
 * author controls what those names resolve to, so an address may say little: http, https, udp or wss;
 * a DNS-shaped host name (letters, digits, hyphens; no escapes, no IP literal); no credentials, query
 * or fragment; a path of at most 64 plain characters (udp: none, or /announce); no port below 1024
 * except 80 and 443. A name that resolves to a private address is refused only by the bridge: the page
 * cannot see DNS. Web seeds stay dropped: Mote never hands them to an engine (buildMagnet carries
 * trackers only, and librqbit's magnet parser ignores ws=).
 */
export const OWN_TRACKERS_MAX = 4
const TRACKER = /^(https?|udp|wss):\/\/([A-Za-z0-9.-]{1,253})(?::(\d{1,5}))?(\/[A-Za-z0-9._~/-]{0,63})?$/
const LABEL = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/
export function ownTrackerOk (t, hosts) {
  const s = String(t)
  const m = TRACKER.exec(s)
  if (!m) return false
  const [, scheme, host, port, path = ''] = m
  if (!host.split('.').every(l => LABEL.test(l))) return false
  if (port != null && (+port < 1 || +port > 65535 || (+port < 1024 && +port !== 80 && +port !== 443))) return false
  if (scheme === 'udp' && path !== '' && path !== '/' && path !== '/announce') return false
  let u
  try { u = new URL(s) } catch { return false }
  // the address as written must be the address parsed: nothing normalised away or added
  if (u.hostname !== host.toLowerCase() || u.username || u.password || u.search || u.hash) return false
  return hostAllowed(u.hostname, hosts) // refuses IP literals
}
const ownTracker = ownTrackerOk
export const LINK_NAME_MAX = 200
const KNOWN = new Map(KNOWN_TRACKERS.map(t => [t.replace(/\/+$/, ''), t]))
/** Whose a list or a tab is. One that has the plugin's own name does not say it twice. */
const ownName = (label, name) => label.trim().toLowerCase() === name.trim().toLowerCase()
export const fromWords = (label, name) => ownName(label, name) ? 'a plugin' : 'from ' + name
/** The line over a plugin's tab. */
export const attributionOf = (tab, name) => ownName(tab, name) ? ' a plugin' : ` ${tab} · from ${name}, a plugin`

/**
 * How many people share a torrent, for one line on a screen that is drawn again when the answer is in.
 * known(hash): the number, null (cannot be known), undefined (no answer yet); check(hash): asks the bridge, whose answer
 * can be "pending" while no tracker spoke. Asked once, once more after two seconds, and then the line is left out: the
 * screen's own redraw must never ask, or the two go round until the bridge's limit, which the library's marks share.
 * -> (hash, changed) => the number, 'asking' (changed() follows) or null
 */
export const SHARING = { again: 2000, rest: 10 * 60000 }
export function createSharing ({ known, check, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), now = Date.now }) {
  const asked = new Map() // hash -> { over: when it was given up, 0 while asking; changed }
  async function ask (hash, a) {
    try {
      await check(hash)
      if (known(hash) === undefined) { await sleep(SHARING.again); await check(hash) }
    } catch { /* not known: the line is left out */ }
    a.over = now()
    a.changed()
  }
  return (hash, changed) => {
    const n = known(hash)
    if (n !== undefined) return n
    let a = asked.get(hash)
    if (a && !a.over) { a.changed = changed; return 'asking' }
    if (a && Math.abs(now() - a.over) < SHARING.rest) return null
    a = { over: 0, changed }
    asked.set(hash, a)
    ask(hash, a)
    return 'asking'
  }
}
/** A reduced link that kept some of the plugin's own trackers (the `trackers` permission): it may be a private torrent. */
export const carriesOwn = link => !!link && link.trackers.some(t => !KNOWN.has(t.replace(/\/+$/, '')))
export const plainName = s => cutText(String(s || '').replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, ' ').replace(/\s+/g, ' ').trim(), LINK_NAME_MAX)
/**
 * What a plugin's link (reduced) says of its trackers: 'part' when it names one off Mote's list, or nothing. Never that it names all: a
 * plugin often puts public trackers on a bare info-hash, and whether there are others nobody can tell. The owner may vouch for it.
 */
export const pluginTold = link => link?.part || carriesOwn(link) ? 'part' : ''
// part: some trackers may be missing already
const reduced = (hash, name, trackers, rules, part = false) => {
  const own = rules?.trackers === true && Array.isArray(rules.hosts) && rules.hosts.length ? rules.hosts : null
  const tr = []
  let mine = 0
  for (const t of trackers || []) {
    const k = KNOWN.get(String(t).replace(/\/+$/, ''))
    if (k) { if (!tr.includes(k)) tr.push(k); continue }
    if (own && mine < OWN_TRACKERS_MAX && ownTracker(t, own) && !tr.includes(String(t))) { tr.push(String(t)); mine++ }
    if (!tr.includes(String(t))) part = true
  }
  const n = plainName(name)
  return { hash, name: n, trackers: tr, magnet: buildMagnet({ hash, name: n, trackers: tr, told: part ? 'part' : '' }), ...(part && { part }) }
}

/**
 * A magnet link or info-hash from a plugin -> { hash, name, trackers, magnet } (reduced), or null.
 * rules: { hosts, trackers } of the plugin's grant (linkRules), or nothing for the strict form.
 */
export function reduceMagnet (text, rules) {
  if (typeof text !== 'string' || text.length > 8192) return null
  const s = text.trim()
  if (/^[0-9a-f]{40}$/i.test(s)) return reduced(s.toLowerCase(), '', [])
  const m = /^magnet:\?/i.test(s) ? parseMagnet(s) : null
  return m ? reduced(m.hash, m.name, m.trackers, rules, m.part) : null
}

/** What a plugin's links may keep, from its grant: { hosts, trackers } for reduceMagnet / reduceLink. */
export const linkRules = granted => ({ hosts: [...(granted?.hosts || [])], trackers: !!granted?.permissions?.includes('trackers') })

/**
 * The link of a result from a source definition (standard fields), reduced like every plugin link: the
 * info-hash, the title as the name and the definition's `trackers`, which reduceMagnet keeps only with
 * rules.trackers (the `trackers` permission) and on the plugin's declared hosts. -> reduceMagnet's answer
 */
export function sourceLink (fields, rules) {
  if (!fields?.infoHash) return null
  const tr = Array.isArray(fields.trackers) ? fields.trackers : []
  // a name with a broken character is mended, never a reason to lose the link (its hash is what matters)
  const dn = typeof fields.title === 'string' && fields.title ? '&dn=' + encodeURIComponent(cutText(fields.title, LINK_NAME_MAX).toWellFormed()) : ''
  return reduceMagnet('magnet:?xt=urn:btih:' + fields.infoHash + dn + tr.map(t => '&tr=' + encodeURIComponent(t)).join(''), rules)
}

/** reduceMagnet, and Mote share links (current `#<code>` and old `#m=`) decoded and reduced the same way. */
export async function reduceLink (text, rules) {
  const m = reduceMagnet(text, rules)
  if (m) return m
  if (typeof text !== 'string' || text.length > 8192) return null
  const s = text.trim()
  try {
    if (/#m=/.test(s)) { const d = await decodeShare(s.slice(s.indexOf('#m=') + 3)); return reduced(d.hash, d.name, d.trackers, rules, true) }
    const link = /^(?:https?:\/\/\S*)?#([A-Za-z0-9_-]{27,})$/.exec(s)
    if (link) { const d = decodeLink(link[1]); return reduced(d.hash, d.name, d.trackers, rules, true) }
  } catch { return null }
  return null
}

/*
 * Pictures a plugin names on its declared hosts. With a bridge that fetches, the page loads them through
 * it (credentials never exist there; the declared hosts go with every request) into blob: URLs; without
 * one, as <img crossorigin="anonymous" referrerpolicy="no-referrer">: no cookies, no referrer, and the
 * site must allow cross-origin use or the picture does not show. Default https port only, a bounded
 * number per screen, raster types only (an SVG can carry script and external references).
 */
export const IMAGE_LIMITS = { perView: 120, bytes: 1024 * 1024 }
export const imageType = ct => /^image\/(png|jpeg|webp|gif)(;|$)/i.test(String(ct || '').trim())
/**
 * How the page fetches a plugin's picture itself when no bridge does (then shown from a blob: URL): no
 * cookies even for a same-origin address (an <img crossorigin="anonymous"> would send them), no
 * referrer, and no redirects, which could lead to a host the plugin did not declare.
 */
export const IMAGE_FETCH = Object.freeze({ credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error', mode: 'cors' })
/**
 * What a search provider's section shows: 'searching', 'error', 'notice' (the state of a network, in Mote's words), 'empty' (nothing, and no more pages) or
 * 'list' (rows, or none yet on a page while the provider says there are more: "more" stays offered).
 */
export function providerState (rec) {
  if (!rec || (rec.loading && !rec.pages.length)) return 'searching'
  if (rec.err && !rec.pages.length && !rec.more) return 'error'
  if (rec.notice && !rec.pages.length) return 'notice'
  if (rec.again && !rec.pages.length) return 'searching' // answers of a network still come
  if (!rec.pages.length && !rec.more) return 'empty'
  return 'list'
}

// Rows from one page of one provider (a source definition's answer has at most 100), and from one search
export const PROVIDER_ROWS = 100
export const PROVIDER_TOTAL = 300

/** One page arrived (res: searchResults()): every row of it kept, within the cap for one search. */
export function providerPageDone (rec, res, page) {
  rec.pages.push(...res.items.slice(0, Math.max(0, PROVIDER_TOTAL - rec.pages.length))) // bounded memory per search
  rec.more = !!res.more && rec.pages.length < PROVIDER_TOTAL
  rec.page = page
  rec.err = null
  return rec
}

// `again`: a plugin whose answers come bit by bit has its search() called again, for as long as its section stands on the screen
export const AGAIN = { min: 1000, max: 5000, rounds: 30 }
/** The first page arrived once more: its rows take the place of the ones before (a later round, or words now agreed to). */
export function providerRound (rec, res, round) {
  rec.pages = []
  providerPageDone(rec, res, 1)
  rec.round = round
  rec.again = round < AGAIN.rounds ? res.again || 0 : 0
  rec.notice = res.notice || null
  return rec
}

/**
 * One page failed. A stopped search (a newer one, the user left) is not the provider's error: a first
 * page is forgotten so the search is asked again when the user returns ('forget'), a later page keeps
 * the rows and "more" so it can be asked again. Anything else is shown ('keep').
 */
export function providerPageFailed (rec, err, page) {
  if (err?.stopped || /the search was stopped/.test(String(err?.message || ''))) {
    if (page === 1 && !rec.pages.length) return 'forget'
    rec.err = null
    return 'keep'
  }
  rec.err = String(err?.message || err)
  return 'keep'
}

/**
 * A picture's answer (a fetch Response, or the bridge's with its x-mote-* headers) -> { bytes, type } or
 * null. Status and type are checked before anything is read, and the body is read with a cap, so a
 * site that sends no length (or a wrong one) cannot make the page hold more than the limit.
 */
export async function readImage (res, { bridge = false } = {}) {
  const hd = n => res.headers.get(n) || ''
  const status = bridge ? (res.status === 200 ? +hd('x-mote-status') : res.status) : res.status
  const type = bridge ? hd('x-mote-content-type') : hd('content-type')
  const drop = async () => { await res.body?.cancel().catch(() => {}); return null }
  if (status !== 200 || !imageType(type) || (bridge && hd('x-mote-truncated') === '1')) return drop()
  if (+hd('content-length') > IMAGE_LIMITS.bytes) return drop()
  const { bytes, truncated } = await readCapped(res.body, IMAGE_LIMITS.bytes + 1)
  if (truncated || !imageAnswerOk(200, type, bytes.length)) return null
  return { bytes, type: type.split(';')[0].trim() }
}

/**
 * The same, for a picture that may be asked for again: a site that is busy or down (408, 429, 5xx) has not said that
 * there is no picture, so that throws. null stays for an answer that will not change: not found, no picture, too large.
 */
export async function pictureAnswer (res, { bridge = false } = {}) {
  const status = bridge && res.status === 200 ? +res.headers.get('x-mote-status') : res.status
  if (status !== 408 && status !== 429 && !(status >= 500)) return readImage(res, { bridge })
  await res.body?.cancel().catch(() => {})
  throw new Error('answered ' + status)
}

/** A direct image answer worth showing: 200, an image type, within the size limit. */
export const imageAnswerOk = (status, type, bytes) => status === 200 && imageType(type) && bytes <= IMAGE_LIMITS.bytes

/** Where a plugin came from, in words. */
export function sourceText (source) {
  if (!isObj(source)) return 'unknown source'
  const t = v => plainName(v).slice(0, 100) // file names and addresses: bounded plain text
  if (source.kind === 'zip') return 'zip file' + (source.name ? ' ' + t(source.name) : '')
  if (source.kind === 'repo') return 'repository ' + t(source.address) + (source.commit ? ' @ ' + t(source.commit).slice(0, 7) : '')
  if (source.kind === 'disk') return 'the bridge’s disk'
  if (source.kind === 'dir') return 'folder ' + t(source.name)
  if (source.kind === 'library') return 'library file' + (source.name ? ' ' + t(source.name) : '') + (source.address ? ', said to be from repository ' + t(source.address) : '')
  return 'unknown source'
}
/**
 * The source of a plugin installed from a library file. The repository the file names is kept, also through a
 * second file, but only as that file's claim: the kind stays `library`, so nothing takes it for the repository.
 */
export function librarySource (name, claimed) {
  const repo = claimed?.kind === 'repo' || claimed?.kind === 'library' ? parseRepo(claimed.address) : null
  return { kind: 'library', name, ...(repo ? { address: repo.address } : {}) }
}
/** How a host pattern reads in the dialog: a wildcard is every site under the name. */
export const hostWords = p => p.startsWith('*.') ? 'every site under ' + p.slice(2) : p

/** n keys that were typed in once and did not come along: left out of a file, or left behind by an update. */
export const againWords = n => n === 1 ? 'needs its key again' : 'needs its keys again'

// What a plugin without code is, for the dialog.
function dataNote ({ contributes, permissions }) {
  const sites = contributes.sources.length
  return 'This plugin contains no code: ' + [
    sites && 'it is a description of ' + (sites === 1 ? 'a site' : 'sites') + ' that Mote reads itself. It can only search the sites listed here and show what they answer' + (permissions.includes('health') ? ', and have Mote ask public trackers how many people share a title.' : '.'),
    contributes.visuals?.length > 0 && (sites ? 'Its pictures for the music player are descriptions too, which Mote draws.' : 'it describes pictures that Mote draws itself. It contacts no site and learns nothing.')
  ].filter(Boolean).join(' ')
}

/**
 * The consent dialog: what is being installed and everything it may do, in plain words.
 * update: the grantDiff() of an update; replaces: the installed { name, version, source }.
 * keys: { lost, kept } of carrySettings() and `absent`, the keysMissing() of a file, each a count.
 * hint: what your other Motes say about this package (plugin-hints.js hintWords), or null.
 * data: { bytes } the installed one stored, when this copy is from another source (bytes null: size unknown).
 * again: this dialog comes back because the plugin stored something after it was first shown.
 * nets: { bridge, drivers } of networkBlocks, for a package that names networks.
 * An older version, or a copy from another source, is called out even when the access is the same.
 */
export function consentModel (manifest, source, { update = null, replaces = null, settings = false, keys = {}, data = null, again = false, hint = null, nets = {} } = {}) {
  const { lost = 0, kept = 0, absent = 0 } = keys
  const newHosts = replaces && update ? update.hosts.length : 0
  // where to get it without that loss, when the installed one came from a repository
  const keeps = what => replaces?.source?.kind === 'repo' && replaces.source.address ? ` An update from ${plainName(replaces.source.address).slice(0, 100)} keeps ${what}.` : ''
  const { permissions, hosts } = consentLines(manifest)
  const isNew = p => !update || update.permissions.includes(p)
  const newHost = hst => !update || update.hosts.includes(hst)
  const confirm = replaces && compareVersions(manifest.version, replaces.version) < 0 ? 'replace with the older version' : update || replaces ? 'update' : 'install'
  const loan = source?.kind === 'repo' && borrowed(source.address) && BORROWED
  const networks = networkBlocks(manifest, nets, update && (update.networks || []))
  // where Mote makes the name at every one of them, no account was signed in to
  const made = networks.length > 0 && networks.every(b => b.made)
  return {
    title: update ? `update ${manifest.name} to ${manifest.version}?` : `install ${manifest.name}?`,
    facts: [
      ['version', manifest.version],
      ['author', manifest.author],
      ['license', manifest.license],
      ['from', sourceText(source)],
      manifest.homepage && ['homepage', manifest.homepage],
      replaces && ['replaces', `${replaces.name} ${replaces.version}, from ${sourceText(replaces.source)}`]
    ].filter(Boolean),
    warnings: replaces
      ? [
          loan,
          again && data && 'This asks again: the plugin stored something meanwhile.',
          compareVersions(manifest.version, replaces.version) < 0 && `This is an older version (${manifest.version}) than the one installed (${replaces.version}).`,
          !sameKeeper(source, replaces.source) && 'This copy comes from a different source than the installed one.',
          lost > 0 && `The ${lost === 1 ? 'key' : 'keys'} you typed in ${lost === 1 ? 'is' : 'are'} not handed to this copy: type ${lost === 1 ? 'it' : 'them'} in again under its settings if you trust it.` + keeps(lost === 1 ? 'it' : 'them'),
          kept > 0 && newHosts > 0 && `It keeps the ${kept === 1 ? 'key' : 'keys'} you typed in and may send ${kept === 1 ? 'it' : 'them'} to the new ${newHosts === 1 ? 'site' : 'sites'}.`
        ].filter(Boolean)
      : [loan].filter(Boolean),
    description: manifest.description,
    hint,
    permissions: permissions.map(p => ({ ...p, ...(p.id === 'networks' && made && { text: NETWORK_TEXT.permMade }), added: !!update && isNew(p.id) })),
    hosts: hosts.map(hh => ({ host: hostWords(hh), added: !!update && newHost(hh) })),
    networks,
    nothing: !permissions.length,
    note: manifest.main
      ? 'Plugins run in a sandbox: they cannot read this page, your other plugins, the bridge or your files. They get only what is listed here.'
      : dataNote(manifest),
    dataOnly: !manifest.main,
    // a plugin from a library file can bring the settings it had there: applied after a new install, while the
    // user's own stay unless they choose otherwise
    settingsChoice: settings && replaces ? 'replace my settings with the ones in the file' : null,
    // what the old one kept is handed to a stranger's copy only when the user says so
    dataChoice: data ? 'hand over what the old one stored' + (data.bytes == null ? '' : ` (${sizeWords(data.bytes)})`) : null,
    dataNote: data ? 'Without it that data is deleted and cannot be brought back.' + keeps('it') : null,
    settingsNote: [
      settings && !replaces && 'Its settings from the file are applied after it is installed.',
      absent > 0 && `It ${againWords(absent)}: type ${absent === 1 ? 'it' : 'them'} in under its settings once it is ${replaces ? 'updated' : 'installed'}.`
    ].filter(Boolean).join(' ') || null,
    confirm,
    // what the button says while the old one's data is not handed over
    confirmDrop: data ? (/^replace/.test(confirm) ? 'replace' : confirm) + ' and delete its data' : null
  }
}

/** What the page says when it is done. data: the old one had stored something; kept: it was handed over. */
export function doneWords (manifest, { replaced = false, data = false, kept = false } = {}) {
  return `${manifest.name} ${manifest.version} ${replaced ? 'updated' : 'installed'}` + (!data ? '' : kept ? ', with what the old one stored' : '. What the old one stored was deleted')
}

export const STATE_TEXT = {
  disabled: 'off',
  idle: 'on',
  starting: 'starting',
  running: 'running',
  crashed: 'stopped after an error',
  invalid: 'failed its checks',
  removing: 'being removed',
  changed: 'stopped'
}

/** One row of the plugins section. usage: { bytes } of its storage or null. */
export function rowModel (p, { usage = null, annotated = 0, repo = null, added = 0 } = {}) {
  const m = p.rec.manifest
  return {
    id: p.id,
    name: p.rec.name,
    version: p.rec.version,
    author: m.author,
    description: m.description,
    source: sourceText(p.rec.source),
    state: p.state === 'invalid' && retired(p.id) ? 'not needed any more' : STATE_TEXT[p.state] || p.state,
    problem: ['crashed', 'invalid', 'removing', 'changed'].includes(p.state) ? p.reason : null,
    canRestart: (p.state === 'crashed' || p.state === 'invalid') && !retired(p.id),
    enabled: !!p.rec.enabled,
    access: consentLines(m).permissions.map(x => x.text),
    hosts: m.hosts,
    networks: networkAccess(m),
    storage: usage ? usage.bytes : 0,
    package: p.rec.bytes || 0,
    annotated,
    added,
    settings: m.contributes.settings,
    retype: (n => n ? `${againWords(n)}: type ${n === 1 ? 'it' : 'them'} in under settings` : null)((p.rec.retype || []).filter(k => m.contributes.settings.some(s => s.key === k && s.type === 'text')).length),
    update: repo && repo.status === 'update' ? repo.version : null
  }
}

/**
 * A search provider's answer -> what the page lists. Every field checked: text is text, a link is
 * https, images only from the plugin's declared hosts (or base64 data), a torrent is an info-hash.
 * raw: { items: [{ title, subtitle?, meta?: [texts], magnet?, link?, image?, size?, year? }], more? }
 * nets: for a plugin with networks, whether a row may carry this handle (plugin-networks.js rowOk). Its rows then may have `net`
 * in place of a link, and its answer `again` and `notice`.
 */
export function searchResults (raw, hosts, max = 30, rules, nets = null) {
  const items = []
  for (let r of Array.isArray(raw?.items) ? raw.items.slice(0, max) : []) {
    if (!isObj(r)) continue
    // standard fields (a source definition's row, or a plugin's own): checked, then shown the same way
    let fields = null
    if (isObj(r.fields)) {
      fields = checkedFields(r.fields, hosts)
      const v = resultOf(fields)
      r = v
    }
    const title = str(r.title, 200)
    if (!title) continue
    // a row of standard fields carries its own `trackers`: the same rule decides which stay
    const link = fields ? sourceLink(fields, rules) : reduceMagnet(r.magnet, rules)
    const magnet = link?.magnet || null
    const hash = link?.hash || null
    items.push({
      title,
      subtitle: str(r.subtitle, 200),
      meta: Array.isArray(r.meta) ? r.meta.map(x => str(x, 60)).filter(Boolean).slice(0, 4) : [],
      magnet: hash ? magnet : null,
      hash,
      // the link keeps some of the plugin's own trackers (the `trackers` permission): it may be a private torrent, so stream health never asks about it
      ownTrackers: !!hash && carriesOwn(link),
      link: safeLink(r.link),
      image: safeImage(r.image, hosts),
      size: Number.isFinite(r.size) && r.size >= 0 ? r.size : null,
      year: Number.isInteger(r.year) && r.year > 1800 && r.year < 3000 ? r.year : null,
      // with standard fields: kept for the library, and a result without an info-hash yet can be
      // completed by its source's detail requests when the user opens or adds it
      fields,
      resolvable: !!fields && !hash,
      ...(nets && !hash && nets(r.net) && { net: r.net })
    })
  }
  if (!nets) return { items, more: raw?.more === true }
  if (raw?.notice != null && !NET_STATES.includes(raw.notice)) throw new Error('its notice is not the state of a network')
  const again = Number.isFinite(raw?.again) && raw.again >= AGAIN.min && raw.again <= AGAIN.max ? raw.again : 0
  return { items, more: raw?.more === true, again, notice: raw?.notice && raw.notice !== 'ready' ? raw.notice : null }
}
function safeLink (v) {
  if (typeof v !== 'string' || v.length > 2048) return null
  try { const u = new URL(v); return u.protocol === 'https:' && !u.username && !u.password ? u.href : null } catch { return null }
}
export function safeImage (v, hosts) {
  if (typeof v !== 'string' || v.length > 256 * 1024) return null
  if (/^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/.test(v)) return v
  try {
    const u = new URL(v)
    return u.protocol === 'https:' && !u.username && !u.password && !u.port && hostAllowed(u.hostname, hosts) ? u.href : null
  } catch { return null }
}

/**
 * One classification pass for one plugin media type: ask about entries it has not seen, write the
 * claims it made, remember what it saw. deps: { call(entries) -> results, annotate(h, value),
 * memo, saveMemo(memo), version }. -> number of claims written.
 */
export async function classifyPass (entries, media, deps, batch = 25) {
  const asked = toClassify(entries, media, deps.memo, deps.version, batch)
  if (!asked.length) return 0
  // signatures of what was sent, taken before the plugin answers (the entries are live library records)
  const sigs = Object.fromEntries(asked.map(e => [e.h, entrySig(e)]))
  const results = await deps.call(asked.map(classifyInput))
  const claims = claimsFrom(results, asked.map(e => e.h), [media.id])
  // a note the library refused (false, or an error: too many plugins left notes on the item) is not done
  const refused = new Set()
  let written = 0
  for (const c of claims) {
    let ok
    try { ok = deps.annotate(c.h, c.value) !== false } catch { ok = false }
    if (ok) written++; else refused.add(c.h)
  }
  await deps.saveMemo(remember(deps.memo, deps.version, asked.filter(e => !refused.has(e.h)), sigs))
  return written
}

/** The next or previous audio file in the same torrent (chapters of a claimed book), or null. */
export function nextInTorrent (e, i, d, order) {
  const files = []
  ;(e?.files || []).forEach((f, k) => { if (f?.m?.kind === 'audio' && !f.m.sample) files.push({ f, i: k }) })
  files.sort((a, b) => order(a, b))
  const at = files.findIndex(x => x.i === i)
  if (at < 0) return null
  const n = files[at + (d < 0 ? -1 : 1)]
  return n ? { h: e.h, i: n.i } : null
}

/** A plugin's storage and package size, for the list. */
export function sizeWords (bytes) {
  if (!bytes) return '0 B'
  const u = ['B', 'KB', 'MB']
  let i = 0; let n = bytes
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++ }
  return (i ? n.toFixed(n < 10 ? 1 : 0) : n) + ' ' + u[i]
}

/** The remove dialog's words. */
export function removeModel (row) {
  return {
    title: `remove ${row.name}?`,
    body: `${row.name} ${row.version}, its settings and its stored data (${sizeWords(row.storage)}) are deleted from this browser` +
      ', and its copy on the bridge’s disk when one is connected.',
    // items it added that were never opened since: offered for removal with it (a checkbox, off)
    added: row.added > 0 ? `Also remove the ${row.added} ${row.added === 1 ? 'item' : 'items'} it added to the library that you never played or kept` : null,
    notes: row.annotated > 0
      ? `It left notes on ${row.annotated} library ${row.annotated === 1 ? 'item' : 'items'} (such as which items are its media type). Keep them, in case you install it again, or clear them?`
      : null
  }
}

/**
 * The pictures of one place that plugins draw in (a tab, a panel, a provider's section of a search), as
 * blob: URLs by address. A place is often drawn again, when a shelf arrives or more is loaded, and a site is
 * asked for each picture once, not once per drawing: also while the first answer is still on its way.
 * begin(owner) starts a drawing; another owner (another tab) frees what the last one had. get(address, load)
 * gives the picture's blob: URL, or null when there is none to show; load() fetches it and is called only for an
 * address not held. An answer without a picture is held too. A fetch that failed is held for PICTURE_PAUSE, so that
 * a site in trouble is not asked at every drawing; the next drawing after that tries again. end() closes the drawing:
 * at most max are held then, the longest unused goes first, never one of this drawing (which has at most
 * IMAGE_LIMITS.perView). clear() frees everything, and what arrives after that is revoked at once.
 */
export const PICTURE_PAUSE = 30000
export function pictureStore (revoke, { max = 2 * IMAGE_LIMITS.perView, now = Date.now } = {}) {
  const held = new Map() // address -> { url, draw, pic, failed }, the longest unused first
  let owner = null
  let draw = 0
  const free = (address, e) => { held.delete(address); if (e.url) revoke(e.url) }
  const clear = () => { for (const [address, e] of held) free(address, e) }
  return {
    begin (who = null) { if (who !== owner) clear(); owner = who; draw++ },
    get (address, load) {
      let e = held.get(address)
      if (!e || (e.failed != null && now() - e.failed >= PICTURE_PAUSE)) {
        const one = e = { url: null, failed: null }
        e.pic = load().then(url => {
          if (url && held.get(address) !== one) { revoke(url); return null }
          one.url = url || null
          return one.url
        }, err => { one.failed = now(); throw err })
      }
      e.draw = draw
      held.delete(address)
      held.set(address, e)
      return e.pic
    },
    end () {
      for (const [address, e] of held) {
        if (held.size <= max || e.draw === draw) break
        free(address, e)
      }
    },
    clear,
    size: () => held.size
  }
}

/**
 * A "thumb:<hash>[:<file>]" picture in a plugin screen. cached(key): the in-memory picture, null when
 * there is none, undefined when it was not read yet. -> { url, cold }: cold is the key to load (then the
 * screen is drawn again if it is still the one shown), so a screen opened first after start-up gets its
 * pictures too.
 */
export function thumbPicture (k, cached) {
  const [h, i] = String(k).split(':')
  // thumbnails are stored under the file's number: '01' is file 1
  const key = i == null ? h : h + ':' + Number(i)
  const v = cached(key)
  return v === undefined ? { url: null, cold: key } : { url: v || null, cold: null }
}

/**
 * The input type for a text or number setting. A number input's default step (1) would refuse 1.5. A secret
 * is hidden while typed, and a remote reads no password field (pad-tv.js); 'new-password' keeps the
 * browser from filling in a login of its own.
 */
export function settingInput (s) {
  if (s.secret) return { type: 'password', step: null, autocomplete: 'new-password' }
  return s.type === 'number' ? { type: 'number', step: 'any' } : { type: 'text', step: null }
}

/** Buttons plugins add under what is playing: only a video has a place for them. */
export const playerActions = (contrib, kind) => kind === 'video' ? contrib.actions.filter(a => a.on === 'player') : []

/** Buttons plugins add on a film's or a show's page: none when no part of it is in this library. */
export const itemActions = (contrib, remoteOnly) => remoteOnly ? [] : contrib.actions.filter(a => a.on === 'item')

/**
 * What every call of a plugin's panel says. p: the open panel (openPanel); e: the library entry of its file;
 * showing: the plugin's own subtitles on the video, or null. `at` says where the panel was opened, `opened` counts
 * the openings since the page was loaded, so that a plugin can tell a panel opened anew from one drawn again.
 */
export const panelArgs = (p, e, showing) => ({ panel: p.id, at: p.at, h: p.h, i: p.i, opened: p.opened, media: playerMedia(e, p.i), showing: p.at === 'player' ? showing ?? null : null })

/**
 * What a plugin's panel is told about its video, the one playing (needs player.read) or the one a page's play button
 * starts (needs library.read): names as plain text, numbers as numbers, null where Mote does not know. e: a library entry; i: the file. -> object or null
 */
export function playerMedia (e, i) {
  const f = e?.files?.[i]
  if (!f) return null
  const m = f.m || {}
  const words = v => typeof v === 'string' ? plainName(v) || null : null
  const whole = v => Number.isInteger(v) && v >= 0 ? v : null
  const imdb = m.ids?.imdb
  return {
    name: words(e.n),
    file: words(String(f.p).split('/').pop()),
    size: whole(f.l),
    type: ['movie', 'episode', 'extra'].includes(m.type) ? m.type : null,
    title: words(m.title),
    year: whole(m.year),
    show: words(m.show),
    season: whole(m.season),
    episode: whole(m.episode),
    epTitle: words(m.epTitle),
    dur: m.dur > 0 && Number.isFinite(m.dur) ? Math.round(m.dur) : null,
    imdb: typeof imdb === 'string' && /^tt\d{6,10}$/.test(imdb) ? imdb : null
  }
}
