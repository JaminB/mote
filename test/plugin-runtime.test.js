import vm from 'node:vm'
import { describe, it, expect } from 'vitest'
import { lockdown, pluginRuntime, runtimeSource } from '../js/plugin-runtime.js'
import { createSandbox, frameCsp, frameHtml, BOOTSTRAP, START_TIMEOUT } from '../js/plugin-sandbox.js'
import { workerSource } from '../js/plugin-package.js'
import { El } from './fakedom.js'

describe('plugin-runtime: lockdown', () => {
  it('removes network, storage and worker constructors from the global and its prototypes', () => {
    const proto = { fetch () {}, indexedDB: {}, keep: 1 }
    const g = Object.create(proto)
    Object.assign(g, { Worker () {}, importScripts () {}, XMLHttpRequest () {}, WebSocket () {}, caches: {}, EventSource () {}, setTimeout () {} })
    Object.defineProperty(g, 'BroadcastChannel', { value: function () {}, configurable: false, writable: false, enumerable: true })
    Object.defineProperty(proto, 'RTCPeerConnection', { value: function () {}, configurable: false })
    g.URL = { createObjectURL () {}, revokeObjectURL () {}, other: 1 }
    g.navigator = { storage: {} }
    lockdown(g)
    for (const k of ['fetch', 'indexedDB', 'Worker', 'importScripts', 'XMLHttpRequest', 'WebSocket', 'caches', 'EventSource']) expect(g[k], k).toBeUndefined()
    expect(g.BroadcastChannel).toBeTypeOf('function') // non-configurable own property: cannot be removed by a script
    expect(g.RTCPeerConnection).toBeUndefined() // shadowed on the global
    expect(g.setTimeout).toBeTypeOf('function')
    expect(g.keep).toBe(1)
    expect(g.URL).toEqual({ other: 1 })
    expect(g.navigator.storage).toBeUndefined()
    lockdown({}) // nothing there: nothing to do
    // a getter that throws, and a name that cannot be deleted
    const locks = Object.defineProperty({}, 'locks', { value: {}, configurable: false })
    const odd = Object.create(Object.defineProperty({}, 'navigator', { get () { throw new Error('no') } }), { navigator: { value: Object.create(locks) } })
    lockdown(odd)
    expect(odd.navigator.locks).toBeUndefined()
    const frozen = Object.freeze({ URL: Object.freeze({ createObjectURL () {} }), navigator: Object.freeze({}) })
    expect(() => lockdown(frozen)).not.toThrow()
  })
})

function fakePort () {
  const p = { sent: [], onmessage: null, postMessage (m) { if (m?.v?.unclonable) throw new Error('DataCloneError'); p.sent.push(m) } }
  return p
}
const tick = () => new Promise(resolve => setTimeout(resolve, 0))

