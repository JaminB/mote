// A plugin's network access: requests to the hosts its manifest declares, checked here before anything
// leaves the page, then sent through the bridge's /fetch route (no CORS; the bridge refuses private
// addresses as a second line) or, without a bridge, as a direct browser fetch that carries no cookies,
// no referrer and follows no redirects. Pure: the two senders are handed in.
import { hostAllowed } from './plugin-manifest.js'
import { PluginError } from './plugin-rpc.js'

export const NET_LIMITS = {
  url: 4096,
  body: 256 * 1024, // request body
  response: 2 * 1024 * 1024, // default response cap
  responseMax: 8 * 1024 * 1024,
  timeout: 15000,
  timeoutMax: 30000,
  perMinute: 60,
  // per plugin: the bridge's limits (8 fetches, 8 name lookups) are shared by every plugin and the page
  concurrent: 2
}
// The request headers a plugin may set (the bridge forwards the same list and drops the rest).
export const HEADERS = ['accept', 'accept-language', 'content-type', 'range', 'if-none-match', 'if-modified-since', 'x-requested-with', 'user-agent']
const METHODS = ['GET', 'HEAD', 'POST']
const AS = ['text', 'json', 'bytes']

const bad = msg => new PluginError('bad-args', msg)
const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v)

/**
 * Check a plugin's request against its declared hosts. -> a normalised request, or throws a PluginError.
 * Only https on the default port, to a declared host name: an IP address, localhost or any other name
 * cannot be declared (plugin-manifest.js hostProblem), so it can never match here.
 */
export function checkRequest (req, hosts) {
  if (!isObj(req)) throw bad('fetch needs { url }')
  if (typeof req.url !== 'string' || req.url.length > NET_LIMITS.url) throw bad('fetch needs a url')
  let u
  try { u = new URL(req.url) } catch { throw bad('not a valid url: ' + req.url.slice(0, 100)) }
  if (u.protocol !== 'https:') throw new PluginError('host', 'only https addresses can be fetched')
  if (u.username || u.password) throw new PluginError('host', 'addresses with credentials are not allowed')
  if (u.port && u.port !== '443') throw new PluginError('host', 'only the default https port is allowed')
  if (!hostAllowed(u.hostname, hosts)) throw new PluginError('host', `${u.hostname} is not one of the plugin's declared hosts`)
  const method = String(req.method || 'GET').toUpperCase()
  if (!METHODS.includes(method)) throw bad('method must be GET, HEAD or POST')
  const headers = {}
  const dropped = []
  if (req.headers != null) {
    if (!isObj(req.headers)) throw bad('headers must be an object')
    for (const [k, v] of Object.entries(req.headers).slice(0, 32)) {
      const name = k.toLowerCase()
      if (HEADERS.includes(name) && typeof v === 'string' && v.length <= 1024 && !/[\r\n]/.test(v)) headers[name] = v
      else dropped.push(name)
    }
  }
  let body = null
  if (req.body != null) {
    if (method !== 'POST') throw bad('only POST has a body')
    if (typeof req.body !== 'string') throw bad('body must be text')
    if (req.body.length > NET_LIMITS.body) throw bad('body is larger than 256 KiB')
    body = req.body
  }
  const maxBytes = Math.min(NET_LIMITS.responseMax, Math.max(1, Number.isFinite(req.maxBytes) ? Math.floor(req.maxBytes) : NET_LIMITS.response))
  const timeoutMs = Math.min(NET_LIMITS.timeoutMax, Math.max(1000, Number.isFinite(req.timeoutMs) ? Math.floor(req.timeoutMs) : NET_LIMITS.timeout))
  const as = req.as == null ? 'text' : req.as
  if (!AS.includes(as)) throw bad('as must be text, json or bytes')
  return { url: u.href, method, headers, body, maxBytes, timeoutMs, as, dropped }
}

