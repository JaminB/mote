import { readFileSync } from 'node:fs'
import { describe, it, expect, vi } from 'vitest'
import { gateOf, GATE_TEXT } from '../js/gate.js'
import { WEEK, MONTH, WAIT_MS, MOST_MS, choiceWaits, PROTECT_TEXT, choiceModel, notHere, atPress, pendingPress, waitingPress, checkingWords, beingProved, UNHEARD_MS, reminderOf, remindWords, remindRow, DAY, shownLately, atMost, HINT_MS } from '../js/protect.js'

const CAN = { stop: true, vpn: true, proxy: true, why: null }
const ONE = { id: 'a1', name: 'Tunnel One', kind: 'tunnel' }
const TWO = { id: 'a2', name: 'Tunnel Two', kind: 'tunnel' }
const V6 = { id: 'a3', name: 'Six Only', kind: 'tunnel', usable: false }
const WIFI = { id: 'a4', name: 'Home', kind: 'wifi' }; const CABLE = { id: 'a5', name: 'Cable', kind: 'wired' }
const raw = (more = {}) => ({ v: 1, can: CAN, editable: true, way: 'direct', why: null, n: 1, rev: 1, set: false, stop: false, hold: null, proxy: null, offer: [ONE], ...more })
const gate = (more, after) => ({ ...gateOf({ gate: raw(more) }), ...after })
const choose = (more, after) => gate({ way: 'closed', why: 'choose', ...more }, after)
const android = { ...CAN, vpn: false, why: 'android' }
const remind = (more = {}) => ({ age: WEEK, n: 0, never: false, ...more })
const direct = (more, after) => gate({ remind: remind(), ...more }, after)
const rowOf = (g, id) => choiceModel(g).rows.find(r => r.id === id)

