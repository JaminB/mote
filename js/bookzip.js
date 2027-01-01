// A zip read by ranges, for books (an EPUB is a zip): its directory from the file's end, then one entry at
// a time, so a book of 100 MB is opened without being held. Nothing in the archive is trusted. Pure apart
// from DecompressionStream (plugin-zip.js, whose inflate and checksum are used here).
//
// Exports, exactly (others build on them):
//   BOOK_ZIP_LIMITS   { file, entries, directory, entry } in bytes, `entries` a count
//   BookError         Error with `code`: 'damaged'    not a zip, or one that is refused or contradicts itself
//                                        'too-large'  the file, or an entry, is over its cap
//                                        'missing'    no entry of that name
//                                        'locked'     the entry is encrypted in the zip
//                                        'incomplete' read() gave fewer bytes than asked
//                     (epub.js adds 'locked:adobe', 'locked:apple', 'locked:lcp', 'locked:other')
//   kindOfName(name)  'text' (all that Mote parses: chapters, style sheets, package files, SVG), 'picture',
//                     'font' or 'other', from the name's ending alone
//   openZip(read, size, limits?) -> Promise of a zip; read(start, length) -> Promise<Uint8Array>, size: the
//                     file's length. What read() throws comes through as it is, here and below.
//     zip.names             the files' names in the directory's order (folders are left out)
//     zip.has(name)         is there such a file
//     zip.info(name)        { size, packed, locked } as the directory claims, or null
//     zip.claims            { text, picture, font, other }: the sums of the claimed sizes by kindOfName
//     zip.locked            how many files are encrypted in the zip
//     zip.bytes(name, max?) -> Promise<Uint8Array>: the whole file, exactly as long as claimed and with the
//                           right checksum; over `max` (limits.entry when left out): 'too-large', unread
//     zip.head(name, n)     -> Promise<Uint8Array>: at most its first n bytes, and no more is inflated. The
//                           checksum is not looked at: for a picture's size, never for something kept.
//
// Names are keys, never paths: '../x' is a name like any other and leads nowhere. Refused for the whole
// file: zip64, more than one disk, methods other than stored and deflate, entries that overlap, one name
// twice, too many entries, too large a directory. Each entry's own header is compared with the directory
// when the entry is read (20,000 of them are not read ahead), so that refusal is the entry's alone.
import { crc32, inflateStream } from './plugin-zip.js'

const MiB = 1024 * 1024
export const BOOK_ZIP_LIMITS = { file: 1024 * MiB, entries: 20_000, directory: 8 * MiB, entry: 32 * MiB }

const SIG_LOCAL = 0x04034b50
const SIG_CENTRAL = 0x02014b50
const SIG_END = 0x06054b50
const SIG_END64 = 0x07064b50 // zip64's pointer, right before the end record
const END = 22
const TAIL = END + 0xffff + 20 // the end record with the longest comment, and zip64's pointer before it
const NONE = 0xffffffff // "the number is in the zip64 part"
const ENCRYPTED = 0x1 | 0x40 | 0x2000
const DESCRIPTOR = 0x8 // sizes and checksum follow the data; the local header may hold zeros
const CHUNK = 256 * 1024 // one read of the file
// What the inflater is given at once. Chrome inflates all it was given before anybody can stop it, and
// deflate grows at most 1032 times: this is 16 MiB past a cap at worst.
const FEED = 16 * 1024

export class BookError extends Error {
  constructor (code, message, options) {
    super(message, options)
    this.code = code
  }
}
const fail = (message, code = 'damaged', cause) => { throw new BookError(code, message, cause ? { cause } : undefined) }

const KINDS = [
  ['text', /\.(?:x?html?|xht|xml|opf|ncx|css|svg|smil)$/i],
  ['picture', /\.(?:jpe?g|jpe|png|gif|webp|avif|bmp|tiff?)$/i],
  ['font', /\.(?:ttf|otf|ttc|woff2?)$/i]
]
export const kindOfName = name => KINDS.find(([, re]) => re.test(name))?.[0] ?? 'other'