/** Calls per minute and at once, per plugin. */
export function createLimiter ({ perMinute = NET_LIMITS.perMinute, concurrent = NET_LIMITS.concurrent, now = Date.now } = {}) {
  const stamps = []
  let running = 0
  return {
    take () {
      const t = now()
      while (stamps.length && stamps[0] <= t - 60000) stamps.shift()
      if (stamps.length >= perMinute) throw new PluginError('limit', `more than ${perMinute} requests a minute`)
      if (running >= concurrent) throw new PluginError('limit', `more than ${concurrent} requests at once`)
      stamps.push(t)
      running++
      let done = false
      return () => { if (!done) { done = true; running-- } }
    }
  }
}

// Read at most max bytes of a body. -> { bytes, truncated }
export async function readCapped (body, max, onPart = () => {}) { // onPart: called for every part that arrives
  if (!body) return { bytes: new Uint8Array(), truncated: false }
  const reader = body.getReader()
  const chunks = []
  let n = 0
  let truncated = false
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    onPart()
    if (n + value.length > max) {
      chunks.push(value.subarray(0, max - n)); n = max; truncated = true
      reader.cancel().catch(() => {})
      break
    }
    chunks.push(value); n += value.length
  }
  const bytes = new Uint8Array(n)
  let at = 0
  for (const c of chunks) { bytes.set(c, at); at += c.length }
  return { bytes, truncated }
}

function shape (r, as) {
  const out = { status: r.status, url: r.url, type: r.type || '', truncated: r.truncated, dropped: r.dropped }
  if (as === 'bytes') out.body = r.bytes
  else {
    const text = new TextDecoder().decode(r.bytes)
    if (as === 'json') {
      try { out.body = JSON.parse(text) } catch { throw new PluginError('failed', 'the response is not JSON' + (r.truncated ? ' (it was cut off at the size limit)' : '')) }
    } else out.body = text
  }
  return out
}

export const RETRY_429 = [300, 1000, 3000] // ms between tries after a 429
// What a plugin is told when the bridge refuses: fixed sentences only. The bridge's own text is never
// passed on (it can name a resolved address or a redirect target the plugin must not learn).
export const BRIDGE_SILENT = 'the bridge did not answer' // it was closed, is starting again or cannot be reached
export const HELD_BACK = 'Mote is holding back requests right now' // the bridge holds them back, or is away and did (gate.js)
export const REDIRECT_REFUSED = 'the site redirected outside the plugin\'s declared hosts'
const BRIDGE_ERRORS = {
  400: 'the bridge refused the request',
  403: 'that address is not allowed: not one of the plugin\'s declared hosts, not a public internet address, or a redirect left the declared hosts',
  413: 'the request is too large',
  429: 'the bridge is busy with other requests; try again shortly',
  502: 'the site could not be reached',
  504: 'the site did not answer in time'
}

// A signal that ends with either. `any` leaves nothing behind on `mine`, which lives as long as the page; browsers without it keep a listener per request.
function either (mine, outer) {
  if (AbortSignal.any) return AbortSignal.any(outer ? [mine, outer] : [mine])
  const ctl = new AbortController()
  for (const s of [mine, outer]) if (s?.aborted) ctl.abort(s.reason); else s?.addEventListener('abort', () => ctl.abort(s.reason), { once: true })
  return ctl.signal
}
/**
 * What this browser asks by itself for plugins (their requests, their pictures, repositories): never past a hold (gate.js).
 * known(): waits until the bridge has said whether it has one, if it can; may(): asked right before the request.
 * -> { send(url, init), end() }: end() ends all of it that is under way, also a body that is still being read.
 */
export function directSender ({ known = async () => {}, may, fetch }) {
  const heldBack = () => Object.assign(new Error(HELD_BACK), { held: true })
  let now = new AbortController()
  return {
    async send (url, init = {}) {
      await known()
      if (!may()) throw heldBack()
      const mine = now.signal
      return fetch(url, { ...init, signal: either(mine, init.signal) }).catch(e => { throw mine.aborted ? mine.reason : e })
    },
    end () { const was = now; now = new AbortController(); was.abort(heldBack()) }
  }
}

/**
 * The bridge's error text: its plugin routes answer JSON { "error": "..." }, its older routes and the
 * HTTP framework's own 413 plain text. -> the message, or ''.
 */
