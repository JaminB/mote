// plugin.json: the standard every Mote plugin package follows (PLUGINS.md documents it field by
// field). Pure. validateManifest() is the one gate for a zip, a repository and a disk copy alike; it
// returns plain-language errors and never throws.
import { NET_ID } from './netitem.js'

/** The host API level this page implements. A manifest's `api` is the lowest level it needs. */
export const API_LEVEL = 11
// characters a text setting holds; a key may be a long token
export const TEXT_MAX = 200
export const SECRET_MAX = 1000
const SECRET_API = 4 // the level that added "secret" settings
const ITEM_API = 6 // the level that added actions on a film's or a show's page
const VISUALS_API = 8 // the level that added pictures for the music player, four in a plugin
const MORE_VISUALS_API = 9 // the level that takes twelve
const NETWORKS_API = 10 // the level that adds "networks"
/** Does this page offer networks? Yes, since bridge 0.11.1, the first released one that speaks one (netitem.js tooOldForNets). */
export const NETWORKS_OFFERED = true
export const NO_NETWORKS = 'needs a newer Mote: this one cannot use networks beside torrents yet'
const PROXY_API = 11 // the level that adds "proxy"
export const MANIFEST_MAX = 64 * 1024 // bytes of plugin.json

// What a plugin may ask for, and the words the user reads before agreeing.
export const PERMISSIONS = {
  net: 'Send requests to the sites listed below and show pictures from them, without your cookies or logins.',
  'library.read': 'See your library: names, file lists, what you watched and where you stopped.',
  'library.write': 'Add torrents to your library and attach its own notes to items. It cannot remove or rename anything it did not add.',
  open: 'Open torrents and links for you to view.',
  'player.read': 'See what is playing and how far along it is.',
  'player.control': 'Play, pause, seek, skip and change playback speed.',
  'player.subtitles': 'Show subtitles it supplies on the video you are playing.',
  'cache.read': 'See which files the bridge has on disk.',
  'cache.write': 'Ask the bridge to fetch (warm) or keep files on disk. It cannot delete anything.',
  health: 'Check how well torrents would stream. This asks public trackers about them, which lets those trackers see your address and which torrents were asked about.',
  storage: 'Keep up to 5 MiB of its own data in this browser.',
  ui: 'Add its own tab, settings, buttons and short messages, drawn with Mote’s own controls.',
  search: 'Add results from its sources when you search.',
  trackers: 'Torrents it offers may contact trackers on the sites listed below, which lets those sites see what you download.',
  media: 'Sort library items into a new kind, which then moves out of its usual section.',
  visuals: 'Add pictures to the music player, drawn by Mote from shapes it describes. The pictures tell it nothing about what you play.',
  networks: 'Use the networks listed below through your bridge, with the account you signed in to there. It never sees your login, your address, or who the other people are.',
  proxy: 'Have your bridge try free proxies at addresses it names, which shows them your address and can tell them what the plugin knows, and suggest one. None is used before you agree.'
}
// Reserved for the casting seam (PLUGINS.md, "reserved"): known names, refused for now.
export const RESERVED = {
  cast: 'casting to devices is reserved for a later version of Mote',
  lan: 'reaching devices on your network is reserved for a later version of Mote'
}
export const EXTENSIONS = ['js', 'mjs', 'json', 'md', 'txt', 'svg', 'png', 'jpg', 'webp']
export const KINDS = ['music', 'movies', 'shows', 'audiobooks'] // built-in sections a media type can take items from
export const ACTION_SLOTS = ['torrent', 'player', 'item'] // a torrent's page; under the video that is playing; a film's or a show's page
export const SETTING_TYPES = ['text', 'number', 'toggle', 'select']

const KEYS = ['mote', 'id', 'name', 'version', 'description', 'author', 'license', 'homepage', 'main', 'files', 'permissions', 'hosts', 'networks', 'contributes', 'api']
const CONTRIB = ['search', 'tabs', 'media', 'settings', 'actions', 'sources', 'visuals']
// A plugin made only of source definitions (SOURCES.md) and pictures (docs/pictures.md) has no code: Mote reads them itself.
// It can ask only for what reading a site, showing the results and drawing need.
export const DATA_ONLY_PERMISSIONS = ['net', 'search', 'ui', 'trackers', 'health', 'visuals']
export const ID = /^[a-z0-9]+(\.[a-z0-9-]+)+$/
const LOCAL_ID = /^[a-z][a-z0-9-]{0,31}$/
const SETTING_KEY = /^[a-zA-Z][\w-]{0,31}$/
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/
const CONTROL = /[\p{Cc}\p{Cf}\p{Co}\p{Cn}\u2028\u2029]/u // controls, bidi and zero-width marks, private use, unassigned
const VISIBLE = /[\p{L}\p{N}\p{P}\p{S}]/u
// Names a plugin (or its tab and search labels) may not take: they would pass for Mote's own screens.
export const RESERVED_NAMES = ['mote', 'remotes', 'remote', 'home', 'movies', 'shows', 'music', 'audiobooks', 'files', 'plugins', 'search', 'library', 'settings', 'bridge', 'open',
  // the navigation's own words (nav.js): its pivots, sub-pivots and the scope switch's built-in choices
  'apps', 'devices', 'libraries', 'nearby', 'sharing', 'everywhere', 'thisdevice']
