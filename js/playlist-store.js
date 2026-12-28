// Where playlists are kept: one localStorage key each, beside the library's segments (db.js), never in them.
//
//   mote:pl:<id>   the list's document, packed like a segment; a deleted list's tombstone under the same key
//
// The library goes first. Lists are written after it, each on its own, the smallest first; one that does not
// fit stays in memory (`waiting`) and is tried again later. When the library needs the room (withRoom), list
// keys are taken away, the library is written, and what still fits is put back, all in one synchronous step:
// no other tab and no closing tab ever sees the time between. Only when the process of this tab (or the whole
// browser) dies inside that step can lists taken away be missing afterwards; the library is whole even then.
//
// Another tab writes the same keys. What it wrote is taken over unless this tab has a newer change of its own
// (by `u`); a key that is missing never means a list was deleted, since that leaves a tombstone.
import { encode, decode, isQuota } from './db.js'
import { cleanPlaylist } from './playlists.js'
import * as D from './docs.js'

export const LIST_PREFIX = 'mote:pl:'
const SPARE_KEY = 'mote:pl-spare' // written and removed at once, to see that a list leaves some room
const SPARE = ' '.repeat(16 * 1024) // what new and much larger lists leave free for the page's other small keys (its pairings)
const SMALL = 1000 // growth up to this may use that room: a tombstone, a short list, some songs more

/** A document for playlist `id` as this page keeps it (cleaned, or a bare tombstone), or null. */
export function listDoc (id, d) {
  if (!D.isPlaylistId(id) || !d || typeof d !== 'object') return null
  return D.isTomb(d) ? D.tomb(id, Number.isFinite(d.u) ? d.u : 0) : cleanPlaylist({ ...d, h: id })
}

export class PlaylistStore {
  /**
   * storage: localStorage or a stand-in. lock: the library's cross-tab lock (db.js). notes: the keys of what was
   * written down for a page that goes (late.js), in memory here: they go before a list stays without a place. spare: keys of the page's
   * own that are not worth a failed save: withRoom drops them for the library before it touches a list, saveOne for a list.
   */
  constructor (storage, { lock = fn => fn(), spare = [], notes = () => [] } = {}) {
    Object.assign(this, { storage, lock, spare, notes })
    this.docs = new Map() // id -> document, tombstones too; a document is never changed in place
    this.dirty = new Set() // ids whose document is not on disk as it is here
    this.waiting = new Set() // of those, the ones there was no room for
    this.pushed = new Set() // lists that were on disk and lost their place to the library, here or in another tab
    this.seen = new Map() // id -> the text on disk this tab last read or wrote
    this.aside = new Map() // key -> text taken off the disk by withRoom and not back yet
    this.unread = new Set() // ids of what was put back that this tab has not read
    this.packed = new WeakMap() // document -> its text
  }

  get (id) { return this.docs.get(id) }
  put (id, doc) { this.docs.set(id, doc); this.dirty.add(id) }
  /** The lists there are, without tombstones. */
  live () { return [...this.docs.values()].filter(d => !D.isTomb(d)) }
  stored (id) { return this.seen.has(id) && !this.dirty.has(id) }
  bytes () { let n = 0; for (const t of this.seen.values()) n += t.length; return n }

  async pack (doc) {
    if (!this.packed.has(doc)) this.packed.set(doc, await encode(doc))
    return this.packed.get(doc)
  }

  /** The characters all lists but `but` take, packed. */
  async size (but = null) {
    let n = 0
    for (const doc of this.live()) if (doc.h !== but) n += (await this.pack(doc)).length
    return n
  }

  async read (id, text) { try { return listDoc(id, await decode(text)) } catch { return null } }
  // Its key is gone, the document is still here.
  lost (id) {
    this.seen.delete(id); this.dirty.add(id); this.waiting.add(id)
    if (!D.isTomb(this.docs.get(id))) this.pushed.add(id)
  }

  /** The lists pushed out since the last call that still have no place on disk. */
  takePushed () {
    const ids = [...this.pushed].filter(id => this.waiting.has(id) && !D.isTomb(this.docs.get(id)))
    this.pushed.clear()
    return ids
  }

  onDisk (id, text) { this.seen.set(id, text); this.dirty.delete(id); this.waiting.delete(id) }

  async load () {
    const s = this.storage
    s.removeItem(SPARE_KEY) // left by a tab that was killed
    const ids = []
    for (let i = 0; i < (s.length ?? 0); i++) { const k = s.key(i); if (k?.startsWith(LIST_PREFIX)) ids.push(k.slice(LIST_PREFIX.length)) }
    for (const id of ids) {
      const text = s.getItem(LIST_PREFIX + id)
      const doc = text == null ? null : await this.read(id, text)
      // unreadable: the key is left as it is, until a copy of that list arrives from elsewhere
      if (!doc) { console.warn('playlist unreadable, left as it is', id); continue }
      this.docs.set(id, doc); this.seen.set(id, text)
    }
  }

  // One key, at once. false: no room (or no storage), and the key holds what it held.
  write (key, text) {
    const s = this.storage
    const was = s.getItem(key)
    try {
      s.setItem(key, text)
      if (text.length - (was?.length ?? 0) > SMALL) { s.setItem(SPARE_KEY, SPARE); s.removeItem(SPARE_KEY) }
      return true
    } catch {
      try { if (was == null) s.removeItem(key); else s.setItem(key, was) } catch { /* it held this before */ }
      return false
    }
  }

