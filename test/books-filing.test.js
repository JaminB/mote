// Audiobooks filed wrongly in a real library, each pattern on invented names: who wrote a book, what it is
// called, and which files are one book.
import { describe, it, expect } from 'vitest'
import { parseBookName, markBooks, pieceName, chapterOrder } from '../js/books.js'
import { identifyAll, resolve } from '../js/naming.js'
import { build, find } from '../js/catalog.js'
import { entry } from './fixtures.js'

// files: paths, or [path, { l, x, ov }]; l defaults to 30 MB, a chapter's size
function mark (files, name = '', md = null) {
  const fs = files.map(f => Array.isArray(f) ? { p: f[0], l: 30e6, ...f[1] } : { p: f, l: 30e6 })
  const ms = identifyAll(fs, name)
  fs.forEach((f, i) => { f.m = resolve(ms[i], f.x, f.ov) })
  markBooks(fs, { name, md })
  return fs
}
const range = (n, from = 1) => Array.from({ length: n }, (_, i) => String(i + from).padStart(2, '0'))
const bookOf = (fs, part) => fs.find(f => f.p.includes(part)).m
const booksIn = fs => [...new Set(fs.filter(f => f.m.type === 'chapter').map(f => f.m.bookId))]

describe('filing: whose book it is', () => {
  it('an author folder above series folders ("Series - Saga") is the author of the books inside them', () => {
    const fs = mark([
      ...range(5).map(n => `Mara Vell/Series - Lantern Cycle/02 - The Glass Road/${n} - Chapter ${+n}.mp3`),
      ...range(5).map(n => `Mara Vell/Series - Tide Universe/01 - Series - Salt Saga/02 - Salt Unbound/${n} - Prologue.mp3`),
      ...range(5).map(n => `Mara Vell/Series - Tide Universe/Harbor Songs/${n} - Story.mp3`),
      ...range(5).map(n => `Mara Vell/Series - Ember Realm/Series - Ash Dawn/03 The Last Ember/${n}.The Last Ember.mp3`)
    ], 'Mara Vell')
    expect(bookOf(fs, 'Glass Road')).toMatchObject({ type: 'chapter', author: 'Mara Vell', book: 'The Glass Road', series: 'Lantern Cycle', seriesIndex: 2 })
    expect(bookOf(fs, 'Salt Unbound')).toMatchObject({ author: 'Mara Vell', book: 'Salt Unbound', series: 'Salt Saga', seriesIndex: 2 })
    expect(bookOf(fs, 'Harbor Songs')).toMatchObject({ author: 'Mara Vell', book: 'Harbor Songs' })
    expect(bookOf(fs, 'Last Ember')).toMatchObject({ author: 'Mara Vell', book: 'The Last Ember', series: 'Ash Dawn', seriesIndex: 3 })
    for (const f of fs) expect(f.m.unsure).toBeUndefined()
  })
  it('a numbered series in front of a title is no author: "Saga 09 - Title", "Saga 9 - Title - Author"', () => {
    expect(parseBookName('The Glass Lanterns 09 - Ember Falls')).toEqual({ series: 'The Glass Lanterns', seriesIndex: 9, title: 'Ember Falls' })
    expect(parseBookName('The Glass Lanterns 9 - Ember Falls - Tomas R. Quill')).toEqual({ series: 'The Glass Lanterns', seriesIndex: 9, title: 'Ember Falls', author: 'Tomas R. Quill' })
    // the author in the middle, as before
    expect(parseBookName('Mara Vell - Salt Cycle 02 - Ash Sword')).toMatchObject({ author: 'Mara Vell', series: 'Salt Cycle', seriesIndex: 2 })
    // a number in a name that is not counted from zero stays the author's or the title's
    expect(parseBookName('Route 66 - Lena Ash')).toEqual({ author: 'Route 66', title: 'Lena Ash' })
    const one = mark([['The Glass Lanterns 09 - Ember Falls.m4b', { l: 300e6 }]], 'The Glass Lanterns 9 - Ember Falls - Tomas R. Quill')
    expect(one[0].m).toMatchObject({ author: 'Tomas R. Quill', book: 'Ember Falls', series: 'The Glass Lanterns', seriesIndex: 9 })
    const fs = mark(range(5).map(n => [`Lena Ash/The Wells 02 - The Well King/${n}.mp3`, { l: 50e6 }]), 'Lena Ash')
    expect(fs[0].m).toMatchObject({ author: 'Lena Ash', book: 'The Well King', series: 'The Wells', seriesIndex: 2 })
  })
  it('"Title Book II of the Saga Trilogy - Author": the title, the series and its number, then the author', () => {
    expect(parseBookName('Copper Dawn Book II of the Lantern Trilogy - Ilsa Morrow')).toEqual({ title: 'Copper Dawn', series: 'Lantern', seriesIndex: 2, author: 'Ilsa Morrow' })
    expect(parseBookName('Ilsa Morrow - Copper Dawn Book Three of the Lantern Saga (Unabridged)')).toEqual({ author: 'Ilsa Morrow', title: 'Copper Dawn', series: 'Lantern', seriesIndex: 3 })
    expect(parseBookName('Copper Dawn: Book 2 of the Lantern Cycle')).toEqual({ title: 'Copper Dawn', series: 'Lantern Cycle', seriesIndex: 2 })
    expect(parseBookName('Ilsa Morrow - Book 2 of 3')).toEqual({ author: 'Ilsa Morrow', title: 'Book 2 of 3' })
    expect(parseBookName('Ilsa Morrow - Copper Dawn, book iv of the lantern series')).toMatchObject({ title: 'Copper Dawn', series: 'lantern', seriesIndex: 4 })
  })
  it('a ripper\'s tags ("no title", artist "Author - Title Disc 12") name the author, not the book', () => {
    const fs = mark([1, 2].flatMap(d => range(16).map((n, k) => [`Lena Ash/2011 - Glass Tide/Lena Ash - Glass Tide Disc 0${d} - AudioTrack ${n}.mp3`, { l: 5e6, x: k ? undefined : { album: 'no title', artist: `Lena Ash - Glass Tide Disc 0${d}`, title: `AudioTrack ${n}` } }])), 'Lena Ash')
    expect(booksIn(fs)).toHaveLength(1)
    expect(fs[0].m).toMatchObject({ book: 'Glass Tide', author: 'Lena Ash' })
  })
  it('a name spelt surname first beside the same person tagged in the torrent is spelt as tagged', () => {
    const fs = mark([
      ...range(4).map(n => [`Morrow Ilsa - Tales/Morrow Ilsa - The Quiet Year/${n}.mp3`, { x: { artist: 'Ilsa Morrow', album: 'The Quiet Year', dur: 3000 } }]),
      ...range(4).map(n => `Morrow Ilsa - Tales/Morrow Ilsa - The Loud Year/Chapter ${n}.mp3`)
    ], 'Morrow Ilsa - Tales')
    expect(bookOf(fs, 'Loud')).toMatchObject({ book: 'The Loud Year', author: 'Ilsa Morrow' })
  })
  it('a book genre named with a word of music is no music', () => {
    const fs = mark([['Ilsa Morrow/Lantern/03 - Glass Tide (Radio Play)/03 - Glass Tide (Radio Play).mp3', { l: 40e6, x: { genre: 'Soap Opera', artist: 'Ilsa Morrow' } }],
      ...['01 - Ash', '02 - Salt'].map(t => [`Ilsa Morrow/Lantern/${t}/${t}.m4b`, { l: 300e6 }])])
    expect(new Set(fs.map(f => f.m.type))).toEqual(new Set(['chapter']))
  })
  it('an album tag that is "Author: Title" names the title only', () => {
    const fs = mark(range(4).map(n => [`Lark Penn - Iron Sea/${n}.mp3`, { x: { album: 'Lark Penn: The Iron Sea', artist: 'Lark Penn', dur: 3000 } }]))
    expect(fs[0].m).toMatchObject({ author: 'Lark Penn', book: 'The Iron Sea' })
  })
})

