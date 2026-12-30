import { describe, it, expect } from 'vitest'
import {
  TOLD_APART, MAX_OUT, RING_MS, IN_MS, MOVE_MS, UPLOADS_MS, REACH, shortName, keyOf, peopleOf, fetchesOf, checkUploads, uploadsDue,
  grainEvery, along, geometry, newNet, resize, begin, answer, fetched, outRead, setState, moving, hit, neighbour, holders,
  say, sentence, loaderWords, draw, ordinal
} from '../js/netpicture.js'
import { groupCopies } from '../js/copies.js'

const MB = 1048576
const C = { bg: 'bg', line: 'line', ctl: 'ctl', text: 'text', dim: 'dim', faint: 'faint', accent: 'accent', hi: 'hi', lo: 'lo', grey: 'grey', track: 'track' }
const BAND = geometry(1040, 160); const PHONE = geometry(358, 160); const SMALL = geometry(224, 224)
const person = (i, more = {}) => ({ key: 'example\np' + i, name: 'person-' + i, songs: 1, free: true, line: null, speed: null, album: false, find: 1, title: 'Tide', of: 1, has: 1, finds: [1], ...more })
const crowd = (n, more = () => ({})) => Array.from({ length: n }, (_, i) => person(i, more(i)))
const net = (list = [], G = BAND, now = 0) => { const M = newNet(G); begin(M, 1, now); answer(M, list, now); return M }
const rho = (G, at) => Math.hypot((at.x - G.cx) / G.rx, (at.y - G.cy) / G.ry)
const at = (M, i) => M.people.get('example\np' + i)
const fetch = (more = {}) => ({ status: 'fetching', place: null, have: MB, length: 4 * MB, down: 100000, ...more })
const F = (M, i, f) => fetched(M, new Map([['example\np' + i, f]]), 10000)

/* a 2d context that keeps what was drawn */
function paint (M, now, still = false) {
  const out = []; let shape = null; let dash = []
  const put = op => out.push({ op, ...shape, dash, fill: ctx.fillStyle, stroke: ctx.strokeStyle, alpha: ctx.globalAlpha, width: ctx.lineWidth })
  const ctx = {
    clearRect () {}, beginPath () { shape = { shape: 'path', pts: [] } }, setLineDash (d) { dash = d },
    arc (x, y, r) { shape = { shape: 'arc', x, y, r, pts: shape.pts } }, ellipse (x, y, rx, ry) { shape = { shape: 'ring', rx, ry } },
    moveTo (x, y) { shape.pts?.push([x, y]) }, lineTo (x, y) { shape.pts?.push([x, y]) },
    fill () { put('fill') }, stroke () { put('stroke') }, fillText (t, x, y) { out.push({ op: 'text', t, x, y }) },
    fillRect (x, y, w, h) { shape = { shape: 'square', x, y, w, h }; put('fill') }, strokeRect (x, y, w, h) { shape = { shape: 'square', x, y, w, h }; put('stroke') }
  }
  draw(ctx, M, now, C, still)
  return out
}
const rings = r => r.filter(o => o.shape === 'ring' && o.op === 'stroke')
const grainsOf = r => r.filter(o => o.shape === 'arc' && o.op === 'fill' && o.r < 2)
const textOf = parts => parts.map(p => typeof p === 'string' ? p : p.name).join('')

