import { describe, it, expect } from 'vitest'
import {
  identify, identifyAll, resolve, applyOverride, subtitleInfo, subtitlesFor, artworkFor, slug, sortTitle,
  EXTRA_SUFFIXES, EXTRA_FOLDERS, MOVIE_MIN_BYTES, MOVIE_MIN_SECONDS, hintsUndecodableAudio
} from '../js/naming.js'

const GB = 1024 ** 3
const MB = 1024 ** 2
const all = (paths, name = '') => identifyAll(paths.map(p => Array.isArray(p) ? { p: p[0], l: p[1] } : { p, l: GB }), name)

describe('slug / sortTitle', () => {
  it.each([
    ['Amélie', 'amelie'], ['千と千尋', '千と千尋'], ['がっこう', 'がっこう'], ['Tom & Jerry', 'tom-and-jerry'],
    ['  The Matrix (1999) ', 'the-matrix-1999'], ['', ''], [null, '']
  ])('slug(%s)', (s, want) => expect(slug(s)).toBe(want))
  it('drops leading articles for sorting', () => {
    expect(sortTitle('The Matrix')).toBe('matrix')
    expect(sortTitle('A Quiet Place')).toBe('quiet place')
    expect(sortTitle('An Education')).toBe('education')
    expect(sortTitle('Them')).toBe('them')
    expect(sortTitle(undefined)).toBe('')
  })
})

describe('identify: movies', () => {
  it.each([
    ['Heat (1995)/Heat (1995).mkv', { title: 'Heat', year: 1995 }],
    ['Dune.Part.Two.2024.2160p.WEB-DL.DDP5.1.Atmos.HDR10.x265-GROUP.mkv', { title: 'Dune Part Two', year: 2024, resolution: '2160p' }],
    ['2001 A Space Odyssey (1968) BRRip 1080p.mkv', { title: '2001 A Space Odyssey', year: 1968 }],
    ['1917 (2019).mkv', { title: '1917', year: 2019 }],
    ['Blade Runner 2049 (2017).mkv', { title: 'Blade Runner 2049', year: 2017 }],
    ['My Film (2011)/1080p.mkv', { title: 'My Film' }]
  ])('%s', (p, want) => expect(identify(p, GB)).toMatchObject({ type: 'movie', ...want }))

  it('reads {edition-…} and scene edition words', () => {
    expect(identify('Blade Runner (1982) {edition-Final Cut}.mkv')).toMatchObject({ type: 'movie', title: 'Blade Runner', year: 1982, edition: 'Final Cut' })
    expect(identify('Aliens.1986.Extended.1080p.BluRay.mkv').edition).toBe('Extended')
    expect(identify('Movie.2001.Directors.Cut.mkv').edition).toBe('Director\'s Cut')
    expect(identify('Movie.2001.Director\'s.Cut.720p.mkv').edition).toBe('Director\'s Cut')
    expect(identify('Movie.2001.DC.720p.mkv').edition).toBe('Director\'s Cut')
    expect(identify('Movie.2001.IMAX.mkv').edition).toBe('IMAX')
    expect(identify('Extended Family (2001).mkv').edition).toBeUndefined() // before the year: title
  })

  it('reads id tags from the file or a folder and keeps them out of the title', () => {
    expect(identify('Dune (2021) {tmdb-438631}/Dune (2021).mkv')).toMatchObject({ title: 'Dune', year: 2021, ids: { tmdb: '438631' } })
    expect(identify('Movie (2010) {imdb-tt1234567}.mkv')).toMatchObject({ title: 'Movie', ids: { imdb: 'tt1234567' } })
    expect(identify('Movie (2010) [imdbid-tt7].mkv').ids).toEqual({ imdb: 'tt7' })
    expect(identify('Heat (1995).mkv').ids).toBeUndefined()
  })

  it('reads a version label', () => {
    expect(identify('Heat (1995) - 1080p.mkv')).toMatchObject({ title: 'Heat', year: 1995, version: '1080p' })
  })

  it.each([
    ['Movie (2010) - pt1.avi', 1], ['Movie (2010) - pt2.avi', 2], ['Movie.2010.CD1.avi', 1], ['Movie (2010) - disc2.avi', 2],
    ['Movie (2010) part3.avi', 3], ['Movie (2010) dvd1.avi', 1], ['Movie (2010) - disk1.avi', 1], ['Movie (2010) cd 2.avi', 2]
  ])('split part %s', (p, part) => expect(identify(p)).toMatchObject({ part, title: 'Movie', year: 2010, stack: expect.any(String) }))

  it('leaves a title that ends in "Part 2" alone', () => {
    const m = identify('Harry Potter and the Deathly Hallows Part 2 (2011).mkv')
    expect(m.part).toBeUndefined()
    expect(m.title).toContain('Part 2')
  })

  it('stacks parts of one film under one key', () => {
    expect(identify('X/Movie (2010) - pt1.avi').stack).toBe(identify('X/Movie (2010) - pt2.avi').stack)
  })

  it('an undated small video is other; a large one is a movie', () => {
    expect(identify('clip.mp4', 10 * MB)).toMatchObject({ type: 'other' })
    expect(identify('Long Video.mkv', 2 * GB)).toMatchObject({ type: 'movie' })
    expect(identify('Long Video.mkv', 2 * GB).year).toBeUndefined()
    expect(identify('Long Video.mkv', MOVIE_MIN_BYTES).type).toBe('movie')
  })
})

