import { describe, it, expect, vi } from 'vitest'
import { dockFile, HEARTBEAT_MS, PAUSE_GRACE_MS, MAX_ENTRIES, MAX_NEXT, takesNext, leaseBody, bodyEmpty, newClientId, leaseFor, sameLease, emptyLease, isEmpty, shouldSend, pausedFor, playerState, wishes, toldOf, createLeaseSender, streamingIncomplete, songNear } from '../js/viewing.js'

const H = '08ada5a7a6183aae1e09d831df6748d566095a10'
const H2 = 'c9e15763f722f23e98a29decdfae341b98d53056'

describe('newClientId', () => {
  it('is 16 lowercase hex digits from the random bytes', () => {
    expect(newClientId(n => new Uint8Array(n).fill(0xab))).toBe('abababababababab')
    expect(newClientId(n => Uint8Array.from({ length: n }, (_, i) => i))).toBe('0001020304050607')
    expect(newClientId()).toMatch(/^[0-9a-f]{16}$/)
  })
})

describe('dockFile', () => {
  it('a song that came back after a reload holds nothing: no lease before play', () => {
    expect(dockFile({ play: null, kept: { order: { now: { h: H, i: 0 } } } })).toBeNull()
    expect(dockFile({ play: { hash: H, idx: 2, kept: 9 }, kept: null })).toEqual({ hash: H, idx: 2 })
  })
})

describe('leaseFor', () => {
  it('the song that follows is named only near the end', () => {
    expect([{ at: 100, duration: 200 }, { at: 110, duration: 200, rate: 1 }, { at: 50, duration: 200, rate: 2 }, { at: 0, duration: NaN }].map(songNear)).toEqual([false, true, true, false])
  })
  it('the song that follows is named after what an open title would play, and only where there is room', () => {
    const song = { hash: H, idx: 0, playing: true }
    expect(leaseFor([song], [{ h: H, i: 1 }]).next).toEqual([[H, 1]])
    expect(leaseFor([song], [{ h: H, i: 5 }, { h: H, i: 6 }, { h: H, i: 1 }]).next).toEqual([[H, 5], [H, 6]])
    // once the second element reads it, it is watched and no longer next
    expect(leaseFor([song, { hash: H, idx: 1, playing: true }], [{ h: H, i: 1 }])).toEqual({ watch: [[H, 0], [H, 1]], idle: [] })
  })
  it('a playing player watches; ended, long-paused or hidden-and-paused ones are idle', () => {
    expect(leaseFor([{ hash: H, idx: 0, playing: true }])).toEqual({ watch: [[H, 0]], idle: [] })
    expect(leaseFor([{ hash: H, idx: 0, playing: false, pausedFor: PAUSE_GRACE_MS - 1 }])).toEqual({ watch: [[H, 0]], idle: [] })
    expect(leaseFor([{ hash: H, idx: 0, playing: false, pausedFor: PAUSE_GRACE_MS }])).toEqual({ watch: [], idle: [[H, 0]] })
    expect(leaseFor([{ hash: H, idx: 0, playing: false, pausedFor: 1, hidden: true }])).toEqual({ watch: [], idle: [[H, 0]] })
    expect(leaseFor([{ hash: H, idx: 0, playing: true, hidden: true }])).toEqual({ watch: [[H, 0]], idle: [] })
    expect(leaseFor([{ hash: H, idx: 0, playing: true, ended: true }])).toEqual({ watch: [], idle: [[H, 0]] })
  })

  it('dedupes, and a watch beats an idle for the same file', () => {
    const l = leaseFor([
      { hash: H, idx: 1, playing: true },
      { hash: H, idx: 1, playing: true },
      { hash: H, idx: 1, ended: true },
      { hash: H2, idx: 2, ended: true },
      { hash: H2, idx: 2, ended: true }
    ])
    expect(l).toEqual({ watch: [[H, 1]], idle: [[H2, 2]] })
  })

  it('skips anything that is not a file of a torrent, and caps each list', () => {
    expect(leaseFor([null, { hash: 'nope', idx: 0, playing: true }, { hash: H, idx: -1, playing: true }, { hash: H, idx: 1.5, playing: true }, { hash: H.toUpperCase(), idx: 0, playing: true }, { idx: 0 }]))
      .toEqual(emptyLease())
    const many = Array.from({ length: 12 }, (_, i) => ({ hash: H, idx: i, playing: true }))
    expect(leaseFor(many).watch).toHaveLength(MAX_ENTRIES)
    const idle = Array.from({ length: 12 }, (_, i) => ({ hash: H, idx: i, ended: true }))
    expect(leaseFor(idle).idle).toHaveLength(MAX_ENTRIES)
    expect(leaseFor()).toEqual(emptyLease())
  })
})

