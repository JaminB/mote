import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import {
  b64uEncode, b64uDecode, deflate, inflate, toHex, fromHex, parseMagnet, buildMagnet, trackersTold, copyOf,
  encodeShare, decodeShare, encodeLink, decodeLink, isLink, makeShareUrl, KNOWN_TRACKERS, DEFAULT_WS_TRACKERS,
  libraryTrackers, LIBRARY_TRACKERS_MAX, shareTrackers
} from '../js/codec.js'

const HASH = '08ada5a7a6183aae1e09d831df6748d566095a10'

describe('base64url', () => {
  it('round-trips arbitrary bytes without padding or unsafe characters', () => {
    const bytes = Uint8Array.from({ length: 256 }, (_, i) => i)
    const s = b64uEncode(bytes)
    expect(s).not.toMatch(/[+/=]/)
    expect([...b64uDecode(s)]).toEqual([...bytes])
  })
  it('handles inputs larger than one encoding chunk', () => {
    const bytes = new Uint8Array(0x8000 * 2 + 5).map((_, i) => i % 251)
    expect([...b64uDecode(b64uEncode(bytes))]).toEqual([...bytes])
  })
})

describe('hex and deflate', () => {
  it('round-trips hex', () => expect(toHex(fromHex(HASH))).toBe(HASH))
  it('round-trips deflate', async () => {
    const data = new TextEncoder().encode('abc'.repeat(500))
    const z = await deflate(data)
    expect(z.length).toBeLessThan(data.length)
    expect([...(await inflate(z))]).toEqual([...data])
  })
})

describe('parseMagnet', () => {
  it('parses hash, name, trackers and web seeds', () => {
    const m = parseMagnet(`magnet:?xt=urn:btih:${HASH.toUpperCase()}&dn=Sintel&tr=udp%3A%2F%2Fa%3A1&tr=wss%3A%2F%2Fb&ws=https%3A%2F%2Fw`)
    expect(m).toEqual({ hash: HASH, name: 'Sintel', trackers: ['udp://a:1', 'wss://b'], webseeds: ['https://w'] })
  })
  it('accepts a base32 info hash', () => {
    const b32 = 'BCW2LJ5GDA5K4HRA3GY7OSHNMYYGKYIQ'.slice(0, 32)
    const m = parseMagnet(`magnet:?xt=urn:btih:${b32}`)
    expect(m.hash).toMatch(/^[0-9a-f]{40}$/)
  })
  it.each([
    ['not a magnet'],
    ['magnet:?dn=x'],
    ['magnet:?xt=urn:btih:zzz'],
    ['magnet:?xt=urn:btih:' + '1'.repeat(32)] // 32 chars of '1' is not valid base32
  ])('rejects %s', uri => expect(parseMagnet(uri)).toBeNull())
  it('trims whitespace and ignores case of the scheme', () => {
    expect(parseMagnet(`  MAGNET:?xt=urn:btih:${HASH}  `).hash).toBe(HASH)
  })
})

describe('buildMagnet', () => {
  it('round-trips through parseMagnet', () => {
    const m = buildMagnet({ hash: HASH, name: 'A B&C', trackers: ['udp://t:1/announce'] })
    expect(parseMagnet(m)).toMatchObject({ hash: HASH, name: 'A B&C', trackers: ['udp://t:1/announce'] })
  })
  it('says whether trackers may be missing, and reads it again', () => {
    const m = told => parseMagnet(buildMagnet({ hash: HASH, trackers: ['udp://t:1'], told }))
    expect(m('part')).toMatchObject({ part: true, trackers: ['udp://t:1'] })
    expect(trackersTold(m('part'))).toBe('part')
    expect(m('')).not.toHaveProperty('part')
    expect(trackersTold(m(''))).toBe('all')
    expect(m('all')).toMatchObject({ all: true })
    const none = told => buildMagnet({ hash: HASH, told })
    expect(none('all')).not.toContain('x.mote') // the library lost them
    expect(trackersTold(parseMagnet(none('none')))).toBe('none')
    expect(parseMagnet(none('none') + '&x.mote=part')).not.toHaveProperty('all')
    expect(trackersTold(parseMagnet('magnet:?xt=urn:btih:' + HASH))).toBe('') // an id alone says nothing
    expect(trackersTold(parseMagnet('magnet:?xt=urn:btih:' + HASH + '&tr=a&tr.1=b'))).toBe('part')
  })
  it('omits name and trackers when absent', () => expect(buildMagnet({ hash: HASH })).toBe(`magnet:?xt=urn:btih:${HASH}`))
})

