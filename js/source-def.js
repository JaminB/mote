// Source definitions: JSON that describes a site completely (its requests, how rows and fields are
// read from the answers, how a row is followed to its detail), interpreted by Mote itself
// (source-run.js). A definition is data, never code: there is no expression language and no way to
// name a function, only the fixed parts checked here. SOURCES.md documents every key. Pure;
// validateDefinition() returns plain-language errors and never throws.
import { FIELDS, FIELD_NAMES, KINDS, normalizeFields } from './source-fields.js'
import { compilePattern, PatternError } from './source-regex.js'
import { compileSelector } from './source-dom.js'
import { hostAllowed, hostProblem } from './plugin-manifest.js'

export const SOURCE_FORMAT = 1
export const SOURCE_LIMITS = {
  bytes: 64 * 1024, // the definition file
  items: 50, // titles written into one list
  about: 200, // the line under a list's heading
  show: [4, 50], // titles of a list shown on one day
  reuse: [60, 86400], // seconds one answer of a list serves
  requests: 8,
  lists: 8,
  fields: 32,
  vars: 16,
  query: 32, // query parameters of one request
  pipe: 16, // transforms in one pipeline
  depth: 16, // values inside values (first, each, conditions)
  first: 6, // alternatives in `first`
  keep: 8, // conditions
  rows: 100, // rows read from one answer
  pages: 20, // the most pages any query may ask for
  fanout: 10, // detail requests made for one listing, when a definition asks for that
  detailSteps: 2,
  delay: 60000, // ms between requests a site may ask for
  template: 1000,
  text: 500, // literal text in a transform
  map: 100, // entries of a map
  path: 16, // steps of a JSON path
  stars: 2 // [*] in one path
}
export const RESPONSES = ['json', 'html', 'xml', 'text']
export const BUILTIN_VARS = ['query', 'page', 'offset', 'cursor', 'kind', 'sort', 'year', 'res']
export const HEADERS = ['accept', 'accept-language']
export const PAGING = ['page', 'offset', 'cursor', 'next']
// transforms that take no argument, and those that take one (with the argument's check)
export const TRANSFORMS_BARE = ['trim', 'collapse', 'lower', 'upper', 'text', 'first', 'last', 'unique', 'compact', 'count', 'number', 'size', 'date', 'duration', 'url', 'infohash']
export const TRANSFORMS_ARG = ['prefix', 'suffix', 'replace', 'remove', 'match', 'split', 'pick', 'join', 'limit', 'truncate', 'number', 'size', 'date', 'map', 'default', 'test', 'filter']
export const CONDITION_OPS = ['present', 'equals', 'matches', 'above', 'below', 'contains', 'in']
export const DATE_FORMATS = ['iso', 'rfc2822', 'epoch', 'epoch-ms', 'relative']
const DATE_TOKENS = /YYYY|MMMM|MMM|MM|M|DD|D|HH|H|mm|ss/g
const VALUE_KEYS = ['path', 'select', 'attr', 'all', 'const', 'var', 'field', 'first', 'each', 'pipe', 'if']
const EACH_FIELDS = { cast: ['name', 'role'], files: ['path', 'size'] }
// names from the definition are looked up as own names only ("toString" is not a field or a request), and
// shown in messages without coercion (an object whose toString is null would throw)
const isField = n => typeof n === 'string' && Object.hasOwn(FIELDS, n)
const show = v => { if (typeof v === 'string') return v.slice(0, 60); try { return String(JSON.stringify(v)).slice(0, 60) } catch { return typeof v } }
const ID = /^[a-z][a-z0-9-]{0,31}$/
const VAR = /^[a-z][A-Za-z0-9]{0,31}$/
const ATTR = /^[A-Za-z_:][\w:.-]{0,63}$/
const CONTROL = /[\p{Cc}\p{Cf}\p{Co}\u2028\u2029]/u
const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v)
const scalar = v => typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))

/**
 * A JSON path: `a.b[0].c`, `items[*].title`, `["odd key"]`, `[-1]` (from the end); `$` at the start
 * means the answer's root rather than the current row. -> { root, steps: [{ key } | { index } | { all }] }
 */
export function parsePath (p) {
  if (typeof p !== 'string' || !p.trim() || p.length > 300) throw new Error('a path must be some text')
  let i = 0
  let root = false
  if (p[0] === '$') { root = true; i = 1; if (p[i] === '.') i++ }
  const steps = []
  while (i < p.length) {
    if (p[i] === '[') {
      const m = /^\[(\*|-?\d{1,6}|"((?:[^"\\]|\\.){1,200})")\]/.exec(p.slice(i))
      if (!m) throw new Error(`"${p}" has a bad [ ] step (use [n], [*] or ["key"])`)
      if (m[1] === '*') steps.push({ all: true })
      else if (m[2] != null) steps.push({ key: m[2].replace(/\\(.)/g, '$1') })
      else steps.push({ index: +m[1] })
      i += m[0].length
    } else {
      const m = /^[A-Za-z_@$][\w@$-]{0,99}/.exec(p.slice(i))
      if (!m) throw new Error(`"${p}" is not a path (names are letters, digits, _ - @ $; other keys go in ["..."])`)
      steps.push({ key: m[0] })
      i += m[0].length
    }
    if (i < p.length) {
      if (p[i] === '.') { i++; if (i >= p.length || p[i] === '.' || p[i] === '[') throw new Error(`"${p}" has an empty step`) } else if (p[i] !== '[') throw new Error(`"${p}" is not a path`)
    }
  }
  if (!root && !steps.length) throw new Error('a path must have at least one step')
  if (steps.length > SOURCE_LIMITS.path) throw new Error(`"${p}" has more than ${SOURCE_LIMITS.path} steps`)
  if (steps.filter(s => s.all).length > SOURCE_LIMITS.stars) throw new Error(`"${p}" has more than ${SOURCE_LIMITS.stars} [*] steps`)
  return { root, steps }
}

