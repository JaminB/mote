import { readFileSync } from 'node:fs'
import { describe, it, expect, vi } from 'vitest'
import { padAction, padNope, NOPE_EDGE, padMayPress, padMayType, padMaySubmit, opensLink, padBack, navDepth, stampNav, fieldKind, nextVolume, seekTarget, playState, stateChanged, padLine, ago, PAD_TEXT, padGo, GO_HASH, stripOf, layerOf, phoneRates, PHONE_BOOK_RATES, rateOffered, subsOf, subModes, artId, hostTrouble, troubleNext, ageing, TROUBLE_MS, padPastLayer, mayTell, movedFocus, controlLine } from '../js/pad-tv.js'
import { checkPlay, GO_TO, ART_ID } from '../js/pad-wire.js'
import { parseRoute, pivotOf, PIVOTS } from '../js/routes.js'
import { newRoom, newPad, pairLink } from '../js/pad-pair.js'

describe('padAction', () => {
  it('moves focus while browsing, and presses what is focused', () => {
    for (const d of ['up', 'down', 'left', 'right']) expect(padAction(d, {})).toBe('move:' + d)
    expect(padAction('ok', {})).toBe('click')
    expect(padAction('back', {})).toBe('back')
    expect(padAction('home', {})).toBe('home')
  })
  it('in a text field: moves the caret sideways, leaves it up or down, Enter on ok, blur on back', () => {
    const c = { typing: true }
    expect(padAction('left', c)).toBe('caret:left')
    expect(padAction('right', c)).toBe('caret:right')
    expect(padAction('down', c)).toBe('blur-move:down')
    expect(padAction('ok', c)).toBe('submit')
    expect(padAction('back', c)).toBe('blur')
  })
  it('in an open book the arrows, ok and back are the book\'s; a dialog over it goes first', () => {
    const c = { reader: true }
    expect(['left', 'right', 'up', 'down', 'ok', 'back'].map(k => padAction(k, c))).toEqual(['read-left', 'read-right', 'read-up', 'read-down', 'read-ok', 'read-escape'])
    expect([padAction('home', c), padAction('left', { ...c, modal: true }), padAction('back', { ...c, modal: true })]).toEqual(['home', 'move:left', 'close-modal'])
  })
  it('the phone’s strip for a book: each key has its one meaning, and none outside a book', () => {
    const keys = ['page-prev', 'page-next', 'contents', 'larger', 'smaller', 'listen', 'shut']
    expect(keys.map(k => padAction(k, { reader: true }))).toEqual(['read-prev', 'read-next', 'read-contents', 'read-larger', 'read-smaller', 'read-listen', 'read-close'])
    for (const ctx of [{}, { theater: true }, { dock: true, book: true }, { reader: true, modal: true }, { reader: true, menu: true }]) expect(keys.map(k => padAction(k, ctx))).toEqual(keys.map(() => null))
    expect([layerOf({ reader: true }), layerOf({ reader: true, modal: true }), layerOf({ reader: true, menu: true })]).toEqual(['reader', 'dialog', 'menu'])
  })
  it('in the theater with nothing focused: seeks sideways and plays on ok', () => {
    const c = { theater: true }
    expect(padAction('left', c)).toBe('seek-back')
    expect(padAction('right', c)).toBe('seek-forward')
    expect(padAction('up', c)).toBe('move:up')
    expect(padAction('ok', c)).toBe('toggle')
    expect(padAction('back', c)).toBe('close-theater')
    expect(padAction('left', { ...c, focused: true })).toBe('move:left')
    expect(padAction('ok', { ...c, focused: true })).toBe('click')
    expect(padAction('left', { ...c, modal: true })).toBe('move:left')
  })
  it('in the theater on one of its buttons: back gives the arrows back to seeking, a second back closes', () => {
    const c = { theater: true, focused: true }
    expect(padAction('back', c)).toBe('theater-seek')
    expect(padAction('back', { theater: true })).toBe('close-theater')
    expect(padAction('back', { ...c, offer: true })).toBe('offer-close') // the up-next card first
    expect(padAction('back', { ...c, modal: true })).toBe('close-modal')
    expect(padAction('back', { ...c, peers: true })).toBe('close-peers')
  })
  it('back closes the topmost layer first', () => {
    expect(padAction('back', { peers: true, queue: true, full: true })).toBe('close-peers')
    expect(padAction('back', { menu: true, modal: true, theater: true })).toBe('close-menu')
    expect(padAction('back', { modal: true, theater: true })).toBe('close-modal')
    expect(padAction('back', { full: true })).toBe('dock-full')
    expect(padAction('back', { full: true, queue: true })).toBe('close-queue')
    expect(padAction('back', { full: true, queue: true, menu: true })).toBe('close-menu')
  })
  it('sends the transport to whatever plays', () => {
    expect(['toggle', 'rew', 'ffw', 'prev', 'next', 'fill'].map(k => padAction(k, { theater: true }))).toEqual(['toggle', 'seek-back', 'seek-forward', 'prev', 'next', 'fill'])
    expect(['toggle', 'rew', 'ffw', 'prev', 'next', 'fill'].map(k => padAction(k, { dock: true, book: true }))).toEqual(['dock-toggle', 'book-back', 'book-ahead', 'book-prev', 'book-next', 'dock-full'])
    expect(['toggle', 'rew', 'ffw', 'prev', 'next', 'fill'].map(k => padAction(k, { dock: true }))).toEqual(['dock-toggle', 'dock-back', 'dock-ahead', 'dock-prev', 'dock-next', 'dock-full'])
    expect(['vol-up', 'vol-down', 'mute'].map(k => padAction(k, { dock: true }))).toEqual(['vol-up', 'vol-down', 'mute'])
  })
  it('with the up-next card up: ok plays the next one, back puts the card away', () => {
    const c = { theater: true, offer: true }
    expect(padAction('ok', c)).toBe('offer-play')
    expect(padAction('back', c)).toBe('offer-close')
    expect(padAction('left', c)).toBe('seek-back')
    expect(padAction('ok', { ...c, focused: true })).toBe('click') // on one of the card's buttons: that one
    expect(padAction('ok', { ...c, modal: true })).toBe('click')
    expect(padAction('back', { ...c, modal: true })).toBe('close-modal')
    expect(padAction('back', { ...c, typing: true })).toBe('blur')
  })
  it('has nothing to do for the transport when nothing plays, or for unknown keys', () => {
    for (const k of ['toggle', 'rew', 'ffw', 'prev', 'next', 'fill', 'vol-up', 'vol-down', 'mute', 'eject']) expect(padAction(k, {})).toBeNull()
    expect(padAction('ok')).toBe('click')
  })
})

