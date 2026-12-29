import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { GATE_TEXT, gateOf, gateModel, markOf, adviceOf, whyWords, holdQuestion, offerWords, holdSeen, heldNote, gateMemory, GATE_KEY, mayGoDirect, proxyHostOk, askBody } from '../js/gate.js'

const WHYS = ['stopped', 'unreadable', 'starting', 'vpn-gone', 'vpn-aside', 'retie', 'unsupported', 'proxy-down', 'proxy-refused', 'proxy-tampered']
const ALL = { stop: true, vpn: true, proxy: true, ask: false, why: null }
const VPN = { kind: 'vpn', name: 'Tunnel One', there: true, tie: 'device', v6: true }
const PROXY = { host: 'proxy.example.org', port: 1080, auth: true, by: 'owner', state: 'ok', check: 'pass', checkedAgo: 312 }
const raw = (more = {}) => ({ v: 1, can: ALL, editable: true, way: 'direct', why: null, n: 1, stop: false, hold: null, proxy: null, names: 'system', vpn: 'unknown', hint: false, offer: [{ id: 'a1', name: 'Tunnel One', kind: 'tunnel' }], ...more })
const gate = more => gateOf({ version: '0.11.0', gate: raw(more) })
const closed = (why, more) => gate({ way: 'closed', why, ...(why === 'stopped' ? { stop: true } : why.startsWith('proxy') ? { proxy: PROXY } : { hold: VPN }), ...more })
const texts = x => typeof x === 'string' ? [x] : x && typeof x === 'object' ? Object.values(x).flatMap(texts) : []
const row = (g, k) => gateModel(g)?.rows.find(r => r.k === k)
const ids = acts => acts.map(a => a.id)
const states = [gate(), gate({ vpn: 'likely' }), gate({ hint: true }), gate({ way: 'vpn', hold: VPN }), gate({ way: 'vpn', hold: { ...VPN, v6: false } }), gate({ way: 'proxy', proxy: PROXY }),
  gate({ way: 'proxy', proxy: { ...PROXY, check: 'unknown' } }), gate({ way: 'proxy', proxy: { ...PROXY, check: 'never', checkedAgo: null } }), ...WHYS.map(w => closed(w)), closed('of-a-newer-bridge'), gate({ can: { why: 'android' } })]

describe('what the bridge says of its gate', () => {
  it('no gate, no controls: a bridge from before it, and no bridge', () => {
    for (const info of [null, undefined, {}, { version: '0.10.2', settings: {} }]) {
      const g = gateOf(info)
      expect(g).toBeNull(); expect(gateModel(g)).toBeNull(); expect(markOf(g)).toBeNull(); expect(adviceOf(g)).toBeNull(); expect(whyWords(g)).toBe('')
    }
  })
  it('anything that is not exactly one is none', () => {
    for (const bad of [null, 1, 'direct', [], {}, raw({ v: 2 }), raw({ v: '1' }), raw({ way: 'open' }), raw({ way: undefined }), raw({ can: null }), raw({ can: ['stop'] })]) expect(gateOf({ gate: bad })).toBeNull()
  })
  it('takes nothing of a hostile one further', () => {
    const g = gate({ can: { stop: 1, vpn: 'yes', proxy: {} }, editable: 'true', stop: 1, hint: 1, hold: { kind: 'vpn', name: 'A\u202egnp\n<img src=x>' + 'x'.repeat(500) }, proxy: { host: 'x', port: 70000 }, offer: [{ id: '../x', name: 'a' }, { id: 'a1' }, null, { id: 'a2', name: 'Two', token: 'secret' }] })
    expect(g).toMatchObject({ can: { stop: false, vpn: false, proxy: false }, editable: false, stop: false, hint: false, proxy: null, offer: [{ id: 'a2', name: 'Two', kind: '', usable: true }] })
    expect(gate().offer).toEqual([{ id: 'a1', name: 'Tunnel One', kind: 'tunnel', usable: true }])
    expect(g.hold.name).toHaveLength(80); expect(g.hold.name).not.toMatch(/[\u202e\n]/)
    expect(gate({ offer: 'all', hold: { kind: 'other' }, proxy: [] })).toMatchObject({ offer: [], hold: null, proxy: null })
    expect(gate({ offer: Array.from({ length: 99 }, (_, i) => ({ id: 'a' + i, name: 'n' })) }).offer).toHaveLength(16)
    expect(gate({ proxy: { ...PROXY, user: 'u', pass: 'p', by: 'somebody', check: 'fine', checkedAgo: -1 } }).proxy).toEqual({ host: PROXY.host, port: 1080, auth: true, by: null, check: 'never', checkedAgo: null })
    expect(gate({ proxy: { ...PROXY, by: 'plugin:org.example.one' } }).proxy.by).toBe('plugin:org.example.one')
    for (const by of ['plugin:', 'plugin:<b>', 'plugin:../x', 1]) expect(gate({ proxy: { ...PROXY, by } }).proxy.by).toBeNull()
  })
})

