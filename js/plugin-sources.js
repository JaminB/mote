// A plugin's source definitions, served by Mote itself (SOURCES.md): search providers, browse-list
// tabs drawn as shelves, and the detail of one result, all from the definitions' data through the
// interpreter (source-run.js). No plugin code runs here; a plugin made only of definitions never gets
// a sandbox. The page's own actions on a result (open, add) are handed in. Pure.
import { createSource } from './source-run.js'
import { daily, dayOf, matching } from './shelf-search.js'
import { PluginError } from './plugin-rpc.js'
import { parse } from './query.js'
import { storedFields, normalizeFields, cutText } from './source-fields.js'
import { hostAllowed } from './plugin-manifest.js'
import { createKeep } from './source-keep.js'

// Mote's search words -> what a source is asked: the plain words, a kind when the search names one,
// and a single year or resolution when the search filters on exactly one (a range, a negation or two
// filters name nothing a source can ask for whole, so they are left out rather than guessed at)
const KIND_OF = { movie: 'movie', show: 'show', music: 'album', book: 'audiobook', audiobook: 'audiobook', other: 'other' }
export function providerInput (text) {
  const q = parse(String(text || ''))
  const words = q.terms.filter(t => !t.neg && !t.field).map(t => t.raw).filter(Boolean)
  const kinds = q.filters.filter(f => f.field === 'kind' && !f.neg).flatMap(f => f.values)
  const years = q.filters.filter(f => f.field === 'year' && !f.neg)
  const res = q.filters.filter(f => f.field === 'res' && !f.neg).flatMap(f => f.values)
  const point = years.length === 1 && years[0].min === years[0].max ? String(years[0].min) : null
  return { query: words.join(' ').slice(0, 200), kind: kinds.length === 1 ? KIND_OF[kinds[0]] || null : null, year: point, res: res.length === 1 ? res[0] : null }
}

const year = f => f.year || (f.released ? +String(f.released).slice(0, 4) : null)
const people = f => f.author || f.artist || f.albumArtist || f.show || f.studio || f.directors?.[0] || f.network || null
const KIND_WORD = { movie: 'film', show: 'series', season: 'season', episode: 'episode', album: 'album', track: 'track', audiobook: 'audiobook', other: null }
const clock = s => { const h = Math.floor(s / 3600); const m = Math.round((s % 3600) / 60); return h ? `${h} h ${m} min` : `${m} min` }

/** A source row (standard fields) -> the row the search page and the shelves show. */
export function resultOf (fields) {
  const f = fields || {}
  const meta = [KIND_WORD[f.kind], f.resolution, f.source, f.language, f.runtime ? clock(f.runtime) : null, f.seeders != null ? `${f.seeders} seeders` : null].filter(Boolean).slice(0, 4)
  return {
    title: f.title,
    subtitle: [people(f), f.summary].filter(Boolean).join(' · ').slice(0, 200) || null,
    meta,
    hash: f.infoHash || null,
    link: f.url || null,
    image: f.poster || f.thumb || null,
    size: f.size ?? null,
    year: year(f),
    fields: f
  }
}

/** What the library keeps of a result on the item it becomes (annotation of the plugin). */
export function supplied (fields) {
  const { md, dropped } = storedFields(fields)
  return { note: { md }, dropped }
}

/** Fields a plugin's code hands back with a search result, checked like a definition's. */
export function checkedFields (raw, hosts) {
  return normalizeFields(raw, { allowed: h => hostAllowed(h, hosts) }).fields
}

// Rows one list keeps, and a tab: a screen has room for 2,000 components and 512 KiB (plugin-view.js)
const LIST_ITEMS = 150
const FINDS = 8 // searches whose answers are kept while the tab is used
const KEPT_AGAIN = 5 * 60000 // a kept list is asked by the open tab at most this often, whatever its notes say
const TAB_ITEMS = 500
const SEARCH_ITEMS = 300 // a search's tiles, whose addresses hold its words too
const WORDS = 200
const TILE_TEXT = 100
// The site's own id as an item's address, when it can stand in one (routes.js pluginPathOk)
const OWN_KEY = /^[A-Za-z0-9][\w.~-]{0,63}$/
// One page's rows onto a list. Each gets a key, its address in the tab: the site's id, else its info-hash, else its
// place. A row an earlier page already had is left out: a list that moved on between two pages repeats some.
function addRows (r, rows) {
  const before = new Set(r.items.map(x => x.key))
  const here = new Set()
  for (const f of rows) {
    const own = OWN_KEY.test(f.id || '') ? f.id : f.infoHash || null
    if (own && before.has(own)) continue
    const key = own && !here.has(own) ? own : '~' + r.items.length
    here.add(key)
    r.items.push({ key, f })
  }
}

