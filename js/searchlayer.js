// The search over the page: what it holds and says at every moment (createFind and the functions beside it, pure), and how
// that is drawn (findView, with h handed in). app.js asks the library, the plugins and the networks, and plays.
//
// Its one promise: a card that is shown does not move. Results sort themselves for the first 1.2 seconds and until somebody
// touches the list; what comes later joins its card, or waits behind "3 more results".
import { apply, chips, langWord, press, outgoing, readTyped, without, CHIPS_SHOWN } from './filters.js'
import { GROUPS, KIND_WORDS, metaWords } from './works.js'
import { edits, nameWords, parseQuery } from './rank.js'
import { fold } from './query.js'
import { fmtBytes, plural } from './format.js'

export const FIND_MS = { free: 1200, rest: 600, slow: 8000, late: 20000, again: 600000, details: 1000 }
export const FIND_MAX = { recent: 8, text: 500, group: 60, details: 8, err: 200 }
export const MIN_LETTERS = 3 // before plugins are asked while somebody still types

export const LAYER_TEXT = {
  label: 'search',
  again: 'try again',
  inLibrary: 'Nothing in your library.',
  plugins: 'Plugins still answer…',
  nothing: 'Nothing found.',
  filtered: 'Nothing left with these filters.',
  order: 'show in order',
  noPlugin: 'Only your library and linked Motes were searched.',
  getPlugin: 'get a search plugin',
  offline: 'No internet. Your library and the Motes at home still answer.',
  vpn: names => `${names.length > 1 ? names.slice(0, -1).join(', ') + ' and ' + names.at(-1) + ' are' : names[0] + ' is'} not reached: a VPN is on here. In the VPN app, allow local devices.`,
  seeds: 'Seed counts are the sites’ own word.',
  check: 'check the sources',
  where: 'where it searches',
  unknown: 'not known yet',
  weak: 'also found',
  soon: 'more may still come…'
}

/* ------------------------------------------------------------------ what it holds */

