import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { noSettings, fmtDec, overLan, fmtUptime, summary, cacheMeter, settingsModel, parseField, restartPlan, newerRelease, fieldTab, pillTitle, installLine, updateModel, updatePress, updateConfirm, quitPlan, LIMITS, GB, stillQuit, trackerListNote, healthNote, incomingNote, DEFAULT_PEER_PORT, settingFields, meetNote, motesAvailable, motesNote, strangers, motesWhy, doorModel, pairingPlan, pairingFailed } from '../js/bridgeinfo.js'

const info = (o = {}) => ({
  version: '0.5.0', os: 'windows', arch: 'x86_64', uptime: 8040, port: 50123,
  lan: { on: false, address: null, sitePort: 8137 }, persistent: true, cacheLimit: 20e9,
  traffic: { down: 2.5e6, up: 1024, fetched: 3e9, uploaded: 1e6, peers: 12 },
  torrents: { known: 30, loaded: 4, live: 2 },
  settings: { cacheLimit: null, downLimit: null, upLimit: 500000, fetch: true, discover: true, lan: false, dht: true, localDiscovery: true, upload: true, peerLimit: null },
  running: { cacheLimit: null, downLimit: null, upLimit: 500000, fetch: true, discover: true, lan: false, dht: true, localDiscovery: true, upload: true, peerLimit: null },
  locked: [], pending: [],
  live: ['cacheLimit', 'downLimit', 'upLimit', 'fetch', 'discover'],
  atStart: ['lan', 'dht', 'localDiscovery', 'upload', 'peerLimit'],
  ...o
})

describe('fmtDec: the same decimal units as the fields', () => {
  it.each([[0, '0 B'], [-1, '0 B'], [NaN, '0 B'], [Infinity, '0 B'], [999, '999 B'], [1000, '1.0 KB'], [2e6, '2.0 MB'], [20e9, '20.0 GB'], [150e9, '150 GB'], [3e15, '3.0 PB'], [5e18, '5000 PB']])('%s -> %s', (n, out) => expect(fmtDec(n)).toBe(out))
})

describe('overLan', () => {
  it.each([
    [{ protocol: 'http:', hostname: '192.168.1.20' }, true], [{ protocol: 'http:', hostname: '127.0.0.1' }, false],
    [{ protocol: 'https:', hostname: '10.0.0.2' }, false], [{ protocol: 'http:', hostname: 'localhost' }, false],
    [{ protocol: 'http:' }, false], [null, false]
  ])('%o -> %s', (loc, out) => expect(overLan(loc)).toBe(out))
})

describe('noSettings', () => {
  it('names the bridge that holds the folders', () => {
    expect(noSettings(info({ settings: null, persistent: false, heldBy: 32856 }))).toMatch(/^Another bridge \(process 32856\).*Close the other bridge, then restart this one\.$/)
  })
  it('without a known holder: --no-cache or a lost race; or a settings file that could not be kept', () => {
    expect(noSettings(info({ settings: null, persistent: false, heldBy: null }))).toMatch(/--no-cache/)
    expect(noSettings(info({ settings: null, persistent: true }))).toMatch(/settings file/)
    expect(noSettings(info())).toBe(null)
  })
})

describe('fmtUptime', () => {
  it.each([[0, '0 s'], [40, '40 s'], [300, '5 min'], [8040, '2 h 14 min'], [277200, '3 d 5 h'], [-1, ''], [NaN, ''], [undefined, '']])('%s -> %s', (s, out) => expect(fmtUptime(s)).toBe(out))
})

describe('summary', () => {
  it('says what runs where', () => {
    const s = summary(info())
    expect([s.version, s.system, s.uptime, s.address, s.lanLink]).toEqual(['0.5.0', 'windows x64', '2 h 14 min', '127.0.0.1:50123 · this device only', null])
    expect(s.figures.map(f => f.label + ' ' + f.value)).toEqual(['down 2.5 MB/s', 'up 1.0 KB/s', 'peers 12', 'torrents 2 live of 30', 'fetched 3.0 GB', 'sent 1.0 MB'])
  })
  it('in lan mode, the address phones use', () => {
    const s = summary(info({ lan: { on: true, address: '192.168.1.20', sitePort: 8137 }, os: 'plan9', arch: 'aarch64' }))
    expect([s.address, s.lanLink, s.system]).toEqual(['all networks · port 50123', 'http://192.168.1.20:8137', 'plan9 arm64'])
    expect(summary(info({ lan: { on: true, address: '10.0.0.2', sitePort: null } })).lanLink).toBe('http://10.0.0.2')
    expect(summary(info({ lan: { on: true, address: null } })).lanLink).toBe(null)
  })
  it('copes with missing numbers', () => {
    const s = summary({ version: '0.4.0', port: 1 })
    expect(s.figures.map(f => f.value)).toEqual(['0 B/s', '0 B/s', '0', '0', '0 B', '0 B'])
    expect(s.system).toBe('')
  })
})

describe('cacheMeter', () => {
  it('used of limit, warning when nearly full', () => {
    expect(cacheMeter({ cache: { used: 5e9 } }, info())).toEqual({ text: '5.0 GB of 20.0 GB', fraction: 0.25, warn: false })
    expect(cacheMeter({ cache: { used: 19e9 } }, info()).warn).toBe(true)
    expect(cacheMeter({ cache: { used: 30e9 } }, info()).fraction).toBe(1)
    expect(cacheMeter({ cache: { used: 1, limit: 4 } }, info({ cacheLimit: null })).fraction).toBe(0.25)
  })
  it('a temporary cache has no limit', () => {
    expect(cacheMeter({ cache: { used: 1024 } }, info({ persistent: false, cacheLimit: null }))).toEqual({ text: '1.0 KB · deleted when the bridge stops', fraction: null })
    expect(cacheMeter(null, info({ persistent: false })).text).toMatch(/^0 B/)
  })
})