describe('what the browser itself may do', () => {
  it('no answer, or one that is not whole, says nothing', () => {
    for (const x of [undefined, null, {}, 'direct', [], 0, { way: 'direct' }, { way: 'new', n: 1 }, { way: 'direct', why: 'stopped', n: 1 }, { way: 'direct', why: null, n: 1, stop: 1 }, { way: 'direct', why: null, n: -1 }, { way: 'direct', n: 1 }, { v: 1, way: 'direct', why: null, n: 1 }, raw({ stop: undefined }), raw({ v: 2 }), raw({ way: undefined })]) expect(holdSeen(x), JSON.stringify(x)).toBe('keep')
  })
  it('only one plain answer says that nothing is held', () => {
    expect(holdSeen({ way: 'direct', why: null, n: 3 })).toBe('clear'); expect(holdSeen(raw())).toBe('clear')
    for (const x of [{ way: 'vpn', n: 1 }, { way: 'proxy', n: 1 }, ...[...WHYS, 'new'].map(why => ({ way: 'closed', why, n: 1 })), raw({ stop: true }), raw({ hold: VPN }), raw({ proxy: PROXY }),
      { v: 1, way: 'closed', why: 'stopped', stop: true }, { v: 2, way: 'vpn', n: 1 }, { v: 2, way: 'new', stop: true }, { v: 2, way: 'new', hold: {} }]) expect(holdSeen(x), JSON.stringify(x)).toBe('set')
  })
  it('it is remembered until a whole answer or the owner lifts it', () => {
    const kept = new Map(); let full = false; let writes = 0
    const storage = { getItem: k => kept.get(k) ?? null, setItem: (k, v) => { writes++; if (full) throw new Error('full'); kept.set(k, v) }, removeItem: k => { writes++; kept.delete(k) } }
    const m = gateMemory(storage)
    for (const nothing of [undefined, null, raw(), { way: 'direct', why: null, n: 1 }]) expect(m.hear(nothing)).toBe(false)
    expect([m.on(), writes]).toEqual([false, 0]) // a bridge without a hold leaves no trace
    expect(m.hear({ way: 'closed', why: 'starting', n: 2 })).toBe(true); expect(m.on()).toBe(true); expect([...kept.keys()]).toEqual([GATE_KEY])
    for (const nothing of [undefined, null, {}, 'cut', raw({ v: 2 }), { way: 'vpn', why: null, n: 3 }]) { expect(m.hear(nothing)).toBe(false); expect(m.on()).toBe(true) }
    expect(writes).toBe(1); expect(gateMemory(storage).on()).toBe(true) // another tab, or the next visit
    expect(m.hear({ way: 'direct', why: null, n: 4 })).toBe(true); expect(m.on()).toBe(false); expect(kept.size).toBe(0)
    m.keep(); m.drop(); expect(m.on()).toBe(false)
    m.keep(); const { getItem, removeItem } = storage; storage.removeItem = () => { throw new Error('no') }; expect(() => m.drop()).toThrow(); expect(m.on()).toBe(true); storage.removeItem = removeItem; m.drop()
    storage.getItem = () => { throw new Error('no') }; expect(m.on()).toBe(false); expect(m.hear({ way: 'vpn', why: null, n: 5 })).toBe(true); storage.getItem = getItem; expect(m.on()).toBe(true); m.drop()
    full = true; storage.removeItem = () => { throw new Error('no') }; m.keep(); expect(() => m.drop()).toThrow(); expect(m.on()).toBe(true); storage.removeItem = removeItem; m.drop()
    expect(m.hear(raw({ stop: true }))).toBe(true); expect(m.on()).toBe(true); m.drop(); expect(m.on()).toBe(false)
  })
  it('a torrent: without the bridge and without a hold; a plugin’s request: never past a hold', () => {
    expect(mayGoDirect('torrent')).toBe(true); expect(mayGoDirect('torrent', { bridge: true })).toBe(false)
    expect(mayGoDirect('plugin')).toBe(true); expect(mayGoDirect('plugin', { bridge: true })).toBe(true)
    for (const what of ['torrent', 'plugin']) for (const bridge of [true, false]) expect(mayGoDirect(what, { held: true, bridge })).toBe(false)
    expect(mayGoDirect('other')).toBe(false)
  })
})

