import { describe, it, expect, beforeAll } from 'vitest'
import { Store, MANIFEST, PREFIX, FORMAT, TARGET, bucketOf, bitsFor, idBits, encode, decode, isQuota } from '../js/db.js'
import { MemStorage, QuotaExceededError } from './storage.js'

const H = n => n.toString(16).padStart(8, '0') + 'a'.repeat(32)
const doc = (n, u = 1, more = {}) => ({ h: H(n), u, n: 'item ' + n, ...more })
const segKeys = s => [...s.m.keys()].filter(k => k.startsWith(PREFIX + 's'))

async function saved (storage) { const s = new Store(storage); await s.load(); return s }

describe('db: buckets', () => {
  it('uses the top bits of an info-hash, FNV for other ids', () => {
    expect(idBits('ffffffff' + 'f'.repeat(32))).toBe(0xffffffff)
    expect(bucketOf('80000000' + '0'.repeat(32), 1)).toBe(1)
    expect(bucketOf('7fffffff' + '0'.repeat(32), 1)).toBe(0)
    expect(bucketOf(H(5), 0)).toBe(0)
    expect(idBits('_cols')).toBe(idBits('_cols'))
    expect(idBits('_cols')).not.toBe(idBits('_colt'))
  })

  it('doubles past twice the target per segment, halves under a quarter, holds between', () => {
    expect(bitsFor(0, 0)).toBe(0)
    expect(bitsFor(TARGET * 1.9, 0)).toBe(0)
    expect(bitsFor(TARGET * 2.1, 0)).toBe(2)
    expect(bitsFor(TARGET * 3, 2)).toBe(2)
    expect(bitsFor(TARGET * 0.9, 2)).toBe(0)
    expect(bitsFor(TARGET * 1e6, 0)).toBe(10)
  })

  it('encodes compressed and decodes both forms', async () => {
    const z = await encode({ a: 'x'.repeat(100) })
    expect(z[0]).toBe('z')
    expect(z.length).toBeLessThan(60)
    expect(await decode(z)).toEqual({ a: 'x'.repeat(100) })
    expect(await decode('{"b":1}')).toEqual({ b: 1 })
  })
})

describe('db: store', () => {
  it('starts empty, commits, loads back', async () => {
    const st = new MemStorage()
    const s = new Store(st)
    expect(await s.load()).toBeNull()
    s.put(H(1), doc(1)); s.put(H(2), doc(2))
    expect(s.size).toBe(2)
    await s.commit({ prefs: { a: 1 } })
    const m = JSON.parse(st.getItem(MANIFEST))
    expect(m).toMatchObject({ v: FORMAT, b: 0, meta: { prefs: { a: 1 } } })
    const again = new Store(st)
    expect(await again.load()).toEqual({ prefs: { a: 1 } })
    expect(again.get(H(2))).toEqual(doc(2))
    expect([...again.ids()]).toHaveLength(2)
    expect(again.bytes()).toBe(s.bytes())
  })

  it('a change rewrites one segment, not the library', async () => {
    const st = new MemStorage()
    const s = new Store(st)
    for (let i = 0; i < 300; i++) s.put(H(i * 14316550), doc(i, 1, { pad: 'p'.repeat(600) + i }))
    await s.commit()
    const bits = s.bits
    expect(bits).toBeGreaterThan(1)
    const before = new Map(segKeys(st).map(k => [k, st.getItem(k)]))
    st.writes = 0
    s.put(H(7 * 14316550), doc(7, 2))
    await s.commit()
    expect(st.writes).toBe(2) // one segment + the manifest
    const after = segKeys(st)
    expect(after.filter(k => !before.has(k))).toHaveLength(1)
    expect(after).toHaveLength(before.size) // the old copy of that segment is gone
    expect((await saved(st)).get(H(7 * 14316550)).u).toBe(2)
  })

  it('deleting the last document of a segment removes the segment', async () => {
    const st = new MemStorage()
    const s = new Store(st)
    s.put(H(1), doc(1)); await s.commit()
    s.del(H(1)); s.del(H(99)); await s.commit()
    expect(segKeys(st)).toEqual([])
    expect((await saved(st)).size).toBe(0)
  })

  it('grows and shrinks the bucket count as the library does', async () => {
    const st = new MemStorage()
    const s = new Store(st)
    for (let i = 0; i < 4000; i++) s.put(H(i * 1000003), doc(i, 1, { pad: 'q'.repeat(80) }))
    await s.commit()
    expect(s.bits).toBeGreaterThan(2)
    for (let i = 10; i < 4000; i++) s.del(H(i * 1000003))
    await s.commit()
    expect(s.bits).toBe(0)
    expect(segKeys(st)).toHaveLength(1)
    expect((await saved(st)).size).toBe(10)
  })
})

