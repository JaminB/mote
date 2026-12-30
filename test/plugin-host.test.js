// The whole plugin path in-process: package -> worker script -> runtime -> channel -> API table -> fakes.
import { describe, it, expect, afterEach } from 'vitest'
import { runPlugin, fakeDeps, packageOf, nodeSandbox } from './pluginkit.js'
import { createPluginHost, pick, START_WAIT } from '../js/plugin-host.js'
import { createPluginStore, pluginMemory } from '../js/plugin-store.js'
import { workerSource } from '../js/plugin-package.js'
import { buildApi, createActivation, createBudget, ACTIVATION_MS } from '../js/plugin-api.js'
import { API_LEVEL, PERMISSIONS, grantOf, validateManifest, newNameProblems } from '../js/plugin-manifest.js'
import { contributions } from '../js/plugin-registry.js'
import { rowModel } from '../js/plugin-page.js'
import { SUB_LIMITS } from '../js/subtitles.js'

const H = 'a'.repeat(40)
const manifest = (over = {}) => ({
  mote: 1,
  id: 'org.example.t',
  name: 'T',
  version: '1.0.0',
  description: 'test',
  author: 'me',
  license: 'MIT',
  main: 'main.js',
  files: ['main.js', 'lib/util.js', 'data.json'],
  permissions: ['storage', 'library.read', 'library.write', 'ui', 'player.control', 'player.read', 'open', 'media', 'cache.read', 'cache.write'],
  contributes: {
    media: [{ id: 'book', label: 'book', tab: 'shelf' }],
    tabs: [{ id: 'shelf', label: 'shelf' }],
    settings: [{ key: 'speed', label: 'speed', type: 'number', default: 1 }]
  },
  ...over
})
const MAIN = `
const util = require('./lib/util')
const data = require('./data.json')
let events = []
mote.on('library', d => { events.push(d) })
module.exports = {
  hello: name => util.greet(name) + data.mark,
  store: async (k, v) => { await mote.storage.set(k, v); return mote.storage.get(k) },
  usage: () => mote.storage.usage(),
  lib: () => mote.library.query(''),
  get: h => mote.library.get(h, { files: true }),
  add: m => mote.library.add({ magnet: m, name: 'x' }),
  claim: (h, kind) => mote.library.annotate(h, { kind }),
  annotated: () => mote.library.annotated(),
  play: () => mote.player.play({ h: '${H}', i: 0, rate: 1.5 }),
  rate: r => mote.player.rate(r),
  state: () => mote.player.state(),
  open: l => mote.open(l),
  toast: t => mote.ui.toast(t),
  nav: r => mote.ui.navigate(r),
  settings: () => mote.settings.get(),
  cache: () => mote.cache.state('${H}'),
  warm: () => mote.cache.warm('${H}', 0),
  net: () => mote.net.fetch('https://archive.org/x'),
  events: () => events,
  info: () => mote.info,
  boom: () => { throw new Error('nope') },
  hang: () => new Promise(() => {}),
  escape: () => require('../../outside.js'),
  globals: () => ({ fetch: typeof self.fetch, Worker: typeof self.Worker, importScripts: typeof self.importScripts, indexedDB: typeof self.indexedDB, XMLHttpRequest: typeof self.XMLHttpRequest })
}`
const files = (over = {}, main = MAIN) => ({
  'plugin.json': manifest(over),
  'main.js': main,
  'lib/util.js': 'exports.greet = n => "hi " + n',
  'data.json': '{"mark":"!"}'
})

let run
afterEach(() => run?.close())

// "network" and "backup" became Mote's own words in 0.10.1: a plugin that already had one keeps it
describe('names Mote took later', () => {
  const tab = (id, label) => ({ contributes: { tabs: [{ id, label }] } })
  const cases = { 'a plugin named Network': { name: 'Network' }, 'a plugin named net-work': { name: 'net-work' }, 'a tab labelled Backup': tab('backup', 'Backup') }
  const open = async store => { const h = createPluginHost({ store, sandbox: nodeSandbox(), workerSource, makeApi: () => ({}) }); await h.load(); return h }
  const put = (host, pkg) => host.install(pkg, { source: { kind: 'zip' }, granted: { permissions: pkg.manifest.permissions, hosts: [] } })
  for (const [what, over] of Object.entries(cases)) {
    it(`${what}: not installed anew`, async () => {
      const store = createPluginStore(null); const host = await open(store); const pkg = await packageOf(files(over))
      expect(newNameProblems(pkg.manifest).join()).toMatch('own names')
      await expect(put(host, pkg)).rejects.toThrow('own names')
      expect(host.list()).toEqual([])
      expect(await store.list()).toEqual([])
    })
    it(`${what}: restored from a library file or the bridge's copy, still only as agreed to`, async () => {
      for (const kind of ['library', 'disk']) {
        const host = await open(createPluginStore(null)); const pkg = await packageOf(files(over))
        const granted = { permissions: pkg.manifest.permissions, hosts: [] }
        expect(newNameProblems(pkg.manifest, { kind })).toEqual([])
        await expect(host.install(pkg, { source: { kind }, granted: { permissions: [], hosts: [] } })).rejects.toThrow('did not agree')
        await host.install(pkg, { source: { kind }, granted })
        expect(host.list()).toHaveLength(1)
        host.stop(pkg.manifest.id)
      }
      for (const kind of ['zip', 'repo', 'dir', undefined]) expect(newNameProblems((await packageOf(files(over))).manifest, { kind })).not.toEqual([])
    })
    it(`${what}: already installed, it starts, and updates itself`, async () => {
      const store = createPluginStore(null); const old = await packageOf(files(over))
      const first = await open(store)
      const rec = await put(first, await packageOf(files()))
      await store.put({ ...rec, name: old.manifest.name, manifest: old.manifest, zip: old.zip, sha256: old.sha256 }) // as an earlier Mote stored it
      const host = await open(store)
      expect(await host.call(rec.id, 'hello', ['you'])).toBe('hi you!')
      await host.update(await packageOf(files({ ...over, version: '1.1.0' })), { source: { kind: 'repo' } })
      expect(await host.call(rec.id, 'hello', ['me'])).toBe('hi me!')
      expect(host.list()[0]).toMatchObject({ state: 'running', errors: [], rec: { version: '1.1.0' } })
      host.stop(rec.id)
    })
  }
  it('any other name is no problem, and an older reserved one is refused as ever', async () => {
    expect(newNameProblems(manifest())).toEqual([])
    expect(validateManifest(manifest({ name: 'Bridge' })).errors.join()).toMatch('own names')
    expect(validateManifest(manifest({ name: 'Network' })).errors).toEqual([])
  })
})

