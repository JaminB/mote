import { describe, it, expect } from 'vitest'
import { parseBookName, markBooks, chapterOrder, chapterTitle, realChapters, fillLengths, timeline, placeAt, bookTime, chapterTail, lengthOff, bookMarks, markAt, markLeft, nextInSeries, bookProgress, bookShelves, UNKNOWN_AUTHOR, STORIES, pieceName, musicGenre, sameAuthorBooks, oddName, needLook, UNSURE, bookId } from '../js/books.js'
import { identifyAll, resolve } from '../js/naming.js'

// files: paths, or [path, { l, x, ov }]
function mark (files, name = '', md = null) {
  const fs = files.map(f => Array.isArray(f) ? { p: f[0], l: 1e6, ...f[1] } : { p: f, l: 1e6 })
  const ms = identifyAll(fs, name)
  fs.forEach((f, i) => { f.m = resolve(ms[i], f.x, f.ov) })
  markBooks(fs, { name, md })
  return fs
}
const types = fs => fs.map(f => f.m.type)
const of = f => ({ book: f.m.book, author: f.m.author, series: f.m.series, seriesIndex: f.m.seriesIndex })

describe('books: what a name says', () => {
  it('a book\'s id (and so its stored lookup) does not change with the case of its title', () => {
    expect(bookId('Mara Vell', 'The Road Of Lamps')).toBe(bookId('mara vell', 'The Road of Lamps'))
  })
  it.each([
    ['Frank Herbert - Dune (Dune Chronicles #1) [Unabridged]', { author: 'Frank Herbert', title: 'Dune', series: 'Dune Chronicles', seriesIndex: 1 }],
    ['Jane Austen - Emma (1815) [MP3 64kbps]', { author: 'Jane Austen', title: 'Emma', year: 1815 }],
    ['Ann Leckie - Imperial Radch 02 - Ancillary Sword', { author: 'Ann Leckie', title: 'Ancillary Sword', series: 'Imperial Radch', seriesIndex: 2 }],
    ['The_Expanse_Book_2', { title: 'The Expanse Book 2', series: 'The Expanse', seriesIndex: 2 }],
    ['alice_in_wonderland_librivox', { title: 'Alice in Wonderland' }],
    ['game_of_life_0911_librivox', { title: 'Game of Life' }],
    ['1601_0903_librivox', { title: '1601' }],
    ['The.Time.Machine', { title: 'The Time Machine' }],
    ['Emma by Jane Austen (read by Moira Fogarty)', { author: 'Jane Austen', title: 'Emma', narrator: 'Moira Fogarty' }],
    ['Stand by Me', { title: 'Stand by Me' }],
    ['02 - Fool Moon', { lead: 2, title: 'Fool Moon' }],
    ['Book 1 - Storm Front', { lead: 1, title: 'Storm Front' }],
    ['Book 3: Grave Peril', { lead: 3, title: 'Grave Peril' }],
    ['1911 - The Garden (Reader) 128k 10.20.30 {600mb}', { year: 1911, title: 'The Garden', narrator: 'Reader', kbps: 128, dur: 37230 }],
    ['1902a - Lake (NA) 64k 09.08.07', { year: 1902, title: 'Lake', kbps: 64, dur: 32887 }],
    ['1984', { title: '1984' }],
    ['Talk 12.05.21', { title: 'Talk 12.05.21' }], // a date: no bit rate beside it
    ['', {}]
  ])('%s', (name, want) => expect(parseBookName(name)).toEqual(want))
  it('is quick on a long hostile name', () => {
    const t = performance.now()
    for (const s of ['(', ' - ', ' by A', 'a ', 'book ', '[1']) parseBookName(s.repeat(5000))
    expect(performance.now() - t).toBeLessThan(500)
  })
})

describe('books: what counts as an audiobook', () => {
  const yes = (files, name, md) => expect(new Set(types(mark(files, name, md)))).toEqual(new Set(['chapter']))
  const no = (files, name, md) => expect(new Set(types(mark(files, name, md)))).toEqual(new Set(['track']))
  it('an m4b, a name that says so, a genre tag and LibriVox file names', () => {
    yes(['Dune.m4b'], 'Dune')
    yes(['01.mp3', '02.mp3'], 'Frank Herbert - Dune (Unabridged)')
    yes(['Audiobooks/Emma/01.mp3'])
    yes([['a/01.mp3', { x: { album: 'Dune Audiobook' } }]])
    yes([['a/01.mp3', { x: { genre: 'Audiobook' } }]])
    yes(['01', '02', '03'].map(n => `pride_${n}_austen_64kb.mp3`), 'pride')
  })
  it('a folder of numbered chapters, and long files nobody tagged as music', () => {
    yes([1, 2, 3, 4].map(n => `Some Book/Chapter ${n}.mp3`))
    yes([1, 2, 3].map(n => [`Some Book/Part ${n}.mp3`, { x: { dur: 2000 } }]))
    yes([1, 2, 3].map(n => [`${n}.mp3`, { x: { dur: 1800 } }]), 'Talks')
  })
  it('leaves music alone', () => {
    no([1, 2, 3, 4, 5].map(n => [`Band/Album/0${n} Song ${n}.mp3`, { x: { dur: 240 } }]))
    no(['Chapter 1.mp3', 'Chapter 2.mp3'], 'Two chapters')
    no(['a/Chapter 1.mp3', 'b/Chapter 2.mp3', 'c/Chapter 3.mp3'], 'scattered')
    no([1, 2, 3].map(n => [`Suite/Part ${n}.mp3`, { x: { dur: 200 } }])) // pieces of a song
    no([1, 2, 3].map(n => `Suite/Part ${n}.mp3`)) // nothing says how long they are
    no([1, 2, 3].map(n => [`Mixes/${n}.mp3`, { x: { dur: 3600, genre: 'House' } }]))
    no(['a', 'b', 'c'].map(n => `concert/01_song_${n}_64kb.mp3`)) // the Archive's smaller copies of a concert
    no(['Band - Bookends/01.mp3', 'Band - Bookends/02.mp3', 'Band - Bookends/03.mp3'])
  })
  it('a folder that states hours of running time', () => {
    yes(['x - Gates (D) 64k 09.10.00 {260mb}/Gates 00.mp3', 'x - Gates (D) 64k 09.10.00 {260mb}/Gates 01.mp3'])
    no(['Band - Live 320k 01.10.00/a.mp3', 'Band - Live 320k 01.10.00/b.mp3'])
  })
  it('a folder nothing is known of goes with the books beside it, unless music is there too', () => {
    const dir = (d, x) => [1, 2, 3].map(n => [`Author/${d}/${d} 0${n}.mp3`, x && { x }])
    const said = { genre: 'Audio Book' }
    const kinds = fs => ['One', 'Two', 'Three'].map(d => fs.find(f => f.p.includes(d))?.m.type)
    expect(kinds(mark([...dir('One', said), ...dir('Two', said), ...dir('Three')]))).toEqual(['chapter', 'chapter', 'chapter'])
    expect(kinds(mark([...dir('One', said), ...dir('Two', { genre: 'Jazz' }), ...dir('Three')]))).toEqual(['chapter', 'track', 'track'])
    const music = dir('Four').map(([p]) => [p, { ov: { type: 'track' } }])
    expect(kinds(mark([...dir('One', said), ...dir('Two', said), ...music, ...dir('Three')]))[2]).toBe('track') // the user said so
    expect(kinds(mark([...dir('One', said), ...dir('Two')]))).toEqual(['chapter', 'track', undefined]) // one is not a pattern
    expect(kinds(mark([...dir('One', said), ...dir('Two', said), ...dir('Four', { genre: 'Jazz' }), ...dir('Three')]))[2]).toBe('track')
  })
  it('what a source supplied decides, and the user over it', () => {
    yes(['a/01.mp3'], 'a', { kind: 'audiobook', title: 'Emma' })
    no([1, 2, 3].map(n => `Some Book/Chapter ${n}.mp3`), '', { kind: 'album', title: 'LP' })
    no([['Dune.m4b', { ov: { type: 'track' } }]], 'Dune')
    const [f] = mark([['Band/LP/01 x.mp3', { ov: { type: 'chapter', title: 'Emma', author: 'Jane Austen', series: 'S', seriesIndex: 2, narrator: 'N', year: 1815 } }]], '', { kind: 'album', title: 'LP' })
    expect(f.m).toMatchObject({ type: 'chapter', book: 'Emma', author: 'Jane Austen', series: 'S', seriesIndex: 2, narrator: 'N', year: 1815, override: true })
  })
  it('touches only audio, and nothing without any', () => {
    expect(types(mark(['Dune (2021).mkv', 'Dune.m4b'], 'Dune Audiobook'))).toEqual(['movie', 'chapter'])
    expect(() => markBooks([null, { p: 'x.txt', m: { kind: 'text' } }])).not.toThrow()
  })
})

