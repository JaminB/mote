import { describe, it, expect, vi, afterEach } from 'vitest'
import { BANDS, FFT, WAVE, calm, clockForm, newCalm, pace, steady } from '../js/spectrum.js'
import { PLAIN, contrast, paletteOf, stronger, tint } from '../js/palette.js'
import { COVER, VISUALS, artSize, createBudget, createGivenUp, createStage, givenUpLine, picture, pictureOf, pictureWords } from '../js/visuals.js'
import { FLASH_AREA, cover, flashing, gridCanvas } from './flash.js'

afterEach(() => { vi.restoreAllMocks() })
const song = { key: 'x', title: 'Low Tide Radio', artist: 'Halden Row', album: 'Paper Lanterns', art: null, pal: PLAIN }
const all = v => Array(BANDS).fill(v)
// the hardest covers: black and white next to each other, coarse and fine, and not square
const check = n => (x, y) => (Math.floor(x / n) + Math.floor(y / n)) % 2 ? [255, 255, 255] : [0, 0, 0]
const COVERS = [cover(check(8)), cover(check(1)), cover(() => [255, 255, 255], 320, 200)]
const square = hz => t => { const on = Math.floor(t * hz * 2) % 2 ? 0 : 1; return { bands: all(on), wave: Array(WAVE).fill(on * 2 - 1) } }

describe('no picture flashes', () => {
  for (const { id, draw } of VISUALS) {
    it(id + ', whatever the sound does', () => {
      for (const hz of [3.1, 4, 6, 10, 20]) expect(flashing(draw, square(hz), { song })).toBeLessThan(FLASH_AREA / 2)
      // on a large window everything is larger, the limit is not
      for (const [w, h] of [[1920, 860], [2560, 1300]]) expect(flashing(draw, square(3.1), { song, w, h, seconds: 4 })).toBeLessThan(FLASH_AREA)
      let x = 7
      const any = () => (x = Math.imul(x, 48271) >>> 1) % 1000 / 1000
      const noise = () => ({ bands: all(0).map(any), wave: Array.from({ length: WAVE }, () => any() * 2 - 1) })
      expect(flashing(draw, noise, { song })).toBeLessThan(FLASH_AREA / 2)
    }, 60000)
    it(id + ', whatever the cover', () => {
      for (const art of COVERS) {
        for (const hz of [3.1, 6]) expect(flashing(draw, square(hz), { song: { ...song, art } })).toBeLessThan(FLASH_AREA / 2)
        expect(flashing(draw, square(3.1), { song: { ...song, art }, w: 2560, h: 1300, seconds: 3 })).toBeLessThan(FLASH_AREA)
      }
    }, 60000)
  }
  it('with more contrast asked for, a is further from the ground and nothing jumps', () => {
    const on = { ...song, pal: stronger(PLAIN) }
    for (const { draw } of VISUALS) {
      for (const hz of [3.1, 5, 10]) expect(flashing((c, w, h, f, ...rest) => draw(c, w, h, steady(f), ...rest), square(hz), { song: on })).toBeLessThan(FLASH_AREA / 2)
    }
  }, 60000)
  it('a layer gets only the values and the colours it may use', () => {
    const f = calm(newCalm(), { bands: all(1) }, 1 / 60); let low; let rest
    picture({ low: (c, w, h, f, t, s, song) => { low = { f, song } }, rest: (c, w, h, f, t, s, song) => { rest = { f, song } } })(gridCanvas(99, 99), 99, 99, f, 0, {}, song)
    expect(low.f).toBe(f)
    expect([low.song.pal, low.song.a(1), low.song.a(9), low.song.a(0)]).toEqual([undefined, PLAIN.a, PLAIN.a, PLAIN.bg])
    expect(rest.f).toBe(f.slow)
    expect(rest.song.quick(6000)).toBe(f)
    expect(rest.song.quick(6000)).toBe(f.slow)
  })
  it('what low leaves behind does not reach rest', () => {
    let seen
    const low = c => { c.globalAlpha = 0.3; c.fillStyle = '#ffffff'; c.globalCompositeOperation = 'lighter' }
    picture({ low, rest: c => { seen = [c.globalAlpha, c.globalCompositeOperation] } })(gridCanvas(99, 99), 99, 99, calm(newCalm(), { bands: all(1) }, 0.1), 0, {}, song)
    expect(seen).toEqual([1, 'source-over'])
  })
  it('why nothing may be see-through over what jumps: the same veil in one opaque colour does not flash', () => {
    const jump = (c, w, h, f) => { c.fillStyle = PLAIN.bg; c.fillRect(0, 0, w, h); c.fillStyle = PLAIN.a; c.fillRect(0, 0, w, f.level * h) }
    const veil = (c, w, h, f) => { jump(c, w, h, f); c.globalAlpha = 0.5; c.fillStyle = PLAIN.ink; c.fillRect(0, 0, w, h); c.globalAlpha = 1 }
    const solid = (c, w, h, f) => { jump(c, w, h, f); c.fillStyle = tint(PLAIN.ink, PLAIN.bg, 0.5); c.fillRect(0, 0, w, h / 2) }
    expect(flashing(veil, square(4), { song })).toBeGreaterThan(FLASH_AREA)
    expect(flashing(solid, square(4), { song })).toBe(0)
  }, 60000)
  it('the counter does count: a wall that lights up, and one bar that is not in a, are found', () => {
    const wall = (c, w, h, f) => { c.fillStyle = f.level > 0.5 ? '#ffffff' : '#000000'; c.fillRect(0, 0, w, h) }
    expect(flashing(wall, square(4), { song })).toBeGreaterThan(FLASH_AREA)
    const bar = color => (c, w, h, f) => { c.fillStyle = PLAIN.bg; c.fillRect(0, 0, w, h); c.fillStyle = PLAIN[color]; c.fillRect(0, 0, 200, f.level * h) }
    expect(flashing(bar('b'), square(4), { song })).toBeGreaterThan(FLASH_AREA)
    expect(flashing(bar('a'), square(4), { song })).toBe(0)
    const slow = (c, w, h, f) => bar('b')(c, w, h, pace(f, 'b'))
    expect(flashing(slow, square(4), { song })).toBeLessThan(FLASH_AREA)
  }, 60000)
})

