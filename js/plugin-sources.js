// A plugin's source definitions, served by Mote itself (SOURCES.md): search providers, browse-list
// tabs drawn as shelves, and the detail of one result, all from the definitions' data through the
// interpreter (source-run.js). No plugin code runs here; a plugin made only of definitions never gets
// a sandbox. The page's own actions on a result (open, add) are handed in. Pure.
import { createSource } from './source-run.js'
import { PluginError } from './plugin-rpc.js'
import { parse } from './query.js'
import { storedFields, normalizeFields } from './source-fields.js'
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

/**
 * plugin: { id, name, manifest, pkg: { sources }, granted: Set, api } (plugin-host.js). page: the
 * page's own actions on a result the user pressed: { open(fields, pid), add(fields, pid) }.
 * -> { provides, search, view, event, resolve, source(id) }
 */
export function createDeclarative (plugin, { page = null, now, sleep, clock: perf } = {}) {
  const { manifest, pkg, granted, api } = plugin
  const runners = new Map()
  const lists = new Map() // `${source}/${list}` -> items of its first page, for the tab's item screens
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
  function stop () { for (const c of running) c.abort(); running.clear(); searching.clear() }

  async function search ({ provider, query, page: n = 1 }, { signal: outer } = {}) {
    if (!granted.has('search')) throw new PluginError('permission', 'permission "search" was not granted')
    const input = providerInput(query)
    if (!input.query) return { items: [], more: false }
    const id = sourceOf(provider)
    const r = await stoppable(signal => source(id).search({ query: input.query, kind: input.kind, year: input.year, res: input.res, page: n, signal }), provider, outer)
    return { items: r.items.map(fields => ({ fields })), more: r.more }
  }

  async function listItems (src, list, outer = null) {
    const k = src + '/' + list
    if (!lists.has(k)) {
      const r = await stoppable(signal => source(src).list(list, { page: 1, signal }), null, outer)
      lists.set(k, r.items)
    }
    return lists.get(k)
  }
  const tabOf = id => {
    const t = manifest.contributes.tabs.find(x => x.id === id)
    if (!t?.shelves) throw new PluginError('not-found', 'no such tab')
    return t
  }

  // a tab of shelves: one per list; a tile opens the item's screen inside the tab
  // One cancellation scope for the whole screen: stopped (the user left, the deadline passed), no
  // further shelf is asked for; an ordinary shelf error is shown and the next shelf still loads.
  async function view (arg, { signal: outer } = {}) { return stoppable(scope => viewIn(arg, scope), null, outer) }
  async function viewIn ({ tab, path }, scope) {
    const t = tabOf(tab)
    const parts = String(path || '').split('/')
    if (parts[0] === 'item' && parts.length === 4) return itemView(t, parts[1], parts[2], +parts[3], scope)
    const out = [{ type: 'heading', level: 1, text: t.label }]
    for (const sh of t.shelves) {
      const def = pkg.sources[sh.source]
      const title = Object.hasOwn(def.lists, sh.list) ? def.lists[sh.list].label : sh.list
      let items
      if (scope.aborted) throw halted()
      try { items = await listItems(sh.source, sh.list, scope) } catch (err) {
        if (wasStopped(err, scope)) throw halted()
        out.push({ type: 'notice', text: `${title}: ${String(err.message || err).slice(0, 200)}` })
        continue
      }
      if (!items.length) { out.push({ type: 'empty', text: `${title}: nothing listed.` }); continue }
      out.push({
        type: 'shelf',
        title,
        count: items.length,
        children: items.slice(0, 60).map((f, n) => {
          const r = resultOf(f)
          return { type: 'tile', title: r.title, subtitle: [r.year, people(f)].filter(Boolean).join(' · ') || undefined, ...(r.image ? { image: r.image } : {}), action: { route: `item/${sh.source}/${sh.list}/${n}` } }
        })
      })
    }
    return { type: 'stack', children: out }
  }

  async function itemView (t, src, list, n, scope = null) {
    const back = { type: 'back', label: t.label, action: { route: '' } }
    if (!t.shelves.some(s => s.source === src && s.list === list)) return { type: 'stack', children: [back, { type: 'empty', text: 'Not found.' }] }
    const items = await listItems(src, list, scope)
    const f = Number.isInteger(n) ? items[n] : null
    if (!f) return { type: 'stack', children: [back, { type: 'empty', text: 'This item is no longer listed.' }] }
    const r = resultOf(f)
    const lines = [people(f), [r.year, f.runtime ? clock(f.runtime) : null, f.language].filter(Boolean).join(' · '), (f.genres || []).slice(0, 5).join(', ')].filter(Boolean)
    const value = { source: src, list, n }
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
        f.summary ? { type: 'text', text: f.summary } : { type: 'text', tone: 'dim', text: 'No description.' },
        ...(f.license ? [{ type: 'text', tone: 'dim', text: 'License: ' + f.license }] : [])
      ]
    }
  }

  // the user pressed open or add on an item screen: complete the result, then the page acts on it
  async function event ({ tab, event: name, value }, { signal } = {}) {
    tabOf(tab)
    if (name !== 'open' && name !== 'add') return
    if (!page) throw new PluginError('unsupported', 'not available here')
    const src = String(value?.source || '')
    const items = await listItems(src, String(value?.list || ''), signal)
    const f = items[value?.n]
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
