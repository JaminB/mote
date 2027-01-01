import { readFileSync } from 'node:fs'
import { stepText } from '../js/otherstep.js'
import { describe, it, expect, vi } from 'vitest'
import { FIRST, LABEL, LINE_PREF, PREF, TEXT, USES, awayGuide, devices, firstRows, greet, pick, plan, press, readAll, readWishes, removal, send, sharedRead, startPlan, tabModel, tickedOf, useState, writeWishes } from '../js/uses.js'
import { settingFields } from '../js/bridgeinfo.js'
import { checkNearby } from '../js/nearby.js'
import { GATE_TEXT, gateOf, shownGate } from '../js/gate.js'

const NOW = 1_800_000_000
const KEYS = USES.map(u => u.key)

/** What a 0.11 bridge says of torrent traffic; nothing is set. */
const gate = more => gateOf({ gate: { v: 1, can: { stop: true, vpn: false, proxy: true, why: null }, editable: true, way: 'direct', why: null, stop: false, hold: null, proxy: null, ...more } })
const VPN = { can: { stop: true, vpn: true, proxy: true, why: null } }
const PROXIED = { way: 'proxy', proxy: { host: 'proxy.example.org', port: 1080, auth: false, check: 'pass', checkedAgo: 60 } }
/** A bridge of today with nothing turned on, as its answers say it. */
function facts (more = {}) {
  return {
    info: { settings: { discover: true, meet: false, lan: false, fromMotes: false }, locked: [], fromMotes: { available: true, bytes: 0 }, meet: { on: false, waiting: null }, lan: { on: false }, renderers: 0, wants: { can: true, why: null } },
    gate: gate(),
    share: { available: true, on: false, wanted: false, waiting: null, tailscale: null, vpn: false, links: [] },
    nearby: near(),
    remotes: [],
    states: new Map(),
    listings: new Map(),
    pads: [],
    live: new Set(),
    wishes: [],
    now: NOW,
    ...more
  }
}
const near = (...pairs) => checkNearby({ available: true, lends: true, pairs })
const pair = (name, i, more) => ({ pid: `p000000${i}`, name, ip: `192.168.1.${i}`, made: 1, used: null, from: null, stream: true, ...more })
const settings = (f, s, info) => ({ ...f, info: { ...f.info, ...info, settings: { ...f.info.settings, ...s } } })
const share = (f, s) => ({ ...f, share: { ...f.share, ...s } })
const ON = { on: true, wanted: true }
/** Laptop may play from here, Desk lends to this one, both ways on. */
function both (more) {
  return settings(share(facts({
    wishes: ['motes'],
    nearby: near(pair('Laptop', 1)),
    remotes: [{ id: 'aaaaaaa1', name: 'Desk', reached: '192.168.1.9' }],
    states: new Map([['aaaaaaa1', 'online']]),
    listings: new Map([['aaaaaaa1', { relay: true }]]),
    ...more
  }), ON), { fromMotes: true })
}
const pad = (name, id, seen = 0) => ({ id, inst: 'x', name, seen })
const see = (key, f) => { const s = useState(key, f); return s && [s.state, s.words] }

/** Would this request give someone access, or show this computer to others? */
const gives = ({ path, body }) => {
  if (path === '/share') return body.on
  if (path === '/settings') return Object.values(body).some(v => v !== false)
  return true
}

describe('uses: the list', () => {
  it('names only switches that the settings have, and holds only what it can turn off', () => {
    const known = settingFields().map(f => f.key)
    for (const u of USES) {
      for (const k of u.settings) expect(known, u.key).toContain(k)
      for (const k of u.holds) expect(['share', ...known], u.key).toContain(k)
      for (const k of u.with) expect(KEYS).toContain(k)
      expect(u.name && u.does).toBeTruthy()
    }
    expect(new Set(KEYS).size).toBe(7)
  })
})

describe('uses: what the owner ticked', () => {
  it('goes through the pref and back, short and in one order', () => {
    expect(PREF).toBe('uses')
    const all = writeWishes(['tv', 'fetch', 'address', 'remote', 'away', 'motes'])
    expect(all.length).toBeLessThan(200) // what library.js keeps of a pref
    expect(readWishes(all)).toEqual({ asked: true, on: ['motes', 'away', 'remote', 'fetch', 'tv'] }) // “address” is what the bridge says, never a wish
    expect(readWishes(writeWishes([]))).toEqual({ asked: true, on: [] })
    expect(writeWishes(['remote', 'base', 'nonsense', 'remote'])).toBe('1 remote')
  })
  it.each([undefined, null, 1, true, '', 'motes', '2 motes', '1motes'])('a browser from before, or a value that is none: never asked (%s)', v => {
    expect(readWishes(v)).toEqual({ asked: false, on: [] })
  })
  it('leaves out what it does not know', () => {
    expect(readWishes('1 motes base whatever')).toEqual({ asked: true, on: ['motes'] })
  })
})

describe('uses: no row where the bridge does not have it', () => {
  it('an unknown key, and a bridge that did not answer', () => {
    expect(useState('nothing', facts())).toBe(null)
    const none = { now: NOW }
    expect(KEYS.filter(k => useState(k, none))).toEqual(['base'])
    expect(see('base', none)).toEqual(['missing', 'The bridge does not answer.'])
    expect(see('base', facts())).toEqual(['works', 'The bridge is connected.'])
  })
  const without = (f, k) => { const s = { ...f.info.settings }; delete s[k]; return { ...f, info: { ...f.info, settings: s } } }
  it.each([
    ['no switch to play from Motes', f => without(f, 'fromMotes'), ['motes', 'away', 'fetch']],
    ['does not say whether it can', f => ({ ...f, info: { ...f.info, fromMotes: undefined } }), ['motes', 'away', 'fetch']],
    ['cannot lend', f => ({ ...f, nearby: { ...f.nearby, lends: false } }), ['motes', 'away', 'fetch']],
    ['no bridges nearby', f => ({ ...f, nearby: null }), ['motes', 'away', 'fetch']],
    ['no sharing', f => ({ ...f, share: { available: false } }), ['motes', 'away', 'fetch']],
    ['does not say its Tailscale address', f => { const s = { ...f.share }; delete s.tailscale; return { ...f, share: s } }, ['away']],
    ['no meeting point', f => without(f, 'meet'), ['remote']],
    ['no lan mode', f => without(f, 'lan'), ['tv']],
    ['keeps no settings', f => ({ ...f, info: { ...f.info, settings: null } }), ['motes', 'away', 'remote', 'fetch', 'tv']],
    ['0.10.2: neither the gate nor requests', f => ({ ...f, gate: null, info: { ...f.info, wants: undefined } }), ['address', 'fetch']]
  ])('%s', (_, change, gone) => {
    const f = change(facts({ wishes: KEYS }))
    expect(KEYS.filter(k => !useState(k, f))).toEqual(gone)
    for (const k of gone) for (const on of [true, false]) expect(plan(k, on, f)).toBe(null)
  })
  it('what opens sheets of its own, and what does not exist, is no switch of this list', () => {
    expect(plan('address', true, facts())).toBe(null)
    expect(plan('base', false, facts())).toBe(null)
    expect(plan('nothing', true, facts())).toBe(null)
  })
})

