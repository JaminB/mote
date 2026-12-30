import { describe, it, expect, vi, afterEach } from 'vitest'
import { readHost, startHost, watchUpdate, HOST, APP_ORIGIN, PUBLIC_PAGE, createChannel, channelFor, updateState, updateRow, createSaver, createNow, createTaker, saveFailed, backStep } from '../js/host.js'
import { readFileSync } from 'node:fs'
import { linkBase } from '../js/remotes.js'
import { bridgeNotice } from '../js/onboard.js'
import { bridgeMark } from '../js/topbar.js'
import { lookWords, LOOK_TEXT } from '../js/bridge-wait.js'
import { frontModel, appFrontModel, FRONT_TEXT, FRONT_PLUGINS } from '../js/front.js'
import { settingsModel, installLine, updateModel, ownedByApp } from '../js/bridgeinfo.js'

const TOKEN = '0123456789abcdef'.repeat(2)
// Read once, while the file is collected: under load a first read can take seconds (a virus scanner), and no test is timed for it.
const SOURCE = Object.fromEntries(['js/app.js', 'js/engine.js', 'remote/remote.js'].map(p => [p, readFileSync(new URL('../' + p, import.meta.url), 'utf8')]))
const good = { v: 1, port: 43117, token: TOKEN, channel: 'github', app: '0.1.0', can: 'update open' }
const windowWith = (value, { origin = APP_ORIGIN, desc = {}, top } = {}) => {
  const win = { location: { origin } }
  win.top = top === undefined ? win : top
  return Object.defineProperty(win, 'moteHost', { value, ...desc })
}
const read = (over = {}, how) => readHost(windowWith(Object.freeze({ ...good, ...over }), how))

describe('the host object', () => {
  it('is taken as the app sets it, as a frozen object of our own', () => {
    const h = read()
    expect(h).toEqual({ port: 43117, token: TOKEN, channel: 'github', app: '0.1.0', can: ['update', 'open'] })
    expect(Object.isFrozen(h) && Object.isFrozen(h.can)).toBe(true)
    expect(read({ can: '' }).can).toEqual([])
  })
  it('there is none in a browser: no object, or any other origin', () => {
    expect(HOST).toBeNull()
    expect(readHost({ location: { origin: APP_ORIGIN } })).toBeNull(); expect(readHost({})).toBeNull(); expect(readHost(undefined)).toBeNull()
    for (const origin of ['https://mote.watch', 'https://jaminb.github.io', 'null', 'http://appassets.androidplatform.net', APP_ORIGIN + ':444', APP_ORIGIN + '.example.org']) expect(read({}, { origin }), origin).toBeNull()
  })
  it.each([
    [{ v: 2 }], [{ v: '1' }], [{ port: '43117' }], [{ port: 80 }], [{ port: 65536 }], [{ port: 1.5e4 + 0.5 }], [{ port: NaN }],
    [{ token: TOKEN.toUpperCase() }], [{ token: TOKEN.slice(1) }], [{ token: TOKEN + '\n' }], [{ token: [TOKEN] }],
    [{ channel: 'beta' }], [{ channel: 'toString' }], [{ app: '1.0' }], [{ app: '1.0.0-x' }], [{ can: ['update'] }], [{ can: 'update  open' }], [{ can: 'UPDATE' }], [{ more: 1 }]
  ])('refuses %o', over => expect(read(over)).toBeNull())
  it('refuses one with a key missing, one that can be changed, and no plain object', () => {
    for (const k of Object.keys(good)) { const o = { ...good }; delete o[k]; expect(readHost(windowWith(Object.freeze(o))), k).toBeNull() }
    expect(readHost(windowWith({ ...good }))).toBeNull()
    const get = vi.fn(() => TOKEN)
    const rest = { ...good }; delete rest.token
    expect(readHost(windowWith(Object.freeze(Object.defineProperty(rest, 'token', { get, enumerable: true }))))).toBeNull(); expect(get).not.toHaveBeenCalled()
    for (const v of [null, 'x', 1, () => {}, Object.freeze([]), Object.freeze(Object.assign(Object.create({}), good)), Object.freeze({ ...good, [Symbol('x')]: 1 })]) expect(readHost(windowWith(v))).toBeNull()
  })
})