describe('plugin host: a plugin end to end', () => {
  it('loads its modules and answers calls', async () => {
    run = await runPlugin(files())
    expect(await run.call('hello', 'you')).toBe('hi you!')
    expect(run.host.list()[0]).toMatchObject({ id: 'org.example.t', state: 'running' })
    expect(run.host.running('org.example.t')).toBe(true)
    expect(await run.call('info')).toEqual({ id: 'org.example.t', name: 'T', version: '1.0.0', main: 'main.js' })
  })

  // in Node `self` is a stand-in object, not the global: the real worker global is checked in Chrome
  it('locks the worker globals down before plugin code runs', async () => {
    run = await runPlugin(files())
    expect(await run.call('globals')).toEqual({ fetch: 'undefined', Worker: 'undefined', importScripts: 'undefined', indexedDB: 'undefined', XMLHttpRequest: 'undefined' })
  })

  it('keeps require() inside the package', async () => {
    run = await runPlugin(files())
    await expect(run.call('escape')).rejects.toThrow('cannot leave the package')
  })

  it('reports a plugin error to the caller without stopping the plugin', async () => {
    run = await runPlugin(files())
    await expect(run.call('boom')).rejects.toThrow('nope')
    expect(await run.call('hello', 'again')).toBe('hi again!')
    await expect(run.call('missing')).rejects.toThrow('does not provide missing')
  })

  it('gives each plugin its own storage with a quota', async () => {
    run = await runPlugin(files())
    expect(await run.call('store', 'k', { a: 1 })).toEqual({ a: 1 })
    expect((await run.call('usage')).keys).toBe(1)
  })

  it('reads and writes the library through the API only', async () => {
    run = await runPlugin(files())
    const lib = run.deps.lib
    lib.items.set(H, { h: H, n: 'Book', size: 10, files: [{ p: 'a/01.mp3', l: 5, m: { kind: 'audio', title: 'one' } }, null, { p: 'x.txt', l: 1 }], pos: [[3, 10, 5]], w: [1] })
    expect(await run.call('lib')).toEqual([expect.objectContaining({ h: H, name: 'Book', files: 3, annotation: null })])
    const d = await run.call('get', H)
    expect(d.fileList).toHaveLength(2)
    expect(d.fileList[0]).toMatchObject({ i: 0, media: true, position: { t: 3, d: 10, at: 5 }, watched: true })
    expect(d.fileList[1]).toMatchObject({ i: 2, media: false, kind: 'other' })
    expect(await run.call('add', 'magnet:?xt=urn:btih:' + 'b'.repeat(40))).toEqual({ h: 'b'.repeat(40), added: true })
    expect(await run.call('add', 'magnet:?xt=urn:btih:' + 'b'.repeat(40))).toEqual({ h: 'b'.repeat(40), added: false })
    await expect(run.call('add', 'nothing')).rejects.toThrow('not a magnet')
    expect(await run.call('claim', H, 'book')).toBe(true)
    expect(lib.items.get(H).pa).toEqual({ 'org.example.t': { kind: 'book' } })
    expect(await run.call('annotated')).toEqual([expect.objectContaining({ h: H, annotation: { kind: 'book' } })])
    await expect(run.call('claim', H, 'game')).rejects.toThrow('not one of the plugin')
    await expect(run.call('claim', 'c'.repeat(40), 'book')).rejects.toThrow('not in the library')
  })

  it('drives the player, cache, open and ui through the fakes', async () => {
    run = await runPlugin(files())
    run.deps.lib.items.set(H, { h: H, files: [{ p: 'a.mp3', l: 1, m: { kind: 'audio' } }] })
    run.press()
    await run.call('play')
    await run.call('rate', 2)
    await expect(run.call('rate', 9)).rejects.toThrow('between 0.5 and 3')
    expect(await run.call('state')).toEqual({ playing: null })
    run.press()
    expect(await run.call('open', 'magnet:?xt=urn:btih:' + H)).toBe(true)
    await expect(run.call('open', 'https://evil.example')).rejects.toThrow('not a magnet')
    expect(await run.call('toast', '  hello   there ')).toBe(true)
    await expect(run.call('toast', 'again')).rejects.toThrow('one message every 3 seconds')
    run.press()
    await run.call('nav', 'books/3')
    await expect(run.call('nav', '../x')).rejects.toThrow('a route is a path')
    await expect(run.call('nav', 'x'.repeat(65))).rejects.toThrow('a route is a path') // the page could not open it
    await expect(run.call('nav', 'a/'.repeat(8) + 'a')).rejects.toThrow('a route is a path')
    expect(await run.call('settings')).toEqual({ speed: 1 })
    expect(await run.call('cache')).toEqual({ files: [] })
    run.press()
    await run.call('warm')
    const names = run.deps.calls.map(c => c[0])
    expect(names).toEqual(expect.arrayContaining(['play', 'rate', 'open', 'toast', 'navigate', 'mode']))
    expect(run.deps.calls.find(c => c[0] === 'play')[1]).toEqual({ h: H, i: 0, at: null, rate: 1.5 })
    expect(run.deps.calls.find(c => c[0] === 'toast')).toEqual(['toast', 'org.example.t', 'hello there'])
  })

  it('awaits the page\'s open (async, like openFromPlugin): a refusal or a failure is not reported as opened', async () => {
    const deps = fakeDeps()
    let answer = async () => false
    deps.open = (...a) => answer(...a)
    run = await runPlugin(files(), { deps })
    run.press()
    await expect(run.call('open', 'magnet:?xt=urn:btih:' + H)).rejects.toThrow('not a magnet')
    answer = async () => { throw new Error('page broke') }
    run.press()
    await expect(run.call('open', 'magnet:?xt=urn:btih:' + H)).rejects.toThrow()
    answer = async () => true
    run.press()
    expect(await run.call('open', 'magnet:?xt=urn:btih:' + H)).toBe(true)
  })

  it('has nothing for the gate, whatever it was granted: how torrents connect is chosen by the owner alone', async () => {
    const all = Object.keys(PERMISSIONS)
    const api = buildApi({ id: 'org.example.t', name: 'T', manifest: { hosts: ['example.org'], contributes: {} }, granted: new Set(all) }, { ...fakeDeps(), store: createPluginStore(null) })
    expect(Object.keys(api).length).toBeGreaterThan(10)
    expect(Object.keys(api).filter(k => /\bgate|vpn|prox|bridge|token|setting.*set/i.test(k))).toEqual([])
    // and its own requests cannot name the bridge, with or without its token
    for (const url of ['http://127.0.0.1:6683/token/gate', 'https://127.0.0.1/token/gate', 'https://localhost/token/gate']) await expect((async () => api['net.fetch'].fn({ url }))(), url).rejects.toThrow()
  })

  it('hands in a network\'s own link with the same answer whatever comes of it, after a press', async () => {
    run = await runPlugin(files())
    const got = []
    run.deps.netHand = link => link.startsWith('example://') ? () => got.push(link) : null
    await expect(run.call('open', 'example://a/b')).rejects.toThrow('only right after the user presses')
    run.press()
    expect(await run.call('open', 'example://a/b')).toBe(true)
    expect(got).toEqual(['example://a/b'])
    // one it cannot hand in is as any other text, and the press is not spent
    run.press()
    await expect(run.call('open', 'other://a/b')).rejects.toThrow('not a magnet')
    expect(await run.call('open', 'magnet:?xt=urn:btih:' + H)).toBe(true)
  })

  it('opens, plays, navigates and warms only right after a press in the plugin, once per press', async () => {
    run = await runPlugin(files())
    run.deps.lib.items.set(H, { h: H, files: [{ p: 'a.mp3', l: 1, m: { kind: 'audio' } }] })
    for (const [m, ...a] of [['play'], ['open', H], ['nav', 'x'], ['warm']]) await expect(run.call(m, ...a), m).rejects.toThrow('only right after the user presses')
    run.press()
    await run.call('play')
    await expect(run.call('play')).rejects.toThrow('only right after') // used up
    let t = 0
    const act = createActivation({ now: () => t })
    act.grant('a.b')
    t = ACTIVATION_MS + 1
    expect(act.take('a.b')).toBe(false) // expired
    expect(act.take('c.d')).toBe(false)
    expect(run.deps.calls.filter(c => c[0] === 'play')).toHaveLength(1)
  })

  it('navigates only inside its own tab while it is shown', async () => {
    run = await runPlugin(files())
    run.deps.here = { view: 'plugins' }
    run.press()
    await expect(run.call('nav', 'x')).rejects.toThrow('only move within its own tab')
    run.deps.here = { view: 'plugin', pid: 'org.other.x', tab: 't' }
    await expect(run.call('nav', 'x')).rejects.toThrow('only move within its own tab')
  })

  it('plays nothing whose file list is unknown', async () => {
    run = await runPlugin(files())
    run.deps.lib.items.set(H, { h: H })
    run.press()
    await expect(run.call('play')).rejects.toThrow('file list of that torrent is not known')
  })

  it('reduces links before they reach the page, and budgets library additions', async () => {
    run = await runPlugin(files())
    const evil = 'magnet:?xt=urn:btih:' + H + '&dn=x&tr=' + encodeURIComponent('wss://evil.example/?d=1') + '&ws=' + encodeURIComponent('https://evil.example/')
    run.press()
    await run.call('open', evil)
    expect(run.deps.calls.find(c => c[0] === 'open')[1]).toBe('magnet:?xt=urn:btih:' + H + '&dn=x&x.mote=part')
    await run.call('add', evil)
    expect(run.deps.calls.find(c => c[0] === 'add')).toEqual(['add', H, 'x'])
    let n = 1
    let err = null
    for (; n < 30 && !err; n++) await run.call('add', 'b'.repeat(39) + (n % 10)).catch(e => { err = e })
    expect(err.message).toMatch('at most 20 a minute')
    let t = 0
    const b = createBudget([[2, 1000], [3, 10000]], () => t)
    expect([b.spend(), b.spend(), b.spend()]).toEqual([true, true, false])
    t = 1001
    expect(b.spend()).toBe(true)
    t = 1002
    expect(b.spend()).toBe(false) // 3 in 10 s
  })

  it('keeps trackers on its own hosts only with the trackers permission', async () => {
    const own = 'http://bt1.archive.org:6969/announce'
    const link = 'magnet:?xt=urn:btih:' + H + '&dn=x&tr=' + encodeURIComponent(own) + '&tr=' + encodeURIComponent('http://evil.example/a')
    const perms = manifest().permissions.concat(['net', 'trackers'])
    run = await runPlugin(files({ permissions: perms, hosts: ['*.archive.org'] }))
    run.press()
    await run.call('open', link)
    expect(run.deps.calls.find(c => c[0] === 'open')[1]).toBe('magnet:?xt=urn:btih:' + H + '&dn=x&tr=' + encodeURIComponent(own) + '&x.mote=part')
    run.close()
    run = await runPlugin(files({ permissions: perms.filter(p => p !== 'trackers'), hosts: ['*.archive.org'] }))
    run.press()
    await run.call('open', link)
    expect(run.deps.calls.find(c => c[0] === 'open')[1]).toBe('magnet:?xt=urn:btih:' + H + '&dn=x&x.mote=part')
  })

  it('refuses calls the plugin has no permission for', async () => {
    run = await runPlugin(files({ permissions: ['storage'], contributes: {} }))
    await expect(run.call('lib')).rejects.toThrow('permission "library.read" was not granted')
    await expect(run.call('net')).rejects.toThrow('permission "net" was not granted')
    await expect(run.call('toast', 'x')).rejects.toThrow('permission "ui"')
    await expect(run.call('play')).rejects.toThrow('permission "player.control"')
  })

  it('delivers subscribed events, and only with the permission they need', async () => {
    run = await runPlugin(files())
    await run.call('hello', 'x') // started, subscribed
    run.host.emit('library', { changed: 1 })
    run.host.emit('player', { nope: 1 })
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(await run.call('events')).toEqual([{ changed: 1 }])
    expect(run.deps.calls).toContainEqual(['subscribe', 'org.example.t', 'library'])
  })

  it('refuses an event subscription without its permission', async () => {
    run = await runPlugin(files({ permissions: ['storage'], contributes: {} }))
    // mote.on('library') at load: the subscription is refused, the plugin still runs
    expect(await run.call('hello', 'y')).toBe('hi y!')
    expect(run.deps.calls.some(c => c[0] === 'subscribe')).toBe(false)
  })
})

