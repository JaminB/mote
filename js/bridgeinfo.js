// The bridge page: what the running bridge reports (GET /bridge, bridge/API.md) in words, its settings as
// form fields, and the checks a value passes before it is sent. Pure; app.js draws it. The bridge checks
// every value again (bridge/src/settings.rs): these bounds must match its own.
import { plural } from './format.js'

export const GB = 1e9
export const MB = 1e6
export const LIMITS = {
  cacheLimit: { min: 500_000_000, max: 2 ** 50 },
  downLimit: { min: 16 * 1024, max: 1e9 },
  upLimit: { min: 16 * 1024, max: 1e9 },
  peerLimit: { min: 5, max: 500 },
  peerPort: { min: 1024, max: 65535 }
}
export const DEFAULT_CACHE = 20 * GB
export const DEFAULT_PEER_PORT = 6684

/**
 * Sizes in decimal units (1 GB = 10^9 bytes) on this page only: the settings are typed in GB and
 * MB/s, so the figures beside them must use the same units (a 2 MB/s limit reads 2.0 MB/s, not 1.9).
 */
export function fmtDec (n) {
  if (!(n > 0) || !isFinite(n)) return '0 B'
  const u = ['B', 'KB', 'MB', 'GB', 'TB', 'PB']
  const i = Math.min(u.length - 1, Math.floor(Math.log10(n) / 3))
  const v = n / 1000 ** i
  return i === 0 ? `${Math.round(v)} B` : `${v >= 100 ? Math.round(v) : v.toFixed(1)} ${u[i]}`
}
const fmtRate = n => fmtDec(n) + '/s'

/** The page reached the bridge over the network (a plain-http IPv4 address other than loopback). */
export const overLan = loc => loc?.protocol === 'http:' && /^\d+\.\d+\.\d+\.\d+$/.test(loc.hostname || '') && loc.hostname !== '127.0.0.1'

/** Seconds -> "3 d 4 h", "2 h 14 min", "5 min", "40 s". */
export function fmtUptime (s) {
  if (!(s >= 0)) return ''
  s = Math.floor(s)
  const d = Math.floor(s / 86400); const h = Math.floor((s % 86400) / 3600); const m = Math.floor((s % 3600) / 60)
  if (d) return `${d} d ${h} h`
  if (h) return `${h} h ${m} min`
  if (m) return `${m} min`
  return `${s} s`
}

const OS = { windows: 'windows', macos: 'macos', linux: 'linux', android: 'android' }
const ARCH = { x86_64: 'x64', aarch64: 'arm64' }

/**
 * Peers connected now, strangers only: the bridge counts its link on this computer to your other Motes
 * (`fromMotes.connections`, 0.9) among them. An older bridge has no such link.
 */
export function strangers (info) {
  const all = Number.isSafeInteger(info?.traffic?.peers) && info.traffic.peers > 0 ? info.traffic.peers : 0
  const c = info?.fromMotes?.connections
  return Math.max(0, all - (Number.isSafeInteger(c) && c > 0 ? c : 0))
}

/** The header and the figures under it. */
export function summary (info) {
  const t = info.traffic || {}
  const n = info.torrents || {}
  return {
    version: info.version,
    system: [OS[info.os] || info.os, ARCH[info.arch] || info.arch].filter(Boolean).join(' '),
    uptime: fmtUptime(info.uptime),
    address: info.lan?.on ? `all networks · port ${info.port}` : `127.0.0.1:${info.port} · this device only`,
    lanLink: info.lan?.on && info.lan.address ? `http://${info.lan.address}${info.lan.sitePort ? ':' + info.lan.sitePort : ''}` : null,
    figures: [
      { label: 'down', value: fmtRate(t.down || 0) },
      { label: 'up', value: fmtRate(t.up || 0) },
      { label: 'peers', value: String(strangers(info)) },
      { label: 'torrents', value: n.live ? `${n.live} live of ${n.known || 0}` : String(n.known || 0) },
      { label: 'fetched', value: fmtDec(t.fetched || 0) },
      { label: 'sent', value: fmtDec(t.uploaded || 0) }
    ]
  }
}