describe('settingsModel', () => {
  // the page draws itself again every 3 s and finds the focus by a key: two links alike would swap it
  it('gives each "more" link a key of its own, also where two lead to one heading', () => {
    const s = { ...info().settings, trackerList: true, health: true, meet: true, incoming: false, fromMotes: true }
    const f = settingsModel(info({ settings: s, fromMotes: { available: true } })).flatMap(g => g.fields).filter(x => x.more)
    expect(f.map(x => x.key)).toEqual(['meet', 'lan', 'fromMotes', 'trackerList', 'health', 'localDiscovery', 'incoming'])
    expect(f.length).toBeGreaterThan(new Set(f.map(x => x.more)).size)
    expect(new Set(f.map(x => x.moreKey)).size).toBe(f.length)
    expect(readFileSync(new URL('../js/app.js', import.meta.url), 'utf8')).toMatch(/docsLink\('more', 'bridge', f\.more, f\.moreKey\)/)
  })
  it('says beside the switch what others learn', () => {
    const f = Object.fromEntries(settingsModel(info({ settings: { ...info().settings, trackerList: true } })).flatMap(g => g.fields).map(x => [x.key, x.help]))
    expect(f.trackerList).toMatch(/GitHub, which has the list, the address/)
    expect(f.localDiscovery).toMatch(/announces your running torrents/)
  })
  it('groups every field with its value as typed, and when it applies', () => {
    const m = settingsModel(info())
    expect(m.map(g => g.id)).toEqual(['storage', 'speed', 'devices', 'peers', 'inout', 'plugins'])
    const f = Object.fromEntries(m.flatMap(g => g.fields).map(x => [x.key, x]))
    expect(Object.keys(f).sort()).toEqual(Object.keys(info().settings).sort())
    expect([f.cacheLimit.input, f.upLimit.input, f.dht.input, f.peerLimit.input]).toEqual(['', '0.5', true, ''])
    expect([f.cacheLimit.note, f.dht.note]).toEqual(['', 'applies at restart'])
    expect(f.lan.restart && !f.fetch.restart).toBe(true)
    expect(f.peerLimit.help).toBe('More finds sources faster; each peer is one connection.')
  })
  it('an empty peer limit says 250 from 0.8.0, and just default before (librqbit then used 128)', () => {
    const empty = version => settingsModel(info({ version })).flatMap(g => g.fields).find(x => x.key === 'peerLimit').empty
    expect(['0.5.0', '0.7.5', '0.8.0', '0.8.1', '0.10.0', '1.0.0'].map(empty)).toEqual(['default', 'default', 'default (250)', 'default (250)', 'default (250)', 'default (250)'])
  })
  it('an empty peer limit says the number the bridge runs with when it reports one', () => {
    const empty = (inEffect, version = '0.8.0') => settingsModel(info({ version, running: { ...info().running, peerLimitInEffect: inEffect } })).flatMap(g => g.fields).find(x => x.key === 'peerLimit').empty
    expect([empty(224), empty(128), empty(250), empty(32, '0.7.5')]).toEqual(['default (224)', 'default (128)', 'default (250)', 'default (32)'])
    // Anything else is not a number of peers: the version rule.
    expect([empty(0), empty(-1), empty(1.5), empty('224'), empty(null), empty(undefined, '0.7.5')]).toEqual(['default (250)', 'default (250)', 'default (250)', 'default (250)', 'default (250)', 'default'])
  })
  it('shows saved values exactly, so they save back unchanged', () => {
    const m = settingsModel(info({ settings: { ...info().settings, cacheLimit: 1234000000, downLimit: 1e9, upLimit: 16384 } }))
    const f = Object.fromEntries(m.flatMap(g => g.fields).map(x => [x.key, x]))
    expect([f.cacheLimit.input, f.downLimit.input, f.upLimit.input]).toEqual(['1.234', '1000', '0.016384'])
    for (const k of ['cacheLimit', 'downLimit', 'upLimit']) expect(parseField(k, f[k].input)).toEqual({ value: f[k].value })
  })
  it('marks pending and locked fields', () => {
    const m = settingsModel(info({ settings: { ...info().settings, lan: true, cacheLimit: 5e10, peerLimit: 40 }, pending: ['peerLimit'], locked: ['lan', 'cacheLimit'] }))
    const f = Object.fromEntries(m.flatMap(g => g.fields).map(x => [x.key, x]))
    expect([f.lan.locked, f.lan.note]).toEqual([true, 'set by --lan when the bridge was started'])
    expect(f.cacheLimit.note).toBe('set by --cache-limit when the bridge was started')
    expect([f.peerLimit.pending, f.peerLimit.note, f.peerLimit.input]).toEqual([true, 'applies when the bridge restarts', '40'])
    expect(f.cacheLimit.input).toBe('50')
  })
  it('start at login: with the program, locked unless installed; left out by bridges before 0.6', () => {
    const s = { ...info().settings, autostart: true }
    const m = settingsModel(info({ settings: s }))
    expect(m.map(g => g.id)).toEqual(['storage', 'startup', 'speed', 'devices', 'peers', 'inout', 'plugins'])
    const a = m[1].fields[0]
    expect([a.key, a.label, a.input, a.locked, a.note, a.restart]).toEqual(['autostart', 'start at login', true, false, '', false])
    expect(a.help).toBe('The bridge starts with this computer, in the background.')
    const l = settingsModel(info({ settings: s, locked: ['autostart'] }))[1].fields[0]
    expect([l.locked, l.note]).toEqual([true, 'needs the installed bridge'])
    expect(settingsModel(info()).some(g => g.id === 'startup')).toBe(false)
    const up = settingsModel(info()).flatMap(g => g.fields).find(f => f.key === 'upload')
    expect(up.help).toMatch(/^Only while a torrent is fetching\./)
  })
  it('the public tracker list (0.8.0): a switch after dht, applied at once, saying what it costs and how it stands', () => {
    const s = { ...info().settings, trackerList: true }
    const tl = { on: true, entries: 20, onList: 19, perTorrent: 8, age: 3 * 3600 + 120 }
    const field = o => settingsModel(info({ settings: s, ...o })).flatMap(g => g.fields).find(f => f.key === 'trackerList')
    const net = settingsModel(info({ settings: s })).find(g => g.id === 'peers').fields.map(f => f.key)
    expect(net.slice(0, 2)).toEqual(['dht', 'trackerList'])
    const f = field({ trackerList: tl })
    expect([f.label, f.kind, f.input, f.restart, f.locked]).toEqual(['public tracker list', 'toggle', true, false, false])
    expect(f.help).toBe('Finds more peers. The trackers see this computer’s address and the torrent (never a private one); GitHub, which has the list, the address.')
    expect(f.more).toBe('finding-peers')
    expect(f.note).toBe('checked 3 h ago · 19 on the list, up to 8 a torrent')
    expect(field({ trackerList: { ...tl, on: false } }).note).toBe('off')
    expect(field({}).note).toBe('')
    expect(parseField('trackerList', false)).toEqual({ value: false })
    expect(parseField('trackerList', 'off')).toEqual({ error: 'on or off' })
    // a bridge before 0.8.0 has no such setting: not drawn
    expect(settingsModel(info()).flatMap(g => g.fields).some(f => f.key === 'trackerList')).toBe(false)
  })
  it('trackerListNote: in words from numbers only, never "in use"', () => {
    const n = o => trackerListNote({ trackerList: { on: true, entries: 20, onList: 1, perTorrent: 8, age: 120, ...o } })
    expect(n()).toBe('checked 2 min ago · 1 on the list, up to 8 a torrent')
    expect(n({ age: 30 })).toBe('checked just now · 1 on the list, up to 8 a torrent')
    expect(n({ age: 90000, onList: 19 })).toBe('checked 1 d ago · 19 on the list, up to 8 a torrent')
    expect(n({ age: 600, onList: 0 })).toBe('checked 10 min ago · none on the list yet (each waits 20 h)')
    expect(n({ age: 600, onList: 'x', perTorrent: 'y' })).toBe('checked 10 min ago · none on the list yet (each waits 20 h)')
    expect(n({ perTorrent: 6 })).toBe('checked 2 min ago · 1 on the list, up to 6 a torrent')
    expect(n({ perTorrent: 0 })).toBe('checked 2 min ago · 1 on the list, up to 8 a torrent')
    for (const age of [null, undefined, -1, 1.5, '60']) expect(n({ age })).toBe('not checked yet')
    expect(n({ on: false })).toBe('off')
    for (const i of [{}, null, { trackerList: null }, { trackerList: 'on' }]) expect(trackerListNote(i)).toBe('')
    expect(n({ age: 600, onList: 3 })).not.toMatch(/in use/)
  })
  it('stream health: a switch after the tracker list, live, with how the trackers answer as its note', () => {
    const s = { ...info().settings, trackerList: true, health: true }
    const health = { on: true, trackers: { usable: 11, answering: 9 }, peak: 11744051 }
    const field = settingsModel(info({ settings: s, running: s, health })).flatMap(g => g.fields).find(f => f.key === 'health')
    expect(field).toMatchObject({ label: 'stream health', kind: 'toggle', restart: false, note: '9 of 11 trackers answering · fetched at up to 11.7 MB/s on this connection' })
    const keys = settingsModel(info({ settings: s, running: s })).find(g => g.id === 'peers').fields.map(f => f.key)
    expect(keys.indexOf('health')).toBe(keys.indexOf('trackerList') + 1)
    expect(parseField('health', false)).toEqual({ value: false })
    expect(parseField('health', 'off')).toEqual({ error: 'on or off' })
    // a bridge without the setting: not drawn
    expect(settingsModel(info()).flatMap(g => g.fields).some(f => f.key === 'health')).toBe(false)
  })
  it('healthNote: numbers only, in words; nothing when off or not said', () => {
    const n = o => healthNote({ health: { on: true, trackers: { usable: 5, answering: 4 }, peak: null, ...o } })
    expect(n()).toBe('4 of 5 trackers answering')
    expect(n({ trackers: { usable: 1, answering: 1 } })).toBe('1 of 1 tracker answering')
    expect(n({ trackers: { usable: 3, answering: 9 } })).toBe('3 of 3 trackers answering') // never more answering than usable
    expect(n({ trackers: { usable: 0, answering: 0 } })).toBe('no usable tracker yet')
    expect(n({ trackers: 'x' })).toBe('no usable tracker yet')
    expect(n({ trackers: { usable: -2, answering: 1.5 } })).toBe('no usable tracker yet')
    expect(n({ peak: 2e6 })).toBe('4 of 5 trackers answering · fetched at up to 2.0 MB/s on this connection')
    expect(n({ peak: -1 })).toBe('4 of 5 trackers answering')
    expect(n({ on: false })).toBe('')
    for (const i of [{}, null, { health: null }, { health: 'on' }]) expect(healthNote(i)).toBe('')
  })
  it('incoming connections (0.8.0): a switch and then its port, both at restart, saying what they open', () => {
    const s = { ...info().settings, incoming: false, peerPort: null }
    const atStart = [...info().atStart, 'incoming', 'peerPort']
    const fields = o => Object.fromEntries(settingsModel(info({ settings: s, running: s, atStart, ...o })).flatMap(g => g.fields).map(x => [x.key, x]))
    const net = settingsModel(info({ settings: s, atStart })).find(g => g.id === 'inout').fields.map(f => f.key)
    expect(net).toEqual(['upload', 'incoming', 'peerPort'])
    const f = fields()
    expect([f.incoming.label, f.incoming.kind, f.incoming.input, f.incoming.restart, f.incoming.note]).toEqual(['incoming connections', 'toggle', false, true, 'applies at restart'])
    expect(f.incoming.help).toBe('Lets peers on the internet connect to this computer; they can learn which torrents run here. Needs the port below forwarded.')
    expect([f.peerPort.label, f.peerPort.kind, f.peerPort.empty, f.peerPort.input, f.peerPort.restart, f.peerPort.note]).toEqual(['incoming port', 'count', 'default (6684)', '', true, 'applies at restart'])
    expect(f.peerPort.help).toBe('The TCP port your router or VPN forwards to this computer.')
    expect(fields({ settings: { ...s, peerPort: 50000 } }).peerPort.input).toBe('50000')
    // the local discovery words no longer claim an announce it does not make while nothing listens
    expect(f.localDiscovery.help).toBe('Finds peers on this network. With incoming connections on, it also announces your running torrents to it.')
    // how it stands this run, on the switch: while it is not pending
    const on = { ...s, incoming: true }
    const g = fields({ settings: on, running: on, incoming: { on: true, port: 6684, listening: true, peers: 2, reached: true } })
    expect([g.incoming.note, g.peerPort.note]).toEqual(['listening on port 6684 · 2 peers connected in', 'applies at restart'])
    const p = fields({ settings: { ...on, incoming: false }, running: on, pending: ['incoming'], incoming: { on: true, port: 6684, listening: true, peers: 2, reached: true } })
    expect(p.incoming.note).toBe('applies when the bridge restarts')
    // a bridge before 0.8.0: neither drawn
    const old = settingsModel(info()).flatMap(x => x.fields).map(x => x.key)
    expect(old.includes('incoming') || old.includes('peerPort')).toBe(false)
  })
  it('incomingNote: each state in words, from numbers and booleans only', () => {
    const n = (o, running) => incomingNote({ running, incoming: { on: true, port: 6684, listening: true, peers: 0, reached: false, ...o } })
    expect(n({ peers: 3 })).toBe('listening on port 6684 · 3 peers connected in')
    expect(n({ peers: 1, port: 50000 })).toBe('listening on port 50000 · 1 peer connected in')
    expect(n()).toBe('listening on port 6684 · no peer has connected in yet; the port may not be reachable')
    expect(n({ reached: true })).toBe('listening on port 6684 · none connected in now')
    for (const peers of [-1, 1.5, '3', null, undefined]) expect(n({ peers })).toBe('listening on port 6684 · no peer has connected in yet; the port may not be reachable')
    expect(n({ reached: 'yes' })).toBe('listening on port 6684 · no peer has connected in yet; the port may not be reachable')
    // could not listen: the port it asked for (no port from the listener)
    expect(n({ listening: false, port: null })).toBe('could not listen on port 6684; outbound only until the bridge restarts')
    expect(n({ listening: false, port: null }, { peerPort: 50000 })).toBe('could not listen on port 50000; outbound only until the bridge restarts')
    expect(n({ listening: false, port: null }, { peerPort: '50000' })).toBe('could not listen on port 6684; outbound only until the bridge restarts')
    // off, and an older bridge without the object: nothing
    expect(n({ on: false })).toBe('')
    for (const i of [{}, null, undefined, { incoming: null }, { incoming: true }, { incoming: 'on' }]) expect(incomingNote(i)).toBe('')
  })
  it('none without settings (--no-cache, or an older bridge)', () => {
    expect(settingsModel(info({ settings: null }))).toBe(null)
    expect(settingsModel(null)).toBe(null)
    expect(settingsModel({ settings: { cacheLimit: null } })[0].fields[0].restart).toBe(false)
    expect(settingsModel({ settings: {} })).toEqual([])
  })
})

