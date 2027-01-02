// A very small DOM for tests: elements with attributes, children and text, and querySelector(All) for
// simple selectors (tag, .class, #id, [attr], [attr=value], descendant combinator, comma lists).
export class El {
  constructor (tag, attrs = {}, kids = []) {
    this.tagName = tag.toUpperCase()
    this.attrs = { ...attrs }
    this.children = []
    this.listeners = {}
    this.style = Object.defineProperty({}, 'setProperty', { value (k, v) { this[k] = v } })
    this.parent = null
    for (const k of kids.flat(Infinity)) this.append(k)
  }

  append (...kids) {
    for (const k of kids.flat(Infinity)) {
      if (k == null || k === false) continue
      const c = typeof k === 'object' ? k : { text: String(k), isText: true }
      c.parent = this
      this.children.push(c)
    }
  }

  replaceChildren (...kids) { for (const c of [...this.children]) c.parent = null; this.children = []; this.append(...kids) }
  get classList () {
    const all = () => (this.attrs.class || '').split(/\s+/).filter(Boolean); const put = l => { this.attrs.class = l.join(' ') }
    return { contains: c => all().includes(c), add: c => put([...new Set([...all(), c])]), remove: c => put(all().filter(x => x !== c)), toggle (c, on = !this.contains(c)) { this[on ? 'add' : 'remove'](c); return on } }
  }

  set classList (own) { Object.defineProperty(this, 'classList', { value: own, configurable: true }) } // a test may bring its own
  get dataset () { return Object.fromEntries(Object.entries(this.attrs).filter(([k]) => k.startsWith('data-')).map(([k, v]) => [k.slice(5), v])) }
  set dataset (own) { Object.defineProperty(this, 'dataset', { value: own, configurable: true }) }
  get ownerDocument () { let p = this; while (p.parent) p = p.parent; return p.tagName === '#DOCUMENT' ? p : null }
  get isConnected () { return !!this.ownerDocument }
  contains (el) { for (let p = el; p; p = p.parent) if (p === this) return true; return false }
  focus () { if (this.ownerDocument) this.ownerDocument.activeElement = this }
  setSelectionRange (a, b) { this.selectionStart = a; this.selectionEnd = b }
  get textContent () { return this.children.map(c => c.isText ? c.text : c.textContent).join('') }
  getAttribute (k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null }
  setAttribute (k, v) { this.attrs[k] = String(v) }
  addEventListener (t, fn) { (this.listeners[t] ||= []).push(fn) }
  removeAttribute (k) { delete this.attrs[k] }
  removeEventListener (t, fn) { this.listeners[t] = (this.listeners[t] || []).filter(f => f !== fn) }
  dispatch (t, ev = {}) { for (const fn of this.listeners[t] || []) fn(ev) }
  remove () { if (this.parent) this.parent.children = this.parent.children.filter(c => c !== this); this.parent = null }
  get elements () { return this.children.filter(c => !c.isText) }
  all () { const out = []; for (const c of this.elements) out.push(c, ...c.all()); return out }
  closest (sel) { for (let p = this; p?.tagName; p = p.parent) if (p.matches(sel)) return p; return null }
  matches (sel) { return sel.split(',').some(s => matchChain(this, s.trim().split(/\s+/))) }
  querySelectorAll (sel) {
    if (/[>+~:]/.test(sel)) throw new Error('unsupported selector')
    return this.all().filter(e => e.matches(sel))
  }

  querySelector (sel) { return this.querySelectorAll(sel)[0] || null }
}

function simple (el, s) {
  const m = /^([a-z0-9*]+)?((?:[.#][\w-]+|\[[\w:-]+(?:=[^\]]*)?\])*)$/i.exec(s)
  if (!m) throw new Error('bad selector ' + s)
  if (m[1] && m[1] !== '*' && el.tagName !== m[1].toUpperCase()) return false
  for (const part of m[2].match(/[.#][\w-]+|\[[^\]]+\]/g) || []) {
    if (part[0] === '.') { if (!(el.attrs.class || '').split(/\s+/).includes(part.slice(1))) return false } else if (part[0] === '#') { if (el.attrs.id !== part.slice(1)) return false } else {
      const [k, v] = part.slice(1, -1).split('=')
      if (!(k in el.attrs)) return false
      if (v !== undefined && el.attrs[k] !== v.replace(/^["']|["']$/g, '')) return false
    }
  }
  return true
}
function matchChain (el, parts) {
  if (!simple(el, parts[parts.length - 1])) return false
  if (parts.length === 1) return true
  for (let p = el.parent; p && p.tagName; p = p.parent) if (matchChain(p, parts.slice(0, -1))) return true
  return false
}

/** A document: documentElement + body. */
export function doc (...bodyKids) {
  const body = new El('body', {}, bodyKids)
  const html = new El('html', {}, [body])
  const d = new El('#document', {}, [html])
  d.documentElement = html
  d.body = body
  return d
}

/** ui.js-like h(): class, style object, on* listeners, true -> '' attribute, null/false skipped. */
export function h (tag, props = {}, ...kids) {
  const el = new El(tag, {}, kids)
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue
    if (k === 'style') Object.assign(el.style, v)
    else if (k === 'data') for (const [dk, dv] of Object.entries(v)) { if (dv != null) el.attrs['data-' + dk] = String(dv) }
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v)
    else el.attrs[k] = v === true ? '' : String(v)
  }
  if (tag === 'input' || tag === 'select') {
    el.value = el.attrs.value ?? ''
    el.name = el.attrs.name
    el.type = el.attrs.type || (tag === 'select' ? 'select-one' : 'text')
    el.checked = 'checked' in el.attrs
    if (el.type === 'text' || el.type === 'search') el.selectionStart = el.selectionEnd = 0
    if (tag === 'select') {
      const opts = el.elements.filter(o => o.tagName === 'OPTION')
      el.value = (opts.find(o => 'selected' in o.attrs) || opts[0])?.attrs.value ?? ''
    }
  }
  return el
}
