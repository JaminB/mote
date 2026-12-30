// The loader: one ordered list of steps between "play" and the first frame (or after a seek),
// computed from a plain snapshot of facts. Pure, so it is unit-tested; app.js gathers the facts
// and renders the result, and the torrent page's status line uses the same words.
//
// Rules: nothing plays until every step is done. A step that does not apply is left out, not
// shown as skipped. A fraction is given only where the total is known; otherwise it is null and
// the progress line is drawn indeterminate. All wording lives here.
import { fmtBytes, fmtSpeed, fmtTime, plural } from './format.js'

export const START_AHEAD = 4 // seconds of video buffered past the playhead before playback starts
export const SEEK_AHEAD = 2 // the same after a seek or a stall
export const AUDIO_AHEAD = 20 // seconds of converted audio ahead before playback (re)starts (fixaudio.js uses this)
export const NO_PEERS_AFTER = 25 // seconds without a peer before saying so (in-page WebRTC)
// Through the bridge peers come from TCP and the DHT (librqbit opens no uTP socket; with incoming
// connections on it listens on TCP only): a swarm found only through the DHT often takes longer than
// 25 s, which is no reason to warn.
export const NO_PEERS_BRIDGE_AFTER = 60
export const STILL_LOOKING_AFTER = 25 // through the bridge: "still looking" from here until the warning
export const FEW_AFTER = 8 // seconds at "finding peers" before the loader names how few share a torrent stream health scored poorly
export const FEW_SCORE = 49 // the highest score that counts as "few share this"
export const FEW_SEEDERS = 10 // and fewer seeders than stream health's own "few" (K.FEW in health.js): a low score for another reason says nothing of how many share
const fewWords = n => Number.isInteger(n) && n > 0 ? `few people share this: ${n}` : 'nobody shares the whole file right now'
export const noPeersAfter = mode => mode === 'bridge' ? NO_PEERS_BRIDGE_AFTER : NO_PEERS_AFTER
export const SLOW_META_AFTER = 45 // seconds with peers but no file details before saying so
export const UNREACHED_AFTER = 10 // seconds without a peer, or a byte, before the proxy that leads to no tracker is named
export const STALL_AFTER = 20 // seconds without a new byte while buffering before saying so
export const PIECE_WAIT = 12 // seconds the bridge's read waits on one piece, data still arriving, before the loader says so: the bridge's own HOLD_SECS (stuck.rs), so an ordinary cold seek never shows it

export const LABEL = {
  peers: 'finding peers',
  meta: 'getting file details',
  buffer: 'buffering video',
  load: 'loading file',
  audio: 'checking audio',
  fix: 'preparing audio',
  fixSeek: 'converting audio',
  ready: 'ready',
  connected: 'connected',
  starting: 'starting',
  offline: 'offline · saved file list',
  cache: 'from the cache',
  kept: 'from the kept file',
  idle: 'idle · fetches when played',
  checking: 'checking data on disk',
  noNetwork: 'no network',
  held: 'paused in the bridge'
}

// Warnings are fixed sentences (no running numbers) so the live region reads each once.
export const WARN = {
  peersWebrtc: 'No WebRTC peers yet. Swarms with only TCP/UDP peers need the bridge.',
  peersBridge: 'No peers yet. The swarm may be inactive.',
  meta: 'Peers found, but none has sent the file details yet.',
  stall: 'No data for a while. Peers may have stopped sending.',
  fixFailed: 'Could not convert the audio. Playing without sound.',
  // in-page WebTorrent and the browser says it has no network: say so at once rather than spin
  offline: 'No network connection. Finding peers needs one; the library and the bridge still work.'
}

const clamp = x => Math.max(0, Math.min(1, x))
const secs = x => (Math.floor(x * 10) / 10).toFixed(1)

const FETCHES = new Set(['peers', 'meta', 'buffer', 'load']) // the steps that wait for data
const attachedOf = m => m !== null && typeof m === 'object' && m.attached === true && Number.isSafeInteger(m.pieces) && m.pieces >= 0