/** The cache meter: used of limit, and how full. */
export function cacheMeter (state, info) {
  const used = state?.cache?.used || 0
  const limit = info.cacheLimit || state?.cache?.limit || null
  if (!info.persistent || !limit) return { text: `${fmtDec(used)} · deleted when the bridge stops`, fraction: null }
  const f = Math.min(1, used / limit)
  return { text: `${fmtDec(used)} of ${fmtDec(limit)}`, fraction: f, warn: f > 0.9 }
}

const sizeWords = n => n >= GB ? `${+(n / GB).toFixed(2)} GB` : `${Math.round(n / MB)} MB`
const rateWords = n => `${+(n / MB).toFixed(2)} MB/s`

// The groups and fields of the settings form, in order. tab: the settings tab that draws the group (nav.js).
const GROUPS = [
  { id: 'storage', tab: 'bridge', label: 'on disk', fields: ['cacheLimit'] },
  { id: 'startup', tab: 'bridge', label: 'this program', fields: ['autostart'] },
  { id: 'speed', tab: 'network', label: 'speed', fields: ['downLimit', 'upLimit'] },
  { id: 'devices', tab: 'network', label: 'other devices', fields: ['discover', 'meet', 'lan', 'fromMotes', 'sharePlugins'] },
  { id: 'peers', tab: 'network', label: 'finding peers', fields: ['dht', 'trackerList', 'health', 'localDiscovery', 'peerLimit'] },
  { id: 'inout', tab: 'network', label: 'sending and incoming', fields: ['upload', 'incoming', 'peerPort'] },
  { id: 'plugins', tab: 'plugins', label: 'through the bridge', fields: ['fetch'] }
]
// help: one line under the field, with what it tells others when it tells them something. more: the heading of
// docs/bridge.md that says the rest (there is a test that it exists).
const FIELDS = {
  cacheLimit: { label: 'cache limit', kind: 'size', unit: 'GB', empty: 'default (20 GB)', help: 'Beyond it, what was played least recently is deleted. Kept files never count.' },
  downLimit: { label: 'download', kind: 'rate', unit: 'MB/s', empty: 'no limit', help: '' },
  upLimit: { label: 'upload', kind: 'rate', unit: 'MB/s', empty: 'no limit', help: 'Peers send faster to those who send back.' },
  dht: { label: 'dht', kind: 'toggle', help: 'Finds peers without trackers. Most torrents need it.' },
  trackerList: { label: 'public tracker list', kind: 'toggle', more: 'finding-peers', help: 'Finds more peers. The trackers see this computer’s address and the torrent (never a private one); GitHub, which has the list, the address.' },
  health: { label: 'stream health', kind: 'toggle', more: 'finding-peers', help: 'Shows how well each torrent would stream. It asks a few public trackers, also about one only looked at; they see this computer’s address.' },
  localDiscovery: { label: 'local peer discovery', kind: 'toggle', more: 'finding-peers', help: 'Finds peers on this network. With incoming connections on, it also announces your running torrents to it.' },
  meet: { label: 'meeting point', kind: 'toggle', more: 'other-devices', help: 'Lets a phone used as a remote find this computer, at home or over Tailscale. Windows may ask once to allow it.' },
  upload: { label: 'send to peers', kind: 'toggle', help: 'Only while a torrent is fetching. Off: some peers then send slower.' },
  peerLimit: { label: 'peers per torrent', kind: 'count', unit: '', empty: 'default (250)', help: 'More finds sources faster; each peer is one connection.' },
  incoming: { label: 'incoming connections', kind: 'toggle', more: 'sending-and-incoming', help: 'Lets peers on the internet connect to this computer; they can learn which torrents run here. Needs the port below forwarded.' },
  peerPort: { label: 'incoming port', kind: 'count', unit: '', empty: `default (${DEFAULT_PEER_PORT})`, help: 'The TCP port your router or VPN forwards to this computer.' },
  lan: { label: 'lan mode', kind: 'toggle', more: 'other-devices', help: 'Any device on this network that has the bridge’s link can use it.' },
  fetch: { label: 'plugin requests', kind: 'toggle', help: 'Plugins may reach the sites they declared through the bridge. Most search plugins need it.' },
  discover: { label: 'find devices', kind: 'toggle', help: 'Finds other bridges on this network. Plugins may look for TVs and speakers on it.' },
  autostart: { label: 'start at login', kind: 'toggle', help: 'The bridge starts with this computer, in the background.' },
  fromMotes: { label: 'play from your other Motes', kind: 'toggle', more: 'other-devices', help: 'Fetches from your other computers running Mote, where they allow it. Peers may learn that a Mote is here. Never for private torrents.' },
  sharePlugins: { label: 'tell your other Motes your plugins', kind: 'toggle', more: 'other-devices', help: 'All bridges you allowed so far see which plugins are here (id, version, checksum), never their settings. An id can show which sites you use.' }
}
/** The settings tab that draws a field, or null: where a link to it leads. */
export const fieldTab = key => GROUPS.find(g => g.fields.includes(key))?.tab ?? null
// Why the switch is not offered on this computer (`fromMotes.why`), in words; any other reason in general.
const MOTES_WHY = { 'owner-unknown': 'Playing from your other Motes is not available on this computer: here the bridge cannot tell which program connects to it.' }
const MOTES_NOT_HERE = 'Playing from your other Motes is not available on this computer.'
/** The line for `fromMotes.why`: a reason this page knows (its own key, never one inherited), else the general one. */
export const motesWhy = why => typeof why === 'string' && Object.hasOwn(MOTES_WHY, why) ? MOTES_WHY[why] : MOTES_NOT_HERE
/** Every field the settings can show, in order: { key, tab, group, label, more }. docs/bridge.md must name each label. */
export const settingFields = () => GROUPS.flatMap(g => g.fields.map(key => ({ key, tab: g.tab, group: g.label, label: FIELDS[key].label, more: FIELDS[key].more ?? null })))
const LOCKED = { lan: 'set by --lan when the bridge was started', cacheLimit: 'set by --cache-limit when the bridge was started', autostart: 'needs the installed bridge' }

