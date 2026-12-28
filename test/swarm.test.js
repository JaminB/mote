import { describe, it, expect } from 'vitest'
import {
  checkSwarm, wireIds, fromWires, fromCount, sampleOf, motesNow, countHold, swarmHold, GAP_MS, MAX_COUNT, follow, angleOf, quietBand, radiusOf, grainEvery, swarmSize, swarmShown, newSwarm, step, draw,
  RING, MOTE_ARC, QUIET_AFTER, MAX_PEERS, MAX_REACHING, MAX_LINES, MAX_GRAINS, OUT_MS, IN_MS, MOVE_MS, STALE_MS
} from '../js/swarm.js'
import { moteWatch } from '../js/stages.js'

const MB = 1048576
const s = (p = [], q = [], o = {}) => ({ n: p.length, p, q, mote: null, mark: null, down: 0, moteAt: null, ...o })
/** Samples a second apart from 0. -> the model */
const run = (samples, M = newSwarm(), from = 0) => { samples.forEach((x, i) => step(M, x, from + i * 1000)); return M }

describe('checkSwarm', () => {
  it('reads what the bridge sends', () => {
    expect(checkSwarm({ n: 41, p: [[2779096485, 1900544], [91822, 0]], q: [3318208471], mote: 524288 })).toEqual({ n: 41, p: [[2779096485, 1900544], [91822, 0]], q: [3318208471], mote: 524288 })
    expect(checkSwarm({ n: 0, p: [], q: [], mote: null })).toEqual({ n: 0, p: [], q: [], mote: null })
  })
  it('refuses another shape', () => {
    for (const x of [undefined, null, 7, 'swarm', [], {}, { p: [] }, { q: [] }, { p: {}, q: [] }, { p: [], q: 'x' }]) expect(checkSwarm(x)).toBeNull()
  })
  it('drops what is not an id or a byte count', () => {
    const p = [[-1, 5], [1.5, 5], ['7', 5], [2 ** 32, 5], [8, -1], [9, NaN], [10, '5'], 11, null, [12], [13, 4]]
    expect(checkSwarm({ n: -3, p, q: [null, -1, 'x', 14, {}, 2.5], mote: -9 })).toEqual({ n: 1, p: [[13, 4]], q: [14], mote: null })
  })
  it('keeps an id once, a connected peer over a connecting one', () => {
    expect(checkSwarm({ n: 1, p: [[5, 10], [5, 20]], q: [5, 6, 6], mote: 0 })).toEqual({ n: 1, p: [[5, 10]], q: [6], mote: 0 })
  })
  it('cuts long lists and keeps the count', () => {
    const r = checkSwarm({ n: 900, p: Array.from({ length: 900 }, (_, i) => [i, i]), q: Array.from({ length: 99 }, (_, i) => 5000 + i) })
    expect([r.p.length, r.q.length, r.n]).toEqual([MAX_PEERS, MAX_REACHING, 900])
  })
})

describe('fromWires', () => {
  it('numbers connections as first seen and never looks at who they are', () => {
    const wire = downloaded => Object.defineProperties({ downloaded }, Object.fromEntries(['remoteAddress', 'peerId', 'peerIdBuffer', 'addr', '_debugId'].map(k => [k, { get () { throw new Error('read ' + k) } }])))
    const [a, b, c] = [wire(5), wire(0), wire(9)]; const idOf = wireIds()
    expect(fromWires([a, b], idOf)).toEqual({ n: 2, p: [[1, 5], [2, 0]], q: [], mote: null })
    expect(fromWires([c, b], idOf).p).toEqual([[3, 9], [2, 0]]) // a left; b keeps its number
  })
  it('takes nothing from a closed connection, a hostile list or past the cap', () => {
    const idOf = wireIds()
    expect(fromWires([{ downloaded: 1, destroyed: true }, null, 5, { downloaded: 'x' }], idOf)).toEqual({ n: 1, p: [[1, 0]], q: [], mote: null })
    expect(fromWires(undefined, idOf).n).toBe(0)
    expect(fromWires(Array.from({ length: 400 }, () => ({ downloaded: 0 })), idOf).p).toHaveLength(MAX_PEERS)
  })
})

