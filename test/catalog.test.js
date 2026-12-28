import { describe, it, expect } from 'vitest'
import { build, find, findIn, torrentItem, refOf, defaultRef, collectionName, episodeOrder, applyOverride, UNKNOWN_SHOW, trackLengths, lengthOf } from '../js/catalog.js'
import { albumLine, albumVersionLine, discLabel } from '../js/labels.js'
import { sortTitle, slug } from '../js/naming.js'
import { entry, GB } from './fixtures.js'
import { merge, itemOrigin, addedMs, canAct } from '../js/sources.js'
import { entryOf } from '../js/remotes.js'
import { derive } from '../js/library.js'

const remotes = [{ id: 'r1', name: 'desk' }]
const online = new Map([['r1', 'online']])

describe('catalog: movies', () => {
  it('merges versions across torrents, best first', () => {
    const a = entry([['Heat (1995) - 1080p.mkv', 8 * GB]])
    const b = entry([['Heat.1995.2160p.BluRay.mkv', 30 * GB]])
    const cat = build([a, b])
    expect(cat.movies).toHaveLength(1)
    const m = cat.movies[0]
    expect(m).toMatchObject({ id: 'heat~1995', title: 'Heat', year: 1995, sortTitle: 'heat' })
    expect(m.versions.map(v => v.resolution)).toEqual(['2160p', '1080p'])
    expect(m.versions[1].label).toBe('1080p')
    expect(find(cat, 'movie', 'heat~1995')).toBe(m)
    expect(refOf(cat, a.h, 0)).toEqual({ kind: 'movie', item: m })
  })
  it('takes the running time from any version that knows it, not only the best one', () => {
    const a = entry([['Heat (1995) - 1080p.mkv', 8 * GB]], { x: { 0: { dur: 10200 } } })
    const b = entry([['Heat.1995.2160p.BluRay.mkv', 30 * GB]])
    const ep = entry([['Show/Season 1/Show - S01E01.mkv', GB], ['Show/Season 1/Show.S01E01.2160p.mkv', 4 * GB]], { x: { 0: { dur: 2700 } } })
    const cat = build([a, b, ep])
    expect(cat.movies[0].versions[0].resolution).toBe('2160p')
    expect(cat.movies[0].dur).toBe(10200)
    expect(cat.shows[0].episodes[0].dur).toBe(2700)
  })

  it('two versions in one torrent sort by size when the resolution ties', () => {
    const cat = build([entry([['Heat (1995) - A.mkv', 2 * GB], ['Heat (1995) - B.mkv', 5 * GB]])])
    expect(cat.movies[0].versions.map(v => v.label)).toEqual(['B', 'A'])
  })
  it('stacks split parts into one version', () => {
    const cat = build([entry([['Movie (2010) - pt2.avi', GB], ['Movie (2010) - pt1.avi', GB]])])
    expect(cat.movies[0].versions).toHaveLength(1)
    expect(cat.movies[0].versions[0].parts.map(p => p.i)).toEqual([1, 0])
    expect(cat.movies[0].versions[0].size).toBe(2 * GB)
  })
  it('keeps editions apart', () => {
    const cat = build([entry(['Blade Runner (1982) {edition-Final Cut}.mkv', 'Blade Runner (1982).mkv'])])
    expect(cat.movies.map(m => [m.id, m.edition])).toEqual([['blade-runner~1982~final-cut', 'Final Cut'], ['blade-runner~1982', undefined]])
  })
  it('an undated copy joins the one dated match, not one of two', () => {
    const one = build([entry(['Heat (1995).mkv']), entry(['Heat.mkv'])])
    expect(one.movies).toHaveLength(1)
    const two = build([entry(['Heat (1995).mkv']), entry(['Heat (2025).mkv']), entry(['Heat.mkv'])])
    expect(two.movies.map(m => m.id).sort()).toEqual(['heat~', 'heat~1995', 'heat~2025'])
  })
  it('groups by tmdb id', () => {
    const cat = build([entry(['Dune (2021) {tmdb-438631}/Dune (2021).mkv']), entry(['Dune Part One (2021) {tmdb-438631}.mkv'])])
    expect(cat.movies).toHaveLength(1)
    expect(cat.movies[0]).toMatchObject({ id: 'tmdb-438631', ids: { tmdb: '438631' } })
    expect(build([entry(['M (2010) {imdb-tt1}.mkv'])]).movies[0].id).toBe('imdb-tt1')
  })
  it('a title with no letters falls back to the file', () => {
    const e = entry(['!!! (2001).mkv'])
    expect(build([e]).movies[0].id).toBe(e.h + ':0')
  })
  it('rolls up watched, progress, last played and date added', () => {
    const a = entry(['Heat (1995).mkv'], { added: 50, w: { 0: 700 } })
    const b = entry(['Heat (1995) - 4K.mkv'], { added: 10, pos: { 0: [120, 6000, 900] } })
    const m = build([a, b]).movies[0]
    expect(m).toMatchObject({ watched: true, lastPlayed: 900, added: 10, progress: { ref: { h: b.h, i: 0 }, t: 120, d: 6000, at: 900 } })
  })
  it('attaches extras to their movie', () => {
    const cat = build([entry(['Heat (1995)/Heat (1995).mkv', 'Heat (1995)/Featurettes/Making Of.mkv', 'Heat (1995)/Heat (1995)-trailer.mkv'])])
    expect(cat.movies[0].extras.map(x => [x.type, x.title])).toEqual([['featurette', 'Making Of'], ['trailer', 'Heat (1995)']])
    expect(refOf(cat, cat.movies[0].refs[0].h, 1).kind).toBe('extra')
  })
  it('an extras folder at the root goes to the only movie', () => {
    expect(build([entry(['Heat (1995).mkv', 'Extras/Interview.mkv'])]).movies[0].extras).toHaveLength(1)
  })
  it('a loose trailer finds its movie by title, else is listed with other videos', () => {
    const cat = build([entry(['Heat (1995).mkv', 'Alien (1979).mkv', 'Heat (1995)-trailer.mkv', 'Nope (2022)-trailer.mkv'])])
    expect(find(cat, 'movie', 'heat~1995').extras).toHaveLength(1)
    expect(cat.others.map(o => o.title)).toEqual(['Nope (2022)'])
  })
  it('lists small undated videos as other and hides samples', () => {
    const cat = build([entry([['clip.mp4', 1000], ['Movie (2019)/Sample/sample.mkv', 1000], ['Movie (2019)/Movie (2019).mkv', GB]])])
    expect(cat.others.map(o => o.title)).toEqual(['Clip'])
    expect(cat.movies).toHaveLength(1)
    expect(refOf(cat, cat.others[0].ref.h, 0).kind).toBe('other')
  })
  it('lists subtitles per version', () => {
    const cat = build([entry(['Heat (1995).mkv', 'Heat (1995).en.srt', 'Heat (1995).fr.forced.srt'])])
    expect(cat.movies[0].versions[0].subs.map(s => [s.lang, s.forced])).toEqual([['en', false], ['fr', true]])
  })
})

