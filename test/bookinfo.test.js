import { describe, it, expect, vi } from 'vitest'
import {
  titleKey, samePerson, searchUrl, appleUrl, coverUrl, pickWork, readWork, pickApple, cleanSummary, recordOf, wantsInfo, needsCover, askableBook, createBookInfo, httpGet, INFO_LIMITS, RETRY_MISS, RETRY_PART,
  listWorks, pickedUrl, pickedWork, recordPick, pickerUrl, MISS_GEN, BOOK_MISS_GEN, looseFit, LOOSE_FIT, namedAuthor, looseKey, titleFit, missGen, keepFor
} from '../js/bookinfo.js'

const doc = (title, author, o = {}) => ({ key: '/works/OL1W', title, author_name: [author], first_publish_year: 1965, edition_count: 50, cover_i: 7, ...o })
const LONG = 'A summary long enough to say something.'

describe('book info: is it the same book', () => {
  it.each([
    ['The Turn of the Screw', 'Turn of the Screw'], ['Dune: Book One', 'Dune'], ['03 - The Time Machine (BBC Adaptation)', 'The Time Machine'],
    ['Emma [Unabridged]', 'EMMA'], ["Gulliver's Travels", 'Gulliver’s Travels']
  ])('%s = %s', (a, b) => expect(titleKey(a)).toBe(titleKey(b)))
  it('keeps different books apart', () => {
    expect(titleKey('Dune Messiah')).not.toBe(titleKey('Dune'))
    expect(titleKey('A')).toBe('a')
    expect(titleKey(null)).toBe('')
  })
  it('people', () => {
    for (const [a, b] of [['Arthur Doyle', 'Arthur C. Doyle'], ['Doyle, Arthur', 'Arthur Doyle'], ['Arthur Doyle', 'Doyle, Arthur C'], ['J.R.R. Tolkien', 'J. R. R. Tolkien'], ['Austen', 'Jane Austen']]) expect(samePerson(a, b)).toBe(true)
    for (const [a, b] of [['Jane Austen', 'Paul Austen'], ['Frank Herbert', 'Brian Herbert'], ['', 'A B'], ['Mary Shelley', 'Percy Shelley']]) expect(samePerson(a, b)).toBe(false)
  })
})

describe('book info: Open Library', () => {
  it('asks for a title and an author and nothing else', () => {
    expect(searchUrl({ title: '03 - Emma (Unabridged)', author: 'Jane Austen' })).toBe('https://openlibrary.org/search.json?title=Emma&author=Jane%20Austen&limit=10&fields=key%2Ctitle%2Cauthor_name%2Cfirst_publish_year%2Ccover_i%2Cedition_count')
    expect(searchUrl({ title: 'Emma', author: '' })).not.toContain('author=')
    expect(appleUrl({ title: 'Emma', author: 'Jane Austen' })).toContain('term=Emma%20Jane%20Austen&media=audiobook')
    // a book there is no recording of: the same words, among the ebooks
    expect(appleUrl({ title: 'Emma', author: 'Jane Austen', text: true })).toBe('https://itunes.apple.com/search?term=Emma%20Jane%20Austen&media=ebook&entity=ebook&limit=10')
    expect(coverUrl(7)).toBe('https://covers.openlibrary.org/b/id/7-M.jpg?default=false')
  })
  it('takes the most printed work with that title by that author', () => {
    const json = { docs: [doc('Dune Messiah', 'Frank Herbert'), doc('Dune', 'Study Guides', { edition_count: 900 }), doc('Dune', 'Frank Herbert', { key: '/works/OL2W', edition_count: 2 }), doc('Dune', 'Frank Herbert', { key: '/works/OL3W' })] }
    expect(pickWork(json, { title: 'Dune', author: 'Frank Herbert' })).toEqual({ key: '/works/OL3W', title: 'Dune', author: 'Frank Herbert', year: 1965, cover: 7 })
    expect(pickWork(json, { title: 'Dune', author: 'Jane Austen' })).toBeNull()
  })
  it('volumes that share the words before the colon are not each other', () => {
    const vol = (n, title, edition_count) => doc(title, 'Timothy Zahn', { key: `/works/OL${n}W`, edition_count })
    const key = (title, ...docs) => pickWork({ docs }, { title, author: 'Timothy Zahn' })?.key
    const thrawn = vol(1, 'Star Wars: Thrawn', 9); const heir = vol(2, 'Star Wars: Heir to the Empire', 50)
    expect(key('Star Wars: Thrawn', heir, thrawn)).toBe('/works/OL1W')
    expect(key('Star Wars: Thrawn', heir)).toBeUndefined()
    // the whole title, then the volume under its own name, then the name they share
    expect(key('Star Wars - Thrawn', vol(3, 'Star Wars', 900), vol(4, 'Thrawn', 5))).toBe('/works/OL4W')
    expect(key('Star Wars: Thrawn', vol(3, 'Star Wars', 900))).toBe('/works/OL3W')
    expect(key('Thrawn', vol(5, 'Thrawn: A Novel', 5))).toBe('/works/OL5W')
    const apple = { results: [heir, thrawn].map(d => ({ collectionName: d.title + ' (Unabridged)', artistName: 'Timothy Zahn', description: d.title + ', ' + LONG })) }
    expect(pickApple(apple, { title: 'Star Wars: Thrawn', author: 'Timothy Zahn' }).title).toBe('Star Wars: Thrawn (Unabridged)')
  })
  it('a title from a file name that lost its colon or apostrophe is the whole title', () => {
    const vol = (n, title, edition_count) => doc(title, 'Ada Wren', { key: `/works/OL${n}W`, edition_count })
    const key = (title, ...docs) => pickWork({ docs }, { title, author: 'Ada Wren' })?.key
    // the whole title, not the name the series shares (fit 1) nor another volume
    expect(key('Salt Roads Return', vol(1, 'Salt Roads', 900), vol(2, 'Salt Roads: Return', 5), vol(3, 'Salt Roads: First Journey', 50))).toBe('/works/OL2W')
    expect(key('Salt Roads Return', vol(1, 'Salt Roads', 900))).toBeUndefined()
    expect(key('Salt Roads Return', vol(3, 'Salt Roads: First Journey', 50))).toBeUndefined()
    expect(key('03 - Salt Roads - Return', vol(2, 'Salt Roads: Return', 5))).toBe('/works/OL2W')
    expect(key('The Sailors Daughter', vol(4, "The Sailor's Daughter", 5))).toBe('/works/OL4W')
    expect(key('Salt Roads, Book Two', vol(5, 'Salt Roads: Book Two', 5))).toBe('/works/OL5W')
    expect(key('Salt Roads Part 2', vol(6, 'Salt Roads, Part Two', 5))).toBe('/works/OL6W')
    // a title all in brackets has no whole key: two of them are not each other, the same one still is
    expect(key('(North)', vol(7, '(South)', 5))).toBeUndefined()
    expect(key('(North)', vol(8, '(North)', 5))).toBe('/works/OL8W')
    // without an author a namesake of another writer is still a doubt
    expect(pickWork({ docs: [doc('Salt Roads: Return', 'Ada Wren'), doc('Salt Roads Return', 'Someone Else', { key: '/works/OL9W', edition_count: 40 })] }, { title: 'Salt Roads Return', author: '' })).toBeNull()
  })
  it('Apple: a title from a file name that lost its colon; a book of stories is not its title story', () => {
    const r = (collectionName, description = LONG) => ({ collectionName, artistName: 'Ada Wren', description })
    const want = { title: 'Salt Roads Return', author: 'Ada Wren' }
    expect(pickApple({ results: [r('Salt Roads: First Journey (Unabridged)'), r('Salt Roads: Return (Unabridged)', 'The right one: ' + LONG)] }, want)).toEqual({ title: 'Salt Roads: Return (Unabridged)', author: 'Ada Wren', summary: 'The right one: ' + LONG })
    expect(pickApple({ results: [r('Salt Roads: First Journey (Unabridged)')] }, want)).toBeNull()
    expect(pickApple({ results: [r('Lanternfall and Other Stories (Unabridged)')] }, { title: 'Lanternfall', author: 'Ada Wren' })).toBeNull()
    expect(pickApple({ results: [r('Lanternfall and Other Stories (Unabridged)')] }, { title: 'Lanternfall & Other Stories', author: 'Ada Wren' })).toMatchObject({ title: 'Lanternfall and Other Stories (Unabridged)' })
  })
  it('without an author, only a title that clearly is one writer\'s', () => {
    const pick = (...docs) => pickWork({ docs }, { title: 'Emma', author: '' })?.author
    expect(pick(doc('Emma', 'Jane Austen'), doc('Emma', 'Someone Else', { edition_count: 2 }))).toBe('Jane Austen')
    expect(pick(doc('Emma', 'Jane Austen'), doc('Emma', 'Someone Else', { edition_count: 40 }))).toBeUndefined()
    expect(pick(doc('Emma', 'Jane Austen', { edition_count: 1 }))).toBeUndefined()
  })
  it('refuses what is not an answer', () => {
    for (const j of [null, {}, { docs: 'x' }, { docs: [null, { key: '/works/../x', title: 'Emma', author_name: ['A B'] }, { key: '/works/OL1W', title: 'Emma' }] }]) expect(pickWork(j, { title: 'Emma', author: 'A B' })).toBeNull()
    expect(pickWork({ docs: [doc('!!!', 'A B')] }, { title: '', author: 'A B' })).toBeNull()
    expect(pickWork({ docs: [doc('Emma', 'A B', { first_publish_year: 99999, cover_i: -1, edition_count: 'x' })] }, { title: 'Emma', author: 'A B' })).toEqual({ key: '/works/OL1W', title: 'Emma', author: 'A B' })
  })
  it('a work: its description in either shape, and a date that says more than the year', () => {
    expect(readWork({ description: { value: LONG }, first_publish_date: 'August 1965' }, 1965)).toEqual({ summary: LONG, published: 'August 1965' })
    expect(readWork({ description: LONG, first_publish_date: '1965' }, 1965)).toEqual({ summary: LONG })
    expect(readWork({ first_publish_date: 'May 2003' }, 1965)).toEqual({})
    expect(readWork(null, 1965)).toEqual({})
  })
})

