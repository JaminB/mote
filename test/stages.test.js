import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { pipeline, torrentLine, dockState, DOCK, LABEL, WARN, START_AHEAD, SEEK_AHEAD, AUDIO_AHEAD, NO_PEERS_AFTER, NO_PEERS_BRIDGE_AFTER, FEW_AFTER, FEW_SCORE, FEW_SEEDERS, STILL_LOOKING_AFTER, noPeersAfter, mediaFailed, playError, bridgeReason, SLOW_META_AFTER, STALL_AFTER, PIECE_WAIT, startAt, rateChoices, RATES, BOOK_RATES, mediaFacts } from '../js/stages.js'
import { K } from '../js/health.js'

const ids = r => r.steps.map(s => s.id)
const states = r => Object.fromEntries(r.steps.map(s => [s.id, s.state]))
const media = (ahead, extra = {}) => ({ loaded: true, ready: true, ahead, left: 600, ...extra })
// a video start where everything before the step under test is done
const base = { kind: 'video', mode: 'webrtc', peers: 3, metadata: true, size: 1e9, received: 5e6, speed: 2e6 }

describe('pipeline: start of a video', () => {
  it('begins with finding peers, everything else pending, an indeterminate line', () => {
    const r = pipeline({ kind: 'video' })
    expect(ids(r)).toEqual(['peers', 'meta', 'buffer', 'audio'])
    expect(states(r)).toEqual({ peers: 'active', meta: 'pending', buffer: 'pending', audio: 'pending' })
    expect(r.headline).toBe(LABEL.peers)
    expect(r.position).toEqual({ n: 1, of: 4 })
    expect(r.fraction).toBeNull()
    expect(r.done).toBe(false)
    expect(r.detail).toBe('webrtc peers only')
    expect(r.actions).toEqual(['close'])
    expect(r.compact).toBe(false)
  })

  it('names the bridge transports in bridge mode', () => {
    // librqbit connects out only (no listener), so there is no uTP to name
    expect(pipeline({ mode: 'bridge' }).detail).toBe('tcp and dht')
    expect(pipeline({ mode: 'bridge', fallback: true }).detail).toBe('tcp, dht and public trackers')
    expect(pipeline({ mode: 'webrtc', fallback: true }).detail).toBe('webrtc peers only')
  })

  it('names public trackers a 0.8.0 bridge gives beside the torrent\'s own', () => {
    expect(pipeline({ mode: 'bridge', publicTrackers: true }).detail).toBe('tcp, dht and public trackers')
    expect(pipeline({ mode: 'bridge', fallback: true, publicTrackers: true }).detail).toBe('tcp, dht and public trackers')
    // an older bridge sends no publicTrackers; a private torrent holds none
    expect(pipeline({ mode: 'bridge', fallback: false, publicTrackers: false }).detail).toBe('tcp and dht')
    expect(pipeline({ mode: 'webrtc', publicTrackers: true }).detail).toBe('webrtc peers only')
  })

  it('counts peers once found, then waits for file details', () => {
    const r = pipeline({ kind: 'video', peers: 2 })
    expect(states(r)).toMatchObject({ peers: 'done', meta: 'active' })
    expect(r.steps[0].detail).toBe('2 peers')
    expect(r.detail).toBe('file list and sizes')
  })

  it('treats received data as found peers even when the count reads zero', () => {
    expect(pipeline({ received: 10, metadata: true, size: 0 }).steps[0]).toMatchObject({ state: 'done', detail: 'receiving data' })
    expect(pipeline({ received: 10, metadata: true }).steps[1].detail).toBe('')
  })

  it('warns, with the bridge hint, when no WebRTC peer turns up', () => {
    const r = pipeline({ waited: NO_PEERS_AFTER })
    expect(r.steps[0]).toMatchObject({ state: 'active', warn: true, detail: WARN.peersWebrtc, hint: 'bridge' })
    expect(r.hint).toBe('bridge')
    expect(r.announce).toBe(LABEL.peers + '. ' + WARN.peersWebrtc)
  })

  it('through the bridge, says it is still looking before it warns at 60 s', () => {
    expect(noPeersAfter('bridge')).toBe(60)
    expect(noPeersAfter('webrtc')).toBe(NO_PEERS_AFTER)
    expect(pipeline({ waited: STILL_LOOKING_AFTER - 1, mode: 'bridge' }).steps[0]).toMatchObject({ warn: false, detail: 'tcp and dht' })
    const r = pipeline({ waited: NO_PEERS_AFTER, mode: 'bridge' })
    expect(r.steps[0]).toMatchObject({ state: 'active', warn: false, detail: 'still looking · tcp and dht' })
    expect(r.announce).toBe(LABEL.peers) // read once, not as a warning
    expect(pipeline({ waited: NO_PEERS_BRIDGE_AFTER - 1, mode: 'bridge', fallback: true }).steps[0].detail).toBe('still looking · tcp, dht and public trackers')
    expect(torrentLine({ torrent: true, waited: NO_PEERS_BRIDGE_AFTER - 1, mode: 'bridge' }).notice).toBeNull()
    expect(dockState({ opening: true, mode: 'bridge', waited: NO_PEERS_BRIDGE_AFTER - 1 }).warn).toBe(false)
  })

  it('through the bridge, names how few share a torrent stream health scored poorly, after 8 s', () => {
    const few = { score: 18, seeders: 3 }
    expect(pipeline({ waited: FEW_AFTER - 1, mode: 'bridge', health: few }).steps[0].detail).toBe('tcp and dht')
    expect(pipeline({ waited: FEW_AFTER, mode: 'bridge', health: few }).steps[0]).toMatchObject({ warn: false, detail: 'few people share this: 3' })
    expect(pipeline({ waited: FEW_AFTER, mode: 'bridge', health: { score: 0, seeders: 0 } }).steps[0].detail).toBe('nobody shares the whole file right now')
    expect(pipeline({ waited: FEW_AFTER, mode: 'bridge', health: { score: FEW_SCORE + 1, seeders: 3 } }).steps[0].detail).toBe('tcp and dht')
    // only what the trackers said: a score low for another reason (a download limit) with many sharing says nothing of
    // few, and an unknown count (a DHT-only answer) is not "nobody"
    expect(pipeline({ waited: FEW_AFTER, mode: 'bridge', health: { score: 20, seeders: 1000 } }).steps[0].detail).toBe('tcp and dht')
    expect(pipeline({ waited: FEW_AFTER, mode: 'bridge', health: { score: 12, seeders: null } }).steps[0].detail).toBe('tcp and dht')
    expect(pipeline({ waited: FEW_AFTER, mode: 'bridge', health: { score: 30, seeders: 9 } }).steps[0].detail).toBe('few people share this: 9')
    expect(FEW_SEEDERS).toBe(K.FEW) // the same "few" as the score's own reason
    expect(pipeline({ waited: FEW_AFTER, mode: 'webrtc', health: few }).steps[0].detail).toBe('webrtc peers only')
    expect(pipeline({ waited: NO_PEERS_BRIDGE_AFTER, mode: 'bridge', health: few }).steps[0]).toMatchObject({ warn: true, detail: WARN.peersBridge }) // the warning still wins
    expect(pipeline({ waited: FEW_AFTER, mode: 'bridge', peers: 2, health: few }).steps[0].detail).toBe('2 peers') // found: no longer looking
    expect(pipeline({ waited: FEW_AFTER, mode: 'bridge', health: few }).announce).toBe(LABEL.peers) // the number is not read out
  })

  it('warns without the hint in bridge mode', () => {
    const r = pipeline({ waited: NO_PEERS_BRIDGE_AFTER, mode: 'bridge' })
    expect(r.steps[0]).toMatchObject({ warn: true, detail: WARN.peersBridge, hint: null })
    expect(r.hint).toBeNull()
  })

  it('warns when peers never send the file details', () => {
    expect(pipeline({ peers: 1, waited: SLOW_META_AFTER - 1 }).steps[1].warn).toBe(false)
    expect(pipeline({ peers: 1, waited: SLOW_META_AFTER }).steps[1]).toMatchObject({ warn: true, detail: WARN.meta })
  })

  it('buffers by received bytes before the element knows the duration (no fake percentage)', () => {
    const r = pipeline({ ...base })
    expect(r.headline).toBe(LABEL.buffer)
    expect(r.detail).toBe('4.8 MB received · 1.9 MB/s · 3 peers')
    expect(r.fraction).toBeNull()
    expect(r.steps[1].detail).toBe('954 MB') // file details show the size
  })

  it('buffers by seconds once it does, with an honest fraction', () => {
    const r = pipeline({ ...base, media: media(1, { ready: true }) })
    expect(r.detail).toBe(`1.0 s of ${START_AHEAD} s · 1.9 MB/s`)
    expect(r.fraction).toBeCloseTo(1 / START_AHEAD)
    const notReady = pipeline({ ...base, media: media(9, { ready: false }) })
    expect(notReady.headline).toBe(LABEL.buffer) // enough seconds, but the element cannot play yet
    expect(notReady.detail).toBe('9.0 s buffered · preparing the picture')
    expect(notReady.fraction).toBeNull() // no false "full" bar while it waits
  })

  it('finishes buffering at the target, or at the end of a short file', () => {
    expect(pipeline({ ...base, media: media(START_AHEAD) }).steps[2]).toMatchObject({ state: 'done', detail: '4.0 s ahead' })
    expect(pipeline({ ...base, media: media(1.9, { left: 2 }) }).steps[2]).toMatchObject({ state: 'done', detail: 'to the end' })
  })

  it('also finishes when the browser says it can play through, as long as something is buffered', () => {
    expect(pipeline({ ...base, media: media(1, { enough: true }) }).steps[2]).toMatchObject({ state: 'done', detail: '1.0 s ahead' })
    expect(pipeline({ ...base, media: media(0, { enough: true }) }).steps[2].state).toBe('active')
  })

  // a film that Chrome played while reporting no buffered ranges at all sat on "buffering video" for ever
  it('takes the browser at its word when it reports no buffered ranges at all', () => {
    const blind = pipeline({ ...base, media: media(0, { enough: true, blind: true }) })
    expect(blind.steps[2]).toMatchObject({ state: 'done', detail: 'ready' })
    expect(pipeline({ ...base, media: media(0, { ready: true, blind: true }) }).steps[2].state).toBe('active') // can show a frame, not play on
    expect(pipeline({ ...base, media: media(0, { ready: false, enough: true, blind: true }) }).steps[2].state).toBe('active')
    const seek = pipeline({ ...base, seek: { at: 600 }, media: media(0, { enough: true, blind: true }) })
    expect(seek.done).toBe(true) // a seek waits on the same step
  })

  it('says when the download stalls', () => {
    const r = pipeline({ ...base, idle: STALL_AFTER })
    expect(r.steps[2]).toMatchObject({ warn: true, detail: WARN.stall })
  })

  it('checks audio after the video is buffered, and is done when it is decodable', () => {
    const r = pipeline({ ...base, media: media(5) })
    expect(r.headline).toBe(LABEL.audio)
    expect(r.position).toEqual({ n: 4, of: 4 })
    const ok = pipeline({ ...base, media: media(5), audio: 'ok' })
    expect(ok.done).toBe(true)
    expect(ok.headline).toBe(LABEL.ready)
    expect(ok.steps[3].detail).toBe('decodable')
    expect(ok.position).toBeNull()
    expect(ok.fraction).toBeNull()
    expect(ok.announce).toBe(LABEL.ready)
    expect(ok.notice).toBeNull()
    expect(ok.detail).toBe('')
  })

  it('plays as is when the check is inconclusive and nothing hints at a bad codec', () => {
    const r = pipeline({ ...base, media: media(5), audio: 'unknown' })
    expect(r.done).toBe(true)
    expect(r.steps[3].detail).toBe('could not tell; playing as is')
  })

  it('a step can finish before an earlier one; the first unfinished step is the active one', () => {
    const r = pipeline({ ...base, audio: 'ok' })
    expect(states(r)).toEqual({ peers: 'done', meta: 'done', buffer: 'active', audio: 'done' })
  })
})