describe('identify: extras', () => {
  it.each(EXTRA_SUFFIXES)('-%s suffix', s => {
    expect(identify(`Heat (1995)/Heat (1995)-${s}.mkv`)).toMatchObject({ type: 'extra', extra: s, owner: 'Heat (1995)' })
  })
  it.each(Object.entries(EXTRA_FOLDERS))('%s/ folder', (folder, type) => {
    const name = folder.replace(/\b\w/g, c => c.toUpperCase())
    expect(identify(`Heat (1995)/${name}/Making Of.mkv`)).toMatchObject({ type: 'extra', extra: type, extraTitle: 'Making Of', owner: 'Heat (1995)' })
    expect(identify(`Heat (1995)/${folder.toLowerCase()}/clip.mkv`).type).toBe('extra')
  })
  it('a suffix with a space before the dash is a version label, not an extra', () => {
    expect(identify('Heat (1995) - trailer.mkv').type).toBe('movie')
  })
  it('marks samples by name or folder', () => {
    expect(identify('Movie.2019/Sample/movie-sample.mkv')).toMatchObject({ sample: true, type: 'other' })
    expect(identify('Movie.2019.sample.mkv').sample).toBe(true)
    expect(identify('Movie_sample.mkv').sample).toBe(true)
    expect(identify('Samples of Life (2001).mkv').sample).toBeUndefined()
  })
})

