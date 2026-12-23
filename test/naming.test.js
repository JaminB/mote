import { describe, it, expect } from 'vitest'
import {
  identify, identifyAll, resolve, applyOverride, subtitleInfo, subtitlesFor, artworkFor, slug, sortTitle,
  EXTRA_SUFFIXES, EXTRA_FOLDERS, MOVIE_MIN_BYTES, MOVIE_MIN_SECONDS, hintsUndecodableAudio, packOf, discNo, albumFolder
} from '../js/naming.js'
import { markBooks } from '../js/books.js'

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
  it('carries the source chosen (use) onto the file; alone it is no identify', () => {
    const m = identify('First Light (1931).mkv', 2e9)
    const chosen = applyOverride(m, { use: 'looked' })
    expect(chosen).toMatchObject({ type: 'movie', title: 'First Light', use: 'looked' })
    expect(chosen.override).toBeUndefined()
    expect(applyOverride(m, { use: 'bogus' })).toBe(m)
    expect(applyOverride(m, { type: 'movie', year: 1932, use: 'own' })).toMatchObject({ year: 1932, yearSaid: true, use: 'own', override: true })
    expect(applyOverride(identify('Ada Wren/Salt Roads/01 - Tide.mp3', 5e6), { type: 'track', year: 2015 })).toMatchObject({ year: 2015, yearSaid: true })
    expect(applyOverride(m, { type: 'movie' }).yearSaid).toBeUndefined()
  })
  it('carries the work picked by hand (pick) onto the file; alone it is no identify', () => {
    const m = identify('First Light (1931).mkv', 2e9)
    const picked = applyOverride(m, { pick: 'movie:tt0012345' })
    expect(picked).toMatchObject({ type: 'movie', title: 'First Light', pick: 'movie:tt0012345' })
    expect(picked.override).toBeUndefined()
    expect(applyOverride(m, { pick: 'movie:../x' })).toBe(m)
    expect(applyOverride(m, { pick: 7 })).toBe(m)
    expect(applyOverride(m, { use: 'own', pick: 'movie:tt0012345' })).toMatchObject({ use: 'own', pick: 'movie:tt0012345' })
    expect(applyOverride(m, { type: 'movie', title: 'Other', pick: 'movie:tt0012345' })).toMatchObject({ title: 'Other', pick: 'movie:tt0012345', override: true })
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
  it('takes a picture named after a video beside it ("First Light.jpg" by "First Light.mkv")', () => {
    expect(artworkFor([{ p: 'F/First Light.mkv', l: 9 }, { p: 'F/Second.mkv', l: 9 }, { p: 'F/first light.JPG', l: 9 }, { p: 'F/still.jpg', l: 9 }])).toEqual([{ i: 2, dir: 'F', scope: 'entry' }])
    expect(artworkFor([{ p: 'F/First Light.mkv', l: 9 }, { p: 'F/Other.jpg', l: 9 }])).toEqual([])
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

describe('packs and season folders', () => {
  it('reads a chain of episodes of any length', () => {
    expect(identify('Night.Harbor.S02E05E06E07.mkv')).toMatchObject({ type: 'episode', show: 'Night Harbor', season: 2, episode: 5, episodeEnd: 7, label: 'Night Harbor · S02E05-E07' })
    expect(identify('Night.Harbor.S02E05-E06-E07.mkv')).toMatchObject({ episode: 5, episodeEnd: 7 })
    expect(identify('Night.Harbor.S02E05.720p.mkv').episodeEnd).toBeUndefined()
  })
  it('takes the show and season from a pack\'s own folder', () => {
    const d = 'Night.Harbor.S03.1080p.WEB-DL-GRP/'
    const ms = all([d + 'E01.mkv', d + 'Episode 3 - Fog.mkv', d + '04.mkv'])
    expect(ms.map(m => [m.type, m.show, m.season, m.episode])).toEqual([['episode', 'Night Harbor', 3, 1], ['episode', 'Night Harbor', 3, 3], ['episode', 'Night Harbor', 3, 4]])
    expect(ms[1].epTitle).toBe('Fog')
    expect(ms[0].unsure).toEqual(['pack-folder'])
    expect(all(['Night Harbor Season 2 Complete/E02.mkv'])[0]).toMatchObject({ show: 'Night Harbor', season: 2, episode: 2 })
  })
  it('a bare year right before the season token is the show\'s year; a name that is only a year is a title', () => {
    expect(all(['Night Harbor 2019 Season 1/E01.mkv'])[0]).toMatchObject({ show: 'Night Harbor', showYear: 2019, season: 1 })
    expect(identify('Night Harbor 2019 Season 1 1080p/Night.Harbor.S01E02.mkv')).toMatchObject({ show: 'Night Harbor', showYear: 2019 })
    expect(identify('Night.Harbor.(2019).S01.720p/S01E02.mkv')).toMatchObject({ show: 'Night Harbor', showYear: 2019 })
    expect(all(['1923 Season 1/E01.mkv'])[0]).toMatchObject({ show: '1923' })
    expect(all(['1923 Season 1/E01.mkv'])[0].showYear).toBeUndefined()
    expect(all(['1923/Season 1/E01.mkv'])[0]).toMatchObject({ show: '1923', season: 1 })
    expect(packOf('Season 2')).toBeNull()
    expect(packOf('Night.Harbor.S01E02.720p')).toBeNull()
    expect(packOf('S1MPLE Mix')).toBeNull()
  })
  it('three digits that begin with the season folder\'s number, when siblings agree', () => {
    const ms = all(['Night Harbor/Season 2/Night Harbor 201.mkv', 'Night Harbor/Season 2/Night Harbor 202.mkv'])
    expect(ms.map(m => [m.type, m.show, m.season, m.episode])).toEqual([['episode', 'Night Harbor', 2, 1], ['episode', 'Night Harbor', 2, 2]])
    expect(all(['Night Harbor/Season 2/201.mkv', 'Night Harbor/Season 2/202.mkv'])[0]).toMatchObject({ show: 'Night Harbor', episode: 1 })
    // one file proves nothing; another season's digits are no such numbers
    expect(all(['Night Harbor/Season 2/Night Harbor 201.mkv'])[0].type).not.toBe('episode')
    expect(all(['Night Harbor/Season 2/Room 301.mkv', 'Night Harbor/Season 2/Room 302.mkv']).map(m => m.type)).not.toContain('episode')
  })
  it('two quality folders of one season become the same episodes, in either order', () => {
    const a = ['Night Harbor/Season 2/720p/201.mkv', 'Night Harbor/Season 2/720p/202.mkv']
    const b = ['Night Harbor/Season 2/1080p/201.mkv', 'Night Harbor/Season 2/1080p/202.mkv']
    for (const list of [[...a, ...b], [...b, ...a]]) {
      expect(all(list).map(m => [m.type, m.season, m.episode])).toEqual([1, 2, 1, 2].map(n => ['episode', 2, n]))
    }
    // an episode already named S02E01 beside them still stops it
    expect(all([...a, 'Night Harbor/Night.Harbor.S02E01.mkv']).slice(0, 2).map(m => m.episode)).toEqual([201, 202])
  })
  it('films are no packs', () => {
    expect(identify('Blade.Runner.2049.2017.1080p.mkv')).toMatchObject({ type: 'movie', title: 'Blade Runner 2049', year: 2017 })
    expect(identify('S.W.A.T. 2017/S.W.A.T. 2017.mkv', GB)).toMatchObject({ type: 'movie', year: 2017 })
    expect(all(['Films/Apollo 13 (1995).mkv'])[0]).toMatchObject({ type: 'movie', title: 'Apollo 13', year: 1995 })
  })
})

describe('parts, anime leftovers, junk, box-set numbers', () => {
  const MB275 = 275 * MB
  it('stacks "part N" files of one undated name into one film, its year from the folder', () => {
    const ms = all([1, 2, 3].map(n => [`Glass Hours 1926/Glass Hours part ${n}.avi`, MB275]))
    expect(ms.map(m => [m.type, m.title, m.year, m.part])).toEqual([1, 2, 3].map(n => ['movie', 'Glass Hours', 1926, n]))
    expect(new Set(ms.map(m => m.stack)).size).toBe(1)
    expect(ms[0].unsure).toEqual(['parts'])
    expect(all([1, 2].map(n => [`Night Ferry (1921) - film/Night Ferry - part ${n} of 2.mp4`, MB275]))[0]).toMatchObject({ type: 'movie', title: 'Night Ferry', year: 1921, part: 1 })
  })
  it('not a lone part, a gap, a wrong count, or dated names', () => {
    expect(all(['Night Ferry Part 2 (2011).mkv'])[0].part).toBeUndefined()
    expect(all([['X/Glass Hours part 1.avi', MB275], ['X/Glass Hours part 3.avi', MB275]]).map(m => m.part)).toEqual([undefined, undefined])
    expect(all([['X/A part 1 of 3.avi', MB275], ['X/A part 2 of 3.avi', MB275]]).map(m => m.part)).toEqual([undefined, undefined])
    expect(all([['X/A part 1 (1921).avi', GB], ['X/A part 2 (1921).avi', GB]]).every(m => m.unsure === undefined)).toBe(true)
  })
  it('anime: no stray bracket, openings beside episodes are extras, .5 is a special, "S2 - 03" is season 2', () => {
    const n = s => `[Grp] Hoshi no Uta ${s} [1080p].mkv`
    const ms = all([[n('- 01'), GB], [n('- 02'), GB], [n('- NCOP'), 80 * MB], [n('- NCED 2'), 80 * MB], [n('- 12.5'), GB], [n('S2 - 03'), GB], [n('S2 - 04'), GB]])
    expect(ms[2]).toMatchObject({ type: 'extra', extra: 'other', extraTitle: 'NCOP', ownerIdx: 0, label: 'NCOP' })
    expect(ms[3].extraTitle).toBe('NCED 2')
    expect(ms[4]).toMatchObject({ type: 'episode', season: 0, episode: 12.5, show: 'Hoshi no Uta' })
    expect(ms[5]).toMatchObject({ type: 'episode', season: 2, episode: 3, show: 'Hoshi no Uta' })
    expect(ms[5].abs).toBeUndefined()
    expect(identify(n('- NCOP')).title).toBe('Hoshi No Uta - NCOP')
    // an opening with no episodes beside it stays what it was
    expect(all([[n('- NCOP'), 80 * MB], ['Other (2001).mkv', GB]])[0].type).toBe('other')
  })
  it('a loose trailer and a release site\'s advert beside a film', () => {
    const ms = all([['First Light (1925)/First Light (1925).mkv', GB], ['First Light (1925)/Trailer.mp4', 30 * MB], ['First Light (1925)/RARBG.com.mp4', MB]])
    expect(ms[1]).toMatchObject({ type: 'extra', extra: 'trailer', ownerIdx: 0 })
    expect(ms[2]).toMatchObject({ type: 'other', sample: true })
    expect(all([['The Trailer Park (2001).mkv', GB]])[0]).toMatchObject({ type: 'movie', title: 'The Trailer Park' })
    expect(all([['Trailer.mp4', 30 * MB]])[0].type).toBe('movie') // alone, it is the torrent's video
  })
  it('drops box-set numbers only when every dated film there has one', () => {
    expect(all(['Trilogy/1 - First Light (1931).mkv', 'Trilogy/2 - Second Light (1932).mkv']).map(m => [m.title, m.label])).toEqual([['First Light', 'First Light (1931)'], ['Second Light', 'Second Light (1932)']])
    expect(all(['Trilogy/1 - First Light (1931).mkv', 'Trilogy/Second Light (1932).mkv'])[0].title).toBe('1 - First Light')
    expect(all(['12 Angry Men (1957).mkv', '13 Hours (2016).mkv']).map(m => m.title)).toEqual(['12 Angry Men', '13 Hours'])
  })
  it('short undated videos among songs are music videos; a film beside its own theme stays the film', () => {
    const d = 'Ada Wren - Salt Roads/'
    const ms = all([[d + '01 - Harbor.mp3', 9 * MB], [d + '02 - Tide.mp3', 9 * MB], [d + 'Harbor (Official Video).mp4', 90 * MB], [d + 'Tide (Live).mp4', 90 * MB]])
    expect(ms.slice(2).map(m => m.type)).toEqual(['other', 'other'])
    expect(all([['Glass Hours/Glass Hours.mp4', 200 * MB], ['Glass Hours/Glass Hours - Theme.mp3', 8 * MB]])[0].type).toBe('movie')
    expect(all([['Glass Hours/Glass Hours.mp4', 200 * MB], ['Glass Hours/01 - Theme.mp3', 8 * MB], ['Glass Hours/02 - End.mp3', 8 * MB]])[0].type).toBe('movie')
  })
  it('doubts a film that is one only by size among other videos, or whose title keeps release words', () => {
    const ms = all([['X/Long One.mkv', 2 * GB], ['X/Long Two.mkv', 2 * GB]])
    expect(ms.map(m => m.unsure)).toEqual([['size-only'], ['size-only']])
    expect(all([['Long One.mkv', 2 * GB]])[0].unsure).toBeUndefined()
    expect(all([['1080p First Light (1925).mkv', GB]])[0].unsure).toEqual(['noise'])
  })
  it('doubts a show named after the torrent, or with no name at all', () => {
    expect(all(['Season 2/02.mkv'], 'Night Harbor')[0].unsure).toEqual(['torrent-name'])
    expect(all(['Season 2/02.mkv'])[0].unsure).toEqual(['unknown-show'])
  })
})

describe('music names', () => {
  const MB9 = 9 * MB
  it('scene folders and files', () => {
    const d = 'Ada_Wren-Paper_Lanterns-WEB-2019-GRP/'
    const ms = all([[d + '01-ada_wren-first_light.mp3', MB9], [d + '02-ada_wren-second_tide.mp3', MB9]])
    expect(ms[0]).toMatchObject({ artist: 'Ada Wren', albumArtist: 'Ada Wren', album: 'Paper Lanterns', year: 2019, track: 1, title: 'First Light' })
    expect(identify('Ada_Wren-Paper_Lanterns-2019-GRP/03-tide.mp3')).toMatchObject({ album: 'Paper Lanterns', track: 3, title: 'Tide' })
  })
  it('the year in an album folder is read and dropped', () => {
    expect(identify('Ada Wren - 2019 - Paper Lanterns [FLAC]/01 - First Light.flac')).toMatchObject({ artist: 'Ada Wren', album: 'Paper Lanterns', year: 2019, track: 1 })
    for (const f of ['2015 - Salt Roads', '(2015) Salt Roads', '[2015] Salt Roads']) {
      expect(identify(`Ada Wren/${f}/01 - Open.mp3`)).toMatchObject({ artist: 'Ada Wren', album: 'Salt Roads', year: 2015 })
    }
    expect(identify('Ada Wren/1989/01 - Open.mp3')).toMatchObject({ album: '1989', year: 1989 })
  })
  it('a discography folder is not the artist; its "X - Discography" names one', () => {
    const d = 'Ada Wren - Discography (2015-2021) [MP3 320]/2015 - Salt Roads/'
    const ms = all([[d + '1-01 Open.mp3', MB9], [d + '1-02 Close.mp3', MB9], [d + '2-01 Again.mp3', MB9]])
    expect(ms.map(m => [m.artist, m.album, m.year, m.disc, m.track, m.title])).toEqual([
      ['Ada Wren', 'Salt Roads', 2015, 1, 1, 'Open'], ['Ada Wren', 'Salt Roads', 2015, 1, 2, 'Close'], ['Ada Wren', 'Salt Roads', 2015, 2, 1, 'Again']])
    expect(identify('Ada Wren/Discography/Salt Roads/01 - Open.mp3')).toMatchObject({ artist: 'Ada Wren', album: 'Salt Roads' })
    expect(identify('Music/[FLAC]/Salt Roads/01 - Open.mp3')).toMatchObject({ artist: 'Music', album: 'Salt Roads' })
    expect(identify('Complete/Salt Roads/01 - Open.mp3')).toMatchObject({ artist: 'Complete' }) // a band may be called that
    // one "1-01" file proves nothing
    expect(all([['Ada Wren/Salt Roads/1-01 Open.mp3', MB9]])[0].track).toBeUndefined()
  })
  it('disc folders with names, and a bonus disc after the last', () => {
    const ms = all([['Glass Hours/Disc 1 - Morning/01 - Dawn.mp3', MB9], ['Glass Hours/Disc Two/01 - Dusk.mp3', MB9], ['Glass Hours/Bonus Disc/01 - Extra.mp3', MB9]])
    expect(ms.map(m => [m.album, m.disc])).toEqual([['Glass Hours', 1], ['Glass Hours', 2], ['Glass Hours', 3]])
    expect(ms[2].bonusDisc).toBeUndefined()
    expect(discNo('CD 2')).toBe(2)
    expect(discNo('D03')).toBe(3)
    expect(discNo('Disk One')).toBe(1)
    expect(discNo('Morning')).toBeNull()
  })
  it('loose files take their album from the torrent\'s name', () => {
    const ms = all([['01 - Harbor.mp3', MB9], ['02 - Harbor - Reprise.mp3', MB9]], 'Ada Wren - Salt Roads (2015)')
    expect(ms.map(m => [m.artist, m.album, m.year, m.title])).toEqual([['Ada Wren', 'Salt Roads', 2015, 'Harbor'], ['Ada Wren', 'Salt Roads', 2015, 'Harbor - Reprise']])
    expect(all([['01 - Harbor.mp3', MB9]], '01 - Harbor.mp3')[0].album).toBe('[Singles]') // a one-file torrent is named after the file
  })
  it('keeps "feat." and other dots in spaced names', () => {
    expect(identify('Ada Wren - Salt Roads/03 - Tide feat. Glass Hours.mp3').title).toBe('Tide feat. Glass Hours')
    expect(identify('Ada.Wren.-.Salt.Roads/03.Tide.mp3').title).toBe('Tide')
  })
  it('albumFolder', () => {
    expect(albumFolder('Ada Wren - Paper Lanterns (2019)')).toMatchObject({ artist: 'Ada Wren', album: 'Paper Lanterns', whole: 'Ada Wren - Paper Lanterns', year: 2019 })
    expect(albumFolder('(2015)')).toMatchObject({ album: '(2015)', year: 2015 })
  })
  it('a book folder with CD folders is still a book', () => {
    const files = [1, 2].map(n => ({ p: `Ada Wren - The Long Road (Unabridged)/CD ${n}/01 - Track.mp3`, l: 40 * MB }))
    const ms = identifyAll(files, 'x')
    files.forEach((f, i) => { f.m = ms[i] })
    markBooks(files, { name: 'x' })
    expect(files.map(f => f.m.type)).toEqual(['chapter', 'chapter'])
  })
})

describe('overrides settle doubts', () => {
  it('a bare type changes nothing else, and clears the reasons', () => {
    const [mv] = all([['X/Long One.mkv', 2 * GB], ['X/Long Two.mkv', 2 * GB]])
    expect(applyOverride(mv, { type: 'movie' })).toMatchObject({ type: 'movie', title: mv.title, label: mv.label, override: true })
    expect(applyOverride(mv, { type: 'movie' }).unsure).toBeUndefined()
    const [ep] = all(['Season 2/02.mkv'], 'Night Harbor')
    expect(applyOverride(ep, { type: 'episode' })).toMatchObject({ show: 'Night Harbor', season: 2, episode: 2, label: ep.label })
    expect(applyOverride(ep, { type: 'episode' }).unsure).toBeUndefined()
    const tr = identify('Ada Wren/Salt Roads/01 - Open.mp3')
    expect(applyOverride(tr, { type: 'track' })).toMatchObject({ title: 'Open', track: 1, album: 'Salt Roads', artist: 'Ada Wren' })
  })
})

describe('review of #37: regressions', () => {
  const pad3 = n => String(n).padStart(3, '0')
  it('a zero-padded run in a season folder stays absolute; 101-120 beside 001-099 never become S1E1-E20', () => {
    const ms = all(Array.from({ length: 120 }, (_, i) => [`Hoshi no Uta/Season 1/${pad3(i + 1)}.mkv`, 300 * MB]))
    expect(new Set(ms.map(m => m.season + '~' + m.episode)).size).toBe(120)
    expect(ms[100]).toMatchObject({ season: 1, episode: 101 })
    const named = all(Array.from({ length: 120 }, (_, i) => [`Hoshi no Uta/Season 1/Hoshi no Uta ${pad3(i + 1)}.mkv`, 300 * MB]))
    expect(named.filter(m => m.episode >= 1 && m.episode <= 20 && m.season === 1).length).toBeLessThanOrEqual(20)
    expect(named.some((m, i) => i >= 100 && m.episode === i - 99)).toBe(false)
  })
  it('three digits become season and episode only when every video agrees, from 01, onto no episode already there', () => {
    expect(all(Array.from({ length: 22 }, (_, i) => [`Night Harbor/Season 2/${201 + i}.mkv`, 300 * MB])).map(m => m.episode)).toEqual(Array.from({ length: 22 }, (_, i) => i + 1))
    expect(all([['Room Show/Season 1/Room 101.mkv', 400 * MB], ['Room Show/Season 1/Room 237.mkv', 400 * MB]]).map(m => m.episode)).not.toEqual([1, 37])
    const mixed = all([['X/Season 1/101.mkv', 300 * MB], ['X/Season 1/102.mkv', 300 * MB], ['X/Season 1/Night Harbor S01E03.mkv', 300 * MB]])
    expect(mixed.map(m => m.episode)).toEqual([101, 102, 3])
    const late = all([['X/Season 1/105.mkv', 300 * MB], ['X/Season 1/106.mkv', 300 * MB]])
    expect(late.map(m => m.episode)).toEqual([105, 106])
    const clash = all([['X/Season 1/101.mkv', 300 * MB], ['X/Season 1/102.mkv', 300 * MB], ['X/Extras 1/Night Harbor S01E01.mkv', 300 * MB]])
    expect(clash.slice(0, 2).map(m => m.episode)).toEqual([101, 102])
  })
  it('fine as is on an episode without a show keeps it without one', () => {
    const [a, b] = all(['Season 2/01.mkv', 'Season 2/02.mkv'])
    expect(a.show).toBeUndefined()
    for (const m of [a, b]) {
      const r = applyOverride(m, { type: 'episode' })
      expect(r.show).toBeUndefined()
      expect(r.label).toMatch(/^Unknown show/)
    }
    expect(applyOverride(all([['Glass Hours.mkv', GB]])[0], { type: 'episode' }).show).toBe('Glass Hours') // a film made an episode
  })
  it('films that only share "Part N" are not joined; a film in eight parts still is', () => {
    const big = all([['Saga/Glass Hours Part 1.mkv', 3 * GB], ['Saga/Glass Hours Part 2.mkv', 3 * GB]])
    expect(big.map(m => m.part)).toEqual([undefined, undefined])
    const mini = all([1, 2, 3].map(n => [`Night Ferry/Night Ferry Part ${n}.mkv`, GB]))
    expect(mini.every(m => m.part == null)).toBe(true)
    const season = all([1, 2].map(n => [`Mini/Season 1/Mini Part ${n}.mkv`, GB]))
    expect(season.every(m => m.part == null)).toBe(true)
    const eight = all(Array.from({ length: 8 }, (_, i) => [`Paper Lanterns 1924/Paper Lanterns part ${i + 1}.avi`, 275 * MB]))
    expect(eight.map(m => [m.type, m.title, m.year, m.part])).toEqual(Array.from({ length: 8 }, (_, i) => ['movie', 'Paper Lanterns', 1924, i + 1]))
    expect(new Set(eight.map(m => m.stack)).size).toBe(1)
  })
  it('a part given another title leaves the film; parts renamed together stay one film', () => {
    const [a, b] = all([1, 2].map(n => [`GH/Glass Hours part ${n}.avi`, 300 * MB]))
    const lone = applyOverride(a, { type: 'movie', title: 'Glass Hours Again' })
    expect(lone.stack).not.toBe(b.stack)
    const both = [a, b].map(m => applyOverride(m, { type: 'movie', title: 'Glass Hours Again', year: 1926 }))
    expect(both[0].stack).toBe(both[1].stack)
    expect(both.map(m => m.part)).toEqual([1, 2])
    expect(applyOverride(a, { type: 'movie', year: 1926 }).stack).toBe(a.stack)
  })
  it('disc folders count only at the end of the path, and "Part 2" is no disc', () => {
    expect(all(['D12/Paper Lanterns/01 - Intro.mp3'])[0]).toMatchObject({ artist: 'D12', album: 'Paper Lanterns' })
    expect(all(['D12/Paper Lanterns/01 - Intro.mp3'])[0].disc).toBeUndefined()
    expect(all(['Ada Wren/Part 2/01 - Intro.mp3'])[0]).toMatchObject({ artist: 'Ada Wren', album: 'Part 2' })
    expect(all(['Ada Wren/Salt Roads/CD 2/01 - Intro.mp3'])[0]).toMatchObject({ artist: 'Ada Wren', album: 'Salt Roads', disc: 2 })
    expect(all(['Ada Wren/Salt Roads/FLAC/01 - Intro.flac'])[0]).toMatchObject({ artist: 'Ada Wren', album: 'Salt Roads' })
    expect(discNo('Part 2')).toBeNull()
    expect(discNo('Side 1')).toBeNull()
  })
  it('a hyphenated scene artist splits where the tracks say, else keeps numbers and letters, else is not guessed', () => {
    const t = all(['Abc-123-Paper_Lanterns-CD-1999-GRP/01-abc-123-open_sea.mp3', 'Abc-123-Paper_Lanterns-CD-1999-GRP/02-abc-123-low_tide.mp3'])
    expect(t[0]).toMatchObject({ artist: 'Abc-123', album: 'Paper Lanterns', year: 1999, title: 'Open Sea', track: 1 })
    expect(albumFolder('Xy-Z-Salt_Roads-2001-GRP')).toMatchObject({ artist: 'Xy-Z', album: 'Salt Roads', year: 2001 })
    expect(albumFolder('Ada_Wren-Paper_Lanterns-WEB-2019-GRP')).toMatchObject({ artist: 'Ada Wren', album: 'Paper Lanterns' })
    expect(albumFolder('Glass_Hours-Night-Ferry-WEB-2019-GRP').artist).toBeUndefined() // two ways to read it
    expect(albumFolder('Glass_Hours-Night-Ferry-WEB-2019-GRP', '01-glass_hours-dawn')).toMatchObject({ artist: 'Glass Hours', album: 'Night - Ferry' })
    expect(albumFolder('Glass_Hours-Night-Ferry-WEB-2019-GRP', '01-glass_hours-night-ferry-dawn').artist).toBeUndefined() // the track says no more
  })
  it('a dash in a scene track name is a title unless the folder\'s files repeat it or it is the folder\'s artist', () => {
    expect(all(['Ada Wren - Salt Roads/01-Hello-Goodbye.mp3'])[0]).toMatchObject({ artist: 'Ada Wren', title: 'Hello - Goodbye' })
    const rep = all(['Salt Roads/01-ada_wren-open.mp3', 'Salt Roads/02-ada_wren-close.mp3'])
    expect(rep.map(m => [m.artist, m.title])).toEqual([['Ada Wren', 'Open'], ['Ada Wren', 'Close']])
    const mixed = all(['Salt Roads/01-hello-goodbye.mp3', 'Salt Roads/02-open-sea.mp3'])
    expect(mixed.map(m => m.title)).toEqual(['Hello - Goodbye', 'Open - Sea'])
    expect(mixed[0].sceneSplit).toBeUndefined()
    const va = all(['VA - Harbor Lights/01-ada_wren-open.mp3', 'VA - Harbor Lights/02-glass_hours-dawn.mp3'])
    expect(va.map(m => m.artist)).toEqual(['Ada Wren', 'Glass Hours'])
  })
  it('a band named like a wrapper keeps its name', () => {
    for (const band of ['The Singles', 'Collection', 'Complete', 'Albums']) expect(all([`${band}/Salt Roads/01 - Open.mp3`])[0].artist).toBe(band)
    expect(all(['Ada Wren/Albums/Salt Roads/01 - Open.mp3'])[0].artist).toBe('Ada Wren')
    expect(all(['Ada Wren - Complete Collection (2015-2021)/Salt Roads/01 - Open.mp3'])[0].artist).toBe('Ada Wren')
    expect(all(['Ada Wren/Complete Albums [FLAC]/Salt Roads/01 - Open.flac'])[0].artist).toBe('Ada Wren')
  })
  it('"- 1.0", "- 2.0" are films\' versions, not episodes; "- 12.5" beside episodes is still a special', () => {
    const v = all([1, 2, 3].map(n => [`Rebuild/Hoshi no Uta - ${n}.0.mkv`, 3 * GB]))
    expect(v.every(m => m.type !== 'episode')).toBe(true)
    const sp = all(['Hoshi no Uta - 12.mkv', 'Hoshi no Uta - 13.mkv', 'Hoshi no Uta - 12.5.mkv'].map(p => [p, 300 * MB]))
    expect(sp[2]).toMatchObject({ season: 0, episode: 12.5 })
  })
  it('a bonus disc follows the last disc when each disc holds a format folder', () => {
    const ms = all(['Ada Wren/Salt Roads/CD1/FLAC/01 - Open.flac', 'Ada Wren/Salt Roads/CD2/FLAC/01 - Close.flac', 'Ada Wren/Salt Roads/Bonus Disc/FLAC/01 - Demo.flac'])
    expect(ms.map(m => [m.album, m.disc])).toEqual([['Salt Roads', 1], ['Salt Roads', 2], ['Salt Roads', 3]])
    const loose = all(['Ada Wren/Salt Roads/FLAC/01 - Open.flac', 'Ada Wren/Salt Roads/FLAC/02 - Close.flac', 'Ada Wren/Salt Roads/Bonus Disc/FLAC/01 - Demo.flac'])
    expect(loose[2].disc).toBe(2)
  })
  it('a bonus disc beside a disc-less album is the second disc', () => {
    const ms = all(['Ada Wren/Salt Roads/01 - Open.mp3', 'Ada Wren/Salt Roads/02 - Close.mp3', 'Ada Wren/Salt Roads/Bonus Disc/01 - Demo.mp3'])
    expect(ms[2].disc).toBe(2)
  })
  it('a track override names the artist, album and year', () => {
    const [m] = all(['Open.mp3'])
    expect(applyOverride(m, { type: 'track', artist: 'Ada Wren', album: 'Salt Roads', year: 2015 })).toMatchObject({ artist: 'Ada Wren', albumArtist: 'Ada Wren', album: 'Salt Roads', year: 2015 })
    expect(applyOverride(m, { type: 'track' })).toMatchObject({ album: m.album })
  })
})