describe('plugin-runtime: the plugin side', () => {
  const start = modules => {
    const g = {}
    const mote = pluginRuntime(g, modules, { id: 'a.b', name: 'A', version: '1.0.0', main: 'main.js' })
    const port = fakePort()
    g.onmessage({ data: { t: 'port' }, ports: [port] })
    return { g, mote, port }
  }

  it('waits for the port, loads main and says what it provides', () => {
    const g = {}
    pluginRuntime(g, { 'main.js': m => { m.exports = { a () {}, b: 1 } } }, { main: 'main.js' })
    g.onmessage({ data: { t: 'other' } })
    g.onmessage({ data: { t: 'port' }, ports: [] })
    g.onmessage({ data: null })
    const port = fakePort()
    g.onmessage({ data: { t: 'port' }, ports: [port] })
    g.onmessage({ data: { t: 'port' }, ports: [fakePort()] }) // only the first port counts
    expect(port.sent).toEqual([{ t: 'ready', provides: ['a'] }])
  })

  it('reports a module that throws or exports nothing useful', () => {
    expect(start({ 'main.js': () => { throw new Error('x') } }).port.sent).toEqual([{ t: 'fatal', message: 'x' }])
    expect(start({ 'main.js': m => { m.exports = 5 } }).port.sent).toEqual([{ t: 'ready', provides: [] }])
    expect(start({ 'main.js': () => { throw 'str' } }).port.sent).toEqual([{ t: 'fatal', message: 'str' }])  
  })

  it('resolves require() inside the package only', () => {
    const mods = {
      'main.js': (m, e, require) => { m.exports = { a: require('./lib/a').v, b: require('lib/b.js').v, j: require('./d.json').x, same: require('./lib/a') === require('lib/a.js') } },
      'lib/a.js': (m, e, require) => { e.v = 'a' + require('../lib/b').v },
      'lib/b.js': (m, e) => { e.v = 'b' },
      'd.json': { json: '{"x":3}' }
    }
    const { port } = start({ ...mods, 'main.js': (m, e, require) => { mods['main.js'](m, e, require); m.exports = { r: () => 1, ...m.exports } } })
    expect(port.sent[0].t).toBe('ready')
    for (const [name, why] of [['../x', 'cannot leave'], ['nope', 'no such file'], [5, 'needs a path']]) {
      const s = start({ 'main.js': (m, e, require) => { require(name) } })
      expect(s.port.sent[0].message).toContain(why)
    }
  })

  it('calls the host and gets answers', async () => {
    let api
    const { port } = start({ 'main.js': (m, e, r, mote) => { api = mote } })
    const calls = [
      api.parse.extract('h', {}), api.parse.links('h', 'b'), api.parse.text('h'), api.net.fetch('https://x.org', { as: 'json' }), api.net.fetch({ url: 'u' }),
      api.library.query('q'), api.library.get('h'), api.library.annotated(), api.library.add({}), api.library.annotate('h', {}), api.open('l'),
      api.player.state(), api.player.play({}), api.player.pause(), api.player.resume(), api.player.seek(1), api.player.rate(1), api.player.next(), api.player.prev(), api.player.subtitles.set({}), api.player.subtitles.offset(1), api.player.subtitles.clear(),
      api.cache.state('h'), api.cache.warm('h', 0), api.cache.keep('h', 0), api.health.check(['h']), api.storage.get('k'), api.storage.set('k', 1), api.storage.delete('k'), api.storage.keys(), api.storage.usage(),
      api.ui.toast('t'), api.ui.refresh(), api.ui.navigate('r'), api.settings.get()
    ]
    const sent = port.sent.slice(1)
    expect(sent.map(m => m.m)).toEqual(['parse.extract', 'parse.links', 'parse.text', 'net.fetch', 'net.fetch', 'library.query', 'library.get', 'library.annotated', 'library.add', 'library.annotate', 'open',
      'player.state', 'player.play', 'player.pause', 'player.resume', 'player.seek', 'player.rate', 'player.next', 'player.prev', 'player.subtitles.set', 'player.subtitles.offset', 'player.subtitles.clear', 'cache.state', 'cache.warm', 'cache.keep', 'health.check',
      'storage.get', 'storage.set', 'storage.delete', 'storage.keys', 'storage.usage', 'ui.toast', 'ui.refresh', 'ui.navigate', 'settings.get'])
    expect(sent[3].a).toEqual([{ as: 'json', url: 'https://x.org' }])
    for (const m of sent) port.onmessage({ data: { t: 'ret', id: m.id, ok: m.id % 2 === 0, v: m.id, e: m.id === 3 ? undefined : { message: 'no', code: 'c' } } })
    port.onmessage({ data: { t: 'ret', id: 999, ok: true } })
    port.onmessage({ data: 'junk' })
    const results = await Promise.allSettled(calls)
    expect(results[1]).toEqual({ status: 'fulfilled', value: 2 })
    expect(results[0].reason.code).toBe('c')
    expect(results[2].reason.message).toBe('failed')
  })

  it('answers the host\'s calls and passes events to listeners', async () => {
    let api
    const seen = []
    const { port } = start({
      'main.js': (m, e, r, mote) => {
        api = mote
        m.exports = { add: (a, b) => a + b, nothing () {}, fail () { throw new Error('bad') }, failStr () { throw 'x' }, odd () { return { unclonable: true } } }  
      }
    })
    expect(() => api.on('library')).toThrow('needs a function')
    const sub = api.on('library', d => seen.push(d))
    api.on('library', () => { throw new Error('ignored') })
    expect(port.sent.filter(m => m.m === 'events.subscribe')).toHaveLength(1)
    port.onmessage({ data: { t: 'ret', id: port.sent.at(-1).id, ok: false, e: { message: 'refused' } } })
    await expect(sub).rejects.toThrow('refused')
    port.onmessage({ data: { t: 'call', id: 1, m: 'add', a: [1, 2] } })
    port.onmessage({ data: { t: 'call', id: 2, m: 'nothing' } })
    port.onmessage({ data: { t: 'call', id: 3, m: 'fail', a: [] } })
    port.onmessage({ data: { t: 'call', id: 4, m: 'missing', a: [] } })
    port.onmessage({ data: { t: 'call', id: 5, m: 'odd', a: [] } })
    port.onmessage({ data: { t: 'call', id: 6, m: 'failStr', a: [] } })
    port.onmessage({ data: { t: 'event', name: 'library', data: { n: 1 } } })
    port.onmessage({ data: { t: 'event', name: 'other', data: {} } })
    await tick()
    const rets = Object.fromEntries(port.sent.filter(m => m.t === 'ret').map(m => [m.id, m]))
    expect(rets[1]).toEqual({ t: 'ret', id: 1, ok: true, v: 3 })
    expect(rets[2].v).toBeNull()
    expect(rets[3].e.message).toBe('bad')
    expect(rets[4].e.message).toBe('this plugin does not provide missing')
    expect(rets[5].e.message).toMatch('could not be sent')
    expect(rets[6].e.message).toBe('x')
    expect(seen).toEqual([{ n: 1 }])
  })

  it('refuses calls before it is connected', async () => {
    let api
    const g = {}
    pluginRuntime(g, { 'main.js': (m, e, r, mote) => { api = mote } }, { main: 'main.js' })
    expect(api).toBeUndefined() // main only runs once connected
    const mote = pluginRuntime({}, {}, { main: 'main.js' })
    await expect(mote.storage.keys()).rejects.toThrow('not connected')
  })

  it('writes the worker script: lockdown first, then the runtime', () => {
    const src = runtimeSource({ id: 'a.b', main: 'main.js' }, '{}')
    expect(src.startsWith("'use strict';\n(function lockdown")).toBe(true)
    const said = []
    const self = { fetch () {}, postMessage: m => said.push([m, typeof self.fetch]) }
    new Function('self', src).call(self, self)
    expect(self.fetch).toBeUndefined()
    expect(said).toEqual([[0, 'undefined']]) // that it runs, said after the lockdown
    expect(typeof self.onmessage).toBe('function')
  })
})

