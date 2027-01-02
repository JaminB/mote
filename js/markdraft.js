// Notes that could not be stored yet: no room in the book's document, or a store that took nothing. Each is kept in this
// browser under a key of its own, until its text is stored, its highlight is removed or the book's marks are cleared. One for
// each note: where two tabs both fail to store the same note, the later text is the one that waits. Written at once: a page that closes has no later. Never synced, never in a file.
import { cleanMarks, MARK_LIMITS } from './bookmarks.js'
import { joinNotes, noteIn, notePieces, plainNote } from './markwords.js'

const KEY = 'mote:note-waits:'
const MOST = 70000 // letters: what one of them may be when it is read back
const keyOf = ({ b, i }, mark = '') => `${KEY}${b}:${i}:${mark}`

/**
 * storages: those to try, the one that lasts longest first. What none takes is in memory, until the page is closed.
 * A draft: { text, was: the note it was written over, row: the mark [id, kind, c0, c1, at, quote], at: unix seconds,
 * no: 1 when it is known not to be stored. Without it nobody knows: the page may have died right after storing it }
 */
export function createDrafts (storages) {
  const here = storages.filter(Boolean)
  const memory = new Map()
  function read (key) {
    if (memory.has(key)) return memory.get(key) // newer than what a storage that is full still has
    for (const s of here) {
      try {
        const d = JSON.parse(s.getItem(key))
        const [b, i, mark] = key.slice(KEY.length).split(':')
        const row = cleanMarks({ h: '_bmaaaaaaaaaaaa', u: 0, k: 1, b, i: +i, m: [d.row] })?.m?.[0]
        if (typeof d.text === 'string' && d.text.length <= MOST && typeof d.was === 'string' && Number.isFinite(d.at) && row?.[0] === mark) return { text: d.text, was: d.was, row: row.slice(0, 6), at: d.at, ...(d.no === 1 && { no: 1 }) }
      } catch { /* none here, or not one of ours */ }
    }
    return null
  }
  function drop (key, but = null) { memory.delete(key); for (const s of here) try { if (s !== but) s.removeItem(key) } catch { /* nothing to take away */ } }
  function keys (from) {
    const out = new Set([...memory.keys()].filter(k => k.startsWith(from)))
    for (const s of here) try { for (let i = 0; i < s.length; i++) { const k = s.key(i); if (k?.startsWith(from)) out.add(k) } } catch { /* shut */ }
    return [...out].sort()
  }
  return {
    get: (file, mark) => read(keyOf(file, mark)),
    /** -> will it be there after a reload? */
    set (file, draft) {
      const key = keyOf(file, draft.row[0])
      for (const s of here) {
        try { s.setItem(key, JSON.stringify(draft)) } catch { continue } // full: the next one
        drop(key, s)
        return true
      }
      memory.set(key, draft)
      return false
    },
    drop: (file, mark) => drop(keyOf(file, mark)),
    /** Those of a book. cleared: when everything of it was cleared (readTogether's c): only what is newer. */
    of: (file, cleared = 0) => keys(keyOf(file)).map(read).filter(d => d && d.at > cleared),
    /** The books that have one. */
    files: () => [...new Set(keys(KEY).map(k => k.slice(KEY.length).split(':', 2).join(':')))].map(k => ({ b: k.split(':')[0], i: +k.split(':')[1] })),
    /** The marks with these ids were cleared. cleared: the book's `c`. What waits for another one is not from before that. */
    clear (file, ids, cleared = 0) {
      for (const d of this.of(file)) if (ids.includes(d.row[0])) this.drop(file, d.row[0]); else if (d.at <= cleared) this.set(file, { ...d, at: cleared + 1 })
    }
  }
}

/** Does the whole text of a draft stand in these rows: in its mark, and what was too long for one note in others on the same words? */
export function stands (rows, { text, row }) {
  const [first, ...rest] = notePieces(plainNote(text), MARK_LIMITS.note)
  const at = rows.find(r => r[0] === row[0])
  return !!at && plainNote(noteIn(at)) === first && rest.every(t => rows.some(r => r[0] !== at[0] && r[1] === at[1] && r[2] === at[2] && r[3] === at[3] && plainNote(noteIn(r)) === t))
}

/**
 * Takes away the waiting copies of texts that are stored: their page died before it could. Before anything is synced, and when
 * another tab has stored something: once the note is changed elsewhere, nobody can tell such a copy from a text that was never
 * stored, and it would come back. Those from before a clearing go too. store: markstore.js.
 */
export async function dropStored (store, drafts, files = drafts.files()) {
  for (const f of files) {
    if (!await store.kept(f)) continue
    const t = store.read(f)
    for (const d of drafts.of(f)) if (d.at <= (t?.c ?? 0) || stands(t?.m ?? [], d)) drafts.drop(f, d.row[0])
  }
}

/** A book's rows with the waiting texts in them, in the order of the book. -> { rows, waits: a Set of the ids that are not stored as they read */
export function withDrafts (rows, drafts) {
  const by = new Map(rows.map(r => [r[0], r]))
  for (const d of drafts) {
    const row = by.get(d.row[0]) ?? d.row
    const there = plainNote(noteIn(row))
    by.set(row[0], [...row.slice(0, 6), there && there !== d.was ? joinNotes(there, d.text, d.was, row[4]) : d.text])
  }
  return { rows: [...by.values()].sort((a, b) => a[2] - b[2] || a[3] - b[3] || a[4] - b[4]), waits: new Set(drafts.map(d => d.row[0])) }
}