describe('who answered, out of the albums and songs', () => {
  const row = (who, name, more = {}) => ({ file: who + name, from: 'np_' + who, fromName: who, folder: who, path: ['Example Artist', 'Tide Tables'], name, size: 5, free: true, queue: 0, speed: 1000, ...more })
  const groups = groupCopies([{ net: 'example', lines: true, items: [
    row('whole', '01 One.flac'), row('whole', '02 Two.flac'), row('part', '01 One.flac', { free: false, queue: 3, speed: null }),
    row('loose', 'Other Song.mp3', { path: [], free: null, queue: null })
  ] }])
  let n = 0
  const list = peopleOf(groups, () => ++n)
  const by = name => list.find(p => p.name === name)

  it('one for each person, keyed by network and handle', () => {
    expect(list.map(p => p.name).sort()).toEqual(['loose', 'part', 'whole'])
    expect(by('whole').key).toBe('example\nnp_whole')
    expect(keyOf({ net: 'a', from: '', fromName: 'b' })).toBe('a\nb')
  })
  it('a whole album, how many songs of how many, and the find a press goes to', () => {
    expect(by('whole')).toMatchObject({ album: true, songs: 2, has: 2, of: 2, title: 'Tide Tables', free: true, speed: 1000 })
    expect(by('part')).toMatchObject({ album: false, has: 1, of: 2, free: false, line: 3, speed: null })
    expect(by('loose')).toMatchObject({ free: null, line: null, of: 1, title: 'Other Song' })
  })
  it('a network without lines: everybody can start now; no groups: nobody', () => {
    const g = groupCopies([{ net: 'shelf', lines: false, items: [row('a', 'x.mp3', { free: null })] }])
    expect(peopleOf(g, () => 1)[0].free).toBe(true)
    expect(peopleOf(null, () => 1)).toEqual([])
  })
  it('two albums of one person: the whole one is the find, both are lit by', () => {
    const g = groupCopies([{ net: 'example', items: [
      row('both', '01 One.flac'), row('both', '02 Two.flac'), row('other', '01 A.flac', { path: ['Example Artist', 'Slack Water'] }), row('other', '02 B.flac', { path: ['Example Artist', 'Slack Water'] }), row('other', '03 C.flac', { path: ['Example Artist', 'Slack Water'] }),
      row('both', '01 A.flac', { path: ['Example Artist', 'Slack Water'] })
    ] }])
    const ids = new Map()
    const both = peopleOf(g, x => ids.get(x.key) || ids.set(x.key, ids.size + 1).get(x.key)).find(p => p.name === 'both')
    expect(both).toMatchObject({ title: 'Tide Tables', songs: 3, album: true })
    expect(both.finds).toHaveLength(2)
  })
})

describe('what is fetched', () => {
  const file = (status, more = {}) => ({ status, have: 1, length: 4, down: 0, place: null, ...more })
  const snap = (files, netId = 'example', infoHash = 'h') => ({ items: [{ infoHash, net: netId, files }] })
  const of = files => fetchesOf(snap(files), new Map([['h', 'k']])).get('k')
  it.each([
    [[file('asking')], 'asking', null],
    [[file('waiting')], 'asking', null],
    [[file('queued', { place: 5 }), file('queued', { place: 2 })], 'queued', 2],
    [[file('queued')], 'queued', null],
    [[file('queued', { place: 1 }), file('fetching', { down: 7 })], 'fetching', 1]
  ])('%j is one line: %s', (files, status, place) => expect(of(files)).toMatchObject({ status, place }))
  it('bytes added up; paused, stopped and failed have no line', () => {
    expect(of([file('fetching', { down: 3 }), file('fetching', { down: 4 })])).toMatchObject({ have: 2, length: 8, down: 7 })
    expect(of([file('paused'), file('stopped'), file('failed')])).toBeUndefined()
  })
  it('only items of a network that were asked for here', () => {
    expect(fetchesOf(snap([file('fetching')]), new Map()).size).toBe(0)
    expect(fetchesOf(snap([file('fetching')], null), new Map([['h', 'k']])).size).toBe(0)
    expect(fetchesOf(null, new Map()).size).toBe(0)
  })
})

describe('what goes out', () => {
  const now = Array.from({ length: 12 }, (_, i) => ({ id: 'u' + i, sent: i, length: 9, speed: 1, as: 'Secret Name' }))
  it('numbers alone, at most eight', () => {
    const list = checkUploads({ now }, 'example')
    expect(list).toHaveLength(MAX_OUT)
    expect(list[1]).toEqual({ id: 'example:u1', sent: 1, length: 9, speed: 1 })
  })
  it.each([null, {}, { now: 'x' }, { now: [null, 5, {}, { id: {} }] }])('refuses %j', raw => expect(checkUploads(raw)).toEqual([]))
  it('a number that is none counts as nothing', () => expect(checkUploads({ now: [{ id: 1, sent: -1, length: NaN, speed: 'x' }] })[0]).toMatchObject({ sent: 0, length: 0, speed: 0 }))

  const ok = { inSight: true, hidden: false, stopped: false, shared: true, busy: false, at: null }
  it('asked while the band is in sight and something is shared', () => expect(uploadsDue(ok, 0)).toBe(true))
  it.each([{ inSight: false }, { hidden: true }, { stopped: true }, { shared: false }, { busy: true }])('not with %j', x => expect(uploadsDue({ ...ok, ...x }, 0)).toBe(false))
  it('at most every five seconds', () => {
    expect(uploadsDue({ ...ok, at: 1000 }, 1000 + UPLOADS_MS - 1)).toBe(false)
    expect(uploadsDue({ ...ok, at: 1000 }, 1000 + UPLOADS_MS)).toBe(true)
  })
})

