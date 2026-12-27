// Just enough Matroska (MKV / WebM) to find where a moment lives in the file.
//
// "Fix audio" must hand ffmpeg the audio around the playhead. Copying a multi-GB file first takes
// minutes, so instead we read the file's own index (Cues: time -> cluster byte offset) and fetch
// only the header plus the clusters that cover the wanted seconds.
//
// read(start, length) -> Promise<Uint8Array> is the only I/O; everything else is pure.

const ID = { EBML: 0x1a45dfa3, SEGMENT: 0x18538067, SEEKHEAD: 0x114d9b74, SEEK: 0x4dbb, SEEKID: 0x53ab, SEEKPOS: 0x53ac, INFO: 0x1549a966, SCALE: 0x2ad7b1, DURATION: 0x4489, CLUSTER: 0x1f43b675, CLUSTERTIME: 0xe7, CUES: 0x1c53bb6b, CUEPOINT: 0xbb, CUETIME: 0xb3, CUETRACKPOS: 0xb7, CUECLUSTERPOS: 0xf1 }
const MAX_LEVEL1 = 400 // level-1 elements to step over before the first cluster (attachments, tags...)
export const MAX_SLICE = 256 * 1024 * 1024 // most bytes worth fetching for one chunk of audio
const PEEK_WAIT = 1000 // ms that look may take: its bytes can be in a piece that is not there yet
const PEEK_CLUSTER = 64 // bytes that hold a cluster's own time (first in it, or after a checksum)
const END_MARGIN = 0.25 // s past the wanted end the next cluster must begin at
const MAX_BODY = 48 * 1024 * 1024 // refuse absurd SeekHead / Info / Cues sizes

/** Element header at offset o: { id, size (-1 = unknown), len (header bytes) }, or null if bytes run out. */
export function readHeader (b, o = 0) {
  const first = b[o]
  if (first === undefined || first === 0) return null
  let idLen = 1
  while (idLen <= 4 && !(first & (0x80 >> (idLen - 1)))) idLen++
  if (idLen > 4 || o + idLen >= b.length) return null
  let id = 0
  for (let i = 0; i < idLen; i++) id = id * 256 + b[o + i]
  const s0 = b[o + idLen]
  if (s0 === 0) return null
  let sLen = 1
  while (sLen <= 8 && !(s0 & (0x80 >> (sLen - 1)))) sLen++
  if (sLen > 8 || o + idLen + sLen > b.length) return null
  let size = s0 & (0xff >> sLen)
  let allOnes = size === (0xff >> sLen)
  for (let i = 1; i < sLen; i++) { const v = b[o + idLen + i]; if (v !== 0xff) allOnes = false; size = size * 256 + v }
  return { id, size: allOnes ? -1 : size, len: idLen + sLen }
}

export function readUint (b) { let n = 0; for (const v of b) n = n * 256 + v; return n }
export function readFloat (b) {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength)
  return b.byteLength === 4 ? dv.getFloat32(0) : b.byteLength === 8 ? dv.getFloat64(0) : NaN
}

/** Direct children of a master element's body: [{ id, data }]. Stops quietly at the first malformed child. */
export function children (body) {
  const out = []
  let o = 0
  while (o < body.length) {
    const h = readHeader(body, o)
    if (!h || h.size < 0 || o + h.len + h.size > body.length) break
    out.push({ id: h.id, data: body.subarray(o + h.len, o + h.len + h.size) })
    o += h.len + h.size
  }
  return out
}

export function parseCues (body, segStart, scale) {
  const cues = []
  for (const cp of children(body)) {
    if (cp.id !== ID.CUEPOINT) continue
    let t = null; let pos = null
    for (const c of children(cp.data)) {
      if (c.id === ID.CUETIME) t = readUint(c.data)
      else if (c.id === ID.CUETRACKPOS && pos === null) {
        const p = children(c.data).find(x => x.id === ID.CUECLUSTERPOS)
        if (p) pos = readUint(p.data)
      }
    }
    if (t !== null && pos !== null) cues.push({ t: t * scale / 1e9, pos: segStart + pos })
  }
  cues.sort((a, b) => a.pos - b.pos || a.t - b.t)
  return cues.filter((c, i) => i === 0 || c.pos !== cues[i - 1].pos) // one entry per cluster: its earliest time
}

