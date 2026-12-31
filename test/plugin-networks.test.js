import { describe, it, expect } from 'vitest'
import { buildApi, BUDGETS, createActivation, createBudget } from '../js/plugin-api.js'
import { NET_LIMITS, onlyTyped, wordsOf, createTyped, createArm } from '../js/plugin-networks.js'
import { forPlugin, listingForPlugin, PATH_SHOWN } from '../js/networks.js'
import { providerState } from '../js/plugin-page.js'
import { fakeDeps, fakeNetworks, runPlugin } from './pluginkit.js'
import { createNetworkBridge } from './network-bridge.js'

const flush = async () => { for (let i = 0; i < 4; i++) await new Promise(resolve => setImmediate(resolve)) }
// a clock that only pass() moves
function clock () {
  let t = 1e6; let n = 0
  const due = new Map()
  const c = {
    now: () => t,
    timers: { setTimeout: (fn, ms) => { due.set(++n, { at: t + Math.max(0, ms), fn }); return n }, clearTimeout: k => { due.delete(k) } },
    async pass (ms) {
      const end = t + ms
      await flush()
      for (;;) {
        const next = [...due].filter(([, d]) => d.at <= end).sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0]
        if (!next) break
        due.delete(next[0]); t = Math.max(t, next[1].at); next[1].fn(); await flush()
      }
      t = end
      await flush()
    }
  }
  return c
}
const USES = [{ id: 'example', name: 'Example', about: 'What it is.', use: ['search', 'browse', 'fetch'] }, { id: 'shelf', name: 'Shelf', about: 'Films.', use: ['search', 'browse', 'fetch'] }]
const pluginOf = (id = 'org.a', nets = USES, perms = ['networks', 'cache.write', 'player.control']) => ({ id, name: 'Finder', granted: new Set(perms), data: 'd', manifest: { id, version: '1', hosts: [], permissions: perms, networks: nets, contributes: { media: [] } } })

function world (o = {}) {
  const c = clock()
  const bridge = createNetworkBridge(o)
  const deps = fakeDeps({ now: c.now, activation: createActivation({ now: c.now }) })
  let key = 0
  const kit = fakeNetworks(bridge, deps, { now: c.now, timers: c.timers, newKey: () => String(++key).padStart(22, 'K'), ...o.kit })
  const add = (...a) => {
    const plugin = pluginOf(...a)
    const api = buildApi(plugin, deps)
    return { plugin, call: async (m, ...args) => api['networks.' + m].fn(...args), press: () => deps.activation.grant(plugin.id) }
  }
  const p = add()
  const pressed = async (m, ...args) => { p.press(); return p.call(m, ...args) }
  /** A finished search after a press, its rows. */
  const find = async (q = 'example', who = p) => { who.press(); const { search } = await who.call('search', 'example', q, { kind: 'any' }); await c.pass(2000); return { search, ...await who.call('results', search) } }
  return { c, bridge, deps, kit, add, p, call: p.call, pressed, find, fails: (code, msg) => ({ code, message: msg ?? expect.any(String) }) }
}
const refused = p => p.then(v => ({ ok: v }), e => ({ code: e.code, message: e.message }))
const events = (w, type) => w.kit.events.filter(e => e.type === type)

describe('what a plugin gets of the bridge\'s answers', () => {
  const H = (k, n) => `n${k}_${String(n).padStart(22, '0')}`
  const row = { file: H('f', 1), from: H('p', 1), folder: H('d', 1), name: 'a.flac', path: ['Users', 'Real Name', 'Music', 'Artist', 'Album'], size: 5, ext: 'flac', audio: { bitrate: 900, vbr: false, duration: 10, rate: 44100, depth: 16 }, free: true, speed: 1, queue: 0, checked: false, fromName: 'somebody', address: '203.0.113.9' }
  it('drops the name and every key it does not know, and cuts the path to its last three', () => {
    const out = forPlugin(row)
    expect(out.path).toEqual(['Music', 'Artist', 'Album']); expect(PATH_SHOWN).toBe(3)
    expect(JSON.stringify(out)).not.toMatch(/somebody|Real Name|203\.0/)
    expect(Object.keys(out).sort()).toEqual(['audio', 'checked', 'ext', 'file', 'folder', 'free', 'from', 'have', 'name', 'path', 'queue', 'size', 'speed'])
    expect(forPlugin({ ...row, path: ['Album'] })).toMatchObject({ path: ['Album'], name: 'a.flac', size: 5, free: true, audio: row.audio })
    const list = listingForPlugin({ folder: H('d', 1), from: H('p', 1), fromName: 'somebody', name: 'Album', path: row.path, files: [row, { bad: 1 }], folders: [{ folder: H('d', 2), name: 'Disc 2', files: 3, owner: 'somebody' }, {}], next: 'c1' })
    expect(JSON.stringify(list)).not.toMatch(/somebody|Real Name/)
    expect(list).toMatchObject({ name: 'Album', path: ['Artist', 'Album'], folders: [{ folder: H('d', 2), name: 'Disc 2', files: 3 }], next: 'c1' }); expect(list.files).toHaveLength(1)
  })
  it('takes no row that is none, and says null where nothing was said', () => {
    for (const bad of [null, {}, { ...row, file: 'x' }, { ...row, file: H('d', 1) }, { ...row, from: null }, { ...row, folder: 'nd_1' }, { ...row, name: '' }, { ...row, size: -1 }, { ...row, size: '5' }]) expect(forPlugin(bad)).toBe(null)
    expect(forPlugin({ ...row, audio: null, free: 'yes', speed: 'fast', queue: null, ext: 'FLAC!', path: null, name: 'x'.repeat(400) })).toMatchObject({ audio: { bitrate: null, vbr: null }, free: null, speed: null, queue: null, ext: '', path: [], name: 'x'.repeat(255) })
    expect(forPlugin({ ...row, video: { duration: 5, width: 'x' } }).video).toEqual({ duration: 5, width: null, height: null })
    for (const bad of [null, {}, { folder: H('d', 1), from: H('p', 1), files: [] }]) expect(listingForPlugin(bad)).toBe(null)
  })
})

describe('list', () => {
  it('names the declared networks only, in their order, with what the driver offers of the uses', async () => {
    const w = world()
    expect(await w.call('list')).toEqual([
      { id: 'example', name: 'Example', state: 'ready', can: ['search', 'browse', 'fetch'], ordered: true, sources: 'persons', kinds: ['music'], account: true, line: true, checks: false },
      { id: 'shelf', name: 'Shelf', state: 'ready', can: ['browse', 'fetch'], ordered: false, sources: 'servers', kinds: ['film', 'book'], account: false, line: false, checks: true }])
    expect((await w.add('org.b', [USES[1]]).call('list')).map(n => n.id)).toEqual(['shelf'])
    expect(await w.add('org.c', [{ ...USES[0], id: 'other', name: 'Other' }]).call('list')).toMatchObject([{ id: 'other', name: 'Other', state: 'unavailable', can: [] }])
  })
  it('says nothing that differs between a kept name and a new one at each start', async () => {
    const seen = []
    for (const kind of ['kept', 'fresh']) {
      const w = world(); w.bridge.kind = kind
      const f = await w.find(); w.kit.states()
      const got = await w.pressed('fetch', [f.items[0].file]); w.kit.downloads()
      seen.push(JSON.stringify([await w.call('list'), f, got, await w.call('transfers'), w.kit.events]))
    }
    expect(seen[0]).toBe(seen[1]); expect(seen[0]).not.toMatch(/example-owner|example-person|Private Folder|kept|fresh/)
  })
})

