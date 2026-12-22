import { describe, it, expect } from 'vitest'
import { canon, wire, changeKind, stamp, lastActivity, wins, expired, tomb, isDocId, isItemId, isAttachmentId, isSingletonId, isTomb, fileListId, TOMB_MS } from '../js/docs.js'

const H = 'a'.repeat(40)

describe('docs', () => {
  it('ids: info-hashes, singletons, attachments', () => {
    expect(isItemId(H)).toBe(true)
    expect(isItemId(H.toUpperCase())).toBe(false)
    expect(isSingletonId('_cols')).toBe(true)
    expect(isSingletonId('_' + 'a'.repeat(17))).toBe(false)
    expect(isAttachmentId(H + '.fl')).toBe(true)
    expect(isAttachmentId(H + '.toolongid')).toBe(false)
    expect(isDocId(null)).toBe(false)
    expect(isDocId(H + '.th')).toBe(true)
    expect(fileListId(H)).toBe(H + '.fl')
  })

  it('canonical JSON ignores key order and undefined', () => {
    expect(canon({ b: 1, a: [1, { d: undefined, c: 2 }, undefined] })).toBe('{"a":[1,{"c":2},null],"b":1}')
    expect(canon({ a: 1, b: 2 })).toBe(canon({ b: 2, a: 1 }))
    expect(canon(null)).toBe('null')
  })

  it('the wire form drops what only this browser cares about', () => {
    expect(wire({ h: H, u: 1, t: [1], fb: 1, n: 'x' })).toEqual({ h: H, u: 1, n: 'x' })
    expect(wire({ h: H, u: 1, t: [0, 2], tc: [2], n: 'x' })).toEqual({ h: H, u: 1, n: 'x' }) // which pictures are covers
  })

  it('classifies changes: none, quiet (resume point, last opened) or normal', () => {
    const a = { h: H, u: 1, n: 'x', opened: 1, pos: { 0: [1, 2, 3] }, t: [1] }
    expect(changeKind(a, { ...a, u: 9, t: [0, 1], fb: 1 })).toBeNull()
    expect(changeKind(a, { ...a, tc: [0] })).toBeNull() // a picture found to be a cover changes nothing that syncs
    expect(changeKind(a, { ...a, ov: { 0: { use: 'looked' } } })).toBe('normal') // the source chosen does
    expect(changeKind(a, { ...a, opened: 2 })).toBe('quiet')
    expect(changeKind(a, { ...a, pos: { 0: [5, 2, 3] } })).toBe('quiet')
    expect(changeKind(a, { ...a, n: 'y' })).toBe('normal')
    expect(changeKind(null, a)).toBe('normal')
    expect(changeKind(a, null)).toBe('normal')
    expect(changeKind(null, null)).toBeNull()
  })

  it('stamps move forward even when the clock does not', () => {
    expect(stamp(5, 100)).toBe(100)
    expect(stamp(100, 100)).toBe(101)
    expect(stamp(undefined, 7)).toBe(7)
  })

  it('an unstamped item is as new as its last known activity', () => {
    expect(lastActivity({ added: 1000, opened: 5000, pos: { 0: [1, 2, 9], 1: 'x' }, w: { 0: 3, 1: 'x' } })).toBe(9000)
    expect(lastActivity({ added: 1000, opened: 'x', pos: 'x', w: null })).toBe(1000)
    expect(lastActivity(null)).toBe(0)
  })

  it('last writer wins, ties keep what is here; tombstones expire after 180 days', () => {
    expect(wins({ u: 2 }, { u: 1 })).toBe(true)
    expect(wins({ u: 1 }, { u: 1 })).toBe(false)
    expect(wins({ u: 1 }, null)).toBe(true)
    expect(wins({}, { u: 0 })).toBe(false)
    const t = tomb(H, 1000)
    expect(isTomb(t)).toBe(true)
    expect(expired(t, 1000 + TOMB_MS)).toBe(false)
    expect(expired(t, 1001 + TOMB_MS)).toBe(true)
    expect(expired({ h: H, u: 0 }, 1e15)).toBe(false) // not a tombstone
  })
})
