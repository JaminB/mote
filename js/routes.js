// Hash routes. Pure: parseRoute() turns location.hash into a view description and href.* builds
// the hashes back, so links and the router cannot drift apart.
//
// The pairing (#b=), share (#m=) and magnet (#magnet:) hashes predate the catalog and are part
// of links already handed out; their shapes must not change.

import { isPlaylistId } from './docs.js'
import { netLink, netHash } from './codec.js'
import { NETWORKS_OFFERED } from './plugin-manifest.js'

const HEX40 = /^[0-9a-f]{40}$/i
const QUERY_KEYS = ['sort', 'f', 'q', 'n']

// The top-level sections, in display order.
export const PIVOTS = [
  ['home', 'home', '#/'],
  ['movies', 'movies', '#/movies'],
  ['shows', 'shows', '#/shows'],
  ['music', 'music', '#/music'],
  ['audiobooks', 'books', '#/audiobooks'], // the address is older than the books one reads
  ['files', 'files', '#/files']
]

// Which pivot a route belongs to (drives the active underline).
const PIVOT_OF = {
  home: 'home',
  movies: 'movies',
  movie: 'movies',
  collection: 'movies',
  shows: 'shows',
  show: 'shows',
  music: 'music',
  artist: 'music',
  album: 'music',
  playlist: 'music',
  audiobooks: 'audiobooks',
  book: 'audiobooks',
  files: 'files',
  disk: 'files',
  torrent: 'files',
  search: null, // results span every pivot, so none is underlined
  // apps (plugin tabs) and devices (this one and linked libraries) are one pivot each, however many
  // there are; settings is a link in the corner, not a pivot
  apps: 'apps',
  plugin: 'apps',
  bridges: 'devices',
  on: 'devices',
  mote: null,
  plugins: null,
  bridge: null,
  network: null,
  backup: null,
  playback: null,
  about: null, // the front page, at any time (front.js)
  remote: null, // a layer over whatever page is open (pad-mount.js overPage)
  read: null // the same: a book (reader.js)
}
export const pivotOf = route => route?.view in PIVOT_OF ? PIVOT_OF[route.view] : 'home'

// The devices view's panes, in order (#/devices, #/devices/nearby, #/devices/sharing).
export const DEVICE_TABS = ['libraries', 'nearby', 'sharing', 'remotes']

const PLUGIN_ID = /^[a-z0-9]+(\.[a-z0-9-]+)+$/
const PLUGIN_PART = /^[\w.~-]{1,64}$/
/**
 * A plugin's own path inside its tab ('' or up to 8 segments of 1 to 64 safe characters, never . or ..).
 * The one rule for every place that makes one (a route action in a view, ui.navigate) and for the parser,
 * so a path a plugin is allowed to produce is one the page can open.
 */
export function pluginPathOk (p) {
  if (p === '') return true
  if (typeof p !== 'string') return false
  const seg = p.split('/')
  return seg.length <= 8 && seg.every(s => PLUGIN_PART.test(s) && s !== '.' && s !== '..')
}

const home = () => ({ view: 'home', query: {} })

function parseQuery (qs) {
  const q = {}
  if (!qs) return q
  const p = new URLSearchParams(qs)
  for (const k of QUERY_KEYS) if (p.get(k)) q[k] = p.get(k)
  return q
}

/**
 * The fragment that opens whatever a piece of shared text points at, or null. The text comes from
 * another app (the share sheet, a magnet: link the OS handed over): it may be a bare magnet link,
 * a Mote share link, an info-hash, or any of those inside a sentence.
 */
export const SHARED_MAX = 16384 // characters of shared text read; a magnet with many trackers fits easily

