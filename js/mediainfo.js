// What a film, a show or an album is: its summary, genre, year and a picture, looked up at Apple's search
// (itunes.apple.com, the host audiobook summaries already use). Only a title, and an album's artist, are
// ever sent, without cookies or a referrer, one item at a time, and the user can turn it off. Pictures come
// from Apple's image host (isN-ssl.mzstatic.com), only for an item without a picture of its own, at an
// address checked here. What comes back is a stranger's text: every field is checked and capped, and the
// page draws it as text. A wrong poster is worse than none, so a match needs the whole title and, when the
// item has one, the year (an album also its artist); an item without a year matches only when the answer
// holds nothing else of that name.
//
// Records are kept in this browser (IndexedDB store "info", idb.js) under "<kind>:<catalog id>":
//   { v: 1, at, k, title?, year?, genre?, summary?, art?, th?, from: 'apple' }
//   k: what was asked (askKey); a record for another question is not this item's
//   art: the picture's checked address; th: the picture itself, small
//   part: 1: the picture did not arrive, so it alone is asked again after RETRY_PART
//   { v: 1, at, k, miss: 1 }   nobody knew it: asked again after RETRY_MISS
import { slug } from './naming.js'
import { titleKey, titleFit, titleParts, cleanSummary, text, RETRY_MISS, RETRY_PART } from './bookinfo.js'
import { UNKNOWN_SHOW, UNKNOWN_ARTIST, VARIOUS } from './catalog.js'

export { RETRY_MISS, RETRY_PART }
export const STORE = 'info'
export const KINDS = ['movie', 'show', 'album']
export const MEDIA_LIMITS = {
  answer: 2 << 20, // most bytes read of one answer
  text: 200,
  genre: 60,
  key: 400,
  art: 120000, // characters of a picture's small data: URL
  perVisit: 200, // items looked up in one visit
  failures: 3, // in a row: the network or the site is down, leave it for this visit
  gapMs: 3500, // Apple allows about 20 requests a minute
  busyMs: 60000, // after a "too many requests"
  timeoutMs: 20000
}
const PRUNE_AFTER = 7 * 86400e3
export const MEDIA_TEXT = {
  on: 'Summaries, genres and missing pictures of films, shows and albums come from Apple, which is sent each one\'s title (and an album\'s artist).',
  off: 'Films, shows and albums are not looked up.'
}

const yearOf = v => { const m = /^(\d{4})-\d\d-\d\d/.exec(typeof v === 'string' ? v : ''); const y = m && +m[1]; return y >= 1870 && y <= 2999 ? y : undefined }
const okYear = v => Number.isInteger(v) && v >= 1870 && v <= 2999
const results = json => (Array.isArray(json?.results) ? json.results : []).filter(r => r && typeof r === 'object')
/** An artist as two spellings share it: "The Beatles" = "Beatles", "Simon & Garfunkel" = "Simon and Garfunkel". */
export const artistKey = s => slug(s).replace(/^the-(?=.)/, '')

/** The question an item asks; a stored record answers only the same question. */
export function askKey (kind, item) {
  const y = okYear(item?.year) ? item.year : ''
  // the subtitle too: the answer is picked by the whole title (titleFit), so "X: Return" is not "X: First Journey"
  const tp = titleParts(item?.title)
  const t = tp.sub ? tp.main + ':' + tp.sub : titleKey(item?.title)
  const k = kind === 'album' ? [kind, artistKey(item?.artist), t, y] : [kind, t, y]
  return k.join('|').slice(0, MEDIA_LIMITS.key)
}

/** Does this catalog item need looking up? Not without a name to ask, nor when it has all it could get. */
export function wantsMedia (kind, item) {
  if (!item || !titleKey(item.title)) return false
  const bare = !item.th || item.th === item.info?.th
  if (kind === 'movie') return bare || !item.about?.summary
  if (kind === 'show') return item.title !== UNKNOWN_SHOW
  if (kind === 'album') return !!artistKey(item.artist) && item.artist !== UNKNOWN_ARTIST && (item.artist !== VARIOUS || okYear(item.year)) && (bare || !item.year || !item.genre)
  return false
}

