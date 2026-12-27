import { describe, it, expect } from 'vitest'
import { readHeader, readUint, readFloat, children, parseCues, indexMkv, clusterRange, largestRange, MAX_SLICE, mkvPeek, pickCover, PEEK_LIMITS, mkvSlicer, audioCodecs, MAX_TRACKS } from '../js/mkv.js'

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
  it('keeps the time scale, for the clusters\' own times', async () => {
    const f = build({ scale: 5e5 })
    expect((await indexMkv(reader(f.bytes), f.bytes.length)).scale).toBe(5e5)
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

describe('mkvSlicer', () => {
  const ix = { head: 1000, dataEnd: 9000, start: 7, duration: 30, cues: [0, 5, 10, 15, 20, 25].map((t, i) => ({ t, pos: 1000 + i * 1000 })) }
  it('serves the header and the clusters around a stretch, like clusterRange', async () => {
    const calls = []
    const s = mkvSlicer(ix, async (a, n) => { calls.push([a, n]); return new Uint8Array(n) })
    expect(s).toMatchObject({ head: 1000, start: 7, duration: 30, until: 18 }) // the last cue is at 25 s
    expect((await s.header()).length).toBe(1000)
    expect((await s.body(10, 20)).length).toBe(4000)
    expect(calls).toEqual([[0, 1000], [2000, 4000], [6000, 64]]) // and a peek at the cluster after the stretch
    expect(mkvSlicer({ ...ix, start: undefined }, () => {}).start).toBe(0)
  })
  it('refuses a stretch whose clusters are too far apart to fetch', async () => {
    const coarse = { head: 10, dataEnd: MAX_SLICE + 100, cues: [{ t: 0, pos: 10 }] }
    const read = async () => { throw new Error('must not read') }
    await expect(mkvSlicer(coarse, read).body(0, 10)).rejects.toThrow(/too coarse/)
  })

  // A cue gives a keyframe's time; its cluster may begin seconds earlier, with sound still wanted.
  const cluster = (ms, crc = false) => { const b = new Uint8Array(1000); b.set(cat([idBytes(CLUSTER), sizeBytes(992), crc ? el(0xbf, [1, 2, 3, 4]) : [], el(0xe7, uint(ms))])); return b }
  function film (times, over = {}) {
    const bytes = new Uint8Array(1000 + times.length * 1000)
    times.forEach((ms, i) => bytes.set(cluster(ms, i % 2 === 1), 1000 + i * 1000))
    const read = reader(bytes)
    return { read, bytes, s: mkvSlicer({ ...ix, dataEnd: bytes.length, ...over }, read) }
  }
  it('reads on when the cluster at the end begins before the wanted seconds are over', async () => {
    const { s, read, bytes } = film([0, 5000, 10000, 13500, 19000, 24000])
    const body = await s.body(4, 13.8) // the cue at 15 s ends it, but that cluster begins at 13.5 s
    expect(read.calls).toEqual([[1000, 3000], [4000, 64], [4000, 1000], [5000, 64]])
    expect([...body]).toEqual([...bytes.subarray(1000, 5000)])
  })
  it('reads on past several such clusters, to the end of the file if it must', async () => {
    const { s, read } = film([0, 5000, 10000, 11000, 12000, 12100])
    expect((await s.body(4, 13.8)).length).toBe(6000)
    expect(read.calls).toEqual([[1000, 3000], [4000, 64], [4000, 1000], [5000, 64], [5000, 1000], [6000, 64], [6000, 1000]])
  })
  it('follows the read by its bytes, also when the slice goes on, and passes the signal on', async () => {
    const { bytes } = film([0, 5000, 10000, 13500, 19000, 24000])
    const seen = []; const signals = []; const signal = new AbortController().signal
    const s = mkvSlicer({ ...ix, dataEnd: bytes.length }, async (a, n, o) => { signals.push(o.signal); o.onBytes?.(n / 2); o.onBytes?.(n); return bytes.slice(a, a + n) })
    await s.body(4, 13.8, { signal, onBytes: (got, total) => seen.push([got, total]) })
    expect(seen).toEqual([[1500, 3000], [3000, 3000], [3500, 4000], [4000, 4000]])
    await s.header({ signal })
    expect(signals).toEqual(Array(5).fill(signal))
  })
  it('a shorter tail ends the slice at an earlier cue, and still reads on when that begins too early', async () => {
    const good = film([0, 5000, 10000, 14500, 20000, 25000])
    expect((await good.s.body(4, 14.2)).length).toBe(4000)
    expect((await good.s.body(4, 14.2, { tail: 0.25 })).length).toBe(3000)
    expect((await film([0, 5000, 10000, 14300, 20000, 25000]).s.body(4, 14.2, { tail: 0.25 })).length).toBe(4000)
  })
  it('reach says up to where a slice reads, as clusterRange does, also with cues out of order', () => {
    const odd = { ...ix, cues: [0, 5, 12, 10, 11, 25].map((t, i) => ({ t, pos: 1000 + i * 1000 })) }
    for (const x of [ix, odd]) {
      const s = mkvSlicer(x, () => {})
      for (let t = 0; t < 30; t += 0.5) for (const tail of [undefined, 0.25]) expect(s.reach(t, tail), `${t}`).toBe(clusterRange(x, 0, t, 0.5, tail).end)
    }
  })
  it('stops where the cluster begins late enough, by the file\'s own time scale', async () => {
    const { s, read } = film([0, 5000, 10000, 15000, 20000, 25000])
    expect((await s.body(4, 13.8)).length).toBe(3000)
    expect(read.calls).toEqual([[1000, 3000], [4000, 64]])
    // half-millisecond ticks: 15000 is 7.5 s
    expect((await film([0, 5000, 10000, 15000, 20000, 29000], { scale: 5e5 }).s.body(4, 13.8)).length).toBe(5000)
  })
  it('a look ahead that does not come in time, or fails, leaves the slice as it was; an abort ends it', async () => {
    const { bytes } = film([0, 5000, 10000, 13500, 19000, 24000]); const asked = []
    const at = name => mkvSlicer(ix, async (a, n, o) => { if (n === 64) { asked.push(o); throw Object.assign(new Error('no'), { name }) } return bytes.slice(a, a + n) }).body(4, 13.8)
    expect((await at('Error')).length).toBe(3000)
    expect(asked[0].ms).toBeLessThanOrEqual(1000)
    await expect(at('AbortError')).rejects.toThrow('no')
  })
  it('takes the slice as it is when the next cluster cannot be read, or reading on would be too much', async () => {
    const { bytes } = film([0, 5000, 10000, 13500, 19000, 24000])
    bytes.fill(0, 4000, 4064)
    expect((await mkvSlicer({ ...ix, dataEnd: 7000 }, reader(bytes)).body(4, 13.8)).length).toBe(3000)
    const untimed = new Uint8Array(64); untimed.set(cat([idBytes(CLUSTER), sizeBytes(992), el(0xa3, [1])]))
    bytes.set(untimed, 4000)
    expect((await mkvSlicer({ ...ix, dataEnd: 7000 }, reader(bytes)).body(4, 13.8)).length).toBe(3000)
    const far = { head: 10, dataEnd: MAX_SLICE + 5000, cues: [{ t: 0, pos: 10 }, { t: 15, pos: 2010 }, { t: 20, pos: MAX_SLICE + 2000 }] }
    const read = async (a, n) => { if (n > 5000) throw new Error('must not read'); return n === 64 ? cluster(13500).subarray(0, 64) : new Uint8Array(n) }
    expect((await mkvSlicer(far, read).body(0, 13.8)).length).toBe(2000)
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

describe('audioCodecs', () => {
  const TRACKS = 0x1654ae6b
  const track = (type, codec) => el(0xae, cat([el(0xd7, [1]), type ? el(0x83, [type]) : [], codec ? el(0x86, new TextEncoder().encode(codec)) : []]))
  const mk = (...level1) => { const body = cat([...level1, el(CLUSTER, new Uint8Array(200))]); return cat([el(EBML, [1, 2, 3]), idBytes(SEG), sizeBytes(body.length, 8), body]) }
  const info = el(INFO, new Uint8Array(30))
  const ask = b => audioCodecs(reader(b), b.length)
  it('names every audio track\'s codec, in order', async () => {
    const b = mk(info, el(TRACKS, cat([track(1, 'V_AV1'), track(2, 'A_EAC3'), track(17, 'S_TEXT/UTF8'), track(2, 'A_AAC\0')])))
    const read = reader(b)
    expect(await audioCodecs(read, b.length)).toEqual(['A_EAC3', 'A_AAC'])
    expect(read.calls.filter(([, n]) => n > 64)).toHaveLength(1) // the tracks: nothing else is read
  })
  it('is empty for a film without sound, and keeps a track that does not name its codec', async () => {
    expect(await ask(mk(el(TRACKS, track(1, 'V_VP9'))))).toEqual([])
    expect(await ask(mk(el(TRACKS, cat([track(2, 'A_AC3'), track(2)]))))).toEqual(['A_AC3', ''])
  })
  it('is null rather than half an answer', async () => {
    const good = track(2, 'A_AC3')
    expect(await ask(mk(info)), 'tracks after the clusters').toBeNull()
    expect(await ask(mk(el(TRACKS, cat([good, [0xae, 0x99, 1]])))), 'a cut-off track').toBeNull()
    expect(await ask(mk(el(TRACKS, cat([good, track(0, 'A_AAC')])))), 'a track of no type').toBeNull()
    expect(await ask(mk(el(TRACKS, cat([good, el(0xae, cat([el(0x83, [2]), [0x86, 0x89, 1]]))])))), 'a cut-off codec').toBeNull()
    expect(await ask(new TextEncoder().encode('ftypisom '.repeat(20)))).toBeNull()
    expect(await ask(cat([el(EBML, [1]), el(TAGS, new Uint8Array(40))]))).toBeNull()
    const whole = mk(el(TRACKS, good))
    const short = async (o, n) => { const x = await reader(whole)(o, n); return n > 12 && o > 0 ? x.subarray(0, n - 1) : x }
    expect(await audioCodecs(short, whole.length)).toBeNull()
    expect(await ask(mk(...Array.from({ length: PEEK_LIMITS.level1 }, () => info), el(TRACKS, good)))).toBeNull()
  })
  it('does not read track descriptions of an absurd size', async () => {
    const b = cat([el(EBML, [1, 2, 3]), idBytes(SEG), sizeBytes(MAX_TRACKS + 100, 8), idBytes(TRACKS), sizeBytes(MAX_TRACKS + 1)])
    const read = reader(b)
    expect(await audioCodecs(read, MAX_TRACKS + 200)).toBeNull()
    expect(read.calls.every(([, n]) => n <= 64)).toBe(true)
  })
})

describe('mkvPeek', () => {
  const str = s => [...new TextEncoder().encode(s)]
  const JPEG = [0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8]
  const ATTACH = 0x1941a469; const TRACKS = 0x1654ae6b
  const file = (name, mime, bytes) => el(0x61a7, cat([el(0x466e, str(name)), el(0x4660, str(mime)), el(0x465c, bytes), el(0x46ae, uint(1, 8))]))
  const video = (w, h) => el(0xae, cat([el(0xd7, [1]), el(0x83, [1]), el(0xe0, cat([el(0xb0, uint(w, 2)), el(0xba, uint(h, 2))]))]))
  const audio = el(0xae, cat([el(0xd7, [2]), el(0x83, [2])]))
  const info = (title, dur = 5400000) => el(INFO, cat([el(0x2ad7b1, uint(1e6)), el(0x4489, f64(dur)), title ? el(0x7ba9, str(title)) : []]))
  function mk (level1, { after = [] } = {}) {
    const body = cat([...level1, el(CLUSTER, new Uint8Array(500)), ...after])
    return cat([el(EBML, [1, 2, 3]), [...idBytes(SEG), ...sizeBytes(body.length, 8)], body])
  }
  it('reads length, picture size, title and the cover attachment', async () => {
    const bytes = mk([info('A Film'), el(TRACKS, cat([audio, video(1920, 1080)])), el(ATTACH, cat([file('font.ttf', 'font/ttf', new Uint8Array(10000)), file('small_cover.jpg', 'image/jpeg', [9, 9]), file('cover.jpg', 'image/jpeg', JPEG)]))])
    const read = reader(bytes)
    const r = await mkvPeek(read, bytes.length)
    expect(r).toMatchObject({ title: 'A Film', dur: 5400, w: 1920, h: 1080 })
    expect([...r.picture]).toEqual(JPEG)
    // the font's data was never read
    expect(read.calls.some(([, n]) => n > PEEK_LIMITS.fileHead)).toBe(false)
  })
  it('follows the SeekHead to attachments after the clusters', async () => {
    const att = el(ATTACH, file('cover.png', 'image/png', JPEG))
    const ebml = el(EBML, [1, 2, 3])
    const sh = l => el(SEEKHEAD, seek(ATTACH, l))
    const front = cat([sh(0), info(null), el(CLUSTER, new Uint8Array(50))])
    const body = cat([sh(front.length), info(null), el(CLUSTER, new Uint8Array(50)), att])
    const bytes = cat([ebml, [...idBytes(SEG), ...sizeBytes(body.length, 8)], body])
    const r = await mkvPeek(reader(bytes), bytes.length)
    expect(r.dur).toBe(5400)
    expect([...r.picture]).toEqual(JPEG)
  })
  it('picks the cover by name and type, or none', () => {
    expect(pickCover([{ name: 'a.ttf', mime: 'font/ttf' }, { name: 'x.png', mime: '' }, { name: 'poster.jpg', mime: 'image/jpeg' }])).toBe(2)
    expect(pickCover([{ name: 'still', mime: 'image/webp' }])).toBe(0)
    expect(pickCover([{ name: 'cover.svg', mime: 'image/svg+xml' }, {}])).toBe(-1)
  })
  it('refuses a cover past its cap, or one that runs past the end of the file', async () => {
    const huge = el(ATTACH, el(0x61a7, cat([el(0x466e, str('cover.jpg')), [...idBytes(0x465c), ...sizeBytes(PEEK_LIMITS.picture + 1, 8)]])))
    const bytes = mk([huge])
    const read = reader(bytes)
    expect((await mkvPeek(read, bytes.length)).picture).toBeUndefined()
    expect(Math.max(...read.calls.map(c => c[1]))).toBeLessThanOrEqual(PEEK_LIMITS.fileHead)
  })
  it('does not read an Info or Tracks body past its cap', async () => {
    const bigInfo = el(INFO, new Uint8Array(PEEK_LIMITS.info + 1))
    const bigTracks = el(TRACKS, new Uint8Array(PEEK_LIMITS.tracks + 1))
    const bytes = mk([bigInfo, bigTracks])
    const read = reader(bytes)
    expect(await mkvPeek(read, bytes.length)).toEqual({})
    expect(Math.max(...read.calls.map(c => c[1]))).toBeLessThan(100)
  })
  it('stops after a bounded number of level-1 elements', async () => {
    const bytes = mk(Array.from({ length: PEEK_LIMITS.level1 + 5 }, () => el(0xec, [0])).concat([info('late')]))
    const read = reader(bytes)
    expect(await mkvPeek(read, bytes.length)).toEqual({})
    expect(read.calls.length).toBeLessThanOrEqual(PEEK_LIMITS.level1 + 3)
  })
  it('stops after a bounded number of attachments', async () => {
    const many = el(ATTACH, cat(Array.from({ length: PEEK_LIMITS.files + 3 }, () => file('f.ttf', 'font/ttf', [0]))))
    const read = reader(mk([many]))
    await mkvPeek(read, mk([many]).length)
    expect(read.calls.filter(([, n]) => n === 12).length).toBeLessThan(PEEK_LIMITS.files + 8)
  })
  it('is not Matroska, or is cut short: null or nothing', async () => {
    expect(await mkvPeek(reader(new Uint8Array(64)), 64)).toBeNull()
    const noSeg = cat([el(EBML, [1]), el(0xec, new Uint8Array(20))])
    expect(await mkvPeek(reader(noSeg), noSeg.length)).toBeNull()
    const tiny = el(EBML, [1])
    expect(await mkvPeek(reader(tiny), tiny.length)).toBeNull()
    const unknown = cat([el(EBML, [1]), idBytes(SEG), [0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff], idBytes(INFO), [0xff]])
    expect(await mkvPeek(reader(unknown), unknown.length)).toEqual({})
  })
  it('ignores a SeekHead entry that points at the wrong element or past the end', async () => {
    const ebml = el(EBML, [1, 2, 3])
    const body = cat([el(SEEKHEAD, cat([seek(ATTACH, 0), seek(TRACKS, 1e9)])), el(CLUSTER, new Uint8Array(10))])
    const bytes = cat([ebml, [...idBytes(SEG), ...sizeBytes(body.length, 8)], body])
    expect(await mkvPeek(reader(bytes), bytes.length)).toEqual({})
  })
  it('passes a failed read on', async () => {
    await expect(mkvPeek(async () => { throw new Error('short') }, 100)).rejects.toThrow('short')
  })
})
