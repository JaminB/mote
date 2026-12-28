// Tiny embedded-tag readers: ID3v2 (MP3), FLAC, Ogg Vorbis / Opus comments and pictures, and through
// mp4.js / mkv.js the iTunes tags of MP4 / M4A / M4B and Matroska's attachments. They read only the
// few bytes that hold the tags, each with a hard cap (TAG_LIMITS), and never trust a length field.
import { readMp4 } from './mp4.js'
import { mkvPeek } from './mkv.js'
import { tooLarge } from './imagesize.js'

export const TAG_LIMITS = {
  id3: 4 << 20, // most of an ID3v2 tag read (it holds the cover)
  flacFirst: 64 * 1024, // first look at FLAC's metadata blocks
  flac: 4 << 20, // most of them read
  oggFirst: 64 * 1024,
  ogg: 2 << 20, // the comment packet, base64 picture included
  oggPages: 512,
  mp3: 4096 // the first frames, for the running time
}

const dec = (bytes, enc) => {
  const label = ['iso-8859-1', 'utf-16', 'utf-16be', 'utf-8'][enc] || 'utf-8'
  return new TextDecoder(label).decode(bytes).replace(/\0+$/g, '').replace(/^\uFEFF/, '')
}
const syncsafe = (b, o) => (b[o] << 21) | (b[o + 1] << 14) | (b[o + 2] << 7) | b[o + 3]
const be32 = (b, o) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0
const le32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0

// The fields a tag reader can teach the library (library.learn keeps exactly these).
export const TAG_KEYS = ['title', 'artist', 'album', 'albumArtist', 'track', 'disc', 'year', 'genre', 'comp']

// "2/3" -> 2; nothing usable -> undefined
const num = v => parseInt(v, 10) || undefined
// TCMP / COMPILATION: "1" means part of a compilation; anything else is not a claim either way
const flag = v => /^\s*1/.test(v) || undefined

/**
 * Bytes [start, end] of a torrent file. On timeout it resolves with what arrived so far (callers that
 * need every byte must check the length). With an AbortSignal it stops reading and rejects on abort.
 * peek: a read inside the file for its tags or picture, not playback; the bridge then neither counts the
 * file as watched nor keeps fetching it (`?peek=1`). WebTorrent ignores the option.
 */
export async function readRange (file, start, end, timeoutMs = 20000, signal = null, peek = false) {
  const aborted = () => Object.assign(new Error('aborted'), { name: 'AbortError' })
  if (signal?.aborted) throw aborted()
  end = Math.min(end, file.length - 1)
  if (end < start) return new Uint8Array(0)
  const reader = file.stream(peek ? { start, end, peek: true } : { start, end }).getReader()
  const chunks = []
  let total = 0
  const stop = () => reader.cancel().catch(() => {})
  const timer = setTimeout(stop, timeoutMs)
  signal?.addEventListener('abort', stop, { once: true })
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      chunks.push(value); total += value.length
    }
  } finally { clearTimeout(timer); signal?.removeEventListener('abort', stop) }
  if (signal?.aborted) throw aborted()
  const out = new Uint8Array(total)
  let o = 0
  for (const c of chunks) { out.set(c, o); o += c.length }
  return out
}

/** A read that arrived short: the peers were too slow. Not the same as a file without tags. */
export class ShortRead extends Error {
  constructor (want, got) { super(`short read: ${got} of ${want} bytes`); this.name = 'ShortRead' }
}

/** read(start, length) over a torrent file, throwing ShortRead when fewer bytes arrive than exist. Peek reads. */
export const fileReader = (file, timeoutMs) => async (start, length) => {
  const want = Math.max(0, Math.min(length, file.length - start))
  if (!want) return new Uint8Array(0)
  const b = await readRange(file, start, start + want - 1, timeoutMs, null, true)
  if (b.length < want) throw new ShortRead(want, b.length)
  return b
}