describe('identify: TV', () => {
  it('reads Plex season layout with an episode title', () => {
    expect(identify('Lost/Season 02/Lost - s02e17 - Lockdown.mkv')).toMatchObject({ type: 'episode', show: 'Lost', season: 2, episode: 17, epTitle: 'Lockdown', label: 'Lost · S02E17' })
  })
  it('stops the episode title at the first tech tag', () => {
    expect(identify('Lost - s02e17 - Lockdown.720p.WEB.mkv').epTitle).toBe('Lockdown')
    expect(identify('The.Show.S02E07.720p.HDTV.x264-ABC.mp4')).toMatchObject({ show: 'The Show', season: 2, episode: 7 })
    expect(identify('The.Show.S02E07.720p.HDTV.x264-ABC.mp4').epTitle).toBeUndefined()
    expect(identify('Show.S01E01.Pilot-GRP.mkv').epTitle).toBe('Pilot')
  })
  it('reads NxNN', () => expect(identify('Show 3x05.mkv')).toMatchObject({ type: 'episode', season: 3, episode: 5 }))
  it.each([
    ['Show - s02e18-e19.mkv', 18, 19], ['Show.S01E01E02.mkv', 1, 2], ['Show.S01E01-02.mkv', 1, 2], ['Show.S01E01-E03.mkv', 1, 3], ['show.s01E04.mkv', 4, undefined]
  ])('multi-episode %s', (p, episode, episodeEnd) => {
    const m = identify(p)
    expect([m.type, m.episode, m.episodeEnd]).toEqual(['episode', episode, episodeEnd])
  })
  it('labels a multi-episode file', () => expect(identify('Show - s02e18-e19.mkv').label).toBe('Show · S02E18-E19'))
  it('reads specials', () => {
    expect(identify('Show/Specials/Show - s00e13.mkv')).toMatchObject({ season: 0, episode: 13, show: 'Show' })
    expect(identify('Show/Season 00/Show - s00e01.mkv')).toMatchObject({ season: 0, episode: 1 })
    expect(identify('Show/Specials/E02.mkv')).toMatchObject({ type: 'episode', season: 0, episode: 2, show: 'Show' })
  })
  it('keeps the show year apart from movie years', () => {
    const a = identify('Doctor Who (2005)/Season 01/Doctor Who (2005) - s01e01 - Rose.mkv')
    expect(a).toMatchObject({ show: 'Doctor Who', showYear: 2005, epTitle: 'Rose' })
    expect(identify('Doctor Who (1963)/Season 01/Doctor Who - s01e01.mkv').showYear).toBe(1963)
    expect(identify('Doctor.Who.2005.S01E01.mkv').showYear).toBe(2005)
  })
  it('reads tvdb ids', () => expect(identify('Show (2020) {tvdb-123456}/Season 01/Show (2020) - s01e01.mkv')).toMatchObject({ ids: { tvdb: '123456' }, show: 'Show', showYear: 2020 }))
  it.each([
    'The Daily Show - 2011-11-15 - Guest.mkv', 'The Daily Show - 15-11-2011 - Guest.mkv', 'The.Daily.Show.2011.11.15.720p.mkv', 'The Daily Show 2011 11 15.mkv'
  ])('date-based %s', p => {
    const m = identify(p)
    expect(m).toMatchObject({ type: 'episode', date: '2011-11-15', season: 2011, show: 'The Daily Show' })
    expect(m.year).toBeUndefined()
    expect(m.label).toBe('The Daily Show · 2011-11-15')
  })
  it('date-based: episode title, and the folder when the name is only a date', () => {
    expect(identify('The Daily Show - 2011-11-15 - Guest.mkv').epTitle).toBe('Guest')
    expect(identify('Nightly News/2020-01-02.mkv')).toMatchObject({ show: 'Nightly News', date: '2020-01-02' })
    expect(identify('2020-01-02.mkv').show).toBeUndefined()
  })
  it.each([
    ['Great Show/Season 1/S01E03.mkv', 3], ['Great Show/Season 1/05 - Pilot.mkv', 5], ['Great Show/Season 1/Episode 5.mkv', 5], ['Great Show/Season 1/E05.mkv', 5]
  ])('folder numbering %s', (p, episode) => expect(identify(p)).toMatchObject({ type: 'episode', show: 'Great Show', season: 1, episode }))
  it('takes the episode title after a bare number', () => expect(identify('Great Show/Season 1/05 - Pilot.mkv').epTitle).toBe('Pilot'))
  it('a season folder without a number in the name is not an episode', () => expect(identify('Great Show/Season 1/Behind it all.mkv', 10).type).toBe('other'))
  it('show years in folders', () => expect(identify('Great Show (2010)/Season 1/02.mkv')).toMatchObject({ show: 'Great Show', showYear: 2010 }))
  it.each([['The 100 - s01e01.mkv', 'The 100'], ['1923.S01E01.mkv', '1923'], ['9-1-1.s02e03.mkv', '9-1-1']])('show names with numbers: %s', (p, show) => {
    expect(identify(p)).toMatchObject({ type: 'episode', show })
  })
  it('reads split episodes', () => expect(identify('Grey\'s Anatomy (2005) - s01e01 - pt1.avi')).toMatchObject({ type: 'episode', part: 1, season: 1, episode: 1 }))
  it('a season folder with no show folder has no show yet', () => {
    expect(identify('Season 2/02.mkv')).toMatchObject({ type: 'episode', season: 2, episode: 2 })
    expect(identify('Season 2/02.mkv').show).toBeUndefined()
    expect(identify('Season 2/S02E03.mkv').show).toBeUndefined()
  })
})

