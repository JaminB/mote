import { describe, it, expect } from 'vitest'
import {
  PICK_ANY, validPick, anyPick, pickSite, pickId, pickerGate, pickerQuery, cleanQuery, orderCandidates, isCurrent,
  pickerModel, pickToast, PICK_TEXT, QUERY_LIMITS
} from '../js/matchpick.js'
import { UNKNOWN_SHOW, UNKNOWN_ARTIST } from '../js/catalog.js'
import { UNKNOWN_AUTHOR } from '../js/books.js'

const cand = (pick, title, year, o = {}) => ({ pick, title, year, from: 'cinemeta', ...o })

describe('matchpick: the pick and its formats', () => {
  it('each kind takes its own format only', () => {
    expect(validPick('movie', 'movie:tt0012345')).toBe(true)
    expect(validPick('movie', 'movie:tt0012345678')).toBe(true)
    expect(validPick('show', 'show:tm123')).toBe(true)
    expect(validPick('show', 'show:tt0012345')).toBe(true)
    expect(validPick('album', 'album:123456789012')).toBe(true)
    expect(validPick('book', 'book:OL123W')).toBe(true)
    for (const [kind, bad] of [['movie', 'movie:tt123'], ['movie', 'movie:tt00123456789'], ['movie', 'show:tt0012345'], ['movie', 'movie:nm0012345'],
      ['show', 'movie:tt0012345'], ['show', 'show:tm'], ['show', 'show:tm1234567890'], ['show', 'show:123'], ['album', 'album:'], ['album', 'album:1234567890123'],
      ['album', 'album:12a'], ['book', 'book:OL123M'], ['book', 'book:OLW'], ['book', 'book:/works/OL1W'], ['movie', ' movie:tt0012345'], ['movie', 5], ['movie', null], ['other', 'other:1']]) {
      expect(validPick(kind, bad)).toBe(false)
    }
    expect(anyPick('show:tm1')).toBe(true)
    expect(anyPick('show:1')).toBe(false)
    expect(anyPick(7)).toBe(false)
    expect(PICK_ANY.test('movie:tt0012345')).toBe(true)
    expect(PICK_ANY.test('movie:tt0012345/../x')).toBe(false)
    expect(PICK_ANY.test('film:tt0012345')).toBe(false)
  })
  it('the site and the bare id', () => {
    expect(pickSite('movie:tt0012345')).toBe('cinemeta')
    expect(pickSite('show:tt0012345')).toBe('cinemeta')
    expect(pickSite('show:tm77')).toBe('tvmaze')
    expect(pickSite('album:5')).toBe('apple')
    expect(pickSite('book:OL5W')).toBe('openlibrary')
    expect(pickSite('book:x')).toBeNull()
    expect(pickId('show:tm77')).toBe('77')
    expect(pickId('show:tt0012345')).toBe('tt0012345')
    expect(pickId('album:5')).toBe('5')
    expect(pickId('book:OL5W')).toBe('OL5W')
    expect(pickId('nothing')).toBe('')
  })
})

describe('matchpick: when the picker is offered', () => {
  it('four outcomes', () => {
    expect(pickerGate({ on: false, online: true, here: true })).toBe('off')
    expect(pickerGate({ on: true, online: true, here: true, scope: 'lib1' })).toBe('linked')
    expect(pickerGate({ on: true, online: true, here: false })).toBe('linked')
    expect(pickerGate({ on: true, online: false, here: true })).toBe('offline')
    expect(pickerGate({ on: true, online: true, here: true })).toBeNull()
  })
})

