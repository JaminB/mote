import { it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { BANDS } from '../../../js/spectrum.js'
import { PLAIN } from '../../../js/palette.js'
import { parseScene } from '../../../js/visual-def.js'
import { sceneDraw } from '../../../js/visual-scene.js'
import { FLASH_AREA, cover, flashing } from '../../../test/flash.js'

const read = p => JSON.parse(readFileSync(new URL('../' + p, import.meta.url), 'utf8'))
const song = { key: 'x', title: 'Low Tide Radio', artist: 'Halden Row', album: 'Paper Lanterns', pal: PLAIN }
const checks = cover((x, y) => (Math.floor(x) + Math.floor(y)) % 2 ? [255, 255, 255] : [0, 0, 0])
const beats = hz => t => ({ bands: Array(BANDS).fill(Math.floor(t * hz * 2) % 2 ? 0 : 1), wave: [] })
const noise = () => { let x = 7; return () => ({ bands: Array.from({ length: BANDS }, () => (x = Math.imul(x, 48271) >>> 1) % 1000 / 1000), wave: [] }) }

/** The pictures from..to of plugin.json, on a window and on a phone, one with a cover also without it: beats at the paces that flash most, and noise. */
export function itDoesNotFlash (from, to) {
  it.each(read('plugin.json').contributes.visuals.slice(from, to))('%s does not flash', file => {
    const { def, errors } = parseScene(read(file))
    expect(errors).toEqual([])
    for (const [w, h] of [[1280, 488], [390, 700]]) {
      for (const art of def.layers.some(l => l.shape === 'cover') ? [checks, null] : [null]) {
        for (const sound of [beats(2.5), beats(3.1), beats(5), noise()]) expect(flashing(sceneDraw(def), sound, { w, h, song: { ...song, art }, seconds: 3 })).toBeLessThan(FLASH_AREA)
      }
    }
  }, 60000)
}
