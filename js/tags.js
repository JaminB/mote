// Tiny embedded-tag readers (ID3v2 for MP3, Vorbis comments + pictures for FLAC).
// They only need the first couple of MB of a file, so they stream just that range.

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
 */
export async function readRange (file, start, end, timeoutMs = 20000, signal = null) {
  const aborted = () => Object.assign(new Error('aborted'), { name: 'AbortError' })
  if (signal?.aborted) throw aborted()
  end = Math.min(end, file.length - 1)
  if (end < start) return new Uint8Array(0)
  const reader = file.stream({ start, end }).getReader()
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

function parseId3 (b) {
  if (b[0] !== 0x49 || b[1] !== 0x44 || b[2] !== 0x33) return null
  const ver = b[3]
  const size = syncsafe(b, 6)
  const out = {}
  const idLen = ver === 2 ? 3 : 4
  const hdr = ver === 2 ? 6 : 10
  let p = 10
  const end = Math.min(b.length, 10 + size)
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

function parseFlac (b) {
  if (b[0] !== 0x66 || b[1] !== 0x4c || b[2] !== 0x61 || b[3] !== 0x43) return null
  const out = {}
  let p = 4
  while (p + 4 <= b.length) {
    const last = b[p] & 0x80
    const type = b[p] & 0x7f
    const len = (b[p + 1] << 16) | (b[p + 2] << 8) | b[p + 3]
    const body = b.subarray(p + 4, p + 4 + len)
    p += 4 + len
    if (body.length < len) break
    if (type === 4) {
      let o = 4 + le32(body, 0)
      const n = le32(body, o); o += 4
      for (let i = 0; i < n && o + 4 <= body.length; i++) {
        const l = le32(body, o); o += 4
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
      }
    } else if (type === 6 && !out.picture) {
      let o = 4
      const ml = be32(body, o); o += 4
      const mime = new TextDecoder().decode(body.subarray(o, o + ml)); o += ml
      const dl = be32(body, o); o += 4 + dl + 16
      const pl = be32(body, o); o += 4
      out.picture = new Blob([body.slice(o, o + pl)], { type: mime || 'image/jpeg' })
    }
    if (last) break
  }
  return out
}

export async function readTags (file) {
  const ext = file.name.split('.').pop().toLowerCase()
  if (ext !== 'mp3' && ext !== 'flac') return null
  const head = await readRange(file, 0, 9)
  if (head.length < 10) return null
  let want = 1 << 18
  if (head[0] === 0x49 && head[1] === 0x44) want = Math.min(10 + syncsafe(head, 6), 3 << 20)
  else if (ext === 'flac') want = 2 << 20
  const buf = await readRange(file, 0, want)
  return parseId3(buf) || parseFlac(buf)
}

// Shrink a picture blob into a small JPEG data-URL that is cheap to keep in localStorage.
export async function thumbnail (source, size = 120, quality = 0.7) {
  try {
    const bmp = await createImageBitmap(source)
    const s = Math.min(1, size / Math.max(bmp.width, bmp.height))
    const c = document.createElement('canvas')
    c.width = Math.max(1, Math.round(bmp.width * s)); c.height = Math.max(1, Math.round(bmp.height * s))
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height)
    return c.toDataURL('image/jpeg', quality)
  } catch { return null }
}