describe('the choice', () => {
  it('opens from “this mote” also while torrents are stopped by hand, and only with nothing set', () => {
    const stopped = { way: 'closed', why: 'stopped', stop: true }
    for (const g of [direct(), gate(stopped)]) expect(choiceModel(g, { remind: 'row' }).rows.map(r => [r.id, r.state])).toEqual([['vpn', 'ready'], ['proxy', 'form'], ['off', 'ready']])
    const proxy = { host: 'proxy.example.org', port: 1080 }
    for (const g of [null, choose(), gate({ ...stopped, proxy }), gate({ ...stopped, editable: false }), gate(stopped, { silent: true }), gate({ way: 'closed', why: 'proxy-down', proxy })]) expect(choiceModel(g, { remind: 'row' })).toBeNull()
  })
  it('three rows, in order, nothing preselected, one line', () => {
    const m = choiceModel(choose())
    expect(m.line).toBe('A torrent is loaded from other people’s computers. They, and the servers that help find them, can see this computer’s internet address.')
    expect(m.rows.map(r => [r.id, r.label, r.state])).toEqual([['vpn', 'set up a VPN', 'ready'], ['proxy', 'use a proxy', 'form'], ['off', 'go on without', 'ready']])
    expect(m.canClose).toBe(true)
    expect(m.rows.some(r => 'on' in r || 'checked' in r || 'selected' in r)).toBe(false)
    expect(m.head).toBeUndefined()
    expect(rowOf(choose(), 'off').follows).toBe('They see this computer’s own address.')
    expect(rowOf(choose(), 'proxy').follows).toBe('A proxy is another computer that passes torrents on. Fewer torrents start this way. Its owner can see what passes, and the way there is not encrypted.')
    expect(rowOf(choose(), 'vpn').follows).toBe('A VPN shows them its own address instead. Torrents connect only through Tunnel One, and stop when it is off. Mote cannot check what the VPN does with them.')
  })
  it.each([
    ['one tunnel is held to at once', { offer: [ONE] }, 'ready', /only through Tunnel One/],
    ['one unusable beside it changes nothing', { offer: [ONE, V6] }, 'ready', /Tunnel One/],
    ['a tunnel and Wi-Fi are chosen from', { offer: [ONE, WIFI] }, 'choose', GATE_TEXT.choose],
    ['Wi-Fi alone is no VPN', { offer: [WIFI] }, 'waiting', PROTECT_TEXT.noVpn],
    ['Wi-Fi and a cable are none', { offer: [WIFI, CABLE] }, 'waiting', PROTECT_TEXT.noVpn],
    ['nor is what the bridge cannot tell, a mesh, or a kind of a later bridge', { offer: ['other', 'mesh', 'of-later'].map((kind, i) => ({ ...WIFI, id: 'b' + i, kind })) }, 'waiting', PROTECT_TEXT.noVpn],
    ['but chosen from where a VPN probably runs', { offer: [{ ...WIFI, kind: 'mesh' }], vpn: 'likely' }, 'choose', GATE_TEXT.choose],
    ['a tunnel that cannot be used, beside Wi-Fi', { offer: [V6, WIFI] }, 'waiting', GATE_TEXT.noV4],
    ['two are chosen from', { offer: [ONE, TWO] }, 'choose', GATE_TEXT.choose],
    ['none', { offer: [] }, 'waiting', 'Mote sees no VPN on this computer. Turn it on, Mote looks again.'],
    ['IPv6 only', { offer: [V6] }, 'waiting', GATE_TEXT.noV4],
    ['not looked yet', { offer: undefined }, 'looking', '']
  ])('VPN row: %s', (_, more, state, follows) => {
    const r = rowOf(choose(more), 'vpn')
    expect(r.state).toBe(state)
    if (follows instanceof RegExp) expect(r.follows).toMatch(follows); else expect(r.follows).toBe(follows)
    expect(r.press?.id).toBe(state === 'ready' ? 'a1' : undefined)
    // the second way, to the list: only where there is a connection to hold to and the row does not lead there itself
    expect(r.also).toBe(state === 'waiting' && more.offer.some(o => o.usable !== false) ? 'choose a connection yourself' : undefined)
  })
  it('without can.vpn no VPN row; on Android a sentence in its place; without can.proxy no proxy row', () => {
    const ids = g => choiceModel(g).rows.map(r => r.id)
    expect(ids(choose({ can: { ...CAN, vpn: false } }))).toEqual(['proxy', 'off'])
    expect(rowOf(choose({ can: android }), 'vpn')).toEqual({ id: 'vpn', label: PROTECT_TEXT.vpn, follows: GATE_TEXT.android, state: 'say' })
    expect(ids(choose({ can: { ...CAN, proxy: false } }))).toEqual(['vpn', 'off'])
  })
  it('the first run has the block only while the choice is open', () => {
    expect(choiceModel(choose(), { first: true })).toMatchObject({ head: 'How torrents connect' })
    expect(choiceModel(gate(), { first: true })).toBeNull()
  })
  it.each([
    ['beside an older bridge', null],
    ['open gate', gate()],
    ['stopped', gate({ way: 'closed', why: 'stopped', stop: true })],
    ['another device', choose({ editable: false })],
    ['the bridge is silent', choose({}, { silent: true })],
    ['only the short form', choose({}, { brief: true })]
  ])('no choice: %s', (_, g) => { expect(choiceModel(g)).toBeNull() })
  it('a remote and another device are told where', () => {
    const where = 'This has to be chosen on the computer Mote runs on.'
    expect(notHere(choose({ editable: false }))).toBe(where)
    expect(notHere(choose(), { remote: true })).toBe(where)
    expect(notHere(choose())).toBe('')
    for (const g of [null, gate({ editable: false }), choose({ editable: false }, { brief: true })]) expect(notHere(g)).toBe('')
  })
})

describe('a press that meets the choice', () => {
  it('the torrent’s page says that it waits, with the button only where one can choose', () => {
    expect(choiceWaits(choose())).toEqual({ text: 'Waiting: choose first how torrents connect.', choose: true })
    expect(choiceWaits(choose({ editable: false }))).toEqual({ text: 'This has to be chosen on the computer Mote runs on.', choose: false })
    for (const g of [null, gate(), gate({ way: 'closed', why: 'stopped', stop: true }), choose({}, { brief: true }), choose({}, { silent: true })]) expect(choiceWaits(g)).toBeNull()
  })
  it.each([
    ['by hand', choose(), { byHand: true }, 'sheet'],
    ['not by hand (a plugin, a restore)', choose(), {}, null],
    ['no sheet while the first run is shown', choose(), { byHand: true, firstRun: true }, 'wait'],
    ['another device', choose({ editable: false }), { byHand: true }, 'told'],
    ['a remote', choose(), { remote: true }, 'told'],
    ['chosen in the first run: no sheet ever', gate(), { byHand: true }, null],
    ['beside an older bridge', null, { byHand: true }, null]
  ])('%s', (_, g, how, want) => {
    expect(atPress(g, how)).toBe(want)
  })
  it('closing sends nothing, and the next press asks again', () => {
    expect(choiceModel(choose()).canClose).toBe(true)
    const w = waitingPress(); w.keep('play', 0); w.drop()
    expect(w.look(gate(), 1)).toEqual({ act: 'drop' })
    expect(atPress(choose(), { byHand: true })).toBe('sheet')
  })
})

