// Adapter: makes the local Rust bridge look like the small slice of the WebTorrent API
// the app uses (torrent: infoHash/ready/files/numPeers/…; file: path/length/stream()/streamURL).
import { parseMagnet } from './codec.js'
import { sharedResolve } from './peek.js'
import { NET_TEXT } from './netitem.js'
import { isPlayKey } from './playlink.js'
import { registry, eventsRetry } from './handles.js'
import { bridgeMessage, readCapped } from './plugin-net.js'
import { ZIP_LIMITS } from './plugin-zip.js'
import { takesNext, leaseBody, bodyEmpty } from './viewing.js'
import { HOST, HOST_TEXT } from './host.js'
import { refuses as refusesPage } from './oldbridge.js'
import { isPairing } from './pairlink.js'
import { sumOf, tookIt } from './watchtell.js'
import { gateMemory, gateWatch, gateOf, holdSeen, askBody, askFailed, wasDone, triedWords, codeWords, GATE_KEY } from './gate.js'
import { holdsStream, toldLately, bounded, FIRST_MS, READ_MS, WRITE_MS, FIND_MS } from './bridge-wait.js'

export const KEY = 'mote:bridge' // the pairing; app.js listens for it changing in another tab
if (!HOST && !localStorage.getItem(KEY) && localStorage.getItem('magnetic:bridge')) { // pre-rename pairing
  localStorage.setItem(KEY, localStorage.getItem('magnetic:bridge')); localStorage.removeItem('magnetic:bridge')
}
let cfg = null // { base, alive }
let events = null // the open events stream
let reopen = null // opens the stream of the bridge in use again; set by probe
let resting = false // the stream was closed because this page does not need it now (bridge-wait.js)
let away = false // the browser put this page aside and may bring it back as it was
let busy = () => false // app.js: does this page play, or does a phone control it?
const torrents = registry() // never loses a newer torrent to an older one's late destroy (handles.js)
const latest = new Map() // info-hash -> its last events-stream entry, also for torrents this page has not opened
const libListeners = new Set()
const dlListeners = new Set()
const askListeners = new Set()
const newListeners = new Set()
const wantsListeners = new Set()
const toldListeners = new Set()
const netListeners = new Set()
let dl = null // the last "fetching now" list (`_dl`), unchecked: js/downloads.js checks it
// The library revision the events stream carries as `_lib`, present only when the bridge keeps a library.
export const onLibrary = fn => { libListeners.add(fn); return () => libListeners.delete(fn) }
// "fetching now" (bridge 0.6): every events message carries it as `_dl`; bridges before 0.6 never do.
export const onDownloads = fn => { dlListeners.add(fn); return () => dlListeners.delete(fn) }
// How many bridges nearby ask for access (`_ask`, bridge 0.7); 0 when the bridge stops answering.
export const onAsk = fn => { askListeners.add(fn); return () => askListeners.delete(fn) }
// How many devices came in with a play link and were not acknowledged (`_new`, bridge 0.10); an older bridge never says.
export const onNew = fn => { newListeners.add(fn); return () => newListeners.delete(fn) }
// What other Motes asked for (`_wants`, 0.11), once a message: undefined beside a bridge that cannot be asked. js/wants.js reads it.
export const onWants = fn => { wantsListeners.add(fn); return () => wantsListeners.delete(fn) }
// What linked Motes ended (`_told`, 0.11.4), once a message: undefined beside an older bridge. js/told.js reads it.
export const onTold = fn => { toldListeners.add(fn); return () => toldListeners.delete(fn) }
// The networks' states (`_net`), as GET /net answers them; null when the bridge stops answering and when it is back.
export const onNet = fn => { netListeners.add(fn); return () => netListeners.delete(fn) }
const tellNet = v => { for (const fn of netListeners) fn(v) }
export const downloads = () => (cfg?.alive && dl) || null

// The stream is open only while this page needs it. Resting is not losing the bridge: `alive` stays as it was, and the
// first message after opening again brings everything up to date (revisions, downloads, questions, torrents).
export function settle () {
  const want = holdsStream({ hidden: globalThis.document?.hidden === true, busy: busy(), away })
  if (!want && events && cfg) { resting = true; events.close(); events = null; listen() } else if (want && resting) { resting = false; quietTabs(); reopen?.() }
}
export const busyWhen = fn => { busy = fn }
// The bridge counts a page as in touch for 90 s after a request or a message of the stream (0.9.2 store/holds.rs
// page_alive), and only then fetches for a read without a viewing lease: a file the browser's download manager saves, a
// player outside Mote. Started with --no-cache it even drops everything after that. So a page that holds no stream says
// that it is there: the bridge's smallest answer, for all tabs about once (the others hear of it), never holding a connection.
let tabs = null; let heard = 0
export async function touch () {
  if (!resting || away || !cfg) return false
  listen()
  if (toldLately(heard, Date.now())) return false
  const base = cfg.base; const tell = ok => tabs?.postMessage({ base, ok })
  try {
    tell(true) // before the answer, so that the others need not ask too; taken back when it was not answered
    const r = await fetch(base + '/downloads', { signal: AbortSignal.timeout(10000), cache: 'no-store' })
    r.body?.cancel().catch(() => {})
    if (!r.ok) tell(false)
    return r.ok
  } catch { tell(false); return false }
}
function listen () {
  if (tabs || away || !globalThis.BroadcastChannel) return
  tabs = new BroadcastChannel('mote:touch'); tabs.onmessage = ev => { if (ev.data?.base === cfg?.base) heard = ev.data.ok ? Date.now() : 0 } // an old pairing's tab does not count
}
const quietTabs = () => { tabs?.close(); tabs = null; heard = 0 }
// Long requests of a page the browser keeps aside (pagehide, persisted) would hold connections the others need. They are
// ended without a word: such a page starts over when it comes back (app.js), as one that was not kept does.
const long = new Set() // what ends each long request under way
// keep: the browser still saves a file from the bridge, which stops sending when no page is in touch: the stream stays.
export function putAway (keep = false) {
  away = true; if (!keep) settle(); quietTabs(); overs?.close(); overs = null
  const n = long.size
  for (const end of [...long]) end()
  return n
}
export function comeBack () { away = false; settle(); if (onOver) hearOver(onOver) }
const never = () => new Promise(() => {})
// run(signal) -> a long request; outer: the caller's signal
async function longRun (run, outer) {
  const ctl = new AbortController(); const stop = () => ctl.abort(outer.reason); const end = () => ctl.abort()
  if (outer?.aborted) stop(); else outer?.addEventListener('abort', stop, { once: true })
  long.add(end)
  try { return await run(ctl.signal) } catch (e) { if (away) return never(); throw e } finally { long.delete(end); outer?.removeEventListener('abort', stop) }
}