describe('fromCount and sampleOf', () => {
  it('makes as many dots as peers, the k-th the same whatever the count', () => {
    expect(fromCount(3).p).toEqual([[1, 0], [2, 0], [3, 0]])
    expect(fromCount(2).p).toEqual(fromCount(3).p.slice(0, 2))
    expect(fromCount(1000).p).toHaveLength(MAX_PEERS); expect(fromCount(1000).n).toBe(1000)
    for (const x of [0, -1, NaN, null, undefined, '4']) expect(fromCount(x).p).toEqual([])
  })
  it('knows nothing without the bridge\'s entry', () => {
    expect(sampleOf()).toEqual({ n: 0, p: [], q: [], mote: null, mark: null, down: 0, moteAt: null })
    expect(sampleOf({ live: null, peers: 9, motes: { attached: true, bytes: 5 }, at: 1 }).mote).toBeNull()
  })
  it('takes the bridge\'s swarm when the key is there, else the count and /state\'s Motes', () => {
    const swarm = { n: 1, p: [[7, 3]], q: [], mote: 4 }
    expect(sampleOf({ live: { peers: 9, down: 5, swarm }, peers: 9, motes: { attached: true, bytes: 99 }, at: 1, mark: 'by' })).toEqual({ ...swarm, mark: 'by', down: 5, moteAt: null })
    for (const bad of [undefined, null, 'x', { p: 1 }]) {
      const r = sampleOf({ live: { down: 5, swarm: bad }, peers: 2, motes: { attached: true, bytes: 99 }, at: 1234 })
      expect([r.p.length, r.mote, r.moteAt, r.down]).toEqual([2, 99, 1234, 5])
    }
    expect(sampleOf({ live: { down: 'x' }, motes: { attached: false, bytes: 99 } })).toMatchObject({ mote: null, down: 0 })
    expect(sampleOf({ live: {}, motes: { attached: true, bytes: 'x' } }).mote).toBeNull()
  })
})

describe('swarmHold', () => {
  it('stands in for a `swarm` that is missing for a moment, and changes only with a new message', () => {
    const hold = swarmHold(); const a = { n: 1, p: [], q: [], mote: null }; const b = { ...a, n: 2 }
    const m1 = { swarm: a }; const m2 = {}; const m3 = {}; const m4 = {}
    expect(hold('h', m1, 0)).toBe(a)
    expect(hold('h', m2, 1000)).toBe(a)
    expect(hold('x', m2, 1000)).toBeUndefined() // another torrent
    expect(hold('h', m2, GAP_MS + 5000)).toBe(a) // the same message, looked at later
    expect(hold('h', m3, GAP_MS)).toBeUndefined()
    expect(hold('h', m4, GAP_MS + 1)).toBeUndefined()
    expect(hold('h', { swarm: b }, 9000)).toBe(b)
    expect(hold('h', null, 9001)).toBeUndefined() // the stream is lost
    expect(hold('h', { swarm: null }, 9500)).toBeNull()
  })
  it('knows nothing of a bridge that never sends it', () => {
    const hold = swarmHold()
    for (let t = 0; t < 5; t++) expect(hold('h', {}, t * 1000)).toBeUndefined()
  })
})