describe('books: whose book it is', () => {
  it('reads author, title and series from the folders', () => {
    expect(of(mark(['Jane Austen/Emma/Chapter 1.m4b'])[0])).toMatchObject({ book: 'Emma', author: 'Jane Austen', series: undefined })
    expect(of(mark(['Jim Butcher/Dresden Files/02 - Fool Moon/01.m4b'])[0])).toEqual({ book: 'Fool Moon', author: 'Jim Butcher', series: 'Dresden Files', seriesIndex: 2 })
    expect(of(mark(['Jim Butcher - Dresden Files/Book 2 - Fool Moon/01.m4b'])[0])).toEqual({ book: 'Fool Moon', author: 'Jim Butcher', series: 'Dresden Files', seriesIndex: 2 })
    expect(of(mark(['Jim Butcher/Dresden Files/Fool Moon/01.m4b'])[0])).toMatchObject({ book: 'Fool Moon', author: 'Jim Butcher', series: 'Dresden Files' })
    expect(of(mark(['Audiobooks/Emma/01.mp3'])[0])).toMatchObject({ book: 'Emma', author: undefined }) // a shelf is nobody
    expect(of(mark(['Emma.m4b'], 'Jane Austen - Emma')[0])).toMatchObject({ book: 'Emma', author: 'Jane Austen' })
    expect(of(mark(['01.mp3', '02.mp3'], 'Jane Austen - Emma (Unabridged)')[0])).toMatchObject({ book: 'Emma', author: 'Jane Austen' })
  })
  it('file names < supplied < tags < the user', () => {
    const md = { kind: 'audiobook', title: 'Supplied', author: 'Supplied Author', narrator: 'N', series: 'S', seriesIndex: 3, year: 1900 }
    const names = ['A B - Named/01.mp3', 'A B - Named/02.mp3']
    expect(mark(names, '', md)[0].m).toMatchObject({ book: 'Supplied', author: 'Supplied Author', narrator: 'N', series: 'S', seriesIndex: 3, year: 1900 })
    const tagged = names.map(p => [p, { x: { album: 'Tagged (Unabridged)', albumArtist: 'Tagged Author', artist: 'Reader' } }])
    expect(mark(tagged, '', md).map(f => [f.m.book, f.m.author])).toEqual([['Tagged', 'Tagged Author'], ['Tagged', 'Tagged Author']])
    tagged[0][1].ov = { type: 'chapter', title: 'Mine' }
    expect(mark(tagged, '', md).map(f => [f.m.book, f.m.author])).toEqual([['Mine', 'Tagged Author'], ['Mine', 'Tagged Author']])
  })
  it('a source that names only the album names the book', () => {
    expect(mark(['a/01.mp3'], '', { kind: 'audiobook', album: 'Emma' })[0].m.book).toBe('Emma')
  })
  it('a field the user emptied stays empty', () => {
    const p = 'Jane Austen - Saga 02 - Emma (read by Ann Reader) (1815)/01.mp3'
    expect(mark([[p, { ov: { type: 'chapter' } }]])[0].m).toMatchObject({ author: 'Jane Austen', series: 'Saga', seriesIndex: 2, narrator: 'Ann Reader', year: 1815 })
    const { m } = mark([[p, { ov: { type: 'chapter', author: '', series: '', seriesIndex: '', narrator: '', year: '' } }]])[0]
    expect([m.book, m.author, m.series, m.seriesIndex, m.narrator, m.year]).toEqual(['Emma', undefined, undefined, undefined, undefined, undefined])
  })
  it('one artist on every chapter is the author; several are readers, and LibriVox is nobody', () => {
    const tag = artists => artists.map((artist, i) => [`Emma Audiobook/0${i + 1}.mp3`, { x: { artist, album: 'Emma' } }])
    expect(mark(tag(['Jane Austen', 'Jane Austen']))[0].m.author).toBe('Jane Austen')
    expect(mark(tag(['Ann', 'Bob']))[0].m.author).toBe(undefined)
    expect(mark(tag(['LibriVox', 'LibriVox']))[0].m.author).toBe(undefined)
  })
  it('tags read one file at a time never split a book', () => {
    const fs = mark([['Emma Audiobook/01.mp3', { x: { album: 'Emma' } }], 'Emma Audiobook/02.mp3'])
    expect(fs.map(f => [f.m.book, f.m.unit])).toEqual([['Emma', fs[1].m.unit], ['Emma', fs[1].m.unit]])
  })
})