describe('parseField', () => {
  it('reads sizes in GB, speeds in MB/s, counts and toggles', () => {
    expect(parseField('cacheLimit', '50')).toEqual({ value: 50 * GB })
    expect(parseField('cacheLimit', ' 0,5 ')).toEqual({ value: 0.5 * GB })
    expect(parseField('downLimit', '1.5')).toEqual({ value: 1_500_000 })
    expect(parseField('peerLimit', '80')).toEqual({ value: 80 })
    expect(parseField('peerPort', '50000')).toEqual({ value: 50000 })
    expect(parseField('peerPort', '1024')).toEqual({ value: 1024 })
    expect(parseField('peerPort', '65535')).toEqual({ value: 65535 })
    expect(parseField('peerPort', '')).toEqual({ value: null })
    expect(parseField('incoming', true)).toEqual({ value: true })
    expect(parseField('dht', false)).toEqual({ value: false })
    expect(parseField('upLimit', '')).toEqual({ value: null })
    expect(parseField('cacheLimit', null)).toEqual({ value: null })
  })
  it('says what is wrong, with the same bounds as the bridge', () => {
    expect(parseField('cacheLimit', '0.4')).toEqual({ error: 'at least 500 MB' })
    expect(parseField('downLimit', '0.01')).toEqual({ error: 'at least 0.02 MB/s' })
    expect(parseField('upLimit', '5000')).toEqual({ error: 'at most 1000 MB/s' })
    expect(parseField('peerLimit', '4')).toEqual({ error: 'at least 5' })
    expect(parseField('peerLimit', '501')).toEqual({ error: 'at most 500' })
    expect(parseField('peerLimit', '5.5')).toEqual({ error: 'a whole number' })
    expect(parseField('peerPort', '0')).toEqual({ error: 'at least 1024' })
    expect(parseField('peerPort', '1023')).toEqual({ error: 'at least 1024' })
    expect(parseField('peerPort', '65536')).toEqual({ error: 'at most 65535' })
    expect(parseField('peerPort', '6684.5')).toEqual({ error: 'a whole number' })
    expect(parseField('incoming', 'on')).toEqual({ error: 'on or off' })
    expect(parseField('cacheLimit', '1e3')).toEqual({ error: 'a number, or leave it empty' })
    expect(parseField('cacheLimit', '-1')).toEqual({ error: 'a number, or leave it empty' })
    expect(parseField('cacheLimit', '2000000')).toEqual({ error: 'at most 1125899.91 GB' })
    expect(parseField('dht', 'yes')).toEqual({ error: 'on or off' })
    expect(parseField('cacheDir', 'C:\\')).toEqual({ error: 'unknown setting' })
  })
  it('bounds match the bridge (bridge/src/settings.rs)', () => {
    expect(LIMITS).toEqual({ cacheLimit: { min: 500000000, max: 2 ** 50 }, downLimit: { min: 16384, max: 1e9 }, upLimit: { min: 16384, max: 1e9 }, peerLimit: { min: 5, max: 500 }, peerPort: { min: 1024, max: 65535 } })
    expect(DEFAULT_PEER_PORT).toBe(6684)
  })
})

