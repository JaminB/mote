import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import {
  MARK_KEY, sha256, marked, markBytes, contentName, contentMagnet, contentShort, sourceOfMagnet,
  fromHex, toHex, parseMagnet, buildMagnet, encodeLink, decodeLink, encodeShare, CONTENT_SIZE_MAX
} from '../js/codec.js'

const vectors = JSON.parse(readFileSync(new URL('./mark-vectors.json', import.meta.url), 'utf8'))
const TORRENT = '08ada5a7a6183aae1e09d831df6748d566095a10'
const SUM = createHash('sha256').update('a made-up file').digest('hex')
const SONG = { kind: 'music', quality: 3, sum: SUM, artist: 'Nadia Quell', title: 'Low Tide', ext: 'FLAC', size: 31234567 }
const library = (...entries) => new Map(entries.map(e => [e.h, e]))

describe('sha256', () => {
  it('agrees with another implementation at every length around the block borders', () => {
    for (let n = 0; n < 200; n++) {
      const b = Uint8Array.from({ length: n }, (_, i) => (i * 7 + n) & 255)
      expect(toHex(sha256(b))).toBe(createHash('sha256').update(b).digest('hex'))
    }
  })
})

describe('the mark', () => {
  it('has the key the vectors were made with', () => expect(MARK_KEY).toBe(vectors.key))

  it.each(vectors.made)('$name: read and made', ({ make, bytes, says }) => {
    expect(marked(fromHex(bytes))).toEqual(says)
    expect(toHex(markBytes(make))).toBe(bytes)
  })

  it.each(vectors.refused)('refuses $name', ({ bytes }) => expect(marked(fromHex(bytes))).toBe(null))

  it('is lost with any one bit', () => {
    for (const { bytes } of vectors.made) {
      for (let bit = 0; bit < 160; bit++) {
        const b = fromHex(bytes)
        b[bit >> 3] ^= 1 << (bit & 7)
        expect(marked(b)).toBe(null)
      }
    }
  })

  it('takes 20 bytes and nothing else', () => {
    const good = fromHex(vectors.made[0].bytes)
    for (const x of [null, vectors.made[0].bytes, good.subarray(0, 19), Uint8Array.from([...good, 0])]) expect(marked(x)).toBe(null)
  })

  it('does not make what it would not read', () => {
    for (const bad of [{ kind: 'game' }, { kind: 'music', quality: 5 }, { kind: 'music', quality: -1 }, { kind: 'music', quality: 1.5 }, { kind: 'music', sum: 'ab' }]) {
      expect(() => markBytes(bad)).toThrow()
    }
    expect(marked(markBytes({ kind: 'film' }))).toEqual({ kind: 'film', several: false, sum: null, quality: 0 })
  })
})

describe('contentName', () => {
  it('is artist, title and ending, or artist and album', () => {
    expect(contentName(SONG)).toBe('Nadia Quell - Low Tide.flac')
    expect(contentName({ artist: 'Nadia Quell', title: 'Harbour Lights', ext: 'flac', several: true })).toBe('Nadia Quell - Harbour Lights')
    expect(contentName({ title: 'Low Tide', ext: '../x' })).toBe('Low Tide')
    expect(contentName({ artist: 'Nadia Quell' })).toBe('Nadia Quell')
    expect(contentName({ ext: 'mp3' })).toBe('')
    expect(contentName({})).toBe('')
  })
  it('drops control and direction characters', () => {
    expect(contentName({ artist: 'Na\u202edia\n Quell', title: 'Low\u0000Tide' })).toBe('Nadia Quell - Low Tide')
  })
  it('cuts at a word, to 120 bytes and 12 words, and keeps the ending', () => {
    const long = contentName({ artist: 'Nadia Quell', title: 'tide '.repeat(60), ext: 'flac' })
    expect(new TextEncoder().encode(long).length).toBeLessThanOrEqual(120)
    expect(long).toMatch(/ tide\.flac$/)
    expect(long.split(' ').filter(w => w !== '-')).toHaveLength(12)
    const bytes = contentName({ artist: 'ø'.repeat(30), title: '波'.repeat(40), ext: 'mp3' })
    expect(bytes).toBe('ø'.repeat(30) + '.mp3') // the dash does not stay behind
  })
  it('cuts inside a word only when one word is longer than the room, never inside a character', () => {
    expect(contentName({ title: '𝄞'.repeat(50), ext: 'mp3' })).toBe('𝄞'.repeat(29) + '.mp3')
  })
})

