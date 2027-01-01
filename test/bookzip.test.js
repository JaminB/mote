import { describe, it, expect } from 'vitest'
import { openZip, kindOfName, BookError, BOOK_ZIP_LIMITS } from '../js/bookzip.js'
import { zipOf, reader, bomb, bytesOf, join } from './bookkit.js'

const td = new TextDecoder()
const open = (bytes, limits) => { const r = reader(bytes); return openZip(r.read, r.size, limits) }
const code = async p => { try { await p } catch (err) { expect(err).toBeInstanceOf(BookError); return err.code } return 'fine' }
const A = { name: 'a.xhtml', data: 'alpha '.repeat(50) }
const B = { name: 'b.png', data: 'beta', store: true }

describe('a zip read by ranges', () => {
  it('gives names, claims and each file', async () => {
    const zip = await open(zipOf([A, { name: 'dir/' }, B, { name: 'empty.css', data: '' }, { name: 'f.ttf', data: 'f' }]))
    expect(zip.names).toEqual(['a.xhtml', 'b.png', 'empty.css', 'f.ttf'])
    expect(zip.claims).toEqual({ text: 300, picture: 4, font: 1, other: 0 })
    expect(zip.info('a.xhtml')).toMatchObject({ size: 300, locked: false })
    expect([zip.has('dir/'), zip.info('dir/'), zip.has('constructor'), zip.locked]).toEqual([false, null, false, 0])
    expect(td.decode(await zip.bytes('a.xhtml'))).toBe(A.data)
    expect(td.decode(await zip.bytes('b.png'))).toBe('beta')
    expect((await zip.bytes('empty.css')).length).toBe(0)
    expect(await code(zip.bytes('c'))).toBe('missing')
    expect(await code(zip.head('c', 1))).toBe('missing')
  })

  it('reads the end and the entry, not the file', async () => {
    const big = new Uint8Array(3e6).map((_, i) => (i * 7919) >> 3)
    const r = reader(zipOf([{ name: 'p.jpg', data: big, store: true }, A]))
    const zip = await openZip(r.read, r.size)
    await zip.bytes('a.xhtml')
    expect(r.asked.reduce((n, a) => n + a[1], 0)).toBeLessThan(70_000)
    expect(r.asked.length).toBe(2)
    expect(await zip.bytes('p.jpg')).toEqual(big)
    expect(Math.max(...r.asked.map(a => a[1]))).toBeLessThanOrEqual(256 * 1024)
  })

  it('reads a directory that is longer than the first read', async () => {
    const many = Array.from({ length: 2000 }, (_, i) => ({ name: `a/quite/long/name/for/a/chapter/${i}.xhtml`, data: `${i}`, store: true }))
    const zip = await open(zipOf(many))
    expect(zip.names.length).toBe(2000)
    expect(td.decode(await zip.bytes(many[1234].name))).toBe('1234')
  })

  it('takes a file in many reads, packed or stored', async () => {
    let x = 1
    const noise = new Uint8Array(900_000).map(() => (x = x * 48271 % 2147483647) & 255)
    const zip = await open(zipOf([{ name: 'n.png', data: noise }, { name: 's.png', data: noise, store: true, extra: new Uint8Array(3000) }]))
    expect(await zip.bytes('n.png')).toEqual(noise)
    expect(await zip.bytes('s.png')).toEqual(noise)
  })

  it('accepts data descriptors, comments, spaces, extra parts and names that lead nowhere', async () => {
    const odd = ['my book/ch 1.xhtml', '../up.xhtml', '/etc/x', 'C:\\x', 'a\u0000b', 'caf\u00e9.xhtml', '__proto__']
    const zip = await open(zipOf(odd.map((name, i) => ({ name, data: `n${i}`.repeat(40), descriptor: i % 2 === 0, extra: new Uint8Array(i) })), { comment: 'made by nobody' }))
    expect(zip.names).toEqual(odd)
    for (const [i, name] of odd.entries()) expect(td.decode(await zip.bytes(name))).toBe(`n${i}`.repeat(40))
  })

  it('reads a name that is no UTF-8, one character a byte', async () => {
    const name = new Uint8Array([0x63, 0xe9])
    const zip = await open(zipOf([{ name, data: 'x' }]))
    expect(zip.names).toEqual(['c\u00e9'])
    expect(td.decode(await zip.bytes('c\u00e9'))).toBe('x')
  })

  it('gives the first bytes without inflating the rest', async () => {
    const r = reader(zipOf([{ name: 'z.png', raw: bomb(64), dir: { size: 64 << 20, crc: 0 }, head: { size: 64 << 20, crc: 0 } }, B, { name: 'none.png', data: '' }]))
    const zip = await openZip(r.read, r.size)
    expect(await zip.head('z.png', 65536)).toEqual(new Uint8Array(65536))
    expect(td.decode(await zip.head('b.png', 2))).toBe('be')
    expect(td.decode(await zip.head('b.png', 99))).toBe('beta')
    expect((await zip.head('none.png', 9)).length).toBe(0)
  })

  it('kinds by name', () => {
    expect(['a.XHTML', 'a.htm', 'x/y.opf', 'a.svg', 'a.smil', 'a.JPG', 'a.woff2', 'a.mp3', 'css', 'html.bin'].map(kindOfName))
      .toEqual(['text', 'text', 'text', 'text', 'text', 'picture', 'font', 'other', 'other', 'other'])
  })
})