describe('the count in the words', () => {
  it('never names more peers than a torrent can have', () => {
    expect(MAX_COUNT).toBe(9999)
    expect(checkSwarm({ n: 1e9, p: [[1, 0]], q: [] }).n).toBe(9999)
    expect(checkSwarm({ n: 300, p: [[1, 0]], q: [] }).n).toBe(300)
    expect(fromCount(1e9).n).toBe(9999)
    expect(countHold()('a', {}, 1e9)).toBe(9999)
  })
  it('is held while the stream is lost, per torrent, as the picture is', () => {
    const hold = countHold()
    expect(hold('a', null, 5)).toBe(5) // nothing known yet
    expect(hold('a', {}, 4)).toBe(4)
    expect(hold('a', null, 5)).toBe(4) // the raw count holds the link to the Motes
    expect(hold('b', null, 5)).toBe(5)
    expect(hold('a', null, 0)).toBe(0) // a torrent object made anew knows of none
    expect(hold('a', {}, 7)).toBe(7)
    expect(hold('a', null, 9)).toBe(7)
  })
})

describe('motesNow', () => {
  it('goes by the newest thing the bridge said, one count in both', () => {
    const st = { attached: true, pieces: 3, bytes: 300 }
    expect(motesNow({ n: 4, p: [], q: [], mote: 500 }, st)).toEqual({ attached: true, pieces: 500, bytes: 500, peers: 4, live: true })
    expect(motesNow({ n: 4, p: [], q: [], mote: null }, st)).toMatchObject({ attached: false, pieces: 0, peers: 4 })
    expect(motesNow(undefined, st)).toEqual({ attached: true, pieces: 300, bytes: 300, peers: null, live: false })
    expect(motesNow('x', { attached: true, pieces: 3 }).pieces).toBe(3)
    expect(motesNow(undefined, { ...st, used: 0, of: 0, why: null }).apart).toBe(true)
    expect(motesNow(undefined, { ...st, used: 'x' }).apart).toBeUndefined()
    for (const x of [null, undefined, 5]) expect(motesNow(undefined, x)).toBeNull()
  })
  it('never makes a Mote seem to send by going from one source to the other', () => {
    const giving = moteWatch()
    expect(giving('h', motesNow(undefined, { attached: true, pieces: 3, bytes: 300 }), 0)).toBe(false)
    expect(giving('h', motesNow({ p: [], q: [], n: 0, mote: 300 }, null), 1000)).toBe(false)
    expect(giving('h', motesNow({ p: [], q: [], n: 0, mote: 301 }, null), 2000)).toBe(true)
    const other = moteWatch() // `swarm` counts the whole run, `/state` since the Mote joined
    other('h', motesNow(undefined, { attached: true, pieces: 3, bytes: 300 }), 0)
    expect(other('h', motesNow({ p: [], q: [], n: 0, mote: 9000 }, null), 1000)).toBe(false)
  })
})

describe('where a node stands', () => {
  it('gives an id one angle, never in the Motes\' place, evenly over the circle', () => {
    const top = -Math.PI / 2; const bins = Array(12).fill(0)
    for (let i = 0; i < 10000; i++) {
      const id = Math.imul(i, 2654435761) >>> 0; const a = angleOf(id)
      expect(a).toBe(angleOf(id))
      expect(a - top).toBeGreaterThanOrEqual(MOTE_ARC); expect(a - top).toBeLessThanOrEqual(2 * Math.PI - MOTE_ARC)
      bins[Math.floor((a - top) / (2 * Math.PI) * 12)]++
    }
    for (const b of bins.slice(1, -1)) { expect(b).toBeGreaterThan(720); expect(b).toBeLessThan(980) }
    const few = new Set(fromCount(40).p.map(([id]) => Math.floor((angleOf(id) - top) / (2 * Math.PI) * 6))); expect(few.size).toBe(6) // small ids spread too
    expect(angleOf('mote')).toBe(top)
  })
  it('has three places, and a band only past 24 waiting peers', () => {
    expect(radiusOf({ id: 5, state: 'sending' }, 200)).toBe(RING.sending)
    expect(radiusOf({ id: 5, state: 'reaching' }, 200)).toBe(RING.reaching)
    expect(radiusOf({ id: 5, state: 'quiet' })).toBe(RING.quiet)
    expect(radiusOf({ id: 5, state: 'quiet' }, 24)).toBe(RING.quiet)
    expect(radiusOf({ id: 'mote', state: 'sending' }, 200)).toBe(RING.sending)
    expect(radiusOf({ id: 'mote', state: 'quiet' }, 200)).toBe(RING.quiet)
    expect([0, 24].map(quietBand)).toEqual([0, 0]); expect(quietBand(100)).toBeGreaterThan(0); expect(quietBand(1e6)).toBe(0.2)
    for (let id = 0; id < 500; id++) expect(Math.abs(radiusOf({ id, state: 'quiet' }, 256) - RING.quiet)).toBeLessThanOrEqual(0.1)
  })
})

