// The page's navigation as data: the pivot row, the sub-pivots of apps, devices and settings, the apps
// list, the device tiles and the library scope switch. Pure: app.js draws what these return.
//
// The pivot row is bounded whatever is installed or linked: Mote's six media pivots, then one `apps`
// pivot (only while some plugin adds a tab) and one `devices` pivot. Plugin tabs and linked libraries
// live inside those two, never beside them.

import { PIVOTS, href, DEVICE_TABS } from './routes.js'
import { STATE_DOT, PIVOT_OFF, stateWords, shortName } from './remotes.js'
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

const DEVICE_LABEL = { libraries: 'libraries', nearby: 'nearby', sharing: 'sharing' }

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
    if (!bridge) return null
    const at = v === 'on' ? 'libraries' : route.tab
    return {
      id: 'devices',
      label: NAV_TEXT.subnav.devices,
      links: DEVICE_TABS.filter(t => t !== 'nearby' || nearbyKnown).map(t => ({ label: DEVICE_LABEL[t], href: href.devices(t), on: at === t }))
    }
  }
  if (v === 'plugins' || v === 'bridge') {
    return {
      id: 'settings',
      label: NAV_TEXT.subnav.settings,
      links: [
        { label: 'plugins', href: href.plugins(), on: v === 'plugins' },
        { label: 'bridge', href: href.bridge(), on: v === 'bridge' }
      ]
    }
  }
  return null
}

/**
 * Library sources from what the page knows about other bridges, in the shape the library filter uses:
 * everywhere and this device first, then each linked bridge. remotes: GET /remotes. status: Map id -> state.
 * -> [{ id, name, short, state, count, active }]
 */
export function sourcesFromRemotes (remotes = [], status = new Map(), { listings = new Map(), localCount = 0, filter = ALL } = {}) {
  const rows = remotes.map(x => ({
    id: x.id,
    name: x.name,
    short: shortName(x.name),
    state: status.get(x.id) || 'asking',
    count: listings.get(x.id)?.torrents?.length || 0
  }))
  const ids = new Set([ALL, HERE, ...rows.map(r => r.id)])
  const on = ids.has(filter) ? filter : ALL
  // no count for everywhere: what the merged collection holds (duplicates counted once) is the library filter's to say
  return [
    { id: ALL, name: NAV_TEXT.everywhere, short: NAV_TEXT.everywhere, state: 'online', count: null },
    { id: HERE, name: NAV_TEXT.here, short: NAV_TEXT.here, state: 'online', count: localCount },
    ...rows
  ].map(s => ({ ...s, active: s.id === on }))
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

/** What is said (politely) after the scope changes. */
export function scopeSaid (sources = [], filter) {
  const on = filterOf(sources, filter)
  if (on === ALL) return 'Showing everything'
  return `Showing only ${nameOf(sources.find(s => s.id === on))}`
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
    const ip = String(x?.addr || '').split(':')[0]
    let line
    if (online) line = [plural(s.count || 0, 'torrent'), bytes ? fmtBytes(bytes) : ''].filter(Boolean).join(' · ')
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
