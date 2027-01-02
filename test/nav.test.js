import { describe, it, expect } from 'vitest'
import { pivotRow, appsModel, appsLanding, subnavFor, SETTINGS_TABS, scopeModel, scopeApplies, scopeSaid, scopeNotice, missingModel, placeRows, rovingIndex, ALL, HERE, PIVOT_MAX, NAV_TEXT } from '../js/nav.js'
import { parseRoute, pivotOf } from '../js/routes.js'
import { validateManifest, newNameProblems } from '../js/plugin-manifest.js'
import { sourceList } from '../js/sources.js'

const tab = (pid, id, label = id, name = pid.split('.').pop()) => ({ pid, id, label, name })
const TABS = [tab('org.example.radio', 'stations', 'stations', 'Radio'), tab('org.example.archive', 'films', 'films', 'Archive'), tab('org.example.radio', 'podcasts', 'podcasts', 'Radio')]
const REMOTES = [
  { id: 'a1b2c3d4', name: 'living room', addr: '192.168.1.20:6683', via: 'link' },
  { id: 'b2c3d4e5', name: 'a very long name for the office pc', addr: '100.101.102.103:6683', via: 'link' },
  { id: 'c3d4e5f6', name: 'nas', addr: '192.168.1.30:6683', via: 'nearby' }
]
const listing = (n, size = 1000, at = 0) => ({ torrents: Array.from({ length: n }, (_, i) => ({ h: String(at + i) })), entries: Array.from({ length: n }, (_, i) => ({ h: String(at + i), size })) })
// the library filter's choices as the page has them: sources.js sourceList (has(h): this device holds it)
const sourcesOf = (remotes = [], status = new Map(), { listings = new Map(), localCount = 0, filter, has } = {}) => sourceList({ remotes, listings, status, filter, localCount, has })

describe('pivotRow: a bounded row', () => {
  it('is the six media pivots and devices without plugin tabs', () => {
    const row = pivotRow()
    expect(row.map(p => p.id)).toEqual(['home', 'movies', 'shows', 'music', 'audiobooks', 'files', 'devices'])
    expect(row.at(-1)).toEqual({ id: 'devices', label: 'devices', href: '#/devices', group: 'more' })
    expect(row[0]).toEqual({ id: 'home', label: 'home', href: '#/', group: 'media' })
  })
  it('adds one apps pivot, however many tabs plugins add', () => {
    for (const n of [1, 2, 5, 50]) {
      const tabs = Array.from({ length: n }, (_, i) => tab('org.example.p' + i, 't' + i))
      const row = pivotRow({ tabs })
      expect(row.length).toBeLessThanOrEqual(PIVOT_MAX)
      expect(row.map(p => p.id).slice(-2)).toEqual(['apps', 'devices'])
      expect(row.find(p => p.id === 'apps').href).toBe(n === 1 ? '#/x/org.example.p0/t0' : '#/apps')
    }
  })
  it('apps leads straight to the only tab, and to the list of two or more', () => {
    expect(pivotRow({ tabs: [TABS[1]] }).find(p => p.id === 'apps').href).toBe('#/x/org.example.archive/films')
    expect(pivotRow({ tabs: TABS }).find(p => p.id === 'apps').href).toBe('#/apps')
  })
  it('a library named like a built-in choice is still told apart from it', () => {
    const s = [{ id: ALL }, { id: HERE, count: 1 }, { id: 'a1b2c3d4', name: 'everywhere', state: 'online', count: 1 }, { id: 'b2c3d4e5', name: 'this device', state: 'online', count: 2 }]
    const o = scopeModel(s).options
    expect(o.map(x => [x.name, x.builtin])).toEqual([['everywhere', true], ['this device', true], ['everywhere', false], ['this device', false]])
    expect(scopeModel(s, 'a1b2c3d4')).toMatchObject({ filtered: true, label: 'everywhere' })
    expect(o[0].stateText).toBe('')
  })
  it('every pivot is the one its own link underlines', () => {
    for (const p of pivotRow({ tabs: [TABS[0]] })) expect(pivotOf(parseRoute(p.href))).toBe(p.id)
    for (const p of pivotRow({ tabs: TABS })) expect(pivotOf(parseRoute(p.href))).toBe(p.id)
  })
})