describe('uses: my Motes share with each other', () => {
  it('nothing on: off, and nothing in the way of an owner who never ticked it', () => {
    expect(see('motes', facts())).toEqual(['off', 'No other Mote can see this one’s list.'])
    expect(see('motes', share(facts(), ON))).toEqual(['off', 'Sharing is on, but no Mote can play from this one now.'])
    const list = share(facts({ nearby: near(pair('Laptop', 1, { stream: false })) }), ON)
    expect(useState('motes', list)).toMatchObject({ state: 'off', action: { label: 'turn sharing off' } })
  })
  it('an owner from before who shares and lets a Mote play: works', () => {
    const f = share(facts({ nearby: near(pair('Laptop', 1), pair('Den', 2, { stream: false })) }), ON)
    expect(see('motes', f)).toEqual(['works', 'Laptop can play what this Mote has downloaded.'])
    expect(useState('motes', share(f, { waiting: 'port' })).state).toBe('off')
  })
  it('ticked, no device yet: waits, with sharing off as it should be', () => {
    const f = settings(facts({ wishes: ['motes'] }), { fromMotes: true })
    expect(useState('motes', f)).toEqual({ state: 'waits', label: 'waits for a device', words: 'Sharing stays off until you connect the first device.', action: null })
  })
  it('M2: never says that nothing is open while sharing or the meeting point is on', () => {
    const f = share(settings(facts({ wishes: ['motes', 'remote'] }), { fromMotes: true, meet: true }), ON)
    const words = (key, links = []) => useState(key, share(f, { links })).words
    expect(words('motes')).toBe('Sharing is on, but no Mote is connected yet.')
    expect(words('motes', [{ id: 'x' }])).toBe('Sharing is on, but no Mote is connected yet. Whoever has your link can see this Mote’s list.')
    expect(words('motes', [{ id: 'x' }, { id: 'y' }])).toMatch(/Whoever has one of your 2 links can see/)
    expect(words('remote')).toBe('The meeting point is on, but no phone is paired in this browser.')
    expect(useState('remote', settings(f, { meet: false })).words).toBe('The meeting point stays off until you connect the first phone.')
    for (const key of ['motes', 'remote']) expect(words(key, [{ id: 'x' }]), key).not.toMatch(/Nothing is open|stays off/)
  })
  it('works, with what came from them', () => {
    expect(see('motes', both())).toEqual(['works', 'Desk answers. Nothing was played from there yet.'])
    const f = both()
    f.remotes.push({ id: 'aaaaaaa2', name: 'Den' }, { id: 'aaaaaaa3', name: 'Attic' }, { id: 'aaaaaaa4', name: 'Shed' })
    for (const x of f.remotes) { f.states.set(x.id, 'online'); f.listings.set(x.id, { relay: true }) }
    expect(see('motes', { ...f, info: { ...f.info, fromMotes: { available: true, bytes: 2_100_000_000 } } })).toEqual(['works', 'Desk, Den and 2 more answer. 2.1 GB came from your Motes since the bridge started.'])
  })
  it.each([
    ['fromMotes', f => settings(f, { fromMotes: false }), /^“play from your other Motes” is off, /, { method: 'PUT', path: '/settings', body: { fromMotes: true } }],
    ['discover', f => settings(f, { discover: false }), /^“find devices” is off/, { method: 'PUT', path: '/settings', body: { discover: true } }],
    ['share', f => share(f, { on: false, wanted: false }), /^Sharing is off, /, { method: 'PUT', path: '/share', body: { on: true, wait: true, link: false } }],
    ['stream', f => ({ ...f, nearby: near(pair('Laptop', 1, { stream: false })) }), /^“can play from here” is off for Laptop/, { method: 'PUT', path: '/nearby/pairs/p0000001', body: { stream: true } }]
  ])('a switch changed by hand is named, with the press that sets it back: %s', (setting, change, words, request) => {
    const s = useState('motes', change(both()))
    expect(s).toMatchObject({ state: 'missing', setting, label: 'one thing is missing' })
    expect(s.words).toMatch(words)
    const press = setting === 'stream' ? s.ticks[0] : s.action
    expect(press.requests.map(r => ({ method: r.method, path: r.path, body: r.body }))).toEqual([request])
  })
  it('one Mote kept to the list by its owner is no fault', () => {
    expect(useState('motes', both({ nearby: near(pair('Laptop', 1), pair('Den', 2, { stream: false })) })).state).toBe('works')
  })
  it('offers no press for a pair its owner has not acknowledged, nor for a switch that is fixed', () => {
    expect(useState('motes', both({ nearby: near(pair('Laptop', 1, { stream: false, new: true })) }))).toMatchObject({ state: 'missing', action: null })
    expect(useState('motes', settings(both(), { fromMotes: false }, { locked: ['fromMotes'] }))).toMatchObject({ state: 'missing', action: null })
  })
  it('what no switch puts right is said without a press', () => {
    const says = f => { const s = useState('motes', f); expect(s.action).toBe(null); return [s.state, s.words] }
    expect(says(settings(both(), {}, { fromMotes: { available: false, why: 'x' } }))).toEqual(['missing', 'Playing from your other Motes is not available on this computer.'])
    expect(says(share(both(), { on: false, waiting: 'port' }))).toEqual(['missing', 'Sharing is on, but another program uses its port.'])
    expect(says(share(both(), { waiting: 'new' }))).toEqual(['missing', 'Sharing is on, but has not started yet.'])
    expect(says(both({ listings: new Map() }))).toEqual(['missing', 'Desk does not let this Mote play yet.'])
    expect(says(both({ states: new Map([['aaaaaaa1', 'revoked']]) }))).toEqual(['missing', 'Desk no longer lets this Mote in. Connect again.'])
    expect(says(both({ states: new Map() }))).toEqual(['checking', 'Looking for Desk.'])
    expect(says({ ...both(), share: { available: false, unread: true } })).toEqual(['checking', 'Reading how sharing stands.'])
  })
  it('one way only: by when the other one last asked', () => {
    const f = used => both({ remotes: [], nearby: near(pair('Laptop', 1, { used })) })
    expect(see('motes', f(NOW - 120))).toEqual(['works', 'Laptop can play from this Mote and last asked 2 min ago.'])
    expect(see('motes', f(null))).toEqual(['waits', 'Laptop can play from this Mote, but has not asked since the bridge started.'])
  })
  it('not ticked, while another use case keeps sharing on: off, and why', () => {
    expect(see('motes', both({ wishes: ['away'] }))).toEqual(['off', 'Sharing stays on: “Reach this Mote when I’m away from home” needs it.'])
  })
  it('a name that shows nothing is said as that', () => {
    expect(see('motes', both({ remotes: [{ id: 'aaaaaaa1', name: '\u200b' }] }))[1]).toMatch(/^a device without a name answers/)
  })
})

describe('uses: away from home', () => {
  const f = (more, s) => share(both({ wishes: ['motes', 'away'], ...more }), { tailscale: '100.101.102.103', ...s })
  it('says what is missing, and never an address', () => {
    const none = f({}, { tailscale: null })
    expect(useState('away', none)).toMatchObject({ state: 'missing', words: 'Tailscale is not connected on this computer.', action: null })
    expect(see('away', share(none, { vpn: true }))[1]).toBe('Tailscale is not connected on this computer. A VPN seems to be on, and it can block Tailscale.')
    expect(useState('away', settings(f(), { fromMotes: false }))).toMatchObject({ state: 'missing', setting: 'fromMotes' })
  })
  it('works while the latest request came over Tailscale, and never says that none ever did', () => {
    expect(useState('away', f())).toMatchObject({ state: 'waits', label: 'not known' })
    const reached = f({ remotes: [{ id: 'aaaaaaa1', name: 'Desk', reached: '100.99.98.97' }] })
    // reaching another one is no proof of the way back
    expect(see('away', reached)).toEqual(['waits', 'This Mote reaches Desk over Tailscale, but no connected Mote’s latest request came that way. Mote says here when one does.'])
    expect(see('away', { ...reached, states: new Map() })[1]).toBe('No connected Mote’s latest request came over Tailscale. Mote says here when one does.')
    const asked = f({ nearby: near(pair('Laptop', 1, { used: NOW - 2 * 86400, from: '100.99.98.97' })) })
    expect(see('away', asked)).toEqual(['works', 'Laptop last asked over Tailscale 2 days ago.'])
    // neither is the address of a pair that has not asked from there
    for (const o of [{ from: '192.168.1.31' }, { ip: '100.99.98.97', from: null }, { used: null, from: '100.99.98.97' }]) expect(useState('away', f({ nearby: near(pair('Laptop', 1, o)) })).state, JSON.stringify(o)).toBe('waits')
    // a VPN that came on later is said beside both
    for (const x of [reached, asked]) expect(see('away', share(x, { vpn: true }))[1]).toMatch(/A VPN seems to be on, and it can block Tailscale\.$/)
    for (const x of [reached, asked]) expect(JSON.stringify(useState('away', x))).not.toMatch(/\d+\.\d+\.\d+\.\d+/)
  })
  it('waits for a device, and reads first', () => {
    expect(see('away', f({ remotes: [], nearby: near() }))).toEqual(['waits', 'Connect a device first. It needs Tailscale too.'])
    expect(useState('away', { ...f(), share: { available: false, unread: true } }).state).toBe('checking')
  })
  const links = (...ls) => ls.map((l, i) => ({ id: 'k' + i, made: 1, used: null, from: null, ...l }))
  const TS = { used: NOW - 60, from: '100.99.98.97' }
  it('counts a Mote with a link', () => {
    const alone = (ls, s) => f({ remotes: [], nearby: near() }, { links: ls, ...s })
    expect(see('away', alone(links(TS)))).toEqual(['works', 'A Mote with your link last asked over Tailscale 1 min ago.'])
    expect(see('away', alone(links({})))).toEqual(['waits', 'No connected Mote’s latest request came over Tailscale. Mote says here when one does.'])
    expect(see('away', alone(links({ ...TS, from: '192.168.1.31' })))[0]).toBe('waits')
    expect(see('away', f({ nearby: near(pair('Laptop', 1, TS)) }, { links: links(TS) }))[1]).toBe('Laptop and a Mote with your link last asked over Tailscale 1 min ago.')
    // sharing off: nobody with a link gets in now, whatever came before
    expect(useState('away', alone(links(TS), { on: false, wanted: false }))).toMatchObject({ state: 'missing', setting: 'share' })
  })
  it('a device named by its address is one without a name here', () => {
    const bare = (more, s) => see('away', f({ nearby: near(pair('100.99.98.97', 1, TS)), ...more }, s))
    expect(bare()).toEqual(['works', 'A device without a name last asked over Tailscale 1 min ago.'])
    expect(bare({ nearby: near(), remotes: [{ id: 'aaaaaaa1', name: '100.99.98.97:6683', reached: '100.99.98.97' }] })[1]).toMatch(/^This Mote reaches a device without a name over/)
    expect(bare({ nearby: near(pair('192.168.1.31', 1, { stream: false })) })[1]).toMatch(/off for a device without a name/)
  })
  it('not ticked: off, or works where it did', () => {
    expect(useState('away', f({ wishes: [] })).state).toBe('off')
    expect(useState('away', f({ wishes: [], remotes: [{ id: 'aaaaaaa1', name: 'Desk', reached: '100.99.98.97' }] })).state).toBe('off')
    expect(useState('away', f({ wishes: [], nearby: near(pair('Laptop', 1, { used: NOW - 60, from: '100.99.98.97' })) })).state).toBe('works')
  })
  it('offers what to do while it is ticked and does not work, or a VPN is on', () => {
    const guide = (x, key = 'away') => tabModel(true, x).rows.find(r => r.key === key).guide
    const asked = f({ nearby: near(pair('Laptop', 1, { used: NOW - 60, from: '100.99.98.97' })) })
    expect([f(), f({}, { tailscale: null }), asked, share(asked, { vpn: true }), f({ wishes: ['motes'] }), { ...f(), lost: true }].map(x => guide(x))).toEqual([true, true, false, true, false, false])
    expect(guide(f({}, { on: false }), 'motes')).toBe(false)
  })
})

