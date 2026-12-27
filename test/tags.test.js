import { describe, it, expect, vi } from 'vitest'
import { readRange, readTags, thumbnail, TAG_KEYS, TAG_LIMITS, ShortRead, fileReader, readerFor, parseFlac, oggComments, parseOggComments, parseId3, mp3Duration } from '../js/tags.js'

const fileOf = (name, bytes) => ({
  name, length: bytes.length,
  stream: ({ start, end }) => new Blob([bytes.slice(start, end + 1)]).stream()
})
const enc = s => new TextEncoder().encode(s)
const ss = n => [(n >> 21) & 127, (n >> 14) & 127, (n >> 7) & 127, n & 127]
function concat (parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) { out.set(p, at); at += p.length }
  return out
}

function id3Frame (id, body, ver = 4) {
  const len = ver === 4 ? ss(body.length) : [(body.length >>> 24) & 255, (body.length >> 16) & 255, (body.length >> 8) & 255, body.length & 255]
  return concat([enc(id), len, [0, 0], body])
}
const text = s => concat([[3], enc(s)]) // utf-8
function id3 (frames, ver = 4) {
  const body = concat(frames)
  return concat([enc('ID3'), [ver, 0, 0], ss(body.length), body])
}

describe('readRange', () => {
  const f = fileOf('x.mp3', Uint8Array.from({ length: 100 }, (_, i) => i))
  it('reads an inclusive range', async () => expect([...(await readRange(f, 10, 14))]).toEqual([10, 11, 12, 13, 14]))
  it('clamps the end to the file length', async () => expect((await readRange(f, 95, 500)).length).toBe(5))
  it('says how many bytes have come so far', async () => {
    const seen = []
    const slow = { length: 9, stream: () => new ReadableStream({ start (c) { c.enqueue(new Uint8Array(4)); c.enqueue(new Uint8Array(5)); c.close() } }) }
    await readRange(slow, 0, 8, 1000, null, false, n => seen.push(n))
    expect(seen).toEqual([4, 9])
  })
  it('returns nothing for an inverted range', async () => expect((await readRange(f, 50, 40)).length).toBe(0))
  it('rejects at once when already aborted, without opening a stream', async () => {
    const ctl = new AbortController(); ctl.abort()
    let opened = false
    await expect(readRange({ length: 100, stream: () => { opened = true } }, 0, 9, 1000, ctl.signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(opened).toBe(false)
  })
  it('stops a read in flight when aborted, and rejects', async () => {
    const ctl = new AbortController(); let cancelled = false; let finish
    const stalled = { length: 100, stream: () => ({ getReader: () => ({ read: () => new Promise(resolve => { finish = resolve }), cancel: async () => { cancelled = true; finish({ done: true }) } }) }) }
    const p = readRange(stalled, 0, 9, 60000, ctl.signal)
    ctl.abort()
    await expect(p).rejects.toMatchObject({ name: 'AbortError' })
    expect(cancelled).toBe(true)
  })
  it('reads normally with a signal that never fires', async () => {
    expect((await readRange(f, 0, 4, 1000, new AbortController().signal)).length).toBe(5)
  })
})

describe('readTags: ID3v2', () => {
  it('reads text frames', async () => {
    const bytes = id3([
      id3Frame('TIT2', text('Jóga')), id3Frame('TPE1', text('Björk')), id3Frame('TALB', text('Homogenic')),
      id3Frame('TRCK', text('3/10')), id3Frame('TDRC', text('1997')), id3Frame('TCON', text('(13)Pop')), id3Frame('TPE2', text('Björk'))
    ])
    expect(await readTags(fileOf('a.mp3', bytes))).toMatchObject({ title: 'Jóga', artist: 'Björk', album: 'Homogenic', track: 3, year: 1997, genre: 'Pop', albumArtist: 'Björk' })
  })
  it('reads v2.3 frame sizes', async () => {
    expect((await readTags(fileOf('a.mp3', id3([id3Frame('TIT2', text('Old'), 3)], 3)))).title).toBe('Old')
  })
  it('reads an embedded cover (APIC)', async () => {
    const apic = concat([[0], enc('image/png'), [0], [3], enc('cover'), [0], [1, 2, 3, 4]])
    const t = await readTags(fileOf('a.mp3', id3([id3Frame('APIC', apic)])))
    expect(t.picture.type).toBe('image/png')
    expect(t.picture.size).toBe(4)
  })
  it('stops at padding / invalid frame ids', async () => {
    const bytes = concat([id3([id3Frame('TIT2', text('T')), new Uint8Array(20)])])
    expect((await readTags(fileOf('a.mp3', bytes))).title).toBe('T')
  })
  it('returns null for a short or untagged file', async () => {
    expect(await readTags(fileOf('a.mp3', new Uint8Array(5)))).toBeNull()
    expect(await readTags(fileOf('a.mp3', new Uint8Array(50)))).toBeNull()
  })
  it('ignores formats it does not read', async () => expect(await readTags(fileOf('a.ogg', id3([])))).toBeNull())
  it('reads disc numbers and the compilation flag (v2.4)', async () => {
    const t = await readTags(fileOf('a.mp3', id3([id3Frame('TPOS', text('2/3')), id3Frame('TCMP', text('1'))])))
    expect(t).toMatchObject({ disc: 2, comp: true })
  })
  it('reads disc and compilation frames in v2.3', async () => {
    const t = await readTags(fileOf('a.mp3', id3([id3Frame('TPOS', text('1'), 3), id3Frame('TCMP', text('0'), 3), id3Frame('TPE2', text('VA'), 3)], 3)))
    expect(t.disc).toBe(1)
    expect(t.comp).toBeUndefined() // "0" is not a compilation
    expect(t.albumArtist).toBe('VA')
  })
  it('reads v2.2 three-letter frames, including TPA and TCP', async () => {
    const f22 = (id, body) => concat([enc(id), [(body.length >> 16) & 255, (body.length >> 8) & 255, body.length & 255], body])
    const t = await readTags(fileOf('a.mp3', id3([f22('TT2', text('Old')), f22('TPA', text('3/4')), f22('TCP', text('1')), f22('TP2', text('Band'))], 2)))
    expect(t).toMatchObject({ title: 'Old', disc: 3, comp: true, albumArtist: 'Band' })
  })
  it('leaves an unreadable disc number undefined', async () => {
    expect((await readTags(fileOf('a.mp3', id3([id3Frame('TPOS', text('x'))])))).disc).toBeUndefined()
  })
  it('exports the keys a tag can teach', () => {
    expect(TAG_KEYS).toEqual(['title', 'artist', 'album', 'albumArtist', 'track', 'disc', 'year', 'genre', 'comp'])
  })
})

describe('readTags: FLAC', () => {
  const le = n => [n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >> 24) & 255]
  const be = n => [(n >>> 24) & 255, (n >> 16) & 255, (n >> 8) & 255, n & 255]
  const block = (type, body, last) => concat([[type | (last ? 0x80 : 0)], [(body.length >> 16) & 255, (body.length >> 8) & 255, body.length & 255], body])
  const comments = list => {
    const vendor = enc('mote')
    return concat([le(vendor.length), vendor, le(list.length), ...list.flatMap(s => [le(enc(s).length), enc(s)])])
  }
  it('reads vorbis comments', async () => {
    const bytes = concat([enc('fLaC'), block(0, new Uint8Array(34)), block(4, comments(['TITLE=Song', 'artist=Me', 'ALBUM=LP', 'ALBUMARTIST=Them', 'TRACKNUMBER=7', 'DATE=2001-05', 'GENRE=Rock', 'broken']), true)])
    expect(await readTags(fileOf('a.flac', bytes))).toMatchObject({ title: 'Song', artist: 'Me', album: 'LP', albumArtist: 'Them', track: 7, year: 2001, genre: 'Rock' })
  })
  it('reads DISCNUMBER, COMPILATION and the "ALBUM ARTIST" spelling', async () => {
    const bytes = concat([enc('fLaC'), block(4, comments(['DISCNUMBER=2/2', 'COMPILATION=1', 'ALBUM ARTIST=Various Artists']), true)])
    expect(await readTags(fileOf('a.flac', bytes))).toEqual({ disc: 2, comp: true, albumArtist: 'Various Artists' })
  })
  it('reads an embedded picture', async () => {
    const mime = enc('image/jpeg')
    const pic = concat([be(3), be(mime.length), mime, be(0), new Uint8Array(16), be(3), [9, 8, 7]])
    const t = await readTags(fileOf('a.flac', concat([enc('fLaC'), block(6, pic, true)])))
    expect(t.picture.size).toBe(3)
    expect(t.picture.type).toBe('image/jpeg')
  })
  it('survives a truncated block', async () => {
    const bytes = concat([enc('fLaC'), [4, 0, 1, 0], new Uint8Array(3)]) // claims 256 bytes, has 3
    expect(await readTags(fileOf('a.flac', bytes))).toEqual({})
  })
})

describe('thumbnail', () => {
  it('returns null when the image cannot be decoded', async () => {
    vi.stubGlobal('createImageBitmap', () => Promise.reject(new Error('bad')))
    expect(await thumbnail(new Blob(['x']))).toBeNull()
    vi.unstubAllGlobals()
  })
  it('scales down and encodes a JPEG data URL', async () => {
    const ctx = { drawImage: vi.fn() }
    const canvas = { getContext: () => ctx, toDataURL: vi.fn(() => 'data:image/jpeg;base64,AAA') }
    vi.stubGlobal('createImageBitmap', async () => ({ width: 600, height: 300 }))
    vi.stubGlobal('document', { createElement: () => canvas })
    expect(await thumbnail(new Blob(['x']), 120, 0.5)).toBe('data:image/jpeg;base64,AAA')
    expect([canvas.width, canvas.height]).toEqual([120, 60])
    expect(canvas.toDataURL).toHaveBeenCalledWith('image/jpeg', 0.5)
    vi.unstubAllGlobals()
  })
})

const le = n => [n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >>> 24) & 255]
const be = n => [(n >>> 24) & 255, (n >> 16) & 255, (n >> 8) & 255, n & 255]
const JPEG = [0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]
const comments = list => { const vendor = enc('mote'); return concat([le(vendor.length), vendor, le(list.length), ...list.flatMap(s => [le(enc(s).length), enc(s)])]) }
const flacPic = (mime, bytes) => concat([be(3), be(enc(mime).length), enc(mime), be(0), new Uint8Array(16), be(bytes.length), bytes])
const b64 = b => Buffer.from(b).toString('base64')
// Ogg pages: packets are laced into 255-byte segments; a page holds at most 255 segments
function ogg (packets, { serial = 1, other = null, perPage = 255 } = {}) {
  const segs = []
  for (const p of packets) { let o = 0; for (;;) { const n = Math.min(255, p.length - o); segs.push(p.subarray(o, o + n)); o += n; if (n < 255) break } }
  const pages = []
  for (let i = 0; i < segs.length; i += perPage) {
    const s = segs.slice(i, i + perPage)
    pages.push(concat([enc('OggS'), [0, 0], new Uint8Array(8), le(serial), le(pages.length), [0, 0, 0, 0], [s.length], s.map(x => x.length), ...s]))
    if (other && i === 0) pages.push(concat([enc('OggS'), [0, 0], new Uint8Array(8), le(other), [0, 0, 0, 0], [0, 0, 0, 0], [1], [3], [7, 7, 7]]))
  }
  return concat(pages)
}

