import { describe, it, expect } from 'vitest'
import { HEARTBEAT_MS, PAUSE_GRACE_MS, MAX_ENTRIES, newClientId, leaseFor, sameLease, emptyLease, isEmpty, shouldSend, pausedFor, streamingIncomplete } from '../js/viewing.js'

const H = '08ada5a7a6183aae1e09d831df6748d566095a10'
const H2 = 'c9e15763f722f23e98a29decdfae341b98d53056'

describe('newClientId', () => {
  it('is 16 lowercase hex digits from the random bytes', () => {
    expect(newClientId(n => new Uint8Array(n).fill(0xab))).toBe('abababababababab')
    expect(newClientId(n => Uint8Array.from({ length: n }, (_, i) => i))).toBe('0001020304050607')
    expect(newClientId()).toMatch(/^[0-9a-f]{16}$/)
  })
})

describe('leaseFor', () => {
  it('a playing player watches; ended, long-paused or hidden-and-paused ones are idle', () => {
    expect(leaseFor([{ hash: H, idx: 0, playing: true }])).toEqual({ watch: [[H, 0]], idle: [] })
    expect(leaseFor([{ hash: H, idx: 0, playing: false, pausedFor: PAUSE_GRACE_MS - 1 }])).toEqual({ watch: [[H, 0]], idle: [] })
    expect(leaseFor([{ hash: H, idx: 0, playing: false, pausedFor: PAUSE_GRACE_MS }])).toEqual({ watch: [], idle: [[H, 0]] })
    expect(leaseFor([{ hash: H, idx: 0, playing: false, pausedFor: 1, hidden: true }])).toEqual({ watch: [], idle: [[H, 0]] })
    expect(leaseFor([{ hash: H, idx: 0, playing: true, hidden: true }])).toEqual({ watch: [[H, 0]], idle: [] })
    expect(leaseFor([{ hash: H, idx: 0, playing: true, ended: true }])).toEqual({ watch: [], idle: [[H, 0]] })
  })

  it('dedupes, and a watch beats an idle for the same file', () => {
    const l = leaseFor([
      { hash: H, idx: 1, playing: true },
      { hash: H, idx: 1, playing: true },
      { hash: H, idx: 1, ended: true },
      { hash: H2, idx: 2, ended: true },
      { hash: H2, idx: 2, ended: true }
    ])
    expect(l).toEqual({ watch: [[H, 1]], idle: [[H2, 2]] })
  })

  it('skips anything that is not a file of a torrent, and caps each list', () => {
    expect(leaseFor([null, { hash: 'nope', idx: 0, playing: true }, { hash: H, idx: -1, playing: true }, { hash: H, idx: 1.5, playing: true }, { hash: H.toUpperCase(), idx: 0, playing: true }, { idx: 0 }]))
      .toEqual(emptyLease())
    const many = Array.from({ length: 12 }, (_, i) => ({ hash: H, idx: i, playing: true }))
    expect(leaseFor(many).watch).toHaveLength(MAX_ENTRIES)
    const idle = Array.from({ length: 12 }, (_, i) => ({ hash: H, idx: i, ended: true }))
    expect(leaseFor(idle).idle).toHaveLength(MAX_ENTRIES)
    expect(leaseFor()).toEqual(emptyLease())
  })
})

describe('sameLease / isEmpty', () => {
  it('compares as sets', () => {
    expect(sameLease({ watch: [[H, 0], [H2, 1]], idle: [] }, { watch: [[H2, 1], [H, 0]], idle: [] })).toBe(true)
    expect(sameLease({ watch: [[H, 0]], idle: [] }, { watch: [], idle: [[H, 0]] })).toBe(false)
    expect(sameLease(null, emptyLease())).toBe(false)
    expect(isEmpty(emptyLease())).toBe(true)
    expect(isEmpty(null)).toBe(true)
    expect(isEmpty({ watch: [], idle: [[H, 0]] })).toBe(false)
  })
})

describe('shouldSend', () => {
  const w = { watch: [[H, 0]], idle: [] }
  it('sends a change at once, a heartbeat when due, and a release once', () => {
    expect(shouldSend(null, emptyLease(), { now: 0, sentAt: 0 })).toBe(false)
    expect(shouldSend(null, w, { now: 0, sentAt: 0 })).toBe(true)
    expect(shouldSend(w, w, { now: HEARTBEAT_MS - 1, sentAt: 0 })).toBe(false)
    expect(shouldSend(w, w, { now: HEARTBEAT_MS, sentAt: 0 })).toBe(true)
    expect(shouldSend(w, emptyLease(), { now: 1, sentAt: 0 })).toBe(true)
    expect(shouldSend(emptyLease(), emptyLease(), { now: HEARTBEAT_MS * 9, sentAt: 0 })).toBe(false)
  })
})

describe('pausedFor', () => {
  it('counts from the moment a player stopped playing', () => {
    const since = new Map()
    expect(pausedFor(since, 'a', false, 1000)).toBe(0)
    expect(pausedFor(since, 'a', false, 4000)).toBe(3000)
    expect(pausedFor(since, 'a', true, 5000)).toBe(0)
    expect(since.has('a')).toBe(false)
    expect(pausedFor(since, 'a', false, 9000)).toBe(0)
  })
})

describe('streamingIncomplete', () => {
  const H = '08ada5a7a6183aae1e09d831df6748d566095a10'
  const p = (o = {}) => ({ hash: H, idx: 0, playing: true, ...o })
  it('a watched file still missing data holds background work', () => {
    expect(streamingIncomplete([p()], () => 0.4)).toBe(true)
    expect(streamingIncomplete([p()], () => undefined)).toBe(true)
    expect(streamingIncomplete([p()], () => 1)).toBe(false)
    expect(streamingIncomplete([p({ playing: false, ended: true })], () => 0.4)).toBe(false)
    expect(streamingIncomplete([], () => 0)).toBe(false)
  })
})