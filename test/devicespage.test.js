import { describe, it, expect } from 'vitest'
import { TEXT, devicesModel, findSwitch, foundRows, joinDevices, whoseOf } from '../js/devicespage.js'
import { checkNearby } from '../js/nearby.js'

const NOW = 1_800_000_000
const ON = { available: true, on: true, links: [] }
const pair = (name, n = 1, over = {}) => ({ pid: 'p000000' + n, name, ip: '192.168.1.' + (20 + n), made: NOW - 86400, used: NOW - 20, from: null, stream: true, via: null, isNew: false, back: false, fetch: false, fetchAsk: false, fetchRoom: null, ...over })
const remote = (name, n = 1, over = {}) => ({ id: 'aaaaaaa' + n, name, addr: `192.168.1.${20 + n}:6683`, added: NOW - 86400, via: 'nearby', ...over })
const near = (pairs = [], over = {}) => ({ name: 'Desk', visible: false, asks: true, here: true, allowed: false, elsewhere: false, port: true, lends: true, timed: true, left: null, pairs, ...over })
const step = (id, over = {}) => ({ id, name: 'x', on: false, isNew: false, asks: false, state: 'off', last: 0, waits: 0, kept: 0, full: 0, removed: 0, ...over })
const facts = (over = {}) => ({ bridge: true, nearby: near(), share: ON, remotes: [], states: new Map(), listings: new Map(), vpn: new Set(), sync: [], found: [], pads: [], controls: [], fromMotes: true, wants: true, way: null, own: true, lan: false, back: '', now: NOW, ...over })
const both = (over = {}, p = {}, r = {}) => facts({
  nearby: near([pair('Laptop', 1, p)]),
  remotes: [remote('Laptop', 1, { pair: 'p0000001', ...r })],
  states: new Map([['aaaaaaa1', 'online']]),
  listings: new Map([['aaaaaaa1', { relay: true, fetch: false, plugins: null }]]),
  ...over
})
const first = f => devicesModel(f).linked[0]
const ids = row => row.switches.map(s => s.id)
const sw = (row, id) => row.switches.find(s => s.id === id)
const texts = row => row.facts.map(x => x.text)

describe('one row for each device', () => {
  it('joins a library with its pair only where the bridge says so', () => {
    expect(devicesModel(both()).linked).toHaveLength(1)
    // the same name and address, and no word of it: two rows
    expect(devicesModel(facts({ nearby: near([pair('Laptop')]), remotes: [remote('Laptop')] })).linked).toHaveLength(2)
    expect(joinDevices([pair('A')], [remote('A', 1, { pair: 'p0000009' })])).toHaveLength(2)
    expect(joinDevices([pair('A')], [remote('A', 1, { pair: 'p0000001' }), remote('A', 2, { pair: 'p0000001' })])).toHaveLength(2)
    expect(joinDevices(undefined, undefined)).toEqual([])
  })
  it('says whose it is only where the owner said it', () => {
    expect(whoseOf({ own: 'mine' }, null)).toBe('mine')
    expect(whoseOf(null, { own: 'other' })).toBe('other')
    expect(whoseOf({ own: 'yes' }, null)).toBeNull()
    expect(first(both({}, { own: 'mine' })).status).toBe('yours · here now')
    expect(first(both({}, { own: 'other' })).status).toBe('someone else’s · here now')
    expect(first(both()).status).toBe('here now')
  })
})

describe('what a row says', () => {
  it('playing, each way', () => {
    expect(texts(first(both()))).toContain('plays both ways')
    expect(texts(first(both({ fromMotes: false })))).toContain('plays from here only')
    expect(texts(first(both({}, { stream: false })))).toContain('plays from there only')
    expect(texts(first(both({ fromMotes: false }, { stream: false })))).toContain('no playing')
  })
  it.each([
    ['online', 'here now', 'live'],
    ['asking', 'looking', 'wait'],
    ['offline', 'not here now', ''],
    ['revoked', 'unlinked on Laptop', '']
  ])('a library that is %s', (state, status, dot) => {
    expect(first(both({ states: new Map([['aaaaaaa1', state]]) }))).toMatchObject({ status, dot })
  })
  it('a pair without a library goes by when it last asked', () => {
    const at = used => first(facts({ nearby: near([pair('Den', 1, { used })]) }))
    expect(at(NOW - 10)).toMatchObject({ status: 'here now', dot: 'live' })
    expect(at(NOW - 7200).status).toMatch(/^last here /)
    expect(at(0).status).toBe('not here yet')
  })
  it('a trouble with the library comes with what to do', () => {
    const at = (state, via = 'nearby') => first(both({ states: new Map([['aaaaaaa1', state]]), vpn: new Set(['aaaaaaa1']) }, {}, { via })).trouble
    expect(at('offline')).toMatchObject({ retry: true, askAgain: false, state: 'offline' })
    expect(at('offline').vpn).toBeTruthy()
    expect(at('revoked')).toMatchObject({ askAgain: true, retry: false })
    expect(at('revoked', 'link').askAgain).toBe(false)
    expect(first(both()).trouble).toBeNull()
  })
  it('a new pair asks nothing and shows no playing', () => {
    const row = first(both({}, { isNew: true }))
    expect(row).toMatchObject({ isNew: true, status: 'came with your code' })
    expect(texts(row)).toEqual(['asks nothing until you say it is yours'])
  })
  it('the foot names no address that is not private', () => {
    const foot = addr => first(facts({ remotes: [remote('Far', 1, { addr })] })).foot
    expect(foot('192.168.1.9:6683')).toContain('192.168.1.9')
    expect(foot('8.8.8.8:6683')).not.toContain('8.8.8.8')
  })
})