describe('uses: reading', () => {
  it('shares a read under way, but after a change waits for one that began after it', async () => {
    const ends = []; let state = 'old'
    const r = sharedRead(() => { const saw = state; return new Promise((resolve, reject) => ends.push(ok => ok ? resolve(saw) : reject(new Error('no answer')))) })
    const first = r.share()
    expect(r.share()).toBe(first)
    state = 'new' // the change, while the slow read is under way
    const after = r.fresh()
    expect(ends).toHaveLength(1)
    ends[0](true)
    expect(await first).toBe('old')
    await vi.waitFor(() => expect(ends).toHaveLength(2))
    ends[1](true)
    expect(await after).toBe('new')
    // a read that fails first is no answer to the change either
    const failing = r.share(); const again = r.fresh()
    ends[2](false)
    await expect(failing).rejects.toThrow('no answer')
    await vi.waitFor(() => expect(ends).toHaveLength(4))
    ends[3](true)
    expect(await again).toBe('new')
  })
})

describe('uses: the guide for away from home', () => {
  const f = (more, s) => share(both({ wishes: ['motes', 'away'], ...more }), { tailscale: '100.101.102.103', ...s })
  const have = x => awayGuide(x).have.map(h => [h.where, h.text, h.ok])
  const all = x => JSON.stringify(awayGuide(x))
  it('says what there is on which device, and what Mote cannot see', () => {
    expect(have(f({ nearby: near(pair('Laptop', 1, { used: NOW - 60, from: '100.99.98.97' }), pair('Den', 2)) }))).toEqual([
      ['This computer', 'It has a Tailscale address. Mote cannot see whether Tailscale works.', null],
      ['This computer', 'Sharing is on.', true],
      ['Laptop', expect.stringMatching(/^Last asked over Tailscale /), true],
      ['Den', 'Has not asked since the bridge started.', null]
    ])
    const text = p => have(f({ remotes: [], nearby: near(pair('Den', 2, p)) })).at(-1)[1]
    // it may have asked over Tailscale before: the bridge keeps the latest address only
    expect(text({ used: NOW - 60, from: '192.168.1.32' })).toBe('Its latest request did not come over Tailscale.')
    const off = have(f({ nearby: near(), remotes: [] }, { tailscale: null, vpn: true, on: false, wanted: false }))
    expect(off).toEqual([
      ['This computer', 'Tailscale is not connected.', false], ['This computer', 'A VPN seems to be on.', null],
      ['This computer', 'Sharing is off.', false], ['Your other device', 'No Mote is connected that could ask this one.', false]
    ])
    expect(have(f({ remotes: [{ id: 'aaaaaaa1', name: 'Desk', reached: '100.99.98.97' }] })).at(-1)).toEqual(['Desk', 'This Mote reaches it over Tailscale.', null])
  })
  it('has a line for Motes with a link, and then says of none that it is not connected', () => {
    const last = (...ls) => have(f({ remotes: [], nearby: near() }, { links: ls })).at(-1)
    const ts = { used: NOW - 60, from: '100.99.98.97' }; const home = { used: NOW - 60, from: '192.168.1.31' }
    expect(last(ts)).toEqual(['A Mote with your link', 'Last asked over Tailscale 1 min ago.', true])
    expect(last(home)).toEqual(['A Mote with your link', 'Its latest request did not come over Tailscale.', null])
    expect(last({ used: null })).toEqual(['A Mote with your link', 'Has not asked since the bridge started.', null])
    expect(last(home, ts)).toEqual(['Motes with your 2 links', 'One last asked over Tailscale 1 min ago.', true])
    expect(last(home, home)[1]).toBe('None of their latest requests came over Tailscale.')
    expect(last({}, {})[1]).toBe('None has asked since the bridge started.')
  })
  it('names what the row says is missing, and does not begin with “it has worked” then', () => {
    const asked = near(pair('Laptop', 1, { used: NOW - 60, from: '100.99.98.97' }))
    expect(awayGuide(f({ nearby: asked })).lead).toBe('It has worked since the bridge started.')
    for (const x of [settings(f({ nearby: asked }), { fromMotes: false }), settings(f({ nearby: asked }), { discover: false }), f({ nearby: asked }, { on: false, wanted: false }), f({ nearby: asked }, { waiting: 'port' })]) {
      const words = useState('away', x).words
      expect(have(x)).toContainEqual(['This computer', words, false])
      expect(awayGuide(x).lead, words).toMatch(/^Mote cannot try this/)
      expect(have(x).filter(h => /Sharing is on\.$/.test(h[1]))).toEqual([])
    }
  })
  it('has one line for a device that is on both sides, and shows no address as its name', () => {
    const ts = { id: 'aaaaaaa1', name: 'Den', reached: '100.99.98.97' }
    const den = (p, r = ts) => have(f({ nearby: near(pair('Den', 1, p)), remotes: [r] })).slice(2)
    expect(den({ used: NOW - 60, from: '192.168.1.31' })).toEqual([['Den', 'Its latest request did not come over Tailscale. This Mote reaches it over Tailscale.', null]])
    expect(den({ used: NOW - 60, from: '100.99.98.97' })).toEqual([['Den', 'Last asked over Tailscale 1 min ago.', true]])
    expect(den({}, { ...ts, name: 'Attic' }).map(h => h[0])).toEqual(['Den', 'Attic'])
    // without a name nothing says that they are one
    const bare = have(f({ nearby: near(pair('192.168.1.31', 1)), remotes: [{ ...ts, name: '100.99.98.97' }] })).slice(2)
    expect(bare.map(h => h[0])).toEqual(['A device without a name', 'A device without a name'])
  })
  it('claims nothing after a failed read', () => {
    for (const x of [{ ...f(), lost: true }, share(f(), { unread: true }), { ...f(), share: null }]) {
      expect(have(x)).toEqual([['This computer', 'The bridge does not answer, so Mote does not know how it stands.', null]])
      expect(awayGuide(x).lead).toMatch(/^Mote cannot try this/)
    }
  })
  it('puts the VPN first when one is on, and names a proxy only where the bridge has one', () => {
    const keys = x => awayGuide(x).parts.map(p => p.key)
    expect(keys(f())).toEqual(['tailscale', 'on', 'vpn', 'try'])
    expect(keys(f({}, { vpn: true }))).toEqual(['vpn', 'tailscale', 'on', 'try'])
    expect(all(f())).not.toMatch(/proxy/)
    expect(all({ ...f(), proxy: true })).toMatch(/We have not tried the two together/)
  })
  it('shows no address, promises nothing about a VPN, and links only to Tailscale', () => {
    for (const x of [f({}, { vpn: true }), f({ nearby: near(pair('Laptop', 1, { used: NOW - 60, from: '100.99.98.97' })) })]) expect(all(x)).not.toMatch(/\d+\.\d+\.\d+\.\d+/)
    const vpn = awayGuide(f()).parts.find(p => p.key === 'vpn')
    expect(vpn.lines.at(-1)).toBe('These can help. None of them is sure to.')
    for (const l of awayGuide(f()).parts.flatMap(p => p.links)) expect(l.href).toMatch(/^https:\/\/tailscale\.com\/docs\/[a-z/-]+$/)
  })
  it('says the same as the troubleshooting page', () => {
    const plain = s => s.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\*\*/g, '').replace(/’/g, "'").replace(/[“”]/g, '')
    const raw = readFileSync(new URL('../docs/troubleshooting.md', import.meta.url), 'utf8').split('### Reaching this Mote from away')[1].split('\n## ')[0]
    const doc = plain(raw)
    const guide = plain(awayGuide({ ...f(), proxy: true }).parts.flatMap(p => [...p.lines, ...p.steps.map(x => typeof x === 'string' ? x : stepText(x))]).join('\n'))
    for (const same of ['Mote opens nothing to the internet', 'with the same account', 'both show as connected in Tailscale', 'Leave it on and awake, with the bridge running', 'Tailscale disconnects when you sign out, unless Run unattended is on in its menu', '180 days by default', 'A VPN can block Tailscale', 'in most cases the two do not work together without a workaround', 'iOS and Android run only one VPN at a time', 'Turn the VPN off while you use Tailscale, on the computer or phone that has it', "let Tailscale's programs and its addresses go past the VPN, then connect Tailscale again", 'as soon as the VPN was on, also with split tunneling', 'a setting that lets chosen programs or addresses go around it', 'if it opens, it works', 'once (connect first)', "turn Wi-Fi off"]) {
      expect(guide, same).toContain(same); expect(doc, same).toContain(same)
    }
    for (const l of awayGuide(f()).parts.flatMap(p => p.links)) expect(raw).toContain(l.href)
  })
})