describe('every call refuses', () => {
  const F = 'nf_' + 'x'.repeat(22); const D = 'nd_' + 'x'.repeat(22); const S = 'ns_' + 'x'.repeat(22); const h = 'a'.repeat(40)
  const all = [['list'], ['search', 'example', 'example'], ['results', S], ['close', S], ['browse', D], ['fetch', [F]], ['transfers'], ['cancel', h]]
  it('without the permission, and the bridge is asked nothing', async () => {
    const w = world(); await w.c.pass(0); w.bridge.log.length = 0
    const p = w.add('org.no', USES, [])
    for (const [m, ...a] of all) expect(await refused(p.call(m, ...a)), m).toMatchObject({ code: 'permission' })
    expect(w.bridge.log).toEqual([])
  })
  it('a network or a use it did not name', async () => {
    const w = world(); const p = w.add('org.few', [{ ...USES[0], use: ['search'] }])
    p.press()
    expect(await refused(p.call('search', 'shelf', 'example'))).toEqual({ code: 'permission', message: 'the network "shelf" is not in this plugin\'s "networks"' })
    expect(await refused(p.call('browse', { network: 'example' }))).toEqual({ code: 'permission', message: 'this plugin did not ask to browse on "example"' })
    const { items } = await w.find('example', p)
    p.press()
    expect(await refused(p.call('browse', items[0].folder))).toMatchObject({ code: 'permission' })
    expect(await refused(p.call('fetch', [items[0].file]))).toEqual({ code: 'permission', message: 'this plugin did not ask to fetch on "example"' })
    expect(await refused(p.call('fetch', items[0].folder))).toMatchObject({ code: 'permission' })
    expect(await refused(w.add('org.b', [{ ...USES[0], use: ['browse'] }]).call('search', 'example', 'example'))).toMatchObject({ code: 'permission' })
  })
  it('a use the driver has not', async () => {
    const w = world()
    expect(await refused(w.pressed('search', 'shelf', 'example'))).toEqual({ code: 'permission', message: '"shelf" has no search' })
  })
  it('what needs a press without one, and one press is one call', async () => {
    const w = world(); const { items } = await w.find()
    expect(await refused(w.call('search', 'example', 'example'))).toEqual({ code: 'activation', message: 'search works only right after the user presses something in this plugin' })
    expect(await refused(w.call('browse', items[0].folder))).toMatchObject({ code: 'activation' })
    expect(await refused(w.call('fetch', [items[0].file]))).toMatchObject({ code: 'activation' })
    w.p.press(); await w.call('fetch', [items[0].file])
    expect(await refused(w.call('fetch', [items[1].file]))).toMatchObject({ code: 'activation' })
    w.p.press(); await w.c.pass(5001)
    expect(await refused(w.call('fetch', [items[1].file]))).toMatchObject({ code: 'activation' })
    expect(w.kit.sheets).toHaveLength(1)
  })
  it('wrong arguments', async () => {
    const w = world(); const { search, items } = await w.find(); const { file, folder } = items[0]
    const is = async (m, ...a) => { w.p.press(); expect(await refused(w.call(m, ...a)), JSON.stringify([m, ...a])).toMatchObject({ code: 'bad-args' }) }
    for (const q of [null, 5, 'a', ' a ', '!!', 'x'.repeat(121), 'a\nb', 'a\u202eb', 'a\u0000b']) await is('search', 'example', q)
    await is('search', 5, 'example'); await is('search', 'example', 'example', 'any'); await is('search', 'example', 'example', { kind: 'film' })
    for (const o of ['x', { after: -1 }, { after: 1.5 }, { limit: 0 }, { limit: 201 }, { wait: 10001 }, { wait: '5' }]) await is('results', search, o)
    for (const v of [null, 'ns_x', folder, file]) { await is('results', v); await is('close', v) }
    for (const v of [null, file, search, {}, { network: 'example', more: 1 }, 'nd_']) await is('browse', v)
    await is('browse', folder, 'c1'); await is('browse', folder, { after: 'c1' })
    for (const v of [null, [], file, search, [folder], [file, 5], Array(201).fill(file), {}]) await is('fetch', v)
    await is('fetch', [file], { keep: 'yes' }); await is('fetch', [file], { play: 1 }); await is('fetch', [file], true)
    await is('fetch', [file, items.find(x => x.folder !== folder).file])
    for (const a of [[null], ['x'], ['A'.repeat(40)], [h, -1], [h, 'x']]) await is('cancel', ...a)
  })
  it('a handle nobody gave it: another plugin\'s, a made-up one, one that is over', async () => {
    const w = world(); const { search, items } = await w.find(); const [{ file, folder, from }] = items
    const other = w.add('org.b'); const calls = [['results', search], ['close', search], ['browse', folder], ['browse', from], ['fetch', [file]], ['fetch', folder]]
    for (const [m, ...a] of [...calls, ...all.filter(([m]) => ['results', 'close', 'browse', 'fetch', 'cancel'].includes(m))]) { other.press(); expect(await refused(other.call(m, ...a)), m).toEqual({ code: 'not-found', message: 'that is no longer known; search again' }) }
    // nor at the bridge: each start of a plugin has a key of its own, which it never gets
    expect(new Set(w.bridge.log.map(x => x.body?.for).filter(Boolean)).size).toBe(1)
    await w.c.pass(NET_LIMITS.idle + 1)
    for (const [m, ...a] of calls.filter(([m]) => m !== 'close')) { w.p.press(); expect(await refused(w.call(m, ...a)), m).toMatchObject({ code: 'not-found' }) }
  })
  it('in each state but ready, in fixed words, and nothing is sent', async () => {
    for (const [state, message] of [['off', 'Example is off'], ['signed-out', 'not signed in to Example'], ['connecting', 'Example is connecting'], ['refused', 'Example refused the sign-in'], ['stopped', 'stopped: Mote sends nothing right now']]) {
      const w = world(); const { search, items } = await w.find()
      w.bridge.states.set('example', state); w.kit.states(); w.bridge.log.length = 0
      expect((await w.call('list'))[0].state).toBe(state)
      for (const [m, ...a] of [['search', 'example', 'example'], ['results', search], ['browse', items[0].folder], ['fetch', [items[0].file]]]) { w.p.press(); expect(await refused(w.call(m, ...a)), m + state).toEqual({ code: 'unavailable', message }) }
      expect(w.bridge.log).toEqual([]); expect(w.kit.sheets).toEqual([])
      w.bridge.states.set('example', 'ready'); w.kit.states()
      expect((await w.pressed('fetch', [items[0].file])).files).toHaveLength(1) // the handles stayed, and so did the press
    }
  })
  it('beside a bridge too old for networks, one sentence', async () => {
    const w = world({ kit: { facts: async () => ({ bridge: 'old', speaks: [] }) } })
    expect(await refused(w.pressed('search', 'example', 'example'))).toEqual({ code: 'unavailable', message: 'networks need bridge 0.11.1 or newer' })
    expect(w.bridge.log).toEqual([])
  })
  it('without the bridge, and where it has no such driver', async () => {
    const w = world(); w.kit.alive = false
    expect(await refused(w.pressed('search', 'example', 'example'))).toEqual({ code: 'unavailable', message: 'networks need the bridge' })
    expect((await w.call('list')).map(n => n.state)).toEqual(['unavailable', 'unavailable'])
    const one = world({ drivers: [createNetworkBridge().request('GET', '/net/drivers').json.drivers[0]] })
    expect(await refused(one.pressed('browse', { network: 'shelf' }))).toEqual({ code: 'unavailable', message: 'this bridge has no "shelf"' })
  })
  it('tells a plugin when the bridge that was away is back, without being asked', async () => {
    const w = world(); await w.c.pass(0); const nets = w.kit.nets
    const drivers = w.bridge.networks.drivers; w.bridge.networks.drivers = async () => { throw new Error('away') }
    w.kit.alive = false; nets.tell(); nets.reset(); await w.c.pass(0); expect(events(w, 'state').map(e => e.state)).toEqual(['unavailable', 'unavailable'])
    w.bridge.networks.drivers = drivers; w.kit.alive = true; nets.tell(); await w.c.pass(0)
    expect(events(w, 'state').slice(2).map(e => [e.id, e.state])).toEqual([['example', 'ready'], ['shelf', 'ready']])
  })
  it('with the bridge\'s refusals in fixed words, never its text', async () => {
    const w = world(); const { items } = await w.find()
    const tries = [[400, 'secret name', 'bad-args', 'the bridge refused that'], [400, 'kind', 'bad-args', '"example" does not give files of this kind'], [404, 'no-driver', 'unavailable', 'this bridge has no "example"'], [404, 'x', 'not-found'], [409, 'cache-off', 'failed', 'the cache is off'], [409, 'too-large', 'failed', 'that is larger than the cache'],
      [409, 'signed-out', 'unavailable', 'not signed in to Example'], [409, 'secret', 'failed', 'the bridge refused that'], [429, '', 'limit', 'too many requests for "example" from this bridge; try again in 7 s'], [502, '', 'failed', 'the other side could not be reached'], [503, 'busy', 'limit'], [504, '', 'failed', 'the other side did not answer'], [507, '', 'failed', 'the disk is full'], [500, 'secret name', 'failed', 'the bridge did not answer']]
    for (const [status, error, code, message] of tries) {
      await w.c.pass(61000); w.bridge.fail = { status, error, retry: status === 429 ? 6.2 : 0 }
      expect(await refused(w.pressed('browse', { network: 'example' })), status + error).toEqual({ code, message: message ?? expect.any(String) })
    }
    expect((await w.pressed('browse', items[0].from)).folders.length).toBeGreaterThan(0)
  })
  it('more than its budget, says when it goes on, and each network counts for itself', async () => {
    const w = world(); const [n] = BUDGETS.netBrowse[0]
    for (let i = 0; i < n; i++) await w.pressed('browse', { network: 'example' })
    expect(await refused(w.pressed('browse', { network: 'example' }))).toEqual({ code: 'limit', message: 'too many folders; at most 10 in 60 s; try again in 60 s' })
    expect((await w.pressed('browse', { network: 'shelf' })).folders).toHaveLength(2)
    await w.c.pass(60001); expect((await w.pressed('browse', { network: 'example' })).folders).toHaveLength(2)
    for (const [m, rule, ...a] of [['list', 'netList'], ['transfers', 'netTransfers']]) { for (let i = 0; i < BUDGETS[rule][0][0]; i++) await w.call(m, ...a); expect(await refused(w.call(m, ...a)), m).toMatchObject({ code: 'limit' }) }
    for (let i = 0; i < BUDGETS.netSearch[0][0]; i++) await w.pressed('search', 'example', 'example')
    expect(await refused(w.pressed('search', 'example', 'example'))).toMatchObject({ code: 'limit' })
    // a restart does not fill it again
    w.kit.nets.stop('org.a'); const again = w.add(); again.press()
    expect(await refused(again.call('search', 'example', 'example'))).toMatchObject({ code: 'limit' })
    const f = world(); const { search, items } = await f.find()
    for (let i = 0; i < BUDGETS.netResults[0][0] - 1; i++) await f.call('results', search)
    expect(await refused(f.call('results', search))).toMatchObject({ code: 'limit' })
    for (let i = 0; i < BUDGETS.netFetch[0][0]; i++) await f.pressed('fetch', [items[0].file])
    expect(await refused(f.pressed('fetch', [items[0].file]))).toMatchObject({ code: 'limit' })
  })
  it('a budget says how long to wait', () => {
    let t = 0; const b = createBudget([[2, 1000], [3, 10000]], () => t)
    b.spend(); expect(b.wait()).toBe(0); t = 400; b.spend(); expect(b.wait()).toBe(1); t = 2000; expect(b.wait()).toBe(0); b.spend(); expect(b.wait()).toBe(8); expect(b.spend()).toBe(false)
  })
})