describe('the switches of a row', () => {
  it('all four where this bridge has all four', () => {
    const row = first(both({ sync: [step('p0000001')] }, { plugins: false }))
    expect(ids(row)).toEqual(['play', 'sync', 'fetch', 'plugins'])
    expect(row.switches.map(s => s.label)).toEqual([TEXT.play, TEXT.sync, TEXT.fetch, TEXT.plugins])
  })
  it('an older bridge shows no switch for what it does not have', () => {
    const old = checkNearby({ available: true, pairs: [{ pid: 'p0000001', name: 'Den', ip: '192.168.1.5', made: 1 }] })
    const row = first(facts({ nearby: old, wants: false }))
    expect(ids(row)).toEqual([])
    expect(row.whose).toBeNull()
    expect(ids(first(facts({ nearby: near([pair('Den')], { lends: false }), wants: false })))).toEqual([])
  })
  it('somebody else’s Mote: other words, and the warning about passing on', () => {
    const row = first(both({ sync: [step('p0000001')] }, { own: 'other' }))
    expect(sw(row, 'fetch').label).toBe(TEXT.fetchOther)
    expect(sw(row, 'sync').notes.join(' ')).toMatch(/somebody else/)
    expect(sw(first(both({ sync: [step('p0000001')] }, { own: 'mine' })), 'sync').notes.join(' ')).not.toMatch(/somebody else/)
  })
  it('says where one is off on the other side, only from a device that answers', () => {
    const off = { listings: new Map([['aaaaaaa1', { relay: false, fetch: false, plugins: null }]]) }
    expect(sw(first(both(off)), 'play').side).toBe('off on Laptop')
    expect(sw(first(both({ ...off, states: new Map([['aaaaaaa1', 'offline']]) })), 'play').side).toBe('on')
    expect(sw(first(both({}, { stream: false })), 'play').side).toBe('off')
  })
  it('playing off on this Mote is said, with the switch or without', () => {
    expect(sw(first(both({ fromMotes: false })), 'play').motesOff).toBe(true)
    expect(first(facts({ remotes: [remote('Far')], listings: new Map([['aaaaaaa1', { relay: true }]]), fromMotes: false })).motesOff).toBe(true)
  })
  it('a page that is not on the bridge’s computer cannot change what belongs to it', () => {
    const row = first(both({ own: false, sync: [step('p0000001', { on: true, removed: 2, state: 'ok' })] }))
    expect(sw(row, 'sync')).toMatchObject({ disabled: true, removed: { back: false } })
    expect(sw(row, 'fetch').disabled).toBe(true)
  })
  it('in sync, refused, and new', () => {
    expect(texts(first(both({ sync: [step('p0000001', { on: true, state: 'ok' })] })))).toContain('in sync')
    const refused = first(both({ sync: [step('p0000001', { on: true, state: 'refused' })] }))
    expect(texts(refused)).toContain('not in sync')
    expect(sw(refused, 'sync').side).toBe('off on Laptop')
    expect(sw(first(both({ sync: [step('p0000001', { isNew: true })] }, { isNew: true })), 'sync').disabled).toBe(true)
  })
  it('downloading: the choices show only while it is on', () => {
    expect(sw(first(both()), 'fetch').more).toBeNull()
    const on = sw(first(both({}, { fetch: true, fetchAsk: true })), 'fetch')
    expect(on.more.ask.on).toBe(true)
    expect(texts(first(both({}, { fetch: true })))).toContain('downloads')
  })
})

