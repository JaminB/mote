// remote/remote.js itself, mounted over the small DOM of fakedom.js with a stand-in connection: what its rules
// (tested in pad-*.test.js) are wired to. The other window of the browser is played by the test.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { El, doc, h as make } from './fakedom.js'
import { newHost, newPad, checkPhone, addTv, usedTv, pairLink, MAX_TVS } from '../js/pad-pair.js'
import { turns } from '../js/pad-mount.js'
import { REPEAT_MS } from '../js/pad-remote.js'

const tries = [] // connectPad's: { opts, yes(session), no(code) }
import { stepText } from '../js/otherstep.js'
vi.mock('../js/pad-client.js', () => ({
  connectPad: opts => new Promise((resolve, reject) => {
    const sess = { name: 'Den', f: 3, sent: [], send: m => sess.sent.push(m), close: vi.fn() }
    tries.push({ opts, sess, yes: () => resolve(sess), no: code => reject(Object.assign(new Error(code), { code })) })
  })
}))
const toasts = []
vi.mock('../js/ui.js', () => ({ h: (...a) => make(...a), icon: () => make('svg', {}, make('path')), toast: t => toasts.push(t), modal: () => () => {}, stepLine: s => make('span', { class: 'onstep' }, stepText(s)) }))

// what remote.js asks of an element beyond fakedom's
const box = { left: 0, top: 0, width: 400, height: 700 }
Object.defineProperties(El.prototype, {
  hidden: { get () { return 'hidden' in this.attrs }, set (v) { if (v) this.attrs.hidden = ''; else delete this.attrs.hidden } },
  className: { get () { return this.attrs.class || '' }, set (v) { this.attrs.class = v } },
  classList: {
    get () {
      const all = () => new Set((this.attrs.class || '').split(/\s+/).filter(Boolean)); const put = s => { this.attrs.class = [...s].join(' ') }
      return {
        add: (...c) => put(new Set([...all(), ...c])),
        remove: (...c) => { const s = all(); c.forEach(x => s.delete(x)); put(s) },
        toggle: (c, on = !all().has(c)) => { const s = all(); on ? s.add(c) : s.delete(c); put(s) },
        contains: c => all().has(c)
      }
    }
  },
  dataset: { get () { return new Proxy(this.attrs, { get: (t, k) => t['data-' + k], set: (t, k, v) => { t['data-' + k] = String(v); return true } }) } },
  textContent: { get () { return this.children.map(c => c.isText ? c.text : c.textContent).join('') }, set (v) { this.replaceChildren(v) } },
  firstChild: { get () { return this.children[0] } },
  offsetWidth: { value: 0 }
})
Object.assign(El.prototype, {
  getBoundingClientRect: () => box, getClientRects: () => [box], setPointerCapture () {}, scrollIntoView () {},
  removeAttribute (k) { delete this.attrs[k] },
  toggleAttribute (k, on) { if (on) this.attrs[k] = ''; else delete this.attrs[k] },
  closest (sel) { for (let p = this; p?.tagName; p = p.parent) if (p.matches(sel)) return p; return null }
})

const STORE = 'mote:pad'
class Peer {}
const settle = () => vi.advanceTimersByTimeAsync(0)
let store, layer, document, window, said, channel, link, other, mounted
const S = () => window.__remote.S
const saved = () => JSON.parse(store.get(STORE))
const say = m => channel.onmessage({ data: structuredClone(m) }) // from the other window

beforeEach(async () => {
  vi.useFakeTimers({ now: 1e6 })
  tries.length = toasts.length = 0; said = []; store = new Map()
  layer = make('section'); layer.clientWidth = 400; layer.clientHeight = 700
  document = doc(layer, make('div', { id: 'modal', hidden: true })); document.visibilityState = 'visible'
  document.getElementById = id => document.querySelector('#' + id); document.activeElement = layer
  window = make('window'); Object.assign(window, { isSecureContext: true, RTCPeerConnection: Peer, crypto: globalThis.crypto })
  for (const [k, v] of Object.entries({
    document,
    window,
    localStorage: { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) },
    navigator: { webdriver: true, onLine: true, userAgent: '', maxTouchPoints: 0 },
    location: { href: 'https://mote.test/', origin: 'https://mote.test', hash: '' },
    RTCPeerConnection: Peer,
    WebSocket: class {},
    matchMedia: () => ({ matches: false }),
    BroadcastChannel: class { constructor () { channel = this } postMessage (m) { said.push(m) } close () { this.shut = true } }
  })) vi.stubGlobal(k, v)
  const host = newHost(); const pad = newPad()
  link = () => pairLink('https://mote.test/remote/', { room: host.room, ...newPad() })
  store.set(STORE, JSON.stringify(usedTv(addTv(null, { room: host.room, ...pad }, 1), host.room, 'Den', 2)))
  other = turns()
  mounted = (await import('../remote/remote.js')).mountRemote(layer)
  await settle()
})
afterEach(() => { mounted.close(); vi.useRealTimers(); vi.unstubAllGlobals() })