/**
 * Index a Matroska file. Returns null when it is not Matroska or has no usable Cues (the caller
 * then falls back to another way of feeding ffmpeg).
 * -> { head, dataEnd, scale (ns per tick), cues: [{ t seconds, pos bytes }], duration seconds | null, start seconds }
 *    start = timestamp of the first cluster. Players show the film from 0, so add it to player time
 *    to get a timestamp in the file.
 *    head = offset of the first cluster: bytes [0, head) are the header ffmpeg needs.
 */
export async function indexMkv (read, size) {
  const top = await read(0, 64)
  const ebml = readHeader(top, 0)
  if (!ebml || ebml.id !== ID.EBML || ebml.size < 0) return null
  const segAt = ebml.len + ebml.size
  const segBytes = segAt + 12 <= top.length ? top.subarray(segAt) : await read(segAt, 12)
  const seg = readHeader(segBytes, 0)
  if (!seg || seg.id !== ID.SEGMENT) return null
  const segStart = segAt + seg.len

  let off = segStart; let cuesAt = null; let head = null; let scale = 1e6; let duration = null
  for (let i = 0; i < MAX_LEVEL1 && off < size; i++) {
    const h = readHeader(await read(off, 12), 0)
    if (!h) return null
    if (h.id === ID.CLUSTER) { head = off; break }
    if (h.size < 0 || h.size > size) return null
    if (h.id === ID.CUES) cuesAt = off
    else if ((h.id === ID.SEEKHEAD || h.id === ID.INFO) && h.size <= MAX_BODY) {
      const body = await read(off + h.len, h.size)
      if (body.length !== h.size) return null // a short read must not pass for a small header
      const kids = children(body)
      if (h.id === ID.INFO) {
        for (const k of kids) { if (k.id === ID.SCALE) scale = readUint(k.data) || scale; else if (k.id === ID.DURATION) duration = readFloat(k.data) }
      } else {
        for (const s of kids) {
          if (s.id !== ID.SEEK) continue
          const e = children(s.data)
          const sid = e.find(x => x.id === ID.SEEKID); const sp = e.find(x => x.id === ID.SEEKPOS)
          if (sid && sp && readUint(sid.data) === ID.CUES) cuesAt = segStart + readUint(sp.data)
        }
      }
    }
    off += h.len + h.size
  }
  if (head === null || cuesAt === null || cuesAt >= size) return null

  const ch = readHeader(await read(cuesAt, 12), 0)
  if (!ch || ch.id !== ID.CUES || ch.size <= 0 || ch.size > MAX_BODY) return null
  const cueBody = await read(cuesAt + ch.len, ch.size)
  if (cueBody.length !== ch.size) return null // a partial table would silently lose the end of the file
  const cues = parseCues(cueBody, segStart, scale).filter(c => c.pos >= head && c.pos < size)
  if (cues.length < 2) return null
  return {
    head,
    dataEnd: cuesAt > head ? cuesAt : size, // Cues written after the clusters mark where they end
    scale,
    cues,
    start: cues[0].pos === head ? cues[0].t : 0,
    duration: Number.isFinite(duration) && duration > 0 ? duration * scale / 1e9 : null
  }
}

/**
 * Byte range [start, end) of whole clusters that holds every audio packet for seconds [t0, t1).
 * Cues usually index video keyframes, and muxers interleave audio a little either side of them,
 * so take `lead` seconds before and `tail` seconds after.
 */
export function clusterRange (index, t0, t1, lead = 0.5, tail = 1) {
  const { cues, head, dataEnd } = index
  let a = -1
  for (let i = 0; i < cues.length && cues[i].t <= t0 - lead; i++) a = i
  const start = a < 0 ? head : cues[a].pos
  let end = dataEnd
  for (let i = a + 1; i < cues.length; i++) if (cues[i].t >= t1 + tail && cues[i].pos > start) { end = cues[i].pos; break }
  return { start, end }
}

