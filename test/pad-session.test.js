// The page hosting remotes and a remote connecting, end to end over a fake tracker and fake peer
// connections that join their data channels when the answer is taken.
import { describe, it, expect, vi } from 'vitest'
import { createPadHost, MAX_PENDING, CHANNEL_MS } from '../js/pad-host.js'
import { connectPad, OPEN_MS } from '../js/pad-client.js'
import { newHost, newPad, addPad, newInst, seenPad } from '../js/pad-pair.js'
import { roomHash } from '../js/pad-pair.js'
import { QUIET_MS, PING_MS } from '../js/pad-link.js'
import { bin } from '../js/pad-signal.js'
import { artParts } from '../js/pad-wire.js'

const tick = () => new Promise(r => setImmediate(r)) // not a faked timer
const settle = async (n = 20) => { for (let i = 0; i < n; i++) await tick() }
// crypto.subtle (the room hash, the handshake MACs) finishes on Node's thread pool, not in a microtask, a
// few ticks or a faked timer: on a busy machine it can take many turns of the event loop. A test on faked
// timers waits for it here, in real time, before it moves the clock; otherwise the clock passes timers the
// code has not set yet, and they never fire.
async function until (cond, ms = 4000) {
  const end = performance.now() + ms
  while (!cond()) {
    if (performance.now() > end) throw new Error('still waiting after ' + ms + ' ms')
    await tick()
  }
}

// --- a tracker: sockets announce into rooms; as a real one, it hands offer i to the i-th of the room's other
// peers it picks (here the latest to arrive first, the page last), at most numwant of them; answers go to
// their asker, and a socket that closes leaves the room
function fakeNet ({ dropAnswers = false, noChannel = false, seedersApart = false } = {}) {
  const rooms = new Map() // info_hash -> Map(peer_id -> ws)
  const byFp = new Map()
  let n = 0
  class WS {
    constructor (url) { this.url = url; queueMicrotask(() => this.onopen?.()) }
    send (s) {
      const m = JSON.parse(s)
      const room = rooms.get(m.info_hash) || new Map(); rooms.set(m.info_hash, room)
      if (m.offers?.length) net.offered++ // a remote's announce: its room hash is done
      if (m.event === 'stopped') { room.delete(m.peer_id); return }
      room.set(m.peer_id, this); this.left = m.left
      // tracker.openwebtorrent.com, seen 2026-12-26: two peers that both have everything are never introduced
      const others = [...room].filter(([id, ws]) => id !== m.peer_id && !(seedersApart && ws.left === 0 && m.left === 0)).reverse().slice(0, m.numwant ?? 0)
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
      if (d.type !== 'answer' || net.noChannel) return
      const other = byFp.get(/sha-256 (\S+)/.exec(d.sdp)[1])
      const theirs = dc(this.dc.label)
      theirs.peer = this.dc; this.dc.peer = theirs
      queueMicrotask(() => {
        for (const f of other.ls.datachannel || []) f({ channel: theirs })
        theirs.readyState = this.dc.readyState = 'open'
        this.dc.emit('open'); theirs.emit('open')
      })
    }

    close () { this.dc?.close(); this.closed = true }
  }
  const net = { WS, RTC, mute: false, offered: 0, noChannel }
  return net
}

const T = ['wss://t']