describe('copyOf', () => {
  const T = 'udp://tracker.example.org:1337/announce'
  const own = 'https://tracker.example.org/0123456789abcdef0123/announce'
  const from = (told, trackers) => buildMagnet({ hash: HASH, trackers, told })
  it('says that all are there only when the bridge says so', () => {
    expect(copyOf([], from('all', [T]))).toEqual({ tr: [T], told: 'all' })
    expect(copyOf([], from('none', []))).toEqual({ tr: [], told: 'none' })
    for (const m of [undefined, '', from('', [T]), from('part', [T]), from('all', [T, own])]) expect(copyOf([T, own], m)).toEqual({ tr: [T], told: 'part' })
  })
})

describe('libraryTrackers', () => {
  const A = 'udp://a.example.org:1337/announce'
  const B = 'udp://b.example.org:6969'
  it('keeps the trackers the library had when the engine reports fewer (a re-add by hash, a bridge that skipped some)', () => {
    expect(libraryTrackers([A, B], [])).toEqual([A, B])
    expect(libraryTrackers([A, B], [B])).toEqual([A, B])
    expect(libraryTrackers([A, B], undefined)).toEqual([A, B])
  })
  it('adds new ones after them, once, without trailing slashes or the default WebSocket trackers', () => {
    expect(libraryTrackers([A], [B + '/', A, ...DEFAULT_WS_TRACKERS])).toEqual([A, B])
    expect(libraryTrackers(undefined, [B])).toEqual([B])
    expect(libraryTrackers([1, '', null], [B])).toEqual([B])
  })
  it('keeps at most LIBRARY_TRACKERS_MAX, the old ones first', () => {
    const many = Array.from({ length: 40 }, (_, i) => `udp://t${i}.example.org:6969`)
    const out = libraryTrackers([A], many)
    expect(out).toHaveLength(LIBRARY_TRACKERS_MAX)
    expect(out[0]).toBe(A)
    // a pasted magnet's list is not read past the cap
    const big = many.slice()
    Object.defineProperty(big, LIBRARY_TRACKERS_MAX, { get () { throw new Error('read past the cap') } })
    expect(libraryTrackers([], big)).toEqual(many.slice(0, LIBRARY_TRACKERS_MAX))
  })
})