describe('contentMagnet', () => {
  it('writes xt, dn and xl and no other field', () => {
    const m = contentMagnet({ ...SONG, trackers: ['udp://x.example:1'], tr: ['udp://x.example:1'], source: 'someone', network: 'example' })
    expect(m).toMatch(/^magnet:\?xt=urn:btih:[0-9a-f]{40}&dn=Nadia%20Quell%20-%20Low%20Tide\.flac&xl=31234567$/)
    expect([...new URLSearchParams(m.slice(8)).keys()]).toEqual(['xt', 'dn', 'xl'])
    expect(m).not.toMatch(/mote|example|someone/i)
    expect(marked(fromHex(parseMagnet(m).hash))).toEqual({ kind: 'music', several: false, sum: SUM.slice(0, 30), quality: 3 })
  })
  it('leaves out a size that is none or larger than its kind', () => {
    for (const size of [null, 0, -1, 1.5, CONTENT_SIZE_MAX.music + 1]) expect(contentMagnet({ ...SONG, size })).not.toContain('&xl=')
    expect(contentMagnet({ ...SONG, size: CONTENT_SIZE_MAX.music })).toContain('&xl=2147483648')
  })
  it('without words makes nothing', () => {
    expect(contentMagnet({ kind: 'music', sum: SUM })).toBe('')
    expect(contentShort({ kind: 'music', sum: SUM })).toBe('')
  })
  it('without a sum stands on the words and the size', () => {
    const a = contentMagnet({ ...SONG, sum: null })
    expect(marked(fromHex(parseMagnet(a).hash)).sum).toBe(null)
    expect(contentMagnet({ ...SONG, sum: null })).toBe(a)
    expect(contentMagnet({ ...SONG, sum: null, size: 5 })).not.toContain(parseMagnet(a).hash)
  })
})

describe('the short link of content', () => {
  it('is the hash, the head and the name, like any link', () => {
    const short = contentShort(SONG)
    const d = decodeLink(short)
    expect(d).toEqual({ hash: parseMagnet(contentMagnet(SONG)).hash, name: 'Nadia Quell - Low Tide.flac', trackers: [], file: null, play: false, time: 0 })
    expect(short).toBe(encodeLink({ hash: d.hash, name: d.name }))
    expect(short.length).toBeLessThan(80)
    expect(sourceOfMagnet(d).content).toMatchObject({ kind: 'music', as: 'card', size: null })
  })
})