describe('the press that waits', () => {
  const vpn = gate({ way: 'vpn', hold: { kind: 'vpn', name: 'Tunnel One' } })
  const proxy = gate({ way: 'proxy', proxy: { host: 'proxy.example.org', port: 1080 } })
  const starting = gate({ way: 'closed', why: 'starting' })
  const retie = gate({ way: 'closed', why: 'retie' })
  it.each([['off', [gate()]], ['vpn', [vpn]], ['proxy, after a restart', [choose(), starting, retie, null, choose({}, { silent: true }), starting, proxy]]])('%s: done once', (_, reads) => {
    const w = waitingPress(); w.keep('play', 0)
    for (const g of reads.slice(0, -1)) expect(w.look(g, 1000)).toEqual({ act: 'wait' })
    expect(w.look(reads.at(-1), 2000)).toEqual({ act: 'again', press: 'play' })
    expect(w.look(reads.at(-1), 2001)).toEqual({ act: 'drop' })
  })
  it('closed for another reason says why, and drops it', () => {
    const w = waitingPress(); w.keep('play', 0)
    expect(w.look(gate({ way: 'closed', why: 'stopped', stop: true }), 1)).toEqual({ act: 'say', text: 'You stopped all torrent traffic and plugin requests.' })
    expect(w.look(gate(), 2)).toEqual({ act: 'drop' })
  })
  it('a restart to hold to a VPN is another reason', () => {
    expect(pendingPress.due(pendingPress.keep('play', 0), gate({ way: 'closed', why: 'retie', hold: { kind: 'vpn', name: 'Tunnel One' } }), 1)).toBe('say')
  })
  it('after two minutes it is dropped, also with a clock set back', () => {
    const kept = pendingPress.keep('play', 1000)
    expect(pendingPress.due(kept, gate(), 1000 + WAIT_MS)).toBe('again')
    expect(pendingPress.due(kept, gate(), 1001 + WAIT_MS)).toBe('drop')
    expect(pendingPress.due(kept, choose(), 1001 + WAIT_MS)).toBe('drop')
    expect(pendingPress.due(kept, gate(), 999)).toBe('drop')
    expect(pendingPress.due(null, gate(), 0)).toBe('drop')
    expect(WAIT_MS).toBe(2 * 60 * 1000)
  })
  const held = () => { const w = waitingPress(); w.keep('play', 0); w.hold(true, 1000); return w }
  it('the two minutes do not run while the choice is on the screen or a proxy is tried', () => {
    expect(held().look(gate(), 5 * 60000)).toEqual({ act: 'again', press: 'play' })
    const w = held()
    expect(w.look(choose(), 5 * 60000)).toEqual({ act: 'wait' })
    w.hold(true, 5 * 60000); w.hold(false, 6 * 60000) // the last of them ends here
    w.hold(false, 7 * 60000) // and a later look does not start them anew
    expect(w.look(choose(), 6 * 60000 + WAIT_MS)).toEqual({ act: 'wait' })
    expect(w.look(gate(), 6 * 60000 + WAIT_MS + 1)).toEqual({ act: 'drop' })
  })
  it('never held, they run from the press', () => {
    const w = waitingPress(); w.keep('play', 0); w.hold(false, WAIT_MS)
    expect(w.look(gate(), WAIT_MS + 1)).toEqual({ act: 'drop' })
  })
  it('ten minutes at most in all, held or not', () => {
    expect(held().look(gate(), MOST_MS)).toEqual({ act: 'again', press: 'play' })
    expect(held().look(gate(), MOST_MS + 1)).toEqual({ act: 'drop' })
    const w = held(); w.hold(false, MOST_MS - 1000)
    expect(w.look(gate(), MOST_MS + 1)).toEqual({ act: 'drop' })
    expect(MOST_MS).toBe(10 * 60 * 1000)
  })
  it('holding nothing is nothing', () => { const w = waitingPress(); w.hold(true, 0); expect(w.look(gate(), 1)).toEqual({ act: 'drop' }) })
  it('only the newest press waits', () => {
    const w = waitingPress(); w.keep('first', 0); w.keep('second', 1)
    expect(w.look(gate(), 2)).toEqual({ act: 'again', press: 'second' })
  })
})

