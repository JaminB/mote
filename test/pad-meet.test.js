import { describe, it, expect, vi } from 'vitest'
import { encodeHint, decodeHint, meetServers, hintFrom, homeCandidate, withoutHome, sealSdp, openSeal, unsealed, MAX_HOME, meetWord } from '../js/pad-meet.js'
import { b64uEncode } from '../js/codec.js'
import { newPad, newRoom, roomHash } from '../js/pad-pair.js'

const HOME = '192.168.1.20'; const TAIL = '100.101.102.103'
const H = encodeHint({ port: 6683, ips: [HOME, TAIL] })
const raw = (...b) => b64uEncode(new Uint8Array(b))

describe('the hint', () => {
  it('goes round, 11 to 22 characters', () => {
    expect(decodeHint(H)).toEqual({ port: 6683, ips: [HOME, TAIL] })
    expect(H).toHaveLength(16)
    expect(encodeHint({ port: 6683, ips: [HOME] })).toHaveLength(11)
    expect(decodeHint(encodeHint({ port: 6683, ips: [HOME, TAIL, '10.0.0.9', '10.0.0.10'] })).ips).toEqual([HOME, TAIL, '10.0.0.9'])
  })
  it('is made of private addresses only', () => {
    expect(decodeHint(encodeHint({ port: 6683, ips: [null, HOME, HOME, '203.0.113.7'] }))).toEqual({ port: 6683, ips: [HOME] })
    expect(encodeHint({ port: 6683, ips: [null, '203.0.113.7'] })).toBeNull()
    expect(encodeHint({ port: null, ips: [HOME] })).toBeNull()
    expect(encodeHint({ port: 80, ips: [HOME] })).toBeNull()
  })
  it.each([
    ['a public address', raw(1, 26, 27, 1, 203, 0, 113, 7)], ['one public among private', raw(1, 26, 27, 2, 192, 168, 1, 20, 8, 8, 8, 8)],
    ['loopback', raw(1, 26, 27, 1, 127, 0, 0, 1)], ['another version', raw(2, 26, 27, 1, 192, 168, 1, 20)], ['a low port', raw(1, 0, 53, 1, 192, 168, 1, 20)],
    ['no address', raw(1, 26, 27, 0, 192, 168, 1, 20)], ['a wrong count', raw(1, 26, 27, 2, 192, 168, 1, 20)], ['two spellings', H.slice(0, 11)],
    ['a mark', H + '='], ['nothing', ''], ['not a text', 7], ['undefined', undefined]
  ])('refuses %s', (_, h) => { expect(decodeHint(h)).toBeNull(); expect(meetServers(h)).toEqual([]) })
  it('becomes STUN servers', () => expect(meetServers(H)).toEqual([{ urls: ['stun:192.168.1.20:6683', 'stun:100.101.102.103:6683'] }]))
  it('comes from what the bridge says', () => {
    const on = { meet: { on: true, port: 6683, waiting: null, heard: null } }
    expect(hintFrom(on, { addr: HOME, tailscale: TAIL })).toBe(H)
    expect(decodeHint(hintFrom(on, { addr: HOME, tailscale: null, vpnAddr: '10.13.7.9' })).ips).toEqual([HOME, '10.13.7.9'])
    expect(hintFrom({ meet: { on: false, port: null } }, { addr: HOME })).toBe('')
    expect(hintFrom({}, { addr: HOME })).toBeNull() // a bridge before 0.10
    expect(hintFrom(null)).toBeNull()
    expect(hintFrom({ meet: { on: true, port: null, waiting: 'port' } }, { addr: HOME })).toBeNull() // for now: nothing is forgotten
    expect(hintFrom(on, { addr: null, tailscale: null })).toBeNull()
  })
})

