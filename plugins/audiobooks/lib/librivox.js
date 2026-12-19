// LibriVox recordings (public domain) are archived on the Internet Archive in the "librivoxaudio"
// collection, each with a torrent. Pure.

const TRACKERS = ['http://bt1.archive.org:6969/announce', 'http://bt2.archive.org:6969/announce']

exports.searchUrl = function (text) {
  // every word must match (the Archive's default is any word); operators the user typed are just words
  const terms = String(text).replace(/[()":\\]/g, ' ').replace(/\b(AND|OR|NOT)\b/g, ' ').trim().split(/\s+/).slice(0, 20).join(' AND ').slice(0, 300)
  const p = new URLSearchParams()
  p.set('q', '(' + terms + ') AND collection:librivoxaudio')
  for (const f of ['identifier', 'title', 'creator', 'btih', 'item_size']) p.append('fl[]', f)
  p.set('rows', '25')
  p.append('sort[]', 'downloads desc')
  p.set('output', 'json')
  return 'https://archive.org/advancedsearch.php?' + p.toString()
}

exports.results = function (json) {
  const docs = json && json.response && Array.isArray(json.response.docs) ? json.response.docs : null
  if (!docs) throw new Error('the Internet Archive sent an answer this plugin does not understand')
  const one = v => Array.isArray(v) ? v[0] : v
  return docs.filter(d => d && /^[\w.-]+$/.test(d.identifier || '') && /^[0-9a-f]{40}$/i.test(d.btih || '')).map(d => ({
    id: d.identifier,
    title: String(one(d.title) || d.identifier).slice(0, 200),
    author: one(d.creator) ? String(one(d.creator)).slice(0, 100) : null,
    size: Number.isFinite(d.item_size) ? d.item_size : null,
    // the Archive's own trackers (kept by Mote under this plugin's `trackers` permission)
    magnet: 'magnet:?xt=urn:btih:' + d.btih.toLowerCase() + '&dn=' + encodeURIComponent(String(one(d.title) || d.identifier)) +
      TRACKERS.map(t => '&tr=' + encodeURIComponent(t)).join('')
  }))
}
