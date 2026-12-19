// Installed plugins mirrored to the bridge's plugin store (bridge/API.md, "Plugin packages"), so they
// survive a cleared profile and reach other browsers paired with the same bridge. Pure decisions plus a
// runner against a transport that is handed in.
//
// A package that arrives from disk never starts by itself: it is offered, and installing it goes
// through the same consent step as any other source. Removal elsewhere is offered too, never applied.
// memo (kept in pmeta 'sync'): { agreed: { id: sha256 last seen on both sides }, removed: { id: sha256
// removed here while the bridge could not be told } }

/**
 * local, remote: [{ id, version, sha256 }]. -> {
 *   push: [id] (send ours), del: [id] (delete the bridge copy), offer: [{ id, version, sha256, why }]
 *   (why: 'new' | 'update' | 'conflict'), gone: [id] (removed from disk elsewhere: ask), memo }
 */
export function reconcile ({ local, remote, memo }, compare) {
  const agreed = { ...(memo?.agreed || {}) }
  const removed = { ...(memo?.removed || {}) }
  const L = new Map(local.map(p => [p.id, p]))
  const R = new Map(remote.map(p => [p.id, p]))
  const out = { push: [], del: [], offer: [], gone: [] }
  for (const [id, l] of L) {
    const r = R.get(id)
    delete removed[id] // installed here again: nothing to delete
    if (!r) {
      if (agreed[id]) out.gone.push(id) // it was on disk and someone removed it there
      else out.push.push(id)
      continue
    }
    if (r.sha256 === l.sha256) { agreed[id] = l.sha256; continue }
    const localSame = agreed[id] === l.sha256
    const remoteSame = agreed[id] === r.sha256
    const c = compare(r.version, l.version)
    if (remoteSame) out.push.push(id)
    else if (localSame) out.offer.push({ id, version: r.version, sha256: r.sha256, why: c > 0 ? 'update' : 'conflict' })
    else if (c < 0) out.push.push(id)
    else out.offer.push({ id, version: r.version, sha256: r.sha256, why: c > 0 ? 'update' : 'conflict' })
  }
  for (const [id, r] of R) {
    if (L.has(id)) continue
    if (removed[id] && removed[id] === r.sha256) { out.del.push(id); continue }
    delete removed[id] // a different package arrived under that id since: offer it
    delete agreed[id]
    out.offer.push({ id, version: r.version, sha256: r.sha256, why: 'new' })
  }
  for (const id of Object.keys(removed)) if (!R.has(id)) delete removed[id]
  return { ...out, memo: { agreed, removed } }
}

export const DISK_SYNC_EVERY = 60000
/**
 * Whether to read the bridge's plugin store now. key: 'on' when a bridge with a plugin store is
 * connected, else 'off' ('' before the first read). A bridge paired after start-up, or one that went
 * away, is read at once; entering the plugins section reads it (offers run no plugin code, so being
 * held never stops them); otherwise once a minute while a store is there.
 */
export function diskSyncDue ({ now, last, key, lastKey, view, lastView }) {
  if (key !== lastKey) return true
  if (key !== 'on') return false
  if (view === 'plugins' && lastView !== 'plugins') return true
  return now - (last || 0) > DISK_SYNC_EVERY
}

/** Words for an offer in the plugins section. */
export const OFFER_TEXT = {
  new: 'on the bridge’s disk, not installed in this browser',
  update: 'a newer version is on the bridge’s disk',
  conflict: 'the bridge’s disk has a different copy of this version'
}

/**
 * Run one reconciliation. t: { list() -> [{ id, version, sha256 }], put(id, zip) -> { sha256 },
 * del(id) }. local: [{ id, version, sha256, zip }], or a function giving it: called once the bridge has
 * answered, so a plugin removed while the listing was on its way is not uploaded again. -> { state: 'synced' | 'unavailable' | 'error',
 * offer, gone, memo, error? }. A 409 means the bridge keeps no data: nothing to mirror.
 */
export async function runSync (t, local, memo, compare) {
  let remote
  try { remote = await t.list() } catch (err) {
    return { state: err.status === 409 ? 'unavailable' : 'error', offer: [], gone: [], memo, error: err.message }
  }
  const mine = typeof local === 'function' ? local() : local
  const plan = reconcile({ local: mine, remote, memo }, compare)
  const m = plan.memo
  const errors = []
  // Deletes first: the bridge's DELETE takes no expected hash (bridge/API.md), so a copy another browser
  // put there after our listing would be deleted too. Sending them before the uploads keeps that window
  // to one request instead of the whole upload batch.
  for (const id of plan.del) {
    try { await t.del(id); delete m.removed[id]; delete m.agreed[id] } catch (err) { errors.push(`${id}: ${err.message}`) }
  }
  for (const id of plan.push) {
    const p = mine.find(x => x.id === id)
    try { const r = await t.put(id, p.zip); m.agreed[id] = r?.sha256 || p.sha256 } catch (err) { errors.push(`${id}: ${err.message}`) }
  }
  return { state: errors.length ? 'error' : 'synced', offer: plan.offer, gone: plan.gone, memo: m, error: errors[0] }
}

/** A plugin removed in this browser: delete the bridge copy, or remember to when it is reachable. */
export async function mirrorRemoval (t, id, sha256, memo) {
  const m = { agreed: { ...(memo?.agreed || {}) }, removed: { ...(memo?.removed || {}) } }
  const mirrored = id in m.agreed
  delete m.agreed[id]
  // never copied to a bridge from here: nothing to remember (a copy put there from elsewhere is only offered)
  if (!t && !mirrored) return m
  if (t) {
    try { await t.del(id); delete m.removed[id]; return m } catch (err) { if (err.status === 409) return m }
  }
  m.removed[id] = sha256
  return m
}

/** After the user's "keep it on the disk": the memo to save. A refused upload changes nothing, so the
 * agreement stays and the next sync still reports the copy as gone (its notice, the way to retry, stays). */
export const afterKeep = (memo, out) => out.ok ? out.memo : memo

/** Installed or updated here: copy it to the bridge now (best effort; the next sync retries). */
export async function mirrorInstall (t, p, memo) {
  return (await uploadPackage(t, p, memo)).memo
}

/**
 * mirrorInstall, saying whether the bridge took the package: { memo, ok }. The page's "keep it on the
 * disk" answer clears its notice only when ok (a refused upload keeps the notice, to try again).
 */
export async function uploadPackage (t, p, memo) {
  const m = { agreed: { ...(memo?.agreed || {}) }, removed: { ...(memo?.removed || {}) } }
  delete m.removed[p.id]
  // not copied: an agreement on an older package would make the next sync read the missing copy as
  // "removed from disk elsewhere" instead of uploading this one, so it is forgotten
  const failed = () => { if (m.agreed[p.id] !== p.sha256) delete m.agreed[p.id]; return { memo: m, ok: false } }
  if (!t) return failed()
  try { const r = await t.put(p.id, p.zip); m.agreed[p.id] = r?.sha256 || p.sha256 } catch { return failed() } // the next sync pushes it
  return { memo: m, ok: true }
}

/**
 * One queue for everything that reads or writes the sync memo and the bridge's plugin store (the
 * periodic reconciliation, mirroring an install or a removal, "keep it on the disk"): run(fn) starts fn
 * after every job queued before it has settled, and gives fn's result. A failed job does not stop the queue.
 */
export function serial () {
  let tail = Promise.resolve()
  return fn => {
    const out = tail.then(() => fn())
    tail = out.catch(() => {})
    return out
  }
}