describe('pipeline: preparing audio', () => {
  const fixing = fix => pipeline({ ...base, media: media(5), audio: 'silent', fix: { codec: 'AC3', ...fix } })

  it('appears only when the audio has to be converted', () => {
    expect(ids(pipeline({ ...base, audio: 'ok' }))).not.toContain('fix')
    const r = fixing({ phase: 'index' })
    expect(ids(r)).toEqual(['peers', 'meta', 'buffer', 'audio', 'fix'])
    expect(r.steps[3].detail).toBe('AC3 needs converting')
    expect(r.headline).toBe(LABEL.fix)
    expect(r.detail).toBe('reading the file index')
    expect(r.fraction).toBeNull()
    expect(r.actions).toEqual(['skip-audio', 'close'])
  })

  it('names the audio generically when the codec is unknown', () => {
    expect(pipeline({ ...base, media: media(5), audio: 'silent', fix: { phase: 'index' } }).steps[3].detail).toBe('needs converting')
  })

  it('reports copying with a real percentage', () => {
    const r = fixing({ phase: 'copy', done: 250, total: 1000 })
    expect(r.detail).toBe('copying the file to temporary storage · 25%')
    expect(r.fraction).toBe(0.25)
  })

  it('reports loading the converter as indeterminate', () => {
    const r = fixing({ phase: 'loader' })
    expect(r.detail).toMatch(/loading the converter/)
    expect(r.fraction).toBeNull()
  })

  it(`holds until ${AUDIO_AHEAD} s of converted audio are ahead`, () => {
    const r = fixing({ phase: 'convert', ready: 7.6, need: AUDIO_AHEAD })
    expect(r.detail).toBe(`7 s of ${AUDIO_AHEAD} s converted`)
    expect(r.fraction).toBeCloseTo(7.6 / AUDIO_AHEAD)
    expect(r.done).toBe(false)
    expect(fixing({ phase: 'convert' }).detail).toBe(`0 s of ${AUDIO_AHEAD} s converted`) // need defaults to the rule
    const ready = fixing({ phase: 'convert', ready: Infinity, need: AUDIO_AHEAD })
    expect(ready.done).toBe(true)
    expect(ready.steps[4].detail).toBe('converted ahead')
  })

  it('is done once converted or skipped', () => {
    expect(fixing({ phase: 'done' })).toMatchObject({ done: true, notice: null })
    expect(fixing({ phase: 'off' }).steps[4].detail).toBe('skipped: playing without sound')
  })

  it('a failed conversion does not block: it says so and lets playback go on silently', () => {
    const r = fixing({ phase: 'failed' })
    expect(r.done).toBe(true)
    expect(r.steps[4]).toMatchObject({ state: 'failed', detail: WARN.fixFailed })
    expect(r.notice).toBe(WARN.fixFailed)
    expect(r.announce).toBe(WARN.fixFailed)
  })
})

describe('pipeline: seeking and stalls', () => {
  it('uses a short pipeline in compact form', () => {
    const r = pipeline({ ...base, seek: { at: 754 }, media: media(0.5) })
    expect(r.compact).toBe(true)
    expect(ids(r)).toEqual(['buffer'])
    expect(r.headline).toBe('buffering at 12:34')
    expect(r.detail).toBe(`0.5 s of ${SEEK_AHEAD} s · 1.9 MB/s`)
    expect(r.actions).toEqual([])
  })

  it('a stall without a seek is plain buffering', () => {
    expect(pipeline({ seek: { at: null }, media: media(0) }).headline).toBe('buffering')
  })

  it('converts audio at the new position when audio is being converted', () => {
    const r = pipeline({ ...base, seek: { at: 60 }, media: media(SEEK_AHEAD), fix: { phase: 'convert', ready: 4, need: AUDIO_AHEAD } })
    expect(ids(r)).toEqual(['buffer', 'fix'])
    expect(r.headline).toBe(LABEL.fixSeek)
    expect(r.actions).toEqual(['skip-audio'])
    expect(pipeline({ ...base, seek: { at: 60 }, media: media(SEEK_AHEAD), fix: { phase: 'convert', ready: 20, need: AUDIO_AHEAD } }).done).toBe(true)
  })
})

