// A plugin's source definitions, served by Mote itself (SOURCES.md): search providers, browse-list
// tabs drawn as shelves, and the detail of one result, all from the definitions' data through the
// interpreter (source-run.js). No plugin code runs here; a plugin made only of definitions never gets
// a sandbox. The page's own actions on a result (open, add) are handed in. Pure.
import { createSource } from './source-run.js'
import { PluginError } from './plugin-rpc.js'
import { parse } from './query.js'
import { storedFields, normalizeFields, cutText } from './source-fields.js'
import { hostAllowed } from './plugin-manifest.js'

// Mote's search words -> what a source is asked: the plain words, a kind when the search names one,
// and a single year or resolution when the search filters on exactly one (a range, a negation or two
// filters name nothing a source can ask for whole, so they are left out rather than guessed at)
const KIND_OF = { movie: 'movie', show: 'show', music: 'album', audiobook: 'audiobook', other: 'other' }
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
const TAB_ITEMS = 500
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
  if (!n) return { type: 'notice', text: 'Nobody is sharing this right now, so it may not play. Add it to your library and try again another day.' }
  return { type: 'text', size: 'small', text: n === 1 ? 'One person is sharing this right now.' : `${n.toLocaleString('en-US')} people are sharing this right now.` }
}

/**
 * plugin: { id, name, manifest, pkg: { sources }, granted: Set, api } (plugin-host.js). page: the
 * page's own actions on a result the user pressed: { open(fields, pid), add(fields, pid) }; changed(pid, tab):
 * another shelf of that tab arrived, draw it again; sharing(hash, pid, tab): how many people share a torrent, 'asking'
 * (changed follows) or null when that is not known.
 * -> { provides, search, view, event, resolve, source(id) }
 */