/**
 * The peers of a torrent through the bridge, and whether one of your other Motes gives it pieces now. The
 * bridge counts its link on this computer to your other Motes as one of the torrent's peers (bridge/API.md,
 * "Playing from a pair"): once a Mote holds pieces of it (`/state` `fromMotes.attached`) and has given some
 * (`pieces` > 0), that link is connected, and it is not a stranger in the swarm. Before it gave any, the link
 * may be open already and counted: then this count is one more than the strangers, for a moment. An older
 * bridge sends no `fromMotes`: the count is as it was. A bridge from 0.10 on counts no such link (motesNow's
 * `apart`): nothing is taken off. giving: moteWatch() said it gives pieces now.
 * -> { peers: strangers, mote: a Mote gives pieces now }
 */
export function peersOf (count, fromMotes, giving = false) {
  const n = Number.isSafeInteger(count) && count > 0 ? count : 0
  const linked = attachedOf(fromMotes) && fromMotes.pieces > 0
  return { peers: linked && fromMotes.apart !== true ? Math.max(0, n - 1) : n, mote: linked && giving === true }
}

/** Seconds a Mote counts as giving a torrent pieces after its count last grew (moteWatch). */
export const MOTE_GIVING_FOR = 10
/** Seconds between two readings of a torrent's count above which moteWatch does not compare them: it grew at some time, not now. */
export const MOTE_READ_OLD = 15
/** Seconds between reads of `/state` while a torrent in view may get pieces from a Mote (motePollDue). */
export const MOTE_POLL = 4

/**
 * Whether one of your other Motes gives a torrent pieces now. `/state` `fromMotes.pieces` counts every
 * piece taken from your other Motes this run, so "gave some" is not "gives now" (a Mote that held the first
 * half of a file gives nothing once playback is past it). A Mote counts as giving while that count grew
 * between two reads, for MOTE_GIVING_FOR seconds after it last grew. It keeps the last count and when it
 * grew, per torrent. A count is compared only with one read at most MOTE_READ_OLD seconds before (a title
 * opened again finds a count that grew while nobody looked) and from the same source (`live`: the events
 * stream, swarm.js motesNow; `/state` counts another span): else it is what the next read is compared with.
 * at: when this count was read (ms; the same reading is looked at many times).
 * -> giving(hash, fromMotes, now in ms, at) -> bool
 */
export function moteWatch () {
  const seen = new Map()
  return (hash, fromMotes, now, at = now) => {
    if (!attachedOf(fromMotes)) { seen.delete(hash); return false }
    const was = seen.get(hash)
    const { pieces, live = false } = fromMotes
    let grew = was ? was.grew : -Infinity
    if (was && was.live === live) {
      // fewer: a new run of the bridge, a count to compare the next read with
      if (pieces < was.pieces) grew = -Infinity
      else if (pieces > was.pieces && at - was.at <= MOTE_READ_OLD * 1000) grew = at
    }
    seen.set(hash, { pieces, live, grew, at })
    return now - grew < MOTE_GIVING_FOR * 1000
  }
}

/** Seconds a torrent being fetched but held by no Mote is watched for one to join, from when it came into view. */
export const MOTE_JOIN_FOR = 20

/**
 * Whether to read `/state` again for moteWatch. `/state` is the whole library's state, so only while it can
 * matter: inView [{ fromMotes, live, since }]: `/state`'s `fromMotes` (only a 0.9 bridge sends it), whether the
 * bridge fetches the torrent now, and when it came into view (ms); last: when `/state` was last read (ms).
 * A torrent a Mote holds pieces of (`attached`) asks every MOTE_POLL s; one being fetched that no Mote holds
 * asks only in its first MOTE_JOIN_FOR s in view (a Mote that joins just after the player opened), never after.
 */
export function motePollDue (inView, last, now) {
  if (now - (Number.isFinite(last) ? last : -Infinity) < MOTE_POLL * 1000) return false
  return (Array.isArray(inView) ? inView : []).some(t => t && t.fromMotes !== null && typeof t.fromMotes === 'object' &&
    (t.fromMotes.attached === true || (t.live === true && now - t.since < MOTE_JOIN_FOR * 1000)))
}

/**
 * Where pieces come from, in words. mote: null (no Mote gives any), or the giving Mote's name ('' when it
 * cannot be told which). -> '3 peers' | 'from Desk' | 'from Desk and 2 peers' | 'from your other Mote'
 */