describe('a press on the VPN row that finds none', () => {
  it.each([
    ['looking, none before', { offer: [] }, 'looking', 'Looking…'],
    ['looked and found none', { offer: [] }, 'looked', 'Still no VPN on this computer. Connect it in its own program; Mote looks again.'],
    ['looked and found one it cannot use', { offer: [V6] }, 'looked', GATE_TEXT.noV4],
    ['not asked yet, looking', { offer: undefined }, 'looking', 'Looking…'],
    ['not asked yet', { offer: undefined }, 'looked', ''],
    ['one came', { offer: [ONE] }, 'looked', /Tunnel One/]
  ])('%s', (_, more, asked, want) => {
    const follows = choiceModel(choose(more), { asked }).rows[0].follows
    if (want instanceof RegExp) expect(follows).toMatch(want); else expect(follows).toBe(want)
  })
})

describe('which press waits, and for how long', () => {
  const open = choose()
  const starting = gate({ way: 'closed', why: 'starting', proxy: { host: 'proxy.example.org', port: 1080 } })
  const retie = gate({ way: 'closed', why: 'retie' })
  const proxy = gate({ way: 'proxy', proxy: { host: 'proxy.example.org', port: 1080 } })
  const tried = choose({}, { trying: true })
  const step = {
    press: (w, [name, page = '#/']) => w.keep(name, 0, page),
    page: (w, page) => w.turned(page),
    sheet: (w, g) => w.settle(g, { open: true }, 0),
    trying: (w, g) => w.settle(g, { tried: true }, 0),
    closed: (w, g) => w.settle(g, {}, 0), // the sheet closed, or a try ended, and nothing of the choice is left
    heard: (w, g) => w.look(g, 0)
  }
  const after = steps => {
    const w = waitingPress()
    const done = steps.map(([what, arg]) => step[what](w, arg)).filter(r => r?.act === 'again').map(r => r.press)
    return { w, done }
  }
  it.each([
    ['a press, then the choice', [['press', ['A']], ['sheet', open], ['heard', proxy]], ['A']],
    ['another page drops it', [['press', ['A']], ['sheet', open], ['page', '#/settings'], ['heard', proxy]], []],
    ['the same page keeps it', [['press', ['A', '#/t/x']], ['page', '#/t/x'], ['heard', proxy]], ['A']],
    ['Back with the sheet open', [['press', ['A', '#/t/x']], ['page', '#/'], ['heard', proxy]], []],
    ['a second press takes its place', [['press', ['A']], ['press', ['B']], ['heard', proxy]], ['B']],
    ['a second press while the proxy is checked', [['press', ['A']], ['heard', open], ['heard', starting], ['press', ['B']], ['heard', proxy]], ['B']],
    ['a try that ends well', [['press', ['A']], ['trying', tried], ['heard', starting], ['closed', starting], ['heard', retie], ['heard', null], ['heard', proxy]], ['A']],
    ['a try that fails with the form open', [['press', ['A']], ['trying', tried], ['sheet', open], ['heard', proxy]], ['A']],
    ['a try that fails with nothing open', [['press', ['A']], ['trying', tried], ['closed', open], ['heard', proxy]], []],
    ['the sheet closed', [['press', ['A']], ['sheet', open], ['closed', open], ['heard', proxy]], []],
    ['chosen elsewhere with the sheet open', [['press', ['A']], ['sheet', open], ['heard', proxy]], ['A']],
    ['chosen elsewhere after the sheet closed', [['press', ['A']], ['closed', open], ['heard', gate()]], []],
    ['closed while the bridge is silent says nothing about the choice', [['press', ['A']], ['closed', choose({}, { silent: true })], ['heard', proxy]], ['A']]
  ])('%s', (_, steps, want) => { expect(after(steps).done).toEqual(want) })

  it('is proved only after the choice was seen open: an existing user’s proxy check holds nothing', () => {
    expect(after([['heard', starting]]).w.coming(starting, 0)).toBe(false)
    for (const g of [starting, retie, tried]) expect(after([['heard', open], ['heard', g]]).w.coming(g, 0)).toBe(true)
    expect(after([['heard', open], ['heard', starting], ['heard', null]]).w.coming(starting, 0)).toBe(true) // the new run
    for (const g of [null, open, proxy, choose({}, { silent: true })]) expect(after([['heard', open]]).w.coming(g, 0)).toBe(false) // a bridge that is only away
    for (const g of [null, { ...starting, silent: true }, { ...open, silent: true }]) expect(after([['heard', open], ['heard', starting]]).w.coming(g, 0)).toBe(true) // the restart of the proof
    expect(after([['heard', choose({ editable: false })], ['heard', starting]]).w.coming(starting, 0)).toBe(false) // another device
    for (const end of [proxy, gate({ way: 'closed', why: 'proxy-down' })]) expect(after([['heard', open], ['heard', end]]).w.coming(starting, 0)).toBe(false)
  })
  it('says that it checks once for each check', () => {
    const { w } = after([['heard', open], ['heard', starting]])
    expect([w.sayOnce(), w.sayOnce()]).toEqual([true, false])
    w.look(retie, 0); w.look(null, 0)
    expect(w.sayOnce()).toBe(false)
    w.look(open, 0) // it failed
    expect(w.sayOnce()).toBe(true)
    w.look(proxy, 0)
    expect(w.sayOnce()).toBe(true)
  })
  it('what a press meets then', () => {
    expect(atPress(starting, { byHand: true, coming: true })).toBe('checking')
    expect(atPress(tried, { byHand: true, coming: true })).toBe('checking')
    expect(atPress(starting, { coming: true })).toBe('quiet')
    expect(atPress(starting, { byHand: true, coming: true, remote: true })).toBeNull()
    expect(atPress(null, { byHand: true, coming: true })).toBe('checking')
    expect(atPress(null, { byHand: true, coming: true, remote: true })).toBeNull()
    expect(atPress(starting, { byHand: true })).toBeNull()
    expect(checkingWords(starting)).toBe('Checking the proxy.')
    expect(checkingWords(tried)).toBe('Checking the proxy.')
    expect(checkingWords(null)).toBe('Checking the proxy.')
    expect(checkingWords(gate({ way: 'closed', why: 'starting', hold: { kind: 'vpn', name: 'Tunnel One' } }))).toBe('Looking at your VPN.')
  })
})