describe('catalog: shows', () => {
  it('builds seasons with specials last and counts multi-episode files twice', () => {
    const cat = build([entry(['Show/Specials/Show - s00e01.mkv', 'Show/Season 02/Show - s02e01.mkv', 'Show/Season 01/Show - s01e02-e03.mkv', 'Show/Season 01/Show - s01e01 - Pilot.mkv'])])
    const s = cat.shows[0]
    expect(s.seasons.map(x => x.n)).toEqual([1, 2, 0])
    expect(s.seasons[0].episodes.map(e => [e.episode, e.episodeEnd, e.title])).toEqual([[1, undefined, 'Pilot'], [2, 3, undefined]])
    expect(s.counts).toEqual({ episodes: 5, unwatched: 5 })
    expect(s.watched).toBe(false)
    expect(find(cat, 'episode', 'show/1~1')).toBe(s.seasons[0].episodes[0])
    expect(refOf(cat, s.refs[0].h, 1)).toMatchObject({ kind: 'episode', show: s })
  })
  it('the same episode in two torrents is one episode with two versions', () => {
    const cat = build([entry(['Show.S01E01.720p.mkv']), entry(['Show.S01E01.1080p.mkv'])])
    expect(cat.shows[0].episodes).toHaveLength(1)
    expect(cat.shows[0].episodes[0].versions.map(v => v.resolution)).toEqual(['1080p', '720p'])
  })
  it('remakes stay apart by year; an undated show joins the single dated one', () => {
    const cat = build([entry(['Doctor Who (2005) - s01e01.mkv']), entry(['Doctor Who (1963) - s01e01.mkv'])])
    expect(cat.shows.map(s => s.id).sort()).toEqual(['doctor-who~1963', 'doctor-who~2005'])
    const one = build([entry(['Lost (2004) - s01e01.mkv']), entry(['Lost - s01e02.mkv'])])
    expect(one.shows).toHaveLength(1)
    expect(one.shows[0]).toMatchObject({ id: 'lost~2004', year: 2004 })
  })
  it('groups by tvdb id and falls back to the hash without a name', () => {
    expect(build([entry(['Show (2020) {tvdb-9}/Season 01/Show (2020) - s01e01.mkv'])]).shows[0].id).toBe('tvdb-9')
    expect(build([entry(['X (2020) {tmdb-7} - s01e01.mkv'])]).shows[0].id).toBe('tmdb-7')
    const e = entry(['Season 2/02.mkv'])
    expect(build([e]).shows[0]).toMatchObject({ id: e.h, title: UNKNOWN_SHOW })
  })
  it('date-based and absolute shows', () => {
    const d = build([entry(['News - 2011-11-16.mkv', 'News - 2011-11-15.mkv', 'News - 2012-01-01.mkv'])]).shows[0]
    expect(d.dated).toBe(true)
    expect(d.seasons.map(s => s.n)).toEqual([2011, 2012])
    expect(d.episodes.map(e => e.date)).toEqual(['2011-11-15', '2011-11-16', '2012-01-01'])
    const a = build([entry(['Frieren - 02.mkv', 'Frieren - 01.mkv'])]).shows[0]
    expect(a.absolute).toBe(true)
  })
  it('rolls up watched episodes and show dates', () => {
    const a = entry(['Show - s01e01.mkv', 'Show - s01e02.mkv'], { added: 5, w: { 0: 100, 1: 300 } })
    const b = entry(['Show - s01e03.mkv'], { added: 50, pos: { 0: [10, 100, 400] } })
    const s = build([a, b]).shows[0]
    expect(s).toMatchObject({ added: 5, addedLatest: 50, lastPlayed: 400, counts: { episodes: 3, unwatched: 1 } })
  })
  it('TV extras attach to the show', () => {
    const s = build([entry(['Show/Season 01/Show - s01e01.mkv', 'Show/Season 01/Trailers/teaser.mkv'])]).shows[0]
    expect(s.extras).toEqual([{ ref: { h: s.refs[0].h, i: 1 }, type: 'trailer', title: 'teaser' }])
  })
  it('episodeOrder puts specials last and dates in order', () => {
    const list = [{ season: 0, episode: 1 }, { season: 2, episode: 1 }, { season: 1, episode: 2 }, { season: 1, episode: 1 }]
    expect(list.sort(episodeOrder).map(e => e.season + '.' + e.episode)).toEqual(['1.1', '1.2', '2.1', '0.1'])
  })
})

