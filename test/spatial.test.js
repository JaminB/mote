import { describe, it, expect } from 'vitest'
import { pick, first, move, start, edge, ringBox, SLACK, EDGE_SCROLL } from '../js/spatial.js'

const R = (x, y, w = 100, h = 60) => ({ x, y, w, h })
// a 3 x 2 grid of tiles, 20 px apart, and a pivot row above
const grid = [R(0, 100), R(120, 100), R(240, 100), R(0, 180), R(120, 180), R(240, 180)]

describe('pick', () => {
  it('moves along a grid', () => {
    expect(pick(grid[0], grid, 'right')).toBe(1)
    expect(pick(grid[1], grid, 'down')).toBe(4)
    expect(pick(grid[4], grid, 'up')).toBe(1)
    expect(pick(grid[5], grid, 'left')).toBe(4)
  })
  it('stops at an edge', () => {
    expect(pick(grid[2], grid, 'right')).toBe(-1)
    expect(pick(grid[3], grid, 'down')).toBe(-1)
  })
  it('prefers the control in line over a nearer one off the line', () => {
    const rects = [R(0, 0, 100, 40), R(200, 200, 100, 40), R(0, 300, 100, 40)]
    expect(pick(rects[0], rects, 'down')).toBe(2)
  })
  it('counts controls whose borders touch or overlap by the slack', () => {
    const rects = [R(0, 0, 100, 40), R(100 - SLACK, 0, 100, 40)]
    expect(pick(rects[0], rects, 'right')).toBe(1)
    const deep = [R(0, 0, 100, 40), R(100 - SLACK - 1, 0, 100, 40)]
    expect(pick(deep[0], deep, 'right')).toBe(-1)
  })
  it('measures sideways distance on either side', () => {
    const rects = [R(200, 0, 50, 40), R(0, 100, 50, 40), R(400, 100, 50, 40)]
    expect(pick(rects[0], rects, 'down')).toBe(1) // 150 away on the left, 150 on the right: the first wins
    const right = [R(200, 0, 50, 40), R(0, 100, 50, 40), R(300, 100, 50, 40)]
    expect(pick(right[0], right, 'down')).toBe(2)
  })
  it('skips unusable rects and the focused one itself', () => {
    const rects = [R(0, 0), null, R(0, 100, 0, 10), { x: NaN, y: 1, w: 1, h: 1 }, R(0, 200)]
    expect(pick(rects[0], rects, 'down')).toBe(4)
  })
  it('starts at the first control in reading order when nothing is focused', () => {
    expect(pick(null, grid, 'down')).toBe(0)
    expect(pick({ x: 0, y: 0, w: 0, h: 0 }, [R(50, 10), R(10, 10 + SLACK)], 'up')).toBe(1)
  })
  it('refuses unknown directions and non-lists', () => {
    expect(pick(grid[0], grid, 'sideways')).toBe(-1)
    expect(pick(grid[0], null, 'down')).toBe(-1)
  })
})

describe('first', () => {
  it('is top, then left', () => {
    expect(first([R(200, 50), R(0, 50), R(0, 10)])).toBe(2)
    expect(first([R(200, 50), R(0, 50 + SLACK)])).toBe(1)
    expect(first([R(0, 60), R(200, 50)])).toBe(1)
  })
  it('is -1 for nothing usable', () => {
    expect(first([])).toBe(-1)
    expect(first([null])).toBe(-1)
    expect(first(undefined)).toBe(-1)
  })
})

// A view as the remote sees it: the pivots (current: movies), a back link, an actions row, a 3 x 2 grid.
const I = (rect, o = {}) => ({ rect, group: null, enter: 'nearest', key: null, current: false, start: false, content: true, ...o })
const view = () => [
  I(R(0, 0, 80, 30), { group: 'tabs', enter: 'current', key: 'h:#/', content: false }), // 0 home
  I(R(100, 0, 80, 30), { group: 'tabs', enter: 'current', key: 'h:#/movies', current: true, content: false }), // 1 movies
  I(R(200, 0, 80, 30), { group: 'tabs', enter: 'current', key: 'h:#/shows', content: false }), // 2 shows
  I(R(0, 50, 60, 20), { key: 'h:back' }), // 3 back, on its own
  I(R(0, 80, 80, 30), { group: 'acts', enter: 'memory', key: 'k:play', start: true }), // 4 play
  I(R(100, 80, 80, 30), { group: 'acts', enter: 'memory', key: 'k:watched' }), // 5 mark watched
  ...[0, 1, 2, 3, 4, 5].map(n => I(R((n % 3) * 120, 140 + Math.floor(n / 3) * 80, 100, 60), { group: 'grid', enter: 'memory', key: 'h:#/m/' + n })) // 6..11
]