describe('filing: what a book is called', () => {
  it('"(Saga II) Title" and "Saga II: Title" beside its siblings name the series and its number', () => {
    expect(parseBookName('Mara Vell - (The Ember Gate II) The Salt Road')).toEqual({ author: 'Mara Vell', series: 'The Ember Gate', seriesIndex: 2, title: 'The Salt Road' })
    expect(parseBookName('(Ember Gate 4) Glass Tide')).toEqual({ series: 'Ember Gate', seriesIndex: 4, title: 'Glass Tide' })
    // a title of its own in brackets is left alone
    expect(parseBookName('Mara Vell - (Untold) The Salt Road')).toMatchObject({ title: '(Untold) The Salt Road' })
    const disc = (book, n, album) => [`Mara Vell Ember Gate Box/Mara Vell - Ember Gate ${book} disk ${n}.mp3`, { x: { album, artist: 'Mara Vell' } }]
    const fs = mark([1, 2, 3].flatMap(n => [disc(1, n, 'The Ember Gate I: The Ash Road'), disc(2, n, 'The Ember Gate II: The Salt Road')]), 'Mara Vell Ember Gate Box Unabridged')
    expect(bookOf(fs, 'Gate 1 disk')).toMatchObject({ book: 'The Ash Road', series: 'The Ember Gate', seriesIndex: 1 })
    expect(bookOf(fs, 'Gate 2 disk')).toMatchObject({ book: 'The Salt Road', series: 'The Ember Gate', seriesIndex: 2 })
    // one book alone keeps its whole title: nothing beside it says the first part is a series
    const lone = mark(range(3).map(n => [`Box/${n}.mp3`, { x: { album: 'Orbit IV: Return', artist: 'Mara Vell', dur: 3000 } }]))
    expect(lone[0].m.book).toBe('Orbit IV: Return')
  })
  it('release words are not the title: "Unb", "(digital)", "64K by chapter", ": A Novel"', () => {
    expect(parseBookName('Ilsa Morrow - The Quiet Year - Unb (digital)')).toEqual({ author: 'Ilsa Morrow', title: 'The Quiet Year' })
    expect(parseBookName('Ilsa Morrow - The Quiet Year (2012) 64K by chapter')).toEqual({ author: 'Ilsa Morrow', title: 'The Quiet Year', year: 2012 })
    expect(parseBookName('The Quiet Year: A Novel')).toEqual({ title: 'The Quiet Year' })
    expect(parseBookName('Ilsa Morrow - Digital Ghosts')).toEqual({ author: 'Ilsa Morrow', title: 'Digital Ghosts' })
    expect(parseBookName('A Novel Idea')).toEqual({ title: 'A Novel Idea' })
  })
  it('a reader in brackets beside a bit rate, and a part in brackets after the title, are not the title', () => {
    expect(parseBookName('2015 - The Fifth Lamp (Odo Brant) (64kbps)')).toEqual({ year: 2015, title: 'The Fifth Lamp', narrator: 'Odo Brant', kbps: 64 })
    expect(parseBookName('1999 - The Tin Factory (Lark) 64 20.45.08 {577mb}')).toEqual({ year: 1999, title: 'The Tin Factory', narrator: 'Lark', kbps: 64, dur: 74708 })
    expect(parseBookName('Morrow Ilsa - The Quiet Year - (Lantern Tales -  Day 2) (Odo Brant) - 2011 (128kb)')).toEqual({ author: 'Morrow Ilsa', title: 'The Quiet Year', narrator: 'Odo Brant', year: 2011 })
    expect(parseBookName('2011 - Glass Tide(Odo Brant and others) – (128 kbps)')).toEqual({ year: 2011, title: 'Glass Tide', narrator: 'Odo Brant and others', kbps: 128 })
    // a dash inside brackets does not split the name
    expect(parseBookName('Ilsa Morrow - The Quiet Year (Lantern - Two)')).toEqual({ author: 'Ilsa Morrow', title: 'The Quiet Year (Lantern - Two)' })
    // a title that is only a year stays a title
    expect(parseBookName('Lena Ash - 2731')).toEqual({ author: 'Lena Ash', title: '2731' })
    // a year or a release word beside the bit rate is no reader
    expect(parseBookName('Ilsa Morrow - Copper Dawn (2012) (64kbps)')).toMatchObject({ author: 'Ilsa Morrow', title: 'Copper Dawn', year: 2012 })
    expect(parseBookName('Ilsa Morrow - Copper Dawn (2012) (64kbps)').narrator).toBeUndefined()
    expect(parseBookName('Ilsa Morrow - Copper Dawn (Unabridged) (64kbps)').narrator).toBeUndefined()
    // a year last after a year first is not the title either
    expect(parseBookName('2011 - Ilsa Morrow - Copper Dawn - 2012')).toEqual({ year: 2011, author: 'Ilsa Morrow', title: 'Copper Dawn' })
    // one bracketed part alone after the title may be its subtitle: kept, and no reader
    expect(parseBookName('Ilsa Morrow - Copper Dawn - (The Second Lantern)')).toEqual({ author: 'Ilsa Morrow', title: 'Copper Dawn - (The Second Lantern)' })
  })
  it('books numbered "0 Title", "1 Title" side by side keep only their titles', () => {
    const fs = mark([
      ...range(3).map(n => `Lantern Saga Box audiobook 12 CD/0 The Small Road/S01-${n} Part.mp3`),
      ...range(3).map(n => `Lantern Saga Box audiobook 12 CD/1 The Long Road/L01-${n} Part.mp3`),
      ...range(3).map(n => `Lantern Saga Box audiobook 12 CD/2 The Last Road/L02-${n} Part.mp3`)
    ])
    expect(['Small', 'Long', 'Last'].map(w => bookOf(fs, w).book)).toEqual(['The Small Road', 'The Long Road', 'The Last Road'])
    // one numbered title alone is a title ("2 Rivers")
    const one = mark(range(3).map(n => `Lena Ash audiobook/2 Rivers/${n}.mp3`))
    expect(one[0].m.book).toBe('2 Rivers')
  })
  it('an album tag that names only the series ("Saga Book 1") is no title: the folder names the book', () => {
    const files = range(20).map(n => `Morrow Ilsa - Tales (Odo Brant)/Morrow Ilsa - The Quiet Year (128kb)/tide01_${n}.mp3`)
    const tagged = ['tide01_0a_intro', 'tide01_0b_prologue'].map((s, k) => [`Morrow Ilsa - Tales (Odo Brant)/Morrow Ilsa - The Quiet Year (128kb)/${s}.mp3`, { l: 2e6, x: { album: 'Lantern Tales Book 1', artist: 'Ilsa Morrow', track: k + 1 } }])
    const fs = mark([...tagged, ...files, `Morrow Ilsa - Tales (Odo Brant)/Morrow Ilsa - The Quiet Year (128kb)/tide01_93_epilogue.mp3`], 'Morrow Ilsa - Tales (Odo Brant) audiobook')
    expect(booksIn(fs)).toHaveLength(1)
    expect(fs[0].m).toMatchObject({ book: 'The Quiet Year', series: 'Lantern Tales', seriesIndex: 1, author: 'Ilsa Morrow' })
    expect(fs.at(-1).m.unsure).toBeUndefined()
  })
})