describe('catalog: music', () => {
  it('builds artist -> album -> discs, across two torrents', () => {
    const cd1 = entry(['Band/Album (1997)/CD1/01 - A.flac', 'Band/Album (1997)/CD1/02 - B.flac'], { added: 9 })
    const cd2 = entry(['Band/Album (1997)/CD2/01 - C.flac'], { added: 3 })
    const cat = build([cd1, cd2])
    expect(cat.albums).toHaveLength(1)
    const al = cat.albums[0]
    expect(al).toMatchObject({ id: 'band~album', artistId: 'band', artist: 'Band', title: 'Album', year: 1997, compilation: false, added: 3 })
    expect(al.discs.map(d => [d.n, d.tracks.map(t => t.title)])).toEqual([[1, ['A', 'B']], [2, ['C']]])
    expect(cat.artists).toEqual([expect.objectContaining({ id: 'band', name: 'Band', albumIds: ['band~album'] })])
    expect(find(cat, 'artist', 'band').albums[0]).toBe(al)
    expect(refOf(cat, cd2.h, 0)).toEqual({ kind: 'album', item: al })
  })
  it('tags beat disc folders', () => {
    const cat = build([entry(['Band/Album/CD1/01 - A.mp3'], { x: { 0: { disc: 2, tg: 1 } } })])
    expect(cat.albums[0].discs[0].n).toBe(2)
  })
  it('compilations: folder, tag, and three artists without an album artist', () => {
    const va = build([entry(['VA - Now 50/01 - Artist X - Song.mp3', 'VA - Now 50/02 - Artist Y - Tune.mp3'])])
    expect(va.albums[0]).toMatchObject({ artist: 'Various Artists', compilation: true, artistId: 'various-artists' })
    expect(va.albums[0].tracks.map(t => t.artist)).toEqual(['Artist X', 'Artist Y'])
    const tag = build([entry(['Hits/01 - a.mp3'], { x: { 0: { comp: true } } })])
    expect(tag.albums[0].compilation).toBe(true)
    const three = { 0: { artist: 'P' }, 1: { artist: 'Q' }, 2: { artist: 'R' } }
    expect(build([entry(['Mix/01 - a.mp3', 'Mix/02 - b.mp3', 'Mix/03 - c.mp3'], { x: three })]).albums[0].compilation).toBe(true)
    const tagged = { ...three, 0: { artist: 'P', albumArtist: 'P' } }
    expect(build([entry(['Mix/01 - a.mp3', 'Mix/02 - b.mp3', 'Mix/03 - c.mp3'], { x: tagged })]).albums[0]).toMatchObject({ compilation: false, artist: 'P' })
  })
  it('two artists and no album artist: grouped under the folder artist', () => {
    const cat = build([entry(['Band/Album/01 - a.mp3', 'Band/Album/02 - b.mp3'], { x: { 0: { artist: 'Band' }, 1: { artist: 'Band feat. Guest' } } })])
    expect(cat.albums).toHaveLength(1)
    expect(cat.albums[0]).toMatchObject({ artist: 'Band', compilation: false })
  })
  it('without any folder artist the most common track artist owns the album', () => {
    const cat = build([entry(['Album/01 - a.mp3', 'Album/02 - b.mp3', 'Album/03 - c.mp3'], { x: { 0: { artist: 'P' }, 1: { artist: 'P' }, 2: { artist: 'Q' } } })])
    expect(cat.albums[0].artist).toBe('P')
    expect(build([entry(['Album/01 - a.mp3'])]).albums[0].artist).toBe('Unknown artist')
  })
  it('the same track from two torrents is listed once; artists sort albums by year', () => {
    const cat = build([entry(['Band/B (2001)/01 - A.mp3']), entry(['Band/B (2001)/01 - A.flac']), entry(['Band/A (1999)/01 - X.mp3'])])
    expect(find(cat, 'album', 'band~b').tracks).toHaveLength(1)
    expect(find(cat, 'artist', 'band').albums.map(a => a.title)).toEqual(['A', 'B'])
  })
  it('a loose track lands in [Singles]', () => {
    expect(build([entry(['Artist X - Song Y.mp3'])]).albums[0]).toMatchObject({ title: '[Singles]', artist: 'Artist X' })
  })
})

