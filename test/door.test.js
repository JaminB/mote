import { describe, it, expect, vi } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import {
  DOOR_OUT, DOOR_TRY, DOOR_ORIGIN, DOOR_PORTS, DOOR_MS, DOOR_UNSURE_MS, DOOR_TEXT, SEEN_MS, mayAsk, offersDoor, readAnswer, readPermission, askDoor, pressDoor,
  decide, awaitNew, doorPart, noticeDue, seenFor, turnOn
} from '../js/door.js'
import { doorOf } from '../js/bridgeinfo.js'

const T1 = 'a'.repeat(32); const T2 = 'b'.repeat(32)
const text = (port, token) => JSON.stringify({ v: 1, port, token })
const yes = (port = 50123, token = T1) => new Response(text(port, token), { status: 200 })
const refused = () => Promise.reject(new TypeError('Failed to fetch'))
// what each port answers, in the order of DOOR_PORTS
const answers = (...list) => vi.fn((url) => { const x = list[DOOR_PORTS.findIndex(p => url.includes(':' + p + '/'))]; return x ? Promise.resolve(x()) : refused() })
function permission (state) {
  const fns = new Set()
  return { state, onchange: fn => { fns.add(fn); return () => fns.delete(fn) }, turn (s) { this.state = s; for (const fn of [...fns]) fn() }, get heard () { return fns.size } }
}
const here = { origin: DOOR_ORIGIN, top: true, app: false }