describe('pipeline: images, text and errors', () => {
  it('loads an image with a fraction of its size', () => {
    const r = pipeline({ kind: 'image', peers: 1, metadata: true, size: 1000, received: 500 })
    expect(ids(r)).toEqual(['peers', 'meta', 'load'])
    expect(r.fraction).toBe(0.5)
    expect(pipeline({ kind: 'image', peers: 1, metadata: true, size: 0 }).fraction).toBeNull()
    expect(pipeline({ kind: 'image', peers: 1, metadata: true, media: { ready: true } }).done).toBe(true)
    // an empty text file is shown without a single peer or byte: the loader must not sit on "finding peers"
    expect(pipeline({ kind: 'text', peers: 0, received: 0, metadata: true, size: 0, media: { ready: true } }).done).toBe(true)
    expect(pipeline({ kind: 'video', peers: 0, received: 0, metadata: true, media: { ready: true, loaded: true, ahead: 9, left: 99 } }).done).toBe(false)
  })

  it('loads text without a fraction (only its first megabyte is read)', () => {
    expect(pipeline({ kind: 'text', peers: 1, metadata: true, size: 1000, received: 500 }).fraction).toBeNull()
  })

  it('an error replaces the headline and leaves only close', () => {
    const r = pipeline({ ...base, error: 'This browser cannot play .avi files.' })
    expect(r).toMatchObject({ done: false, headline: 'cannot play', detail: 'This browser cannot play .avi files.', fraction: null, actions: ['close'] })
    expect(r.announce).toBe('cannot play. This browser cannot play .avi files.')
  })
})

describe('torrentLine', () => {
  it('uses the loader words', () => {
    expect(torrentLine()).toEqual({ tone: 'off', text: LABEL.offline, notice: null })
    expect(torrentLine({ connecting: true })).toEqual({ tone: 'wait', text: LABEL.starting, notice: null })
    expect(torrentLine({ torrent: true })).toMatchObject({ tone: 'wait', text: LABEL.peers })
    expect(torrentLine({ torrent: true, peers: 2 })).toMatchObject({ tone: 'wait', text: LABEL.meta })
    expect(torrentLine({ torrent: true, peers: 2, metadata: true })).toMatchObject({ tone: 'live', text: LABEL.connected })
    expect(torrentLine({ torrent: true, received: 5, metadata: true })).toMatchObject({ tone: 'live', text: LABEL.connected })
    expect(torrentLine({ torrent: true, metadata: true })).toMatchObject({ tone: 'wait', text: LABEL.peers })
  })

  it('gives the same no-peers notice as the loader, with the bridge hint in WebRTC mode', () => {
    expect(torrentLine({ torrent: true, waited: NO_PEERS_AFTER - 1 }).notice).toBeNull()
    expect(torrentLine({ torrent: true, waited: NO_PEERS_AFTER }).notice).toEqual({ text: WARN.peersWebrtc, hint: 'bridge' })
    expect(torrentLine({ torrent: true, waited: NO_PEERS_BRIDGE_AFTER, mode: 'bridge' }).notice).toEqual({ text: WARN.peersBridge, hint: null })
    expect(torrentLine({ torrent: true, peers: 1, waited: 99 }).notice).toBeNull()
  })
})

describe('pipeline: a file on disk (bridge cache)', () => {
  it('does not look for peers for a cached or kept file, and says why', () => {
    const r = pipeline({ kind: 'video', mode: 'bridge', local: 'cache', waited: 99 })
    expect(r.steps[0]).toMatchObject({ id: 'peers', label: LABEL.cache, state: 'done', detail: 'no peers needed', warn: false })
    expect(r.headline).toBe(LABEL.meta)
    expect(pipeline({ kind: 'video', local: 'kept' }).steps[0].label).toBe(LABEL.kept)
  })

  it('buffers from the cache without a stall warning (reads from disk are not counted as received)', () => {
    const r = pipeline({ ...base, mode: 'bridge', peers: 0, received: 0, local: 'cache', idle: 99, media: null })
    expect(r.steps.find(s => s.id === 'buffer')).toMatchObject({ state: 'active', warn: false, detail: 'reading from the cache' })
    const loaded = pipeline({ ...base, local: 'cache', idle: 99, media: media(1) })
    expect(loaded.detail).toBe('1.0 s of 4 s · from the cache')
  })

  it('names the source after a seek: the cache, or peers', () => {
    expect(pipeline({ ...base, mode: 'bridge', seek: { at: 60 }, source: 'disk', idle: 99, media: media(0.5) }).detail).toBe('0.5 s of 2 s · from the cache')
    expect(pipeline({ ...base, mode: 'bridge', seek: { at: 60 }, source: 'peers', media: { loaded: false } }).detail).toBe('4.8 MB received · 1.9 MB/s · 3 peers')
    expect(pipeline({ ...base, mode: 'bridge', seek: { at: 60 }, peers: 0, source: 'waiting', media: { loaded: false } }).detail).toBe('4.8 MB received · waiting for peers')
    expect(pipeline({ ...base, seek: { at: 60 }, source: 'peers', idle: 99, media: media(0.5) }).steps[0].warn).toBe(true)
  })
})

describe('pipeline: one piece holds the read (bridge)', () => {
  const stuck = { ...base, mode: 'bridge', source: 'waiting' }
  it('waits 12 s, as long as the bridge before its log says so (stuck.rs HOLD_SECS)', () => expect(PIECE_WAIT).toBe(12))
  it('says so once a read has waited 12 s on a piece while data still arrives', () => {
    expect(pipeline({ ...stuck, pieceWait: 12, media: { loaded: false } }).detail).toBe('4.8 MB received · waiting for one piece · 1.9 MB/s · 3 peers')
    expect(pipeline({ ...stuck, pieceWait: 13, media: media(1) }).detail).toBe(`1.0 s of ${START_AHEAD} s · waiting for one piece · 1.9 MB/s · 3 peers`)
    expect(pipeline({ ...stuck, seek: { at: 60 }, pieceWait: 30, media: media(0.5) }).detail).toBe(`0.5 s of ${SEEK_AHEAD} s · waiting for one piece · 1.9 MB/s · 3 peers`)
  })
  it('keeps the plain line under 12 s (an ordinary cold seek), with nothing arriving, or from the cache', () => {
    expect(pipeline({ ...stuck, pieceWait: 11, media: { loaded: false } }).detail).toBe('4.8 MB received · 1.9 MB/s · 3 peers')
    expect(pipeline({ ...stuck, pieceWait: 11, media: media(1) }).detail).toBe(`1.0 s of ${START_AHEAD} s · 1.9 MB/s`)
    expect(pipeline({ ...stuck, pieceWait: 30, speed: 0, peers: 0, media: { loaded: false } }).detail).toBe('4.8 MB received · waiting for peers')
    expect(pipeline({ ...stuck, pieceWait: 30, speed: 0, media: media(1) }).detail).toBe(`1.0 s of ${START_AHEAD} s · 0 B/s`)
    expect(pipeline({ ...stuck, pieceWait: 30, local: 'cache', media: media(1) }).detail).toBe(`1.0 s of ${START_AHEAD} s · from the cache`)
    expect(pipeline({ ...base, media: media(1) }).detail).toBe(`1.0 s of ${START_AHEAD} s · 1.9 MB/s`)
  })
})

describe('torrentLine: bridge states', () => {
  it('says idle, without a no-peers warning, for a paused or unloaded torrent', () => {
    expect(torrentLine({ torrent: true, metadata: true, state: 'paused', waited: 99, mode: 'bridge' })).toEqual({ tone: 'off', text: LABEL.idle, notice: null })
    expect(torrentLine({ torrent: true, metadata: true, state: 'unloaded' }).text).toBe(LABEL.idle)
    expect(torrentLine({ torrent: true, metadata: true, state: 'checking' })).toEqual({ tone: 'wait', text: LABEL.checking, notice: null })
    expect(torrentLine({ torrent: true, metadata: true, state: 'live', peers: 1 }).text).toBe(LABEL.connected)
    expect(torrentLine({ torrent: true, metadata: false, state: 'paused' }).text).toBe(LABEL.peers)
  })
})

