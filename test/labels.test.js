import { describe, it, expect } from 'vitest'
import { build } from '../js/catalog.js'
import {
  movieLine, movieTileLine, versionLine, episodeCode, episodeTitle, seasonLabel, showLine, showTileLine, tileYear, defaultSeason,
  deckLine, albumLine, trackArtist, subLabel, listState, EXTRA_LABEL, SORT_LABEL, bookLine, missingHeading, lineItem
} from '../js/labels.js'
import { entry } from './fixtures.js'

describe('movie lines', () => {
  const one = build([entry(['Dune.Part.Two.2024.2160p.WEB-DL.HDR10.x265-GRP.mkv'], { x: { 0: { dur: 9960 } } })]).movies[0]
  const two = build([entry(['Heat (1995) - 1080p.mkv', 'Heat (1995) - 2160p.mkv'])]).movies[0]
  it('detail line', () => {
    expect(movieLine(one)).toBe('2024 · 2h 46m · 2160p WEB-DL HDR10')
    expect(movieLine({ versions: [], year: 2001 })).toBe('2001')
  })
  it('tile line', () => {
    expect(movieTileLine(one)).toBe('2024 · 2160p')
    expect(movieTileLine(two)).toBe('1995 · 2 versions')
    // the files gave no year: the one a lookup found; the files' own wins
    expect(movieTileLine({ ...one, year: undefined, info: { year: 1931 } })).toBe('1931 · 2160p')
    expect(movieTileLine({ ...one, info: { year: 1931 } })).toBe('2024 · 2160p')
    expect(tileYear(null)).toBeUndefined()
    expect(tileYear({ info: {} })).toBeUndefined()
  })
  it('the looked-up year first when the user chose what was looked up, unless they typed the year', () => {
    expect(tileYear({ year: 2024, info: { year: 2023 }, use: 'looked' })).toBe(2023)
    expect(tileYear({ year: 2024, info: {}, use: 'looked' })).toBe(2024)
    expect(tileYear({ year: 2024, info: { year: 2023 }, use: 'looked', yearSaid: true })).toBe(2024)
    expect(tileYear({ year: 2024, info: { year: 2023 }, use: 'own' })).toBe(2024)
    expect(movieTileLine({ ...one, use: 'looked', info: { year: 2023 } })).toBe('2023 · 2160p')
    // the page's line too, and only then
    expect(movieLine(lineItem({ ...one, use: 'looked', info: { year: 2023 } }))).toBe('2023 · 2h 46m · 2160p WEB-DL HDR10')
    expect(lineItem(one)).toBe(one)
    expect(lineItem({ ...one, use: 'own', info: { year: 2023 } }).year).toBe(2024)
  })
  it('version line drops a label that repeats the resolution', () => {
    expect(versionLine(two.versions[0])).toBe('2160p')
    expect(versionLine({ label: 'Director\'s Cut', resolution: '1080p', source: 'BluRay', vcodec: 'x265', hdr: 'HDR10' })).toBe('Director\'s Cut · 1080p · BluRay · x265 · HDR10')
    expect(versionLine({})).toBe('file')
  })
})

describe('episode labels', () => {
  it.each([
    [{ season: 2, episode: 7 }, 'S02 E07', 'Episode 7'],
    [{ season: 2, episode: 7, title: 'Lockdown' }, 'S02 E07', '7 · Lockdown'],
    [{ season: 1, episode: 7, episodeEnd: 8 }, 'S01 E07–08', '7–8'],
    [{ season: 1, episode: 7, episodeEnd: 8, title: 'Two Parter' }, 'S01 E07–08', '7–8 · Two Parter'],
    [{ season: 2011, date: '2011-11-15' }, '2011-11-15', '2011-11-15'],
    [{ season: 2011, date: '2011-11-15', title: 'Guest' }, '2011-11-15', '2011-11-15 · Guest'],
    [{ season: 1, episode: 105, abs: 105 }, 'E105', 'Episode 105']
  ])('%o', (ep, code, title) => {
    expect(episodeCode(ep)).toBe(code)
    expect(episodeTitle(ep)).toBe(title)
  })
  it('season pivots', () => {
    expect(seasonLabel({}, 1)).toBe('season 1')
    expect(seasonLabel({}, 0)).toBe('specials')
    expect(seasonLabel({ dated: true }, 2011)).toBe('2011')
    expect(seasonLabel({ absolute: true }, 1)).toBe('episodes')
  })
  it('show line', () => {
    const s = build([entry(['Lost (2004)/Season 01/Lost - s01e01.mkv', 'Lost (2004)/Season 02/Lost - s02e01.mkv', 'Lost (2004)/Specials/Lost - s00e01.mkv'])]).shows[0]
    expect(showLine(s)).toBe('2004 · 2 seasons · 3 episodes')
    const a = build([entry(['Frieren - 01.mkv', 'Frieren - 02.mkv'])]).shows[0]
    expect(showLine(a)).toBe('2 episodes')
    expect(showTileLine({ ...a, info: { year: 2019 } })).toBe('2019 · 2 episodes')
    expect(showTileLine(s)).toBe(showLine(s))
  })
  it('a show opens on the season to watch next, else the first', () => {
    const files = ['S/Season 01/S - s01e01.mkv', 'S/Season 02/S - s02e01.mkv', 'S/Season 02/S - s02e02.mkv']
    expect(defaultSeason(build([entry(files)]).shows[0])).toBe(1)
    expect(defaultSeason(build([entry(files, { w: { 0: 5 } })]).shows[0])).toBe(2)
    expect(defaultSeason(build([entry(files, { pos: { 2: [100, 2000, 9] } })]).shows[0])).toBe(2)
    expect(defaultSeason({ seasons: [], episodes: [] })).toBeUndefined()
  })
})