/**
 * The form: groups of fields with their saved value, what runs now, and why one cannot change.
 * null when this bridge keeps no settings (--no-cache, or an older bridge).
 */
export function settingsModel (info) {
  if (!info?.settings) return null
  const motes = motesAvailable(info)
  const atStart = new Set(info.atStart || [])
  const locked = new Set(info.locked || [])
  const pending = new Set(info.pending || [])
  const mine = key => key !== 'autostart' || !ownedByApp(info)
  return GROUPS.map(g => ({
    id: g.id,
    tab: g.tab,
    label: g.label,
    // a bridge older than a field does not report it: leave it out rather than show a wrong value
    fields: g.fields.filter(key => key in info.settings && mine(key) && (key !== 'fromMotes' || motes != null)).map(key => {
      // where it cannot work there is no switch, only why
      if (key === 'fromMotes' && !motes) return { key, label: FIELDS[key].label, kind: 'line', note: motesWhy(info.fromMotes.why) }
      const f = FIELDS[key]
      const value = info.settings[key]
      return {
        key,
        ...f,
        ...(f.more && { moreKey: 'bset-more-' + key }), // two of them lead to one heading: the focus needs to tell them apart
        // a bridge that says its own default (the one in the Android app has less room)
        ...(key === 'cacheLimit' && Number.isInteger(info.cacheDefault) && info.cacheDefault > 0 ? { empty: `default (${sizeWords(info.cacheDefault)})` } : {}),
        ...(key === 'peerLimit' ? { empty: peersEmpty(info) } : {}),
        // what came from your other Motes: a line of its own under the explanation
        ...(key === 'fromMotes' ? { figures: motesNote(info) } : {}),
        value,
        input: toInput(f.kind, value),
        running: info.running?.[key],
        restart: atStart.has(key),
        pending: pending.has(key),
        locked: locked.has(key),
        note: locked.has(key) ? LOCKED[key] : pending.has(key) ? 'applies when the bridge restarts' : (key === 'incoming' && incomingNote(info)) || (key === 'meet' && meetNote(info)) || (atStart.has(key) ? 'applies at restart' : key === 'trackerList' ? trackerListNote(info) : key === 'health' ? healthNote(info) : '')
      }
    })
  })).filter(g => g.fields.length)
}

/**
 * Whether this bridge offers playing from your other Motes: true, false (it says it cannot here), or null
 * when it does not say (an older bridge: nothing is drawn and nothing sent for it).
 */
