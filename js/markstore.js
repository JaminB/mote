// Where the documents of bookmarks.js are kept: the store `marks` of the page's database, all of them in memory while
// the page runs (progress and sync read them at once).
//
//   <id>    a document, this browser's own or another's
//   _mine   { m: { '<40 hex>:<index>': id }, t }: which are this browser's own, and when its last sync finished (ms). Never synced
//
// Nothing is written, and no document begun, before the store was read: a slow start would begin a second document for this
// browser. Every change is one transaction that reads what is stored, joins it with the change and writes; so two tabs, a page
// that closed in the middle and an older copy from the bridge lose nothing. Without the database all of it is in memory only.
//
// Another browser's document is only ever replaced by a newer one of its own. This browser's own is never replaced: what
// arrives under its id is joined into it.
import * as D from './docs.js'
import { cleanMarks, joinSame, newMarks, readTogether, afterOthers, fileOf, toFile, takeFile, MARK_LIMITS } from './bookmarks.js'

export const MARKS = 'marks'
export const TEXTS = 'texts' // bookplace.js writeText: what was worked out about a book, in this browser only
export const TEXTS_MAX = 300
export const MINE = '_mine'
const NOTE = 'mote:marks-late:' // localStorage: what a page that is going still had to write; gone at the next start
const SYNCED_EVERY = 600000
const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v)
const same = (a, b) => D.canon({ ...a, u: 0 }) === D.canon({ ...b, u: 0 })
const keyOf = ({ b, i }) => b + ':' + i

/**
 * backend: idb.js's, or null. storage: localStorage. channel: a BroadcastChannel, or null. onStamp(id, kind): a document of this
 * browser changed (for sync.js). onChange(): what is read here may be another. onFail(err): a change could not be stored.
 */
