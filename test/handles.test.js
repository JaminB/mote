import { describe, it, expect, vi } from 'vitest'
import { registry, usable, whenReady, createConnector, reopenWhy, letGo, STUCK_AFTER, MAX_REOPENS, eventsRetry } from '../js/handles.js'

const H = '08ada5a7a6183aae1e09d831df6748d566095a10'

// A stand-in for a torrent object (bridge.js BTorrent / WebTorrent's): events, ready, destroy.
function fakeTorrent (hash = H) {
  const h = {}
  const t = {
    infoHash: hash,
    ready: false,
    destroyed: false,
    on (ev, fn) { (h[ev] ||= []).push(fn); return t },
    off (ev, fn) { h[ev] = (h[ev] || []).filter(f => f !== fn); return t },
    once (ev, fn) { const w = (...a) => { t.off(ev, w); fn(...a) }; return t.on(ev, w) },
    emit (ev, ...a) { for (const f of (h[ev] || []).slice()) f(...a) },
    fill () { t.ready = true; t.emit('ready') },
    destroy () { t.destroyed = true; t.emit('close') }
  }
  return t
}
const settled = p => Promise.race([p.then(() => 'ready', () => 'rejected'), new Promise(resolve => setTimeout(() => resolve('pending'), 20))])

describe('registry', () => {
  it('lets go of a hash only while it still names that torrent', () => {
    const r = registry()
    const old = fakeTorrent(); const now = fakeTorrent()
    r.set(H, old)
    r.set(H, now) // a new one for the same hash took its place
    // the old one's late destroy must not take the new one out: it would get no events again
    expect(r.drop(H, old)).toBe(false)
    expect(r.get(H)).toBe(now)
    expect(r.has(H)).toBe(true)
    expect([...r.values()]).toEqual([now])
    expect(r.drop(H, now)).toBe(true)
    expect(r.has(H)).toBe(false)
  })
})

describe('whenReady', () => {
  it('resolves at once for a ready torrent and when one becomes ready', async () => {
    const t = fakeTorrent(); t.ready = true
    expect(await whenReady(t)).toBe(t)
    const u = fakeTorrent()
    const p = whenReady(u); u.fill()
    expect(await p).toBe(u)
  })
  it('rejects when the torrent closes or fails', async () => {
    const t = fakeTorrent(); const p = whenReady(t); t.destroy()
    await expect(p).rejects.toThrow(/closed/)
    const u = fakeTorrent(); const q = whenReady(u); u.emit('error', new Error('boom'))
    await expect(q).rejects.toThrow('boom')
  })
  it('rejects at once for a torrent that closed before anyone waited (it used to wait for ever)', async () => {
    const t = fakeTorrent(); t.destroy()
    expect(await settled(whenReady(t))).toBe('rejected')
  })
})

describe('usable', () => {
  it('is false for nothing, a closed and a deferred torrent', () => {
    expect(usable(null)).toBe(false)
    expect(usable(fakeTorrent())).toBe(true)
    expect(usable({ destroyed: true })).toBe(false)
    expect(usable({ deferred: true })).toBe(false)
  })
})

// refuse: a background one's promote() fails (the bridge deferred it first)
function setup ({ find = () => null, refuse = false, onAttach = () => {} } = {}) {
  const live = new Map(); const connecting = new Map()
  const made = []
  const add = vi.fn(async (h, bg) => { const t = fakeTorrent(); t.promote = vi.fn(() => !(refuse && bg)); made.push(t); return t })
  const attach = t => { live.set(t.infoHash, t); onAttach(t) }
  const connect = createConnector({ live, connecting, find: async h => find(h), add, attach })
  return { live, connecting, add, made, connect }
}

