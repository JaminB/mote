// Keeping the library in step with the bridge's copy (bridge/API.md, "Library"). The decisions
// live here; bridge.js only carries the requests, and library.js applies documents.
//
//   connect   one `full` push of every index document; adopt what the bridge answers (its newer
//             copies, and what it has that this browser does not). Torrents that arrive this way
//             get their file lists restored from the bridge, if it has them (FILE_LIST_BACKUP).
//   changes   each document stamped here (library onStamp) is pushed in a debounced batch:
//             PUSH_DELAY for real changes, QUIET_DELAY for resume points and last-opened times
//   remote    the events stream's `_lib` revision ahead of ours: pull `since` it (no attachments).
//             A revision lower than ours means the bridge's library was reset: full push again.
//             Pushes say `seen`, the revision this page knows: where the bridge keeps in step with another Mote, what
//             came from there later is then not read as taken away here. A document that was newer here than what a pull
//             brought (`behind`) goes without it.
//   failures  409 / 404: the bridge keeps no library (--no-cache, another bridge holds its data
//             directory, an older bridge): this browser only. 413: split the batch. A document the
//             bridge rejects: reported once, kept here. Anything else: retried with backoff, and a
//             change is never dropped.
// Documents adopted from the bridge are not stamped again, so nothing echoes between two tabs.
// Thumbnails never go to the bridge (they are regenerated); see FILE_LIST_BACKUP for file lists.

/**
 * File lists are sent to the bridge only as a backup (`<hash>.fl` attachment documents), so a new
 * browser can restore a browsable library; they are read back only during that first restore.
 * Set to false to keep file lists in this browser only.
 */
export const FILE_LIST_BACKUP = true
export const PUSH_DELAY = 2000
export const QUIET_DELAY = 60000
export const RETRY_FIRST = 2000
export const RETRY_MAX = 5 * 60000
export const FULL_MAX_BYTES = 8 * 1024 * 1024 // one `full` request up to this, below the bridge's 16 MiB body limit
export const BATCH_BYTES = 2 * 1024 * 1024
export const ITEM_MAX_BYTES = 256 * 1024

const size = d => JSON.stringify(d).length

// Documents -> batches of at most `max` bytes (a document larger than that is a batch of its own).
export function batches (docs, max = BATCH_BYTES) {
  const out = []; let cur = []; let n = 0
  for (const d of docs) {
    const s = size(d)
    if (cur.length && n + s > max) { out.push(cur); cur = []; n = 0 }
    cur.push(d); n += s
  }
  if (cur.length) out.push(cur)
  return out
}

export const backoff = n => Math.min(RETRY_MAX, RETRY_FIRST * 2 ** Math.max(0, n))

/**
 * transport: { push(body), pull(since, att), get(id) } -> promises; a failure rejects with
 *   { status } (0 when the bridge did not answer).
 * lib: library.js (syncDocs, wireDoc, applyRemote, status, needsBackup, fileListDoc, markBackedUp,
 *   restoreFileList).
 * onStatus(status): the line the page shows. onReport({ rejected: [{ h, why }] }): once per document.
 */