export function createMarkStore ({ backend = null, storage = null, channel = null, now = Date.now, onStamp = () => {}, onChange = () => {}, onFail = () => {} } = {}) {
  let docs = new Map() // id -> clean document
  const later = new Map() // id -> a document of a later form: kept and sent on as it is
  let mine = new Map() // file -> id
  let syncedAt = 0
  let ready = false
  let durable = !!backend
  const unsaved = new Set() // ids of own documents not stored as they are here
  const note = NOTE + Math.random().toString(36).slice(2)
  let noted = false
  let work = Promise.resolve()

  const isMine = id => [...mine.values()].includes(id)
  const ownOf = file => docs.get(mine.get(keyOf(file)))
  const ofFile = key => [...docs.values()].filter(d => fileOf(d) === key)
  const isLater = d => isObj(d) && D.isMarksId(d.h) && Number.isInteger(d.k) && d.k > 1 && !d.x && JSON.stringify(d).length <= MARK_LIMITS.refuse
  const serial = fn => { work = work.then(fn, fn); return work }
  const mineRecord = was => ({ m: { ...(isObj(was?.m) ? was.m : {}), ...Object.fromEntries(mine) }, t: Math.max(syncedAt, Number.isFinite(was?.t) ? was.t : 0) })
  const tell = ids => { try { channel?.postMessage({ ids }) } catch { /* closed */ } }
  const failed = err => { durable = false; onFail(err) }

  function takeMine (r) {
    if (!isObj(r)) return
    for (const [k, id] of Object.entries(isObj(r.m) ? r.m : {})) if (/^[0-9a-f]{40}:\d{1,6}$/.test(k) && D.isMarksId(id)) mine.set(k, id)
    if (Number.isFinite(r.t) && r.t <= now()) syncedAt = Math.max(syncedAt, r.t)
  }

  // a document that is stored, or comes from elsewhere, next to the one in memory. -> did memory change?
  function take (got) {
    const d = cleanMarks(got, now())
    if (!d) {
      if (!isLater(got) || !D.wins(got, later.get(got.h))) return false
      later.set(got.h, got)
      return true
    }
    const had = docs.get(d.h)
    const next = had && isMine(d.h) ? joinSame(had, d) : D.wins(d, had) ? d : had
    if (had && D.canon(had) === D.canon(next)) return false
    docs.set(d.h, next)
    return true
  }

  /** Writes own document `id`, joined with what is stored by then. Another tab may have begun one for the same file: then that one is ours. */
  async function store (id) {
    if (!backend) { unsaved.delete(id); return }
    const before = docs.get(id)
    if (!before) { unsaved.delete(id); return }
    const key = fileOf(before)
    let out
    try {
      out = await backend.tx([MARKS], 'readwrite', async t => {
        const record = await t.get(MARKS, MINE)
        const kept = isObj(record?.m) && D.isMarksId(record.m[key]) ? record.m[key] : id
        const was = cleanMarks(await t.get(MARKS, kept), now())
        const ours = { ...before, h: kept }
        // what others took away, and entries past keeping, are still in the stored one
        let next = was ? afterOthers(joinSame(was, ours), [...docs.values()].filter(d => d.h !== id && d.h !== kept), { now: now(), synced: syncedAt }) : ours
        if (was && !same(next, ours)) next = { ...next, u: D.stamp(Math.max(was.u, ours.u), now()) }
        await t.put(MARKS, kept, next)
        mine.set(key, kept)
        await t.put(MARKS, MINE, mineRecord(record))
        return next
      })
    } catch (err) { failed(err); return }
    durable = true
    const here = docs.get(id)
    if (out.h !== id) { docs.delete(id); unsaved.delete(id) }
    const next = here === before ? out : joinSame(out, { ...here, h: out.h })
    docs.set(out.h, next)
    if (here === before) unsaved.delete(out.h); else { unsaved.add(out.h); serial(() => store(out.h)) }
    if (!unsaved.size && noted) { storage?.removeItem(note); noted = false }
    tell([out.h])
    if (out.h !== id || !same(out, before)) { onStamp(out.h, 'normal'); onChange() }
  }

  /** Others' documents, each only over an older one. */
  function storeOthers (list) {
    if (!backend || !list.length) return
    serial(async () => {
      try {
        await backend.tx([MARKS], 'readwrite', async t => {
          const were = await Promise.all(list.map(d => t.get(MARKS, d.h)))
          await Promise.all(list.map((d, i) => D.wins(d, were[i]) ? t.put(MARKS, d.h, d) : null))
        })
        tell(list.map(d => d.h))
      } catch (err) { failed(err) }
    })
  }

  function settle (doc, was, { stamped = false } = {}) {
    const next = stamped ? doc : { ...doc, u: D.stamp(was?.u, now()) }
    docs.set(next.h, next)
    unsaved.add(next.h)
    serial(() => store(next.h))
    if (!stamped) onStamp(next.h, D.changeKind(was ?? null, next) ?? 'normal')
    onChange()
    return next
  }

  // what others took away goes out of this browser's own documents too
  function follow (keys) {
    const all = [...docs.values()]
    for (const key of keys) {
      const own = docs.get(mine.get(key))
      if (!own) continue
      const next = afterOthers(own, all, { now: now(), synced: syncedAt })
      if (!same(next, own)) settle(next, own)
    }
  }

  return {
    get ready () { return ready },
    /** Is what is changed here kept after the page closes? */
    get durable () { return durable },

    /**
     * Reads the store, and takes over what pages before this one left. moved: documents an older page keeps in the library's
     * index. opened: the database, where it was not open yet when this was made.
     */
    async load (moved = [], opened = backend) {
      backend = opened
      durable = !!backend
      if (backend) {
        try {
          const all = await backend.tx([MARKS], 'readonly', async t => {
            const keys = await t.keys(MARKS)
            return Promise.all(keys.map(k => t.get(MARKS, k).then(v => [k, v])))
          })
          takeMine(all.find(([k]) => k === MINE)?.[1])
          for (const [k, v] of all) if (v?.h === k) take(v)
        } catch (err) { failed(err) }
      }
      ready = true
      const late = []
      for (let i = 0; i < (storage?.length ?? 0); i++) { const k = storage.key(i); if (k?.startsWith(NOTE)) late.push([k, storage.getItem(k)]) }
      for (const [key, raw] of late) {
        let list = []
        try { list = JSON.parse(raw) } catch { /* damaged: it goes */ }
        for (const got of Array.isArray(list) ? list : []) {
          const d = cleanMarks(got, now())
          if (!d) continue
          const id = mine.get(fileOf(d)) ?? d.h
          mine.set(fileOf(d), id)
          const was = docs.get(id)
          const next = was ? joinSame(was, { ...d, h: id }) : d
          if (!was || !same(was, next)) settle(next, was)
        }
        serial(() => { if (!unsaved.size && storage.getItem(key) === raw) storage.removeItem(key) })
      }
      const old = moved.filter(d => take(d)).map(d => docs.get(d.h) ?? later.get(d.h))
      for (const d of old.filter(d => isMine(d.h))) { unsaved.add(d.h); serial(() => store(d.h)) }
      storeOthers(old.filter(d => !isMine(d.h)))
      follow(mine.keys())
      await work
    },

    /** What a BroadcastChannel brought: another tab wrote these. */
    async heard ({ ids } = {}) {
      if (!ready || !backend || !Array.isArray(ids)) return
      await serial(async () => {
        try {
          const all = await backend.tx([MARKS], 'readonly', t => Promise.all([MINE, ...ids.filter(D.isMarksId)].map(k => t.get(MARKS, k))))
          takeMine(all[0])
          if (all.slice(1).filter(Boolean).filter(take).length) onChange()
        } catch { /* read at the next start */ }
      })
    },

    /** Everything known about a file, of all browsers; null when there is no document. */
    read (file) {
      const all = ofFile(keyOf(file))
      return all.length ? readTogether(all, mine.get(keyOf(file)) ?? null) : null
    },
    /** What is known of other files with the same words. */
    copies (file, f) {
      const keys = new Set([...docs.values()].filter(d => f && d.f === f).map(fileOf))
      keys.delete(keyOf(file))
      return [...keys].map(k => readTogether(ofFile(k), mine.get(k) ?? null))
    },

    /**
     * Changes this browser's own document for a file, and begins one if there is none. change(doc) -> the next one, or null:
     * nothing. It is in force at once and stored right after. -> the document, or null before the store was read.
     */
    change (file, change) {
      if (!ready) return null
      const was = ownOf(file)
      const doc = was ?? newMarks({ b: file.b, i: file.i })
      const next = change(doc)
      if (!next || (was && same(next, was))) return was ?? null
      mine.set(keyOf(file), next.h)
      return settle(next, was)
    },

    /** The page goes away: what is not stored yet is written down at once. */
    leave () {
      if (!unsaved.size || !storage) return
      try { storage.setItem(note, JSON.stringify([...unsaved].map(id => docs.get(id)).filter(Boolean))); noted = true } catch { /* full */ }
    },
    /** All that waits is stored. */
    settled: async () => { let w; do { w = work; await w } while (w !== work) },

    /* ---- for sync.js ---- */
    syncDocs: () => ready ? [...docs.values(), ...later.values()].filter(d => d.u > 0) : [],
    wireDoc: id => docs.get(id) ?? later.get(id) ?? null,
    applyRemote (list, sent = null) {
      const applied = []; const refused = []
      if (!ready) return { applied, refused }
      const files = new Set()
      const others = []
      for (const got of list) {
        const had = docs.get(got.h) ?? later.get(got.h)
        const answer = !!sent?.has(got.h) && (had?.u ?? null) === sent.get(got.h)
        if (isMine(got.h) && docs.has(got.h)) {
          // the same again, perhaps with a stamp the bridge held to its clock
          if (same(got, had)) { if (answer || got.u > had.u) settle({ ...had, u: got.u }, had, { stamped: true }); continue }
          const d = cleanMarks(got, now())
          const next = d && joinSame(had, d)
          if (!next || same(next, had)) { // what is here has all of it, and more: it goes out again
            refused.push(got.h)
            if (!(had.u > got.u)) settle({ ...had, u: D.stamp(got.u, now()) }, had, { stamped: true })
            onStamp(got.h, 'normal')
            continue
          }
          if (same(next, d)) settle({ ...next, u: d.u }, had, { stamped: true }); else settle({ ...next, u: Math.max(next.u, d.u) }, { ...had, u: Math.max(had.u, d.u) })
          applied.push(got.h); files.add(fileOf(next))
          continue
        }
        const d = cleanMarks(got, now()) ?? (isLater(got) ? got : null)
        if (!d) { if (had) refused.push(got.h); continue }
        if (!answer && !D.wins(d, had)) { if (had && !same(had, d)) refused.push(got.h); continue }
        if (had && D.canon(had) === D.canon(d)) continue
        if (d.k === 1) { docs.set(d.h, d); files.add(fileOf(d)) } else later.set(d.h, d)
        others.push(d); applied.push(d.h)
      }
      storeOthers(others)
      follow(files)
      if (applied.length) onChange()
      return { applied, refused }
    },
    /** A sync has finished, with nothing of this browser left to send. */
    synced (at) {
      if (!ready || at - syncedAt < SYNCED_EVERY) return
      syncedAt = at
      follow(mine.keys())
      if (backend) serial(() => backend.tx([MARKS], 'readwrite', async t => { await t.put(MARKS, MINE, mineRecord(await t.get(MARKS, MINE))) }).catch(() => {}))
    },

    /* ---- for the library file ---- */
    toFile: () => [...new Set([...docs.values()].map(fileOf))].sort().map(k => { const [b, i] = k.split(':'); return toFile({ b, i: +i, ...readTogether(ofFile(k), mine.get(k) ?? null) }) }).filter(Boolean),
    /** Entries of a library file (cleaned by fromFile). -> how many books they changed something for. */
    fromFile (rows) {
      let n = 0
      for (const e of rows) {
        const was = ownOf(e)
        const next = this.change(e, d => takeFile(d, e, this.read(e), now()))
        if (next && next !== was) n++
      }
      return n
    }
  }
}

