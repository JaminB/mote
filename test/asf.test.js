import { describe, it, expect } from 'vitest'
import { headerSize, parseAsf, readAsf, sendTime, asfSlicer, ASF_LIMITS } from '../js/asf.js'
import { STAND_IN } from '../js/dockaudio.js'

// --- a tiny ASF writer, so fixtures are built here instead of committing sample media ---
const le = (n, len) => { const o = []; for (let i = 0; i < len; i++) { o.push(n % 256); n = Math.floor(n / 256) } return o }
const guid = h => h.match(/../g).map(x => parseInt(x, 16))
const HDR = '3026b2758e66cf11a6d900aa0062ce6c'
const FILE = 'a1dcab8c47a9cf118ee400c00c205365'
const DATA = '3626b2758e66cf11a6d900aa0062ce6c'
const OTHER = 'b7dc0791a9b711cf8ee600c00c205365' // any other header object (stream properties)
const obj = (g, body) => [...guid(g), ...le(24 + body.length, 8), ...body]
const fileProps = ({ packets, play, preroll, flags = 2, min, max }) => obj(FILE, [
  ...new Array(16).fill(0), ...le(0, 8), ...le(0, 8), ...le(packets, 8),
  ...le(play, 8), ...le(play, 8), ...le(preroll, 8), ...le(flags, 4), ...le(min, 4), ...le(max, 4), ...le(128000, 4)])

// A packet: optional error correction data, the parsing flags, then the send time (ms).
function packet (ps, ms, { ec = true, flags = 0x08 } = {}) {
  const FIELD = [0, 1, 2, 4]
  const pre = ec ? [0x82, 0, 0] : []
  const lens = new Array(FIELD[(flags >> 5) & 3] + FIELD[(flags >> 1) & 3] + FIELD[(flags >> 3) & 3]).fill(0)
  const b = [...pre, flags, 0x5d, ...lens, ...le(ms, 4), ...le(100, 2)]
  return [...b, ...new Array(ps - b.length).fill(0)]
}

/** A file of `packets` packets of `ps` bytes; packet n is sent at time(n) ms. */
function build ({ packets = 100, ps = 64, seconds = 100, preroll = 3100, time = n => n * seconds * 1000 / packets, props = {}, extra = true, ec = true, dataGuid = DATA } = {}) {
  const children = [...(extra ? obj(OTHER, [1, 2, 3, 4]) : []), ...fileProps({ packets, play: (seconds + preroll / 1000) * 1e7, preroll, min: ps, max: ps, ...props })]
  const header = [...guid(HDR), ...le(30 + children.length, 8), ...le(2, 4), 1, 2, ...children]
  const data = [...guid(dataGuid), ...le(50 + packets * ps, 8), ...new Array(16).fill(0), ...le(packets, 8), 1, 1]
  const body = []
  for (let n = 0; n < packets; n++) body.push(...packet(ps, Math.round(time(n)), { ec }))
  return { bytes: Uint8Array.from([...header, ...data, ...body]), head: header.length + 50 }
}
const reader = bytes => {
  const calls = []
  const read = async (s, n) => { calls.push([s, n]); return bytes.subarray(s, s + n) }
  read.calls = calls
  return read
}

describe('headerSize', () => {
  it('reads the header object size, or null for anything that is not ASF', () => {
    const { bytes, head } = build()
    expect(headerSize(bytes)).toBe(head - 50)
    expect(headerSize(bytes.subarray(0, 29))).toBeNull()
    expect(headerSize(new Uint8Array(64))).toBeNull()
  })
})

