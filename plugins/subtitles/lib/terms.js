'use strict'
// What to search for: taken from the playing video (Mote's `media`), then from the panel's form.

const text = v => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, 200)
const whole = (v, max) => {
  if (v == null || String(v).trim() === '') return null
  const n = Number(v)
  return Number.isInteger(n) && n >= 0 && n <= max ? n : null
}
const year = v => { const y = whole(v, 2100); return y != null && y >= 1880 ? y : null }

/** An IMDb id written alone or inside an address, or ''. */
function imdbIn (v) {
  const m = /(?:^|\/)(tt\d{6,10})(?=$|[/?#])/.exec(String(v || '').trim())
  return m ? m[1] : ''
}

const file = v => String(v || '').split('/').pop().slice(0, 300)
const kindOf = (season, episode) => season != null && episode != null ? 'episode' : 'movie'

/**
 * media from Mote -> { kind, title, year, season, episode, imdb, file, extra, chosen, sure }
 * extra: a trailer or the like, whose title is the film's. chosen: how the user named the title: '' (not),
 * 'typed' (an id) or 'picked' (from the question). sure: the title belongs to the id, so a service that
 * knows only titles may be asked too.
 */
function deriveTerms (media) {
  const m = media || {}
  const season = whole(m.season, 999)
  const episode = whole(m.episode, 9999)
  const kind = kindOf(season, episode)
  const name = file(m.file)
  const fallback = name.replace(/\.[a-z0-9]{2,4}$/i, '').replace(/[._]+/g, ' ')
  const title = text(kind === 'episode' ? (m.show || m.title || m.name || fallback) : (m.title || m.name || fallback))
  return { kind, title, year: year(m.year), season, episode, imdb: imdbIn(m.imdb), file: name, extra: m.type === 'extra', chosen: '', sure: true }
}

/** What the form shows as the title: an id the user typed stays visible. */
const shownTitle = terms => terms.chosen === 'typed' ? terms.imdb : (terms.title || terms.imdb)

/** The form's values over the current terms. An id is kept only while everything that led to it is. */
function applyForm (terms, values) {
  const v = values || {}
  const typed = text(v.title)
  const typedId = imdbIn(typed)
  const season = whole(v.season, 999)
  const episode = whole(v.episode, 9999)
  const kind = kindOf(season, episode)
  const y = year(v.year)
  const same = !typedId && typed === shownTitle(terms) && kind === terms.kind && y === terms.year
  return {
    kind,
    title: typedId ? terms.title : typed,
    year: y,
    season,
    episode,
    imdb: typedId || (same ? terms.imdb : ''),
    file: terms.file,
    extra: terms.extra,
    chosen: typedId ? 'typed' : same ? terms.chosen : '',
    sure: typedId ? false : same ? terms.sure : true
  }
}

/** A title reduced to what two spellings of it share. */
function normTitle (v) {
  return String(v || '').normalize('NFKD').replace(/\p{M}+/gu, '').toLowerCase()
    .replace(/&/g, ' and ').replace(/['’]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/^the /, '')
}

module.exports = { deriveTerms, applyForm, shownTitle, normTitle, imdbIn }