describe('restartPlan', () => {
  it('lists what changes and warns when LAN mode turns on', () => {
    const r = restartPlan(info({ pending: ['lan', 'peerLimit'], settings: { ...info().settings, lan: true } }))
    expect(r.changes).toBe('It starts again with: lan mode, peers per torrent.')
    expect(r.warning).toMatch(/any device on this network/)
    expect(r.effect).toMatch(/stays paired/)
  })
  it('a device on the network that turns LAN mode off is told it will lose the bridge', () => {
    const off = info({ pending: ['lan'], settings: { ...info().settings, lan: false } })
    const r = restartPlan(off, { remote: true })
    expect([r.cutOff, /loses the bridge/.test(r.warning), /own computer/.test(r.effect)]).toEqual([true, true, true])
    expect(restartPlan(off).cutOff).toBe(false)
    expect(restartPlan(info({ pending: ['dht'] }), { remote: true }).cutOff).toBe(false)
  })
  it('warns when incoming connections turn on, or move to another port, naming the port', () => {
    const s = { ...info().settings, incoming: true, peerPort: null }
    const want = 'Incoming connections will be on: this computer will accept connections from the internet on port 6684.'
    expect(restartPlan(info({ pending: ['incoming'], settings: s })).warning).toBe(want)
    expect(restartPlan(info({ pending: ['peerPort'], settings: { ...s, peerPort: 50000 } })).warning).toBe('Incoming connections will be on: this computer will accept connections from the internet on port 50000.')
    expect(restartPlan(info({ pending: ['incoming'], settings: s })).changes).toBe('It starts again with: incoming connections.')
    // turned off, or a port set while off, or not pending: no warning
    expect(restartPlan(info({ pending: ['incoming'], settings: { ...s, incoming: false } })).warning).toBe(null)
    expect(restartPlan(info({ pending: ['peerPort'], settings: { ...s, incoming: false, peerPort: 50000 } })).warning).toBe(null)
    expect(restartPlan(info({ pending: ['dht'], settings: s })).warning).toBe(null)
    // with LAN mode turning on too: both said
    const both = restartPlan(info({ pending: ['lan', 'incoming'], settings: { ...s, lan: true } }))
    expect(both.warning).toBe('LAN mode will be on: any device on this network that has the bridge’s link can use it. ' + want)
  })
  it('no warning when LAN mode turns off, or nothing waits', () => {
    expect(restartPlan(info({ pending: ['lan'], settings: { ...info().settings, lan: false } })).warning).toBe(null)
    expect(restartPlan(info()).changes).toMatch(/^Nothing waits/)
    expect(restartPlan({ pending: ['odd'] }).changes).toBe('It starts again with: odd.')
  })
})

