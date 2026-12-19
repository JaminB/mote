// The interpreter for source definitions (source-def.js checks them, SOURCES.md documents them). It
// is trusted code running a stranger's data: every request goes through the plugin's own network path
// (the `fetch` handed in is plugin-api.js net.fetch: declared hosts, https, no credentials, rate and
// concurrency limits), every address it builds or reads from an answer is checked against the
// plugin's declared hosts before use, patterns run on the linear-time engine in source-regex.js, and
// reading one answer has a time budget. Rows come out as standard fields (source-fields.js), already
// in their normal form. Pure: network, clock and SHA-1 are handed in.
import { PluginError } from './plugin-rpc.js'
import { hostAllowed } from './plugin-manifest.js'
import { normalizeFields, normalHash, parseDateParts, parseDuration } from './source-fields.js'
import { compilePattern, matchAll, replaceAll, PatternError } from './source-regex.js'
import { parseDocument, selectAll, compileSelector, textOf, DomError } from './source-dom.js'
import { torrentInfo, sha1hex, TorrentError, TORRENT_LIMITS } from './source-torrent.js'

// scan: rows looked at when a query filters them with `keep` (at most `limit` are kept)
export const RUN_LIMITS = { ms: 1000, steps: 4_000_000, values: 10_000, text: 100_000, slot: 1000, state: 50, scan: 2000 }
const fail = msg => new PluginError('failed', msg)
const limit = msg => new PluginError('limit', msg)
const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v)
const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k)
const isScalar = v => typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean'
const empty = v => v == null || v === '' || (Array.isArray(v) && !v.length)
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']

/** Fill {slots} of a template. */
export function fill (t, vars) {
  return String(t).replace(/\{([a-z][A-Za-z0-9]*(?:\.[a-z][A-Za-z0-9]*)?)\}/g, (_, n) => {
    const v = vars[n]
    return v == null ? '' : Array.isArray(v) ? String(v[0] ?? '') : String(v)
  })
}

/**
 * The request a definition's template makes with these values. The host and the fixed part of the
 * path come from the definition and cannot be changed by a value: every path slot is percent-encoded
 * as one segment (so `/`, `?`, `#`, `@` and `:` in a value stay inside it), a value that is empty or
 * only dots is refused, and a whole-address slot must hold an https address on a declared host.
 * -> { url, method, headers, body, maxBytes, as }
 */
export function buildRequest (r, vars, hosts) {
  let url
  if (r.whole) {
    const v = vars[r.whole]
    let u = null
    try { u = new URL(String(Array.isArray(v) ? v[0] : v ?? '')) } catch { /* below */ }
    if (!u || u.protocol !== 'https:' || u.username || u.password || u.port) throw new PluginError('host', `{${r.whole}} is not an https address`)
    if (!hostAllowed(u.hostname, hosts)) throw new PluginError('host', `${u.hostname} is not one of the plugin's declared hosts`)
    url = u
  } else {
    const at = r.url.indexOf('/', 'https://'.length)
    const origin = at < 0 ? r.url : r.url.slice(0, at)
    const path = at < 0 ? '/' : r.url.slice(at)
    const filled = path.replace(/\{([a-z][A-Za-z0-9]*(?:\.[a-z][A-Za-z0-9]*)?)\}/g, (_, n) => {
      const raw = vars[n]
      const v = raw == null ? '' : String(Array.isArray(raw) ? raw[0] ?? '' : raw)
      if (!v) throw fail(`the address needs a value for {${n}}`)
      if (v.length > RUN_LIMITS.slot) throw fail(`the value for {${n}} is too long`)
      if (/^\.+$/.test(v)) throw fail(`the value for {${n}} cannot be "${v}"`)
      return encodeURIComponent(v)
    })
    url = new URL(origin + filled)
    // a template that is checked on load cannot leave its host, but say so if it ever does
    if (url.origin !== new URL(origin).origin) throw new PluginError('host', 'the address left its host')
  }
  for (const [k, t] of r.query) url.searchParams.append(k, fill(t, vars))
  if (!hostAllowed(url.hostname, hosts)) throw new PluginError('host', `${url.hostname} is not one of the plugin's declared hosts`)
  const headers = { ...r.headers }
  let body = null
  if (r.form) {
    const p = new URLSearchParams()
    for (const [k, t] of r.form) p.append(k, fill(t, vars))
    body = p.toString()
    headers['content-type'] = 'application/x-www-form-urlencoded'
  } else if (r.json) {
    const o = {}
    for (const [k, t] of r.json) o[k] = fill(t, vars)
    body = JSON.stringify(o)
    headers['content-type'] = 'application/json'
  }
  return { url: url.href, method: r.method, headers, body, maxBytes: r.maxBytes, as: 'text' }
}