// ID3v2.3 unsynchronisation: every 0xFF 0x00 stands for 0xFF.
function unsync (b) {
  const out = new Uint8Array(b.length)
  let n = 0
  for (let i = 0; i < b.length; i++) { out[n++] = b[i]; if (b[i] === 0xff && b[i + 1] === 0) i++ }
  return out.subarray(0, n)
}

export function parseId3 (b) {
  if (b[0] !== 0x49 || b[1] !== 0x44 || b[2] !== 0x33) return null
  const ver = b[3]
  const flags = b[5]
  const size = syncsafe(b, 6)
  const out = {}
  const idLen = ver === 2 ? 3 : 4
  const hdr = ver === 2 ? 6 : 10
  let end = Math.min(b.length, 10 + size)
  if (ver === 3 && flags & 0x80) {
    const body = unsync(b.subarray(10, end))
    const whole = new Uint8Array(10 + body.length); whole.set(b.subarray(0, 10)); whole.set(body, 10)
    b = whole; end = b.length
  }
  let p = 10
  // an extended header sits before the frames (v2.4 counts itself, v2.3 does not)
  if (ver >= 3 && flags & 0x40 && end >= 14) p += ver === 4 ? syncsafe(b, 10) : be32(b, 10) + 4
  const ids = { TIT2: 'title', TT2: 'title', TPE1: 'artist', TP1: 'artist', TALB: 'album', TAL: 'album', TPE2: 'albumArtist', TP2: 'albumArtist', TRCK: 'track', TRK: 'track', TPOS: 'disc', TPA: 'disc', TYER: 'year', TYE: 'year', TDRC: 'year', TCON: 'genre', TCO: 'genre', TCMP: 'comp', TCP: 'comp' }
  while (p + hdr < end) {
    const id = String.fromCharCode(...b.subarray(p, p + idLen))
    if (!/^[A-Z0-9]+$/.test(id)) break
    let len
    if (ver === 2) len = (b[p + 3] << 16) | (b[p + 4] << 8) | b[p + 5]
    else len = ver === 4 ? syncsafe(b, p + 4) : be32(b, p + 4)
    const body = b.subarray(p + hdr, p + hdr + len)
    p += hdr + len
    if (len <= 0 || body.length < len) { if (len > 0 && (id === 'APIC' || id === 'PIC')) break; continue }
    if (ids[id]) {
      const v = dec(body.subarray(1), body[0])
      const k = ids[id]
      if (k === 'track' || k === 'disc' || k === 'year') out[k] = num(v)
      else if (k === 'comp') out.comp = flag(v)
      else if (k === 'genre') out.genre = v.replace(/^\(\d+\)/, '') || undefined
      else out[k] = v
    } else if (id === 'APIC' || id === 'PIC') {
      const enc = body[0]
      let i = 1
      let mime = 'image/jpeg'
      if (id === 'APIC') { let j = i; while (body[j] !== 0 && j < body.length) j++; mime = dec(body.subarray(i, j), 0) || mime; i = j + 1 } else { mime = body[1] === 0x50 ? 'image/png' : 'image/jpeg'; i = 4 }
      i += 1 // picture type
      // skip description (terminated per encoding)
      if (enc === 1 || enc === 2) { while (i + 1 < body.length && !(body[i] === 0 && body[i + 1] === 0)) i += 2; i += 2 } else { while (i < body.length && body[i] !== 0) i++; i += 1 }
      if (!out.picture && i < body.length) out.picture = new Blob([body.slice(i)], { type: mime })
    }
  }
  return out
}