describe('book info: a title that lacks or adds a small word, by the same author', () => {
  const W = 'The Lantern of Salt'; const L = 'The Lantern of the Salt'
  const vol = (n, title, o = {}) => doc(title, 'Mara Vell', { key: `/works/OL${n}W`, edition_count: 5, ...o })
  const key = (title, docs, author = 'Mara Vell') => pickWork({ docs }, { title, author })?.key
  it('a loose fit is below every other', () => {
    expect(titleFit(W, L)).toBe(0) // films, shows and albums are not loosened
    expect(looseFit(W, L)).toBe(LOOSE_FIT)
    expect(looseFit(L, W)).toBe(LOOSE_FIT)
    expect(LOOSE_FIT).toBeGreaterThan(0)
    expect(LOOSE_FIT).toBeLessThan(1)
    expect(looseFit('Lantern & Salt', 'Lantern of Salt')).toBe(LOOSE_FIT)
    expect(looseFit('03 - Lantern of Salt (Unabridged)', 'The Lantern at the Salt')).toBe(LOOSE_FIT)
    expect(looseKey(L)).toBe('lantern-salt')
  })
  it('a fallback: a title that fits otherwise, even by a subtitle only, wins over a loose one', () => {
    const want = 'Salt in the Wound'
    const novel = vol(1, 'Salt in the Wound: A Novel'); const bare = vol(2, 'Salt Wound', { edition_count: 900 })
    expect(titleFit(want, novel.title)).toBe(1)
    expect(key(want, [bare, novel])).toBe('/works/OL1W')
    expect(key(want, [novel, bare])).toBe('/works/OL1W')
    expect(key(want, [bare])).toBe('/works/OL2W')
    // another author's work that fits does not stop the fallback for this author's
    expect(key(W, [doc(W, 'Odo Brant', { key: '/works/OL3W' }), vol(1, L)])).toBe('/works/OL1W')
    const r = (collectionName, description = collectionName + ': ' + LONG) => ({ collectionName, artistName: 'Mara Vell', description })
    expect(pickApple({ results: [r('Salt Wound'), r('Salt in the Wound: A Novel')] }, { title: want, author: 'Mara Vell' }).title).toBe('Salt in the Wound: A Novel')
  })
  it('"a" is a word of its own but first', () => {
    expect(key('Plan A', [vol(1, 'Plan')])).toBeUndefined()
    expect(key('The A List', [vol(1, 'The List')])).toBeUndefined()
    expect(key('The List', [vol(1, 'The A List')])).toBeUndefined()
    expect(key('A Lantern of Salt', [vol(1, L)])).toBe('/works/OL1W')
    expect(looseKey('Plan A')).toBe('plan-a')
  })
  it('an author who is nobody in particular matches no loose title', () => {
    for (const who of ['Various', 'Various Authors', 'Anonymous', 'Unknown', 'Unknown author']) {
      expect(key(W, [doc(L, who)], who)).toBeUndefined()
      expect(key(W, [doc(W, who)], who)).toBe('/works/OL1W') // the whole title still does
      expect(pickApple({ results: [{ collectionName: L, artistName: who, description: LONG }] }, { title: W, author: who })).toBeNull()
    }
    expect(namedAuthor('Mara Vell')).toBe(true)
    expect(namedAuthor('Variousa Vell')).toBe(true)
    expect(namedAuthor('')).toBe(false)
  })
  it('Open Library: matched when the author agrees', () => {
    expect(key(W, [vol(1, L)])).toBe('/works/OL1W')
    expect(key(L, [vol(1, W)])).toBe('/works/OL1W')
    expect(pickWork({ docs: [vol(1, L)] }, { title: W, author: 'Mara Vell' })).toMatchObject({ title: L, author: 'Mara Vell' })
  })
  it('not with another author, nor without one', () => {
    expect(key(W, [vol(1, L)], 'Odo Brant')).toBeUndefined()
    expect(key(W, [doc(L, 'Odo Brant', { edition_count: 90 })])).toBeUndefined()
    expect(key(W, [vol(1, L, { edition_count: 90 })], '')).toBeUndefined()
  })
  it('the whole title wins over a loose one, whatever the order and the editions', () => {
    expect(key(W, [vol(1, L, { edition_count: 900 }), vol(2, W)])).toBe('/works/OL2W')
    expect(key(W, [vol(2, W), vol(1, L, { edition_count: 900 })])).toBe('/works/OL2W')
  })
  it('a title of small words only matches loosely nothing', () => {
    expect(looseKey('The Of And')).toBe('')
    expect(looseFit('The An', 'An The')).toBe(0)
    expect(key('Of the', [vol(1, 'The Of')])).toBeUndefined()
    expect(key('In', [vol(1, 'On')])).toBeUndefined()
  })
  it('a real word more or less is still another book', () => {
    expect(key('Harbor of Glass', [vol(1, 'Harbor of the Glass Kings')])).toBeUndefined()
    expect(key('Harbor of the Glass Kings', [vol(1, 'Harbor of Glass')])).toBeUndefined()
    expect(key(W, [vol(1, 'The Lantern Salt Road')])).toBeUndefined()
    expect(key(W, [vol(1, 'The Salt of the Lantern')])).toBeUndefined()
  })
  it('Apple: the same rule, the whole title first', () => {
    const r = (collectionName, artistName = 'Mara Vell', description = collectionName + ': ' + LONG) => ({ collectionName, artistName, description })
    const want = { title: W, author: 'Mara Vell' }
    expect(pickApple({ results: [r(L + ' (Unabridged)')] }, want)).toMatchObject({ title: L + ' (Unabridged)', author: 'Mara Vell' })
    expect(pickApple({ results: [r(L, 'Odo Brant')] }, want)).toBeNull()
    expect(pickApple({ results: [r(L), r(W)] }, want).title).toBe(W)
    expect(pickApple({ results: [r(W), r(L)] }, want).title).toBe(W)
    expect(pickApple({ results: [r('Harbor of the Glass Kings')] }, { title: 'Harbor of Glass', author: 'Mara Vell' })).toBeNull()
    expect(pickApple({ results: [null, 'x', r(L)] }, want)).toMatchObject({ title: L })
  })
  it('Apple: the work the title names, without a summary, lets no loose one lend it its own', () => {
    const r = (collectionName, artistName, description) => ({ collectionName, artistName, description })
    const want = { title: 'In the Dark', author: 'Mara Vell' }
    expect(pickApple({ results: [r('In the Dark', 'Mara Vell', ''), r('The Dark', 'Mara Vell', LONG)] }, want)).toBeNull()
    expect(pickApple({ results: [r('The Dark', 'Mara Vell', LONG), r('In the Dark', 'Mara Vell')] }, want)).toBeNull()
    expect(pickApple({ results: [r('In the Dark', 'Odo Brant', LONG), r('The Dark', 'Mara Vell', LONG)] }, want)).toBeNull()
    expect(pickApple({ results: [r('The Dark', 'Mara Vell', LONG)] }, want)).toMatchObject({ title: 'The Dark', summary: LONG })
  })
  it('a miss stored before is asked again once; films, shows, albums and picks keep theirs', async () => {
    const t = 1e12
    const memory = init => { const m = new Map(init); return { m, get: async k => m.get(k), put: async (k, v) => { m.set(k, v) }, del: async k => { m.delete(k) }, keys: async () => [...m.keys()] } }
    const store = memory([['a', { v: 1, at: t - 1000, miss: MISS_GEN }], ['p', { v: 1, at: t - 1000, miss: MISS_GEN, pk: 'book:OL9W' }]])
    const get = vi.fn(async url => ({ status: 200, json: url.includes('/search.json') ? { docs: [vol(1, L)] } : url.includes('itunes') ? { results: [] } : { description: LONG } }))
    const info = createBookInfo({ get, store, sleep: async () => {}, now: () => t })
    await info.load()
    await info.want([{ id: 'a', title: W, author: 'Mara Vell', th: 'pic' }, { id: 'p', title: W, author: 'Mara Vell', th: 'pic', pick: 'book:OL9W' }])
    expect(get.mock.calls.map(c => c[0])).toEqual([searchUrl({ title: W, author: 'Mara Vell' }), 'https://openlibrary.org/works/OL1W.json'])
    expect(info.get('a')).toMatchObject({ title: L, summary: LONG })
    // films, shows and albums (mediainfo.js) keep their generation: their misses are not asked again
    expect([MISS_GEN, BOOK_MISS_GEN]).toEqual([2, 3])
    expect(missGen(2)).toBe(2)
    expect(keepFor({ miss: 2 })).toBe(RETRY_MISS)
    expect(missGen(2, BOOK_MISS_GEN)).toBe(1)
    expect(keepFor({ miss: 2 }, BOOK_MISS_GEN)).toBe(-Infinity)
  })
  it('a later matcher\'s miss is kept as it is: not asked again sooner, never lowered', async () => {
    expect([missGen(3), missGen(4, BOOK_MISS_GEN), missGen(1e9, BOOK_MISS_GEN), missGen(3.5, BOOK_MISS_GEN)]).toEqual([3, 4, 1, 1])
    expect(keepFor({ miss: 4 }, BOOK_MISS_GEN)).toBe(RETRY_MISS)
    expect(recordOf({ v: 1, at: 5, miss: 4 })).toEqual({ v: 1, at: 5, miss: 4 })
    const t = 1e12
    const m = new Map([['a', { v: 1, at: t - 1000, miss: 4 }]])
    const store = { m, get: async k => m.get(k), put: async (k, v) => { m.set(k, v) }, del: async k => { m.delete(k) }, keys: async () => [...m.keys()] }
    const get = vi.fn(async url => ({ status: 200, json: url.includes('itunes') ? { results: [] } : { docs: [] } }))
    const info = createBookInfo({ get, store, sleep: async () => {}, now: () => t })
    await info.load()
    const b = { id: 'a', title: W, author: 'Mara Vell', th: 'pic' }
    await info.want([b])
    expect(get).not.toHaveBeenCalled()
    await info.again([b]).done // asked by hand, nobody knows it still: its generation stays
    expect(get).toHaveBeenCalledTimes(2)
    expect(m.get('a')).toEqual({ v: 1, at: t, miss: 4 })
  })
})