/** A JSON path (source-def.js parsePath) over a value. -> every match, in order. */
export function walkPath (root, row, path, max = RUN_LIMITS.values) {
  let cur = [path.root ? root : row]
  for (const s of path.steps) {
    const next = []
    for (const x of cur) {
      if (s.all) {
        if (Array.isArray(x)) next.push(...x.slice(0, max))
        else if (isObj(x)) next.push(...Object.values(x).slice(0, max))
      } else if (s.index != null) {
        if (Array.isArray(x)) { const v = x[s.index < 0 ? x.length + s.index : s.index]; if (v !== undefined) next.push(v) }
      } else if (isObj(x) && hasOwn(x, s.key)) next.push(x[s.key])
      if (next.length >= max) break
    }
    cur = next.slice(0, max)
  }
  return cur
}

// ---- transforms ----
function parseNumber (s, { thousands = ',', decimal = '.' } = {}) {
  if (typeof s === 'number') return s
  let t = String(s)
  if (thousands) t = t.split(thousands).join('')
  if (decimal !== '.') t = t.split(decimal).join('.')
  const m = /-?\d+(?:\.\d+)?/.exec(t)
  return m ? Number(m[0]) : null
}
const UNITS = { b: 0, k: 1, m: 2, g: 3, t: 4, p: 5 }
export function parseSize (s, si = false) {
  if (typeof s === 'number') return Number.isFinite(s) && s >= 0 ? Math.round(s) : null
  const m = /(\d+(?:[.,]\d+)?)\s*([kmgtp]?)(i?)(b|bytes?|o)?\b/i.exec(String(s).replace(/(\d),(\d{3})\b/g, '$1$2'))
  if (!m || (!m[2] && !m[4] && /[a-z]/i.test(String(s).replace(m[0], '')))) return m && !m[2] && !m[4] ? Math.round(+m[1].replace(',', '.')) : null
  const base = si && !m[3] ? 1000 : 1024
  return Math.round(+m[1].replace(',', '.') * base ** UNITS[(m[2] || 'b').toLowerCase()])
}
function dateWith (s, fmt, now) {
  const str = String(s).trim()
  if (fmt === 'iso') { const p = parseDateParts(str); return p && /^\d{4}/.test(str) ? str.slice(0, 32) : null }
  if (fmt === 'rfc2822') { const t = Date.parse(str); return /[a-z]{3}/i.test(str) && Number.isFinite(t) ? new Date(t).toISOString() : null }
  if (fmt === 'epoch' || fmt === 'epoch-ms') {
    const n = typeof s === 'number' ? s : /^\d{1,14}$/.test(str) ? +str : NaN
    return Number.isFinite(n) ? new Date(fmt === 'epoch' ? n * 1000 : n).toISOString() : null
  }
  if (fmt === 'relative') {
    const t = str.toLowerCase()
    const day = 86400000
    if (t === 'today' || t === 'just now' || t === 'now') return new Date(now).toISOString()
    if (t === 'yesterday') return new Date(now - day).toISOString()
    const m = /^(\d+|an?|one)\s+(second|sec|minute|min|hour|hr|day|week|month|year)s?\s+ago$/.exec(t)
    if (!m) return null
    const n = /^\d+$/.test(m[1]) ? +m[1] : 1
    const unit = { second: 1000, sec: 1000, minute: 60000, min: 60000, hour: 3600000, hr: 3600000, day, week: 7 * day, month: 30 * day, year: 365 * day }[m[2]]
    return new Date(now - n * unit).toISOString()
  }
  // a pattern of tokens
  const groups = []
  const src = fmt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/YYYY|MMMM|MMM|MM|M|DD|D|HH|H|mm|ss/g, tok => {
    groups.push(tok)
    return { YYYY: '(\\d{4})', MMMM: '([A-Za-z]{3,9})', MMM: '([A-Za-z]{3,4})\\.?', MM: '(\\d{2})', M: '(\\d{1,2})', DD: '(\\d{2})', D: '(\\d{1,2})', HH: '(\\d{2})', H: '(\\d{1,2})', mm: '(\\d{2})', ss: '(\\d{2})' }[tok]
  })
  // built here from the fixed tokens and escaped literals only: no quantifier a definition wrote
  const m = new RegExp('^' + src + '$').exec(str.slice(0, 64))
  if (!m) return null
  const v = { y: null, mo: 1, d: 1, h: 0, mi: 0, s: 0 }
  groups.forEach((tok, k) => {
    const x = m[k + 1]
    if (tok === 'YYYY') v.y = +x
    else if (tok === 'MMMM' || tok === 'MMM') v.mo = MONTHS.indexOf(x.slice(0, 3).toLowerCase()) + 1
    else if (tok === 'MM' || tok === 'M') v.mo = +x
    else if (tok === 'DD' || tok === 'D') v.d = +x
    else if (tok === 'HH' || tok === 'H') v.h = +x
    else if (tok === 'mm') v.mi = +x
    else if (tok === 'ss') v.s = +x
  })
  if (!v.y || v.mo < 1 || v.mo > 12 || v.d < 1 || v.d > 31) return null
  const hasTime = groups.some(t => t === 'HH' || t === 'H')
  const iso = new Date(Date.UTC(v.y, v.mo - 1, v.d, v.h, v.mi, v.s)).toISOString()
  return hasTime ? iso.replace(/\.\d{3}Z$/, 'Z') : iso.slice(0, 10)
}
export function extractHash (s) {
  const t = String(s)
  const m = /xt=urn:btih:([0-9a-z]{32,40})/i.exec(t) || /(?:^|[^0-9a-z])([0-9a-f]{40})(?![0-9a-z])/i.exec(t)
  return m ? normalHash(m[1]) ?? null : null
}

