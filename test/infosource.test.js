import { describe, it, expect } from 'vitest'
import {
  HOSTS, lookupState, needsInfo, sourceChoice, lookupModel, missingLine, missingTab, lookAllLabel, stateWords, againToast, bookSummary
} from '../js/infosource.js'
import { UNKNOWN_SHOW, UNKNOWN_ARTIST, VARIOUS } from '../js/catalog.js'

const P = 'https://images.metahub.space/poster/medium/tt0000001/img'
const film = (o = {}) => ({ kind: 'movie', id: 'first-light~1931', title: 'First Light', year: 1931, ...o })

describe('infosource: where a lookup stands', () => {
  it('every state, in order', () => {
    expect(lookupState({ wants: false, pending: true, rec: { poster: P } })).toBe('none')
    expect(lookupState({ pending: true, rec: { miss: 1 } })).toBe('queued')
    expect(lookupState({ rec: { miss: 1 } })).toBe('miss')
    expect(lookupState({ rec: { part: 1, art: 'a' } })).toBe('part')
    expect(lookupState({ rec: { poster: P } })).toBe('found')
    expect(lookupState({ rec: { th: 'data:x' } })).toBe('found')
    expect(lookupState({ rec: { summary: 'S' }, ownPic: true })).toBe('found') // its own picture is enough
    expect(lookupState({ rec: { summary: 'S' } })).toBe('nopic')
    expect(lookupState({ tried: true })).toBe('failed')
    expect(lookupState({})).toBe('idle')
    expect(lookupState()).toBe('idle')
  })
  it('which states lack details', () => {
    expect(['miss', 'part', 'failed', 'idle', 'nopic'].every(needsInfo)).toBe(true)
    expect(['found', 'queued', 'none', undefined].some(needsInfo)).toBe(false)
  })
})

describe('infosource: the choice between its own details and the looked-up ones', () => {
  it('offered only when both have a picture, or they say something different', () => {
    expect(sourceChoice('movie', film())).toBeNull() // nothing looked up
    expect(sourceChoice('movie', film({ info: { poster: P, year: 1931 }, pic: { looked: P }, th: P }))).toBeNull() // one side only, same year
    expect(sourceChoice('movie', film({ info: { poster: P }, pic: { own: 'cover', looked: P }, th: P }))).toEqual({ now: 'looked', chosen: null })
    expect(sourceChoice('movie', film({ info: { poster: P }, pic: { own: 'cover', looked: P }, th: 'cover', cover: true }))).toEqual({ now: 'own', chosen: null })
    expect(sourceChoice('movie', film({ info: { poster: P }, pic: { own: 'cover', looked: P }, th: 'cover', use: 'own' }))).toEqual({ now: 'own', chosen: 'own' })
    // an album's or a book's picture found while it had its own was never fetched: it still counts
    expect(sourceChoice('album', { title: 'A', info: { art: 'https://x/a.jpg' }, pic: { own: 'cover' }, th: 'cover' })).toEqual({ now: 'own', chosen: null })
    expect(sourceChoice('book', { title: 'B', info: { cover: 'https://x/b.jpg' }, pic: { own: 'cover' }, th: 'cover' })).toEqual({ now: 'own', chosen: null })
    expect(sourceChoice('album', { title: 'A', info: { art: 'https://x/a.jpg' }, pic: {} })).toBeNull()
    // words: a different year, genre or summary; the same words in another case are no difference
    expect(sourceChoice('movie', film({ info: { year: 1932 } }))).toEqual({ now: 'own', chosen: null })
    expect(sourceChoice('movie', film({ info: { year: 1932 }, use: 'looked' }))).toEqual({ now: 'looked', chosen: 'looked' })
    expect(sourceChoice('movie', film({ about: { genres: ['Drama'] }, info: { genre: 'drama' } }))).toBeNull()
    expect(sourceChoice('movie', film({ about: { genres: ['Drama'] }, info: { genre: 'Comedy' } }))).not.toBeNull()
    expect(sourceChoice('movie', film({ about: { summary: 'Own words.' }, info: { summary: 'Other words.' } }))).not.toBeNull()
    expect(sourceChoice('album', { title: 'Paper Lanterns', genre: 'Folk', info: { genre: 'Rock' } })).not.toBeNull()
    expect(sourceChoice('show', { title: 'Night Harbor', info: { genre: 'Drama' } })).toBeNull() // a show says no genre of its own
    expect(sourceChoice('show', { title: 'Night Harbor', year: 2019, info: { year: 2018 } })).not.toBeNull()
    // a book: its own year and author, and a source's summary
    expect(sourceChoice('book', { title: 'Emma', ownFields: { author: 'Jane Austen' }, info: { author: 'J. Austen' } })).not.toBeNull()
    expect(sourceChoice('book', { title: 'Emma', ownFields: { year: 1815 }, info: { year: 1815 } })).toBeNull()
    expect(sourceChoice('book', { title: 'Emma', info: { th: 'x' }, pic: { own: 'o', looked: 'x' }, th: 'o' })).toEqual({ now: 'own', chosen: null })
    expect(sourceChoice('movie', film({ info: { year: 1932 }, use: 'bogus' }))).toEqual({ now: 'own', chosen: null })
  })
})