describe('what a remote may not do', () => {
  it('refuses settings, the backup page, dangerous and marked controls', () => {
    // written out, not read from REFUSED_VIEWS: dropping one there must fail here
    for (const view of ['mote', 'plugins', 'playback', 'bridge', 'network', 'backup']) {
      expect(padMayPress({ view })).toBe(false)
      expect(padMayPress({ view, link: true })).toBe(false)
      expect(padMayPress({ view, frame: true })).toBe(false) // a button up there is still refused
      expect(padMayPress({ view, link: true, frame: true })).toBe(true) // a pivot leads out of it
      expect(padMayPress({ view, link: true, frame: true, padNo: true })).toBe(false)
      expect(padMayType({ view, kind: 'text' })).toBe(false)
    }
    expect(padMayPress({ view: 'movies', danger: true })).toBe(false)
    expect(padMayPress({ view: 'bridges', padNo: true })).toBe(false)
    expect(padMayPress({ view: 'movies' })).toBe(true)
    expect(padMayPress({ view: 'bridges' })).toBe(false) // a button where trust is given
    expect(padMayPress({ view: 'bridges', link: true })).toBe(true)
    expect(padMayPress({ view: 'bridges', link: true, padNo: true })).toBe(false)
    expect(padMayPress()).toBe(true)
  })
  it('types only into ordinary fields outside those places', () => {
    expect(padMayType({ view: 'search', kind: 'search' })).toBe(true)
    expect(padMayType({ view: 'search', kind: 'secret' })).toBe(false)
    expect(padMayType({ view: 'plugins', kind: 'text' })).toBe(false)
    expect(padMayType({ view: 'bridges', kind: 'text', padNo: true })).toBe(false)
    expect(padMayType({ view: 'home', kind: null })).toBe(false)
    expect(padMayType()).toBe(false)
  })
  it('tells the kinds of field apart', () => {
    expect(fieldKind({ tag: 'input', type: 'search' })).toBe('search')
    expect(fieldKind({ tag: 'INPUT', type: '' })).toBe('text')
    expect(fieldKind({ tag: 'INPUT', type: 'Password' })).toBe('secret')
    expect(fieldKind({ tag: 'INPUT', type: 'text', padNo: true })).toBe('secret')
    expect(fieldKind({ tag: 'INPUT', type: 'checkbox' })).toBeNull()
    expect(fieldKind({ tag: 'INPUT', type: 'range', padNo: true })).toBeNull()
    expect(fieldKind({ tag: 'TEXTAREA' })).toBe('text')
    expect(fieldKind({ tag: 'DIV', editable: true, padNo: true })).toBe('secret')
    expect(fieldKind({ tag: 'BUTTON' })).toBeNull()
    expect(fieldKind()).toBeNull()
  })
})

