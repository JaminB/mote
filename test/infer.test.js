import { entry } from './fixtures.js'
import { describe, it, expect } from 'vitest'
import { parseFile, classifyTorrent, kindOf, extOf, lastEpisode, title } from '../js/infer.js'
import { identifyAll } from '../js/naming.js'

describe('extOf / kindOf', () => {
  it.each([
    ['a/b.MKV', 'mkv', 'video'], ['x.flac', 'flac', 'audio'], ['c.PNG', 'png', 'image'],
    ['s.srt', 'srt', 'subtitle'], ['r.nfo', 'nfo', 'text'], ['noext', '', 'other'], ['a.zzz', 'zzz', 'other']
  ])('%s', (p, ext, kind) => { expect(extOf(p)).toBe(ext); expect(kindOf(p)).toBe(kind) })
  it('takes music-only formats no browser decodes as audio (the dock converts them), not a film\'s other soundtracks', () => {
    for (const p of ['a.ape', 'b.wv', 'c.tta', 'd.mpc', 'e.tak', 'f.wma']) expect(kindOf(p)).toBe('audio')
    for (const p of ['Film.ac3', 'Film.dts', 'Film.eac3']) expect(kindOf(p)).toBe('other')
  })
})

describe('parseFile: video', () => {
  it('reads a scene-style movie name', () => {
    const m = parseFile('Dune.Part.Two.2024.2160p.WEB-DL.DDP5.1.Atmos.HDR10.x265-GROUP.mkv', 5)
    expect(m).toMatchObject({ kind: 'video', title: 'Dune Part Two', year: 2024, resolution: '2160p', source: 'WEB-DL', vcodec: 'x265', hdr: 'HDR10', group: 'GROUP', size: 5 })
    expect(m.label).toBe('Dune Part Two (2024)')
  })
  it('reads SxxExx episodes and labels them', () => {
    const m = parseFile('The.Show.S02E07.720p.HDTV.x264-ABC.mp4')
    expect(m).toMatchObject({ show: 'The Show', season: 2, episode: 7, resolution: '720p', source: 'HDTV' })
    expect(m.label).toBe('The Show · S02E07')
  })
  it('reads double episodes and NxNN style', () => {
    expect(parseFile('Show.S01E01-E02.mkv')).toMatchObject({ season: 1, episode: 1, episodeEnd: 2 })
    expect(parseFile('Show 3x05.mkv')).toMatchObject({ season: 3, episode: 5 })
  })
  it('reads S01E01E02 and S01E01-02; a trailing number is not a release group', () => {
    expect(parseFile('Show.S01E01E02.mkv')).toMatchObject({ season: 1, episode: 1, episodeEnd: 2 })
    const m = parseFile('Show.S01E01-02.mkv')
    expect(m).toMatchObject({ season: 1, episode: 1, episodeEnd: 2 })
    expect(m.group).toBeUndefined()
    expect(parseFile('News 2020-01-02.mkv').group).toBeUndefined()
  })
  it('uses the last plausible year ("2001 A Space Odyssey (1968)")', () => {
    const m = parseFile('2001 A Space Odyssey (1968) BRRip 1080p.mkv')
    expect(m).toMatchObject({ title: '2001 A Space Odyssey', year: 1968, source: 'BRRip', resolution: '1080p' })
  })
  it('normalises 4k/UHD to 2160p and source tags', () => {
    expect(parseFile('Movie.2020.4K.BluRay.mkv')).toMatchObject({ resolution: '2160p', source: 'BluRay' })
    expect(parseFile('Movie.2020.AMZN.WEBRip.mkv').source).toBe('WEBRip')
  })
  it('drops a leading [Group] tag and reads audio codec', () => {
    const m = parseFile('[Fansub] Cool Anime - 05 [1080p] AAC.mkv')
    expect(m.title).toContain('Cool Anime')
    expect(m.acodec).toBe('AAC')
  })
  it('falls back to the folder when the filename has no title', () => {
    expect(parseFile('Great Show/Season 1/S01E03.mkv')).toMatchObject({ show: 'Great Show', season: 1, episode: 3 })
    expect(parseFile('My Film (2011)/1080p.mkv').title).toBe('My Film')
  })
})

