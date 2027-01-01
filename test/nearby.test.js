import { describe, it, expect } from 'vitest'
import { stepText } from '../js/otherstep.js'
import './intl.js'
import {
  checkNearby, checkFound, checkOut, nearbyLine, nearbyRows, outWords, emptyLine, pairLine, blockedLine, promptOf,
  seenLine, pressOk, PRESS_AFTER, answerError, askError, searchDue, newest, SEARCH, TEXT, TRIES, answerBody, confirmOf, confirmBody, typeDigits, mergeFound, mergeHeard
} from '../js/nearby.js'

const A = 'aaaaaaaaaaaaaaaa'; const B = 'bbbbbbbbbbbbbbbb'
const request = (over = {}) => ({ rid: 'a1b2c3d4', name: 'anna-laptop', ip: '192.168.1.33', code: '4827', left: 500, clash: false, ...over })
const ask = (over = {}) => ({ id: '00000001', bid: A, name: 'DESK-PC', addr: '192.168.1.20:6683', code: '4827', state: 'wait', left: 500, remote: null, ...over })
const answer = (over = {}) => ({
  available: true,
  name: 'DESK-PC',
  visible: true,
  asks: true,
  net: { here: '192.168.1.0/24', allowed: true },
  port: true,
  held: 0,
  pairs: [{ pid: 'p3f9c0a6', name: 'anna-laptop', ip: '192.168.1.33', made: 5, used: 9, from: '100.101.102.103' }],
  blocked: [{ bid: B, name: 'x', at: 7 }],
  asking: [request()],
  out: [ask()],
  ...over
})
const model = over => checkNearby(answer(over))

describe('checkNearby', () => {
  it('reads which play link made a pair, whether it was acknowledged (0.10), and whether it offers the other direction (0.11)', () => {
    const pair = over => checkNearby({ available: true, pairs: [{ pid: 'p3f9c0a6', name: 'Den', ip: '100.101.102.103', made: 5, used: null, stream: true, ...over }] }).pairs[0]
    expect(pair({ via: 'k0123abc', new: true })).toMatchObject({ via: 'k0123abc', isNew: true, ip: '100.101.102.103' })
    expect(pair({ via: null, new: false })).toMatchObject({ via: null, isNew: false })
    expect([true, 1, undefined].map(back => pair({ back }).back)).toEqual([true, false, false])
    expect(pair({ via: '<b>', new: 1 })).toMatchObject({ via: null, isNew: false })
    expect(pairLine({ ...pair({ via: 'k0123abc' }), made: 1797616100 }, 1797616200)).toMatch(/^100\.101\.102\.103 · came with a code /)
  })
  it('reads what the bridge says', () => {
    expect(model()).toEqual({
      name: 'DESK-PC',
      visible: true,
      asks: true,
      here: true,
      allowed: true,
      elsewhere: false,
      kept: false,
      router: false,
      port: true,
      held: 0,
      lends: false,
      timed: false,
      left: null,
      search: null,
      pairs: [{ pid: 'p3f9c0a6', name: 'anna-laptop', ip: '192.168.1.33', made: 5, used: 9, from: '100.101.102.103', stream: false, via: null, isNew: false, back: false, fetch: false, fetchAsk: false, fetchRoom: null }],
      blocked: [{ bid: B, name: 'x', at: 7 }],
      asking: [{ rid: 'a1b2c3d4', name: 'anna-laptop', ip: '192.168.1.33', code: '4827', clash: false, both: false }],
      bothWays: false,
      confirm: [],
      returning: [],
      out: [{ id: '00000001', bid: A, name: 'DESK-PC', addr: '192.168.1.20:6683', code: '4827', state: 'wait', remote: null }]
    })
  })
  it('reads whether a pair may stream, and whether this bridge lends at all (0.9)', () => {
    const p = { pid: 'p3f9c0a6', name: 'anna-laptop', ip: '192.168.1.33', made: 5 }
    expect(model({ lends: true, pairs: [{ ...p, stream: true }] })).toMatchObject({ lends: true, pairs: [{ stream: true }] })
    for (const v of [1, 'true', null, undefined]) {
      expect(model({ lends: v, pairs: [{ ...p, stream: v }] })).toMatchObject({ lends: false, pairs: [{ stream: false }] })
    }
  })
  it('is null for a bridge that does not do this', () => {
    for (const v of [null, 7, [], {}, { available: false }, JSON.parse('{"__proto__":{"available":true}}')]) expect(checkNearby(v)).toBe(null)
  })
  it('stands anything missing or odd', () => {
    expect(checkNearby({ available: true })).toEqual({ name: '', visible: false, asks: false, here: false, allowed: false, elsewhere: false, kept: false, router: false, port: false, held: 0, lends: false, timed: false, left: null, search: null, pairs: [], blocked: [], asking: [], out: [], bothWays: false, confirm: [], returning: [] })
    expect(model({ name: 7, net: [], held: -1, visible: 1, pairs: {}, blocked: 'x' })).toMatchObject({ name: '', here: false, held: 0, visible: false, pairs: [], blocked: [] })
  })
  it('leaves out requests it could not show honestly', () => {
    const bad = [null, 7, request({ rid: '../x' }), request({ code: '48' }), request({ code: 4827 }), request({ ip: '203.0.113.7' }), request({ ip: null })]
    expect(model({ asking: bad.slice(0, 4) }).asking).toEqual([])
    expect(model({ asking: bad.slice(3) }).asking).toEqual([])
    expect(model({ asking: Array.from({ length: 9 }, () => request()) }).asking).toHaveLength(4)
    expect(model({ pairs: [{ pid: 'x' }], blocked: [{ bid: 'x' }], out: [ask({ id: 'x' }), ask({ bid: 'x' }), ask({ addr: 'evil.example:1' }), ask({ addr: '203.0.113.7:6683' })] })).toMatchObject({ pairs: [], blocked: [], out: [] })
  })
  it('cleans names and falls back to the address', () => {
    expect(model({ asking: [request({ name: 'an\u202ena\u200b' })] }).asking[0].name).toBe('anna')
    expect(model({ asking: [request({ name: '\u200b' })] }).asking[0].name).toBe('192.168.1.33')
    expect(model({ asking: [request({ name: null })] }).asking[0].name).toBe('192.168.1.33')
    expect(model({ asking: [request({ name: 'x'.repeat(5000) })] }).asking[0].name).toHaveLength(32)
    expect(model({ blocked: [{ bid: B }] }).blocked[0]).toEqual({ bid: B, name: 'unknown', at: 0 })
  })
})

