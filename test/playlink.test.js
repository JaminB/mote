import { afterEach, describe, it, expect, vi } from 'vitest'
import { stepText } from '../js/otherstep.js'
import { playsOf, isPlayKey, madeNow, leftWords, playRow, pairsDue, usedCodes, sinceRead, revokeWords, revokeError, newPairNotice, backLine, codeError, codeSteps, consentLines, sameWords, listerOf, whyNot, againOf, howSteps, TEXT } from '../js/playlink.js'

const KEY = 'p3f9c0a6e1b2d4c5e8f7a9b0c1d2e3f40'
const HASH = '08ada5a7a6183aae1e09d831df6748d566095a10'
const P = { id: 'k0123abc', key: KEY, made: 100, state: 'open', left: 599 }
const DEN = { pid: 'p3f9c0a6', name: 'Den', ip: '192.168.1.33', made: 5, stream: true, via: P.id, isNew: true }

describe('play links from GET /share', () => {
  it('has none on a bridge that does not name the field', () => {
    for (const s of [null, {}, { plays: null }, { plays: {} }]) expect(playsOf(s)).toBe(null)
    expect(playsOf({ plays: [] })).toEqual([])
  })
  it('takes only what the page can use', () => {
    expect(playsOf({ plays: [P, null, { ...P, id: '../x' }, { ...P, state: 'odd' }] })).toEqual([P])
    expect(playsOf({ plays: [{ id: P.id, key: null, state: 'used', left: -1, made: 'x' }] })).toEqual([{ id: P.id, key: '', made: 0, state: 'used', left: 0 }])
    expect(playsOf({ plays: [{ ...P, state: 'expired' }] })[0].key).toBe('')
    expect(playsOf({ plays: [{ ...P, key: KEY.slice(1) }] })[0].key).toBe('')
  })
  it('knows a play key from a link\'s', () => {
    expect(isPlayKey(KEY)).toBe(true)
    for (const k of [KEY.slice(1), KEY + '0', '', null]) expect(isPlayKey(k)).toBe(false)
  })
  it('finds the one just made', () => {
    const b = { ...P, id: 'k7654321' }
    expect(madeNow({ plays: [P] }, { plays: [P, b] })).toEqual(b)
    expect(madeNow({ plays: [P] }, { plays: [P] })).toBe(null)
    expect(madeNow(null, {})).toBe(null)
  })
})

describe('a code\'s row', () => {
  it('says the time left, and that it works once', () => {
    expect(playRow(P)).toEqual({ state: 'open', text: 'for one device, once · 10 min left', act: 'revoke', pair: null })
    expect(playRow(P, [], 550).text).toContain('less than a minute left')
    expect(playRow(P, [], 599).state).toBe('expired')
    expect(leftWords(61)).toBe('2 min left')
    expect(leftWords(60)).toBe('1 min left')
    expect(leftWords(0)).toBe('over')
  })
  it('names the device that used it, also before the share was read again', () => {
    expect(playRow(P, [DEN])).toEqual({ state: 'used', text: 'used by Den', act: 'revoke', pair: DEN })
    expect(playRow({ ...P, state: 'used' }, [{ ...DEN, via: null }])).toMatchObject({ text: 'used · that device was removed', act: 'remove' })
  })
  it('says how an unused one ended', () => {
    expect(playRow({ ...P, state: 'expired', left: 0 }).text).toBe('ran out before a device used it')
    expect(playRow({ ...P, state: 'void', left: 0 })).toMatchObject({ state: 'void', act: 'remove' })
  })
  it('says what revoking takes away', () => {
    const words = revokeWords(playRow(P, [DEN])); expect(words).toMatch(/^Den can no longer play from here/); expect(words).not.toContain('ordinary link')
    expect(revokeWords(playRow(P, [DEN]), true)).toContain('If it also has an ordinary link, it still sees the list')
    expect(revokeWords(playRow(P))).toBe(TEXT.revokeOpen)
  })
})