export function peersText (peers, mote = null) {
  if (mote == null) return plural(peers, 'peer')
  const who = mote || 'your other Mote'
  return peers > 0 ? `from ${who} and ${plural(peers, 'peer')}` : `from ${who}`
}
/** The same after a speed or a verb: 'from 3 peers' | 'from Desk and 2 peers'. */
export const fromText = (peers, mote = null) => mote == null ? `from ${plural(peers, 'peer')}` : peersText(peers, mote)

function peersStep (s) {
  // the whole file is on disk (bridge cache or kept): no peers are needed, so do not look for them
  if (s.local) return { id: 'peers', label: s.local === 'kept' ? LABEL.kept : LABEL.cache, done: true, detail: 'no peers needed' }
  // a file that is already shown needs no peers (an empty text file loads without fetching a byte)
  const fed = s.peers > 0 || s.mote != null
  const done = fed || s.received > 0 || (s.kind !== 'video' && !!s.media?.ready)
  if (done) return { id: 'peers', label: LABEL.peers, done, detail: fed ? peersText(s.peers, s.mote) : 'receiving data' }
  // only in-page: the bridge is on loopback and may have the file on disk, so it is never held back
  if (s.offline && s.mode !== 'bridge') return { id: 'peers', label: LABEL.peers, done, warn: true, detail: WARN.offline }
  if (s.unreached && s.waited >= UNREACHED_AFTER) return { id: 'peers', label: LABEL.peers, done, warn: true, detail: s.unreached }
  if (s.waited >= noPeersAfter(s.mode)) {
    const webrtc = s.mode !== 'bridge'
    return { id: 'peers', label: LABEL.peers, done, warn: true, detail: webrtc ? WARN.peersWebrtc : WARN.peersBridge, hint: webrtc ? 'bridge' : null }
  }
  if (s.mode !== 'bridge') return { id: 'peers', label: LABEL.peers, done, detail: 'webrtc peers only' }
  // stream health already said few share it: after a while, say how few rather than only "still looking"
  // only a count the trackers gave: none known (a DHT-only answer) is not "nobody"
  const n = s.health?.seeders
  const few = s.health && s.health.score <= FEW_SCORE && s.waited >= FEW_AFTER && Number.isInteger(n) && n < FEW_SEEDERS ? fewWords(n) : null
  if (few) return { id: 'peers', label: LABEL.peers, done, detail: few }
  // the bridge announces a torrent to public trackers: beside its own from 0.8.0 (publicTrackers), only
  // them before (fallback, which a 0.8.0 bridge still sends when it holds no tracker of its own)
  const via = (s.fallback || s.publicTrackers) ? 'tcp, dht and public trackers' : 'tcp and dht'
  return { id: 'peers', label: LABEL.peers, done, detail: s.waited >= STILL_LOOKING_AFTER ? 'still looking · ' + via : via }
}

function metaStep (s) {
  if (s.metadata) return { id: 'meta', label: LABEL.meta, done: true, detail: s.size ? fmtBytes(s.size) : '' }
  const slow = (s.peers > 0 || s.mote != null) && s.waited >= SLOW_META_AFTER
  return { id: 'meta', label: LABEL.meta, done: false, warn: slow, detail: slow ? WARN.meta : 'file list and sizes' }
}

/**
 * Seconds buffered past the playhead, and whether the element can play there. v: a media element.
 * No range may hold the playhead though the element plays from there: a film that starts a little after 0, or a place
 * just before the next picture. A settled element that says it can play then counts from the next range. In a real hole
 * it says it cannot, or is still seeking.
 */
export function mediaFacts (v) {
  if (!v || v.readyState < 1) return null
  const t = v.currentTime
  const b = v.buffered
  let ahead = 0
  let next = -1
  for (let i = 0; i < b.length; i++) {
    if (b.start(i) <= t + 0.1 && b.end(i) >= t) ahead = b.end(i) - t
    else if (next < 0 && b.start(i) > t) next = i
  }
  if (!ahead && next >= 0 && v.readyState >= 3 && !v.seeking) ahead = b.end(next) - b.start(next)
  return { loaded: true, ready: v.readyState >= 3, enough: v.readyState >= 4, ahead, left: isFinite(v.duration) ? v.duration - t : Infinity, blind: b.length === 0 }
}