describe('candidates', () => {
  it('are written anew from the parts that matter', () => {
    expect(homeCandidate(`a=candidate:12 1 UDP 1677729535 ${HOME} 50000 typ srflx raddr 10.1.1.1 rport 50000 generation 0 ufrag x`))
      .toBe(`candidate:12 1 udp 1677729535 ${HOME} 50000 typ srflx raddr 0.0.0.0 rport 0`)
    expect(homeCandidate(`candidate:1 1 udp 5 ${TAIL} 1024 typ host`)).toBe(`candidate:1 1 udp 5 ${TAIL} 1024 typ host`)
  })
  it.each([
    'candidate:1 1 udp 5 203.0.113.7 50000 typ host', 'candidate:1 1 udp 5 127.0.0.1 50000 typ host', `candidate:1 1 tcp 5 ${HOME} 50000 typ host`,
    `candidate:1 1 udp 5 ${HOME} 53 typ host`, `candidate:1 1 udp 5 ${HOME} 70000 typ host`, `candidate:1 2 udp 5 ${HOME} 50000 typ host`,
    `candidate:1 1 udp 5 ${HOME} 50000 typ relay`, `candidate:1 1 udp 5 ${HOME} 50000 typ host\r\na=x`, `candidate:1 1 udp 5 ${HOME} 50000 typ hostile`,
    'candidate:1 1 udp 5 a.local 50000 typ host', `candidate:1 1 udp 9999999999 ${HOME} 50000 typ host`, `candidate:1 1 udp 5 ${HOME} 50000 typ host${' '.repeat(256)}`, null, {}
  ])('refuse %s', c => expect(homeCandidate(c)).toBeNull())
})

const SDP = ['v=0', 'o=- 1 2 IN IP4 127.0.0.1', 's=-', 'a=fingerprint:sha-256 AA', 'm=application 50000 UDP/DTLS/SCTP webrtc-datachannel', `c=IN IP4 ${HOME}`,
  'a=candidate:1 1 udp 2113937151 aa-bb.local 50000 typ host', `a=candidate:2 1 udp 1677729535 ${HOME} 50000 typ srflx raddr 0.0.0.0 rport 0`,
  `a=candidate:3 1 udp 1677729534 203.0.113.7 50000 typ srflx raddr ${HOME} rport 50000`, `a=candidate:4 1 udp 2113937151 ${TAIL} 50001 typ host`, 'a=mid:0', ''].join('\r\n')

describe('the seal', () => {
  const at = async () => { const { key } = newPad(); return { key, hash: await roomHash(newRoom()) } }
  it('keeps private addresses out of the SDP and brings them over', async () => {
    const k = await at()
    const sdp = await sealSdp({ sdp: SDP, role: 'offer', ...k, hint: H })
    for (const ip of [HOME, TAIL]) expect(sdp).not.toContain(ip)
    expect(sdp).toContain('aa-bb.local'); expect(sdp).toContain('203.0.113.7')
    expect(sdp.indexOf('a=x-mote:')).toBeLessThan(sdp.indexOf('m=application'))
    expect(await openSeal({ sdp, role: 'offer', ...k })).toEqual({ h: H, c: [`candidate:2 1 udp 1677729535 ${HOME} 50000 typ srflx raddr 0.0.0.0 rport 0`, `candidate:4 1 udp 2113937151 ${TAIL} 50001 typ host`] })
    expect(unsealed(sdp)).toBe(withoutHome(SDP).sdp)
  })
  it('leaves the browser’s own address for an end that may not read the seal', () => {
    const { sdp, home } = withoutHome(SDP, false)
    expect(sdp).toContain(`${TAIL} 50001 typ host`)
    expect(sdp).not.toContain(HOME)
    expect(home).toHaveLength(1)
  })
  it('is not opened by another key, room or role, nor when touched', async () => {
    const k = await at(); const other = await at()
    const sdp = await sealSdp({ sdp: SDP, role: 'offer', ...k, hint: '' })
    expect((await openSeal({ sdp, role: 'offer', ...k })).h).toBe('')
    expect(await openSeal({ sdp, role: 'answer', ...k })).toBeNull()
    expect(await openSeal({ sdp, role: 'offer', key: other.key, hash: k.hash })).toBeNull()
    expect(await openSeal({ sdp, role: 'offer', key: k.key, hash: other.hash })).toBeNull()
    const i = sdp.indexOf('x-mote:') + 30
    expect(await openSeal({ sdp: sdp.slice(0, i) + (sdp[i] === 'A' ? 'B' : 'A') + sdp.slice(i + 1), role: 'offer', ...k })).toBeNull()
    expect(await openSeal({ sdp: SDP, role: 'offer', ...k })).toBeNull()
    expect(await openSeal({ sdp: 'a=x-mote:' + 'A'.repeat(4000) + '\r\n', role: 'offer', ...k })).toBeNull()
    expect(await openSeal({ sdp: 'a=x-mote:AAAAA\r\n', role: 'offer', ...k })).toBeNull()
  })
  it('carries at most MAX_HOME, in an SDP without a media line too', async () => {
    const k = await at()
    const many = Array.from({ length: 12 }, (_, i) => `a=candidate:${i} 1 udp 5 10.0.0.${i + 1} 5000 typ srflx raddr 0.0.0.0 rport 0\r\n`).join('')
    const sdp = await sealSdp({ sdp: many, role: 'answer', ...k })
    expect(sdp).not.toContain('10.0.0.')
    expect((await openSeal({ sdp, role: 'answer', ...k })).c).toHaveLength(MAX_HOME)
  })
})

