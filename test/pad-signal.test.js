import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { hostSignal, padSignal, readFrame, checkSdp, bin, MAX_FRAME, MAX_SDP, ANNOUNCE_MIN_S, ANNOUNCE_MAX_S, RETRY_MS, REACH_MS } from '../js/pad-signal.js'

const HASH = bin(new Uint8Array(20).fill(7))
const OTHER = bin(new Uint8Array(20).fill(8))
const PEER = bin(new Uint8Array(20).fill(1))
const FROM = bin(new Uint8Array(20).fill(2))
const OID = bin(new Uint8Array(20).fill(3))
const OID2 = bin(new Uint8Array(20).fill(4))
const OFFER = { type: 'offer', sdp: 'v=0 offer' }
const ANSWER = { type: 'answer', sdp: 'v=0 answer' }

// A fake WebSocket: each instance is kept so a test can open, feed, close it and read what was sent.
function fakeWs ({ throwFor = [] } = {}) {
  const all = []
  class WS {
    constructor (url) {
      if (throwFor.includes(url)) throw new Error('bad url')
      this.url = url; this.sent = []; this.closed = false; all.push(this)
    }

    send (s) { if (this.closed) throw new Error('closed'); this.sent.push(JSON.parse(s)) }
    close () { this.closed = true }
    open () { this.onopen?.() }
    feed (m) { this.onmessage?.({ data: typeof m === 'string' ? m : JSON.stringify(m) }) }
    drop () { this.closed = true; this.onclose?.() }
  }
  return { WS, all }
}

describe('checkSdp / readFrame', () => {
  it('takes an offer, an answer or an interval for this room', () => {
    expect(readFrame(JSON.stringify({ info_hash: HASH, peer_id: FROM, offer_id: OID, offer: OFFER }), HASH)).toEqual({ offer: OFFER, from: FROM, offerId: OID })
    expect(readFrame(JSON.stringify({ info_hash: HASH, peer_id: FROM, offer_id: OID, answer: ANSWER }), HASH)).toEqual({ answer: ANSWER, from: FROM, offerId: OID })
    expect(readFrame(JSON.stringify({ info_hash: HASH, interval: 10 }), HASH)).toEqual({ interval: ANNOUNCE_MIN_S })
    expect(readFrame(JSON.stringify({ info_hash: HASH, interval: 1e6 }), HASH)).toEqual({ interval: ANNOUNCE_MAX_S })
  })
  it.each([
    ['another room', { info_hash: OTHER, peer_id: FROM, offer_id: OID, offer: OFFER }],
    ['a short peer id', { info_hash: HASH, peer_id: 'abc', offer_id: OID, offer: OFFER }],
    ['a wide peer id', { info_hash: HASH, peer_id: '\u0100'.repeat(20), offer_id: OID, offer: OFFER }],
    ['no offer id', { info_hash: HASH, peer_id: FROM, answer: ANSWER }],
    ['an offer typed as an answer', { info_hash: HASH, peer_id: FROM, offer_id: OID, offer: ANSWER }],
    ['an empty SDP', { info_hash: HASH, peer_id: FROM, offer_id: OID, offer: { type: 'offer', sdp: '' } }],
    ['a huge SDP', { info_hash: HASH, peer_id: FROM, offer_id: OID, offer: { type: 'offer', sdp: 'a'.repeat(MAX_SDP + 1) } }],
    ['nothing useful', { info_hash: HASH, complete: 1 }]
  ])('drops %s', (_, m) => expect(readFrame(JSON.stringify(m), HASH)).toBeNull())
  it('drops what is not JSON or too long', () => {
    expect(readFrame('nope', HASH)).toBeNull()
    expect(readFrame('null', HASH)).toBeNull()
    expect(readFrame('x'.repeat(MAX_FRAME + 1), HASH)).toBeNull()
    expect(readFrame(5, HASH)).toBeNull()
    expect(checkSdp(null, 'offer')).toBeNull()
  })
})

