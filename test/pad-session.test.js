// The page hosting remotes and a remote connecting, end to end over a fake tracker and fake peer
// connections that join their data channels when the answer is taken.
import { describe, it, expect, vi } from 'vitest'
import { createPadHost, MAX_PENDING, CHANNEL_MS } from '../js/pad-host.js'
import { connectPad, OPEN_MS } from '../js/pad-client.js'
import { newHost, newPad, addPad, newInst, seenPad } from '../js/pad-pair.js'
import { roomHash } from '../js/pad-pair.js'
import { QUIET_MS, PING_MS } from '../js/pad-link.js'
import { bin } from '../js/pad-signal.js'

const tick = () => new Promise(r => setImmediate(r)) // not a faked timer
const settle = async (n = 20) => { for (let i = 0; i < n; i++) await tick() }

// --- a tracker: sockets announce into rooms; as a real one, it hands offer i to the i-th of the room's other
// peers it picks (here the latest to arrive first, the page last), at most numwant of them; answers go to
// their asker, and a socket that closes leaves the room
function fakeNet ({ dropAnswers = false, noChannel = false, neverOpen = false } = {}) {
  const rooms = new Map() // info_hash -> Map(peer_id -> ws)
  const byFp = new Map()
  let n = 0
  class WS {
    constructor (url) { this.url = url; queueMicrotask(() => this.onopen?.()) }
    send (s) {
      const m = JSON.parse(s)
      const room = rooms.get(m.info_hash) || new Map(); rooms.set(m.info_hash, room)
      if (m.event === 'stopped') { room.delete(m.peer_id); return }
      room.set(m.peer_id, this)
      const others = [...room].filter(([id]) => id !== m.peer_id).reverse().slice(0, m.numwant ?? 0)
      others.forEach(([, ws], i) => {
        const o = (m.offers || [])[i]
        if (o) queueMicrotask(() => ws.onmessage?.({ data: JSON.stringify({ info_hash: m.info_hash, peer_id: m.peer_id, offer_id: o.offer_id, offer: o.offer }) }))
      })
      if (m.answer && !dropAnswers) { const to = room.get(m.to_peer_id); queueMicrotask(() => to?.onmessage?.({ data: JSON.stringify({ info_hash: m.info_hash, peer_id: m.peer_id, offer_id: m.offer_id, answer: m.answer }) })) }
    }

    close () { for (const room of rooms.values()) for (const [id, ws] of room) if (ws === this) room.delete(id) }
  }
  function dc (label) {
    const ls = {}
    const d = {
      label,
      readyState: 'connecting',
      addEventListener: (t, f) => (ls[t] ||= []).push(f),
      emit: (t, ev) => { for (const f of ls[t] || []) f(ev) },
      send: s => { if (d.readyState !== 'open') throw new Error('not open'); if (!net.mute) queueMicrotask(() => d.peer?.emit('message', { data: s })) },
      // muted: the link went quiet, and a close does not reach the other end either
      close: () => { if (d.readyState === 'closed') return; d.readyState = 'closed'; d.emit('close'); if (!net.mute) d.peer?.close() }
    }
    return d
  }
  class RTC {
    constructor () { this.fp = 'F' + (++n); this.ls = {}; this.iceGatheringState = 'complete'; byFp.set(this.fp, this) }
    addEventListener (t, f) { (this.ls[t] ||= []).push(f) }
    removeEventListener () {}
    createDataChannel (label) { this.dc = dc(label); return this.dc }
    async createOffer () { return { type: 'offer', sdp: `a=fingerprint:sha-256 ${this.fp}\r\n` } }
    async createAnswer () { return { type: 'answer', sdp: `a=fingerprint:sha-256 ${this.fp}\r\n` } }
    async setLocalDescription (d) { this.localDescription = d }
    async setRemoteDescription (d) {
      this.remoteDescription = d
      if (d.type !== 'answer' || noChannel) return
      const other = byFp.get(/sha-256 (\S+)/.exec(d.sdp)[1])
      const theirs = dc(this.dc.label)
      theirs.peer = this.dc; this.dc.peer = theirs
      queueMicrotask(() => {
        for (const f of other.ls.datachannel || []) f({ channel: theirs })
        if (neverOpen) return
        theirs.readyState = this.dc.readyState = 'open'
        this.dc.emit('open'); theirs.emit('open')
      })
    }

    close () { this.dc?.close(); this.closed = true }
  }
  const net = { WS, RTC, mute: false }
  return net
}

