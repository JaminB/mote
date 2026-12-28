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
const live = stream => stream.getAudioTracks().some(t => t.readyState !== 'ended')
const AGAIN = { capture: 6, resume: 60 } // calls of read() between two tries

/**
 * The browser's part. el: the audio element. converter(): the PcmPlayer that plays it ({ ctx, bus }), or null. AudioContext,
 * later, never: the browser's own (setTimeout, clearTimeout).
 * -> { set(facts): as tapFor wants them, but for converted and capture; fresh(): the element has another file (loadedmetadata);
 *      turn(el): another element plays from now on, its file may be there already;
 *      read(): { db, time, rate }, or null while it does not listen; close() }
 */
export function createTap ({ el, converter = () => null, AudioContext, later = (fn, ms) => setTimeout(fn, ms), never = t => clearTimeout(t) }) {
  let facts = {}; let tap = null; let own = null; let timer = null; let refused = false; let waits = false; let calls = 0
  const drop = () => {
    if (!tap) return
    try { tap.from.disconnect(tap.node) } catch { /* its context is closed */ }
    for (const t of tap.stream?.getTracks() || []) t.stop()
    tap = null
  }
  const close = () => {
    never(timer); timer = null; waits = false
    drop()
    own?.close().catch(() => {}); own = null
  }
  const hang = (source, ctx, from, stream) => {
    const node = ctx.createAnalyser()
    node.fftSize = FFT; node.smoothingTimeConstant = 0
    from.connect(node)
    tap = { source, ctx, from, stream, node, db: new Float32Array(node.frequencyBinCount), time: new Float32Array(FFT) }
  }
  const capture = () => {
    own ||= new AudioContext()
    if (own.state === 'suspended') own.resume().catch(() => {})
    const stream = el.captureStream()
    waits = !live(stream) // no file yet, or it is only just starting again: read() asks once more
    if (!waits) hang('capture', own, own.createMediaStreamSource(stream), stream)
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
    if (tap?.source === source && (source === 'capture' ? live(tap.stream) : tap.ctx === player.ctx)) return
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
  const fresh = () => { refused = false; if (tap?.source === 'capture') drop(); look() }
  return {
    set (f) { facts = f; look() },
    fresh,
    turn (to) { el = to; fresh() },
    read () {
      calls++
      if (timer != null) return null
      if (tap ? tap.source === 'converted' ? tap.ctx !== converter()?.ctx : !live(tap.stream) : waits && calls % AGAIN.capture === 0) look()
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