describe('a search', () => {
  it('goes out only with typed words, each as it was typed', () => {
    expect(wordsOf('Example-Song (2001)')).toEqual(['Example', 'Song', '2001'])
    expect(onlyTyped('song EXAMPLE', 'Example Song')).toBe('Song Example')
    expect(onlyTyped('song/example', 'Example Song')).toBe('Song Example') // its own marks go nowhere
    for (const q of ['example song x', 'examples', 'song song', 'exam', '--', '']) expect(onlyTyped(q, 'Example Song'), q).toBe(null)
    expect(onlyTyped('un e\u0301te\u0301', 'Un \u00e9t\u00e9')).toBe('Un \u00e9t\u00e9')
  })
  it('inside search(): in the first round, once, typed words only, no press and no line', async () => {
    const w = world(); const run = (o, fn) => w.kit.nets.typed('org.a', 'Example Song kind:music', { page: 1, round: 0, ...o }, fn)
    const got = await run({}, async () => [await refused(w.call('search', 'example', 'other words')), await refused(w.call('search', 'example', 'song')), await refused(w.call('search', 'example', 'song'))])
    expect(got).toMatchObject([{ code: 'bad-args', message: 'search only for what was typed' }, { ok: { search: expect.stringMatching(/^ns_/) } }, { code: 'activation' }])
    expect(w.bridge.log.filter(x => /\/search$/.test(x.path)).map(x => x.body.q)).toEqual(['Song'])
    expect(w.kit.nets.lines()).toEqual([]); expect(w.kit.nets.asked('org.a')).toEqual([])
    for (const o of [{ round: 1 }, { page: 2 }]) expect(await run(o, () => refused(w.call('search', 'example', 'song')))).toMatchObject({ code: 'activation' })
    expect(await refused(w.call('search', 'example', 'song'))).toMatchObject({ code: 'activation' }) // over with the call
    expect(await run({}, () => refused(w.add('org.b').call('search', 'example', 'song')))).toMatchObject({ code: 'activation' }) // another plugin's
  })
  it('after a press may be for anything, and Mote says so while it runs and lists it', async () => {
    const w = world({ batch: 1 })
    await w.pressed('search', 'example', 'other   words of its own')
    expect(w.kit.nets.lines()).toEqual(['Finder searches Example for: “other words of its own”']); expect(w.kit.lines).toEqual(w.kit.nets.lines())
    const { search } = await w.pressed('search', 'example', 'example'); await w.call('close', search)
    expect(w.kit.nets.lines()).toHaveLength(2) // closed at once: it still stands long enough to be read
    await w.c.pass(NET_LIMITS.line + 1); expect(w.kit.nets.lines()).toEqual([])
    expect(w.kit.nets.asked('org.a').map(x => x.query)).toEqual(['example', 'other words of its own'])
    w.kit.nets.stop('org.a'); expect(w.kit.nets.asked('org.a')).toHaveLength(2)
    w.bridge.fail = { status: 500 }; const p = w.add(); p.press(); expect(await refused(p.call('search', 'example', 'example'))).toMatchObject({ code: 'failed' })
    expect(w.kit.nets.asked('org.a')).toHaveLength(3)
  })
  it('drops nothing of the rows, reads on where it stopped, and waits when asked to', async () => {
    const w = world({ batch: 1 }); const { search } = await w.pressed('search', 'example', 'example', { kind: 'any' }); await w.c.pass(600)
    const a = await w.call('results', search); expect(a).toMatchObject({ next: 1, done: false, cut: 0 }); expect(a.items).toHaveLength(1)
    let later; w.call('results', search, { after: 1, wait: 5000 }).then(r => { later = r })
    await w.c.pass(100); expect(later).toBeUndefined(); w.bridge.arrive(search, 2); await w.c.pass(1000)
    expect(later).toMatchObject({ next: 3, done: false }); expect(later.items).toHaveLength(2)
    expect((await w.call('results', search, { limit: 2 })).items).toEqual([...a.items, later.items[0]])
    const none = w.call('results', search, { after: 3, wait: 300 }); await w.c.pass(301); expect(await none).toMatchObject({ items: [], next: 3 })
    w.bridge.arrive(search, 100, true); await w.c.pass(1000); const end = await w.call('results', search, { after: 3 })
    expect(end.done).toBe(true); expect(await w.call('results', search, { after: end.next })).toMatchObject({ items: [], done: true })
    await w.c.pass(NET_LIMITS.kept + 1); expect(await refused(w.call('results', search))).toMatchObject({ code: 'not-found' })
  })
  it('two at most, a third closes the oldest, at the bridge too; closing twice is no error', async () => {
    const w = world(); const ids = []
    for (let i = 0; i < 3; i++) ids.push((await w.pressed('search', 'example', 'example')).search)
    await w.c.pass(10)
    expect(w.bridge.searches.has(ids[0])).toBe(false); expect([...w.bridge.searches.keys()]).toEqual(ids.slice(1))
    expect(await refused(w.call('results', ids[0]))).toMatchObject({ code: 'not-found' })
    expect([await w.call('close', ids[1]), await w.call('close', ids[1]), await w.call('close', ids[0])]).toEqual([true, true, true])
  })
  it('tells at most once a second, then once that it is done, and nothing after or when closed', async () => {
    const w = world({ batch: 1 }); const { search } = await w.pressed('search', 'example', 'example', { kind: 'any' })
    await w.c.pass(100); for (let i = 0; i < 3; i++) { w.bridge.arrive(search, 1); await w.c.pass(500) }
    const before = events(w, 'results'); expect(before.every(e => !e.done && e.search === search)).toBe(true); expect(before.length).toBeLessThanOrEqual(3); expect(before.length).toBeGreaterThan(1)
    w.bridge.arrive(search, 100, true); await w.c.pass(20000)
    const all = events(w, 'results'); expect(all.filter(e => e.done)).toEqual([all.at(-1)]); expect(all.at(-1)).toMatchObject({ pid: 'org.a', count: 5 }); expect(all.map(e => e.count)).toEqual([...all.map(e => e.count)].sort((a, b) => a - b))
    const v = await w.pressed('search', 'example', 'example'); await w.c.pass(10); await w.call('close', v.search); const n = w.kit.events.length; await w.c.pass(5000); expect(w.kit.events).toHaveLength(n)
  })
  it('ends when the network goes, and when the bridge knows it no longer', async () => {
    const w = world({ batch: 1 }); const { search } = await w.pressed('search', 'example', 'example'); await w.c.pass(600)
    w.bridge.states.set('example', 'connecting'); w.kit.states(); expect(events(w, 'results').at(-1)).toMatchObject({ search, done: true })
    w.bridge.states.set('example', 'ready'); w.kit.states(); await w.c.pass(3000)
    expect(events(w, 'state').map(e => e.state)).toEqual(['connecting', 'ready']); expect(events(w, 'results').filter(e => e.done)).toHaveLength(1)
    const b = await w.pressed('search', 'example', 'example'); w.bridge.searches.clear(); await w.c.pass(3000)
    expect(events(w, 'results').filter(e => e.search === b.search).at(-1)).toMatchObject({ done: true })
  })
})

