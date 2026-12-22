// Windows Media (ASF: .wma, .asf): the header's facts, and the packets that hold a stretch of time, so the
// converter gets a few seconds of a long file at a time instead of a copy of all of it first.
// Every packet of a seekable file has the same size (the header says which), so packet n starts at a known
// byte, and its send time (ms) says roughly where in the sound it lies. Send times grow with the packets, but
// not evenly in a variable-rate file: the first guess is linear, and each read teaches the next one.

export const ASF_LIMITS = {
  header: 8 << 20, // largest header object read (an embedded cover picture makes it big)
  window: 32 << 20, // most bytes read for one stretch of time
  tries: 5, // reads for one stretch before taking what the last one got
  packet: 64 << 10 // largest packet size taken (real files use a few KiB); a bigger one is refused
}
import { STAND_IN } from './dockaudio.js'

const LEAD = 1.5 // seconds of packets before the stretch: a payload is sent before it is presented
const TAIL = 1 // and after it

const GUID = {
  header: '3026b2758e66cf11a6d900aa0062ce6c',
  file: 'a1dcab8c47a9cf118ee400c00c205365',
  data: '3626b2758e66cf11a6d900aa0062ce6c'
}
const hex = (b, o) => Array.from(b.subarray(o, o + 16), x => x.toString(16).padStart(2, '0')).join('')
const u32 = (b, o) => (b[o] | b[o + 1] << 8 | b[o + 2] << 16 | b[o + 3] << 24) >>> 0
const u64 = (b, o) => u32(b, o) + u32(b, o + 4) * 2 ** 32

/** Size of the header object, from the file's first 30 bytes; null when this is no ASF file. */
export function headerSize (b) {
  if (b.length < 30 || hex(b, 0) !== GUID.header) return null
  return u64(b, 16)
}

/**
 * The facts needed to cut the file, from its first headerSize + 50 bytes (the header object and the data
 * object's own header). null when it cannot be cut: no fixed packet size, no length (a live broadcast).
 * -> { head: bytes before the first packet, packetSize, packets, duration (s) }
 */
export function parseAsf (b) {
  const H = headerSize(b)
  if (H == null || H < 30 || b.length < H + 50) return null
  let props = null
  for (let o = 30; o + 24 <= H;) {
    const size = u64(b, o + 16)
    if (size < 24 || o + size > H) return null
    if (hex(b, o) === GUID.file && size >= 104) props = o
    o += size
  }
  if (props == null || hex(b, H) !== GUID.data) return null
  const packets = u64(b, props + 56)
  const play = u64(b, props + 64) / 1e7 // 100 ns units
  const preroll = u64(b, props + 80) / 1000 // ms, counted in the play duration
  const broadcast = u32(b, props + 88) & 1
  const min = u32(b, props + 92); const max = u32(b, props + 96)
  if (broadcast || !packets || min !== max || !min || !(play > preroll)) return null
  if (min > Math.min(ASF_LIMITS.packet, ASF_LIMITS.window)) return null
  const duration = play - preroll
  if (!(duration <= STAND_IN.maxSeconds)) return null // a length no real file has; the dock could not stand in
  return { head: H + 50, packetSize: min, packets, duration }
}

/**
 * Reads the header through read(start, length) -> bytes. null when the file is no ASF that can be cut.
 * size: the file's length; a file cut short holds fewer packets than its header says, so the count (and the
 * length, in proportion) is clamped to the packets that are there and no read goes past its end.
 */
export async function readAsf (read, size = Infinity) {
  const H = headerSize(await read(0, 30))
  if (H == null || H > ASF_LIMITS.header) return null
  const info = parseAsf(await read(0, H + 50))
  if (!info) return null
  const there = Math.floor((size - info.head) / info.packetSize)
  if (!(there < info.packets)) return info
  if (!(there > 0)) return null
  return { ...info, packets: there, duration: info.duration * there / info.packets }
}

const FIELD = [0, 1, 2, 4] // a "length type" of 0-3 -> bytes

/** The send time (ms) in the packet starting at b[o], or null when its header cannot be read. */
export function sendTime (b, o = 0) {
  let p = o
  if (b[p] & 0x80) { // error correction data first; its length type must be 0
    if (b[p] & 0x60) return null
    p += 1 + (b[p] & 0x0f)
  }
  const flags = b[p]
  if (flags === undefined) return null
  p += 2 + FIELD[(flags >> 5) & 3] + FIELD[(flags >> 1) & 3] + FIELD[(flags >> 3) & 3]
  return p + 4 <= b.length ? u32(b, p) : null
}

/**
 * Cuts the file for the converter (fixaudio.js): `header()` and `body(t0, t1)` -> bytes whose packets cover
 * t0..t1 seconds. read(start, length) must return exactly that many bytes (audioguard.js exactReader).
 */
export function asfSlicer (info, read) {
  const { head, packetSize: ps, packets, duration } = info
  const most = Math.max(1, Math.floor(ASF_LIMITS.window / ps))
  const known = [{ n: 0, t: 0 }, { n: packets, t: duration * 1000 }] // packet -> send time, sorted by packet
  const learn = (n, t) => {
    if (t == null) return
    const i = known.findIndex(k => k.n >= n)
    if (known[i].n === n) known[i].t = t; else known.splice(i, 0, { n, t })
  }
  // the packet sent at `ms`, between the nearest two packets whose times are known
  const guess = ms => {
    let i = known.findIndex(k => k.t > ms)
    if (i < 0) return packets
    if (i === 0) return 0
    const a = known[i - 1]; const b = known[i]
    return a.n + (ms - a.t) / (b.t - a.t) * (b.n - a.n)
  }
  const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x))
  return {
    head,
    start: 0, // timestamps come out from 0 (the demuxer takes off the preroll)
    duration,
    gapless: true, // sound only, packet after packet: the converter has no gaps to fill (fixaudio.js)
    header: () => read(0, head),
    async body (t0, t1) {
      const from = Math.max(0, (t0 - LEAD) * 1000); const to = (t1 + TAIL) * 1000
      let width = 0; let early = 0; let after = 0 // misses at each end so far
      for (let i = 1; ; i++) {
        // packets known to lie before the stretch and after it bound the guess; an end that missed is widened
        // by the stretch's width each time, so an end that keeps missing cannot hold it back for long
        const lo = known.findLast(k => k.t <= from && k.n < packets)?.n ?? 0
        const hi = known.find(k => k.t >= to)?.n ?? packets
        const a = clamp(Math.floor(guess(from)) - early * width, lo, packets - 1)
        const z = clamp(Math.ceil(guess(to)) + 1 + after * width, a + 1, Math.min(hi + 1, packets, a + most))
        if (i === 1) width = z - a
        const bytes = await read(head + a * ps, (z - a) * ps)
        const first = sendTime(bytes, 0); const last = sendTime(bytes, (z - a - 1) * ps)
        learn(a, first); learn(z - 1, last)
        const late = a > 0 && first != null && first > from // the stretch starts before these packets
        const short = z < packets && last != null && last < to // or ends after them
        if ((!late && !short) || i >= ASF_LIMITS.tries) return bytes
        early += late; after += short
      }
    }
  }
}