function joined (parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let o = 0
  for (const p of parts) { out.set(p, o); o += p.length }
  return out
}

/** When the cluster at the start of b begins, in seconds of the file: null when that cannot be read there. */
function clusterTime (b, scale) {
  const h = readHeader(b, 0)
  if (h?.id !== ID.CLUSTER) return null
  const t = children(b.subarray(h.len)).find(c => c.id === ID.CLUSTERTIME)
  return t ? readUint(t.data) * scale / 1e9 : null
}

/**
 * Cuts the file for the converter (fixaudio.js), like asfSlicer: `header()` and `body(t0, t1)` -> the
 * clusters around t0..t1. A cue is a keyframe's time and its cluster may begin seconds before it, so the cluster
 * after the slice is asked when it begins, and while that is too early the slice goes on to the next cue. No answer in
 * time: the slice ends at the cue. read(start, length, { signal, onBytes, ms }) must return exactly that many bytes
 * (audioguard.js exactReader), or throw; after ms at the latest.
 * body's options: signal drops the read, onBytes(got, total) follows it (total grows when the slice goes on), tail
 * as for clusterRange. reach(t): the byte up to which a slice until t is read.
 */
export function mkvSlicer (index, read) {
  const peek = (at, n, signal) => read(at, n, { signal, ms: PEEK_WAIT }).catch(e => { if (e.name === 'AbortError') throw e; return new Uint8Array(0) })
  let top = -Infinity
  const until = index.cues.map(c => (top = Math.max(top, c.t))) // never falls, so it can be searched
  return {
    head: index.head,
    start: index.start || 0,
    duration: index.duration,
    until: index.cues[index.cues.length - 1].t - (index.start || 0), // the film goes on at least this long
    header: options => read(0, index.head, options),
    reach (t, tail = 1) {
      let a = 0; let b = until.length
      while (a < b) { const m = (a + b) >> 1; if (until[m] >= t + tail) b = m; else a = m + 1 }
      return index.cues[a]?.pos ?? index.dataEnd
    },
    async body (t0, t1, { signal, onBytes, tail } = {}) {
      const { cues, dataEnd, scale = 1e6 } = index
      const { start, end } = clusterRange(index, t0, t1, undefined, tail)
      if (end - start > MAX_SLICE) throw new Error('this file\'s index is too coarse to convert in place')
      const parts = []
      for (let from = start, to = end; ;) {
        parts.push(await read(from, to - from, { signal, onBytes: onBytes && (n => onBytes(from - start + n, to - start)) }))
        const next = to < dataEnd ? clusterTime(await peek(to, Math.min(PEEK_CLUSTER, dataEnd - to), signal), scale) : null
        if (next === null || next >= t1 + END_MARGIN) break
        from = to
        to = cues.find(c => c.pos > from)?.pos ?? dataEnd
        if (to - start > MAX_SLICE) break
      }
      return parts.length > 1 ? joined(parts) : parts[0]
    }
  }
}

/** Size in bytes of the largest clusterRange any `chunk`-second slice of the file needs. */
export function largestRange (index, chunk) {
  const { cues } = index
  const from = index.start || 0
  const last = Math.max(cues[cues.length - 1].t, from + (index.duration || 0))
  let max = 0
  for (let t = from; t <= last; t += chunk) {
    const r = clusterRange(index, t, t + chunk)
    max = Math.max(max, r.end - r.start)
  }
  return max
}

/* ------------------------------------------------------------------ peek */

