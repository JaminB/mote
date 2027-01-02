// A book's marks cleared as a whole, and the marks of books that are no longer in the library. Clearing is bookmarks.js's
// `c`: everything up to that moment is gone on every device, also what one of them has not sent yet. Irreversible, so the
// page asks first, with the words here.
import { clearAll, setBook, setFresh, useCopy } from './bookmarks.js'
import { countMarks, countWords } from './markwords.js'

const newest = t => Math.max(0, t.c, t.place?.[2] ?? 0, t.w?.[1] ?? 0, t.s?.[1] ?? 0, ...t.gone.values(), ...t.j.map(r => r[1]), ...Object.values(t.p).map(r => r[1]),
  ...[t.m, t.strange, ...Object.values(t.a)].flat().map(r => r[4]))

/**
 * store: markstore.js. place: what else is known of the book stays (the newest place, finished, its name), as its torrent does;
 * without it nothing of the book is left, not even its title. -> a promise: is that stored?
 */
export async function clearMarks (store, file, { place = true, now = Date.now } = {}) {
  store.change(file, (d, seen) => {
    const bare = clearAll(d, now(), seen ? newest(seen) : 0)
    if (!place || !seen) return bare
    const named = setBook(useCopy(bare, { ...seen, m: [], strange: [] }, now()), seen, now())
    return seen.s ? setFresh(named, seen.s[0], now()) : named
  })
  return store.kept(file)
}

/** The books whose torrent is gone and whose marks are here. files: markstore.js files(); has(hash). */
export const goneBooks = (files, has) => files.filter(t => t.m.length && !has(t.b))

export const CLEAR_TEXT = {
  save: 'save as a text file',
  saveAll: 'save them as text files',
  clear: 'clear them',
  title: 'clear these marks?',
  asks: (rows, title) => `${countWords(countMarks(rows))} in ${title || 'this book'} will be removed.`,
  asksAll: (files) => `${countWords(countMarks(files.flatMap(f => f.m)))} in ${files.length} ${files.length === 1 ? 'book' : 'books'} will be removed.`,
  everywhere: 'They go on your other devices too, also marks made there that have not arrived here yet. This cannot be undone.',
  place: 'Your place in the book stays.',
  placeToo: 'Your place in the book goes with them.',
  first: 'save them as a text file first',
  too: 'remove them too',
  failed: 'The marks could not be cleared for good: they are there again after a reload.',
  kept: n => `Marks of ${n} ${n === 1 ? 'book that is' : 'books that are'} no longer in your library are kept.`
}
