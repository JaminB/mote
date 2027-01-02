import { describe, it, expect } from 'vitest'
import { newNameProblems, validateManifest, NETWORKS_OFFERED, NO_NETWORKS, hostProblem, hostAllowed, parseVersion, compareVersions, consentLines, grantDiff, defaults, changedSettings, settingsToTake, secretKeys, splitSettings, importSettings, keysMissing, carrySettings, sameKeeper, updatePlan, retypeOf, unmarkedKeys, settingsProblem, pick, grantOf, TEXT_MAX, SECRET_MAX, PERMISSIONS, API_LEVEL } from '../js/plugin-manifest.js'

export const base = (over = {}) => ({
  mote: 1,
  id: 'org.example.test',
  name: 'Test',
  version: '1.0.0',
  description: 'A test plugin.',
  author: 'Someone',
  license: 'MIT',
  main: 'main.js',
  files: ['main.js'],
  ...over
})
const errs = m => validateManifest(m).errors

describe('plugin-manifest: versions', () => {
  it('parses semantic versions and orders them', () => {
    expect(parseVersion('1.2.3')).toEqual([1, 2, 3, null])
    expect(parseVersion('1.2.3-beta.1+build')).toEqual([1, 2, 3, 'beta.1'])
    for (const bad of ['1.2', '01.2.3', 'v1.2.3', '', null, 'x'.repeat(70)]) expect(parseVersion(bad)).toBeNull()
    expect(compareVersions('1.2.3', '1.2.4')).toBe(-1)
    expect(compareVersions('2.0.0', '1.9.9')).toBe(1)
    expect(compareVersions('1.0.0', '1.0.0')).toBe(0)
    expect(compareVersions('1.0.0-a', '1.0.0')).toBe(-1)
    expect(compareVersions('1.0.0', '1.0.0-a')).toBe(1)
    expect(compareVersions('1.0.0-a', '1.0.0-b')).toBe(-1)
    expect(compareVersions('1.0.0-b', '1.0.0-a')).toBe(1)
    expect(compareVersions('1.0.0-a', '1.0.0-a')).toBe(0)
    expect(compareVersions('bad', '1.0.0')).toBe(0)
  })
})

describe('plugin-manifest: hosts', () => {
  it('accepts public names and one leading wildcard', () => {
    for (const ok of ['archive.org', '*.archive.org', 'api.example.co.uk', '*.example.co.uk', 'xn--bcher-kva.de', 'a-b.example.com', 'user.github.io', '*.user.github.io', 'example.com']) expect(hostProblem(ok)).toBeNull()
  })
  it('refuses IP literals, local names, single labels, bare suffix wildcards and odd shapes', () => {
    const cases = {
      '127.0.0.1': 'IP', '10.0.0.1': 'IP', '[::1]': 'host name', '::1': 'host name', localhost: 'two parts', 'printer.local': 'local network',
      'x.localhost': 'this machine', 'db.internal': 'local', 'router.lan': 'local', 'nas.home.arpa': 'local', '*.com': 'two parts', '*.co.uk': 'country',
      'Archive.org': 'lowercase', '*.*.org': 'one wildcard', 'a*.org': 'one wildcard', '-a.org': 'host name', '': 'empty', 'a..org': 'host name', 'x.onion': 'local'
    }
    for (const [h, why] of Object.entries(cases)) expect(hostProblem(h), h).toMatch(why)
    for (const h of ['*.github.io', '*.cloudfront.net', '*.herokuapp.com', '*.blogspot.com', '*.s3.amazonaws.com', '*.kyoto.jp']) expect(hostProblem(h), h).toBe('covers sites run by many different people')
    for (const h of ['*.nip.io', '1.2.3.4.nip.io', 'localtest.me', 'x.lvh.me', 'nas.home', 'router.lan', 'a.local', 'svc.internal', 'x.localhost', 'site.test', '*.sslip.io']) expect(hostProblem(h), h).toBe('names this machine or a local network')
    expect(hostProblem(5)).toBe('is empty')
    expect(hostProblem(Array.from({ length: 5 }, () => 'b'.repeat(60)).join('.') + '.org')).toBe('is too long')
  })
  it('matches exact names and subdomains of a wildcard only', () => {
    const hs = ['archive.org', '*.us.archive.org']
    expect(hostAllowed('archive.org', hs)).toBe(true)
    expect(hostAllowed('ARCHIVE.ORG.', hs)).toBe(true)
    expect(hostAllowed('ia1.us.archive.org', hs)).toBe(true)
    expect(hostAllowed('a.b.us.archive.org', hs)).toBe(true)
    expect(hostAllowed('us.archive.org', hs)).toBe(false)
    expect(hostAllowed('evilarchive.org', hs)).toBe(false)
    expect(hostAllowed('archive.org.evil.com', hs)).toBe(false)
    expect(hostAllowed('', hs)).toBe(false)
    expect(hostAllowed('archive.org', undefined)).toBe(false)
  })
})