// Names Mote took once plugins could already have them: refused only where the plugin is not installed yet
// (newNameProblems), so one that has such a name goes on working and updating, and can be restored.
export const LATER_NAMES = ['books', 'network', 'backup', 'playback', 'thismote', 'reading']
// Those of them that Mote took after plugins could name networks: a network may have such a name already.
const SINCE_NETWORKS = ['books', 'reading']
/** Plugins whose work Mote now does itself: never installed or started, whatever copy turns up. */
export const RETIRED = {
  'io.github.jaminb.audiobooks': 'audiobooks are part of Mote now; this plugin is no longer needed and can be removed',
  'io.github.jaminb.visuals-example': 'the plugin Music Visualizer takes its place; add that one and remove this'
}
export const retired = id => Object.hasOwn(RETIRED, id) ? RETIRED[id] : null
const among = (names, v) => names.includes(v.normalize('NFKC').toLowerCase().replace(/[\s._-]+/g, ''))
export const imitates = (v, names = RESERVED_NAMES) => among(names, v)
/**
 * Whether an install from there brings back what was already had: a library file and the bridge's copy hold
 * only what was once installed. Neither proves it, so the consent dialog stands as for any install.
 */
export const restores = source => source?.kind === 'library' || source?.kind === 'disk'
/** Why a checked manifest may not be installed anew from this source: a name of LATER_NAMES. [] when it may. */
export function newNameProblems (m, source = null) {
  if (restores(source)) return []
  const c = m.contributes || {}
  return [
    among(LATER_NAMES, m.name) && `"name" must not be "${m.name.trim().slice(0, 40)}": that is one of Mote's own names`,
    (m.networks || []).some(n => among(LATER_NAMES, n.name)) && '"networks.name" must not be one of Mote\'s own names',
    ...['search', 'media', 'tabs', 'actions'].map(k => (c[k] || []).some(e => among(LATER_NAMES, e.label)) && `"contributes.${k}.label" must not be one of Mote's own names`)
  ].filter(Boolean)
}
// Names that only ever mean "this machine" or "my network": never a host a plugin may reach.
export const LOCAL_SUFFIX = ['localhost', 'local', 'internal', 'lan', 'home', 'home.arpa', 'localdomain', 'intranet', 'corp', 'onion', 'test', 'invalid', 'example',
  // public names that answer with any address you write into them, loopback and LAN included
  'nip.io', 'sslip.io', 'xip.io', 'localtest.me', 'lvh.me', 'vcap.me', 'lacolhost.com', 'readme.localtest.me']
// Wildcards over these would cover sites run by many unrelated people (a small curated list, not the
// whole public suffix list): *.github.io is everyone's GitHub Pages site.
export const SHARED_SUFFIX = ['github.io', 'githubusercontent.com', 'gitlab.io', 'cloudfront.net', 'herokuapp.com', 'blogspot.com',
  'amazonaws.com', 'appspot.com', 'azurewebsites.net', 'cloudapp.net', 'netlify.app', 'vercel.app', 'pages.dev', 'workers.dev',
  'firebaseapp.com', 'web.app', 'glitch.me', 'fly.dev', 'onrender.com', 'ngrok.io', 'ngrok-free.app', 'trycloudflare.com',
  'duckdns.org', 'no-ip.org', 'dyndns.org', 'ddns.net', 'neocities.org', 'wordpress.com', 'tumblr.com', 'substack.com',
  'kyoto.jp', 'tokyo.jp', 'osaka.jp', 'city.kawasaki.jp', 'k12.ca.us', 'nyc.mn']

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v)

/** semver: -> [major, minor, patch, pre|null] or null */
export function parseVersion (v) {
  const m = typeof v === 'string' && v.length <= 64 ? SEMVER.exec(v) : null
  return m ? [+m[1], +m[2], +m[3], m[4] || null] : null
}
/** -1 | 0 | 1. A prerelease sorts before its release; prereleases compare as text. */
export function compareVersions (a, b) {
  const x = parseVersion(a); const y = parseVersion(b)
  if (!x || !y) return 0
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1
  if (x[3] === y[3]) return 0
  if (!x[3]) return 1
  if (!y[3]) return -1
  return x[3] < y[3] ? -1 : 1
}

/**
 * A host pattern from `hosts`: a DNS name ("archive.org") or one leading wildcard over a registrable
 * domain ("*.archive.org"). -> null when fine, else why not.
 */
export function hostProblem (p) {
  if (typeof p !== 'string' || !p) return 'is empty'
  if (p !== p.toLowerCase()) return 'must be lowercase'
  const wild = p.startsWith('*.')
  const name = wild ? p.slice(2) : p
  if (name.length > 253) return 'is too long'
  if (name.includes('*')) return 'may only have one wildcard, at the start'
  const labels = name.split('.')
  if (labels.some(l => !/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(l))) return 'is not a host name'
  if (labels.length < 2) return 'must have at least two parts (no single-label names)'
  const tld = labels[labels.length - 1]
  if (!/^[a-z]{2,63}$/.test(tld) && !/^xn--[a-z0-9-]+$/.test(tld)) return 'is not a public host name (IP addresses are not allowed)'
  if (LOCAL_SUFFIX.some(s => name === s || name.endsWith('.' + s))) return 'names this machine or a local network'
  // *.co.uk, *.com.au: a wildcard over a two-part public suffix would cover every site under it
  if (wild && labels.length === 2 && tld.length === 2 && labels[0].length <= 3) return 'covers a whole country suffix'
  if (wild && SHARED_SUFFIX.some(s => name === s || (s === 'amazonaws.com' && name.endsWith('.' + s)))) return 'covers sites run by many different people'
  return null
}