export function createDeclarative (plugin, { page = null, now, sleep, clock: perf } = {}) {
  const { manifest, pkg, granted, api } = plugin
  const runners = new Map()
  // `${source}/${list}` -> what was read of it: { items: [{ key, f }], page, more, err, loading, found (items an
  // address named that are not listed) }
  const lists = new Map()
  const filling = new Set() // tabs whose shelves are being read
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
    for (const r of lists.values()) r.err = null // coming back to the tab asks again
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
  function listOf (src, list) {
    const k = src + '/' + list
    if (!lists.has(k)) lists.set(k, { items: [], page: 0, more: false, err: null, loading: null, found: new Map() })
    return lists.get(k)
  }
  // The tab's shelves that were not read yet, one after another; the page is told of each as it arrives, and a
  // shelf that failed says so and does not hold up the next one.
  async function fill (t) {
    if (filling.has(t.id)) return
    filling.add(t.id)
    try {
      for (const s of t.shelves) {
        const r = listOf(s.source, s.list)
        if (r.page || r.err) continue
        try { await readList(s.source, s.list) } catch (err) { if (wasStopped(err)) return }
        page?.changed?.(plugin.id, t.id)
      }
    } finally { filling.delete(t.id) }
  }
  const tabOf = id => {
    const t = manifest.contributes.tabs.find(x => x.id === id)
    if (!t?.shelves) throw new PluginError('not-found', 'no such tab')
    return t
  }

  // a tab of shelves: one per list; a tile opens the item's screen inside the tab. The screen is there at once and
  // each shelf comes into it when it arrives (page.changed).
  // Reading an item is one cancellation scope: the user left, or the deadline passed.
  async function view (arg, { signal: outer } = {}) { return stoppable(scope => viewIn(arg, scope), null, outer) }
  async function viewIn ({ tab, path }, scope) {
    const t = tabOf(tab)
    const parts = String(path || '').split('/')
    if (parts[0] === 'item' && parts.length === 4) return itemView(t, parts[1], parts[2], parts[3], scope)
    fill(t)
    const all = t.shelves.reduce((n, s) => n + listOf(s.source, s.list).items.length, 0)
    return { type: 'stack', children: [{ type: 'heading', level: 1, text: t.label }, ...t.shelves.flatMap(s => shelfView(s, all < TAB_ITEMS))] }
  }
  function shelfView ({ source: src, list }, room) {
    const def = pkg.sources[src]
    const title = Object.hasOwn(def.lists, list) ? def.lists[list].label : list
    const r = listOf(src, list)
    const read = label => ({ type: 'button', label, style: 'secondary', small: true, action: { event: 'more', value: { source: src, list } } })
    const failed = r.err && !r.loading ? [{ type: 'notice', text: `${title}: ${r.err}` }, { type: 'row', children: [read(`try ${title} again`)] }] : []
    const waiting = { type: 'text', tone: 'dim', text: `asking ${def.name}…` }
    if (!r.page) return failed.length ? failed : [{ type: 'heading', level: 2, text: title }, waiting]
    if (!r.items.length) return [{ type: 'empty', text: `${title}: nothing listed.` }]
    return [
      {
        type: 'shelf',
        title,
        count: r.items.length,
        children: r.items.map(({ key, f }) => {
          const x = resultOf(f)
          const by = cutText([x.year, people(f)].filter(Boolean).join(' · '), TILE_TEXT)
          return { type: 'tile', title: cutText(x.title, TILE_TEXT), subtitle: by || undefined, ...(x.image ? { image: x.image } : {}), action: { route: `item/${src}/${list}/${key}` } }
        })
      },
      ...failed,
      // the button stays while its page is read, so focus does too; pressing it again asks nothing twice
      ...(!failed.length && r.more && room ? [{ type: 'row', children: [read(`more ${title}`)] }] : []),
      ...(r.loading ? [waiting] : [])
    ]
  }

  // The item an address names: on the pages read so far, on the first page when none was read yet, or, when it is
  // not listed there any more, what the definition's detail says of an item with that id.
  async function itemOf (src, list, key, scope) {
    const r = listOf(src, list)
    const listed = () => r.items.find(x => x.key === key)?.f
    if (!r.page && !r.err) {
      try { await readList(src, list) } catch (err) { if (wasStopped(err, scope)) throw halted() }
    }
    if (scope?.aborted) throw halted()
    const f = listed() || r.found.get(key)
    if (f || !OWN_KEY.test(key)) return f || null
    const def = pkg.sources[src]
    let full
    try { full = await stoppable(signal => source(src).detail({ id: key, kind: def.lists[list].kind }, { signal }), null, scope) } catch (err) { throw wasStopped(err, scope) ? halted() : err }
    if (!full?.title) return null
    r.found.set(key, full)
    return full
  }

  async function itemView (t, src, list, key, scope = null) {
    const back = { type: 'back', label: t.label, action: { route: '' } }
    if (!t.shelves.some(s => s.source === src && s.list === list)) return { type: 'stack', children: [back, { type: 'empty', text: 'Not found.' }] }
    let f = null
    let why = ''
    // a site that did not answer has not said that the item is gone
    try { f = await itemOf(src, list, key, scope) } catch (err) { if (wasStopped(err, scope)) throw err; why = String(err.message || err).slice(0, 200) }
    if (!f) return { type: 'stack', children: [back, { type: 'empty', text: why || listOf(src, list).err || 'This item is no longer listed.' }] }
    const r = resultOf(f)
    const lines = [people(f), [r.year, f.runtime ? clock(f.runtime) : null, f.language].filter(Boolean).join(' · '), (f.genres || []).slice(0, 5).join(', ')].filter(Boolean)
    const value = { source: src, list, key }
    const shared = f.infoHash ? sharedWords(page?.sharing?.(f.infoHash, plugin.id, t.id)) : null
    return {
      type: 'stack',
      children: [
        back,
        {
          type: 'detail',
          title: r.title,
          lines,
          ...(r.image ? { image: r.image } : {}),
          children: [{ type: 'row', children: [{ type: 'button', label: 'open', icon: 'play', action: { event: 'open', value } }, { type: 'button', label: 'add to library', action: { event: 'add', value } }] }]
        },
        ...(shared ? [shared] : []),
        f.summary ? { type: 'text', text: f.summary } : { type: 'text', tone: 'dim', text: 'No description.' },
        ...(f.license ? [{ type: 'text', tone: 'dim', text: 'License: ' + f.license }] : [])
      ]
    }
  }

  // "more" (or "try again") under a shelf, or open or add on an item's screen: complete the result, then the page
  // acts on it
  async function event ({ tab, event: name, value }, { signal } = {}) {
    const t = tabOf(tab)
    if (name !== 'open' && name !== 'add' && name !== 'more') return
    const src = String(value?.source || '')
    const list = String(value?.list || '')
    if (!t.shelves.some(s => s.source === src && s.list === list)) throw new PluginError('not-found', 'no such shelf')
    if (name === 'more') {
      const r = listOf(src, list)
      // not awaited: the screen says it is being read, and is told when it is there
      if (!r.page || r.more) readList(src, list).then(() => {}, () => {}).then(() => page?.changed?.(plugin.id, t.id))
      return
    }
    if (!page) throw new PluginError('unsupported', 'not available here')
    const f = await itemOf(src, list, String(value?.key ?? ''), signal)
    if (!f) throw new PluginError('not-found', 'This item is no longer listed.')
    const full = await resolve({ source: src, fields: f }, { signal })
    // the caller gave up (its deadline passed) while the detail was read: the page does not act after
    // it has already said the action failed
    if (signal?.aborted) throw halted()
    return name === 'open' ? page.open(full, plugin.id) : page.add(full, plugin.id)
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
