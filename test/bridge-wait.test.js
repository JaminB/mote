import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { whenFree, mayLook, underWay, holdsStream, bounded, waitWords, soon, createLooker, handOvers, IDLE_SAVE_MS, lookGap, lookWords, toldLately, TOUCH_MS, READ_MS, WRITE_MS, BOOT_MS, FIRST_MS, LOOK_MS, LOOK_TEXT } from '../js/bridge-wait.js'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.resetModules() })
const hang = signal => new Promise((resolve, reject) => { signal.addEventListener('abort', () => reject(signal.reason)) })

describe('which page holds an events stream', () => {
  it('one in sight, or one that plays or is controlled by a phone; never one put aside', () => {
    expect(holdsStream()).toBe(true)
    expect(holdsStream({ hidden: true })).toBe(false)
    expect(holdsStream({ hidden: true, busy: true })).toBe(true)
    expect(holdsStream({ away: true, busy: true })).toBe(false)
  })
})

describe('nothing waits for ever', () => {
  it('gives a request up in words, and says of a change that it may be done', async () => {
    const read = bounded(hang, READ_MS).catch(e => e)
    const write = bounded(hang, WRITE_MS, { write: true }).catch(e => e)
    await vi.advanceTimersByTimeAsync(WRITE_MS)
    expect(await read).toMatchObject({ message: waitWords(false), late: true })
    expect((await write).message).toContain('may have done it')
  })
  it('passes on an answer, an error and the caller\'s own end', async () => {
    expect(await bounded(async () => 7, 10)).toBe(7)
    await expect(bounded(async () => { throw new Error('no') }, 10)).rejects.toThrow('no')
    const c = new AbortController(); const p = bounded(hang, 1e6, { outer: c.signal }).catch(e => e)
    c.abort(new Error('mine')); expect((await p).message).toBe('mine')
    expect((await bounded(async s => s.aborted, 10, { outer: c.signal }))).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })
  it('the first view waits for the bridge a moment only', async () => {
    let drawn = 0
    soon(new Promise(() => {})).then(() => { drawn++ }); soon(Promise.reject(new Error('x'))).then(() => { drawn++ })
    await vi.advanceTimersByTimeAsync(0); expect(drawn).toBe(1)
    await vi.advanceTimersByTimeAsync(BOOT_MS); expect(drawn).toBe(2)
  })
})

describe('a file handed to the browser\'s download manager', () => {
  const H = 'a'.repeat(40); const have = {}; const of = x => have[x]
  it('counts until the bridge has all of it', () => {
    const h = handOvers(); expect(h.waits(of, true, 0)).toBe(false)
    h.add(H, 1, 100, 0); h.add(H, 0, 50, 0); expect(h.waits(of, true, 1)).toBe(true)
    have[H] = [50, 99]; expect(h.waits(of, true, 2)).toBe(true); have[H] = [50, 100]
    expect(h.waits(of, false, 3)).toBe(true) // --no-cache: gone without a page, so the rest of the save still counts
    expect(h.waits(of, true, 4)).toBe(false); expect(h.waits(of, true, 5)).toBe(false)
  })
  it('one that gets nothing new for 10 minutes counts no more; one that crawls does', () => {
    const h = handOvers(); have[H] = [0]; h.add(H, 0, 100, 0)
    for (let t = 1; t < 30; t++) { have[H] = [t]; expect(h.waits(of, true, t * (IDLE_SAVE_MS - 1))).toBe(true) }
    const last = 29 * (IDLE_SAVE_MS - 1)
    expect(h.waits(of, true, last + IDLE_SAVE_MS - 1)).toBe(true); expect(h.waits(of, true, last + IDLE_SAVE_MS)).toBe(false)
    h.add('b', 0, 1, 0); expect(h.waits(() => null, false, IDLE_SAVE_MS)).toBe(false) // the bridge never said anything of it
  })
})