const connected = async () => { tries.at(-1).yes(); await settle(); expect(S().state).toBe('live'); return tries.at(-1) }
const claim = () => { vi.advanceTimersByTime(10); return other.claim(S().tv.room) }

describe('one connection, two windows', () => {
  it('a claim is not enough to take it: the other window has to be connected', async () => {
    const t = await connected()
    expect(said.at(-1)).toMatchObject({ got: true })
    say(claim())
    expect([S().state, t.sess.close.mock.calls.length]).toEqual(['live', 0])
    say(other.have())
    expect([S().state, t.sess.close.mock.calls.length]).toEqual(['elsewhere', 1])
    await vi.advanceTimersByTimeAsync(120000); expect(tries).toHaveLength(1) // and it does not try again by itself
  })
  it('closed by the Mote for the other window: used there', async () => {
    const t = await connected(); say(claim()); t.opts.onClose()
    expect(S().state).toBe('elsewhere')
  })
  it('the other gave up: a break is a break, and is mended', async () => {
    const t = await connected(); say(claim()); say(other.giveUp()); t.opts.onClose()
    expect(S().state).toBe('lost')
    await vi.advanceTimersByTimeAsync(1000); expect(tries).toHaveLength(2)
  })
  it('a try gives way at once, and is ended: it cannot push the other out later', () => {
    say(claim())
    expect([S().state, tries[0].opts.signal.aborted]).toEqual(['elsewhere', true])
  })
  it.each([['closed', () => window, 'pagehide'], ['put to sleep', () => document, 'freeze']])('a window %s while it tries says so; one that is connected does not', async (_, on, type) => {
    on().dispatch(type); expect(said.at(-1)).toMatchObject({ end: true })
    await connected(); const n = said.length
    on().dispatch(type); expect(said).toHaveLength(n)
  })
  it('a try that fails says so', async () => {
    tries[0].no('unreachable'); await settle()
    expect([S().state, said.at(-1).end]).toEqual(['apart', true])
  })
})

describe('ending it', () => {
  it('close() ends the try under way and leaves no timer', async () => {
    mounted.close()
    expect(tries[0].opts.signal.aborted).toBe(true); expect(channel.shut).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })
  it('and the connection', async () => { const t = await connected(); mounted.close(); expect(t.sess.close).toHaveBeenCalledTimes(1) })
})

describe('a refused pairing', () => {
  const pair = async () => {
    layer.querySelector('.r-who') // the head is drawn
    mounted.ask((await import('../js/pad-pair.js')).parsePair(link())); layer.querySelector('form').dispatch('submit', { preventDefault () {} }); await settle()
  }
  const refused = async () => { tries.at(-1).no('used'); await settle() }
  it('gives back the one that worked and keeps what another window paired meanwhile', async () => {
    const before = saved().tvs[0]; await pair()
    expect(saved().tvs[0].id).not.toBe(before.id)
    const b = { room: newHost().room, ...newPad() }
    store.set(STORE, JSON.stringify(addTv(saved(), b, Date.now())))
    await refused()
    expect(saved().tvs.map(t => t.id).sort()).toEqual([before.id, b.id].sort())
    expect(S().tv.id).toBe(before.id); expect(toasts).toHaveLength(1)
  })
  it('another Mote forgotten meanwhile: what the pairing pushed out of the full list still comes back', async () => {
    let rec = saved(); while (rec.tvs.length < MAX_TVS) rec = addTv(rec, { room: newHost().room, ...newPad() }, 10 + rec.tvs.length)
    store.set(STORE, JSON.stringify(rec)); window.dispatch('storage', { key: STORE })
    const oldest = rec.tvs.at(-1); const other = rec.tvs[3]
    const p = { room: newHost().room, ...newPad() }
    mounted.ask(p); layer.querySelector('form').dispatch('submit', { preventDefault () {} }); await settle()
    expect(saved().tvs.some(t => t.id === oldest.id)).toBe(false)
    mounted.forget(other.room); await refused()
    expect(saved().tvs.map(t => t.id).sort()).toEqual(rec.tvs.filter(t => t !== other).map(t => t.id).sort())
  })
  it('a stored list that cannot be read does not replace the one in memory', async () => {
    const { inst, tvs: [before] } = saved(); await pair(); store.set(STORE, '{"v":1,"tv')
    await refused()
    expect(saved()).toEqual(checkPhone({ ...saved(), inst })); expect(saved().tvs).toEqual([before])
  })
})