describe('offline (in-page only)', () => {
  it('the torrent line says there is no network instead of looking for peers', () => {
    expect(torrentLine({ torrent: true, offline: true })).toEqual({ tone: 'off', text: LABEL.noNetwork, notice: { text: WARN.offline, hint: null } })
  })
  it('the bridge is on loopback and may have the file: never held back', () => {
    expect(torrentLine({ torrent: true, offline: true, mode: 'bridge' }).text).toBe(LABEL.peers)
    expect(torrentLine({ torrent: true, offline: true, mode: 'bridge', metadata: true, peers: 1 }).text).toBe(LABEL.connected)
  })
  it('a torrent still receiving data is not called offline', () => {
    expect(torrentLine({ torrent: true, offline: true, peers: 2, metadata: true }).text).toBe(LABEL.connected)
  })
  it('the loader warns at once on the peers step', () => {
    const r = pipeline({ offline: true })
    expect(r.steps[0]).toMatchObject({ id: 'peers', state: 'active', warn: true, detail: WARN.offline })
    expect(r.announce).toBe(LABEL.peers + '. ' + WARN.offline)
    expect(pipeline({ offline: true, mode: 'bridge' }).steps[0]).toMatchObject({ warn: false, detail: 'tcp and dht' })
    expect(pipeline({ offline: true, local: 'kept' }).steps[0]).toMatchObject({ state: 'done' })
    expect(pipeline({ offline: true, peers: 1 }).steps[0]).toMatchObject({ state: 'done' })
  })
})

describe('stages: where playback starts', () => {
  it('a saved or shared start keeps the resume margins (unchanged for everyone)', () => {
    expect(startAt({ start: 5, duration: 600 })).toBe(null)
    expect(startAt({ start: 300, duration: 600 })).toBe(300)
    expect(startAt({ start: 590, duration: 600 })).toBe(null)
    expect(startAt({ saved: 120, duration: 600 })).toBe(120)
    expect(startAt({ start: 0, saved: 120, duration: 600 })).toBe(null) // "from the start" wins over saved progress
    expect(startAt({ duration: 600 })).toBe(null)
  })
  it('an exact time (a plugin asked for it) is applied as given, zero included, within the duration', () => {
    expect(startAt({ exact: 5, saved: 300, duration: 600 })).toBe(5)
    expect(startAt({ exact: 0, saved: 300, duration: 600 })).toBe(0)
    expect(startAt({ exact: 599.5, duration: 600 })).toBe(599.5)
    expect(startAt({ exact: 900, duration: 600 })).toBe(null)
    expect(startAt({ exact: -1, duration: 600 })).toBe(null)
    expect(startAt({ exact: 5, duration: NaN })).toBe(5)
  })
})

describe('stages: playback speeds offered', () => {
  it('the presets, plus the current speed when a plugin set another', () => {
    expect(rateChoices(1)).toEqual(RATES)
    expect(rateChoices(1.5)).toEqual(RATES)
    expect(rateChoices(1.1)).toEqual([0.75, 1, 1.1, 1.25, 1.5, 1.75, 2])
    expect(rateChoices(3)).toEqual([...RATES, 3])
    expect(rateChoices(NaN)).toEqual(RATES)
    expect(rateChoices(1.1, BOOK_RATES)).toEqual(BOOK_RATES)
    expect(rateChoices(1.15, BOOK_RATES)).toEqual([0.75, 0.9, 1, 1.1, 1.15, ...BOOK_RATES.slice(4)])
    for (const r of RATES) expect(BOOK_RATES).toContain(r)
  })
})

describe('torrentLine when paused under bridge', () => {
  it('says so instead of warning about peers', () => {
    expect(torrentLine({ torrent: true, metadata: true, held: true, waited: 999, mode: 'bridge' })).toEqual({ tone: 'off', text: LABEL.held, notice: null })
    expect(LABEL.held).toBe('paused in the bridge')
    expect(torrentLine({ torrent: false, held: true }).text).toBe(LABEL.offline)
  })
})

describe('dockState: what the audio dock waits for', () => {
  const opening = { opening: true, mode: 'webrtc' }
  const playing = { loaded: true, paused: false, ready: true, peers: 4, metadata: true, speed: 2e5 }

  it('nothing to show before anything is asked for, or while paused', () => {
    expect(dockState()).toMatchObject({ phase: 'pause', busy: false, label: '', announce: '' })
    expect(dockState({ ...playing, paused: true, ready: false })).toMatchObject({ phase: 'pause', busy: false })
  })

  it('says it is connecting from the moment play is pressed, then finding peers, then getting the file list', () => {
    expect(dockState(opening)).toMatchObject({ phase: 'connect', busy: true, label: DOCK.connect, detail: '' })
    expect(dockState({ ...opening, waited: 3 })).toMatchObject({ label: DOCK.peers, warn: false })
    expect(dockState({ ...opening, waited: 3, peers: 2 })).toMatchObject({ label: DOCK.meta, detail: '2 peers' })
  })

  it('one that was paused on its way waits for nobody: it says so, and why when it does not come', () => {
    for (const f of [{}, { waited: 3, peers: 2 }, { metadata: true, peers: 2 }, { local: 'kept' }]) expect(dockState({ ...opening, ...f, held: true })).toMatchObject({ phase: 'pause', busy: false, warn: false, label: DOCK.held, detail: '' })
    expect(dockState({ ...opening, held: true, waited: NO_PEERS_AFTER })).toMatchObject({ warn: true, detail: WARN.peersWebrtc })
    expect(dockState({ ...playing, held: true }).phase).toBe('play')
  })

  it('warns, once, when no peer turns up or none sends the file list', () => {
    const none = dockState({ ...opening, waited: NO_PEERS_AFTER })
    expect(none).toMatchObject({ busy: true, warn: true, detail: WARN.peersWebrtc })
    expect(none.announce).toBe(DOCK.peers + '. ' + WARN.peersWebrtc)
    expect(dockState({ ...opening, mode: 'bridge', waited: NO_PEERS_BRIDGE_AFTER }).detail).toBe(WARN.peersBridge)
    expect(dockState({ ...opening, peers: 1, waited: SLOW_META_AFTER })).toMatchObject({ label: DOCK.meta, warn: true, detail: WARN.meta })
  })

  it('in-page and offline says so at once; through the bridge it does not', () => {
    expect(dockState({ ...opening, offline: true })).toMatchObject({ warn: true, detail: WARN.offline })
    expect(dockState({ ...opening, offline: true, mode: 'bridge' }).warn).toBe(false)
  })

  it('a file already on the bridge\'s disk needs no peers', () => {
    expect(dockState({ ...opening, local: 'kept', waited: 60 })).toMatchObject({ phase: 'connect', warn: false, detail: LABEL.kept })
    expect(dockState({ ...opening, local: 'cache' }).detail).toBe(LABEL.cache)
  })

  it('buffers once the file list is there and until the element can play', () => {
    expect(dockState({ ...opening, metadata: true, peers: 3, speed: 1.5e6 })).toMatchObject({ phase: 'buffer', busy: true, label: DOCK.buffer })
    const r = dockState({ ...playing, ready: false, ahead: 4.7 })
    expect(r).toMatchObject({ phase: 'buffer', busy: true, label: DOCK.buffer })
    expect(r.detail).toMatch(/^4 s ready · .+ · 4 peers$/)
    expect(r.announce).toBe(DOCK.buffer) // no running numbers in the live region
  })

  it('plays once the element can, and buffers again when it waits or seeks', () => {
    expect(dockState(playing)).toMatchObject({ phase: 'play', busy: false })
    expect(dockState({ ...playing, waiting: true }).label).toBe(DOCK.buffer)
    expect(dockState({ ...playing, seeking: true }).label).toBe(DOCK.seek)
  })

  it('says where the bytes come from', () => {
    expect(dockState({ ...playing, ready: false, peers: 0 }).detail).toBe('no peers yet')
    expect(dockState({ ...playing, ready: false, peers: 0, source: 'waiting' }).detail).toBe('waiting for peers')
    expect(dockState({ ...playing, ready: false, source: 'disk' }).detail).toBe(LABEL.cache)
    expect(dockState({ ...playing, ready: false, local: 'kept' }).detail).toBe(LABEL.kept)
  })

  it('warns of a stall from peers, never of reads from disk', () => {
    expect(dockState({ ...playing, waiting: true, idle: STALL_AFTER })).toMatchObject({ busy: true, warn: true, detail: WARN.stall })
    expect(dockState({ ...playing, seeking: true, idle: STALL_AFTER }).label).toBe(DOCK.seek)
    expect(dockState({ ...playing, waiting: true, idle: STALL_AFTER, source: 'disk' }).warn).toBe(false)
  })

  it('says what a file the browser cannot decode waits for: reading, copying, the converter, converted seconds', () => {
    expect(dockState({ ...playing, paused: true, convert: { phase: 'index', want: true } })).toMatchObject({ phase: 'buffer', busy: true, label: LABEL.fix, detail: 'reading the file index' })
    expect(dockState({ loaded: false, convert: { phase: 'copy', done: 50, total: 200, want: true } })).toMatchObject({ busy: true, label: LABEL.fix, detail: expect.stringContaining('25%') })
    expect(dockState({ loaded: false, convert: { phase: 'loader', want: false } })).toMatchObject({ busy: true, label: LABEL.fix, detail: expect.stringContaining('converter') })
    const held = dockState({ ...playing, paused: true, convert: { phase: 'convert', ready: 5, need: AUDIO_AHEAD, want: true } })
    expect(held).toMatchObject({ phase: 'buffer', busy: true, label: LABEL.fixSeek, detail: `5 s of ${AUDIO_AHEAD} s converted`, announce: LABEL.fixSeek })
  })

  it('a paused converted file is just paused, and a converted one plays like any other', () => {
    expect(dockState({ ...playing, paused: true, convert: { phase: 'convert', ready: 5, need: AUDIO_AHEAD, want: false } })).toMatchObject({ phase: 'pause', busy: false })
    expect(dockState({ ...playing, convert: { phase: 'done', want: true } })).toMatchObject({ phase: 'play', busy: false })
    expect(dockState({ ...playing, paused: true, convert: { phase: 'off', want: false } })).toMatchObject({ phase: 'pause' })
    expect(dockState({ ...playing, convert: { phase: 'convert', ready: AUDIO_AHEAD, need: AUDIO_AHEAD, want: true } })).toMatchObject({ phase: 'play' })
  })

  it('says so when it could not convert: the dock has no silent fallback', () => {
    expect(dockState({ ...playing, paused: true, convert: { phase: 'failed', want: false } })).toMatchObject({ phase: 'error', warn: true, label: 'cannot play', detail: DOCK.convertFailed })
  })

  it('a file being opened is about connecting, not the converter of the one before', () => {
    expect(dockState({ ...opening, convert: { phase: 'convert', ready: 0, want: true } })).toMatchObject({ phase: 'connect', label: DOCK.connect })
  })

  it('an error wins over everything', () => {
    expect(dockState({ ...opening, error: 'gone' })).toMatchObject({ phase: 'error', busy: false, warn: true, label: 'cannot play', detail: 'gone' })
  })
})

