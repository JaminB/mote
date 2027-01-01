// What Mote's page needs to know of ebooks before one is opened: which files it can read, how far each is read, and the sign
// that a book broke the page. Loaded at start, so it is small; the reader itself (reader.js) comes when a book is opened. Pure.

/** The ebooks Mote knows by their name and cannot read, as the reader words them. */
export const FORMATS = { mobi: 'a Kindle file (.mobi)', azw: 'a Kindle file (.azw)', azw3: 'a Kindle file (.azw3)', fb2: 'a FictionBook file (.fb2)', cbz: 'a comic (.cbz)' }
/** An ebook Mote does not read, told by its name alone: nothing of it is fetched for that. */
export const otherFormat = ext => Object.hasOwn(FORMATS, ext)

/** A book in a list of files. t: markstore.js read() -> 'finished', '41 % read', or '' when it was not begun or not counted yet. */
export function readLine (t) {
  if (t?.w?.[0]) return 'finished'
  const [c, n] = t?.place ?? []
  return n > 0 ? Math.min(99, Math.floor(100 * c / n)) + ' % read' : t?.place ? 'begun' : ''
}

export const START_TEXT = {
  here: title => `“${title}” is here.`,
  failed: 'The reader could not be loaded. Check your connection and try again.'
}

/* ------------------------------------------------------------- a book that broke the page */

export const SIGN = 'mote:reading' // sessionStorage: '<40 hex>:<index>' while a book opens, in this tab only
/**
 * The sign that a book is being opened. It goes when the first page stands and the counting is done, when the reader is closed
 * and when the page goes away in order; a page that finds it was broken by that book. storage: sessionStorage or null.
 */
export function createSign (storage) {
  const quiet = fn => { try { return fn() } catch { return null } }
  let waits = new Set()
  const off = () => { waits = new Set(); quiet(() => storage.removeItem(SIGN)) }
  return {
    /** The book that broke the last page, once: '<40 hex>:<index>' or null. */
    found () { const v = quiet(() => storage.getItem(SIGN)); off(); return /^[0-9a-f]{40}:\d{1,6}$/.test(v ?? '') ? v : null },
    on (key) { waits = new Set(['page', 'count']); quiet(() => storage.setItem(SIGN, key)) },
    done (what) { if (waits.delete(what) && !waits.size) off() },
    off
  }
}