describe('apps', () => {
  it('groups tabs by plugin, in the order they came', () => {
    expect(appsModel(TABS)).toEqual([
      { pid: 'org.example.radio', name: 'Radio', tabs: [{ id: 'stations', label: 'stations', href: '#/x/org.example.radio/stations' }, { id: 'podcasts', label: 'podcasts', href: '#/x/org.example.radio/podcasts' }] },
      { pid: 'org.example.archive', name: 'Archive', tabs: [{ id: 'films', label: 'films', href: '#/x/org.example.archive/films' }] }
    ])
    expect(appsModel()).toEqual([])
  })
  it('opens the only tab straight away, and lists two or more', () => {
    expect(appsLanding([TABS[1]])).toBe('#/x/org.example.archive/films')
    expect(appsLanding(TABS)).toBeNull()
    expect(appsLanding([])).toBeNull()
    expect(appsLanding()).toBeNull()
  })
})

describe('subnavFor', () => {
  it('apps: one link per tab, the open one current, each attributed', () => {
    const s = subnavFor(parseRoute('#/x/org.example.radio/podcasts/some/path'), { tabs: TABS })
    expect(s.id).toBe('apps')
    expect(s.links.map(l => [l.label, l.on])).toEqual([['stations', false], ['films', false], ['podcasts', true]])
    expect(s.links[2]).toMatchObject({ href: '#/x/org.example.radio/podcasts', title: 'podcasts, from Radio (a plugin)' })
    expect(subnavFor(parseRoute('#/apps'), { tabs: TABS }).links.every(l => !l.on)).toBe(true)
  })
  it('apps with no tabs: none', () => {
    expect(subnavFor(parseRoute('#/apps'), { tabs: [] })).toBeNull()
    expect(subnavFor(parseRoute('#/x/org.a.b/t'))).toBeNull()
  })
  it('devices: libraries, nearby (when the bridge knows it), sharing, remotes', () => {
    const s = subnavFor(parseRoute('#/devices/sharing'), { bridge: true, nearbyKnown: true })
    expect(s.links.map(l => [l.label, l.href, l.on])).toEqual([['libraries', '#/devices', false], ['nearby', '#/devices/nearby', false], ['sharing', '#/devices/sharing', true], ['remotes', '#/devices/remotes', false]])
    expect(subnavFor(parseRoute('#/devices'), { bridge: true }).links.map(l => [l.label, l.on])).toEqual([['libraries', true], ['sharing', false], ['remotes', false]])
    // one library's page belongs to libraries
    expect(subnavFor(parseRoute('#/devices/a1b2c3d4'), { bridge: true }).links[0].on).toBe(true)
  })
  it('devices without a bridge: this library and remotes (a remote needs no bridge)', () => {
    expect(subnavFor(parseRoute('#/devices/remotes'), { bridge: false, nearbyKnown: true }).links.map(l => [l.label, l.on])).toEqual([['libraries', false], ['remotes', true]])
  })
  it('settings: this mote, plugins, playback, reading, bridge, network, backup, with or without a bridge', () => {
    expect(subnavFor(parseRoute('#/settings')).links.map(l => [l.label, l.href, l.on])).toEqual([['this mote', '#/settings/mote', false], ['plugins', '#/settings/plugins', true], ['playback', '#/settings/playback', false], ['reading', '#/settings/reading', false], ['bridge', '#/settings/bridge', false], ['network', '#/settings/network', false], ['backup', '#/settings/backup', false]])
    for (const bridge of [true, false]) {
      SETTINGS_TABS.forEach((t, i) => expect(subnavFor(parseRoute('#/settings/' + t), { bridge }).links.map(l => l.on), t).toEqual([0, 1, 2, 3, 4, 5, 6].map(n => n === i)))
    }
    expect(subnavFor(parseRoute('#/backup')).links[6].on).toBe(true)
    expect(subnavFor(parseRoute('#/plugins')).id).toBe('settings')
  })
  it('media views draw their own', () => {
    for (const h of ['#/', '#/movies', '#/search?q=x', '#/files', '#/t/' + 'a'.repeat(40)]) expect(subnavFor(parseRoute(h), { tabs: TABS, bridge: true }), h).toBeNull()
    expect(subnavFor(undefined)).toBeNull()
  })
})

