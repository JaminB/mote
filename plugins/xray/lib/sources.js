'use strict'
// The sites: how each is asked, and what of its answer is believed. Everything a site returns is a stranger's
// data: shapes are checked, texts are cut, and an id goes into an address or a query only after its own check.
// No key, no login, and nothing about the user or the library beyond the one title or person asked about.

const { IMDB, QID, TVM, norm, year } = require('./match.js')

const CINEMETA = 'https://v3-cinemeta.strem.io'
const TVMAZE = 'https://api.tvmaze.com'
const SPARQL = 'https://query.wikidata.org/sparql'
const WIKIDATA = 'https://www.wikidata.org/w/api.php'
const WIKIPEDIA = 'https://en.wikipedia.org/w/api.php'
const COMMONS = 'https://commons.wikimedia.org/w/api.php'
// Who is asking, as Wikimedia's policy wants it (https://w.wiki/EuL5): Wikidata's query service refuses the bridge's own
// name with a 403. Only the bridge sends it; a browser names itself. The version is plugin.json's.
const AGENT = 'Mote-CastAndFacts/1.0.2 (https://mote.watch)'
const URL_MAX = 3900 // Mote takes an address of 4096 characters
const PAUSE = 60000
const PAUSE_MAX = 30 * 60000
const GAVE_UP = 30000
const SECOND = new Set(['failed', 'bridge', 'error']) // not after a wait of 30 s, nor for an answer that would be the same

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v)
const obj = v => isObj(v) ? v : {}
const arr = (v, max) => Array.isArray(v) ? v.slice(0, max).filter(isObj) : []
const text = (v, max) => typeof v === 'string' ? cutPlain(v.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, ' ').replace(/\s+/g, ' ').trim(), max) : ''
const cutPlain = (s, max) => s.length <= max ? s : s.slice(0, max - 1).toWellFormed() + '…'
const id = v => Number.isInteger(v) && v > 0 && v < 1e9 ? v : null
const enc = v => encodeURIComponent(String(v).toWellFormed()) // half a character (a name cut in an emoji) makes it throw
const q = o => Object.entries(o).map(([k, v]) => k + '=' + enc(v)).join('&')

/**
 * A site that did not answer. why: 'failed' (it could not be reached), 'bridge' (Mote's bridge did not pass the request
 * on), 'slow' (no answer in time), 'error' (it answered with one), 'refused' (it does not
 * want the request: 401 or 403), 'broken' (an answer of no use), 'busy' (it asked for a pause) or
 * 'limit' (Mote's own).
 */
class SourceError extends Error {
  constructor (source, why, message = why) { super(message); this.source = source; this.why = why }
}

/**
 * fetch(req) -> Mote's net.fetch answer; queue: queue.js. A site that says "too many requests" is left alone for as
 * long as it asks: Mote does not hand over Retry-After, so the wait is read from the answer's words when it names
 * one, and otherwise starts at a minute and doubles. A request that failed otherwise (a bridge that is starting
 * again, a moment without a network) is sent once more after `again` ms, before anything is said.
 */
