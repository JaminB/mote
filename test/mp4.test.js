import { describe, it, expect } from 'vitest'
import { boxHeader, boxes, parseIlst, parseMvhd, parseTkhd, parseChpl, cleanMarks, readMp4, MP4_LIMITS } from '../js/mp4.js'

// --- a tiny ISO-BMFF writer: fixtures are built here, no sample media is committed ---
const cat = parts => { const n = parts.reduce((t, p) => t + p.length, 0); const o = new Uint8Array(n); let at = 0; for (const p of parts) { o.set(p, at); at += p.length } return o }
const u8 = a => Uint8Array.from(a)
const be = n => u8([(n >>> 24) & 255, (n >> 16) & 255, (n >> 8) & 255, n & 255])
const latin = s => u8([...s].map(c => c.charCodeAt(0)))
const box = (type, ...body) => { const b = cat(body); return cat([be(b.length + 8), latin(type), b]) }
const full = (type, ...body) => box(type, u8([0, 0, 0, 0]), ...body)
const data = (kind, value) => box('data', be(kind), be(0), value)
const text = (type, s) => box(type, data(1, new TextEncoder().encode(s)))
const JPEG = u8([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8])
const mvhd = (scale, dur) => full('mvhd', be(0), be(0), be(scale), be(dur), new Uint8Array(80))
const tkhd = (w, h) => full('tkhd', new Uint8Array(20), new Uint8Array(8), new Uint8Array(8), new Uint8Array(36), be(w << 16), be(h << 16))
const ilst = (...items) => box('ilst', ...items)
const udta = (...items) => box('udta', full('meta', box('hdlr', new Uint8Array(25)), ilst(...items)))
const reader = bytes => { const calls = []; const read = async (s, n) => { calls.push([s, n]); return bytes.subarray(s, Math.min(bytes.length, s + n)) }; read.calls = calls; return read }

const tags = [
  text('\xa9nam', 'Chapter One'), text('\xa9ART', 'A. Writer'), text('aART', 'A. Writer'), text('\xa9alb', 'The Book'),
  text('\xa9day', '2004-05-06'), text('\xa9gen', 'Audiobook'),
  box('trkn', data(0, u8([0, 0, 0, 3, 0, 9, 0, 0]))), box('disk', data(0, u8([0, 0, 0, 1, 0, 2]))),
  box('cpil', data(21, u8([1]))), box('covr', data(13, JPEG))
]

describe('boxes', () => {
  it('reads 32-bit, 64-bit and to-the-end sizes', () => {
    expect(boxHeader(cat([be(16), latin('free'), new Uint8Array(8)]))).toEqual({ type: 'free', size: 16, len: 8 })
    expect(boxHeader(cat([be(1), latin('mdat'), be(0), be(40)]))).toEqual({ type: 'mdat', size: 40, len: 16 })
    expect(boxHeader(cat([be(0), latin('mdat')]))).toEqual({ type: 'mdat', size: null, len: 8 })
  })
  it('refuses garbage', () => {
    expect(boxHeader(u8([0, 0, 0, 8]))).toBeNull() // cut short
    expect(boxHeader(cat([be(16), u8([0, 1, 2, 3])]))).toBeNull() // not a box type
    expect(boxHeader(cat([be(4), latin('free')]))).toBeNull() // smaller than its own header
    expect(boxHeader(cat([be(1), latin('mdat'), be(0)]))).toBeNull() // 64-bit size cut short
    expect(boxHeader(cat([be(1), latin('mdat'), be(0), be(3)]))).toBeNull()
  })
  it('stops at a child that claims more than its parent holds', () => {
    const body = cat([box('free', u8([1])), be(1000), latin('trak'), u8([0])])
    expect(boxes(body).map(b => b.type)).toEqual(['free'])
  })
  it('stops after a bounded number of children (a body of empty boxes)', () => {
    const body = cat(Array.from({ length: 5000 }, () => box('free')))
    expect(boxes(body).length).toBe(4096)
  })
})

describe('ilst', () => {
  it('reads the iTunes tags and the cover', () => {
    const r = parseIlst(ilst(...tags).subarray(8))
    expect(r).toMatchObject({ title: 'Chapter One', artist: 'A. Writer', albumArtist: 'A. Writer', album: 'The Book', year: 2004, genre: 'Audiobook', track: 3, disc: 1, comp: true })
    expect([...r.picture]).toEqual([...JPEG])
  })
  it('reads UTF-16 text, ignores unknown items, empty values and items without data', () => {
    const utf16 = box('\xa9nam', data(2, u8([0, 0x48, 0, 0x69])))
    const r = parseIlst(cat([utf16, text('xyzw', 'skip'), text('\xa9alb', '  '), box('\xa9ART', box('mean', u8([1]))), box('\xa9gen', data(1, new Uint8Array(0)).subarray(0, 12)), text('\xa9day', 'n/a'), box('trkn', data(0, u8([0, 0, 0, 0]))), box('covr', data(13, new Uint8Array(0))), box('cpil', data(21, u8([0]))), box('\xa9ART', data(99, u8([65])))]))
    expect(r).toEqual({ title: 'Hi' })
  })
  it('keeps the first cover', () => {
    const r = parseIlst(cat([box('covr', data(13, JPEG)), box('covr', data(14, u8([9])))]))
    expect(r.picture.length).toBe(JPEG.length)
  })
})

