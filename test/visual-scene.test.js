import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { BANDS, calm, newCalm, steady } from '../js/spectrum.js'
import { PLAIN, stronger } from '../js/palette.js'
import { COLORS, FROM, RANGE, SHAPES, around, paints, parseScene, valueAt } from '../js/visual-def.js'
import { FADE, SWEPT, drawShape, formOf, pacesOf, sceneDraw, sweeps } from '../js/visual-scene.js'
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
  'a short, very thick line that turns': [{ shape: 'line', color: 'ink', repeat: 64, x: 0.5, y: 0.5, x2: { base: 0.498333, step: 0.000052, from: 'beat', by: 0.000156 }, y2: 0.502326, width: 0.5 }],
  'plates that jump from one corner to the other': [1, 2, 3, 4].map(n => ({ shape: 'rect', color: n % 2 ? 'ink' : 'bg', x: go('beat', 2.4, -1), y: go('beat', 2.4, -1), w: 0.8, h: 0.8 })),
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
  it('stripes beside a text whose size is under 0: refused, and counted as it is drawn if it ever came through', () => {
    const layers = size => [stripes('ink', go('beat', 0.5, 0, 1 / 64)), { shape: 'text', field: 'title', color: 'bg', size, x: go('beat', 1), y: 0.5 }]
    for (const size of [-10, 0]) {
      expect(parseScene({ mote: 'visual', id: 'x', name: 'x', layers: layers(size) }).errors).toEqual(['layer 2: "size" must be more than 0'])
      const def = defOf(layers(1)); def.layers[1].size = size
      expect(flashing(sceneDraw(def), square(2.5), { song, seconds: 3 })).toBeLessThan(FLASH_AREA)
    }
  }, 60000)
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

