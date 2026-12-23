import { describe, it, expect } from 'vitest'
import {
  swipeDir, tapGuard, pointerOwner, undoPairing, launchPair, retryDelay, livePos, nextSkew, takeState, takeText, liveKeys, jump, clock, spokenTime, statusLine, failState, phoneName,
  nopeSays, REFUSED_BUZZ, EDGE_BUZZ, REMOTE_TEXT, SWIPE_PX, TRUST_MS, TYPED_MS, RETRY_S
} from '../js/pad-remote.js'
import { newRoom, newPad, pairLink } from '../js/pad-pair.js'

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
    expect(statusLine('live', 'TV', { gesture: true }).text).toBe('Press any key on TV once.')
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
    expect(['gone', 'used', 'fake', 'offline', 'bad', 'timeout', 'slow', 'closed'].map(failState)).toEqual(['gone', 'used', 'fake', 'offline', 'fake', 'asleep', 'asleep', 'asleep'])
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