// how many people share it, from page.sharing: null (not known, no line), 'asking' or a number
function sharedWords (n) {
  if (n == null) return null
  if (n === 'asking') return { type: 'text', tone: 'dim', size: 'small', text: 'checking who shares this…' }
  if (!n) return { type: 'text', size: 'small', text: 'Nobody is sharing this right now, so it may not play. Add it to your library and try again another day.' }
  return { type: 'text', size: 'small', text: n === 1 ? 'One person is sharing this right now.' : `${n.toLocaleString('en-US')} people are sharing this right now.` }
}

const CC = { by: 'Attribution', 'by-sa': 'Attribution-ShareAlike', 'by-nd': 'Attribution-NoDerivatives', 'by-nc': 'Attribution-NonCommercial', 'by-nc-sa': 'Attribution-NonCommercial-ShareAlike', 'by-nc-nd': 'Attribution-NonCommercial-NoDerivatives' }
/** A license as a site gives it, an address or words -> { text, href } (href null when there is none to link). */
export function licenseOf (v) {
  const s = String(v || '')
  const m = /^https?:\/\/(?:www\.)?creativecommons\.org\/(licenses|publicdomain)\/([a-z-]+)(?:\/(\d\.\d))?(?:\/|$)/.exec(s)
  if (!m) return { text: s, href: null }
  const [, group, name, version] = m
  if (group === 'licenses' && Object.hasOwn(CC, name) && version) return { text: `Creative Commons ${CC[name]} ${version} (CC ${name.toUpperCase()} ${version})`, href: `https://creativecommons.org/licenses/${name}/${version}/` }
  if (name === 'zero') return { text: 'No rights reserved (CC0)', href: 'https://creativecommons.org/publicdomain/zero/1.0/' }
  // a mark somebody put on it, no proof
  if (name === 'mark' || name === 'publicdomain') return { text: 'Marked as public domain', href: 'https://creativecommons.org/publicdomain/mark/1.0/' }
  return { text: s, href: null }
}

// a time of day, with the day when it is another one
const DAY = 86400000
function clockWords (t, now) {
  const d = new Date(t)
  const time = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
  if (d.toDateString() === new Date(now).toDateString()) return time
  return `${d.toLocaleDateString('en-US', Math.abs(now - t) < 6 * DAY ? { weekday: 'long' } : { month: 'long', day: 'numeric' })}, ${time}`
}

// no store: for this visit only
const memory = () => { const m = new Map(); return { get: async k => m.get(k) ?? null, set: async (k, v) => { m.set(k, v) } } }

/**
 * plugin: { id, name, manifest, pkg: { sources }, granted: Set, api } (plugin-host.js). page: the
 * page's own actions on a result the user pressed: { open(fields, pid), play(fields, pid), add(fields, pid) };
 * changed(pid, tab): another shelf of that tab arrived, draw it again; sharing(fields, pid, tab): how many people share
 * a torrent, 'asking' (changed follows) or null when that is not known; posters(): Mote may show a film's poster;
 * bridge(): the bridge fetches for plugins. notes: the host's own notes about the plugin (plugin-store.js), for lists
 * whose answer is kept, and lock: navigator.locks' request, so that several tabs ask a site once.
 * -> { provides, search, view, event, resolve, source(id) }
 */