/** The state of one search at a time. now(): the clock in ms. */
export function createFind ({ now = Date.now } = {}) {
  const S = { open: false, text: '', on: new Set(), scope: null, all: false, cur: null, picked: false, back: null, at: 0, touched: false, checked: false, sorted: true }
  let works = new Map() // what is shown or waits, by the id it is known by here
  let ids = [] // in the order they rank now
  let shown = []
  const recent = []
  const wide = new Set() // the groups that show all they have
  const clear = () => { wide.clear(); works = new Map(); ids = []; shown = []; S.cur = null; S.back = null; S.picked = S.touched = false; S.checked = false; S.sorted = true; S.at = now() }
  const typed = motes => readTyped(S.text, motes)
  // other words: what was agreed to for the old ones is over, also when only a filter was typed
  const reword = (text, motes) => { if (outgoing(text, motes) !== outgoing(S.text, motes)) S.checked = false; S.text = text }
  const on = motes => new Set([...S.on, ...typed(motes).keys])
  const free = () => !S.touched && now() - S.at < FIND_MS.free
  const take = () => { shown = ids.slice(); S.sorted = true }

  return {
    get open () { return S.open },
    get text () { return S.text },
    get checked () { return S.checked },
    get all () { return S.all },
    /** scope: the section it was opened in, as a filter ("kind:film"), or null. */
    start ({ text = '', scope = null } = {}) {
      Object.assign(S, { open: true, text: String(text).slice(0, FIND_MAX.text), on: new Set(scope ? [scope] : []), scope, all: false })
      clear()
    },
    end () { Object.assign(S, { open: false, text: '', on: new Set(), scope: null }); clear() },
    /** The field as it is now. Other words are another search: its order is free again, its checks are over. */
    type (text, motes) {
      const was = typed(motes).words
      reword(String(text).slice(0, FIND_MAX.text), motes)
      if (typed(motes).words !== was) { clear(); return true }
      return false
    },
    words: motes => typed(motes).words,
    on,
    /** list: ranked() of js/works.js. What is shown keeps its place, its kind and its id. */
    results (list) {
      const known = new Map() // the copies of what is shown -> its id here
      for (const id of shown) for (const c of works.get(id)?.copies || []) if (!known.has(c.id)) known.set(c.id, id)
      const next = new Map(); const order = []; const here = new Set(shown)
      const own = new Set(list.map(w => w.id).filter(id => here.has(id))) // these come under their own id
      for (const w of list) {
        const id = own.has(w.id) ? w.id : w.copies.map(c => known.get(c.id)).find(x => x && !next.has(x) && !own.has(x)) || w.id
        if (next.has(id)) continue
        const was = works.get(id)
        next.set(id, { ...w, id, ...(was && here.has(id) && !free() ? { kind: was.kind, weak: was.weak } : { weak: w.r.tier === 0 }) })
        order.push(id)
      }
      if (free() || !shown.length) { works = next; ids = order; take(); return }
      for (const id of shown) if (!next.has(id)) { next.set(id, works.get(id)); order.push(id) } // an answer that was replaced takes no card away
      works = next; ids = order
      const at = new Map(ids.map((id, n) => [id, n]))
      S.sorted = shown.every((id, n) => !n || at.get(shown[n - 1]) < at.get(id))
    },
    /** The plugins are asked now: what answers soon may still sort itself in. */
    sent () { S.at = now() },
    /** A source was switched off or on: the list is made anew. */
    anew () { S.touched = false; S.at = now(); shown = [] },
    /** "3 more results", "show in order". */
    sortIn () { take(); for (const w of works.values()) w.weak = w.r.tier === 0; S.touched = true },
    touch () { S.touched = true },
    check () { S.checked = true; S.touched = true },
    pick (id) { if (works.has(id)) { S.cur = id; S.picked = S.touched = true; S.back = null } },
    /** "show 10 more" under a group. */
    widen (kind) { wide.add(kind); S.touched = true },
    more () { S.all = !S.all },
    /** A chip pressed. A typed one goes out of the field with its words. -> the field as it then is */
    press (key, motes) {
      S.touched = true
      if (S.on.has(key) || !typed(motes).keys.has(key)) S.on = press(S.on, key)
      else reword(without(S.text, key, motes), motes)
      return S.text
    },
    /** "show all 9": no filter at all. -> the field without the words that were filters */
    clearFilters (motes) { reword(typed(motes).words, motes); S.on = new Set(); return S.text },
    /** Remembered while the page is open, nowhere else. */
    remember () {
      const t = S.text.trim()
      if (t.length < 2) return
      const i = recent.findIndex(x => fold(x) === fold(t)); if (i >= 0) recent.splice(i, 1)
      recent.unshift(t); recent.length = Math.min(recent.length, FIND_MAX.recent)
    },
    recent: () => recent.slice(),
    /** For coming back to it: what it takes to stand there again. */
    save: () => ({ text: S.text, on: new Set(S.on), scope: S.scope, cur: S.cur, of: (works.get(S.cur)?.copies || []).map(c => c.hash).filter(Boolean), all: S.all, wide: [...wide] }),
    restore (was) { this.start({ text: was.text, scope: was.scope }); S.on = new Set(was.on); S.cur = was.cur; S.picked = !!was.cur; S.back = was.cur && { id: was.cur, of: was.of || [] }; S.all = !!was.all; for (const k of was.wide || []) wide.add(k) },
    titles: () => [...works.values()].map(w => w.title),
    /** What is to be seen: { chips, rest, every, list, groups, top, cur, waiting, order, hidden } */
    view (motes = []) {
      const keys = on(motes); const soft = new Set([...typed(motes).keys].filter(k => !S.on.has(k)))
      const all = shown.map(id => works.get(id)).filter(Boolean)
      const here = new Set(shown)
      const late = ids.filter(id => !here.has(id)).map(id => works.get(id))
      const list = apply(all, keys, motes, soft)
      const made = chips(all, keys, motes, soft)
      const lit = made.filter(c => c.on); const off = made.filter(c => !c.on)
      const waiting = apply(late, keys, motes, soft).length
      const top = list[0]?.whole || list[0]?.r.tier === 3 ? list[0] : null
      const weak = w => w.weak // what a plugin answered although its name does not fit
      const groups = [...GROUPS.map(([kind, label]) => ({ kind, label, all: list.filter(w => w.kind === kind && !weak(w)) })), { kind: 'weak', label: LAYER_TEXT.weak, all: list.filter(weak) }]
        .filter(g => g.all.length).map(({ kind, label, all }) => { const works = wide.has(kind) ? all : all.slice(0, FIND_MAX.group); return { kind, label, works, more: all.length - works.length } })
      if (top?.whole) groups.sort((a, b) => b.works.includes(top) - a.works.includes(top)) // the title as typed stands first
      const first = top || groups[0]?.works[0] || null // the name as typed, else the first tile one sees
      // the one it was left with is here again; played meanwhile, it is the library's now and has another id
      const back = S.back && (list.find(w => w.id === S.back.id) || list.find(w => w.copies.some(c => S.back.of.includes(c.hash))))
      if (back) { S.cur = back.id; S.picked = true; S.back = null }
      const cur = list.find(w => w.id === S.cur)
      if (!cur) S.picked = false
      if (!cur || (!S.picked && first.r.tier > cur.r.tier)) S.cur = first?.id ?? null // nobody chose it: a better one takes its place
      const every = S.scope && keys.has(S.scope) ? apply([...all, ...late], new Set([...keys].filter(k => k !== S.scope)), motes).length : 0
      return {
        words: typed(motes).words,
        chips: [...lit, ...(S.all ? off : off.slice(0, CHIPS_SHOWN))],
        rest: Math.max(0, off.length - CHIPS_SHOWN),
        every: every > list.length ? { key: S.scope, n: every } : null,
        list,
        groups,
        top,
        first,
        cur: list.find(w => w.id === S.cur) || null,
        waiting,
        order: !waiting && S.checked && !S.sorted,
        hidden: list.length || waiting ? 0 : all.length + late.length // what the filters leave out
      }
    }
  }
}