// A file is pasted into the worker's script. One that closes the function around it can declare names of its own at the
// top, and those count from before the first statement. A real global of its own (node:vm) is needed to see that.
describe('a plugin file that leaves its function', () => {
  // the script as the frame gives it to the worker
  const inFrame = src => {
    let hear; let script; const parent = { postMessage () {} }
    class Blob { constructor (parts) { script = parts.join('') } }
    class Worker { postMessage () {} }
    new Function('addEventListener', 'parent', 'URL', 'Worker', 'Blob', BOOTSTRAP)((t, f) => { hear = f }, parent, { createObjectURL: () => 'blob:x' }, Worker, Blob)
    hear({ source: parent, data: { t: 'boot', src }, ports: ['port'] })
    return script
  }
  const worker = top => {
    const main = `globalThis.ran = true; module.exports = { search () {} } } }, { main: 'main.js' });\n${top}\n({ rest: function () {`
    const src = workerSource({ manifest: { id: 'a.b', name: 'A', version: '1.0.0', main: 'main.js', files: ['main.js'] }, files: new Map([['main.js', new TextEncoder().encode(main)]]) })
    const said = []
    const g = vm.createContext({ Worker: class {}, fetch () {}, URL: { createObjectURL () {} }, postMessage: m => said.push(m) })
    g.self = vm.runInContext('this', g)
    return { g, said, run: () => vm.runInContext(inFrame(src), g), type: name => vm.runInContext('typeof ' + name, g) }
  }
  const started = w => { const port = fakePort(); w.g.onmessage({ data: { t: 'port' }, ports: [port] }); return port.sent }

  it('cannot turn the lockdown on another object by naming it self', () => {
    const w = worker('function self () {}'); w.run()
    expect([w.type('Worker'), w.type('fetch')]).toEqual(['undefined', 'undefined'])
    expect(w.said).toEqual([0])
    expect(started(w)).toEqual([{ t: 'ready', provides: ['search'] }])
  })
  it('is not called before the lockdown by naming something postMessage', () => {
    const w = worker('function postMessage () { globalThis.saw = typeof Worker }'); w.run()
    expect(w.g.saw).toBe('undefined')
    expect(w.type('Worker')).toBe('undefined')
    expect(started(w)).toEqual([{ t: 'ready', provides: ['search'] }])
  })
  it('cannot keep the real navigator open by naming something navigator', () => {
    const w = worker('function navigator () {}\nfunction WorkerNavigator () {}')
    const names = ['storage', 'storageBuckets', 'locks', 'serviceWorker', 'usb', 'hid', 'serial', 'permissions', 'connection']
    // as in a browser: a getter on a prototype of the global, and the names on a prototype of what it gives
    vm.runInContext(`(() => {
      class Real { get userAgent () { return 'x' } }
      for (const k of ${JSON.stringify(names)}) Object.defineProperty(Real.prototype, k, { get () { return {} }, configurable: true, enumerable: true })
      const real = new Real()
      Object.defineProperty(Object.prototype, 'navigator', { get () { return real }, configurable: true })
    })()`, w.g)
    const real = vm.runInContext("Object.getOwnPropertyDescriptor(Object.prototype, 'navigator').get.call(globalThis)", w.g)
    expect(names.filter(k => k in real)).toEqual(names)
    w.run()
    expect(names.filter(k => real[k] !== undefined)).toEqual([])
    expect(real.userAgent).toBe('x')
    expect(started(w)).toEqual([{ t: 'ready', provides: ['search'] }])
  })
  it('that takes away what the lockdown needs starts nothing', () => {
    const w = worker('function Object () {}')
    expect(w.run).toThrow()
    expect([w.g.onmessage, w.g.ran]).toEqual([undefined, undefined])
  })
})