describe('plugin-manifest: validation', () => {
  it('accepts a minimal manifest and normalises it', () => {
    const { manifest, errors } = validateManifest(base({ homepage: 'https://example.org/x', api: 1 }))
    expect(errors).toEqual([])
    expect(manifest).toMatchObject({ id: 'org.example.test', permissions: [], hosts: [], api: 1, homepage: 'https://example.org/x' })
    expect(manifest.contributes).toEqual({ search: [], tabs: [], media: [], settings: [], actions: [], sources: [], visuals: [] })
  })
  it('refuses what is not an object, unknown fields and a wrong standard version', () => {
    expect(validateManifest(null).errors).toEqual(['plugin.json must be a JSON object'])
    expect(validateManifest([]).manifest).toBeNull()
    expect(errs(base({ extra: 1 }))).toContain('unknown field "extra"')
    expect(errs(base({ mote: 2 }))[0]).toMatch('"mote" must be 1')
  })
  it('checks identity fields', () => {
    for (const id of ['Org.example', 'example', 'org..x', 'org.' + 'x'.repeat(70), 'org.ex ample', 5]) expect(errs(base({ id })).join()).toMatch('"id"')
    for (const id of ['con.example.x', 'nul.a', 'com1.x', 'lpt9.y', 'aux.b', 'prn.c']) expect(errs(base({ id })).join(), id).toMatch('Windows device name')
    expect(errs(base({ id: 'console.example' }))).toEqual([])
    expect(errs(base({ name: '' })).join()).toMatch('"name" must be some text')
    expect(errs(base({ name: 'x'.repeat(41) })).join()).toMatch('longer than 40')
    expect(errs(base({ name: 'a\u0007b' })).join()).toMatch('control, direction or invisible characters')
    for (const name of ['Mote\u202e', 'a\u200bb', 'x\u2028y', 'x\u2029y', 'a\u2066b', '\ufeffa', 'a\ue000']) expect(errs(base({ name })).join(), JSON.stringify(name)).toMatch('invisible characters')
    expect(errs(base({ name: '\u3000\u00a0' })).join()).toMatch(/some text|visible characters/)
    expect(errs(base({ name: '\u0300\u0301' })).join()).toMatch('visible characters')
    for (const name of ['Mote', 'MOTE', 'm o t e', 'Ｍｏｔｅ', 'plugins', 'Music']) expect(errs(base({ name })).join(), name).toMatch('one of Mote')
    expect(errs(base({ contributes: { tabs: [{ id: 'x', label: 'movies' }] }, permissions: ['ui'] })).join()).toMatch('own names')
    expect(errs(base({ name: 'Mote helper' }))).toEqual([])
    expect(errs(base({ version: '1' })).join()).toMatch('semantic version')
    expect(errs(base({ homepage: 'http://x.org' })).join()).toMatch('https address')
    expect(errs(base({ homepage: 'nope' })).join()).toMatch('https address')
    expect(errs(base({ api: 0 })).join()).toMatch('whole number')
    expect(errs(base({ api: API_LEVEL + 1 })).join()).toMatch('needs a newer Mote')
  })
  it('checks the file list and the entry script', () => {
    expect(errs(base({ files: [] })).join()).toMatch('must list every file')
    expect(errs(base({ files: ['main.js', '../x.js'] })).join()).toMatch('unsafe name')
    expect(errs(base({ files: ['main.js', 'a/./b.js'] })).join()).toMatch('unsafe name')
    expect(errs(base({ files: ['main.js', 'plugin.json'] })).join()).toMatch('must not list plugin.json')
    expect(errs(base({ files: ['main.js', 'main.js'] })).join()).toMatch('twice')
    expect(errs(base({ files: ['main.js', 'x.exe'] })).join()).toMatch('not allowed')
    expect(errs(base({ files: ['main.js', 'x.html'] })).join()).toMatch('not allowed')
    expect(errs(base({ files: Array.from({ length: 200 }, (_, i) => i + '.js') })).join()).toMatch('more than 199')
    expect(errs(base({ main: 'main.json' })).join()).toMatch('"main" must name')
    expect(errs(base({ main: 'other.js' })).join()).toMatch('not in "files"')
  })
  it('knows the permissions, refuses unknown ones and reserves cast and lan', () => {
    expect(errs(base({ permissions: ['root'] }))).toContain('unknown permission "root"')
    expect(errs(base({ permissions: ['cast'] })).join()).toMatch('permission "cast" is not available yet: casting')
    expect(errs(base({ permissions: ['lan'] })).join()).toMatch('reserved')
    expect(errs(base({ permissions: ['ui', 'ui'] })).join()).toMatch('listed twice')
    expect(errs(base({ permissions: 'ui' })).join()).toMatch('must be a list')
    expect(Object.keys(PERMISSIONS)).toHaveLength(18)
  })
  it('pictures: .json files of the package, their permission and level 8, without code or beside it', () => {
    const { main, ...none } = base({ api: 8, files: ['main.js', 'a.json', 'b.json'], permissions: ['visuals'], contributes: { visuals: ['a.json', 'b.json'] } })
    const m = validateManifest(none)
    expect(m.errors).toEqual([])
    expect([m.manifest.main, m.manifest.contributes.visuals]).toEqual([null, ['a.json', 'b.json']])
    expect(errs({ ...none, main })).toEqual([])
    expect(errs({ ...none, api: 7 }).join()).toMatch('need "api": 8')
    expect(errs({ ...none, permissions: [] }).join()).toMatch('"contributes.visuals" needs the "visuals" permission')
    // the install dialog says it contacts no site and learns nothing: so it may ask for nothing else
    for (const more of [{ permissions: ['visuals', 'player.read'] }, { permissions: ['visuals', 'health'] }, { permissions: ['visuals', 'net'], hosts: ['example.org'] }, { hosts: ['example.org'] }]) {
      expect(errs({ ...none, ...more }).join()).toMatch('made only of pictures can ask only for "visuals"')
    }
    expect(errs({ ...none, contributes: { ...none.contributes, settings: [{ key: 'a', type: 'toggle', label: 'a' }] } }).join()).toMatch('needs code')
    expect(errs({ ...none, contributes: { visuals: ['c.json'] } }).join()).toMatch('not in "files"')
    expect(errs({ ...none, contributes: { visuals: ['a.json', 'a.json'] } }).join()).toMatch('twice')
    expect(errs({ ...none, contributes: { visuals: ['main.js'] } }).join()).toMatch('must be .json files')
    const many = (n, api) => { const files = Array.from({ length: n }, (_, i) => `p${i}.json`); return errs({ ...none, api, files, contributes: { visuals: files } }) }
    expect([many(4, 8), many(5, 9), many(12, 9)]).toEqual([[], [], []])
    expect(many(5, 8).join()).toMatch('more than 4 pictures need "api": 9')
    expect(many(13, 9).join()).toMatch('more than 12')
    expect(errs({ ...none, contributes: { visuals: [] } }).join()).toMatch('"main" must name')
    expect(grantDiff({ permissions: ['ui'], hosts: [] }, m.manifest)).toMatchObject({ consent: true, permissions: ['visuals'] })
  })
  it('ties hosts to the net permission', () => {
    expect(errs(base({ hosts: ['archive.org'] })).join()).toMatch('needs the "net" permission')
    expect(errs(base({ permissions: ['net'] })).join()).toMatch('at least one host')
    expect(errs(base({ permissions: ['net'], hosts: ['127.0.0.1'] })).join()).toMatch('IP addresses')
    expect(errs(base({ permissions: ['net'], hosts: ['a.org', 'a.org'] })).join()).toMatch('twice')
    expect(errs(base({ permissions: ['net'], hosts: 'a.org' })).join()).toMatch('must be a list')
    expect(errs(base({ permissions: ['net'], hosts: Array.from({ length: 17 }, (_, i) => `h${i}.org`) })).join()).toMatch('more than 16')
    expect(validateManifest(base({ permissions: ['net'], hosts: ['archive.org', '*.archive.org'] })).errors).toEqual([])
  })
  it('checks contributions and the permission each needs', () => {
    const full = base({
      permissions: ['ui', 'search', 'media', 'library.read'],
      contributes: {
        search: [{ id: 'items', label: 'archive' }],
        tabs: [{ id: 'books', label: 'my books' }],
        media: [{ id: 'audiobook', label: 'audiobook', tab: 'books' }],
        settings: [
          { key: 'speed', label: 'Speed', type: 'select', options: [{ value: '1', label: '1×' }, { value: '2', label: '2×' }], default: '2', hint: 'playback' },
          { key: 'n', label: 'N', type: 'number' },
          { key: 'on', label: 'On', type: 'toggle', default: true },
          { key: 't', label: 'T', type: 'text', default: 'x' },
          { key: 's2', label: 'S2', type: 'select', options: [{ value: 'a', label: 'A' }] }
        ],
        actions: [{ id: 'mark', label: 'mark', on: 'torrent' }]
      }
    })
    const { manifest, errors } = validateManifest(full)
    expect(errors).toEqual([])
    expect(manifest.contributes.media[0]).toEqual({ id: 'audiobook', label: 'audiobook', tab: 'books', from: ['music'] })
    expect(manifest.contributes.settings.map(s => s.default)).toEqual(['2', 0, true, 'x', 'a'])
    expect(manifest.contributes.settings[0].hint).toBe('playback')

    expect(errs(base({ contributes: { search: [{ id: 'a', label: 'b' }] } })).join()).toMatch('needs the "search" permission')
    expect(errs(base({ contributes: { tabs: [{ id: 'a', label: 'b' }] } })).join()).toMatch('needs the "ui" permission')
    expect(errs(base({ permissions: ['media'], contributes: { media: [{ id: 'a', label: 'b' }] } })).join()).toMatch('needs "library.read"')
    expect(errs(base({ contributes: { settings: [{ key: 'a', label: 'b', type: 'text' }] } })).join()).toMatch('needs the "ui" permission')
    expect(errs(base({ contributes: { actions: [{ id: 'a', label: 'b', on: 'torrent' }] } })).join()).toMatch('needs the "ui" permission')
    expect(errs(base({ contributes: [] })).join()).toMatch('"contributes" must be an object')
    expect(errs(base({ contributes: { cast: [] } })).join()).toMatch('unknown field "contributes.cast"')
    expect(errs(base({ contributes: { tabs: {} } })).join()).toMatch('must be a list')
    const ui = { permissions: ['ui', 'search', 'media', 'library.read'] }
    expect(errs(base({ ...ui, contributes: { tabs: [{ id: 'a', label: 'b' }, { id: 'c', label: 'd' }, { id: 'e', label: 'f' }] } })).join()).toMatch('more than 2')
    expect(errs(base({ ...ui, contributes: { tabs: ['x'] } })).join()).toMatch('must be an object')
    expect(errs(base({ ...ui, contributes: { tabs: [{ id: 'A', label: 'b' }] } })).join()).toMatch('short lowercase names')
    expect(errs(base({ ...ui, contributes: { tabs: [{ id: 'a', label: 'b' }, { id: 'a', label: 'c' }] } })).join()).toMatch('the id "a" twice')
    expect(errs(base({ ...ui, contributes: { tabs: [{ id: 'a', label: 'b', style: 'x' }] } })).join()).toMatch('unknown field "style"')
    expect(errs(base({ ...ui, contributes: { media: [{ id: 'a', label: 'b', from: ['games'] }] } })).join()).toMatch('must list some of')
    expect(errs(base({ ...ui, contributes: { media: [{ id: 'a', label: 'b', tab: 'nope' }] } })).join()).toMatch('does not contribute')
    expect(errs(base({ ...ui, contributes: { settings: ['x'] } })).join()).toMatch('must be an object')
    expect(errs(base({ ...ui, contributes: { settings: [{ key: '1x', label: 'b', type: 'text' }] } })).join()).toMatch('short names')
    expect(errs(base({ ...ui, contributes: { settings: [{ key: 'a', label: 'b', type: 'text' }, { key: 'a', label: 'c', type: 'text' }] } })).join()).toMatch('the key "a" twice')
    expect(errs(base({ ...ui, contributes: { settings: [{ key: 'a', label: 'b', type: 'color' }] } })).join()).toMatch('type" must be one of')
    expect(errs(base({ ...ui, contributes: { settings: [{ key: 'a', label: 'b', type: 'select' }] } })).join()).toMatch('needs 1 to 20 options')
    expect(errs(base({ ...ui, contributes: { settings: [{ key: 'a', label: 'b', type: 'select', options: [{ label: 'x' }] }] } })).join()).toMatch('needs a "value"')
    expect(errs(base({ ...ui, contributes: { settings: [{ key: 'a', label: 'b', type: 'text', options: [] }] } })).join()).toMatch('only a "select"')
    expect(errs(base({ ...ui, contributes: { settings: [{ key: 'a', label: 'b', type: 'number', default: 'x' }] } })).join()).toMatch('does not fit')
    expect(errs(base({ ...ui, contributes: { settings: [{ key: 'a', label: 'b', type: 'text', color: 1 }] } })).join()).toMatch('unknown field "color"')
    expect(errs(base({ ...ui, contributes: { actions: [{ id: 'a', label: 'b', on: 'dock' }] } })).join()).toMatch('must be "torrent", "player" or "item"')
  })

  it('takes an action on a film or show page only with ui, library.read and host API 6', () => {
    const on = (permissions, api = 6) => validateManifest(base({ permissions, api, contributes: { actions: [{ id: 'a', label: 'b', on: 'item' }] } }))
    expect(on(['ui', 'library.read']).errors).toEqual([])
    expect(on(['ui', 'library.read']).manifest.contributes.actions).toEqual([{ id: 'a', label: 'b', on: 'item' }])
    expect(on(['ui']).errors.join()).toMatch('needs the "library.read" permission')
    expect(on(['library.read']).errors.join()).toMatch('needs the "ui" permission')
    expect(on(['ui', 'library.read'], 5).errors.join()).toMatch('needs "api": 6')
  })

  it('takes an action on the player only with ui and player.read', () => {
    const on = permissions => validateManifest(base({ permissions, contributes: { actions: [{ id: 'a', label: 'b', on: 'player' }] } }))
    expect(on(['ui', 'player.read', 'player.subtitles']).errors).toEqual([])
    expect(on(['ui', 'player.read']).manifest.contributes.actions).toEqual([{ id: 'a', label: 'b', on: 'player' }])
    expect(on(['ui']).errors.join()).toMatch('needs the "player.read" permission')
    expect(on(['player.read']).errors.join()).toMatch('needs the "ui" permission')
  })
})