describe('identify: music', () => {
  it('reads Artist/Album (Year)/NN - Title', () => {
    expect(identify('Björk/Homogenic (1997)/03 - Jóga.flac')).toMatchObject({ type: 'track', artist: 'Björk', albumArtist: 'Björk', album: 'Homogenic', year: 1997, track: 3, title: 'Jóga' })
  })
  it('splits "Artist - Album" folders', () => {
    expect(identify('Daft Punk - Discovery/01 One More Time.mp3')).toMatchObject({ albumArtist: 'Daft Punk', album: 'Discovery', track: 1, title: 'One More Time' })
  })
  it.each([['Band/Album/CD2/04. Song.mp3', 2], ['Band/Album/Disc 1/01 - A.mp3', 1], ['Band/Album/Disk 3/01 - A.mp3', 3]])('disc folder %s', (p, disc) => {
    expect(identify(p)).toMatchObject({ disc, album: 'Album', albumArtist: 'Band' })
  })
  it('reads compilations from the folder', () => {
    expect(identify('VA - Now 50/01 - Artist X - Song.mp3')).toMatchObject({ comp: true, albumArtist: 'Various Artists', artist: 'Artist X', title: 'Song', album: 'Now 50' })
    expect(identify('Various Artists/Hits/02 - Y - Z.mp3')).toMatchObject({ comp: true, artist: 'Y', title: 'Z' })
    expect(identify('Various Artists/Hits/03 Untitled.mp3')).toMatchObject({ comp: true, title: 'Untitled' })
    expect(identify('Various Artists/Hits/03 Untitled.mp3').artist).toBeUndefined()
  })
  it('keeps a dash in a track title unless it repeats the folder artist', () => {
    expect(identify('Band/Album/05 - Song - Live.mp3').title).toBe('Song - Live')
    expect(identify('Band/Album/05 - Band - Song.mp3').title).toBe('Song')
  })
  it('puts a loose track in [Singles]', () => {
    expect(identify('Artist X - Song Y.mp3')).toMatchObject({ artist: 'Artist X', title: 'Song Y', album: '[Singles]' })
  })
})

describe('identify: other kinds', () => {
  it('images and text are other', () => {
    expect(identify('a/poster.jpg')).toMatchObject({ type: 'other', kind: 'image' })
    expect(identify('readme.nfo').type).toBe('other')
  })
})

