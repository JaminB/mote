// Books to read: which files of a torrent they are, whose, and which recording is the same book (js/texts.js), and what the
// catalog, "continue" and a playlist make of them.
import { describe, it, expect } from 'vitest'
import { build, torrentItem } from '../js/catalog.js'
import { bookRefs, nextInSeries, sameAuthorBooks } from '../js/books.js'
import { onDeck, listening, filterItems, playlist } from '../js/shelves.js'
import { JOINED, langCode, langOfPath, mayBeOne, mayBeText, nearTitle, readState, textOrder, UNREAD } from '../js/texts.js'
import { entry } from './fixtures.js'

const KB = 1024; const MB = 1024 * KB
const rec = (dir, n = 3) => Array.from({ length: n }, (_, i) => [`${dir}/0${i + 1} - Chapter ${i + 1}.mp3`, 20 * MB])
const T = 'Mara Vell - The Salt Road'
// [what, torrent name, files, { index: [book, author, how] }]
const SHAPES = [
  ['one book in four formats', 'Salt Road pack', ['epub', 'mobi', 'azw3', 'pdf'].map(x => [`${T}.${x}`, MB]), { 0: ['The Salt Road', 'Mara Vell'], 1: ['The Salt Road', 'Mara Vell'], 2: ['The Salt Road', 'Mara Vell'], 3: ['The Salt Road', 'Mara Vell'] }],
  ['a folder for each format', T, [[`${T}/EPUB/${T}.epub`, MB], [`${T}/MOBI/${T}.mobi`, MB]], { 0: ['The Salt Road', 'Mara Vell'], 1: ['The Salt Road', 'Mara Vell'] }],
  ['a pack', 'Five books', [['Ina Holt - Night Ferry.epub', MB], ['Odo Brant - The Paper Lighthouse.epub', MB]], { 0: ['Night Ferry', 'Ina Holt'], 1: ['The Paper Lighthouse', 'Odo Brant'] }],
  ['a pack with the title first', 'x', [['Night Ferry - Ina Holt.epub', MB], ['Long Jetty - Ina Holt.epub', MB], ['Cold Sand - Ina Holt.epub', MB]], { 0: ['Night Ferry', 'Ina Holt'], 1: ['Long Jetty', 'Ina Holt'], 2: ['Cold Sand', 'Ina Holt'] }],
  ['Calibre\'s folders', 'library', [['Ina Holt/Night Ferry (12)/Night Ferry - Ina Holt.epub', MB], ['Ina Holt/Night Ferry (12)/metadata.opf', KB], ['Ina Holt/Night Ferry (12)/cover.jpg', KB]], { 0: ['Night Ferry', 'Ina Holt'] }],
  ['the name of the torrent, where the file\'s says nothing', T + ' (2011) [EPUB]', [['ebook.epub', MB]], { 0: ['The Salt Road', 'Mara Vell'] }],
  ['beside its recording', T, [...rec(T), [`${T}/${T}.epub`, MB]], { 3: ['The Salt Road', 'Mara Vell', 'same-torrent'] }],
  ['in a folder beside its recording, under another name', T, [...rec(T), [`${T}/ebook/saltroad_v2.epub`, MB]], { 3: ['The Salt Road', 'Mara Vell', 'same-torrent'] }],
  ['a PDF of the same name beside a recording', T, [...rec(T), [`${T}/${T}.pdf`, MB]], { 3: ['The Salt Road', 'Mara Vell', 'same-torrent'] }],
  ['a map beside a recording is none', T, [...rec(T), [`${T}/Harbour map.pdf`, MB]], {}],
  ['a booklet beside an album', 'Tin Choir - Low Tide (2001)', [...Array(9).keys()].map(i => [`Tin Choir - Low Tide/0${i + 1} - Song ${i}.flac`, 30 * MB]).concat([['Tin Choir - Low Tide/Booklet.pdf', MB]]), {}],
  ['a text beside them stays one', T, [[`${T}.epub`, MB], [`${T}.nfo`, KB], ['readme.txt', KB]], { 0: ['The Salt Road', 'Mara Vell'] }],
  ['a manual beside a program', 'Tool 3', [['tool.exe', MB], ['Using the tool.pdf', MB]], {}],
  ['papers are no books', 'x', [['readme.pdf', MB], ['License.pdf', MB], ['user-manual.pdf', MB], ['Map of Cold Sand.pdf', MB]], { 3: ['Map of Cold Sand', undefined] }]
]
const textsOf = e => Object.fromEntries(e.files.flatMap((f, i) => f.m.type === 'ebook' ? [[i, [f.m.book, f.m.author, ...(f.m.how ? [f.m.how] : [])]]] : []))

