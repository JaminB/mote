// The page hosting remotes and a remote connecting, end to end over a fake tracker and fake peer
// connections that join their data channels when the answer is taken.
import { describe, it, expect, vi } from 'vitest'
import { createPadHost, MAX_PENDING, CHANNEL_MS } from '../js/pad-host.js'
import { connectPad, OPEN_MS, HEAL_MS, MESSAGES, PICTURES } from '../js/pad-client.js'
import { newHost, newPad, addPad, newInst, seenPad } from '../js/pad-pair.js'
import { roomHash } from '../js/pad-pair.js'
import { QUIET_MS, PING_MS } from '../js/pad-link.js'
import { bin } from '../js/pad-signal.js'
import { artParts, stateMessage } from '../js/pad-wire.js'
import { liveKeys } from '../js/pad-remote.js'
import { encodeHint } from '../js/pad-meet.js'
import { lifetime } from '../js/pad-mount.js'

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
    constructor (url) { this.url = url; if (net.slowTracker) net.slowTracker.push(this); else queueMicrotask(() => this.onopen?.()) }
    send (s) {
      net.wire.push(s)
      const m = JSON.parse(net.old ? s.replace(/a=x-mote:[^\\]*\\r\\n/, '') : s) // old: an end that never sealed
      const room = rooms.get(m.info_hash) || new Map(); rooms.set(m.info_hash, room)
      if (m.offers?.length) net.offered++ // a remote's announce: its room hash is done
      if (m.event === 'stopped') { room.delete(m.peer_id); return }
      room.set(m.peer_id, this); this.left = m.left
      // tracker.openwebtorrent.com, seen 2026-12-26: two peers that both have everything are never introduced
      const others = [...room].filter(([id, ws]) => id !== m.peer_id && !(seedersApart && ws.left === 0 && m.left === 0)).reverse().slice(0, m.numwant ?? 0)
      others.forEach(([, ws], i) => {
        const o = (m.offers || [])[i]
        if (o) (net.held ? f => net.held.push(f) : queueMicrotask)(() => ws.onmessage?.({ data: JSON.stringify({ info_hash: m.info_hash, peer_id: m.peer_id, offer_id: o.offer_id, offer: o.offer }) }))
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
    constructor (cfg) { this.meet = cfg.iceServers.flatMap(x => x.urls).filter(u => /^stun:(192\.168|10)\./.test(u)); this.home = []; net.pcs.push(this); this.fp = 'F' + (++n); this.ls = {}; this.iceGatheringState = 'complete'; byFp.set(this.fp, this) }
    addEventListener (t, f) { (this.ls[t] ||= []).push(f) }
    removeEventListener () {}
    createDataChannel (label) { this.dc = dc(label); return this.dc }
    // a bridge asked tells this end its home address
    get sdp () { return `a=fingerprint:sha-256 ${this.fp}\r\n` + this.meet.map((u, i) => `a=candidate:${i} 1 udp 9 192.168.1.${this.fp.slice(1)} 50000 typ srflx raddr 0.0.0.0 rport 0\r\n`).join('') }
    async createOffer () { return { type: 'offer', sdp: this.sdp } }
    async createAnswer () { return { type: 'answer', sdp: this.sdp } }
    async addIceCandidate (c) { if (net.pickyIce) throw new Error('no'); this.home.push(c.candidate) }
    async setLocalDescription (d) { this.localDescription = d }
    async setRemoteDescription (d) {
      this.remoteDescription = d
      if (d.type !== 'answer') return
      net.taken++
      if (net.noChannel) { this.join = () => join(this, d); return }
      join(this, d)
    }

    close () { this.dc?.close(); this.closed = true }
  }
  function join (pc, d) {
    const other = byFp.get(/sha-256 (\S+)/.exec(d.sdp)[1])
    const theirs = dc(pc.dc.label)
    theirs.peer = pc.dc; pc.dc.peer = theirs
    queueMicrotask(() => {
      for (const f of other.ls.datachannel || []) f({ channel: theirs })
      theirs.readyState = pc.dc.readyState = 'open'
      pc.dc.emit('open'); theirs.emit('open')
    })
  }
  const net = { WS, RTC, mute: false, offered: 0, taken: 0, noChannel, wire: [], pcs: [] }
  return net
}

const T = ['wss://t']

async function setup (net = fakeNet(), { claimed = false, meet, level } = {}) {
  const pad = newPad(); const inst = newInst()
  let rec = addPad(newHost(), pad, Date.now())
  if (claimed) rec = seenPad(rec, pad.id, inst, 'Pixel', Date.now())
  const ev = { live: [], end: [], msg: [], reach: [], trouble: [] }
  const host = createPadHost({
    trackers: T, hash: await roomHash(rec.room), host: () => rec, tvName: () => 'Living room', RTC: net.RTC, WebSocket: net.WS,
    onLive: s => ev.live.push(s), onEnd: s => ev.end.push(s), onMessage: (s, m) => ev.msg.push(m),
    onReach: ok => ev.reach.push(ok), onTrouble: saw => ev.trouble.push(saw), meet, level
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

  const song = { kind: 'audio', title: 'T', pos: 1, at: 1, shuffle: true, repeat: 'all' }
  it.each([['this phone and this page', {}, {}, 4, true], ['a level-3 phone', { level: 3 }, {}, 3, false], ['a level-3 page', {}, { level: 3 }, 3, false]])('shuffle and repeat, %s', async (_, phone, page, f, offered) => {
    const { host, ev, connect } = await setup(fakeNet(), page)
    const got = []; const s = await connect({ ...phone, onMessage: m => got.push(m) }); await settle()
    expect([s.f, ev.live[0].f]).toEqual([f, f])
    ev.live[0].send(stateMessage({ play: song })); await settle()
    expect(got[0].play.title).toBe('T'); expect(liveKeys(got[0].play, s.f).has('shuffle')).toBe(offered)
    s.send({ t: 'key', k: 'next', s: 1 }); await settle(); expect(ev.msg).toEqual([{ t: 'key', k: 'next', s: 1, r: false }])
    host.stop()
  })

  const H = encodeHint({ port: 6683, ips: ['192.168.1.20'] }); const H2 = encodeHint({ port: 6683, ips: ['10.0.0.4'] })
  const PRIVATE = /192\.168\.|10\.0\.0\./
  it('meet through the bridge: home addresses reach the other end, never a tracker', async () => {
    const { host, ev, connect, net, tv } = await setup(fakeNet(), { meet: async () => H })
    const got = []
    const s = await connect({ tv: { ...tv, h: H }, onMessage: m => got.push(m) })
    await settle()
    expect(net.offered).toBe(1)
    expect(net.wire.join('')).not.toMatch(PRIVATE)
    expect(net.wire.filter(x => x.includes('x-mote'))).toHaveLength(2)
    const [phone, page] = net.pcs
    expect(phone.home).toEqual([expect.stringContaining('192.168.1.' + page.fp.slice(1))])
    expect(page.home).toEqual([expect.stringContaining('192.168.1.' + phone.fp.slice(1))])
    expect(phone.remoteDescription.sdp + page.remoteDescription.sdp).not.toContain('x-mote')
    expect(got).toEqual([{ t: 'at', h: H }])
    host.tell(''); host.tell(null); await settle()
    expect(got).toEqual([{ t: 'at', h: H }, { t: 'at', h: '' }])
    s.close(); host.stop()
    expect(ev.live[0].f).toBe(4)
  })

  it('an address the browser does not take, or a bridge that fails, stops nothing', async () => {
    const net = fakeNet(); net.pickyIce = true
    const a = await setup(net, { meet: async () => H })
    await a.connect({ tv: { ...a.tv, h: H } }); a.host.stop()
    const b = await setup(fakeNet(), { meet: async () => { throw new Error('x') } })
    const got = []
    await b.connect({ onMessage: m => got.push(m) }); await settle()
    expect(got).toEqual([]); b.host.stop()
  })

  it('an older phone is answered as before, without a private address, and is never sent at', async () => {
    const net = fakeNet(); net.old = true
    const { host, connect } = await setup(net, { meet: async () => H })
    const got = []
    const s = await connect({ level: 2, onMessage: m => got.push(m) })
    await settle(); host.tell(H); await settle()
    expect(s.f).toBe(2)
    expect(got).toEqual([])
    const answer = net.wire.find(x => x.includes('"answer"'))
    expect(answer).not.toMatch(PRIVATE); expect(answer).not.toContain('x-mote')
    host.stop()
  })

  it('a phone that knows an old address, or none, asks once more where the answer says', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    try {
      for (const h of [undefined, H2]) {
        const net = fakeNet({ noChannel: true })
        const { host, ev, connect, tv } = await setup(net, { meet: async () => H })
        let on = false
        connect({ tv: { ...tv, h } }).then(() => { on = true })
        await until(() => net.taken === 1); await settle()
        await vi.advanceTimersByTimeAsync(HEAL_MS - 1); await settle()
        expect(net.offered).toBe(1)
        net.noChannel = false // the second one opens
        await vi.advanceTimersByTimeAsync(1)
        await until(() => on); await settle()
        expect(net.offered).toBe(2)
        const [first, second] = net.pcs.filter(p => p.dc)
        expect(second.meet).toEqual(['stun:192.168.1.20:6683'])
        expect([first.closed, second.closed]).toEqual([true, undefined]) // the first try is let go
        expect(ev.live).toHaveLength(1)
        host.stop()
      }
    } finally { vi.useRealTimers() }
  })

  it('the first way still counts while the second is asked for; both failing is said', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    try {
      const net = fakeNet({ noChannel: true })
      const { host, connect, tv } = await setup(net, { meet: async () => H })
      let out = null
      connect({ tv }).then(() => { out = 'connected' }, e => { out = e.code })
      await until(() => net.taken === 1); await settle()
      await vi.advanceTimersByTimeAsync(HEAL_MS)
      await until(() => net.taken === 2); await settle()
      expect(out).toBe(null)
      net.pcs[0].join()
      await until(() => out)
      expect(out).toBe('connected')
      out = null
      connect({ tv }).catch(e => { out = e })
      await until(() => net.taken === 3); await settle()
      await vi.advanceTimersByTimeAsync(HEAL_MS)
      await until(() => net.taken === 4); await settle()
      await vi.advanceTimersByTimeAsync(OPEN_MS); await settle()
      expect(out.code).toBe('unreachable')
      expect(JSON.stringify(out.saw)).not.toMatch(PRIVATE)
      expect(net.pcs.filter(p => p.dc).slice(-2).every(p => p.closed)).toBe(true)
      host.stop()
    } finally { vi.useRealTimers() }
  })

  it('the second offer never goes out once the first way opened', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    try {
      const net = fakeNet({ noChannel: true })
      const { host, ev, connect, tv } = await setup(net, { meet: async () => H })
      let on = false
      connect({ tv }).then(() => { on = true })
      await until(() => net.taken === 1); await settle()
      net.slowTracker = []
      await vi.advanceTimersByTimeAsync(HEAL_MS)
      await until(() => net.slowTracker.length === 1) // the second is still reaching its tracker
      net.pcs[0].join()
      await until(() => on); await settle()
      net.slowTracker[0].onopen(); await settle()
      expect(net.offered).toBe(1)
      await vi.advanceTimersByTimeAsync(CHANNEL_MS); await settle()
      expect(ev.trouble).toEqual([])
      expect(host.sessions()).toHaveLength(1)
      host.stop()
    } finally { vi.useRealTimers() }
  })

  it('a second offer nobody answered does not hide what the first answer offered', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    try {
      const net = fakeNet({ noChannel: true })
      const { host, connect, tv } = await setup(net, { meet: async () => H })
      let out = null
      connect({ tv, timeoutMs: 3000 }).catch(e => { out = e })
      await until(() => net.taken === 1); await settle()
      const answered = net.pcs[0]
      answered.remoteDescription = { type: 'answer', sdp: answered.remoteDescription.sdp + 'a=candidate:1 1 udp 9 abc.local 50000 typ host\r\n' }
      host.stop()
      await vi.advanceTimersByTimeAsync(HEAL_MS)
      await until(() => net.offered === 2); await settle()
      await vi.advanceTimersByTimeAsync(OPEN_MS); await until(() => out)
      expect(out.code).toBe('unreachable')
      expect(out.saw.theirs.near).toBeTruthy()
    } finally { vi.useRealTimers() }
  })

  it('a hint that changed while a phone connected is the one it hears', async () => {
    let say
    const { host, connect } = await setup(fakeNet(), { meet: () => new Promise(resolve => { say = resolve }) })
    const got = []
    const p = connect({ onMessage: m => got.push(m) })
    await until(() => say)
    host.tell(''); say(H) // switched off meanwhile; what was asked before says the old one
    await p; await settle()
    expect(got.filter(m => m.t === 'at')).toEqual([{ t: 'at', h: '' }])
    host.stop()
  })

  it('two ends of this level speak it, and a picture crosses in parts', async () => {
    const { host, ev, connect } = await setup()
    const got = []
    const s = await connect({ onMessage: m => got.push(m) })
    await settle()
    expect(s.f).toBe(4); expect(ev.live[0].f).toBe(4)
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

  it('drop a page over its message rate; a picture on top of a press each 100 ms is not', async () => {
    const { host, ev, connect } = await setup()
    let now = Date.now(); const got = []
    await connect({ onMessage: m => got.push(m), now: () => now })
    await settle()
    const tv = ev.live[0]
    for (let i = 0; i < 1000; i++) tv.send(i % 2 ? { t: 'nope', k: 'up' } : { t: 'at', h: '' })
    await settle(40)
    expect(got.length).toBeGreaterThan(MESSAGES.burst - 5); expect(got.length).toBeLessThanOrEqual(MESSAGES.burst)
    now += 60e3; got.length = 0
    const parts = artParts('p1', 'data:image/png;base64,iVBORw0KGgoAAAAN' + 'A'.repeat(64996)); expect(parts).toHaveLength(19)
    for (let i = 0; i < 40; i++) { // four seconds of a held key, two states each, a new picture every second
      now += 100; tv.send({ t: 'state', ack: i }); tv.send({ t: 'state', ack: i })
      if (i % 10 === 0) for (const x of parts) tv.send(x)
      await settle(2)
    }
    await settle(40)
    expect(got.length).toBe(80 + 4 * 19)
    host.stop()
  })

  it('a picture arrives whole after a flood of answers; one of pictures is bounded too', async () => {
    const { host, ev, connect } = await setup()
    const now = Date.now(); const got = []
    await connect({ onMessage: m => got.push(m), now: () => now })
    await settle()
    const tv = ev.live[0]; const parts = artParts('p1', 'data:image/png;base64,iVBORw0KGgoAAAAN' + 'A'.repeat(64996))
    for (let i = 0; i < 500; i++) tv.send({ t: 'nope', k: 'up' })
    for (const x of parts) tv.send(x)
    await settle(60)
    expect(got.filter(m => m.t === 'art')).toHaveLength(parts.length)
    for (let i = 0; i < 500; i++) tv.send(parts[i % 19])
    await settle(60)
    expect(got.filter(m => m.t === 'art')).toHaveLength(PICTURES.burst)
    expect(got.length).toBeLessThanOrEqual(MESSAGES.burst + PICTURES.burst)
    host.stop()
  })

  it('a try given up in one window does not push out the window that connected', async () => {
    const net = fakeNet(); const { host, connect } = await setup(net)
    const one = lifetime().attempt(); const closed = vi.fn()
    const lost = connect({ signal: one.signal }).catch(e => e.code)
    one.stop()
    await connect({ onClose: closed })
    await settle(40)
    expect([await lost, closed.mock.calls.length, host.sessions().length]).toEqual(['closed', 0, 1])
    host.stop()
  })

  // the remote was closed while it connected: at each stage, all it opened goes, and no timer stays
  describe('stopped while connecting', () => {
    const stages = {
      'before it began': {},
      'the offer still being made': { gathering: true, at: p => p.pcs.length === 1 },
      'waiting for the answer': { net: { dropAnswers: true }, at: p => p.net.offered === 1 },
      'answered, no channel yet': { net: { noChannel: true }, at: p => p.net.taken === 1 }
    }
    for (const [name, { net: how, gathering, at }] of Object.entries(stages)) {
      it(name, async () => {
        const net = fakeNet(how)
        const { host, ev, connect } = await setup(net)
        const life = lifetime(); const p = { net, pcs: [], socks: [] }
        const RTC = class extends net.RTC { constructor (cfg) { super(cfg); p.pcs.push(this); if (gathering) this.iceGatheringState = 'gathering' } }
        const WebSocket = class extends net.WS { constructor (url) { super(url); p.socks.push(this) } close () { this.shut = true; super.close() } }
        let out = null
        if (!at) life.end()
        connect({ RTC, WebSocket, timers: life, signal: life.signal }).then(() => { out = 'connected' }, e => { out = e.code })
        if (at) { await until(() => at(p)); await settle(); expect(life.count().timers).toBeGreaterThan(0); life.end() }
        await settle()
        expect(out).not.toBe('connected')
        expect(p.pcs.length).toBe(at ? 1 : 0)
        expect(p.pcs.every(pc => pc.closed)).toBe(true)
        expect(p.socks.every(ws => ws.shut)).toBe(true)
        expect(life.count()).toEqual({ timers: 0, listeners: 0 })
        expect(ev.live).toHaveLength(0)
        host.stop()
      })
    }
    it('once connected the signal is done with: closing is the session\'s own', async () => {
      const { host, ev, connect } = await setup()
      const life = lifetime(); const closed = vi.fn()
      const s = await connect({ timers: life, signal: life.signal, onClose: closed })
      await settle()
      expect(life.count().timers).toBe(1) // the ping
      s.close(); await settle()
      expect(life.count().timers).toBe(0)
      life.end()
      expect(closed).not.toHaveBeenCalled()
      expect(ev.end).toHaveLength(1)
      host.stop()
    })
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
      await until(() => net.taken === 1)
      await settle() // the answer came back; no channel follows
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
      const { host, ev, connect, tv, rec, setRec } = await setup(net)
      const first = connect().catch(e => e.code)
      await until(() => net.taken === 1); await settle()
      await vi.advanceTimersByTimeAsync(OPEN_MS)
      expect(await first).toBe('unreachable')
      net.noChannel = false
      let on = false; connect().then(() => { on = true })
      await until(() => on); await settle()
      expect(ev.live).toHaveLength(1)
      await vi.advanceTimersByTimeAsync(CHANNEL_MS) // the first try's time runs out on the page
      await settle()
      expect(ev.trouble).toEqual([])
      net.noChannel = true // its own try beside a connection it has says nothing; another phone's is told
      const third = connect().catch(e => e.code)
      await until(() => net.taken === 3); await settle()
      await vi.advanceTimersByTimeAsync(CHANNEL_MS); await settle()
      expect(await third).toBe('unreachable')
      expect(ev.trouble).toEqual([])
      const pad = newPad(); setRec(addPad(rec(), pad, Date.now()))
      const other = connect({ tv: { ...tv, ...pad }, inst: newInst(), name: 'Tablet' }).catch(e => e.code)
      await until(() => net.taken === 4); await settle()
      await vi.advanceTimersByTimeAsync(CHANNEL_MS); await settle()
      expect(await other).toBe('unreachable')
      expect(ev.trouble).toHaveLength(1)
      host.stop()
    } finally { vi.useRealTimers() }
  })

  for (const old of [false, true]) {
    it(`${old ? 'an old' : 'a new'} remote: only its own connection takes back the word about its failed try`, async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
      try {
        const net = fakeNet({ noChannel: true })
        const { host, ev, connect, tv, rec, setRec } = await setup(net)
        const pad = newPad(); setRec(addPad(rec(), pad, Date.now()))
        const phone = () => { net.old = old; return connect(old ? { level: 2 } : {}) }
        const fails = async () => {
          const n = net.taken; const code = phone().catch(e => e.code)
          await until(() => net.taken === n + 1); await settle(); net.old = false
          await vi.advanceTimersByTimeAsync(CHANNEL_MS); await settle()
          expect(await code).toBe('unreachable')
        }
        const opens = async p => { let on = false; p.then(() => { on = true }); await until(() => on); await settle(); net.old = false }
        await fails()
        expect(ev.trouble).toHaveLength(1)
        net.noChannel = false
        await opens(connect({ tv: { ...tv, ...pad }, inst: newInst(), name: 'Tablet' })) // another phone, a new remote
        expect(ev.trouble).toHaveLength(1)
        await opens(phone())
        expect(ev.trouble).toHaveLength(2); expect(ev.trouble[1]).toBe(null)
        net.noChannel = true
        await fails() // connected: a try of its own beside that says nothing
        expect(ev.trouble).toHaveLength(2)
        host.stop()
      } finally { vi.useRealTimers() }
    })
  }

  for (const late of [false, true]) {
    it(`a second offer that ${late ? 'reaches the page just after' : 'was answered before'} the first way opened is no trouble`, async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
      try {
        const net = fakeNet({ noChannel: true })
        const { host, ev, connect, tv } = await setup(net, { meet: async () => H })
        let on = null
        connect({ tv }).then(s => { on = s })
        await until(() => net.taken === 1); await settle()
        if (late) net.held = []
        await vi.advanceTimersByTimeAsync(HEAL_MS)
        await until(() => late ? net.held.length : net.taken === 2); await settle()
        net.pcs[0].join()
        await until(() => on); await settle()
        const made = net.pcs.length
        if (late) { net.held.forEach(f => f()); await until(() => net.pcs.length > made); await settle() }
        expect(host.sessions()).toHaveLength(1)
        if (late) { on.close(); await settle() } // also when it has left again by the time the try is given up
        await vi.advanceTimersByTimeAsync(CHANNEL_MS); await settle()
        expect(ev.trouble).toEqual([])
        host.stop()
      } finally { vi.useRealTimers() }
    })
  }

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
      await until(() => net.taken === MAX_PENDING) // the page answered the ones it takes
      await settle() // and their wait for a channel has begun
      await vi.advanceTimersByTimeAsync(OPEN_MS + 1000)
      const codes = await Promise.all(tries)
      // the answered ones got their answer and then no channel; the ones over the limit no answer at all
      expect(codes.filter(c => c === 'unreachable')).toHaveLength(MAX_PENDING)
      expect(codes.filter(c => c === 'timeout')).toHaveLength(3)
      host.stop()
    } finally { vi.useRealTimers() }
  })
})
