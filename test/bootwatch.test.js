import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
// a classic script, a side-effect module here (as swpolicy.js)
import '../js/bootwatch.js'

const { AGAIN, SLOW, QUIET, KEY, TEXT, watch, draw, standing } = globalThis.MoteBootWatch

function page (kept = new Map(), broken = false, stands = undefined) {
  const timers = new Map(); let id = 0; const on = {}; const clock = { now: 0, last: 0 }
  const win = {
    setTimeout: (f, ms) => { timers.set(++id, [f, ms]); return id },
    clearTimeout: i => timers.delete(i),
    addEventListener: (t, f, capture) => { if (capture) on[t] = f },
    removeEventListener: t => { delete on[t] },
    location: { reload: vi.fn() },
    performance: { now: () => clock.now, getEntriesByType: () => [{ responseEnd: clock.last }] },
    get sessionStorage () { if (broken) throw new Error('no storage'); return { getItem: k => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v), removeItem: k => kept.delete(k) } }
  }
  const say = vi.fn()
  const w = watch(win, say, stands)
  const pass = ms => { for (const [i, [f, at]] of [...timers]) if (at <= ms) { timers.delete(i); f() } }
  const wait = (ms, arriving) => { for (let t = 0; t < ms; t += 5000) { clock.now += 5000; if (arriving) clock.last = clock.now; pass(5000) } }
  return { wait, win, say, w, pass, fail: (target = { tagName: 'SCRIPT', type: 'module' }) => on.error?.({ target }), kept }
}

describe('a page whose files did not all arrive', () => {
  it('loads again by itself three times, then says so with a button', () => {
    const kept = new Map()
    for (const ms of AGAIN) {
      const p = page(kept); p.fail(); p.fail()
      p.pass(ms - 1); expect(p.win.location.reload).not.toHaveBeenCalled()
      p.pass(ms); expect(p.win.location.reload).toHaveBeenCalledTimes(1); expect(p.say).not.toHaveBeenCalled()
    }
    const p = page(kept); p.fail(); p.pass(SLOW)
    expect(p.win.location.reload).not.toHaveBeenCalled()
    expect(p.say).toHaveBeenCalledTimes(1); expect(p.say.mock.calls[0][0]).toBe(TEXT.failed)
    p.say.mock.calls[0][1](); expect(p.win.location.reload).toHaveBeenCalledTimes(1); expect(kept.has(KEY)).toBe(false)
  })
  it('says so when it takes long, and nothing once it started', () => {
    const p = page(); p.wait(SLOW, true); expect(p.say.mock.calls[0][0]).toBe(TEXT.slow); expect(p.win.location.reload).not.toHaveBeenCalled()
    const q = page(new Map([[KEY, '2']])); q.w.started(); q.pass(SLOW); q.fail()
    expect(q.say).not.toHaveBeenCalled(); expect(q.kept.has(KEY)).toBe(false); expect(q.win.location.reload).not.toHaveBeenCalled()
  })
  it('requests the browser lost: nothing arrives for 8 s, and it loads again, three times at most', () => {
    const kept = new Map(); expect(QUIET).toBe(8000)
    for (let i = 0; i < AGAIN.length; i++) {
      const p = page(kept); p.wait(5000); expect(p.win.location.reload).not.toHaveBeenCalled()
      p.wait(5000); p.pass(0); expect(p.win.location.reload).toHaveBeenCalledTimes(1); expect(p.say).not.toHaveBeenCalled()
    }
    const p = page(kept); p.wait(SLOW); expect(p.win.location.reload).not.toHaveBeenCalled(); expect(p.say).toHaveBeenCalledTimes(1)
  })
  it('a page that shows a view started, also when its saved app.js never says so', () => {
    const main = { firstElementChild: null }; const doc = { querySelector: () => main }
    for (const quiet of [true, false]) {
      main.firstElementChild = null
      const p = page(new Map([[KEY, '1']]), false, standing(doc)); main.firstElementChild = {}
      p.wait(SLOW * 2, !quiet); p.fail(); p.pass(SLOW)
      expect(p.say).not.toHaveBeenCalled(); expect(p.win.location.reload).not.toHaveBeenCalled(); expect(p.kept.has(KEY)).toBe(false)
    }
    main.firstElementChild = null
    const q = page(new Map(), false, standing(doc)); q.wait(SLOW, true); expect(q.say).toHaveBeenCalled()
    for (const f of ['index.html', 'remote/index.html']) expect(readFileSync(f, 'utf8')).toMatch(/<main [^>]*><\/main>/)
  })
  it('a picture or a classic script that fails is no matter; without storage it never loads by itself', () => {
    const p = page(); p.fail({ tagName: 'IMG' }); p.fail({ tagName: 'SCRIPT', type: '' }); p.pass(AGAIN[2]); expect(p.win.location.reload).not.toHaveBeenCalled()
    const q = page(new Map(), true); q.fail(); q.pass(AGAIN[2]); expect(q.win.location.reload).not.toHaveBeenCalled(); expect(q.say).toHaveBeenCalled()
  })
  it('puts the words where the first view goes', () => {
    const el = () => ({ kids: [], setAttribute () {}, append (x) { this.kids.push(x) }, replaceChildren (x) { this.kids = [x] } })
    const main = el(); const again = vi.fn()
    draw({ querySelector: () => main, createElement: el })('words', again)
    expect(main.kids[0].textContent).toBe('words'); main.kids[0].kids[0].onclick(); expect(again).toHaveBeenCalled()
    draw({ querySelector: () => null })('words', again)
  })
  it('both pages load it before their app, which says when it stands', () => {
    for (const [html, src, app] of [['index.html', 'js/bootwatch.js', 'js/app.js'], ['remote/index.html', '../js/bootwatch.js', 'remote/remote.js']]) {
      const t = readFileSync(html, 'utf8'); const at = t.indexOf(`<script src="${src}"></script>`)
      expect(at).toBeGreaterThan(0); expect(t.indexOf('<script type="module"')).toBeGreaterThan(at)
      expect(readFileSync(app, 'utf8')).toContain('moteBoot?.started()')
    }
  })
})
