// Just enough ISO-BMFF (MP4 / M4A / M4B / M4V / MOV) to learn what a file is without playing it: the
// iTunes tags and cover in moov/udta/meta/ilst, the running time (mvhd) and the picture size (tkhd).
//
// read(start, length) -> Promise<Uint8Array> is the only I/O. The moov box can sit at the head or the
// tail of the file, and in a long audiobook it is mostly sample tables (megabytes), so a large moov is
// walked by its children's headers and only the small boxes that matter are read.

export const MP4_LIMITS = {
  topBoxes: 32, // top-level boxes stepped over looking for moov
  children: 256, // children of moov walked by header
  wholeMoov: 1 << 20, // a moov this small is read in one go
  udta: 4 << 20, // most bytes read for the tags + cover
  marks: 255, // chapter marks (the count is one byte)
  markTitle: 80
}

const be32 = (b, o) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0
const be64 = (b, o) => be32(b, o) * 4294967296 + be32(b, o + 4)
const latin1 = (b, o, n) => String.fromCharCode(...b.subarray(o, o + n))
const TYPE = /^[\x20-\x7e\xa9]{4}$/ // four printable characters (© is 0xa9 in tag names)
const FIRST = new Set(['ftyp', 'moov', 'mdat', 'wide', 'free', 'skip', 'pnot'])
const num = v => parseInt(v, 10) || undefined

/** A box header at o in b: { type, size (whole box; null = to the end), len (header bytes) }, or null. */
export function boxHeader (b, o = 0) {
  if (o + 8 > b.length) return null
  const type = latin1(b, o + 4, 4)
  if (!TYPE.test(type)) return null
  let size = be32(b, o)
  let len = 8
  if (size === 1) {
    if (o + 16 > b.length) return null
    size = be64(b, o + 8); len = 16
  } else if (size === 0) size = null
  if (size !== null && size < len) return null
  return { type, size, len }
}

/** Children of a box body held in memory: [{ type, data }]. Stops quietly at the first malformed one. */
export function boxes (body) {
  const out = []
  let o = 0
  while (o + 8 <= body.length && out.length < 4096) {
    const h = boxHeader(body, o)
    if (!h) break
    const end = h.size === null ? body.length : o + h.size
    if (end > body.length) break
    out.push({ type: h.type, data: body.subarray(o + h.len, end) })
    o = end
  }
  return out
}

const find = (body, type) => boxes(body).find(x => x.type === type)?.data

// iTunes-style meta is a full box (4 bytes of version/flags before its children); QuickTime's is not.
function metaChildren (data) {
  const skip = data.length >= 8 && latin1(data, 4, 4) === 'hdlr' ? 0 : 4
  return boxes(data.subarray(skip))
}

const ILST = { '\xa9nam': 'title', '\xa9ART': 'artist', aART: 'albumArtist', '\xa9alb': 'album', '\xa9day': 'year', '\xa9gen': 'genre', trkn: 'track', disk: 'disc', cpil: 'comp', covr: 'picture' }

/** The ilst body -> tag fields; picture as raw bytes (the caller checks what they are). */
export function parseIlst (body) {
  const out = {}
  for (const item of boxes(body)) {
    const k = ILST[item.type]
    if (!k) continue
    const data = boxes(item.data).find(x => x.type === 'data')?.data
    if (!data || data.length < 8) continue
    const kind = be32(data, 0) & 0xffffff
    const v = data.subarray(8)
    if (k === 'picture') { if (!out.picture && v.length) out.picture = v; continue }
    if (k === 'track' || k === 'disc') { if (v.length >= 4) { const n = (v[2] << 8) | v[3]; if (n > 0) out[k] = n } continue }
    if (k === 'comp') { if (v.length && v[v.length - 1] === 1) out.comp = true; continue }
    if (kind !== 1 && kind !== 2) continue
    const s = new TextDecoder(kind === 2 ? 'utf-16be' : 'utf-8').decode(v).replace(/\0+$/, '').trim()
    if (!s) continue
    out[k] = k === 'year' ? num(s) : s
    if (out[k] === undefined) delete out[k]
  }
  return out
}

/** mvhd body -> seconds, or undefined. */
export function parseMvhd (b) {
  if (b.length < 20) return undefined
  const v1 = b[0] === 1
  if (v1 && b.length < 32) return undefined
  const scale = be32(b, v1 ? 20 : 12)
  const dur = v1 ? be64(b, 24) : be32(b, 16)
  const s = scale ? dur / scale : 0
  return s > 0 && Number.isFinite(s) ? s : undefined
}

