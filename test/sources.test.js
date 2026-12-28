import { describe, it, expect } from 'vitest'
import {
  ALL, HERE, MERGE_LIMITS, counts, normalFilter, merge, sourceList, anyListed, findRemote, whoLists, itemOrigin, badgeOf, canAct,
  sameKeys, sameRemote, addedMs, mergeHits, ownShow, listsSig
} from '../js/sources.js'
import { checkListing, entryOf } from '../js/remotes.js'

const GB = 1024 ** 3

const H = n => String(n).padStart(40, 'a')
const e = (n, files = 1, extra = {}) => ({ h: H(n), n: 'item ' + n, files: Array.from({ length: files }, (_, i) => ({ p: `f${i}.bin`, l: 1 })), ...extra })
const remotes = [{ id: 'r1', name: 'desk' }, { id: 'r2', name: 'attic-computer-upstairs' }]
const lists = (a, b) => new Map([['r1', { entries: a }], ['r2', { entries: b }]])
const online = new Map([['r1', 'online'], ['r2', 'online']])

describe('sources: normalFilter', () => {
  it('keeps all, here and a connected bridge; anything else is all', () => {
    expect(normalFilter(ALL, remotes)).toBe(ALL)
    expect(normalFilter(HERE, [])).toBe(HERE)
    expect(normalFilter('r2', remotes)).toBe('r2')
    expect(normalFilter('gone', remotes)).toBe(ALL)
    expect(normalFilter(undefined)).toBe(ALL)
  })
})

describe('sources: counts', () => {
  it('counts bridges per state', () => {
    expect(counts(new Map([['a', 'online'], ['b', 'offline'], ['c', 'online']]))).toEqual({ online: 2, offline: 1 })
    expect(counts(undefined)).toEqual({})
  })
})

describe('sources: merge', () => {
  it('with no list merged, the library as it is (same array, no origin)', () => {
    const local = [e(1)]
    const m = merge({ local, remotes, listings: new Map(), status: new Map() })
    expect(m.entries).toBe(local)
    expect(m.origin).toBeNull()
    expect(m.byHash).toBeNull()
  })
  it('here: the library untouched, whatever the bridges have', () => {
    const local = [e(1)]
    const m = merge({ local, remotes, listings: lists([e(2)], []), status: online, filter: HERE })
    expect(m.entries).toBe(local)
    expect(m.origin).toBeNull()
  })
  it('all: local first, a torrent here and there is one entry and the local one wins', () => {
    const mine = e(1); const theirs = e(1, 3); const other = e(2)
    const m = merge({ local: [mine], remotes, listings: lists([theirs, other], []), status: online })
    expect(m.entries).toEqual([mine, other])
    expect(m.entries[0]).toBe(mine)
    expect(m.origin.get(H(1))).toEqual({ here: true, from: ['r1'] })
    expect(m.origin.get(H(2))).toEqual({ here: false, from: ['r1'] })
    expect([...m.remote.keys()]).toEqual([H(2)])
    expect(m.byHash.get(H(1))).toBe(mine)
    expect(m.truncated).toBe(false)
  })
  it('two bridges with one torrent: the first connected wins, the other is remembered', () => {
    const a = e(5); const b = e(5, 2)
    const m = merge({ local: [], remotes, listings: lists([a], [b]), status: online })
    expect(m.entries).toEqual([a])
    expect(m.entries[0]).toBe(a)
    expect(m.origin.get(H(5))).toEqual({ here: false, from: ['r1', 'r2'] })
  })
  it('a bridge alone: its list, with the copy here where this device has one', () => {
    const mine = e(1); const t1 = e(1, 3); const t3 = e(3)
    const m = merge({ local: [mine, e(9)], remotes, listings: lists([t1, t3], [e(4)]), status: online, filter: 'r1' })
    expect(m.entries).toEqual([mine, t3])
    expect(m.entries[0]).toBe(mine)
    expect(m.byHash.has(H(9))).toBe(false)
    expect(m.byHash.has(H(4))).toBe(false)
    expect(m.origin.get(H(9)).here).toBe(true)
  })
  it('a filter on a bridge that is gone falls back to all', () => {
    const m = merge({ local: [], remotes: [remotes[0]], listings: lists([e(1)], [e(2)]), status: online, filter: 'r2' })
    expect(m.entries.map(x => x.h)).toEqual([H(1)])
  })
  it('a revoked, bad or gone bridge leaves at once; one not answering stays', () => {
    const listings = lists([e(1)], [e(2)])
    for (const st of ['revoked', 'bad', 'gone', 'nobridge']) {
      const m = merge({ local: [], remotes, listings, status: new Map([['r1', 'offline'], ['r2', st]]) })
      expect(m.entries.map(x => x.h)).toEqual([H(1)])
    }
    // asked again: the last list stays meanwhile
    expect(merge({ local: [], remotes, listings, status: new Map() }).entries).toHaveLength(2)
  })
  it('a revoked bridge alone shows nothing (and is not this device)', () => {
    const m = merge({ local: [e(7)], remotes, listings: lists([e(1)], []), status: new Map([['r1', 'revoked']]), filter: 'r1' })
    expect(m.entries).toEqual([])
    expect(m.origin.size).toBe(0)
  })
  it('stops at the merge limits and says so', () => {
    const many = Array.from({ length: MERGE_LIMITS.torrents + 5 }, (_, i) => e(i + 1, 0))
    const m = merge({ local: [], remotes, listings: lists(many, []), status: online })
    expect(m.remote.size).toBe(MERGE_LIMITS.torrents)
    expect(m.truncated).toBe(true)
    const fat = [e(1, MERGE_LIMITS.files - 1), e(2, 2), e(3, 1)]
    const f = merge({ local: [], remotes, listings: lists(fat, []), status: online })
    expect(f.entries.map(x => x.h)).toEqual([H(1), H(3)])
    expect(f.truncated).toBe(true)
    expect(f.origin.has(H(2))).toBe(false)
  })
  it('a hostile list reaches it only through checkListing', () => {
    const raw = checkListing({ v: 1, name: 'x', torrents: [{ infoHash: 'B'.repeat(40), name: 'Night Film', added: 5, files: [{ path: 'Night Film (1922).mkv', length: GB }] }, { infoHash: 'nope', name: 'bad', files: [] }, '<script>'] })
    const entries = raw.torrents.map(t => entryOf(t))
    const m = merge({ local: [], remotes, listings: lists(entries, []), status: online })
    expect(m.entries.map(x => x.h)).toEqual(['b'.repeat(40)])
    expect(raw.dropped).toBe(2)
  })
})