describe('mounted again, with the pairing not connected yet', () => {
  const mount = async (opts = {}) => { tries.length = said.length = 0; mounted = (await import('../remote/remote.js')).mountRemote(layer, opts); await settle() }
  const pairing = async () => (await import('../js/pad-pair.js')).parsePair(link())
  it('refused after a reload: the one that worked comes back and is used', async () => {
    const before = saved().tvs[0]; store.set(STORE, JSON.stringify(addTv(saved(), await pairing(), Date.now())))
    expect(saved().tvs[0].was.id).toBe(before.id)
    await mount(); tries[0].no('used'); await settle()
    expect(saved().tvs).toEqual([before]); expect(tries.at(-1).opts.tv.id).toBe(before.id); expect(toasts).toHaveLength(1)
    tries.at(-1).no('gone'); await settle(); expect(S().state).toBe('gone') // that one refused too: said, not tried for ever
  })
  it('opened with a link: asks, and contacts nothing before "pair"', async () => {
    await mount({ pair: await pairing() })
    expect(layer.querySelector('form').attrs.id).toBe('r-pairing')
    document.dispatch('visibilitychange'); await settle()
    expect([tries.length, said.filter(m => !m.end)]).toEqual([0, []]) // the mount before this one says it ends
  })
  it('opened with this very Mote\'s link: refused, and the remote opens as usual', async () => {
    const own = { room: newHost().room, ...newPad() }
    await mount({ pair: own, own: () => [own.room] })
    expect([tries.length, toasts.length, S().tv.name]).toEqual([1, 1, 'Den'])
  })
  it('a link while it tries: the try ends and says so; one while connected: it is no longer', async () => {
    const now = vi.fn(); await mount({ onChange: now })
    mounted.ask(await pairing())
    expect([tries[0].opts.signal.aborted, said.at(-1).end, S().state]).toEqual([true, true, 'idle'])
    layer.querySelectorAll('button').find(b => b.textContent === 'cancel').dispatch('click'); await settle()
    expect(tries).toHaveLength(2); await connected(); expect(now).toHaveBeenLastCalledWith(expect.objectContaining({ live: true }))
    mounted.ask(await pairing())
    expect(tries[1].sess.close).toHaveBeenCalledTimes(1); expect(now).toHaveBeenLastCalledWith({ room: '', live: false })
    document.dispatch('visibilitychange'); window.dispatch('online'); await settle(); expect(tries).toHaveLength(2)
  })
})

it('a damaged install id: the Motes stay in the record, under a new one', async () => {
  mounted.close(); const { inst, tvs } = saved(); store.set(STORE, JSON.stringify({ ...saved(), inst: 'x' }))
  mounted = (await import('../remote/remote.js')).mountRemote(layer); await settle()
  expect(saved().tvs).toEqual(tvs); expect(saved().inst).not.toBe(inst); expect(S().tv.name).toBe('Den')
})

describe('forgetting a Mote', () => {
  it('ends the connection to it, and it is gone from the record', async () => {
    const { sess } = await connected(); mounted.forget(S().tv.room)
    expect([saved().tvs, S().tv, S().state, sess.close.mock.calls.length]).toEqual([[], null, 'idle', 1])
  })
  it('not saved: said, and nothing changed, so that it can be tried again', async () => {
    const { sess } = await connected(); const { room } = S().tv; const put = store.set
    store.set = () => { throw new Error('full') }
    mounted.forget(room)
    expect([toasts, S().state, S().rec.tvs.length, sess.close.mock.calls.length]).toEqual([['This device could not save that. Nothing changed.'], 'live', 1, 0])
    store.set = put; mounted.forget(room); expect(saved().tvs).toEqual([])
  })
})

it('what is read out goes to the screen it was said on, though another is drawn by then', async () => {
  await connected(); const { live } = S().el; mounted.ask({ room: newHost().room, ...newPad() })
  vi.advanceTimersByTime(60); expect(live.textContent).toBe('Connected to Den.')
})

