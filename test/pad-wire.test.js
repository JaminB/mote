import { describe, it, expect } from 'vitest'
import {
  decode, encode, fromPad, fromTv, checkPlay, checkTyping, stateMessage, fingerprint, nonce, macText, mac, sameMac, bucket,
  MAX_MSG, MAX_TEXT, KEYS
} from '../js/pad-wire.js'
import { newPad, newInst } from '../js/pad-pair.js'

const PAD = newPad(); const INST = newInst()
const N = nonce()
const M = 'A'.repeat(43)

describe('decode / encode', () => {
  it('reads a plain object with a string t', () => {
    expect(decode('{"t":"ping"}')).toEqual({ t: 'ping' })
    expect(encode({ t: 'ping' })).toBe('{"t":"ping"}')
  })
  it('refuses anything else, and anything over MAX_MSG', () => {
    for (const s of ['[1]', '"t"', '{"t":1}', 'nope', '', null, 7, '{"t":"x","v":"' + 'a'.repeat(MAX_MSG) + '"}']) expect(decode(s)).toBeNull()
    expect(encode({ t: 'text', v: 'a'.repeat(MAX_MSG) })).toBeNull()
  })
})

describe('fromPad', () => {
  it('takes each known message with only its own fields', () => {
    expect(fromPad({ t: 'hello', v: 1, id: PAD.id, n: N, extra: 1 })).toEqual({ t: 'hello', id: PAD.id, n: N })
    expect(fromPad({ t: 'auth', mac: M, inst: INST, name: ' my\nphone ' })).toEqual({ t: 'auth', mac: M, inst: INST, name: 'my phone' })
    expect(fromPad({ t: 'auth', mac: M, inst: INST })).toEqual({ t: 'auth', mac: M, inst: INST, name: '' })
    expect(fromPad({ t: 'key', k: 'up', s: 3 })).toEqual({ t: 'key', k: 'up', s: 3, r: false })
    expect(fromPad({ t: 'key', k: 'ok', s: 3, r: true })).toEqual({ t: 'key', k: 'ok', s: 3, r: true })
    expect(fromPad({ t: 'seek', to: 61.5, s: 4 })).toEqual({ t: 'seek', to: 61.5, s: 4 })
    expect(fromPad({ t: 'vol', v: 0.5, s: 5 })).toEqual({ t: 'vol', v: 0.5, s: 5 })
    expect(fromPad({ t: 'text', v: 'sintel', s: 6 })).toEqual({ t: 'text', v: 'sintel', s: 6 })
    expect(fromPad({ t: 'submit', s: 7 })).toEqual({ t: 'submit', s: 7 })
    expect(fromPad({ t: 'search', s: 8 })).toEqual({ t: 'search', s: 8 })
    expect(fromPad({ t: 'ping', x: 1 })).toEqual({ t: 'ping' })
    for (const k of KEYS) expect(fromPad({ t: 'key', k, s: 0 })?.k).toBe(k)
  })
  it.each([
    { t: 'hello', v: 2, id: PAD.id, n: N },
    { t: 'hello', v: 1, id: 'x', n: N },
    { t: 'hello', v: 1, id: PAD.id, n: 'short' },
    { t: 'auth', mac: 'x', inst: INST },
    { t: 'auth', mac: M, inst: 'x' },
    { t: 'auth', mac: M, inst: INST, name: 'a'.repeat(257) },
    { t: 'key', k: 'eject', s: 1 },
    { t: 'key', k: 'up', s: -1 },
    { t: 'key', k: 'up', s: 1.5 },
    { t: 'key', k: 'up', s: 1, r: 'yes' },
    { t: 'seek', to: -1, s: 1 },
    { t: 'seek', to: Infinity, s: 1 },
    { t: 'vol', v: 1.1, s: 1 },
    { t: 'text', v: 'a'.repeat(MAX_TEXT + 1), s: 1 },
    { t: 'text', v: 5, s: 1 },
    { t: 'submit' },
    { t: 'open', s: 1 },
    [],
    null
  ])('refuses %j', m => expect(fromPad(m)).toBeNull())
})

describe('fromTv', () => {
  const play = { kind: 'video', title: 'Sintel', sub: '', pos: 12, dur: 888, paused: false, rate: 1, vol: 0.8, muted: false, at: 1e12 }
  it('takes a state, cleaning what it carries', () => {
    const s = fromTv({ t: 'state', ack: 3, view: 'movies', focus: 'Sintel, film', typing: { kind: 'search', label: 'search', value: 'sin' }, play, gesture: true, others: ['tablet', 'b', 'c', 'd', 'e'] })
    expect(s).toEqual({ t: 'state', ack: 3, view: 'movies', focus: 'Sintel, film', typing: { kind: 'search', label: 'search', value: 'sin' }, play, gesture: true, others: ['tablet', 'b', 'c', 'd'] })
    expect(fromTv({ t: 'state', ack: 0, view: 5, focus: 'x'.repeat(201), play: { kind: 'x' }, others: 'x' })).toEqual({ t: 'state', ack: 0, view: '', focus: '', typing: null, play: null, gesture: false, others: [] })
    expect(fromTv({ t: 'state' })).toBeNull()
  })
  it('takes the handshake answers and refusals', () => {
    expect(fromTv({ t: 'hi', n: N, mac: M })).toEqual({ t: 'hi', n: N, mac: M })
    expect(fromTv({ t: 'hi', n: N, mac: 'x' })).toBeNull()
    expect(fromTv({ t: 'ok', name: 'TV\n' })).toEqual({ t: 'ok', name: 'TV' })
    expect(fromTv({ t: 'ok' })).toEqual({ t: 'ok', name: '' })
    expect(fromTv({ t: 'ok', name: 'a'.repeat(300) })).toBeNull()
    expect(fromTv({ t: 'no', why: 'gone' })).toEqual({ t: 'no', why: 'gone' })
    expect(fromTv({ t: 'no', why: 'because' })).toBeNull()
    expect(fromTv({ t: 'nope', k: 'ok' })).toEqual({ t: 'nope', k: 'ok' })
    expect(fromTv({ t: 'nope', k: 'text' })).toEqual({ t: 'nope', k: 'text' })
    expect(fromTv({ t: 'nope', k: 'x' })).toBeNull()
    // an arrow at the edge: said with why, which an older remote drops (it shows its refusal as before)
    expect(fromTv({ t: 'nope', k: 'down', why: 'edge' })).toEqual({ t: 'nope', k: 'down', why: 'edge' })
    expect(fromTv({ t: 'nope', k: 'down', why: 'other' })).toEqual({ t: 'nope', k: 'down' })
    expect(fromTv({ t: 'nope', k: 'down', why: { x: 1 } })).toEqual({ t: 'nope', k: 'down' })
    expect(fromTv({ t: 'ping' })).toEqual({ t: 'ping' })
    expect(fromTv({ t: 'eval' })).toBeNull()
    expect(fromTv(null)).toBeNull()
  })
})

