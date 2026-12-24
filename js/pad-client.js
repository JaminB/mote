// The remote connecting to one Mote page: an offer through the trackers, the answer back, the channel,
// the handshake, then checked messages both ways. RTCPeerConnection, WebSocket and timers are passed in
// (tested against fakes); remote/remote.js decides when to connect and what to show.
import { padSignal, bin } from './pad-signal.js'
import { makeOffer, takeAnswer, wrap, fingerprints, padHandshake, keepAlive } from './pad-link.js'
import { decode, fromTv } from './pad-wire.js'
import { roomHash, MAX_PADS } from './pad-pair.js'

export const OPEN_MS = 10000 // the answer came back but the channel never opened: the devices cannot reach each other
// Copies of the offer, each under its own id: a tracker gives each copy to another peer of the room, which
// holds the page and at most MAX_PADS - 1 other remotes (connecting at the same moment), plus one to spare
// for a removed phone still trying. Only the page answers; another remote drops what it is offered.
export const OFFER_COPIES = MAX_PADS + 1

const err = (code, msg = code) => Object.assign(new Error(msg), { code })

/**
 * tv: { room, id, key }; inst / name: this phone's; level: the feature level it speaks (default FEATURES).
 * -> Promise<{ name, f (the level both ends speak), send(msg), close() }>; throws with a
 * code: 'offline' | 'timeout' | 'unreachable' | 'gone' | 'used' | 'fake' | 'bad' | 'busy' | 'slow' | 'closed'.
 * onMessage(msg) gets every checked message after the handshake; onClose() once when the channel ends
 * for any reason but close().
 */
export async function connectPad ({ tv, inst, name, trackers, RTC, WebSocket, timers = globalThis, now = Date.now, fill, onMessage = () => {}, onClose = () => {}, timeoutMs, level }) {
  const rand = fill || (a => crypto.getRandomValues(a))
  const { pc, dc, offer } = await makeOffer({ RTC, timers })
  let closing = false
  try {
    const { answer } = await padSignal({
      trackers, hash: bin(await roomHash(tv.room)), peer: bin(rand(new Uint8Array(20))), offerIds: Array.from({ length: OFFER_COPIES }, () => bin(rand(new Uint8Array(20)))), offer, WebSocket, timers, timeoutMs
    })
    await takeAnswer(pc, answer)
    if (dc.readyState !== 'open') {
      let t
      await new Promise((resolve, reject) => {
        t = timers.setTimeout(() => reject(err('unreachable')), OPEN_MS)
        dc.addEventListener('open', resolve)
        dc.addEventListener('close', () => reject(err('unreachable')))
      }).finally(() => timers.clearTimeout(t))
    }
    const ch = wrap(dc, timers)
    const fps = fingerprints(pc)
    if (!fps) throw err('fake')
    const hello = await padHandshake({ ch, fps, tv, inst, name, fill, level })
    const alive = keepAlive({ ch, lost: () => end(), timers, now })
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
      const m = fromTv(decode(text))
      if (m && m.t !== 'ping') onMessage(m)
    })
    return { name: hello.name, f: hello.f, send: m => ch.send(m), close () { closing = true; end() } }
  } catch (e) {
    try { pc.close() } catch { /* already gone */ }
    throw e.code ? e : err('unreachable', e.message)
  }
}