describe('sources: sourceList', () => {
  it('all and this device first, then each bridge with its state and count', () => {
    const listings = lists([e(1), e(2)], [e(2), e(3)])
    const l = sourceList({ remotes, listings, status: new Map([['r1', 'online'], ['r2', 'offline']]), filter: 'r2', localCount: 4, has: h => h === H(1) })
    expect(l).toEqual([
      { id: ALL, name: 'all', short: 'all', state: 'online', count: 6, active: false },
      { id: HERE, name: 'this device', short: 'this device', state: 'online', count: 4, active: false },
      { id: 'r1', name: 'desk', short: 'desk', state: 'online', count: 2, active: false },
      { id: 'r2', name: 'attic-computer-upstairs', short: 'attic-computer-…', state: 'offline', count: 2, active: true }
    ])
  })
  it('a bridge without a merged list counts nothing; an unknown filter is all', () => {
    const l = sourceList({ remotes, listings: lists([e(1)], [e(2)]), status: new Map([['r1', 'revoked']]), filter: 'zz' })
    expect(l[0]).toMatchObject({ active: true, count: 1 })
    expect(l[2]).toMatchObject({ state: 'revoked', count: 0 })
    expect(l[3]).toMatchObject({ state: 'asking', count: 1 })
    expect(sourceList({})).toHaveLength(2)
  })
  it('whoLists: a bridge that answers, whatever another one does; one that is away only when none answers', () => {
    const a = { h: H(1) }
    const listings = new Map([['r1', { entries: [a] }], ['r2', { entries: [a, { h: H(2) }] }]])
    const ask = (h, r1, r2) => whoLists(h, { remotes: [{ id: 'r1' }, { id: 'r2' }], listings, status: new Map([['r1', r1], ['r2', r2]]) })
    expect(ask(H(1), 'offline', 'online')).toBe('here')
    expect(ask(H(2), 'offline', 'online')).toBe('here')
    expect(ask(H(2), 'online', 'offline')).toBe('away')
    expect(ask(H(1), 'offline', 'offline')).toBe('away')
    expect(ask(H(1), 'revoked', 'offline')).toBe('away')
    expect(ask(H(1), 'revoked', 'revoked')).toBe(null)
    expect(ask(H(3), 'online', 'online')).toBe(null)
    expect(whoLists(H(1), {})).toBe(null)
  })
  it('findRemote: the first merged list that has it, never a revoked one', () => {
    const a = e(1); const b = e(1, 2); const c = e(2)
    const listings = lists([a], [b, c])
    expect(findRemote(H(1), { remotes, listings, status: online })).toBe(a)
    expect(findRemote(H(1), { remotes, listings, status: new Map([['r1', 'revoked']]) })).toBe(b)
    expect(findRemote(H(2), { remotes, listings, status: new Map([['r2', 'gone']]) })).toBeNull()
    expect(findRemote(H(3), { remotes, listings, status: online })).toBeNull()
    expect(findRemote(H(1), { listings })).toBeNull()
  })
  it('anyListed: only when some bridge has a list merged', () => {
    expect(anyListed({ remotes, listings: new Map(), status: online })).toBe(false)
    const one = new Map([['r1', { entries: [e(1)] }]])
    expect(anyListed({ remotes, listings: one, status: new Map([['r1', 'revoked']]) })).toBe(false)
    expect(anyListed({ remotes, listings: one, status: online })).toBe(true)
    expect(anyListed({})).toBe(false)
  })
})