describe('uses: my phone as the remote', () => {
  const f = (more, s = { meet: true }, meet = { on: true, waiting: null }) => settings(facts({ wishes: ['remote'], pads: [pad('Pocket phone', 'a')], ...more }), s, { meet })
  it('every state', () => {
    expect(see('remote', facts())).toEqual(['off', 'No phone controls this Mote.'])
    expect(useState('remote', facts({ wishes: ['remote'] }))).toMatchObject({ state: 'waits', label: 'waits for a phone' })
    expect(useState('remote', facts({ wishes: ['remote'], pads: [{ id: 'a', inst: '', name: '' }] })).state).toBe('waits') // a code nobody used
    expect(see('remote', f())).toEqual(['checking', 'Looking for Pocket phone.'])
    expect(see('remote', f({ pads: [pad('Pocket phone', 'a', (NOW - 7200) * 1000)] }))).toEqual(['checking', 'Looking for Pocket phone. Pocket phone was last here 2 hours ago.'])
    expect(see('remote', f({ live: new Set(['a']) }))).toEqual(['works', 'Pocket phone is connected.'])
  })
  it('the meeting point off is named; one that waits says for what', () => {
    expect(useState('remote', f({ live: new Set(['a']) }, { meet: false }))).toMatchObject({ state: 'missing', setting: 'meet', action: { requests: [{ method: 'PUT', path: '/settings', body: { meet: true } }] } })
    expect(see('remote', f({}, undefined, { on: true, waiting: 'port' }))).toEqual(['missing', '“meeting point” is on, but another program uses its port.'])
    expect(see('remote', f({}, undefined, { on: true, waiting: 'new' }))[1]).toMatch(/has not started yet/)
  })
  it('not ticked: works only while a phone is connected', () => {
    const pads = [pad('Pocket phone', 'a', (NOW - 60) * 1000), pad('Tablet', 'b')]
    expect(see('remote', facts({ pads }))).toEqual(['off', 'Pocket phone was last here 1 min ago.'])
    expect(see('remote', facts({ pads, live: new Set(['a', 'b']) }))).toEqual(['works', 'Pocket phone and Tablet are connected.'])
  })
})

describe('uses: a TV or speaker', () => {
  const f = (s, info, wishes = ['tv']) => settings(facts({ wishes }), s, info)
  it('every state', () => {
    expect(see('tv', facts())).toEqual(['off', 'Only this computer can use the bridge.'])
    expect(see('tv', f({}, { lan: { on: true } }, []))).toEqual(['off', 'It is off once the bridge restarts.'])
    expect(useState('tv', f({}))).toMatchObject({ state: 'missing', setting: 'lan' })
    expect(useState('tv', f({ lan: true, discover: false }))).toMatchObject({ state: 'missing', setting: 'discover' })
    expect(see('tv', f({ lan: true }))).toEqual(['missing', 'The bridge has to restart first.'])
    expect(useState('tv', f({ lan: true }, { lan: { on: true } })).state).toBe('waits')
    expect(see('tv', f({ lan: true }, { lan: { on: true }, renderers: 2 }))).toEqual(['works', '2 devices found since the bridge started.'])
    expect(useState('tv', f({ lan: true }, { lan: { on: true }, renderers: 1 }, [])).state).toBe('works')
  })
})

describe('uses: every row', () => {
  it('has one known state, its word, words of its own and a press of one request', () => {
    const all = [facts(), facts({ wishes: KEYS }), both(), both({ wishes: KEYS }), settings(both({ wishes: KEYS }), { fromMotes: false, lan: true })]
    for (const f of all) {
      for (const k of KEYS) {
        const s = useState(k, f)
        expect(Object.keys(LABEL)).toContain(s.state)
        expect(s.label).toBeTruthy()
        expect(typeof s.words).toBe('string')
        if (s.action?.requests) expect(s.action.requests).toHaveLength(1)
      }
    }
  })
})

describe('uses: turning one on', () => {
  it('with no device nothing opens: only what asks nobody is set', () => {
    expect(plan('motes', true, facts())).toMatchObject({ requests: [{ method: 'PUT', path: '/settings', body: { fromMotes: true } }], keeps: [], wishes: ['motes'] })
    expect(plan('remote', true, facts())).toMatchObject({ requests: [], wishes: ['remote'] })
  })
  it('with a device, sharing comes last, without a link of its own', () => {
    const f = settings(facts({ nearby: near(pair('Laptop', 1, { stream: false })) }), { discover: false })
    expect(plan('motes', true, f).requests).toEqual([
      { method: 'PUT', path: '/settings', body: { fromMotes: true, discover: true } },
      { method: 'PUT', path: '/share', body: { on: true, wait: true, link: false } }
    ])
    expect(plan('motes', true, both()).requests).toEqual([])
  })
  it('never lets a pair play that its owner kept to the list', () => {
    const f = facts({ nearby: near(pair('Laptop', 1, { stream: false })) })
    for (const k of KEYS) expect((plan(k, true, f)?.requests ?? []).some(r => r.body.stream !== undefined), k).toBe(false)
  })
  it('asks nothing: the row said what it opens; away ticks sharing too', () => {
    expect(plan('away', true, facts()).wishes).toEqual(['motes', 'away'])
    for (const f of [facts(), both({ wishes: [] })]) for (const k of ['motes', 'away', 'remote', 'tv']) expect(plan(k, true, f).ask).toBeNull()
  })
  it('a phone, a TV, and a switch that cannot be set', () => {
    expect(plan('remote', true, facts({ pads: [pad('Pocket phone', 'a')] })).requests).toEqual([{ method: 'PUT', path: '/settings', body: { meet: true } }])
    expect(plan('tv', true, facts()).requests).toEqual([{ method: 'PUT', path: '/settings', body: { lan: true } }])
    expect(plan('motes', true, settings(facts(), {}, { fromMotes: { available: false } })).requests).toEqual([])
    expect(plan('tv', true, settings(facts(), {}, { locked: ['lan'] })).requests).toEqual([])
  })
  it('waits until how sharing stands is read', () => {
    const f = { ...both(), share: { available: false, unread: true } }
    expect([plan('motes', true, f), plan('motes', false, f), plan('away', false, f)]).toEqual([null, null, null])
  })
})

describe('uses: turning one off', () => {
  it('takes away what others get first, and says whom it meets', () => {
    const p = plan('motes', false, share(both(), { links: [{}] }))
    expect(p.requests).toEqual([
      { method: 'PUT', path: '/share', body: { on: false } },
      { method: 'PUT', path: '/settings', body: { fromMotes: false } }
    ])
    expect(p).toMatchObject({ keeps: [], wishes: [] })
    expect(p.ask.lines).toEqual([
      '“My Motes share with each other”',
      'Laptop can no longer see this Mote’s list or play from it, at once.',
      'The link you made for the list stops working too, until sharing is on again.',
      'They stay connected: turn it on again and it works as before.',
      'This Mote stops playing from your other Motes. Their lists still show here.'
    ])
    expect(plan('motes', false, share(both({ nearby: near() }), { links: [{}, {}] })).ask.lines[2]).toMatch(/^The 2 links you made for the list stop /)
  })
  it('on again gives back what there was', () => {
    const off = settings(share(both({ wishes: [] }), { on: false, wanted: false }), { fromMotes: false })
    const [a, b] = plan('motes', true, off).requests
    expect([a.body, b.body]).toEqual([{ fromMotes: true }, { on: true, wait: true, link: false }])
  })
  it('leaves on what another ticked one needs, and says which', () => {
    const p = plan('motes', false, both({ wishes: ['motes', 'away'] }))
    expect(p.requests).toEqual([])
    expect(p.keeps).toEqual(['Sharing and “play from your other Motes” stay on: “Reach this Mote when I’m away from home” needs them.'])
    expect(p.ask).toBeNull() // nobody loses anything
    const some = plan('motes', false, settings(both({ wishes: ['motes', 'tv'], remotes: [{ id: 'aaaaaaa1', name: 'Desk' }] }), { lan: true }))
    expect(some.ask.lines).toEqual(expect.arrayContaining(some.keeps))
    // the last one that needs it takes it along
    expect(plan('away', false, both({ wishes: p.wishes })).requests).toHaveLength(2)
  })
  it('a phone and a TV', () => {
    const f = settings(facts({ wishes: ['remote', 'tv'], pads: [pad('Pocket phone', 'a')] }), { meet: true, lan: true })
    expect(plan('remote', false, f)).toMatchObject({ requests: [{ body: { meet: false } }], wishes: ['tv'] })
    expect(plan('remote', false, f).ask.lines).toHaveLength(2)
    // the switch is the bridge's: a phone may be paired in another browser
    expect(plan('remote', false, { ...f, pads: [] }).ask.lines).toContain('A phone paired in another browser may not find this computer any more.')
    expect(plan('remote', false, settings({ ...f, pads: [] }, { meet: false })).ask).toBeNull()
    expect(plan('tv', false, f).ask).toBeNull()
    expect(plan('tv', false, f).requests).toEqual([{ method: 'PUT', path: '/settings', body: { lan: false } }])
    const fixed = plan('tv', false, settings(f, {}, { locked: ['lan'] }))
    expect(fixed.requests).toEqual([])
    expect(fixed.keeps).toEqual(['“lan mode” stays on: it was set when the bridge was started.'])
  })
  it('never lists a request that gives access, whatever is on and ticked', () => {
    const bools = [true, false]
    let seen = 0
    for (const shared of bools) {
      for (const stream of bools) {
        for (const on of bools) {
          for (let ticked = 0; ticked < 2 ** KEYS.length; ticked++) {
            const wishes = KEYS.filter((_, i) => ticked >> i & 1)
            const f = settings(share(both({ wishes, nearby: near(pair('Laptop', 1, { stream })), pads: [pad('Pocket phone', 'a')] }), { on: shared, wanted: shared }), { fromMotes: on, meet: on, lan: on, discover: on })
            for (const k of KEYS) {
              const p = plan(k, false, f)
              for (const r of p?.requests ?? []) { seen++; expect(gives(r), JSON.stringify(r)).toBe(false) }
              if (p) expect(p.wishes).toEqual(wishes.filter(w => w !== k))
            }
          }
        }
      }
    }
    expect(seen).toBeGreaterThan(100)
  })
})