describe('filing: which files are one book', () => {
  it('a file numbered twice ("01 - Title Part 1") is a piece of the same book as "02 - Title Part 2"', () => {
    expect(pieceName('01 - The Long Night Part 1.mp3').key).toBe(pieceName('02 - The Long Night Part 2.mp3').key)
    expect(pieceName('Lena Ash - Glass Tide Disc 01 - AudioTrack 01.mp3').key).toBe(pieceName('Lena Ash - Glass Tide Disc 12 - AudioTrack 07.mp3').key)
    const fs = mark([1, 2, 3].map(n => [`Lena Ash/Series - Night/03 - The Long Night/0${n} - The Long Night Part ${n}.mp3`, { l: 200e6 }]), 'Lena Ash')
    expect(booksIn(fs)).toHaveLength(1)
    expect(fs[0].m).toMatchObject({ book: 'The Long Night', author: 'Lena Ash', seriesIndex: 3 })
  })
  it('a ripper\'s discs of "AudioTrack" files are one book', () => {
    const fs = mark([1, 2, 3].flatMap(d => range(12).map(n => [`Lena Ash/2011 - Glass Tide/Lena Ash - Glass Tide Disc 0${d} - AudioTrack ${n}.mp3`, { l: 5e6 }])), 'Lena Ash')
    expect(booksIn(fs)).toHaveLength(1)
    expect(fs[0].m).toMatchObject({ type: 'chapter', book: 'Glass Tide', author: 'Lena Ash', year: 2011 })
  })
  it('a disc folder named after its book ("<book> Part 3") is part of it', () => {
    const top = 'Ilsa Morrow - Copper Dawn (Unabridged)'
    const fs = mark([...range(4).map(n => `${top}/${top} Part 1-2/Copper Dawn (Unabridged) - 0${n}.mp3`), ...range(4, 5).map(n => `${top}/${top} Part 3/Copper Dawn (Unabridged) - 0${n}.mp3`)])
    expect(booksIn(fs)).toHaveLength(1)
    expect(new Set(fs.map(f => f.m.unit)).size).toBe(1)
    expect(fs[0].m).toMatchObject({ book: 'Copper Dawn', author: 'Ilsa Morrow' })
    // played in the order of their part numbers, whatever the word before them
    const order = chapterOrder([`${top}/${top} CD 2/a.mp3`, `${top}/${top} Part 1/b.mp3`, `${top}/${top} Part 3/a.mp3`].map(p => ({ p })))
    expect(order.map(f => f.p.split('/')[1])).toEqual([`${top} Part 1`, `${top} CD 2`, `${top} Part 3`])
  })
  it('numbered part folders that name the book in their tags are one book, with its loose notes', () => {
    const tag = { album: 'Verge', artist: 'Ilsa Morrow', genre: 'Science Fiction', dur: 1500 }
    const fs = mark([
      ...['01 Arrival', '02 Descent', '03 Harbor'].flatMap(d => range(4).map((n, k) => [`Verge/${d}/${n} Chapter Name ${n}.mp3`, { l: 9e6, x: k ? undefined : tag }])),
      ...range(2).map(n => `Verge/12 Coda/${n} Last Words.mp3`),
      ...range(3).map(n => `Verge/Appendix/${n} A Proof.mp3`),
      'Verge/Note to the Listener.mp3'
    ], 'Verge')
    expect(booksIn(fs)).toHaveLength(1)
    expect(new Set(fs.map(f => f.m.unit)).size).toBe(1)
    expect(fs[0].m).toMatchObject({ type: 'chapter', book: 'Verge', author: 'Ilsa Morrow' })
    expect(fs[0].m.series).toBeUndefined()
    for (const f of fs) expect(f.m.unsure).toBeUndefined()
  })
  it('folders whose tags name other books, or that each hold a whole book, stay books of their own', () => {
    const a = mark(['01 One', '02 Two'].flatMap(d => range(3).map((n, k) => [`Saga/${d}/${n}.mp3`, { l: 100e6, x: k ? undefined : { album: 'Saga', artist: 'Lena Ash' } }])))
    expect(new Set(a.map(f => f.m.unit)).size).toBe(2) // 300 MB each: whole books, not parts of one
    const b = mark(['01 One', '02 Two'].flatMap(d => range(3).map((n, k) => [`Saga/${d}/${n}.mp3`, { l: 40e6, x: k ? undefined : { album: d.slice(3), artist: 'Lena Ash' } }])))
    expect(booksIn(b)).toHaveLength(2)
    // two whole readings tagged as the book, in folders named after their readers, are two recordings
    const c = mark(['Alice Able', 'Bob Baker'].map(r => [`Mara Vell/Glass Tide/${r}/Glass Tide.mp3`, { l: 180e6, x: { album: 'Glass Tide', artist: 'Mara Vell' } }]), 'Mara Vell')
    expect(new Set(c.map(f => f.m.unit)).size).toBe(2)
  })
  it('a folder of 20 and more bare-numbered big pieces is a book only with a sign of its own: lengths read', () => {
    // three lengths read that are a book's pieces
    const read = mark(range(24).map((n, k) => [`Lena Ash/The Wells 02 - The Well King/${n}.mp3`, { l: 18e6, x: k < 3 ? { dur: 1100 } : undefined }]), 'Lena Ash')
    expect(bookOf(read, 'Well King')).toMatchObject({ type: 'chapter', book: 'The Well King', author: 'Lena Ash' })
    // a book beside it, in the same author's folder, says nothing of it
    const fs = mark([
      ...range(24).map(n => [`Lena Ash/The Wells 02 - The Well King/${n}.mp3`, { l: 18e6 }]),
      ...range(22).map(n => [`Lena Ash/The Wells 03 - The Well Queen/${n}.mp3`, { l: 16e6 }]),
      ['Lena Ash/The Wells 01 - The Well/The Well.m4b', { l: 300e6 }]
    ], 'Lena Ash')
    expect(bookOf(fs, 'Well King').type).toBe('track')
    expect(bookOf(fs, 'Well Queen').type).toBe('track')
    // the shape of its names is no sign: music, as before
    const alone = mark([
      ...range(24).map(n => [`Lena Ash/The Wells 02 - The Well King/${n}.mp3`, { l: 18e6, x: n === '01' ? { album: 'The Well King', dur: 400 } : undefined }]),
      ...['The Girl in the Well', 'The Dry Well'].map(t => [`Lena Ash/The Wells Stories/The Wells - ${t}.mp3`, { l: 9e6 }])
    ], 'Lena Ash')
    expect(new Set(alone.map(f => f.m.type))).toEqual(new Set(['track']))
    // an album of bare-numbered songs stays music
    const album = mark(range(14).map(n => [`Band/Album/${n}.mp3`, { l: 11e6 }]))
    expect(new Set(album.map(f => f.m.type))).toEqual(new Set(['track']))
    const big = mark(range(16).map(n => [`Band/Live/${n}.mp3`, { l: 14e6 }]))
    expect(new Set(big.map(f => f.m.type))).toEqual(new Set(['track']))
  })
})

describe('filing: one book across torrents', () => {
  const book = (dir, title, extra = {}) => entry([1, 2, 3].map(n => [`${dir}/0${n}.mp3`, 30e6]), { n: dir + ' audiobook', ...extra, ov: Object.fromEntries([0, 1, 2].map(i => [i, { type: 'chapter', title, author: 'Mara Vell', ...extra.ov }])) })
  it('two recordings the user matched with the same work are one book', () => {
    const a = book('A', 'The Saltmarsh', { ov: { pick: 'book:OL123W' } })
    const b = book('B', 'The Salt Marsh', { ov: { pick: 'book:OL123W' } })
    const c = book('C', 'The Salt Marshes', { ov: { pick: 'book:OL999W' } })
    const cat = build([a, b, c])
    expect(cat.books).toHaveLength(2)
    expect(cat.books.find(x => x.versions.length === 2).refs).toHaveLength(6)
    // the page open on a book that was joined to another still finds it
    const ids = build([a, book('B', 'The Salt Marsh')]).books.map(x => x.id)
    const joined = cat.books.find(x => x.versions.length === 2)
    for (const id of ids) expect(find(cat, 'book', id)).toBe(joined)
  })
  it('a book titled with its series and number is that numbered book of the series', () => {
    const a = book('A', 'The Ember Gate IV - Glass Tide')
    const b = book('B', 'Glass Tide', { ov: { series: 'The Ember Gate', seriesIndex: 4 } })
    const c = book('C', 'The Ember Gate V - Glass Tide')
    const cat = build([a, b, c])
    expect(cat.books).toHaveLength(2)
    expect(cat.books.find(x => x.versions.length === 2)).toBeTruthy()
    // not when the user matched them with two different works
    const d = book('D', 'The Ember Gate IV - Glass Tide', { ov: { pick: 'book:OL999W' } })
    const e = book('E', 'Glass Tide', { ov: { series: 'The Ember Gate', seriesIndex: 4, pick: 'book:OL123W' } })
    expect(build([d, e]).books).toHaveLength(2)
    const f = book('F', 'Glass Tide', { ov: { series: 'The Ember Gate', seriesIndex: 4, pick: 'book:OL999W' } })
    expect(build([d, f]).books).toHaveLength(1)
  })
})