function bufferStep (s, target, label) {
  const m = s.media
  // enough: the browser itself says it can play through (it may stop fetching while paused, so
  // waiting for our own target alone could wait forever)
  // blind: some files (seen: a Matroska film in Chrome) play with no buffered ranges reported at all, so
  // the seconds never come; there the browser's own word is all there is
  const done = !!m?.ready && (m.ahead >= target || m.ahead >= m.left - 0.25 || (!!m.enough && (m.ahead > 0 || !!m.blind)))
  const base = { id: 'buffer', label, done }
  if (done) return { ...base, detail: m.ahead >= m.left - 0.25 ? 'to the end' : m.ahead > 0 ? `${secs(m.ahead)} s ahead` : 'ready' }
  const disk = !!s.local || s.source === 'disk'
  if (s.unreached && s.idle >= UNREACHED_AFTER && !disk && s.source === 'waiting' && s.peers === 0 && s.mote == null) return { ...base, warn: true, detail: s.unreached }
  // bytes read from disk do not show up as received, so "no data for a while" would be false there
  if (s.idle >= STALL_AFTER && !disk) return { ...base, warn: true, detail: WARN.stall }
  // the bridge's read has sat on one missing piece while the rest of the file still arrives (a slow peer holds it)
  const onePiece = !disk && s.pieceWait >= PIECE_WAIT && s.speed > 0
  const speeds = `${fmtSpeed(s.speed)} · ${peersText(s.peers, s.mote)}`
  const via = disk ? 'from the cache' : onePiece ? `waiting for one piece · ${speeds}` : s.source === 'waiting' && s.peers === 0 && s.mote == null ? 'waiting for peers' : speeds
  if (!m?.loaded) return { ...base, detail: disk ? 'reading from the cache' : `${fmtBytes(s.received)} received · ${via}`, fraction: null }
  // the seconds are there but the browser cannot show this position yet (it needs the keyframe before it)
  if (m.ahead >= target) return { ...base, detail: `${secs(m.ahead)} s buffered · preparing the picture`, fraction: null }
  return { ...base, detail: `${secs(Math.min(m.ahead, target))} s of ${target} s · ${disk || onePiece ? via : fmtSpeed(s.speed)}`, fraction: clamp(m.ahead / target) }
}

function loadStep (s) {
  const done = !!s.media?.ready
  const fraction = s.kind === 'image' && s.size > 0 ? clamp(s.received / s.size) : null
  return { id: 'load', label: LABEL.load, done, detail: done ? '' : `${fmtBytes(s.received)} received · ${fmtSpeed(s.speed)}`, fraction }
}

function audioStep (s) {
  const a = s.audio
  if (!a) return { id: 'audio', label: LABEL.audio, done: false, detail: 'can this browser decode the sound' }
  const detail = s.fix ? (s.fix.codec ? `${s.fix.codec} needs converting` : 'needs converting') : a === 'ok' ? 'decodable' : 'could not tell; playing as is'
  return { id: 'audio', label: LABEL.audio, done: true, detail }
}

function fixStep (fix, label) {
  const base = { id: 'fix', label }
  switch (fix.phase) {
    case 'done': return { ...base, done: true, detail: 'converted' }
    case 'off': return { ...base, done: true, detail: 'skipped: playing without sound' }
    case 'failed': return { ...base, done: true, failed: true, warn: true, detail: WARN.fixFailed }
    case 'index': return { ...base, done: false, detail: 'reading the file index' }
    case 'copy': return { ...base, done: false, detail: `copying the file to temporary storage · ${Math.floor(clamp(fix.done / fix.total) * 100)}%`, fraction: clamp(fix.done / fix.total) }
    case 'loader': return { ...base, done: false, detail: 'loading the converter (first use, about 32 MB)' }
    default: {
      const need = fix.need || AUDIO_AHEAD
      const ready = Math.min(need, fix.ready || 0)
      if (ready >= need) return { ...base, done: true, detail: 'converted ahead' }
      return { ...base, done: false, detail: `${Math.floor(ready)} s of ${need} s converted`, fraction: clamp(ready / need) }
    }
  }
}