describe('each picture', () => {
  const sizes = [[1280, 488], [920, 488], [390, 340]]
  for (const { id, draw } of VISUALS) {
    it(id + ' draws only real numbers, heard or by the clock, with names missing', () => {
      for (const [w, h] of sizes) {
        for (const on of [song, { ...song, art: COVERS[2] }, { ...song, art: { width: 0, height: 0 } }, { pal: PLAIN }, { ...song, title: 'x'.repeat(5000), artist: ' ', album: null }]) {
          const c = gridCanvas(w, h); const own = {}
          const f = { bands: all(1), wave: Array(WAVE).fill(-1), level: 1, bass: 1, mid: 1, treble: 1, beat: 1, room: 10000, slow: { bands: all(1), level: 1, bass: 1, mid: 1, treble: 1, beat: 1 } }
          let faint = 0
          Object.defineProperty(c, 'globalAlpha', { get: () => 1, set: v => { if (v !== 1) faint++ } })
          for (const t of [0, 0.02, 500]) draw(c, w, h, { ...f }, t, own, on)
          expect(faint).toBe(0)
          expect(c.calls.length).toBeGreaterThan(0)
          expect(c.calls.length).toBeLessThan(600)
          expect(c.calls.flat().every(Number.isFinite)).toBe(true)
        }
      }
    })
  }
})

describe('tiles', () => {
  const { draw } = VISUALS.find(v => v.id === 'tiles')
  const run = (art, w, h, bands = 0) => { const c = gridCanvas(w, h); draw(c, w, h, { ...calm(newCalm(), { bands: all(bands) }, 1) }, 0, {}, { ...song, art }); return c }
  it('are the whole width and height of the stage, the cover\'s middle, and never hundreds in a narrow strip', () => {
    for (const [w, h] of [[1280, 488], [390, 340], [2000, 40], [40, 2000]]) {
      const all = run(COVERS[2], w, h).calls.slice(1)
      expect(all.length).toBeLessThan(150)
      expect(Math.min(...all.map(a => a[4]))).toBeLessThanOrEqual(0.001)
      expect(Math.max(...all.map(a => a[4] + a[6]))).toBeGreaterThanOrEqual(w - 0.001)
      expect(Math.max(...all.map(a => a[5] + a[7]))).toBeGreaterThanOrEqual(h - 0.001)
      const [left, right] = [Math.min(...all.map(a => a[0])), 320 - Math.max(...all.map(a => a[0] + a[2]))]
      expect(left).toBeCloseTo(right)
    }
  })
  it('give way as they sound', () => {
    expect(run(COVERS[2], 1280, 488, 1).calls[1][6]).toBeLessThan(run(COVERS[2], 1280, 488).calls[1][6] * 0.9)
  })
  it('without a cover, or before it has loaded, they are plain squares', () => {
    for (const art of [null, { width: 300, height: 300, naturalWidth: 0, naturalHeight: 0 }]) expect(run(art, 1280, 488).calls[1]).toHaveLength(5)
  })
})

