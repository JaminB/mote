import { describe, it, expect, vi, afterEach } from 'vitest'
import { offered, iceSaw, sawWords, makeOffer, takeAnswer, makeAnswer, fingerprints, wrap, tvHandshake, padHandshake, keepAlive, LABEL, GATHER_MS, HELLO_MS, PING_MS, QUIET_MS } from '../js/pad-link.js'
import { newHost, newPad, addPad, seenPad, newInst, CLAIM_MS } from '../js/pad-pair.js'

const sdp = fp => `v=0\r\na=fingerprint:sha-256 ${fp}\r\n`

// A fake RTCPeerConnection: descriptions are kept, gathering completes when the test says so.
class FakePC {
  constructor (cfg) { this.cfg = cfg; this.iceGatheringState = 'new'; this.listeners = {}; this.fp = FakePC.next++ }
  addEventListener (t, f) { (this.listeners[t] ||= []).push(f) }
  removeEventListener (t, f) { this.listeners[t] = (this.listeners[t] || []).filter(x => x !== f) }
  emit (t, ev) { for (const f of this.listeners[t] || []) f(ev) }
  createDataChannel (label) { this.dc = fakeDc(label); return this.dc }
  async createOffer () { return { type: 'offer', sdp: sdp('0' + this.fp) } }
  async createAnswer () { return { type: 'answer', sdp: sdp('1' + this.fp) } }
  async setLocalDescription (d) { this.localDescription = d; if (FakePC.instant) this.iceGatheringState = 'complete' }
  async setRemoteDescription (d) { this.remoteDescription = d }
}
FakePC.next = 10

function fakeDc (label = LABEL) {
  const ls = {}
  const dc = {
    label,
    readyState: 'open',
    sent: [],
    addEventListener: (t, f) => (ls[t] ||= []).push(f),
    send: s => dc.sent.push(JSON.parse(s)),
    close: () => { dc.readyState = 'closed'; for (const f of ls.close || []) f() },
    deliver: data => { for (const f of ls.message || []) f({ data }) }
  }
  return dc
}

// Two channels joined back to back, as the data channel between the remote and the page.
function pipe () {
  const a = fakeDc(); const b = fakeDc()
  a.send = s => queueMicrotask(() => b.deliver(s))
  b.send = s => queueMicrotask(() => a.deliver(s))
  const ca = a.close; const cb = b.close
  a.close = b.close = () => { if (a.readyState !== 'closed') ca(); if (b.readyState !== 'closed') cb() }
  return [wrap(a), wrap(b), a, b]
}

afterEach(() => { vi.useRealTimers(); FakePC.instant = false })

describe('offer and answer', () => {
  it('waits for gathering, at most GATHER_MS', async () => {
    vi.useFakeTimers()
    const p = makeOffer({ RTC: FakePC })
    await vi.advanceTimersByTimeAsync(GATHER_MS)
    const { pc, dc, offer } = await p
    expect(dc.label).toBe(LABEL)
    expect(offer).toEqual({ type: 'offer', sdp: pc.localDescription.sdp })
    expect(pc.cfg.iceServers[0].urls[0]).toMatch(/^stun:/)
  })
  it('ends the wait when gathering completes', async () => {
    let made
    class Spy extends FakePC { constructor (c) { super(c); made = this } }
    const p = makeOffer({ RTC: Spy, timers: { setTimeout: () => 0, clearTimeout: () => {} } })
    await new Promise(r => setTimeout(r, 0))
    made.emit('icegatheringstatechange')
    expect(await Promise.race([p, Promise.resolve('waiting')])).toBe('waiting')
    made.iceGatheringState = 'complete'; made.emit('icegatheringstatechange')
    expect((await p).pc).toBe(made)
  })
  it('answers at once when gathering is already complete, and hands over the channel', async () => {
    FakePC.instant = true
    const offer = { type: 'offer', sdp: sdp('AA') }
    const { pc, answer, channel } = await makeAnswer({ RTC: FakePC, offer })
    expect(answer.type).toBe('answer')
    pc.emit('datachannel', { channel: { label: 'other' } })
    const dc = fakeDc()
    pc.emit('datachannel', { channel: dc })
    dc.deliver('at once') // before anyone awaited the channel: kept
    const got = await channel
    expect(got.dc).toBe(dc)
    expect(await got.ch.next(10)).toBe('at once')
    expect(fingerprints(pc)).toEqual({ offer: 'sha-256 AA', answer: 'sha-256 1' + pc.fp })
    const own = new FakePC()
    await own.setLocalDescription({ type: 'offer', sdp: sdp('BB') })
    await takeAnswer(own, answer)
    expect(fingerprints(own)).toEqual({ offer: 'sha-256 BB', answer: 'sha-256 1' + pc.fp })
    expect(fingerprints(new FakePC())).toBeNull()
  })
})

