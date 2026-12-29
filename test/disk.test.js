import { describe, it, expect } from 'vitest'
import { fileState, bridgeError } from '../js/cache.js'
import { build } from '../js/catalog.js'
import { entry } from './fixtures.js'
import {
  ALL, STALLED_AFTER, targetsOf, torrentRefs, wholeRef, drawnOr, want, nextPut, settle, createAskQueue, DETAILS_AT_ONCE, afterTimeout, failWords, modePlan, createGrowth, setState, fits, roomOf, focusAfter, choices, lineWords, rowWord,
  pressWords, finishWords, fetchingWord, cornerWords, headWords, stopPlan, askedMode,
  HOLD, longPress, SHEET_MAX, isSheet, menuPlace, openLines, covers
} from '../js/disk.js'

const GB = 1024 ** 3; const MB = 1024 ** 2
const A = 'a'.repeat(40); const B = 'b'.repeat(40); const D = 'd'.repeat(40)
const file = (mode, have, length = GB, more = {}) => ({ mode, have, length, ...more })
const none = (l = GB) => file('stream', 0, l)
const kept = (l = GB) => file('keep', l, l, { localPath: 'X:/kept/x.mkv' })
const cached = (l = GB) => file('stream', l, l)
const live = (o = {}) => ({ state: 'live', peers: 14, down: 3 * MB, files: [], ...o })

/** A set over a table { hash: [file, …] }, as the page builds it. */
function setOf (torrents, refs, more = {}) {
  return setState(refs, {
    fileOf: (h, i) => { const f = torrents[h]?.[i]; return f ? fileState(f) : null },
    liveOf: h => torrents[h] ? live() : null,
    ...more
  })
}
const refsOf = (h, n, l = GB) => Array.from({ length: n }, (_, i) => ({ h, i, l, u: i }))
const one = (f, more) => setOf({ [A]: [f] }, [{ h: A, i: 0, l: f?.length || 0, u: 0 }], more)
const dlOf = (files, o = {}) => ({ items: [{ infoHash: A, state: 'live', files }], starved: false, ...o })
const row = (index, status = 'fetching', o = {}) => ({ index, status, why: 'keep', down: 0, eta: null, ...o })

describe('stopPlan: a stop never takes a file another version needs', () => {
  // cd1 in two formats, cd2 in one: both versions play cd2.mkv
  const e = entry([['Glass Hours cd1.avi', GB], ['Glass Hours cd1.mp4', GB], ['Glass Hours cd2.mkv', GB], ['Glass Hours.srt', 9]])
  const cat = build([e])
  const vs = cat.movies[0].versions
  const versionsOf = r => cat.byRef.get(r.h + ':' + r.i)?.item?.versions
  const [mp4, avi] = [[1, 2], [0, 2]]
  const refs = is => is.map(i => ({ h: e.h, i, l: GB, u: 0 }))
  const going = (l = GB) => file('keep', 5, l)
  const modeOf = (files, pending) => r => askedMode(pending, files[r.i] ? fileState(files[r.i]) : null, r.h, r.i)
  const wholeOf = files => r => !!files[r.i] && fileState(files[r.i]).ready
  // what the page sends for a stop, done to a bridge's files as its mode route does it (idx null: every file)
  function stop (files, is, pending = new Map()) {
    const plan = stopPlan(refs(is), { versionsOf, modeOf: modeOf(files, pending), wholeOf: wholeOf(files) })
    const puts = []
    if (plan.stop.length) want(pending, e.h, 'stream', plan.stop.map(r => r.i))
    for (let put; (put = nextPut(pending, e.h, files.map(f => fileState(f))));) {
      puts.push(put.idx)
      files.forEach((f, i) => { if (put.idx == null || put.idx === i) f.mode = put.mode })
      settle(pending, e.h, put)
    }
    return { stay: plan.stay.map(r => r.i), puts, modes: files.map(f => f.mode) }
  }
  it('the two versions share the second part', () => {
    expect(vs.map(v => v.parts.map(p => p.i))).toEqual([mp4, avi])
  })
  it('both being kept: stopping one leaves the shared part to the other, whichever is stopped', () => {
    expect(stop([going(), going(), going(), none(9)], avi)).toEqual({ stay: [2], puts: [0], modes: ['stream', 'keep', 'keep', 'stream'] })
    expect(stop([going(), going(), going(), none(9)], mp4)).toEqual({ stay: [2], puts: [1], modes: ['keep', 'stream', 'keep', 'stream'] })
  })
  it('then the other: now nobody needs it, and it is stopped too', () => {
    const files = [going(), going(), going(), none(9)]
    stop(files, avi)
    expect(stop(files, mp4)).toEqual({ stay: [], puts: [1, 2], modes: ['stream', 'stream', 'stream', 'stream'] })
  })
  it('one version alone is stopped whole', () => {
    expect(stop([going(), none(), going(), none(9)], avi)).toEqual({ stay: [], puts: [0, 2], modes: ['stream', 'stream', 'stream', 'stream'] })
  })
  // the page sends "stream" for what is being fetched only (modePlan)
  const fetched = (files, is) => modePlan(refs(is), 'stream', () => files.map(f => fileState(f))).puts.map(p => p.idx)
  it('a whole part is not said to go on, and a stop sends nothing for it', () => {
    const files = [going(), kept(), kept(), none(9)]
    expect(stopPlan(refs(avi), { versionsOf, modeOf: modeOf(files, new Map()), wholeOf: wholeOf(files) })).toEqual({ stop: refs(avi), stay: [] })
    expect(fetched(files, avi)).toEqual([0])
  })
  it('a version stopped before, whose first part had finished, does not hold the shared part for ever', () => {
    // AVI kept, cd1.avi finished, AVI stopped; then MP4 kept and stopped
    const files = [kept(), going(), going(), none(9)]
    expect(stop(files, mp4)).toMatchObject({ stay: [2], puts: [1] })
    expect(stop(files, mp4)).toMatchObject({ stay: [], puts: [2] })
    expect(files[2].mode).toBe('stream')
    expect(files[0].mode).toBe('keep')
  })
  it('only the shared part is left: a stop on either version stops it at the first press', () => {
    for (const is of [avi, mp4]) {
      const files = [kept(), kept(), going(), none(9)]
      const plan = stopPlan(refs(is), { versionsOf, modeOf: modeOf(files, new Map()), wholeOf: wholeOf(files) })
      expect(plan).toEqual({ stop: refs(is), stay: [] })
      expect(fetched(files, is)).toEqual([2])
    }
  })
  it('whatever is kept, whole or stopped: a stop on a set being fetched always stops something, and a second one the rest', () => {
    const kinds = [none, kept, cached, going]
    for (const a of kinds) for (const b of kinds) for (const c of kinds) for (const is of [avi, mp4]) {
      const files = [a(), b(), c(), none(9)]
      const left = () => is.filter(i => files[i].mode !== 'stream' && !fileState(files[i]).ready)
      const press = () => {
        const { stop, stay } = stopPlan(refs(is), { versionsOf, modeOf: modeOf(files, new Map()), wholeOf: wholeOf(files) })
        const before = left().length
        for (const i of fetched(files, stop.map(r => r.i))) files[i].mode = 'stream'
        expect(left()).toEqual(stay.map(r => r.i))
        if (before) expect(left().length).toBeLessThan(before)
      }
      press(); press()
      expect(left()).toEqual([])
    }
  })
  it('an ask the bridge has not answered yet counts, and one taken back does not', () => {
    const asked = new Map(); want(asked, e.h, 'keep', [1])
    const plan = (files, pending) => stopPlan(refs(avi), { versionsOf, modeOf: modeOf(files, pending), wholeOf: wholeOf(files) }).stay.map(r => r.i)
    expect(plan([going(), none(), going()], asked)).toEqual([2])
    const back = new Map(); want(back, e.h, 'stream', [1])
    expect(plan([going(), going(), going()], back)).toEqual([])
    expect(plan([], new Map())).toEqual([])
  })
  it('both versions stopped at once, or a file the catalog does not know: nothing is held back', () => {
    expect(stop([going(), going(), going(), none(9)], [0, 1, 2]).stay).toEqual([])
    expect(stopPlan([{ h: D, i: 0 }], { versionsOf, modeOf: () => 'keep', wholeOf: () => false })).toEqual({ stop: [{ h: D, i: 0 }], stay: [] })
  })
  it('says what goes on', () => {
    expect(pressWords('stream', 'AVI', 0, { stay: 1 })).toBe('Stopped fetching AVI, but not 1 file that another version needs.')
    expect(pressWords('stream', 'AVI', 0, { stay: 2 })).toBe('Stopped fetching AVI, but not 2 files that another version needs.')
  })
})