describe('mediaFailed', () => {
  it('takes an error event for the file\'s only when the element has an error', () => {
    expect(mediaFailed({ error: { code: 4, message: '' } })).toBe(true)
    expect(mediaFailed({ error: null })).toBe(false) // a WebView's own poster that did not load
    expect(mediaFailed(null)).toBe(false)
  })
})

describe('playError', () => {
  const format = 'This browser cannot play .mkv files. Download to play elsewhere.'
  it('blames the format without the bridge, or when the bridge served bytes', () => {
    expect(playError({ ext: 'mkv' })).toBe(format)
    expect(playError({ ext: 'mkv', mode: 'bridge', probe: { ok: true, status: 206 } })).toBe(format)
    expect(playError({ ext: 'mkv', mode: 'bridge' })).toBe(format) // nothing else known
    expect(playError({})).toBe('This browser cannot play .? files. Download to play elsewhere.')
  })
  it('says a stream that played stopped, whatever else', () => {
    expect(playError({ played: true, mode: 'bridge', err: 'x' })).toBe('Playback stopped: the file can no longer be read.')
  })
  it('gives the bridge’s own reason before the format', () => {
    const full = 'error writing to file 0: There is not enough space on the disk. (os error 112)'
    expect(playError({ ext: 'mkv', mode: 'bridge', err: full })).toMatch(/^The bridge could not write to its disk \(disk full\?\)/)
    expect(playError({ ext: 'mkv', mode: 'bridge', probe: { ok: false, status: 503, error: true, text: 'torrent error: ' + full } })).toMatch(/disk full/)
    // the events' err wins over the answer
    expect(playError({ mode: 'bridge', err: 'No space left on device (os error 28)', probe: { ok: true } })).toMatch(/disk full/)
  })
  it('words the stream’s other answers', () => {
    expect(playError({ mode: 'bridge', probe: { ok: false, status: 0 } })).toMatch(/did not answer/)
    expect(playError({ mode: 'bridge', probe: { ok: false, status: 404 } })).toMatch(/no longer has this file/)
    expect(playError({ mode: 'bridge', probe: { ok: false, status: 409 } })).toMatch(/paused/)
    expect(playError({ mode: 'bridge', probe: { ok: false, status: 500 } })).toBe('The bridge could not serve this file (500).')
    // a 503 that is no torrent error (a peek waiting) is not one either
    expect(playError({ mode: 'bridge', probe: { ok: false, status: 503, error: false, text: 'a stream is playing' } })).toMatch(/\(503\)/)
    // too many reads open on the bridge (0.8.0, x-mote-status: busy)
    expect(playError({ mode: 'bridge', probe: { ok: false, status: 503, busy: true, text: 'too many streams open (at most 24)' } })).toMatch(/too many files open/)
    expect(playError({ mode: 'bridge', probe: { ok: false, status: 500, busy: true } })).toMatch(/\(500\)/)
    // also once it played: the read was refused, the file is fine
    expect(playError({ played: true, mode: 'bridge', probe: { ok: false, status: 503, busy: true } })).toMatch(/too many files open/)
    expect(playError({ played: true, mode: 'bridge', probe: { ok: false, status: 503, error: true } })).toMatch(/no longer be read/)
  })
})

describe('bridgeReason', () => {
  it('words known errors plainly and keeps others short', () => {
    expect(bridgeReason('torrent error: Access is denied. (os error 5)')).toMatch(/permission denied/)
    expect(bridgeReason('ENOSPC')).toMatch(/disk full/)
    // a full disk stays full: the bridge waits for the user (0.8.0), so the words say what to do
    expect(bridgeReason('ENOSPC: No space left on device')).toBe('The bridge could not write to its disk (disk full?). Free some space, then play it again (or resume it).')
    expect(bridgeReason('EDQUOT: Disk quota exceeded')).toMatch(/disk full/)
    expect(bridgeReason('ENOSPC')).not.toMatch(/by itself/)
    expect(bridgeReason('Access is denied. (os error 5)')).toBe('The bridge may not write to its cache folder (permission denied). Fix that, then play it again.')
    // an OS error number alone says nothing: Linux's 5 is an input/output error, its 112 a host down
    expect(bridgeReason('Input/output error (os error 5)')).toBe('The bridge stopped this torrent with an error (Input/output error (os error 5)). Play it again to try once more.')
    expect(bridgeReason('Host is down (os error 112)')).not.toMatch(/disk full/)
    expect(bridgeReason('torrent error: something odd')).toBe('The bridge stopped this torrent with an error (something odd). Play it again to try once more.')
    expect(bridgeReason('')).toBe('The bridge stopped this torrent with an error. Play it again to try once more.')
    // within its backoff (Retry-After): when playing again can help; no promise that it restarts by itself
    expect(bridgeReason('ENOSPC', 30)).toBe('The bridge could not write to its disk (disk full?). Free some space, then play it again in about 30 s.')
    expect(bridgeReason('Access is denied. (os error 5)', 12)).toBe('The bridge may not write to its cache folder (permission denied). Fix that, then play it again in about 12 s.')
    expect(bridgeReason('torrent error: something odd', 1)).toBe('The bridge stopped this torrent with an error (something odd). It was tried moments ago: play it again in about 1 s.')
    expect(bridgeReason('ENOSPC', 30)).not.toMatch(/will try|by itself/)
    expect(bridgeReason('something odd', 0)).toMatch(/Play it again/)
    expect(bridgeReason('something odd', 'x')).toMatch(/Play it again/)
    expect(bridgeReason('something odd', -3)).toMatch(/Play it again/)
    // the probe's Retry-After reaches the words; the events' err has none
    expect(playError({ mode: 'bridge', probe: { ok: false, status: 503, error: true, retry: 25, text: 'torrent error: ENOSPC' } })).toMatch(/play it again in about 25 s/)
    expect(playError({ mode: 'bridge', err: 'ENOSPC', probe: { ok: false, status: 503, error: true, retry: 25, text: 'torrent error: ENOSPC' } })).toMatch(/play it again in about 25 s/)
    expect(playError({ mode: 'bridge', err: 'ENOSPC' })).toMatch(/then play it again \(or resume it\)/)
    const long = bridgeReason('x'.repeat(400))
    expect(long.length).toBeLessThan(260)
    expect(long).toMatch(/…/)
  })
})

