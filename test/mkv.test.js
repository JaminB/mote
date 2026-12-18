import { describe, it, expect } from 'vitest'
import { readHeader, readUint, readFloat, children, parseCues, indexMkv, clusterRange, largestRange, MAX_SLICE } from '../js/mkv.js'

// --- a tiny EBML writer, so fixtures are built here instead of committing sample media ---
const cat = parts => Uint8Array.from(parts.flatMap(p => [...p]))
const idBytes = id => { const o = []; for (let v = id; v > 0; v = Math.floor(v / 256)) o.unshift(v % 256); return o }
const sizeBytes = (n, len = 4) => { const o = []; for (let i = 0; i < len; i++) { o.unshift(n % 256); n = Math.floor(n / 256) } o[0] |= 0x80 >> (len - 1); return o }
const el = (id, body, sizeLen) => cat([idBytes(id), sizeBytes(body.length, sizeLen), body])
const uint = (n, len = 4) => { const o = []; for (let i = 0; i < len; i++) { o.unshift(n % 256); n = Math.floor(n / 256) } return o }
const f64 = x => [...new Uint8Array(new Float64Array([x]).buffer)].reverse()
const EBML = 0x1a45dfa3; const SEG = 0x18538067; const SEEKHEAD = 0x114d9b74; const INFO = 0x1549a966; const CLUSTER = 0x1f43b675; const CUES = 0x1c53bb6b; const TAGS = 0x1254c367

const cuePoint = (t, pos) => el(0xbb, cat([el(0xb3, uint(t)), el(0xb7, cat([el(0xf7, [1]), el(0xf1, uint(pos))]))]))
const seek = (id, pos) => el(0x4dbb, cat([el(0x53ab, idBytes(id)), el(0x53ac, uint(pos))]))

/** A file: EBML, Segment{ SeekHead?, Info, [Cues if front], clusters (100 bytes each, 5 s apart), [Cues if end], Tags }. */
function build ({ clusters = 6, cuesAt = 'end', seekHead = true, scale = 1e6, duration = 30000, unknownSegment = false, t0 = 0 } = {}) {
  const ebml = el(EBML, [1, 2, 3])
  const info = el(INFO, cat([el(0x2ad7b1, uint(scale)), el(0x4489, f64(duration))]))
  const cl = Array.from({ length: clusters }, (_, i) => el(CLUSTER, new Uint8Array(92).fill(i + 1))) // 4 + 4 + 92 = 100 bytes
  // sizes do not depend on the values written (fixed-width integers), so measure with placeholders
  const sh = seekHead ? el(SEEKHEAD, seek(CUES, 0)).length : 0
  const cuesLen = el(CUES, cat(cl.map((_, i) => cuePoint(0, i)))).length
  const firstCluster = sh + info.length + (cuesAt === 'front' ? cuesLen : 0) // relative to segment data start
  const cues = el(CUES, cat(cl.map((_, i) => cuePoint(t0 + i * 5000, firstCluster + i * 100))))
  const cuesPos = cuesAt === 'front' ? sh + info.length : firstCluster + clusters * 100
  const head = seekHead ? el(SEEKHEAD, seek(CUES, cuesPos)) : new Uint8Array(0)
  const body = cat([head, info, cuesAt === 'front' ? cues : [], ...cl, cuesAt === 'end' ? cues : [], el(TAGS, [9, 9])])
  const segHdr = unknownSegment ? [...idBytes(SEG), 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff] : [...idBytes(SEG), ...sizeBytes(body.length, 8)]
  const bytes = cat([ebml, segHdr, body])
  const segStart = ebml.length + segHdr.length
  return { bytes, segStart, firstCluster: segStart + firstCluster, cuesOff: segStart + cuesPos }
}
const reader = bytes => { const calls = []; const read = async (s, n) => { calls.push([s, n]); return bytes.subarray(s, Math.min(bytes.length, s + n)) }; read.calls = calls; return read }