describe('next: the open title\'s page', () => {
  const C = '0123456789abcdef'
  it('names what play would read, after the players, never a file a player holds', () => {
    // no title open: the lease is as before, with no next at all
    expect(leaseFor([{ hash: H, idx: 0, playing: true }], [])).toEqual({ watch: [[H, 0]], idle: [] })
    expect(leaseFor([], [{ h: H, i: 3 }])).toEqual({ watch: [], idle: [], next: [[H, 3]] })
    // a film's resume point and its start; one twice is named once
    expect(leaseFor([], [{ h: H, i: 2 }, { h: H, i: 0 }, { h: H, i: 2 }]).next).toEqual([[H, 2], [H, 0]])
    // watched or idle in a player: the player's word wins
    const players = [{ hash: H, idx: 0, playing: true }, { hash: H2, idx: 1, ended: true }]
    expect(leaseFor(players, [{ h: H, i: 0 }, { h: H2, i: 1 }])).toEqual({ watch: [[H, 0]], idle: [[H2, 1]] })
    // anything that is not a file of a torrent, and more than the bridge takes
    expect(leaseFor([], [null, { h: 'nope', i: 0 }, { h: H, i: -1 }, { h: H, i: 1.5 }, { h: H.toUpperCase(), i: 0 }, { i: 0 }, { h: H, i: 100001 }])).toEqual(emptyLease())
    // the highest index the bridge takes
    expect(leaseFor([], [{ h: H, i: 100000 }]).next).toEqual([[H, 100000]])
    const three = [{ h: H, i: 0 }, { h: H, i: 1 }, { h: H2, i: 0 }]
    expect(leaseFor([], three).next).toHaveLength(MAX_NEXT)
  })

  it('is part of what changed and of what is empty', () => {
    const a = leaseFor([], [{ h: H, i: 0 }])
    expect(isEmpty(a)).toBe(false)
    expect(sameLease(a, leaseFor([], [{ h: H, i: 0 }]))).toBe(true)
    expect(sameLease(a, leaseFor([], [{ h: H, i: 1 }]))).toBe(false)
    expect(sameLease(a, emptyLease())).toBe(false)
    // a change of next alone is sent at once; the title closed sends the release once
    expect(shouldSend(emptyLease(), a, { now: 1, sentAt: 0 })).toBe(true)
    expect(shouldSend(a, emptyLease(), { now: 1, sentAt: 0 })).toBe(true)
  })

  it('goes only to a bridge from 0.8.0, which refuses nothing it does not know of', () => {
    for (const v of ['0.8.0', '0.8.1', '0.9.0', '1.0.0', '0.8.0-dev']) expect(takesNext(v), v).toBe(true)
    for (const v of ['0.7.5', '0.7.9', '0.6.0', '', undefined, null, 'x', '8']) expect(takesNext(v), String(v)).toBe(false)
    const l = leaseFor([{ hash: H2, idx: 1, playing: true }], [{ h: H, i: 0 }])
    expect(leaseBody(C, l, true)).toEqual({ client: C, watch: [[H2, 1]], idle: [], next: [[H, 0]] })
    // an older bridge (0.7.5 says "unknown field") gets the lease without it
    expect(leaseBody(C, l, false)).toEqual({ client: C, watch: [[H2, 1]], idle: [] })
    expect(leaseBody(C, l, undefined)).toEqual({ client: C, watch: [[H2, 1]], idle: [] })
    // no next: never an empty list
    expect(leaseBody(C, emptyLease(), true)).toEqual({ client: C, watch: [], idle: [] })
    // a lease of only a next is a release to an older bridge
    const only = leaseFor([], [{ h: H, i: 0 }])
    expect(bodyEmpty(leaseBody(C, only, false))).toBe(true)
    expect(bodyEmpty(leaseBody(C, only, true))).toBe(false)
    expect(bodyEmpty(leaseBody(C, l, false))).toBe(false)
    expect(bodyEmpty({ client: C, watch: [], idle: [[H, 0]] })).toBe(false)
  })
})

describe('sameLease / isEmpty', () => {
  it('compares as sets', () => {
    expect(sameLease({ watch: [[H, 0], [H2, 1]], idle: [] }, { watch: [[H2, 1], [H, 0]], idle: [] })).toBe(true)
    expect(sameLease({ watch: [[H, 0]], idle: [] }, { watch: [], idle: [[H, 0]] })).toBe(false)
    expect(sameLease(null, emptyLease())).toBe(false)
    expect(isEmpty(emptyLease())).toBe(true)
    expect(isEmpty(null)).toBe(true)
    expect(isEmpty({ watch: [], idle: [[H, 0]] })).toBe(false)
  })
})

