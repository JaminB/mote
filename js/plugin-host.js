// Installed plugins and their lifecycle: install (after the user agreed), update, enable/disable,
// remove; start on first use, stop at any time, and the states a broken plugin ends up in. Pure: the
// store, the sandbox and the API table are handed in (app.js), so tests drive it with an in-process
// worker. No plugin runs until something needs it, and nothing here assumes a plugin stays alive.
//
// States: 'disabled' (turned off), 'idle' (enabled, not running), 'starting', 'running', 'crashed'
// (it failed to start, threw, flooded the channel or stopped answering: stays down until restarted),
// 'invalid' (its stored package no longer passes the checks, or Mote now does its work itself; never started). A crash is saved with the
// plugin, so one that ended badly is not started again on the next page load until the user restarts
// it: a plugin that freezes the page at start cannot lock the user out of the plugins section.
// opts.held: start nothing at all until release() (the page loaded straight into the plugins section).
import { fromZip } from './plugin-package.js'
import { createChannel, PluginError } from './plugin-rpc.js'
import { grantDiff, grantOf, retired, newNameProblems, defaults, pick, settingsProblem, carrySettings, sameKeeper, retypeOf } from './plugin-manifest.js'
import { newDataId } from './plugin-store.js'
import { providerInput } from './plugin-sources.js'

const STALE = 'it was changed in another tab. Reload this page.'
export const START_WAIT = 10000 // ms from creating the sandbox to the plugin's 'ready'
export const TIMEOUTS = { search: 20000, view: 10000, event: 10000, classify: 20000, action: 10000, resolve: 30000 }

/**
 * opts: { store, sandbox(source, hooks) -> { port, destroy }, makeApi(plugin) -> api table,
 *         workerSource(pkg), declarative(plugin) -> { provides, search, view, event, resolve },
 *         onStop(id) it no longer runs, level: the API level packages are checked for (left out: this page's), now, timers, onChange() }
 *
 * Source definitions (SOURCES.md) are data, read by Mote's own interpreter: a plugin without `main`
 * never gets a sandbox, a worker or a channel, and in a plugin with code, a search entry with a
 * `source` and a tab of `shelves` are served by the interpreter too, without starting the code.
 */