describe('places', () => {
  it.each([[BAND], [PHONE]])('the same names, the same places', G => {
    const a = net(crowd(40), G); const b = net(crowd(40), G)
    expect(a.order.map(p => [p.x, p.y])).toEqual(b.order.map(p => [p.x, p.y]))
  })
  it.each([['wide', BAND, 100, 0], ['wide', BAND, 40, 0], ['phone', PHONE, 40, 0]])('%s, %#: dots do not lie on one another', (_, G, n, most) => {
    const M = net(crowd(n, i => ({ free: i % 3 === 0, line: i % 30 })), G)
    let over = 0
    for (const p of M.order) for (const q of M.order) if (p !== q && Math.hypot(p.x - q.x, p.y - q.y) < (p.r + q.r) * 0.7) over++
    expect(over).toBeLessThanOrEqual(most)
  })
  it('nobody else moves for a newcomer, and later rows do not move a person', () => {
    const M = net(crowd(20)); const was = M.order.map(p => [p.x, p.y])
    answer(M, [person(3, { songs: 6, free: false, line: 30 }), person(99)], 500)
    expect(M.order.slice(0, 20).map(p => [p.x, p.y])).toEqual(was)
    expect(at(M, 3)).toMatchObject({ songs: 6, free: true })
  })
  it('can start now inside the ring, in a line outside it, further the longer, not said on it', () => {
    const M = net([person(1), person(2, { free: false, line: 1 }), person(3, { free: false, line: 40 }), person(4, { free: null }), person(5, { free: false, line: null })])
    expect(rho(BAND, at(M, 1))).toBeLessThan(BAND.split)
    expect(rho(BAND, at(M, 2))).toBeGreaterThan(BAND.split)
    expect(rho(BAND, at(M, 5))).toBeGreaterThan(BAND.split)
    expect(rho(BAND, at(M, 4))).toBeCloseTo(BAND.split)
    expect([along(0), along(40), along(400), along(null)]).toEqual([0, 1, 1, 0.5])
  })
  it('the 101st and on are a number', () => {
    const M = net(crowd(TOLD_APART + 182, i => ({ free: i >= TOLD_APART && i % 2 === 0 })))
    expect(M.order).toHaveLength(TOLD_APART); expect(M.extra).toBe(182); expect(M.extraNow).toBe(91)
    answer(M, [person(200)], 5)
    expect(M.extra).toBe(182)
  })
  it('another size lays all out again, in the order they came', () => {
    const M = net(crowd(30)); resize(M, PHONE)
    expect(M.order.map(p => [p.x, p.y])).toEqual(net(crowd(30), PHONE).order.map(p => [p.x, p.y]))
  })
  it('the way out stays free below this Mote', () => {
    for (const G of [BAND, SMALL]) for (const p of net(crowd(100, i => ({ free: i % 2 === 0, line: i })), G).order) expect(p.y > G.cy && Math.abs(p.x - G.cx) < (G.square ? 14 : 24)).toBe(false)
  })
  it('a dot lights no earlier than the ring gets there, and at most that long after the search began', () => {
    const M = net(crowd(30), BAND, 1000)
    for (const p of M.order) { expect(p.born).toBeGreaterThan(1000); expect(p.born).toBeLessThanOrEqual(1000 + RING_MS) }
    answer(M, [person(50)], 9000)
    expect(at(M, 50).born).toBe(9000)
  })
  it('another search begins anew, the same one does not', () => {
    const M = net(crowd(3))
    expect(begin(M, 1, 50)).toBe(false); expect(M.order).toHaveLength(3)
    expect(begin(M, 2, 50)).toBe(true); expect(M.order).toHaveLength(0); expect(M.searchAt).toBe(50)
    begin(M, null, 60); expect(M.searchAt).toBe(null)
  })
})