describe('what the page says while it holds back', () => {
  it('without a bridge, and beside one that knows no gate; else nothing', () => {
    expect(heldNote({ held: true, bridge: false, older: false })).toBe('away'); expect(heldNote({ held: true, bridge: false, older: true })).toBe('away'); expect(heldNote({ held: true, bridge: true, older: true })).toBe('older')
    expect(heldNote({ held: true, bridge: true, older: false })).toBeNull(); for (const bridge of [true, false]) for (const older of [true, false]) expect(heldNote({ held: false, bridge, older })).toBeNull()
  })
})

describe('the words', () => {
  it('every way and every reason has some', () => {
    for (const why of [...WHYS, 'of-a-newer-bridge']) {
      const g = closed(why); const m = markOf(g)
      expect(whyWords(g).length, why).toBeGreaterThan(10); expect(m.text).toBe(whyWords(g)); expect(m.word).toBe(why === 'starting' ? 'checking' : 'stopped')
      expect(m.text).not.toMatch(/undefined|null|no peers/)
    }
    expect(new Set(WHYS.map(w => whyWords(closed(w)))).size).toBe(WHYS.length)
    expect(whyWords(closed('starting', { proxy: PROXY }))).toMatch('proxy')
    expect(whyWords(closed('vpn-gone'))).toMatch('Tunnel One is off'); expect(whyWords(closed('vpn-gone', { hold: { kind: 'vpn' } }))).toMatch('your VPN is off')
    expect(whyWords(gate({ way: 'vpn', hold: VPN }))).toBe('')
  })
  it('never promise what Mote cannot know', () => {
    const said = [...texts(GATE_TEXT), ...texts(holdQuestion({ name: 'Tunnel One' })), ...states.flatMap(g => [...texts(gateModel(g)), ...texts(markOf(g)), ...texts(adviceOf(g))])]
    expect(said.length).toBeGreaterThan(100)
    for (const s of said) expect(s).not.toMatch(/\b(safe|safely|protect\w*|anonym\w*|secure\w*|private(ly)?|hidden|hides?|invisible)\b/i)
  })
  it('of a hold', () => {
    expect(markOf(gate({ way: 'vpn', hold: VPN }))).toMatchObject({ word: 'VPN', stopped: false, text: expect.stringMatching('only through Tunnel One. Mote cannot check') })
    const none = gate({ way: 'vpn', hold: VPN, names: 'none' }); for (const t of [markOf(none).text, row(none, 'hold').text]) expect(t).toMatch('no name server through Tunnel One'); expect(markOf(gate({ way: 'vpn', hold: VPN, names: 'adapter' })).text).not.toMatch('name server')
    expect(markOf(gate({ way: 'vpn', hold: { ...VPN, v6: false } })).text).toMatch(GATE_TEXT.noV6); expect(markOf(gate({ way: 'vpn' })).text).toMatch('your VPN')
    expect(holdQuestion({ name: 'Tunnel One', kind: 'tunnel' })).toMatchObject({ title: 'Hold to Tunnel One?', body: [expect.any(String)] }); expect(holdQuestion({ name: 'Two', kind: 'wifi', none: true }).body.slice(1)).toEqual([GATE_TEXT.ordinary, expect.stringMatching('through Two')])
    for (const kind of ['wired', 'wifi', 'other', undefined]) expect(offerWords(kind)).toBe(GATE_TEXT.ordinary)
    expect(offerWords('tunnel')).toBe(''); expect(holdQuestion().title).toBe('Hold to your VPN?')
  })
  it('of a proxy: what the last check said, and when', () => {
    const says = more => markOf(gate({ way: 'proxy', proxy: { ...PROXY, ...more } })).text
    expect(says()).toMatch('at proxy.example.org. Not caught tampering (checked 5 min ago).')
    expect(says({ checkedAgo: null })).toMatch('Not caught tampering.'); expect(says({ check: 'never', checkedAgo: null })).toMatch('Not checked')
    expect(says({ check: 'unknown' })).toMatch('could not be checked for tampering; the last check that passed was 5 min ago.'); expect(says({ check: 'unknown', checkedAgo: null })).toMatch(/could not be checked for tampering\.$/)
    expect(markOf(gate({ way: 'proxy' })).text).toMatch('through the proxy. Not checked')
  })
  it('of a VPN that was only seen, and of none', () => {
    expect(markOf(gate())).toBeNull()
    expect(markOf(gate({ vpn: 'likely' }))).toMatchObject({ word: 'VPN, probably', acts: [{ id: 'vpn', label: 'hold to it' }] })
    expect(markOf(gate({ vpn: 'likely', can: { stop: true } })).acts).toEqual([])
  })
  it('the advice: only where something can be done, and nothing was seen', () => {
    expect(ids(adviceOf(gate({ hint: true })).acts)).toEqual(['more', 'hint'])
    for (const more of [{ hint: false }, { hint: true, vpn: 'likely' }, { hint: true, editable: false }, { hint: true, can: { stop: true } }, { hint: true, way: 'vpn', hold: VPN }]) expect(adviceOf(gate(more))).toBeNull()
  })
})