const view = b => new DataView(b.buffer, b.byteOffset, b.byteLength)
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
// A name that is no UTF-8 is read byte by byte, so that two such names stay two.
const nameOf = b => { try { return utf8.decode(b) } catch { return new TextDecoder('windows-1252').decode(b) } }

export async function openZip (read, size, limits = {}) {
  const L = { ...BOOK_ZIP_LIMITS, ...limits }
  if (!Number.isSafeInteger(size) || size < END) fail('not a zip file')
  if (size > L.file) fail(`the file is larger than ${L.file} bytes`, 'too-large')
  const get = async (start, length) => {
    const b = await read(start, length)
    if (!(b instanceof Uint8Array) || b.length < length) fail('the file could not be read to the end', 'incomplete')
    return b.length > length ? b.subarray(0, length) : b
  }

  // the end record: the last one whose comment ends the file exactly
  const tailAt = Math.max(0, size - TAIL)
  const tail = await get(tailAt, size - tailAt)
  const tv = view(tail)
  let e = tail.length - END
  while (e >= 0 && !(tv.getUint32(e, true) === SIG_END && e + END + tv.getUint16(e + 20, true) === tail.length)) e--
  if (e < 0) fail('not a zip file, or its end is missing')
  const end = tailAt + e
  const count = tv.getUint16(e + 10, true)
  const dirSize = tv.getUint32(e + 12, true)
  const dirAt = tv.getUint32(e + 16, true)
  if (count === 0xffff || dirSize === NONE || dirAt === NONE || (e >= 20 && tv.getUint32(e - 20, true) === SIG_END64)) fail('zip64 files are not supported')
  if (tv.getUint16(e + 4, true) || tv.getUint16(e + 6, true) || tv.getUint16(e + 8, true) !== count) fail('a zip in several parts is not supported')
  if (count > L.entries) fail(`the zip has more than ${L.entries} entries`)
  if (dirSize > L.directory) fail(`the zip directory is larger than ${L.directory} bytes`)
  if (dirAt + dirSize > end) fail('the zip directory is damaged')
  const dir = dirAt >= tailAt ? tail.subarray(dirAt - tailAt, dirAt - tailAt + dirSize) : await get(dirAt, dirSize)

  const all = new Map()
  const names = []
  const claims = { text: 0, picture: 0, font: 0, other: 0 }
  let locked = 0
  const dv = view(dir)
  let p = 0
  for (let k = 0; k < count; k++) {
    if (p + 46 > dir.length || dv.getUint32(p, true) !== SIG_CENTRAL) fail('the zip directory is damaged')
    const nlen = dv.getUint16(p + 28, true)
    const next = p + 46 + nlen + dv.getUint16(p + 30, true) + dv.getUint16(p + 32, true)
    if (next > dir.length) fail('the zip directory is damaged')
    const name = nameOf(dir.subarray(p + 46, p + 46 + nlen))
    const it = {
      name,
      nlen,
      locked: (dv.getUint16(p + 8, true) & ENCRYPTED) !== 0,
      flags: dv.getUint16(p + 8, true),
      method: dv.getUint16(p + 10, true),
      crc: dv.getUint32(p + 16, true),
      packed: dv.getUint32(p + 20, true),
      size: dv.getUint32(p + 24, true),
      at: dv.getUint32(p + 42, true),
      stop: dirAt // where the next entry begins; set below
    }
    if (it.packed === NONE || it.size === NONE || it.at === NONE) fail('zip64 files are not supported')
    if (dv.getUint16(p + 34, true)) fail('a zip in several parts is not supported')
    if (!it.locked && it.method !== 0 && it.method !== 8) fail(`"${name}" is packed in a way that is not supported`)
    if (all.has(name)) fail(`"${name}" is in the zip twice`)
    all.set(name, it)
    p = next
  }
  // Two entries that share bytes are how a small file claims a large one's contents many times over.
  const order = [...all.values()].sort((a, b) => a.at - b.at)
  for (const [i, it] of order.entries()) {
    if (i + 1 < order.length) it.stop = order[i + 1].at
    if (it.at + 30 + it.nlen + it.packed > it.stop) fail(`"${it.name}" overlaps what comes after it`)
  }
  for (const it of all.values()) {
    if (it.name.endsWith('/') && it.size === 0) { all.delete(it.name); continue }
    names.push(it.name)
    claims[kindOfName(it.name)] += it.size
    if (it.locked) locked++
  }

  // the first `want` bytes of an entry; cut: that is less than all of it
  async function unpack (it, want, cut) {
    const { name, nlen, packed, size, method, at, stop } = it
    if (it.locked) fail(`"${name}" is encrypted`, 'locked')
    // the header and, for most entries, all of the data in one read (1 KiB: room for the header's extra part)
    const need = cut ? want + 1024 : packed
    let from = at
    let buf = await get(at, Math.min(stop - at, CHUNK, 30 + nlen + 1024 + Math.min(packed, need)))
    const lv = view(buf)
    const lnlen = lv.getUint16(26, true)
    const start = at + 30 + lnlen + lv.getUint16(28, true)
    const flags = lv.getUint16(6, true)
    const same = (o, v) => { const x = lv.getUint32(o, true); return x === v || (x === 0 && ((flags | it.flags) & DESCRIPTOR) !== 0) }
    if (lv.getUint32(0, true) !== SIG_LOCAL || (flags & ENCRYPTED) || lv.getUint16(8, true) !== method || lnlen !== nlen ||
      start + packed > stop || !same(14, it.crc) || !same(18, packed) || !same(22, size)) fail(`"${name}" has a header that disagrees with the directory`)
    const lname = 30 + nlen <= buf.length ? buf.subarray(30, 30 + nlen) : await get(at + 30, nlen)
    if (nameOf(lname) !== name) fail(`"${name}" has a header that disagrees with the directory`)
    if (method === 0 && packed !== size) fail(`"${name}" claims two different sizes`)

    const finish = start + packed
    let pos = start
    const piece = async max => { // the next bytes of the data, at most max; null at the end
      if (pos >= finish) return null
      if (pos < from || pos >= from + buf.length) { from = pos; buf = await get(pos, Math.min(finish - pos, CHUNK)) }
      const out = buf.subarray(pos - from, Math.min(pos - from + max, finish - from))
      pos += out.length
      return out
    }
    if (method === 0) {
      const out = new Uint8Array(want)
      for (let n = 0; n < want;) { const b = await piece(want - n); out.set(b, n); n += b.length }
      return out
    }
    if (packed === 0 && size === 0) return new Uint8Array(0)
    let broke = null // a failed read is not damage: it comes out as it was
    const source = new ReadableStream({
      async pull (c) {
        try { const b = await piece(FEED); if (b) c.enqueue(b.slice()); else c.close() } catch (err) { broke = { err }; c.error(err) }
      }
    }, { highWaterMark: 0 })
    try { return await inflateStream(source, want, { cut }) } catch (err) {
      if (broke) throw broke.err
      return fail(`"${name}" is damaged: ${err.message}`, 'damaged', err)
    }
  }
  const find = name => all.get(name) ?? fail(`"${name}" is not in the file`, 'missing')

  return {
    names,
    claims,
    locked,
    has: name => all.has(name),
    info: name => { const it = all.get(name); return it ? { size: it.size, packed: it.packed, locked: it.locked } : null },
    async bytes (name, max = L.entry) {
      const it = find(name)
      if (!it.locked && it.size > max) fail(`"${name}" is larger than ${max} bytes`, 'too-large')
      const out = await unpack(it, it.size, false)
      if (out.length !== it.size) fail(`"${name}" is not the size it claims`)
      if (crc32(out) !== it.crc) fail(`"${name}" is damaged (checksum)`)
      return out
    },
    async head (name, n) {
      const it = find(name)
      const want = Math.min(it.size, n)
      return want > 0 || it.locked ? unpack(it, want, true) : new Uint8Array(0)
    }
  }
}