describe('the notice of a new device', () => {
  it('is there until acknowledged, the oldest first', () => {
    expect(newPairNotice(null)).toBe(null)
    expect(newPairNotice({ pairs: [{ ...DEN, isNew: false }] })).toBe(null)
    expect(newPairNotice({ pairs: [DEN] })).toMatchObject({ pid: DEN.pid, title: 'Den used your code', count: '' })
    const two = newPairNotice({ pairs: [{ ...DEN, pid: 'p2', made: 9 }, DEN] })
    expect(two).toMatchObject({ pid: DEN.pid, count: '1 of 2' })
    expect(two.text).toContain('play what this computer has downloaded')
    expect(newPairNotice({ pairs: [{ ...DEN, stream: false }] }).text).not.toContain('downloaded')
    expect(two.text).not.toContain('once you say')
  })
  it('says what “it is mine” starts, and what this Mote gave when it opened a code itself (0.11)', () => {
    expect(newPairNotice({ pairs: [{ ...DEN, back: true }] })).toMatchObject({ back: true, stream: true, text: expect.stringContaining('This Mote plays from it once you say it is yours.') })
    expect(newPairNotice({ pairs: [{ ...DEN, back: true, stream: false }] }).text).toContain('sees its list once')
    // the row under sharing says the same beside the same button
    expect(backLine({ stream: true })).toBe('This Mote plays from it once you say it is yours.')
    const gave = newPairNotice({ pairs: [{ ...DEN, via: null }] })
    expect(gave.title).toBe('Den can play from here')
    expect(gave.text).toContain('since you opened its code')
  })
})

describe('opening a code', () => {
  it('says each refusal in its own words, never the bridge\'s', () => {
    const whys = ['used', 'expired', 'void', 'full', 'no', 'refused', 'busy', 'unreachable', 'bad', 'lost']
    const said = whys.map(w => codeError(409, w, 'raw bridge text', '192.168.1.20:6683'))
    expect(new Set(said).size).toBe(whys.length)
    for (const s of said) expect(s).not.toContain('raw')
    expect(codeError(502, 'unreachable', '', '192.168.1.20:6683')).toContain('No answer at 192.168.1.20:6683.')
    expect(codeError(502, 'unreachable')).toMatch(/^No answer\. /)
    for (const st of [502, 500]) expect(codeSteps(st, 'lost').map(stepText)).toEqual(['On the other computer: devices, sharing, remove this device if listed, then “new link”.']) // also when this bridge could not store it
    expect(codeError(409, 'void')).toContain('started again'); expect(playRow({ ...P, state: 'void', left: 0 }).text).toContain('started again')
  })
  it('says what this side refused', () => {
    expect(codeError(0)).toContain('needs the bridge')
    expect(codeError(undefined)).toContain('it may have connected')
    expect(codeError(403, '', 'blocked (address): x')).toContain('no network this device is on')
    expect(codeError(403)).toBe(TEXT.notOwn)
    expect(codeError(404)).toBe(TEXT.tooOld)
    expect(codeError(409)).toContain('remembers 8 others')
    expect(codeError(400)).toBe('That is not a code from a bridge.')
    expect(codeError(500)).toContain('was not used')
  })
  it('says before the press what it agrees to, and the switch it turns on', () => {
    expect(consentLines({ available: true, on: true })).toEqual([TEXT.consent, TEXT.once])
    expect(consentLines({ available: true, on: false })).toEqual([TEXT.consent, TEXT.turnsOn, TEXT.once])
    expect(consentLines({ available: false, on: false })).toEqual([TEXT.consent, TEXT.cannotHere, TEXT.once])
    expect(consentLines({ available: null, on: null })).toEqual([TEXT.consent, TEXT.once])
    expect(sameWords(['desk'])).toContain('as “desk”. That entry still shows')
    expect(sameWords(['a', 'b'])).toContain('“a” and “b”. Those entries still show')
  })
})

