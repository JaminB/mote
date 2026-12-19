import { describe, it, expect } from 'vitest'
import { afterKeep, reconcile, runSync, mirrorRemoval, mirrorInstall, uploadPackage, serial, OFFER_TEXT, diskSyncDue, DISK_SYNC_EVERY } from '../js/plugin-disksync.js'
import { compareVersions } from '../js/plugin-manifest.js'

const p = (id, version, sha256) => ({ id, version, sha256 })
const R = (args) => reconcile(args, compareVersions)

describe('plugin-disksync: deciding', () => {
  it('pushes what only this browser has, and keeps agreed packages agreed', () => {
    const r = R({ local: [p('a.x', '1.0.0', 'A')], remote: [], memo: null })
    expect(r).toMatchObject({ push: ['a.x'], del: [], offer: [], gone: [] })
    const same = R({ local: [p('a.x', '1.0.0', 'A')], remote: [p('a.x', '1.0.0', 'A')], memo: null })
    expect(same.memo.agreed).toEqual({ 'a.x': 'A' })
    expect(same.push).toEqual([])
  })
  it('offers what only the disk has, and never installs it', () => {
    const r = R({ local: [], remote: [p('b.x', '2.0.0', 'B')], memo: null })
    expect(r.offer).toEqual([{ id: 'b.x', version: '2.0.0', sha256: 'B', why: 'new' }])
    expect(OFFER_TEXT.new).toMatch('not installed')
  })
  it('asks before treating a removal elsewhere as a removal here', () => {
    const r = R({ local: [p('a.x', '1.0.0', 'A')], remote: [], memo: { agreed: { 'a.x': 'A' } } })
    expect(r.gone).toEqual(['a.x'])
    expect(r.push).toEqual([])
  })
  it('deletes the disk copy of a plugin removed here, unless a different one arrived since', () => {
    const memo = { agreed: {}, removed: { 'a.x': 'A', 'c.x': 'C' } }
    const r = R({ local: [], remote: [p('a.x', '1.0.0', 'A'), p('c.x', '1.1.0', 'C2')], memo })
    expect(r.del).toEqual(['a.x'])
    expect(r.offer).toEqual([{ id: 'c.x', version: '1.1.0', sha256: 'C2', why: 'new' }])
    expect(r.memo.removed).toEqual({ 'a.x': 'A' })
    // a removal the disk no longer has is forgotten; reinstalling here clears it
    expect(R({ local: [], remote: [], memo }).memo.removed).toEqual({})
    expect(R({ local: [p('a.x', '1.0.0', 'A')], remote: [p('c.x', '1.0.0', 'C')], memo }).memo.removed).toEqual({ 'c.x': 'C' })
  })
  it('settles a package that changed on one side only, and offers a real conflict', () => {
    const agreed = { agreed: { 'a.x': 'A1' } }
    // changed here: push
    expect(R({ local: [p('a.x', '1.1.0', 'A2')], remote: [p('a.x', '1.0.0', 'A1')], memo: agreed }).push).toEqual(['a.x'])
    // changed on disk: offer as an update (newer) or conflict (not newer)
    expect(R({ local: [p('a.x', '1.0.0', 'A1')], remote: [p('a.x', '1.1.0', 'A2')], memo: agreed }).offer[0].why).toBe('update')
    expect(R({ local: [p('a.x', '1.0.0', 'A1')], remote: [p('a.x', '0.9.0', 'A0')], memo: agreed }).offer[0].why).toBe('conflict')
    // changed on both sides, nothing agreed: the newer side wins; equal or older disk is offered
    expect(R({ local: [p('a.x', '2.0.0', 'L')], remote: [p('a.x', '1.0.0', 'D')], memo: null }).push).toEqual(['a.x'])
    expect(R({ local: [p('a.x', '1.0.0', 'L')], remote: [p('a.x', '2.0.0', 'D')], memo: null }).offer[0].why).toBe('update')
    expect(R({ local: [p('a.x', '1.0.0', 'L')], remote: [p('a.x', '1.0.0', 'D')], memo: null }).offer[0].why).toBe('conflict')
  })
})

function fakeBridgeStore ({ unavailable = false, failPut = [], failDel = [] } = {}) {
  const disk = new Map()
  const err = (status, msg) => Object.assign(new Error(msg), { status })
  return {
    disk,
    t: {
      list: async () => { if (unavailable) throw err(409, 'plugin storage is unavailable'); return [...disk.values()].map(({ id, version, sha256 }) => ({ id, version, sha256 })) },
      put: async (id, zip) => { if (failPut.includes(id)) throw err(400, 'rejected'); const r = { id, version: zip.version, sha256: zip.sha }; disk.set(id, r); return r },
      del: async id => { if (failDel.includes(id)) throw err(unavailable ? 409 : 500, 'nope'); disk.delete(id); return { deleted: id } }
    }
  }
}
const local = (id, version, sha) => ({ id, version, sha256: sha, zip: { version, sha } })