describe('title case', () => {
  it('capitalises words without breaking accents or apostrophes', () => {
    expect(parseFile('amélie.2001.mkv').title).toBe('Amélie')
    expect(parseFile('greys.o\'brien.and.grey\'s.2001.mkv').title).toBe('Greys O\'brien and Grey\'s')
  })
  it('keeps small words small, except first, last and after a colon or a dash', () => {
    expect(title('echoes of tessaly')).toBe('Echoes of Tessaly')
    expect(title('night shift at kessler\'s')).toBe('Night Shift at Kessler\'s')
    expect(title('paper moons over calder')).toBe('Paper Moons over Calder')
    expect(title('the end of the line')).toBe('The End of the Line')
    expect(title('what we are made of')).toBe('What We Are Made Of')
    expect(title('harbor lights: the return of a ship')).toBe('Harbor Lights: The Return of a Ship')
    expect(title('harbor lights - a new tide')).toBe('Harbor Lights - A New Tide')
    expect(title('state-of-the-art machines')).toBe('State-of-the-Art Machines')
    expect(title('2nd street in 3 acts')).toBe('2nd Street in 3 Acts')
    expect(title('a')).toBe('A')
    // a number is not the first or the last word; out, up and off end phrases as often as not
    expect(title('2001 a quiet orbit')).toBe('2001 A Quiet Orbit')
    expect(title('drift out 2')).toBe('Drift Out 2')
    expect(title('grown up in the city')).toBe('Grown Up in the City')
    expect(title('12 34')).toBe('12 34')
    expect(title('')).toBe('')
  })
  it('leaves words someone already cased as they are, and cases the rest', () => {
    expect(title('Echoes of Tessaly')).toBe('Echoes of Tessaly')
    expect(title('Night Shift at Kessler\'s')).toBe('Night Shift at Kessler\'s')
    expect(title('iPhone stories')).toBe('iPhone Stories')
    expect(title('echoes of tessaly Extended')).toBe('Echoes of Tessaly Extended')
    expect(parseFile('echoes.of.tessaly.Extended.2019.1080p.mkv').title).toBe('Echoes of Tessaly Extended')
    expect(parseFile('harbor.Lights.S01E01.mkv').show).toBe('Harbor Lights')
    expect(title('ECHOES OF TESSALY')).toBe('ECHOES OF TESSALY')
    expect(title('echoes of tessaly II')).toBe('Echoes of Tessaly II')
    expect(parseFile('Paper Moons over Calder (2016)/Paper Moons over Calder (2016) 1080p.mkv').title).toBe('Paper Moons over Calder')
    expect(parseFile('Night Shift at Kessler\'s S01/Night Shift at Kessler\'s - S01E01.mkv').show).toBe('Night Shift at Kessler\'s')
    expect(parseFile('paper.moons.over.calder.2016.1080p.mkv').title).toBe('Paper Moons over Calder')
  })
})

describe('parseFile: audio', () => {
  it('reads artist/album/track from folders', () => {
    const m = parseFile('Björk/Homogenic (1997)/03 - Jóga.flac')
    expect(m).toMatchObject({ kind: 'audio', artist: 'Björk', album: 'Homogenic', year: 1997, track: 3, title: 'Jóga' })
    expect(m.label).toBe('03 · Jóga')
  })
  it('splits "Artist - Album" folders and "Artist - Title" files', () => {
    expect(parseFile('Daft Punk - Discovery/01 One More Time.mp3')).toMatchObject({ artist: 'Daft Punk', album: 'Discovery', track: 1 })
    expect(parseFile('Loose/Artist X - Song Y.mp3')).toMatchObject({ artist: 'Artist X', title: 'Song Y' })
  })
  it('records disc numbers and skips disc folders as albums', () => {
    expect(parseFile('Band/Album/CD2/04. Song.mp3')).toMatchObject({ disc: 2, album: 'Album', artist: 'Band', track: 4 })
  })
  it('handles a bare filename', () => expect(parseFile('song.mp3')).toMatchObject({ title: 'song', kind: 'audio' }))
})