describe('why a torrent is not played from another Mote', () => {
  const lists = who => new Map(who.map(id => [id, { torrents: [{ infoHash: HASH }] }]))
  const R = [{ id: 'a', name: 'Desk' }, { id: 'b', name: 'Attic' }]
  it('names the one whose list has it', () => {
    expect(listerOf(R, lists(['a']), HASH.toUpperCase())).toBe('Desk')
    expect(listerOf(R, lists(['a', 'b']), HASH)).toBe('')
    expect(listerOf(R, lists([]), HASH)).toBe(null)
    expect(listerOf(null, null, null)).toBe(null)
    expect(listerOf([{ id: 'a' }], lists(['a']), HASH)).toBe('')
  })
  it('is one sentence and at most one press', () => {
    const w = (why, name = 'Desk') => whyNot({ attached: false, why }, name)
    expect(w('not-allowed')).toMatchObject({ text: 'Desk shares its list with this device but does not let this device play.', act: { id: 'how' } })
    expect(w('off-here').act.id).toBe('on')
    expect(w('unreachable').act.id).toBe('again')
    expect(w('too-big')).toEqual({ text: 'This torrent is too big to play from another Mote. Playing from peers.', act: null })
    for (const y of ['not-held', 'private', 'old-bridge', 'not-here']) expect(w(y)).toMatchObject({ text: expect.stringMatching(/\.$/), act: null })
    expect(w('old-bridge').steps.map(stepText)).toEqual(['On Desk: settings, bridge, press “check for updates”.'])
    expect(w('not-held', '').text).toMatch(/^Your other Mote /)
  })
  it('says nothing without a reason it knows, for a torrent nobody lists, or while it does come from there', () => {
    expect(whyNot({ attached: false }, 'Desk')).toBe(null)
    expect(whyNot({ why: 'constructor' }, 'Desk')).toBe(null)
    expect(whyNot({ why: 'private' }, null)).toBe(null)
    expect(whyNot({ attached: true, why: 'not-held' }, 'Desk')).toBe(null)
    expect(whyNot(null, 'Desk')).toBe(null)
    expect(whyNot({ attached: true, why: 'no-list' }, null)).toBe(null)
  })
  it('says that a list is missing, whoever is named or nobody', () => {
    for (const name of [null, '', 'Desk']) {
      expect(whyNot({ attached: false, why: 'no-list' }, name)).toMatchObject({ text: expect.stringMatching(/did not answer.*\.$/), act: { id: 'again' } })
    }
  })
  it('is silent about what is complete here', () => {
    for (const why of ['no-list', 'unreachable', 'off-here']) expect(whyNot({ attached: false, why }, 'Desk', true)).toBe(null)
  })
  it('"try again" asks those that can answer', () => {
    const ids = l => l.map(x => x.id)
    const on = who => new Map(R.map(x => [x.id, who.includes(x.id) ? 'online' : 'offline']))
    expect(ids(againOf(R, lists(['a']), on([]), HASH, 'unreachable'))).toEqual(['a'])
    // a list is missing: whoever is away, also one with an old list that does not name it
    const old = new Map([['b', { torrents: [] }]])
    expect(ids(againOf(R, old, on(['a']), HASH, 'no-list'))).toEqual(['b'])
    expect(ids(againOf(R, new Map(), new Map(), HASH, 'no-list'))).toEqual(['a', 'b'])
    expect(ids(againOf(R, lists(['a', 'b']), on(['a', 'b']), HASH, 'no-list'))).toEqual(['a', 'b'])
    expect(againOf(null, null, null, HASH, 'no-list')).toEqual([])
  })
  it('says how to allow it', () => {
    expect(howSteps('Desk', { paired: true, mine: 'study' }).map(stepText)).toEqual(['On Desk: settings, this mote, tick study under “My Motes share with each other”.'])
    expect(howSteps('Desk').map(stepText)).toEqual(['On Desk: devices, sharing, press “new link” and tick “can play from here”.', 'On this device: open its code within 10 minutes.'])
    expect(stepText(howSteps('')[0])).toMatch(/^On the other computer: /)
  })
})