// What a library tile can show without playing the file: running time, picture size, title and an
// attached cover (mkvmerge's cover.jpg / small_cover.jpg). Attachments are often fonts of tens of MB,
// so only their small leading fields are read, and the data of the one picture chosen.
const P = { TRACKS: 0x1654ae6b, ATTACH: 0x1941a469, TITLE: 0x7ba9, ENTRY: 0xae, TYPE: 0x83, VIDEO: 0xe0, PW: 0xb0, PH: 0xba, CODEC: 0x86, FILE: 0x61a7, FNAME: 0x466e, FMIME: 0x4660, FDATA: 0x465c }
export const MAX_TRACKS = 4 << 20 // most bytes of track descriptions worth reading for their codecs
export const PEEK_LIMITS = { level1: 64, info: 64 * 1024, tracks: 256 * 1024, files: 64, fileHead: 4096, picture: 4 << 20 }
const COVER_RANK = ['cover', 'poster', 'folder', 'cover_land', 'small_cover']
const IMAGE_NAME = /\.(?:jpe?g|png|webp)$/i
const utf8 = b => new TextDecoder().decode(Uint8Array.from(b)).replace(/\0+$/, '').trim()

// Headers of the children in a buffer that may end inside the last one: [{ id, at (body offset), size }].
function headers (b) {
  const out = []
  let o = 0
  while (o < b.length && out.length < 64) {
    const h = readHeader(b, o)
    if (!h || h.size < 0) break
    out.push({ id: h.id, at: o + h.len, size: h.size })
    o += h.len + h.size
  }
  return out
}

/**
 * The codec of every audio track, from the header alone: ['A_EAC3', ...], [] for a file without sound. null when
 * the header does not say it for certain (not Matroska, tracks after the clusters, anything missing or cut off).
 * Throws whatever read throws.
 */
export async function audioCodecs (read, size) {
  const top = await read(0, Math.min(64, size))
  const ebml = readHeader(top, 0)
  if (!ebml || ebml.id !== ID.EBML || ebml.size < 0) return null
  let off = ebml.len + ebml.size
  const seg = readHeader(await read(off, 12), 0)
  if (!seg || seg.id !== ID.SEGMENT) return null
  off += seg.len
  for (let i = 0; i < PEEK_LIMITS.level1 && off < size; i++) {
    const h = readHeader(await read(off, 12), 0)
    if (!h || h.size < 0 || h.id === ID.CLUSTER) return null
    if (h.id !== P.TRACKS) { off += h.len + h.size; continue }
    if (h.size > MAX_TRACKS) return null
    const body = await read(off + h.len, h.size)
    const tracks = wholeChildren(body)
    if (body.length !== h.size || !tracks) return null
    const out = []
    for (const t of tracks) {
      if (t.id !== P.ENTRY) continue
      const kids = wholeChildren(t.data)
      const type = kids?.find(x => x.id === P.TYPE)
      if (!type) return null
      if (readUint(type.data) === 2) out.push(utf8(kids.find(x => x.id === P.CODEC)?.data || []))
    }
    return out
  }
  return null
}
// children(), or null when a malformed one hides what follows it
function wholeChildren (body) {
  const list = children(body)
  const end = list.length ? list[list.length - 1].data : null
  return (end ? end.byteOffset + end.length : body.byteOffset) === body.byteOffset + body.length ? list : null
}

/** Which of an MKV's attachments to show: an image, cover names first. [{ name, mime }] -> index or -1 */
export function pickCover (files) {
  let best = -1; let rank = Infinity
  files.forEach((f, i) => {
    if (!/^image\/(?:jpeg|png|webp)$/i.test(f.mime || '') && !IMAGE_NAME.test(f.name || '')) return
    const stem = String(f.name || '').toLowerCase().replace(/\.[a-z0-9]+$/, '')
    const at = COVER_RANK.indexOf(stem)
    const r = at < 0 ? COVER_RANK.length : at
    if (r < rank) { rank = r; best = i }
  })
  return best
}

/**
 * -> { title, dur, w, h, picture: Uint8Array } (what was found), or null when it is not Matroska.
 * Throws whatever read throws.
 */