describe('sourceOfMagnet', () => {
  const magnet = contentMagnet(SONG)
  const hash = parseMagnet(magnet).hash

  it('is nothing for what is no magnet', () => {
    for (const x of ['', 'https://example.org/', TORRENT, null, undefined, {}]) expect(sourceOfMagnet(x)).toBe(null)
  })

  it('leaves a torrent a torrent', () => {
    const t = `magnet:?xt=urn:btih:${TORRENT}&dn=Nadia%20Quell&xl=5`
    expect(sourceOfMagnet(t)).toEqual({ torrent: parseMagnet(t), content: null })
  })

  it('reads a content link, however the hash is written', () => {
    const want = { kind: 'music', several: false, sum: SUM.slice(0, 30), quality: 3, name: 'Nadia Quell - Low Tide.flac', size: 31234567, as: 'card' }
    expect(sourceOfMagnet('  ' + magnet + '\n')).toEqual({ torrent: parseMagnet(magnet), content: want })
    const bits = [...fromHex(hash)].map(b => b.toString(2).padStart(8, '0')).join('')
    const b32 = bits.match(/.{5}/g).map(q => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'[parseInt(q, 2)]).join('')
    expect(sourceOfMagnet(magnet.replace(hash, b32)).content).toEqual(want)
  })

  it('keeps a torrent that fits the mark reachable', () => {
    const s = sourceOfMagnet(magnet)
    expect(s.torrent).toEqual(parseMagnet(magnet)) // always there to be opened
    expect(sourceOfMagnet(magnet, null, { indexed: true }).content).toBe(null)
    expect(sourceOfMagnet(magnet, library({ h: hash, ot: 1 })).content).toBe(null)
    expect(sourceOfMagnet(magnet, library({ h: hash })).content).not.toBe(null)
    expect(sourceOfMagnet(magnet, library({ h: hash, ot: true })).content).not.toBe(null)
    expect(sourceOfMagnet(magnet, library({ h: TORRENT, ot: 1 })).content).not.toBe(null)
  })

  it('offers both where a site added trackers or sources', () => {
    for (const more of ['&tr=udp%3A%2F%2Fa.example%3A1', '&ws=https%3A%2F%2Fa.example%2F', '&x.pe=192.0.2.1:6881']) {
      expect(sourceOfMagnet(magnet + more).content.as).toBe('both')
    }
  })

  it('has only the torrent to offer when the words are lost or unfit', () => {
    const bare = 'magnet:?xt=urn:btih:' + hash
    for (const m of [bare, bare + '&dn=', bare + '&dn=%01%02', bare + '&dn=' + 'a'.repeat(121), bare + '&dn=' + 'a%20'.repeat(13), bare + '&tr=udp%3A%2F%2Fa%3A1']) {
      expect(sourceOfMagnet(m).content).toMatchObject({ name: '', as: 'untitled' })
    }
  })

  it('cleans the words and drops a size it cannot use', () => {
    const c = sourceOfMagnet('magnet:?xt=urn:btih:' + hash + '&dn=Nadia%E2%80%AE%0AQuell&xl=1e9').content
    expect(c).toMatchObject({ name: 'Nadia Quell', size: null, as: 'card' })
    for (const xl of ['0', '-5', '05', '99999999999', '']) expect(sourceOfMagnet(magnet.replace('31234567', xl)).content.size).toBe(null)
  })

  it('takes what parseMagnet or decodeLink gave', () => {
    expect(sourceOfMagnet(parseMagnet(magnet)).content).toMatchObject({ name: 'Nadia Quell - Low Tide.flac', size: null, as: 'card' })
    expect(sourceOfMagnet(decodeLink(TORRENT))).toEqual({ torrent: decodeLink(TORRENT), content: null })
  })
})

// Made with js/codec.js as it was before content links.
describe('a torrent link is unchanged byte for byte', () => {
  const was = [
    [{}, 'CK2lp6YYOq4eCdgx32dI1WYJWhA', '', 'AAitpaemGDquHgnYMd9nSNVmCVoQ'],
    [{ name: 'Sintel' }, 'CK2lp6YYOq4eCdgx32dI1WYJWhAIBlNpbnRlbA', '&dn=Sintel', 'BAitpaemGDquHgnYMd9nSNVmCVoQBlNpbnRlbA'],
    [{ name: 'Sintel', file: 2, play: true, time: 90 }, 'CK2lp6YYOq4eCdgx32dI1WYJWhA7WgZTaW50ZWw', '&dn=Sintel', 'FwitpaemGDquHgnYMd9nSNVmCVoQAloGU2ludGVs'],
    [{ trackers: ['udp://tracker.opentrackr.org:1337/announce'] }, 'CK2lp6YYOq4eCdgx32dI1WYJWhAEIA', '&tr=udp%3A%2F%2Ftracker.opentrackr.org%3A1337%2Fannounce', 'CAitpaemGDquHgnYMd9nSNVmCVoQAQU'],
    [{ trackers: ['https://tracker.example.org/announce'], name: 'x' }, 'CK2lp6YYOq4eCdgx32dI1WYJWhAIAXgKE3RyYWNrZXIuZXhhbXBsZS5vcmc', '&dn=x&tr=https%3A%2F%2Ftracker.example.org%2Fannounce', 'DAitpaemGDquHgnYMd9nSNVmCVoQAXgB_yRodHRwczovL3RyYWNrZXIuZXhhbXBsZS5vcmcvYW5ub3VuY2U']
  ]
  it.each(was)('%o', async (opts, short, magnet, old) => {
    const t = { hash: TORRENT, ...opts }
    expect(encodeLink(t)).toBe(short)
    expect(buildMagnet(t)).toBe('magnet:?xt=urn:btih:' + TORRENT + magnet)
    expect(await encodeShare(t)).toBe(old)
    expect(sourceOfMagnet(decodeLink(short)).content).toBe(null)
  })
})