/** Does a host name match the declared patterns? Exact names, or a subdomain of a "*." pattern. */
export function hostAllowed (host, patterns) {
  host = String(host || '').toLowerCase().replace(/\.$/, '')
  if (!host) return false
  if (/^[\d.]+$/.test(host) || host.includes(':') || host.startsWith('[')) return false // IP literals never match
  return (patterns || []).some(p => p.startsWith('*.') ? host.endsWith(p.slice(1)) && host.length > p.length - 1 : host === p)
}

/** Adds to errors why v is no text that can be shown under this name. */
export const checkText = (errors, v, field, max, { optional = false } = {}) => {
  if (v == null && optional) return undefined
  if (typeof v !== 'string' || !v.trim()) { errors.push(`"${field}" must be some text`); return undefined }
  if (v.length > max) errors.push(`"${field}" is longer than ${max} characters`)
  if (CONTROL.test(v)) errors.push(`"${field}" contains control, direction or invisible characters`)
  else if (!VISIBLE.test(v)) errors.push(`"${field}" must contain visible characters`)
  return v
}
/** The same rules as a yes or no. */
export const plainText = (v, max) => { const e = []; checkText(e, v, 'text', max); return !e.length }
const extOf = name => (/\.([a-z0-9]+)$/i.exec(name)?.[1] || '').toLowerCase()

// What a plugin may do on a network, in the order it is shown.
export const USES = ['search', 'browse', 'fetch']
export const NETWORKS_MAX = 4
/**
 * `networks`: which networks the plugin brings or uses. The page has no list of them, so any id of the right form passes.
 * Of a network the plugin gives an id, a name and one sentence; what is risky about it only the bridge says (networks.js).
 */
function networksIn (v, P, api, errors, offered) {
  if (!offered && (v != null || P.has('networks'))) { errors.push(NO_NETWORKS); return [] }
  if (v != null && !Array.isArray(v)) { errors.push('"networks" must be a list'); return [] }
  if ((v != null || P.has('networks')) && !(api >= NETWORKS_API)) errors.push(`networks need "api": ${NETWORKS_API}`)
  if (v != null && !P.has('networks')) errors.push('"networks" needs the "networks" permission')
  else if (P.has('networks') && !v?.length) errors.push('the "networks" permission needs at least one entry in "networks"')
  if (v?.length > NETWORKS_MAX) errors.push(`"networks" lists more than ${NETWORKS_MAX} networks`)
  const out = []
  for (const e of (v || []).slice(0, NETWORKS_MAX)) {
    if (!isObj(e)) { errors.push('each "networks" entry must be an object'); continue }
    for (const k of Object.keys(e)) if (!['id', 'name', 'about', 'use'].includes(k)) errors.push(`unknown field "${k}" in "networks"`)
    if (typeof e.id !== 'string' || !NET_ID.test(e.id)) errors.push('"networks" ids must be short lowercase names such as "example"')
    else if (out.some(n => n.id === e.id)) errors.push(`"networks" lists "${e.id}" twice`)
    if (!plainText(e.name, 40)) errors.push('"networks.name" must be text of at most 40 characters')
    else if (imitates(e.name) || imitates(e.name, LATER_NAMES.filter(n => !SINCE_NETWORKS.includes(n)))) errors.push('"networks.name" must not be one of Mote\'s own names')
    if (!plainText(e.about, 160)) errors.push('"networks.about" must be text of at most 160 characters')
    const use = Array.isArray(e.use) ? e.use : []
    if (!use.length || use.some(u => !USES.includes(u)) || new Set(use).size !== use.length) errors.push(`"networks.use" must list some of: ${USES.join(', ')}`)
    out.push({ id: e.id, name: String(plainText(e.name, 40) ? e.name : '').trim(), about: String(plainText(e.about, 160) ? e.about : '').trim(), use: USES.filter(u => use.includes(u)) })
  }
  return out
}

/**
 * json: the parsed plugin.json. -> { manifest: a normalised copy or null, errors: [plain sentences] }
 * Checks the manifest on its own; package.js checks it against the files. level: the host API level; only tests pass another, and
 * networks: are they offered here.
 */