describe('readTags: Ogg Vorbis and Opus', () => {
  const opusHead = concat([enc('OpusHead'), new Uint8Array(11)])
  it('reads OpusTags with a METADATA_BLOCK_PICTURE cover', async () => {
    const tags = concat([enc('OpusTags'), comments(['TITLE=Ch 1', 'ALBUM=Book', 'ARTIST=Author', 'TRACKNUMBER=1', 'METADATA_BLOCK_PICTURE=' + b64(flacPic('image/jpeg', JPEG))])])
    const t = await readTags(fileOf('a.opus', ogg([opusHead, tags])))
    expect(t).toMatchObject({ title: 'Ch 1', album: 'Book', artist: 'Author', track: 1 })
    expect(t.picture.size).toBe(JPEG.length)
  })
  it('reads Vorbis comments, skipping another stream\'s pages', async () => {
    const id = concat([[1], enc('vorbis'), new Uint8Array(23)])
    const tags = concat([[3], enc('vorbis'), comments(['TITLE=Song', 'GENRE=Spoken Word']), [1]])
    const t = await readTags(fileOf('a.ogg', ogg([id, tags], { other: 9, perPage: 1 })))
    expect(t).toEqual({ title: 'Song', genre: 'Spoken Word' })
  })
  it('passes over a Skeleton stream that comes first', async () => {
    const fishead = concat([enc('fishead'), [0], new Uint8Array(56)])
    const fisbone = concat([enc('fisbone'), [0], new Uint8Array(44)])
    const tags = concat([enc('OpusTags'), comments(['TITLE=Ch 2'])])
    const t = await readTags(fileOf('a.opus', concat([ogg([fishead], { serial: 7 }), ogg([opusHead, tags], { serial: 3 }), ogg([fisbone], { serial: 7 })])))
    expect(t).toEqual({ title: 'Ch 2' })
  })
  it('reads more when a big picture runs past the first look, but never past the cap', async () => {
    const pic = new Uint8Array(TAG_LIMITS.oggFirst * 2); pic.set(JPEG)
    const tags = concat([enc('OpusTags'), comments(['METADATA_BLOCK_PICTURE=' + b64(flacPic('image/jpeg', pic))])])
    const f = fileOf('a.opus', ogg([opusHead, tags]))
    expect((await readTags(f)).picture.size).toBe(pic.length)
    const huge = new Uint8Array(TAG_LIMITS.ogg); huge.set(JPEG)
    const bytes = ogg([opusHead, concat([enc('OpusTags'), comments(['METADATA_BLOCK_PICTURE=' + b64(flacPic('image/jpeg', huge))])])])
    const tooBig = fileOf('b.opus', bytes)
    let asked = 0
    const read = async (s, n) => { asked += n; return bytes.slice(s, s + n) }
    expect(await readTags(tooBig, { read })).toEqual({})
    expect(asked).toBeLessThanOrEqual(TAG_LIMITS.ogg)
  })
  it('is not Ogg, lost sync, too many pages, or a broken picture', async () => {
    expect(oggComments(enc('RIFF....'))).toBeNull()
    expect(oggComments(concat([ogg([opusHead]), enc('XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX')]))).toEqual({})
    expect(oggComments(ogg([opusHead]).subarray(0, 20))).toEqual({ more: true })
    expect(oggComments(ogg([opusHead]).subarray(0, 28))).toEqual({ more: true })
    expect(oggComments(ogg([opusHead, new Uint8Array(100)]).subarray(0, 60))).toEqual({ more: true })
    const endless = ogg([new Uint8Array(255 * (TAG_LIMITS.oggPages + 2))], { perPage: 1 })
    expect(oggComments(endless)).toEqual({})
    expect(parseOggComments(concat([enc('OpusTags'), comments(['METADATA_BLOCK_PICTURE=!!notbase64', 'METADATA_BLOCK_PICTURE=' + b64([1, 2, 3])])]))).toEqual({})
    expect(parseOggComments(enc('something else'))).toEqual({})
    expect(parseOggComments(concat([enc('OpusTags'), [255, 255, 255, 127]]))).toEqual({}) // vendor length past the end
    expect(parseOggComments(concat([enc('OpusTags'), le(0), [9, 9]]))).toEqual({}) // count cut short
    expect(parseOggComments(concat([enc('OpusTags'), le(0), le(1), le(9999), enc('TITLE=x')]))).toEqual({}) // comment past the end
    expect(await readTags(fileOf('x.ogg', enc('not an ogg file at all')))).toBeNull()
    expect(await readTags(fileOf('x.ogg', ogg([opusHead])))).toEqual({}) // file ends before the comments
  })
})