// The fragment of one URL token, if it is a share link's. Anchored patterns on a slice: linear.
function shareFragment (token, offered) {
  const at = token.search(/https?:\/\//i)
  if (at < 0) return null
  const hash = token.indexOf('#', at)
  if (hash < 0) return null
  const m = /^(#m=[A-Za-z0-9_-]+|#[A-Za-z0-9_-]{27,}|#l=[A-Za-z0-9_-]+)(?![A-Za-z0-9_=-])/.exec(token.slice(hash))
  return m && (offered || !m[1].startsWith('#l=')) ? m[1] : null
}

export function sharedHash (text, offered = NETWORKS_OFFERED) {
  // the text comes from another app or a URL: bounded, and every scan below is linear in it
  text = String(text ?? '').slice(0, SHARED_MAX)
  // a network's own link is the whole text: a name inside it is never read as anything else
  const own = offered && netLink(text)
  if (own) return netHash(own)
  const magnet = /magnet:\?[^\s"'<>]+/i.exec(text)
  // keep "magnet:" literal so parseRoute recognises it; the rest is encoded once, decoded once
  if (magnet) return '#magnet:' + encodeURIComponent(magnet[0].slice(7))
  for (const token of text.split(/\s+/)) {
    const share = shareFragment(token, offered)
    if (share) return share
  }
  const hex = /(?:^|[^0-9a-z])([0-9a-f]{40})(?![0-9a-z])/i.exec(text)
  if (hex) return '#magnet:' + encodeURIComponent('?xt=urn:btih:' + hex[1].toLowerCase())
  return null
}

// Query keys a launch can carry: `open` (a magnet: link, if a platform puts the protocol handler's
// %s in the query) and the share target's `title`, `text` and `url`.
const LAUNCH_KEYS = ['open', 'title', 'text', 'url']

/**
 * An installed app is launched with shared data in the query string (a GET share target cannot use
 * the fragment). Share data must never reach a server, so app.js moves it into the fragment with
 * history.replaceState before anything else runs. search: location.search.
 * -> null when the query carries no launch data, else { hash: the fragment to open (null when the
 *    shared text pointed at nothing), search: what is left of the query ('' or '?…') }
 */
export function launchHash (search, offered = NETWORKS_OFFERED) {
  const p = new URLSearchParams(String(search ?? ''))
  if (!LAUNCH_KEYS.some(k => p.has(k))) return null
  const values = LAUNCH_KEYS.map(k => p.get(k)).filter(Boolean)
  const text = values.join(' ')
  // a title may come before the address: a network's own link is a whole field
  const own = offered && values.map(v => netLink(v)).find(Boolean)
  for (const k of LAUNCH_KEYS) p.delete(k)
  const rest = p.toString()
  return { hash: own ? netHash(own) : sharedHash(text, offered), search: rest ? '?' + rest : '' }
}

export function parseRoute (hash = '', offered = NETWORKS_OFFERED) {
  hash = String(hash)
  // #open=<encoded text>: the magnet: protocol handler's target (manifest.webmanifest)
  if (hash.startsWith('#open=')) {
    let text
    try { text = decodeURIComponent(hash.slice(6)) } catch { return home() }
    const inner = sharedHash(text, offered)
    return inner ? parseRoute(inner, offered) : home()
  }
  if (hash.startsWith('#b=')) return { view: 'pair', value: hash.slice(3), query: {} }
  // another bridge's join link (#j=<a>.<b>.<c>.<d>.<port>.<key>): only ever opens a dialog
  if (hash.startsWith('#j=')) return { view: 'join', value: hash.slice(3), query: {} }
  // a network's own link, as Mote's web link carries it: only ever opens its card
  if (offered && hash.startsWith('#l=')) return { view: 'netlink', value: hash.slice(3), query: {} }
  if (hash.startsWith('#m=')) return { view: 'share', value: hash.slice(3), query: {} }
  // current share links are the bare fragment: base64url has no '/', '=' or ':', so no other route looks like one
  if (/^#[A-Za-z0-9_-]{27,}$/.test(hash)) return { view: 'share', value: hash.slice(1), v: 2, query: {} }
  if (/^#magnet:/i.test(hash)) {
    try { return { view: 'magnet', uri: decodeURIComponent(hash.slice(1)), query: {} } } catch { return home() }
  }
  if (!hash.startsWith('#/')) return home()

  const body = hash.slice(2)
  const qi = body.indexOf('?')
  const path = qi < 0 ? body : body.slice(0, qi)
  const query = parseQuery(qi < 0 ? '' : body.slice(qi + 1))
  let seg
  // a single trailing slash is tolerated (#/movies/); any other empty segment is not a route
  try { seg = path.split('/').filter((s, i, a) => s !== '' || i < a.length - 1).map(decodeURIComponent) } catch { return home() }
  if (seg.some(s => s === '')) return home()
  const [top, a, b] = seg
  const n = seg.length

  switch (top) {
    case undefined: return { view: 'home', query }
    case 'videos': return n === 1 ? { view: 'movies', query } : home()
    case 'search': return n === 1 ? { view: 'search', query } : home()
    // settings: plugins (#/settings, #/settings/plugins), what this Mote is for, the running bridge, how it connects, the library file
    case 'settings':
      if (n === 1 || (n === 2 && a === 'plugins')) return { view: 'plugins', query }
      if (n === 2 && (a === 'mote' || a === 'bridge' || a === 'network')) return { view: a, query }
      if (n === 2 && a === 'playback') return { view: 'playback', query: {} } // what the page does when it plays
      if (n === 2 && a === 'reading') return { view: 'reading', query: {} } // how the reader behaves
      if (n === 2 && a === 'backup') return { view: 'backup', query: {} } // export and import the library
      return home()
    case 'remote': return n === 1 ? { view: 'remote', query: {} } : home() // this device as another Mote's remote
    case 'about': return n === 1 ? { view: 'about', query: {} } : home() // what Mote is, how to get the bridge
    case 'apps': return n === 1 ? { view: 'apps', query: {} } : home() // every plugin tab, by plugin
    // devices: this one and the libraries linked to it, bridges nearby, sharing this one's list
    case 'devices':
      if (n === 1) return { view: 'bridges', tab: 'libraries', query: {} }
      if (n === 2 && DEVICE_TABS.includes(a) && a !== 'libraries') return { view: 'bridges', tab: a, query: {} }
      if (n === 2 && /^[0-9a-f]{8}$/.test(a)) return { view: 'on', id: a, query: {} } // another bridge's disk
      return home()
    // the old forms: still opened (links and bookmarks made before), rewritten by canonicalHash
    case 'plugins': return n === 1 ? { view: 'plugins', query } : home()
    case 'bridge': return n === 1 ? { view: 'bridge', query } : home()
    case 'bridges': return n === 1 ? { view: 'bridges', tab: 'libraries', query: {} } : home()
    case 'on': return n === 2 && /^[0-9a-f]{8}$/.test(a) ? { view: 'on', id: a, query: {} } : home()
    case 'backup': return n === 1 ? { view: 'backup', query: {} } : home()
    // a plugin's tab: #/x/<plugin id>/<tab id>[/<the plugin's own path>]
    case 'x': {
      if (n < 3 || !PLUGIN_ID.test(a) || !/^[a-z][a-z0-9-]{0,31}$/.test(b)) return home()
      const rest = seg.slice(3)
      if (rest.some(s => s.includes('/')) || !pluginPathOk(rest.join('/'))) return home()
      return { view: 'plugin', pid: a, tab: b, path: rest.join('/'), query }
    }
    case 'files':
      if (n === 1) return { view: 'files', query }
      if (n === 2 && a === 'disk') return { view: 'disk', query } // what the bridge has cached and kept
      return home()
    case 't': {
      if (!a || !HEX40.test(a) || n > 3) return home()
      if (n === 3 && !/^\d+$/.test(b)) return home()
      return { view: 'torrent', hash: a.toLowerCase(), idx: n === 3 ? +b : null, query }
    }
    // an ebook, open at its place: #/read/<hash>/<index>
    case 'read': return n === 3 && HEX40.test(a) && /^\d{1,6}$/.test(b) ? { view: 'read', hash: a.toLowerCase(), idx: +b, query: {} } : home()
    case 'movies':
      if (n === 1) return { view: 'movies', query }
      if (n === 2) return { view: 'movie', id: a, query }
      if (n === 3 && a === 'c') return { view: 'collection', id: b, query }
      return home()
    case 'shows':
      if (n === 1) return { view: 'shows', query }
      if (n === 2) return { view: 'show', id: a, season: null, query }
      if (n === 3 && /^\d+$/.test(b)) return { view: 'show', id: a, season: +b, query }
      return home()
    case 'music':
      if (n === 1) return { view: 'music', query }
      if (n === 2) return { view: 'artist', id: a, query }
      if (n === 3) return { view: 'album', artistId: a, id: b, query }
      return home()
    case 'playlist': return n === 2 && isPlaylistId(a) ? { view: 'playlist', id: a, query: {} } : home()
    case 'audiobooks':
      if (n === 1) return { view: 'audiobooks', query }
      if (n === 2) return { view: 'book', id: a, query }
      return home()
  }
  return home()
}

/**
 * The current form of an old route (#/plugins, #/bridge, #/backup, #/bridges, #/on/<id>), its query kept, or null
 * when the hash is not one. The router swaps it in with history.replaceState, so the old form opens
 * the same view and the address bar then shows the new one.
 */
export function canonicalHash (hash) {
  hash = String(hash ?? '')
  if (!hash.startsWith('#/')) return null
  const body = hash.slice(2)
  const qi = body.indexOf('?')
  const path = (qi < 0 ? body : body.slice(0, qi)).replace(/\/$/, '')
  const q = qi < 0 ? '' : body.slice(qi)
  if (path === 'plugins') return '#/settings/plugins' + q
  if (path === 'bridge') return '#/settings/bridge' + q
  if (path === 'backup') return '#/settings/backup' + q
  if (path === 'bridges') return '#/devices' + q
  const on = /^on\/([0-9a-f]{8})$/.exec(path)
  return on ? '#/devices/' + on[1] + q : null
}

const enc = encodeURIComponent

const DOC_PAGE = /^[a-z0-9][a-z0-9-]*$/
/**
 * A link from the app to its documentation (docs/, beside the page; docsite.js reads the same form): the index, a
 * page, or a heading on it. Relative, so it works under any base path. A page or heading that is not a plain
 * name gives the index.
 */
export function docsHref (page = '', anchor = '') {
  if (!page || !DOC_PAGE.test(page)) return 'docs/'
  return 'docs/#/' + page + (anchor && DOC_PAGE.test(anchor) ? '/' + anchor : '')
}

function qs (query) {
  const p = new URLSearchParams()
  for (const k of QUERY_KEYS) if (query?.[k] != null && query[k] !== '') p.set(k, query[k])
  const s = p.toString()
  return s ? '?' + s : ''
}

export const href = {
  home: () => '#/',
  about: () => '#/about',
  remote: () => '#/remote',
  list: (view, query) => (view === 'home' ? '#/' : '#/' + view) + qs(query),
  movie: id => '#/movies/' + enc(id),
  collection: id => '#/movies/c/' + enc(id),
  show: (id, season) => '#/shows/' + enc(id) + (season != null ? '/' + season : ''),
  artist: id => '#/music/' + enc(id),
  album: (artistId, albumId) => '#/music/' + enc(artistId) + '/' + enc(albumId),
  playlist: id => '#/playlist/' + id,
  book: id => '#/audiobooks/' + enc(id),
  disk: () => '#/files/disk',
  // n: which find of the networks is open (netsearch.js)
  search: (q, n) => '#/search' + qs({ q, n }),
  torrent: (hash, idx) => '#/t/' + hash + (idx != null ? '/' + idx : ''),
  read: (hash, idx) => '#/read/' + hash + '/' + idx,
  settings: () => '#/settings',
  mote: () => '#/settings/mote', // what this Mote is for (uses.js)
  plugins: () => '#/settings/plugins',
  bridge: () => '#/settings/bridge',
  network: () => '#/settings/network',
  apps: () => '#/apps',
  devices: (tab = 'libraries') => '#/devices' + (tab === 'libraries' ? '' : '/' + tab),
  bridges: () => '#/devices',
  on: id => '#/devices/' + id,
  backup: () => '#/settings/backup',
  playback: () => '#/settings/playback',
  reading: () => '#/settings/reading',
  // q: the words of a search in the tab
  plugin: (pid, tab, path = '', q = '') => '#/x/' + pid + '/' + tab + (path ? '/' + path.split('/').map(enc).join('/') : '') + (q ? '?q=' + enc(q) : '')
}
