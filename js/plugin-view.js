// Plugin UI: a plugin never touches the DOM. It returns a view tree, plain JSON made of the components
// below; check() refuses anything else (unknown components or properties, script, styles, event
// handlers, foreign URLs), and render() builds it from Mote's own elements and classes, all text as
// text. So a plugin's screen always looks like Mote and cannot draw over Mote's own controls.
// Pure: render() takes the element factory (ui.js h) and the host's hooks.
import { PluginError } from './plugin-rpc.js'
import { hostAllowed } from './plugin-manifest.js'
import { pluginPathOk } from './routes.js'
import { handleKind } from './networks.js'

export const VIEW_LIMITS = { nodes: 2000, depth: 12, text: 2000, bytes: 512 * 1024, dataUrl: 256 * 1024 }
export const ICONS = ['play', 'pause', 'prev', 'next', 'download', 'share', 'video', 'audio', 'image', 'file', 'folder', 'link', 'text', 'disc', 'check', 'circle', 'edit', 'trash', 'close', 'back']

const T = 'text'; const N = 'number'; const B = 'bool'; const A = 'action'; const I = 'image'; const K = 'kids'
// component -> { prop: kind }; `kids` lists which components may be children
const SPEC = {
  stack: { props: { children: K }, kids: 'any' },
  row: { props: { children: K }, kids: 'any' },
  heading: { props: { text: T, about: T, level: N, count: N }, need: ['text'] },
  text: { props: { text: T, tone: ['normal', 'dim', 'faint'], size: ['normal', 'small'], mono: B }, need: ['text'] },
  back: { props: { label: T, action: A }, need: ['label', 'action'] },
  detail: { props: { title: T, subtitle: T, lines: 'texts', image: I, square: B, portrait: B, children: K }, need: ['title'], kids: ['button', 'link', 'row', 'text'] },
  shelf: { props: { title: T, count: N, about: T, waiting: T, square: B, portrait: B, children: K }, need: ['title'], kids: ['tile'] },
  tile: { props: { title: T, subtitle: T, image: I, square: B, portrait: B, progress: N, badge: T, action: A }, need: ['title'] },
  list: { props: { title: T, children: K }, kids: ['item'] },
  item: { props: { title: T, subtitle: T, meta: 'texts', image: I, icon: ICONS, number: T, progress: N, current: B, action: A, actions: 'buttons' }, need: ['title'] },
  button: { props: { label: T, action: A, style: ['primary', 'secondary'], icon: ICONS, disabled: B, small: B }, need: ['label', 'action'] },
  link: { props: { label: T, action: A }, need: ['label', 'action'] },
  chips: { props: { items: 'texts' }, need: ['items'] },
  notice: { props: { text: T }, need: ['text'] },
  empty: { props: { text: T }, need: ['text'] },
  meter: { props: { value: N, label: T }, need: ['value', 'label'] },
  image: { props: { src: I, alt: T, square: B }, need: ['src', 'alt'] },
  tabs: { props: { items: 'tabitems' }, need: ['items'] },
  form: { props: { children: K, submit: 'submit', about: T, inline: B }, need: ['submit'], kids: ['input', 'select', 'toggle', 'text'] },
  input: { props: { name: 'name', label: T, value: T, placeholder: T, kind: ['text', 'number', 'search'], action: A }, need: ['name', 'label'] },
  select: { props: { name: 'name', label: T, value: T, options: 'options', action: A }, need: ['name', 'label', 'options'] },
  toggle: { props: { name: 'name', label: T, checked: B, hint: T, action: A }, need: ['name', 'label'] }
}
export const COMPONENTS = Object.keys(SPEC)

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v)
const NAME = /^[A-Za-z][\w-]{0,31}$/
const HEX40 = /^[0-9a-f]{40}$/
const DATA_IMG = /^data:image\/(png|jpeg|webp|gif|svg\+xml);base64,[A-Za-z0-9+/]+={0,2}$/
const ASSET_IMG = /\.(png|jpg|webp|svg)$/

/**
 * ctx: { hosts: declared hosts, assets: Set of package file names, thumbs: may use library thumbnails,
 *        perms: Set of granted permissions (open and play actions need theirs), nets: it may fetch from a network ({ net } actions),
 *        own: Mote made this screen itself from a source definition (plugin-sources.js): it may also name posters
 *        ("poster:<IMDb id>") and link out to the declared hosts and to Creative Commons ({ page }) }
 * -> the tree with only known properties, or throws a PluginError naming where it went wrong.
 */