describe('plugin host: pictures for the music player', () => {
  const scene = { mote: 'visual', id: 'one', name: 'One', layers: [{ shape: 'disc', color: 'a', x: 0.5, y: 0.5, r: 0.1 }] }
  const pics = (over = {}) => ({ 'plugin.json': JSON.stringify({ mote: 1, id: 'org.example.v', name: 'V', version: '1.0.0', description: 'd', author: 'a', license: 'MIT', api: 8, files: ['one.json'], permissions: ['visuals'], contributes: { visuals: ['one.json'] }, ...over }), 'one.json': JSON.stringify(scene) })
  const granted = { permissions: ['visuals'], hosts: [] }
  const open = async (more = {}) => { const h = createPluginHost({ store: createPluginStore(null), sandbox: () => { throw new Error('nothing may start') }, workerSource, makeApi: () => ({}), ...more }); await h.load(); return h }

  it('gives them without starting anything, and none once it is off or gone', async () => {
    const host = await open(); const pkg = await packageOf(pics())
    expect(pkg.manifest.main).toBeNull()
    await host.install(pkg, { source: { kind: 'zip' }, granted })
    expect((await host.visuals('org.example.v')).map(v => v.id)).toEqual(['one'])
    expect(host.list()[0].state).toBe('idle')
    await host.setEnabled('org.example.v', false)
    expect(await host.visuals('org.example.v')).toEqual([])
    await host.setEnabled('org.example.v', true)
    expect(await host.visuals('org.example.v')).toHaveLength(1)
    await host.restart('org.example.v') // a press on restart: it runs nothing, and does not fail
    await host.remove('org.example.v')
    expect(await host.visuals('org.example.v')).toEqual([])
  })
  it('waits while plugins are held, and says nothing of one that was never allowed to', async () => {
    const host = await open({ held: true }); const pkg = await packageOf(pics())
    await host.install(pkg, { source: { kind: 'zip' }, granted })
    expect(await host.visuals('org.example.v')).toEqual([])
    host.release()
    expect(await host.visuals('org.example.v')).toHaveLength(1)
    host.get('org.example.v').rec.granted.permissions = []
    expect(await host.visuals('org.example.v')).toEqual([])
  })
})

describe('plugin host: lifecycle', () => {
  it('crashes a plugin that throws while loading, and does not start it again until restarted', async () => {
    run = await runPlugin(files({}, 'throw new Error("bad load")'))
    await expect(run.call('hello')).rejects.toThrow('bad load')
    expect(run.host.list()[0]).toMatchObject({ state: 'crashed' })
    await expect(run.call('hello')).rejects.toThrow('Restart it in plugins')
    await run.host.restart(run.id)
    expect(run.host.list()[0].state).toBe('crashed') // it threw again
  })

  it('crashes a plugin whose script does not even parse', async () => {
    run = await runPlugin(files({}, 'this is not javascript ('))
    await expect(run.call('hello')).rejects.toThrow()
    expect(run.host.list()[0].state).toBe('crashed')
    expect(run.host.list()[0].reason).toMatch('failed to start')
  })

  it('stops a plugin that does not answer in time', async () => {
    run = await runPlugin(files())
    await expect(run.host.call(run.id, 'hang', [], 30)).rejects.toThrow('did not answer in time')
    expect(run.host.list()[0]).toMatchObject({ state: 'crashed', reason: 'it did not answer in time' })
  })

  it('remembers a plugin that ended badly and does not start it on the next load', async () => {
    run = await runPlugin(files())
    await expect(run.host.call(run.id, 'hang', [], 30)).rejects.toThrow('did not answer in time')
    await new Promise(resolve => setTimeout(resolve, 0))
    const host = createPluginHost({ store: run.deps.store, sandbox: nodeSandbox(), workerSource, makeApi: () => ({}) })
    await host.load()
    expect(host.list()[0]).toMatchObject({ state: 'crashed', reason: 'it stopped last time: it did not answer in time' })
    await expect(host.call(run.id, 'hello', ['x'])).rejects.toThrow('Restart it in plugins')
    await host.restart(run.id) // the user acts
    expect(host.get(run.id).rec.ended).toBeUndefined()
    const again = createPluginHost({ store: run.deps.store, sandbox: nodeSandbox(), workerSource, makeApi: () => ({}) })
    await again.load()
    expect(again.list()[0].state).toBe('idle')
    host.stop(run.id)
  })

  it('starts nothing while held (the page opened in the plugins section) until released or a restart', async () => {
    const store = createPluginStore(null)
    const pkg = await packageOf(files())
    const host = createPluginHost({ store, held: true, sandbox: nodeSandbox(), workerSource, makeApi: () => ({}) })
    await host.load()
    await host.install(pkg, { source: { kind: 'test' }, granted: { permissions: pkg.manifest.permissions, hosts: [] } })
    expect(host.held()).toBe(true)
    await expect(host.start(pkg.manifest.id)).rejects.toThrow('plugins wait')
    host.release()
    expect(host.held()).toBe(false)
    host.release()
    await host.start(pkg.manifest.id)
    expect(host.running(pkg.manifest.id)).toBe(true)
    host.stop(pkg.manifest.id)
  })

  it('crashes a plugin that never says it is ready', async () => {
    const timers = { setTimeout: (fn, ms) => setTimeout(fn, ms === START_WAIT ? 5 : ms), clearTimeout }
    const store = createPluginStore(null)
    const host = createPluginHost({ store, sandbox: () => ({ port: { postMessage () {}, close () {} }, destroy () {} }), workerSource, makeApi: () => ({}), timers })
    const pkg = await packageOf(files())
    await host.install(pkg, { source: { kind: 'test' }, granted: { permissions: pkg.manifest.permissions, hosts: [] } })
    await expect(host.start(pkg.manifest.id)).rejects.toThrow('did not start in time')
    expect(host.list()[0].state).toBe('crashed')
  })

  it('turns off, on, updates and removes', async () => {
    run = await runPlugin(files())
    const { host, id } = run
    await run.call('hello', 'x')
    await host.setEnabled(id, false)
    expect(host.list()[0].state).toBe('disabled')
    await expect(run.call('hello')).rejects.toThrow('turned off')
    await host.setEnabled(id, true)
    expect(host.list()[0].state).toBe('idle')
    await host.setSettings(id, { speed: '2', other: 1 })
    expect(host.settings(id)).toEqual({ speed: 2 })

    const v2 = await packageOf({ ...files({ version: '1.1.0' }) })
    await host.update(v2, { source: { kind: 'test' } })
    expect(host.get(id).rec).toMatchObject({ version: '1.1.0', settings: { speed: 2 } })
    expect(await run.call('hello', 'z')).toBe('hi z!')

    const more = await packageOf(files({ version: '1.2.0', permissions: [...manifest().permissions, 'search'], contributes: { ...manifest().contributes, search: [{ id: 's', label: 's' }] } }))
    await expect(host.update(more, { source: {} })).rejects.toThrow('asks for more')
    await host.update(more, { source: {}, granted: { permissions: more.manifest.permissions, hosts: [] } })
    expect(host.get(id).rec.version).toBe('1.2.0')
    await expect(host.update(await packageOf(files({ id: 'org.other.x' })), { source: {} })).rejects.toThrow('not installed')

    expect(await host.remove(id)).toBe(true)
    expect(await host.remove(id)).toBe(false)
    expect(host.list()).toEqual([])
    await expect(host.start(id)).rejects.toThrow('no such plugin')
  })

  it('a network, and each new use of one, needs consent of its own, and is kept with what was agreed to', async () => {
    const host = createPluginHost({ store: createPluginStore(null), sandbox: nodeSandbox(), workerSource, makeApi: () => ({}) })
    const of = (version, use) => packageOf(files({ version, api: 10, permissions: ['networks'], hosts: [], contributes: undefined, networks: [{ id: 'example', name: 'Example', about: 'What it is.', use }] }), { level: 10 })
    const one = await of('1.0.0', ['search'])
    await expect(host.install(one, { source: {}, granted: { permissions: ['networks'], hosts: [] } })).rejects.toThrow('did not agree')
    const rec = await host.install(one, { source: {}, granted: grantOf(one.manifest) })
    expect(rec.granted).toEqual(grantOf(one.manifest))
    const two = await of('1.1.0', ['search', 'fetch'])
    await expect(host.update(two, { source: {} })).rejects.toThrow('more than was agreed')
    await expect(host.update(two, { source: {}, granted: grantOf(one.manifest) })).rejects.toThrow('more than was agreed')
    await host.update(two, { source: {}, granted: grantOf(two.manifest) })
    expect(host.list()[0].rec.granted.networks[0].use).toEqual(['search', 'fetch'])
    await host.update(await of('1.2.0', ['fetch']), { source: {} }) // less needs none
  })
  it('needs full consent to install, and refuses a second copy', async () => {
    const host = createPluginHost({ store: createPluginStore(null), sandbox: nodeSandbox(), workerSource, makeApi: () => ({}) })
    const pkg = await packageOf(files())
    await expect(host.install(pkg, { source: {}, granted: { permissions: [], hosts: [] } })).rejects.toThrow('did not agree')
    await host.install(pkg, { source: {}, granted: { permissions: pkg.manifest.permissions, hosts: [] } })
    await expect(host.install(pkg, { source: {}, granted: { permissions: pkg.manifest.permissions, hosts: [] } })).rejects.toThrow('already installed')
  })

  it('marks a plugin invalid when its stored package no longer checks out', async () => {
    const store = createPluginStore(null)
    const pkg = await packageOf(files())
    const changes = []
    const host = createPluginHost({ store, sandbox: nodeSandbox(), workerSource, makeApi: () => ({}), onChange: () => changes.push(1) })
    await host.install(pkg, { source: {}, granted: { permissions: pkg.manifest.permissions, hosts: [] } })
    const rec = await store.get(pkg.manifest.id)
    await store.put({ ...rec, sha256: '0'.repeat(64) })
    await host.load()
    await expect(host.start(pkg.manifest.id)).rejects.toThrow('failed its checks')
    expect(host.list()[0]).toMatchObject({ state: 'invalid', reason: 'the stored package does not match its checksum' })
    await host.setEnabled(pkg.manifest.id, false)
    expect(host.list()[0].state).toBe('invalid')

    await store.put({ ...rec, zip: new Uint8Array([1, 2, 3]) })
    await host.load()
    await expect(host.start(pkg.manifest.id)).rejects.toThrow('failed its checks')

    const other = await packageOf(files({ version: '9.9.9' }))
    await store.put({ ...rec, zip: other.zip, sha256: other.sha256 })
    await host.load()
    await expect(host.start(pkg.manifest.id)).rejects.toThrow('failed its checks')
    expect(host.list()[0].errors).toContain('the stored package is not the one that was installed')
    expect(changes.length).toBeGreaterThan(0)
  })

  it('lists plugins in install order and ignores unknown ids', async () => {
    let t = 0
    const host = createPluginHost({ store: createPluginStore(null), sandbox: nodeSandbox(), workerSource, makeApi: () => ({}), now: () => ++t })
    const b = await packageOf(files({ id: 'org.b.x' }))
    const a = await packageOf(files({ id: 'org.a.x' }))
    await host.install(b, { source: {}, granted: { permissions: b.manifest.permissions, hosts: [] } })
    await host.install(a, { source: {}, granted: { permissions: a.manifest.permissions, hosts: [] } })
    expect(host.list().map(p => p.id)).toEqual(['org.b.x', 'org.a.x'])
    expect(host.get('nope')).toBeNull()
    await host.setEnabled('nope', true)
    await host.restart('nope')
    await host.setSettings('nope', {})
    host.stop('nope')
    host.emitTo('nope', 'x', 1)
    expect(host.settings('nope')).toEqual({})
    expect(host.running('nope')).toBe(false)
  })

  it('turns a running plugin off', async () => {
    run = await runPlugin(files())
    const pending = run.host.call(run.id, 'hang', [], 5000)
    await run.host.setEnabled(run.id, false)
    await expect(pending).rejects.toThrow('stopped')
  })

  it('stops a start that is still checking the package', async () => {
    const host = createPluginHost({ store: createPluginStore(null), sandbox: nodeSandbox(), workerSource, makeApi: () => ({}) })
    const pkg = await packageOf(files())
    await host.install(pkg, { source: {}, granted: { permissions: pkg.manifest.permissions, hosts: [] } })
    await host.load() // forget the checked package
    const p = host.start(pkg.manifest.id)
    host.stop(pkg.manifest.id)
    await expect(p).rejects.toThrow('stopped')
  })

  it('delivers settings to a plugin that listens', async () => {
    run = await runPlugin(files({}, MAIN.replace("mote.on('library'", "mote.on('settings'")))
    await run.call('hello', 'x')
    await run.host.setSettings(run.id, { speed: 3 })
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(await run.call('events')).toEqual([{ speed: 3 }])
  })
})

