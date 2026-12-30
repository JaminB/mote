// `mote.proxy`: what a plugin that looks for free SOCKS5 proxies can do (PLUGINS.md, "Proxies"). Who may ask what and when is here, and
// what it is told; which addresses may be tried at all, and how often, the bridge decides (egress/finder.rs). Pure: the bridge's calls, the
// clock and Mote's own dialog are handed in (app.js).
//
// A plugin is told how the addresses it named did. With somebody at such an address it can tell him something by which ones it names, and
// hear something from him in the word and the time; nothing here prevents that, so the permission says it. It is never told which proxy is in use, nor why none can be tried now; and none is used
// before the user has said so in Mote's dialog.
import { PluginError } from './plugin-rpc.js'
import { createBudget, BUDGETS } from './plugin-api.js'
import { quoted } from './networks.js'

export const STEPS = { greet: 32, check: 8, rate: 1 } // addresses of one call, as the bridge takes them
// what the bridge may say of one address, and what it says beside it
const WORDS = {
  ok: ['ms', 'sites', 'kbit'],
  rests: ['again'],
  ...Object.fromEntries(['no-answer', 'not-socks5', 'needs-login', 'no-route', 'unknown', 'short', 'swapped', 'changed', 'not-allowed', 'busy', 'greet-first', 'held', 'not-now'].map(w => [w, []]))
}
export const PROXY_TEXT = {
  title: 'Use this free proxy?',
  from: (at, plugin) => `${at}, suggested by ${quoted(plugin)}`,
  who: 'A free proxy is a stranger’s computer. Whoever runs it sees your address, which torrents you fetch and which sites your plugins ask, and can keep a record. Peers and trackers see its address instead of yours. It encrypts nothing.',
  tries: 'Mote tries it first, through mote.watch, one.one.one.one and its own trackers. “Not caught tampering” does not mean safe.',
  soon: 'It will probably be slow and stop working soon. Then torrents stop; they do not go around it. A VPN or a proxy from a provider you chose is better.',
  use: 'use it',
  no: 'cancel',
  close: 'close'
}

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v)
const err = (code, msg) => new PluginError(code, msg)
const count = v => typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : null
const V4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/

/** One address as a plugin names it: an IPv4 address in numbers and a port, nothing else beside them. */
export function addressOf (v) {
  if (!isObj(v) || typeof v.host !== 'string' || !V4.test(v.host) || !Number.isInteger(v.port) || v.port < 1 || v.port > 65535) throw err('bad-args', 'expected { host, port }: an IPv4 address in numbers, and a port')
  return { host: v.host, port: v.port }
}
/** The bridge's answer for n addresses -> what the plugin gets: words it knows and numbers, in the order of its list. null: no such answer. */
export function resultsOf (raw, n) {
  const all = isObj(raw) && Array.isArray(raw.results) ? raw.results : null
  if (all?.length !== n) return null
  return all.map(r => {
    const is = isObj(r) && Object.hasOwn(WORDS, r.is) ? r.is : 'unknown'
    return { is, ...Object.fromEntries((WORDS[is]).map(k => [k, count(r[k])]).filter(([, v]) => v !== null)) }
  })
}

/**
 * deps: { now, activation,
 *   gate() -> the gate as the page knows it (gate.js gateOf) or null,
 *   test(body) -> the bridge's answer to POST /proxy/test; fails with { status },
 *   sheet({ host, port, plugin, by }) -> { answer: Promise of 'set', 'declined' or 'failed', close() }, or null while another dialog is open }
 */
export function createPluginProxy (deps) {
  const begun = new Set() // plugins that asked for a test after a press, since they started here
  const spent = new Map() // plugin id -> its budget, which outlives a restart
  const live = new Set()
  let busy = false
  let sheet = null

  const still = s => { if (!live.has(s)) throw err('stopped', 'the plugin was stopped') }
  const pressed = (pid, what) => { if (!deps.activation.take(pid)) throw err('activation', `${what} only right after the user presses something in this plugin`) }
  function can () {
    const g = deps.gate()
    if (!g?.can.test || !g.editable) throw err('unavailable', 'proxies can be tried only with a bridge that can do it, and on its own computer')
  }

  async function test (s, step, list) {
    if (typeof step !== 'string' || !Object.hasOwn(STEPS, step)) throw err('bad-args', `the step is one of: ${Object.keys(STEPS).join(', ')}`)
    if (!Array.isArray(list) || list.length > STEPS[step]) throw err('bad-args', `"${step}" takes at most ${STEPS[step]} addresses`)
    const at = list.map(addressOf)
    can()
    if (busy && at.length) throw err('limit', 'a test is still running')
    if (!begun.has(s.pid)) pressed(s.pid, 'the first test works')
    begun.add(s.pid)
    if (!at.length) return [] // only to begin, also beside a running test: a plugin that reads its lists first would come too late with the press
    const budget = spent.get(s.pid) || spent.set(s.pid, createBudget(BUDGETS.proxyTest, deps.now)).get(s.pid)
    if (!budget.spend()) throw err('limit', `too many tests; try again in ${budget.wait()} s`)
    busy = true
    let raw
    try { raw = await deps.test({ step, list: at }) } catch (e) {
      if (e?.status === 429) throw err('limit', 'a test is still running')
      if ([403, 404].includes(e?.status)) throw err('unavailable', 'this bridge tries no proxies for this page')
      throw err('failed', 'the bridge did not answer')
    } finally { busy = false }
    still(s)
    const out = resultsOf(raw, at.length)
    if (!out) throw err('failed', 'the bridge did not answer')
    return out
  }

  async function propose (s, v) {
    const at = addressOf(v)
    can()
    if (sheet) throw err('limit', 'Mote is asking already')
    pressed(s.pid, 'a proxy can be suggested')
    const mine = deps.sheet({ ...at, plugin: s.name, by: 'plugin:' + s.pid })
    if (!mine) throw err('limit', 'another dialog is open')
    sheet = { s, close: mine.close }
    try { return await mine.answer } finally { sheet = null }
  }

  return {
    entries (plugin) {
      const s = { pid: plugin.id, name: plugin.name }
      live.add(s)
      const entry = fn => ({ perm: 'proxy', fn: async (...a) => { still(s); return fn(s, ...a) } })
      return { 'proxy.test': entry(test), 'proxy.propose': entry(propose) }
    },
    /** The plugin was stopped: what it asked for is asked no more, and its next start needs a press again. */
    stop (pid) {
      for (const s of live) if (s.pid === pid) live.delete(s)
      begun.delete(pid)
      if (sheet?.s.pid === pid) sheet.close()
    },
    /** Another bridge, or none: what the dialog on the screen would set was meant for the last one. */
    reset () { begun.clear(); sheet?.close() }
  }
}
