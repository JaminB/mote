// A small document store laid out for localStorage: the library index (library.js) lives here.
//
// localStorage is synchronous, holds strings only and is capped at about 5 MB per origin, and a tab
// can be killed between two setItem calls. So the documents are spread over a few compressed
// segments, and one manifest key says which segments make up the library:
//
//   mote:db:m              manifest: { v, id, b, s: { <bucket>: <gen> }, meta }
//   mote:db:s<bucket>.<gen>  one segment: deflate + base64url of { <doc id>: doc }
//
// A document's bucket is the top `b` bits of its id (ids are info-hashes, so evenly spread), so a
// document stays in its bucket until the bucket count changes, and that only doubles or halves as
// the library grows or shrinks by a lot (bitsFor). Saving one changed document rewrites one segment.
//
// Commit order, so that a torn write never loses the library:
//   1. write every changed segment under a NEW key (a fresh generation; nothing is overwritten)
//   2. write the manifest: the single atomic step that switches to the new segments
//   3. remove the segments the old manifest pointed at
// Killed before 2: the old manifest still names old, untouched segments (the new keys are orphans,
// swept later). Killed after 2: the new library is complete (the old keys are orphans).
// Another tab may commit between our load and our commit: commit re-reads the manifest under a
// cross-tab lock (navigator.locks when the page passes it) and merges that tab's documents first.
import { deflate, inflate, b64uEncode, b64uDecode } from './codec.js'

export const PREFIX = 'mote:db:'
export const MANIFEST = PREFIX + 'm'
export const FORMAT = 3
export const TARGET = 48 * 1024 // JSON characters per segment aimed at (about 8-12 KB once compressed)
export const MAX_BITS = 10
const ORPHAN_AGE = 10 * 60 * 1000 // another tab may be between steps 1 and 2: leave young keys alone
/** Did a write fail because storage is full? By name or code: the classes differ between browsers and versions. */
export const isQuota = err => err?.name === 'QuotaExceededError' || err?.name === 'NS_ERROR_DOM_QUOTA_REACHED' || err?.code === 22 || err?.code === 1014
const te = new TextEncoder(); const td = new TextDecoder()

export const encode = async obj => 'z' + b64uEncode(await deflate(te.encode(JSON.stringify(obj))))
export const decode = async s => JSON.parse(s[0] === 'z' ? td.decode(await inflate(b64uDecode(s.slice(1)))) : s)

// 32 bits of an id: the first 8 hex digits of an info-hash, or FNV-1a of anything else (_cols).
export function idBits (id) {
  if (/^[0-9a-f]{8}/.test(id)) return parseInt(id.slice(0, 8), 16) >>> 0
  let x = 0x811c9dc5
  for (let i = 0; i < id.length; i++) { x ^= id.charCodeAt(i); x = Math.imul(x, 0x01000193) >>> 0 }
  return x >>> 0
}
export const bucketOf = (id, bits) => bits ? idBits(id) >>> (32 - bits) : 0

// The bucket bits for `total` characters of JSON, given the current bits: doubles when segments
// average over twice the target, halves under a quarter of it, so it does not flap around a boundary.
export function bitsFor (total, cur) {
  const ideal = Math.max(0, Math.min(MAX_BITS, Math.ceil(Math.log2(Math.max(1, total / TARGET)))))
  if (total > TARGET * 2 ** cur * 2 || total < TARGET * 2 ** cur / 4) return ideal
  return cur
}

const segKey = (bucket, gen) => PREFIX + 's' + bucket.toString(16) + '.' + gen
const genTime = key => parseInt(key.slice(key.lastIndexOf('.') + 1).split('-')[0], 36)

export class Store {
  /**
   * storage: localStorage or a stand-in. lock(fn): runs fn holding a cross-tab lock (default: none).
   * now, rand: injectable for tests. room(write): runs a commit's writes, and may run them again after
   * making room (playlist-store.js withRoom).
   */
  constructor (storage, { lock = fn => fn(), now = Date.now, rand = Math.random, room = write => write() } = {}) {
    Object.assign(this, { storage, lock, now, rand, room })
    this.docs = new Map()
    this.sizes = new Map()
    this.dirty = new Set() // ids changed since the last commit
    this.gone = new Map() // id -> stamp of the document deleted here since the last commit
    this.base = new Map() // id -> of a changed document, the one on disk (undefined: none)
    this.ver = new Map() // id -> change counter, so a commit clears only the changes it wrote
    this.seq = 0
    this.bits = 0
    this.segs = {} // bucket -> gen
    this.token = null // the manifest id this tab last read or wrote; null: none
    this.total = 0
  }

