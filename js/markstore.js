// Where the documents of bookmarks.js are kept: the store `marks` of the page's database, all of them in memory while
// the page runs (progress and sync read them at once).
//
//   <id>    a document, this browser's own or another's
//   _mine   { m: { '<40 hex>:<index>': id }, o: { <the same>: [id, …] }, t }: which are this browser's own now, all it wrote under
//           (the last KEPT of each book, whatever their form), and when its last sync finished (ms). Never synced. An own document
//           goes to the bridge only once its id is in here: without the database it would be another one at every start, for ever
//
// Nothing is written, and no document begun, before the store was read: a slow start would begin a second document for this
// browser. Every change is one transaction that reads what is stored, joins it with the change and writes; so two tabs, a page
// that closed in the middle and an older copy from the bridge lose nothing. Without the database all of it is in memory only.
//
// Another browser's document is only ever replaced by a newer one of its own. This browser's own is never replaced: what
// arrives under its id is joined into it. And NOTHING THIS PAGE CANNOT READ IS EVER WRITTEN OVER: where this browser's own
// document was written by a later version (an old tab, a page that went back a version), or is unreadable for any other reason,
// it stays as it is, and what is changed here goes into a new document, which `_mine` names from then on.
import * as D from './docs.js'
import { cleanMarks, joinSame, newMarks, marksId, bytesOf, readTogether, afterOthers, fileOf, toFile, takeFile, MARK_LIMITS } from './bookmarks.js'

export const MARKS = 'marks'
export const TEXTS = 'texts' // bookplace.js writeText: what was worked out about a book, in this browser only
export const TEXTS_MAX = 300
export const MINE = '_mine'
const NOTE = 'mote:marks-late:' // localStorage: what a page that is going still had to write; gone at the next start
const SYNCED_EVERY = 600000
const KEPT = 8
const AHEAD = MARK_LIMITS.ahead
const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v)
const same = (a, b) => D.canon({ ...a, u: 0 }) === D.canon({ ...b, u: 0 })
const keyOf = ({ b, i }) => b + ':' + i

/**
 * backend: idb.js's, or null. storage: localStorage. channel: a BroadcastChannel, or null. onStamp(id, kind): a document of this
 * browser changed (for sync.js). onChange(): what is read here may be another. onFail(err): a change could not be stored.
 */