/** {name} slots of a template. -> [names]; throws on a brace that is not a slot. */
export function templateSlots (t) {
  const names = []
  const rest = String(t).replace(/\{([a-z][A-Za-z0-9]{0,31}(?:\.[a-z][A-Za-z0-9]{0,31})?)\}/g, (_, n) => { names.push(n); return '' })
  if (/[{}]/.test(rest)) throw new Error('a { or } that is not a {slot}')
  return names
}

/** A date format: one of DATE_FORMATS, or a pattern of YYYY MM M DD D MMM MMMM HH H mm ss and literal characters. */
export function dateFormatOk (f) {
  if (DATE_FORMATS.includes(f)) return true
  if (typeof f !== 'string' || !f || f.length > 40) return false
  const rest = f.replace(DATE_TOKENS, '')
  return /YYYY/.test(f) && !/[A-Za-z]/.test(rest)
}

/**
 * json: a parsed definition. opts.hosts: the plugin's declared hosts (every request must go to one).
 * -> { def: a normalised copy or null, errors: [plain sentences] }
 */
export function validateDefinition (json, { hosts = null, trackers = false } = {}) {
  const errors = []
  const err = (where, msg) => { if (errors.length < 50) errors.push(where ? `${where}: ${msg}` : msg) }
  if (!isObj(json)) return { def: null, errors: ['a source definition must be a JSON object'] }
  const TOP = ['mote-source', 'id', 'name', 'description', 'language', 'kinds', 'delay', 'requests', 'search', 'lists', 'detail']
  for (const k of Object.keys(json)) if (!TOP.includes(k)) err('', `unknown key "${k}"`)
  if (json['mote-source'] !== SOURCE_FORMAT) err('', `"mote-source" must be ${SOURCE_FORMAT} (the version of this format)`)
  if (typeof json.id !== 'string' || !ID.test(json.id)) err('', '"id" must be a short lowercase name such as "archive"')
  const text = (v, k, max, optional) => {
    if (v == null && optional) return
    if (typeof v !== 'string' || !v.trim()) return err('', `"${k}" must be some text`)
    if (v.length > max) err('', `"${k}" is longer than ${max} characters`)
    if (CONTROL.test(v)) err('', `"${k}" contains control, direction or invisible characters`)
  }
  text(json.name, 'name', 40)
  text(json.description, 'description', 300)
  if (json.language != null && (typeof json.language !== 'string' || !/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/.test(json.language))) err('', '"language" must be a language code such as "en"')
  if (!Array.isArray(json.kinds) || !json.kinds.length || json.kinds.some(k => !KINDS.includes(k))) err('', `"kinds" must list some of: ${KINDS.join(', ')}`)
  if (json.delay != null && (!Number.isInteger(json.delay) || json.delay < 0 || json.delay > SOURCE_LIMITS.delay)) err('', `"delay" must be milliseconds between 0 and ${SOURCE_LIMITS.delay}`)

  // requests
  const requests = {}
  // a definition that only writes its titles out asks no site
  const written = json.search == null && json.detail == null && isObj(json.lists) && Object.keys(json.lists).length > 0 && Object.values(json.lists).every(q => q?.items != null)
  if (json.requests == null && written) { /* none needed */ } else if (!isObj(json.requests) || !Object.keys(json.requests).length) err('', '"requests" must name at least one request')
  else {
    if (Object.keys(json.requests).length > SOURCE_LIMITS.requests) err('requests', `more than ${SOURCE_LIMITS.requests} requests`)
    for (const [name, r] of Object.entries(json.requests).slice(0, SOURCE_LIMITS.requests)) {
      if (!ID.test(name)) err('requests', `"${name}" is not a short lowercase name`)
      const nr = request(r, `requests.${name}`, err, hosts)
      if (nr) requests[name] = nr
    }
  }

  const ctxBase = { requests, err }
  const def = {
    format: SOURCE_FORMAT,
    id: json.id,
    name: typeof json.name === 'string' ? json.name.trim() : '',
    description: typeof json.description === 'string' ? json.description.trim() : '',
    language: json.language || null,
    kinds: Array.isArray(json.kinds) ? [...new Set(json.kinds)] : [],
    delay: json.delay || 0,
    requests,
    search: null,
    lists: {},
    detail: []
  }
  if (json.search != null) def.search = query(json.search, 'search', ctxBase, false)
  if (json.lists != null) {
    if (!isObj(json.lists)) err('', '"lists" must be an object of named lists')
    else {
      if (Object.keys(json.lists).length > SOURCE_LIMITS.lists) err('lists', `more than ${SOURCE_LIMITS.lists} lists`)
      for (const [name, q] of Object.entries(json.lists).slice(0, SOURCE_LIMITS.lists)) {
        if (!ID.test(name)) err('lists', `"${name}" is not a short lowercase name`)
        const nq = isObj(q) && q.items != null ? writtenList(q, `lists.${name}`, err, hosts) : query(q, `lists.${name}`, ctxBase, true)
        if (nq) def.lists[name] = nq
      }
    }
  }
  if (!def.search && !Object.keys(def.lists).length) err('', 'a definition needs "search" or at least one list in "lists"')
  if (json.detail != null) {
    const steps = Array.isArray(json.detail) ? json.detail : [json.detail]
    if (!steps.length || steps.length > SOURCE_LIMITS.detailSteps) err('detail', `must be one or ${SOURCE_LIMITS.detailSteps} steps`)
    const known = new Set([...allFields(def)])
    steps.slice(0, SOURCE_LIMITS.detailSteps).forEach((s, k) => {
      const where = steps.length > 1 ? `detail[${k}]` : 'detail'
      const st = detailStep(s, where, ctxBase, known, k === 0)
      if (st) { def.detail.push(st); for (const f of Object.keys(st.fields)) known.add(f) }
    })
  }
  // a source's own trackers are kept only with the `trackers` permission, on the declared hosts
  // (plugin-page.js reduceMagnet decides each one); a definition that names them without that is refused
  const named = [...allFields(def), ...def.detail.flatMap(s => Object.keys(s.fields || {}))]
  if (named.includes('trackers') && !(trackers && hosts?.length)) err('', 'the field "trackers" needs the plugin to ask for the "trackers" permission and declare its hosts')
  return errors.length ? { def: null, errors } : { def, errors }
}