// What the bridge holds back (gate.js), as /bridge, /state (`gate`) and each message of the stream (`_gate` or `gate`) tell it. This browser
// remembers it for when the bridge is away. Only the bridge it is paired with counts: two tabs may be on two bridges.
const gate = gateMemory(localStorage)
const gateListeners = new Set()
const gateMoved = () => { for (const fn of gateListeners) fn() }
export const onGate = fn => { gateListeners.add(fn); return () => gateListeners.delete(fn) } // also when nothing changed
export const held = gate.on
export const keepGate = () => { gate.keep(); gateMoved() }
export const dropGate = () => { gate.drop(); gateMoved() }
let older = false // the last whole /state came with no `gate` at all, and nothing else said one: a bridge from before it, which goes direct
let told = false // this connection's bridge has said something of a gate
let unset = false // the connected bridge holds nothing, and says that nothing was ever set in it
let connection = 0
const connectedListeners = new Set()
/** fn(): the stream to a bridge has opened, for the first time or again: perhaps another bridge by now. */
export const onConnected = fn => { connectedListeners.add(fn); return () => connectedListeners.delete(fn) }
function connected () { if (cfg) cfg.marks = undefined; for (const fn of connectedListeners) fn() }
// The whole gate of the connected bridge, for what the page shows of it: asked for only when the stream says it is another one.
const watch = gateWatch({ ask: () => call('/gate'), moved: gateMoved })
export const gateNow = watch.now
function setOlder (now) { if (now === older) return; older = now; if (gate.on()) gateMoved() }
const isPaired = () => !!HOST || liveToken() === savedNow()?.token
function hearGate (raw) {
  if (raw === undefined) return
  told = true; setOlder(false)
  const says = holdSeen(raw); const was = unset
  if (says !== 'keep') unset = says === 'unset'
  if (was !== unset && gate.on()) gateMoved()
  if (isPaired() && gate.hear(raw)) gateMoved()
}
export const knowsNoGate = () => older
export const neverSet = () => unset && isPaired() // a tab still on another bridge does not ask about this browser's mark
const withGate = path => async init => {
  const base = cfg?.base; const mine = connection; const take = watch.begin()
  const got = await call(path, init)
  if (cfg?.base !== base || mine !== connection) return got // what the connection before said is not this one's
  hearGate(got?.gate)
  if (path === '/bridge') take(got?.gate); else watch.short(got?.gate)
  if (path === '/state' && !told && Array.isArray(got?.torrents)) { watch.lost(); setOlder(true) } // nothing the bridge before it said holds here
  return got
}
globalThis.addEventListener?.('storage', e => { if (e.key === GATE_KEY || e.key === null) gateMoved() }) // another tab heard it, or let it go
globalThis.addEventListener?.('pageshow', e => { if (e.persisted) gateMoved() }) // what the other tabs did while the browser kept this page aside

export const active = () => !!cfg
export const alive = () => !!cfg?.alive

// Inside the Android app the pairing is the app's (host.js): `mote:bridge` is then neither read nor written.
export function pair (port, token) {
  if (HOST) throw new Error(HOST_TEXT.noPairing)
  if (!isPairing({ port, token })) throw new Error('bad bridge pairing link')
  localStorage.setItem(KEY, JSON.stringify({ port, token }))
}
const savedNow = () => { try { return JSON.parse(localStorage.getItem(KEY) || 'null') } catch { return null } }
/** This browser's pairing ({ port, token }), or null. */
export const savedPairing = () => HOST ? null : savedNow()
// Another tab says that a pairing is over: { sum, how }, the sum of its token (door.js tokenSum) and how (overPart). A channel, never the storage event: that
// one also comes when a link was opened, and two tabs with two bridges go on side by side. Closed while the page is put aside.
let overs = null; let onOver = null
export function hearOver (fn) {
  onOver = fn
  if (HOST || away || overs || !globalThis.BroadcastChannel) return
  overs = new BroadcastChannel('mote:over'); overs.onmessage = ev => onOver(ev.data)
}
export const sayOver = (sum, how) => { overs?.postMessage({ sum, how }) }
/** The token of the bridge this page uses now, or null. */
export const liveToken = () => HOST ? null : cfg?.base.split('/').pop() ?? null
/** Puts back what savedPairing() gave: null forgets it. */
export const restorePairing = was => { if (HOST) return; if (was) localStorage.setItem(KEY, JSON.stringify(was)); else localStorage.removeItem(KEY) }
export const forgetPairing = () => { if (!HOST) localStorage.removeItem(KEY); cfg = null }
export const paired = () => !!HOST || !!localStorage.getItem(KEY)

/** The paired bridge (or the one of a link) answers, but not this address: one from before 0.10.1, at mote.watch (oldbridge.js). */
export function refuses (link = null) {
  if (HOST) return Promise.resolve(false) // the app's own bridge knows this origin
  let saved = link
  if (!link) try { saved = JSON.parse(localStorage.getItem(KEY) || 'null') } catch { /* as in probe */ }
  if (!saved) return Promise.resolve(false)
  return refusesPage({ host: location.hostname, root: `http://127.0.0.1:${saved.port}/`, token: saved.token, get: (url, o) => fetch(url, o) })
}