const T = ['wss://t']

async function setup (net = fakeNet(), { claimed = false } = {}) {
  const pad = newPad(); const inst = newInst()
  let rec = addPad(newHost(), pad, Date.now())
  if (claimed) rec = seenPad(rec, pad.id, inst, 'Pixel', Date.now())
  const ev = { live: [], end: [], msg: [] }
  const host = createPadHost({
    trackers: T, hash: await roomHash(rec.room), host: () => rec, tvName: () => 'Living room', RTC: net.RTC, WebSocket: net.WS,
    onLive: s => ev.live.push(s), onEnd: s => ev.end.push(s), onMessage: (s, m) => ev.msg.push(m)
  })
  await settle()
  const tv = { room: rec.room, ...pad }
  const connect = (extra = {}) => connectPad({ tv, inst, name: 'Pixel', trackers: T, RTC: net.RTC, WebSocket: net.WS, ...extra })
  return { host, ev, connect, tv, inst, net, rec: () => rec, setRec: r => { rec = r } }
}

describe('a remote and the page', () => {
  it('connect, exchange checked messages, and part', async () => {
    const { host, ev, connect } = await setup()
    const got = []; const closed = vi.fn()
    const s = await connect({ onMessage: m => got.push(m), onClose: closed })
    expect(s.name).toBe('Living room')
    await settle()
    expect(ev.live).toHaveLength(1)
    expect(ev.live[0]).toMatchObject({ name: 'Pixel', claim: true })
    expect(host.sessions()).toHaveLength(1)
    s.send({ t: 'key', k: 'up', s: 1 })
    s.send({ t: 'key', k: 'eject', s: 2 }) // dropped by the page
    s.send({ t: 'ping' })
    await settle()
    expect(ev.msg).toEqual([{ t: 'key', k: 'up', s: 1, r: false }])
    ev.live[0].send({ t: 'state', ack: 1 })
    ev.live[0].send({ t: 'nonsense' })
    await settle()
    expect(got).toEqual([{ t: 'state', ack: 1, view: '', focus: '', typing: null, play: null, gesture: false, others: [] }])
    s.close()
    await settle()
    expect(closed).not.toHaveBeenCalled() // closed by the phone itself
    expect(ev.end).toHaveLength(1)
    expect(host.sessions()).toHaveLength(0)
    host.stop()
  })

  it('end on the phone when the page removes the remote', async () => {
    const { host, ev, connect, tv } = await setup()
    const closed = vi.fn()
    await connect({ onClose: closed })
    await settle()
    host.kick(tv.id)
    await settle()
    expect(closed).toHaveBeenCalledTimes(1)
    expect(ev.end).toHaveLength(1)
    host.kick(tv.id) // already gone
    host.stop()
  })

  it('keep one connection per remote: a new one closes the older', async () => {
    const { host, ev, connect } = await setup()
    const first = vi.fn()
    await connect({ onClose: first })
    await settle()
    await connect()
    await settle()
    expect(first).toHaveBeenCalledTimes(1)
    expect(host.sessions()).toHaveLength(1)
    expect(ev.live).toHaveLength(2)
    host.stop()
    await settle()
    expect(host.sessions()).toHaveLength(0)
  })

  it('reach the page while another remote is in the room, waiting for its own answer', async () => {
    const net = fakeNet()
    const { host, ev, connect, tv } = await setup(net)
    // a second phone, mid-connect: announced in the room after the page, its socket open, answering no one
    const lurker = new net.WS('wss://t'); const offered = []
    lurker.onmessage = e => offered.push(JSON.parse(e.data))
    lurker.send(JSON.stringify({ action: 'announce', info_hash: bin(await roomHash(tv.room)), peer_id: 'L'.repeat(20), event: 'started', numwant: 0, offers: [] }))
    const s = await connect({ timeoutMs: 500 })
    expect(s.name).toBe('Living room')
    await settle()
    expect(ev.live).toHaveLength(1)
    expect(offered.filter(m => m.offer)).toHaveLength(1) // it was handed a copy, and dropped it
    lurker.close(); host.stop()
  })

  it('close the older connection of a phone paired again under a new remote', async () => {
    const { host, ev, connect, tv, inst, net, rec, setRec } = await setup()
    const first = vi.fn()
    await connect({ onClose: first })
    await settle()
    const again = newPad()
    setRec(addPad(rec(), again, Date.now()))
    const other = vi.fn()
    const otherInst = newInst()
    const third = newPad(); setRec(addPad(rec(), third, Date.now()))
    await connectPad({ tv: { room: tv.room, ...third }, inst: otherInst, name: 'Tablet', trackers: T, RTC: net.RTC, WebSocket: net.WS, onClose: other })
    await settle()
    await connectPad({ tv: { room: tv.room, ...again }, inst, name: 'Pixel', trackers: T, RTC: net.RTC, WebSocket: net.WS })
    await settle()
    expect(first).toHaveBeenCalledTimes(1) // the same phone's older connection
    expect(other).not.toHaveBeenCalled() // another phone stays
    expect(host.sessions().map(s => s.id).sort()).toEqual([again.id, third.id].sort())
    expect(ev.live).toHaveLength(3)
    host.stop()
  })

  it('refuse a removed remote with its reason', async () => {
    const { host, connect, setRec, rec } = await setup()
    setRec({ ...rec(), pads: [] })
    await expect(connect()).rejects.toMatchObject({ code: 'gone' })
    host.stop()
  })

  it('drop a remote over its message rate', async () => {
    const { host, ev, connect } = await setup()
    const s = await connect()
    for (let i = 0; i < 100; i++) s.send({ t: 'key', k: 'up', s: i })
    await settle(40)
    expect(ev.msg.length).toBeGreaterThanOrEqual(40)
    expect(ev.msg.length).toBeLessThan(100)
    host.stop()
  })

  it('give up when no answer comes back', async () => {
    const net = fakeNet({ dropAnswers: true })
    const { host, connect } = await setup(net)
    await expect(connect({ timeoutMs: 50 })).rejects.toMatchObject({ code: 'timeout' })
    host.stop()
  })

  it('give up when the channel never opens', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    try {
      const net = fakeNet({ neverOpen: true })
      const { host, connect } = await setup(net)
      let out = null
      connect().catch(e => { out = e })
      for (let i = 0; i < 30 && !out; i++) { await settle(); await vi.advanceTimersByTimeAsync(OPEN_MS / 10) }
      expect(out.code).toBe('unreachable')
      await vi.advanceTimersByTimeAsync(CHANNEL_MS) // the page gives its half up too
      host.stop()
    } finally { vi.useRealTimers() }
  })

  it('end a silent connection on both sides', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
    try {
      const { host, ev, connect, net } = await setup()
      const closed = vi.fn()
      const p = connect({ onClose: closed })
      await vi.advanceTimersByTimeAsync(10)
      await p
      // both sides ping each other, so nothing ends while the channel carries messages
      await vi.advanceTimersByTimeAsync(QUIET_MS * 3)
      expect(closed).not.toHaveBeenCalled()
      expect(ev.end).toHaveLength(0)
      // then nothing gets through, and neither end is told: each finds the silence itself
      net.mute = true
      await vi.advanceTimersByTimeAsync(QUIET_MS + PING_MS)
      expect(closed).toHaveBeenCalledTimes(1)
      expect(ev.end).toHaveLength(1)
      expect(host.sessions()).toHaveLength(0)
      host.stop()
    } finally { vi.useRealTimers() }
  })

  it('answer at most a few offers at once', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    try {
      const net = fakeNet({ noChannel: true })
      const { host, connect } = await setup(net)
      const tries = Array.from({ length: MAX_PENDING + 3 }, () => connect({ timeoutMs: 1000 }).catch(e => e.code))
      await vi.advanceTimersByTimeAsync(OPEN_MS + 1000)
      const codes = await Promise.all(tries)
      // the answered ones got their answer and then no channel; the ones over the limit no answer at all
      expect(codes.filter(c => c === 'unreachable')).toHaveLength(MAX_PENDING)
      expect(codes.filter(c => c === 'timeout')).toHaveLength(3)
      host.stop()
    } finally { vi.useRealTimers() }
  })
})