describe('a folder', () => {
  it('opens with one press, with its further pages for a minute, and only with a page\'s own cursor', async () => {
    const w = world(); w.bridge.page = 2; const { items } = await w.find(); const { folder } = items[0]
    const a = await w.pressed('browse', folder)
    expect(a).toMatchObject({ name: 'Example Album', path: ['Music', 'Example Artist'], next: 'c1' }); expect(a.files).toHaveLength(2)
    const b = await w.call('browse', folder, { after: a.next }); expect(b.files.map(f => f.name)).toEqual(['cover.jpg']); expect(b.next).toBe(null)
    expect(await refused(w.call('browse', items.find(x => x.folder !== folder).folder))).toMatchObject({ code: 'activation' })
    await w.c.pass(NET_LIMITS.place + 1); expect(await refused(w.call('browse', folder, { after: a.next }))).toMatchObject({ code: 'activation' })
    const top = await w.pressed('browse', { network: 'shelf' }); expect(top.folders.map(d => d.name)).toEqual(['Old Films', 'Example Reader'])
    expect((await w.pressed('browse', top.folders[0].folder)).files[0]).toMatchObject({ name: 'Example Film.mp4', checked: true, free: null, queue: null })
  })
})

describe('from the review: names', () => {
  it('S4: neither the name of a listing or an item nor the next page hands over whose it is', async () => {
    const w = world(); Object.assign(w.bridge, { topName: 'example-person', page: 1, cursor: ' example-person' }); const { items } = await w.find()
    const top = await w.pressed('browse', items[0].from); expect(top.name).toBe('')
    const net = await w.pressed('browse', { network: 'example' }); expect(net.name).toBe('')
    const a = await w.pressed('browse', items[0].folder); const b = await w.call('browse', items[0].folder, { after: a.next }); expect(b.files.map(f => f.name)).toEqual(['02 Second Example.flac'])
    const real = w.bridge.networks.items; w.bridge.networks.items = async x => ({ ...await real(x), name: 'example-person' })
    const got = await w.pressed('fetch', [items[0].file]); expect(got.name).toBe('')
    expect(JSON.stringify([top, net, a, b, got])).not.toMatch(/example-person/)
    const H = (k, n) => `n${k}_${String(n).padStart(22, '0')}`
    const list = listingForPlugin({ folder: H('d', 1), from: H('p', 1), fromName: 'somebody', name: 'somebody', path: ['x', 'somebody'], files: [{ file: H('f', 1), from: H('p', 1), folder: H('d', 1), name: 'a.mp3', path: ['somebody', 'Album'], size: 1 }], folders: [{ folder: H('d', 2), name: 'somebody' }] })
    expect(JSON.stringify(list)).not.toMatch(/somebody/); expect(list.files[0].path).toEqual(['Album'])
  })
})