describe('checkPlay / checkTyping', () => {
  it('fills defaults for optional fields and refuses the required ones missing', () => {
    expect(checkPlay({ kind: 'book', title: 'T', pos: 1, at: 2, rate: 9, vol: 2, dur: -1, paused: false, muted: 1 }))
      .toEqual({ kind: 'book', title: 'T', sub: '', pos: 1, dur: 0, paused: false, rate: 1, vol: 1, muted: false, at: 2 })
    expect(checkPlay({ kind: 'audio', title: 'T', pos: 1, at: 2 }).paused).toBe(true)
    expect(checkPlay({ kind: 'audio', title: 5, pos: 1, at: 2 })).toBeNull()
    expect(checkPlay({ kind: 'audio', title: 'T', pos: -1, at: 2 })).toBeNull()
    expect(checkPlay({ kind: 'audio', title: 'T', pos: 1 })).toBeNull()
  })
  it('never carries a secret field\'s value', () => {
    expect(checkTyping({ kind: 'secret', label: 'password', value: 'hunter2' })).toEqual({ kind: 'secret', label: 'password', value: '' })
    expect(checkTyping({ kind: 'text' })).toEqual({ kind: 'text', label: '', value: '' })
    expect(checkTyping({ kind: 'code', label: '' })).toBeNull()
  })
})

describe('stateMessage', () => {
  it('cuts every text to what the remote accepts, and drops a secret value', () => {
    const m = stateMessage({ ack: 2, view: 'v'.repeat(40), focus: 'f'.repeat(300), typing: { kind: 'secret', label: 'l', value: 'pw' }, play: { kind: 'audio', title: 't'.repeat(400), sub: 's'.repeat(400), pos: 1, at: 1 }, others: ['a', 'b', 'c', 'd', 'e'] })
    expect(m.view).toHaveLength(32); expect(m.focus).toHaveLength(200)
    expect(m.typing.value).toBe('')
    expect(m.play.title).toHaveLength(300); expect(m.play.sub).toHaveLength(300)
    expect(m.others).toHaveLength(4)
    expect(fromTv(m)).not.toBeNull()
    expect(stateMessage()).toEqual({ t: 'state', ack: 0, view: '', focus: '', typing: null, play: null, gesture: false, others: [] })
    expect(stateMessage({ typing: { kind: 'text', label: 'q', value: 'x'.repeat(600) } }).typing.value).toHaveLength(MAX_TEXT)
  })
})

describe('fingerprint', () => {
  it('reads the SDP\'s fingerprint line', () => {
    expect(fingerprint('v=0\r\na=fingerprint:SHA-256 ab:CD:01\r\na=setup:actpass\r\n')).toBe('sha-256 AB:CD:01')
    expect(fingerprint('v=0\r\n')).toBeNull()
    expect(fingerprint(undefined)).toBeNull()
  })
})

describe('mac', () => {
  const base = { nR: N, nT: nonce(), offer: 'sha-256 AA', answer: 'sha-256 BB' }
  it('differs by role, nonce, fingerprint, install id and key', async () => {
    const a = await mac(PAD.key, macText('tv', base))
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(await mac(PAD.key, macText('tv', base))).toBe(a)
    expect(await mac(PAD.key, macText('pad', { ...base, inst: INST }))).not.toBe(a)
    expect(await mac(PAD.key, macText('tv', { ...base, answer: 'sha-256 CC' }))).not.toBe(a)
    expect(await mac(newPad().key, macText('tv', base))).not.toBe(a)
    expect(macText('pad', { ...base, inst: INST })).not.toBe(macText('pad', { ...base, inst: newInst() }))
    expect(macText('tv', { ...base, inst: INST })).toBe(macText('tv', base)) // the page's MAC covers no install id
  })
  it('compares equal MACs only', () => {
    expect(sameMac('abc', 'abc')).toBe(true)
    expect(sameMac('abc', 'abd')).toBe(false)
    expect(sameMac('abc', 'ab')).toBe(false)
    expect(sameMac(null, 'ab')).toBe(false)
  })
})

describe('bucket', () => {
  it('allows bursts, then the rate', () => {
    const b = bucket({ rate: 2, burst: 3 })
    expect([b.take(0), b.take(0), b.take(0), b.take(0)]).toEqual([true, true, true, false])
    expect(b.take(400)).toBe(false)
    expect(b.take(600)).toBe(true)
    expect(b.take(10000)).toBe(true) // refilled, never beyond the burst
    expect([b.take(10000), b.take(10000), b.take(10000)]).toEqual([true, true, false])
  })
})
