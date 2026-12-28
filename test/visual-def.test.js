import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { COLORS, FROM, OWN_NAMES, SCENE_LIMITS, SHAPES, parseScene } from '../js/visual-def.js'
import { COVER, VISUALS } from '../js/visuals.js'

const disc = more => ({ shape: 'disc', color: 'a', x: 0.5, y: 0.5, r: 0.1, ...more })
const scene = (layers = [disc()], more = {}) => ({ mote: 'visual', id: 'one', name: 'One', layers, ...more })
const why = json => { const { def, errors } = parseScene(json); expect(def).toBeNull(); return errors.join(' | ') }

describe('a picture of a plugin', () => {
  it('gives a clean copy with every number spelled out', () => {
    const { def, errors } = parseScene(scene([disc({ repeat: 3, r: { base: 0.1, from: 'bass', by: 0.2 } }), { shape: 'text', field: 'title', color: 'ink', x: 0, y: 1, size: 0.1 }, { shape: 'cover', x: 0.5, y: 0.5, size: 0.4 }], { name: ' One ' }))
    expect(errors).toEqual([])
    const n = base => ({ base, step: 0, from: null, by: 0 })
    expect(def).toEqual({
      id: 'one',
      name: 'One',
      layers: [
        { shape: 'disc', repeat: 3, color: 'a', values: { x: n(0.5), y: n(0.5), r: { base: 0.1, step: 0, from: 'bass', by: 0.2 }, strength: n(1) } },
        { shape: 'text', repeat: 1, color: 'ink', size: 0.1, field: 'title', align: 'left', weight: 'light', values: { x: n(0), y: n(1), strength: n(1) } },
        { shape: 'cover', repeat: 1, x: 0.5, y: 0.5, size: 0.4, values: {} }
      ]
    })
  })
  it('takes every shape, colour and thing to follow', () => {
    for (const [shape, { needs, fixed = [] }] of Object.entries(SHAPES)) {
      for (const color of COLORS) {
        for (const from of FROM) {
          const l = { shape, ...Object.fromEntries(needs.map(k => [k, { base: 0.1, from, by: 0.1 }])), ...Object.fromEntries(fixed.map(k => [k, 0.1])), ...(shape === 'cover' ? {} : { color }), ...(shape === 'text' ? { field: 'album' } : {}) }
          expect(parseScene(scene([l])).errors).toEqual([])
        }
      }
    }
  })
  it('refuses the whole of it for one thing it does not know, and says which layer', () => {
    expect(why(scene([disc(), disc({ glow: 1 })]))).toBe('layer 2: a disc has no "glow"')
    expect(why(scene([disc({ shape: 'star' })]))).toMatch('layer 1: "shape" must be one of "ring"')
    expect(why(scene([disc({ shape: 'constructor' })]))).toMatch('"shape" must be one of')
    expect(why(scene([disc({ color: '#ff0000' })]))).toMatch('"color" must be one of "bg", "a", "b", "ink", not "#ff0000"')
    expect(why(scene([disc({ r: { base: 0.1, from: 'wave', by: 1 } })]))).toMatch('layer 1: "r" can follow "level"')
    expect(why(scene([disc({ r: { base: 0.1, times: 2 } })]))).toMatch('unknown field "times"')
    expect(why(scene([disc()], { background: 'a' }))).toBe('unknown field "background"')
  })
  it('has no words, pictures or addresses of its own, and nothing that is run', () => {
    const text = more => ({ shape: 'text', field: 'title', color: 'ink', x: 0, y: 0.5, size: 0.1, ...more })
    expect(why(scene([text({ field: 'Update your bridge' })]))).toMatch('"field" must be one of "title", "artist", "album"')
    expect(why(scene([text({ field: undefined })]))).toMatch('"field" must be one of')
    expect(why(scene([text({ text: 'Hello' })]))).toMatch('a text has no "text"')
    expect(why(scene([text({ repeat: 9 })]))).toMatch('a text has no "repeat"')
    expect(why(scene([text({ size: { base: 0.1 } })]))).toMatch('"size" must be a number')
    expect(why(scene([text({ align: 'middle' })]))).toMatch('"align" must be one of')
    expect(why(scene([{ shape: 'cover', x: 0.5, y: 0.5, size: 0.4, src: 'https://example.org/x.png' }]))).toMatch('a cover has no "src"')
    expect(why(scene([{ shape: 'cover', x: { base: 0.5, from: 'beat', by: 1 }, y: 0.5, size: 0.4 }]))).toMatch('"x" must be a number')
    expect(why(scene([disc({ x: 't * 2' })]))).toMatch('"x" must be a number or')
  })
  it('caps layers, copies, shapes in a frame and numbers', () => {
    const { layers, repeat, marks, number } = SCENE_LIMITS
    expect(why(scene([]))).toMatch('1 to 16 layers'); expect(why(scene('x'))).toMatch('1 to 16 layers')
    expect(why(scene(Array(layers + 1).fill(disc())))).toMatch('1 to 16 layers')
    for (const n of [0, 1.5, repeat + 1, '3']) expect(why(scene([disc({ repeat: n })]))).toMatch('"repeat" must be a whole number from 1 to 64')
    const full = Array(marks / repeat).fill(disc({ repeat }))
    expect(parseScene(scene(full)).errors).toEqual([])
    expect(why(scene([...full, disc()]))).toMatch('it draws 257 shapes in a frame')
    for (const v of [number + 1, -number - 1, NaN, Infinity]) expect(why(scene([disc({ x: v })]))).toMatch('must be a number from -10 to 10')
    expect(why(scene([disc({ x: { base: 0, step: 99 } })]))).toMatch('"step" of layer 1: "x"')
    expect(why(scene([disc({ x: { base: 0, from: 'bass' } })]))).toMatch('"from" and "by" together')
    expect(why(scene([disc({ x: { base: 0, by: 1 } })]))).toMatch('"from" and "by" together')
  })
  it('needs a name that can be shown and is not one of Mote\'s own', () => {
    expect(OWN_NAMES).toEqual([COVER, ...VISUALS.map(v => v.id)])
    for (const name of ['words', 'Tiles', 'C o v e r', 'mote', 'Settings']) expect(why(scene([disc()], { name }))).toMatch('one of Mote\'s own names')
    for (const name of ['', 3, 'x'.repeat(25), 'a\u202eb']) expect(why(scene([disc()], { name }))).toMatch('"name"')
    for (const id of ['', 'Rings', '../x', 7, undefined]) expect(why(scene([disc()], { id }))).toMatch('"id"')
    expect(why(scene([disc()], { mote: 1 }))).toMatch('"mote" must be "visual"')
  })
  it('never throws, whatever stands in it', () => {
    const evil = { toString: null }
    for (const v of [null, 3, 'x', [], evil, { ...scene(), layers: [null, 3, [], evil, disc({ x: evil, color: evil, repeat: evil }), { shape: evil }] }]) expect(parseScene(v).def).toBeNull()
    expect(parseScene(JSON.parse('{"mote":"visual","id":"one","name":"One","layers":[{"shape":"disc","color":"a","x":0,"y":0,"r":1,"__proto__":1}]}')).def).toBeNull()
  })
})

it('the examples in docs/pictures.md are the ones of the repository\'s plugin, and plugin.json there is right', () => {
  const read = p => readFileSync(new URL('../' + p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  const blocks = [...read('docs/pictures.md').matchAll(/```json\n([\s\S]*?)```/g)].map(m => m[1])
  expect(blocks).toHaveLength(3)
  expect(blocks.slice(1)).toEqual(['rings', 'lanterns'].map(n => read(`plugins/visuals-example/scenes/${n}.json`)))
  for (const b of blocks.slice(1)) expect(parseScene(JSON.parse(b)).errors).toEqual([])
})