describe('identifyAll', () => {
  it('fills the show from the torrent name', () => {
    expect(all(['Season 2/02.mkv'], 'Great Show')[0]).toMatchObject({ show: 'Great Show', season: 2, episode: 2, label: 'Great Show · S02E02' })
    expect(all(['Season 2/02.mkv'], 'Great.Show.S02.1080p.WEB-GRP')[0].show).toBe('Great Show')
    expect(all(['Season 2/02.mkv'])[0].label).toBe('Unknown show · S02E02')
  })
  it('reads absolute numbering when siblings confirm it', () => {
    const ms = all(['[SubsPlease] Frieren - 05 (1080p) [ABCD1234].mkv', '[SubsPlease] Frieren - 06 (1080p) [EF012345].mkv'])
    expect(ms.map(m => [m.type, m.show, m.abs, m.season])).toEqual([['episode', 'Frieren', 5, 1], ['episode', 'Frieren', 6, 1]])
    expect(ms[0].label).toBe('Frieren · 5')
  })
  it('absolute: three digits, versions and EP', () => {
    expect(all(['Show - 105.mkv', 'Show - 106.mkv']).map(m => m.abs)).toEqual([105, 106])
    expect(all(['Show - 05v2.mkv', 'Show - 06.mkv']).map(m => m.abs)).toEqual([5, 6])
    expect(all(['Show EP05.mkv', 'Show EP06.mkv']).map(m => m.episode)).toEqual([5, 6])
  })
  it('absolute: a lone file, a year, or one number twice is not a series', () => {
    expect(all(['Blade Runner - 2049.mkv'])[0].type).not.toBe('episode')
    expect(all(['Thing - 2001.mkv', 'Thing - 2002.mkv']).map(m => m.type)).toEqual(['movie', 'movie'])
    expect(all(['A - 05.mkv', 'A - 05 (720p).mkv']).every(m => m.type !== 'episode')).toBe(true)
    expect(all(['Toy Story 2.mkv', 'Toy Story 3.mkv']).every(m => m.type !== 'episode')).toBe(true)
  })
  it('flags a small video beside a bigger one with the same title as a sample', () => {
    const ms = all([['Movie (2019).mkv', 4 * GB], ['x/Movie (2019).mkv', 20 * MB], ['Other (2019).mkv', 20 * MB]])
    expect(ms.map(m => !!m.sample)).toEqual([false, true, false])
  })
  it('splits 3-digit track numbers into disc and track', () => {
    const ms = all(['Band/Album/101 - A.mp3', 'Band/Album/201 - B.mp3'])
    expect(ms.map(m => [m.disc, m.track, m.label])).toEqual([[1, 1, '01 · A'], [2, 1, '01 · B']])
    const keep = all(['Band/Album/01 - A.mp3', 'Band/Album/12 - B.mp3', 'Band/Album/100 - C.mp3'])
    expect(keep.map(m => [m.disc, m.track])).toEqual([[undefined, 1], [undefined, 12], [undefined, 100]])
    expect(all(['Band/Album/101 - A.mp3'])[0].track).toBe(101) // one file proves nothing
  })
  it('gives extras an owner', () => {
    const ms = all(['Heat (1995)/Heat (1995).mkv', 'Heat (1995)/Featurettes/Making Of.mkv', 'Heat (1995)/Heat (1995)-trailer.mkv'])
    expect(ms[1].ownerIdx).toBe(0)
    expect(ms[2].ownerIdx).toBe(0)
  })
  it('a root extras folder belongs to the only movie, not to one of several', () => {
    expect(all(['Heat (1995).mkv', 'Extras/Making Of.mkv'])[1].ownerIdx).toBe(0)
    expect(all(['Heat (1995).mkv', 'Alien (1979).mkv', 'Extras/Making Of.mkv'])[2].ownerIdx).toBeUndefined()
  })
  it('TV extras belong to the show', () => {
    const ms = all(['Show/Season 01/Show - s01e01.mkv', 'Show/Season 01/Show - s01e02.mkv', 'Show/Season 01/Trailers/teaser.mkv'])
    expect(ms[2]).toMatchObject({ type: 'extra', extra: 'trailer' })
    expect([0, 1]).toContain(ms[2].ownerIdx)
  })
})