describe('targetsOf', () => {
  const length = (h, i) => (i + 1) * MB
  const v = (...parts) => ({ parts })
  const r = (h, i) => ({ h, i })
  it('takes every part of the film play would play, never another version', () => {
    const film = { versions: [v(r(A, 0), r(A, 2)), v(r(B, 0))] }
    expect(targetsOf(film, 'movie', { length })).toEqual([{ h: A, i: 0, l: MB, u: 0 }, { h: A, i: 2, l: 3 * MB, u: 0 }])
  })
  const show = {
    seasons: [
      { n: 1, episodes: [{ versions: [v(r(A, 0)), v(r(B, 9))] }, { versions: [v(r(A, 1))] }] },
      { n: 2, episodes: [{ versions: [v(r(B, 0))] }, { versions: [v(r(B, 0))] }, { versions: [v(r(D, 3), r(D, 4))] }] }
    ]
  }
  it('takes a season, or the whole show, across torrents', () => {
    expect(targetsOf(show, 'show', { season: 1 }).map(x => [x.h, x.i, x.u])).toEqual([[A, 0, 0], [A, 1, 1]])
    expect(targetsOf(show, 'show').map(x => x.h)).toEqual([A, A, B, D, D])
  })
  it('lists a file two episodes share once, and counts a two-part episode as one', () => {
    expect(targetsOf(show, 'show', { season: 2 }).map(x => [x.h, x.i, x.u])).toEqual([[B, 0, 0], [D, 3, 2], [D, 4, 2]])
  })
  it('takes the tracks of the album version shown, the files of the recording shown', () => {
    expect(targetsOf({ tracks: [{ ref: r(A, 1) }, { ref: r(A, 0) }] }, 'album').map(x => [x.i, x.u, x.l])).toEqual([[1, 0, 0], [0, 1, 0]])
    expect(targetsOf({ versions: [v(r(B, 0), r(B, 1))] }, 'book').map(x => x.i)).toEqual([0, 1])
    expect(targetsOf({ versions: [] }, 'book')).toEqual([])
  })
  it('takes every file of a torrent, or null without a file list', () => {
    expect(targetsOf({ h: A, files: [{ l: 5 }, { l: 0 }, { l: 7 }] }, 'torrent')).toEqual([{ h: A, i: 0, l: 5, u: 0 }, { h: A, i: 1, l: 0, u: 1 }, { h: A, i: 2, l: 7, u: 2 }])
    expect(targetsOf({ h: A }, 'torrent')).toBe(null)
    expect(targetsOf(null, 'torrent')).toBe(null)
  })
})

// The library holds only the media files of a torrent whose list is still being read: an array with gaps (issue 255).
describe('a file list that is still being read', () => {
  const files = new Array(4)
  files[0] = { l: 5 * MB }
  files[2] = { l: 7 * MB }
  const half = { h: A, size: 14 * MB, partial: true, files }
  const bridge = [5, 1, 7, 1].map(n => ({ length: n * MB }))
  const state = ready => (h, i) => ({ state: ready.includes(i) ? 'kept' : 'none', mode: 'stream', have: ready.includes(i) ? bridge[i].length : 0, length: bridge[i].length, ready: ready.includes(i), localPath: 'x' })

  it('has no gaps among the files of a press, and each file keeps its own index', () => {
    const refs = targetsOf(half, 'torrent')
    expect([...refs]).toEqual([{ h: A, i: 0, l: 5 * MB, u: 0 }, { h: A, i: 2, l: 7 * MB, u: 2 }])
    expect(setState(refs, { fileOf: () => null }).state).toBe('unknown')
  })
  it('takes the whole list from the bridge, so what is missing is not read as kept', () => {
    const refs = torrentRefs(half, bridge)
    expect(refs.map(r => [r.i, r.l])).toEqual([[0, 5 * MB], [1, MB], [2, 7 * MB], [3, MB]])
    expect(setState(refs, { fileOf: state([0, 2]) }).state).toBe('mixed')
    expect(setState(refs, { fileOf: state([0, 1, 2, 3]) }).state).toBe('kept')
  })
  it('is the whole torrent, with no list, while the bridge does not know it either', () => {
    expect(torrentRefs(half, null)).toBe(null)
    expect(torrentRefs(half, [])).toBe(null)
    expect(torrentRefs({ h: A }, undefined)).toBe(null)
    expect(torrentRefs(undefined, null)).toBe(null)
  })
  it('does not take the short list of another Mote for all of it', () => {
    const cut = { h: A, cut: true, files: [{ l: 5 }] }
    expect(torrentRefs(cut, null)).toBe(null)
    expect(torrentRefs(cut, bridge)).toHaveLength(4)
  })
  it('takes a whole list from the library', () => {
    expect(torrentRefs({ h: A, files: [{ l: 5 }, { l: 6 }] }, null)).toEqual([{ h: A, i: 0, l: 5, u: 0 }, { h: A, i: 1, l: 6, u: 1 }])
  })
  it('shows what was asked of it, all of it or one file, before the bridge has answered', () => {
    const pending = new Map()
    const st = () => setState(wholeRef(A, 14 * MB, pending), { fileOf: () => null, pending })
    expect(wholeRef(A, 14 * MB, pending)).toEqual([{ h: A, i: 0, l: 14 * MB, u: 0 }])
    expect(st().state).toBe('unknown')
    want(pending, A, 'warm', [2])
    expect(st()).toMatchObject({ state: 'fetching', mode: 'warm', size: 14 * MB })
    pending.clear()
    want(pending, A, 'keep', null)
    expect(st()).toMatchObject({ state: 'fetching', mode: 'keep' })
  })
  it('shows the ask for all of it, not the exception made for one file', () => {
    const shown = (...asks) => {
      const pending = new Map()
      asks.forEach(([mode, idxs], n) => { want(pending, A, mode, idxs); if (!n) pending.get(A).resolving = true })
      return setState(wholeRef(A, 14 * MB, pending), { fileOf: () => null, pending })
    }
    const kept = { state: 'fetching', mode: 'keep', status: 'resolving', size: 14 * MB }
    expect(shown(['keep', null], ['stream', [0]])).toMatchObject(kept)
    expect(shown(['keep', null], ['warm', [0]])).toMatchObject(kept)
    expect(shown(['keep', null], ['warm', [2]])).toMatchObject(kept)
    // the later ask for all takes the place of the one file's
    expect(shown(['warm', [2]], ['keep', null])).toMatchObject({ state: 'fetching', mode: 'keep' })
    // all of it taken back takes the exception with it
    expect(shown(['keep', null], ['warm', [2]], ['stream', null]).state).toBe('unknown')
  })
})

describe('drawnOr', () => {
  it('draws, or takes away what cannot be drawn and says why once', () => {
    const e = {}; const said = []; let cleared = 0; let bad = true
    const go = () => drawnOr(e, () => { if (bad) throw new Error('no') }, () => cleared++, err => said.push(err.message))
    expect([go(), go()]).toEqual([false, false])
    expect([said, cleared]).toEqual([['no'], 2])
    bad = false
    expect(go()).toBe(true)
    bad = true
    go()
    expect(said).toEqual(['no', 'no'])
  })
})

describe('modePlan', () => {
  const st = (...files) => files.map(f => fileState(f))
  const plan = (t, refs, mode) => modePlan(refs, mode, h => t[h] || null)
  it('asks for the whole torrent only when every file is wanted and none is kept or being kept', () => {
    expect(plan({ [A]: st(none(), none()) }, refsOf(A, 2), 'keep').puts).toEqual([{ hash: A, idx: null }])
    expect(plan({ [A]: st(none(), none(), none()) }, refsOf(A, 2), 'keep').puts).toEqual([{ hash: A, idx: 0 }, { hash: A, idx: 1 }])
    expect(plan({ [A]: st(none(), kept()) }, refsOf(A, 2), 'warm').puts).toEqual([{ hash: A, idx: 0 }])
    expect(plan({ [A]: st(none(), file('keep', 1)) }, refsOf(A, 2), 'warm').puts).toEqual([{ hash: A, idx: 0 }])
  })
  it('skips what is there already', () => {
    expect(plan({ [A]: st(cached(), file('warm', 1), kept()) }, refsOf(A, 3), 'warm').puts).toEqual([])
    expect(plan({ [A]: st(cached(), kept(), file('keep', 5), file('warm', 5)) }, refsOf(A, 4), 'keep').puts).toEqual([{ hash: A, idx: 0 }, { hash: A, idx: 3 }])
  })
  it('stops only what is being fetched: a kept file is never moved', () => {
    expect(plan({ [A]: st(kept(), file('keep', 5), none()) }, refsOf(A, 3), 'stream').puts).toEqual([{ hash: A, idx: 1 }])
    expect(plan({ [A]: st(file('keep', 5), none()) }, refsOf(A, 2), 'stream').puts).toEqual([{ hash: A, idx: null }])
    expect(plan({ [A]: st(kept(), cached()) }, refsOf(A, 2), 'stream').puts).toEqual([])
  })
  it('names the torrents whose file details are missing', () => {
    expect(plan({ [A]: st(none()), [B]: [] }, [{ h: D, i: 0 }, { h: A, i: 0 }, { h: B, i: 0 }], 'keep')).toEqual({ resolve: [D, B], puts: [{ hash: A, idx: null }] })
  })
  it('keeps the episodes\' order over twenty torrents', () => {
    const hs = Array.from({ length: 20 }, (_, n) => n.toString(16).padStart(40, '0'))
    const puts = modePlan(hs.map(h => ({ h, i: 0 })), 'keep', () => st(none())).puts
    expect(puts.map(p => p.hash)).toEqual(hs)
  })
  it('leaves out a file the torrent does not have', () => {
    expect(plan({ [A]: st(none()) }, refsOf(A, 2), 'keep').puts).toEqual([{ hash: A, idx: null }])
  })
})