describe('readHeader', () => {
  it('reads 1-4 byte ids and 1-8 byte sizes', () => {
    expect(readHeader(Uint8Array.from([0xbb, 0x85, 0]))).toEqual({ id: 0xbb, size: 5, len: 2 })
    expect(readHeader(cat([idBytes(CLUSTER), sizeBytes(300, 2), [0]]))).toEqual({ id: CLUSTER, size: 300, len: 6 })
    expect(readHeader(cat([idBytes(SEG), sizeBytes(70000, 8)]))).toEqual({ id: SEG, size: 70000, len: 12 })
  })
  it('reports an unknown size as -1', () => {
    expect(readHeader(Uint8Array.from([0xbb, 0xff, 0])).size).toBe(-1)
    expect(readHeader(cat([idBytes(SEG), [0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]])).size).toBe(-1)
  })
  it('returns null for garbage or truncated input', () => {
    expect(readHeader(new Uint8Array(0))).toBeNull()
    expect(readHeader(Uint8Array.from([0x00, 0x81]))).toBeNull() // id cannot start with 0
    expect(readHeader(Uint8Array.from([0x08, 0x81, 0, 0, 0, 0]))).toBeNull() // id longer than 4 bytes
    expect(readHeader(Uint8Array.from([0xbb]))).toBeNull() // no size byte
    expect(readHeader(Uint8Array.from([0xbb, 0x00, 0]))).toBeNull() // size longer than 8 bytes
    expect(readHeader(Uint8Array.from([0xbb, 0x40]))).toBeNull() // 2-byte size cut short
  })
})

describe('numbers and children', () => {
  it('reads big-endian integers and floats', () => {
    expect(readUint(Uint8Array.from([1, 0, 0]))).toBe(65536)
    expect(readFloat(Uint8Array.from(f64(1234.5)))).toBe(1234.5)
    expect(readFloat(new Uint8Array(new Float32Array([2.5]).buffer).reverse())).toBe(2.5)
    expect(readFloat(new Uint8Array(3))).toBeNaN()
  })
  it('lists children and stops at a malformed one', () => {
    const body = cat([el(0xb3, [7]), el(0xf1, [1, 2]), [0xb3, 0x89, 1]]) // last child claims 9 bytes, has 1
    expect(children(body).map(c => [c.id, [...c.data]])).toEqual([[0xb3, [7]], [0xf1, [1, 2]]])
  })
})

describe('parseCues', () => {
  it('converts times with the timestamp scale and positions to absolute offsets', () => {
    const body = cat([cuePoint(0, 500), cuePoint(5000, 900)])
    expect(parseCues(body, 100, 1e6)).toEqual([{ t: 0, pos: 600 }, { t: 5, pos: 1000 }])
    expect(parseCues(body, 0, 5e5)[1].t).toBe(2.5)
  })
  it('keeps one entry per cluster, skips incomplete points and foreign elements', () => {
    const body = cat([cuePoint(7000, 900), cuePoint(5000, 900), el(0xbb, el(0xb3, uint(1))), el(0xec, [0]), cuePoint(0, 500)])
    expect(parseCues(body, 0, 1e6)).toEqual([{ t: 0, pos: 500 }, { t: 5, pos: 900 }])
  })
})

