// In-memory secondary indexes over the library, and running a parsed query (query.js) against
// them. Pure. Nothing here is stored: the indexes are rebuilt at load (a few ms per thousand
// torrents, see the measurements in the PR) and kept current by put/remove on every change.
//
// One search document per media file (id "<hash>:<idx>") and one per torrent (id "<hash>"), so a
// hit can be grouped the way the catalog groups files: movies, shows/episodes, music, books, files.
import { tokens, normCodec, normSource, normRes } from './query.js'
import { refOf, natural } from './catalog.js'
import { sortItems, DEFAULT_DIR } from './shelves.js'
import { sortByHealth } from './health.js'

// How much a match in each field counts: the name on the tile first, file names last.
export const WEIGHT = { title: 4, show: 3, artist: 3, album: 3, author: 3, book: 3, series: 2, name: 1.5, file: 1 }
const TEXT = Object.keys(WEIGHT)
const EQ = ['kind', 'res', 'source', 'codec', 'is', 'has']
const NUM = ['year', 'added', 'played', 'size']
const KIND_OF_TYPE = { movie: 'movie', episode: 'show', track: 'music', chapter: 'audiobook', ebook: 'ebook' }
const KIND_OF_CLS = { movie: 'movie', series: 'show', episode: 'show', album: 'music', music: 'music', track: 'music', audiobook: 'audiobook', ebook: 'ebook' }
// kind:book is a book in either form; kind:ebook and kind:audiobook ask for one
const kindsOf = k => k === 'audiobook' || k === 'ebook' ? [k, 'book'] : k

const FILE_KEY = { added: e => e.added || 0, played: e => e.opened || 0 }
const isMedia = m => (m?.kind === 'video' || m?.kind === 'audio') && !m.sample

const TORRENT_FIELDS = new Set(['added', 'size', 'kind', 'health'])

/**
 * The search documents of one library entry. ctx: { read(h, i): what is kept of reading a file (texts.js readState), forms(h, i): the
 * forms of the book a file belongs to } are asked when a query runs, not here: both change without the entry.
 */
export function docsOf (e) {
  const out = [{
    id: e.h,
    h: e.h,
    i: null,
    text: { name: e.n || '' },
    kind: kindsOf(KIND_OF_CLS[e.cls?.kind] || 'other'),
    added: e.added || 0,
    size: e.size || undefined
  }]
  ;(e.files || []).forEach((f, i) => {
    const m = f?.m
    const text = m?.type === 'ebook'
    if (!isMedia(m) && !text) return
    const w = e.w?.[i]; const p = e.pos?.[i]
    const played = Math.max(w || 0, p?.[2] || 0)
    const chapter = m.type === 'chapter' || text // its album and artist tags are the book's: said once, as a book
    out.push({
      id: e.h + ':' + i,
      h: e.h,
      i,
      text: {
        title: text ? m.book || '' : m.type === 'episode' ? m.epTitle || '' : m.type === 'extra' ? m.extraTitle || m.title || '' : m.title || '',
        show: m.type === 'episode' ? m.show || '' : '',
        artist: chapter ? '' : [...new Set([m.artist, m.albumArtist].filter(Boolean))].join(' / '),
        album: chapter ? '' : m.album || '',
        author: chapter ? [m.author, m.narrator].filter(Boolean).join(' / ') : '',
        book: chapter ? m.book || '' : '',
        series: chapter ? m.series || '' : '',
        name: e.n || '',
        file: f.p || ''
      },
      kind: kindsOf(KIND_OF_TYPE[m.type] || 'other'),
      has: text ? 'read' : m.type === 'chapter' ? 'listen' : undefined,
      year: m.year ?? m.showYear,
      res: m.resolution ? normRes(m.resolution) : undefined,
      source: m.source ? normSource(m.source) : undefined,
      codec: [m.vcodec, m.acodec].filter(Boolean).map(normCodec),
      is: w ? 'watched' : p ? 'progress' : 'unwatched',
      added: e.added || 0,
      played: played ? played * 1000 : undefined,
      size: f.l || undefined
    })
  })
  // a torrent whose media are all one kind is that kind (a film and its sample is a film)
  const kinds = new Set(out.slice(1).map(d => [].concat(d.kind)[0]))
  if (kinds.size === 1) out[0].kind = kindsOf([...kinds][0])
  out[0].media = out.length > 1
  return out
}

/* ------------------------------------------------------------------- index */

