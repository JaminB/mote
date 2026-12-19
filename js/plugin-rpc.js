// The host side of one plugin's message channel. Pure: the port, the clock and the API table are
// handed in. Every message from the plugin is checked for shape and size, every call against the
// API table and the permissions granted to this plugin, and the plugin is cut off (onFatal) when it
// floods the channel, sends something oversized, or does not answer the host in time.

export const RPC_LIMITS = {
  message: 1024 * 1024, // bytes of one message from the plugin, measured as JSON
  // a host answer can be larger: net.fetch may hand back up to NET_LIMITS.responseMax (8 MiB) of text
  result: 20 * 1024 * 1024,
  args: 6, // arguments of one call
  inFlight: 32, // the plugin's calls the host is still working on
  burst: 120, // calls in a burst...
  perSecond: 40, // ...then this many per second
  timeout: 15000, // ms the host waits for an answer from the plugin
  nodes: 100000, // values in one message, counted as a tree (a shared object counts every time it appears)
  depth: 64 // nesting of one message
}

export class PluginError extends Error {
  constructor (code, message) { super(message); this.code = code }
}

/** Approximate size of a structured-clone value, stopping once it passes `max` (never walks a huge tree twice). */
export function sizeOf (v, max = Infinity) {
  let n = 0
  const seen = new Set()
  const stack = [v]
  while (stack.length) {
    const x = stack.pop()
    if (n > max) return n
    if (x == null || typeof x === 'boolean') { n += 4; continue }
    if (typeof x === 'number') { n += 8; continue }
    if (typeof x === 'string') { n += x.length * 2 + 2; continue }
    if (typeof x === 'bigint') { n += 16; continue }
    if (typeof x !== 'object') { n += 8; continue }
    if (seen.has(x)) continue
    seen.add(x)
    if (ArrayBuffer.isView(x) || x instanceof ArrayBuffer) { n += x.byteLength; continue }
    if (x instanceof Map) { for (const [k, val] of x) stack.push(k, val); n += 8; continue }
    if (x instanceof Set) { for (const val of x) stack.push(val); n += 8; continue }
    for (const k of Object.keys(x)) { n += k.length * 2 + 2; stack.push(x[k]) }
    n += 8
  }
  return n
}

/**
 * Is a message from a plugin plain data of bounded size? -> null, or the reason it is not.
 * Walked as a tree with no shortcut for shared objects: structured clone keeps sharing, so a
 * 400-byte message can stand for 2^24 nodes once something on the host expands it. Only plain
 * objects, dense arrays, strings, finite or not numbers, booleans, null, undefined and byte arrays
 * (Uint8Array, ArrayBuffer) pass; nothing is coerced or called before this answers.
 */
export function checkMessage (v, limits = RPC_LIMITS) {
  let nodes = 0
  let bytes = 0
  const stack = [v, 0]
  while (stack.length) {
    const depth = stack.pop()
    const x = stack.pop()
    if (++nodes > limits.nodes) return 'too many values'
    if (depth > limits.depth) return 'nested too deeply'
    if (bytes > limits.message) return 'too large'
    const t = typeof x
    if (x === null || t === 'undefined' || t === 'boolean' || t === 'number') { bytes += 8; continue }
    if (t === 'string') { bytes += x.length * 2 + 2; continue }
    if (t !== 'object') return 'not plain data'
    if (x instanceof Uint8Array || x instanceof ArrayBuffer) { bytes += x.byteLength; continue }
    if (Array.isArray(x)) {
      if (Object.getPrototypeOf(x) !== Array.prototype) return 'not plain data'
      const keys = Object.keys(x)
      if (keys.length !== x.length) return 'a sparse or decorated list'
      bytes += 8
      for (let i = x.length - 1; i >= 0; i--) stack.push(x[i], depth + 1)
      continue
    }
    const proto = Object.getPrototypeOf(x)
    if (proto !== Object.prototype && proto !== null) return 'not plain data'
    bytes += 8
    for (const k of Object.keys(x)) { bytes += k.length * 2 + 2; stack.push(x[k], depth + 1) }
  }
  return bytes > limits.message ? 'too large' : null
}

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v)
const isId = v => Number.isInteger(v) && v > 0 && v < 2 ** 31

/**
 * port: { postMessage, onmessage, close }. api: { [method]: { perm: string|null, fn(args) } }.
 * granted: Set of permission names. hooks: { onReady(provides), onFatal(reason), onEvent?() }.
 * -> { request(method, args, timeout), notify(name, data), close() }
 */
