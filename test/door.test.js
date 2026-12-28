import { describe, it, expect, vi } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { createHash } from 'node:crypto'
import {
  DOOR_OUT, DOOR_TRY, DOOR_PROOF, DOOR_NOTE, noteStore, noticeNews, DOOR_ORIGIN, DOOR_PORTS, DOOR_MS, DOOR_UNSURE_MS, DOOR_TEXT, SEEN_MS, mayAsk, offersDoor, readAnswer, readPermission, askDoor, pressDoor,
  decide, afterPress, fitsProof, awaitNew, mayRestore, tokenSum, proofStore, strayTab, overPart, noticeStands, inSight, watchNotice, doorPart, noticeDue, seenFor, turnOn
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
const PROOF2 = 'bdb339768bc5e4fecbe55a442056919b2b325907d49bcbf3bf8de13781996a83' // of T2, as the bridge makes it
const hang = () => (_, { signal }) => new Promise((resolve, reject) => { if (signal.aborted) reject(signal.reason); else signal.addEventListener('abort', () => reject(signal.reason)) })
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
      const run = async (p, ms, before = () => {}) => {
        let done = false
        askDoor({ get: hang(), permission: p }).then(() => { done = true })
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

describe('one silent program', () => {
  it('holds a press up for 2 s after the first answer, and a second answer in that time is still seen', async () => {
    vi.useFakeTimers()
    try {
      const run = async (more, state = null) => {
        const p = permission(state); const silent = hang(); let r = null
        const get = (url, o) => url.includes('16683') ? silent(url, o) : url.includes('21683') ? Promise.resolve(yes()) : more(url, o)
        askDoor({ get, permission: p }).then(x => { r = x })
        await vi.advanceTimersByTimeAsync(DOOR_MS - 10); const early = r
        await vi.advanceTimersByTimeAsync(20)
        return [early, r?.state]
      }
      expect(await run(refused)).toEqual([null, 'found'])
      expect(await run(() => new Promise(resolve => setTimeout(() => resolve(yes(50124, T2)), 1500)))).toEqual([null, 'conflict'])
    } finally { vi.useRealTimers() }
  })
})

describe('what a press leads to', () => {
  const found = { state: 'found', answer: { port: 50123, token: T1 } }
  it('no answer: only said', async () => {
    for (const state of ['none', 'conflict', 'denied']) expect(await afterPress({ r: { state }, saved: () => null })).toEqual({ take: false, state, answer: null })
  })
  it('another pairing than the saved one is never taken by this press', async () => {
    expect(await afterPress({ r: found, saved: () => null })).toMatchObject({ take: true })
    expect(await afterPress({ r: found, saved: () => ({ port: '1', token: T1 }) })).toMatchObject({ take: true })
    expect(await afterPress({ r: found, saved: () => ({ port: '50123', token: T2 }) })).toEqual({ take: false, state: 'ask', answer: found.answer })
  })
  it('after a new pairing made here, one that does not fit its proof is not taken either', async () => {
    expect(await afterPress({ r: found, saved: () => null, proof: PROOF2 })).toEqual({ take: false, state: 'other', answer: null })
    expect(await afterPress({ r: found, saved: () => ({ port: '1', token: T2 }), proof: PROOF2 })).toMatchObject({ take: false, state: 'other' })
    expect(await afterPress({ r: found, saved: () => ({ port: '1', token: T1 }), proof: PROOF2 })).toMatchObject({ take: true })
    expect(await afterPress({ r: { state: 'found', answer: { port: 1, token: T2 } }, saved: () => null, proof: PROOF2 })).toMatchObject({ take: true })
    expect(await askDoor({ get: answers(yes, () => yes(50999, T2)), permission: permission('granted'), proof: PROOF2 })).toEqual({ state: 'found', answer: { port: 50999, token: T2 } })
  })
})

describe('after a new pairing', () => {
  it('the proof is the SHA-256 of the token’s letters', async () => {
    expect(await fitsProof(T2, PROOF2)).toBe(true)
    expect(await fitsProof('0123456789abcdef'.repeat(2), '3eb1bd439947eb762998e566ccc2e099c791118b2f40579cc4f7da2b5061b7f9')).toBe(true)
    for (const [t, p] of [[T1, PROOF2], [T2, PROOF2.toUpperCase()], [T2, PROOF2 + '0'], [T2, ''], [T2, null], [T2, undefined]]) expect(await fitsProof(t, p)).toBe(false)
    expect(await fitsProof(T2, PROOF2, null)).toBe(false)
  })
  // runs it on false time; -> { r, at: ms when it ended, slow: ms of each slow() }
  // (the sum at once: the real one takes a moment of real time, in which the false time would run on)
  async function run (get, { proof = PROOF2, state = 'granted', going } = {}) {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const subtle = { digest: async (_, x) => createHash('sha256').update(x).digest() }
    try {
      const from = Date.now(); const slow = []; let end = null
      awaitNew({ proof, subtle, get, permission: permission(state), slow: () => slow.push(Date.now() - from), ...(going && { going }) }).then(r => { end = { r, at: Date.now() - from } })
      for (let i = 0; i < 300 && !end; i++) { await vi.advanceTimersByTimeAsync(100); await new Promise(resolve => setImmediate(resolve)) }
      return { ...end, slow }
    } finally { vi.useRealTimers() }
  }
  const at = (ms, x, before = refused) => { let t = null; return () => { t ??= Date.now(); return Date.now() - t >= ms ? Promise.resolve(x()) : before() } }
  it('the same port with a wrong token is never taken', async () => {
    const { r } = await run(answers(yes, () => yes(50123, 'c'.repeat(32))))
    expect(r).toEqual({ state: 'none' })
  })
  it('the right token is taken beside a false answer, at any port', async () => {
    expect((await run(answers(yes, () => yes(50999, T2)))).r).toEqual({ state: 'take', answer: { port: 50999, token: T2 } })
  })
  it('a false answer does not end the asking', async () => {
    const { r, at: ms } = await run(at(8000, () => yes(50123, T2), () => Promise.resolve(yes())))
    expect(r.state).toBe('take'); expect(ms).toBeGreaterThan(7900); expect(ms).toBeLessThan(10000)
  })
  it('no proof, no asking: it takes a press', async () => {
    for (const proof of [null, undefined]) {
      const get = answers(() => yes(50123, T2))
      expect(await awaitNew({ proof, get, permission: permission('granted') })).toEqual({ state: 'none' })
      expect(get).not.toHaveBeenCalled()
    }
  })
  it('says after 5 s that it takes long, not before, once, and ends after 20 s', async () => {
    const x = await run(answers())
    expect(x.r).toEqual({ state: 'none' })
    expect(x.slow).toEqual([5000]); expect(x.at).toBeGreaterThanOrEqual(20000); expect(x.at).toBeLessThan(21500)
    expect((await run(answers(() => yes(50123, T2)))).slow).toEqual([])
  })
  it('a silent program where the browser does not name the permission: no longer than 2 s a round, and the words come at 5 s', async () => {
    const silent = hang(); const late = at(8000, () => yes(50123, T2))
    const { r, at: ms, slow } = await run((url, o) => url.includes('16683') ? silent(url, o) : late(), { state: null })
    expect(r.state).toBe('take'); expect(ms).toBeLessThan(13000); expect(slow).toEqual([5000])
  })
  it('a silent program while the permission says prompt: over after 20 s all the same', async () => {
    const { r, at: ms, slow } = await run(hang(), { state: 'prompt' })
    expect(r).toEqual({ state: 'none' }); expect(ms).toBeLessThan(21500); expect(slow).toEqual([5000])
  })
  it('stops when the page has a bridge or a pairing again, or may not ask', async () => {
    expect((await run(answers(() => yes(50123, T2)), { going: () => false })).r).toEqual({ state: 'over' })
    let n = 0
    expect((await run(answers(), { going: () => ++n < 2 })).r).toEqual({ state: 'over' })
    const get = answers()
    expect((await run(get, { state: 'denied' })).r).toEqual({ state: 'denied' })
    expect(get).not.toHaveBeenCalled()
  })
})

describe('the proof, kept for every tab', () => {
  const browser = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => { m.set(k, String(v)) }, removeItem: k => { m.delete(k) } } }
  const press = (store, token) => afterPress({ r: { state: 'found', answer: { port: 50123, token } }, saved: () => null, proof: store.read() })
  it('after a reload a wrong answer is another program’s, the right one is taken', async () => {
    const b = browser(); proofStore(b).keep(PROOF2)
    const reloaded = proofStore(b)
    expect(await press(reloaded, T1)).toEqual({ take: false, state: 'other', answer: null })
    expect(await press(reloaded, T2)).toMatchObject({ take: true })
    expect(await press(proofStore(browser()), T1)).toMatchObject({ take: true })
  })
  it('a tab connected with another token does not clear it, the new pairing’s does, for every tab', async () => {
    const b = browser(); proofStore(b).keep(PROOF2); const other = proofStore(b)
    expect(await other.connected(T1)).toBe(false); expect(other.read()).toBe(PROOF2)
    expect(await other.connected(T2)).toBe(true); expect([proofStore(b).read(), b.getItem(DOOR_PROOF)]).toEqual([null, null])
    expect(await other.connected(T2)).toBe(false)
  })
  it('one made while the last answer was looked at stays', async () => {
    const b = browser(); const s = proofStore(b); s.keep(PROOF2); const done = s.connected(T2); const newer = await tokenSum(T1); s.keep(newer)
    await done; expect(s.read()).toBe(newer)
  })
  it('a link clears it, a newer pairing takes its place, also one without a proof', () => {
    const s = proofStore(browser()); s.keep(PROOF2); s.drop(); expect(s.read()).toBeNull()
    s.keep(PROOF2); s.keep('0'.repeat(64)); expect(s.read()).toBe('0'.repeat(64)); s.keep(null); expect(s.read()).toBeNull()
  })
  it('storage is full: this page still knows it; what is no proof counts as none', () => {
    const full = { ...browser(), setItem () { throw new Error('QuotaExceededError') } }
    const s = proofStore(full); s.keep(PROOF2); expect(s.read()).toBe(PROOF2); s.drop(); expect(s.read()).toBeNull()
    const b = browser(); b.setItem(DOOR_PROOF, 'x'); expect(proofStore(b).read()).toBeNull()
  })
  it('only door.js knows its key: it is in no backup', () => {
    expect(DOOR_PROOF).toBe('mote:door-proof')
    expect(readdirSync('js').filter(f => /mote:door-proof|DOOR_PROOF/.test(readFileSync('js/' + f, 'utf8')))).toEqual(['door.js'])
  })
})