describe('searches and asks', () => {
  it('reads what a search found', () => {
    const f = { bid: A, name: 'DESK-PC', addr: '192.168.1.20:6683', known: null }
    expect(checkFound({ found: [f, { ...f, bid: 'x' }, { ...f, addr: '203.0.113.7:6683' }, { ...f, known: '../' }] })).toEqual([f, f])
    expect(checkFound({ found: Array.from({ length: 40 }, () => f) })).toHaveLength(16)
    expect(checkFound({ found: [{ ...f, name: '', known: 'a1b2c3d4' }] })).toEqual([{ ...f, name: '192.168.1.20', known: 'a1b2c3d4' }])
    for (const v of [null, [], {}, { found: 7 }]) expect(checkFound(v)).toEqual([])
  })
  it('reads the answer to an ask', () => {
    expect(checkOut(ask())).toMatchObject({ id: '00000001', state: 'wait', code: '4827' })
    expect(checkOut(ask({ state: 'surprise', code: 'x' }))).toMatchObject({ state: 'bad', code: null })
    expect(checkOut(null)).toBe(null)
    expect(checkOut({})).toBe(null)
  })
  it.each([
    ['wait', 'Type 4827 on DESK-PC', 'cancel'],
    ['no', 'DESK-PC said no.', null],
    ['off', 'DESK-PC isn’t taking requests right now.', 'ask'],
    ['timeout', 'No answer from DESK-PC.', 'ask'],
    ['silent', 'DESK-PC stopped answering.', 'ask'],
    ['gone', 'DESK-PC restarted.', 'ask'],
    ['busy', 'DESK-PC has too many requests right now. Try again in a few minutes.', 'ask'],
    ['full', 'This bridge already remembers 8 others. Remove one first.', 'ask'],
    ['error', 'This bridge could not save the connection.', 'ask'],
    ['bad', 'DESK-PC sent an answer this page cannot read.', 'ask']
  ])('%s: %s', (state, text, act) => {
    const w = outWords({ state, name: 'DESK-PC', code: '4827' })
    expect(w).toMatchObject({ text, act })
    expect(w.note).toBe('')
    const step = { wait: 'if a code shows, check it matches and press “allow”', off: 'devices, sharing, press “take requests”', timeout: 'open Mote, then ask again from here' }[state]
    expect((w.steps || []).map(stepText)).toEqual(step ? [`On DESK-PC: ${step}.`] : [])
  })
  it('shows no code before there is one', () => expect(outWords({ state: 'wait', name: 'x', code: null })).toEqual({ text: 'Asking x…', note: '', act: 'cancel' }))

  it.each([
    [409, 'this bridge already remembers 8 others; remove one first', 'remembers 8 others. Remove one'],
    [409, 'turned off in the bridge settings', 'turned off in this bridge’s settings'],
    [429, 'x', 'Two bridges are being asked already'],
    [404, 'x', 'DESK-PC is not on this network any more.'],
    [500, 'disk full', 'disk full'],
    [0, '', 'did not answer']
  ])('asking failed %s %s', (s, e, words) => expect(askError(s, e, 'DESK-PC').text).toContain(words))
  it('looks anew when the search is out of date', () => {
    expect(askError(404).again).toBe(true)
    expect(askError(429).again).toBe(undefined)
  })
})