// What the limit hangs on: the count is never under the pixels that really change. By chance, from a fixed seed, with the
// ends of every range among it; on the whole way from one place to another, and on a small part of it.
describe('sweeps() counts at least what changes', () => {
  const W = 240; const H = 120
  let x = 4711 // mulberry32: with a plain product the lowest digits repeat after a few numbers, and some cases never come
  const part = () => { x = x + 0x6d2b79f5 | 0; let t = Math.imul(x ^ x >>> 15, 1 | x); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 2 ** 32 }
  const any = n => Math.floor(part() * n)
  const pal = { ...PLAIN, bg: '#000000', ink: '#ffffff' }
  const pick = k => { const [lo, hi] = RANGE[k]; const n = any(6); return n === 0 ? lo : n === 1 ? hi : n === 2 ? 0 : n === 3 ? lo + (hi - lo) * part() : k.startsWith('x') || k.startsWith('y') ? part() : 0.3 * part() }
  const near = (v, k) => Math.min(RANGE[k][1], Math.max(RANGE[k][0], v + (part() - 0.5) * [0.02, 0.2][any(2)]))
  const text = say => ({ say, long: say.length * 10, size: 20, font: '300 20px x' })
  const pixels = (l, o, line) => { const c = gridCanvas(W, H, [1, 1]); drawShape(c, l, o, 1, { w: W, h: H, song, pal, line }); return Uint8Array.from({ length: W * H }, (_, i) => c.rgb[i * 3] > 0 ? 1 : 0) }
  const changed = (a, b) => a.reduce((n, v, i) => n + (v !== b[i]), 0)
  for (const shape of Object.keys(SHAPES).filter(s => s !== 'cover')) {
    it(shape, () => {
      const names = SHAPES[shape].needs; const straight = ['rect', 'bar', 'text'].includes(shape); let met = 0
      for (let n = 0; n < 500; n++) {
        const l = { shape, color: 'ink', align: ['left', 'center', 'right'][any(3)] }; const line = shape === 'text' ? text('abcdefgh'.slice(0, 1 + any(8))) : null
        const p = Object.fromEntries(names.map(k => [k, pick(k)])); const q = Object.fromEntries(names.map(k => [k, any(4) ? any(2) ? near(p[k], k) : pick(k) : p[k]]))
        const way = shape === 'line' ? any(3) : 0
        if (way === 1) { const [dx, dy] = [(part() - 0.5) * 0.2, (part() - 0.5) * 0.2]; Object.assign(p, { x: part(), y: part(), x2: part(), y2: part() }); Object.assign(q, { x: p.x + dx, y: p.y + dy, x2: p.x2 + dx, y2: p.y2 + dy, width: p.width }) } // shifted as a whole
        if (way === 2) for (const v of [p, q]) { v.x2 = near(v.x, 'x2'); v.y2 = near(v.y, 'y2') } // short ones that turn
        const form = at => formOf(l, Object.fromEntries(names.map(k => [k, p[k] + (q[k] - p[k]) * at])), W, H, line)
        const all = sweeps(l, form(0), form(1), W, H)
        expect(all).toBeGreaterThanOrEqual(0)
        const from = 0.9 * part()
        for (const [a, b] of [[0, 1], [from, from + 0.1]]) {
          const saw = changed(pixels(l, form(a), line), pixels(l, form(b), line)); met += saw
          // the grid has whole points only: a slanted edge of n of them can be out by some, one along the grid by all n
          expect(saw, JSON.stringify({ l, p, q, a, b, all })).toBeLessThanOrEqual(all * (b - a) * 1.02 + 6 + (straight ? 2 * (W + H) : 4 * Math.sqrt(saw)))
        }
      }
      expect(met).toBeGreaterThan(50000) // it did see something
    }, 60000)
  }
  it('a square made of a line, moved across a corner', () => {
    const l = { shape: 'line', color: 'ink' }; const at = d => formOf(l, { x: 0.2 + d / W, x2: 0.45 + d / W, y: 0.4 + d / H, y2: 0.4 + d / H, width: 0.5 }, W, H)
    for (const d of [4, 10, 20]) expect(changed(pixels(l, at(0)), pixels(l, at(d)))).toBeLessThanOrEqual(sweeps(l, at(0), at(d), W, H))
  })
  it('a very short line, nearly as thick as long, that shifts slantwise: its short sides count', () => {
    const l = { shape: 'line', color: 'ink' }; const [long, thick] = [12, 10]
    for (const d of [0.2, 0.5, 0.9]) {
      const by = d / Math.SQRT2; const at = m => formOf(l, { x: (60 + m) / W, x2: (60 + long + m) / W, y: (60 + m) / H, y2: (60 + m) / H, width: thick / Math.min(W, H) }, W, H)
      expect([at(0).long, at(0).thick].map(Math.round)).toEqual([long, thick])
      expect(sweeps(l, at(0), at(by), W, H)).toBeGreaterThanOrEqual(2 * (long * thick - (long - by) * (thick - by))) // what one covers and the other does not
    }
  })
  it('a disc that only grows or shrinks: all of the ring that comes or goes', () => {
    const l = { shape: 'disc', color: 'ink' }; const at = r => formOf(l, { x: 0.5, y: 0.5, r }, W, H)
    for (const [r, more] of [[0.1, 0.004], [0.3, 0.01], [0.4, 0.05]]) {
      const [a, b] = [at(r), at(r + more)]; const ring = Math.PI * (b.out ** 2 - a.out ** 2)
      for (const got of [sweeps(l, a, b, W, H), sweeps(l, b, a, W, H)]) { expect(got).toBeGreaterThanOrEqual(ring); expect(got).toBeLessThan(ring * 1.3) }
    }
  })
  it('letters by their strokes, as measured in a browser: the test above draws words as blocks and cannot see them', () => {
    const l = { shape: 'text', align: 'left' }; const count = say => sweeps(l, ...[0, 0.1].map(x => formOf(l, { x, y: 0.5 }, W, H, { say, long: 40, size: 20 })), W, H) / (20 * 0.1 * W)
    for (const say of ['a', 'é', 'ß', 'я', 'ω', '7', '\u0e17', '\u2019', '\u05d0']) expect(count(say), say).toBeCloseTo(4, 6)
    for (const say of ['M', 'É', 'Ŵ', 'Ẁ', 'Ж', 'Ω']) expect(count(say), say).toBeCloseTo(6, 6)
    for (const say of ['\u0bf5', '\u0914', '\u102a', '\u24fe', '\u2500', '\u2593', '\u6f6e', '\uff2d', '\u{1f30a}']) expect(count(say), say).toBeCloseTo(21, 6)
    expect(count('Tide a\u6f6e')).toBeCloseTo(6 + 5 * 4 + 21, 6) // letter by letter, the space too
  })
  it('a title all in capitals: drawn in lower case, and no faster than the same in lower case', () => {
    const l = { shape: 'text', field: 'title', color: 'ink', x: go('beat', 0.5), y: 0.5, size: 0.3 }; const s = [{}, {}]
    const [low, high] = ['mmmm wwww', 'MMMM WWWW'].map((title, k) => played([l], { n: 20, on: { ...song, title }, s: s[k] }).calls)
    expect(high).toEqual(low)
    const x = s[1].shown[0][0].x; expect(x).toBeGreaterThan(0)
    const { say, size } = s[1].text[0][300]; expect(say).toBe('mmmm wwww')
    expect(x * 1280 * size * 9 * 4).toBeLessThanOrEqual(SWEPT * 20 / 60) // 9 signs of 4 edges each
  })
  it('and around() and paints() at least what is drawn', () => {
    for (const shape of Object.keys(SHAPES).filter(s => s !== 'cover' && s !== 'text')) {
      for (let n = 0; n < 150; n++) {
        const l = { shape, color: 'ink', repeat: 1, values: Object.fromEntries(SHAPES[shape].needs.map(k => [k, { base: pick(k), step: 0, from: 'beat', by: any(2) ? part() - 0.5 : 0 }])) }
        const to = part(); const saw = pixels(l, formOf(l, Object.fromEntries(SHAPES[shape].needs.map(k => [k, valueAt(l, k, 0, to)])), W, H)).reduce((a, b) => a + b, 0)
        const room = 6 + (shape === 'rect' || shape === 'bar' ? W + H : 6 * Math.sqrt(saw))
        expect(saw, JSON.stringify(l)).toBeLessThanOrEqual(around(l, 0, W, H).area + room)
        expect(saw, JSON.stringify(l)).toBeLessThanOrEqual(paints(l, W, H) * W * H * 1.02 + room)
      }
    }
  }, 60000)
  it('the two limits are the ones the reckoning in visual-scene.js was made with', () => { expect([SWEPT, FADE]).toEqual([50000, 0.15]) })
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