export function createChannel ({ port, api, granted, hooks, limits = RPC_LIMITS, now = Date.now, timers = globalThis }) {
  let seq = 0
  let closed = false
  let inFlight = 0
  let tokens = limits.burst
  let last = now()
  const waiting = new Map() // host -> plugin requests: id -> { resolve, reject, timer }

  function fatal (reason) {
    if (closed) return
    close(reason)
    hooks.onFatal?.(reason)
  }
  function close (reason = 'stopped') {
    if (closed) return
    closed = true
    port.onmessage = null
    try { port.close?.() } catch { /* already closed */ }
    for (const w of waiting.values()) { timers.clearTimeout(w.timer); w.reject(new PluginError('stopped', 'the plugin stopped: ' + reason)) }
    waiting.clear()
  }
  function reply (id, ok, v) {
    if (closed) return
    const msg = ok ? { t: 'ret', id, ok: true, v } : { t: 'ret', id, ok: false, e: { code: v.code || 'failed', message: String(v.message || v).slice(0, 500) } }
    try { port.postMessage(msg) } catch { port.postMessage({ t: 'ret', id, ok: false, e: { code: 'failed', message: 'the result could not be sent' } }) }
  }
  function spend () {
    const t = now()
    // a wall clock may step back: that time is not refilled, but neither is it taken away
    tokens = Math.min(limits.burst, tokens + Math.max(0, t - last) / 1000 * limits.perSecond)
    last = t
    if (tokens < 1) return false
    tokens -= 1
    return true
  }

  async function onCall (d) {
    const entry = Object.prototype.hasOwnProperty.call(api, d.m) ? api[d.m] : null
    if (!entry) return reply(d.id, false, new PluginError('unknown', 'no such host call: ' + d.m))
    if (entry.perm && !granted.has(entry.perm)) return reply(d.id, false, new PluginError('permission', `permission "${entry.perm}" was not granted`))
    if (inFlight >= limits.inFlight) return reply(d.id, false, new PluginError('limit', 'too many calls at once'))
    inFlight++
    try {
      const v = await entry.fn(...d.a)
      if (sizeOf(v, limits.result) > limits.result) reply(d.id, false, new PluginError('limit', 'the result is too large'))
      else reply(d.id, true, v === undefined ? null : v)
    } catch (err) {
      reply(d.id, false, err instanceof PluginError ? err : new PluginError('failed', err?.message || String(err)))
    } finally { inFlight-- }
  }

  port.onmessage = ev => {
    if (closed) return
    const d = ev?.data
    if (!spend()) return fatal('it sent too many messages')
    const bad = checkMessage(d, limits)
    if (bad === 'too large') return fatal('it sent a message that is too large')
    if (bad) return fatal(`it sent a message that is not plain data (${bad})`)
    if (!isObj(d) || typeof d.t !== 'string') return fatal('it sent a message Mote does not understand')
    if (d.t === 'call') {
      if (!isId(d.id) || typeof d.m !== 'string' || d.m.length > 64 || !Array.isArray(d.a) || d.a.length > limits.args) return fatal('it sent a malformed call')
      onCall(d)
    } else if (d.t === 'ret') {
      const w = isId(d.id) ? waiting.get(d.id) : null
      if (!w) return // late answer to a request that timed out
      waiting.delete(d.id)
      timers.clearTimeout(w.timer)
      if (d.ok === true) w.resolve(d.v)
      else w.reject(new PluginError('plugin', String(isObj(d.e) ? d.e.message : 'failed').slice(0, 500)))
    } else if (d.t === 'ready') {
      hooks.onReady?.(Array.isArray(d.provides) ? d.provides.filter(x => typeof x === 'string').slice(0, 32) : [])
    } else if (d.t === 'fatal') {
      fatal('it failed to start: ' + String(d.message || '').slice(0, 300))
    } else fatal('it sent a message Mote does not understand')
  }

  return {
    /** Ask the plugin to run one of its exports. Rejects (and the plugin is stopped) when it does not answer in time. */
    request (m, args = [], timeout = limits.timeout) {
      if (closed) return Promise.reject(new PluginError('stopped', 'the plugin is not running'))
      return new Promise((resolve, reject) => {
        const id = ++seq
        const timer = timers.setTimeout(() => {
          waiting.delete(id)
          reject(new PluginError('timeout', 'the plugin did not answer in time'))
          fatal('it did not answer in time')
        }, timeout)
        waiting.set(id, { resolve, reject, timer })
        try { port.postMessage({ t: 'call', id, m, a: args }) } catch (err) {
          waiting.delete(id); timers.clearTimeout(timer)
          reject(new PluginError('failed', 'could not send to the plugin: ' + err.message))
        }
      })
    },
    notify (name, data) { if (!closed) { try { port.postMessage({ t: 'event', name, data }) } catch { /* not cloneable: dropped */ } } },
    close,
    get closed () { return closed }
  }
}
