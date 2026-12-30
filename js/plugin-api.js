// The host API a plugin can call, grouped by permission. Each entry is { perm, fn }: plugin-rpc.js
// refuses the call when the permission was not granted, then fn checks every argument. Pure: what the
// calls do to the page is handed in as `deps` (app.js), so this file decides what is allowed and how
// results are shaped, never how the page does it.
//
// Nothing here hands out the bridge's address or token, another plugin's storage, file contents,
// the page's address or anything from the DOM.
import { PluginError } from './plugin-rpc.js'
import { checkRequest, send, createLimiter } from './plugin-net.js'
import { run as runExtract, links as runLinks, text as runText } from './plugin-extract.js'
import { API_LEVEL } from './plugin-manifest.js'
import { pluginPathOk } from './routes.js'
import { reduceMagnet, reduceLink, plainName, LINK_NAME_MAX, carriesOwn } from './plugin-page.js'
import { K as HEALTH_K, needOfEntry, pluginView } from './health.js'
import { SUB_LIMITS, parseSubtitles, langTag } from './subtitles.js'
import { cutText } from './source-fields.js'
import { NET_TEXT } from './netitem.js'

export const PARSE_BUDGET = { ms: 1000, window: 5000 } // a fifth of the main thread at most, per plugin
const perfNow = () => globalThis.performance?.now?.() ?? Date.now()

// what a hidden library item is told on its first ask: what a torrent the trackers have not answered yet is told
const PENDING = Object.freeze({ facts: Object.freeze({ state: 'pending', age: 0, dht: null, own: null }), fresh: true, age: 0 })
const randomHash = () => [...globalThis.crypto.getRandomValues(new Uint8Array(20))].map(b => b.toString(16).padStart(2, '0')).join('')
export const API_LIMITS = { annotation: 4096, query: 200, results: 100, toastText: 200, toastEvery: 3000, route: 200, health: 50, returned: 500, healthFloor: 1600 }
// Side effects a plugin may cause on its own, per plugin (counted in a sliding window).
export const BUDGETS = {
  add: [[20, 60 * 1000], [200, 24 * 60 * 60 * 1000]], // library.add: 20 a minute, 200 a day
  cache: [[10, 60 * 1000], [100, 60 * 60 * 1000]], // cache.warm / cache.keep
  subtitles: [[10, 60 * 1000]], // player.subtitles.set: each one is parsed on the main thread
  health: [[6, 60 * 1000], [200, 24 * 60 * 60 * 1000]], // health.check: each may ask public trackers (cached answers count too)
  // mote.networks (plugin-networks.js); search, browse and fetch count for each network
  netList: [[30, 60 * 1000]],
  netSearch: [[6, 60 * 1000], [60, 60 * 60 * 1000], [300, 24 * 60 * 60 * 1000]], // others there see it, under the owner's name
  netResults: [[60, 60 * 1000]],
  netBrowse: [[10, 60 * 1000], [100, 24 * 60 * 60 * 1000]],
  netFetch: [[10, 60 * 1000], [100, 60 * 60 * 1000]],
  netTransfers: [[30, 60 * 1000]],
  proxyTest: [[12, 60 * 1000]] // mote.proxy.test (plugin-proxy.js)
}

/**
 * The torrents each plugin listed this session (its search results, the open actions of its views): the only
 * ones `health.check` asks about besides library items. A row that kept the plugin's own trackers is
 * remembered as such and never checked (it may be a private torrent). Memory only, `max` per plugin, the
 * oldest out first.
 */