/**
 * facts: {
 *   kind      'video' | 'image' | 'text'
 *   mode      'bridge' | 'webrtc'
 *   fallback  the bridge announces this torrent to public-list trackers only (none of its own usable)
 *   publicTrackers  the bridge announces this torrent to public-list trackers, beside its own or not (0.8.0)
 *   seek      null for the start, or { at } for a seek (at: seconds) or a stall (at: null)
 *   peers, waited (s since the torrent started), metadata (file details known)
 *   mote      null, or one of your other Motes gives pieces now (peersOf, moteWatch): its name, '' when it
 *             cannot be told which; the name is words only. peers leaves out the bridge's link to it
 *   received  bytes of this file so far, size: its length, speed: bytes/s, idle: s since the last new byte
 *   media     null before the element has metadata, else { loaded, ready, enough, ahead, left, blind }
 *             (mediaFacts):
 *             ready = can play at the playhead, enough = the browser expects to play through,
 *             ahead = s buffered past it, left = s to the end, blind = the element reports no buffered
 *             ranges at all
 *   audio     null while checking, else 'ok' | 'silent' | 'unknown'
 *   fix       null, or { phase: 'index'|'copy'|'loader'|'convert'|'done'|'failed'|'off', done, total, ready, need, codec }
 *   error     null, or a sentence: the file cannot be played here
 *   local     null, or 'cache' | 'kept': the whole file is on disk (bridge), so no peers are needed
 *   source    null, or where the bridge served the latest bytes: 'disk' | 'peers' | 'waiting'
 *   pieceWait s the bridge's read of this file has waited on one missing piece (its `serving` `waited`), 0 when none
 *   offline   the browser reports no network (navigator.onLine false); ignored through the bridge
 *   closed    null, or why the bridge lets no torrent out ({ word, text }, gate.js closedNow): said in the place of any
 *             word about peers or data, since those are not what is missing
 *   unreached '' or a sentence (gate.js unreached): the proxy leads to none of Mote's own trackers. Said only while
 *             there are no peers, since a torrent's own trackers may still find some
 * }
 */
export function pipeline (s) {
  const f = { kind: 'video', mode: 'webrtc', offline: false, seek: null, peers: 0, mote: null, waited: 0, pieceWait: 0, metadata: false, received: 0, size: 0, speed: 0, idle: 0, media: null, audio: null, fix: null, error: null, local: null, source: null, ...s }
  let raw
  if (f.seek) {
    raw = [bufferStep(f, SEEK_AHEAD, f.seek.at != null ? `buffering at ${fmtTime(f.seek.at)}` : 'buffering')]
    if (f.fix) raw.push(fixStep(f.fix, LABEL.fixSeek))
  } else {
    raw = [peersStep(f), metaStep(f)]
    if (f.kind === 'video') {
      raw.push(bufferStep(f, START_AHEAD, LABEL.buffer), audioStep(f))
      if (f.fix) raw.push(fixStep(f.fix, LABEL.fix))
    } else raw.push(loadStep(f))
  }
  let active = null
  const steps = raw.map(st => {
    let state = st.failed ? 'failed' : st.done ? 'done' : 'pending'
    if (state === 'pending' && !active) { state = 'active'; active = st }
    if (st === active && f.closed && !f.local && FETCHES.has(st.id) && f.source !== 'disk') return { id: st.id, label: f.closed.word, state, detail: f.closed.text, warn: true, fraction: null, hint: null }
    return { id: st.id, label: st.label, state, detail: st.detail || '', warn: !!st.warn, fraction: st.fraction ?? null, hint: st.hint || null }
  })
  const act = active && steps.find(x => x.id === active.id)
  const failed = steps.find(x => x.state === 'failed')
  const error = f.error || null
  const done = !act && !error
  const headline = error ? 'cannot play' : act ? act.label : LABEL.ready
  return {
    steps,
    compact: !!f.seek,
    done,
    error,
    headline,
    position: act ? { n: steps.indexOf(act) + 1, of: steps.length } : null,
    detail: error || (act ? act.detail : ''),
    fraction: error || !act ? null : act.fraction,
    hint: act?.hint || null,
    // read by the polite live region: changes only when the step (or its warning) changes
    announce: error ? 'cannot play. ' + error : act ? act.label + (act.warn ? '. ' + act.detail : '') : failed ? failed.detail : LABEL.ready,
    notice: failed ? failed.detail : null,
    actions: error ? ['close'] : act?.id === 'fix' ? (f.seek ? ['skip-audio'] : ['skip-audio', 'close']) : f.seek ? [] : ['close']
  }
}