export function createDeclarative (plugin, { page = null, now, sleep, clock: perf, notes = null, lock = null } = {}) {
  const { manifest, pkg, granted, api } = plugin
  const runners = new Map()
  // `${source}/${list}` -> what was read of it: { items: [{ key, f }], page, more, err, loading, found (items an
  // address named that are not listed), and of one whose answer is kept (source-keep.js) also rec and opened }
  const lists = new Map()
  const finds = new Map() // `${source}\n${words}` -> the same, for a search in a tab
  const filling = new Set() // tabs whose shelves are being read
  const clockNow = now || Date.now
  const keep = createKeep({ notes: notes || memory(), lock, now: clockNow })
  const keptList = (src, list) => { const q = pkg.sources[src]?.lists?.[list]; return q?.reuse ? q : null }
  const keepKey = (src, list) => `list ${src}/${list}`
  const completing = new Map() // `${source}/${list}/${key}` -> the detail being read for a press on it
  const source = id => {
    const def = pkg.sources && Object.hasOwn(pkg.sources, id) ? pkg.sources[id] : null
    if (!def) throw new PluginError('not-found', `no source definition "${String(id).slice(0, 40)}"`)
    if (!runners.has(id)) {
      runners.set(id, createSource(def, {
        hosts: manifest.hosts,
        // the plugin's own network path: declared hosts, https, no credentials, its rate limits
        fetch: req => {
          if (!granted.has('net')) throw new PluginError('permission', 'permission "net" was not granted')
          return api['net.fetch'].fn(req)
        },
        now,
        sleep,
        clock: perf
      }))
    }
    return runners.get(id)
  }
  const sourceOf = provider => {
    const s = manifest.contributes.search.find(x => x.id === provider)
    if (!s) throw new PluginError('not-found', 'no such search provider')
    return s.source || s.id
  }

  // Every run (a search, a list, a detail) can be stopped: a newer search for the same provider stops the
  // one before it (the user typed on), and stop() stops them all (the plugin was stopped or removed).
  const running = new Set()
  const searching = new Map() // provider -> its current search's controller
  // outer: the caller's own signal (the host's deadline for this call, a whole view's scope): it stops
  // this run too
  async function stoppable (fn, provider = null, outer = null) {
    const ctl = new AbortController()
    if (provider != null) { searching.get(provider)?.abort(); searching.set(provider, ctl) }
    running.add(ctl)
    const follow = () => ctl.abort()
    if (outer?.aborted) ctl.abort(); else outer?.addEventListener('abort', follow, { once: true })
    try {
      if (ctl.signal.aborted) throw halted()
      return await fn(ctl.signal)
    } finally {
      running.delete(ctl)
      outer?.removeEventListener('abort', follow)
      if (provider != null && searching.get(provider) === ctl) searching.delete(provider)
    }
  }
  const halted = () => Object.assign(new PluginError('stopped', 'the search was stopped'), { stopped: true })
  const wasStopped = (err, signal) => !!err?.stopped || !!signal?.aborted
  function stop () {
    for (const c of running) c.abort()
    running.clear(); searching.clear()
    for (const r of [...lists.values(), ...finds.values()]) r.err = null // coming back to the tab asks again
  }

  async function search ({ provider, query, page: n = 1 }, { signal: outer } = {}) {
    if (!granted.has('search')) throw new PluginError('permission', 'permission "search" was not granted')
    const input = providerInput(query)
    if (!input.query) return { items: [], more: false }
    const id = sourceOf(provider)
    const r = await stoppable(signal => source(id).search({ query: input.query, kind: input.kind, year: input.year, res: input.res, page: n, signal }), provider, outer)
    return { items: r.items.map(fields => ({ fields })), more: r.more }
  }

  // Reads the next page of a list, once however many ask for it. It belongs to no single call: the tab, an item's
  // screen and "more" share it, stop() ends it, and the caller that no longer waits just leaves.
  function readList (src, list) {
    const r = listOf(src, list)
    if (r.loading) return r.loading
    if (keptList(src, list)) return readKept(src, list, true)
    const n = r.page + 1
    r.err = null
    r.loading = stoppable(signal => source(src).list(list, { page: n, signal }))
      .then(x => {
        r.page = n
        addRows(r, x.items)
        r.more = x.more && r.items.length < LIST_ITEMS
      }, err => {
        if (!wasStopped(err)) r.err = String(err.message || err).slice(0, 200)
        throw err
      })
      .finally(() => { r.loading = null })
    return r.loading
  }
  // A list whose answer is kept: what is kept, and with ask the site, when it may be asked. Leaving the tab does not end
  // the request: its answer is what spares the site the next one.
  function readKept (src, list, ask) {
    const r = listOf(src, list)
    if (r.loading) return r.loading
    const { reuse } = keptList(src, list)
    const key = keepKey(src, list)
    const take = rec => {
      r.rec = rec
      if (!rec?.items) return
      const items = rec.items.map(f => normalizeFields(f, { allowed: h => hostAllowed(h, manifest.hosts) }).fields).filter(f => f.title)
      Object.assign(r, { items: [], page: 1, more: false })
      addRows(r, items)
    }
    r.err = null
    // "since" only through the bridge: in a browser that header makes a request the site did not agree to
    const askSite = async since => {
      let status = 0
      try { return await source(src).list(list, { since: page?.bridge?.() ? since : null, answered: s => { status = s } }) } catch (err) {
        // an answer nobody can read is an answer: the site was asked
        throw status && !err.status ? Object.assign(err, { status }) : err
      }
    }
    r.loading = (ask ? keep.ask(key, reuse, askSite) : keep.read(key))
      .then(take, async err => {
        r.err = String(err.message || err).slice(0, 200)
        take(await keep.read(key).catch(() => null))
        throw err
      })
      .finally(() => { r.loading = null; r.opened = true; if (ask) r.askedAt = clockNow() })
    return r.loading
  }
  const blank = () => ({ items: [], page: 0, more: false, err: null, loading: null, found: new Map(), done: new Set(), rec: null, opened: false, askedAt: 0, all: false })
  function listOf (src, list) {
    const k = src + '/' + list
    if (!lists.has(k)) lists.set(k, blank())
    return lists.get(k)
  }
  // titles written into the definition are there without being read
  const written = (src, list) => {
    const r = listOf(src, list)
    const items = pkg.sources[src]?.lists?.[list]?.items
    if (items && !r.page) { addRows(r, items.map(f => ({ ...f }))); r.page = 1 }
    return r
  }
  // a kept list whose answer is old enough is asked for again when the tab is looked at, unless it waits for a press
  const due = (src, list, r) => {
    const q = keptList(src, list)
    return !q.onPress && reachable(q) && !keep.wait(r.rec, q.reuse) && Math.abs(clockNow() - r.askedAt) > KEPT_AGAIN
  }

  // ---- a search in the tab: this plugin's own sources, asked when the words are in the address (Enter or a press) ----
  const searchable = granted.has('search') ? Object.entries(pkg.sources || {}).filter(([, def]) => def.search).map(([id]) => id) : []
  const wordsOf = x => cutText(String(x || '').trim(), WORDS)
  const findOf = (src, words) => {
    const k = src + '\n' + words
    const r = finds.get(k) || blank()
    finds.delete(k); finds.set(k, r) // the one used last goes last
    if (finds.size > FINDS) finds.delete(finds.keys().next().value)
    return r
  }
  function readFind (src, words) {
    const r = findOf(src, words)
    if (r.loading) return r.loading
    const n = r.page + 1
    const { query, kind, year: y, res } = providerInput(words)
    r.err = null
    if (!query) { r.page = 1; return Promise.resolve() } // only kinds or years: nothing to ask
    // newer words stop the older ones' request
    r.loading = stoppable(signal => source(src).search({ query, kind, year: y, res, page: n, signal }), 'tab ' + src)
      .then(x => {
        r.page = n
        addRows(r, x.items)
        r.more = x.more && r.items.length < LIST_ITEMS
      }, err => {
        if (!wasStopped(err)) r.err = String(err.message || err).slice(0, 200)
        throw err
      })
      .finally(() => { r.loading = null })
    return r.loading
  }
  // the screen that shows the search is told when the answer is there; one that was stopped tells nobody
  const askFind = (t, src, words) => readFind(src, words).then(() => true, err => !wasStopped(err)).then(tell => tell && page?.changed?.(plugin.id, t.id))
  // The tab's shelves that were not read yet, one after another; the page is told of each as it arrives, and a
  // shelf that failed says so and does not hold up the next one.
  async function fill (t) {
    if (filling.has(t.id)) return
    filling.add(t.id)
    try {
      for (const s of t.shelves) {
        const r = written(s.source, s.list)
        const kept = keptList(s.source, s.list)
        if (kept ? r.opened && !due(s.source, s.list, r) : r.page || r.err) continue
        // a list read on a press only shows what is kept; without the bridge there is nobody to ask it
        try { await (kept ? readKept(s.source, s.list, !kept.onPress && reachable(kept)) : readList(s.source, s.list)) } catch (err) { if (wasStopped(err)) return }
        page?.changed?.(plugin.id, t.id)
      }
    } finally { filling.delete(t.id) }
  }
  const reachable = q => !q.bridge || !page?.bridge || !!page.bridge()
  const tabOf = id => {
    const t = manifest.contributes.tabs.find(x => x.id === id)
    if (!t?.shelves) throw new PluginError('not-found', 'no such tab')
    return t
  }

  // a tab of shelves: one per list; a tile opens the item's screen inside the tab. The screen is there at once and
  // each shelf comes into it when it arrives (page.changed).
  // Reading an item is one cancellation scope: the user left, or the deadline passed.
  async function view (arg, { signal: outer } = {}) { return stoppable(scope => viewIn(arg, scope), null, outer) }
  async function viewIn ({ tab, path, query }, scope) {
    const t = tabOf(tab)
    const parts = String(path || '').split('/')
    const words = searchable.length ? wordsOf(query?.q) : ''
    if (parts[0] === 'item' && parts.length === 4) return itemView(t, { source: parts[1], list: parts[2], key: parts[3] }, scope, words)
    if (parts[0] === 'found' && parts.length === 3) return itemView(t, { source: parts[1], words, key: parts[2] }, scope)
    if (words) return searchView(t, words)
    fill(t)
    const all = t.shelves.reduce((n, s) => n + listOf(s.source, s.list).items.length, 0)
    return { type: 'stack', children: [{ type: 'heading', level: 1, text: t.label }, ...searchForm(t), ...t.shelves.flatMap(s => shelfView(s, all < TAB_ITEMS))] }
  }
  const names = a => a.length < 2 ? a.join('') : a.slice(0, -1).join(', ') + ' and ' + a.at(-1)
  function searchForm (t, words = '') {
    if (!searchable.length) return []
    // a shelf of a source that has no search, by its site's wish or for want of one: said, not left to be found out
    const without = [...new Set(t.shelves.filter(s => !pkg.sources[s.source].search && !pkg.sources[s.source].lists[s.list]?.items).map(s => pkg.sources[s.source].name))]
    // Mote can say only that it did not look; and where a license is to be read, when the search reads one
    const unchecked = (ids, more) => ids.length ? ` Mote has not checked what is found on ${names(ids.map(id => pkg.sources[id].name))}${more}.` : ''
    const licensed = id => !!pkg.sources[id].search.fields.license
    const about = `Searches ${names(searchable.map(id => pkg.sources[id].name))} and what is on the shelves here.` + unchecked(searchable.filter(id => !licensed(id)), '') + unchecked(searchable.filter(licensed), ": look at a title's page for its license") + (without.length ? ` ${names(without)} ${without.length > 1 ? 'have' : 'has'} no search: only what was loaded here is looked through.` : '')
    return [{ type: 'form', inline: true, about, submit: { label: 'search', action: 'search' }, children: [{ type: 'input', name: 'q', label: `search ${t.label}`, kind: 'search', value: words }] }]
  }
  // What is on the shelves already, without a request, then what each source answers.
  function searchView (t, words) {
    const input = providerInput(words)
    const head = [{ type: 'back', label: 'all shelves', action: { route: '' } }, { type: 'heading', level: 1, text: t.label }, ...searchForm(t, words)]
    if (!input.query) return { type: 'stack', children: [...head, { type: 'empty', text: 'Type a word to search for.' }] }
    let room = SEARCH_ITEMS
    let cut = false
    const fit = items => { const x = items.slice(0, room); room -= x.length; cut ||= x.length < items.length; return x }
    const here = t.shelves.flatMap(s => {
      const q = pkg.sources[s.source].lists[s.list]
      const r = written(s.source, s.list)
      // what was kept of a list is in this browser: read, not asked
      if (q?.reuse && !r.opened && !r.loading) readKept(s.source, s.list, false).catch(() => {}).then(() => page?.changed?.(plugin.id, t.id))
      const items = fit(matching(r.items, input))
      return items.length ? drawn({ title: q.label, items, kind: q.kind, name: pkg.sources[s.source].name, route: x => ({ route: `item/${s.source}/${s.list}/${x.key}`, q: words }) }) : []
    })
    const there = searchable.flatMap(src => {
      const def = pkg.sources[src]
      const r = findOf(src, words)
      if (!r.page && !r.err && !r.loading) askFind(t, src, words)
      const more = label => ({ type: 'row', children: [{ type: 'button', label, style: 'secondary', small: true, action: { event: 'more', value: { source: src, words } } }] })
      if (r.err && !r.loading) return [...found(src, fit(r.items), words), { type: 'notice', text: `${def.name}: ${r.err}` }, more('try again')]
      if (!r.page) return [{ type: 'shelf', title: def.name, waiting: `asking ${def.name}…` }]
      if (!r.items.length) return [{ type: 'empty', text: `${def.name}: nothing found.` }, ...(r.more ? [more('look further')] : [])]
      return [...found(src, fit(r.items), words), ...(r.more && room ? [more('more results')] : []), ...(r.loading ? [{ type: 'text', tone: 'dim', text: `asking ${def.name}…` }] : [])]
    })
    return { type: 'stack', children: [...head, ...here, ...there, ...(cut || !room ? [{ type: 'text', tone: 'dim', text: 'There may be more than fits here. Add a word to narrow the search.' }] : [])] }
  }
  const found = (src, items, words) => items.length ? drawn({ title: pkg.sources[src].name, items, kinds: true, name: pkg.sources[src].name, route: x => ({ route: `found/${src}/${x.key}`, q: words }) }) : []

  // Titles as Mote draws them: posters when every one has an IMDb id, square covers for music and books, wide pictures
  // for the rest, and rows where the site has no pictures.
  function drawn ({ title, about, items, count = items.length, kind = null, kinds = false, name, route }) {
    if (!items.some(({ f }) => pictureOf(f)) && !items.every(({ f }) => f.imdb) && !kinds && (kind === 'album' || kind === 'track')) {
      return [
        { type: 'heading', level: 2, text: title, count, ...(about ? { about } : {}) },
        { type: 'list', children: items.map(x => listRow(x, name, route)) }
      ]
    }
    const portrait = items.every(x => x.f.imdb) || undefined
    const square = !portrait && !kinds && ['audiobook', 'album', 'track'].includes(kind) ? true : undefined
    return [{
      type: 'shelf',
      title,
      about,
      portrait,
      square,
      count,
      children: items.map(x => {
        const { f } = x
        const r = resultOf(f)
        const image = pictureOf(f)
        const by = cutText([kinds ? KIND_WORD[f.kind] : null, r.year, people(f)].filter(Boolean).join(' · '), TILE_TEXT)
        return { type: 'tile', title: cutText(r.title, TILE_TEXT), subtitle: by || undefined, portrait, square, ...(image ? { image } : {}), action: route(x) }
      })
    }]
  }
  function listRow (x, name, route) {
    const who = people(x.f)
    return { type: 'item', icon: x.f.kind === 'movie' ? 'video' : 'audio', title: cutText(who || x.f.title, TILE_TEXT), subtitle: who ? cutText(x.f.title, TILE_TEXT) : undefined, meta: [name], action: route(x) }
  }

  function shelfView ({ source: src, list }, room) {
    const def = pkg.sources[src]
    const q = Object.hasOwn(def.lists, list) ? def.lists[list] : { label: list }
    const title = q.label
    const about = q.about || undefined
    const r = written(src, list)
    const route = x => ({ route: `item/${src}/${list}/${x.key}` })
    // a longer list shows the ones that have their turn today; the others are a press or a search away, not a request
    const today = r.all ? r.items : daily(r.items, q.show, dayOf(clockNow()))
    const rest = today.length < r.items.length ? [{ type: 'row', children: [{ type: 'button', label: `show all ${r.items.length}`, style: 'secondary', small: true, action: { event: 'all', value: { source: src, list } } }] }] : []
    if (q.reuse) return keptView(src, list, q, r, today, rest, route)
    const read = label => ({ type: 'button', label, style: 'secondary', small: true, action: { event: 'more', value: { source: src, list } } })
    const failed = r.err && !r.loading ? [{ type: 'notice', text: `${title}: ${r.err}` }, { type: 'row', children: [read(`try ${title} again`)] }] : []
    const waiting = `asking ${def.name}…`
    if (!r.page) return failed.length ? failed : [{ type: 'shelf', title, about, waiting }]
    if (!r.items.length) return [{ type: 'empty', text: `${title}: nothing listed.` }]
    return [
      ...drawn({ title, about, items: today, count: r.items.length, kind: q.kind, name: def.name, route }),
      ...rest,
      ...failed,
      // the button stays while its page is read, so focus does too; pressing it again asks nothing twice
      ...(!failed.length && r.more && room ? [{ type: 'row', children: [read(`more ${title}`)] }] : []),
      ...(r.loading ? [{ type: 'text', tone: 'dim', text: waiting }] : [])
    ]
  }
  // a film's poster as Mote draws it in Movies, while lookups are on; else the picture its source gives
  const pictureOf = f => f.imdb && page?.posters?.() ? 'poster:' + f.imdb : f.poster || f.thumb || null

  // A list whose answer is kept: its titles, when they were read, and the button that asks for newer ones once the site
  // may be asked again.
  function keptView (src, list, q, r, today, rest, route) {
    const def = pkg.sources[src]
    if (!r.items.length && !q.onPress && (r.loading || !r.opened)) return [{ type: 'shelf', title: q.label, about: q.about || undefined, waiting: `asking ${def.name}…` }]
    const head = r.items.length ? [...drawn({ title: q.label, about: q.about || undefined, items: today, count: r.items.length, kind: q.kind, name: def.name, route }), ...rest] : [{ type: 'heading', level: 2, text: q.label, ...(q.about ? { about: q.about } : {}) }]
    if (r.loading) head.push({ type: 'text', tone: 'dim', text: `asking ${def.name}…` })
    if (r.loading) return head
    const foot = []
    const until = keep.wait(r.rec, q.reuse)
    const why = r.err || r.rec?.err
    if (why) foot.push({ type: 'notice', text: `${def.name}: ${why}` + (until ? `. It can be asked again at ${clockWords(until, clockNow())}.` : '') })
    else if (r.rec?.items) foot.push({ type: 'text', tone: 'dim', size: 'small', text: `${r.items.length ? '' : 'Nothing listed. '}Read ${clockWords(r.rec.at, clockNow())}.` })
    if (!reachable(q)) foot.push({ type: 'text', tone: 'dim', text: `${def.name} can only be read through the bridge.` })
    else if (!until) foot.push({ type: 'row', children: [{ type: 'button', label: r.items.length ? 'look for newer ones' : `show ${q.label}`, style: 'secondary', small: true, action: { event: 'more', value: { source: src, list } } }] })
    return [...head, ...foot]
  }

  // The item an address names: on the pages read so far, on the first page when none was read yet, or, when it is
  // not listed there any more, what the definition's detail says of an item with that id.
  // at: { source, list, key } on a shelf, { source, words, key } among what a search found.
  const recordOf = at => at.list == null ? findOf(at.source, at.words) : written(at.source, at.list)
  async function itemOf (at, scope) {
    const { source: src, list, key } = at
    const r = recordOf(at)
    const listed = () => r.items.find(x => x.key === key)?.f
    const kept = list != null && keptList(src, list)
    if (kept) {
      // an address asks a site that is read on a press only for nothing: only what is kept counts
      if (!r.opened) await (r.loading || readKept(src, list, false)).catch(() => {})
      if (listed() || kept.onPress) return listed() || null
      // nor is a site asked that wants to be left alone for now, as any tab found out
      const rec = await keep.read(keepKey(src, list)).catch(() => r.rec)
      if (rec?.err && keep.wait(rec, kept.reuse)) return null
    } else if (!r.page && !r.err && (list != null || at.words)) {
      // of a search too: its rows say more than the detail does (the kind, the trackers)
      try { await (list == null ? readFind(src, at.words) : readList(src, list)) } catch (err) { if (wasStopped(err, scope)) throw halted() }
    }
    if (scope?.aborted) throw halted()
    const f = listed() || r.found.get(key)
    if (f || !OWN_KEY.test(key)) return f || null
    const def = pkg.sources[src]
    // a title of a further page, or no longer listed: by its id, with what the definition says of every row
    const kind = list == null ? providerInput(at.words).kind : def.lists[list].kind
    const known = { ...(kind ? { kind } : {}), ...source(src).fixed(list == null ? def.search : def.lists[list], key) }
    let full
    try { full = await stoppable(signal => source(src).detail({ ...known, id: key }, { signal }), null, scope) } catch (err) { throw wasStopped(err, scope) ? halted() : err }
    if (!full?.title) return null
    r.found.set(key, full)
    return full
  }

  const inTab = (t, at) => at.list == null ? searchable.includes(at.source) : t.shelves.some(s => s.source === at.source && s.list === at.list)
  async function itemView (t, at, scope = null, words = at.words) {
    const back = { type: 'back', label: words ? 'search' : t.label, action: { route: '', ...(words ? { q: words } : {}) } }
    if (!inTab(t, at)) return { type: 'stack', children: [back, { type: 'empty', text: 'Not found.' }] }
    let f = null
    let why = ''
    // a site that did not answer has not said that the item is gone
    try { f = await itemOf(at, scope) } catch (err) { if (wasStopped(err, scope)) throw err; why = String(err.message || err).slice(0, 200) }
    if (!f) return { type: 'stack', children: [back, { type: 'empty', text: why || recordOf(at).err || 'This item is no longer listed.' }] }
    const r = resultOf(f)
    const image = pictureOf(f)
    const portrait = !!f.imdb || undefined
    const lines = [people(f), [r.year, f.runtime ? clock(f.runtime) : null, f.language].filter(Boolean).join(' · '), (f.genres || []).slice(0, 5).join(', ')].filter(Boolean)
    const value = at
    const square = !portrait && ['audiobook', 'album', 'track'].includes(f.kind) && image ? true : undefined
    const shared = f.infoHash ? sharedWords(page?.sharing?.(f, plugin.id, t.id)) : null
    // a found title whose search reads licenses and had none for it: said (no request more)
    const from = at.list == null && (recordOf(at).items.some(x => x.key === at.key) ? pkg.sources[at.source].search : pkg.sources[at.source].detail)
    const license = f.license ? licenseOf(f.license) : from?.fields?.license ? { text: 'No license named in the search.', href: null } : null
    // the press plays it, unless what it is does not play
    const main = f.kind === 'other' ? { label: 'open', action: { event: 'open', value } } : { label: 'play', icon: 'play', action: { event: 'play', value } }
    return {
      type: 'stack',
      children: [
        back,
        {
          type: 'detail',
          title: r.title,
          lines,
          portrait,
          square,
          ...(image ? { image } : {}),
          children: [{ type: 'row', children: [{ type: 'button', ...main }, { type: 'button', label: 'add to library', style: 'secondary', action: { event: 'add', value } }] }, ...(shared ? [shared] : [])]
        },
        f.summary ? { type: 'text', text: f.summary } : { type: 'text', tone: 'dim', text: 'No description.' },
        ...(license ? [license.href ? { type: 'link', label: license.text, action: { page: license.href } } : { type: 'text', tone: 'dim', text: license.text }] : []),
        ...(f.url ? [{ type: 'link', label: `its page on ${new URL(f.url).hostname.replace(/^www\./, '')}`, action: { page: f.url } }] : [])
      ]
    }
  }

  // "more" (or "try again") under a shelf, or open or add on an item's screen: complete the result, then the page
  // acts on it
  async function event ({ tab, event: name, value, values }, { signal } = {}) {
    const t = tabOf(tab)
    if (name === 'search') { page?.words?.(plugin.id, t.id, wordsOf(values?.q)); return }
    if (!['open', 'play', 'add', 'more', 'all'].includes(name)) return
    const src = String(value?.source || '')
    const at = { source: src, key: String(value?.key ?? ''), ...(value?.words == null ? { list: String(value?.list || '') } : { words: wordsOf(value.words) }) }
    if (!inTab(t, at)) throw new PluginError('not-found', 'no such shelf')
    const { list } = at
    if (name === 'all') { recordOf(at).all = true; return }
    if (name === 'more') {
      const r = recordOf(at)
      if (list == null) { if (at.words && (!r.page || r.more)) askFind(t, src, at.words); return }
      // not awaited: the screen says it is being read, and is told when it is there
      if (keptList(src, list) ? reachable(keptList(src, list)) : !r.page || r.more) readList(src, list).then(() => {}, () => {}).then(() => page?.changed?.(plugin.id, t.id))
      return
    }
    if (!page) throw new PluginError('unsupported', 'not available here')
    const f = await itemOf(at, signal)
    if (!f) throw new PluginError('not-found', 'This item is no longer listed.')
    const full = await complete(at, f, signal)
    // the caller gave up (its deadline passed) while the detail was read: the page does not act after
    // it has already said the action failed
    if (signal?.aborted) throw halted()
    return page[name](full, plugin.id)
  }

  // The rest of a listed item, asked for once: presses that overlap share it, and a later one finds it read. What was
  // written down or read before does when the site does not answer now. Of a site read rarely a .torrent is fetched
  // once, also after a reload, and not again soon after it failed.
  function complete (place, f, signal) {
    const { source: src, list, key } = place
    const at = list == null ? `${src}?${place.words}/${key}` : `${src}/${list}/${key}`
    const kept = list != null && keptList(src, list)
    const r = recordOf(place)
    if (f.infoHash && (kept || r.done.has(key))) return f
    if (completing.has(at)) return completing.get(at)
    const work = (async () => {
      if (kept) {
        await keep.mayFetch(keepKey(src, list), key, kept.reuse, (t, busy) => `${pkg.sources[src].name} ${busy ? 'asked for a pause' : 'did not give this one'}. Try again at ${clockWords(t, clockNow())}.`)
      }
      let full
      try {
        full = await resolve({ source: src, fields: f }, kept ? {} : { signal })
      } catch (err) {
        if (wasStopped(err, signal)) throw err
        if (kept) await keep.missed(keepKey(src, list), key, kept.reuse, err).catch(() => {})
        if (!f.infoHash) throw err
        return f
      }
      r.done.add(key)
      const row = r.items.find(x => x.key === key)
      if (row) row.f = full
      if (kept && f.id) await keep.learn(keepKey(src, list), f.id, full.infoHash).catch(() => {})
      return full
    })().finally(() => completing.delete(at))
    completing.set(at, work)
    return work
  }

  /** The rest of one result (detail requests, its .torrent): what open and add need. */
  async function resolve ({ source: src, provider, fields }, { signal: outer } = {}) {
    const id = src || sourceOf(provider)
    const full = await stoppable(signal => source(id).detail(fields || {}, { signal }), null, outer)
    if (!full.infoHash) throw new PluginError('failed', 'the site gives no torrent for this item')
    return full
  }

  const provides = []
  if (manifest.contributes.search.some(s => s.source || !manifest.main)) provides.push('search')
  if (manifest.contributes.tabs.some(t => t.shelves)) provides.push('view', 'event')
  provides.push('resolve')
  return { provides, search, view, event, resolve, source, stop }
}

