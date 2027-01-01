import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { lifetime, headAction, menuRows, isOwn, firstMote, sideBySide, stepKey, otherWindow, yieldsTo, turns, overPage, putAddress, layerExit, controlled, controlMark, rowFocus, remoteAble } from '../js/pad-mount.js'
import { checkPhone } from '../js/pad-pair.js'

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
  it('a try ends alone, or with the mount', () => {
    const l = lifetime(clock()); const a = l.attempt(); const b = l.attempt()
    a.stop(); expect([a.signal.aborted, b.signal.aborted, l.over()]).toEqual([true, false, false])
    l.end(); expect(b.signal.aborted).toBe(true)
    expect(l.attempt().signal.aborted).toBe(true)
  })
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
    for (const offer of ['button', 'ios', null]) expect(menuRows({ shell: 'app', offer, vibrate: true, paired: true })).toEqual(['surf', 'vibrate', 'name', 'forget', 'phones', 'own-app', 'help'])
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
    const loose = rules.flatMap(s => s.replace(/\([^()]*\)/g, '').split(',')).map(s => s.trim()).filter(s => !/^\.rmt(?:-page|-box)?(?![\w-])/.test(s))
    expect(loose).toEqual([])
    for (const [, name] of css.matchAll(/@keyframes ([\w-]+)/g)) expect(name).toMatch(/^rmt-/)
    for (const [, name] of css.matchAll(/animation: ([\w-]+)/g)) expect(name === 'none' || css.includes(`@keyframes ${name} `), name).toBe(true)
  })
  it('shares no class with style.css but the ones ui.js draws, so neither reaches the other\'s elements', () => {
    const plain = t => t.replace(/\/\*[\s\S]*?\*\//g, '')
    const selectors = t => [...plain(t).matchAll(/([^{};]*)\{/g)].flatMap(m => m[1].replace(/\([^()]*\)/g, '').split(',')).map(x => x.trim())
    const classes = x => [...x.matchAll(/\.([a-zA-Z][\w-]*)/g)].map(m => m[1])
    const ours = new Set(selectors(css).filter(x => !x.startsWith('.rmt-page')).flatMap(classes))
    // ui.js: a dialog, a toast (and a bad one), an icon, words for a screen reader, a step on another device
    for (const c of ['dlg', 'modal', 'toast', 'toasts', 'bad', 'i', 'sr', 'onstep']) ours.delete(c)
    // a rule can reach the remote only when every class it names is one of the remote's
    const reach = selectors(read('style.css')).filter(x => !/^body|#/.test(x) && classes(x).length && classes(x).every(c => ours.has(c)))
    expect(reach).toEqual([])
    expect(ours.size).toBeGreaterThan(60)
  })
  it('its layout asks the box it is in, never the window', () => {
    const asked = [...css.matchAll(/@(media|container)([^{]*)\{/g)].map(m => m[1] + m[2].trim()).filter(x => x.startsWith('media'))
    expect(asked).toEqual(['media(prefers-reduced-motion: reduce)'])
    expect(css).toMatch(/@container rmt \(\(orientation: landscape\) and \(max-height: 560px\)\) or \(min-width: 720px\)/)
    for (const rule of css.split('}').filter(r => /\d(?:dvh|vh|vw)\b|position: fixed/.test(r))) expect(rule.trim()).toMatch(/^\.rmt-page|^\.rmt\.dlg/)
    expect(js).not.toMatch(/matchMedia\('\((?:orientation|min|max)/)
  })
})

describe('the remote in a box', () => {
  it.each([[390, 844, false], [420, 632, false], [719, 900, false], [720, 900, true], [844, 390, true], [560, 560, false], [600, 560, true], [600, 561, false]])('%i by %i: side by side %s', (w, h, on) => expect(sideBySide({ w, h })).toBe(on))
})

describe('keys in the remote inside Mote', () => {
  const key = (k, more = {}) => ({ key: k, ...more })
  it('the arrows step, Enter is ok', () => {
    expect(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Enter'].map(k => stepKey(key(k)))).toEqual(['up', 'down', 'left', 'right', 'ok'])
  })
  it('a held arrow repeats, a held Enter does not', () => {
    expect(stepKey(key('ArrowUp', { repeat: true }))).toBe('up')
    expect(stepKey(key('Enter', { repeat: true }))).toBeNull()
  })
  it('a field keeps its arrows, a button its Enter', () => {
    expect(stepKey(key('ArrowLeft'), { field: true })).toBeNull()
    expect(stepKey(key('Enter'), { control: true })).toBeNull()
    expect(stepKey(key('ArrowLeft'), { control: true })).toBe('left')
  })
  it('nothing else, and nothing with a modifier', () => {
    for (const k of [' ', 'k', '/', 'Tab', 'Escape', 'toString']) expect(stepKey(key(k))).toBeNull()
    for (const m of ['ctrlKey', 'metaKey', 'altKey', 'shiftKey']) expect(stepKey(key('ArrowUp', { [m]: true }))).toBeNull()
  })
})

describe('two windows of one browser', () => {
  const tv = { room: 'a', id: 'one' }
  it('another window\'s change counts here at once', () => {
    const rec = { tvs: [{ room: 'b' }, { room: 'a', id: 'two' }] }
    expect(otherWindow({ rec, tv })).toEqual({ rec, tv: rec.tvs[1], gone: false })
    expect(otherWindow({ rec, tv: null })).toEqual({ rec, tv: null, gone: false })
  })
  it('a Mote forgotten there is gone here', () => expect(otherWindow({ rec: { tvs: [] }, tv }).gone).toBe(true))
  const claim = (at, id, room = 'a') => ({ room, at, id })
  it('the later claim has the connection', () => {
    expect(yieldsTo(claim(1, 'x'), claim(2, 'y'))).toBe(true)
    expect(yieldsTo(claim(2, 'y'), claim(1, 'x'))).toBe(false) // a message that waited while the window slept
  })
  it('of two at the same moment exactly one lets go', () => {
    expect([yieldsTo(claim(1, 'x'), claim(1, 'y')), yieldsTo(claim(1, 'y'), claim(1, 'x'))]).toEqual([true, false])
  })
  it('not for another Mote, its own claim, or no claim', () => {
    expect(yieldsTo(claim(1, 'x'), claim(2, 'y', 'b'))).toBe(false)
    expect(yieldsTo(claim(1, 'x'), claim(1, 'x'))).toBe(false)
    expect(yieldsTo(null, claim(2, 'y'))).toBe(false)
    expect(yieldsTo(claim(1, 'x'), null)).toBe(false)
    expect(yieldsTo(claim(1, 'x'), claim('9', 'y'))).toBe(false)
  })
})

describe('turns: two windows, one connection', () => {
  // two windows that hear each other; live: whether it has the connection
  function two () {
    let t = 1000; let n = 0; const w = {}
    for (const k of ['a', 'b']) w[k] = { ...turns({ now: () => t, id: () => 'id' + n++ }), live: false, gone: false }
    const say = (from, m) => { const o = from === 'a' ? w.b : w.a; if (o.hear(structuredClone(m), o.live)) { o.live = false; o.gone = true } }
    w.a.claim('r'); w.a.live = true
    return { ...w, say, later: ms => { t += ms } }
  }
  it('the one that has it keeps it until the other is connected', () => {
    const { a, b, say, later } = two(); later(10)
    say('b', b.claim('r')); expect([a.live, a.taken()]).toEqual([true, true])
    say('b', b.have()); expect([a.live, a.gone]).toEqual([false, true])
  })
  it('and keeps it for good when the other never connects', () => {
    const { a, b, say, later } = two(); later(10)
    say('b', b.claim('r')); say('b', b.giveUp())
    expect([a.live, a.taken()]).toEqual([true, false]) // a break now is a break: it tries again by itself
    later(10); say('b', b.claim('r')); expect(a.taken()).toBe(true)
    later(60000); expect(a.taken()).toBe(false) // closed without a word
  })
  it('one that is still trying gives way at once, and an older or foreign word changes nothing', () => {
    const { a, b, say, later } = two(); const old = b.claim('r'); later(10)
    a.claim('r'); say('b', { ...old, got: true }); say('b', b.claim('other')); say('b', null)
    expect([a.live, a.taken()]).toEqual([true, false])
    a.live = false; later(10); say('b', b.claim('r')); expect(a.gone).toBe(true)
  })
  it('says nothing before its first claim', () => {
    const t = turns(); expect([t.room(), t.have(), t.giveUp(), t.taken()]).toEqual([null, null, null, false])
  })
})

describe('the page under the layer', () => {
  it('an address put in place of another is the page the layer lies over', () => {
    const p = overPage(h => h === '#/remote'); const put = []
    p.visit('#/search?q=a')
    const location = { pathname: '/m/', search: '?x', hash: '' }
    const history = { state: { d: 2 }, replaceState (s, _, url) { put.push([s, url]); location.hash = url.slice(url.indexOf('#')) } }
    const shut = vi.fn()
    putAddress(p, '#/search?q=ab', shut, { history, location }); expect(shut).not.toHaveBeenCalled()
    expect(put).toEqual([[{ d: 2 }, '/m/?x#/search?q=ab']])
    p.visit('#/remote'); expect(p.under('#/remote')).toBe('#/search?q=ab')
    // put there while the layer is open (a share link read meanwhile): it is closed
    putAddress(p, '#/t/x', shut, { history, location }); expect([shut.mock.calls.length, p.open(), location.hash]).toEqual([1, false, '#/t/x'])
    expect(read('js/app.js')).toContain('const putPage = hash => { putAddress(RM.at, hash, shutRemote);')
  })
  const at = () => overPage(h => h === '#/remote')
  it('opens over the page, which is not drawn again, there or on the way back', () => {
    const p = at()
    expect(p.visit('#/movies')).toEqual({ layer: null, draw: true })
    expect(p.stays('#/remote')).toBe(true)
    expect(p.visit('#/remote')).toEqual({ layer: 'open', draw: false })
    expect([p.open(), p.under('#/remote')]).toEqual([true, '#/movies'])
    expect(p.stays('#/movies')).toBe(true)
    expect(p.visit('#/movies')).toEqual({ layer: 'close', draw: false })
    expect(p.open()).toBe(false)
  })
  it('going elsewhere closes it and draws that page', () => {
    const p = at(); p.visit('#/movies'); p.visit('#/remote')
    expect(p.stays('#/shows')).toBe(false)
    expect(p.under('#/shows')).toBe('#/shows')
    expect(p.visit('#/shows')).toEqual({ layer: 'close', draw: true })
  })
  it('opened first thing it lies over home', () => {
    const p = at()
    expect(p.visit('#/remote')).toEqual({ layer: 'open', draw: true })
    expect(p.under('#/remote')).toBe('#/')
    expect(p.visit('')).toEqual({ layer: 'close', draw: false }) // '' is home too
  })
  it('a page asking to be drawn again is, with the layer left alone', () => {
    const p = at(); p.visit('#/movies')
    expect(p.visit('#/movies')).toEqual({ layer: null, draw: true })
    p.visit('#/remote')
    expect(p.visit('#/remote')).toEqual({ layer: null, draw: true })
  })
  it('closes by going back over its own entry, else by giving the entry to the page', () => {
    expect([layerExit({ fresh: true }), layerExit({ fresh: false })]).toEqual(['back', 'replace'])
  })
})

it('a browser can be a remote over https with WebRTC and Web Crypto; it needs no Web Locks for that', () => {
  const env = { isSecureContext: true, RTCPeerConnection: class {}, crypto: { subtle: {} }, navigator: {} }
  expect(remoteAble(env)).toBe(true)
  for (const less of [{ isSecureContext: false }, { RTCPeerConnection: undefined }, { crypto: {} }, { crypto: undefined }]) expect(remoteAble({ ...env, ...less })).toBe(false)
})

describe('the Motes this device controls', () => {
  const tvs = [{ room: 'a', id: '1', key: 'k', name: 'Den', used: 5 }, { room: 'me', id: '2', key: 'k', name: 'This', used: 9 }, { room: 'b', id: '3', key: 'k', name: '', used: 7 }]
  it('the last used first, never this one, and no key among what the page draws', () => {
    expect(controlled({ rec: { tvs }, own: ['me'] })).toEqual([{ room: 'b', id: '3', name: '', live: false, used: 7 }, { room: 'a', id: '1', name: 'Den', live: false, used: 5 }])
  })
  it('the connected one is marked, and is the one the header names', () => {
    const list = controlled({ rec: { tvs }, own: ['me'], now: { room: 'a', live: true } })
    expect(list.map(t => t.live)).toEqual([false, true])
    expect(controlMark(list)).toEqual({ name: 'Den', live: true })
    expect(controlled({ rec: { tvs }, now: { room: 'a', live: false } }).some(t => t.live)).toBe(false)
  })
  it('else the last used; none: no mark', () => {
    expect(controlMark(controlled({ rec: { tvs }, own: ['me'] }))).toEqual({ name: '', live: false })
    expect(controlMark([])).toBeNull()
  })
  it('a damaged record shows nothing', () => {
    for (const raw of [null, 7, {}, { v: 2, tvs }, { v: 1, tvs: 'x' }, { v: 1, tvs }]) expect(controlMark(controlled({ rec: checkPhone(raw) }))).toBeNull()
  })
})

describe('the focus when that list is drawn again', () => {
  it('stays on its button while the row is there, also when the order changed', () => {
    expect(rowFocus('co:b', ['a', 'b'], ['b', 'a'])).toBe('co:b')
  })
  it('its row gone: the same button of the row that took its place, else of the last one', () => {
    expect(rowFocus('cf:a', ['a', 'b', 'c'], ['b', 'c'])).toBe('cf:b')
    expect(rowFocus('cf:a', ['a', 'b', 'c'], ['c'])).toBe('cf:c')
    expect(rowFocus('co:c', ['a', 'b', 'c'], ['a', 'b'])).toBe('co:b')
  })
  it('no row left: the heading; another key is left alone', () => {
    expect(rowFocus('cf:a', ['a'], [])).toBe('controls')
    expect(rowFocus('remote-link', ['a'], [])).toBe('remote-link')
  })
})