export function createIndex () {
  const docs = new Map()
  const byEntry = new Map()
  const post = new Map() // token -> Set(doc id)
  let sorted = null // the tokens in order, for prefix lookups; rebuilt after a change
  const eq = new Map(EQ.map(f => [f, new Map()]))
  const num = new Map(NUM.map(f => [f, { vals: new Map(), arr: null }]))

  const add = (map, k, id) => { if (!map.has(k)) map.set(k, new Set()); map.get(k).add(id) }
  const drop = (map, k, id) => { const s = map.get(k); if (s) { s.delete(id); if (!s.size) map.delete(k) } }

  function addDoc (d) {
    d.toks = {}
    for (const f of TEXT) {
      const t = d.text[f] ? tokens(d.text[f]) : []
      if (t.length) d.toks[f] = t
      for (const x of t) { if (!post.has(x)) sorted = null; add(post, x, d.id) }
    }
    for (const f of EQ) for (const v of [].concat(d[f] ?? [])) add(eq.get(f), v, d.id)
    for (const f of NUM) if (typeof d[f] === 'number') { num.get(f).vals.set(d.id, d[f]); num.get(f).arr = null }
    docs.set(d.id, d)
  }
  function removeDoc (d) {
    for (const t of Object.values(d.toks)) for (const x of t) { drop(post, x, d.id); if (!post.has(x)) sorted = null }
    for (const f of EQ) for (const v of [].concat(d[f] ?? [])) drop(eq.get(f), v, d.id)
    for (const f of NUM) if (num.get(f).vals.delete(d.id)) num.get(f).arr = null
    docs.delete(d.id)
  }

  function put (e) {
    remove(e.h)
    const ds = docsOf(e)
    ds.forEach(addDoc)
    byEntry.set(e.h, ds.map(d => d.id))
  }
  function remove (h) {
    for (const id of byEntry.get(h) || []) removeDoc(docs.get(id))
    byEntry.delete(h)
  }

  // Every doc with a token starting with t.
  function prefixIds (t) {
    sorted ||= [...post.keys()].sort()
    let lo = 0; let hi = sorted.length
    while (lo < hi) { const mid = (lo + hi) >> 1; if (sorted[mid] < t) lo = mid + 1; else hi = mid }
    const out = new Set()
    for (let i = lo; i < sorted.length && sorted[i].startsWith(t); i++) for (const id of post.get(sorted[i])) out.add(id)
    return out
  }
  function rangeIds (f, min, max) {
    const n = num.get(f)
    n.arr ||= [...n.vals].sort((a, b) => a[1] - b[1])
    let lo = 0; let hi = n.arr.length
    while (lo < hi) { const mid = (lo + hi) >> 1; if (n.arr[mid][1] < min) lo = mid + 1; else hi = mid }
    const out = new Set()
    for (let i = lo; i < n.arr.length && n.arr[i][1] <= max; i++) out.add(n.arr[i][0])
    return out
  }
  const filterIds = f => f.values ? new Set(f.values.flatMap(v => [...(eq.get(f.field).get(v) || [])])) : rangeIds(f.field, f.min, f.max)
  const termIds = t => t.tokens.map(prefixIds).reduce(intersect)

  /**
   * Run a parsed query. ctx.disk(h, i) -> 'kept' | 'cached' | null, from the bridge's cache state
   * (not indexed: it changes by the second); ctx.health(h) -> 0..100 | null, the stream-health score; ctx.read(h, i) ->
   * 'watched' | 'progress' | 'unwatched' of a book to read, whose place is kept elsewhere than in the library; ctx.forms(h, i)
   * -> the forms of its book, since one that is read in one torrent may be heard in another. -> [{ id, h, i, score, why: [{ field, text }] }]
   */
  function run (q, ctx = {}) {
    let cand = null
    for (const f of q.filters) if (!f.neg && !LIVE.has(f.field)) cand = intersect(cand, filterIds(f))
    for (const t of q.terms) if (!t.neg) cand = intersect(cand, termIds(t))
    const out = []
    // a torrent with media files answers only for what it carries itself: a condition about files
    // (watched, resolution, a title...) is theirs to meet, or the torrent would stand in for files
    // the query excluded
    const fileLevel = q.filters.some(f => !TORRENT_FIELDS.has(f.field)) || q.terms.some(t => t.neg && t.field !== 'name')
    for (const id of cand || docs.keys()) {
      const d = docs.get(id)
      if (!d) continue
      if (d.i == null && d.media && fileLevel) continue
      let ok = true
      for (const f of q.filters) {
        const hit = f.field === 'disk' ? diskMatch(f, ctx.disk?.(d.h, d.i)) : f.field === 'health' ? healthMatch(f, ctx.health?.(d.h)) : filterMatch(liveDoc(d, f.field, ctx), f)
        if (hit === f.neg) { ok = false; break }
      }
      if (!ok) continue
      let score = 0; const why = []
      for (const t of q.terms) {
        const m = termMatch(d, t)
        if (t.neg ? m : !m) { ok = false; break }
        if (!m) continue
        score += m.score
        if (m.field !== (d.i == null ? 'name' : 'title') && !why.some(w => w.field === m.field)) why.push({ field: m.field, text: d.text[m.field] })
      }
      if (ok) out.push({ id, h: d.h, i: d.i, score, why })
    }
    // ids are hex plus a file number: a plain comparison is a stable order, and localeCompare
    // over tens of thousands of hits is most of a broad query's time
    return out.sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  }

  return { put, remove, run, get size () { return docs.size }, doc: id => docs.get(id) }
}

