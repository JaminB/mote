import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { isPairing, samePairing, tryLink, linkQuestion, LINK_TEXT, GRACE_MS } from '../js/pairlink.js'
import { FIRST_MS } from '../js/bridge-wait.js'

const T1 = 'a'.repeat(32); const T2 = 'b'.repeat(32)
const OLD = { port: '50123', token: T1 }; const NEW = { port: '50999', token: T2 }

describe('the pairing', () => {
  it('a port and 32 hex letters, nothing else', () => {
    expect(isPairing(OLD)).toBe(true)
    for (const x of [null, undefined, {}, { port: '5', token: T1 }, { port: '50123', token: 'z'.repeat(32) }, { port: '50123', token: T1 + 'a' }, { port: '1.zz' }]) expect(isPairing(x)).toBe(false)
  })
  it('the same one, or still none', () => {
    expect([samePairing(null, null), samePairing({ port: 5, token: T1 }, { port: '5', token: T1 })]).toEqual([true, true])
    for (const x of [null, { port: 5, token: T2 }, { port: 6, token: T1 }]) expect(samePairing({ port: 5, token: T1 }, x)).toBe(false)
    expect(samePairing(null, { port: 5, token: T1 })).toBe(false)
  })
})

describe('what a link does', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })
  // when each bridge answers: ms and what; undefined: silent until the asking gives up
  function bridges ({ old, next }) {
    const asked = []
    const answers = (p, ms) => new Promise(resolve => {
      const which = p.token === OLD.token && p.port === OLD.port ? 'old' : 'next'; asked.push(which)
      const [at, yes] = { old, next }[which] || [ms, false]
      setTimeout(resolve, Math.min(at, ms), at <= ms && yes)
    })
    return { asked, answers }
  }
  async function run (x, more = {}) {
    const b = bridges(x); const from = Date.now(); let end = null; let later
    tryLink({ link: NEW, saved: OLD, answers: b.answers, ...more }).then(r => {
      end = { what: r.what, at: Date.now() - from, asked: [...b.asked], late: !!r.later }
      r.later?.then(what => { later = { what, at: Date.now() - from } })
    })
    await vi.advanceTimersByTimeAsync(60000)
    return { ...end, later }
  }
  it('no pairing, one that cannot be read, or a broken link: as ever, nothing is tried first', async () => {
    for (const more of [{ saved: null }, { saved: {} }, { link: { port: '1', token: 'zz' } }]) expect(await run({}, more)).toEqual({ what: 'take', at: 0, asked: [], late: false, later: undefined })
  })
  it('the same port and token: nothing', async () => {
    expect(await run({}, { link: { port: 50123, token: T1 } })).toMatchObject({ what: 'same', at: 0, asked: [] })
  })
  it('nothing answers there: the old one stays', async () => {
    expect(await run({ next: [5, false], old: [5, true] }, { touch: () => true })).toEqual({ what: 'stay', at: 5, asked: ['next'], late: false, later: undefined })
    expect(await run({}, { touch: () => true })).toMatchObject({ what: 'stay', at: FIRST_MS, late: false })
    expect(await run({ next: [5, false] })).toMatchObject({ what: 'stay', later: { what: null } })
  })
  it('both answer: asked', async () => {
    expect(await run({ next: [5, true] }, { touch: () => true })).toMatchObject({ what: 'ask', at: 5, asked: ['next'] })
    expect(await run({ next: [5, true], old: [40, true] })).toMatchObject({ what: 'ask', at: 40 })
  })
  it('the old one is gone: connected without a question, at once where that is known, else after a moment', async () => {
    expect(await run({ next: [5, true] }, { vain: true })).toMatchObject({ what: 'take', at: 5, asked: ['next'] })
    expect(await run({ next: [20, true], old: [5, false] })).toMatchObject({ what: 'take', at: 20 }) // the same port, its token is over
    expect(await run({ next: [5, true] })).toMatchObject({ what: 'take', at: 5 + GRACE_MS }) // its port is silent
  })
  it('another port of the same bridge is taken when the old one is gone', async () => {
    expect(await run({ next: [5, true] }, { link: { port: '50999', token: T1 }, vain: true })).toMatchObject({ what: 'take' })
  })
  it('one that has just started and is slow: the old one stays, and it is heard later', async () => {
    expect(await run({ next: [8000, true] }, { vain: true })).toMatchObject({ what: 'stay', at: FIRST_MS, later: { what: 'take', at: 8000 } })
    expect(await run({ next: [8000, true], old: [10, true] })).toMatchObject({ what: 'stay', later: { what: 'ask' } })
    let back = false; setTimeout(() => { back = true }, 5000)
    expect(await run({ next: [8000, true] }, { vain: true, touch: () => back })).toMatchObject({ later: { what: 'ask' } })
  })
  it('the words', () => {
    expect(linkQuestion(false).title).toBe('Connect this browser to another bridge on this computer?')
    expect(linkQuestion(true).title).toBe('Connect this browser to another bridge?')
    expect(LINK_TEXT.stays).toBe('No bridge answers at this link. This browser stays with the one it had.')
  })
})

describe('trying an address', () => {
  const made = []; const store = new Map()
  let bridge
  beforeEach(async () => {
    vi.useFakeTimers(); made.length = 0; store.clear(); store.set('mote:bridge', JSON.stringify(OLD))
    vi.stubGlobal('localStorage', { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: k => store.delete(k) })
    vi.stubGlobal('location', { protocol: 'https:', hostname: 'mote.watch' })
    vi.stubGlobal('EventSource', class { constructor (url) { made.push(this); this.url = url; this.readyState = 0 } close () { this.closed = true } })
    vi.resetModules(); bridge = await import('../js/bridge.js')
  })
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })
  it('saves nothing and leaves the bridge in use alone', async () => {
    const look = bridge.probe(); made[0].onopen(); expect(await look).toBe(true); expect(bridge.inTouch()).toBe(true)
    const tried = bridge.answers(NEW); expect(made[1].url).toBe(`http://127.0.0.1:50999/${T2}/events`)
    made[1].onopen(); expect(await tried).toBe(true)
    expect([made[0].closed, made[1].closed]).toEqual([undefined, true])
    expect(JSON.parse(store.get('mote:bridge'))).toEqual(OLD); expect(bridge.liveToken()).toBe(T1); expect(bridge.inTouch()).toBe(true)
  })
  it('an error, or silence, is no answer', async () => {
    const no = bridge.answers(NEW); made[0].onerror(); expect(await no).toBe(false)
    const silent = bridge.answers(NEW, 1000); await vi.advanceTimersByTimeAsync(1000); expect(await silent).toBe(false); expect(made[1].closed).toBe(true)
  })
  it('a phone on the network asks the computer its page came from', () => {
    vi.stubGlobal('location', { protocol: 'http:', hostname: '192.168.7.5' }); bridge.answers(NEW)
    expect(made[0].url).toBe(`http://192.168.7.5:50999/${T2}/events`)
  })
  it('in touch: only with the pairing that is saved, and while its stream is open', async () => {
    expect(bridge.inTouch()).toBe(false)
    const look = bridge.probe(); made[0].onopen(); await look
    store.set('mote:bridge', JSON.stringify(NEW)); expect(bridge.inTouch()).toBe(false)
    store.set('mote:bridge', JSON.stringify(OLD)); made[0].onerror(); expect(bridge.inTouch()).toBe(false)
  })
})