describe('padNope', () => {
  const key = k => ({ t: 'key', k, s: 1 })
  it('says nothing when it was done, or for seeks and volume', () => {
    expect(padNope(key('up'), true)).toBe(null)
    expect(padNope({ t: 'seek', to: 1, s: 1 }, false)).toBe(null)
    expect(padNope({ t: 'vol', v: 1, s: 1 }, false)).toBe(null)
    expect(padNope(null, false)).toBe(null)
  })
  it('says an edge quietly: why edge, no toast', () => {
    expect(padNope(key('down'), NOPE_EDGE)).toEqual({ msg: { t: 'nope', k: 'down', why: 'edge' }, toast: false })
    expect(padNope({ t: 'text', v: 'x', s: 1 }, 'edge')).toEqual({ msg: { t: 'nope', k: 'text', why: 'edge' }, toast: false })
  })
  it('a refused ok or submit is also shown on this screen; a refused arrow or text only told', () => {
    expect(padNope(key('ok'), false)).toEqual({ msg: { t: 'nope', k: 'ok' }, toast: true })
    expect(padNope({ t: 'submit', s: 1 }, false)).toEqual({ msg: { t: 'nope', k: 'text' }, toast: true })
    expect(padNope(key('left'), false)).toEqual({ msg: { t: 'nope', k: 'left' }, toast: false })
    expect(padNope({ t: 'text', v: 'x', s: 1 }, false)).toEqual({ msg: { t: 'nope', k: 'text' }, toast: false })
    expect(padNope(key('toggle'), undefined)).toEqual({ msg: { t: 'nope', k: 'toggle' }, toast: false })
  })
})

describe('volume and seeking', () => {
  it('steps the volume by 5% within 0..1', () => {
    expect(nextVolume(0.5, 'vol-up')).toBe(0.55)
    expect(nextVolume(0.98, 'vol-up')).toBe(1)
    expect(nextVolume(0.02, 'vol-down')).toBe(0)
    expect(nextVolume(NaN, 'vol-down')).toBe(0.95)
    expect(nextVolume(0.3, 'mute')).toBe(0.3)
  })
  it('keeps a seek inside the file, short of its end', () => {
    expect(seekTarget(50, 100)).toBe(50)
    expect(seekTarget(500, 100)).toBe(99)
    expect(seekTarget(-5, 100)).toBe(0)
    expect(seekTarget(50, NaN)).toBe(50)
    expect(seekTarget(5, 0.5)).toBe(0)
  })
})