describe('scopeModel over the library filter (sources.js sourceList)', () => {
  const status = new Map([['a1b2c3d4', 'online'], ['b2c3d4e5', 'online']])
  // two libraries listing 3 torrents each, 2 of them the same; this device holds 10, one of which desk lists too
  const listings = new Map([['a1b2c3d4', listing(3, 1000, 0)], ['b2c3d4e5', listing(3, 1000, 1)]])
  const s = sourcesOf(REMOTES.slice(0, 2), status, { listings, localCount: 10, has: h => h === '0' })
  it('everywhere counts each torrent once: this device\'s, then those only a library has', () => {
    expect(s.map(x => x.id)).toEqual([ALL, HERE, 'a1b2c3d4', 'b2c3d4e5'])
    // 10 here + hashes 1, 2, 3 only elsewhere (0 is here too, 1 and 2 are on both libraries)
    expect(s[0].count).toBe(13)
    const m = scopeModel(s)
    expect(m.options.map(o => [o.name, o.stateText])).toEqual([['everywhere', '13 torrents'], ['this device', '10 torrents'], ['living room', '3 torrents'], ['a very long name for the office pc', '3 torrents']])
    expect(m.label).toBe('everywhere')
  })
  it('a library whose list has not come yet counts nothing, and is not choosable while it cannot answer', () => {
    const t = sourcesOf(REMOTES, new Map([['a1b2c3d4', 'online'], ['b2c3d4e5', 'offline']]), { listings: new Map([['a1b2c3d4', listing(2)]]), localCount: 1 })
    expect(t.map(x => [x.id, x.state, x.count])).toEqual([[ALL, 'online', 3], [HERE, 'online', 1], ['a1b2c3d4', 'online', 2], ['b2c3d4e5', 'offline', 0], ['c3d4e5f6', 'asking', 0]])
    expect(scopeModel(t).options[3]).toMatchObject({ disabled: true, stateText: 'not answering' })
  })
})