export async function mkvPeek (read, size) {
  const top = await read(0, Math.min(64, size))
  const ebml = readHeader(top, 0)
  if (!ebml || ebml.id !== ID.EBML || ebml.size < 0) return null
  const segAt = ebml.len + ebml.size
  if (segAt + 12 > size) return null
  const seg = readHeader(await read(segAt, 12), 0)
  if (!seg || seg.id !== ID.SEGMENT) return null
  const segStart = segAt + seg.len
  const at = new Map() // level-1 id -> offset
  const out = {}
  let off = segStart
  for (let i = 0; i < PEEK_LIMITS.level1 && off + 2 < size; i++) {
    const h = readHeader(await read(off, Math.min(12, size - off)), 0)
    if (!h || h.size < 0) break
    if (!at.has(h.id)) at.set(h.id, off)
    if (h.id === ID.CLUSTER) break
    if (h.id === ID.SEEKHEAD && h.size <= PEEK_LIMITS.info) {
      for (const s of children(await read(off + h.len, h.size))) {
        if (s.id !== ID.SEEK) continue
        const e = children(s.data)
        const sid = e.find(x => x.id === ID.SEEKID); const sp = e.find(x => x.id === ID.SEEKPOS)
        if (sid && sp) { const id = readUint(sid.data); if (!at.has(id)) at.set(id, segStart + readUint(sp.data)) }
      }
    }
    off += h.len + h.size
  }
  const body = async (id, max) => {
    const o = at.get(id)
    if (o == null || o + 2 >= size) return null
    const h = readHeader(await read(o, Math.min(12, size - o)), 0)
    if (!h || h.id !== id || h.size < 0) return null
    return { at: o + h.len, size: h.size, data: h.size <= max ? await read(o + h.len, h.size) : null }
  }
  const info = await body(ID.INFO, PEEK_LIMITS.info)
  if (info?.data) {
    let scale = 1e6; let d = null
    for (const k of children(info.data)) {
      if (k.id === ID.SCALE) scale = readUint(k.data) || scale
      else if (k.id === ID.DURATION) d = readFloat(k.data)
      else if (k.id === P.TITLE) { const t = utf8(k.data); if (t) out.title = t }
    }
    if (Number.isFinite(d) && d > 0) out.dur = d * scale / 1e9
  }
  const tracks = await body(P.TRACKS, PEEK_LIMITS.tracks)
  for (const t of tracks?.data ? children(tracks.data) : []) {
    if (t.id !== P.ENTRY) continue
    const kids = children(t.data)
    if (readUint(kids.find(x => x.id === P.TYPE)?.data || []) !== 1) continue
    const v = kids.find(x => x.id === P.VIDEO)
    const vk = v ? children(v.data) : []
    const w = readUint(vk.find(x => x.id === P.PW)?.data || []); const h = readUint(vk.find(x => x.id === P.PH)?.data || [])
    if (w > 0 && h > 0 && w * h > (out.w || 0) * (out.h || 0)) { out.w = w; out.h = h }
  }
  const att = await body(P.ATTACH, 0) // only its header: the files are read one by one
  if (att) {
    const files = []
    let o = att.at
    const end = Math.min(att.at + att.size, size)
    for (let i = 0; i < PEEK_LIMITS.files && o + 2 < end; i++) {
      const h = readHeader(await read(o, Math.min(12, end - o)), 0)
      if (!h || h.size < 0) break
      if (h.id === P.FILE) {
        const head = await read(o + h.len, Math.min(h.size, PEEK_LIMITS.fileHead, end - o - h.len))
        const f = { name: '', mime: '', data: null }
        for (const c of headers(head)) {
          if (c.id === P.FNAME && c.at + c.size <= head.length) f.name = utf8(head.subarray(c.at, c.at + c.size))
          else if (c.id === P.FMIME && c.at + c.size <= head.length) f.mime = utf8(head.subarray(c.at, c.at + c.size))
          else if (c.id === P.FDATA) f.data = { at: o + h.len + c.at, size: c.size }
        }
        files.push(f)
      }
      o += h.len + h.size
    }
    const pick = files[pickCover(files)]
    if (pick?.data && pick.data.size > 0 && pick.data.size <= PEEK_LIMITS.picture && pick.data.at + pick.data.size <= size) out.picture = await read(pick.data.at, pick.data.size)
  }
  return out
}