it('the record\'s names fit the stage, however long, and stand beside it only when it is wide', () => {
  const { draw } = VISUALS.find(v => v.id === 'disc')
  for (const [w, h, title] of [[1280, 488, 'x'.repeat(5000)], [844, 390, 'The Long Way to Marrow'], [920, 488, 'Low Tide Radio'], [700, 488, '山'.repeat(80)], [390, 340, 'Low Tide Radio']]) {
    const c = gridCanvas(w, h); const said = []; const s = {}
    c.fillText = function (text, x) { said.push([text, x + this.measureText(text).width]) }
    for (const t of [0, 1]) draw(c, w, h, calm(newCalm(), { bands: all(0.5) }, 0.1), t, s, { ...song, title })
    expect(said).toHaveLength(w > h * 1.3 ? 4 : 0)
    for (const [, end] of said) expect(end).toBeLessThanOrEqual(w * 0.7 - h * 0.78 * 0.34)
    if (said.length) { expect(said[1][0].startsWith(title[0].toLowerCase())).toBe(true); expect(said[1]).toEqual(said[3]) }
  }
})

it('words can be read over whatever lies under them: 4.5 to 1, very large ones 3 to 1', () => {
  // black, white, grey, and every hue pale and full
  const pixels = [[0, 0, 0], [255, 255, 255], [120, 120, 120], ...[[1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 1, 1], [0, 0, 1], [1, 0, 1]].flatMap(c => [c.map(v => v * 255), c.map(v => 130 + v * 60)])]
  const pals = [PLAIN, ...pixels.map(p => paletteOf(new Uint8ClampedArray(Array(64).fill([...p, 255]).flat())))]
  for (const { id, draw } of VISUALS) {
    for (const base of pals) {
      for (const pal of [base, stronger(base)]) {
        for (const loud of [0, 1]) {
          const c = gridCanvas(1280, 488); c.words = []; const s = newCalm(); let f
          for (let k = 0; k < 40; k++) f = calm(s, { bands: all(loud) }, 0.1)
          draw(c, 1280, 488, f, 0, {}, { ...song, art: COVERS[0], pal })
          for (const { text, color, under } of c.words) {
            if (id === 'words' && text === song.album.toLowerCase()) continue // in a, and it is said below the picture too
            const least = id === 'words' || pal !== base ? 3 : 4.5
            for (const on of under) expect(contrast(color, on), `${id}: ${text}, ${color} on ${on}`).toBeGreaterThanOrEqual(least)
          }
        }
      }
    }
  }
})

it('ridge follows the slow values alone, the sun and every hill', () => {
  const { draw } = VISUALS.find(v => v.id === 'ridge')
  const drawn = (fast, slow) => {
    const c = gridCanvas(1280, 488); const own = {}
    for (const t of [0, 0.5, 1, 1.5, 2]) draw(c, 1280, 488, { ...calm(newCalm(), { bands: all(fast) }, 0.2), slow: { bands: all(slow), level: slow, bass: slow, mid: slow, treble: slow, beat: 0 } }, t, own, song)
    return c.calls
  }
  expect(drawn(1, 0.3)).toEqual(drawn(0, 0.3))
  expect(drawn(1, 0.3)).not.toEqual(drawn(1, 0.6))
})