describe('an ask across the bridge\'s answers', () => {
  const st = (...files) => files.map(f => fileState(f))
  it('is sent once, then over', () => {
    const p = new Map()
    want(p, A, 'keep', [0, 1], 5)
    const put = nextPut(p, A, st(none(), none()))
    expect(put).toEqual({ idx: null, mode: 'keep', files: [0, 1] })
    settle(p, A, put)
    expect(p.size).toBe(0)
    expect(nextPut(p, A, st(none(), none()))).toBe(null)
    settle(p, A, put) // an answer after everything was dropped changes nothing
    expect(p.size).toBe(0)
  })
  it('waits for the file list, then becomes every file of it', () => {
    const p = new Map()
    want(p, A, 'warm', null, 5)
    p.get(A).resolving = true
    expect(nextPut(p, A, null)).toBe(null)
    expect(p.get(A).files.get(ALL)).toBe('warm')
    expect(nextPut(p, A, st(none(), kept()))).toEqual({ idx: 0, mode: 'warm', files: [0] })
  })
  it('is dropped by a stop while the file details are coming', () => {
    const p = new Map()
    want(p, A, 'keep', [0, 1])
    p.get(A).resolving = true
    want(p, A, 'stream', [0])
    expect([...p.get(A).files]).toEqual([[1, 'keep']])
    want(p, A, 'stream', [1])
    expect(p.size).toBe(0)
  })
  it('takes one file out of an ask for all of it, before the list is known', () => {
    const p = new Map()
    want(p, A, 'keep', null)
    p.get(A).resolving = true
    want(p, A, 'stream', [1])
    expect(setOf({}, [{ h: A, i: 1, l: GB, u: 0 }], { pending: p }).state).toBe('unknown')
    expect(setOf({}, [{ h: A, i: 0, l: GB, u: 0 }], { pending: p }).mode).toBe('keep')
    const files = [none(), none(), none()].map(f => fileState(f)); const sent = []
    for (let put = nextPut(p, A, files); put; put = nextPut(p, A, files)) { sent.push([put.idx, put.mode]); settle(p, A, put) }
    expect(sent).toEqual([[0, 'keep'], [2, 'keep']])
    want(p, A, 'keep', null); p.get(A).resolving = true
    want(p, A, 'stream', null)
    expect(p.size).toBe(0)
  })
  it('is replaced by a second press, file by file', () => {
    const p = new Map()
    want(p, A, 'warm', [0, 1])
    want(p, A, 'keep', [1])
    expect([...p.get(A).files]).toEqual([[0, 'warm'], [1, 'keep']])
    want(p, A, 'keep', null)
    expect([...p.get(A).files]).toEqual([[ALL, 'keep']])
  })
  it('keeps a stop pressed while the request was under way', () => {
    const p = new Map()
    want(p, A, 'keep', [0])
    const put = nextPut(p, A, st(none(), none()))
    want(p, A, 'stream', [0])
    settle(p, A, put)
    expect(nextPut(p, A, st(file('keep', 0), none()))).toEqual({ idx: 0, mode: 'stream', files: [0] })
  })
  it('drops what is as asked already, and goes on with the next mode', () => {
    const p = new Map()
    want(p, A, 'keep', [0])
    want(p, A, 'warm', [1])
    expect(nextPut(p, A, st(kept(), none(), none()))).toEqual({ idx: 1, mode: 'warm', files: [1] })
    expect(nextPut(p, A, st(kept(), cached(), none()))).toBe(null)
    expect(p.size).toBe(0)
  })
})

describe('afterTimeout', () => {
  const put = { idx: null, mode: 'keep', files: [0, 1] }
  const at = (...fs) => ({ files: fs.map(f => fileState(f)), read: true, tries: 1 })
  it('is done when the bridge did it, whoever answered', () => {
    expect(afterTimeout(put, at(file('keep', 0), kept()))).toBe('done')
    expect(afterTimeout({ idx: 0, mode: 'stream', files: [0] }, at(file('stream', 5)))).toBe('done')
    expect(afterTimeout({ idx: 0, mode: 'warm', files: [0] }, at(cached()))).toBe('done')
  })
  it('asks once more when it did not, then says so', () => {
    expect(afterTimeout(put, at(file('keep', 0), none()))).toBe('again')
    expect(afterTimeout(put, { ...at(none(), none()), tries: 2 })).toBe('failed')
    expect(afterTimeout(put, { files: null, read: true, tries: 1 })).toBe('again')
  })
  it('claims nothing when the state cannot be read either', () => {
    expect(afterTimeout(put, { ...at(none(), none()), read: false })).toBe('silent')
  })
})

describe('failWords', () => {
  it('counts only where there is something to count', () => {
    expect(failWords('No peers.', 1, 1)).toBe('No peers.')
    expect(failWords('No peers.', 4, 20)).toBe('4 of 20 torrents: No peers.')
    expect(failWords(bridgeError(504, '', { resolving: true }), 4, 20)).toBe('The bridge could not get the file details of 4 of 20 torrents. Try again when they have peers.')
  })
})

describe('createAskQueue', () => {
  const tick = () => new Promise(resolve => setTimeout(resolve))
  function make () {
    const began = []; const end = {}
    const q = createAskQueue({ run: h => { began.push(h); return new Promise((resolve, reject) => { end[h] = { resolve, reject } }) } })
    return { q, began, end }
  }
  it('asks for a few at a time, in the order asked, whether one works out or not', async () => {
    const { q, began, end } = make()
    for (const h of ['a', 'b', 'c', 'd', 'c']) q.add(h)
    await tick()
    expect(DETAILS_AT_ONCE).toBe(2)
    expect(began).toEqual(['a', 'b'])
    expect(q.size).toBe(4)
    end.b.reject(new Error('no peers')); await tick()
    expect(began).toEqual(['a', 'b', 'c'])
    end.a.resolve(); await tick()
    expect(began).toEqual(['a', 'b', 'c', 'd'])
    expect([q.running('a'), q.running('d')]).toEqual([false, true])
  })
  it('takes turns between presses, the newest first', async () => {
    const { q, began, end } = make()
    for (const h of ['a1', 'a2', 'a3', 'a4', 'a5']) q.add(h, 1)
    await tick()
    expect(began).toEqual(['a1', 'a2'])
    for (const h of ['b1', 'b2', 'b3']) q.add(h, 2)
    q.add('c1', 3)
    await tick()
    expect(began).toEqual(['a1', 'a2', 'b1']) // one beside the two, for a press with nothing under way, never more
    expect(q.size).toBe(9)
    end.a1.reject(new Error('no peers')); await tick()
    expect(began.slice(3)).toEqual(['c1'])
    end.a2.reject(new Error('no peers')); await tick()
    expect(began.slice(4)).toEqual(['a3'])
    end.b1.resolve(); await tick()
    expect(began.slice(5)).toEqual(['b2'])
    end.c1.resolve(); await tick()
    expect(began.slice(6)).toEqual([]) // two presses again, and each has its one
  })
  it('forgets what waits when it is stopped, and says what is under way', async () => {
    const { q, began, end } = make()
    for (const h of ['a', 'b', 'c']) q.add(h)
    await tick()
    expect([q.drop('c'), q.drop('a'), q.drop('x')]).toEqual(['waiting', 'running', null])
    q.add('a') // asked again before the first was over
    expect(began).toEqual(['a', 'b'])
    end.a.reject(new Error('stopped')); await tick()
    expect(began).toEqual(['a', 'b', 'a'])
  })
})

