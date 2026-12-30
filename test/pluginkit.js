// Run Mote plugins in Node, for the framework's tests and for plugin authors' own tests
// (plugins/<dir>/test/*.test.js). The plugin's real worker script (workerSource) runs in-process with a
// MessageChannel instead of a sandboxed frame: the same runtime, the same RPC checks, the same API
// table, with the page's side (library, player, network) replaced by fakes. This is not a sandbox;
// the browser's isolation is verified in Chrome (PLUGINS.md, "security model").
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fromFiles, workerSource } from '../js/plugin-package.js'
import { createPluginHost } from '../js/plugin-host.js'
import { grantOf } from '../js/plugin-manifest.js'
import { createPluginStore } from '../js/plugin-store.js'
import { buildApi, createActivation, createReturned, noteResults } from '../js/plugin-api.js'
import { searchResults, linkRules, PROVIDER_ROWS } from '../js/plugin-page.js'
import { createDeclarative } from '../js/plugin-sources.js'
import { createPluginNetworks } from '../js/plugin-networks.js'
import { driversOf, statesOf } from '../js/networks.js'
import { MessageChannel } from 'node:worker_threads'

const te = new TextEncoder()

/** A sandbox stand-in: evaluates the worker script with a fake `self` and wires a MessageChannel. */
export function nodeSandbox (log = []) {
  const live = []
  const make = (source, hooks) => {
    const ch = new MessageChannel()
    const self = { postMessage () {} } // the script says that it runs
    try {
      // the worker script, exactly as the browser would run it (test-only evaluation)
      new Function('self', source).call(self, self)
    } catch (err) {
      queueMicrotask(() => hooks.onError?.(err.message))
      return { port: { postMessage () {}, close () {} }, destroy () {} }
    }
    const port = adapt(ch.port1)
    const inner = adapt(ch.port2)
    self.onmessage({ data: { t: 'port' }, ports: [inner] })
    const sb = { port, destroy () { ch.port1.close(); ch.port2.close(); sb.destroyed = true }, destroyed: false, self }
    live.push(sb)
    log.push(sb)
    return sb
  }
  make.closeAll = () => { for (const s of live) s.destroy() }
  return make
}

// node:worker_threads ports deliver the data itself; the browser delivers an event: make them alike.
function adapt (p) {
  let fn = null
  return {
    postMessage: (m, t) => p.postMessage(m, t),
    close: () => p.close(),
    get onmessage () { return fn },
    set onmessage (f) {
      fn = f
      p.removeAllListeners('message')
      if (f) p.on('message', data => f({ data }))
      else p.unref?.()
    }
  }
}

/** Every file of a plugin directory, as a package would hold them (plugin.json plus "files"). */
export function readPluginDir (dir) {
  const manifest = JSON.parse(readFileSync(join(dir, 'plugin.json'), 'utf8'))
  const files = new Map([['plugin.json', readFileSync(join(dir, 'plugin.json'))]])
  for (const f of manifest.files || []) files.set(f, new Uint8Array(readFileSync(join(dir, f))))
  return files
}
export function listDir (dir, base = dir) {
  const out = []
  for (const n of readdirSync(dir)) {
    const p = join(dir, n)
    if (statSync(p).isDirectory()) out.push(...listDir(p, base)); else out.push(p.slice(base.length + 1).replace(/\\/g, '/'))
  }
  return out
}

/** A package from an object of file contents ({ 'plugin.json': {...}, 'main.js': '...' }). */
export async function packageOf (obj, opts) {
  const files = new Map()
  for (const [k, v] of Object.entries(obj)) files.set(k, v instanceof Uint8Array ? v : te.encode(typeof v === 'string' ? v : JSON.stringify(v)))
  const r = await fromFiles(files, opts)
  if (!r.ok) throw new Error('package refused: ' + r.errors.join('; '))
  return r.pkg
}