  get (id) { return this.docs.get(id) }
  ids () { return this.docs.keys() }
  get size () { return this.docs.size }
  put (id, doc) {
    this.was(id)
    const n = JSON.stringify(doc).length
    this.total += n - (this.sizes.get(id) || 0)
    this.sizes.set(id, n)
    this.docs.set(id, doc)
    this.dirty.add(id)
    this.ver.set(id, ++this.seq)
  }
  was (id) { if (!this.dirty.has(id)) this.base.set(id, this.docs.get(id)) }
  /** A change that is not to be saved after all: the document as it is on disk, with nothing left to write for it. */
  back (id) {
    if (!this.dirty.has(id) || !this.base.has(id)) return
    const doc = this.base.get(id)
    if (doc) this.put(id, doc); else this.del(id)
    this.dirty.delete(id); this.gone.delete(id); this.base.delete(id)
  }

  del (id) {
    if (!this.docs.has(id)) return
    this.was(id)
    this.gone.set(id, this.docs.get(id)?.u || 0)
    this.total -= this.sizes.get(id) || 0
    this.sizes.delete(id); this.docs.delete(id)
    this.dirty.add(id)
    this.ver.set(id, ++this.seq)
  }
  // Characters this layout takes in localStorage (manifest + segments).
  bytes () {
    let n = (this.storage.getItem(MANIFEST) || '').length
    for (const [b, g] of Object.entries(this.segs)) n += (this.storage.getItem(segKey(+b, g)) || '').length
    return n
  }

  readManifest () {
    const raw = this.storage.getItem(MANIFEST)
    if (raw == null) return null
    let m
    try { m = JSON.parse(raw) } catch { throw Object.assign(new Error('library index manifest unreadable'), { damaged: true }) }
    if (!m || typeof m !== 'object' || !Number.isFinite(m.v)) throw Object.assign(new Error('library index manifest unreadable'), { damaged: true })
    if (m.v > FORMAT) throw Object.assign(new Error('Library was written by a newer version'), { newer: true })
    return m
  }

  async readSeg (bucket, gen) {
    const raw = this.storage.getItem(segKey(bucket, gen))
    if (raw == null) throw Object.assign(new Error('library segment missing: ' + segKey(bucket, gen)), { damaged: true })
    try { return await decode(raw) } catch { throw Object.assign(new Error('library segment unreadable: ' + segKey(bucket, gen)), { damaged: true }) }
  }

  /** -> the manifest's meta, or null when there is no library. Throws { newer } or { damaged }. */
  async load () {
    for (let attempt = 0; ; attempt++) {
      const m = this.readManifest()
      this.docs = new Map(); this.sizes = new Map(); this.dirty = new Set(); this.gone = new Map(); this.ver = new Map(); this.total = 0
      if (!m) { this.token = null; this.bits = 0; this.segs = {}; return null }
      try {
        for (const [b, g] of Object.entries(m.s || {})) {
          const docs = await this.readSeg(+b, g)
          for (const [id, doc] of Object.entries(docs)) { this.put(id, doc) }
        }
      } catch (err) {
        // another tab committed while we read and removed a segment we had yet to read: that is a
        // normal save, not damage, so read its manifest instead
        const now = (() => { try { return this.readManifest() } catch { return null } })()
        if (err.damaged && attempt < 3 && now && now.id !== m.id) continue
        throw err
      }
      return this.loaded(m)
    }
  }

  loaded (m) {
    this.dirty.clear(); this.gone.clear(); this.base.clear()
    this.bits = m.b || 0; this.segs = { ...m.s }; this.token = m.id
    return m.meta || {}
  }

  /**
   * Another tab committed: merge its documents into ours. Our uncommitted documents win unless
   * theirs is newer by `u`; everything else becomes theirs. -> [[id, doc | null]] that changed here.
   */
  async merge (m) {
    const changed = []
    const sameBits = (m.b || 0) === this.bits
    const theirs = new Map(); const read = new Set()
    for (const [b, g] of Object.entries(m.s || {})) {
      if (sameBits && this.segs[b] === g) continue
      read.add(+b)
      for (const [id, doc] of Object.entries(await this.readSeg(+b, g))) theirs.set(id, doc)
    }
    // buckets that are gone in theirs and were not empty here: emptied by the other tab
    if (sameBits) for (const b of Object.keys(this.segs)) if (!(b in (m.s || {}))) read.add(+b)
    const touched = [...this.docs.keys()].filter(id => !sameBits || read.has(bucketOf(id, this.bits)))
    for (const id of new Set([...theirs.keys(), ...touched])) {
      const ours = this.docs.get(id); const th = theirs.get(id)
      const mine = this.dirty.has(id)
      const base = ours ? ours.u || 0 : this.gone.get(id) ?? 0 // a deletion here beats only what it deleted
      const keep = mine && !(th && (th.u || 0) > base) ? ours : th
      const same = (x, y) => x === y || (!!x && !!y && JSON.stringify(x) === JSON.stringify(y))
      if (!same(keep, ours)) {
        if (keep) this.put(id, keep); else this.del(id)
        changed.push([id, keep || null])
      }
      if (same(keep, th)) { this.dirty.delete(id); this.base.delete(id) } else { this.dirty.add(id); this.base.set(id, th) }
    }
    this.bits = m.b || 0; this.segs = { ...m.s }; this.token = m.id
    return changed
  }