const MP3_RATES = {
  1: [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320], // MPEG 1 layer III, kbit/s
  2: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160] // MPEG 2 and 2.5
}
const MP3_HZ = [44100, 48000, 32000]
function mp3Frame (b, o) {
  if (b[o] !== 0xff || (b[o + 1] & 0xe0) !== 0xe0) return null
  const ver = (b[o + 1] >> 3) & 3 // 3: MPEG 1, 2: MPEG 2, 0: MPEG 2.5
  if (ver === 1 || ((b[o + 1] >> 1) & 3) !== 1) return null // layer III only
  const kbps = MP3_RATES[ver === 3 ? 1 : 2][b[o + 2] >> 4]
  const hz = MP3_HZ[(b[o + 2] >> 2) & 3] / (ver === 3 ? 1 : ver === 2 ? 2 : 4)
  if (!kbps || !hz) return null
  const samples = ver === 3 ? 1152 : 576
  const mono = b[o + 3] >> 6 === 3
  return { kbps, hz, samples, bytes: Math.floor(samples / 8 * kbps * 1000 / hz) + ((b[o + 2] >> 1) & 1), side: ver === 3 ? (mono ? 17 : 32) : (mono ? 9 : 17) }
}
/**
 * Seconds of an MP3 from its first bytes after the tag and the size of its audio: counted by the encoder
 * (a Xing / Info or VBRI header), else by its constant bit rate. undefined when no frame is found.
 */
export function mp3Duration (b, audioBytes) {
  for (let o = 0; o + 4 <= b.length; o++) {
    const f = mp3Frame(b, o)
    if (!f) continue
    // a frame follows a frame: two bytes that only look like one do not count
    if (o + f.bytes + 4 <= b.length && !mp3Frame(b, o + f.bytes)) continue
    const at = o + 4 + f.side
    const word = p => String.fromCharCode(...b.subarray(p, p + 4))
    let frames = 0
    if (/^(?:Xing|Info)$/.test(word(at)) && at + 12 <= b.length && b[at + 7] & 1) frames = be32(b, at + 8)
    else if (word(o + 36) === 'VBRI' && o + 54 <= b.length) frames = be32(b, o + 50)
    const s = frames ? frames * f.samples / f.hz : (audioBytes - o) / (f.kbps * 125)
    return s > 0 ? s : undefined
  }
  return undefined
}

// Vorbis comments (FLAC block 4, Ogg's comment packet) from offset o. Returns the offset after them.
function vorbisComments (body, o, out) {
  if (o + 4 > body.length) return o
  o += 4 + le32(body, o)
  if (o + 4 > body.length) return o
  const n = le32(body, o); o += 4
  for (let i = 0; i < n && o + 4 <= body.length; i++) {
    const l = le32(body, o); o += 4
    if (o + l > body.length) break
    const s = new TextDecoder().decode(body.subarray(o, o + l)); o += l
    const eq = s.indexOf('=')
    if (eq < 0) continue
    const k = s.slice(0, eq).toUpperCase(); const v = s.slice(eq + 1)
    if (k === 'TITLE') out.title = v
    else if (k === 'ARTIST') out.artist = v
    else if (k === 'ALBUM') out.album = v
    else if (k === 'ALBUMARTIST' || k === 'ALBUM ARTIST') out.albumArtist = v
    else if (k === 'TRACKNUMBER') out.track = num(v)
    else if (k === 'DISCNUMBER') out.disc = num(v)
    else if (k === 'DATE') out.year = num(v)
    else if (k === 'COMPILATION') out.comp = flag(v)
    else if (k === 'GENRE') out.genre = v
    else if (k === 'METADATA_BLOCK_PICTURE' && !out.picture) {
      const pic = flacPicture(fromBase64(v))
      if (pic) out.picture = pic
    }
  }
  return o
}

function fromBase64 (s) {
  try {
    const bin = atob(s.replace(/\s+/g, ''))
    const out = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
    return out
  } catch { return new Uint8Array(0) }
}

// A FLAC PICTURE block body (also what Ogg's METADATA_BLOCK_PICTURE carries) -> Blob, or null.
function flacPicture (body) {
  let o = 4
  if (o + 4 > body.length) return null
  const ml = be32(body, o); o += 4
  if (o + ml + 4 > body.length) return null
  const mime = new TextDecoder().decode(body.subarray(o, o + ml)); o += ml
  const dl = be32(body, o); o += 4 + dl + 16
  if (o + 4 > body.length) return null
  const pl = be32(body, o); o += 4
  if (!pl || o + pl > body.length) return null
  return new Blob([body.slice(o, o + pl)], { type: mime || 'image/jpeg' })
}

