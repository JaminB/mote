// mote.health.check end to end (package -> runtime -> channel -> API table -> fakes), and its pure parts:
// which torrents a plugin may ask about, the budget, what it is told and what it never is.
import { describe, it, expect, afterEach } from 'vitest'
import { runPlugin, fakeDeps } from './pluginkit.js'
import { buildApi, createReturned, noteResults, noteView, BUDGETS, API_LIMITS } from '../js/plugin-api.js'
import { validateManifest } from '../js/plugin-manifest.js'
import { createPluginStore } from '../js/plugin-store.js'
import { score, pluginView, needOfEntry, K } from '../js/health.js'
import { encodeLink } from '../js/codec.js'

const A = 'a'.repeat(40) // listed by the plugin
const B = 'b'.repeat(40) // listed by the plugin
const F = 'f'.repeat(40) // never listed: a stranger's
const L = 'c'.repeat(40) // in the library only
const OWN = 'd'.repeat(40) // listed with the plugin's own tracker
const OWN_TRACKER = 'udp://tracker.example.org:6969/announce'
const fresh = (s, l, n = 3) => ({ state: 'fresh', s, l, c: 5, n, age: 30, dht: null, own: { peak: 2e6, peers: 9, secs: 400, age: 3600 } })

const manifest = (over = {}) => ({
  mote: 1,
  id: 'org.example.health',
  name: 'Health test',
  version: '1.0.0',
  description: 'test',
  author: 'me',
  license: 'MIT',
  main: 'main.js',
  files: ['main.js'],
  api: 3,
  permissions: ['search', 'health'],
  contributes: { search: [{ id: 's', label: 'results' }] },
  ...over
})
const MAIN = `
module.exports = {
  search: () => ({ items: [
    { title: 'Alpha Field', magnet: 'magnet:?xt=urn:btih:${A}&dn=Alpha%20Field' },
    { title: 'Bravo Hill', magnet: '${B}' },
    { title: 'Own Tracker Row', magnet: 'magnet:?xt=urn:btih:${OWN}&tr=' + encodeURIComponent('${OWN_TRACKER}') }
  ] }),
  // the error's code reaches the plugin: say it in the message the host passes on
  check: list => mote.health.check(list).catch(e => { throw new Error(e.code + ': ' + e.message) })
}`
const files = over => ({ 'plugin.json': manifest(over), 'main.js': MAIN })

let run
afterEach(() => run?.close())

async function started (over, deps = fakeDeps()) {
  run = await runPlugin(files(over), { deps })
  await run.search()
  return run
}