describe('matchpick: the fields', () => {
  it('prefilled from the item, never a placeholder name', () => {
    expect(pickerQuery('movie', { title: 'First Light', year: 1931 })).toEqual({ title: 'First Light', year: '1931' })
    expect(pickerQuery('movie', { title: 'First Light', year: 12 })).toEqual({ title: 'First Light', year: '' })
    expect(pickerQuery('show', { title: UNKNOWN_SHOW })).toEqual({ title: '', year: '' })
    expect(pickerQuery('album', { title: 'Harbour Lights', artist: 'The Quiet Engine' })).toEqual({ artist: 'The Quiet Engine', title: 'Harbour Lights' })
    expect(pickerQuery('album', { title: 'Harbour Lights', artist: UNKNOWN_ARTIST })).toEqual({ artist: '', title: 'Harbour Lights' })
    // a book's own author, not one a lookup gave it
    expect(pickerQuery('book', { title: 'The Long Field', author: 'Looked Up', ownFields: { author: 'Ann Field' } })).toEqual({ title: 'The Long Field', author: 'Ann Field' })
    expect(pickerQuery('book', { title: 'The Long Field', author: UNKNOWN_AUTHOR })).toEqual({ title: 'The Long Field', author: '' })
    expect(pickerQuery('book', null)).toEqual({ title: '', author: '' })
  })
  it('cleaned and capped; no name, no search', () => {
    expect(cleanQuery('movie', { title: '  First   Light ', year: ' 1931 ' })).toEqual({ title: 'First Light', year: 1931 })
    expect(cleanQuery('movie', { title: 'First Light', year: '19311' })).toEqual({ title: 'First Light' })
    expect(cleanQuery('movie', { title: 'First Light', year: '1500' })).toEqual({ title: 'First Light' })
    expect(cleanQuery('show', { title: 'x'.repeat(400) }).title).toHaveLength(QUERY_LIMITS.title)
    expect(cleanQuery('album', { title: 'Harbour', artist: 'a'.repeat(300), year: '1999' })).toEqual({ title: 'Harbour', artist: 'a'.repeat(QUERY_LIMITS.name) })
    expect(cleanQuery('book', { title: 'Field', author: ' Ann ' })).toEqual({ title: 'Field', author: 'Ann' })
    expect(cleanQuery('book', { title: 'Field', author: '' })).toEqual({ title: 'Field' })
    expect(cleanQuery('movie', { title: '  ', year: '1931' })).toBeNull()
    expect(cleanQuery('movie', { title: '!!!' })).toBeNull()
    expect(cleanQuery('movie', null)).toBeNull()
  })
})

describe('matchpick: the answers', () => {
  const list = [cand('movie:tt0000001', 'Echo', 1990), cand('movie:tt0000002', 'Echo', 1931), cand('movie:tt0000003', 'Echo', 1932), cand('movie:tt0000004', 'Echo'), cand('movie:tt0000005', 'Echo', 1931)]
  it('current first, then the year, a year either way, the site\'s order', () => {
    expect(orderCandidates(list, { year: 1931 }).map(c => c.pick.slice(-1))).toEqual(['2', '5', '3', '1', '4'])
    expect(orderCandidates(list, { year: 1931, current: 'movie:tt0000004' }).map(c => c.pick.slice(-1))).toEqual(['4', '2', '5', '3', '1'])
    expect(orderCandidates(list, {}).map(c => c.pick.slice(-1))).toEqual(['1', '2', '3', '4', '5'])
    expect(orderCandidates(null)).toEqual([])
  })
  it('the current one: the pick, else the record\'s id, else its title and year', () => {
    const c = cand('movie:tt0000002', 'Echo: Part Two', 1931)
    expect(isCurrent(c, null, 'movie:tt0000002')).toBe(true)
    expect(isCurrent(c, { id: 'movie:tt0000002' }, 'movie:tt0000001')).toBe(false)
    expect(isCurrent(c, { id: 'movie:tt0000002' })).toBe(true)
    expect(isCurrent(c, { id: 'movie:tt0000009', title: 'Echo: Part Two', year: 1931 })).toBe(false)
    expect(isCurrent(c, { title: 'Echo - Part Two', year: 1931 })).toBe(true)
    expect(isCurrent(c, { title: 'Echo: Part Two', year: 1932 })).toBe(false)
    expect(isCurrent(c, { miss: 1 })).toBe(false)
    expect(isCurrent(c, null)).toBe(false)
    expect(isCurrent({}, { id: 'x' })).toBe(false)
    expect(isCurrent(c, { title: '' })).toBe(false)
  })
})