  /** Re-read after another tab's commit (the page calls this on a storage event). */
  async refresh () {
    const m = this.readManifest()
    if (!m || m.id === this.token) return []
    return this.merge(m)
  }

  // Remove segment keys no manifest names, once they are old enough not to belong to a commit in
  // progress in another tab. Needs storage.length / storage.key (localStorage has them).
  sweep () {
    const s = this.storage
    if (typeof s.key !== 'function') return 0
    const live = new Set(Object.entries(this.segs).map(([b, g]) => segKey(+b, g)))
    const dead = []
    for (let i = 0; i < s.length; i++) {
      const k = s.key(i)
      if (k && k.startsWith(PREFIX + 's') && !live.has(k) && this.now() - genTime(k) > ORPHAN_AGE) dead.push(k)
    }
    for (const k of dead) s.removeItem(k)
    return dead.length
  }

  /**
   * Write every change. meta: the manifest's meta (prefs), or a function that makes it of the one stored now (undefined: none). -> [[id, doc | null]] merged in from
   * another tab on the way, also as `merged` on what it throws. Throws (with nothing changed in storage)
   * when it cannot be written; { quota: true } when storage is full.
   * only: ids, whose segments alone are written (what else changed in them goes along).
   */
  async commit (meta = {}, { all = false, only = null } = {}) {
    let merged = []
    return this.lock(async () => {
      for (let attempt = 0; ; attempt++) {
        const cur = this.readManifest()
        if (cur && cur.id !== this.token) merged = merged.concat(await this.merge(cur))
        else if (!cur && this.token) { this.token = null; this.segs = {}; all = true } // manifest gone: write everything
        const bits = only ? this.bits : bitsFor(this.total, this.bits)
        const rebucket = all || bits !== this.bits
        const buckets = new Set(rebucket ? [] : [...(only ?? this.dirty)].map(id => bucketOf(id, bits)))
        const members = new Map()
        for (const id of this.docs.keys()) {
          const b = bucketOf(id, bits)
          if (rebucket || buckets.has(b)) { if (!members.has(b)) members.set(b, {}); members.get(b)[id] = this.docs.get(id); buckets.add(b) }
        }
        // what this commit writes: a change made while it compresses stays pending for the next
        const snap = new Map([...this.dirty].filter(id => rebucket || buckets.has(bucketOf(id, bits))).map(id => [id, [this.ver.get(id), this.docs.get(id)]]))
        const gen = this.now().toString(36) + '-' + Math.floor(this.rand() * 36 ** 4).toString(36)
        const writes = []
        for (const b of buckets) if (members.has(b)) writes.push([b, segKey(b, gen), await encode(members.get(b))])
        // without a real lock another tab may have committed while we compressed: start again
        const again = this.readManifest()
        if ((again?.id ?? null) !== (cur?.id ?? null)) {
          if (attempt < 3) continue
          throw Object.assign(new Error('library index busy in another tab'), { busy: true }) // retried on the next save
        }
        const segs = rebucket ? {} : { ...this.segs }
        const old = []
        for (const b of buckets) { if (!rebucket && this.segs[b] != null) old.push(segKey(b, this.segs[b])); delete segs[b] }
        if (rebucket) for (const [b, g] of Object.entries(this.segs)) old.push(segKey(+b, g))
        for (const [b] of writes) segs[b] = gen
        const id = gen
        const manifest = JSON.stringify({ v: FORMAT, id, b: bits, s: segs, meta: typeof meta === 'function' ? meta(cur?.meta) : meta })
        const write = () => {
          const written = []
          try {
            for (const [, k, v] of writes) { this.storage.setItem(k, v); written.push(k) }
            this.storage.setItem(MANIFEST, manifest) // the commit point
          } catch (err) {
            for (const k of written) { try { this.storage.removeItem(k) } catch { /* best effort */ } }
            throw err
          }
          for (const k of old) { try { this.storage.removeItem(k) } catch { /* swept later */ } }
        }
        try { this.room(write) } catch (err) {
          // an error of our own: the browser's may be of a class whose `quota` cannot be set (Chrome 138)
          throw isQuota(err) ? Object.assign(new Error('library index: storage is full', { cause: err }), { quota: true }) : err
        }
        this.bits = bits; this.segs = segs; this.token = id
        for (const [k, [v, doc]] of snap) if (this.ver.get(k) === v) { this.dirty.delete(k); this.gone.delete(k); this.base.delete(k) } else this.base.set(k, doc)
        return merged
      }
    }).catch(err => { throw Object.assign(err, { merged }) })
  }
}