describe('deck, album, track and subtitle lines', () => {
  const ep = { season: 2, episode: 7 }
  it('deckLine', () => {
    expect(deckLine({ kind: 'episode', item: ep, t: 60, d: 1440 })).toBe('S02 E07 · 23 min left')
    expect(deckLine({ kind: 'episode', item: ep, next: true })).toBe('next up · S02 E07')
    expect(deckLine({ kind: 'movie', t: 600, d: 6000 })).toBe('1h 30m left')
    expect(deckLine({ kind: 'movie', t: 600, d: 0 })).toBe('in progress')
  })
  it('albumLine and trackArtist', () => {
    const al = build([entry(['Björk/Homogenic (1997)/01 - a.flac', 'Björk/Homogenic (1997)/02 - b.flac'], { x: { 0: { dur: 1500 }, 1: { dur: 1080, artist: 'Björk feat. X' } } })]).albums[0]
    expect(albumLine(al)).toBe('Björk · 1997 · 2 tracks · 43 min')
    expect(trackArtist(al.tracks[0], al)).toBe('')
    expect(trackArtist(al.tracks[1], al)).toBe('Björk feat. X')
  })
  it('subLabel', () => {
    expect(subLabel({ lang: 'en' })).toBe('en')
    expect(subLabel({ lang: 'en', forced: true })).toBe('en forced')
    expect(subLabel({ lang: 'es', sdh: true })).toBe('es sdh')
    expect(subLabel({})).toBe('unknown')
  })
  it('labels exist for every extra type and sort', () => {
    expect(Object.keys(EXTRA_LABEL)).toHaveLength(8)
    expect(SORT_LABEL.added).toBe('date added')
  })
})

describe('listState', () => {
  it('reads tab and sort, falling back to the defaults', () => {
    expect(listState('movies', { f: 'unwatched', sort: 'year' })).toMatchObject({ tab: 'unwatched', sort: 'year' })
    expect(listState('movies', { f: 'bogus', sort: 'bogus' })).toMatchObject({ tab: 'all', sort: 'title' })
    expect(listState('shows', { sort: 'year' }).sort).toBe('title') // shows have no year sort
    expect(listState('music', { f: 'albums' })).toMatchObject({ tab: 'albums', tabs: ['artists', 'albums', 'playlists', 'share', 'look', 'nf'] })
    expect(listState('movies', { f: 'look' }).tab).toBe('look')
    expect(listState('shows', { f: 'look' }).tab).toBe('look')
    for (const v of ['movies', 'shows', 'music', 'audiobooks']) expect(listState(v, { f: 'nf' }).tab).toBe('nf') // no details
    expect(listState('home')).toMatchObject({ tab: 'all', sort: 'title' })
  })
})