function allFields (def) {
  const out = new Set()
  for (const q of [def.search, ...Object.values(def.lists)]) for (const f of Object.keys(q?.fields || {})) out.add(f)
  return out
}

function request (r, where, err, hosts) {
  if (!isObj(r)) { err(where, 'must be an object'); return null }
  for (const k of Object.keys(r)) if (!['url', 'method', 'query', 'form', 'json', 'headers', 'response', 'maxBytes'].includes(k)) err(where, `unknown key "${k}"`)
  const out = { url: null, whole: null, method: 'GET', query: [], form: null, json: null, headers: {}, response: null, maxBytes: null, slots: [] }
  // the address: a fixed https host and path with {slots} in the path only, or one whole {slot}
  // holding an address read from an answer (checked against the declared hosts when it is used)
  if (typeof r.url !== 'string' || r.url.length > SOURCE_LIMITS.template) err(where, '"url" must be an address template')
  // the address parser turns \ into / and %2e%2e into ..: a fixed path must say plainly what it is
  else if (r.url.includes('\\')) err(where, '"url" must not contain a backslash')
  else if (/%(2e|2f|5c)/i.test(r.url)) err(where, '"url" must not hold an escaped . / or \\ (write the path as it is)')
  else {
    const whole = /^\{(row\.[a-z][A-Za-z0-9]{0,31})\}$/.exec(r.url)
    if (whole) { out.whole = whole[1]; out.slots.push(whole[1]) } else {
      const m = /^https:\/\/([a-z0-9.-]+)(\/[^?#\s]*)?$/.exec(r.url)
      if (!m) err(where, '"url" must be https://<host>/<path>, with no ?query or #fragment (query parameters go in "query"), or one whole {row.<field>} slot')
      else {
        const host = m[1]
        const why = hostProblem(host)
        if (why) err(where, `the host "${host}" ${why}`)
        else if (hosts && !hostAllowed(host, hosts)) err(where, `"${host}" is not one of the plugin's declared hosts`)
        try {
          const slots = templateSlots(m[2] || '')
          if ((m[2] || '').split('/').some(seg => /^\.+$/.test(seg))) err(where, '"url" must not have . or .. path segments')
          out.slots.push(...slots)
        } catch (e) { err(where, '"url": ' + e.message) }
        out.url = r.url
      }
    }
  }
  if (r.method != null && r.method !== 'GET' && r.method !== 'POST') err(where, '"method" must be GET or POST')
  out.method = r.method || 'GET'
  const tmpl = (v, w) => {
    if (typeof v === 'number' || typeof v === 'boolean') return String(v)
    if (typeof v !== 'string' || v.length > SOURCE_LIMITS.template) { err(where, `${w} must be text (a template) or a number`); return '' }
    try { out.slots.push(...templateSlots(v)) } catch (e) { err(where, `${w}: ${e.message}`) }
    return v
  }
  const params = (o, name) => {
    if (!isObj(o)) { err(where, `"${name}" must be an object of parameters`); return [] }
    const list = []
    if (Object.keys(o).length > SOURCE_LIMITS.query) err(where, `"${name}" has more than ${SOURCE_LIMITS.query} parameters`)
    for (const [k, v] of Object.entries(o).slice(0, SOURCE_LIMITS.query)) {
      if (!k || k.length > 100 || CONTROL.test(k)) { err(where, `"${name}" has a bad parameter name`); continue }
      for (const x of Array.isArray(v) ? v.slice(0, 32) : [v]) list.push([k, tmpl(x, `"${name}.${k}"`)])
    }
    return list
  }
  if (r.query != null) out.query = params(r.query, 'query')
  if (r.form != null || r.json != null) {
    if (out.method !== 'POST') err(where, 'only a POST request has a "form" or "json" body')
    if (r.form != null && r.json != null) err(where, 'a request has a "form" or a "json" body, not both')
    if (r.form != null) out.form = params(r.form, 'form')
    if (r.json != null) out.json = params(r.json, 'json')
  }
  if (r.headers != null) {
    if (!isObj(r.headers)) err(where, '"headers" must be an object')
    else {
      for (const [k, v] of Object.entries(r.headers)) {
        const n = k.toLowerCase()
        if (!HEADERS.includes(n)) { err(where, `header "${k}" is not allowed (allowed: ${HEADERS.join(', ')})`); continue }
        if (typeof v !== 'string' || v.length > 200 || /[\r\n]/.test(v)) { err(where, `header "${k}" must be a short line of text`); continue }
        out.headers[n] = v
      }
    }
  }
  if (!RESPONSES.includes(r.response)) err(where, `"response" must be one of: ${RESPONSES.join(', ')}`)
  out.response = RESPONSES.includes(r.response) ? r.response : null
  if (r.maxBytes != null && (!Number.isInteger(r.maxBytes) || r.maxBytes < 1024 || r.maxBytes > 8 * 1024 * 1024)) err(where, '"maxBytes" must be between 1024 and 8 MiB')
  out.maxBytes = r.maxBytes || 2 * 1024 * 1024
  if ((out.response === 'html' || out.response === 'xml') && out.maxBytes > 2 * 1024 * 1024) err(where, 'an html or xml answer is read up to 2 MiB')
  return out
}

// A list whose titles stand in the definition: no request is made for it.
function writtenList (q, where, err, hosts) {
  for (const k of Object.keys(q)) if (!['label', 'kind', 'about', 'show', 'items'].includes(k)) err(where, `unknown key "${k}" (a list with "items" has only "label", "kind", "about", "show" and "items")`)
  const out = { items: [], fields: {}, ...listHead(q, where, err) }
  if (!Array.isArray(q.items) || !q.items.length || q.items.length > SOURCE_LIMITS.items) { err(where, `"items" must be 1 to ${SOURCE_LIMITS.items} titles`); return out }
  q.items.forEach((x, n) => {
    const w = `${where}.items[${n}]`
    if (!isObj(x)) return err(w, 'must be an object of standard fields')
    for (const k of Object.keys(x)) if (!FIELD_NAMES.includes(k)) err(w, `"${k}" is not a standard field`)
    const { fields } = normalizeFields({ ...(out.kind ? { kind: out.kind } : {}), ...x }, { allowed: h => !hosts || hostAllowed(h, hosts) })
    for (const k of Object.keys(x)) if (FIELD_NAMES.includes(k) && fields[k] === undefined && k !== 'magnet') err(w, `"${k}" is not a valid value`)
    if (!fields.title || !fields.infoHash) err(w, 'needs a "title" and an "infoHash"')
    for (const k of Object.keys(fields)) out.fields[k] = true
    out.items.push(fields)
  })
  return out
}
function listHead (q, where, err) {
  if (typeof q.label !== 'string' || !q.label.trim() || q.label.length > 32 || CONTROL.test(q.label)) err(where, '"label" must be a short name for the list')
  if (q.kind != null && !KINDS.includes(q.kind)) err(where, `"kind" must be one of: ${KINDS.join(', ')}`)
  const about = typeof q.about === 'string' && q.about.trim() && q.about.length <= SOURCE_LIMITS.about && !CONTROL.test(q.about) ? q.about.trim() : null
  if (q.about != null && !about) err(where, `"about" must be a line of at most ${SOURCE_LIMITS.about} characters`)
  const [least, most] = SOURCE_LIMITS.show
  if (q.show != null && (!Number.isInteger(q.show) || q.show < least || q.show > most)) err(where, `"show" (how many titles are shown on one day) must be ${least} to ${most}`)
  return { label: typeof q.label === 'string' ? q.label.trim() : '', kind: q.kind || null, about, show: q.show ?? null }
}

function query (q, where, ctx, isList) {
  const { requests, err } = ctx
  if (!isObj(q)) { err(where, 'must be an object'); return null }
  const KEYS = ['request', 'vars', 'kinds', 'sorts', 'paging', 'rows', 'fields', 'keep', 'limit', ...(isList ? ['label', 'kind', 'about', 'show', 'reuse', 'onPress', 'bridge'] : [])]
  for (const k of Object.keys(q)) if (!KEYS.includes(k)) err(where, `unknown key "${k}"`)
  const req = typeof q.request === 'string' && Object.hasOwn(requests, q.request) ? requests[q.request] : null
  if (typeof q.request !== 'string' || !req) { err(where, '"request" must name one of "requests"'); return null }
  const out = { request: q.request, vars: {}, kinds: null, sorts: null, paging: null, rows: null, fields: {}, keep: [], limit: 50 }
  if (isList) {
    const [min, max] = SOURCE_LIMITS.reuse
    if (q.reuse != null && (!Number.isInteger(q.reuse) || q.reuse < min || q.reuse > max)) err(where, `"reuse" (how long one answer serves) must be ${min} to ${max} seconds`)
    if (q.reuse != null && q.paging != null) err(where, 'a list with "reuse" has one page: leave out "paging"')
    if (q.show != null && (q.reuse == null || q.onPress === true)) err(where, '"show" needs "items", or "reuse" without "onPress"')
    for (const k of ['onPress', 'bridge']) if (q[k] != null && typeof q[k] !== 'boolean') err(where, `"${k}" must be true or false`)
    if (q.onPress === true && q.reuse == null) err(where, '"onPress" needs "reuse"')
    Object.assign(out, listHead(q, where, err), { reuse: q.reuse ?? null, onPress: q.onPress === true, bridge: q.bridge === true })
  }
  const varNames = new Set(BUILTIN_VARS)
  if (q.vars != null) {
    if (!isObj(q.vars)) err(where, '"vars" must be an object')
    else {
      if (Object.keys(q.vars).length > SOURCE_LIMITS.vars) err(where, `more than ${SOURCE_LIMITS.vars} vars`)
      for (const [name, v] of Object.entries(q.vars).slice(0, SOURCE_LIMITS.vars)) {
        if (!VAR.test(name) || BUILTIN_VARS.includes(name)) { err(where, `var "${name}" must be a simple name that is not one of ${BUILTIN_VARS.join(', ')}`); continue }
        const val = value(v, `${where}.vars.${name}`, { ...ctx, response: null, vars: varNames, fieldsSoFar: new Set(), varsOnly: true })
        if (val) { out.vars[name] = val; varNames.add(name) }
      }
    }
  }
  const strMap = (m, name) => {
    if (m == null) return null
    if (!isObj(m)) { err(where, `"${name}" must be an object`); return null }
    for (const [k, v] of Object.entries(m)) {
      if (name === 'kinds' && k !== '*' && !KINDS.includes(k)) err(where, `"kinds" key "${k}" is not one of: ${KINDS.join(', ')}, *`)
      if (name === 'sorts' && k !== '*' && !ID.test(k)) err(where, `"sorts" key "${k}" must be a short lowercase name`)
      if (typeof v !== 'string' || v.length > 200) err(where, `"${name}.${k}" must be text`)
    }
    return { ...m }
  }
  out.kinds = strMap(q.kinds, 'kinds')
  out.sorts = strMap(q.sorts, 'sorts')
  for (const slot of req.slots) {
    if (slot.startsWith('row.')) err(where, `{${slot}} is only available in "detail"`)
    else if (!varNames.has(slot)) err(where, `request "${q.request}" uses {${slot}}, which is neither a built-in (${BUILTIN_VARS.join(', ')}) nor one of this query's "vars"`)
  }
  const vctx = { ...ctx, response: req.response, vars: varNames, fieldsSoFar: new Set() }
  // paging
  if (q.paging != null) {
    const p = q.paging
    const pw = where + '.paging'
    if (!isObj(p)) err(pw, 'must be an object')
    else {
      for (const k of Object.keys(p)) if (!['type', 'start', 'size', 'from', 'total', 'max'].includes(k)) err(pw, `unknown key "${k}"`)
      if (!PAGING.includes(p.type)) err(pw, `"type" must be one of: ${PAGING.join(', ')}`)
      if (p.start != null && (!Number.isInteger(p.start) || p.start < 0 || p.start > 1)) err(pw, '"start" must be 0 or 1')
      if (p.size != null && (!Number.isInteger(p.size) || p.size < 1 || p.size > 1000)) err(pw, '"size" must be the number of rows per page')
      if (p.type === 'offset' && p.size == null) err(pw, 'offset paging needs "size"')
      if (p.max != null && (!Number.isInteger(p.max) || p.max < 1 || p.max > SOURCE_LIMITS.pages)) err(pw, `"max" must be between 1 and ${SOURCE_LIMITS.pages} pages`)
      const needFrom = p.type === 'cursor' || p.type === 'next'
      if (needFrom && p.from == null) err(pw, `${p.type} paging needs "from" (where the answer gives the ${p.type === 'cursor' ? 'cursor' : 'next page\'s address'})`)
      if (!needFrom && p.from != null) err(pw, '"from" is only for cursor and next paging')
      out.paging = {
        type: p.type,
        start: p.start ?? 1,
        size: p.size ?? null,
        max: p.max ?? 5,
        from: p.from != null ? value(p.from, pw + '.from', { ...vctx, rootOnly: true }) : null,
        total: p.total != null ? value(p.total, pw + '.total', { ...vctx, rootOnly: true }) : null
      }
      const usesVar = ['page', 'offset', 'cursor'].includes(p.type) ? p.type : null
      // the request must really change with the page: a slot of the paging var itself, or of a var that
      // (through other vars) is made from it; a var that is declared and never used does not count
      if (usesVar) {
        const refs = name => [...JSON.stringify(out.vars[name] ?? null).matchAll(/"var":"([^"]+)"/g)].map(m => m[1])
        const reaches = (name, seen = new Set()) => name === usesVar || (Object.hasOwn(out.vars, name) && !seen.has(name) && (seen.add(name), refs(name).some(r => reaches(r, seen))))
        if (!req.slots.some(s => reaches(s))) err(pw, `${p.type} paging needs the request to use {${usesVar}}`)
      }
    }
  }
  if (q.limit != null && (!Number.isInteger(q.limit) || q.limit < 1 || q.limit > SOURCE_LIMITS.rows)) err(where, `"limit" must be between 1 and ${SOURCE_LIMITS.rows}`)
  out.limit = q.limit || 50
  out.rows = rows(q.rows, where + '.rows', req.response, err)
  out.fields = fields(q.fields, where + '.fields', vctx)
  if (out.fields && !out.fields.title) err(where + '.fields', 'must have a "title"')
  out.keep = keep(q.keep, where + '.keep', { ...vctx, fieldsSoFar: new Set(Object.keys(out.fields || {})) })
  return out
}

function detailStep (s, where, ctx, known, first) {
  const { requests, err } = ctx
  if (!isObj(s)) { err(where, 'must be an object'); return null }
  for (const k of Object.keys(s)) if (!['request', 'rows', 'fields', 'listing', 'when'].includes(k)) err(where, `unknown key "${k}"`)
  const req = typeof s.request === 'string' && Object.hasOwn(requests, s.request) ? requests[s.request] : null
  if (typeof s.request !== 'string' || !req) { err(where, '"request" must name one of "requests"'); return null }
  for (const slot of req.slots) {
    if (!slot.startsWith('row.')) err(where, `request "${s.request}" uses {${slot}}; in "detail" a request can use only {row.<field>}`)
    else if (!known.has(slot.slice(4))) err(where, `{${slot}} names a field no listing or earlier step extracts`)
  }
  if (s.listing != null && (!first || !Number.isInteger(s.listing) || s.listing < 0 || s.listing > SOURCE_LIMITS.fanout)) err(where, `"listing" (detail requests made for a whole listing) must be 0 to ${SOURCE_LIMITS.fanout}, on the first step only`)
  let when = null
  if (s.when != null) {
    if (typeof s.when !== 'string' || !isField(s.when)) err(where, '"when" must name a standard field: the step runs only while that field is still missing')
    else when = s.when
  }
  const vctx = { ...ctx, response: req.response, vars: new Set(), fieldsSoFar: new Set(known) }
  const out = { request: s.request, rows: s.rows != null ? rows(s.rows, where + '.rows', req.response, err) : null, fields: fields(s.fields, where + '.fields', vctx) || {}, listing: s.listing || 0, when }
  return out
}

function rows (r, where, response, err) {
  if (r == null) { err(where, 'is required: where the rows are in the answer'); return null }
  if (response === 'text') { err(where, 'a text answer has no rows; use json, html or xml'); return null }
  if (typeof r === 'string') r = response === 'json' ? { path: r } : { select: r }
  if (!isObj(r)) { err(where, 'must be a path or selector'); return null }
  for (const k of Object.keys(r)) if (!['path', 'select'].includes(k)) err(where, `unknown key "${k}"`)
  if (response === 'json') {
    if (r.path == null) { err(where, 'a json answer\'s rows are a "path"'); return null }
    try { return { path: parsePath(r.path), src: r.path } } catch (e) { err(where, e.message); return null }
  }
  if (r.select == null) { err(where, `an ${response} answer's rows are a "select" (CSS selector)`); return null }
  try { compileSelector(r.select) } catch (e) { err(where, e.message); return null }
  return { select: r.select }
}

function fields (f, where, ctx) {
  const { err } = ctx
  if (!isObj(f)) { err(where, 'must be an object of standard fields'); return null }
  const names = Object.keys(f)
  if (!names.length || names.length > SOURCE_LIMITS.fields) err(where, `must have 1 to ${SOURCE_LIMITS.fields} fields`)
  const out = {}
  const soFar = new Set(ctx.fieldsSoFar || [])
  for (const name of names.slice(0, SOURCE_LIMITS.fields)) {
    if (!isField(name)) { err(where, `"${name}" is not a standard field (SOURCES.md lists them)`); continue }
    const v = value(f[name], `${where}.${name}`, { ...ctx, fieldsSoFar: soFar, eachFor: name })
    if (v) out[name] = v
    soFar.add(name)
  }
  return out
}

function keep (list, where, ctx) {
  if (list == null) return []
  if (!Array.isArray(list)) { ctx.err(where, 'must be a list of conditions'); return [] }
  if (list.length > SOURCE_LIMITS.keep) ctx.err(where, `more than ${SOURCE_LIMITS.keep} conditions`)
  return list.slice(0, SOURCE_LIMITS.keep).map((c, k) => condition(c, `${where}[${k}]`, ctx, true)).filter(Boolean)
}

function condition (c, where, ctx, withSubject) {
  const { err } = ctx
  if (!isObj(c)) { err(where, 'a condition must be an object'); return null }
  // withSubject: true (a "field" or a "value" is required), 'optional' (none: the value itself), false
  const allowed = [...CONDITION_OPS, 'not', 'flags', ...(withSubject ? ['field', 'value'] : [])]
  for (const k of Object.keys(c)) if (!allowed.includes(k)) err(where, `unknown key "${k}"`)
  const ops = CONDITION_OPS.filter(o => c[o] !== undefined)
  if (ops.length !== 1) { err(where, `a condition has exactly one test: ${CONDITION_OPS.join(', ')}`); return null }
  const op = ops[0]
  const arg = c[op]
  const out = { op, arg, not: c.not === true }
  if (c.flags === 'i') out.flags = 'i' // kept: the runner compiles the pattern with it
  if (c.not != null && typeof c.not !== 'boolean') err(where, '"not" must be true or false')
  if (withSubject) {
    if (c.field != null && c.value != null) err(where, 'a condition tests a "field" (by name) or a "value", not both')
    else if (withSubject === true && c.field == null && c.value == null) err(where, 'a condition tests a "field" (by name) or a "value"')
    if (c.field != null) {
      if (!ctx.fieldsSoFar.has(c.field)) err(where, `"field" must name a field this query extracts ("${show(c.field)}" is not one)`)
      out.field = c.field
    } else if (c.value != null) out.value = value(c.value, where + '.value', ctx)
  }
  if (op === 'present' && typeof arg !== 'boolean') err(where, '"present" must be true or false')
  if ((op === 'above' || op === 'below') && !Number.isFinite(arg)) err(where, `"${op}" must be a number`)
  if (op === 'equals' && !scalar(arg)) err(where, '"equals" must be text, a number or true/false')
  if (op === 'in' && (!Array.isArray(arg) || !arg.length || arg.length > 50 || !arg.every(scalar))) err(where, '"in" must be a list of up to 50 values')
  if (op === 'contains') {
    if (typeof arg !== 'string' || arg.length > 200) err(where, '"contains" must be text (it may use {query})')
    else { try { for (const s of templateSlots(arg)) if (!ctx.vars?.has(s)) err(where, `"contains" uses {${s}}, which is not a var here`) } catch (e) { err(where, e.message) } }
  }
  if (op === 'matches') {
    if (c.flags != null && c.flags !== 'i') err(where, '"flags" can only be "i"')
    try { compilePattern(arg, c.flags || '') } catch (e) { err(where, e instanceof PatternError ? 'pattern: ' + e.message : 'a pattern must be text') }
  } else if (c.flags != null) err(where, '"flags" goes with "matches"')
  if (typeof arg === 'string' && arg.length > SOURCE_LIMITS.text) err(where, 'the text is too long')
  return out
}

function value (v, where, ctx) {
  const { err } = ctx
  // nesting is bounded, so validating (and later running) a value never recurses far
  ctx = { ...ctx, depth: (ctx.depth || 0) + 1 }
  if (ctx.depth > SOURCE_LIMITS.depth) { err(where, `values are nested more than ${SOURCE_LIMITS.depth} deep`); return null }
  if (typeof v === 'string') {
    if (ctx.varsOnly) { err(where, 'a var is { "var": … } or { "const": … } with an optional "pipe"'); return null }
    v = ctx.response === 'json' ? { path: v } : { select: v }
  }
  if (!isObj(v)) { err(where, 'must be a path, a selector or an object'); return null }
  for (const k of Object.keys(v)) if (!VALUE_KEYS.includes(k)) err(where, `unknown key "${k}"`)
  const sources = ['path', 'select', 'const', 'var', 'field', 'first', 'each'].filter(k => v[k] !== undefined)
  const out = {}
  if (sources.length > 1) { err(where, `takes one of path, select, const, var, field, first or each (not ${sources.join(' and ')})`); return null }
  const src = sources[0] || (v.attr != null ? 'attr' : null)
  if (!src) { err(where, 'needs a path, select, attr, const, var, field, first or each'); return null }
  if (ctx.varsOnly && !['var', 'const', 'first'].includes(src)) err(where, 'vars are made from { "var" } or { "const" } (they are worked out before any request)')
  if (ctx.rootOnly && ['field', 'each'].includes(src)) err(where, `"${src}" is not available here`)
  switch (src) {
    case 'path':
      if (ctx.response !== 'json') err(where, '"path" reads a json answer; this request answers ' + ctx.response)
      try { out.path = parsePath(v.path); out.src = v.path } catch (e) { err(where, e.message) }
      break
    case 'select': case 'attr':
      if (ctx.response !== 'html' && ctx.response !== 'xml') err(where, `"select" and "attr" read an html or xml answer; this request answers ${ctx.response}`)
      if (v.select != null) { try { compileSelector(v.select); out.select = v.select } catch (e) { err(where, e.message) } }
      if (v.attr != null && (typeof v.attr !== 'string' || !ATTR.test(v.attr))) err(where, '"attr" must be an attribute name')
      out.attr = v.attr ?? null
      out.all = v.all === true
      break
    case 'const':
      // a list of up to 8 short texts too, for fields that take a list (fixed tracker addresses)
      if (Array.isArray(v.const) ? !v.const.length || v.const.length > 8 || v.const.some(x => typeof x !== 'string' || !x || x.length > SOURCE_LIMITS.text) : !scalar(v.const) || (typeof v.const === 'string' && v.const.length > SOURCE_LIMITS.text)) err(where, '"const" must be short text, a number, true/false or a list of up to 8 short texts')
      out.const = v.const
      break
    case 'var':
      if (!ctx.vars?.has(v.var)) err(where, `"var" must name one of: ${[...(ctx.vars || [])].join(', ') || '(none here)'}`)
      out.var = v.var
      break
    case 'field':
      if (!ctx.fieldsSoFar?.has(v.field)) err(where, `"field" must name a field listed before this one ("${show(v.field)}" is not)`)
      out.field = v.field
      break
    case 'first':
      if (!Array.isArray(v.first) || v.first.length < 2 || v.first.length > SOURCE_LIMITS.first) err(where, `"first" must list 2 to ${SOURCE_LIMITS.first} values`)
      else out.first = v.first.map((x, k) => value(x, `${where}.first[${k}]`, ctx)).filter(Boolean)
      break
    case 'each': {
      const subs = Object.hasOwn(EACH_FIELDS, ctx.eachFor ?? '') ? EACH_FIELDS[ctx.eachFor] : null
      if (!subs || ctx.inEach) { err(where, `"each" makes a list of objects, only for ${Object.keys(EACH_FIELDS).join(' and ')}`); break }
      if (!isObj(v.each)) { err(where, '"each" must be { rows, fields }'); break }
      for (const k of Object.keys(v.each)) if (!['rows', 'fields'].includes(k)) err(where, `unknown key "each.${k}"`)
      out.each = { rows: rows(v.each.rows, where + '.each.rows', ctx.response, err), fields: {} }
      if (!isObj(v.each.fields)) { err(where, '"each.fields" must be an object'); break }
      for (const [k, x] of Object.entries(v.each.fields)) {
        if (!subs.includes(k)) { err(where, `"each.fields" for ${ctx.eachFor} are ${subs.join(' and ')}`); continue }
        const sv = value(x, `${where}.each.fields.${k}`, { ...ctx, inEach: true, fieldsSoFar: new Set() })
        if (sv) out.each.fields[k] = sv
      }
      break
    }
  }
  if (v.all != null && src !== 'select' && src !== 'attr') err(where, '"all" goes with "select"')
  if (v.attr != null && src !== 'select' && src !== 'attr') err(where, '"attr" goes with "select"')
  out.pipe = v.pipe != null ? pipe(v.pipe, where + '.pipe', ctx) : []
  // conditions on this value: when one fails the value is left out (null)
  if (v.if != null) {
    if (!Array.isArray(v.if) || !v.if.length || v.if.length > SOURCE_LIMITS.keep) err(where, `"if" must be a list of 1 to ${SOURCE_LIMITS.keep} conditions`)
    else out.if = v.if.map((c, k) => condition(c, `${where}.if[${k}]`, ctx, 'optional')).filter(Boolean)
  }
  return out
}

function pipe (p, where, ctx) {
  const { err } = ctx
  if (!Array.isArray(p)) { err(where, 'must be a list of transforms'); return [] }
  if (p.length > SOURCE_LIMITS.pipe) err(where, `more than ${SOURCE_LIMITS.pipe} transforms`)
  const out = []
  p.slice(0, SOURCE_LIMITS.pipe).forEach((t, k) => {
    const w = `${where}[${k}]`
    if (typeof t === 'string') {
      if (!TRANSFORMS_BARE.includes(t)) err(w, `"${t}" is not a transform${TRANSFORMS_ARG.includes(t) ? ' without an argument (write { "' + t + '": … })' : ''}`)
      else out.push({ t, a: null })
      return
    }
    if (!isObj(t) || Object.keys(t).length !== 1) { err(w, 'a transform is a name or { "name": argument }'); return }
    const [name, a] = Object.entries(t)[0]
    if (!TRANSFORMS_ARG.includes(name)) { err(w, `"${name}" is not a transform${TRANSFORMS_BARE.includes(name) ? ' with an argument (write "' + name + '")' : ''}`); return }
    const str = (x, max = SOURCE_LIMITS.text) => typeof x === 'string' && x.length <= max
    const bad = why => err(w, `${name}: ${why}`)
    switch (name) {
      case 'prefix': case 'suffix': case 'split': case 'join': case 'remove':
        if (!str(a) || (name === 'split' && !a) || (name === 'remove' && !a)) bad('must be text')
        break
      case 'replace':
        if (Array.isArray(a)) { if (a.length !== 2 || !str(a[0]) || !a[0] || !str(a[1])) bad('[from, to] with literal text') } else if (isObj(a)) {
          for (const k of Object.keys(a)) if (!['pattern', 'with', 'flags'].includes(k)) bad(`unknown key "${k}"`)
          if (!str(a.with ?? '')) bad('"with" must be text')
          try { compilePattern(a.pattern, a.flags || '') } catch (e) { bad(e instanceof PatternError ? 'pattern: ' + e.message : 'a pattern must be text') }
        } else bad('[from, to] or { pattern, with }')
        break
      case 'match': {
        const o = typeof a === 'string' ? { pattern: a } : a
        if (!isObj(o)) { bad('a pattern or { pattern, group, flags, all }'); break }
        for (const k of Object.keys(o)) if (!['pattern', 'group', 'flags', 'all'].includes(k)) bad(`unknown key "${k}"`)
        try {
          const re = compilePattern(o.pattern, o.flags || '')
          if (o.group != null && (!Number.isInteger(o.group) || o.group < 0 || o.group > re.groups)) bad(`"group" must be 0 to ${re.groups}`)
        } catch (e) { bad(e instanceof PatternError ? 'pattern: ' + e.message : 'a pattern must be text') }
        if (o.all != null && typeof o.all !== 'boolean') bad('"all" must be true or false')
        break
      }
      case 'pick': if (!Number.isInteger(a) || Math.abs(a) > 1000) bad('must be a position (0 is the first, -1 the last)'); break
      case 'limit': case 'truncate': if (!Number.isInteger(a) || a < 1 || a > 10000) bad('must be a positive whole number'); break
      case 'number':
        if (!isObj(a) || Object.keys(a).some(k => !['thousands', 'decimal'].includes(k)) || (a.thousands != null && !str(a.thousands, 1)) || (a.decimal != null && !str(a.decimal, 1))) bad('{ "thousands": ",", "decimal": "." } (one character each)')
        break
      case 'size': if (a !== 'si' && a !== 'binary') bad('"si" (1 KB = 1000 bytes) or "binary" (1 KB = 1024, the default)'); break
      case 'date': {
        const fs = Array.isArray(a) ? a : [a]
        if (!fs.length || fs.length > 8 || !fs.every(dateFormatOk)) bad(`formats: ${DATE_FORMATS.join(', ')} or a pattern such as "DD/MM/YYYY"`)
        break
      }
      case 'map':
        if (!isObj(a) || !Object.keys(a).length || Object.keys(a).length > SOURCE_LIMITS.map || !Object.values(a).every(x => scalar(x) || x === null)) bad(`an object of up to ${SOURCE_LIMITS.map} site values -> standard values ("*" for anything else)`)
        break
      case 'default': if (!scalar(a)) bad('must be text, a number or true/false'); break
      case 'test': case 'filter': { const c = condition(a, w, ctx, false); if (c) { out.push({ t: name, a: c }); return } break }
    }
    out.push({ t: name, a })
  })
  return out
}