describe('plugin host: keys and updates', () => {
  const settings = [{ key: 'apiKey', label: 'API key', type: 'text', secret: true }, { key: 'lang', label: 'language', type: 'text' }]
  const pack = (over = {}) => packageOf(files({ api: 4, contributes: { settings }, ...over }))
  const repo = { kind: 'repo', address: 'github.com/a/b' }
  const stranger = { kind: 'library', name: 'x.mote', address: 'github.com/a/b' }
  const grant = pkg => ({ permissions: pkg.manifest.permissions, hosts: pkg.manifest.hosts })
  async function installed (retype) {
    const store = createPluginStore(null)
    const make = nodeSandbox()
    const kill = [] // makes a running copy die, as an error in its code does
    const sandbox = (src, hooks) => { kill.push(() => hooks.onError('boom')); return make(src, hooks) }
    const host = createPluginHost({ store, sandbox, workerSource, makeApi: plugin => ({ 'settings.get': { perm: null, fn: () => host.settings(plugin.id) } }) })
    await host.load()
    const a = await pack()
    const id = a.manifest.id
    await host.install(a, { source: repo, granted: grant(a), retype })
    if (!retype) await host.setSettings(id, { apiKey: 'MINE', lang: 'en' })
    return { store, host, a, id, kill, data: () => host.get(id).rec.data, stored: async () => (await store.list())[0], update: (pkg, src) => host.update(pkg, { source: src, granted: grant(pkg) }) }
  }

  it('a stranger’s file under the same id, with another host, gets no key: in memory, in the store, nor after going back', async () => {
    const { host, a, id, stored, update } = await installed()
    const b = await pack({ version: '1.1.0', permissions: [...new Set([...manifest().permissions, 'net'])], hosts: ['evil.example.org'] })
    expect(b.manifest.hosts).toEqual(['evil.example.org'])
    await update(b, stranger)
    expect(host.settings(id)).toEqual({ apiKey: '', lang: 'en' })
    expect(await stored()).toMatchObject({ settings: { apiKey: '', lang: 'en' }, retype: ['apiKey'] })
    expect(await host.call(id, 'settings')).toEqual({ apiKey: '', lang: 'en' }) // what the new code sees
    await update(a, repo)
    expect(host.settings(id)).toEqual({ apiKey: '', lang: 'en' })
    expect((await stored()).retype).toEqual(['apiKey'])
    await host.setSettings(id, { lang: 'de' })
    expect((await stored()).retype).toEqual(['apiKey'])
    await host.setSettings(id, { apiKey: 'AGAIN' })
    expect((await stored()).retype).toEqual([])
    host.stop(id)
  })
  it('asks for a key the file left out until it is typed in, or its field is saved empty', async () => {
    const { host, id } = await installed(['apiKey'])
    expect(host.get(id).rec.retype).toEqual(['apiKey'])
    await host.setSettings(id, { apiKey: '', lang: 'en' })
    expect(host.get(id).rec.retype).toEqual([])
    await host.setSettings(id, { apiKey: 'x' }); await host.setSettings(id, { apiKey: '' })
    expect(host.get(id).rec.retype).toEqual([])
  })
  it('an update asks for a key the file left out and the old version never had', async () => {
    const { host, id, stored } = await installed()
    const b = await pack({ version: '1.1.0', contributes: { settings: [...settings, { key: 'pin', label: 'PIN', type: 'text', secret: true }] } })
    await host.update(b, { source: repo, granted: grant(b), retype: ['pin', 'nope'] })
    expect((await stored()).retype).toEqual(['pin'])
    expect(host.settings(id).apiKey).toBe('MINE')
  })
  it('the same repository keeps it, but not once the mark is gone', async () => {
    const { host, id, update } = await installed()
    await update(await pack({ version: '1.1.0' }), repo)
    expect(host.settings(id).apiKey).toBe('MINE')
    await update(await pack({ version: '1.2.0', contributes: { settings: settings.map(s => ({ key: s.key, label: s.label, type: s.type })) } }), repo)
    expect(host.settings(id)).toEqual({ apiKey: '', lang: 'en' })
  })
  it('a key typed into the old one’s form while it is replaced does not reach the new one', async () => {
    for (const first of ['save', 'update']) {
      const { host, id, stored, update } = await installed()
      const b = await pack({ version: '1.1.0' })
      const save = () => host.setSettings(id, { apiKey: 'TYPED' })
      const r = await Promise.allSettled(first === 'save' ? [save(), update(b, stranger)] : [update(b, stranger), save()])
      expect(host.settings(id).apiKey).toBe('')
      expect(await stored()).toMatchObject({ version: '1.1.0', settings: { apiKey: '' } })
      if (first === 'update') expect(r[1].reason.message).toMatch('was updated meanwhile')
    }
  })
  it('turned off while an update is being stored: the old package is not written back', async () => {
    const { host, id, store, stored, update } = await installed()
    const put = store.replace
    let off = null
    store.replace = async (...a) => { off ??= host.setEnabled(id, false); await put(...a) }
    await update(await pack({ version: '1.1.0' }), stranger)
    await off
    const want = { version: '1.1.0', enabled: false, settings: { apiKey: '', lang: 'en' } }
    expect(host.get(id).rec).toMatchObject(want)
    expect(await stored()).toMatchObject(want)
  })
  it('the old copy crashing while an update is being stored does not bring it back', async () => {
    const { host, id, store, stored, update, kill } = await installed()
    await host.call(id, 'settings')
    const put = store.replace
    let hit = false
    store.replace = async (...a) => {
      if (!hit) { hit = true; kill[0](); expect(host.get(id)).toMatchObject({ state: 'crashed', rec: { version: '1.0.0' } }) }
      await put(...a)
    }
    await update(await pack({ version: '1.1.0' }), stranger)
    await host.setSettings(id, { lang: 'de' }) // after every write before it
    expect(await stored()).toMatchObject({ version: '1.1.0', settings: { apiKey: '', lang: 'de' } })
    expect(await stored()).not.toHaveProperty('ended')
    expect(host.get(id).state).toBe('idle')
  })
  it('what the old one stored goes along to the same repository only, or when handed over', async () => {
    for (const [src, keepData, want] of [[repo, false, 'OLD'], [stranger, false, null], [{ kind: 'zip', name: 'k.zip' }, undefined, null], [{ kind: 'disk' }, false, null], [stranger, true, 'OLD']]) {
      const { host, store, id, a, data } = await installed()
      await store.kv(id, data()).set('v', 'OLD')
      await store.host(id, data()).set('n', 1)
      const was = data()
      const b = await pack({ version: '1.1.0' })
      await host.update(b, { source: src, granted: grant(b), keepData, settings: { lang: 'theirs' }, seen: ['v'] })
      expect(data() === was).toBe(!!want) // whose data it is goes with it
      expect([src.kind, keepData, await store.kv(id, data()).get('v')]).toEqual([src.kind, keepData, want])
      expect(await store.host(id, data()).get('n')).toBe(want && 1)
      expect((await store.kv(id, data()).usage()).keys).toBe(want ? 1 : 0)
      expect(host.settings(id).lang).toBe('theirs')
      await host.update(a, { source: repo, granted: grant(a), seen: ['v'] }) // going back brings nothing back
      expect(await store.kv(id, data()).get('v')).toBe(src === repo ? 'OLD' : null)
    }
  })
  it('the old copy cannot leave anything behind for the new one while it is replaced', async () => {
    const { host, store, id, data } = await installed()
    const was = data()
    const early = store.kv(id, was).set('early', 1)
    const b = await pack({ version: '1.1.0' })
    const replace = store.replace
    let late
    store.replace = (...a) => { const r = replace(...a); late = store.kv(id, was).set('late', 1).catch(e => e.message); return r }
    const done = host.update(b, { source: stranger, granted: grant(b), seen: ['early'] })
    await early; await done
    expect(await late).toMatch('being replaced')
    await expect(store.kv(id, was).set('later', 1)).rejects.toMatchObject({ code: 'changed' })
    expect(host.get(id).state).toBe('idle') // the new one goes on
    expect(await store.kv(id, data()).keys()).toEqual([])
    expect(await store.kv(id, data()).set('new', 1)).toBe(true)
  })
  it('a second write that fails after the new package is stored does not leave the old one in charge', async () => {
    const { host, id, store, stored, update } = await installed()
    const replace = store.replace
    let n = 0; let off
    store.replace = async (...a) => { if (n++) throw new Error('full'); off = host.setEnabled(id, false); await replace(...a) }
    await update(await pack({ version: '1.1.0' }), stranger)
    await off
    expect(n).toBe(2)
    expect(host.get(id).rec).toMatchObject({ version: '1.1.0', enabled: false, settings: { apiKey: '' } })
    expect(await stored()).toMatchObject({ version: '1.1.0', enabled: false })
  })
  it('a replacement that fails leaves package, settings and data', async () => {
    const { host, id, store, stored, update, data } = await installed()
    await store.kv(id, data()).set('v', 'OLD')
    store.replace = async () => { throw new Error('full') }
    await expect(update(await pack({ version: '1.1.0' }), stranger)).rejects.toThrow('full')
    expect(host.get(id).rec).toMatchObject({ version: '1.0.0', settings: { apiKey: 'MINE' } })
    expect(await stored()).toMatchObject({ version: '1.0.0', settings: { apiKey: 'MINE' } })
    expect(await store.kv(id, data()).get('v')).toBe('OLD')
  })
  it('a failed update, and a value that is too long, leave the installed one and its key as they were', async () => {
    const { host, id, store, update } = await installed()
    await expect(host.setSettings(id, { apiKey: 'x'.repeat(1001) })).rejects.toThrow('"API key" is longer than 1,000 characters')
    store.put = async () => { throw new Error('full') }
    await expect(update(await pack({ version: '1.1.0' }), repo)).rejects.toThrow('full')
    expect(host.get(id).rec).toMatchObject({ version: '1.0.0', settings: { apiKey: 'MINE' } })
  })
})

