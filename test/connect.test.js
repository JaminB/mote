import { describe, it, expect } from 'vitest'
import {
  TEXT, RETURN_MS, answer, canBoth, comesBack, connectLink, givesOf, halfFor, isPin, isReturn, linkOf, moteAsk, motesHere, openPlan,
  otherWayOf, parseConnect, remoteAsk, takesOf, turnsOn, undo
} from '../js/connect.js'
import { parsePair, newRoom, newPad } from '../js/pad-pair.js'
import { encode } from '../js/qr.js'
import { encodeHint } from '../js/pad-meet.js'

const HEX = '0123456789abcdef0123456789abcdef'
const PIN = 'f'.repeat(32)
const KEY = 'p' + HEX
const SITE = 'https://example.org/mote/'
const share = over => ({ available: true, on: true, wanted: true, listening: true, port: 6683, addr: '192.168.1.20', tailscale: null, links: [], plays: [], pin: PIN, ...over })
const pair = () => ({ room: newRoom(), ...newPad() })
const near = over => ({ timed: true, here: true, pairs: [], asking: [], out: [], ...over })

describe('the link', () => {
  it('holds both halves, the pin and the name, and gives them back', () => {
    const p = { ...pair(), h: encodeHint({ port: 6683, ips: ['192.168.1.20'] }) }
    const url = connectLink(SITE + '#old', { share: share({ tailscale: '100.101.102.103' }), key: KEY, pair: p, name: 'Büro 1' })
    expect(url.startsWith(SITE + '#c=192.168.1.20.6683.')).toBe(true)
    expect(parseConnect(url)).toEqual({ join: { ip: '192.168.1.20', port: 6683, key: KEY, alt: '100.101.102.103' }, pin: PIN, pair: p, name: 'Büro 1' })
    expect(linkOf(SITE, parseConnect(url))).toBe(url)
    // the remote's own field takes it too, for its half
    expect(parsePair(url)).toEqual(p)
  })
  it('works without a phone’s half, without a pin and without a name', () => {
    expect(parseConnect(connectLink(SITE, { share: share({ pin: undefined }), key: KEY }))).toEqual({ join: { ip: '192.168.1.20', port: 6683, key: KEY }, pin: '', pair: null, name: '' })
  })
  it('is none without an address, or with a key that is no play code', () => {
    expect(connectLink(SITE, { share: share({ addr: null }), key: KEY })).toBe(null)
    expect(connectLink(SITE, { share: share(), key: HEX })).toBe(null)
  })
  it('fits a code: the name goes first, then the hint', () => {
    const p = { ...pair(), h: encodeHint({ port: 6683, ips: ['192.168.1.20', '100.101.102.103', '10.8.0.2'] }) }
    const what = { share: share({ addr: '192.168.100.200', tailscale: '100.101.102.103' }), key: KEY, pair: p, name: 'W'.repeat(32) }
    const url = connectLink('https://mote.watch/', what, l => !!encode(l))
    expect(encode(url)).not.toBe(null)
    expect(parseConnect(url)).toMatchObject({ pin: PIN, pair: p, name: '' })
    const long = connectLink('https://someone.example.org/mote/', what, l => l.length < 200)
    expect(parseConnect(long).pair).toEqual({ room: p.room, id: p.id, key: p.key })
    expect(connectLink(SITE, what, () => false)).toBe(null)
  })
  it('a half that does not hold makes it none', () => {
    const url = connectLink(SITE, { share: share(), key: KEY, pair: pair(), name: 'Desk' })
    for (const bad of [url.replace(PIN, 'F'.repeat(32)), url.replace(PIN, 'abc'), url.replace(KEY, HEX), url.replace('192.168.1.20', '8.8.8.8'), url.replace(/~([^~]*)~([^~]*)$/, '~abc~$2'), url.replace('#c=', '#x='), '', null]) expect(parseConnect(bad)).toBe(null)
    expect(parseConnect(url.replace(/[^~]*$/, '%%%')).name).toBe('')
    expect(parseConnect(url.replace(/[^~]*$/, '_____w')).name).toBe('') // bytes that are no text
  })
})

