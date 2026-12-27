// The remote connecting to one Mote page: an offer through the trackers, the answer back, the channel,
// the handshake, then checked messages both ways. RTCPeerConnection, WebSocket and timers are passed in
// (tested against fakes); remote/remote.js decides when to connect and what to show.
import { padSignal, bin } from './pad-signal.js'
import { makeOffer, takeAnswer, iceSaw, wrap, fingerprints, padHandshake, keepAlive } from './pad-link.js'
import { decode, fromTv, bucket } from './pad-wire.js'
import { roomHash, MAX_PADS } from './pad-pair.js'
import { sealSdp, openSeal, unsealed } from './pad-meet.js'

export const OPEN_MS = 10000 // the answer came back but the channel never opened: the devices cannot reach each other
export const HEAL_MS = 2500 // the page's bridge has moved: this long for the way found without it, then a second offer
// Copies of the offer, each under its own id: a tracker gives each copy to another peer of the room, which
// holds the page and at most MAX_PADS - 1 other remotes (connecting at the same moment), plus one to spare
// for a removed phone still trying. Only the page answers; another remote drops what it is offered.
export const OFFER_COPIES = MAX_PADS + 1

// Messages of the page read per second, as the page does with a phone's (pad-host.js MESSAGES): a state for each press
// and change, and a refusal. What is over it is dropped unread; the next state says it all.
export const MESSAGES = { rate: 40, burst: 80 }
// The parts of pictures are counted apart: each is sent once, so one lost to a burst of answers never comes again.
export const PICTURES = { rate: 40, burst: 80 } // four pictures at once, two a second
const isPart = text => typeof text === 'string' && text.startsWith('{"t":"art"') // as encode writes it: told before it is read

const err = (code, msg = code) => Object.assign(new Error(msg), { code })

/** Resolves to t once its channel opens; null when it closes first or `ms` passed. */
function opened (t, ms, timers) {
  if (t.dc.readyState === 'open') return Promise.resolve(t)
  return new Promise(resolve => {
    const w = timers.setTimeout(() => resolve(null), ms)
    const end = v => { timers.clearTimeout(w); resolve(v) }
    t.dc.addEventListener('open', () => end(t))
    t.dc.addEventListener('close', () => end(null))
  })
}
/** The first of the promises that gives something; null when none does. */
const firstOf = list => new Promise(resolve => { Promise.all(list.map(p => p.then(v => { if (v) resolve(v) }))).then(() => resolve(null)) })

/**
 * tv: { room, id, key, h (the page's bridge, pad-meet.js, when known) }; inst / name: this phone's; level: the feature level it speaks (default FEATURES).
 * -> Promise<{ name, f (the level both ends speak), send(msg), close() }>; throws with a
 * code, the stage it reached: 'offline' (no tracker) | 'timeout' (no answer) | 'unreachable' (an answer, no
 * channel; the error's `saw` is iceSaw's) | 'failed' (this browser could not set it up) | 'gone' | 'used' | 'fake' | 'bad' | 'busy' | 'slow' | 'closed'.
 * onMessage(msg) gets every checked message after the handshake; onClose() once when the channel ends
 * for any reason but close(). signal: an AbortSignal; while it connects, aborting it closes everything the try opened.
 */
export async function connectPad ({ tv, inst, name, trackers, RTC, WebSocket, timers = globalThis, now = Date.now, fill, onMessage = () => {}, onClose = () => {}, timeoutMs, level, signal }) {
  const rand = fill || (a => crypto.getRandomValues(a))
  const hash = await roomHash(tv.room)
  const tries = [] // every peer connection made: all but the one that opened are closed
  let over = false; let closing = false
  const enough = new AbortController() // one try opened, or all failed: an offer still on its way to a tracker is not sent
  // One offer through the trackers and its answer. h: the bridge to ask for this phone's address too, or ''.
  async function attempt (h) {
    const { pc, dc, offer } = await makeOffer({ RTC, hint: h, timers, signal: enough.signal }).catch(e => { throw err('failed', e.message) })
    if (over) { try { pc.close() } catch { /* already gone */ } return null }
    const t = { pc, dc, h: '' }
    tries.push(t)
    // a page that gave a hint reads the seal; one that did not may be older, and still gets what it always got
    const sdp = await sealSdp({ sdp: offer.sdp, role: 'offer', key: tv.key, hash, hint: h, hosts: !!h, fill })
    if (over) return null
    const { answer } = await padSignal({
      trackers, hash: bin(hash), peer: bin(rand(new Uint8Array(20))), offerIds: Array.from({ length: OFFER_COPIES }, () => bin(rand(new Uint8Array(20)))), offer: { ...offer, sdp }, WebSocket, timers, timeoutMs, signal: enough.signal
    })
    const seal = await openSeal({ sdp: answer.sdp, role: 'answer', key: tv.key, hash })
    t.h = seal?.h || ''
    await takeAnswer(pc, { ...answer, sdp: unsealed(answer.sdp) }, seal?.c)
    t.answered = true
    return t
  }
  // The page's bridge may answer somewhere else than this phone was told (a new address, or none known yet): then
  // the first way gets a moment, and a second offer asks there, while the first may still open.
  async function reach () {
    const h = tv.h || ''
    const a = await attempt(h)
    if (!a) throw err('closed') // stopped while the offer was being made
    const moved = a.h && a.h !== h
    const got = await opened(a, moved ? HEAL_MS : OPEN_MS, timers) ||
      (moved && await firstOf([opened(a, OPEN_MS, timers), attempt(a.h).then(b => b && opened(b, OPEN_MS, timers), () => null)]))
    if (!got) throw err('unreachable')
    return got
  }
  const closeAll = keep => { over = true; enough.abort(); for (const t of tries) if (t !== keep) try { t.pc.close() } catch { /* already gone */ } }
  const stop = () => closeAll()
  if (signal?.aborted) throw err('closed')
  signal?.addEventListener('abort', stop, { once: true })
  try {
    const won = await reach()
    if (signal?.aborted) throw err('closed')
    const { pc, dc } = won
    closeAll(won)
    const ch = wrap(dc, timers)
    const fps = fingerprints(pc)
    if (!fps) throw err('fake')
    const hello = await padHandshake({ ch, fps, tv, inst, name, fill, level })
    const alive = keepAlive({ ch, lost: () => end(), timers, now })
    const msgs = bucket(MESSAGES); const parts = bucket(PICTURES)
    let ended = false
    function end () {
      if (ended) return
      ended = true
      alive.stop()
      try { ch.close(); pc.close() } catch { /* already gone */ }
      if (!closing) onClose()
    }
    dc.addEventListener('close', end)
    ch.onMessage(text => {
      alive.heard()
      const part = isPart(text)
      if (!(part ? parts : msgs).take(now())) return
      const m = fromTv(decode(text))
      if (m && m.t !== 'ping' && (m.t === 'art') === part) onMessage(m)
    })
    return { name: hello.name, f: hello.f, send: m => ch.send(m), close () { closing = true; end() } }
  } catch (e) {
    if (e.code === 'unreachable') e.saw = await iceSaw(tries.filter(t => t.answered).at(-1).pc, timers) // a try nobody answered knows nothing of the other end
    closeAll()
    throw typeof e.code === 'string' ? e : err('failed', e.message) // a browser's own error has a number for a code
  } finally { signal?.removeEventListener('abort', stop) }
}