async function setup (net = fakeNet(), { claimed = false } = {}) {
  const pad = newPad(); const inst = newInst()
  let rec = addPad(newHost(), pad, Date.now())
  if (claimed) rec = seenPad(rec, pad.id, inst, 'Pixel', Date.now())
  const ev = { live: [], end: [], msg: [], reach: [], trouble: [] }
  const host = createPadHost({
    trackers: T, hash: await roomHash(rec.room), host: () => rec, tvName: () => 'Living room', RTC: net.RTC, WebSocket: net.WS,
    onLive: s => ev.live.push(s), onEnd: s => ev.end.push(s), onMessage: (s, m) => ev.msg.push(m),
    onReach: ok => ev.reach.push(ok), onTrouble: saw => ev.trouble.push(saw)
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
    expect(got).toEqual([{ t: 'state', ack: 1, view: '', focus: '', typing: null, play: null, gesture: false, others: [], pivot: '', layer: 'page', offer: false }])
    s.close()
    await settle()
    expect(closed).not.toHaveBeenCalled() // closed by the phone itself
    expect(ev.end).toHaveLength(1)
    expect(host.sessions()).toHaveLength(0)
    host.stop()
  })

  it('meet through a tracker that never introduces two peers with nothing left to fetch', async () => {
    const { host, connect } = await setup(fakeNet({ seedersApart: true }))
    expect((await connect({ timeoutMs: 500 })).name).toBe('Living room')
    host.stop()
  })

  it('a browser that cannot set a connection up is not a TV that does not answer', async () => {
    const net = fakeNet()
    const { host, connect } = await setup(net)
    class NoOffer extends net.RTC { async createOffer () { throw Object.assign(new Error('no'), { code: 11 }) } }
    await expect(connect({ RTC: NoOffer })).rejects.toMatchObject({ code: 'failed' })
    class BadAnswer extends net.RTC { async setRemoteDescription () { throw Object.assign(new Error('no'), { code: 11 }) } }
    await expect(connect({ RTC: BadAnswer })).rejects.toMatchObject({ code: 'failed' })
    host.stop()
  })

  it('a level-1 phone drives a level-2 page as before', async () => {
    const { host, ev, connect } = await setup()
    const got = []
    const s = await connect({ level: 1, onMessage: m => got.push(m) })
    await settle()
    expect(s.f).toBe(1); expect(ev.live[0].f).toBe(1) // the page speaks 1 to it: no pictures, nothing new asked
    s.send({ t: 'key', k: 'ok', s: 1 }); s.send({ t: 'text', v: 'harbor', s: 2 })
    await settle()
    expect(ev.msg).toEqual([{ t: 'key', k: 'ok', s: 1, r: false }, { t: 'text', v: 'harbor', s: 2 }])
    // what the page sends a level-2 phone too reaches it; the extra fields are what an older phone drops
    ev.live[0].send({ t: 'state', ack: 2, view: 'movies', pivot: 'movies', layer: 'page', play: { kind: 'video', title: 'T', pos: 1, at: 1, art: 'ab1' } })
    await settle()
    expect(got[0]).toMatchObject({ ack: 2, view: 'movies', play: { title: 'T' } })
    host.stop()
  })

  it('a level-2 phone drives a level-1 page with what that page knows', async () => {
    const net = fakeNet()
    const pad = newPad(); const inst = newInst()
    const rec = addPad(newHost(), pad, Date.now())
    const msgs = []; const lives = []
    const host = createPadHost({
      trackers: T, hash: await roomHash(rec.room), host: () => rec, tvName: () => 'Den', RTC: net.RTC, WebSocket: net.WS, level: 1,
      onLive: x => lives.push(x), onMessage: (x, m) => msgs.push(m)
    })
    await settle()
    const got = []
    const s = await connectPad({ tv: { room: rec.room, ...pad }, inst, name: 'Pixel', trackers: T, RTC: net.RTC, WebSocket: net.WS, onMessage: m => got.push(m) })
    await settle()
    expect(s.f).toBe(1); expect(lives[0].f).toBe(1) // the phone hides go, subtitles, speeds and chapters
    s.send({ t: 'key', k: 'down', s: 1 })
    await settle()
    expect(msgs).toEqual([{ t: 'key', k: 'down', s: 1, r: false }])
    lives[0].send({ t: 'state', ack: 1, view: 'home' }) // a level-1 page's state: no pivot, layer or offer
    await settle()
    expect(got[0]).toMatchObject({ ack: 1, view: 'home', pivot: '', layer: 'page', offer: false })
    host.stop()
  })

  it('two level-2 ends speak level 2, and a picture crosses in parts', async () => {
    const { host, ev, connect } = await setup()
    const got = []
    const s = await connect({ onMessage: m => got.push(m) })
    await settle()
    expect(s.f).toBe(2); expect(ev.live[0].f).toBe(2)
    s.send({ t: 'go', to: 'books', s: 1 }); s.send({ t: 'sub', i: -1, s: 2 }); s.send({ t: 'rate', v: 1.5, s: 3 }); s.send({ t: 'key', k: 'chap-next', s: 4 })
    s.send({ t: 'go', to: '#/settings', s: 5 }) // dropped: not a section
    await settle()
    expect(ev.msg.map(m => m.t + ':' + (m.to ?? m.i ?? m.v ?? m.k))).toEqual(['go:books', 'sub:-1', 'rate:1.5', 'key:chap-next'])
    const url = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='
    for (const p of artParts('p1', url)) ev.live[0].send(p)
    await settle()
    expect(got.filter(m => m.t === 'art').map(m => m.d).join('')).toBe(url)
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
      const net = fakeNet({ noChannel: true })
      const { host, ev, connect } = await setup(net)
      let out = null
      connect().then(() => { out = 'connected' }, e => { out = e })
      await until(() => net.offered === 1)
      await settle() // the answer comes back; no channel follows
      await vi.advanceTimersByTimeAsync(OPEN_MS - 1)
      expect(out).toBe(null) // still waiting for it
      await vi.advanceTimersByTimeAsync(1)
      await settle()
      expect(out?.code).toBe('unreachable')
      expect(out.saw).toMatchObject({ tried: 0, heard: false }) // what ICE saw comes with it
      expect(ev.trouble).toEqual([])
      await vi.advanceTimersByTimeAsync(CHANNEL_MS) // the page gives its half up too, and says so
      await settle()
      expect(ev.trouble).toHaveLength(1)
      expect(ev.reach).toEqual([true])
      host.stop()
    } finally { vi.useRealTimers() }
  })

  it('a try that failed is not told once a later one connected', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    try {
      const net = fakeNet({ noChannel: true })
      const { host, ev, connect } = await setup(net)
      const first = connect().catch(e => e.code)
      await until(() => net.offered === 1); await settle()
      await vi.advanceTimersByTimeAsync(OPEN_MS)
      expect(await first).toBe('unreachable')
      net.noChannel = false
      let on = false; connect().then(() => { on = true })
      await until(() => on); await settle()
      expect(ev.live).toHaveLength(1)
      await vi.advanceTimersByTimeAsync(CHANNEL_MS) // the first try's time runs out on the page
      await settle()
      expect(ev.trouble).toEqual([])
      net.noChannel = true // a try after it is told
      const third = connect().catch(e => e.code)
      await until(() => net.offered === 3); await settle()
      await vi.advanceTimersByTimeAsync(CHANNEL_MS); await settle()
      expect(await third).toBe('unreachable')
      expect(ev.trouble).toHaveLength(1)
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
      await until(() => net.offered === MAX_PENDING + 3) // every phone's offer is out and its timeout set
      await settle() // the page answers the ones it takes
      await vi.advanceTimersByTimeAsync(OPEN_MS + 1000)
      const codes = await Promise.all(tries)
      // the answered ones got their answer and then no channel; the ones over the limit no answer at all
      expect(codes.filter(c => c === 'unreachable')).toHaveLength(MAX_PENDING)
      expect(codes.filter(c => c === 'timeout')).toHaveLength(3)
      host.stop()
    } finally { vi.useRealTimers() }
  })
})
