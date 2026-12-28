'use strict'
// What the sites say about one title, put together into the record that is kept and shown. Pure.
//
// A record: { id, kind: 'film' | 'show', t: title, y: year, tt, tm, wp: Wikipedia article,
//   c: [[pid, name, as, voice 0/1, picture]], more: [numbers of further Wikidata people in it],
//   w: [[pid, name, [jobs], picture]], f: facts, lead, sec: [[heading, kind]], miss: [sites that did not answer],
//   np: 1 when pictures were not asked for, at, seen }
// A person's id (pid): the Wikidata id, else tm-<TVmaze person>, else n-<name>.

const { norm, loose, hash, QID } = require('./match.js')

const CAST_MAX = 24
const CREW_MAX = 8
const JOBS = { film: ['director', 'writer', 'creator', 'music', 'photography'], show: ['creator', 'writer', 'director', 'music', 'photography'] }

/** An id made of a name: letters and digits an address takes, or a number for a name written otherwise. */
function namePid (name) {
  const s = norm(name).replace(/ /g, '-')
  return 'n-' + (/^[a-z0-9-]{1,60}$/.test(s) ? s : hash(s).toString(36))
}
const PID = /^(?:Q\d{1,12}|tm-\d{1,9}|n-[a-z0-9-]{1,60})$/

/** Finds a person of the Wikidata list by name; one name twice is nobody's. */
function byName (people) {
  const maps = [norm, loose].map(f => {
    const m = new Map()
    for (const p of people) { const k = f(p.name); m.set(k, m.has(k) ? null : p) }
    return m
  })
  return name => maps[0].get(norm(name)) || (maps[0].get(norm(name)) === undefined && maps[1].get(loose(name))) || null
}

function crewOf (people, kind) {
  const order = JOBS[kind]
  const held = {}
  for (const p of people) for (const j of p.jobs) held[j] = (held[j] || 0) + 1
  // a show's twenty directors, in no order, say nothing about it
  const says = j => kind === 'film' || j === 'creator' || held[j] <= 3
  return people.map(p => ({ p, jobs: order.filter(j => p.jobs.includes(j) && says(j)) })).filter(x => x.jobs.length)
    .sort((a, b) => order.indexOf(a.jobs[0]) - order.indexOf(b.jobs[0]) || b.p.n - a.p.n).slice(0, CREW_MAX)
}

const withRoleFirst = list => [...list.filter(p => p.as), ...list.filter(p => !p.as)]

/** A film's cast in order: numbered as Wikidata numbers it, else as Wikipedia lists it, else the best known first. */
function filmCast (people, lines) {
  const actors = people.filter(p => p.cast)
  const find = byName(actors)
  const place = new Map()
  const extra = []
  lines.forEach((l, n) => {
    const p = find(l.name)
    if (p) { if (!place.has(p.q)) place.set(p.q, { n, as: l.as }) } else extra.push({ pid: namePid(l.name), name: l.name, as: l.as, voice: false, file: '' })
  })
  const numbered = actors.filter(p => p.ord != null).length * 2 > actors.length
  const rank = p => numbered ? p.ord ?? 1e6 : place.get(p.q)?.n ?? 1e6
  const sorted = [...actors].sort((a, b) => rank(a) - rank(b) || b.n - a.n)
    .map(p => ({ pid: p.q, name: p.name, as: p.as.join(' / ') || place.get(p.q)?.as || '', voice: p.voice, file: p.file, listed: rank(p) < 1e6 }))
  // of one name twice in the article's list: once
  const seen = new Set()
  const more = extra.filter(x => !seen.has(x.pid) && seen.add(x.pid))
  return withRoleFirst([...sorted.filter(p => p.listed), ...more, ...sorted.filter(p => !p.listed)])
}

/** TVmaze's rows as people: one row each, with the Wikidata id of the same name when there is one. */
function tvPeople (rows, find) {
  const out = new Map()
  for (const r of rows) {
    // both sites have this name in this title; when TVmaze has two people of it, it is not known which
    const w = rows.some(x => x.tv !== r.tv && norm(x.name) === norm(r.name)) ? null : find(r.name)
    const pid = w ? w.q : 'tm-' + r.tv
    const x = out.get(pid)
    if (x) { if (r.as && !x.as.split(' / ').includes(r.as) && x.as.length < 60) x.as = [x.as, r.as].filter(Boolean).join(' / ') } else out.set(pid, { pid, name: r.name, as: r.as, voice: r.voice, img: r.img, file: w ? w.file : '' })
  }
  return [...out.values()]
}