describe('newerRelease', () => {
  it.each([
    ['0.4.0', 'bridge-v0.5.0', true], ['0.4.0', 'bridge-v0.4.1', true], ['0.4.0', 'bridge-v1.0.0', true],
    ['0.5.0', 'bridge-v0.5.0', false], ['0.5.0', 'bridge-v0.4.9', false], ['0.10.0', 'bridge-v0.9.0', false],
    ['0.4.0', 'v0.5.0', false], ['0.4.0', null, false], [undefined, 'bridge-v1.0.0', false]
  ])('%s vs %s', (v, t, out) => expect(newerRelease(v, t)).toBe(out))
})

describe('pillTitle', () => {
  it('a short line', () => {
    expect(pillTitle(info())).toBe('Bridge 0.5.0 · running 2 h 14 min · 12 peers')
    expect(pillTitle(null)).toBe('Bridge: TCP peers, trackers and the DHT')
  })
})

describe('installLine', () => {
  it('says where the program runs from', () => {
    expect(installLine(info({ install: { state: 'installed', path: 'C:\\Users\\u\\AppData\\Local\\Programs\\mote\\mote-bridge.exe' } }))).toBe('installed · C:\\Users\\u\\AppData\\Local\\Programs\\mote\\mote-bridge.exe')
    expect(installLine(info({ install: { state: 'portable', path: '/tmp/mote-bridge' } }))).toBe('not installed · runs from /tmp/mote-bridge')
    expect(installLine(info({ install: { state: 'dev', path: 'x' } }))).toBe('development build')
    expect(installLine(info({ install: { state: 'unsupported', path: '/data/mote-bridge' } }))).toBe('runs from /data/mote-bridge · this system has no install')
    expect(installLine(info())).toBe(null)
    expect(installLine(null)).toBe(null)
  })
})