let looking = null // gives up the look under way
// Open the SSE channel; resolves true if a bridge answers within ms. may(): asked when it answers, may it take over now?
function baseOf ({ port, token }) {
  // Page opened from another device over the LAN (plain http, IP host)? Then the bridge lives on that same machine.
  const lan = location.protocol === 'http:' && /^\d+\.\d+\.\d+\.\d+$/.test(location.hostname) && location.hostname !== '127.0.0.1'
  return `http://${lan ? location.hostname : '127.0.0.1'}:${port}/${token}`
}
/** Does a bridge with this pairing ({ port, token }) answer? Asked as probe asks, but nothing is saved and the bridge in use stays. */
export const answers = (pairing, ms = FIRST_MS, signal = null) => new Promise(resolve => {
  let es = null; let timer = null
  if (signal?.aborted) return resolve(false)
  const over = yes => { clearTimeout(timer); es?.close(); signal?.removeEventListener('abort', stop); resolve(yes) }
  const stop = () => over(false)
  try { es = new EventSource(baseOf(pairing) + '/events') } catch { return over(false) }
  timer = setTimeout(over, ms, false); signal?.addEventListener('abort', stop)
  es.onopen = () => over(true); es.onerror = () => over(false)
})
/** Is this page connected with the pairing this browser has saved, as far as the open stream tells? */
export const inTouch = () => { const saved = savedPairing(); return !!(saved && events && !resting && cfg?.alive && cfg.base === baseOf(saved)) }
export function probe (ms = FIRST_MS, may = () => true) {
  looking?.()
  let saved = HOST
  if (!HOST) try { saved = JSON.parse(localStorage.getItem(KEY) || 'null') } catch { /* unreadable pairing: treat as unpaired */ }
  if (!saved) return Promise.resolve(false)
  const base = baseOf(saved)
  return new Promise(resolve => {
    let tries = 0
    const open = first => {
      let es
      try { es = new EventSource(base + '/events') } catch { if (first) resolve(false); return }
      // The stream in use stays until this one opens: a probe again that fails must not leave the
      // page with none (a closed EventSource never reconnects by itself).
      let settled = false
      if (!first) events = es // a reopen: the stream it replaces is closed already
      const fail = () => { settled = true; es.close(); if (events === es) events = null; resolve(false) }
      const timer = first ? setTimeout(() => { if (!settled) fail() }, ms) : null
      if (first) looking = () => { clearTimeout(timer); if (!settled) fail() }
      es.onopen = () => {
        clearTimeout(timer)
        if (first) {
          if (settled) { if (events === es) { connection++; told = unset = false; watch.again(); connected() } return } // the browser opened it again by itself: perhaps another bridge by now
          if (!may()) return fail()
        }
        settled = true
        if (events && events !== es) events.close()
        events = es
        tries = 0
        connection++; told = unset = false; if (cfg?.base !== base) { older = false; watch.lost() } else watch.again() // the same address: it stays until this connection has answered, so that the change is told
        resting = false
        reopen = () => open(false)
        cfg = { base, alive: true }
        tellNet(null)
        connected()
        if (watch.now()) gateMoved()
        resolve(true)
      }
      es.onerror = () => {
        clearTimeout(timer)
        if (!settled && first) return fail()
        if (events !== es) { es.close(); return } // replaced, or never took over
        cfg.alive = false
        if (watch.now()) gateMoved()
        for (const fn of askListeners) fn(0)
        for (const fn of wantsListeners) fn(undefined)
        tellNet(null)
        for (const t of torrents.values()) t.emit('bridge-lost')
        // The browser retries a dropped stream by itself, but not one that answered with an error (a
        // bridge starting again can): then nothing would update a torrent until the page is reloaded.
        if (es.readyState === 2) {
          setTimeout(() => { if (events === es && cfg?.base === base) open(false) }, eventsRetry(tries++))
        }
      }
      es.onmessage = ev => {
        if (events !== es) return
        if (cfg && !cfg.alive) { cfg.alive = true; if (watch.now()) gateMoved(); tellNet(null) }
        let all; try { all = JSON.parse(ev.data) } catch { return }
        if (!told && !('_gate' in all) && !('gate' in all)) watch.lost() // an older bridge by now: what the one before it said holds no more
        latest.clear()
        for (const [hash, s] of Object.entries(all)) {
          if (hash === '_lib') { for (const fn of libListeners) fn(s); continue }
          if (hash === '_dl') { dl = s; for (const fn of dlListeners) fn(s); continue }
          if (hash === '_ask') { for (const fn of askListeners) fn(Number(s) || 0); continue }
          if (hash === '_new') { for (const fn of newListeners) fn(Number(s) || 0); continue }
          if (hash === '_wants' || hash === '_told') continue
          if (hash === '_net') { tellNet(s); continue }
          if (hash === '_gate' || hash === 'gate') { hearGate(s); watch.short(s); continue }
          latest.set(hash, s)
          const t = torrents.get(hash); if (!t) continue
          t.numPeers = s.peers; t.downloadSpeed = s.down; t.uploadSpeed = s.up; t.downloaded = s.onDisk ?? s.have; t._fp = s.files
          if (s.err && s.err !== t._err) t.emit('error', new Error(s.err))
          t._err = s.err
        }
        for (const fn of wantsListeners) fn(all._wants)
        for (const fn of toldListeners) fn(all._told)
        settle() // opened in a tab out of sight: it has what it needs
      }
    }
    open(true)
  })
}

class BTorrent {
  constructor (hash) {
    Object.assign(this, { infoHash: hash, ready: false, destroyed: false, files: [], name: '', length: 0, announce: [], numPeers: 0, downloadSpeed: 0, uploadSpeed: 0, downloaded: 0, _h: {}, _fp: null })
  }