describe('parseAsf', () => {
  it('finds the packet size, count, first packet and the length without the preroll', () => {
    const { bytes, head } = build({ packets: 100, ps: 64, seconds: 100 })
    expect(parseAsf(bytes)).toEqual({ head, packetSize: 64, packets: 100, duration: 100 })
  })

  it('refuses a file that cannot be cut', () => {
    expect(parseAsf(new Uint8Array(100))).toBeNull() // no ASF
    const { bytes, head } = build()
    expect(parseAsf(bytes.subarray(0, head - 1))).toBeNull() // the data object's header is missing
    expect(parseAsf(build({ props: { flags: 1 } }).bytes)).toBeNull() // a live broadcast
    expect(parseAsf(build({ props: { min: 64, max: 80 } }).bytes)).toBeNull() // packets of more than one size
    expect(parseAsf(build({ props: { min: 0, max: 0 } }).bytes)).toBeNull()
    expect(parseAsf(build({ props: { packets: 0 } }).bytes)).toBeNull()
    expect(parseAsf(build({ props: { play: 1000 } }).bytes)).toBeNull() // no length past the preroll
    expect(parseAsf(build({ dataGuid: OTHER }).bytes)).toBeNull()
  })

  it('refuses a packet size above the limit (0xFFFFFFFF would make one read the whole file)', () => {
    expect(parseAsf(build({ props: { min: ASF_LIMITS.packet, max: ASF_LIMITS.packet } }).bytes)).toMatchObject({ packetSize: ASF_LIMITS.packet })
    expect(parseAsf(build({ props: { min: ASF_LIMITS.packet + 1, max: ASF_LIMITS.packet + 1 } }).bytes)).toBeNull()
    expect(parseAsf(build({ props: { min: 0xffffffff, max: 0xffffffff } }).bytes)).toBeNull()
    expect(ASF_LIMITS.packet).toBeLessThanOrEqual(ASF_LIMITS.window)
  })

  it('refuses a length no real file has (the stand-in could not be built)', () => {
    const at = s => build({ seconds: s, preroll: 0 }).bytes
    expect(parseAsf(at(STAND_IN.maxSeconds))).toMatchObject({ duration: STAND_IN.maxSeconds })
    expect(parseAsf(at(STAND_IN.maxSeconds + 1))).toBeNull()
    expect(parseAsf(build({ props: { play: 2 ** 52 } }).bytes)).toBeNull() // 450 million seconds
  })

  it('refuses a header whose objects do not add up', () => {
    const { bytes } = build()
    const noProps = build({ props: {} })
    noProps.bytes[30 + 28 + 1] ^= 0xff // break the file properties GUID (after the 28-byte other object)
    expect(parseAsf(noProps.bytes)).toBeNull()
    const small = bytes.slice(); small.set(le(10, 8), 30 + 16) // an object claiming 10 bytes
    expect(parseAsf(small)).toBeNull()
    const big = bytes.slice(); big.set(le(1 << 20, 8), 30 + 16) // or running past the header
    expect(parseAsf(big)).toBeNull()
    const tiny = bytes.slice(); tiny.set(le(20, 8), 16) // a header object too small to hold anything
    expect(parseAsf(tiny)).toBeNull()
  })
})

describe('readAsf', () => {
  it('reads the first 30 bytes, then the header and the data object header', async () => {
    const { bytes, head } = build()
    const read = reader(bytes)
    expect(await readAsf(read)).toMatchObject({ head, packets: 100 })
    expect(read.calls).toEqual([[0, 30], [0, head]])
  })

  it('does not read a header bigger than the limit, nor anything else', async () => {
    const { bytes } = build()
    const big = bytes.slice(); big.set(le(ASF_LIMITS.header + 1, 8), 16)
    const read = reader(big)
    expect(await readAsf(read)).toBeNull()
    expect(read.calls).toHaveLength(1)
    expect(await readAsf(reader(new Uint8Array(30)))).toBeNull()
  })

  it('counts only the packets a file cut short holds, and shortens its length in proportion', async () => {
    const { bytes, head } = build({ packets: 100, ps: 64, seconds: 100 })
    expect(await readAsf(reader(bytes), bytes.length)).toMatchObject({ packets: 100, duration: 100 }) // whole
    const cut = await readAsf(reader(bytes), head + 40 * 64 + 10) // 40 whole packets and a piece
    expect(cut).toMatchObject({ head, packets: 40, duration: 40 })
    expect(await readAsf(reader(bytes), head + 63)).toBeNull() // not one whole packet
    expect(await readAsf(reader(bytes), head)).toBeNull()
  })

  it('never reads past the end of a file cut short', async () => {
    const { bytes, head } = build({ packets: 100, ps: 64, seconds: 100 })
    const size = head + 30 * 64
    const read = reader(bytes)
    const s = asfSlicer(await readAsf(read, size), read)
    await s.body(25, 35) // past the end of what is there
    await s.body(90, 100)
    for (const [start, n] of read.calls) expect(start + n).toBeLessThanOrEqual(size)
  })
})

describe('sendTime', () => {
  it('reads the send time behind error correction data and fields of every length type', () => {
    expect(sendTime(Uint8Array.from(packet(64, 27864)))).toBe(27864)
    expect(sendTime(Uint8Array.from(packet(64, 5000, { ec: false })))).toBe(5000)
    // packet length as a word, sequence as a dword, padding as a byte
    expect(sendTime(Uint8Array.from(packet(64, 123456, { flags: 0x40 | 0x06 | 0x08 })))).toBe(123456)
    expect(sendTime(Uint8Array.from(packet(64, 7, { flags: 0x60 | 0x02 | 0x18 })))).toBe(7)
    // at an offset inside a run of packets
    const run = Uint8Array.from([...packet(32, 1), ...packet(32, 2)])
    expect(sendTime(run, 32)).toBe(2)
  })

  it('gives null for a header it cannot read', () => {
    expect(sendTime(Uint8Array.from([0x82 | 0x20, 0, 0, 0x08]))).toBeNull() // error correction with a length type
    expect(sendTime(Uint8Array.from([0x82, 0, 0, 0x08, 0x5d, 0, 1]))).toBeNull() // cut short
    expect(sendTime(new Uint8Array(0))).toBeNull()
    expect(sendTime(Uint8Array.from([0x82, 0, 0]))).toBeNull()
  })
})