describe('from the review: Mote\'s own field and sheet', () => {
  it('M1: only the last text said by the user\'s keys counts, until the page shows anything else', () => {
    const t = createTyped()
    t.shows('from a link'); expect(t.is('from a link')).toBe(false)
    t.said('fo'); t.said('foo'); t.shows('fo'); expect([t.is('foo'), t.is('fo')]).toEqual([true, false]) // the page follows a moment later
    t.shows('foo'); expect(t.is('foo')).toBe(true); t.shows('foo'); expect(t.is('foo')).toBe(true)
    t.shows('from a link'); expect([t.is('foo'), t.is('from a link')]).toEqual([false, false]); t.shows('foo'); expect(t.is('foo')).toBe(false) // back
    t.said('foo'); t.shows('foo'); t.shows(null); t.shows('foo'); expect(t.is('foo')).toBe(false)
    t.said(''); expect(t.is('')).toBe(true); t.said(null); expect(t.is(null)).toBe(false)
  })
  it('M1: without leave a plugin\'s search() sends nothing, and the button names where the words would go', async () => {
    const w = world(); await w.c.pass(0)
    expect(await refused(w.call('search', 'example', 'marker7731 visitor'))).toMatchObject({ code: 'activation' })
    expect(w.bridge.log.some(x => /search$/.test(x.path))).toBe(false); expect(w.kit.nets.searches('org.a')).toBe('Example or Shelf')
    w.bridge.states.set('example', 'off'); w.kit.states(); expect(w.kit.nets.searches('org.a')).toBe('Shelf')
    w.add('org.few', [{ ...USES[0], use: ['fetch'] }]); expect(w.kit.nets.searches('org.few')).toBe(''); expect(w.kit.nets.searches('org.none')).toBe('')
  })
  it('S1: repeated clicks never agree: the buttons act half a second after the last of them', async () => {
    const c = clock(); const set = []; const arm = createArm({ timers: c.timers, set: on => set.push(on) })
    arm.start(); expect(arm.on).toBe(false)
    for (let i = 0; i < 9; i++) { await c.pass(200); arm.touch(); expect(arm.on).toBe(false) }
    await c.pass(499); expect(arm.on).toBe(false); await c.pass(1); expect(arm.on).toBe(true); arm.touch(); expect(arm.on).toBe(true)
    expect(set.at(-1)).toBe(true); arm.start(); expect([arm.on, set.at(-1)]).toEqual([false, false]); arm.stop(); await c.pass(1000); expect(arm.on).toBe(false)
  })
  const many = n => ({ sources: { example: [{ who: 'x', path: ['A'], files: Array.from({ length: n }, (_, i) => ({ name: `Example ${String(i).padStart(4, '0')}.flac`, size: 10 })) }], shelf: [] } })
  it('M4: files without a box go only with a whole folder, and the sheet says which it is', async () => {
    const w = world(many(230)); const { items } = await w.find(); const nets = w.kit.nets; const sent = () => w.bridge.log.at(-1).body
    w.kit.sheet = m => m.busy ? new Promise(() => {}) : { act: 'warm', picks: [m.rows[0].file] }
    expect(await nets.open('org.a', items[0].folder)).toBe(true); expect(sent()).toMatchObject({ files: [items[0].file], count: 1, size: 10 }); expect(sent().folder).toBeUndefined()
    const m = w.kit.sheets.at(-1)
    expect([m.sum, m.rest]).toEqual(['This folder has 230 files, 2300 B. All of them are fetched.', 'and 30 files more'])
    expect(m.some).toEqual({ sum: 'This folder has 230 files, 2300 B. Only the ticked ones are fetched.', rest: 'and 30 files more, which are not fetched' })
    w.kit.sheet = m => m.busy ? new Promise(() => {}) : { act: 'warm', picks: picksOf(m) }
    expect(await nets.open('org.a', items[0].folder)).toBe(true); expect(sent()).toMatchObject({ folder: items[0].folder, count: 230, size: 2300 })
  })
  const picksOf = m => m.rows.map(r => r.file)
  it('S8: a folder that is not as it was shown is not fetched', async () => {
    const w = world(many(230)); const { items } = await w.find(); const src = w.bridge.sources.example[0]
    w.kit.sheet = m => { if (!m.busy) src.files.push({ name: 'Later.flac', size: 10 }); return m.busy ? new Promise(() => {}) : { act: 'fetch', picks: picksOf(m) } }
    expect(await refused(w.pressed('fetch', items[0].folder))).toEqual({ code: 'failed', message: 'the folder is not as it was shown; look again' }); expect(w.kit.taken).toEqual([])
  })
  it('a folder of more than 2,000 files is never fetched as a whole', async () => {
    const w = world(many(2100)); const { items } = await w.find(); w.kit.sheet = m => m.busy ? new Promise(() => {}) : { act: 'warm', picks: picksOf(m) }
    expect(await refused(w.pressed('fetch', items[0].folder))).toMatchObject({ code: 'limit' })
    expect(await w.kit.nets.open('org.a', items[0].folder)).toBe(true); expect(w.bridge.log.at(-1).body).toMatchObject({ count: 200 }); const m = w.kit.sheets.at(-1); const says = { rest: 'and more files, which are not fetched', sum: 'This folder has more than 2,000 files. Only the ticked ones are fetched.' }
    expect(m).toMatchObject(says); expect(m.some).toEqual(says)
  })
  it('S2: an answer that does not say where it came from is no item', async () => {
    const w = world(); const { items } = await w.find(); const real = w.bridge.networks.items
    for (const nw of [undefined, null, 'x', { n: 'shelf' }]) { w.bridge.networks.items = async b => ({ ...await real(b), nw }); expect(await refused(w.pressed('fetch', [items[0].file]))).toMatchObject({ code: 'failed' }) }
    expect(w.kit.taken).toEqual([])
  })
  it('M3: warm, keep and play take no file of a network\'s item that is neither whole nor chosen, and use up no press', async () => {
    const w = world(); const h = 'b'.repeat(40); const asked = []
    w.deps.lib.get = x => x === h ? { h, files: [{ p: 'a.mp3' }, { p: 'b.mp3' }] } : null
    w.deps.cache.mode = async (...a) => { asked.push(a); return true }; w.deps.player.play = ({ i }) => { asked.push(['play', i]); return true }
    w.deps.asksFirst = (x, i, use) => i === 1 && (use !== 'play' || !w.started)
    const api = buildApi(pluginOf(), w.deps); const run = async (m, ...a) => api[m].fn(...a); w.p.press()
    for (const [m, ...a] of [['cache.warm', h, 1], ['cache.keep', h, 1], ['player.play', { h, i: 1 }]]) expect(await refused(run(m, ...a)), m).toEqual({ code: 'permission', message: 'this file comes from a network: ask for it with networks.fetch' })
    expect(asked).toEqual([]); expect(await run('cache.warm', h, 0)).toBe(true)
    w.started = true; w.p.press(); expect(await run('player.play', { h, i: 1 })).toBe(true); w.p.press(); expect(await refused(run('cache.keep', h, 1))).toMatchObject({ code: 'permission' })
    expect(asked).toEqual([[h, 0, 'warm'], ['play', 1]])
  })
  it('S5: a query holds nothing that cannot be seen', async () => {
    const w = world()
    for (const x of ['\ufe00', '\u{e0101}', '\u3164', '\u115f', '\u2800', '\u034f']) expect(await refused(w.pressed('search', 'example', 'song' + x)), x.codePointAt(0).toString(16)).toMatchObject({ code: 'bad-args' })
    expect(w.kit.nets.lines()).toEqual([])
  })
  it('S6: Mote says the state a network is in, not the one a plugin names', async () => {
    const w = world(); await w.c.pass(0); const say = s => w.kit.nets.notice('org.a', s)
    expect(say('signed-out')).toBe(null)
    w.bridge.states.set('shelf', 'off'); w.kit.states(); expect(say('signed-out')).toBe('Shelf is off.'); expect(say('off')).toBe('Shelf is off.')
  })
})

