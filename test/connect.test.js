import { readFileSync, readdirSync } from 'node:fs'
import { stepText } from '../js/otherstep.js'
import { describe, it, expect } from 'vitest'
import {
  TEXT, RETURN_MS, answer, canBoth, comesBack, connectLink, givesOf, halfFor, isPin, askNow, returning, untouched, linkOf, moteAsk, motesHere, openPlan,
  appLink, APP_ID, PAD_LINGER_MS, otherWayOf, seekOther, parseConnect, remoteAsk, takesOf, turnsOn, undo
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
    const is = (over, n) => undo({ turned: true, copied: false, nearby: near(n), was: ['p1'], ...over })
    expect(is()).toEqual({ code: true, share: true, later: false })
    expect(is({ turned: false })).toEqual({ code: true, share: false, later: false })
    expect(is({ copied: true })).toEqual({ code: false, share: false, later: false })
    expect(is({}, { pairs: [{ pid: 'p2' }] })).toEqual({ code: true, share: false, later: false })
    // those from before had nothing while sharing was off
    expect(is({}, { pairs: [{ pid: 'p1' }], out: [{ state: 'no' }] }).share).toBe(true)
  })
  it('a copied link that ran out holds nothing any more', () => {
    expect(undo({ turned: true, copied: true, over: true, nearby: near() })).toEqual({ code: true, share: true, later: false })
    expect(TEXT.copied).toContain('Sharing stays on until you turn it off.')
  })
  it('a request at closing only puts it off: denied or gone, sharing goes off after all', () => {
    const is = (n, mine = []) => undo({ turned: true, copied: false, nearby: n && near(n), mine })
    expect(is({ asking: [{}] })).toEqual({ code: true, share: false, later: true })
    expect(is({ asking: [] }).share).toBe(true)
    expect(is(null).later).toBe(true)
    // an ask of this Mote's own counts only when this screen made it
    const out = [{ id: 'a1', state: 'yes' }]
    expect(is({ out }).share).toBe(true)
    expect(is({ out }, ['a1'])).toMatchObject({ share: false, later: true })
    expect(is({ out: [{ id: 'a1', state: 'no' }] }, ['a1']).share).toBe(true)
  })
  it('it does not go off once the owner made something of it', () => {
    const was = { ids: ['l1', 'k1'], uses: ['play'] }
    expect(untouched(was, was)).toBe(true)
    expect(untouched(was, { ids: ['l1'], uses: ['play'] })).toBe(true) // a code ran out
    expect(untouched(was, { ids: ['l1', 'l2'], uses: ['play'] })).toBe(false)
    expect(untouched(was, { ids: ['l1'], uses: ['play', 'motes'] })).toBe(false)
  })
  it('a dialog that took a moment never takes the place of another one', () => {
    const [waits, help] = [{}, {}]
    expect(askNow({ now: null })).toBe('ask')
    // one that was open before the link came counts no less: a question, "remove?", the owner's own code
    expect(askNow({ now: help })).toBe('tell')
    // the link's own dialog, which waited for the bridge
    expect(askNow({ now: waits, from: waits, waits: true })).toBe('ask')
    expect(askNow({ now: null, from: waits, waits: true })).toBe('drop')
    expect(askNow({ now: help, from: waits, waits: true })).toBe('tell')
    // "look" was pressed over an open one: that one may go, or have gone
    expect(askNow({ now: help, from: help })).toBe('ask')
    expect(askNow({ now: null, from: help })).toBe('ask')
    expect(askNow({ now: waits, from: help })).toBe('tell')
  })
  it('names the address beside the name', () => {
    expect(stepText(TEXT.typeThis('Desk', '192.168.1.20'))).toBe('On Desk: type this code (192.168.1.20).')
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
  it('offers one direction only when its own lists could not be read', () => {
    const w = moteAsk({ name: 'Desk', both: false, tick: false, plays: { ...plays, on: true }, sharing: false, back: 'x', unread: true })
    expect(w.box).toBe('')
    expect(w.small).toEqual(['The bridge did not say who else can read the list, so this goes only this way round. For both, open the link again.'])
  })
  it('names what playing from others tells them', () => {
    expect(TEXT.askTurnsOn).toContain('Those Motes can then see what this one fetches from them.')
  })
  it('turns playing from others on only with the tick, where it can', () => {
    expect(turnsOn({ tick: true, plays })).toBe(true)
    for (const x of [{ tick: false, plays }, { tick: true, plays: { ...plays, on: true } }, { tick: true, plays: { ...plays, on: null } }, { tick: true, plays: { ...plays, locked: true } }, { tick: true, plays: { ...plays, available: null } }]) expect(turnsOn(x)).toBe(false)
  })
  it('without a bridge it becomes a remote, and each kind hears what else it needs', () => {
    expect(remoteAsk({ name: 'Desk', phone: true, android: false })).toMatchObject({ title: 'use this phone as the remote for Desk?', more: expect.stringContaining('iPhone') })
    const android = remoteAsk({ name: 'Desk', phone: true, android: true })
    expect(android.app).toBe(true)
    expect(android.more).toContain('To play Desk’s library on this phone too')
    expect(android.more).toContain('Mote is not in the Play Store') // a browser says nothing when no app takes the address
    expect(remoteAsk({ name: '', phone: true, android: true }).more).toContain('its library')
    expect(remoteAsk({ name: 'Desk', phone: true, android: false }).app).toBe(false)
    expect(remoteAsk({ name: 'Desk', phone: false, android: true }).app).toBe(false)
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
  it('asks where the other one is found, and says nothing where it is known already', () => {
    expect(seekOther([f], p)).toEqual({ ask: f })
    expect(seekOther([{ ...f, known: '00000001' }], p)).toBe(null)
    // not visible just now, but linked: fine as it is
    expect(seekOther([], p, [{ id: '00000001', addr: '192.168.1.33:6683' }])).toBe(null)
  })
  it('says what is left to do, and where, when the other one is not found', () => {
    for (const found of [[], null, [{ ...f, name: 'Den' }], [f, { ...f, bid: 'b' }]]) {
      const { missed } = seekOther(found, p)
      expect(missed.text).toBe('Laptop can play from this Mote. This Mote does not find Laptop, so it cannot play from it yet.')
      expect(missed.steps.map(stepText)).toEqual(['On Laptop: devices, nearby, press “make visible for 10 minutes”.'])
    }
    expect(seekOther([], p, [{ id: '00000001', addr: '192.168.1.99:6683' }]).missed).toBeTruthy()
  })
  it('asks again a link that no longer lets this Mote in', () => {
    const remotes = [{ id: '00000001', addr: '192.168.1.33:6683' }]; const gone = new Set(['00000001'])
    const k = { ...f, known: '00000001' }
    expect(seekOther([k], p, remotes, gone)).toEqual({ ask: k })
    expect(seekOther([], p, remotes, gone).missed).toBeTruthy()
  })
  it('knows a card as that for a while', () => {
    const asked = [{ ...p, at: 500, tick: true }, { ...p, at: 1000, tick: false }]
    expect(returning(p, asked, 2000)).toBe(asked[1]) // the newest: its tick is what the card shows
    expect(returning(p, asked, 1000 + RETURN_MS)).toBe(null)
    expect(returning({ ...p, ip: '192.168.1.34' }, asked, 2000)).toBe(null)
    expect(returning(null, asked, 2000)).toBe(null)
  })
  it('without a note of its own (a reload, another tab) the bridge’s yes means unticked', () => {
    const out = (o = {}) => [{ state: 'yes', name: 'Laptop', addr: '192.168.1.33:6683', ...o }]
    expect(returning(p, [], 5, out())).toMatchObject({ tick: false })
    expect(returning(p, [], 5, out({ name: 'Den' }))).toMatchObject({ tick: false })
    expect(returning(p, [], 5, out({ addr: '192.168.1.99:6683' }))).toMatchObject({ tick: false })
    expect(returning(p, [], 5, out({ state: 'no' }))).toBe(null)
    expect(returning(p, [], 5, out({ name: 'Den', addr: '192.168.1.99:6683' }))).toBe(null)
    expect(returning(p, [{ ...p, at: 1, tick: true }], 5, out()).tick).toBe(true)
  })
  it('does not count a yes whose bridge was removed since', () => {
    const yes = [{ state: 'yes', name: 'Laptop', addr: '192.168.1.33:6683', remote: '00000001' }]
    const remotes = [{ id: '00000001' }]
    expect(returning(p, [], 5, yes, remotes)).toMatchObject({ tick: false })
    for (const now of [[], [{ id: '00000002' }]]) expect(returning(p, [], 5, yes, now)).toBe(null)
    expect(returning(p, [], 5, [{ ...yes[0], remote: null }], remotes)).toBe(null)
    // the same within a page, by its own note
    const note = [{ ...p, at: 1, tick: true, rid: '00000001' }]
    expect(returning(p, note, 5, yes, remotes).tick).toBe(true)
    expect(returning(p, note, 5, yes, [])).toBe(null)
    // a list that could not be read takes nothing back: a true return is never asked back
    expect(returning(p, note, 5, yes, null).tick).toBe(true)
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
    expect(say('plays', 'mine').lines.filter(l => typeof l !== 'string').map(stepText)).toEqual(['On Desk: on the card about this computer, press “it is mine”.'])
    expect(say('plays', 'card').title).toBe('connected. one step is left')
    expect(say('plays', 'quiet').title).toBe('connected')
    for (const gives of ['sharing', 'allowed', 'full']) expect(say('plays', gives)).toMatchObject({ state: 'missing', title: TEXT.missing })
    for (const takes of ['off', 'offline']) expect(say(takes, 'mine').state).toBe('missing')
    const vpn = 'Your VPN may block devices at home. Allow local devices (LAN) in its settings, on both sides.'
    const lines = (takes, vpn) => answer({ name: 'Desk', takes, gives: null, vpn }).lines
    expect(lines('offline', true)).toContain(vpn)
    expect(lines('offline', false)).not.toContain(vpn)
    expect(lines('plays', true)).not.toContain(vpn)
  })
  it('leaves sharing on while the last press after four digits is open here', () => {
    const at = confirm => undo({ turned: true, copied: false, nearby: near({ confirm }) })
    expect(at([{ pid: 'p0000abc' }])).toMatchObject({ share: false, later: true })
    expect(at([])).toMatchObject({ share: true, later: false })
  })
  it('says the last press after four digits for both directions, on either side', () => {
    const there = answer({ name: 'Desk', code: '4827', takes: 'press', gives: 'quiet' })
    // these very words are what the other owner is asked to look for
    expect(there).toMatchObject({ state: 'waits', title: 'linked with Desk, 4827' })
    expect(say('press', 'quiet').title).toBe('linked with Desk')
    expect(there.lines.slice(1).map(stepText)).toEqual(['On Desk: press “yes, it says 4827”.'])
    expect(say('noroom', 'plays')).toMatchObject({ state: 'missing', lines: [expect.stringContaining('remembers 8 others already'), 'Desk plays from this Mote.'] })
    expect(TEXT.oldRefuses('Desk')).toContain('“Desk”')
    expect(say('unpressed', 'plays')).toMatchObject({ state: 'missing', lines: ['This Mote cannot play from Desk: “yes” was not pressed there in time.', 'Desk plays from this Mote.'] })
    expect(say('plays', 'confirm')).toMatchObject({ state: 'waits', title: 'connected. one press is left' })
    expect([takesOf({ press: 'press' }), takesOf({ press: 'unpressed', status: 'online' })]).toEqual(['press', 'unpressed'])
  })
  it('claims nothing about being away before it was seen', () => {
    expect(say('plays', 'plays').away).toBe('Away from home: not known.')
    expect(say('plays', 'plays', '192.168.1.20').away).toContain('not known')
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

describe('the dialog with the code', () => {
  it('no rule for rows of choices reaches its text', () => {
    const css = readFileSync('style.css', 'utf8')
    for (const line of css.split('\n')) expect(line).not.toMatch(/^\.how\b/)
  })
})

describe('the code in the Android app', () => {
  const link = { join: { ip: '192.168.1.20', port: 6683, key: KEY }, pin: PIN, pair: pair(), name: 'Desk' }

  it('goes there as an intent that names the app, and nothing else', () => {
    const code = linkOf('', link)
    expect(appLink(link)).toBe(`intent:${code}#Intent;scheme=mote;package=watch.mote.app;end`)
    expect(code).toMatch(/^#c=[^#;]*$/) // one fragment: Android splits at the last "#"
    expect(parseConnect('mote:' + code)).toEqual(link)
    expect(appLink(link)).not.toContain('browser_fallback_url')
    const gradle = readFileSync(new URL('../android/app/build.gradle.kts', import.meta.url), 'utf8')
    expect(gradle).toContain(`applicationId = "${APP_ID}"`)
  })

  it('no page gives the browser a bare mote: address, which any app may claim', () => {
    const dir = new URL('../js/', import.meta.url)
    const found = readdirSync(dir).filter(f => f.endsWith('.js')).filter(f => /['"`]mote:#|(?:href|location)\b[^\n]*['"`]mote:/.test(readFileSync(new URL(f, dir), 'utf8')))
    expect(found).toEqual([])
  })

  it('is asked about as one another app sent, and says that the phone becomes the remote', () => {
    const facts = { name: 'Desk', both: false, tick: false, sharing: true }
    const plain = moteAsk(facts).lines
    const sent = moteAsk({ ...facts, sent: true, remote: true }).lines
    expect(sent).toEqual([TEXT.sent, ...plain, TEXT.remoteToo('Desk')])
    expect(TEXT.remoteToo('')).toContain('that Mote')
    expect(TEXT.remoteIs('')).toContain('that Mote')
    expect(TEXT.remoteIs('Desk')).toContain('Desk')
  })

  it('leaves the remote long enough for the second half', () => expect(PAD_LINGER_MS).toBeGreaterThanOrEqual(60e3))
})
