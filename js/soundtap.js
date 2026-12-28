// Listening to the sound beside it, for the pictures (spectrum.js, visuals.js). The sound itself never goes through here:
// a converted file is WebAudio already, and its player (fixaudio.js) gives a branch beside the path to the output; anything
// else is a copy of what the element decodes (captureStream), led into a context that is connected to no output. Whatever
// breaks here costs the picture only. createMediaElementSource is never used: it leads the element's own sound into the
// context, for good.
import { FFT } from './spectrum.js'

export const LINGER = 10000 // ms a tap stays open with no picture on screen: a look at the queue does not close it

/**
 * Which sound to listen to. hear: the setting; shown: a picture is on screen; hidden: the page is; still: reduced motion;
 * converted: the converter plays the file; capture: the element has captureStream, unprefixed (mozCaptureStream mutes it).
 * -> { source: 'converted' | 'capture' | null, linger: keep what is open for a while }
 */
export function tapFor ({ hear, shown, hidden, still, playing, converted, capture }) {
  if (!hear || hidden || still) return { source: null, linger: false }
  if (!shown || !playing) return { source: null, linger: true }
  // the element beside the converter plays silence: nothing to capture
  return { source: converted ? 'converted' : capture ? 'capture' : null, linger: false }
}
/** Not in Firefox until somebody has tried it there: its older mozCaptureStream takes the sound away from the ear. */
export const canCapture = (el, agent = globalThis.navigator?.userAgent || '') => typeof el?.captureStream === 'function' && !('mozCaptureStream' in el) && !/firefox\//i.test(agent)
// Each element is captured once and for good. Chromium leaves listeners on it for every captureStream(), gives every old
// stream a new track with each new file, and lets only the last capture to start have the sound: a second one of the same
// element could hear silence and not know it. After a skip the track of the song before is left there, live and silent.
const streams = new WeakMap()
function track (el) {
  const stream = streams.get(el)
  const live = stream?.getAudioTracks().filter(t => t.readyState !== 'ended') || []
  for (const old of live.slice(0, -1)) { old.stop(); stream.removeTrack(old) }
  return live.at(-1)
}
// A context that has no output device at all, where the browser knows how: a second output can disturb a headset's.
function silent (AudioContext) {
  try { return new AudioContext({ sinkId: { type: 'none' } }) } catch { return new AudioContext() }
}
const AGAIN = { track: 6, resume: 60 } // calls of read() between two tries

/**
 * The browser's part. el: the audio element. converter(): the PcmPlayer that plays it ({ ctx, bus }), or null. AudioContext,
 * MediaStream, later, never: the browser's own (setTimeout, clearTimeout).
 * -> { set(facts): as tapFor wants them, but for converted and capture; fresh(): the element has another file (loadedmetadata);
 *      turn(el): another element plays from now on, its file may be there already;
 *      read(): { db, time, rate }, or null while it does not listen; close() }
 */
export function createTap ({ el, converter = () => null, AudioContext, MediaStream = globalThis.MediaStream, later = (fn, ms) => setTimeout(fn, ms), never = t => clearTimeout(t) }) {
  let facts = {}; let tap = null; let own = null; let timer = null; let refused = false; let waits = false; let calls = 0
  const drop = () => {
    if (!tap) return
    try { tap.from.disconnect(tap.node) } catch { /* its context is closed */ }
    tap = null
  }
  const close = () => {
    never(timer); timer = null; waits = false
    drop()
    own?.close().catch(() => {}); own = null
  }
  const hang = (source, ctx, from, heard) => {
    const node = ctx.createAnalyser()
    node.fftSize = FFT; node.smoothingTimeConstant = 0
    from.connect(node)
    tap = { source, ctx, from, heard, node, db: new Float32Array(node.frequencyBinCount), time: new Float32Array(FFT) }
  }
  const capture = () => {
    own ||= silent(AudioContext)
    if (own.state === 'suspended') own.resume().catch(() => {})
    if (!streams.has(el)) streams.set(el, el.captureStream())
    const now = track(el)
    waits = !now // no file yet, or it is only just starting again: read() looks once more
    if (now) hang('capture', own, own.createMediaStreamSource(new MediaStream([now])), now)
  }
  function look () {
    const player = converter()
    const { source, linger } = tapFor({ ...facts, converted: !!player, capture: canCapture(el) && !refused })
    if (!source) {
      if (!linger) close()
      else if (own || tap) timer ??= later(close, LINGER)
      return
    }
    never(timer); timer = null
    // the converter opens another context when its output got stuck
    // a song that has ended ends its tracks, and playing it again makes new ones, with no word of it
    if (tap?.source === source && (source === 'capture' ? tap.heard === track(el) : tap.ctx === player.ctx)) return
    drop()
    if (source === 'converted') close() // the context of a capture before it
    try {
      if (source === 'capture') capture(); else if (player.bus) hang(source, player.ctx, player.bus)
    } catch (e) {
      console.warn('no sound for the picture:', e)
      close()
      if (source === 'capture') refused = true // it would say so every time
    }
  }
  // The page may hear of a new file before the capture does: the new track comes a moment after fresh(), and the old one
  // stays live and silent. So the newest is looked for all the time.
  const outdated = () => {
    if (tap?.source === 'converted') return tap.ctx !== converter()?.ctx
    if (tap?.heard.readyState === 'ended') return true
    return calls % AGAIN.track === 0 && (tap ? tap.heard !== track(el) : waits)
  }
  const fresh = () => { refused = false; if (tap?.source === 'capture') drop(); look() }
  return {
    set (f) { facts = f; look() },
    fresh,
    turn (to) { el = to; fresh() },
    read () {
      calls++
      if (timer != null) return null
      if (outdated()) look()
      if (!tap) return null
      if (tap.ctx.state !== 'running') {
        if (tap.ctx === own && calls % AGAIN.resume === 0) own.resume().catch(() => {})
        return null
      }
      tap.node.getFloatFrequencyData(tap.db)
      tap.node.getFloatTimeDomainData(tap.time)
      return { db: tap.db, time: tap.time, rate: tap.ctx.sampleRate }
    },
    close
  }
}