function makeNet ({ fetch, queue, now = Date.now, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), again = 4000 }) {
  const rest = new Map() // source -> { until, ms }
  let gaveUp = -Infinity // when a second try last failed: for a while nothing waits for one, or a screen without a network would for each site
  return async function ask (source, url, o) {
    try { return await once(source, url, o) } catch (err) {
      if (!SECOND.has(err.why) || now() - gaveUp < GAVE_UP) throw err
      await sleep(again)
      try { return await once(source, url, o) } catch (err) { if (SECOND.has(err.why)) gaveUp = now(); throw err }
    }
  }
  async function once (source, url, { first = () => true, maxBytes = 2 * 1024 * 1024 } = {}) {
    if (url.length > URL_MAX) throw new SourceError(source, 'broken', 'the address is too long')
    const res = await queue.run(async () => {
      if (rest.get(source)?.until > now()) throw new SourceError(source, 'busy')
      try { return await fetch({ url, headers: { 'user-agent': AGENT }, as: 'text', maxBytes, timeoutMs: 30000 }) } catch (err) {
        if (err && err.code === 'limit') { queue.pause(PAUSE); throw new SourceError(source, 'limit') }
        const said = String((err && err.message) || err).slice(0, 200) // one of Mote's fixed sentences
        throw new SourceError(source, /^the bridge /.test(said) ? 'bridge' : /in time$/.test(said) ? 'slow' : 'failed', said)
      }
    }, first)
    const status = res && res.status
    if (status === 404) return null
    if (status === 429 || status === 503) {
      const said = /(?:retry|try again)\D{0,20}(\d{1,5})\s*s/i.exec(String(res.body || '').slice(0, 4000))
      const before = rest.get(source)
      const ms = Math.min(PAUSE_MAX, Math.max(PAUSE, said ? said[1] * 1000 : (before?.ms || PAUSE / 2) * 2))
      rest.set(source, { until: now() + ms, ms })
      throw new SourceError(source, 'busy', 'answered ' + status)
    }
    if (status === 401 || status === 403) throw new SourceError(source, 'refused', 'answered ' + status)
    if (status !== 200) throw new SourceError(source, status >= 500 ? 'error' : 'broken', 'answered ' + String(status).slice(0, 20))
    rest.delete(source)
    if (res.truncated) throw new SourceError(source, 'broken', 'the answer is too large')
    try { return JSON.parse(res.body) } catch { throw new SourceError(source, 'broken', 'the answer is not JSON') }
  }
}

/* ---- pictures: kept as a short code, so that only addresses of the two picture hosts can ever be made ---- */

const TV_IMG = /^https?:\/\/static\.tvmaze\.com\/uploads\/images\/medium_portrait\/(\d{1,6}\/\d{1,9}\.(?:jpg|jpeg|png))$/
const FILE_PATH = '([0-9a-f]\\/[0-9a-f]{2}\\/(?:[A-Za-z0-9._~!$&\'()*,;=:@-]|%[0-9A-Fa-f]{2}){1,400})'
const THUMB = new RegExp('^https:\\/\\/(?:thumb|upload)\\.wikimedia\\.org\\/wikipedia\\/commons\\/thumb\\/' + FILE_PATH + '\\/\\d+px-[^/]+$')
const WHOLE = new RegExp('^https:\\/\\/upload\\.wikimedia\\.org\\/wikipedia\\/commons\\/' + FILE_PATH + '$')
const IMG = new RegExp('^(?:T\\d{1,6}\\/\\d{1,9}\\.(?:jpg|jpeg|png)|[CSO]' + FILE_PATH + ')$')

const tvImage = v => { const m = TV_IMG.exec(typeof v === 'string' ? v : ''); return m ? 'T' + m[1] : '' }
/** One imageinfo answer -> a code: C (250 px exists), S (smaller), O (the file itself is small). */
function commonsImage (info) {
  const url = String(info.thumburl || '').split('?')[0]
  const t = THUMB.exec(url)
  const name = t && t[1].slice(5)
  // a preview named otherwise (a page of a document, a video) is left out
  if (t && [name, name + '.png'].includes(url.slice(url.lastIndexOf('/') + 1).replace(/^\d+px-/, ''))) return (info.width >= 250 ? 'C' : 'S') + t[1]
  const o = WHOLE.exec(url)
  return o ? 'O' + o[1] : ''
}
const isImage = v => typeof v === 'string' && v.length < 420 && IMG.test(v)
/** The address of a picture. big: for a portrait or a tile. */
function imageUrl (code, big = false) {
  if (!isImage(code)) return null
  const path = code.slice(1)
  if (code[0] === 'T') return 'https://static.tvmaze.com/uploads/images/medium_portrait/' + path
  if (code[0] === 'O') return 'https://upload.wikimedia.org/wikipedia/commons/' + path
  const name = path.slice(5)
  return `https://thumb.wikimedia.org/wikipedia/commons/thumb/${path}/${big && code[0] === 'C' ? 250 : 120}px-${name}${/\.svg$/i.test(name) ? '.png' : ''}`
}
/** The Commons file a code names, or '' for a TVmaze picture. */
function imageFile (code) {
  if (!isImage(code) || code[0] === 'T') return ''
  try { return decodeURIComponent(code.slice(6)).replace(/_/g, ' ') } catch { return '' }
}

