// The connection between a remote and a Mote page: one WebRTC data channel, set up through the trackers
// (pad-signal.js) and opened only after both ends proved the pairing key (pad-wire.js). RTCPeerConnection,
// timers and randomness are passed in, so the whole exchange runs in tests against fakes; the page and the
// remote app only wire these to the browser's own.
import { decode, encode, fromPad, fromTv, fingerprint, nonce as newNonce, mac as hmac, macText, sameMac, FEATURES } from './pad-wire.js'
import { admit } from './pad-pair.js'
import { meetServers } from './pad-meet.js'
import { isPrivate } from './ip.js'

// The STUN servers WebTorrent itself uses (vendor/webtorrent.min.js): a phone and a PC on one network
// meet without them, through mDNS host candidates; across networks they need one. Nothing is relayed.
export const ICE_SERVERS = [{ urls: ['stun:stun.l.google.com:19302', 'stun:global.stun.twilio.com:3478'] }]
export const GATHER_MS = 1500 // the SDP goes out with whatever candidates arrived by then
export const HELLO_MS = 6000 // each handshake step must arrive within this
export const PING_MS = 4000
export const QUIET_MS = 12000 // a channel silent this long is taken as lost
export const LABEL = 'mote-pad'

const err = (code, msg = code) => Object.assign(new Error(msg), { code })
const closeQuietly = pc => { try { pc.close() } catch { /* already gone */ } }

/** Wait until ICE gathering completes, or GATHER_MS passed. */
function gathered (pc, timers) {
  if (pc.iceGatheringState === 'complete') return Promise.resolve()
  return new Promise(resolve => {
    const t = timers.setTimeout(done, GATHER_MS)
    function done () { timers.clearTimeout(t); pc.removeEventListener('icegatheringstatechange', check); resolve() }
    function check () { if (pc.iceGatheringState === 'complete') done() }
    pc.addEventListener('icegatheringstatechange', check)
  })
}

/**
 * The other end's private addresses, from its seal (pad-meet.js openSeal), given to the browser one by one: one it
 * does not take leaves the others.
 */
async function addHome (pc, lines = []) {
  const sdpMid = /^a=mid:(\S+)/m.exec(pc.remoteDescription?.sdp ?? '')?.[1]
  for (const candidate of lines) await pc.addIceCandidate({ candidate, ...(sdpMid && { sdpMid }), sdpMLineIndex: 0 }).catch(() => {})
}

/** The remote's side: a peer connection with its channel and a finished offer. hint: the bridge to ask too. -> { pc, dc, offer } */
export async function makeOffer ({ RTC, hint, timers = globalThis, signal }) {
  const pc = new RTC({ iceServers: [...ICE_SERVERS, ...meetServers(hint)] })
  const stop = () => closeQuietly(pc) // no longer wanted while it was still being made
  signal?.addEventListener('abort', stop, { once: true })
  try {
    const dc = pc.createDataChannel(LABEL, { ordered: true })
    await pc.setLocalDescription(await pc.createOffer())
    await gathered(pc, timers)
    return { pc, dc, offer: { type: 'offer', sdp: pc.localDescription.sdp } }
  } catch (e) { closeQuietly(pc); throw e } finally { signal?.removeEventListener('abort', stop) } // the caller never had it, so it cannot close it
}

/** The remote's side, once the answer came back. home: the page's private addresses (addHome). */
export async function takeAnswer (pc, answer, home) {
  await pc.setRemoteDescription(answer)
  await addHome(pc, home)
}

/**
 * The page's side: answer an offer. -> { pc, answer, channel: Promise<{ dc, ch }> }, ch: wrap()'s, made the
 * moment the channel appears, so a message the remote sends at once is queued, not lost. hint: this page's bridge,
 * asked too; home: the remote's private addresses (addHome).
 */
export async function makeAnswer ({ RTC, offer, hint, home, timers = globalThis }) {
  const pc = new RTC({ iceServers: [...ICE_SERVERS, ...meetServers(hint)] })
  try {
    const channel = new Promise(resolve => pc.addEventListener('datachannel', ev => { if (ev.channel?.label === LABEL) resolve({ dc: ev.channel, ch: wrap(ev.channel, timers) }) }))
    await pc.setRemoteDescription(offer)
    await addHome(pc, home)
    await pc.setLocalDescription(await pc.createAnswer())
    await gathered(pc, timers)
    return { pc, answer: { type: 'answer', sdp: pc.localDescription.sdp }, channel }
  } catch (e) { closeQuietly(pc); throw e }
}

