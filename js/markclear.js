// A book's marks cleared as a whole, and the marks of books that are no longer in the library. Irreversible, so the page asks
// first, with the words here.
//
// Two ways, both of bookmarks.js. Where the place stays, every mark known here is taken away by its id (`g`): that touches no
// place, no **finished** and no pairing of any device, also of one that was offline meanwhile; a mark that never arrived here was
// not in the count that was asked about, and stays. Where nothing is to stay, it is the clearing `c`: everything up to that moment
// is gone on every device. `g` has an end (MARK_LIMITS.gone): past it only `c` is left, with what is known here put back after it.
import { clearAll, joinSame, setBook, setFresh, takeAway, useCopy } from './bookmarks.js'
import { countMarks, countWords } from './markwords.js'

const newest = t => Math.max(0, t.c, t.place?.[2] ?? 0, t.w?.[1] ?? 0, t.s?.[1] ?? 0, ...t.gone.values(), ...t.j.map(r => r[1]), ...Object.values(t.p).map(r => r[1]),
  ...[t.m, t.strange, ...Object.values(t.a)].flat().map(r => r[4]))

function cleared (d, seen, place, now) {
  const marks = seen ? [...seen.m, ...seen.strange] : []
  const away = place && takeAway(d, marks.map(r => ({ id: r[0], at: r[4] })), now)
  if (away?.ok) return away.doc
  const bare = clearAll(d, now, seen ? newest(seen) : 0)
  if (!place || !seen) return bare
  const named = setBook(useCopy(bare, { ...seen, m: [], strange: [] }, now), seen, now)
  return seen.s ? setFresh(named, seen.s[0], now) : named
}
// the document as it was, with what came into it since. made: what the clearing had made of it
function undone (d, was, made) {
  const ours = new Map(made.g?.map(r => [r[0], r[1]]))
  return joinSame(was, { ...d, c: was.c, g: d.g?.filter(r => ours.get(r[0]) !== r[1]) })
}

/**
 * store: markstore.js. place: what else is known of the book stays; without it nothing of the book is left, not even its title.
 * -> a promise: is that stored? Where it is not, all is as it was.
 */
export async function clearMarks (store, file, { place = true, now = Date.now } = {}) {
  let was = null; let made = null
  store.change(file, (d, seen) => { was = d; made = cleared(d, seen, place, now()); return made })
  if (await store.kept(file)) return true
  if (made) store.change(file, d => undone(d, was, made))
  return false
}

/** The books whose torrent is gone and whose marks are here. files: markstore.js files(); has(hash). */
export const goneBooks = (files, has) => files.filter(t => t.m.length && !has(t.b))
/** Of the books that were named when it was asked, those that are still gone: one that was added again keeps its marks. */
export const leftOf = (named, files, has) => goneBooks(files, has).filter(t => named.some(n => n.b === t.b && n.i === t.i))

export const CLEAR_TEXT = {
  save: 'save as a text file',
  saveAll: 'save them as text files',
  clear: 'clear them',
  title: 'clear these marks?',
  asks: (rows, title) => `${countWords(countMarks(rows))} in ${title || 'this book'} will be removed.`,
  asksAll: (files) => `${countWords(countMarks(files.flatMap(f => f.m)))} in ${files.length} ${files.length === 1 ? 'book' : 'books'} will be removed.`,
  everywhere: 'They go on your other devices too, also marks made there that have not arrived here yet. This cannot be undone.',
  marks: 'They go on your other devices too. Marks made there that have not arrived here yet stay. This cannot be undone.',
  place: 'Your place in the book stays.',
  placeToo: 'Your place in the book goes with them.',
  first: 'save them as a text file first',
  too: 'remove them too',
  failed: (n, of) => n === of ? 'The marks could not be cleared. They are all still there.' : `The marks of ${n} of ${of} books could not be cleared. They are still there.`,
  kept: n => `Marks of ${n} ${n === 1 ? 'book that is' : 'books that are'} no longer in your library are kept.`
}