describe('plugin-manifest: consent', () => {
  const m = validateManifest(base({ permissions: ['search', 'net'], hosts: ['archive.org'], contributes: { search: [{ id: 'a', label: 'b' }] } })).manifest
  it('lists what is asked in a fixed order, in words', () => {
    const c = consentLines(m)
    expect(c.permissions.map(p => p.id)).toEqual(['net', 'search'])
    expect(c.permissions[0].text).toMatch('without your cookies')
    expect(c.hosts).toEqual(['archive.org'])
  })
  it('asks again only when an update adds a permission or a host', () => {
    expect(grantDiff({ permissions: ['net', 'search'], hosts: ['archive.org'] }, m)).toEqual({ consent: false, permissions: [], hosts: [], networks: [] })
    expect(grantDiff({ permissions: ['search'], hosts: [] }, m)).toEqual({ consent: true, permissions: ['net'], hosts: ['archive.org'], networks: [] })
    expect(grantDiff(null, m).consent).toBe(true)
  })
})

// The same table is the contract of the bridge's /fetch "hosts" matcher (bridge/API.md): exact host, or
// "*." + name = any strict subdomain at any depth, never the name itself; IP literals never match.
describe('plugin-manifest: host matching agrees with the bridge', () => {
  const table = [
    ['archive.org', ['archive.org'], true],
    ['www.archive.org', ['archive.org'], false],
    ['a.archive.org', ['*.archive.org'], true],
    ['a.b.archive.org', ['*.archive.org'], true],
    ['archive.org', ['*.archive.org'], false],
    ['xarchive.org', ['*.archive.org'], false],
    ['archive.org.evil.com', ['archive.org'], false],
    ['127.0.0.1', ['127.0.0.1'], false],
    ['[::1]', ['*.archive.org'], false],
    ['::1', ['::1'], false],
    ['1.2.3.4', ['*.4'], false],
    ['', ['archive.org'], false]
  ]
  it.each(table)('%s against %j -> %s', (host, patterns, want) => { expect(hostAllowed(host, patterns)).toBe(want) })
  it('only accepts patterns in the form the bridge accepts, at most 16 of them (the bridge takes 32)', () => {
    for (const p of ['Archive.org', 'archive.org.', '*.*.archive.org', 'a*.archive.org', 'ärchive.org', '-a.org', 'a-.org', '1.2.3.4']) expect(hostProblem(p), p).not.toBeNull()
  })
})

