import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// The page's own engine beside the bridge: which of the two gets a torrent that is asked for while the page starts.
const H = 'a'.repeat(40)
const made = []
class Client {
  constructor () { this.added = []; made.push(this) }
  on () {}
  createServer () {}
  async get () { return null }
  get torrents () { return this.added.filter(t => !t.destroyed) }
  destroy (cb) { this.destroyed = true; for (const t of this.added) t.destroy(); cb() }
  add (source) {
    const t = { source, infoHash: H, destroyed: false, once () {}, destroy () { this.destroyed = true } }
    this.added.push(t)
    return t
  }
}
vi.mock('../vendor/webtorrent.min.js', () => ({ default: Client }))
let answer // of the look under way
const bridge = { probe: vi.fn(() => new Promise(resolve => { answer = resolve })), add: vi.fn(async source => ({ through: 'bridge', source })), find: vi.fn(() => null) }
vi.mock('../js/bridge.js', async original => ({ ...await original(), ...bridge }))
vi.mock('../js/host.js', () => ({ HOST: null, HOST_TEXT: {} }))

const store = new Map(); const heard = {} // the window's events
let worker // resolves the service worker's registration
let engine
beforeEach(async () => {
  made.length = 0; store.clear(); vi.stubGlobal('addEventListener', (ev, fn) => { heard[ev] = fn }); for (const f of Object.values(bridge)) f.mockClear()
  vi.stubGlobal('localStorage', { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: k => store.delete(k) })
  const reg = new Promise(resolve => { worker = () => resolve({ scope: 'https://example.test/' }) })
  vi.stubGlobal('navigator', { serviceWorker: { register: () => reg, ready: reg, controller: {}, addEventListener () {} } })
  vi.stubGlobal('window', { isSecureContext: true, RTCPeerConnection: class {} })
  vi.resetModules()
  engine = await import('../js/engine.js')
})
afterEach(() => vi.unstubAllGlobals())
const turns = async () => { for (let i = 0; i < 20; i++) await Promise.resolve() }

describe('a torrent asked for while the page starts', () => {
  it('waits for the first look, and goes to the bridge that answers', async () => {
    worker()
    const look = engine.init()
    const t = engine.add('magnet:?xt=urn:btih:' + H); const found = engine.find(H)
    await turns()
    expect(made).toHaveLength(0)
    answer(true); await look
    expect((await t).through).toBe('bridge')
    await found
    expect(bridge.find).toHaveBeenCalledWith(H)
    expect(made).toHaveLength(0)
  })

  it('is begun in the page once no bridge answered', async () => {
    worker()
    const look = engine.init()
    const t = engine.add('magnet:?xt=urn:btih:' + H)
    answer(false); await look
    expect(await t).toBe(made[0].added[0])
    expect(await engine.find(H)).toBeNull()
    expect(bridge.add).not.toHaveBeenCalled()
  })

  it('goes to a bridge found while the page’s own client starts', async () => {
    const first = engine.init(); answer(false); await first
    const t = engine.add('magnet:?xt=urn:btih:' + H, { bg: true }); const found = engine.find(H)
    await turns()
    const look = engine.init(); answer(true); await look
    worker()
    expect((await t).through).toBe('bridge')
    expect(bridge.add).toHaveBeenCalledWith('magnet:?xt=urn:btih:' + H, { bg: true })
    await found
    expect(bridge.find).toHaveBeenCalled()
    expect(made.flatMap(c => c.added)).toHaveLength(0)
  })

  it('goes to a bridge found while the page adds it, and leaves nothing behind in the page', async () => {
    worker()
    const first = engine.init(); answer(false); await first
    await engine.getClient()
    const add = made[0].add.bind(made[0])
    let named
    made[0].add = source => { const t = add(source); t.infoHash = null; t.once = (ev, fn) => { if (ev === 'infoHash') named = fn }; return t }
    const t = engine.add('magnet:?xt=urn:btih:' + H)
    await vi.waitFor(() => expect(named).toBeTruthy())
    const look = engine.init(); answer(true); await look
    named()
    expect((await t).through).toBe('bridge')
    expect(made[0].added[0].destroyed).toBe(true)
  })
})

describe('a bridge that held torrents is away', () => {
  const MAGNET = 'magnet:?xt=urn:btih:' + H
  const hold = () => { store.set('mote:gate', '1') }
  it('nothing begins in the page, and nothing is made that could', async () => {
    hold(); worker()
    const look = engine.init(); const t = engine.add(MAGNET).catch(e => e); const found = engine.find(H).catch(e => e)
    answer(false); await look
    expect(await t).toMatchObject({ held: true, message: expect.stringMatching('The bridge is not answering') }); expect(await found).toMatchObject({ held: true })
    await expect(engine.getClient()).rejects.toMatchObject({ held: true }); await expect(engine.add(new Uint8Array(3))).rejects.toMatchObject({ held: true })
    expect(made).toHaveLength(0); expect([engine.mayGo('torrent'), engine.mayGo('plugin')]).toEqual([false, false])
  })
  it('the bridge itself is used as ever', async () => {
    hold(); const look = engine.init(); answer(true); await look
    expect((await engine.add(MAGNET)).through).toBe('bridge'); expect(engine.mayGo('plugin')).toBe(false)
  })
  it('a hold heard while the client starts makes none', async () => {
    const look = engine.init(); answer(false); await look
    const c = engine.getClient().catch(e => e); await turns(); hold(); worker()
    expect(await c).toMatchObject({ held: true }); expect(made).toHaveLength(0)
  })
  it('a hold heard after it started ends it, with what it had', async () => {
    worker(); const look = engine.init(); answer(false); await look
    const ended = []; engine.whenEnded(h => ended.push(h))
    const t = await engine.add(MAGNET)
    heard.storage({ key: 'mote:bridge' }); hold(); heard.storage({ key: 'mote:other' }); await turns(); expect(made[0].destroyed).toBeUndefined()
    heard.storage({ key: 'mote:gate' }); await turns()
    expect([made[0].destroyed, t.destroyed, ended]).toEqual([true, true, [[H]]])
    heard.pageshow({ persisted: true }); await turns(); expect(ended).toHaveLength(1)
    engine.dropGate(); expect(await engine.add(MAGNET)).toBe(made[1].added[0]) // by the owner's press
  })
  it('a page the browser had put aside looks when it comes back', async () => {
    worker(); const look = engine.init(); answer(false); await look; await engine.add(MAGNET); hold()
    heard.pageshow({ persisted: false }); await turns(); expect(made[0].destroyed).toBeUndefined()
    heard.pageshow({ persisted: true }); await turns(); expect(made[0].destroyed).toBe(true)
  })
  it('one heard while a torrent is being added leaves nothing behind', async () => {
    worker(); const look = engine.init(); answer(false); await look; await engine.getClient()
    const add = made[0].add.bind(made[0]); let named
    made[0].add = source => { const t = add(source); t.infoHash = null; t.once = (ev, fn) => { if (ev === 'infoHash') named = fn }; return t }
    const t = engine.add(MAGNET).catch(e => e); await vi.waitFor(() => expect(named).toBeTruthy())
    hold(); named(); expect(await t).toMatchObject({ held: true }); expect(made[0].added[0].destroyed).toBe(true)
  })
  it('without one the page plays as before', async () => {
    worker(); const look = engine.init(); answer(false); await look
    expect([engine.mayGo('torrent'), engine.mayGo('plugin')]).toEqual([true, true]); expect(await engine.add(MAGNET)).toBe(made[0].added[0])
  })
})
