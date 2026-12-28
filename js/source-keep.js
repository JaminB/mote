// A list its site is asked for rarely (source-def.js "reuse"): one answer serves every tab and every reload until it
// is old enough to ask again, and a site that failed is left alone for longer. What is kept lies with the host's own
// notes about the plugin (plugin-store.js), so it goes with the plugin. Pure.
import { PluginError } from './plugin-rpc.js'

// A pause after an error, and after "too many requests" or "not now", in times of "reuse"; claim: how long a request
// under way keeps every other tab from asking, also when its own tab is closed before the answer is written.
export const PAUSE = { failed: 2, busy: 4, claim: 5 * 60000 }
const BUSY = new Set([429, 503])

/**
 * notes: { get(key), set(key, value) }; lock(name, fn): fn alone among all tabs (navigator.locks), or none: alone in
 * this tab. seconds: the list's "reuse". A record is { at, until, items, err }: when it was read, the time from which
 * the site may be asked again, its rows, what went wrong last.
 */
export function createKeep ({ notes, lock = null, now = Date.now }) {
  const tails = new Map()
  const alone = lock || ((name, fn) => {
    const run = (tails.get(name) || Promise.resolve()).then(fn)
    tails.set(name, run.catch(() => {}))
    return run
  })
  const read = async key => { const r = await notes.get(key); return r && Number.isFinite(r.until) ? r : null }
  // further ahead than any pause is a clock that was set back since: no reason to wait for it
  const wait = (r, seconds) => r && r.until > now() && r.until - now() <= seconds * 1000 * PAUSE.busy ? r.until : 0
  const after = (seconds, err) => now() + seconds * 1000 * (BUSY.has(err?.status) ? PAUSE.busy : PAUSE.failed)

  return {
    read,
    /** The time until which the site is not asked, 0 when it may be asked now. */
    wait,
    /**
     * What is kept, or a new answer when it is old enough. run(since): asks the site, since: when it was last read;
     * -> { items, same (nothing new since then) }. The pause is written down before the request goes out: when it cannot
     * be, nothing is asked.
     */
    ask: (key, seconds, run) => alone(key, async () => {
      const was = await read(key)
      if (wait(was, seconds)) return was
      await notes.set(key, { ...was, until: now() + Math.min(PAUSE.claim, seconds * 1000) })
      let x
      try { x = await run(was?.items ? was.at : null) } catch (err) {
        await notes.set(key, { ...was, until: after(seconds, err), err: String(err?.message || err).slice(0, 200) })
        throw err
      }
      // a row whose torrent was read before keeps its info-hash: that file is not fetched again
      const known = new Map((was?.items || []).filter(f => f.id && f.infoHash).map(f => [f.id, f.infoHash]))
      const items = x.same ? was.items : x.items.map(f => !f.infoHash && known.has(f.id) ? { ...f, infoHash: known.get(f.id) } : f)
      const rec = { at: now(), until: now() + seconds * 1000, items, err: null }
      await notes.set(key, rec)
      return rec
    }),
    /** A row's torrent was read: its info-hash is kept with it. */
    learn: (key, id, infoHash) => alone(key, async () => {
      const r = await read(key)
      if (r?.items?.some(f => f.id === id)) await notes.set(key, { ...r, items: r.items.map(f => f.id === id ? { ...f, infoHash } : f) })
    }),
    /** The site refused something else the list needed (a .torrent): the whole list pauses. */
    rest: (key, seconds, err) => alone(key, async () => {
      if (!BUSY.has(err?.status)) return
      const r = await read(key)
      await notes.set(key, { ...r, until: Math.max(r?.until || 0, after(seconds, err)), held: after(seconds, err), err: String(err.message).slice(0, 200) })
    }),
    /** Refuses while the site asked for a pause: what a press on one row asks first. */
    async mayFetch (key, seconds, say) {
      const r = await read(key)
      const until = r?.held && wait({ until: r.held }, seconds)
      if (until) throw new PluginError('limit', say(until))
    }
  }
}