describe('plugin-manifest: the trackers permission', () => {
  const base = { mote: 1, id: 'org.example.t', name: 'Tracks', version: '1.0.0', description: 'd', author: 'a', license: 'MIT', main: 'main.js', files: ['main.js'], contributes: {} }
  it('needs declared hosts, says what it means, and an update that adds it asks again', () => {
    expect(validateManifest({ ...base, permissions: ['net', 'trackers'], hosts: ['*.archive.org'] }).errors).toEqual([])
    expect(validateManifest({ ...base, permissions: ['trackers'] }).errors.join()).toMatch('"trackers" permission needs at least one host')
    expect(PERMISSIONS.trackers).toBe('Torrents it offers may contact trackers on the sites listed below, which lets those sites see what you download.')
    const m = validateManifest({ ...base, permissions: ['net', 'trackers'], hosts: ['*.archive.org'] }).manifest
    expect(grantDiff({ permissions: ['net'], hosts: ['*.archive.org'] }, m)).toMatchObject({ consent: true, permissions: ['trackers'] })
    expect(consentLines(m).permissions.map(p => p.id)).toContain('trackers')
  })
})

describe('plugin-manifest: secret settings', () => {
  const m = (s, over = {}) => validateManifest({ mote: 1, id: 'org.example.t', name: 'Keyed', version: '1.0.0', description: 'd', author: 'a', license: 'MIT', main: 'main.js', files: ['main.js'], permissions: ['ui'], api: 4, contributes: { settings: [{ key: 'k', label: 'key', type: 'text', ...s }, { key: 'lang', label: 'language', type: 'text' }] }, ...over })
  it('takes the mark on a text setting at API level 4', () => {
    const r = m({ secret: true })
    expect(r.errors).toEqual([])
    expect(r.manifest.contributes.settings).toEqual([{ key: 'k', label: 'key', type: 'text', default: '', secret: true }, { key: 'lang', label: 'language', type: 'text', default: '' }])
    expect(m({ secret: false }).manifest.contributes.settings[0]).not.toHaveProperty('secret')
    expect(m({}, { api: undefined }).errors).toEqual([])
  })
  it('refuses it without the level, on another type, as another value and with a default', () => {
    for (const api of [undefined, 3]) expect(m({ secret: true }, { api }).errors.join()).toMatch('"secret" settings need "api": 4')
    expect(m({ secret: true, type: 'toggle' }).errors.join()).toMatch('only a "text" setting can be secret')
    expect(m({ secret: 'yes' }).errors.join()).toMatch('must be true or false')
    expect(m({ secret: true, default: 'abc' }).errors.join()).toMatch('a secret setting has no default')
  })
  it('keeps the keys apart, and never lets a file replace or empty one typed in here', () => {
    const { manifest } = m({ secret: true })
    const rec = k => ({ manifest, settings: { k, lang: 'en' } })
    expect(secretKeys(manifest)).toEqual(['k'])
    expect(secretKeys(undefined)).toEqual([])
    expect(splitSettings(rec('MINE'))).toEqual({ open: { lang: 'en' }, keys: { k: 'MINE' } })
    expect(splitSettings(rec(''))).toEqual({ open: { lang: 'en' }, keys: {} })
    expect(importSettings(manifest, { k: 'THEIRS', lang: 'de' }, rec('MINE'))).toEqual({ lang: 'de' })
    expect(importSettings(manifest, { k: '', lang: 'de' }, rec('MINE'))).toEqual({ lang: 'de' })
    expect(importSettings(manifest, { k: 'THEIRS' }, rec(''))).toEqual({ k: 'THEIRS' })
    expect(importSettings(manifest, { k: 'THEIRS' })).toEqual({ k: 'THEIRS' })
    expect(importSettings(manifest, null)).toEqual({})
    expect(settingsToTake(manifest, { k: 'THEIRS', lang: 'de', z: 1 }, rec('MINE'))).toEqual({ lang: 'de' })
    expect(settingsToTake(manifest, { k: 'THEIRS', lang: '' })).toEqual({ k: 'THEIRS' })
    // an older copy without the mark does not get round it
    expect(importSettings(m({}).manifest, { k: 'THEIRS' }, rec('MINE'))).toEqual({})
    expect([keysMissing(manifest, {}, ['k']), keysMissing(manifest, { k: 'x' }, ['k']), keysMissing(manifest, {}, null), keysMissing(manifest, {}, ['lang', 'z']), keysMissing(undefined, {}, ['k'])]).toEqual([['k'], [], [], [], []])
    // only text that says something is a key: a file is a stranger's
    for (const k of [true, 5, '', '  ', null, {}]) {
      expect(keysMissing(manifest, { k }, ['k'])).toEqual(['k'])
      expect(importSettings(manifest, { k })).toEqual({})
    }
  })
  it('hands a key on only to the same source, and only while it stays marked', () => {
    const marked = m({ secret: true }).manifest; const plain = m({}).manifest
    const repo = address => ({ kind: 'repo', address }); const A = repo('github.com/a/b')
    const rec = (manifest, source) => ({ manifest, source, settings: { k: 'MINE', lang: 'en' } })
    const go = (from, to, src) => { const r = carrySettings(from, to, src); return [r.settings.k, r.settings.lang, r.lost, r.kept] }
    expect(go(rec(marked, A), marked, A)).toEqual(['MINE', 'en', [], ['k']])
    expect(go(rec(marked, A), plain, A)).toEqual(['', 'en', ['k'], []]) // the mark dropped
    // GitHub and GitLab take a name in any case; the ref, and any other site's path, are exact
    for (const [x, y, same] of [['github.com/Owner/Repo', 'github.com/owner/repo', true], ['gitlab.com/G/P@v1', 'gitlab.com/g/p@v1', true], ['github.com/a/b@Main', 'github.com/a/b@main', false], ['github.com/a/b', 'github.com/a/b@main', false], ['https://x.org/A/', 'https://x.org/a/', false]]) {
      expect([x, y, sameKeeper(repo(x), repo(y))]).toEqual([x, y, same])
    }
    // another source: also what only reads like a key, which is every plugin from before the mark
    for (const src of [repo('github.com/c/d'), { kind: 'library', address: 'github.com/a/b' }, { kind: 'zip' }, { kind: 'disk' }, null]) {
      expect(go(rec(marked, A), marked, src)).toEqual(['', 'en', ['k'], []])
      expect(go(rec(plain, A), plain, src)).toEqual(['', 'en', ['k'], []])
    }
    // two zips, or two library files, are anyone's; the bridge's copy is what any paired browser installed last
    for (const kind of ['zip', 'library', 'disk']) expect(go(rec(marked, { kind, name: 'x' }), marked, { kind, name: 'x' })[0]).toBe('')
    expect(go(rec(plain, A), plain, A)).toEqual(['MINE', 'en', [], ['k']])
    expect(go(rec(plain, A), marked, A)[0]).toBe('MINE') // the author marks it now
    expect(carrySettings({ ...rec(marked, A), settings: { k: '', lang: 'en' } }, marked, null).lost).toEqual([])
    // a field the new package renames: the value is gone all the same
    expect(carrySettings(rec(marked, A), m({ secret: true, key: 'other' }).manifest, null).settings).toEqual({ other: '', lang: 'en' })
  })
  it('remembers which keys were left behind until they are typed in again', () => {
    const { manifest } = m({ secret: true })
    expect(retypeOf({}, ['k'], { k: '' }, manifest)).toEqual(['k'])
    expect(retypeOf({ retype: ['k'] }, [], { k: '' }, manifest)).toEqual(['k'])
    expect(retypeOf({ retype: ['k'] }, ['lang', 'gone'], { k: 'x' }, manifest)).toEqual(['lang'])
  })
  it('asks for no key where the new package takes no text', () => {
    const rec = { manifest: m({ secret: true }).manifest, source: null, settings: { k: '12345', lang: 'en' }, retype: ['k'] }
    for (const [over, value] of [[{ type: 'number' }, 0], [{ type: 'toggle' }, false]]) {
      const next = m(over)
      expect(next.errors).toEqual([])
      expect(updatePlan(rec, next.manifest, null)).toMatchObject({ settings: { k: value }, lost: [], absent: [] })
      expect(retypeOf(rec, [], { k: value }, next.manifest)).toEqual([])
    }
  })
  it('plans a replacement: a key typed in here is asked for, never filled from the file', () => {
    const { manifest } = m({ secret: true })
    const file = { settings: { k: 'THEIRS', lang: 'fr' } }
    const rec = (k, more) => ({ manifest, source: { kind: 'library' }, settings: { k, lang: 'en' }, ...more })
    const plan = (r, f = file) => { const p = updatePlan(r, manifest, { kind: 'library' }, f); return [p.brings, p.lost, p.absent] }
    expect(plan(rec('MINE'))).toEqual([{ lang: 'fr' }, ['k'], []])
    expect(plan(rec('', { retype: ['k'] }))).toEqual([{ lang: 'fr' }, [], ['k']]) // blanked by the update before
    expect(plan(rec(''))).toEqual([{ k: 'THEIRS', lang: 'fr' }, [], []]) // none was typed in
    // the installed version never had the field, and the file says it left that key out
    const old = { manifest: { contributes: { settings: [] } }, source: null, settings: {} }
    expect(plan(old, { left: ['k', 'lang', 'nope'] })).toEqual([{}, [], ['k']])
    expect(plan(old, {})).toEqual([{}, [], []])
    expect(plan(rec('MINE'), { left: ['k'] })).toEqual([{}, ['k'], []]) // asked for once
    // the same repository keeps the key, so nothing is asked
    const A = { kind: 'repo', address: 'github.com/a/b' }
    expect(updatePlan(rec('MINE', { source: A }), manifest, A, { left: ['k'] })).toMatchObject({ settings: { k: 'MINE' }, lost: [], absent: [], kept: ['k'] })
  })
  it('refuses a text that is too long, in words, and never cuts one', () => {
    const { manifest } = m({ secret: true })
    const at = n => 'x'.repeat(n)
    expect([TEXT_MAX, SECRET_MAX]).toEqual([200, 1000])
    expect(settingsProblem({ k: at(SECRET_MAX), lang: at(TEXT_MAX) }, manifest)).toBe('')
    expect(settingsProblem({ k: at(SECRET_MAX + 1) }, manifest)).toBe('"key" is longer than 1,000 characters')
    expect(settingsProblem({ lang: at(TEXT_MAX + 1) }, manifest)).toBe('"language" is longer than 200 characters')
    expect(settingsProblem(null, manifest)).toBe('')
    expect(pick({ k: at(SECRET_MAX), lang: at(TEXT_MAX + 1) }, manifest)).toEqual({ k: at(SECRET_MAX) }) // from a file
    expect(m({ default: at(TEXT_MAX) }).errors).toEqual([])
    expect(m({ default: at(TEXT_MAX + 1) }).errors.join()).toMatch('does not fit its type')
  })
  it('notes a text setting that reads like a key and is not marked', () => {
    expect(unmarkedKeys(m({}).manifest)).toEqual(['k'])
    expect(unmarkedKeys(m({ secret: true }).manifest)).toEqual([])
    const reads = (key, label) => unmarkedKeys(m({ key, label }).manifest).length > 0
    for (const w of ['API key', 'PIN', 'Your PIN code', 'passphrase', 'Credentials', 'access token', 'Password', 'client-secret', 'passcode', 'Bearer', 'pass', 'pw', 'auth', 'Authorization', 'cookie', 'session', 'JWT', 'Passwort', 'API-Schlüssel', 'contraseña', 'contrasen\u0303a', 'Clave', 'senha', 'mot de passe', 'clé', 'ключ']) expect([w, reads('v', w)]).toEqual([w, true])
    for (const w of ['apiKey', 'APIKey', 'api_key', 'apikey', 'authToken', 'userPin', 'PASSWD', 'key1', 'token2', 'usertoken', 'clientsecret', 'secretkey', 'privatekey', 'mypassword']) expect([w, reads(w, 'code')]).toEqual([w, true])
    for (const w of ['Monkey', 'Hotkey', 'keywords', 'keyboard', 'Spinner', 'pinned', 'opinion', 'compass', 'author', 'clever', 'passage', 'Turkey']) expect([w, reads('v', w), reads(w, 'code')]).toEqual([w, false, false])
  })
})

