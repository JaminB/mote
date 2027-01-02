import { describe, it, expect, vi } from 'vitest'
import { stepText } from '../js/otherstep.js'
import { readFileSync } from 'node:fs'
import {
  swipeDir, tapGuard, pointerOwner, undoPairing, launchPair, retryDelay, askTwice, AGAIN_MS, JUST_USED_MS, livePos, nextSkew, takeState, takeText, liveKeys, modesOf, modeWanted, jump, clock, spokenTime, statusLine, failState, RETRIED, REMOTE_CHECK, REMOTE_HELP, phoneName,
  nopeSays, REFUSED_BUZZ, EDGE_BUZZ, REMOTE_TEXT, SWIPE_PX, TRUST_MS, TYPED_MS, RETRY_S,
  screenOf, autoSwitch, IDLE_MS, sectionStrip, touchStart, touchMore, padSteps, isTap, edgeDir, artJoin, keepArt, artFor, playLine, rateLabel, transport,
  STEP_PX, SLOP_PX, TAP_MS, EDGE_PX, ART_KEEP, STATES, pace, hintKeeper, deviceWords, wordsFor, lineWords, REMOTE_TEXT as RT, BOOK_KEYS, bookLine } from '../js/pad-remote.js'
import { artParts, checkArt, GO_TO } from '../js/pad-wire.js'
import { newRoom, newPad, pairLink } from '../js/pad-pair.js'
import { OFFERS } from '../js/pad-host.js'

describe('nopeSays', () => {
  it('ticks at an edge and says nothing', () => {
    expect(nopeSays({ t: 'nope', k: 'down', why: 'edge' })).toEqual({ buzz: EDGE_BUZZ, toast: null })
  })
  it('buzzes and says a refusal, also from a page that gives no why', () => {
    expect(nopeSays({ t: 'nope', k: 'ok' })).toEqual({ buzz: REFUSED_BUZZ, toast: REMOTE_TEXT.refused })
    expect(nopeSays(null)).toEqual({ buzz: REFUSED_BUZZ, toast: REMOTE_TEXT.refused })
  })
})

describe('swipeDir', () => {
  it('reads a swipe by its longer side, and a short move as a tap', () => {
    expect(swipeDir(40, 5)).toBe('right')
    expect(swipeDir(-40, 5)).toBe('left')
    expect(swipeDir(5, 40)).toBe('down')
    expect(swipeDir(5, -40)).toBe('up')
    expect(swipeDir(SWIPE_PX - 1, 0)).toBeNull()
    expect(swipeDir(NaN, 0)).toBeNull()
  })
})

describe('retryDelay', () => {
  it('backs off, then stops', () => {
    expect(RETRY_S.map((_, i) => retryDelay(i))).toEqual([1000, 2000, 4000, 8000])
    expect(retryDelay(RETRY_S.length)).toBeNull()
    expect(retryDelay(-1)).toBeNull()
  })
})

describe('askTwice', () => {
  it('asks a Mote used just now a second time, once it has room for one more offer', () => {
    expect(askTwice(1000, 1000)).toBe(AGAIN_MS)
    expect(askTwice(1000, 999 + JUST_USED_MS)).toBe(AGAIN_MS)
    expect(AGAIN_MS / 1000 * OFFERS.rate).toBeGreaterThan(1)
  })
  it('asks once when it was longer ago, never, or by a clock that was set back', () => {
    for (const [used, now] of [[1000, 1000 + JUST_USED_MS], [0, 5], [undefined, 5], [2000, 1000]]) expect(askTwice(used, now)).toBeNull()
  })
})

describe('the bar between messages', () => {
  const play = { pos: 100, dur: 200, paused: false, rate: 1, at: 10000 }
  it('moves on by the phone\'s clock, corrected by the skew', () => {
    expect(livePos(play, 15000)).toBe(105)
    expect(livePos(play, 15000, 2000)).toBe(103)
    expect(livePos({ ...play, rate: 2 }, 15000)).toBe(110)
    expect(livePos({ ...play, paused: true }, 99999)).toBe(100)
    expect(livePos(play, 1e9)).toBe(200)
    expect(livePos({ ...play, dur: 0 }, 20000)).toBe(110)
    expect(livePos(play, 0)).toBe(100)
    expect(livePos(null, 1)).toBe(0)
  })
  it('smooths the skew', () => {
    expect(nextSkew(null, 1000, 1500)).toBe(500)
    expect(nextSkew(500, 1000, 2900)).toBe(500 + (1900 - 500) / 4)
  })
})