describe('which files are books to read', () => {
  it.each(SHAPES)('%s', (_, n, files, want) => { expect(textsOf(entry(files, { n }))).toEqual(want) })
  it('formats of one book in one folder are one edition; another folder is another', () => {
    const e = entry([[`a/${T}.epub`, 1], [`a/${T}.pdf`, 1], [`b/${T}.epub`, 1]], { n: 'x' })
    const [x, y, z] = e.files.map(f => f.m.unit)
    expect([x === y, x === z]).toEqual([true, false])
  })
  it('what the file says of itself goes before its name, and the user before both', () => {
    const files = [['mv_saltroad.epub', MB]]
    const x = { 0: { title: 'The Salt Road', artist: 'Mara Vell', year: 2011, series: 'Coast', si: 2, lang: 'en-GB', tg: 2 } }
    expect(entry(files, { n: 'x', x }).files[0].m).toMatchObject({ book: 'The Salt Road', author: 'Mara Vell', year: 2011, series: 'Coast', seriesIndex: 2, lang: 'en' })
    const said = entry(files, { n: 'x', x, ov: { 0: { type: 'ebook', title: 'Salt', author: '', series: '' } } }).files[0].m
    expect([said.book, said.author, said.series, said.override, said.how]).toEqual(['Salt', undefined, undefined, true, 'by-hand'])
    // a maker's rubbish is no title and no author
    expect(textsOf(entry([[`${T}.epub`, MB]], { n: 'x', x: { 0: { title: 'Untitled', artist: 'calibre', tg: 2 } } }))).toEqual({ 0: ['The Salt Road', 'Mara Vell'] })
  })
  it('without an author it needs a look, once the file was read', () => {
    const m = x => entry([['saltroad.epub', MB]], { n: '', x }).files[0].m.unsure
    expect([m(), m({ 0: { tg: 2 } })]).toEqual([undefined, ['no-author']])
    expect(entry([['saltroad.epub', MB]], { x: { 0: { tg: 2 } }, ov: { 0: { type: 'ebook' } } }).files[0].m).toMatchObject({ asIs: true })
  })
  it('a file made a book by hand, and one said to be something else', () => {
    expect(textsOf(entry([['tale.txt', 9]], { ov: { 0: { type: 'ebook', title: 'Tale', author: 'Ina Holt' } } }))).toEqual({ 0: ['Tale', 'Ina Holt', 'by-hand'] })
    expect(textsOf(entry([[`${T}.epub`, 9]], { ov: { 0: { type: 'other' } } }))).toEqual({})
    expect([mayBeText('a.txt'), mayBeText('a.epub'), mayBeText('a.mp3')]).toEqual([true, true, false])
  })
  it('one title by two people, or in two languages, is two books; an initial is the same person', () => {
    const ids = (files, x) => new Set(entry(files.map(p => [p, 9]), { n: 'x', x }).files.map(f => f.m.bookId)).size
    expect(ids(['Ina Holt - Cold Sand.epub', 'Ina Reed - Cold Sand.mobi'])).toBe(2)
    expect(ids(['Mara Vell - Cold Sand.epub', 'M. Vell - Cold Sand.mobi'])).toBe(1)
    const two = (a, b, o) => build([entry([['a/Ina Holt - Cold Sand.epub', 9]], { x: { 0: { lang: a, tg: 2 } } }), entry([['b/Ina Holt - Cold Sand.epub', 9]], { x: { 0: { lang: b, tg: 2 } }, ...o })]).books
    expect([two('en', 'de').length, two('en', 'en').length, two('en', '').length]).toEqual([2, 1, 1])
    expect(two('en', 'de').map(b => b.lang)).toEqual(['de', 'en'])
    expect(two('en', 'de', { ov: { 0: { type: 'ebook', title: 'Cold Sand', author: 'Ina Holt' } } })).toHaveLength(1)
    expect(build([entry([['Ina Holt - Cold Sand [German].epub', 9], ['Ina Holt - Cold Sand [English].epub', 9]])]).books).toHaveLength(2)
  })
  it('two books without a title worth the name are not one', () => {
    const [a, b] = ['a', 'b'].map(c => entry([['x/1.epub', 9]], { h: c.repeat(40) }))
    expect(build([a, b]).books).toHaveLength(2)
  })
})

