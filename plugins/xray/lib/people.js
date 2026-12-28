'use strict'
// Who is in how much of the library: an index over the records of titles whose files are still there. Pure.

const { norm, QID } = require('./match.js')

/**
 * works: [{ rec, h }] (h: a torrent that holds it). Two rows are one person when their ids match, or their names do and
 * at most one of them has a Wikidata id. -> { all: [{ pid, name, img, in: [{ id, as }] }], find(pid, name) }
 */
function indexPeople (works) {
  const byId = new Map()
  const byName = new Map() // name -> the people with a Wikidata id
  const loose = []
  const enter = (pid, name, img, id, as) => {
    const p = byId.get(pid) || byId.set(pid, { pid, name, img: '', in: new Map() }).get(pid)
    p.name ||= name
    p.img ||= img
    if (!p.in.get(id)) p.in.set(id, as)
    return p
  }
  for (const { rec } of works) {
    const rows = [...rec.c.map(c => [c[0], c[1], c[4], c[2] ? 'as ' + c[2] : '']), ...rec.w.map(w => [w[0], w[1], w[3], w[2].join(', ')])]
    for (const [pid, name, img, as] of rows) if (QID.test(pid)) enter(pid, name, img, rec.id, as); else loose.push([pid, name, img, rec.id, as])
    for (const n of rec.more) enter('Q' + n, '', '', rec.id, '')
  }
  for (const p of byId.values()) if (p.name) { const k = norm(p.name); byName.set(k, [...(byName.get(k) || []), p]) }
  const other = new Map() // name -> the person no site gave a Wikidata id
  for (const [pid, name, img, id, as] of loose) {
    const k = norm(name)
    const same = byName.get(k)
    // of two people of that name it is not known which
    const p = same && same.length === 1 ? same[0] : other.get(k) || other.set(k, enter(pid, name, img, id, as)).get(k)
    p.img ||= img
    if (!p.in.get(id)) p.in.set(id, as)
    byId.set(pid, p)
  }
  return {
    all: [...new Set(byId.values())].filter(p => p.name),
    find: (pid, name) => byId.get(pid) || (QID.test(pid) ? other.get(norm(name || '')) : byName.get(norm(name || ''))?.length === 1 ? byName.get(norm(name))[0] : other.get(norm(name || ''))) || null
  }
}

module.exports = { indexPeople }