describe('the requests', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.resetModules() })
  const open = async answer => {
    const calls = []
    vi.stubGlobal('fetch', async (url, init) => { calls.push([init?.method || 'GET', new URL(url).pathname.split('/').slice(2).join('/'), init?.body ?? null]); return answer() })
    vi.stubGlobal('localStorage', { getItem: k => k === 'mote:bridge' ? JSON.stringify({ port: '1', token: 'a'.repeat(32) }) : null, setItem () {} })
    vi.stubGlobal('location', { protocol: 'https:', hostname: 'example.org' })
    let es
    vi.stubGlobal('EventSource', class { constructor () { es = this } close () {} })
    const bridge = await import('../js/bridge.js')
    const up = bridge.probe()
    es.onopen()
    await up
    return { bridge, calls, es }
  }
  it('sends the key to the route for play links only, and passes the bridge\'s reason on', async () => {
    const { bridge, calls } = await open(() => new Response('{"error":"used","why":"used"}', { status: 409 }))
    const j = { ip: '192.168.1.20', port: 6683, key: KEY, name: '' }
    await expect(bridge.remotes.play(j)).rejects.toMatchObject({ status: 409, why: 'used' })
    expect(calls.at(-1)).toEqual(['POST', 'remotes/play', JSON.stringify(j)])
    const n = calls.length
    await expect(bridge.remotes.add(j)).rejects.toMatchObject({ status: 400 })
    expect(calls.length).toBe(n)
  })
  it('asks for a play link only when told, and an ordinary one without a body', async () => {
    const { bridge, calls } = await open(() => new Response('{}'))
    await bridge.share.newLink(); expect(calls.at(-1)).toEqual(['POST', 'share/links', null])
    await bridge.share.newLink({ play: true }); expect(calls.at(-1)).toEqual(['POST', 'share/links', '{"play":true}'])
    await bridge.nearby.seen('p1'); expect(calls.at(-1)).toEqual(['PUT', 'nearby/pairs/p1', '{"seen":true}'])
  })
  it('hears of a new device from the events', async () => {
    const { bridge, es } = await open(() => new Response('{}'))
    const heard = []
    const off = bridge.onNew(n => heard.push(n))
    es.onmessage({ data: '{"_new":1}' }); off(); es.onmessage({ data: '{"_new":2}' })
    expect(heard).toEqual([1])
  })
  it('hears that linked Motes ended something, and of a bridge that cannot say it (told.js)', async () => {
    const { bridge, es, calls } = await open(() => new Response('{}'))
    const heard = []
    const off = bridge.onTold(v => heard.push(v))
    es.onmessage({ data: '{"_told":{"rev":1,"news":2}}' }); es.onmessage({ data: '{"_new":0}' }); off()
    expect(heard).toEqual([{ rev: 1, news: 2 }, undefined])
    await bridge.toldNews.get(); expect(calls.at(-1)).toEqual(['GET', 'told', null])
    await bridge.toldNews.seen([4]); expect(calls.at(-1)).toEqual(['POST', 'told/seen', '{"n":[4]}'])
  })
  it('hears what other Motes asked for, and of a bridge that cannot be asked (wants.js)', async () => {
    const { bridge, es, calls } = await open(() => new Response('{}'))
    const heard = []
    const off = bridge.onWants(v => heard.push(v))
    es.onmessage({ data: '{"_wants":{"wait":1,"new":2}}' }); es.onmessage({ data: '{"_new":0}' }); off()
    expect(heard).toEqual([{ wait: 1, new: 2 }, undefined])
    const sent = async p => { await p; return calls.at(-1) }
    expect(await sent(bridge.wants.answer('0a', 1))).toEqual(['POST', 'wants/0a', '{"allow":true}'])
    expect(await sent(bridge.wants.remove('0a'))).toEqual(['DELETE', 'wants/0a', null])
    expect(await sent(bridge.nearby.may('p1', { fetchRoom: null }))).toEqual(['PUT', 'nearby/pairs/p1', '{"fetchRoom":null}'])
  })
})

