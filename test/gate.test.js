import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { GATE_TEXT, unreached, doneBut, gateOf, gateModel, markOf, whyWords, offerWords, holdSeen, heldNote, gateMemory, GATE_KEY, mayGoDirect, proxyHostOk, askBody, gateWatch, shownGate, offWords, holdPress, holdAfter, heldKey, secondClick, mustWait, choiceOf, triedWords, codeWords, gateDone, closedNow, askFailed, wasDone, gateKey, stillSaid } from '../js/gate.js'
import { PRESETS, shownPresets } from '../js/proxy-presets.js'

const WHYS = ['stopped', 'unreadable', 'starting', 'vpn-gone', 'vpn-aside', 'vpn-turned', 'vpn-twice', 'retie', 'unsupported', 'proxy-down', 'proxy-refused', 'proxy-tampered']
// Read once, while the file is collected: under load a first read can take seconds (a virus scanner), and no test is timed for it.
const APP = readFileSync('js/app.js', 'utf8')
const SRC = Object.fromEntries(readdirSync('js').filter(f => f.endsWith('.js')).map(f => [f, readFileSync('js/' + f, 'utf8')]))
const ALL = { stop: true, vpn: true, proxy: true, ask: false, why: null }
const VPN = { kind: 'vpn', name: 'Tunnel One', there: true, tie: 'device', v6: true }
const PROXY = { host: 'proxy.example.org', port: 1080, auth: true, by: 'owner', state: 'ok', check: 'pass', checkedAgo: 312 }
const raw = (more = {}) => ({ v: 1, can: ALL, editable: true, way: 'direct', why: null, n: 1, rev: 1, set: true, stop: false, hold: null, proxy: null, names: 'system', vpn: 'unknown', hint: false, offer: [{ id: 'a1', name: 'Tunnel One', kind: 'tunnel' }], ...more })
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
      expect(g).toBeNull(); expect(gateModel(g)).toBeNull(); expect(markOf(g)).toBeNull(); expect(whyWords(g)).toBe('')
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
    expect(gate({ offer: 'all', hold: { kind: 7 }, proxy: [] })).toMatchObject({ offer: null, hold: null, proxy: null })
    expect(gate({ offer: Array.from({ length: 99 }, (_, i) => ({ id: 'a' + i, name: 'n' })) }).offer).toHaveLength(16)
    expect(gate({ proxy: { ...PROXY, user: 'u', pass: 'p', by: 'somebody', check: 'fine', checkedAgo: -1 } }).proxy).toEqual({ host: PROXY.host, port: 1080, auth: true, by: null, caught: null, maybeLogin: false, check: 'never', checkedAgo: null })
    expect(gate({ proxy: { ...PROXY, by: 'plugin:org.example.one' } }).proxy.by).toBe('plugin:org.example.one')
    for (const by of ['plugin:', 'plugin:<b>', 'plugin:../x', 1]) expect(gate({ proxy: { ...PROXY, by } }).proxy.by).toBeNull()
  })
})

describe('what the browser itself may do', () => {
  it('no answer, or one that is not whole, says nothing', () => {
    for (const x of [undefined, null, {}, 'direct', [], 0, { way: 'direct' }, { way: 'new', n: 1 }, { way: 'direct', why: 'stopped', n: 1 }, { way: 'direct', why: null, n: 1, stop: 1 }, { way: 'direct', why: null, n: -1 }, { way: 'direct', n: 1 }, { v: 1, way: 'direct', why: null, n: 1 }, raw({ stop: undefined }), raw({ v: 2 }), raw({ way: undefined })]) expect(holdSeen(x), JSON.stringify(x)).toBe('keep')
  })
  it('only one plain answer says that nothing is held', () => {
    expect(holdSeen({ way: 'direct', why: null, n: 3, rev: 3, set: true })).toBe('clear'); expect(holdSeen(raw())).toBe('clear')
    for (const x of [{ way: 'direct', why: null, n: 3 }, { way: 'direct', why: null, n: 3, set: 1 }, raw({ set: undefined }), raw({ set: 'true' })]) expect(holdSeen(x)).toBe('keep') // it does not say whether anything was ever set
  })
  it('a bridge in which nothing was ever set lifts nothing, and its start is no hold', () => {
    for (const x of [{ way: 'direct', why: null, n: 1, rev: 1, set: false }, raw({ set: false })]) expect(holdSeen(x)).toBe('unset')
    for (const why of ['starting', 'retie', 'new']) expect(holdSeen({ way: 'closed', why, n: 1, set: false })).toBe('keep')
    for (const x of [{ way: 'closed', why: 'stopped', n: 1, set: false }, raw({ way: 'closed', why: 'starting', set: false, stop: true }), raw({ way: 'closed', why: 'starting', set: false, hold: VPN }), { way: 'closed', why: 'starting', n: 1, set: true }]) expect(holdSeen(x)).toBe('set')
  })
  it('what says a hold or a stop counts, whatever else it lacks', () => {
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
    expect(m.hear({ way: 'direct', why: null, n: 4, set: false })).toBe(false); expect(m.on()).toBe(true) // the owner is asked instead
    expect(m.hear({ way: 'direct', why: null, n: 4, set: true })).toBe(true); expect(m.on()).toBe(false); expect(kept.size).toBe(0)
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
    expect(heldNote({ held: true, bridge: true, older: false, unset: true })).toBe('unset'); expect(heldNote({ held: true, bridge: false, older: false, unset: true })).toBe('away'); expect(heldNote({ held: false, bridge: true, older: false, unset: true })).toBeNull()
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
    const said = [...texts(GATE_TEXT), ...states.flatMap(g => texts(choiceOf(g))), ...states.flatMap(g => [...texts(gateModel(g)), ...texts(markOf(g))])]
    expect(said.length).toBeGreaterThan(100)
    for (const s of said) expect(s).not.toMatch(/\b(safe|safely|protect\w*|anonym\w*|secure\w*|private(ly)?|hidden|hides?|invisible)\b/i)
  })
  it('of a hold', () => {
    expect(markOf(gate({ way: 'vpn', hold: VPN }))).toMatchObject({ word: 'VPN', icon: 'vpn', stopped: false, text: expect.stringMatching('only through Tunnel One. Mote cannot check') })
    const none = gate({ way: 'vpn', hold: VPN, names: 'none' }); for (const t of [markOf(none).text, row(none, 'hold').text]) expect(t).toMatch('no name server through Tunnel One'); expect(markOf(gate({ way: 'vpn', hold: VPN, names: 'adapter' })).text).not.toMatch('name server')
    expect(markOf(gate({ way: 'vpn', hold: { ...VPN, v6: false } })).text).toMatch(GATE_TEXT.noV6); expect(markOf(gate({ way: 'vpn' })).text).toMatch('your VPN')
    for (const kind of ['wired', 'wifi']) expect(offerWords(kind)).toBe(GATE_TEXT.ordinary)
    for (const kind of ['other', 'mesh', 'of-a-newer-bridge', undefined]) expect(offerWords(kind)).toBe('Mote cannot tell whether this is a VPN.')
    expect(offerWords('tunnel')).toBe('')
  })
  it('of a proxy: what the last check said, and when', () => {
    const says = more => markOf(gate({ way: 'proxy', proxy: { ...PROXY, ...more } })).text
    expect(says()).toMatch('at proxy.example.org. Not caught tampering (checked 5 min ago).')
    expect(says({ checkedAgo: null })).toMatch('Not caught tampering.'); expect(says({ check: 'never', checkedAgo: null })).toMatch('Not checked')
    expect(says({ check: 'unknown' })).toMatch('could not be checked for tampering; the last check that passed was 5 min ago.'); expect(says({ check: 'unknown', checkedAgo: null })).toMatch(/could not be checked for tampering\.$/)
    expect(markOf(gate({ way: 'proxy' })).text).toMatch('through the proxy. Not checked'); expect(markOf(gate({ way: 'proxy' })).icon).toBe('proxy'); expect(markOf(closed('proxy-down')).icon).toBeUndefined()
  })
  it('of a proxy that leads to no tracker: it speaks of Mote’s own trackers, and there is a way on', () => {
    const at = (reach, more) => gate({ way: 'proxy', proxy: { ...PROXY, reach }, ...more })
    for (const reach of [undefined, 'unknown', 'trackers', 'peers', 'of-a-newer-bridge', 'constructor']) { expect(unreached(at(reach))).toBe(''); expect(markOf(at(reach)).acts).toEqual([]) }
    expect(unreached(at('web'))).toBe('Mote’s own trackers can’t be reached through this proxy, so fewer torrents start.')
    expect(unreached(at('nothing'))).toMatch(/^This proxy connected Mote to nothing/); expect(unreached(at('nothing'))).not.toMatch('can’t be reached')
    for (const reach of ['web', 'nothing']) {
      const g = at(reach); expect(markOf(g).text).toContain(unreached(g)); expect(row(g, 'proxy').text).toContain(unreached(g)); expect(ids(markOf(g).acts)).toEqual(['proxy', 'off'])
      expect(markOf(at(reach, { editable: false })).acts).toEqual([]); expect(doneBut('proxy', g)).toBe(unreached(g)); expect(doneBut('off', g)).toBe('')
      const down = closed('proxy-down', { proxy: { ...PROXY, reach } }); expect(row(down, 'proxy').text).not.toContain(unreached(g)); expect(row(closed('starting', { proxy: { ...PROXY, reach } }), 'proxy').text).toContain(unreached(g))
      expect(unreached({ ...g, silent: true })).toBe(''); expect(unreached(closed('proxy-down', { proxy: { ...PROXY, reach } }))).toBe('')
    }
    expect(unreached(null)).toBe(''); expect(unreached(gate())).toBe(''); expect(doneBut('proxy', gate())).toBe('')
  })
  it('of a VPN that was only seen, and of none', () => {
    expect(markOf(gate())).toBeNull()
    expect(markOf(gate({ vpn: 'likely' }))).toMatchObject({ word: 'VPN, probably', icon: 'likely', acts: [{ id: 'vpn', label: 'hold to it' }] })
    expect(markOf(gate({ vpn: 'likely', can: { stop: true } })).acts).toEqual([])
  })
})

