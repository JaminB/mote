import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { createLayers } from '../js/layers.js'

// The dock over the whole window lies over the page like any other layer: Back closes it, and the page under it stays. The page's own
// setFull runs here, with stand-ins for what it draws.
const APP = readFileSync(new URL('../js/app.js', import.meta.url), 'utf8')
const from = APP.indexOf('function setFull (on)'); const to = APP.indexOf('function drawView ()')

function dock ({ music }) {
  const entries = [{ page: 'home' }, { page: 'book' }]; let n = 1; const jobs = []; let layers = null
  const history = {
    get state () { return entries[n] },
    pushState (s) { entries.splice(n + 1, Infinity, s); n++ },
    go (d) { jobs.push(() => { if (entries[n + d]) { n += d; layers.popped() } }) }
  }
  layers = createLayers(history, (fn, ms) => { if (!ms) jobs.push(fn) })
  const classes = new Set()
  const classList = { contains: c => classes.has(c), toggle (c, on) { if (on) classes.add(c); else classes.delete(c) } }
  const el = new Proxy(() => {}, { get: (_, k) => k === 'classList' ? classList : k === 'hidden' ? false : k === Symbol.toPrimitive ? () => '' : el, apply: () => el, set: () => true })
  const names = { dock: el, document: new Proxy({}, { get: (_, k) => k === 'body' ? { classList: { toggle () {} } } : k === 'documentElement' || k === 'fullscreenElement' ? {} : () => true }), PEERS: {}, DS: { full: el, untrap () {} }, PV: { on: false }, ROW: {}, FC: {}, S: {}, LAYERS: layers, SB: music ? {} : null }
  const rest = ['shutPeers', 'icon', 'drawTie', 'trapFocus', 'takeScenes', 'shutQueue', 'closeRowMenu', 'wakeView', 'freeFull', 'drawView', 'dressStage', 'onItsWay', 'key', 'shutModal', 'KEY_ACTIONS', 'closes', '$']
  const setFull = new Function(...Object.keys(names), ...rest, APP.slice(from, to) + '\nreturn setFull')(...Object.values(names), ...rest.map(() => () => {}))
  const settle = () => { while (jobs.length) jobs.shift()() }
  return { setFull, settle, back () { history.go(-1); settle() }, get full () { return classes.has('full') }, get at () { return [entries[n].page, n] } }
}

describe.each([['a book', false], ['music', true]])('the dock in its full screen, with %s', (_, music) => {
  it('Back leaves it, and the page under it stays', () => {
    const d = dock({ music })
    d.setFull(true); d.settle(); expect(d.full).toBe(true)
    d.back(); expect([d.full, ...d.at]).toEqual([false, 'book', 1])
    d.back(); expect(d.at).toEqual(['home', 0])
  })
  it('left by its button it leaves nothing behind for Back', () => {
    const d = dock({ music })
    d.setFull(true); d.settle(); d.setFull(false); d.settle()
    expect(d.at).toEqual(['book', 1])
  })
})