const LABEL = { kind: 'kind', year: 'year', released: 'released', runtime: 'runtime', directors: 'directed by', writers: 'written by', studio: 'studio', network: 'network', artist: 'artist', albumArtist: 'album artist', author: 'author', narrator: 'read by', show: 'series', season: 'season', episode: 'episode', album: 'album', series: 'book series', genres: 'genres', collections: 'collections', language: 'language', country: 'country', contentRating: 'rating', license: 'license', imdb: 'IMDb', tmdb: 'TMDB', tvdb: 'TVDB', musicbrainz: 'MusicBrainz', isbn: 'ISBN', resolution: 'resolution', source: 'source', videoCodec: 'video', audioCodec: 'audio', releaseGroup: 'release group', uploaded: 'uploaded', url: 'page' }
/** A stored record (an item's supplied metadata) as [label, text] lines for the torrent page. */
export function suppliedLines (md) {
  const out = []
  for (const [k, label] of Object.entries(LABEL)) {
    const v = md?.[k]
    if (v == null || (Array.isArray(v) && !v.length)) continue
    const text = k === 'runtime' ? clock(v) : k === 'kind' ? KIND_WORD[v] || v : k === 'uploaded' ? String(v).slice(0, 10) : Array.isArray(v) ? v.join(', ') : String(v)
    out.push([label, text])
  }
  return out
}