describe('what may be pressed', () => {
  it('a control needs its can', () => {
    expect(gateModel(gate({ can: {} }))).toBeNull()
    expect(gateModel(gate({ can: { stop: true } })).rows.map(r => r.k)).toEqual(['stop'])
    expect(gateModel(gate({ can: { vpn: true } })).rows.map(r => r.k)).toEqual(['hold'])
    expect(gateModel(gate({ can: { proxy: true } })).rows.map(r => r.k)).toEqual(['proxy'])
    expect(gateModel(gate({ can: { why: 'android' } })).rows).toEqual([{ k: 'android', label: GATE_TEXT.hold, text: GATE_TEXT.android, locked: true, acts: [] }])
    expect(gateModel(gate({ can: { stop: true, proxy: true, why: 'android' } })).rows.map(r => r.k)).toEqual(['android', 'proxy', 'stop']) // Android's own way stands beside the proxy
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
    const more = [{ id: 'a1', name: 'Tunnel One', kind: 'tunnel' }, { id: 'a2', name: 'Two', kind: 'tunnel' }]
    expect(row(gate(), 'hold')).toMatchObject({ on: false, locked: false, text: GATE_TEXT.holdOff + ' Turned on, they connect only through Tunnel One, and stop when it is off.' })
    expect(row(gate({ offer: undefined }), 'hold').text).toBe(GATE_TEXT.holdOff) // not looked yet: nothing is said of it
    expect(row(gate({ offer: [] }), 'hold')).toMatchObject({ on: false, locked: false, text: expect.stringMatching(GATE_TEXT.holdFirst) })
    expect(row(gate({ offer: [{ id: 'a1', name: 'Six', kind: 'tunnel', usable: false, reason: 'ipv6-only' }] }), 'hold').text).toMatch(GATE_TEXT.noV4)
    expect(row(gate({ way: 'vpn', hold: VPN }), 'hold')).toMatchObject({ on: true, locked: false, acts: [], text: expect.stringMatching('only through Tunnel One. When it is off, they stop. Turned off here, torrents use') })
    expect(ids(row(gate({ way: 'vpn', hold: VPN, offer: more }), 'hold').acts)).toEqual(['set'])
    for (const why of ['vpn-gone', 'vpn-aside', 'retie', 'starting']) expect(row(closed(why), 'hold'), why).toMatchObject({ on: true, text: expect.stringContaining(whyWords(closed(why))) }) // that it is stopped stands here too
    expect(row(closed('stopped', { hold: VPN }), 'hold').text).toMatch('only through Tunnel One')
    expect(row(gate({ way: 'vpn', hold: { ...VPN, v6: false } }), 'hold').text).toMatch(GATE_TEXT.noV6)
    expect(row(gate({ way: 'proxy', proxy: PROXY }), 'hold')).toMatchObject({ on: false, locked: true, text: GATE_TEXT.holdProxy })
    expect(row(closed('unreadable', { hold: null }), 'hold')).toMatchObject({ on: true, locked: false, text: whyWords(closed('unreadable')) + ' ' + GATE_TEXT.offUnread })
  })
  it('a press on it: one VPN is held to at once, anything else is chosen', () => {
    const offer = (...kinds) => ({ offer: kinds.map((kind, i) => ({ id: 'a' + (i + 1), name: 'N' + i, kind })) })
    expect(holdPress(gate())).toEqual({ act: 'vpn', id: 'a1', name: 'Tunnel One' })
    for (const o of [offer(), offer('wired'), offer('tunnel', 'tunnel'), offer('tunnel', 'wifi'), offer('other'), offer('mesh'), offer('wifi'), offer('of-a-newer-bridge'), { offer: undefined }]) expect(holdPress(gate(o))).toEqual({ act: 'set' })
    for (const g of [gate({ way: 'vpn', hold: VPN }), closed('unreadable'), closed('stopped', { hold: VPN })]) expect(holdPress(g)).toEqual({ act: 'off' })
    for (const g of [null, gate({ editable: false }), gate({ can: { stop: true } }), gate({ way: 'proxy', proxy: PROXY }), closed('proxy-down'), shownGate(gate(), false)]) expect(holdPress(g)).toBeNull()
  })
  it('must 1: a key held down presses nothing, and the choice does not begin on a connection', () => {
    for (const key of ['Enter', ' ']) { expect(heldKey({ key, repeat: true })).toBe(true); expect(heldKey({ key, repeat: false })).toBe(false) }
    for (const key of ['Tab', 'a', 'ArrowDown']) expect(heldKey({ key, repeat: true })).toBe(false)
    const app = APP; expect(app).toMatch(/keydown', ev => \{ if \(heldKey\(ev\) && ev\.target\.closest\?\.\('#gate-group, #gate-mark, #gate-note, \.nowgate, \.gate-sheet, \.howconnect, \.waitchoose, #net-mark, #nets'\)\) \{ ev\.preventDefault\(\)/)
    expect(app.match(/class: 'gate-sheet'/g)).toHaveLength(3) // the sheets, the proxy's form, and the question about one a plugin suggested
    expect(app).toMatch("querySelector('.gate-sheet [data-k=gate-close]')?.focus()")
  })
  it('must 1: a hold to what looks like the normal connection goes on saying so', () => {
    const g = kind => gate({ way: 'vpn', hold: { ...VPN, name: 'Home', kind } })
    for (const kind of ['wired', 'wifi']) for (const t of [row(g(kind), 'hold').text, markOf(g(kind)).text]) expect(t).toMatch(GATE_TEXT.ordinary)
    for (const kind of ['other', 'mesh']) for (const t of [row(g(kind), 'hold').text, markOf(g(kind)).text]) { expect(t).toMatch(GATE_TEXT.unsureKind); expect(t).not.toMatch(GATE_TEXT.ordinary) }
    for (const kind of ['tunnel', 'vpn']) for (const t of [row(g(kind), 'hold').text, markOf(g(kind)).text]) expect(t).not.toMatch(/looks like your normal|cannot tell/)
  })
  it('the VPN’s program sent Mote past it: it does not open by itself, and one press uses the VPN again', () => {
    const g = closed('vpn-turned', { hold: VPN })
    expect(whyWords(g)).toMatch('Stopped: your VPN program sent Mote past the VPN, so others may have seen this computer’s own address.')
    expect(markOf(g)).toMatchObject({ word: 'stopped', acts: [{ id: 'useAgain', label: 'use the VPN again' }, { id: 'set', label: 'choose another' }, { id: 'off', label: 'turn off' }] })
    expect(row(g, 'hold')).toMatchObject({ on: true, text: expect.stringContaining(whyWords(g)), acts: [{ id: 'useAgain' }, { id: 'set' }] }) // also with one VPN connected; the switch turns it off
    expect(ids(markOf(closed('vpn-turned', { hold: VPN, can: { stop: true } })).acts)).toEqual(['useAgain', 'off']); expect(ids(row(closed('vpn-turned', { hold: VPN, can: { stop: true } }), 'without').acts)).toEqual(['useAgain', 'off'])
    const away = closed('vpn-turned', { hold: VPN, editable: false }); expect(markOf(away).acts).toEqual([]); expect(row(away, 'hold').acts).toEqual([])
    expect(ids(row(closed('vpn-gone'), 'hold').acts)).toEqual([])
    expect(askBody('go')).toEqual({ body: { stop: false } }); expect(APP).toMatch("['saveGo', 'useAgain'].includes(id) ? 'go' : id")
    // nothing is stopped by hand, yet a press that failed is not taken for done; and one that was done but is turned aside again says so
    expect(wasDone('go', g)).toBe(false); expect(askFailed('go', { gate: g }).text).toBe(GATE_TEXT.notDone); expect(wasDone('go', gate({ way: 'vpn', hold: VPN }))).toBe(true)
    expect(gateDone('go', g)).toBe(whyWords(g)); expect(gateDone('go', gate({ way: 'vpn', hold: VPN }))).toBe('Torrents and plugin requests now connect only through Tunnel One.')
  })
  it('two connections with one address: said as the reason and when it is chosen', () => {
    const says = 'Two connections have the same address, so Mote cannot tell them apart. Turn one of them off.'
    expect(whyWords(closed('vpn-twice'))).toBe(says); expect(ids(markOf(closed('vpn-twice')).acts)).toEqual(['set', 'off'])
    expect(askFailed('vpn', { code: 'vpn-twice', gate: gate(), more: { name: 'Tunnel One' } }).text).toBe(says)
  })
  it('must 2: the second click of a double one does nothing', () => {
    expect([undefined, { detail: 0 }, { detail: 1 }, { detail: 2 }, { detail: 3 }].map(secondClick)).toEqual([false, false, false, true, true])
    const app = APP; expect(app).toMatch('|| secondClick(ev)) return'); expect(app).toMatch("gateAct(r.on ? 'off' : 'vpn', ev)"); expect(app).toMatch('onclick: ev => gateAct(a.id, ev)'); expect(app).toMatch('if (busy || secondClick(ev)) return')
  })
  it('the press takes the connection it named, or lets the owner choose', () => {
    const vpn = name => ({ act: 'vpn', id: 'a1', name })
    expect(holdAfter(vpn('One'), vpn('One'))).toEqual(vpn('One')); expect(holdAfter({ act: 'set' }, vpn('One'))).toEqual(vpn('One'))
    expect(holdAfter(vpn('One'), vpn('Two'))).toEqual({ act: 'set' }); expect(holdAfter(vpn('One'), { act: 'set' })).toEqual({ act: 'set' })
    expect(holdAfter(vpn('One'), { act: 'off' })).toBeNull(); expect(holdAfter(vpn('One'), null)).toBeNull() // held by another tab meanwhile: not turned off
  })
  it('the choice: what each connection looks like, and which cannot be', () => {
    const c = choiceOf(gate({ offer: [{ id: 'a1', name: 'One', kind: 'tunnel' }, { id: 'a2', name: 'Home', kind: 'wired' }, { id: 'a3', name: 'Six', kind: 'tunnel', usable: false }] }))
    expect(c).toEqual({ text: GATE_TEXT.chooseSays, list: [{ id: 'a1', name: 'One', can: true, text: '' }, { id: 'a2', name: 'Home', can: true, text: GATE_TEXT.ordinary }, { id: 'a3', name: 'Six', can: false, text: GATE_TEXT.noV4 }] })
    expect(choiceOf(gate({ offer: [] }))).toEqual({ list: [], text: GATE_TEXT.noOffer }); expect(choiceOf(gate({ offer: undefined }))).toEqual({ list: [], text: '' })
    for (const g of [null, gate({ editable: false }), gate({ can: { stop: true, proxy: true } }), closed('proxy-down'), shownGate(gate(), false)]) expect(choiceOf(g)).toBeNull()
  })
  it('a way without its details is still that way, never the normal connection', () => {
    const vpn = gate({ way: 'vpn' }); const proxy = gate({ way: 'proxy' })
    expect(row(vpn, 'hold')).toMatchObject({ on: true, locked: false, text: expect.stringMatching('only through your VPN') })
    expect(row(proxy, 'hold')).toMatchObject({ locked: true, text: GATE_TEXT.holdProxy }); expect(row(proxy, 'proxy')).toMatchObject({ text: expect.stringMatching(/^A proxy is in use\. Turned off here/), acts: [{ id: 'proxy' }, { id: 'off' }] })
  })
  it('a VPN and a proxy: one or the other', () => {
    expect(row(gate({ way: 'vpn', hold: VPN }), 'proxy')).toMatchObject({ text: GATE_TEXT.proxyHold, acts: [] })
    expect(row(closed('stopped', { hold: VPN }), 'proxy').acts).toEqual([])
  })
  it('while a proxy is being tried its row says so, and no other can be set', () => {
    for (const more of [{}, { way: 'proxy', proxy: PROXY }]) { const x = row(gate({ ...more, trying: true }), 'proxy'); expect(x.text).toMatch(GATE_TEXT.proxyStill); expect(ids(x.acts)).not.toContain('proxy') }
    expect(row(gate({ trying: 'yes' }), 'proxy').text).not.toMatch(GATE_TEXT.proxyStill); expect(ids(row(gate({ trying: true }), 'stop').acts)).toEqual(['stop'])
    expect(row(gate({ trying: true }), 'proxy').acts).toEqual([{ id: 'off', label: GATE_TEXT.callOff }]) // the bridge then stores nothing
  })
  it('one that was called off: said until the try has ended, with nothing to press', () => {
    expect(row({ ...gate({ trying: true }), calledOff: true }, 'proxy')).toMatchObject({ text: `${GATE_TEXT.calledOff} ${GATE_TEXT.proxyNone}`, acts: [] })
    expect(row({ ...gate(), calledOff: true }, 'proxy').text).toBe(GATE_TEXT.proxyNone)
  })
  it('one that was caught is never called not caught, also while all is stopped by hand', () => {
    for (const state of ['suspect', 'tampered']) for (const check of ['pass', 'never', 'unknown']) for (const g of [closed('stopped', { proxy: { ...PROXY, state, check } }), gate({ way: 'proxy', proxy: { ...PROXY, state, check } })]) { const t = row(g, 'proxy').text; expect(t).toMatch('Its last check failed'); expect(t).not.toMatch(/Not c/) }
  })
  it('the bridge’s own word for a caught one counts too', () => { expect(gate({ proxy: { ...PROXY, state: 'unproven', check: 'caught' } }).proxy.caught).toBe('tampered') })
  it('changing from one to the other: how to do it without a gap', () => {
    for (const t of [row(gate({ way: 'vpn', hold: VPN }), 'proxy').text, row(gate({ way: 'proxy', proxy: PROXY }), 'hold').text]) expect(t).toMatch('without a gap: stop all torrent traffic')
  })
  it('a proxy that was caught: at one site or at both, and it can be checked again', () => {
    const at = state => closed('proxy-tampered', { proxy: { ...PROXY, state } })
    expect(whyWords(at('suspect'))).toMatch('failed at one site'); expect(whyWords(at('tampered'))).toMatch('The proxy, or a network or program on the way')
    for (const g of [at('suspect'), at('tampered')]) { expect(ids(row(g, 'proxy').acts)).toEqual(['check', 'proxy', 'off']); expect(row(g, 'proxy').text).toMatch(whyWords(g)) }
    expect(ids(row(closed('proxy-down'), 'proxy').acts)).toEqual(['proxy', 'off']); expect(ids(row(closed('stopped', { proxy: { ...PROXY, state: 'tampered' } }), 'proxy').acts)).toEqual(['proxy', 'off'])
    expect(whyWords(closed('proxy-down', { proxy: { ...PROXY, maybeLogin: true } }))).toMatch('may not take this login')
    expect(row(gate({ way: 'proxy', proxy: PROXY }), 'proxy').text).toMatch(GATE_TEXT.proxyForget); expect(row(gate({ way: 'proxy', proxy: { ...PROXY, auth: false } }), 'proxy').text).not.toMatch('login')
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
    for (const why of ['proxy-down', 'proxy-refused', 'proxy-tampered']) { expect(ids(markOf(closed(why)).acts)).toEqual([...(why === 'proxy-tampered' ? ['check'] : []), 'proxy', 'off']); expect(ids(markOf(closed(why, { can: {} })).acts)).toEqual(['off']) }
    expect(ids(markOf(closed('vpn-gone')).acts)).toEqual(['set', 'off']); expect(ids(markOf(closed('retie')).acts)).toEqual(['restart', 'off'])
    expect(markOf(closed('retie', { hold: null }))).toMatchObject({ text: expect.stringMatching('starting again'), acts: [] }) // after "use Mote without it": it does so by itself
    expect(row(gate(), 'without')).toBeUndefined(); expect(row(closed('stopped'), 'without')).toBeUndefined()
  })
  it('a reason this page does not know: closed, with a way out and what that means', () => {
    for (const g of [closed('of-a-newer-bridge', { hold: null }), closed('of-a-newer-bridge', { hold: null, can: { stop: true } }), closed('of-a-newer-bridge', { hold: VPN }), closed('of-a-newer-bridge', { hold: null, proxy: PROXY })]) {
      expect(markOf(g)).toMatchObject({ stopped: true, text: 'Stopped, for a reason this page does not know. Reload the page.', acts: [{ id: 'off', label: 'turn off' }] }); expect(offWords(g)).toBe(GATE_TEXT.offSays)
      const rows = gateModel(g).rows.filter(r => r.text.includes(GATE_TEXT.offSays)); expect(rows).toHaveLength(1); expect(rows[0].k === 'hold' ? rows[0].on && !rows[0].locked : ids(rows[0].acts).includes('off')).toBe(true)
      expect(wasDone('off', g)).toBe(false); expect(askFailed('off', { gate: g }).text).toBe(GATE_TEXT.notDone) // still closed: a press that failed is not taken for done
    }
    const away = closed('of-a-newer-bridge', { editable: false, hold: null }); expect(markOf(away).acts).toEqual([]); expect(gateModel(away).rows.flatMap(r => r.acts)).toEqual([])
    expect(row(closed('of-a-newer-bridge', { hold: null, proxy: PROXY }), 'proxy').text).toMatch('does not know')
  })
  it('the stop by hand offers only to go on; while it looks, nothing', () => {
    expect(ids(markOf(closed('stopped', { hold: VPN })).acts)).toEqual(['go']); expect(markOf(closed('stopped', { can: {} })).acts).toEqual([])
    expect(markOf(closed('starting')).acts).toEqual([])
  })
})

describe('the stop by hand, as the page shows it', () => {
  it('nothing beside a bridge that cannot keep one', () => {
    expect(shownGate(null)).toBeNull(); expect(shownGate(gate({ can: { vpn: true, proxy: true } }))).toBeNull(); expect(shownGate(gate({ way: 'closed', why: 'starting', can: {} }))).toBeNull()
    expect(shownGate(gate())).toMatchObject({ way: 'direct', rev: 1 })
  })
  it('a stop that could not be saved does not promise to last', () => {
    const says = saved => { const g = closed('stopped', { saved }); return [row(g, 'stop').text, markOf(g).text] }
    expect(says(false)).toEqual([GATE_TEXT.stoppedOnce, GATE_TEXT.stoppedOnce]); expect(says(true)[0]).toMatch('also after a restart')
    for (const x of [undefined, null, 1, 'true']) expect(says(x)[0]).toBe(GATE_TEXT.stopped) // the bridge does not say it
    for (const t of [GATE_TEXT.stopped, GATE_TEXT.stoppedOnce, GATE_TEXT.stopSays]) expect(t).not.toMatch('also after a restart')
    expect(row(gate(), 'stop').text).toBe(GATE_TEXT.stopSays); expect(row(gate({ saved: true }), 'stop').text).toBe(GATE_TEXT.stopSaysLasting)
  })
  it('while the bridge does not answer nothing is said to be so', () => {
    for (const g of states) {
      const m = markOf(shownGate(g, false)); if (g.can.stop && markOf(g)) expect(m).toEqual({ word: 'not known', stopped: false, text: GATE_TEXT.notKnown, acts: [] }); else expect(m).toBeNull()
      const rows = gateModel(shownGate(g, false))?.rows ?? []; for (const r of rows) expect(r).toMatchObject({ k: 'stop', text: GATE_TEXT.notKnown, acts: [] })
    }
    expect(closedNow(shownGate(closed('stopped'), false))).toEqual({ word: 'not known', text: GATE_TEXT.notKnown, own: false, known: false }); expect(closedNow(shownGate(gate(), false))).toBeNull()
  })
  it('a stop or a go on that could not be saved: nobody is told what the next start surely does with a stop, and go on can be saved again', () => {
    expect(GATE_TEXT.stoppedOnce).not.toMatch(/they go on\b|until the bridge/)
    const g = gate({ saved: false }); expect(row(g, 'stop')).toMatchObject({ text: GATE_TEXT.goOnce, acts: [{ id: 'saveGo', label: GATE_TEXT.saveAgain }, { id: 'stop' }] }); expect(gateDone('go', g)).toBe(GATE_TEXT.goOnce)
    expect(ids(row(gate({ saved: true }), 'stop').acts)).toEqual(['stop']); expect(gateDone('go', gate({ saved: true }))).toBe(GATE_TEXT.nowOn)
  })
  it('must 2 of the second look: while it is closed nobody is told that torrents go on', () => {
    for (const why of ['vpn-gone', 'proxy-down', 'starting', 'retie', 'unreadable']) { const x = row(closed(why, { saved: false }), 'stop'); expect(x.text, why).toBe(`${GATE_TEXT.lastNotSaved} ${GATE_TEXT.stopSays}`); expect(ids(x.acts), why).toEqual(['stop']) }
  })
  it('what cannot be read may be a stop, a VPN or a proxy, and both sentences say so', () => {
    for (const t of [whyWords(closed('unreadable')), GATE_TEXT.unreadable]) expect(t).toMatch('could not read what was set (a stop, a VPN or a proxy)')
  })
  it('overtaken: by whatever was pressed later, or for a proxy by turning it off', () => {
    const stopped = closed('stopped', { hold: VPN })
    for (const kind of ['go', 'off', 'vpn', 'check']) expect(askFailed(kind, { code: 'overtaken', gate: stopped }).text, kind).toBe('Something else was pressed after that, so this was not done.')
    expect(askFailed('proxy', { code: 'overtaken', gate: gate() }).text).toBe('The proxy was turned off while it was being tried, so it is not used.')
    for (const g of [null, gate({ way: 'vpn', hold: VPN }), gate({ way: 'proxy', proxy: PROXY })]) expect(askFailed('proxy', { code: 'overtaken', gate: g, more: { host: 'other.example.org', port: 1 } }).text).toBe(GATE_TEXT.overtaken) // a VPN or another proxy took its place
  })
  it('turning it off out of a record that cannot be read gives up a stop as well, and says so', () => {
    expect(offWords(closed('unreadable'))).toMatch('also if you had stopped them'); expect(offWords(closed('vpn-gone'))).toBe(GATE_TEXT.offSays); expect(offWords(null)).toBe(GATE_TEXT.offSays)
    expect(row(closed('unreadable', { can: { stop: true }, hold: null }), 'without').text).toBe(GATE_TEXT.offUnread)
  })
  it('what was said of a change that failed goes with the gate it was said of', () => {
    const said = { text: 'x', of: gateKey(gate()) }; expect(stillSaid(said, gate())).toBe('x'); expect(stillSaid(said, gate({ way: 'proxy', proxy: { ...PROXY, checkedAgo: 9 } }))).toBe('')
    for (const g of [closed('stopped'), gate({ rev: 2 }), null]) expect(stillSaid(said, g)).toBe(''); expect(stillSaid(null, gate())).toBe('')
  })
  it('one word for why nothing is fetched', () => {
    expect(closedNow(gate())).toBeNull(); expect(closedNow(null)).toBeNull(); expect(closedNow(closed('stopped'))).toEqual({ word: 'stopped', text: whyWords(closed('stopped')), own: true, known: true })
    expect(closedNow(closed('starting'))).toMatchObject({ word: 'checking', own: false }); expect(closedNow(closed('vpn-gone'))).toMatchObject({ word: 'stopped', own: false })
  })
  it('what came of trying a proxy, by the bridge’s words alone', () => {
    const t = more => triedWords({ answers: 'yes', login: 'ok', check: 'pass', says: 'Buy this', ...more })
    expect(t()).toEqual({ ok: true, text: GATE_TEXT.proxyFine }); expect(t({ check: 'unknown' })).toEqual({ ok: true, text: GATE_TEXT.proxyUnchecked })
    expect(t({ reach: 'web' })).toEqual({ ok: true, text: GATE_TEXT.proxyFine + ' ' + unreached(gate({ way: 'proxy', proxy: { ...PROXY, reach: 'web' } })) }); expect(t({ check: 'unknown', reach: 'nothing' }).text).toMatch(/could not be checked.*connected Mote to nothing/); expect(t({ reach: 'trackers' }).text).toBe(GATE_TEXT.proxyFine)
    const no = [...['no', 'no-name', 'not-allowed', 'not-socks5', 'constructor', undefined].map(answers => t({ answers })), ...['refused', 'needed', 'maybe', 'unknown', undefined].map(login => t({ login })), ...['failed', 'one-failed', 'x', undefined].map(check => t({ check })), triedWords(null), triedWords([])]
    for (const r of no) { expect(r.ok).toBe(false); expect(r.text).toMatch(/^[A-Z].*\.$/); expect(r.text).not.toMatch('Buy') }
    expect(new Set(no.map(r => r.text)).size).toBe(10)
    expect(askFailed('proxy', { code: 'not-stored', gate: gate(), tried: { answers: 'no' } }).text).toBe('Nothing answers there. ' + GATE_TEXT.notUsed)
    expect(codeWords('busy')).toBe(GATE_TEXT.busy); expect(codeWords('toString')).toMatch('no answer about the proxy')
  })
  it('a VPN or a proxy that was asked for: another gate than before has to say so', () => {
    const was = gate(); const to = { host: 'Proxy.example.org', port: '1080', user: 'u' }; const now = gate({ rev: 2, way: 'closed', why: 'starting', proxy: { ...PROXY, state: 'unproven' } })
    expect(wasDone('proxy', now, to)).toBe(true); for (const more of [{ port: '1' }, { host: 'x' }, { user: '' }]) expect(wasDone('proxy', now, { ...to, ...more })).toBe(false)
    expect(askFailed('proxy', { gate: now, was, more: to }).text).toBe(''); expect(askFailed('proxy', { gate: now, was: now, more: to }).text).toBe(GATE_TEXT.unsureProxy); expect(askFailed('proxy', { more: to }).text).toBe(GATE_TEXT.unsureProxy); expect(askFailed('proxy', { gate: now, was, more: to, code: 'busy' }).text).toBe(GATE_TEXT.busy)
    const vpn = gate({ rev: 2, way: 'vpn', hold: VPN }); expect(wasDone('vpn', vpn, { name: 'Tunnel One' })).toBe(true); expect(wasDone('vpn', vpn, { name: 'Two' })).toBe(false); expect(wasDone('vpn', was, { name: 'Tunnel One' })).toBe(false)
    expect(wasDone('check', now)).toBe(true); expect(wasDone('check', was)).toBe(false)
    for (const [code, k] of [['ipv6-only', 'noV4'], ['not-offered', 'notOffered'], ['vpn-off', 'vpnOff'], ['hold-and-proxy', 'either'], ['no-proxy', 'noProxy'], ['bad-body', 'badBody']]) expect(askFailed('vpn', { code, gate: vpn, was, more: { name: 'Tunnel One' } }).text).toBe(GATE_TEXT[k])
  })
  it('what is said when it was done', () => {
    expect([gateDone('stop', closed('stopped')), gateDone('go', gate()), gateDone('off', gate()), gateDone('vpn', gate({ way: 'vpn', hold: VPN })), gateDone('proxy', closed('starting', { proxy: PROXY })), gateDone('check', closed('proxy-tampered')), gateDone('proxy', closed('proxy-tampered'))])
      .toEqual([GATE_TEXT.nowStopped, GATE_TEXT.nowOn, GATE_TEXT.holdOff, 'Torrents and plugin requests now connect only through Tunnel One.', 'Checking the proxy.', GATE_TEXT.checking, GATE_TEXT.checking]) // the check has only begun: the old verdict is no answer
  })
  it('a change that failed: what stands is said, never what was hoped for', () => {
    const open = gate(); const stopped = closed('stopped')
    expect(askFailed('stop', { code: 'not-saved', status: 500, gate: stopped })).toEqual({ text: GATE_TEXT.stoppedOnce, unsaved: true })
    expect(askFailed('stop', { code: 'not-saved', status: 500, gate: open })).toEqual({ text: GATE_TEXT.notSaved, unsaved: false })
    expect(askFailed('stop', { gate: open }).text).toBe(GATE_TEXT.notStopped)
    expect(askFailed('stop').text).toBe(GATE_TEXT.unsureStop); expect(askFailed('go').text).toBe(GATE_TEXT.unsure)
    expect(askFailed('stop', { gate: stopped })).toEqual({ text: '', unsaved: false }) // the answer was lost, the stop was not
    expect(askFailed('go', { code: 'not-saved', status: 500, gate: stopped }).text).toBe(GATE_TEXT.notSaved); expect(askFailed('go', { gate: open }).text).toBe('')
    expect(askFailed('off', { status: 500, gate: closed('vpn-gone') }).text).toBe(GATE_TEXT.notDone); expect(askFailed('off', { gate: open }).text).toBe('')
    for (const [code, k] of [['not-this-computer', 'elsewhere'], ['not-here', 'notHere'], ['not-yet', 'notYet'], ['unreadable', 'unreadable'], ['pairing', 'pairing']]) expect(askFailed('stop', { code, status: 409, gate: open }).text).toBe(GATE_TEXT[k])
    expect(askFailed('stop', { code: 'constructor', status: 400, gate: open }).text).toBe(GATE_TEXT.notStopped)
  })
})

describe('what cannot be read afterwards is not known', () => {
  it('a stop that failed, by any word that does not refuse it', () => {
    for (const code of ['not-saved', '', 'constructor']) expect(askFailed('stop', { code }), code).toEqual({ text: GATE_TEXT.unsureStop, unsaved: false })
    expect(askFailed('go').text).toBe(GATE_TEXT.unsure); expect(askFailed('go', { code: 'not-saved' }).text).toBe(GATE_TEXT.notSaved) // nothing opens then, by the contract
    expect(askFailed('stop', { code: 'not-here' }).text).toBe(GATE_TEXT.notHere)
  })
  it('an answer counts as done only when it says so', () => {
    for (const kind of ['stop', 'go', 'off', 'hint', 'other', 'constructor']) expect(wasDone(kind, null), kind).toBe(false)
    expect([wasDone('stop', closed('stopped')), wasDone('stop', gate()), wasDone('go', gate()), wasDone('go', closed('stopped')), wasDone('off', closed('vpn-gone')), wasDone('off', closed('retie', { hold: null })), wasDone('hint', gate({ hint: true })), wasDone('other', gate())]).toEqual([true, false, true, false, false, true, false, false])
  })
})

describe('the whole gate, asked for when it is another one', () => {
  const made = () => { const s = { asked: 0, moved: 0, answers: [] }; s.w = gateWatch({ ask: () => { s.asked++; return new Promise((resolve, reject) => { s.answers.push({ resolve, reject }) }) }, moved: () => { s.moved++ } }); return s }
  const tick = () => new Promise(resolve => setTimeout(resolve))
  it('never of a bridge that sends no number', async () => {
    const s = made(); for (const x of [undefined, null, {}, 'x', { way: 'direct', why: null, n: 1 }, { rev: -1 }, { rev: '2' }]) s.w.short(x)
    s.w.begin()(undefined); await tick(); expect([s.asked, s.moved, s.w.now()]).toEqual([0, 0, null])
  })
  it('once for each number, and again when it changed under way', async () => {
    const s = made(); s.w.short({ rev: 1 }); s.w.short({ rev: 1 }); s.w.short({ rev: 2 }); expect(s.asked).toBe(1)
    s.answers[0].resolve(raw()); await tick(); expect([s.asked, s.moved, s.w.now().rev]).toEqual([2, 1, 1])
    s.answers[1].resolve(raw({ rev: 2, stop: true, way: 'closed', why: 'stopped' })); await tick(); expect([s.moved, s.w.now().stop]).toEqual([2, true])
    s.w.short({ rev: 2 }); await tick(); expect(s.asked).toBe(2)
    s.w.begin()(raw({ rev: 2, stop: true, way: 'closed', why: 'stopped' })); expect(s.moved).toBe(2) // the same: nothing to draw
    s.w.short({ rev: 3 }); s.answers[2].reject(new Error('no')); await tick(); expect(s.w.now().rev).toBe(2); s.w.short({ rev: 3 }); expect(s.asked).toBe(4)
  })
  const STOP = { way: 'closed', why: 'stopped' }; const full = (rev, more) => raw({ rev, saved: true, ...more }); const how = s => { const g = s.w.now(); return g && [g.way, g.why, g.stop, g.saved].join() }
  it('when the whole gate cannot be had, the stream’s word is shown, both ways, and it goes on asking', async () => {
    for (const [from, to, shown] of [[{ ...STOP, stop: true }, { way: 'direct', why: null }, 'direct,,false,'], [{}, STOP, 'closed,stopped,true,'], [{ way: 'vpn', hold: VPN }, { way: 'closed', why: 'vpn-gone' }, 'closed,vpn-gone,false,']]) {
      const s = made(); s.w.begin()(full(1, from)); s.w.short({ rev: 2, ...to }); s.answers[0].reject(new Error('500')); await tick(); expect(how(s)).toBe(shown)
      s.w.short({ rev: 2, ...to }); expect(s.asked).toBe(2); s.answers[1].reject(new Error('500')); await tick(); s.w.short({ rev: 2, ...to }); expect(s.asked).toBe(3)
      s.w.short({ rev: 3, ...from, way: from.way ?? 'direct', why: from.why ?? null }); expect(how(s).split(',')[0]).toBe(from.way ?? 'direct') // and back, while that request is still out
      s.answers[2].resolve(full(3, from)); await tick(); expect(s.w.now().saved).toBe(true); s.w.short({ rev: 3 }); await tick(); expect(s.asked).toBe(3)
    }
  })
  it('after the stream opened again its first word counts at once, not what stood in the run before', () => {
    for (const [from, to, shown] of [[{ ...STOP, stop: true }, { way: 'direct', why: null }, 'direct,,false,'], [{}, STOP, 'closed,stopped,true,']]) {
      const s = made(); s.w.begin()(full(4, from)); s.w.again(); s.w.short({ rev: 1, ...to }); expect([how(s), s.asked]).toEqual([shown, 1])
    }
  })
  it('nor waits long for a request that hangs', async () => {
    vi.useFakeTimers(); try {
      const s = made(); s.w.begin()(full(1, { ...STOP, stop: true })); s.w.short({ rev: 2, way: 'direct', why: null }); await vi.advanceTimersByTimeAsync(2900); expect(how(s)).toBe('closed,stopped,true,true')
      await vi.advanceTimersByTimeAsync(200); expect(how(s)).toBe('direct,,false,'); s.w.short({ rev: 3, ...STOP }); expect(how(s)).toBe('closed,stopped,true,')
      s.answers[0].resolve(full(2)); await vi.advanceTimersByTimeAsync(0); expect(how(s)).toBe('closed,stopped,true,') // an answer from before the stream's last word does not take it back
      s.answers[1].resolve(full(3, { ...STOP, stop: true })); await vi.advanceTimersByTimeAsync(0); expect(how(s)).toBe('closed,stopped,true,true'); expect(vi.getTimerCount()).toBe(0)
    } finally { vi.useRealTimers() }
  })
  it('without any whole gate it is said how it stands, and nothing can be pressed', async () => {
    const s = made(); s.w.short({ rev: 1, ...STOP }); s.answers[0].reject(new Error('500')); await tick()
    expect(markOf(shownGate(s.w.now()))).toMatchObject({ word: 'stopped', acts: [] }); expect(gateModel(s.w.now())).toBeNull(); s.w.short({ rev: 2, way: 'new' }); expect(how(s)).toBe('closed,stopped,true,')
  })
  it('a stop that could not be saved stays called that until it is lifted or saved', () => {
    const s = made(); const g = { ...STOP, stop: true }; s.w.unsaved(); s.w.begin()(raw({ rev: 1, ...g })); expect(s.w.now().saved).toBe(false); s.w.begin()(raw({ rev: 2, ...g })); expect(s.w.now().saved).toBe(false)
    s.w.begin()(raw({ rev: 3, saved: true, ...g })); expect(s.w.now().saved).toBe(true); s.w.begin()(raw({ rev: 4, ...g })); expect(s.w.now().saved).toBeNull()
    s.w.unsaved(); expect(s.w.now().saved).toBe(false); s.w.begin()(raw({ rev: 5 })); s.w.begin()(raw({ rev: 6, ...g })); expect(s.w.now().saved).toBeNull()
  })
  it('a stop that holds and is not written yet is not called unsaved; one that stays so is', async () => {
    vi.useFakeTimers()
    try {
      const moved = vi.fn(); let g = raw({ rev: 2, way: 'closed', why: 'stopped', stop: true, saved: false }); const w = gateWatch({ ask: async () => g, moved }); const say = async () => { w.short({ way: g.way, why: g.why, n: 1, rev: g.rev, set: true }); await vi.advanceTimersByTimeAsync(0) }
      const text = () => row(w.now(), 'stop').text
      await say(); expect(w.now().stop).toBe(true); expect(text()).toBe(GATE_TEXT.stopped); await vi.advanceTimersByTimeAsync(2000)
      g = { ...g, rev: 3, saved: true }; await say(); expect(text()).toBe(GATE_TEXT.stoppedLasting); await vi.advanceTimersByTimeAsync(9000); expect(text()).toBe(GATE_TEXT.stoppedLasting) // saved: nothing comes after it
      g = { ...g, rev: 4, saved: false }; await say(); await vi.advanceTimersByTimeAsync(2900); expect(text()).toBe(GATE_TEXT.stopped); await vi.advanceTimersByTimeAsync(200); expect(text()).toBe(GATE_TEXT.stoppedOnce)
      g = { ...g, rev: 5 }; await say(); expect(text()).toBe(GATE_TEXT.stoppedOnce) // it does not go back
      const take = w.begin(); take(raw({ rev: 6, saved: true })); w.begin()(raw({ rev: 7, saved: false }), true); expect(text()).toBe(GATE_TEXT.goOnce) // the bridge's own answer to go on is no moment in between
      w.lost(); await vi.advanceTimersByTimeAsync(9000); expect(w.now()).toBeNull()
    } finally { vi.useRealTimers() }
  })
  it('one this page does not understand is asked for once', async () => {
    const s = made(); s.w.short({ rev: 5 }); s.answers[0].resolve(raw({ v: 2, rev: 5 })); await tick(); s.w.short({ rev: 5 }); await tick(); expect([s.asked, s.w.now()]).toEqual([1, null])
  })
  it('an answer from before the last one, or of the connection before, is not taken', async () => {
    const s = made(); const early = s.w.begin(); s.w.begin()(raw({ rev: 4, stop: true })); early(raw({ rev: 3 })); expect(s.w.now().rev).toBe(4)
    const old = s.w.begin(); s.w.again(); old(raw({ rev: 9 })); expect(s.w.now().rev).toBe(4) // still shown
    s.w.short({ rev: 4 }); expect(s.asked).toBe(1) // another run may have come to the same number
    s.w.lost(); expect(s.w.now()).toBeNull(); s.answers[0].resolve(raw({ rev: 4 })); await tick(); expect(s.w.now()).toBeNull(); const { moved } = s; s.w.lost(); expect(s.moved).toBe(moved)
  })
})

describe('what the page sends', () => {
  it('exactly the bodies the bridge takes', () => {
    expect(askBody('stop')).toEqual({ body: { stop: true } }); expect(askBody('go')).toEqual({ body: { stop: false } }); expect(askBody('off')).toEqual({ body: { off: true } }); expect(askBody('hint')).toEqual({ body: { hint: false } }); expect(askBody('check')).toEqual({ body: { again: true } })
    expect(askBody('vpn', { id: 'a1', name: 'x' })).toEqual({ body: { vpn: { id: 'a1' } } })
    expect(askBody('proxy', { host: ' proxy.example.org ', port: '1080' })).toEqual({ body: { proxy: { host: 'proxy.example.org', port: 1080 }, by: 'owner' } })
    expect(askBody('proxy', { host: '127.0.0.1', port: 9050, user: 'u', pass: 'p@ss:/ü' })).toEqual({ body: { proxy: { host: '127.0.0.1', port: 9050, user: 'u', pass: 'p@ss:/ü' }, by: 'owner' } })
  })
  it('and nothing else', () => {
    for (const x of [['vpn'], ['vpn', { id: 'Tunnel One' }], ['vpn', { id: 1 }], ['direct'], [undefined]]) expect(askBody(...x)).toEqual({ error: expect.any(String) })
    const at = { host: 'proxy.example.org', port: 1080 }
    for (const more of [{ host: '' }, { host: undefined }, { host: 'socks5://x' }, { port: 0 }, { port: 65536 }, { port: '1e3' }, { port: '' }, { user: 'a\nb' }, { user: 'x'.repeat(256) }, { user: 'u', pass: 'ü'.repeat(128) }, { pass: 'secret' }, { user: 'u' }, { user: 'u', pass: '' }, { user: 1 }, { user: '"'.repeat(255), pass: '\\'.repeat(255) }]) {
      const r = askBody('proxy', { ...at, ...more })
      expect(Object.keys(r), JSON.stringify(more)).toEqual(['error']); expect(r.error).not.toMatch('secret')
    }
  })
  it('a proxy is an address or a name alone', () => {
    for (const ok of ['127.0.0.1', '10.0.0.1', 'localhost', 'proxy-nl.example.org', 'a'.repeat(63) + '.org']) expect(proxyHostOk(ok), ok).toBe(true)
    for (const bad of ['', ' ', 'my_proxy.lan', '_a.org', 'a_.org', 'a-.org', 'a'.repeat(64) + '.org', 'a b', 'a/b', 'u@h', 'h:1080', '::1', '[::1]', '127.1', '1.2.3.256', '01.2.3.4', '2130706433', '0x7f000001', 'a.0x7f', 'a..b', '-a.org', 'a.org.', 'é.org', 'x'.repeat(254), 7, null]) expect(proxyHostOk(bad), String(bad)).toBe(false)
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
  const HELD = { way: 'vpn', why: null, n: 2 }; const OPEN = { way: 'direct', why: null, n: 3, rev: 3, set: true }

  it('a bridge of today writes nothing', async () => {
    const urls = []; vi.stubGlobal('fetch', async url => { urls.push(new URL(url).pathname.split('/').pop()); return new Response(JSON.stringify(answer)) })
    says({}); says({ _lib: 3, ['c'.repeat(40)]: { peers: 1 } }); answer = { version: '0.10.2', settings: {} }; await bridge.info(); await bridge.state()
    expect([bridge.held(), moved, [...store.keys()]]).toEqual([false, 0, ['mote:bridge']]); expect([urls, bridge.gateNow(), bridge.neverSet()]).toEqual([['bridge', 'state'], null, false])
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
    expect(moved).toBe(13) // eight for what this browser remembers, five for another gate to draw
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
    says({ _gate: { ...OPEN, set: false } }); expect(bridge.neverSet()).toBe(false); store.set('mote:bridge', JSON.stringify(mine)); expect(bridge.neverSet()).toBe(true)
  })
  it('a change: the bridge’s answer is the gate from then on; without one it is read afresh', async () => {
    const said = []; const reply = { put: [200, raw({ rev: 2, way: 'closed', why: 'stopped', stop: true })], get: [200, raw()] }
    vi.stubGlobal('fetch', async (url, init) => { const put = init?.method === 'PUT'; said.push((put ? 'PUT ' + init.body : 'GET') + ' ' + new URL(url).pathname.split('/').pop()); const [status, x] = reply[put ? 'put' : 'get']; if (!status) throw new TypeError('gone'); return new Response(JSON.stringify(x), { status }) })
    expect(await bridge.askGate('stop')).toMatchObject({ text: '', unsaved: false, gate: { stop: true } }); expect(said).toEqual(['PUT {"stop":true} gate']); expect([bridge.held(), bridge.gateNow().stop]).toEqual([true, true])
    reply.put = [500, { error: 'not-saved' }]; reply.get = [200, raw({ rev: 3 })]
    expect(await bridge.askGate('stop')).toMatchObject({ text: GATE_TEXT.notSaved, unsaved: false }); expect(said.slice(1)).toEqual(['PUT {"stop":true} gate', 'GET gate']); expect([bridge.held(), bridge.gateNow().stop]).toEqual([false, false])
    reply.put = [502, 'oops']; reply.get = [0]; expect((await bridge.askGate('go')).text).toBe(GATE_TEXT.unsure); expect(bridge.gateNow().rev).toBe(3)
    reply.put = [0]; expect((await bridge.askGate('stop')).text).toBe(GATE_TEXT.unsureStop)
  })
  const STOPPED = more => raw({ rev: 2, way: 'closed', why: 'stopped', stop: true, ...more })
  it('an older bridge at the same address: nothing the one before it said is shown any more', async () => {
    for (const was of [STOPPED(), raw({ rev: 2, way: 'vpn', hold: VPN })]) for (const by of ['state', 'stream']) {
      answer = { gate: was }; await bridge.info(); expect(bridge.gateNow().way).toBe(was.way)
      made[0].onerror(); made[0].onopen(); const before = moved
      if (by === 'state') { answer = { torrents: [] }; await bridge.state(); expect(bridge.knowsNoGate()).toBe(true) } else says({ _lib: 3 })
      expect([bridge.gateNow(), moved > before]).toEqual([null, true])
    }
  })
  it('a go on that fails too leaves the stop that could not be saved called that', async () => {
    let put; let get; vi.stubGlobal('fetch', async (url, init) => { const [status, x] = init?.method === 'PUT' ? put : get; return new Response(JSON.stringify(x), { status }) })
    put = [500, { error: 'not-saved' }]; get = [200, STOPPED()]; expect(await bridge.askGate('stop')).toMatchObject({ text: GATE_TEXT.stoppedOnce, unsaved: true })
    expect((await bridge.askGate('go')).text).toBe(GATE_TEXT.notSaved); expect(gateModel(bridge.gateNow()).rows.find(r => r.k === 'stop').text).toBe(GATE_TEXT.stoppedOnce)
  })
  it('a 200 that does not say it was done is not believed', async () => {
    let get; vi.stubGlobal('fetch', async (url, init) => init?.method === 'PUT' ? new Response('{}') : new Response(JSON.stringify(get[1]), { status: get[0] }))
    get = [200, raw()]; expect((await bridge.askGate('stop')).text).toBe(GATE_TEXT.notStopped); get = [500, {}]; expect((await bridge.askGate('stop')).text).toBe(GATE_TEXT.unsureStop); get = [200, STOPPED()]; expect((await bridge.askGate('stop')).text).toBe('')
  })
  it('the page is told when the bridge stops answering, and when it is back', async () => {
    answer = { gate: STOPPED() }; await bridge.info(); let before = moved; made[0].onerror(); expect([bridge.alive(), moved > before]).toEqual([false, true]); before = moved; made[0].onopen(); expect([bridge.alive() || (says({ _gate: { way: 'closed', why: 'stopped', n: 1, rev: 2, set: true } }), bridge.alive()), moved > before]).toEqual([true, true])
  })
  it('the stream’s number asks for the whole gate; a bridge in which nothing was ever set asks the owner', async () => {
    store.set(GATE_KEY, '1'); answer = raw({ rev: 7, set: false }); says({ _gate: { way: 'direct', why: null, n: 1, rev: 7, set: false } }); await vi.waitFor(() => expect(bridge.gateNow()?.rev).toBe(7))
    expect([bridge.held(), bridge.neverSet()]).toEqual([true, true]); says({ _gate: { way: 'closed', why: 'stopped', n: 2, rev: 7, set: true } }); expect(bridge.neverSet()).toBe(false)
  })
  it('a proxy: tried by POST, used by PUT; what is wrong in the form is never sent, and a refusal is said in words', async () => {
    const said = []; let reply = [200, { answers: 'yes', login: 'ok', check: 'pass', says: 'x' }]; const to = { host: 'proxy.example.org', port: '1080', user: 'u', pass: 'pw' }
    vi.stubGlobal('fetch', async (url, init) => { const m = init?.method || 'GET'; said.push([m, new URL(url).pathname.split('/').slice(2).join('/'), init?.body]); const [status, x] = m === 'GET' ? [200, raw()] : reply; return new Response(JSON.stringify(x), { status }) })
    const body = JSON.stringify({ proxy: { host: 'proxy.example.org', port: 1080, user: 'u', pass: 'pw' }, by: 'owner' })
    expect(await bridge.tryProxy(to)).toEqual({ ok: true, text: GATE_TEXT.proxyFine }); expect(said).toEqual([['POST', 'gate/test', body]])
    for (const f of [bridge.tryProxy, x => bridge.askGate('proxy', x)]) expect((await f({ ...to, pass: '' })).text).toMatch('both a name and a password')
    expect(said.length).toBe(1)
    reply = [429, { error: 'busy' }]; expect(await bridge.tryProxy(to)).toEqual({ ok: false, text: GATE_TEXT.busy })
    reply = [422, { error: 'not-stored', answers: 'yes', login: 'refused', check: 'unknown' }]; expect((await bridge.askGate('proxy', to)).text).toBe('The proxy did not take this login. ' + GATE_TEXT.notUsed); expect(said.at(-2)).toEqual(['PUT', 'gate', body])
    reply = [200, raw({ rev: 2, way: 'closed', why: 'starting', proxy: { ...PROXY, state: 'unproven' } })]; expect((await bridge.askGate('proxy', to)).text).toBe(''); expect(bridge.held()).toBe(true); expect(JSON.stringify(bridge.gateNow())).not.toMatch('pw')
  })
  it('must 3: what is said comes from the change’s own answer, also when the page asked for the gate meanwhile', async () => {
    let put; const now = raw({ rev: 2, way: 'closed', why: 'starting', proxy: { ...PROXY, state: 'unproven' } })
    vi.stubGlobal('fetch', async (url, init) => init?.method === 'PUT' ? new Promise(resolve => { put = () => resolve(new Response(JSON.stringify(now))) }) : new Response(JSON.stringify(new URL(url).pathname.endsWith('/bridge') ? { gate: raw() } : raw())))
    await bridge.info(); const ask = bridge.askGate('proxy', { host: PROXY.host, port: 1080, user: 'u', pass: 'p' }); await bridge.info(); says({ _gate: { way: 'direct', why: null, n: 1, rev: 1, set: true } }); expect(bridge.gateNow().way).toBe('direct')
    put(); const r = await ask; expect(r.text).toBe(''); expect(gateDone('proxy', r.gate)).toBe('Checking the proxy.'); expect(bridge.gateNow()).toMatchObject({ way: 'closed', why: 'starting', rev: 2 }) // and it counts, overtaken or not
    expect(APP).toMatch('toast([gateDone(kind, r.gate), doneBut(kind, r.gate)]')
  })
  it('must 1 of the second look: no request waits for another in the browser’s cache, and a stop waits for no other press', async () => {
    const said = []; vi.stubGlobal('fetch', async (url, init) => { said.push([init?.method || 'GET', init?.cache]); return new Response(JSON.stringify(raw())) })
    await bridge.askGate('off'); await bridge.readGate(); await bridge.info(); await bridge.tryProxy({ host: 'proxy.example.org', port: 1 }); expect(said).toEqual([['PUT', 'no-store'], ['GET', 'no-store'], ['GET', 'no-store'], ['POST', 'no-store']])
    const app = APP; expect(app).toMatch('if (mustWait(id, GT) || secondClick(ev)) return'); expect(app).toMatch('if (mustWait(kind, GT)) return')
    expect(mustWait('stop', { busy: 1 })).toBe(false); expect(mustWait('stop', { busy: 1, stopping: true })).toBe(true) // one stop at a time
    for (const id of ['go', 'off', 'vpn', 'proxy']) { expect(mustWait(id, { busy: 1 })).toBe(true); expect(mustWait(id, { busy: 0 })).toBe(false) }
  })
  it('which connections there are comes from /gate alone, and stays until it is read again', async () => {
    answer = raw(); await bridge.readGate(); expect(bridge.gateNow().offer).toHaveLength(1)
    answer = { gate: raw({ offer: undefined }) }; await bridge.info(); expect(bridge.gateNow().offer).toHaveLength(1)
    answer = raw({ offer: [] }); await bridge.readGate(); expect(bridge.gateNow().offer).toEqual([])
  })
  it('an answer to the pairing before does not count', async () => {
    answer = { gate: raw({ stop: true }) }; const late = bridge.info(); bridge.forgetPairing(); await late; expect(bridge.held()).toBe(false)
  })
})

describe('proxies that are known', () => {
  it('one that nobody has tried with Mote is not shown', () => {
    expect(shownPresets()).toEqual([]); expect(shownPresets([{ id: 'a', confirmed: true }, { id: 'b' }, { id: 'c', confirmed: 'yes' }]).map(p => p.id)).toEqual(['a'])
  })
  it('each can be sent as it is', () => { for (const p of PRESETS) expect(askBody('proxy', p)).toEqual({ body: { proxy: { host: p.host, port: p.port }, by: 'owner' } }) })
})

describe('where it is used', () => {
  it('only a whole answer and the owner\'s press take the mark away', () => {
    const src = SRC; const count = (f, re) => (src[f].match(re) || []).length; const having = re => Object.keys(src).filter(f => re.test(src[f]))
    expect(having(/mote:gate/)).toEqual(['gate.js']); expect(having(/\bGATE_KEY\b/)).toEqual(['bridge.js', 'gate.js']); expect(having(/\bgateMemory\(/)).toEqual(['bridge.js'])
    expect(count('bridge.js', /\bGATE_KEY\b/g)).toBe(2) // the import, and what another tab wrote
    expect(count('bridge.js', /\bgate\.drop\(/g)).toBe(1); expect(count('bridge.js', /\bgate\.hear\(/g)).toBe(1); expect(having(/localStorage\.clear\(/)).toEqual([])
    expect(having(/\bdropGate\b/)).toEqual(['app.js', 'bridge.js', 'engine.js']); expect(count('app.js', /\bdropGate\b/g)).toBe(1); expect(count('engine.js', /\bdropGate\b/g)).toBe(1); expect(count('bridge.js', /\bdropGate\b/g)).toBe(1)
    const from = src['app.js'].indexOf('function goWithout ('); expect(src['app.js'].slice(from, src['app.js'].indexOf('\n}\n', from))).toMatch(/run: \(\) => \{ engine\.dropGate\(\)/)
  })
  it('nothing in the page asks for a plugin past it, and one place makes the client', () => {
    const app = APP; const part = (from, to) => { const i = app.indexOf(from); expect(i, from).toBeGreaterThan(0); return app.slice(i, app.indexOf(to, i)) }
    expect(part('function pluginDeps ()', 'lib: {')).toContain('fetch: goDirect }')
    expect(part('function fillPluginImages', '\n}\n')).not.toMatch(/(?<!Plugins\.)\bfetch\(/)
    expect(part('async function repoFetch', '\n}\n')).toContain('await (loop ? fetch : goDirect)(url')
    expect(part('async function repoFetch', '\n}\n')).not.toMatch(/(?<!Plugins\.)\bfetch\(/)
    const files = readdirSync('js').filter(f => f.endsWith('.js'))
    expect(files.filter(f => SRC[f].includes('new WebTorrent('))).toEqual(['engine.js'])
  })
  it('no remote and no plugin code has it', () => {
    const src = f => readFileSync(f, 'utf8')
    const files = [...readdirSync('js').filter(f => /^(plugin|pad)-/.test(f)).map(f => 'js/' + f), 'remote/remote.js']
    expect(files.length).toBeGreaterThan(20)
    for (const f of files) expect(src(f), f).not.toMatch(/['"][./]*(js\/)?gate\.js['"]/)
  })
})

describe('the choice that is open, and the reminder’s fields', () => {
  const open = more => gate({ way: 'closed', why: 'choose', set: false, ...more })
  it('a bridge that sends none of the new fields gives the same object as before', () => {
    expect('remind' in gate()).toBe(false); expect('look' in gate().can).toBe(false)
    expect('look' in gate({ can: { ...ALL, look: true } }).can).toBe(false)
  })
  it('remind and can.look are passed on, checked', () => {
    expect(gate({ remind: { age: 5, n: 1, never: false }, can: { ...ALL, look: false } })).toMatchObject({ remind: { age: 5, n: 1, never: false }, can: { look: false } })
    expect(gate({ remind: { age: '5', n: -1, never: 0 } }).remind).toEqual({ age: null, n: null, never: null })
    expect('remind' in gate({ remind: 'no' })).toBe(false)
  })
  it('this browser holds back while it is open, also though nothing was ever set; go on without lifts it', () => {
    for (const x of [raw({ way: 'closed', why: 'choose', set: false }), { way: 'closed', why: 'choose', n: 1, set: false }, { way: 'closed', why: 'choose' }]) expect(holdSeen(x)).toBe('set')
    const kept = new Map()
    const m = gateMemory({ getItem: k => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v), removeItem: k => kept.delete(k) })
    m.hear(raw({ way: 'closed', why: 'choose', set: false })); expect(m.on()).toBe(true)
    m.hear(raw()); expect(m.on()).toBe(false)
  })
  it('is said as not chosen, with one button that opens the choice', () => {
    expect(open().why).toBe('choose')
    expect(markOf(open())).toEqual({ word: 'not chosen', stopped: false, text: 'Nothing is loaded yet. Choose how torrents connect.', acts: [{ id: 'choose', label: 'choose' }] })
    expect(markOf(open({ editable: false }))).toMatchObject({ text: 'This has to be chosen on the computer Mote runs on.', acts: [] })
    expect(closedNow(open())).toMatchObject({ word: 'waiting', own: false })
    expect(row(open(), 'choose')).toMatchObject({ label: 'How torrents connect', acts: [{ id: 'choose' }] })
    expect(row(open(), 'hold').text).not.toContain(GATE_TEXT.holdOff)
    expect(row(gate(), 'choose')).toBeUndefined()
    expect(row(gate(), 'hold').text).toContain(GATE_TEXT.holdOff)
  })
  it('go on without is done only when the choice is gone', () => {
    expect(wasDone('off', gate())).toBe(true)
    expect(wasDone('off', open())).toBe(false)
  })
  it('never and again', () => {
    expect(askBody('never')).toEqual({ body: { hint: 'never' } }); expect(askBody('again')).toEqual({ body: { hint: 'again' } })
    const off = gate({ remind: { age: 1, n: 1, never: true } }); const on = gate({ remind: { age: 1, n: 1, never: false } })
    expect([wasDone('never', off), wasDone('never', on), wasDone('never', gate())]).toEqual([true, false, false])
    expect([wasDone('again', on), wasDone('again', off), wasDone('again', gate())]).toEqual([true, false, false])
  })
})