const query = o => Object.entries(o).map(([k, v]) => k + '=' + encodeURIComponent(v)).join('&')
const askTitle = t => String(t ?? '').replace(/\s*[([][^()[\]]*[)\]]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 150)
/** The one request for an item: its title, and for an album its artist. Never its year, files or anything else. */
export function searchUrl (kind, { title, artist }) {
  const base = 'https://itunes.apple.com/search?'
  if (kind === 'movie') return base + query({ term: askTitle(title), media: 'movie', entity: 'movie', limit: 25 })
  if (kind === 'show') return base + query({ term: askTitle(title), media: 'tvShow', entity: 'tvSeason', limit: 50 })
  return base + query({ term: [String(artist ?? '').slice(0, 100), askTitle(title)].filter(Boolean).join(' '), media: 'music', entity: 'album', limit: 25 })
}

// Apple's picture of an item, at its own image host only, asked at a size worth a tile.
const ART = /^https:\/\/is[1-5]-ssl\.mzstatic\.com\/image\/thumb\/[A-Za-z0-9._\-/]{1,400}\/\d{2,4}x\d{2,4}bb\.(?:jpg|png|webp)$/
export function artUrl (u) {
  if (typeof u !== 'string' || !ART.test(u) || /\/\.\.?\//.test(u)) return undefined
  return u.replace(/\/\d{2,4}x\d{2,4}bb\.\w+$/, '/600x600bb.jpg')
}

const hit = (r, name) => {
  const out = { title: text(name, MEDIA_LIMITS.text) }
  const y = yearOf(r.releaseDate); if (y) out.year = y
  const g = text(r.primaryGenreName, MEDIA_LIMITS.genre); if (g) out.genre = g
  const s = cleanSummary(r.longDescription || r.description); if (s) out.summary = s
  const a = artUrl(r.artworkUrl100); if (a) out.art = a
  return out
}
// Of answers that agree on the title: those of the item's year (a year either way: release dates differ by
// country), the exact year first. Without a year, all of them.
function byYear (list, year, yr) {
  if (!okYear(year)) return list
  const near = list.filter(x => yr(x) && Math.abs(yr(x) - year) <= 1)
  const exact = near.filter(x => yr(x) === year)
  return exact.length ? exact : near
}

/** The film in Apple's answer, or null. */
export function pickMovie (json, { title, year }) {
  const films = results(json).filter(r => r.wrapperType === 'track' && r.kind === 'feature-movie' && typeof r.trackName === 'string')
  const named = films.filter(r => titleFit(title, r.trackName) === 3)
  const c = byYear(named, year, r => yearOf(r.releaseDate))
  if (!c.length) return null
  if (!okYear(year)) {
    // no year to tell two films of one name apart: only the one film of that name, with no near namesake
    if (new Set(c.map(r => r.trackId)).size !== 1 || films.some(r => !named.includes(r) && titleFit(title, r.trackName))) return null
  } else if (!c.every(r => yearOf(r.releaseDate) === year) && new Set(named.map(r => r.trackId)).size !== 1) return null // a year off only when there is one film of that name
  return hit(c[0], c[0].trackName)
}

const SEASON = /,\s*(?:Season|Series)\s+(\d{1,3})\b.*$/i
/** The show in Apple's answer (its seasons), or null. Its first listed season speaks for it. */
export function pickShow (json, { title, year }) {
  const all = results(json).filter(r => r.wrapperType === 'collection' && r.collectionType === 'TV Season' && Number.isSafeInteger(r.artistId) && typeof r.artistName === 'string')
  const fit = r => Math.max(titleFit(title, r.artistName), titleFit(title, String(r.collectionName ?? '').replace(SEASON, '')))
  const seasons = all.filter(r => fit(r) === 3)
  // no year to tell them apart: a near namesake ("Name: Another Journey") makes a bare name doubtful, as for films
  if (!okYear(year) && all.some(r => fit(r) && fit(r) !== 3)) return null
  const shows = new Map()
  for (const r of seasons) {
    if (!shows.has(r.artistId)) shows.set(r.artistId, [])
    shows.get(r.artistId).push({ r, n: +(SEASON.exec(r.collectionName ?? '')?.[1] ?? Infinity), y: yearOf(r.releaseDate) })
  }
  const list = [...shows.values()].map(ss => ({ ss: ss.sort((a, b) => a.n - b.n || (a.y || 9999) - (b.y || 9999)), first: Math.min(...ss.map(s => s.y || Infinity)) }))
  // two shows of one name (an original and its remake) are told apart only by the year it began
  const c = byYear(list, year, s => Number.isFinite(s.first) ? s.first : undefined)
  if (c.length !== 1) return null
  const s = c[0].ss[0]
  const out = hit(s.r, s.r.artistName)
  if (Number.isFinite(c[0].first)) out.year = c[0].first
  return out
}

const SINGLE = /\s+-\s+(?:Single|EP)$/i
// Words Apple adds in brackets for another edition of the same recording. Anything else (Live, Remix, Acoustic,
// Instrumental, a guest) is another recording, never this album.
const EDITION_WORDS = new Set(['deluxe', 'remaster', 'remastered', 'expanded', 'anniversary', 'edition', 'version', 'special', 'super', 'bonus', 'track', 'tracks', 'legacy', 'collector', 'collectors', 's'])
const editionWord = w => EDITION_WORDS.has(w) || /^\d{1,4}(?:st|nd|rd|th)?$/.test(w)
const bracketed = /\s*[([]([^()[\]]*)[)\]]/g
/** "Name (Deluxe Edition)", "Name [2011 Remaster]": the title with edition words in brackets and nothing else. */
export function sameRecording (found, title) {
  if (slug(found) === slug(title)) return 'plain'
  const bare = found.replace(bracketed, (m, inner) => slug(inner).split('-').every(editionWord) ? '' : m)
  return slug(bare) === slug(title) ? 'edition' : null
}
/** The album in Apple's answer, or null: the same title by the same artist. tracks: how many the item has. */
export function pickAlbum (json, { title, artist, year, tracks }) {
  const who = artistKey(artist)
  if (!who || (artist === VARIOUS && !okYear(year))) return null
  // a single or an EP is never a whole album's match; for a short item, only when no album matches
  const short = Number.isInteger(tracks) && tracks > 0 && tracks <= 6
  const name = r => String(r.collectionName ?? '').replace(SINGLE, '')
  const named = results(json).filter(r => r.wrapperType === 'collection' && r.collectionType === 'Album' && typeof r.collectionName === 'string' &&
    artistKey(r.artistName) === who && titleFit(title, name(r)) === 3 && sameRecording(name(r), title))
  const full = named.filter(r => !SINGLE.test(r.collectionName))
  let c = byYear(full.length || !short ? full : named, year, r => yearOf(r.releaseDate))
  // "Name (Remastered)" and "Name (Deluxe)" are other editions: the plain name first, the others only by year
  const plain = c.filter(r => sameRecording(name(r), title) === 'plain')
  if (plain.length) c = plain
  else if (!okYear(year)) return null
  if (!c.length || (!okYear(year) && new Set(c.map(r => r.collectionId)).size > 1)) return null
  return hit(c[0], name(c[0]))
}
const PICK = { movie: pickMovie, show: pickShow, album: pickAlbum }

/**
 * What a detail page adds from a record: a line of what the files did not say (year, genre), the summary
 * when no source gave one, and whether to credit Apple. null when nothing was looked up.
 */
export function aboutItem (kind, item) {
  const i = item?.info
  if (!i) return null
  const genre = kind === 'movie' ? !item.about?.genres?.length && i.genre : kind === 'album' ? !item.genre && i.genre : undefined
  const line = [!okYear(item.year) && i.year, genre].filter(Boolean).join(' · ')
  const summary = (!item.about?.summary && i.summary) || ''
  return { line, summary, credit: !!(line || summary || (i.th && item.th === i.th)) }
}

/** The pictures in a catalog that came from a lookup (and so are drawn whole, not cropped). */
/**
 * What to ask about: the catalog's movies, shows and albums by kind, keeping only items with a file the
 * library holds (has(hash)). Another bridge's list merged into the views (sources.js) is a neighbour's,
 * and its titles must never reach a third party, even if a merged catalog is passed here by mistake.
 */
export function lookupLists (cat, has) {
  const ours = item => (item?.refs || []).some(r => has(r.h))
  return { movie: (cat?.movies || []).filter(ours), show: (cat?.shows || []).filter(ours), album: (cat?.albums || []).filter(ours) }
}

export function lookedPictures (cat) {
  const out = new Set()
  for (const item of [...(cat?.movies || []), ...(cat?.shows || []), ...(cat?.albums || [])]) if (item.info?.th && item.th === item.info.th) out.add(item.th)
  return out
}

/** A stored record, checked again on the way out; null for anything else. */
export function recordOf (r) {
  if (!r || typeof r !== 'object' || r.v !== 1 || !Number.isFinite(r.at) || typeof r.k !== 'string' || !r.k || r.k.length > MEDIA_LIMITS.key) return null
  if (r.miss) return { v: 1, at: r.at, k: r.k, miss: 1 }
  const out = { v: 1, at: r.at, k: r.k }
  if (r.part) out.part = 1
  const t = text(r.title, MEDIA_LIMITS.text); if (t) out.title = t
  if (okYear(r.year)) out.year = r.year
  const g = text(r.genre, MEDIA_LIMITS.genre); if (g) out.genre = g
  if (typeof r.summary === 'string' && r.summary) out.summary = r.summary.slice(0, 2000)
  const a = artUrl(r.art); if (a) out.art = a
  if (typeof r.th === 'string' && r.th.length <= MEDIA_LIMITS.art && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(r.th)) out.th = r.th
  if (r.from !== 'apple') return null
  out.from = 'apple'
  return out
}

/**
 * The lookups. get(url) -> { status, json }: one request (bookinfo.js httpGet). store: { get, put, del, keys }
 * over the "info" store, or null for this visit only. art(url) -> a small JPEG data: URL or null, asked only
 * for an item without a picture of its own. enabled(): the user's setting. onChange(kind, id): a record
 * arrived. sleep(ms) and now() are the clock.
 */
export function createMediaInfo ({ get, art = async () => null, store = null, enabled = () => true, onChange = () => {}, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), now = Date.now, limits = MEDIA_LIMITS } = {}) {
  const records = new Map() // "<kind>:<id>" -> record
  const pending = new Map() // "<kind>:<id>" -> { kind, id, k, q, bare }
  const tried = new Set() // "<kind>:<id>|<k>": asked this visit
  let running = null; let failures = 0; let done = 0

  const fresh = (key, k) => { const r = records.get(key); return !!r && r.k === k && !(now() - r.at > (r.part ? RETRY_PART : r.miss ? RETRY_MISS : Infinity)) }
  // Asked again before every request: turning it off counts from that moment, not from the next item.
  const allowed = () => { if (!enabled()) throw Object.assign(new Error('turned off'), { off: true }) }
  async function ask (url) {
    allowed()
    const r = await get(url)
    if (r.status === 429 || r.status === 403 || r.status === 503) throw Object.assign(new Error('busy'), { busy: true })
    if (r.status === 404) return null
    if (r.status !== 200) throw new Error('answered ' + r.status)
    return r.json
  }

  async function picture (rec, p) {
    if (!rec.art || !p.bare) return rec
    allowed()
    // no picture (the request failed, or what came back could not be drawn): only the picture is asked again
    const th = await art(rec.art).catch(() => null)
    if (th) rec.th = th; else rec.part = 1
    return rec
  }
  // was: what is known already. Only its picture failed: ask for that alone. Nobody knows it now: what was
  // found before for the same question stays (a site's bad day must not wipe a good record).
  async function lookup (p, was) {
    const known = was && !was.miss && was.k === p.k ? was : null
    if (known?.part && known.art) {
      const rec = { ...known, at: now() }
      delete rec.part; delete rec.th
      return picture(rec, p)
    }
    const found = PICK[p.kind](await ask(searchUrl(p.kind, p.q)), p.q)
    const at = now()
    if (!found) return known ? { ...known, at } : { v: 1, at, k: p.k, miss: 1 }
    return picture({ v: 1, at, k: p.k, ...found, from: 'apple' }, p)
  }

  async function run () {
    while (pending.size && enabled() && failures < limits.failures && done < limits.perVisit) {
      const [key, p] = pending.entries().next().value
      pending.delete(key)
      if (fresh(key, p.k)) continue
      done++
      try {
        const was = records.get(key)
        const rec = recordOf(await lookup(p, was))
        if (p.bare && !rec.th && was?.th && was.k === rec.k) rec.th = was.th // the picture's host is down today
        failures = 0
        tried.add(key + '|' + p.k)
        records.set(key, rec)
        try { await store?.put(key, rec) } catch { /* storage full: known for this visit */ }
        if (!rec.miss) onChange(p.kind, p.id)
      } catch (err) {
        if (err.off) { done--; pending.set(key, p); break }
        failures++
        if (err.busy) { done--; pending.set(key, p); await sleep(limits.busyMs) } else tried.add(key + '|' + p.k) // next visit
      }
      if (pending.size) await sleep(limits.gapMs)
    }
  }
  const pump = () => { running ||= run().finally(() => { running = null }); return running }

  return {
    /** Read what is stored. Records that are not ours are ignored. */
    async load () {
      try {
        for (const key of await store?.keys() || []) {
          if (typeof key !== 'string' || !KINDS.includes(key.slice(0, key.indexOf(':')))) continue
          const r = recordOf(await store.get(key)); if (r) records.set(key, r)
        }
      } catch { /* none, then */ }
    },
    /** What is known about this catalog item, or null; a record of another question is not its own. */
    get (kind, item) {
      const r = item && records.get(kind + ':' + item.id)
      return r && !r.miss && r.k === askKey(kind, item) ? r : null
    },
    /** Look up these catalog items of one kind, those not known yet. -> resolves when the queue is empty. */
    want (kind, items) {
      if (!PICK[kind]) return pump()
      for (const it of items || []) {
        const key = kind + ':' + it.id
        const k = askKey(kind, it)
        if (tried.has(key + '|' + k) || pending.has(key) || fresh(key, k) || !wantsMedia(kind, it)) continue
        // a picture that came from here is not the item's own: a record made again needs it again
        pending.set(key, { kind, id: it.id, k, q: { title: it.title, artist: it.artist, year: it.year, tracks: it.tracks?.length }, bare: !it.th || it.th === it.info?.th })
      }
      return pump()
    },
    /** This one is on screen: it goes first. */
    first (kind, id) {
      const key = kind + ':' + id
      const p = pending.get(key); if (!p) return false
      const rest = [...pending]; pending.clear(); pending.set(key, p); for (const [k, v] of rest) pending.set(k, v)
      return true
    },
    /** Forget records of items that left the library a while ago. keys: Set of "<kind>:<id>". */
    async prune (keys) {
      for (const [key, r] of [...records]) if (!keys.has(key) && now() - r.at > PRUNE_AFTER) { records.delete(key); try { await store?.del(key) } catch { /* next time */ } }
    },
    stop () { pending.clear() },
    /** Back online: carry on with what was left, the failures of the way down forgotten. */
    resume () { failures = 0; return pump() },
    get size () { return pending.size }
  }
}
