// The page hosting its remotes: listens in its room on the trackers, answers offers, runs the handshake,
// and hands every checked message of a connected remote to app.js. Bounded on every side: offers per
// minute, handshakes at once, messages per second per remote, one connection per remote. The browser's
// RTCPeerConnection, WebSocket and timers are passed in (tested against fakes).
import { hostSignal, bin } from './pad-signal.js'
import { makeAnswer, iceSaw, fingerprints, tvHandshake, keepAlive } from './pad-link.js'
import { decode, fromPad, bucket, FEATURES } from './pad-wire.js'
import { sealSdp, openSeal, unsealed, withoutHome } from './pad-meet.js'

export const MAX_PENDING = 3 // handshakes under way at once
export const OFFERS = { rate: 12 / 60, burst: 6 } // offers answered: a reconnecting phone sends one every few seconds at most
export const MESSAGES = { rate: 30, burst: 40 } // per remote: a held key repeats about 9 times a second
export const CHANNEL_MS = 15000 // an answered offer whose channel never opens is given up

/**
 * deps: { trackers, hash (Uint8Array, roomHash), host() -> the page's record, tvName() -> string, RTC,
 * WebSocket, timers, now, fill, onLive(session), onEnd(session), onMessage(session, msg), level (the feature
 * level this page speaks, default FEATURES), onReach(ok) (hostSignal's: can a phone find this page), onTrouble(saw)
 * (an offer was answered, its channel never opened, and the remote that sent it was not connected at any time since; saw:
 * iceSaw's; null: the remote that was told of connected after all) }
 * meet(), also in deps, -> a Promise of what hintFrom (pad-meet.js) says now, asked at every offer: the bridge's address can change.
 * session: { id, inst, name, claim, f (the level the remote and the page both speak), send(msg), close() }
 * -> { stop(), sessions() -> session[], kick(id) (a removed remote: closed at once), live() trackers up,
 * tell(hint) (the meeting point was turned on or off: the remotes connected now are told) }
 */
export function createPadHost (deps) {
  const { trackers, hash, host, tvName, RTC, WebSocket, timers = globalThis, now = Date.now, fill, onLive = () => {}, onEnd = () => {}, onMessage = () => {}, onReach, onTrouble = () => {}, meet = async () => null, level = FEATURES } = deps
  const live = new Map() // pad id -> session
  // pad id -> install id: claims admitted (tvHandshake), kept while this host runs. A claim is made by the
  // handshake's last step, so a failed handshake never made one; the one thing that can still fail after
  // it is this host stopping, and then nothing reads them again.
  const claims = new Map()
  const offers = bucket(OFFERS)
  let pending = 0; let stopped = false
  let told = null; let tells = 0 // the last hint tell() was given: newer than one asked for before it
  let lives = 0 // connections made so far
  // Whose try it was: the pad id its seal names, or '' for an offer without a seal (an older remote: which one it does not say).
  const opens = new Map() // that -> `lives` when it last connected
  const here = whose => [...live.values()].some(s => whose ? s.id === whose : !s.sealed)
  let trouble = null // whose failed try onTrouble was last given
  const peer = bin((fill || (a => crypto.getRandomValues(a)))(new Uint8Array(20)))

  async function accept ({ offer, reply }) {
    if (stopped || pending >= MAX_PENDING || !offers.take(now())) return
    pending++
    const before = lives
    let pc = null; let giveUp = null; let whose = ''; let was = false
    try {
      // whose offer it is says only its seal; an older remote has none, and gets the answer it always got
      let from = null; let seal = null
      for (const p of host()?.pads || []) {
        seal = await openSeal({ sdp: offer.sdp, role: 'offer', key: p.key, hash })
        if (seal) { from = p; whose = p.id; break }
      }
      was = here(whose) // its other offer was quicker
      const asked = tells
      const hint = await meet().catch(() => null)
      if (stopped) throw new Error('stopped')
      const a = await makeAnswer({ RTC, offer: { ...offer, sdp: unsealed(offer.sdp) }, hint, home: seal?.c, timers })
      pc = a.pc
      const sdp = from ? await sealSdp({ sdp: a.answer.sdp, role: 'answer', key: from.key, hash, hint, fill }) : withoutHome(a.answer.sdp, false).sdp
      reply({ ...a.answer, sdp })
      const { dc, ch } = await Promise.race([a.channel, new Promise((resolve, reject) => { giveUp = timers.setTimeout(() => reject(Object.assign(new Error('no channel'), { code: 'unreachable' })), CHANNEL_MS) })])
      timers.clearTimeout(giveUp)
      const fps = fingerprints(pc)
      if (!fps) throw new Error('no fingerprints')
      const who = await tvHandshake({ ch, fps, host, tvName: tvName(), now, fill, claims, level })
      if (stopped) throw new Error('stopped')
      pending--
      const s = start({ ...who, sealed: !!from }, ch, pc, dc)
      const h = tells === asked ? hint : told
      if (s.f >= 3 && h != null) s.send({ t: 'at', h })
    } catch (e) {
      timers.clearTimeout(giveUp)
      pending--
      if (e.code === 'unreachable') {
        const saw = await iceSaw(pc, timers)
        // a remote that is connected, or was at any time since this try began, got here another way: nothing to say
        if (!stopped && !was && !here(whose) && (opens.get(whose) || 0) <= before) { trouble = whose; onTrouble(saw) }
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
    live.set(s.id, s); lives++; opens.set(s.id, lives)
    if (!s.sealed) opens.set('', lives)
    if (trouble === s.id || (trouble === '' && !s.sealed)) { trouble = null; onTrouble(null) }
    ch.onMessage(text => {
      alive.heard()
      const m = fromPad(decode(text))
      if (!m || m.t === 'ping' || m.t === 'hello' || m.t === 'auth' || !msgs.take(now())) return
      onMessage(s, m)
    })
    onLive(s)
    return s
  }

  const sig = hostSignal({ trackers, hash: bin(hash), peer, WebSocket, onOffer: o => { accept(o) }, onReach, timers, now })
  return {
    stop () { stopped = true; sig.stop(); for (const s of [...live.values()]) s.close() },
    sessions: () => [...live.values()],
    kick (id) { live.get(id)?.close() },
    live: () => sig.live(),
    tell (h) { if (h == null) return; told = h; tells++; for (const s of live.values()) if (s.f >= 3) s.send({ t: 'at', h }) }
  }
}