describe('move', () => {
  it('moves inside a group by geometry', () => {
    expect(move({ items: view(), at: 6, dir: 'right' })).toEqual({ to: 7, how: 'in' })
    expect(move({ items: view(), at: 7, dir: 'down' })).toEqual({ to: 10, how: 'in' })
  })
  it('never wraps: the last tile of a row going on is an edge', () => {
    expect(move({ items: view(), at: 8, dir: 'right' })).toEqual({ to: -1, how: 'edge' })
    expect(move({ items: view(), at: 10, dir: 'down' })).toEqual({ to: -1, how: 'edge' })
    expect(move({ items: view(), at: 0, dir: 'left' })).toEqual({ to: -1, how: 'edge' })
  })
  it('leaves a group for the nearest item of another, entered by memory', () => {
    expect(move({ items: view(), at: 7, dir: 'up' })).toEqual({ to: 5, how: 'group' }) // nothing remembered: nearest
    expect(move({ items: view(), at: 7, dir: 'up', memory: { acts: 'k:play' } })).toEqual({ to: 4, how: 'group' })
    expect(move({ items: view(), at: 4, dir: 'down', memory: { grid: 'h:#/m/2' } })).toEqual({ to: 8, how: 'group' })
    expect(move({ items: view(), at: 4, dir: 'down', memory: { grid: 'h:#/gone' } })).toEqual({ to: 6, how: 'group' }) // a key no longer there
  })
  it('enters the tabs at the current one, whatever lies nearest', () => {
    expect(move({ items: view(), at: 3, dir: 'up' })).toEqual({ to: 1, how: 'group' })
    const none = view().map(x => ({ ...x, current: false }))
    expect(move({ items: none, at: 3, dir: 'up', memory: { tabs: 'h:#/shows' } })).toEqual({ to: 2, how: 'group' }) // else memory
    expect(move({ items: none, at: 3, dir: 'up' })).toEqual({ to: 0, how: 'group' }) // else nearest
  })
  it('enters a nearest group where the move lands', () => {
    const items = view().map(x => x.group === 'grid' ? { ...x, enter: 'nearest' } : x)
    expect(move({ items, at: 4, dir: 'down', memory: { grid: 'h:#/m/2' } })).toEqual({ to: 6, how: 'group' })
  })
  it('goes up or down out of a group to the next row first, however far sideways it starts', () => {
    // a short strip of tabs (x 0..120) between the pivots and a wide grid: up from the third column
    const items = [
      I(R(0, 0, 80, 30), { group: 'tabs', enter: 'current', current: true }), I(R(400, 0, 80, 30), { group: 'tabs', enter: 'current' }),
      I(R(0, 50, 50, 30), { group: 'stabs', enter: 'current', current: true }), I(R(60, 50, 60, 30), { group: 'stabs', enter: 'current' }),
      I(R(0, 100, 100, 100), { group: 'grid' }), I(R(400, 100, 100, 100), { group: 'grid' })
    ]
    expect(move({ items, at: 5, dir: 'up' })).toEqual({ to: 2, how: 'group' }) // the tabs' current, not the pivot above it
    expect(move({ items: items.map(x => ({ ...x, enter: 'nearest' })), at: 5, dir: 'up' })).toEqual({ to: 3, how: 'group' }) // nearest in that row
  })
  it('goes sideways inside a group only along its row: the end of a short row is an edge', () => {
    const items = [I(R(0, 0, 100, 100), { group: 'g' }), I(R(120, 0, 100, 100), { group: 'g' }), I(R(240, 0, 100, 100), { group: 'g' }),
      I(R(0, 120, 100, 100), { group: 'g' }), I(R(120, 120, 100, 100), { group: 'g' })]
    // a ragged grid the other way up: the short row first
    const ragged = [I(R(0, 120, 100, 100), { group: 'g' }), I(R(120, 120, 100, 100), { group: 'g' }), I(R(240, 0, 100, 100), { group: 'g' })]
    expect(move({ items: ragged, at: 1, dir: 'right' })).toEqual({ to: -1, how: 'edge' })
    expect(move({ items, at: 4, dir: 'right' })).toEqual({ to: -1, how: 'edge' })
    expect(move({ items, at: 0, dir: 'right' })).toEqual({ to: 1, how: 'in' })
    expect(move({ items, at: 4, dir: 'up' })).toEqual({ to: 1, how: 'in' })
  })
  it('goes sideways out of a group only to what lies level with it', () => {
    expect(move({ items: view(), at: 5, dir: 'right' })).toEqual({ to: -1, how: 'edge' }) // the end of the actions: not the shows tab above
    expect(move({ items: view(), at: 2, dir: 'right' })).toEqual({ to: -1, how: 'edge' })
    const beside = [...view(), I(R(300, 80, 80, 30), { key: 'k:alone' })] // level with the actions row
    expect(move({ items: beside, at: 5, dir: 'right' })).toEqual({ to: 12, how: 'group' })
  })
  it('an item on its own moves out to any other', () => {
    expect(move({ items: view(), at: 3, dir: 'down' })).toEqual({ to: 4, how: 'group' })
    expect(move({ items: view(), at: 3, dir: 'left' })).toEqual({ to: -1, how: 'edge' })
  })
  it('starts when nothing is focused', () => {
    expect(move({ items: view(), at: -1, dir: 'down' })).toEqual({ to: 4, how: 'start' })
    expect(move({ items: [I(null), I(R(0, 0))], at: 0, dir: 'up' })).toEqual({ to: 1, how: 'start' })
  })
  it('refuses unknown directions and empty lists', () => {
    expect(move({ items: view(), at: 4, dir: 'sideways' })).toEqual({ to: -1, how: 'none' })
    expect(move({ items: [], at: 0, dir: 'up' })).toEqual({ to: -1, how: 'none' })
    expect(move()).toEqual({ to: -1, how: 'none' })
  })
})