describe('answers that do not come', () => {
  it('the notice of a new device is read for until the device is there', () => {
    expect(pairsDue(1, undefined)).toBe(true); expect(pairsDue(1, [DEN])).toBe(!DEN.isNew)
    expect(pairsDue(1, [{ ...DEN, isNew: false }])).toBe(true); expect(pairsDue(1, [{ ...DEN, isNew: true }])).toBe(false); expect(pairsDue(0, undefined)).toBe(false)
  })
  it('a used code says that its device was removed only after the devices were read since', () => {
    const u = usedCodes(); const used = { ...P, state: 'used' }
    u.read(900); u.seen([used], 1000); expect(u.knows(P.id)).toBe(false)
    const row = playRow(used, undefined, 0, u.knows(P.id))
    expect(row).toMatchObject({ text: 'used', act: 'revoke', pair: null }); expect(revokeWords(row)).toMatch(/^The device that used it can no longer play from here/)
    u.seen([used], 5000); u.read(1500); expect(u.knows(P.id)).toBe(true); u.read(10); expect(u.knows(P.id)).toBe(true)
    expect(playRow(used, [], 0, true)).toMatchObject({ act: 'remove' }); expect(playRow(used, [{ ...DEN, via: P.id }], 0, false).act).toBe('revoke')
    u.seen(null, 1)
  })
  it('a shown code runs out by the clock from its last answer', () => {
    expect(sinceRead(0, 5000)).toBe(0); expect(sinceRead(1000, 601900)).toBe(600); expect(sinceRead(9000, 1000)).toBe(0)
    expect(playRow(P, [], sinceRead(1000, 602000)).state).toBe('expired')
  })
  it('a failed revoke is told in words', () => {
    for (const s of [undefined, 0, 404, 500]) expect(revokeError(s)).not.toMatch(/[{}\d]/)
    expect(revokeError(500)).toContain('may still work'); expect(revokeError(404)).toBe('It is gone already.')
  })
})
describe('revoking through the bridge', () => {
  it('an answer without a body is done; a refusal comes in words, not as JSON', async () => {
    vi.stubGlobal('localStorage', { getItem: () => JSON.stringify({ port: '1', token: 'a'.repeat(32) }), setItem () {} })
    vi.stubGlobal('location', { protocol: 'https:', hostname: 'example.org' })
    let es; vi.stubGlobal('EventSource', class { constructor () { es = this } close () {} })
    vi.resetModules()
    const bridge = await import('../js/bridge.js'); const up = bridge.probe(); es.onopen(); await up
    vi.stubGlobal('fetch', async () => new Response(null, { status: 204 })); expect(await bridge.share.revoke('k0123456')).toBeNull()
    vi.stubGlobal('fetch', async () => new Response('{"error":"in words"}', { status: 500 }))
    await expect(bridge.share.revoke('k0123456')).rejects.toMatchObject({ message: 'in words', status: 500 })
    vi.unstubAllGlobals()
  })
})

describe('what the owner and the joining device are told', () => {
  it('says on both sides that access lasts until it is taken away', () => {
    expect(TEXT.boxNote).toContain('until you remove it')
    expect(TEXT.consent).toContain('until that computer removes this device')
    expect(newPairNotice({ pairs: [{ pid: 'a', name: 'Phone', ip: '192.0.2.7', isNew: true, stream: true, made: 1 }] }).text).toContain('until you remove it')
  })
  it('a used code may have been used by this very device', () => {
    expect(codeError(410, 'used')).toContain('If you just used it here, look under devices, then libraries.')
  })
  it('gives each refusal its step on the computer the code came from, by its name', () => {
    const by = why => codeSteps(409, why, '', { name: 'study', mine: 'desk' }).map(stepText)
    for (const y of ['expired', 'void', 'refused', 'bad']) expect(by(y)).toEqual(['On study: devices, sharing, press “new link” and tick “can play from here”.'])
    expect(by('used')).toEqual(['On study: devices, sharing, remove devices you do not know, then “new link”.'])
    expect(by('full')).toEqual(['On study: devices, sharing, press “remove” on one device.'])
    expect(by('no')).toEqual(['On study: devices, sharing, under “blocked”, press “unblock” beside desk.'])
    expect(by('unreachable')).toEqual(['On study: devices, sharing, press “share this bridge’s list” if sharing is off.'])
    expect(by('lost')).toEqual(['On study: devices, sharing, remove desk if listed, then “new link”.'])
    expect(by('busy')).toEqual([])
    expect(codeSteps(403, '', 'blocked (address): x', { name: 'study' }).map(stepText)).toEqual(['On this device: join its home network, or turn on Tailscale.', 'On study: turn on Tailscale, if this device is away.'])
    expect(codeSteps(500)).toEqual([])
  })
  it('says where to turn off the setting that connecting turned on', () => {
    expect(TEXT.staysOn).toContain('settings, network')
  })
})