describe('book info: summaries are text', () => {
  it('loses markup, links and lists of editions', () => {
    expect(cleanSummary('<p>One &amp; <i>two</i>&#39;s tale&#x2014;long.</p><br/>Next &bogus; &#0;&#xD800;line')).toBe("One & two's tale—long.\n\nNext &bogus; line")
    expect(cleanSummary('A **bold** tale of [Emma][1] and [others](https://x.y/z), long enough. ([source][2])\n[1]: https://a.b\n\n----------\nAlso contained in: X')).toBe('A bold tale of Emma and others, long enough.')
  })
  it('is cut at a word, and says nothing when there is nothing', () => {
    const s = cleanSummary('word '.repeat(2000))
    expect(s.length).toBeLessThanOrEqual(INFO_LIMITS.summary)
    expect(s.endsWith('word…')).toBe(true)
    for (const v of ['Novel', '', null, 5, { value: 3 }]) expect(cleanSummary(v)).toBeUndefined()
  })
  it('is quick on hostile text', () => {
    const t = performance.now()
    for (const s of ['<', '[', '*', '([', '&#', '\n', ' \n', '**a', '[a](']) cleanSummary(s.repeat(20000))
    expect(performance.now() - t).toBeLessThan(1500)
  })
  it('Apple: the same title and author, with something to say', () => {
    const r = (collectionName, artistName, description) => ({ collectionName, artistName, description })
    const want = { title: 'Emma', author: 'Jane Austen' }
    expect(pickApple({ results: [null, r('Emma', 'Other Writer', LONG), r('Emma', 'Jane Austen', 'x'), r('Emma (Unabridged)', 'Someone & Jane Austen', `<b>${LONG}</b>`)] }, want)).toEqual({ title: 'Emma (Unabridged)', author: 'Jane Austen', summary: LONG })
    expect(pickApple({ results: [r('Emma', 'Jane Austen', LONG)] }, { title: 'Emma', author: '' })).toBeNull()
    expect(pickApple(null, want)).toBeNull()
  })
})

describe('book info: stored records', () => {
  it('are checked again on the way out', () => {
    const good = { v: 1, at: 5, title: 'T', author: 'A', year: 1965, published: 'May 1965', summary: 'S', cover: 7, th: 'data:image/jpeg;base64,AAAA', page: 'https://openlibrary.org/works/OL1W', from: 'openlibrary' }
    expect(recordOf(good)).toEqual(good)
    expect(recordOf({ v: 1, at: 5, title: 3, year: 1, cover: 'x', th: 'https://evil', page: 'javascript:1', from: 'x', summary: {}, more: 1 })).toEqual({ v: 1, at: 5 })
    expect(recordOf({ ...good, th: 'data:image/jpeg;base64,' + 'A'.repeat(INFO_LIMITS.cover) }).th).toBeUndefined()
    expect(recordOf({ v: 1, at: 5, miss: 1, title: 'T' })).toEqual({ v: 1, at: 5, miss: 1 })
    for (const r of [null, 'x', { v: 2, at: 5 }, { v: 1 }]) expect(recordOf(r)).toBeNull()
  })
  it('a book a source described in full is not looked up', () => {
    expect(wantsInfo({ title: 'Emma', author: 'A', year: 1815, about: { summary: 'S' } })).toBe(false)
    expect(wantsInfo({ title: 'Emma', author: 'A', year: 1815 })).toBe(true)
    expect(wantsInfo({ title: '!!!' })).toBe(false)
  })
})