describe('setState', () => {
  it('says each state of one file', () => {
    expect(one(none()).state).toBe('none')
    expect(one(file('stream', 100 * MB))).toMatchObject({ state: 'partial', open: 1, need: GB - 100 * MB })
    expect(one(file('warm', 1))).toMatchObject({ state: 'fetching', mode: 'warm' })
    expect(one(file('keep', 1))).toMatchObject({ state: 'fetching', mode: 'keep' })
    expect(one(cached())).toMatchObject({ state: 'cached', need: 0, fraction: 1 })
    expect(one(kept())).toMatchObject({ state: 'kept', cacheable: 0, place: '' })
    expect(one(file('keep', GB))).toMatchObject({ state: 'kept', place: 'moving into the keep folder' })
  })
  it('is unknown only when the bridge knows none of it', () => {
    expect(setOf({}, refsOf(A, 2))).toMatchObject({ state: 'unknown', size: 2 * GB, have: 0, open: 2 })
    expect(setOf({ [B]: [none()] }, [...refsOf(A, 1), ...refsOf(B, 1)]).state).toBe('none')
    expect(setOf({}, []).state).toBe('unknown')
  })
  it('counts a mixed set by its episodes', () => {
    const s = setOf({ [A]: [kept(), cached(), none(), file('stream', 5)] }, refsOf(A, 4))
    expect(s).toMatchObject({ state: 'mixed', keptAny: true, units: 4, done: 2, keptUnits: 1, rest: 3 * GB, open: 2 })
    const two = setOf({ [A]: [cached(), none()] }, [{ h: A, i: 0, l: GB, u: 0 }, { h: A, i: 1, l: GB, u: 0 }])
    expect(two).toMatchObject({ units: 1, done: 0 })
  })
  it('lets keep win over warm for the label', () => {
    expect(setOf({ [A]: [file('warm', 1), file('keep', 1)] }, refsOf(A, 2))).toMatchObject({ mode: 'keep', wanted: 2 })
  })
  it('never has more than there is', () => {
    const s = setState(refsOf(A, 1), { fileOf: () => ({ state: 'partial', have: 3 * GB, length: GB, ready: false }) })
    expect(s.have).toBe(GB)
    expect(s.need).toBe(0)
  })
  it('says why a file being fetched stands still', () => {
    const f = file('keep', 5)
    const at = more => one(f, more).status
    expect(at()).toBe('fetching')
    expect(at({ liveOf: () => null })).toBe('starting')
    expect(at({ liveOf: () => live({ state: 'paused' }) })).toBe('starting')
    expect(at({ liveOf: () => live({ state: 'checking' }) })).toBe('checking')
    expect(at({ liveOf: () => live({ state: 'error' }) })).toBe('error')
    expect(at({ dl: dlOf([row(0, 'waiting')]) })).toBe('waiting')
    expect(at({ dl: dlOf([row(0, 'paused')]) })).toBe('paused')
    expect(at({ dl: dlOf([row(9)], { starved: true }) })).toBe('waiting') // past the 50 files the bridge lists
    expect(one(file('keep', 5, GB, { held: true }))).toMatchObject({ status: 'paused', resume: [{ h: A, i: 0 }] })
  })
  it('is stalled only after two minutes without peers', () => {
    const quiet = { liveOf: () => live({ peers: 0, down: 0 }) }
    expect(one(file('keep', 5), { ...quiet, since: () => STALLED_AFTER - 1 }).status).toBe('peers')
    expect(one(file('keep', 5), { ...quiet, since: () => STALLED_AFTER }).status).toBe('stalled')
    expect(one(file('keep', 5), { ...quiet, since: () => STALLED_AFTER, stopped: true }).status).toBe('stopped') // the bridge lets no torrent out: that is no want of peers
    expect(one(file('keep', 5, GB, { held: true }), { stopped: true }).status).toBe('paused'); expect(one(kept(), { stopped: true }).state).toBe('kept')
  })
  it('while torrents are stopped the line and the press say when it starts, and promise nothing of a torrent without its details', () => {
    expect(pressWords('keep', 'One', 0, { closed: true })).toBe('Keeping One. It starts when torrents go on.'); expect(pressWords('warm', 'One', 0, { closed: true, known: false })).not.toMatch('starts')
    expect(pressWords('stream', 'One', 0, { closed: true })).toBe(pressWords('stream', 'One', 0)); expect(pressWords('keep', 'One', 0)).toBe('Keeping One')
  })
  it('says what still moves before what needs the user', () => {
    const t = { [A]: [file('keep', 5)], [B]: [file('keep', 5)] }
    const refs = [...refsOf(A, 1), ...refsOf(B, 1)]
    const s = setOf(t, refs, { liveOf: h => h === A ? live({ state: 'error' }) : live() })
    expect(s).toMatchObject({ status: 'fetching', resume: [] })
    expect(setOf(t, refs, { liveOf: h => live(h === A ? { state: 'error' } : { peers: 0, down: 0 }) })).toMatchObject({ status: 'error', resume: [{ h: A, i: 0 }] })
  })
  it('takes the bridge\'s estimate for one file and works it out for several', () => {
    expect(one(file('keep', 0), { dl: dlOf([row(0, 'fetching', { down: MB, eta: 700 })]) })).toMatchObject({ eta: 700, down: MB })
    const two = { [A]: [file('keep', 0), file('keep', GB / 2)] }
    const s = setOf(two, refsOf(A, 2), { dl: dlOf([row(0, 'fetching', { down: MB }), row(1, 'fetching', { down: MB })]) })
    expect(s.eta).toBe(1.5 * GB / (2 * MB))
    // no list, or more files than it holds: the torrent's own rate, once
    expect(setOf(two, refsOf(A, 2)).eta).toBe(1.5 * GB / (3 * MB))
    expect(setOf(two, refsOf(A, 2), { liveOf: () => live({ down: 0 }) }).eta).toBe(null)
  })

  describe('with an ask the bridge has not answered', () => {
    const ask = (mode, resolving = false, at = 0) => { const p = new Map(); want(p, A, mode, [0], at); p.get(A).resolving = resolving; return p }
    it('shows it at once', () => {
      expect(one(none(), { pending: ask('keep') })).toMatchObject({ state: 'fetching', mode: 'keep', status: 'starting' })
      expect(one(none(), { pending: ask('warm') })).toMatchObject({ state: 'fetching', mode: 'warm' })
      expect(one(file('warm', 5), { pending: ask('keep') }).mode).toBe('keep')
      expect(one(cached(), { pending: ask('keep') })).toMatchObject({ state: 'kept', place: 'moving into the keep folder' })
      expect(one(cached(), { pending: ask('warm') }).state).toBe('cached')
    })
    it('shows a stop at once, and never takes back what is whole', () => {
      expect(one(file('keep', 5), { pending: ask('stream') }).state).toBe('partial')
      expect(one(file('keep', 0), { pending: ask('stream') }).state).toBe('none')
      expect(one(kept(), { pending: ask('stream') }).state).toBe('kept')
    })
    it('counts the seconds of file details, the bridge\'s own when it says them', () => {
      const refs = refsOf(A, 1)
      const p = ask('keep', true, 1000)
      expect(setOf({}, refs, { pending: p, now: 13900 })).toMatchObject({ state: 'fetching', status: 'resolving', waited: 12 })
      expect(setOf({}, refs, { pending: p, now: 500 }).waited).toBe(0)
      const dl = { items: [{ infoHash: A, state: 'resolving', since: 31, files: [] }] }
      expect(setOf({}, refs, { pending: p, now: 13900, dl }).waited).toBe(31)
    })
    it('covers a torrent without a file list', () => {
      const p = new Map(); want(p, A, 'keep', null)
      expect(setState([{ h: A, i: 0, l: 0, u: 0 }], { fileOf: () => null, pending: p })).toMatchObject({ state: 'fetching', mode: 'keep' })
    })
  })
})

describe('createGrowth', () => {
  it('counts from the last peer, byte or state that was not live', () => {
    const g = createGrowth()
    const dry = o => live({ peers: 0, files: [5], ...o })
    expect(g.since(A, 9e6)).toBe(0)
    g.see(A, dry(), 1000)
    g.see(A, dry(), 61000)
    expect(g.since(A, 61000)).toBe(60)
    g.see(A, dry({ files: [6] }), 62000)
    expect(g.since(A, 63000)).toBe(1)
    g.see(A, dry({ files: [6], peers: 2 }), 70000)
    g.see(A, dry({ files: [6] }), 80000)
    expect(g.since(A, 80000)).toBe(10)
    g.see(A, dry({ files: [6], state: 'paused' }), 90000)
    g.see(A, null, 95000)
    expect(g.since(A, 96000)).toBe(1)
  })
})

describe('fits', () => {
  const st = (need, cacheable = need) => ({ need, cacheable })
  it('refuses warm over the cache limit, not at it', () => {
    expect(fits(st(41 * GB), { limit: 20 * GB }).warm).toEqual({ ok: false, why: 'larger than the 20 GB cache', evicts: 0, over: true })
    expect(fits(st(20 * GB), { limit: 20 * GB }).warm.ok).toBe(true)
    expect(fits(st(41 * GB), { limit: 20 * GB }).keep.ok).toBe(true)
    // the part that is cached already counts: it is the whole set that has to lie there
    expect(fits(st(1, 21 * GB), { limit: 20 * GB }).warm.ok).toBe(false)
  })
  it('says what warming would clear', () => {
    expect(fits(st(4 * GB), { limit: 20 * GB, used: 18 * GB }).warm.evicts).toBe(2 * GB)
    expect(fits(st(4 * GB), { limit: 20 * GB, used: 16 * GB }).warm.evicts).toBe(0)
  })
  it('never refuses for a number it does not know', () => {
    for (const room of [undefined, { cacheFree: null, keepFree: null, sameVolume: null }, { cacheFree: NaN, keepFree: 'x' }]) {
      expect(fits(st(900 * GB), room)).toMatchObject({ warm: { ok: true }, keep: { ok: true } })
    }
  })
  it('needs what is missing on one disk, the whole file on another', () => {
    const s = st(2 * GB, 10 * GB)
    expect(fits(s, { cacheFree: 3 * GB, keepFree: 3 * GB, sameVolume: true }).keep.ok).toBe(true)
    expect(fits(s, { cacheFree: 3 * GB, keepFree: 3 * GB, sameVolume: false }).keep).toEqual({ ok: false, why: 'needs 10.0 GB · 3.0 GB free', disk: '3.0 GB free on the keep disk' })
    expect(fits(s, { cacheFree: GB, keepFree: 99 * GB, sameVolume: false }).keep).toEqual({ ok: false, why: 'needs 2.0 GB · 1.0 GB free', disk: '1.0 GB free on the cache disk' })
  })
  it('lets warming use the room it clears', () => {
    expect(fits(st(4 * GB), { limit: 20 * GB, used: 18 * GB, cacheFree: 2 * GB }).warm.ok).toBe(true)
    expect(fits(st(4 * GB), { limit: 20 * GB, used: 0, cacheFree: 2 * GB }).warm).toMatchObject({ ok: false, why: 'needs 4.0 GB · 2.0 GB free' })
  })
})