describe('seenLine: can others find this computer', () => {
  const on = { available: true, on: true }
  const near = over => checkNearby({ available: true, visible: false, asks: true, port: true, left: null, net: { here: '192.168.1.0/24', allowed: false }, ...over })
  const line = (over, more) => seenLine(near(over), { share: on, ...more })
  it('offers to be visible for 10 minutes, and only by a press', () => {
    expect(line({})).toMatchObject({ text: 'Others cannot find this computer.', acts: [{ label: 'make visible for 10 minutes', change: { here: true, for: 600 } }] })
  })
  it('says the time left while visible, with hide', () => {
    const seen = { visible: true, net: { here: '192.168.1.0/24', allowed: true } }
    expect(line({ ...seen, left: 481 })).toMatchObject({ text: 'Others can find this computer for 9 more min.', acts: [{ label: 'hide', change: { visible: false } }] })
    expect(line(seen).text).toBe('Others can find this computer.')
  })
  it('offers to be found at home for good only where the router is known, and says when it is so (0.12)', () => {
    const net = more => ({ net: { here: '192.168.1.0/24', allowed: false, ...more } })
    expect(line(net({ router: true }))).toEqual({
      text: 'Others cannot find this computer.',
      note: 'Found here from then on, and on no other network.',
      acts: [{ label: 'let my home network find it', change: { here: true } }, { label: 'make visible for 10 minutes', change: { here: true, for: 600 } }]
    })
    expect(line(net({ router: 'yes' })).acts).toHaveLength(1)
    expect(line(net({ router: true }), { lan: true }).acts).toEqual([])
    const kept = { visible: true, ...net({ router: true, allowed: true, kept: true }) }
    expect(line(kept)).toEqual({ text: 'Your home network can find this computer.', note: '', acts: [{ label: 'hide', change: { visible: false } }] })
    // kept elsewhere: here nobody finds it
    expect(line({ visible: true, ...net({ router: true }) }).acts.map(a => a.label)).toEqual(['let my home network find it', 'make visible for 10 minutes'])
  })
  it('says visible elsewhere only, and offers both', () => {
    expect(line({ visible: true, net: { here: '192.168.1.0/24', allowed: false, elsewhere: true } }).acts.map(a => a.label)).toEqual(['make visible for 10 minutes', 'hide'])
  })
  it('turns sharing on only by its own press, and says whom that lets in again', () => {
    expect(line({}, { share: { available: true, on: false }, back: 'This turns sharing on again, also for Desk.' }))
      .toEqual({ text: 'Others cannot find this computer: sharing is off.', note: 'This turns sharing on again, also for Desk.', acts: [{ id: 'share', label: 'turn sharing on' }] })
  })
  it('offers sharing before any word about the port: without sharing no port is open', () => {
    expect(line({ port: false }, { share: { available: true, on: false } }).acts).toMatchObject([{ id: 'share' }])
    expect(line({ port: false, net: {} }).text).toBe('This computer is on no home network now.')
    expect(line({ port: false }, { share: { available: true, on: false, wanted: true, waiting: 'port' } }).text).toBe('Others cannot find this computer yet: sharing has not started.')
  })
  it('gives the other reasons it cannot be found', () => {
    expect(line({ port: false }).acts).toEqual([])
    expect(line({ net: {} })).toMatchObject({ text: 'This computer is on no home network now.', acts: [] })
    expect(line({ asks: false }).acts).toMatchObject([{ label: 'take requests', change: { asks: true } }])
  })
  it('presses nothing from a page that is not on this computer', () => {
    for (const share of [on, { available: true, on: false }]) expect(line({}, { share, lan: true }).acts).toEqual([])
  })
  it('says nothing where it cannot tell, or cannot be done', () => {
    expect(seenLine(null, { share: on })).toBe(null)
    expect(seenLine(near({}), { share: null })).toBe(null)
    expect(seenLine(near({}), { share: { available: false } })).toBe(null)
    expect(seenLine(checkNearby({ available: true }), { share: on })).toBe(null) // before 0.11: no time
  })
  it('reads the time left', () => {
    expect([near({ left: 5 }).left, near({ left: -1 }).left, near({ left: 'x' }).left]).toEqual([5, null, null])
  })
})

