import { describe, it, expect } from 'vitest'
import { database } from './markkit.js'
import { createKeptBooks, KEPT, KEPT_ROOM, KEPT_MAX, KEPT_TEXT } from '../js/keptbooks.js'

const H = 'a'.repeat(40)
const G = 'b'.repeat(40)
const bytes = (n, v = 7) => new Uint8Array(n).fill(v)

function setup ({ room = 100, estimate, db = database(), alive } = {}) {
  db.stores.set(KEPT, db.stores.get(KEPT) ?? new Map())
  let t = 0
  const kept = createKeptBooks(db, { room, now: () => ++t, estimate })
  const keep = (h, i, n, more = {}) => kept.keep({ h, i, path: 'Lanterns/' + i + '.epub', size: n, title: 'Book ' + i, read: async () => bytes(n, i), alive, ...more })
  const read = (h, i, n) => kept.get(h, i, { path: 'Lanterns/' + i + '.epub', size: n })
  const total = async () => (await kept.list()).reduce((a, b) => a + b.size, 0)
  return { db, kept, keep, read, total }
}
const names = async kept => (await kept.list()).map(b => b.h[0] + b.i).sort()

describe('books kept without the bridge', () => {
  it('gives back what it was given', async () => {
    const s = setup()
    expect(await s.keep(H, 1, 40)).toBe('kept')
    expect(await s.read(H, 1, 40)).toEqual(bytes(40, 1))
    expect(await s.kept.list()).toMatchObject([{ h: H, i: 1, size: 40, title: 'Book 1' }])
    expect(await s.read(H, 2, 40)).toBe(null)
  })
  it('keeps a copy of its own, not a view into a larger buffer', async () => {
    const s = setup()
    await s.keep(H, 1, 10, { read: async () => bytes(1000).subarray(5, 15) })
    expect(s.db.stores.get(KEPT).get(`d:${H}:1`).buffer.byteLength).toBe(10)
  })
  it('the book opened longest ago goes first, and opening counts', async () => {
    const s = setup()
    await s.keep(H, 1, 40); await s.keep(H, 2, 40)
    await s.read(H, 1, 40) // 2 is now the older one
    await s.keep(H, 3, 40)
    expect(await names(s.kept)).toEqual(['a1', 'a3'])
    expect([...s.db.stores.get(KEPT).keys()].sort()).toEqual([`d:${H}:1`, `d:${H}:3`, `m:${H}:1`, `m:${H}:3`])
  })
  it('holds the room exactly, and at most so many books', async () => {
    const s = setup()
    await s.keep(H, 1, 60); await s.keep(H, 2, 40)
    expect(await s.total()).toBe(100)
    await s.keep(H, 3, 1)
    expect([await names(s.kept), await s.total()]).toEqual([['a2', 'a3'], 41])
    const many = setup({ room: 10_000 })
    for (let i = 0; i <= KEPT_MAX; i++) await many.keep(H, i, 1)
    expect((await many.kept.list()).length).toBe(KEPT_MAX)
  })
  it('a book larger than the room is not kept, is not read for that, and pushes nothing out', async () => {
    const s = setup()
    await s.keep(H, 1, 40)
    let asked = 0
    expect(await s.keep(H, 2, 101, { read: async () => { asked++; return bytes(101) } })).toBe('too-large')
    expect([asked, await names(s.kept)]).toEqual([0, ['a1']])
    expect(KEPT_ROOM).toBe(64 * 1024 * 1024)
  })
  it('two tabs share the room and never go over it', async () => {
    const one = setup(); const two = setup({ db: one.db })
    await Promise.all([one.keep(H, 1, 40), two.keep(H, 2, 40), one.keep(H, 3, 40), two.keep(H, 4, 40)])
    expect(await one.total()).toBeLessThanOrEqual(100)
    expect((await one.kept.list()).length).toBe(2)
  })
  it('a write that fails keeps what was there and says nothing was kept', async () => {
    const s = setup()
    await s.keep(H, 1, 60)
    s.db.fail = Object.assign(new Error('full'), { name: 'QuotaExceededError' })
    expect(await s.keep(H, 2, 60)).toBe(false)
    s.db.fail = null
    expect(await names(s.kept)).toEqual(['a1'])
  })
  it('keeps nothing where the browser says it has little room left, or where there is no database', async () => {
    const s = setup({ estimate: async () => ({ quota: 100e6, usage: 99e6 }) })
    expect(await s.keep(H, 1, 40)).toBe(false)
    expect(await setup({ estimate: async () => ({ quota: 1e9, usage: 0 }) }).keep(H, 1, 40)).toBe('kept')
    expect(await setup({ estimate: async () => { throw new Error('no') } }).keep(H, 1, 40)).toBe('kept')
    const none = createKeptBooks(null)
    expect([none.on, await none.keep({ h: H, i: 1, size: 1, read: async () => bytes(1) }), await none.get(H, 1), await none.list()]).toEqual([false, false, null, []])
  })
  it('does not keep what arrived short, what is not a torrent\'s, or a torrent removed meanwhile', async () => {
    const s = setup()
    expect(await s.keep(H, 1, 40, { read: async () => bytes(39) })).toBe(false)
    expect(await s.keep(H, 1, 40, { read: async () => { throw new Error('gone') } })).toBe(false)
    expect(await s.keep('nonsense', 1, 40)).toBe(false)
    expect(await s.keep(H, -1, 40)).toBe(false)
    expect(await s.keep(H, 1, 40, { alive: () => false })).toBe(false)
    expect(await names(s.kept)).toEqual([])
  })
  it.each([
    ['other bytes', m => { m.set(`d:${H}:1`, bytes(40, 9)) }],
    ['too few bytes', m => { m.set(`d:${H}:1`, bytes(39, 1)) }],
    ['no bytes', m => { m.delete(`d:${H}:1`) }],
    ['bytes that are no bytes', m => { m.set(`d:${H}:1`, 'text') }],
    ['a record it cannot read', m => { m.set(`m:${H}:1`, { v: 9 }) }]
  ])('a damaged one (%s) is dropped, so that it is fetched anew', async (_, harm) => {
    const s = setup()
    await s.keep(H, 1, 40)
    harm(s.db.stores.get(KEPT))
    expect(await s.read(H, 1, 40)).toBe(null)
    expect([...s.db.stores.get(KEPT).keys()]).toEqual([])
  })
  it('the drop of a damaged one leaves the copy another tab wrote meanwhile', async () => {
    const s = setup()
    await s.keep(H, 1, 40)
    const store = s.db.stores.get(KEPT)
    const good = store.get(`d:${H}:1`)
    store.set(`d:${H}:1`, bytes(40, 9))
    const tx = s.db.tx
    s.db.tx = async (...a) => { const out = await tx(...a); if (a[1] === 'readonly') store.set(`d:${H}:1`, good); return out }
    expect(await s.read(H, 1, 40)).toBe(null)
    expect(await names(s.kept)).toEqual(['a1'])
  })
  it('another file or another length than the library knows is not given', async () => {
    const s = setup()
    await s.keep(H, 1, 40)
    expect(await s.kept.get(H, 1, { path: 'Lanterns/other.epub', size: 40 })).toBe(null)
    await s.keep(H, 1, 40)
    expect(await s.kept.get(H, 1, { size: 41 })).toBe(null)
    await s.keep(H, 1, 40)
    expect(await s.kept.get(H, 1)).toEqual(bytes(40, 1))
  })
  it('a read that fails drops nothing', async () => {
    const s = setup()
    await s.keep(H, 1, 40)
    s.db.fail = new Error('closed')
    expect(await s.read(H, 1, 40)).toBe(null)
    s.db.fail = null
    expect(await names(s.kept)).toEqual(['a1'])
  })
  it('removes one, a torrent\'s, what left the library, or all', async () => {
    const s = setup({ room: 1000 })
    await s.keep(H, 1, 10); await s.keep(H, 2, 10); await s.keep(G, 1, 10); await s.keep(G, 2, 10)
    await s.kept.remove(H, 1)
    expect(await names(s.kept)).toEqual(['a2', 'b1', 'b2'])
    await s.kept.removeTorrent(G)
    expect(await names(s.kept)).toEqual(['a2'])
    await s.keep(G, 1, 10)
    await s.kept.prune({ status: () => ({ readOnly: false }), has: h => h === G })
    expect(await names(s.kept)).toEqual(['b1'])
    await s.kept.clear()
    expect([await names(s.kept), s.db.stores.get(KEPT).size]).toEqual([[], 0])
  })
  it('a library that cannot be written (a newer page\'s, or damaged) says nothing of what left it', async () => {
    const s = setup()
    await s.keep(H, 1, 10); await s.keep(G, 1, 10)
    await s.kept.prune({ status: () => ({ readOnly: true }), has: () => false })
    expect(await names(s.kept)).toEqual(['a1', 'b1'])
  })
  it('says how much', () => {
    expect(KEPT_TEXT.total(2, 3 * 1024 * 1024)).toBe('2 books · 3.0 MB of 64 MB')
  })
})