describe('updatePress', () => {
  const u = (o = {}) => ({ can: true, why: null, phase: 'idle', found: null, result: null, error: null, ...o })
  it.each([
    ['idle', info({ version: '0.10.2', update: u() }), undefined, 'ask'],
    ['the latest', info({ update: u({ result: 'latest' }) }), undefined, 'ask'],
    ['failed', info({ update: u({ phase: 'failed' }) }), undefined, 'ask'],
    ['checking', info({ update: u({ phase: 'checking' }) }), undefined, 'row'],
    ['downloading', info({ update: u({ phase: 'downloading', found: '0.11.0' }) }), undefined, 'row'],
    ['ready', info({ update: u({ phase: 'ready', found: '0.11.0' }) }), undefined, 'row'],
    ['restarting', info({ update: u({ phase: 'restarting' }) }), undefined, 'row'],
    ['cannot update itself', info({ update: u({ can: false, why: 'not installed' }) }), undefined, 'row'],
    ['before 0.6', info(), undefined, 'row'],
    ['nothing said', null, undefined, 'row'],
    ['part of the app', info({ install: { state: 'embedded' }, update: u() }), undefined, 'row'],
    ['the page inside the app', info({ update: u() }), { app: true }, 'row']
  ])('%s -> %s', (name, i, opts, out) => expect(updatePress(i, opts)).toBe(out))
})

describe('updateModel', () => {
  const u = (o = {}) => ({ can: true, why: null, phase: 'idle', found: null, result: null, error: null, received: 0, total: 0, ...o })
  const m = (o, opts) => updateModel(info({ version: '0.6.0', update: u(o) }), opts)
  it('a bridge that cannot update says why, and offers no button', () => {
    expect(m({ can: false, why: 'not installed' })).toMatchObject({ action: null, text: 'This bridge is not installed, so it cannot update itself. Start it once without flags.' })
    expect(m({ can: false, why: 'development build' }).text).toMatch(/development build/)
    expect(m({ can: false, why: 'no release key' }).text).toMatch(/no release key/)
    expect(m({ can: false, why: 'unsupported system' }).text).toMatch(/release page/)
    expect(m({ can: false, why: 'no data directory' }).text).toMatch(/Another bridge/)
    expect(m({ can: false, why: 'something new' }).text).toBe('something new')
    expect(m({ can: false, why: null }).text).toBe('')
    expect(updateModel(info())).toBe(null)
  })
  it('idle: check, or update to the release the page found', () => {
    expect(m()).toMatchObject({ action: 'update', label: 'check for updates', text: '' })
    expect(m({}, { latest: { tag: 'bridge-v0.6.1', newer: true } })).toMatchObject({ action: 'update', label: 'update to 0.6.1', text: 'bridge 0.6.1 is out' })
    expect(m({}, { latest: { tag: 'bridge-v0.6.0', newer: false } }).label).toBe('check for updates')
    expect(m({ result: 'latest' }).text).toBe('0.6.0 is the latest')
    expect(m({}, { mem: { to: '0.6.0' } }).text).toBe('updated to 0.6.0')
    expect(m({}, { mem: { to: '0.6.1' } }).text).toBe('')
  })
  it('every phase in words', () => {
    expect(m({ phase: 'checking' })).toMatchObject({ text: 'checking…', busy: true, action: null })
    expect(m({ phase: 'downloading', found: '0.6.1', received: 4.2e6, total: 9.8e6 }).text).toBe('downloading 0.6.1 · 4.2 of 9.8 MB')
    expect(m({ phase: 'downloading', found: '0.6.1' }).text).toBe('downloading 0.6.1')
    expect(m({ phase: 'verifying' }).text).toBe('checking the signature…')
    expect(m({ phase: 'ready', found: '0.6.1' })).toMatchObject({ text: 'ready · restarts when playback stops', action: 'now', label: 'update now', busy: false })
    expect(m({ phase: 'restarting' })).toMatchObject({ text: 'restarting…', busy: true })
  })
  it('failures say nothing was changed', () => {
    expect(m({ phase: 'failed', error: 'network' }).text).toBe('Could not reach GitHub.')
    expect(m({ phase: 'failed', error: 'signature' }).text).toBe('Not signed by Mote. Nothing was changed.')
    expect(m({ phase: 'failed', error: 'replace' }).text).toBe('Could not replace the program. Nothing was changed.')
    expect(m({ phase: 'failed', error: 'system' }).text).toMatch(/no build for this system/)
    expect(m({ phase: 'failed', error: 'odd' })).toMatchObject({ text: 'The update failed. Nothing was changed.', action: 'update', label: 'try again' })
  })
  it('the dialog', () => {
    expect(updateConfirm()).toEqual({ title: 'update the bridge?', body: 'Playback pauses for a few seconds. This page stays paired.' })
  })
})

describe('quitPlan', () => {
  it('says whether it comes back at login', () => {
    expect(quitPlan(info({ install: { state: 'installed', autostart: { supported: true, on: true } } })).body).toBe('It starts again at login.')
    expect(quitPlan(info({ install: { state: 'installed', autostart: { supported: true, on: false } } })).body).toBe('Start it again yourself.')
    expect(quitPlan(info({ install: { state: 'portable', autostart: { on: true } } })).body).toBe('Start it again yourself.')
    expect(quitPlan(null)).toEqual({ title: 'quit the bridge?', body: 'Start it again yourself.', gone: 'The bridge has quit. Start it again yourself.' })
  })
})

describe('stillQuit', () => {
  it('a last answer from the bridge that quit does not bring it back; another process does', () => {
    expect(stillQuit(4120, { pid: 4120 })).toBe(true)
    expect(stillQuit(4120, { pid: 4121 })).toBe(false)
    expect(stillQuit(true, { pid: 4120 })).toBe(false)
    expect(stillQuit(null, { pid: 4120 })).toBe(false)
    expect(stillQuit(null, {})).toBe(false)
  })
})