describe('fetching', () => {
  it('asks in Mote\'s own sheet first, with whose it is, which the plugin never hears', async () => {
    const w = world(); const { items } = await w.find(); const [a, b] = items
    const got = await w.pressed('fetch', [b.file, a.file, a.file])
    expect(w.kit.sheets).toEqual([{ title: '“Finder” · Example', lead: '“Finder” asks to fetch 2 files.', of: 'From “example-person” on Example', busy: null, problem: null, rows: [b, a].map(f => ({ file: f.file, name: f.name, size: f.size + ' B', picked: null })), rest: null, some: null, sum: `2 files, ${a.size + b.size} B`, acts: [{ id: 'fetch', label: 'fetch' }], more: false }])
    expect(got).toEqual({ h: expect.stringMatching(/^[0-9a-f]{40}$/), name: 'Example Album', files: [{ file: b.file, i: 1 }, { file: a.file, i: 0 }] })
    expect(w.bridge.log.at(-1)).toMatchObject({ path: '/net/items', body: { mode: 'warm', by: 'org.a' } }); expect(w.deps.calls).toContainEqual(['take', got.h, 'org.a'])
    expect((await w.call('results', (await w.find()).search)).items.find(x => x.file === a.file).have).toEqual({ h: got.h, i: 0 })
  })
  it('cancelled, or closed: nothing is fetched', async () => {
    const w = world({ kit: { sheet: () => null } }); const { items } = await w.find()
    for (const what of [[items[0].file], items[0].folder]) expect(await refused(w.pressed('fetch', what))).toEqual({ code: 'activation', message: 'the user did not confirm' })
    expect(w.bridge.log.some(x => x.path === '/net/items')).toBe(false); expect(await w.call('transfers')).toEqual([])
  })
  it('a whole folder is read first and shown, then keep and play need their own permission', async () => {
    const w = world(); const { items } = await w.find(); const { folder } = items[0]; w.bridge.page = 2
    const got = await w.pressed('fetch', folder, { keep: true, play: true })
    expect(w.kit.sheets.map(m => [m.busy, m.rows.length, m.acts.length])).toEqual([['Reading the folder…', 0, 0], [null, 3, 1]]); expect(w.kit.sheets[1].lead).toBe('“Finder” asks to fetch and keep 3 files and play.')
    expect(got.files.map(f => f.i)).toEqual([0, 1, 2]); expect(w.bridge.log.at(-1).body.mode).toBe('keep'); expect(w.deps.calls).toContainEqual(['play', { h: got.h, i: 0 }])
    const p = w.add('org.b', USES, ['networks']); const r = await w.find('example', p); p.press()
    expect(await refused(p.call('fetch', [r.items[0].file], { keep: true }))).toMatchObject({ code: 'permission' }); expect(await refused(p.call('fetch', [r.items[0].file], { play: true }))).toMatchObject({ code: 'permission' })
  })
  it('a folder that cannot be read says why, one question at a time, and a plugin that stops takes its question along', async () => {
    const w = world(); const { items } = await w.find(); let say; w.kit.sheet = () => new Promise(resolve => { say = resolve })
    w.p.press(); w.bridge.fail = { status: 504 }; expect(await refused(w.call('fetch', items[0].folder))).toEqual({ code: 'failed', message: 'the other side did not answer' })
    const first = refused(w.pressed('fetch', [items[0].file])); await w.c.pass(1)
    expect(await refused(w.pressed('fetch', [items[1].file]))).toEqual({ code: 'activation', message: 'another question is open' })
    w.bridge.states.set('example', 'stopped'); w.kit.states(); say({ act: 'fetch' }); expect(await first).toMatchObject({ code: 'unavailable' })
    w.bridge.states.set('example', 'ready'); w.kit.states()
    const last = refused(w.pressed('fetch', [items[0].file])); await w.c.pass(1); w.kit.nets.stop('org.a'); expect(await last).toMatchObject({ code: 'activation' })
    expect(w.bridge.log.some(x => x.path === '/net/items')).toBe(false)
    expect(await refused(w.call('list'))).toMatchObject({ code: 'stopped' })
  })
  it('what the user agreed to is theirs, also when the plugin stops before the bridge has answered', async () => {
    const w = world(); const { items } = await w.find(); const real = w.bridge.networks.items; let go
    w.bridge.networks.items = async b => { await new Promise(resolve => { go = resolve }); return real(b) }
    const p = refused(w.pressed('fetch', [items[0].file])); await w.c.pass(1); w.kit.nets.stop('org.a'); go(); await p
    expect(w.kit.taken).toHaveLength(1)
  })
  it('an answer that is no item of that network is none', async () => {
    const w = world(); const { items } = await w.find(); const real = w.bridge.networks.items
    for (const odd of [{ net: 'shelf' }, { infoHash: 'x' }, { files: [] }, { net: undefined }]) { w.bridge.networks.items = async b => ({ ...await real(b), ...odd }); expect(await refused(w.pressed('fetch', [items[0].file]))).toMatchObject({ code: 'failed' }) }
    expect(w.kit.taken).toEqual([])
  })
  it('waits for some of them once 64 are on their way', async () => {
    const files = Array.from({ length: 70 }, (_, i) => ({ name: `Example ${i}.flac`, size: 10 }))
    const w = world({ sources: { example: [{ who: 'x', path: ['A'], files }], shelf: [] } }); const { items } = await w.find()
    await w.pressed('fetch', items.slice(0, 63).map(f => f.file)); await w.pressed('fetch', [items[63].file])
    expect(await refused(w.pressed('fetch', [items[64].file]))).toEqual({ code: 'limit', message: 'too many downloads waiting; let some finish' })
  })
})