describe('createConnector', () => {
  it('shares one torrent between everyone who asks, and the user’s is promoted', async () => {
    const x = setup()
    const [a, b] = await Promise.all([x.connect(H, { bg: true }), x.connect(H)])
    expect(a).toBe(b)
    expect(x.add).toHaveBeenCalledTimes(1)
    expect(x.add).toHaveBeenCalledWith(H, true)
    expect(a.__wanted).toBe(true)
    expect(a.promote).toHaveBeenCalledTimes(1)
    expect(x.connecting.size).toBe(0)
    // again later: the live one
    expect(await x.connect(H)).toBe(a)
    // a background ask does not make it the user's
    const y = setup()
    const t = await y.connect(H, { bg: true })
    expect(t.__wanted).toBeUndefined()
  })

  it('never hands the user a torrent let go of while they waited on its connect', async () => {
    // The bug: the waiter got the closed object; whenReady then waited for a 'close' already
    // emitted, and the player sat on "No peers yet" until a reload.
    let n = 0
    // gc (or a deferral) lets the first one go before the waiter runs
    const x = setup({ onAttach: t => { if (n++ === 0) { t.destroy(); x.live.delete(H) } } })
    const first = x.connect(H, { bg: true })
    const second = x.connect(H) // waits on the same connect
    const t0 = await first
    expect(t0.destroyed).toBe(true) // the background caller sees it closed
    const t = await second
    expect(t).not.toBe(t0)
    expect(usable(t)).toBe(true)
    expect(x.live.get(H)).toBe(t)
    expect(await settled(whenReady(t))).toBe('pending') // waits on a torrent that still gets events
  })

  it('makes a new one when the live one was deferred or closed', async () => {
    const x = setup()
    const t0 = await x.connect(H, { bg: true })
    t0.deferred = true
    const t = await x.connect(H)
    expect(t).not.toBe(t0)
    expect(x.add).toHaveBeenCalledTimes(2)
    expect(x.add).toHaveBeenLastCalledWith(H, false)
    t.destroyed = true
    const u = await x.connect(H)
    expect(u).not.toBe(t)
  })

  it('a promote that came after the bridge had deferred it makes a new one', async () => {
    const x = setup({ refuse: true })
    const t0 = await x.connect(H, { bg: true })
    const t = await x.connect(H) // its promote() says false: the 503 arrived first
    expect(t).not.toBe(t0)
    expect(x.made.length).toBe(2)
    expect(await x.connect(H)).toBe(t)
  })

  it('a promote refused by the torrent a waiter shares makes a new one', async () => {
    const x = setup({ refuse: true })
    const first = x.connect(H, { bg: true })
    const second = x.connect(H)
    const t0 = await first
    const t = await second
    expect(t).not.toBe(t0)
    expect(t).toBe(x.made[1])
  })

  it('tries once more only, and then hands out what it has', async () => {
    const x = setup()
    // every promote fails: no endless loop of new torrents
    x.add.mockImplementation(async () => { const t = fakeTorrent(); t.promote = () => false; x.made.push(t); return t })
    const t = await x.connect(H)
    expect(x.made.length).toBe(2)
    expect(t).toBe(x.made[1])
    // a live one that cannot be promoted: one retry, then it is handed out
    const y = setup()
    const own = fakeTorrent(); own.promote = () => false
    y.live.set(H, own)
    y.add.mockImplementation(async () => own)
    expect(await y.connect(H)).toBe(own)
  })

  it('uses the engine’s own torrent when it has a usable one', async () => {
    const own = fakeTorrent(); own.promote = () => true
    const x = setup({ find: () => own })
    expect(await x.connect(H)).toBe(own)
    expect(x.add).not.toHaveBeenCalled()
    const gone = fakeTorrent(); gone.destroyed = true
    const y = setup({ find: () => gone })
    expect(await y.connect(H)).not.toBe(gone)
    expect(y.add).toHaveBeenCalledTimes(1)
  })

  it('a background caller may get a deferred one (its run sees it close)', async () => {
    const x = setup()
    const first = x.connect(H, { bg: true })
    const again = x.connect(H, { bg: true })
    const t0 = await first
    t0.deferred = true
    expect(await again).toBe(t0)
  })
})

describe('letGo: may the page let go of a torrent', () => {
  const looking = { looking: true }
  it('one nobody uses goes at the next page', () => {
    expect(letGo({})).toBe('go')
    expect(letGo({}, { ready: true })).toBe('go')
  })
  it('not one that is used, on its way, or waited for', () => {
    for (const use of ['open', 'playing', 'video', 'saving', 'opening', 'waiting', 'asked', 'next']) {
      for (const how of [{}, looking, { ready: true }]) expect(letGo({ [use]: true }, how)).toBe(null)
    }
  })
  it('one that is read goes when that is done', () => {
    expect(letGo({ peeking: true })).toBe('peeked')
    expect(letGo({ peeking: true, playing: true })).toBe(null)
  })
  it('the opening was stopped, or another took its place: at once while its file details are looked for', () => {
    expect(letGo({ opening: true }, looking)).toBe(null)
    expect(letGo({ opening: false }, looking)).toBe('go')
    expect(letGo({ opening: false }, { ...looking, ready: true })).toBe(null)
  })
})

describe('reopenWhy', () => {
  const t = (o = {}) => ({ ready: false, destroyed: false, ...o })
  it('waits while nothing is shown, on a torrent that is fine, and once it is ready', () => {
    expect(reopenWhy()).toBe(null)
    const s = t()
    expect(reopenWhy({ shown: s, current: s, waited: 5 })).toBe(null)
    const r = t({ ready: true })
    expect(reopenWhy({ shown: r, current: r, tracked: false, known: true, waited: 999 })).toBe(null)
  })
  it('opens again a torrent that was closed, deferred, replaced or that no longer gets events', () => {
    const c = t({ destroyed: true })
    expect(reopenWhy({ shown: c, current: c })).toBe('closed')
    const d = t({ deferred: true })
    expect(reopenWhy({ shown: d, current: d })).toBe('closed')
    expect(reopenWhy({ shown: t(), current: t() })).toBe('replaced')
    expect(reopenWhy({ shown: t(), current: null })).toBe('replaced')
    const l = t()
    expect(reopenWhy({ shown: l, current: l, tracked: false })).toBe('lost')
  })
  it('asks again when the bridge has the torrent but no file details came', () => {
    const s = t()
    expect(reopenWhy({ shown: s, current: s, known: true, waited: STUCK_AFTER - 1 })).toBe(null)
    expect(reopenWhy({ shown: s, current: s, known: true, waited: STUCK_AFTER })).toBe('stuck')
    // without the bridge's word it may still be fetching metadata from peers: no reason
    expect(reopenWhy({ shown: s, current: s, known: false, waited: 999 })).toBe(null)
  })
  it('stops after a few tries', () => {
    const c = t({ destroyed: true })
    expect(reopenWhy({ shown: c, current: c, tries: MAX_REOPENS - 1 })).toBe('closed')
    expect(reopenWhy({ shown: c, current: c, tries: MAX_REOPENS })).toBe(null)
  })
})

describe('eventsRetry', () => {
  it('doubles from 1 s up to 30 s', () => {
    expect([0, 1, 2, 4, 5, 9, -1].map(eventsRetry)).toEqual([1000, 2000, 4000, 16000, 30000, 30000, 1000])
  })
})