describe('books: which files belong together', () => {
  const units = fs => new Set(fs.map(f => f.m.unit)).size
  const names = fs => [...new Set(fs.map(f => f.m.book))]
  it('each folder is a book; discs are not', () => {
    expect(names(mark(['Saga Audiobooks/01 - One/a.mp3', 'Saga Audiobooks/02 - Two/a.mp3']))).toEqual(['One', 'Two'])
    expect(units(mark(['Emma (Unabridged)/CD 1/01.mp3', 'Emma (Unabridged)/CD 2/01.mp3']))).toBe(1)
  })
  it('a folder of whole books is one book per file, by tags or by size', () => {
    const big = { l: 200e6 }
    const fs = mark([['Jim Butcher/01 - Storm Front.m4b', big], ['Jim Butcher/02 - Fool Moon.m4b', big]])
    expect(names(fs)).toEqual(['Storm Front', 'Fool Moon'])
    expect(of(fs[0])).toMatchObject({ author: 'Jim Butcher', series: undefined })
    expect(of(mark([['A B/Saga/01 - One.m4b', big], ['A B/Saga/02 - Two.m4b', big]])[1])).toEqual({ book: 'Two', author: 'A B', series: 'Saga', seriesIndex: 2 })
    expect(names(mark([['x/1.m4b', { x: { album: 'One' } }], ['x/2.m4b', { x: { album: 'Two' } }]]))).toEqual(['One', 'Two'])
    expect(names(mark([['Emma/Emma part 1.m4b', big], ['Emma/Emma part 2.m4b', big]]))).toEqual(['Emma'])
    expect(names(mark([['Emma/Opening.m4b', { l: 5e6 }], ['Emma/Closing.m4b', { l: 5e6 }]]))).toEqual(['Emma'])
  })
  it('loose short stories are one book of stories by their author, whatever anthology they were cut from', () => {
    const x = album => ({ x: { album, albumArtist: 'A Writer', genre: 'Audio Book' } })
    const fs = mark([
      ['A Writer/1870 - The Bell (Ann) 40k 00.40.00 {12mb}.mp3', x('Big Anthology')],
      ['A Writer/1910 - Red Fox (Bob) 64k 00.30.00 {14mb}.mp3', x('Magazine 5')],
      'A Writer/1910 - Red Fox (Cid) 64k 00.40.00 {19mb}.mp3'
    ])
    expect(fs.map(f => [f.m.book, f.m.author])).toEqual([[STORIES, 'A Writer'], [STORIES, 'A Writer'], [STORIES, 'A Writer']])
    expect(units(fs)).toBe(1)
    // untagged, beside the author's novels: the folder is their author
    const novel = t => [1, 2, 3].map(n => `Ann Other/${t}/${t} 0${n}.m4b`)
    const all = mark([...novel('Long One'), ...novel('Long Two'), 'Ann Other/2001 - Tale (Reader) 64k 00.20.00.mp3', 'Ann Other/2002 - Fable (Reader) 64k 00.30.00.mp3'])
    expect(names(all)).toEqual(['Long One', 'Long Two', STORIES])
    expect(all.at(-1).m.author).toBe('Ann Other')
    expect(chapterTitle(all.at(-1), 2, 2)).toBe('Fable')
    const sized = mark([1, 2].map(n => [`Dune (Unabridged)/Dune part ${n} 64k 01.00.00 {2${n}mb}.mp3`, { x: { album: 'Dune' } }]))
    expect(units(sized)).toBe(1) // their sizes differ, their name does not
    const parts = mark([1, 2, 3].map(n => `Dune (Unabridged)/Dune ${n} 64k 01.00.0${n}.mp3`)) // parts of one book
    expect(units(parts)).toBe(1)
  })
  it('a year in front of an album tag is not its author', () => {
    const [f] = mark([['A B/2004 - Title/2004 - Title.m4b', { x: { album: '2004 - Title', artist: 'A B' } }]])
    expect(f.m).toMatchObject({ book: 'Title', author: 'A B', year: 2004 })
  })
  it('the same chapters in several formats are versions of one book (Internet Archive items)', () => {
    const fs = mark(['01', '02', '03'].flatMap(n => [`emma_lv/emma_${n}_austen_64kb.mp3`, `emma_lv/emma_${n}_austen.mp3`, `emma_lv/emma_${n}_austen.ogg`]))
    expect(units(fs)).toBe(3)
    expect(names(fs)).toHaveLength(1)
    const m4b = mark(['x/ch_01.mp3', 'x/ch_02.mp3', 'x/ch_03.mp3', 'x/Whole.m4b'])
    expect(units(m4b)).toBe(2)
    expect(names(m4b)).toHaveLength(1)
    expect(units(mark(['Emma (Unabridged)/1.mp3', 'Emma (Unabridged)/2.ogg']))).toBe(1) // not a second copy of anything
  })

  it('splits m4b files from the rest in a long folder of alternating formats, each file once', () => {
    const paths = Array.from({ length: 4000 }, (_, i) => `Big Book/Part ${i + 1}.${i % 2 ? 'm4b' : 'mp3'}`)
    const fs = mark(paths)
    expect(units(fs)).toBe(2)
    const byUnit = new Map()
    for (const f of fs) byUnit.set(f.m.unit, [...(byUnit.get(f.m.unit) || []), f.p])
    const lists = [...byUnit.values()]
    expect(lists.map(l => l.length).sort()).toEqual([2000, 2000])
    expect(lists.find(l => l[0].endsWith('.m4b')).every(p => p.endsWith('.m4b'))).toBe(true)
    expect(lists.find(l => l[0].endsWith('.mp3')).every(p => p.endsWith('.mp3'))).toBe(true)
  })

  it.each([
    ['D01', 'D02'], ['Disc 1 of 2', 'Disc 2 of 2'], ['Disk One', 'Disk Two'], ['CD1 - Dawn', 'CD2 - Dusk'],
    ['Emma - Disc 1', 'Emma - Disc 2'], ['Emma - D01', 'Emma - D02'], ['CD 1', 'CD 2'], ['01', '02'], ['disc1', 'disc2']
  ])('discs called %s, %s are one book', (a, b) => {
    const fs = mark([a, b].flatMap(d => [1, 2].map(n => [`Jane Austen - Emma (Unabridged)/${d}/0${n}.mp3`, { x: d === a ? { album: 'Emma' } : undefined }])))
    expect(units(fs)).toBe(1)
    expect(names(fs)).toEqual(['Emma'])
  })
  it('numbered books stay books; bare numbers beside loose audio are not discs', () => {
    expect(names(mark(['Saga Audiobooks/Book 1/a.mp3', 'Saga Audiobooks/Book 2/a.mp3']))).toHaveLength(2)
    expect(units(mark(['Talks Audiobook/intro.mp3', 'Talks Audiobook/01/a.mp3', 'Talks Audiobook/02/a.mp3']))).toBe(3)
  })
  it('numbered folders that each hold a whole book are books, not discs', () => {
    const book = (d, l, name = 'Part') => [1, 2, 3].map(n => [`Some Saga Audiobooks/${d}/${name} 0${n}.mp3`, { l }])
    const fs = mark([...book('1', 100e6), ...book('2', 100e6)])
    expect(units(fs)).toBe(2)
    expect(fs.map(f => [f.m.book, f.m.series, f.m.seriesIndex])[3]).toEqual(['Some Saga 2', 'Some Saga', 2])
    expect(units(mark([...book('1', 30e6), ...book('2', 30e6)]))).toBe(1) // discs of one book
    expect(units(mark([...book('1', 1e6, 'A Book 4h 00m 00s'), ...book('2', 1e6)]))).toBe(2)
  })
  it('discs spelled differently in one book play in the order of their numbers', () => {
    const fs = ['CD2', 'Disk One', 'Disc 10', 'D03', 'Emma - Disc Four'].map(d => ({ p: `Emma/${d}/01.mp3` }))
    expect(chapterOrder(fs).map(f => f.p.split('/')[1])).toEqual(['Disk One', 'CD2', 'D03', 'Emma - Disc Four', 'Disc 10'])
  })
  it('books with no letters or digits in their titles are not one book', () => {
    const fs = mark(['!!!', '---'].flatMap(d => [1, 2, 3].map(n => `Odd Audiobooks/${d}/Part 0${n}.mp3`)))
    const ids = new Set(fs.map(f => f.m.bookId))
    expect(ids.size).toBe(2)
    expect([...ids].every(Boolean)).toBe(true)
  })
  it('discs play in the order of their numbers, written out or not', () => {
    const fs = ['Disc Three', 'Disc One', 'Disc Two', 'Disc Ten'].map(d => ({ p: `Emma/${d}/01.mp3` }))
    expect(chapterOrder(fs).map(f => f.p.split('/')[1])).toEqual(['Disc One', 'Disc Two', 'Disc Three', 'Disc Ten'])
  })
  it('two torrents\' books with a title that says nothing are not one book', () => {
    const one = (hash) => { const fs = [1, 2, 3].map(n => ({ p: `01/Chapter ${n}.mp3`, l: 1e6 })); fs.forEach(f => { f.m = resolve(identifyAll([f], '')[0]) }); markBooks(fs, { hash }); return fs[0].m }
    const [a, b] = [one('a'.repeat(40)), one('b'.repeat(40))]
    expect(a.book).toBe('01')
    expect(a.bookId).not.toBe(b.bookId)
    // what is left over beside the books is no work that another torrent could hold too
    const left = (hash) => { const fs = [['One.m4b', 200e6], ['Two.m4b', 200e6], ['Note.mp3', 2e6], ['Map.mp3', 2e6]].map(([p, l]) => ({ p, l })); fs.forEach(f => { f.m = resolve(identifyAll([f], '')[0]) }); markBooks(fs, { hash }); return fs.at(-1).m }
    const [c, d] = [left('c'.repeat(40)), left('d'.repeat(40))]
    expect(c.book).toBe(STORIES)
    expect(c.bookId).not.toBe(d.bookId)
  })
  it('a series the user emptied does not come back from the books beside it', () => {
    const disks = (b, ov) => [1, 2, 3, 4, 5, 6].map(n => [`SK/Dark Tower ${b} disk 0${n}.mp3`, { l: 30e6, ov }])
    const fs = mark([...disks(2, { type: 'chapter', title: 'Dark Tower 2', series: '' }), ...disks(4), ...disks(3)])
    expect([of(fs[0]), of(fs.at(-1))]).toEqual([
      { book: 'Dark Tower 2', author: 'SK', series: undefined, seriesIndex: undefined },
      { book: 'Dark Tower 3', author: 'SK', series: 'Dark Tower', seriesIndex: 3 }
    ])
  })

  it('a folder of several books, each in numbered pieces, is one book each', () => {
    const pieces = (t, n) => Array.from({ length: n }, (_, i) => [`Ann Writer - The Saga/Ann Writer - ${t} disk ${String(i + 1).padStart(2, '0')}.mp3`, { l: 30e6 }])
    const fs = mark([...pieces('Saga 1', 6), ...pieces('Saga 2', 6), ...[1, 2, 3].map(n => [`Ann Writer - The Saga/Ann Writer - Coda - ${n} of 3.mp3`, { l: 30e6 }])])
    expect(names(fs)).toEqual(['Saga 1', 'Saga 2', 'Coda'])
    expect(fs.map(f => [f.m.author, f.m.series, f.m.seriesIndex])[6]).toEqual(['Ann Writer', 'Saga', 2])
    expect(units(fs)).toBe(3)
  })
  it('whole books in one folder are a book each, the small one too', () => {
    const fs = mark([['A B/One.m4b', { l: 200e6 }], ['A B/Two.m4b', { l: 200e6 }], ['A B/Three.m4b', { l: 200e6 }], ['A B/Novella.m4b', { l: 40e6 }]])
    expect(names(fs)).toEqual(['One', 'Two', 'Three', 'Novella'])
    expect(names(mark([['A B/One.mp3', { l: 200e6 }], ['A B/Two.mp3', { l: 200e6 }], ['A B/Notes.mp3', { l: 2e6 }], ['A B/Map.mp3', { l: 2e6 }]]))).toEqual(['One', 'Two', STORIES])
  })
  it('titled chapters stay one book, even where a title comes back', () => {
    const fs = mark(['Questions', 'Old Hands', 'Questions', 'New Hands', 'The Plan', 'Questions'].map((t, i) => [`Audiobooks/A Writer/A Novel/${String(i + 1).padStart(2, '0')} ${t}.mp3`, { l: 20e6 }]))
    expect(names(fs)).toEqual(['A Novel'])
  })
  it('two books the user named in one folder stay two; tags never split what they named', () => {
    const fs = mark([1, 2, 3, 4].map(n => [`Mixed Audiobooks/0${n}.mp3`, { ov: { type: 'chapter', title: n < 3 ? 'First' : 'Second', author: 'A B' } }]))
    expect(names(fs)).toEqual(['First', 'Second'])
  })
})

