import { describe, it, expect } from 'vitest'
import { pick, first, SLACK } from '../js/spatial.js'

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