describe('uses: answers that are not what they should be', () => {
  it('a switch that is no yes or no gives no row', () => {
    for (const v of [null, 1, 'true']) {
      expect(useState('tv', settings(facts(), { lan: v }))).toBeNull()
      expect(useState('remote', settings(facts(), { meet: v }))).toBeNull()
      expect(useState('motes', settings(facts(), { discover: v }))).toBeNull()
    }
    expect(useState('remote', settings(facts(), {}, { meet: null }))).toBeNull()
    expect(plan('tv', true, settings(facts(), { lan: null }))).toBeNull()
  })
  it('a reason nobody knows, also one named like a part of every object, gets the plain words', () => {
    for (const waiting of ['x', 'toString', '__proto__']) {
      expect(useState('motes', share(both(), { on: false, wanted: true, waiting })).words).toBe('Sharing is on, but has not started yet.')
      expect(useState('remote', settings(facts({ wishes: ['remote'], pads: [pad('Pocket', 'p1')] }), { meet: true }, { meet: { on: true, waiting } })).words).toMatch(/has not started yet/)
    }
  })
  it('a remote that is nothing is passed over', () => {
    const f = both({ remotes: [null, 7], wishes: ['motes', 'away'] })
    expect(useState('motes', f)).not.toBeNull()
    expect(useState('away', share(f, { tailscale: '100.101.102.103' }))).not.toBeNull()
  })
  it('a TV never ticked misses nothing while the bridge has to restart', () => {
    expect(see('tv', settings(facts(), { lan: true }))).toEqual(['off', 'It is on once the bridge restarts.'])
    expect(see('tv', settings(facts({ wishes: ['tv'] }), { lan: true }))[0]).toBe('missing')
  })
  it('a ticked use without a row here keeps nothing on', () => {
    const f = both({ wishes: ['motes', 'away'] })
    delete f.share.tailscale
    expect(useState('away', f)).toBeNull()
    expect(plan('motes', false, f).requests.map(r => r.path)).toEqual(['/share', '/settings'])
  })
})

/* ---- the tab, the first run, the line ---- */

const row = (asked, f, key) => tabModel(asked, f).rows.find(r => r.key === key)
const remote = (name, i, more) => ({ id: `aaaaaaa${i}`, name, addr: `192.168.1.${i}:6683`, reached: null, ...more })
const old = { info: { torrents: { known: 0 }, settings: { discover: true, meet: false, lan: false, fromMotes: false }, locked: [], fromMotes: { available: true } }, share: { available: true, on: false, links: [] }, nearby: near(), remotes: [], pads: [] }

describe('uses: the tab', () => {
  it('has every use, and says when a newer bridge may have more', () => {
    const m = tabModel(true, facts())
    expect(m.rows.map(r => r.key)).toEqual(['base', 'motes', 'away', 'remote', 'address', 'fetch', 'tv'])
    expect(tabModel(true, facts({ gate: null }))).toMatchObject({ fewer: true })
    // Android: no newer bridge would have it there
    const android = facts({ gate: gate({ can: { stop: true, vpn: false, proxy: false, why: 'android' } }) }); android.info.wants = { can: false, why: 'android' }
    expect(tabModel(true, android)).toMatchObject({ fewer: false })
    expect(tabModel(true, android).rows.map(r => r.key)).toEqual(['base', 'motes', 'away', 'remote', 'tv'])
    expect(m).toMatchObject({ ready: true, fewer: false })
    expect(tabModel(true, facts({ nearby: null }))).toMatchObject({ fewer: true })
    expect(tabModel(true, facts({ share: { available: false, unread: true } })).ready).toBe(false)
  })
  it('shows an owner who was never asked what works as ticked, and keeps it with the first tick', () => {
    const f = both({ wishes: [] })
    expect(row(false, f, 'motes')).toMatchObject({ ticked: true, state: 'works' })
    expect(row(false, f, 'remote').ticked).toBe(false)
    expect(row(true, f, 'motes').ticked).toBe(false) // asked, and not wanted
    expect(press('remote', true, false, f).wishes).toEqual(['motes', 'remote'])
    expect(press('motes', false, false, f).wishes).toEqual([])
    expect(tickedOf(false, settings(facts(), { lan: true }))).toEqual(['tv'])
    expect(tickedOf(false, facts())).toEqual([])
    expect(press('address', true, false, f)).toBeNull()
  })
  it('says in the row what a press opens, and what an older bridge does beside it', () => {
    const f = share(both({ wishes: [] }), { on: false, wanted: false })
    const opens = (x, asked = true) => row(asked, x, 'motes').opens
    expect(opens(f)).toMatch(/^Only Motes you connected.*makes a link/)
    expect(opens({ ...f, nearby: { ...f.nearby, timed: true } })).toMatch(/never lent\.$/)
    expect(opens(share(f, { links: [{ id: 'x' }] }))).toMatch(/never lent\. The link you made for the list works again too\.$/)
    expect(opens({ ...f, wishes: ['motes'] })).toMatch(/makes a link/) // its button turns sharing on
    expect(opens(both())).toBe('')
    expect(opens(settings(both(), { fromMotes: false }))).toBe('') // a button that lets nobody in
    expect(opens(both({ nearby: near(pair('Den', 1, { stream: false })) }))).toMatch(/^Only Motes/)
    expect(row(true, facts({ wishes: ['tv'] }), 'tv').opens).toMatch(/^Any device on your network/)
    expect(row(true, facts(), 'base').opens).toBe('')
    // the button of a ticked row says what the meeting point opens
    const phone = settings(facts({ wishes: ['remote'], pads: [pad('Pocket phone', 'a')] }), { meet: false })
    expect(row(true, phone, 'remote').opens).toBe(USES.find(u => u.key === 'remote').opens)
    expect(row(true, settings(phone, { meet: true }, { meet: { on: true, waiting: null } }), 'remote').opens).toBe('')
  })
  it('M1: “away” says that it turns on the first one at home too, and that old links work again', () => {
    const f = share(both({ wishes: [] }), { on: false, wanted: false, links: [{ id: 'x' }] })
    const opens = x => row(true, x, 'away').opens
    expect(press('away', true, true, f).requests[0]).toMatchObject({ path: '/share', body: { on: true } })
    expect(opens(f)).toBe('Mote never opens this computer to the internet. Away from home it works only with Tailscale. This also turns on “My Motes share with each other”, at home too. The link you made for the list works again too.')
    const three = share(f, { links: [{}, {}, {}] })
    for (const timed of [undefined, true]) expect(opens({ ...three, nearby: { ...f.nearby, timed } }), timed).toMatch(/The 3 links you made for the list work again too\.$/)
    expect(opens({ ...f, wishes: ['motes'] })).not.toMatch(/also turns on/)
    expect(opens(share(f, ON))).not.toMatch(/link/) // it is on already
  })
  it('M3: after a failed read nothing says “works”, and nothing can be pressed', () => {
    const f = settings(both({ wishes: ['motes', 'remote'], pads: [pad('Pocket phone', 'a')], live: new Set(['a']) }), { meet: false })
    expect(tabModel(true, f).rows.filter(r => r.state === 'works').length).toBeGreaterThan(1)
    const m = tabModel(true, { ...f, lost: true })
    expect(m.ready).toBe(false)
    expect(m.rows.map(r => r.ticked)).toEqual(tabModel(true, f).rows.map(r => r.ticked))
    expect(m.rows[0]).toMatchObject({ fixed: true, state: 'missing', words: 'The bridge does not answer.' })
    for (const r of m.rows.slice(1)) expect([r.state, r.label, r.words, r.action, r.opens], r.key).toEqual(['off', 'not known', '', null, ''])
    expect(devices(f).some(d => d.dot)).toBe(true)
    expect(devices({ ...f, lost: true }).map(d => [d.dot, d.text])).toEqual(devices(f).map(d => ['', d.kind]))
    expect(tabModel(true, { ...f, lost: false })).toEqual(tabModel(true, f))
  })
  it('asks only where somebody is cut off', () => {
    const ask = (key, f) => press(key, false, true, f).ask
    const off = more => both({ nearby: near(), remotes: [], ...more })
    expect(ask('motes', off())).toBeNull()
    expect(ask('motes', share(off(), { links: [{}] }))).not.toBeNull()
    expect(ask('motes', off({ remotes: [remote('Den', 1)] }))).not.toBeNull()
    expect(ask('motes', off({ nearby: near(pair('Den', 1)) }))).not.toBeNull()
  })
})