describe('the language', () => {
  it.each([['en-GB', 'en'], ['ger', 'de'], ['Deutsch', 'de'], ['und', ''], ['xx', 'xx'], [null, '']])('%s is %s', (s, code) => expect(langCode(s)).toBe(code))
  it.each([['A [German]/b.epub', 'de'], ['a (fr).epub', 'fr'], ['a (retail).epub', ''], [undefined, '']])('of %s: %s', (p, code) => expect(langOfPath(p)).toBe(code))
})

describe('the same book, heard and read', () => {
  const heard = (o = {}) => entry(rec(T), { n: T, ...o })
  const text = (o = {}, name = T) => entry([[`${name}.epub`, 700 * KB]], { n: name, ...o })
  it('of the same title and author they are one, whatever torrents they are in', () => {
    const a = heard(); const b = text()
    const [x, ...more] = build([a, b]).books
    expect(more).toEqual([])
    expect(x).toMatchObject({ id: 'mara-vell~the-salt-road', forms: { listen: true, read: true }, texts: [{ ext: 'epub', how: 'same-title-author', ref: { h: b.h, i: 0 } }], textRefs: [{ h: b.h, i: 0 }], last: null })
    expect(JOINED).toContain(x.texts[0].how)
    expect(x.refs.every(r => r.h === a.h)).toBe(true)
    expect(bookRefs(x)).toHaveLength(4)
    expect(torrentItem(build([a, b]), b).item.id).toBe(x.id)
  })
  it('the recording is what it is without the book: every field of it', () => {
    const o = { x: { 0: { dur: 600, tg: 2 }, 1: { dur: 600, tg: 2 }, 2: { dur: 600, tg: 2 } }, pos: { 1: [300, 600, 50] }, w: { 0: 40 }, h: 'a'.repeat(40) }
    const { forms, texts, reading, textRefs, lang, ...one } = build([heard(o), text()]).books[0]
    const { forms: f, lang: l, ...alone } = build([heard(o)]).books[0]
    expect(f).toEqual({ listen: true, read: false })
    for (const k of Object.keys(alone)) expect([k, one[k]]).toEqual([k, k === 'up' ? one.up : alone[k]])
    expect([forms.read, texts.length, reading.started, textRefs.length, lang, l]).toEqual([true, 1, false, 1, '', ''])
  })
  it('two known languages are never joined by Mote, and are when the user says so', () => {
    const de = { 0: { lang: 'de', tg: 2 } }
    const a = entry(rec(`[English]/${T}`), { n: T }); const b = text({ x: de })
    const apart = build([a, b]).books
    expect(apart.map(x => x.forms)).toEqual([{ listen: true, read: false }, { listen: false, read: true }])
    expect(new Set(apart.map(x => x.id)).size).toBe(2)
    expect(mayBeOne(apart)).toEqual([])
    const by = build([a, text({ x: de, ov: { 0: { type: 'ebook', title: 'The Salt Road', author: 'Mara Vell' } } })]).books
    expect([by.length, by[0].texts[0].how, by[0].lang, by[0].texts[0].lang]).toEqual([1, 'by-hand', 'en', 'de'])
    // in one torrent the same rule holds
    const both = ov => build([entry([...rec(`[English]/${T}`), [`[English]/${T}/x.epub`, 9]], { n: T, x: { 3: { lang: 'de', tg: 2 } }, ov })]).books.length
    expect([both({}), both({ 3: { type: 'ebook', title: 'The Salt Road', author: 'Mara Vell' } })]).toEqual([2, 1])
  })
  it('a language said only after the third chapter counts', () => {
    const dir = (...last) => entry([...rec(T), ...last.map(p => [p, 20 * MB])], { n: T })
    const b = text({ x: { 0: { lang: 'de', tg: 2 } } })
    expect(build([dir(`${T}/04 - Chapter 4 [English].mp3`), b]).books.map(x => x.lang)).toEqual(['en', 'de'])
    expect(build([dir(`${T}/04 - Chapter 4 [German].mp3`), b]).books).toHaveLength(1)
  })
  it('the same work picked for two languages of it does not join them', () => {
    const two = (a, b) => {
      const pick = 'book:OL9W'
      const list = [['Cold Sand', a], ['Sable Froid', b]].map(([t, lang]) => entry([[`Ina Holt - ${t}.epub`, 9]], { x: { 0: { lang, tg: 2 } }, ov: { 0: { pick } } }))
      for (const e of list) e.files[0].m.pick = pick
      return build(list).books
    }
    expect(two('en', 'de').map(x => [x.title, x.lang])).toEqual([['Cold Sand', 'en'], ['Sable Froid', 'de']])
    expect([two('en', 'en').length, two('en', '').length]).toEqual([1, 1])
  })
  it('a book called after its series is not joined to the other language of it', () => {
    const two = lang => build([
      entry([['x/a.epub', 9]], { x: { 0: { title: 'Long Jetty', artist: 'Ina Holt', series: 'Coast', si: 4, lang: 'de', tg: 2 } } }),
      entry([['y/b.epub', 9]], { x: { 0: { title: 'Coast IV - Long Jetty', artist: 'Ina Holt', lang, tg: 2 } } })]).books
    expect([two('de').length, two('en').length]).toEqual([1, 2])
  })
  it('kept apart by hand they are two, and nobody asks again', () => {
    const list = build([heard(), text({ ov: { 0: { type: 'ebook', apart: 1 } } })]).books
    expect(list.map(b => [b.title, b.forms.read])).toEqual([['The Salt Road', false], ['The Salt Road', true]])
    expect([list[1].apart, mayBeOne(list)]).toEqual([true, []])
  })
  it('of several recordings the one with its name, not another author\'s of that name', () => {
    const n = ['Mara Vell - The Salt Road', 'Ina Holt - Cold Sand']
    const x = Object.fromEntries([...Array(6).keys()].map(i => [i, { genre: 'Audiobook', tg: 2 }]))
    const e = entry([...rec(n[0]), ...rec(n[1]), ...[...n, 'Odo Brant - Cold Sand', 'Lena Ward - Night Ferry', 'Piet Solder - Long Jetty'].map(t => [t + '.epub', 9])], { n: 'p', x })
    expect(build([e]).books.map(b => [b.title, b.author, b.forms.listen, b.forms.read])).toEqual(expect.arrayContaining([['The Salt Road', 'Mara Vell', true, true], ['Cold Sand', 'Ina Holt', true, true], ['Cold Sand', 'Odo Brant', false, true]]))
  })
  it('another author\'s other book beside a recording is not it', () => {
    const e = entry([...rec(T), [`${T}/bonus.epub`, 9]], { n: T, x: { 3: { title: 'Cold Sand', artist: 'Ina Holt', tg: 2 } } })
    expect(build([e]).books.map(b => b.title).sort()).toEqual(['Cold Sand', 'The Salt Road'])
  })
  it('the same work picked for both by hand is the same book', () => {
    const pick = { pick: 'book:OL9W' }
    const a = heard({ ov: { 0: pick, 1: pick, 2: pick } }); const b = text({ ov: { 0: pick } }, 'Mara Vell - Salt Roads Return')
    for (const e of [a, b]) e.files.forEach(f => { f.m.pick = pick.pick })
    expect(build([a, b]).books.map(x => x.texts?.[0].how)).toEqual(['same-work'])
  })
  it('the author the file names is shown for a recording that names none', () => {
    const e = entry([...rec('Salt Road', 9), ['Salt Road/book.epub', 9]], { x: { 0: { genre: 'Audiobook', tg: 2 }, 9: { artist: 'Mara Vell', title: 'Salt Road', tg: 2 } } })
    expect(build([e]).books[0]).toMatchObject({ author: 'Mara Vell', ownFields: { author: undefined } })
  })
})