export function createMarkStore ({ backend = null, storage = null, channel = null, now = Date.now, onStamp = () => {}, onChange = () => {}, onFail = () => {} } = {}) {
  const docs = new Map() // id -> clean document
  const files = new Map() // file -> the ids of the documents about it
  const later = new Map() // id -> a document of a later form: kept and sent on as it is. Never in `docs` as well
  const mine = new Map() // file -> id
  const fileOfMine = new Map() // id -> file, the same the other way round
  const left = new Set() // ids this browser wrote under and does no more (moveOn)
  const former = new Map() // file -> ids this browser wrote under before (`o`)
  const begun = new Set() // own ids that are not in `_mine` yet
  const lowered = new Map() // own id -> the stamp the bridge held it to. Its times are held to that here too
  let syncedAt = 0
  let ready = false
  let durable = !!backend
  const unsaved = new Set() // ids of own documents not stored as they are here
  const note = NOTE + Math.random().toString(36).slice(2)
  let noted = false
  let work = Promise.resolve()

  const isMine = id => fileOfMine.has(id)
  const goes = id => !begun.has(id)
  // A document as it reads now: the clock may have been put right, or the bridge heard from, since it was taken in
  function current (d) {
    const u = Math.min(d.u, lowered.get(d.h) ?? d.u)
    return u < d.u || u > now() + AHEAD ? { ...(cleanMarks({ ...d, u }, now()) ?? d), u: d.u } : d
  }
  const join = (a, b) => joinSame(current(a), current(b))
  const ownOf = file => { const d = docs.get(mine.get(keyOf(file))); return d && current(d) }
  const ofFile = key => Array.from(files.get(key) ?? [], id => current(docs.get(id)))
  const isLater = d => isObj(d) && D.isMarksId(d.h) && Number.isInteger(d.k) && d.k > 1 && !d.x && bytesOf(d) <= MARK_LIMITS.refuse
  function forget (id) {
    const ids = docs.has(id) && files.get(fileOf(docs.get(id)))
    if (!ids) return
    ids.delete(id)
    docs.delete(id)
  }
  function hold (got) {
    const d = cleanMarks(got, now()) ?? got
    forget(d.h)
    later.delete(d.h)
    docs.set(d.h, d)
    if (!files.has(fileOf(d))) files.set(fileOf(d), new Set())
    files.get(fileOf(d)).add(d.h)
    return d
  }
  function claim (key, id) { fileOfMine.delete(mine.get(key)); mine.set(key, id); fileOfMine.set(id, key) }
  // Another browser writes its own document alone, so the bridge's word on it holds over a stamp of a wrong clock
  const takes = (d, had) => D.wins(d, had) || (had.u > now() + AHEAD && d.u <= now() + AHEAD)

  /** This browser's own document goes on under a new id, and the old one stays where it is, as if another browser had made it. */
  function moveOn (was) {
    const d = { ...current(was), h: marksId() }
    begun.add(d.h)
    claim(fileOf(d), d.h)
    left.add(was.h)
    unsaved.delete(was.h)
    settle(d, null)
  }
  /** A document of a later form is there. What this page has under its id is from before it, and goes on by itself. */
  function holdLater (got) {
    const had = docs.get(got.h)
    forget(got.h)
    later.set(got.h, got)
    if (had && isMine(got.h)) moveOn(had)
  }
  const serial = fn => { work = work.then(fn, fn); return work }
  // add: what this write changes. Another tab may have moved on with other books since this one read the record
  function mineRecord (was, key = null, id = null) {
    const out = { ...(isObj(was) ? was : {}), m: isObj(was?.m) ? was.m : {}, t: Math.max(syncedAt, Number.isFinite(was?.t) ? was.t : 0) }
    if (!key) return out
    const old = [...formerIn(was, key), out.m[key]].filter(h => D.isMarksId(h) && h !== id)
    return { ...out, m: { ...out.m, [key]: id }, o: { ...(isObj(was?.o) ? was.o : {}), [key]: [...new Set(old), id].slice(-KEPT) } }
  }
  const formerIn = (r, key) => { const l = isObj(r?.o) ? r.o[key] : null; return Array.isArray(l) ? l.filter(D.isMarksId) : [] }
  const tell = ids => { try { channel?.postMessage({ ids, held: Object.fromEntries(ids.filter(h => lowered.has(h)).map(h => [h, lowered.get(h)])) }) } catch { /* closed */ } }
  const failed = err => { durable = false; onFail(err) }

  function takeMine (r) {
    if (!isObj(r)) return
    for (const [k, id] of Object.entries(isObj(r.m) ? r.m : {})) if (/^[0-9a-f]{40}:\d{1,6}$/.test(k) && D.isMarksId(id)) { claim(k, id); former.set(k, formerIn(r, k)) }
    if (Number.isFinite(r.t) && r.t <= now()) syncedAt = Math.max(syncedAt, r.t)
  }

  const sane = d => d.u <= now() + AHEAD
  // Where this browser's own document is one this page cannot read, it goes on in the newest it can read of those it wrote before
  function goOn () {
    for (const [key, id] of [...mine]) {
      if (docs.has(id)) continue
      const old = (former.get(key) ?? []).map(h => docs.get(h)).filter(d => d && !left.has(d.h) && fileOf(d) === key && sane(d)).sort((a, b) => b.u - a.u)[0]
      if (old) claim(key, old.h)
    }
  }

  // a document that is stored, or comes from elsewhere, next to the one in memory. -> did memory change?
  function take (got) {
    const d = cleanMarks(got, now())
    if (!d) {
      if (!isLater(got) || !D.wins(got, later.get(got.h))) return false
      holdLater(got)
      return true
    }
    if (later.has(d.h) && !D.wins(d, later.get(d.h))) return false
    const had = docs.get(d.h)
    const next = had && isMine(d.h) ? join(had, d) : takes(d, had ?? null) ? d : had
    if (had && D.canon(had) === D.canon(next)) return false
    hold(next)
    return true
  }

  /** Writes own document `id`, joined with what is stored by then. Another tab may have begun one for the same file: then that one is ours. */
  async function store (id) {
    if (!backend) { unsaved.delete(id); return }
    const before = docs.get(id)
    if (!before) { unsaved.delete(id); return }
    const key = fileOf(before)
    let out
    const found = [] // of a later form, met on the way
    try {
      out = await backend.tx([MARKS], 'readwrite', async t => {
        const record = await t.get(MARKS, MINE)
        let kept = null; let was = null
        const named = isObj(record?.m) ? record.m[key] : null
        // the first that is free, or holds what this page can read
        for (const h of [named, ...(begun.has(id) ? formerIn(record, key).reverse() : []), id, marksId()]) {
          if (!D.isMarksId(h) || left.has(h) || later.has(h)) continue
          const there = await t.get(MARKS, h)
          was = cleanMarks(there, now())
          if (was && h !== named && h !== id && !sane(was)) continue
          if (was ? fileOf(was) === key : there === undefined) { kept = h; break }
          if (isLater(there)) found.push(there)
        }
        const ours = { ...current(before), h: kept }
        // what others took away, and entries past keeping, are still in the stored one
        let next = was ? afterOthers(join(was, ours), ofFile(key).filter(d => d.h !== id && d.h !== kept), { now: now(), synced: syncedAt }) : ours
        if (was && !same(next, ours)) next = { ...next, u: D.stamp(Math.max(was.u, ours.u), now()) }
        next = cleanMarks(next, now()) ?? next
        await t.put(MARKS, kept, next)
        await t.put(MARKS, MINE, mineRecord(record, key, kept))
        return next
      })
    } catch (err) { failed(err); return }
    durable = true
    const here = docs.get(id)
    if (left.has(out.h)) return // it moved on while this was written
    claim(key, out.h)
    const fresh = begun.delete(out.h)
    if (out.h !== id) { forget(id); unsaved.delete(id) }
    const next = here === before ? out : join(out, { ...current(here), h: out.h })
    hold(next)
    for (const d of found) { forget(d.h); later.set(d.h, d) }
    if (here === before) unsaved.delete(out.h); else { unsaved.add(out.h); serial(() => store(out.h)) }
    if (!unsaved.size && noted) { storage?.removeItem(note); noted = false }
    tell([out.h])
    if (fresh || out.h !== id || !same(out, before)) { onStamp(out.h, 'normal'); onChange() }
  }

  /** Others' documents, each only over an older one. */
  function storeOthers (list) {
    if (!backend || !list.length) return
    serial(async () => {
      try {
        await backend.tx([MARKS], 'readwrite', async t => {
          const were = await Promise.all(list.map(d => t.get(MARKS, d.h)))
          await Promise.all(list.map((d, i) => !were[i] || takes(d, were[i]) || (d.k > 1 && !(were[i].k > 1)) ? t.put(MARKS, d.h, d) : null))
        })
        tell(list.map(d => d.h))
      } catch (err) { failed(err) }
    })
  }

  function settle (doc, was, { stamped = false } = {}) {
    const next = hold(stamped ? doc : { ...doc, u: D.stamp(was?.u, now()) })
    unsaved.add(next.h)
    serial(() => store(next.h))
    if (!stamped && goes(next.h)) onStamp(next.h, D.changeKind(was ?? null, next) ?? 'normal')
    onChange()
    return next
  }

  // what others took away goes out of this browser's own documents too
  function follow (keys) {
    for (const key of [...keys]) {
      const own = docs.has(mine.get(key)) ? current(docs.get(mine.get(key))) : null
      if (!own) continue
      const next = afterOthers(own, ofFile(key), { now: now(), synced: syncedAt })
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
          goOn()
          // a time that does not count is taken out of what is stored, before a year makes it look right
          for (const [k, v] of all) if (isMine(k) && docs.has(k) && v?.h === k && !same(v, docs.get(k))) { unsaved.add(k); serial(() => store(k)) }
        } catch (err) { failed(err) }
      }
      ready = true
      const late = []
      for (let i = 0; i < (storage?.length ?? 0); i++) { const k = storage.key(i); if (k?.startsWith(NOTE)) late.push([k, storage.getItem(k)]) }
      for (const [key, raw] of late) {
        let list = []
        let foreign = false // a later version left it: it waits for that version
        try { list = JSON.parse(raw) } catch { /* damaged: it goes */ }
        for (const got of Array.isArray(list) ? list : []) {
          const d = cleanMarks(got, now())
          if (!d) { if (isLater(got)) foreign = true; continue }
          let id = mine.get(fileOf(d)) ?? d.h
          if (later.has(id)) id = later.has(d.h) ? marksId() : d.h
          if (!docs.has(id)) begun.add(id)
          claim(fileOf(d), id)
          const was = docs.get(id)
          const next = was ? join(was, { ...d, h: id }) : { ...d, h: id }
          if (!was || !same(was, next)) settle(next, was)
        }
        if (!foreign) serial(() => { if (!unsaved.size && storage.getItem(key) === raw) storage.removeItem(key) })
      }
      const old = moved.filter(d => take(d)).map(d => docs.get(d.h) ?? later.get(d.h))
      for (const d of old.filter(d => d.k === 1 && isMine(d.h))) { unsaved.add(d.h); serial(() => store(d.h)) }
      storeOthers(old.filter(d => d.k !== 1 || !isMine(d.h)))
      follow(mine.keys())
      await work
    },

    /** What a BroadcastChannel brought: another tab wrote these. */
    async heard ({ ids, held } = {}) {
      if (isObj(held)) for (const [h, u] of Object.entries(held)) if (D.isMarksId(h) && Number.isFinite(u)) lowered.set(h, u)
      if (!ready || !backend || !Array.isArray(ids)) return
      await serial(async () => {
        try {
          const all = await backend.tx([MARKS], 'readonly', t => Promise.all([MINE, ...ids.filter(D.isMarksId)].map(k => t.get(MARKS, k))))
          takeMine(all[0])
          const news = all.slice(1).filter(Boolean).filter(take).length
          goOn()
          if (news) onChange()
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
     * Changes this browser's own document for a file, and begins one if there is none. change(doc, seen) -> the next one, or null:
     * nothing. seen: read(file), for bookmarks.js: a change is made later than what it changes. It is in force at once and stored right after. -> the document, or null before the store was read.
     */
    change (file, change) {
      if (!ready) return null
      const was = ownOf(file)
      const doc = was ?? newMarks({ b: file.b, i: file.i })
      const next = change(doc, this.read(file))
      if (!next || (was && same(next, was))) return was ?? null
      if (!was) begun.add(next.h)
      claim(keyOf(file), next.h)
      return settle(next, was)
    },

    /** The page goes away: what is not stored yet is written down at once. */
    leave () {
      if (!unsaved.size || !storage) return
      try { storage.setItem(note, JSON.stringify([...unsaved].map(id => docs.get(id)).filter(Boolean).map(current))); noted = true } catch { /* full */ }
    },
    /** All that waits is stored. */
    settled: async () => { let w; do { w = work; await w } while (w !== work) },
    /** Is what was changed for this file stored? A promise, once the writing is over: false where it failed, or there is no database. */
    async kept (file) { await this.settled(); return !!backend && !unsaved.has(mine.get(keyOf(file))) },
    /** Every file with a document, as read() gives it, with { b, i }. */
    files: () => [...files.keys()].filter(k => files.get(k).size).sort().map(k => { const [b, i] = k.split(':'); return { b, i: +i, ...readTogether(ofFile(k), mine.get(k) ?? null) } }),

    /* ---- for sync.js ---- */
    syncDocs: () => ready ? [...docs.values(), ...later.values()].filter(d => d.u > 0 && goes(d.h)) : [],
    wireDoc: id => goes(id) ? docs.get(id) ?? later.get(id) ?? null : null,
    applyRemote (list, sent = null) {
      const applied = []; const refused = []
      if (!ready) return { applied, refused }
      const about = new Set()
      const others = []
      for (const got of list) {
        const had = docs.get(got.h) ?? later.get(got.h)
        const answer = !!sent?.has(got.h) && (had?.u ?? null) === sent.get(got.h)
        if (isLater(got) && (docs.get(got.h)?.k === 1 && isMine(got.h))) { holdLater(got); others.push(got); applied.push(got.h); continue }
        if (isMine(got.h) && docs.has(got.h)) {
          if (sent?.get(got.h) > got.u) lowered.set(got.h, got.u); else if (answer) lowered.delete(got.h)
          // the same again, perhaps with a stamp the bridge held to its clock
          if (same(got, had)) { if (answer || got.u > had.u) settle({ ...had, u: got.u }, had, { stamped: true }); continue }
          const d = cleanMarks(got, now())
          const next = d && join(had, d)
          // It was sent a newer one and keeps its own: its clock is behind a stamp of that document, and it takes nothing more under this id
          if (d && sent?.get(got.h) > got.u && got.u > now() + AHEAD) { hold(d); others.push(d); applied.push(d.h); about.add(fileOf(d)); moveOn(next); continue }
          if (!next || same(next, had)) { // what is here has all of it, and more: it goes out again
            refused.push(got.h)
            if (!(had.u > got.u)) settle({ ...had, u: D.stamp(got.u, now()) }, had, { stamped: true })
            onStamp(got.h, 'normal')
            continue
          }
          if (same(next, d)) settle({ ...next, u: d.u }, had, { stamped: true }); else settle({ ...next, u: Math.max(next.u, d.u) }, { ...had, u: Math.max(had.u, d.u) })
          applied.push(got.h); about.add(fileOf(next))
          continue
        }
        const d = cleanMarks(got, now()) ?? (isLater(got) ? got : null)
        if (!d) { if (had) refused.push(got.h); continue }
        if (!answer && had && !takes(d, had)) { if (had && !same(had, d)) refused.push(got.h); continue }
        if (had && D.canon(had) === D.canon(d)) continue
        if (d.k === 1) { hold(d); about.add(fileOf(d)) } else holdLater(d)
        others.push(d); applied.push(d.h)
      }
      storeOthers(others)
      follow(about)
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
    toFile () { return this.files().map(toFile).filter(Boolean) },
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
const ofText = k => !DETAILS.mine(k) && !TIMINGS.mine(k) && k !== LOOKED
/** What an ebook says of itself beyond its name (peekbook.js detailsOf), in the same store under keys of its own. */
export const DETAILS = { max: 1000, mine: k => k.startsWith('d:'), key: (h, i) => 'd:' + h + ':' + i }
/** What an ebook says of its own timing (booktiming.js), in the same store: up to 2.4 MB each, and next to nothing where it is of no use. */
export const TIMINGS = { max: 20, mine: k => k.startsWith('s:'), key: (h, i) => 's:' + h + ':' + i }
/** The torrents this browser looked through and found no ebook in (library.js lookForTexts): one record, never dropped. */
export const LOOKED = 'looked'
// mine(key): the records that count toward max, and may go
export const createTexts = (backend, max = TEXTS_MAX, mine = ofText) => ({
  read: async key => { try { return await backend?.get(TEXTS, key) ?? null } catch { return null } },
  async write (key, record) {
    if (!backend || !record) return
    try {
      await backend.tx([TEXTS], 'readwrite', async t => {
        const keys = mine(key) ? (await t.keys(TEXTS)).filter(k => k !== key && mine(k)) : []
        if (keys.length >= max) {
          const ages = await Promise.all(keys.map(k => t.get(TEXTS, k).then(r => [k, r?.at ?? 0])))
          for (const [k] of ages.sort((a, b) => a[1] - b[1]).slice(0, keys.length - max + 1)) await t.del(TEXTS, k)
        }
        await t.put(TEXTS, key, record)
      })
    } catch { /* full, or closed */ }
  }
})
