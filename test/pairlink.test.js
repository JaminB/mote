import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { isPairing, samePairing, linkKeeper, linkQuestion, LINK_TEXT } from '../js/pairlink.js'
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

// A small world: when each bridge listens, a browser with its storage, and the page round the keeper. t in ms from the start.
function world ({ saved = OLD, up = {}, slow = {}, connected = false, proof = null, stored = null } = {}) {
  const w = { saved, tab: stored, said: [], asked: 0, takes: [], live: connected ? saved : null, free: true, dialog: false, hidden: false, streams: 0, asks: null }
  const start = Date.now(); const now = () => Date.now() - start
  const key = p => p.token === T1 && String(p.port) === OLD.port ? 'old' : 'next'
  // up[key]: [from, to] it listens; anything else is refused at once, unless slow[key] says 'silent' or how long an answer takes
  w.answer = p => { const [from, to = Infinity] = up[key(p)] || [Infinity]; return now() >= from && now() < to }
  const answers = (p, ms, signal) => new Promise(resolve => {
    if (signal?.aborted) return resolve(false)
    w.streams++
    let t = null; const over = yes => { clearTimeout(t); signal?.removeEventListener('abort', stop); w.streams--; resolve(yes) }; const stop = () => over(false)
    signal?.addEventListener('abort', stop)
    const s = slow[key(p)]
    t = s === 'silent' ? setTimeout(over, ms, false) : setTimeout(() => over(w.answer(p)), Math.min(s ?? 5, ms))
  })
  const io = {
    answers,
    saved: () => w.saved,
    touch: () => !!w.live && samePairing(w.live, w.saved) && w.answer(w.live),
    doubt: async link => proof !== null && proof !== link.token,
    kept: () => w.tab,
    keep: x => { w.tab = x },
    blocked: () => w.hidden || !w.free || w.dialog,
    free: () => w.free && !w.dialog,
    ask: (link, gone, signal) => { w.asked++; w.gone = gone; w.dialog = true; return new Promise(resolve => { w.asks = yes => { w.dialog = false; w.asks = null; resolve(yes) }; signal.addEventListener('abort', () => w.asks?.(false)) }) },
    take: async (link, was) => { const ok = w.answer(link); w.takes.push({ was, ok }); if (ok) { w.saved = link; w.live = link } return ok },
    save: link => { w.saved = link; w.saves = (w.saves || 0) + 1 },
    say: what => { w.said.push(what) }
  }
  w.now = now; w.keeper = linkKeeper(io)
  return w
}
const pass = ms => vi.advanceTimersByTimeAsync(ms)