describe('plugin-disksync: running against the bridge', () => {
  it('pushes, deletes and reports offers', async () => {
    const b = fakeBridgeStore()
    b.disk.set('old.x', { id: 'old.x', version: '1.0.0', sha256: 'O' })
    b.disk.set('new.x', { id: 'new.x', version: '1.0.0', sha256: 'N' })
    const r = await runSync(b.t, [local('a.x', '1.0.0', 'A')], { agreed: {}, removed: { 'old.x': 'O' } }, compareVersions)
    expect(r.state).toBe('synced')
    expect([...b.disk.keys()].sort()).toEqual(['a.x', 'new.x'])
    expect(r.offer.map(o => o.id)).toEqual(['new.x'])
    expect(r.memo).toEqual({ agreed: { 'a.x': 'A' }, removed: {} })
  })
  it('does nothing when the bridge keeps no data, and reports other failures', async () => {
    const off = await runSync(fakeBridgeStore({ unavailable: true }).t, [local('a.x', '1.0.0', 'A')], null, compareVersions)
    expect(off).toMatchObject({ state: 'unavailable', offer: [], gone: [] })
    const down = await runSync({ list: async () => { throw new Error('offline') } }, [], null, compareVersions)
    expect(down).toMatchObject({ state: 'error', error: 'offline' })
    const b = fakeBridgeStore({ failPut: ['a.x'], failDel: ['old.x'] })
    b.disk.set('old.x', { id: 'old.x', version: '1.0.0', sha256: 'O' })
    const r = await runSync(b.t, [local('a.x', '1.0.0', 'A')], { removed: { 'old.x': 'O' } }, compareVersions)
    expect(r.state).toBe('error')
    expect(r.error).toBe('old.x: nope') // deletes go first
    expect(r.memo.removed).toEqual({ 'old.x': 'O' }) // tried again next time
  })
  it('mirrors an install and a removal right away when it can, and remembers when it cannot', async () => {
    const b = fakeBridgeStore()
    let memo = await mirrorInstall(b.t, local('a.x', '1.0.0', 'A'), { removed: { 'a.x': 'old' } })
    expect(memo).toEqual({ agreed: { 'a.x': 'A' }, removed: {} })
    expect(await mirrorInstall(null, local('b.x', '1.0.0', 'B'), null)).toEqual({ agreed: {}, removed: {} })
    expect(await mirrorInstall(fakeBridgeStore({ failPut: ['c.x'] }).t, local('c.x', '1.0.0', 'C'), null)).toEqual({ agreed: {}, removed: {} })
    // the page's "keep" on a disk-removal notice: it needs to know whether the bridge took it
    expect((await uploadPackage(fakeBridgeStore({ failPut: ['c.x'] }).t, local('c.x', '1.0.0', 'C'), null)).ok).toBe(false)
    expect((await uploadPackage(null, local('c.x', '1.0.0', 'C'), null)).ok).toBe(false)
    expect(await uploadPackage(fakeBridgeStore().t, local('c.x', '1.0.0', 'C'), null)).toEqual({ memo: { agreed: { 'c.x': 'C' }, removed: {} }, ok: true })
    memo = await mirrorRemoval(b.t, 'a.x', 'A', memo)
    expect(memo).toEqual({ agreed: {}, removed: {} })
    expect(b.disk.size).toBe(0)
    expect(await mirrorRemoval(null, 'a.x', 'A', null)).toEqual({ agreed: {}, removed: {} }) // never mirrored: leaves no trace
    expect(await mirrorRemoval(null, 'a.x', 'A', { agreed: { 'a.x': 'A' }, removed: {} })).toEqual({ agreed: {}, removed: { 'a.x': 'A' } })
    expect(await mirrorRemoval(fakeBridgeStore({ failDel: ['a.x'] }).t, 'a.x', 'A', null)).toEqual({ agreed: {}, removed: { 'a.x': 'A' } })
    expect(await mirrorRemoval(fakeBridgeStore({ unavailable: true, failDel: ['a.x'] }).t, 'a.x', 'A', null)).toEqual({ agreed: {}, removed: {} })
  })
})