export function motesAvailable (info) {
  const m = info?.fromMotes
  if (m === null || typeof m !== 'object' || typeof m.available !== 'boolean') return null
  return m.available
}

/** What came from your other Motes in this run (GET /bridge `fromMotes`, numbers only), in words; '' when nothing. */
export function motesNote (info) {
  const m = info?.fromMotes
  if (!m || m.on !== true) return ''
  const n = v => Number.isSafeInteger(v) && v > 0 ? v : 0
  const parts = []
  if (n(m.bytes)) parts.push(`${fmtDec(m.bytes)} from them since the bridge started`)
  if (n(m.attached)) parts.push(`${plural(n(m.attached), 'torrent')} they can give now`)
  if (n(m.failed)) parts.push(`${plural(n(m.failed), 'request')} not answered`)
  return parts.join(' · ')
}

/**
 * How the maintained tracker list stands (GET /bridge `trackerList`, 0.8.0: numbers only), in words; '' when
 * the bridge does not say (an older bridge, or a temporary run). `onList` is how many fetched trackers are on the
 * bridge's public list now, not how many torrents use; `age` counts from the last good answer (200 or 304).
 */
export function trackerListNote (info) {
  const t = info?.trackerList
  if (!t || typeof t !== 'object') return ''
  if (!t.on) return 'off'
  if (!Number.isInteger(t.age) || t.age < 0) return 'not checked yet'
  const when = t.age < 60 ? 'just now' : `${fmtUptime(t.age).replace(/ \d+ (h|min)$/, '')} ago`
  const n = Number.isInteger(t.onList) && t.onList > 0 ? t.onList : 0
  const per = Number.isInteger(t.perTorrent) && t.perTorrent > 0 ? t.perTorrent : 8
  return `checked ${when} · ${n ? `${n} on the list, up to ${per} a torrent` : 'none on the list yet (each waits 20 h)'}`
}

/**
 * How stream health stands (GET /bridge `health`: numbers and booleans only), in words: how many of the usable
 * public trackers answer scrapes, and the fastest this connection has fetched. '' when off or not said.
 */
export function healthNote (info) {
  const t = info?.health
  if (!t || typeof t !== 'object' || !t.on) return ''
  const n = x => Number.isInteger(x) && x >= 0 ? x : 0
  const usable = n(t.trackers?.usable); const answering = Math.min(n(t.trackers?.answering), usable)
  const out = [usable ? `${answering} of ${plural(usable, 'tracker')} answering` : 'no usable tracker yet']
  if (Number.isFinite(t.peak) && t.peak > 0) out.push(`fetched at up to ${fmtRate(t.peak)} on this connection`)
  return out.join(' · ')
}

/**
 * How incoming connections stand in this run (GET /bridge `incoming`, 0.8.0: numbers and booleans only), in
 * words; '' when they are off or the bridge does not say (an older bridge). `listening` means the port is
 * bound, not that it can be reached from outside: only a peer that connected in shows that.
 */
export function incomingNote (info) {
  const t = info?.incoming
  if (!t || typeof t !== 'object' || !t.on) return ''
  const saved = info.running?.peerPort
  const port = Number.isInteger(t.port) ? t.port : Number.isInteger(saved) ? saved : DEFAULT_PEER_PORT
  if (!t.listening) return `could not listen on port ${port}; outbound only until the bridge restarts`
  const n = Number.isInteger(t.peers) && t.peers > 0 ? t.peers : 0
  if (n) return `listening on port ${port} · ${plural(n, 'peer')} connected in`
  if (t.reached === true) return `listening on port ${port} · none connected in now`
  return `listening on port ${port} · no peer has connected in yet; the port may not be reachable`
}

/**
 * How the meeting point stands (GET /bridge `meet`, 0.10: numbers, booleans and a fixed word), in words; '' when it
 * is off or the bridge does not say (an older bridge).
 */
export function meetNote (info) {
  const m = info?.meet
  if (!m || typeof m !== 'object' || m.on !== true) return ''
  if (m.waiting === 'port') return 'another program uses its port; the bridge keeps trying'
  if (m.waiting === 'network') return 'waiting until this computer is on a network'
  if (!Number.isInteger(m.port)) return 'starting'
  const heard = Number.isInteger(m.heard) && m.heard >= 0 ? `a device last asked ${m.heard < 60 ? 'just now' : fmtUptime(m.heard) + ' ago'}` : 'no other device has asked yet'
  return `answering on UDP port ${m.port} · ${heard}`
}

