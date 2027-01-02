// The page's navigation as data: the pivot row, the sub-pivots of apps, devices and settings, the apps
// list, the device tiles and the library scope switch. Pure: app.js draws what these return.
//
// The pivot row is bounded whatever is installed or linked: Mote's six media pivots, then one `apps`
// pivot (only while some plugin adds a tab) and one `devices` pivot. Plugin tabs and linked libraries
// live inside those two, never beside them.

import { PIVOTS, href, DEVICE_TABS } from './routes.js'
import { STATE_DOT, PIVOT_OFF, stateWords, shortName, remoteAddr } from './remotes.js'
import { plural, fmtBytes } from './format.js'

export const ALL = 'all'
export const HERE = 'here'
export const PIVOT_MAX = 8

export const NAV_TEXT = {
  everywhere: 'everywhere',
  here: 'this device',
  apps: 'apps',
  devices: 'devices',
  settings: 'settings',
  showOnly: 'show only this library',
  showAll: 'show everything',
  showingOnly: 'showing only',
  link: 'link a library',
  noApps: 'No plugin adds a tab right now. Plugins that do appear here.',
  scopeMenu: 'Libraries shown',
  subnav: { apps: 'Apps', devices: 'Devices', settings: 'Settings' }
}

/**
 * The pivots, in order. tabs: plugin tabs (any number). -> [{ id, label, href, group }], never more than PIVOT_MAX.
 * With exactly one tab, apps leads straight to it: no landing page in between and no extra history entry.
 */
export function pivotRow ({ tabs = [] } = {}) {
  const row = PIVOTS.map(([id, label, link]) => ({ id, label, href: link, group: 'media' }))
  if (tabs.length) row.push({ id: 'apps', label: NAV_TEXT.apps, href: appsLanding(tabs) || href.apps(), group: 'more' })
  row.push({ id: 'devices', label: NAV_TEXT.devices, href: href.devices(), group: 'more' })
  return row
}

/** Plugin tabs grouped by plugin, in the order plugins and their tabs came. -> [{ pid, name, tabs: [{ id, label, href }] }] */
export function appsModel (tabs = []) {
  const by = new Map()
  for (const t of tabs) {
    if (!by.has(t.pid)) by.set(t.pid, { pid: t.pid, name: t.name, tabs: [] })
    by.get(t.pid).tabs.push({ id: t.id, label: t.label, href: href.plugin(t.pid, t.id) })
  }
  return [...by.values()]
}

/** #/apps with exactly one tab opens that tab instead: its address, or null. */
export function appsLanding (tabs = []) { return tabs.length === 1 ? href.plugin(tabs[0].pid, tabs[0].id) : null }

const DEVICE_LABEL = { libraries: 'libraries', nearby: 'nearby', sharing: 'sharing', remotes: 'remotes' }
// Without the bridge: this browser's library and its remotes (a remote needs no bridge).
const NO_BRIDGE_TABS = ['libraries', 'remotes']

// Settings: how this Mote behaves. Each is a view of its own (routes.js) and says so itself without a bridge.
export const SETTINGS_TABS = ['mote', 'plugins', 'playback', 'reading', 'bridge', 'network', 'backup']

/**
 * The sub-pivots under apps, devices and settings. route: parseRoute(). tabs: plugin tabs. bridge: the page
 * runs through a bridge. nearbyKnown: that bridge can look for others nearby.
 * -> { id, label, links: [{ label, href, on, title }] } or null (media views draw their own).
 */