export function check (tree, ctx = {}) {
  let nodes = 0
  const fail = (path, msg) => { throw new PluginError('bad-view', `view ${path || 'root'}: ${msg}`) }
  const text = (v, path) => {
    if (typeof v !== 'string') fail(path, 'must be text')
    if (v.length > VIEW_LIMITS.text) fail(path, `is longer than ${VIEW_LIMITS.text} characters`)
    return v
  }
  const image = (v, path) => {
    if (typeof v !== 'string' || v.length > VIEW_LIMITS.dataUrl) fail(path, 'must be an image reference')
    if (v.startsWith('asset:')) { if (!ctx.assets?.has(v.slice(6)) || !ASSET_IMG.test(v)) fail(path, 'names no image in the package'); return v }
    if (v.startsWith('thumb:')) { if (!ctx.thumbs || !/^thumb:[0-9a-f]{40}(:\d{1,6})?$/.test(v)) fail(path, 'thumb: images need library.read and a library item'); return v }
    if (v.startsWith('poster:')) { if (!ctx.own || !/^poster:tt\d{7,10}$/.test(v)) fail(path, 'poster: images are for Mote\'s own shelves'); return v }
    if (v.startsWith('data:')) { if (!DATA_IMG.test(v)) fail(path, 'only base64 png, jpeg, webp, gif or svg data is allowed'); return v }
    let u
    try { u = new URL(v) } catch { fail(path, 'is not an image reference') }
    if (u.protocol !== 'https:' || u.username || u.password || u.port || !hostAllowed(u.hostname, ctx.hosts || [])) fail(path, 'images must come from the plugin\'s declared hosts over https (default port)')
    return u.href
  }
  const action = (v, path, type) => {
    if (typeof v === 'string') { if (!NAME.test(v)) fail(path, 'an action name must be a short simple name'); return { event: v } }
    if (!isObj(v)) fail(path, 'must be an action')
    const keys = Object.keys(v)
    if (keys.length === 0 || keys.some(k => !['event', 'value', 'route', 'open', 'play', 'at', 'page', 'q', 'net'].includes(k))) fail(path, 'is not an action')
    if (v.event != null) {
      if (typeof v.event !== 'string' || !NAME.test(v.event)) fail(path, 'event must be a short simple name')
      if (keys.some(k => k !== 'event' && k !== 'value')) fail(path, 'an event action has only event and value')
      if (v.value !== undefined && JSON.stringify(v.value).length > 2000) fail(path, 'the value is too large')
      return v.value === undefined ? { event: v.event } : { event: v.event, value: structuredClone(v.value) }
    }
    if (v.route != null) {
      // words of a search in the address: only for the screens Mote makes itself
      const q = ctx.own && typeof v.q === 'string' && v.q.length <= 200 ? v.q : null
      if (keys.length !== (q == null ? 1 : 2) || !pluginPathOk(v.route)) fail(path, 'route must be a path such as "book/3" (up to 8 parts of up to 64 letters, digits, . _ ~ -)')
      return q == null ? { route: v.route } : { route: v.route, q }
    }
    if (v.page != null) {
      let u
      try { u = new URL(v.page) } catch { fail(path, 'page must be an https address') }
      if (!ctx.own || keys.length !== 1 || u.protocol !== 'https:' || u.username || u.password || u.port || !hostAllowed(u.hostname, [...(ctx.hosts || []), 'creativecommons.org'])) fail(path, 'links out are for Mote\'s own shelves, to the plugin\'s declared hosts')
      return { page: u.href }
    }
    if (v.net != null) {
      if (!ctx.nets) fail(path, 'a net action needs a network this plugin may fetch from, and does not work here without one')
      if (!['tile', 'item', 'button'].includes(type)) fail(path, 'a net action goes on a tile, an item or a button')
      if (keys.length !== 1 || !['f', 'd'].includes(handleKind(v.net))) fail(path, 'net must be the handle of a file or folder')
      return { net: v.net }
    }
    if (v.open != null) {
      if (!ctx.perms?.has('open')) fail(path, 'an open action needs the "open" permission')
      if (keys.length !== 1 || typeof v.open !== 'string' || v.open.length > 4096) fail(path, 'open must be a magnet link, info-hash or share link')
      return { open: v.open }
    }
    if (v.play != null) {
      if (!ctx.perms?.has('player.control')) fail(path, 'a play action needs the "player.control" permission')
      if (keys.some(k => k !== 'play' && k !== 'at') || !isObj(v.play) || !HEX40.test(v.play.h) || !Number.isInteger(v.play.i) || v.play.i < 0) fail(path, 'play needs { h, i } of a library file')
      if (v.at != null && (!Number.isFinite(v.at) || v.at < 0)) fail(path, 'at must be seconds')
      return v.at != null ? { play: { h: v.play.h, i: v.play.i }, at: v.at } : { play: { h: v.play.h, i: v.play.i } }
    }
    fail(path, 'is not an action')
  }
  const texts = (v, path) => {
    if (!Array.isArray(v) || v.length > 50) fail(path, 'must be a list of at most 50 texts')
    return v.map((x, i) => text(x, `${path}[${i}]`))
  }
  function node (n, path, depth, allowed) {
    if (++nodes > VIEW_LIMITS.nodes) fail(path, `has more than ${VIEW_LIMITS.nodes} components`)
    if (depth > VIEW_LIMITS.depth) fail(path, `is nested deeper than ${VIEW_LIMITS.depth}`)
    if (!isObj(n)) fail(path, 'must be a component object')
    // the name itself: an array or an inherited name (toString) would otherwise find a schema
    const s = typeof n.type === 'string' && Object.hasOwn(SPEC, n.type) ? SPEC[n.type] : null
    if (!s) fail(path, `unknown component ${JSON.stringify(typeof n.type === 'string' ? n.type.slice(0, 40) : typeof n.type)}`)
    if (allowed !== 'any' && !allowed.includes(n.type)) fail(path, `a ${n.type} cannot go here`)
    const here = `${path}${path ? ' > ' : ''}${n.type}`
    const out = { type: n.type }
    for (const [k, v] of Object.entries(n)) {
      if (k === 'type') continue
      const kind = s.props[k]
      if (!kind) fail(here, `unknown property "${k}"`)
      if (v == null) continue
      const at = `${here}.${k}`
      if (kind === T) out[k] = text(v, at)
      else if (kind === N) { if (!Number.isFinite(v)) fail(at, 'must be a number'); out[k] = v } else if (kind === B) { if (typeof v !== 'boolean') fail(at, 'must be true or false'); out[k] = v } else if (kind === A) out[k] = action(v, at, n.type)
      else if (kind === I) out[k] = image(v, at)
      else if (kind === 'name') { if (typeof v !== 'string' || !NAME.test(v)) fail(at, 'must be a short simple name'); out[k] = v } else if (kind === 'texts') out[k] = texts(v, at)
      else if (Array.isArray(kind)) { if (!kind.includes(v)) fail(at, `must be one of: ${kind.join(', ')}`); out[k] = v } else if (kind === K) {
        if (!Array.isArray(v)) fail(at, 'must be a list of components')
        out[k] = v.map((c, i) => node(c, `${here}[${i}]`, depth + 1, s.kids || 'any'))
      } else if (kind === 'buttons') {
        if (!Array.isArray(v) || v.length > 4) fail(at, 'must be a list of at most 4 buttons')
        out[k] = v.map((c, i) => node(c, `${here}.actions[${i}]`, depth + 1, ['button']))
      } else if (kind === 'options') {
        if (!Array.isArray(v) || !v.length || v.length > 100) fail(at, 'must list 1 to 100 options')
        out[k] = v.map((o, i) => { if (!isObj(o) || Object.keys(o).some(x => x !== 'value' && x !== 'label')) fail(`${at}[${i}]`, 'an option is { value, label }'); return { value: text(o.value, `${at}[${i}].value`), label: text(o.label, `${at}[${i}].label`) } })
      } else if (kind === 'tabitems') {
        if (!Array.isArray(v) || !v.length || v.length > 12) fail(at, 'must list 1 to 12 tabs')
        out[k] = v.map((o, i) => {
          if (!isObj(o) || Object.keys(o).some(x => !['label', 'action', 'current'].includes(x))) fail(`${at}[${i}]`, 'a tab is { label, action, current }')
          return { label: text(o.label, `${at}[${i}].label`), action: action(o.action, `${at}[${i}].action`), current: o.current === true }
        })
      } else if (kind === 'submit') {
        if (!isObj(v) || Object.keys(v).some(x => x !== 'label' && x !== 'action')) fail(at, 'submit is { label, action }')
        out[k] = { label: text(v.label, at + '.label'), action: action(v.action, at + '.action') }
      }
    }
    for (const k of s.need || []) if (out[k] == null) fail(here, `needs "${k}"`)
    return out
  }
  let size
  try { size = JSON.stringify(tree).length } catch { fail('', 'must be plain JSON') }
  if (size > VIEW_LIMITS.bytes) fail('', 'is larger than 512 KiB')
  return node(tree, '', 0, 'any')
}