describe('two books that may be one', () => {
  it.each([['The Glass Road', 'Glass Road: A Novel', true], ['Glass Road', 'Glas Road', true], ['Glass Road', 'Gless Raod', false], ['Glass Roda', 'Glass Road', true], ['Glass Road 1', 'Glass Road 2', false], ['It', 'It Ends', false], ['', 'x', false], ['Glass Road', 'Cold Sand', false]])('%s, %s: %s', (a, b, near) => expect(nearTitle(a, b)).toBe(near))
  it('are told when the authors agree or one is not known', () => {
    const books = (by, t = 'The Glass Orchard') => build([entry(rec('Lena Ward - Glass Orchard A Novel'), {}), entry([[`${by}${t}.epub`, 9]], {})]).books
    expect(mayBeOne(books('Lena Ward - ')).map(p => [p.text.title, p.heard.title])).toEqual([['The Glass Orchard', 'Glass Orchard A Novel']])
    expect(mayBeOne(books(''))).toHaveLength(1)
    expect(mayBeOne(books('Ina Holt - '))).toEqual([])
    expect(mayBeOne(books('Lena Ward - ', 'Cold Sand'))).toEqual([])
  })
})

describe('how far it is read', () => {
  it('by the place, the end, and neither', () => {
    expect(readState({ place: [50, 200, 70] })).toEqual({ started: true, finished: false, done: 0.25, c: 50, n: 200, at: 70 })
    expect(readState({ place: [50, 0, 70], w: [1, 90] })).toMatchObject({ finished: true, done: 1, at: 90 })
    expect(readState({ place: [50, 0, 70], w: [0, 90] })).toMatchObject({ started: true, done: 0 })
    expect(readState({ place: [50, 0, 70], w: [0, 90] }).at).toBe(70) // taking back "finished" is no reading
    expect([UNREAD.started, UNREAD.at]).toEqual([false, 0])
  })
  it('the file that is read: where it was read last, else an EPUB, else one that is here, else the bigger', () => {
    const t = (ext, o = {}) => ({ ext, size: 1, at: 0, ref: { h: 'a', i: 0 }, ...o })
    const first = (...xs) => textOrder(xs)[0]
    expect(first(t('pdf'), t('epub')).ext).toBe('epub')
    expect(first(t('epub'), t('pdf', { at: 5 })).ext).toBe('pdf')
    expect(first(t('epub', { lock: true }), t('epub', { size: 2 })).size).toBe(2)
    expect(first(t('epub', { size: 9 }), t('epub', { here: true })).here).toBe(true)
    expect(first(t('cbr'), t('mobi')).ext).toBe('mobi')
  })
})