describe('mediaFacts', () => {
  const el = (o, ranges = []) => ({ readyState: 4, currentTime: 0, duration: 100, ...o, buffered: { length: ranges.length, start: i => ranges[i][0], end: i => ranges[i][1] } })
  it('is nothing before the element has metadata', () => {
    expect(mediaFacts(null)).toBeNull()
    expect(mediaFacts(el({ readyState: 0 }))).toBeNull()
  })
  it('counts the seconds past the playhead in the range that holds it', () => {
    expect(mediaFacts(el({ currentTime: 10, readyState: 3 }, [[0, 4], [9.95, 25], [40, 60]]))).toEqual({ loaded: true, ready: true, enough: false, ahead: 15, left: 90, blind: false })
    expect(mediaFacts(el({ currentTime: 30 }, [[0, 4]]))).toMatchObject({ ahead: 0, blind: false, enough: true })
    expect(mediaFacts(el({ readyState: 2 }, [[0, 4]]))).toMatchObject({ ready: false, enough: false })
  })
  // two films sat on "buffering video" for ever, one of them whole on disk
  it('counts from the first range when the film starts a little after 0 and the element can play', () => {
    const late = [[0.125, 2.625]]
    expect(mediaFacts(el({}, late))).toMatchObject({ ready: true, enough: true, ahead: 2.5, blind: false })
    const base = { kind: 'video', mode: 'bridge', peers: 30, waited: 9, metadata: true, received: 1e7, size: 2e9, speed: 1e6, idle: 0, audio: 'ok' }
    expect(pipeline({ ...base, media: mediaFacts(el({}, late)) }).done).toBe(true)
    expect(pipeline({ ...base, seek: { at: 0 }, media: mediaFacts(el({}, late)) }).done).toBe(true) // back to the start
    // not while the element cannot play there, or is still on its way there
    expect(mediaFacts(el({ readyState: 2 }, late)).ahead).toBe(0)
    expect(mediaFacts(el({ seeking: true }, [[500, 600]])).ahead).toBe(0)
    // a seek or a resume just before the next picture: the same, with the start still buffered
    const mid = [[0, 3.1], [30.125, 32.5]]
    expect(mediaFacts(el({ currentTime: 30 }, mid)).ahead).toBeCloseTo(2.375)
    expect(pipeline({ ...base, seek: { at: 30 }, media: mediaFacts(el({ currentTime: 30 }, mid)) }).done).toBe(true)
    // a real hole is still one: the element cannot play there
    expect(mediaFacts(el({ currentTime: 30, readyState: 1 }, mid)).ahead).toBe(0)
    expect(mediaFacts(el({ currentTime: 30, seeking: true }, mid)).ahead).toBe(0)
  })
  it('says so when no ranges are reported at all, and has no end for a stream of unknown length', () => {
    expect(mediaFacts(el({ currentTime: 5 }))).toEqual({ loaded: true, ready: true, enough: true, ahead: 0, left: 95, blind: true })
    expect(mediaFacts(el({ duration: Infinity })).left).toBe(Infinity)
  })
})