describe('asfSlicer', () => {
  it('serves the header and, at an even rate, the packets of a stretch in one read', async () => {
    const { bytes, head } = build({ packets: 1000, ps: 64, seconds: 1000 }) // one packet a second
    const read = reader(bytes)
    const s = asfSlicer(parseAsf(bytes), read)
    expect(s).toMatchObject({ head, start: 0, duration: 1000, gapless: true })
    expect(await s.header()).toEqual(bytes.subarray(0, head))
    const body = await s.body(500, 510)
    expect(read.calls).toHaveLength(2)
    const first = sendTime(body, 0); const last = sendTime(body, body.length - 64)
    expect(first).toBeLessThanOrEqual(498500) // 1.5 s before
    expect(last).toBeGreaterThanOrEqual(511000) // and 1 s after
    expect(body.length % 64).toBe(0)
    expect(read.calls[1][0]).toBe(head + first / 1000 * 64) // packet aligned
  })

  it('learns where an uneven file is, and covers the stretch within a few reads', async () => {
    // the first half has twice as many packets per second as the second (a loud part, a quiet one)
    const time = n => n < 600 ? n * 500 / 600 * 1000 : (500 + (n - 600) * 500 / 400) * 1000
    const { bytes } = build({ packets: 1000, ps: 64, seconds: 1000, time })
    const read = reader(bytes)
    const s = asfSlicer(parseAsf(bytes), read)
    const body = await s.body(300, 310)
    expect(sendTime(body, 0)).toBeLessThanOrEqual(298500)
    // only the end that missed moved: the second read starts at what the first learned, not before it
    expect(sendTime(body, 0)).toBeGreaterThan(285000)
    expect(sendTime(body, body.length - 64)).toBeGreaterThanOrEqual(311000)
    const reads = read.calls.length
    expect(reads).toBe(2) // a first guess that missed, and one more
    // what it learned keeps the next stretch close
    const next = await s.body(310, 320)
    expect(read.calls.length).toBeLessThanOrEqual(reads + 2)
    expect(sendTime(next, 0)).toBeLessThanOrEqual(308500)
    expect(sendTime(next, next.length - 64)).toBeGreaterThanOrEqual(321000)
  })

  it('extends a stretch that ends past the packets first read', async () => {
    // slow at first: a linear guess for 800-810 s lands too early, the window ends before 811 s
    const time = n => n < 900 ? n * 0.5 * 1000 : (450 + (n - 900) * 5.5) * 1000
    const { bytes } = build({ packets: 1000, ps: 64, seconds: 1000, time })
    const s = asfSlicer(parseAsf(bytes), reader(bytes))
    const body = await s.body(800, 810)
    expect(sendTime(body, 0)).toBeLessThanOrEqual(798500)
    expect(sendTime(body, body.length - 64)).toBeGreaterThanOrEqual(811000)
  })

  it('stays inside the file at both ends', async () => {
    const { bytes, head } = build({ packets: 100, ps: 64, seconds: 100 })
    const read = reader(bytes)
    const s = asfSlicer(parseAsf(bytes), read)
    const start = await s.body(0, 10)
    expect(read.calls[0][0]).toBe(head)
    expect(sendTime(start, 0)).toBe(0)
    const end = await s.body(95, 105)
    expect(read.calls.at(-1)[0] + read.calls.at(-1)[1]).toBe(bytes.length)
    expect(end.length).toBeGreaterThan(0)
    const past = await s.body(200, 210) // asked past the end: the last packet, not nothing
    expect(past.length).toBe(64)
  })

  it('never reads more than the window allows, and stops trying after the limit', async () => {
    const ps = 1 << 20
    const info = { head: 100, packetSize: ps, packets: 10000, duration: 1000 }
    const calls = []
    // every packet says it was sent at 0: nothing ever covers the end of the stretch
    const read = async (s, n) => { calls.push([s, n]); return new Uint8Array(n) }
    const body = await asfSlicer(info, read).body(500, 510)
    expect(calls.length).toBe(ASF_LIMITS.tries)
    for (const [, n] of calls) expect(n).toBeLessThanOrEqual(ASF_LIMITS.window)
    expect(body.length).toBeLessThanOrEqual(ASF_LIMITS.window)
  })

  it('takes a window whose times cannot be read as it is', async () => {
    const info = { head: 0, packetSize: 16, packets: 100, duration: 100 }
    const calls = []
    const read = async (s, n) => { calls.push([s, n]); return new Uint8Array(n).fill(0x82 | 0x20) }
    await asfSlicer(info, read).body(50, 60)
    expect(calls).toHaveLength(1)
  })
})