describe('uses: your devices', () => {
  it('is one row for a Mote that shares both ways, when name and address fit', () => {
    const f = both({ remotes: [remote('Laptop', 1)], states: new Map([['aaaaaaa1', 'online']]) })
    expect(devices(f)).toEqual([{ k: 'mote:p0000001', name: 'Laptop', kind: 'Mote', dot: 'live', text: 'Mote · shares both ways', pid: 'p0000001', rid: 'aaaaaaa1', pad: null }])
    expect(devices({ ...f, remotes: [remote('Laptop', 9)] })).toHaveLength(2) // another address
    // one code made both (0.11): the bridge says so, whatever the names and addresses
    expect(devices({ ...f, remotes: [remote('Den', 9, { pair: 'p0000001' })] })).toEqual([expect.objectContaining({ pid: 'p0000001', rid: expect.any(String) })])
    expect(devices({ ...f, remotes: [remote('Laptop', 1, { pair: 'p0000009' })] })).toHaveLength(2) // its pair is gone
    expect(devices({ ...f, remotes: [remote('Desk', 1)] })).toHaveLength(2) // another name
    expect(devices({ ...f, remotes: [remote('Laptop', 1), remote('Laptop', 1, { id: 'aaaaaaa2' })] })).toHaveLength(3) // no telling which
    expect(devices({ ...f, nearby: near(pair('Laptop', 1), pair('Laptop', 2, { from: '192.168.1.1' })) })).toHaveLength(3)
  })
  it.each([
    [{ nearby: near(pair('Den', 1, { used: NOW - 120 })), remotes: [] }, ON, 'Mote · plays from this one · last asked 2 min ago', 'live'],
    [{ nearby: near(pair('Den', 1, { stream: false, new: true })), remotes: [] }, ON, 'Mote · sees this one’s list · new', ''],
    [{ nearby: near(pair('Den', 1)), remotes: [] }, { on: false, wanted: false }, 'Mote · sharing is off here', ''],
    [{ nearby: near(), remotes: [remote('Den', 1)], states: new Map() }, ON, 'Mote · this one sees its list · looking for it', 'wait'],
    [{ nearby: near(), remotes: [remote('Den', 1)], states: new Map([['aaaaaaa1', 'offline']]) }, ON, 'Mote · this one sees its list · not reached now', ''],
    [{ nearby: near(), remotes: [remote('Den', 1, { addr: 7 })], states: new Map([['aaaaaaa1', 'bad']]) }, ON, 'Mote · this one sees its list · no list from it now', ''],
    [{ nearby: near(), remotes: [remote('Den', 1)] }, ON, 'Mote · this one plays from it', 'live']
  ])('words %#', (more, s, text, dot) => {
    expect(devices(share(both({ states: new Map([['aaaaaaa1', 'online']]), ...more }), s))).toMatchObject([{ name: 'Den', text, dot }])
  })
  it('lists the phones after the Motes', () => {
    const f = facts({ pads: [pad('Pocket', 'p1', (NOW - 60) * 1000), pad('Sofa', 'p2'), pad('Hall', 'p3')], live: new Set(['p3']) })
    expect(devices(f).map(d => [d.pad, d.text, d.dot])).toEqual([['p1', expect.stringMatching(/^remote · last here 1 min/), ''], ['p2', 'remote · not here yet', ''], ['p3', 'remote · connected', 'live']])
  })
  it('says what removing ends', () => {
    expect(removal({ name: 'Den', pid: 'p', rid: 'r' }).lines).toHaveLength(2)
    expect(removal({ name: 'Den', pid: 'p' }).lines).toEqual([expect.stringMatching(/no longer see/)])
    expect(removal({ name: 'Den', rid: 'r' }).lines).toEqual([expect.stringMatching(/forgets it/)])
    expect(removal({ name: 'Pocket', pad: 'x' })).toMatchObject({ title: 'remove Pocket?', lines: [expect.stringMatching(/loses control/)] })
  })
})

describe('uses: who is greeted how', () => {
  const say = (o, f) => greet({ bridge: true, asked: false, seen: false, lan: false, app: false, paired: true, empty: true, kept: false, facts: { ...old, ...f }, ...o })
  it('shows the first run only on a Mote where nothing was ever set up, right after its first pairing', () => {
    expect(say()).toBe('screen')
    expect(say({ facts: null })).toBe('wait')
    expect(say({ seen: true })).toBe('screen')
    for (const o of [{ paired: false }, { app: true }, { empty: false }, { kept: true }, { facts: { unread: true } }]) {
      expect(say(o), JSON.stringify(o)).toBe('line')
      expect(say({ ...o, seen: true }), JSON.stringify(o)).toBeNull()
    }
    for (const o of [{ bridge: false }, { asked: true }, { lan: true }]) expect(say(o), JSON.stringify(o)).toBeNull()
  })
  it.each([
    ['a pair', { nearby: near(pair('Den', 1)) }], ['a remote', { remotes: [remote('Den', 1)] }], ['a phone', { pads: [pad('Pocket', 'p1')] }],
    ['a link', { share: { ...old.share, links: [{}] } }], ['sharing', { share: { ...old.share, ...ON } }], ['no word on sharing', { share: null }], ['no word on pairs', { nearby: null }],
    ['torrents', { info: { ...old.info, torrents: { known: 1 } } }], ['an older bridge', { info: { ...old.info, torrents: undefined } }],
    ...['meet', 'lan'].map(k => [k, { info: { ...old.info, settings: { ...old.info.settings, [k]: true } } }])
  ])('%s: only the line', (_, f) => expect(say({}, f)).toBe('line'))
  it('shows it also where playing from other Motes is on from the start (0.12), and start then has nothing to send', () => {
    const info = { ...old.info, settings: { ...old.info.settings, fromMotes: true } }
    expect(say({}, { info })).toBe('screen')
    expect(startPlan(FIRST, settings(facts(), { fromMotes: true }))).toEqual({ requests: [], wishes: FIRST })
  })
})

describe('uses: the first run', () => {
  it('ticks two, not away from home, says what each opens, and start only lets this Mote play from the others', () => {
    expect(FIRST).toEqual(['motes', 'remote'])
    expect(firstRows(facts()).map(r => r.key)).toEqual(['motes', 'away', 'remote', 'tv'])
    for (const r of firstRows(facts())) expect(r.opens && r.tag, r.key).toBeTruthy()
    expect(startPlan(FIRST, facts())).toEqual({ requests: [{ method: 'PUT', path: '/settings', body: { fromMotes: true } }], wishes: FIRST })
    expect(startPlan([], facts())).toEqual({ requests: [], wishes: [] })
    // a tick takes along what it needs, visibly, both ways
    expect(pick([], 'away', true)).toEqual(['motes', 'away'])
    expect(pick(['motes', 'away', 'tv'], 'motes', false)).toEqual(['tv'])
    expect(pick(['motes', 'away'], 'away', false)).toEqual(['motes'])
    expect(pick(['motes'], 'tv', true)).toEqual(['motes', 'tv'])
    expect(startPlan(['tv', 'motes', 'fetch'], facts())).toEqual({ requests: [{ method: 'PUT', path: '/settings', body: { lan: true, fromMotes: true } }], wishes: ['motes', 'fetch', 'tv'] })
  })
})

describe('uses: keep my address from strangers', () => {
  const g = more => facts({ gate: gate(more) })
  const r = f => row(true, f, 'address')
  it('is ticked when the bridge has something set, and never from the pref', () => {
    expect(r(facts({ wishes: ['address'] }))).toMatchObject({ ticked: false, state: 'off', words: 'Torrents use this computer’s normal connection.', traffic: false })
    expect(r(g(PROXIED))).toMatchObject({ ticked: true, state: 'works', traffic: true })
    expect(tickedOf(false, g(PROXIED))).toEqual(['address'])
    expect(press('tv', true, false, g(PROXIED)).wishes).toEqual(['tv'])
  })
  it('says how it stands in the words of “torrent traffic”', () => {
    expect(r(g(PROXIED)).words).toMatch(/^Torrents and plugin requests go through the proxy at proxy\.example\.org\. .*Your own Motes still talk to each other directly\.$/)
    expect(r(g({ ...VPN, way: 'vpn', hold: { id: 'a1', name: 'Tunnel One', kind: 'tunnel', v6: true } }))).toMatchObject({ ticked: true, state: 'works', words: expect.stringMatching(/^Torrents connect only through Tunnel One\./) })
    const closed = why => r(g({ ...PROXIED, way: 'closed', why }))
    expect(closed('proxy-down')).toMatchObject({ ticked: true, state: 'missing', label: 'stopped', words: 'The proxy is not answering.', traffic: true })
    expect(closed('starting').state).toBe('checking')
    expect(closed('stopped')).toMatchObject({ ticked: true, state: 'missing', label: 'stopped' })
    // stopped or still to be chosen, with nothing set: that is no protection to untick
    for (const why of ['stopped', 'choose']) expect(r(g({ way: 'closed', why, stop: why === 'stopped' })), why).toMatchObject({ ticked: false, state: 'off', traffic: true })
    expect(r(g({ trying: true })).state).toBe('checking')
    expect(r(g({ vpn: 'likely' })).words).toMatch(/seems to send through a VPN\. Mote does not hold to it/)
  })
  it('without the bridge’s stream says that it is not known, and nothing can be pressed', () => {
    for (const x of [PROXIED, {}, { way: 'closed', why: 'stopped', stop: true }]) {
      expect(r(facts({ gate: shownGate(gate(x), false) }))).toMatchObject({ state: 'off', label: 'not known', words: GATE_TEXT.notKnown, locked: true, opens: '', traffic: false, action: null })
    }
  })
  it('a proxy whose check failed, or that never passed one, does not “work”', () => {
    const p = (more, g) => r({ ...facts(), gate: gate({ ...PROXIED, proxy: { ...PROXIED.proxy, ...more }, ...g }) })
    const again = { label: 'check again', act: 'check' }
    for (const state of ['suspect', 'tampered']) expect(p({ state })).toMatchObject({ state: 'missing', label: 'one thing is missing', words: expect.stringMatching(/Its last check failed/), action: again })
    expect(p({ state: 'suspect' }, { way: 'closed', why: 'proxy-tampered' })).toMatchObject({ label: 'stopped', action: again })
    expect(p({ state: 'suspect' }, { editable: false }).action).toBe(null)
    expect(p({ check: 'never', checkedAgo: null })).toMatchObject({ state: 'checking', label: 'not checked yet', words: expect.stringMatching(/Not checked for tampering yet\./), action: null })
    expect(p({ check: 'unknown', checkedAgo: null }).label).toBe('not checked yet')
    expect(p({ check: 'unknown', checkedAgo: 60 }).state).toBe('works') // one passed before
  })
  it('stopped by hand: whatever is chosen, torrents stay stopped until “go on”', () => {
    const stop = { way: 'closed', why: 'stopped', stop: true }
    for (const x of [stop, { ...PROXIED, ...stop }]) expect(r(g(x)).words).toBe('You stopped torrents and plugin requests. They stay stopped until you press “go on”.')
  })
  it('says before it is unticked that the proxy’s login is forgotten', () => {
    expect(r(g({ ...PROXIED, proxy: { ...PROXIED.proxy, auth: true } })).opens).toBe(GATE_TEXT.offSays + ' Mote then forgets the proxy’s login.')
  })
  it('says beside the tick what the next press comes to', () => {
    expect(r(g()).opens).toMatch(/^Ticking it asks for a proxy\./)
    expect(r(g()).does).not.toMatch(/VPN/) // this bridge cannot hold to one
    expect(r(g(VPN)).opens).toMatch(/^Ticking it asks for your VPN or a proxy\./)
    expect(r(g(PROXIED)).opens).toBe(GATE_TEXT.offSays)
    expect(r(g({ ...PROXIED, editable: false }))).toMatchObject({ locked: true, opens: GATE_TEXT.elsewhere, ticked: true })
  })
})