describe('what a link does', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })
  it('no pairing, or one that cannot be read: as ever, saved and looked for; the same one: nothing', async () => {
    for (const saved of [null, {}]) { const w = world({ saved }); await w.keeper.open(NEW); expect([w.saves, w.tab, w.takes, w.now()]).toEqual([1, null, [], 0]) }
    const w = world({ connected: true }); await w.keeper.open({ port: 50123, token: T1 }); expect([w.saves, w.said, w.tab]).toEqual([1, [], null])
  })
  it('only the link’s bridge answers: never saved without a question, which says that the old one is silent', async () => {
    for (const slow of [{}, { old: 'silent' }]) {
      const w = world({ up: { next: [0] }, slow }); w.keeper.open(NEW); await pass(FIRST_MS + 100); expect([w.asked, w.gone, w.takes, w.saved, w.tab]).toEqual([1, true, [], OLD, NEW])
      w.asks(true); await pass(20); expect([w.takes, w.saved, w.tab]).toEqual([[{ was: OLD, ok: true }], NEW, null])
    }
  })
  it('only the old one is there: it stays, the link goes', async () => {
    const w = world({ up: { old: [0] }, connected: true }); w.keeper.open(NEW); await pass(60000)
    expect([w.said, w.tab, w.takes, w.saved]).toEqual([['stays'], null, [], OLD])
  })
  it('both are there: asked once; stay takes the link away, connect takes the new one', async () => {
    let w = world({ up: { old: [0], next: [0] }, connected: true }); w.keeper.open(NEW); await pass(20); expect([w.asked, w.gone, w.saved]).toEqual([1, false, OLD])
    w.asks(false); await pass(60000); expect([w.asked, w.tab, w.saved]).toEqual([1, null, OLD])
    w = world({ up: { old: [0], next: [0] }, connected: true }); w.keeper.open(NEW); await pass(20); w.asks(true); await pass(20)
    expect([w.saved, w.tab]).toEqual([NEW, null])
  })
  it('the old one answers after 400 ms, the new one after 5: asked', async () => {
    const w = world({ up: { old: [0], next: [0] }, slow: { old: 400 } }); w.keeper.open(NEW); await pass(5000); expect([w.asked, w.gone, w.takes]).toEqual([1, false, []])
  })
  it('its bridge listens a second later', async () => {
    const w = world({ up: { next: [1000] } }); w.keeper.open(NEW); await pass(900); expect([w.said, w.tab]).toEqual([['both'], NEW])
    await pass(3000); expect([w.asked, w.takes]).toEqual([1, []]); w.asks(true); await pass(20); expect([w.saved, w.tab]).toEqual([NEW, null])
  })
  it('more than 30 s later, and more than an hour', async () => {
    for (const at of [45000, 3600000]) { const w = world({ up: { next: [at] } }); w.keeper.open(NEW); await pass(at - 10); expect(w.tab).toEqual(NEW); await pass(40000); expect([w.asked, w.saved]).toEqual([1, OLD]) }
  })
  it('it answers while a dialog is open, something plays or the tab is out of sight: asked once that is over', async () => {
    for (const [k, on, off] of [['dialog', true, false], ['free', false, true], ['hidden', true, false]]) {
      const w = world({ up: { next: [2000] } }); w.keeper.open(NEW); await pass(100); w[k] = on; await pass(120000)
      expect([k, w.asked, w.tab]).toEqual([k, 0, NEW]); w[k] = off; await pass(2000); expect([k, w.asked]).toEqual([k, 1])
    }
    const w = world({ up: { next: [0] } }); w.free = false; w.keeper.open(NEW); await pass(100); expect([w.said, w.tab]).toEqual([['held'], NEW])
  })
  it('the old one came back meanwhile: the question knows', async () => {
    const w = world({ up: { next: [0], old: [5000] } }); w.free = false; w.keeper.open(NEW); await pass(10000); w.free = true; await pass(2000); expect([w.asked, w.gone]).toEqual([1, false])
  })
  it('the old one back after 2 s, another at 4 s: never taken without a question', async () => {
    const w = world({ up: { old: [2000], next: [4000] } }); w.keeper.open(NEW); await pass(60000); expect([w.takes, w.saved, w.said, w.tab]).toEqual([[], OLD, ['both', 'stays'], null])
  })
  it('a reload meanwhile: the tab still has the link', async () => {
    const w = world({ stored: NEW, up: { next: [3000] } }); w.keeper.resume(); expect(w.keeper.waits()).toBe(true); await pass(10000); expect([w.asked, w.tab]).toEqual([1, NEW])
    const none = world({ stored: { port: 'x' }, up: { next: [0] } }); none.keeper.resume(); expect(none.keeper.waits()).toBe(false)
  })
  it('another tab pairs meanwhile: looked at anew with that one', async () => {
    const third = { port: '50777', token: 'c'.repeat(32) }
    const w = world({ up: { next: [0] }, slow: { next: 300 } }); w.keeper.open(NEW); await pass(100); w.saved = third; w.live = third; await pass(5000)
    expect([w.asked, w.takes]).toEqual([1, []]) // the third answers as well (this world's 'next')
    const same = world({ up: { next: [0] }, slow: { next: 300 } }); same.keeper.open(NEW); await pass(100); same.saved = NEW; await pass(5000); expect([same.saves, same.asked, same.takes]).toEqual([1, 0, []])
  })
  it('its bridge ends while the question is open: the old one stays', async () => {
    const w = world({ up: { old: [0], next: [0, 3000] }, connected: true }); w.keeper.open(NEW); await pass(5000); w.asks(true); await pass(100)
    expect([w.saved, w.said, w.tab]).toEqual([OLD, ['stays'], null]); expect(w.takes[0].ok).toBe(false)
  })
  it('another dialog takes the question’s place: asked again later', async () => {
    const w = world({ up: { old: [0], next: [0] }, connected: true }); w.keeper.open(NEW); await pass(20); w.asks(null); w.dialog = true; await pass(30000); expect([w.asked, w.tab]).toEqual([1, NEW])
    w.dialog = false; await pass(2000); expect(w.asked).toBe(2)
  })
  it('its token at another port is the same bridge, moved', async () => {
    const moved = { port: '50999', token: T1 }; const w = world({ up: { next: [0] } }); w.keeper.open(moved); await pass(20); expect([w.asked, w.takes, w.saved]).toEqual([0, [{ was: OLD, ok: true }], moved])
    const both = world({ up: { old: [0], next: [0] }, connected: true, proof: T2 }); both.keeper.open(moved); await pass(20); expect([both.asked, both.saved]).toEqual([0, moved])
  })
  it('after a new pairing made here: a link that does not fit its proof asks, also without a pairing; the real one does not', async () => {
    let w = world({ saved: null, proof: T1, up: { next: [0] } }); w.keeper.open(NEW); await pass(20); expect([w.asked, w.gone, w.saves]).toEqual([1, false, undefined])
    w = world({ saved: null, proof: T2, up: { next: [0] } }); w.keeper.open(NEW); await pass(20); expect([w.asked, w.saves]).toEqual([0, 1])
    w = world({ saved: null, proof: T1 }); w.keeper.open(NEW); await pass(20); expect([w.said, w.tab]).toEqual([['waits'], NEW])
  })
  it('a newer link takes the older one’s place, ends its stream and closes its question', async () => {
    const newer = { port: '50888', token: 'd'.repeat(32) }
    const w = world({ slow: { next: 'silent' } }); w.keeper.open(NEW); await pass(100); expect(w.streams).toBe(1); w.keeper.open(newer); await pass(1); expect([w.streams, w.tab]).toEqual([1, newer])
    const q = world({ up: { old: [0], next: [0] }, connected: true }); q.keeper.open(NEW); await pass(20); q.keeper.open(newer); await pass(20); expect([q.asked, q.tab]).toEqual([2, newer])
    q.asks(true); await pass(20); expect(q.saved).toEqual(newer)
  })
  it('the opening is over before the question is answered, so the page can start', async () => {
    const w = world({ up: { old: [0], next: [0] }, connected: true }); let done = false; w.keeper.open(NEW).then(() => { done = true }); await pass(20); expect([w.asked, done]).toEqual([1, true])
  })
  it('the words', () => {
    expect(linkQuestion(false, false).title).toBe('Connect this browser to another bridge on this computer?')
    expect(linkQuestion(false, true).title).toBe('Connect this browser to another bridge?')
    expect(linkQuestion(true, false).body).toBe('The bridge this browser had does not answer. ' + linkQuestion(false, false).body)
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
    const ctl = new AbortController(); const ended = bridge.answers(NEW, 1000, ctl.signal); ctl.abort(); expect(await ended).toBe(false); expect(made[2].closed).toBe(true)
    expect(await bridge.answers(NEW, 1000, ctl.signal)).toBe(false); expect(made).toHaveLength(3)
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