describe('catalog: collections, artwork, edge cases', () => {
  it('a three-movie pack is a collection; a single movie is not', () => {
    const pack = entry(['Alien Anthology (1979-1997) 1080p/Alien (1979).mkv', 'Alien Anthology (1979-1997) 1080p/Aliens (1986).mkv', 'Alien Anthology (1979-1997) 1080p/Alien 3 (1992).mkv'])
    const cat = build([pack, entry(['Heat (1995).mkv'])])
    expect(cat.collections).toHaveLength(1)
    const c = cat.collections[0]
    expect(c).toMatchObject({ id: 'alien-anthology', name: 'Alien Anthology' })
    expect(c.movies.map(m => m.year)).toEqual([1979, 1986, 1992])
    expect(find(cat, 'movie', 'heat~1995').collection).toBeNull()
    expect(find(cat, 'movie', 'alien~1979').collection).toBe('alien-anthology')
    expect(find(cat, 'collection', 'alien-anthology')).toBe(c)
  })
  it('two torrents with the same collection name share it', () => {
    const cat = build([entry(['A (2001).mkv', 'B (2002).mkv'], { n: 'Pack' }), entry(['C (2003).mkv', 'D (2004).mkv'], { n: 'Pack' })])
    expect(cat.collections).toHaveLength(1)
    expect(cat.collections[0].movieIds).toHaveLength(4)
  })
  it('collectionName', () => {
    expect(collectionName({ n: 'The.Matrix.Trilogy.1999-2003.1080p.BluRay', files: [{ p: 'a.mkv' }] })).toBe('The Matrix Trilogy')
    expect(collectionName({ n: '', files: [{ p: '1080p/a.mkv' }] })).toBe('Collection')
    expect(collectionName({ files: [{ p: 'Pack/a.mkv' }, { p: 'Other/b.mkv' }], n: 'Name [x]' })).toBe('Name')
    // a list still being read has gaps: the name, and with it the collection's address, is the same before and after
    const files = new Array(3); files[0] = { p: 'Pack/a.mkv' }; files[2] = { p: 'Pack/b.mkv' }
    expect(collectionName({ files, n: 'Name', partial: true })).toBe('Pack')
  })
  it('items borrow the torrent picture only when the torrent is about them alone', () => {
    const solo = entry(['Heat (1995).mkv'], { th: 'data:heat' })
    const pack = entry(['Alpha (2001).mkv', 'Beta (2002).mkv'], { th: 'data:pack' })
    const shown = entry(['Band/Al/01 - a.mp3'], { x: { 0: { th: 'data:own' } } })
    const cat = build([solo, pack, shown])
    expect(find(cat, 'movie', 'heat~1995').th).toBe('data:heat')
    expect(find(cat, 'movie', 'alpha~2001').th).toBeUndefined()
    expect(cat.collections[0].th).toBeUndefined()
    expect(find(cat, 'album', 'band~al').th).toBe('data:own')
    expect(find(cat, 'artist', 'band').th).toBe('data:own')
  })
  it('an override moves a file between libraries', () => {
    const plain = build([entry(['Show - s01e01.mkv'])])
    expect([plain.movies.length, plain.shows.length]).toEqual([0, 1])
    const moved = build([entry(['Show - s01e01.mkv'], { ov: { 0: { type: 'movie', title: 'A Film', year: 2001 } } })])
    expect([moved.movies.length, moved.shows.length]).toEqual([1, 0])
    expect(moved.movies[0].title).toBe('A Film')
    expect(applyOverride).toBeTypeOf('function')
  })
  it('ignores entries without a file list, unparsed files and odd input', () => {
    const cat = build([{ h: 'x', n: 'pending' }, null, { h: 'y', files: [{ p: 'a.mkv', l: 1 }] }, entry(['readme.nfo', 'poster.jpg'])])
    expect([cat.movies, cat.shows, cat.albums, cat.others]).toEqual([[], [], [], []])
    expect(build().movies).toEqual([])
    expect(build([]).byId.size).toBe(0)
  })
  it('refOf / find miss', () => {
    const cat = build([])
    expect(refOf(cat, 'x', 0)).toBeNull()
    expect(find(cat, 'movie', 'x')).toBeNull()
    expect(find(null, 'movie', 'x')).toBeNull()
  })
  it('sortTitle and slug cases', () => {
    expect(sortTitle('The Matrix')).toBe('matrix')
    expect([slug('Amélie'), slug('千と千尋'), slug('&')]).toEqual(['amelie', '千と千尋', 'and'])
  })
})

describe('defaultRef', () => {
  it('first episode of a pack, else the biggest film, else the first track, else the biggest picture', () => {
    expect(defaultRef(entry([['S - s01e02.mkv', 2 * GB], ['S - s01e01.mkv', GB], ['Extras/x.mkv', 9 * GB]]))).toBe(1)
    expect(defaultRef(entry([['a (2001).mkv', GB], ['b (2001).mkv', 3 * GB], ['b (2001)/Sample/s.mkv', 9 * GB]]))).toBe(1)
    expect(defaultRef(entry(['Al/02 - b.mp3', 'Al/01 - a.mp3']))).toBe(1)
    expect(defaultRef(entry([['a.jpg', 5], ['b.png', 50]]))).toBe(1)
    expect(defaultRef(entry(['a.nfo']))).toBeNull()
    expect(defaultRef(null)).toBeNull()
    expect(defaultRef({ files: [{ p: 'x', l: 1 }] })).toBeNull()
  })
})