  /** Write what changed. -> ids whose document another tab had newer, taken over here. */
  save () {
    return this.lock(async () => {
      const theirs = []
      this.giveBack()
      for (const id of [...this.unread]) { this.unread.delete(id); if (await this.refresh(id)) theirs.push(id) }
      const todo = []
      for (const id of [...this.dirty]) { const doc = this.docs.get(id); if (doc) todo.push([id, (await this.pack(doc)).length]) }
      for (const [id] of todo.sort((a, b) => a[1] - b[1])) if (await this.saveOne(id)) theirs.push(id)
      return theirs
    })
  }

  // -> true when another tab's newer document took the place of ours
  async saveOne (id) {
    const key = LIST_PREFIX + id
    for (let attempt = 0; attempt < 5; attempt++) {
      const doc = this.docs.get(id)
      if (!doc || !this.dirty.has(id)) return false
      const raw = this.storage.getItem(key)
      const other = raw != null && raw !== this.seen.get(id) ? await this.read(id, raw) : null
      const text = await this.pack(doc)
      // changed here or by another tab while it was packed: look again
      if (this.docs.get(id) !== doc || this.storage.getItem(key) !== raw) continue
      const same = !!other && D.canon(other) === D.canon(doc)
      if (same || (other && D.wins(other, doc))) { this.docs.set(id, other); this.onDisk(id, raw); return !same }
      if (this.write(key, text) || this.instead(key, text)) this.onDisk(id, text); else this.waiting.add(id)
      return false
    }
    return false
  }

  /** Another tab changed this list's key (a storage event). -> true when the document here changed. */
  async refresh (id) {
    const key = LIST_PREFIX + id
    const raw = this.storage.getItem(key)
    if (!D.isPlaylistId(id) || raw === (this.seen.get(id) ?? null)) return false
    const ours = this.docs.get(id)
    if (raw == null) { this.lost(id); return false } // no room there: this tab still has it
    const other = await this.read(id, raw)
    if (!other || this.docs.get(id) !== ours || this.storage.getItem(key) !== raw) return false // the next save or event settles it
    const same = !!ours && D.canon(other) === D.canon(ours)
    if (!same && this.dirty.has(id) && !D.wins(other, ours)) return false
    this.docs.set(id, other); this.onDisk(id, raw)
    return !same
  }

  /** Forget a document past keeping (an old tombstone), here and on disk. */
  drop (id) {
    const key = LIST_PREFIX + id
    if (this.storage.getItem(key) === this.seen.get(id)) this.storage.removeItem(key)
    for (const m of [this.docs, this.dirty, this.waiting, this.pushed, this.seen]) m.delete(id)
  }

  /**
   * Run write() (synchronous; it leaves nothing behind when it throws) with the room of the lists if it needs
   * that: full, it drops the spare keys without a copy and runs it again; still full, it takes list keys away, the
   * largest first and each time twice as many, and runs it again. What fits goes back before this returns or throws.
   */
  withRoom (write) {
    try {
      for (let n = 1; ;) {
        try { return write() } catch (err) {
          if (!isQuota(err)) throw err
          if (this.dropSpare()) continue
          if (!this.takeAway(n)) throw err
          n *= 2
        }
      }
    } finally { this.giveBack() }
  }

  // A list is worth more than the notes and the spare keys, but they go for it only when that makes the room.
  instead (key, text) {
    const were = []
    for (const keys of [this.notes(), this.spare]) {
      const there = keys.map(k => [k, this.storage.getItem(k)]).filter(([, v]) => v != null)
      if (!there.length) continue
      were.push(...there)
      for (const [k] of there) this.storage.removeItem(k)
      if (this.write(key, text)) return true
    }
    for (const [k, v] of were) try { this.storage.setItem(k, v) } catch { /* as it would have gone for the library */ }
    return false
  }

  // -> true when there was one to drop
  dropSpare () {
    const there = this.spare.filter(k => this.storage.getItem(k) != null)
    for (const k of there) this.storage.removeItem(k)
    return there.length > 0
  }

  takeAway (n) {
    const s = this.storage
    const keys = []
    for (let i = 0; i < (s.length ?? 0); i++) { const k = s.key(i); if (k?.startsWith(LIST_PREFIX)) keys.push([k, s.getItem(k)]) }
    for (const [k, text] of keys.sort((a, b) => b[1].length - a[1].length).slice(0, n)) { this.aside.set(k, text); s.removeItem(k) }
    return keys.length > 0
  }

  giveBack () {
    for (const [key, text] of [...this.aside].sort((a, b) => a[1].length - b[1].length)) {
      const id = key.slice(LIST_PREFIX.length)
      if (this.storage.getItem(key) == null && !this.write(key, text)) {
        // what this tab does not have in memory (another tab's change, one it cannot read) stays aside for the next try
        if (this.seen.get(id) !== text) continue
        this.lost(id)
      }
      this.aside.delete(key)
      if (this.seen.has(id) ? this.seen.get(id) !== text : !this.dirty.has(id)) this.unread.add(id)
    }
  }
}