// A field drawn by render(): what it held when it was drawn or its value last went to the plugin.
const told = new WeakMap()
// What a drawn field, button, text or heading is, to find it again on the next screen: its name, its label and action, its words.
const keyOf = new WeakMap()
const BLANKS = 6 // empty tiles of a shelf still being read
const heldBy = f => f.type === 'checkbox' ? !!f.checked : String(f.value ?? '')
const putBack = new WeakSet() // fields whose text redraw() wrote back

// What `root` scrolls in: a dialog of its own, also one too short to scroll now, or the page. null where nothing is laid out.
function scrollerOf (root) {
  const page = root.ownerDocument
  const win = page?.defaultView
  if (!win) return null
  for (let el = root; el && el !== page.body && el !== page.documentElement; el = el.parentElement) {
    if (/auto|scroll/.test(win.getComputedStyle(el).overflowY)) return { el, box: el.getBoundingClientRect() }
  }
  return page.scrollingElement && { el: page.scrollingElement, box: { top: 0, bottom: win.innerHeight } }
}

const ROW = '.row' // a list row moves as one: its title and its buttons count once
/**
 * How far what the user looks at has moved. things: [{ moved, of }], the nearest thing above what is in sight, then what is in sight,
 * from the top down; of: the row a thing is part of. The first way that a third of them went together, and at least two: a row that changed
 * its place takes nobody with it, and two rows of one height are no more than chance. No such way: the shortest.
 */
