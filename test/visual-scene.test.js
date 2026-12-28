import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { BANDS, calm, newCalm, steady } from '../js/spectrum.js'
import { PLAIN, stronger } from '../js/palette.js'
import { COLORS, FROM, parseScene } from '../js/visual-def.js'
import { FADE, SWEPT, pacesOf, sceneDraw } from '../js/visual-scene.js'
import { FLASH_AREA, cover, flashing, gridCanvas } from './flash.js'

const song = { key: 'x', title: 'Low Tide Radio', artist: 'Halden Row', album: 'Paper Lanterns', art: null, pal: PLAIN }
const all = v => Array(BANDS).fill(v)
const square = hz => t => ({ bands: all(Math.floor(t * hz * 2) % 2 ? 0 : 1), wave: [] })
const noise = () => { let x = 7; return () => ({ bands: all(0).map(() => (x = Math.imul(x, 48271) >>> 1) % 1000 / 1000), wave: [] }) }
const defOf = layers => { const { def, errors } = parseScene({ mote: 'visual', id: 'x', name: 'x', layers }); expect(errors).toEqual([]); return def }
const go = (from, by, base = 0, step = 0) => ({ base, step, from, by })
const stripes = (color, x, more) => ({ shape: 'rect', color, repeat: 64, x, y: 0, w: 1 / 128, h: 1, ...more })
const veil = (color, strength, more) => ({ shape: 'rect', color, x: 0, y: 0, w: 1, h: 1, strength, ...more })
const black = cover((x, y) => (Math.floor(x) + Math.floor(y)) % 2 ? [255, 255, 255] : [0, 0, 0])

// what a stranger could write to make it flash
const HOSTILE = {
  'stripes that shift with the bass': [stripes('ink', go('bass', 1, 0, 1 / 64))],
  'stripes that shift with the beat': [stripes('ink', go('beat', 0.5, 0, 1 / 64))],
  'stripes that shift with time, four times over': [1, 2, 3, 4].map(n => stripes(n % 2 ? 'ink' : 'bg', go('time', n, -0.5, 1 / 64))),
  'one bar to and fro with the beat': [{ shape: 'bar', color: 'ink', x: go('beat', 0.3, 0.3), y: 1, w: 0.02, h: 1 }],
  'the whole stage by its strength': [veil('ink', go('level', 1))],
  'the whole stage by the beat, twice': [veil('ink', go('beat', 1)), veil('bg', go('beat', -1, 1), { h: 0.5 })],
  'rings that breathe': [{ shape: 'ring', color: 'b', repeat: 64, x: 0.5, y: 0.5, r: go('beat', 0.3, 0, 0.012), width: 0.006 }],
  'rings by their width': [{ shape: 'ring', color: 'ink', repeat: 32, x: 0.5, y: 0.5, r: { base: 0, step: 0.02 }, width: go('level', 0.02) }],
  'a over something light': [veil('b', 1), stripes('a', go('bass', 1, 0, 1 / 64))],
  'the ground over something light': [veil('ink', 1), veil('bg', 1, { h: go('level', 1) })],
  'a under shutters': [veil('a', go('level', 1)), stripes('ink', go('treble', 0.3, 0, 1 / 64))],
  'over the cover': [{ shape: 'cover', x: 0.5, y: 0.5, size: 1 }, stripes('a', go('band', 0.2, 0, 1 / 64))],
  'discs that jump about': [{ shape: 'disc', color: 'ink', repeat: 24, x: go('band', 1, 0, 0.02), y: go('beat', 1, 0, 0.02), r: 0.1 }],
  'a fan of lines': [{ shape: 'line', color: 'ink', repeat: 40, x: 0.5, y: 0.5, x2: go('mid', 2, -1, 0.05), y2: go('beat', 1), width: go('level', 0.05, 0.01) }],
  'words that run': [1, 2, 3].map(n => ({ shape: 'text', field: 'title', color: 'ink', size: 0.3, x: go('beat', n / 4), y: n / 3 })),
  'many small ones at once': Array.from({ length: 10 }, (_, n) => ({ shape: 'rect', color: 'ink', x: n / 10, y: 0.1, w: 0.05, h: go('level', 0.2) }))
}
// scenes put together by chance
function chance (seed) {
  let x = seed; const any = n => (x = Math.imul(x, 48271) >>> 1) % n
  const val = (lo, hi) => { const n = () => lo + (hi - lo) * any(1000) / 1000; return any(3) ? { base: n(), step: any(2) ? n() / 20 : 0, from: FROM[any(FROM.length)], by: n() * 2 - lo } : n() }
  return Array.from({ length: 5 }, () => {
    const shape = ['ring', 'disc', 'rect', 'bar', 'line'][any(5)]
    const l = { shape, color: COLORS[any(4)], repeat: 1 + any(40), x: val(0, 1), y: val(0, 1), strength: val(0.4, 1) }
    if (shape === 'line') return { ...l, x2: val(0, 1), y2: val(0, 1), width: val(0.002, 0.05) }
    if (shape === 'rect' || shape === 'bar') return { ...l, w: val(0.01, 0.4), h: val(0.01, 0.6) }
    return { ...l, r: val(0.01, 0.4), ...(shape === 'ring' ? { width: val(0.002, 0.06) } : {}) }
  })
}