export function createReturned ({ max = API_LIMITS.returned } = {}) {
  const by = new Map() // plugin id -> Map(hash -> own)
  const asked = new Map() // plugin id -> Map(hash -> when health.check first asked about it)
  const stand = new Map() // plugin id -> Map(private hash -> the random hash asked in its place)
  return {
    note (pid, h, own = false) {
      if (typeof h !== 'string' || !HEX40.test(h)) return false
      const m = by.get(pid) || by.set(pid, new Map()).get(pid)
      const was = m.get(h) === true
      m.delete(h)
      m.set(h, was || own === true) // once seen with its own trackers, always so
      while (m.size > max) m.delete(m.keys().next().value)
      return true
    },
    // -> 'listed' | 'own' | null
    of (pid, h) { const v = by.get(pid)?.get(h); return v === undefined ? null : v ? 'own' : 'listed' },
    // -> when this plugin first asked about h (now, the first time); `max` per plugin, the oldest out first
    firstAsked (pid, h, now) {
      const m = asked.get(pid) || asked.set(pid, new Map()).get(pid)
      if (!m.has(h)) { m.set(h, now); while (m.size > max) m.delete(m.keys().next().value) }
      return m.get(h)
    },
    // A private torrent is told to a plugin that may not read the library as a stranger's torrent nobody shares: a
    // random hash of its own (made here, the same for this plugin every call) is asked in its place, so the answer
    // follows what the bridge and the trackers really do for such a torrent, answering or not, and the torrent itself
    // is never scraped. -> its stand-in; `known` lists the private hashes this plugin has met.
    standIn (pid, h) {
      const m = stand.get(pid) || stand.set(pid, new Map()).get(pid)
      if (!m.has(h)) { m.set(h, randomHash()); while (m.size > max) m.delete(m.keys().next().value) }
      return m.get(h)
    },
    standing: (pid, h) => stand.get(pid)?.get(h) ?? null,
    forget (pid) { by.delete(pid); asked.delete(pid); stand.delete(pid) },
    size: pid => by.get(pid)?.size || 0
  }
}
/** A page of search results (plugin-page.js searchResults) -> the returned set. */
export function noteResults (returned, pid, items) {
  for (const x of items || []) if (x?.hash) returned.note(pid, x.hash, x.ownTrackers === true)
}
/** The open actions of a checked view tree -> the returned set, reduced as the page reduces them. rules: linkRules(). */
export async function noteView (returned, pid, tree, rules) {
  let n = 0
  const opens = []
  const walk = (v, d) => {
    if (!v || typeof v !== 'object' || d > 64 || n > 5000) return
    n++
    if (Array.isArray(v)) { for (const x of v) walk(x, d + 1); return }
    if (typeof v.open === 'string') opens.push(v.open)
    for (const k of Object.keys(v)) if (v[k] && typeof v[k] === 'object') walk(v[k], d + 1)
  }
  walk(tree, 0)
  // reduced as the open itself is (reduceLink: share links too), so what can be opened can be checked
  for (const text of opens) { const link = await reduceLink(text, rules); if (link) returned.note(pid, link.hash, carriesOwn(link)) }
}

/**
 * A user press inside a plugin's own tab, search results or item action grants that plugin one call
 * that starts something visible (open, play, navigate, warm, keep or subtitles), for ACTIVATION_MS. The host grants
 * it when it hands the press to the plugin; the call that uses it consumes it. A plugin running in the
 * background never holds one, so it cannot open torrents, start playback or move the page by itself.
 */
export const ACTIVATION_MS = 5000
export function createActivation ({ now = Date.now, ms = ACTIVATION_MS } = {}) {
  const grants = new Map() // plugin id -> expires
  return {
    grant (pid) { grants.set(pid, now() + ms) },
    held: pid => { const until = grants.get(pid); return until != null && now() <= until },
    take (pid) {
      const until = grants.get(pid)
      grants.delete(pid)
      return until != null && now() <= until
    }
  }
}

/** A sliding-window counter: -> spend() true while every [count, windowMs] rule allows one more. */
export function createBudget (rules, now = Date.now) {
  let times = []
  const longest = Math.max(...rules.map(([, w]) => w))
  return {
    spend () {
      const t = now()
      times = times.filter(x => x > t - longest)
      if (rules.some(([n, w]) => times.filter(x => x > t - w).length >= n)) return false
      times.push(t)
      return true
    },
    /** Seconds until one more is allowed, 0 when it is now. */
    wait () {
      const t = now()
      return Math.max(0, ...rules.map(([n, w]) => {
        const inside = times.filter(x => x > t - w)
        return inside.length < n ? 0 : Math.ceil((inside[inside.length - n] + w - t) / 1000)
      }))
    }
  }
}
// Events a plugin can subscribe to, and the permission each needs.
export const EVENTS = { library: 'library.read', player: 'player.read', route: 'ui', networks: 'networks', settings: null }