describe('catalog: plugin media types', () => {
  it('leaves out the files a plugin claimed', () => {
    const book = entry(['Book/01 - Chapter One.mp3', 'Book/02 - Chapter Two.mp3'], { n: 'Book' })
    const album = entry(['Artist - Album/01 - Song.mp3'], { n: 'Artist - Album' })
    const film = entry(['Film.2001.1080p.mkv'], { n: 'Film' })
    const all = build([book, album, film])
    const claimed = build([book, album, film], { skip: (e, f) => e === book && f.m.kind === 'audio' })
    expect(claimed.albums.length).toBe(all.albums.length - 1)
    expect(claimed.movies.length).toBe(all.movies.length)
    expect(claimed.entries.has(book.h)).toBe(true) // still in files
  })
})

describe('catalog: merged with other bridges’ lists (sources.js)', () => {
  // a remote list as app.js keeps it: checked, made library-shaped, derived with the library's own code
  const remoteEntry = t => { const x = entryOf(t); x.added = addedMs(x.added); derive(x); return x }
  it('a film only on another bridge sits next to this device’s, play prefers the copy here', () => {
    const local = [entry([['Nosferatu (1922) 720p.mkv', 2 * GB]], { added: 5000 })]
    const theirs = [
      remoteEntry({ infoHash: 'c'.repeat(40), name: 'Metropolis', added: 7, files: [{ path: 'Metropolis (1927) 1080p.mkv', length: 4 * GB }], trackers: [] }),
      remoteEntry({ infoHash: 'd'.repeat(40), name: 'Nosferatu', added: 3, files: [{ path: 'Nosferatu (1922) 1080p.mkv', length: 6 * GB }], trackers: [] })
    ]
    const m = merge({ local, remotes, listings: new Map([['r1', { entries: theirs }]]), status: online })
    const cat = build(m.entries, { prefer: r => canAct(m.origin, r.h) })
    expect(cat.movies.map(x => x.title).sort()).toEqual(['Metropolis', 'Nosferatu'])
    const metro = cat.movies.find(x => x.title === 'Metropolis')
    expect(metro.added).toBe(7000)
    expect(itemOrigin(metro, m.origin)).toEqual({ here: false, from: ['r1'] })
    const nos = cat.movies.find(x => x.title === 'Nosferatu')
    expect(nos.versions).toHaveLength(2)
    // the 1080p copy elsewhere would come first by quality; the one here plays
    expect(nos.versions[0].parts[0].h).toBe(local[0].h)
    expect(itemOrigin(nos, m.origin).here).toBe(true)
  })
  it('an episode elsewhere is another version of the same episode', () => {
    const local = [entry(['Old Serial/Season 1/Old Serial - S01E01 - 480p.mkv'])]
    const theirs = [remoteEntry({ infoHash: 'e'.repeat(40), name: 'Old Serial', files: [{ path: 'Old.Serial.S01E01.1080p.mkv', length: GB }, { path: 'Old.Serial.S01E02.1080p.mkv', length: GB }] })]
    const m = merge({ local, remotes, listings: new Map([['r1', { entries: theirs }]]), status: online })
    const cat = build(m.entries, { prefer: r => canAct(m.origin, r.h) })
    expect(cat.shows).toHaveLength(1)
    const [e1, e2] = cat.shows[0].episodes
    expect(e1.versions[0].parts[0].h).toBe(local[0].h)
    expect(itemOrigin(e2, m.origin).here).toBe(false)
    // without a preference the best copy leads, wherever it is
    expect(build(m.entries).shows[0].episodes[0].versions[0].parts[0].h).toBe('e'.repeat(40))
  })
  it('an album here in MP3 and elsewhere in FLAC: the recording here leads, its tracks play', () => {
    const local = [entry(['Ada Wren - Salt Roads (2015)/01 - Open.mp3', 'Ada Wren - Salt Roads (2015)/02 - Close.mp3'])]
    const theirs = [remoteEntry({ infoHash: 'f'.repeat(40), name: 'Ada Wren - Salt Roads [FLAC]', files: ['01 - Open.flac', '02 - Close.flac'].map(f => ({ path: 'Ada Wren - Salt Roads [FLAC]/' + f, length: 30e6 })) })]
    const m = merge({ local, remotes, listings: new Map([['r1', { entries: theirs }]]), status: online })
    // without a preference the lossless copy elsewhere is the one shown
    expect(build(m.entries).albums[0].tracks.every(t => t.ref.h === 'f'.repeat(40))).toBe(true)
    const al = build(m.entries, { prefer: r => canAct(m.origin, r.h) }).albums
    expect(al).toHaveLength(1)
    expect(al[0].versions.map(v => v.ext)).toEqual(['MP3', 'FLAC'])
    expect(al[0].tracks.every(t => t.ref.h === local[0].h)).toBe(true)
    expect(itemOrigin(al[0], m.origin).here).toBe(true)
  })
  it('a book here and on another bridge: the recording here leads, with its chapters, even against a fuller one', () => {
    const local = [entry([['Ada Quill - An Invented Tale/Ada Quill - An Invented Tale.m4b', 300e6]])]
    const theirs = [remoteEntry({
      infoHash: 'f'.repeat(40),
      name: 'Ada Quill - An Invented Tale',
      files: Array.from({ length: 12 }, (_, i) => ({ path: `Ada Quill - An Invented Tale/${String(i + 1).padStart(2, '0')} - An Invented Tale.mp3`, length: 14e6 }))
    })]
    const m = merge({ local, remotes, listings: new Map([['r1', { entries: theirs }]]), status: online })
    // without a preference the recording in many files wins (a book in chapters), the one elsewhere
    const plain = build(m.entries)
    expect(plain.books).toHaveLength(1)
    expect(plain.books[0].versions).toHaveLength(2)
    expect(plain.books[0].versions[0].parts[0].h).toBe('f'.repeat(40))
    const b = build(m.entries, { prefer: r => canAct(m.origin, r.h) }).books[0]
    expect(b.versions[0].parts[0].h).toBe(local[0].h)
    expect(b.chapters.every(c => c.ref.h === local[0].h)).toBe(true)
    expect(itemOrigin(b, m.origin).here).toBe(true)
  })

  // a library chosen in the scope switch: what it hides is still known to the whole catalog
  const mixed = () => {
    const local = [entry([['Quill Harbour (2011) 1080p.mkv', 2 * GB]], { added: 5000 })]
    const theirs = [
      remoteEntry({ infoHash: 'a'.repeat(40), name: 'Tamsin Vale - Glass Orchard (2020)', files: ['01 - Seed.flac', '02 - Root.flac'].map(f => ({ path: 'Tamsin Vale - Glass Orchard (2020)/' + f, length: 30e6 })) }),
      remoteEntry({ infoHash: 'b'.repeat(40), name: 'Pell Garrow - The Tin Lantern (Unabridged)', files: Array.from({ length: 4 }, (_, i) => ({ path: `Pell Garrow - The Tin Lantern/The Tin Lantern - Part 0${i + 1} of 04.mp3`, length: 31e6 })) }),
      remoteEntry({ infoHash: 'c'.repeat(40), name: 'Brindle Court S01', files: [1, 2].map(i => ({ path: `Brindle Court S01/Brindle Court - S01E0${i}.mkv`, length: GB })) }),
      remoteEntry({ infoHash: 'd'.repeat(40), name: 'notes', files: [{ path: 'notes/readme.pdf', length: 4000 }] })
    ]
    const listings = new Map([['r1', { entries: theirs }]])
    const whole = merge({ local, remotes, listings, status: online })
    const only = merge({ local, remotes, listings, status: online, filter: 'r1' })
    return { local, theirs, whole: build(whole.entries), only: build(only.entries), here: build(local) }
  }
  it('findIn: the first catalog that knows the item', () => {
    const { here, only, whole } = mixed()
    // the film only this device has is hidden by the choice of r1, known to the library and to the whole
    expect(find(only, 'movie', 'quill-harbour~2011')).toBeNull()
    expect(findIn([here, whole], 'movie', 'quill-harbour~2011')).toBe(find(here, 'movie', 'quill-harbour~2011'))
    // an album and a book only the other library has: known to the whole catalog only
    const al = whole.albums.find(x => x.title === 'Glass Orchard')
    expect(findIn([here, whole], 'album', al.id)).toBe(al)
    const book = whole.books.find(x => x.title === 'The Tin Lantern')
    expect(findIn([null, here, whole], 'book', book.id)).toBe(book)
    expect(findIn([here, whole], 'artist', whole.artists.find(a => a.name === 'Tamsin Vale').id).name).toBe('Tamsin Vale')
    expect(findIn([here, whole], 'show', 'no-such-show')).toBeNull()
    expect(findIn([], 'movie', 'x')).toBeNull()
  })
  it('torrentItem: the film, show, album or book a torrent holds', () => {
    const { local, theirs, whole } = mixed()
    expect(torrentItem(whole, local[0])).toMatchObject({ kind: 'movie', item: { title: 'Quill Harbour', year: 2011 } })
    expect(torrentItem(whole, theirs[0])).toMatchObject({ kind: 'album', item: { title: 'Glass Orchard', artist: 'Tamsin Vale' } })
    expect(torrentItem(whole, theirs[1])).toMatchObject({ kind: 'book', item: { title: 'The Tin Lantern' } })
    // an episode gives its show
    expect(torrentItem(whole, theirs[2])).toMatchObject({ kind: 'show', item: { title: 'Brindle Court' } })
    // nothing the catalog files as one of those, or no catalog, or no files
    expect(torrentItem(whole, theirs[3])).toBeNull()
    expect(torrentItem(null, theirs[0])).toBeNull()
    expect(torrentItem(whole, { h: 'e'.repeat(40) })).toBeNull()
    expect(torrentItem(whole, null)).toBeNull()
  })
  it('torrentItem skips an extra or a loose file before the film', () => {
    const e = entry([['Wren Hollow (2004)/Extras/Trailer.mkv', GB / 4], ['Wren Hollow (2004)/Wren Hollow (2004).mkv', 3 * GB]])
    const cat = build([e])
    expect(refOf(cat, e.h, 0).kind).toBe('extra')
    expect(torrentItem(cat, e)).toMatchObject({ kind: 'movie', item: { title: 'Wren Hollow' } })
  })
})