describe('book info: looking up', () => {
  const memory = (init = []) => { const m = new Map(init); return { m, get: async k => m.get(k), put: async (k, v) => { m.set(k, v) }, del: async k => { m.delete(k) }, keys: async () => [...m.keys()] } }
  const book = (id, o = {}) => ({ id, title: 'Dune', author: 'Frank Herbert', th: 'pic', ...o })
  const ok = json => ({ status: 200, json })
  // a site that knows Dune: search, the work, Apple
  const site = ({ work = { description: LONG }, docs = [doc('Dune', 'Frank Herbert')], apple = { results: [] } } = {}) => vi.fn(async url => ok(url.includes('/search.json') ? { docs } : url.includes('itunes') ? apple : work))
  const make = o => createBookInfo({ sleep: async () => {}, now: () => 1e12, ...o })

  it('a miss said by the matcher before titles that lost their colon matched is asked again once; what was found stays', async () => {
    const t = 1e12
    const store = memory([['r', { v: 1, at: t - 1000, miss: 1 }], ['a', { v: 1, at: t - 1000, title: 'Dune', author: 'Frank Herbert', year: 1965, summary: LONG, from: 'openlibrary' }]])
    const get = site({ docs: [doc('Dune: Return', 'Frank Herbert')] })
    const info = make({ get, store })
    await info.load()
    await info.want([book('r', { title: 'Dune Return' }), book('a')])
    expect(get.mock.calls.map(c => c[0])).toEqual([searchUrl(book('r', { title: 'Dune Return' })), 'https://openlibrary.org/works/OL1W.json'])
    expect(info.get('r')).toMatchObject({ title: 'Dune: Return', summary: LONG })
    expect(info.get('a')).toMatchObject({ summary: LONG })
    // a miss said now is kept for its month, and says which matcher said it
    const none = memory([['r', { v: 1, at: t - 1000, miss: 1 }]])
    const nobody = site({ docs: [] })
    // loaded first: it is asked because its stored miss is an older matcher's, not because nothing was known
    const first = make({ get: nobody, store: none })
    await first.load()
    expect(first.state(book('r'))).toBe('miss')
    await first.want([book('r')])
    expect(nobody).toHaveBeenCalledTimes(2)
    expect(none.m.get('r')).toEqual({ v: 1, at: t, miss: BOOK_MISS_GEN })
    const later = make({ get: nobody, store: none, now: () => t + 1000 })
    await later.load(); await later.want([book('r')])
    expect(nobody).toHaveBeenCalledTimes(2) // Open Library and Apple, once
    expect(later.state(book('r'))).toBe('miss')
    expect(recordOf({ v: 1, at: 5, miss: 3 })).toEqual({ v: 1, at: 5, miss: 3 })
    expect(recordOf({ v: 1, at: 5, miss: 'x' })).toEqual({ v: 1, at: 5, miss: 1 })
  })

  it('finds a book once, keeps it, and says so', async () => {
    const get = site(); const store = memory(); const onChange = vi.fn()
    const info = make({ get, store, onChange })
    await info.want([book('a'), book('b', { title: '!!!' })])
    expect(info.get('a')).toMatchObject({ author: 'Frank Herbert', year: 1965, summary: LONG, page: 'https://openlibrary.org/works/OL1W', from: 'openlibrary' })
    expect(info.get('a').th).toBeUndefined()
    expect(onChange.mock.calls).toEqual([['a']])
    expect(get.mock.calls.map(c => c[0])).toEqual([searchUrl(book('a')), 'https://openlibrary.org/works/OL1W.json'])
    await info.want([book('a')])
    expect(get).toHaveBeenCalledTimes(2)
    const again = make({ get, store: { ...store, keys: async () => ['a', 'junk'] } })
    await again.load()
    expect(again.get('a').summary).toBe(LONG)
    expect(again.get('junk')).toBeNull()
  })
  it('an unknown author is not sent as a name', async () => {
    const get = site(); const info = make({ get })
    await info.want([book('a', { author: 'Unknown author' })], { unknownAuthor: 'Unknown author' })
    expect(get.mock.calls[0][0]).not.toContain('author=')
    expect(info.get('a').author).toBe('Frank Herbert')
  })
  it('a cover only for a book without one; one that fails costs nothing else', async () => {
    const cover = vi.fn(async () => 'data:image/jpeg;base64,AAAA')
    const info = make({ get: site(), cover })
    await info.want([book('a'), book('b', { th: null })])
    expect(cover.mock.calls).toEqual([[coverUrl(7)]])
    expect(info.get('b').th).toBe('data:image/jpeg;base64,AAAA')
    const bad = make({ get: site(), cover: async () => { throw new Error('x') } })
    await bad.want([book('a', { th: null })])
    expect(bad.get('a')).toMatchObject({ summary: LONG })
  })
  it('asks Apple only for a summary that is missing, no faster than it allows', async () => {
    const apple = { results: [{ collectionName: 'Dune', artistName: 'Frank Herbert', description: LONG }] }
    const slept = []
    const info = make({ get: site({ work: {}, apple }), sleep: async ms => { slept.push(ms) } })
    await info.want([book('a'), book('b')])
    expect(info.get('a')).toMatchObject({ year: 1965, summary: LONG, from: 'apple' })
    expect(slept).toEqual([INFO_LIMITS.gapMs, INFO_LIMITS.appleGapMs])
    const only = make({ get: site({ docs: [], apple }) })
    await only.want([book('a')])
    expect(only.get('a')).toMatchObject({ title: 'Dune', author: 'Frank Herbert', summary: LONG })
  })
  it('Apple being down keeps what Open Library said', async () => {
    const down = docs => async url => { if (url.includes('itunes')) throw new Error('down'); return ok(url.includes('search') ? { docs } : {}) }
    const info = make({ get: down([doc('Dune', 'Frank Herbert')]) })
    await info.want([book('a')])
    expect(info.get('a')).toMatchObject({ year: 1965 })
    // nobody answered in full: not recorded as unknown, so the next visit asks again
    const store = memory()
    await make({ store, get: down([]) }).want([book('a')])
    expect(store.m.size).toBe(0)
  })
  it('a record a site left incomplete is completed another day', async () => {
    let t = 1e12; let up = false; const store = memory()
    const get = vi.fn(async url => { if (url.includes('itunes') && !up) throw new Error('down'); return ok(url.includes('search.json') ? { docs: [doc('Dune', 'Frank Herbert')] } : url.includes('itunes') ? { results: [{ collectionName: 'Dune', artistName: 'Frank Herbert', description: LONG }] } : {}) })
    const visit = async (o = {}) => { const i = make({ get, store, now: () => t, ...o }); await i.load(); await i.want([book('a', o.book)]); return i.get('a') }
    expect(await visit()).toMatchObject({ year: 1965, part: 1 })
    up = true
    expect((await visit()).summary).toBeUndefined()
    t += RETRY_PART + 1
    expect(await visit()).toMatchObject({ summary: LONG })
    expect((await visit()).part).toBeUndefined()
    store.m.clear()
    expect(await visit({ book: { th: null }, cover: async () => { throw new Error('x') } })).toMatchObject({ part: 1, summary: LONG })
  })
  it('completing a record keeps the cover it had, also when the cover site is down that day', async () => {
    const pic = 'data:image/jpeg;base64,AAAA'; const store = memory(); let t = 1e12
    const get = async url => { if (url.includes('itunes')) throw new Error('down'); return ok(url.includes('search.json') ? { docs: [doc('Dune', 'Frank Herbert')] } : {}) }
    // as the catalog hands it over: the looked-up cover is the book's picture once there is one
    const visit = async cover => { const i = make({ get, store, cover, now: () => t }); await i.load(); const info = i.get('a'); await i.want([book('a', { th: info?.th || null, info })]); return i.get('a') }
    expect(await visit(async () => pic)).toMatchObject({ th: pic, part: 1 })
    t += RETRY_PART + 1
    expect(await visit(async () => pic)).toMatchObject({ at: t, th: pic })
    t += RETRY_PART + 1
    expect(await visit(async () => { throw new Error('x') })).toMatchObject({ at: t, th: pic })
  })
  it('a described book whose author is unknown is still looked up', async () => {
    const get = site(); const info = make({ get })
    const told = { year: 1965, about: { summary: 'S' } }
    await info.want([book('a', { ...told, author: 'Unknown author' }), book('b', told)], { unknownAuthor: 'Unknown author' })
    expect([info.get('a')?.author, info.get('b')]).toEqual(['Frank Herbert', null])
  })
  it('turned off in the middle of a book: nothing more is asked, and it goes on when turned on', async () => {
    let on = true; const real = site({ docs: [], work: {} }); const cover = vi.fn()
    const get = vi.fn(async url => { on = false; return real(url) })
    const info = make({ get, cover, enabled: () => on })
    await info.want([book('a')])
    expect([get.mock.calls.length, info.size, cover.mock.calls.length]).toEqual([1, 1, 0])
    on = true
    get.mockImplementation(site())
    await info.want([])
    expect(info.get('a')).toMatchObject({ summary: LONG })
  })
  it('a book nobody knows is asked again only after a month', async () => {
    let t = 1e12; const get = site({ docs: [] }); const store = memory()
    const first = make({ get, store, now: () => t })
    await first.want([book('a')])
    expect([first.get('a'), store.m.get('a')]).toEqual([null, { v: 1, at: t, miss: BOOK_MISS_GEN }])
    const visit = async () => { const i = make({ get, store, now: () => t }); await i.load(); get.mockClear(); await i.want([book('a')]); return get.mock.calls.length }
    expect(await visit()).toBe(0)
    t += RETRY_MISS + 1
    expect(await visit()).toBe(2)
  })
  it('waits when a site is busy, then goes on with the same book', async () => {
    let n = 0; const real = site(); const slept = []
    const info = make({ get: async url => ++n === 1 ? { status: 429, json: null } : real(url), sleep: async ms => { slept.push(ms) } })
    await info.want([book('a')])
    expect(info.get('a')).toBeTruthy()
    expect(slept[0]).toBe(INFO_LIMITS.busyMs)
  })
  it('stops after three failures in a row, at the visit\'s cap, and when turned off', async () => {
    const many = Array.from({ length: 9 }, (_, i) => book('b' + i))
    const down = vi.fn(async () => { throw new Error('offline') })
    await make({ get: down }).want(many)
    expect(down).toHaveBeenCalledTimes(INFO_LIMITS.failures)
    const wrong = vi.fn(async () => ({ status: 500, json: null }))
    await make({ get: wrong }).want(many)
    expect(wrong).toHaveBeenCalledTimes(3)
    const get = site()
    await make({ get, limits: { ...INFO_LIMITS, perVisit: 2 } }).want(many)
    expect(get).toHaveBeenCalledTimes(4)
    const off = site()
    await make({ get: off, enabled: () => false }).want(many)
    expect(off).not.toHaveBeenCalled()
  })
  it('a work page that is gone leaves the rest; full storage keeps it for the visit', async () => {
    const get = async url => url.includes('/works/') ? { status: 404, json: null } : ok(url.includes('itunes') ? {} : { docs: [doc('Dune', 'Frank Herbert')] })
    const info = make({ get, store: { ...memory(), put: async () => { throw new Error('quota') }, keys: async () => { throw new Error('x') } } })
    await info.load()
    await info.want([book('a')])
    expect(info.get('a')).toMatchObject({ year: 1965 })
  })
  it('the book on screen goes first, and stop() empties the queue', async () => {
    const order = []; let release
    const gate = new Promise(resolve => { release = resolve })
    const info = make({ get: async url => { await gate; if (url.includes('search.json')) order.push(/title=(\w+)/.exec(url)[1]); return ok({ docs: [] }) } })
    const done = info.want(['Ant', 'Bee', 'Cat', 'Dog'].map(t => book(t, { title: t })))
    expect(info.first('Dog')).toBe(true)
    expect(info.first('Ant')).toBe(false) // on its way already
    release(); await done
    expect(order).toEqual(['Ant', 'Dog', 'Bee', 'Cat'])
    const idle = make({ get: site(), enabled: () => false })
    await idle.want([book('a')])
    expect(idle.size).toBe(1)
    idle.stop()
    expect(idle.size).toBe(0)
  })
  it('forgets books that left the library a week ago', async () => {
    const at = 1e12 - 8 * 86400e3
    const store = memory([['gone', { v: 1, at, title: 'G' }], ['new', { v: 1, at: 1e12, title: 'N' }], ['here', { v: 1, at, title: 'H' }]])
    const info = make({ get: site(), store })
    await info.load(); await info.prune(new Set(['here']))
    expect([...store.m.keys()]).toEqual(['new', 'here'])
  })
  it('one request: no cookies, no referrer, capped', async () => {
    const answer = (status, body, headers = {}) => vi.fn(async () => new Response(body, { status, headers }))
    const good = answer(200, '{"a":1}')
    expect(await httpGet('https://x.y/', good)).toEqual({ status: 200, json: { a: 1 } })
    expect(good.mock.calls[0][1]).toMatchObject({ credentials: 'omit', referrerPolicy: 'no-referrer' })
    expect(await httpGet('https://x.y/', answer(429, 'busy'))).toEqual({ status: 429, json: null })
    const small = { ...INFO_LIMITS, answer: 5 }
    await expect(httpGet('https://x.y/', answer(200, '{}', { 'content-length': '50' }), small)).rejects.toThrow('too long')
    await expect(httpGet('https://x.y/', answer(200, '{"a":12345}'), small)).rejects.toThrow('too long')
    await expect(httpGet('https://x.y/', answer(200, '<html>'))).rejects.toThrow()
  })
})

