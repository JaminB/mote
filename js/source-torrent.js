// The info-hash of a .torrent file, for sites that publish .torrent files and no info-hash
// (SOURCES.md, "torrent files"). The host fetches the file from a declared host, finds the bencoded
// `info` dictionary, hashes exactly its bytes (SHA-1, as BitTorrent v1 does) and reads the name, size
// and file list out of it. Everything else in the file (trackers, web seeds, comments) is thrown away
// unread, as links from plugins always are. Pure apart from the SHA-1, which is handed in.

export const TORRENT_LIMITS = { bytes: 2 * 1024 * 1024, depth: 32, items: 200_000, files: 1000 }

export class TorrentError extends Error {}

const td = new TextDecoder('utf-8')
const compareBytes = (a, b) => {
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i] - b[i]
  return a.length - b.length
}

// one bencoded value starting at i -> [value, end]; strings stay bytes
function decode (b, i, depth, count) {
  if (depth > TORRENT_LIMITS.depth) throw new TorrentError('the .torrent file is nested too deeply')
  if (++count.n > TORRENT_LIMITS.items) throw new TorrentError('the .torrent file has too many entries')
  const c = b[i]
  if (c === 0x69) { // i<digits>e
    let j = i + 1
    while (j < b.length && b[j] !== 0x65) j++
    if (j >= b.length || j - i > 22) throw new TorrentError('the .torrent file has a bad number')
    const s = td.decode(b.subarray(i + 1, j))
    if (!/^(0|-?[1-9]\d*)$/.test(s)) throw new TorrentError('the .torrent file has a bad number')
    return [Number(s), j + 1]
  }
  if (c === 0x6c || c === 0x64) { // l...e, d...e
    const list = c === 0x6c
    const out = list ? [] : new Map()
    let j = i + 1
    const keyAt = []
    let prev = null
    while (j < b.length && b[j] !== 0x65) {
      if (list) { const [v, e] = decode(b, j, depth + 1, count); out.push(v); j = e } else {
        const [k, e] = decode(b, j, depth + 1, count)
        if (!(k instanceof Uint8Array)) throw new TorrentError('the .torrent file has a dictionary key that is not text')
        // canonical bencoding only: keys strictly ascending, so no key appears twice (with two `info`
        // keys the hash and the name could otherwise come from different dictionaries)
        if (prev && compareBytes(prev, k) >= 0) throw new TorrentError('the .torrent file\'s keys are not in canonical order')
        prev = k
        const start = e
        const [v, e2] = decode(b, e, depth + 1, count)
        // the key's exact bytes (one character per byte): decoding as UTF-8 would make a BOM-prefixed
        // "info" the same key as "info", so the hash and the name could come from two dictionaries
        const key = String.fromCharCode(...k.subarray(0, 64)) + (k.length > 64 ? '\u0000' + k.length : '')
        out.set(key, v)
        keyAt.push([key, start, e2])
        j = e2
      }
    }
    if (j >= b.length) throw new TorrentError('the .torrent file is cut off')
    if (!list) out.spans = keyAt
    return [out, j + 1]
  }
  if (c >= 0x30 && c <= 0x39) { // <len>:<bytes>
    let j = i
    while (j < b.length && b[j] >= 0x30 && b[j] <= 0x39 && j - i < 12) j++ // decimal digits only (1e1 is not 10)
    if (b[j] !== 0x3a) throw new TorrentError('the .torrent file has a bad string')
    const n = Number(td.decode(b.subarray(i, j)))
    if (b[i] === 0x30 && j - i > 1) throw new TorrentError('the .torrent file has a bad string') // a length with leading zeros
    if (!Number.isSafeInteger(n) || j + 1 + n > b.length) throw new TorrentError('the .torrent file is cut off')
    return [b.subarray(j + 1, j + 1 + n), j + 1 + n]
  }
  throw new TorrentError('this is not a .torrent file')
}

const text = v => v instanceof Uint8Array ? td.decode(v).replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, ' ').trim().slice(0, 500) : null

/**
 * bytes: the .torrent file; sha1(bytes) -> hex. -> { infoHash, name, size, files: [{ path, size }] }
 * Throws TorrentError for anything that is not a v1 (or hybrid) torrent.
 */
export async function torrentInfo (bytes, sha1) {
  if (!(bytes instanceof Uint8Array) || !bytes.length) throw new TorrentError('the .torrent file is empty')
  if (bytes.length > TORRENT_LIMITS.bytes) throw new TorrentError('the .torrent file is larger than 2 MiB')
  const [top, end] = decode(bytes, 0, 0, { n: 0 })
  if (!(top instanceof Map) || end !== bytes.length) throw new TorrentError('this is not a .torrent file')
  const span = top.spans.find(s => s[0] === 'info')
  const info = top.get('info')
  if (!span || !(info instanceof Map)) throw new TorrentError('the .torrent file has no info dictionary')
  if (!(info.get('pieces') instanceof Uint8Array)) throw new TorrentError('this is a BitTorrent v2-only torrent; Mote finds torrents by their v1 info-hash')
  const infoHash = await sha1(bytes.subarray(span[1], span[2]))
  const name = text(info.get('name')) || null
  const files = []
  let size = 0
  if (Array.isArray(info.get('files'))) {
    for (const f of info.get('files')) {
      if (!(f instanceof Map)) continue
      const len = f.get('length')
      const parts = Array.isArray(f.get('path')) ? f.get('path').map(text).filter(Boolean) : []
      if (Number.isSafeInteger(len) && len >= 0) size += len
      if (files.length < TORRENT_LIMITS.files && parts.length) files.push({ path: [name, ...parts].filter(Boolean).join('/'), size: Number.isSafeInteger(len) ? len : 0 })
    }
  } else if (Number.isSafeInteger(info.get('length'))) {
    size = info.get('length')
    if (name) files.push({ path: name, size })
  }
  return { infoHash, name, size, files }
}

/** SHA-1 with Web Crypto (browsers and Node). */
export async function sha1hex (bytes) {
  const d = await crypto.subtle.digest('SHA-1', bytes)
  return Array.from(new Uint8Array(d), b => b.toString(16).padStart(2, '0')).join('')
}