/* ---- finding a title ---- */

async function searchFilms (ask, title, opts) {
  const r = await ask('Cinemeta', `${CINEMETA}/catalog/movie/top/search=${enc(title.slice(0, 120))}.json`, opts)
  return arr(obj(r).metas, 50).map(m => ({ id: String(m.imdb_id || m.id), name: text(m.name, 160), year: year(m.releaseInfo) })).filter(c => IMDB.test(c.id) && c.name)
}
async function searchShows (ask, name, opts) {
  const r = await ask('TVmaze', `${TVMAZE}/search/shows?q=${enc(name.slice(0, 120))}`, opts)
  return arr(r, 20).map(x => obj(x.show)).map(s => ({ id: 'tm' + id(s.id), name: text(s.name, 160), year: year(s.premiered), imdb: IMDB.test(obj(s.externals).imdb || '') ? s.externals.imdb : null }))
    .filter(c => TVM.test(c.id) && c.name)
}

/* ---- TVmaze ---- */

const castRow = c => {
  const p = obj(c.person)
  const as = text(obj(c.character).name, 80)
  return { tv: id(p.id), name: text(p.name, 100), as: c.self === true || norm(as) === norm(p.name) ? 'themselves' : as, voice: c.voice === true, img: tvImage(obj(p.image).medium), born: day(p.birthday) }
}
const castRows = (list, max) => arr(list, max).map(castRow).filter(c => c.tv && c.name)
const day = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : ''

async function show (ask, tm, opts) {
  if (!TVM.test(tm)) throw new SourceError('TVmaze', 'failed', 'not an id')
  const s = await ask('TVmaze', `${TVMAZE}/shows/${tm.slice(2)}?embed[]=cast&embed[]=episodes`, { ...opts, maxBytes: 6 * 1024 * 1024 })
  if (!isObj(s) || id(s.id) !== +tm.slice(2)) return null
  const e = obj(s._embedded)
  return {
    tm,
    name: text(s.name, 160),
    year: year(s.premiered),
    imdb: IMDB.test(obj(s.externals).imdb || '') ? s.externals.imdb : null,
    cast: castRows(e.cast, 200),
    episodes: arr(e.episodes, 3000).filter(x => id(x.id) && Number.isInteger(x.season) && Number.isInteger(x.number))
      .map(x => ({ id: x.id, s: x.season, n: x.number, name: text(x.name, 100), date: day(x.airdate), html: typeof x.summary === 'string' ? x.summary.slice(0, 8000) : '' }))
  }
}
async function guests (ask, episode, opts) {
  if (!id(episode)) return []
  return castRows(await ask('TVmaze', `${TVMAZE}/episodes/${episode}/guestcast`, opts), 60)
}
/** What happens in an episode, as the site's HTML; '' when it has nothing. */
async function episodeSummary (ask, episode, opts) {
  if (!id(episode)) return ''
  const r = obj(await ask('TVmaze', `${TVMAZE}/episodes/${episode}`, opts))
  return typeof r.summary === 'string' ? r.summary.slice(0, 8000) : ''
}
async function tvPerson (ask, n, opts) {
  if (!id(n)) return null
  const p = await ask('TVmaze', `${TVMAZE}/people/${n}?embed=castcredits`, opts)
  if (!isObj(p) || !text(p.name, 100)) return null
  const known = []
  for (const c of arr(obj(p._embedded).castcredits, 100)) {
    const l = obj(c._links)
    const m = /\/shows\/(\d{1,9})$/.exec(String(obj(l.show).href || ''))
    const title = text(obj(l.show).name, 160)
    if (m && title && !known.some(k => k.id === 'tm' + m[1])) known.push({ id: 'tm' + m[1], title, as: c.self === true ? 'themselves' : text(obj(l.character).name, 80), year: null, imdb: null })
  }
  return { name: text(p.name, 100), born: day(p.birthday), died: day(p.deathday), img: tvImage(obj(p.image).medium), known: known.slice(0, 20) }
}

