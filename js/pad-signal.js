// Finding the other device: the WebSocket BitTorrent trackers Mote already uses carry one WebRTC offer
// from the remote to the page and one answer back, the way WebTorrent's peers meet. The "torrent" is the
// room's hash (pad-pair.js roomHash), which no real torrent has; the trackers relay SDP and see nothing
// else. Every tracker is tried at once and the first answer wins: on 2026-12-23 one of the five answered.
//
// The page (TV) stays announced in its room while it hosts remotes; a remote announces once with its
// offer and stops listening when an answer arrives. What a tracker sends is a stranger's text: capped,
// parsed and checked here, and an offer or answer for another room, or without a usable SDP, is dropped.
// WebSocket and timers are passed in, so all of it runs in tests against a fake tracker.

export const MAX_FRAME = 65536 // characters of one tracker message
export const MAX_SDP = 16384
export const ANNOUNCE_MIN_S = 60
export const ANNOUNCE_MAX_S = 300
export const ANNOUNCE_DEFAULT_S = 120
export const RETRY_MS = [2000, 5000, 15000, 30000, 60000] // a lost tracker is tried again after these, then every minute

/** 20 bytes as the "binary string" trackers use for info_hash, peer_id and offer_id. */
export const bin = bytes => String.fromCharCode(...bytes)
const isBin20 = s => typeof s === 'string' && s.length === 20 && !/[^\u0000-\u00ff]/.test(s) // eslint-disable-line no-control-regex

/** An SDP object as relayed -> { type, sdp } or null. */
export function checkSdp (d, type) {
  return !!d && typeof d === 'object' && d.type === type && typeof d.sdp === 'string' && d.sdp.length > 0 && d.sdp.length <= MAX_SDP
    ? { type, sdp: d.sdp }
    : null
}

/**
 * A tracker's message for room `hash` -> { offer, from, offerId } | { answer, from, offerId } |
 * { interval } | null. Anything for another room, or malformed, is null.
 */
export function readFrame (text, hash) {
  if (typeof text !== 'string' || text.length > MAX_FRAME) return null
  let m
  try { m = JSON.parse(text) } catch { return null }
  if (!m || typeof m !== 'object' || m.info_hash !== hash) return null
  if (m.offer && isBin20(m.peer_id) && isBin20(m.offer_id)) {
    const offer = checkSdp(m.offer, 'offer')
    return offer && { offer, from: m.peer_id, offerId: m.offer_id }
  }
  if (m.answer && isBin20(m.peer_id) && isBin20(m.offer_id)) {
    const answer = checkSdp(m.answer, 'answer')
    return answer && { answer, from: m.peer_id, offerId: m.offer_id }
  }
  if (Number.isFinite(m.interval)) return { interval: Math.min(ANNOUNCE_MAX_S, Math.max(ANNOUNCE_MIN_S, m.interval)) }
  return null
}

const announce = (hash, peer, extra) => JSON.stringify({ action: 'announce', info_hash: hash, peer_id: peer, uploaded: 0, downloaded: 0, left: 0, ...extra })

/**
 * The page's side: stay announced in the room on every tracker; call onOffer({ offer, from, offerId,
 * reply }) once per offer (the remote sends one offer through every tracker, so the same offer id is
 * handed on only the first time). reply(answer) sends the answer back through the tracker it came by.
 * -> { stop(), live() } live: how many trackers are connected now.
 */
export function hostSignal ({ trackers, hash, peer, WebSocket, onOffer, timers = globalThis, now = () => Date.now() }) {
  const seen = new Map() // offerId -> when (ms); forgotten after 2 minutes
  const socks = new Set()
  let stopped = false
  const open = (url, attempt = 0) => {
    if (stopped) return
    let ws
    try { ws = new WebSocket(url) } catch { return retry(url, attempt) }
    let tick = null; let up = false
    const send = extra => { try { ws.send(announce(hash, peer, extra)) } catch { /* already gone */ } }
    const again = s => { timers.clearTimeout(tick); tick = timers.setTimeout(() => { send({ numwant: 0, offers: [] }); again(s) }, s * 1000) }
    ws.onopen = () => { up = true; socks.add(ws); send({ event: 'started', numwant: 0, offers: [] }); again(ANNOUNCE_DEFAULT_S) }
    ws.onmessage = ev => {
      const f = readFrame(ev.data, hash)
      if (!f) return
      if (f.interval) return again(f.interval)
      if (!f.offer) return
      const t = now()
      for (const [id, at] of seen) if (t - at > 120e3) seen.delete(id)
      if (seen.has(f.offerId)) return
      seen.set(f.offerId, t)
      onOffer({ offer: f.offer, from: f.from, offerId: f.offerId, reply: answer => send({ to_peer_id: f.from, offer_id: f.offerId, answer }) })
    }
    ws.onclose = () => {
      timers.clearTimeout(tick); socks.delete(ws)
      if (!stopped) retry(url, up ? 0 : attempt)
    }
    ws.onerror = () => {}
  }
  // attempt: failures in a row so far; each waits longer, and a connection that was up starts over
  const retry = (url, attempt) => timers.setTimeout(() => open(url, attempt + 1), RETRY_MS[Math.min(attempt, RETRY_MS.length - 1)])
  for (const url of trackers) open(url)
  return {
    stop () {
      stopped = true
      for (const ws of socks) { try { ws.send(announce(hash, peer, { event: 'stopped', numwant: 0 })); ws.close() } catch { /* already gone */ } }
      socks.clear()
    },
    live: () => socks.size
  }
}

/**
 * The remote's side: announce one offer on every tracker and resolve with the first answer to it
 * ({ answer, from }); reject after `timeoutMs`, or once every tracker failed. Sockets close either way.
 */
export function padSignal ({ trackers, hash, peer, offerId, offer, WebSocket, timers = globalThis, timeoutMs = 12000 }) {
  return new Promise((resolve, reject) => {
    const socks = []
    let failed = 0; let done = false
    const finish = (err, val) => {
      if (done) return
      done = true
      timers.clearTimeout(timer)
      for (const ws of socks) { try { ws.close() } catch { /* already gone */ } }
      err ? reject(err) : resolve(val)
    }
    const timer = timers.setTimeout(() => finish(Object.assign(new Error('not answering'), { code: 'timeout' })), timeoutMs)
    const fail = () => { if (++failed === trackers.length) finish(Object.assign(new Error('no tracker'), { code: 'offline' })) }
    for (const url of trackers) {
      let ws
      try { ws = new WebSocket(url) } catch { fail(); continue }
      socks.push(ws)
      let up = false
      ws.onopen = () => { up = true; try { ws.send(announce(hash, peer, { event: 'started', numwant: 1, offers: [{ offer, offer_id: offerId }] })) } catch { /* already gone */ } }
      ws.onmessage = ev => {
        const f = readFrame(ev.data, hash)
        if (f?.answer && f.offerId === offerId) finish(null, { answer: f.answer, from: f.from })
      }
      ws.onclose = () => { if (!up) fail() }
      ws.onerror = () => {}
    }
    if (!trackers.length) finish(Object.assign(new Error('no tracker'), { code: 'offline' }))
  })
}