/**
 * FLAC metadata blocks -> { fields, dur?, picture? }, or null when it is not FLAC. `more`: the block
 * runs past the bytes given; read up to that offset and call again.
 */
export function parseFlac (b) {
  if (b[0] !== 0x66 || b[1] !== 0x4c || b[2] !== 0x61 || b[3] !== 0x43) return null
  const out = {}
  let p = 4
  for (;;) {
    // the bytes end inside the next block's header: more is needed to know what it is
    if (p + 4 > b.length) { out.more = p + 4; break }
    const last = b[p] & 0x80
    const type = b[p] & 0x7f
    const len = (b[p + 1] << 16) | (b[p + 2] << 8) | b[p + 3]
    const body = b.subarray(p + 4, p + 4 + len)
    if (body.length < len) { out.more = p + 4 + len; break }
    p += 4 + len
    if (type === 0 && len >= 18) {
      const rate = (body[10] << 12) | (body[11] << 4) | (body[12] >> 4)
      const total = (body[13] & 0x0f) * 4294967296 + be32(body, 14)
      if (rate > 0 && total > 0) out.dur = total / rate
    } else if (type === 4) vorbisComments(body, 0, out)
    else if (type === 6 && !out.picture) { const pic = flacPicture(body); if (pic) out.picture = pic }
    if (last) break
  }
  return out
}

// The first packet of a Vorbis or Opus stream (an Ogg file can open with a Skeleton stream instead).
const oggHead = pkt => String.fromCharCode(...pkt.subarray(0, 8)) === 'OpusHead' || (pkt[0] === 1 && String.fromCharCode(...pkt.subarray(1, 7)) === 'vorbis')

/**
 * The first Vorbis or Opus stream's second packet (the comment header) out of Ogg pages, or null when
 * it is not Ogg. { packet } when complete, { more: true } when the bytes end before it does.
 */
export function oggComments (b) {
  if (b[0] !== 0x4f || b[1] !== 0x67 || b[2] !== 0x67 || b[3] !== 0x53) return null
  let p = 0; let serial = null
  const skipped = new Set() // streams whose first packet is not Vorbis or Opus (Skeleton, Theora)
  const packets = []; let cur = []
  for (let pages = 0; pages < TAG_LIMITS.oggPages; pages++) {
    if (p + 27 > b.length) return { more: true }
    if (le32(b, p) !== 0x5367674f) return {} // lost sync: no comments to be had
    const n = b[p + 26]
    if (p + 27 + n > b.length) return { more: true }
    const s = le32(b, p + 14)
    if (serial === null && !skipped.has(s)) serial = s
    let d = p + 27 + n
    for (let i = 0; i < n; i++) {
      const l = b[p + 27 + i]
      const mine = s === serial
      if (mine) { if (d + l > b.length) return { more: true }; cur.push(b.subarray(d, d + l)) }
      d += l
      if (mine && l < 255) {
        const total = cur.reduce((t, c) => t + c.length, 0)
        const pkt = new Uint8Array(total); let o = 0
        for (const c of cur) { pkt.set(c, o); o += c.length }
        cur = []
        if (!packets.length && !oggHead(pkt)) { skipped.add(s); serial = null; continue }
        packets.push(pkt)
        if (packets.length === 2) return { packet: packets[1] }
      }
    }
    p = d
  }
  return {}
}

/** The comment packet -> fields (Vorbis: "\x03vorbis", Opus: "OpusTags"). */
export function parseOggComments (pkt) {
  const out = {}
  const head = String.fromCharCode(...pkt.subarray(0, 8))
  if (head === 'OpusTags') vorbisComments(pkt, 8, out)
  else if (head.slice(1, 7) === 'vorbis' && pkt[0] === 3) vorbisComments(pkt, 7, out)
  return out
}

const EXT = { mp3: 'id3', flac: 'flac', ogg: 'ogg', oga: 'ogg', opus: 'ogg', m4a: 'mp4', m4b: 'mp4', mp4: 'mp4', m4v: 'mp4', mov: 'mp4', mkv: 'mkv', mka: 'mkv', webm: 'mkv' }
/** Which reader a file name gets, or null for formats that carry nothing readable here. */
export const readerFor = name => EXT[String(name).split('.').pop().toLowerCase()] || null