describe('step', () => {
  const st = (M, id) => M.nodes.get(id)?.state
  it('makes a sender in the sample its bytes grew, and lets it go after exactly 3 without', () => {
    const M = run([s([[1, 500]])]); expect(st(M, 1)).toBe('quiet') // bytes from before are not bytes now
    step(M, s([[1, 900]]), 1000); expect(st(M, 1)).toBe('sending'); expect(M.nodes.get(1).rate).toBe(200)
    for (let i = 1; i < QUIET_AFTER; i++) { step(M, s([[1, 900]]), 1000 + i * 1000); expect(st(M, 1)).toBe('sending') }
    step(M, s([[1, 900]]), 1000 + QUIET_AFTER * 1000); expect(st(M, 1)).toBe('quiet'); expect(M.lines).toEqual([]); expect(M.arriving).toBe(false)
  })
  it('keeps the angle of a peer being reached that turns live, and of one reached again', () => {
    const M = run([s([], [77])]); const { cos, sin } = M.nodes.get(77); expect(st(M, 77)).toBe('reaching')
    step(M, s([[77, 0]]), 1000); expect(st(M, 77)).toBe('quiet'); expect([M.nodes.get(77).cos, M.nodes.get(77).sin]).toEqual([cos, sin])
    step(M, s([[77, 5]]), 2000); step(M, s([], [77]), 3000); expect(st(M, 77)).toBe('reaching'); expect(M.lines).toEqual([])
    expect(run([s([[4, 0]], [4])]).nodes.size).toBe(1)
  })
  it('fades a peer that left, then forgets it; one that comes back is the same node', () => {
    const M = run([s([[1, 0], [2, 0]]), s([[1, 0]])]); expect(M.nodes.get(2).gone).toBe(1000)
    step(M, s([[1, 0], [2, 0]]), 1200); expect(M.nodes.get(2).gone).toBeNull()
    step(M, s([[1, 0]]), 2000); step(M, s([[1, 0]]), 2000 + OUT_MS); expect(M.nodes.has(2)).toBe(false)
  })
  it('never has a negative rate when a new run counts from nothing', () => {
    const M = run([s([[1, 5000]]), s([[1, 10]])]); expect(M.nodes.get(1).rate).toBe(0); expect(st(M, 1)).toBe('quiet')
    step(M, s([[1, 30]]), 2000); expect(st(M, 1)).toBe('sending')
  })
  it('starts a move from where the node is', () => {
    const M = run([s([[1, 0]]), s([[1, 9]])]); const n = M.nodes.get(1); expect([n.r0, n.r1, n.t0]).toEqual([RING.quiet, RING.sending, 1000])
    step(M, s([], [1]), 1100); expect(n.r1).toBe(RING.reaching); expect(n.r0).toBeLessThan(RING.quiet); expect(n.r0).toBeGreaterThan(RING.sending)
  })
  it('puts the diamond where the mark beside the words says, never by itself', () => {
    const at = (mark, mote) => s([], [], { mark, mote })
    const M = run([at(null, 5)]); expect(M.nodes.size).toBe(0) // no mark: no diamond
    step(M, at('by', 5), 1000); const n = M.nodes.get('mote'); expect(n.state).toBe('quiet')
    step(M, at('by', 9), 2000); expect(n.state).toBe('quiet')
    follow(M, 'giving', 2250); expect(n.state).toBe('sending'); expect(M.lines).toEqual([n]); expect(n.r1).toBe(RING.sending) // between two samples too
    for (let i = 0; i < 6; i++) step(M, at('giving', 9), 3000 + i * 1000)
    expect(n.state).toBe('sending'); expect(M.arriving).toBe(false) // the words still name it; the square says nothing arrives
    step(M, at('by', null), 9000); expect([n.state, n.bytes]).toEqual(['quiet', 9])
    step(M, at(null, null), 10000); expect(n.gone).toBe(10000)
  })
  it('takes the Motes\' bytes as new only when they were read again', () => {
    const at = (mote, moteAt) => s([], [], { mote, moteAt, mark: 'giving' })
    const M = run([at(100, 0), at(100, 0), at(4 * MB + 100, 4000)]); const n = M.nodes.get('mote')
    expect(n.state).toBe('sending'); expect(n.rate).toBe(MB / 2) // 4 MiB in the 4 s between readings, smoothed
    for (let i = 0; i < 9; i++) step(M, at(4 * MB + 100, 4000), 3000 + i * 1000)
    expect([n.state, n.idle]).toEqual(['sending', 0]) // the same reading says nothing new
    for (let i = 1; i <= QUIET_AFTER; i++) step(M, at(4 * MB + 100, 4000 + i * 4000), 20000 + i * 1000)
    expect(n.idle).toBe(QUIET_AFTER)
    const F = run([s([], [], { mote: 0, mark: 'by' }), s([], [], { mote: 10, mark: 'giving' })]); expect(F.nodes.get('mote').idle).toBe(0) // and with every sample from a bridge that sends it
  })
  it('counts something as arriving from the torrent\'s own rate too (all an older bridge says)', () => {
    expect(run([s([[1, 0]], [], { down: 5 })]).arriving).toBe(true)
    expect(run([s([[1, 0]])]).arriving).toBe(false)
  })
  it('knows when there is anybody to place', () => {
    const M = run([s()]); expect(M.since).toBeNull()
    step(M, s([[1, 0]]), 1000); expect([M.since, M.left]).toEqual([1000, null])
    step(M, s(), 2000); expect([M.since, M.left]).toEqual([1000, 2000])
    step(M, s(), 3000); expect([M.since, M.nodes.size]).toEqual([null, 0])
  })
  it('draws lines for the fastest only', () => {
    const p = k => Array.from({ length: 60 }, (_, i) => [i + 1, k * (i + 1) * 100])
    const M = run([s(p(0)), s(p(1))]); expect(M.lines).toHaveLength(MAX_LINES); expect(M.lines[0].id).toBe(60)
  })
})