describe('playState / stateChanged', () => {
  const p = { kind: 'video', title: 'Sintel', sub: 'film', pos: 10, dur: 888, paused: false, rate: 1, vol: 0.8, muted: false }
  it('builds what checkPlay accepts', () => {
    const s = playState(p, 1000)
    expect(checkPlay(s)).toEqual(s)
    expect(playState({ ...p, kind: 'music', dur: NaN, rate: 9, vol: 3, pos: -1 }, 1)).toMatchObject({ kind: 'audio', dur: 0, rate: 1, vol: 1, pos: 0, sub: 'film' })
    expect(playState({ ...p, kind: 'book', sub: undefined, vol: undefined }, 1)).toMatchObject({ kind: 'book', sub: '', vol: 1 })
    expect(playState(null, 1)).toBeNull()
    expect(playState({ ...p, title: '' }, 1)).toBeNull()
    expect(playState({ ...p, pos: NaN }, 1)).toBeNull()
  })
  it('counts a change, not a position moving along the line', () => {
    const a = { view: 'theater', play: playState(p, 0) }
    expect(stateChanged(a, { view: 'theater', play: playState({ ...p, pos: 15 }, 5000) })).toBe(false)
    expect(stateChanged(a, { view: 'theater', play: playState({ ...p, pos: 60 }, 5000) })).toBe(true) // a seek
    expect(stateChanged(a, { view: 'theater', play: playState({ ...p, paused: true }, 0) })).toBe(true)
    expect(stateChanged(a, { view: 'home', play: playState(p, 0) })).toBe(true)
    expect(stateChanged(a, { view: 'theater', play: null })).toBe(true)
    const paused = { play: playState({ ...p, paused: true }, 0) }
    expect(stateChanged(paused, { play: playState({ ...p, paused: true }, 9000) })).toBe(false)
    expect(stateChanged(null, a)).toBe(true)
    expect(stateChanged(null, null)).toBe(false)
    expect(stateChanged({ play: null }, { play: null })).toBe(false)
  })
})

describe('padLine / ago', () => {
  const now = 1e12
  it('says how each remote is', () => {
    expect(padLine({ inst: 'x', seen: now }, true, now)).toEqual({ dot: 'live', text: 'connected' })
    expect(padLine({ inst: '', seen: 0 }, false, now)).toEqual({ dot: 'wait', text: PAD_TEXT.waiting })
    expect(padLine({ inst: 'x', seen: 0 }, false, now)).toEqual({ dot: '', text: 'paired' })
    expect(padLine({ inst: 'x', seen: now - 3 * 864e5 }, false, now).text).toBe('last here 3 days ago')
  })
  it('counts time in words', () => {
    expect(ago(30e3)).toBe('just now')
    expect(ago(-5)).toBe('just now')
    expect(ago(5 * 60e3)).toBe('5 min ago')
    expect(ago(3 * 3600e3)).toBe('3 h ago')
    expect(ago(30 * 3600e3)).toBe('yesterday')
  })
  it('has its words', () => {
    expect(PAD_TEXT.full(4)).toBe('4 remotes at most. Remove one first.')
    expect(PAD_TEXT.removeAsk('Pixel')).toBe('Remove Pixel?')
    expect(PAD_TEXT.connected('Pixel')).toBe('Pixel connected')
    expect(PAD_TEXT.pairedToast('Pixel')).toBe('Pixel paired')
  })
})

describe('a remote\'s Enter', () => {
  const pad = newPad(); const room = newRoom()
  it.each([
    ['a magnet', 'magnet:?xt=urn:btih:' + 'a'.repeat(40)],
    ['a magnet in capitals, padded', '  MAGNET:?xt=urn:btih:abc'],
    ['a hex info-hash', 'c'.repeat(40)],
    ['a base32 info-hash', 'abcdefghijklmnopqrstuvwxyz234567'],
    ['a web link', 'https://example.org/x'],
    ['a link of another scheme', 'Watch ftp://example.org/film'],
    ['an old share link', 'https://site/#m=abc'],
    ['a join link', '#j=10.0.0.2.8080.key'],
    ['a bridge pairing', '#b=1234.token'],
    ['a share code', '#' + 'A'.repeat(27)],
    ['a remote\'s pairing code', `${room}.${pad.id}.${pad.key}`],
    ['a remote\'s pairing link', pairLink('https://site/remote/', { room, ...pad })]
  ])('opens %s: refused', (_, v) => {
    expect(opensLink(v)).toBe(true)
    expect(padMaySubmit({ view: 'search', kind: 'search', value: v, search: true })).toBe(false)
  })
  it.each(['night harbor', 'the 400 blows', 'c#', 'a'.repeat(39), '', null])('searches %j', v => {
    expect(opensLink(v)).toBe(false)
    expect(padMaySubmit({ view: 'home', kind: 'search', value: v, search: true })).toBe(true)
  })
  it('goes only where typing may: never in settings, the backup page, a data-pad="no" or a secret field', () => {
    for (const view of ['plugins', 'playback', 'bridge', 'network', 'backup']) expect(padMaySubmit({ view, kind: 'text', value: '64' })).toBe(false)
    expect(padMaySubmit({ view: 'movies', kind: 'text', padNo: true, value: 'x' })).toBe(false)
    expect(padMaySubmit({ view: 'movies', kind: 'secret', value: 'x' })).toBe(false)
    expect(padMaySubmit({ view: 'movies', kind: null, value: 'x' })).toBe(false)
    expect(padMaySubmit({ view: 'movies', kind: 'text', value: 'x' })).toBe(true)
    expect(padMaySubmit()).toBe(false)
  })
  it('in the devices view, only in the search box', () => {
    expect(padMaySubmit({ view: 'bridges', kind: 'text', value: 'Kitchen' })).toBe(false)
    expect(padMaySubmit({ view: 'bridges', kind: 'search', value: 'harbor', search: true })).toBe(true)
  })
})