describe('books: told from music by names and sizes', () => {
  const yes = (files, name) => expect(new Set(types(mark(files, name)))).toEqual(new Set(['chapter']))
  const no = (files, name) => expect(new Set(types(mark(files, name)))).toEqual(new Set(['track']))
  it('many numbered pieces of one name, "N of M", sizes no song has, and a length in the name', () => {
    yes(Array.from({ length: 40 }, (_, i) => `A B - A Title ${String(i + 1).padStart(3, '0')} of 408.mp3`).map(p => [`x/${p}`, { l: 4e6 }]))
    yes([1, 2, 3, 4, 5].map(n => [`x/Some Saga 0${n}.mp3`, { l: 20e6 }]))
    yes([['A B - 2008 - A Title, Book 1/A Title.mp3', { l: 598e6 }]])
    yes([1, 2].map(n => [`x/A Title ${n}.mp3`, { l: 100e6 }]))
    yes([1, 2, 3].map(n => [`x/Pieces ${n}.mp3`, { l: 45e6 }]))
    yes(['x/1999 - A Story (Reader) 64k 00.40.00.mp3'])
  })
  it('a genre that names no kind of music does not make a book music', () => {
    yes(Array.from({ length: 40 }, (_, i) => [`x/A B - A Title ${String(i + 1).padStart(3, '0')} of 408.mp3`, { l: 4e6, x: { genre: 'The Saga Book Three' } }]))
  })
  it('leaves music alone', () => {
    no(Array.from({ length: 40 }, (_, i) => [`Hits/${String(i + 1).padStart(2, '0')} Artist ${i} - Song ${i}.mp3`, { l: 8e6 }]))
    no(Array.from({ length: 12 }, (_, i) => [`LP/Track ${i + 1}.mp3`, { l: 9e6 }]))
    no(Array.from({ length: 10 }, (_, i) => [`Box/CD${i + 1}/01 Movement.flac`, { l: 300e6 }]))
    no([1, 2, 3].map(n => [`Live/Set ${n}.mp3`, { l: 100e6, x: { genre: 'Progressive Rock' } }]))
    no(Array.from({ length: 10 }, (_, i) => [`x/Album Name 0${i}.mp3`, { l: 5e6 }]))
    no([['Single/Song.mp3', { l: 9e6 }]])
  })
  it('genres: kinds of music, and what is no kind of music', () => {
    expect(['Rock', 'Hip-Hop', 'Drum & Bass', 'Soundtrack', 'Progressive Rock'].map(musicGenre)).toEqual([true, true, true, true, true])
    expect(['Audio Book', 'Speech', 'Other', 'Fiction', 'The First Saga Book Three', '', undefined].map(musicGenre)).toEqual([false, false, false, false, false, false, false])
  })
  it('a lone file or loose files beside books are books too', () => {
    const said = { genre: 'Audiobook' }
    const book = d => [1, 2, 3].map(n => [`A B/${d}/${d} 0${n}.mp3`, { x: said }])
    const fs = mark([...book('One'), ...book('Two'), 'A B/Three/Three.mp3', 'A B/A Note.mp3', 'A B/Another Note.mp3'])
    expect(types(fs)).toEqual(Array(fs.length).fill('chapter'))
    expect([...new Set(fs.map(f => f.m.book))]).toEqual(['One', 'Two', 'Three', STORIES])
  })
})

describe('books: unsure', () => {
  const said = { genre: 'Audiobook' }
  const unsure = (fs, book) => fs.find(f => f.m.book === book)?.m.unsure
  const pieces = (d, l = 1e6, x = said) => [1, 2, 3].map(n => [`${d}/0${n}.m4b`, { l, x }])
  it('a book with no author', () => {
    expect(unsure(mark(pieces('Audiobooks/A Tale')), 'A Tale')).toEqual(['no-author'])
  })
  it('an author taken from the books beside it', () => {
    const tagged = d => pieces(`Collection/${d}`, 1e6, { ...said, albumArtist: 'A Writer' })
    const fs = mark([...tagged('One'), ...tagged('Two'), ...pieces('Collection/Three')])
    expect(unsure(fs, 'Three')).toEqual(['author-neighbours'])
    expect(unsure(fs, 'One')).toBe(undefined)
  })
  it('an author that is a folder\'s name and no person\'s', () => {
    expect(unsure(mark(pieces('Misc/A Tale')), 'A Tale')).toEqual(['author-folder']) // "Downloads", "Misc": a folder, no one's name
    expect(unsure(mark(pieces('Firstname Lastname/A Tale')), 'A Tale')).toBe(undefined)
    expect(unsure(mark(pieces('Firstname Lastname - A Tale')), 'A Tale')).toBe(undefined)
    expect(unsure(mark(pieces('Misc/A Tale', 1e6, { ...said, artist: 'A Writer' })), 'A Tale')).toBe(undefined) // a tag says
  })
  it('a title that says nothing, and loose files grouped as stories', () => {
    expect(unsure(mark(pieces('A Writer/!!!')), '!!!')).toEqual(['title'])
    const fs = mark([['A B/One.mp3', { l: 200e6 }], ['A B/Two.mp3', { l: 200e6 }], ['A B/Notes.mp3', { l: 2e6 }], ['A B/Map.mp3', { l: 2e6 }]])
    expect(unsure(fs, STORIES)).toEqual(['stories'])
    expect(unsure(fs, 'One')).toBe(undefined)
  })
  it('one small file left over beside other books', () => {
    const fs = mark([['Firstname Lastname/One.m4b', { l: 200e6, x: said }], ['Firstname Lastname/Two.m4b', { l: 200e6, x: said }], ['Firstname Lastname/Intro.mp3', { l: 2e6, x: said }]])
    expect(unsure(fs, 'Intro')).toEqual(['leftover'])
    expect(unsure(fs, 'One')).toBe(undefined)
  })
  it('a book only because the folders beside it are', () => {
    const fs = mark([...pieces('Firstname Lastname/One'), ...pieces('Firstname Lastname/Two'), ...[1, 2, 3].map(n => `Firstname Lastname/Three/0${n}.mp3`)])
    expect(unsure(fs, 'Three')).toEqual(['kin'])
    expect(unsure(fs, 'Two')).toBe(undefined)
  })
  it('nothing once the user edited the book, or said it is fine as is', () => {
    const plain = mark(pieces('Audiobooks/A Tale'))
    const ok = mark(pieces('Audiobooks/A Tale').map(([p, o]) => [p, { ...o, ov: { type: 'chapter' } }]))
    expect(ok[0].m.unsure).toBe(undefined)
    expect(ok[0].m.asIs).toBe(true)
    expect(['book', 'author', 'bookId'].map(k => ok[0].m[k])).toEqual(['book', 'author', 'bookId'].map(k => plain[0].m[k]))
    const edited = mark(pieces('Audiobooks/A Tale').map(([p, o], i) => [p, { ...o, ov: i ? undefined : { type: 'chapter', author: 'A Writer' } }]))
    expect(edited.map(f => f.m.unsure)).toEqual([undefined, undefined, undefined])
    expect(edited[0].m.asIs).toBe(undefined)
  })
  it('well-named books need no look', () => {
    const fs = mark(Array.from({ length: 20 }, (_, i) => pieces(`Firstname Lastname/Firstname Lastname - Book ${i + 1}`)).flat())
    expect(fs.filter(f => f.m.unsure)).toEqual([])
  })
  it.each([['A Writer', false], ['Ann B. Writer-Smith', false], ['my books', true], ['Audio 2019', true], ['Writer', true], ['[Collection] Books', true], ['One Two Three Four Five Six', true], [undefined, true]])('%s looks like no person: %s', (s, odd) => expect(oddName(s)).toBe(odd))
  it('the books that need a look: most reasons first, then by title', () => {
    const b = (title, unsure) => ({ title, sortTitle: title, unsure })
    expect(needLook([b('C', ['kin']), b('A', []), b('B', ['kin']), b('D', ['no-author', 'kin']), b('E')]).map(x => x.title)).toEqual(['D', 'B', 'C'])
    expect(UNSURE).toHaveLength(7)
  })
})