const isDoor = d => d !== null && typeof d === 'object' && !Array.isArray(d) && typeof d.on === 'boolean'
/** `door` of GET /bridge, or null: an older bridge does not have it, and some never open one. */
export const doorOf = info => isDoor(info?.door) ? info.door : null
export const DOOR_LABEL = 'browsers on this computer'
export const CLOSE_OUT = 'new pairing, and close this computer’s browsers out too'
/**
 * The control for browsers that connect by themselves (GET /bridge `door`, 0.10.2), or null where there is none: an older
 * bridge, or one that never opens a door. now: Unix seconds. -> { on, help, lines, again: a "try again", out: CLOSE_OUT stands under it }
 */
export function doorModel (info, now) {
  const d = doorOf(info)
  if (!d) return null
  const lines = []
  const last = Array.isArray(d.last) ? d.last.filter(Number.isSafeInteger) : []
  const again = d.on && !d.open && d.why === 'ports'
  if (d.unreadable === 'settings.json') lines.push('The bridge could not read its settings, so none gets in until it starts again.')
  else if (d.unreadable) lines.push('The bridge could not use the file this choice is kept in, so it is off until you turn it on again.')
  if (!d.on) lines.push('Browsers that are already connected stay connected.')
  else if (d.why === 'untold') lines.push('It starts once a page here has shown you the notice about it.')
  if (again) lines.push('None of its three ports is free, so none gets in now.')
  if (d.on && Array.isArray(d.inUse)) for (const p of d.inUse) if (Number.isInteger(p)) lines.push(`Port ${p} was in use by another program. That can be the Mote bridge of another user of this computer.`)
  if (last.length) {
    const s = Math.max(0, now - Math.max(...last))
    lines.push(`browsers connected by themselves: ${last.length >= 8 ? '8 or more' : last.length}, last ${s < 60 ? 'just now' : fmtUptime(s) + ' ago'}`)
  }
  return { on: d.on, help: 'Every browser of your user account here connects at mote.watch without the link; one that was never paired, after one press.', lines, again, out: !d.on }
}

/**
 * The dialog for a new pairing. here: this page can ask the door (door.js mayAsk).
 * -> { lines, out: the second choice is offered, back: this page connects again by itself, after: the message when it is done }
 */
export function pairingPlan (info, here) {
  const d = doorOf(info)
  const why = 'Use this if the bridge’s link reached someone it should not have.'
  const link = 'The bridge restarts and opens its new pairing link on its own computer.'
  const after = 'The bridge has a new pairing link. Open it from the bridge’s computer to pair this page again.'
  if (!d) return { lines: ['Every page paired with this bridge, this one included, loses it. ' + why, link], out: false, back: false, after }
  const back = d.open === true && here
  return {
    lines: [
      'Every page paired with this bridge loses it. Sharing links, paired Motes and remotes stay: remove those under devices. ' + why,
      d.open !== true ? link : back ? 'This page connects again by itself; other browsers on this computer ask once before they do.' : 'Browsers on this computer ask once before they connect again. For this page, start the bridge again on its computer: it opens the link.',
      `With “${CLOSE_OUT}” none connects by itself any more. The new link opens in your default browser.`
    ],
    out: true,
    back,
    after: d.open === true ? 'The bridge has a new pairing. Start the bridge again on its computer: it opens the link.' : after
  }
}
/** What to say when a new pairing failed. doorShut: the answer said that the door is off all the same. */
export const pairingFailed = (words, doorShut) => doorShut ? words + ' The pairing is the old one, but browsers on this computer no longer connect by themselves.' : words

// A saved value as the text box shows it ('' = the default / no limit).
function toInput (kind, v) {
  if (kind === 'toggle') return !!v
  if (v == null) return ''
  // exact, so saving the field unchanged saves the same number
  if (kind === 'size') return String(v / GB)
  if (kind === 'rate') return String(v / MB)
  return String(v)
}

/**
 * What the user typed (or ticked) -> { value } to send, or { error } in words. '' means the default.
 */