describe('plugin-manifest: settings a file brings', () => {
  const m = { contributes: { settings: [{ key: 'a', type: 'text', default: '' }, { key: 'n', type: 'number', default: 1 }] } }
  it('are only those declared, of their type, that change something', () => {
    expect(changedSettings({ a: 'x', n: '2', z: 1 }, m, { a: 'x', n: 1 })).toEqual({ n: 2 })
    expect(changedSettings({ n: 'two', z: 1 }, m, { a: 'x', n: 1 })).toEqual({})
    expect(changedSettings({ a: '', n: 1 }, m, defaults(m))).toEqual({})
    expect(changedSettings(null, m, null)).toEqual({})
  })
})

describe('plugin-manifest: the health permission', () => {
  const base = { mote: 1, id: 'org.example.t', name: 'Health', version: '1.0.0', description: 'd', author: 'a', license: 'MIT', main: 'main.js', files: ['main.js'], contributes: {} }
  it('says what it sends where, and an update that adds it asks again', () => {
    expect(PERMISSIONS.health).toBe('Check how well torrents would stream. This asks public trackers about them, which lets those trackers see your address and which torrents were asked about.')
    const m = validateManifest({ ...base, permissions: ['health'], api: 3 }).manifest
    expect(m.permissions).toEqual(['health'])
    expect(consentLines(m).permissions).toEqual([{ id: 'health', text: PERMISSIONS.health }])
    expect(grantDiff({ permissions: [], hosts: [] }, m)).toMatchObject({ consent: true, permissions: ['health'] })
    // a plugin of source definitions only (no code) may: its items' screens say how many share them
    const dataOnly = { ...base, main: undefined, files: ['s.json'], permissions: ['net', 'search', 'health'], hosts: ['archive.org'], contributes: { sources: ['s.json'], search: [{ id: 's', label: 'S' }] } }
    expect(validateManifest(dataOnly).errors).toEqual([])
  })
  it('is host API level 3: a plugin needing 3 installs, one needing more than this page has does not', () => {
    expect(API_LEVEL).toBe(11)
    expect(validateManifest({ ...base, api: 3 }).errors).toEqual([])
    expect(validateManifest({ ...base, api: 12 }).errors.join()).toMatch('needs a newer Mote (host API 12; this page has 11)')
  })
})

