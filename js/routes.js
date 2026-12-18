// Hash routes. Pure: parseRoute() turns location.hash into a view description and href.* builds
// the hashes back, so links and the router cannot drift apart.
//
// The pairing (#b=), share (#m=) and magnet (#magnet:) hashes predate the catalog and are part
// of links already handed out; their shapes must not change.

const HEX40 = /^[0-9a-f]{40}$/i
const QUERY_KEYS = ['sort', 'f', 'q']

// The top-level sections, in display order.
export const PIVOTS = [
  ['home', 'home', '#/'],
  ['movies', 'movies', '#/movies'],
  ['shows', 'shows', '#/shows'],
  ['music', 'music', '#/music'],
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
  files: 'files',
  disk: 'files',
  torrent: 'files',
  search: null // results span every pivot, so none is underlined
}
export const pivotOf = route => route?.view in PIVOT_OF ? PIVOT_OF[route.view] : 'home'

const home = () => ({ view: 'home', query: {} })

function parseQuery (qs) {
  const q = {}
  if (!qs) return q
  const p = new URLSearchParams(qs)
  for (const k of QUERY_KEYS) if (p.get(k)) q[k] = p.get(k)
  return q
}

export function parseRoute (hash = '') {
  hash = String(hash)
  if (hash.startsWith('#b=')) return { view: 'pair', value: hash.slice(3), query: {} }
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
    case 'files':
      if (n === 1) return { view: 'files', query }
      if (n === 2 && a === 'disk') return { view: 'disk', query } // what the bridge has cached and kept
      return home()
    case 't': {
      if (!a || !HEX40.test(a) || n > 3) return home()
      if (n === 3 && !/^\d+$/.test(b)) return home()
      return { view: 'torrent', hash: a.toLowerCase(), idx: n === 3 ? +b : null, query }
    }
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
  }
  return home()
}

const enc = encodeURIComponent

function qs (query) {
  const p = new URLSearchParams()
  for (const k of QUERY_KEYS) if (query?.[k] != null && query[k] !== '') p.set(k, query[k])
  const s = p.toString()
  return s ? '?' + s : ''
}

export const href = {
  home: () => '#/',
  list: (view, query) => (view === 'home' ? '#/' : '#/' + view) + qs(query),
  movie: id => '#/movies/' + enc(id),
  collection: id => '#/movies/c/' + enc(id),
  show: (id, season) => '#/shows/' + enc(id) + (season != null ? '/' + season : ''),
  artist: id => '#/music/' + enc(id),
  album: (artistId, albumId) => '#/music/' + enc(artistId) + '/' + enc(albumId),
  disk: () => '#/files/disk',
  search: q => '#/search' + qs({ q }),
  torrent: (hash, idx) => '#/t/' + hash + (idx != null ? '/' + idx : '')
}