describe('scopeModel: the switch beside the wordmark', () => {
  const status = new Map([['a1b2c3d4', 'online'], ['b2c3d4e5', 'revoked']])
  const listings = new Map([['a1b2c3d4', listing(2)]])
  const sources = (filter) => sourcesOf(REMOTES.slice(0, 2), status, { listings, localCount: 4, filter })
  it('is hidden with nothing to choose between', () => {
    expect(scopeModel(sourcesOf([], new Map(), { localCount: 5 })).hidden).toBe(true)
    expect(scopeModel([]).hidden).toBe(true)
    expect(scopeModel([]).label).toBe('everywhere')
    expect(scopeModel(sources()).hidden).toBe(false)
  })
  it('says everywhere, or the library chosen', () => {
    expect(scopeModel(sources())).toMatchObject({ label: 'everywhere', filter: ALL, filtered: false })
    expect(scopeModel(sources('a1b2c3d4'))).toMatchObject({ label: 'living room', filter: 'a1b2c3d4', filtered: true })
    expect(scopeModel(sources(HERE))).toMatchObject({ label: 'this device', filtered: true })
    // an explicit filter wins over the active flag
    expect(scopeModel(sources(), HERE).label).toBe('this device')
  })
  it('a filter on a library that was removed falls back to everywhere', () => {
    expect(scopeModel(sources(), 'deadbeef')).toMatchObject({ filter: ALL, label: 'everywhere', filtered: false })
  })
  it('lists every source with its state in words, never colour only', () => {
    const m = scopeModel(sources('a1b2c3d4'))
    expect(m.options).toEqual([
      { id: ALL, name: 'everywhere', dot: 'live', stateText: '6 torrents', checked: false, disabled: false, builtin: true },
      { id: HERE, name: 'this device', dot: 'live', stateText: '4 torrents', checked: false, disabled: false, builtin: true },
      { id: 'a1b2c3d4', name: 'living room', dot: 'live', stateText: '2 torrents', checked: true, disabled: false, builtin: false },
      { id: 'b2c3d4e5', name: 'a very long name for the office pc', dot: '', stateText: 'link revoked', checked: false, disabled: true, builtin: false }
    ])
  })
  it('a library that stopped answering but still has a list stays choosable', () => {
    const s = [{ id: ALL, count: 3 }, { id: HERE, count: 0 }, { id: 'a1b2c3d4', name: 'x', state: 'offline', count: 3 }]
    expect(scopeModel(s).options[2]).toMatchObject({ disabled: false, stateText: 'not answering', dot: '' })
    // and one already chosen can always be left by choosing it again
    const t = [{ id: ALL, count: 0 }, { id: HERE, count: 0 }, { id: 'a1b2c3d4', name: 'x', state: 'gone', count: 0, active: true }]
    expect(scopeModel(t).options[2].disabled).toBe(false)
    expect(scopeModel([{ id: ALL }, { id: HERE }, { id: 'a1b2c3d4', name: 'x', state: 'weird' }]).options[2].dot).toBe('')
  })
  it('announces the change', () => {
    expect(scopeSaid(sources(), ALL)).toBe('Showing everything')
    expect(scopeSaid(sources(), 'a1b2c3d4')).toBe('Showing only living room')
    expect(scopeSaid(sources(), HERE)).toBe('Showing only this device')
    expect(scopeSaid(sources(), 'deadbeef')).toBe('Showing everything')
    expect(scopeSaid()).toBe('Showing everything')
  })
  it('where the switch is drawn its label says it: no toast to cover the next tile', () => {
    // a device tile's "show only this library" goes home; the scope menu stays where it is
    for (const v of ['home', 'movies', 'movie', 'collection', 'shows', 'show', 'music', 'artist', 'album', 'audiobooks', 'book', 'search', 'bridges', 'on']) {
      expect(scopeNotice(sources(), 'a1b2c3d4', v)).toEqual({ text: 'Showing only living room', toast: false })
    }
    expect(scopeNotice(sources(), ALL, 'bridges')).toEqual({ text: 'Showing everything', toast: false })
    // a view without the switch has nothing else that shows the change
    expect(scopeNotice(sources(), HERE, 'files')).toEqual({ text: 'Showing only this device', toast: true })
    expect(scopeNotice(sources(), ALL, 'settings').toast).toBe(true)
    expect(scopeNotice(undefined, undefined, undefined)).toEqual({ text: 'Showing everything', toast: true })
  })
  it('an item\'s page with a library chosen: hidden by the choice, one press shows everything', () => {
    expect(missingModel(sources(), ALL)).toEqual({ text: 'Not in the library.', action: null })
    expect(missingModel(sources(), 'deadbeef')).toEqual({ text: 'Not in the library.', action: null })
    expect(missingModel()).toEqual({ text: 'Not in the library.', action: null })
    const all = { k: 'scope-all:missing', label: 'show everything', filter: ALL }
    expect(missingModel(sources(), 'a1b2c3d4')).toEqual({ text: 'Not in living room.', action: all })
    expect(missingModel(sources(), HERE)).toEqual({ text: 'Not on this device.', action: all })
    expect(missingModel([{ id: ALL }, { id: HERE }, { id: 'x1', name: 'den.' }], 'x1').text).toBe('Not in den.')
  })
})