describe('uses: let my other Motes download here', () => {
  const f = (pairs, more) => both({ nearby: near(...pairs), ...more })
  const lap = more => pair('Laptop', 1, more); const den = more => pair('Den', 2, more)
  const may = (pid, on) => ({ method: 'PUT', path: '/nearby/pairs/' + pid, body: { fetch: on } })
  const r = x => row(true, x, 'fetch')
  it('one device: the tick allows it, and says so before', () => {
    expect(r(f([lap()]))).toMatchObject({ ticked: false, state: 'off', opens: 'What Laptop picks starts here at once, under this computer’s address.' })
    expect(press('fetch', true, true, f([lap()]))).toMatchObject({ requests: [may('p0000001', true)], ask: null, wishes: ['motes', 'fetch'] })
  })
  it('several: none is allowed by the tick, and the row asks for the first', () => {
    const two = f([lap({ new: true }), den(), pair('Attic', 3)])
    expect(press('fetch', true, true, two).requests).toEqual([])
    expect(r(two).opens).toMatch(/^You allow it for each device\./)
    const on = r({ ...two, wishes: ['motes', 'fetch'] })
    expect(on).toMatchObject({ ticked: true, state: 'missing', setting: 'may', action: null, mine: [{ pid: 'p0000001', name: 'Laptop' }] })
    expect(on.ticks.map(t => [t.label, t.on])).toEqual([['Den', false], ['Attic', false]])
    expect(on.ticks[0]).toMatchObject({ requests: [{ ...may('p0000002', true), name: 'Den' }], ask: null })
    expect(on.caption).toBe('') // the words name the switch
    expect(on.opens).toMatch(/starts here at once/) // beside the ticks too
  })
  it('never one that was not said to be the owner’s', () => {
    const x = f([lap({ new: true })], { wishes: ['motes', 'fetch'] })
    expect(press('fetch', true, true, { ...x, wishes: [] }).requests).toEqual([])
    expect(r(x)).toMatchObject({ state: 'missing', action: null, mine: [{ name: 'Laptop' }], words: 'Say first that Laptop is yours.' })
    expect(r(x).ticks).toBeUndefined()
  })
  it('turns sharing and the row above on first, and says so', () => {
    const x = share(settings(f([lap()], { wishes: [] }), { fromMotes: false }), { on: false, wanted: false })
    expect(press('fetch', true, true, x).requests.map(q => q.path)).toEqual(['/settings', '/share', '/nearby/pairs/p0000001'])
    expect(r(x).opens).toMatch(/This also turns on “My Motes share with each other”\./)
  })
  it('is ticked by a permission given elsewhere; unticking takes them all away, asks, and leaves sharing', () => {
    const x = f([lap({ fetch: true, used: NOW - 60 }), den({ fetch: true })], { wishes: [] })
    expect(r(x)).toMatchObject({ ticked: true, state: 'works', words: 'Laptop and Den can download on this computer, under this computer’s address. Last heard from 1 min ago.' })
    const p = press('fetch', false, true, x)
    expect(p.requests).toEqual([{ ...may('p0000001', false), name: 'Laptop' }, { ...may('p0000002', false), name: 'Den' }])
    expect(p.ask.lines[1]).toBe('Laptop and Den can no longer download here. What waits or runs for them ends at once.')
    expect(press('fetch', false, true, f([lap()], { wishes: ['motes', 'fetch'] }))).toMatchObject({ requests: [], ask: null, wishes: ['motes'] })
  })
  it('says the way it goes, that it asks, and when nothing starts', () => {
    const x = g => ({ ...f([lap({ fetch: true, fetchAsk: true, used: NOW - 60 })]), gate: gate(g) })
    expect(r(x(PROXIED)).words).toMatch(/through your proxy\. Last heard/)
    expect(r(x(PROXIED)).each).toMatchObject({ label: 'ask me each time', on: true })
    expect(r(x(PROXIED)).opens).toBe('Without “ask me each time” a pick starts at once, through your proxy.')
    expect(r({ ...x({ ...PROXIED, editable: false }) }).words).toMatch(/Mote asks you each time\./) // no tick there
    expect(r(x({ way: 'closed', why: 'stopped', stop: true }))).toMatchObject({ state: 'missing', label: 'stopped', words: expect.stringMatching(/but nothing starts now\. You stopped torrents and plugin requests/) })
    expect(r(f([lap({ fetch: true })]))).toMatchObject({ state: 'waits' })
    expect(r(share(f([lap({ fetch: true })]), { on: false, wanted: false }))).toMatchObject({ state: 'missing', setting: 'share' })
    expect(r(f([], { wishes: ['motes', 'fetch'] })).state).toBe('waits')
  })
  it('only a page on the bridge’s own computer may change it', () => {
    for (const x of [f([lap()]), f([lap()], { wishes: ['fetch'] }), f([lap({ fetch: true })])]) {
      const far = { ...x, gate: gate({ editable: false }) }
      expect(r(far)).toMatchObject({ locked: true, action: null, opens: GATE_TEXT.elsewhere })
      for (const on of [true, false]) expect(press('fetch', on, true, far)).toBe(null)
    }
  })
  it('does not say “works” while the bridge’s stream is lost', () => {
    const x = { ...f([lap({ fetch: true, used: NOW - 60 })]), gate: shownGate(gate(), false) }
    expect(r(x)).toMatchObject({ label: 'not known', words: GATE_TEXT.notKnown, locked: true, opens: '' })
    expect(press('fetch', false, true, x)).toBe(null)
  })
  it('takes the permission from every device, and names those that kept it', async () => {
    const all = press('fetch', false, true, f([lap({ fetch: true }), den({ fetch: true }), pair('Attic', 3, { fetch: true })])).requests
    const run = async bad => {
      const asked = []
      const said = await send(all, { may: async pid => { asked.push(pid); if (bad[pid]) throw Object.assign(new Error('x'), { status: bad[pid] }) } }).then(() => '', e => e.message)
      expect(asked).toEqual(['p0000001', 'p0000002', 'p0000003'])
      return said
    }
    expect(await run({})).toBe('')
    expect(await run({ p0000001: 404 })).toBe('') // that device is gone
    expect(await run({ p0000001: 500, p0000002: 404 })).toBe('This could not be changed for Laptop. Try again.')
    expect(await run({ p0000001: 500, p0000003: 409 })).toBe('This could not be changed for Laptop and Attic. Try again.')
    await expect(send([may('p0000001', true), may('p0000002', true)], { may: async () => { throw new Error('no') } })).rejects.toThrow('no') // giving stops at the first
  })
  it('sends the permission through its own call', async () => {
    const asked = []
    await send([may('p0000001', true), { path: '/nearby/pairs/p0000002', body: { stream: true } }], { may: async (...a) => { asked.push(['may', ...a]) }, stream: async (...a) => { asked.push(['stream', ...a]) } })
    expect(asked).toEqual([['may', 'p0000001', { fetch: true }], ['stream', 'p0000002', true]])
  })
})

