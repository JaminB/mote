// A list its site is asked for rarely (source-def.js "reuse"): one answer serves every tab and every reload until it
// is old enough to ask again, and a site that failed is left alone for longer. What is kept lies with the host's own
// notes about the plugin (plugin-store.js), so it goes with the plugin. Pure.
import { PluginError } from './plugin-rpc.js'

// A pause after an error of the site, and after "too many requests" or "not now", in times of "reuse". claim: how long a
// request under way keeps every other tab from asking, also when its own tab is closed before the answer is written, and
// the pause when the site never answered (offline, the bridge busy): that says nothing about the site.
export const PAUSE = { failed: 2, busy: 4, claim: 5 * 60000 }
export const KEEP_MAX = 1024 * 1024 // characters of one record
const BUSY = new Set([429, 503])

/**
 * notes: { get(key), set(key, value) }; lock(name, fn): fn alone among all tabs (navigator.locks), or none: alone in
 * this tab. seconds: the list's "reuse". A record is { at, until, items, err, held, failed }: when it was read, the
 * time from which the site may be asked again, its rows, what went wrong last, until when the site asked to be left alone
 * altogether, and row id -> until when its torrent is not asked for again. An error carries the site's answer as status.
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
  const short = seconds => now() + Math.min(PAUSE.claim, seconds * 1000)
  // 'host': it sent the request on to a site the plugin did not declare, which is an answer too
  const after = (seconds, err) => err?.status || err?.code === 'host' ? now() + seconds * 1000 * (BUSY.has(err.status) ? PAUSE.busy : PAUSE.failed) : short(seconds)
  const saysBusy = (until, err) => BUSY.has(err?.status) ? { held: until } : {}
  const words = err => String(err?.message || err).slice(0, 200)
  const live = failed => Object.fromEntries(Object.entries(failed || {}).filter(([, t]) => t > now()))

  // the record of a new answer: without the rows' file lists, which are long and shown nowhere here
  function taken (x, was, seconds) {
    // a row whose torrent was read before keeps its info-hash: that file is not fetched again
    const known = new Map((was?.items || []).filter(f => f.id && f.infoHash).map(f => [f.id, f.infoHash]))
    const items = x.same ? was.items : x.items.map(f => ({ ...f, files: undefined, infoHash: f.infoHash || known.get(f.id) }))
    const rec = { at: now(), until: now() + seconds * 1000, items, err: null, failed: live(was?.failed) }
    if (JSON.stringify(rec).length > KEEP_MAX) throw Object.assign(new PluginError('limit', 'the answer is too large to keep'), { status: 200 })
    return rec
  }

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
      await notes.set(key, { ...was, until: short(seconds) })
      try {
        // a clock set back since: "since" would be a time that has not come yet
        const x = await run(was?.items && was.at <= now() ? was.at : null)
        const rec = taken(x, was, seconds)
        await notes.set(key, rec)
        return rec
      } catch (err) {
        const until = after(seconds, err)
        await notes.set(key, { ...was, until, err: words(err), ...saysBusy(until, err) })
        throw err
      }
    }),
    /** A row's torrent was read: its info-hash is kept with it. */
    learn: (key, id, infoHash) => alone(key, async () => {
      const r = await read(key)
      if (r?.items?.some(f => f.id === id)) await notes.set(key, { ...r, items: r.items.map(f => f.id === id ? { ...f, infoHash } : f) })
    }),
    /** A row's .torrent could not be read: that one waits; when the site asked for a pause, the whole list does. */
    missed: (key, id, seconds, err) => alone(key, async () => {
      const r = await read(key)
      const until = after(seconds, err)
      const rec = { ...r, until: r?.until || 0, failed: { ...live(r?.failed), [id]: until } }
      await notes.set(key, BUSY.has(err?.status) ? { ...rec, until: Math.max(rec.until, until), held: until, err: words(err) } : rec)
    }),
    /** Refuses while the site asked for a pause, or that row's file failed a short while ago: asked before a press on it. */
    async mayFetch (key, id, seconds, say) {
      const r = await read(key)
      const held = r?.held && wait({ until: r.held }, seconds)
      if (held) throw new PluginError('limit', say(held, true))
      const failed = r?.failed && Object.hasOwn(r.failed, id) && wait({ until: r.failed[id] }, seconds)
      if (failed) throw new PluginError('limit', say(failed, false))
    }
  }
}