/**
 * kind; wd: sources.title() or null; tv: sources.show() or null; art: parseArticle() or null; imgs: Map(file -> code) or null;
 * name, year: what to call it when no site says; miss: the sites that did not answer.
 * -> the record, or null when there is nothing to keep it under
 */
function buildRecord ({ kind, wd, tv, art, imgs, name, year, miss = [], at }) {
  const id = wd ? wd.q : tv ? tv.tm : null
  if (!id) return null
  const people = wd ? wd.people : []
  const lines = art ? art.cast : []
  const actors = people.filter(p => p.cast)
  let cast
  if (kind === 'show' && tv && tv.cast.length) cast = tvPeople(tv.cast, byName(people))
  else cast = filmCast(people, lines)
  if (kind === 'show') { // a character TVmaze did not name
    const role = new Map([...lines.map(l => [norm(l.name), l.as]), ...actors.filter(p => p.as.length).map(p => [norm(p.name), p.as.join(' / ')])])
    for (const p of cast) p.as ||= role.get(norm(p.name)) || ''
  }
  const pic = p => p.img || (imgs && p.file && imgs.get(p.file)) || ''
  const kept = cast.slice(0, CAST_MAX)
  const ids = new Set(kept.map(p => p.pid))
  const crew = crewOf(people, kind)
  const more = [...cast.slice(CAST_MAX).map(p => p.pid), ...actors.map(p => p.q)].filter(q => QID.test(q) && !ids.has(q))
  const f = {}
  if (wd) for (const [k, v] of Object.entries(wd.facts)) if (v.length) f[k] = v.slice(0, 12).map(x => x.slice(0, 100))
  return {
    id,
    kind,
    t: (tv && kind === 'show' ? tv.name : '') || (wd && wd.name) || name || '',
    y: (wd && wd.year) || (tv && tv.year) || year || null,
    tt: null,
    tm: (tv && tv.tm) || (wd && wd.tm) || null,
    wp: (wd && wd.wp) || '',
    c: kept.map(p => [p.pid, p.name, p.as, p.voice ? 1 : 0, pic(p)]),
    more: [...new Set(more)].slice(0, 100).map(q => +q.slice(1)),
    w: crew.map(({ p, jobs }) => [p.q, p.name, jobs, (imgs && p.file && imgs.get(p.file)) || (kept.find(x => x.pid === p.q)?.img) || '']),
    f: counted(f),
    lead: art ? art.lead : '',
    sec: art ? art.sections.map(s => [s.title, s.kind]) : [],
    miss,
    at,
    seen: 0
  }
}
// only what a screen shows, and how many more there are
const SHOWN = { based: 2, set: 3, period: 2, filmed: 4, awards: 3, series: 2 }
function counted (f) {
  const out = {}
  for (const [k, v] of Object.entries(f)) out[k] = { l: v.slice(0, SHOWN[k]), more: Math.max(0, v.length - SHOWN[k]) }
  return out
}

/** Of these files the ones worth a picture: the people who can be on the screen. */
function pictureFiles (wd, tv) {
  if (!wd) return []
  const has = new Set((tv ? tv.cast : []).filter(c => c.img).map(c => norm(c.name)))
  const want = new Set((tv ? tv.cast : []).map(c => norm(c.name)))
  const crew = wd.people.filter(p => p.jobs.length).sort((a, b) => b.n - a.n).slice(0, 12)
  const cast = wd.people.filter(p => p.cast && (!tv || want.has(norm(p.name)))).sort((a, b) => (a.ord ?? 1e6) - (b.ord ?? 1e6) || b.n - a.n).slice(0, 40)
  return [...new Set([...cast, ...crew].filter(p => p.file && !has.has(norm(p.name))).map(p => p.file))]
}

/** The guests of an episode as [pid, name, as, voice, picture], with the ids the title's own people have. */
function guestRows (rows, rec) {
  const known = rec ? [...rec.c, ...rec.w].filter(p => QID.test(p[0])).map(p => ({ q: p[0], name: p[1], file: '' })) : []
  const one = known.filter((p, n) => known.findIndex(x => x.q === p.q) === n)
  return tvPeople(rows, byName(one)).slice(0, 40).map(p => [p.pid, p.name, p.as, p.voice ? 1 : 0, p.img])
}

module.exports = { buildRecord, pictureFiles, guestRows, namePid, filmCast, PID, CAST_MAX }
