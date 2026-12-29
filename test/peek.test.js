import { describe, it, expect, vi } from 'vitest'
import {
  LIMITS, PeekLimit, meter, pieceCost, metered, imageType, needsPeek, wantsPeek, planTorrent, learnedFrom,
  createPeekQueue, PRIORITY, holdReason, deferred, sharedResolve, takesCover, sidecarCover, sidecarFills } from '../js/peek.js'

const MiB = 1 << 20
const audio = (p, x, extra = {}) => ({ p, l: 9e6, m: { kind: 'audio' }, ...(x ? { x } : {}), ...extra })
const video = (p, l = 1e9, extra = {}) => ({ p, l, m: { kind: 'video' }, ...extra })
const other = p => ({ p, l: 1000, m: { kind: 'other' } })

describe('meter', () => {
  it('charges itself and every parent', () => {
    const visit = meter(100)
    const t = visit.child(50, 'torrent')
    t.charge(30)
    expect([t.spent, visit.spent, t.left(), visit.left()]).toEqual([30, 30, 20, 70])
  })
  it('refuses, taking nothing, when the torrent or the visit has too little left', () => {
    const visit = meter(100)
    const t = visit.child(50, 'torrent')
    expect(() => t.charge(51)).toThrow(PeekLimit)
    try { t.charge(51) } catch (e) { expect(e.scope).toBe('torrent') }
    expect(t.spent).toBe(0)
    visit.charge(80)
    try { t.charge(30) } catch (e) { expect(e.scope).toBe('visit'); expect(e.message).toMatch(/30 bytes wanted, 20 left/) }
    expect(t.spent).toBe(0)
    expect(t.left()).toBe(20)
  })
  it('records what moved anyway, past the limit (then refuses everything after)', () => {
    const m = meter(10)
    m.add(15)
    expect(m.spent).toBe(15)
    expect(() => m.charge(1)).toThrow(/0 left/)
  })
})

describe('pieceCost', () => {
  it('is the bytes asked for when pieces are unknown', () => {
    expect(pieceCost(0, 10, 19, 0)).toEqual({ cost: 10, pieces: [] })
    expect(pieceCost(0, 5, 4, 16)).toEqual({ cost: 0, pieces: [] })
  })
  it('counts every whole piece a read touches, from the file\'s offset in the torrent', () => {
    expect(pieceCost(0, 0, 9, 16)).toEqual({ cost: 16, pieces: [0] })
    expect(pieceCost(10, 0, 9, 16)).toEqual({ cost: 32, pieces: [0, 1] })
    expect(pieceCost(0, 0, 63, 16).pieces).toEqual([0, 1, 2, 3])
  })
  it('does not charge pieces already fetched', () => {
    expect(pieceCost(0, 0, 63, 16, new Set([1, 2]))).toEqual({ cost: 32, pieces: [0, 3] })
  })
})

describe('metered', () => {
  const raw = vi.fn(async (s, n) => new Uint8Array(n))
  it('charges whole pieces to the torrent before reading, once per piece', async () => {
    const t = { meter: meter(1000).child(100, 'torrent'), pieceLength: 32, seen: new Set() }
    const read = metered(raw, { length: 1000, offset: 0 }, t)
    await read(0, 10)
    await read(10, 10) // same piece: free
    expect(t.meter.spent).toBe(32)
    expect(read.asked()).toBe(20)
    expect((await read(990, 50)).length).toBe(10) // clamped at the end of the file
    expect((await read(2000, 5)).length).toBe(0)
  })
  it('refuses a read past the file cap before any byte moves', async () => {
    raw.mockClear()
    const t = { meter: meter(1e9) }
    const read = metered(raw, { length: 1e9 }, t, 100)
    await read(0, 60)
    await expect(read(60, 41)).rejects.toMatchObject({ name: 'PeekLimit', scope: 'file' })
    expect(raw).toHaveBeenCalledTimes(1)
  })
  it('refuses a read past the torrent cap (big pieces) before any byte moves', async () => {
    raw.mockClear()
    const t = { meter: meter(1e9).child(LIMITS.torrentBytes, 'torrent'), pieceLength: 16 * MiB, seen: new Set() }
    const read = metered(raw, { length: 1e9, offset: 0 }, t)
    await read(0, 10) // one 16 MiB piece
    await expect(read(500 * MiB, 10)).rejects.toMatchObject({ scope: 'torrent' })
    expect(raw).toHaveBeenCalledTimes(1)
    expect(t.seen.size).toBe(1)
  })
})