describe('mote.health.check: what a plugin is told', () => {
  it('scores the torrents it listed, with counts and age, and never this connection or the bridge\'s own measurements', async () => {
    const deps = fakeDeps()
    deps.healthFacts = { [A]: fresh(140, 12), [B]: { state: 'pending', age: 0, dht: null, own: null } }
    await started({}, deps)
    const got = await run.call('check', [A, 'magnet:?xt=urn:btih:' + B + '&dn=x'])
    const want = score({ ...deps.healthFacts[A], own: null }, {}, K.NEED_DEFAULT)
    expect(got).toEqual([
      { h: A, score: want.score, band: want.band, seeders: 140, leechers: 12, age: 0 }, // the plugin's first ask: age 0
      { h: B, score: null, band: null, seeders: null, leechers: null, age: 0 }
    ])
    for (const r of got) expect(Object.keys(r)).toEqual(['h', 'score', 'band', 'seeders', 'leechers', 'age'])
    expect(JSON.stringify(got)).not.toMatch(/reach|peak|tried|made|incoming|limit|own|secs|peers/)
    expect(deps.calls.filter(c => c[0] === 'health')).toEqual([['health', [A, B]]])
  })

  it('needs no press, and asks each hash once however often it is named', async () => {
    const deps = fakeDeps()
    deps.healthFacts = { [A]: fresh(5, 1) }
    await started({}, deps)
    expect((await run.call('check', [A, A, A.toUpperCase()])).map(r => r.h)).toEqual([A])
  })

  it('a private torrent has no score for a plugin, even when the bridge measured it', () => {
    const entry = { facts: { state: 'private', age: 0, dht: null, own: { peak: 9e6, peers: 20, secs: 900, age: 60 } }, fresh: true, age: 0 }
    expect(score(entry.facts, null, K.NEED_DEFAULT).score).not.toBeNull() // the page shows it from its own measurement
    expect(pluginView(A, entry, K.NEED_DEFAULT)).toEqual({ h: A, score: null, band: null, seeders: null, leechers: null, age: 0 })
    expect(pluginView(A, null, K.NEED_DEFAULT)).toEqual({ h: A, score: null, band: null, seeders: null, leechers: null, age: null })
  })

  it('leaves out an item that is no torrent, without a word and without asking', async () => {
    const deps = fakeDeps()
    deps.lib.items.set(L, { h: L, n: 'An Album', net: 'example', nw: { n: 'example' } })
    deps.healthFacts = { [A]: fresh(5, 1) }
    await started({ permissions: ['search', 'health', 'library.read'] }, deps)
    expect((await run.call('check', [L, A])).map(r => r.h)).toEqual([A])
    expect(await run.call('check', [L])).toEqual([])
    expect(deps.calls.filter(c => c[0] === 'health')).toEqual([['health', [A]]])
  })

  it('reads a library item\'s own need only for a plugin that may read the library', async () => {
    const big = { h: L, n: 'Night Harbor', files: [{ p: 'Night Harbor.mkv', l: 30e9, m: { kind: 'video', dur: 7200 } }] }
    const facts = fresh(30, 2, 2)
    const deps = fakeDeps()
    deps.lib.items.set(L, big)
    deps.healthFacts = { [L]: facts }
    await started({ permissions: ['search', 'health', 'library.read'] }, deps)
    const [r] = await run.call('check', [L])
    expect(r.score).toBe(score({ ...facts, own: null }, null, needOfEntry(big)).score)
    expect(r.score).not.toBe(score({ ...facts, own: null }, null, K.NEED_DEFAULT).score)
  })

  // A stand-in that answers as the bridge does: a private torrent it holds at once and never scraped; any other hash
  // pending at its first ask, then (when some tracker answers) the counts, ageing, asked again after 10 minutes; when
  // no tracker answers, nothing is cached and the hash stays pending.
  const bridgeLike = (deps, { priv, alive, clock, answering }) => {
    const at = new Map()
    deps.healthFacts = {}
    deps.health.check = async list => {
      deps.calls.push(['health', [...list]])
      const t = clock()
      const entries = {}
      for (const h of list) {
        const e = f => ({ facts: { dht: null, own: null, ...f }, fresh: true, age: 0 })
        if (priv.has(h)) { entries[h] = e({ state: 'private', age: 0, own: { peak: 2e6, secs: 400, age: 60 } }); continue }
        if (!answering()) { at.delete(h); entries[h] = e({ state: 'pending', age: 0 }); continue }
        if (!at.has(h)) { at.set(h, t); entries[h] = e({ state: 'pending', age: 0 }); continue }
        const age = Math.floor((t - at.get(h)) / 1000)
        if (age >= 600) at.set(h, t)
        const c = alive.get(h) || { s: 0, l: 0, n: 0 }
        entries[h] = e({ state: age >= 600 ? 'stale' : 'fresh', s: c.s, l: c.l, c: 0, n: c.n, a: 5, age })
      }
      return { entries }
    }
  }

  it('without library.read: a held private torrent reads as a stranger nobody shares, whether trackers answer or not', async () => {
    // A held public, P held private, D a stranger nobody shares, C a stranger shared: listed together, asked again and
    // again over a fake clock, with the trackers answering, then silent, then answering again
    const P = 'e'.repeat(40); const D = '9'.repeat(40); const C = '8'.repeat(40)
    const main = `module.exports = {
      search: () => ({ items: [${[A, P, D, C].map((h, i) => `{ title: 'Row ${i}', magnet: '${h}' }`).join(', ')}] }),
      check: list => mote.health.check(list)
    }`
    let t = 1e6; let up = true
    const deps = fakeDeps({ now: () => t })
    const film = n => ({ h: n, n: 'Night Harbor', files: [{ p: 'Night Harbor.mkv', l: 30e9, m: { kind: 'video', dur: 7200 } }] })
    deps.lib.items.set(A, film(A)); deps.lib.items.set(P, film(P))
    bridgeLike(deps, { priv: new Set([P]), alive: new Map([[A, { s: 40, l: 5, n: 3 }], [C, { s: 40, l: 5, n: 3 }]]), clock: () => t, answering: () => up })
    run = await runPlugin({ 'plugin.json': manifest(), 'main.js': main }, { deps })
    await run.search()
    const strip = x => ({ ...x, h: '' })
    const steps = [[0, true], [2e3, true], [30e3, true], [60e3, false], [5e3, false], [400e3, true], [200e3, true], [30e3, true], [5e3, true], [3600e3, true], [1e3, false]]
    for (const [step, answering] of steps) {
      t += step; up = answering
      const before = deps.calls.filter(c => c[0] === 'sleep').length
      const [a, p, d, c] = await run.call('check', [A, P, D, C])
      expect(strip(p)).toEqual(strip(d)) // private and held: indistinguishable from a stranger nobody shares
      expect(strip(a)).toEqual(strip(c)) // public and held: shaped like a live stranger
      expect(deps.calls.filter(c => c[0] === 'sleep').length).toBe(before + 1) // one floor for the whole call
    }
    const sent = deps.calls.filter(c => c[0] === 'health').flatMap(c => c[1])
    expect(sent.filter(h => h === A).length).toBe(sent.filter(h => h === C).length) // the held public one asked as a stranger is
  })

  it('a held private torrent is never scraped: a stand-in hash of its own, made here, is asked in its place', async () => {
    const P = 'e'.repeat(40)
    const main = `module.exports = { search: () => ({ items: [{ title: 'Row', magnet: '${P}' }] }), check: list => mote.health.check(list) }`
    let t = 5e6
    const deps = fakeDeps({ now: () => t })
    deps.lib.items.set(P, { h: P, n: 'Night Harbor' })
    bridgeLike(deps, { priv: new Set([P]), alive: new Map(), clock: () => t, answering: () => true })
    run = await runPlugin({ 'plugin.json': manifest(), 'main.js': main }, { deps })
    await run.search()
    expect(await run.call('check', [P])).toEqual([{ h: P, score: null, band: null, seeders: null, leechers: null, age: 0 }])
    const ages = []
    for (const step of [3e3, 60e3, 540e3, 2e3, 1e3]) { t += step; const [r] = await run.call('check', [P]); expect(r).toMatchObject({ h: P, score: 0, band: 'nobody', seeders: 0, leechers: 0 }); ages.push(r.age) }
    expect(ages).toEqual([3, 63, 603, 2, 3])
    // the stand-in: one hash per plugin and torrent, the same every call, never the torrent's own
    const asked = new Set(deps.calls.filter(c => c[0] === 'health').flatMap(c => c[1]).filter(h => h !== P))
    expect(asked.size).toBe(1)
    expect([...asked][0]).toMatch(/^[0-9a-f]{40}$/)
    // with library.read it may know the item is there: a private torrent has no score, as before
    run.close()
    const deps2 = fakeDeps({ now: () => t }); deps2.lib.items.set(P, { h: P, n: 'Night Harbor' })
    bridgeLike(deps2, { priv: new Set([P]), alive: new Map(), clock: () => t, answering: () => true })
    run = await runPlugin({ 'plugin.json': manifest({ permissions: ['search', 'health', 'library.read'] }), 'main.js': main }, { deps: deps2 })
    await run.search()
    expect((await run.call('check', [P]))[0]).toMatchObject({ score: null, band: null })
    t += 5e3
    expect((await run.call('check', [P]))[0]).toMatchObject({ score: null, band: null }) // never made up as nobody
    expect(deps2.calls.filter(c => c[0] === 'health').flatMap(c => c[1]).every(h => h === P)).toBe(true) // no stand-in
  })

  it('with library.read a library item scores at its own need', async () => {
    const big = { h: A, n: 'Night Harbor', files: [{ p: 'Night Harbor.mkv', l: 30e9, m: { kind: 'video', dur: 7200 } }] }
    const facts = fresh(30, 2, 2)
    const deps = fakeDeps()
    deps.lib.items.set(A, big)
    deps.healthFacts = { [A]: facts }
    await started({ permissions: ['search', 'health', 'library.read'] }, deps)
    const [r] = await run.call('check', [A])
    expect(r.score).toBe(score({ ...facts, own: null }, null, needOfEntry(big)).score)
  })

  it('the score never depends on this connection or on the bridge having played it (no watch-history probe)', () => {
    const f = { state: 'fresh', s: 6, l: 2, n: 2, age: 0, dht: null, own: null }
    const entry = facts => ({ facts, fresh: true, age: 0 })
    const plain = pluginView(A, entry(f), 1 << 20)
    expect(pluginView(A, entry({ ...f, own: { peak: 3e6, peers: 40, secs: 400, age: 3600 } }), 1 << 20)).toEqual(plain)
    expect(plain.score).toBe(score(f, {}, 1 << 20).score)
    expect(pluginView(A, entry({ ...f, s: 0, l: 0, n: 0, dht: 30 }), 1 << 20).score).toBe(0) // never the user's own DHT check
    expect(score({ ...f, s: 0, l: 0, n: 0, dht: 30 }, {}, 1 << 20).score).toBe(K.CAP_DHT)
    const many = { ...f, s: 500, l: 0 }
    expect(pluginView(A, entry(many), 1 << 20).score).toBe(score(many, {}, 1 << 20).score)
    expect(pluginView(A, entry(many), 1 << 20).score).not.toBe(score(many, { limit: 1e6 }, 1 << 20).score)
  })

  it('an answer the page already held reads no older than the plugin\'s own first ask, and takes as long as a new one', async () => {
    let t = 1e6
    const deps = fakeDeps({ now: () => t })
    deps.healthFacts = { [A]: { ...fresh(5, 1), age: 5000 } } // the page asked about it long ago
    await started({}, deps)
    expect((await run.call('check', [A]))[0].age).toBe(0)
    expect(deps.calls.filter(c => c[0] === 'sleep')).toEqual([['sleep', API_LIMITS.healthFloor]])
    t += 90e3
    expect((await run.call('check', [A]))[0].age).toBe(90)
    expect(pluginView(A, { facts: { ...fresh(5, 1), age: 20 }, fresh: true, age: 0 }, K.NEED_DEFAULT, 90).age).toBe(20)
  })

  it('an answer that took the floor already is not held longer', async () => {
    let t = 0
    const deps = fakeDeps({ now: () => t })
    deps.healthFacts = { [A]: fresh(5, 1) }
    await started({}, deps)
    deps.health.check = async () => { t += API_LIMITS.healthFloor; return { entries: { [A]: { facts: fresh(5, 1), fresh: true, age: 0 } } } }
    await run.call('check', [A])
    expect(deps.calls.filter(c => c[0] === 'sleep')).toEqual([])
  })

  it('a library item is asked about whatever trackers it names: the bridge reads its private flag', async () => {
    const deps = fakeDeps()
    deps.lib.items.set(A, { h: A, n: 'Alpha Field', tr: ['udp://passkey.tracker.invalid:80/announce'] })
    deps.lib.items.set(B, { h: B, n: 'Bravo Hill', tr: ['udp://tracker.opentrackr.org:1337/announce'] })
    deps.healthFacts = { [A]: fresh(5, 1), [B]: fresh(5, 1) }
    await started({ permissions: ['search', 'health', 'library.read'] }, deps)
    const got = await run.call('check', [A, B])
    expect(got.map(r => r.seeders)).toEqual([5, 5])
    expect(deps.calls.filter(c => c[0] === 'health')).toEqual([['health', [A, B]]])
  })

  it('zero counts from trackers that answered are zeros, not unknown', () => {
    const r = pluginView(A, { facts: { state: 'fresh', s: 0, l: 0, n: 0, a: 4, age: 5, dht: null, own: null }, fresh: true, age: 0 }, K.NEED_DEFAULT)
    expect(r).toEqual({ h: A, score: 0, band: 'nobody', seeders: 0, leechers: 0, age: 5 })
  })
})