/** Chapter marks [[seconds, title]] with everything doubtful left out: in order, bounded, plain titles. */
export function cleanMarks (list) {
  const out = []
  for (const m of Array.isArray(list) ? list.slice(0, MP4_LIMITS.marks) : []) {
    if (!Array.isArray(m) || !(m[0] >= 0 && m[0] < 1e6) || (out.length && m[0] <= out.at(-1)[0])) continue
    // eslint-disable-next-line no-control-regex
    const title = typeof m[1] === 'string' ? m[1].slice(0, 400).replace(/[\x00-\x20\x7f]+/g, ' ').trim().slice(0, MP4_LIMITS.markTitle) : ''
    out.push([Math.round(m[0] * 10) / 10, title])
  }
  return out
}

/**
 * chpl body (Nero chapters, what ffmpeg and most audiobook tools write in moov/udta) -> [[seconds, title]]:
 * version and flags, four more bytes in version 1, a count, then a start in 100 ns units and a short title each.
 */
export function parseChpl (b) {
  const out = []
  let o = b[0] ? 8 : 4
  const count = b[o++] || 0
  while (out.length < count && o + 9 <= b.length) {
    const n = b[o + 8]
    if (o + 9 + n > b.length) break
    out.push([be64(b, o) / 1e7, new TextDecoder().decode(b.subarray(o + 9, o + 9 + n))])
    o += 9 + n
  }
  return cleanMarks(out)
}

/** tkhd body -> { w, h } of a picture track, or null (audio tracks are 0 x 0). */
export function parseTkhd (b) {
  const at = b[0] === 1 ? 88 : 76
  if (b.length < at + 8) return null
  const w = be32(b, at) >>> 16
  const h = be32(b, at + 4) >>> 16
  return w > 0 && h > 0 ? { w, h } : null
}

function fromMoovChildren (kids, out) {
  for (const k of kids) {
    if (k.type === 'mvhd') { const d = parseMvhd(k.data); if (d) out.dur = d } else if (k.type === 'trak') { const t = find(k.data, 'tkhd'); const wh = t && parseTkhd(t); if (wh && wh.w * wh.h > (out.w || 0) * (out.h || 0)) Object.assign(out, wh) } else if (k.type === 'udta' || k.type === 'meta') {
      const chpl = k.type === 'udta' && find(k.data, 'chpl')
      const marks = chpl ? parseChpl(chpl) : []
      if (marks.length && !out.chapters) out.chapters = marks
      const meta = k.type === 'meta' ? k.data : find(k.data, 'meta')
      const ilst = meta && metaChildren(meta).find(x => x.type === 'ilst')?.data
      if (ilst) for (const [key, v] of Object.entries(parseIlst(ilst))) if (out[key] === undefined) out[key] = v
    }
  }
  return out
}

/**
 * Read an MP4 family file. -> { title, artist, album, albumArtist, track, disc, year, genre, comp,
 * dur, w, h, chapters: [[seconds, title]], picture: Uint8Array } (only what was found), or null when it is not MP4 or has no moov
 * within reach. Throws whatever read throws (a short read must not pass for a file without tags).
 */
export async function readMp4 (read, size) {
  let off = 0; let moov = null
  for (let i = 0; i < MP4_LIMITS.topBoxes && off + 8 <= size; i++) {
    const h = boxHeader(await read(off, Math.min(16, size - off)), 0)
    if (!h) return null
    if (i === 0 && !FIRST.has(h.type)) return null
    const boxSize = h.size === null ? size - off : h.size
    if (h.type === 'moov') { moov = { at: off, len: h.len, size: Math.min(boxSize, size - off) }; break }
    off += boxSize
  }
  if (!moov) return null
  const bodyAt = moov.at + moov.len
  const bodyLen = moov.size - moov.len
  if (bodyLen <= MP4_LIMITS.wholeMoov) return fromMoovChildren(boxes(await read(bodyAt, bodyLen)), {})
  // a big moov: step over the sample tables, read only the boxes that matter
  const kids = []
  let o = 0
  for (let i = 0; i < MP4_LIMITS.children && o + 8 <= bodyLen; i++) {
    const h = boxHeader(await read(bodyAt + o, Math.min(16, bodyLen - o)), 0)
    if (!h) break
    const n = h.size === null ? bodyLen - o : Math.min(h.size, bodyLen - o)
    if (h.type === 'mvhd' && n <= 256) kids.push({ type: 'mvhd', data: await read(bodyAt + o + h.len, n - h.len) })
    else if (h.type === 'trak') {
      // tkhd comes first in a trak
      const t = boxHeader(await read(bodyAt + o + h.len, Math.min(16, n - h.len)), 0)
      if (t && t.type === 'tkhd' && t.size !== null && t.size <= 128) kids.push({ type: 'trak', data: await read(bodyAt + o + h.len, t.size) })
    } else if ((h.type === 'udta' || h.type === 'meta') && n <= MP4_LIMITS.udta) kids.push({ type: h.type, data: await read(bodyAt + o + h.len, n - h.len) })
    o += n
  }
  return fromMoovChildren(kids, {})
}
