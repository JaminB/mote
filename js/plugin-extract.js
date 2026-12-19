// The parsing primitive: a plugin hands in HTML or XML text and a declarative spec, the host parses it
// in an inert document (DOMParser: no scripts run, nothing loads) and hands back plain JSON. Workers
// have no DOMParser; this is how a plugin pulls links and metadata out of a page. Pure apart from the
// parser, which is handed in (the page passes DOMParser; tests a fake).
import { PluginError } from './plugin-rpc.js'

export const EXTRACT_LIMITS = { input: 2 * 1024 * 1024, fields: 32, items: 500, selector: 200, all: 100, text: 4000, work: 4000, ms: 250 }

// Parsing runs on the page's main thread: one call may spend at most EXTRACT_LIMITS.ms reading the
// document (checked between reads), and items × fields is capped, so no spec can hold the page.
const tooSlow = () => new PluginError('limit', 'reading the page took too long; ask for fewer items or fields')
const clock = budget => {
  const now = budget?.now || (() => performance.now())
  const until = now() + (budget?.ms ?? EXTRACT_LIMITS.ms)
  return () => { if (now() > until) throw tooSlow() }
}

const bad = msg => new PluginError('bad-args', msg)
const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v)
const FIELD = /^[A-Za-z_][\w-]{0,31}$/
const ATTR = /^[A-Za-z_:][\w:.-]{0,63}$/

/**
 * spec: { type?: 'html'|'xml', base?: url, items?: selector, limit?: n,
 *         fields: { name: selector | { select?, attr?, all?, url? } } }
 * A field without `select` reads the item itself; without `attr` it reads the text.
 * -> a normalised spec, or throws a PluginError saying what is wrong.
 */
export function checkSpec (spec) {
  if (!isObj(spec)) throw bad('extract needs a spec object')
  const type = spec.type ?? 'html'
  if (type !== 'html' && type !== 'xml') throw bad('spec.type must be "html" or "xml"')
  let base = null
  if (spec.base != null) {
    try { base = new URL(spec.base) } catch { throw bad('spec.base is not a valid address') }
    if (base.protocol !== 'https:' && base.protocol !== 'http:') throw bad('spec.base must be an http(s) address')
  }
  const sel = (s, what) => {
    if (typeof s !== 'string' || !s.trim() || s.length > EXTRACT_LIMITS.selector) throw bad(`${what} must be a CSS selector of at most ${EXTRACT_LIMITS.selector} characters`)
    return s
  }
  const items = spec.items == null ? null : sel(spec.items, 'spec.items')
  let limit = Math.min(EXTRACT_LIMITS.items, Math.max(1, Number.isInteger(spec.limit) ? spec.limit : EXTRACT_LIMITS.items))
  if (!isObj(spec.fields)) throw bad('spec.fields must be an object of named fields')
  const names = Object.keys(spec.fields)
  if (!names.length || names.length > EXTRACT_LIMITS.fields) throw bad(`spec.fields must have 1 to ${EXTRACT_LIMITS.fields} fields`)
  const fields = []
  for (const name of names) {
    if (!FIELD.test(name)) throw bad(`field name "${name.slice(0, 40)}" is not a simple name`)
    let f = spec.fields[name]
    if (typeof f === 'string') f = { select: f }
    if (!isObj(f)) throw bad(`field "${name}" must be a selector or an object`)
    for (const k of Object.keys(f)) if (!['select', 'attr', 'all', 'url'].includes(k)) throw bad(`field "${name}" has an unknown option "${k}"`)
    if (f.attr != null && (typeof f.attr !== 'string' || !ATTR.test(f.attr))) throw bad(`field "${name}": attr must be an attribute name`)
    fields.push({ name, select: f.select == null ? null : sel(f.select, `field "${name}".select`), attr: f.attr ?? null, all: f.all === true, url: f.url === true })
  }
  if (fields.some(f => f.url) && !base) throw bad('a field with url: true needs spec.base to resolve against')
  limit = Math.max(1, Math.min(limit, Math.floor(EXTRACT_LIMITS.work / fields.length)))
  return { type, base: base?.href ?? null, items, limit, fields }
}

const clean = s => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, EXTRACT_LIMITS.text)
function resolveUrl (v, base) {
  try {
    const u = new URL(v.trim(), base)
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : null // never javascript:, data: or file:
  } catch { return null }
}
function query (root, selector, all) {
  try { return all ? [...root.querySelectorAll(selector)] : [root.querySelector(selector)].filter(Boolean) } catch { throw bad('not a valid selector: ' + selector) }
}
function read (el, f, base) {
  // textContent of a huge element is a huge string: the text a field can hold is bounded anyway
  let v = f.attr ? el.getAttribute?.(f.attr) : el.textContent
  if (v == null) return null
  v = f.attr && !f.url ? String(v).slice(0, EXTRACT_LIMITS.text) : clean(v)
  if (f.url) v = resolveUrl(v, base)
  return v === '' ? null : v
}

/** doc: a parsed document (querySelector/querySelectorAll). -> [ { field: value | [values] | null } ] */
export function extract (doc, spec, budget) {
  const check = clock(budget)
  const roots = spec.items ? query(doc, spec.items, true).slice(0, spec.limit) : [doc.documentElement || doc]
  return roots.map(root => {
    const out = {}
    for (const f of spec.fields) {
      check()
      const els = f.select ? query(root, f.select, f.all).slice(0, EXTRACT_LIMITS.all) : [root]
      const vals = els.map(el => read(el, f, spec.base))
      out[f.name] = f.all ? vals.filter(v => v != null) : vals[0] ?? null
    }
    return out
  })
}

/**
 * input: HTML/XML text; parse(text, mime) -> a document (DOMParser.parseFromString in the page).
 * -> { items: [...] } for a spec with `items`, else { item: {...} }
 */
export function run (input, rawSpec, parse, budget) {
  if (typeof input !== 'string') throw bad('extract needs the page text as a string')
  if (input.length > EXTRACT_LIMITS.input) throw bad('the text is larger than 2 MiB')
  const spec = checkSpec(rawSpec)
  const doc = parse(input, spec.type === 'xml' ? 'application/xml' : 'text/html')
  if (spec.type === 'xml' && doc.querySelector?.('parsererror')) throw new PluginError('failed', 'the text is not well-formed XML')
  const rows = extract(doc, spec, budget)
  return spec.items ? { items: rows } : { item: rows[0] }
}

/** Every link of a page: [{ text, href }] with absolute http(s) addresses only. */
export function links (input, base, parse, budget) {
  const { items } = run(input, { base, items: 'a[href]', fields: { text: { }, href: { attr: 'href', url: true } } }, parse, budget)
  return items.filter(x => x.href)
}

/** The readable text of an HTML fragment (a description, say), whitespace collapsed. */
export function text (input, parse) {
  if (typeof input !== 'string') throw bad('text needs a string')
  if (input.length > EXTRACT_LIMITS.input) throw bad('the text is larger than 2 MiB')
  const doc = parse(input, 'text/html')
  return String(doc.body?.textContent ?? doc.documentElement?.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 100000)
}
