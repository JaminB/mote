import { describe, it, expect, vi } from 'vitest'
import { readRange, readTags, thumbnail, TAG_KEYS } from '../js/tags.js'

const fileOf = (name, bytes) => ({
  name, length: bytes.length,
  stream: ({ start, end }) => new Blob([bytes.slice(start, end + 1)]).stream()
})
const enc = s => new TextEncoder().encode(s)
const ss = n => [(n >> 21) & 127, (n >> 14) & 127, (n >> 7) & 127, n & 127]
const concat = parts => Uint8Array.from(parts.flatMap(p => [...p]))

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