/* ---- Wikidata ---- */

const squeeze = s => s.replace(/\s+/g, ' ').trim()
// The two UNIONs for authors and sitelinks look roundabout; as OPTIONALs in the first part they took 14 s, not 1.
const titleQuery = tt => squeeze(`SELECT ?i ?iLabel ?p ?v ?vLabel ?roleLabel ?name ?ord ?img ?ofLabel ?auLabel ?n ?art WHERE {
  ?i wdt:P345 "${tt}" .
  { VALUES ?p { p:P161 p:P725 p:P57 p:P58 p:P170 p:P86 p:P344 p:P915 p:P840 p:P144 p:P166 p:P2408 p:P179 p:P577 p:P580 p:P8600 }
    ?i ?p ?s . ?s ?ps ?v . ?prop wikibase:claim ?p ; wikibase:statementProperty ?ps .
    OPTIONAL { ?s pq:P453 ?role } OPTIONAL { ?s pq:P4633 ?name } OPTIONAL { ?s pq:P1545 ?ord } OPTIONAL { ?s pq:P1686 ?of }
    OPTIONAL { ?v wdt:P18 ?img } }
  UNION { ?i wdt:P144 ?v . ?v wdt:P50 ?au }
  UNION { ?i wdt:P161|wdt:P725|wdt:P166 ?v . ?v wikibase:sitelinks ?n }
  UNION { ?a schema:about ?i ; schema:isPartOf <https://en.wikipedia.org/> ; schema:name ?art }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en,mul" }
} LIMIT 1200`)
const personQuery = p => squeeze(`SELECT ?w ?wLabel ?k ?y ?imdb ?n ?roleLabel ?me ?b ?dd ?art WHERE {
  { VALUES (?p ?ps ?k) { (p:P161 ps:P161 "cast") (p:P725 ps:P725 "voice") (p:P57 ps:P57 "director") (p:P58 ps:P58 "writer") (p:P170 ps:P170 "creator") (p:P86 ps:P86 "music") (p:P344 ps:P344 "photography") }
    ?w ?p ?s . ?s ?ps wd:${p} . OPTIONAL { ?s pq:P453 ?role }
    ?w wikibase:sitelinks ?n .
    OPTIONAL { ?w wdt:P577 ?d } OPTIONAL { ?w wdt:P580 ?d2 } BIND(YEAR(COALESCE(?d, ?d2)) AS ?y)
    OPTIONAL { ?w wdt:P345 ?imdb } }
  UNION { wd:${p} rdfs:label ?me . FILTER(LANG(?me) IN ("en", "mul")) OPTIONAL { wd:${p} wdt:P569 ?b } OPTIONAL { wd:${p} wdt:P570 ?dd }
    OPTIONAL { ?a schema:about wd:${p} ; schema:isPartOf <https://en.wikipedia.org/> ; schema:name ?art } }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en,mul" }
} ORDER BY DESC(?n) LIMIT 600`)