describe('nearbyRows', () => {
  it('keeps the linked ones when the search is off, whatever it found before', () => {
    const remotes = [{ id: 'a1b2c3d4', name: 'Den', addr: '192.168.1.40:6683' }]
    const found = [{ bid: A, name: 'Den', addr: '192.168.1.40:6683', known: 'a1b2c3d4' }]
    expect(nearbyRows({ remotes, found, off: true })).toMatchObject([{ linked: true, id: 'a1b2c3d4' }])
  })
  it('shows a linked Mote that no search found, as already connected', () => {
    const remotes = [{ id: 'a1b2c3d4', name: 'Den', addr: '192.168.1.40:6683' }]
    expect(nearbyRows({ remotes })).toEqual([{ bid: null, linked: true, name: 'Den', addr: '192.168.1.40', state: 'known', text: 'already connected', note: '', act: 'open', id: 'a1b2c3d4' }])
    expect(nearbyRows({ remotes, revoked: new Set(['a1b2c3d4']) })).toEqual([])
    const found = [{ bid: A, name: 'Den', addr: '192.168.1.40:6683', known: null }]
    expect(nearbyRows({ remotes, found })).toHaveLength(1)
    expect(nearbyRows({ remotes, found: [{ ...found[0], addr: '192.168.1.41:6683', known: 'a1b2c3d4' }] })).toHaveLength(1)
    // one being asked has its own row
    expect(nearbyRows({ remotes, out: [checkOut(ask({ addr: '192.168.1.40:6683' }))] })).toHaveLength(1)
  })
  const found = [{ bid: A, name: 'DESK-PC', addr: '192.168.1.20:6683', known: null }]
  const row = over => nearbyRows({ found, ...over })
  it('offers to ask', () => {
    expect(row()).toEqual([{ bid: A, name: 'DESK-PC', addr: '192.168.1.20', state: 'found', text: '', note: '', act: 'ask', id: null }])
    expect(nearbyRows({})).toEqual([])
  })
  it('opens one that is connected, by its id or a link to its address', () => {
    const remotes = [{ id: 'a1b2c3d4', addr: '192.168.1.20:6683' }]
    expect(row({ remotes })[0]).toMatchObject({ state: 'known', text: 'already connected', act: 'open', id: 'a1b2c3d4' })
    const moved = [{ id: 'a1b2c3d4', addr: '192.168.1.9:6683' }]
    expect(row({ remotes: moved })[0].act).toBe('ask')
    expect(nearbyRows({ found: [{ ...found[0], known: 'a1b2c3d4' }], remotes: moved })[0].act).toBe('open')
    expect(nearbyRows({ found: [{ ...found[0], known: 'a1b2c3d4' }] })[0].act).toBe('ask') // removed since
    expect(row({ remotes, revoked: new Set(['a1b2c3d4']) })[0].act).toBe('ask') // it no longer lets us in
  })
  it('follows an ask, also when the last search missed the bridge', () => {
    expect(row({ starting: A })[0]).toMatchObject({ state: 'wait', text: 'Asking DESK-PC…', act: null })
    const out = [checkOut(ask())]
    expect(row({ out })[0]).toMatchObject({ state: 'wait', act: 'cancel', id: '00000001' })
    expect(nearbyRows({ out })).toHaveLength(1)
    expect(nearbyRows({ out: [checkOut(ask({ state: 'no' }))] })).toEqual([])
    expect(row({ out: [checkOut(ask({ state: 'timeout' }))] })[0]).toMatchObject({ state: 'timeout', act: 'ask', id: null })
    expect(row({ out: [checkOut(ask({ state: 'yes', remote: 'a1b2c3d4' }))] })[0].state).toBe('found')
  })
  it('goes by an ask that waits, then the connection, then how an ask ended', () => {
    const remotes = [{ id: 'a1b2c3d4', addr: '192.168.1.20:6683' }]
    const out = state => [checkOut(ask({ state }))]
    expect(row({ remotes, out: out('wait') })[0]).toMatchObject({ state: 'wait', act: 'cancel' })
    for (const st of ['no', 'off', 'timeout', 'silent', 'gone', 'busy', 'bad', 'full', 'error']) {
      expect(row({ remotes, out: out(st) })[0]).toMatchObject({ state: 'known', act: 'open', id: 'a1b2c3d4' })
      expect(row({ remotes, out: out(st), revoked: new Set(['a1b2c3d4']) })[0].state).toBe(st)
    }
  })
  it('says it looks, and what to do when two searches found nothing', () => {
    expect(emptyLine(0, 0)).toBe(TEXT.looking)
    expect(emptyLine(0, 1)).toBe(TEXT.looking)
    expect(emptyLine(0, 2)).toBe(TEXT.nothing)
    expect(emptyLine(1, 2)).toBe('')
    expect(TEXT.onlyBridges).toBe('Only devices running the bridge on this network appear here; it does not look over Tailscale. A phone without the bridge is paired under') // app.js adds the link: remotes
    expect(TEXT.qr).toContain('A phone without the bridge cannot use this code: pair it here, under devices, then remotes.')
  })
})