describe('hostSignal', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('announces on every tracker, hands each offer on once, and answers through its tracker', () => {
    const { WS, all } = fakeWs()
    const offers = []
    const h = hostSignal({ trackers: ['wss://a', 'wss://b'], hash: HASH, peer: PEER, WebSocket: WS, onOffer: o => offers.push(o) })
    all.forEach(w => w.open())
    expect(h.live()).toBe(2)
    expect(all[0].sent[0]).toMatchObject({ action: 'announce', info_hash: HASH, peer_id: PEER, event: 'started', left: 1, numwant: 0, offers: [] })
    const frame = { info_hash: HASH, peer_id: FROM, offer_id: OID, offer: OFFER }
    all[1].feed(frame); all[0].feed(frame)
    expect(offers).toHaveLength(1)
    offers[0].reply(ANSWER)
    expect(all[1].sent.at(-1)).toMatchObject({ to_peer_id: FROM, offer_id: OID, answer: ANSWER })
    expect(all[0].sent).toHaveLength(1)
    all[0].feed('garbage'); all[0].feed({ info_hash: HASH, peer_id: FROM, offer_id: OID, answer: ANSWER })
    expect(offers).toHaveLength(1)
    h.stop()
    expect(all.every(w => w.closed)).toBe(true)
    expect(all[0].sent.at(-1)).toMatchObject({ event: 'stopped' })
  })

  it('hands on one offer per sender: the copies under other ids are the same offer', () => {
    const { WS, all } = fakeWs()
    const offers = []
    hostSignal({ trackers: ['wss://a', 'wss://b'], hash: HASH, peer: PEER, WebSocket: WS, onOffer: o => offers.push(o) })
    all.forEach(w => w.open())
    all[0].feed({ info_hash: HASH, peer_id: FROM, offer_id: OID, offer: OFFER })
    all[1].feed({ info_hash: HASH, peer_id: FROM, offer_id: OID2, offer: OFFER })
    expect(offers).toHaveLength(1)
    all[1].feed({ info_hash: HASH, peer_id: PEER, offer_id: OID2, offer: OFFER }) // another sender
    expect(offers).toHaveLength(2)
  })

  it('stop() also ends a tracker still connecting: it never announces, and nothing is read after', () => {
    const { WS, all } = fakeWs()
    const offers = []
    const h = hostSignal({ trackers: ['wss://a', 'wss://b'], hash: HASH, peer: PEER, WebSocket: WS, onOffer: o => offers.push(o) })
    all[0].open() // b still connecting
    h.stop()
    expect(all.every(w => w.closed)).toBe(true)
    expect(all[0].sent.at(-1)).toMatchObject({ event: 'stopped' })
    expect(all[1].sent).toEqual([]) // nothing to stop on a socket that never opened
    all[1].closed = false; all[1].open() // a browser may still report it open
    expect(all[1].sent).toEqual([])
    expect(all[1].closed).toBe(true)
    vi.advanceTimersByTime(600e3)
    expect(all[1].sent).toEqual([])
    all[0].closed = false; all[0].feed({ info_hash: HASH, peer_id: FROM, offer_id: OID, offer: OFFER })
    expect(offers).toEqual([])
    expect(h.live()).toBe(0)
    expect(all).toHaveLength(2)
  })

  it('forgets an offer id after two minutes', () => {
    let t = 0
    const { WS, all } = fakeWs()
    const offers = []
    hostSignal({ trackers: ['wss://a'], hash: HASH, peer: PEER, WebSocket: WS, onOffer: o => offers.push(o), now: () => t })
    all[0].open()
    const frame = { info_hash: HASH, peer_id: FROM, offer_id: OID, offer: OFFER }
    all[0].feed(frame); t = 120001; all[0].feed(frame)
    expect(offers).toHaveLength(2)
  })

  it('re-announces at the tracker\'s interval', () => {
    const { WS, all } = fakeWs()
    hostSignal({ trackers: ['wss://a'], hash: HASH, peer: PEER, WebSocket: WS, onOffer: () => {} })
    all[0].open()
    all[0].feed({ info_hash: HASH, interval: 90 })
    vi.advanceTimersByTime(89e3); expect(all[0].sent).toHaveLength(1)
    vi.advanceTimersByTime(1e3); expect(all[0].sent).toHaveLength(2)
    expect(all[0].sent[1]).toMatchObject({ numwant: 0, offers: [] })
    expect(all[0].sent[1].event).toBeUndefined()
  })

  it('tries a lost or failing tracker again, slower each time, and not after stop', () => {
    const { WS, all } = fakeWs({ throwFor: ['wss://bad'] })
    const h = hostSignal({ trackers: ['wss://a', 'wss://bad'], hash: HASH, peer: PEER, WebSocket: WS, onOffer: () => {} })
    all[0].drop() // never opened
    vi.advanceTimersByTime(RETRY_MS[0]); expect(all).toHaveLength(2)
    all[1].drop()
    vi.advanceTimersByTime(RETRY_MS[0]); expect(all).toHaveLength(2)
    vi.advanceTimersByTime(RETRY_MS[1] - RETRY_MS[0]); expect(all).toHaveLength(3)
    all[2].open(); expect(h.live()).toBe(1)
    all[2].drop(); expect(h.live()).toBe(0)
    vi.advanceTimersByTime(RETRY_MS[0]); expect(all).toHaveLength(4) // it had been up: back to the first delay
    h.stop(); all[3].drop()
    vi.advanceTimersByTime(600e3); expect(all).toHaveLength(4)
  })

  it('says when no tracker can be reached, and when one can again', () => {
    const { WS, all } = fakeWs({ throwFor: ['wss://bad'] })
    const said = []
    const h = hostSignal({ trackers: ['wss://a', 'wss://bad'], hash: HASH, peer: PEER, WebSocket: WS, onOffer: () => {}, onReach: ok => said.push(ok) })
    expect(said).toEqual([]) // one failed, the other is still connecting
    all[0].drop()
    expect(said).toEqual([false])
    vi.advanceTimersByTime(RETRY_MS[0]); all.at(-1).open()
    expect(said).toEqual([false, true])
    all.at(-1).drop() // lost: said only once trying again failed, or it lasted
    expect(said).toEqual([false, true])
    vi.advanceTimersByTime(REACH_MS)
    expect(said).toEqual([false, true, false])
    h.stop()
  })
  it('says so for trackers that neither open nor fail, and nothing after stop', () => {
    const { WS } = fakeWs()
    const said = []
    const make = () => hostSignal({ trackers: ['wss://a'], hash: HASH, peer: PEER, WebSocket: WS, onOffer: () => {}, onReach: ok => said.push(ok) })
    make().stop()
    vi.advanceTimersByTime(REACH_MS); expect(said).toEqual([])
    const h = make()
    vi.advanceTimersByTime(REACH_MS - 1); expect(said).toEqual([])
    vi.advanceTimersByTime(1); expect(said).toEqual([false])
    h.stop()
  })
})