describe('mote.health.check: refusals', () => {
  it('without the health permission', async () => {
    await started({ permissions: ['search'] })
    await expect(run.call('check', [A])).rejects.toThrow('permission "health" was not granted')
  })

  it('more than 50 at once', async () => {
    const deps = fakeDeps()
    deps.healthFacts = {}
    await started({}, deps)
    const many = Array.from({ length: API_LIMITS.health + 1 }, () => A)
    await expect(run.call('check', many)).rejects.toThrow('limit: at most 50 torrents at once')
    expect((await run.call('check', many.slice(1))).length).toBe(1) // 50 is fine
  })

  it('drops a hash it never listed without a word, and refuses a list of nothing else', async () => {
    const deps = fakeDeps()
    deps.healthFacts = { [A]: fresh(5, 1), [F]: fresh(500, 1) }
    await started({}, deps)
    expect((await run.call('check', [F, A])).map(r => r.h)).toEqual([A])
    await expect(run.call('check', [F])).rejects.toThrow('only for torrents this plugin listed')
    expect(deps.calls.filter(c => c[0] === 'health').flatMap(c => c[1])).not.toContain(F)
  })

  it('a library item only with library.read', async () => {
    const deps = fakeDeps()
    deps.lib.items.set(L, { h: L, n: 'Glass Road' })
    deps.healthFacts = { [L]: fresh(5, 1) }
    await started({}, deps)
    await expect(run.call('check', [L])).rejects.toThrow('only for torrents this plugin listed')
  })

  it('never a row that kept its own trackers, nor a magnet that carries them', async () => {
    const deps = fakeDeps()
    deps.healthFacts = { [A]: fresh(5, 1), [OWN]: fresh(5, 1) }
    await started({ permissions: ['search', 'health', 'net', 'trackers', 'library.read'], hosts: ['tracker.example.org'] }, deps)
    // the row kept its tracker (trackers permission, a declared host): it may be a private torrent
    expect([deps.returned.of(run.id, OWN), deps.returned.of(run.id, A)]).toEqual(['own', 'listed'])
    await expect(run.call('check', [OWN])).rejects.toThrow('only for torrents this plugin listed')
    // a listed hash named through a magnet with the plugin's own tracker is dropped too
    const withOwn = 'magnet:?xt=urn:btih:' + A + '&tr=' + encodeURIComponent(OWN_TRACKER)
    await expect(run.call('check', [withOwn])).rejects.toThrow('only for torrents this plugin listed')
    expect(deps.calls.filter(c => c[0] === 'health')).toEqual([])
    // once in the library it is a library item: checked (with library.read) whatever trackers it named
    deps.lib.items.set(OWN, { h: OWN, n: 'Own Tracker Row' })
    expect((await run.call('check', [OWN]))[0].seeders).toBe(5)
  })

  it('malformed input', async () => {
    const deps = fakeDeps()
    deps.healthFacts = {}
    await started({}, deps)
    await expect(run.call('check', A)).rejects.toThrow('bad-args: check needs a list of info-hashes or magnet links')
    await expect(run.call('check', [A, 7])).rejects.toThrow('each torrent is an info-hash or a magnet link')
    await expect(run.call('check', [A, 'magnet:?xt=urn:sha1:x'])).rejects.toThrow('not a magnet link or info-hash')
    await expect(run.call('check', ['x'.repeat(9000)])).rejects.toThrow('not a magnet link or info-hash')
    await expect(run.call('check', [])).rejects.toThrow('only for torrents this plugin listed')
  })

  it('no bridge, or its stream health off: unavailable', async () => {
    await started({}) // fakeDeps: no healthFacts, no bridge
    await expect(run.call('check', [A])).rejects.toThrow('unavailable: stream health needs the bridge')
    run.close()
    const deps = fakeDeps()
    deps.healthFacts = {}
    deps.health.check = async () => { throw Object.assign(new Error('off'), { unavailable: true }) } // a 403 on the way
    await started({}, deps)
    await expect(run.call('check', [A])).rejects.toThrow('unavailable: ')
    deps.health.check = async () => { throw new Error('the bridge did not answer') }
    await expect(run.call('check', [A])).rejects.toThrow('failed: the bridge did not answer')
  })

  it('a page without the health side at all says unavailable', async () => {
    const m = validateManifest(manifest()).manifest
    const api = buildApi({ id: m.id, name: m.name, manifest: m, granted: new Set(m.permissions) }, { ...fakeDeps(), health: undefined, store: createPluginStore(null) })
    // nothing listed yet: refused as a stranger's first
    await expect(api['health.check'].fn([A])).rejects.toMatchObject({ code: 'limit' })
    const returned = createReturned()
    returned.note(m.id, A)
    const api2 = buildApi({ id: m.id, name: m.name, manifest: m, granted: new Set(m.permissions) }, { ...fakeDeps(), returned, health: undefined, store: createPluginStore(null) })
    await expect(api2['health.check'].fn([A])).rejects.toMatchObject({ code: 'unavailable' })
  })

  it('budget spent: 6 a minute and 200 a day, cached answers counted, one budget however often the API is built', async () => {
    expect(BUDGETS.health).toEqual([[6, 60e3], [200, 86400e3]])
    let t = 0
    const base = fakeDeps()
    base.healthFacts = { [A]: fresh(5, 1) }
    const deps = { ...base, now: () => t, healthBudgets: new Map(), store: createPluginStore(null) }
    const m = validateManifest(manifest()).manifest
    deps.returned.note(m.id, A)
    const mk = () => buildApi({ id: m.id, name: m.name, manifest: m, granted: new Set(m.permissions) }, deps)
    const one = mk(); const two = mk()
    for (let i = 0; i < 6; i++) await (i % 2 ? one : two)['health.check'].fn([A])
    await expect(one['health.check'].fn([A])).rejects.toMatchObject({ code: 'limit', message: expect.stringMatching('at most 6 a minute and 200 a day') })
    await expect(two['health.check'].fn([A])).rejects.toMatchObject({ code: 'limit' })
    let n = 6
    for (let minute = 1; n < 200; minute++) {
      t = minute * 60e3 + 1
      for (let i = 0; i < 6 && n < 200; i++, n++) await one['health.check'].fn([A])
    }
    t += 60e3 + 1
    await expect(one['health.check'].fn([A])).rejects.toMatchObject({ code: 'limit' })
    t = 86400e3 + 60e3 * 2
    expect((await one['health.check'].fn([A])).length).toBe(1)
    // refusals before the budget spend none of it
    const other = { ...deps, healthBudgets: new Map() }
    const api = buildApi({ id: m.id, name: m.name, manifest: m, granted: new Set(m.permissions) }, other)
    for (let i = 0; i < 10; i++) await expect(api['health.check'].fn([F])).rejects.toMatchObject({ code: 'limit' })
    expect((await api['health.check'].fn([A])).length).toBe(1)
  })
})

