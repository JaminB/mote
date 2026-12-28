import { describe, it, expect, beforeEach } from 'vitest'
import { createLayers } from '../js/layers.js'

// a browser's history: go() lands later than any timer that runs at once, and tells popstate
function browser () {
  const entries = [{ page: 'a' }]; let n = 0; let jobs = []; let moves = []; let slow = []; let layers = null
  const history = {
    get state () { return entries[n] },
    pushState (s) { entries.splice(n + 1, Infinity, s); n++ },
    go (d) { moves.push(() => { if (entries[n + d]) { n += d; layers?.popped() } }) },
    back () { history.go(-1) }
  }
  return {
    history,
    entries,
    start () { layers = createLayers(history, (fn, ms) => (ms ? slow : jobs).push(fn)); return layers },
    step () { const now = jobs; jobs = []; now.forEach(f => f()) }, // only what is waiting now
    quick (d) { n += d; layers.popped() }, // the user's own Back, done before anything that waits
    settle () {
      while (jobs.length || moves.length || slow.length) {
        if (jobs.length) this.step(); else if (moves.length) moves.shift()(); else slow.shift()()
      }
    },
    first () { entries.shift(); n-- }, // the entry below is not there
    navigate (page) { history.pushState({ page }); layers.popped() }, // an address opened
    get at () { return n }
  }
}

describe('what Back closes', () => {
  let b, layers, shown, view, queue, menu
  const layer = name => { const close = () => { shown.delete(name); layers.shut(close) }; return { open () { shown.add(name); layers.open(close) }, close } }
  beforeEach(() => { b = browser(); layers = b.start(); shown = new Set(); view = layer('view'); queue = layer('queue'); menu = layer('menu') })
  const back = () => { b.history.back(); b.settle() }

  it('an address opened while its own step back is under way waits for it, else the step would undo it', () => {
    b.navigate('film'); menu.open(); menu.close(); b.step() // the step is asked for, and has not landed
    layers.settled(() => b.navigate('list'))
    expect(b.entries[b.at].page).toBe('film')
    b.settle(); expect([b.entries.map(e => e.page), b.at]).toEqual([['a', 'film', 'list'], 2])
    let ran = false; layers.settled(() => { ran = true }); expect(ran).toBe(true) // nothing under way: at once
  })
  it('and it is opened though the step never lands', () => {
    menu.open(); b.first(); menu.close(); b.step()
    let ran = 0; layers.settled(() => { ran++ }); b.settle(); expect(ran).toBe(1)
  })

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
  it('opened while the entry of the one before is being gone back from', () => {
    menu.open(); menu.close(); b.step(); view.open(); b.settle()
    expect([[...shown], b.history.state.moteLayer]).toEqual([['view'], 1])
    back(); expect([shown.size, b.at]).toEqual([0, 0])
  })
  it('Forward onto an entry left behind steps back off it', () => {
    view.open(); back()
    b.history.go(1); b.settle()
    expect([shown.size, b.at]).toEqual([0, 0])
  })
  it('two Backs before the first has settled', () => {
    view.open(); queue.open(); b.history.back(); b.history.back(); b.settle()
    expect([shown.size, b.at]).toEqual([0, 0])
  })
  it('Back while a closed one still has its entry', () => {
    view.open(); menu.open(); menu.close(); b.quick(-1); b.settle()
    expect([[...shown], b.at]).toEqual([['view'], 1])
    menu.open(); menu.close(); b.quick(-2); b.settle()
    expect([shown.size, b.at]).toEqual([0, 0])
  })
  it('an address opened from a menu over the view closes both', () => {
    view.open(); menu.open(); menu.close(); b.navigate('b'); b.settle()
    expect([shown.size, b.history.state.page]).toEqual([0, 'b'])
  })
  it('the view closed while the step back from its sheet is under way: two steps for two', () => {
    b.navigate('b'); view.open(); queue.open()
    queue.close(); b.step() // go(-1) is asked for and has not landed
    view.close(); b.step(); b.settle()
    expect([shown.size, b.history.state]).toEqual([0, { page: 'b' }])
  })
  it('closed, opened and closed in one breath: one step', () => {
    b.navigate('b'); menu.open()
    menu.close(); menu.open(); menu.close(); b.settle()
    expect([shown.size, b.history.state]).toEqual([0, { page: 'b' }])
  })
  it('a step back with nowhere to go does not hold up the next', () => {
    view.open(); b.first(); view.close(); b.settle()
    expect(b.at).toBe(0)
    menu.open(); expect(b.at).toBe(1)
    menu.close(); b.settle()
    expect(b.at).toBe(0)
  })
  it('one that has nothing to do with the view stays when the view closes', () => {
    view.open(); queue.open(); menu.open()
    shown.delete('view'); layers.shut(view.close, [menu.close]); b.settle()
    expect([[...shown], b.at]).toEqual([['menu'], 1])
    back(); expect([shown.size, b.at]).toEqual([0, 0])
  })
  it('a reload with one open goes back to the page', () => {
    view.open(); queue.open()
    layers = b.start(); b.settle()
    expect(b.at).toBe(0)
  })
  it('says what is open', () => {
    view.open(); expect([layers.has(view.close), layers.has(menu.close)]).toEqual([true, false])
    view.close(); expect(layers.has(view.close)).toBe(false)
  })
  it('shut when it is not open does nothing', () => {
    view.close(); b.settle()
    expect(b.at).toBe(0)
  })
})
