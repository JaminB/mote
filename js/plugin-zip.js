// Zip archives for plugin packages: a reader that trusts nothing in the archive, and a writer for
// the deterministic zips the page builds itself (a package assembled from a repository, the author
// tool). Pure apart from DecompressionStream / CompressionStream, which browsers and Node both have.
//
// The reader works from the central directory and checks it against each local header. It refuses
// anything a plugin package has no use for, rather than trying to make sense of it: encryption,
// methods other than stored (0) and deflate (8), zip64, multi-disk archives, entries that overlap,
// names that could escape a directory. Sizes declared in the archive are only a claim: every entry is
// inflated under a hard budget and must come out exactly as long as declared, with the right CRC.

export const ZIP_LIMITS = {
  bytes: 2 * 1024 * 1024, // the archive itself
  entries: 200,
  unpacked: 8 * 1024 * 1024, // all entries together, as actually inflated
  nameLength: 200
}

const SIG_LOCAL = 0x04034b50
const SIG_CENTRAL = 0x02014b50
const SIG_END = 0x06054b50

const CRC_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()

export function crc32 (bytes) {
  let c = 0xffffffff
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

class ZipError extends Error {}
const fail = msg => { throw new ZipError(msg) }

/** Is this a safe relative entry name? (forward slashes, no '..', no absolute paths, no odd characters) */
export function safeName (name) {
  if (typeof name !== 'string' || !name || name.length > ZIP_LIMITS.nameLength) return false
  if (name.startsWith('/') || /^[A-Za-z]:/.test(name)) return false
  // no backslash, colon (drive letters, NTFS streams) or control characters: the bridge refuses them too
  if (/[\\:]/.test(name) || /[\x00-\x1f\x7f]/.test(name)) return false // eslint-disable-line no-control-regex
  const parts = name.split('/')
  return parts.every(p => p !== '' && p !== '.' && p !== '..')
}

// Inflate raw deflate data, stopping as soon as the output would pass `max` bytes (a zip bomb is
// caught after `max` bytes, not after the gigabytes it would expand to).
export const inflateRaw = (data, max) => inflateStream(new Blob([data]).stream(), max)

// The same for data that arrives in pieces (a ReadableStream of Uint8Arrays; bookzip.js). cut: the first
// `max` bytes are all that is wanted, so more is no fault and the rest is never inflated.
export async function inflateStream (source, max, { cut = false } = {}) {
  const reader = source.pipeThrough(new DecompressionStream('deflate-raw')).getReader()
  const chunks = []
  let n = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      n += value.length
      if (cut && n >= max) {
        reader.cancel().catch(() => {})
        chunks.push(value.subarray(0, value.length - (n - max)))
        n = max
        break
      }
      if (n > max) { reader.cancel().catch(() => {}); fail('an entry inflates to more than it declares') }
      chunks.push(value)
    }
  } catch (err) {
    if (err instanceof ZipError) throw err
    fail('an entry is not valid deflate data')
  }
  const out = new Uint8Array(n)
  let at = 0
  for (const c of chunks) { out.set(c, at); at += c.length }
  return out
}

/**
 * bytes: Uint8Array of a zip. -> { entries: Map(name -> Uint8Array) } or throws an Error whose
 * message is a plain-language reason. Directory entries ("dir/") are skipped.
 */
export async function readZip (bytes, limits = ZIP_LIMITS) {
  try {
    return await read(bytes, limits)
  } catch (err) {
    if (err instanceof ZipError) throw new Error(err.message, { cause: err })
    throw new Error('not a readable zip file', { cause: err })
  }
}

