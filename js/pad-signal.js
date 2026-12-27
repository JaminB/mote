// Finding the other device: the WebSocket BitTorrent trackers Mote already uses carry one WebRTC offer
// from the remote to the page and one answer back, the way WebTorrent's peers meet. The "torrent" is the
// room's hash (pad-pair.js roomHash), which no real torrent has; the trackers relay SDP and see nothing
// else. Every tracker is tried at once and the first answer wins: on 2026-12-26 two of the five answered.
// Both sides announce `left: 1` (still fetching): tracker.openwebtorrent.com relays nothing between two
// peers that both say they have everything (`left: 0`), and one side saying 1 is enough for it.
//
// The page (TV) stays announced in its room while it hosts remotes; a remote announces once with its
// offer and stops listening when an answer arrives. While it waits, a remote is in the room too, and a
// tracker hands each offer to whichever peers of the room it picks, so a remote sends its one offer
// several times under distinct ids (padSignal's offerIds): one copy for each peer the room can hold
// reaches the page even when other remotes are connecting at the same moment. What a tracker sends is a stranger's text: capped,
// parsed and checked here, and an offer or answer for another room, or without a usable SDP, is dropped.
// WebSocket and timers are passed in, so all of it runs in tests against a fake tracker.

export const MAX_FRAME = 65536 // characters of one tracker message
export const MAX_SDP = 16384
export const ANNOUNCE_MIN_S = 60
export const ANNOUNCE_MAX_S = 300
export const ANNOUNCE_DEFAULT_S = 120
export const REACH_MS = 12000 // no tracker connected for this long: said to be out of reach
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

const announce = (hash, peer, extra) => JSON.stringify({ action: 'announce', info_hash: hash, peer_id: peer, uploaded: 0, downloaded: 0, left: 1, ...extra })

/**
 * The page's side: stay announced in the room on every tracker; call onOffer({ offer, from, offerId,
 * reply }) once per offer (the remote sends one offer through every tracker, under several ids, so an
 * offer is handed on only the first time its id or its sender is seen). reply(answer) sends the answer
 * back through the tracker it came by. onReach(true) when a tracker connects, onReach(false) once every one
 * failed or none connected for REACH_MS; only changes are said. -> { stop(), live() } live: how many
 * trackers are connected now.
 */
export function hostSignal ({ trackers, hash, peer, WebSocket, onOffer, onReach = () => {}, timers = globalThis, now = () => Date.now() }) {
  const seen = new Map() // 'o' + offer id, 'p' + sender -> when (ms); forgotten after 2 minutes
  const socks = new Set() // every socket from the moment it is made, so stop() also ends one still connecting
  const up = new Set() // the ones open now
  const failed = new Set() // trackers that could not be reached since one last was
  let stopped = false; let told = null; let quiet = null
  const reach = v => { timers.clearTimeout(quiet); quiet = null; if (v !== told && !stopped) { told = v; onReach(v) } }
  const none = url => { // no tracker is connected: every one failed, or it has lasted
    if (stopped || up.size) return
    if (url) failed.add(url)
    if (failed.size >= trackers.length) reach(false)
    else quiet ??= timers.setTimeout(() => reach(false), REACH_MS)
  }
  const open = (url, attempt = 0) => {
    if (stopped) return
    let ws
    try { ws = new WebSocket(url) } catch { none(url); return retry(url, attempt) }
    socks.add(ws)
    let tick = null; let was = false
    const send = extra => { try { ws.send(announce(hash, peer, extra)) } catch { /* already gone */ } }
    const again = s => { timers.clearTimeout(tick); tick = timers.setTimeout(() => { send({ numwant: 0, offers: [] }); again(s) }, s * 1000) }
    ws.onopen = () => {
      if (stopped) { try { ws.close() } catch { /* already gone */ } return }
      was = true; up.add(ws); failed.clear(); reach(true); send({ event: 'started', numwant: 0, offers: [] }); again(ANNOUNCE_DEFAULT_S)
    }
    ws.onmessage = ev => {
      if (stopped) return
      const f = readFrame(ev.data, hash)
      if (!f) return
      if (f.interval) return again(f.interval)
      if (!f.offer) return
      const t = now()
      for (const [id, at] of seen) if (t - at > 120e3) seen.delete(id)
      if (seen.has('o' + f.offerId) || seen.has('p' + f.from)) return
      seen.set('o' + f.offerId, t); seen.set('p' + f.from, t)
      onOffer({ offer: f.offer, from: f.from, offerId: f.offerId, reply: answer => send({ to_peer_id: f.from, offer_id: f.offerId, answer }) })
    }
    ws.onclose = () => {
      timers.clearTimeout(tick); socks.delete(ws); up.delete(ws)
      none(was ? null : url)
      if (!stopped) retry(url, was ? 0 : attempt)
    }
    ws.onerror = () => {}
  }
  // attempt: failures in a row so far; each waits longer, and a connection that was up starts over
  const retry = (url, attempt) => timers.setTimeout(() => open(url, attempt + 1), RETRY_MS[Math.min(attempt, RETRY_MS.length - 1)])
  for (const url of trackers) open(url)
  none()
  return {
    stop () {
      stopped = true; timers.clearTimeout(quiet)
      for (const ws of socks) {
        try { if (up.has(ws)) ws.send(announce(hash, peer, { event: 'stopped', numwant: 0 })) } catch { /* already gone */ }
        try { ws.close() } catch { /* already gone */ }
      }
      socks.clear(); up.clear()
    },
    live: () => up.size
  }
}