describe('db: torn writes', () => {
  // few but big documents: as many segments, and so as many writes to die at, as a library of many small ones
  async function library (st, n, u) {
    const s = new Store(st)
    await s.load()
    for (let i = 0; i < n; i++) s.put(H(i * 21474836), doc(i, u, { pad: 'r'.repeat(960) }))
    return s
  }

  describe('dying at any write of a commit leaves the old library or the new one, never less', () => {
    // a test for each write, since each packs and unpacks the library twice
    const WRITES = 9 // eight segments and the manifest
    let st0
    beforeAll(async () => { st0 = new MemStorage(); await (await library(st0, 200, 1)).commit() })
    const again = async () => { const st = new MemStorage(); st.m = new Map(st0.m); const s = await library(st, 200, 2); st.writes = 0; return { st, s } }

    it(`a commit of every document takes ${WRITES}`, async () => {
      const { st, s } = await again()
      await s.commit()
      expect(st.writes).toBe(WRITES)
    })
    it.each(Array.from({ length: WRITES + 1 }, (_, i) => i + 1))('at write %i', async k => {
      const { st, s } = await again()
      st.failAt = k
      await s.commit().catch(() => {})
      st.failAt = null
      const back = await saved(st)
      expect(back.size).toBe(200)
      const us = new Set([...back.docs.values()].map(d => d.u))
      expect(us.size).toBe(1) // all old or all new
      expect([1, 2]).toContain([...us][0])
      if (k > WRITES) expect([...us][0]).toBe(2)
    })
  })

  it('a failed commit cleans up what it wrote and changes nothing', async () => {
    const st = new MemStorage()
    const s = await library(st, 10, 1)
    await s.commit()
    const snapshot = new Map(st.m)
    s.put(H(1), doc(1, 5, { pad: 'x'.repeat(5000) }))
    st.quota = [...st.m.values()].reduce((n, v) => n + v.length, 0) + 100
    await expect(s.commit()).rejects.toMatchObject({ quota: true })
    expect(st.m).toEqual(snapshot)
    expect(s.dirty.size).toBe(1) // still to be saved
  })

  it('only a full store is reported as one; any other failure keeps its own error', async () => {
    const st = new MemStorage()
    const s = await library(st, 3, 1)
    st.quota = 10
    await expect(s.commit()).rejects.toMatchObject({ quota: true, cause: expect.any(QuotaExceededError), merged: [] })
    st.quota = Infinity; st.failAt = 1
    const err = await s.commit().catch(e => e)
    expect(err.message).toBe('killed')
    expect(err.quota).toBeUndefined()
    for (const full of [{ name: 'NS_ERROR_DOM_QUOTA_REACHED' }, { code: 22 }, { code: 1014 }]) expect(isQuota(full)).toBe(true)
    for (const other of [null, undefined, new Error('x'), { code: 18 }]) expect(isQuota(other)).toBe(false)
  })

  it('sweeps orphaned segments once they are old', async () => {
    let t = 1_000_000
    const st = new MemStorage()
    const s = new Store(st, { now: () => t })
    s.put(H(1), doc(1)); await s.commit()
    st.setItem(PREFIX + 's0.' + (t - 1).toString(36) + '-x', 'orphan')
    expect(s.sweep()).toBe(0) // too young: may be another tab's commit in progress
    t += 11 * 60000
    expect(s.sweep()).toBe(1)
    expect(segKeys(st)).toHaveLength(1)
    expect(new Store({ getItem: () => null }).sweep()).toBe(0) // no key listing: nothing to do
  })
})

describe('db: what cannot be read', () => {
  it('a newer manifest throws newer; a broken one or a missing segment throws damaged', async () => {
    const st = new MemStorage()
    st.setItem(MANIFEST, JSON.stringify({ v: FORMAT + 1, id: 'x', s: {} }))
    await expect(new Store(st).load()).rejects.toMatchObject({ newer: true })
    st.setItem(MANIFEST, '{nope')
    await expect(new Store(st).load()).rejects.toMatchObject({ damaged: true })
    st.setItem(MANIFEST, 'null')
    await expect(new Store(st).load()).rejects.toMatchObject({ damaged: true })
    st.setItem(MANIFEST, JSON.stringify({ v: FORMAT, id: 'x', s: { 0: 'gone' } }))
    await expect(new Store(st).load()).rejects.toMatchObject({ damaged: true })
    st.setItem(PREFIX + 's0.gone', 'zzz-not-deflate')
    await expect(new Store(st).load()).rejects.toMatchObject({ damaged: true })
  })
})