describe('roomOf', () => {
  // `/state` as bridge/API.md has it from 0.9.1 on
  const state = (cache, rest) => ({ cache: { dir: 'X:/cache', used: 129302391, limit: 20e9, persistent: true, ...cache }, keepDir: 'X:/kept', ...rest })
  const unknown = { limit: 20e9, used: 129302391, evictable: null, cacheFree: null, keepFree: null, sameVolume: null }
  it('takes the free space out of /state', () => {
    expect(roomOf(state({ free: 612e8 }, { keepFree: 7e9, keepSameVolume: false }))).toEqual({ ...unknown, cacheFree: 612e8, keepFree: 7e9, sameVolume: false })
    expect(roomOf(state({ free: 0 }, { keepFree: 0, keepSameVolume: true }))).toEqual({ ...unknown, cacheFree: 0, keepFree: 0, sameVolume: true })
  })
  it('knows nothing where the bridge says null, nothing or nonsense', () => {
    expect(roomOf(state({ free: null }, { keepFree: null, keepSameVolume: null }))).toEqual(unknown)
    expect(roomOf(state())).toEqual(unknown)
    for (const x of ['7', -1, NaN, Infinity, {}, true]) expect(roomOf(state({ free: x }, { keepFree: x, keepSameVolume: 'no' }))).toEqual(unknown)
  })
  it('knows one without the other', () => {
    expect(roomOf(state({ free: 5 }, { keepFree: null, keepSameVolume: null }))).toEqual({ ...unknown, cacheFree: 5 })
    expect(roomOf(state({ free: null }, { keepFree: 5 }))).toEqual({ ...unknown, keepFree: 5 })
  })
  describe('what the cache can clear', () => {
    const H = n => String(n).repeat(40)
    const t = (n, files, more) => ({ infoHash: H(n), state: 'paused', files, ...more })
    const f = (have, more) => ({ mode: 'stream', length: 10, have, complete: have >= 10, localPath: null, copying: false, ...more })
    const can = (torrents, more) => roomOf({ ...state(), torrents }, more).evictable
    it('counts what other torrents hold there, by the whole torrent as the bridge does', () => {
      expect(can([t(1, [f(10), f(3)]), t(2, [f(4)])])).toBe(17)
      expect(can([t(1, [f(10)]), t(2, [f(4)])], { hashes: [H(1)] })).toBe(4) // the set's own: its torrent is in use
      expect(can([])).toBe(0)
    })
    it('leaves out what is kept and what the bridge does not clear', () => {
      expect(can([t(1, [f(10, { mode: 'keep', localPath: 'X:/kept/a' }), f(3)])])).toBe(3)
      expect(can([t(1, [f(5, { mode: 'warm' }), f(10)])])).toBe(0)
      expect(can([t(1, [f(5, { mode: 'keep' }), f(10)])])).toBe(0)
      expect(can([t(1, [f(10, { mode: 'keep' }), f(10)])])).toBe(0) // whole, not moved yet
      expect(can([t(1, [f(10, { mode: 'keep', localPath: 'X:/kept/a', copying: true }), f(10)])])).toBe(0)
      expect(can([t(1, [f(10)], { state: 'checking' })])).toBe(0)
      expect(can([t(1, [f(10)]), t(2, [f(4)])], { reading: h => h === H(1) })).toBe(4)
      expect(can([t(1, [f(10, { mode: 'warm' })])])).toBe(10) // warmed and whole: cleared as any other
      expect(can([t(1, [f(5, { mode: 'warm', asked: true }), f(10)])])).toBe(15) // for another Mote: pins nothing
      expect(can([t(1, [f(5, { mode: 'warm', asked: true }), f(5, { mode: 'warm' })])])).toBe(0)
    })
  })
  it('stands for no state at all', () => {
    for (const s of [undefined, null, {}]) expect(fits({ need: 900 * GB, cacheable: 900 * GB }, roomOf(s))).toMatchObject({ warm: { ok: true }, keep: { ok: true } })
  })
})

describe('the free space of /state, in words', () => {
  const st = one(none(4.2 * GB))
  const says = (set, cacheFree, keepFree, keepSameVolume, more) => {
    const fit = fits(set, roomOf({ cache: { limit: 20 * GB, used: 0, free: cacheFree }, keepFree, keepSameVolume }))
    return { line: lineWords(set, fit, null, more).words, links: lineWords(set, fit, null, more).links.map(a => a.id), choice: choices(set, fit, more).map(a => [a.id, a.detail, a.disabled]) }
  }
  const yes = [['warm', 'into the cache · plays without waiting', false], ['keep', 'on disk until you delete it', false]]
  it('says nothing of it while there is room, or while it is not known', () => {
    for (const x of [[60 * GB, 60 * GB, true], [60 * GB, 60 * GB, false], [null, null, null], [undefined, undefined, undefined]]) {
      expect(says(st, ...x)).toEqual({ line: '4.2 GB', links: ['warm', 'keep'], choice: yes })
    }
  })
  it('leaves warm where only the keep disk is too small', () => {
    expect(says(st, 60 * GB, 3 * GB, false)).toEqual({ line: '4.2 GB · 3.0 GB free on the keep disk', links: ['warm'], choice: [yes[0], ['keep', 'needs 4.2 GB · 3.0 GB free', true]] })
  })
  it('offers neither where the cache disk is too small', () => {
    expect(says(st, 2 * GB, 60 * GB, false)).toEqual({ line: '4.2 GB · 2.0 GB free on the cache disk', links: [], choice: [['warm', 'needs 4.2 GB · 2.0 GB free', true], ['keep', 'needs 4.2 GB · 2.0 GB free', true]] })
  })
  it('keeps what is cached on one volume without room, and copies it to another only with room', () => {
    const c = one(cached(4.2 * GB))
    expect(says(c, 0, 0, true)).toEqual({ line: 'plays without peers · cleared when room is needed', links: ['keep'], choice: [['keep', 'on disk until you delete it · no download', false]] })
    expect(says(c, 0, 3 * GB, false)).toEqual({ line: 'plays without peers · 3.0 GB free on the keep disk', links: [], choice: [['keep', 'needs 4.2 GB · 3.0 GB free', true]] })
  })
  it('offers no keep while it is warmed when the keep disk cannot take the copy', () => {
    const w = one(file('warm', GB, 4.2 * GB))
    const stop = ['stopWarm', 'what is on disk stays cached', false]
    const small = says(w, 60 * GB, 3 * GB, false)
    expect(small).toMatchObject({ links: ['stopWarm'], choice: [['keep', 'needs 4.2 GB · 3.0 GB free', true], stop] })
    expect(small.line).toMatch(/ · 3\.0 GB free on the keep disk$/)
    // room, or not known; on one volume a keep takes no more than the warm that runs, whatever is free
    for (const x of [[60 * GB, 5 * GB, false], [null, null, null], [undefined, undefined, undefined], [0, 0, true], [0, 60 * GB, false]]) {
      const l = says(w, ...x)
      expect(l).toMatchObject({ links: ['keep', 'stopWarm'], choice: [['keep', 'on disk until you delete it', false], stop] })
      expect(l.line).not.toMatch(/free/)
    }
  })
  it('counts what was not asked for yet when a keep would take it along', () => {
    const s = setOf({ [A]: [file('warm', 0), none(), none()] }, refsOf(A, 3))
    expect(s.open).toBeGreaterThan(0)
    expect(says(s, 2 * GB, 60 * GB, false, { noun: 'episode' })).toMatchObject({ links: ['stopWarm'], choice: [['keep', 'needs 3.0 GB · 2.0 GB free', true], ['stopWarm', 'what is on disk stays cached', false]] })
    expect(says(s, 60 * GB, 60 * GB, false, { noun: 'episode' }).links).toEqual(['keep', 'stopWarm'])
  })
  it('says nothing of the keep disk while it is kept, or once it is', () => {
    for (const f of [file('keep', GB, 4.2 * GB), kept(4.2 * GB)]) expect(says(one(f), 0, 0, false).line).not.toMatch(/free/)
  })
  describe('with a full cache', () => {
    const L = 20 * GB
    const ok = (set, room) => { const f = fits(set, { limit: L, used: L, ...room }); return [f.warm.ok, f.keep.ok] }
    const film = one(none(4.2 * GB)); const big = one(none(41 * GB))
    it('lets a keep use the room the cache clears for it, on one volume', () => {
      expect(ok(film, { cacheFree: 2 * GB, keepFree: 2 * GB, sameVolume: true })).toEqual([true, true])
      expect(ok(big, { cacheFree: 25 * GB, keepFree: 25 * GB, sameVolume: true })).toEqual([false, true]) // docs/files.md: only keep
      expect(ok(big, { cacheFree: 20 * GB, keepFree: 20 * GB, sameVolume: true })).toEqual([false, false])
    })
    it('and on two volumes only on the disk of the cache', () => {
      expect(ok(film, { cacheFree: 2 * GB, keepFree: 5 * GB, sameVolume: false })).toEqual([true, true])
      expect(ok(film, { cacheFree: 2 * GB, keepFree: 4 * GB, sameVolume: false })).toEqual([true, false])
    })
    it('promises nothing the cache cannot clear', () => {
      expect(ok(film, { evictable: 0, cacheFree: 2 * GB, keepFree: 2 * GB, sameVolume: true })).toEqual([false, false])
      expect(ok(film, { evictable: 3 * GB, cacheFree: 2 * GB, keepFree: 2 * GB, sameVolume: true })).toEqual([true, true])
      expect(fits(film, { limit: L, used: L, evictable: 3 * GB }).warm.evicts).toBe(3 * GB)
      // its own bytes are no room for it: 3 of the 5 used are the film's
      const part = one(file('stream', 3 * GB, 10 * GB))
      expect(fits(part, { limit: 5 * GB, used: 5 * GB, cacheFree: 4 * GB, sameVolume: true }).keep.ok).toBe(false)
      expect(fits(part, { limit: 5 * GB, used: 5 * GB, cacheFree: 5 * GB, sameVolume: true }).keep.ok).toBe(true)
    })
    it('clears nothing without a limit', () => {
      expect(ok(film, { limit: null, cacheFree: 2 * GB })).toEqual([false, false])
    })
    it('counts only what one episode is sure to push out: a kept one leaves the cache before the next', () => {
      const s = setOf({ [A]: Array.from({ length: 10 }, () => none(4 * GB)) }, refsOf(A, 10, 4 * GB))
      expect(ok(s, { cacheFree: 25 * GB, keepFree: 25 * GB, sameVolume: true })).toEqual([false, false])
      expect(ok(s, { cacheFree: 36 * GB, keepFree: 36 * GB, sameVolume: true })).toEqual([false, true])
    })
    it('and for a season that is partly being warmed', () => {
      const s = setOf({ [A]: [file('warm', GB, 4 * GB), none(4 * GB)] }, refsOf(A, 2, 4 * GB))
      expect(s).toMatchObject({ state: 'fetching', open: 1, need: 7 * GB })
      // 19 of the 20 are others': 19 + 4 - 20 = 3 GB go
      expect(ok(s, { cacheFree: 4 * GB, keepFree: 4 * GB, sameVolume: true })[1]).toBe(true)
      expect(ok(s, { cacheFree: 3 * GB, keepFree: 3 * GB, sameVolume: true })[1]).toBe(false)
    })
  })
  it('says why warm is missing too, once where one disk is the reason for both', () => {
    const b = one(none(41 * GB))
    expect(lineWords(b, fits(b, { ...{ limit: 20 * GB }, cacheFree: 12 * GB }))).toMatchObject({ words: '41.0 GB · larger than the 20 GB cache · 12.0 GB free on the cache disk', links: [] })
    expect(says(st, 2 * GB, 60 * GB, false).line).toBe('4.2 GB · 2.0 GB free on the cache disk')
  })
  it('does not call one number too little for the same number', () => {
    const near = 4.2 * GB - 1000
    expect(says(st, near, near, true)).toEqual({ line: '4.2 GB · not quite enough free on the cache disk', links: [], choice: [['warm', 'needs slightly more than the 4.2 GB free', true], ['keep', 'needs slightly more than the 4.2 GB free', true]] })
    expect(says(st, 60 * GB, near, false).line).toBe('4.2 GB · not quite enough free on the keep disk')
    expect(says(st, 4.2 * GB, 4.2 * GB, true).links).toEqual(['warm', 'keep'])
  })
  it('counts a season as a whole', () => {
    const s = setOf({ [A]: [none(), none(), none()] }, refsOf(A, 3))
    expect(says(s, 60 * GB, 2 * GB, false, { noun: 'episode' })).toMatchObject({ line: '3 episodes · 3.0 GB · 2.0 GB free on the keep disk', links: ['warm'] })
  })
})