describe('filing: what the rules above must not catch', () => {
  const types = fs => new Set(fs.map(f => f.m.type))
  it('a live album of 20 and more bare-numbered songs stays music, and does not make its neighbours books', () => {
    expect(types(mark(range(22).map(n => [`Odo Brant/Live at the Harbor/${n}.mp3`, { l: 13e6 }])))).toEqual(new Set(['track']))
    // lengths read that are a song's
    expect(types(mark(range(22).map((n, k) => [`Odo Brant/Live at the Harbor/${n}.mp3`, { l: 13e6, x: k < 3 ? { dur: 320 } : undefined }])))).toEqual(new Set(['track']))
    const fs = mark([
      ...range(22).map(n => [`Odo Brant/Live 1999/${n}.mp3`, { l: 13e6 }]),
      ...range(24).map(n => [`Odo Brant/Live 2000/${n}.mp3`, { l: 13e6 }]),
      ...range(12).map(n => [`Odo Brant/Studio Album/${n} - Song ${n}.mp3`, { l: 9e6 }])
    ], 'Odo Brant')
    expect(types(fs)).toEqual(new Set(['track']))
    // pieces that are a book by their lengths read, but its neighbours are not books for that
    const wells = mark([
      ...range(24).map((n, k) => [`Lena Ash/The Wells 02 - The Well King/${n}.mp3`, { l: 18e6, x: k < 3 ? { dur: 1000 } : undefined }]),
      ...range(22).map(n => [`Lena Ash/The Wells 03 - The Well Queen/${n}.mp3`, { l: 16e6 }]),
      ...['The Girl in the Well', 'The Dry Well'].map(t => [`Lena Ash/The Wells Stories/The Wells - ${t}.mp3`, { l: 9e6 }])
    ], 'Lena Ash')
    expect(bookOf(wells, 'Well King').type).toBe('chapter')
    expect(bookOf(wells, 'Stories').type).toBe('track')
  })
  it('two books in one folder stay two when only one of them is tagged', () => {
    const fs = mark([
      ...range(12).map(n => [`Mara Vell Audiobooks/Mara Vell/Glass Road ${n}.mp3`, { x: { album: 'Glass Road', artist: 'Mara Vell' } }]),
      ...range(12).map(n => `Mara Vell Audiobooks/Mara Vell/Salt Road ${n}.mp3`)
    ], 'Mara Vell Audiobooks')
    expect(booksIn(fs)).toHaveLength(2)
    expect(bookOf(fs, 'Salt Road')).toMatchObject({ book: 'Salt Road', author: 'Mara Vell' })
  })
  it('numbered folders that may each be a book are not parts of one', () => {
    const tag = { album: 'Verge', artist: 'Ilsa Morrow' }
    const a = mark(['01 Arrival', '02 Descent', '03 Coda'].flatMap(d => range(10).map(n => [`Verge/${d}/${n}.mp3`, { l: 15e6, x: tag }])), 'Verge audiobooks')
    // three recordings, not one of 30 chapters (their tags all say "Verge", so they share a name)
    expect(new Set(a.map(f => f.m.unit)).size).toBe(3)
    const b = mark(['Book 1 - Arrival', 'Book 2 - Descent', 'Book 3 - Coda', 'Book 4 - Rest'].flatMap(d => range(4).map(n => [`Ilsa Morrow - Verge/${d}/${n}.mp3`, { l: 9e6, x: tag }])), 'Ilsa Morrow - Verge audiobooks')
    expect(new Set(b.map(f => f.m.unit)).size).toBe(4)
  })
  it('a reader is a person\'s name: no subtitle, edition word, count, number or country', () => {
    for (const s of ['(The Second Journey) (64kbps)', '(Remastered) (64kbps)', '(Excerpt) (128k)', '(2CD) (64k)', '(Dramatised) (64kbps)', '(US) 64 10.20.30', '(Part One) (Part Two)', '(Rock and others)']) {
      expect(parseBookName(`Ilsa Morrow - Copper Dawn ${s}`).narrator, s).toBeUndefined()
    }
    expect(parseBookName('Ilsa Morrow - Copper Dawn - (Ember Saga) (Book One)')).toEqual({ author: 'Ilsa Morrow', title: 'Copper Dawn', series: 'Ember Saga', seriesIndex: 1 })
    // still a reader
    expect(parseBookName('Copper Dawn (Lark) 64 20.45.08').narrator).toBe('Lark')
    expect(parseBookName('1999 - Copper Dawn (Q) 64k 20.44.42 {571mb}').narrator).toBe('Q')
    expect(parseBookName('Copper Dawn (Odo van Brant) (64kbps)').narrator).toBe('Odo van Brant')
  })
  it('a number in front of a title is a shelf place only when the shelf counts 0 or 1, 2, 3 …', () => {
    const fs = mark([
      ...range(3).map(n => `audiobooks/7 Lamps of Glass Road/${n} - Chapter.mp3`),
      ...range(3).map(n => `audiobooks/4 Salt Roads/${n} - Chapter.mp3`)
    ], 'audiobooks')
    expect([bookOf(fs, 'Lamps').book, bookOf(fs, 'Salt Roads').book]).toEqual(['7 Lamps of Glass Road', '4 Salt Roads'])
  })
  it('a title with a number in it is no numbered series', () => {
    expect(parseBookName('Harbor 451 - Mara Vell - Odo Brant')).toMatchObject({ author: 'Harbor 451', title: 'Mara Vell - Odo Brant' })
    expect(parseBookName('Lantern 22 - Mara Vell - Odo Brant').series).toBeUndefined()
    expect(parseBookName('Lena Ash 01 - Salt Road')).toEqual({ author: 'Lena Ash 01', title: 'Salt Road' })
  })
  it('release words are taken off only where a ripper puts them', () => {
    expect(parseBookName('Ilsa Morrow - Chaptered Lives').title).toBe('Chaptered Lives')
    expect(parseBookName('Ilsa Morrow - Lost by Chapters').title).toBe('Lost by Chapters')
    expect(parseBookName('Ilsa Morrow - The Unb Ranch').title).toBe('The Unb Ranch')
    expect(parseBookName('Ilsa Morrow - Glass Tide (Odo Brant) chaptered').title).toBe('Glass Tide (Odo Brant)')
  })
  it('a bracket in front that counts discs or names a king is no series; "Part I of Book II" neither', () => {
    expect(parseBookName('(Disc II) Glass Tide').series).toBeUndefined()
    expect(parseBookName('(Act II) Glass Tide').series).toBeUndefined()
    expect(parseBookName('(Henry V) Glass Tide').series).toBeUndefined()
    expect(parseBookName('Glass Tide Part I of Book II').series).toBeUndefined()
  })
  it('two recordings matched with one work stay apart when their readers differ', () => {
    const rec = (dir, title, narrator) => entry([1, 2, 3].map(n => [`${dir}/0${n}.mp3`, 30e6]), { n: dir + ' audiobook', ov: Object.fromEntries([0, 1, 2].map(i => [i, { type: 'chapter', title, author: 'Mara Vell', narrator, pick: 'book:OL5W' }])) })
    expect(build([rec('A', 'Glass Tide', 'Odo Brant'), rec('B', 'The Glass Tide', 'Full Cast and others')]).books).toHaveLength(2)
    expect(build([rec('A', 'Glass Tide', 'Odo Brant'), rec('B', 'The Glass Tide', 'Odo Brant')]).books).toHaveLength(1)
    // a reader known on one side only is no difference
    expect(build([rec('A', 'Glass Tide', 'Odo Brant'), rec('B', 'The Glass Tide')]).books).toHaveLength(1)
  })
})

describe('filing: second review', () => {
  it('a reader with initials is a reader', () => {
    expect(parseBookName('Ilsa Morrow - Copper Dawn (A. J. Brant) (64kbps)')).toMatchObject({ title: 'Copper Dawn', narrator: 'A. J. Brant' })
  })
  it('titles that start with a number keep it when their parts are numbered', () => {
    expect(pieceName('7 Days Part 1.mp3').key).not.toBe(pieceName('30 Days Part 1.mp3').key)
    const fs = mark(['7 Days', '30 Days'].flatMap(t => [1, 2, 3].map(n => `Lena Ash/${t} Part ${n}.mp3`)), 'Lena Ash audiobooks')
    expect(new Set(fs.map(f => f.m.unit)).size).toBe(2)
  })
  it('a tagged appendix folder beside numbered part folders stays in the book', () => {
    const tag = { album: 'Verge', artist: 'Ilsa Morrow', genre: 'Science Fiction', dur: 1500 }
    const fs = mark([
      ...['01 Arrival', '02 Descent', '03 Harbor'].flatMap(d => range(4).map((n, k) => [`Verge/${d}/${n} Chapter Name ${n}.mp3`, { l: 9e6, x: k ? undefined : tag }])),
      ...range(2).map(n => `Verge/12 Coda/${n} Last Words.mp3`),
      ...range(3).map((n, k) => [`Verge/Appendix/${n} A Proof.mp3`, { x: k ? undefined : tag }])
    ], 'Verge')
    expect(booksIn(fs)).toHaveLength(1)
    expect(new Set(fs.map(f => f.m.unit)).size).toBe(1)
  })
  it('an artist tag "Author CD 2" names the author', () => {
    const fs = mark(range(4).map(n => [`Box/Glass Tide/${n}.mp3`, { x: { artist: 'Mara Vell CD 2', album: 'Glass Tide', genre: 'Audiobook' } }]))
    expect(fs[0].m.author).toBe('Mara Vell')
  })
  it('readers keep recordings of one work apart however many there are, by pick or by series name', () => {
    const rec = (dir, title, narrator, ov = {}) => entry([1, 2, 3].map(n => [`${dir}/0${n}.mp3`, 30e6]), { n: dir + ' audiobook', ov: Object.fromEntries([0, 1, 2].map(i => [i, { type: 'chapter', title, author: 'Mara Vell', pick: 'book:OL5W', ...(narrator ? { narrator } : {}), ...ov }])) })
    expect(build([rec('A', 'A Tide', 'Odo Brant'), rec('B', 'B Tide', 'Full Cast and others'), rec('C', 'C Tide', 'Full Cast and others')]).books).toHaveLength(2)
    expect(build([rec('A', 'A Tide'), rec('B', 'B Tide', 'Odo Brant'), rec('C', 'C Tide', 'Full Cast and others')]).books).toHaveLength(2)
    expect(build([rec('A', 'The Ember Gate IV - Glass Tide', 'Odo Brant'), rec('B', 'Glass Tide', 'Full Cast and others', { series: 'The Ember Gate', seriesIndex: 4 })]).books).toHaveLength(2)
    expect(build([rec('A', 'The Ember Gate IV - Glass Tide', 'Odo Brant'), rec('B', 'Glass Tide', undefined, { series: 'The Ember Gate', seriesIndex: 4 })]).books).toHaveLength(1)
  })
})