describe('grainEvery', () => {
  it('is 1400 ms at nothing, 300 from 16 MiB/s, and falls between', () => {
    expect([0, NaN, undefined, -5, 1000].map(grainEvery)).toEqual([1400, 1400, 1400, 1400, 1400])
    expect(grainEvery(16 * MB)).toBeCloseTo(300, 6); expect(grainEvery(1e12)).toBe(300)
    let last = 1401; for (const r of [16384, 65536, MB / 4, MB, 4 * MB, 16 * MB]) { expect(grainEvery(r)).toBeLessThan(last); last = grainEvery(r) }
  })
})

describe('swarmSize', () => {
  it('fits the stage, and gives way to the words', () => {
    expect(swarmSize(1280, 590)).toBe(224)
    expect(swarmSize(390, 700)).toBe(192)
    expect(swarmSize(844, 260)).toBe(0)
    expect(swarmSize(1920, 950)).toBe(320)
    expect(swarmSize(1280, 426)).toBe(112); expect(swarmSize(1280, 425)).toBe(0)
    for (let w = 0; w < 2200; w += 37) for (let h = 0; h < 1300; h += 41) { const d = swarmSize(w, h); expect(d % 2).toBe(0); if (d) { expect(d).toBeLessThanOrEqual(h - 314); expect(d).toBeLessThanOrEqual(w - 48) } }
  })
})