export function validateManifest (json, { level = API_LEVEL, networks: offered = level !== API_LEVEL || NETWORKS_OFFERED } = {}) {
  const errors = []
  if (!isObj(json)) return { manifest: null, errors: ['plugin.json must be a JSON object'] }
  for (const k of Object.keys(json)) if (!KEYS.includes(k)) errors.push(`unknown field "${k}"`)
  if (json.mote !== 1) errors.push('"mote" must be 1 (the version of this standard)')
  if (typeof json.id !== 'string' || json.id.length > 64 || !ID.test(json.id)) errors.push('"id" must be a lowercase reverse-DNS name such as "org.example.search", at most 64 characters')
  // the bridge stores a package as <id>.zip: a Windows device name there would not be a file
  else if (/^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/.test(json.id.split('.')[0])) errors.push('"id" must not start with a Windows device name (con, prn, aux, nul, com0-9, lpt0-9)')
  else if (retired(json.id)) errors.push(retired(json.id))
  checkText(errors, json.name, 'name', 40)
  if (typeof json.name === 'string' && imitates(json.name)) errors.push(`"name" must not be "${json.name.trim().slice(0, 40)}": that is one of Mote's own names`)
  if (!parseVersion(json.version)) errors.push('"version" must be a semantic version such as "1.2.0"')
  checkText(errors, json.description, 'description', 300)
  checkText(errors, json.author, 'author', 80)
  checkText(errors, json.license, 'license', 40)
  if (json.homepage != null) {
    let u = null
    try { u = new URL(json.homepage) } catch { /* reported below */ }
    if (!u || u.protocol !== 'https:' || u.username || u.password || String(json.homepage).length > 200) errors.push('"homepage" must be an https address')
  }
  if (json.api != null && (!Number.isInteger(json.api) || json.api < 1)) errors.push('"api" must be a whole number, the lowest host API level the plugin needs')
  else if (json.api > level) errors.push(`needs a newer Mote (host API ${json.api}; this page has ${level})`)

  // files
  const files = Array.isArray(json.files) ? json.files : null
  if (!files || !files.length) errors.push('"files" must list every file in the package')
  else {
    const seen = new Set()
    if (files.length > 199) errors.push('"files" lists more than 199 files')
    for (const f of files) {
      if (typeof f !== 'string' || !/^[\w.-]+(\/[\w.-]+)*$/.test(f) || f.split('/').some(s => s === '.' || s === '..') || f.length > 200) { errors.push(`"files" has an unsafe name: ${JSON.stringify(f)}`); continue }
      if (f === 'plugin.json') { errors.push('"files" must not list plugin.json itself'); continue }
      if (seen.has(f)) errors.push(`"files" lists "${f}" twice`)
      seen.add(f)
      if (!EXTENSIONS.includes(extOf(f))) errors.push(`"${f}": files of this type are not allowed (allowed: ${EXTENSIONS.map(e => '.' + e).join(' ')})`)
    }
  }
  const hasSources = Array.isArray(json.contributes?.sources) && json.contributes.sources.length > 0
  const hasVisuals = Array.isArray(json.contributes?.visuals) && json.contributes.visuals.length > 0
  const noCode = json.main == null && (hasSources || hasVisuals)
  if (json.main == null && !noCode) errors.push('"main" must name the entry script (only a plugin made of source definitions or pictures has none)')
  else if (json.main != null && (typeof json.main !== 'string' || !/\.js$/.test(json.main))) errors.push('"main" must name the entry script, a .js file')
  else if (json.main != null && files && !files.includes(json.main)) errors.push(`"main" (${json.main}) is not in "files"`)

  // permissions
  const perms = Array.isArray(json.permissions) ? json.permissions : json.permissions == null ? [] : null
  if (!perms) errors.push('"permissions" must be a list')
  const P = new Set()
  for (const p of perms || []) {
    // checked as text before any lookup or message: an object whose toString is null would throw
    if (typeof p !== 'string') { errors.push('each permission must be a name (text)'); continue }
    if (RESERVED[p]) errors.push(`permission "${p}" is not available yet: ${RESERVED[p]}`)
    else if (!PERMISSIONS[p]) errors.push(`unknown permission "${p}"`)
    else if (P.has(p)) errors.push(`permission "${p}" is listed twice`)
    P.add(p)
  }

  // hosts
  const hosts = Array.isArray(json.hosts) ? json.hosts : json.hosts == null ? [] : null
  if (!hosts) errors.push('"hosts" must be a list')
  else {
    if (hosts.length > 16) errors.push('"hosts" lists more than 16 hosts')
    for (const hst of hosts) { const why = hostProblem(hst); if (why) errors.push(`host ${JSON.stringify(hst)} ${why}`) }
    if (new Set(hosts).size !== hosts.length) errors.push('"hosts" lists a host twice')
    if (hosts.length && !P.has('net')) errors.push('"hosts" needs the "net" permission')
    if (P.has('net') && !hosts.length) errors.push('the "net" permission needs at least one host in "hosts"')
    if (P.has('trackers') && !hosts.length) errors.push('the "trackers" permission needs at least one host in "hosts"')
  }

  const networks = networksIn(json.networks, P, json.api, errors, offered)

  const contributes = contrib(json.contributes, P, errors, files || [], json.api)
  // what the install dialog says of it, that it contacts no site and learns nothing, has to be so
  if (noCode && !hasSources) {
    if ([...P].some(p => p !== 'visuals') || hosts?.length) errors.push('a plugin made only of pictures can ask only for "visuals", and names no "hosts"')
  } else if (noCode) {
    for (const p of P) if (!DATA_ONLY_PERMISSIONS.includes(p)) errors.push(`permission "${p}" needs code: a plugin without "main" can ask only for ${DATA_ONLY_PERMISSIONS.join(', ')}`)
    if (hasSources && !P.has('net')) errors.push('a plugin made of source definitions needs the "net" permission and its sites in "hosts"')
    if (contributes.tabs.some(t => !t.shelves)) errors.push('a plugin without "main" can only have tabs made of "shelves" of its sources\' lists')
  }
  if (noCode) for (const k of ['media', 'actions', 'settings']) if (contributes[k].length) errors.push(`"contributes.${k}" needs code: a plugin without "main" cannot have it`)
  if (P.has('proxy') && !(json.api >= PROXY_API)) errors.push(`the "proxy" permission needs "api": ${PROXY_API}`)
  if (P.has('proxy') && !P.has('ui')) errors.push('the "proxy" permission needs "ui" (each test begins with a press in the plugin)')
  if (P.has('media') && !P.has('library.read')) errors.push('the "media" permission needs "library.read" (a media type lists the items it claims)')

  if (errors.length) return { manifest: null, errors }
  const manifest = {
    mote: 1,
    id: json.id,
    name: json.name.trim(),
    version: json.version,
    description: json.description.trim(),
    author: json.author.trim(),
    license: json.license.trim(),
    main: json.main ?? null,
    files: [...files],
    permissions: [...P],
    hosts: [...hosts],
    networks,
    contributes,
    api: json.api || 1
  }
  if (json.homepage) manifest.homepage = json.homepage
  return { manifest, errors }
}