describe('the computer that shows the code', () => {
  it('knows whether it can connect another Mote', () => {
    const is = over => motesHere({ lan: false, share: share(), nearby: near(), ...over })
    expect(is()).toBe('yes')
    expect(is({ lan: true })).toBe('lan')
    expect(is({ share: share({ pin: undefined }) })).toBe('old')
    expect(is({ nearby: null })).toBe('old')
    expect(is({ share: { available: false } })).toBe('none')
    expect(is({ share: null })).toBe('none')
  })
  it('opens only what is not open yet, and never a link for the list', () => {
    const plan = over => openPlan({ motes: 'yes', share: share({ on: false, wanted: false, listening: false }), nearby: near(), info: { settings: { meet: false }, locked: [] }, remote: true, ...over })
    expect(plan()).toEqual({ share: { on: true, wait: true, link: false }, here: { here: true, for: 600 }, meet: { meet: true } })
    expect(plan({ share: share() }).share).toBe(null)
    expect(plan({ nearby: near({ here: false }) }).here).toBe(null)
    expect(plan({ remote: false }).meet).toBe(null)
    expect(plan({ info: { settings: { meet: false }, locked: ['meet'] } }).meet).toBe(null)
    // an older bridge is sent nothing it does not know: the phone's half works without
    expect(plan({ motes: 'old' })).toEqual({ share: null, here: null, meet: { meet: true } })
  })
  it('closing takes back what it opened, unless somebody came or the link is on its way', () => {
    expect(undo({ turned: true, copied: false, nearby: near() })).toEqual({ code: true, share: true })
    expect(undo({ turned: false, copied: false, nearby: near() })).toEqual({ code: true, share: false })
    expect(undo({ turned: true, copied: true, nearby: near() })).toEqual({ code: false, share: false })
    for (const n of [null, near({ pairs: [{ pid: 'p2' }] }), near({ asking: [{}] }), near({ out: [{ state: 'wait' }] }), near({ out: [{ state: 'yes' }] })]) expect(undo({ turned: true, copied: false, nearby: n, was: ['p1'] }).share).toBe(false)
    // those from before had nothing while sharing was off
    expect(undo({ turned: true, copied: false, nearby: near({ pairs: [{ pid: 'p1' }], out: [{ state: 'no' }] }), was: ['p1'] }).share).toBe(true)
  })
})

describe('the device that opens it', () => {
  const link = { pair: {}, pin: PIN }
  const half = over => halfFor(link, { bridge: true, plays: true, lan: false, looking: false, remote: true, ...over })
  it('takes the half it can', () => {
    expect(half()).toBe('mote')
    expect(half({ plays: false })).toBe('old')
    expect(half({ lan: true })).toBe('lan')
    expect(half({ bridge: false })).toBe('remote')
    expect(half({ bridge: false, looking: true })).toBe('wait')
    expect(half({ bridge: false, remote: false })).toBe('none')
    expect(halfFor({ pair: null }, { bridge: false, remote: true })).toBe('none')
  })
  it('offers the other direction only with a pin on both sides', () => {
    expect(canBoth(link, share())).toBe(true)
    expect(canBoth(link, share({ pin: undefined }))).toBe(false)
    expect(canBoth({ pin: '' }, share())).toBe(false)
    expect([PIN, PIN + '0', 5, null].map(isPin)).toEqual([true, false, false, false])
  })
  const plays = { available: true, on: false, locked: false }
  it('the press names what is given, to whom and where, with the tick beside it', () => {
    const w = moteAsk({ name: 'Desk', at: '192.168.1.20', both: true, tick: true, plays, sharing: false })
    expect(w.title).toBe('connect to Desk?')
    expect(w.lines[0]).toBe('Desk at 192.168.1.20 can then see this Mote’s whole list and play what is downloaded here, and this one can do the same there.')
    expect(w.lines[1]).toBe('Only for a device of your own: a code from somebody else gives them the same.')
    expect(w.box).toBe(TEXT.box)
    expect(w.small.join(' ')).toContain('turns on sharing on this device')
    expect(w.small).toContain(TEXT.turnsOn)
  })
  it('without the tick, or with an older bridge, it says that nothing is given', () => {
    const off = moteAsk({ name: 'Desk', both: true, tick: false, plays, sharing: false })
    expect(off.lines[0]).toContain('nothing else of this device'); expect(off.small).toEqual([TEXT.turnsOn])
    const old = moteAsk({ name: '', both: false, tick: false, plays: { ...plays, on: true }, sharing: true })
    expect(old.box).toBe(''); expect(old.title).toBe('connect to that Mote?'); expect(old.small).toHaveLength(1); expect(old.small[0]).toContain('needs bridge 0.11')
    expect(moteAsk({ name: 'Desk', both: true, tick: true, plays: { available: false }, sharing: true }).small).toEqual(['This device can see the list, but cannot play from other Motes yet.'])
  })
  it('names who comes back when sharing goes on again', () => {
    const off = share({ on: false, wanted: false, listening: false })
    expect(comesBack(off, near())).toBe('')
    expect(comesBack(share({ links: [{}] }), near())).toBe('')
    expect(comesBack({ ...off, links: [{}] }, near())).toBe('This turns sharing on again, also for the link you made for the list.')
    const back = comesBack({ ...off, links: [{}, {}] }, near({ pairs: [{ name: 'Attic' }, { name: 'Attic' }, { name: 'Den' }] }))
    expect(back).toBe('This turns sharing on again, also for the 2 links you made for the list, Attic and Den.')
    expect(moteAsk({ name: 'Desk', both: true, tick: true, plays, sharing: false, back }).small[0]).toBe(back)
    expect(moteAsk({ name: 'Desk', both: true, tick: false, plays, sharing: false, back }).small).toEqual([TEXT.turnsOn])
  })
  it('turns playing from others on only with the tick, where it can', () => {
    expect(turnsOn({ tick: true, plays })).toBe(true)
    for (const x of [{ tick: false, plays }, { tick: true, plays: { ...plays, on: true } }, { tick: true, plays: { ...plays, on: null } }, { tick: true, plays: { ...plays, locked: true } }, { tick: true, plays: { ...plays, available: null } }]) expect(turnsOn(x)).toBe(false)
  })
  it('without a bridge it becomes a remote, and each kind hears what else it needs', () => {
    expect(remoteAsk({ name: 'Desk', phone: true, android: false })).toMatchObject({ title: 'use this phone as the remote for Desk?', more: expect.stringContaining('iPhone') })
    expect(remoteAsk({ name: 'Desk', phone: true, android: true }).more).toContain('Mote app for Android')
    expect(remoteAsk({ name: '', phone: false }).title).toBe('use this device as the remote for that Mote?')
  })
})