describe('imageType', () => {
  const pad = a => Uint8Array.from([...a, ...new Array(12).fill(0)])
  it('knows JPEG, PNG, GIF and WebP by their bytes', () => {
    expect(imageType(pad([0xff, 0xd8, 0xff]))).toBe('image/jpeg')
    expect(imageType(pad([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe('image/png')
    expect(imageType(pad([0x47, 0x49, 0x46, 0x38]))).toBe('image/gif')
    expect(imageType(Uint8Array.from([...'RIFF\0\0\0\0WEBPVP8 '].map(c => c.charCodeAt(0))))).toBe('image/webp')
  })
  it('refuses anything else, whatever the container called it (an SVG, HTML, too short)', () => {
    expect(imageType(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg">'))).toBeNull()
    expect(imageType(Uint8Array.from([0xff, 0xd8]))).toBeNull()
    expect(imageType(null)).toBeNull()
    expect(imageType(Uint8Array.from([...'RIFF\0\0\0\0WAVEfmt '].map(c => c.charCodeAt(0))))).toBeNull()
  })
})

describe('needsPeek / wantsPeek', () => {
  it('reads media it has a reader for, once', () => {
    expect(needsPeek(audio('a.m4b'))).toBe(true)
    expect(needsPeek(audio('a.m4b', { tg: 2 }))).toBe(false)
    expect(needsPeek(audio('a.wav'))).toBe(false)
    expect(needsPeek(video('a.avi'))).toBe(false)
    expect(needsPeek(video('a.mkv'))).toBe(true)
    expect(needsPeek(other('cover.jpg'))).toBe(false)
    expect(needsPeek({ p: 's.mkv', m: { kind: 'video', sample: true } })).toBe(false)
    expect(needsPeek(null)).toBe(false)
  })
  it('reads a file the old reader marked once more, when it taught nothing and gave no picture', () => {
    expect(needsPeek(audio('book.m4b', { tg: 1 }))).toBe(true) // the old reader could not read m4b
    expect(needsPeek(audio('ch.mp3', { tg: 1, dur: 300 }))).toBe(true) // a read cut short by slow peers
    expect(needsPeek(audio('ch.mp3', { tg: 1, album: 'X' }))).toBe(false)
    expect(needsPeek(audio('ch.mp3', { tg: 1 }, { th: 'h:1' }))).toBe(false)
    expect(needsPeek(audio('ch.mp3', { tg: 1, title: '' }))).toBe(true)
  })
  it('an entry wants a peek when it has no file list yet or a file needs one', () => {
    expect(wantsPeek({ h: 'a' })).toBe(true)
    expect(wantsPeek({ files: [other('x.nfo'), audio('a.mp3', { tg: 2 })] })).toBe(false)
    expect(wantsPeek({ files: [undefined, audio('a.flac')] })).toBe(true) // a partial entry: media only
    expect(wantsPeek(null)).toBe(false)
  })
})

describe('planTorrent', () => {
  it('reads the first file of every folder before the rest, the biggest video first', () => {
    const e = {
      files: [
        audio('Book/CD2/01.mp3'), audio('Book/CD1/02.mp3'), audio('Book/CD1/01.mp3'), video('Film/extra.mp4', 5e7),
        video('Film/main.mkv', 4e9), other('Book/notes.txt'), audio('Book/CD2/02.mp3', { tg: 2 })
      ]
    }
    expect(planTorrent(e, { limit: 10 }).files).toEqual([4, 2, 0, 3, 1])
  })
  it('stops at the limit, and reads nothing at a limit of 0', () => {
    const e = { files: Array.from({ length: 20 }, (_, i) => audio(`A/${String(i).padStart(2, '0')}.mp3`)) }
    expect(planTorrent(e).files).toEqual([0, 1, 2, 3, 4, 5, 6, 7])
    expect(planTorrent(e, { limit: LIMITS.filesBridge }).files.length).toBe(3)
    expect(planTorrent(e, { limit: 0 }).files).toEqual([])
    expect(planTorrent({}).files).toEqual([])
  })
  it('reads a sidecar only for media without a picture, or a torrent without one', () => {
    const files = [{ p: 'B/Dune.jpg', l: 900, m: { kind: 'image' } }, audio('B/01.mp3'), audio('B/02.mp3')]
    expect(planTorrent({ files }).art).toEqual([{ i: 0, dir: 'B', scope: 'entry' }])
    const done = files.map((f, i) => i ? { ...f, th: 'h:' + i } : f)
    expect(planTorrent({ files: done, th: 'h' }).art).toEqual([])
    expect(planTorrent({ files: done }).art.length).toBe(1) // the torrent itself has none yet
    // a file whose picture is only a frame (or of unknown origin) still takes the folder's cover
    expect(planTorrent({ files: done, th: 'h' }, { cover: i => i !== 2 }).art).toEqual([{ i: 0, dir: 'B', scope: 'entry' }])
    expect(planTorrent({ files: done, th: 'h' }, { cover: () => true }).art).toEqual([])
  })
  it('a sample or an extra beside a film does not make it two; a picture named after one film fills no other', () => {
    const video = (p, m = {}) => ({ p, l: 2e9, m: { kind: 'video', ...m } })
    const pic = (p, l = 9) => ({ p, l, m: { kind: 'image' } })
    const one = [pic('F/poster.jpg'), video('F/First Light.mkv', { type: 'movie' }), video('F/sample.mkv', { type: 'movie', sample: true }), video('F/trailer.mkv', { type: 'extra' })]
    expect(sidecarCover(one, { i: 0, dir: 'F' }, 1)).toBe(true)
    expect(sidecarCover(one, { i: 0, dir: 'F' }, 2)).toBe(false)
    expect(sidecarCover([pic('E/poster.jpg'), video('E/sample.mkv', { sample: true })], { i: 0, dir: 'E' }, 1)).toBe(false)
    // from the file names, through artworkFor: "First Light.jpg" is First Light's cover and nobody else's picture
    const box = [video('Box/First Light.mkv', { type: 'movie' }), video('Box/Second Light.mkv', { type: 'movie' }), pic('Box/First Light.jpg', 900)]
    const art = planTorrent({ files: box }).art
    expect(art).toEqual([{ i: 2, dir: 'Box', scope: 'entry' }])
    expect(sidecarCover(box, art[0], 0)).toBe(true)
    expect(sidecarFills(box, art[0], 0)).toBe(true)
    expect(sidecarFills(box, art[0], 1)).toBe(false)
    expect(sidecarFills(box, { i: 9, dir: 'Box' }, 1)).toBe(true)
    // the second film has a picture of its own and is no reason to read it; the first has none
    expect(planTorrent({ files: [box[0], { ...box[1], th: 'h' }, box[2]], th: 'h' }).art).toHaveLength(1)
    expect(planTorrent({ files: [{ ...box[0], th: 'h' }, box[1], box[2]], th: 'h' }, { cover: () => true }).art).toEqual([])
  })
  it('a picture beside several films is no film\'s cover; beside one, or one show, or named after it, it is', () => {
    const video = (p, m = {}) => ({ p, l: 2e9, m: { kind: 'video', ...m } })
    const pic = p => ({ p, l: 9, m: { kind: 'image' } })
    const box = [pic('Box/poster.jpg'), video('Box/First Light.mkv', { type: 'movie' }), video('Box/Second Light.mkv', { type: 'movie' }), pic('Box/First Light.jpg')]
    expect(sidecarCover(box, { i: 0, dir: 'Box' }, 1)).toBe(false)
    expect(sidecarCover(box, { i: 3, dir: 'Box' }, 1)).toBe(true) // named after it
    expect(sidecarCover(box, { i: 3, dir: 'Box' }, 2)).toBe(false)
    const one = [pic('F/poster.jpg'), video('F/First Light.mkv'), video('G/other.mkv')]
    expect(sidecarCover(one, { i: 0, dir: 'F' }, 1)).toBe(true)
    const season = [pic('S/poster.jpg'), video('S/e1.mkv', { type: 'episode', show: 'Harbor' }), video('S/e2.mkv', { type: 'episode', show: 'Harbor' })]
    expect(sidecarCover(season, { i: 0, dir: 'S' }, 1)).toBe(true)
    const mixed = [pic('S/poster.jpg'), video('S/e1.mkv', { type: 'episode', show: 'Harbor' }), video('S/e2.mkv', { type: 'episode', show: 'Other' })]
    expect(sidecarCover(mixed, { i: 0, dir: 'S' }, 1)).toBe(false)
    expect(sidecarCover([pic('A/cover.jpg'), audio('A/01.mp3'), audio('A/02.mp3')], { i: 0, dir: 'A' }, 2)).toBe(true)
    expect(sidecarCover(box, { i: 9, dir: 'Box' }, 1)).toBe(false)
    expect(sidecarCover(null, null, 0)).toBe(false)
    // a box set's picture is not read again for films with a frame: it would be no cover of theirs
    const framed = box.map((f, i) => i === 1 || i === 2 ? { ...f, th: 'h' } : f).slice(0, 3)
    expect(planTorrent({ files: framed, th: 'h' }, { cover: () => false }).art).toEqual([])
    expect(planTorrent({ files: framed.slice(0, 2), th: 'h' }, { cover: () => false }).art.length).toBe(1)
  })
  it('a cover takes the place of no picture or of a frame, never of another cover', () => {
    expect(takesCover(false, false)).toBe(true)
    expect(takesCover(true, false)).toBe(true)
    expect(takesCover(true, true)).toBe(false)
  })
  it('reads no sidecars from a partial entry (its pictures are not listed) and at most four', () => {
    const files = [undefined, audio('B/01.mp3')]
    expect(planTorrent({ files }).art).toEqual([])
    const many = Array.from({ length: 6 }, (_, i) => [{ p: `D${i}/cover.jpg`, l: 9, m: { kind: 'image' } }, audio(`D${i}/1.mp3`)]).flat()
    expect(planTorrent({ files: many }).art.length).toBe(LIMITS.sidecars)
  })
})

describe('learnedFrom', () => {
  it('audio learns its tags and length; always tg 2', () => {
    expect(learnedFrom({ title: ' Ch 1 ', album: 'Book', artist: 'A', albumArtist: 'A', genre: 'Audiobook', track: 3, disc: 1, year: 2004, comp: true, dur: 3600.4, picture: {} }, { kind: 'audio' }))
      .toEqual({ tg: 2, title: 'Ch 1', album: 'Book', artist: 'A', albumArtist: 'A', genre: 'Audiobook', track: 3, disc: 1, year: 2004, comp: true, dur: 3600 })
    expect(learnedFrom(null)).toEqual({ tg: 2 })
  })
  it('refuses values a stranger\'s file could lie with', () => {
    const r = learnedFrom({ title: 'x'.repeat(1000), artist: '  ', album: 7, track: -1, disc: 1.5, year: 99999, comp: 'yes', dur: Infinity }, { kind: 'audio' })
    expect(r).toEqual({ tg: 2, title: 'x'.repeat(300) })
    expect(learnedFrom({ dur: -5 }, { kind: 'audio' })).toEqual({ tg: 2 })
  })
  it('video learns its length and picture size, never a name', () => {
    expect(learnedFrom({ title: 'Some.Release.1080p-GRP', w: 1920, h: 1080, dur: 5400 }, { kind: 'video' })).toEqual({ tg: 2, dur: 5400, w: 1920, h: 1080, resolution: '1080p' })
    expect(learnedFrom({ w: 1920, h: 1080 }, { kind: 'video', resolution: '2160p' })).toEqual({ tg: 2, w: 1920, h: 1080 })
    expect(learnedFrom({ w: 0, h: 99999 }, { kind: 'video' })).toEqual({ tg: 2 })
  })
})

describe('createPeekQueue', () => {
  const flush = () => new Promise(resolve => setTimeout(resolve, 0))
  function setup (o = {}) {
    const done = []; const gates = new Map()
    const run = vi.fn(h => new Promise(resolve => gates.set(h, () => { done.push(h); resolve() })))
    const q = createPeekQueue({ run, ...o })
    return { q, run, done, finish: async h => { gates.get(h)(); await flush() } }
  }
  it('runs one at a time, newest first', async () => {
    const { q, run, finish } = setup()
    q.add('a', 1); q.add('b', 3); q.add('c', 2)
    await flush()
    expect(run.mock.calls.map(c => c[0])).toEqual(['a'])
    await finish('a')
    expect(run.mock.calls.map(c => c[0])).toEqual(['a', 'b'])
    await finish('b')
    expect(run.mock.calls.map(c => c[0])).toEqual(['a', 'b', 'c'])
  })
  it('on screen goes first', async () => {
    const { q, run, finish } = setup()
    q.add('busy', 9); q.add('old', 1); q.add('new', 5)
    expect(q.prefer('old')).toBe(true)
    expect(q.prefer('old')).toBe(false) // already preferred
    expect(q.prefer('nope')).toBe(false)
    await flush()
    await finish('busy')
    expect(run.mock.calls[1][0]).toBe('old')
    q.add('x', 0, PRIORITY.visible)
    await finish('old')
    expect(run.mock.calls[2][0]).toBe('x')
  })
  it('never tries one torrent twice in a visit, even when it failed', async () => {
    const run = vi.fn(async () => { throw new Error('no peers') })
    const q = createPeekQueue({ run })
    q.add('a')
    await flush()
    expect(q.add('a')).toBe(false)
    expect(q.tried('a')).toBe(true)
    await flush()
    expect(run).toHaveBeenCalledTimes(1)
  })
  it('keeps the better priority and the newer time when added again', async () => {
    const { q } = setup({ concurrency: 0 })
    q.add('a', 5, PRIORITY.visible); q.add('a', 9)
    expect(q.has('a')).toBe(true)
    expect(q.size).toBe(1)
    q.clear()
    expect(q.size).toBe(0)
  })
  it('stops after the per-visit number of torrents', async () => {
    const run = vi.fn(async () => {})
    const q = createPeekQueue({ run, concurrency: 3, max: 2 })
    for (const h of ['a', 'b', 'c', 'd']) q.add(h)
    await flush()
    expect(run).toHaveBeenCalledTimes(2)
    expect(q.started).toBe(2)
    expect(q.size).toBe(2)
  })
  it('runs `concurrency` at once, which can change', async () => {
    const { q, run } = setup({ concurrency: 2 })
    q.add('a'); q.add('b'); q.add('c'); q.add('d')
    await flush()
    expect(run).toHaveBeenCalledTimes(2)
    expect(q.running).toBe(2)
    q.setConcurrency(3)
    await flush()
    expect(run).toHaveBeenCalledTimes(3)
  })
  it('holds back while blocked, and goes on by itself once it is not', async () => {
    let blocked = true
    const timers = []
    const { q, run } = setup({ blocked: () => blocked, timer: (fn, ms) => { timers.push([fn, ms]); return timers.length } })
    q.add('a'); q.add('b')
    await flush()
    expect(run).not.toHaveBeenCalled()
    expect(timers.length).toBe(1) // one retry scheduled, not one per add
    blocked = false
    timers[0][0]()
    await flush()
    expect(run).toHaveBeenCalledTimes(1)
  })
  it('does nothing while the user has turned it off', async () => {
    let on = false
    const { q, run } = setup({ enabled: () => on })
    q.add('a')
    await flush()
    expect(run).not.toHaveBeenCalled()
    on = true
    q.pump()
    await flush()
    expect(run).toHaveBeenCalledTimes(1)
  })
  it('a deferred run goes back in the queue with its priority, not counted against max', async () => {
    const timers = []
    let defer = true
    const run = vi.fn(async h => { if (defer && h === 'a') throw deferred() })
    const q = createPeekQueue({ run, max: 2, timer: (fn, ms) => { timers.push([fn, ms]); return timers.length } })
    q.add('a', 1, PRIORITY.visible); q.add('b', 9)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(run.mock.calls.map(c => c[0])).toEqual(['a'])
    expect(q.tried('a')).toBe(false)
    expect(q.started).toBe(0)
    expect(q.has('a')).toBe(true)
    expect(timers).toHaveLength(1)
    expect(timers[0][1]).toBe(2000)
    defer = false
    timers[0][0]()
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(run.mock.calls.map(c => c[0])).toEqual(['a', 'a', 'b'])
    expect(q.started).toBe(2)
  })
  it('a deferred run does not duplicate an entry queued again meanwhile', async () => {
    let q
    const run = vi.fn(async h => { q.add(h, 7); throw deferred() })
    q = createPeekQueue({ run, timer: () => 1 })
    q.add('a', 1)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(q.size).toBe(1)
    expect(run).toHaveBeenCalledTimes(1)
  })
})

describe('the wait after a deferred run', () => {
  it('nothing starts before the timer, whoever asks', async () => {
    const timers = []
    let defer = true
    const run = vi.fn(async () => { if (defer) throw deferred() })
    const q = createPeekQueue({ run, timer: fn => { timers.push(fn); return timers.length } })
    q.add('a', 1)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(run).toHaveBeenCalledTimes(1)
    q.add('b', 2); q.setConcurrency(3); q.pump()
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(run).toHaveBeenCalledTimes(1)
    expect(timers).toHaveLength(1)
    defer = false
    timers[0]()
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(run.mock.calls.map(c => c[0]).sort()).toEqual(['a', 'a', 'b'])
  })
})

describe('sharedResolve', () => {
  const busy = Object.assign(new Error('a stream is playing'), { status: 503 })
  const flush = () => new Promise(resolve => setTimeout(resolve, 0))
  function setup (bg, ...answers) {
    const post = vi.fn(async () => { const a = answers.shift(); if (a instanceof Error) throw a; return a })
    const o = { post, fill: vi.fn(), defer: vi.fn(), fail: vi.fn() }
    return { ...o, job: sharedResolve({ bg, ...o }), asked: () => post.mock.calls.map(c => c[0]) }
  }
  it('fills from the answer', async () => {
    const x = setup(true, { name: 'n' })
    await flush()
    expect(x.fill).toHaveBeenCalledWith({ name: 'n' })
    expect(x.asked()).toEqual([true])
  })
  it('a background one the bridge defers closes quietly', async () => {
    const x = setup(true, busy)
    await flush()
    expect([x.defer.mock.calls.length, x.fail.mock.calls.length, x.asked()]).toEqual([1, 0, [true]])
  })
  it('one the user opened meanwhile is asked again as theirs', async () => {
    const x = setup(true, busy, { name: 'n' })
    x.job.promote()
    await flush()
    expect(x.asked()).toEqual([true, false])
    expect(x.fill).toHaveBeenCalledWith({ name: 'n' })
    expect(x.defer).not.toHaveBeenCalled()
  })
  it('a promote after the bridge deferred it says it came too late', async () => {
    const x = setup(true, busy)
    await flush()
    expect(x.defer).toHaveBeenCalledTimes(1)
    expect(x.job.promote()).toBe(false)
    expect(x.asked()).toEqual([true]) // nothing asked again: the closed torrent is not the user's
    const y = setup(true, { name: 'n' })
    expect(y.job.promote()).toBe(true)
  })
  it('any other failure, and a refusal of the user’s own, is reported', async () => {
    const x = setup(true, new Error('no peers'))
    const y = setup(false, busy)
    const z = setup(true, busy, busy)
    z.job.promote()
    await flush()
    for (const s of [x, y, z]) { expect(s.fail).toHaveBeenCalledTimes(1); expect(s.defer).not.toHaveBeenCalled() }
    expect(z.asked()).toEqual([true, false])
  })
  it('says nothing about a torrent the page let go of', async () => {
    const fail = vi.fn(); const defer = vi.fn()
    sharedResolve({ bg: true, post: async () => { throw busy }, fill () {}, fail, defer, gone: () => true })
    await flush()
    expect(fail).not.toHaveBeenCalled()
    expect(defer).not.toHaveBeenCalled()
  })
})

describe('holdReason', () => {
  it.each([
    [{}, null],
    [undefined, null],
    [{ video: true, bridge: 'stopped' }, 'theater'],
    [{ bridge: 'stopped', local: true }, 'stopped'],
    [{ local: true }, 'stream'],
    [{ bridge: 'stream' }, 'stream']
  ])('%o -> %s', (o, r) => expect(holdReason(o)).toBe(r))
})

describe('chapter marks', () => {
  const f = (p, tg, type = 'chapter') => ({ p, x: { tg, title: 'T' }, m: { kind: 'audio', type } })
  it('a book in an m4b read before marks were is read once more', () => {
    expect(needsPeek(f('a.m4b', 2))).toBe(true)
    expect(needsPeek(f('a.m4b', 3))).toBe(false)
    expect(needsPeek(f('a.m4a', 2, 'track'))).toBe(false)
    expect(needsPeek(f('a.mp3', 2))).toBe(false)
  })
  it('are learned, checked', () => {
    expect(learnedFrom({ chapters: [[0, 'One'], [60, 'Two'], [5, 'x']] }, { kind: 'audio' }, 'a.m4b')).toEqual({ tg: 3, ch: [[0, 'One'], [60, 'Two']] })
    expect(learnedFrom({ chapters: 'x' }, { kind: 'audio' }, 'a.m4b')).toEqual({ tg: 3 })
    expect(learnedFrom(null, {}, 'a.mp3')).toEqual({ tg: 2 })
  })
})

describe('an item from a network', () => {
  it('M2: only its whole files are read, pictures beside them included', () => {
    const f = (p, kind) => ({ p, l: 10, m: { kind } })
    const e = { files: [f('A/1.mp3', 'audio'), f('A/2.mp3', 'audio'), f('A/3.mp3', 'audio'), f('A/cover.jpg', 'image')] }
    expect(planTorrent(e)).toMatchObject({ files: [0, 1, 2], art: [{ i: 3 }] })
    expect(planTorrent(e, { may: i => i === 1 })).toEqual({ files: [1], art: [] }); expect(planTorrent(e, { may: i => i > 1 })).toMatchObject({ files: [2], art: [{ i: 3 }] })
  })
})