describe('infosource: the line on an item\'s page', () => {
  it('says where its lookup stands and offers the one thing to do', () => {
    expect(lookupModel('movie', film(), 'miss')).toEqual({ text: 'Not found at Cinemeta.', action: 'again', label: 'look up again', toggle: null, pick: { label: 'pick a match', picked: false } })
    expect(lookupModel('show', film(), 'failed')).toEqual({ text: 'Could not be asked.', action: 'again', label: 'look up again', toggle: null, pick: { label: 'pick a match', picked: false } })
    expect(lookupModel('album', film(), 'idle')).toMatchObject({ text: 'Not looked up yet.', action: 'again', label: 'look up' })
    expect(lookupModel('movie', film(), 'part')).toMatchObject({ text: 'No picture came.', action: 'again' })
    expect(lookupModel('book', film(), 'nopic')).toMatchObject({ text: 'Found at Open Library, without a picture.', action: 'again' })
    expect(lookupModel('movie', film(), 'queued')).toEqual({ text: 'Looking up…', action: null, toggle: null, pick: null })
    expect(lookupModel('show', film(), 'found', { credit: 'from TVmaze' })).toMatchObject({ text: 'from TVmaze', action: 'again' })
    expect(lookupModel('show', film(), 'found')).toMatchObject({ text: 'Found at TVmaze.', action: 'again' })
  })
  it('an item that cannot be asked: what it needs, and edit', () => {
    expect(lookupModel('movie', film({ title: '' }), 'none')).toEqual({ text: 'Needs a name to be looked up.', action: 'edit', toggle: null, pick: { label: 'pick a match', picked: false } })
    expect(lookupModel('show', { title: UNKNOWN_SHOW }, 'none')).toMatchObject({ action: 'edit' })
    expect(lookupModel('album', { title: 'Salt Roads', artist: UNKNOWN_ARTIST }, 'none')).toMatchObject({ text: 'Needs a name to be looked up.' })
    expect(lookupModel('album', { title: 'Salt Roads', artist: '' }, 'none')).toMatchObject({ action: 'edit' })
    expect(lookupModel('album', { title: 'Hits', artist: VARIOUS }, 'none')).toEqual({ text: 'Needs a year to be looked up.', action: 'edit', toggle: null, pick: { label: 'pick a match', picked: false } })
    // it has all a lookup could give it: nothing to say
    expect(lookupModel('album', { title: 'Salt Roads', artist: 'Ada Wren', year: 2015 }, 'none')).toBeNull()
    expect(lookupModel('book', { title: 'Emma' }, 'none')).toBeNull()
  })
  it('the choice, under it; nothing at all while lookups are off', () => {
    const both = film({ info: { poster: P }, pic: { own: 'cover', looked: P }, th: P })
    expect(lookupModel('movie', both, 'found', { credit: 'from Cinemeta' }).toggle).toEqual({ text: 'Shows what was looked up.', label: 'use its own', to: 'own' })
    expect(lookupModel('movie', { ...both, th: 'cover' }, 'found').toggle).toEqual({ text: 'Shows its own.', label: 'use looked up', to: 'looked' })
    expect(lookupModel('album', { title: 'Paper Lanterns', artist: 'Ada Wren', year: 2019, genre: 'Folk', info: { genre: 'Rock' } }, 'none')).toEqual({ text: '', action: null, toggle: { text: 'Shows its own.', label: 'use looked up', to: 'looked' }, pick: { label: 'pick a match', picked: false } })
    expect(lookupModel('movie', both, 'found', { on: false })).toBeNull()
    expect(lookupModel('movie', null, 'found')).toBeNull()
    expect(lookupModel('movie', film(), 'what')).toBeNull()
  })
  it('an item that brings all its own details: never asked, but it may be, and the choice is offered', () => {
    const own = { title: 'Paper Lanterns', artist: 'Ada Wren', year: 2019, genre: 'Folk', th: 'cover' }
    expect(lookupModel('album', own, 'own')).toEqual({ text: 'Has its own details.', action: 'again', label: 'look up', toggle: { text: 'Shows its own.', label: 'use looked up', to: 'looked' }, pick: { label: 'pick a match', picked: false } })
    // chose what is looked up, nothing found yet: it can go back
    expect(lookupModel('album', { ...own, use: 'looked' }, 'queued').toggle).toEqual({ text: 'Shows what was looked up.', label: 'use its own', to: 'own' })
    expect(lookupModel('album', { ...own, use: 'looked' }, 'miss').toggle).toMatchObject({ to: 'own' })
    expect(lookupModel('album', { ...own, use: 'own' }, 'none')).toBeNull()
    expect(lookupState({ wants: true, complete: true })).toBe('own')
    expect(lookupState({ wants: true, complete: true, pending: true })).toBe('queued')
    expect(lookupState({ wants: true, complete: true, tried: true })).toBe('failed')
    expect(lookupState({ wants: true, complete: true, rec: { miss: 1 } })).toBe('miss')
    expect(needsInfo('own')).toBe(false)
  })
  it('a match picked by hand: said, with change; pick a match otherwise, never while it is looked up', () => {
    const picked = film({ pick: 'show:tm7', use: 'looked' })
    expect(lookupModel('show', picked, 'found', { credit: 'from TVmaze' })).toMatchObject({ text: 'Picked by hand, from TVmaze.', action: 'again', label: 'look up again', pick: { label: 'change', picked: true } })
    expect(lookupModel('show', film({ pick: 'show:tt0000001' }), 'found')).toMatchObject({ text: 'Picked by hand, from Cinemeta.' })
    expect(lookupModel('show', film({ pick: 'show:tt0000001' }), 'miss')).toMatchObject({ text: 'Not found at Cinemeta.', pick: { label: 'change', picked: true } })
    expect(lookupModel('book', film({ pick: 'book:OL1W' }), 'found')).toMatchObject({ text: 'Picked by hand, from Open Library.' })
    expect(lookupModel('show', picked, 'queued').pick).toBeNull()
    // a pick means "use looked up", but nothing looked up yet is no choice to offer
    for (const state of ['miss', 'failed', 'idle', 'queued']) expect(lookupModel('show', picked, state).toggle).toBeNull()
    expect(lookupModel('show', film({ pick: 'show:tm7', use: 'own' }), 'miss').toggle).toBeNull()
    for (const state of ['found', 'part', 'nopic']) expect(lookupModel('show', picked, state).toggle).toMatchObject({ to: 'own' })
    // a pick of another kind is none
    expect(lookupModel('movie', film({ pick: 'show:tm7' }), 'found', { credit: 'from Cinemeta' })).toMatchObject({ text: 'from Cinemeta', pick: { label: 'pick a match', picked: false } })
    for (const state of ['found', 'miss', 'failed', 'idle', 'part', 'nopic', 'own']) expect(lookupModel('movie', film(), state).pick).toEqual({ label: 'pick a match', picked: false })
    expect(lookupModel('movie', picked, 'found', { on: false })).toBeNull()
  })
})