const val = (row, k) => { const c = obj(row[k]); return typeof c.value === 'string' ? c.value : '' }
const entity = v => { const m = /\/entity\/(Q\d{1,12})$/.exec(v); return m ? m[1] : null }
/** A label, or '' when it is only the item's number (nobody named it in English). */
const label = (row, k, max = 120) => { const v = text(val(row, k), max); return /^Q\d+$/.test(v) || /^https?:/.test(v) ? '' : v }
function commonsFile (v) {
  const m = /^https?:\/\/commons\.wikimedia\.org\/wiki\/Special:FilePath\/([^?#]{1,600})$/.exec(v)
  if (!m) return ''
  try { const f = decodeURIComponent(m[1]).replace(/_/g, ' '); return f.length <= 240 && !/[|#<>[\]{}\p{Cc}]/u.test(f) ? f : '' } catch { return '' }
}
const CREW = { P57: 'director', P58: 'writer', P170: 'creator', P86: 'music', P344: 'photography' }

const rowsOf = (r, source) => {
  const b = obj(obj(r).results).bindings
  if (!Array.isArray(b)) throw new SourceError(source, 'broken', 'not the answer expected')
  return arr(b, 1200)
}

/** -> { q, name, year, tm, wp, people: [{ q, name, as: [], voice, file, ord, n, cast, jobs: [] }], facts } or null when Wikidata has no such title */
async function title (ask, tt, opts) {
  if (!IMDB.test(tt || '')) throw new SourceError('Wikidata', 'failed', 'not an id')
  const all = rowsOf(await ask('Wikidata', `${SPARQL}?format=json&query=${enc(titleQuery(tt))}`, { ...opts, maxBytes: 4 * 1024 * 1024 }), 'Wikidata')
  const item = all.map(r => entity(val(r, 'i'))).find(Boolean)
  if (!item) return null
  const rows = all.filter(r => entity(val(r, 'i')) === item) // an id given to two items: the first
  const out = { q: item, name: '', year: null, tm: null, wp: '', people: [], facts: { based: [], set: [], period: [], filmed: [], awards: [], series: [] } }
  const people = new Map()
  const links = new Map()
  const authors = new Map()
  const add = (list, v) => { if (v && !list.includes(v)) list.push(v) }
  const awards = []
  for (const r of rows) {
    out.name ||= label(r, 'iLabel', 160)
    out.wp ||= text(val(r, 'art'), 240)
    const p = (/\/prop\/(P\d+)$/.exec(val(r, 'p')) || [])[1]
    const v = val(r, 'v')
    const name = label(r, 'vLabel')
    if (!p) {
      if (r.n) links.set(entity(v), +val(r, 'n') || 0)
      if (label(r, 'auLabel')) authors.set(entity(v), label(r, 'auLabel'))
      continue
    }
    if (p === 'P577' || p === 'P580') { const y = year(v); if (y && (!out.year || y < out.year)) out.year = y } else if (p === 'P8600') { if (/^\d{1,9}$/.test(v)) out.tm = 'tm' + v } else if (!name) continue
    else if (p === 'P161' || p === 'P725' || CREW[p]) {
      const who = entity(v)
      if (!who) continue
      const x = people.get(who) || people.set(who, { q: who, name, as: [], voice: false, file: '', ord: null, n: 0, cast: false, jobs: [] }).get(who)
      x.file ||= commonsFile(val(r, 'img'))
      if (CREW[p]) { add(x.jobs, CREW[p]); continue }
      x.cast = true
      if (p === 'P725') x.voice = true
      const ord = parseInt(val(r, 'ord'), 10)
      if (ord >= 0 && (x.ord == null || ord < x.ord)) x.ord = ord
      const as = label(r, 'roleLabel', 80) || text(val(r, 'name'), 80)
      if (as && x.as.length < 3) add(x.as, norm(as) === norm(name) ? 'themselves' : as)
    } else if (p === 'P166') { const of = label(r, 'ofLabel'); if (!awards.some(a => a.name === name && a.of === of)) awards.push({ q: entity(v), name, of }) } else if (p === 'P144') { if (!out.facts.based.some(b => b.name === name)) out.facts.based.push({ q: entity(v), name }) } else add(out.facts[{ P840: 'set', P2408: 'period', P915: 'filmed', P179: 'series' }[p]], name)
  }
  for (const [who, x] of people) x.n = links.get(who) || 0
  out.people = [...people.values()]
  out.facts.based = out.facts.based.map(b => authors.get(b.q) ? `${b.name} by ${authors.get(b.q)}` : b.name)
  // the best known first: the query's order means nothing
  out.facts.awards = awards.sort((a, b) => (links.get(b.q) || 0) - (links.get(a.q) || 0)).map(a => a.of && norm(a.of) !== norm(out.name) ? `${a.name} (for ${a.of})` : a.name).filter((a, n, l) => l.indexOf(a) === n)
  return out
}

// The one name that goes into a query: letters, digits and marks that mean nothing inside a quoted text there.
const PLAIN = /^[\p{L}\p{M}\p{N} '’&:,.!?()/+-]{1,120}$/u
const nameQuery = name => squeeze(`SELECT ?i ?tt ?d WHERE { VALUES ?name { "${name}"@en "${name}"@mul }
  ?i rdfs:label ?name ; wdt:P345 ?tt ; wdt:P577 ?d . FILTER(STRSTARTS(?tt, "tt")) } LIMIT 60`)
/** Films of exactly this name, for one Cinemeta's search does not find (Sintel is one). -> [{ id, name, year }] */
async function namedFilms (ask, name, opts) {
  if (!PLAIN.test(name)) return []
  const out = new Map()
  for (const r of rowsOf(await ask('Wikidata', `${SPARQL}?format=json&query=${enc(nameQuery(name))}`, opts), 'Wikidata')) {
    const tt = val(r, 'tt')
    const y = year(val(r, 'd'))
    if (IMDB.test(tt) && y && !(out.get(tt)?.year <= y)) out.set(tt, { id: tt, name, year: y })
  }
  return [...out.values()]
}

/** -> { name, born, died, wp, known: [{ id, title, as, year, imdb }], jobs: [most often first] } or null */
async function person (ask, pid, opts) {
  if (!QID.test(pid || '')) throw new SourceError('Wikidata', 'failed', 'not an id')
  const rows = rowsOf(await ask('Wikidata', `${SPARQL}?format=json&query=${enc(personQuery(pid))}`, { ...opts, maxBytes: 4 * 1024 * 1024 }), 'Wikidata')
  const out = { name: '', born: '', died: '', wp: '', known: [], jobs: [] }
  const works = new Map()
  const jobs = new Map()
  for (const r of rows) {
    out.name ||= text(val(r, 'me'), 100)
    out.born ||= day(val(r, 'b'))
    out.died ||= day(val(r, 'dd'))
    out.wp ||= text(val(r, 'art'), 240)
    const w = entity(val(r, 'w'))
    const name = label(r, 'wLabel', 160)
    if (!w || !name) continue
    const imdb = val(r, 'imdb')
    const x = works.get(w) || works.set(w, { id: w, title: name, as: '', job: '', year: null, imdb: IMDB.test(imdb) ? imdb : null, n: +val(r, 'n') || 0 }).get(w)
    const y = year(val(r, 'y'))
    if (y && (!x.year || y < x.year)) x.year = y
    const k = val(r, 'k')
    const job = k === 'cast' || k === 'voice' ? 'actor' : Object.values(CREW).includes(k) ? k : ''
    if (job) { const s = jobs.get(job) || jobs.set(job, new Set()).get(job); s.add(w) }
    if (job === 'actor') x.as ||= label(r, 'roleLabel', 80)
    else x.job ||= job
  }
  out.known = [...works.values()].sort((a, b) => b.n - a.n).slice(0, 25).map(({ id, title, as, job, year: y, imdb }) => ({ id, title, as: norm(as) === norm(out.name) ? 'themselves' : as, job, year: y, imdb }))
  out.jobs = [...jobs].sort((a, b) => b[1].size - a[1].size).map(([j]) => j)
  return rows.length ? out : null
}

/** People of exactly this name who have an IMDb id. -> [Wikidata id] */
async function findPeople (ask, name, opts) {
  const plain = text(name, 80).replace(/["\\]/g, ' ')
  const r = obj(await ask('Wikidata', `${WIKIDATA}?${q({ action: 'query', list: 'search', srsearch: `"${plain}" haswbstatement:P31=Q5 haswbstatement:P345`, srlimit: 5, format: 'json', origin: '*' })}`, opts))
  return arr(obj(r.query).search, 5).map(x => String(x.title)).filter(x => QID.test(x))
}

/* ---- Wikipedia and Commons ---- */

const page = r => arr(obj(obj(r).query).pages, 1)[0] || {}
const extract = r => { const p = page(r); return typeof p.extract === 'string' ? p.extract : '' }
const wiki = o => `${WIKIPEDIA}?${q({ action: 'query', ...o, explaintext: 1, redirects: 1, format: 'json', formatversion: 2, origin: '*' })}`

async function article (ask, name, opts) {
  return extract(await ask('Wikipedia', wiki({ prop: 'extracts', exsectionformat: 'wiki', titles: name.replace(/\|/g, ' ') }), { ...opts, maxBytes: 4 * 1024 * 1024 }))
}
/** -> { lead: the first section's text, img } */
async function intro (ask, name, opts) {
  const r = await ask('Wikipedia', wiki({ prop: 'extracts|pageimages', exintro: 1, piprop: 'thumbnail', pithumbsize: 250, titles: name.replace(/\|/g, ' ') }), opts)
  const t = obj(page(r).thumbnail)
  return { lead: extract(r).slice(0, 5000), img: commonsImage({ thumburl: t.source, width: t.width }) }
}

const fileKey = f => f.replace(/^File:/i, '').replace(/_/g, ' ').trim()
const upper = s => s.charAt(0).toUpperCase() + s.slice(1)
const imageinfo = (files, more) => `${COMMONS}?${q({ action: 'query', titles: files.map(f => 'File:' + f).join('|'), prop: 'imageinfo', ...more, iiurlwidth: 120, format: 'json', formatversion: 2, origin: '*' })}`
/** As many files as one address and one request hold. */
function batches (files, more) {
  const out = []
  for (const f of files) {
    const last = out[out.length - 1]
    if (last && last.length < 50 && imageinfo([...last, f], more).length <= URL_MAX) last.push(f)
    else if (imageinfo([f], more).length <= URL_MAX) out.push([f])
  }
  return out
}
const pagesOf = r => arr(obj(obj(r).query).pages, 50).map(p => [fileKey(text(p.title, 260)), arr(p.imageinfo, 1)[0]]).filter(([, i]) => i)
/** -> Map(file name -> picture code). At most two requests; a file that is not there is left out. */
async function images (ask, files, opts) {
  const more = { iiprop: 'url|size' }
  const out = new Map()
  for (const list of batches([...new Set(files)], more).slice(0, 2)) {
    for (const [f, info] of pagesOf(await ask('Wikimedia Commons', imageinfo(list, more), opts))) {
      const code = commonsImage(info)
      if (isImage(code)) for (const x of list) if (upper(x) === f) out.set(x, code)
    }
  }
  return out
}
/** -> [{ file, author: HTML, license }] */
async function credits (ask, files, opts) {
  const more = { iiprop: 'url|extmetadata', iiextmetadatafilter: 'Artist|LicenseShortName' }
  const out = []
  for (const list of batches([...new Set(files)], more).slice(0, 3)) {
    for (const [file, info] of pagesOf(await ask('Wikimedia Commons', imageinfo(list, more), opts))) {
      const m = obj(info.extmetadata)
      const html = obj(m.Artist).value
      out.push({ file, author: typeof html === 'string' ? html.slice(0, 4000) : '', license: text(obj(m.LicenseShortName).value, 60) })
    }
  }
  return out
}

module.exports = { makeNet, SourceError, searchFilms, namedFilms, searchShows, show, guests, episodeSummary, tvPerson, title, person, findPeople, article, intro, images, credits, imageUrl, imageFile, isImage, text, titleQuery, personQuery }