describe('parseFile: other', () => {
  it('cleans the title of non-media files', () => expect(parseFile('some_readme.nfo').title).toBe('some readme'))
})

describe('classifyTorrent', () => {
  const f = (p, l = 10) => ({ m: parseFile(p, l), l })
  it('one video is a movie', () => expect(classifyTorrent([f('A.2020.mkv'), f('A.srt')])).toMatchObject({ kind: 'movie', media: 1, size: 20 }))
  it('several episodes are a series', () => {
    const c = classifyTorrent([f('S.S01E01.mkv'), f('S.S01E02.mkv'), f('S.S02E01.mkv')])
    expect(c).toMatchObject({ kind: 'series', detail: '2 seasons · 3 episodes' })
  })
  it('the same episode number of two shows is two episodes, two qualities of one are one', () => {
    expect(classifyTorrent([f('Night.Harbor.S01E01.mkv'), f('Old.Serial.S01E01.mkv')])).toMatchObject({ kind: 'series', detail: '1 season · 2 episodes' })
    expect(classifyTorrent([f('Night.Harbor.S01E01.720p.mkv'), f('Night Harbor S01E01 1080p.mkv')])).toMatchObject({ kind: 'episode', detail: '2 versions' })
  })
  it('counts files known only by number (an index entry without its full list)', () => {
    const c = classifyTorrent([f('A.2020.mkv')], { subtitle: 2, other: 1, image: 0, bogus: -1, x: 1.5 })
    expect(c.counts).toMatchObject({ video: 1, subtitle: 2, other: 1, image: 0 })
    expect(c.counts.bogus).toBeUndefined()
    expect(c.kind).toBe('movie')
    expect(classifyTorrent([], { image: 3 })).toMatchObject({ kind: 'images', detail: '3 images' })
  })
  it('a sample is neither a video nor an episode, with or without the full list', () => {
    // samples are recognised among siblings (naming.js), as the library derives them
    const named = paths => { const fs = paths.map(p => ({ p, l: 10 })); identifyAll(fs, '').forEach((m, i) => { fs[i].m = m }); return fs }
    const f = p => named([p])[0]
    const full = named(['Movie (2001)/Movie.2001.mkv', 'Movie (2001)/Sample/sample.mkv'])
    expect(classifyTorrent(full)).toMatchObject({ kind: 'movie', media: 1 })
    const ep = named(['Show/Show.S01E01.mkv', 'Show/Sample/Show.S01E01.sample.mkv'])
    const whole = classifyTorrent(ep)
    const partial = classifyTorrent([ep[0]], { sample: 1 }) // the index keeps media files only, samples as a count
    expect(partial).toMatchObject({ kind: whole.kind, detail: whole.detail, media: whole.media })
    expect(f('x.mkv').m.kind).toBe('video')
    expect(classifyTorrent(named(['S/S.S01E01.mkv', 'S/S.S01E02.mkv', 'S/Sample/S.S01E01.sample.mkv']))).toMatchObject({ kind: 'series', detail: '1 season · 2 episodes' })
  })
  it('several unrelated videos are "video"', () => expect(classifyTorrent([f('a.mkv'), f('b.mkv')])).toMatchObject({ kind: 'video', detail: '2 videos' }))
  it('one album is an album, mixed albums are music, one file is a track', () => {
    expect(classifyTorrent([f('X/Al/01 a.mp3'), f('X/Al/02 b.mp3')]).kind).toBe('album')
    expect(classifyTorrent([f('X/Al/01 a.mp3'), f('Y/Bl/01 b.mp3')]).kind).toBe('music')
    expect(classifyTorrent([f('a.mp3')])).toMatchObject({ kind: 'track', detail: '1 track' })
  })
  it('images and unknowns', () => {
    expect(classifyTorrent([f('a.jpg'), f('b.png')])).toMatchObject({ kind: 'images', detail: '2 images' })
    expect(classifyTorrent([f('a.zip')]).kind).toBe('other')
  })
})