describe('believing presses', () => {
  it('keeps the phone\'s press over older states for a while', () => {
    expect(takeState({ ack: 4, sent: 5, sentAt: 0, now: TRUST_MS })).toBe(false)
    expect(takeState({ ack: 4, sent: 5, sentAt: 0, now: TRUST_MS + 1 })).toBe(true)
    expect(takeState({ ack: 5, sent: 5, sentAt: 0, now: 0 })).toBe(true)
    expect(takeText({ typedAt: 0, now: TYPED_MS })).toBe(false)
    expect(takeText({ typedAt: 0, now: TYPED_MS + 1 })).toBe(true)
  })
  it('lights the transport only while something plays', () => {
    expect(liveKeys(null).has('toggle')).toBe(false)
    expect(liveKeys(null).has('ok')).toBe(true)
    expect(liveKeys({}).has('toggle')).toBe(true)
    expect(jump({ kind: 'book' })).toBe(30)
    expect(jump(null)).toBe(10)
  })
})

describe('time words', () => {
  it('shows and speaks times', () => {
    expect(clock(724)).toBe('12:04')
    expect(clock(-1)).toBe('0:00')
    expect(spokenTime(724, 888)).toBe('12 minutes 4 seconds of 14 minutes 48 seconds')
    expect(spokenTime(3661, 0)).toBe('1 hour 1 minute 1 second')
    expect(spokenTime(0)).toBe('0 seconds')
  })
})

describe('statusLine / failState', () => {
  it('says each state in a line', () => {
    expect(statusLine('connecting', 'TV')).toEqual({ dot: 'wait', text: 'Connecting…' })
    expect(statusLine('slow', 'TV').text).toBe('Still looking for TV…')
    expect(statusLine('live', 'TV')).toEqual({ dot: 'live', text: '' })
    const g = statusLine('live', 'TV', { gesture: true })
    expect(g.text).toBe('TV waits for a first key press.')
    expect(g.steps.map(stepText)).toEqual(['On TV: press any key once.'])
    expect(statusLine('live', 'TV', { others: ['tablet'] }).text).toBe('tablet is also connected.')
    expect(statusLine('live', 'TV', { others: ['a', 'b'] }).text).toBe('a, b are also connected.')
    expect(statusLine('lost', '').text).toBe('Lost Mote. Reconnecting…')
    expect(statusLine('asleep', 'TV')).toMatchObject({ retry: true })
    expect(statusLine('offline', 'TV')).toMatchObject({ retry: true })
    expect(statusLine('gone', 'TV')).toMatchObject({ text: 'Removed on TV.', forget: true })
    expect(statusLine('used', 'TV')).toMatchObject({ forget: true })
    expect(statusLine('fake', 'TV')).toMatchObject({ dot: 'bad', forget: true })
    expect(statusLine('idle', 'TV')).toEqual({ dot: 'off', text: '' })
  })
  it('turns failures into states', () => {
    expect(['gone', 'used', 'fake', 'offline', 'bad', 'timeout', 'unreachable', 'slow', 'closed', 'failed', 'busy'].map(failState)).toEqual(['gone', 'used', 'fake', 'unmet', 'fake', 'asleep', 'apart', 'cut', 'cut', 'cut', 'cut'])
    for (const s of RETRIED) expect(statusLine(s, 'TV')).toMatchObject({ retry: true, check: true })
    expect(REMOTE_CHECK.startsWith(REMOTE_HELP + '/')).toBe(true)
  })
  const saw = { mine: { near: true, far: true }, theirs: { near: true, far: false }, tried: 3, heard: false }
  it('names the stage a try ended at, and what to do', () => {
    expect(statusLine('offline', 'Den').text).toBe('This phone is offline.')
    expect(statusLine('unmet', 'Den').text).toBe('This phone cannot reach the service that introduces it to Den.')
    expect(statusLine('asleep', 'Den').text).toBe('Den is not answering.')
    expect(statusLine('asleep', 'Den').steps.map(stepText)).toEqual(['On Den: open Mote, in a tab you can see.', 'On Den: devices, remotes, read why, if Mote is open.'])
    expect(statusLine('cut', 'Den').text).toBe('The connection to Den broke off while it was being set up.')
    expect(statusLine('apart', 'Den', { saw })).toMatchObject({ text: 'Den answered, but this phone cannot reach it directly.', detail: '3 ways tried. Offered by this phone: an address of its own and the one the internet sees; by Den: only an address of its own.' })
  })
  it('blames a VPN or a firewall only as something that may be so', () => {
    for (const s of STATES) {
      const l = statusLine(s, 'Den', { saw })
      const words = `${l.text} ${l.note || ''}`
      if (/VPN|firewall/i.test(words)) expect(words).toMatch(/a VPN or firewall on either of them may be in the way/)
    }
    expect(statusLine('apart', 'Den').note).toContain('may be on different networks')
  })
  it('says what was seen when that explains it', () => {
    const none = { near: false, far: false }
    expect(statusLine('apart', 'Den', { saw: { ...saw, mine: none } }).text).toBe('This phone’s browser gave no address to connect to.')
    expect(statusLine('apart', 'Den', { saw: { ...saw, theirs: none } }).text).toBe('The browser on Den gave no address to connect to.')
    expect(statusLine('apart', 'Den', { saw: { ...saw, theirs: none } }).steps.map(stepText)).toEqual(['On Den: the browser’s settings or extensions, allow WebRTC.'])
    expect(statusLine('apart', 'Den', { saw, mobile: true })).toMatchObject({ text: 'This phone is on mobile data, and could not reach Den from there.', note: 'Connect this phone to the same Wi-Fi as Den.' })
  })
  it('says a link may have run out only while it never connected', () => {
    expect(statusLine('asleep', '', { fresh: true }).note).toBe('The link may also have run out: it works for 10 minutes.')
    expect(statusLine('asleep', '', { fresh: true }).steps.map(stepText)).toEqual(['On the TV: open Mote, in a tab you can see.', 'On the TV: devices, remotes, press “pair a remote”.'])
    expect(statusLine('asleep', 'Den').note).not.toContain('run out')
    expect(statusLine('gone', '', { fresh: true })).toMatchObject({ text: 'That link no longer works: it ran out or was removed.', forget: true })
    expect(statusLine('gone', 'Den').text).toBe('Removed on Den.')
  })
  it('calls a page without a name the TV', () => {
    expect(statusLine('asleep', '').text).toBe('The TV is not answering.')
    expect(statusLine('unmet', 'Mote').text).toContain('introduces it to the TV.')
  })
})