describe('who may ask', () => {
  it('only the page of mote.watch itself: no frame, no app, no other address', () => {
    expect(mayAsk(here)).toBe(true)
    for (const x of [{ top: false }, { app: true }, { origin: 'https://jaminb.github.io' }, { origin: 'http://127.0.0.1:8080' }, { origin: 'http://mote.watch' }, { origin: 'null' }]) expect(mayAsk({ ...here, ...x })).toBe(false)
  })
  it('until 0.10.2 is out the button is there only with the mark set by hand', () => {
    expect(DOOR_OUT).toBe(false)
    const on = { ...here, platform: 'windows' }
    expect(offersDoor(on)).toBe(false)
    for (const mark of ['', '0', 'true', null]) expect(offersDoor({ ...on, mark })).toBe(false)
    expect(offersDoor({ ...on, mark: '1' })).toBe(true)
    expect(offersDoor({ ...on, out: true })).toBe(true)
    for (const platform of ['linux-x64', 'linux-arm64']) expect(offersDoor({ ...on, platform, mark: '1' })).toBe(true)
    for (const platform of ['macos', 'android', 'ios', null]) expect(offersDoor({ ...on, platform, mark: '1' })).toBe(false)
    for (const x of [{ top: false }, { app: true }, { origin: 'https://jaminb.github.io' }]) expect(offersDoor({ ...on, ...x, mark: '1' })).toBe(false)
  })
  it('the page never sets the mark, and only app.js imports the door client', () => {
    const files = [...readdirSync('js').map(f => 'js/' + f), 'remote/remote.js', 'sw.js', 'index.html', 'remote/index.html']
    const src = f => readFileSync(f, 'utf8')
    for (const f of files) expect(src(f), f).not.toMatch(/setItem\((DOOR_TRY|'mote:door-try')/)
    expect(files.filter(f => /['"][./]*(js\/)?door\.js['"]/.test(src(f)))).toEqual(['js/app.js'])
    expect(DOOR_TRY).toBe('mote:door-try')
  })
  it('only app.js can say that the notice was seen: no plugin, no remote', () => {
    const files = [...readdirSync('js').map(f => 'js/' + f), 'remote/remote.js']
    expect(files.filter(f => /\bsetDoor\b/.test(readFileSync(f, 'utf8')))).toEqual(['js/app.js', 'js/bridge.js', 'js/engine.js'])
    expect(readFileSync('index.html', 'utf8')).toMatch(/id="door-note"[^>]*data-pad="no"/)
  })
})

describe('the answer', () => {
  it('exactly v, port and token', () => {
    expect(readAnswer(text(50123, T1))).toEqual({ port: 50123, token: T1 })
    for (const bad of ['', 'null', '[]', '7', '{', '{}', JSON.stringify({ v: 2, port: 50123, token: T1 }), JSON.stringify({ v: '1', port: 50123, token: T1 }), JSON.stringify({ v: 1, port: 50123, token: T1, more: 1 }), JSON.stringify({ port: 50123, token: T1 }),
      text(1023, T1), text(65536, T1), text(50123.5, T1), text('50123', T1), text(50123, 'A'.repeat(32)), text(50123, 'a'.repeat(31)), text(50123, 'a'.repeat(33)), text(50123, null)]) expect(readAnswer(bad), bad).toBeNull()
  })
})

describe('the browser’s permission', () => {
  it('the newer name, the older one, or neither', async () => {
    const p = Object.assign(new EventTarget(), { state: 'prompt' })
    const query = vi.fn(async ({ name }) => { if (name !== 'local-network-access') throw new TypeError('no'); return p })
    const got = await readPermission(query)
    expect(query.mock.calls.map(c => c[0].name)).toEqual(['loopback-network', 'local-network-access'])
    const fn = vi.fn(); const stop = got.onchange(fn)
    p.state = 'granted'; p.dispatchEvent(new Event('change'))
    expect([got.state, fn.mock.calls.length]).toEqual(['granted', 1])
    stop(); p.dispatchEvent(new Event('change'))
    expect(fn).toHaveBeenCalledTimes(1)
    const none = await readPermission(() => { throw new TypeError('no') })
    expect(none.state).toBeNull(); none.onchange(() => {})()
  })
})

describe('asking', () => {
  it('all three ports, exactly the request the bridge takes', async () => {
    const get = answers(null, yes)
    expect(await askDoor({ get, permission: permission('granted') })).toEqual({ state: 'found', answer: { port: 50123, token: T1 } })
    expect(get.mock.calls.map(c => c[0])).toEqual(DOOR_PORTS.map(p => `http://127.0.0.1:${p}/hello`))
    for (const [, o] of get.mock.calls) {
      const { signal, ...rest } = o
      expect(signal.aborted).toBe(false)
      expect(rest).toEqual({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}', redirect: 'error', credentials: 'omit', cache: 'no-store' })
    }
  })
  it('none, the same twice, and two that differ', async () => {
    const ask = (...a) => askDoor({ get: answers(...a), permission: permission('granted') })
    expect(await ask()).toEqual({ state: 'none' })
    expect(await ask(yes, yes)).toMatchObject({ state: 'found' })
    expect(await ask(yes, () => yes(50123, T2))).toEqual({ state: 'conflict' })
    expect(await ask(yes, null, () => yes(50124))).toEqual({ state: 'conflict' })
  })
  it('a wrong status, odd words and a long answer count as nothing', async () => {
    const ask = x => askDoor({ get: answers(x), permission: permission('granted') })
    expect(await ask(() => new Response(text(50123, T1), { status: 201 }))).toEqual({ state: 'none' })
    expect(await ask(() => new Response('hello'))).toEqual({ state: 'none' })
    expect(await ask(() => new Response(text(50123, T1) + ' '.repeat(600)))).toEqual({ state: 'none' })
  })
  it('2 s each, counted only once the person has answered; longer where the browser does not say', async () => {
    vi.useFakeTimers()
    try {
      const hang = vi.fn((_, { signal }) => new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason))))
      const run = async (p, ms, before = () => {}) => {
        let done = false
        askDoor({ get: hang, permission: p }).then(() => { done = true })
        await before()
        await vi.advanceTimersByTimeAsync(ms - 10); const early = done
        await vi.advanceTimersByTimeAsync(20)
        return [early, done]
      }
      expect(await run(permission('granted'), DOOR_MS)).toEqual([false, true])
      expect(await run(permission(null), DOOR_UNSURE_MS)).toEqual([false, true])
      const p = permission('prompt')
      expect(await run(p, DOOR_MS, async () => { await vi.advanceTimersByTimeAsync(300000); p.turn('granted') })).toEqual([false, true])
      expect(p.heard).toBe(0)
    } finally { vi.useRealTimers() }
  })
})

describe('one press', () => {
  it('denied: nothing is asked', async () => {
    const get = answers(yes)
    expect((await pressDoor({ get, permission: permission('denied') })).result).toEqual({ state: 'denied' })
    expect(get).not.toHaveBeenCalled()
  })
  it('granted while it was asked and nothing came: once more, and no third time', async () => {
    const p = permission('prompt')
    const get = vi.fn(() => { p.state = 'granted'; return refused() })
    expect((await pressDoor({ get, permission: p })).result).toEqual({ state: 'none' })
    expect(get).toHaveBeenCalledTimes(6)
    p.turn('granted')
    await new Promise(resolve => setTimeout(resolve))
    expect([get.mock.calls.length, p.heard]).toEqual([6, 0])
  })
  it('allowed long after the request was over: once more by itself', async () => {
    const p = permission('prompt')
    let open = false
    const get = vi.fn(() => open ? Promise.resolve(yes()) : refused())
    const later = vi.fn()
    const { result } = await pressDoor({ get, permission: p }, later)
    expect(result).toEqual({ state: 'none' })
    open = true; p.turn('granted')
    await vi.waitFor(() => expect(later).toHaveBeenCalledTimes(1))
    expect(later).toHaveBeenCalledWith({ state: 'found', answer: { port: 50123, token: T1 } })
    p.turn('granted')
    expect([get.mock.calls.length, p.heard]).toEqual([6, 0])
  })
  it('refused, then or later: said, not asked again; cancelled: nothing', async () => {
    const now = permission('prompt')
    expect((await pressDoor({ get: () => { now.state = 'denied'; return refused() }, permission: now })).result).toEqual({ state: 'denied' })
    const p = permission('prompt'); const get = answers(); const later = vi.fn()
    await pressDoor({ get, permission: p }, later)
    p.turn('denied')
    await vi.waitFor(() => expect(later).toHaveBeenCalledWith({ state: 'denied' }))
    const q = permission('prompt'); const not = vi.fn()
    ;(await pressDoor({ get, permission: q }, not)).cancel()
    q.turn('granted')
    expect([get.mock.calls.length, not.mock.calls.length]).toEqual([6, 0])
  })
  it('granted from the start: asked once', async () => {
    const get = answers()
    expect((await pressDoor({ get, permission: permission('granted') })).result).toEqual({ state: 'none' })
    expect(get).toHaveBeenCalledTimes(3)
  })
})

describe('what an answer means', () => {
  const answer = { port: 50123, token: T1 }
  it('never paired: nothing without a press', () => {
    expect(decide({ answer })).toBe('nothing')
    expect(decide({ answer, pressed: true })).toBe('take')
  })
  it('paired: the same token is taken, also at another port; another token asks', () => {
    expect(decide({ answer, saved: { port: '40000', token: T1 } })).toBe('take')
    for (const pressed of [true, false]) expect(decide({ answer, saved: { port: '50123', token: T2 }, pressed })).toBe('ask')
  })
})

describe('after a new pairing', () => {
  const was = { port: '50123', token: T1 }
  // time that passes only while it waits
  const clock = () => { let t = 0; return { now: () => t, timers: { setTimeout: (fn, ms) => { if (ms <= 1000) { t += ms; queueMicrotask(fn) } }, clearTimeout () {} } } }
  const run = (get, more = {}) => awaitNew({ was, get, permission: permission('granted'), ...clock(), ...more })
  it('waits for another token at the same port', async () => {
    let n = 0
    const slow = vi.fn()
    const get = vi.fn(url => url.includes('16683') && ++n > 8 ? Promise.resolve(yes(50123, T2)) : n > 6 && url.includes('16683') ? Promise.resolve(yes()) : refused())
    expect(await run(get, { slow })).toEqual({ state: 'take', answer: { port: 50123, token: T2 } })
    expect([n, slow.mock.calls.length]).toEqual([9, 1])
  })
  it('another port takes a press, two programs none, and it ends after 20 s', async () => {
    expect(await run(answers(() => yes(50999, T2)))).toEqual({ state: 'ask', answer: { port: 50999, token: T2 } })
    expect(await run(answers(() => yes(50123, T2), () => yes(50999, T2)))).toEqual({ state: 'conflict' })
    const get = answers(); const slow = vi.fn()
    expect(await run(get, { slow })).toEqual({ state: 'none' })
    expect([get.mock.calls.length, slow.mock.calls.length]).toEqual([60, 1])
  })
  it('stops when the page has its bridge, or may not ask', async () => {
    expect(await run(answers(() => yes(50123, T2)), { going: () => false })).toEqual({ state: 'over' })
    let n = 0
    expect(await run(answers(), { going: () => ++n < 2 })).toEqual({ state: 'over' })
    const get = answers()
    expect(await awaitNew({ was, get, permission: permission('denied') })).toEqual({ state: 'denied' })
    expect(get).not.toHaveBeenCalled()
  })
})

describe('the words', () => {
  it('for every state', () => {
    expect(doorPart('', undefined)).toEqual({ text: '', button: 'connect', busy: false })
    expect(doorPart('', 'granted').text).toBe('')
    expect(doorPart('', 'prompt').text).toBe(DOOR_TEXT.prompt)
    expect(doorPart('', null).text).toBe(DOOR_TEXT.unsure)
    expect(doorPart('', 'denied')).toEqual({ text: DOOR_TEXT.denied, button: null, busy: false })
    expect(doorPart('denied', 'prompt').button).toBeNull()
    expect(doorPart('looking', 'prompt')).toEqual({ text: DOOR_TEXT.prompt, button: 'connect', busy: true })
    expect(doorPart('looking', 'granted').text).toBe(DOOR_TEXT.looking)
    expect(doorPart('none', 'granted')).toEqual({ text: DOOR_TEXT.none, button: 'connect', busy: false })
    expect(doorPart('conflict', 'granted').text).toBe(DOOR_TEXT.conflict)
    expect(doorPart('ask', 'granted')).toEqual({ text: DOOR_TEXT.ask, button: 'take', busy: false })
    expect(doorPart('back', 'granted')).toEqual({ text: DOOR_TEXT.back, button: null, busy: true })
    expect(doorPart('slow', 'granted').text).toBe(doorPart('late', 'granted').text)
    expect(doorPart('late', 'granted').button).toBe('connect')
  })
})

describe('the notice', () => {
  const page = { top: true, app: false, lan: false }
  const info = (door) => ({ version: '0.10.2', door })
  it('only for a door that is on and that nobody was told of', () => {
    expect(noticeDue(info({ on: true, told: false }), page)).toBe(true)
    for (const door of [undefined, null, [], 'x', {}, { on: true, told: true }, { on: true }, { on: false, told: false }, { on: 1, told: false }]) expect(noticeDue(info(door), page)).toBe(false)
    expect(noticeDue(null, page)).toBe(false)
    expect(doorOf(info(null))).toBeNull()
  })
  it('never in a frame, in the app, or on a page whose bridge is another computer’s', () => {
    for (const x of [{ top: false }, { app: true }, { lan: true }]) {
      expect(noticeDue(info({ on: true, told: false }), { ...page, ...x })).toBe(false)
      expect(turnOn({ ...page, ...x })).toEqual({ on: true })
    }
    expect(turnOn(page)).toEqual({ on: true, told: true })
  })
  it('seen: 3 s on the screen without a break', () => {
    const seen = seenFor()
    expect([seen(true, 0), seen(true, SEEN_MS - 1), seen(false, SEEN_MS), seen(true, SEEN_MS + 1), seen(true, 2 * SEEN_MS), seen(true, 2 * SEEN_MS + 1)]).toEqual([false, false, false, false, false, true])
  })
})