export function parseField (key, raw) {
  const f = FIELDS[key]
  if (!f) return { error: 'unknown setting' }
  if (f.kind === 'toggle') return typeof raw === 'boolean' ? { value: raw } : { error: 'on or off' }
  const s = String(raw ?? '').trim().replace(',', '.')
  if (s === '') return { value: null }
  if (!/^\d+(\.\d+)?$/.test(s)) return { error: 'a number, or leave it empty' }
  const scale = f.kind === 'size' ? GB : f.kind === 'rate' ? MB : 1
  const n = Math.round(Number(s) * scale)
  if (f.kind === 'count' && !/^\d+$/.test(s)) return { error: 'a whole number' }
  const { min, max } = LIMITS[key]
  const words = f.kind === 'size' ? sizeWords : f.kind === 'rate' ? rateWords : String
  if (n < min) return { error: `at least ${words(min)}` }
  if (n > max) return { error: `at most ${words(max)}` }
  return { value: n }
}

/** Why there is no settings form, in words; null when there is one. */
export function noSettings (info) {
  if (info?.settings) return null
  if (info?.heldBy) return `Another bridge (process ${info.heldBy}) is using the library folders, so this one runs without them: it keeps no settings, and what it fetches is deleted when it stops. Close the other bridge, then restart this one.`
  return info?.persistent === false
    ? 'This bridge keeps no settings: it was started with --no-cache, or another bridge was using its folders. Close any other bridge, then restart this one.'
    : 'This bridge keeps no settings: its settings file could not be read or moved aside (see its console).'
}

/**
 * The restart dialog: what changes, and a plain warning when the bridge will open to the network, or
 * when this device (remote: it reaches the bridge over the network) will lose it.
 */
export function restartPlan (info, { remote = false } = {}) {
  const pending = (info.pending || []).map(k => FIELDS[k]?.label || k)
  const lanChange = (info.pending || []).includes('lan')
  const lanOn = lanChange && !!info.settings?.lan
  const cutOff = remote && lanChange && !lanOn
  const lanWarning = lanOn
    ? 'LAN mode will be on: any device on this network that has the bridge’s link can use it.'
    : cutOff ? 'LAN mode will be off, so this device loses the bridge. Use Mote on the bridge’s own computer to turn it on again.' : null
  // incoming turned on, or its port moved while on: the computer opens a port to the internet
  const incomingChange = (info.pending || []).some(k => k === 'incoming' || k === 'peerPort')
  const port = Number.isInteger(info.settings?.peerPort) ? info.settings.peerPort : DEFAULT_PEER_PORT
  const incomingWarning = incomingChange && info.settings?.incoming === true
    ? `Incoming connections will be on: this computer will accept connections from the internet on port ${port}.`
    : null
  return {
    changes: pending.length ? `It starts again with: ${pending.join(', ')}.` : 'Nothing waits for a restart; it starts again as it is.',
    warning: [lanWarning, incomingWarning].filter(Boolean).join(' ') || null,
    effect: cutOff ? 'The bridge keeps running on its own computer.' : 'Playback pauses for a few seconds. This page stays paired.',
    cutOff
  }
}

// An empty peer limit: what the bridge says it runs with (0.8.0: 250 held to its open files),
// else 250 from 0.8.0, else plain default (an older bridge leaves it to librqbit's 128).
function peersEmpty (info) {
  const n = info.running?.peerLimitInEffect
  if (Number.isInteger(n) && n > 0) return `default (${n})`
  return newerRelease(info.version, 'bridge-v0.8.0') ? 'default' : 'default (250)'
}

/** A release tag of the bridge ('bridge-v0.5.0') newer than this version ('0.4.0')? */
export function newerRelease (version, tag) {
  const m = /^bridge-v(\d+)\.(\d+)\.(\d+)$/.exec(tag || '')
  const v = /^(\d+)\.(\d+)\.(\d+)/.exec(version || '')
  if (!m || !v) return false
  for (let i = 1; i <= 3; i++) if (+m[i] !== +v[i]) return +m[i] > +v[i]
  return false
}

/** Is this the bridge inside the Android app? The app starts, stops and updates it. */
export const ownedByApp = info => info?.install?.state === 'embedded'