describe('book info: looking up again', () => {
  const memory = (init = []) => { const m = new Map(init); return { m, get: async k => m.get(k), put: async (k, v) => { m.set(k, v) }, del: async k => { m.delete(k) }, keys: async () => [...m.keys()] } }
  const book = (id, o = {}) => ({ id, title: 'Dune', author: 'Frank Herbert', th: 'pic', ...o })
  const ok = json => ({ status: 200, json })
  const site = ({ work = { description: LONG }, docs = [doc('Dune', 'Frank Herbert')], apple = { results: [] } } = {}) => vi.fn(async url => ok(url.includes('/search.json') ? { docs } : url.includes('itunes') ? apple : work))
  const T = 1e12
  const make = o => createBookInfo({ sleep: async () => {}, now: () => T, ...o })

  it('asks again now a miss, a record left incomplete, and a failure of this visit; a press says how it went', async () => {
    const store = memory([['a', { v: 1, at: T - 2 * 86400e3, miss: BOOK_MISS_GEN }], ['b', { v: 1, at: T - 1000, title: 'Dune', author: 'Frank Herbert', year: 1965, part: 1, from: 'openlibrary' }]])
    const get = site(); const onSettle = vi.fn()
    const info = make({ get, store, onSettle })
    await info.load()
    expect(info.state(book('a'))).toBe('miss')
    expect(info.state(book('b'))).toBe('part')
    expect(info.state(book('c'))).toBe('queued') // before the first want: about to be asked
    await info.want([book('a'), book('b')])
    expect(get).not.toHaveBeenCalled()
    expect(info.missing([book('a'), book('b')]).map(b => b.id)).toEqual(['a', 'b'])
    const r = info.again([book('a'), book('b')])
    expect(r).toMatchObject({ queued: 2, left: 0 })
    expect(info.forced()).toBe(2) // one waiting, one being asked
    expect(info.state(book('a'))).toBe('queued')
    expect(info.missing([book('a'), book('b')]).map(b => b.id)).toEqual(['a', 'b']) // listed, saying so, until they settle
    await r.done
    expect(info.get('a')).toMatchObject({ summary: LONG })
    expect(info.get('b').part).toBeUndefined()
    expect(onSettle.mock.calls).toEqual([['a'], ['b']])
    expect(info.state(book('a'))).toBe('found')
    expect(info.missing([book('a'), book('b')])).toEqual([])
    expect(info.state(book('a', { th: null }))).toBe('nopic') // Open Library's cover was not fetched for it
    const broken = vi.fn(async () => ({ status: 500, json: null }))
    const bad = make({ get: broken, onSettle })
    await bad.want([book('x')])
    expect(bad.state(book('x'))).toBe('failed')
    await bad.again([book('x')]).done
    expect(broken).toHaveBeenCalledTimes(2)
  })
  it('nobody knows it now: a good record found before stays', async () => {
    const store = memory([['a', { v: 1, at: T - 1000, title: 'Dune', author: 'Frank Herbert', year: 1965, summary: LONG, from: 'openlibrary' }]])
    const info = make({ get: site({ docs: [] }), store })
    await info.load()
    await info.again([book('a')]).done
    expect(info.get('a')).toMatchObject({ summary: LONG, at: T })
  })
  it('past the cap only books asked for again go on, uncounted; at most limits.again a press', async () => {
    const get = vi.fn(async () => ok({ docs: [] }))
    const info = make({ get, limits: { ...INFO_LIMITS, perVisit: 2 } })
    const many = Array.from({ length: 4 }, (_, i) => book('b' + i, { title: 'Book ' + i }))
    await info.want(many)
    expect(info.size).toBe(2)
    // parked past the cap: not "looking up", so it is "no details" with its button
    expect(info.state(many[3])).toBe('idle')
    expect(info.missing(many).map(b => b.id)).toContain('b3')
    const r = info.again([book('x', { title: 'Extra' }), book('y', { title: 'Other' }), book('z', { title: 'Third' })], { limit: 2 })
    expect([r.queued, r.left]).toEqual([2, 1])
    await r.done
    expect(info.size).toBe(2) // the regular ones still wait for the next visit
    expect(info.forced()).toBe(0)
    expect(INFO_LIMITS.again).toBe(200)
  })
  it('refuses a book without a title, one already asked for again, and sends nothing while off', async () => {
    const get = site()
    const info = make({ get, enabled: () => false })
    expect(info.again([book('n', { title: '!!!' })]).queued).toBe(0)
    const r = info.again([book('a'), book('a')])
    expect(r.queued).toBe(1)
    expect(info.again([book('a')]).queued).toBe(0)
    await r.done
    expect(get).not.toHaveBeenCalled()
    expect(info.size).toBe(1)
    expect(info.state(book('full', { about: { summary: LONG }, year: 1965 }))).toBe('own')
    expect(info.state(book('n', { title: '!!!' }))).toBe('none')
  })
  it('three failures in a row stop the visit; a press goes on, and a busy site is still waited for', async () => {
    let n = 0
    const get = vi.fn(async () => (++n <= INFO_LIMITS.failures ? { status: 500, json: null } : ok({ docs: [] })))
    const info = make({ get })
    const many = Array.from({ length: 4 }, (_, i) => book('b' + i, { title: 'Book ' + i }))
    await info.want(many)
    expect(get).toHaveBeenCalledTimes(INFO_LIMITS.failures)
    await info.again([many[0]]).done
    expect(get.mock.calls.length).toBeGreaterThan(INFO_LIMITS.failures)
    let m = 0
    const sleep = vi.fn(async () => {})
    const busy = make({ get: vi.fn(async () => (++m === 1 ? { status: 429, json: null } : ok({ docs: [] }))), sleep })
    await busy.again([book('a')]).done
    expect(sleep).toHaveBeenCalledWith(INFO_LIMITS.busyMs)
  })
})

