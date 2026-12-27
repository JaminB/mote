import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'

const PAGES = [['index.html', 'js/app.js'], ['remote/index.html', 'remote.js']]
const code = file => /<script>\n([\s\S]*?)<\/script>/.exec(readFileSync(file, 'utf8'))[1]
const KEY = 'mote:boot'
const APP = { tagName: 'SCRIPT', src: 'https://example.org/mote/js/app.js' }

function page (file, { kept = new Map(), storage = true } = {}) {
  const timers = new Map(); let id = 0; const on = {}; let drawn = null; const lines = []
  const main = { firstElementChild: null, before: el => lines.push(el) }
  const el = () => ({ style: {}, setAttribute () {}, append (text, b) { this.firstChild = { data: text }; this.button = b }, remove () { lines.splice(lines.indexOf(this), 1) } })
  const reload = vi.fn()
  const need = f => (...a) => { if (!storage) throw new Error('no storage'); return f(...a) }
  const env = {
    document: { querySelector: () => main, createElement: el },
    sessionStorage: { getItem: need(k => kept.get(k) ?? null), setItem: need((k, v) => kept.set(k, String(v))), removeItem: need(k => kept.delete(k)) },
    location: { origin: 'https://example.org', reload },
    setTimeout: (f, ms) => { timers.set(++id, [f, ms]); return id },
    clearTimeout: i => timers.delete(i),
    addEventListener: (t, f, capture) => { if (capture) on[t] = f },
    removeEventListener: t => { delete on[t] },
    MutationObserver: class { constructor (f) { drawn = f } observe () {} disconnect () {} }
  }
  new Function(...Object.keys(env), code(file))(...Object.values(env))
  const pass = ms => { for (const [i, [f, at]] of [...timers]) if (at <= ms) { timers.delete(i); f() } }
  return { reload, lines, kept, pass, fail: (target = APP) => on.error?.({ target }), start: () => { main.firstElementChild = {}; drawn() } }
}

describe.each(PAGES)('did the app start? %s', (file, app) => {
  it('stands inline before the app, so that nothing is waited for', () => {
    const t = readFileSync(file, 'utf8')
    expect(t.match(/<script[^>]*>/g)).toEqual(['<script>', `<script type="module" src="${app}">`])
    expect(t).toMatch(/<main [^>]*><\/main>/); expect(t).not.toMatch(/content-security-policy/i)
    expect(code(file)).toBe(code(PAGES[0][0]))
  })
  it('a file of the app that failed: loaded again twice at most, then a line', () => {
    const kept = new Map()
    for (const ms of [500, 2000]) { const p = page(file, { kept }); p.fail(); p.fail(); p.pass(ms - 1); expect(p.reload).not.toHaveBeenCalled(); p.pass(ms); expect(p.reload).toHaveBeenCalledTimes(1); expect(p.lines).toHaveLength(0) }
    const p = page(file, { kept }); p.fail(); p.pass(5000); expect(p.reload).not.toHaveBeenCalled(); expect(p.lines[0].firstChild.data).toContain('could not load')
    p.lines[0].button.onclick(); expect(p.reload).toHaveBeenCalledTimes(1); expect(kept.has(KEY)).toBe(false)
  })
  it('silence never loads it again: a line after 20 s, gone when the app starts', () => {
    const p = page(file); p.pass(19999); expect(p.lines).toHaveLength(0); p.pass(20000)
    expect(p.lines).toHaveLength(1); expect(p.reload).not.toHaveBeenCalled()
    p.start(); expect(p.lines).toHaveLength(0)
  })
  it('its own line is not the app: a file that fails after it still counts', () => {
    const p = page(file); p.pass(20000); p.fail(); p.pass(500); expect(p.reload).toHaveBeenCalledTimes(1)
  })
  it('never once the app has started, also when a load was due', () => {
    const p = page(file, { kept: new Map([[KEY, '1']]) }); p.fail(); p.start(); p.fail(); p.pass(60000)
    expect(p.reload).not.toHaveBeenCalled(); expect(p.lines).toHaveLength(0); expect(p.kept.has(KEY)).toBe(false)
  })
  it('only its own scripts count, and without storage it never loads by itself', () => {
    const p = page(file); for (const t of [null, { tagName: 'IMG', src: APP.src }, { tagName: 'SCRIPT', src: 'chrome-extension://x/a.js' }, { tagName: 'SCRIPT', src: 'https://example.org.evil.test/a.js' }]) p.fail(t)
    p.pass(5000); expect(p.reload).not.toHaveBeenCalled()
    const q = page(file, { storage: false }); q.fail(); q.pass(5000); expect(q.reload).not.toHaveBeenCalled(); expect(q.lines).toHaveLength(1); q.start()
  })
})