describe('a fetch', () => {
  const M = () => net([person(1, { free: false, line: 30 }), person(2)])
  it('a falling place only moves inwards, and sending brings them inside', () => {
    const m = M(); let was = Infinity
    for (const [i, f] of [{ status: 'queued', place: 30 }, { status: 'queued', place: 9 }, { status: 'queued', place: 1 }, { status: 'fetching', down: 0 }].entries()) {
      fetched(m, new Map([['example\np1', fetch({ down: 0, ...f })]]), 10000 * (i + 1))
      const s = m.fetches.get('example\np1'); const p = at(m, 1)
      const end = paint(m, s.t0 + MOVE_MS, true).find(o => o.shape === 'arc' && o.fill === 'bg')
      const r = rho(BAND, end)
      expect(r).toBeLessThan(was); was = r
      expect(Math.atan2((end.y - BAND.cy) / BAND.ry, (end.x - BAND.cx) / BAND.rx)).toBeCloseTo(Math.atan2((p.y - BAND.cy) / BAND.ry, (p.x - BAND.cx) / BAND.rx))
    }
    expect(was).toBeLessThan(BAND.split)
  })
  it('one who can start now does not move', () => {
    const m = M(); F(m, 2, fetch({ status: 'queued', place: 4 }))
    const dotAt = paint(m, 20000).find(o => o.shape === 'arc' && o.fill === 'bg')
    expect([dotAt.x, dotAt.y]).toEqual([at(m, 2).x, at(m, 2).y])
  })
  it('asking: a dashed ring and no line; in line: a dashed line; sending: a line, bytes, grains, a filled square', () => {
    const m = M()
    F(m, 1, fetch({ status: 'asking', have: 0, down: 0 }))
    let r = paint(m, 20000)
    expect(r.filter(o => o.stroke === 'accent')).toHaveLength(0)
    expect(r.find(o => o.shape === 'arc' && o.dash.length)).toMatchObject({ dash: [3, 3] })
    F(m, 1, fetch({ status: 'queued', place: 3, have: 0, down: 0 }))
    r = paint(m, 20000)
    expect(r.find(o => o.shape === 'path' && o.dash.length)).toMatchObject({ dash: [2, 4], stroke: 'faint' })
    expect(grainsOf(r)).toHaveLength(0)
    F(m, 1, fetch())
    r = paint(m, 20000)
    expect(r.some(o => o.shape === 'path' && o.stroke === 'accent')).toBe(true)
    expect(r.some(o => o.shape === 'arc' && o.op === 'stroke' && o.width === 2 && o.stroke === 'accent')).toBe(true)
    expect(grainsOf(paint(m, 20200)).length).toBeGreaterThan(0)
    expect(r.filter(o => o.shape === 'square').at(-1)).toMatchObject({ op: 'fill', fill: 'accent' })
  })
  it('gone from the list: no line; of nobody with a dot: none', () => {
    const m = M(); F(m, 1, fetch()); fetched(m, new Map(), 1)
    expect(m.fetches.size).toBe(0)
    fetched(m, new Map([['nobody', fetch()]]), 1)
    expect(m.fetches.size).toBe(0)
  })
  it('more bytes do not start the move again', () => {
    const m = M(); F(m, 1, fetch()); const t0 = m.fetches.get('example\np1').t0
    fetched(m, new Map([['example\np1', fetch({ have: 2 * MB })]]), 90000)
    expect(m.fetches.get('example\np1')).toMatchObject({ t0, have: 2 * MB })
  })
})

describe('frames only while something moves', () => {
  const idle = () => { const m = net(crowd(3)); return m }
  it('a search and its new dots, then nothing', () => {
    const m = idle()
    expect(moving(m, 100)).toBe(true)
    expect(moving(m, RING_MS + IN_MS + 1)).toBe(false)
    answer(m, [person(9)], 50000)
    expect(moving(m, 50001)).toBe(true)
  })
  it('a move, bytes that come, songs that go out; grains on the way', () => {
    const m = idle()
    F(m, 1, fetch({ status: 'queued', place: 2, down: 0 }))
    expect(moving(m, 10001)).toBe(true); expect(moving(m, 10000 + MOVE_MS + 1)).toBe(false)
    F(m, 1, fetch())
    expect(moving(m, 90000)).toBe(true)
    fetched(m, new Map(), 1)
    outRead(m, [{ id: 'u', sent: 1, length: 2, speed: 5 }])
    expect(moving(m, 90000)).toBe(true)
    paint(m, 90000); outRead(m, [{ id: 'u', sent: 1, length: 2, speed: 0 }])
    expect(moving(m, 90001)).toBe(true); expect(moving(m, 99000)).toBe(false)
    outRead(m, [])
    expect(m.grains.size).toBe(0)
  })
  it('stopped: still, grey, dashed, the arrows gone', () => {
    const m = idle(); F(m, 1, fetch()); outRead(m, [{ id: 'u', sent: 1, length: 2, speed: 5 }])
    setState(m, 'stopped')
    expect(m.out).toEqual([])
    expect(moving(m, 10001)).toBe(false)
    const r = paint(m, 20000)
    expect(r.some(o => ['accent', 'hi', 'text'].includes(o.stroke) || ['accent', 'hi', 'text'].includes(o.fill))).toBe(false)
    expect(r.find(o => o.shape === 'path' && o.dash.length)).toBeTruthy()
    expect(grainsOf(r)).toHaveLength(0)
  })
})