describe('books: names and authors', () => {
  it('stories gathered into one book keep the lengths their names state', () => {
    const story = (t, h) => [`A Writer/1999 - ${t} (Reader) 64k 0${h}.00.00.mp3`, { l: 20e6 }]
    const novel = t => [1, 2, 3].map(n => [`A Writer/${t}/${t} 0${n}.mp3`, { l: 40e6, x: { genre: 'Audiobook' } }])
    const fs = mark([...novel('One'), ...novel('Two'), story('Fable', 1), story('Parable', 2)])
    const stories = fs.filter(f => f.m.book === STORIES)
    expect(stories).toHaveLength(2)
    expect(stories[0].m).toMatchObject({ stated: 3 * 3600, kbps: 64 })
    const partly = mark([...novel('One'), ...novel('Two'), story('Fable', 1), ['A Writer/Notes.mp3', { l: 2e6 }]]).filter(f => f.m.book === STORIES)
    expect(partly[0].m.stated).toBe(undefined) // not every story says: no sum
  })
  it.each([
    ['Saga 2 disk 07', 'Saga 2', 'saga-2'], ['A B - Title - 3 of 12', 'A B - Title', 'a-b-title'], ['01 - The Beginning', 'The Beginning', 'the-beginning'],
    ['Chapter 4', '', ''], ['art_of_war_01-02_sun_tzu_64kb', 'art of war sun tzu', 'art-of-war-sun-tzu'], ['Title - D04.14-15', 'Title', 'title'], ['No Number', 'No Number', 'no-number']
  ])('the pieces of %s are %s', (name, text, key) => expect(pieceName(`x/${name}.mp3`)).toEqual({ text, key }))
  it('names are quick to read, whatever they hold', () => {
    const t = performance.now()
    for (const s of ['1 of ', '- D1', 'a1', 'disc 1 of ', ' - Disc One']) { pieceName(s.repeat(3000) + '.mp3'); markBooks([{ p: s.repeat(3000) + '/a.mp3', l: 1, m: { kind: 'audio' } }]) }
    expect(performance.now() - t).toBeLessThan(1000)
  })
  it('a number with a leading zero between names is the book\'s place in its series', () => {
    expect(parseBookName('The First Saga 01 The Opening')).toEqual({ series: 'The First Saga', seriesIndex: 1, title: 'The Opening' })
    expect(parseBookName('Catch 22')).toEqual({ title: 'Catch 22' })
  })
  it('"Title: Series, Book N", as stores name a book, is the title in its series', () => {
    expect(parseBookName('Far Shore: Far Shore, Book 1')).toEqual({ title: 'Far Shore', series: 'Far Shore', seriesIndex: 1 })
    expect(parseBookName('Room 01 Escape: Hotel Tales, Book 2')).toEqual({ title: 'Room 01 Escape', series: 'Hotel Tales', seriesIndex: 2 }) // read once
    expect(parseBookName('A Writer - 2008 - The Fall of the Shore꞉ The Shore Cantos, Book 2')).toEqual({ author: 'A Writer', year: 2008, title: 'The Fall of the Shore', series: 'The Shore Cantos', seriesIndex: 2 })
    expect(parseBookName('Far Shore: Book 3')).toMatchObject({ title: 'Far Shore: Book 3', seriesIndex: 3 }) // no series named after the colon
    const fs = mark([['A Writer - Far Shore/01.m4b', { x: { album: 'Far Shore: Far Shore, Book 1', artist: 'A Writer', genre: 'Audiobook' } }]], '')
    expect(fs[0].m).toMatchObject({ book: 'Far Shore', series: 'Far Shore', seriesIndex: 1, author: 'A Writer' })
  })
  it('a folder named for a collection is nobody; readers in the album artist are not the author', () => {
    expect(mark([1, 2, 3].map(n => `The Saga Standalones/A Tale/0${n}.m4b`))[0].m.author).toBe(undefined)
    const read = mark([1, 2, 3].map(n => [`Audiobooks/A Writer - A Novel/0${n}.mp3`, { x: { album: 'A Novel', albumArtist: 'Reader One, Reader Two', artist: 'A Writer' } }]))
    expect(read[0].m.author).toBe('A Writer')
    // two authors joined by "&" or "and" are the authors, and the one artist is their reader
    for (const aa of ['Ann Writer & Bo Writer', 'Ann Writer and Bo Writer']) {
      const co = mark([1, 2, 3].map(n => [`Books/Relic/0${n}.mp3`, { x: { album: 'Relic', albumArtist: aa, artist: 'A Reader', genre: 'Audiobook' } }]))
      expect(co[0].m.author).toBe(aa)
    }
  })
  it('an untagged book takes the author every book beside it agrees on', () => {
    const tagged = (d, author) => [1, 2, 3].map(n => [`Collection/${d}/0${n}.m4b`, { x: { albumArtist: author } }])
    const fs = mark([...tagged('One', 'A Writer'), ...tagged('Two', 'A Writer'), ...[1, 2, 3].map(n => `Collection/Three/0${n}.m4b`)])
    expect(fs.at(-1).m.author).toBe('A Writer')
    const mixed = mark([...tagged('One', 'A Writer'), ...tagged('Two', 'Somebody Else'), ...[1, 2, 3].map(n => `Collection/Three/0${n}.m4b`)])
    expect(mixed.at(-1).m.author).toBe(undefined)
    const emptied = mark([...tagged('One', 'A Writer'), ...tagged('Two', 'A Writer'), ...[1, 2, 3].map(n => [`Collection/Three/0${n}.m4b`, { ov: { type: 'chapter', author: '' } }])])
    expect(emptied.at(-1).m.author).toBe(undefined) // the user said nobody
    const lone = mark([...tagged('One', 'A Writer'), ...[1, 2, 3].map(n => `Collection/Three/0${n}.m4b`), ...[1, 2, 3].map(n => `Collection/Four/0${n}.m4b`)])
    expect(lone.at(-1).m.author).toBe(undefined) // one book naming someone is no agreement
  })
  it('the author\'s name is not part of the series', () => {
    expect(mark(['A Writer The Saga 03 The End/01.m4b'], '')[0].m).toMatchObject({ series: 'A Writer The Saga', book: 'The End' })
    expect(mark([['A Writer The Saga 03 The End/01.m4b', { x: { albumArtist: 'A Writer' } }]], '')[0].m).toMatchObject({ series: 'The Saga', seriesIndex: 3, author: 'A Writer' })
    // spelled apart: "&" in the tag, "and" in the folder, dots in one and not the other
    expect(mark([['Ann and Bo The Saga 03 The End/01.m4b', { x: { albumArtist: 'Ann & Bo' } }]], '')[0].m).toMatchObject({ series: 'The Saga', author: 'Ann & Bo' })
    expect(mark([['J.R. Writer The Saga 03 The End/01.m4b', { x: { albumArtist: 'J. R. Writer' } }]], '')[0].m).toMatchObject({ series: 'The Saga', author: 'J. R. Writer' })
  })
  it('a corrected author goes to the other books of that torrent with the same wrong one, never to others', () => {
    const b = (id, author, ...hs) => ({ id, author, refs: hs.map((h, i) => ({ h, i })) })
    const books = [b('a', 'Wrong', 'T1'), b('b', 'Wrong', 'T1', 'T2'), b('c', 'Right', 'T1'), b('d', 'Wrong', 'T3'), b('e', 'Unknown author', 'T1'), b('f', 'Wrong', 'T1')]
    const own = r => r.h === 'T1' && r.i === 0 && false
    expect(sameAuthorBooks(books, books[0], { author: 'Right', own }).map(x => x.id)).toEqual(['b', 'f'])
    // b's copy in T2 is another torrent's: it keeps its author
    expect(sameAuthorBooks(books, books[0], { author: 'Right', own }).flatMap(x => x.refs.map(r => r.h))).toEqual(['T1', 'T1'])
    expect(sameAuthorBooks(books, books[4], { author: 'Right' }).map(x => x.id)).toEqual([])
    expect(sameAuthorBooks(books, books[0], { author: 'wrong' })).toEqual([]) // not changed
    expect(sameAuthorBooks(books, books[0], { author: '' })).toEqual([])
    expect(sameAuthorBooks(books, books[0]).map(x => x.id)).toEqual(['b', 'f']) // no author yet: the books it would go to
    expect(sameAuthorBooks(books, books[0], { author: 'Right', own: r => r.h === 'T2' }).map(x => x.id)).toEqual(['f'])
  })
})

describe('books: what a source said', () => {
  it('its summary of a collection is not that of each book in it', () => {
    const about = { summary: 'Six novels.' }; const md = { kind: 'audiobook', title: 'Novels', author: 'Jane Austen', ...about }
    const said = paths => {
      const fs = paths.map(p => ({ p, l: 2e8, m: { kind: 'audio', type: 'track', title: 'x', about } }))
      markBooks(fs, { name: 'Novels', md })
      return fs.map(f => f.m.about)
    }
    expect(said(['Novels/Emma.m4b', 'Novels/Persuasion.m4b'])).toEqual([undefined, undefined])
    expect(said(['Novels/Emma.m4b'])).toEqual([about])
  })
})