export function subnavFor (route, { tabs = [], bridge = false, nearbyKnown = false } = {}) {
  const v = route?.view
  if (v === 'apps' || v === 'plugin') {
    if (!tabs.length) return null
    return {
      id: 'apps',
      label: NAV_TEXT.subnav.apps,
      links: tabs.map(t => ({ label: t.label, href: href.plugin(t.pid, t.id), on: v === 'plugin' && route.pid === t.pid && route.tab === t.id, title: `${t.label}, from ${t.name} (a plugin)` }))
    }
  }
  if (v === 'bridges' || v === 'on') {
    const at = v === 'on' ? 'libraries' : route.tab
    return {
      id: 'devices',
      label: NAV_TEXT.subnav.devices,
      links: (bridge ? DEVICE_TABS : NO_BRIDGE_TABS).filter(t => t !== 'nearby' || nearbyKnown).map(t => ({ label: DEVICE_LABEL[t], href: href.devices(t), on: at === t }))
    }
  }
  if (SETTINGS_TABS.includes(v)) {
    return {
      id: 'settings',
      label: NAV_TEXT.subnav.settings,
      links: SETTINGS_TABS.map(t => ({ label: t === 'mote' ? 'this mote' : t, href: href[t](), on: v === t }))
    }
  }
  return null
}

// the filter in force: the one asked for while that source still exists, else everywhere
const filterOf = (sources, filter) => {
  const want = filter ?? sources.find(s => s.active)?.id
  return sources.some(s => s.id === want) ? want : ALL
}
const nameOf = s => s.id === ALL ? NAV_TEXT.everywhere : s.id === HERE ? NAV_TEXT.here : s.name
const isOff = s => s.id !== ALL && s.id !== HERE && PIVOT_OFF.has(s.state)
const dotOf = s => s.id === ALL || s.id === HERE ? 'live' : STATE_DOT[s.state] ?? ''
function stateTextOf (s) {
  if (s.count == null && (s.id === ALL || s.id === HERE)) return ''
  if (s.id === ALL || s.id === HERE || s.state === 'online') return plural(s.count || 0, 'torrent')
  return stateWords(s.state).row
}

/**
 * The scope switch beside the wordmark. sources: librarySources(). filter: the chosen id (defaults to the
 * active source). Hidden until there is something to choose between (this device and one more).
 * builtin: everywhere and this device, drawn apart from the libraries, which may be named anything (even \
 */
export function scopeModel (sources = [], filter) {
  const on = filterOf(sources, filter)
  const cur = sources.find(s => s.id === on)
  return {
    hidden: sources.filter(s => s.id !== ALL).length < 2,
    filter: on,
    label: cur ? nameOf(cur) : NAV_TEXT.everywhere,
    filtered: on !== ALL,
    options: sources.map(s => ({
      id: s.id,
      name: nameOf(s),
      dot: dotOf(s),
      stateText: stateTextOf(s),
      checked: s.id === on,
      builtin: s.id === ALL || s.id === HERE,
      // a library that cannot answer and has nothing listed has nothing to show; still leavable once chosen
      disabled: isOff(s) && !s.count && s.id !== on
    }))
  }
}

// Where the scope switch means something: the collection (home, the media views, search) and the devices
// views that set it. Files, the disk, a torrent's page, apps and settings show the library alone or no
// collection at all, so the switch is not drawn there (a chosen library stays chosen).
const SCOPE_VIEWS = new Set(['home', 'movies', 'movie', 'collection', 'shows', 'show', 'music', 'artist', 'album',
  'audiobooks', 'book', 'search', 'bridges', 'on'])
/** Whether the scope switch is drawn on a route's view. */
export const scopeApplies = view => SCOPE_VIEWS.has(view)

/** What is said (politely) after the scope changes. */
export function scopeSaid (sources = [], filter) {
  const on = filterOf(sources, filter)
  if (on === ALL) return 'Showing everything'
  return `Showing only ${nameOf(sources.find(s => s.id === on))}`
}

/**
 * How a change of scope is told, on the view shown after it. Where the switch is drawn its label already says
 * it (and the device tiles say "showing only"), so the words go to screen readers alone: a toast there only
 * covers what is under it (the next tile's "show only this library" on a phone). Elsewhere it is a toast.
 * -> { text, toast }
 */
export function scopeNotice (sources = [], filter, view) {
  return { text: scopeSaid(sources, filter), toast: !scopeApplies(view) }
}