const bad = msg => new PluginError('bad-args', msg)
const HEX40 = /^[0-9a-f]{40}$/
const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v)
const hash = h => { if (typeof h !== 'string' || !HEX40.test(h)) throw bad('expected a 40-character info-hash'); return h }
const index = i => { if (!Number.isInteger(i) || i < 0 || i > 1e6) throw bad('expected a file index'); return i }

const isMediaFile = f => (f?.m?.kind === 'video' || f?.m?.kind === 'audio') && !f.m.sample

/** What a plugin sees of a library entry: no thumbnails' data, no other plugin's notes. */
export function itemSummary (e, pid) {
  return {
    h: e.h,
    name: e.n || null,
    size: e.size || 0,
    added: e.added || 0,
    opened: e.opened || 0,
    kind: e.cls?.kind || null,
    files: e.files ? e.files.length : null,
    annotation: e.pa?.[pid] ?? null,
    ...(e.net && { net: e.net }) // no torrent: which network, never who has it or where (`nw`)
  }
}
export function itemDetail (e, pid, { files = false } = {}) {
  const out = itemSummary(e, pid)
  if (!files) return out
  out.complete = !e.partial
  out.fileList = []
  ;(e.files || []).forEach((f, i) => {
    if (!f) return
    const m = f.m || {}
    const p = e.pos?.[i]
    out.fileList.push({
      i,
      path: f.p,
      size: f.l,
      kind: m.kind || 'other',
      media: isMediaFile(f),
      title: m.title || null,
      artist: m.artist || null,
      album: m.album || null,
      track: m.track ?? null,
      disc: m.disc ?? null,
      year: m.year ?? null,
      dur: m.dur ?? null,
      position: p ? { t: p[0], d: p[1], at: p[2] } : null,
      watched: !!e.w?.[i],
      thumb: f.th ? 'thumb:' + e.h + ':' + i : null
    })
  })
  out.thumb = e.th ? 'thumb:' + e.h : null
  return out
}

export const RESERVED_NOTE_KEYS = ['md']
/** An annotation is a small JSON object; `kind` in it claims the item for one of the plugin's media types. */
export function checkAnnotation (data, manifest) {
  if (data === null) return null
  if (!isObj(data)) throw bad('an annotation is a JSON object, or null to remove it')
  let text
  try { text = JSON.stringify(data) } catch { throw bad('an annotation must be JSON') }
  if (text.length > API_LIMITS.annotation) throw new PluginError('limit', `an annotation is larger than ${API_LIMITS.annotation} bytes`)
  // the record of what a source supplied is written by the page itself (when the user adds a result), never
  // by a plugin's code: otherwise any plugin could relabel any item and put its own links on it
  for (const k of RESERVED_NOTE_KEYS) if (Object.hasOwn(data, k)) throw bad(`"${k}" in a note is kept by Mote itself`)
  if (data.kind != null) {
    if (!manifest.permissions.includes('media')) throw new PluginError('permission', 'claiming an item (kind) needs the "media" permission')
    if (!manifest.contributes.media.some(m => m.id === data.kind)) throw bad(`"${data.kind}" is not one of the plugin's media types`)
  }
  return JSON.parse(text)
}

/**
 * plugin: { id, name, manifest, granted: Set, data (whose stored data it may use, plugin-store.js) }. deps: see app.js `pluginDeps`.
 * -> { method: { perm, fn } }
 */