/** The page's side, faked: an in-memory library, player, network and UI that record what happened. */
export function fakeDeps (over = {}) {
  const items = new Map()
  const calls = []
  const rec = name => (...a) => { calls.push([name, ...a]); return true }
  const deps = {
    now: () => Date.now(),
    parse: over.parse || (() => { throw new Error('no DOMParser in this test') }),
    settings: () => ({}),
    subscribe: rec('subscribe'),
    net: { bridge: () => null, fetch: async () => { throw new Error('no network in tests') } },
    lib: {
      items,
      get: h => items.get(h),
      all: () => [...items.values()],
      search: text => [...items.values()].filter(e => !text || (e.n || '').toLowerCase().includes(text.toLowerCase())).map(e => e.h),
      loadDetail: async h => items.get(h),
      add (magnet, name) {
        const m = /([0-9a-f]{40})/i.exec(magnet)
        if (!m) return null
        const h = m[1].toLowerCase()
        if (items.has(h)) return { h, added: false }
        items.set(h, { h, n: name, added: Date.now() })
        calls.push(['add', h, name])
        return { h, added: true }
      },
      annotate (h, pid, data) {
        const e = items.get(h)
        e.pa = { ...(e.pa || {}) }
        if (data == null) delete e.pa[pid]; else e.pa[pid] = data
        calls.push(['annotate', h, pid, data])
      }
    },
    open: link => { calls.push(['open', link]); return /^magnet:|^[0-9a-f]{40}$/i.test(link) },
    activation: createActivation(),
    player: {
      state: () => ({ playing: null }),
      play: rec('play'),
      pause: rec('pause'),
      resume: rec('resume'),
      seek: rec('seek'),
      rate: rec('rate'),
      next: rec('next'),
      prev: rec('prev'),
      // the video in the theater: set deps.video = { h, i }
      subtitles: { current: () => deps.video ?? null, set: rec('subtitles.set'), offset: rec('subtitles.offset'), clear: rec('subtitles.clear') }
    },
    cache: { state: () => ({ files: [] }), mode: rec('mode') },
    // stream health: off (no bridge) until a test sets deps.healthFacts = { <hash>: facts as checkFacts() gives them }
    returned: createReturned(),
    healthBudgets: new Map(),
    // health.check pads its answer to API_LIMITS.healthFloor: recorded here, never waited for
    sleep: async ms => { calls.push(['sleep', ms]) },
    health: {
      available: async () => deps.healthFacts != null,
      check: async list => {
        calls.push(['health', list])
        const entries = Object.fromEntries(list.map(h => [h, deps.healthFacts?.[h] ? { facts: deps.healthFacts[h], fresh: true, age: 0 } : null]))
        return { entries }
      }
    },
    ui: { toast: rec('toast'), refresh: rec('refresh'), navigate: rec('navigate'), route: () => deps.here ?? null },
    calls,
    ...over
  }
  return deps
}

/**
 * The page's side of networks beside torrents (js/plugin-networks.js) over a stand-in bridge (test/network-bridge.js createNetworkBridge).
 * deps: fakeDeps(). sheet: what the user answers in Mote's sheet, (model) => { act, picks } or null for cancel; the models shown are in
 * `sheets`. emit goes to the plugin once runPlugin has a host.
 */
export function fakeNetworks (bridge, deps, { sheet = m => ({ act: m.acts[0]?.id, picks: m.rows.map(r => r.file) }), now = Date.now, timers = globalThis, sleep, newKey, facts } = {}) {
  const sheets = []; const events = []
  const kit = { sheets, events, sheet, alive: true, emit: () => {}, taken: [] }
  const had = (h, i) => { const f = kit.taken.includes(h) && bridge.items.get(h)?.files[i]; return f ? { whole: f.have >= f.length, mode: f.mode } : null }
  deps.networks = kit.nets = createPluginNetworks({
    now,
    timers: { setTimeout: (f, ms) => timers.setTimeout(f, ms), clearTimeout: t => timers.clearTimeout(t) },
    sleep: sleep || (ms => new Promise(resolve => timers.setTimeout(resolve, ms))),
    newKey,
    bridge: bridge.networks,
    facts: facts || (async () => ({ bridge: 'ok', speaks: ['example', 'shelf'], drivers: driversOf(await bridge.networks.drivers()), states: statesOf(await bridge.networks.get()) })),
    alive: () => kit.alive,
    activation: deps.activation,
    emit: (pid, data) => { events.push({ pid, ...data }); kit.emit(pid, data) },
    sheet: m => {
      sheets.push(m)
      let shut = () => {}
      const closed = new Promise(resolve => { shut = () => resolve(null) })
      return { next: () => Promise.race([closed, kit.sheet(m)]), show: next => { m = next; sheets.push(m) }, close: shut }
    },
    take: (item, pid) => { kit.taken.push(item.infoHash); deps.calls.push(['take', item.infoHash, pid]) },
    play: ref => { deps.calls.push(['play', ref]) },
    stop: async (h, i) => { bridge.file(h, i, 'dropped') },
    file: async (h, i) => had(h, i),
    had,
    size: n => n + ' B',
    changed: () => { kit.lines = kit.nets.lines() }
  })
  kit.states = () => kit.nets.states(bridge.net())
  kit.downloads = () => kit.nets.downloads(bridge.dl())
  return kit
}