describe('readTags: FLAC duration and long metadata', () => {
  const block = (type, body, last) => concat([[type | (last ? 0x80 : 0)], [(body.length >> 16) & 255, (body.length >> 8) & 255, body.length & 255], body])
  const streaminfo = (rate, total) => { const b = new Uint8Array(34); b[10] = rate >> 12; b[11] = (rate >> 4) & 255; b[12] = (rate & 15) << 4; b[13] = Math.floor(total / 4294967296) & 15; b.set(be(total >>> 0), 14); return b }
  it('reads the running time from STREAMINFO', () => {
    expect(parseFlac(concat([enc('fLaC'), block(0, streaminfo(44100, 44100 * 125), true)])).dur).toBe(125)
  })
  it('reads on to a picture after a big padding block', async () => {
    const pad = new Uint8Array(TAG_LIMITS.flacFirst * 2)
    const bytes = concat([enc('fLaC'), block(0, streaminfo(48000, 48000 * 60)), block(1, pad), block(6, flacPic('image/png', JPEG), true), new Uint8Array(1000)])
    const t = await readTags(fileOf('a.flac', bytes))
    expect(t.dur).toBe(60)
    expect(t.picture.type).toBe('image/png')
  })
  it('stops at a block past the cap', async () => {
    const bytes = concat([enc('fLaC'), [1, 0x7f, 0xff, 0xff], new Uint8Array(TAG_LIMITS.flacFirst + 10)])
    let asked = 0
    const f = fileOf('a.flac', bytes)
    const read = async (s, n) => { asked += n; return bytes.slice(s, s + n) }
    expect(await readTags(f, { read })).toEqual({})
    expect(asked).toBeLessThanOrEqual(TAG_LIMITS.flacFirst + 10)
  })
  it('a picture block that lies about its lengths gives no picture', () => {
    const bad = [concat([be(3), be(999)]), concat([be(3), be(0), be(0), new Uint8Array(16), be(50), [1]]), concat([be(3), be(0), be(9999)]), new Uint8Array(3)]
    for (const b of bad) expect(parseFlac(concat([enc('fLaC'), block(6, b, true)])).picture).toBeUndefined()
  })
  it('reads on when the first look ends inside a block header', async () => {
    // STREAMINFO, then padding that ends 2 bytes before the first look does: the picture's header is cut
    const pad = new Uint8Array(TAG_LIMITS.flacFirst - 4 - 38 - 4 - 2)
    const bytes = concat([enc('fLaC'), block(0, streaminfo(48000, 48000 * 60)), block(1, pad), block(6, flacPic('image/png', JPEG), true), new Uint8Array(100)])
    expect(parseFlac(bytes.subarray(0, TAG_LIMITS.flacFirst)).more).toBe(TAG_LIMITS.flacFirst + 2)
    const t = await readTags(fileOf('a.flac', bytes))
    expect(t.picture.type).toBe('image/png')
    expect(t.more).toBeUndefined()
  })
  it('gives up after a bounded number of extra reads', async () => {
    const blocks = Array.from({ length: 40 }, () => block(1, new Uint8Array(TAG_LIMITS.flacFirst)))
    const bytes = concat([enc('fLaC'), ...blocks, block(4, comments(['TITLE=late']), true)])
    let reads = 0
    const read = async (s, n) => { reads++; return bytes.slice(s, s + n) }
    expect(await readTags(fileOf('a.flac', bytes), { read })).toEqual({})
    expect(reads).toBeLessThan(20)
  })
  it('a FLAC without the fLaC marker is null', async () => {
    expect(await readTags(fileOf('a.flac', new Uint8Array(100)))).toBeNull()
  })
})