describe('mvhd / tkhd', () => {
  it('reads the running time, version 0 and 1', () => {
    expect(parseMvhd(mvhd(1000, 90500).subarray(8))).toBe(90.5)
    const v1 = cat([u8([1, 0, 0, 0]), new Uint8Array(16), be(10), be(0), be(36000), new Uint8Array(80)])
    expect(parseMvhd(v1)).toBe(3600)
    expect(parseMvhd(u8([0, 0, 0]))).toBeUndefined()
    expect(parseMvhd(cat([u8([1, 0, 0, 0]), new Uint8Array(20)]))).toBeUndefined()
    expect(parseMvhd(mvhd(0, 100).subarray(8))).toBeUndefined() // no time scale
  })
  it('reads the picture size of a video track, not of audio', () => {
    expect(parseTkhd(tkhd(1920, 800).subarray(8))).toEqual({ w: 1920, h: 800 })
    expect(parseTkhd(tkhd(0, 0).subarray(8))).toBeNull()
    expect(parseTkhd(new Uint8Array(40))).toBeNull()
    const v1 = cat([u8([1, 0, 0, 0]), new Uint8Array(84), be(640 << 16), be(360 << 16)])
    expect(parseTkhd(v1)).toEqual({ w: 640, h: 360 })
  })
})

describe('readMp4', () => {
  const moov = (...kids) => box('moov', ...kids)
  const ftyp = box('ftyp', latin('M4B '), be(0))
  it('finds moov at the head and reads tags, cover and length (an m4b)', async () => {
    const file = cat([ftyp, moov(mvhd(44100, 44100 * 7200), box('trak', tkhd(0, 0)), udta(...tags)), box('mdat', new Uint8Array(500))])
    const r = await readMp4(reader(file), file.length)
    expect(r).toMatchObject({ title: 'Chapter One', album: 'The Book', track: 3, dur: 7200 })
    expect(r.w).toBeUndefined()
    expect(r.picture.length).toBe(JPEG.length)
  })
  it('steps over mdat to a moov at the tail without reading the media', async () => {
    const mdat = box('mdat', new Uint8Array(100000))
    const file = cat([ftyp, mdat, moov(mvhd(600, 6000), box('trak', tkhd(1280, 720)), box('trak', tkhd(0, 0)))])
    const read = reader(file)
    const r = await readMp4(read, file.length)
    expect(r).toEqual({ dur: 10, w: 1280, h: 720 })
    expect(read.calls.reduce((t, c) => t + c[1], 0)).toBeLessThan(400)
  })
  it('reads moov/meta directly under moov (QuickTime style, no version field)', async () => {
    const meta = box('meta', box('hdlr', new Uint8Array(25)), ilst(text('\xa9nam', 'Q')))
    const file = cat([ftyp, moov(meta)])
    expect(await readMp4(reader(file), file.length)).toEqual({ title: 'Q' })
  })
  it('walks a big moov by headers and reads only mvhd, tkhd and udta', async () => {
    const stbl = box('mdia', new Uint8Array(MP4_LIMITS.wholeMoov + 10)) // the sample tables of a long book
    const file = cat([ftyp, moov(mvhd(1, 3600), box('trak', tkhd(0, 0), stbl), udta(text('\xa9alb', 'Long')))])
    const read = reader(file)
    const r = await readMp4(read, file.length)
    expect(r).toEqual({ dur: 3600, album: 'Long' })
    expect(read.calls.every(([, n]) => n < 4096)).toBe(true)
  })
  it('skips a udta past its cap in a big moov', async () => {
    const big = box('udta', new Uint8Array(MP4_LIMITS.udta + 1))
    const file = cat([ftyp, moov(mvhd(1, 5), big, box('free', new Uint8Array(MP4_LIMITS.wholeMoov)))])
    const read = reader(file)
    expect(await readMp4(read, file.length)).toEqual({ dur: 5 })
    expect(Math.max(...read.calls.map(c => c[1]))).toBeLessThan(MP4_LIMITS.udta)
  })
  it('a trak whose first child is not tkhd, or a tkhd too big, teaches nothing', async () => {
    const file = cat([ftyp, moov(box('trak', box('edts', u8([1]))), box('trak', box('tkhd', new Uint8Array(200))), box('free', new Uint8Array(MP4_LIMITS.wholeMoov)))])
    expect(await readMp4(reader(file), file.length)).toEqual({})
  })
  it('is not MP4: null', async () => {
    const notMp4 = cat([box('abcd', u8([1])), moov()])
    expect(await readMp4(reader(notMp4), notMp4.length)).toBeNull()
    const junk = new Uint8Array(64).fill(7)
    expect(await readMp4(reader(junk), junk.length)).toBeNull()
  })
  it('no moov within the top-level boxes it looks at: null', async () => {
    const many = cat([ftyp, ...Array.from({ length: MP4_LIMITS.topBoxes + 2 }, () => box('free')), moov(mvhd(1, 1))])
    const read = reader(many)
    expect(await readMp4(read, many.length)).toBeNull()
    expect(read.calls.length).toBe(MP4_LIMITS.topBoxes)
    const noMoov = cat([ftyp, box('mdat', u8([1, 2]))])
    expect(await readMp4(reader(noMoov), noMoov.length)).toBeNull()
  })
  it('a moov that claims to run past the end of the file is read only up to it', async () => {
    const m = moov(mvhd(1, 9))
    const lying = cat([ftyp, be(1 << 30), m.subarray(4)])
    expect(await readMp4(reader(lying), lying.length)).toEqual({ dur: 9 })
  })
  it('an mdat sized "to the end" ends the search', async () => {
    const file = cat([ftyp, be(0), latin('mdat'), new Uint8Array(30)])
    expect(await readMp4(reader(file), file.length)).toBeNull()
  })
  it('passes a failed read on (a short read is not a file without tags)', async () => {
    const file = cat([ftyp, moov(mvhd(1, 1))])
    await expect(readMp4(async () => { throw new Error('short') }, file.length)).rejects.toThrow('short')
  })
  it('stops walking a big moov at a malformed child', async () => {
    const file = cat([ftyp, box('moov', mvhd(1, 4), be(3), latin('junk'), new Uint8Array(MP4_LIMITS.wholeMoov))])
    expect(await readMp4(reader(file), file.length)).toEqual({ dur: 4 })
  })
})