describe('catalog: album versions, doubts, appears on', () => {
  const MB = 1024 ** 2
  it('one album in MP3 and FLAC is one album of two versions, lossless shown until one is played', () => {
    const mp3 = entry(['Ada Wren/Salt Roads (2015)/01 - Open.mp3', 'Ada Wren/Salt Roads (2015)/02 - Close.mp3', 'Ada Wren/Salt Roads (2015)/03 - Tide.mp3'])
    const flac = entry(['Ada Wren - Salt Roads [FLAC]/01 - Open.flac', 'Ada Wren - Salt Roads [FLAC]/02 - Close.flac', 'Ada Wren - Salt Roads [FLAC]/03 - Tide.flac'])
    let al = build([mp3, flac]).albums
    expect(al).toHaveLength(1)
    expect(al[0].versions.map(v => [v.ext, v.tracks.length])).toEqual([['FLAC', 3], ['MP3', 3]])
    expect(al[0].tracks).toHaveLength(3)
    expect(al[0].tracks.every(t => t.ref.h === flac.h)).toBe(true)
    mp3.pos = { 1: [10, 200, 50] }
    al = build([mp3, flac]).albums
    expect(al[0].tracks.every(t => t.ref.h === mp3.h)).toBe(true)
    expect(al[0].refs).toHaveLength(6)
  })
  it('two formats in one folder are two recordings only when each has several files', () => {
    const both = build([entry(['A/B/01 - x.mp3', 'A/B/02 - y.mp3', 'A/B/01 - x.flac', 'A/B/02 - y.flac'])]).albums[0]
    expect(both.versions).toHaveLength(2)
    const bonus = build([entry(['A/B/01 - x.mp3', 'A/B/02 - y.mp3', 'A/B/03 - z.m4a'])]).albums[0]
    expect(bonus.versions).toHaveLength(1)
    expect(bonus.tracks).toHaveLength(3)
  })
  it('sums each disc\'s running time, a track not read yet worked out from its size at the others\' bit rate', () => {
    const e = entry(['A/B/CD1/01 - x.mp3', 'A/B/CD1/02 - y.mp3', 'A/B/CD2/01 - z.mp3'], { x: { 0: { dur: 100 }, 1: { dur: 50 } } })
    const al = build([e]).albums[0]
    expect(al.discs.map(d => [d.dur, !!d.durEst])).toEqual([[150, false], [75, true]])
    expect([al.dur, al.durEst]).toEqual([225, true])
  })
  it('never passes off the few known lengths as the album\'s: nothing, then an estimate, then the exact sum', () => {
    const files = ['Ada Wren/Lanterns/01 - a.mp3', 'Ada Wren/Lanterns/02 - b.mp3', 'Ada Wren/Lanterns/03 - c.mp3', 'Ada Wren/Lanterns/04 - d.mp3'].map(p => [p, 1.2 * MB])
    const at = x => build([entry(files, { x })]).albums[0]
    // none read: no length at all (not "1 min")
    expect(at({})).toMatchObject({ dur: undefined, durEst: undefined })
    expect(albumLine(at({}))).toBe('Ada Wren · 4 tracks')
    // one played: the other three are worked out from their sizes
    expect(albumLine(at({ 0: { dur: 75 } }))).toBe('Ada Wren · 4 tracks · ~5 min')
    expect(at({ 0: { dur: 75 } })).toMatchObject({ dur: 300, durEst: true })
    // every one known: the exact sum, no "~"
    const all = at({ 0: { dur: 75 }, 1: { dur: 75 }, 2: { dur: 75 }, 3: { dur: 76 } })
    expect([all.dur, all.durEst, albumLine(all)]).toEqual([301, undefined, 'Ada Wren · 4 tracks · 5 min'])
    expect(albumVersionLine(at({ 0: { dur: 75 } }).versions[0])).toBe('MP3 · 4 tracks · ~5 min')
    expect(discLabel(at({ 0: { dur: 75 } }), at({ 0: { dur: 75 } }).discs[0])).toBe('~5 min')
  })
  it('a track of unknown size leaves the length unknown rather than guessed', () => {
    expect(lengthOf(trackLengths([{ dur: 75, size: 1 }, { size: 0 }]))).toEqual({})
    expect(lengthOf([])).toEqual({})
    expect(lengthOf(trackLengths([{ dur: 75 }, { dur: 80 }]))).toEqual({ dur: 155 })
  })
  it('flags an album with no artist, loose singles, and many long files', () => {
    expect(build([entry(['Salt Roads/01 - Open.mp3'])]).albums[0].unsure).toEqual(['no-artist'])
    expect(build([entry(['Open.mp3'])]).albums[0].unsure).toEqual(['no-artist', 'singles'])
    const rock = Object.fromEntries(Array.from({ length: 31 }, (_, n) => [n, { genre: 'Rock' }])) // a music genre keeps it from books.js
    const long = entry(Array.from({ length: 31 }, (_, n) => [`Ada Wren/The Long Road/${String(n + 1).padStart(2, '0')} - Track.mp3`, 20 * MB]), { x: rock })
    expect(build([long]).albums[0].unsure).toEqual(['long'])
    const hours = entry(['Ada Wren/Hours/01 - a.mp3'], { x: { 0: { dur: 6 * 3600, genre: 'Rock' } } })
    expect(build([hours]).albums[0].unsure).toEqual(['long'])
    // an estimated total is not "long": twelve 8 MB tracks with only the first read (32 min) would sum to hours
    const twelve = entry(Array.from({ length: 12 }, (_, n) => [`Ada Wren/Wide Sky/${String(n + 1).padStart(2, '0')} - Track.flac`, 8 * MB]), { x: { 0: { dur: 1920, genre: 'Rock' } } })
    const sky = build([twelve]).albums[0]
    expect([sky.dur, sky.durEst, sky.unsure]).toEqual([23040, true, []])
    const said = entry(['Salt Roads/01 - Open.mp3'], { ov: { 0: { type: 'track' } } })
    expect(build([said]).albums[0].unsure).toEqual([])
  })
  it('films and shows carry what the indexer doubted, until any file of them is edited', () => {
    const cat = build([entry([1, 2].map(n => [`Glass Hours 1926/Glass Hours part ${n}.avi`, 300 * MB])), entry(['Season 2/02.mkv'], { n: 'Night Harbor' })])
    expect(cat.movies[0].unsure).toEqual(['parts'])
    expect(cat.shows[0].unsure).toEqual(['torrent-name'])
    const ok = build([entry(['Season 2/02.mkv'], { n: 'Night Harbor', ov: { 0: { type: 'episode' } } })])
    expect(ok.shows[0]).toMatchObject({ title: 'Night Harbor', unsure: [] })
  })
  it('a compilation appears on the page of each artist with albums of their own', () => {
    const own = entry(['Ada Wren/Salt Roads/01 - Open.mp3'])
    const va = entry(['VA - Harbor Lights/01 - Ada Wren - Tide.mp3', 'VA - Harbor Lights/02 - Glass Hours - Dawn.mp3'])
    const cat = build([own, va])
    const ada = find(cat, 'artist', 'ada-wren')
    expect(ada.appearsOn.map(a => a.title)).toEqual(['Harbor Lights'])
    expect(find(cat, 'artist', 'various-artists').appearsOn).toEqual([])
  })
})