function list (errors, v, name, max) {
  if (v == null) return []
  if (!Array.isArray(v)) { errors.push(`"contributes.${name}" must be a list`); return [] }
  if (v.length > max) errors.push(`"contributes.${name}" has more than ${max} entries`)
  return v.slice(0, max)
}

const SOURCE_FILE = /^[\w.-]+(\/[\w.-]+)*\.json$/
function contrib (c, P, errors, files, api) {
  const out = { search: [], tabs: [], media: [], settings: [], actions: [], sources: [], visuals: [] }
  if (c == null) return out
  if (!isObj(c)) { errors.push('"contributes" must be an object'); return out }
  for (const k of Object.keys(c)) if (!CONTRIB.includes(k)) errors.push(`unknown field "contributes.${k}"`)
  const need = (what, perm) => { if (!P.has(perm)) errors.push(`"contributes.${what}" needs the "${perm}" permission`) }
  const localIds = new Set()
  const entry = (name, e, extra = []) => {
    if (!isObj(e)) { errors.push(`each "contributes.${name}" entry must be an object`); return false }
    for (const k of Object.keys(e)) if (!['id', 'label', ...extra].includes(k)) errors.push(`unknown field "${k}" in "contributes.${name}"`)
    if (typeof e.id !== 'string' || !LOCAL_ID.test(e.id)) { errors.push(`"contributes.${name}" ids must be short lowercase names such as "books"`); return false }
    if (localIds.has(name + ':' + e.id)) errors.push(`"contributes.${name}" has the id "${e.id}" twice`)
    localIds.add(name + ':' + e.id)
    checkText(errors, e.label, `contributes.${name}.label`, 32)
    if (typeof e.label === 'string' && imitates(e.label)) errors.push(`"contributes.${name}.label" must not be one of Mote's own names`)
    return true
  }
  // sources: the definition files, read by Mote's interpreter (checked against "files" here and as
  // definitions by plugin-package.js)
  const jsonFiles = (name, max) => {
    for (const f of list(errors, c[name], name, max)) {
      if (typeof f !== 'string' || !SOURCE_FILE.test(f)) { errors.push(`"contributes.${name}" entries must be .json files of the package (${JSON.stringify(f).slice(0, 60)} is not)`); continue }
      if (!files.includes(f)) errors.push(`"contributes.${name}" names "${f}", which is not in "files"`)
      else if (out[name].includes(f)) errors.push(`"contributes.${name}" lists "${f}" twice`)
      else out[name].push(f)
    }
  }
  jsonFiles('sources', 8)
  if (out.sources.length) need('sources', 'net')
  // visuals: the scene files, read and drawn by Mote (visual-def.js, checked by plugin-package.js)
  jsonFiles('visuals', 12)
  if (out.visuals.length) need('visuals', 'visuals')
  if ((out.visuals.length || P.has('visuals')) && !(api >= VISUALS_API)) errors.push(`pictures for the music player need "api": ${VISUALS_API}`)
  else if (out.visuals.length > 4 && !(api >= MORE_VISUALS_API)) errors.push(`more than 4 pictures need "api": ${MORE_VISUALS_API}`)
  const sourceRef = (e, name) => {
    if (e.source == null) return null
    if (typeof e.source !== 'string' || !LOCAL_ID.test(e.source)) { errors.push(`"contributes.${name}.source" must be the id of one of the plugin's source definitions`); return null }
    if (!out.sources.length) errors.push(`"contributes.${name}.source" needs "contributes.sources"`)
    return e.source
  }
  for (const e of list(errors, c.search, 'search', 4)) {
    if (!entry('search', e, ['source'])) continue
    const source = sourceRef(e, 'search')
    out.search.push({ id: e.id, label: e.label, ...(source ? { source } : {}) })
  }
  if (out.search.length) need('search', 'search')
  for (const e of list(errors, c.tabs, 'tabs', 2)) {
    if (!entry('tabs', e, ['shelves'])) continue
    const t = { id: e.id, label: e.label }
    if (e.shelves != null) {
      // a tab Mote draws itself: one shelf per list of a source definition
      if (!Array.isArray(e.shelves) || !e.shelves.length || e.shelves.length > 6) errors.push('"contributes.tabs.shelves" must list 1 to 6 { source, list }')
      else {
        t.shelves = []
        for (const sh of e.shelves.slice(0, 6)) {
          if (!isObj(sh) || Object.keys(sh).some(k => !['source', 'list'].includes(k)) || typeof sh.source !== 'string' || !LOCAL_ID.test(sh.source) || typeof sh.list !== 'string' || !LOCAL_ID.test(sh.list)) { errors.push('each "contributes.tabs.shelves" entry is { "source": <definition id>, "list": <list id> }'); continue }
          if (!out.sources.length) errors.push('"contributes.tabs.shelves" needs "contributes.sources"')
          t.shelves.push({ source: sh.source, list: sh.list })
        }
      }
    }
    out.tabs.push(t)
  }
  if (out.tabs.length) need('tabs', 'ui')
  for (const e of list(errors, c.media, 'media', 2)) {
    if (!entry('media', e, ['tab', 'from'])) continue
    const from = e.from == null ? ['music'] : e.from
    if (!Array.isArray(from) || !from.length || from.some(k => !KINDS.includes(k))) errors.push(`"contributes.media.from" must list some of: ${KINDS.join(', ')}`)
    if (e.tab != null && typeof e.tab !== 'string') errors.push('"contributes.media.tab" must be the id of one of its tabs')
    else if (e.tab != null && !out.tabs.some(t => t.id === e.tab)) errors.push(`"contributes.media.tab" names a tab "${e.tab}" the plugin does not contribute`)
    out.media.push({ id: e.id, label: e.label, tab: e.tab ?? null, from: Array.isArray(from) ? [...new Set(from)] : ['music'] })
  }
  if (out.media.length) need('media', 'media')
  for (const s of list(errors, c.settings, 'settings', 16)) {
    if (!isObj(s)) { errors.push('each "contributes.settings" entry must be an object'); continue }
    for (const k of Object.keys(s)) if (!['key', 'label', 'type', 'default', 'options', 'hint', 'secret'].includes(k)) errors.push(`unknown field "${k}" in "contributes.settings"`)
    if (typeof s.key !== 'string' || !SETTING_KEY.test(s.key)) errors.push('"contributes.settings" keys must be short names such as "language"')
    else if (out.settings.some(x => x.key === s.key)) errors.push(`"contributes.settings" has the key "${s.key}" twice`)
    checkText(errors, s.label, 'contributes.settings.label', 60)
    if (s.hint != null) checkText(errors, s.hint, 'contributes.settings.hint', 160)
    if (!SETTING_TYPES.includes(s.type)) { errors.push(`"contributes.settings.type" must be one of: ${SETTING_TYPES.join(', ')}`); continue }
    const opts = []
    if (s.type === 'select') {
      if (!Array.isArray(s.options) || !s.options.length || s.options.length > 20) errors.push('a "select" setting needs 1 to 20 options')
      for (const o of Array.isArray(s.options) ? s.options.slice(0, 20) : []) {
        if (!isObj(o) || typeof o.value !== 'string' || o.value.length > 64) { errors.push('each setting option needs a "value" (text)'); continue }
        checkText(errors, o.label, 'contributes.settings.options.label', 60)
        opts.push({ value: o.value, label: o.label })
      }
    } else if (s.options != null) errors.push('only a "select" setting has options')
    const okDefault = s.default == null ||
      (s.type === 'text' && typeof s.default === 'string' && s.default.length <= TEXT_MAX) ||
      (s.type === 'number' && Number.isFinite(s.default)) ||
      (s.type === 'toggle' && typeof s.default === 'boolean') ||
      (s.type === 'select' && opts.some(o => o.value === s.default))
    if (!okDefault) errors.push(`the default of setting "${typeof s.key === 'string' ? s.key.slice(0, 40) : '?'}" does not fit its type`)
    if (s.secret != null) {
      if (typeof s.secret !== 'boolean') errors.push('"contributes.settings.secret" must be true or false')
      // an older page refuses the field as unknown: the level makes it say "needs a newer Mote" instead
      if (!(api >= SECRET_API)) errors.push(`"secret" settings need "api": ${SECRET_API}`)
      if (s.secret === true && s.type !== 'text') errors.push('only a "text" setting can be secret')
      if (s.secret === true && s.default) errors.push('a secret setting has no default: a package is not a place for a key')
    }
    const d = s.default ?? (s.type === 'toggle' ? false : s.type === 'number' ? 0 : s.type === 'select' ? opts[0]?.value ?? '' : '')
    out.settings.push({ key: s.key, label: s.label, type: s.type, default: d, ...(opts.length ? { options: opts } : {}), ...(s.hint ? { hint: s.hint } : {}), ...(s.secret === true ? { secret: true } : {}) })
  }
  if (out.settings.length) need('settings', 'ui')
  for (const e of list(errors, c.actions, 'actions', 4)) {
    if (!entry('actions', e, ['on'])) continue
    if (!ACTION_SLOTS.includes(e.on)) errors.push('"contributes.actions.on" must be "torrent", "player" or "item"')
    // the panel it opens is told which video is playing
    if (e.on === 'player' && !P.has('player.read')) errors.push('an action on "player" needs the "player.read" permission')
    if (e.on === 'item') {
      // the panel it opens is told which film or show it is
      if (!P.has('library.read')) errors.push('an action on "item" needs the "library.read" permission')
      // an older page knows no such place: the level makes it say "needs a newer Mote" as well
      if (!(api >= ITEM_API)) errors.push(`an action on "item" needs "api": ${ITEM_API}`)
    }
    out.actions.push({ id: e.id, label: e.label, on: e.on })
  }
  if (out.actions.length) need('actions', 'ui')
  return out
}

