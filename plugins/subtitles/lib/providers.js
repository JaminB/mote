'use strict'
// The subtitle services. Neither needs a key, an account or a login. Each provider is
//   { id, name, search(terms, lang, ctx) -> { rows, candidates }, download(row, ctx) -> text }
// with rows { key, provider, lang, name, hi, forced, maybe, url } (maybe: another language its file name gives). candidates are titles to choose between when the
// service cannot tell which one is meant: a wrong title would give subtitles for another film.
// ctx.fetch is mote.net.fetch, injected so the tests need no network.

const { normTitle } = require('./terms.js')
const { toTag, otherLang } = require('./lang.js')
const { flagsIn } = require('./rank.js')

const META = 'https://v3-cinemeta.strem.io'
const LIST = 'https://opensubtitles-v3.strem.io'
const FILES = 'https://subs5.strem.io/'
const GESTDOWN = 'https://api.gestdown.info'
const GESTDOWN_FILE = /^\/subtitles\/download\/[A-Za-z0-9-]{1,64}$/
const MAX_ROWS = 200 // per language
const MAX_CANDIDATES = 8
const MAX_FILE = 1500000 // bytes
const MAX_TEXT = 400000 // characters: what Mote takes. Far over it, Mote would stop the plugin for the message.
const SEARCH_MS = 12000
const DOWNLOAD_MS = 20000 // main.js does not wait this long inside a call

class ServiceError extends Error {}

function checkStatus (status) {
  if (status === 429 || status === 403) throw new ServiceError('is limiting requests; try again later')
  if (status < 200 || status > 299) throw new ServiceError('answered with an error (' + status + '); try again later')
}

/** as text, parsed here: an error page is not JSON, and its status says more than a parse error would. */
async function getJson (ctx, url) {
  const res = await ctx.fetch({ url, timeoutMs: SEARCH_MS })
  if (res.status === 404) return null
  checkStatus(res.status)
  try { return JSON.parse(res.body) } catch { throw new ServiceError('sent an answer that could not be read') }
}

// What files in these languages were written in before UTF-8.
const LEGACY = {
  ru: 'windows-1251', uk: 'windows-1251', bg: 'windows-1251', sr: 'windows-1251', el: 'windows-1253', tr: 'windows-1254',
  he: 'windows-1255', ar: 'windows-1256', fa: 'windows-1256', vi: 'windows-1258', th: 'windows-874',
  pl: 'windows-1250', cs: 'windows-1250', hu: 'windows-1250', ro: 'windows-1250', hr: 'windows-1250', sk: 'windows-1250', sl: 'windows-1250',
  et: 'windows-1257', zh: 'gb18030', ja: 'shift_jis', ko: 'euc-kr'
}

/** UTF-8, also with a few damaged bytes; otherwise the encoding files in that language used to have. */
function decode (bytes, lang) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes)
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes)
  const text = new TextDecoder().decode(bytes)
  const bad = (text.match(/\ufffd/g) || []).length
  const good = (text.match(/[\u0080-\ufffc]/g) || []).length
  return bad === 0 || bad * 10 <= good ? text : new TextDecoder(LEGACY[lang] || 'windows-1252').decode(bytes)
}

async function getFile (ctx, row) {
  const res = await ctx.fetch({ url: row.url, as: 'bytes', maxBytes: MAX_FILE, timeoutMs: DOWNLOAD_MS })
  checkStatus(res.status)
  if (res.truncated) throw new ServiceError('sent a file that is too large')
  const text = decode(res.body, row.lang)
  if (text.length > MAX_TEXT) throw new ServiceError('sent a file that is too large')
  return text
}

const list = v => Array.isArray(v) ? v : []
const clean = (v, max) => (typeof v === 'string' || typeof v === 'number' ? String(v) : '').replace(/\s+/g, ' ').trim().slice(0, max)

/** Keeps at most MAX_ROWS of each language, so a long list in one does not push out another. */
function rowList () {
  const rows = []
  const counts = {}
  return {
    rows,
    add (row) {
      counts[row.lang] = (counts[row.lang] || 0) + 1
      if (counts[row.lang] <= MAX_ROWS) rows.push(row)
    }
  }
}

/** Titles found -> { id } when exactly one fits by name (and year, when known), else { candidates, ambiguous }. */
function pickTitle (metas, terms) {
  const all = list(metas).filter(m => m && typeof m.id === 'string' && /^tt\d{6,10}$/.test(m.id)).map(m => {
    const y = /\d{4}/.exec(clean(m.releaseInfo, 40))
    return { id: m.id, name: clean(m.name, 150), year: y ? Number(y[0]) : null }
  })
  const same = all.filter(m => normTitle(m.name) && normTitle(m.name) === normTitle(terms.title))
  // A film's year may differ by one between sources. A show's year in a file name is often the season's.
  const fits = terms.year && terms.kind === 'movie' ? same.filter(m => m.year && Math.abs(m.year - terms.year) <= 1) : same
  const exact = terms.year ? fits.filter(m => m.year === terms.year) : []
  if (fits.length === 1) return { id: fits[0].id }
  if (exact.length === 1) return { id: exact[0].id }
  const first = new Set(same)
  return { candidates: [...same, ...all.filter(m => !first.has(m))].slice(0, MAX_CANDIDATES), ambiguous: same.length > 0 }
}