/**
 * The remote's side: announce one offer on every tracker, under each of `offerIds` (distinct ids, so a
 * tracker hands a copy to that many peers of the room and one of them is the page), and resolve with the
 * first answer to any of them ({ answer, from }); only the page answers, and later answers are not read.
 * Reject after `timeoutMs` ('timeout'; 'offline' when no tracker is connected then), or once every tracker
 * failed or closed ('offline'): with none left no answer can come; or when `signal` (an AbortSignal) says the offer is
 * no longer wanted ('closed'): one still reaching a tracker is then never sent. Sockets close either way.
 */
export function padSignal ({ trackers, hash, peer, offerIds, offer, WebSocket, timers = globalThis, timeoutMs = 12000, signal }) {
  const mine = new Set(offerIds)
  const offers = [...mine].map(id => ({ offer, offer_id: id }))
  return new Promise((resolve, reject) => {
    const socks = []
    const up = new Set(); let ended = 0; let done = false
    const finish = (err, val) => {
      if (done) return
      done = true
      timers.clearTimeout(timer)
      for (const ws of socks) { try { ws.close() } catch { /* already gone */ } }
      err ? reject(err) : resolve(val)
    }
    const stop = () => finish(Object.assign(new Error('not wanted'), { code: 'closed' }))
    const noTracker = () => Object.assign(new Error('no tracker'), { code: 'offline' })
    const timer = timers.setTimeout(() => finish(up.size ? Object.assign(new Error('not answering'), { code: 'timeout' }) : noTracker()), timeoutMs)
    if (signal?.aborted) return stop()
    signal?.addEventListener('abort', stop, { once: true })
    const fail = () => { if (++ended === trackers.length) finish(noTracker()) }
    for (const url of trackers) {
      let ws
      try { ws = new WebSocket(url) } catch { fail(); continue }
      socks.push(ws)
      ws.onopen = () => { if (done) return; up.add(ws); try { ws.send(announce(hash, peer, { event: 'started', numwant: offers.length, offers })) } catch { /* already gone */ } }
      ws.onmessage = ev => {
        const f = readFrame(ev.data, hash)
        if (f?.answer && mine.has(f.offerId)) finish(null, { answer: f.answer, from: f.from })
      }
      ws.onclose = () => { up.delete(ws); fail() }
      ws.onerror = () => {}
    }
    if (!trackers.length) finish(noTracker())
  })
}