describe('books: chapters', () => {
  it('in path order, or by complete tags', () => {
    const c = (p, track, disc) => ({ p, x: { track, disc } })
    expect(chapterOrder([c('Chapter 10'), c('Chapter 2'), c('Chapter 1')]).map(f => f.p)).toEqual(['Chapter 1', 'Chapter 2', 'Chapter 10'])
    expect(chapterOrder([c('a', 2, 1), c('b', 1, 2), c('c', 1, 1)]).map(f => f.p)).toEqual(['c', 'a', 'b'])
    expect(chapterOrder([c('b', 1), c('a', 1)]).map(f => f.p)).toEqual(['a', 'b'])
  })
  it('real LibriVox names: numbers, not file names, until tags say more', async () => {
    const { build } = await import('../js/catalog.js')
    const { entry } = await import('./fixtures.js')
    const n = 'art_of_war_librivox'
    const files = ['01-02', '03-04', '05-06'].flatMap(c => ['.mp3', '.ogg', '_64kb.mp3'].map(x => `${n}/art_of_war_${c}_sun_tzu${x}`))
    const show = x => build([entry([...files, n + '/ArtOfWar-64kb_librivox.m4b'], { n, x })]).books.map(b => [b.title, b.versions.length, b.chapters.map(c => c.title)])
    expect(show()).toEqual([['Art of War', 4, ['Chapter 1', 'Chapter 2', 'Chapter 3']]])
    const tags = Object.fromEntries(files.map((_, i) => [i, { album: 'The Art of War', artist: 'Sun Tzu', title: i % 2 ? 'art_of_war_01' : '1 Laying Plans' }]))
    expect(show(tags)[0][2]).toEqual(['1 Laying Plans', 'Chapter 2', '1 Laying Plans'])
  })
  it('titles: the tag, else what the file name adds', () => {
    const t = (p, x, n = 4, count = 9) => chapterTitle({ p, x, m: { book: 'Emma', author: 'Jane Austen' } }, n, count)
    expect(t('a/04.mp3', { title: 'The Ball' })).toBe('The Ball')
    expect(t('a/04.mp3', { title: 'Emma' })).toBe('Chapter 4')
    expect(t('a/Jane Austen - Emma - 04 - The Ball.mp3')).toBe('The Ball')
    expect(t('a/emma_04_austen_64kb.mp3')).toBe('Chapter 4')
    expect(t('a/emma_04_austen.mp3')).toBe('Chapter 4')
    expect(t('Emma.m4b', undefined, 1, 1)).toBe('Emma')
    expect(t('a/Emma part 04.mp3')).toBe('Chapter 4')
    expect(t('a/04.mp3', { title: 'Emma - Part 4 of 9' })).toBe('Chapter 4')
    const of = (p, book) => chapterTitle({ p, m: { book } }, 1, 9)
    expect(of('a/Turn of the Screw 01.mp3', 'The Turn of the Screw')).toBe('Chapter 1')
    expect(of('a/Gulliver’s Travels 01.mp3', "Gulliver's Travels")).toBe('Chapter 1')
    // the book's name is taken out as words, never from inside one
    expect(of('a/03 - Walls have ears.mp3', 'The Wall')).toBe('Walls have ears')
    expect(of('a/05 - Broadway.mp3', 'The Road')).toBe('Broadway')
  })
  it('names are quick to read, whatever they hold', () => {
    const t = performance.now()
    for (const s of ['1', '1 ', 'part ', 'part 1', '1 of ', '1-', '__1']) chapterTitle({ p: 'a/' + s.repeat(400) + 'x.mp3', x: { title: s.repeat(400) + '!' }, m: { book: 'Emma' } }, 1, 9)
    expect(performance.now() - t).toBeLessThan(500)
  })
  it('lists chapters with names of their own, not the pieces a book was cut into', () => {
    const list = (...cs) => realChapters(cs.map(([title, file, tag]) => ({ title, file, tag })))
    expect(list(['Chapter 1', 'a/Emma 01.mp3'], ['Chapter 2', 'a/Emma 02.mp3'])).toBe(false)
    expect(list(['Chapter 1', 'a/Chapter 1.mp3'], ['Chapter 2', 'a/Chapter 2.mp3'])).toBe(true)
    expect(list(['Chapter 1', 'a/1.mp3', 'Chapter 1'], ['Chapter 2', 'a/2.mp3', 'Chapter 2'])).toBe(true)
    expect(list(['Intro', 'a/01 Intro.mp3'], ['The Ball', 'a/02 The Ball.mp3'], ['Chapter 3', 'a/03.mp3'])).toBe(true)
    expect(list(['Emma', 'Emma.m4b'])).toBe(false)
    expect(realChapters([{ title: 'Chapter 1' }, { title: 'Chapter 2' }])).toBe(false)
  })
})

describe('books: one timeline', () => {
  const lens = (cs, o) => fillLengths(cs, o).map(c => c.dur)
  it('fills in lengths from the stated total, the files already known, or the bit rate', () => {
    const cs = [{ dur: 100, size: 1000 }, { size: 3000 }, { size: 1000 }]
    expect(lens(cs, { stated: 500 })).toEqual([100, 300, 100])
    expect(fillLengths(cs, { stated: 500 }).map(c => !!c.est)).toEqual([false, true, true])
    expect(lens(cs)).toEqual([100, 300, 100])
    expect(lens(cs, { stated: 50 })).toEqual([100, 300, 100]) // the name is wrong: go by the file
    expect(lens([{ size: 8000 }, { size: 16000 }], { kbps: 64 })).toEqual([1, 2])
  })
  it('leaves them out with nothing to go by', () => {
    expect(lens([{ size: 5 }, { size: 6 }])).toEqual([undefined, undefined])
    expect(lens([{ dur: 5, size: 0 }, { size: 6 }])).toEqual([5, undefined])
    expect(lens([{ dur: 5, size: 5 }, { size: 0 }], { kbps: 64 })).toEqual([5, undefined])
    const all = [{ dur: 5 }]
    expect(fillLengths(all)).toBe(all)
  })
  it('a time in the book is a file and a time in it, both ways', () => {
    const cs = [{ dur: 100 }, { dur: 50 }, { dur: 200 }]
    expect(timeline(cs)).toEqual({ starts: [0, 100, 150], total: 350 })
    expect([0, 99, 100, 149.5, 150, 340].map(s => placeAt(cs, s))).toEqual([{ at: 0, t: 0 }, { at: 0, t: 99 }, { at: 1, t: 0 }, { at: 1, t: 49.5 }, { at: 2, t: 0 }, { at: 2, t: 190 }])
    expect([placeAt(cs, -5), placeAt(cs, 9999), placeAt(cs, NaN)]).toEqual([{ at: 0, t: 0 }, { at: 2, t: 199 }, { at: 0, t: 0 }])
    expect([bookTime(cs, 1, 20), bookTime(cs, 1, 70), bookTime(cs, 9, 0)]).toEqual([120, 150, null])
    expect([timeline([]), timeline([{ dur: 5 }, {}]), bookTime([{}], 0, 5), placeAt([{}], 5)]).toEqual([null, null, null, { at: 0, t: 0 }])
  })
  it('a length read from a file gives way to the one it plays with, unless they agree', () => {
    expect([[undefined, 100], [400, 100], [100, 400]].map(x => lengthOff(...x))).toEqual([true, true, true])
    expect([[100, 101.4], [100, NaN], [100, Infinity], [undefined, 0]].map(x => lengthOff(...x))).toEqual([false, false, false, false])
  })
  it('only the last file has credits to skip', () => expect([chapterTail(0, 2), chapterTail(1, 2), chapterTail(0, 1)]).toEqual([2, 60, 60]))
})

describe('books: chapters as the listener knows them', () => {
  const inside = [[0, 'Opening'], [60, '002'], [200, ''], [900, 'past the end']]
  it('from the marks in one file', () => {
    const m = bookMarks([{ dur: 300, title: 'Emma' }], { inside: [inside] })
    expect(m).toEqual([{ at: 0, t: 0, title: 'Opening', time: 0 }, { at: 0, t: 60, title: 'Chapter 2', time: 60 }, { at: 0, t: 200, title: 'Chapter 3', time: 200 }])
    expect([0, 59, 60, 250].map(t => markAt(m, 0, t))).toEqual([0, 0, 1, 2])
    expect([markLeft(m, 0, [{ dur: 300 }], 20), markLeft(m, 2, [{ dur: 300 }], 250), markLeft(m, 0, [{}], 20), markLeft([], -1, [{ dur: 300 }], 20)]).toEqual([40, 50, null, null])
  })
  it('across files: marks where there are some, else the file', () => {
    const cs = [{ dur: 100, title: 'Part 1' }, { dur: 100, title: 'Epilogue' }]
    const m = bookMarks(cs, { inside: [[[0, 'A'], [50, 'B']]] })
    expect(m.map(x => [x.at, x.title, x.time])).toEqual([[0, 'A', 0], [0, 'B', 50], [1, 'Epilogue', 100]])
    expect([markAt(m, 1, 0), markAt(m, 0, 99)]).toEqual([2, 1])
  })
  it('from the files when they are chapters, also without lengths', () => {
    const cs = [{ title: 'The Mole' }, { title: 'The Road' }]
    expect(bookMarks(cs, { listed: true })).toEqual([{ at: 0, t: 0, title: 'The Mole', time: null }, { at: 1, t: 0, title: 'The Road', time: null }])
  })
  it('none for pieces, one mark, or nonsense', () => {
    const cs = [{ dur: 9, title: 'Chapter 1' }, { dur: 9, title: 'Chapter 2' }]
    expect(bookMarks(cs)).toEqual([])
    expect(bookMarks([{ dur: 9, title: 'E' }], { inside: [[[0, 'E']]] })).toEqual([])
    expect(bookMarks([{ dur: 9, title: 'E' }], { inside: ['x'], listed: true })).toEqual([])
    expect(markAt([], 0, 5)).toBe(-1)
  })
})