describe('nobody else can be the host', () => {
  it('a property of the window that somebody could have set later is not it', () => {
    const o = Object.freeze({ ...good })
    expect(readHost(windowWith(o, { desc: { writable: true } }))).toBeNull(); expect(readHost(windowWith(o, { desc: { configurable: true } }))).toBeNull()
    const plain = { location: { origin: APP_ORIGIN }, moteHost: o }; plain.top = plain
    expect(readHost(plain)).toBeNull()
  })
  it('nor is what a frame’s name or an element’s id puts there: that is inherited', () => {
    const win = Object.create({ moteHost: Object.freeze({ ...good }) }, { location: { value: { origin: APP_ORIGIN } } }); Object.defineProperty(win, 'top', { value: win })
    expect(win.moteHost.port).toBe(43117); expect(readHost(win)).toBeNull()
  })
  it('a frame has none: it is not the top window, and a plugin’s has an opaque origin', () => {
    expect(read({}, { top: {} })).toBeNull(); expect(read({}, { origin: 'null' })).toBeNull()
    const win = { location: { origin: APP_ORIGIN }, get top () { throw new Error('denied') } }
    expect(readHost(win)).toBeNull()
  })
})

describe('at the app’s origin there is a host or an error', () => {
  const page = (value, origin = APP_ORIGIN) => {
    const win = windowWith(value, { origin }); const main = { replaceChildren: vi.fn() }; const gone = vi.fn(async () => true)
    win.document = { querySelector: () => main, createElement: () => ({ style: {}, setAttribute () {} }), body: { replaceChildren: vi.fn() } }
    win.navigator = { serviceWorker: { getRegistrations: vi.fn(async () => [{ unregister: gone }, { unregister: gone }]), register: vi.fn() } }
    return { win, main, gone, sw: win.navigator.serviceWorker, body: win.document.body }
  }
  it.each([[{ app: '0.1.0-debug' }], [{ more: 1 }], [undefined]])('%o: the page says so, and nothing that needs the host runs', async over => {
    const { win, main, gone, body } = page(over && Object.freeze({ ...good, ...over }))
    expect(() => startHost(win)).toThrow(/could not start/)
    expect(main.replaceChildren.mock.calls[0][0].textContent).toMatch(/Close Mote and open it again/); expect(body.replaceChildren).toHaveBeenCalledWith(main)
    await vi.waitFor(() => expect(gone).toHaveBeenCalledTimes(2))
  })
  it('a valid host: nothing is drawn, a service worker found there still goes', async () => {
    const { win, main, gone } = page(Object.freeze({ ...good }))
    expect(startHost(win).port).toBe(43117); expect(main.replaceChildren).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(gone).toHaveBeenCalledTimes(2))
    win.navigator = {}; expect(startHost(win).port).toBe(43117)
    win.navigator = { serviceWorker: { getRegistrations () { throw new Error('off') } } }; expect(startHost(win).port).toBe(43117)
  })
  it('any other origin: null, and its service worker is left alone', () => {
    const { win, main, sw } = page(Object.freeze({ ...good }), 'https://mote.watch')
    expect(startHost(win)).toBeNull(); expect(sw.getRegistrations).not.toHaveBeenCalled(); expect(main.replaceChildren).not.toHaveBeenCalled()
  })
  it('every place that registers a service worker asks for the host first', () => {
    for (const p of ['js/app.js', 'remote/remote.js']) {
      const t = SOURCE[p]; expect(t.match(/if \(.*workerSupported\(/g), p).toEqual(['if (!HOST && workerSupported('])
      expect(t, p).toMatch(/import \{ HOST\b.*host\.js'/)
    }
    expect(SOURCE['js/engine.js']).toMatch(/if \(HOST\) return false/)
  })
})

describe('calls to the app', () => {
  afterEach(() => vi.useRealTimers())
  const line = opts => { const port = { postMessage: vi.fn() }; return { port, ch: createChannel(port, opts), hear: m => port.onmessage({ data: typeof m === 'string' ? m : JSON.stringify(m) }) } }
  it('each answer goes to its own call', async () => {
    const { port, ch, hear } = line()
    const [a, b] = [ch.ask('update.check'), ch.ask('update.install', { x: 1 })]
    expect(port.postMessage.mock.calls.map(c => JSON.parse(c[0]))).toEqual([{ id: 1, do: 'update.check' }, { id: 2, do: 'update.install', args: { x: 1 } }])
    hear({ id: 2, ok: false, error: 'network' }); hear({ id: 1, ok: true, value: 7 }); hear({ id: 1, ok: false })
    await expect(a).resolves.toBe(7); await expect(b).rejects.toThrow('network')
  })
  it('odd messages are nothing; a refusal without a word is one', async () => {
    const { ch, port, hear } = line(); const a = ch.ask('x')
    for (const m of ['{', 'null', '3', '{"id":9,"ok":true}', 'x'.repeat(70000)]) hear(m)
    port.onmessage({ data: { id: 1, ok: true } })
    hear({ id: 1 }); await expect(a).rejects.toThrow('refused')
  })
  it('no answer, or a port that throws', async () => {
    vi.useFakeTimers()
    const { ch, port } = line({ wait: 1000 }); const a = expect(ch.ask('x')).rejects.toThrow('timeout')
    await vi.advanceTimersByTimeAsync(1000); await a
    port.postMessage = () => { throw new Error('gone') }; await expect(ch.ask('x')).rejects.toThrow('gone')
  })
  it('events reach who listens', () => {
    const { ch, hear } = line(); const got = []
    hear({ event: 'update', value: 0 }); ch.on('update', v => got.push(['a', v])); ch.on('update', v => got.push(['b', v]))
    hear({ event: 'update', value: 1 }); hear({ event: 'other', value: 2 })
    expect(got).toEqual([['a', 1], ['b', 1]])
  })
  it('the update: asked for once at load, then listened to; no answer is no news', async () => {
    const { port, ch, hear } = line(); const heard = vi.fn(); watchUpdate(ch, heard)
    expect(port.postMessage.mock.calls.map(c => JSON.parse(c[0]))).toEqual([{ id: 1, do: 'update.state' }])
    hear({ id: 1, ok: true, value: { phase: 'found' } }); await vi.waitFor(() => expect(heard).toHaveBeenCalledTimes(1))
    hear({ event: 'update', value: { phase: 'ready' } }); expect(heard.mock.calls.map(c => c[0].phase)).toEqual(['found', 'ready'])
    const b = line(); const none = vi.fn(); watchUpdate(b.ch, none); b.hear({ id: 1, ok: false, error: 'unknown' })
    await new Promise(resolve => setTimeout(resolve, 0)); expect(none).not.toHaveBeenCalled()
  })
  it('only inside the app, and only what it offers', () => {
    const win = { moteHostPort: { postMessage () {} } }
    expect(channelFor(win, 'update')).toBeNull(); expect(channelFor(win, 'update', { can: ['open'] })).toBeNull()
    expect(channelFor({}, 'update', { can: ['update'] })).toBeNull(); expect(channelFor(win, 'update', { can: ['update'] })).toHaveProperty('ask')
  })
  it('one channel for each port, whatever it is asked for', () => {
    const win = { moteHostPort: { postMessage () {} } }; const host = { can: ['update', 'save'] }
    expect(channelFor(win, 'save', host)).toBe(channelFor(win, 'update', host))
  })
})

describe('save a copy', () => {
  // the app's side: answers each call at once, says what the test says
  const app = (answer = () => 5) => {
    const calls = []; let ch
    const port = { postMessage: s => { const m = JSON.parse(s); calls.push(m); const v = answer(m); queueMicrotask(() => port.onmessage({ data: JSON.stringify(v instanceof Error ? { id: m.id, ok: false, error: v.message } : { id: m.id, ok: true, value: v }) })) } }
    const saver = createSaver(ch = createChannel(port))
    return { saver, ch, calls, say: v => port.onmessage({ data: JSON.stringify({ event: 'save', value: v }) }), asked: n => vi.waitFor(() => expect(calls).toHaveLength(n)) }
  }
  const settled = () => new Promise(resolve => setTimeout(resolve, 0))
  const part = { hash: 'a'.repeat(40), index: 2, name: 'film.mp4' }
  it('a file: started once, how far it is, saved', async () => {
    const { saver, calls, say } = app(); const started = vi.fn(); const progress = vi.fn()
    const done = saver.file({ ...part, url: 'x' }, { started, progress }); await settled()
    expect(calls).toEqual([{ id: 1, do: 'save.file', args: part }])
    say({ id: 4, phase: 'saved' }); say(null); say({ id: 5, phase: 'saving', done: null }); say({ id: 5, phase: 'saving', done: 70 }); say({ id: 5, phase: 'odd' }); say({ id: 5, phase: 'saved' })
    await expect(done).resolves.toBe(true)
    expect(started).toHaveBeenCalledTimes(1); expect(progress.mock.calls).toEqual([[70]])
  })
  it('the user went back, it failed, the app refuses', async () => {
    const { saver, say } = app()
    let done = saver.file(part); await settled(); say({ id: 5, phase: 'cancelled' }); await expect(done).resolves.toBe(false)
    done = saver.file(part); await settled(); say({ id: 5, phase: 'saving', done: 1 }); say({ id: 5, phase: 'failed', error: 'write' }); await expect(done).rejects.toThrow('write')
    done = saver.file(part); await settled(); say({ id: 5, phase: 'failed' }); await expect(done).rejects.toThrow('refused')
    await expect(app(() => new Error('busy')).saver.file(part)).rejects.toThrow('busy')
  })
  it('pressing download again stops it, also when that was before the app answered', async () => {
    const { saver, calls, say, asked } = app(); const stop = new AbortController()
    const done = saver.file(part, { signal: stop.signal }); await settled(); stop.abort(); await asked(2)
    expect(calls[1]).toMatchObject({ do: 'save.cancel', args: { id: 5 } }); say({ id: 5, phase: 'cancelled' }); await expect(done).resolves.toBe(false)
    const early = app(); early.saver.file(part, { signal: AbortSignal.abort() }); await early.asked(2); expect(early.calls[1].do).toBe('save.cancel')
  })
  it('bytes go over in pieces that fit a message, and come out the same', async () => {
    const bytes = Uint8Array.from({ length: 70000 }, (_, i) => i * 7); const { saver, calls, say, asked } = app()
    const done = saver.bytes(bytes, 'library.mote'); await asked(4); say({ id: 5, phase: 'saving' }); say({ id: 5, phase: 'saved' }); await expect(done).resolves.toBe(true)
    expect(calls[0]).toMatchObject({ do: 'save.begin', args: { name: 'library.mote', size: 70000 } })
    const back = calls.slice(1).map(c => { expect(JSON.stringify(c).length).toBeLessThan(65536); expect(c.args.id).toBe(5); return atob(c.args.data) }).join('')
    expect(Uint8Array.from(back, c => c.charCodeAt(0))).toEqual(bytes)
    await expect(app(m => m.do === 'save.put' ? new Error('refused') : 5).saver.bytes(bytes, 'x')).rejects.toThrow('refused')
  })
  it('each failure has words', () => {
    for (const w of ['busy', 'read', 'write', 'lost', 'timeout']) expect(saveFailed(new Error(w)), w).toMatch(/^Not saved\. .{10,}[.?]$/)
    for (const w of [new Error('toString'), undefined]) expect(saveFailed(w)).toBe('Not saved. The app refused it.')
  })
  it('a backup is there before anything is replaced', () => {
    expect(SOURCE['js/app.js']).toMatch(/if \(!await downloadBytes\(bytes, libFileName\(new Date\(\), 'before-import'\)\)\) throw/)
  })
})

describe('what another app handed over', () => {
  // items: what waits in the app; a file's bytes come in pieces of `piece`
  const app = (items, piece = 32768) => {
    const c = { asked: [], on: (_, fn) => { c.say = fn }, ask: async (what, args) => {
      c.asked.push(what)
      if (what === 'take.next') return items.shift() ?? null
      if (!c.bytes || args.at >= c.bytes.length) throw new Error('refused')
      return btoa(String.fromCharCode(...c.bytes.subarray(args.at, args.at + piece)))
    } }
    return c
  }
  const ears = () => ({ text: vi.fn(), file: vi.fn(), failed: vi.fn() })
  it('nothing waits: nothing happens', async () => {
    const on = ears(); await createTaker(app([]), on)
    for (const f of Object.values(on)) expect(f).not.toHaveBeenCalled()
  })
  it('text at the start, and more when the app says so', async () => {
    const items = [{ text: 'magnet:?a' }]; const c = app(items); const on = ears()
    await createTaker(c, on); items.push({ text: 'b' }); await c.say()
    expect(on.text.mock.calls).toEqual([['magnet:?a'], ['b']])
  })
  it('one that comes while another is read is not forgotten', async () => {
    const items = [{ text: 'a' }]; const c = app(items); const on = ears()
    on.text.mockImplementationOnce(async () => { items.push({ text: 'b' }); await c.say() })
    await createTaker(c, on); expect(on.text.mock.calls).toEqual([['a'], ['b']])
  })
  it('a file comes in pieces and is the same', async () => {
    const c = app([{ id: 3, kind: 'torrent', size: 70000 }, { id: 4, kind: 'library', size: 70000 }]); c.bytes = Uint8Array.from({ length: 70000 }, (_, i) => i * 7)
    const on = ears(); await createTaker(c, on); await c.say()
    expect(on.file.mock.calls.map(([f]) => f.name)).toEqual(['shared.torrent', 'shared.mote'])
    expect(new Uint8Array(await on.file.mock.calls[0][0].arrayBuffer())).toEqual(c.bytes)
    expect(c.asked.filter(w => w === 'take.part')).toHaveLength(6)
  })
  it('one that breaks off is said, and the next one still opens', async () => {
    const items = [{ id: 3, kind: 'torrent', size: 9 }]; const c = app(items); const on = ears()
    await createTaker(c, on); expect(on.failed).toHaveBeenCalledTimes(1); expect(on.file).not.toHaveBeenCalled()
    c.bytes = new Uint8Array(0); items.push({ id: 4, kind: 'torrent', size: 9 }); await c.say(); expect(on.failed).toHaveBeenCalledTimes(2)
    items.push({ text: 'a' }); await c.say(); expect(on.text).toHaveBeenCalledWith('a')
  })
  it('the page looks at shared text as at a web page\'s: no link with a key', () => {
    const app = SOURCE['js/app.js']; const taker = app.slice(app.indexOf('function askHanded'), app.indexOf('remotes (pad-*.js) */'))
    expect(taker).toContain('handedText(text)'); expect(taker).not.toMatch(/openInput|openLink|linkIn|autoplay/)
    // all three kinds behind the question
    expect(taker.match(/openLibraryFiles|openTorrentFile|location\.hash = /g)).toHaveLength(3)
    expect(taker).toMatch(/press\.disabled = true\n\s*setTimeout\(/)
    expect(taker.match(/askHanded\([^\n]+=> (openLibraryFiles|openTorrentFile|\{ if)/g)).toHaveLength(3)
  })
})

describe('what plays, for the app', () => {
  const line = (answer = () => Promise.resolve()) => {
    const heard = []; const c = { heard, ask: (what, args) => { heard.push([what, args.playing, args.at, ...(args.held ? ['held'] : [])]); return answer() }, on: (_, fn) => { c.say = fn } }
    return c
  }
  it('is said when it changes, and once at first: the page before this one may have played', () => {
    const c = line(); const tell = createNow(c, {})
    tell(false); tell(false); tell(true); tell(true); tell(false)
    expect(c.heard).toEqual([['now.state', false, 0], ['now.state', true, 0], ['now.state', false, 0]])
  })
  it('is said again when the app did not hear it', async () => {
    const c = line(() => Promise.reject(new Error('timeout'))); const tell = createNow(c, {})
    tell(true); await new Promise(resolve => setTimeout(resolve, 0)); tell(true); expect(c.heard).toHaveLength(2)
  })
  it('says once a minute that it moves, and nothing while it stands still', () => {
    let at = 1000; const c = line(); const tell = createNow(c, {}, () => at)
    tell(true, 5.7); at += 59999; tell(true, 65); at += 1; tell(true, 66.2); at += 60000; tell(true, 66.9); tell(false, 80); at += 60000; tell(false, 90); tell(true, NaN)
    expect(c.heard.map(h => h.slice(1))).toEqual([[true, 5], [true, 66], [false, 80], [true, 0]])
  })
  it('says of a pause whether it can be played on from there, and when that is over', () => {
    const c = line(); const tell = createNow(c, {})
    tell(true, 5, true); tell(false, 6, true); tell(false, 6, true); tell(false, 0, false); tell(false, 0)
    expect(c.heard.map(h => h.slice(1))).toEqual([[true, 5], [false, 6, 'held'], [false, 0]])
  })
  it('hears the user\'s pause, stop and play, and that the page is out of sight and back; nothing else', () => {
    const on = { pause: vi.fn(), stop: vi.fn(), play: vi.fn(), leave: vi.fn(), seen: vi.fn() }; const c = line(); createNow(c, on)
    for (const v of [null, {}, { do: 'dance' }, { do: 'constructor' }]) c.say(v)
    expect([on.pause, on.stop, on.play, on.leave, on.seen].flatMap(f => f.mock.calls)).toEqual([])
    c.say({ do: 'pause' }); c.say({ do: 'stop' }); c.say({ do: 'play' }); c.say({ do: 'leave' }); c.say({ do: 'seen' })
    for (const f of Object.values(on)) expect(f).toHaveBeenCalledTimes(1)
  })
})

describe('Android’s back button', () => {
  it.each([
    [{ escape: 'close-modal', depth: 3 }, 'close-modal'], [{ escape: 'dock-full' }, 'dock-full'], [{ escape: 'close-menu', depth: 1 }, 'close-menu'],
    [{ escape: 'close-theater', depth: 1 }, 'back'], [{ escape: 'close-theater' }, 'close-theater'], [{ depth: 2 }, 'back'], [{}, null], [undefined, null]
  ])('%o: %s', (at, does) => expect(backStep(at)).toBe(does))
})

describe('updates', () => {
  const gh = { channel: 'github', app: '0.1.0', can: ['update'] }; const play = { ...gh, channel: 'play' }
  it('what the app says is checked', () => {
    expect(updateState({ phase: 'found', version: '0.2.0', done: 0.5, error: 'x' })).toEqual({ phase: 'found', version: '0.2.0', done: 0.5, error: 'x', auto: null, at: null, named: null, dated: null, size: null })
    for (const v of [null, 1, 'x', { phase: 'constructor', version: '<b>', done: 2, error: {} }]) expect(updateState(v)).toEqual({ phase: 'idle', version: null, done: null, error: null, auto: null, at: null, named: null, dated: null, size: null })
  })
  it('the Play version never names or links anything else', () => {
    for (const phase of ['idle', 'checking', 'latest', 'found', 'downloading', 'ready', 'failed']) {
      const r = updateRow(play, updateState({ phase, version: '0.2.0' }))
      expect(r.link).toBeNull(); expect(JSON.stringify(r)).not.toMatch(/github/i); expect(r.line).toBe('Mote 0.1.0. Updates come through Google Play.')
    }
  })
  it('a version that cannot look for updates says where they are, without a button', () => {
    const r = updateRow({ ...gh, can: [] }, updateState({ phase: 'found', version: '0.2.0' }))
    expect(r).toMatchObject({ button: null, text: '', link: { href: 'https://github.com/JaminB/mote/releases' } }); expect(r.line).toMatch(/does not update itself/)
  })
  it('each phase', () => {
    const at = o => { const r = updateRow(gh, updateState(o)); return [r.text, r.button.label, r.button.call, r.busy] }
    expect(at(null)).toEqual(['', 'check for updates', 'update.check', false])
    expect(at({ phase: 'checking' })).toEqual(['checking…', 'check for updates', 'update.check', true])
    expect(at({ phase: 'latest' })).toEqual(['0.1.0 is the latest', 'check for updates', 'update.check', false])
    expect(at({ phase: 'found', version: '0.2.0' })).toEqual(['0.2.0 is out', 'update to 0.2.0', 'update.install', false])
    expect(at({ phase: 'found', version: '0.2.0', size: 23e6 })[0]).toMatch(/^0\.2\.0 is out · 2\d(\.\d+)? Mi?B$/)
    for (const size of [0, -1, 'x', 1e99]) expect(at({ phase: 'found', version: '0.2.0', size })[0]).toBe('0.2.0 is out')
    expect(at({ phase: 'found' })).toEqual(['a new version is out', 'update', 'update.install', false])
    expect(at({ phase: 'downloading', version: '0.2.0', done: 0.456 })[0]).toBe('downloading 0.2.0 · 45%. Keep Mote open.'); expect(at({ phase: 'downloading' })[0]).toBe('downloading a new version. Keep Mote open.')
    expect(at({ phase: 'ready', version: '0.2.0' })).toEqual(['0.2.0 is ready. Android closes Mote to install it: open it again afterwards.', 'restart to finish', 'update.install', false])
    expect(at({ phase: 'ready', version: '0.2.0', error: 'busy' })).toEqual([expect.stringMatching(/^Something still plays/), 'restart to finish', 'update.install', false])
    expect(at({ phase: 'ready', version: '0.2.0', error: 'toString' })[0]).toMatch(/^0\.2\.0 is ready/)
    expect(at({ phase: 'failed', error: 'signature' })).toEqual(['Not signed by Mote. Nothing was changed.', 'try again', 'update.check', false])
    for (const error of [null, 'toString']) expect(at({ phase: 'failed', error })[0]).toBe('The update failed. Nothing was changed.')
    expect(updateRow(gh).text).toBe('')
  })
  it('the daily look and the last answer: only from an app that says them, and never in the Play version', () => {
    const s = updateState({ phase: 'latest', auto: false, at: 5, named: '0.1.0' })
    const r = updateRow(gh, s, ms => 'at ' + ms)
    expect(r.auto.on).toBe(false); expect(r.auto.note).toMatch(/asks GitHub, at most once a day/); expect(r.last).toBe('Last answer: at 5, the newest was 0.1.0.')
    expect(updateRow(gh, s).last).toMatch(/^Last answer: .+, the newest was 0\.1\.0\.$/)
    const dated = d => updateRow(gh, updateState({ ...s, dated: d }), ms => 'at ' + ms, ms => 'day ' + ms).last
    expect(dated('2026-12-03')).toBe('Last answer: at 5, the newest was 0.1.0 of day ' + Date.UTC(2026, 11, 3) + '.')
    for (const d of ['2026-13-03', '3 December', '<b>', 7]) expect(dated(d)).toBe('Last answer: at 5, the newest was 0.1.0.')
    expect(updateRow(gh, updateState({ ...s, dated: '2026-12-03' })).last).toMatch(/ 0\.1\.0 of .*2026.*\.$/)
    for (const [h, v] of [[gh, null], [gh, { auto: 'yes', at: '5', named: '0.1.0' }], [gh, { at: 5, named: '<b>' }], [gh, { at: 1e99, named: '0.1.0' }], [play, s], [{ ...gh, can: [] }, s]]) {
      expect(updateRow(h, updateState(v))).toEqual(expect.objectContaining({ auto: null, last: null }))
    }
  })
})

describe('the page inside the app', () => {
  it('links for others open the public page, never the app’s own origin', () => {
    const loc = { origin: APP_ORIGIN, pathname: '/index.html', protocol: 'https:', hostname: 'appassets.androidplatform.net' }
    expect(linkBase(loc, 'https://example.org/mote')).toBe('https://example.org/mote/')
    for (const site of [undefined, null, 'http://x', 'javascript:1']) expect(linkBase(loc, site)).toBe(PUBLIC_PAGE)
  })
  it('without its bridge it waits for it and offers none', () => {
    for (const x of [{}, { declined: true }, { webrtc: false }, { platform: 'android' }, { empty: false }]) {
      expect(['home', 'torrent', 'other'].map(view => bridgeNotice({ app: true, view, ...x }))).toEqual(['looking', 'looking', 'none'])
    }
    expect(bridgeNotice({ app: true, bridge: true })).toBe('none')
    expect(bridgeMark({ app: true })).toMatchObject({ guide: false, live: false, href: '#/settings/bridge', text: LOOK_TEXT.pill }); expect(bridgeMark({ app: true, bridge: true }).live).toBe(true)
    expect([0, 20000].map(waited => lookWords({ waited, silent: 'open it again' }))).toEqual([LOOK_TEXT.line, 'open it again']); expect(lookWords({ held: true, silent: 'x' })).toBe(LOOK_TEXT.held)
  })
  it('the front page: headline, field and plugins, nothing about the bridge', () => {
    const facts = { platform: 'android', empty: true, installed: [], webrtc: false }
    for (const x of [{}, { bridge: true }, { looking: true }, { declined: true }]) expect(appFrontModel({ ...facts, ...x })).toMatchObject({ whole: true, box: true, bridge: null, lead: FRONT_TEXT.leadApp, plugins: { list: FRONT_PLUGINS } })
    expect(appFrontModel({ ...facts, empty: false })).toBeNull(); expect(appFrontModel({ ...facts, empty: false, about: true }).whole).toBe(true)
    expect(frontModel(facts).bridge).not.toBeNull()
  })
  it('the front page of the version from Google Play leaves Subtitles and Proxy Finder out; the other one and a browser do not', () => {
    const names = m => m.plugins.list.map(p => p.name); const facts = { empty: true, installed: [] }
    expect(names(appFrontModel(facts, 'play'))).toEqual(['Free to Share', 'Cast and facts', 'Music Visualizer'])
    for (const m of [appFrontModel(facts, 'github'), frontModel(facts)]) expect(names(m)).toEqual(['Free to Share', 'Subtitles', 'Cast and facts', 'Music Visualizer', 'Proxy Finder'])
  })
  it('the bridge’s page: no start at login, its place, its updates, its own cache default', () => {
    const settings = { autostart: true, cacheLimit: null }
    const info = { settings, install: { state: 'embedded', path: null }, update: { can: false, why: 'host' }, cacheDefault: 8e9 }
    const fields = i => settingsModel(i).flatMap(g => g.fields)
    expect(ownedByApp(info)).toBe(true); expect(fields(info).map(f => f.key)).toEqual(['cacheLimit']); expect(fields(info)[0].empty).toBe('default (8 GB)')
    expect(installLine(info)).toBe('part of the Mote app'); expect(updateModel(info)).toMatchObject({ action: null, text: 'Updates come with the Mote app.' })
    const other = { settings, install: { state: 'installed', path: 'x' } }
    expect(ownedByApp(other) || ownedByApp(null)).toBe(false); expect(fields(other).map(f => f.key)).toEqual(['cacheLimit', 'autostart']); expect(fields(other)[0].empty).toBe('default (20 GB)')
  })
})