describe('newest', () => {
  // each read waits until the test answers it
  const reads = () => {
    const open = []
    return { open, get: () => new Promise((resolve, reject) => open.push({ resolve, reject })) }
  }
  const settle = () => new Promise(resolve => setTimeout(resolve))
  it('shares a read under way, and reads again later', async () => {
    const r = reads(); const n = newest(r.get)
    const a = n.load(); const b = n.load()
    expect(r.open).toHaveLength(1)
    r.open[0].resolve('one')
    expect([await a, await b]).toEqual(['one', 'one'])
    n.load()
    expect(r.open).toHaveLength(2)
  })
  it('throws away what was read before a change, also a failure', async () => {
    const r = reads(); const n = newest(r.get)
    const got = n.load()
    expect(await n.after(Promise.resolve('answered'))).toBe('answered')
    r.open[0].resolve('request still there')
    await settle()
    n.changed()
    r.open[1].reject(new Error('old'))
    await settle()
    r.open[2].resolve('request gone')
    expect(await got).toBe('request gone')
    expect(r.open).toHaveLength(3)
  })
  it('passes on failures, and a failed change counts too', async () => {
    const r = reads(); const n = newest(r.get)
    const got = n.load()
    await expect(n.after(Promise.reject(new Error('404')))).rejects.toThrow('404')
    r.open[0].resolve('old')
    await settle()
    r.open[1].reject(new Error('gone'))
    await expect(got).rejects.toThrow('gone')
    n.load()
    expect(r.open).toHaveLength(3)
  })
})

describe('searchDue', () => {
  const t = 1e6
  it('every 5 s for a minute, then every 15', () => {
    expect(searchDue({ now: t, opened: t })).toBe(true)
    expect(searchDue({ now: t + SEARCH.soon, opened: t, last: t })).toBe(true)
    expect(searchDue({ now: t + SEARCH.soon - 1, opened: t, last: t })).toBe(false)
    const late = t + SEARCH.eager
    expect(searchDue({ now: late, opened: t, last: late - SEARCH.soon })).toBe(false)
    expect(searchDue({ now: late, opened: t, last: late - SEARCH.later })).toBe(true)
  })
  it('never hidden, twice at once, or when turned off', () => {
    for (const no of [{ visible: false }, { busy: true }, { off: true }]) expect(searchDue({ now: t, opened: t, ...no })).toBe(false)
  })
})

describe('the owner’s side', () => {
  it.each([
    [{}, 'Visible as DESK-PC. Bridges here can ask; you allow or deny.', 'hide', { visible: false }],
    [{ name: '' }, 'Visible by its address. Bridges here can ask; you allow or deny.', 'hide', { visible: false }],
    [{ visible: false }, 'Hidden. Bridges here cannot find this computer.', 'let them find it', { here: true }],
    [{ net: { here: '10.0.0.0/24', allowed: false } }, 'Not visible on this network.', 'make visible here', { here: true }],
    [{ asks: false }, 'Not taking requests.', 'take requests', { asks: true }]
  ])('%j', (over, text, label, change) => expect(nearbyLine(model(over))).toEqual({ text, act: { label, change } }))
  it('says so when it is visible on another network of this computer', () => {
    const net = allowed => ({ net: { here: '10.0.0.0/24', allowed, elsewhere: true } })
    const hide = { label: 'hide', change: { visible: false } }
    const not = nearbyLine(model(net(false)))
    expect(not).toMatchObject({ act: hide, more: { label: 'make visible here', change: { here: true } } })
    expect(not.text).toMatch(/^Not visible on this network, but visible on another one/)
    expect(nearbyLine(model(net(true)))).toMatchObject({ text: expect.stringMatching(/^Visible as DESK-PC, on this network and on another one/), act: hide })
    expect(nearbyLine(model({ ...net(false), visible: false })).text).toMatch(/^Hidden/)
  })
  it('offers nothing it cannot do', () => {
    expect(nearbyLine(model({ port: false }))).toEqual({ text: 'Another program uses the discovery port, so this bridge cannot be found. Links still work.', act: null })
    expect(nearbyLine(model({ net: { here: null, allowed: false } })).act).toBe(null)
  })
  it('words the lists', () => {
    const made = new Date(2026, 11, 21, 12).getTime() / 1000
    const p = { name: 'anna-laptop', ip: '192.168.1.33', made, used: made, from: '192.168.1.33' }
    expect(pairLine(p, made + 120)).toBe('192.168.1.33 · allowed 21 Dec · last asked 2 min ago')
    expect(pairLine({ ...p, from: '100.101.102.103' }, made)).toBe('192.168.1.33 · allowed 21 Dec · last asked just now from 100.101.102.103')
    expect(pairLine({ ...p, used: 0 }, made)).toBe('192.168.1.33 · allowed 21 Dec')
    expect(blockedLine({ at: made })).toBe('blocked 21 Dec')
    expect(TEXT.removeAsk('anna')).toBe('remove anna?')
    expect(TEXT.allowedToast('anna')).toBe('anna can see this Mote’s list')
    expect(TEXT.blockedToast('anna')).toBe('anna is blocked')
    expect(TEXT.connected('DESK-PC')).toBe('Connected to DESK-PC')
  })
})