const blobOf = (bytes, type = 'image/jpeg') => bytes?.length ? new Blob([bytes], { type }) : undefined

/**
 * Embedded tags + picture of a torrent file, or null when it has none readable. read(start, length)
 * defaults to the file's own stream and throws ShortRead when the peers are too slow, so a slow read
 * never passes for a file without tags. -> { title, artist, ..., dur?, w?, h?, picture?: Blob }
 */
export async function readTags (file, { read = fileReader(file) } = {}) {
  const kind = readerFor(file.name)
  if (!kind) return null
  const size = file.length
  if (kind === 'mp4' || kind === 'mkv') {
    const r = kind === 'mp4' ? await readMp4(read, size) : await mkvPeek(read, size)
    if (!r) return null
    if (r.picture) r.picture = blobOf(r.picture); else delete r.picture
    return r
  }
  if (kind === 'ogg') {
    let n = Math.min(size, TAG_LIMITS.oggFirst)
    let buf = await read(0, n)
    for (;;) {
      const r = oggComments(buf)
      if (!r) return null
      if (r.packet) return parseOggComments(r.packet)
      if (!r.more || n >= Math.min(size, TAG_LIMITS.ogg)) return {}
      const next = Math.min(size, TAG_LIMITS.ogg, n * 4)
      const tail = await read(n, next - n)
      const joined = new Uint8Array(n + tail.length); joined.set(buf); joined.set(tail, n)
      buf = joined; n = next
    }
  }
  const head = await read(0, 10)
  if (head.length < 10) return null
  if (head[0] === 0x49 && head[1] === 0x44 && head[2] === 0x33) {
    const end = 10 + syncsafe(head, 6)
    const r = parseId3(await read(0, Math.min(end, TAG_LIMITS.id3)))
    // FLAC with an ID3 tag in front is rare and not worth a second walk
    if (r && kind === 'id3') await withLength(r, read, end, size)
    return r
  }
  if (kind === 'id3') {
    const r = await withLength({}, read, 0, size)
    return r.dur ? r : null
  }
  if (kind !== 'flac') return null
  let n = Math.min(size, TAG_LIMITS.flacFirst)
  let buf = await read(0, n)
  // each pass reads to the end of the block that ran over, plus the next block's header
  for (let i = 0; ; i++) {
    const r = parseFlac(buf)
    if (!r) return null
    if (!r.more || r.more > TAG_LIMITS.flac || n >= size || i >= 16) { delete r.more; return r }
    const next = Math.min(size, r.more + 4)
    const tail = await read(n, next - n)
    const joined = new Uint8Array(n + tail.length); joined.set(buf); joined.set(tail, n)
    buf = joined; n = next
  }
}

// An MP3 says nothing of its length in its tags: read its first frames too. A cap reached here (a cover
// that took the file's allowance) costs the length, never the tags already read; slow peers still throw.
async function withLength (r, read, at, size) {
  if (at >= size) return r
  let b
  try { b = await read(at, Math.min(TAG_LIMITS.mp3, size - at)) } catch (err) { if (err?.name === 'PeekLimit') return r; throw err }
  const dur = mp3Duration(b, size - at)
  if (dur) r.dur = dur
  return r
}

// Shrink a picture blob into a small JPEG data-URL that is cheap to keep.
export async function thumbnail (source, size = 120, quality = 0.7) {
  try {
    if (tooLarge(new Uint8Array(await source.arrayBuffer()))) return null
    const bmp = await createImageBitmap(source)
    const s = Math.min(1, size / Math.max(bmp.width, bmp.height))
    const c = document.createElement('canvas')
    c.width = Math.max(1, Math.round(bmp.width * s)); c.height = Math.max(1, Math.round(bmp.height * s))
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height)
    bmp.close?.()
    return c.toDataURL('image/jpeg', quality)
  } catch { return null }
}