describe('a remote\'s back', () => {
  it('goes back only within Mote, else home, and at home nowhere', () => {
    expect(padBack({ depth: 2, view: 'movies' })).toBe('back')
    expect(padBack({ depth: 1, view: 'home' })).toBe('back')
    expect(padBack({ depth: 0, view: 'movies' })).toBe('home')
    expect(padBack({ depth: 0, view: 'home' })).toBeNull()
    expect(padBack()).toBe('home')
  })
  it('reads and stamps an entry\'s depth, keeping what the entry held', () => {
    expect(navDepth(null)).toBeNull()
    expect(navDepth({})).toBeNull()
    expect(navDepth({ moteN: -1 })).toBeNull()
    expect(navDepth({ moteN: 1.5 })).toBeNull()
    expect(navDepth('x')).toBeNull()
    expect(navDepth({ moteN: 0 })).toBe(0)
    expect(stampNav(null, 3)).toEqual({ moteN: 3 })
    expect(stampNav('x', 0)).toEqual({ moteN: 0 })
    expect(stampNav({ a: 1, moteN: 1 }, 2)).toEqual({ a: 1, moteN: 2 })
    expect(navDepth(stampNav(null, 4))).toBe(4)
  })
})

describe('the remotes pane words', () => {
  it('says when the record could not be saved', () => {
    expect(PAD_TEXT.unsaved).toMatch(/Nothing changed/)
  })
})

describe('level 2: the section strip', () => {
  it('maps every strip name to one of the page\'s own pivots, and back', () => {
    for (const to of GO_TO) {
      const hash = padGo(to, {})
      expect(PIVOTS.some(([, , h]) => h === hash)).toBe(true)
      expect(stripOf(pivotOf(parseRoute(hash)))).toBe(to)
    }
    expect(Object.keys(GO_HASH)).toEqual(GO_TO)
  })
  it('refuses a go with a menu, a dialog or the player open, and anything not on the strip', () => {
    for (const ctx of [{ modal: true }, { menu: true }, { theater: true }]) expect(padGo('movies', ctx)).toBeNull()
    expect(padGo('movies', { full: true, typing: true, dock: true })).toBe('#/movies')
    for (const to of ['files', 'settings', '#/t/x', 'constructor', '__proto__', undefined]) expect(padGo(to, {})).toBeNull()
  })
  it('names no strip section outside it', () => {
    for (const p of ['files', 'apps', 'devices', null, undefined, 'constructor']) expect(stripOf(p)).toBe('')
    expect(stripOf('audiobooks')).toBe('books')
  })
  it('tells the phone what the arrows move in', () => {
    expect(layerOf({})).toBe('page')
    expect(layerOf({ full: true })).toBe('dock')
    expect(layerOf({ theater: true, full: true })).toBe('player')
    expect(layerOf({ modal: true, theater: true })).toBe('dialog')
    expect(layerOf({ menu: true, modal: true })).toBe('menu')
    expect(layerOf()).toBe('page')
  })
  it('maps the chapter keys to a book\'s own, and nothing elsewhere', () => {
    expect(padAction('chap-prev', { book: true, dock: true })).toBe('book-prev')
    expect(padAction('chap-next', { book: true, dock: true })).toBe('book-next')
    expect(padAction('chap-next', { dock: true })).toBeNull()
    expect(padAction('chap-prev', { book: true, theater: true })).toBeNull()
  })
  it('shuffles and repeats a song, never a book, a film or nothing', () => {
    for (const k of ['shuffle', 'repeat']) {
      expect(padAction(k, { song: true, dock: true })).toBe('music-' + k)
      expect(padAction(k, { song: true, dock: true, full: true, modal: true })).toBe('music-' + k) // as next does
      for (const ctx of [{ book: true, dock: true }, { dock: true }, { song: true, dock: true, theater: true }, {}]) expect(padAction(k, ctx)).toBeNull()
      expect(padNope({ t: 'key', k, s: 1 }, false)).toEqual({ msg: { t: 'nope', k }, toast: false })
    }
  })
  it('refuses a go out loud, and a stale subtitle or speed quietly', () => {
    expect(padNope({ t: 'go', to: 'movies', s: 1 }, false)).toEqual({ msg: { t: 'nope', k: 'go' }, toast: true })
    expect(padNope({ t: 'sub', i: 3, s: 1 }, false)).toEqual({ msg: { t: 'nope', k: 'sub' }, toast: false })
    expect(padNope({ t: 'rate', v: 3, s: 1 }, false)).toEqual({ msg: { t: 'nope', k: 'rate' }, toast: false })
    expect(padNope({ t: 'go', to: 'movies', s: 1 }, true)).toBeNull()
  })
})