describe('looking for a paired bridge', () => {
  const rig = (paired = true) => {
    const at = { there: Infinity, blocked: false, paired, found: false, looks: [] }; const t0 = Date.now(); const now = () => Date.now() - t0
    const L = createLooker({
      paired: () => at.paired,
      connected: () => at.found,
      blocked: () => at.blocked,
      look: async () => { at.looks.push(now()); if (now() >= at.there) at.found = true; return at.found },
      changed: () => {}
    })
    return { at, L }
  }
  it('never for a page that is not paired, or has its bridge', async () => {
    const { at, L } = rig(false); await L.start(); expect(at.looks).toEqual([]); expect(L.on).toBe(false)
    const b = rig(); b.at.found = true; await b.L.start(); expect(b.at.looks).toEqual([])
  })
  it('soon at first, then every 15 s without an end, until it is there', async () => {
    const { at, L } = rig(); at.there = 300000; L.start(); L.start()
    await vi.advanceTimersByTimeAsync(400000)
    expect(at.looks.slice(0, 8)).toEqual([0, 1000, 3000, 7000, 15000, 30000, 45000, 60000]); expect(at.looks.at(-1)).toBe(300000)
    expect(at.found).toBe(true); expect(L.on).toBe(false); expect(vi.getTimerCount()).toBe(0); expect(lookGap(99)).toBe(15000)
  })
  it('not while something plays, and at once when that is over or the tab is shown', async () => {
    const { at, L } = rig(); at.blocked = true; at.there = 0; L.start()
    await vi.advanceTimersByTimeAsync(100000); expect(at.looks).toEqual([]); expect(L.on).toBe(true)
    at.blocked = false; await vi.advanceTimersByTimeAsync(1001); expect(at.found).toBe(true)
    const b = rig(); b.L.start(); await vi.advanceTimersByTimeAsync(61000); const n = b.at.looks.length
    b.at.there = 0; b.L.wake(); await vi.advanceTimersByTimeAsync(0); expect(b.at.looks).toHaveLength(n + 1); expect(b.at.found).toBe(true)
  })
  it('stops when the pairing is forgotten', async () => {
    const { at, L } = rig(); L.start(); await vi.advanceTimersByTimeAsync(2000); at.paired = false
    await vi.advanceTimersByTimeAsync(60000); expect(at.looks).toHaveLength(2); expect(L.on).toBe(false)
  })
  it('the words', () => {
    expect(lookWords()).toBe(LOOK_TEXT.line); expect(lookWords({ waited: 19999 })).toBe(LOOK_TEXT.line); expect(lookWords({ waited: 20000 })).toBe(LOOK_TEXT.line + LOOK_TEXT.tabs); expect(lookWords({ waited: 60000 })).toBe(LOOK_TEXT.silent + LOOK_TEXT.tabs); expect(lookWords({ held: true })).toBe(LOOK_TEXT.held)
    expect(Object.values(LOOK_TEXT).join()).not.toMatch(/no bridge/i)
  })
})