describe('readTags: ID3 extras', () => {
  it('skips an extended header (v2.3 and v2.4)', () => {
    const frames = id3Frame('TIT2', text('X'))
    const v4 = concat([enc('ID3'), [4, 0, 0x40], ss(6 + frames.length), ss(6), [1, 0], frames])
    expect(parseId3(v4).title).toBe('X')
    const f3 = id3Frame('TIT2', text('Y'), 3)
    const v3 = concat([enc('ID3'), [3, 0, 0x40], ss(10 + f3.length), be(6), new Uint8Array(6), f3])
    expect(parseId3(v3).title).toBe('Y')
  })
  it('undoes v2.3 unsynchronisation, so a cover comes out whole', () => {
    const apic = concat([[0], enc('image/jpeg'), [0], [3], [0], [0xff, 0xd8, 0xff, 0xe0]])
    const frame = id3Frame('APIC', apic, 3)
    const synced = []
    for (const v of frame) { synced.push(v); if (v === 0xff) synced.push(0) }
    const bytes = concat([enc('ID3'), [3, 0, 0x80], ss(synced.length), synced])
    const t = parseId3(bytes)
    expect(t.picture.size).toBe(4)
  })
  it('reads no more than the cap of a huge tag', async () => {
    const head = concat([enc('ID3'), [4, 0, 0], ss(0x0fffffff)])
    let asked = 0
    const read = async (s, n) => { asked = Math.max(asked, n); return concat([head, new Uint8Array(Math.max(0, n - 10))]).subarray(0, n) }
    await readTags({ name: 'a.mp3', length: 1 << 30 }, { read })
    expect(asked).toBe(TAG_LIMITS.id3)
  })
})