describe('parseFile: audiobook files', () => {
  it('reads .m4b as audio', () => expect(kindOf('Book.m4b')).toBe('audio'))
})

describe('classifyTorrent: audiobooks', () => {
  const c = (paths, type = 'chapter', unit = () => 'u', book = () => 'B') => classifyTorrent(paths.map(p => ({ p, l: 1, m: { ...parseFile(p), type, unit: unit(p), bookId: book(p) } })))
  it('counts chapters once however many formats, and books when there are several', () => {
    expect(c(['1.mp3', '2.mp3'])).toMatchObject({ kind: 'audiobook', detail: '2 chapters', media: 2 })
    expect(c(['1.mp3', '2.mp3', '1.ogg', '2.ogg'], 'chapter', p => p.slice(-3)).detail).toBe('2 chapters')
    expect(c(['a.m4b'])).toMatchObject({ kind: 'audiobook', detail: '' })
    expect(c(['a.m4b', 'b.m4b'], 'chapter', p => p, p => p).detail).toBe('2 books')
    expect(entry(['Jane Austen/Emma (Unabridged)/Chapter 1.mp3', 'Jane Austen/EMMA (Unabridged)/Chapter 1.mp3']).files.map(f => f.m.bookId)).toEqual(['jane-austen~emma', 'jane-austen~emma']) // the catalog's one book
    expect(c(['1.mp3', '2.mp3'], 'track').kind).toBe('album')
  })
})

describe('media uplift: episodes and films at torrent level', () => {
  const named = (paths, n = '') => { const fs = paths.map(p => Array.isArray(p) ? { p: p[0], l: p[1] } : { p, l: 2 ** 30 }); const ms = identifyAll(fs, n); return fs.map((f, i) => ({ ...f, m: ms[i] })) }
  it('a lone episode, in one quality or two, is an episode', () => {
    expect(classifyTorrent(named(['Night.Harbor.S01E03.mkv']))).toMatchObject({ kind: 'episode', detail: '' })
    expect(classifyTorrent(named(['X/Night.Harbor.S01E03.720p.mkv', 'X/Night.Harbor.S01E03.1080p.mkv']))).toMatchObject({ kind: 'episode', detail: '2 versions' })
    expect(classifyTorrent(named(['X/Night.Harbor.S01E03.mkv', 'X/Night.Harbor.S01E04.mkv', 'X/Night.Harbor.S01E04.720p.mkv']))).toMatchObject({ kind: 'series', detail: '1 season · 2 episodes' })
  })
  it('a film with its trailer, or in parts, is a film', () => {
    expect(classifyTorrent(named([['F (1925)/F (1925).mkv', 2 ** 30], ['F (1925)/Trailer.mp4', 2 ** 20]])).kind).toBe('movie')
    expect(classifyTorrent(named([1, 2, 3].map(n => [`Glass Hours 1926/Glass Hours part ${n}.avi`, 2 ** 28]))).kind).toBe('movie')
  })
  it('reads every episode of a chain and leaves no stray bracket in a title', () => {
    expect(parseFile('Night.Harbor.S01E01E02E03.mkv')).toMatchObject({ season: 1, episode: 1, episodeEnd: 3 })
    expect(parseFile('Night.Harbor.S01E04-05.mkv')).toMatchObject({ episode: 4, episodeEnd: 5 })
    expect(parseFile('Night.Harbor.S01E04-E04.mkv').episodeEnd).toBeUndefined()
    expect(parseFile('[Grp] Hoshi no Uta - NCOP [1080p].mkv').title).toBe('Hoshi No Uta - NCOP')
    expect(lastEpisode('')).toBeUndefined()
  })
})