describe('no scene flashes, whoever wrote it', () => {
  const sounds = () => [square(2.5), square(6), noise()]
  for (const [name, layers] of Object.entries(HOSTILE)) {
    it(name, () => {
      const draw = sceneDraw(defOf(layers)); const on = { ...song, art: black }
      for (const sound of sounds()) expect(flashing(draw, sound, { song: on, seconds: 3 })).toBeLessThan(FLASH_AREA)
      const more = { ...on, pal: stronger(PLAIN) }
      expect(flashing((c, w, h, f, ...rest) => draw(c, w, h, steady(f), ...rest), square(3.1), { song: more, seconds: 3 })).toBeLessThan(FLASH_AREA)
    }, 60000)
  }
  // those that are accepted: many of these paint too much
  const lucky = Array.from({ length: 200 }, (_, k) => k + 1).filter(seed => parseScene({ mote: 'visual', id: 'x', name: 'x', layers: chance(seed * 7919) }).def).slice(0, 12)
  it('enough of them are left', () => { expect(lucky).toHaveLength(12) })
  for (const seed of lucky) {
    it('one put together by chance, number ' + seed, () => {
      const draw = sceneDraw(defOf(chance(seed * 7919)))
      for (const sound of [square(2.5), noise()]) expect(flashing(draw, sound, { song, seconds: 2.5 })).toBeLessThan(FLASH_AREA)
    }, 60000)
  }
  it('on a large stage neither', () => {
    for (const name of ['stripes that shift with the beat', 'rings that breathe']) expect(flashing(sceneDraw(defOf(HOSTILE[name])), square(3.1), { song, w: 1920, h: 860, seconds: 3 })).toBeLessThan(FLASH_AREA)
  }, 60000)
  it('the slow values alone would not do: these stripes flash with them', () => {
    const naive = (c, w, h, f) => {
      c.fillStyle = PLAIN.bg; c.fillRect(0, 0, w, h); c.fillStyle = PLAIN.ink
      for (let i = 0; i < 64; i++) c.fillRect((i / 64 + f.slow.beat * 0.5) * w, 0, w / 128, h)
    }
    expect(flashing(naive, square(2.5), { song, seconds: 4 })).toBeGreaterThan(FLASH_AREA)
  }, 60000)
})

// draws `n` frames after each other, a sound of this loudness. -> what the last one drew
function played (layers, { loud = 1, n = 60, dt = 1 / 60, w = 1280, h = 488, on = song, s = {}, k = newCalm(), t = 0 } = {}) {
  const c = gridCanvas(w, h); const draw = sceneDraw(defOf(layers)); let f
  for (let i = 0; i < n; i++) { c.calls.length = 0; f = calm(k, { bands: all(loud), wave: [] }, dt); draw(c, w, h, f, t += dt, s, on) }
  return { calls: c.calls.slice(1), f, c }
}