function shift (things) {
  const most = Math.max(2, new Set(things.map(t => t.of)).size / 3)
  const way = things.find(a => new Set(things.filter(b => Math.abs(a.moved - b.moved) < 1).map(b => b.of)).size >= most)
  return way ? way.moved : things.reduce((least, a) => Math.abs(a.moved) < Math.abs(least) ? a.moved : least, things[0]?.moved ?? 0)
}

// The control pressed last: { el, above, until }. What it brings may take a few redraws, "looking up" and then the rows. While nothing that stood
// right above it moved, all of it came in under the reader, and nothing is scrolled. above: the key of that thing, from the first redraw on.
// Over with the next press, or after PRESSED ms; and once that thing is out of sight it says nothing.
let pressed = null
const PRESSED = 15000
const pressing = el => { pressed = el ? { el, above: null, until: Date.now() + PRESSED } : null }

/**
 * Draw a plugin's screen again without losing the user's place. swap() puts the new screen into `root`.
 * A field the user changed since its value last went to the plugin keeps that value (when the new
 * screen still has it); focus goes back to the same field, button or link. What the user was looking at stays
 * where it was, whatever came or went above it; at the very top nothing is held, so that news there is seen.
 * Setting scrollTop ends a smooth scroll that is under way, such as a TV remote's.
 * -> true: focus is back; false: it was in root and has nowhere to go; null: it was not in root.
 */