describe('plugin-manifest: values of the wrong type never throw', () => {
  // JSON can carry an object whose toString is null: String() of it throws
  const evil = { toString: null }
  const base = () => ({ mote: 1, id: 'org.example.p', name: 'P', version: '1.0.0', description: 'd', author: 'a', license: 'MIT', main: 'main.js', files: ['main.js'], permissions: ['ui', 'media', 'search', 'library.read'], contributes: { tabs: [{ id: 'b', label: 'B' }], media: [{ id: 'm', label: 'M', tab: 'b' }], settings: [{ key: 'k', label: 'K', type: 'text' }], search: [{ id: 's', label: 'S' }], actions: [{ id: 'a', label: 'A', on: 'torrent' }] } })
  it('in permissions, contribution ids, a media tab and a setting key', () => {
    expect(validateManifest(base()).errors).toEqual([])
    const cases = [
      [m => { m.permissions = [evil] }, 'each permission must be a name'],
      [m => { m.permissions = [[evil]] }, 'each permission must be a name'],
      [m => { m.contributes.tabs[0].id = evil }, 'ids must be short lowercase names'],
      [m => { m.contributes.search[0].id = [evil] }, 'ids must be short lowercase names'],
      [m => { m.contributes.actions[0].id = evil }, 'ids must be short lowercase names'],
      [m => { m.contributes.media[0].id = evil }, 'ids must be short lowercase names'],
      [m => { m.contributes.media[0].tab = evil }, '"contributes.media.tab" must be the id of one of its tabs'],
      [m => { m.contributes.settings[0].key = evil; m.contributes.settings[0].default = 5 }, 'the default of setting "?" does not fit']
    ]
    for (const [mut, why] of cases) {
      const m = base(); mut(m)
      let r
      expect(() => { r = validateManifest(m) }).not.toThrow()
      expect(r.errors.join(' | ')).toContain(why)
    }
  })
})

