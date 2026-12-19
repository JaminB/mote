import { describe, it, expect } from 'vitest'
import { createHash } from 'node:crypto'
import { torrentInfo, sha1hex, TorrentError, TORRENT_LIMITS } from '../js/source-torrent.js'
import { bencode } from './pluginkit.js'

const te = new TextEncoder()

const sha1 = async b => createHash('sha1').update(b).digest('hex')
const join = (...a) => { const out = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let o = 0; for (const x of a) { out.set(x, o); o += x.length } return out }

describe('source-torrent: the info-hash of a .torrent file', () => {
  const info = { name: 'debian.iso', length: 794820608, 'piece length': 262144, pieces: new Uint8Array(20) }
  it('hashes exactly the info dictionary\'s bytes and drops trackers and web seeds', async () => {
    const file = bencode({ announce: 'udp://tracker.example:80', 'url-list': ['https://seed.example/x'], comment: 'hi', info })
    const t = await torrentInfo(file, sha1)
    expect(t.infoHash).toBe(await sha1(bencode(info)))
    expect(t).toEqual({ infoHash: t.infoHash, name: 'debian.iso', size: 794820608, files: [{ path: 'debian.iso', size: 794820608 }] })
    expect(JSON.stringify(t)).not.toMatch(/tracker|seed|comment/)
  })
  it('reads a multi-file torrent, cleaning names', async () => {
    const multi = { name: 'set', 'piece length': 1, pieces: new Uint8Array(20), files: [{ length: 5, path: ['a', 'b.mkv'] }, { length: 7, path: ['c\u0000.txt'] }, 'junk', { length: -1, path: [] }] }
    const t = await torrentInfo(bencode({ info: multi }), sha1)
    expect(t.size).toBe(12)
    expect(t.files).toEqual([{ path: 'set/a/b.mkv', size: 5 }, { path: 'set/c .txt', size: 7 }])
  })
  it('caps the file list', async () => {
    const files = Array.from({ length: TORRENT_LIMITS.files + 5 }, (_, i) => ({ length: 1, path: ['f' + i] }))
    const t = await torrentInfo(bencode({ info: { name: 'x', pieces: new Uint8Array(20), files } }), sha1)
    expect(t.files).toHaveLength(TORRENT_LIMITS.files)
    expect(t.size).toBe(TORRENT_LIMITS.files + 5)
  })
  it('works with Web Crypto', async () => {
    expect(await sha1hex(te.encode('abc'))).toBe('a9993e364706816aba3e25717850c26c9cd0d89d')
    const t = await torrentInfo(bencode({ info: { name: 'n', pieces: new Uint8Array(20) } }), sha1hex)
    expect(t).toMatchObject({ name: 'n', size: 0, files: [] })
  })
  it('refuses what is not a v1 torrent, with a reason', async () => {
    const why = async b => { try { await torrentInfo(b, sha1); return null } catch (e) { expect(e).toBeInstanceOf(TorrentError); return e.message } }
    expect(await why(new Uint8Array())).toMatch('empty')
    expect(await why('d4:infoe')).toMatch('empty')
    expect(await why(new Uint8Array(TORRENT_LIMITS.bytes + 1))).toMatch('larger than')
    expect(await why(te.encode('<html>'))).toMatch('not a .torrent')
    expect(await why(bencode(['a']))).toMatch('not a .torrent')
    expect(await why(join(bencode({ a: 1 }), te.encode('x')))).toMatch('not a .torrent')
    expect(await why(bencode({ a: 1 }))).toMatch('no info dictionary')
    expect(await why(bencode({ info: 'x' }))).toMatch('no info dictionary')
    expect(await why(bencode({ info: { name: 'v2', 'meta version': 2 } }))).toMatch('v2-only')
    expect(await why(te.encode('d4:infod'))).toMatch('cut off')
    expect(await why(te.encode('d4:info99:x'))).toMatch('cut off')
    expect(await why(te.encode('di1ei2ee'))).toMatch('key that is not text')
    expect(await why(te.encode('d1:ai01ee'))).toMatch('bad number')
    expect(await why(te.encode('d1:ai1'))).toMatch('bad number')
    expect(await why(te.encode('d1:ai' + '1'.repeat(30) + 'ee'))).toMatch('bad number')
    expect(await why(te.encode('d1:a1234567890123:xe'))).toMatch('bad string')
    expect(await why(te.encode('d1:a' + 'l'.repeat(40) + 'e'.repeat(40) + 'e'))).toMatch('nested too deeply')
    expect(await why(te.encode('d1:al' + 'i0e'.repeat(TORRENT_LIMITS.items + 1) + 'ee'))).toMatch('too many entries')
  })
})

// Security review #10: with two `info` keys the hash came from the first and the name, size and files
// from the last. Only canonical bencoding is read now.
describe('source-torrent: only canonical files', () => {
  const te = new TextEncoder()
  const P = 'x'.repeat(20)
  it('refuses duplicate keys, unsorted keys and lengths with leading zeros', async () => {
    const dup = te.encode('d4:infod6:lengthi1e4:name1:a6:pieces20:' + P + 'e4:infod6:lengthi999e4:name5:other6:pieces20:' + 'y'.repeat(20) + 'ee')
    await expect(torrentInfo(dup, sha1)).rejects.toThrow('not in canonical order')
    const unsorted = te.encode('d4:infod4:name1:a6:lengthi1e6:pieces20:' + P + 'ee')
    await expect(torrentInfo(unsorted, sha1)).rejects.toThrow('not in canonical order')
    const zeros = te.encode('d4:infod6:lengthi1e4:name01:a6:pieces20:' + P + 'ee')
    await expect(torrentInfo(zeros, sha1)).rejects.toThrow('bad string')
    const ok = te.encode('d4:infod6:lengthi1e4:name1:a6:pieces20:' + P + 'ee')
    expect((await torrentInfo(ok, sha1)).name).toBe('a')
  })
})

// CodeRabbit on 572b795
describe('source-torrent: byte-exact keys and lengths', () => {
  const te = new TextEncoder()
  const P = 'x'.repeat(20)
  it('a length is decimal digits only (1e1 is not 10)', async () => {
    await expect(torrentInfo(te.encode('d4:infod6:lengthi1e4:name1e1:abcdefghij6:pieces20:' + P + 'ee'), sha1)).rejects.toThrow('bad string')
    expect((await torrentInfo(te.encode('d4:infod6:lengthi1e4:name10:abcdefghij6:pieces20:' + P + 'ee'), sha1)).name).toBe('abcdefghij')
  })
  it('"info" is found by its exact bytes: a BOM-prefixed key is another key, and the hash and the name come from one dictionary', async () => {
    const first = 'd6:lengthi1e4:name1:a6:pieces20:' + P + 'e'
    const bom = '\uFEFFinfo' // 7 bytes in UTF-8, sorts after "info"
    const b = te.encode('d4:info' + first + '7:' + bom + 'd6:lengthi999e4:name5:other6:pieces20:' + 'y'.repeat(20) + 'ee')
    const t = await torrentInfo(b, sha1)
    expect(t.infoHash).toBe(await sha1(te.encode(first)))
    expect(t).toMatchObject({ name: 'a', size: 1 })
  })
})
