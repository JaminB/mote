// `mote.networks`: what a plugin can do with a network beside torrents (PLUGINS.md, "Networks"). Everything that decides is here: who may
// ask what and when, whose handle it is, how often, what is told and in which order. Pure: the bridge's calls, the clock, the sheet
// the user answers and what the page does with an item are handed in (app.js; test/network-bridge.js stands in for the bridge).
//
// A plugin gets rows without names of people (networks.js forPlugin), the state of a network and nothing else about it. A search is
// seen by others under the owner's name, so it goes out only with the words the user typed or after a press, and then Mote shows it.
// Nothing is fetched before the user has said so in Mote's own sheet.
import { PluginError } from './plugin-rpc.js'
import { createBudget, BUDGETS } from './plugin-api.js'
import { recordable } from './netitem.js'
import { forPlugin, listingForPlugin, handleKind, statesOf, quoted, firstWord, NET_STATES, NETS_SINCE, USE_TEXT } from './networks.js'

export const NET_LIMITS = {
  query: [2, 120], // characters
  open: 2, // searches of one plugin; one more closes the oldest
  rows: 2000,
  kept: 10 * 60000, // ms a finished search stays readable
  handles: 20000, // one plugin's, the longest unused go first
  idle: 2 * 60 * 60000, // ms a handle lives without use
  results: 200, // rows of one answer
  wait: 10000, // ms results() may wait for a row
  list: 200, // files of one fetch by name
  unfinished: 64, // files of one plugin still on their way when it asks for more
  transfers: 500,
  asked: 50, // searches after a press, listed until the page closes
  place: 60000, // ms one press opens a folder and its further pages
  folder: 2000, // files read for the sheet
  line: 5000, // ms the line about a search stands at least, however short the search was
  arm: 500, // ms without a press before the buttons of Mote's sheet act
  tell: 1000 // ms between two events about one search or one file
}
const PULL = 200 // rows asked of the bridge at once
const PACE = 500 // ms between two questions about one search
const GONE = 'that is no longer known; search again'
const HEX40 = /^[0-9a-f]{40}$/
const WHYS = ['offline', 'refused', 'full', 'unreachable', 'gone', 'cut', 'slow', 'gate', 'disk', 'changed', 'limit']
const FINAL = ['done', 'failed', 'cancelled']

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v)
const err = (code, msg) => new PluginError(code, msg)
const bad = msg => err('bad-args', msg)
const notFound = () => err('not-found', GONE)
const num = v => typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0
const last = path => String(path).split('/').pop()
const newKey = () => btoa(String.fromCharCode(...globalThis.crypto.getRandomValues(new Uint8Array(16)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
/** The words of a text as the rule for a plugin's search compares them: split at whatever is no letter or digit. */
export const wordsOf = text => String(text).normalize('NFC').split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean)
/**
 * A query made only of typed words, each at most as often as it was typed -> what is sent: those words as they were typed,
 * with one space between. null when it holds anything else. The plugin's own spelling and marks go nowhere.
 */
export function onlyTyped (query, typed) {
  const left = wordsOf(typed)
  const out = []
  for (const w of wordsOf(query)) {
    const i = left.findIndex(x => x.toLowerCase() === w.toLowerCase())
    if (i < 0) return null
    out.push(...left.splice(i, 1))
  }
  return out.length ? out.join(' ') : null
}

/**
 * deps: { now, timers, sleep(ms),
 *   bridge: { search(id, { q, kind, for }), results(sid, { after, limit, wait }), close(sid), browse(body), items(body) },
 *   facts() -> { bridge: 'none' | 'silent' | 'ok', speaks, drivers, states }, alive() is the bridge answering,
 *   activation, emit(pid, data) an event for that plugin alone,
 *   sheet(model) -> { next() -> { act, picks } or null for no, show(model), close() } or null while another dialog is open,
 *   take(item, pid) the item goes into the library, play({ h, i }), stop(h, i) the bridge fetches it no longer,
 *   file(h, i) -> { whole, mode } or null (asked anew), had(h, i) the same as it is known now,
 *   size(bytes) in words, changed() the lines or the list of searches changed }
 */
export function createPluginNetworks (deps) {
  const { now, timers } = deps
  const live = new Map() // plugin id -> what it holds since it started
  const spent = new Map() // plugin id -> its budgets, which outlive a restart
  const asked = new Map() // plugin id -> its searches after a press, the newest first
  const permits = new Map() // plugin id -> Set of { typed, left }: its search() runs for what the user typed
  let lines = [] // { pid, plugin, name, query, from, over } searches after a press that run
  let sheet = null

  /* ---- what the bridge says ---- */
  const NOBODY = { bridge: 'none', speaks: [], drivers: [], states: [] }
  let view = NOBODY
  let asking = null
  let heard = null // the last message of the stream, newer than any answer
  let turn = 0
  function known () { return (asking ||= read()) }
  async function read () {
    const mine = ++turn
    const got = await deps.facts().catch(() => ({ ...NOBODY, bridge: 'silent' }))
    if (mine !== turn) return known()
    if (got.bridge !== 'ok') asking = null // asked again the next time
    view = { ...NOBODY, ...got, states: heard || got.states || [] }
    tellStates()
  }
  const facts = id => view.drivers.find(d => d.id === id) || null
  // where Mote makes the name, a network that was never searched is off, and a typed search is what connects it: a plugin may try
  const unmade = id => !!facts(id)?.makesName && view.states.find(s => s.id === id)?.why === 'first-use'
  const stateOf = id => {
    const state = (deps.alive() && view.bridge === 'ok' && facts(id) && view.states.find(s => s.id === id)?.state) || 'unavailable'
    return state === 'off' && unmade(id) ? 'ready' : state
  }
  const callName = n => facts(n.id)?.name || quoted(n.name)
  const refusal = (n, state = stateOf(n.id)) => err('unavailable', {
    off: `${callName(n)} is off`,
    'signed-out': `not signed in to ${callName(n)}`,
    connecting: `${callName(n)} is connecting`,
    refused: `${callName(n)} refused the sign-in`,
    stopped: 'stopped: Mote sends nothing right now'
  }[state] || (view.bridge === 'old' ? `networks need bridge ${NETS_SINCE} or newer` : view.bridge !== 'ok' || !deps.alive() ? 'networks need the bridge' : `this bridge has no "${n.id}"`))
  function tellStates () {
    for (const s of live.values()) {
      for (const n of s.nets) {
        const state = stateOf(n.id)
        const was = s.told.get(n.id)
        s.told.set(n.id, state)
        if (was === undefined || was === state) continue
        deps.emit(s.pid, { type: 'state', id: n.id, state })
        if (state !== 'ready') for (const S of s.searches.values()) if (S.net === n.id) finish(s, S)
        for (const T of s.transfers) if (T.net === n.id && !T.over) move(s, T, state === 'ready' ? { state: 'asking', why: null } : { state: 'stopped', why: state === 'stopped' ? 'gate' : null })
      }
    }
  }

  /* ---- a plugin's own ---- */
  function start (plugin) {
    let s = live.get(plugin.id)
    if (s) return s
    s = {
      pid: plugin.id,
      name: plugin.name,
      granted: plugin.granted,
      nets: plugin.manifest.networks || [],
      key: (deps.newKey || newKey)(), // whose handles they are, for the bridge; made anew at each start and never the plugin's to see
      over: false,
      told: new Map(),
      handles: new Map(), // handle -> { net, at, row? } the longest unused first
      searches: new Map(),
      closed: new Set(),
      places: new Map(), // folder or person -> { until, next: a cursor handed out -> the bridge's }
      cursors: 0,
      got: new Map(), // a file's handle -> { h, i }
      transfers: [] // the newest first
    }
    live.set(plugin.id, s)
    known().then(tellStates)
    return s
  }
  function stop (pid) {
    const s = live.get(pid)
    if (!s) return
    live.delete(pid)
    s.over = true
    for (const S of s.searches.values()) drop(s, S)
    for (const T of s.transfers) timers.clearTimeout(T.timer)
    if (sheet?.pid === pid) sheet.box.close()
  }
  const still = s => { if (s.over) throw err('stopped', 'the plugin stopped') }
  function spend (s, rule, net = '') {
    const mine = spent.get(s.pid) || spent.set(s.pid, new Map()).get(s.pid)
    const k = rule + ' ' + net
    const b = mine.get(k) || mine.set(k, createBudget(BUDGETS[rule], now)).get(k)
    if (b.spend()) return
    const word = { netList: 'lists', netSearch: 'searches', netResults: 'calls of results', netBrowse: 'folders', netFetch: 'fetches', netTransfers: 'calls of transfers' }[rule]
    const [n, ms] = BUDGETS[rule][0]
    throw err('limit', `too many ${word}; at most ${n} in ${ms / 1000} s; try again in ${b.wait()} s`)
  }
  const press = (s, what) => { if (!deps.activation.take(s.pid)) throw err('activation', `${what} only right after the user presses something in this plugin`) }

  /* ---- handles ---- */
  function keep (s, handle, what) {
    if (!handleKind(handle)) return
    const was = s.handles.get(handle)
    s.handles.delete(handle)
    s.handles.set(handle, { ...was, ...what, at: now() })
    while (s.handles.size > NET_LIMITS.handles) s.handles.delete(s.handles.keys().next().value)
  }
  function handle (s, v, kinds, what) {
    if (!kinds.includes(handleKind(v) || '-')) throw bad(what)
    const k = s.handles.get(v)
    if (k && now() - k.at > NET_LIMITS.idle) s.handles.delete(v)
    else if (k) { keep(s, v, {}); return k }
    throw notFound()
  }
  // row: as the bridge gave it, for Mote's own sheet. -> the plugin's copy
  function keepRow (s, net, raw) {
    const row = forPlugin(raw)
    if (!row) return null
    const fromName = typeof raw.fromName === 'string' ? raw.fromName.slice(0, 64) : ''
    keep(s, row.file, { net, row, fromName })
    keep(s, row.folder, { net, fromName })
    keep(s, row.from, { net, fromName })
    return row
  }
  const shown = (s, row) => ({ ...row, have: s.got.get(row.file) || null })

  /* ---- what is refused ---- */
  function declared (s, id, use) {
    if (typeof id !== 'string') throw bad('a network is named by its id')
    const n = s.nets.find(x => x.id === id)
    if (!n) throw err('permission', `the network "${id.slice(0, 40)}" is not in this plugin's "networks"`)
    if (use && !n.use.includes(use)) throw err('permission', `this plugin did not ask to ${use} on "${id}"`)
    return n
  }
  async function ready (s, n, use) {
    await known()
    still(s)
    const f = facts(n.id)
    if (f && use !== 'fetch' && use && !f.can.includes(use)) throw err('permission', `"${n.id}" has no ${use === 'browse' ? 'lists' : use}`)
    if (stateOf(n.id) !== 'ready') throw refusal(n)
    return f
  }
  /** A bridge's refusal in the plugin's words: never its own text, a name or an address. */
  function wrong (e, n) {
    if (e instanceof PluginError) return e
    const word = String(e?.message || '')
    const again = e?.retry > 0 ? `; try again in ${Math.ceil(e.retry)} s` : ''
    switch (e?.status) {
      case 400: return bad({ 'one-folder': 'files of one folder at a time', kind: `"${n.id}" does not give files of this kind`, 'no-search': `"${n.id}" has no search`, 'no-top': `"${n.id}" has no list to open` }[word] || 'the bridge refused that')
      case 403: return word === 'not-this-computer' ? err('unavailable', 'search once on the computer Mote runs on') : err('failed', 'the bridge did not answer')
      case 404: return word === 'no-driver' ? err('unavailable', `this bridge has no "${n.id}"`) : notFound()
      case 409:
        if (word === 'cache-off') return err('failed', 'the cache is off')
        if (word === 'changed') return err('failed', 'the folder is not as it was shown; look again')
        if (word === 'too-large') return err('failed', 'that is larger than the cache')
        return NET_STATES.includes(word) && word !== 'ready' ? refusal(n, word) : err('failed', 'the bridge refused that')
      case 429: return err('limit', `too many requests for "${n.id}" from this bridge${again}`)
      case 502: return err('failed', 'the other side could not be reached')
      case 503: return err('limit', 'the bridge is busy' + again)
      case 504: return err('failed', 'the other side did not answer')
      case 507: return err('failed', 'the disk is full')
      default: return err('failed', 'the bridge did not answer')
    }
  }
  const ask = async (s, n, call) => { try { return await call() } catch (e) { throw wrong(e, n) } finally { still(s) } }

  /* ---- searches ---- */
  function wake (S) { for (const fn of [...S.waiting]) fn() }
  function tellSearch (s, S) {
    timers.clearTimeout(S.timer)
    S.timer = null
    S.toldAt = now()
    S.told = S.rows.length
    deps.emit(s.pid, { type: 'results', search: S.id, count: S.rows.length, done: S.done })
  }
  function grew (s, S) {
    if (S.timer || S.told === S.rows.length) return
    const wait = S.toldAt + NET_LIMITS.tell - now()
    if (wait <= 0) tellSearch(s, S); else S.timer = timers.setTimeout(() => tellSearch(s, S), wait)
  }
  function finish (s, S) {
    if (S.done || S.closed) return
    S.done = true
    S.until = now() + NET_LIMITS.kept
    tellSearch(s, S)
    wake(S)
    endLine(S)
  }
  // closed by the plugin, for a newer one, or with the plugin: no event
  function drop (s, S) {
    s.searches.delete(S.id)
    s.closed.add(S.id)
    if (s.closed.size > 200) s.closed.delete(s.closed.values().next().value)
    S.closed = true
    timers.clearTimeout(S.timer)
    wake(S)
    endLine(S)
    Promise.resolve(deps.bridge.close(S.id)).catch(() => {})
  }
  async function pull (s, S) {
    let after = 0
    let missed = 0
    while (!S.closed && !S.done) {
      const at = now()
      let r = null
      try { r = await deps.bridge.results(S.id, { after, limit: PULL, wait: 1000 }) } catch (e) {
        if (e?.status === 404 || ++missed > 3) return finish(s, S) // the bridge started again, or is gone
      }
      if (S.closed || S.done) return
      const items = Array.isArray(r?.items) ? r.items : []
      if (r) {
        missed = 0
        for (const raw of items) { const row = S.rows.length < NET_LIMITS.rows && keepRow(s, S.net, raw); if (row) S.rows.push(row) }
        S.people = num(r.people)
        S.cut = num(r.cut)
        after = Number.isInteger(r.next) && r.next > after ? r.next : after + items.length
        if (r.done === true && items.length < PULL) return finish(s, S)
        if (items.length) { grew(s, S); wake(S) }
      }
      const rest = PACE - (now() - at)
      if (items.length < PULL && rest > 0) await deps.sleep(rest)
    }
  }
  function startLine (s, n, query) {
    const line = { pid: s.pid, plugin: s.name, name: callName(n), query, from: now(), over: false }
    lines.push(line)
    const list = asked.get(s.pid) || asked.set(s.pid, []).get(s.pid)
    list.unshift({ id: n.id, name: callName(n), query, at: now() })
    list.splice(NET_LIMITS.asked)
    deps.changed()
    return line
  }
  function endLine (S) {
    const line = S.line
    if (!line || line.over) return
    line.over = true
    const go = () => { lines = lines.filter(x => x !== line); deps.changed() }
    const wait = line.from + NET_LIMITS.line - now()
    if (wait > 0) timers.setTimeout(go, wait); else go()
  }

  async function search (s, id, query, opts) {
    const n = declared(s, id, 'search')
    if (typeof query !== 'string') throw bad('query must be text')
    const q = query.trim()
    const [min, max] = NET_LIMITS.query
    if (q.length < min || q.length > max || /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]/u.test(q) || !/[\p{L}\p{N}]/u.test(q)) throw bad(`query must be ${min} to ${max} characters, with a letter or digit and nothing that cannot be seen`)
    if (opts != null && !isObj(opts)) throw bad('opts must be { kind }')
    const kind = opts?.kind ?? 'audio'
    if (kind !== 'audio' && kind !== 'any') throw bad('kind must be "audio" or "any"')
    await ready(s, n, 'search')
    const mine = [...permits.get(s.pid) || []].filter(p => p.left > 0)
    const fits = mine.map(p => ({ p, sent: onlyTyped(q, p.typed) })).find(x => x.sent)
    // only words the owner typed may connect it
    if (!fits && unmade(id)) throw refusal(n, 'off')
    if (!fits) {
      if (mine.length && !deps.activation.held(s.pid)) throw bad('search only for what was typed')
      press(s, 'search works')
    }
    spend(s, 'netSearch', id)
    if (fits) fits.p.left--
    while (s.searches.size >= NET_LIMITS.open) drop(s, s.searches.values().next().value)
    const sent = fits ? fits.sent : q.replace(/\s+/g, ' ')
    const line = fits ? null : startLine(s, n, sent)
    let r
    try {
      // declared() above is the word that this plugin, which runs, names it
      const first = firstWord(fits && 'typed', facts(id), true, kind)
      r = await deps.bridge.search(id, { q: sent, kind, for: s.key, ...(first && { first }) })
      if (handleKind(r?.search) !== 's') throw new Error('no handle')
    } catch (e) { endLine({ line }); throw wrong(e, n) }
    const S = { id: r.search, net: id, rows: [], people: 0, cut: 0, done: false, closed: false, until: Infinity, timer: null, toldAt: -Infinity, told: 0, waiting: new Set(), line }
    s.searches.set(S.id, S)
    if (s.over) { drop(s, S); still(s) }
    while (s.searches.size > NET_LIMITS.open) drop(s, s.searches.values().next().value) // two asked at once
    pull(s, S)
    return { search: S.id }
  }
  const openSearch = (s, v) => {
    if (handleKind(v) !== 's') throw bad('search must be the handle that search() gave')
    const S = s.searches.get(v)
    if (S && now() > S.until) { drop(s, S); throw notFound() }
    if (!S) throw notFound()
    return S
  }
  const whole = (v, min, max, name, or) => {
    if (v == null) return or
    if (!Number.isInteger(v) || v < min || v > max) throw bad(`${name} must be a whole number from ${min} to ${max}`)
    return v
  }
  async function results (s, v, opts) {
    if (opts != null && !isObj(opts)) throw bad('opts must be { after, limit, wait }')
    const S = openSearch(s, v)
    const after = whole(opts?.after, 0, NET_LIMITS.rows, 'after', 0)
    const limit = whole(opts?.limit, 1, NET_LIMITS.results, 'limit', 100)
    const wait = whole(opts?.wait, 0, NET_LIMITS.wait, 'wait', 0)
    await ready(s, declared(s, S.net, 'search'), 'search')
    spend(s, 'netResults')
    if (S.rows.length <= after && !S.done && wait) {
      await new Promise(resolve => {
        const go = () => { timers.clearTimeout(t); S.waiting.delete(go); resolve() }
        const t = timers.setTimeout(go, wait)
        S.waiting.add(go)
      })
      still(s)
      if (S.closed) throw notFound()
    }
    const items = S.rows.slice(after, after + limit)
    for (const row of items) keep(s, row.file, {})
    return { items: items.map(row => shown(s, row)), next: after + items.length, done: S.done, cut: S.cut, people: S.people }
  }
  function close (s, v) {
    if (handleKind(v) !== 's') throw bad('search must be the handle that search() gave')
    const S = s.searches.get(v)
    if (S) drop(s, S)
    else if (!s.closed.has(v)) throw notFound()
    return true
  }

  /* ---- folders ---- */
  function keepListing (s, net, raw, top = false) {
    const list = listingForPlugin(raw, { top })
    if (!list) throw err('failed', 'the bridge did not answer')
    const fromName = typeof raw.fromName === 'string' ? raw.fromName.slice(0, 64) : ''
    keep(s, list.folder, { net, fromName })
    keep(s, list.from, { net, fromName })
    list.files = raw.files.map(x => keepRow(s, net, { ...x, fromName: x?.fromName ?? fromName })).filter(Boolean)
    for (const d of list.folders) keep(s, d.folder, { net, fromName })
    return list
  }
  async function browse (s, at, opts) {
    if (opts != null && !isObj(opts)) throw bad('opts must be { after }')
    const top = isObj(at) && Object.keys(at).join() === 'network'
    const net = top ? at.network : handle(s, at, 'dp', 'browse needs a folder, a person or { network }').net
    const n = declared(s, net, 'browse')
    const place = top ? 'top ' + net : at
    const after = opts?.after ?? null
    const seen = s.places.get(place)
    if (after != null && !(typeof after === 'string' && seen?.next.has(after))) throw bad('after must be the "next" of the page before')
    await ready(s, n, 'browse')
    if (!(seen && now() <= seen.until)) press(s, 'browse works')
    spend(s, 'netBrowse', net)
    const here = seen && now() <= seen.until ? seen : { until: now() + NET_LIMITS.place, next: seen?.next || new Map() }
    s.places.delete(place)
    s.places.set(place, here)
    if (s.places.size > 200) s.places.delete(s.places.keys().next().value)
    const list = keepListing(s, net, await ask(s, n, () => deps.bridge.browse({ ...(top ? { network: net } : { at }), ...(after != null && { after: seen.next.get(after) }), for: s.key })), top || handleKind(at) === 'p')
    // the bridge's own cursor can hold anything: the plugin gets one of the page's
    let next = null
    if (list.next != null) { next = 'c' + ++s.cursors; here.next.set(next, list.next) }
    return { ...list, next, files: list.files.map(row => shown(s, row)) }
  }
  // Every file directly in a folder, for Mote's own sheet: the plugin gets nothing of it.
  async function readFolder (s, n, folder) {
    const rows = []
    let after = null
    do {
      const list = keepListing(s, n.id, await ask(s, n, () => deps.bridge.browse({ at: folder, ...(after != null && { after }), for: s.key })))
      rows.push(...list.files)
      after = list.files.length ? list.next : null
    } while (after != null && rows.length <= NET_LIMITS.folder)
    // one that goes on was not read whole: it is never fetched as "the folder"
    return Object.assign(rows.slice(0, NET_LIMITS.folder), { cut: after != null || rows.length > NET_LIMITS.folder })
  }

  /* ---- fetching ---- */
  // Mote's sheet. rows: the files; pick: the user chooses among them; more: the folder can still be read.
  const ROWS = 200
  function model (s, n, who, { rows = null, picked = null, lead = null, acts, more = false, problem = null }) {
    const list = rows || []
    const size = deps.size(list.reduce((t, r) => t + r.size, 0))
    const hidden = list.length - ROWS
    const out = hidden > 0 ? (list.cut ? USE_TEXT.restOver : USE_TEXT.restOut(hidden)) : null
    const ticked = list.cut ? USE_TEXT.over(list.length) : USE_TEXT.folder(list.length, size) // cut: there are more than were read
    return {
      title: lead ? `${quoted(s.name)} · ${callName(n)}` : list.length === 1 ? list[0].name : callName(n),
      lead,
      of: USE_TEXT.of(who, callName(n)),
      busy: rows ? null : USE_TEXT.reading,
      problem,
      rows: list.slice(0, ROWS).map(r => ({ file: r.file, name: r.name, size: deps.size(r.size), picked: picked ? picked.has(r.file) : null })),
      // files without a box go with the others only while every box is ticked: `some` is what holds as soon as one is not
      rest: hidden > 0 && !(picked && list.cut) ? USE_TEXT.rest(hidden) : out,
      sum: rows && (!picked ? USE_TEXT.sum : list.cut ? () => ticked : USE_TEXT.whole)(list.length, size),
      some: rows && picked ? { rest: out, sum: ticked } : null,
      acts: rows?.length ? acts : [],
      more
    }
  }
  function openSheet (s, m) {
    const box = !sheet && deps.sheet(m)
    if (!box) throw err('activation', 'another question is open')
    sheet = { pid: s.pid, box }
    return box
  }
  // What was read for the sheet, or null: the user closed it meanwhile. Nothing can be agreed to before the files are shown.
  const unlessClosed = (box, reading) => Promise.race([reading, new Promise(resolve => { box.next().then(a => { if (!a) resolve(null) }) })])
  function closeSheet (box) { box.close(); if (sheet?.box === box) sheet = null }

  // The bridge makes the item and fetches; rows: what was asked for, in order.
  async function make (s, n, rows, { folder = null, mode, who }) {
    let item
    try { item = await deps.bridge.items({ ...(folder ? { folder } : { files: rows.map(r => r.file) }), mode, count: rows.length, size: rows.reduce((t, r) => t + r.size, 0), by: s.pid, for: s.key }) } catch (e) { throw wrong(e, n) }
    const at = new Map((Array.isArray(item?.files) ? item.files : []).map((f, i) => [last(f?.path), { i: Number.isInteger(f?.index) ? f.index : i, f }]))
    const files = rows.map(r => ({ file: r.file, row: r, ...at.get(r.name) })).filter(x => x.i != null)
    if (typeof item?.infoHash !== 'string' || !HEX40.test(item.infoHash) || item.net !== n.id || !recordable(item) || !files.length) throw err('failed', 'the bridge did not answer')
    const had = files.map(x => deps.had(item.infoHash, x.i)) // before the page takes the answer
    deps.take(item, s.pid) // also when the plugin stopped meanwhile: the user agreed, and it is theirs
    return { h: item.infoHash, name: typeof item.name === 'string' && item.name !== who ? item.name : '', files, had }
  }
  const unfinished = s => s.transfers.filter(T => !T.over).length

  async function fetch (s, what, opts) {
    if (opts != null && !isObj(opts)) throw bad('opts must be { keep, play }')
    for (const k of ['keep', 'play']) if (opts?.[k] != null && typeof opts[k] !== 'boolean') throw bad(`${k} must be true or false`)
    const keepIt = opts?.keep === true
    const play = opts?.play === true
    const folder = typeof what === 'string' ? what : null
    let n; let rows = null; let who
    if (folder != null) {
      const k = handle(s, folder, 'd', 'fetch needs a folder, or a list of files')
      n = declared(s, k.net, 'fetch')
      who = k.fromName
    } else {
      if (!Array.isArray(what) || !what.length || what.length > NET_LIMITS.list) throw bad(`fetch needs a folder, or a list of 1 to ${NET_LIMITS.list} files`)
      const ks = [...new Set(what)].map(x => handle(s, x, 'f', 'each file must be the handle of a file'))
      n = declared(s, ks[0].net, 'fetch')
      if (ks.some(k => k.net !== ks[0].net || k.row.folder !== ks[0].row.folder)) throw bad('files of one folder at a time')
      rows = ks.map(k => k.row)
      who = ks[0].fromName
    }
    if (keepIt && !s.granted.has('cache.write')) throw err('permission', 'keep needs the "cache.write" permission')
    if (play && !s.granted.has('player.control')) throw err('permission', 'play needs the "player.control" permission')
    await ready(s, n, 'fetch')
    if (unfinished(s) >= NET_LIMITS.unfinished) throw err('limit', 'too many downloads waiting; let some finish')
    press(s, 'fetch works')
    spend(s, 'netFetch', n.id)
    const acts = [{ id: 'fetch', label: 'fetch' }]
    const draw = () => model(s, n, who, { rows, acts, lead: rows ? USE_TEXT.asks(quoted(s.name), rows.length, { keep: keepIt, play }) : null })
    const box = openSheet(s, { ...draw(), title: `${quoted(s.name)} · ${callName(n)}` })
    try {
      if (!rows) {
        rows = await unlessClosed(box, readFolder(s, n, folder))
        if (rows && !rows.length) throw err('not-found', 'no files in that folder')
        if (rows?.cut) throw err('limit', USE_TEXT.tooMany(NET_LIMITS.folder))
        if (rows) box.show(draw())
      }
      if (!rows || !(await box.next())) throw err('activation', 'the user did not confirm')
    } finally { closeSheet(box) }
    still(s)
    if (stateOf(n.id) !== 'ready') throw refusal(n)
    const mode = keepIt ? 'keep' : 'warm'
    const made = await make(s, n, rows, { folder: rows.length > NET_LIMITS.list ? folder : null, mode, who })
    made.files.forEach((x, k) => track(s, n, made, x, made.had[k], mode))
    if (play) deps.play({ h: made.h, i: made.files[0].i })
    return { h: made.h, name: made.name, files: made.files.map(({ file, i }) => ({ file, i })) }
  }

  /** The user pressed a row or an action that names a handle: Mote's own sheet, and Mote fetches. The plugin hears nothing. */
  async function open (pid, v) {
    const s = live.get(pid)
    if (!s) throw notFound()
    const k = handle(s, v, 'fd', 'no file or folder')
    const n = declared(s, k.net, 'fetch')
    await ready(s, n, 'fetch')
    let folder = handleKind(v) === 'd' ? v : null
    let rows = folder ? null : [k.row]
    let picked = null
    let problem = null
    const acts = [{ id: 'play', label: 'play' }, { id: 'warm', label: 'download' }, { id: 'keep', label: 'keep' }]
    const draw = () => model(s, n, k.fromName, { rows, picked, acts, problem, more: !folder && !!k.row })
    const box = openSheet(s, draw())
    let answer
    try {
      for (;;) {
        if (!rows) {
          const got = await unlessClosed(box, readFolder(s, n, folder).catch(() => { still(s); return [] }))
          if (!got) return false
          if (got.length) { rows = got; picked = new Set(k.row ? [k.row.file] : got.map(r => r.file)) } else { rows = k.row ? [k.row] : []; picked = null; problem = USE_TEXT.noList }
          box.show(draw())
        }
        answer = await box.next()
        if (answer?.act !== 'more') break
        folder = k.row.folder
        rows = null
        problem = null
        box.show(draw())
      }
    } finally { closeSheet(box) }
    if (!answer) return false
    still(s)
    // the files without a box count only when every box is ticked: then it is the whole folder
    const all = !picked || (!rows.cut && rows.slice(0, ROWS).every(r => answer.picks.includes(r.file)))
    const want = all ? rows : rows.slice(0, ROWS).filter(r => answer.picks.includes(r.file))
    if (!want.length) return false
    if (stateOf(n.id) !== 'ready') throw refusal(n)
    const whole = want.length > NET_LIMITS.list // never but for all of them
    const made = await make(s, n, want, { folder: whole ? folder : null, mode: answer.act === 'play' ? 'stream' : answer.act, who: k.fromName })
    if (answer.act === 'play') deps.play({ h: made.h, i: made.files[0].i })
    return true
  }

  /* ---- downloads ---- */
  function track (s, n, { h }, { i, file, row }, had, mode) {
    if (s.over) return
    s.got.set(file, { h, i })
    if (s.got.size > NET_LIMITS.handles) s.got.delete(s.got.keys().next().value)
    const was = s.transfers.find(T => T.h === h && T.i === i)
    if (was && !was.over) return
    s.transfers = s.transfers.filter(T => T !== was)
    const there = had?.whole === true
    // one that was here or coming already is not this plugin's to cancel
    const T = { net: n.id, h, i, file, name: row.name, state: 'asking', have: 0, length: row.size, speed: 0, eta: null, place: null, why: null, moved: false, mine: !had || (!there && had.mode === 'stream'), mode, over: false, since: now(), timer: null, toldAt: -Infinity, seen: false, missed: 0 }
    s.transfers.unshift(T)
    for (const old of s.transfers.splice(NET_LIMITS.transfers)) timers.clearTimeout(old.timer)
    if (there) move(s, T, { state: 'done' }); else tellFile(s, T)
  }
  function tellFile (s, T) {
    timers.clearTimeout(T.timer)
    T.timer = null
    T.toldAt = now()
    const { h, i, state, have, length, place, why } = T
    deps.emit(s.pid, { type: 'transfer', h, i, state, have, length, place, why })
  }
  function move (s, T, next) {
    const was = { state: T.state, have: T.have, place: T.place }
    Object.assign(T, next)
    if (T.state === 'done') T.have = T.length
    if (T.state !== 'fetching') { T.speed = 0; T.eta = null }
    if (T.state !== 'queued') T.place = null
    if (T.state !== 'failed' && T.state !== 'stopped') T.why = null
    if (FINAL.includes(T.state)) T.over = true
    if (T.state !== was.state) return tellFile(s, T)
    if ((T.have === was.have && T.place === was.place) || T.timer) return
    const wait = T.toldAt + NET_LIMITS.tell - now()
    if (wait <= 0) tellFile(s, T); else T.timer = timers.setTimeout(() => tellFile(s, T), wait)
  }
  // Out of the bridge's list: it is whole, or nobody fetches it any more. Only the bridge's own state says which.
  async function settle (s, T) {
    if (T.settling) return
    T.settling = true
    try {
      const f = await deps.file(T.h, T.i)
      if (T.over || s.over) return
      if (f?.whole) move(s, T, { state: 'done' })
      else if (!f || f.mode === 'stream') move(s, T, { state: 'cancelled' })
    } catch { /* asked again with the next list */ } finally { T.settling = false }
  }
  /** The bridge's list of what it fetches (`_dl`), as it came. */
  function downloads (raw) {
    if (!live.size || !isObj(raw) || !Array.isArray(raw.items)) return
    const items = new Map(raw.items.filter(isObj).map(it => [it.infoHash, it]))
    for (const s of live.values()) {
      for (const T of s.transfers) {
        if (T.over) continue
        const moved = Array.isArray(raw.moved) && raw.moved.find(m => m?.h === T.h && m.i === T.i && m.at > (T.movedAt ?? T.since))
        if (moved) { s.got.delete(T.file); Object.assign(T, { moved: true, movedAt: moved.at, file: null, have: 0 }) }
        const it = items.get(T.h)
        const f = Array.isArray(it?.files) && it.files.find(x => x?.index === T.i)
        if (!f) { if (!(it?.more > 0) && (T.seen || ++T.missed > 1)) settle(s, T); continue }
        T.seen = true
        const state = { paused: 'stopped', waiting: 'queued' }[f.status] || (['asking', 'queued', 'fetching', 'stopped', 'failed'].includes(f.status) ? f.status : null)
        if (!state || (stateOf(T.net) !== 'ready' && state !== 'failed')) continue
        move(s, T, {
          state,
          have: Math.min(num(f.have), T.length),
          speed: num(f.down),
          eta: typeof f.eta === 'number' ? num(f.eta) : null,
          place: state === 'queued' && Number.isInteger(f.place) ? f.place : null,
          why: state === 'failed' ? (WHYS.includes(f.why) ? f.why : null) : f.status === 'stopped' ? 'gate' : null
        })
      }
    }
  }
  const transfers = s => {
    spend(s, 'netTransfers')
    return s.transfers.map(({ h, i, file, name, state, have, length, speed, eta, place, why, moved }) => ({ h, i, file, name, state, have, length, speed, eta, place, why, moved }))
  }
  async function cancel (s, h, i) {
    if (typeof h !== 'string' || !HEX40.test(h)) throw bad('h must be the "h" of a transfer')
    if (i != null && (!Number.isInteger(i) || i < 0)) throw bad('i must be the "i" of a transfer')
    // the user chose something else for the file since: it is theirs
    const mine = s.transfers.filter(T => T.h === h && (i == null || T.i === i) && !T.over && T.mine && [undefined, T.mode].includes(deps.had(T.h, T.i)?.mode))
    if (!mine.length) throw notFound()
    for (const T of mine) {
      await ask(s, { id: T.net, name: T.net }, () => deps.stop(T.h, T.i))
      if (!T.over) move(s, T, { state: 'cancelled' })
    }
    return true
  }

  /** The calls for buildApi: { method: { perm, fn } }. */
  function entries (plugin) {
    if (!plugin.granted.has('networks')) return Object.fromEntries(CALLS.map(m => [m, { perm: 'networks', fn: () => { throw err('permission', 'permission "networks" was not granted') } }]))
    const s = start(plugin)
    const fns = {
      list: async () => {
        spend(s, 'netList')
        await known()
        return s.nets.map(n => {
          const f = facts(n.id)
          return { id: n.id, name: f?.name || n.name, state: stateOf(n.id), can: f ? n.use.filter(u => u === 'fetch' || f.can.includes(u)) : [], ordered: f?.ordered ?? null, sources: f?.sources ?? null, kinds: f ? [...f.kinds] : [], account: f ? f.account !== 'none' : null, line: f?.line ?? null, checks: f?.checks ?? null }
        })
      },
      search: (...a) => search(s, ...a),
      results: (...a) => results(s, ...a),
      close: v => close(s, v),
      browse: (...a) => browse(s, ...a),
      fetch: (...a) => fetch(s, ...a),
      transfers: () => transfers(s),
      cancel: (...a) => cancel(s, ...a)
    }
    return Object.fromEntries(CALLS.map(m => [m, { perm: 'networks', fn: async (...a) => { still(s); return fns[m.slice(9)](...a) } }]))
  }

  // a plugin that runs hears of a network that can be used again, also when nobody asked since the bridge was away
  const again = () => { if (live.size && view.bridge !== 'ok' && deps.alive()) known() }

  return {
    entries,
    stop,
    open,
    downloads,
    /** `_net` of the bridge's stream. */
    states (raw) {
      const states = statesOf(raw)
      if (!states) return
      const first = !heard
      heard = states
      if (first) again()
      if (view.bridge === 'ok') { view = { ...view, states }; tellStates() }
    },
    /** Another bridge, this one again, or none: what was known of it is asked anew where a plugin needs it. */
    reset () { turn++; asking = null; heard = null; if (live.size) known() },
    /** The bridge stopped or began to answer. */
    tell () { tellStates(); again() },
    /**
     * Runs the plugin's search() for what the user typed. In the first round of the first page it may search one network once,
     * with words of `typed` only.
     */
    async typed (pid, typed, { page = 1, round = 0 }, run) {
      if (page !== 1 || round !== 0) return run()
      const set = permits.get(pid) || permits.set(pid, new Set()).get(pid)
      const p = { typed, left: 1 }
      set.add(p)
      try { return await run() } finally { set.delete(p) }
    },
    /** Which handles a row of this plugin's may carry. */
    rowOk: (pid, v) => { const s = live.get(pid); const k = s && 'fd'.includes(handleKind(v) || '-') && s.handles.get(v); return !!k && s.nets.some(n => n.id === k.net && n.use.includes('fetch')) },
    /** Mote's sentence for what is wrong with a plugin's network, asked for by the `notice` of its search(): the state it is in, whatever the plugin says; null when all are ready. */
    notice (pid, state) {
      const nets = live.get(pid)?.nets || []
      const n = nets.find(x => stateOf(x.id) === state) || nets.find(x => stateOf(x.id) !== 'ready')
      return (n && USE_TEXT.notice[stateOf(n.id)]?.(callName(n))) || null
    },
    /** The networks its search() could send words to, as they stand on Mote's button; '' when there is none now. */
    searches: pid => (live.get(pid)?.nets || []).filter(n => n.use.includes('search') && stateOf(n.id) === 'ready').map(callName).join(' or '),
    lines: () => lines.map(({ plugin, name, query }) => USE_TEXT.line(plugin, name, query)),
    asked: pid => asked.get(pid) || []
  }
}
const CALLS = ['list', 'search', 'results', 'close', 'browse', 'fetch', 'transfers', 'cancel'].map(m => 'networks.' + m)

/**
 * The words that were typed into this page's own search field. An address can be anybody's: a link, a plugin's row, a tab that comes back. Only the
 * last text said by the user's own keys counts, and only until the page shows anything else.
 */
export function createTyped () {
  let last = null
  let shown = false // the page follows the keys a moment later: what it shows until then is still the text before
  return {
    said (text) { last = text; shown = false },
    /** What the page shows now: the text of its search, or null for any other view. */
    shows (text) { if (text === last) shown = true; else if (shown) last = null },
    is: text => last !== null && text === last
  }
}

/** When the buttons of Mote's sheet act: ms after it was drawn or last pressed at (repeated clicks never agree). set(on) draws it. */
export function createArm ({ timers, ms = NET_LIMITS.arm, set }) {
  let on = false
  let timer = null
  const start = () => { on = false; timers.clearTimeout(timer); timer = timers.setTimeout(() => { on = true; set(true) }, ms); set(false) }
  return { start, touch: () => { if (!on) start() }, get on () { return on }, stop: () => { timers.clearTimeout(timer) } }
}