describe('how fast a layer may be', () => {
  it('the first layers in a and bg, and thin ones, follow at once; the rest does not', () => {
    const r = color => ({ shape: 'disc', color, x: 0.5, y: 0.5, r: go('level', 0.4) })
    const tiny = { shape: 'rect', color: 'ink', x: 0.1, y: 0.1, w: 0.02, h: go('level', 0.2) }
    expect(pacesOf(defOf([r('a'), r('bg'), tiny, r('b'), r('a'), veil('ink', 0.5)]))).toEqual(['at once', 'at once', 'at once', 'slowly', 'slowly', 'still'])
    expect(pacesOf(defOf([{ shape: 'text', field: 'title', color: 'ink', size: 0.1, x: go('time', 0.1), y: 0.5 }, { shape: 'cover', x: 0.5, y: 0.5, size: 0.4 }]))).toEqual(['slowly', 'still'])
    const radius = (color, n) => played([r(color)], { n, k: (k => { calm(k, { bands: all(0) }, 0.1); return k })(newCalm()) }).calls[0][2]
    expect(radius('a', 12)).toBeGreaterThan(0.4 * 488 * 0.9)
    expect(radius('b', 12)).toBeLessThan(0.4 * 488 * 0.2)
    expect(radius('b', 400)).toBeGreaterThan(0.4 * 488 * 0.9) // it gets there
  })
  it('with more contrast a is as any other', () => {
    const layers = [{ shape: 'disc', color: 'a', x: 0.5, y: 0.5, r: go('level', 0.4) }]
    const r = pal => { const k = newCalm(); calm(k, { bands: all(0) }, 0.1); return played(layers, { n: 10, k, on: { ...song, pal } }).calls[0][2] }
    expect(r(stronger(PLAIN))).toBeLessThan(r(PLAIN) / 2)
  })
  it('strength changes over seconds, and what sweeps is held to its share of each second', () => {
    const c = gridCanvas(1280, 488); const draw = sceneDraw(defOf([stripes('ink', go('level', 0.5, 0, 1 / 128)), veil('b', go('level', 1), { h: 0.1 })])); const s = {}; const k = newCalm(); let last = null
    for (let i = 0; i < 120; i++) {
      draw(c, 1280, 488, calm(k, { bands: all(i ? 1 : 0), wave: [] }, 1 / 60), i / 60, s, song)
      const now = s.shown[0].map(v => v.x)
      if (last) expect(Math.abs(now[5] - last.x) * 1280 * 488 * 2 * 60, 'each of 64 stripes has two edges').toBeLessThanOrEqual(SWEPT / 60 * 1.0001)
      const strong = s.shown[1][0].strength
      if (last) expect(strong - last.strong).toBeLessThanOrEqual(FADE / 60 + 1e-9)
      last = { x: now[5], strong }
    }
    expect(last.strong).toBeGreaterThan(FADE * 1.5)
  })
  it('a picture as people write them is not slowed: a light disc keeps up', () => {
    const k = newCalm(); const l = [{ shape: 'disc', color: 'b', x: 0.5, y: 0.5, r: go('level', 0.05, 0.2) }]
    calm(k, { bands: all(0) }, 0.1); const c = gridCanvas(1280, 488); const draw = sceneDraw(defOf(l)); const own = {}
    for (let i = 0; i < 90; i++) {
      const f = calm(k, { bands: all(Math.floor(i / 30) % 2 ? 0 : 1), wave: [] }, 1 / 60)
      draw(c, 1280, 488, f, i / 60, own, song)
      expect(own.shown[0][0].r).toBeCloseTo(0.2 + 0.05 * f.slow.level, 6)
    }
  })
})