describe('downloads', () => {
  const going = async (o) => { const w = world(o); const { items } = await w.find(); const got = await w.pressed('fetch', [items[0].file, items[1].file]); return { w, items, got, h: got.h } }
  it('are told in order, at most once a second between two states, and end once', async () => {
    const { w, h } = await going(); const list = async (next, ms = 100) => { w.bridge.file(h, 0, next); w.kit.downloads(); await w.c.pass(ms) }
    await list({ status: 'queued', place: 4 }); await list({ status: 'queued', place: 3 }); await list({ status: 'fetching', have: 5, down: 10, eta: 9 })
    expect((await w.call('transfers')).find(t => t.i === 0)).toEqual({ h, i: 0, file: expect.any(String), name: '01 Example Song.flac', state: 'fetching', have: 5, length: 30000000, speed: 10, eta: 9, place: null, why: null, moved: false })
    for (let n = 6; n < 26; n++) await list({ status: 'fetching', have: n })
    await list('whole', 5000); await list('whole', 5000)
    const e = events(w, 'transfer').filter(x => x.i === 0)
    expect(e.map(x => x.state).filter((s, i, l) => s !== l[i - 1])).toEqual(['asking', 'queued', 'fetching', 'done']); expect(e.filter(x => x.state === 'fetching').length).toBeLessThanOrEqual(5)
    expect(e.at(-1)).toEqual({ pid: 'org.a', type: 'transfer', h, i: 0, state: 'done', have: 30000000, length: 30000000, place: null, why: null })
    expect(events(w, 'transfer').filter(x => x.i === 1).map(x => x.state)).toEqual(['asking'])
  })
  it('stop with the network and start again by themselves; a failure has one of the fixed words', async () => {
    const { w, h } = await going(); w.bridge.file(h, 0, { status: 'fetching', have: 5 }); w.kit.downloads()
    w.bridge.states.set('example', 'stopped'); w.kit.states(); expect((await w.call('transfers')).map(t => [t.state, t.why])).toEqual([['stopped', 'gate'], ['stopped', 'gate']])
    w.kit.downloads(); expect((await w.call('transfers'))[0].state).toBe('stopped') // the list is a moment behind
    w.bridge.states.set('example', 'ready'); w.kit.states(); expect((await w.call('transfers'))[0].state).toBe('asking')
    w.bridge.file(h, 0, { status: 'failed', why: 'offline' }); w.bridge.file(h, 1, { status: 'failed', why: 'their own words' }); w.kit.downloads()
    expect((await w.call('transfers')).map(t => [t.state, t.why]).sort()).toEqual([['failed', null], ['failed', 'offline']])
  })
  it('another person\'s copy: the same file, from its start', async () => {
    const { w, h, items } = await going(); w.bridge.file(h, 0, { status: 'fetching', have: 5 }); w.kit.downloads()
    w.bridge.moved = [{ h, i: 0, at: w.c.now() + 1, fromName: 'one', toName: 'two' }]; w.bridge.file(h, 0, { have: 0 }); w.kit.downloads()
    expect((await w.call('transfers')).find(t => t.i === 0)).toMatchObject({ moved: true, file: null, have: 0 }); expect(items[0].have).toBe(null)
  })
  it('only its own are told, listed and cancelled', async () => {
    const { w, h } = await going(); const other = w.add('org.b')
    expect(await other.call('transfers')).toEqual([]); expect(await refused(other.call('cancel', h))).toMatchObject({ code: 'not-found' }); expect(new Set(w.kit.events.map(e => e.pid))).toEqual(new Set(['org.a']))
    expect(await w.call('cancel', h, 0)).toBe(true); expect((await w.call('transfers')).map(t => t.state).sort()).toEqual(['asking', 'cancelled'])
    expect(await refused(w.call('cancel', h, 0))).toMatchObject({ code: 'not-found' }); expect(await w.call('cancel', h)).toBe(true)
  })
  it('one the user chose otherwise, had already, or took off the list is not the plugin\'s to stop', async () => {
    const { w, h, items } = await going()
    w.bridge.items.get(h).files[0].mode = 'keep'; expect(await refused(w.call('cancel', h, 0))).toMatchObject({ code: 'not-found' })
    const other = w.add('org.b'); const r = await w.find('example', other); other.press(); await other.call('fetch', [r.items[1].file]); expect(await refused(other.call('cancel', h, 1))).toMatchObject({ code: 'not-found' })
    w.kit.downloads(); w.bridge.file(h, 1, 'dropped'); w.kit.downloads(); await w.c.pass(1); expect((await w.call('transfers')).find(t => t.i === 1).state).toBe('cancelled')
    w.bridge.file(h, 0, 'whole'); w.kit.downloads(); await w.c.pass(1); const n = events(w, 'transfer').length
    expect(await w.pressed('fetch', [items[0].file])).toMatchObject({ h }); expect(events(w, 'transfer').slice(n)).toMatchObject([{ i: 0, state: 'done' }])
  })
})