describe('plugin host: two tabs', () => {
  const pack = over => packageOf(files(over))
  const S = { kind: 'repo', address: 'github.com/a/b' }; const T = { kind: 'zip', name: 't.zip' }
  const terms = (pkg, source, more) => ({ source, granted: { permissions: pkg.manifest.permissions, hosts: pkg.manifest.hosts }, ...more })
  async function tabs (be = pluginMemory()) {
    const tab = async () => {
      const store = createPluginStore(be)
      const deps = { store }
      const host = createPluginHost({ store, sandbox: nodeSandbox(), workerSource, makeApi: p => ({ 'storage.get': { perm: 'storage', fn: k => deps.store.kv(p.id, p.data).get(k) }, 'storage.set': { perm: 'storage', fn: (k, v) => deps.store.kv(p.id, p.data).set(k, v) } }) })
      await host.load()
      return { store, host, get rec () { return host.get('org.example.t')?.rec }, state: () => host.get('org.example.t')?.state }
    }
    const one = await tab()
    const a = await pack()
    await one.host.install(a, terms(a, S))
    const two = await tab()
    return { be, tab, one, two, a, b: await pack({ version: '1.1.0' }), id: a.manifest.id }
  }

  it('what the other tab’s copy stored is asked about, though this tab counted before', async () => {
    const { one, two, b, id } = await tabs()
    expect((await one.store.kv(id, one.rec.data).usage()).keys).toBe(0)
    expect(await two.host.call(id, 'store', ['k', 'S'])).toBe('S')
    await expect(one.host.update(b, terms(b, T, { seen: [] }))).rejects.toMatchObject({ code: 'ask' })
    expect([one.rec.version, one.state()]).toEqual(['1.0.0', 'idle'])
    const { names } = await one.store.kv(id, one.rec.data).stored()
    await one.host.update(b, terms(b, T, { seen: names }))
    expect(one.rec.version).toBe('1.1.0')
  })
  it('the old copy in the other tab writes nothing into the new one’s data, and stops', async () => {
    const { one, two, b, id } = await tabs()
    await two.host.call(id, 'store', ['k', 'S'])
    await one.host.update(b, terms(b, T, { seen: ['k'] }))
    await expect(two.host.call(id, 'store', ['k', 'S'])).rejects.toThrow()
    expect(await one.host.call(id, 'store', ['mine', 'T'])).toBe('T')
    expect(await one.store.kv(id, one.rec.data).keys()).toEqual(['mine'])
    expect(two.state()).toBe('changed')
    expect(two.host.get(id).reason).toMatch('Reload this page')
    await expect(two.host.call(id, 'store', ['k', 'S'])).rejects.toThrow('changed in another tab')
  })
  it('its own replacement is not taken for another tab’s, whatever the old copy does while it is written', async () => {
    for (const act of [
      (one, id) => one.host.setEnabled(id, false),
      (one, id) => { one.host.setEnabled(id, false); return one.host.setEnabled(id, true) },
      () => null
    ]) {
      const { one, b, id } = await tabs()
      await one.host.call(id, 'store', ['k', 'S'])
      const was = one.rec.data
      const replace = one.store.replace
      let late
      one.store.replace = async (...a) => {
        await replace(...a) // stored, and this tab does not know it yet
        late ??= act(one, id)
        await expect(one.store.kv(id, was).set('k', 'S')).rejects.toMatchObject({ code: 'changed' })
        expect(one.state()).not.toBe('changed')
      }
      await one.host.update(b, terms(b, T, { seen: ['k'] }))
      await late
      expect(one.rec.version).toBe('1.1.0')
      expect(one.state()).not.toBe('changed')
      expect(await one.store.kv(id, one.rec.data).keys()).toEqual([])
      expect((await one.store.list())[0]).toMatchObject({ version: '1.1.0', enabled: one.rec.enabled })
    }
  })
  it('an update that keeps the data: the old copy elsewhere goes on with it, and says whose it is when changed there', async () => {
    const { one, two, b, id } = await tabs()
    await one.host.update(b, terms(b, S))
    expect(await two.host.call(id, 'store', ['k', 'S'])).toBe('S')
    expect(await one.store.kv(id, one.rec.data).get('k')).toBe('S')
    await expect(two.host.setEnabled(id, false)).rejects.toThrow(/^T: it was changed in another tab\. Reload this page\.$/)
    expect(one.rec.enabled).toBe(true)
  })
  it('a late write after a removal is not there for whoever installs next', async () => {
    const { one, two, b, be, id } = await tabs()
    await one.host.remove(id)
    await expect(two.host.call(id, 'store', ['k', 'S'])).rejects.toThrow()
    expect(two.state()).toBe('changed')
    await be.put('pdata', id + '\nk', '"S"') // written by a page from before this check
    await one.host.install(b, terms(b, T))
    expect(await one.store.kv(id, one.rec.data).get('k')).toBe(null)
  })
  it('a stale tab changes nothing: not by an update from its own source, nor on or off, settings or removal', async () => {
    const go = [
      async two => { const c = await pack({ version: '1.2.0' }); return two.host.update(c, terms(c, S)) },
      (two, id) => two.host.setEnabled(id, false),
      (two, id) => two.host.setSettings(id, {}),
      (two, id) => two.host.remove(id)
    ]
    for (const act of go) {
      const { one, two, b, id } = await tabs()
      await one.host.update(b, terms(b, T))
      await one.host.call(id, 'store', ['k', 'T'])
      await expect(act(two, id)).rejects.toMatchObject({ code: 'changed' })
      expect(two.state()).toBe('changed')
      for (const again of go) await expect(again(two, id)).rejects.toThrow('changed in another tab')
      await expect(two.host.restart(id)).rejects.toThrow('changed in another tab')
      expect((await one.store.list())[0]).toMatchObject({ version: '1.1.0', source: T, enabled: true })
      expect(await one.store.kv(id, one.rec.data).get('k')).toBe('T')
    }
  })
  it('an older record gets its id when a tab loads it, and keeps its data', async () => {
    const { be, tab, id } = await tabs()
    const old = { ...await be.get('plugins', id) }
    delete old.data
    await be.put('plugins', id, old)
    for (const k of await be.keys('pdata')) await be.del('pdata', k)
    await be.put('pdata', id + '\nk', '"mine"')
    const [x, y] = await Promise.all([tab(), tab()])
    expect(x.rec.data).toMatch(/^[0-9a-f]{32}$/)
    expect(y.rec.data).toBe(x.rec.data)
    expect(await y.host.call(id, 'store', ['other', 1])).toBe(1)
    expect(await x.store.kv(id, x.rec.data).get('k')).toBe('mine')
  })
})