describe('the bridge\'s connections', () => {
  const open = async (first = true) => {
    const made = []; const doc = { hidden: false }; const asked = []
    vi.stubGlobal('localStorage', { getItem: k => k === 'mote:bridge' ? JSON.stringify({ port: '1', token: 'a'.repeat(32) }) : null, setItem () {} })
    vi.stubGlobal('location', { protocol: 'https:', hostname: 'example.org' })
    vi.stubGlobal('document', doc)
    vi.stubGlobal('EventSource', class { constructor () { made.push(this); this.readyState = 0 } close () { this.closed = true } })
    vi.stubGlobal('fetch', (url, init) => { asked.push(url); return hang(init.signal) })
    const bridge = await import('../js/bridge.js')
    if (!first) return { bridge, made }
    const up = bridge.probe(); made[0].onopen(); await up
    const streams = () => made.filter(e => !e.closed).length
    return { bridge, made, doc, streams, asked }
  }
  it('a hidden page lets go of its stream, is not cut off, and has it again in sight', async () => {
    const { bridge, made, doc, streams } = await open()
    const lost = vi.fn(); bridge.onAsk(lost)
    doc.hidden = true; bridge.settle()
    expect(streams()).toBe(0); expect(bridge.alive()).toBe(true); expect(lost).not.toHaveBeenCalled()
    bridge.settle(); expect(made).toHaveLength(1)
    doc.hidden = false; bridge.settle(); bridge.settle()
    expect(streams()).toBe(1); expect(made).toHaveLength(2)
    made[1].onopen(); made[1].onmessage({ data: '{"_ask":2}' })
    expect(lost).toHaveBeenLastCalledWith(2)
  })
  it('a page opened out of sight reads one message; one that plays there keeps the stream', async () => {
    const { bridge, made, doc, streams } = await open()
    const heard = vi.fn(); bridge.onLibrary(heard)
    doc.hidden = true; let plays = true; bridge.busyWhen(() => plays)
    made[0].onmessage({ data: '{"_lib":4}' }); expect(streams()).toBe(1)
    plays = false; made[0].onmessage({ data: '{"_lib":5}' })
    expect(heard).toHaveBeenLastCalledWith(5); expect(streams()).toBe(0)
  })
  it('a page put aside holds nothing, and its long reads end without a word', async () => {
    const { bridge, streams, asked } = await open()
    bridge.busyWhen(() => true)
    const t = await bridge.add('magnet:?xt=urn:btih:' + '1'.repeat(40)); const said = vi.fn(); t.on('error', said)
    t.fill({ name: 'x', length: 9, announce: [], files: [{ path: 'x/a.mkv', length: 9 }] })
    const read = t.files[0].stream().getReader().read().then(said, said)
    await vi.advanceTimersByTimeAsync(0); expect(asked).toHaveLength(2)
    expect(bridge.putAway()).toBe(2)
    await vi.advanceTimersByTimeAsync(1000)
    expect(streams()).toBe(0); expect(said).not.toHaveBeenCalled(); expect(read).toBeInstanceOf(Promise)
    expect(bridge.putAway()).toBe(0)
    bridge.comeBack(); expect(streams()).toBe(1)
  })
  it('a look waits for a slow first answer, and takes over only if it may then', async () => {
    const { bridge, made } = await open(false)
    const first = bridge.probe(); await vi.advanceTimersByTimeAsync(FIRST_MS); expect(await first).toBe(false)
    let may = false; const second = bridge.probe(LOOK_MS, () => may)
    await vi.advanceTimersByTimeAsync(20000); expect(made[1].closed).toBeUndefined()
    made[1].onopen(); expect(await second).toBe(false); expect(made[1].closed).toBe(true); expect(bridge.alive()).toBe(false)
    may = true; const third = bridge.probe(LOOK_MS, () => may); await vi.advanceTimersByTimeAsync(20000); made[2].onopen()
    expect(await third).toBe(true); expect(bridge.alive()).toBe(true)
  })
  it('a look that was asked for takes the place of the one under way', async () => {
    const { bridge, made } = await open(false)
    const slow = bridge.probe(LOOK_MS); const now = bridge.probe()
    expect(await slow).toBe(false); expect(made[0].closed).toBe(true)
    made[1].onopen(); made[0].onopen(); expect(await now).toBe(true); expect(made[1].closed).toBeUndefined()
  })
  it('out of sight it says that it is there, once for all tabs, and holds nothing', async () => {
    const { bridge, made, doc } = await open()
    const B = 'http://127.0.0.1:1/' + 'a'.repeat(32)
    const chans = []; vi.stubGlobal('BroadcastChannel', class { constructor () { chans.push(this) } postMessage (m) { this.last = m; this.sent = (this.sent || 0) + 1 } close () { this.closed = true } })
    const sent = []; const body = { cancel: vi.fn(async () => {}) }
    vi.stubGlobal('fetch', async (url, init) => { sent.push([url, init.signal]); return { ok: true, body } })
    expect(await bridge.touch()).toBe(false) // in sight: the stream says it
    doc.hidden = true; bridge.settle(); expect(chans).toHaveLength(1) // it hears the others from then on
    expect(await bridge.touch()).toBe(true)
    expect(sent[0][0]).toMatch(/\/downloads$/); expect(sent[0][1]).toBeInstanceOf(AbortSignal); expect(body.cancel).toHaveBeenCalled(); expect(chans[0].sent).toBe(1)
    chans[0].onmessage({ data: { base: B, ok: true } }); expect(await bridge.touch()).toBe(false)
    chans[0].onmessage({ data: { base: B, ok: false } }); expect(await bridge.touch()).toBe(true) // that one failed
    chans[0].onmessage({ data: { base: 'http://127.0.0.1:1/old', ok: true } }); expect(await bridge.touch()).toBe(true) // an old pairing
    vi.stubGlobal('fetch', async () => ({ ok: false, body })); expect(await bridge.touch()).toBe(false); expect(chans[0].last).toEqual({ base: B, ok: false })
    vi.stubGlobal('fetch', async (url, init) => { sent.push([url, init.signal]); return { ok: true, body } })
    chans[0].onmessage({ data: { base: B, ok: true } }); await vi.advanceTimersByTimeAsync(19000); expect(await bridge.touch()).toBe(false)
    await vi.advanceTimersByTimeAsync(2000); expect(await bridge.touch()).toBe(true)
    vi.stubGlobal('fetch', async () => { throw new Error('x') }); expect(await bridge.touch()).toBe(false)
    bridge.putAway(); expect(await bridge.touch()).toBe(false); expect(chans[0].closed).toBe(true)
    bridge.comeBack(); doc.hidden = false; bridge.settle(); expect(await bridge.touch()).toBe(false); expect(made).toHaveLength(2)
  })
  it('the bridge never waits 90 s for a word, also with timers that run once a minute', () => {
    expect(TOUCH_MS).toBeLessThanOrEqual(30000)
    expect(toldLately(0, 5)).toBe(false); expect(toldLately(1000, 20999)).toBe(true); expect(toldLately(1000, 21000)).toBe(false) // 20 + 60 < 90
  })
  it('a large answer may take as long as it keeps coming; silence ends it', async () => {
    const { bridge } = await open()
    let part; const slow = init => new Response(new ReadableStream({ start (c) { part = c; init.signal.addEventListener('abort', () => c.error(new Error('gone'))) } }))
    vi.stubGlobal('fetch', async (url, init) => slow(init))
    for (const [get, want] of [[() => bridge.library.pull(), { a: 12345 }], [() => bridge.remotes.listing('a1'), { a: 12345 }], [() => bridge.plugins.get('x'), new TextEncoder().encode('{"a":12345}')]]) {
      const p = get(); await vi.advanceTimersByTimeAsync(0)
      for (const x of ['{"a"', ':123', '45}']) { await vi.advanceTimersByTimeAsync(READ_MS - 1000); part.enqueue(new TextEncoder().encode(x)); await vi.advanceTimersByTimeAsync(0) }
      part.close(); expect(await p).toEqual(want)
      const q = get().catch(e => e.message); await vi.advanceTimersByTimeAsync(5000); part.enqueue(new Uint8Array([123])); await vi.advanceTimersByTimeAsync(0)
      await vi.advanceTimersByTimeAsync(READ_MS + 1); expect(await q).toBe(waitWords(false))
    }
  })
  it('a page put aside keeps the stream while the browser saves a file from the bridge', async () => {
    const { bridge, streams } = await open()
    expect(bridge.putAway(true)).toBe(0); expect(streams()).toBe(1); bridge.comeBack(); expect(streams()).toBe(1)
    bridge.putAway(); expect(streams()).toBe(0)
  })
  it('looks while nothing is under way, and under a dialog only when that waits for the bridge', () => {
    expect(mayLook({})).toBe(true); expect(mayLook({ dialog: true })).toBe(false); expect(mayLook({ dialog: true, waits: true })).toBe(true)
    expect(mayLook({ busy: true, dialog: true, waits: true })).toBe(false); expect(mayLook({ typing: true })).toBe(false)
  })
  it('the view is drawn again only when nothing was begun meanwhile', async () => {
    let free = false; let same = true; const got = []
    whenFree(() => free, () => same).then(x => got.push(x))
    await vi.advanceTimersByTimeAsync(6000); expect(got).toEqual([])
    free = true; await vi.advanceTimersByTimeAsync(500); expect(got).toEqual([true])
    free = false; whenFree(() => free, () => same).then(x => got.push(x)); same = false; free = true
    await vi.advanceTimersByTimeAsync(500); expect(got).toEqual([true, false])
  })
  it('a read without an answer ends', async () => {
    const { bridge } = await open()
    const p = Promise.all([bridge.remotes.list(), bridge.info()].map(x => x.catch(e => e.message)))
    await vi.advanceTimersByTimeAsync(READ_MS)
    expect(await p).toEqual([waitWords(false), waitWords(false)])
  })
})

describe('underWay: what a switch to the bridge would break', () => {
  const live = new Map([['read', { ready: true }], ['waits', { ready: false }]])
  it('is a player whose torrent has given its file list', () => {
    expect(underWay([null, { hash: 'read' }], live)).toBe(true)
  })
  it('is not one that still waits for it, or has no torrent yet: it may wait for ever without the bridge', () => {
    expect(underWay([{ hash: 'waits' }, { hash: 'none' }, null, undefined], live)).toBe(false)
    expect(underWay([], live)).toBe(false)
  })
})