describe('indexMkv', () => {
  it('indexes a file whose Cues are at the end (the mkvmerge default)', async () => {
    const f = build()
    const ix = await indexMkv(reader(f.bytes), f.bytes.length)
    expect(ix.head).toBe(f.firstCluster)
    expect(ix.dataEnd).toBe(f.cuesOff)
    expect(ix.duration).toBe(30)
    expect(ix.cues).toHaveLength(6)
    expect(ix.cues[2]).toEqual({ t: 10, pos: f.firstCluster + 200 })
  })
  it('indexes a file whose Cues are before the clusters, even without a SeekHead', async () => {
    for (const seekHead of [true, false]) {
      const f = build({ cuesAt: 'front', seekHead })
      const ix = await indexMkv(reader(f.bytes), f.bytes.length)
      expect(ix.head).toBe(f.firstCluster)
      expect(ix.dataEnd).toBe(f.bytes.length)
      expect(ix.cues[5]).toEqual({ t: 25, pos: f.firstCluster + 500 })
    }
  })
  it('reads only small ranges: never the clusters themselves', async () => {
    const f = build({ clusters: 40 })
    const read = reader(f.bytes)
    await indexMkv(read, f.bytes.length)
    const inClusters = read.calls.filter(([s, n]) => s >= f.firstCluster && s < f.cuesOff && n > 12)
    expect(inClusters).toEqual([])
  })
  it('accepts a Segment of unknown size (live-muxed files)', async () => {
    const f = build({ unknownSegment: true })
    expect((await indexMkv(reader(f.bytes), f.bytes.length)).cues).toHaveLength(6)
  })
  it('has no duration when Info does not give a sane one', async () => {
    const f = build({ duration: 0 })
    expect((await indexMkv(reader(f.bytes), f.bytes.length)).duration).toBeNull()
  })
  it.each([
    ['not Matroska', async () => new TextEncoder().encode('ID3 this is an mp3 '.repeat(8))],
    ['EBML header but no Segment', async () => cat([el(EBML, [1]), el(TAGS, new Uint8Array(40))])],
    ['no Cues anywhere', async () => { const f = build({ seekHead: false }); return f.bytes.subarray(0, f.cuesOff) }],
    ['only one cluster indexed', async () => build({ clusters: 1 }).bytes],
    ['truncated before the first cluster', async () => { const f = build(); return f.bytes.subarray(0, f.firstCluster - 4) }]
  ])('returns null: %s', async (_, make) => {
    const bytes = await make()
    expect(await indexMkv(reader(bytes), bytes.length)).toBeNull()
  })
  it('returns null when the SeekHead points past the end of the file (Cues not downloaded/present)', async () => {
    const f = build()
    const cut = f.bytes.subarray(0, f.cuesOff)
    expect(await indexMkv(reader(cut), cut.length)).toBeNull()
  })
  it('returns null when the Cues body arrives short (a timed-out read), rather than indexing part of the file', async () => {
    const f = build()
    const whole = reader(f.bytes)
    const read = async (s, n) => { const b = await whole(s, n); return s > f.cuesOff ? b.subarray(0, b.length - 30) : b }
    expect(await indexMkv(read, f.bytes.length)).toBeNull()
  })
  it('returns null when a header element arrives short', async () => {
    const f = build()
    const whole = reader(f.bytes)
    const read = async (s, n) => { const b = await whole(s, n); return n > 12 && s < f.firstCluster && s > 0 ? b.subarray(0, b.length - 1) : b }
    expect(await indexMkv(read, f.bytes.length)).toBeNull()
  })
  it('reports the first timestamp, which players subtract', async () => {
    const zero = build(); const late = build({ t0: 7000 })
    expect((await indexMkv(reader(zero.bytes), zero.bytes.length)).start).toBe(0)
    expect((await indexMkv(reader(late.bytes), late.bytes.length)).start).toBe(7)
  })
  it('returns null when what the SeekHead points at is not Cues', async () => {
    const f = build()
    const bytes = f.bytes.slice(); bytes[f.cuesOff] = 0x12; bytes[f.cuesOff + 1] = 0x54; bytes[f.cuesOff + 2] = 0xc3; bytes[f.cuesOff + 3] = 0x67
    expect(await indexMkv(reader(bytes), bytes.length)).toBeNull()
  })
})

describe('clusterRange', () => {
  const ix = { head: 1000, dataEnd: 9000, cues: [0, 5, 10, 15, 20, 25].map((t, i) => ({ t, pos: 1000 + i * 1000 })) }
  it('starts at the first cluster for the opening seconds', () => {
    expect(clusterRange(ix, 0, 10)).toEqual({ start: 1000, end: 4000 }) // through the cue at 15 s (>= 10 + 1)
  })
  it('starts at the last cue comfortably before t0 and ends at the first cue past t1', () => {
    expect(clusterRange(ix, 10, 20)).toEqual({ start: 2000, end: 6000 }) // cue at 5 s (<= 9.5), cue at 25 s
    expect(clusterRange(ix, 12, 14)).toEqual({ start: 3000, end: 4000 })
  })
  it('runs to the end of the clusters when no cue lies past t1', () => {
    expect(clusterRange(ix, 20, 30)).toEqual({ start: 4000, end: 9000 })
    expect(clusterRange(ix, 500, 510)).toEqual({ start: 6000, end: 9000 })
  })
  it('honours custom lead and tail', () => {
    expect(clusterRange(ix, 10, 20, 0, 0)).toEqual({ start: 3000, end: 5000 })
  })
})

describe('largestRange', () => {
  it('finds the biggest slice any chunk needs', () => {
    const even = { head: 1000, dataEnd: 7000, duration: 30, start: 0, cues: [0, 5, 10, 15, 20, 25].map((t, i) => ({ t, pos: 1000 + i * 1000 })) }
    expect(largestRange(even, 10)).toBe(4000) // 10-20 s: from the cue at 5 s to the cue at 25 s
  })
  it('exposes an index too sparse to slice', () => {
    const sparse = { head: 0, dataEnd: 2 * MAX_SLICE, duration: 7200, start: 0, cues: [{ t: 0, pos: 0 }, { t: 3600, pos: MAX_SLICE + 5 }] }
    expect(largestRange(sparse, 10)).toBeGreaterThan(MAX_SLICE)
  })
  it('measures from the first timestamp, and without a duration uses the last cue', () => {
    const late = { head: 100, dataEnd: 700, duration: null, start: 50, cues: [50, 60, 70].map((t, i) => ({ t, pos: 100 + i * 200 })) }
    expect(largestRange(late, 10)).toBe(600)
    expect(largestRange({ ...late, start: undefined }, 10)).toBe(600)
  })
})