// Peeks read the first file of each folder first: most folders have one tagged file and the rest unread.
describe('filing: one file read per folder', () => {
  const types = fs => new Set(fs.map(f => f.m.type))
  const firstRead = (paths, x, l = 30e6) => {
    const seen = new Set()
    return paths.map(p => { const d = p.slice(0, p.lastIndexOf('/')); const read = !seen.has(d); seen.add(d); return [p, { l, x: read ? x : undefined }] })
  }
  it('two books in one folder stay two when only the first file is tagged', () => {
    const fs = mark(firstRead([...range(12).map(n => `Mara Vell/Glass Road ${n}.mp3`), ...range(12).map(n => `Mara Vell/Salt Road ${n}.mp3`)], { album: 'Glass Road', artist: 'Mara Vell' }), 'Mara Vell audiobooks')
    expect(booksIn(fs)).toHaveLength(2)
    // a titled intro tagged, numbered pieces of the same name unread: one book
    const one = mark([['Lark/tide01_0a_intro.mp3', { x: { album: 'Lantern Tales Book 1', artist: 'Lark Penn' } }], ...range(20).map(n => `Lark/tide01_${n}.mp3`), 'Lark/tide01_93_epilogue.mp3'], 'Lark Penn audiobooks')
    expect(booksIn(one)).toHaveLength(1)
  })
  it('a live show or classical movements read one at a time stay music', () => {
    const show = 'Odo Brant - 1977-05-08 Harbor Hall'
    expect(types(mark(firstRead(range(22).map(n => `${show}/${n}.mp3`), { album: 'Harbor Hall', artist: 'Odo Brant', dur: 570 }, 12.5e6)))).toEqual(new Set(['track']))
    expect(types(mark(firstRead(['d1', 'd2', 'd3'].flatMap(d => range(8).map(n => `${show}/${d}/${n}.mp3`)), { album: 'Harbor Hall', artist: 'Odo Brant', dur: 540 }, 12.5e6)))).toEqual(new Set(['track']))
    expect(types(mark(range(22).map(n => [`${show}/${n}.mp3`, { l: 12.5e6, x: { dur: 530 } }])))).toEqual(new Set(['track']))
    expect(types(mark(range(25).map(n => [`Lena Ash - Quartets/${n}.mp3`, { l: 14e6, x: { dur: 600 } }])))).toEqual(new Set(['track']))
    // pieces read as long as a book's
    expect(types(mark(range(22).map(n => [`Lena Ash - Glass Tide/${n}.mp3`, { l: 14e6, x: { dur: 1800 } }])))).toEqual(new Set(['chapter']))
  })
  it('a volume, an anthology or a mix series is no numbered book', () => {
    for (const dir of ['Odo Brant - Anthology Vol. 2', 'Greatest Hits (Volume 2)', 'DJ Odo - Mix Series 04 - Summer', 'Various/Club Anthems Volume 3']) {
      expect(types(mark(range(22).map(n => [`${dir}/${n}.mp3`, { l: 14e6 }]))), dir).toEqual(new Set(['track']))
    }
    expect(types(mark(range(22).map((n, k) => [`Lena Ash/The Wells 02 - The Well King/${n}.mp3`, { l: 16e6, x: k < 3 ? { dur: 1000 } : undefined }])))).toEqual(new Set(['chapter']))
  })
  it('a publisher, a ripper or a release word is no reader', () => {
    for (const s of ['(Graphic Audio) (64kbps)', '(Blackstone Audio) (64kbps)', '(Brilliance Audio) (64kbps)', '(Tantor Media) (64kbps)', '(Ripped By Odo) (64kbps)', '(Ripped) 64k 10.20.30', '(Chaptered) 64k 10.20.30', '(Audible) 64k 10.20.30']) {
      expect(parseBookName(`Ilsa Morrow - Copper Dawn ${s}`).narrator, s).toBeUndefined()
    }
  })
  it('readers the ripper\'s form always gave are kept', () => {
    const reads = s => parseBookName(`1999 - Copper Dawn ${s}`).narrator
    expect(reads('(odo brant) 64k 10.20.30')).toBe('odo brant')
    expect(reads('(OB) 64k 10.20.30')).toBe('OB')
    expect(reads('(Odo Day) (64kbps)')).toBe('Odo Day')
    expect(reads('(Adam Second) (64kbps)')).toBe('Adam Second')
    expect(reads('(Lars Part) (64kbps)')).toBe('Lars Part')
    expect(reads('(Odo Brant and Cast) 64k 10.20.30')).toBe('Odo Brant and Cast')
    expect(reads('(Odo Brant & Lark Penn) (64kbps)')).toBe('Odo Brant & Lark Penn')
    expect(reads('(US) 64k 10.20.30')).toBeUndefined()
  })
  it('two books numbered alike keep apart: "1. Kings Part 1" is not "2. Kings Part 1"', () => {
    const fs = mark([1, 2].flatMap(b => [1, 2, 3].map(n => `Lena Ash audiobooks/${b}. Kings Part ${n}.mp3`)), 'Lena Ash audiobooks')
    expect(new Set(fs.map(f => f.m.unit)).size).toBe(2)
    const zero = mark([1, 2].flatMap(b => [1, 2, 3].map(n => `Lena Ash audiobooks/0${b} Glass Road 0${n}.mp3`)), 'Lena Ash audiobooks')
    expect(new Set(zero.map(f => f.m.unit)).size).toBe(2)
    // numbered together, one book
    const long = mark([1, 2, 3].map(n => [`Lena Ash/0${n} - The Long Night Part ${n}.mp3`, { l: 200e6 }]), 'Lena Ash')
    expect(new Set(long.map(f => f.m.bookId)).size).toBe(1)
  })
  it('a single-digit title with two names after it is no series', () => {
    expect(parseBookName('Voyage 2 - Lena Ash - Odo Brant').series).toBeUndefined()
  })
})

describe('filing: third review', () => {
  it('a title that only begins like a tagged one is another book; an intro or epilogue is not', () => {
    const fs = mark([...[1, 2, 3].map(n => [`Mara Vell/Glass Road 0${n}.mp3`, { x: { album: 'Glass Road', artist: 'Mara Vell' } }]), ...[1, 2, 3].map(n => `Mara Vell/Glass Road Return 0${n}.mp3`)], 'Mara Vell audiobooks')
    expect(booksIn(fs)).toHaveLength(2)
  })
  it('"1-Kings", "2-Kings" side by side keep their numbers: two books', () => {
    const fs = mark([1, 2].flatMap(b => [1, 2, 3].map(n => `Lena Ash audiobooks/${b}-Kings Part ${n}.mp3`)), 'Lena Ash audiobooks')
    expect(booksIn(fs)).toHaveLength(2)
  })
  it('a whole reading in a reader-named folder beside numbered parts is no part', () => {
    const tag = { album: 'Glass Tide', artist: 'Mara Vell' }
    const fs = mark([
      ...['01 Arrival', '02 Descent', '03 Harbor', '04 Coda'].flatMap(d => range(3).map(n => [`Glass Tide/${d}/${n}.mp3`, { l: 7e6, x: tag }])),
      ['Glass Tide/Alice Able/Glass Tide.mp3', { l: 100e6, x: { ...tag, dur: 14400 } }]
    ], 'Glass Tide audiobook')
    expect(new Set(fs.map(f => f.m.unit)).size).toBe(2)
  })
  it('which book a joined book is called after does not hang on the order the torrents were opened', () => {
    const rec = (dir, title, narrator, ov = {}) => entry([1, 2, 3].map(n => [`${dir}/0${n}.mp3`, 30e6]), { n: dir + ' audiobook', ov: Object.fromEntries([0, 1, 2].map(i => [i, { type: 'chapter', title, author: 'Mara Vell', ...(narrator ? { narrator } : {}), ...ov }])) })
    const a = rec('A', 'The Ember Gate IV - Glass Tide', 'Odo Brant')
    const b = rec('B', 'The Ember Gate 4 - Glass Tide', 'Full Cast and others')
    const c = rec('C', 'Glass Tide', undefined, { series: 'The Ember Gate', seriesIndex: 4 })
    const ids = cats => cats.books.map(x => x.id).sort()
    expect(ids(build([a, b, c]))).toEqual(ids(build([c, b, a])))
    expect(ids(build([b, a, c]))).toEqual(ids(build([a, b, c])))
  })
})