/**
 * What an item's page (a film, show, collection, artist, album or book) says when the item is not among what is
 * shown. With a library chosen in the scope switch it may only be hidden by that choice, so the page names the
 * library and offers to show everything (and stays on the item). -> { text, action: { k, label, filter } | null }
 */
export function missingModel (sources = [], filter) {
  const on = filterOf(sources, filter)
  if (on === ALL) return { text: 'Not in the library.', action: null }
  const where = on === HERE ? 'on ' + NAV_TEXT.here : 'in ' + nameOf(sources.find(s => s.id === on))
  // a library may be named "den.": one full stop, not two
  return { text: `Not ${where}` + (/[.!?…]$/.test(where) ? '' : '.'), action: { k: 'scope-all:missing', label: NAV_TEXT.showAll, filter: ALL } }
}

/**
 * The device tiles: this device first, then each linked library. sources: librarySources(). remotes: GET
 * /remotes (address, via). listings: Map id -> checked list (sizes). here: { bytes, bridge }.
 * -> [{ id, name, short, glyph, dot, stateText, line, href, self, off, filtered, actions: [{ k, label, filter }] }]
 */
export function placeRows ({ sources = [], filter, remotes = [], listings = new Map(), here = {} } = {}) {
  const on = filterOf(sources, filter)
  const choosable = sources.filter(s => s.id !== ALL).length >= 2
  const rows = []
  for (const s of sources) {
    if (s.id === ALL) continue
    const self = s.id === HERE
    const x = remotes.find(r => r.id === s.id)
    const filtered = on === s.id
    const online = self || s.state === 'online'
    const bytes = self ? here.bytes || 0 : (listings.get(s.id)?.entries || []).reduce((n, e) => n + (e.size || 0), 0)
    // where it is: the address its list last came from, with its kind ("Tailscale", "this network"), while it
    // answers; else the stored address (remotes.js remoteAddr, bridge 0.7.2)
    const at = self ? null : remoteAddr(s.state === 'online' ? x : { addr: x?.addr })
    const ip = at?.ip ? (at.label ? `${at.ip} (${at.label})` : at.ip) : ''
    let line
    if (online) line = [plural(s.count || 0, 'torrent'), bytes ? fmtBytes(bytes) : '', ip].filter(Boolean).join(' · ')
    else line = ip
    const actions = []
    if (filtered) actions.push({ k: 'scope-all:' + s.id, label: NAV_TEXT.showAll, filter: ALL })
    else if (choosable && (self || (online && s.count > 0))) actions.push({ k: 'scope:' + s.id, label: NAV_TEXT.showOnly, filter: s.id })
    rows.push({
      id: s.id,
      name: self ? NAV_TEXT.here : s.name,
      short: self ? NAV_TEXT.here : s.short || shortName(s.name),
      glyph: 'device',
      dot: self ? (here.bridge ? 'live' : '') : dotOf(s),
      stateText: self ? (here.bridge ? 'connected' : 'this browser') : s.state === 'online' ? 'online' : stateWords(s.state, { via: x?.via }).row,
      line,
      href: self ? (here.bridge ? href.disk() : href.list('files')) : href.on(s.id),
      self,
      off: !self && isOff(s),
      filtered,
      actions
    })
  }
  return rows
}

/**
 * Arrow keys in a row of links (Left/Right, or Up/Down in a menu), Home and End. i: the focused one, n: how
 * many. -> the index to focus, or null when the key is not one of these.
 */
export function rovingIndex (key, i, n, { vertical = false } = {}) {
  if (!n) return null
  const prev = vertical ? 'ArrowUp' : 'ArrowLeft'
  const next = vertical ? 'ArrowDown' : 'ArrowRight'
  if (key === 'Home') return 0
  if (key === 'End') return n - 1
  if (key === prev) return i <= 0 ? n - 1 : i - 1
  if (key === next) return i < 0 || i >= n - 1 ? 0 : i + 1
  return null
}