function intersect (a, b) {
  if (!a) return b
  if (!b) return a
  const [small, big] = a.size <= b.size ? [a, b] : [b, a]
  const out = new Set()
  for (const x of small) if (big.has(x)) out.add(x)
  return out
}

// Conditions whose answer may not be in the index
const LIVE = new Set(['disk', 'health', 'is', 'has'])
// A book's file as it is now: how far it was read, and the forms its book has.
function liveDoc (d, field, ctx) {
  if (field === 'is' && d.has === 'read') return { ...d, is: ctx.read?.(d.h, d.i) ?? d.is }
  if (field === 'has' && d.has && ctx.forms) return { ...d, has: ctx.forms(d.h, d.i) ?? d.has }
  return d
}

function filterMatch (d, f) {
  if (f.values) return [].concat(d[f.field] ?? []).some(v => f.values.includes(v))
  const v = d[f.field]
  return typeof v === 'number' && v >= f.min && v <= f.max
}
/** Whether a query asks for stream-health scores (`health:` or `sort:health`): the page then says how many have none. */
export const usesHealth = q => !!q && (q.sort?.by === 'health' || (q.filters || []).some(f => f.field === 'health'))

// the stream-health score is live (the page asks the bridge), so it comes with the query like the disk mark; no score never matches
const healthMatch = (f, v) => typeof v === 'number' && v >= f.min && v <= f.max
const diskMatch = (f, mark) => f.values.some(v => v === 'kept' ? mark === 'kept' : mark === 'kept' || mark === 'cached')

// The best field a term matches in: every token a word prefix (a phrase: in order, side by side).
function termMatch (d, t) {
  let best = null
  for (const f of t.field ? [t.field] : TEXT) {
    const toks = d.toks[f]
    if (!toks) continue
    const exact = t.phrase ? phraseAt(toks, t.tokens) : allPrefix(toks, t.tokens)
    if (exact == null) continue
    const score = WEIGHT[f] * (exact ? 1 : 0.75)
    if (!best || score > best.score) best = { field: f, score }
  }
  return best
}
// null: no match; true: every token matched a whole word; false: some only as a prefix
function allPrefix (toks, want) {
  let exact = true
  for (const w of want) {
    if (toks.includes(w)) continue
    if (!toks.some(x => x.startsWith(w))) return null
    exact = false
  }
  return exact
}
function phraseAt (toks, want) {
  for (let s = 0; s + want.length <= toks.length; s++) {
    let ok = true
    for (let k = 0; k < want.length && ok; k++) ok = k === want.length - 1 ? toks[s + k].startsWith(want[k]) : toks[s + k] === want[k]
    if (ok) return toks[s + want.length - 1] === want[want.length - 1]
  }
  return null
}

/* ------------------------------------------------------------------ groups */

/**
 * Hits -> the catalog's groups. cat: catalog.build(); entry(h): the library entry.
 * -> { movies, shows, music, books, files, total } where each row is { item, score, why, ... }:
 *    shows rows carry the matching `episodes`, music rows (albums) the matching `tracks`,
 *    books rows the matching `chapters`,
 *    files rows are { entry, i } (i null: the torrent itself).
 * healthOf(item | entry) -> 0..100 | null: the stream-health score `sort:health` orders by (no score last); a tie goes
 * to more seeders (seedersOf, same argument), then to relevance.
 */