/**
 * The torrent page's status line, in the loader's words so the two never disagree.
 * facts: { torrent (a torrent object exists), connecting, metadata, peers, mote (as for pipeline()), received, waited, mode,
 *          state: the bridge's torrent state ('paused' | 'unloaded' | 'checking' | 'live' | 'error') or null,
 *          offline: the browser reports no network; only in-page WebTorrent is held back by that }
 * -> { tone: 'live' | 'wait' | 'off', text, notice: null | { text, hint } }
 */
export function torrentLine ({ torrent = false, connecting = false, metadata = false, peers = 0, mote = null, received = 0, waited = 0, mode = 'webrtc', state = null, offline = false, held = false, closed = null } = {}) {
  // the user paused it under bridge: not a stall, nothing to warn about
  if (held && torrent) return { tone: 'off', text: LABEL.held, notice: null }
  if (!torrent) return connecting ? { tone: 'wait', text: LABEL.starting, notice: null } : { tone: 'off', text: LABEL.offline, notice: null }
  // the bridge pauses a torrent with nothing to fetch: that is not "looking for peers", and no warning
  if (metadata && (state === 'paused' || state === 'unloaded')) return { tone: 'off', text: LABEL.idle, notice: null }
  if (metadata && state === 'checking') return { tone: 'wait', text: LABEL.checking, notice: null }
  if (closed) return { tone: 'off', text: closed.word, notice: { text: closed.text, hint: null } }
  const fed = peers > 0 || mote != null
  const live = fed || received > 0
  if (offline && mode !== 'bridge' && !live) return { tone: 'off', text: LABEL.noNetwork, notice: { text: WARN.offline, hint: null } }
  let notice = null
  if (!fed && waited >= noPeersAfter(mode)) {
    notice = mode === 'bridge' ? { text: WARN.peersBridge, hint: null } : { text: WARN.peersWebrtc, hint: 'bridge' }
  }
  if (!metadata) return { tone: 'wait', text: fed ? LABEL.meta : LABEL.peers, notice }
  if (!live) return { tone: 'wait', text: LABEL.peers, notice }
  return { tone: 'live', text: mote != null ? `${LABEL.connected} · ${peersText(peers, mote)}` : LABEL.connected, notice }
}

export const DOCK = {
  connect: 'connecting',
  peers: 'finding peers',
  meta: 'getting file details',
  buffer: 'buffering',
  held: 'paused while it is on its way',
  seek: 'buffering at the new place',
  // the dock has no silent fallback: sound is all it plays
  convertFailed: 'Could not convert the audio. Download it to play elsewhere.'
}

/**
 * The audio dock's state, so a listener always sees whether sound is coming or being waited for.
 * facts: {
 *   opening   a file was asked for and has not reached the element yet (connecting, or its file list on the way)
 *   held      it was paused meanwhile, and will arrive so
 *   peers, mote, metadata, waited (s since opening), mode, offline   as for pipeline()
 *   loaded    the element has a source (S.play is set)
 *   paused    the element is paused and nobody asked it to play
 *   ready     readyState >= HAVE_FUTURE_DATA: it can play at the playhead
 *   waiting   the element fired 'waiting' and has not played since
 *   seeking   a seek is being buffered
 *   speed, idle (s since the last new byte), local ('cache' | 'kept' | null), source   as for pipeline()
 *   ahead     s buffered past the playhead, or null
 *   error     null, or a sentence
 *   net       null, or netwait.js netWait() for a song of a network whose bytes are not there
 *   convert   null, or the converter's progress for a file the browser cannot decode (pipeline's `fix`:
 *             { phase, done, total, ready, need }) plus want: the listener asked for sound
 * }
 * -> { phase: 'connect' | 'buffer' | 'play' | 'pause' | 'error', busy, label, detail, warn, announce }
 * busy: something is being waited for; the dock spins and says what. announce changes only with the
 * label or a warning, so the live region does not read ticking numbers.
 */