describe('matchpick: the sheet', () => {
  const film = { title: 'Echo', year: 1931 }
  it('idle: prefilled fields, the item said, the note', () => {
    const m = pickerModel({ kind: 'movie', item: film })
    expect(m.heading).toBe('pick a match')
    expect(m.said).toBe('Echo · 1931')
    expect(m.fields).toEqual([{ key: 'title', label: 'name', value: 'Echo', numeric: false }, { key: 'year', label: 'year', value: '1931', numeric: true }])
    expect(m.status).toEqual({ text: '', action: null })
    expect(m.search.disabled).toBe(false)
    expect(m.rows).toEqual([])
    expect(m.note).toBe('Sent to Cinemeta: the name only. The year sorts the answers here.')
    expect(m.reset).toBe(false)
  })
  it('nameless: asks for a name', () => {
    const m = pickerModel({ kind: 'show', item: { title: UNKNOWN_SHOW } })
    expect(m.status.text).toBe(PICK_TEXT.idle)
    expect(m.said).toBe('')
    expect(m.note).toMatch(/TVmaze/)
  })
  it('asking, found, nothing', () => {
    expect(pickerModel({ kind: 'movie', item: film, phase: 'asking' })).toMatchObject({ status: { text: 'Asking Cinemeta…' }, search: { disabled: true } })
    const done = pickerModel({ kind: 'movie', item: film, phase: 'done', site: 'cinemeta', list: [cand('movie:tt0000001', 'Echo', 1990, { art: 'a' }), cand('movie:tt0000002', 'Echo', 1931)], rec: { id: 'movie:tt0000001' } })
    expect(done.status).toEqual({ text: '2 found at Cinemeta.', action: null })
    expect(done.rows).toEqual([
      { pick: 'movie:tt0000001', title: 'Echo', sub: '1990', art: 'a', current: true },
      { pick: 'movie:tt0000002', title: 'Echo', sub: '1931', art: undefined, current: false }])
    expect(pickerModel({ kind: 'movie', item: film, phase: 'done', site: 'cinemeta', list: [] }).status.text).toBe('Nothing found at Cinemeta. Try another name.')
  })
  it('the year typed sorts, without asking again', () => {
    const list = [cand('movie:tt0000001', 'Echo', 1990), cand('movie:tt0000002', 'Echo', 1931)]
    expect(pickerModel({ kind: 'movie', item: film, form: { title: 'Echo', year: '1990' }, phase: 'done', list }).rows[0].pick).toBe('movie:tt0000001')
    expect(pickerModel({ kind: 'movie', item: film, form: { title: 'Echo', year: '1931' }, phase: 'done', list }).rows[0].pick).toBe('movie:tt0000002')
  })
  it('a show TVmaze answered may ask Cinemeta; its lines', () => {
    const m = pickerModel({ kind: 'show', item: film, phase: 'done', site: 'tvmaze', list: [cand('show:tm1', 'Echo', 2011, { when: '2011–2019', line: 'Network · Drama', from: 'tvmaze' })] })
    expect(m.status).toEqual({ text: '1 found at TVmaze.', action: 'cinemeta' })
    expect(m.rows[0].sub).toBe('2011–2019 · Network · Drama')
    expect(pickerModel({ kind: 'show', item: film, phase: 'done', site: 'cinemeta', list: [] }).status.action).toBeNull()
    expect(pickerModel({ kind: 'movie', item: film, phase: 'done', site: 'cinemeta', list: [] }).status.action).toBeNull()
  })
  it('errors: did not answer (try again), busy (search waits), off', () => {
    expect(pickerModel({ kind: 'movie', item: film, phase: 'error', error: 'failed', site: 'cinemeta' }).status).toEqual({ text: 'Cinemeta did not answer.', action: 'retry' })
    expect(pickerModel({ kind: 'movie', item: film, phase: 'error', error: 'down', site: 'cinemeta' }).status.action).toBe('retry')
    const busy = pickerModel({ kind: 'album', item: { title: 'Harbour', artist: 'Quiet' }, phase: 'error', error: 'busy', site: 'apple', until: 60, now: 10 })
    expect(busy.status).toEqual({ text: 'Apple is busy. Try again in a minute.', action: null })
    expect(busy.search.disabled).toBe(true)
    // the wait over: search again, and "try again"
    expect(pickerModel({ kind: 'album', item: {}, phase: 'error', error: 'busy', site: 'apple', until: 60, now: 61 })).toMatchObject({ search: { disabled: false }, status: { text: 'Apple may be asked again.', action: 'retry' } })
    expect(pickerModel({ kind: 'movie', item: film, phase: 'error', error: 'off', on: false })).toMatchObject({ status: { text: PICK_TEXT.off, action: null }, search: { disabled: true } })
    // lookups turned off while the sheet is open, whatever it was doing; turned on again, the search is offered again
    expect(pickerModel({ kind: 'movie', item: film, phase: 'done', list: [], on: false })).toMatchObject({ status: { text: PICK_TEXT.off }, search: { disabled: true } })
    expect(pickerModel({ kind: 'movie', item: film, phase: 'error', error: 'off' })).toMatchObject({ status: { text: 'Lookups are on again.', action: 'retry' }, search: { disabled: false } })
  })
  it('offline: says so, cannot search, can still go back to automatic', () => {
    const m = pickerModel({ kind: 'movie', item: film, offline: true, pick: 'movie:tt0000002' })
    expect(m.status.text).toBe(PICK_TEXT.offline)
    expect(m.search.disabled).toBe(true)
    expect(m.reset).toBe(true)
  })
  it('album and book fields, said and notes', () => {
    const al = pickerModel({ kind: 'album', item: { title: 'Harbour', artist: 'Quiet', year: 1999 } })
    expect(al.fields.map(f => [f.key, f.label, f.value])).toEqual([['artist', 'artist', 'Quiet'], ['title', 'album', 'Harbour']])
    expect(al.said).toBe('Harbour · Quiet · 1999')
    expect(al.note).toBe('Sent to Apple: the artist and the album\'s name.')
    const bk = pickerModel({ kind: 'book', item: { title: 'Field', author: 'X', ownFields: { author: 'Ann' } }, pick: 'book:OL1W' })
    expect(bk.fields.map(f => [f.key, f.value])).toEqual([['title', 'Field'], ['author', 'Ann']])
    expect(bk.said).toBe('Field · Ann')
    expect(bk.note).toBe('Sent to Open Library: the title and the author.')
    expect(bk.reset).toBe(true)
    // a pick of another kind is none
    expect(pickerModel({ kind: 'book', item: {}, pick: 'movie:tt0000001' }).reset).toBe(false)
    expect(pickerModel({ kind: 'other', item: {} }).fields).toEqual([])
  })
  it('the stored pick marks the current row', () => {
    const list = [cand('movie:tt0000001', 'Echo', 1990), cand('movie:tt0000002', 'Echo', 1931)]
    const m = pickerModel({ kind: 'movie', item: film, phase: 'done', list, pick: 'movie:tt0000001', rec: { id: 'movie:tt0000002' } })
    expect(m.rows.map(r => r.current)).toEqual([true, false])
  })
  it('the toast', () => {
    expect(pickToast({})).toBe('Matched.')
    expect(pickToast()).toBe('Matched.')
    expect(pickToast({ use: 'looked' })).toBe('Matched.')
    expect(pickToast({ use: 'own' })).toBe('Matched. It still shows its own details.')
  })
})