export function redraw (root, swap) {
  const seen = new Map() // how often each thing is drawn
  const find = () => {
    seen.clear()
    const out = new Map()
    // the same thing drawn twice is told apart by its place among the two
    for (const el of root.querySelectorAll('input, select, button, a, p, h1, h2, .rt')) {
      const k = keyOf.get(el)
      if (k == null) continue
      const n = seen.get(k) || 0
      seen.set(k, n + 1)
      out.set(k + ' ' + n, el)
    }
    return out
  }
  const at = root.ownerDocument?.activeElement
  let focus = null
  let caret = null
  const kept = []
  const before = find()
  for (const [k, el] of before) {
    if (el === at) {
      focus = k
      if (el.selectionStart != null) caret = [el.selectionStart, el.selectionEnd]
    }
    if (told.has(el) && heldBy(el) !== told.get(el)) kept.push([k, el.type, heldBy(el)])
  }
  const inside = !!at && root.contains(at)
  // Only what is there once: of two alike nobody can say afterwards which was which.
  const scroller = scrollerOf(root)
  let held = []
  if (scroller?.el.scrollTop > 0) {
    const { top, bottom } = scroller.box
    for (const [k, el] of before) {
      const r = el.getBoundingClientRect()
      if (seen.get(keyOf.get(el)) === 1 && r.bottom > r.top && r.top < bottom) held.push({ k, el, top: r.top, bottom: r.bottom })
    }
    const above = held.filter(t => t.bottom <= top).sort((a, b) => b.bottom - a.bottom).slice(0, 1)
    held = [...above, ...held.filter(t => t.bottom > top).sort((a, b) => a.top - b.top)]
    if (pressed && Date.now() > pressed.until) pressed = null
    if (pressed && root.contains(pressed.el)) {
      const from = pressed.el.getBoundingClientRect().top
      pressed.above = held.filter(t => t.bottom <= from + 1).sort((a, b) => b.bottom - a.bottom)[0]?.k ?? null
    }
  }
  swap()
  const now = find()
  for (const [k, type, value] of kept) {
    const el = now.get(k)
    if (!el || el.type !== type) continue
    if (type === 'checkbox') el.checked = value
    else if (el.tagName !== 'SELECT' || [...el.querySelectorAll('option')].some(o => o.getAttribute('value') === value)) { el.value = value; putBack.add(el) }
  }
  const after = held.flatMap(t => {
    const el = now.get(t.k)
    const r = el && seen.get(keyOf.get(el)) === 1 && el.getBoundingClientRect()
    return r && r.bottom > r.top ? [{ k: t.k, moved: r.top - t.top, of: t.el.closest(ROW) || t.el }] : []
  })
  const under = pressed?.above != null && after.some(t => t.k === pressed.above && Math.abs(t.moved) < 1)
  const moved = under ? 0 : shift(after)
  if (Math.abs(moved) >= 1) scroller.el.scrollTop += moved
  if (!inside) return null
  const to = focus && now.get(focus)
  if (!to || to.getAttribute('disabled') != null) return false
  to.focus({ preventScroll: true })
  if (caret && to.selectionStart != null) to.setSelectionRange(...caret)
  return true
}

/**
 * Build DOM from a checked tree. ctx: { h, icon, emit(action, values), href(action) -> a link for a
 * route action or null, go(link): navigate to it (route actions on buttons, forms and fields), image(src) -> a URL to load or null,
 * poster(IMDb id) -> the address of a film's poster, or null while lookups are off, label: the plugin's name }.
 */