/**
 * What one side's SDP offered to be reached at, by kind only, never an address: near (an address of its own, or the
 * name that hides it: on the home network, a VPN's or a public one, which it does not say; also when its bridge told it), far (the address the internet sees). -> { near, far }
 */
export function offered (sdp) {
  const all = [...String(sdp ?? '').matchAll(/^a=candidate:(.*) typ (\w+)/gm)].map(m => ({ own: m[2] === 'host' || isPrivate(m[1].split(' ')[4]), seen: m[2] === 'srflx' || m[2] === 'prflx' }))
  return { near: all.some(c => c.own), far: all.some(c => c.seen && !c.own) }
}

/**
 * What a connection that never opened saw, for the words that say why (sawWords): what each side offered,
 * how many ways were tried, and whether anything of the other end's arrived here. Kinds and counts only.
 * Ask before closing pc; statistics that fail or hang count as nothing seen.
 */
export async function iceSaw (pc, timers = globalThis) {
  let tried = 0; let heard = false; let t
  try {
    const stats = await Promise.race([pc.getStats(), new Promise(resolve => { t = timers.setTimeout(() => resolve([]), 1000) })])
    stats.forEach(s => {
      if (s.type !== 'candidate-pair') return
      if (s.requestsSent > 0) tried++
      if (s.requestsReceived > 0 || s.responsesReceived > 0) heard = true
    })
  } catch { /* no statistics here */ } finally { timers.clearTimeout(t) }
  return { mine: offered(pc.localDescription?.sdp), theirs: offered(pc.remoteDescription?.sdp), tried, heard }
}

/** Why two devices may not reach each other: nothing here was seen, so it is all "may". */
export const APART = 'They may be on different networks, or on a guest Wi-Fi that keeps devices apart, or a VPN or firewall on either of them may be in the way.'

/** What was seen (iceSaw), in one line. me / other: the two devices' names, as in "this phone". */
export function sawWords (saw, me, other) {
  if (!saw) return ''
  const has = o => o.near && o.far ? 'an address of its own and the one the internet sees' : o.near ? 'only an address of its own' : o.far ? 'only the address the internet sees' : 'no address'
  // none counted says nothing: a browser forgets the ways it tried once it has given up on them
  const tried = saw.tried ? `${saw.tried} ${saw.tried === 1 ? 'way' : 'ways'} tried. ` : ''
  return `${tried}Offered by ${me}: ${has(saw.mine)}; by ${other}: ${has(saw.theirs)}.${saw.heard ? ` Something from ${other} did arrive.` : ''}`
}

/** Both ends' fingerprints as this end saw them: offer (the remote's) and answer (the page's), or null. */
export function fingerprints (pc) {
  const loc = fingerprint(pc.localDescription?.sdp); const rem = fingerprint(pc.remoteDescription?.sdp)
  if (!loc || !rem) return null
  return pc.localDescription.type === 'offer' ? { offer: loc, answer: rem } : { offer: rem, answer: loc }
}

/**
 * A data channel as something to read one message at a time: { send(obj), next(ms) -> Promise<text>,
 * onMessage(fn) (after the handshake: every later message), close() }. Messages over MAX_MSG are dropped
 * by decode, never queued here beyond 32.
 */
export function wrap (dc, timers = globalThis) {
  const queue = []; const waiting = []; let later = null; let closed = false
  dc.addEventListener('message', ev => {
    const text = typeof ev.data === 'string' ? ev.data : ''
    if (later) return later(text)
    const w = waiting.shift()
    if (w) w.resolve(text)
    else if (queue.length < 32) queue.push(text)
  })
  dc.addEventListener('close', () => { closed = true; for (const w of waiting.splice(0)) w.reject(err('closed')) })
  return {
    send (m) { const s = encode(m); if (s && dc.readyState === 'open') dc.send(s) },
    next (ms) {
      if (queue.length) return Promise.resolve(queue.shift())
      if (closed) return Promise.reject(err('closed'))
      return new Promise((resolve, reject) => {
        const w = { resolve: v => { timers.clearTimeout(t); resolve(v) }, reject: e => { timers.clearTimeout(t); reject(e) } }
        const t = timers.setTimeout(() => { waiting.splice(waiting.indexOf(w), 1); reject(err('slow')) }, ms)
        waiting.push(w)
      })
    },
    onMessage (fn) { later = fn; for (const t of queue.splice(0)) fn(t) },
    close () { try { dc.close() } catch { /* already gone */ } }
  }
}