describe('uses: what goes to the bridge', () => {
  // a bridge that writes down what it is asked, and answers as older files make it answer
  const bridge = answers => {
    const asked = []
    const get = path => async () => { asked.push('GET ' + path); if (answers[path] instanceof Error) throw answers[path]; return answers[path] }
    return {
      asked,
      read: { info: get('/bridge'), share: get('/share'), nearby: get('/nearby'), remotes: get('/remotes') },
      write: { settings: async b => { asked.push(['settings', b]); if (b.meet) throw new Error('not saved') }, share: async b => { asked.push(['share', b]) }, stream: async (pid, on) => { asked.push(['stream', pid, on]) } }
    }
  }
  it('is only read on load, whatever was set up before, and the rows say what it amounts to', async () => {
    const was = both({ wishes: [] })
    const b = bridge({ '/bridge': was.info, '/share': was.share, '/nearby': was.nearby, '/remotes': was.remotes })
    const f = { ...was, ...await readAll(b.read) }
    expect(greet({ bridge: true, paired: true, empty: true, facts: f })).toBe('line')
    expect(row(false, f, 'motes').state).toBe('works')
    devices(f); firstRows(f)
    expect(b.asked).toEqual(['GET /bridge', 'GET /share', 'GET /nearby', 'GET /remotes'])
  })
  it('one answer that fails leaves it unread', async () => {
    expect(await readAll(bridge({ '/share': new Error('x') }).read)).toEqual({ unread: true })
  })
  it('goes one after the other and stops at the first that fails', async () => {
    const b = bridge({})
    await send([{ path: '/share', body: { on: false } }, { path: '/nearby/pairs/p0000001', body: { stream: true } }], b.write)
    await expect(send([{ path: '/settings', body: { meet: true } }, { path: '/share', body: { on: true } }], b.write)).rejects.toThrow('not saved')
    expect(b.asked).toEqual([['share', { on: false }], ['stream', 'p0000001', true], ['settings', { meet: true }]])
  })
})

describe('uses: the words', () => {
  it('has them all, and no pref longer than the library keeps', () => {
    for (const [k, v] of Object.entries(TEXT)) expect([v].flat().every(x => typeof x === 'string' && x), k).toBe(true)
    expect(LINE_PREF).not.toBe(PREF)
  })
})

describe('uses: every switch is set in its row', () => {
  const lap = more => pair('Laptop', 1, more); const den = more => pair('Den', 2, more)
  const paired = (...p) => both({ wishes: KEYS, nearby: near(...p) })
  const states = [
    facts(), facts({ wishes: KEYS }), both(), both({ wishes: KEYS }),
    settings(both({ wishes: KEYS }), { fromMotes: false }), settings(both({ wishes: KEYS }), { discover: false }),
    settings(both({ wishes: KEYS }), { fromMotes: false }, { locked: ['fromMotes'] }),
    share(both({ wishes: KEYS }), { on: false, wanted: false }), share(both({ wishes: [] }), { waiting: 'port' }),
    share(facts({ nearby: near(lap({ stream: false })) }), ON),
    paired(lap({ stream: false }), den({ stream: false })), paired(lap({ stream: false, new: true })),
    paired(lap({ fetch: true }), den()), { ...paired(lap(), den()), gate: gate({ editable: false }) },
    { ...paired(lap({ fetch: true, fetchAsk: true })), gate: gate({ way: 'closed', why: 'stopped', stop: true }) },
    settings(facts({ wishes: ['remote'], pads: [pad('Pocket phone', 'a')] }), { meet: false }),
    settings(facts(), { lan: true }), settings(facts({ wishes: ['tv'] }), { lan: true }), settings(facts({ wishes: ['tv'] }), { lan: false }, { lan: { on: false }, locked: ['lan'] }),
    settings(facts(), { lan: true }, { lan: { on: true }, locked: ['lan'] }), settings(facts(), { lan: false }, { lan: { on: true } }),
    { ...facts({ wishes: KEYS }), gate: gate({ ...VPN, way: 'closed', why: 'stopped', stop: true }) },
    { ...facts({ wishes: KEYS }), gate: gate({ ...VPN, way: 'closed', why: 'retie', hold: { name: 'tun', kind: 'tunnel', v6: true } }) },
    { ...facts({ wishes: KEYS }), gate: gate({ way: 'closed', why: 'stopped', stop: true, editable: false }) }
  ]
  it('a named switch has a control, or plain words why not', () => {
    let named = 0
    for (const f of states) {
      for (const x of tabModel(true, f).rows) {
        if (!x.setting) continue
        named++
        const control = x.action || x.ticks || x.mine
        const why = x.words.includes('cannot be changed here') || x.opens === GATE_TEXT.elsewhere || x.words.includes('set when the bridge was started')
        expect(!!control || why, `${x.key}: ${x.words}`).toBe(true)
      }
    }
    expect(named).toBeGreaterThan(20)
  })
  it('no row leads to another tab, in its model or in its words', () => {
    for (const f of states) {
      const text = JSON.stringify(tabModel(true, f).rows)
      expect(text).not.toMatch(/href|#\/|under settings|is off under devices|[Ss]ay under devices/)
    }
  })
  it('go on, and a restart, are pressed from the row that names them', () => {
    const stopped = { ...facts({ wishes: KEYS }), gate: gate({ way: 'closed', why: 'stopped', stop: true }) }
    expect(useState('address', stopped).action).toEqual({ label: 'go on', act: 'go' })
    expect(useState('address', { ...stopped, gate: gate({ way: 'closed', why: 'stopped', stop: true, editable: false }) }).action ?? null).toBe(null)
    expect(row(true, { ...paired(lap({ fetch: true })), gate: stopped.gate }, 'fetch')).toMatchObject({ traffic: true, action: { act: 'go' } })
    const waits = row(true, settings(facts({ wishes: ['tv'] }), { lan: true }), 'tv')
    expect(waits.action).toEqual({ label: 'restart now', act: 'restart' })
    expect(waits.opens).toMatch(/Any device on your network/)
    expect(useState('tv', settings(facts(), { lan: true }))).toMatchObject({ action: { act: 'restart' }, also: { label: 'turn it off', requests: [{ body: { lan: false } }] } })
    expect(useState('tv', settings(facts(), { lan: false }, { lan: { on: true } })).action.act).toBe('restart')
    expect(useState('tv', settings(facts(), { lan: true }, { lan: { on: true }, locked: ['lan'] })).words).toBe('“lan mode” stays on: it was set when the bridge was started.')
  })
  it('sharing that only the list is on for is turned off where that is said, asked about where somebody is cut off', () => {
    const s = useState('motes', share(facts({ nearby: near(lap({ stream: false })) }), ON))
    expect(s.action).toMatchObject({ label: 'turn sharing off', requests: [{ path: '/share', body: { on: false } }], ask: { yes: 'turn it off' } })
    expect(useState('motes', share(facts(), ON)).action.ask).toBeNull()
  })
  it('one tick per Mote that may play or download, off again where it is on', () => {
    const f = paired(lap(), den({ stream: false }))
    expect(useState('motes', f).ticks.map(t => [t.label, t.on, t.requests[0].body.stream, t.ask])).toEqual([['Laptop', true, false, null], ['Den', false, true, null]])
    expect(useState('motes', f).caption).toBe('can play from here')
    const g = paired(lap({ fetch: true }), den())
    expect(useState('fetch', g).ticks[0].ask.lines).toEqual([expect.stringMatching(/^Laptop can no longer download here/), expect.any(String)])
    expect(useState('fetch', g).each.requests.map(r => r.body)).toEqual([{ fetchAsk: true }])
    expect(row(true, g, 'fetch').opens).toMatch(/starts here at once/) // Den’s tick opens
    expect(row(true, { ...g, gate: gate({ editable: false }) }, 'fetch').ticks).toBeUndefined()
  })
})

describe('uses: the step on the other Mote', () => {
  const silent = (more, b) => both({ listings: new Map(), ...more, ...b })
  const steps = f => useState('motes', f).steps.map(stepText)
  it('names the device, the path and the press, with what this Mote is called there', () => {
    const f = silent({ remotes: [{ id: 'aaaaaaa1', name: 'study', via: 'nearby', addr: '192.168.1.2:6683' }], nearby: checkNearby({ available: true, lends: true, name: 'desk', pairs: [pair('study', 1)] }) })
    f.states = new Map([['aaaaaaa1', 'online']])
    expect(steps(f)).toEqual(['On study: settings, this mote, tick desk under “My Motes share with each other”.'])
    expect(stepText(useState('motes', { ...f, nearby: near(pair('study', 1)) }).steps[0])).toContain('tick this computer under')
  })
  it('two at most, one for each Mote', () => {
    const remotes = [1, 2, 3].map(i => ({ id: `aaaaaaa${i}`, name: `pc${i}`, via: 'nearby', addr: `192.168.1.${i}:6683` }))
    const f = silent({ remotes, nearby: near(pair('Laptop', 1)) })
    f.states = new Map(remotes.map(r => [r.id, 'online']))
    expect(steps(f)).toHaveLength(2)
  })
  it('one connected with a link has no tick there: a new code, then this computer', () => {
    const f = silent({ remotes: [{ id: 'aaaaaaa1', name: 'study', via: 'link', addr: '192.168.1.2:6683' }] })
    f.states = new Map([['aaaaaaa1', 'online']])
    expect(steps(f)).toEqual(['On study: devices, sharing, press “new link” and tick “can play from here”.', 'On this computer: open that code within 10 minutes.'])
  })
})