describe('padSignal', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())
  const go = (WS, extra = {}) => padSignal({ trackers: ['wss://a', 'wss://b'], hash: HASH, peer: PEER, offerIds: [OID, OID2], offer: OFFER, WebSocket: WS, ...extra })

  it('offers on every tracker, a copy under each id, and takes the first answer to any of them', async () => {
    const { WS, all } = fakeWs()
    const p = go(WS)
    all.forEach(w => w.open())
    expect(all[0].sent[0]).toMatchObject({ event: 'started', left: 1, numwant: 2, offers: [{ offer: OFFER, offer_id: OID }, { offer: OFFER, offer_id: OID2 }] })
    all[0].feed({ info_hash: HASH, peer_id: FROM, offer_id: bin(new Uint8Array(20).fill(9)), answer: ANSWER }) // another offer's
    all[1].feed({ info_hash: HASH, peer_id: FROM, offer_id: OID2, answer: ANSWER })
    all[0].feed({ info_hash: HASH, peer_id: PEER, offer_id: OID, answer: { type: 'answer', sdp: 'late' } }) // not read
    await expect(p).resolves.toEqual({ answer: ANSWER, from: FROM })
    expect(all.every(w => w.closed)).toBe(true)
  })
  it('gives up after its time', async () => {
    const { WS, all } = fakeWs()
    const p = go(WS, { timeoutMs: 5000 })
    all.forEach(w => w.open())
    vi.advanceTimersByTime(5000)
    await expect(p).rejects.toMatchObject({ code: 'timeout' })
  })
  it('fails at once when no tracker can be reached', async () => {
    const { WS, all } = fakeWs({ throwFor: ['wss://b'] })
    const p = go(WS)
    all[0].drop()
    await expect(p).rejects.toMatchObject({ code: 'offline' })
    const gone = new AbortController(); gone.abort()
    await expect(padSignal({ trackers: ['wss://a'], hash: HASH, peer: PEER, offerIds: [OID], offer: OFFER, WebSocket: WS, signal: gone.signal })).rejects.toMatchObject({ code: 'closed' })
    await expect(padSignal({ trackers: [], hash: HASH, peer: PEER, offerIds: [OID], offer: OFFER, WebSocket: WS })).rejects.toMatchObject({ code: 'offline' })
  })
  it('does not say the page is silent when no tracker ever connected', async () => {
    const { WS } = fakeWs() // each hangs: neither open nor closed
    const p = go(WS, { timeoutMs: 5000 })
    vi.advanceTimersByTime(5000)
    await expect(p).rejects.toMatchObject({ code: 'offline' })
  })
  it('is offline at once when every tracker that was up closed: no answer can come', async () => {
    const { WS, all } = fakeWs()
    const p = go(WS)
    all[0].open(); all[1].open(); all[0].drop(); all[1].drop() // the clock never moves
    await expect(p).rejects.toMatchObject({ code: 'offline' })
  })
  it('waits on while one tracker is left, and is offline when the one left never connected', async () => {
    const { WS, all } = fakeWs()
    const p = go(WS, { timeoutMs: 1000 })
    all[0].open(); all[0].drop(); all[1].open()
    vi.advanceTimersByTime(1000)
    await expect(p).rejects.toMatchObject({ code: 'timeout' })
    const q = go(WS, { timeoutMs: 1000 })
    all[2].open(); all[2].drop()
    vi.advanceTimersByTime(1000)
    await expect(q).rejects.toMatchObject({ code: 'offline' })
  })
})