describe('promptOf', () => {
  it('asks about one request, with its address and code', () => {
    expect(promptOf(model({ left: null }))).toEqual({
      rid: 'a1b2c3d4', typed: true, name: 'anna-laptop', title: 'anna-laptop wants to connect', ip: '192.168.1.33', code: '4827', check: 'Type the code anna-laptop shows. If anna-laptop shows no code, press deny.', clash: '', both: false, count: '', held: false, stream: false
    })
  })
  it('beside a bridge before 0.11 it is the card as it was: compare, allow, and a box nobody ticked', () => {
    expect(promptOf(model({ lends: true }))).toEqual({
      rid: 'a1b2c3d4', typed: false, name: 'anna-laptop', title: 'anna-laptop wants to see this bridge’s list', ip: '192.168.1.33', code: '4827', check: 'check that it shows the same code', ask: 'also let anna-laptop play what this computer has downloaded', clash: '', both: false, count: '', held: false, stream: true
    })
    expect(promptOf(model()).ask).toBe('')
    const w = outWords({ state: 'wait', name: 'DESK-PC', code: '4827' }, false)
    expect(w).toMatchObject({ text: 'Waiting for DESK-PC to allow it · code 4827', note: '', act: 'cancel' })
    expect(w.steps.map(stepText)).toEqual(['On DESK-PC: check that the code matches and press “allow”.'])
  })
  it('counts several, warns of a name used twice and of requests held back', () => {
    const p = promptOf(model({ asking: [request({ clash: true }), request({ rid: 'ffffffff', name: 'b' })], held: 2 }))
    expect(p).toMatchObject({ name: 'anna-laptop', count: '1 of 2', clash: 'Another device already uses this name.', held: true })
  })
  it('waits while a video fills the screen, and when nobody asks', () => {
    expect(promptOf(model(), { fullscreen: true })).toBe(null)
    expect(promptOf(model({ asking: [] }))).toBe(null)
    expect(promptOf(null)).toBe(null)
  })
  it('does not take a press meant for the request before', () => {
    expect(pressOk(1000, 1000 + PRESS_AFTER - 1)).toBe(false)
    expect(pressOk(1000, 1000 + PRESS_AFTER)).toBe(true)
  })
  it('says why an answer did not count', () => {
    expect(answerError(404, 'that request is gone')).toBe('That request is over.')
    expect(answerError(409, 'at most 16 bridges can be allowed; remove one first')).toBe(TEXT.allowFull)
    expect(answerError(500, 'saving nearby.json: x')).toBe('saving nearby.json: x')
    expect(answerError(0)).toBe('The bridge did not answer.')
  })
})

describe('typeDigits', () => {
  const p = promptOf(model({ left: null }))
  const type = (was, text, ready = true) => typeDigits(was, p, text, ready)
  it('the fourth right digit is the yes; spaces and letters are left out', () => {
    let t = null
    for (const x of ['4', '48', '482']) { t = type(t, x); expect(t).toMatchObject({ value: x, act: null }) }
    expect(type(t, '4827').act).toBe('yes')
    expect(type(null, ' 4 8-2x7 9').act).toBe('yes')
    expect(type(null, '').act).toBe(null)
  })
  it('three wrong entries deny, and none of them is kept', () => {
    let t = null; const acts = []
    for (let i = 0; i < TRIES; i++) { t = type(t, '1111'); acts.push(t.act); expect(t.value).toBe('') }
    expect(acts).toEqual(['wrong', 'wrong', 'no'])
    expect(TEXT.notIt(2)).toContain('2 tries are'); expect(TEXT.notIt(1)).toContain('One try is')
    // a right one after two wrong still counts
    expect(type(type(type(null, '1111'), '2222'), '4827').act).toBe('yes')
  })
  it('a card that took another one’s place takes no digit meant for that one, and starts with three tries', () => {
    const other = promptOf(model({ left: null, asking: [request({ rid: 'ffffffff', code: '1234' })] }))
    const was = type(type(null, '1111'), '482')
    expect(typeDigits(was, other, '4827', false)).toEqual({ rid: 'ffffffff', value: '', wrong: 0, act: null })
    expect(typeDigits(was, other, '1234', false).act).toBe(null)
    expect(typeDigits(was, other, '1111', true)).toMatchObject({ rid: 'ffffffff', wrong: 1 })
  })
  it('the card never says the code', () => {
    const { code, ...shown } = p
    expect(JSON.stringify(shown)).not.toContain(code)
  })
})