export function createSync ({ transport, lib, timers = globalThis, now = Date.now, onStatus = () => {}, onReport = () => {}, onGone = () => {}, fileLists = FILE_LIST_BACKUP }) {
  const st = { state: 'off', at: 0, arrived: 0, error: null, restored: 0 }
  const pending = new Map() // id -> 'normal' | 'quiet'
  const reported = new Set()
  let seen = -1 // the bridge revision this page has caught up with; -1: not connected
  let gen = 0 // bumps on connect/disconnect, so stale work stops
  let timer = null; let timerDue = 0; let retryTimer = null; let failures = 0
  let queue = Promise.resolve()
  let wantFull = false
  let wantRev = null // a pull that failed: the revision it was after, so the retry pulls again
  const behind = new Set() // changed here while the bridge's copy moved on: that copy was not adopted
  const toRestore = new Set() // torrents whose file list is still to fetch; kept across retries and handshakes

  const set = patch => { Object.assign(st, patch); onStatus({ ...st }) }
  const live = () => st.state === 'synced' || st.state === 'syncing' || st.state === 'retrying'
  // one request sequence at a time
  const serial = fn => { queue = queue.then(fn, fn); return queue }

  function report (rejected) {
    const fresh = (rejected || []).filter(r => { const k = (r?.h ?? '?') + '|' + (r?.why ?? ''); if (reported.has(k)) return false; reported.add(k); return true })
    if (fresh.length) onReport({ rejected: fresh })
  }

  function unavailable (err) { return err?.status === 409 || err?.status === 404 }

  function failed (err, g) {
    if (g !== gen) return
    if (unavailable(err)) { seen = -1; set({ state: 'local', error: null }); return }
    failures++
    set({ state: 'retrying', error: err?.message || String(err) })
    timers.clearTimeout(retryTimer)
    retryTimer = timers.setTimeout(() => {
      retryTimer = null
      if (g !== gen) return
      if (seen < 0 || wantFull) { full(); return }
      if (wantRev != null) pull(wantRev)
      pushNow()
    }, backoff(failures - 1))
  }

  function checkRev (rev) {
    if (Number.isFinite(rev) && seen >= 0 && rev < seen) { wantFull = true; return false } // the bridge's library was reset
    return true
  }

  // Push docs (not full), splitting on 413. known: the revision they were made from. -> { rejected, items } gathered from every answer.
  async function pushDocs (docs, known = -1) {
    const out = { rejected: [], items: [], rev: null }
    const tooBig = docs.filter(d => size(d) > ITEM_MAX_BYTES)
    for (const d of tooBig) out.rejected.push({ h: d.h, why: 'too large to send (over 256 KiB)' })
    const go = async list => {
      if (!list.length) return
      let r
      try { r = await transport.push({ full: false, items: list, ...(known >= 0 && { seen: known }) }) } catch (err) {
        if (err?.status !== 413) throw err
        if (list.length === 1) { out.rejected.push({ h: list[0].h, why: 'too large for the bridge' }); return }
        const mid = list.length >> 1
        await go(list.slice(0, mid)); await go(list.slice(mid))
        return
      }
      out.rejected.push(...(r?.rejected || []))
      out.items.push(...(r?.items || []))
      if (Number.isFinite(r?.rev)) out.rev = Math.max(out.rev ?? -1, r.rev)
    }
    for (const b of batches(docs.filter(d => !tooBig.includes(d)))) await go(b)
    return out
  }

  function adopt (items, sent) {
    return lib.applyRemote(items || [], sent)
  }

  /** The handshake: everything this browser has, against everything the bridge has. */
  function full () {
    const g = gen
    wantFull = false
    return serial(async () => {
      if (g !== gen) return
      if (lib.status().readOnly) { set({ state: 'readonly' }); return }
      set({ state: st.state === 'synced' ? 'synced' : 'syncing' })
      const docs = lib.syncDocs()
      const sent = new Map(docs.map(d => [d.h, d.u ?? null]))
      for (const id of sent.keys()) pending.delete(id)
      let arrived = 0; const came = []; const refused = []
      const take = (items, sentMap) => { const r = adopt(items, sentMap); arrived += r.arrived; came.push(...(r.arrivedIds || [])); refused.push(...(r.refused || [])) }
      try {
        let rev
        const total = docs.reduce((n, d) => n + size(d) + 1, 0)
        let r = null
        if (total <= FULL_MAX_BYTES) {
          try { r = await transport.push({ full: true, items: docs }) } catch (err) { if (err?.status !== 413) throw err }
          if (g !== gen) return // disconnected meanwhile: this answer belongs to a session that is over
        }
        if (r) {
          report(r.rejected)
          take(r.items, sent)
          rev = r.rev
        } else {
          // Too big for one request: push in batches, then take everything the bridge has.
          const p = await pushDocs(docs)
          if (g !== gen) return
          report(p.rejected)
          take(p.items, sent)
          const all = await transport.pull(0, 0)
          if (g !== gen) return
          take(all?.items)
          rev = all?.rev
        }
        if (g !== gen) return
        seen = Number.isFinite(rev) ? rev : 0
        behind.clear()
        for (const h of refused) behind.add(h) // changed here while the answer was on its way
        failures = 0
        set({ state: 'synced', at: now(), arrived: st.arrived + arrived, error: null })
        onGone() // a page just opened: what was removed while it was closed
        for (const h of came) toRestore.add(h)
        if (toRestore.size && fileLists) await restore(g)
        if (fileLists) await backupFileLists(g)
        if (g === gen && pending.size) schedule(PUSH_DELAY)
      } catch (err) {
        if (g !== gen) return
        for (const id of sent.keys()) if (!pending.has(id)) pending.set(id, 'normal')
        wantFull = true
        failed(err, g)
      }
    })
  }

  // Torrents that just arrived: their file lists, from the bridge's backup, into the detail tier.
  // An id leaves the queue once restored, or once there is nothing to restore (no backup, a
  // tombstone, a list that does not fit); a failed request keeps it for the retry.
  async function restore (g) {
    let n = 0
    try {
      for (const h of [...toRestore]) {
        if (g !== gen) return
        if (!lib.get(h)?.partial) { toRestore.delete(h); continue }
        let doc
        try { doc = await transport.get(h + '.fl') } catch (err) { if (err?.status === 404 || err?.status === 400) { toRestore.delete(h); continue } throw err }
        if (g !== gen) return
        if (doc && !doc.x && await lib.restoreFileList(doc)) n++
        toRestore.delete(h)
      }
    } finally {
      if (n && g === gen) set({ restored: st.restored + n })
    }
  }

  // File lists the bridge has no backup of yet. A list it refuses is reported and not offered again.
  async function backupFileLists (g) {
    const docs = []
    for (const h of lib.needsBackup()) {
      if (g !== gen) return
      const d = await lib.fileListDoc(h)
      if (d) docs.push(d)
    }
    if (!docs.length) return
    const r = await pushDocs(docs)
    if (g !== gen) return
    report(r.rejected)
    for (const d of docs) lib.markBackedUp(d.h.slice(0, 40))
  }

  function pushNow () {
    const g = gen
    timers.clearTimeout(timer); timer = null
    return serial(async () => {
      if (g !== gen || seen < 0 || !pending.size) return
      const ids = [...pending.keys()]
      pending.clear()
      const docs = ids.map(id => lib.wireDoc(id)).filter(Boolean)
      const sent = new Map(docs.map(d => [d.h, d.u ?? null]))
      const late = docs.filter(d => behind.has(d.h))
      try {
        const r = await pushDocs(docs.filter(d => !behind.has(d.h)), seen)
        if (late.length) {
          const l = await pushDocs(late)
          r.rejected.push(...l.rejected); r.items.push(...l.items); r.rev = l.rev ?? r.rev
        }
        if (g !== gen) return
        const not = new Set(r.rejected.map(x => x?.h))
        for (const d of late) if (!not.has(d.h)) behind.delete(d.h)
        report(r.rejected)
        if (!checkRev(r.rev)) { full(); return }
        for (const h of adopt(r.items, sent).refused || []) behind.add(h)
        failures = 0
        set({ state: 'synced', at: now(), error: null })
        if (fileLists) await backupFileLists(g)
      } catch (err) {
        if (g !== gen) return // the next handshake pushes everything anyway
        for (const id of ids) if (!pending.has(id)) pending.set(id, 'normal')
        failed(err, g)
      }
    })
  }

  function schedule (ms) {
    const due = now() + ms
    if (timer && due >= timerDue) return // something as soon or sooner is already due
    timers.clearTimeout(timer)
    timerDue = due
    timer = timers.setTimeout(() => { timer = null; pushNow() }, ms)
  }

  function pull (rev) {
    const g = gen
    return serial(async () => {
      if (g !== gen || seen < 0 || rev <= seen) return
      try {
        const r = await transport.pull(seen, 0)
        if (g !== gen) return
        if (!checkRev(r?.rev)) { full(); return }
        for (const i of r?.items || []) if (pending.has(i?.h)) behind.add(i.h)
        for (const h of adopt(r?.items).refused || []) behind.add(h)
        seen = Math.max(seen, r?.rev ?? seen)
        if (wantRev != null && wantRev <= seen) wantRev = null
        set({ state: 'synced', at: now(), error: null })
        // asked of the answer, not of this browser's copy: another tab may have taken it into that already
        if ((r?.items || []).some(i => i?.x)) onGone()
      } catch (err) {
        if (g !== gen) return
        wantRev = Math.max(wantRev ?? -1, rev)
        failed(err, g)
      }
    })
  }

  return {
    status: () => ({ ...st }),
    /** Nothing of this browser is left to send. */
    idle: () => !pending.size,
    /** The bridge answered: lib is /state's `library` (or null from a bridge that has none). */
    connect (library) {
      gen++; seen = -1; failures = 0
      timers.clearTimeout(retryTimer); retryTimer = null
      if (lib.status().readOnly) { set({ state: 'readonly' }); return Promise.resolve() }
      if (!library?.available) { set({ state: 'local' }); return Promise.resolve() }
      return full()
    },
    disconnect () { gen++; seen = -1; timers.clearTimeout(timer); timer = null; timers.clearTimeout(retryTimer); retryTimer = null; set({ state: 'off' }) },
    /** A document was stamped here (library onStamp). */
    changed (id, kind = 'normal') {
      if (pending.get(id) !== 'normal') pending.set(id, kind)
      if (live()) schedule(kind === 'quiet' && ![...pending.values()].includes('normal') ? QUIET_DELAY : PUSH_DELAY)
    },
    /** The bridge's library revision, from the events stream or /state. */
    remoteRev (rev) {
      if (!Number.isFinite(rev) || seen < 0) return Promise.resolve()
      if (rev < seen) return full()
      return rev > seen ? pull(rev) : Promise.resolve()
    },
    /** Push what is waiting now (the page is being hidden). */
    flush: () => pushNow(),
    get pending () { return pending.size },
    get seen () { return seen }
  }
}