export function render (tree, ctx) {
  const { h, icon } = ctx
  // a route action navigates (the same link a link element would get); everything else is the plugin's
  const dispatch = (action, values) => {
    const link = action?.route != null ? ctx.href(action) : null
    if (link) { if (ctx.go) ctx.go(link) } else ctx.emit(action, values)
  }
  const press = (action, values) => ev => { pressing(ev?.currentTarget); dispatch(action, values) }
  const known = (key, el) => { keyOf.set(el, key); return el }
  const words = (el, text) => known('words ' + text, el)
  // A field, and what the plugin hears of it. A change counts as the user's (and as a press) only when
  // the field is still on the page once the event is over: Chrome also fires change on an edited field
  // that is being removed, and a plugin can have its own screen redrawn whenever it likes.
  const field = (n, el) => {
    known('field ' + n.name, el)
    told.set(el, heldBy(el))
    if (!n.action) return el
    const tell = still => queueMicrotask(() => {
      if (!el.isConnected || !still()) return
      pressing(el)
      told.set(el, heldBy(el))
      putBack.delete(el)
      dispatch(n.action, { [n.name]: heldBy(el) })
    })
    el.addEventListener('change', () => tell(() => true))
    // the browser compares with the text it had on focus, so text put back by redraw() is no change to it
    el.addEventListener('blur', () => tell(() => putBack.has(el) && heldBy(el) !== told.get(el) && el.ownerDocument.activeElement !== el))
    return el
  }
  const img = (src, alt, cls) => {
    // drawn by its address, as Mote's own posters are; one that does not load leaves the title under it
    if (src?.startsWith('poster:')) {
      const at = ctx.poster?.(src.slice(7))
      return at ? h('img', { class: cls, src: at, alt: '', referrerpolicy: 'no-referrer', loading: 'lazy', decoding: 'async', onerror: ev => { ev.target.hidden = true } }) : null
    }
    const url = src ? ctx.image(src) : null
    if (!url) return null
    // a site's picture: no cookies, no referrer; the page may fill in src itself (ctx.remote) instead
    if (/^https:/.test(url)) return h('img', { class: cls, alt: alt || '', crossorigin: 'anonymous', referrerpolicy: 'no-referrer', loading: 'lazy', decoding: 'async', data: { psrc: url } })
    return h('img', { class: cls, src: url, alt: alt || '', referrerpolicy: 'no-referrer', loading: 'lazy', decoding: 'async' })
  }
  const target = (action, props, ...kids) => {
    if (action?.page) return known(action.page, h('a', { href: action.page, target: '_blank', rel: 'noopener noreferrer', ...props }, ...kids))
    const link = action ? ctx.href(action) : null
    const key = JSON.stringify([props.class, action])
    if (link) return known(key, h('a', { href: link, ...props }, ...kids))
    return known(key, h('button', { type: 'button', ...props, onclick: action ? press(action) : null, disabled: !action || null }, ...kids))
  }
  const shape = n => n.square ? ' sq' : n.portrait ? ' pt' : ''
  const pct = v => Math.min(100, Math.max(0, v * 100)).toFixed(1) + '%'
  let fid = 0
  const fieldId = () => (ctx.idPrefix || 'pf') + '-' + (++fid)

  function el (n) {
    const kids = () => (n.children || []).map(el)
    switch (n.type) {
      case 'stack': return h('div', { class: 'pstack' }, kids())
      case 'row': return h('div', { class: 'prow' }, kids())
      case 'heading': return n.level === 1
        ? words(h('h1', { class: 'display' }, n.text), n.text)
        : h('div', {}, h('div', { class: 'sec-h' }, words(h('h2', {}, n.text), n.text), n.count != null && h('span', { class: 'n' }, String(n.count))), n.about && h('p', { class: 'shabout' }, n.about))
      case 'text': return words(h('p', { class: ['ptext', n.tone && n.tone !== 'normal' ? n.tone : '', n.size === 'small' ? 'small' : '', n.mono ? 'mono' : ''].filter(Boolean).join(' ') }, n.text), n.text)
      case 'back': return target(n.action, { class: 'back' }, icon('back'), ' ' + n.label)
      // no picture: no empty box where a wide one would be
      case 'detail': return h('section', { class: 'detail' + (n.square ? ' album' : n.portrait ? ' pt' : n.image ? '' : ' bare') },
        (n.image || n.square || n.portrait) && h('div', { class: 'dart' + shape(n) }, img(n.image, '', 'pimg')),
        h('div', { class: 'dmain' },
          words(h('h1', { class: 'display' }, n.title), n.title),
          n.subtitle && h('p', { class: 'edition' }, n.subtitle),
          (n.lines || []).map(l => h('p', { class: 'small' }, l)),
          n.children?.length > 0 && h('div', { class: 'actions' }, kids())))
      case 'shelf': return h('section', { class: 'shelf' },
        h('div', { class: 'sec-h' }, words(h('h2', {}, n.title), n.title), n.count != null && h('span', { class: 'n' }, String(n.count))),
        n.about && h('p', { class: 'shabout' }, n.about),
        n.waiting && h('p', { class: 'sr' }, n.waiting),
        h('div', { class: 'grid' + shape(n) }, n.waiting && !n.children?.length ? Array.from({ length: BLANKS }, () => h('div', { class: 'tile blank' + shape(n), 'aria-hidden': 'true' }, h('div', { class: 'art' }))) : kids()))
      case 'tile': {
        const pic = img(n.image, '', 'pimg')
        const under = !pic || n.image.startsWith('poster:')
        return h('div', { class: 'tile' + shape(n) },
          target(n.action, { class: 'ptile' },
            h('div', { class: 'art' }, under && h('span', { class: 'tt', 'aria-hidden': 'true' }, n.title), pic,
              n.badge && h('span', { class: 'badge' }, n.badge),
              n.progress != null && h('span', { class: 'prog', 'aria-hidden': 'true' }, h('i', { style: { width: pct(n.progress) } }))),
            h('div', { class: pic ? 't' : 't vh' }, n.title, n.progress != null && h('span', { class: 'sr' }, `, ${Math.round(n.progress * 100)}% done`)),
            n.subtitle && h('div', { class: 's' }, n.subtitle)))
      }
      case 'list': return h('section', { class: 'dsec' }, n.title && words(h('h2', {}, n.title), n.title), h('div', { class: 'list' }, kids()))
      case 'item': {
        const pic = img(n.image, '', 'pimg')
        const main = n.action ? target(n.action, { class: 'rt' }, n.title) : words(h('div', { class: 'rt' }, n.title), n.title)
        return h('div', { class: 'row' + (n.number != null ? ' trk' : '') + (n.current ? ' now' : '') },
          n.number != null ? h('span', { class: 'num' }, n.number) : h('div', { class: 'ficon' }, pic, !pic && icon(n.icon || 'file')),
          h('div', { class: 'rmain' }, main,
            (n.subtitle || n.meta?.length > 0) && h('div', { class: 'rs' }, n.subtitle && h('span', {}, n.subtitle), (n.meta || []).map(m => h('span', {}, m)))),
          h('div', { class: 'ract' }, (n.actions || []).map(el)),
          n.progress != null && h('div', { class: 'bar' }, h('i', { style: { width: pct(n.progress) } })))
      }
      case 'button': return known(JSON.stringify([n.label, n.action]), h('button', {
        type: 'button',
        class: 'btn' + (n.style === 'secondary' ? ' sec' : '') + (n.small ? ' sm' : ''),
        disabled: n.disabled || null,
        onclick: press(n.action)
      }, n.icon && icon(n.icon), n.label))
      case 'link': return target(n.action, { class: 'link' }, n.label)
      case 'chips': return h('div', { class: 'chips' }, n.items.map(x => h('span', { class: 'chip' }, x)))
      case 'notice': return h('p', { class: 'notice' }, n.text)
      case 'empty': return h('p', { class: 'empty' }, n.text)
      case 'meter': return h('div', { class: 'pmeter' }, h('div', { class: 'small' }, n.label),
        h('div', { class: 'meter', role: 'img', 'aria-label': `${n.label}: ${Math.round(Math.min(1, Math.max(0, n.value)) * 100)}%` }, h('i', { style: { width: pct(n.value) } })))
      case 'image': return h('div', { class: 'pimage' + (n.square ? ' sq' : '') }, img(n.src, n.alt, 'pimg'))
      case 'tabs': return h('nav', { class: 'subpivots ptabs', 'aria-label': 'Sections of ' + ctx.label },
        n.items.map(t => target(t.action, { 'aria-current': t.current ? 'page' : null, class: 'ptab' }, t.label)))
      case 'form': {
        const form = h('form', {
          class: 'pform' + (n.inline ? ' inline' : ''),
          onsubmit: ev => {
            ev.preventDefault()
            for (const f of form.querySelectorAll('input, select')) told.set(f, heldBy(f))
            pressing(ev.submitter)
            dispatch(n.submit.action, values(form))
          }
        }, kids(), h('div', { class: 'actions' }, known(JSON.stringify(['submit', n.submit]), h('button', { class: 'btn', type: 'submit' }, n.submit.label))), n.about && h('p', { class: 'shabout' }, n.about))
        return form
      }
      case 'input': {
        const id = fieldId()
        const input = field(n, h('input', { id, name: n.name, value: n.value ?? '', placeholder: n.placeholder || null, type: n.kind === 'number' ? 'number' : n.kind === 'search' ? 'search' : 'text', autocomplete: 'off', spellcheck: 'false' }))
        return h('label', { class: 'field', for: id }, h('span', {}, n.label), input)
      }
      case 'select': {
        const id = fieldId()
        const sel = field(n, h('select', { id, name: n.name }, n.options.map(o => h('option', { value: o.value, selected: o.value === n.value || null }, o.label))))
        return h('label', { class: 'field', for: id }, h('span', {}, n.label), sel)
      }
      case 'toggle': {
        const box = field(n, h('input', { type: 'checkbox', name: n.name, checked: n.checked || null }))
        return h('label', { class: 'opt' }, box, n.label, n.hint && h('small', {}, ' ' + n.hint))
      }
    }
    return null
  }
  return el(tree)
}

// A form's values: text and selects as text, checkboxes as true/false.
function values (form) {
  const out = {}
  for (const f of form.querySelectorAll('input, select')) {
    if (!f.name) continue
    out[f.name] = heldBy(f)
  }
  return out
}
