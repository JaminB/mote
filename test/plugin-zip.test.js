import { describe, it, expect } from 'vitest'
import { readZip, writeZip, crc32, safeName, inflateRaw, ZIP_LIMITS } from '../js/plugin-zip.js'

const te = new TextEncoder()
const td = new TextDecoder()
const files = obj => new Map(Object.entries(obj).map(([k, v]) => [k, typeof v === 'string' ? te.encode(v) : v]))

// A zip built by hand, entry by entry, so a test can lie in any field.
export function rawZip (list, { comment = '' } = {}) {
  const parts = []; const central = []; let off = 0
  for (const e of list) {
    const nb = te.encode(e.name)
    const data = e.data instanceof Uint8Array ? e.data : te.encode(e.data ?? '')
    const lh = new Uint8Array(30 + nb.length); const lv = new DataView(lh.buffer)
    lv.setUint32(0, 0x04034b50, true); lv.setUint16(6, e.flags ?? 0, true); lv.setUint16(8, e.lmethod ?? e.method ?? 0, true)
    lv.setUint32(14, e.crc ?? crc32(e.plain ?? data), true); lv.setUint32(18, data.length, true); lv.setUint32(22, e.usize ?? (e.plain ?? data).length, true)
    const lname = e.lname ? te.encode(e.lname) : nb
    lv.setUint16(26, lname.length, true)
    const lhh = new Uint8Array(30 + lname.length); lhh.set(lh.subarray(0, 30)); lhh.set(lname, 30)
    const at = e.offset ?? off
    const ch = new Uint8Array(46 + nb.length); const cv = new DataView(ch.buffer)
    cv.setUint32(0, 0x02014b50, true); cv.setUint16(8, e.flags ?? 0, true); cv.setUint16(10, e.method ?? 0, true)
    cv.setUint32(16, e.crc ?? crc32(e.plain ?? data), true); cv.setUint32(20, e.csize ?? data.length, true); cv.setUint32(24, e.usize ?? (e.plain ?? data).length, true)
    cv.setUint16(28, nb.length, true); cv.setUint32(42, at, true); ch.set(nb, 46)
    if (e.offset == null) { parts.push(lhh, data); off += lhh.length + data.length }
    central.push(ch)
  }
  const cd = central.reduce((n, c) => n + c.length, 0)
  const cb = te.encode(comment)
  const eocd = new Uint8Array(22 + cb.length); const ev = new DataView(eocd.buffer)
  ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, central.length, true); ev.setUint16(10, central.length, true)
  ev.setUint32(12, cd, true); ev.setUint32(16, off, true); ev.setUint16(20, cb.length, true); eocd.set(cb, 22)
  const all = [...parts, ...central, eocd]
  const out = new Uint8Array(all.reduce((n, p) => n + p.length, 0)); let i = 0
  for (const p of all) { out.set(p, i); i += p.length }
  return out
}
const deflate = async bytes => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer())

describe('plugin-zip: crc32 and names', () => {
  it('computes the standard CRC-32', () => {
    expect(crc32(te.encode('123456789'))).toBe(0xcbf43926)
    expect(crc32(new Uint8Array())).toBe(0)
  })
  it('accepts plain relative names and refuses anything that could escape', () => {
    for (const ok of ['plugin.json', 'lib/a.js', 'a-b_c.d/e.svg']) expect(safeName(ok)).toBe(true)
    for (const bad of ['', '/abs.js', '../x.js', 'a/../b.js', 'a/./b', 'a\\b.js', 'C:/x.js', 'a//b', 'nul\0.js', 'tab\t.js', 'x'.repeat(201), 5]) expect(safeName(bad)).toBe(false)
  })
})

describe('plugin-zip: round trip', () => {
  it('reads back what it wrote, stored and deflated, in a fixed order', async () => {
    const big = 'x'.repeat(5000)
    const z = await writeZip(files({ 'b.js': big, 'a.json': '{}', 'dir/c.txt': 'hello' }))
    const again = await writeZip([['dir/c.txt', te.encode('hello')], ['a.json', te.encode('{}')], ['b.js', te.encode(big)]])
    expect(again).toEqual(z) // deterministic: same files, same bytes
    expect(z.length).toBeLessThan(1000) // the big entry was deflated
    const { entries } = await readZip(z)
    expect([...entries.keys()]).toEqual(['a.json', 'b.js', 'dir/c.txt'])
    expect(td.decode(entries.get('b.js'))).toBe(big)
    const plain = await writeZip(files({ 'b.js': big }), { deflate: false })
    expect(plain.length).toBeGreaterThan(5000)
    expect(td.decode((await readZip(plain)).entries.get('b.js'))).toBe(big)
  })
  it('keeps an entry stored when deflate would not make it smaller', async () => {
    const noise = crypto.getRandomValues(new Uint8Array(400))
    const { entries } = await readZip(await writeZip(files({ 'n.png': noise })))
    expect(entries.get('n.png')).toEqual(noise)
  })
  it('refuses to write an unsafe name', async () => {
    await expect(writeZip(files({ '../x': 'a' }))).rejects.toThrow('unsafe')
  })
  it('skips directory entries', async () => {
    const { entries } = await readZip(rawZip([{ name: 'lib/', data: '' }, { name: 'lib/a.js', data: 'A' }]))
    expect([...entries.keys()]).toEqual(['lib/a.js'])
    await expect(readZip(rawZip([{ name: '../', data: '' }]))).rejects.toThrow('unsafe entry name')
  })
})