describe('what may be pressed', () => {
  it('a control needs its can', () => {
    expect(gateModel(gate({ can: {} }))).toBeNull()
    expect(gateModel(gate({ can: { stop: true } })).rows.map(r => r.k)).toEqual(['stop'])
    expect(gateModel(gate({ can: { vpn: true } })).rows.map(r => r.k)).toEqual(['hold'])
    expect(gateModel(gate({ can: { proxy: true } })).rows.map(r => r.k)).toEqual(['hold', 'proxy'])
    expect(gateModel(gate({ can: { why: 'android' } })).rows).toEqual([{ k: 'android', label: GATE_TEXT.hold, text: GATE_TEXT.android, locked: true, acts: [] }])
    expect(row(gate({ can: { proxy: true } }), 'hold').locked).toBe(true) // only a proxy can turn it on
  })
  it('where nothing can be changed there is no button, but it is said how it stands', () => {
    for (const g of [...states, ...WHYS.map(w => closed(w))]) {
      const seen = { ...g, editable: false }
      expect(markOf(seen)?.acts ?? []).toEqual([])
      const m = gateModel(seen); if (!m) continue
      expect(m.note).toBe(GATE_TEXT.elsewhere)
      for (const r of m.rows) { expect(r.acts).toEqual([]); expect(r.locked).toBe(true) }
    }
    expect(gateModel(gate()).note).toBe('')
  })
  it('the switch', () => {
    expect(row(gate(), 'hold')).toMatchObject({ on: false, locked: false, text: GATE_TEXT.holdOff })
    expect(row(gate({ offer: [] }), 'hold')).toMatchObject({ on: false, locked: true, text: expect.stringMatching(GATE_TEXT.holdFirst) })
    expect(row(gate({ offer: [{ id: 'a1', name: 'Six', kind: 'tunnel', usable: false, reason: 'ipv6-only' }] }), 'hold')).toMatchObject({ locked: true, text: expect.stringMatching(GATE_TEXT.noV4) })
    expect(row(gate({ way: 'vpn', hold: VPN }), 'hold')).toMatchObject({ on: true, locked: false, text: expect.stringMatching('only through Tunnel One. When it is off, they stop.') })
    expect(row(gate({ way: 'vpn', hold: { ...VPN, v6: false } }), 'hold').text).toMatch(GATE_TEXT.noV6)
    expect(row(gate({ way: 'proxy', proxy: PROXY }), 'hold')).toMatchObject({ on: true, locked: true, text: GATE_TEXT.holdProxy })
    expect(row(closed('unreadable', { hold: null }), 'hold')).toMatchObject({ on: true, text: whyWords(closed('unreadable')) })
  })
  it('a way without its details is still that way, never the normal connection', () => {
    const vpn = gate({ way: 'vpn' }); const proxy = gate({ way: 'proxy' })
    expect(row(vpn, 'hold')).toMatchObject({ on: true, text: 'Torrents connect only through your VPN. When it is off, they stop.' }); expect(ids(row(vpn, 'without').acts)).toEqual(['off'])
    expect(row(proxy, 'hold')).toMatchObject({ on: true, locked: true, text: GATE_TEXT.holdProxy }); expect(row(proxy, 'proxy')).toMatchObject({ text: 'A proxy is in use.', acts: [{ id: 'proxy' }, { id: 'off' }] })
  })
  it('the stop, the proxy', () => {
    expect(ids(row(gate(), 'stop').acts)).toEqual(['stop']); expect(row(closed('stopped'), 'stop')).toMatchObject({ text: GATE_TEXT.stopped, acts: [{ id: 'go' }] })
    expect(ids(row(gate(), 'proxy').acts)).toEqual(['proxy']); expect(row(gate({ way: 'proxy', proxy: PROXY }), 'proxy')).toMatchObject({ text: expect.stringMatching(/^proxy\.example\.org, port 1080\. Not caught/), acts: [{ id: 'proxy' }, { id: 'off' }] })
  })
  it('there is always a way out of a hold, also where the bridge can no longer keep one', () => {
    for (const why of ['unreadable', 'unsupported', 'vpn-gone', 'vpn-aside']) {
      const g = closed(why, { can: {}, offer: [] })
      expect(ids(row(g, 'without').acts), why).toEqual(['off']); expect(ids(markOf(g).acts), why).toEqual(['off'])
    }
    for (const why of ['proxy-down', 'proxy-refused', 'proxy-tampered']) { expect(ids(markOf(closed(why)).acts)).toEqual(['proxy', 'off']); expect(ids(markOf(closed(why, { can: {} })).acts)).toEqual(['off']) }
    expect(ids(markOf(closed('vpn-gone')).acts)).toEqual(['set', 'off']); expect(ids(markOf(closed('retie')).acts)).toEqual(['restart', 'off'])
    expect(row(gate(), 'without')).toBeUndefined(); expect(row(closed('stopped'), 'without')).toBeUndefined()
  })
  it('the stop by hand offers only to go on; while it looks, and for a reason it does not know, nothing', () => {
    expect(ids(markOf(closed('stopped', { hold: VPN })).acts)).toEqual(['go']); expect(markOf(closed('stopped', { can: {} })).acts).toEqual([])
    expect(markOf(closed('starting')).acts).toEqual([]); expect(markOf(closed('of-a-newer-bridge')).acts).toEqual([])
  })
})