describe('in the catalog and on continue', () => {
  const NOW = 1e9
  const dur = { 0: { dur: 600 }, 1: { dur: 600 }, 2: { dur: 600 } }
  const both = pos => [entry(rec(T), { h: '1'.repeat(40), x: dur, pos }), entry([[`${T}.epub`, 9]], { h: '2'.repeat(40) })]
  const cat = (list, place, w) => build(list, { read: h => h === '2'.repeat(40) && place ? { place, w } : null })
  it('goes on in the form used last', () => {
    const read = onDeck(cat(both({ 1: [300, 600, NOW - 100] }), [5000, 20000, NOW - 50]), NOW * 1000)
    expect(read).toHaveLength(1)
    expect(read[0]).toMatchObject({ kind: 'book', form: 'read', ref: { h: '2'.repeat(40), i: 0 }, done: 0.25, left: null })
    const heard = listening(cat(both({ 1: [300, 600, NOW - 100] }), [5000, 20000, NOW - 500]))
    expect(heard[0]).toMatchObject({ t: 300, ref: { i: 1 } })
    expect(heard[0].form).toBeUndefined()
    // a cover turned over is no reading; finished in the form used last it is not gone on with in the other
    expect(listening(cat(both(), [200, 20000, NOW]))).toEqual([])
    expect(listening(cat(both({ 1: [300, 600, NOW - 100] }), [20000, 20000, NOW], [1, NOW]))).toEqual([])
  })
  it('the next of a series, in the form the last one ended in', () => {
    const t = n => [`Ina Holt - Coast ${n} - ${['Cold Sand', 'Warm Sand'][n - 1]}.epub`, 9]
    const x = { 0: { title: 'Cold Sand', artist: 'Ina Holt', series: 'Coast', si: 1, tg: 2 } }
    const y = { 0: { title: 'Warm Sand', artist: 'Ina Holt', series: 'Coast', si: 2, tg: 2 } }
    const c = build([entry([t(1)], { h: '2'.repeat(40), x }), entry([t(2)], { x: y })], { read: h => h === '2'.repeat(40) ? { place: [9, 9, NOW], w: [1, NOW] } : null })
    expect(nextInSeries(c.books, c.books[0]).title).toBe('Warm Sand')
    expect(listening(c)).toMatchObject([{ form: 'read', next: true, item: { title: 'Warm Sand' } }])
  })
  it('unfinished is finished in neither form; to read and to listen ask for the form', () => {
    const c = cat(both(), [9, 9, NOW], [1, NOW])
    expect([c.books[0].watched, filterItems(c.books, { unwatched: true }), filterItems(c.books, { form: 'read' }).length]).toEqual([true, [], 1])
    expect(filterItems(build([both()[1]]).books, { form: 'listen' })).toEqual([])
  })
  it('a book to read is no step to another file, and edits reach both its forms', () => {
    const c = build(both()); const ref = c.books[0].textRefs[0]
    expect(playlist(c, ref)).toEqual([ref])
    const pack = entry([['Ina Holt - Cold Sand.epub', 9], ['Ina Holt - Night Ferry.epub', 9]], {})
    const books = build([pack]).books
    expect(sameAuthorBooks(books, books[0], { own: () => false }).map(b => b.title)).toEqual(['Night Ferry'])
  })
  it('upright for a cover of its own or one that was looked up; the recording\'s square one stays square', () => {
    const th = (o, c = {}) => build([entry(rec(T), { x: o.heard ? { 0: { th: 'sq' } } : {} }), entry([[`${T}.epub`, 9]], { x: o.text ? { 0: { th: 'up' } } : {} })], c).books[0]
    expect([th({ heard: 1 }).th, th({ heard: 1 }).up, th({ heard: 1, text: 1 }).th, th({ heard: 1, text: 1 }).up]).toEqual(['sq', false, 'up', true])
    expect(th({ heard: 1, text: 1 }).heardTh).toBe('sq')
    expect('heardTh' in build([entry(rec(T), { x: { 0: { th: 'sq' } } })]).books[0]).toBe(false) // then the dock shows what the page shows
  })
  it('looked-up details of a book only to read', () => {
    const e = entry([['saltroad.epub', 9]], { x: { 0: { tg: 2 } } })
    const b = build([e], { info: () => ({ author: 'Mara Vell', year: 2011 }) }).books[0]
    expect(b).toMatchObject({ author: 'Mara Vell', year: 2011, versions: [], chapters: [], unsure: [], progress: { started: false } })
    expect(build([e]).books[0].unsure).toEqual(['no-author'])
  })
})