describe('readTags: MP4 and Matroska through the same door', () => {
  const box = (type, ...body) => { const b = concat(body); return concat([be(b.length + 8), [...type].map(c => c.charCodeAt(0)), b]) }
  it('reads an m4b cover (the format audiobooks come in)', async () => {
    const data = v => box('data', be(13), be(0), v)
    const meta = box('meta', [0, 0, 0, 0], box('hdlr', new Uint8Array(25)), box('ilst', box('covr', data(JPEG)), box('\xa9alb', box('data', be(1), be(0), enc('Book')))))
    const file = concat([box('ftyp', enc('M4B '), be(0)), box('moov', box('udta', meta))])
    const t = await readTags(fileOf('Book.m4b', file))
    expect(t.album).toBe('Book')
    expect(t.picture.size).toBe(JPEG.length)
    expect(await readTags(fileOf('b.m4a', box('ftyp', be(0))))).toBeNull()
    expect(await readTags(fileOf('c.mp4', concat([box('ftyp', be(0)), box('moov', box('free')) ])))).toEqual({})
  })
  it('reads Matroska, and no picture is no picture', async () => {
    expect(await readTags(fileOf('a.mkv', new Uint8Array(64)))).toBeNull()
    const el = (id, body) => concat([id, [0x80 | body.length], body])
    const mkv = concat([el([0x1a, 0x45, 0xdf, 0xa3], [1]), [0x18, 0x53, 0x80, 0x67, 0x01, 0, 0, 0, 0, 0, 0, 20], el([0x1f, 0x43, 0xb6, 0x75], new Uint8Array(18))])
    expect(await readTags(fileOf('a.webm', mkv))).toEqual({})
  })
  it('names a reader by extension, or none', () => {
    expect(['a.MP3', 'b.flac', 'c.opus', 'd.oga', 'e.m4b', 'f.mov', 'g.mka', 'h.webm'].map(readerFor)).toEqual(['id3', 'flac', 'ogg', 'ogg', 'mp4', 'mp4', 'mkv', 'mkv'])
    expect(readerFor('a.wav')).toBeNull()
    expect(readerFor('noext')).toBeNull()
  })
  it('an mp3 without ID3 is null (nothing to learn, not a failure)', async () => {
    expect(await readTags(fileOf('a.mp3', new Uint8Array(4096)))).toBeNull()
  })
})