describe('what the page sends', () => {
  it('exactly the bodies the bridge takes', () => {
    expect(askBody('stop')).toEqual({ body: { stop: true } }); expect(askBody('go')).toEqual({ body: { stop: false } }); expect(askBody('off')).toEqual({ body: { off: true } }); expect(askBody('hint')).toEqual({ body: { hint: false } })
    expect(askBody('vpn', { id: 'a1', name: 'x' })).toEqual({ body: { vpn: { id: 'a1' } } })
    expect(askBody('proxy', { host: ' proxy.example.org ', port: '1080' })).toEqual({ body: { proxy: { host: 'proxy.example.org', port: 1080 }, by: 'owner' } })
    expect(askBody('proxy', { host: '127.0.0.1', port: 9050, user: 'u', pass: 'p@ss:/ü' })).toEqual({ body: { proxy: { host: '127.0.0.1', port: 9050, user: 'u', pass: 'p@ss:/ü' }, by: 'owner' } })
  })
  it('and nothing else', () => {
    for (const x of [['vpn'], ['vpn', { id: 'Tunnel One' }], ['vpn', { id: 1 }], ['direct'], [undefined]]) expect(askBody(...x)).toEqual({ error: expect.any(String) })
    const at = { host: 'proxy.example.org', port: 1080 }
    for (const more of [{ host: '' }, { host: undefined }, { host: 'socks5://x' }, { port: 0 }, { port: 65536 }, { port: '1e3' }, { port: '' }, { user: 'a\nb' }, { user: 'x'.repeat(256) }, { user: 'u', pass: 'ü'.repeat(128) }, { pass: 'secret' }, { user: 1 }, { user: '"'.repeat(255), pass: '\\'.repeat(255) }]) {
      const r = askBody('proxy', { ...at, ...more })
      expect(Object.keys(r), JSON.stringify(more)).toEqual(['error']); expect(r.error).not.toMatch('secret')
    }
  })
  it('a proxy is an address or a name alone', () => {
    for (const ok of ['127.0.0.1', '10.0.0.1', 'localhost', 'proxy-nl.example.org', 'my_proxy.lan']) expect(proxyHostOk(ok), ok).toBe(true)
    for (const bad of ['', ' ', 'a b', 'a/b', 'u@h', 'h:1080', '::1', '[::1]', '127.1', '1.2.3.256', '01.2.3.4', '2130706433', '0x7f000001', 'a.0x7f', 'a..b', '-a.org', 'a.org.', 'é.org', 'x'.repeat(254), 7, null]) expect(proxyHostOk(bad), String(bad)).toBe(false)
  })
})