describe('plugin-sandbox', () => {
  it('writes a frame that allows only its own script and blob workers', () => {
    const csp = frameCsp('n1')
    expect(csp).toContain("default-src 'none'")
    expect(csp).toContain("connect-src 'none'")
    expect(csp).toContain("script-src 'nonce-n1'")
    expect(csp).not.toContain('unsafe')
    expect(frameHtml('n1')).toContain('<script nonce="n1">' + BOOTSTRAP)
  })

  it('starts one worker, hands it the port, and revokes its address only when it runs or has failed', () => {
    const start = () => {
      const did = []
      const parent = { postMessage: m => did.push(m) }
      let hear = null
      let worker = null
      let script = ''
      class Worker { constructor (u) { worker = this; did.push(u) } postMessage (m, ports) { did.push([m, ports]) } }
      const URL = { createObjectURL: b => { script = b.parts.join(''); return 'blob:code' }, revokeObjectURL: u => did.push('revoked ' + u) }
      class Blob { constructor (parts) { this.parts = parts } }
      new Function('addEventListener', 'parent', 'URL', 'Worker', 'Blob', BOOTSTRAP)((t, f) => { hear = f }, parent, URL, Worker, Blob)
      hear({ source: {}, data: { t: 'boot', src: 'x' }, ports: ['port'] }) // not the page
      const boot = { source: parent, data: { t: 'boot', src: 'code' }, ports: ['port'] }
      hear(boot)
      hear(boot)
      // a WebView has not read the address yet
      expect(did.splice(0)).toEqual([{ t: 'loaded' }, 'blob:code', [{ t: 'port' }, ['port']]])
      return { did, worker, script }
    }
    const a = start()
    expect(a.script).toBe('code') // nothing is put before the script it was given
    a.worker.onmessage({ data: 0 })
    expect(a.worker.onmessage).toBeNull() // the first message is all the frame hears
    expect(a.did).toEqual(['revoked blob:code'])
    const b = start()
    const e = { message: 'boom', preventDefault () {} }
    b.worker.onerror(e)
    b.worker.onerror(e)
    expect(b.did).toEqual(['revoked blob:code', { t: 'error', m: 'boom' }, { t: 'error', m: 'boom' }])
  })

  const env = () => {
    const listeners = new Set()
    const win = { addEventListener: (t, f) => listeners.add(f), removeEventListener: (t, f) => listeners.delete(f) }
    const parent = new El('div')
    const posted = []
    const frameWindow = { postMessage: (m, o, t) => posted.push({ m, o, t }) }
    const document = { createElement: tag => { const e = new El(tag); Object.defineProperty(e, 'contentWindow', { get: () => e.parent ? frameWindow : null }); return e } }
    class MC { constructor () { this.port1 = { close () { this.closed = true } }; this.port2 = { p: 2 } } }
    return { listeners, win, parent, posted, frameWindow, e: { document, window: win, MessageChannel: MC, crypto: { getRandomValues: a => a.fill(171) }, parent } }
  }
  const fire = (s, data, source) => { for (const f of [...s.listeners]) f({ data, source }) }

  it('boots the worker once the frame loads, and only from its own frame', () => {
    const s = env()
    const errors = []
    const sb = createSandbox('worker source', { onError: m => errors.push(m) }, s.e)
    const frame = s.parent.children[0]
    expect(frame.attrs).toMatchObject({ sandbox: 'allow-scripts', referrerpolicy: 'no-referrer', 'aria-hidden': 'true' })
    expect(frame.srcdoc).toContain("script-src 'nonce-" + 'ab'.repeat(16) + "'")
    fire(s, { t: 'loaded' }, { other: true }) // not the frame: ignored
    expect(s.posted).toEqual([])
    fire(s, { t: 'loaded' }, s.frameWindow)
    fire(s, { t: 'loaded' }, s.frameWindow) // once only
    expect(s.posted).toEqual([{ m: { t: 'boot', src: 'worker source' }, o: '*', t: [{ p: 2 }] }])
    fire(s, { t: 'error', m: 'boom' }, s.frameWindow)
    fire(s, { t: 'error' }, s.frameWindow)
    fire(s, null, s.frameWindow)
    expect(errors).toEqual(['boom', 'error'])
    sb.destroy()
    sb.destroy()
    expect(s.parent.children).toEqual([])
    expect(s.listeners.size).toBe(0)
    expect(sb.port.closed).toBe(true)
  })

  it('reports a frame that never loads', async () => {
    const s = env()
    const errors = []
    const real = globalThis.setTimeout
    globalThis.setTimeout = (fn, ms) => real(fn, ms === START_TIMEOUT ? 1 : ms)
    try {
      createSandbox('x', { onError: m => errors.push(m) }, s.e)
      const gone = createSandbox('y', { onError: m => errors.push('gone ' + m) }, s.e)
      gone.destroy()
      await new Promise(resolve => real(resolve, 10))
    } finally { globalThis.setTimeout = real }
    expect(errors).toEqual(['the sandbox did not start'])
  })
})