/* ------------------------------------------------------------------ what its sources do */

/**
 * rec: { at (asked at), got (something came), loading, err, off (no internet) } or null for not asked
 * -> 'idle' | 'asking' | 'slow' | 'late' | 'failed' | 'off' | 'done'
 */
export function sourceState (rec, now) {
  if (!rec) return 'idle'
  if (rec.off) return 'off'
  if (rec.err) return 'failed'
  if (!rec.loading || rec.got) return 'done'
  const ms = now - rec.at
  return ms >= FIND_MS.late ? 'late' : ms >= FIND_MS.slow ? 'slow' : 'asking'
}
/** When that changes by itself, in ms from now; null for never. */
export function nextChange (recs, now) {
  const at = recs.filter(r => r && r.loading && !r.got && !r.err).flatMap(r => [r.at + FIND_MS.slow, r.at + FIND_MS.late]).filter(t => t > now)
  return at.length ? Math.min(...at) - now : null
}
/** May the same words be asked of it again? Not within 10 minutes, unless it failed. */
export const askAgain = (rec, now) => !rec || !!rec.err || !!rec.off || now - rec.at >= FIND_MS.again
/** Whose answers are too old to keep, and in how many ms the next ones are. map: key -> { at } */
export function nextSweep (map, now) {
  const old = []; let wait = null
  for (const [k, { at }] of map) { const left = at + FIND_MS.again - now; if (left <= 0) old.push(k); else wait = Math.min(wait ?? left, left) }
  return { old, wait }
}
/** The word where a copy is added: null when it is in the library or cannot be. What the library says counts. done: for a row whose hash is not known before it is added, 'fetching…' or { hash }. */
export function addWord (c, done, has) {
  const x = c.row?.x
  if (c.inLib || !(c.lib || x?.hash || x?.resolvable)) return null
  if (c.lib || x.hash || !done) return 'add'
  return typeof done === 'string' ? done : has(done.hash) ? 'in library' : 'add'
}
/** A plugin's row that is a page at its site and nothing else. */
export const linkOnly = c => !c.lib && !c.row.x.hash && !c.row.x.resolvable
/** What only a hand at this device opens, never a remote: a network's find, a stranger's site. */
export const barred = c => !c.lib && (!!c.row.x.net || linkOnly(c))
/** The one quiet word about them, or null while all is well. list: [{ name, state }] -> { text, bad, again, turn } */
export function statusLine (list) {
  const bad = list.filter(s => s.state === 'failed' || s.state === 'late')
  if (bad.length) return { text: `${bad.length === 1 ? bad[0].name : bad.length + ' plugins'} ${bad.every(s => s.state === 'failed') ? 'could not search' : 'did not answer'}`, bad: true, again: true }
  const slow = list.filter(s => s.state === 'slow')
  if (slow.length) return { text: slow.length === 1 ? `${slow[0].name} is slow` : `${slow.length} plugins are slow`, turn: true }
  const n = list.filter(s => s.state === 'asking').length
  return n ? { text: n === 1 ? '1 plugin still answers' : `${n} plugins still answer`, turn: true } : null
}
/** What a plugin says went wrong, and that more is on its way: [text]. list: [{ name, state, err, soon }]. Its words are a stranger's. */
export function troubles (list) {
  const said = e => typeof e === 'string' ? e.slice(0, 1000).replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim().slice(0, FIND_MAX.err) : ''
  return list.flatMap(s => [s.state === 'failed' && said(s.err) && `${s.name} could not search: ${said(s.err)}`, s.soon && `${s.name}: ${LAYER_TEXT.soon}`].filter(Boolean))
}
export const stillAsking = list => list.some(s => s.state === 'asking' || s.state === 'slow')