describe('phoneName', () => {
  it('names the device by its kind', () => {
    expect(phoneName({ ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)' })).toBe('iPhone')
    expect(phoneName({ ua: 'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X)' })).toBe('iPad')
    expect(phoneName({ ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Mobile/15E148' })).toBe('iPad')
    expect(phoneName({ ua: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) Mobile Safari' })).toBe('Android phone')
    expect(phoneName({ ua: 'Mozilla/5.0 (Linux; Android 15; Tab)' })).toBe('Android tablet')
    expect(phoneName({ ua: 'Mozilla/5.0 (Linux; Android 15) Mobile', mobile: false })).toBe('Android tablet')
    expect(phoneName({ platform: 'Android', ua: 'Mobile' })).toBe('Android phone')
    expect(phoneName()).toBe('phone')
  })
  it('has its words', () => {
    expect(REMOTE_TEXT.forgetAsk('TV')).toBe('Forget TV?')
    expect(REMOTE_TEXT.typing('TV')).toBe('Typing on TV.')
  })
})

describe('tapGuard', () => {
  it('skips the click of a touch that already sent, however long it was held', () => {
    const g = tapGuard()
    g.down()
    expect(g.click(1)).toBe(false) // the hold's own click, after any time
    expect(g.click(1)).toBe(true) // a later click alone (a screen reader's) is a press
  })
  it('sends a keyboard or screen reader click, with or without a touch before it', () => {
    const g = tapGuard()
    expect(g.click(0)).toBe(true)
    g.down()
    expect(g.click(0)).toBe(true)
    expect(g.click(1)).toBe(true) // that click cleared the touch too
  })
  it('forgets a touch the browser cancelled', () => {
    const g = tapGuard()
    g.down(); g.cancel()
    expect(g.click(1)).toBe(true)
  })
})

describe('pointerOwner', () => {
  it('lets the first finger own a hold, ignores a second, and frees only for the owner', () => {
    const o = pointerOwner()
    expect(o.take(1)).toBe(true)
    expect(o.take(2)).toBe(false) // a second finger
    expect(o.is(1)).toBe(true); expect(o.is(2)).toBe(false)
    expect(o.free(2)).toBe(false) // its lift ends nothing
    expect(o.is(1)).toBe(true)
    expect(o.free(1)).toBe(true)
    expect(o.free(1)).toBe(false) // a touch's leave after its up
    expect(o.is(1)).toBe(false)
    expect(o.take(2)).toBe(true)
    expect(o.take(0) || o.free(0)).toBe(false)
  })
})

describe('undoPairing', () => {
  it('gives back what a new pairing replaced only when it failed for good', () => {
    for (const st of ['gone', 'used', 'fake']) expect(undoPairing(st)).toBe(true)
    for (const st of ['asleep', 'offline', 'lost', 'live', 'connecting']) expect(undoPairing(st)).toBe(false)
  })
})

describe('launchPair', () => {
  const room = newRoom(); const pad = newPad()
  it('reads the pairing of a link that launched the installed remote, from this origin only', () => {
    const link = pairLink('https://site.example/mote/remote/', { room, ...pad })
    expect(launchPair(link, 'https://site.example')).toEqual({ room, ...pad })
    expect(launchPair(link, 'https://other.example')).toBeNull()
    expect(launchPair('https://site.example/mote/remote/', 'https://site.example')).toBeNull()
    expect(launchPair('https://site.example/mote/remote/#p=nonsense', 'https://site.example')).toBeNull()
    expect(launchPair('not a url', 'https://site.example')).toBeNull()
    expect(launchPair(null, 'https://site.example')).toBeNull()
  })
  it('has words for a pairing this phone could not save', () => {
    expect(REMOTE_TEXT.unsaved).toMatch(/did not use the link/)
  })
})

describe('level 2: nopeSays for a go', () => {
  it('says what to do when a go is refused', () => {
    expect(nopeSays({ t: 'nope', k: 'go' })).toEqual({ buzz: REFUSED_BUZZ, toast: REMOTE_TEXT.goRefused })
  })
  it('only buzzes for a subtitle or speed the TV no longer offers', () => {
    expect(nopeSays({ t: 'nope', k: 'sub' })).toEqual({ buzz: REFUSED_BUZZ, toast: null })
    expect(nopeSays({ t: 'nope', k: 'rate' })).toEqual({ buzz: REFUSED_BUZZ, toast: null })
  })
})

describe('level 2: liveKeys and transport', () => {
  const book = { kind: 'book', chap: { i: 0, n: 3, title: 'One' } }
  it('offers the chapter keys only to a page that speaks level 2 and sends a chapter', () => {
    expect(liveKeys(book, 2).has('chap-next')).toBe(true)
    expect(liveKeys(book, 1).has('chap-next')).toBe(false)
    expect(liveKeys({ kind: 'book', chap: null }, 2).has('chap-prev')).toBe(false)
    expect(liveKeys(null, 2).has('chap-prev')).toBe(false)
  })
  it('gives a book its chapters, everything else its neighbours', () => {
    expect(transport(book, 2)).toEqual(['chap-prev', 'rew', 'toggle', 'ffw', 'chap-next'])
    expect(transport(book, 1)).toEqual(['prev', 'rew', 'toggle', 'ffw', 'next'])
    expect(transport({ kind: 'video' }, 2)).toEqual(['prev', 'rew', 'toggle', 'ffw', 'next'])
    expect(transport(null)).toEqual(['prev', 'rew', 'toggle', 'ffw', 'next'])
  })
})

describe('a book open on the TV', () => {
  const book = { title: 'The Paper Lighthouse', chapter: 'First', pct: 12 }
  it('has its own strip, whose keys are live only then', () => {
    expect(BOOK_KEYS.map(b => b.label)).toEqual(['previous page', 'next page', 'contents', 'larger', 'smaller', 'listen from here', 'close the book'])
    for (const { k } of BOOK_KEYS) expect([liveKeys(null, 4, book).has(k), liveKeys(null, 4).has(k), liveKeys(null, 4, null).has(k)]).toEqual([true, false, false])
  })
  it('says where the book is', () => {
    expect([bookLine(book), bookLine({ ...book, chapter: '' }), bookLine({ ...book, pct: -1 })]).toEqual(['First \u00b7 12 %', '12 %', 'First'])
  })
})

describe('level 4: shuffle and repeat', () => {
  const song = { kind: 'audio', shuffle: true, repeat: 'one' }
  it('offers the two for a song on a page that knows them', () => {
    expect(['shuffle', 'repeat'].map(k => liveKeys(song, 4).has(k))).toEqual([true, true])
    for (const [play, f] of [[song, 3], [song, 1], [{ kind: 'book', shuffle: false, repeat: '' }, 4], [{ kind: 'audio' }, 4], [null, 4]]) {
      expect(modesOf(play, f)).toBeNull(); expect(liveKeys(play, f).has('shuffle')).toBe(false)
    }
  })
  it('says how each is', () => {
    expect(modesOf(song, 4)).toEqual({ shuffle: { on: true, label: 'shuffle', word: 'shuffle' }, repeat: { on: true, label: 'repeat one', word: 'repeat one' } })
    expect(modesOf({ ...song, shuffle: false, repeat: 'off' }, 4)).toMatchObject({ shuffle: { on: false }, repeat: { on: false, label: 'repeat off', word: 'repeat' } })
  })
  it('a press asks for what it is to be: shuffle the other way, repeat off, all, one', () => {
    expect([modeWanted(song, 'shuffle'), modeWanted({ ...song, shuffle: false }, 'shuffle')]).toEqual([false, true])
    expect(['one', 'off', 'all'].map(repeat => modeWanted({ ...song, repeat }, 'repeat'))).toEqual(['off', 'all', 'one'])
    expect([modeWanted(song, 'next'), modeWanted(null, 'ok')]).toEqual([undefined, undefined])
  })
})

describe('level 2: screens', () => {
  it('shows pairing with nothing paired, the card when the Mote is not answering or the pairing ended, else the pivots', () => {
    expect(screenOf({ state: 'live', paired: false })).toBe('pair')
    for (const s of ['asleep', 'unmet', 'apart', 'cut', 'offline', 'gone', 'used', 'fake']) expect(screenOf({ state: s, paired: true })).toBe('down')
    for (const s of ['idle', 'connecting', 'slow', 'live', 'lost']) expect(screenOf({ state: s, paired: true })).toBe('pad')
    for (const s of STATES) expect(['pair', 'down', 'pad']).toContain(screenOf({ state: s, paired: true }))
  })
  it('switches to playing on the first play, back to remote after a quiet stop or when the TV wants typing', () => {
    const p = { kind: 'video', title: 'T' }
    expect(autoSwitch({ pivot: 'remote', was: null, now: p, first: true })).toBe('playing')
    expect(autoSwitch({ pivot: 'remote', was: null, now: p, idle: 0, t: IDLE_MS })).toBe('playing')
    expect(autoSwitch({ pivot: 'playing', was: null, now: null, idle: 1000, t: 1000 + IDLE_MS })).toBe('remote')
    expect(autoSwitch({ pivot: 'playing', was: p, now: p, typing: { kind: 'search' } })).toBe('remote')
    expect(autoSwitch({ pivot: 'playing', was: p, now: p, typing: { kind: 'secret' } })).toBe('playing')
  })
  it('leaves the user\'s own choice alone between those', () => {
    const p = { kind: 'video', title: 'T' }
    expect(autoSwitch({ pivot: 'remote', was: p, now: p })).toBe('remote')
    expect(autoSwitch({ pivot: 'playing', was: null, now: null })).toBe('playing')
    expect(autoSwitch({ pivot: 'elsewhere', was: null, now: null })).toBe('remote')
  })
  it('never moves a pivot the user chose by hand on this connection', () => {
    const p = { kind: 'video', title: 'T' }
    expect(autoSwitch({ pivot: 'remote', was: null, now: p, first: true, byHand: true })).toBe('remote')
    expect(autoSwitch({ pivot: 'remote', was: null, now: p, idle: 0, t: 60000, byHand: true })).toBe('remote')
    expect(autoSwitch({ pivot: 'playing', was: null, now: null, idle: 0, t: 60000, byHand: true })).toBe('playing')
    expect(autoSwitch({ pivot: 'playing', was: p, now: p, typing: { kind: 'search' }, byHand: true })).toBe('playing')
  })
  it('does not flip on a short gap: a stop, then the next play within IDLE_MS', () => {
    const p = { kind: 'video', title: 'T' }
    const q = { kind: 'video', title: 'U' }
    expect(autoSwitch({ pivot: 'remote', was: p, now: null, idle: 100, t: 100 })).toBe('remote') // stopped, not yet quiet
    expect(autoSwitch({ pivot: 'playing', was: p, now: null, idle: 100, t: 100 })).toBe('playing')
    expect(autoSwitch({ pivot: 'remote', was: null, now: q, idle: 100, t: 100 + IDLE_MS - 1 })).toBe('remote') // the next one, soon after
    expect(autoSwitch({ pivot: 'remote', was: null, now: q, idle: null, t: 9e9 })).toBe('remote') // never quiet, not the first
  })
  it('keeps the card through a film loading: a loading play is open, and its line says so', () => {
    const loading = { kind: 'video', title: 'T', sub: 'S1 E2', loading: true }
    const playing = { kind: 'video', title: 'T', sub: 'S1 E2' }
    // the theater opens (loading), then the file arrives: open all the way, the user's remote pivot stays
    expect(autoSwitch({ pivot: 'remote', was: loading, now: playing })).toBe('remote')
    expect(autoSwitch({ pivot: 'playing', was: loading, now: playing })).toBe('playing')
    expect(playLine(loading)).toBe('S1 E2 · loading')
    expect(playLine({ title: 'T', loading: true })).toBe(REMOTE_TEXT.loading)
  })
  it('lights the TV\'s section on the strip, and rests it while a go would be refused', () => {
    const s = sectionStrip('music')
    expect(s.map(x => x.to)).toEqual(GO_TO)
    expect(s.filter(x => x.on).map(x => x.to)).toEqual(['music'])
    expect(s.every(x => !x.rests)).toBe(true)
    expect(sectionStrip('', 'dialog').every(x => x.rests && !x.on)).toBe(true)
    expect(sectionStrip('home', 'player').every(x => x.rests)).toBe(true)
    expect(sectionStrip('home', 'dock').every(x => !x.rests)).toBe(true)
  })
})

describe('level 2: the touchpad', () => {
  const drag = (dx, dy, steps = 10) => {
    let g = touchStart(100, 100); const moves = []
    for (let i = 1; i <= steps; i++) { const r = padSteps(g, 100 + dx * i / steps, 100 + dy * i / steps); g = r.g; moves.push(...r.moves) }
    return { g, moves }
  }
  it('moves one step per 44 px: a drag of 50 px is one move, of 200 px four', () => {
    expect(STEP_PX).toBe(44)
    expect(drag(50, 0).moves).toEqual(['right'])
    expect(drag(0, 200).moves).toEqual(['down', 'down', 'down', 'down'])
    expect(drag(-200, 0, 1).moves).toEqual(['left', 'left', 'left', 'left']) // one big jump of the finger
    expect(drag(0, -90).moves).toEqual(['up', 'up'])
    expect(drag(43, 0).moves).toEqual([])
  })
  it('locks to the axis it started on', () => {
    // mostly right, drifting down by more than a step: still only right
    expect(drag(100, 60).moves).toEqual(['right', 'right'])
    let g = touchStart(0, 0)
    g = padSteps(g, 12, 2).g
    expect(g.axis).toBe('x')
    expect(padSteps(g, 12, 300).moves).toEqual([])
  })
  it('sends steps back the other way when the finger goes back over its line', () => {
    let { g } = drag(100, 0)
    const back = padSteps(g, 100 + 80, 100); g = back.g
    expect(back.moves).toEqual(['left'])
    expect(padSteps(g, 100 - 50, 100).moves).toEqual(['left', 'left'])
  })
  it('waits for SLOP_PX before choosing an axis, and a still finger is a tap', () => {
    const g = touchStart(5, 5)
    const r = padSteps(g, 5 + SLOP_PX - 1, 5)
    expect(r.moves).toEqual([]); expect(r.g.axis).toBeNull()
    expect(isTap(r.g, TAP_MS - 1)).toBe(true)
    expect(isTap(r.g, TAP_MS + 1)).toBe(false)
    expect(isTap(drag(50, 0).g, 50)).toBe(false)
    expect(isTap(null, 1)).toBe(false)
    expect(isTap(touchMore(r.g), 10)).toBe(false) // a second finger: a pinch never taps
    expect(touchMore(null)).toBe(null)
    expect(padSteps(g, NaN, 5).moves).toEqual([])
  })
  it('repeats at the edge it was moving toward, only there', () => {
    const box = { w: 300, h: 200 }
    const right = drag(100, 0).g
    expect(edgeDir(right, { x: box.w - EDGE_PX + 1, y: 50 }, box)).toBe('right')
    expect(edgeDir(right, { x: 150, y: 50 }, box)).toBeNull()
    expect(edgeDir(right, { x: 2, y: 50 }, box)).toBeNull() // the other edge
    expect(edgeDir(drag(-100, 0).g, { x: 2, y: 50 }, box)).toBe('left')
    expect(edgeDir(drag(0, 100).g, { x: 50, y: box.h - 2 }, box)).toBe('down')
    expect(edgeDir(drag(0, 100).g, { x: 50, y: 50 }, box)).toBeNull()
    expect(edgeDir(drag(0, -100).g, { x: 50, y: 2 }, box)).toBe('up')
    expect(edgeDir(drag(0, -100).g, { x: 50, y: 150 }, box)).toBeNull()
    expect(edgeDir(touchStart(0, 0), { x: 0, y: 0 }, box)).toBeNull()
  })
})

describe('level 2: pictures on the phone', () => {
  const url = 'data:image/jpeg;base64,' + Buffer.from([0xff, 0xd8, 0xff, 0xe0, ...Array(9000).fill(3)]).toString('base64')
  const parts = artParts('pic1', url).map(checkArt)
  it('joins the parts of the playing picture, in any order', () => {
    let held = null; let got = null
    for (const m of [...parts].reverse()) { const r = artJoin(held, m, 'pic1'); held = r.held; got = r.url ?? got }
    expect(got).toBe(url)
    expect(held).toBeNull()
  })
  it('drops parts of a picture that is not the one playing', () => {
    const r = artJoin(null, parts[0], 'other')
    expect(r).toEqual({ held: null, url: null })
    expect(artJoin(null, parts[0], '').url).toBeNull()
    const mid = artJoin(null, parts[0], 'pic1').held
    expect(artJoin(mid, { ...parts[1], id: 'other' }, 'pic1').held).toBe(mid)
  })
  it('starts over when a part says another count, and refuses a whole that is not a picture', () => {
    const mid = artJoin(null, parts[0], 'pic1').held
    const again = artJoin(mid, { t: 'art', id: 'pic1', i: 0, n: 2, d: 'AAAA' }, 'pic1').held
    expect(again.n).toBe(2)
    const svg = 'data:image/svg+xml;base64,' + Buffer.from('<svg></svg>').toString('base64')
    expect(artJoin(null, { t: 'art', id: 'x', i: 0, n: 1, d: svg }, 'x')).toEqual({ held: null, url: null })
  })
  it('keeps at most 4 pictures, the newest first', () => {
    let list = []
    for (let i = 0; i < 6; i++) list = keepArt(list, 'p' + i, 'u' + i)
    expect(list.map(x => x.id)).toEqual(['p5', 'p4', 'p3', 'p2'])
    expect(ART_KEEP).toBe(4)
    list = keepArt(list, 'p3', 'u3')
    expect(list.map(x => x.id)).toEqual(['p3', 'p5', 'p4', 'p2'])
    expect(artFor(list, 'p4')).toBe('u4')
    expect(artFor(list, 'p0')).toBeNull()
    expect(artFor(null, 'p0')).toBeNull()
    expect(artFor(list, '')).toBeNull()
    expect(keepArt(null, 'a', 'b')).toEqual([{ id: 'a', url: 'b' }])
  })
})

describe('level 2: the playing card\'s words', () => {
  it('puts who and the chapter under the title', () => {
    expect(playLine({ sub: 'Mara Vell', chap: { title: 'Two' } })).toBe('Mara Vell · Two')
    expect(playLine({ sub: '', chap: null })).toBe('')
    expect(playLine(null)).toBe('')
  })
  it('writes a speed', () => {
    expect(rateLabel(1.25)).toBe('1.25×')
    expect(rateLabel(1)).toBe('1×')
  })
})
describe('the ring keys in remote.css', () => {
  // The ring's buttons carry the class of their key (up, down, left, right, ok). A rule for one of those
  // classes on its own reaches the ring's button too: `.down`, once the "not connected" screen's class,
  // pushed the down arrow off its place.
  const css = readFileSync(new URL('../remote/remote.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const selectors = [...css.matchAll(/([^{}]+)\{/g)].flatMap(m => m[1].split(','))
    .map(s => s.trim().replace(/^\.rmt(?:-page)?\s+/, '')).filter(s => s && !s.startsWith('@')) // every rule is under .rmt
  for (const key of ['up', 'down', 'left', 'right', 'ok']) {
    it(`styles .${key} only inside the ring or another named part`, () => {
      const loose = selectors.filter(s => new RegExp(`^\\.${key}(?![\\w-])`).test(s.split(/[\s>+~]+/)[0]))
      expect(loose).toEqual([])
    })
  }
})

describe('the remote used in another window', () => {
  it('says so on a card of its own, with a way to take it back', () => {
    const line = statusLine('elsewhere', 'Living room')
    expect(line.text).toBe('The remote for Living room is used in another window.')
    expect(line).toMatchObject({ dot: 'off', retry: true, again: 'use it here' })
    expect(line.check || line.forget).toBeFalsy()
    expect(screenOf({ state: 'elsewhere', paired: true })).toBe('down')
    expect(STATES.has('elsewhere')).toBe(true)
  })
})

describe('the remote\'s words inside Mote', () => {
  const app = wordsFor('app'); const page = wordsFor('page')
  it('speak of a device and of any Mote, in every text and every state', () => {
    const said = Object.values(app.TEXT).map(t => typeof t === 'function' ? t('Attic') : t)
    for (const s of STATES) for (const fresh of [true, false]) for (const mobile of [true, false]) for (const saw of [null, { mine: {}, theirs: {} }, { mine: { near: true }, theirs: {} }]) said.push(...Object.values(lineWords(statusLine(s, '', { fresh, mobile, saw }), app.w, 'Mote')).filter(x => typeof x === 'string'))
    for (const s of STATES) for (const fresh of [true, false]) said.push(...(lineWords(statusLine(s, '', { fresh, gesture: true }), app.w, 'Mote').steps || []).map(stepText))
    said.push(stepText(app.TEXT.pairStep))
    for (const t of said.filter(t => typeof t === 'string')) expect(t).not.toMatch(/phone|\bTV\b/i)
    expect(app.TEXT.pairedHere).toBe('paired with this device')
  })
  it('stay a phone\'s at remote/', () => {
    expect(page.TEXT).toBe(RT)
    const line = statusLine('apart', '', { mobile: true })
    expect(lineWords(line, page.w, 'Mote')).toEqual(line)
  })
  it('leave a name alone', () => {
    expect(deviceWords('Lost the TV den. This phone', 'the TV den')).toBe('Lost the TV den. This device')
    expect(lineWords(statusLine('live', 'x', { others: ['this phone'] }), app.w, 'x').text).toBe('this phone is also connected.')
  })
  it('a computer is not called a phone', () => {
    expect(phoneName({ ua: 'Windows', other: 'computer' })).toBe('computer')
    expect(phoneName({ ua: 'Windows' })).toBe('phone')
  })
})

describe('a Mote that will not stop talking', () => {
  it('pace: once in a while, however often it is asked', () => {
    const due = pace(7000); let n = 0
    for (let t = 0; t < 14000; t += 5) if (due(t)) n++
    expect(n).toBe(2)
  })
  it('hintKeeper: the first at once, then once a second, and the last word counts', () => {
    vi.useFakeTimers()
    const put = []; const k = hintKeeper(h => put.push(h), 1000)
    for (let i = 0; i < 500; i++) { k.give('h' + i); vi.advanceTimersByTime(5) } // 2.5 s
    expect(put.length).toBe(3)
    vi.advanceTimersByTime(1000); expect(put.at(-1)).toBe('h499'); expect(put.length).toBe(4)
    vi.advanceTimersByTime(5000); expect(put.length).toBe(4)
    vi.useRealTimers()
  })
  it('hintKeeper: what waited for one Mote is not written on the next', () => {
    vi.useFakeTimers()
    const put = []; const k = hintKeeper(h => put.push(h), 1000)
    k.give('a'); k.give('b'); k.stop(); vi.advanceTimersByTime(3000)
    expect(put).toEqual(['a'])
    k.give(''); expect(put).toEqual(['a', '']) // '' forgets the hint
    vi.useRealTimers()
  })
})