describe('start, made by the page itself', () => {
  it('lands only on the view\'s own targets: an empty view gives no start', () => {
    const pivots = [I(R(0, 0, 80, 30), { current: true, content: false }), I(R(100, 0, 80, 30), { content: false })]
    expect(start({ items: pivots, content: true })).toBe(-1)
    expect(start({ items: pivots })).toBe(0) // ok or an arrow from nothing still may
    expect(start({ items: [I(R(0, 0, 80, 30), { start: true, content: false }), I(R(0, 100, 80, 30))], content: true })).toBe(1)
    expect(start({ items: [I(R(0, 100, 80, 30), { content: true, start: true })], content: true })).toBe(0)
  })
})

describe('start', () => {
  it('is the marked start, else the first content in reading order', () => {
    expect(start({ items: view() })).toBe(4)
    expect(start({ items: view().map(x => ({ ...x, start: false })) })).toBe(3)
  })
  it('is the current pivot when the view holds nothing, else the first of all', () => {
    const frame = view().slice(0, 3)
    expect(start({ items: frame })).toBe(1)
    expect(start({ items: frame.map(x => ({ ...x, current: false })) })).toBe(0)
  })
  it('skips a start mark that is not on screen, and is -1 for nothing', () => {
    expect(start({ items: [I(null, { start: true }), I(R(0, 0))] })).toBe(1)
    expect(start({ items: [] })).toBe(-1)
    expect(start()).toBe(-1)
  })
})

describe('edge, keeping the target in the band', () => {
  const band = { top: 150, bottom: 450 }
  it('scrolls no further than keeps the focused target below the header or above the dock', () => {
    expect(edge({ dir: 'down', room: { down: 2000 }, viewport: { h: 500 }, at: R(0, 250, 100, 80), band })).toEqual({ scroll: 100 })
    expect(edge({ dir: 'up', room: { up: 2000 }, viewport: { h: 500 }, at: R(0, 200, 100, 50), band })).toEqual({ scroll: -200 })
    expect(edge({ dir: 'down', room: { down: 2000 }, viewport: { h: 500 }, at: R(0, 400, 100, 50), band })).toEqual({ scroll: 250 }) // 60 % wins
  })
  it('is an edge once the target is at the band\'s end', () => {
    expect(edge({ dir: 'down', room: { down: 2000 }, viewport: { h: 500 }, at: R(0, 150, 100, 80), band })).toBe(null)
    expect(edge({ dir: 'up', room: { up: 50 }, viewport: { h: 500 }, at: R(0, 380, 100, 70), band })).toBe(null)
    expect(edge({ dir: 'down', room: { down: 2000 }, viewport: { h: 500 }, at: R(0, 400, 100, 50), band: {} })).toEqual({ scroll: 300 }) // no band given
  })
})