describe('resolve / applyOverride', () => {
  const track = identify('Band/Album/CD1/01 - Song.mp3')
  it('tags win over the path', () => {
    const r = resolve(track, { albumArtist: 'A', artist: 'A feat. B', disc: 2, tg: 1 })
    expect(r).toMatchObject({ albumArtist: 'A', artist: 'A feat. B', disc: 2, tagged: true, albumArtistTag: true, label: '01 · Song' })
  })
  it('a Various Artists album-artist tag or comp flag makes a compilation', () => {
    expect(resolve(track, { albumArtist: 'Various Artists' }).comp).toBe(true)
    expect(resolve(track, { comp: true }).comp).toBe(true)
  })
  it('ignores empty learned values and leaves m untouched', () => {
    const r = resolve(track, { title: '', artist: null })
    expect(r.title).toBe('Song')
    expect(resolve(track)).toEqual(track)
    expect(track.tagged).toBeUndefined()
  })
  it('a long "other" video becomes a movie once its duration is known', () => {
    const clip = identify('clip.mp4', 10 * MB)
    expect(resolve(clip, { dur: MOVIE_MIN_SECONDS }).type).toBe('movie')
    expect(resolve(clip, { dur: 60 }).type).toBe('other')
  })
  it('an override replaces the type', () => {
    const ep = identify('Show - s01e02.mkv')
    const mv = resolve(ep, null, { type: 'movie', title: 'Show Film', year: '2001', edition: 'Extended' })
    expect(mv).toMatchObject({ type: 'movie', title: 'Show Film', year: 2001, edition: 'Extended', label: 'Show Film (2001)', override: true })
    expect(mv.season).toBeUndefined()
    const back = applyOverride(identify('clip.mp4', 1), { type: 'episode', show: 'Clips', season: '2', episode: '3' })
    expect(back).toMatchObject({ type: 'episode', show: 'Clips', season: 2, episode: 3, label: 'Clips · S02E03' })
    expect(applyOverride(identify('clip.mp4', 1), { type: 'episode' })).toMatchObject({ season: 1, episode: 1, show: 'Clip' })
    expect(applyOverride(identify('clip.mp4', 1), { type: 'extra' })).toMatchObject({ type: 'extra', extra: 'other' })
    const unsampled = applyOverride(identify('Movie.2019.sample.mkv', 1), { type: 'movie' })
    expect(unsampled).toMatchObject({ type: 'movie', label: 'Movie (2019)' })
    expect(unsampled.sample).toBeUndefined()
    expect(applyOverride(identify('Show - 2011-11-15.mkv', 1), { type: 'episode', season: 3, episode: 4 }).date).toBeUndefined()
  })
  it('ignores a bad override', () => {
    const m = identify('clip.mp4', 1)
    expect(applyOverride(m, { type: 'nope' })).toBe(m)
    expect(applyOverride(m, null)).toBe(m)
  })
})

describe('subtitles', () => {
  it.each([
    ['Movie (2010).en.srt', 'en', false, false], ['Movie (2010).eng.srt', 'eng', false, false], ['Movie (2010).en.forced.srt', 'en', true, false],
    ['Movie (2010).en.sdh.srt', 'en', false, true], ['Movie (2010).es.cc.vtt', 'es', false, true], ['Movie (2010).srt', undefined, false, false]
  ])('subtitleInfo(%s)', (p, lang, forced, sdh) => {
    expect(subtitleInfo(p)).toMatchObject({ lang, forced, sdh, base: 'Movie (2010)', loadable: true })
  })
  it('lists formats it cannot load', () => expect(subtitleInfo('Movie (2010).en.ass')).toMatchObject({ lang: 'en', loadable: false }))
  it('is null for non-subtitles', () => { expect(subtitleInfo('a.mkv')).toBeNull(); expect(subtitleInfo('noext')).toBeNull() })
  it('does not take a title word for a language', () => expect(subtitleInfo('The.Big.Lie.srt').lang).toBeUndefined())

  const F = ps => ps.map(p => ({ p, l: 1000 }))
  it('a Subs/ folder beside a lone video', () => {
    expect(subtitlesFor(F(['M/Movie.mkv', 'M/Subs/Movie.en.srt', 'M/Subs/2_Spanish.srt']), 0).map(s => s.i)).toEqual([1, 2])
  })
  it('one subtitle and one video in a folder', () => expect(subtitlesFor(F(['x.mkv', 'whatever.srt']), 0)).toEqual([{ i: 1, lang: undefined, forced: false, sdh: false, loadable: true }]))
  it('two videos: only the matching one gets it', () => {
    const files = F(['A.mkv', 'B.mkv', 'A.en.srt', 'B.en.forced.srt', 'B.en.ass'])
    expect(subtitlesFor(files, 0).map(s => s.i)).toEqual([2])
    expect(subtitlesFor(files, 1).map(s => [s.i, s.loadable])).toEqual([[3, true], [4, false]])
  })
  it('prefers the longest matching name', () => {
    const files = F(['Movie.mkv', 'Movie Extended.mkv', 'Movie Extended.en.srt'])
    expect(subtitlesFor(files, 1).map(s => s.i)).toEqual([2])
    expect(subtitlesFor(files, 0)).toEqual([])
  })
  it('ignores other folders and non-videos', () => {
    expect(subtitlesFor(F(['a/x.mkv', 'b/x.en.srt']), 0)).toEqual([])
    expect(subtitlesFor(F(['a.srt']), 0)).toEqual([])
    expect(subtitlesFor([], 3)).toEqual([])
  })
  it('sorts forced after full and by language', () => {
    const files = F(['v.mkv', 'v.fr.srt', 'v.en.forced.srt', 'v.en.srt', 'v.srt'])
    expect(subtitlesFor(files, 0).map(s => s.i)).toEqual([3, 1, 4, 2])
  })
})