/**
 * The page proves itself and checks the remote. ch: wrap()'s channel; fps: fingerprints(); host(): the
 * page's record now (pad-pair.js checkHost). claims: pad id -> install id, the claims this page admitted
 * and may not have written to its record yet (shared by every handshake of one host): a second phone that
 * claims the same link meanwhile is told 'used', not admitted too. level: the feature level this page speaks
 * (pad-wire FEATURES; a level-1 page says none). -> { id, inst, name, claim, f: the level both speak } on
 * success; on failure the remote is told why (when it may know) and this throws with that code.
 */
export async function tvHandshake ({ ch, fps, host, tvName, now = Date.now, fill, claims = new Map(), level = FEATURES }) {
  const hello = fromPad(decode(await ch.next(HELLO_MS)))
  if (hello?.t !== 'hello') throw err('bad')
  const pad = host()?.pads.find(p => p.id === hello.id)
  if (!pad) { ch.send({ t: 'no', why: 'gone' }); throw err('gone') }
  const nT = newNonce(fill)
  const base = { nR: hello.n, nT, offer: fps.offer, answer: fps.answer }
  ch.send({ t: 'hi', n: nT, mac: await hmac(pad.key, macText('tv', base)) })
  const auth = fromPad(decode(await ch.next(HELLO_MS)))
  if (auth?.t !== 'auth' || !sameMac(auth.mac, await hmac(pad.key, macText('pad', { ...base, inst: auth.inst })))) {
    ch.send({ t: 'no', why: 'bad' }); throw err('bad')
  }
  let said = admit(host(), hello.id, auth.inst, now())
  if (said === 'claim' && claims.has(hello.id) && claims.get(hello.id) !== auth.inst) said = 'used'
  if (said !== 'ok' && said !== 'claim') { ch.send({ t: 'no', why: said }); throw err(said) }
  if (said === 'claim') claims.set(hello.id, auth.inst) // at once, in the same turn as the check above
  ch.send({ t: 'ok', name: tvName, ...(level > 1 && { f: level }) })
  return { id: hello.id, inst: auth.inst, name: auth.name, claim: said === 'claim', f: Math.min(level, auth.f) }
}

/**
 * The remote checks the page and proves itself. tv: { id, key }; inst / name: this phone's.
 * level: the feature level this phone speaks (a level-1 phone says none).
 * -> { name (the page's), f: the level both speak } on success; throws 'gone' | 'used' | 'bad' | 'busy' | 'fake' | 'slow' | 'closed'.
 * 'fake': the other end could not prove the key (not the page this was paired with, or someone between).
 */
export async function padHandshake ({ ch, fps, tv, inst, name, fill, level = FEATURES }) {
  const nR = newNonce(fill)
  ch.send({ t: 'hello', v: 1, id: tv.id, n: nR })
  const hi = fromTv(decode(await ch.next(HELLO_MS)))
  if (hi?.t === 'no') throw err(hi.why)
  if (hi?.t !== 'hi') throw err('fake')
  const base = { nR, nT: hi.n, offer: fps.offer, answer: fps.answer }
  if (!sameMac(hi.mac, await hmac(tv.key, macText('tv', base)))) throw err('fake')
  ch.send({ t: 'auth', mac: await hmac(tv.key, macText('pad', { ...base, inst })), inst, name, ...(level > 1 && { f: level }) })
  const ok = fromTv(decode(await ch.next(HELLO_MS)))
  if (ok?.t === 'no') throw err(ok.why)
  if (ok?.t !== 'ok') throw err('fake')
  return { name: ok.name, f: Math.min(level, ok.f) }
}

/**
 * Keeping a live channel honest: a ping every PING_MS, and lost() once nothing arrived for QUIET_MS.
 * -> { heard(), stop() }: call heard() on every message from the other end.
 */
export function keepAlive ({ ch, lost, timers = globalThis, now = Date.now }) {
  let last = now()
  const t = timers.setInterval(() => {
    if (now() - last > QUIET_MS) { timers.clearInterval(t); lost() } else ch.send({ t: 'ping' })
  }, PING_MS)
  return { heard () { last = now() }, stop () { timers.clearInterval(t) } }
}