export function group (cat, hits, entry, sort = null, healthOf = () => null, seedersOf = () => null) {
  const movies = new Map(); const shows = new Map(); const music = new Map(); const books = new Map(); const files = []
  const row = (map, item, hit) => {
    let r = map.get(item.id)
    if (!r) { r = { item, score: 0, why: [], episodes: [], tracks: [], chapters: [] }; map.set(item.id, r) }
    r.score = Math.max(r.score, hit.score)
    for (const w of hit.why) if (!r.why.some(x => x.field === w.field && x.text === w.text) && r.why.length < 2) r.why.push(w)
    return r
  }
  // a torrent is listed by itself only when none of its files matched: its files say more
  const withFiles = new Set(hits.filter(x => x.i != null).map(x => x.h))
  for (const hit of hits) {
    if (hit.i == null && withFiles.has(hit.h)) continue
    const e = entry(hit.h)
    if (!e) continue
    const ref = hit.i == null ? null : refOf(cat, hit.h, hit.i)
    if (!ref) { files.push({ entry: e, i: hit.i, score: hit.score, why: hit.why }); continue }
    if (ref.kind === 'movie') row(movies, ref.item, hit)
    else if (ref.kind === 'episode') { const r = row(shows, ref.show, hit); if (!r.episodes.includes(ref.item)) r.episodes.push(ref.item) } else if (ref.kind === 'album') {
      const r = row(music, ref.item, hit)
      const t = ref.item.tracks.find(t => t.ref.h === hit.h && t.ref.i === hit.i)
      if (t && !r.tracks.includes(t)) r.tracks.push(t)
    } else if (ref.kind === 'book') {
      const r = row(books, ref.item, hit)
      const v = ref.item.versions.find(v => v.chapters.some(c => c.ref.h === hit.h && c.ref.i === hit.i))
      // an unnamed piece a book was cut into is no chapter: it is found in the files view
      const c = v?.chapters.find(c => c.ref.h === hit.h && c.ref.i === hit.i && (v.listed || !/^Chapter \d+$/.test(c.title)))
      if (c && !r.chapters.includes(c)) r.chapters.push(c)
    } else if (ref.kind === 'extra') row(ref.item.kind === 'show' ? shows : movies, ref.item, { ...hit, why: [{ field: 'extra', text: e.files?.[hit.i]?.m?.extraTitle || e.files?.[hit.i]?.p || '' }] })
    else files.push({ entry: e, i: hit.i, item: ref.item, score: hit.score, why: hit.why })
  }
  const relevance = (a, b) => b.score - a.score || natural(a.item.sortTitle, b.item.sortTitle)
  const order = list => {
    if (sort?.by === 'health') return sortByHealth(list.sort(relevance), r => healthOf(r.item), sort.dir, r => seedersOf(r.item))
    if (!sort || sort.by === 'relevance') return list.sort(relevance)
    const sorted = sortItems(list.map(r => r.item), sort.by, sort.dir || DEFAULT_DIR[sort.by])
    const rowOf = new Map(list.map(r => [r.item, r]))
    return sorted.map(it => rowOf.get(it))
  }
  const fileOrder = list => {
    const fileRelevance = (a, b) => b.score - a.score || natural(a.entry.n, b.entry.n)
    if (sort?.by === 'health') return sortByHealth(list.sort(fileRelevance), r => healthOf(r.entry), sort.dir, r => seedersOf(r.entry))
    if (!sort || sort.by === 'relevance') return list.sort(fileRelevance)
    const sign = (sort.dir || DEFAULT_DIR[sort.by]) === 'desc' ? -1 : 1
    const k = FILE_KEY[sort.by]
    return list.sort((a, b) => k ? sign * (k(a.entry) - k(b.entry)) || natural(a.entry.n, b.entry.n) : sign * natural(a.entry.n, b.entry.n))
  }
  for (const r of shows.values()) r.episodes.sort((a, b) => (a.season ?? 0) - (b.season ?? 0) || (a.episode ?? 0) - (b.episode ?? 0))
  return {
    movies: order([...movies.values()]),
    shows: order([...shows.values()]),
    music: order([...music.values()]),
    books: order([...books.values()]),
    files: fileOrder(files),
    total: movies.size + shows.size + music.size + books.size + files.length
  }
}

// The one-line syntax hint under the search field: what a person can type, by example.
export const HINT = 'kind:movie  year:2010..2019  res:1080p  is:unwatched  added:<30d  -word  "a phrase"  sort:year'
const WHY_LABEL = { title: 'title', show: 'show', artist: 'artist', album: 'album', author: 'author', book: 'book', series: 'series', name: 'torrent', file: 'file', extra: 'extra' }
// Why a result matched, for when it is not obvious from what the row shows ("file: …mkv").
export function whyText (why) {
  return (why || []).map(w => {
    const text = w.field === 'file' ? String(w.text).split('/').pop() : String(w.text)
    return (WHY_LABEL[w.field] || w.field) + ': ' + text
  }).join(' · ')
}
// How many results a group shows before "n more" (a broad query should not build 20,000 rows).
export const SHOW_MAX = 60
export const cap = (list, n = SHOW_MAX) => ({ shown: list.slice(0, n), more: Math.max(0, list.length - n) })
// Which episodes or tracks to list under a show's or album's tile: only when the match picks some
// of them out (a filter every episode passes says nothing the tile does not), and at most a few.
export const ROWS_MAX = 5
export function rowsFor (r, total) {
  const list = [r.episodes, r.tracks, r.chapters].find(x => x?.length) || []
  return list.length && list.length < total ? list.slice(0, ROWS_MAX) : []
}