const S42 = 4.2 * GB
const ids = l => l.links.map(a => a.id)
const over = { limit: 20 * GB }

describe('focusAfter', () => {
  it('keeps focus at its link, or the last there is', () => {
    expect(focusAfter({ at: 0, count: 2 })).toEqual({ to: 0, held: -1 })
    expect(focusAfter({ at: 1, count: 1 })).toEqual({ to: 0, held: -1 })
  })
  it('waits on the line while there is no link, and gives it back', () => {
    const gone = focusAfter({ at: 1, count: 0 })
    expect(gone).toEqual({ to: 'line', held: 1 })
    expect(focusAfter({ at: -1, count: 0, held: 1, onLine: true })).toEqual({ to: null, held: 1 })
    expect(focusAfter({ at: -1, count: 2, held: 1, onLine: true })).toEqual({ to: 1, held: -1 })
  })
  it('takes no focus that was elsewhere, or went there meanwhile', () => {
    expect(focusAfter({ at: -1, count: 2 })).toEqual({ to: null, held: -1 })
    expect(focusAfter({ at: -1, count: 0 })).toEqual({ to: null, held: -1 })
    expect(focusAfter({ at: -1, count: 2, held: 1, onLine: false })).toEqual({ to: null, held: -1 })
  })
})

describe('lineWords', () => {
  const line = (st, more = {}, fit, lv) => lineWords(st, fit, lv, more)
  it('says the size before a press', () => {
    const l = line(one(none(S42)))
    expect(l).toMatchObject({ label: 'not cached', words: '4.2 GB', warn: false, fraction: null })
    expect(l.links).toEqual([{ id: 'warm', mode: 'warm', label: 'warm' }, { id: 'keep', mode: 'keep', label: 'keep' }])
    expect(line(one(none(S42)), { version: '1080p' }).words).toBe('1080p · 4.2 GB')
    expect(line(setOf({}, [{ h: A, i: 0, l: 0, u: 0 }])).words).toBe('size not known yet')
  })
  it('says how much is there', () => {
    expect(line(one(file('stream', 760 * MB, S42)))).toMatchObject({ label: 'partly cached', words: '17% · 760 MB of 4.2 GB' })
    expect(line(one(file('stream', 2.1 * GB, S42))).words).toBe('50% · 2.1 of 4.2 GB')
  })
  it('acknowledges a press, then says how far, how long and from whom', () => {
    const p = new Map(); want(p, A, 'keep', [0])
    expect(line(one(none(S42), { pending: p }))).toMatchObject({ label: 'keeping', words: 'starting', fraction: 0, links: [{ id: 'stopKeep', mode: 'stream', label: 'stop keeping' }] })
    const st = one(file('keep', 1.8 * GB, S42), { dl: dlOf([row(0, 'fetching', { down: MB, eta: 780 })]) })
    expect(line(st, {}, undefined, { peers: 14, mote: null }).words).toBe('42% of 4.2 GB · 13 min left · from 14 peers')
    expect(line(st, {}, undefined, { peers: 3, mote: 'Den' }).words).toBe('42% of 4.2 GB · 13 min left · from Den and 3 peers')
    const noEta = one(file('warm', 1.8 * GB, S42), { dl: dlOf([row(0, 'fetching', { down: 3 * MB })]) })
    const l = line(noEta, {}, undefined, { peers: 1, mote: null })
    expect(l.words).toBe('42% of 4.2 GB · 3.0 MB/s · from 1 peer')
    expect(l.label).toBe('warming')
    expect(ids(l)).toEqual(['keep', 'stopWarm'])
    expect(line(one(file('keep', 1.8 * GB, S42), { liveOf: () => live({ down: 0 }) }), {}, undefined, { peers: 2 }).words).toBe('42% of 4.2 GB · from 2 peers')
  })
  it('says why nothing arrives', () => {
    const f = file('keep', 2.6 * GB, S42)
    const at = more => line(one(f, more))
    expect(at({ dl: dlOf([row(0, 'waiting')]) })).toMatchObject({ words: '61% of 4.2 GB · waiting for the stream', warn: false })
    const paused = at({ dl: dlOf([row(0, 'paused')]) })
    expect(paused.words).toBe('61% of 4.2 GB · paused')
    expect(paused.links.map(a => a.label)).toEqual(['resume', 'stop keeping'])
    expect(at({ liveOf: () => live({ state: 'checking' }) }).words).toBe('61% of 4.2 GB · checking data on disk')
    expect(at({ liveOf: () => null }).words).toBe('61% of 4.2 GB · starting')
    const dry = { liveOf: () => live({ peers: 0, down: 0 }) }
    expect(line(one(file('keep', 0, S42), dry))).toMatchObject({ words: '0% of 4.2 GB · waiting for peers', warn: false })
    expect(line(one(file('keep', 0, S42), { ...dry, since: () => 121 }))).toMatchObject({ words: '0% of 4.2 GB · waiting for peers', warn: true })
    const bad = at({ liveOf: () => live({ state: 'error' }) })
    expect(bad).toMatchObject({ words: 'stopped by an error · 61% is on disk', warn: true })
    expect(bad.links.map(a => a.label)).toEqual(['try again', 'stop keeping'])
    const p = new Map(); want(p, A, 'keep', [0], 0); p.get(A).resolving = true
    expect(line(setOf({}, refsOf(A, 1), { pending: p, now: 12000 }))).toMatchObject({ label: 'keeping', words: 'getting file details · 12 s', fraction: null })
    p.get(A).queued = true
    expect(lineWords(one(none(), { pending: p })).words).toBe('waiting its turn')
    expect(cornerWords(one(none(), { pending: p })).said).toBe('keeping, waiting its turn')
  })
  it('says what is whole', () => {
    const c = line(one(cached(S42)))
    expect(c).toMatchObject({ label: 'cached', words: 'plays without peers · cleared when room is needed' })
    expect(ids(c)).toEqual(['keep'])
    const k = line(one(kept(S42)))
    expect(k).toMatchObject({ label: 'kept', words: '4.2 GB · plays without peers', links: [{ id: 'files' }] })
    expect(line(one(file('keep', S42, S42, { localPath: 'x', copying: true }))).words).toBe('4.2 GB · copying to the keep folder · plays from the cache')
  })
  it('leaves out a link that cannot work and says why', () => {
    const st = one(none(41 * GB))
    const big = line(st, {}, fits(st, over))
    expect(big.words).toBe('41.0 GB · larger than the 20 GB cache')
    expect(ids(big)).toEqual(['keep'])
    const nowhere = line(st, {}, fits(st, { ...over, keepFree: 12 * GB }))
    expect(nowhere).toMatchObject({ words: '41.0 GB · larger than the 20 GB cache · 12.0 GB free on the keep disk', links: [] })
    const c = one(cached(41 * GB))
    expect(line(c, {}, fits(c, { keepFree: GB, sameVolume: false }))).toMatchObject({ words: 'plays without peers · 1.0 GB free on the keep disk', links: [] })
  })
  it('names the Mote that has what this library does not', () => {
    const st = setOf({}, refsOf(A, 1, 2.3 * GB))
    expect(line(st, { origin: 'Den' })).toMatchObject({ label: 'on Den', words: '2.3 GB · not in this library' })
    expect(line(st, { origin: 'Den' }, fits(st, { limit: GB }))).toMatchObject({ words: '2.3 GB · larger than the 1 GB cache' })
  })
  describe('for a season', () => {
    const s = (...fs) => setOf({ [A]: fs }, refsOf(A, fs.length))
    const ep = { noun: 'episode' }
    it('counts before, during and after', () => {
      expect(line(s(none(), none()), ep)).toMatchObject({ label: 'not cached', words: '2 episodes · 2.0 GB' })
      const l = line(s(kept(), file('keep', 0), file('keep', GB / 2)), ep, undefined, { peers: 9, mote: null })
      expect(l.words).toBe('1 of 3 episodes · 50% of 3.0 GB · 9 min left') // whose peers they are says nothing
      expect(ids(l)).toEqual(['stopKeep'])
      expect(line(s(file('keep', 0)), ep, undefined, { peers: 9, mote: 'Den' }).words).toMatch(/from Den and 9 peers$/)
      expect(line(s(kept(), kept()), ep)).toMatchObject({ label: 'kept', words: '2 episodes · 2.0 GB · plays without peers' })
      expect(line(s(cached(), kept()), ep)).toMatchObject({ label: 'cached', words: '2 episodes · plays without peers · cleared when room is needed' })
    })
    it('says what is there of it, and acts on the rest', () => {
      const l = line(s(kept(), none(), none()), ep)
      expect(l).toMatchObject({ label: 'partly kept', words: '1 of 3 episodes · 1.0 of 3.0 GB' })
      expect(ids(l)).toEqual(['warm', 'keep'])
      expect(line(s(cached(), none()), ep).label).toBe('partly cached')
      expect(line(s(file('stream', GB / 2), none()), ep).words).toBe('25% · 512 MB of 2.0 GB')
    })
    it('says when some of it would be added from another Mote', () => {
      expect(line(s(none(), none()), { ...ep, elsewhere: 1 }).words).toBe('2 episodes · 2.0 GB · 1 not in this library')
      expect(line(s(kept(), none()), { ...ep, elsewhere: 1 }).words).toBe('1 of 2 episodes · 1.0 of 2.0 GB · 1 not in this library')
      expect(line(one(none(S42)), { elsewhere: 1 }).words).toBe('4.2 GB')
    })
    it('offers the rest when only some was asked for', () => {
      const l = line(s(file('keep', GB / 2), none(), none()), ep, undefined, null)
      expect(l.words).toBe('1 of 3 episodes · 3 min left')
      expect(ids(l)).toEqual(['keep', 'stopKeep'])
    })
  })
})