describe('shareTrackers', () => {
  it('keeps public trackers that say nothing private', () => {
    const ok = ['udp://tracker.example.org:1337/announce', 'udp://tracker.example.org:1337', 'http://open.example.net/announce.php', 'https://t.example.org/']
    expect(shareTrackers(ok)).toEqual(ok)
  })
  it('leaves out passkeys, credentials, private addresses and local names', () => {
    expect(shareTrackers([
      'https://user:pw@t.example.org/announce', 'https://t.example.org/SECRET/announce', 'https://t.example.org/announce?passkey=1',
      'https://t.example.org/announce#x', 'udp://192.168.1.20:6969', 'udp://[fe80::1]:6969', 'udp://nas:6969', 'http://localhost/announce',
      'http://x.localhost/announce', 'wss://tracker.webtorrent.dev', 'not a url', 7,
      'udp://a1b2c3d4e5f6passkey.tracker.example.org:6969/announce', 'udp://0123456789abcdef.tracker.example.org:6969',
      'udp://nas.local:6969/announce', 'http://tracker.home.arpa/announce', 'http://router.lan/announce',
      'http://t.corp.internal/announce', 'udp://tracker.example.org:1337/ann\nounce',
      'http://router.lan./announce', 'http://nas.corp/announce', 'http://printer.intranet/announce',
      'udp://tracker.a1b2c3d4e5f6a7b8c9.example.org:6969/announce', 'udp://a1b2c3d4e5f6.tracker.example.org:6969/announce'
    ])).toEqual([])
    const fine = ['udp://opentracker.example.org:6969/announce', 'udp://publictrackerlist.example.org:6969/announce',
      'udp://tracker.opentrackr.org:1337/announce', 'udp://retracker01-msk-virt.corbina.net:80/announce',
      'udp://tracker1.bt.moack.co.kr:80/announce', 'udp://opentracker.i2p.rocks:6969/announce',
      'http://tracker.files.fm:6969/announce', 'udp://tracker.0x7c0.com:6969/announce',
      ...KNOWN_TRACKERS.filter(t => !t.startsWith('wss:'))]
    expect(shareTrackers(fine)).toEqual(fine)
    expect(shareTrackers(undefined)).toEqual([])
  })
  // the same table `netguard::tracker_shareable` is tested against: both must agree on every case
  const table = JSON.parse(readFileSync(new URL('../bridge/testdata/shareable-trackers.json', import.meta.url), 'utf8'))
  it.each(table.pass)('shares %s, as the bridge does', t => expect(shareTrackers([t])).toEqual([t]))
  it.each(table.refuse)('refuses %s, as the bridge does', t => expect(shareTrackers([t])).toEqual([]))
  it('the shared table holds every non-WebSocket entry of KNOWN_TRACKERS', () => {
    for (const t of KNOWN_TRACKERS.filter(t => !t.startsWith('wss:'))) expect(table.pass).toContain(t)
    expect(table.pass.length).toBeGreaterThanOrEqual(40)
    expect(table.refuse.length).toBeGreaterThanOrEqual(25)
  })
})

describe('share links', () => {
  it('is tiny for a bare hash', async () => expect((await encodeShare({ hash: HASH })).length).toBeLessThan(40))
  it('round-trips every field', async () => {
    const opts = { hash: HASH, name: 'Sintel (2010)', file: 5, play: true, time: 123, trackers: ['udp://tracker.opentrackr.org:1337/announce', 'udp://custom.example:80/announce'] }
    const got = await decodeShare(await encodeShare(opts))
    expect(got).toEqual({ ...opts })
  })
  it('never stores the default WebSocket trackers', async () => {
    const withDefaults = await encodeShare({ hash: HASH, trackers: DEFAULT_WS_TRACKERS })
    expect(withDefaults).toBe(await encodeShare({ hash: HASH }))
  })
  it('normalises trailing slashes and de-duplicates trackers', async () => {
    const got = await decodeShare(await encodeShare({ hash: HASH, trackers: ['udp://x.example:1/', 'udp://x.example:1'] }))
    expect(got.trackers).toEqual(['udp://x.example:1'])
  })
  it('caps trackers at 12 and names at 200 characters', async () => {
    const trackers = Array.from({ length: 20 }, (_, i) => `udp://t${i}.example:1/announce`)
    const got = await decodeShare(await encodeShare({ hash: HASH, trackers, name: 'n'.repeat(500) }))
    expect(got.trackers).toHaveLength(12)
    expect(got.name).toHaveLength(200)
  })
  it('deflates long tails only when that is smaller', async () => {
    const name = 'x'.repeat(200)
    const s = await encodeShare({ hash: HASH, name })
    expect(b64uDecode(s)[0] & 128).toBe(128)
    expect((await decodeShare(s)).name).toBe(name)
  })
  it('keeps unicode names intact', async () => {
    expect((await decodeShare(await encodeShare({ hash: HASH, name: 'Björk — Homogenic 日本' }))).name).toBe('Björk — Homogenic 日本')
  })
  it('rejects truncated links', async () => {
    await expect(decodeShare('AAAA')).rejects.toThrow(/too short/)
  })
  it('rejects a payload whose varint is cut off', async () => {
    const raw = new Uint8Array(22); raw[0] = 2; raw[21] = 0x80
    await expect(decodeShare(b64uEncode(raw))).rejects.toThrow(/truncated/)
  })
  it('ignores an unknown tracker index instead of crashing', async () => {
    const raw = new Uint8Array(23); raw[0] = 8; raw[21] = 1; raw[22] = 200
    expect((await decodeShare(b64uEncode(raw))).trackers).toEqual([])
  })
  it('makeShareUrl replaces any existing fragment', async () => {
    vi.stubGlobal('location', { href: 'https://example.com/mote/#old' })
    const u = await makeShareUrl({ hash: HASH })
    expect(u).toBe('https://example.com/mote/#' + encodeLink({ hash: HASH }))
    vi.stubGlobal('location', { href: 'http://127.0.0.1:8137/index.html#/t/abc' })
    expect(await makeShareUrl({ hash: HASH })).toBe('http://127.0.0.1:8137/#' + encodeLink({ hash: HASH }))
    expect(await makeShareUrl({ hash: HASH }, 'https://mote.watch/')).toBe('https://mote.watch/#' + encodeLink({ hash: HASH })) // inside the app
    vi.unstubAllGlobals()
  })
  it('KNOWN_TRACKERS is append-only: indices are part of the link format', () => {
    expect(KNOWN_TRACKERS[0]).toBe('wss://tracker.webtorrent.dev')
    expect(KNOWN_TRACKERS).toHaveLength(16)
    expect(DEFAULT_WS_TRACKERS.every(t => t.startsWith('wss://'))).toBe(true)
  })
})