describe('a bridge that does not come back from the restart', () => {
  const open = choose()
  const starting = gate({ way: 'closed', why: 'starting' })
  const proxy = gate({ way: 'proxy', proxy: { host: 'proxy.example.org', port: 1080 } })
  const away = { ...starting, silent: true }
  // chosen, being proved, a press waits, and the bridge was last heard at 1000
  const gone = g => {
    const w = waitingPress()
    w.look(open, 0); w.look(starting, 500); w.keep('play', 900, '#/'); w.look(g, 1000)
    return w
  }
  it.each([['silent', away], ['not heard at all', null]])('%s: waited for one minute', (_, g) => {
    expect(UNHEARD_MS).toBe(60000)
    expect(gone(g).coming(g, 1000 + 59000)).toBe(true)
    expect(gone(g).coming(g, 1000 + 61000)).toBe(false)
    expect(gone(g).coming(g, 999)).toBe(false) // the clock was set back
  })
  it('the waiting press ends with it: back later, nothing starts', () => {
    expect(gone(away).look(proxy, 1000 + 59000)).toEqual({ act: 'again', press: 'play' })
    const w = gone(away)
    expect(w.look(proxy, 1000 + 75000)).toEqual({ act: 'drop' })
    const x = gone(null)
    x.coming(null, 1000 + 61000)
    expect(x.look(starting, 1000 + 62000)).toEqual({ act: 'drop' })
    expect(x.coming(starting, 1000 + 62000)).toBe(false) // not taken up again without the choice
  })
  it('is counted from the last gate that was heard, not from the first one lost', () => {
    const w = gone(away)
    w.look(starting, 40000); w.look(away, 50000)
    expect(w.coming(away, 109000)).toBe(true)
    expect(w.coming(away, 111000)).toBe(false)
  })
  it('a connected bridge without a gate ends it at once', () => {
    const w = gone(null)
    expect(w.coming(null, 1001, true)).toBe(false)
    expect(w.coming(null, 1002)).toBe(false)
    expect(gone(null).look(null, 1001, true)).toEqual({ act: 'drop' })
  })
  it('says which gate is being proved', () => {
    expect([starting, gate({ way: 'closed', why: 'retie' })].map(beingProved)).toEqual([true, true])
    for (const g of [null, open, proxy, away, gate({ way: 'closed', why: 'stopped', stop: true })]) expect(beingProved(g)).toBe(false)
  })
})