describe('shouldSend', () => {
  const w = { watch: [[H, 0]], idle: [] }
  it('sends a change at once, a heartbeat when due, and a release once', () => {
    expect(shouldSend(null, emptyLease(), { now: 0, sentAt: 0 })).toBe(false)
    expect(shouldSend(null, w, { now: 0, sentAt: 0 })).toBe(true)
    expect(shouldSend(w, w, { now: HEARTBEAT_MS - 1, sentAt: 0 })).toBe(false)
    expect(shouldSend(w, w, { now: HEARTBEAT_MS, sentAt: 0 })).toBe(true)
    expect(shouldSend(w, emptyLease(), { now: 1, sentAt: 0 })).toBe(true)
    expect(shouldSend(emptyLease(), emptyLease(), { now: HEARTBEAT_MS * 9, sentAt: 0 })).toBe(false)
  })
})

describe('pausedFor', () => {
  it('counts from the moment a player stopped playing', () => {
    const since = new Map()
    expect(pausedFor(since, 'a', false, 1000)).toBe(0)
    expect(pausedFor(since, 'a', false, 4000)).toBe(3000)
    expect(pausedFor(since, 'a', true, 5000)).toBe(0)
    expect(since.has('a')).toBe(false)
    expect(pausedFor(since, 'a', false, 9000)).toBe(0)
  })
})

describe('streamingIncomplete', () => {
  const H = '08ada5a7a6183aae1e09d831df6748d566095a10'
  const p = (o = {}) => ({ hash: H, idx: 0, playing: true, ...o })
  it('a watched file still missing data holds background work', () => {
    expect(streamingIncomplete([p()], () => 0.4)).toBe(true)
    expect(streamingIncomplete([p()], () => undefined)).toBe(true)
    expect(streamingIncomplete([p()], () => 1)).toBe(false)
    expect(streamingIncomplete([p({ playing: false, ended: true })], () => 0.4)).toBe(false)
    expect(streamingIncomplete([], () => 0)).toBe(false)
  })
})

describe('wishes', () => {
  it.each([
    [{ phase: 'start', wantPlay: true }, true], // still being found, without a video element
    [{ phase: 'start', wantPlay: true, failed: true }, false],
    [{ phase: 'start', wantPlay: false }, false], // stopped while it was being found
    [{ paused: false }, true], [{ paused: true }, false], [{ paused: false, ended: true }, false], [{}, false],
    [{ paused: true, seek: { resume: true } }, true], [{ paused: true, seek: { resume: false } }, false],
    [{ paused: true, player: { holding: true, want: true } }, true], [{ paused: true, player: { holding: true, want: false } }, false],
    [{ paused: true, player: { holding: false, want: true } }, false], [undefined, false]
  ])('%o: %s', (player, yes) => expect(wishes(player)).toBe(yes))
})

describe('toldOf: what the app is told of the film, the dock and what is on its way to it', () => {
  const film = { paused: true }; const dock = { on: false }
  const says = (o, playing, held, on = held && 'opening') => expect(toldOf(o)).toEqual({ playing, held, on: on || null })
  it('nothing there', () => { says({}, false, false); says(undefined, false, false) })
  it('a song that is still being opened plays; paused, it is held and arrives so, whatever is there beside it', () => {
    says({ opening: {} }, true, false)
    says({ opening: { held: true } }, false, true)
    says({ opening: { held: true }, dock: { on: false, ended: true } }, false, true)
    says({ opening: { held: true }, dock: { on: true } }, true, false) // the one before it sounds on
  })
  it('a film or a song that is paused is held; one that ended or failed is neither', () => {
    says({ film: { paused: false } }, true, false); says({ film }, false, true, 'film'); says({ film: { phase: 'start', wantPlay: false } }, false, true, 'film')
    says({ film: { ...film, ended: true } }, false, false); says({ film: { ...film, failed: true } }, false, false)
    says({ dock: { on: true } }, true, false); says({ dock }, false, true, 'dock')
    says({ dock: { ...dock, ended: true } }, false, false); says({ dock: { on: true, failed: true } }, false, false)
  })
  it('play goes on with the open film; a song that was held on its way stays held, and does not start over it', () => {
    const opening = { held: true }
    says({ opening, film, dock }, false, true, 'film'); says({ opening, film: { phase: 'start', wantPlay: false } }, false, true, 'film')
    says({ opening, film: { paused: false } }, true, false)
    says({ opening, film: { ...film, ended: true } }, false, true, 'opening'); says({ opening, film: { ...film, failed: true } }, false, true, 'opening')
  })
  it('a film that ended is not the dock\'s to play on', () => says({ film: { ...film, ended: true }, dock }, false, false))
})