it('ridge: what sounds walks back, hill by hill', () => {
  const { draw } = VISUALS.find(v => v.id === 'ridge')
  const c = gridCanvas(1280, 488); const s = newCalm(); const own = {}
  // the height of the hills at the left edge, the far one first
  const tops = (t, loud) => { c.calls.length = 0; draw(c, 1280, 488, calm(s, { bands: all(loud) }, 0.25), t, own, song); return c.calls.filter((a, n) => a.length === 2 && a[0] === 0 && a[1] < 488 && c.calls[n - 1]?.[1] === 488).map(a => a[1]) }
  const quiet = tops(0, 0)
  expect(quiet).toHaveLength(4)
  let far = 0; let near = 0
  for (let k = 1; k <= 20; k++) {
    const now = tops(k * 0.25, 1)
    if (!near && now[3] < quiet[3] - 100) near = k
    if (!far && now[0] < quiet[0] - 60) far = k
  }
  expect(near).toBeGreaterThan(0)
  expect(far).toBeGreaterThan(near + 4)
})

it('ridge: a song with nothing in the upper bands has hills over the whole width', () => {
  const { draw } = VISUALS.find(v => v.id === 'ridge')
  const c = gridCanvas(1280, 488); const bands = Array.from({ length: 24 }, (_, i) => i < 12 ? 1 : 0)
  draw(c, 1280, 488, { ...calm(newCalm(), { bands: all(0) }, 0.2), slow: { bands, level: 0.5, bass: 1, mid: 0.5, treble: 0, beat: 0 } }, 0, {}, song)
  const near = c.calls.filter(a => a.length === 4).slice(-23) // the near hill's points: x, y, and halfway to the next
  for (let q = 0; q < 4; q++) {
    const ys = near.filter(([x]) => x >= q * 320 && x < (q + 1) * 320).map(([, y]) => y)
    expect(Math.max(...ys) - Math.min(...ys)).toBeGreaterThan(100)
  }
})

it('words begin where they are read from, and cover the width as they go round', () => {
  const { draw } = VISUALS[0]
  const at = (title, t) => {
    const c = { ...gridCanvas(1280, 488), fillRect () {} }; const out = []
    c.fillText = (text, x) => out.push([x, x + c.measureText(text).width])
    draw(c, 1280, 488, { ...calm(newCalm(), { bands: all(0.5) }, 0) }, t, {}, { title, pal: PLAIN })
    return out.sort((a, b) => a[0] - b[0])
  }
  const long = 'low tide radio, the long version'; const rtl = 'שיר ארוך מאוד על הים והרוח בלילה'
  expect(at(long, 0)[0][0]).toBeCloseTo(0)
  expect(at(rtl, 0).at(-1)[1]).toBeCloseTo(1280)
  expect(at('12. ' + rtl, 0).at(-1)[1]).toBeCloseTo(1280)
  for (const title of [long, rtl, 'ab']) {
    for (const t of [0, 7, 63, 400]) {
      const all = at(title, t); const gap = 488 * 0.44 * 0.6 + 1
      expect(all[0][0]).toBeLessThanOrEqual(gap)
      expect(all.at(-1)[1]).toBeGreaterThanOrEqual(1280 - gap)
      for (let k = 1; k < all.length; k++) expect(all[k][0] - all[k - 1][1]).toBeLessThanOrEqual(gap)
    }
  }
})

it('the cover is what one gets: without a choice, with one that is not there any more, or given up for this song', () => {
  for (const chosen of [null, undefined, 'gone', 'cover', 3]) expect(pictureOf(chosen)).toBe(COVER)
  for (const { id } of VISUALS) {
    expect(pictureOf(id)).toBe(id)
    expect(pictureOf(id, { off: id })).toBe(COVER)
    expect(pictureOf(id, { off: 'other' })).toBe(id)
  }
  expect(VISUALS.map(v => v.id)).not.toContain(COVER)
})

it('a picture given up is tried again with the next song; a plugin\'s that was too slow only when it is chosen again', () => {
  const off = createGivenUp()
  expect([off.has(undefined, 'one'), off.has(null, 'one')]).toEqual([false, false]) // nothing given up, and none ever chosen
  off.add('disc', 'one', { late: true })
  expect([off.has('disc', 'one'), off.has('disc', 'two'), off.has('bars', 'one')]).toEqual([true, false, false])
  off.add('p/x', 'one', { plugin: true }) // broken, not slow
  expect([off.has('p/x', 'one'), off.has('p/x', 'two')]).toEqual([true, false])
  off.add('p/x', 'one', { late: true, plugin: true }); off.add('disc', 'two')
  expect([off.has('p/x', 'one'), off.has('p/x', 'two'), off.has('p/x', 'three')]).toEqual([true, true, true])
  off.again('disc'); expect(off.has('p/x', 'two')).toBe(true)
  off.again('p/x'); expect(off.has('p/x', 'two')).toBe(false)
})