describe('a page that may not change the switches', () => {
  it('says so once, at the top, and only where there is such a switch', () => {
    expect(devicesModel(facts({ own: false })).notice).toBe(TEXT.notHere)
    expect(devicesModel(facts({ lan: true })).notice).toBe(TEXT.notHere)
    expect(devicesModel(facts()).notice).toBe('')
    expect(devicesModel(facts({ own: false, wants: false })).notice).toBe('')
    expect(devicesModel(facts({ bridge: false, own: false })).notice).toBe('')
  })
  it('download: one line, the rest behind more', () => {
    expect(sw(first(both()), 'fetch').notes).toEqual([TEXT.fetchNote])
    expect(sw(first(both()), 'fetch').detail).toMatch(/picks starts here at once/)
    expect(sw(first(both({}, { fetch: true, fetchAsk: true })), 'fetch').notes).toEqual([TEXT.fetchAsks])
    expect(sw(first(both({}, { own: 'other' })), 'fetch').notes).toEqual([TEXT.fetchOtherNote])
    expect(sw(first(both()), 'fetch').side).toBe('off on Laptop')
  })
})

describe('phones and the Motes this device controls', () => {
  it('each has a row, also without a bridge', () => {
    const m = devicesModel(facts({
      bridge: false,
      pads: [{ id: 'x', name: 'Phone', line: { text: 'connected', dot: 'live' } }],
      controls: [{ room: 'r1', id: 'c1', name: 'TV', line: { text: 'not connected', dot: '' } }]
    }))
    expect(m.linked.map(r => [r.key, r.status])).toEqual([['pad:x', 'remote · connected'], ['ctl:r1', 'not connected']])
    expect(m.self).toMatchObject({ status: 'this browser', find: null, share: null })
    expect(m.found).toEqual([])
  })
})

describe('found on your home network', () => {
  const rows = [
    { bid: 'b1', name: 'A', addr: '192.168.1.5', state: 'found', text: '', act: 'ask' },
    { bid: 'b2', name: 'B', addr: '192.168.1.6', state: 'known', text: 'linked', act: 'open' },
    { bid: null, linked: true, name: 'C', addr: '192.168.1.7', state: 'known' },
    { bid: 'b4', name: 'D', addr: '192.168.1.21', state: 'found', text: '', act: 'ask' }
  ]
  it('lists only what is not linked, and an address joins nothing', () => {
    const out = foundRows(rows, [pair('Laptop')])
    expect(out.map(x => [x.key, x.status])).toEqual([['found:b1', 'a Mote, not linked'], ['found:b4', 'a Mote, its library is not linked here']])
    expect(foundRows(undefined, undefined)).toEqual([])
  })
})

describe('this Mote', () => {
  it('says whether devices find it and how many it shares with', () => {
    expect(devicesModel(facts()).self).toMatchObject({ name: 'Desk', status: 'on your home network', facts: [{ text: 'your devices cannot find it' }, { text: 'sharing is on' }] })
    expect(devicesModel(facts({ nearby: near([pair('A')]) })).self.facts[1].text).toBe('shares with 1 device')
    expect(devicesModel(facts({ share: { ...ON, links: [{}, {}] } })).self.facts[1].text).toBe('shares by 2 links')
  })
  it.each([
    [{ ...ON }, 'pause sharing', true],
    [{ available: true, on: false }, 'share', false],
    [{ available: true, on: false, wanted: true, waiting: 'network' }, 'turn sharing off', true]
  ])('sharing %j', (share, button, on) => {
    expect(devicesModel(facts({ share })).self.share).toMatchObject({ button, on })
  })
  it('a paused Mote with linked devices offers to share again', () => {
    const self = devicesModel(facts({ nearby: near([pair('A')]), share: { available: true, on: false } })).self
    expect(self.share.button).toBe(TEXT.again)
    expect(self.facts.at(-1).text).toBe('sharing is paused')
  })
  it('nothing is said of sharing where the bridge cannot', () => {
    expect(devicesModel(facts({ share: null })).self.share).toBeNull()
  })
})