describe('book info: a book whose user chose what was looked up', () => {
  const memory = (init = []) => { const m = new Map(init); return { m, get: async k => m.get(k), put: async (k, v) => { m.set(k, v) }, del: async k => { m.delete(k) }, keys: async () => [...m.keys()] } }
  const ok = json => ({ status: 200, json })
  const site = () => vi.fn(async url => ok(url.includes('/search.json') ? { docs: [doc('Dune', 'Frank Herbert')] } : { description: LONG }))
  it('is wanted though described in full, and its cover is fetched though it has its own', async () => {
    const full = { id: 'a', title: 'Dune', author: 'Frank Herbert', year: 1965, about: { summary: LONG }, th: 'own' }
    expect(wantsInfo(full)).toBe(false)
    expect(wantsInfo({ ...full, use: 'looked' })).toBe(true)
    const cover = vi.fn(async () => 'data:image/jpeg;base64,AAAA')
    const store = memory()
    const info = createBookInfo({ get: site(), cover, store, sleep: async () => {}, now: () => 1e12 })
    await info.want([{ ...full, about: null }])
    expect(cover).not.toHaveBeenCalled() // it had its own then
    const rec = info.get('a')
    expect(needsCover({ ...full, use: 'looked', info: rec })).toBe(true)
    expect(needsCover({ ...full, info: rec })).toBe(false)
    expect(needsCover({ ...full, use: 'looked', info: { ...rec, th: 'x' } })).toBe(false)
    const get2 = site()
    const later = createBookInfo({ get: get2, cover, store, sleep: async () => {}, now: () => 1e12 })
    await later.load()
    await later.want([{ ...full, use: 'looked', info: rec }])
    expect(cover).toHaveBeenCalledWith(coverUrl(7))
    expect(get2).not.toHaveBeenCalled() // its cover alone: no search
    expect(later.get('a').th).toBe('data:image/jpeg;base64,AAAA')
  })
  it('a cover that is not there is never asked for again; one that could not be fetched waits its turn', async () => {
    const full = { id: 'a', title: 'Dune', author: 'Frank Herbert', year: 1965, about: { summary: LONG }, th: 'own', use: 'looked' }
    const store = memory([['a', { v: 1, at: 1e12, title: 'Dune', cover: 7, summary: LONG, from: 'openlibrary' }]])
    const gone = vi.fn(async () => null)
    const info = createBookInfo({ get: site(), cover: gone, store, sleep: async () => {}, now: () => 1e12 })
    await info.load()
    await info.want([{ ...full, info: info.get('a') }])
    expect(gone).toHaveBeenCalledTimes(1)
    expect(info.get('a').cover).toBeUndefined()
    expect(needsCover({ ...full, info: info.get('a') })).toBe(false)
    const down = vi.fn(async () => { throw new Error('offline') })
    const store2 = memory([['a', { v: 1, at: 1e12, title: 'Dune', cover: 7, summary: LONG, from: 'openlibrary' }]])
    const info2 = createBookInfo({ get: site(), cover: down, store: store2, sleep: async () => {}, now: () => 1e12 })
    await info2.load()
    await info2.want([{ ...full, info: info2.get('a') }])
    expect(info2.get('a')).toMatchObject({ cover: 7, part: 1 })
    expect(needsCover({ ...full, info: info2.get('a') })).toBe(false)
  })
  it('a book that brings all its own details: not asked, not missing, but a press asks about it', async () => {
    const full = { id: 'a', title: 'Dune', author: 'Frank Herbert', year: 1965, about: { summary: LONG }, th: 'own' }
    const get = site()
    const info = createBookInfo({ get, store: memory(), sleep: async () => {}, now: () => 1e12 })
    await info.want([full])
    expect(get).not.toHaveBeenCalled()
    expect(askableBook(full)).toBe(true)
    expect(info.state(full)).toBe('own')
    expect(info.missing([full])).toEqual([])
    await info.again([full]).done
    expect(get).toHaveBeenCalled()
    expect(info.state(full)).toBe('found')
  })
  it('asked for again while the site goes down: could not be asked, and their buttons come back', async () => {
    const get = vi.fn(async () => ({ status: 500, json: null }))
    const onSettle = vi.fn()
    const info = createBookInfo({ get, store: memory(), onSettle, sleep: async () => {}, now: () => 1e12 })
    await info.want([])
    const books = ['a', 'b', 'c', 'd', 'e'].map(id => ({ id, title: 'Book ' + id, author: 'X' }))
    const r = info.again(books)
    await r.done
    expect(get).toHaveBeenCalledTimes(INFO_LIMITS.failures)
    expect(info.forced()).toBe(0)
    expect(books.map(b => info.state(b))).toEqual(Array(5).fill('failed'))
    expect(onSettle).toHaveBeenCalledWith('e')
    expect(info.size).toBe(0)
  })
  it('is asked by its own author, not the looked-up one it shows', async () => {
    const get = site()
    const info = createBookInfo({ get, cover: async () => null, store: memory(), sleep: async () => {}, now: () => 1e12 })
    await info.want([{ id: 'a', title: 'Dune', author: 'F. Herbert', use: 'looked', ownFields: { author: 'Frank Herbert' } }])
    expect(decodeURIComponent(get.mock.calls[0][0])).toContain('author=Frank Herbert')
    // none of its own: the title alone, though it now shows a looked-up author
    const get2 = site()
    const info2 = createBookInfo({ get: get2, cover: async () => null, store: memory(), sleep: async () => {}, now: () => 1e12 })
    await info2.again([{ id: 'b', title: 'Dune', author: 'Frank Herbert', ownFields: {} }]).done
    expect(decodeURIComponent(get2.mock.calls[0][0])).not.toContain('author=')
  })
  it('a press on a book being asked for again asks nothing more; a waiting one takes the cover its user now wants', async () => {
    let release
    const get = vi.fn(url => url.includes('/search.json') ? new Promise(resolve => { release = () => resolve(ok({ docs: [doc('Dune', 'Frank Herbert')] })) }) : Promise.resolve(ok({ description: LONG })))
    const info = createBookInfo({ get, store: memory(), sleep: async () => {}, now: () => 1e12 })
    const b = { id: 'a', title: 'Dune', author: 'Frank Herbert' }
    const r = info.again([b])
    await vi.waitFor(() => expect(get).toHaveBeenCalledTimes(1))
    expect(info.again([b]).queued).toBe(0)
    release(); await r.done
    expect(get.mock.calls.filter(([u]) => u.includes('/search.json'))).toHaveLength(1)
    const cover = vi.fn(async () => 'data:image/jpeg;base64,AAAA')
    const info2 = createBookInfo({ get: site(), cover, store: memory(), sleep: async () => {}, now: () => 1e12, limits: { ...INFO_LIMITS, perVisit: 0 } })
    await info2.want([{ ...b, th: 'own' }])
    expect(info2.size).toBe(1)
    await info2.want([{ ...b, th: 'own', use: 'looked' }])
    await info2.again([{ ...b, th: 'own', use: 'looked' }]).done
    expect(cover).toHaveBeenCalled()
  })
})