describe('rowWord', () => {
  it('says only what the line above does not', () => {
    expect(rowWord(one(kept())).text).toBe('kept')
    expect(rowWord(one(cached())).text).toBe('cached')
    expect(rowWord(one(file('keep', 0.71 * GB)))).toEqual({ text: '71%', cls: 'keeping' })
    expect(rowWord(one(file('keep', 0.71 * GB), { liveOf: () => live({ state: 'error' }) })).cls).toBe('stuck')
    expect(rowWord(one(file('keep', 0))).text).toBe('')
    expect(rowWord(one(file('stream', 5))).text).toBe('')
  })
})

describe('what a screen reader is told', () => {
  it('says the press and the finish', () => {
    expect(pressWords('keep', 'The Salt Road', S42)).toBe('Keeping The Salt Road, 4.2 GB')
    expect(pressWords('warm', 'The Salt Road', 0)).toBe('Warming The Salt Road')
    expect(pressWords('stream', 'The Salt Road', S42)).toBe('Stopped fetching The Salt Road. What is on disk stays cached.')
    expect(finishWords('fetching', one(kept()), 'The Salt Road')).toBe('The Salt Road is kept')
    expect(finishWords('fetching', one(cached()), 'The Salt Road')).toBe('The Salt Road is cached')
    expect(finishWords('fetching', one(none()), 'x')).toBe('')
    expect(finishWords('cached', one(kept()), 'x')).toBe('')
  })
})

describe('fetchingWord', () => {
  const it1 = (...files) => ({ infoHash: A, files: files.map(([why, status]) => ({ why, status })) })
  const w = (...items) => fetchingWord({ items })
  it('counts the torrents with something the user asked for', () => {
    expect(fetchingWord(null)).toBe('')
    expect(w()).toBe('')
    expect(w(it1(['keep', 'fetching'], ['warm', 'fetching']), it1(['warm', 'fetching']))).toBe('fetching 2')
    expect(w(it1(['watching', 'fetching']), it1(['peek', 'fetching']), it1())).toBe('')
    expect(w(it1(['watching', 'fetching'], ['keep', 'waiting']))).toBe('1 waiting')
  })
  it('lets what arrives win, then what waits', () => {
    expect(w(it1(['keep', 'paused']), it1(['keep', 'fetching']), it1(['keep', 'waiting']))).toBe('fetching 1')
    expect(w(it1(['keep', 'paused'], ['keep', 'waiting']))).toBe('1 waiting')
    expect(fetchingWord({ quiet: true, items: [it1(['keep', 'paused']), it1(['warm', 'paused'])] })).toBe('2 paused')
  })
})

describe('cornerWords', () => {
  const c = (st, more) => cornerWords(st, more)
  const f = file('keep', 0.42 * GB)
  it('is a button for everything but what is kept', () => {
    expect(c(one(kept()))).toEqual({ cls: 'kept', text: 'kept', percent: null, said: 'kept', button: false })
    for (const x of [none(), cached(), f, file('stream', 5)]) {
      expect(c(one(x)).button).toBe(true)
      expect(c(one(x)).said).not.toBe('')
    }
    expect(c(one(none()))).toMatchObject({ cls: 'idle', text: '' })
    expect(c(one(cached()))).toMatchObject({ cls: 'cached', text: 'cached' })
    expect(c(one(file('stream', 0.1 * GB)))).toMatchObject({ cls: 'part', text: 'part cached' })
    // a look inside the file or a hot start is nothing to say on every tile of a grid
    expect(c(one(file('stream', 0.09 * GB)))).toMatchObject({ cls: 'idle', text: '', said: 'warm or keep' })
    expect(c(setOf({}, refsOf(A, 1))).cls).toBe('idle')
  })
  it('says how far in a number, and why it stands still in the name', () => {
    expect(c(one(f))).toEqual({ cls: 'going', text: '42%', percent: 42, said: 'keeping, 42%', button: true })
    expect(c(one(file('warm', 5), { dl: dlOf([row(0, 'waiting')]) }))).toMatchObject({ cls: 'wait', said: 'warming, <1%, waiting for the stream' })
    expect(c(one(f, { dl: dlOf([row(0, 'paused')]) }))).toMatchObject({ cls: 'wait', said: 'keeping, 42%, paused' })
    expect(c(one(f, { liveOf: () => live({ state: 'error' }) }))).toMatchObject({ cls: 'stuck', said: 'keeping, 42%, stopped by an error' })
    expect(c(one(f, { liveOf: () => live({ peers: 0, down: 0 }), since: () => 200 }))).toMatchObject({ cls: 'stuck', said: 'keeping, 42%, waiting for peers' })
    expect(c(one(f, { liveOf: () => live({ peers: 0, down: 0 }) })).cls).toBe('going')
    const p = new Map(); want(p, A, 'keep', [0]); p.get(A).resolving = true
    expect(c(setOf({}, refsOf(A, 1), { pending: p }))).toMatchObject({ cls: 'wait', text: '', said: 'keeping, getting file details' })
  })
  it('counts a set in episodes', () => {
    const ep = { noun: 'episode' }
    expect(c(setOf({ [A]: [kept(), file('keep', 0)] }, refsOf(A, 2)), ep)).toMatchObject({ text: '1 of 2', said: 'keeping, 1 of 2 episodes' })
    expect(c(setOf({ [A]: [cached(), none()] }, refsOf(A, 2)), ep).cls).toBe('idle') // every show being watched
    expect(c(setOf({ [A]: [cached(), none()] }, refsOf(A, 2))).text).toBe('part cached') // a torrent's own tile
    expect(c(setOf({ [A]: [file('stream', 5), none()] }, refsOf(A, 2)), ep).cls).toBe('idle') // a few read bytes of one episode
  })
})