  on (ev, fn) { (this._h[ev] ||= []).push(fn); return this }
  off (ev, fn) { this._h[ev] = (this._h[ev] || []).filter(f => f !== fn); return this }
  once (ev, fn) { const w = (...a) => { this.off(ev, w); fn(...a) }; return this.on(ev, w) }
  emit (ev, ...a) { for (const f of (this._h[ev] || []).slice()) f(...a) }

  fill (info) {
    this.name = info.name; this.length = info.length; this.announce = info.announce
    this.files = info.files.map((f, i) => new BFile(this, i, f))
    this.ready = true
    this.emit('metadata'); this.emit('ready')
  }

  // The user opened what background reading had started to add: it is theirs now. false: too late,
  // the bridge had deferred it (this object is closed; handles.js makes a new one).
  promote () { return this._job ? this._job.promote() : true }

  // Only lets go of this page's handle. The bridge keeps the cached data: it stops fetching once
  // nothing reads the torrent and pauses it. Deleting data is always its own request (below).
  // A resolve still in flight is cancelled: nobody waits for its answer any more.
  destroy (_opts, cb) {
    if (this.destroyed) { queueMicrotask(() => cb?.()); return }
    this.destroyed = true
    torrents.drop(this.infoHash, this)
    this._ctl?.abort()
    queueMicrotask(() => { this.emit('close'); cb?.() })
  }
}

class BFile {
  constructor (t, i, f) {
    this._t = t; this._i = i
    this.path = f.path; this.length = f.length; this.name = f.path.split('/').pop()
  }

  // Every byte of a file comes over this address. Of an item from a network only a file that holdItem's `may` allows: a caller that
  // forgets to ask is refused here, and nobody else is asked for the file.
  get _url () {
    const { infoHash, _may: may } = this._t
    if (may && !may(this._i)) throw Object.assign(new Error(NET_TEXT.press), { held: true })
    return `${cfg.base}/t/${infoHash}/${this._i}`
  }

  get streamURL () { return this._url }
  get downloadURL () { return this._url + '?dl=1' }
  get downloaded () { return this._t._fp?.[this._i] || 0 }
  get progress () { return this.length ? Math.min(1, this.downloaded / this.length) : 0 }

  // Same contract as WebTorrent's file.stream(): inclusive byte range, web ReadableStream.
  stream (o = {}) {
    const start = o.start ?? 0; const last = Math.min(o.end ?? this.length - 1, this.length - 1)
    if (this.length === 0 || last < start) return new ReadableStream({ start (c) { c.close() } })
    // a peek (tags, covers) must not make the bridge treat the file as watched (bridge/API.md, ?peek=1)
    const url = this._url + (o.peek ? '?peek=1' : '')
    const ctl = new AbortController(); let reader
    const end = () => ctl.abort(); const over = () => long.delete(end)
    const quiet = e => { over(); if (away) return never(); throw e }
    long.add(end)
    return new ReadableStream({
      async start () {
        const r = await fetch(url, { headers: { Range: `bytes=${start}-${last}` }, signal: ctl.signal }).catch(quiet)
        // 503: a peek while a stream plays (stream first); the caller defers it
        if (!r.ok) { over(); throw Object.assign(new Error('bridge responded ' + r.status), { status: r.status }) }
        reader = r.body.getReader()
      },
      async pull (c) { const { value, done } = await reader.read().catch(quiet); if (done) { over(); c.close() } else c.enqueue(value) },
      cancel () { over(); ctl.abort() }
    })
  }
}

async function post (body, bg = false, query = bg ? '?bg=1' : '', signal = undefined) {
  return longRun(outer => bounded(async signal => {
    const r = await fetch(cfg.base + '/t' + query, { method: 'POST', body, signal })
    if (!r.ok) throw Object.assign(new Error((await r.text()) || 'bridge responded ' + r.status), { status: r.status })
    return r.json()
  }, FIND_MS, { outer }), signal)
}

// magnet string -> torrent object immediately (metadata arrives later, like WebTorrent)
// .torrent bytes -> resolves once the bridge has parsed them (info-hash is unknown until then)
// bg: a background read (the peek queue). While a stream plays the bridge answers 503; the torrent then
// closes quietly with `deferred` set, instead of an error the user would see (unless promoted: peek.js).
export async function add (source, { bg = false } = {}) {
  if (typeof source === 'string') {
    const m = parseMagnet(source)
    if (!m) throw new Error('Not a magnet link')
    if (torrents.has(m.hash)) throw new Error('Cannot add duplicate torrent')
    const t = new BTorrent(m.hash); torrents.set(m.hash, t)
    t._ctl = new AbortController()
    t._job = sharedResolve({
      bg,
      post: bg => post(source, bg, undefined, t._ctl.signal),
      fill: info => t.fill(info),
      defer: () => { t.deferred = true; t.destroy() },
      fail: e => t.emit('error', e),
      gone: () => t.destroyed
    })
    return t
  }
  const info = await post(source)
  if (torrents.has(info.infoHash)) throw new Error('Cannot add duplicate torrent')
  const t = new BTorrent(info.infoHash); torrents.set(info.infoHash, t)
  t.fill(info)
  return t
}
/**
 * An item that is no torrent, which the bridge holds: from its own answer (/state), never by a magnet.
 * may(i): may this file be read? Reading one that is not whole makes the bridge ask somebody for it. Without it, none may.
 */
export function holdItem (info, may = () => false) {
  const t = torrents.get(info.infoHash) || new BTorrent(info.infoHash)
  t._may = may
  if (t.ready) return t
  torrents.set(info.infoHash, t)
  t.fill({ ...info, length: info.length ?? info.files.reduce((n, f) => n + f.length, 0), announce: [] })
  return t
}
// The bridge gets a magnet's file details (again) while the page goes on with the object it has.
export const details = (source, signal) => post(source, false, undefined, signal)
export const find = hash => torrents.get(hash) || null
// Does the events stream still update this object? (Not once it was let go of or replaced.)
export const tracks = t => !!t && torrents.get(t.infoHash) === t