it('a plugin\'s picture says whose it is: read aloud, and seen when two have the same name', () => {
  const list = [{ id: 'cover', name: 'cover' }, { id: 'a/rings', name: 'Rings', from: 'Alpha' }, { id: 'a/sea', name: 'sea', from: 'Alpha' }, { id: 'b/rings', name: 'rings', from: 'Beta' }]
  expect(pictureWords(list).map(w => [w.text, w.label])).toEqual([['cover', null], ['Rings (Alpha)', null], ['sea', 'sea, from the plugin Alpha'], ['rings (Beta)', null]])
  expect(givenUpLine(list[1], true)).toBe('The picture “Rings” of the plugin Alpha is too slow on this device. It stays off until you choose it again.')
  expect(givenUpLine(list[1], false)).toBe('The picture “Rings” of the plugin Alpha does not work here. This song shows its cover.')
  expect(givenUpLine({ name: 'disc' }, true)).toBe('The picture “disc” is too slow on this device. This song shows its cover.')
})

it('the cover\'s bitmap has the size of the window at most, whatever the stage has: behind the queue that is nothing', () => {
  const phone = { wide: 390, high: 844, ratio: 3 }
  expect(artSize(3000, 1500, phone)).toEqual([1688, 844])
  expect(artSize(640, 640, phone)).toEqual([640, 640])
  expect(artSize(4000, 10, { wide: 400, high: 300 })).toEqual([400, 1])
  expect(artSize(300, 600, { wide: 0, high: 0, ratio: 0 })).toEqual([1, 1])
  expect(artSize(0, 0, phone)).toBeNull()
  expect(artSize(undefined, undefined, phone)).toBeNull()
})

describe('the budget', () => {
  it('halves the resolution, then the rate, and only after 30 slow frames', () => {
    const add = createBudget()
    for (let n = 0; n < 200; n++) expect(add(8)).toMatchObject({ scale: 1, every: 1 })
    let n = 0
    while (add(40).scale === 1) n++
    expect(n).toBeGreaterThanOrEqual(29)
    while (add(40).every === 1) n++
    expect(add(20)).toMatchObject({ scale: 0.5, every: 2 })
  })
  it('gives up a picture only when it stays far over it at half the size and half the rate', () => {
    const slow = createBudget(); const hopeless = createBudget(); let n = 0
    for (let k = 0; k < 2000; k++) expect(slow(20).off).toBeFalsy()
    while (!hopeless(100).off && n < 500) n++
    expect(n).toBeGreaterThan(85); expect(n).toBeLessThan(150)
  })
  it('counts what is painted out of its sight, by the time between frames', () => {
    const smooth = createBudget(); const half = createBudget(); const slow = createBudget(); const hopeless = createBudget()
    for (let k = 0; k < 500; k++) { smooth(1, 17); half(1, 34); slow(1, 60); hopeless(1, 400) }
    expect([smooth, half].map(b => b(1, 17).scale)).toEqual([1, 1]) // a display of 30 frames a second is not slow
    expect(slow(1, 60)).toEqual({ scale: 0.5, every: 2, off: false })
    expect(hopeless(1, 400).off).toBe(true)
  })
  it('with less patience it gives up a picture that keeps every frame waiting, by the time as well', () => {
    const steps = more => { const add = createBudget(more); let ms = 0; let now = add(1, 17); while (!now.off && ms < 60000) { ms += 110 * now.every; now = add(1, 110) } return ms }
    expect(steps({})).toBeGreaterThanOrEqual(60000) // 110 ms a frame at half the rate: Mote's own go on
    const quick = steps({ patience: 1.25, hold: 1500 }); expect(quick).toBeLessThan(8000)
    expect(steps({ patience: 1.25 })).toBeGreaterThan(quick * 1.5)
  })
  it('one slow frame changes nothing', () => {
    const add = createBudget()
    add(100)
    for (let n = 0; n < 100; n++) add(2)
    expect(add(2)).toMatchObject({ scale: 1, every: 1 })
  })
})