export function createPluginHost (opts) {
  const { store, now = Date.now, timers = globalThis } = opts
  let held = !!opts.held
  const plugins = new Map() // id -> { rec, state, reason, errors, pkg, run }
  const subs = new Map() // id -> Set(event names)
  const changed = () => opts.onChange?.()

  const set = (p, state, reason = null) => { p.state = state; p.reason = reason; changed() }
  // a retired plugin contributes nothing (its tab and claims would stand beside Mote's own) until removed
  const initial = rec => !rec.enabled ? 'disabled' : retired(rec.id) ? 'invalid' : 'idle'
  const rest = p => set(p, initial(p.rec), p.rec.enabled ? retired(p.rec.id) : null)

  async function load () {
    plugins.clear()
    // a removal a previous visit could not finish: done now, before anything is listed
    await store.finishRemovals?.().catch(() => {})
    // one that still could not be finished is listed as being removed and never runs (remove it again)
    const pending = new Set(await store.pendingRemovals?.().catch(() => []) || [])
    for (let rec of await store.list()) {
      // installed before records named their data (plugin-store.js); when that cannot be written now, the next visit does
      if (!rec.data && store.adopt) try { rec = await store.adopt(rec.id) || rec } catch { /* as it is */ }
      const ended = rec.enabled && rec.ended
      const over = rec.enabled && retired(rec.id)
      const p = { rec, state: ended && !over ? 'crashed' : initial(rec), reason: over || (ended ? 'it stopped last time: ' + String(rec.ended.reason).slice(0, 300) : null), errors: [], pkg: null, run: null, local: null, gen: 0, removing: false }
      if (pending.has(rec.id)) Object.assign(p, { removing: true, state: 'removing', reason: 'its removal did not finish; remove it again' })
      plugins.set(rec.id, p)
    }
    changed()
  }

  function list () {
    return [...plugins.values()].sort((a, b) => (a.rec.installed || 0) - (b.rec.installed || 0) || (a.rec.id < b.rec.id ? -1 : 1))
      .map(p => ({ id: p.rec.id, rec: p.rec, state: p.state, reason: p.reason, errors: p.errors, provides: p.run?.provides || null }))
  }
  const get = id => plugins.get(id) || null

  function stop (id, reason = 'stopped') {
    const p = plugins.get(id)
    // a search still running ends at its next step; an interpreter still being prepared is not kept
    if (p) { p.local?.stop?.(); p.local = null; p.gen = (p.gen || 0) + 1; opts.onStop?.(id) }
    if (!p?.run) return
    const run = p.run
    p.run = null
    subs.delete(id)
    run.channel?.close(reason)
    run.sandbox?.destroy()
    run.fail?.(new PluginError('stopped', 'the plugin stopped: ' + reason))
    if (p.state === 'running' || p.state === 'starting') rest(p)
  }
  // Another tab replaced or removed it: this tab's copy stops, and nothing here may write its record or touch its data.
  function stale (p) {
    if (p.stale || p.removing) return
    p.stale = true
    stop(p.rec.id, 'changed in another tab')
    set(p, 'changed', STALE)
  }
  // While this tab's own change of it is written, the store can be ahead of p.rec: the old copy finds the new data id there.
  // That is no other tab's doing, and one that is makes the write itself fail (change).
  store.onChanged = (id, data) => { const p = plugins.get(id); if (p && !p.changing && p.rec.data === data) stale(p) }
  function crash (p, reason) {
    stop(p.rec.id, reason)
    if (p.removing || p.stale) return // a removal is under way, or it is another tab's by now: never write the record back
    set(p, 'crashed', reason)
    p.rec = { ...p.rec, ended: { reason: String(reason).slice(0, 300), at: now() } }
    change(p).catch(() => {})
  }
  // the user turned it back on, restarted or updated it: forget how it ended
  const fresh = rec => { const r = { ...rec }; delete r.ended; return r }

  // The stored package, checked again before every start: storage can be damaged, and a stricter
  // page must not run what it would now refuse.
  async function verified (p) {
    if (p.pkg) return p.pkg
    const r = await fromZip(p.rec.zip, { level: opts.level })
    const errors = r.ok ? [] : [...r.errors]
    if (r.ok && r.pkg.sha256 !== p.rec.sha256) errors.push('the stored package does not match its checksum')
    if (r.ok && (r.pkg.manifest.id !== p.rec.id || r.pkg.manifest.version !== p.rec.version)) errors.push('the stored package is not the one that was installed')
    if (errors.length) { p.errors = errors; set(p, 'invalid', errors[0]); return null }
    p.pkg = r.pkg
    return p.pkg
  }

  function startable (id) {
    const p = plugins.get(id)
    if (!p) throw new PluginError('not-found', 'no such plugin')
    notRemoving(p)
    if (!p.rec.enabled) throw new PluginError('disabled', `${p.rec.name} is turned off`)
    if (held) throw new PluginError('held', 'plugins wait until you leave the plugins section or start one there')
    if (p.state === 'crashed') throw new PluginError('crashed', `${p.rec.name} stopped: ${p.reason}. Restart it in plugins.`)
    if (p.state === 'invalid') throw new PluginError('invalid', `${p.rec.name} failed its checks: ${p.reason}`)
    return p
  }

  /** The interpreter for a plugin's source definitions (no sandbox: definitions are data). */
  async function local (id) {
    const p = startable(id)
    if (p.local) return p.local
    const gen = p.gen
    const pkg = await verified(p)
    if (!pkg) throw new PluginError('invalid', `${p.rec.name} failed its checks: ${p.reason}`)
    // stopped, turned off, updated or removed while the package was checked: this preparation is stale
    if (p.gen !== gen || plugins.get(id) !== p || p.removing || !p.rec.enabled) throw new PluginError('stopped', `${p.rec.name} was stopped`)
    if (p.local) return p.local
    const granted = new Set(p.rec.granted.permissions)
    const plugin = { id, name: p.rec.name, manifest: pkg.manifest, granted, pkg, data: p.rec.data }
    p.local = opts.declarative({ ...plugin, api: opts.makeApi(plugin) })
    if (!pkg.manifest.main && !p.run) {
      p.run = { provides: p.local.provides, local: p.local, ready: Promise.resolve(null) }
      p.run.ready = Promise.resolve(p.run)
      set(p, 'running')
    }
    return p.local
  }
  /** The plugin's pictures for the music player (visual-def.js). They are data: nothing of the plugin starts. [] when it may not. */
  async function visuals (id) {
    const p = plugins.get(id)
    const may = () => plugins.get(id) === p && p.rec.enabled && !p.removing && !p.stale && !held && p.state !== 'invalid' && p.rec.granted.permissions.includes('visuals')
    if (!p || !may()) return []
    const { sha256 } = p.rec
    const pkg = await verified(p)
    return pkg && may() && p.rec.sha256 === sha256 ? pkg.visuals : []
  }
  // Is this call one for the interpreter rather than the plugin's code?
  function bySources (m, method, arg) {
    if (!m.main) return true
    if (method === 'resolve') return true
    if (method === 'search') return !!m.contributes.search.find(s => s.id === arg?.provider)?.source
    if (method === 'view' || method === 'event') return !!m.contributes.tabs.find(t => t.id === arg?.tab)?.shelves
    return false
  }
  const timed = (promise, ms, what) => new Promise((resolve, reject) => {
    const t = timers.setTimeout(() => reject(new PluginError('timeout', `${what} took longer than ${Math.round(ms / 1000)} s`)), ms)
    promise.then(v => { timers.clearTimeout(t); resolve(v) }, e => { timers.clearTimeout(t); reject(e) })
  })

  /** Make sure the plugin runs; -> its live record. Throws when it cannot. */
  async function start (id) {
    const p = startable(id)
    if (!p.rec.manifest.main) { await local(id); return p.run }
    if (p.run) return p.run.ready
    const run = { provides: null, channel: null, sandbox: null }
    p.run = run
    run.ready = (async () => {
      const pkg = await verified(p)
      if (!pkg) { if (p.run === run) p.run = null; throw new PluginError('invalid', `${p.rec.name} failed its checks: ${p.reason}`) }
      if (p.run !== run) throw new PluginError('stopped', 'the plugin stopped')
      set(p, 'starting')
      const granted = new Set(p.rec.granted.permissions)
      const api = opts.makeApi({ id, name: p.rec.name, manifest: pkg.manifest, granted, pkg, data: p.rec.data })
      return await new Promise((resolve, reject) => {
        run.fail = reject
        const timer = timers.setTimeout(() => { if (p.run === run) crash(p, 'it did not start in time') }, START_WAIT)
        run.sandbox = opts.sandbox(opts.workerSource(pkg), {
          onError: msg => { if (p.run === run) crash(p, run.provides ? 'it threw an error: ' + msg : 'it failed to start: ' + msg) }
        })
        run.channel = createChannel({
          port: run.sandbox.port,
          api,
          granted,
          now,
          timers,
          hooks: {
            onReady: provides => {
              timers.clearTimeout(timer)
              if (run.provides) return
              run.provides = provides
              run.fail = null
              set(p, 'running')
              resolve(run)
            },
            onFatal: reason => { timers.clearTimeout(timer); if (p.run === run) crash(p, reason) }
          }
        })
      })
    })()
    run.ready.catch(() => {})
    return run.ready
  }

  /** Run one of the plugin's exports. Starts it if needed. */
  async function call (id, method, args = [], timeout = TIMEOUTS[method] || 10000) {
    const m = plugins.get(id)?.rec.manifest
    if (m && bySources(m, method, args[0])) {
      const l = await local(id)
      if (typeof l[method] !== 'function') throw new PluginError('unsupported', `${plugins.get(id).rec.name} does not provide ${method}`)
      // the call's deadline also stops its work: an Open that timed out must not open later
      const ctl = new AbortController()
      return timed(l[method](args[0], { signal: ctl.signal }), timeout, method).catch(err => { ctl.abort(); throw err })
    }
    // a code plugin is handed the same input a source definition is (SOURCES.md): Mote's field words taken
    // out of the query, and the kind, year and resolution the search named beside them, null when it named
    // none, so both kinds of plugin see one shape. Another method, or a query that is not text, stands.
    if (method === 'search' && typeof args[0]?.query === 'string') {
      const input = providerInput(args[0].query)
      args = [{ ...args[0], query: input.query, kind: input.kind, year: input.year, res: input.res }]
    }
    const run = await start(id)
    if (!run.provides.includes(method)) throw new PluginError('unsupported', `${plugins.get(id).rec.name} does not provide ${method}`)
    return run.channel.request(method, args, timeout)
  }

  function emit (name, data) {
    for (const [id, names] of subs) {
      if (!names.has(name)) continue
      plugins.get(id)?.run?.channel?.notify(name, data)
    }
  }
  function emitTo (id, name, data) { if (subs.get(id)?.has(name)) plugins.get(id)?.run?.channel?.notify(name, data) }

  // One change of a plugin's record at a time, stored before it shows: a save under way cannot put back the package or
  // the keys an update has just replaced. fn makes the next record from the one that stands; it is asked again when
  // that one changed meanwhile (turned off, crashed), and may throw to give up. done runs at once with the change.
  // write(next, was, base) stores it in one step, when the stored record is still base's package (plugin-store.js).
  function change (p, fn = rec => rec, done, write = (next, was, base) => store.put(next, base)) {
    const turn = (p.turn || Promise.resolve()).then(async () => {
      p.changing = (p.changing || 0) + 1
      try {
        let was, next, base
        let stored = false
        do {
          notRemoving(p)
          was = p.rec
          base ??= was
          next = fn(was)
          // once stored it counts, also when writing it again on top of a newer change fails: that change has its own
          // write waiting, which reports the failure
          try { await write(next, was, base); stored = true; base = next } catch (err) {
            if (err.code === 'changed') { stale(p); notRemoving(p) } // says whose
            if (!stored || p.stale) throw err
            break
          }
        } while (p.rec !== was)
        notRemoving(p)
        p.rec = next
        done?.()
        changed()
        return next
      } finally { p.changing-- }
    })
    p.turn = turn.catch(() => {})
    return turn
  }
  // nothing but a repeated removal touches a plugin being removed (a write would bring its record back)
  const notRemoving = p => {
    if (p.removing) throw new PluginError('not-found', `${p.rec.name} is being removed`)
    if (p.stale) throw new PluginError('changed', `${p.rec.name}: ${STALE}`)
  }

  /**
   * pkg: a checked package; granted: what the user agreed to ({ permissions, hosts }); settings: values that came with it
   * and are taken; retype: keysMissing() of a file.
   */
  async function install (pkg, { source, granted, settings = null, retype = [] }) {
    const m = pkg.manifest
    if (plugins.has(m.id)) throw new PluginError('exists', `${m.name} is already installed`)
    const taken = newNameProblems(m, source)
    if (taken.length) throw new PluginError('invalid', taken[0])
    if (grantDiff(granted, m).consent) throw new PluginError('consent', 'the user did not agree to everything this plugin asks for')
    const t = now()
    const rec = {
      id: m.id,
      name: m.name,
      version: m.version,
      manifest: m,
      zip: pkg.zip,
      sha256: pkg.sha256,
      bytes: pkg.bytes,
      source,
      granted: grantOf(m),
      enabled: true,
      installed: t,
      updated: t,
      settings: { ...defaults(m), ...pick(settings, m) },
      retype,
      data: newDataId()
    }
    const p = { rec, state: 'idle', reason: null, errors: [], pkg, run: null, local: null }
    plugins.set(m.id, p) // reserved while the write is awaited: a second install sees it
    // whatever still lies under this id (written late by another tab after a removal) is nobody's: it goes
    try { await change(p, undefined, undefined, next => store.replace(next)) } catch (err) { plugins.delete(m.id); changed(); throw err }
    return rec
  }

  /**
   * A newer (or different) package for an installed plugin. New permissions or hosts need `granted`. settings: values
   * of the file it came with, when the user takes them; retype: other keys to ask for. A package from another source
   * gets nothing of what the old one stored unless the user hands it over (keepData): it is deleted in the same step.
   * seen: the names of the stored keys the user was told about; with others there it fails with `ask`.
   */
  async function update (pkg, { source, granted = null, settings: taken = null, retype = [], keepData = false, seen = [] }) {
    const p = plugins.get(pkg.manifest.id)
    if (!p) throw new PluginError('not-found', 'not installed')
    notRemoving(p)
    if (grantDiff(granted || p.rec.granted, pkg.manifest).consent) throw new PluginError('consent', 'this update asks for more than was agreed to')
    const m = pkg.manifest
    // stored first: memory changes only once the new record is durable. The keys that may not go along are gone in
    // that same write, before any of the new code runs (carrySettings)
    const data = newDataId()
    const keeps = was => keepData || sameKeeper(source, was.source)
    return change(p, was => {
      const { settings: own, lost } = carrySettings(was, m, source)
      const settings = { ...own, ...pick(taken, m) }
      return {
        ...fresh(was),
        name: m.name,
        version: m.version,
        manifest: m,
        zip: pkg.zip,
        sha256: pkg.sha256,
        bytes: pkg.bytes,
        source,
        granted: grantOf(m),
        updated: now(),
        settings,
        retype: retypeOf(was, [...lost, ...retype], settings, m),
        data: (keeps(was) && was.data) || data
      }
    }, () => {
      stop(p.rec.id, 'updated')
      p.pkg = pkg
      p.errors = []
      rest(p)
    }, (next, was, base) => keeps(was) ? store.put(next, base) : store.replace(next, base, seen))
  }

  async function remove (id) {
    const p = plugins.get(id)
    if (!p) return false
    if (p.stale) notRemoving(p)
    // marked before anything else: from here it cannot start, and a crash cannot write its record back
    p.removing = true
    stop(id, 'removed')
    set(p, 'removing', null)
    // forgotten only once the store has deleted it: a failed removal stays listed, out of use, and can be
    // repeated (and is finished at the next start, plugin-store.js)
    try { await store.remove(id, p.rec) } catch (err) {
      if (err.code === 'changed') { p.removing = false; stale(p); notRemoving(p) }
      set(p, 'removing', 'its removal did not finish; remove it again')
      throw err
    }
    plugins.delete(id)
    changed()
    return true
  }

  async function setEnabled (id, on) {
    const p = plugins.get(id)
    if (!p) return
    notRemoving(p)
    if (!on) stop(id, 'turned off')
    p.rec = { ...fresh(p.rec), enabled: !!on }
    if (p.state !== 'invalid' || retired(id)) { p.state = initial(p.rec); p.reason = on ? retired(id) : null }
    await change(p)
  }

  /** After a crash: let it start again (on next use, or now). */
  async function restart (id) {
    const p = plugins.get(id)
    if (!p) return
    notRemoving(p)
    stop(id, 'restarted')
    p.pkg = null // check the stored package again
    p.errors = []
    held = false // the user acted
    if (p.rec.ended) { p.rec = fresh(p.rec); await change(p) }
    rest(p)
    if (p.rec.enabled) await start(id).catch(() => {})
  }

  async function setSettings (id, values) {
    const p = plugins.get(id)
    if (!p) return
    notRemoving(p)
    const problem = settingsProblem(values, p.rec.manifest)
    if (problem) throw new PluginError('limit', problem)
    // typed in for the package installed now: one that replaces it meanwhile must not get them
    const { sha256 } = p.rec
    const next = await change(p, was => {
      if (was.sha256 !== sha256) throw new PluginError('stopped', `${was.name} was updated meanwhile. Look at its settings and save them again`)
      const settings = { ...was.settings, ...pick(values, was.manifest) }
      // a key typed in, or its field saved empty on purpose, needs no more asking
      return { ...was, settings, retype: retypeOf(was, [], settings, was.manifest).filter(k => !Object.hasOwn(values || {}, k)) }
    })
    emitTo(id, 'settings', next.settings)
  }

  /** Stop every search, list or detail the interpreter is still running (the user left the screen). */
  function stopRuns () { for (const p of plugins.values()) p.local?.stop?.() }

  return {
    load,
    list,
    get,
    start,
    stop,
    stopRuns,
    call,
    emit,
    emitTo,
    install,
    update,
    remove,
    setEnabled,
    restart,
    setSettings,
    subscribe (id, name) { if (!subs.has(id)) subs.set(id, new Set()); subs.get(id).add(name) },
    settings: id => ({ ...(plugins.get(id)?.rec.settings || {}) }),
    running: id => !!plugins.get(id)?.run?.provides,
    local,
    visuals,
    held: () => held,
    release () { if (held) { held = false; changed() } }
  }
}

export { pick }