/* ---- cache, warm, keep (bridge/API.md); js/cache.js shapes and words the answers ---- */

// The latest events-stream entry for a torrent loaded in the bridge, or null (unloaded or evicted).
export const live = hash => (cfg?.alive && latest.get(hash)) || null // nothing once the events stream is lost: old numbers are not current

async function call (path, init) {
  if (!cfg) throw Object.assign(new Error('no bridge'), { status: 0 })
  return answer(init, async (init, beat) => {
    // no-store: while one request is under way Chrome's cache holds back every other to the same address, so a stop would wait for a
    // proxy that is being tried. Nothing here is answered from the cache.
    const r = await fetch(cfg.base + path, { cache: 'no-store', ...init })
    if (!r.ok) throw Object.assign(new Error((await r.text().catch(() => '')) || 'bridge responded ' + r.status), { status: r.status })
    return r.status === 204 ? null : parsed(await whole(r, beat))
  })
}
const whole = async (r, beat) => (await readCapped(r.body, Infinity, beat)).bytes
const parsed = bytes => JSON.parse(new TextDecoder().decode(bytes))
// Nothing waits for ever, also not for a free connection. A caller with a time of its own keeps it.
function answer (init, go) {
  if (init?.signal) return go(init)
  const write = !!init?.method && init.method !== 'GET'
  return bounded((signal, beat) => go({ ...init, signal }, beat), write ? WRITE_MS : READ_MS, { write })
}
const json = body => ({ method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })

// signal: how long the caller waits (AbortSignal.timeout); without one, as long as it takes
const askState = withGate('/state')
export const state = signal => askState(signal && { signal })
// A known torrent's trackers added from a magnet: nothing loaded or started (bridge 0.7.3: an older
// one would add the magnet like any other, so the page asks only a bridge that has it)
export const addTrackers = magnet => post(magnet, false, '?trackers=1').then(() => true, () => false)
const TRY_MS = 60000 // the bridge tries a proxy for up to 45 s
// The bridge's error in its own words: { error: a word, or '' }, with what it says beside it.
function saidIn (e) { try { const x = JSON.parse(e.message); return { ...x, error: typeof x.error === 'string' ? x.error : '' } } catch { return { error: '' } } }
// This bridge: version, uptime, traffic, directories and settings (404 from bridges before 0.5).
const askInfo = withGate('/bridge')
export const info = () => askInfo()
/**
 * A change of the gate. kind, more: as in gate.js askBody (what cannot be sent is not: its words come back). What the bridge answers is the gate from then on; when it does not do it, or says
 * nothing, the gate is read afresh, so that nobody has to guess. -> { text, unsaved, gate }: '' when it was done (gate.js askFailed), and the gate that says so.
 */
export async function askGate (kind, more) {
  const { body, error } = askBody(kind, more); if (error) return { text: error, unsaved: false, gate: null }
  const was = watch.now()
  const mine = connection; const take = watch.begin()
  const heard = got => { if (mine === connection) { hearGate(got); take(got, true) } return got }
  try {
    const got = await call('/gate', { ...json(body), ...(kind === 'proxy' && { signal: AbortSignal.timeout(TRY_MS) }) })
    const gate = gateOf({ gate: got })
    if (!wasDone(kind, gate, more)) throw new Error('') // an answer that does not say it was done is no better than none
    heard(got); return { text: '', unsaved: false, gate }
  } catch (e) {
    const tried = saidIn(e); const code = tried.error
    const again = watch.begin(); let got = null
    try { got = await call('/gate'); if (mine === connection) { hearGate(got); again(got) } } catch { /* it does not answer */ }
    const gate = gateOf({ gate: got }); const r = askFailed(kind, { code, gate, was, more, tried })
    if (r.unsaved && mine === connection) watch.unsaved()
    return { ...r, gate }
  }
}
/** Tries a proxy out and changes nothing. more: as in askBody('proxy'). -> { ok, text } */
export async function tryProxy (more) {
  const { body, error } = askBody('proxy', more); if (error) return { ok: false, text: error }
  try { return triedWords(await call('/gate/test', { ...json(body), method: 'POST', signal: AbortSignal.timeout(TRY_MS) })) } catch (e) {
    return { ok: false, text: codeWords(saidIn(e).error) }
  }
}
/** Tries free proxies out for a plugin (plugin-proxy.js asks, and checks the answer). The bridge ends each try itself, within a minute. */
export const testProxies = body => call('/proxy/test', { ...json(body), method: 'POST', signal: AbortSignal.timeout(90000) })
/** The gate read afresh: which connections it could be held to now. Without an answer what is shown stays. */
export async function readGate () {
  const mine = connection; const take = watch.begin()
  try { const got = await call('/gate'); if (mine === connection) { hearGate(got); take(got) } } catch { /* as it was */ }
}
export const saveSettings = patch => call('/settings', json(patch))
export const restart = () => call('/restart', { method: 'POST' })
export const quit = () => call('/quit', { method: 'POST' })
// "fetching now": the answer is the new list
const hold = (op, hash, idx) => call(`/t/${hash}${idx == null ? '' : '/' + idx}/${op}`, { method: 'POST' })
export const pauseDownload = (hash, idx) => hold('pause', hash, idx)
export const resumeDownload = (hash, idx) => hold('resume', hash, idx)
export const stopAll = () => call('/downloads/stop', { method: 'POST' })
export const resumeAll = () => call('/downloads/resume', { method: 'POST' })
// update.rs: answers at once with the run's state; GET /bridge follows it
export const update = () => pcall('/update', { method: 'POST' })
// a new token: every page pairs again (the bridge opens its new link on its own computer)
// close: browsers on its computer no longer get the pairing by themselves either (0.10.2, only where `door` is an object)
export const rotatePairing = (close = false) => pcall('/pairing/rotate', close ? { ...json({ door: false }), method: 'POST' } : { method: 'POST' })
/** The choice about the door, { on } and/or { told: true } (0.10.2); the answer is info()'s. Only app.js asks: never a plugin or a remote. */
export const setDoor = body => pcall('/door', json(body))