async function read (bytes, limits) {
  if (!(bytes instanceof Uint8Array)) fail('not a zip file')
  if (bytes.length > limits.bytes) fail(`the package is larger than ${limits.bytes / 1048576} MiB`)
  if (bytes.length < 22) fail('not a zip file')
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  // the end-of-central-directory record ends the file exactly: no archive comment, nothing after it
  // (the bridge's plugin store refuses the same, so whatever installs here can be mirrored there)
  const end = bytes.length - 22
  if (dv.getUint32(end, true) !== SIG_END) fail('not a zip file (or it has an archive comment or bytes after its end)')
  const disk = dv.getUint16(end + 4, true)
  const cdDisk = dv.getUint16(end + 6, true)
  const countDisk = dv.getUint16(end + 8, true)
  const count = dv.getUint16(end + 10, true)
  const cdSize = dv.getUint32(end + 12, true)
  const cdOffset = dv.getUint32(end + 16, true)
  if (disk !== 0 || cdDisk !== 0 || countDisk !== count) fail('multi-part zip files are not supported')
  if (count === 0xffff || cdOffset === 0xffffffff) fail('zip64 archives are not supported')
  if (count > limits.entries) fail(`the package has more than ${limits.entries} entries`)
  if (cdOffset + cdSize !== end) fail('the zip directory is damaged')

  const entries = new Map()
  const spans = []
  const seen = new Set() // names folded the way case-insensitive file systems see them
  const files = []
  const dirs = new Set()
  const fold = n => n.toLowerCase().replace(/\/$/, '')
  let lastLocal = -1
  let next = 0 // entries are packed from the first byte, one after another, up to the directory
  // (the bridge refuses bytes before the first entry and gaps between entries; so does this)
  const packed = (local, csize, name) => {
    if (local !== next) fail(local < next ? `"${name}" is out of order` : `the package has unexplained bytes before "${name}"`)
    if (local + 30 > cdOffset || dv.getUint32(local, true) !== SIG_LOCAL) fail(`"${name}" has a damaged header`)
    next = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true) + csize
  }
  let p = cdOffset
  let total = 0
  for (let k = 0; k < count; k++) {
    if (p + 46 > end || dv.getUint32(p, true) !== SIG_CENTRAL) fail('the zip directory is damaged')
    const flags = dv.getUint16(p + 8, true)
    const method = dv.getUint16(p + 10, true)
    const crc = dv.getUint32(p + 16, true)
    const csize = dv.getUint32(p + 20, true)
    const usize = dv.getUint32(p + 24, true)
    const nlen = dv.getUint16(p + 28, true)
    const xlen = dv.getUint16(p + 30, true)
    const clen = dv.getUint16(p + 32, true)
    const local = dv.getUint32(p + 42, true)
    if (p + 46 + nlen > end) fail('the zip directory is damaged')
    let name
    try { name = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(p + 46, p + 46 + nlen)) } catch { fail('an entry name is not valid text') }
    p += 46 + nlen + xlen + clen
    if (flags & 0x1 || flags & 0x40) fail(`"${name}" is encrypted`)
    if (seen.has(fold(name))) fail(`"${name}" appears twice (names differing only in case or a trailing / count as one)`)
    seen.add(fold(name))
    const parts = fold(name).split('/')
    for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join('/'))
    if (name.endsWith('/') && usize === 0) { if (!safeName(name.slice(0, -1))) fail(`unsafe entry name "${name}"`); dirs.add(fold(name)); packed(local, csize, name); continue }
    packed(local, csize, name)
    if (!safeName(name)) fail(`unsafe entry name "${name}"`)
    files.push(name)
    if (method !== 0 && method !== 8) fail(`"${name}" uses a compression method other than stored or deflate`)
    if (csize === 0xffffffff || usize === 0xffffffff) fail('zip64 archives are not supported')
    total += usize
    if (total > limits.unpacked) fail(`the package unpacks to more than ${limits.unpacked / 1048576} MiB`)
    // the local header must agree with the directory, and the data must lie before the directory
    if (local + 30 > cdOffset || dv.getUint32(local, true) !== SIG_LOCAL) fail(`"${name}" has a damaged header`)
    const lnlen = dv.getUint16(local + 26, true)
    const lxlen = dv.getUint16(local + 28, true)
    const lname = bytes.subarray(local + 30, local + 30 + lnlen)
    if (lnlen !== nlen || new TextDecoder().decode(lname) !== name) fail(`"${name}" has a damaged header`)
    // flags, method, checksum and sizes exactly as in the directory (so no data descriptors), and
    // entries stored in directory order
    if (dv.getUint16(local + 6, true) !== flags || dv.getUint16(local + 8, true) !== method || dv.getUint32(local + 14, true) !== crc ||
      dv.getUint32(local + 18, true) !== csize || dv.getUint32(local + 22, true) !== usize) fail(`"${name}" has a local header that disagrees with the directory`)
    if (local <= lastLocal) fail(`"${name}" is out of order`)
    lastLocal = local
    const start = local + 30 + lnlen + lxlen
    const stop = start + csize
    if (stop > cdOffset) fail(`"${name}" runs past the end of the data`)
    spans.push([local, stop, name])
    const raw = bytes.subarray(start, stop)
    let data
    if (method === 0) {
      if (csize !== usize) fail(`"${name}" declares two different sizes`)
      data = raw.slice()
    } else {
      data = await inflateRaw(raw, usize)
    }
    if (data.length !== usize) fail(`"${name}" is not the size it declares`)
    if (crc32(data) !== crc) fail(`"${name}" is damaged (checksum)`)
    entries.set(name, data)
  }
  if (next !== cdOffset) fail('the package has unexplained bytes before its directory')
  // two entries sharing bytes is how some zip bombs and polyglots are built
  spans.sort((a, b) => a[0] - b[0])
  for (let i = 1; i < spans.length; i++) if (spans[i][0] < spans[i - 1][1]) fail(`"${spans[i][2]}" overlaps another entry`)
  for (const f of files) if (dirs.has(fold(f))) fail(`"${f}" is both a file and a folder`)
  return { entries }
}