describe('filing: fourth review', () => {
  const types = fs => new Set(fs.map(f => f.m.type))
  const first = (files, x) => files.map(([p, o], i) => [p, { ...o, x: i ? undefined : x }])
  it('tracks named "NN - Word N" are songs, not a book\'s pieces', () => {
    const arias = ['01 - Aria.mp3', ...range(30).map((n, i) => `${String(i + 2).padStart(2, '0')} - Variation ${i + 1}.mp3`), '32 - Aria Again.mp3'].map(f => [`Odo Brant - Aria Set/${f}`, { l: 4e6 }])
    expect(types(mark(arias, 'Odo Brant - Aria Set'))).toEqual(new Set(['track']))
    expect(types(mark(first(arias, { album: 'Aria Set', artist: 'Odo Brant', dur: 240 }), 'Odo Brant - Aria Set'))).toEqual(new Set(['track']))
    for (const [dir, word, n, l] of [['Lark Penn - Symphony No 5', 'Movement', 6, 15e6], ['Band - ( )', 'Untitled', 8, 20e6], ['Band - Live 1999', 'Jam', 10, 15e6]]) {
      expect(types(mark(range(n).map(k => [`${dir}/${k} - ${word} ${+k}.mp3`, { l }]), dir)), dir).toEqual(new Set(['track']))
    }
    const casts = range(10).map(k => [`Some Talk/${k} - Episode ${+k}.mp3`, { l: 25e6 }])
    expect(types(mark(first(casts, { album: 'Some Talk', artist: 'Host', genre: 'Podcast', dur: 1500 }), 'Some Talk'))).toEqual(new Set(['track']))
    // a part word before the number: still one book
    expect(pieceName('01 - The Long Night Part 1.mp3').key).toBe(pieceName('02 - The Long Night Part 2.mp3').key)
  })
  it('"Book Two of Three" is no series called "Three"', () => {
    expect(parseBookName('Lena Ash - Glass Tide Book Two of Three').series).not.toBe('Three')
    expect(parseBookName('Salt Saga Book One of the Trilogy').series).not.toBe('Trilogy')
    expect(parseBookName('Lena Ash - Glass Tide Part One of Two').series).toBeUndefined()
    const box = mark(['One', 'Two', 'Three'].flatMap(w => range(6).map(n => [`Lena Ash - Salt Saga/Salt Saga Book ${w} of Three/${n}.mp3`, { l: 40e6 }])), 'Lena Ash - Salt Saga')
    expect(booksIn(box)).toHaveLength(3)
    expect(bookOf(box, 'Book Two')).toMatchObject({ series: 'Salt Saga', seriesIndex: 2 })
    const m4bs = mark(['One', 'Two', 'Three'].map(w => [`Lena Ash/Salt Saga Book ${w} of the Trilogy.m4b`, { l: 300e6 }]), 'Lena Ash')
    expect(booksIn(m4bs)).toHaveLength(3)
    const split = mark(['One', 'Two'].flatMap(w => range(8).map(n => [`Lena Ash - Glass Tide Part ${w} of Two/${n} - Glass Tide.mp3`, { l: 30e6 }])), 'Lena Ash - Glass Tide')
    expect(new Set(split.map(f => f.m.series)).has('Two')).toBe(false)
  })
  it('a night of a tour or a season of a show is no numbered book', () => {
    expect(types(mark(first(range(24).map(n => [`Band - Tour 2019 - Night 02 - Harbor/${n}.mp3`, { l: 15e6 }]), { album: 'Night 02 Harbor', artist: 'Band', dur: 380 }), 'Band - Tour 2019'))).toEqual(new Set(['track']))
    expect(types(mark(range(22).map(n => [`Some Show - Season 02 - Cold Cases/${n}.mp3`, { l: 25e6 }]), 'Some Show'))).toEqual(new Set(['track']))
  })
  it('readers beside a running time: two or more joined by "&" or commas, or a full cast', () => {
    const reads = s => parseBookName(`Lena Ash - Glass Tide ${s}`).narrator
    expect(reads('(Odo Brant & Ann Lee) 64k 10.20.30')).toBe('Odo Brant & Ann Lee')
    expect(reads('(Odo Brant, Ann Lee & Cy Moor) 64k 10.20.30')).toBe('Odo Brant, Ann Lee & Cy Moor')
    // "A and B", "A, B, C" are as often a subtitle: no reader
    expect(reads('(Odo Brant and Ann Lee) 64k 10.20.30')).toBeUndefined()
    // a list by commas there, as rippers write it, still is
    expect(reads('(Odo Brant, Ann Lee, Cy Moor) 64k 10.20.30')).toBe('Odo Brant, Ann Lee, Cy Moor')
    expect(reads('(Brant,Lee) 56k 10.20.30')).toBe('Brant,Lee')
    // not beside a bit rate alone
    expect(parseBookName('Lena Ash - Glass Tide (Odo Brant, Ann Lee) (64kbps)').narrator).toBeUndefined()
    expect(reads('(Full Cast) 64k 10.20.30')).toBe('Full Cast')
    expect(parseBookName('Lena Ash - Glass Tide (Odo Brant & Ann Lee) (64kbps)')).toMatchObject({ narrator: 'Odo Brant & Ann Lee', kbps: 64 })
    const one = mark([['Lena Ash - Glass Tide (Odo Brant & Ann Lee) 64k 10.20.30.m4b', { l: 300e6 }]], 'Lena Ash - Glass Tide (Odo Brant & Ann Lee) 64k 10.20.30')
    expect(one[0].m.narrator).toBe('Odo Brant & Ann Lee')
  })
  it('"Lantern 1 - 01" and "Lantern 2 - 01" are two books', () => {
    expect(pieceName('Lantern 1 - 01.mp3').key).not.toBe(pieceName('Lantern 2 - 01.mp3').key)
    const fs = mark([1, 2].flatMap(b => range(10).map((n, i) => [`Lena Ash - Lantern/Lantern ${b} - ${n}.mp3`, { x: i ? undefined : { album: `Lantern ${b}`, artist: 'Lena Ash' } }])), 'Lena Ash - Lantern')
    expect(booksIn(fs)).toHaveLength(2)
    // "3 of 12", "3-12" still count the pieces
    expect(pieceName('Glass Tide 3 of 12.mp3').key).toBe(pieceName('Glass Tide 4 of 12.mp3').key)
    expect(pieceName('Glass Tide 3-12.mp3').key).toBe(pieceName('Glass Tide 4-12.mp3').key)
  })
  it('"Station 07 - Lena Ash": one word and a number, then a person, is no series', () => {
    expect(parseBookName('Station 07 - Lena Ash')).toEqual({ author: 'Station 07', title: 'Lena Ash' })
    expect(parseBookName('The Glass Lanterns 09 - Ember Falls')).toMatchObject({ series: 'The Glass Lanterns', seriesIndex: 9 })
  })
  it('a series named in brackets after the title, beside the reader, stays the series', () => {
    expect(parseBookName('Lena Ash - Glass Tide - (Salt Saga) (Odo Brant)')).toEqual({ author: 'Lena Ash', title: 'Glass Tide', series: 'Salt Saga', narrator: 'Odo Brant' })
  })
})

describe('filing: fifth review', () => {
  const rec = (dir, title, narrator, ov = {}, n = 3) => entry(range(n).map(k => [`${dir}/${k}.mp3`, 30e6]), { n: dir + ' audiobook', ov: Object.fromEntries(range(n).map((_, i) => [i, { type: 'chapter', title, author: 'Mara Vell', ...(narrator ? { narrator } : {}), ...ov }])) })
  it('co-authors before a numbered book of a series still name it', () => {
    const fs = mark([
      ...range(24).map((n, k) => [`Mara Vell & Lena Ash/Salt Cycle 02 - Ash Sword/${n}.mp3`, { l: 15e6, x: k < 3 ? { dur: 1000 } : undefined }])
    ])
    expect(bookOf(fs, 'Ash Sword')).toMatchObject({ type: 'chapter', author: 'Mara Vell & Lena Ash', series: 'Salt Cycle', seriesIndex: 2 })
  })
  it('"(Reader and others)" beside a running time is the reader', () => {
    expect(parseBookName('Lena Ash - Glass Tide (Odo Brant and others) 64k 10.20.30').narrator).toBe('Odo Brant and others')
  })
  it('"Saga Book Two of Three - Author": the author last', () => {
    expect(parseBookName('Salt Saga Book Two of Three - Lena Ash')).toMatchObject({ author: 'Lena Ash', title: 'Salt Saga Book Two of Three', series: 'Salt Saga', seriesIndex: 2 })
  })
  it('an untagged whole reading beside numbered parts stays out of them, and they stay one', () => {
    const tag = { album: 'Glass Tide', artist: 'Mara Vell' }
    const fs = mark([
      ...['01 Arrival', '02 Descent', '03 Harbor', '04 Coda'].flatMap(d => range(3).map(n => [`Glass Tide/${d}/${n}.mp3`, { l: 7e6, x: tag }])),
      ['Glass Tide/Alice Able/Glass Tide.mp3', { l: 100e6, x: { dur: 14400 } }]
    ], 'Glass Tide audiobook')
    expect(new Set(fs.map(f => f.m.unit)).size).toBe(2)
  })
  it('a set read by two readers joins neither reading of one of them', () => {
    const a = rec('A', 'A Tide', 'Odo Brant', { pick: 'book:OL5W' })
    const b = rec('B', 'B Tide', 'Full Cast and others', { pick: 'book:OL5W' })
    // one book (one title) in two recordings, one by each reader
    const d1 = rec('D1', 'D Tide', 'Odo Brant', { pick: 'book:OL5W' }, 4)
    const d2 = rec('D2', 'D Tide', 'Full Cast and others', { pick: 'book:OL5W' }, 4)
    expect(build([a, b, d1, d2]).books).toHaveLength(3)
  })
  it('"Saga 04 - Title" is book 4 of the series too, and any recording of a book may say so', () => {
    expect(build([rec('A', 'The Ember Gate 04 - Glass Tide'), rec('B', 'Glass Tide', null, { series: 'The Ember Gate', seriesIndex: 4 })]).books).toHaveLength(1)
    // the series said by the second recording of a book only
    const c = rec('C', 'Glass Tide')
    const e = rec('E', 'Glass Tide', null, { series: 'The Ember Gate', seriesIndex: 4 })
    expect(build([rec('A', 'The Ember Gate IV - Glass Tide'), c, e]).books).toHaveLength(1)
    expect(build([e, c, rec('A', 'The Ember Gate IV - Glass Tide')]).books).toHaveLength(1)
  })
})