describe('shuffle and repeat of a song', () => {
  const state = (ack, play) => tries[0].opts.onMessage({ t: 'state', ack, view: 'music', focus: '', typing: null, play: play && { title: 'T', sub: '', pos: 0, dur: 9, paused: true, rate: 1, vol: 1, muted: false, at: Date.now(), art: '', shape: '', prev: true, next: true, fill: false, loading: false, chap: null, subs: [], rates: [], shuffle: false, repeat: '', ...play }, gesture: false, others: [], pivot: 'music', layer: 'page' })
  const chip = k => S().el.modes.find(b => b.attrs['data-k'] === k)
  const both = () => ['shuffle', 'repeat'].map(k => !chip(k).hidden)
  const song = { kind: 'audio', repeat: 'off' }
  it('a press goes out once and shows at once; the page has the last word', async () => {
    const t = await connected(); S().f = 4; state(0, song); expect(both()).toEqual([true, true])
    t.sess.sent.length = 0
    chip('repeat').dispatch('click', { detail: 0 }); chip('shuffle').dispatch('click', { detail: 0 })
    chip('repeat').dispatch('click', { detail: 0 })
    expect(t.sess.sent.map(m => [m.k, m.to])).toEqual([['repeat', 'all'], ['shuffle', true], ['repeat', 'one']])
    expect([chip('repeat').attrs['aria-label'], chip('shuffle').attrs['aria-pressed']]).toEqual(['repeat one', 'true'])
    state(S().seq, song); expect([chip('repeat').attrs['aria-label'], chip('shuffle').attrs['aria-pressed']]).toEqual(['repeat off', 'false'])
    expect('aria-pressed' in chip('repeat').attrs).toBe(false) // its name says which of the three
  })
  it('the focus goes to play when they leave, and is not taken from elsewhere', async () => {
    await connected(); S().f = 4; state(0, song); chip('repeat').focus(); state(0, { ...song, repeat: 'all' })
    expect(document.activeElement).toBe(chip('repeat'))
    state(0, { kind: 'book' }); expect([document.activeElement.attrs['data-k'], S().el.tr.contains(document.activeElement)]).toEqual(['toggle', true])
    layer.focus(); state(0, song); state(0, null); expect(document.activeElement).toBe(layer)
  })
  it('not for a book, for nothing, or on an older Mote', async () => {
    await connected(); S().f = 4
    state(0, { kind: 'book' }); expect(both()).toEqual([false, false])
    state(0, null); expect(both()).toEqual([false, false])
    S().f = 3; state(0, song); expect(both()).toEqual([false, false])
  })
})

describe('a book open on the TV', () => {
  const state = (more = {}) => tries[0].opts.onMessage({ t: 'state', ack: 0, view: 'home', focus: '', typing: null, play: null, gesture: false, others: [], pivot: 'home', layer: 'reader', ...more })
  const pad = () => S().el.bookpad
  const book = { title: 'The Paper Lighthouse', chapter: 'First', pct: 12 }
  it('brings the book’s strip in place of the sections, and each press goes out as its key', async () => {
    const t = await connected(); S().f = 4
    state({ book })
    expect([pad().hidden, S().el.strip.hidden]).toEqual([false, true])
    expect(pad().textContent).toContain('The Paper Lighthouse')
    expect(pad().textContent).toContain('First \u00b7 12 %')
    t.sess.sent.length = 0
    const buttons = pad().querySelectorAll('button')
    for (const b of buttons) b.dispatch('click', { detail: 0 })
    expect(t.sess.sent.map(m => m.k)).toEqual(['page-prev', 'page-next', 'contents', 'larger', 'smaller', 'listen', 'shut'])
  })
  it('goes with the book; a TV that tells of none keeps the sections', async () => {
    const t = await connected(); S().f = 4
    state({ book }); state({ layer: 'page' })
    expect([pad().hidden, S().el.strip.hidden]).toEqual([true, false])
    t.sess.sent.length = 0
    pad().querySelector('button').dispatch('click', { detail: 0 })
    expect(t.sess.sent).toEqual([])
  })
})

describe('the keyboard inside Mote', () => {
  it('a held arrow steps as often as a held button; quick presses all count', async () => {
    const { sess } = await connected()
    sess.sent.length = 0
    tries[0].opts.onMessage({ t: 'state', ack: 0, view: 'home', focus: '', typing: null, play: null, gesture: false, others: [], pivot: 'home', layer: 'page' })
    const key = repeat => layer.dispatch('keydown', { key: 'ArrowDown', target: layer, repeat, preventDefault () {} })
    key(false); for (let i = 0; i < 100; i++) { vi.advanceTimersByTime(30); key(true) }
    expect(sess.sent.length).toBeGreaterThan(20); expect(sess.sent.length).toBeLessThanOrEqual(3000 / REPEAT_MS + 1)
    sess.sent.length = 0; for (let i = 0; i < 5; i++) key(false)
    expect(sess.sent.map(m => m.k)).toEqual(Array(5).fill('down'))
  })
})