describe('edge', () => {
  it('scrolls a page that goes on, by at most part of the viewport', () => {
    expect(edge({ dir: 'down', room: { down: 2000 }, viewport: { h: 1000 } })).toEqual({ scroll: 1000 * EDGE_SCROLL })
    expect(edge({ dir: 'up', room: { up: 120 }, viewport: { h: 1000 } })).toEqual({ scroll: -120 })
  })
  it('is null at the very edge, sideways, or without a viewport', () => {
    expect(edge({ dir: 'down', room: { down: 0 }, viewport: { h: 1000 } })).toBe(null)
    expect(edge({ dir: 'left', room: { left: 500 }, viewport: { h: 1000 } })).toBe(null)
    expect(edge({ dir: 'down', room: { down: 500 } })).toBe(null)
    expect(edge({ dir: 'down', room: { down: NaN }, viewport: { h: 10 } })).toBe(null)
    expect(edge()).toBe(null)
  })
})

describe('ringBox in a band', () => {
  it('is cut where the sticky header and the dock begin, never drawn over them', () => {
    const band = { top: 150, bottom: 450 }
    expect(ringBox(R(40, 100, 200, 100), { grow: 6, band })).toEqual({ x: 34, y: 150, w: 212, h: 56 })
    expect(ringBox(R(40, 400, 200, 100), { grow: 6, band })).toEqual({ x: 34, y: 394, w: 212, h: 56 })
    expect(ringBox(R(40, 20, 200, 100), { grow: 6, band })).toBe(null) // all of it under the header
    expect(ringBox(R(40, 200, 200, 100), { grow: 6, band })).toEqual({ x: 34, y: 194, w: 212, h: 112 })
  })
})

describe('ringBox', () => {
  const vp = { w: 1280, h: 720 }
  it('grows a box around the target', () => {
    expect(ringBox(R(100, 100, 200, 100), { viewport: vp })).toEqual({ x: 94, y: 94, w: 212, h: 112 })
    expect(ringBox(R(100, 100, 200, 100), { grow: 0 })).toEqual({ x: 100, y: 100, w: 200, h: 100 })
  })
  it('follows a tile that lifts', () => {
    expect(ringBox(R(100, 100, 100, 100), { scale: 1.1, grow: 0 })).toEqual({ x: 95, y: 95, w: 110, h: 110 })
    expect(ringBox(R(100, 100, 100, 100), { scale: -1, grow: 0 })).toEqual({ x: 100, y: 100, w: 100, h: 100 })
  })
  it('draws a bar under a tab', () => {
    expect(ringBox(R(10, 0, 80, 40), { kind: 'under', viewport: vp })).toEqual({ x: 10, y: 37, w: 80, h: 3 })
  })
  it('stays inside the viewport: the last tile of a row, the first tab', () => {
    expect(ringBox(R(1180, 100, 100, 60), { viewport: vp })).toEqual({ x: 1174, y: 94, w: 106, h: 72 })
    expect(ringBox(R(0, 0, 80, 30), { viewport: vp })).toEqual({ x: 0, y: 0, w: 86, h: 36 })
  })
  it('is cut where its strip scrolls it out of sight, the ring floating just over the strip', () => {
    const strip = R(0, 100, 300, 40)
    expect(ringBox(R(250, 100, 100, 40), { kind: 'under', clip: strip, viewport: vp })).toEqual({ x: 250, y: 137, w: 50, h: 3 })
    expect(ringBox(R(250, 100, 100, 40), { clip: strip, viewport: vp })).toEqual({ x: 244, y: 94, w: 62, h: 52 })
  })
  it('is null when none of it is in sight or the rect is unusable', () => {
    expect(ringBox(R(2000, 100, 100, 60), { viewport: vp })).toBe(null)
    expect(ringBox(R(400, 100, 100, 40), { clip: R(0, 100, 300, 40) })).toBe(null)
    expect(ringBox(null)).toBe(null)
    expect(ringBox(R(0, 0, 0, 10))).toBe(null)
  })
})