export function testCondition (c, v, vars, rx) {
  let r
  const one = Array.isArray(v) ? v.find(x => !empty(x)) : v
  switch (c.op) {
    case 'present': r = !empty(v) === c.arg; break
    case 'equals': r = !empty(one) && String(one).toLowerCase() === String(c.arg).toLowerCase(); break
    case 'in': r = !empty(one) && c.arg.some(a => String(a).toLowerCase() === String(one).toLowerCase()); break
    case 'above': case 'below': {
      const n = typeof one === 'number' ? one : parseNumber(one ?? '')
      r = n != null && Number.isFinite(n) && (c.op === 'above' ? n > c.arg : n < c.arg)
      break
    }
    case 'contains': {
      const words = fill(c.arg, vars).toLowerCase().split(/\s+/).filter(Boolean)
      const hay = (Array.isArray(v) ? v.join(' ') : String(v ?? '')).toLowerCase()
      r = words.every(w => hay.includes(w))
      break
    }
    case 'matches': r = !empty(one) && !!rx(c.arg, c.flags || '').exec(String(one), 0, c.budget); break
  }
  return c.not ? !r : r
}

/**
 * A source run by Mote. deps: { fetch(req) -> { status, url, type, truncated, body } (net.fetch),
 * hosts, now?, clock? (ms, for budgets), sleep?(ms), sha1?(bytes) }.
 */
