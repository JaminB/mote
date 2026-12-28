import { describe, it, expect } from 'vitest'
import { bareEncoding, encodings, distinctVideos, encodingOrder, classifyTorrent } from '../js/infer.js'
import { identifyAll } from '../js/naming.js'
import { build, defaultRef } from '../js/catalog.js'
import { applySupplied } from '../js/source-fields.js'
import { derive } from '../js/library.js'
import { versionLine } from '../js/labels.js'
import { entry, GB } from './fixtures.js'

const MB = 1024 ** 2
const PID = 'io.github.you.example'
// the files of an Internet Archive film's torrent: a disc's original and what the Archive made of it
const ARCHIVE = [['salt_roads/salt_roads.mpeg', 3292 * MB], ['salt_roads/salt_roads.mp4', 575 * MB], ['salt_roads/salt_roads.ogv', 390 * MB], ['salt_roads/salt_roads_512kb.mp4', 401 * MB]]
const picked = e => e.files[defaultRef(e)].p.split('/').pop()
const filmsOf = e => build([e]).movies.map(m => [m.title, m.versions.length])

describe('encodings: which videos are one film', () => {
  const groups = files => [...new Set(encodings(files.map(([p, l]) => ({ p, l }))).values())]
  it('the same folder and name, whatever the format or the mark of a smaller one', () => {
    expect(groups(ARCHIVE)).toEqual([[0, 1, 2, 3]])
    expect(groups([['a/Film.AVI', GB], ['a/film.ia.mp4', GB]])).toEqual([[0, 1]])
    expect([bareEncoding('a/film_512kb.mp4'), bareEncoding('a/film_64kb.mp4'), bareEncoding('a/film.ia.mp4'), bareEncoding('a/film_512kb_b.mp4')]).toEqual(['a/film.mp4', 'a/film.mp4', 'a/film.mp4', 'a/film_512kb_b.mp4'])
  })
  it('not two names, not two folders, not a picture or a sound beside the film', () => {
    expect(groups([['a/one.avi', GB], ['a/two.mp4', GB]])).toEqual([])
    expect(groups([['a/film.avi', GB], ['b/film.mp4', GB]])).toEqual([])
    expect(groups([['a/film.avi', GB], ['a/film.jpg', 9], ['a/film.mp3', 60 * MB]])).toEqual([])
    expect(encodings([{}, null, { p: 5 }]).size).toBe(0)
  })
  it('not a tiny clip with the film\'s own name', () => {
    expect(groups([['a/film.avi', 700 * MB], ['a/film.mp4', 20 * MB]])).toEqual([])
    expect(groups([['a/short.mpeg', 300 * MB], ['a/short.mp4', 30 * MB]])).toEqual([[0, 1]])
    expect(distinctVideos([{ p: 'a/film.avi', l: 1 }, { p: 'a/film.mp4', l: 1 }, { p: 'a/two.mp4', l: 1 }])).toBe(2)
  })
  it('orders what a browser plays first, then by size; mkv and mov are not put behind', () => {
    const order = list => list.map(([p, l]) => ({ p, l })).sort(encodingOrder).map(f => f.p)
    expect(order([['f.mpeg', 9], ['f.ogv', 8], ['f.mp4', 2], ['f.webm', 3]])).toEqual(['f.webm', 'f.mp4', 'f.mpeg', 'f.ogv'])
    expect(order([['f.mp4', 2], ['f.mkv', 9], ['f.mov', 5]])).toEqual(['f.mkv', 'f.mov', 'f.mp4'])
  })
})