describe('what belongs to whom', () => {
  it('an attempt puts back the old pairing only over what it wrote itself', () => {
    const wrote = { port: '50123', token: T1 }
    expect(mayRestore({ wrote, saved: { port: '50123', token: T1 } })).toBe(true)
    for (const saved of [null, { port: '50123', token: T2 }, { port: '50124', token: T1 }]) expect(mayRestore({ wrote, saved })).toBe(false)
  })
  it('only a tab that runs on the pairing that is over is a stray; the token itself is not said', async () => {
    expect(await tokenSum(T2)).toBe(PROOF2)
    expect(await strayTab({ live: T2, over: PROOF2 })).toBe(true)
    for (const x of [{ live: T1 }, { live: null }, { over: T2 }, { over: undefined }, { over: { sum: PROOF2 } }]) expect(await strayTab({ live: T2, over: PROOF2, ...x })).toBe(false)
  })
  it('what the other tab says: a reload helps only where there is a new pairing, or none was made', () => {
    expect(overPart('renewed')).toEqual({ text: DOOR_TEXT.renewed, reload: true })
    expect(overPart('undone')).toEqual({ text: DOOR_TEXT.undone, reload: true })
    expect(overPart('ended')).toEqual({ text: DOOR_TEXT.ended, reload: false })
    for (const how of [undefined, true, 'other', 'toString']) expect(overPart(how)).toBeNull()
  })
  it('the notice stands only for the bridge it was shown for', () => {
    expect(noticeStands({ noted: T1, live: T1, saved: T1 })).toBe(true)
    for (const x of [{ live: T2 }, { saved: T2 }, { saved: undefined }, { live: null }]) expect(noticeStands({ noted: T1, live: T1, saved: T1, ...x })).toBe(false)
    expect(noticeStands({ noted: null, live: null, saved: null })).toBe(false)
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
    for (const p of ['granted', 'prompt', null]) expect(doorPart('other', p)).toEqual({ text: DOOR_TEXT.other, button: 'again', busy: false })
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
  it('one shown and not answered is due again, told or not, but only while the door is on', () => {
    for (const told of [true, false]) expect(noticeDue(info({ on: true, told }), page, true)).toBe(true)
    for (const door of [undefined, null, { on: false, told: true }, { on: true }, { on: true, told: 1 }]) expect(noticeDue(info(door), page, true)).toBe(false)
    for (const x of [{ top: false }, { app: true }, { lan: true }]) expect(noticeDue(info({ on: true, told: true }), { ...page, ...x }, true)).toBe(false)
  })
  it('what is shown goes with its bridge or its door, not with an answer that did not come', () => {
    const shown = { noted: T1, live: T1 }
    expect(noticeNews(info({ on: true, told: true }), shown)).toBe('stay')
    expect(noticeNews(null, shown)).toBe('stay')
    expect(noticeNews(info({ on: false, told: true }), shown)).toBe('over')
    expect(noticeNews(info(undefined), shown)).toBe('hide')
    for (const x of [null, info({ on: true, told: true })]) expect(noticeNews(x, { noted: T1, live: T2 })).toBe('hide')
    expect(noticeNews(info({ on: false, told: true }), { noted: T1, live: T2 })).toBe('hide')
  })
  it('stays owed to its bridge until it is answered, over a reload', async () => {
    const m = new Map(); const b = { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: k => m.delete(k) }
    const s = noteStore(b)
    expect(await s.owed(T1)).toBe(false)
    await s.keep(T1)
    expect(m.get(DOOR_NOTE)).toBe(await tokenSum(T1)) // never the token itself
    expect([await noteStore(b).owed(T1), await noteStore(b).owed(T2)]).toEqual([true, false])
    await s.keep(T2)
    expect([await s.owed(T1), await s.owed(T2)]).toEqual([false, true])
    s.drop()
    expect([await s.owed(T2), m.size]).toEqual([false, 0])
    // answered while the sum was still being made
    const p = s.keep(T1); s.drop(); await p
    expect(m.size).toBe(0)
    const full = noteStore({ ...b, setItem () { throw new Error('full') } })
    await full.keep(T1)
    expect(await full.owed(T1)).toBe(false)
  })
  it('stands in the head of the page, which does not scroll away', () => {
    const page = readFileSync('index.html', 'utf8')
    expect(page.slice(page.indexOf('<header'), page.indexOf('</header>'))).toContain('id="door-note"')
  })
  it('seen: 3 s on the screen without a break', () => {
    const seen = seenFor()
    const at = (there, ...ms) => ms.map(t => seen(there, t))
    expect(at(true, 0, 1000, 2000, 2900)).toEqual([false, false, false, false])
    expect(at(false, 3000)).toEqual([false])
    expect(at(true, 3500, 4500, 5500, 3500 + SEEN_MS - 1, 3500 + SEEN_MS)).toEqual([false, false, false, false, true])
  })
  it('a look missing for more than a second starts it anew', () => {
    const seen = seenFor()
    expect([seen(true, 0), seen(true, 1000), seen(true, 4000), seen(true, 5000), seen(true, 6000), seen(true, 7000)]).toEqual([false, false, false, false, false, true])
  })
  it('in sight: all of it in the window of a tab in sight, for its own bridge, with nothing over it', () => {
    const box = { left: 10, top: 100, right: 510, bottom: 140, width: 500, height: 40 }
    const all = { hidden: false, stands: true, box, width: 800, height: 600, at: () => true }
    expect(inSight(all)).toBe(true)
    for (const x of [{ hidden: true }, { stands: false }, { box: { ...box, width: 0 } }, { box: { ...box, top: -1 } }, { box: { ...box, left: -1 } }, { width: 500 }, { height: 130 }, { at: () => false }, { at: x => x < 400 }, { at: (_, y) => y < 130 }]) expect(inSight({ ...all, ...x }), JSON.stringify(x)).toBe(false)
  })
  it('told after 3 s in sight and not before, once; or on close; never after stop', () => {
    vi.useFakeTimers()
    try {
      let there = true; const tell = vi.fn(() => true); const n = () => tell.mock.calls.length
      watchNotice({ shows: () => there, tell })
      vi.advanceTimersByTime(2000); there = false; vi.advanceTimersByTime(500); there = true
      vi.advanceTimersByTime(3000); expect(n()).toBe(0)
      vi.advanceTimersByTime(500); expect(n()).toBe(1)
      vi.advanceTimersByTime(20000); expect(n()).toBe(1)
      const w = watchNotice({ shows: () => false, tell })
      vi.advanceTimersByTime(20000); expect(n()).toBe(1)
      w.close(); w.close(); expect(n()).toBe(2)
      const z = watchNotice({ shows: () => true, tell })
      z.stop(); z.close(); vi.advanceTimersByTime(20000); expect(n()).toBe(2)
    } finally { vi.useRealTimers() }
  })
  it('ok tells again what did not arrive, and nothing that did', async () => {
    vi.useFakeTimers()
    try {
      const said = []; const make = (...how) => watchNotice({ shows: () => true, tell: () => { const x = how.shift(); said.push(x); return x } })
      const pass = () => vi.advanceTimersByTimeAsync(4000)
      // the 3 s passed and the bridge could not save it
      let w = make(false, true); await pass(); expect(said).toEqual([false])
      await pass(); expect(said).toEqual([false]) // not by itself
      w.close(); w.stop(); await pass(); expect(said).toEqual([false, true])
      // it arrived: ok has nothing to add
      said.length = 0; w = make(true, true); await pass(); w.close(); await pass(); expect(said).toEqual([true])
      // ok while the first is still under way, which then fails
      said.length = 0; let end; const slow = new Promise(resolve => { end = resolve })
      w = make(slow, true); await pass(); w.close(); w.stop(); await pass(); expect(said).toEqual([slow]); end(false); await pass(); expect(said).toEqual([slow, true])
      // one that throws counts as failed
      const boom = vi.fn(() => Promise.reject(new Error('no'))); w = watchNotice({ shows: () => true, tell: boom }); await pass(); w.close(); await pass(); expect(boom).toHaveBeenCalledTimes(2)
      // "turn it off" ends the watching; when that failed, ok still tells
      said.length = 0; w = make(true); w.rest(); await pass(); expect(said).toEqual([]); w.close(); expect(said).toEqual([true])
    } finally { vi.useRealTimers() }
  })
  it('a new pairing leaves no notice owed to the old one', () => {
    const app = readFileSync('js/app.js', 'utf8'); const from = app.indexOf('async function newPairing (')
    const body = app.slice(from, app.indexOf('\n}\n', from))
    expect(from).toBeGreaterThan(0)
    expect(body.indexOf('NOTE.store.drop()')).toBeGreaterThan(body.indexOf('return\n')) // only once the bridge has made it
  })
})
