'use strict'
// Who is in how much of the library: an index over the records of titles whose files are still there. Pure.

/**
 * works: [{ rec, h }] (h: a torrent that holds it); same: Map(id -> the Wikidata id a lookup confirmed for it).
 * Two rows are one person when their ids are the same: one name is not enough, many people share one.
 * -> { all: [{ pid, name, img, in: Map(record id -> as) }], find(pid) }
 */
function indexPeople (works, same = new Map()) {
  const byId = new Map()
  const enter = (pid, name, img, id, as) => {
    const p = byId.get(pid) || byId.set(pid, { pid, name, img: '', in: new Map() }).get(pid)
    p.name ||= name
    p.img ||= img
    if (!p.in.get(id)) p.in.set(id, as)
  }
  const one = pid => same.get(pid) || pid
  for (const { rec } of works) {
    for (const [pid, name, as, , img] of rec.c) enter(one(pid), name, img, rec.id, as ? 'as ' + as : '')
    for (const [pid, name, jobs, img] of rec.w) enter(one(pid), name, img, rec.id, jobs.join(', '))
    for (const n of rec.more) enter('Q' + n, '', '', rec.id, '')
  }
  return { all: [...byId.values()].filter(p => p.name), find: pid => byId.get(one(pid)) || null }
}

module.exports = { indexPeople }