describe('a failed setup', () => {
  it('closes the peer connection it made, and throws as it failed', async () => {
    let made = []
    class BadOffer extends FakePC { constructor (c) { super(c); made.push(this) } async createOffer () { throw new Error('no offer') } close () { this.closed = true } }
    await expect(makeOffer({ RTC: BadOffer })).rejects.toThrow('no offer')
    expect(made[0].closed).toBe(true)
    made = []
    class BadAnswer extends BadOffer { async setRemoteDescription () { throw new Error('bad sdp') } }
    await expect(makeAnswer({ RTC: BadAnswer, offer: { type: 'offer', sdp: sdp('AA') } })).rejects.toThrow('bad sdp')
    expect(made[0].closed).toBe(true)
    class Stuck extends BadOffer { close () { throw new Error('x') } }
    await expect(makeOffer({ RTC: Stuck })).rejects.toThrow('no offer') // a close that throws does not hide why
  })
})

describe('wrap', () => {
  it('queues, waits, times out and hands later messages on', async () => {
    vi.useFakeTimers()
    const dc = fakeDc(); const ch = wrap(dc)
    dc.deliver('one')
    expect(await ch.next(10)).toBe('one')
    const p = ch.next(10); dc.deliver('two'); expect(await p).toBe('two')
    const slow = ch.next(10); vi.advanceTimersByTime(10)
    await expect(slow).rejects.toMatchObject({ code: 'slow' })
    for (let i = 0; i < 40; i++) dc.deliver('q' + i)
    dc.deliver(new ArrayBuffer(1))
    const got = []; ch.onMessage(t => got.push(t))
    expect(got).toHaveLength(32)
    dc.deliver('later'); expect(got.at(-1)).toBe('later')
    ch.send({ t: 'ping' }); expect(dc.sent).toEqual([{ t: 'ping' }])
    ch.send({ t: 'text', v: 'x'.repeat(5000) }); expect(dc.sent).toHaveLength(1)
  })
  it('rejects waiting and later reads once closed, and sends nothing then', async () => {
    const dc = fakeDc(); const ch = wrap(dc)
    const p = ch.next(1000)
    ch.close()
    await expect(p).rejects.toMatchObject({ code: 'closed' })
    await expect(ch.next(1000)).rejects.toMatchObject({ code: 'closed' })
    ch.send({ t: 'ping' }); expect(dc.sent).toEqual([])
    const bad = fakeDc(); bad.close = () => { throw new Error('x') }
    expect(() => wrap(bad).close()).not.toThrow()
  })
})

