// Bookmarks, highlights and notes in a library file: a part of its own with a tick of its own, since people hand such files to
// each other. An import only adds. It never replaces a mark that is here, never stores a document under somebody else's id,
// and brings back what was removed here only when that is asked for. Pure; the form and the joining are bookmarks.js's.
//
// An entry: { b, i, f, ti, au, m: [a mark's row, …] }, without what was taken away or cleared: a file never removes anything.
import { cleanMarks, setBook, useCopy, fileOf } from './bookmarks.js'
import { plural } from './format.js'

const known = r => r[1] <= 2 // a later version's kinds go along and are not counted
const num = n => n.toLocaleString('en-US')
/** How many marks the entries hold. */
export const marksIn = entries => (entries ?? []).reduce((n, e) => n + e.m.filter(known).length, 0)

/** files: markstore.js files(). */
export const marksToFile = files => files.map(t => ({ b: t.b, i: t.i, f: t.f, ti: t.ti, au: t.au, m: [...t.m, ...t.strange] })).filter(e => e.m.length)

/** A file's entries, cleaned: one for each book, with the caps of a document. */
export function cleanFileMarks (rows, now = Date.now()) {
  const out = new Map()
  for (const r of Array.isArray(rows) ? rows.slice(0, 50000) : []) {
    if (!r || typeof r !== 'object') continue
    const d = cleanMarks({ h: '_bmaaaaaaaaaaaa', u: Math.floor(now), k: 1, b: r.b, i: r.i, f: r.f, ti: r.ti, au: r.au, m: r.m }, now)
    if (d?.m && !out.has(fileOf(d))) out.set(fileOf(d), { b: d.b, i: d.i, f: d.f, ti: d.ti, au: d.au, m: d.m })
  }
  return [...out.values()]
}

/** What an import would do. read(file): markstore.js read(). -> { n, books, fresh, gone (counts), take: [{ e, fresh, gone }] } */
export function marksPlan (entries, read) {
  const take = (entries ?? []).map(e => {
    const t = read(e)
    const here = new Set([...(t?.m ?? []), ...(t?.strange ?? [])].map(r => r[0]))
    const left = e.m.filter(r => !here.has(r[0]))
    const isGone = r => !!t && (r[4] <= t.c || t.gone.get(r[0]) >= r[4])
    return { e, fresh: left.filter(r => !isGone(r)), gone: left.filter(isGone) }
  })
  const sum = k => take.reduce((n, x) => n + x[k].filter(known).length, 0)
  return { n: marksIn(entries), books: (entries ?? []).length, fresh: sum('fresh'), gone: sum('gone'), take: take.filter(x => x.fresh.length || x.gone.length) }
}

/** Rows into this browser's document while there is room, the newest first. anew: they get a new time, later than what took them away and than what stands for them here. */
export function putRows (d, rows, now, seen = null, anew = false) {
  const here = new Map((d.m ?? []).map(r => [r[0], r[4]]))
  const late = r => Math.max(Math.floor(now / 1000), r[4] + 1, (here.get(r[0]) ?? 0) + 1, (seen?.gone.get(r[0]) ?? 0) + 1, (seen?.c ?? 0) + 1, (d.c ?? 0) + 1)
  const m = anew ? rows.map(r => [...r.slice(0, 4), late(r), ...r.slice(5)]) : rows
  return useCopy(d, { place: null, w: null, p: {}, a: {}, m }, now, seen)
}

/**
 * Adds them. store: markstore.js; take: of marksPlan; back: bring back what was removed here too.
 * -> a promise of { added, left: no room for these, unsaved: added, but not stored }
 */
export async function takeMarks (store, take, { back = false, now = Date.now } = {}) {
  let added = 0; let left = 0; let unsaved = 0
  for (const { e, fresh, gone } of take) {
    const want = [...fresh, ...(back ? gone : [])]
    if (!want.length) continue
    const doc = store.change(e, (d, seen) => {
      const named = setBook(d, { f: d.f || e.f, n: 0, ti: d.ti || e.ti, au: d.au || e.au }, now(), seen)
      const next = putRows(named, fresh, now(), seen)
      return back ? putRows(next, gone, now(), seen, true) : next
    })
    const has = new Set((doc?.m ?? []).map(r => r[0]))
    const got = want.filter(r => known(r) && has.has(r[0])).length
    added += got
    left += want.filter(known).length - got
    if (got && !await store.kept(e)) unsaved += got
  }
  return { added, left, unsaved }
}

export const FILE_TEXT = {
  label: 'bookmarks, highlights and notes',
  hint: 'Your notes are your own words. Leave this out when the file is for someone else.',
  brings: p => `This file brings ${num(p.n)} ${p.n === 1 ? 'mark' : 'marks'} for ${plural(p.books, 'book').replace(/^\d+/, num(p.books))}.`,
  add: 'add them to mine',
  note: 'They join yours. None of yours is replaced.',
  here: 'All of them are here.',
  gone: n => `${num(n)} of these ${n === 1 ? 'was' : 'were'} removed here since.`,
  back: 'bring them back'
}
/** What an import did, after its line: ' 3 marks found no room: …' */
export const takenWords = ({ left, unsaved }) => [
  left && ` ${num(left)} ${left === 1 ? 'mark' : 'marks'} found no room: Mote keeps a limited number for each book on this device.`,
  unsaved && ` ${num(unsaved)} ${unsaved === 1 ? 'mark' : 'marks'} could not be saved: ${unsaved === 1 ? 'it is' : 'they are'} here only until you close or reload Mote.`
].filter(Boolean).join('')