describe('swarmShown', () => {
  const base = { on: true, kind: 'video', size: 224 }
  it('is there while a video loads from the network', () => {
    expect(swarmShown(base)).toEqual({ picture: true, link: 'hide peers' })
    expect(swarmShown({ ...base, on: false })).toEqual({ picture: false, link: 'show peers' })
  })
  it('is not there, nor its switch, for anything else', () => {
    for (const x of [{ local: true }, { compact: true }, { size: 0 }, { done: true }, { kind: 'image' }, { kind: 'text' }]) {
      for (const on of [true, false]) expect(swarmShown({ ...base, ...x, on })).toEqual({ picture: false, link: '' })
    }
    expect(swarmShown().picture).toBe(false)
  })
})

/* a 2d context that keeps what was drawn */
const C = { line: 'line', ctl: 'ctl', text: 'text', dim: 'dim', faint: 'faint', accent: 'accent', hi: 'hi', lo: 'lo', back: 'back' }
function paint (M, now, { D = 200, still = false } = {}) {
  const out = []; let path = null
  const put = op => out.push({ op, ...path, fill: ctx.fillStyle, stroke: ctx.strokeStyle, alpha: ctx.globalAlpha, width: ctx.lineWidth })
  const ctx = {
    clearRect () {}, beginPath () { path = { shape: 'path', pts: [] } }, closePath () { path.shape = 'diamond' },
    arc (x, y, r) { path = { shape: 'arc', x, y, r } }, moveTo (x, y) { path.pts.push([x, y]) }, lineTo (x, y) { path.pts.push([x, y]) },
    fill () { put('fill') }, stroke () { put('stroke') },
    fillRect (x, y, w, h) { path = { shape: 'square', x, y, w, h }; put('fill') }, strokeRect (x, y, w, h) { path = { shape: 'square', x, y, w, h }; put('stroke') }
  }
  draw(ctx, M, now, D, C, still)
  const is = f => out.filter(f)
  return {
    all: out,
    guides: is(o => o.stroke === 'line' && o.shape === 'arc' && o.op === 'stroke'),
    lines: is(o => o.shape === 'path' && o.op === 'stroke'),
    rings: is(o => o.shape === 'arc' && o.op === 'stroke' && o.stroke === 'ctl'),
    dots: is(o => o.shape === 'arc' && o.op === 'fill' && ((o.fill === 'faint') || o.r > 2)),
    grains: is(o => o.shape === 'arc' && o.op === 'fill' && o.fill !== 'faint' && o.r < 2),
    diamond: is(o => o.shape === 'diamond'),
    square: is(o => o.shape === 'square')
  }
}