describe('what it draws', () => {
  it('every shape, in its place and size', () => {
    const at = l => played([l]).calls
    expect(at({ shape: 'rect', color: 'a', x: 0.5, y: 0.25, w: 0.25, h: 0.5 })[0].slice(0, 4)).toEqual([640, 122, 320, 244])
    expect(at({ shape: 'bar', color: 'a', x: 0.5, y: 0.75, w: 0.25, h: 0.5 })[0].slice(0, 4)).toEqual([640, 122, 320, 244])
    expect(at({ shape: 'disc', color: 'a', repeat: 2, x: { base: 0.25, step: 0.5 }, y: 0.5, r: 0.5 })).toEqual([[320, 244, 244], [960, 244, 244]])
    expect(at({ shape: 'ring', color: 'a', x: 0.5, y: 0.5, r: 0.5, width: 0 })).toEqual([])
    expect(at({ shape: 'ring', color: 'a', x: 0.5, y: 0.5, r: 0.5, width: 0.1 })).toEqual([[640, 244, 244]])
    expect(at({ shape: 'line', color: 'a', x: 0, y: 0.5, x2: 1, y2: 0.5, width: 0.5 })).toEqual([[0, 122], [1280, 122], [1280, 366], [0, 366]])
    expect(at({ shape: 'line', color: 'a', x: 0.5, y: 0.5, x2: 0.5, y2: 0.5, width: 0.5 })).toEqual([])
  })
  it('the song\'s words, cut to fit, where they are aligned; nothing when it has none', () => {
    const said = (more, on = song) => { const c = gridCanvas(1280, 488); c.words = []; sceneDraw(defOf([{ shape: 'text', field: 'title', color: 'ink', x: 0.5, y: 0.5, size: 0.1, ...more }]))(c, 1280, 488, calm(newCalm(), { bands: all(0) }, 0.1), 0, {}, on); return { text: c.words[0]?.text, x: c.calls[1]?.[0], wide: c.calls[1]?.[2] } }
    const left = said({}); expect([left.text, left.x]).toEqual(['low tide radio', 640])
    const mid = said({ align: 'center', weight: 'bold' }); expect(mid.x + mid.wide / 2).toBeCloseTo(640)
    const right = said({ align: 'right' }); expect(right.x + right.wide).toBeCloseTo(640)
    for (const align of ['left', 'center', 'right']) { const long = said({ align }, { ...song, title: 'x'.repeat(5000) }); expect(long.x).toBeGreaterThanOrEqual(0); expect(long.x + long.wide).toBeLessThanOrEqual(1280) }
    expect(said({}, { pal: PLAIN }).text).toBeUndefined()
    expect(said({}, { ...song, title: 'שיר ארוך' }).text).toBe('שיר ארוך')
  })
  it('the cover on a ground of its own, and nothing without one', () => {
    const l = [{ shape: 'cover', x: 0.5, y: 0.5, size: 0.5 }]
    expect(played(l, { on: { ...song, art: black } }).calls).toEqual([[518, 122, 244, 244, 1], [0, 0, 64, 64, 518, 122, 244, 244]])
    for (const art of [null, { width: 0, height: 0 }]) expect(played(l, { on: { ...song, art } }).calls).toEqual([])
  })
  it('only real numbers and nothing see-through, however far a scene goes, on every size of stage', () => {
    const far = { base: -10, step: 10, from: 'band', by: 10 }
    const wild = ['ring', 'disc', 'rect', 'bar', 'line'].map(shape => ({ shape, color: 'ink', ...Object.fromEntries({ ring: ['x', 'y', 'r', 'width'], disc: ['x', 'y', 'r'], rect: ['x', 'y', 'w', 'h'], bar: ['x', 'y', 'w', 'h'], line: ['x', 'y', 'x2', 'y2', 'width'] }[shape].map(k => [k, far])), strength: far }))
    for (const [w, h] of [[1280, 488], [390, 340], [2000, 40], [1, 1]]) {
      for (const layers of [wild, ...Object.values(HOSTILE)]) {
        const { calls, c } = played(layers, { w, h, n: 5, dt: 0.3, on: { ...song, art: black } })
        expect(calls.flat().every(Number.isFinite)).toBe(true)
        expect(c.globalAlpha).toBe(1)
      }
    }
  })
  it('begins anew with another scene in the same memory', () => {
    const s = {}
    played([{ shape: 'disc', color: 'a', x: 0.1, y: 0.1, r: 0.1 }], { s })
    expect(played([veil('b', 1)], { s }).calls[0].slice(0, 4)).toEqual([0, 0, 1280, 488])
  })
  it('the repository\'s examples draw and do not flash', () => {
    for (const n of ['rings', 'lanterns']) {
      const { layers } = JSON.parse(readFileSync(new URL(`../plugins/visuals-example/scenes/${n}.json`, import.meta.url), 'utf8'))
      expect(played(layers, { on: { ...song, art: black } }).calls.length).toBeGreaterThan(10)
      for (const hz of [2.5, 5]) expect(flashing(sceneDraw(defOf(layers)), square(hz), { song: { ...song, art: black }, seconds: 3 })).toBeLessThan(FLASH_AREA)
    }
  }, 60000)
})