export function createSource (def, deps) {
  const now = deps.now || Date.now
  const clock = deps.clock || (() => globalThis.performance?.now?.() ?? Date.now())
  const sleep = deps.sleep || (ms => new Promise(resolve => setTimeout(resolve, ms)))
  const sha1 = deps.sha1 || sha1hex
  const hosts = deps.hosts
  const allowed = h => hostAllowed(h, hosts)
  const regexCache = new Map()
  const rx = (p, f) => {
    const k = f + '/' + p
    if (!regexCache.has(k)) regexCache.set(k, compilePattern(p, f))
    return regexCache.get(k)
  }
  const selCache = new Map()
  const sel = s => { if (!selCache.has(s)) selCache.set(s, compileSelector(s)); return selCache.get(s) }
  const state = new Map() // paging: query key -> { cursors / next addresses by page }
  let last = -Infinity
  let queue = Promise.resolve()

  // one request at a time per source, `delay` apart (what the site asked for, on top of the host's limits)
  async function get (req) {
    const run = queue.then(async () => {
      const wait = last + def.delay - now()
      // never longer than the delay itself: a wall clock stepping back must not stall the source
      if (def.delay && wait > 0) await sleep(Math.min(wait, def.delay))
      last = now()
      return deps.fetch(req)
    })
    queue = run.catch(() => {})
    return run
  }

  // read an answer as the request declared it; a wrong kind of answer is refused, never guessed at
  function read (res, r, check) {
    if (res.status !== 200) throw fail(`the site answered ${res.status}`)
    if (res.truncated) throw fail(`the answer is larger than ${Math.round(r.maxBytes / 1024)} KiB`)
    const body = typeof res.body === 'string' ? res.body : ''
    const ct = String(res.type || '').toLowerCase()
    if (r.response === 'json') {
      if (/text\/html/.test(ct)) throw fail('the site answered with a web page, not JSON')
      try { return JSON.parse(body) } catch { throw fail('the site\'s answer is not JSON') }
    }
    if (r.response === 'xml') {
      const head = body.replace(/^\uFEFF/, '').trimStart().slice(0, 200).toLowerCase()
      if (!head.startsWith('<') || /^<!doctype html|^<html/.test(head) || /json/.test(ct)) throw fail('the site\'s answer is not XML')
    }
    if (r.response === 'html' && /json/.test(ct)) throw fail('the site answered with JSON, not a web page')
    if (r.response === 'text') return body
    try { return parseDocument(body, r.response, check) } catch (e) { if (e instanceof DomError) throw fail(e.message); throw e }
  }

  // ---- values ----
  function evalValue (v, c) {
    c.check()
    let out
    if (v.path) {
      const hits = walkPath(c.root, c.row, v.path)
      if (v.path.steps.some(s => s.all)) out = hits.flat().filter(isScalar)
      else {
        const x = hits[0]
        out = Array.isArray(x) ? x.filter(isScalar) : isScalar(x) ? x : null
      }
    } else if (v.select != null || v.attr != null) {
      const node = c.row?.children ? c.row : c.root
      const nodes = v.select != null ? selectAll(node, sel(v.select), { max: v.all ? 100 : 1, check: c.check }) : [node]
      const vals = nodes.map(n => v.attr ? (hasOwn(n.attrs || {}, v.attr) ? String(n.attrs[v.attr]).slice(0, 4000) : null) : textOf(n, 20000).replace(/\s+/g, ' ').trim().slice(0, 4000)).filter(x => x != null && x !== '')
      out = v.all ? vals : vals[0] ?? null
    } else if (v.const !== undefined) out = v.const
    else if (v.var) out = c.vars[v.var] ?? null
    else if (v.field) out = c.fields[v.field] ?? null
    else if (v.first) {
      out = null
      for (const alt of v.first) { const x = evalValue(alt, c); if (!empty(x)) { out = x; break } }
    } else if (v.each) {
      const rows = rowsOf(v.each.rows, c, 1000)
      out = rows.map(r => {
        const o = {}
        for (const [k, sv] of Object.entries(v.each.fields)) o[k] = evalValue(sv, { ...c, row: r })
        return o
      })
    }
    for (const t of v.pipe) out = transform(t, out, c)
    if (v.if && !v.if.every(k => testCondition({ ...k, budget: c.budget }, k.field ? c.fields[k.field] : k.value ? evalValue(k.value, c) : out, c.vars, rx))) out = null
    return out
  }

  function rowsOf (spec, c, max) {
    if (spec.path) {
      const hits = walkPath(c.root, c.row ?? c.root, spec.path, max)
      return (hits.length === 1 && Array.isArray(hits[0]) && !spec.path.steps.some(s => s.all) ? hits[0] : hits).filter(x => isObj(x) || Array.isArray(x)).slice(0, max)
    }
    return selectAll(c.row?.children ? c.row : c.root, sel(spec.select), { max, check: c.check })
  }

  const each = (v, fn) => Array.isArray(v) ? v.map(x => x == null ? x : fn(x)).filter(x => x != null && x !== '') : v == null ? null : fn(v)
  function transform ({ t, a }, v, c) {
    c.check()
    const str = x => typeof x === 'string' ? x.slice(0, RUN_LIMITS.text) : String(x)
    const re = (p, f) => { try { return rx(p, f || '') } catch (e) { throw fail('pattern: ' + e.message) } }
    try {
      switch (t) {
        case 'trim': return each(v, x => str(x).trim())
        case 'collapse': return each(v, x => str(x).replace(/\s+/g, ' ').trim())
        case 'lower': return each(v, x => str(x).toLowerCase())
        case 'upper': return each(v, x => str(x).toUpperCase())
        case 'text': return each(v, x => textOf(parseDocument(str(x).slice(0, RUN_LIMITS.text), 'html', c.check), 20000).replace(/\s+/g, ' ').trim())
        case 'prefix': return each(v, x => a + str(x))
        case 'suffix': return each(v, x => str(x) + a)
        case 'remove': return each(v, x => [...str(x)].filter(ch => !a.includes(ch)).join(''))
        case 'replace': return Array.isArray(a)
          ? each(v, x => str(x).split(a[0]).join(a[1]))
          : each(v, x => replaceAll(re(a.pattern, a.flags), str(x), a.with ?? '', c.budget))
        case 'match': {
          const o = typeof a === 'string' ? { pattern: a } : a
          const r = re(o.pattern, o.flags)
          const g = o.group ?? (r.groups ? 1 : 0)
          if (o.all) return (Array.isArray(v) ? v : [v]).filter(x => x != null).flatMap(x => matchAll(r, str(x), 100, c.budget).map(m => m.groups[g])).filter(x => x != null && x !== '')
          return each(v, x => { const m = r.exec(str(x), 0, c.budget); return m ? m.groups[g] ?? null : null })
        }
        case 'split': return (Array.isArray(v) ? v : v == null ? [] : [v]).flatMap(x => str(x).split(a).map(s => s.trim()).filter(Boolean)).slice(0, 1000)
        case 'join': return Array.isArray(v) ? v.map(str).join(a) : v
        case 'pick': { if (!Array.isArray(v)) return a === 0 || a === -1 ? v : null; const x = v[a < 0 ? v.length + a : a]; return x === undefined ? null : x }
        case 'first': return Array.isArray(v) ? v[0] ?? null : v
        case 'last': return Array.isArray(v) ? v[v.length - 1] ?? null : v
        case 'limit': return Array.isArray(v) ? v.slice(0, a) : v
        case 'truncate': return each(v, x => str(x).slice(0, a))
        case 'unique': return Array.isArray(v) ? [...new Set(v.map(x => isScalar(x) ? x : JSON.stringify(x)))] : v
        case 'compact': return Array.isArray(v) ? v.filter(x => !empty(x)) : v
        case 'count': return Array.isArray(v) ? v.length : empty(v) ? 0 : 1
        case 'number': return each(v, x => parseNumber(x, a || undefined))
        case 'size': return each(v, x => parseSize(x, a === 'si'))
        case 'duration': return each(v, x => parseDuration(typeof x === 'number' ? x : str(x)) ?? null)
        case 'date': {
          const fmts = a == null ? ['iso', 'rfc2822', 'epoch'] : Array.isArray(a) ? a : [a]
          return each(v, x => { for (const f of fmts) { const d = dateWith(x, f, now()); if (d) return d } return null })
        }
        case 'url': return each(v, x => {
          try { const u = new URL(str(x).trim(), c.base); return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : null } catch { return null }
        })
        case 'infohash': return each(v, x => extractHash(x))
        case 'map': return each(v, x => { const k = String(x); return hasOwn(a, k) ? a[k] : hasOwn(a, k.toLowerCase()) ? a[k.toLowerCase()] : hasOwn(a, '*') ? a['*'] : x })
        case 'default': return empty(v) ? a : v
        case 'test': return testCondition({ ...a, budget: c.budget }, v, c.vars, rx)
        case 'filter': return (Array.isArray(v) ? v : v == null ? [] : [v]).filter(x => testCondition({ ...a, budget: c.budget }, x, c.vars, rx))
      }
    } catch (e) {
      if (e instanceof PatternError) throw limit('a pattern in the definition took too much work on this page')
      throw e
    }
    return v
  }

  // ---- reading one answer ----
  // reading one answer (parsing it and every value taken from it) has RUN_LIMITS.ms on the clock
  const deadline = () => {
    const until = clock() + RUN_LIMITS.ms
    return () => { if (clock() > until) throw limit('reading the site\'s answer took too long') }
  }
  const context = (doc, res, vars, check) => ({ root: doc, row: doc, base: res.url, vars, fields: {}, budget: { steps: RUN_LIMITS.steps }, check })
  function extractRows (q, doc, res, vars, check) {
    const c = context(doc, res, vars, check)
    const out = []
    for (const r of rowsOf(q.rows, c, q.keep.length ? RUN_LIMITS.scan : q.limit)) {
      if (out.length >= q.limit) break
      const rc = { ...c, row: r, fields: {} }
      for (const [name, v] of Object.entries(q.fields)) rc.fields[name] = evalValue(v, rc)
      if (!q.keep.every(k => testCondition({ ...k, budget: c.budget }, k.field ? rc.fields[k.field] : evalValue(k.value, rc), vars, rx))) continue
      const { fields, dropped } = normalizeFields(rc.fields, { allowed })
      if (!fields.title) continue
      out.push({ fields, dropped })
    }
    return { rows: out, c }
  }

  async function runQuery (q, input, key, searching = false) {
    const page = Math.max(1, Math.floor(input.page || 1))
    const p = q.paging
    if (p && page > p.max) return { items: [], more: false }
    if (!p && page > 1) return { items: [], more: false }
    const vars = { query: input.query ?? '', page: '', offset: '', cursor: '', kind: '', sort: '' }
    if (q.kinds) {
      const k = input.kind || q.kind
      if (k && !hasOwn(q.kinds, k)) return { items: [], more: false } // the site has nothing of that kind
      vars.kind = k ? q.kinds[k] : q.kinds['*'] ?? ''
    }
    if (q.sorts) vars.sort = input.sort && hasOwn(q.sorts, input.sort) ? q.sorts[input.sort] : q.sorts['*'] ?? ''
    const st = state.get(key) || { tokens: {} }
    if (p?.type === 'page') vars.page = String(p.start + page - 1)
    if (p?.type === 'offset') vars.offset = String((page - 1) * p.size)
    if (p?.type === 'cursor') vars.cursor = page === 1 ? '' : st.tokens[page] ?? null
    if ((p?.type === 'cursor' || p?.type === 'next') && page > 1 && st.tokens[page] == null) throw fail(`page ${page} can only be read after page ${page - 1}`)
    const vc = { root: null, row: null, base: null, vars, fields: {}, budget: { steps: RUN_LIMITS.steps }, check: () => {} }
    for (const [name, v] of Object.entries(q.vars)) {
      vars[name] = evalValue(v, vc)
      // the user's words, cleaned, came to nothing (only operators or brackets): there is nothing to ask
      // the site, and an empty group would be an error there
      if (searching && input.query && empty(vars[name]) && JSON.stringify(v).includes('"var":"query"')) return { items: [], more: false }
    }
    const r = def.requests[q.request]
    const req = p?.type === 'next' && page > 1 ? buildRequest({ ...r, whole: 'next', query: [] }, { next: st.tokens[page] }, hosts) : buildRequest(r, vars, hosts)
    const res = await get(req)
    const check = deadline()
    const doc = read(res, r, check)
    const { rows, c } = extractRows(q, doc, res, vars, check)
    // is there more?
    let more = false
    if (p) {
      const size = p.size || q.limit
      if (p.type === 'cursor' || p.type === 'next') {
        let tok = evalValue(p.from, { ...c, row: c.root })
        tok = Array.isArray(tok) ? tok[0] : tok
        if (!empty(tok) && p.type === 'next') {
          // a next-page address from the answer: absolute, https, on a declared host, or no more pages
          try { const u = new URL(String(tok), res.url); tok = u.protocol === 'https:' && !u.username && !u.password && !u.port && allowed(u.hostname) ? u.href : null } catch { tok = null }
        }
        if (!empty(tok) && page < p.max) { st.tokens[page + 1] = String(tok).slice(0, 4096); more = true }
      } else if (p.total) {
        const total = Number(transform({ t: 'number', a: null }, (x => Array.isArray(x) ? x[0] : x)(evalValue(p.total, { ...c, row: c.root })), c))
        more = Number.isFinite(total) && total > page * size && page < p.max
      } else more = rows.length >= size && page < p.max
    }
    state.delete(key)
    state.set(key, st)
    if (state.size > RUN_LIMITS.state) state.delete(state.keys().next().value)
    let items = rows.map(x => x.fields)
    const fan = def.detail[0]?.listing || 0
    if (fan) {
      const out = []
      for (const [n, row] of items.entries()) out.push(n < fan ? await detail(row).catch(() => row) : row)
      items = out
    }
    return { items, more, dropped: rows.map(x => x.dropped) }
  }

  /** The rest of one result: the detail steps that still have something to add, then its .torrent. */
  async function detail (row) {
    let fields = { ...row }
    for (const step of def.detail) {
      if (step.when && !empty(fields[step.when])) continue
      const vars = {}
      for (const [k, v] of Object.entries(fields)) vars['row.' + k] = Array.isArray(v) ? (isScalar(v[0]) ? v[0] : null) : isScalar(v) ? v : null
      const r = def.requests[step.request]
      let req
      try { req = buildRequest(r, vars, hosts) } catch (e) { if (e.code === 'host') throw e; continue }
      const res = await get(req)
      const check = deadline()
      const doc = read(res, r, check)
      const c = context(doc, res, vars, check)
      c.fields = { ...fields }
      if (step.rows) { const first = rowsOf(step.rows, c, 1)[0]; if (!first) continue; c.row = first }
      for (const [name, v] of Object.entries(step.fields)) c.fields[name] = evalValue(v, c)
      const { fields: got } = normalizeFields(c.fields, { allowed })
      fields = { ...fields, ...got }
    }
    if (!fields.infoHash && fields.torrent) {
      const res = await get({ url: fields.torrent, method: 'GET', headers: {}, body: null, maxBytes: TORRENT_LIMITS.bytes, as: 'bytes' })
      if (res.status !== 200) throw fail(`the .torrent file could not be fetched (the site answered ${res.status})`)
      if (res.truncated) throw fail('the .torrent file is larger than 2 MiB')
      try {
        const t = await torrentInfo(res.body, sha1)
        fields.infoHash = t.infoHash
        if (!fields.size && t.size) fields.size = t.size
        if (!fields.files && t.files.length) fields.files = t.files
      } catch (e) { throw fail(e instanceof TorrentError ? e.message : 'the .torrent file could not be read') }
    }
    return fields
  }

  return {
    def,
    /** input: { query, page, kind?, sort? } -> { items: [standard fields], more } */
    async search (input) {
      if (!def.search) throw fail(`${def.name} has no search`)
      const query = String(input?.query ?? '').slice(0, 200)
      return runQuery(def.search, { ...input, query }, JSON.stringify(['s', query, input?.kind || '', input?.sort || '']), true)
    },
    /** A browse list by its id. */
    async list (id, input = {}) {
      const q = def.lists[id]
      if (!q) throw fail(`${def.name} has no list "${String(id).slice(0, 40)}"`)
      return runQuery(q, { ...input, query: '' }, JSON.stringify(['l', id, input.kind || '', input.sort || '']))
    },
    detail
  }
}