describe('settingFields: every field the form can show (docs/bridge.md names each label)', () => {
  it('lists the form\'s fields in its order, with their groups and labels', () => {
    const all = Object.fromEntries(settingFields().map(f => [f.key, null]))
    const model = settingsModel(info({ settings: all, fromMotes: { available: true } }))
    expect(settingFields()).toEqual(model.flatMap(g => g.fields.map(f => ({ key: f.key, tab: g.tab, group: g.label, label: f.label, more: f.more ?? null }))))
    expect(settingFields().map(f => f.key)).toEqual(expect.arrayContaining(['cacheLimit', 'trackerList', 'incoming', 'peerPort', 'autostart']))
  })
  it('each of the eighteen is on exactly one settings tab', () => {
    const on = tab => settingFields().filter(f => f.tab === tab).map(f => f.key)
    expect(on('bridge')).toEqual(['cacheLimit', 'autostart'])
    expect(on('network')).toEqual(['downLimit', 'upLimit', 'discover', 'meet', 'lan', 'fromMotes', 'sharePlugins', 'dht', 'trackerList', 'health', 'localDiscovery', 'peerLimit', 'upload', 'incoming', 'peerPort'])
    expect(on('plugins')).toEqual(['fetch'])
    const keys = settingFields().map(f => f.key)
    expect([keys.length, new Set(keys).size]).toEqual([18, 18])
    for (const f of settingFields()) expect(fieldTab(f.key), f.key).toBe(f.tab)
    expect(fieldTab('nope')).toBeNull()
  })
  it('a hint is short, and says more elsewhere when it leaves something out', () => {
    const m = settingsModel(info({ settings: Object.fromEntries(settingFields().map(f => [f.key, null])), fromMotes: { available: true } }))
    for (const f of m.flatMap(g => g.fields)) expect(f.help.length, f.key).toBeLessThanOrEqual(140)
  })
})

describe('playing from your other Motes (0.9 `fromMotes`)', () => {
  const motes = (o = {}) => ({ on: false, available: true, why: null, listening: false, connections: 0, attached: 0, pieces: 0, bytes: 0, failed: 0, ...o })
  const field = i => settingsModel(i)?.flatMap(g => g.fields).find(f => f.key === 'fromMotes')
  const with0_9 = (m, on = false, o = {}) => info({ settings: { ...info().settings, fromMotes: on }, running: { ...info().running, fromMotes: on }, fromMotes: m, ...o })
  it('motesAvailable: true, false, or null for a bridge that does not say', () => {
    expect(motesAvailable(with0_9(motes()))).toBe(true)
    expect(motesAvailable(with0_9(motes({ available: false, why: 'owner-unknown' })))).toBe(false)
    for (const m of [undefined, null, {}, { available: 'yes' }, [true], true]) expect(motesAvailable(info({ fromMotes: m })), JSON.stringify(m)).toBe(null)
  })
  it('a switch where it works, among the other devices, with what came from them', () => {
    const f = field(with0_9(motes({ on: true, bytes: 2.5e9, attached: 2, failed: 1 }), true))
    expect(f).toMatchObject({ kind: 'toggle', label: 'play from your other Motes', input: true, running: true, locked: false })
    expect(f.figures, 'a line of its own').toBe('2.5 GB from them since the bridge started · 2 torrents they can give now · 1 request not answered')
    expect(f.note).toBe('')
    expect(f.help).toMatch(/Peers may learn that a Mote is here\./)
    expect(f.help).toMatch(/Never for private torrents\.$/)
    expect(settingsModel(with0_9(motes())).find(g => g.fields.some(x => x.key === 'fromMotes')).label).toBe('other devices')
    expect(field(with0_9(motes())).figures).toBe('')
    expect(settingsModel(with0_9(motes({ on: true, bytes: 9e9 }), true)).flatMap(g => g.fields).filter(x => 'figures' in x).map(x => x.key), 'only this switch').toEqual(['fromMotes'])
    expect(field(with0_9(motes())).help).not.toMatch(/relay|shim|peer id|loopback/i)
  })
  it('where it cannot work: one line saying why, no switch', () => {
    const f = field(with0_9(motes({ available: false, why: 'owner-unknown' }), false, { locked: ['fromMotes'] }))
    expect(f).toEqual({ key: 'fromMotes', label: 'play from your other Motes', kind: 'line', note: expect.stringContaining('cannot tell which program connects') })
    expect(field(with0_9(motes({ available: false, why: 'something-new' })))).toMatchObject({ kind: 'line', note: 'Playing from your other Motes is not available on this computer.' })
    for (const why of ['constructor', '__proto__', 'toString', 'hasOwnProperty', null, 7, ['owner-unknown']]) {
      expect(motesWhy(why), String(why)).toBe('Playing from your other Motes is not available on this computer.')
      expect(field(with0_9(motes({ available: false, why }))).note, String(why)).toBe('Playing from your other Motes is not available on this computer.')
    }
    expect(motesWhy('owner-unknown')).toMatch(/cannot tell which program/)
  })
  it('an older bridge: nothing drawn, and a bridge that reports the setting but not the feature is left alone', () => {
    expect(field(info())).toBe(undefined)
    expect(field(info({ settings: { ...info().settings, fromMotes: false } })), 'no fromMotes object').toBe(undefined)
    expect(field(info({ fromMotes: motes() })), 'no saved setting').toBe(undefined)
  })
  it('motesNote: numbers only, nothing while off', () => {
    expect(motesNote(info({ fromMotes: motes({ on: false, bytes: 5e6 }) }))).toBe('')
    expect(motesNote(info({ fromMotes: motes({ on: true }) }))).toBe('')
    expect(motesNote(info({ fromMotes: motes({ on: true, bytes: 5e6, attached: 1 }) }))).toBe('5.0 MB from them since the bridge started · 1 torrent they can give now')
    expect(motesNote(info({ fromMotes: motes({ on: true, bytes: -3, attached: 1.5, failed: '2' }) }))).toBe('')
    expect(motesNote(info())).toBe('')
  })
  it('the switch saves a boolean, like any toggle', () => {
    expect(parseField('fromMotes', true)).toEqual({ value: true })
    expect(parseField('fromMotes', 'on')).toEqual({ error: 'on or off' })
  })
  it('strangers: the bridge\'s links to your other Motes are not counted as peers', () => {
    expect(strangers(info())).toBe(12)
    expect(strangers(info({ fromMotes: motes({ connections: 2 }) }))).toBe(10)
    expect(strangers(info({ traffic: { peers: 1 }, fromMotes: motes({ connections: 3 }) }))).toBe(0)
    expect(strangers(info({ fromMotes: motes({ connections: -1 }) }))).toBe(12)
    expect(strangers({})).toBe(0)
    expect(summary(info({ fromMotes: motes({ connections: 2 }) })).figures.find(f => f.label === 'peers').value).toBe('10')
    expect(pillTitle(info({ fromMotes: motes({ connections: 2 }) }))).toMatch(/10 peers$/)
  })
})