/** What the user is asked before installing: the permissions in words, the hosts, in a fixed order. */
export function consentLines (manifest) {
  const order = Object.keys(PERMISSIONS)
  return {
    permissions: order.filter(p => manifest.permissions.includes(p)).map(p => ({ id: p, text: PERMISSIONS[p] })),
    hosts: [...manifest.hosts]
  }
}

/** A plugin's settings before the user changed any. */
export function defaults (m) {
  const out = {}
  for (const s of m.contributes.settings) out[s.key] = s.default
  return out
}
const longest = s => s.secret ? SECRET_MAX : TEXT_MAX
const tooLong = (s, v) => s.type === 'text' && typeof v === 'string' && v.length > longest(s)
/** Why these values cannot be saved: a text is never cut without a word. '' when they can. */
export function settingsProblem (values, m) {
  const s = m.contributes.settings.find(x => tooLong(x, values?.[x.key]))
  return s ? `"${s.label}" is longer than ${longest(s).toLocaleString('en-US')} characters` : ''
}
// Only declared settings, each of its declared type and within its length.
export function pick (values, m) {
  const out = {}
  for (const s of m.contributes.settings) {
    const v = values?.[s.key]
    if (v === undefined) continue
    if (s.type === 'toggle' && typeof v === 'boolean') out[s.key] = v
    else if (s.type === 'number' && v !== '' && v !== null && Number.isFinite(+v)) out[s.key] = +v
    else if (s.type === 'text' && typeof v === 'string' && !tooLong(s, v)) out[s.key] = v
    else if (s.type === 'select' && s.options.some(o => o.value === v)) out[s.key] = v
  }
  return out
}
/** Of the values a file brings, those the plugin takes and does not have yet: all an import may offer. -> {} when nothing would change */
export const changedSettings = (values, m, current) => Object.fromEntries(Object.entries(pick(values, m)).filter(([k, v]) => current?.[k] !== v))