describe('sources: origin, badge, actions', () => {
  const origin = new Map([[H(1), { here: true, from: ['r1'] }], [H(2), { here: false, from: ['r1'] }], [H(3), { here: false, from: ['r2', 'r1'] }]])
  const names = new Map(remotes.map(r => [r.id, r.name]))
  it('an item with any file here is here; otherwise the bridges that have it', () => {
    expect(itemOrigin({ refs: [{ h: H(2) }, { h: H(1) }] }, origin)).toEqual({ here: true, from: ['r1'] })
    expect(itemOrigin({ refs: [{ h: H(2) }, { h: H(3) }] }, origin)).toEqual({ here: false, from: ['r1', 'r2'] })
    expect(itemOrigin({ refs: [{ h: H(9) }] }, origin)).toEqual({ here: true, from: [] })
    expect(itemOrigin({}, null)).toEqual({ here: true, from: [] })
    expect(itemOrigin(null, origin)).toEqual({ here: false, from: [] })
  })
  it('badge words only for items with no copy here', () => {
    expect(badgeOf({ here: true, from: ['r1'] }, names)).toBe('')
    expect(badgeOf({ here: false, from: ['r1'] }, names)).toBe('desk')
    expect(badgeOf({ here: false, from: ['r2', 'r1'] }, names)).toBe('attic-computer-… +1')
    expect(badgeOf({ here: false, from: ['zz'] }, names)).toBe('another bridge')
    expect(badgeOf({ here: false, from: [] }, names)).toBe('')
    expect(badgeOf(null)).toBe('')
  })
  it('canAct: the library acts only on what it holds', () => {
    expect(canAct(null, H(2))).toBe(true)
    expect(canAct(origin, H(1))).toBe(true)
    expect(canAct(origin, H(2))).toBe(false)
    expect(canAct(origin, H(9))).toBe(true)
  })
  it('sameRemote: the same torrents reading the same; a rename, a file or another day added is not', () => {
    const one = e(1, 2, { added: 100, size: 2 })
    const a = new Map([[one.h, one]])
    expect(sameRemote(a, a)).toBe(true)
    expect(sameRemote(a, new Map([[one.h, { ...one, files: one.files.map(f => ({ ...f })) }]]))).toBe(true) // a list read again, unchanged
    expect(sameRemote(a, new Map([[one.h, { ...one, n: 'renamed' }]]))).toBe(false)
    expect(sameRemote(a, new Map([[one.h, { ...one, added: 200 }]]))).toBe(false) // the same torrent on another bridge
    expect(sameRemote(a, new Map([[one.h, { ...one, files: [one.files[0], { p: 'other.bin', l: 1 }] }]]))).toBe(false)
    expect(sameRemote(a, new Map([[one.h, { ...one, files: [one.files[0], { ...one.files[1], l: 9 }] }]]))).toBe(false)
    expect(sameRemote(a, new Map([[one.h, { ...one, files: [one.files[0]] }]]))).toBe(false)
    expect(sameRemote(a, new Map([[one.h, { ...one, size: 9 }]]))).toBe(false)
    expect(sameRemote(a, new Map([[one.h, { ...one, files: undefined }]]))).toBe(false)
    expect(sameRemote(new Map([[one.h, { ...one, files: undefined }]]), new Map([[one.h, { ...one, files: undefined }]]))).toBe(true)
    expect(sameRemote(a, new Map([[one.h, null]]))).toBe(false)
    expect(sameRemote(a, new Map([[H(2), one]]))).toBe(false)
    expect(sameRemote(null, a)).toBe(false)
  })
  it('merges read again: the remote map changes with a renamed torrent, and between two bridges holding it', () => {
    const t = e(1, 1, { added: 100 })
    const m1 = merge({ remotes, listings: lists([t], []), status: online })
    const m2 = merge({ remotes, listings: lists([{ ...t, n: 'new name' }], []), status: online })
    expect(sameRemote(m1.remote, m2.remote)).toBe(false)
    const d = merge({ remotes, listings: lists([t], [{ ...t, added: 200 }]), status: online, filter: 'r1' })
    const at = merge({ remotes, listings: lists([t], [{ ...t, added: 200 }]), status: online, filter: 'r2' })
    expect(sameRemote(d.remote, at.remote)).toBe(false)
  })
  it('sameKeys: the same remote-only torrents, whatever the order or the objects', () => {
    const a = new Map([[H(1), {}], [H(2), {}]])
    expect(sameKeys(a, a)).toBe(true)
    expect(sameKeys(a, new Map([[H(2), 1], [H(1), 2]]))).toBe(true)
    expect(sameKeys(a, new Map([[H(1), 1]]))).toBe(false)
    expect(sameKeys(a, new Map([[H(1), 1], [H(3), 1]]))).toBe(false)
    expect(sameKeys(null, a)).toBe(false)
    expect(sameKeys(a, undefined)).toBe(false)
  })})

