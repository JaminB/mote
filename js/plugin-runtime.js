// The plugin side of the boundary: what runs inside the plugin's worker before and around its code.
// Both functions below are written out as source text into the worker script (see workerSource in
// plugin-package.js), so they must not use anything from this module's scope. Tests call them
// directly with a fake global and a MessageChannel.
//
// None of this is a security boundary on its own: the worker runs in an opaque-origin sandboxed frame
// whose Content-Security-Policy forbids every network request, eval and remote scripts (plugin-sandbox.js).
// lockdown() removes what CSP does not cover (a nested Worker from a blob it made itself) and, as a
// second layer, the network and storage constructors CSP and the opaque origin already block.

export function lockdown (g) {
  const names = ['Worker', 'SharedWorker', 'importScripts', 'fetch', 'XMLHttpRequest', 'WebSocket', 'WebSocketStream',
    'EventSource', 'WebTransport', 'indexedDB', 'caches', 'BroadcastChannel', 'RTCPeerConnection', 'RTCDataChannel',
    'FileSystemHandle', 'StorageManager', 'CookieStore', 'cookieStore', 'Notification', 'ServiceWorkerRegistration']
  for (const k of names) {
    // members of a global interface can sit on the object or on a prototype: remove both
    for (let o = g; o; o = Object.getPrototypeOf(o)) {
      if (Object.prototype.hasOwnProperty.call(o, k)) { try { delete o[k] } catch { /* non-configurable: shadowed below */ } }
    }
    if (k in g) { try { Object.defineProperty(g, k, { value: undefined, writable: false, configurable: false }) } catch { /* nothing more to do */ } }
  }
  if (g.URL) { try { delete g.URL.createObjectURL; delete g.URL.revokeObjectURL } catch { /* not there */ } }
  // The navigator is found by its getter on the global's prototypes, not by its name: a plugin's file can take that name.
  // What it offers sits on prototypes of its own, where a plugin would find it again if only the object hid it.
  const nav = ['storage', 'storageBuckets', 'locks', 'serviceWorker', 'usb', 'hid', 'serial', 'permissions', 'connection']
  for (let o = g; o; o = Object.getPrototypeOf(o)) {
    const d = Object.getOwnPropertyDescriptor(o, 'navigator')
    let n
    try { n = d && (d.get ? d.get.call(g) : d.value) } catch { /* not this one's */ }
    if (n === null || (typeof n !== 'object' && typeof n !== 'function')) continue
    for (let p = n; p; p = Object.getPrototypeOf(p)) {
      for (const k of nav) if (Object.prototype.hasOwnProperty.call(p, k)) { try { delete p[k] } catch { /* non-configurable: shadowed below */ } }
    }
    for (const k of nav) if (k in n) { try { Object.defineProperty(n, k, { value: undefined, writable: false, configurable: false }) } catch { /* nothing more to do */ } }
  }
}

/**
 * g: the worker global. modules: { 'path.js': function (module, exports, require, mote) {...},
 * 'data.json': { json: '...' } }. info: { id, name, version, main }.
 */