/* Secret settings: keys the user typed in. They stay in this browser unless the user says otherwise for one file. */

const declared = m => m?.contributes?.settings || []
const textKeys = m => declared(m).filter(s => s.type === 'text').map(s => s.key)
const filled = v => typeof v === 'string' && v.trim() !== ''
export const secretKeys = m => declared(m).filter(s => s.secret).map(s => s.key)
/** An installed plugin's settings, the keys apart (only those filled in). rec: a host record. */
export function splitSettings (rec) {
  const secret = secretKeys(rec.manifest)
  const all = Object.entries(rec.settings || {})
  return { open: Object.fromEntries(all.filter(([k]) => !secret.includes(k))), keys: Object.fromEntries(all.filter(([k, v]) => secret.includes(k) && filled(v))) }
}
/**
 * What of a file's settings an import applies: a key typed in here is never replaced, or emptied, by a file.
 * m: the manifest they are for; rec: the installed plugin's record, or null.
 */
export function importSettings (m, settings, rec = null) {
  const secret = new Set([...secretKeys(m), ...secretKeys(rec?.manifest)])
  return Object.fromEntries(Object.entries(settings || {}).filter(([k, v]) => !secret.has(k) || (filled(v) && !filled(rec?.settings?.[k]))))
}
/**
 * The keys a new install from a file has to be given again. left: the names the file says it left out, a stranger's
 * word: only names the manifest marks count. Without such a list nothing is said, for a key may be optional.
 */
export function keysMissing (m, settings, left) {
  if (!m || !Array.isArray(left)) return []
  const brought = pick(settings, m)
  return secretKeys(m).filter(k => left.includes(k) && !filled(brought[k]))
}
// What reads like a key. A false match only costs typing a value again, a missed one hands it on: so the long words
// count anywhere in a word, the short ones as a whole word ("Monkey" and "Hotkey" are none). Without accents.
const KEY_PARTS = ['token', 'secret', 'passw', 'passphrase', 'passcode', 'credential', 'apikey', 'accesskey', 'authkey', 'privatekey', 'kennwort', 'schlussel']
const KEY_WORDS = new Set(['key', 'keys', 'passkey', 'pass', 'pw', 'pwd', 'pin', 'auth', 'authorization', 'bearer', 'cookie', 'cookies', 'session', 'jwt',
  'contrasena', 'clave', 'senha', 'passe', 'cle', 'ключ', 'пароль'])
