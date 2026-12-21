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
  peerLimit: { min: 5, max: 500 }
}
export const DEFAULT_CACHE = 20 * GB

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
      { label: 'peers', value: String(t.peers || 0) },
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

// The groups and fields of the settings form, in order. help: one line under the field.
const GROUPS = [
  { id: 'storage', label: 'storage', fields: ['cacheLimit'] },
  { id: 'speed', label: 'speed', fields: ['downLimit', 'upLimit'] },
  { id: 'network', label: 'network', fields: ['dht', 'localDiscovery', 'upload', 'peerLimit', 'lan'] },
  { id: 'plugins', label: 'plugins', fields: ['fetch', 'discover'] }
]
const FIELDS = {
  cacheLimit: { label: 'cache limit', kind: 'size', unit: 'GB', empty: 'default (20 GB)', help: 'Least recently played data is deleted beyond this. Kept files never count.' },
  downLimit: { label: 'download', kind: 'rate', unit: 'MB/s', empty: 'no limit', help: '' },
  upLimit: { label: 'upload', kind: 'rate', unit: 'MB/s', empty: 'no limit', help: 'Peers send faster to those who send back.' },
  dht: { label: 'dht', kind: 'toggle', help: 'Finds peers without trackers. Most torrents need it.' },
  localDiscovery: { label: 'local peer discovery', kind: 'toggle', help: 'Announces your torrents on this network, so nearby peers can find them.' },
  upload: { label: 'send to peers', kind: 'toggle', help: 'Off: fetch only. Some peers then send slower.' },
  peerLimit: { label: 'peers per torrent', kind: 'count', unit: '', empty: 'default', help: '' },
  lan: { label: 'lan mode', kind: 'toggle', help: 'Lets phones and other devices on this network use the bridge with its link. Anyone on the network who has the link can drive it.' },
  fetch: { label: 'plugin requests', kind: 'toggle', help: 'Plugins may reach the sites they declared through the bridge (needed for most search plugins).' },
  discover: { label: 'find devices', kind: 'toggle', help: 'Plugins may look for TVs and speakers on this network.' }
}

/**
 * The form: groups of fields with their saved value, what runs now, and why one cannot change.
 * null when this bridge keeps no settings (--no-cache, or an older bridge).
 */
export function settingsModel (info) {
  if (!info?.settings) return null
  const atStart = new Set(info.atStart || [])
  const locked = new Set(info.locked || [])
  const pending = new Set(info.pending || [])
  return GROUPS.map(g => ({
    id: g.id,
    label: g.label,
    fields: g.fields.map(key => {
      const f = FIELDS[key]
      const value = info.settings[key]
      return {
        key,
        ...f,
        value,
        input: toInput(f.kind, value),
        running: info.running?.[key],
        restart: atStart.has(key),
        pending: pending.has(key),
        locked: locked.has(key),
        note: locked.has(key) ? `set by ${key === 'lan' ? '--lan' : '--cache-limit'} when the bridge was started` : pending.has(key) ? 'applies when the bridge restarts' : atStart.has(key) ? 'applies at restart' : ''
      }
    })
  }))
}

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
  return {
    changes: pending.length ? `It starts again with: ${pending.join(', ')}.` : 'Nothing waits for a restart; it starts again as it is.',
    warning: lanOn
      ? 'LAN mode will be on: any device on this network that has the bridge’s link can use it.'
      : cutOff ? 'LAN mode will be off, so this device loses the bridge. Use Mote on the bridge’s own computer to turn it on again.' : null,
    effect: cutOff ? 'The bridge keeps running on its own computer.' : 'Playback pauses for a few seconds. This page stays paired.',
    cutOff
  }
}

/** A release tag of the bridge ('bridge-v0.5.0') newer than this version ('0.4.0')? */
export function newerRelease (version, tag) {
  const m = /^bridge-v(\d+)\.(\d+)\.(\d+)$/.exec(tag || '')
  const v = /^(\d+)\.(\d+)\.(\d+)/.exec(version || '')
  if (!m || !v) return false
  for (let i = 1; i <= 3; i++) if (+m[i] !== +v[i]) return +m[i] > +v[i]
  return false
}

/** One line for the torrent page and the pill's tooltip. */
export function pillTitle (info) {
  if (!info) return 'Bridge: TCP, uTP and DHT peers'
  const s = summary(info)
  return `Bridge ${s.version} · running ${s.uptime} · ${plural(info.traffic?.peers || 0, 'peer')}`
}