describe('infosource: the no details list', () => {
  it('words', () => {
    expect(missingLine('movies', 12)).toBe('12 films have no details.')
    expect(missingLine('shows', 1)).toBe('1 show has no details.')
    expect(missingLine('music', 2)).toBe('2 albums have no details.')
    expect(missingLine('audiobooks', 3)).toBe('3 books have no details.')
    expect(missingLine('other', 1)).toBe('1 item has no details.')
    expect(missingTab(4)).toBe('no details · 4')
    expect(missingTab(0)).toBe('no details')
    expect(lookAllLabel(0)).toBe('look up all')
    expect(lookAllLabel(37)).toBe('looking up · 37 left')
    expect(stateWords('movie', 'miss')).toBe('not found at Cinemeta')
    expect(stateWords('show', 'part')).toBe('no picture came')
    expect(stateWords('album', 'failed')).toBe('could not be asked')
    expect(stateWords('book', 'idle')).toBe('not looked up yet')
    expect(stateWords('movie', 'nopic')).toBe('found without a picture')
    expect(stateWords('movie', 'queued')).toBe('looking up…')
    expect(stateWords('movie', 'found')).toBe('')
    expect(stateWords('nope', 'miss')).toBe('not found at ')
    expect(HOSTS).toEqual({ movie: 'Cinemeta', show: 'TVmaze', album: 'Apple', book: 'Open Library' })
  })
  it('what a press said it did, with or without the rest left for next time', () => {
    expect(againToast({ queued: 200, left: 150 })).toBe('Looking up 200. 150 more next time.')
    expect(againToast({ queued: 3, left: 0 })).toBe('Looking up 3.')
    expect(againToast({ queued: 1 })).toBe('Looking it up again.')
    expect(againToast({ queued: 0 })).toBe('Already being looked up.')
    expect(againToast()).toBe('Already being looked up.')
  })
})

describe('infosource: a book\'s summary', () => {
  it('its own first, the looked-up one first when chosen, each filling the other\'s gap', () => {
    expect(bookSummary({ about: { summary: 'Own.' }, info: { summary: 'Looked.' } })).toEqual({ summary: 'Own.', looked: false })
    expect(bookSummary({ about: { summary: 'Own.' }, info: { summary: 'Looked.' }, use: 'looked' })).toEqual({ summary: 'Looked.', looked: true })
    expect(bookSummary({ info: { summary: 'Looked.' } })).toEqual({ summary: 'Looked.', looked: true })
    expect(bookSummary({ about: { summary: 'Own.' }, use: 'looked' })).toEqual({ summary: 'Own.', looked: false })
    expect(bookSummary({})).toEqual({ summary: '', looked: false })
    expect(bookSummary(null)).toEqual({ summary: '', looked: false })
  })
})