describe('level 2: speeds and subtitles', () => {
  it('offers at most 8 speeds, always with the one that plays', () => {
    expect(phoneRates(1)).toEqual(PHONE_BOOK_RATES)
    expect(phoneRates(1.15)).toHaveLength(8)
    expect(phoneRates(1.15)).toContain(1.15)
    expect(phoneRates(1.15)).not.toContain(1.1) // the nearest made room
    expect(phoneRates(3.5)).toContain(3.5)
    expect(phoneRates(3.5)).not.toContain(2.5)
    expect(phoneRates(NaN)).toEqual(PHONE_BOOK_RATES)
    expect(phoneRates(9)).toEqual(PHONE_BOOK_RATES)
    expect(phoneRates(2, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10])).toHaveLength(8)
    expect(PHONE_BOOK_RATES.length).toBeLessThanOrEqual(8)
  })
  it('takes only a speed it offered', () => {
    expect(rateOffered(1.25, [1, 1.25])).toBe(true)
    expect(rateOffered(1.3, [1, 1.25])).toBe(false)
    expect(rateOffered(1, undefined)).toBe(false)
  })
  it('lists a video\'s tracks, at most 8, named and lit', () => {
    const tracks = [{ label: 'English', mode: 'showing' }, { label: '', language: 'fr', mode: 'disabled' }, { mode: 'hidden' }]
    expect(subsOf(tracks)).toEqual([{ label: 'English', on: true }, { label: 'fr', on: false }, { label: 'track 3', on: false }])
    expect(subsOf(Array(12).fill({ label: 'x'.repeat(90) }))).toHaveLength(8)
    expect(subsOf(Array(1).fill({ label: 'x'.repeat(90) }))[0].label).toHaveLength(64)
    expect(subsOf(null)).toEqual([])
    expect(checkPlay(playState({ kind: 'video', title: 'T', pos: 0, subs: subsOf(tracks) }, 1)).subs).toEqual(subsOf(tracks))
  })
  it('shows the track picked and hides the others; -1 hides all; no such track is refused', () => {
    expect(subModes(1, 3)).toEqual(['disabled', 'showing', 'disabled'])
    expect(subModes(-1, 2)).toEqual(['disabled', 'disabled'])
    expect(subModes(3, 3)).toBeNull()
    expect(subModes(8, 12)).toBeNull() // past the 8 the phone was shown
    expect(subModes(-2, 3)).toBeNull()
    expect(subModes(0.5, 3)).toBeNull()
  })
})