describe('encodings: play and the library', () => {
  it('an Archive film is one movie, and play takes the biggest format a browser plays', () => {
    const e = entry(ARCHIVE)
    expect(picked(e)).toBe('salt_roads.mp4')
    const [m, ...more] = build([e]).movies
    expect(more).toEqual([])
    expect(m.title).toBe('Salt Roads')
    expect(m.versions.map(versionLine)).toEqual(['MP4', 'MP4', 'MPEG', 'OGV'])
    expect(m.versions[0].parts[0].i).toBe(1)
    expect(classifyTorrent(e.files).kind).toBe('movie')
  })
  it('a short film\'s small MP4 is no sample of its original', () => {
    const e = entry([['reel/reel.mpeg', 300 * MB], ['reel/reel.mp4', 30 * MB]])
    expect(picked(e)).toBe('reel.mp4')
    expect(filmsOf(e)).toEqual([['Reel', 2]])
  })
  it('a tiny clip with the film\'s own name still is one', () => {
    const e = entry([['reel/reel.avi', 700 * MB], ['reel/reel.mp4', 20 * MB]])
    expect(picked(e)).toBe('reel.avi')
    expect(e.files[1].m.sample).toBe(true)
  })
  it('one video stays as it was, whatever its format', () => {
    for (const p of ['Reel/Reel.avi', 'Reel/Reel_512kb.mp4']) {
      const e = entry([[p, 300 * MB]])
      expect(defaultRef(e)).toBe(0)
      expect(build([e]).movies[0].versions[0].label).toBeUndefined()
    }
    expect(build([entry([['Reel/Reel_512kb.mp4', 300 * MB]])]).movies[0].title).toBe('Reel 512kb')
  })
  it('several films stay several, each with its formats; play opens the biggest film, in a format that plays', () => {
    const e = entry([['Box/One (1931).avi', 2 * GB], ['Box/One (1931).mp4', GB], ['Box/Two (1932).mpeg', 4 * GB], ['Box/Two (1932).mp4', GB]])
    expect(filmsOf(e).sort()).toEqual([['One', 2], ['Two', 2]])
    expect(picked(e)).toBe('Two (1932).mp4')
    const plain = entry([['Box/One (1931).mp4', 2 * GB], ['Box/Two (1932).avi', 4 * GB]])
    expect(picked(plain)).toBe('Two (1932).avi') // the other film plays, but it is another film
  })
  it('several short films without a year stay out of movies', () => {
    const e = entry([['Reels/one.avi', 90 * MB], ['Reels/one.mp4', 60 * MB], ['Reels/two.avi', 90 * MB], ['Reels/two.mp4', 60 * MB]])
    expect(filmsOf(e)).toEqual([])
    expect(classifyTorrent(e.files).kind).toBe('video')
  })
  it('a season keeps its episodes; the first one opens in a format that plays', () => {
    const e = entry([['Show/Season 1/Show S01E01.avi', 700 * MB], ['Show/Season 1/Show S01E01.mp4', 350 * MB], ['Show/Season 1/Show S01E02.avi', 800 * MB], ['Show/Season 1/Show S01E02.mp4', 350 * MB]])
    const [s] = build([e]).shows
    expect(s.episodes.map(x => x.versions.length)).toEqual([2, 2])
    expect(picked(e)).toBe('Show S01E01.mp4')
    expect(build([e]).movies).toEqual([])
  })
  it('extras, trailers and samples never stand in for the film', () => {
    const e = entry([['Film/Film (1940).avi', 2 * GB], ['Film/Film (1940) Trailer.mp4', 60 * MB], ['Film/Extras/Film (1940).mp4', 900 * MB], ['Film/Sample/Film (1940).mp4', 40 * MB]])
    expect(picked(e)).toBe('Film (1940).avi')
    expect(build([e]).movies[0].versions).toHaveLength(1)
  })
  it('a music video beside songs is no film, in one format or in two', () => {
    const songs = ['Album/01 - Open.mp3', 'Album/02 - Close.mp3']
    const one = entry([...songs, ['Album/clip.avi', 80 * MB], ['Album/clip.mp4', 60 * MB]])
    const same = entry([...songs, ['Album/clip.avi', 80 * MB]])
    expect(build([one]).movies.length).toBe(build([same]).movies.length)
    const two = entry([...songs, ['Album/clip.avi', 80 * MB], ['Album/clip.mp4', 60 * MB], ['Album/other.avi', 80 * MB]])
    expect(build([two]).movies).toEqual([])
  })
  it('a small format is a film when its big original is one by size, also beside another film', () => {
    const e = entry([['Box/One.avi', 3 * GB], ['Box/One.mp4', 400 * MB], ['Box/Two.avi', 2 * GB], ['Box/Two.mp4', 300 * MB]])
    expect(filmsOf(e).sort()).toEqual([['One', 2], ['Two', 2]])
    const songs = entry(['Album/01 - Open.mp3', 'Album/02 - Close.mp3', ['Album/Film.avi', 600 * MB], ['Album/Film.mp4', 90 * MB], ['Album/clip.avi', 80 * MB]])
    expect(songs.files.slice(2).map(f => f.m.type)).toEqual(['movie', 'movie', 'other'])
  })
  it('formats of one film raise no doubt about it, two films without a year do', () => {
    expect(entry(ARCHIVE).files.map(f => f.m.unsure)).toEqual(ARCHIVE.map(() => undefined))
    expect(entry([['Box/One.avi', 3 * GB], ['Box/Two.avi', 2 * GB]]).files[0].m.unsure).toContain('size-only')
  })
  it('a better version in another torrent keeps its place', () => {
    const a = entry([['Heat (1995) 1080p.mkv', 8 * GB]])
    const b = entry([['Heat (1995).avi', 2 * GB], ['Heat (1995).mp4', GB]])
    const [m] = build([a, b]).movies
    expect(m.versions.map(versionLine)).toEqual(['1080p', 'MP4', 'AVI'])
  })
})

describe('encodings: the record a source supplied', () => {
  const md = { kind: 'movie', title: 'The Salt Roads', year: 1940, summary: 'S' }
  const film = files => { const e = { h: 'a'.repeat(40), n: 'x', by: PID, pa: { [PID]: { md } }, files: files.map(([p, l]) => ({ p, l })) }; derive(e); return e }
  it('names the one film, in all its formats', () => {
    const e = film(ARCHIVE)
    expect(e.files.map(f => f.m.supplied)).toEqual([true, true, true, true])
    const [m] = build([e]).movies
    expect([m.title, m.year, m.about.summary, m.versions.length]).toEqual(['The Salt Roads', 1940, 'S', 4])
  })
  it('names it also from the index alone, before the file list is read', () => {
    const files = new Array(9)
    ARCHIVE.forEach(([p, l], k) => { files[k * 2 + 1] = { p, l } })
    const e = { h: 'a'.repeat(40), n: 'x', by: PID, pa: { [PID]: { md } }, files, partial: true }
    derive(e)
    expect(files.filter(Boolean).map(f => f.m.supplied)).toEqual([true, true, true, true])
    expect(build([e]).movies[0].versions[0].parts[0].i).toBe(3)
  })
  it('names nothing when there are two films', () => {
    expect(film([...ARCHIVE, ['salt_roads/night_ferry.mp4', GB]]).files.some(f => f.m.supplied)).toBe(false)
  })
  it('counts formats only when it is told the files', () => {
    const files = ARCHIVE.map(([p, l]) => ({ p, l }))
    const ms = identifyAll(files)
    expect(applySupplied(ms, md).some(m => m.supplied)).toBe(false)
    expect(applySupplied(ms, md, files).every(m => m.supplied)).toBe(true)
    const ep = applySupplied(ms, { kind: 'episode', show: 'Harbor', season: 1, episode: 2 }, files)
    expect(ep.map(m => [m.type, m.episode])).toEqual(ms.map(() => ['episode', 2]))
  })
})