describe('your other Motes giving pieces (bridge 0.9 `fromMotes`)', async () => {
  const { peersOf, peersText, fromText, moteWatch, motePollDue, MOTE_GIVING_FOR, MOTE_READ_OLD, MOTE_POLL, MOTE_JOIN_FOR } = await import('../js/stages.js')
  it('peersOf: the bridge\'s link to a Mote is not a stranger, once that Mote gave pieces; it gives now only when watched to', () => {
    for (const [count, fromMotes, giving, want, why] of [
      [3, undefined, true, { peers: 3, mote: false }, 'an older bridge: as it was'],
      [3, null, false, { peers: 3, mote: false }, 'null'],
      [3, { attached: false, pieces: 0, bytes: 0 }, true, { peers: 3, mote: false }, 'none attached'],
      [3, { attached: true, pieces: 0, bytes: 0 }, true, { peers: 3, mote: false }, 'attached, nothing given yet: the link may not be up'],
      [3, { attached: true, pieces: 4, bytes: 65536 }, true, { peers: 2, mote: true }, 'giving now: one of the peers is the link'],
      [3, { attached: true, pieces: 4, bytes: 65536, apart: true }, true, { peers: 3, mote: true }, 'bridge 0.10 counts no link'],
      [3, { attached: true, pieces: 4, bytes: 65536 }, false, { peers: 2, mote: false }, 'gave, gives nothing now: still the link, not a source'],
      [3, { attached: true, pieces: 4 }, undefined, { peers: 2, mote: false }, 'giving not said'],
      [3, { attached: true, pieces: 4 }, 'yes', { peers: 2, mote: false }, 'giving must be true'],
      [1, { attached: true, pieces: 4 }, true, { peers: 0, mote: true }, 'only the link'],
      [0, { attached: true, pieces: 4 }, true, { peers: 0, mote: true }, 'never below none'],
      [3, { attached: false, pieces: 9 }, true, { peers: 3, mote: false }, 'gave before, let go now'],
      [3, { attached: 'yes', pieces: 4 }, true, { peers: 3, mote: false }, 'attached must be true'],
      [3, { attached: true, pieces: '4' }, true, { peers: 3, mote: false }, 'pieces must be a number'],
      [3, { attached: true, pieces: -1 }, true, { peers: 3, mote: false }, 'a negative count'],
      [3, [true], true, { peers: 3, mote: false }, 'not an object'],
      [-2, undefined, false, { peers: 0, mote: false }, 'a bad count'],
      [2.5, undefined, false, { peers: 0, mote: false }, 'not a whole count'],
      [NaN, { attached: true, pieces: 1 }, true, { peers: 0, mote: true }, 'NaN']
    ]) expect(peersOf(count, fromMotes, giving), why).toEqual(want)
  })
  it('moteWatch: a Mote gives now while its count grew in the last MOTE_GIVING_FOR seconds', () => {
    const giving = moteWatch()
    const at = (pieces, attached = true) => ({ attached, pieces, bytes: pieces * 65536 })
    const s = 1000
    expect(MOTE_GIVING_FOR).toBe(10)
    expect(giving('a', at(0), 0), 'first read: nothing to compare with').toBe(false)
    expect(giving('a', at(0), 2 * s), 'no growth').toBe(false)
    expect(giving('a', at(4), 4 * s), 'grew').toBe(true)
    expect(giving('a', at(4), 4 * s + 9999), 'the same read, within the window').toBe(true)
    expect(giving('a', at(4), 14 * s), 'the window ends').toBe(false)
    expect(giving('a', at(5), 15 * s), 'grew again').toBe(true)
    expect(giving('b', at(5), 15 * s), 'per torrent: another torrent starts on its own').toBe(false)
    expect(giving('a', at(2), 16 * s), 'fewer: a new run, compared from here').toBe(false)
    expect(giving('a', at(3), 17 * s)).toBe(true)
    expect(giving('a', at(3, false), 18 * s), 'let go').toBe(false)
    expect(giving('a', at(3), 19 * s), 'attached again: compared from here').toBe(false)
    expect(giving('a', null, 20 * s)).toBe(false)
    expect(giving('a', at(9), 21 * s), 'forgotten by the null: first read again').toBe(false)
    expect(giving('c', { attached: true, pieces: 1.5 }, 0)).toBe(false)
    // the first read already counts pieces (the page opened mid-play): only a growth after it says giving
    const g2 = moteWatch()
    expect(g2('a', at(48), 0)).toBe(false)
    expect(g2('a', at(52), 4 * s)).toBe(true)
  })
  it('moteWatch: compares only with a count read lately, and from the same source', () => {
    const at = pieces => ({ attached: true, pieces, bytes: pieces * 65536 })
    const s = 1000
    expect(MOTE_READ_OLD).toBe(15)
    // the page reads `/state` rarely while nothing plays: a title opened again finds a count that grew since, not now
    const giving = moteWatch()
    giving('a', at(4), 0)
    expect(giving('a', at(90), 600 * s), 'last read 10 minutes ago').toBe(false)
    expect(giving('a', at(91), 604 * s), 'grew since the read before').toBe(true)
    expect(giving('a', at(99), 619 * s + 1), 'more than 15 s apart').toBe(false)
    expect(giving('a', at(100), 634 * s + 1), 'exactly 15 s apart').toBe(true)
    // the same answer looked at again and again stays as old as it is: a page that opens the title asks several times
    // before the next read arrives
    const g2 = moteWatch()
    expect(g2('a', at(4), 600 * s, 0)).toBe(false)
    expect(g2('a', at(4), 603 * s, 0)).toBe(false)
    expect(g2('a', at(90), 604 * s, 604 * s), 'grew at some time in 10 minutes').toBe(false)
    expect(g2('a', at(91), 608 * s, 608 * s)).toBe(true)
    // it lasts from when the growth was read
    expect(g2('a', at(91), 617 * s, 608 * s)).toBe(true)
    expect(g2('a', at(91), 618 * s, 608 * s)).toBe(false)
    // `swarm` counts what a Mote gave in the whole run, `/state` since it joined: going from one to the other is no growth
    const g3 = moteWatch()
    const live = pieces => ({ ...at(pieces), live: true })
    g3('a', at(4), 0)
    expect(g3('a', live(50), 1 * s), 'the other source').toBe(false)
    expect(g3('a', live(51), 2 * s)).toBe(true)
    expect(g3('a', at(60), 3 * s), 'back: what it knew still holds').toBe(true)
    expect(g3('a', at(60), 12 * s), 'for 10 s after it grew').toBe(false)
  })
  it('motePollDue: /state again every MOTE_POLL s only while a Mote holds a torrent in view, or one may join it soon after it came into view', () => {
    const s = 1000
    expect(MOTE_POLL).toBe(4)
    expect(MOTE_JOIN_FOR).toBe(20)
    const off = { attached: false, pieces: 0 }
    const on = { attached: true, pieces: 0 }
    // [inView, last read, now, due, why]; every item came into view at 100 s unless it says
    const T = 100 * s
    for (const [inView, last, now, want, why] of [
      [[{ fromMotes: on, live: false, since: T }], T, T + 4 * s, true, 'held by a Mote: every 4 s'],
      [[{ fromMotes: on, live: true, since: T }], T + 600 * s, T + 604 * s, true, 'held: for as long as it is in view'],
      [[{ fromMotes: on, live: false, since: T }], T, T + 4 * s - 1, false, 'too soon'],
      [[{ fromMotes: off, live: true, since: T }], T, T + 4 * s, true, 'fetched, just came into view: a Mote may join'],
      [[{ fromMotes: off, live: true, since: T }], T + 15 * s, T + 20 * s - 1, true, 'the last moment of the 20 s'],
      [[{ fromMotes: off, live: true, since: T }], T + 16 * s, T + 20 * s, false, '20 s in view: no more'],
      [[{ fromMotes: off, live: true, since: T }], T + 600 * s, T + 700 * s, false, 'long in view: never again'],
      [[{ fromMotes: off, live: true }], 0, T, false, 'no time in view: not polled'],
      [[{ fromMotes: off, live: false, since: T }], T, T + 5 * s, false, 'not fetched, not held'],
      [[{ fromMotes: undefined, live: true, since: T }], T, T + 5 * s, false, 'an older bridge: never'],
      [[{ fromMotes: null, live: true, since: T }], T, T + 5 * s, false, 'null'],
      [[{ fromMotes: { attached: 'yes' }, live: false, since: T }], T, T + 5 * s, false, 'attached must be true'],
      [[{ fromMotes: off, live: 'yes', since: T }], T, T + 5 * s, false, 'live must be true'],
      [[{ fromMotes: off, live: false, since: T }, null, { fromMotes: on, since: 0 }], T, T + 5 * s, true, 'any of them'],
      [[], 0, T, false, 'nothing in view'],
      [null, 0, T, false, 'no list'],
      [[{ fromMotes: on, since: T }], undefined, T, true, 'never read: due']
    ]) expect(motePollDue(inView, last, now), why).toBe(want)
    // a title in view, fetched, no Mote: at most 5 reads, all in its first 20 s
    let last = 0; let reads = 0
    for (let now = T; now < T + 300 * s; now += s) if (motePollDue([{ fromMotes: off, live: true, since: T }], last, now)) { reads++; last = now }
    expect(reads).toBe(5)
  })
  it('a Mote that held the first half of a file: once playback is past it, no source, and the warnings come back', () => {
    const giving = moteWatch()
    const s = 1000
    const fm = pieces => ({ attached: true, pieces, bytes: pieces * 65536 })
    const facts = (count, f, now) => { const p = peersOf(count, f, giving('h', f, now)); return { peers: p.peers, mote: p.mote ? 'Desk' : null } }
    // the first half comes from Desk (the link is the only peer the bridge counts)
    facts(1, fm(0), 0)
    let pf = facts(1, fm(40), 4 * s)
    expect(pf).toEqual({ peers: 0, mote: 'Desk' })
    expect(torrentLine({ torrent: true, metadata: true, ...pf, waited: 120, mode: 'bridge' }).text).toBe('connected · from Desk')
    // playback is past the first half: the count stays, nothing arrives, no stranger
    facts(1, fm(48), 8 * s)
    pf = facts(1, fm(48), 30 * s)
    expect(pf).toEqual({ peers: 0, mote: null })
    expect(torrentLine({ torrent: true, metadata: false, ...pf, waited: 120, mode: 'bridge' })).toEqual({ tone: 'wait', text: LABEL.peers, notice: { text: WARN.peersBridge, hint: null } })
    expect(dockState({ loaded: true, paused: false, waiting: true, ...pf, mode: 'bridge', source: 'waiting' }).detail).toBe('waiting for peers')
    expect(dockState({ opening: true, ...pf, waited: 90, mode: 'bridge' }).warn).toBe(true)
    const w = pipeline({ ...base, mode: 'bridge', ...pf, received: 0, media: null, source: 'waiting' })
    expect(w.steps.find(x => x.id === 'buffer').detail).toContain('waiting for peers')
    const p0 = pipeline({ kind: 'video', mode: 'bridge', ...pf, waited: 90 })
    expect(p0.steps[0].warn).toBe(true)
  })
  it('peersText / fromText: named, unnamed, with and without strangers', () => {
    expect(peersText(3)).toBe('3 peers')
    expect(peersText(1, null)).toBe('1 peer')
    expect(peersText(0, 'Desk')).toBe('from Desk')
    expect(peersText(2, 'Desk')).toBe('from Desk and 2 peers')
    expect(peersText(0, '')).toBe('from your other Mote')
    expect(peersText(1, '')).toBe('from your other Mote and 1 peer')
    expect(fromText(3)).toBe('from 3 peers')
    expect(fromText(2, 'Desk')).toBe('from Desk and 2 peers')
  })
  it('the loader: the peers step is done once a Mote gives pieces, and says so', () => {
    const r = pipeline({ kind: 'video', mode: 'bridge', peers: 0, mote: 'Desk', waited: 90 })
    expect(r.steps[0]).toMatchObject({ id: 'peers', state: 'done', detail: 'from Desk' })
    expect(r.steps[0].warn).toBeFalsy()
    const b = pipeline({ ...base, mode: 'bridge', peers: 2, mote: '', media: null, speed: 2e6 })
    expect(b.steps.find(s => s.id === 'buffer').detail).toContain('from your other Mote and 2 peers')
    const w = pipeline({ ...base, mode: 'bridge', peers: 0, mote: 'Desk', received: 0, media: null, source: 'waiting' })
    expect(w.steps.find(s => s.id === 'buffer').detail).not.toContain('waiting for peers')
    expect(pipeline({ ...base, mode: 'bridge', peers: 0, received: 0, media: null, source: 'waiting' }).steps.find(s => s.id === 'buffer').detail).toContain('waiting for peers')
  })
  it('the torrent line and the dock: never "no peers" while a Mote gives pieces', () => {
    expect(torrentLine({ torrent: true, metadata: true, peers: 0, mote: 'Desk', waited: 120, mode: 'bridge' })).toEqual({ tone: 'live', text: 'connected · from Desk', notice: null })
    expect(torrentLine({ torrent: true, metadata: false, peers: 0, mote: '', waited: 120, mode: 'bridge' })).toEqual({ tone: 'wait', text: LABEL.meta, notice: null })
    expect(torrentLine({ torrent: true, metadata: true, peers: 2, waited: 120, mode: 'bridge' }).text).toBe(LABEL.connected)
    expect(dockState({ opening: true, peers: 0, mote: 'Desk', waited: 5, mode: 'bridge' })).toMatchObject({ label: DOCK.meta, detail: 'from Desk', warn: false })
    expect(dockState({ opening: true, peers: 0, mote: null, waited: 90, mode: 'bridge' }).warn).toBe(true)
    expect(dockState({ loaded: true, paused: false, waiting: true, peers: 0, mote: 'Desk', speed: 1e6, mode: 'bridge' }).detail).toContain('from Desk')
    expect(dockState({ loaded: true, paused: false, waiting: true, peers: 0, mode: 'bridge', source: 'waiting' }).detail).toBe('waiting for peers')
  })
  it('slow file details: warned when only a Mote gives pieces, as with peers', () => {
    expect(dockState({ opening: true, peers: 0, mote: 'Desk', waited: SLOW_META_AFTER, mode: 'bridge' })).toMatchObject({ label: DOCK.meta, detail: WARN.meta, warn: true })
    expect(dockState({ opening: true, peers: 0, mote: 'Desk', waited: SLOW_META_AFTER - 1, mode: 'bridge' }).warn).toBe(false)
    const m = pipeline({ kind: 'video', mode: 'bridge', peers: 0, mote: '', waited: SLOW_META_AFTER }).steps.find(x => x.id === 'meta')
    expect(m).toMatchObject({ warn: true, detail: WARN.meta })
    expect(pipeline({ kind: 'video', mode: 'bridge', peers: 0, mote: null, waited: SLOW_META_AFTER }).steps.find(x => x.id === 'meta').warn).toBe(false)
  })
})