/**
 * files: Map or [[name, Uint8Array]]. -> Uint8Array of a zip with the entries in name order,
 * stored or deflated (whichever is smaller), with a fixed timestamp: the same files always give the
 * same bytes, so the same package always has the same SHA-256.
 */
export async function writeZip (files, { deflate = true } = {}) {
  const list = [...(files instanceof Map ? files : new Map(files))].sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)
  const te = new TextEncoder()
  const locals = []
  const centrals = []
  let offset = 0
  for (const [name, data] of list) {
    if (!safeName(name)) throw new Error(`unsafe entry name "${name}"`)
    const nb = te.encode(name)
    const crc = crc32(data)
    let body = data
    let method = 0
    if (deflate && data.length > 64) {
      const z = await deflateRaw(data)
      if (z.length < data.length) { body = z; method = 8 }
    }
    const lh = new Uint8Array(30 + nb.length)
    const lv = new DataView(lh.buffer)
    lv.setUint32(0, SIG_LOCAL, true)
    lv.setUint16(4, 20, true)
    lv.setUint16(6, 0x0800, true) // names are UTF-8
    lv.setUint16(8, method, true)
    lv.setUint16(10, 0, true) // 00:00
    lv.setUint16(12, 0x21, true) // 1980-01-01
    lv.setUint32(14, crc, true)
    lv.setUint32(18, body.length, true)
    lv.setUint32(22, data.length, true)
    lv.setUint16(26, nb.length, true)
    lh.set(nb, 30)
    const ch = new Uint8Array(46 + nb.length)
    const cv = new DataView(ch.buffer)
    cv.setUint32(0, SIG_CENTRAL, true)
    cv.setUint16(4, 20, true)
    cv.setUint16(6, 20, true)
    cv.setUint16(8, 0x0800, true)
    cv.setUint16(10, method, true)
    cv.setUint16(14, 0x21, true)
    cv.setUint32(16, crc, true)
    cv.setUint32(20, body.length, true)
    cv.setUint32(24, data.length, true)
    cv.setUint16(28, nb.length, true)
    cv.setUint32(42, offset, true)
    ch.set(nb, 46)
    locals.push(lh, body)
    centrals.push(ch)
    offset += lh.length + body.length
  }
  const cdSize = centrals.reduce((n, c) => n + c.length, 0)
  const eocd = new Uint8Array(22)
  const ev = new DataView(eocd.buffer)
  ev.setUint32(0, SIG_END, true)
  ev.setUint16(8, list.length, true)
  ev.setUint16(10, list.length, true)
  ev.setUint32(12, cdSize, true)
  ev.setUint32(16, offset, true)
  const out = new Uint8Array(offset + cdSize + 22)
  let at = 0
  for (const part of [...locals, ...centrals, eocd]) { out.set(part, at); at += part.length }
  return out
}

async function deflateRaw (data) {
  const buf = await new Response(new Blob([data]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer()
  return new Uint8Array(buf)
}