export function bridgeMessage (text) {
  const s = String(text ?? '').trim()
  try { const j = JSON.parse(s); if (j && typeof j.error === 'string') return j.error.slice(0, 300) } catch { /* plain text */ }
  return s.slice(0, 300)
}

/**
 * Send a checked request. senders.bridge(req) -> a Response from POST /fetch, or null when no bridge
 * with a fetch route is connected; senders.fetch(url, init) is the browser's fetch.
 * -> { status, url, type, truncated, dropped, body }
 */
export async function send (req, hosts, senders) {
  if (senders.bridge) {
    // hosts: the bridge checks the first request and every redirect hop against the declared hosts and
    // contacts nothing outside them (bridge/API.md); the final-address check below is the second line
    const body = { url: req.url, method: req.method, headers: req.headers, body: req.body ?? undefined, maxBytes: req.maxBytes, timeoutMs: req.timeoutMs, hosts: [...hosts].slice(0, 32) }
    // 429: every fetch slot or name lookup of the bridge is busy (shared by all plugins): wait and retry
    const sleep = senders.sleep || (ms => new Promise(resolve => setTimeout(resolve, ms)))
    // never asked directly instead: the user may have chosen that the bridge does the asking (its address, its VPN)
    const silent = () => { throw new PluginError('failed', BRIDGE_SILENT) }
    let res = await senders.bridge(body).catch(silent)
    for (const wait of RETRY_429) {
      if (res.status !== 429) break
      await res.text().catch(() => '')
      await sleep(wait)
      res = await senders.bridge(body).catch(silent)
    }
    if (res.status !== 200) {
      await res.text().catch(() => '')
      throw new PluginError(res.status === 403 ? 'host' : 'failed', BRIDGE_ERRORS[res.status] || 'the bridge answered ' + res.status)
    }
    const url = res.headers.get('x-mote-url') || req.url
    let final
    try { final = new URL(url) } catch { throw new PluginError('failed', 'the bridge reported a bad final address') }
    // the bridge follows redirects to public addresses; the plugin still only gets what its hosts serve
    if (final.protocol !== 'https:' || !hostAllowed(final.hostname, hosts)) throw new PluginError('host', REDIRECT_REFUSED)
    const { bytes, truncated } = await readCapped(res.body, req.maxBytes).catch(silent)
    const status = parseInt(res.headers.get('x-mote-status') || '0', 10)
    const dropped = [...req.dropped, ...String(res.headers.get('x-mote-dropped') || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean)]
    return shape({ status, url: final.href, type: res.headers.get('x-mote-content-type') || '', bytes, truncated: truncated || res.headers.get('x-mote-truncated') === '1', dropped }, req.as)
  }
  // a browser names itself: some ignore this header, others first ask the site whether it may be sent, and most sites say no
  const { 'user-agent': agent, ...headers } = req.headers
  const dropped = agent === undefined ? req.dropped : [...req.dropped, 'user-agent']
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), req.timeoutMs)
  try {
    let res
    try {
      res = await senders.fetch(req.url, {
        method: req.method,
        headers,
        body: req.body ?? undefined,
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        mode: 'cors',
        cache: 'no-store',
        // a browser does not reveal where a redirect points before following it: follow none
        redirect: 'error',
        signal: ctl.signal
      })
    } catch (err) {
      if (err?.held) throw new PluginError('failed', HELD_BACK)
      throw new PluginError('failed', err?.name === 'AbortError' ? 'the site did not answer in time' : 'the site could not be reached (without the bridge the site must allow cross-origin requests, and redirects are not followed)')
    }
    let final
    try { final = new URL(res.url || req.url) } catch { final = new URL(req.url) }
    if (!hostAllowed(final.hostname, hosts)) throw new PluginError('host', REDIRECT_REFUSED)
    const { bytes, truncated } = await readCapped(res.body, req.maxBytes).catch(err => { throw err?.held ? new PluginError('failed', HELD_BACK) : err })
    return shape({ status: res.status, url: final.href, type: res.headers.get('content-type') || '', bytes, truncated, dropped }, req.as)
  } finally { clearTimeout(timer) }
}
