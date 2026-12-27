import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { lifetime, headAction, menuRows, isOwn, firstMote } from '../js/pad-mount.js'

const read = p => readFileSync(new URL('../' + p, import.meta.url), 'utf8')

// a clock by hand: what is set and not yet cleared or run
function clock () {
  const set = new Map(); let n = 0
  return {
    set,
    setTimeout: (fn, ms) => { set.set(++n, { fn, ms }); return n },
    setInterval: (fn, ms) => { set.set(++n, { fn, ms, every: true }); return n },
    clearTimeout: t => { set.delete(t) },
    clearInterval: t => { set.delete(t) },
    run (t) { const x = set.get(t); if (!x.every) set.delete(t); x.fn() }
  }
}

describe('lifetime: what one mount started', () => {
  it('runs timers as the browser does and forgets one that ran or was cleared', () => {
    const env = clock(); const life = lifetime(env); const fn = vi.fn()
    const a = life.setTimeout(fn, 10); const b = life.setTimeout(fn, 20); const c = life.setInterval(fn, 5)
    expect([...env.set.values()].map(x => x.ms)).toEqual([10, 20, 5])
    expect(life.count()).toEqual({ timers: 3, listeners: 0 })
    env.run(a); env.run(c)
    expect(fn).toHaveBeenCalledTimes(2)
    life.clearTimeout(b)
    expect(life.count().timers).toBe(1)
    life.clearInterval(c)
    expect(env.set.size).toBe(0)
    expect(life.count().timers).toBe(0)
    life.clearTimeout(undefined) // as clearTimeout itself: nothing to clear is no error
  })
  it('end() stops every timer, takes every listener back and aborts what is still connecting', () => {
    const env = clock(); const life = lifetime(env); const target = new EventTarget(); const heard = vi.fn(); const stopped = vi.fn()
    life.signal.addEventListener('abort', stopped)
    life.listen(target, 'online', heard); life.setTimeout(heard, 1); life.setInterval(heard, 1)
    target.dispatchEvent(new Event('online'))
    expect(heard).toHaveBeenCalledTimes(1)
    expect(life.over()).toBe(false)
    life.end()
    target.dispatchEvent(new Event('online'))
    expect(heard).toHaveBeenCalledTimes(1)
    expect(env.set.size).toBe(0)
    expect(life.count()).toEqual({ timers: 0, listeners: 0 })
    expect(life.over()).toBe(true)
    life.end()
    expect(stopped).toHaveBeenCalledTimes(1)
  })
  it('starts nothing after end(): a late answer cannot bring a closed remote back', () => {
    const env = clock(); const life = lifetime(env); const target = new EventTarget(); const fn = vi.fn()
    life.end()
    expect(life.setTimeout(fn, 1)).toBe(0)
    expect(life.setInterval(fn, 1)).toBe(0)
    life.listen(target, 'online', fn); target.dispatchEvent(new Event('online'))
    expect(env.set.size).toBe(0)
    expect(fn).not.toHaveBeenCalled()
  })
  it('two in one page do not touch each other', () => {
    const env = clock(); const one = lifetime(env); const two = lifetime(env)
    one.setInterval(() => {}, 1); two.setInterval(() => {}, 2)
    one.end()
    expect([...env.set.values()].map(x => x.ms)).toEqual([2])
    expect(two.over()).toBe(false)
  })
})

describe('what differs between the two shells', () => {
  it('the head: install on the page once it is of use, close inside Mote', () => {
    expect(headAction({ shell: 'page', used: true, offer: 'button' })).toBe('install')
    expect(headAction({ shell: 'page', used: false, offer: 'button' })).toBe(null)
    expect(headAction({ shell: 'page', used: true, offer: 'ios' })).toBe(null)
    expect(headAction({ shell: 'app', used: true, offer: 'button' })).toBe('close')
  })
  it('the menu on the page', () => {
    expect(menuRows({ shell: 'page', offer: 'button', vibrate: true, paired: true })).toEqual(['surf', 'vibrate', 'name', 'forget', 'install', 'help'])
    expect(menuRows({ shell: 'page', offer: 'ios', vibrate: false, paired: false })).toEqual(['surf', 'name', 'install-ios', 'help'])
    expect(menuRows({ shell: 'page', offer: null, vibrate: false, paired: true })).toEqual(['surf', 'name', 'forget', 'help'])
  })
  it('the menu inside Mote never installs, it leads to the page that does', () => {
    for (const offer of ['button', 'ios', null]) expect(menuRows({ shell: 'app', offer, vibrate: true, paired: true })).toEqual(['surf', 'vibrate', 'name', 'forget', 'own-app', 'help'])
  })
  it('a Mote never controls itself', () => {
    const tvs = [{ room: 'here' }, { room: 'there' }]
    expect(isOwn(tvs[0], ['here'])).toBe(true)
    expect(isOwn(tvs[1], ['here'])).toBe(false)
    expect(isOwn(null, ['here'])).toBe(false)
    expect(firstMote(tvs, ['here'])).toBe(tvs[1])
    expect(firstMote(tvs, ['here', 'there'])).toBe(null)
  })
  it('at remote/ the first is the last used, as before', () => {
    const tvs = [{ room: 'a' }, { room: 'b' }]
    expect(firstMote(tvs)).toBe(tvs[0])
    expect(isOwn(tvs[0])).toBe(false)
    expect(firstMote([])).toBe(null)
  })
})

describe('remote/ keeps to its mount', () => {
  const js = read('remote/remote.js'); const css = read('remote/remote.css').replace(/\/\*[\s\S]*?\*\//g, '')
  it('the page marks its root, and only the page', () => {
    expect(read('remote/index.html')).toMatch(/<main id="app"[^>]* data-shell="page">/)
    expect(read('index.html')).not.toMatch(/data-shell|<main id="app"/)
  })
  it('listens to the window and the document only through the mount\'s lifetime', () => {
    expect(js).not.toMatch(/(?:window|document|matchMedia\([^)]*\))\.addEventListener|^\s*addEventListener\(/m)
    expect(js).toMatch(/const \{ setTimeout, clearTimeout, setInterval, clearInterval, listen \} = life/)
  })
  it('styles nothing outside the remote', () => {
    const rules = [...css.replace(/@keyframes [\w-]+ \{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, '').matchAll(/([^{}]+)\{/g)].map(m => m[1].trim()).filter(s => !s.startsWith('@'))
    expect(rules.length).toBeGreaterThan(150)
    const loose = rules.flatMap(s => s.replace(/\([^()]*\)/g, '').split(',')).map(s => s.trim()).filter(s => !/^\.rmt(?:-page)?(?![\w-])/.test(s))
    expect(loose).toEqual([])
    for (const [, name] of css.matchAll(/@keyframes ([\w-]+)/g)) expect(name).toMatch(/^rmt-/)
    for (const [, name] of css.matchAll(/animation: ([\w-]+)/g)) expect(name === 'none' || css.includes(`@keyframes ${name} `), name).toBe(true)
  })
})
