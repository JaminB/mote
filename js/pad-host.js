// The page hosting its remotes: listens in its room on the trackers, answers offers, runs the handshake,
// and hands every checked message of a connected remote to app.js. Bounded on every side: offers per
// minute, handshakes at once, messages per second per remote, one connection per remote. The browser's
// RTCPeerConnection, WebSocket and timers are passed in (tested against fakes).
import { hostSignal, bin } from './pad-signal.js'
import { makeAnswer, iceSaw, fingerprints, tvHandshake, keepAlive } from './pad-link.js'
import { decode, fromPad, bucket } from './pad-wire.js'

export const MAX_PENDING = 3 // handshakes under way at once
export const OFFERS = { rate: 12 / 60, burst: 6 } // offers answered: a reconnecting phone sends one every few seconds at most
export const MESSAGES = { rate: 30, burst: 40 } // per remote: a held key repeats about 9 times a second
export const CHANNEL_MS = 15000 // an answered offer whose channel never opens is given up

/**
 * deps: { trackers, hash (Uint8Array, roomHash), host() -> the page's record, tvName() -> string, RTC,
 * WebSocket, timers, now, fill, onLive(session), onEnd(session), onMessage(session, msg), level (the feature
 * level this page speaks, default FEATURES), onReach(ok) (hostSignal's: can a phone find this page), onTrouble(saw)
 * (an offer was answered, its channel never opened, and no phone connected since; saw: iceSaw's) }
 * session: { id, inst, name, claim, f (the level the remote and the page both speak), send(msg), close() }
 * -> { stop(), sessions() -> session[], kick(id) (a removed remote: closed at once), live() trackers up }
 */
export function createPadHost (deps) {
  const { trackers, hash, host, tvName, RTC, WebSocket, timers = globalThis, now = Date.now, fill, onLive = () => {}, onEnd = () => {}, onMessage = () => {}, onReach, onTrouble = () => {}, level } = deps
  const live = new Map() // pad id -> session
  // pad id -> install id: claims admitted (tvHandshake), kept while this host runs. A claim is made by the
  // handshake's last step, so a failed handshake never made one; the one thing that can still fail after
  // it is this host stopping, and then nothing reads them again.
  const claims = new Map()
  const offers = bucket(OFFERS)
  let pending = 0; let stopped = false
  let lives = 0 // connections made so far: a try taken before the last of them no longer tells anything
  const peer = bin((fill || (a => crypto.getRandomValues(a)))(new Uint8Array(20)))

  async function accept ({ offer, reply }) {
    if (stopped || pending >= MAX_PENDING || !offers.take(now())) return
    pending++
    const before = lives
    let pc = null; let giveUp = null
    try {
      const a = await makeAnswer({ RTC, offer, timers })
      pc = a.pc
      reply(a.answer)
      const { dc, ch } = await Promise.race([a.channel, new Promise((resolve, reject) => { giveUp = timers.setTimeout(() => reject(Object.assign(new Error('no channel'), { code: 'unreachable' })), CHANNEL_MS) })])
      timers.clearTimeout(giveUp)
      const fps = fingerprints(pc)
      if (!fps) throw new Error('no fingerprints')
      const who = await tvHandshake({ ch, fps, host, tvName: tvName(), now, fill, claims, level })
      if (stopped) throw new Error('stopped')
      pending--
      start(who, ch, pc, dc)
    } catch (e) {
      timers.clearTimeout(giveUp)
      pending--
      if (e.code === 'unreachable') {
        const saw = await iceSaw(pc, timers)
        // an offer does not say whose it is: any phone that connected since may be the one that tried again
        if (!stopped && lives === before) onTrouble(saw)
      }
      try { pc?.close() } catch { /* already gone */ }
    }
  }

  function start (who, ch, pc, dc) {
    // the same remote again, or the same phone under a new pairing (seenPad drops its older row): the
    // older connection is the stale one
    for (const o of [...live.values()]) if (o.id === who.id || (who.inst && o.inst === who.inst)) o.close()
    const msgs = bucket(MESSAGES)
    let ended = false
    const s = {
      ...who,
      send: m => ch.send(m),
      close () {
        if (ended) return
        ended = true
        alive.stop()
        if (live.get(s.id) === s) live.delete(s.id)
        try { ch.close(); pc.close() } catch { /* already gone */ }
        onEnd(s)
      }
    }
    const alive = keepAlive({ ch, lost: () => s.close(), timers, now })
    dc.addEventListener('close', () => s.close())
    live.set(s.id, s); lives++
    ch.onMessage(text => {
      alive.heard()
      const m = fromPad(decode(text))
      if (!m || m.t === 'ping' || m.t === 'hello' || m.t === 'auth' || !msgs.take(now())) return
      onMessage(s, m)
    })
    onLive(s)
  }

  const sig = hostSignal({ trackers, hash: bin(hash), peer, WebSocket, onOffer: o => { accept(o) }, onReach, timers, now })
  return {
    stop () { stopped = true; sig.stop(); for (const s of [...live.values()]) s.close() },
    sessions: () => [...live.values()],
    kick (id) { live.get(id)?.close() },
    live: () => sig.live()
  }
}