describe('book info: picked by hand (matchpick.js)', () => {
  const memory = (init = []) => { const m = new Map(init); return { m, get: async k => m.get(k), put: async (k, v) => { m.set(k, v) }, del: async k => { m.delete(k) }, keys: async () => [...m.keys()] } }
  const ok = json => ({ status: 200, json })
  const book = (id, o = {}) => ({ id, title: 'The Long Field', author: 'Ann Field', th: 'pic', ...o })
  const make = o => createBookInfo({ sleep: async () => {}, now: () => 1e12, ...o })
  const picked = doc('A Field Guide', 'Bea Moor', { key: '/works/OL9W', first_publish_year: 1971, cover_i: 12 })
  // the picked work by its key, an automatic search, its page, Apple
  const site = ({ byKey = [picked], docs = [doc('The Long Field', 'Ann Field')], apple = { results: [] } } = {}) => vi.fn(async url => {
    const u = new URL(url)
    if (u.searchParams.get('q')?.startsWith('key:')) return ok({ docs: byKey })
    if (u.pathname === '/search.json') return ok({ docs })
    if (u.host === 'itunes.apple.com') return ok(apple)
    return ok({ description: LONG })
  })

  it('the picked work is asked for by its key alone', () => {
    expect(pickedUrl('book:OL9W')).toBe('https://openlibrary.org/search.json?q=key%3A%2Fworks%2FOL9W&limit=1&fields=key%2Ctitle%2Cauthor_name%2Cfirst_publish_year%2Ccover_i%2Cedition_count')
    expect(pickedUrl('book:OL9X')).toBeNull()
    expect(pickedUrl('movie:tt0000001')).toBeNull()
  })
  it('the picked work, or null: another key is not it', () => {
    expect(pickedWork({ docs: [picked] }, 'book:OL9W')).toEqual({ key: '/works/OL9W', title: 'A Field Guide', author: 'Bea Moor', year: 1971, cover: 12 })
    expect(pickedWork({ docs: [doc('X', 'Y')] }, 'book:OL9W')).toBeNull()
    expect(pickedWork({ docs: [{ ...picked, author_name: null, cover_i: -1, first_publish_year: 'x' }] }, 'book:OL9W')).toEqual({ key: '/works/OL9W', title: 'A Field Guide' })
    expect(pickedWork({ docs: [picked] }, 'book:x')).toBeNull()
    expect(pickedWork(null, 'book:OL9W')).toBeNull()
  })
  it('the picker\'s list: valid works, capped, each once', () => {
    const many = Array.from({ length: 20 }, (_, n) => doc('Work ' + n, 'Ann Field', { key: `/works/OL${100 + n}W` }))
    const list = listWorks({ docs: [picked, picked, doc('No author', 'x', { key: '/works/OL5W', author_name: null }), doc('Bad key', 'x', { key: '/books/OL5M' }), doc('One', 'Ann Field', { key: '/works/OL6W', edition_count: 1, cover_i: null, first_publish_year: null }), null, ...many] })
    expect(list).toHaveLength(INFO_LIMITS.candidates)
    expect(list[0]).toEqual({ pick: 'book:OL9W', title: 'A Field Guide', year: 1971, line: 'Bea Moor · 50 editions', art: coverUrl(12), from: 'openlibrary' })
    expect(list[1]).toEqual({ pick: 'book:OL6W', title: 'One', line: 'Ann Field · 1 edition', from: 'openlibrary' })
    expect(listWorks({ docs: 'x' })).toEqual([])
    // a work known by a main title in another language says its subtitle too, so it can be told
    expect(listWorks({ docs: [doc('La Torre Lejana', 'Bea Moor', { key: '/works/OL7W', subtitle: 'Las Tierras Grises' })] })[0].title).toBe('La Torre Lejana: Las Tierras Grises')
    expect(listWorks({ docs: [doc('T', 'Bea Moor', { key: '/works/OL7W', subtitle: 'x'.repeat(500) })] })[0].title).toHaveLength(INFO_LIMITS.text)
    expect(listWorks({ docs: [doc('T', 'Bea Moor', { key: '/works/OL7W', subtitle: 5 })] })[0].title).toBe('T')
    expect(recordPick({ page: 'https://openlibrary.org/works/OL9W' })).toBe('book:OL9W')
    expect(recordPick({})).toBeUndefined()
    expect(recordPick(null)).toBeUndefined()
  })
  it('records keep the pick they answer; an older record loads unchanged', () => {
    const base = { v: 1, at: 5, title: 'T', from: 'openlibrary' }
    expect(recordOf({ ...base, pk: 'book:OL9W' })).toEqual({ ...base, pk: 'book:OL9W' })
    expect(recordOf({ ...base, pk: 'movie:tt0000001' })).toEqual(base)
    expect(recordOf({ v: 1, at: 5, miss: 1, pk: 'book:OL9W' })).toEqual({ v: 1, at: 5, miss: 1, pk: 'book:OL9W' })
    expect(recordOf({ v: 1, at: 5, miss: BOOK_MISS_GEN, pk: 'book:OL9W' })).toEqual({ v: 1, at: 5, miss: BOOK_MISS_GEN, pk: 'book:OL9W' })
    // a pick is never matched by title: its miss of the matcher before small words were let go still holds
    expect(recordOf({ v: 1, at: 5, miss: MISS_GEN, pk: 'book:OL9W' })).toEqual({ v: 1, at: 5, miss: BOOK_MISS_GEN, pk: 'book:OL9W' })
    expect(recordOf(base)).toEqual(base)
    expect(askableBook({ title: '', pick: 'book:OL9W' })).toBe(true)
    expect(askableBook({ title: '', pick: 'book:x' })).toBe(false)
  })
  it('a picked book is asked for by its key; its record carries the pick, and the author follows it', async () => {
    const get = site({ apple: { results: [{ collectionName: 'A Field Guide', artistName: 'Bea Moor', description: LONG + ' Apple.' }] } })
    const store = memory()
    const info = make({ get, store })
    const b = book('a', { pick: 'book:OL9W', use: 'looked' })
    await info.want([b])
    expect(get.mock.calls.map(c => c[0])).toEqual([pickedUrl('book:OL9W'), 'https://openlibrary.org/works/OL9W.json'])
    const rec = info.get('a', 'book:OL9W')
    expect(rec).toMatchObject({ pk: 'book:OL9W', title: 'A Field Guide', author: 'Bea Moor', year: 1971, page: 'https://openlibrary.org/works/OL9W', summary: LONG })
    expect(store.m.get('a')).toEqual(rec)
    // not the automatic one's, nor another pick's
    expect(info.get('a')).toBeNull()
    expect(info.get('a', 'book:OL8W')).toBeNull()
    expect(info.state(b)).toBe('found')
    expect(info.state(book('a'))).not.toBe('found')
    // asked again: by its key, never by its name
    await info.again([b]).done
    expect(get.mock.calls.filter(c => c[0].includes('title='))).toEqual([])
    // its summary from Apple, asked by the picked work's title and author
    const bare = site({ apple: { results: [{ collectionName: 'A Field Guide', artistName: 'Bea Moor', description: LONG + ' Apple.' }] } })
    bare.mockImplementation(async url => url.endsWith('OL9W.json') ? ok({}) : site({ apple: { results: [{ collectionName: 'A Field Guide', artistName: 'Bea Moor', description: LONG + ' Apple.' }] } })(url))
    const i2 = make({ get: bare })
    await i2.want([b])
    expect(bare.mock.calls.at(-1)[0]).toBe(appleUrl({ title: 'A Field Guide', author: 'Bea Moor' }))
    expect(i2.get('a', 'book:OL9W')).toMatchObject({ summary: LONG + ' Apple.', from: 'apple' })
  })
  it('a book only to read: the same questions, Apple asked among its ebooks, whose titles stand under another name', async () => {
    const get = vi.fn(async url => url.startsWith('https://itunes') ? ok({ results: [{ trackName: 'The Glass Orchard', artistName: 'Lena Ward', description: LONG }] }) : ok({ docs: [] }))
    const info = make({ get })
    const b = { id: 't', title: 'The Glass Orchard', author: 'Lena Ward', ownFields: { author: 'Lena Ward' }, forms: { read: true, listen: false }, isbn: '9780306406157' }
    await info.want([b])
    expect(get.mock.calls.map(c => c[0])).toEqual([searchUrl(b), appleUrl({ ...b, text: true })])
    expect(get.mock.calls.join()).not.toContain('9780306406157')
    expect(info.get('t')).toMatchObject({ summary: LONG, from: 'apple' })
  })
  it('another pick is asked again; back to automatic asks by name; tried per pick', async () => {
    const get = site({ byKey: [picked, doc('Other', 'Cy Rowe', { key: '/works/OL8W' })] })
    const info = make({ get })
    await info.want([book('a', { pick: 'book:OL9W' })])
    await info.want([book('a', { pick: 'book:OL8W' })])
    expect(get.mock.calls.at(-2)[0]).toBe(pickedUrl('book:OL8W'))
    expect(info.get('a', 'book:OL8W')).toMatchObject({ title: 'Other', pk: 'book:OL8W' })
    await info.want([book('a')])
    expect(get.mock.calls.some(c => c[0].includes('title=The%20Long%20Field'))).toBe(true)
    expect(info.get('a')).toMatchObject({ title: 'The Long Field' })
    expect(info.get('a').pk).toBeUndefined()
    // a site down for one pick leaves the other's question its own
    let n = 0
    const flaky = vi.fn(async url => { if (++n === 1) throw new Error('down'); return site()(url) })
    const i3 = make({ get: flaky })
    await i3.want([book('b', { pick: 'book:OL9W' })])
    expect(i3.state(book('b', { pick: 'book:OL9W' }))).toBe('failed')
    expect(i3.state(book('b'))).not.toBe('failed')
  })
  it('a picked key nobody knows is a miss under the pick; it does not keep another pick\'s record', async () => {
    const store = memory()
    const first = make({ get: site(), store })
    await first.want([book('a', { pick: 'book:OL9W' })])
    const gone = site({ byKey: [] })
    const info = make({ get: gone, store })
    await info.load()
    await info.want([book('a', { pick: 'book:OL7W' })])
    expect(gone.mock.calls.map(c => c[0])).toEqual([pickedUrl('book:OL7W')]) // Apple not asked
    expect(info.state(book('a', { pick: 'book:OL7W' }))).toBe('miss')
    expect(info.get('a', 'book:OL9W')).toBeNull()
    expect(store.m.get('a')).toMatchObject({ miss: BOOK_MISS_GEN, pk: 'book:OL7W' })
    // that miss is this matcher's: kept for RETRY_MISS, not asked again on the next visit
    const later = make({ get: gone, store })
    await later.load()
    await later.want([book('a', { pick: 'book:OL7W' })])
    expect(gone).toHaveBeenCalledTimes(1)
    expect(later.state(book('a', { pick: 'book:OL7W' }))).toBe('miss')
    // the same pick missing now keeps what it found before
    const again = make({ get: gone, store: memory([['a', { v: 1, at: 1, title: 'A Field Guide', page: 'https://openlibrary.org/works/OL9W', from: 'openlibrary', pk: 'book:OL9W' }]]) })
    await again.load()
    await again.again([book('a', { pick: 'book:OL9W' })]).done
    expect(again.get('a', 'book:OL9W')).toMatchObject({ title: 'A Field Guide' })
  })
  it('a pick made while asked for again asks anew', async () => {
    let release
    const gate = new Promise(resolve => { release = resolve })
    const real = site()
    const get = vi.fn(async url => { await gate; return real(url) })
    const info = make({ get })
    const first = info.again([book('a')])
    expect(info.again([book('a')]).queued).toBe(0)
    expect(info.again([book('a', { pick: 'book:OL9W' })]).queued).toBe(1)
    release()
    await first.done
    expect(info.get('a', 'book:OL9W')).toMatchObject({ title: 'A Field Guide' })
  })

  it('a pick that arrives for a book queued for its cover alone asks for the picked work', async () => {
    let release
    const gate = new Promise(resolve => { release = resolve })
    const real = site()
    const get = vi.fn(async url => { await gate; return real(url) })
    const store = memory([['b', { v: 1, at: 1e12, title: 'The Long Field', cover: 7, from: 'openlibrary' }]])
    const info = make({ get, store })
    await info.load()
    const looked = book('b', { use: 'looked', info: { cover: 7 } })
    const first = info.want([book('x', { title: 'Other' }), looked])
    info.want([{ ...looked, pick: 'book:OL9W' }])
    release()
    await first
    expect(get.mock.calls.map(c => c[0])).toContain(pickedUrl('book:OL9W'))
    expect(info.get('b', 'book:OL9W')).toMatchObject({ title: 'A Field Guide', pk: 'book:OL9W' })
  })
  it('back to automatic from another tab (a want, no press) asks the automatic question again', async () => {
    const get = site()
    const info = make({ get })
    await info.want([book('a')])
    await info.want([book('a', { pick: 'book:OL9W' })])
    expect(info.get('a', 'book:OL9W')).toMatchObject({ pk: 'book:OL9W' })
    const n = get.mock.calls.length
    await info.want([book('a')]) // the pick cleared by sync
    expect(get.mock.calls.length).toBeGreaterThan(n)
    expect(info.get('a')).toMatchObject({ title: 'The Long Field' })
  })

  describe('the picker\'s search', () => {
    it('the picker searches everything (q), the title and author typed and nothing else', () => {
      expect(pickerUrl({ title: 'Grey Lands', author: 'Bea Moor' })).toBe('https://openlibrary.org/search.json?q=Grey%20Lands%20Bea%20Moor&limit=10&fields=key%2Ctitle%2Csubtitle%2Cauthor_name%2Cfirst_publish_year%2Ccover_i%2Cedition_count')
      expect(new URL(pickerUrl({ title: 'Grey Lands' })).searchParams.get('q')).toBe('Grey Lands')
      // the search's own syntax is not the user's: a colon is a space, the typed length capped
      expect(new URL(pickerUrl({ title: 'Night Harbor: Return', author: 'key:x' })).searchParams.get('q')).toBe('Night Harbor Return key x')
      expect(new URL(pickerUrl({ title: 'x'.repeat(300), author: 'y'.repeat(300) })).searchParams.get('q')).toBe('x'.repeat(150) + ' ' + 'y'.repeat(100))
    })
    it('a work whose main title is not the one typed still comes as a candidate', async () => {
      const far = doc('La Torre Lejana', 'Bea Moor', { key: '/works/OL7W', subtitle: 'Las Tierras Grises', edition_count: 71 })
      // a fielded title search does not find it; a search of everything does
      const get = vi.fn(async url => ok({ docs: new URL(url).searchParams.get('q') ? [far] : [] }))
      const r = await make({ get }).candidates({ title: 'The Grey Lands', author: 'Bea Moor' })
      expect(get.mock.calls.map(c => c[0])).toEqual([pickerUrl({ title: 'The Grey Lands', author: 'Bea Moor' })])
      expect(r.list).toEqual([{ pick: 'book:OL7W', title: 'La Torre Lejana: Las Tierras Grises', year: 1965, line: 'Bea Moor · 71 editions', art: coverUrl(7), from: 'openlibrary' }])
    })
    it('sends the title and author typed; lists the works', async () => {
      const get = site({ docs: [picked] })
      const info = make({ get })
      const r = await info.candidates({ title: 'Field Guide', author: 'Bea Moor' })
      expect(get.mock.calls.map(c => c[0])).toEqual([pickerUrl({ title: 'Field Guide', author: 'Bea Moor' })])
      expect(r).toEqual({ list: listWorks({ docs: [picked] }) })
      expect(info.size).toBe(0)
    })
    it('off, failed, down after three, try again, busy without sleeping, a gap between searches', async () => {
      const get = vi.fn()
      expect(await make({ get, enabled: () => false }).candidates({ title: 'x' })).toEqual({ list: [], error: 'off' })
      expect(get).not.toHaveBeenCalled()
      let fail = true; let t = 1e12; const slept = []
      const flaky = vi.fn(async () => { if (fail) throw new Error('offline'); return ok({ docs: [picked] }) })
      const info = make({ get: flaky, now: () => t, sleep: async ms => { slept.push(ms); t += ms } })
      for (let n = 0; n < 3; n++) expect(await info.candidates({ title: 'x' })).toEqual({ list: [], error: 'failed' })
      expect(slept).toEqual([INFO_LIMITS.gapMs, INFO_LIMITS.gapMs])
      expect(await info.candidates({ title: 'x' })).toEqual({ list: [], error: 'down' })
      expect(flaky).toHaveBeenCalledTimes(3)
      fail = false
      expect((await info.candidates({ title: 'x' }, { retry: true })).list).toHaveLength(1)
      const busy = make({ get: async () => ({ status: 429, json: null }), now: () => 5, sleep: async ms => { slept.push(ms) } })
      slept.length = 0
      expect(await busy.candidates({ title: 'x' })).toEqual({ list: [], error: 'busy', until: 5 + INFO_LIMITS.busyMs })
      expect(slept).toEqual([])
      // turned off between the press and the request
      let calls = 0
      const off = vi.fn()
      expect(await make({ get: off, enabled: () => ++calls === 1 }).candidates({ title: 'x' })).toEqual({ list: [], error: 'off' })
      expect(off).not.toHaveBeenCalled()
    })
    it('shares Open Library\'s clock and its wait with the queue', async () => {
      let t = 1e12
      const at = []
      const real = site()
      const get = vi.fn(async url => { if (url.includes('openlibrary.org')) at.push(t); return real(url) })
      const info = make({ get, now: () => t, sleep: async ms => { t += ms } })
      // the queue asks a book; a search right after it waits a gap from the queue's last request
      await info.want([book('a')])
      await info.candidates({ title: 'x' })
      for (let n = 1; n < at.length - 1; n++) expect(at[n + 1] - at[n]).toBeGreaterThanOrEqual(0)
      expect(at.at(-1) - at.at(-2)).toBeGreaterThanOrEqual(INFO_LIMITS.gapMs)
      // a "too many requests" the queue was told: the picker says so, asks nothing
      let release
      const gate = new Promise(resolve => { release = resolve })
      let once = true
      const told = vi.fn(async url => { if (once && url.includes('openlibrary.org')) { once = false; return { status: 429, json: null } } return real(url) })
      // the queue sleeps through its wait until let go
      const q = make({ get: told, now: () => t, sleep: ms => ms >= INFO_LIMITS.busyMs ? gate : Promise.resolve() })
      const waiting = q.want([book('b')])
      await new Promise(resolve => setTimeout(resolve, 0))
      expect(told).toHaveBeenCalledTimes(1)
      expect(await q.candidates({ title: 'x' })).toEqual({ list: [], error: 'busy', until: t + INFO_LIMITS.busyMs })
      expect(told).toHaveBeenCalledTimes(1)
      release()
      await waiting
      expect(q.get('b')).toMatchObject({ from: 'openlibrary' })
      // one the picker was told: the queue waits it out before asking
      let u = 5e12
      const first = []
      const one = vi.fn(async url => { first.push(u); return first.length === 1 ? { status: 429, json: null } : real(url) })
      const p = make({ get: one, now: () => u, sleep: async ms => { u += ms } })
      expect(await p.candidates({ title: 'x' })).toMatchObject({ error: 'busy' })
      await p.want([book('c')])
      expect(first[1] - first[0]).toBeGreaterThanOrEqual(INFO_LIMITS.busyMs)
    })
    it('the queue and the picker waking at the same moment do not both ask: one waits a gap more', async () => {
      // a clock that moves to the end of each sleep, sleeps running side by side as real ones do
      let t = 1e12
      const sleep = ms => { const end = t + ms; return new Promise(resolve => setTimeout(() => { t = Math.max(t, end); resolve() }, 0)) }
      const at = []
      const real = site()
      const get = vi.fn(async url => { if (url.startsWith('https://openlibrary.org/')) at.push({ t, picker: url.includes('q=') }); return real(url) })
      const info = make({ get, now: () => t, sleep })
      const q = info.want([book('a'), book('b', { title: 'Second' })])
      await new Promise(resolve => setTimeout(resolve, 0)) // the first book asked; the queue waits its gap
      const c = info.candidates({ title: 'x' })
      await Promise.all([q, c])
      const mine = at.filter(x => x.picker)
      expect(mine).toHaveLength(1)
      for (const x of at.filter(x => !x.picker)) expect(Math.abs(x.t - mine[0].t)).toBeGreaterThanOrEqual(INFO_LIMITS.gapMs)
    })
  })
})