describe('whose answer counts, and what is remembered of it', () => {
  const mine = { port: '50100', token: 'a'.repeat(32) }; const other = { port: '50200', token: 'b'.repeat(32) }
  const store = new Map(); const made = []; let bridge; let answer; let moved
  beforeEach(async () => {
    store.clear(); made.length = 0; moved = 0; store.set('mote:bridge', JSON.stringify(mine))
    vi.stubGlobal('localStorage', { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: k => store.delete(k) })
    vi.stubGlobal('location', { protocol: 'https:', hostname: 'mote.watch' })
    vi.stubGlobal('EventSource', class { constructor (url) { made.push(this); this.url = url; this.readyState = 0 } close () {} })
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify(answer)))
    vi.resetModules(); bridge = await import('../js/bridge.js'); bridge.onGate(() => { moved++ })
    const look = bridge.probe(); made[0].onopen(); await look
  })
  afterEach(() => { vi.unstubAllGlobals() })
  const says = x => made[0].onmessage({ data: JSON.stringify(x) })
  const HELD = { way: 'vpn', why: null, n: 2 }; const OPEN = { way: 'direct', why: null, n: 3 }

  it('a bridge of today writes nothing', async () => {
    says({}); says({ _lib: 3, ['c'.repeat(40)]: { peers: 1 } }); answer = { version: '0.10.2', settings: {} }; await bridge.info(); await bridge.state()
    expect([bridge.held(), moved, [...store.keys()]]).toEqual([false, 0, ['mote:bridge']])
  })
  it('the stream, /state and /bridge all say it, and all lift it', async () => {
    says({ _gate: HELD }); expect([bridge.held(), store.get(GATE_KEY)]).toEqual([true, '1']); says({ _gate: OPEN }); expect(bridge.held()).toBe(false)
    says({ gate: HELD }); expect(bridge.held()).toBe(true); says({ gate: OPEN }); expect(bridge.held()).toBe(false)
    expect([bridge.live('_gate'), bridge.live('gate')]).toEqual([null, null]) // no torrent
    for (const ask of [bridge.info, bridge.state]) {
      answer = { gate: raw({ way: 'closed', why: 'starting' }) }; expect(await ask()).toEqual(answer); expect(bridge.held()).toBe(true)
      for (const x of [{}, { gate: null }, { gate: { way: 'direct' } }]) { answer = x; await ask(); expect(bridge.held()).toBe(true) }
      answer = { gate: raw() }; await ask(); expect(bridge.held()).toBe(false)
    }
    expect(moved).toBe(8)
  })
  it('no link, new pairing or older bridge takes it away', () => {
    says({ _gate: HELD }); bridge.pair(other.port, other.token); bridge.restorePairing(null); bridge.forgetPairing(); says({ _gate: OPEN }); expect(bridge.held()).toBe(true)
  })
  it('a bridge from before the gate is told by a whole /state without any, for this connection only, and lifts nothing', async () => {
    store.set(GATE_KEY, '1'); expect(bridge.knowsNoGate()).toBe(false)
    for (const x of [{}, { torrents: [], gate: null }, { torrents: [], gate: { way: 'new' } }, { torrents: [], gate: 'x' }]) { answer = x; await bridge.state(); expect(bridge.knowsNoGate(), JSON.stringify(x)).toBe(false) }
    answer = { torrents: [] }; await bridge.state(); expect(bridge.knowsNoGate()).toBe(false) // it has said something of one
    let look = bridge.probe(); made.at(-1).onopen(); await look; made[0] = made.at(-1)
    answer = { settings: {} }; await bridge.info(); expect(bridge.knowsNoGate()).toBe(false)
    answer = { torrents: [] }; await bridge.state(); expect([bridge.knowsNoGate(), bridge.held(), moved]).toEqual([true, true, 1]); await bridge.state(); expect(moved).toBe(1)
    made.at(-1).onmessage({ data: '{"_gate":{}}' }); expect(bridge.knowsNoGate()).toBe(false)
    const late = bridge.state(); look = bridge.probe(); made.at(-1).onopen(); await look; await late; expect(bridge.knowsNoGate()).toBe(false) // an answer of the connection before says nothing of this one
    await bridge.state(); expect(bridge.knowsNoGate()).toBe(true); made.at(-1).onmessage({ data: '{"_gate":{}}' }); expect(bridge.knowsNoGate()).toBe(false)
    answer = { torrents: [], gate: { way: 'vpn', why: null, n: 1 } }; await bridge.state(); expect(bridge.knowsNoGate()).toBe(false)
  })
  it('the bridge is updated while the page is open: a new stream, and the page is told that it is older no more', async () => {
    store.set(GATE_KEY, '1'); answer = { torrents: [] }; await bridge.state(); expect([bridge.knowsNoGate(), moved]).toEqual([true, 1])
    const look = bridge.probe(); made.at(-1).onopen(); await look; expect([bridge.knowsNoGate(), moved]).toEqual([true, 1]) // not before it has answered
    made.at(-1).onmessage({ data: JSON.stringify({ _gate: HELD }) }); expect([bridge.knowsNoGate(), bridge.held(), moved]).toEqual([false, true, 2])
  })
  it('an older bridge answers on a stream the browser opened again by itself: the page is told', async () => {
    says({ _gate: HELD }); expect(moved).toBe(1); answer = { torrents: [] }; await bridge.state(); expect([bridge.knowsNoGate(), moved]).toEqual([false, 1])
    made[0].onerror(); made[0].onopen(); await bridge.state(); expect([bridge.knowsNoGate(), bridge.held(), moved]).toEqual([true, true, 2])
  })
  it('another address starts afresh', async () => {
    store.set(GATE_KEY, '1'); answer = { torrents: [] }; await bridge.state(); expect(bridge.knowsNoGate()).toBe(true)
    bridge.pair(other.port, other.token); const look = bridge.probe(); made.at(-1).onopen(); await look; expect(bridge.knowsNoGate()).toBe(false)
  })
  it('a tab that is still on another bridge does not count', () => {
    store.set('mote:bridge', JSON.stringify(other)); says({ _gate: HELD }); expect(bridge.held()).toBe(false)
    store.set(GATE_KEY, '1'); says({ _gate: OPEN }); expect(bridge.held()).toBe(true)
  })
  it('an answer to the pairing before does not count', async () => {
    answer = { gate: raw({ stop: true }) }; const late = bridge.info(); bridge.forgetPairing(); await late; expect(bridge.held()).toBe(false)
  })
})