describe('answerBody', () => {
  it('names stream only with an allow, ticked, to a bridge that lends', () => {
    expect(answerBody('a1b2c3d4', true, false, true, true)).toEqual({ rid: 'a1b2c3d4', allow: true, block: false, stream: true })
    expect(answerBody('a1b2c3d4', true, false, false, true)).toEqual({ rid: 'a1b2c3d4', allow: true, block: false })
    expect(answerBody('a1b2c3d4', true, false, true, false)).toEqual({ rid: 'a1b2c3d4', allow: true, block: false })
    expect(answerBody('a1b2c3d4', false, false, true, true)).toEqual({ rid: 'a1b2c3d4', allow: false, block: false })
    expect(answerBody('a1b2c3d4', false, true, true, true)).toEqual({ rid: 'a1b2c3d4', allow: false, block: true })
  })
  it('offers the box in the prompt only where the bridge lends, in plain words', () => {
    const on = promptOf(checkNearby(answer({ lends: true })))
    expect(on.stream).toBe(true)
    expect(TEXT.streamAsk('anna-laptop')).toBe('let anna-laptop play what this computer has downloaded')
    expect(promptOf(checkNearby(answer())).stream).toBe(false)
    // both facts: it plays what is here, and it learns what this computer has
    expect(TEXT.streamNote).toContain('play what this computer has downloaded')
    expect(TEXT.streamNote).toContain('learns what that is')
    expect(TEXT.streamNote).not.toMatch(/instead|Nothing else/)
    expect(TEXT.streamOn('x')).toContain('x')
    expect(TEXT.streamOff('x')).toContain('x')
  })
})

describe('answers as they come (0.11.2)', () => {
  const bridge = search => checkNearby({ available: true, ...(search !== undefined && { search }) })
  const row = bid => ({ bid, name: 'Desk', addr: '192.168.1.33:6683', known: null })

  it('reads nothing of it from a bridge before', () => {
    expect(bridge().search).toBe(null)
    for (const bad of [null, 1, 'x', []]) expect(bridge(bad).search).toBe(null)
  })

  it('takes rows and the facts strictly', () => {
    const s = bridge({ running: true, found: [row('aaaaaaaaaaaaaaaa'), { bid: 'x' }, { ...row('bbbbbbbbbbbbbbbb'), addr: '203.0.113.7:6683' }] }).search
    expect(s.found.map(f => f.bid)).toEqual(['aaaaaaaaaaaaaaaa'])
    expect(s.running).toBe(true)
    expect(bridge({ running: 1 }).search).toEqual({ running: false, found: [] })
  })

  it('adds what was heard to what is shown, one row for a bridge, at most 16', () => {
    const a = { bid: 'a', name: 'old' }
    expect(mergeFound([a], [{ bid: 'b' }, { bid: 'a', name: 'new' }])).toEqual([{ bid: 'a', name: 'new' }, { bid: 'b' }])
    expect(mergeFound([a], [])).toEqual([a])
    expect(mergeFound([], Array.from({ length: 30 }, (_, i) => ({ bid: String(i) })))).toHaveLength(16)
  })

  it('takes a poll only of the search that is under way', () => {
    const shown = [{ bid: 'a', addr: 'new' }]
    const search = { running: true, found: [{ bid: 'a', addr: 'old' }] }
    expect(mergeHeard(shown, search, { asked: 2, now: 2, busy: true })).toEqual([{ bid: 'a', addr: 'old' }])
    expect(mergeHeard(shown, search, { asked: 1, now: 2, busy: true })).toBe(shown)
    expect(mergeHeard(shown, search, { asked: 2, now: 2, busy: false })).toBe(shown)
    expect(mergeHeard(shown, null, { asked: 2, now: 2, busy: true })).toBe(shown)
  })
})