describe('a row or an action that Mote draws itself', () => {
  const picks = m => m.rows.filter(r => r.picked !== false).map(r => r.file)
  it('opens Mote\'s sheet; the plugin hears nothing', async () => {
    const w = world(); const { items } = await w.find(); const [{ file }] = items; const nets = w.kit.nets; const n = w.kit.events.length
    expect([nets.rowOk('org.a', file), nets.rowOk('org.a', items[0].folder), nets.rowOk('org.b', file), nets.rowOk('org.a', items[0].from), nets.rowOk('org.a', 'x'), nets.rowOk('org.a', null)]).toEqual([true, true, false, false, false, false])
    for (const [act, mode] of [['play', 'stream'], ['warm', 'warm'], ['keep', 'keep']]) { w.kit.sheet = m => ({ act, picks: picks(m) }); expect(await nets.open('org.a', file)).toBe(true); expect(w.bridge.log.at(-1).body).toMatchObject({ mode, files: [file] }) }
    expect(w.kit.sheets[0]).toMatchObject({ title: '01 Example Song.flac', lead: null, of: 'From “example-person” on Example', more: true, acts: [{ id: 'play' }, { id: 'warm' }, { id: 'keep' }] })
    expect(w.deps.calls.filter(c => c[0] === 'play')).toHaveLength(1); expect(await w.call('transfers')).toEqual([]); expect(w.kit.events).toHaveLength(n)
    w.kit.sheet = () => null; expect(await nets.open('org.a', file)).toBe(false)
    expect(await refused(nets.open('org.b', file))).toMatchObject({ code: 'not-found' })
  })
  it('more from this folder: its files to choose from, the first one chosen', async () => {
    const w = world(); const { items } = await w.find(); const never = new Promise(() => {})
    const answers = [() => ({ act: 'more', picks: [] }), m => ({ act: 'warm', picks: m.rows.slice(0, 2).map(r => r.file) })]
    w.kit.sheet = m => m.busy ? never : answers.shift()(m)
    expect(await w.kit.nets.open('org.a', items[0].file)).toBe(true); expect(w.kit.sheets.map(m => m.busy)).toEqual([null, 'Reading the folder…', null])
    expect(w.kit.sheets.at(-1).rows.map(r => r.picked)).toEqual([true, false, false]); expect(w.bridge.log.at(-1).body.files).toHaveLength(2)
    w.kit.sheet = m => m.busy ? { act: 'keep', picks: [] } : { act: 'keep', picks: picks(m) } // an answer before the files are shown is none
    expect(await w.kit.nets.open('org.a', items[0].folder)).toBe(true); expect(w.kit.sheets.at(-1).rows.every(r => r.picked)).toBe(true); expect(w.bridge.log.at(-1).body).toMatchObject({ mode: 'keep' })
  })
  it('a folder that does not answer keeps the file it began with', async () => {
    const w = world(); const { items } = await w.find(); const answers = [() => { w.bridge.fail = { status: 504 }; return { act: 'more', picks: [] } }, () => null]
    w.kit.sheet = m => m.busy ? new Promise(() => {}) : answers.shift()(m); expect(await w.kit.nets.open('org.a', items[0].file)).toBe(false)
    expect(w.kit.sheets.at(-1)).toMatchObject({ problem: 'The other side did not say what is in this folder.', rows: [{ name: '01 Example Song.flac' }] })
    w.kit.sheets.length = 0; w.kit.sheet = m => m.busy ? null : { act: 'keep', picks: [] } // closed while it is read
    const n = w.bridge.log.filter(x => x.path === '/net/items').length
    expect(await w.kit.nets.open('org.a', items[0].folder)).toBe(false); expect(w.kit.sheets.every(m => m.busy)).toBe(true); expect(w.bridge.log.filter(x => x.path === '/net/items')).toHaveLength(n)
  })
})

describe('the two example plugins, end to end', () => {
  const NAMES = { version: '1.0.0', author: 'An Author', license: 'MIT', description: 'An example.', main: 'main.js', files: ['main.js'], mote: 1 }
  const start = async (files, o = {}) => {
    const bridge = createNetworkBridge(o); const deps = fakeDeps(); const kit = fakeNetworks(bridge, deps, o)
    const p = await runPlugin(files, { deps, level: 10, networks: kit }); return { bridge, deps, kit, p }
  }
  it('a finder on a network of persons', async () => {
    const { bridge, kit, p } = await start({
      'plugin.json': { ...NAMES, id: 'io.github.example.finder', name: 'Finder', api: 10, permissions: ['networks', 'search'], networks: [USES[0]], contributes: { search: [{ id: 'finder', label: 'finder' }] } },
      'main.js': `const open = new Map(); const heard = []
        mote.on('networks', e => heard.push(e.type))
        module.exports = { async search ({ query, round }) {
          const [net] = await mote.networks.list()
          if (net.state !== 'ready') return { items: [], notice: net.state }
          if (!open.has(query)) open.set(query, (await mote.networks.search('example', query)).search)
          const r = await mote.networks.results(open.get(query), { limit: 200, wait: round ? 0 : 1500 })
          return { items: r.items.filter(f => f.ext === 'flac' || (f.audio.bitrate || 0) >= 256).map(f => ({ title: f.name, subtitle: f.path.join(' / '), size: f.size, net: f.file })), again: r.done ? undefined : 2000 }
        }, async event () { return heard } }`
    }, { batch: 1 })
    const a = await p.search({ query: 'example' }); expect(a).toMatchObject({ again: 2000, notice: null }); expect(a.items).toHaveLength(1); expect(a.items[0]).toMatchObject({ title: '01 Example Song.flac', hash: null, net: expect.stringMatching(/^nf_/) })
    bridge.arrive([...bridge.searches.keys()][0], 100, true); await new Promise(resolve => setTimeout(resolve, 700))
    const b = await p.search({ query: 'example', round: 1 }); expect(b.again).toBe(0); expect(b.items.map(x => x.title)).toEqual(['01 Example Song.flac', '02 Second Example.flac', 'Example Song.mp3']); expect(b.items[0].net).toBe(a.items[0].net)
    expect(await kit.nets.open(p.id, b.items[0].net)).toBe(true); expect(await p.call('event', {})).toContain('results')
    bridge.states.set('example', 'signed-out'); kit.states(); const c = await p.search({ query: 'example' })
    expect(c).toMatchObject({ items: [], notice: 'signed-out' }); expect(providerState({ pages: [], notice: c.notice })).toBe('notice'); expect(kit.nets.notice(p.id, c.notice)).toBe('You are not signed in to Example.')
    p.close(); expect(kit.nets.rowOk(p.id, b.items[0].net)).toBe(false)
  })
  it('a shelf of films and books on servers', async () => {
    const { kit, deps, p } = await start({
      'plugin.json': { ...NAMES, id: 'io.github.example.shelf', name: 'Shelf Reader', api: 10, permissions: ['networks', 'ui'], networks: [{ ...USES[1], use: ['browse', 'fetch'] }], contributes: { tabs: [{ id: 'shelf', label: 'shelf' }] } },
      'main.js': `let here = null
        module.exports = {
          async view () {
            const [net] = await mote.networks.list()
            if (net.state !== 'ready') return { type: 'notice', text: 'Turn on Shelf in Mote.' }
            if (!here) return { type: 'button', label: 'Open the shelf', action: 'top' }
            return { type: 'list', children: [...here.folders.map(d => ({ type: 'item', title: d.name, action: { event: 'into', value: d.folder } })), ...here.files.map(f => ({ type: 'item', title: f.name, action: { net: f.file } }))] }
          },
          async event ({ event, value }) {
            if (event === 'top') here = await mote.networks.browse({ network: 'shelf' })
            if (event === 'into') here = await mote.networks.browse(value)
          } }`
    })
    const { check } = await import('../js/plugin-view.js'); const view = async () => check(await p.call('view', {}), { nets: true })
    expect(await view()).toMatchObject({ type: 'button' }); await p.call('event', { event: 'top' })
    const top = await view(); expect(top.children.map(x => x.title)).toEqual(['Old Films', 'Example Reader']); await p.call('event', top.children[0].action)
    const film = await view(); expect(film.children[0]).toMatchObject({ title: 'Example Film.mp4', action: { net: expect.stringMatching(/^nf_/) } })
    expect(await kit.nets.open(p.id, film.children[0].action.net)).toBe(true); expect(deps.calls.some(c => c[0] === 'play')).toBe(true); expect(kit.sheets[0].of).toBe('From “shelf.example.org” on Shelf')
    p.close()
  })
})