describe('books: the next in a series', () => {
  const b = (id, seriesIndex, finished = false, series = 'The Set') => ({ id, series, seriesIndex, progress: { finished } })
  const one = b('1', 1, true)
  it('is the next number not finished, gaps and halves included', () => {
    expect(nextInSeries([b('4', 4), one, b('2.5', 2.5), b('2', 2, true), b('x', 2, false, 'Other')], one).id).toBe('2.5')
    expect(nextInSeries([one, b('2', 2, false, 'the set')], one).id).toBe('2')
  })
  it('is nothing at the end, outside a series, or without a number', () => {
    expect(nextInSeries([one, b('0', 0)], one)).toBeNull()
    expect(nextInSeries([one], b('9', 1, true, ''))).toBeNull()
    expect(nextInSeries([one, b('n', undefined)], b('9', undefined))).toBeNull()
  })
})

describe('books: progress', () => {
  const c = (dur, pos = null, w = 0) => ({ dur, pos, w })
  it('not started, part way, and on to the next chapter', () => {
    expect(bookProgress([])).toMatchObject({ started: false })
    expect(bookProgress([c(100), c(100)])).toEqual({ done: 0, at: 0, t: 0, started: false, finished: false, left: null })
    expect(bookProgress([c(100, null, 1), c(100, [30, 100, 2]), c(100)])).toEqual({ done: 130 / 300, at: 1, t: 30, started: true, finished: false, left: 170 })
    expect(bookProgress([c(100, null, 1), c(100, null, 3), c(100)])).toMatchObject({ at: 2, t: 0 })
  })
  it('a chapter finished after another was left part way: goes on after the finished one', () => {
    expect(bookProgress([c(100, [40, 100, 5]), c(100, null, 9), c(100)])).toMatchObject({ at: 2, t: 0 })
    expect(bookProgress([c(100, [40, 100, 5]), c(100, null, 9)])).toMatchObject({ finished: true }) // its end was reached: a skipped start does not keep it open
  })
  it('finished, and heard again', () => {
    expect(bookProgress([c(100, null, 1), c(100, null, 2)])).toEqual({ done: 1, at: 0, t: 0, started: true, finished: true, left: 0 })
    expect(bookProgress([c(100, [30, 100, 9], 1), c(100, null, 2)])).toMatchObject({ at: 0, t: 30, finished: false })
  })
  it('is one place on one timeline: jumping ahead or back moves it, and a file runs on into the next', () => {
    expect(bookProgress([c(100), c(100, [50, 100, 9]), c(100)])).toMatchObject({ done: 0.5, left: 150 })
    expect(bookProgress([c(100, [10, 100, 9]), c(100, [50, 100, 5]), c(100)])).toMatchObject({ at: 0, done: 10 / 300 })
    expect(bookProgress([c(1000, null, 9), c(100, [50, 100, 5]), c(100)])).toMatchObject({ at: 1, t: 0 })
    expect(bookProgress([c(3000, [2970, 3000, 9]), c(3000)])).toMatchObject({ at: 0, t: 2970 }) // 30 s to go, and they matter
    expect(bookProgress([c(3000), c(3000, [2970, 3000, 9])])).toMatchObject({ finished: true })
  })
  it('weighs chapters by length only when every length is known', () => {
    expect(bookProgress([c(null, [300, 600, 1]), c(), c()])).toMatchObject({ done: 0.5 / 3, left: null })
    expect(bookProgress([c(600, [300, 600, 1]), c(200)])).toMatchObject({ done: 300 / 800, left: 500 })
    expect(bookProgress([c(null, [5, 0, 1]), c()])).toMatchObject({ done: 0, at: 0, t: 5 })
  })
  it('a book in one long file is not finished with half an hour to go', () => {
    expect(bookProgress([c(60000, [58500, 60000, 1])])).toMatchObject({ finished: false, t: 58500, left: 1500 })
    expect(bookProgress([c(60000, [59970, 60000, 1])])).toMatchObject({ finished: true })
  })
})

describe('books: shelves', () => {
  it('by author or series, in order, the nameless last', () => {
    const b = (title, author, series, seriesIndex) => ({ title, sortTitle: title.toLowerCase(), author, series, seriesIndex })
    const list = [b('B', 'Zed'), b('A', 'Amy'), b('Two', 'Amy', 'Saga', 2), b('One', 'Amy', 'Saga', 1), b('Lone', UNKNOWN_AUTHOR), b('Extra', 'Amy', 'saga')]
    const s = by => bookShelves(list, by).map(g => [g.name, g.books.map(x => x.title)])
    expect(s('author')).toEqual([['Amy', ['A', 'Extra', 'One', 'Two']], ['Zed', ['B']], [UNKNOWN_AUTHOR, ['Lone']]])
    expect(s('series')).toEqual([['Saga', ['One', 'Two', 'Extra']], ['not in a series', ['A', 'B', 'Lone']]])
  })
})