describe('your home network can find this Mote', () => {
  const find = (n, more = {}) => findSwitch({ nearby: near([], n), share: ON, ...more })
  it('is not there where the bridge cannot tell', () => {
    expect(findSwitch({ nearby: null, share: ON })).toBeNull()
  })
  it('turns on for 10 minutes, and off again', () => {
    expect(find({})).toMatchObject({ on: false, disabled: false, changes: [{ here: true, for: 600 }], share: false })
    expect(find({ timed: false }).changes).toEqual([{ here: true }])
    expect(find({ visible: true, allowed: true, left: 90 })).toMatchObject({ on: true, changes: [{ visible: false }], more: { change: { here: true } } })
    expect(find({ visible: true, allowed: true }).more).toBeNull()
    expect(find({ visible: true, allowed: true, elsewhere: true }).notes.join(' ')).toMatch(/VPN/)
  })
  it('visible elsewhere only: says so and offers this network', () => {
    expect(find({ visible: true, elsewhere: true }).more.change).toEqual({ here: true })
  })
  it('turns sharing on first, and says what comes back', () => {
    const f = findSwitch({ nearby: near(), share: { available: true, on: false }, back: 'your links work again.' })
    expect(f.share).toBe(true)
    expect(f.on).toBe(false)
    expect(f.notes).toContain('your links work again.')
  })
  it('refuses: no home network, a page on another computer', () => {
    expect(find({ here: false }).disabled).toBe(true)
    expect(find({}, { lan: true })).toMatchObject({ disabled: true, more: null })
  })
  it('where the router is known it stays on for good, else 10 minutes', () => {
    expect(find({ router: true }).changes).toEqual([{ here: true }])
    expect(find({ router: true }).notes).toContain(TEXT.forGood)
    expect(find({ router: false }).changes).toEqual([{ here: true, for: 600 }])
    expect(find({ kept: true, router: true })).toMatchObject({ on: true, changes: [{ visible: false }], more: null })
    expect(find({ kept: true, elsewhere: true }).notes.join(' ')).toMatch(/VPN/)
    expect(find({ kept: false }).on).toBe(false)
  })
  it('says when requests are off, or the port is taken', () => {
    // one switch for being found and for being asked: off where either is
    expect(find({ asks: false })).toMatchObject({ on: false, more: null, changes: [{ asks: true }, { here: true, for: 600 }] })
    const shown = find({ asks: false, visible: true, allowed: true })
    expect(shown).toMatchObject({ on: false, disabled: false, more: null, changes: [{ asks: true }] })
    expect(shown.notes[0]).toMatch(/no new device can ask/)
    expect(find({ asks: false, visible: true, elsewhere: true, here: false })).toMatchObject({ disabled: false, changes: [{ asks: true }] })
    expect(find({ port: false }).notes[0]).toMatch(/discovery port/)
  })
})

describe('where this Mote is found at home', () => {
  const home = over => ({ id: '0a1b2c3d', net: '192.168.1.0/24', here: false, with: [], pressed: false, router: true, ...over })
  const homes = list => devicesModel(facts({ nearby: { ...checkNearby({ available: true, left: null, net: { here: 'x' }, homes: list }) } })).self.homes
  it('names each network by the devices linked there, this one first', () => {
    expect(homes([home({ id: '00000001', with: ['Attic', 'Pocket'] }), home({ id: '00000002', here: true, with: ['Pocket'] }), home({ id: '00000003', pressed: true }), home({ id: '00000004', net: 'x' })])).toEqual([
      { id: '00000002', text: 'the network you are on now, where you linked Pocket' },
      { id: '00000001', text: 'the network where you linked Attic and Pocket' },
      { id: '00000003', text: 'a network where you turned this on (192.168.1.x)' },
      { id: '00000004', text: 'a network where you turned this on' }
    ])
  })
  it('is nothing of an older bridge, and of nothing odd', () => {
    expect(homes(undefined)).toEqual([])
    expect(homes([null, home({ id: '../' }), home({ with: 'Attic' })])).toHaveLength(1)
  })
})

describe('a device whose screen nobody has compared yet', () => {
  const at = (confirm, r = {}, over = {}) => facts({ nearby: near([], { confirm }), remotes: [remote('Attic', 1, { own: null, ...r })], sync: [step('aaaaaaa1')], ...over })
  const row = over => ({ remote: 'aaaaaaa1', pid: 'p0000009', name: 'Attic', ip: '192.168.1.21', code: '4827', ...over })
  it('asks in its row, and nothing else of it is offered', () => {
    const m = devicesModel(at([row()]))
    expect(m.asks).toEqual([])
    expect(m.linked[0]).toMatchObject({ dot: 'wait', canSay: false, unsaid: false, switches: [], doubt: { state: 'ask', text: 'Does the screen of Attic say “linked with” and 4827?', yes: 'yes, it says 4827', no: 'no, it does not' } })
    expect(m.linked[0].status).toMatch(/^one step left/)
  })
  it('asks what was typed there where no pair is held any more', () => {
    expect(first(at([row({ pid: null })])).doubt).toMatchObject({ text: 'Did you type 4827 on Attic?', yes: 'yes, typed 4827', no: 'no, not typed' })
  })
  it('says where to answer, and what is left when the digits are gone', () => {
    expect(first(at([row({ code: null })])).doubt).toEqual({ state: 'elsewhere', text: TEXT.elsewhere })
    const lost = devicesModel(at([], { look: true }))
    expect(lost.linked[0].doubt).toEqual({ state: 'lost', text: 'Nobody compared the code with Attic, and it is gone now.' })
    expect(lost.asks).toEqual([])
  })
  it('is as any other once the owner pressed, or beside an older bridge', () => {
    for (const r of [{}, { look: false }, { look: 1 }]) {
      const m = devicesModel(at([], r))
      expect([m.linked[0].doubt, m.asks.length, ids(m.linked[0])]).toEqual([null, 1, ['sync']])
    }
  })
})