export function buildApi (plugin, deps) {
  // what links from this plugin may keep: its own trackers only with the `trackers` permission
  const linkRules = () => ({ hosts: plugin.manifest.hosts, trackers: plugin.granted.has('trackers') })
  const { id, manifest } = plugin
  // one limiter per plugin however many times its API is built (the sandbox's and the interpreter's)
  const limiter = deps.limiters ? deps.limiters.get(id) || deps.limiters.set(id, createLimiter({ now: deps.now })).get(id) : createLimiter({ now: deps.now })
  let lastToast = -Infinity
  const kv = () => deps.store.kv(id, plugin.data)
  const entry = h => { const e = deps.lib.get(hash(h)); if (!e) throw new PluginError('not-found', 'not in the library'); return e }
  const player = name => (...a) => deps.player[name](...a)
  const adds = createBudget(BUDGETS.add, deps.now)
  const caches = createBudget(BUDGETS.cache, deps.now)
  const subs = createBudget(BUDGETS.subtitles, deps.now)
  // one health budget per plugin however many times its API is built, like the net limiter
  const healthBudget = deps.healthBudgets ? deps.healthBudgets.get(id) || deps.healthBudgets.set(id, createBudget(BUDGETS.health, deps.now)).get(id) : createBudget(BUDGETS.health, deps.now)
  const offsetOf = s => { if (!Number.isFinite(s) || Math.abs(s) > SUB_LIMITS.offset) throw bad(`offset must be seconds, at most ${SUB_LIMITS.offset} either way`); return s }
  // calls that start something visible need a fresh press in the plugin's own UI (createActivation)
  const pressed = what => { if (!deps.activation?.take(id)) throw new PluginError('activation', `${what} only right after the user presses something in this plugin`) }
  // main-thread time spent parsing for this plugin: at most PARSE_BUDGET.ms in any PARSE_BUDGET.window
  let parseSpent = []
  const parsing = fn => (...a) => {
    const t = deps.now()
    parseSpent = parseSpent.filter(([at]) => at > t - PARSE_BUDGET.window)
    if (parseSpent.reduce((n, [, ms]) => n + ms, 0) >= PARSE_BUDGET.ms) throw new PluginError('limit', 'too much parsing; slow down')
    const t0 = (deps.perfNow || perfNow)()
    try { return fn(...a) } finally { parseSpent.push([t, (deps.perfNow || perfNow)() - t0]) }
  }

  const readSubtitles = parsing(parseSubtitles)

  // a file of an item from a network: a plugin gets more of it only through networks.fetch, where Mote's own sheet asks
  const allowed = (h, i, use) => { if (deps.asksFirst?.(h, i, use)) throw new PluginError('permission', NET_TEXT.sheet) }

  async function cacheMode (h, i, mode) {
    entry(h)
    index(i)
    allowed(h, i, mode)
    pressed(mode + ' works')
    if (!caches.spend()) throw new PluginError('limit', 'too many cache requests; at most 10 a minute and 100 an hour')
    try { return await deps.cache.mode(h, i, mode) } catch (err) { throw new PluginError('failed', String(err?.message || err).slice(0, 200)) }
  }

  return {
    // parsing: pure, no permission
    'parse.extract': { perm: null, fn: parsing((input, spec) => runExtract(input, spec, deps.parse, deps.parseBudget)) },
    'parse.links': {
      perm: null,
      fn: parsing((input, base) => {
        if (typeof base !== 'string') throw bad('links needs the page address to resolve against')
        return runLinks(input, base, deps.parse, deps.parseBudget)
      })
    },
    'parse.text': { perm: null, fn: parsing(input => runText(input, deps.parse)) },
    'settings.get': { perm: null, fn: () => deps.settings(id) },
    'events.subscribe': {
      perm: null,
      fn: name => {
        if (!Object.prototype.hasOwnProperty.call(EVENTS, name)) throw bad('no such event: ' + String(name).slice(0, 40))
        const need = EVENTS[name]
        if (need && !plugin.granted.has(need)) throw new PluginError('permission', `the "${name}" event needs the "${need}" permission`)
        deps.subscribe(id, name)
        return true
      }
    },

    'net.fetch': {
      perm: 'net',
      fn: async req => {
        const r = checkRequest(req, manifest.hosts)
        const done = limiter.take()
        try { return await send(r, manifest.hosts, { bridge: deps.net.bridge(), fetch: deps.net.fetch }) } finally { done() }
      }
    },

    'library.query': {
      perm: 'library.read',
      fn: (text, opts = {}) => {
        if (typeof text !== 'string' || text.length > API_LIMITS.query) throw bad('a query is text of at most 200 characters')
        const limit = Math.min(API_LIMITS.results, Math.max(1, Number.isInteger(opts?.limit) ? opts.limit : 50))
        const seen = new Set()
        const out = []
        for (const hh of deps.lib.search(text)) {
          if (seen.has(hh)) continue
          seen.add(hh)
          const e = deps.lib.get(hh)
          if (e) out.push(itemSummary(e, id))
          if (out.length >= limit) break
        }
        return out
      }
    },
    'library.get': {
      perm: 'library.read',
      fn: async (h, opts = {}) => {
        const files = opts?.files === true
        if (files) await deps.lib.loadDetail(hash(h))
        return itemDetail(entry(h), id, { files })
      }
    },
    'library.annotated': {
      perm: 'library.read',
      fn: () => deps.lib.all().filter(e => e.pa?.[id] != null).map(e => itemSummary(e, id))
    },
    'library.add': {
      perm: 'library.write',
      fn: item => {
        if (!isObj(item) || typeof item.magnet !== 'string' || item.magnet.length > 8192) throw bad('add needs { magnet } (a magnet link or info-hash)')
        if (item.name != null && (typeof item.name !== 'string' || item.name.length > LINK_NAME_MAX)) throw bad(`name must be text of at most ${LINK_NAME_MAX} characters`)
        // only the hash, a plain name and known public trackers reach the library (reduceMagnet)
        const link = reduceMagnet(item.magnet, linkRules())
        if (!link) throw bad('not a magnet link or info-hash')
        if (!adds.spend()) throw new PluginError('limit', 'too many items added; at most 20 a minute and 200 a day')
        const r = deps.lib.add(link.magnet, (item.name != null ? plainName(item.name) : link.name) || null, id)
        if (!r) throw bad('not a magnet link or info-hash')
        return r // { h, added }: an item already in the library is left exactly as it is
      }
    },
    'library.annotate': {
      perm: 'library.write',
      fn: (h, data) => {
        entry(h)
        deps.lib.annotate(h, id, checkAnnotation(data, manifest))
        return true
      }
    },

    open: {
      perm: 'open',
      fn: async link => {
        if (typeof link !== 'string' || link.length > 8192) throw bad('open needs a magnet link, info-hash or share link')
        // a network's own link from a plugin that names a network: the same answer whatever comes of it
        const hand = deps.netHand?.(link, id)
        if (hand) {
          pressed('open works')
          hand()
          return true
        }
        const r = await reduceLink(link, linkRules()) // hash, plain name, known (and, with `trackers`, its own) trackers
        if (!r) throw bad('not a magnet link, info-hash or Mote share link')
        pressed('open works')
        if (!(await deps.open(r.magnet, id))) throw bad('not a magnet link, info-hash or Mote share link')
        return true
      }
    },

    'player.state': { perm: 'player.read', fn: () => deps.player.state() },
    'player.play': {
      perm: 'player.control',
      fn: ref => {
        if (!isObj(ref)) throw bad('play needs { h, i }')
        const e = entry(ref.h)
        index(ref.i)
        if (ref.at != null && (!Number.isFinite(ref.at) || ref.at < 0)) throw bad('at must be seconds')
        if (ref.rate != null && !(ref.rate >= 0.5 && ref.rate <= 3)) throw bad('rate must be between 0.5 and 3')
        if (!e.files) throw new PluginError('not-found', 'the file list of that torrent is not known yet')
        if (!e.files[ref.i]) throw new PluginError('not-found', 'no such file in that torrent')
        allowed(ref.h, ref.i, 'play')
        pressed('play works')
        return deps.player.play({ h: ref.h, i: ref.i, at: ref.at ?? null, rate: ref.rate ?? null })
      }
    },
    'player.pause': { perm: 'player.control', fn: player('pause') },
    'player.resume': { perm: 'player.control', fn: () => { pressed('resume works'); return deps.player.resume() } },
    'player.seek': {
      perm: 'player.control',
      fn: t => { if (!Number.isFinite(t) || t < 0) throw bad('seek needs seconds'); return deps.player.seek(t) }
    },
    'player.rate': {
      perm: 'player.control',
      fn: r => { if (!(r >= 0.5 && r <= 3)) throw bad('rate must be between 0.5 and 3'); return deps.player.rate(r) }
    },
    'player.next': { perm: 'player.control', fn: () => { pressed('next works'); return deps.player.next() } },
    'player.prev': { perm: 'player.control', fn: () => { pressed('prev works'); return deps.player.prev() } },

    'player.subtitles.set': {
      perm: 'player.subtitles',
      fn: track => {
        if (!isObj(track)) throw bad('set needs { h, i, text, label }')
        const { h, i, text, label, lang } = track
        hash(h)
        index(i)
        if (typeof text !== 'string') throw bad('text must be the subtitles, as SRT or WebVTT')
        const words = typeof label === 'string' ? cutText(plainName(label), SUB_LIMITS.label).trim() : ''
        if (!words) throw bad('label must say what these subtitles are')
        const offset = offsetOf(track.offset ?? 0)
        // the file the plugin fetched them for: the user may be watching another by now
        const now = deps.player.subtitles.current()
        if (!now || now.h !== h || now.i !== i) throw new PluginError('not-found', 'that video is not the one playing now')
        pressed('subtitles work')
        if (!subs.spend()) throw new PluginError('limit', 'too many subtitles; at most 10 a minute')
        // the plugin's text goes no further than this: the page gets cues, and writes its own file
        let read
        try { read = readSubtitles(text) } catch (err) { throw new PluginError('limit', err.message) }
        if (!read.cues.length) throw bad('no subtitles could be read from that text')
        if (!deps.player.subtitles.set(id, { cues: read.cues, label: words, lang: langTag(lang), offset })) throw new PluginError('limit', `at most ${SUB_LIMITS.tracks} plugins can show subtitles at once`)
        return { cues: read.cues.length, dropped: read.dropped }
      }
    },
    'player.subtitles.offset': {
      perm: 'player.subtitles',
      fn: s => {
        offsetOf(s)
        pressed('subtitles work')
        if (!deps.player.subtitles.offset(id, s)) throw new PluginError('not-found', 'this plugin has no subtitles on the video')
        return true
      }
    },
    'player.subtitles.clear': { perm: 'player.subtitles', fn: () => { deps.player.subtitles.clear(id); return true } },

    'cache.state': { perm: 'cache.read', fn: h => { entry(h); return deps.cache.state(h) } },
    'cache.warm': { perm: 'cache.write', fn: (h, i) => cacheMode(h, i, 'warm') },
    'cache.keep': { perm: 'cache.write', fn: (h, i) => cacheMode(h, i, 'keep') },

    'health.check': {
      perm: 'health',
      fn: async list => {
        const started = deps.now()
        if (!Array.isArray(list)) throw bad('check needs a list of info-hashes or magnet links')
        if (list.length > API_LIMITS.health) throw new PluginError('limit', `at most ${API_LIMITS.health} torrents at once`)
        const rules = linkRules()
        const usable = []
        let left = false // an item that is no torrent: nobody is asked about it, and it is not in the answer
        // A plugin that may not read the library must not tell a library item from a stranger's torrent: a listed one
        // is asked as any listed torrent is, and a private one (the bridge's own answer, from its info dict; nothing
        // is scraped) is told as a torrent nobody shares: pending first, then nobody, ageing like a real answer.
        const readsLib = plugin.granted.has('library.read')
        for (const x of list) {
          if (typeof x !== 'string') throw bad('each torrent is an info-hash or a magnet link')
          const link = reduceMagnet(x, rules)
          if (!link) throw bad('not a magnet link or info-hash')
          if (deps.lib.get(link.hash)?.net) { left = true; continue }
          if (carriesOwn(link) || usable.includes(link.hash)) continue
          // only what this plugin listed itself (never a row with its own trackers), or a library item it may read
          // (whatever trackers it names: the bridge reads its info dict and asks nothing about a private one)
          const was = deps.returned?.of(id, link.hash)
          const held = !!deps.lib.get(link.hash)
          if (was === 'listed' || (readsLib && held)) usable.push(link.hash)
        }
        if (!usable.length && left) return []
        if (!usable.length) throw new PluginError('limit', 'stream health is only for torrents this plugin listed, or library items with "library.read"')
        if (!deps.health || !(await deps.health.available())) throw new PluginError('unavailable', 'stream health needs the bridge, with stream health on in its settings')
        if (!healthBudget.spend()) throw new PluginError('limit', 'too many stream health checks; at most 6 a minute and 200 a day')
        let got = null
        // the stand-ins of private torrents met before ask with them, in the same request
        const stands = readsLib || !deps.returned ? [] : usable.map(h => deps.returned.standing(id, h)).filter(Boolean)
        try { got = await deps.health.check([...usable, ...stands]) } catch (err) {
          if (err?.unavailable) throw new PluginError('unavailable', 'stream health needs the bridge, with stream health on in its settings')
          throw new PluginError('failed', String(err?.message || err).slice(0, 200))
        }
        // an answer the page already held comes no sooner than one the bridge had to ask for (it would tell that the
        // user looked at the torrent), and its age counts from this plugin's own first ask
        const wait = API_LIMITS.healthFloor - (deps.now() - started)
        if (wait > 0) await (deps.sleep || (ms => new Promise(resolve => setTimeout(resolve, ms))))(wait)
        // the need of a library item only for a plugin that may read the library: otherwise its score would tell
        return usable.map(h => {
          const e = readsLib ? deps.lib.get(h) : null
          const since = deps.returned ? (started - deps.returned.firstAsked(id, h, started)) / 1000 : 0
          let entry = got?.entries?.[h] || null
          if (!readsLib && entry?.facts?.state === 'private') {
            const known = deps.returned?.standing(id, h)
            if (known) entry = got?.entries?.[known] || null
            else {
              // met now: its stand-in is asked from now on, as a stranger's torrent would have been at this first ask
              const fresh = deps.returned?.standIn(id, h)
              if (fresh) Promise.resolve(deps.health.check([fresh])).catch(() => {})
              entry = PENDING
            }
          }
          return pluginView(h, entry, e ? needOfEntry(e) : HEALTH_K.NEED_DEFAULT, since)
        })
      }
    },

    'storage.get': { perm: 'storage', fn: k => kv().get(k) },
    'storage.set': { perm: 'storage', fn: (k, v) => kv().set(k, v) },
    'storage.delete': { perm: 'storage', fn: k => kv().delete(k) },
    'storage.keys': { perm: 'storage', fn: () => kv().keys() },
    'storage.usage': { perm: 'storage', fn: () => kv().usage() },

    'ui.toast': {
      perm: 'ui',
      fn: text => {
        if (typeof text !== 'string' || !text.trim()) throw bad('toast needs some text')
        const t = deps.now()
        if (t - lastToast < API_LIMITS.toastEvery) throw new PluginError('limit', 'one message every 3 seconds')
        lastToast = t
        deps.ui.toast(id, text.replace(/\s+/g, ' ').trim().slice(0, API_LIMITS.toastText))
        return true
      }
    },
    'ui.refresh': { perm: 'ui', fn: () => { deps.ui.refresh(id); return true } },
    'ui.navigate': {
      perm: 'ui',
      fn: route => {
        if (!pluginPathOk(route)) throw bad('a route is a path such as "books/3" (up to 8 parts of up to 64 letters, digits, . _ ~ -)')
        // only inside its own tab, while the user is there (never away from Mote's own screens)
        const here = deps.ui.route?.()
        if (!here || here.view !== 'plugin' || here.pid !== id) throw new PluginError('limit', 'a plugin can only move within its own tab, while it is shown')
        pressed('navigate works')
        return deps.ui.navigate(id, route)
      }
    },
    // networks beside torrents: every rule of theirs is in plugin-networks.js
    ...(deps.networks?.entries(plugin) || {}),
    // free proxies: plugin-proxy.js
    ...(deps.proxy?.entries(plugin) || {}),
    info: { perm: null, fn: () => ({ id, name: plugin.name, version: manifest.version, api: deps.level ?? API_LEVEL }) }
  }
}
