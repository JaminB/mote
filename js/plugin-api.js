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

export const API_LIMITS = { annotation: 4096, query: 200, results: 100, toastText: 200, toastEvery: 3000, route: 200 }
// Events a plugin can subscribe to, and the permission each needs.
export const EVENTS = { library: 'library.read', player: 'player.read', route: 'ui', settings: null }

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
    annotation: e.pa?.[pid] ?? null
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

/** An annotation is a small JSON object; `kind` in it claims the item for one of the plugin's media types. */
export function checkAnnotation (data, manifest) {
  if (data === null) return null
  if (!isObj(data)) throw bad('an annotation is a JSON object, or null to remove it')
  let text
  try { text = JSON.stringify(data) } catch { throw bad('an annotation must be JSON') }
  if (text.length > API_LIMITS.annotation) throw new PluginError('limit', `an annotation is larger than ${API_LIMITS.annotation} bytes`)
  if (data.kind != null) {
    if (!manifest.permissions.includes('media')) throw new PluginError('permission', 'claiming an item (kind) needs the "media" permission')
    if (!manifest.contributes.media.some(m => m.id === data.kind)) throw bad(`"${data.kind}" is not one of the plugin's media types`)
  }
  return JSON.parse(text)
}

/**
 * plugin: { id, name, manifest, granted: Set }. deps: see app.js `pluginDeps`.
 * -> { method: { perm, fn } }
 */
export function buildApi (plugin, deps) {
  const { id, manifest } = plugin
  const limiter = createLimiter({ now: deps.now })
  let lastToast = -Infinity
  const kv = () => deps.store.kv(id)
  const entry = h => { const e = deps.lib.get(hash(h)); if (!e) throw new PluginError('not-found', 'not in the library'); return e }
  const player = name => (...a) => deps.player[name](...a)

  return {
    // parsing: pure, no permission
    'parse.extract': { perm: null, fn: (input, spec) => runExtract(input, spec, deps.parse) },
    'parse.links': {
      perm: null,
      fn: (input, base) => {
        if (typeof base !== 'string') throw bad('links needs the page address to resolve against')
        return runLinks(input, base, deps.parse)
      }
    },
    'parse.text': { perm: null, fn: input => runText(input, deps.parse) },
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
        if (item.name != null && (typeof item.name !== 'string' || item.name.length > 300)) throw bad('name must be text')
        const r = deps.lib.add(item.magnet, item.name || null)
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
      fn: link => {
        if (typeof link !== 'string' || link.length > 8192) throw bad('open needs a magnet link, info-hash or share link')
        if (!deps.open(link)) throw bad('not a magnet link, info-hash or Mote share link')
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
        if (e.files && !e.files[ref.i]) throw new PluginError('not-found', 'no such file in that torrent')
        return deps.player.play({ h: ref.h, i: ref.i, at: ref.at ?? null, rate: ref.rate ?? null })
      }
    },
    'player.pause': { perm: 'player.control', fn: player('pause') },
    'player.resume': { perm: 'player.control', fn: player('resume') },
    'player.seek': {
      perm: 'player.control',
      fn: t => { if (!Number.isFinite(t) || t < 0) throw bad('seek needs seconds'); return deps.player.seek(t) }
    },
    'player.rate': {
      perm: 'player.control',
      fn: r => { if (!(r >= 0.5 && r <= 3)) throw bad('rate must be between 0.5 and 3'); return deps.player.rate(r) }
    },
    'player.next': { perm: 'player.control', fn: player('next') },
    'player.prev': { perm: 'player.control', fn: player('prev') },

    'cache.state': { perm: 'cache.read', fn: h => { entry(h); return deps.cache.state(h) } },
    'cache.warm': { perm: 'cache.write', fn: (h, i) => { entry(h); return deps.cache.mode(h, index(i), 'warm') } },
    'cache.keep': { perm: 'cache.write', fn: (h, i) => { entry(h); return deps.cache.mode(h, index(i), 'keep') } },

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
        if (typeof route !== 'string' || route.length > API_LIMITS.route || (route !== '' && (!/^[\w.~-]+(\/[\w.~-]+)*$/.test(route) || route.split('/').some(s => s === '.' || s === '..')))) throw bad('a route is a path such as "books/3"')
        return deps.ui.navigate(id, route)
      }
    },
    info: { perm: null, fn: () => ({ id, name: plugin.name, version: manifest.version, api: API_LEVEL }) }
  }
}