/**
 * The lines above the results: only what somebody can do something about.
 * facts: { offline, plugins (how many there are), gate: { text, label } | null, vpn: [names], notes: [text], asks: [{ id, text, label }] }
 * -> [{ id, text, label?, act? }]
 */
export function sayings ({ offline = false, plugins = 0, gate = null, vpn = [], notes = [], asks = [] }) {
  return [
    ...(offline ? [{ id: 'offline', text: LAYER_TEXT.offline, label: LAYER_TEXT.again, act: 'again' }] : []),
    ...(vpn.length ? [{ id: 'vpn', text: LAYER_TEXT.vpn(vpn.slice(0, 4)), label: LAYER_TEXT.again, act: 'motes' }] : []),
    ...(gate ? [{ id: 'gate', text: gate.text, label: gate.label, act: 'gate' }] : []),
    ...(!plugins ? [{ id: 'noplugin', text: LAYER_TEXT.noPlugin, label: LAYER_TEXT.getPlugin, act: 'plugins' }] : []),
    ...asks.map(a => ({ ...a, act: 'ask' })),
    ...notes.map((text, n) => ({ id: 'note:' + n, text }))
  ]
}
/** Nothing to show: why, and what can be done. v: view(); -> { big, small, acts: [{ id, label, main, value }] } */
export function emptyWords (v, { asking = false, motes = 0, plugins = 0, near = null } = {}) {
  if (v.hidden) return { big: LAYER_TEXT.filtered, small: '', acts: [{ id: 'clear', label: `show all ${v.hidden}` }] }
  if (asking) return { big: LAYER_TEXT.inLibrary, small: LAYER_TEXT.plugins, acts: [] }
  const and = ['your library', motes && plural(motes, 'Mote'), plugins && plural(plugins, 'plugin')].filter(Boolean)
  return {
    big: LAYER_TEXT.nothing,
    small: `Asked ${and.length > 1 ? and.slice(0, -1).join(', ') + ' and ' + and.at(-1) : and[0]}.`,
    acts: [...(near ? [{ id: 'near', label: `search “${near}”`, main: true, value: near }] : []), { id: 'link', label: 'open a link' }, { id: 'plugins', label: 'get plugins' }]
  }
}
/** The name in pieces, the typed words marked: [{ t, hit }]. */
export function marked (title, words) {
  const ws = parseQuery(words).words
  const out = []
  for (const t of String(title).split(/([\p{L}\p{M}\p{N}]+)/u)) {
    if (!t) continue
    const [f] = nameWords(t)
    const hit = !!f && ws.some(w => f.startsWith(w) || (w.length >= 4 && !/^\d+$/.test(f) && edits(w, f, 1) === 1))
    if (out.length && out.at(-1).hit === hit) out.at(-1).t += t; else out.push({ t, hit })
  }
  return out
}
/** The works whose details are looked up: the first few that have no picture, once the search is over. */
export const wantsDetails = (v, has) => [v.cur, ...v.list].filter((w, n, all) => w && !w.raw && all.indexOf(w) === n).slice(0, FIND_MAX.details).filter(w => !has(w))