// The viewing lease (js/viewing.js decides it): what this page's players show. A bridge before 0.6
// answers 404; nothing is sent again on that connection (cfg is made anew whenever one opens, so another
// bridge, or this one updated, is asked again). `next` goes only to a bridge from 0.8.0 (an older one
// refuses the whole lease with it): its version is asked once per connection, when there is a next to
// send. A lease of only a next is nothing to an older bridge, and a release it holds is not repeated.
// -> 'ok' | 'unsupported' | 'failed' (js/viewing.js retries)
export async function viewing (client, lease) {
  const c = cfg
  if (!c) return 'failed'
  if (c.leaseGone) return 'unsupported'
  if (lease.next?.length && c.takesNext == null) {
    // bounded like the lease itself: the sender sends one at a time and must not wait on this for ever
    const r = await fetch(c.base + '/bridge', { signal: AbortSignal.timeout(10000) }).catch(() => null)
    const v = r?.ok ? await r.json().then(i => i?.version, () => undefined) : undefined
    if (v !== undefined) c.takesNext = takesNext(v)
  }
  const body = leaseBody(client, lease, c.takesNext)
  if (bodyEmpty(body) && c.heldEmpty) return 'ok'
  const seq = c.seq = (c.seq || 0) + 1 // only the latest send's answer says what the bridge holds
  c.heldEmpty = false // until this one is known to have arrived
  const r = await fetch(c.base + '/viewing', { ...json(body), signal: AbortSignal.timeout(10000) }).catch(() => null)
  if (r?.status === 404) { c.leaseGone = true; return 'unsupported' }
  if (r?.ok && seq === c.seq) c.heldEmpty = bodyEmpty(body)
  return r?.ok ? 'ok' : 'failed'
}
// Files watched to the end, or not after all (js/watchtell.js decides). A bridge that keeps marks names them: `watched` in its
// /bridge is an id, asked for once per connection. An older one is sent nothing.
export const marks = {
  /** A short sum of the pairing in use, or null: which bridge is meant while none has answered. Never the token. */
  of () {
    if (HOST) return 'app'
    const token = liveToken() ?? savedNow()?.token
    return token ? sumOf(token) : null
  },
  /** The id of the marks of the bridge of this page; null: it keeps none; undefined: not known. */
  now: () => cfg?.marks,
  /** The same, asked for when it is not known. false: it did not answer. */
  async ask () {
    const c = cfg
    if (!c || c.marks !== undefined) return c?.marks
    const mine = connection
    const r = await fetch(c.base + '/bridge', { signal: AbortSignal.timeout(10000) }).catch(() => null)
    const v = r?.ok ? await r.json().then(i => typeof i?.watched === 'string' && /^[0-9a-f]{32}$/.test(i.watched) ? i.watched : null, () => false) : false
    if (mine !== connection || c !== cfg) return false
    if (v !== false) c.marks = v
    return v
  },
  /** Is a bridge there? */
  alive,
  /** To the bridge whose marks are `id`, and to no other. -> has it taken them, or no such file? */
  async tell (id, hash, files, watched) {
    const c = cfg
    if (!id || c?.marks !== id) return false
    // "not watched" must outlive the page
    const r = await fetch(`${c.base}/t/${hash}/watched`, { ...json({ files, watched }), keepalive: !watched, signal: AbortSignal.timeout(10000) }).catch(() => null)
    return !!r && tookIt(r.status, r.status === 404 ? await r.text().catch(() => '') : '')
  }
}
// On pagehide: the request must outlive the page.
export function release (client) {
  if (!cfg || cfg.leaseGone) return
  fetch(cfg.base + '/viewing', { ...json({ client, watch: [], idle: [] }), keepalive: true }).catch(() => {})
}
// Stream health (bridge/API.md, "Stream health"): info-hashes only, the bridge picks the trackers. The answer
// is a stranger's numbers: js/health.js checkFacts() reads it. 403: the setting is off; 429: too many asks.
export const health = (hashes, deep = false) => call('/health', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(deep ? { h: hashes, deep: true } : { h: hashes }),
  signal: AbortSignal.timeout(deep ? 15000 : 10000)
})
export const have = (hash, idx) => call(`/t/${hash}/${idx}/have`)
// idx null: every file of the torrent. Resolves to the torrent as in /state.
export const setMode = (hash, idx, mode, signal) => call(idx == null ? `/t/${hash}/mode` : `/t/${hash}/${idx}/mode`, { ...json({ mode }), signal })
export const dropCache = hash => call(`/t/${hash}?scope=cache`, { method: 'DELETE' })
// kept: null (refused with 409 if the torrent has kept files), 'leave' or 'delete'
export const forget = (hash, kept = null) => call(`/t/${hash}?scope=all${kept ? '&kept=' + kept : ''}`, { method: 'DELETE' })
export const deleteKept = (hash, idx) => call(`/t/${hash}/${idx}/kept`, { method: 'DELETE' })