describe('a book\'s details: its own, or what was looked up, as the user chose', () => {
  const book = ov => entry([['Jane Austen - Emma/01 - Chapter 1.mp3', 9e6], ['Jane Austen - Emma/02 - Chapter 2.mp3', 9e6]], {
    x: { 0: { th: 'own', year: 1990, album: 'Emma', artist: 'Jane Austen' }, 1: { album: 'Emma', artist: 'Jane Austen' } },
    ov: { 0: { type: 'chapter', ...ov }, 1: { type: 'chapter', ...ov } }
  })
  const info = { year: 1815, author: 'J. Austen', th: 'looked', summary: 'S' }
  const of = ov => build([book(ov)], { info: () => info }).books[0]
  it('without a choice: its own author and cover, the year it was first published', () => {
    expect(of({})).toMatchObject({ author: 'Jane Austen', year: 1815, th: 'own', pic: { own: 'own', looked: 'looked' }, ownFields: { author: 'Jane Austen', year: 1990 } })
    expect(of({}).use).toBeUndefined()
  })
  it('use looked: the looked-up author and cover first; use own: its own year too', () => {
    expect(of({ use: 'looked' })).toMatchObject({ author: 'J. Austen', year: 1815, th: 'looked', use: 'looked' })
    expect(of({ use: 'own' })).toMatchObject({ author: 'Jane Austen', year: 1990, th: 'own', use: 'own' })
    expect(build([book({ use: 'own' })], { info: () => ({ year: 1815 }) }).books[0]).toMatchObject({ year: 1990 })
  })
  it('an edit wins whatever was chosen', () => {
    expect(of({ use: 'looked', author: 'Someone Else', year: 2001 })).toMatchObject({ author: 'Someone Else', year: 2001 })
  })
  it('a pick: asked for by it, still "as is", and it means use looked (a stored own wins)', () => {
    const asked = []
    const b = build([book({ pick: 'book:OL7W' })], { info: (id, pick) => { asked.push(pick); return info } }).books[0]
    expect(asked).toEqual(['book:OL7W'])
    expect(b).toMatchObject({ pick: 'book:OL7W', use: 'looked', author: 'J. Austen', th: 'looked' })
    expect(of({ pick: 'book:OL7W', use: 'own' })).toMatchObject({ pick: 'book:OL7W', use: 'own', author: 'Jane Austen' })
    // a pick of another kind is none
    expect(of({ pick: 'movie:tt0012345' })).toMatchObject({ pick: undefined, use: undefined })
  })
})