describe('the meeting point', () => {
  const at = (meet, on = true) => ({ settings: { meet: on }, meet })
  it('says how it stands', () => {
    expect(meetNote(null)).toBe('')
    expect(meetNote({ meet: null })).toBe('')
    expect(meetNote(at({ on: false, port: null }))).toBe('')
    expect(meetNote(at({ on: true, port: null, waiting: 'port' }))).toContain('another program uses its port')
    expect(meetNote(at({ on: true, port: 6683, waiting: 'network' }))).toBe('waiting until this computer is on a network')
    expect(meetNote(at({ on: true, port: null, waiting: null }))).toBe('starting')
    expect(meetNote(at({ on: true, port: 6683, waiting: null, heard: null }))).toBe('answering on UDP port 6683 · no other device has asked yet')
    expect(meetNote(at({ on: true, port: 6683, heard: 5 }))).toContain('a device last asked just now')
    expect(meetNote(at({ on: true, port: 6683, heard: 300 }))).toContain('a device last asked 5 min ago')
  })
  it('is a setting only with a bridge that has it', () => {
    const keys = i => settingsModel(i).flatMap(g => g.fields.map(f => f.key))
    expect(keys(at({ on: true, port: 6683 }))).toEqual(['meet'])
    expect(settingsModel(at({ on: true, port: 6683 }))[0].fields[0].note).toContain('UDP port 6683')
    expect(keys({ settings: { dht: true } })).toEqual(['dht'])
  })
})

describe('browsers that connect by themselves', () => {
  const door = more => ({ door: { on: true, open: true, port: 16683, inUse: [], why: null, told: true, last: [], unreadable: null, ...more } })
  it('no control for an older bridge or one that never opens a door', () => {
    for (const info of [null, {}, { door: null }, { door: [] }, { door: { open: true } }]) expect(doorModel(info, 0)).toBeNull()
  })
  it('on, off, and how it stands', () => {
    expect(doorModel(door(), 1000)).toMatchObject({ on: true, lines: [], again: false, out: false })
    expect(doorModel(door({ last: [400, 820] }), 1000).lines).toEqual(['browsers connected by themselves: 2, last 3 min ago'])
    expect(doorModel(door({ last: [1, 2, 3, 4, 5, 6, 7, 999] }), 1000).lines).toEqual(['browsers connected by themselves: 8 or more, last just now'])
    expect(doorModel(door({ on: false, open: false }), 0)).toMatchObject({ on: false, out: true, lines: ['Browsers that are already connected stay connected.'] })
    expect(doorModel(door({ open: false }), 0)).toMatchObject({ lines: [], again: false })
    expect(doorModel(door({ open: false, why: 'untold', told: false }), 0).lines[0]).toMatch(/notice/)
  })
  it('ports in use, and files that could not be read', () => {
    const none = doorModel(door({ open: false, why: 'ports', inUse: [16683, 21683, 26683] }), 0)
    expect([none.again, none.lines.length]).toEqual([true, 4])
    expect(doorModel(door({ port: 21683, inUse: [16683, 'x'] }), 0).lines).toEqual(['Port 16683 was in use by another program. That can be the Mote bridge of another user of this computer.'])
    expect(doorModel(door({ on: false, open: false, unreadable: 'door.json' }), 0).lines[0]).toMatch(/off until you turn it on/)
    expect(doorModel(door({ open: false, unreadable: 'settings.json' }), 0).lines[0]).toMatch(/until it starts again/)
  })
  it('a new pairing: today’s words for a bridge without a door', () => {
    for (const info of [null, {}, { door: null }]) {
      const p = pairingPlan(info, true)
      expect(p).toEqual({ lines: ['Every page paired with this bridge, this one included, loses it. Use this if the bridge’s link reached someone it should not have.', 'The bridge restarts and opens its new pairing link on its own computer.'], out: false, back: false, after: 'The bridge has a new pairing link. Open it from the bridge’s computer to pair this page again.' })
    }
  })
  it('a new pairing with a door: what goes, what stays, who comes back', () => {
    const open = pairingPlan(door(), true)
    expect([open.out, open.back]).toEqual([true, true])
    expect(open.lines[0]).toMatch(/Sharing links, paired Motes and remotes stay: unlink those under devices/)
    expect(open.lines[1]).toBe('This page connects again by itself; other browsers on this computer ask once before they do.')
    expect(open.lines[2]).toMatch(/The new link opens in your default browser/)
    const else_ = pairingPlan(door(), false) // Mote's first address: no link opens, and it cannot ask
    expect(else_.back).toBe(false)
    expect(else_.lines[1]).toMatch(/it opens the link/); expect(else_.after).toMatch(/it opens the link/)
    const shut = pairingPlan(door({ open: false }), true)
    expect([shut.out, shut.back, shut.lines[1]]).toEqual([true, false, pairingPlan(null, true).lines[1]])
    expect(pairingFailed('No.', false)).toBe('No.')
    expect(pairingFailed('No.', true)).toMatch(/^No\. The pairing is the old one, but/)
  })
})