/* ------------------------------------------------------------------ keys */

/**
 * Where an arrow goes among the tiles. boxes: [{ x, y }] of each, in order; i: the one with the focus, -1 for the field.
 * -> the index, -1 for the field, or null for nowhere
 */
export function stepTo (key, boxes, i) {
  if (!boxes.length) return null
  if (i < 0) return key === 'ArrowDown' ? 0 : null
  if (key === 'ArrowRight') return Math.min(boxes.length - 1, i + 1)
  if (key === 'ArrowLeft') return Math.max(0, i - 1)
  if (key !== 'ArrowDown' && key !== 'ArrowUp') return null
  const from = boxes[i]; const down = key === 'ArrowDown'
  const there = boxes.map((b, n) => ({ ...b, n })).filter(b => down ? b.y > from.y + 4 : b.y < from.y - 4)
  if (!there.length) return down ? i : -1
  const row = there.reduce((y, b) => down ? Math.min(y, b.y) : Math.max(y, b.y), down ? Infinity : -Infinity)
  return there.filter(b => Math.abs(b.y - row) <= 4).reduce((a, b) => Math.abs(b.x - from.x) < Math.abs(a.x - from.x) ? b : a).n
}

/* ------------------------------------------------------------------ how it is drawn */

const tone = s => s == null ? 'unk' : s >= 0.75 ? 'good' : s >= 0.4 ? 'mid' : 'poor'
/**
 * h: ui.js h(). on: what its buttons do and the pictures, from app.js:
 *   art(w, size) -> element, artKey(w) -> what it is drawn from; pick(id), play(w, copy), chip(key), clear(), more(), sortIn(),
 *   widen(kind), say(act, id), status(), where(), check(), near(text), mean(text); rows(w) and tail(w) -> [{ k, label, run | to | href, pad, off }],
 *   acts(w, copy) -> the same for one copy, seeds(copy) -> "212 seeders" or null, barred(copy): a remote does not open it,
 *   page(w) -> the address of its own page here or null; why(w) -> text; tiles(list) -> what the deck shows; icon(name) -> element
 * -> { veil, el, update(m), pane(w, m), tiles() }
 */