describe('share links, current format', () => {
  const plain = { hash: HASH, name: '', trackers: [], file: null, play: false, time: 0 }
  const rt = o => decodeLink(encodeLink(o))

  it('a torrent alone is 27 characters: the info-hash and nothing else', () => {
    const s = encodeLink({ hash: HASH })
    expect(s).toHaveLength(27)
    expect(decodeLink(s)).toEqual(plain)
  })
  it('play this file is one more character', () => {
    expect(encodeLink({ hash: HASH, file: 0, play: true })).toHaveLength(28)
    expect(rt({ hash: HASH, file: 0, play: true })).toEqual({ ...plain, file: 0, play: true })
  })
  it('a typical link (play a file at a time, usual trackers) stays under 40 characters', () => {
    const trackers = [...KNOWN_TRACKERS.slice(5, 12), ...DEFAULT_WS_TRACKERS]
    const o = { hash: HASH, file: 3, play: true, time: 3725, trackers }
    expect(encodeLink(o).length).toBeLessThan(40)
    expect(rt(o)).toEqual({ ...plain, file: 3, play: true, time: 3725, trackers: KNOWN_TRACKERS.slice(5, 12) })
  })
  it('round-trips every file index, small and large', () => {
    for (const file of [0, 1, 13, 14, 15, 141, 142, 5000]) expect(rt({ hash: HASH, file }).file).toBe(file)
    expect(rt({ hash: HASH }).file).toBeNull()
  })
  it('leaves the name out unless given, and round-trips it when given', () => {
    expect(rt({ hash: HASH, name: 'Björk — Homogenic 日本', play: true })).toEqual({ ...plain, play: true, name: 'Björk — Homogenic 日本' })
    expect(rt({ hash: HASH, name: 'n'.repeat(500) }).name).toHaveLength(200)
  })
  it('carries every known tracker in a bitmask, and never the defaults', () => {
    expect(encodeLink({ hash: HASH, trackers: DEFAULT_WS_TRACKERS })).toBe(encodeLink({ hash: HASH }))
    const all = KNOWN_TRACKERS.filter(t => !DEFAULT_WS_TRACKERS.includes(t))
    expect(rt({ hash: HASH, trackers: KNOWN_TRACKERS }).trackers).toEqual(all)
    expect(encodeLink({ hash: HASH, trackers: KNOWN_TRACKERS }).length).toBeLessThanOrEqual(32)
    expect(rt({ hash: HASH, trackers: [KNOWN_TRACKERS[15] + '/'] }).trackers).toEqual([KNOWN_TRACKERS[15]])
  })
  it('drops unknown trackers when a known one applies', () => {
    expect(rt({ hash: HASH, trackers: [KNOWN_TRACKERS[6], 'udp://private.example:1337/announce'] }).trackers).toEqual([KNOWN_TRACKERS[6]])
  })
  it('carries two unknown trackers, compactly, when no known one applies', () => {
    const trackers = ['udp://private.example:1337/announce', 'https://t.example/a/b', 'http://third.example/announce', 'gopher://nope']
    const got = rt({ hash: HASH, trackers, name: 'x', file: 20, time: 9 })
    expect(got).toEqual({ ...plain, name: 'x', file: 20, time: 9, trackers: trackers.slice(0, 2) })
    const one = encodeLink({ hash: HASH, trackers: ['udp://private.example:1337/announce'] })
    expect(b64uDecode(one).length).toBe(20 + 1 + 2 + 'private.example:1337'.length)
    expect(rt({ hash: HASH, trackers: ['gopher://nope'] })).toEqual(plain)
    expect(rt({ hash: HASH, trackers: ['ws://w.example', 'wss://s.example:443/announce'] }).trackers).toEqual(['ws://w.example', 'wss://s.example:443/announce'])
  })
  it('accepts a plain 40-character info-hash', () => {
    expect(decodeLink(HASH.toUpperCase())).toEqual(plain)
  })
  it('rejects what is not a link, too short, truncated or damaged', () => {
    expect(() => decodeLink('m=abc')).toThrow(/Not a share link/)
    expect(() => decodeLink('short')).toThrow(/Not a share link/)
    expect(() => decodeLink('A'.repeat(26) + '/')).toThrow(/Not a share link/)
    const cut = (head, ...rest) => { const raw = new Uint8Array(21 + rest.length); raw[20] = head; raw.set(rest, 21); return b64uEncode(raw) }
    expect(() => decodeLink(cut(2))).toThrow(/truncated/) // time promised, absent
    expect(() => decodeLink(cut(8, 5, 65))).toThrow(/truncated/) // name of 5 bytes, 1 present
    expect(() => decodeLink(cut(0, 7, 0))).toThrow(/damaged/) // tracker with an unknown scheme
    expect(() => decodeLink(cut(0, 16, 0))).toThrow(/damaged/)
    expect(isLink(encodeLink({ hash: HASH }))).toBe(true)
    expect(isLink('#/movies')).toBe(false)
  })
  it('ignores a tracker bit beyond the list instead of crashing', () => {
    const raw = new Uint8Array(24); raw[20] = 4; raw.set([0x80, 0x80, 0x10], 21) // bit 18
    expect(decodeLink(b64uEncode(raw)).trackers).toEqual([])
  })
  it('old #m= links still decode', async () => {
    const old = await encodeShare({ hash: HASH, name: 'Sintel', file: 2, play: true, trackers: [KNOWN_TRACKERS[6]] })
    expect(await decodeShare(old)).toMatchObject({ hash: HASH, name: 'Sintel', file: 2, play: true, trackers: [KNOWN_TRACKERS[6]] })
  })
})

describe('an ebook\'s place in a link', () => {
  const hash = 'ab'.repeat(20)
  it('is the time field, and the link stays short', () => {
    for (const time of [1, 400, 250000, 64e6]) {
      const s = encodeLink({ hash, file: 2, play: true, time })
      expect(s.length).toBeLessThan(40)
      expect(decodeLink(s)).toMatchObject({ hash, file: 2, play: true, time, name: '', trackers: [] })
    }
  })
})