describe('headWords', () => {
  it('states exactly what a press fetches', () => {
    expect(headWords(one(none(S42)), { version: '1080p' })).toBe('1080p · 4.2 GB')
    expect(headWords(setOf({}, [{ h: A, i: 0, l: 0, u: 0 }]))).toBe('size not known yet')
    const s = setOf({ [A]: [kept(), none(), none()] }, refsOf(A, 3))
    expect(headWords(s, { noun: 'episode', scope: 'season 2' })).toBe('season 2 · 3 episodes · 3.0 GB · 1 kept')
    expect(headWords(setOf({}, refsOf(A, 1, 2.3 * GB)), { version: '720p', origin: 'Den' })).toBe('720p · 2.3 GB · on Den, not in this library')
    expect(headWords(one(cached(3.4 * GB)))).toBe('cached · 3.4 GB · plays without peers')
    expect(headWords(one(file('keep', 1.8 * GB, S42), { liveOf: () => live({ down: 0 }) }))).toBe('keeping · 42% of 4.2 GB')
    expect(headWords(one(file('warm', 1.8 * GB, S42), { liveOf: () => null }))).toBe('warming · 42% of 4.2 GB · starting')
  })
  it('says when nobody shares it, and how many of a set another Mote alone has', () => {
    expect(headWords(one(none(S42)), { nobody: true })).toBe('4.2 GB · nobody is sharing it')
    expect(headWords(one(none(S42)))).toBe('4.2 GB')
    expect(headWords(setOf({ [A]: [none()] }, refsOf(A, 2)), { noun: 'episode', elsewhere: 1 })).toBe('2 episodes · 2.0 GB · 1 not in this library')
  })
})

describe('choices', () => {
  const list = (st, fit, more) => choices(st, fit, more).map(a => [a.label, a.detail, a.disabled])
  it('offers warm and keep with what each means', () => {
    expect(list(one(none(S42)))).toEqual([['warm', 'into the cache · plays without waiting', false], ['keep', 'on disk until you delete it', false]])
    expect(choices(one(none())).map(a => a.mode)).toEqual(['warm', 'keep'])
  })
  it('disables what cannot work and says why', () => {
    const st = one(none(41 * GB))
    expect(list(st, fits(st, { ...over, keepFree: 12 * GB }))).toEqual([['warm', 'larger than the 20 GB cache', true], ['keep', 'needs 41.0 GB · 12.0 GB free', true]])
    const s = one(none(4 * GB))
    expect(list(s, fits(s, { limit: 20 * GB, used: 18 * GB }))[0]).toEqual(['warm', 'clears 2.0 GB of older cached files', false])
  })
  it('offers the way back while it is fetched', () => {
    expect(list(one(file('keep', 5)))).toEqual([['stop keeping', 'what is on disk stays cached', false]])
    expect(list(one(file('warm', 5))).map(x => x[0])).toEqual(['keep', 'stop warming'])
    expect(list(one(file('warm', 5, GB, { held: true }))).map(x => x[0])).toEqual(['resume', 'stop warming'])
    expect(list(one(file('keep', 5), { liveOf: () => live({ state: 'error' }) })).map(x => x[0])).toEqual(['try again', 'stop keeping'])
  })
  it('keeps what is cached without a download, and has nothing for what is kept', () => {
    expect(list(one(cached()))).toEqual([['keep', 'on disk until you delete it · no download', false]])
    expect(choices(one(kept()))).toEqual([])
  })
  it('names the rest of a set, an add and missing file details', () => {
    const s = setOf({ [A]: [kept(), none(), none()] }, refsOf(A, 3))
    expect(list(s, undefined, { noun: 'episode' })).toEqual([['warm', 'the other 2 · 2.0 GB · into the cache', false], ['keep', 'the other 2 · 2.0 GB · on disk', false]])
    expect(list(setOf({}, refsOf(A, 1)), undefined, { remote: true })).toEqual([['warm', 'adds it here · into the cache', false], ['keep', 'adds it here · on disk until you delete it', false]])
    expect(list(setOf({}, [{ h: A, i: 0, l: 0, u: 0 }]))[0][1]).toBe('gets its file details first · into the cache')
  })
  it('says both what is left of a set and what warming it clears', () => {
    const clears = { ...fits(one(none()), {}), warm: { ok: true, evicts: 2 * GB } }
    const s = setOf({ [A]: [kept(), none(), none()] }, refsOf(A, 3))
    expect(list(s, clears, { noun: 'episode' })[0][1]).toBe('the other 2 · 2.0 GB · clears 2.0 GB of older cached files')
    expect(list(setOf({}, refsOf(A, 1)), clears, { remote: true })[0][1]).toBe('adds it here · clears 2.0 GB of older cached files')
  })
  it('is never more than two, and never moves or deletes a file', () => {
    const files = [none(), cached(), kept(), file('stream', 5), file('warm', 5), file('keep', 5), file('keep', 5, GB, { held: true })]
    for (const a of files) {
      for (const b of files) {
        const got = choices(setOf({ [A]: [a, b] }, refsOf(A, 2)), undefined, { noun: 'episode' })
        expect(got.length).toBeLessThanOrEqual(2)
        for (const x of got) expect(['warm', 'keep', 'stopWarm', 'stopKeep', 'resume', 'retry']).toContain(x.id)
      }
    }
  })
})

describe('rowWord, a row on its own', () => {
  const alone = f => rowWord(one(f), { alone: true })
  it('answers a press at once, and says what is there', () => {
    expect(alone(file('keep', 0))).toEqual({ text: '0%', cls: 'keeping' })
    expect(rowWord(one(file('keep', 0))).text).toBe('')
    expect(alone(file('stream', 0.5 * GB))).toEqual({ text: 'part cached', cls: '' })
    expect(rowWord(one(file('stream', 0.5 * GB))).text).toBe('')
    expect(alone(file('stream', 5)).text).toBe('')
    expect(alone(none()).text).toBe('')
    expect(alone(kept()).text).toBe('kept')
  })
})

describe('longPress', () => {
  it('is half a second in one place', () => {
    expect(longPress({ ms: HOLD.ms, dx: 0, dy: 0 })).toBe(true)
    expect(longPress({ ms: HOLD.ms - 1 })).toBe(false)
    expect(longPress({ ms: 900, dx: 6, dy: 7 })).toBe(true)
    expect(longPress({ ms: 900, dx: 6, dy: -8 })).toBe(false)
    expect(longPress()).toBe(false)
  })
})

describe('menuPlace', () => {
  const size = { w: 288, h: 180 }
  const view = { w: 1280, h: 900, top: 100, bottom: 0 }
  const at = (left, top) => ({ left, top, right: left + 24, bottom: top + 24 })
  it('is a sheet up to 760 px', () => {
    expect(menuPlace(at(10, 10), size, { ...view, w: SHEET_MAX }).sheet).toBe(true)
    expect(menuPlace(at(10, 200), size, { ...view, w: SHEET_MAX + 1 }).sheet).toBe(false)
  })
  it('starts under what opened it', () => {
    expect(menuPlace(at(170, 370), size, view)).toEqual({ sheet: false, left: 170, top: 396 })
  })
  it('goes to the left and above where there is no room', () => {
    expect(menuPlace(at(1200, 370), size, view).left).toBe(1224 - 288)
    expect(menuPlace(at(170, 700), size, view).top).toBe(700 - 2 - 180)
    expect(menuPlace(at(170, 660), size, { ...view, bottom: 80 }).top).toBe(660 - 2 - 180) // the dock
    expect(menuPlace(at(170, 660), size, view).top).toBe(686)
  })
  it('stays between the header and the dock when neither side has room', () => {
    const low = { w: 1280, h: 400, top: 100, bottom: 80 }
    expect(menuPlace(at(170, 200), size, low).top).toBe(400 - 80 - 8 - 180)
    expect(menuPlace(at(170, 200), { w: 288, h: 400 }, low).top).toBe(108)
    expect(menuPlace(at(-50, 200), size, view).left).toBe(8)
  })
})

describe('an open choice', () => {
  it('says kept once there is nothing left to choose, and that line does nothing', () => {
    const list = [{ id: 'keep', label: 'keep', detail: '', disabled: false }]
    expect(openLines(list)).toBe(list)
    expect(openLines([])).toEqual([{ id: 'kept', label: 'kept', detail: 'on disk until you delete it', disabled: true }])
  })
  it('is a sheet by the width alone', () => {
    expect([isSheet(390), isSheet(SHEET_MAX), isSheet(SHEET_MAX + 1)]).toEqual([true, true, false])
  })
})

describe('covers', () => {
  const box = { left: 100, right: 124, top: 200, bottom: 224 }
  const line = (left, right, top, bottom) => ({ left, right, top, bottom })
  it('a line that reaches under the glyph', () => {
    expect(covers(box, [line(10, 90, 180, 200), line(10, 110, 200, 220)])).toBe(true)
  })
  it('not one that ends before it or stands above it', () => {
    expect(covers(box, [line(10, 110, 170, 200), line(10, 100, 200, 220)])).toBe(false)
  })
  it('not one that is cut off, nor under a glyph that is not drawn', () => {
    expect(covers(box, [line(10, 110, 220, 240)], 218)).toBe(false)
    expect(covers({ left: 0, right: 0, top: 0, bottom: 0 }, [line(-5, 5, -5, 5)])).toBe(false)
  })
})