describe('level 2: the playing item', () => {
  const p = { kind: 'book', title: 'T', pos: 1, art: 'abc', prev: true, next: 1, fill: 0, chap: { i: 1, n: 4, title: 'Two' }, rates: [1, 1.5] }
  it('carries the picture, the neighbours, the chapter and the speeds, as checkPlay reads them', () => {
    const s = playState(p, 9)
    expect(s.loading).toBe(false)
    expect(playState({ kind: 'video', title: 'T', pos: 0, dur: 0, loading: 1 }, 0)).toMatchObject({ loading: true, dur: 0, shape: 'poster' })
    expect(s).toMatchObject({ art: 'abc', shape: 'square', prev: true, next: true, fill: false, chap: { i: 1, n: 4, title: 'Two' }, rates: [1, 1.5] })
    expect(checkPlay(s)).toEqual(s)
    expect(playState({ ...p, kind: 'video', chap: { i: 4, n: 4 } }, 9)).toMatchObject({ shape: 'poster', chap: null })
    expect(playState({ ...p, art: 5, shape: 'wide' }, 9)).toMatchObject({ art: '', shape: 'wide' })
  })
  it('counts a new picture, chapter, subtitle or speed as a change', () => {
    const a = { play: playState(p, 0) }
    expect(stateChanged(a, { play: playState(p, 0) })).toBe(false)
    expect(stateChanged(a, { play: playState({ ...p, art: 'def' }, 0) })).toBe(true)
    expect(stateChanged(a, { play: playState({ ...p, chap: { i: 2, n: 4, title: 'Three' } }, 0) })).toBe(true)
    expect(stateChanged(a, { play: playState({ ...p, subs: [{ label: 'en', on: true }] }, 0) })).toBe(true)
    expect(stateChanged(a, { play: playState({ ...p, rates: [1] }, 0) })).toBe(true)
    expect(stateChanged(a, { play: playState({ ...p, fill: true }, 0) })).toBe(true)
    expect(stateChanged(a, { play: playState({ ...p, loading: true }, 0) })).toBe(true) // the file arriving is news
  })
  it('tells a song\'s shuffle and repeat, and counts each as a change', () => {
    const song = { kind: 'audio', title: 'T', pos: 0, paused: true, shuffle: false, repeat: 'off' }
    const a = playState(song, 0)
    expect(a).toMatchObject({ shuffle: false, repeat: 'off' }); expect(checkPlay(a)).toEqual(a)
    expect(stateChanged({ play: a }, { play: playState(song, 0) })).toBe(false)
    for (const x of [{ shuffle: true }, { repeat: 'one' }]) expect(stateChanged({ play: a }, { play: playState({ ...song, ...x }, 0) })).toBe(true)
    expect(playState({ ...song, kind: 'book', shuffle: true }, 0)).toMatchObject({ shuffle: false, repeat: '' })
  })
  it('names a picture by its data, the same each time, in the form the phone accepts', () => {
    const a = artId('data:image/jpeg;base64,AAAA'); const b = artId('data:image/jpeg;base64,AAAB')
    expect(a).toBe(artId('data:image/jpeg;base64,AAAA'))
    expect(a).not.toBe(b)
    for (const id of [a, b, artId(''), artId('x'.repeat(70000))]) expect(ART_ID.test(id)).toBe(true)
  })
})
describe('hostTrouble: why a phone may not get through, said on the TV', () => {
  const saw = { mine: { near: true, far: true }, theirs: { near: true, far: false }, tried: 2, heard: false }
  const none = { near: false, far: false }
  it('says nothing while nothing is known', () => {
    expect(hostTrouble()).toBeNull()
    expect(hostTrouble({ reach: true })).toBeNull()
  })
  it('says when no tracker is reached, first', () => {
    expect(hostTrouble({ reach: false, trouble: { at: 0, saw }, now: 0 }).text).toBe('This Mote cannot reach the service that introduces a phone to it.')
  })
  it('says when a phone was answered and never connected, for a while', () => {
    const t = hostTrouble({ reach: true, trouble: { at: 0, saw }, now: 2 * 60e3 })
    expect(t.text).toBe('A phone asked to connect 2 min ago, but no connection came about.')
    expect(t.note).toMatch(/a VPN or firewall on either of them may be in the way/)
    expect(t.detail).toBe('2 ways tried. Offered by this device: an address of its own and the one the internet sees; by the phone: only an address of its own.')
    expect(hostTrouble({ reach: true, trouble: { at: 0, saw }, now: TROUBLE_MS + 1 })).toBeNull()
  })
  it('names a browser that gave no address', () => {
    expect(hostTrouble({ trouble: { at: 0, saw: { ...saw, mine: none } } }).note).toContain('on this device gave no address')
    expect(hostTrouble({ trouble: { at: 0, saw: { ...saw, theirs: none } } }).note).toContain('on the phone gave no address')
  })
})