/**
 * A host with one plugin installed and everything it asks for granted.
 * level: the API level it is checked for (left out: the page's); networks: fakeNetworks(), for a plugin that names some.
 * -> { host, id, deps, call(method, ...args), sandboxes, close() }
 */
export async function runPlugin (pkgOrFiles, { deps = fakeDeps(), store = createPluginStore(null), timers, now, level, networks } = {}) {
  const pkg = pkgOrFiles.manifest ? pkgOrFiles : pkgOrFiles instanceof Map ? (await fromFiles(pkgOrFiles, { level })).pkg : await packageOf(pkgOrFiles, { level })
  if (!pkg) throw new Error('the package was refused')
  const sandboxes = []
  const sandbox = nodeSandbox(sandboxes)
  deps.store = deps.store || store
  if (level) deps.level = level
  const host = createPluginHost({
    level,
    onStop: id => { deps.networks?.stop(id); deps.proxy?.stop(id) },
    store,
    sandbox,
    workerSource,
    makeApi: p => buildApi(p, { ...deps, subscribe: (id, name) => { host.subscribe(id, name); deps.subscribe(id, name) }, settings: id => host.settings(id) }),
    // source definitions run in the host's interpreter; deps.page stands in for the page's open/add
    declarative: p => createDeclarative(p, { page: deps.page || null, sleep: async () => {} }),
    ...(timers ? { timers } : {}),
    ...(now ? { now } : {})
  })
  if (networks) networks.emit = (id, data) => host.emitTo(id, 'networks', data)
  await host.load()
  const m = pkg.manifest
  if (deps.here === undefined) deps.here = { view: 'plugin', pid: m.id, tab: 'tab', path: '' } // the user is in its tab
  await host.install(pkg, { source: { kind: 'test' }, granted: grantOf(m) })
  return {
    host,
    id: m.id,
    deps,
    pkg,
    sandboxes,
    // like the page: a press handed to the plugin (event, action) grants it one visible call
    call: (method, ...args) => { if (method === 'event' || method === 'action') deps.activation.grant(m.id); return host.call(m.id, method, args) },
    press: () => deps.activation.grant(m.id),
    // the plugin's search, as the page lists it: rows checked and reduced, and remembered as listed (stream health)
    search: async (args = {}) => {
      const uses = !!deps.networks && m.permissions.includes('networks')
      const run = () => host.call(m.id, 'search', [{ provider: m.contributes.search[0]?.id, query: '', page: 1, ...(uses && { round: 0 }), ...args }])
      const raw = uses ? await deps.networks.typed(m.id, args.query || '', { page: args.page, round: args.round }, run) : await run()
      const granted = { permissions: m.permissions, hosts: m.hosts }
      const res = searchResults(raw, m.hosts, PROVIDER_ROWS, linkRules(granted), uses ? v => deps.networks.rowOk(m.id, v) : null)
      noteResults(deps.returned, m.id, res.items)
      return res
    },
    close: () => { host.stop(m.id, 'test over'); sandbox.closeAll() }
  }
}

// bencode, for building .torrent files in the test (no sample files are committed)
const enc8 = s => new TextEncoder().encode(s)
export function bencode (v) {
  const parts = []
  const enc = x => {
    if (typeof x === 'number') parts.push(enc8(`i${x}e`))
    else if (typeof x === 'string' || x instanceof Uint8Array) { const b = typeof x === 'string' ? new TextEncoder().encode(x) : x; parts.push(enc8(b.length + ':'), b) } else if (Array.isArray(x)) { parts.push(enc8('l')); x.forEach(enc); parts.push(enc8('e')) } else { parts.push(enc8('d')); for (const k of Object.keys(x).sort()) { enc(k); enc(x[k]) } parts.push(enc8('e')) }
  }
  enc(v)
  const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0))
  let o = 0
  for (const p of parts) { out.set(p, o); o += p.length }
  return out
}