describe('a pick on films, shows and albums', () => {
  it('from any file of the item, its own kind only; it means use looked', () => {
    const films = build([entry([['First Light (1931).mkv', 2e9]], { ov: { 0: { pick: 'movie:tt0012345' } } })])
    expect(films.movies[0]).toMatchObject({ pick: 'movie:tt0012345', use: 'looked' })
    expect(films.movies[0].unsure).toEqual([])
    // a show's pick on one episode covers the show, also episodes of another torrent added later
    const s = build([entry([['Night Harbor S01E01.mkv', 9e8]], { ov: { 0: { pick: 'show:tm77' } } }), entry([['Night Harbor S01E02.mkv', 9e8]])])
    expect(s.shows).toHaveLength(1)
    expect(s.shows[0]).toMatchObject({ pick: 'show:tm77', use: 'looked' })
    const wrong = build([entry([['Night Harbor S01E01.mkv', 9e8]], { ov: { 0: { pick: 'movie:tt0012345', use: 'own' } } })])
    expect(wrong.shows[0]).toMatchObject({ pick: undefined, use: 'own' })
    const al = build([entry(['Ada Wren/Salt Roads/01 - Open.mp3'], { ov: { 0: { pick: 'album:123' } } })])
    expect(al.albums[0]).toMatchObject({ pick: 'album:123', use: 'looked' })
  })
})