describe('what phones are told while the bridge is slow', () => {
  const rig = () => {
    const asked = []; const infos = []; const hints = []
    const word = meetWord({ read: () => new Promise((resolve, reject) => { asked.push({ say: (hint, info = { hint }) => resolve({ hint, info }), fail: reject }) }), onInfo: i => infos.push(i), onHint: h => hints.push(h) })
    return { word, asked, infos, hints }
  }
  const fake = async f => { vi.useFakeTimers(); try { await f(ms => vi.advanceTimersByTimeAsync(ms)) } finally { vi.useRealTimers() } }

  it('says after 0.8 s what it knew, and hears an answer that comes later', () => fake(async pass => {
    const { word, asked, infos, hints } = rig()
    let got; word.now().then(v => { got = v })
    await pass(799); expect(got).toBe(undefined)
    await pass(1); expect(got).toBe(null)
    await pass(2200); asked[0].say('H1'); await pass(0)
    expect(infos).toEqual([{ hint: 'H1' }]) // the switch can be drawn
    expect(hints).toEqual(['H1'])
    word.now().then(v => { got = v }); await pass(0); asked[1].say('H1'); await pass(0)
    expect(got).toBe('H1'); expect(hints).toEqual(['H1'])
  }))
  it('never gives the old hint once the switch went off, also from an answer still on its way', () => fake(async pass => {
    const { word, asked, hints } = rig()
    word.now(); await pass(0); asked[0].say('H1'); await pass(0)
    word.now(); await pass(0) // asked while it was on
    word.saved(false)
    expect(hints).toEqual(['H1', ''])
    let got; word.now().then(v => { got = v }); await pass(800)
    expect(got).toBe('')
    asked[1].say('H1'); await pass(0)
    word.now().then(v => { got = v }); await pass(800)
    expect(got).toBe(''); expect(hints).toEqual(['H1', ''])
  }))
  it('switched on, says nothing of what was before; switched off elsewhere, phones hear it late', () => fake(async pass => {
    const { word, asked, hints } = rig()
    word.now(); await pass(0); asked[0].say('H1'); await pass(0)
    word.saved(true)
    let got; word.now().then(v => { got = v }); await pass(800); expect(got).toBe(null)
    asked[1].say('H2'); await pass(0)
    word.now().then(v => { got = v }); await pass(800); expect(got).toBe('H2')
    asked[2].say(''); await pass(0)
    expect(hints).toEqual(['H1', null, 'H2', ''])
  }))
  it('an older answer that comes last changes nothing, and a failed one leaves what was known', () => fake(async pass => {
    const { word, asked, hints } = rig()
    word.now(); word.now(); await pass(0)
    asked[1].say('H2'); await pass(0); asked[0].say('H1'); await pass(0)
    let got; word.now().then(v => { got = v }); await pass(0); asked[2].fail(new Error('gone')); await pass(0)
    expect(got).toBe('H2'); expect(hints).toEqual(['H2'])
  }))
})