describe('placeRows: the device tiles', () => {
  const status = new Map([['a1b2c3d4', 'online'], ['b2c3d4e5', 'offline']])
  const listings = new Map([['a1b2c3d4', listing(3, 2 * 1024 ** 3)]])
  const src = filter => sourcesOf(REMOTES, status, { listings, localCount: 412, filter })
  it('this device first, then each library, never everywhere', () => {
    const rows = placeRows({ sources: src(), remotes: REMOTES, listings, here: { bytes: 18 * 1024 ** 3, bridge: true } })
    expect(rows.map(r => r.id)).toEqual([HERE, 'a1b2c3d4', 'b2c3d4e5', 'c3d4e5f6'])
    expect(rows[0]).toMatchObject({ name: 'this device', self: true, dot: 'live', stateText: 'connected', href: '#/files/disk', off: false, glyph: 'device' })
    expect(rows[0].line).toMatch(/^412 torrents · 18(\.0)? GB$/)
  })
  it('a library online, one not answering, one still asking', () => {
    const rows = placeRows({ sources: src(), remotes: REMOTES, listings })
    expect(rows[1]).toMatchObject({ name: 'living room', dot: 'live', stateText: 'online', href: '#/devices/a1b2c3d4', off: false, filtered: false })
    expect(rows[1].line).toMatch(/^3 torrents · 6(\.0)? GB · 192\.168\.1\.20$/)
    expect(rows[2]).toMatchObject({ dot: '', stateText: 'not answering', line: '100.101.102.103', off: true })
    expect(rows[3]).toMatchObject({ dot: 'wait', stateText: 'asking…', line: '192.168.1.30', off: false })
  })
  it('a library that answers names the address it answered on, with its kind (Tailscale first, bridge 0.7.2)', () => {
    const remotes = [{ ...REMOTES[0], reached: '100.101.102.7' }, { ...REMOTES[1], reached: '100.101.102.103' }, REMOTES[2]]
    const rows = placeRows({ sources: src(), remotes, listings })
    expect(rows[1].line).toMatch(/ · 100\.101\.102\.7 \(Tailscale\)$/)
    // not answering: where it is stored, never an address from an earlier answer
    expect(rows[2].line).toBe('100.101.102.103')
    const lan = placeRows({ sources: src(), remotes: [{ ...REMOTES[0], reached: '192.168.1.20' }], listings })
    expect(lan[1].line).toMatch(/ · 192\.168\.1\.20 \(this network\)$/)
    // a reached address that is not private is never shown
    expect(placeRows({ sources: src(), remotes: [{ ...REMOTES[0], reached: '8.8.8.8' }], listings })[1].line).toMatch(/ · 192\.168\.1\.20$/)
  })
  it('without a bridge this device is this browser, and opens files', () => {
    const rows = placeRows({ sources: sourcesOf([], new Map(), { localCount: 0 }) })
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ stateText: 'this browser', dot: '', href: '#/files', line: '0 torrents', actions: [] })
  })
  it('offers "show only" on a tile with something to show, "show everything" on the one shown', () => {
    const rows = placeRows({ sources: src(), remotes: REMOTES, listings })
    expect(rows[0].actions).toEqual([{ k: 'scope:here', label: NAV_TEXT.showOnly, filter: HERE }])
    expect(rows[1].actions).toEqual([{ k: 'scope:a1b2c3d4', label: NAV_TEXT.showOnly, filter: 'a1b2c3d4' }])
    expect(rows[2].actions).toEqual([]) // not answering, nothing listed
    expect(rows[3].actions).toEqual([])
    const on = placeRows({ sources: src('a1b2c3d4'), remotes: REMOTES, listings })
    expect(on[1]).toMatchObject({ filtered: true, actions: [{ k: 'scope-all:a1b2c3d4', label: NAV_TEXT.showAll, filter: ALL }] })
    expect(on.filter(r => r.filtered)).toHaveLength(1)
  })
  it('a filter that names a removed library marks no tile', () => {
    expect(placeRows({ sources: src(), filter: 'deadbeef', remotes: REMOTES }).some(r => r.filtered)).toBe(false)
  })
  it('works from the library-sources shape alone (no remotes, no listings)', () => {
    const rows = placeRows({ sources: [{ id: ALL, count: 1 }, { id: HERE, count: 1 }, { id: 'a1b2c3d4', name: 'den', state: 'online', count: 1, active: true }] })
    expect(rows[1]).toMatchObject({ short: 'den', line: '1 torrent', filtered: true })
    expect(placeRows()).toEqual([])
  })
})