describe('artworkFor', () => {
  it('finds sidecar pictures, best name first, and skips oversized ones', () => {
    const files = [
      { p: 'Pack/Album/cover.png', l: 1000 }, { p: 'Pack/poster.jpg', l: 1000 }, { p: 'Pack/folder.jpg', l: 5 * MB },
      { p: 'Pack/Season 01/season01.jpg', l: 10 }, { p: 'Pack/Album/01.mp3', l: 9 }, { p: 'Pack/random.jpg', l: 9 }, { p: 'Pack/empty.jpg', l: 0 }, { p: 'Pack/show.webp', l: 0 }
    ]
    expect(artworkFor(files)).toEqual([
      { i: 1, dir: 'Pack', scope: 'entry' }, { i: 0, dir: 'Pack/Album', scope: 'folder' }, { i: 3, dir: 'Pack/Season 01', scope: 'folder' }
    ])
  })
  it('takes the only picture beside audio as its cover ("Dune.jpg" in an audiobook)', () => {
    expect(artworkFor([{ p: 'Dune/Dune.jpg', l: 900 }, { p: 'Dune/01.mp3', l: 9 }, { p: 'Dune/02.mp3', l: 9 }])).toEqual([{ i: 0, dir: 'Dune', scope: 'entry' }])
    expect(artworkFor([{ p: 'A/Book/scan.png', l: 9 }, { p: 'A/Book/x.m4b', l: 9 }, { p: 'A/z.mp3', l: 9 }])).toEqual([{ i: 0, dir: 'A/Book', scope: 'folder' }])
  })
  it('not when there are several pictures, a named cover, no audio, or it is too big', () => {
    expect(artworkFor([{ p: 'B/a.jpg', l: 9 }, { p: 'B/b.jpg', l: 9 }, { p: 'B/1.mp3', l: 9 }])).toEqual([])
    expect(artworkFor([{ p: 'B/scan.jpg', l: 9 }, { p: 'B/cover.jpg', l: 9 }, { p: 'B/1.mp3', l: 9 }])).toEqual([{ i: 1, dir: 'B', scope: 'entry' }])
    expect(artworkFor([{ p: 'F/still.jpg', l: 9 }, { p: 'F/film.mkv', l: 9 }])).toEqual([])
    expect(artworkFor([{ p: 'B/huge.jpg', l: 5 * MB }, { p: 'B/1.mp3', l: 9 }])).toEqual([])
  })
  it('not a lone picture that is plainly no cover (a spectrogram, a back, a disc)', () => {
    for (const name of ['Spectrogram.png', 'spek.png', 'Screenshot 1.jpg', 'back.jpg', 'CD1.jpg', 'disc.png', 'tracklist.png', 'log.jpg'])
      expect(artworkFor([{ p: 'B/' + name, l: 9 }, { p: 'B/1.flac', l: 9 }])).toEqual([])
    expect(artworkFor([{ p: 'B/Discovery.jpg', l: 9 }, { p: 'B/1.flac', l: 9 }])).toEqual([{ i: 0, dir: 'B', scope: 'entry' }])
  })
  it('handles root files and empty lists', () => {
    expect(artworkFor([{ p: 'folder.jpg', l: 5 }])).toEqual([{ i: 0, dir: '', scope: 'entry' }])
    expect(artworkFor([])).toEqual([])
  })
})