/* ------------------------------------------------------------------- words */

export function ago (ms, now = Date.now()) {
  const s = Math.max(0, Math.round((now - ms) / 1000))
  if (s < 45) return 'just now'
  const m = Math.round(s / 60)
  if (m < 60) return m + ' min ago'
  const h = Math.round(m / 60)
  if (h < 24) return h + ' h ago'
  return Math.round(h / 24) + ' d ago'
}

/** The one line the library footer shows. bridge: the page runs through the bridge. */
export function syncLine (s, { bridge = false, now = Date.now() } = {}) {
  if (!bridge || !s || s.state === 'off') return 'Stored in this browser only.'
  switch (s.state) {
    case 'local': return 'Stored in this browser only: this bridge keeps no library (--no-cache, or another bridge holds its data).'
    case 'readonly': return 'Not synced: this library was written by a newer version of Mote.'
    case 'syncing': return 'Also stored by the bridge · syncing…'
    case 'retrying': return 'Also stored by the bridge · ' + (s.at ? 'last synced ' + ago(s.at, now) : 'not synced yet') + ' · the bridge did not answer, retrying'
    default: return 'Also stored by the bridge · synced ' + ago(s.at, now)
  }
}

/** A toast for the first connection, or null. */
export function arrivedText (n) {
  if (!n) return null
  return n === 1 ? '1 torrent arrived from the bridge' : n + ' torrents arrived from the bridge'
}