describe('fileReader', () => {
  it('reads exactly what exists, nothing for a read past the end', async () => {
    const f = fileOf('x.mp3', Uint8Array.from({ length: 50 }, (_, i) => i))
    const read = fileReader(f)
    expect([...(await read(48, 10))]).toEqual([48, 49])
    expect((await read(60, 10)).length).toBe(0)
  })
  it('asks for peek reads, so the bridge does not count them as playback', async () => {
    const asked = []
    const f = { length: 10, stream: o => { asked.push(o); return new Blob([new Uint8Array(o.end - o.start + 1)]).stream() } }
    await fileReader(f)(2, 3)
    await readRange(f, 0, 1)
    expect(asked).toEqual([{ start: 2, end: 4, peek: true }, { start: 0, end: 1 }])
  })
  it('throws ShortRead when the peers deliver less than exists', async () => {
    const slow = { length: 100, stream: () => new Blob([new Uint8Array(3)]).stream() }
    await expect(fileReader(slow)(0, 10)).rejects.toBeInstanceOf(ShortRead)
    await expect(readTags({ ...slow, name: 'a.mp3' })).rejects.toMatchObject({ name: 'ShortRead' })
  })
})

describe('readTags: how long an MP3 is', () => {
  // an MPEG 1 layer III frame header: 64 kbit/s (5), 44100 Hz, mono; the frame is 208 bytes
  const frame = (rate = 5, b1 = 0xfb, mode = 0xc0) => { const f = new Uint8Array(208); f.set([0xff, b1, rate << 4, mode]); return f }
  const u32 = n => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]
  it('by its constant bit rate', () => {
    const b = concat([frame(), frame(), frame()])
    expect(mp3Duration(b, 8000 * 60)).toBe(60)
    expect(mp3Duration(concat([new Uint8Array(10), b]), 8000 * 60 + 10)).toBe(60)
  })
  it('by the count an encoder left (Xing, Info, VBRI)', () => {
    const x = frame(); x.set(enc('Xing'), 21); x.set([0, 0, 0, 1], 25); x.set(u32(44100), 29)
    expect(mp3Duration(concat([x, frame()]), 1)).toBe(1152)
    const v = frame(); v.set(enc('VBRI'), 36); v.set(u32(44100), 50)
    expect(mp3Duration(concat([v, frame()]), 1)).toBe(1152)
  })
  it('MPEG 2 at half the rate', () => {
    // 64 kbit/s is entry 8 there, 22050 Hz: 208 bytes a frame, 576 samples
    const f = frame(8, 0xf3); const x = frame(8, 0xf3); x.set(enc('Info'), 13); x.set([0, 0, 0, 1], 17); x.set(u32(22050), 21)
    expect(mp3Duration(concat([f, f]), 8000 * 9)).toBe(9)
    expect(mp3Duration(concat([x, f]), 1)).toBe(576)
  })
  it('nothing for bytes that only look like a frame', () => {
    expect(mp3Duration(concat([frame(), new Uint8Array(300)]), 9e9)).toBeUndefined()
    for (const f of [frame(0), frame(15), frame(5, 0xeb), frame(5, 0xfd)]) expect(mp3Duration(concat([f, f]), 9e9)).toBeUndefined()
    expect(mp3Duration(new Uint8Array(0), 5)).toBeUndefined()
  })
  it('is learned with the tags or without any, and a cap reached there keeps the tags', async () => {
    const body = concat(Array.from({ length: 40 }, () => frame()))
    const tagged = concat([id3([id3Frame('TIT2', text('T'))]), body])
    expect(await readTags(fileOf('a.mp3', tagged))).toMatchObject({ title: 'T', dur: body.length / 8000 })
    expect(await readTags(fileOf('a.mp3', body))).toEqual({ dur: body.length / 8000 })
    const f = fileOf('a.mp3', tagged); const real = fileReader(f)
    const failing = name => ({ read: (s, l) => l >= 4000 ? Promise.reject(Object.assign(new Error('x'), { name })) : real(s, l) })
    expect(await readTags(f, failing('PeekLimit'))).toMatchObject({ title: 'T' })
    await expect(readTags(f, failing('ShortRead'))).rejects.toThrow('x')
  })
})