export function dockState (s = {}) {
  const f = { opening: false, peers: 0, mote: null, metadata: false, waited: 0, mode: 'webrtc', offline: false, loaded: false, paused: true, ready: false, waiting: false, seeking: false, speed: 0, idle: 0, local: null, source: null, ahead: null, error: null, ...s }
  const out = (phase, label, detail = '', warn = false) => ({ phase, busy: phase === 'connect' || phase === 'buffer', label, detail, warn, announce: label + (warn ? '. ' + detail : '') })
  if (f.opening && f.held) {
    const r = dockState({ ...s, held: false })
    return r.warn ? r : out('pause', DOCK.held)
  }
  if (f.error) return out('error', 'cannot play', f.error, true)
  // a song of a network that is not here (netwait.js): its own words, never the converter's or the swarm's
  if (f.net) return { ...out(f.net.wait ? 'buffer' : 'error', f.net.label, f.net.detail, f.net.warn), announce: f.net.label + '. ' + f.net.detail }
  if (f.convert && !f.opening) {
    const c = f.convert
    if (c.phase === 'failed') return out('error', 'cannot play', DOCK.convertFailed, true)
    // reading and preparing happen whether or not it plays; the converter holds playback only when asked
    if (c.want || ['index', 'copy', 'loader'].includes(c.phase)) {
      const st = fixStep(c, c.phase === 'convert' ? LABEL.fixSeek : LABEL.fix)
      if (!st.done) return out('buffer', st.label, st.detail)
    }
  }
  const shut = f.closed && !f.local && f.source !== 'disk' // the bridge lets no torrent out: that, and not a want of peers
  if (shut && f.opening) return out('connect', f.closed.word, f.closed.text, true)
  if (f.opening && !f.metadata) {
    if (f.local) return out('connect', DOCK.connect, f.local === 'kept' ? LABEL.kept : LABEL.cache)
    const fed = f.peers > 0 || f.mote != null
    if (f.offline && f.mode !== 'bridge' && !fed) return out('connect', DOCK.peers, WARN.offline, true)
    if (!fed && f.unreached && f.waited >= UNREACHED_AFTER) return out('connect', DOCK.peers, f.unreached, true)
    if (!fed && f.waited >= noPeersAfter(f.mode)) return out('connect', DOCK.peers, f.mode === 'bridge' ? WARN.peersBridge : WARN.peersWebrtc, true)
    if (fed && f.waited >= SLOW_META_AFTER) return out('connect', DOCK.meta, WARN.meta, true)
    return out('connect', fed ? DOCK.meta : f.waited < 1 ? DOCK.connect : DOCK.peers, fed ? peersText(f.peers, f.mote) : '')
  }
  if (f.opening) return out('buffer', DOCK.buffer, via(f))
  if (!f.loaded || f.paused) return out('pause', '')
  if (f.ready && !f.waiting && !f.seeking) return out('play', '')
  if (shut) return out('buffer', f.closed.word, f.closed.text, true)
  const disk = !!f.local || f.source === 'disk'
  if (f.unreached && f.idle >= UNREACHED_AFTER && !disk && f.source === 'waiting' && f.peers === 0 && f.mote == null) return out('buffer', f.seeking ? DOCK.seek : DOCK.buffer, f.unreached, true)
  if (f.idle >= STALL_AFTER && !disk) return out('buffer', f.seeking ? DOCK.seek : DOCK.buffer, WARN.stall, true)
  return out('buffer', f.seeking ? DOCK.seek : DOCK.buffer, via(f))
}
function via (f) {
  if (f.local || f.source === 'disk') return f.local === 'kept' ? LABEL.kept : LABEL.cache
  const ahead = f.ahead > 0 ? `${Math.floor(f.ahead)} s ready · ` : ''
  if (f.peers === 0 && f.mote == null) return ahead + (f.source === 'waiting' ? 'waiting for peers' : 'no peers yet')
  return ahead + `${fmtSpeed(f.speed)} · ${peersText(f.peers, f.mote)}`
}

/**
 * Where playback of a file starts, in seconds, or null to leave it at the start. start: a time from a
 * share link or "from the start" (0); saved: the resume point. Both keep the resume margins (not in the
 * first 10 s, not in the last 15 s). exact: a time a plugin asked for, applied as given (0 included)
 * when it lies within the file; only plugins set it, so nothing changes for anyone else.
 */
export function startAt ({ exact = null, start = null, saved = null, duration = NaN } = {}) {
  if (exact != null) {
    if (!(exact >= 0)) return null
    return Number.isFinite(duration) && exact > duration ? null : exact
  }
  const s = start ?? saved ?? 0
  return s > 10 && s < duration - 15 ? s : null
}