describe('plugin-zip: trusts nothing in the archive', () => {
  it('refuses what is not a zip, or too big, or has too many entries', async () => {
    await expect(readZip('nope')).rejects.toThrow('not a zip file')
    await expect(readZip(new Uint8Array(10))).rejects.toThrow('not a zip file')
    await expect(readZip(new Uint8Array(100))).rejects.toThrow('not a zip file')
    await expect(readZip(new Uint8Array(ZIP_LIMITS.bytes + 1))).rejects.toThrow('larger than 2 MiB')
    const many = rawZip(Array.from({ length: 5 }, (_, i) => ({ name: i + '.txt', data: 'x' })))
    await expect(readZip(many, { ...ZIP_LIMITS, entries: 4 })).rejects.toThrow('more than 4 entries')
  })
  it('refuses path traversal, absolute names, duplicates and encryption', async () => {
    await expect(readZip(rawZip([{ name: '../evil.js', data: 'x' }]))).rejects.toThrow('unsafe entry name "../evil.js"')
    await expect(readZip(rawZip([{ name: '/etc/x', data: 'x' }]))).rejects.toThrow('unsafe')
    await expect(readZip(rawZip([{ name: 'a\\b.js', data: 'x' }]))).rejects.toThrow('unsafe')
    await expect(readZip(rawZip([{ name: 'a.js', data: 'x' }, { name: 'a.js', data: 'y' }]))).rejects.toThrow('appears twice')
    await expect(readZip(rawZip([{ name: 'a.js', data: 'x', flags: 1 }]))).rejects.toThrow('encrypted')
  })
  it('refuses other compression methods, zip64 and multi-disk archives', async () => {
    await expect(readZip(rawZip([{ name: 'a.js', data: 'x', method: 12 }]))).rejects.toThrow('compression method')
    const z64 = rawZip([{ name: 'a.js', data: 'x', usize: 0xffffffff }])
    await expect(readZip(z64)).rejects.toThrow()
    const multi = rawZip([{ name: 'a.js', data: 'x' }])
    new DataView(multi.buffer).setUint16(multi.length - 22 + 4, 1, true)
    await expect(readZip(multi)).rejects.toThrow('multi-part')
    const count = rawZip([{ name: 'a.js', data: 'x' }])
    const dv = new DataView(count.buffer)
    dv.setUint16(count.length - 22 + 8, 0xffff, true); dv.setUint16(count.length - 22 + 10, 0xffff, true)
    await expect(readZip(count, { ...ZIP_LIMITS, entries: 1e6 })).rejects.toThrow('zip64')
  })
  it('refuses declared sizes that do not match the data, and bad checksums', async () => {
    await expect(readZip(rawZip([{ name: 'a.js', data: 'abc', usize: 2 }]))).rejects.toThrow('two different sizes')
    await expect(readZip(rawZip([{ name: 'a.js', data: 'abc', crc: 1 }]))).rejects.toThrow('checksum')
    const z = await deflate(te.encode('hello world'))
    await expect(readZip(rawZip([{ name: 'a.js', data: z, plain: te.encode('hello world'), method: 8, usize: 20 }]))).rejects.toThrow('not the size it declares')
    await expect(readZip(rawZip([{ name: 'a.js', data: te.encode('not deflate at all'), plain: te.encode('x'), method: 8 }]))).rejects.toThrow('not valid deflate')
  })
  it('stops inflating a bomb at the declared size', async () => {
    const plain = new Uint8Array(5 * 1024 * 1024) // 5 MiB of zeros deflate to a few KiB
    const z = await deflate(plain)
    expect(z.length).toBeLessThan(10000)
    await expect(readZip(rawZip([{ name: 'bomb.txt', data: z, plain, method: 8, usize: 1000 }]))).rejects.toThrow('inflates to more than it declares')
    await expect(inflateRaw(z, 1000)).rejects.toThrow('more than it declares')
    // declaring the true size runs into the unpacked budget instead
    await expect(readZip(rawZip([{ name: 'a', data: z, plain, method: 8 }, { name: 'b', data: z, plain, method: 8 }]))).rejects.toThrow('unpacks to more than 8 MiB')
  })
  it('refuses overlapping entries and a local header that disagrees', async () => {
    const one = rawZip([{ name: 'a.js', data: 'AAAA' }, { name: 'b.js', data: 'AAAA', offset: 0 }])
    await expect(readZip(one)).rejects.toThrow()
    const renamed = rawZip([{ name: 'a.js', data: 'x', lname: 'b.js' }])
    await expect(readZip(renamed)).rejects.toThrow('damaged header')
    const method = rawZip([{ name: 'a.js', data: 'x', lmethod: 8 }])
    await expect(readZip(method)).rejects.toThrow('disagrees with the directory')
  })
  it('refuses a damaged directory', async () => {
    const z = rawZip([{ name: 'a.js', data: 'x' }])
    const cut = z.slice(); new DataView(cut.buffer).setUint32(cut.length - 22 + 16, 9999, true)
    await expect(readZip(cut)).rejects.toThrow('damaged')
    const sig = z.slice(); new DataView(sig.buffer).setUint32(sig.length - 22 - 47, 0, true)
    await expect(readZip(sig)).rejects.toThrow('damaged')
    const badName = rawZip([{ name: 'a.js', data: 'x' }])
    badName[badName.length - 22 - 4] = 0xff // last byte of the central name: invalid UTF-8
    await expect(readZip(badName)).rejects.toThrow()
  })
})