describe('while the bridge lets no torrent out', () => {
  const closed = { word: 'stopped', text: 'Stopped: your VPN is off.' }
  const all = { mode: 'bridge', closed, waited: 500, idle: 500 }
  it('the loader says that, and never that peers are missing', () => {
    for (const more of [{}, { metadata: true, peers: 3 }, { metadata: true, received: 5, peers: 3, media: { loaded: true, ready: true, ahead: 1, left: 90 } }, { kind: 'image', metadata: true, received: 1 }, { seek: { at: 60 }, metadata: true, media: { loaded: true, ready: false, ahead: 0, left: 90 } }]) {
      const r = pipeline({ ...all, ...more })
      expect(r, JSON.stringify(more)).toMatchObject({ headline: 'stopped', detail: closed.text, announce: 'stopped. ' + closed.text, fraction: null, hint: null, done: false })
    }
  })
  it('what is on disk plays, and is not called stopped', () => {
    for (const more of [{ local: 'cache', metadata: true }, { local: 'kept', metadata: true }, { source: 'disk', metadata: true, received: 1, media: { loaded: true, ready: false, ahead: 0, left: 90 } }]) expect(pipeline({ ...all, ...more }).headline, JSON.stringify(more)).not.toBe('stopped')
    const enough = { metadata: true, received: 9, audio: 'ok', media: { loaded: true, ready: true, enough: true, ahead: 60, left: 90 } }; expect(pipeline({ ...all, ...enough }).done).toBe(true)
    expect(dockState({ ...all, loaded: true, paused: false, ready: true }).phase).toBe('play'); expect(dockState({ ...all, opening: true, local: 'kept' }).label).not.toBe('stopped')
    expect(dockState({ ...all, loaded: true, paused: false, waiting: true, source: 'disk' }).label).not.toBe('stopped'); expect(dockState({ ...all, loaded: true, paused: true }).label).toBe('')
  })
  it('so do the dock and the torrent’s page', () => {
    for (const more of [{ opening: true }, { opening: true, metadata: true, peers: 2 }, { loaded: true, paused: false, waiting: true }]) expect(dockState({ ...all, ...more })).toMatchObject({ label: 'stopped', detail: closed.text, warn: true })
    for (const more of [{}, { metadata: true }, { metadata: true, peers: 4 }]) expect(torrentLine({ ...all, torrent: true, ...more })).toEqual({ tone: 'off', text: 'stopped', notice: { text: closed.text, hint: null } })
    expect(torrentLine({ ...all, torrent: true, held: true }).text).toBe(LABEL.held); expect(torrentLine({ ...all, torrent: true, metadata: true, state: 'paused' }).text).toBe(LABEL.idle)
  })
  it('a proxy that leads to no tracker is named while there are no peers, and only then', () => {
    const no = { mode: 'bridge', closed: null, unreached: 'No tracker through this proxy.' }; const media = { loaded: true, ready: false, ahead: 0, left: 90 }
    const waits = { ...no, metadata: true, received: 1, source: 'waiting', idle: 10, media }
    for (const s of [{ ...no, waited: 10 }, { ...no, waited: 500 }, waits, { ...waits, seek: { at: 60 } }]) expect(pipeline(s), JSON.stringify(s)).toMatchObject({ detail: no.unreached, announce: expect.stringContaining('. ' + no.unreached) })
    for (const more of [{ opening: true, waited: 10 }, { opening: true, waited: 500 }, { loaded: true, paused: false, waiting: true, source: 'waiting', idle: 10 }]) expect(dockState({ ...no, ...more })).toMatchObject({ detail: no.unreached, warn: true })
    // a torrent that just began, or a short wait, is no sign of it
    for (const s of [no, { ...no, waited: 9 }, { ...waits, idle: 9 }]) expect(JSON.stringify(pipeline(s))).not.toContain(no.unreached)
    for (const more of [{ opening: true }, { opening: true, waited: 9 }, { loaded: true, paused: false, waiting: true, source: 'waiting', idle: 9 }]) expect(dockState({ ...no, ...more }).detail).not.toBe(no.unreached)
    for (const more of [{ peers: 1 }, { mote: 'Desk' }, { source: 'disk' }, { local: 'cache' }]) {
      expect(JSON.stringify(pipeline({ ...waits, ...more }))).not.toContain(no.unreached)
      expect(dockState({ ...no, loaded: true, paused: false, waiting: true, source: 'waiting', idle: 10, ...more }).detail).not.toBe(no.unreached)
    }
  })
  it('a long sentence does not push the small dock\u2019s buttons off a phone', () => {
    const css = readFileSync('style.css', 'utf8'); const narrow = css.slice(css.indexOf('body { --dockh: calc(')).split('\n}')[0]
    expect(narrow).toMatch(/\.dock:not\(\.full\) \.dstate\.warn \.dd \{[^}]*-webkit-line-clamp: 2/)
  })
  it('nothing changes without it', () => { for (const x of [undefined, null]) expect(pipeline({ mode: 'bridge', waited: 500, closed: x })).toEqual(pipeline({ mode: 'bridge', waited: 500 })) })
})