describe('refused for the whole file', () => {
  const end64 = join([bytesOf('PK\x06\x07'), new Uint8Array(16)])
  const cases = {
    'no zip': bytesOf('just some words, and more than twenty-two of them'),
    'too short': bytesOf('PK'),
    truncated: zipOf([A, B]).slice(0, -5),
    'bytes after the end': join([zipOf([A]), new Uint8Array(3)]),
    'zip64 by count': zipOf([A], { end: { count: 0xffff } }),
    'zip64 by offset': zipOf([A], { end: { dirAt: 0xffffffff } }),
    'zip64 by its pointer': zipOf([A], { before: end64 }),
    'zip64 by an entry': zipOf([{ ...A, dir: { size: 0xffffffff } }]),
    'two disks': zipOf([A], { end: { disk: 1 } }),
    'two disks by count': zipOf([A], { end: { countHere: 2 } }),
    'an entry on another disk': zipOf([{ ...A, dir: { disk: 1 } }]),
    'another method': zipOf([{ ...A, dir: { method: 12 }, head: { method: 12 } }]),
    'a name twice': zipOf([A, A]),
    'two entries on the same bytes': zipOf([A, { ...B, dir: { at: 0 } }]),
    'an entry that runs into the next': zipOf([{ ...A, dir: { packed: 200 } }, B]),
    'an entry that runs into the directory': zipOf([{ ...A, dir: { packed: 1e6 } }]),
    'a directory that is not where it is said to be': zipOf([A], { end: { dirAt: 3 } }),
    'a directory past the end': zipOf([A], { end: { dirSize: 9999 } }),
    'more entries than the directory holds': zipOf([A], { end: { count: 2 } }),
    'a name longer than the directory': zipOf([A], { end: { dirSize: 48 } })
  }
  for (const [name, bytes] of Object.entries(cases)) it(name, async () => expect(await code(open(bytes))).toBe('damaged'))

  it('caps: entries, directory, the file', async () => {
    expect(BOOK_ZIP_LIMITS).toMatchObject({ file: 2 ** 30, entries: 20_000, directory: 8 * 2 ** 20 })
    const many = n => zipOf(Array.from({ length: n }, (_, i) => ({ name: 'n' + i, store: true })))
    expect(await code(open(many(20_001)))).toBe('damaged')
    expect((await open(many(20_000))).names.length).toBe(20_000)
    const r = reader(zipOf([A], { end: { dirSize: 8 * 2 ** 20 + 1 } }))
    expect(await code(openZip(r.read, r.size))).toBe('damaged')
    expect(r.asked.length).toBe(1) // told from the end record, before the directory is read
    expect(await code(openZip(() => { throw new Error('read') }, 2 ** 30 + 1))).toBe('too-large')
    expect(await code(openZip(() => {}, NaN))).toBe('damaged')
  })
})