describe('the reminder', () => {
  const at = (g, more) => reminderOf({ gate: g, byHand: true, ...more })
  const due = { kind: 'remind', android: false }
  const aged = (age, n = 0, never = false) => direct({}, { remind: { age, n, never } })
  it('the times', () => { expect([WEEK, MONTH]).toEqual([604800, 2592000]) })
  it.each([
    ['held', gate({ way: 'vpn', hold: { kind: 'vpn', name: 'Tunnel One' } }, { remind: remind() })],
    ['proxy', gate({ way: 'proxy', proxy: { host: 'proxy.example.org', port: 1080 } }, { remind: remind() })],
    ['a hold on an answer that says direct', direct({ hold: { kind: 'vpn', name: 'Tunnel One' } })],
    ['a proxy on an answer that says direct', direct({ proxy: { host: 'proxy.example.org', port: 1080 } })],
    ['closed', gate({ way: 'closed', why: 'stopped', stop: true }, { remind: remind() })],
    ['the choice is open', choose({}, { remind: remind() })],
    ['a VPN running', direct({ vpn: 'likely' })],
    ['too early after a choice (6 days)', aged(6 * 86400)],
    ['a second short of the week', aged(WEEK - 1)],
    ['too early after a reminder (29 days)', aged(29 * 86400, 1)],
    ['never', aged(MONTH, 0, true)],
    ['never is not said', direct({}, { remind: { age: MONTH, n: 0 } })],
    ['a clock set back: age 0', aged(0)],
    ['an age that is no number', aged('9999999')],
    ['NaN', aged(NaN)],
    ['no remind (an older bridge)', gate()],
    ['another device', direct({ editable: false })],
    ['nothing to offer', direct({ can: { stop: true } })],
    ['the bridge is silent', direct({}, { silent: true })],
    ['only the short form', direct({}, { brief: true })],
    ['no gate', null]
  ])('none: %s', (_, g) => { expect(at(g)).toBeNull() })
  it.each([
    ['due (7 days)', aged(WEEK)],
    ['due after a reminder (30 days)', aged(30 * 86400, 1)],
    ['a VPN not seen', direct({ vpn: 'unknown' })],
    ['only a proxy can be offered', direct({ can: { ...CAN, vpn: false } })],
    ['only a VPN can be offered', direct({ can: { ...CAN, proxy: false } })]
  ])('due: %s', (_, g) => { expect(at(g)).toEqual(due) })
  it.each([
    ['not by hand', { byHand: false }],
    ['playing', { playing: true }],
    ['a remote', { remote: true }]
  ])('none: %s', (_, more) => {
    expect(at(direct())).toEqual(due)
    expect(at(direct(), more)).toBeNull()
  })
  it('a press that says nothing is not by hand', () => { expect(reminderOf({ gate: direct() })).toBeNull() })
  it('Android: says that it cannot see, by either sign', () => {
    expect(at(direct({ can: android }))).toEqual({ kind: 'remind', android: true })
    expect(at(direct({}, { can: { vpn: false, proxy: true, look: false } }))).toEqual({ kind: 'remind', android: true })
    expect(remindWords({ android: true }).text).toBe(`${GATE_TEXT.advice} Mote cannot see on Android whether a VPN is on.`)
    expect(remindWords({ android: false }).text).toBe(GATE_TEXT.advice)
    expect(remindWords(due).acts.map(a => [a.id, a.label])).toEqual([['ways', 'what can be done'], ['hint', 'not now'], ['never', 'don’t remind me']])
  })
  it('its sheet has the same three choices, where torrents go out directly and nowhere else', () => {
    expect(choiceModel(direct(), { remind: true }).rows.map(r => r.id)).toEqual(['vpn', 'proxy', 'off'])
    expect(choiceModel(direct({ editable: false }), { remind: true })).toBeNull()
    for (const g of [null, choose(), direct({ hold: { kind: 'vpn', name: 'Tunnel One' } }), gate({ way: 'proxy', proxy: { host: 'proxy.example.org', port: 1080 } }), gate({ way: 'closed', why: 'stopped', stop: true }), direct({}, { silent: true }), direct({}, { brief: true })]) expect(choiceModel(g, { remind: true })).toBeNull()
    expect(choiceModel(direct())).toBeNull()
  })
  it('the settings row undoes never, and only never', () => {
    expect(remindRow(aged(0, 0, true))).toMatchObject({ label: 'remind me about a VPN or proxy', acts: [{ id: 'again' }] })
    for (const g of [null, aged(0), gate(), direct({ editable: false }, { remind: remind({ never: true }) })]) expect(remindRow(g)).toBeNull()
  })
})