// The library sync contract (bridge/API.md, "library"); js/sync.js decides when to call these.
export const library = {
  push: body => call('/library', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  pull: (since = 0, att = 0) => call(`/library?since=${since}&att=${att ? 1 : 0}`),
  get: id => call('/library/' + encodeURIComponent(id))
}

// Plugin support (bridge/API.md, "Plugin support"). These routes answer errors as JSON
// { "error": "..." }; an oversize body is the HTTP framework's plain-text 413. bridgeMessage reads both.
async function pcall (path, init, bytes = false) {
  if (!cfg) throw Object.assign(new Error('no bridge'), { status: 0 })
  return answer(init, async (init, beat) => {
    const r = await fetch(cfg.base + path, init)
    if (!r.ok) {
      const text = await r.text().catch(() => '')
      let why = ''; let doorShut = false; let vpn = false
      try { const j = JSON.parse(text); if (typeof j?.why === 'string') why = j.why.slice(0, 32); doorShut = j?.door === false; vpn = j?.vpn === true } catch { /* not JSON: no reason word */ }
      throw Object.assign(new Error(bridgeMessage(text) || 'bridge responded ' + r.status), { status: r.status, why, doorShut, vpn, retry: Number(r.headers.get('retry-after')) || 0 })
    }
    if (r.status === 204) return null
    const b = await whole(r, beat)
    return bytes ? b : parsed(b)
  })
}
export const plugins = {
  // POST /fetch: the Response itself; plugin-net.js reads its status and X-Mote-* headers
  fetch: req => answer({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(req) }, init => fetch(cfg.base + '/fetch', init)),
  list: () => pcall('/plugins').then(r => Array.isArray(r?.plugins) ? r.plugins : []),
  put: (id, zip) => pcall('/plugins/' + encodeURIComponent(id), { method: 'PUT', headers: { 'Content-Type': 'application/zip' }, body: zip }),
  // a package is at most 2 MiB: read no more than that, whatever the bridge sends
  get: async id => {
    if (!cfg) throw Object.assign(new Error('no bridge'), { status: 0 })
    return answer(undefined, async (init, beat) => {
      const r = await fetch(cfg.base + '/plugins/' + encodeURIComponent(id), init)
      if (!r.ok) throw Object.assign(new Error(bridgeMessage(await r.text().catch(() => '')) || 'bridge responded ' + r.status), { status: r.status })
      const { bytes, truncated } = await readCapped(r.body, ZIP_LIMITS.bytes, beat)
      if (truncated) throw new Error('the package on the bridge’s disk is larger than 2 MiB')
      return bytes
    })
  },
  del: id => pcall('/plugins/' + encodeURIComponent(id), { method: 'DELETE' })
}

// Other bridges and sharing (bridge/API.md, "Other bridges"). Errors are JSON { "error": "..." }.
// The page never reaches another bridge itself: these all go to this bridge, which asks the other for its list (metadata only).
const jbody = (method, body) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
export const remotes = {
  list: () => pcall('/remotes').then(r => Array.isArray(r?.remotes) ? r.remotes : []),
  add: async ({ ip, port, key, name, alt }) => {
    if (isPlayKey(key)) throw Object.assign(new Error('a play link is opened with play'), { status: 400 }) // it would cross the network in the clear
    return pcall('/remotes', jbody('POST', { ip, port, key, name, ...(alt && { alt }) }))
  },
  // a play link (0.10): one request, up to about 25 s, never sent twice (playlink.js)
  // pin, both (0.11): which bridge made it, and the other direction too; an older bridge refuses the fields (connect.js canBoth)
  play: ({ ip, port, key, name, alt, pin, both = false }) => pcall('/remotes/play', jbody('POST', { ip, port, key, name, ...(alt && { alt }), ...(pin && { pin, both }) })),
  rename: (id, name) => pcall('/remotes/' + encodeURIComponent(id), jbody('PUT', { name })),
  // both (0.11): the device's own access here goes with it, in one write
  remove: (id, both = false) => call('/remotes/' + encodeURIComponent(id) + (both ? '?both=1' : ''), { method: 'DELETE' }),
  // the other bridge's list, as JSON: js/remotes.js checkListing() reads it as a stranger's data
  listing: (id, etag) => pcall('/remotes/' + encodeURIComponent(id) + '/list' + (etag ? '?etag=' + encodeURIComponent(etag) : '')),
  // what was asked of it to download there (0.11, `asks` in /state's remotes); each answers its whole book (js/there.js)
  asked: id => pcall('/remotes/' + encodeURIComponent(id) + '/wants'),
  ask: (id, body) => pcall('/remotes/' + encodeURIComponent(id) + '/wants', jbody('POST', body)),
  takeBack: (id, rid) => pcall('/remotes/' + encodeURIComponent(id) + '/wants/' + encodeURIComponent(rid), { method: 'DELETE' })
}
export const share = {
  get: () => pcall('/share'),
  // wait (0.10): keep the wish when sharing cannot start now. Only for a page that shows it and can take it back (js/remotes.js shareChange).
  set: change => pcall('/share', jbody('PUT', change)),
  // stream false (0.11): a code whose device sees the list only
  newLink: ({ play = false, stream = true } = {}) => pcall('/share/links', play ? jbody('POST', { play: true, ...(!stream && { stream: false }) }) : { method: 'POST' }),
  revoke: id => pcall('/share/links/' + encodeURIComponent(id), { method: 'DELETE' })
}
// Bridges on the same network (bridge/API.md, "Bridges nearby"): js/nearby.js reads and words the answers.
// Networks beside torrents (js/networks.js reads the answers), asked only of a bridge whose /bridge names networks.
export const networks = {
  drivers: () => pcall('/net/drivers'),
  get: () => pcall('/net'),
  off: id => pcall(`/net/${id}`, jbody('PUT', { on: false })),
  // seen: the page showed what the bridge says of it (needed where there is no account)
  on: (id, seen) => pcall(`/net/${id}`, jbody('PUT', { on: true, ...(seen && { seen: true }) })),
  // the login (js/netsettings.js), only from the bridge's own computer. An error names none of it: it is one of the bridge's fixed words
  account: (id, body) => pcall(`/net/${id}/account`, jbody('PUT', body)),
  name: id => pcall(`/net/${id}/account/name`, { method: 'POST' }),
  show: id => pcall(`/net/${id}/account/show`, { method: 'POST' }),
  again: id => pcall(`/net/${id}/signin`, { method: 'POST' }),
  // the page's word that a plugin which is on names it, or that the last one left; nothing is connected or disconnected by it
  allow: (id, search) => pcall(`/net/${id}`, jbody('PUT', { search })),
  // the owner was asked about sharing there, once and for good
  asked: id => pcall(`/net/${id}`, jbody('PUT', { asked: true })),
  // what is offered there (js/netsettings.js); the sum contacts nobody
  share: (id, on) => pcall(`/net/${id}`, jbody('PUT', { share: on })),
  sum: id => pcall(`/net/${id}/shared/summary`),
  looked: () => pcall('/net/shared/looked', { method: 'POST' }),
  // what I share (js/sharing.js): every file of music here with why it is shared or not; an item [h], a file [h, i] or an artist left out or put back
  shared: (id, after = '', limit = 500) => pcall(`/net/${id}/shared?after=${encodeURIComponent(after)}&limit=${limit}`),
  leave: (at, share) => pcall('/net/shared/' + at.join('/'), jbody('PUT', { share })),
  leaveArtist: (artist, share) => pcall('/net/shared/artist', jbody('PUT', { artist, share })),
  // what: { h, files } for these of one item, or { all } for exactly the songs that the sum said nobody can tell of
  vouch: what => pcall('/net/shared/vouch', jbody('POST', what)),
  names: body => pcall('/net/shared/names', jbody('PUT', body)),
  forget: id => pcall(`/net/${id}/account`, { method: 'DELETE' }),
  // for: the key of the plugin whose handles they are (js/plugin-networks.js); left out for the owner's own screens
  search: (id, body) => pcall(`/net/${id}/search`, jbody('POST', body)),
  uploads: id => pcall(`/net/${id}/uploads`),
  // what a source wrote: the owner's own screen alone; at: the source's handle in a row
  wrote: id => pcall(`/net/${id}/wrote`),
  messages: (id, at) => pcall(`/net/${id}/wrote/read`, jbody('POST', { at })),
  hideSource: (id, at) => pcall(`/net/${id}/wrote/hide`, jbody('POST', { at })),
  about: (id, at) => pcall(`/net/${id}/about`, jbody('POST', { at })),
  results: (sid, { after, limit, wait }) => pcall(`/net/search/${sid}?after=${after}&limit=${limit}&wait=${wait}`),
  close: sid => pcall(`/net/search/${sid}`, { method: 'DELETE' }),
  browse: body => pcall('/net/browse', jbody('POST', body)),
  // what a network's own link says (it asks nobody), and the link of an item's folder or of one of its files
  link: link => pcall('/net/link', jbody('POST', { link })),
  linkOf: (h, i = null) => pcall(`/t/${h}${i == null ? '' : '/' + i}/link`),
  items: body => pcall('/net/items', jbody('POST', body))
}
// What other Motes asked this one to download (0.11): js/wants.js reads the answers. Asked only where `_wants` was heard.
export const wants = {
  get: () => pcall('/wants'),
  seen: () => pcall('/wants/seen', { method: 'POST' }),
  answer: (rid, allow) => pcall('/wants/' + encodeURIComponent(rid), jbody('POST', { allow: !!allow })),
  // id: a request's, or the hash of what is left of one; data: what it fetched goes too
  remove: (id, data = false) => pcall('/wants/' + encodeURIComponent(id) + (data ? '?data=1' : ''), { method: 'DELETE' })
}
// What linked Motes ended, and who was told of a change here (0.11.4): js/told.js reads the answers. Asked only where `_told` was heard.
export const toldNews = {
  get: () => pcall('/told'),
  seen: ns => pcall('/told/seen', jbody('POST', { n: ns }))
}
// Keeping in step with linked Motes (0.11.3): js/instep.js reads the answers. Changes only from the bridge's own computer.
export const instep = {
  get: () => pcall('/sync'),
  set: (id, on) => pcall('/sync/' + encodeURIComponent(id), jbody('PUT', { on: !!on })),
  // what that device removed here comes back, on both
  back: id => pcall('/sync/' + encodeURIComponent(id) + '/back', { method: 'POST' })
}
export const nearby = {
  get: () => pcall('/nearby'),
  set: change => pcall('/nearby', jbody('PUT', change)),
  search: () => pcall('/nearby/search', { method: 'POST' }),
  // both: one round for both directions, only where GET /nearby said `bothWays`
  ask: (bid, both = false) => pcall('/nearby/ask', jbody('POST', { bid, ...(both && { both: true }) })),
  // 0.11.4: whose a linked device is. Sent only for a press on this page.
  own: (id, whose) => pcall('/nearby/own/' + encodeURIComponent(id), jbody('PUT', { own: whose })),
  // does this bridge know that question? A body that answers nothing: 400 or 403 where it does, 404 before
  knowsOwn: () => pcall('/nearby/own/0', jbody('PUT', {})).then(() => true, e => e.status === 400 || e.status === 403),
  // this bridge is found there no more: `homes` in GET /nearby
  forgetHome: id => pcall('/nearby/homes/' + encodeURIComponent(id), { method: 'DELETE' }),
  cancel: id => call('/nearby/ask/' + encodeURIComponent(id), { method: 'DELETE' }),
  // body: answerBody in js/nearby.js
  answer: body => pcall('/nearby/answer', jbody('POST', body)),
  // body: confirmBody in js/nearby.js
  confirm: body => pcall('/nearby/confirm', jbody('POST', body)),
  stream: (pid, on) => pcall('/nearby/pairs/' + encodeURIComponent(pid), jbody('PUT', { stream: !!on })),
  // back (0.11): this bridge asks that device too, where its claim offered it
  seen: (pid, back = false) => pcall('/nearby/pairs/' + encodeURIComponent(pid), jbody('PUT', { seen: true, ...(back && { back: true }) })),
  // change (0.11): exactly one of { fetch }, { fetchAsk } and { fetchRoom }; only from the bridge's own computer
  may: (pid, change) => pcall('/nearby/pairs/' + encodeURIComponent(pid), jbody('PUT', change)),
  // both (0.11): what this bridge has of that one goes with it
  unpair: (pid, both = false) => call('/nearby/pairs/' + encodeURIComponent(pid) + (both ? '?both=1' : ''), { method: 'DELETE' }),
  unblock: bid => call('/nearby/blocked/' + encodeURIComponent(bid), { method: 'DELETE' })
}