export function findView (h, on) {
  const quiet = (label, run, k, more) => h('button', { class: 'flink', type: 'button', data: { k: 'f' + k, ...more }, onclick: run }, label)
  const reason = r => h('span', { class: 'fwhy ' + tone(r.s) }, h('i', { class: 'fdot', 'aria-hidden': 'true' }), r.reason || LAYER_TEXT.unknown)
  const title = (w, words) => marked(w.title, words).map(p => p.hit ? h('mark', {}, p.t) : p.t)
  const verb = c => c?.opens ? 'open' : c?.reads ? 'read' : 'play'
  const kept = new Map() // work id -> { sig, el }: a tile that did not change is not made again, so its picture stays

  const veil = h('div', { class: 'fveil', hidden: true, onclick: () => on.close() })
  const line = h('div', { class: 'fchips', role: 'toolbar', 'aria-label': 'Filters' })
  const stat = h('div', { class: 'fstat', role: 'status' })
  const res = h('div', { class: 'fres', id: 'find-list', data: { padGroup: 'find' } })
  const pane = h('aside', { class: 'fpane', 'aria-label': 'The chosen result' })
  const late = h('div', { class: 'flate' })
  const body = h('div', { class: 'fbody' }, res, pane, late)
  const keys = h('span', { class: 'fkeys' })
  const foot = h('div', { class: 'ffoot' }, keys, quiet(LAYER_TEXT.where, () => on.where(), 'where', { pad: 'no' }))
  const el = h('div', { class: 'find', id: 'find', role: 'dialog', 'aria-label': LAYER_TEXT.label, hidden: true }, line, stat, body, foot)

  function tile (w, m) {
    const page = on.page(w)
    const sig = JSON.stringify([page, w.title, w.r.reason, tone(w.r.s), m.words, on.artKey(w), w.kind])
    let t = kept.get(w.id)
    if (t?.sig !== sig) {
      // with a page of its own it is a link: a middle click, or one with Ctrl, opens that in a new tab
      const away = ev => page && (ev?.ctrlKey || ev?.metaKey || ev?.shiftKey)
      const b = h(page ? 'a' : 'button', { class: 'ftile', ...(page ? { href: page } : { type: 'button' }), data: { k: 'f:' + w.id, id: w.id }, title: metaWords(w), onclick: ev => { if (away(ev)) return; ev?.preventDefault?.(); on.press(w.id, ev) }, onfocus: () => on.pick(w.id) },
        on.art(w, 'tile'), h('span', { class: 'ft', dir: 'auto' }, title(w, m.words)), reason(w.r))
      kept.set(w.id, t = { sig, el: b })
    }
    t.el.classList.toggle('cur', m.cur?.id === w.id)
    if (m.cur?.id === w.id) t.el.setAttribute('aria-current', 'true'); else t.el.removeAttribute('aria-current')
    if (m.first?.id === w.id) t.el.setAttribute('data-pad-start', ''); else t.el.removeAttribute('data-pad-start') // where a remote lands
    return t.el
  }
  function copyLine (w, c, lone) {
    const inner = [
      h('span', { class: 'fq', dir: 'auto', title: c.note || null }, [c.quality || 'not stated', c.lang && langWord(c.lang)].filter(Boolean).join(' · '), c.note && h('span', { class: 'fsub' }, ' ' + c.note)),
      h('span', { class: 'ff' }, !lone && reason(c.r), c.size != null && h('span', {}, fmtBytes(c.size)), h('span', { class: 'ffrom' }, c.from.map(s => s.name).join(', ')))]
    const seeds = on.seeds(c)
    return h('div', { class: 'fcopy' }, lone ? h('div', { class: 'fver' }, inner)
      : h('button', { class: 'fver', type: 'button', data: { k: 'fc:' + c.id, ...(on.barred(c) && { pad: 'no' }) }, onclick: () => on.play(w, c) }, inner, h('span', { class: 'fp', 'aria-hidden': 'true' }, on.icon(c.reads ? 'read' : 'play'))),
    h('p', { class: 'fline' }, seeds && h('span', {}, seeds), links(on.acts(w, c))))
  }
  const links = list => list.map(a => a.off ? h('span', {}, a.label)
    : a.href || a.to ? h('a', { class: 'flink', href: a.href || a.to, ...(a.href && { target: '_blank', rel: 'noopener noreferrer' }), data: { k: 'f' + a.k, ...(a.href && { pad: 'no' }) }, onclick: a.run || null }, a.label)
      : quiet(a.label, a.run, a.k, a.pad ? { pad: a.pad } : {}))
  /** The chosen card, large: for the pane, and for the sheet on a phone. */
  function paneKids (w, m) {
    const best = w.copies[0]
    const rows = on.rows(w); const why = on.why(w); const tail = on.tail(w)
    return [
      on.art(w, 'pane'),
      h('p', { class: 'fk' }, KIND_WORDS[w.kind]),
      h('h2', { class: 'fh', dir: 'auto' }, title(w, m.words)),
      h('p', { class: 'fmeta', dir: 'auto' }, metaWords(w)),
      h('p', { class: 'fgo' }, h('button', { class: 'btn', type: 'button', data: { k: 'fplay', ...(on.barred(best) && { pad: 'no' }) }, onclick: () => on.play(w, best) }, verb(best)), reason(w.r)),
      why && h('p', { class: 'fnote fwhere', dir: 'auto' }, why),
      rows.length > 0 && h('div', { class: 'frows' }, links(rows)),
      h('div', { class: 'fvers' }, w.copies.map(c => copyLine(w, c, w.copies.length === 1))),
      tail.length > 0 && h('div', { class: 'ftail' }, links(tail)),
      w.copies.some(c => c.row && c.hash && !c.here && !c.private && c.health == null) && !m.checked && m.canCheck && h('p', { class: 'fnote' }, w.copies.some(c => c.seeds != null) && LAYER_TEXT.seeds + ' ', quiet(LAYER_TEXT.check, () => on.check(), 'check'))
    ].filter(Boolean)
  }
  const chip = c => h('button', { class: 'fchip' + (c.on ? ' on' : ''), type: 'button', 'aria-pressed': String(c.on), data: { k: 'fchip:' + c.key }, onclick: () => on.chip(c.key) }, c.label, h('span', { class: 'n', 'aria-hidden': c.on ? 'true' : null }, c.on ? '×' : String(c.n)))
  const go = (label, run, k) => h('button', { class: 'fchip go', type: 'button', data: { k: 'fchip:' + k }, onclick: run }, label)
  const say = s => h('p', { class: 'fsay' }, s.text, s.label && [' ', quiet(s.label, ev => on.say(s.act, s.id, ev), 'say:' + s.id, s.act === 'again' ? {} : { pad: 'no' })])
  const label = t => h('h2', { class: 'fgl' }, t)
  let drawn = ''

  return {
    veil,
    el,
    /**
     * m: { ...view(), text, page, status, says, empty: emptyWords() | null, recent, deck: [element], canCheck, checked,
     *      troubles: [text], net: element | null, more: [{ id, label, busy }], lone: element (one thing alone instead of the results) }
     */
    update (m) {
      const top = res.scrollTop
      const start = !m.text.trim()
      const chipsNow = start || m.lone ? [] : m.chips
      line.replaceChildren(...[
        ...chipsNow.filter(c => c.on).map(chip),
        m.every && chipsNow.length && go(`everywhere ${m.every.n}`, () => on.chip(m.every.key), 'everywhere'),
        ...chipsNow.filter(c => !c.on).map(chip),
        chipsNow.length && m.rest > 0 && go(m.all ? 'fewer' : `more ${m.rest}`, () => on.more(), 'more')].filter(Boolean))
      line.classList.toggle('all', !!m.all)
      el.classList.toggle('start', start)
      el.classList.toggle('solo', !!m.top && m.list.length === 1)
      const s = start ? null : m.status
      const sig = JSON.stringify(s)
      if (sig !== drawn) {
        drawn = sig
        stat.replaceChildren(...[s && s.turn && h('i', { class: 'fspin', 'aria-hidden': 'true' }), s?.again ? h('button', { class: 'fagain', type: 'button', data: { k: 'fagain' }, onclick: () => on.status() }, h('i', { class: 'fdot bad', 'aria-hidden': 'true' }), `${s.text} · ${LAYER_TEXT.again}`) : s && h('span', {}, s.text)].filter(Boolean))
      }
      keys.replaceChildren(...[['↑↓←→', 'move'], ['⏎', 'play'], ['tab', 'filters'], ['esc', 'back to ' + m.page]].flatMap(([k, t], n) => [n ? ' · ' : '', h('kbd', {}, k), ' ' + t]))
      late.replaceChildren(...[!start && !m.lone && (m.waiting || m.order) && h('button', { class: 'fmore', type: 'button', data: { k: 'fmore' }, onclick: () => on.sortIn() }, m.waiting ? `${m.waiting} more ${m.waiting === 1 ? 'result' : 'results'}` : LAYER_TEXT.order)].filter(Boolean))
      const bare = start || m.lone || m.empty
      el.classList.toggle('bare', !!bare)
      const says = (m.says || []).map(say)
      const more = (m.more || []).map(x => quiet(x.label, () => on.say('more', x.id), 'next:' + x.id))
      const end = [more.length > 0 && h('p', { class: 'fsay fend' }, more), ...(m.troubles || []).map(t => h('p', { class: 'fsay ftrouble', dir: 'auto' }, t)), m.net].filter(Boolean)
      if (m.lone) res.replaceChildren(m.lone)
      else if (start) {
        res.replaceChildren(...[
          m.recent.length > 0 && label('searched today'),
          m.recent.length > 0 && h('div', { class: 'fwords' }, m.recent.map((t, n) => h('button', { class: 'fchip', type: 'button', dir: 'auto', data: { k: 'frec:' + n }, onclick: () => on.mean(t) }, t))),
          m.deck.length > 0 && label('go on with'),
          m.deck.length > 0 && h('div', { class: 'fgrid' }, m.deck)].filter(Boolean))
      } else if (m.empty) {
        const e = m.empty
        res.replaceChildren(...says, h('div', { class: 'fnone' }, h('p', { class: 'big' }, e.big), e.small && h('p', { class: 'small' }, e.small),
          e.acts.length > 0 && h('div', { class: 'facts' }, e.acts.map(a => h('button', { class: 'btn' + (a.main ? '' : ' sec'), type: 'button', data: { k: 'fnone:' + a.id, ...(a.id === 'link' || a.id === 'plugins' ? { pad: 'no' } : {}) }, onclick: () => on.empty(a.id, a.value) }, a.label)))), ...end)
      } else {
        const t = m.top
        const hit = t && h('div', { class: 'ftop' }, h('button', { class: 'ftopgo', type: 'button', data: { k: 'ftop', pad: 'skip' }, onclick: ev => on.press(t.id, ev) }, on.art(t, 'top'), h('span', { class: 'ftoph' }, h('span', { class: 'fh', dir: 'auto' }, title(t, m.words)), h('span', { class: 'fmeta', dir: 'auto' }, metaWords(t)), reason(t.r))),
          h('button', { class: 'btn', type: 'button', data: { k: 'ftopplay', pad: 'skip' }, onclick: () => on.play(t, t.copies[0]) }, verb(t.copies[0])))
        res.replaceChildren(...[...says, hit,
          ...m.groups.flatMap(g => [(m.groups.length > 1 || g.kind === 'weak') && label(g.label), h('div', { class: g.kind === 'weak' ? 'fgrid fmix' : 'fgrid' }, g.works.map(w => tile(w, m))), g.more > 0 && h('p', { class: 'fsay fend' }, quiet(`show ${g.more} more`, () => on.widen(g.kind), 'wide:' + g.kind))]), ...end].filter(Boolean))
      }
      const there = new Set(m.list.map(w => w.id))
      for (const id of kept.keys()) if (!there.has(id)) kept.delete(id)
      pane.replaceChildren(...(!bare && m.cur ? paneKids(m.cur, m) : []))
      res.scrollTop = top
    },
    paneKids,
    tiles: () => [...res.querySelectorAll('.ftile')],
    chips: () => [...line.querySelectorAll('.fchip')],
    /** The chosen card's tile wears its ring; nothing else is drawn. */
    ring (id) { for (const t of res.querySelectorAll('.ftile')) { const is = t.dataset.id === id; t.classList.toggle('cur', is); if (is) t.setAttribute('aria-current', 'true'); else t.removeAttribute('aria-current') } },
    paneNow (w, m) { pane.replaceChildren(...(w ? paneKids(w, m) : [])) }
  }
}