describe('playerState', () => {
  const P = { hasVideo: true, phase: 'playing' }
  const lease = (state, o = {}) => leaseFor([{ hash: H, idx: 0, ...state, ...o }])
  it('loading, converting and holding for sound count as playing', () => {
    expect(playerState({ hasVideo: false, paused: true })).toEqual({ playing: true, ended: false })
    expect(playerState({ ...P, phase: 'start', paused: true }).playing).toBe(true)
    expect(playerState({ ...P, paused: true, fixing: true })).toEqual({ playing: true, ended: false })
    expect(playerState({ ...P, paused: true, ended: true, holding: true })).toEqual({ playing: true, ended: false })
    expect(playerState()).toEqual({ playing: true, ended: false })
  })
  it('a converted player that is done keeps no watch once the video is paused or over', () => {
    const paused = playerState({ ...P, paused: true, fixing: false, holding: false })
    expect(paused).toEqual({ playing: false, ended: false })
    expect(lease(paused, { hidden: true })).toEqual({ watch: [], idle: [[H, 0]] })
    expect(lease(paused, { pausedFor: PAUSE_GRACE_MS })).toEqual({ watch: [], idle: [[H, 0]] })
    expect(lease(playerState({ ...P, paused: true, ended: true })).idle).toEqual([[H, 0]])
    expect(lease(playerState(P)).watch).toEqual([[H, 0]])
  })
})

describe('createLeaseSender', () => {
  const w = { watch: [[H, 0]], idle: [] }
  const setup = (...answers) => {
    let now = 0
    const send = vi.fn(async () => { const a = answers.length ? answers.shift() : 'ok'; if (a === 'throw') throw new Error('x'); return a })
    return { send, s: createLeaseSender({ send, clock: () => now }), at: t => { now = t } }
  }
  it('sends a change once, then the heartbeat, then one release', async () => {
    const { s, send, at } = setup()
    await s.update(emptyLease())
    expect([send.mock.calls.length, s.holds()]).toEqual([0, false])
    await s.update(w); await s.update(w)
    expect([send.mock.calls.length, s.holds()]).toEqual([1, true])
    at(HEARTBEAT_MS); await s.update(w)
    expect(send).toHaveBeenCalledTimes(2)
    await s.update(emptyLease()); await s.update(emptyLease())
    expect([send.mock.calls.length, s.holds()]).toEqual([3, false])
  })
  it.each(['failed', 'throw'])('a release that %s is sent again until it is accepted', async bad => {
    const { s, send } = setup('ok', bad, bad, 'ok')
    await s.update(w)
    await s.update(emptyLease())
    expect(s.holds()).toBe(true)
    await s.update(emptyLease()); await s.update(emptyLease()); await s.update(emptyLease())
    expect(send).toHaveBeenCalledTimes(4)
    expect(s.holds()).toBe(false)
  })
  it('after a failure the bridge may hold either lease, so going back is sent too', async () => {
    const { s, send } = setup('ok', 'failed')
    await s.update(w); await s.update(emptyLease()); await s.update(w)
    expect(send.mock.calls.map(c => c[0])).toEqual([w, emptyLease(), w])
  })
  it('an older bridge is not asked over and over', async () => {
    const { s, send } = setup('unsupported')
    await s.update(w); await s.update(w)
    expect(send).toHaveBeenCalledTimes(1)
  })
  it('one request at a time; what changed meanwhile goes next', async () => {
    const wait = []
    const send = vi.fn(() => new Promise(resolve => wait.push(resolve)))
    const s = createLeaseSender({ send, clock: () => 0 })
    const done = s.update(w)
    s.update({ watch: [], idle: [[H, 0]] }); s.update(emptyLease())
    expect(send).toHaveBeenCalledTimes(1)
    wait.shift()('ok'); await new Promise(resolve => setTimeout(resolve, 0))
    expect(send.mock.calls[1][0]).toEqual(emptyLease())
    wait.shift()('ok'); await done
    expect(s.holds()).toBe(false)
  })
  it('leaving the page ends it; an answer still on its way changes nothing', async () => {
    const wait = []
    const send = vi.fn(() => new Promise(resolve => wait.push(resolve)))
    const s = createLeaseSender({ send })
    const first = s.update(w)
    s.released()
    expect(s.holds()).toBe(false)
    s.update(w) // the browser tells a page that leaves that it is hidden only after pagehide
    expect(send).toHaveBeenCalledTimes(1)
    expect(s.holds()).toBe(false)
    s.back(false) // from the back/forward cache
    const again = s.update(w)
    wait[0]('failed'); await first
    expect(send).toHaveBeenCalledTimes(2)
    wait[1]('ok'); await again
    expect(s.holds()).toBe(true)
  })
  it('a page that lives on after pagehide sends again once it is in sight, and not while it is hidden', async () => {
    const send = vi.fn(async () => 'ok')
    const s = createLeaseSender({ send })
    await s.update(w)
    s.released()
    s.back(true); await s.update(w)
    expect(send).toHaveBeenCalledTimes(1)
    s.back(false); await s.update(w)
    expect(send).toHaveBeenCalledTimes(2)
    expect(send.mock.calls[1][0]).toEqual(w)
  })
})