describe('filing: a name\'s shape alone moves nothing from music to books', () => {
  const types = fs => new Set(fs.map(f => f.m.type))
  const first = { album: 'Harbor City', artist: 'Mara Vell', dur: 400 }
  // as a torrent arrives: nothing read, or only each folder's first file
  const states = { untagged: () => undefined, 'first file read': i => i ? undefined : first }
  it.each([
    'Mara Vell - Summer Tour 02 - Harbor City', 'Harbor Hall Live 02', 'Friday Night 02', 'Radio Show 02', 'Sessions 02',
    'Bootleg 02', 'Podcast 02', 'Ep 02', 'Act 02', 'Symphony 05 - Mara Vell', 'Opus 02 - Mara Vell',
    'Mara Vell - Harbor 02 - Encore Night', 'Mara Vell & Odo Brant - Harbor 02 - Live'
  ])('22 bare-numbered big files in "%s" stay music', dir => {
    for (const [state, x] of Object.entries(states)) {
      expect(types(mark(range(22).map((n, i) => [`${dir}/${n}.mp3`, { l: 15e6, x: x(i) }]))), state).toEqual(new Set(['track']))
    }
  })
  const R = (n, f) => Array.from({ length: n }, (_, i) => f(i + 1, String(i + 1).padStart(2, '0')))
  it.each([
    ['NN - Suite Part N', R(12, (n, p) => `${p} - Suite Part ${n}`), 14e6],
    ['NN - Harbor Suite, Pt. N', R(8, (n, p) => `${p} - Harbor Suite, Pt. ${n}`), 14e6],
    ['NN - Interlude (Part N)', R(8, (n, p) => `${p} - Interlude (Part ${n})`), 14e6],
    ['NN - Harbor Theme Part N', R(30, (n, p) => `${p} - Harbor Theme Part ${n}`), 5e6]
  ])('"%s" tracks stay music', (_, names, l) => {
    for (const [state, x] of Object.entries(states)) {
      expect(types(mark(names.map((t, i) => [`Mara Vell - Harbor OST/${t}.mp3`, { l, x: x(i) && { album: 'Harbor OST', artist: 'Mara Vell' } }]))), state).toEqual(new Set(['track']))
    }
  })
  it('the same shapes are a book with a sign of one', () => {
    const parts = R(6, (n, p) => `${p} - Tide Part ${n}`)
    expect(types(mark(parts.map(t => [`Mara Vell - Tide/${t}.mp3`, { l: 20e6 }])))).toEqual(new Set(['track']))
    // three lengths read that are a book's pieces
    const read = mark(parts.map((t, i) => [`Mara Vell - Tide/${t}.mp3`, { l: 20e6, x: i < 3 ? { dur: 1000 } : undefined }]))
    expect(new Set(read.map(f => f.m.bookId)).size).toBe(1)
    expect(types(read)).toEqual(new Set(['chapter']))
    // a book beside it in the author's folder is none
    const kin = mark([...parts.map(t => [`Mara Vell/Tide/${t}.mp3`, { l: 20e6 }]), ['Mara Vell/Glass Road/Glass Road.m4b', { l: 300e6 }]])
    expect(bookOf(kin, 'Tide Part 1').type).toBe('track')
    // a word that says so
    expect(types(mark(parts.map(t => [`Audiobooks/Mara Vell - Tide/${t}.mp3`, { l: 20e6 }])))).toEqual(new Set(['chapter']))
  })
  it('part folders join into one book only when one of them is a book on its own, or the whole has a sign', () => {
    const tag = { album: 'Verge', artist: 'Mara Vell' }
    const folders = (name, l) => [1, 2, 3, 4, 5].flatMap(d => range(12).map((n, i) => [`Mara Vell - Verge/0${d} Arrival/${name(n)}.mp3`, { l, x: i ? undefined : tag }]))
    // "01 - Song" pieces, as an album box's discs have: music, as each folder on its own is
    const songs = ['Open', 'Harbor', 'Salt', 'Ember', 'Frost', 'Grove', 'Iris', 'Juniper', 'Kestrel', 'Lumen', 'Moss', 'Nadir']
    expect(types(mark(folders(n => `${n} - ${songs[+n - 1]}`, 13e6)))).toEqual(new Set(['track']))
    // pieces of one name across the folders, too few in each to say anything: music, a book beside them or not
    const few = [1, 2, 3, 4, 5].flatMap(d => range(4).map((n, i) => [`Mara Vell/Verge/0${d} Arrival/Verge ${n}.mp3`, { l: 20e6, x: i ? undefined : tag }]))
    expect(types(mark(few))).toEqual(new Set(['track']))
    const beside = mark([...few, ['Mara Vell/Glass Road/Glass Road.m4b', { l: 300e6 }]])
    expect(bookOf(beside, 'Verge 01').type).toBe('track')
    // chapters: each folder a book on its own, so the parts are one book
    const book = mark(folders(n => `Chapter ${n}`, 13e6))
    expect(new Set(book.map(f => f.m.bookId)).size).toBe(1)
  })
})

describe('filing: a reader only where a name marks one', () => {
  const p = s => parseBookName(`Mara Vell - Night Harbor ${s}`)
  it.each(['(Salt Roads and Iron Gates)', '(Dark Woods & Iron Gates)', '(Iron Gates, Salt Roads and Glass Towers)', '(Odo Brant & Ann Lee)', '(Odo Brant and others)'])('a plain bracket "%s" stays in the title, as before', b => {
    expect(p(b)).toEqual({ author: 'Mara Vell', title: `Night Harbor ${b}` })
  })
  it('beside a running time: a person, or people joined by "&"; never a subtitle with "and"', () => {
    expect(p('(Iron Gates and Salt Roads) 64k 10.20.30').narrator).toBeUndefined()
    // (one that has no small word in it still reads as a reader there, as it always did)
    expect(p('(Pride or Glory) 64k 10.20.30').narrator).toBe('Pride or Glory')
    expect(p('(The Salt Road) 64k 10.20.30').narrator).toBeUndefined()
    expect(p('(Odo Brant & Ann Lee) 64k 10.20.30').narrator).toBe('Odo Brant & Ann Lee')
    expect(p('(Odo Brant) 64k 10.20.30').narrator).toBe('Odo Brant')
  })
  it.each(['(Box Set)', '(Large Print)', '(Includes Bonus Material)', '(With Afterword)', '(De Luxe)'])('"%s (64kbps)" is no reader', b => {
    expect(p(`${b} (64kbps)`).narrator).toBeUndefined()
  })
  it('a bracket after another bracket is no reader: it may be a subtitle, a publisher or an edition', () => {
    expect(p('(Ember Gates and Salt Kings) (Odo Brant)')).toEqual({ author: 'Mara Vell', title: 'Night Harbor (Ember Gates and Salt Kings) (Odo Brant)' })
    expect(p('(Glass Saga #1) (Odo Brant)')).toEqual({ author: 'Mara Vell', title: 'Night Harbor (Odo Brant)', series: 'Glass Saga', seriesIndex: 1 })
    expect(p('(Second Book) (Iron Gates and Salt Roads)').narrator).toBeUndefined()
  })
  it.each(['Movie Tie-In', 'Penguin Classics', 'Vintage Classics', 'Random House', 'Recorded Books', 'Listening Library', 'Simon Schuster',
    'Harper Collins', 'Big Finish', "Director's Cut", 'Revised Text', 'Special Release', 'Young Readers', 'Read Along', 'Kindle Whispersync',
    'Gelesen Von Odo Brant', 'Lu Par Odo Brant', 'Odo Brant Narrator', 'Odo Brant Narrates', 'Inspector Morrow'])('"(%s)" after a series in brackets is no reader', b => {
    for (const lead of ['(Glass Saga #1)', '(Saga 1)', '(Book 1)']) expect(p(`${lead} (${b})`).narrator, lead).toBeUndefined()
  })
  it.each([['(Live)', '(Harbor Hall)'], ['(Remix)', '(Odo Brant)'], ['(Original Motion Picture Soundtrack)', '(Odo Brant)'], ['(2019)', '(Hi Res)']])('"%s %s" is no reader', (a, b) => {
    expect(p(`${a} ${b}`).narrator).toBeUndefined()
  })
  it('the publisher\'s and release words are no reader beside a bit rate either; "Reader Narrates" is not kept as a name', () => {
    for (const b of ['Penguin Classics', 'Odo Brant Narrator', 'Odo Brant Reads', 'Gelesen Von Odo Brant', 'Inspector Morrow']) expect(p(`(${b}) (64kbps)`).narrator, b).toBeUndefined()
    expect(p('(Narrated by Odo Brant) (64kbps)').narrator).toBe('Odo Brant')
  })
  it('a reader after a series among bracketed parts after the title, and only then', () => {
    expect(parseBookName('Mara Vell - Night Harbor - (Glass Saga) (Odo Brant)')).toMatchObject({ title: 'Night Harbor', series: 'Glass Saga', narrator: 'Odo Brant' })
    expect(parseBookName('Mara Vell - Night Harbor - (Iron Gates) (Salt Roads)').narrator).toBeUndefined()
  })
  it('";" and "/" part names as a comma does', () => {
    expect(p('(Odo Brant; Ann Lee) (64kbps)').narrator).toBeUndefined()
    expect(p('(Odo Brant/Ann Lee) (64kbps)').narrator).toBeUndefined()
    expect(p('(Odo Brant; Ann Lee) 64k 10.20.30').narrator).toBe('Odo Brant; Ann Lee')
    expect(p('(Odo Brant/Ann Lee & Cy Moor) (64kbps)').narrator).toBe('Odo Brant/Ann Lee & Cy Moor')
  })
  it('"Book 2 of 3" counts like "Book Two of Three"', () => {
    expect(parseBookName('Night Harbor Book Two of Three')).toMatchObject({ series: 'Night Harbor', seriesIndex: 2 })
    expect(parseBookName('Night Harbor Book 2 of 3')).toMatchObject({ series: 'Night Harbor', seriesIndex: 2 })
    expect(parseBookName('Night Harbor Part 2 of 3').series).toBeUndefined()
  })
})