describe('draw', () => {
  it('nobody and no search: this Mote alone', () => {
    const r = paint(newNet(BAND), 0)
    expect(rings(r)).toHaveLength(0)
    expect(r.filter(o => o.shape === 'square')).toHaveLength(2)
  })
  it('not signed in: the square is not the teal of a signed-in one', () => {
    const m = net(); setState(m, 'off')
    expect(paint(m, 99999).at(-1)).toMatchObject({ op: 'stroke', stroke: 'ctl' })
    setState(m, 'ready')
    expect(paint(m, 99999).at(-1)).toMatchObject({ stroke: 'lo' })
  })
  it('the ring of a search goes out once; still: never', () => {
    const m = net()
    expect(rings(paint(m, 800)).length).toBeGreaterThan(1)
    expect(rings(paint(m, 800, true))).toHaveLength(1)
    expect(rings(paint(m, RING_MS + 500))).toHaveLength(1)
  })
  it('a dot not yet reached by the ring is not drawn; three dots for an album', () => {
    const dots = r => r.filter(o => o.shape === 'arc' && o.op === 'fill' && o.fill !== 'bg')
    const m = net([person(1, { album: true, songs: 8 })])
    expect(dots(paint(m, 1))).toHaveLength(0)
    expect(paint(m, 9000).some(o => o.r === 2.3)).toBe(true)
  })
  it('the number beyond a hundred is the one word on the canvas, wide and small', () => {
    const list = crowd(130)
    expect(paint(net(list), 9000).filter(o => o.op === 'text').map(o => o.t)).toEqual(['+30'])
    expect(paint(net(list, SMALL), 9000).filter(o => o.op === 'text').map(o => o.t)).toEqual(['+30'])
    const m = net(list); setState(m, 'stopped'); expect(paint(m, 1).some(o => o.op === 'text')).toBe(true)
  })
  it('arrows to nobody, one a song, and the lit ones ringed', () => {
    const m = net(crowd(3))
    outRead(m, [{ id: 'a', sent: 1, length: 2, speed: 9 }, { id: 'b', sent: 1, length: 2, speed: 9 }])
    m.lit = new Set(['example\np1'])
    const r = paint(m, 9000)
    expect(r.filter(o => o.shape === 'path' && o.stroke === 'ctl')).toHaveLength(2)
    expect(r.filter(o => o.op === 'stroke' && o.stroke === 'hi')).toHaveLength(1)
    expect(grainsOf(r).length).toBeGreaterThan(0)
    setState(m, 'stopped'); expect(paint(m, 9000).some(o => o.stroke === 'dim')).toBe(true)
  })
  it('a sending line is as wide as its rate where motion is not wanted', () => {
    const m = net(crowd(2)); F(m, 1, fetch({ down: 800000 }))
    expect(paint(m, 20000, true).find(o => o.shape === 'path' && o.stroke === 'accent').width).toBe(3)
  })
  it('grains come oftener the faster it is', () => {
    expect(grainEvery(0)).toBe(1400)
    expect(grainEvery(1e9)).toBe(300)
    expect(grainEvery(1e6)).toBeLessThan(grainEvery(1e5))
  })
})

describe('pointing and keys', () => {
  const M = net(crowd(12, i => ({ finds: [i % 2 ? 1 : 2] })))
  it('the nearest dot within reach', () => {
    const p = M.order[4]
    expect(hit(M, p.x + 2, p.y, REACH, 9000)).toBe(p.key)
    expect(hit(M, -100, -100, REACH, 9000)).toBe(null)
  })
  it('round the clock, both ways, to the ends and around', () => {
    const first = neighbour(M, null, 'Home'); const last = neighbour(M, null, 'End')
    let k = first; const seen = new Set()
    for (let i = 0; i < 12; i++) { seen.add(k); k = neighbour(M, k, 'ArrowRight') }
    expect(seen.size).toBe(12); expect(k).toBe(first)
    expect(neighbour(M, first, 'ArrowLeft')).toBe(last)
    expect(neighbour(M, null, 'ArrowDown')).toBe(first)
    expect(neighbour(M, null, 'ArrowUp')).toBe(last)
  })
  it('other keys, and no dots: not the picture’s', () => {
    expect(neighbour(M, null, 'Tab')).toBe(null)
    expect(neighbour(net(), null, 'Home')).toBe(null)
  })
  it('a find lights who has it', () => expect(holders(M, 1).size).toBe(6))
})

