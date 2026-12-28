'use strict'
// Which title a file belongs to, and which answer of a lookup site is that title. Pure.
// Mote says what it knows of a file (a film's title and year, a show's name); a site is asked by that name and
// its answers count only when the name is the same. Between two of one name nothing is chosen: the user is asked.

// Accents are left out of Latin, Greek and Cyrillic; elsewhere a mark is part of the letter (カ and ガ, का and की).
const fold = s => String(s ?? '').normalize('NFKD').replace(/([\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}])\p{M}+/gu, '$1').normalize('NFC').toLowerCase()
/** A name as compared: no accents, case, punctuation or apostrophes. */
const norm = s => fold(s).replace(/&/g, ' and ').replace(/['’‘`]/g, '').replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim()
/** As norm, without middle initials: "Ann B. Example" and "Ann Example" are one person on one cast list. */
const loose = s => norm(s).split(' ').filter((w, n, all) => w.length > 1 || n === 0 || n === all.length - 1).join(' ')

/** A short number for a text (FNV-1a), for addresses and storage keys; never for anything secret. */
function hash (s) {
  let n = 0x811c9dc5
  for (let i = 0; i < s.length; i++) n = Math.imul(n ^ s.charCodeAt(i), 0x01000193) >>> 0
  return n
}

const IMDB = /^tt\d{6,10}$/
const QID = /^Q\d{1,12}$/
const TVM = /^tm\d{1,9}$/
const year = v => { const n = typeof v === 'number' ? v : parseInt(String(v ?? '').slice(0, 4), 10); return Number.isInteger(n) && n >= 1870 && n <= 2200 ? n : null }

// a very long name by its beginning and a number for all of it: a key has 240 characters
const short = s => s.length > 200 ? s.slice(0, 180).toWellFormed() + ' ' + hash(s).toString(36) : s
const filmKey = (title, y) => `m|${short(norm(title))}|${year(y) ?? ''}`
const showKey = name => `s|${short(norm(name))}`
/**
 * The key a show is kept under: its name, for whatever year its files say (often the year an episode was shown).
 * Where the name alone does not settle it, the year is part of the key: two shows of one name (the name is then
 * kept as a question), or a year before the show under that name began. store: titles, works, picks.
 */
function place (store, subject) {
  const { key } = subject
  if (subject.kind !== 'show' || !subject.year || key.split('|').length > 2) return subject
  const own = key + '|' + subject.year
  const t = store.titles.get(key)
  const rec = t && t.state === 'ok' && store.works.get(t.wid)
  const apart = store.titles.has(own) || store.picks.has(own) || (t && t.state === 'ask') || (rec && rec.y > subject.year + 1)
  return apart ? { ...subject, key: own } : subject
}

/**
 * What a panel is about. media: what Mote says of the file; at: 'player' or 'item' (a film's or a show's page).
 * -> { kind: 'film' | 'show' | 'extra' | 'unknown', key, title, year, imdb, season, episode, epTitle }; the episode
 * only in the player: a show's page is about the show.
 */
function subjectOf (media, { h, i, at }) {
  const m = media || {}
  const own = `x|${String(h).slice(0, 16)}|${i}` // a choice made for one file: nothing else is known of it
  const base = { title: '', year: year(m.year), imdb: IMDB.test(m.imdb || '') ? m.imdb : null, season: null, episode: null, epTitle: '' }
  if (m.type === 'extra') return { ...base, kind: 'extra', key: own, imdb: null, title: m.title || '' }
  if (m.type === 'episode' && norm(m.show || m.title)) {
    const s = { ...base, kind: 'show', title: m.show || m.title, key: showKey(m.show || m.title) }
    return at === 'item' ? s : { ...s, season: m.season ?? null, episode: m.episode ?? null, epTitle: m.epTitle || '' }
  }
  if (m.type === 'movie' && norm(m.title)) return { ...base, kind: 'film', title: m.title, key: filmKey(m.title, m.year) }
  return { ...base, kind: 'unknown', key: own, title: m.title || '' }
}

/**
 * The site's answer that is this title. list: [{ id, name, year }]. Never a guess between two.
 * -> { state: 'ok', hit, many } | { state: 'ask', list, many } | { state: 'none' }; many: more than one has the name
 */
function choose (list, { title, year: want, kind }) {
  const same = list.filter((c, n) => norm(c.name) === norm(title) && list.findIndex(x => x.id === c.id) === n)
  if (!same.length) return { state: 'none' }
  const near = want ? same.filter(c => c.year && Math.abs(c.year - want) <= 1) : same
  const many = same.length > 1
  if (near.length === 1) return { state: 'ok', hit: near[0], many }
  // the year in an episode's file name is often the year it was shown, so any after the show began fits
  if (kind === 'show' && want && same.length === 1 && (!same[0].year || same[0].year <= want)) return { state: 'ok', hit: same[0], many }
  return { state: 'ask', list: same.slice(0, 8), many }
}

module.exports = { fold, norm, loose, hash, year, filmKey, showKey, place, subjectOf, choose, IMDB, QID, TVM }