describe('plugin-manifest: networks', () => {
  const one = (over = {}) => ({ id: 'example', name: 'Example', about: 'People who share music.', use: ['search'], ...over })
  const net = (networks, over = {}) => validateManifest(base({ api: 10, permissions: ['networks'], networks, ...over }), { level: 10 })
  it('this page offers them; one that does not says such a plugin needs a newer Mote, and tells it nothing else', () => {
    const m = base({ api: 10, permissions: ['networks'], networks: [one()] })
    expect(NETWORKS_OFFERED).toBe(true)
    for (const x of [m, { ...m, networks: undefined }, { ...m, permissions: [] }, { ...m, networks: 'x' }, { ...m, api: 11 }]) expect(validateManifest(x, { networks: false })).toEqual({ manifest: null, errors: [NO_NETWORKS] })
    expect(validateManifest(m).errors).toEqual([])
    expect(validateManifest(base({ api: 10 })).errors).toEqual([]) // the level alone asks for nothing
    expect(validateManifest(m, { level: 10 }).errors).toEqual([])
    expect(validateManifest({ ...m, api: 9 }, { networks: true }).errors).toEqual(['networks need "api": 10'])
  })
  it('reads them in the order written, the uses in a fixed one; without the key there are none', () => {
    const r = net([one({ id: 'shelf', name: ' Shelf ', use: ['fetch', 'browse'] }), one({ use: ['fetch', 'search', 'browse'] }), one({ id: 'ab' }), one({ id: 'a234567890123456', name: 'x'.repeat(40), about: 'y'.repeat(160) })])
    expect(r.errors).toEqual([])
    expect(r.manifest.networks.slice(0, 2)).toEqual([{ ...one({ id: 'shelf', name: 'Shelf' }), use: ['browse', 'fetch'] }, one({ use: ['search', 'browse', 'fetch'] })])
    expect(validateManifest(base()).manifest.networks).toEqual([])
  })
  it('a network may have a name Mote took after networks: refused only when installed anew', () => {
    for (const name of ['Books', 'Reading']) {
      const r = net([one({ name })])
      expect(r.errors).toEqual([])
      expect(newNameProblems(r.manifest)).toEqual(['"networks.name" must not be one of Mote\'s own names'])
      for (const kind of ['library', 'disk']) expect(newNameProblems(r.manifest, { kind })).toEqual([])
    }
    expect(newNameProblems(net([one()]).manifest)).toEqual([])
  })
  it.each([
    ['no list', {}, '"networks" must be a list'],
    ['five', ['ab', 'ac', 'ad', 'ae', 'af'].map(id => one({ id })), '"networks" lists more than 4 networks'],
    ['none', [], 'the "networks" permission needs at least one entry in "networks"'],
    ['no key', undefined, 'the "networks" permission needs at least one entry in "networks"'],
    ['no object', ['example'], 'each "networks" entry must be an object'],
    ['a word about risk', [one({ encrypted: true })], 'unknown field "encrypted" in "networks"'],
    ...['Example', 'a', 'a-b', '1a', 'a2345678901234567', 5, null].map(id => ['the id ' + id, [one({ id })], '"networks" ids must be short lowercase names such as "example"']),
    ['one twice', [one(), one()], '"networks" lists "example" twice'],
    ...['', 'x'.repeat(41), 'a\u202eb', 7, undefined].map(name => ['the name ' + JSON.stringify(name), [one({ name })], '"networks.name" must be text of at most 40 characters']),
    ...['Mote', 'the library'.slice(4), 'Net work', 'Sharing'].map(name => ['the name ' + name, [one({ name })], '"networks.name" must not be one of Mote\'s own names']),
    ...[' ', 'x'.repeat(161), 'a\nb', {}].map(about => ['the sentence ' + JSON.stringify(about).slice(0, 12), [one({ about })], '"networks.about" must be text of at most 160 characters']),
    ...[[], ['share'], ['search', 'search'], 'search', undefined, [null]].map(use => ['the use ' + JSON.stringify(use), [one({ use })], '"networks.use" must list some of: search, browse, fetch'])
  ])('refuses %s', (_, networks, why) => { expect(net(networks).errors).toEqual([why]) })
  it('needs the permission, the level and code', () => {
    expect(net([one()], { permissions: [] }).errors).toEqual(['"networks" needs the "networks" permission'])
    for (const api of [undefined, 9]) expect(net([one()], { api }).errors).toEqual(['networks need "api": 10'])
    const noCode = { main: undefined, files: ['s.json'], contributes: { sources: ['s.json'] }, hosts: ['archive.org'], permissions: ['net', 'networks'] }
    expect(net([one()], noCode).errors.join()).toMatch('permission "networks" needs code: a plugin without "main" can ask only for')
    expect(net([one()], { ...noCode, contributes: { visuals: ['s.json'] }, hosts: [], permissions: ['visuals', 'networks'] }).errors.join()).toMatch('can ask only for "visuals"')
  })
  it('asks again for a new network and a new use, not for other words or fewer uses', () => {
    const m = (...n) => net(n).manifest
    const was = grantOf(m(one({ use: ['search', 'browse'] })))
    expect(was).toEqual({ permissions: ['networks'], hosts: [], networks: [one({ use: ['search', 'browse'] })] })
    expect(grantDiff(was, m(one()))).toEqual({ consent: false, permissions: [], hosts: [], networks: [] })
    expect(grantDiff(was, m(one({ name: 'Other', about: 'New words.' })))).toMatchObject({ consent: false, networks: [{ id: 'example', added: false, use: [], changed: ['name', 'about'] }] })
    expect(grantDiff(was, m(one({ use: ['fetch'] })))).toMatchObject({ consent: true, networks: [{ added: false, use: ['fetch'] }] })
    expect(grantDiff(was, m(one(), one({ id: 'shelf' })))).toMatchObject({ consent: true, networks: [{ id: 'shelf', added: true, use: ['search'], changed: [] }] })
    expect(grantDiff({ permissions: ['networks'], hosts: [] }, m(one())).consent).toBe(true) // the permission alone names none
  })
  it('a plugin without networks is granted, compared and asked as ever, also one stored before there were any', () => {
    const old = validateManifest(base({ permissions: ['ui'] })).manifest; delete old.networks
    expect(grantOf(old)).toEqual({ permissions: ['ui'], hosts: [] })
    expect(grantDiff({ permissions: ['ui'], hosts: [] }, old)).toEqual({ consent: false, permissions: [], hosts: [], networks: [] })
  })
})