describe('words', () => {
  const M = () => { const m = net([person(1, { free: false, line: 5, speed: 2048, title: 'Low Water', of: 8, has: 8 }), person(2, { songs: 3 }), person(3, { free: false }), person(4, { free: null, of: 8, has: 2 })]); m.listening = false; return m }
  it('who is pointed at', () => {
    const m = M()
    expect(textOf(say(m, 'example\np1').parts)).toBe('person-1 · Low Water, all 8 songs · in a line of 5 · says 2 KB/s')
    expect(textOf(say(m, 'example\np2').parts)).toBe('person-2 · Tide, and 2 more · can start now')
    expect(textOf(say(m, 'example\np3').parts)).toBe('person-3 · Tide · in a line')
    expect(textOf(say(m, 'example\np4').parts)).toBe('person-4 · Tide, 2 of 8 songs')
    F(m, 2, fetch())
    expect(textOf(say(m, 'example\np2').parts)).toContain('1.0 MB of 4.0 MB')
  })
  it('how the fetches and uploads stand, else what to do', () => {
    const m = M()
    expect(textOf(say(m).parts)).toBe('Point at a dot to see what they have. Press it to go to that find.')
    m.listening = true
    expect(textOf(say(m).parts)).toBe('Point at a dot to see what they have.')
    const empty = net(); empty.listening = true
    expect(textOf(say(empty).parts)).toBe('listening… Answers come one by one.')
    empty.listening = false; expect(textOf(say(empty).parts)).toBe('')
    fetched(m, new Map([['example\np1', fetch({ status: 'queued', place: 3 })], ['example\np2', fetch({ have: 12 * MB, length: 40 * MB })], ['example\np3', fetch({ status: 'asking' })], ['example\np4', fetch({ status: 'queued' })]]), 1)
    outRead(m, [{ id: 'u', sent: 2 * MB, length: 3, speed: 1 }])
    m.listening = false
    expect(textOf(say(m).parts)).toBe('person-1: in line, 3rd · from person-2: 12 MB of 40 MB · asked person-3 · person-4: in a line · to others: 1 song, 2.0 MB')
    expect(sentence(m, 58)).toBe('58 people answered, 1 can start now. In line at person-1, 3rd. Fetching from person-2. Asked person-3. In line at person-4. Sending 1 song to others.')
    setState(m, 'stopped')
    expect(say(m)).toEqual({ stopped: true, parts: [' · Nothing is asked and nothing is sent.'] })
    expect(sentence(m)).toBe('Networks are stopped. Nothing is asked and nothing is sent.')
  })
  it('the sentence does not change with answers or bytes while listening', () => {
    const m = M(); m.listening = true
    const was = sentence(m); answer(m, [person(8)], 5); F(m, 2, fetch())
    expect(sentence(m)).toBe(was)
    m.listening = false
    const fetching = sentence(m); F(m, 2, fetch({ have: 3 * MB }))
    expect(sentence(m)).toBe(fetching)
    expect(sentence(newNet(BAND))).toBe('')
    expect(sentence(net())).toBe('Nobody answered.')
    expect(sentence(net([person(1)]))).toBe('1 person answered, 1 can start now.')
  })
  it('a long name is cut', () => {
    expect(shortName('x'.repeat(100))).toHaveLength(40)
    expect(shortName('ab')).toBe('ab')
    expect([ordinal(1), ordinal(12), ordinal(23)]).toEqual(['1st', '12th', '23rd'])
  })
  it('under the small picture', () => {
    const m = M(); const k = 'example\np1'
    expect(loaderWords(m, k)).toEqual({ head: 'asking', detail: 'from person-1' })
    F(m, 1, fetch())
    expect(loaderWords(m, k)).toEqual({ head: 'fetching', detail: 'from person-1 · 1.0 MB of 4.0 MB · 98 KB/s' })
    F(m, 1, fetch({ status: 'queued', place: 2 }))
    expect(loaderWords(m, k)).toEqual({ head: 'in a line', detail: 'from person-1 · 2nd' })
    expect(loaderWords(m, 'gone')).toEqual({ head: 'asking', detail: '' })
    setState(m, 'stopped')
    expect(loaderWords(m, k)).toEqual({ head: 'stopped', detail: 'Nothing is asked and nothing is sent.' })
  })
})