describe('plugin-zip: what the bridge refuses is refused here too', () => {
  const ok = { name: 'a.js', data: 'x' }
  const fails = async (list, why, opts) => expect(readZip(rawZip(list, opts))).rejects.toThrow(why)
  it('refuses an archive comment or bytes after the end record', async () => {
    await fails([ok], 'archive comment', { comment: 'hi' })
    const z = rawZip([ok])
    const padded = new Uint8Array(z.length + 1); padded.set(z)
    await expect(readZip(padded)).rejects.toThrow('not a zip file')
  })
  it('refuses colons and names differing only in case or a trailing slash', async () => {
    await fails([{ name: 'a:b.js', data: 'x' }], 'unsafe entry name')
    await fails([ok, { name: 'A.js', data: 'y' }], 'appears twice')
    await fails([{ name: 'lib/', data: '' }, { name: 'LIB/', data: '' }], 'appears twice')
    await fails([{ name: 'lib', data: 'x' }, { name: 'lib/', data: '' }], 'appears twice')
  })
  it('refuses a name that is both a file and a folder', async () => {
    await fails([{ name: 'lib', data: 'x' }, { name: 'lib/a.js', data: 'y' }], 'both a file and a folder')
    await fails([{ name: 'Lib/a.js', data: 'y' }, { name: 'lib', data: 'x' }], 'both a file and a folder')
  })
  it('refuses local headers that disagree with the directory, data descriptors and entries out of order', async () => {
    await fails([{ name: 'a.js', data: 'x', lmethod: 8 }], 'disagrees with the directory')
    const z = rawZip([{ name: 'a.js', data: 'xx' }, { name: 'b.js', data: 'yy' }])
    // swap the two directory records: entry data no longer in directory order
    const dv = new DataView(z.buffer)
    const end = z.length - 22
    const cd = dv.getUint32(end + 16, true)
    const rec = 46 + 4
    const first = z.slice(cd, cd + rec); const second = z.slice(cd + rec, cd + 2 * rec)
    z.set(second, cd); z.set(first, cd + rec)
    await expect(readZip(z)).rejects.toThrow(/out of order|unexplained bytes/)
  })
  it('refuses bytes before the first entry and gaps between entries', async () => {
    // shift everything from `at` on by `n` junk bytes, fixing the offsets that point past it
    const shifted = (z, at, n) => {
      const out = new Uint8Array(z.length + n)
      out.set(z.subarray(0, at)); out.set(z.subarray(at), at + n)
      const dv = new DataView(out.buffer)
      const end = out.length - 22
      const cd = dv.getUint32(end + 16, true) + n
      dv.setUint32(end + 16, cd, true)
      for (let p = cd; p < end; p += 46 + dv.getUint16(p + 28, true)) { const l = dv.getUint32(p + 42, true); if (l >= at) dv.setUint32(p + 42, l + n, true) }
      return out
    }
    const z = rawZip([{ name: 'a.js', data: 'xx' }, { name: 'b.js', data: 'yy' }])
    await expect(readZip(shifted(z, 0, 8))).rejects.toThrow('unexplained bytes before "a.js"')
    await expect(readZip(shifted(z, 30 + 4 + 2, 8))).rejects.toThrow('unexplained bytes before "b.js"')
    await expect(readZip(shifted(z, 2 * (30 + 4 + 2), 8))).rejects.toThrow('unexplained bytes before its directory')
    expect((await readZip(z)).entries.size).toBe(2)
  })
  it('refuses a crafted local header with a different size', async () => {
    const z = rawZip([{ name: 'a.js', data: 'xyz' }])
    new DataView(z.buffer).setUint32(22, 99, true) // local uncompressed size
    await expect(readZip(z)).rejects.toThrow('disagrees with the directory')
  })
  it('writes zips that pass every rule', async () => {
    const z = await writeZip(new Map([['plugin.json', te.encode('{}')], ['lib/a.js', te.encode('x'.repeat(400))], ['b.png', new Uint8Array(10)]]))
    const { entries } = await readZip(z)
    expect(entries.size).toBe(3)
    expect(new DataView(z.buffer).getUint16(z.length - 2, true)).toBe(0) // no comment
  })
})
