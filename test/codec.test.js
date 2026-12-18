import { describe, it, expect, vi } from 'vitest'
import {
  b64uEncode, b64uDecode, deflate, inflate, toHex, fromHex, parseMagnet, buildMagnet,
  encodeShare, decodeShare, makeShareUrl, KNOWN_TRACKERS, DEFAULT_WS_TRACKERS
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
  it('omits name and trackers when absent', () => expect(buildMagnet({ hash: HASH })).toBe(`magnet:?xt=urn:btih:${HASH}`))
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
    expect(u.startsWith('https://example.com/mote/#m=')).toBe(true)
    vi.unstubAllGlobals()
  })
  it('KNOWN_TRACKERS is append-only: indices are part of the link format', () => {
    expect(KNOWN_TRACKERS[0]).toBe('wss://tracker.webtorrent.dev')
    expect(KNOWN_TRACKERS).toHaveLength(16)
    expect(DEFAULT_WS_TRACKERS.every(t => t.startsWith('wss://'))).toBe(true)
  })
})