/** The dock's playback speeds. */
export const RATES = [0.75, 1, 1.25, 1.5, 1.75, 2]
/** An audiobook's: finer steps around the speed of speech, and faster ones. */
export const BOOK_RATES = [0.75, 0.9, 1, 1.1, 1.2, 1.25, 1.3, 1.4, 1.5, 1.75, 2, 2.5, 3]
/** The speeds offered, plus the current speed when it is not one of them (a plugin may set e.g. 1.1). */
export function rateChoices (current, rates = RATES) {
  if (!Number.isFinite(current) || rates.includes(current)) return rates
  return [...rates, current].sort((a, b) => a - b)
}

/**
 * Whether an error event on a video or audio element is about its file. Android's WebView gives a video without a
 * poster one of its own, cannot load it for a video with `crossorigin`, and says so with the same event; the
 * element has no error then, and the file plays.
 */
export const mediaFailed = el => !!el?.error

/**
 * What the player says when the video element failed before it ever played. Through the bridge the
 * element's error says nothing about why, so the bridge's own word goes first: the torrent's error from
 * the events stream (`err`), or the stream's answer (`probe`: { ok, status, error, busy, retry, text } from a 1-byte
 * read; status 0 when it did not answer; `retry`: its Retry-After seconds, 0 when none). The file's format is blamed only when the bridge served bytes
 * (or there is no bridge) and the element still refused them.
 * -> a sentence
 */
const BUSY = 'The bridge has too many files open at once. Close another player or tab and try again.'
export function playError ({ played = false, ext = '', mode = 'webrtc', err = null, probe = null } = {}) {
  // too many reads open (x-mote-status: busy): the same before or after it played
  if (mode === 'bridge' && probe && !probe.ok && probe.status === 503 && probe.busy) return BUSY
  if (played) return 'Playback stopped: the file can no longer be read.'
  const format = 'This browser cannot play .' + (ext || '?') + ' files. Download to play elsewhere.'
  if (mode !== 'bridge') return format
  const failed = probe && !probe.ok && probe.error
  const why = err || (failed ? probe.text : null)
  if (why) return bridgeReason(why, failed ? probe.retry : 0)
  if (!probe) return format
  if (probe.ok) return format
  if (probe.status === 0) return 'The bridge did not answer. Check that it is running.'
  if (probe.status === 404) return 'The bridge no longer has this file. Open the torrent again.'
  if (probe.status === 409) return 'The bridge is not fetching this file (paused). Resume it to play.'
  return `The bridge could not serve this file (${probe.status}).`
}

// By the words only: an OS error number means another thing on another system (Linux's 5 is EIO,
// Windows' access denied; Windows' 112 is a full disk, Linux's host down).
const DISK_FULL = /not enough space|no space left|disk (is )?full|enospc|edquot|quota exceeded/i
/**
 * A librqbit error, in plain words; its own text, cut short, when it is none of the known ones. From
 * 0.8.0 the bridge starts such a torrent again by itself only when that is cheap and its disk was not
 * full; a play or a resume always does. So the words say what the user does next. `retry`: the
 * seconds the bridge said it waits (Retry-After: it was tried moments ago). Playing again before
 * then changes nothing; the bridge may start it by itself then, but only while something still wants
 * it to run, so the words promise nothing.
 */
export function bridgeReason (text, retry = 0) {
  const t = String(text || '').replace(/^torrent error:\s*/i, '').trim()
  const s = Math.ceil(Number(retry) || 0)
  const again = s > 0 ? ` in about ${s} s` : ''
  if (DISK_FULL.test(t)) return 'The bridge could not write to its disk (disk full?). Free some space, then play it again' + (again || ' (or resume it)') + '.'
  if (/permission denied|access is denied|eacces/i.test(t)) return 'The bridge may not write to its cache folder (permission denied). Fix that, then play it again' + again + '.'
  const short = t.length > 160 ? t.slice(0, 157) + '…' : t
  return 'The bridge stopped this torrent with an error' + (short ? ` (${short})` : '') + (again ? `. It was tried moments ago: play it again${again}.` : '. Play it again to try once more.')
}