describe('media uplift lines', () => {
  it('specials count, watched share, a film\'s place, discs and recordings', async () => {
    const { watchedLine, watchedShare, resumeLine, discLabel, albumVersionLine } = await import('../js/labels.js')
    const s = build([entry(['Night Harbor (2019)/Season 01/Night Harbor - s01e01.mkv', 'Night Harbor (2019)/Season 01/Night Harbor - s01e02.mkv', 'Night Harbor (2019)/Specials/Night Harbor - s00e01.mkv'], { w: { 0: 5 } })]).shows[0]
    expect(seasonLabel(s, 0)).toBe('specials · 1')
    expect(watchedLine(s)).toBe('1 of 3 watched')
    expect(watchedShare(s)).toBeCloseTo(1 / 3)
    expect(watchedLine({ counts: { episodes: 3, unwatched: 3 } })).toBe('')
    expect(watchedShare({ counts: { episodes: 0, unwatched: 0 } })).toBe(0)
    const a = build([entry(['Hoshi no Uta - 01.mkv', 'Hoshi no Uta - 02.mkv', 'Hoshi no Uta - 02.5.mkv'])]).shows[0]
    expect(a.seasons.map(x => seasonLabel(a, x.n))).toEqual(['episodes', 'specials · 1'])
    expect(resumeLine({ t: 3730, d: 6610 })).toBe('resume 1:02:10 · 48 min left')
    expect(resumeLine({ t: 30, d: 6610 })).toBe('')
    expect(resumeLine(null)).toBe('')
    expect(discLabel({ discs: [1, 2] }, { n: 2, dur: 2460 })).toBe('disc 2 · 41 min')
    expect(discLabel({ discs: [1] }, { n: 1 })).toBe('')
    expect(albumVersionLine({ ext: 'FLAC', tracks: [1, 2], dur: 2580 })).toBe('FLAC · 2 tracks · 43 min')
  })
})

describe('missingHeading: an item the scope switch hides', () => {
  const cat = build([
    entry(['Brindle Court (2019) 1080p.mkv'], { x: { 0: { dur: 6000 } } }),
    entry(['Brindle Court (2021) 1080p.mkv']),
    entry(['Lark Street/Season 1/Lark Street - s01e01.mkv', 'Lark Street/Season 1/Lark Street - s01e02.mkv']),
    entry(['Tamsin Vale - Glass Orchard (2020)/01 - Seed.mp3', 'Tamsin Vale - Glass Orchard (2020)/02 - Root.mp3']),
    entry(Array.from({ length: 4 }, (_, i) => [`Pell Garrow - The Tin Lantern/The Tin Lantern - Part 0${i + 1} of 04.mp3`, 31e6]), { n: 'Pell Garrow - The Tin Lantern (Unabridged)' })
  ])
  it('names the item, with the line its page shows', () => {
    const mv = cat.movies.find(m => m.year === 2019)
    expect(missingHeading('movie', mv)).toEqual({ title: 'Brindle Court', line: movieLine(mv) })
    expect(missingHeading('movie', mv).line).toMatch(/^2019 · 1h 40m/)
    const s = cat.shows[0]
    expect(missingHeading('show', s)).toEqual({ title: 'Lark Street', line: '1 season · 2 episodes' })
    const al = cat.albums[0]
    expect(missingHeading('album', al)).toEqual({ title: 'Glass Orchard', line: albumLine(al) })
    expect(missingHeading('artist', cat.artists[0])).toEqual({ title: 'Tamsin Vale', line: '1 album' })
    const b = cat.books[0]
    expect(missingHeading('book', b)).toEqual({ title: 'The Tin Lantern', line: bookLine(b) })
    expect(missingHeading('book', b).line).toMatch(/^Pell Garrow/)
    expect(missingHeading('collection', { name: 'Brindle Court', movies: [1, 2] })).toEqual({ title: 'Brindle Court', line: '2 movies' })
  })
  it('the kind\'s word only when nothing holds the item', () => {
    expect(missingHeading('movie', null)).toEqual({ title: 'movie', line: '' })
    expect(missingHeading('show')).toEqual({ title: 'show', line: '' })
    expect(missingHeading('collection', null).title).toBe('collection')
    expect(missingHeading('artist', null).title).toBe('artist')
    expect(missingHeading('album', null).title).toBe('album')
    expect(missingHeading('book', null).title).toBe('audiobook')
    expect(missingHeading('other', null).title).toBe('other')
    // an item without a name of its own, or of an unknown kind: the word, and no line
    expect(missingHeading('album', { tracks: [] }).title).toBe('album')
    expect(missingHeading('other', { title: 'x' })).toEqual({ title: 'x', line: '' })
    expect(missingHeading('collection', { name: 'y' }).line).toBe('0 movies')
    expect(missingHeading('artist', { name: 'z' }).line).toBe('0 albums')
  })
})