describe('handshake', () => {
  const now = 1e12
  const pad = newPad(); const inst = newInst()
  const fps = { offer: 'sha-256 AA', answer: 'sha-256 BB' }
  const fresh = () => addPad(newHost(), pad, now)
  const run = (host, { tv = pad, padFps = fps, tvFps = fps, phone = inst, at = now + 1, padLevel, tvLevel } = {}) => {
    const [p, t] = pipe()
    return Promise.allSettled([
      padHandshake({ ch: p, fps: padFps, tv, inst: phone, name: 'Pixel', level: padLevel }).catch(e => { p.close(); throw e }),
      tvHandshake({ ch: t, fps: tvFps, host: () => host, tvName: 'Living room', now: () => at, level: tvLevel })
    ])
  }

  it('claims a fresh pairing, then admits only that phone', async () => {
    const host = fresh()
    const [p, t] = await run(host)
    expect(p.value).toEqual({ name: 'Living room', f: 4 })
    expect(t.value).toEqual({ id: pad.id, inst, name: 'Pixel', claim: true, f: 4 })
    const claimed = seenPad(host, pad.id, inst, 'Pixel', now)
    const [p2, t2] = await run(claimed, { at: now + 99 * CLAIM_MS })
    expect(p2.status).toBe('fulfilled'); expect(t2.value.claim).toBe(false)
    const [p3, t3] = await run(claimed, { phone: newInst() })
    expect(p3.reason.code).toBe('used'); expect(t3.reason.code).toBe('used')
  })
  it('agrees on the lower feature level: a level-1 end says none, and the other speaks 1 to it', async () => {
    const [p, t] = await run(fresh(), { padLevel: 1 })
    expect(p.value.f).toBe(1); expect(t.value.f).toBe(1)
    const [p2, t2] = await run(fresh(), { tvLevel: 1 })
    expect(p2.value.f).toBe(1); expect(t2.value.f).toBe(1)
  })
  it('admits one claim of a link: a second phone claiming it at the same time is told used', async () => {
    const host = fresh() // nobody wrote a claim to the record yet: both handshakes read it unclaimed
    const claims = new Map()
    const one = (phone) => {
      const [p, t] = pipe()
      return Promise.allSettled([
        padHandshake({ ch: p, fps, tv: pad, inst: phone, name: 'Pixel' }).catch(e => { p.close(); throw e }),
        tvHandshake({ ch: t, fps, host: () => host, tvName: 'Living room', now: () => now + 1, claims })
      ])
    }
    const other = newInst()
    const both = await Promise.all([one(inst), one(other)])
    // which one gets there first is up to crypto.subtle, whose MACs finish on Node's thread pool in no set
    // order; exactly one is admitted and the other is told used, on both ends
    const won = both.findIndex(([, t]) => t.status === 'fulfilled')
    expect(won).not.toBe(-1)
    const [[p1, t1], [p2, t2]] = [both[won], both[1 - won]]
    const winner = [inst, other][won]
    expect(t1.value).toMatchObject({ claim: true, inst: winner })
    expect(p1.status).toBe('fulfilled')
    expect(p2.reason.code).toBe('used'); expect(t2.reason.code).toBe('used')
    expect(claims.get(pad.id)).toBe(winner)
    const [p3, t3] = await one(winner) // the same phone again before its claim was written: still its own
    expect(p3.status).toBe('fulfilled'); expect(t3.value.claim).toBe(true)
  })
  it('refuses a link that ran out', async () => {
    const [p] = await run(fresh(), { at: now + CLAIM_MS })
    expect(p.reason.code).toBe('used')
  })
  it('says gone for a removed remote', async () => {
    const [p, t] = await run(newHost())
    expect(p.reason.code).toBe('gone'); expect(t.reason.code).toBe('gone')
  })
  it('catches a wrong key on either side', async () => {
    const [p, t] = await run(fresh(), { tv: { id: pad.id, key: newPad().key } })
    expect(p.reason.code).toBe('fake') // the page could not prove the phone's key
    expect(t.status).toBe('rejected')
  })
  it('catches someone between them: the fingerprints differ', async () => {
    const [p, t] = await run(fresh(), { tvFps: { offer: 'sha-256 EVIL', answer: 'sha-256 BB' } })
    expect(p.reason.code).toBe('fake')
    expect(t.status).toBe('rejected')
  })
  it('refuses a page that answers out of turn', async () => {
    const [ch, other] = pipe()
    other.onMessage(() => other.send({ t: 'ok', name: 'x' }))
    await expect(padHandshake({ ch, fps, tv: pad, inst, name: '' })).rejects.toMatchObject({ code: 'fake' })
  })
  it('refuses a remote that does not start with hello', async () => {
    const [ch, other] = pipe()
    other.send({ t: 'key', k: 'ok', s: 1 })
    await expect(tvHandshake({ ch, fps, host: () => fresh(), tvName: '' })).rejects.toMatchObject({ code: 'bad' })
  })
  it('refuses a remote whose auth is not an auth', async () => {
    const [ch, other] = pipe()
    other.onMessage(t => { if (JSON.parse(t).t === 'hi') other.send({ t: 'ping' }) })
    other.send({ t: 'hello', v: 1, id: pad.id, n: 'A'.repeat(22) })
    await expect(tvHandshake({ ch, fps, host: () => fresh(), tvName: '' })).rejects.toMatchObject({ code: 'bad' })
  })
  it('gives up on a silent other end', async () => {
    vi.useFakeTimers()
    const [ch] = pipe()
    const p = tvHandshake({ ch, fps, host: () => fresh(), tvName: '' })
    vi.advanceTimersByTime(HELLO_MS)
    await expect(p).rejects.toMatchObject({ code: 'slow' })
  })
  it('refuses a page that ends without ok', async () => {
    const [ch, other] = pipe()
    const host = fresh()
    // a page that proves itself and then says something else
    const t = tvHandshake({ ch: other, fps, host: () => host, tvName: '', now: () => now + 1 }).catch(() => {})
    const sendOk = other.send
    other.send = m => sendOk(m.t === 'ok' ? { t: 'ping' } : m)
    await expect(padHandshake({ ch, fps, tv: pad, inst, name: '' })).rejects.toMatchObject({ code: 'fake' })
    await t
  })
})

