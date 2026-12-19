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

// Every archive.org item has a torrent named after its identifier, tracked by the Archive's two
// trackers and web-seeded from its download URLs.
exports.magnet = function (doc) {
  const p = ['xt=urn:btih:' + doc.btih.toLowerCase(), 'dn=' + encodeURIComponent(text(doc.title) || doc.identifier)]
  p.push('tr=' + encodeURIComponent('http://bt1.archive.org:6969/announce'))
  p.push('tr=' + encodeURIComponent('http://bt2.archive.org:6969/announce'))
  p.push('ws=' + encodeURIComponent('https://archive.org/download/'))
  p.push('xs=' + encodeURIComponent('https://archive.org/download/' + doc.identifier + '/' + doc.identifier + '_archive.torrent'))
  return 'magnet:?' + p.join('&')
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