describe('books in the catalog', async () => {
  const { build, find, refOf } = await import('../js/catalog.js')
  const { onDeck, recentlyAdded, playlist, filterItems } = await import('../js/shelves.js')
  const { entry } = await import('./fixtures.js')
  const labels = await import('../js/labels.js')
  const paths = [1, 2, 3].map(n => `Jane Austen - Emma (1815)/Chapter ${n}.mp3`)
  const x = { 0: { dur: 600 }, 1: { dur: 600 }, 2: { dur: 600 } }

  it('a book is its own item, not music', () => {
    const e = entry(paths, { x, th: 'pic' })
    const cat = build([e, entry(['Band/LP/01 a.mp3'])])
    expect(cat.albums.map(a => a.title)).toEqual(['LP'])
    expect(cat.books).toHaveLength(1)
    expect(cat.books[0]).toMatchObject({ kind: 'book', id: 'jane-austen~emma', title: 'Emma', author: 'Jane Austen', year: 1815, dur: 1800, watched: false, th: 'pic' })
    expect(cat.books[0].chapters.map(c => [c.n, c.title, c.ref.i])).toEqual([[1, 'Chapter 1', 0], [2, 'Chapter 2', 1], [3, 'Chapter 3', 2]])
    expect(refOf(cat, e.h, 1)).toEqual({ kind: 'book', item: find(cat, 'book', 'jane-austen~emma') })
    expect(recentlyAdded(cat).map(i => i.kind).sort()).toEqual(['album', 'book'])
  })
  it('a book with no letters in its name falls back to the file, and no author is said to be unknown', () => {
    const e = entry(['!!!.m4b'], { n: '!!!' })
    const b = build([e]).books[0]
    expect(b).toMatchObject({ author: UNKNOWN_AUTHOR, title: '!!!' })
    expect(b.id).toMatch(/^unknown~\w+$/) // its folder's (the library adds its torrent's)
  })
  it('two recordings are versions: the one last listened to leads, chapters are never mixed', () => {
    const a = entry(paths, { x })
    const b = entry(['Jane Austen - Emma.m4b'], { n: 'Jane Austen - Emma' })
    let cat = build([a, b])
    expect(cat.books).toHaveLength(1)
    expect(cat.books[0].versions.map(v => v.ext)).toEqual(['MP3', 'M4B'])
    b.pos = { 0: [500, 9000, 50] }
    cat = build([a, b])
    expect(cat.books[0].versions.map(v => v.ext)).toEqual(['M4B', 'MP3'])
    expect(cat.books[0].chapters).toHaveLength(1)
    expect(labels.recordingLine(cat.books[0].versions[1])).toBe('30 min · MP3')
    expect(labels.recordingLine({ narrator: 'N', dur: 1800, ext: 'MP3' })).toBe('read by N · 30 min · MP3')
    expect(playlist(cat, { h: a.h, i: 1 }).map(r => r.i)).toEqual([0, 1, 2])
  })
  it('names the reader of the recording shown, never of another', () => {
    const p = ['Alice Able', 'Bob Baker'].map(r => `Jane Austen/Emma (read by ${r})/Chapter 1.mp3`)
    const of = (files, pos) => build([entry(files, { pos })]).books.map(b => b.narrator)
    expect(of(p, { 1: [100, 600, 5] })).toEqual(['Bob Baker'])
    expect(of(p, { 0: [100, 600, 5] })).toEqual(['Alice Able'])
    expect(of([p[0], 'Jane Austen/Emma (Unabridged)/Chapter 1.mp3'], { 1: [100, 600, 5] })).toEqual([undefined])
  })
  it('continue: part way or between chapters, not after a misclick or the end', () => {
    const now = 1e12; const at = now / 1000 - 60
    const deck = (pos, w) => onDeck(build([entry(paths, { x, pos, w })]), now)
    expect(deck()).toEqual([])
    expect(deck({ 0: [20, 600, at] })).toEqual([])
    const [d] = deck({ 1: [300, 600, at] }, { 0: at - 9 })
    expect(d).toMatchObject({ kind: 'book', t: 300, d: 600, left: 900, done: 0.5, ref: { i: 1 } })
    expect(labels.deckLine(d)).toBe('listening · 15 min left')
    expect(deck(undefined, { 0: at })[0]).toMatchObject({ t: 0, ref: { i: 1 } })
    expect(deck(undefined, { 0: at, 1: at, 2: at })).toEqual([])
    expect(labels.deckLine(onDeck(build([entry(['A B - Emma.m4b'], { pos: { 0: [100, 0, at] } })]), now)[0])).toBe('listening')
  })
  it('lines for the book page and its tile', () => {
    const at = 5
    const b = (o = {}) => build([entry(paths, { x, ...o })]).books[0]
    expect(labels.bookLine({ ...b(), narrator: 'N' })).toBe('Jane Austen · read by N · 1815 · 30 min')
    expect(labels.bookTileLine(b())).toBe('Jane Austen')
    expect(labels.heardLine(b())).toBe('')
    const half = b({ pos: { 1: [300, 600, at] }, w: { 0: 1 } })
    expect(labels.bookTileLine(half)).toBe('Jane Austen · 50%')
    expect(labels.heardLine(half)).toBe('50% · 15 min left')
    const all = b({ w: { 0: 1, 1: 2, 2: 3 } })
    expect([labels.bookTileLine(all), labels.heardLine(all)]).toEqual(['Jane Austen · finished', 'finished'])
    expect(filterItems([all, half], { unwatched: true })).toEqual([half])
    expect(labels.heardLine(build([entry(['!.m4b'], { pos: { 0: [30, 0, at] } })]).books[0])).toBe('started')
    expect(labels.bookTileLine({ ...b(), author: UNKNOWN_AUTHOR, series: 'S' })).toBe('S')
    expect(labels.seriesLine({ series: 'S', seriesIndex: 2 })).toBe('S, book 2')
    expect([labels.seriesLine({ series: 'S' }), labels.seriesLine({})]).toEqual(['S', ''])
    expect(labels.playingLine({ type: 'chapter', author: 'A', book: 'B', artist: 'x' })).toBe('A · B')
    expect(labels.playingLine({ type: 'track', artist: 'A', album: 'B' })).toBe('A · B')
    expect(labels.listState('audiobooks', { f: 'series', sort: 'played' })).toMatchObject({ tab: 'series', sort: 'played' })
    expect(labels.listState('audiobooks', { f: 'look' })).toMatchObject({ tab: 'look' })
  })
  it('continue listening keeps a book however long ago it was put down', async () => {
    const { listening } = await import('../js/shelves.js')
    const old = entry(paths, { x, pos: { 1: [5, 600, 50] } }); const later = entry(['A B - Dune.m4b'], { pos: { 0: [500, 9000, 90] } })
    const cat = build([old, later, entry(['C D - Ubik.m4b'], { pos: { 0: [9, 9000, 99] } })])
    expect(listening(cat).map(d => [d.item.title, d.ref.i, d.t])).toEqual([['Dune', 0, 500], ['Emma', 1, 5]])
    expect(onDeck(cat, 1e12)).toEqual([])
    expect(listening({})).toEqual([])
  })
  it('a finished book leads to the next of its series, one being heard does not', async () => {
    const { listening } = await import('../js/shelves.js')
    const vol = (n, o) => entry([[`A B/Set/0${n} - Vol ${n}/Vol ${n}.m4b`, 5]], o)
    const got = (...es) => listening(build(es)).map(x => [x.item.title, !!x.next, labels.deckLine(x)])
    const done = { x: { 0: { dur: 9000 } }, w: { 0: 50 } }
    expect(got(vol(1, done), vol(2), vol(3))).toEqual([['Vol 2', true, 'next up · book 2']])
    expect(got(vol(1, done), vol(2, { x: { 0: { dur: 9000 } }, pos: { 0: [500, 9000, 90] } }), vol(3)).map(x => x.slice(0, 2))).toEqual([['Vol 2', false]])
    expect(got(vol(1, done))).toEqual([])
  })
  it('marks inside an m4b are its chapters', () => {
    const [b] = build([entry(['A B - Emma.m4b'], { x: { 0: { dur: 300, ch: [[0, 'One'], [60, 'Two']] } } })]).books
    expect(b.marks.map(m => m.title)).toEqual(['One', 'Two'])
    expect(b.listed).toBe(false)
  })
  it('what was looked up fills gaps and dates the book, the user wins', () => {
    const info = { author: 'Jane Austen', year: 1815, published: 'December 1815', summary: 'S', th: 'data:image/jpeg;base64,AA' }
    const one = (ov, x) => build([entry(['Emma.m4b'], { n: 'Emma', x: { 0: x }, ov: ov ? { 0: ov } : {} })], { info: id => id.endsWith('~emma') ? info : null }).books[0]
    expect(one(null, { year: 2007 })).toMatchObject({ author: 'Jane Austen', year: 1815, th: info.th, info })
    expect(labels.bookLine(one())).toBe('Jane Austen · December 1815')
    expect(one({ type: 'chapter', title: 'Emma', author: '', year: 1999 })).toMatchObject({ author: UNKNOWN_AUTHOR, year: 1999 })
    expect(one(null, { th: 'pic' }).th).toBe('pic')
    expect(build([entry(['Emma.m4b'])]).books[0].info).toBe(null)
  })
  it('says why a book may be filed wrongly, a phrase per reason', () => {
    const b = { title: '01', author: 'Misc', unsure: [...UNSURE, 'bogus'] }
    expect(labels.unsureWords(b)).toEqual(['no author found', 'author taken from the books beside it', 'author is a folder\'s name: "Misc"',
      'title says nothing: "01"', 'loose files grouped as short stories', 'one small file left over beside other books',
      'counted as a book only because the folders beside it are'])
    expect(labels.unsureWords({})).toEqual([])
  })
  it('why a book may be filed wrongly reaches the catalog; a lookup or an edit settles it', () => {
    const info = { author: 'Jane Austen', year: 1815 }
    const lookup = { info: id => id.endsWith('~emma') ? info : null }
    const files = ['Audiobooks/Emma/01.m4b', 'Audiobooks/Emma/02.m4b']
    expect(build([entry(files)]).books[0].unsure).toEqual(['no-author'])
    expect(build([entry(files)], lookup).books[0]).toMatchObject({ unsure: [], author: 'Jane Austen' })
    expect(build([entry(['Audiobooks/!!!/01.m4b', 'Audiobooks/!!!/02.m4b'])], lookup).books[0].unsure).toEqual(['no-author', 'title'])
    // fine as is: off the list, and what was looked up still counts
    const ok = build([entry(files, { ov: { 0: { type: 'chapter' }, 1: { type: 'chapter' } } })], lookup).books[0]
    expect(ok).toMatchObject({ unsure: [], author: 'Jane Austen', year: 1815 })
    // a copy in another torrent that the user edited settles it for this one too
    const edited = entry(files, { ov: { 0: { type: 'chapter', title: 'Emma' }, 1: { type: 'chapter', title: 'Emma' } } })
    const both = build([entry(files), edited]).books
    expect(both).toHaveLength(1)
    expect(both[0].unsure).toEqual([])
  })
  it('a book cut into pieces has a length, and no list of them', () => {
    const d = '1888 - Gates (Dee) 64k 09.00.00 {260mb}'
    const [b] = build([entry([[`A/${d}/Gates 00.mp3`, 1e6], [`A/${d}/Gates 01.mp3`, 2e6]])]).books
    expect(b).toMatchObject({ dur: 32400, listed: false, narrator: 'Dee', author: 'A' })
    expect(b.chapters.map(c => c.dur)).toEqual([10800, 21600])
    expect(build([entry(paths)]).books[0].listed).toBe(true)
  })
})
