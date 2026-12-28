import { describe, it, expect, beforeEach } from 'vitest'
import { createLayers } from '../js/layers.js'

// a browser's history: go() works later, and tells popstate
function browser () {
  const entries = [{ page: 'a' }]; let n = 0; let jobs = []; let layers = null
  const history = {
    get state () { return entries[n] },
    pushState (s) { entries.splice(n + 1, Infinity, s); n++ },
    go (d) { jobs.push(() => { if (entries[n + d]) { n += d; layers?.popped() } }) },
    back () { history.go(-1) }
  }
  return {
    history,
    entries,
    start () { layers = createLayers(history, fn => jobs.push(fn)); return layers },
    settle () { while (jobs.length) { const now = jobs; jobs = []; now.forEach(f => f()) } },
    navigate (page) { history.pushState({ page }); layers.popped() }, // an address opened
    get at () { return n }
  }
}

describe('what Back closes', () => {
  let b, layers, shown, view, queue, menu
  const layer = name => { const close = () => { shown.delete(name); layers.shut(close) }; return { open () { shown.add(name); layers.open(close) }, close } }
  beforeEach(() => { b = browser(); layers = b.start(); shown = new Set(); view = layer('view'); queue = layer('queue'); menu = layer('menu') })
  const back = () => { b.history.back(); b.settle() }

  it('the topmost, one at a time, then the page', () => {
    view.open(); queue.open()
    expect(b.entries.map(e => e.moteLayer)).toEqual([undefined, 1, 2])
    expect(b.entries.every(e => e.page === 'a')).toBe(true)
    back(); expect([...shown]).toEqual(['view'])
    back(); expect([shown.size, b.at]).toEqual([0, 0])
  })
  it('closed by a button, its entry goes too', () => {
    view.open(); view.close(); b.settle()
    expect([shown.size, b.at]).toEqual([0, 0])
  })
  it('the lower one closed takes what lies over it along', () => {
    view.open(); queue.open(); menu.open(); view.close(); b.settle()
    expect([shown.size, b.at]).toEqual([0, 0])
  })
  it('two closed in one breath', () => {
    view.open(); menu.open(); menu.close(); view.close(); b.settle()
    expect([shown.size, b.at]).toEqual([0, 0])
  })
  it('one closed and another opened in one breath: one entry serves both', () => {
    view.open(); menu.open(); menu.close(); queue.open(); b.settle()
    expect([[...shown], b.at, b.entries.length]).toEqual([['view', 'queue'], 2, 3])
    back(); expect([...shown]).toEqual(['view'])
  })
  it('opened twice: one entry', () => {
    view.open(); view.open()
    expect(b.entries).toHaveLength(2)
  })
  it('an address opened as it closes stays, and the entry left behind is stepped over', () => {
    menu.open(); menu.close(); b.navigate('b'); b.settle()
    expect(b.history.state.page).toBe('b')
    back(); expect(b.at).toBe(0)
  })
  it('an address opened under it closes it', () => {
    view.open(); b.navigate('b'); b.settle()
    expect([shown.size, b.history.state.page]).toEqual([0, 'b'])
  })
  it('a reload with one open goes back to the page', () => {
    view.open(); queue.open()
    layers = b.start(); b.settle()
    expect(b.at).toBe(0)
  })
  it('shut when it is not open does nothing', () => {
    view.close(); b.settle()
    expect(b.at).toBe(0)
  })
})