describe('a plugin cannot pass for the navigation', () => {
  const words = [
    ...pivotRow({ tabs: TABS }).map(p => p.label),
    ...subnavFor(parseRoute('#/devices'), { bridge: true, nearbyKnown: true }).links.map(l => l.label),
    ...subnavFor(parseRoute('#/settings')).links.map(l => l.label),
    NAV_TEXT.apps, NAV_TEXT.devices, NAV_TEXT.settings, NAV_TEXT.everywhere, NAV_TEXT.here
  ]
  it.each([...new Set(words)])('%s is refused as a plugin name and as a tab label', w => {
    const m = over => ({ mote: 1, id: 'org.example.test', name: 'Test', version: '1.0.0', description: 'x', author: 'x', license: 'MIT', main: 'main.js', files: ['main.js'], permissions: ['ui'], ...over })
    // refused by the checks, or, for a word Mote took later, where the plugin is not installed yet
    const errs = over => [...validateManifest(m(over)).errors, ...newNameProblems(m(over))].join()
    expect(errs({ name: w }), w).toMatch('own names')
    expect(errs({ name: w.toUpperCase().replace(' ', '-') }), w).toMatch('own names')
    expect(errs({ contributes: { tabs: [{ id: 'x', label: w }] } }), w).toMatch('own names')
  })
})

describe('rovingIndex', () => {
  it.each([
    ['ArrowRight', 0, 1], ['ArrowRight', 4, 0], ['ArrowLeft', 0, 4], ['ArrowLeft', 3, 2], ['Home', 3, 0], ['End', 1, 4],
    ['ArrowRight', -1, 0], ['ArrowLeft', -1, 4], ['ArrowDown', 1, null], ['Enter', 1, null]
  ])('a row: %s from %i -> %s', (key, i, to) => expect(rovingIndex(key, i, 5)).toBe(to))
  it('a menu: up and down', () => {
    expect(rovingIndex('ArrowDown', 1, 3, { vertical: true })).toBe(2)
    expect(rovingIndex('ArrowDown', 2, 3, { vertical: true })).toBe(0)
    expect(rovingIndex('ArrowUp', 0, 3, { vertical: true })).toBe(2)
    expect(rovingIndex('ArrowRight', 0, 3, { vertical: true })).toBeNull()
  })
  it('nothing to move to', () => expect(rovingIndex('ArrowRight', 0, 0)).toBeNull())
})

describe('scopeApplies: where the scope switch is drawn', () => {
  it('on the collection, search and the devices views', () => {
    for (const h of ['#/', '#/movies', '#/movies/m1', '#/shows/s1/2', '#/music/a/b', '#/audiobooks/b1', '#/search?q=x', '#/devices', '#/devices/a1b2c3d4']) {
      expect(scopeApplies(parseRoute(h).view)).toBe(true)
    }
  })
  it('not on files, the disk, a torrent, apps or settings, which show no collection', () => {
    for (const h of ['#/files', '#/files/disk', '#/t/' + 'a'.repeat(40), '#/apps', '#/settings', '#/settings/bridge', '#/settings/network', '#/backup']) {
      expect(scopeApplies(parseRoute(h).view)).toBe(false)
    }
  })
})
