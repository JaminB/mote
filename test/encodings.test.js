import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { bareEncoding, encodings, formatOf, encodingOrder, classifyTorrent } from '../js/infer.js'
import { identifyAll, subtitlesFor } from '../js/naming.js'
import { build, defaultRef } from '../js/catalog.js'
import { applySupplied } from '../js/source-fields.js'
import { derive } from '../js/library.js'
import * as lib from '../js/library.js'
import { upNext } from '../js/watching.js'
import { targetsOf, holdOf } from '../js/disk.js'
import { fileState } from '../js/cache.js'
import { versionLine } from '../js/labels.js'
import { memoryBackend } from '../js/detail.js'
import { MemStorage } from './storage.js'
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
  it('not two files of one format that differ in capital letters only', () => {
    expect(groups([['a/Tape.mp4', GB], ['a/tape.mp4', GB]])).toEqual([])
    expect(groups([['a/Tape.mp4', GB], ['a/tape.mp4', GB], ['a/tape.avi', GB]])).toEqual([])
    expect(groups([['a/Tape.mp4', GB], ['a/tape_512kb.mp4', GB]])).toEqual([[0, 1]])
    expect(['a/film.MPEG', 'a/film_512kb.mp4', 'a/film.ia.mp4', 'a/film'].map(formatOf)).toEqual(['.mpeg', '_512kb.mp4', '.ia.mp4', ''])
  })
  it('not a tiny clip with the film\'s own name', () => {
    expect(groups([['a/film.avi', 700 * MB], ['a/film.mp4', 20 * MB]])).toEqual([])
    expect(groups([['a/short.mpeg', 300 * MB], ['a/short.mp4', 30 * MB]])).toEqual([[0, 1]])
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
  it('trailers and samples in two formats are read as before', () => {
    const e = entry([['Film/Film (1940).avi', 2 * GB], ['Film/Film Trailer.mpeg', 60 * MB], ['Film/Film Trailer_512kb.mp4', 20 * MB], ['Film/Sample/Film (1940).avi', 40 * MB], ['Film/Sample/Film (1940).mp4', 40 * MB]])
    expect(e.files.map(f => f.m.enc)).toEqual([undefined, undefined, undefined, undefined, undefined])
    expect(e.files[1].m.extra).toBe('trailer')
    expect(picked(e)).toBe('Film (1940).avi')
  })
  it('a music video in two formats beside songs is no film', () => {
    const songs = ['Album/01 - Open.mp3', 'Album/02 - Close.mp3']
    const one = entry([...songs, ['Album/clip.avi', 80 * MB], ['Album/clip.mp4', 60 * MB]])
    expect(build([one]).movies).toEqual([])
    expect(classifyTorrent(one.files).kind).not.toBe('movie')
    const beside = entry([...songs, ['Bonus/clip.avi', 80 * MB], ['Bonus/clip.mp4', 60 * MB]]) // in a folder of its own
    expect(build([beside]).movies).toEqual([])
    const dated = entry([...songs, ['Film/Reel (1931).avi', 80 * MB], ['Film/Reel (1931).mp4', 60 * MB]]) // a year makes it a film
    expect(filmsOf(dated)).toEqual([['Reel', 2]])
    const ep = entry([...songs, ['Show/Show S01E01.avi', 80 * MB], ['Show/Show S01E01.mp4', 60 * MB]])
    expect(picked(ep)).toBe('Show S01E01.mp4')
    const two = entry([...songs, ['Album/clip.avi', 80 * MB], ['Album/clip.mp4', 60 * MB], ['Album/other.avi', 80 * MB]])
    expect(build([two]).movies).toEqual([])
  })
  it('beside songs a film is still a film; only a tiny format beside a bigger one does not count', () => {
    const songs = n => Array.from({ length: n }, (_, i) => [`Album/0${i + 1} - Song.mp3`, 8 * MB])
    const kind = (n, ...vids) => { const e = entry([...songs(n), ...vids]); expect(e.files[n].m.enc).toBeDefined(); return classifyTorrent(e.files).kind }
    expect(kind(2, ['Album/Live.avi', 700 * MB], ['Album/Live.mp4', 400 * MB])).toBe('movie')
    expect(kind(2, ['Film (1940).avi', 2 * GB], ['Film (1940).mp4', 900 * MB])).toBe('movie')
    expect(kind(3, ['Film cd1.avi', 700 * MB], ['Film cd1.mp4', 300 * MB], ['Film cd2.avi', 700 * MB], ['Film cd2.mp4', 300 * MB])).toBe('movie')
    expect(kind(2, ['Film (1940).avi', 700 * MB], ['Film (1940).mp4', 40 * MB])).toBe('album') // a sample, as main read it
    expect(kind(1, ['Film (1940).avi', 700 * MB], ['Film (1940).mp4', 40 * MB])).toBe('movie')
    expect(kind(3, ['Film cd1.avi', 700 * MB], ['Film cd1.mp4', 40 * MB], ['Film cd2.avi', 700 * MB])).toBe('movie') // a part is never a sample
  })
  it('two formats the user made a film by hand both count, however small', () => {
    const film = { type: 'movie', title: 'Film' }
    const e = { h: 'a'.repeat(40), n: 'x', ov: { 2: film, 3: film }, files: [['01 - Open.mp3', 8 * MB], ['02 - Close.mp3', 8 * MB], ['Film.avi', 700 * MB], ['Film.mp4', 40 * MB]].map(([p, l]) => ({ p, l })) }
    derive(e)
    expect(e.cls.kind).toBe('movie')
    delete e.ov; derive(e)
    expect(e.cls.kind).toBe('album')
  })
  it('a version of mixed formats is named after the format of its first part', () => {
    const e = entry([['Glass Hours cd2.mkv', 700 * MB], ['Glass Hours cd1.mp4', 300 * MB], ['Glass Hours cd1.avi', 700 * MB]])
    expect(build([e]).movies[0].versions.map(v => v.label)).toEqual(['MP4', 'AVI'])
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
  it('names an episode in all its formats', () => {
    const ep = applySupplied(identifyAll(ARCHIVE.map(([p, l]) => ({ p, l }))), { kind: 'episode', show: 'Harbor', season: 1, episode: 2 })
    expect(ep.map(m => [m.type, m.episode])).toEqual(ARCHIVE.map(() => ['episode', 2]))
  })
  it('names no bonus clip of an album', () => {
    const e = film([['Album/01 - Open.mp3', 8 * MB], ['Album/02 - Close.mp3', 8 * MB], ['Album/clip.avi', 80 * MB], ['Album/clip.mp4', 60 * MB]])
    expect(e.files.some(f => f.m.supplied)).toBe(false)
    expect(build([e]).movies).toEqual([])
  })
})

describe('encodings: films in parts', () => {
  const vs = e => build([e]).movies.map(m => [m.title, m.versions.map(v => v.parts.map(p => e.files[p.i].p.split('/').pop()))])
  const PARTS = [['Glass Hours cd1.avi', 700 * MB], ['Glass Hours cd1.mp4', 350 * MB], ['Glass Hours cd2.avi', 690 * MB], ['Glass Hours cd2.mp4', 340 * MB]]
  it('each format is a version of its own, the one that plays first', () => {
    const whole = [['Glass Hours cd1.mp4', 'Glass Hours cd2.mp4'], ['Glass Hours cd1.avi', 'Glass Hours cd2.avi']]
    expect(vs(entry(PARTS))).toEqual([['Glass Hours', whole]])
    const dated = entry(PARTS.map(([p, l]) => [p.replace('Hours', 'Hours (1931)'), l]))
    expect(vs(dated)[0][1].map(v => v.length)).toEqual([2, 2])
    expect(build([dated]).movies[0].versions.map(versionLine)).toEqual(['2 parts · MP4', '2 parts · AVI'].map(x => expect.stringContaining(x.slice(-3))))
  })
  it('every version holds every part: a format that lacks one borrows it', () => {
    const of = files => vs(entry(files)).map(([, v]) => v.map(ps => ps.map(p => p.replace('Glass Hours ', ''))))
    expect(of(PARTS.slice(0, 3))).toEqual([[['cd1.mp4', 'cd2.avi'], ['cd1.avi', 'cd2.avi']]])
    expect(of([PARTS[0], PARTS[1], ['Glass Hours cd2.mkv', 700 * MB]])).toEqual([[['cd1.mp4', 'cd2.mkv'], ['cd1.avi', 'cd2.mkv']]])
    expect(of([...PARTS, ['Glass Hours cd3.mkv', 700 * MB]])).toEqual([[['cd1.mp4', 'cd2.mp4', 'cd3.mkv'], ['cd1.avi', 'cd2.avi', 'cd3.mkv']]])
  })
  it('play starts with part 1 and goes on to a borrowed part, and keep takes it too', () => {
    const e = entry([PARTS[0], PARTS[1], ['Glass Hours cd2.mkv', 700 * MB]])
    const cat = build([e])
    const [m] = cat.movies
    expect(m.versions[0].parts.map(p => p.i)).toEqual([1, 2])
    expect(m.versions.map(v => v.label)).toEqual(['MP4', 'AVI'])
    expect(targetsOf(m, 'movie', { held: () => 0 }).map(r => r.i).sort()).toEqual([1, 2])
    for (const i of [0, 1]) expect(upNext(cat, { h: e.h, i })?.ref.i).toBe(2)
  })
  it('a part twice in one format is not told apart: one stack, as before', () => {
    const e = { h: 'a'.repeat(40), n: 'x', ov: Object.fromEntries([0, 1, 2, 3, 4].map(i => [i, { type: 'movie', title: 'One Name' }])), files: [...PARTS, ['Other cd1.avi', 700 * MB]].map(([p, l]) => ({ p, l })) }
    derive(e)
    expect(build([e]).movies[0].versions.map(v => v.parts.length)).toEqual([5])
  })
  it('parts in different formats, one file each, still are one version', () => {
    expect(vs(entry([PARTS[0], [PARTS[3][0], 700 * MB]]))[0][1]).toEqual([['Glass Hours cd1.avi', 'Glass Hours cd2.mp4']])
  })
  it('"part 1" and "part 1_512kb" are one part of one film, not two films', () => {
    const e = entry([['gh/Glass Hours part 1.mpeg', 700 * MB], ['gh/Glass Hours part 1_512kb.mp4', 200 * MB], ['gh/Glass Hours part 2.mpeg', 690 * MB], ['gh/Glass Hours part 2_512kb.mp4', 190 * MB]])
    expect(vs(e)).toEqual([['Glass Hours', [['Glass Hours part 1_512kb.mp4', 'Glass Hours part 2_512kb.mp4'], ['Glass Hours part 1.mpeg', 'Glass Hours part 2.mpeg']]]])
    expect(picked(e)).toBe('Glass Hours part 1_512kb.mp4')
  })
  it('a film renamed by hand keeps its formats apart', () => {
    const e = { h: 'a'.repeat(40), n: 'x', ov: Object.fromEntries([0, 1, 2, 3].map(i => [i, { type: 'movie', title: 'Other Name' }])), files: PARTS.map(([p, l]) => ({ p, l })) }
    derive(e)
    expect(vs(e)).toEqual([['Other Name', [['Glass Hours cd1.mp4', 'Glass Hours cd2.mp4'], ['Glass Hours cd1.avi', 'Glass Hours cd2.avi']]]])
  })
})

describe('encodings: play opens a file of the same episode or film', () => {
  it('numbered episodes: the small format is that episode too', () => {
    const e = entry([['nh/Night Harbor - 01.mpeg', 700 * MB], ['nh/Night Harbor - 01_512kb.mp4', 200 * MB], ['nh/Night Harbor - 02.mpeg', 690 * MB], ['nh/Night Harbor - 02_512kb.mp4', 190 * MB]])
    expect(e.files.map(f => [f.m.type, f.m.episode])).toEqual([['episode', 1], ['episode', 1], ['episode', 2], ['episode', 2]])
    expect(picked(e)).toBe('Night Harbor - 01_512kb.mp4')
    expect(build([e]).shows[0].episodes.map(x => x.versions.length)).toEqual([2, 2])
  })
  it('a format left halfway goes first, the latest of several', () => {
    const at = pos => picked({ ...entry(ARCHIVE), pos })
    expect(at({ 2: [600, 5000, 50] })).toBe('salt_roads.ogv')
    expect(at({ 2: [600, 5000, 50], 0: [60, 5000, 90] })).toBe('salt_roads.mpeg')
    expect(at({})).toBe('salt_roads.mp4')
  })
  it('only a real place counts, and none from before the film was finished', () => {
    const at = (pos, w) => picked({ ...entry(ARCHIVE), pos, w })
    expect(at({ 2: [2, 5000, 50] })).toBe('salt_roads.mp4') // opened for two seconds
    expect(at({ 2: [4900, 5000, 50] })).toBe('salt_roads.mp4') // the end credits
    expect(at({ 2: [600, 5000, 50] }, { 1: 90 })).toBe('salt_roads.mp4') // finished later, in another format
    expect(at({ 2: [600, 5000, 95] }, { 1: 90 })).toBe('salt_roads.ogv') // begun again since
  })
  it('never a format the user made something else', () => {
    const e = { h: 'a'.repeat(40), n: 'x', ov: { 1: { type: 'extra' } }, files: ARCHIVE.map(([p, l]) => ({ p, l })) }
    derive(e)
    expect(e.files.map(f => f.m.type)).toEqual(['movie', 'extra', 'movie', 'movie'])
    expect(picked(e)).toBe('salt_roads_512kb.mp4')
  })
})

describe('encodings: subtitles and keep', () => {
  it('a subtitle belongs to every format of its film', () => {
    const e = entry([['f/Film (1940).avi', GB], ['f/Film (1940).mp4', GB / 2], ['f/Film (1940).en.srt', 9], ['f/German.srt', 9]])
    const subs = i => subtitlesFor(e.files, i).map(s => s.i).sort()
    expect([subs(0), subs(1)]).toEqual([[2, 3], [2, 3]]) // a lone film takes every subtitle beside it
    const two = entry([['f/One (1931).avi', GB], ['f/One (1931).mp4', GB], ['f/One (1931).srt', 9], ['f/Two (1932).mp4', GB], ['f/Two (1932).srt', 9]])
    expect([0, 1, 3].map(i => subtitlesFor(two.files, i).map(s => s.i))).toEqual([[2], [2], [4]])
    expect(build([two]).movies.map(m => m.versions[0].subs.length)).toEqual([1, 1])
  })
  it('a season kept in one format is kept; otherwise the format that plays counts', () => {
    const e = entry([['S/Show S01E01.avi', 700 * MB], ['S/Show S01E01.mp4', 350 * MB], ['S/Show S01E02.avi', 800 * MB], ['S/Show S01E02.mp4', 350 * MB]])
    const [show] = build([e]).shows
    const of = states => targetsOf(show, 'show', { held: (h, i) => holdOf(states[i] ? fileState(states[i]) : null) }).map(r => r.i)
    expect(of({})).toEqual([1, 3])
    expect(of({ 0: { mode: 'keep' }, 2: { mode: 'keep' } })).toEqual([0, 2])
    expect(of({ 0: { mode: 'keep' }, 1: { complete: true } })).toEqual([0, 3]) // kept goes before what playing left in the cache
    expect(of({ 0: { mode: 'warm' } })).toEqual([0, 3])
    const [film] = build([entry([['a/Heat (1995).mkv', GB]]), entry([['b/Heat (1995).avi', 9 * GB]])]).movies
    const [both] = build([entry([['a/Heat (1995).avi', 2 * GB], ['a/Heat (1995).mp4', GB]]), entry([['b/Heat (1995).mkv', 9 * GB]], { h: 'd'.repeat(40) })]).movies
    expect(targetsOf(both, 'movie', { held: h => h === 'd'.repeat(40) ? 0 : 2 })[0].h).toBe('d'.repeat(40))
    const mine = { versions: [both.versions[1], both.versions[2], both.versions[0]] }
    expect(targetsOf(mine, 'movie', { held: h => h === 'd'.repeat(40) ? 2 : 0 })[0]).toMatchObject(both.versions[1].parts[0])
    expect(targetsOf(film, 'movie', { held: h => h === film.versions[1].parts[0].h ? 2 : 0 })[0].h).toBe(film.versions[0].parts[0].h) // two torrents are two versions, as before
  })
})

describe('encodings: edits', () => {
  beforeEach(async () => {
    vi.useFakeTimers() // no save of one test runs into the next
    vi.stubGlobal('localStorage', new MemStorage())
    lib.configure({ backend: { ...memoryBackend(), durable: true } })
    await lib.load()
  })
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })
  const X = { type: 'movie', title: 'By Hand', year: 1941 }
  const made = (ov, files = ARCHIVE) => { const e = { h: 'a'.repeat(40), n: 'x', ov, files: files.map(([p, l]) => ({ p, l })) }; derive(e); return e }
  it('an edit made on one format before they were one film leaves everything as it was', () => {
    const e = made({ 0: X })
    expect(filmsOf(e).sort()).toEqual([['By Hand', 1], ['Salt Roads', 1]]) // the 575 MB one, a film by its size
    expect(e.files.every(f => f.m.enc == null)).toBe(true)
    expect(picked(e)).toBe('salt_roads.mpeg')
    const [show] = build([made({ 0: X }, [['S/Show S01E01.avi', 2 * GB], ['S/Show S01E01.mp4', GB]])]).shows
    expect(show.episodes.length).toBe(1) // the other file still is that episode
  })
  it('the same edit on all of them keeps them one film; a source or a work chosen for one does not count', () => {
    const e = made({ 0: { ...X, use: 'own', pick: 'movie:tt0012345' }, 1: { year: 1941, title: 'By Hand', type: 'movie' }, 2: X, 3: X })
    expect(filmsOf(e)).toEqual([['By Hand', 4]])
    expect(e.files.map(f => f.m.use)).toEqual(['own', undefined, undefined, undefined])
    expect(filmsOf(made({ 2: { use: 'looked' } }))).toEqual([['Salt Roads', 4]])
  })
  it('reads edits by the real index when only the media files are loaded', () => {
    const files = new Array(9)
    ARCHIVE.forEach(([p, l], k) => { files[k * 2 + 1] = { p, l } })
    const all = { h: 'a'.repeat(40), n: 'x', ov: { 1: X, 3: X, 5: X, 7: X }, partial: true, files }
    derive(all)
    expect(files.filter(Boolean).every(f => f.m.enc != null)).toBe(true)
    const e = { h: 'a'.repeat(40), n: 'x', ov: { 3: X }, partial: true, files }
    derive(e)
    expect(files.filter(Boolean).map(f => f.m.enc)).toEqual(ARCHIVE.map(() => undefined))
    expect(files[3].m.title).toBe('By Hand')
  })
  it('different edits keep the formats apart, as they were', () => {
    const e = made({ 0: X, 1: { type: 'movie', title: 'Another', year: 1950 } })
    expect(filmsOf(e).sort()).toEqual([['Another', 1], ['By Hand', 1]])
    expect(e.files.every(f => f.m.enc == null)).toBe(true)
  })
  it('naming, renaming and taking the name back go for all formats', () => {
    const h = 'b'.repeat(40)
    lib.upsert(h, { name: 'x', files: ARCHIVE.map(([p, l]) => ({ p, l })) })
    const e = lib.get(h)
    lib.setSource([{ h, i: 0 }], 'own')
    lib.setOverride(h, 1, { type: 'movie', title: 'Renamed', year: 1942 })
    expect(filmsOf(e)).toEqual([['Renamed', 4]])
    expect(e.ov[0].use).toBe('own')
    lib.setOverride(h, 1, { type: 'extra' }) // one of them is something else: the others keep the name
    expect(filmsOf(e)).toEqual([['Renamed', 3]])
    lib.setOverride(h, 0, null)
    expect(filmsOf(e)).toEqual([['Salt Roads', 3]])
    expect(e.ov).toEqual({ 0: { use: 'own' }, 1: { type: 'extra' } })
  })
  it('a format taken back from being an extra joins the film again, under its name', () => {
    const h = 'd'.repeat(40)
    lib.upsert(h, { name: 'x', files: ARCHIVE.map(([p, l]) => ({ p, l })) })
    const e = lib.get(h)
    lib.setOverride(h, 0, X)
    lib.setOverride(h, 1, { type: 'extra' })
    lib.setOverride(h, 1, null)
    expect(filmsOf(e)).toEqual([['By Hand', 4]])
    lib.setOverride(h, 1, { type: 'extra' })
    lib.setOverrides([0, 1, 2, 3].map(i => ({ h, i })).reverse(), null) // all of them: nothing is left to take over
    expect(filmsOf(e)).toEqual([['Salt Roads', 4]])
    expect(e.ov).toEqual({})
  })
  it('a format taken back takes no name its others do not share', () => {
    const h = 'e'.repeat(40)
    lib.upsert(h, { name: 'x', files: ARCHIVE.map(([p, l]) => ({ p, l })) })
    const e = lib.get(h)
    e.ov = { 0: X, 1: { type: 'extra' }, 2: { type: 'movie', title: 'Another' } }
    derive(e)
    lib.setOverride(h, 1, null)
    expect(e.ov[1]).toBeUndefined()
  })
  it('a show renamed for all its files keeps the season and number given by way of one format', () => {
    const h = 'c'.repeat(40)
    lib.upsert(h, { name: 'x', files: ARCHIVE.map(([p, l]) => ({ p, l })) })
    const e = lib.get(h)
    lib.setOverride(h, 1, { type: 'episode', show: 'Harbor', season: 2, episode: 3 })
    lib.setShow([0, 1, 2, 3].map(i => ({ h, i })), 'Harbour')
    expect(build([e]).shows.map(s => [s.title, s.episodes.length, s.episodes[0].season, s.episodes[0].versions.length])).toEqual([['Harbour', 1, 2, 4]])
  })
})