describe('keepAlive', () => {
  it('pings while heard, and reports silence', () => {
    vi.useFakeTimers()
    let t = 0
    const sent = []; const lost = vi.fn()
    const k = keepAlive({ ch: { send: m => sent.push(m) }, lost, now: () => t })
    t = PING_MS; vi.advanceTimersByTime(PING_MS)
    expect(sent).toEqual([{ t: 'ping' }])
    k.heard()
    t = PING_MS + QUIET_MS; vi.advanceTimersByTime(QUIET_MS)
    expect(lost).not.toHaveBeenCalled()
    t += PING_MS + 1; vi.advanceTimersByTime(PING_MS)
    expect(lost).toHaveBeenCalledTimes(1)
    k.stop()
  })
})

describe('what a connection that never opened saw', () => {
  const HOST = 'a=candidate:1 1 udp 2113937151 0b1c.local 50000 typ host generation 0\r\n'
  const FAR = 'a=candidate:2 1 udp 1677729535 203.0.113.9 50000 typ srflx raddr 0.0.0.0 rport 0\r\n'
  it('reads the kinds offered, never an address', () => {
    expect(offered('v=0\r\n' + HOST + FAR)).toEqual({ near: true, far: true })
    expect(offered('v=0\r\n' + HOST)).toEqual({ near: true, far: false })
    const own = 'a=candidate:3 1 udp 1 192.168.1.20 5 typ srflx raddr 0.0.0.0 rport 0\r\n' // what the bridge told it: its own, not the internet's
    expect(offered('v=0\r\n' + own)).toEqual({ near: true, far: false })
    expect(offered(undefined)).toEqual({ near: false, far: false })
  })
  const pc = getStats => ({ localDescription: { sdp: HOST + FAR }, remoteDescription: { sdp: FAR }, getStats })
  it('counts the ways tried and whether anything arrived', async () => {
    const stats = new Map([['a', { type: 'candidate-pair', requestsSent: 4 }], ['b', { type: 'candidate-pair', requestsSent: 1, requestsReceived: 2 }], ['c', { type: 'candidate-pair', requestsSent: 0 }], ['d', { type: 'transport' }]])
    const saw = await iceSaw(pc(async () => stats))
    expect(saw).toEqual({ mine: { near: true, far: true }, theirs: { near: false, far: true }, tried: 2, heard: true })
    const words = sawWords(saw, 'this phone', 'Den')
    expect(words).toBe('2 ways tried. Offered by this phone: an address of its own and the one the internet sees; by Den: only the address the internet sees. Something from Den did arrive.')
    expect(words).not.toMatch(/203|local|home/) // no address, nor a claim about whose network it is on
  })
  it('takes statistics that fail or hang as nothing seen', async () => {
    expect(await iceSaw(pc(async () => { throw new Error('no') }))).toMatchObject({ tried: 0, heard: false })
    expect(await iceSaw(pc(undefined))).toMatchObject({ tried: 0, heard: false })
    const timers = { setTimeout: f => { queueMicrotask(f); return 1 }, clearTimeout: () => {} }
    expect(await iceSaw(pc(() => new Promise(() => {})), timers)).toMatchObject({ tried: 0, heard: false })
    expect(sawWords({ mine: { near: false, far: false }, theirs: { near: true, far: false }, tried: 0, heard: false }, 'a', 'b')).toBe('Offered by a: no address; by b: only an address of its own.')
    expect(sawWords(null, 'a', 'b')).toBe('')
  })
})