/** library.js for sync.js, with these documents beside the library's. */
export function withMarks (lib, marks) {
  return {
    ...lib,
    syncDocs: () => [...lib.syncDocs(), ...marks.syncDocs().map(D.wire)],
    wireDoc: id => { const d = D.isMarksId(id) ? marks.wireDoc(id) : lib.wireDoc(id); return d && D.wire(d) },
    applyRemote (docs, sent = null) {
      const list = Array.isArray(docs) ? docs : []
      const out = lib.applyRemote(list.filter(d => !D.isMarksId(d?.h)), sent)
      if (lib.status().readOnly) return out
      const r = marks.applyRemote(list.filter(d => D.isMarksId(d?.h)), sent)
      return { ...out, applied: [...out.applied, ...r.applied], refused: [...(out.refused ?? []), ...r.refused] }
    }
  }
}

/** The store `texts`: read(key), write(key, record). At most TEXTS_MAX records, the oldest go; what fails is worked out again. */
export const createTexts = (backend, max = TEXTS_MAX) => ({
  read: async key => { try { return await backend?.get(TEXTS, key) ?? null } catch { return null } },
  async write (key, record) {
    if (!backend || !record) return
    try {
      await backend.tx([TEXTS], 'readwrite', async t => {
        const keys = (await t.keys(TEXTS)).filter(k => k !== key)
        if (keys.length >= max) {
          const ages = await Promise.all(keys.map(k => t.get(TEXTS, k).then(r => [k, r?.at ?? 0])))
          for (const [k] of ages.sort((a, b) => a[1] - b[1]).slice(0, keys.length - max + 1)) await t.del(TEXTS, k)
        }
        await t.put(TEXTS, key, record)
      })
    } catch { /* full, or closed */ }
  }
})