describe('chapter marks', () => {
  const mark = (s, title) => { const t = new TextEncoder().encode(title); return cat([be(Math.floor(s * 1e7 / 4294967296)), be((s * 1e7) % 4294967296), u8([t.length]), t]) }
  const chpl = (version, marks, count = marks.length) => cat([u8([version, 0, 0, 0]), ...(version ? [be(0)] : []), u8([count]), ...marks])
  it('reads both versions of chpl', () => {
    const marks = [mark(0, 'Opening'), mark(3600.5, 'Café')]
    for (const v of [0, 1]) expect(parseChpl(chpl(v, marks))).toEqual([[0, 'Opening'], [3600.5, 'Café']])
  })
  it('stops where the bytes end, and is empty for none', () => {
    const b = chpl(1, [mark(0, 'One'), mark(60, 'Two')], 9)
    expect(parseChpl(b)).toHaveLength(2)
    expect(parseChpl(b.subarray(0, b.length - 1))).toEqual([[0, 'One']])
    expect(parseChpl(u8([]))).toEqual([])
    expect(parseChpl(u8([1, 0, 0, 0]))).toEqual([])
  })
  it('keeps only marks in order, bounded, with plain titles', () => {
    expect(cleanMarks([[0, 'a\u0000\n b'], [5, 7], [5, 'again'], [3, 'back'], ['x', 'y'], null, [-1, 'n'], [NaN, 'n'], [2e6, 'far'], [9, 'x'.repeat(500)]]))
      .toEqual([[0, 'a b'], [5, ''], [9, 'x'.repeat(MP4_LIMITS.markTitle)]])
    expect(cleanMarks(Array.from({ length: 999 }, (_, i) => [i, 't']))).toHaveLength(MP4_LIMITS.marks)
    for (const v of [null, 'x', { 0: [0, 'a'] }]) expect(cleanMarks(v)).toEqual([])
  })
  it('come with the tags, from a small and from a big moov', async () => {
    const meta = full('meta', box('hdlr', new Uint8Array(25)), ilst(...tags))
    const u = box('udta', box('chpl', chpl(1, [mark(0, 'One'), mark(60, 'Two')])), meta)
    for (const pad of [10, MP4_LIMITS.wholeMoov]) {
      const file = cat([box('ftyp', latin('M4B '), be(0)), box('moov', mvhd(1, 90), box('free', new Uint8Array(pad)), u)])
      expect(await readMp4(reader(file), file.length)).toMatchObject({ title: 'Chapter One', dur: 90, chapters: [[0, 'One'], [60, 'Two']] })
    }
  })
})