describe('plugin-disksync: ordering against changes made meanwhile', () => {
  it('reads the installed plugins after the bridge answers, so a removal during the listing is not re-uploaded', async () => {
    const b = fakeBridgeStore()
    let installed = [local('a.x', '1.0.0', 'A')]
    const list = b.t.list
    b.t.list = async () => { const r = await list(); installed = []; return r } // removed here while the list was on its way
    const r = await runSync(b.t, () => installed, { agreed: {}, removed: {} }, compareVersions)
    expect(b.disk.size).toBe(0)
    expect(r.memo.agreed).toEqual({})
  })
  it('deletes before it uploads, so a delete waits on nothing (the window for a copy put there meanwhile is one request)', async () => {
    const b = fakeBridgeStore()
    b.disk.set('old.x', { id: 'old.x', version: '1.0.0', sha256: 'O' })
    const order = []
    const put = b.t.put; const del = b.t.del
    b.t.put = async (...a) => { order.push('put'); return put(...a) }
    b.t.del = async (...a) => { order.push('del'); return del(...a) }
    await runSync(b.t, [local('a.x', '1.0.0', 'A')], { agreed: {}, removed: { 'old.x': 'O' } }, compareVersions)
    expect(order).toEqual(['del', 'put'])
  })
  it('an install that could not be copied forgets the old agreement, so the next sync uploads it rather than calling it removed', async () => {
    const memo = { agreed: { 'a.x': 'A' }, removed: {} }
    const r = await uploadPackage(fakeBridgeStore({ failPut: ['a.x'] }).t, local('a.x', '1.1.0', 'B'), memo)
    expect(r).toEqual({ memo: { agreed: {}, removed: {} }, ok: false })
    expect(reconcile({ local: [local('a.x', '1.1.0', 'B')], remote: [], memo: r.memo }, compareVersions).push).toEqual(['a.x'])
    // the same package failing again keeps its own agreement (nothing new to upload)
    const same = await uploadPackage(null, local('a.x', '1.0.0', 'A'), memo)
    expect(same.memo.agreed).toEqual({ 'a.x': 'A' })
  })
  it('serial runs one job at a time, in order, and a failure does not stop the next', async () => {
    const run = serial()
    const seen = []
    let open
    const first = run(() => new Promise(resolve => { open = resolve })).then(v => seen.push('first ' + v))
    const second = run(async () => { seen.push('second'); throw new Error('x') }).catch(e => seen.push('caught ' + e.message))
    const third = run(async () => seen.push('third'))
    await Promise.resolve(); await Promise.resolve()
    expect(seen).toEqual([])
    open(1)
    await Promise.all([first, second, third])
    expect(seen).toEqual(['first 1', 'second', 'caught x', 'third'])
  })
})

// A browser paired after start-up (the #b= link) has a bridge only from then on: its disk must be read
// as soon as it is there, not a minute later, and again on entering the plugins section.
describe('plugin-disksync: when to read the bridge\'s disk', () => {
  const base = { now: 100000, last: 99000, key: 'on', lastKey: 'on', view: 'home', lastView: 'home' }
  it('reads it the moment a bridge with a plugin store appears or changes', () => {
    expect(diskSyncDue({ ...base, lastKey: 'off' })).toBe(true)
    expect(diskSyncDue({ ...base, lastKey: '' })).toBe(true)
    expect(diskSyncDue({ ...base, key: 'off', lastKey: 'on' })).toBe(true) // gone: clear the offers
  })
  it('reads it on entering the plugins section, even while plugins are held (an offer runs no code)', () => {
    expect(diskSyncDue({ ...base, view: 'plugins', lastView: 'home' })).toBe(true)
    expect(diskSyncDue({ ...base, view: 'plugins', lastView: 'plugins' })).toBe(false)
  })
  it('otherwise once a minute, and never twice for nothing', () => {
    expect(diskSyncDue(base)).toBe(false)
    expect(diskSyncDue({ ...base, now: base.last + DISK_SYNC_EVERY + 1 })).toBe(true)
    expect(diskSyncDue({ ...base, key: 'off', lastKey: 'off', now: base.last + DISK_SYNC_EVERY + 1 })).toBe(false)
  })
  it('reconciling a fresh browser against a bridge that holds a plugin offers it for install', async () => {
    const t = { list: async () => [{ id: 'a.b', version: '1.0.0', sha256: 'x' }], put: async () => { throw new Error('no') }, del: async () => {} }
    const r = await runSync(t, [], { agreed: {}, removed: {} }, () => 0)
    expect(r.offer).toEqual([{ id: 'a.b', version: '1.0.0', sha256: 'x', why: 'new' }])
    expect(OFFER_TEXT[r.offer[0].why]).toMatch('bridge')
  })
})

// CodeRabbit on 572b795: a failed "keep it on the disk" saved a memo without the agreement, so the next
// sync read the missing copy as an ordinary upload and the notice (the way to retry) went away
describe('plugin-disksync: a failed keep keeps its notice', () => {
  it('only an accepted upload changes the memo; a refused one leaves the agreement, so the copy stays "gone"', async () => {
    const memo = { agreed: { 'org.a.x': 'h1' }, removed: {} }
    const refused = { put: async () => { throw new Error('down') } }
    const out = await uploadPackage(refused, { id: 'org.a.x', sha256: 'h1', zip: new Uint8Array(1) }, { ...memo, agreed: {} })
    expect(out.ok).toBe(false)
    const kept = afterKeep(memo, out)
    expect(kept).toBe(memo)
    expect(reconcile({ local: [{ id: 'org.a.x', version: '1.0.0', sha256: 'h1' }], remote: [], memo: kept }, () => 0).gone).toEqual(['org.a.x'])
    const ok = await uploadPackage({ put: async () => ({ sha256: 'h1' }) }, { id: 'org.a.x', sha256: 'h1', zip: new Uint8Array(1) }, { ...memo, agreed: {} })
    expect(afterKeep(memo, ok)).toBe(ok.memo)
  })
})