describe('sources: addedMs and mergeHits', () => {
  it('seconds to ms; nothing is 0', () => {
    expect(addedMs(1700000000)).toBe(1700000000000)
    expect(addedMs(0)).toBe(0)
    expect(addedMs(-3)).toBe(0)
    expect(addedMs(NaN)).toBe(0)
    expect(addedMs(undefined)).toBe(0)
  })
  it('one list in score order, ties by id, each hit once', () => {
    const a = { id: 'b:0', score: 4 }; const b = { id: 'a:0', score: 4 }; const c = { id: 'c', score: 9 }; const d = { id: 'd:1', score: 1 }
    expect(mergeHits([a, d], [c, b, { id: 'd:1', score: 1 }]).map(x => x.id)).toEqual(['c', 'a:0', 'b:0', 'd:1'])
    expect(mergeHits()).toEqual([])
  })
})


describe('sources: ownShow', () => {
  const ep = (id, watched, here = true) => ({ id, watched, here })
  const merged = { id: 'fog-bell', episodes: [ep('s01e01', true), ep('s01e02', false), ep('s01e03', false, false)], counts: { unwatched: 2 } }
  const local = { id: 'fog-bell', episodes: [ep('s01e01', true), ep('s01e02', false)], counts: { unwatched: 1 } }
  it('a show held partly here resumes and counts from the library\'s own copy', () => {
    expect(ownShow(merged, local)).toBe(local)
    expect(ownShow(merged, local).counts.unwatched).toBe(1)
  })
  it('falls back to the merged show when the library holds none of it', () => {
    expect(ownShow(merged, undefined)).toBe(merged)
    expect(ownShow(merged, null)).toBe(merged)
    expect(ownShow(merged, { ...local, episodes: [] })).toBe(merged)
  })
})

describe('listsSig: when a merge is stale', () => {
  const remotes = [{ id: 'a1' }, { id: 'b2' }]
  const l1 = { entries: [] }
  const l2 = { entries: [] }
  const ids = new Map([[l1, 1], [l2, 2]])
  const idOf = l => ids.get(l) || 0
  const sig = (status, listings) => listsSig(remotes, new Map(status), new Map(listings), idOf)
  it('each bridge: its state and which list it has', () => {
    expect(sig([['a1', 'online']], [['a1', l1]])).toBe('a1=online#1,b2=#0')
    // a list replaced, a state changed, a bridge gone: another string
    expect(sig([['a1', 'online']], [['a1', l2]])).not.toBe(sig([['a1', 'online']], [['a1', l1]]))
    expect(sig([['a1', 'offline']], [['a1', l1]])).not.toBe(sig([['a1', 'online']], [['a1', l1]]))
    expect(listsSig([remotes[0]], new Map([['a1', 'online']]), new Map([['a1', l1]]), idOf)).toBe('a1=online#1')
  })
  it('nothing linked, or nothing passed', () => {
    expect(listsSig([])).toBe('')
    expect(listsSig()).toBe('')
    expect(listsSig(remotes)).toBe('a1=#0,b2=#0')
  })
})
