import { describe, it, expect } from 'vitest'
import {
  MAX_CHAP_TITLE, decode, encode, fromPad, fromTv, checkPlay, checkTyping, stateMessage, fingerprint, nonce, macText, mac, sameMac, bucket,
  MAX_MSG, MAX_TEXT, KEYS, FEATURES, GO_TO, level, artOk, artParts, checkArt, checkChap, ART_MAX, ART_CHUNK, ART_PARTS, MAX_SUBS
} from '../js/pad-wire.js'
import { newPad, newInst } from '../js/pad-pair.js'

const PAD = newPad(); const INST = newInst()
const N = nonce()
const M = 'A'.repeat(43)
// what a state and a play carry from level 2 on, when the page says none of it
const STATE2 = { pivot: '', layer: 'page', offer: false }
const PLAY2 = { art: '', shape: '', prev: false, next: false, fill: false, loading: false, shuffle: false, repeat: '', chap: null, subs: [], rates: [] }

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
    expect(fromPad({ t: 'auth', mac: M, inst: INST, name: ' my\nphone ' })).toEqual({ t: 'auth', mac: M, inst: INST, name: 'my phone', f: 1 })
    expect(fromPad({ t: 'auth', mac: M, inst: INST })).toEqual({ t: 'auth', mac: M, inst: INST, name: '', f: 1 })
    expect(fromPad({ t: 'key', k: 'up', s: 3 })).toEqual({ t: 'key', k: 'up', s: 3, r: false })
    expect(fromPad({ t: 'key', k: 'ok', s: 3, r: true })).toEqual({ t: 'key', k: 'ok', s: 3, r: true })
    expect(fromPad({ t: 'seek', to: 61.5, s: 4 })).toEqual({ t: 'seek', to: 61.5, s: 4 })
    expect(fromPad({ t: 'vol', v: 0.5, s: 5 })).toEqual({ t: 'vol', v: 0.5, s: 5 })
    expect(fromPad({ t: 'text', v: 'sintel', s: 6 })).toEqual({ t: 'text', v: 'sintel', s: 6 })
    expect(fromPad({ t: 'submit', s: 7 })).toEqual({ t: 'submit', s: 7 })
    expect(fromPad({ t: 'search', s: 8 })).toEqual({ t: 'search', s: 8 })
    expect(fromPad({ t: 'ping', x: 1 })).toEqual({ t: 'ping' })
    for (const k of KEYS) expect(fromPad({ t: 'key', k, s: 0, to: { shuffle: true, repeat: 'all' }[k] })?.k).toBe(k)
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
    expect(s).toEqual({ t: 'state', ack: 3, view: 'movies', focus: 'Sintel, film', typing: { kind: 'search', label: 'search', value: 'sin' }, play: { ...play, ...PLAY2 }, gesture: true, others: ['tablet', 'b', 'c', 'd'], ...STATE2 })
    expect(fromTv({ t: 'state', ack: 0, view: 5, focus: 'x'.repeat(201), play: { kind: 'x' }, others: 'x' })).toEqual({ t: 'state', ack: 0, view: '', focus: '', typing: null, play: null, gesture: false, others: [], ...STATE2 })
    expect(fromTv({ t: 'state' })).toBeNull()
  })
  it('takes the handshake answers and refusals', () => {
    expect(fromTv({ t: 'hi', n: N, mac: M })).toEqual({ t: 'hi', n: N, mac: M })
    expect(fromTv({ t: 'hi', n: N, mac: 'x' })).toBeNull()
    expect(fromTv({ t: 'ok', name: 'TV\n' })).toEqual({ t: 'ok', name: 'TV', f: 1 })
    expect(fromTv({ t: 'ok' })).toEqual({ t: 'ok', name: '', f: 1 })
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
      .toEqual({ kind: 'book', title: 'T', sub: '', pos: 1, dur: 0, paused: false, rate: 1, vol: 1, muted: false, at: 2, ...PLAY2 })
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

describe('a book open on the TV', () => {
  const book = { title: 'The Paper Lighthouse', chapter: 'First', pct: 12 }
  it('takes the strip’s keys, and no others', () => {
    for (const k of ['page-prev', 'page-next', 'contents', 'larger', 'smaller', 'listen', 'shut']) expect(fromPad({ t: 'key', k, s: 1 })).toEqual({ t: 'key', k, s: 1, r: false })
    for (const k of ['page', 'close', 'open', 'quote']) expect(fromPad({ t: 'key', k, s: 1 })).toBeNull()
  })
  it('tells the title, the chapter and the percent, and nothing else', () => {
    const m = stateMessage({ book: { ...book, quote: 'secret words', notes: 3 }, layer: 'reader' })
    expect([m.book, m.layer]).toEqual([book, 'reader'])
    expect(fromTv({ ...m, book: { ...book, note: 'x' } }).book).toEqual(book)
    expect(fromTv(stateMessage({ book: { title: 't'.repeat(900), chapter: 'c'.repeat(900), pct: null } })).book).toEqual({ title: 't'.repeat(300), chapter: 'c'.repeat(MAX_CHAP_TITLE), pct: -1 })
    expect('book' in stateMessage({})).toBe(false)
  })
  it.each([null, 'x', [], {}, { title: 1, chapter: '', pct: 1 }, { title: 'a', chapter: 'b', pct: 101 }, { title: 'a', chapter: 'b', pct: 1.5 }, { title: 'a', chapter: 'b'.repeat(999), pct: 1 }, { title: 'a'.repeat(301), chapter: '', pct: 1 }])('refuses the book %j', bad => {
    expect('book' in fromTv({ t: 'state', ack: 0, book: bad })).toBe(false)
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
    expect(stateMessage()).toEqual({ t: 'state', ack: 0, view: '', focus: '', typing: null, play: null, gesture: false, others: [], ...STATE2 })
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

// pictures for the tests: real signatures, invented bytes
const b64 = bytes => Buffer.from(bytes).toString('base64')
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='
const jpeg = (n = 64) => 'data:image/jpeg;base64,' + b64([0xff, 0xd8, 0xff, 0xe0, ...Array(n).fill(7)])
const WEBP = 'data:image/webp;base64,' + b64([...Buffer.from('RIFF'), 1, 2, 3, 4, ...Buffer.from('WEBPVP8 '), ...Array(20).fill(1)])

describe('level 2: the feature level', () => {
  it('reads f in auth and ok; absent or malformed is level 1', () => {
    expect(FEATURES).toBe(4)
    expect(fromPad({ t: 'auth', mac: M, inst: INST, f: 2 }).f).toBe(2)
    expect(fromTv({ t: 'ok', name: 'TV', f: 2 }).f).toBe(2)
    for (const f of [0, -1, 1.5, '2', null, 1001, {}]) {
      expect(fromPad({ t: 'auth', mac: M, inst: INST, f }).f).toBe(1)
      expect(fromTv({ t: 'ok', f }).f).toBe(1)
    }
    expect(level(undefined)).toBe(1); expect(level(3)).toBe(3)
  })
})

describe('level 2: phone -> TV', () => {
  it('takes go to a section of the strip, and nothing else', () => {
    for (const to of GO_TO) expect(fromPad({ t: 'go', to, s: 1 })).toEqual({ t: 'go', to, s: 1 })
    for (const to of ['#/movies', 'files', 'settings', '/', 'apps', 'Movies', '', null, 3]) expect(fromPad({ t: 'go', to, s: 1 })).toBeNull()
    expect(fromPad({ t: 'go', to: 'home' })).toBeNull()
    expect(fromPad({ t: 'go', to: 'home', s: 1, route: '#/t/x', href: 'https://x' })).toEqual({ t: 'go', to: 'home', s: 1 }) // never a route or a link
  })
  it('takes sub by its place, -1 for none', () => {
    expect(fromPad({ t: 'sub', i: -1, s: 2 })).toEqual({ t: 'sub', i: -1, s: 2 })
    expect(fromPad({ t: 'sub', i: MAX_SUBS - 1, s: 2 })).toEqual({ t: 'sub', i: MAX_SUBS - 1, s: 2 })
    for (const i of [-2, MAX_SUBS, 1.5, '1', null]) expect(fromPad({ t: 'sub', i, s: 2 })).toBeNull()
    expect(fromPad({ t: 'sub', i: 0 })).toBeNull()
  })
  it('takes rate in the player\'s bounds', () => {
    expect(fromPad({ t: 'rate', v: 1.25, s: 3 })).toEqual({ t: 'rate', v: 1.25, s: 3 })
    for (const v of [0.2, 4.5, NaN, '1', null]) expect(fromPad({ t: 'rate', v, s: 3 })).toBeNull()
  })
  it('takes the chapter keys', () => {
    expect(fromPad({ t: 'key', k: 'chap-prev', s: 1 })).toEqual({ t: 'key', k: 'chap-prev', s: 1, r: false })
    expect(fromPad({ t: 'key', k: 'chap-next', s: 1 })).toEqual({ t: 'key', k: 'chap-next', s: 1, r: false })
    expect(fromPad({ t: 'key', k: 'chap-last', s: 1 })).toBeNull()
  })
})

describe('level 4: shuffle and repeat', () => {
  const song = { kind: 'audio', title: 'T', pos: 1, at: 2 }
  it('takes the two keys with what is wanted, and nothing else', () => {
    for (const to of [true, false]) expect(fromPad({ t: 'key', k: 'shuffle', s: 1, to })).toEqual({ t: 'key', k: 'shuffle', s: 1, r: false, to })
    for (const to of ['off', 'all', 'one']) expect(fromPad({ t: 'key', k: 'repeat', s: 1, to })).toEqual({ t: 'key', k: 'repeat', s: 1, r: false, to })
    for (const to of [undefined, null, 1, 'on', {}, ['one'], 'x'.repeat(3000)]) for (const k of ['shuffle', 'repeat']) expect(fromPad({ t: 'key', k, s: 1, to })).toBeNull()
    expect([fromPad({ t: 'key', k: 'shuffle', s: 1, to: 'one' }), fromPad({ t: 'key', k: 'repeat', s: 1, to: true })]).toEqual([null, null])
    expect(fromPad({ t: 'key', k: 'next', s: 1, to: 'one' })).toEqual({ t: 'key', k: 'next', s: 1, r: false })
  })
  it('reads the two of a song', () => {
    for (const repeat of ['off', 'all', 'one']) expect(checkPlay({ ...song, shuffle: true, repeat })).toMatchObject({ shuffle: true, repeat })
    expect(checkPlay({ ...song, shuffle: 1, repeat: 'off' })).toMatchObject({ shuffle: false, repeat: 'off' })
  })
  it('has neither for an older page, a book, a film or anything malformed', () => {
    const none = { shuffle: false, repeat: '' }
    expect(checkPlay(song)).toMatchObject(none)
    for (const kind of ['book', 'video']) expect(checkPlay({ ...song, kind, shuffle: true, repeat: 'all' })).toMatchObject(none)
    for (const repeat of ['ONE', 'x'.repeat(5000), 1, null, ['one'], {}]) expect(checkPlay({ ...song, shuffle: true, repeat })).toMatchObject(none)
  })
  it('adds little to the message', () => {
    const size = play => JSON.stringify(stateMessage({ play })).length
    expect(size({ ...song, shuffle: false, repeat: 'one' }) - size(song)).toBeLessThan(40)
  })
})

describe('level 2: TV -> phone', () => {
  const play = { kind: 'book', title: 'T', pos: 1, at: 2 }
  it('reads pivot, layer and offer in state, with defaults for anything else', () => {
    expect(fromTv({ t: 'state', ack: 1, pivot: 'books', layer: 'dialog', offer: true })).toMatchObject({ pivot: 'books', layer: 'dialog', offer: true })
    expect(fromTv({ t: 'state', ack: 1, pivot: 'files', layer: 'window', offer: 'yes' })).toMatchObject({ pivot: '', layer: 'page', offer: false })
    expect(stateMessage({ pivot: 'settings', layer: 'x', offer: 1 })).toMatchObject({ pivot: '', layer: 'page', offer: true })
  })
  it('reads the play fields: art, shape, prev, next, fill', () => {
    const p = checkPlay({ ...play, art: 'k3j2a9', shape: 'square', prev: true, next: true, fill: true })
    expect(p).toMatchObject({ art: 'k3j2a9', shape: 'square', prev: true, next: true, fill: true })
    const q = checkPlay({ ...play, art: 'https://x/y.jpg', shape: 'round', prev: 1, next: 'y', fill: {} })
    expect(q).toMatchObject({ art: '', shape: '', prev: false, next: false, fill: false })
  })
  it('reads loading only as true, and anything else as not loading', () => {
    expect(checkPlay({ ...play, loading: true }).loading).toBe(true)
    for (const v of [1, 'true', {}, null, undefined]) expect(checkPlay({ ...play, loading: v }).loading).toBe(false)
    expect(checkPlay({ ...play, art: 'A'.repeat(17) }).art).toBe('')
  })
  it('reads a chapter, and refuses one out of its bounds', () => {
    expect(checkPlay({ ...play, chap: { i: 2, n: 9, title: ' Three\n' } }).chap).toEqual({ i: 2, n: 9, title: 'Three' })
    expect(checkChap({ i: 0, n: 1 })).toEqual({ i: 0, n: 1, title: '' })
    for (const c of [{ i: 9, n: 9 }, { i: -1, n: 3 }, { i: 0, n: 0 }, { i: 0, n: 1e5 }, { i: 0, n: 2, title: 'x'.repeat(241) }, [], 'c']) expect(checkChap(c)).toBeNull()
    expect(checkChap({ i: 0, n: 1, title: 'x'.repeat(200) }).title).toHaveLength(120)
  })
  it('reads up to 8 subtitles and 8 speeds, dropping the malformed', () => {
    const subs = Array.from({ length: 10 }, (_, i) => ({ label: 'Track ' + i, on: i === 1 }))
    const p = checkPlay({ ...play, subs, rates: [0.75, 1, 9, '2', 1.5, 2, 2.5, 3, 3.5, 4] })
    expect(p.subs).toHaveLength(8); expect(p.subs[1]).toEqual({ label: 'Track 1', on: true })
    expect(p.rates).toEqual([0.75, 1, 1.5, 2, 2.5, 3])
    expect(checkPlay({ ...play, subs: [{ label: 5 }, null, { label: 'x\u202e', on: 'yes' }], rates: 'fast' })).toMatchObject({ subs: [{ label: 'x', on: false }], rates: [] })
    const m = stateMessage({ play: { ...play, subs: Array(12).fill({ label: 'L'.repeat(90), on: 1 }), rates: Array(12).fill(1), chap: { i: 0, n: 1, title: 'c'.repeat(200) } } })
    expect(m.play.subs).toHaveLength(8); expect(m.play.subs[0]).toEqual({ label: 'L'.repeat(64), on: true })
    expect(m.play.rates).toHaveLength(8); expect(m.play.chap.title).toHaveLength(120)
  })
  it('says nope about go, sub and rate as well as keys', () => {
    for (const k of ['go', 'sub', 'rate', 'text']) expect(fromTv({ t: 'nope', k })).toEqual({ t: 'nope', k })
    expect(fromTv({ t: 'nope', k: 'route' })).toBeNull()
  })
})

describe('level 2: pictures', () => {
  it('accepts a JPEG, PNG or WebP data: URL whose bytes are what it says', () => {
    expect(artOk(PNG)).toBe(true)
    expect(artOk(jpeg())).toBe(true)
    expect(artOk(WEBP)).toBe(true)
  })
  it.each([
    ['an SVG', 'data:image/svg+xml;base64,' + b64(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>x()</script></svg>'))],
    ['an address', 'https://images.example/poster.jpg'],
    ['a GIF', 'data:image/gif;base64,' + b64(Buffer.from('GIF89a' + 'x'.repeat(30)))],
    ['not base64', 'data:image/png;base64,iVBORw0KGgo!AAAAN SUhEUg=='],
    ['base64 of the wrong length', 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgA'],
    ['PNG bytes called JPEG', PNG.replace('image/png', 'image/jpeg')],
    ['JPEG bytes called WebP', jpeg().replace('image/jpeg', 'image/webp')],
    ['too short to tell', 'data:image/jpeg;base64,/9j/'],
    ['over 64 KB', jpeg(ART_MAX)],
    ['not text', 42]
  ])('refuses %s', (_, url) => expect(artOk(url)).toBe(false))

  it('splits a picture into parts the phone accepts, and refuses one it may not be shown', () => {
    const url = jpeg(9000)
    const parts = artParts('abc1', url)
    expect(parts.length).toBe(Math.ceil(url.length / ART_CHUNK))
    expect(parts.every((p, i) => p.i === i && p.n === parts.length && p.d.length <= ART_CHUNK && encode(p) !== null)).toBe(true)
    expect(parts.map(p => fromTv(p))).toEqual(parts)
    expect(parts.map(p => p.d).join('')).toBe(url)
    expect(artParts('abc1', jpeg(ART_MAX))).toBeNull()
    expect(artParts('abc1', 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=')).toBeNull()
    expect(artParts('../x', url)).toBeNull()
  })
  it.each([
    { t: 'art', id: 'a', i: 0, n: 1, d: '' },
    { t: 'art', id: 'a', i: 0, n: 1, d: 'x'.repeat(ART_CHUNK + 1) },
    { t: 'art', id: 'a', i: 0, n: 1, d: '<svg>' },
    { t: 'art', id: 'a', i: 1, n: 1, d: 'AAAA' },
    { t: 'art', id: 'a', i: 0, n: ART_PARTS + 1, d: 'AAAA' },
    { t: 'art', id: 'A/B', i: 0, n: 1, d: 'AAAA' },
    { t: 'art', id: 'a', i: 0, n: 1, d: 5 }
  ])('refuses the art part %j', m => { expect(fromTv(m)).toBeNull(); expect(checkArt(m)).toBeNull() })
})