describe('both directions with four digits (0.12)', () => {
  const held = { pid: 'p0000abc', name: 'DESK-PC', ip: '192.168.1.20', remote: '0000000a', code: '4827', left: 590 }
  it('reads what waits on either side, and nothing odd', () => {
    const n = model({ bothWays: true, asking: [request({ both: true })], confirm: [held, { ...held, pid: 'x' }, { ...held, remote: null }, { ...held, ip: '203.0.113.7' }, 7], returning: [{ pid: 'p0000abd', code: '1093', left: 9, full: true }, { pid: 'p0000abe', code: 7 }, {}] })
    expect(n).toMatchObject({ bothWays: true, asking: [{ both: true }], confirm: [{ pid: 'p0000abc', name: 'DESK-PC', ip: '192.168.1.20', remote: '0000000a', code: '4827' }], returning: [{ pid: 'p0000abd', code: '1093', full: true }, { pid: 'p0000abe', code: null, full: false }] })
    expect([n.confirm.length, n.returning.length]).toEqual([1, 2])
    expect(model({ bothWays: 1, confirm: {}, asking: [request({ both: 'yes' })] })).toMatchObject({ bothWays: false, confirm: [], returning: [], asking: [{ both: false }] })
  })
  it('asks what the other screen says, on the bridge’s own computer only', () => {
    const n = model({ name: 'LAPTOP', confirm: [held], out: [] })
    expect(confirmOf(n, { ownPage: true })).toEqual({ id: 'p0000abc', rows: n.confirm, title: 'Does DESK-PC say “linked with LAPTOP, 4827”?', text: 'Look at the screen of DESK-PC. The digits must be the same: the name alone proves nothing.' })
    expect(confirmOf({ ...n, name: '' }, { ownPage: true }).title).toContain('“linked with this computer, 4827”')
    // a bridge that gives no digits to this page, or none that can be read: nothing is asked
    for (const code of [undefined, '48', 4827]) expect(confirmOf(model({ confirm: [{ ...held, code }] }), { ownPage: true })).toBe(null)
    expect([confirmOf(n), confirmOf(n, { ownPage: true, fullscreen: true }), confirmOf(model(), { ownPage: true }), confirmOf(null, { ownPage: true })]).toEqual([null, null, null, null])
  })
  it('makes one question of several connections, told apart by their digits alone', () => {
    // a stranger answers with the same name: both are shown at once, never one after the other
    const two = model({ name: 'LAPTOP', confirm: [held, { ...held, pid: 'p0000abd', ip: '192.168.1.66', remote: '0000000b', code: '1093' }], out: [] })
    const q = confirmOf(two, { ownPage: true })
    expect(q.rows.map(r => r.code)).toEqual(['4827', '1093'])
    expect(q.title).toBe('Which digits does the other screen show?')
    expect(q.text).toBe('2 connections wait for your answer. Only the one whose digits stand beside “linked with LAPTOP” on the other screen is right. Say no to the rest.')
    expect(q.id).not.toBe(confirmOf(model({ confirm: [held] }), { ownPage: true }).id) // a press meant for the card before does not count
  })
  it('says that a card after a yes, or beside an open ask, is another connection', () => {
    const late = model({ confirm: [{ ...held, code: '1093' }], out: [ask({ code: '5555' }), ask({ id: '00000002', state: 'yes', code: null })] })
    const { title, text } = confirmOf(late, { ownPage: true, said: ['4827'] })
    expect(title).toContain(', 1093”')
    expect(text).toContain('You said yes to 4827 already. This is another connection.')
    expect(text).toContain('Still being asked: 5555.')
    expect(TEXT.saysSo('1093')).toBe('yes, it says 1093')
  })
  it('sends the press, with files only for a yes that was ticked', () => {
    expect(confirmBody('p0000abc', true, true)).toEqual({ pid: 'p0000abc', yes: true, stream: true })
    expect(confirmBody('p0000abc', true, false)).toEqual({ pid: 'p0000abc', yes: true })
    expect(confirmBody('p0000abc', false, true)).toEqual({ pid: 'p0000abc', yes: false })
  })
  it('takes the offer up only with an allow that is ticked', () => {
    expect(answerBody('a1b2c3d4', true, false, true, true, true)).toEqual({ rid: 'a1b2c3d4', allow: true, block: false, stream: true, both: true })
    for (const [allow, stream] of [[true, false], [false, true]]) expect(answerBody('a1b2c3d4', allow, false, stream, true, true)).not.toHaveProperty('both')
  })
  it('says on the card what the digits open here', () => {
    expect(promptOf(model({ left: null, asking: [request({ both: true })] })).both).toBe(true)
    expect(TEXT.streamBoth('b')).toContain('play from b too')
    expect(TEXT.confirmed('b')).toBe('b can use this Mote too')
    expect(TEXT.refused('b')).toContain('Not linked with b.')
  })
})