describe('a line nobody answers: once a day', () => {
  const now = 1800000000000
  it.each([
    ['never drawn here', null],
    ['nothing said', undefined],
    ['what is kept is no number', 'yesterday'],
    ['a day ago', String(now - DAY)],
    ['long ago', String(now - 40 * DAY)],
    ['the clock was set back a day', String(now + DAY)],
    ['the clock was set back years', String(now + 1000 * DAY)],
    ['without an end', 'Infinity']
  ])('it may come: %s', (_, last) => { expect(shownLately(last, now)).toBe(false) })
  it.each([
    ['just now', String(now)],
    ['an hour ago', String(now - 3600000)],
    ['a millisecond short of a day', String(now - DAY + 1)],
    ['the clock was corrected a little', String(now + 5000)]
  ])('not yet: %s', (_, last) => { expect(shownLately(last, now)).toBe(true) })
  it('a day is a day', () => { expect(DAY).toBe(86400000) })
})

describe('waiting for the reminder’s answer', () => {
  const run = async (p, ms) => {
    vi.useFakeTimers()
    try {
      let done = false; const w = atMost(p, HINT_MS).then(v => { done = true; return v })
      await vi.advanceTimersByTimeAsync(ms)
      return { done, w, timers: vi.getTimerCount() }
    } finally { vi.useRealTimers() }
  }
  it('2 s at most', () => { expect(HINT_MS).toBe(2000) })
  it('an answer that hangs is waited for that long and no longer', async () => {
    expect((await run(new Promise(() => {}), HINT_MS - 1)).done).toBe(false)
    expect((await run(new Promise(() => {}), HINT_MS)).done).toBe(true)
  })
  it.each([['an answer', () => Promise.resolve({ text: '' })], ['a rejected one', () => Promise.reject(new Error('gone'))]])('%s ends the wait at once, and never fails it', async (_, p) => {
    const r = await run(p(), 0)
    expect(r).toMatchObject({ done: true, timers: 0 })
    await expect(r.w).resolves.toBeUndefined()
  })
})

describe('the reminder in the page', () => {
  const app = readFileSync('js/app.js', 'utf8')
  it('opening "what can be done" answers it, and a choice in the sheet is sent after that answer', () => {
    expect(app).toMatch("const answered = atMost(engine.askGate('hint'), HINT_MS).then(() => { if (PT.answered === answered) PT.answered = null })")
    expect(app).toMatch(/await PT\.answered[^\n]*\n {2}const r = await engine\.askGate\(kind, more\)/)
  })
  it('only what chooses a way waits for it: never the stop, never "go on"', () => {
    expect(app).toMatch("if (['off', 'vpn', 'proxy'].includes(kind)) await PT.answered")
    expect(app.match(/await PT\.answered/g)).toHaveLength(1)
  })
  it('the time it was drawn is kept in this browser alone, and asked before it comes again', () => {
    expect(app).toMatch("if (show === 'advice') keepReminded()")
    expect(app).toMatch('shownLately(reminded(), Date.now())) return')
    expect(app).toMatch("const REMINDED = 'mote:reminded'")
    expect(app).not.toMatch(/setPref\(REMINDED/)
  })
  it('it is not drawn while a film is open, and is looked at again when the player opens and closes', () => {
    expect(app).toMatch('reminderOf({ gate: gateHere(), byHand: true, playing: !theater.hidden })')
    expect(app).toMatch(/theater\.hidden = false\n {2}drawGateNote\(\)/)
    expect(app).toMatch(/S\.video = null; moteSaid = null\n {2}drawGateNote\(\)/)
  })
})

it('no text promises anything', () => {
  const all = [PROTECT_TEXT, ...[{ offer: [ONE] }, { offer: [] }, { offer: [V6] }, { offer: [ONE, TWO] }, { can: android }].map(m => choiceModel(choose(m), { first: true })), remindWords({ android: true })]
  expect(JSON.stringify(all)).not.toMatch(/safe|anonym|protected/i)
})