export function pluginRuntime (g, modules, info) {
  'use strict'
  let port = null
  let seq = 0
  let exported = null
  const pending = new Map()
  const listeners = new Map()
  const loaded = new Map()

  function call (m, ...a) {
    if (!port) return Promise.reject(new Error('not connected to Mote'))
    return new Promise(function (resolve, reject) {
      const id = ++seq
      pending.set(id, { resolve, reject })
      port.postMessage({ t: 'call', id, m, a })
    })
  }

  // Paths inside the package only: "./x.js", "../lib/y.js" or "lib/y.js", relative to the caller.
  function resolve (from, name) {
    if (typeof name !== 'string') throw new Error('require() needs a path')
    const base = from.includes('/') ? from.slice(0, from.lastIndexOf('/')).split('/') : []
    const parts = name.startsWith('./') || name.startsWith('../') ? base.concat(name.split('/')) : name.split('/')
    const out = []
    for (const p of parts) {
      if (p === '.' || p === '') continue
      if (p === '..') { if (!out.length) throw new Error('require() cannot leave the package: ' + name); out.pop() } else out.push(p)
    }
    const path = out.join('/')
    if (Object.prototype.hasOwnProperty.call(modules, path)) return path
    if (Object.prototype.hasOwnProperty.call(modules, path + '.js')) return path + '.js'
    throw new Error('no such file in the package: ' + name)
  }
  function load (from, name) {
    const path = resolve(from, name)
    if (loaded.has(path)) return loaded.get(path).exports
    const def = modules[path]
    const module = { exports: {} }
    loaded.set(path, module)
    if (typeof def === 'function') def.call(undefined, module, module.exports, function (n) { return load(path, n) }, mote)
    else module.exports = JSON.parse(def.json)
    return module.exports
  }

  const mote = Object.freeze({
    info: Object.freeze(Object.assign({}, info)),
    parse: Object.freeze({
      extract: function (input, spec) { return call('parse.extract', input, spec) },
      links: function (html, base) { return call('parse.links', html, base) },
      text: function (html) { return call('parse.text', html) }
    }),
    net: Object.freeze({
      fetch: function (url, opts) { return call('net.fetch', typeof url === 'string' ? Object.assign({}, opts, { url }) : url) }
    }),
    library: Object.freeze({
      query: function (text, opts) { return call('library.query', text, opts) },
      get: function (h, opts) { return call('library.get', h, opts) },
      annotated: function () { return call('library.annotated') },
      add: function (item) { return call('library.add', item) },
      annotate: function (h, data) { return call('library.annotate', h, data) }
    }),
    open: function (link) { return call('open', link) },
    player: Object.freeze({
      state: function () { return call('player.state') },
      play: function (ref) { return call('player.play', ref) },
      pause: function () { return call('player.pause') },
      resume: function () { return call('player.resume') },
      seek: function (t) { return call('player.seek', t) },
      rate: function (r) { return call('player.rate', r) },
      next: function () { return call('player.next') },
      prev: function () { return call('player.prev') },
      subtitles: Object.freeze({
        set: function (track) { return call('player.subtitles.set', track) },
        offset: function (seconds) { return call('player.subtitles.offset', seconds) },
        clear: function () { return call('player.subtitles.clear') }
      })
    }),
    cache: Object.freeze({
      state: function (h) { return call('cache.state', h) },
      warm: function (h, i) { return call('cache.warm', h, i) },
      keep: function (h, i) { return call('cache.keep', h, i) }
    }),
    health: Object.freeze({
      check: function (list) { return call('health.check', list) }
    }),
    networks: Object.freeze({
      list: function () { return call('networks.list') },
      search: function (id, query, opts) { return call('networks.search', id, query, opts) },
      results: function (search, opts) { return call('networks.results', search, opts) },
      close: function (search) { return call('networks.close', search) },
      browse: function (at, opts) { return call('networks.browse', at, opts) },
      fetch: function (what, opts) { return call('networks.fetch', what, opts) },
      transfers: function () { return call('networks.transfers') },
      cancel: function (h, i) { return call('networks.cancel', h, i) }
    }),
    proxy: Object.freeze({
      test: function (step, list) { return call('proxy.test', step, list) },
      propose: function (at) { return call('proxy.propose', at) }
    }),
    storage: Object.freeze({
      get: function (k) { return call('storage.get', k) },
      set: function (k, v) { return call('storage.set', k, v) },
      delete: function (k) { return call('storage.delete', k) },
      keys: function () { return call('storage.keys') },
      usage: function () { return call('storage.usage') }
    }),
    ui: Object.freeze({
      toast: function (text) { return call('ui.toast', text) },
      refresh: function () { return call('ui.refresh') },
      navigate: function (route) { return call('ui.navigate', route) }
    }),
    settings: Object.freeze({ get: function () { return call('settings.get') } }),
    on: function (name, fn) {
      if (typeof fn !== 'function') throw new Error('mote.on() needs a function')
      const first = !listeners.has(name)
      if (first) listeners.set(name, [])
      listeners.get(name).push(fn)
      const p = first ? call('events.subscribe', name) : Promise.resolve(true)
      p.catch(function () {}) // a plugin that does not wait for the answer must not get an unhandled rejection
      return p
    }
  })

  function send (msg) { try { port.postMessage(msg) } catch (e) { port.postMessage({ t: 'ret', id: msg.id, ok: false, e: { message: 'the result could not be sent: ' + (e && e.message) } }) } }

  async function onPort (ev) {
    const d = ev.data
    if (!d || typeof d !== 'object') return
    if (d.t === 'ret') {
      const p = pending.get(d.id)
      if (!p) return
      pending.delete(d.id)
      if (d.ok) p.resolve(d.v)
      else { const err = new Error((d.e && d.e.message) || 'failed'); err.code = d.e && d.e.code; p.reject(err) }
    } else if (d.t === 'call') {
      const fn = exported && exported[d.m]
      if (typeof fn !== 'function') { send({ t: 'ret', id: d.id, ok: false, e: { message: 'this plugin does not provide ' + d.m } }); return }
      try {
        const v = await fn.apply(exported, Array.isArray(d.a) ? d.a : [])
        send({ t: 'ret', id: d.id, ok: true, v: v === undefined ? null : v })
      } catch (e) {
        send({ t: 'ret', id: d.id, ok: false, e: { message: String((e && e.message) || e).slice(0, 500) } })
      }
    } else if (d.t === 'event') {
      for (const fn of listeners.get(d.name) || []) { try { await fn(d.data) } catch { /* a listener's failure is its own */ } }
    }
  }

  function start () {
    try {
      exported = load('', info.main)
      const provides = exported && typeof exported === 'object' ? Object.keys(exported).filter(function (k) { return typeof exported[k] === 'function' }) : []
      port.postMessage({ t: 'ready', provides })
    } catch (e) {
      port.postMessage({ t: 'fatal', message: String((e && e.message) || e).slice(0, 500) })
    }
  }

  g.onmessage = function (ev) {
    if (port || !ev.data || ev.data.t !== 'port' || !ev.ports || !ev.ports[0]) return
    port = ev.ports[0]
    port.onmessage = onPort
    start()
  }
  return mote
}

/**
 * The worker script's text: the lockdown, one message that says that the script runs (plugin-sandbox.js then revokes its
 * address), and the runtime with the package's modules. The global is `this`, never `self`: a plugin's file that closes
 * the function around it can declare names at the top, which count from before the first statement; `this` is no name.
 * For the same reason no function is called by its name before the lockdown is done. The lockdown itself needs `Object`: a file that
 * replaces it stops the whole script, so nothing starts.
 */
export function runtimeSource (info, modulesLiteral) {
  return "'use strict';\n(" + String(lockdown) + ')(this);\nthis.postMessage(0);\n(' + String(pluginRuntime) + ')(this, ' + modulesLiteral + ', ' + JSON.stringify(info) + ');\n'
}