const wordsOf = v => String(v).normalize('NFD').replace(/\p{M}/gu, '').replace(/([\p{Ll}\d])(\p{Lu})/gu, '$1 $2').replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, '$1 $2')
  .toLowerCase().split(/[^\p{L}\d]+/u).map(w => w.replace(/\d+$/, ''))
const readsLikeKey = v => wordsOf(v).some(w => KEY_WORDS.has(w) || KEY_PARTS.some(p => w.includes(p)))
/** Text settings that read like a key and are not marked secret: warned about in an export, not handed to another source. */
export const unmarkedKeys = m => declared(m).filter(s => s.type === 'text' && !s.secret && [s.key, s.label].some(readsLikeKey)).map(s => s.key)
// Who may be handed a key typed in for the installed copy: only the same repository. Two zips or two library files are
// anyone's, whatever they are called, and the bridge's copy is whatever any paired browser installed last.
export const sameKeeper = (a, b) => a?.kind === 'repo' && b?.kind === 'repo' && !!a.address && !!b.address && canonRepo(a.address) === canonRepo(b.address)
// GitHub and GitLab take a name in any case; a ref after the @ is exact
export const canonRepo = address => /^git(hub|lab)\.com\//i.test(address) ? address.replace(/^[^@]+/, s => s.toLowerCase()) : address
/**
 * The settings an installed plugin (rec) takes along when the package m from `source` replaces it. A key goes along
 * only to the same source, and one marked secret only while it stays marked: another package under the same id may
 * name other hosts, and one without the mark would hand the key to files and remotes. From another source, text
 * settings that merely read like a key stay behind too.
 * -> { settings, lost: keys left behind that can be typed in again, kept: keys that go along }
 */
export function carrySettings (rec, m, source) {
  const settings = { ...defaults(m), ...pick(rec.settings, m) }
  const same = sameKeeper(source, rec.source)
  const secret = secretKeys(rec.manifest)
  const still = secretKeys(m)
  const alike = new Set([...unmarkedKeys(rec.manifest), ...unmarkedKeys(m), ...still])
  const texts = textKeys(m)
  const lost = []; const kept = []
  for (const [k, v] of Object.entries(rec.settings || {})) {
    if (!secret.includes(k) && !alike.has(k)) continue
    const goes = same && (!secret.includes(k) || still.includes(k))
    if (!goes && k in settings) settings[k] = defaults(m)[k]
    if (filled(v) && texts.includes(k)) (goes ? kept : lost).push(k)
  }
  return { settings, lost, kept }
}
/** The keys to ask for: left behind and not typed in since, in fields of m that take text. Names only, kept in the record. */
export const retypeOf = (rec, lost, settings, m) => [...new Set([...(rec.retype || []), ...lost])].filter(k => textKeys(m).includes(k) && !filled(settings[k]))

/**
 * What replacing an installed plugin (rec) by the package m does to its settings; file: { settings, left } of a library
 * file. -> { settings, lost, kept } of carrySettings, brings: the file's settings on offer, absent: other keys it needs.
 * A key typed in here that does not go along is asked for, never filled from the file: that would put the file's in its place.
 */
export function updatePlan (rec, m, source, file = {}) {
  const c = carrySettings(rec, m, source)
  const asked = retypeOf(rec, [...c.lost, ...keysMissing(m, file.settings, file.left)], c.settings, m)
  const typed = [...c.lost, ...(rec.retype || [])]
  const theirs = Object.fromEntries(Object.entries(file.settings || {}).filter(([k]) => !typed.includes(k)))
  return { ...c, brings: settingsToTake(m, theirs, { settings: c.settings }), absent: asked.filter(k => !c.lost.includes(k)) }
}

/** What an import may offer of a file's settings: only what would change something, and never over a key typed in here. */
export const settingsToTake = (m, settings, rec = null) => changedSettings(importSettings(m, settings, rec), m, rec ? rec.settings : defaults(m))

/** What the user agrees to with this manifest, as the record keeps it. Without networks it is what it always was. */
export const grantOf = m => ({ permissions: [...m.permissions], hosts: [...m.hosts], ...(m.networks?.length ? { networks: m.networks.map(n => ({ ...n, use: [...n.use] })) } : {}) })

/**
 * An update against what was granted: new permissions, hosts, networks or uses of a network need the user's consent again.
 * granted: a grantOf(). -> { consent: bool, permissions: [added], hosts: [added],
 * networks: [{ id, added, use: [added], changed: ['name' | 'about'] }] }, only those that differ. Other words are shown and need no consent.
 */
export function grantDiff (granted, manifest) {
  const permissions = manifest.permissions.filter(p => !granted?.permissions?.includes(p))
  const hosts = manifest.hosts.filter(h => !granted?.hosts?.includes(h))
  const networks = (manifest.networks || []).map(n => {
    const was = granted?.networks?.find(x => x.id === n.id)
    return { id: n.id, added: !was, use: n.use.filter(u => !was?.use?.includes(u)), changed: was ? ['name', 'about'].filter(k => was[k] !== n[k]) : [] }
  }).filter(d => d.use.length || d.changed.length)
  return { consent: permissions.length > 0 || hosts.length > 0 || networks.some(d => d.use.length), permissions, hosts, networks }
}