describe('the other way round after four digits', () => {
  const p = { name: 'Laptop', ip: '192.168.1.33' }
  const f = { bid: 'a', name: 'Laptop', addr: '192.168.1.33:6683', known: null }
  it('asks only the one at that address with that name, that is not connected yet', () => {
    expect(otherWayOf([f, { ...f, bid: 'b', addr: '192.168.1.34:6683' }], p)).toBe(f)
    for (const all of [[], null, [{ ...f, name: 'Den' }], [f, { ...f, bid: 'b' }], [{ ...f, known: '00000001' }]]) expect(otherWayOf(all, p)).toBe(null)
  })
  it('knows a card as that for a while', () => {
    const asked = [{ ...p, at: 1000 }]
    expect(isReturn(p, asked, 2000)).toBe(true)
    expect(isReturn(p, asked, 1000 + RETURN_MS)).toBe(false)
    expect(isReturn({ ...p, ip: '192.168.1.34' }, asked, 2000)).toBe(false)
    expect(isReturn(null, asked, 2000)).toBe(false)
  })
})

describe('the answer', () => {
  const say = (takes, gives, reached) => answer({ name: 'Desk', takes, gives, reached })
  it('works only when what was meant works', () => {
    expect(say('plays', 'plays')).toMatchObject({ state: 'works', title: 'it works', lines: ['Desk and this Mote see each other’s lists and play from each other.'] })
    expect(say('plays', null).state).toBe('works')
    expect(say('list', 'list').lines).toHaveLength(2)
    expect(say(null, 'plays').state).toBe('works')
  })
  it('says the one press or thing that is missing', () => {
    expect(say('asking', 'mine')).toMatchObject({ state: 'asking', title: 'connecting…' })
    expect(say('plays', 'mine')).toMatchObject({ state: 'waits', title: 'connected. one press is left' })
    expect(say('plays', 'mine').lines.join(' ')).toContain('On Desk, press “it is mine”')
    expect(say('plays', 'card').title).toBe('connected. one step is left')
    expect(say('plays', 'quiet').title).toBe('connected')
    for (const gives of ['sharing', 'allowed', 'full']) expect(say('plays', gives)).toMatchObject({ state: 'missing', title: TEXT.missing })
    for (const takes of ['off', 'offline']) expect(say(takes, 'mine').state).toBe('missing')
  })
  it('claims nothing about being away before it was seen', () => {
    expect(say('plays', 'plays').away).toBe('Away from home: not tried yet.')
    expect(say('plays', 'plays', '192.168.1.20').away).toContain('not tried')
    expect(say('plays', 'plays', '100.101.102.103').away).toContain('over Tailscale')
  })
  it('reads both directions from what the bridge says', () => {
    const t = over => takesOf({ status: 'online', relay: true, on: true, tried: 0, ...over })
    expect([t(), t({ relay: false }), t({ on: false }), t({ status: undefined }), t({ status: 'offline', tried: 5000 }), t({ status: 'offline', tried: 30e3 })]).toEqual(['plays', 'list', 'off', 'asking', 'asking', 'offline'])
    expect(givesOf(null, 'sharing')).toBe('sharing')
    expect(givesOf(null)).toBe(null)
    expect(givesOf({ stream: false, used: 5 })).toBe('list')
    expect(givesOf({ stream: true, used: 5 }, 'mine')).toBe('plays')
    expect([givesOf({ stream: true, used: 0 }, 'mine'), givesOf({ stream: true, used: 0 })]).toEqual(['mine', 'quiet'])
  })
})