describe('refused for one entry, the others still read', () => {
  const cases = {
    'another name in its header': { ...A, head: { name: 'x.xhtml' } },
    'a longer name in its header': { ...A, head: { name: 'aa.xhtml' } },
    'another method': { ...A, head: { method: 0 } },
    'another checksum': { ...A, head: { crc: 1 } },
    'another size': { ...A, head: { size: 1 } },
    'zeros without a descriptor': { ...A, head: { size: 0 } },
    'encrypted only in its header': { ...A, head: { flags: 1 } },
    'a wrong checksum in both': { ...A, dir: { crc: 1 }, head: { crc: 1 } },
    'claims less than it holds': { ...A, dir: { size: 10 }, head: { size: 10 } },
    'claims more than it holds': { ...A, dir: { size: 400 }, head: { size: 400 } },
    'stored with two sizes': { ...A, store: true, dir: { size: 299 }, head: { size: 299 } },
    'no deflate data': { ...A, raw: new Uint8Array(40).fill(255) }
  }
  for (const [name, e] of Object.entries(cases)) {
    it(name, async () => {
      const zip = await open(zipOf([e, B]))
      expect(await code(zip.bytes('a.xhtml'))).toBe('damaged')
      expect(td.decode(await zip.bytes('b.png'))).toBe('beta')
    })
  }

  it('an extra part that pushes the data into the next entry', async () => {
    const bytes = zipOf([{ ...A, store: true }, B])
    bytes[28] = 200
    expect(await code((await open(bytes)).bytes('a.xhtml'))).toBe('damaged')
  })

  it('an encrypted entry is told as a lock, whatever its method', async () => {
    const zip = await open(zipOf([{ ...A, dir: { flags: 1, method: 99 } }, B]))
    expect([zip.locked, zip.info('a.xhtml').locked]).toEqual([1, true])
    expect(await code(zip.bytes('a.xhtml', 1))).toBe('locked')
    expect(await code(zip.head('a.xhtml', 1))).toBe('locked')
  })

  it('over the cap: refused unread', async () => {
    const r = reader(zipOf([A]))
    const zip = await openZip(r.read, r.size, { entry: 299 })
    expect(await code(zip.bytes('a.xhtml'))).toBe('too-large')
    expect(r.asked.length).toBe(1)
    expect((await zip.bytes('a.xhtml', 300)).length).toBe(300)
  })

  it('1 MB that holds 1 GiB stops at what it claims', async () => {
    const raw = bomb(1024)
    expect(raw.length).toBeLessThan(1.3e6)
    const lie = { size: 8 << 20, crc: 0 }
    const r = reader(zipOf([{ name: 'a.xhtml', raw, dir: lie, head: lie }]))
    const zip = await openZip(r.read, r.size)
    expect(zip.claims.text).toBe(8 << 20) // the sums are the directory's word
    expect(await code(zip.bytes('a.xhtml'))).toBe('damaged')
    expect(r.asked.length).toBe(2) // and the rest of it was never fetched
  })
})

describe('reads that fail', () => {
  let x = 1
  const noise = new Uint8Array(900_000).map(() => (x = x * 48271 % 2147483647) & 255)
  const bytes = zipOf([{ name: 'n.png', data: noise }, { name: 's.png', data: noise, store: true }])
  for (const name of ['n.png', 's.png']) {
    it(`midway in ${name}: the reader's own error, and the next try is fine`, async () => {
      let left = Infinity
      const gone = new Error('the peer left')
      const zip = await openZip(async (s, n) => { if (left-- <= 0) throw gone; return bytes.slice(s, s + n) }, bytes.length)
      left = 2
      await expect(zip.bytes(name)).rejects.toBe(gone)
      left = Infinity
      expect(await zip.bytes(name)).toEqual(noise)
    })
  }
  it('too few bytes', async () => {
    expect(await code(openZip(async (s, n) => bytes.slice(s, s + n - 1), bytes.length))).toBe('incomplete')
    expect(await code(openZip(async () => null, bytes.length))).toBe('incomplete')
  })
  it('more bytes than asked are not used', async () => {
    const zip = await openZip(async s => bytes.slice(s), bytes.length)
    expect(await zip.bytes('n.png')).toEqual(noise)
  })
})