describe('db: two tabs', () => {
  it('a commit merges another tab\'s commit first; the newer stamp wins a conflict', async () => {
    const st = new MemStorage()
    const a = new Store(st); await a.load()
    a.put(H(1), doc(1, 1)); a.put(H(2), doc(2, 1)); await a.commit()
    const b = new Store(st); await b.load()
    a.put(H(1), doc(1, 5, { by: 'a' })); a.put(H(3), doc(3, 1)); await a.commit()
    b.put(H(1), doc(1, 3, { by: 'b' })); b.put(H(4), doc(4, 1)); b.del(H(2))
    const merged = await b.commit()
    expect(merged.map(([id]) => id).sort()).toEqual([H(1), H(3)])
    const back = await saved(st)
    expect(back.get(H(1)).by).toBe('a')
    expect(back.has?.(H(2)) ?? back.get(H(2))).toBeUndefined()
    expect(back.get(H(3))).toBeTruthy()
    expect(back.get(H(4))).toBeTruthy()
    expect(await a.refresh()).toHaveLength(2)
    expect(a.get(H(4))).toBeTruthy()
    expect(await a.refresh()).toEqual([])
  })

  it('merges across a change of bucket count, and when a bucket was emptied', async () => {
    const st = new MemStorage()
    const a = new Store(st); await a.load()
    a.put(H(1), doc(1)); await a.commit()
    const b = new Store(st); await b.load()
    for (let i = 10; i < 300; i++) a.put(H(i * 14316550), doc(i, 1, { pad: 'p'.repeat(600) }))
    await a.commit()
    expect(a.bits).toBeGreaterThan(0)
    b.put(H(2), doc(2)); await b.commit()
    const back = await saved(st)
    expect(back.size).toBe(292)
    // the other tab emptied a bucket we still hold
    const c = new Store(st); await c.load()
    const d = new Store(st); await d.load()
    for (const id of [...c.ids()]) c.del(id)
    await c.commit()
    expect(await d.refresh()).toHaveLength(292)
    expect(d.size).toBe(0)
  })

  it('a manifest that disappeared is written again in full', async () => {
    const st = new MemStorage()
    const a = new Store(st); await a.load()
    a.put(H(1), doc(1)); a.put(H(2), doc(2)); await a.commit()
    st.m.clear()
    a.put(H(3), doc(3)); await a.commit()
    expect((await saved(st)).size).toBe(3)
    expect(await new Store(new MemStorage()).refresh()).toEqual([])
  })

  it('without a lock, gives up rather than write over a tab that keeps committing', async () => {
    const st = new MemStorage()
    const a = new Store(st); await a.load()
    a.put(H(1), doc(1)); await a.commit()
    let n = 0
    const real = st.getItem.bind(st)
    st.getItem = k => { if (k === MANIFEST) { n++; return JSON.stringify({ v: FORMAT, id: 'other' + n, b: 0, s: JSON.parse(real(MANIFEST)).s }) } return real(k) }
    a.put(H(2), doc(2))
    await expect(a.commit()).rejects.toMatchObject({ busy: true })
  })
})

describe('db: review fixes', () => {
  it('a document changed while a commit compresses stays pending and is saved by the next one', async () => {
    const st = new MemStorage(); const s = new Store(st)
    s.put(H(1), doc(1, 1)); s.put(H(2), doc(2, 1))
    const p = s.commit()
    s.put(H(1), doc(1, 2, { by: 'later' })) // a bridge reply lands mid-commit
    s.del(H(2))
    await p
    expect(s.dirty.has(H(1))).toBe(true)
    expect(s.dirty.has(H(2))).toBe(true)
    await s.commit()
    const back = await saved(st)
    expect(back.get(H(1)).by).toBe('later')
    expect(back.get(H(2))).toBeUndefined()
  })

  it('loading while another tab commits and reclaims the old segments starts again from its manifest', async () => {
    const st = new MemStorage(); const a = new Store(st)
    for (let i = 0; i < 300; i++) a.put(H(i * 14316550), doc(i, 1, { pad: 'p'.repeat(600) }))
    await a.commit()
    const before = new Map(st.m)
    a.put(H(7 * 14316550), doc(7, 2)); await a.commit({}, { all: true }) // every segment rewritten, the old ones removed
    const after = new Map(st.m)
    const st2 = new MemStorage(); st2.m = new Map(before)
    let swapped = false
    const real = st2.getItem.bind(st2)
    st2.getItem = k => { const v = real(k); if (!swapped && k.startsWith(PREFIX + 's')) { swapped = true; st2.m = new Map(after) } return v }
    const b = new Store(st2)
    await b.load()
    expect(b.size).toBe(300)
    expect(b.get(H(7 * 14316550)).u).toBe(2)
  })
})