const stremio = {
  id: 'stremio',
  name: 'OpenSubtitles (Stremio)',
  async search (terms, lang, ctx) {
    const type = terms.kind === 'episode' ? 'series' : 'movie'
    let id = terms.imdb
    if (!id) {
      if (!terms.title) return { rows: [], candidates: [] }
      const found = await getJson(ctx, `${META}/catalog/${type}/top/search=${encodeURIComponent(terms.title)}.json`)
      const pick = pickTitle(found && found.metas, terms)
      if (!pick.id) return { rows: [], candidates: pick.candidates, ambiguous: pick.ambiguous }
      id = pick.id
    }
    const video = type === 'series' ? `${id}:${terms.season}:${terms.episode}` : id
    const body = await getJson(ctx, `${LIST}/subtitles/${type}/${video}.json`)
    const out = rowList()
    for (const s of list(body && body.subtitles)) {
      const tag = toTag(s && clean(s.lang, 10))
      // A file anywhere else than the one approved host is not offered.
      if (!tag || typeof s.url !== 'string' || !s.url.startsWith(FILES)) continue
      const name = clean(s.movieReleaseName || s.subtitleFileName, 200) || 'unnamed'
      const fileName = clean(s.subtitleFileName, 200)
      const flags = flagsIn(name + ' ' + fileName, tag)
      out.add({ key: 'stremio:' + clean(s.id, 40), provider: 'stremio', lang: tag, name, hi: flags.hi, forced: flags.forced, maybe: otherLang(fileName, tag), url: s.url })
    }
    return { rows: out.rows, candidates: [] }
  },
  download (row, ctx) { return getFile(ctx, row) }
}

const gestdown = {
  id: 'gestdown',
  name: 'Gestdown',
  async search (terms, lang, ctx) {
    // It knows shows by name only: no use when the user's id may be of a show with another name.
    if (terms.kind !== 'episode' || !terms.title || !terms.sure) return { rows: [], candidates: [] }
    const found = await getJson(ctx, `${GESTDOWN}/shows/search/${encodeURIComponent(terms.title)}`)
    const same = list(found && found.shows).filter(s => s && typeof s.id === 'string' && /^[\w-]{1,64}$/.test(s.id) && normTitle(clean(s.name, 200)) === normTitle(terms.title))
    if (same.length !== 1) return { rows: [], candidates: [] }
    const body = await getJson(ctx, `${GESTDOWN}/subtitles/get/${same[0].id}/${terms.season}/${terms.episode}/${encodeURIComponent(lang)}`)
    const out = rowList()
    for (const s of list(body && body.matchingSubtitles)) {
      if (!s || s.completed === false || typeof s.downloadUri !== 'string' || !GESTDOWN_FILE.test(s.downloadUri)) continue
      const name = [s.version, ...list(s.qualities).slice(0, 5)].map(x => clean(x, 80)).filter(Boolean).join(' ') || 'unnamed'
      out.add({ key: 'gestdown:' + clean(s.subtitleId, 64), provider: 'gestdown', lang, name, hi: s.hearingImpaired === true, forced: flagsIn(name).forced, maybe: '', url: GESTDOWN + s.downloadUri })
    }
    return { rows: out.rows, candidates: [] }
  },
  download (row, ctx) { return getFile(ctx, row) }
}

/**
 * Ask the first provider; ask the backup when that failed or has nothing in the wanted language, but not
 * when several titles have this name: the backup could only guess which one is meant.
 * -> { rows, candidates, errors: [text] }. Never throws for a provider's failure.
 */
async function searchAll (terms, lang, ctx, providers = [stremio, gestdown]) {
  const out = { rows: [], candidates: [], errors: [] }
  let ambiguous = false
  for (const p of providers) {
    try {
      const found = await p.search(terms, lang, ctx)
      out.rows.push(...found.rows)
      if (!out.candidates.length) out.candidates = found.candidates
      ambiguous = !!found.ambiguous
    } catch (err) { out.errors.push(explain(p, err)) }
    if (ambiguous || out.rows.some(r => r.lang === lang)) break
  }
  if (out.rows.length) out.candidates = []
  return out
}

function explain (provider, err) {
  const msg = String((err && err.message) || err).slice(0, 300)
  return err instanceof ServiceError ? `${provider.name} ${msg}.` : `${provider.name}: ${msg}`
}

const byId = id => [stremio, gestdown].find(p => p.id === id)

module.exports = { stremio, gestdown, searchAll, pickTitle, decode, explain, byId }