describe('the stage', () => {
  function setup (more = {}) {
    const c = { ...gridCanvas(10, 10), save () {}, restore () {}, setTransform () {} }
    const canvas = { clientWidth: 400, clientHeight: 300, width: 0, height: 0, getContext: () => c }
    const at = { shown: true, playing: true, at: 0, dur: 100 }
    const on = { now: song, still: false, strong: false, sound: null, cost: 0, failed: [] }
    let asked = null; let time = 0; let clock = 0; const seen = []
    const draw = (c, w, h, f, t, s, song) => { s.n = (s.n || 0) + 1; seen.push({ w, h, f, t, n: s.n, title: song.title, a: song.pal.a }); clock += on.cost }
    const visuals = [{ id: 'one', name: 'one', draw }, { id: 'two', name: 'two', draw }, { id: 'bad', name: 'bad', draw () { throw new Error('broken') } }]
    const stage = createStage({ canvas, visuals: () => visuals, song: () => on.now, state: () => at, read: () => on.sound, still: () => on.still, strong: () => on.strong, failed: (id, slow) => { on.failed.push([id, slow]) }, frame: fn => { asked = fn; return 1 }, cancel: () => { asked = null }, now: () => clock, ...more })
    const run = (n = 1, ms = 1000 / 60) => { let k = 0; for (; k < n && asked; k++) { const fn = asked; asked = null; fn(time += ms) } return k }
    return { c, canvas, at, on, seen, stage, run, asleep: () => !asked }
  }
  it('draws frame after frame at the canvas\'s size, at most two pixels to one', () => {
    const s = setup({ ratio: () => 3 })
    s.stage.show('one')
    expect(s.run(10)).toBe(10)
    expect([s.canvas.width, s.canvas.height, s.seen[0].w, s.seen.length]).toEqual([800, 600, 400, 10])
    expect(s.seen[9].t).toBeCloseTo(9 / 60, 5)
  })
  it('sleeps when it is not shown or has no size, and wakes', () => {
    const s = setup()
    s.stage.show('one'); s.run(3); s.at.shown = false; s.run(5)
    expect([s.asleep(), s.seen.length]).toEqual([true, 3])
    s.at.shown = true; s.canvas.clientWidth = 0; s.stage.wake(); s.run(5)
    expect(s.seen.length).toBe(3)
    s.canvas.clientWidth = 400; s.stage.wake(); s.run(2)
    expect(s.seen.length).toBe(5)
    s.stage.stop()
    expect(s.asleep()).toBe(true)
  })
  it('gives its canvas back when it is not needed, and paints it again after that, still or not', () => {
    for (const still of [false, true]) {
      const s = setup(); s.on.still = still
      s.stage.show('one'); s.run(3); const n = s.seen.length
      s.stage.show('cover'); s.stage.free()
      expect([s.canvas.width, s.canvas.height, s.asleep()]).toEqual([1, 1, true])
      s.stage.show('one'); s.run(1)
      expect([s.canvas.width, s.seen.length]).toEqual([400, n + 1])
      s.stage.free(); s.stage.wake(); s.run(1)
      expect([s.canvas.width, s.seen.length]).toEqual([400, n + 2])
    }
  })
  it('settles for two seconds after a pause, then sleeps', () => {
    const s = setup()
    s.stage.show('one'); s.run(5); s.at.playing = false
    const more = s.run(1000)
    expect(more).toBeGreaterThan(115); expect(more).toBeLessThan(125)
  })
  it('paused, what was heard falls silent: the bars come down and do not rise into the clock form', () => {
    const s = setup()
    s.at.at = 30; s.on.sound = { db: new Float32Array(FFT / 2).fill(-20), time: new Float32Array(FFT), rate: 48000 }
    s.stage.show('one'); s.run(60)
    s.at.playing = false; s.on.sound = null
    const n = s.seen.length; s.run(1000)
    const after = s.seen.slice(n).map(x => x.f.bands[3])
    expect(after.length).toBeGreaterThan(100)
    for (let k = 1; k < after.length; k++) expect(after[k]).toBeLessThanOrEqual(after[k - 1])
    expect(after.at(-1)).toBeLessThan(0.01)
    // one that went by the clock stays where it is
    const c = setup(); c.at.at = 30; c.stage.show('one'); c.run(200); c.at.playing = false; c.run(100)
    expect(c.seen.at(-1).f.bands[3]).toBeCloseTo(clockForm(30, 100).bands[3], 2)
  })
  it('with reduced motion one picture per song, size and choice', () => {
    const s = setup(); s.on.still = true
    s.stage.show('one'); s.run(9); s.stage.wake(); s.run(9)
    expect(s.seen).toHaveLength(1)
    s.on.now = { ...song, key: 'y' }; s.stage.wake(); s.run(9)
    s.canvas.clientHeight = 200; s.stage.wake(); s.run(9)
    expect(s.seen).toHaveLength(3)
    // the cover came, or the tags were read: the song is the same, the picture is not
    s.on.now = { ...s.on.now, art: { width: 64, height: 64 } }; s.stage.wake(); s.run(9)
    s.on.now = { ...s.on.now, title: 'Its own name' }; s.stage.wake(); s.run(9); s.stage.wake(); s.run(9)
    expect(s.seen).toHaveLength(5)
    expect(s.seen[0].f).toEqual(s.seen[1].f)
  })
  it('hears when there is sound, and goes by the song\'s place when there is none', () => {
    const s = setup()
    s.at.at = 30; s.stage.show('one'); s.run(200)
    expect(s.seen.at(-1).f.heard).toBe(false)
    expect(s.seen.at(-1).f.bands[3]).toBeCloseTo(clockForm(30, 100).bands[3], 2)
    s.on.sound = { db: new Float32Array(FFT / 2).fill(-20), time: new Float32Array(FFT), rate: 48000 }; s.run(60)
    expect(s.seen.at(-1).f.heard).toBe(true)
    expect(s.seen.at(-1).f.level).toBeGreaterThan(0.9)
  })
  it('a picture\'s memory is new with each song; a song without colours gets Mote\'s', () => {
    const s = setup()
    s.stage.show('one'); s.run(4); s.on.now = { key: 'z', title: 'Other' }; s.run(1)
    expect(s.seen.map(x => x.n)).toEqual([1, 2, 3, 4, 1])
  })
  it('gives slow values and a brighter a when the system asks for more contrast', () => {
    const s = setup(); s.on.strong = true
    s.stage.show('one'); s.run(10)
    const { f, a } = s.seen.at(-1)
    expect([a, f.bands, f.level]).toEqual([stronger(PLAIN).a, f.slow.bands, f.slow.level])
  })
  it('one that breaks leaves the bare ground and stops, another can be chosen', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const s = setup()
    s.stage.show('bad'); s.run(5)
    expect(s.asleep()).toBe(true)
    expect(s.c.fillStyle).toBe(PLAIN.bg)
    expect(s.on.failed).toEqual([['bad', false]])
    s.stage.show('one'); s.run(5)
    expect(s.seen).toHaveLength(5)
    s.stage.show('nothing'); s.run(5)
    expect(s.asleep()).toBe(true)
  })
  it('a slow one is drawn smaller, then every second frame', () => {
    const s = setup(); s.on.cost = 20
    s.stage.show('one'); s.run(45)
    expect(s.canvas.width).toBe(200)
    s.run(45); const was = s.seen.length; s.run(20)
    expect(s.seen.length - was).toBe(10)
    s.stage.show('two'); s.run(1) // another one is not to pay for it
    expect(s.canvas.width).toBe(400)
  })
  it('a plugin\'s picture has less patience than Mote\'s own', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const draw = () => {}; const lazy = from => { const s = setup({ visuals: () => [{ id: 'one', name: 'one', draw, from }] }); s.on.cost = 0; s.stage.show('one'); s.run(600, 100); return s.on.failed }
    expect(lazy(undefined)).toEqual([]); expect(lazy('Alpha')).toEqual([['one', true]])
  })
  it('one that stays far over the budget is stopped, and nothing but the ground is left', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const s = setup(); s.on.cost = 200
    s.stage.show('one'); s.run(1000)
    expect(s.asleep()).toBe(true)
    expect(s.seen.length).toBeLessThan(200)
    expect(s.on.failed).toEqual([['one', true]])
    expect(warn).toHaveBeenCalledTimes(1)
    s.stage.wake(); const n = s.seen.length; s.run(5)
    expect(s.seen).toHaveLength(n)
    s.on.cost = 1; s.on.now = { ...song, key: 'next' }; s.stage.wake(); s.run(5) // another song, another try
    expect(s.seen).toHaveLength(n + 5)
    s.stage.show('two'); s.run(5)
    expect(s.seen).toHaveLength(n + 10)
  })
})