/** Where this bridge runs from (GET /bridge `install`; display only). null from a bridge before 0.6. */
export function installLine (info) {
  const i = info?.install
  if (!i) return null
  if (i.state === 'installed') return `installed · ${i.path}`
  if (i.state === 'embedded') return 'part of the Mote app'
  if (i.state === 'dev') return 'development build'
  if (i.state === 'unsupported') return `runs from ${i.path} · this system has no install`
  return `not installed · runs from ${i.path}`
}

const WHY = {
  'not installed': 'This bridge is not installed, so it cannot update itself. Start it once without flags.',
  'development build': 'A development build does not update itself.',
  'unsupported system': 'On this system the bridge does not update itself. Get the new one from the release page.',
  'no release key': 'This build has no release key, so it cannot update itself.',
  'no data directory': 'Another bridge is using the library folders, so this one cannot update itself.'
}
const FAIL = {
  network: 'Could not reach GitHub.',
  signature: 'Not signed by Mote. Nothing was changed.',
  replace: 'Could not replace the program. Nothing was changed.',
  system: 'There is no build for this system in the release. Nothing was changed.'
}
const mbOf = (n, t) => `${(n / MB).toFixed(1)} of ${(t / MB).toFixed(1)} MB`

/**
 * The update row: what it says, and which button it offers.
 * mem: what this page remembers ({ to } once it saw an update restart the bridge); latest: the
 * release check ({ tag, newer }) or null.
 * -> null for a bridge before 0.6, else { text, action: null | 'update' | 'now', label, busy, why }
 */
export function updateModel (info, { mem = null, latest = null } = {}) {
  const u = info?.update
  if (ownedByApp(info)) return { text: 'Updates come with the Mote app.', action: null, label: null, busy: false, why: 'app' }
  if (!u) return null
  if (!u.can) return { text: WHY[u.why] || u.why || '', action: null, label: null, busy: false, why: u.why }
  const v = u.found
  const out = (text, action = null, label = null, busy = false) => ({ text, action, label, busy, why: null })
  switch (u.phase) {
    case 'checking': return out('checking…', null, null, true)
    case 'downloading': return out(`downloading ${v}${u.total ? ' · ' + mbOf(u.received, u.total) : ''}`, null, null, true)
    case 'verifying': return out('checking the signature…', null, null, true)
    case 'ready': return out('ready · restarts when playback stops', 'now', 'update now')
    case 'restarting': return out('restarting…', null, null, true)
    case 'failed': return out(FAIL[u.error] || 'The update failed. Nothing was changed.', 'update', 'try again')
  }
  if (mem?.to && mem.to === info.version) return out(`updated to ${info.version}`, 'update', 'check for updates')
  if (u.result === 'latest') return out(`${info.version} is the latest`, 'update', 'check for updates')
  const tag = latest?.newer ? latest.tag.replace('bridge-v', '') : null
  return tag ? out(`bridge ${tag} is out`, 'update', `update to ${tag}`) : out('', 'update', 'check for updates')
}

/**
 * What a press of an "update the bridge" button does, away from the bridge's own page. info: read just now.
 * app: the page is inside the Android app. -> 'ask' (the update dialog) or 'row' (the bridge tab, at its updates).
 */
export const updatePress = (info, { app = false } = {}) => !app && updateModel(info)?.action === 'update' ? 'ask' : 'row'

/** The update dialog. */
export const updateConfirm = () => ({ title: 'update the bridge?', body: 'Playback pauses for a few seconds. This page stays paired.' })

/** The quit dialog: whether it comes back by itself. */
export function quitPlan (info) {
  const back = info?.install?.state === 'installed' && !!info.install.autostart?.on
  const body = back ? 'It starts again at login.' : 'Start it again yourself.'
  return { title: 'quit the bridge?', body, gone: 'The bridge has quit. ' + body }
}

/** One line for the torrent page and the pill's tooltip. */
export function pillTitle (info) {
  if (!info) return 'Bridge: TCP peers, trackers and the DHT'
  const s = summary(info)
  return `Bridge ${s.version} · running ${s.uptime} · ${plural(strangers(info), 'peer')}`
}

// A bridge told to quit may answer once more on its way out: that answer does not mean it is back.
// Another process id does. gone: the pid that quit (true when it was not known), or null.
export const stillQuit = (gone, info) => !!gone && info?.pid === gone