describe('what a linked Mote ended, in its row', () => {
  const told = over => ({ there: [{ id: 'aaaaaaa1', paused: false, gives: {}, since: {}, ...over }], told: [{ pair: 'p0000001', name: 'Laptop', state: 'later', at: 1, change: 2 }] })
  const off = { states: new Map([['aaaaaaa1', 'offline']]), sync: [step('p0000001', { on: true, state: 'refused' })] }
  it('says since when, also while it is away', () => {
    const r = first(both({ ...off, told: told({ gives: { stream: false }, since: { stream: NOW, sync: NOW } }) }))
    expect(sw(r, 'play')).toMatchObject({ side: 'off on Laptop' })
    expect(sw(r, 'play').notes[0]).toMatch(/^Laptop turned it off on \d+ \w+\.$/)
    expect(sw(r, 'sync').notes[0]).toMatch(/^Laptop turned it off on /)
    expect(sw(r, 'sync').notes.join()).not.toContain('Off on the other one') // said once
    expect(r.heard).toBe('Laptop did not answer. It hears this when it is back.')
  })
  it('claims nothing where that is not known, or where it is on', () => {
    const r = first(both({ ...off, told: told({ gives: { stream: true }, since: { stream: NOW } }) }))
    expect(sw(r, 'play')).toMatchObject({ side: 'on' })
    expect(sw(r, 'play').notes.join()).not.toContain('turned it off')
    expect(first(both()).heard).toBe('')
    expect(first(both({ ...off, told: told({ paused: true }) })).status).toContain('sharing was paused on Laptop')
  })
})

describe('after the update: is it yours?', () => {
  const old = (over = {}, p = {}) => devicesModel(both(over, { own: null, knows: true, ...p }, { own: null }))
  it('asks about a link with no answer, and claims nothing until there is one', () => {
    const m = old()
    expect(m.asks.map(x => x.name)).toEqual(['Laptop'])
    expect(m.linked[0].status).toBe('here now')
  })
  it('asks about a library of its own where the bridge keeps an answer for it', () => {
    expect(devicesModel(facts({ remotes: [remote('Attic', 1, { own: null })] })).asks).toHaveLength(1)
    expect(devicesModel(facts({ remotes: [remote('Attic', 1, { via: 'link', own: null })] })).asks).toEqual([])
    expect(devicesModel(facts({ remotes: [remote('Attic')] })).asks).toEqual([]) // an older bridge
  })
  it('asks nothing once answered, of an older bridge, of a new pair, or on a page that may not answer', () => {
    expect(old({}, { own: 'mine' }).asks).toEqual([])
    expect(old({}, { own: 'other' }).asks).toEqual([])
    expect(old({}, { knows: false }).asks).toEqual([])
    expect(old({}, { isNew: true }).asks).toEqual([])
    expect(old({ own: false }).asks).toEqual([])
    expect(old({ lan: true }).asks).toEqual([])
  })
  it('"later" ends the asking at the top, and the row still offers it', () => {
    const m = old({ later: key => key === 'p0000001' })
    expect(m.asks).toEqual([])
    expect(m.linked[0].unsaid).toBe(true)
  })
})

describe('playing from the others, on this Mote’s row', () => {
  const self = over => devicesModel(facts(over)).self
  it('is a switch where this Mote can, as the setting stands', () => {
    expect(self({ motes: { available: true, on: false } }).motes).toMatchObject({ on: false, disabled: false })
    expect(self({ motes: { available: true, on: true, locked: true } }).motes).toMatchObject({ on: true, disabled: true })
  })
  it('is no switch where it cannot or the bridge does not say', () => {
    for (const motes of [undefined, null, { available: false }, { available: null }]) expect(self({ motes }).motes).toBeNull()
  })
})