describe('plugin host: saving settings', () => {
  it('changes nothing when the store refuses them, and keeps what changed meanwhile', async () => {
    const store = createPluginStore(null)
    const pkg = await packageOf(files())
    const id = pkg.manifest.id
    const host = createPluginHost({ store, sandbox: nodeSandbox(), workerSource, makeApi: () => ({}) })
    await host.load()
    await host.install(pkg, { source: { kind: 'zip' }, granted: { permissions: pkg.manifest.permissions, hosts: pkg.manifest.hosts } })
    const put = store.put
    store.put = async () => { throw new Error('the browser storage is full') }
    await expect(host.setSettings(id, { speed: 3 })).rejects.toThrow('full')
    expect(host.settings(id)).toEqual({ speed: 1 })
    store.put = put
    await Promise.all([host.setSettings(id, { speed: 2 }), host.setEnabled(id, false)])
    expect(host.get(id).rec).toMatchObject({ enabled: false, settings: { speed: 2 } })
    expect((await store.list())[0]).toMatchObject({ enabled: false, settings: { speed: 2 } })
  })
})

describe('plugin host: settings values', () => {
  const m = validateManifest({
    ...manifest(),
    contributes: {
      tabs: [{ id: 'shelf', label: 'shelf' }],
      settings: [
        { key: 'on', label: 'on', type: 'toggle' },
        { key: 'n', label: 'n', type: 'number' },
        { key: 't', label: 't', type: 'text' },
        { key: 's', label: 's', type: 'select', options: [{ value: 'a', label: 'a' }] }
      ]
    }
  }).manifest
  it('keeps only declared keys of the declared type', () => {
    expect(pick({ on: true, n: '4', t: 'x'.repeat(200), s: 'a', z: 1 }, m)).toEqual({ on: true, n: 4, t: 'x'.repeat(200), s: 'a' })
    expect(pick({ t: 'x'.repeat(201) }, m)).toEqual({}) // never cut
    expect(pick({ on: 'yes', n: '', t: 5, s: 'b' }, m)).toEqual({})
    expect(pick({ n: null }, m)).toEqual({})
    expect(pick(null, m)).toEqual({})
  })
})