describe('where it is used', () => {
  it('only a whole answer and the owner\'s press take the mark away', () => {
    const src = Object.fromEntries(readdirSync('js').filter(f => f.endsWith('.js')).map(f => [f, readFileSync('js/' + f, 'utf8')])); const count = (f, re) => (src[f].match(re) || []).length; const having = re => Object.keys(src).filter(f => re.test(src[f]))
    expect(having(/mote:gate/)).toEqual(['gate.js']); expect(having(/\bGATE_KEY\b/)).toEqual(['bridge.js', 'gate.js']); expect(having(/\bgateMemory\(/)).toEqual(['bridge.js'])
    expect(count('bridge.js', /\bGATE_KEY\b/g)).toBe(2) // the import, and what another tab wrote
    expect(count('bridge.js', /\bgate\.drop\(/g)).toBe(1); expect(count('bridge.js', /\bgate\.hear\(/g)).toBe(1); expect(having(/localStorage\.clear\(/)).toEqual([])
    expect(having(/\bdropGate\b/)).toEqual(['app.js', 'bridge.js', 'engine.js']); expect(count('app.js', /\bdropGate\b/g)).toBe(1); expect(count('engine.js', /\bdropGate\b/g)).toBe(1); expect(count('bridge.js', /\bdropGate\b/g)).toBe(1)
    const from = src['app.js'].indexOf('function goWithout ('); expect(src['app.js'].slice(from, src['app.js'].indexOf('\n}\n', from))).toMatch(/run: \(\) => \{ engine\.dropGate\(\)/)
  })
  it('nothing in the page asks for a plugin past it, and one place makes the client', () => {
    const app = readFileSync('js/app.js', 'utf8'); const part = (from, to) => { const i = app.indexOf(from); expect(i, from).toBeGreaterThan(0); return app.slice(i, app.indexOf(to, i)) }
    expect(part('function pluginDeps ()', 'lib: {')).toContain('fetch: goDirect }')
    expect(part('function fillPluginImages', '\n}\n')).not.toMatch(/(?<!Plugins\.)\bfetch\(/)
    expect(part('async function repoFetch', '\n}\n')).toContain('await (loop ? fetch : goDirect)(url')
    expect(part('async function repoFetch', '\n}\n')).not.toMatch(/(?<!Plugins\.)\bfetch\(/)
    const files = readdirSync('js').filter(f => f.endsWith('.js'))
    expect(files.filter(f => readFileSync('js/' + f, 'utf8').includes('new WebTorrent('))).toEqual(['engine.js'])
  })
  it('no remote and no plugin code has it', () => {
    const src = f => readFileSync(f, 'utf8')
    const files = [...readdirSync('js').filter(f => /^(plugin|pad)-/.test(f)).map(f => 'js/' + f), 'remote/remote.js']
    expect(files.length).toBeGreaterThan(20)
    for (const f of files) expect(src(f), f).not.toMatch(/['"][./]*(js\/)?gate\.js['"]/)
  })
})
