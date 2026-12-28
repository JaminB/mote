// The page's torrent objects: which one belongs to an info-hash, when one is ready, when the player
// must open its torrent again. Pure, so it is unit-tested; app.js and bridge.js carry it out.
//
// The rule: a player never waits on a torrent object that no longer gets events. Such an object is
// one that was let go of (destroyed), deferred by the bridge (a background add while a stream plays),
// replaced by another for the same hash, or one the bridge adapter no longer updates.

/**
 * hash -> torrent, where letting go of one object never removes another. A torrent destroyed after a
 * newer one for the same hash took its place (a late close, a second destroy) must not take the newer
 * one out: that one would stop receiving the bridge's events (peers, progress) for good.
 */
export function registry () {
  const m = new Map()
  return {
    get: hash => m.get(hash),
    has: hash => m.has(hash),
    set: (hash, t) => { m.set(hash, t) },
    /** Removes hash only while it still names t. -> whether it did. */
    drop: (hash, t) => m.get(hash) === t && m.delete(hash),
    values: () => m.values()
  }
}

/** Can this object still be handed to someone who wants to use the torrent? */
export const usable = t => !!t && !t.destroyed && !t.deferred

/**
 * Resolves with t once its metadata is there; rejects when it closes or fails. One that is already
 * closed rejects at once: its 'close' was emitted before anyone listened, and waiting for it would
 * wait for ever.
 */
export function whenReady (t) {
  return new Promise((resolve, reject) => {
    if (t.ready) return resolve(t)
    if (t.destroyed) return reject(new Error('Torrent closed'))
    t.once('ready', () => resolve(t))
    t.once('close', () => reject(new Error('Torrent closed')))
    t.once('error', reject)
  })
}

/**
 * connect(hash, { bg }) -> the torrent object for hash, shared by everyone who asks.
 * live: hash -> torrent this page uses; connecting: hash -> Promise of one being made;
 * find(hash) -> the engine's own, or null; add(hash, bg) -> a new one; attach(t) puts it in live.
 * bg: the background queue. A torrent the user asks for becomes theirs (`__wanted`, promote(): the
 * bridge never defers it). One that is gone or deferred is never handed to the user: a new one is
 * made, also when a promote came too late (after the bridge had deferred it: promote() says false).
 */
export function createConnector ({ live, connecting, find, add, attach }) {
  const mine = (t, bg) => {
    if (bg) return t
    t.__wanted = true
    return t.promote?.() === false ? null : t
  }
  // again: this is the one retry after an object could not be handed out; it takes what it gets
  async function connect (hash, { bg = false } = {}, again = false) {
    const retry = () => again ? null : connect(hash, { bg }, true)
    const cur = live.get(hash)
    if (usable(cur)) {
      const t = mine(cur, bg)
      if (t || again) return t || cur
      // deferred under our feet: let it go and make a new one below
      if (live.get(hash) === cur) live.delete(hash)
    }
    if (connecting.has(hash)) {
      const t = await connecting.get(hash)
      if (bg || usable(t)) {
        const got = mine(t, bg)
        if (got) return got
      }
      if (live.get(hash) === t) live.delete(hash)
      return (await retry()) || t
    }
    const p = (async () => {
      let t = await find(hash)
      if (!usable(t)) t = await add(hash, bg)
      attach(t)
      return t
    })()
    connecting.set(hash, p)
    const done = () => { if (connecting.get(hash) === p) connecting.delete(hash) }
    p.then(done, done)
    const t = await p
    if (bg || usable(t)) {
      const got = mine(t, bg)
      if (got || again) return got || t
    }
    if (live.get(hash) === t) live.delete(hash)
    return (await retry()) || t
  }
  return connect
}

/**
 * May the page let go of this torrent? used: { open: its page is, playing, video, saving, opening: its song or chapter is on its
 * way, waiting: the background queue connected it, peeking: a read of it is under way, asked: keep or warm waits for its details,
 * next: the song after the one that plays is its, loaded ahead }.
 * ready: its file list is there. looking: only one still without it (an opening was stopped, or another took its place:
 * the bridge must not go on looking; one that is ready keeps until the next page, a press may come back to it).
 * -> 'go' | 'peeked': once that read is done | null: no
 */
export function letGo ({ open, playing, video, saving, opening, waiting, peeking, asked, next }, { ready = false, looking = false } = {}) {
  if (open || playing || video || saving || opening || waiting || next || (looking && ready)) return null
  if (peeking) return 'peeked'
  return asked ? null : 'go'
}

export const STUCK_AFTER = 20 // s a player waits for file details the bridge already has before it asks again
export const MAX_REOPENS = 3 // times one opening is tried again

/**
 * Must the player open its torrent again, and why? null while it may go on waiting.
 * shown: the object the player waits on (null while connecting); current: the one the page uses for
 * the hash now; tracked: the engine still updates it (the bridge adapter's map holds it);
 * known: the bridge reports the torrent in its events (it has the metadata, so asking takes no
 * peers); waited: s since shown was handed out; tries: reopens so far.
 * -> null | 'closed' | 'replaced' | 'lost' | 'stuck'
 */
export function reopenWhy ({ shown = null, current = null, tracked = true, known = false, waited = 0, tries = 0 } = {}) {
  if (!shown || tries >= MAX_REOPENS) return null
  if (shown.destroyed || shown.deferred) return 'closed'
  if (current !== shown) return 'replaced'
  if (shown.ready) return null
  if (!tracked) return 'lost'
  if (known && waited >= STUCK_AFTER) return 'stuck'
  return null
}

/** The bridge's events stream, closed for good, is opened again after this many ms (n: tries so far). */
export const eventsRetry = n => Math.min(30000, 1000 * 2 ** Math.max(0, n))