describe('what a plugin listed (createReturned, noteResults, noteView)', () => {
  it('remembers 500 per plugin, the oldest out first, apart for each plugin, and a row with its own trackers for good', () => {
    const r = createReturned()
    const hex = i => i.toString(16).padStart(40, '0')
    for (let i = 0; i < 501; i++) r.note('p', hex(i))
    expect(r.size('p')).toBe(500)
    expect(r.of('p', hex(0))).toBeNull()
    expect(r.of('p', hex(500))).toBe('listed')
    expect(r.of('q', hex(500))).toBeNull()
    r.note('p', hex(7), true)
    r.note('p', hex(7))
    expect(r.of('p', hex(7))).toBe('own')
    expect(r.note('p', 'ABC')).toBe(false)
    expect(r.note('p', A.toUpperCase())).toBe(false)
    expect(r.firstAsked('p', A, 5)).toBe(5)
    expect(r.firstAsked('p', A, 9)).toBe(5)
    for (let i = 0; i < 501; i++) r.firstAsked('p', hex(i), 10)
    expect(r.firstAsked('p', A, 11)).toBe(11) // the oldest went out
    r.forget('p')
    expect(r.size('p')).toBe(0)
    expect(r.firstAsked('p', A, 12)).toBe(12)
  })

  it('the kit lists a search as the page does: up to its 100 rows, the 31st noted too', async () => {
    const rows = Array.from({ length: 31 }, (_, i) => `{ title: 'Row ${i}', magnet: '${'0'.repeat(38)}' + (${i + 10}).toString(16) }`)
    const main = `module.exports = { search: () => ({ items: [${rows.join(', ')}] }), check: list => mote.health.check(list) }`
    const deps = fakeDeps()
    run = await runPlugin({ 'plugin.json': manifest(), 'main.js': main }, { deps })
    expect((await run.search()).items.length).toBe(31)
    expect(deps.returned.of('org.example.health', '0'.repeat(38) + (40).toString(16))).toBe('listed')
  })

  it('notes a page of results and the open actions of a view, reduced as the page reduces them', async () => {
    const r = createReturned()
    noteResults(r, 'p', [{ hash: A }, { hash: null }, { hash: OWN, ownTrackers: true }, null])
    expect([r.of('p', A), r.of('p', OWN)]).toEqual(['listed', 'own'])
    const tree = {
      type: 'stack',
      children: [
        { type: 'button', label: 'x', action: { open: 'magnet:?xt=urn:btih:' + B + '&tr=' + encodeURIComponent(OWN_TRACKER) } },
        { type: 'shelf', children: [{ type: 'tile', title: 't', action: { open: F } }, { type: 'tile', title: 'u', action: { open: 'not a link' } }] },
        // a share link opens as the page opens it (reduceLink), so it is noted too
        { type: 'tile', title: 's', action: { open: 'https://mote.example/#' + encodeLink({ hash: '7'.repeat(40), name: 'Desk' }) } }
      ]
    }
    await noteView(r, 'v', tree, { hosts: ['tracker.example.org'], trackers: true })
    expect([r.of('v', B), r.of('v', F), r.of('v', '7'.repeat(40))]).toEqual(['own', 'listed', 'listed'])
    await noteView(r, 'w', tree, { hosts: [], trackers: false }) // without the trackers permission the tracker is dropped from the link
    expect(r.of('w', B)).toBe('listed')
    // a tree too deep is walked no further than 64 levels
    let deep = { action: { open: A } }
    for (let i = 0; i < 70; i++) deep = { children: [deep] }
    await noteView(r, 'd', deep, {})
    expect(r.of('d', A)).toBeNull()
  })
})
