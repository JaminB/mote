// The Internet Archive's public search and torrent conventions (archive.org/developers). Pure.

const ROWS = 20
const FIELDS = ['identifier', 'title', 'creator', 'year', 'item_size', 'btih', 'mediatype', 'description']

// Search terms as the user typed them, kept inside a group so they cannot change the filter.
exports.searchUrl = function (text, page, extra) {
  // every word must match (the Archive's default is any word); operators the user typed are just words
  const terms = String(text).replace(/[()":\\]/g, ' ').replace(/\b(AND|OR|NOT)\b/g, ' ').trim().split(/\s+/).slice(0, 20).join(' AND ').slice(0, 300)
  const q = '(' + terms + ') AND mediatype:(movies OR audio)' + (extra ? ' AND ' + extra : '')
  const p = new URLSearchParams()
  p.set('q', q)
  for (const f of FIELDS) p.append('fl[]', f)
  p.set('rows', String(ROWS))
  p.set('page', String(page))
  p.set('output', 'json')
  return 'https://archive.org/advancedsearch.php?' + p.toString()
}

const first = v => Array.isArray(v) ? v[0] : v
const text = v => typeof first(v) === 'string' ? first(v).trim() : ''

// Every archive.org item has a torrent. Mote keeps only the info-hash and the name of a link a plugin
// hands it (and trackers from its own public list), so the Archive's trackers and web seeds are not
// sent: peers come from Mote's default trackers and, with the bridge, the DHT.
exports.magnet = function (doc) {
  return 'magnet:?xt=urn:btih:' + doc.btih.toLowerCase() + '&dn=' + encodeURIComponent(text(doc.title) || doc.identifier)
}

/** One page of results. -> { docs, more } (docs without a torrent are left out) */
exports.page = function (json, page) {
  const r = json && json.response
  if (!r || !Array.isArray(r.docs)) throw new Error('the Internet Archive sent an answer Mote does not understand')
  const docs = r.docs.filter(d => d && typeof d.identifier === 'string' && /^[\w.-]+$/.test(d.identifier) && /^[0-9a-f]{40}$/i.test(d.btih || ''))
  return { docs, more: (Number(r.numFound) || 0) > page * ROWS }
}

/** A result row; `summary` is the description as plain text. */
exports.item = function (doc, summary) {
  const year = parseInt(text(doc.year) || first(doc.year), 10)
  const creator = text(doc.creator)
  const kind = doc.mediatype === 'audio' ? 'audio' : 'video'
  return {
    title: text(doc.title) || doc.identifier,
    subtitle: [creator, summary].filter(Boolean).join(' · ').slice(0, 200) || null,
    meta: [kind],
    magnet: exports.magnet(doc),
    link: 'https://archive.org/details/' + doc.identifier,
    image: 'https://archive.org/services/img/' + doc.identifier,
    size: Number.isFinite(doc.item_size) ? doc.item_size : null,
    year: Number.isInteger(year) ? year : null
  }
}
exports.ROWS = ROWS
