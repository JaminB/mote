// A book's marks cleared as a whole, and the marks of books that are no longer in the library. Irreversible, so the page asks
// first, with the words here.
//
// Two ways, both of bookmarks.js. Where the place stays, every mark that was counted is taken away by its id (`g`): that touches no
// place, no **finished** and no pairing of any device, also of one that was offline meanwhile; a mark that never arrived here was
// not in the count that was asked about, and stays. Where nothing is to stay, it is the clearing `c`: everything up to that moment
// is gone on every device. `g` has an end (MARK_LIMITS.gone): past it only `c` is left, with what is known here put back after it.
import { clearAll, joinSame, setBook, setFresh, takeAway, useCopy } from './bookmarks.js'
import { countMarks, countWords } from './markwords.js'

const newest = t => Math.max(0, t.c, t.place?.[2] ?? 0, t.w?.[1] ?? 0, t.s?.[1] ?? 0, ...t.gone.values(), ...t.j.map(r => r[1]), ...Object.values(t.p).map(r => r[1]),
  ...[t.m, t.strange, ...Object.values(t.a)].flat().map(r => r[4]))

const away = (d, rows, now) => takeAway(d, rows.map(r => ({ id: r[0], at: r[4] })), now)
// go: the marks that were counted. stay: those that came since
function cleared (d, seen, place, go, stay, now) {
  const bare = clearAll(d, now, seen ? newest(seen) : 0)
  if (!seen || !(place || stay.length)) return bare
  const back = place ? { ...seen, m: stay } : { place: null, w: null, p: {}, a: {}, m: stay, strange: [] }
  const named = setBook(useCopy(bare, back, now), seen, now)
  return place && seen.s ? setFresh(named, seen.s[0], now) : named
}
// the document as it was, with what came into it since. made: what the clearing had made of it
function undone (d, was, made) {
  const ours = new Map(made.g?.map(r => [r[0], r[1]]))
  return joinSame(was, { ...d, c: was.c, g: d.g?.filter(r => ours.get(r[0]) !== r[1]) })
}

/** Can these marks (ids) no longer be taken away one by one? Then clearing them is the clearing `c`, and that is to be said before. */
export function goesWhole (store, file, ids) {
  let whole = false
  const go = new Set(ids)
  store.change(file, (d, seen) => { whole = !away(d, (seen?.m ?? []).filter(r => go.has(r[0])), Date.now()).ok; return null })
  return whole
}

/**
 * store: markstore.js. only: the ids that were counted when it was asked, and no others go; without it all that are here.
 * place: what else is known of the book stays; without it nothing of the book is left, not even its title. whole: it was agreed to
 * that it goes as a whole where it must (goesWhole).
 * -> a promise of { ok: is that stored? Where it is not, all is as it was, stay: how many marks came since, whole: it is to be asked about that first }
 */
export async function clearMarks (store, file, { only = null, place = true, whole = false, now = Date.now } = {}) {
  let was = null; let made = null; let stay = []; let ask = false
  const counted = only && new Set(only)
  store.change(file, (d, seen) => {
    was = d
    const all = seen?.m ?? []
    const go = counted ? all.filter(r => counted.has(r[0])) : all
    stay = counted ? all.filter(r => !counted.has(r[0])) : []
    const one = place && away(d, go, now())
    if (one && !one.ok && !whole) { ask = true; return null }
    made = one?.ok ? one.doc : cleared(d, seen, place, go, stay, now())
    return made
  })
  if (ask) return { ok: false, stay: 0, whole: true }
  // what came since is back after a clearing only if it found room
  const safe = !made?.c || stay.every(r => made.m?.some(x => x[0] === r[0]))
  if (await store.kept(file) && safe) return { ok: true, stay: stay.length }
  if (made) store.change(file, d => undone(d, was, made))
  return { ok: false, stay: 0 }
}

/** The books whose torrent is gone and whose marks are here. files: markstore.js files(); has(hash). */
export const goneBooks = (files, has) => files.filter(t => t.m.length && !has(t.b))
/** Of the books that were named when it was asked, those that are still gone, as they were named: one that was added again keeps its marks. */
export const leftOf = (named, files, has) => named.filter(n => goneBooks(files, has).some(t => n.b === t.b && n.i === t.i))

export const CLEAR_TEXT = {
  save: 'save as a text file',
  saveAll: 'save them as text files',
  clear: 'clear them',
  title: 'clear these marks?',
  asks: (rows, title) => `${countWords(countMarks(rows))} in ${title || 'this book'} will be removed.`,
  asksAll: (files) => `${countWords(countMarks(files.flatMap(f => f.m)))} in ${files.length} ${files.length === 1 ? 'book' : 'books'} will be removed.`,
  everywhere: 'They go on your other devices too, also marks made there that have not arrived here yet. This cannot be undone.',
  marks: 'They go on your other devices too. A new mark made there that has not arrived here yet stays; a note added there to one of these goes with it. This cannot be undone.',
  whole: 'They go on your other devices too. This cannot be undone. So much was removed from this book before that everything made or read there that has not arrived here yet goes too, and your place in the book is then the one this device knows.',
  goes: whole => whole ? CLEAR_TEXT.whole : CLEAR_TEXT.marks + ' ' + CLEAR_TEXT.place,
  stay: n => n === 1 ? '1 mark arrived while you were asked. It is still there.' : `${n} marks arrived while you were asked. They are still there.`,
  place: 'Your place in the book stays.',
  placeToo: 'Your place in the book goes with them.',
  first: 'save them as a text file first',
  too: 'remove them too',
  failed: (n, of) => n === of ? 'The marks could not be cleared. They are all still there.' : `The marks of ${n} of ${of} books could not be cleared. They are still there.`,
  kept: n => `Marks of ${n} ${n === 1 ? 'book that is' : 'books that are'} no longer in your library are kept.`
}