describe('identifyAll: a lone feature video is a film', () => {
  it('a short with no year, alone in its torrent, is a movie', () => {
    const ms = all([['Sintel/Sintel.mp4', 123 * MB], ['Sintel/Sintel.en.srt', 2000], ['Sintel/poster.jpg', 45000]], 'Sintel')
    expect(ms[0]).toMatchObject({ type: 'movie', title: 'Sintel' })
    expect(ms[0].year).toBeUndefined()
  })
  it('an extra beside it does not stop it being the only feature', () => {
    const ms = all([['Short/Short.mp4', 80 * MB], ['Short/Short-trailer.mp4', 5 * MB]])
    expect(ms[0].type).toBe('movie')
    expect(ms[1].type).toBe('extra')
  })
  it('two undated short videos stay unclassified: nothing says which one is the film', () => {
    const ms = all([['clips/a.mp4', 50 * MB], ['clips/b.mp4', 60 * MB]])
    expect(ms.map(m => m.type)).toEqual(['other', 'other'])
  })
  it('a lone episode stays an episode', () => {
    expect(all([['Show.S01E01.mkv', 200 * MB]])[0].type).toBe('episode')
  })
  it('a lone sample is not promoted', () => {
    expect(all([['Film (2020)/sample.mkv', 20 * MB]])[0].type).toBe('other')
  })
})

describe('hintsUndecodableAudio', () => {
  it.each([
    'Film.2026.1080p.WEBRip.10Bit.DDP5.1.x265-GRP.mkv', 'Film.2020.DD5.1.x264.mkv', 'Film.2020.DD+5.1.mkv', 'Film.DDP.Atmos.mkv',
    'Film.2019.AC3.mkv', 'Film.EAC3.mkv', 'Film.E-AC-3.mkv', 'Film.DTS-HD.MA.mkv', 'Film.DTSX.mkv', 'Film.DTS-X.mkv', 'Film.TrueHD.7.1.mkv', 'Film [Atmos].mkv',
    'Show.DTS.Pack/Episode.01.mkv', 'Show.S01.DDP5.1/Season 1/E01.mkv'
  ])('%s -> true', p => expect(hintsUndecodableAudio(p)).toBe(true))
  it.each([
    'Film.2020.1080p.AAC2.0.x264.mkv', 'Film.2020.Opus.webm', 'Paddington.2014.mkv', 'Odds.and.Ends.mp4', 'Buddy.2003.AAC.mkv', 'Addams.Family.mkv',
    'Atmosphere.2020.AAC.mkv', 'Atmosphere.2020.mkv', 'Show.AAC.Pack/Episode.01.mkv', 'Show.DTS.Pack/Episode.01.Opus.mkv'
  ])('%s -> false', p => expect(hintsUndecodableAudio(p)).toBe(false))
  it('lets the file name overrule its folders, and tolerates nothing', () => {
    expect(hintsUndecodableAudio('Show.DTS.Pack/Episode.AAC.mkv')).toBe(false)
    expect(hintsUndecodableAudio('Show.AAC.Pack/Episode.DTS.mkv')).toBe(true)
    expect(hintsUndecodableAudio(undefined)).toBe(false)
  })
})