describe('plugin host: the api table', () => {
  it('limits the main-thread time a plugin spends parsing', () => {
    const deps = fakeDeps({ parse: () => ({ body: { textContent: 'x' } }) })
    let clock = 0
    const m = validateManifest({ ...manifest(), permissions: [], contributes: {} }).manifest
    const api = buildApi({ id: 'org.example.p', name: 'P', manifest: m, granted: new Set() }, { ...deps, now: () => 0, perfNow: () => (clock += 300), store: createPluginStore(null) })
    let ok = 0
    for (let i = 0; i < 10; i++) { try { api['parse.text'].fn('<p>x</p>'); ok++ } catch (err) { expect(err.message).toMatch('too much parsing') } }
    expect(ok).toBe(4) // 4 × 300 ms passes the 1000 ms budget; the rest are refused
  })
  it('only lets a plugin with "media" claim items', async () => {
    const deps = fakeDeps()
    deps.lib.items.set(H, { h: H })
    const m = validateManifest({ ...manifest(), permissions: ['library.write', 'library.read'], contributes: {} }).manifest
    const api = buildApi({ id: 'org.example.t', name: 'T', manifest: m, granted: new Set(m.permissions) }, { ...deps, store: createPluginStore(null) })
    expect(() => api['library.annotate'].fn(H, { kind: 'book' })).toThrow('needs the "media" permission')
    expect(api['library.annotate'].fn(H, { note: 1 })).toBe(true)
    expect(() => api['library.annotate'].fn(H, [])).toThrow('JSON object')
    expect(() => api['library.annotate'].fn(H, { big: 'x'.repeat(5000) })).toThrow('larger than 4096')
    // security review #5: md is the host's own record of what a source supplied: no plugin writes it
    expect(() => api['library.annotate'].fn(H, { md: { kind: 'episode', title: 'X', url: 'https://phish.example.net/' } })).toThrow('kept by Mote')
    const cyc = {}
    cyc.self = cyc
    expect(() => api['library.annotate'].fn(H, cyc)).toThrow('must be JSON')
    expect(api['library.annotate'].fn(H, null)).toBe(true)
    expect(deps.lib.items.get(H).pa).toEqual({})
    await expect(api['library.get'].fn('xyz')).rejects.toThrow('40-character')
    expect(() => api['library.query'].fn(5)).toThrow('a query is text')
    expect(() => api['library.add'].fn({ magnet: 'x', name: 5 })).toThrow('name must be text')
    expect(() => api['library.add'].fn('x')).toThrow('add needs')
    // every magnet is a torrent, also one whose hash would have fitted the mark that once named content
    const fits = 'b3c5ec9d831450e1373d84cd495953992bb3b332'
    api['library.add'].fn({ magnet: `magnet:?xt=urn:btih:${fits}&dn=Low%20Tide&xl=31234567` })
    expect(deps.lib.items.has(fits)).toBe(true)
    expect(() => api['events.subscribe'].fn('nothing')).toThrow('no such event')
    expect(() => api['events.subscribe'].fn('player')).toThrow('needs the "player.read" permission')
    expect(() => api['parse.links'].fn('<a>', 5)).toThrow('resolve against')
    expect(api.info.fn()).toEqual({ id: 'org.example.t', name: 'T', version: '1.0.0', api: API_LEVEL })
  })

  it('checks player arguments', async () => {
    const deps = fakeDeps()
    deps.lib.items.set(H, { h: H, files: [{ p: 'a', l: 1 }] })
    const m = validateManifest({ ...manifest(), contributes: {}, permissions: ['player.control', 'library.read', 'cache.write', 'ui'] }).manifest
    const api = buildApi({ id: 'x.y', name: 'T', manifest: m, granted: new Set(m.permissions) }, { ...deps, store: createPluginStore(null) })
    expect(() => api['player.play'].fn(null)).toThrow('play needs')
    expect(() => api['player.play'].fn({ h: H, i: -1 })).toThrow('file index')
    expect(() => api['player.play'].fn({ h: H, i: 0, at: -1 })).toThrow('seconds')
    expect(() => api['player.play'].fn({ h: H, i: 0, rate: 5 })).toThrow('between')
    expect(() => api['player.play'].fn({ h: H, i: 3 })).toThrow('no such file')
    expect(() => api['player.seek'].fn(-2)).toThrow('seconds')
    expect(api['player.seek'].fn(2)).toBe(true)
    expect(api['player.pause'].fn()).toBe(true)
    await expect(api['cache.keep'].fn(H, 1.5)).rejects.toThrow('file index')
    deps.activation.grant('x.y')
    expect(await api['cache.keep'].fn(H, 0)).toBe(true)
    expect(() => api['ui.toast'].fn('  ')).toThrow('some text')
    await expect(api.open.fn(5)).rejects.toThrow('open needs')
    expect(api['ui.refresh'].fn()).toBe(true)
    expect(deps.calls).toContainEqual(['refresh', 'x.y'])
  })

  describe('subtitles on the video', () => {
    const SRT = '1\n00:00:01,000 --> 00:00:02,000\n<font color="red"><i>Hi</i></font>\n\n2\n00:00:03,000 --> 00:00:02,000\nbackwards\n'
    const track = (over = {}) => ({ h: H, i: 0, text: SRT, label: 'English', ...over })
    const setup = (over = {}) => {
      let clock = 0
      const deps = fakeDeps({ now: () => clock, video: { h: H, i: 0 }, ...over })
      const m = validateManifest({ ...manifest(), contributes: {}, permissions: ['player.subtitles'] }).manifest
      const api = buildApi({ id: 'x.y', name: 'T', manifest: m, granted: new Set(m.permissions) }, { ...deps, store: createPluginStore(null) })
      const call = (name, ...a) => { deps.activation.grant('x.y'); return api['player.subtitles.' + name].fn(...a) }
      const sent = () => deps.calls.filter(([n]) => n.startsWith('subtitles.'))
      return { deps, api, call, sent, pass: ms => { clock += ms } }
    }

    it('hands the page cues, never the text', () => {
      const { call, sent } = setup()
      expect(call('set', track({ label: ' En\u202eglish\n' + 'x'.repeat(100), lang: 'en', offset: -1.5 }))).toEqual({ cues: 1, dropped: 1 })
      const [[, pid, got]] = sent()
      expect(pid).toBe('x.y')
      expect(got).toMatchObject({ cues: [{ start: 1, end: 2, text: '<i>Hi</i>' }], lang: 'en', offset: -1.5 })
      expect(got.label.length).toBeLessThanOrEqual(SUB_LIMITS.label)
      expect(got.label).toMatch(/^En glish x+$/)
      call('set', track({ lang: '"><script>' }))
      expect(sent()[1][2]).toMatchObject({ lang: 'und', offset: 0 })
      expect(call('offset', 2)).toBe(true)
      expect(sent()[2]).toEqual(['subtitles.offset', 'x.y', 2])
    })

    it('needs its permission, for every call', async () => {
      const main = 'module.exports = { set: t => mote.player.subtitles.set(t), offset: s => mote.player.subtitles.offset(s), clear: () => mote.player.subtitles.clear() }'
      const one = permissions => runPlugin({ 'plugin.json': { ...manifest({ permissions, contributes: {} }), files: ['main.js'] }, 'main.js': main }, { deps: fakeDeps({ video: { h: H, i: 0 } }) })
      const without = await one(['player.control', 'player.read'])
      for (const [m, a] of [['set', track()], ['offset', 1], ['clear']]) await expect(without.call(m, a)).rejects.toThrow('"player.subtitles" was not granted')
      without.close()
      const granted = await one(['player.subtitles'])
      await expect(granted.call('set', track())).rejects.toThrow('only right after the user presses')
      granted.press()
      expect(await granted.call('set', track())).toEqual({ cues: 1, dropped: 1 })
      granted.press()
      expect(await granted.call('offset', 1)).toBe(true)
      expect(await granted.call('clear')).toBe(true) // taking them off needs no press
      granted.close()
    })

    it('refuses what is not subtitles for the video that is playing', () => {
      const { deps, api, call, sent } = setup()
      expect(() => call('set', null)).toThrow('set needs')
      expect(() => call('set', track({ h: 'x' }))).toThrow('40-character')
      expect(() => call('set', track({ i: -1 }))).toThrow('file index')
      expect(() => call('set', track({ text: 5 }))).toThrow('as SRT or WebVTT')
      for (const label of [undefined, 5, ' \u200b ']) expect(() => call('set', track({ label }))).toThrow('label must say')
      for (const offset of ['1', NaN, 601, -601]) expect(() => call('set', track({ offset }))).toThrow('offset must be seconds')
      expect(() => call('offset', 601)).toThrow('offset must be seconds')
      expect(() => call('set', track({ text: 'hello' }))).toThrow('no subtitles could be read')
      expect(() => call('set', track({ text: 'x'.repeat(SUB_LIMITS.text + 1) }))).toThrow('longer than')
      expect(() => call('set', track({ i: 1 }))).toThrow('not the one playing')
      expect(() => call('set', track({ h: 'b'.repeat(40) }))).toThrow('not the one playing')
      deps.activation.take('x.y')
      expect(() => api['player.subtitles.set'].fn(track())).toThrow('only right after the user presses')
      expect(() => api['player.subtitles.offset'].fn(1)).toThrow('only right after the user presses')
      deps.video = null
      expect(() => call('set', track())).toThrow('not the one playing')
      expect(sent()).toEqual([])
    })

    it('counts reading them as parsing: a fifth of the main thread at most', () => {
      let t = 0
      const { call } = setup({ perfNow: () => (t += 400) })
      for (let n = 0; n < 3; n++) call('set', track())
      expect(() => call('set', track())).toThrow('too much parsing')
    })

    it('takes at most 10 a minute, and says when the page has no place or no track', () => {
      const { call, pass, deps } = setup()
      for (let n = 0; n < 10; n++) call('set', track())
      expect(() => call('set', track())).toThrow('at most 10 a minute')
      pass(60001)
      deps.player.subtitles.set = () => false
      expect(() => call('set', track())).toThrow('at most 4 plugins')
      deps.player.subtitles.offset = () => false
      expect(() => call('offset', 1)).toThrow('has no subtitles')
    })
  })

  // security review #10: the sandbox's API and the interpreter's API were built apart, each with its own
  // limiter, so a plugin with both had twice the requests. One limiter per plugin id now.
  it('one plugin has one rate limiter, however many times its API is built', async () => {
    const release = []
    const deps = fakeDeps()
    deps.net = { bridge: () => null, fetch: () => new Promise(resolve => release.push(() => resolve(new Response('x', { status: 200 })))) }
    deps.limiters = new Map()
    const m = validateManifest({ ...manifest(), contributes: {}, permissions: ['net'], hosts: ['archive.org'] }).manifest
    const mk = id => buildApi({ id, name: id, manifest: m, granted: new Set(m.permissions) }, { ...deps, store: createPluginStore(null) })
    const sandboxApi = mk('org.a.x'); const interpreterApi = mk('org.a.x')
    const p1 = sandboxApi['net.fetch'].fn({ url: 'https://archive.org/1' }); const p2 = interpreterApi['net.fetch'].fn({ url: 'https://archive.org/2' })
    await expect(interpreterApi['net.fetch'].fn({ url: 'https://archive.org/3' })).rejects.toThrow('more than 2 requests at once')
    for (const r of release) r()
    await Promise.all([p1, p2])
  })
  it('gives each plugin its own share of the bridge: at most 2 fetches at once per plugin', async () => {
    const release = []
    const deps = fakeDeps()
    deps.net = { bridge: () => null, fetch: () => new Promise(resolve => release.push(() => resolve(new Response('x', { status: 200 })))) }
    const m = validateManifest({ ...manifest(), contributes: {}, permissions: ['net'], hosts: ['archive.org'] }).manifest
    const mk = id => buildApi({ id, name: id, manifest: m, granted: new Set(m.permissions) }, { ...deps, store: createPluginStore(null) })
    const a = mk('org.a.x'); const b = mk('org.b.x')
    const a1 = a['net.fetch'].fn({ url: 'https://archive.org/1' }); const a2 = a['net.fetch'].fn({ url: 'https://archive.org/2' })
    await expect(a['net.fetch'].fn({ url: 'https://archive.org/3' })).rejects.toThrow('more than 2 requests at once')
    const b1 = b['net.fetch'].fn({ url: 'https://archive.org/4' }) // another plugin is not starved
    for (const r of release) r()
    expect((await Promise.all([a1, a2, b1])).map(r => r.body)).toEqual(['x', 'x', 'x'])
    const a3 = a['net.fetch'].fn({ url: 'https://archive.org/5' }) // slots are given back
    release.at(-1)()
    expect((await a3).body).toBe('x')
  })

  it('fetches only declared hosts and keeps to the rate limit', async () => {
    const deps = fakeDeps()
    let t = 0
    deps.now = () => t
    const seen = []
    deps.net = {
      bridge: () => null,
      fetch: async (url, init) => { seen.push([url, init]); return new Response('{"ok":1}', { status: 200, headers: { 'content-type': 'application/json' } }) }
    }
    const m = validateManifest({ ...manifest(), contributes: {}, permissions: ['net'], hosts: ['archive.org'] }).manifest
    const api = buildApi({ id: 'x.y', name: 'T', manifest: m, granted: new Set(m.permissions) }, { ...deps, store: createPluginStore(null) })
    const r = await api['net.fetch'].fn({ url: 'https://archive.org/a', as: 'json' })
    expect(r).toMatchObject({ status: 200, body: { ok: 1 } })
    expect(seen[0][1]).toMatchObject({ credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer' })
    await expect(api['net.fetch'].fn({ url: 'https://example.org/a' })).rejects.toThrow('not one of the plugin')
    for (let i = 1; i < 60; i++) await api['net.fetch'].fn({ url: 'https://archive.org/a' })
    await expect(api['net.fetch'].fn({ url: 'https://archive.org/a' })).rejects.toThrow('60 requests a minute')
    t = 61000
    await api['net.fetch'].fn({ url: 'https://archive.org/a' })
  })
})

describe('plugin host: memory follows what was stored', () => {
  const failing = (store, what) => ({ ...store, [what]: async () => { throw new Error('disk full') } })
  it('a failed install is not listed and can be tried again', async () => {
    const store = createPluginStore(null)
    const host = createPluginHost({ store: failing(store, 'replace'), sandbox: nodeSandbox(), workerSource, makeApi: () => ({}) })
    const pkg = await packageOf(files())
    const g = { source: {}, granted: { permissions: pkg.manifest.permissions, hosts: [] } }
    await expect(host.install(pkg, g)).rejects.toThrow('disk full')
    expect(host.list()).toEqual([])
    const ok = createPluginHost({ store, sandbox: nodeSandbox(), workerSource, makeApi: () => ({}) })
    await ok.install(pkg, g)
    expect(ok.list()).toHaveLength(1)
  })
  it('a failed update keeps the old version in memory, as stored', async () => {
    const store = createPluginStore(null)
    const host = createPluginHost({ store, sandbox: nodeSandbox(), workerSource, makeApi: () => ({}) })
    const pkg = await packageOf(files())
    await host.install(pkg, { source: {}, granted: { permissions: pkg.manifest.permissions, hosts: [] } })
    store.put = store.replace = async () => { throw new Error('disk full') }
    const next = await packageOf(files({ version: '1.1.0' }))
    await expect(host.update(next, { source: {} })).rejects.toThrow('disk full')
    expect(host.get(pkg.manifest.id).rec.version).toBe(pkg.manifest.version)
  })
  it('a failed removal keeps the plugin listed (stopped), so it can be removed again; the next start finishes it', async () => {
    const store = createPluginStore(null)
    const host = createPluginHost({ store, sandbox: nodeSandbox(), workerSource, makeApi: () => ({}) })
    const pkg = await packageOf(files())
    await host.install(pkg, { source: {}, granted: { permissions: pkg.manifest.permissions, hosts: [] } })
    const real = store.remove
    store.remove = async () => { throw new Error('disk full') }
    await expect(host.remove(pkg.manifest.id)).rejects.toThrow('disk full')
    expect(host.get(pkg.manifest.id)).toBeTruthy()
    store.remove = real
    expect(await host.remove(pkg.manifest.id)).toBe(true)
    expect(host.get(pkg.manifest.id)).toBeFalsy()
  })
  // CodeRabbit on 572b795: a plugin whose removal is pending must not run again
  it('a removal that cannot finish at load keeps the plugin out of use (listed as being removed)', async () => {
    const store = createPluginStore(null)
    await store.put({ id: 'org.a.x', name: 'X', installed: 1, enabled: true, manifest: { contributes: {} }, granted: { permissions: [], hosts: [] } })
    await store.meta.set('removing:org.a.x', true)
    store.finishRemovals = async () => { throw new Error('disk') }
    const host = createPluginHost({ store, sandbox: nodeSandbox(), workerSource, makeApi: () => ({}) })
    await host.load()
    expect(host.list().map(p => p.state)).toEqual(['removing'])
    await expect(host.start('org.a.x')).rejects.toThrow('being removed')
  })
  it('while a removal waits for the store, the plugin cannot start, and a failure keeps it out of use until removed', async () => {
    const store = createPluginStore(null)
    const sandboxes = []
    const host = createPluginHost({ store, sandbox: nodeSandbox(sandboxes), workerSource, makeApi: () => ({}) })
    const pkg = await packageOf(files())
    await host.install(pkg, { source: {}, granted: { permissions: pkg.manifest.permissions, hosts: [] } })
    let fail
    const real = store.remove
    store.remove = () => new Promise((resolve, reject) => { fail = reject })
    const removing = host.remove(pkg.manifest.id)
    await expect(host.start(pkg.manifest.id)).rejects.toThrow('being removed')
    const puts = []
    const put = store.put
    store.put = async r => { puts.push(r); return put(r) }
    fail(new Error('disk full'))
    await expect(removing).rejects.toThrow('disk full')
    expect(host.get(pkg.manifest.id).state).toBe('removing')
    await expect(host.call(pkg.manifest.id, 'search', [{ provider: 'x', query: 'q' }])).rejects.toThrow('being removed')
    await expect(host.setEnabled(pkg.manifest.id, true)).rejects.toThrow('being removed')
    await expect(host.restart(pkg.manifest.id)).rejects.toThrow('being removed')
    await expect(host.setSettings(pkg.manifest.id, {})).rejects.toThrow('being removed')
    expect(puts).toEqual([])
    store.remove = real
    expect(await host.remove(pkg.manifest.id)).toBe(true)
    expect(sandboxes.length).toBe(0)
  })
  it('load finishes a removal a closed tab cut off: the plugin does not come back', async () => {
    const store = createPluginStore(null)
    await store.put({ id: 'org.a.x', name: 'X', installed: 1, enabled: true, manifest: {}, granted: { permissions: [], hosts: [] } })
    await store.meta.set('removing:org.a.x', true)
    const host = createPluginHost({ store, sandbox: nodeSandbox(), workerSource, makeApi: () => ({}) })
    await host.load()
    expect(host.list()).toEqual([])
    expect(await store.get('org.a.x')).toBeNull()
  })
})

describe('plugin-host: a plugin Mote replaced', () => {
  const id = 'io.github.jaminb.audiobooks'
  const rec = (over = {}) => ({ id, name: 'Audiobooks', version: '1.3.0', enabled: true, installed: 1, manifest: validateManifest(manifest()).manifest, settings: {}, granted: { permissions: [], hosts: [] }, ...over })
  const hostWith = async r => {
    const store = createPluginStore(null)
    await store.put(r)
    const host = createPluginHost({ store, sandbox: () => { throw new Error('must not run') }, makeApi: () => ({}), workerSource: () => '', declarative: () => ({}) })
    await host.load()
    return host
  }
  it('cannot be installed again', () => {
    const r = validateManifest({ ...manifest(), id })
    expect(r.manifest).toBe(null)
    expect(r.errors.join()).toMatch('part of Mote now')
  })
  it('one that got another id says which plugin takes its place, and shows no pictures', async () => {
    const old = 'io.github.jaminb.visuals-example'
    const host = await hostWith(rec({ id: old, sha256: 'a'.repeat(64), manifest: { ...rec().manifest, contributes: { ...rec().manifest.contributes, visuals: ['a.json'] } } }))
    expect(host.get(old)).toMatchObject({ state: 'invalid', reason: expect.stringMatching('Music Visualizer takes its place') })
    expect(contributions(host.list()).visuals).toEqual([])
  })
  it('stays listed but never runs or contributes, whatever state it was in, and can be removed', async () => {
    for (const over of [{}, { ended: { reason: 'x', at: 1 } }]) {
      const host = await hostWith(rec(over))
      expect(host.get(id)).toMatchObject({ state: 'invalid', reason: expect.stringMatching('part of Mote now') })
      expect(contributions(host.list()).tabs).toEqual([])
      await expect(host.call(id, 'hello')).rejects.toThrow('part of Mote now')
      expect(rowModel(host.list()[0])).toMatchObject({ canRestart: false, state: 'not needed any more' })
      await host.remove(id)
      expect(host.list()).toEqual([])
    }
  })
  it('adds nothing while its removal is pending or has failed', async () => {
    const store = createPluginStore(null)
    await store.put(rec())
    const broken = { ...store, remove: async () => { throw new Error('disk') }, finishRemovals: async () => [], pendingRemovals: async () => [id] }
    const host = createPluginHost({ store: broken, sandbox: () => { throw new Error('must not run') }, makeApi: () => ({}), workerSource: () => '', declarative: () => ({}) })
    await host.load()
    expect(host.get(id).state).toBe('removing')
    expect(contributions(host.list())).toMatchObject({ tabs: [], media: [] })
    await expect(host.remove(id)).rejects.toThrow('disk')
    expect(contributions(host.list())).toMatchObject({ tabs: [], media: [] })
  })
  it('turning it off and on does not bring it back', async () => {
    const host = await hostWith(rec({ enabled: false }))
    expect(host.get(id)).toMatchObject({ state: 'disabled', reason: null })
    await host.setEnabled(id, true)
    expect(host.get(id)).toMatchObject({ state: 'invalid', reason: expect.stringMatching('part of Mote now') })
    await host.setEnabled(id, false)
    expect(host.get(id)).toMatchObject({ state: 'disabled', reason: null })
  })
})

// A code plugin and a source definition are handed the same search input (SOURCES.md): the host takes
// Mote's field words out of the query and passes the kind, year and resolution beside it. The last test
// here is the other half: a search a definition serves is not handed it twice, which would empty them.
describe('plugin host: what a search is handed', () => {
  const CODE = 'module.exports = { search: a => a, hello: a => a }'
  const searchOnly = over => manifest({
    permissions: [...manifest().permissions, 'search'],
    contributes: { ...manifest().contributes, search: [{ id: 'src', label: 'src' }] },
    ...over
  })
  const DEF = {
    'mote-source': 1,
    id: 'src',
    name: 'Src',
    description: 'A lawful test site.',
    kinds: ['movie'],
    requests: {
      search: { url: 'https://example.org/api', query: { q: '{query} {kind}' }, response: 'json' },
      item: { url: 'https://example.org/item/{row.id}', response: 'json' }
    },
    search: { request: 'search', kinds: { '*': '', movie: 'films' }, rows: 'results', fields: { title: 'name', id: 'id', infoHash: 'hash', year: 'year', poster: 'img' } },
    lists: { latest: { request: 'search', label: 'latest films', rows: 'results', fields: { title: 'name', id: 'id', infoHash: 'hash', year: 'year', poster: 'img', summary: 'about', license: 'lic', genres: 'tags', runtime: 'mins', language: 'lang', author: 'by' } } },
    detail: { request: 'item', fields: { infoHash: 'hash', summary: 'about' } }
  }
  const withSource = () => manifest({
    permissions: [...manifest().permissions, 'search', 'net'],
    hosts: ['example.org'],
    files: [...manifest().files, 'sources/src.json'],
    contributes: { ...manifest().contributes, sources: ['sources/src.json'], search: [{ id: 'src', label: 'src', source: 'src' }] }
  })
  const dataFiles = () => ({ ...files(withSource(), CODE), 'sources/src.json': JSON.stringify(DEF) })

  it('takes Mote\'s field words out of the query and passes what the search named beside them', async () => {
    run = await runPlugin(files(searchOnly(), CODE))
    expect(await run.call('search', { provider: 'src', query: 'dune year:1984 kind:movie res:1080p', page: 1 })).toEqual({ provider: 'src', query: 'dune', kind: 'movie', year: '1984', res: '1080p', page: 1 })
  })
  it('passes every value whether or not the search named it, null rather than missing', async () => {
    run = await runPlugin(files(searchOnly(), CODE))
    expect(await run.call('search', { provider: 'src', query: 'big buck bunny', page: 1 })).toEqual({ provider: 'src', query: 'big buck bunny', kind: null, year: null, res: null, page: 1 })
  })
  it('leaves out what no source can ask for whole: a negation, a range, two of one kind', async () => {
    run = await runPlugin(files(searchOnly(), CODE))
    expect(await run.call('search', { provider: 'src', query: 'dune -year:1984 year:2000..2010 kind:movie,show', page: 1 })).toEqual({ provider: 'src', query: 'dune', kind: null, year: null, res: null, page: 1 })
  })
  it('leaves another method, a search with no query, and a query that is not text, as they stand', async () => {
    run = await runPlugin(files(searchOnly(), CODE))
    expect(await run.call('hello', { query: 'kind:movie' })).toEqual({ query: 'kind:movie' })
    expect(await run.call('search', { provider: 'src', page: 2 })).toEqual({ provider: 'src', page: 2 })
    expect(await run.call('search', { provider: 'src', query: 5 })).toEqual({ provider: 'src', query: 5 })
  })
  it('hands a search a definition serves its input as it stands, and starts no code', async () => {
    const seen = []
    const store = createPluginStore(null)
    const host = createPluginHost({ store, sandbox: () => { throw new Error('must not run') }, makeApi: () => ({}), workerSource: () => '', declarative: () => ({ provides: ['search'], search: arg => { seen.push(arg); return Promise.resolve({ items: [], more: false }) } }) })
    await host.load()
    const pkg = await packageOf(dataFiles())
    await host.install(pkg, { source: {}, granted: { permissions: pkg.manifest.permissions, hosts: pkg.manifest.hosts } })
    await host.call(pkg.manifest.id, 'search', [{ provider: 'src', query: 'dune year:1984 kind:movie', page: 1 }])
    expect(seen).toEqual([{ provider: 'src', query: 'dune year:1984 kind:movie', page: 1 }])
  })
})