describe('troubleNext / ageing: the words get older by themselves and go', () => {
  it('is due every minute, then just past the 10 minutes', () => {
    const trouble = { at: 1000, saw: null }
    expect(troubleNext({ trouble, now: 1000 })).toBe(60e3)
    expect(troubleNext({ trouble, now: 1000 + 90e3 })).toBe(30e3)
    expect(troubleNext({ trouble, now: 1000 + TROUBLE_MS })).toBe(1)
    expect(troubleNext({ trouble, now: 1000 + TROUBLE_MS + 1 })).toBeNull()
    expect(troubleNext()).toBeNull()
    expect(troubleNext({ reach: false, trouble, now: 1000 })).toBeNull()
  })
  it('redraws with one timer until it is gone, and keeps none after', () => {
    vi.useFakeTimers()
    try {
      const trouble = { at: Date.now(), saw: null }; const said = []; let screen = true
      const state = () => ({ trouble, now: Date.now() })
      const a = ageing({ next: () => troubleNext(state()), draw: () => { said.push(hostTrouble(state())?.text ?? null); return screen && !!said.at(-1) } })
      a.arm(); a.arm()
      expect(vi.getTimerCount()).toBe(1)
      vi.advanceTimersByTime(60e3)
      expect(said).toEqual(['A phone asked to connect 1 min ago, but no connection came about.'])
      vi.advanceTimersByTime(TROUBLE_MS)
      expect(said.at(-1)).toBeNull()
      expect(vi.getTimerCount()).toBe(0)
      a.arm(); expect(vi.getTimerCount()).toBe(0) // nothing to say
      trouble.at = Date.now(); screen = false; a.arm()
      vi.advanceTimersByTime(60e3)
      expect(vi.getTimerCount()).toBe(0) // not on screen
    } finally { vi.useRealTimers() }
  })
})

describe('the page opened at its remotes pane', () => {
  it('has what the pane draws with before boot waits for anything', () => {
    const app = readFileSync(new URL('../js/app.js', import.meta.url), 'utf8')
    const boot = app.search(/^(?:const \w+ = )?await /m)
    for (const name of ['PAD', 'padAge']) {
      const at = app.indexOf(`const ${name} = `)
      expect(at).toBeGreaterThan(0)
      expect(at).toBeLessThan(boot)
    }
  })
})

describe('padPastLayer: a phone while this page is another Mote\'s remote', () => {
  it('still works the player', () => {
    for (const k of ['toggle', 'rew', 'ffw', 'prev', 'next', 'vol-up', 'vol-down', 'mute', 'chap-prev', 'chap-next', 'shuffle', 'repeat']) expect(padPastLayer({ t: 'key', k }), k).toBe(true)
    for (const t of ['seek', 'vol', 'sub', 'rate']) expect(padPastLayer({ t }), t).toBe(true)
  })
  it('moves, opens, fills the screen and types nothing', () => {
    for (const k of ['fill', 'up', 'down', 'left', 'right', 'ok', 'back', 'home']) expect(padPastLayer({ t: 'key', k }), k).toBe(false)
    for (const t of ['go', 'text', 'search', 'submit']) expect(padPastLayer({ t }), t).toBe(false)
    expect(padPastLayer(null)).toBe(false)
  })
})

describe('controlLine: a Mote this device controls', () => {
  it.each([[{ live: true, name: 'Den', used: 0 }, 'live', 'connected'], [{ name: 'Den', used: 0 }, '', 'last used 5 min ago'], [{ name: '', used: 0 }, '', 'not connected yet']])('%o', (t, dot, text) => expect(controlLine(t, 5 * 60e3)).toEqual({ dot, text }))
})

describe('what a phone is told of the focus', () => {
  const el = pad => ({ closest: q => q === '[data-pad="no"]' && pad ? {} : null })
  it('nothing inside what is not its to use, such as the open remote', () => {
    expect([mayTell(el(false)), mayTell(el(true)), mayTell(null)]).toEqual([true, false, false])
  })
  it('only after an arrow that moved or found an edge', () => {
    for (const k of ['up', 'down', 'left', 'right']) expect([true, NOPE_EDGE, false].map(ok => movedFocus({ t: 'key', k }, ok))).toEqual([true, true, false])
    expect(movedFocus({ t: 'key', k: 'ok' }, true)).toBe(false)
    expect(movedFocus({ t: 'go', to: 'home' }, true)).toBe(false)
  })
})