describe('filing: what is beside a bare-numbered folder makes it no book', () => {
  const types = fs => new Set(fs.filter(f => /(?:^|\/)(?:Live|Show|19\d\d-|Piano|Season)/.test(f.p)).map(f => f.m.type))
  const tag = { album: 'Live 1977', artist: 'Mara Vell', dur: 400 }
  const bare = (dir, x) => range(22).map((n, i) => [`${dir}/${n}.mp3`, { l: 15e6, x: i ? undefined : x }])
  const songs = (dir, x) => range(12).map((n, i) => [`${dir}/${n} - Song Title ${n}.mp3`, { l: 8e6, x: i ? undefined : x && { ...x, album: 'Harbor', dur: 240 } }])
  const cases = {
    'albums, a memoir and live shows in an artist\'s folder': x => [...songs('Mara Vell/1999 - Harbor', x), ...songs('Mara Vell/2001 - Tides', x),
      ['Mara Vell/Mara Vell - My Life (memoir)/Some Book.m4b', { l: 200e6 }], ...bare('Mara Vell/1977-05-08 Cornfield', x), ...bare('Mara Vell/1977-05-09 Harborside', x)],
    'an album, a folder named an audiobook and live shows': x => [...songs('Music/Harbor', x), ...range(5).map(n => [`Music/Some Title (Audiobook)/${n}.mp3`, { l: 30e6 }]),
      ...bare('Music/Live 1977', x), ...bare('Music/Live 1978', x)],
    'a big mix and live sets': x => [['DJ Mara/Essential Mix 2019/mix.mp3', { l: 150e6 }], ...bare('DJ Mara/Live Sets 2020', x), ...bare('DJ Mara/Live Sets 2021', x)],
    'a symphony of big movements and sonata discs': x => [...range(4).map(n => [`Harbor Box/Symphony 9/${n}.mp3`, { l: 45e6 }]), ...bare('Harbor Box/Piano Sonatas 1', x), ...bare('Harbor Box/Piano Sonatas 2', x)],
    'an audiobook and shows at the torrent\'s root': x => [['Bonus Audiobook/Some Book.m4b', { l: 200e6 }], ...bare('Show 1', x), ...bare('Show 2', x), ...bare('Show 3', x)],
    'a long episode and seasons': x => [['Harbor Talk/Special/ep.mp3', { l: 120e6 }], ...bare('Harbor Talk/Season 1', x), ...bare('Harbor Talk/Season 2', x)]
  }
  for (const [state, x] of [['untagged', undefined], ['first file read', tag]]) {
    it.each(Object.keys(cases))(`%s stay music (${state})`, k => {
      expect(types(mark(cases[k](x)))).toEqual(new Set(['track']))
    })
  }
  it('the audiobook at the root keeps the author it had', () => {
    const fs = mark(cases['an audiobook and shows at the torrent\'s root']())
    expect(fs.find(f => f.p.endsWith('.m4b')).m.author).toBeUndefined()
  })
  it('beside two books and no music, it goes with them, as on main (folders are like their neighbours)', () => {
    const fs = mark([['Mara Vell/Glass Road/Glass Road.m4b', { l: 300e6 }], ...range(10).map(n => [`Mara Vell/Salt Road/Chapter ${n}.mp3`, { l: 20e6 }]), ...bare('Mara Vell/Live 1977')])
    expect(types(fs)).toEqual(new Set(['chapter']))
  })
})

describe('filing: torrent-shaped paths, the torrent\'s name the top folder', () => {
  const tag = { album: 'Live 1977', artist: 'Mara Vell', dur: 400 }
  const bare = (dir, x) => range(22).map((n, i) => [`${dir}/${n}.mp3`, { l: 15e6, x: i ? undefined : x }])
  const tracks = fs => fs.filter(f => f.m.type === 'track').length
  for (const [state, x] of [['untagged', undefined], ['first file read', tag]]) {
    it(`an audiobook beside three shows stays beside 66 tracks (${state})`, () => {
      const N = 'Mara Vell - Live 1977'
      const fs = mark([[`${N}/Bonus Audiobook/Some Book.m4b`, { l: 200e6 }], ...bare(`${N}/Show 1`, x), ...bare(`${N}/Show 2`, x), ...bare(`${N}/Show 3`, x)], N)
      expect(tracks(fs)).toBe(66)
      expect(fs.find(f => f.p.endsWith('.m4b')).m.type).toBe('chapter')
    })
    it(`a discography's live show stays music beside a memoir (${state})`, () => {
      const fs = mark([...range(12).map(n => [`Mara Vell/Albums/1999 - Harbor/${n} - Song Title ${n}.mp3`, { l: 8e6 }]),
        ['Mara Vell/Memoir/x.m4b', { l: 200e6 }], ...bare('Mara Vell/1977-05-08 Cornfield', x)], 'Mara Vell')
      expect(new Set(fs.filter(f => f.p.includes('Cornfield')).map(f => f.m.type))).toEqual(new Set(['track']))
    })
    it(`a suite in parts stays music beside a memoir (${state})`, () => {
      const fs = mark([...R8().map((t, i) => [`Mara Vell/Suite/${t}.mp3`, { l: 15e6, x: i ? undefined : x }]), ['Mara Vell/Memoir/x.m4b', { l: 200e6 }]], 'Mara Vell')
      expect(tracks(fs)).toBe(8)
    })
  }
  function R8 () { return range(8).map(n => `${n} - Harbor Suite Part ${+n}`) }
})

describe('filing: surnames that are also words', () => {
  const p = s => parseBookName(`Mara Vell - Night Harbor ${s}`).narrator
  it('read as on main beside a running time', () => {
    for (const r of ['Odo Brant, Ann Reading', 'Ann Reading', 'Ann House', 'Odo Library', 'Odo Brant & Ann Reading', 'Odo Brant; Ann Reading', 'Odo Brant/Ann Reading', 'Lord Odo Brant']) {
      expect(p(`(${r}) 64k 33.10.20`), r).toBe(r)
    }
    expect(p('(Ann Reading) (64kbps)')).toBe('Ann Reading')
    expect(p('(Ann House) (64kbps)')).toBe('Ann House')
  })
  it('a publisher\'s or an edition\'s whole name is still none', () => {
    for (const b of ['Random House', 'Listening Library', 'Recorded Books', 'Penguin Classics', 'Movie Tie-In', "Director's Cut", 'Revised Text',
      'Special Release', 'Young Readers', 'Read Along', 'Kindle Whispersync', 'Box Set', 'Large Print', 'With Afterword', 'Odo Brant Reads',
      'Odo Brant Narrates', 'Lu Par Odo Brant', 'Gelesen Von Odo Brant', 'Inspector Morrow']) {
      expect(p(`(${b}) (64kbps)`), b).toBeUndefined()
      expect(p(`(${b}) 64k 10.20.30`), b).toBeUndefined()
    }
  })
})

describe('filing: a publisher\'s or an edition\'s name anywhere is no reader', () => {
  const names = ['Penguin Random House', 'Penguin Books', 'Tor Books', 'Baen Books', 'Pan Books', 'Random House Inc', 'Recorded Books Inc',
    'Recorded Books LLC', 'Thorndike Large Print', 'Ulverscroft Large Print', 'Random House Large Print', 'Public Library', 'Modern Library',
    'Everyman Library', 'Odo Box Set', 'Kindle Box Set', 'Odo Brant Reading', 'Bedtime Reading', 'Young Readers Odo', 'Odo Release',
    'Extended Cut', 'Uncut Text', "Everyman's Library", 'Producers Cut', 'Reading Group', 'Sing Along', 'Junior Readers', 'Text Only', 'Odo Par Odo']
  const slots = {
    'beside a bit rate': b => `Mara Vell - Night Harbor (${b}) (64kbps)/01 - Night Harbor.mp3`,
    'after a series': b => `Mara Vell - Night Harbor - (Glass Saga) (${b})/Night Harbor.m4b`,
    'beside a running time': b => `Mara Vell - Night Harbor (${b}) 64k 10.20.30/01.mp3`
  }
  for (const [slot, path] of Object.entries(slots)) {
    it.each(names)(`%s (${slot})`, b => {
      const fs = mark([[path(b), { l: 200e6 }]])
      expect(fs[0].m.narrator).toBeUndefined()
    })
  }
  it('surnames alone stay readers', () => {
    for (const r of ['Ann Reading', 'Ann House', 'Ann Library', 'Lord Odo Brant']) {
      expect(parseBookName(`Mara Vell - Night Harbor (${r}) (64kbps)`).narrator, r).toBe(r)
      expect(parseBookName(`Mara Vell - Night Harbor - (Glass Saga) (${r})`).narrator, r).toBe(r)
    }
    expect(parseBookName('Mara Vell - Night Harbor (Odo Brant & Ann Reading) (64kbps)').narrator).toBe('Odo Brant & Ann Reading')
    // the same paths with a name in them do give one
    expect(mark([[`Mara Vell - Night Harbor (Ann Reading) (64kbps)/01 - Night Harbor.mp3`, { l: 200e6 }]])[0].m.narrator).toBe('Ann Reading')
    expect(mark([[`Mara Vell - Night Harbor - (Glass Saga) (Ann Reading)/Night Harbor.m4b`, { l: 200e6 }]])[0].m.narrator).toBe('Ann Reading')
  })
})