describe('draw: nothing that no data stands for', () => {
  it('nobody known: one hollow square', () => {
    const r = paint(run([s()]), 500); expect(r.all).toHaveLength(1); expect(r.square[0]).toMatchObject({ op: 'stroke', stroke: 'ctl' })
  })
  it('a dot for each waiting peer, a ring for each being reached, no line', () => {
    const r = paint(run([s([[1, 0], [2, 7], [3, 0]], [4, 5])]), 900)
    expect([r.dots.length, r.rings.length, r.lines.length, r.grains.length, r.guides.length]).toEqual([3, 2, 0, 0, 2]); expect(r.square[0].op).toBe('stroke')
  })
  it('a line and grains only for a peer whose bytes grow', () => {
    const M = run([s([[1, 0], [2, 0]]), s([[1, 2 * MB], [2, 0]])]); let most = 0
    for (let t = 1000; t < 2000; t += 33) { const r = paint(M, t); expect(r.lines).toHaveLength(1); most = Math.max(most, r.grains.length); expect(r.square[0]).toMatchObject({ op: 'fill', fill: 'accent' }) }
    expect(most).toBeGreaterThan(0); expect(most).toBeLessThanOrEqual(MAX_GRAINS)
    // the next sample brought nothing: grains on the way arrive, none leaves
    step(M, s([[1, 2 * MB], [2, 0]]), 2000)
    for (let t = 2000; t < 2900; t += 33) paint(M, t)
    expect(paint(M, 2930).grains).toHaveLength(0)
  })
  it('no grain leaves once samples stop coming', () => {
    const M = run([s([[1, 0]]), s([[1, 9 * MB]])])
    for (let t = 1000; t < 1000 + STALE_MS + 1000; t += 33) paint(M, t)
    expect(paint(M, 1000 + STALE_MS + 1000).grains).toHaveLength(0)
  })
  it('lets grains fall inward along their own line', () => {
    const M = run([s([[1, 0]]), s([[1, 9 * MB]])]); const far = o => Math.hypot(o.x - 100, o.y - 100); let t = 1000 + MOVE_MS
    while (!paint(M, t).grains.length) t += 10
    const a = far(paint(M, t).grains[0]); const b = far(paint(M, t + 400).grains[0]); expect(b).toBeLessThan(a)
  })
  it('the Motes: hollow while they hold part, filled with a teal line while they send', () => {
    const by = paint(run([s([], [], { mote: 5, mark: 'by' })]), 900); expect(by.lines).toHaveLength(0); expect(by.diamond.map(o => [o.op, o.fill, o.stroke])).toEqual([['fill', 'back', 'line'], ['stroke', 'back', 'lo']])
    const M = run([s([], [], { mote: 5, mark: 'by' }), s([], [], { mote: 5 * MB, mark: 'giving' })]); const r = paint(M, 1700)
    expect(r.diamond.map(o => [o.op, o.fill])).toEqual([['fill', 'accent']]); expect(r.lines[0].stroke).toBe('lo'); expect(r.grains[0].fill).toBe('hi')
    expect(r.diamond[0].pts[0][0]).toBeCloseTo(100, 6) // straight up
  })
  it('fades in and out, and draws nothing of a peer that is gone', () => {
    const M = run([s([[1, 0]])]); expect(paint(M, 0).dots).toHaveLength(0); expect(paint(M, IN_MS / 2).dots[0].alpha).toBeLessThan(paint(M, IN_MS).dots[0].alpha)
    step(M, s(), 1000); expect(paint(M, 1000 + OUT_MS / 2).dots).toHaveLength(1); expect(paint(M, 1000 + OUT_MS).all).toHaveLength(1)
  })
  it('makes many waiting peers dust and many senders small', () => {
    const p = (n, k) => Array.from({ length: n }, (_, i) => [i + 1, k])
    expect(paint(run([s(p(200, 0))]), 900).dots.every(o => o.r === 1.3)).toBe(true)
    const M = run([s(p(20, 0)), s(p(20, 9999))]); expect(Math.max(...paint(M, 1700).dots.map(o => o.r))).toBeLessThan(3.1)
  })
  it('with reduced motion: everything in place at once, no grain, a line\'s width its rate', () => {
    const M = run([s([[1, 0], [2, 0], [3, 0]]), s([[1, 9 * MB], [2, MB]])]); const r = paint(M, 1000, { still: true })
    expect([r.grains.length, r.dots.length, r.guides.length]).toEqual([0, 2, 2]); expect(r.lines[0].width).toBeGreaterThan(r.lines[1].width)
    const far = Math.hypot(r.dots[0].x - 100, r.dots[0].y - 100); expect(far).toBeCloseTo(RING.sending * 95, 6)
    step(M, s(), 2000); expect(paint(M, 2000, { still: true }).all).toHaveLength(1)
  })
})
