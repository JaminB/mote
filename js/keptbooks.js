// Opened books kept in this browser while there is no bridge, so that one is not fetched again after each visit (#347). One
// store of the page's database, books only, never synced, exported or told to anyone. Pure apart from the backend (idb.js).
// Every change is one transaction over the whole store, so two tabs cannot go over the room together, and a write that fails
// (a full disk) changes nothing.
import { crc32 } from './plugin-zip.js'
import { fmtBytes, plural } from './format.js'

export const KEPT = 'opened'
export const KEPT_ROOM = 64 * 1024 * 1024
export const KEPT_MAX = 200 // books: the list in the settings and the walk through the records stay short
const ROOM_SAID = '64 MB' // KEPT_ROOM in the page's words
const HEADROOM = 32 * 1024 * 1024 // left free in the browser's own room, for everything else Mote keeps

export const KEPT_TEXT = {
  again: `Without the bridge, Mote keeps the books you open in this browser, up to ${ROOM_SAID} in all.`,
  large: `This book is larger than the ${ROOM_SAID} Mote keeps, so it is fetched again after you close Mote.`,
  title: 'books kept in this browser',
  none: 'No book is kept.',
  remove: 'remove',
  all: 'remove all',
  total: (n, size) => `${plural(n, 'book')} · ${fmtBytes(size)} of ${ROOM_SAID}`
}

const meta = (h, i) => `m:${h}:${i}`
const data = (h, i) => `d:${h}:${i}`
const KEY = /^([md]):([0-9a-f]{40}):(\d{1,6})$/
const ok = m => m?.v === 1 && typeof m.p === 'string' && typeof m.ti === 'string' && Number.isSafeInteger(m.n) && m.n >= 0 && Number.isFinite(m.at) && Number.isInteger(m.c)

export function createKeptBooks (backend, { now = Date.now, estimate, room = KEPT_ROOM } = {}) {
  const tx = (mode, fn) => backend.tx([KEPT], mode, fn)
  const drop = async (t, h, i) => { await t.del(KEPT, meta(h, i)); await t.del(KEPT, data(h, i)) }
  const dropWhere = async pick => {
    if (!backend) return
    try {
      await tx('readwrite', async t => {
        for (const k of await t.keys(KEPT)) { const m = KEY.exec(k); if (!m || pick(m[2], +m[3])) await t.del(KEPT, k) }
      })
    } catch { /* closed: prune takes it another time */ }
  }
  const records = async t => {
    const keys = (await t.keys(KEPT)).filter(k => KEY.exec(k)?.[1] === 'm')
    return Promise.all(keys.map(async k => { const [, , h, i] = KEY.exec(k); return { h, i: +i, m: await t.get(KEPT, k) } }))
  }
  async function free (n) {
    try { const e = await estimate?.(); return !(e?.quota > 0) || e.quota - (e.usage || 0) >= n + HEADROOM } catch { return true }
  }

  return {
    on: !!backend,
    /**
     * A book the reader has opened. read() gives the whole file and is not asked for a book over the room; alive(): the
     * torrent is still in the library. -> 'kept', 'too-large' or false.
     */
    async keep ({ h, i, path = '', size, title = '', read, alive = () => true }) {
      if (!backend || !KEY.test(meta(h, i)) || !Number.isSafeInteger(size) || size <= 0) return false
      if (size > room) return 'too-large'
      try {
        if (!await free(size)) return false
        const got = await read()
        if (got?.length !== size) return false
        const bytes = got.byteLength === got.buffer.byteLength ? got : got.slice() // a view would store the whole buffer
        const record = { v: 1, p: path, ti: title.slice(0, 200), n: size, c: crc32(bytes), at: now() }
        return await tx('readwrite', async t => {
          if (!alive(h)) return false
          const others = (await records(t)).filter(r => r.h !== h || r.i !== i)
          for (const r of others.filter(r => !ok(r.m))) await drop(t, r.h, r.i)
          const rest = others.filter(r => ok(r.m)).sort((a, b) => a.m.at - b.m.at)
          let total = rest.reduce((sum, r) => sum + r.m.n, size)
          while (rest.length && (total > room || rest.length >= KEPT_MAX)) {
            const r = rest.shift()
            total -= r.m.n
            await drop(t, r.h, r.i)
          }
          await t.put(KEPT, data(h, i), bytes)
          await t.put(KEPT, meta(h, i), record)
          return 'kept'
        })
      } catch { return false }
    },
    /** The kept file, checked against itself and what the library knows of it ({ path, size }); a damaged one goes. */
    async get (h, i, { path, size } = {}) {
      if (!backend) return null
      try {
        const [m, bytes] = await tx('readonly', t => Promise.all([t.get(KEPT, meta(h, i)), t.get(KEPT, data(h, i))]))
        if (m === undefined && bytes === undefined) return null
        const sound = (m, bytes) => ok(m) && bytes instanceof Uint8Array && bytes.length === m.n && (size == null || m.n === size) &&
          (!path || m.p === path) && crc32(bytes) === m.c
        const good = sound(m, bytes)
        await tx('readwrite', async t => {
          // looked at again: another tab may have written it anew meanwhile
          if (!good && !sound(await t.get(KEPT, meta(h, i)), await t.get(KEPT, data(h, i)))) return drop(t, h, i)
          const there = await t.get(KEPT, meta(h, i))
          if (there) await t.put(KEPT, meta(h, i), { ...there, at: now() }) // not one another tab has removed meanwhile
        }).catch(() => {})
        return good ? bytes : null
      } catch { return null }
    },
    /** -> [{ h, i, size, title, path }], the one opened last first. */
    async list () {
      if (!backend) return []
      try {
        const all = await tx('readonly', records)
        return all.filter(r => ok(r.m)).sort((a, b) => b.m.at - a.m.at).map(({ h, i, m }) => ({ h, i, size: m.n, title: m.ti, path: m.p }))
      } catch { return [] }
    },
    remove: (h, i) => dropWhere((a, b) => a === h && b === i),
    removeTorrent: h => dropWhere(a => a === h),
    // what left the library goes; a library that cannot be written does not hold all that is in it, so it decides nothing
    prune: lib => lib.status().readOnly ? Promise.resolve() : dropWhere(h => !lib.has(h)),
    clear: () => dropWhere(() => true)
  }
}
